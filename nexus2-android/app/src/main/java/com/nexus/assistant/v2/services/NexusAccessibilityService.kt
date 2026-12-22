package com.nexus.assistant.v2.services

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.core.security.PrivacyBlocklist
import com.nexus.assistant.v2.core.security.SelfWindowGuard
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import java.io.ByteArrayOutputStream
import java.util.ArrayDeque
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.resume
import kotlin.math.roundToInt

@Serializable
data class CompactUiElement(
    val id: String,
    val text: String,
    val contentDescription: String,
    val viewId: String,
    val className: String,
    val isClickable: Boolean,
    val isEditable: Boolean,
    val isScrollable: Boolean,
    val isEnabled: Boolean,
    val isPassword: Boolean,
    val centerX: Int,
    val centerY: Int,
)

@Serializable
data class CompactScreenSnapshot(
    val packageName: String,
    val screenHash: String,
    val screenWidth: Int,
    val screenHeight: Int,
    val sensitiveScreen: Boolean,
    val blockedReason: String? = null,
    val elements: List<CompactUiElement> = emptyList(),
    val capturedAtEpochMs: Long = System.currentTimeMillis(),
)

@Serializable
data class RecordedMacroEvent(
    val type: String, // click | type | scroll
    val label: String = "",
    val viewId: String = "",
    val text: String = "",
    val packageName: String = "",
    val x: Int = 0,
    val y: Int = 0,
    val timestampEpochMs: Long = System.currentTimeMillis(),
)

/**
 * NEXUS 2 Accessibility Service — hardened screen observation, element-ID control,
 * API 30+ screenshots, and Teach Mode macro recording.
 *
 * Security boundaries:
 * - Strictly refuses to read, screenshot, record, or act on SelfWindowGuard packages (NEXUS 2 own windows).
 * - Strictly refuses to read, screenshot, record, or act on PrivacyBlocklist packages (banking/UPI/passwords).
 * - Redacts password nodes as [REDACTED_PASSWORD] and never reads back password text.
 * - Cancels live monitoring and recording immediately when EmergencyStopBus fires.
 */
class NexusAccessibilityService : AccessibilityService() {

    private var emergencyUnsubscribe: (() -> Unit)? = null
    private val macroEvents = mutableListOf<RecordedMacroEvent>()
    private val cachedNodeBounds = ConcurrentHashMap<String, Pair<Int, Int>>()
    private val cachedViewIds = ConcurrentHashMap<String, String>()

    @Volatile
    var isRecordingMacro: Boolean = false
        private set

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        _isConnected.value = true
        emergencyUnsubscribe = EmergencyStopBus.registerListener {
            isRecordingMacro = false
            mainHandler.removeCallbacksAndMessages(null)
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString().orEmpty()
        if (pkg.isBlank() || SelfWindowGuard.isOwnWindow(pkg)) return
        if (PrivacyBlocklist.isBlockedPackage(pkg)) {
            _lastForegroundPackage.value = pkg
            return
        }
        _lastForegroundPackage.value = pkg

        if (isRecordingMacro && !EmergencyStopBus.isStopped.value) {
            recordEvent(event, pkg)
        }
    }

    private fun recordEvent(event: AccessibilityEvent, pkg: String) {
        when (event.eventType) {
            AccessibilityEvent.TYPE_VIEW_CLICKED -> {
                val node = event.source
                val isPwd = event.isPassword || node?.isPassword == true
                val rect = Rect()
                node?.getBoundsInScreen(rect)
                val label = if (isPwd) "" else {
                    event.text?.joinToString(" ")?.trim().orEmpty()
                        .ifEmpty { event.contentDescription?.toString()?.trim().orEmpty() }
                }
                val viewId = node?.viewIdResourceName.orEmpty()
                synchronized(macroEvents) {
                    macroEvents.add(
                        RecordedMacroEvent(
                            type = "click",
                            label = label.take(80),
                            viewId = viewId,
                            packageName = pkg,
                            x = rect.centerX(),
                            y = rect.centerY(),
                        )
                    )
                }
            }
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> {
                if (event.isPassword || event.source?.isPassword == true) return
                val text = event.text?.joinToString("")?.take(120).orEmpty()
                if (text.isEmpty()) return
                synchronized(macroEvents) {
                    val last = macroEvents.lastOrNull()
                    val ev = RecordedMacroEvent(type = "type", text = text, packageName = pkg)
                    if (last != null && last.type == "type" && last.packageName == pkg) {
                        macroEvents[macroEvents.lastIndex] = ev
                    } else {
                        macroEvents.add(ev)
                    }
                }
            }
            AccessibilityEvent.TYPE_VIEW_SCROLLED -> {
                val now = System.currentTimeMillis()
                synchronized(macroEvents) {
                    val last = macroEvents.lastOrNull()
                    if (last == null || last.type != "scroll" || now - last.timestampEpochMs > 600L) {
                        macroEvents.add(RecordedMacroEvent(type = "scroll", packageName = pkg, timestampEpochMs = now))
                    }
                }
            }
        }
    }

    override fun onInterrupt() {
        // Driven explicitly by governed actions.
    }

    override fun onUnbind(intent: Intent?): Boolean {
        teardown()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        teardown()
        super.onDestroy()
    }

    private fun teardown() {
        emergencyUnsubscribe?.invoke()
        emergencyUnsubscribe = null
        mainHandler.removeCallbacksAndMessages(null)
        if (instance === this) {
            instance = null
            _isConnected.value = false
        }
    }

    private fun getForeignRoot(): AccessibilityNodeInfo? {
        val active = rootInActiveWindow
        if (active != null && !SelfWindowGuard.isOwnWindow(active.packageName?.toString())) {
            return active
        }
        val wins = runCatching { windows?.toList().orEmpty() }.getOrDefault(emptyList())
        val focusedForeign = wins.firstOrNull {
            (it.isActive || it.isFocused) && !SelfWindowGuard.isOwnWindow(it.root?.packageName?.toString())
        }?.root
        return focusedForeign ?: wins.mapNotNull { it.root }.firstOrNull {
            !SelfWindowGuard.isOwnWindow(it.packageName?.toString())
        }
    }

    private fun collectNodes(root: AccessibilityNodeInfo): List<AccessibilityNodeInfo> {
        val list = mutableListOf<AccessibilityNodeInfo>()
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        while (queue.isNotEmpty() && list.size < 400) {
            val node = queue.removeFirst()
            list.add(node)
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.add(it) }
            }
        }
        return list
    }

    fun observeCompactScreen(): CompactScreenSnapshot {
        val dm = resources.displayMetrics
        val root = getForeignRoot() ?: return CompactScreenSnapshot(
            packageName = "",
            screenHash = "empty",
            screenWidth = dm.widthPixels,
            screenHeight = dm.heightPixels,
            sensitiveScreen = false,
            blockedReason = "NO_FOREIGN_WINDOW",
        )
        val pkg = root.packageName?.toString().orEmpty()
        if (SelfWindowGuard.isOwnWindow(pkg)) {
            return CompactScreenSnapshot(
                packageName = pkg,
                screenHash = "self_blocked",
                screenWidth = dm.widthPixels,
                screenHeight = dm.heightPixels,
                sensitiveScreen = true,
                blockedReason = "SELF_WINDOW_BLOCKED",
            )
        }
        if (PrivacyBlocklist.isBlockedPackage(pkg)) {
            return CompactScreenSnapshot(
                packageName = pkg,
                screenHash = "privacy_blocked",
                screenWidth = dm.widthPixels,
                screenHeight = dm.heightPixels,
                sensitiveScreen = true,
                blockedReason = "PRIVACY_BLOCKED_APP",
            )
        }

        cachedNodeBounds.clear()
        cachedViewIds.clear()
        val nodes = collectNodes(root)
        val elements = mutableListOf<CompactUiElement>()
        val hashParts = mutableListOf(pkg)
        var hasPasswordNode = false
        var seq = 1

        for (node in nodes) {
            if (node.isPassword) hasPasswordNode = true
            val rect = Rect()
            node.getBoundsInScreen(rect)
            if (!node.isVisibleToUser || rect.width() <= 0 || rect.height() <= 0) continue

            val rawText = node.text?.toString()?.trim().orEmpty()
            val text = if (node.isPassword && rawText.isNotEmpty()) "[REDACTED_PASSWORD]" else rawText.take(100)
            val desc = node.contentDescription?.toString()?.trim().orEmpty().take(100)
            val fullId = node.viewIdResourceName.orEmpty()
            val interactive = node.isClickable || node.isEditable || node.isScrollable || node.isCheckable
            if (!interactive && text.isBlank() && desc.isBlank()) continue

            val elemId = "e$seq"
            seq++
            cachedNodeBounds[elemId] = rect.centerX() to rect.centerY()
            if (fullId.isNotBlank()) cachedViewIds[elemId] = fullId

            elements.add(
                CompactUiElement(
                    id = elemId,
                    text = text,
                    contentDescription = desc,
                    viewId = fullId.substringAfterLast('/'),
                    className = node.className?.toString()?.substringAfterLast('.').orEmpty(),
                    isClickable = node.isClickable,
                    isEditable = node.isEditable,
                    isScrollable = node.isScrollable,
                    isEnabled = node.isEnabled,
                    isPassword = node.isPassword,
                    centerX = rect.centerX(),
                    centerY = rect.centerY(),
                )
            )
            if (hashParts.size < 18 && !node.isPassword) {
                val lbl = text.ifEmpty { desc }
                if (lbl.isNotBlank()) hashParts.add(lbl.take(24))
            }
            if (elements.size >= 90) break
        }

        val sensitive = hasPasswordNode
        val snapshot = CompactScreenSnapshot(
            packageName = pkg,
            screenHash = if (sensitive) "sensitive_${pkg.hashCode()}" else hashParts.joinToString("|").hashCode().toString(16),
            screenWidth = dm.widthPixels,
            screenHeight = dm.heightPixels,
            sensitiveScreen = sensitive,
            blockedReason = if (sensitive) "PASSWORD_FIELD_VISIBLE" else null,
            elements = if (sensitive) emptyList() else elements,
        )
        _lastSnapshot.value = snapshot
        return snapshot
    }

    private fun dispatchTap(x: Float, y: Float, durationMs: Long = 80L): Boolean {
        if (EmergencyStopBus.isStopped.value) return false
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(40L, 1500L))
        return dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }

    private fun dispatchSwipe(sx: Float, sy: Float, ex: Float, ey: Float, durationMs: Long = 320L): Boolean {
        if (EmergencyStopBus.isStopped.value) return false
        val path = Path().apply {
            moveTo(sx, sy)
            lineTo(ex, ey)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(50L, 4000L))
        return dispatchGesture(GestureDescription.Builder().addStroke(stroke).build(), null, null)
    }

    private fun clickSelfOrParent(node: AccessibilityNodeInfo): Boolean {
        var cur: AccessibilityNodeInfo? = node
        var depth = 0
        while (cur != null && depth < 6) {
            if (cur.isClickable && cur.isEnabled) {
                if (cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
            }
            cur = cur.parent
            depth++
        }
        val rect = Rect()
        node.getBoundsInScreen(rect)
        return if (!rect.isEmpty) dispatchTap(rect.exactCenterX(), rect.exactCenterY()) else false
    }

    private fun guardForeignWindow(): ToolResult? {
        if (EmergencyStopBus.isStopped.value) {
            return ToolResult(ActionOutcome.CANCELLED, "Emergency stop is active.", errorCode = "EMERGENCY_STOP_ACTIVE")
        }
        val root = getForeignRoot()
            ?: return ToolResult(ActionOutcome.FAILED, "No active third-party app window.", errorCode = "NO_FOREIGN_WINDOW")
        val pkg = root.packageName?.toString().orEmpty()
        if (SelfWindowGuard.isOwnWindow(pkg)) {
            return ToolResult(ActionOutcome.REFUSED, "Blocked: cannot act on NEXUS 2 own window.", errorCode = "SELF_WINDOW_BLOCKED")
        }
        if (PrivacyBlocklist.isBlockedPackage(pkg)) {
            return ToolResult(ActionOutcome.REFUSED, "Blocked by Privacy Shield ($pkg).", errorCode = "PRIVACY_BLOCKED_APP")
        }
        return null
    }

    fun tapElementById(elementId: String): ToolResult {
        guardForeignWindow()?.let { return it }
        val viewId = cachedViewIds[elementId]
        if (!viewId.isNullOrBlank()) {
            val root = getForeignRoot()
            val match = root?.let { collectNodes(it) }?.firstOrNull { it.viewIdResourceName == viewId }
            if (match != null && clickSelfOrParent(match)) {
                return ToolResult(ActionOutcome.DISPATCHED, "Clicked element $elementId ($viewId).")
            }
        }
        val coords = cachedNodeBounds[elementId]
            ?: return ToolResult(ActionOutcome.FAILED, "Element '$elementId' not found in latest observation. Run screen.observe first.", errorCode = "ELEMENT_NOT_FOUND")
        return if (dispatchTap(coords.first.toFloat(), coords.second.toFloat())) {
            ToolResult(ActionOutcome.DISPATCHED, "Tapped element $elementId at (${coords.first}, ${coords.second}).")
        } else {
            ToolResult(ActionOutcome.FAILED, "Gesture dispatch failed for $elementId.", errorCode = "GESTURE_FAILED")
        }
    }

    fun tapByText(query: String): ToolResult {
        guardForeignWindow()?.let { return it }
        val q = query.trim().lowercase()
        if (q.isEmpty()) return ToolResult(ActionOutcome.FAILED, "Text query required.", errorCode = "INVALID_PARAMS")
        val root = getForeignRoot() ?: return ToolResult(ActionOutcome.FAILED, "No active window.", errorCode = "NO_FOREIGN_WINDOW")
        val nodes = collectNodes(root)
        val exact = nodes.firstOrNull { n ->
            !n.isPassword && (n.text?.toString()?.trim()?.lowercase() == q || n.contentDescription?.toString()?.trim()?.lowercase() == q)
        }
        val partial = exact ?: nodes.firstOrNull { n ->
            !n.isPassword && (n.text?.toString()?.lowercase()?.contains(q) == true || n.contentDescription?.toString()?.lowercase()?.contains(q) == true)
        }
        return if (partial != null && clickSelfOrParent(partial)) {
            ToolResult(ActionOutcome.DISPATCHED, "Tapped element matching '$query'.")
        } else {
            ToolResult(ActionOutcome.FAILED, "No visible element matched '$query'.", errorCode = "ELEMENT_NOT_FOUND")
        }
    }

    fun typeText(text: String, submit: Boolean): ToolResult {
        guardForeignWindow()?.let { return it }
        val root = getForeignRoot() ?: return ToolResult(ActionOutcome.FAILED, "No active window.", errorCode = "NO_FOREIGN_WINDOW")
        val nodes = collectNodes(root)
        val target = nodes.firstOrNull { it.isEditable && it.isFocused }
            ?: nodes.firstOrNull { it.isEditable }
            ?: return ToolResult(ActionOutcome.FAILED, "No editable field found on screen.", errorCode = "NO_EDITABLE_FIELD")

        if (target.isPassword) {
            return ToolResult(ActionOutcome.REFUSED, "NEXUS 2 refuses to type into password fields.", errorCode = "PASSWORD_OR_OTP_FORBIDDEN")
        }

        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        if (!target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
            return ToolResult(ActionOutcome.FAILED, "ACTION_SET_TEXT returned false.", errorCode = "SET_TEXT_FAILED")
        }
        if (submit && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
        }
        val refreshed = runCatching { target.refresh() }.getOrDefault(false)
        if (!refreshed) {
            return ToolResult(ActionOutcome.UNCONFIRMED, "Text set; node readback unavailable.")
        }
        val observed = target.text?.toString().orEmpty()
        return if (observed == text) {
            ToolResult(ActionOutcome.VERIFIED, "Text entered and verified by readback.", observed.take(120))
        } else {
            ToolResult(ActionOutcome.UNCONFIRMED, "Text entered; readback differed ('$observed').")
        }
    }

    fun performGlobal(action: String): ToolResult {
        if (EmergencyStopBus.isStopped.value) {
            return ToolResult(ActionOutcome.CANCELLED, "Emergency stop is active.", errorCode = "EMERGENCY_STOP_ACTIVE")
        }
        val code = when (action.lowercase()) {
            "home" -> GLOBAL_ACTION_HOME
            "back" -> GLOBAL_ACTION_BACK
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick-settings" -> GLOBAL_ACTION_QUICK_SETTINGS
            "power-dialog" -> GLOBAL_ACTION_POWER_DIALOG
            "split-screen" -> GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN
            "lock-screen" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) GLOBAL_ACTION_LOCK_SCREEN else return ToolResult(ActionOutcome.FAILED, "Requires API 28+.", errorCode = "UNSUPPORTED_API")
            "screenshot" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) GLOBAL_ACTION_TAKE_SCREENSHOT else return ToolResult(ActionOutcome.FAILED, "Requires API 28+.", errorCode = "UNSUPPORTED_API")
            else -> return ToolResult(ActionOutcome.FAILED, "Unknown global action '$action'.", errorCode = "INVALID_PARAMS")
        }
        return if (performGlobalAction(code)) {
            ToolResult(ActionOutcome.DISPATCHED, "Global action '$action' dispatched.")
        } else {
            ToolResult(ActionOutcome.FAILED, "Global action '$action' returned false.", errorCode = "GLOBAL_ACTION_FAILED")
        }
    }

    fun scroll(direction: String): ToolResult {
        guardForeignWindow()?.let { return it }
        val dm = resources.displayMetrics
        val cx = dm.widthPixels * 0.5f
        val cy = dm.heightPixels * 0.5f
        val ok = when (direction.lowercase()) {
            "down" -> dispatchSwipe(cx, dm.heightPixels * 0.72f, cx, dm.heightPixels * 0.25f)
            "up" -> dispatchSwipe(cx, dm.heightPixels * 0.28f, cx, dm.heightPixels * 0.75f)
            "left" -> dispatchSwipe(dm.widthPixels * 0.8f, cy, dm.widthPixels * 0.2f, cy)
            "right" -> dispatchSwipe(dm.widthPixels * 0.2f, cy, dm.widthPixels * 0.8f, cy)
            else -> return ToolResult(ActionOutcome.FAILED, "Invalid direction '$direction'.", errorCode = "INVALID_PARAMS")
        }
        return if (ok) ToolResult(ActionOutcome.DISPATCHED, "Scrolled $direction.")
        else ToolResult(ActionOutcome.FAILED, "Scroll gesture failed.", errorCode = "GESTURE_FAILED")
    }

    suspend fun captureScreenshotBase64(maxWidth: Int = 720, quality: Int = 65): Pair<ToolResult, String?> {
        guardForeignWindow()?.let { return it to null }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return ToolResult(ActionOutcome.FAILED, "Accessibility screenshots require Android 11+ (API 30+).", errorCode = "UNSUPPORTED_API") to null
        }
        val result = withTimeoutOrNull(5_000L) {
            suspendCancellableCoroutine<Pair<ToolResult, String?>> { cont ->
                takeScreenshot(
                    Display.DEFAULT_DISPLAY,
                    mainExecutor,
                    object : TakeScreenshotCallback {
                        override fun onSuccess(screenshot: ScreenshotResult) {
                            try {
                                val hw = screenshot.hardwareBuffer
                                val wrapped = Bitmap.wrapHardwareBuffer(hw, screenshot.colorSpace)
                                val sw = wrapped?.copy(Bitmap.Config.ARGB_8888, false)
                                hw.close()
                                wrapped?.recycle()
                                if (sw == null) {
                                    if (cont.isActive) cont.resume(ToolResult(ActionOutcome.FAILED, "Bitmap copy failed.", errorCode = "SCREENSHOT_FAILED") to null)
                                    return
                                }
                                val targetW = maxWidth.coerceIn(320, 1280)
                                val targetH = if (sw.width > targetW) ((targetW.toFloat() / sw.width) * sw.height).roundToInt() else sw.height
                                val scaled = if (sw.width != targetW || sw.height != targetH) Bitmap.createScaledBitmap(sw, targetW, targetH, true) else sw
                                val out = ByteArrayOutputStream()
                                scaled.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(40, 85), out)
                                val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                                val w = scaled.width
                                val h = scaled.height
                                if (scaled !== sw) scaled.recycle()
                                sw.recycle()
                                if (cont.isActive) {
                                    cont.resume(ToolResult(ActionOutcome.VERIFIED, "Captured ${w}x${h} screenshot.", "${b64.length} base64 chars") to b64)
                                }
                            } catch (e: Exception) {
                                if (cont.isActive) cont.resume(ToolResult(ActionOutcome.FAILED, e.message ?: "Screenshot decode error.", errorCode = "SCREENSHOT_ERROR") to null)
                            }
                        }

                        override fun onFailure(errorCode: Int) {
                            if (cont.isActive) {
                                cont.resume(ToolResult(ActionOutcome.FAILED, "takeScreenshot failed with OS error $errorCode.", errorCode = "SCREENSHOT_OS_$errorCode") to null)
                            }
                        }
                    }
                )
            }
        }
        return result ?: (ToolResult(ActionOutcome.FAILED, "Screenshot timed out after 5s.", errorCode = "TIMEOUT") to null)
    }

    fun startMacroRecording(): ToolResult {
        synchronized(macroEvents) { macroEvents.clear() }
        isRecordingMacro = true
        return ToolResult(ActionOutcome.VERIFIED, "Teach Mode recording started (ignores NEXUS 2, blocked apps, and passwords).")
    }

    fun stopMacroRecording(): List<RecordedMacroEvent> {
        isRecordingMacro = false
        return synchronized(macroEvents) { macroEvents.toList() }
    }

    companion object {
        private val mainHandler = Handler(Looper.getMainLooper())

        @Volatile
        var instance: NexusAccessibilityService? = null
            private set

        private val _isConnected = MutableStateFlow(false)
        val isConnected: StateFlow<Boolean> = _isConnected.asStateFlow()

        private val _lastForegroundPackage = MutableStateFlow("")
        val lastForegroundPackage: StateFlow<String> = _lastForegroundPackage.asStateFlow()

        private val _lastSnapshot = MutableStateFlow<CompactScreenSnapshot?>(null)
        val lastSnapshot: StateFlow<CompactScreenSnapshot?> = _lastSnapshot.asStateFlow()

        fun isRunning(): Boolean = instance != null

        fun tapCoords(x: Float, y: Float, durationMs: Long = 80L): ToolResult {
            val svc = instance ?: return ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.guardForeignWindow()?.let { return it }
            return if (svc.dispatchTap(x, y, durationMs)) {
                ToolResult(ActionOutcome.DISPATCHED, "Tapped ($x, $y).")
            } else {
                ToolResult(ActionOutcome.FAILED, "Tap gesture failed.", errorCode = "GESTURE_FAILED")
            }
        }

        fun swipe(sx: Float, sy: Float, ex: Float, ey: Float, durationMs: Long = 320L): ToolResult {
            val svc = instance ?: return ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.guardForeignWindow()?.let { return it }
            return if (svc.dispatchSwipe(sx, sy, ex, ey, durationMs)) {
                ToolResult(ActionOutcome.DISPATCHED, "Swiped ($sx,$sy) -> ($ex,$ey).")
            } else {
                ToolResult(ActionOutcome.FAILED, "Swipe gesture failed.", errorCode = "GESTURE_FAILED")
            }
        }
    }
}
