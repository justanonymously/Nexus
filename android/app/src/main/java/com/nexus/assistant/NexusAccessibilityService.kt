package com.nexus.assistant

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
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.ArrayDeque
import kotlin.math.roundToInt

class NexusAccessibilityService : AccessibilityService() {

    @Volatile
    var isRecordingMacro: Boolean = false
        private set

    private val macroEvents = mutableListOf<Map<String, Any>>()
    private var monitorDebounceRunnable: Runnable? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        serviceStateListener?.invoke(true)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString().orEmpty()
        if (pkg.isEmpty()) return

        // Macro recording mode (ignores NEXUS itself and never logs password fields)
        if (isRecordingMacro && pkg != packageName) {
            when (event.eventType) {
                AccessibilityEvent.TYPE_VIEW_CLICKED -> {
                    val node = event.source
                    val rect = Rect()
                    node?.getBoundsInScreen(rect)
                    val rawText = if (event.isPassword || node?.isPassword == true) {
                        ""
                    } else {
                        event.text?.joinToString(" ")?.trim().orEmpty()
                    }
                    val desc = event.contentDescription?.toString()?.trim().orEmpty()
                    val label = rawText.ifEmpty { desc }
                    val viewId = node?.viewIdResourceName.orEmpty()

                    val item = mapOf<String, Any>(
                        "type" to "click",
                        "label" to label,
                        "x" to rect.centerX(),
                        "y" to rect.centerY(),
                        "packageName" to pkg,
                        "viewId" to viewId,
                        "timestamp" to System.currentTimeMillis()
                    )
                    synchronized(macroEvents) {
                        macroEvents.add(item)
                    }
                }
                AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> {
                    if (event.isPassword || event.source?.isPassword == true) {
                        return
                    }
                    val text = event.text?.joinToString("") ?: ""
                    if (text.isNotEmpty()) {
                        val item = mapOf<String, Any>(
                            "type" to "type",
                            "text" to text,
                            "packageName" to pkg,
                            "timestamp" to System.currentTimeMillis()
                        )
                        synchronized(macroEvents) {
                            if (macroEvents.isNotEmpty() && macroEvents.last()["type"] == "type") {
                                macroEvents[macroEvents.size - 1] = item
                            } else {
                                macroEvents.add(item)
                            }
                        }
                    }
                }
                AccessibilityEvent.TYPE_VIEW_SCROLLED -> {
                    val now = System.currentTimeMillis()
                    val item = mapOf<String, Any>(
                        "type" to "scroll",
                        "direction" to "down",
                        "packageName" to pkg,
                        "timestamp" to now
                    )
                    synchronized(macroEvents) {
                        val last = macroEvents.lastOrNull()
                        val lastTime = (last?.get("timestamp") as? Long) ?: 0L
                        if (last?.get("type") != "scroll" || (now - lastTime > 600L)) {
                            macroEvents.add(item)
                        }
                    }
                }
            }
        }

        // Live Screen Monitor event pipeline (watches foreground apps when enabled)
        if (liveMonitorEnabled && pkg != packageName) {
            val isScreenChange = event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
                event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED ||
                event.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED
            if (isScreenChange) {
                scheduleLiveMonitorEmit()
            }
        }
    }

    private fun scheduleLiveMonitorEmit() {
        val listener = screenMonitorListener ?: return
        if (!liveMonitorEnabled) return

        val now = System.currentTimeMillis()
        val elapsed = now - lastMonitorEmitMs
        val delay = if (elapsed >= 1350L) 320L else (1350L - elapsed).coerceAtLeast(320L)

        monitorDebounceRunnable?.let { mainHandler.removeCallbacks(it) }
        val task = Runnable {
            if (!liveMonitorEnabled) return@Runnable
            try {
                val json = dumpScreenJsonInternal()
                val obj = JSONObject(json)
                val pkg = obj.optString("packageName", "")
                val hash = obj.optString("screenHash", "")
                if (pkg.isBlank() || pkg == packageName) return@Runnable
                val currentTs = System.currentTimeMillis()
                if (hash == lastMonitorHash && (currentTs - lastMonitorEmitMs) < 5500L) {
                    return@Runnable
                }
                lastMonitorEmitMs = currentTs
                lastMonitorHash = hash
                obj.put("timestamp", currentTs)
                listener.invoke(obj.toString())
            } catch (_: Exception) {
                // Ignore transient screen dump failures
            }
        }
        monitorDebounceRunnable = task
        mainHandler.postDelayed(task, delay)
    }

    override fun onInterrupt() {
        // Automation actions are driven explicitly by user requests
    }

    override fun onUnbind(intent: Intent?): Boolean {
        if (instance === this) {
            instance = null
            serviceStateListener?.invoke(false)
        }
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        monitorDebounceRunnable?.let { mainHandler.removeCallbacks(it) }
        if (instance === this) {
            instance = null
            serviceStateListener?.invoke(false)
        }
        super.onDestroy()
    }

    fun startMacroRecordingInternal() {
        synchronized(macroEvents) {
            macroEvents.clear()
        }
        isRecordingMacro = true
    }

    fun stopMacroRecordingJsonInternal(): String {
        isRecordingMacro = false
        val copy = synchronized(macroEvents) { ArrayList(macroEvents) }
        val arr = JSONArray()
        for (ev in copy) {
            arr.put(JSONObject().apply {
                for ((k, v) in ev) {
                    put(k, v)
                }
            })
        }
        return arr.toString()
    }

    private fun getBestActiveRoot(preferForeign: Boolean = true): AccessibilityNodeInfo? {
        val self = packageName
        val active = rootInActiveWindow
        if (!preferForeign) return active
        if (active != null && active.packageName?.toString() != self) {
            return active
        }
        val wins = try {
            windows?.toList() ?: emptyList()
        } catch (_: Exception) {
            emptyList()
        }
        val focused = wins.firstOrNull { (it.isActive || it.isFocused) && it.root?.packageName?.toString() != self }?.root
        val foreign = wins.mapNotNull { it.root }.firstOrNull { it.packageName?.toString() != self }
        return focused ?: foreign ?: active
    }

    private fun dispatchTap(x: Float, y: Float, durationMs: Long = 85L): Boolean {
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    private fun dispatchSwipe(startX: Float, startY: Float, endX: Float, endY: Float, durationMs: Long = 340L): Boolean {
        val clamped = durationMs.coerceIn(50L, 4000L)
        val path = Path().apply {
            moveTo(startX, startY)
            lineTo(endX, endY)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0L, clamped)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    private fun dispatchLongPress(x: Float, y: Float, durationMs: Long = 650L): Boolean {
        val clamped = durationMs.coerceIn(400L, 2000L)
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, clamped)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    private fun collectAllNodes(preferForeign: Boolean = true): List<AccessibilityNodeInfo> {
        val root = getBestActiveRoot(preferForeign) ?: return emptyList()
        val list = mutableListOf<AccessibilityNodeInfo>()
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        while (queue.isNotEmpty() && list.size < 520) {
            val node = queue.removeFirst()
            list.add(node)
            for (i in 0 until node.childCount) {
                val child = node.getChild(i)
                if (child != null) queue.add(child)
            }
        }
        return list
    }

    private fun dumpScreenJsonInternal(): String {
        val root = getBestActiveRoot(preferForeign = true)
        val dm = resources.displayMetrics
        val outObj = JSONObject()
        val pkgName = root?.packageName?.toString().orEmpty()
        outObj.put("screenWidth", dm.widthPixels)
        outObj.put("screenHeight", dm.heightPixels)
        outObj.put("packageName", pkgName)

        val sensitive = isSensitivePackage(pkgName)
        var hasPasswordNode = false

        val nodesArr = JSONArray()
        val hashParts = mutableListOf(pkgName)
        if (root != null && !sensitive) {
            val allNodes = collectAllNodes(preferForeign = true)
            var idx = 0
            for (node in allNodes) {
                if (node.isPassword) hasPasswordNode = true
                val rect = Rect()
                node.getBoundsInScreen(rect)
                val isPwd = node.isPassword
                val rawText = node.text?.toString()?.trim().orEmpty()
                val text = if (isPwd && rawText.isNotEmpty()) "[REDACTED_PASSWORD]" else rawText
                val desc = node.contentDescription?.toString()?.trim().orEmpty()
                val viewId = node.viewIdResourceName.orEmpty()
                val className = node.className?.toString().orEmpty()
                val interactive = node.isClickable || node.isEditable || node.isScrollable ||
                    node.isCheckable || node.isLongClickable
                val hasLabel = text.isNotBlank() || desc.isNotBlank()
                val onScreen = rect.width() > 0 && rect.height() > 0

                if (node.isVisibleToUser && onScreen && (interactive || hasLabel)) {
                    nodesArr.put(JSONObject().apply {
                        put("index", idx)
                        put("text", text.take(120))
                        put("contentDescription", desc.take(120))
                        put("className", className.substringAfterLast('.'))
                        put("viewId", viewId.substringAfterLast('/'))
                        put("fullViewId", viewId)
                        put("isPassword", isPwd)
                        put("isClickable", node.isClickable)
                        put("isEditable", node.isEditable)
                        put("isScrollable", node.isScrollable)
                        put("isCheckable", node.isCheckable)
                        put("isEnabled", node.isEnabled)
                        put("left", rect.left)
                        put("top", rect.top)
                        put("right", rect.right)
                        put("bottom", rect.bottom)
                        put("centerX", rect.centerX())
                        put("centerY", rect.centerY())
                    })
                    if (hashParts.size < 16 && !isPwd) {
                        val label = text.ifEmpty { desc }
                        if (label.isNotEmpty()) hashParts.add(label.take(32))
                    }
                    idx++
                    if (idx >= 115) break
                }
            }
        }

        val isSensitive = sensitive || hasPasswordNode
        outObj.put("sensitiveScreen", isSensitive)
        if (isSensitive) {
            outObj.put("blockedReason", "SENSITIVE_APP_BLOCKED")
            outObj.put("nodes", JSONArray())
        } else {
            outObj.put("screenHash", hashParts.joinToString("|"))
            outObj.put("nodes", nodesArr)
        }
        return outObj.toString()
    }

    private fun clickSelfOrParent(node: AccessibilityNodeInfo?): Boolean {
        var cur = node
        var depth = 0
        while (cur != null && depth < 6) {
            if (cur.isClickable && cur.isEnabled) {
                if (cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    return true
                }
            }
            cur = cur.parent
            depth++
        }
        val rect = Rect()
        node?.getBoundsInScreen(rect)
        if (!rect.isEmpty) {
            return dispatchTap(rect.exactCenterX(), rect.exactCenterY())
        }
        return false
    }

    private fun findAndClickText(query: String): Boolean {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return false
        val nodes = collectAllNodes()

        var bestPartial: AccessibilityNodeInfo? = null
        for (node in nodes) {
            val txt = node.text?.toString()?.trim()?.lowercase().orEmpty()
            val desc = node.contentDescription?.toString()?.trim()?.lowercase().orEmpty()
            if (txt == q || desc == q) {
                if (clickSelfOrParent(node)) return true
            }
            if (bestPartial == null && (txt.contains(q) || desc.contains(q))) {
                bestPartial = node
            }
        }
        return if (bestPartial != null) clickSelfOrParent(bestPartial) else false
    }

    private fun findEditableTarget(nodes: List<AccessibilityNodeInfo>): AccessibilityNodeInfo? {
        return nodes.firstOrNull { it.isEditable && it.isFocused }
            ?: nodes.firstOrNull {
                val id = it.viewIdResourceName?.lowercase().orEmpty()
                it.isEditable && (id.contains("url") || id.contains("search") || id.contains("omnibox") || id.contains("input"))
            }
            ?: nodes.firstOrNull { it.isEditable }
    }

    private fun applyTextAndSubmitDetailed(target: AccessibilityNodeInfo, text: String, submit: Boolean): JSONObject {
        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        val setOk = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)

        if (!setOk) {
            return JSONObject().apply {
                put("ok", false)
                put("dispatched", true)
                put("executed", false)
                put("verified", false)
                put("status", "failed")
                put("errorCode", "EXECUTION_FAILED")
                put("reason", "ACTION_SET_TEXT returned false.")
            }
        }

        if (submit) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
            }
            mainHandler.postDelayed({
                val refreshed = collectAllNodes()
                val latestEditable = findEditableTarget(refreshed)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    latestEditable?.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                }
                val submitBtn = refreshed.firstOrNull { node ->
                    val desc = node.contentDescription?.toString()?.lowercase()?.trim().orEmpty()
                    val txt = node.text?.toString()?.lowercase()?.trim().orEmpty()
                    val id = node.viewIdResourceName?.lowercase().orEmpty()
                    !node.isEditable && (
                        desc == "search" || desc == "go" || desc == "submit" ||
                            txt == "search" || txt == "go" || txt == "open" ||
                            id.contains("search_button") || id.contains("go_button")
                        )
                }
                if (submitBtn != null) {
                    clickSelfOrParent(submitBtn)
                } else if (text.contains(".") && !text.contains(" ")) {
                    // Browser omnibox autocomplete suggestion fallback for domain navigation
                    val omniboxRow = refreshed.firstOrNull { node ->
                        val txt = node.text?.toString()?.lowercase().orEmpty()
                        val id = node.viewIdResourceName?.lowercase().orEmpty()
                        !node.isEditable &&
                            (node.isClickable || node.parent?.isClickable == true) &&
                            (id.contains("line_1") || id.contains("suggestion") || txt.startsWith(text.lowercase()))
                    }
                    if (omniboxRow != null) {
                        clickSelfOrParent(omniboxRow)
                    }
                }
            }, 420L)
        }

        // Strict privacy rule: never read back, log, or expose password field text.
        if (target.isPassword) {
            return JSONObject().apply {
                put("ok", true)
                put("dispatched", true)
                put("executed", true)
                put("verified", false)
                put("status", "unconfirmed")
                put("reason", "Password field readback redacted; ACTION_SET_TEXT executed without exposing value.")
                put("evidence", JSONObject().apply {
                    put("predicateKind", "editable_text_readback")
                    put("source", "accessibility-service")
                    put("observedValue", JSONObject.NULL)
                    put("expectedValue", "[REDACTED_PASSWORD]")
                })
            }
        }

        val refreshedOk = try {
            target.refresh()
        } catch (_: Exception) {
            false
        }
        if (!refreshedOk) {
            return JSONObject().apply {
                put("ok", true)
                put("dispatched", true)
                put("executed", true)
                put("verified", false)
                put("status", "unconfirmed")
                put("reason", "ACTION_SET_TEXT returned true, but node refresh/readback was unavailable.")
            }
        }

        val observed = target.text?.toString().orEmpty()
        val matched = observed == text
        return JSONObject().apply {
            put("ok", matched)
            put("dispatched", true)
            put("executed", true)
            put("verified", matched)
            put("status", if (matched) "verified" else "failed")
            if (!matched) {
                put("errorCode", "VERIFICATION_FAILED")
            }
            put(
                "reason",
                if (matched) "Editable text readback matched expected value."
                else "Editable text readback mismatch after ACTION_SET_TEXT."
            )
            put("evidence", JSONObject().apply {
                put("predicateKind", "editable_text_readback")
                put("source", "accessibility-service")
                put("observedValue", observed.take(120))
                put("expectedValue", text.take(120))
            })
        }
    }

    private fun applyTextAndSubmit(target: AccessibilityNodeInfo, text: String, submit: Boolean): Boolean {
        val outcome = applyTextAndSubmitDetailed(target, text, submit)
        return outcome.optBoolean("verified", false)
    }

    private fun findAndTypeTextDetailed(text: String, submit: Boolean): JSONObject {
        val nodes = collectAllNodes()
        val target = findEditableTarget(nodes)

        if (target != null) {
            return applyTextAndSubmitDetailed(target, text, submit)
        }

        // Try clicking a search icon, YouTube search bar, or browser URL bar first so the field activates
        val searchTrigger = nodes.firstOrNull { node ->
            val desc = node.contentDescription?.toString()?.lowercase().orEmpty()
            val txt = node.text?.toString()?.lowercase().orEmpty()
            val id = node.viewIdResourceName?.lowercase().orEmpty()
            (desc.contains("search") || txt.contains("search") || id.contains("search") ||
                id.contains("url_bar") || id.contains("location_bar") ||
                txt.contains("address") || txt.contains("type web")) &&
                (node.isClickable || node.parent?.isClickable == true)
        }
        if (searchTrigger != null) {
            val triggerClicked = clickSelfOrParent(searchTrigger)
            if (!triggerClicked) {
                return JSONObject().apply {
                    put("ok", false)
                    put("dispatched", false)
                    put("executed", false)
                    put("verified", false)
                    put("status", "failed")
                    put("errorCode", "EXECUTION_FAILED")
                    put("reason", "Search trigger was found but could not be clicked.")
                }
            }
            mainHandler.postDelayed({
                val refreshed = collectAllNodes()
                val newTarget = findEditableTarget(refreshed)
                if (newTarget != null) {
                    applyTextAndSubmitDetailed(newTarget, text, submit)
                }
            }, 520L)
            return JSONObject().apply {
                put("ok", true)
                put("dispatched", true)
                put("executed", false)
                put("verified", false)
                put("status", "dispatched")
                put("reason", "Search trigger clicked; delayed text entry has not completed or been verified.")
            }
        }
        return JSONObject().apply {
            put("ok", false)
            put("dispatched", false)
            put("executed", false)
            put("verified", false)
            put("status", "failed")
            put("errorCode", "EXECUTION_FAILED")
            put("reason", "No editable field or search trigger found on active screen.")
        }
    }

    private fun findAndTypeText(text: String, submit: Boolean): Boolean {
        return findAndTypeTextDetailed(text, submit).optBoolean("verified", false)
    }

    private fun tryClearRecentsDetailed(): JSONObject {
        val opened = performGlobalAction(GLOBAL_ACTION_RECENTS)
        if (!opened) {
            return JSONObject().apply {
                put("ok", false)
                put("dispatched", false)
                put("executed", false)
                put("verified", false)
                put("status", "failed")
                put("errorCode", "EXECUTION_FAILED")
                put("reason", "GLOBAL_ACTION_RECENTS returned false.")
            }
        }

        val delays = longArrayOf(650L, 1250L)
        var cleared = false
        for (delay in delays) {
            mainHandler.postDelayed({
                if (cleared) return@postDelayed
                val wins = try {
                    windows?.mapNotNull { it.root } ?: emptyList()
                } catch (_: Exception) {
                    emptyList()
                }
                val roots = (listOfNotNull(rootInActiveWindow) + wins).distinct()
                for (root in roots) {
                    val queue = ArrayDeque<AccessibilityNodeInfo>()
                    queue.add(root)
                    var count = 0
                    while (queue.isNotEmpty() && count < 180) {
                        val node = queue.removeFirst()
                        count++
                        val txt = node.text?.toString()?.lowercase()?.trim().orEmpty()
                        val desc = node.contentDescription?.toString()?.lowercase()?.trim().orEmpty()
                        val id = node.viewIdResourceName?.lowercase().orEmpty()
                        val matchesClear = txt == "close all" || txt == "clear all" || txt == "clear" ||
                            desc == "close all" || desc == "clear all" || desc == "dismiss all" ||
                            txt.contains("close all") || txt.contains("clear all") ||
                            id.contains("clear_all") || id.contains("close_all") || id.contains("recents_clear")
                        if (matchesClear && clickSelfOrParent(node)) {
                            cleared = true
                            return@postDelayed
                        }
                        for (i in 0 until node.childCount) {
                            node.getChild(i)?.let { queue.add(it) }
                        }
                    }
                }
            }, delay)
        }
        return JSONObject().apply {
            put("ok", true)
            put("dispatched", true)
            put("executed", false)
            put("verified", false)
            put("status", "dispatched")
            put("reason", "Recents opened and delayed Clear All attempt scheduled; completion is unconfirmed.")
        }
    }

    private fun tryClearRecentsInternal(): Boolean {
        // Never report background tasks cleared before verifying Clear All ran.
        return tryClearRecentsDetailed().optBoolean("verified", false)
    }

    private fun tryAutoClickFirstYouTubeResult(): Boolean {
        val root = getBestActiveRoot(preferForeign = true) ?: return false
        val pkg = root.packageName?.toString().orEmpty()
        if (!pkg.contains("youtube", ignoreCase = true) && !pkg.contains("brave", ignoreCase = true) && !pkg.contains("chrome", ignoreCase = true)) {
            return false
        }

        val metrics = resources.displayMetrics
        val screenH = metrics.heightPixels
        val screenW = metrics.widthPixels
        val nodes = collectAllNodes()

        val alreadyPlaying = nodes.any { node ->
            val desc = node.contentDescription?.toString()?.lowercase().orEmpty()
            desc.contains("pause video") || desc.contains("play video") || desc.contains("enter fullscreen")
        }
        if (alreadyPlaying) return true

        val candidate = nodes.firstOrNull { node ->
            if (!node.isClickable && node.parent?.isClickable != true) return@firstOrNull false
            val rect = Rect()
            node.getBoundsInScreen(rect)
            if (rect.top < (screenH * 0.16f) || rect.bottom > (screenH * 0.78f)) return@firstOrNull false
            if (rect.width() < screenW * 0.35f || rect.height() < (screenH * 0.08f)) return@firstOrNull false

            val desc = node.contentDescription?.toString()?.lowercase().orEmpty()
            val txt = node.text?.toString()?.lowercase().orEmpty()
            val combined = "$desc $txt"
            combined.contains("minute") ||
                combined.contains("second") ||
                combined.contains("hour") ||
                combined.contains("view") ||
                combined.contains("ago") ||
                combined.contains("go to channel") ||
                combined.length > 24
        }

        if (candidate != null && clickSelfOrParent(candidate)) {
            return true
        }

        return dispatchTap(screenW * 0.45f, screenH * 0.34f)
    }

    companion object {
        private val mainHandler = Handler(Looper.getMainLooper())

        @Volatile
        var instance: NexusAccessibilityService? = null
            private set

        @Volatile
        var liveMonitorEnabled: Boolean = false
            private set

        @Volatile
        var screenMonitorListener: ((String) -> Unit)? = null

        @Volatile
        var serviceStateListener: ((Boolean) -> Unit)? = null

        private var lastMonitorEmitMs: Long = 0L
        private var lastMonitorHash: String = ""

        fun isRunning(): Boolean = instance != null

        fun getStatusJson(): String {
            val svc = instance
            val root = svc?.getBestActiveRoot(preferForeign = true)
            return JSONObject().apply {
                put("connected", svc != null)
                put("liveMonitorEnabled", liveMonitorEnabled)
                put("isRecordingMacro", svc?.isRecordingMacro ?: false)
                put("foregroundPackage", root?.packageName?.toString().orEmpty())
                put("windowCount", try { svc?.windows?.size ?: 0 } catch (_: Exception) { 0 })
                put("canPerformGestures", svc != null)
                put("canRetrieveWindowContent", svc != null)
            }.toString()
        }

        fun getForegroundContextJson(): String {
            val svc = instance ?: return JSONObject()
                .put("ok", false)
                .put("error", "SERVICE_OFF")
                .toString()
            val root = svc.getBestActiveRoot(preferForeign = true)
                ?: return JSONObject().put("ok", false).put("error", "NO_ACTIVE_WINDOW").toString()
            val pkg = root.packageName?.toString().orEmpty()
            val appLabel = try {
                val ai = svc.packageManager.getApplicationInfo(pkg, 0)
                svc.packageManager.getApplicationLabel(ai).toString()
            } catch (_: Exception) {
                pkg
            }
            val nodes = svc.collectAllNodes(preferForeign = true)
            return JSONObject().apply {
                put("ok", true)
                put("packageName", pkg)
                put("appLabel", appLabel)
                put("nodeCount", nodes.size)
                put("editableCount", nodes.count { it.isEditable && it.isVisibleToUser })
                put("clickableCount", nodes.count { it.isClickable && it.isVisibleToUser })
            }.toString()
        }

        fun findElementsJson(query: String): String {
            val svc = instance ?: return "[]"
            val q = query.trim().lowercase()
            val arr = JSONArray()
            var idx = 0
            for (node in svc.collectAllNodes(preferForeign = true)) {
                if (!node.isVisibleToUser) continue
                val txt = if (node.isPassword) "" else node.text?.toString()?.trim().orEmpty()
                val desc = node.contentDescription?.toString()?.trim().orEmpty()
                val vid = node.viewIdResourceName.orEmpty()
                val matches = q.isEmpty() ||
                    txt.lowercase().contains(q) ||
                    desc.lowercase().contains(q) ||
                    vid.lowercase().contains(q)
                if (!matches) continue
                val rect = Rect()
                node.getBoundsInScreen(rect)
                arr.put(JSONObject().apply {
                    put("index", idx++)
                    put("text", txt.take(100))
                    put("contentDescription", desc.take(100))
                    put("viewId", vid)
                    put("isClickable", node.isClickable)
                    put("isEditable", node.isEditable)
                    put("isEnabled", node.isEnabled)
                    put("centerX", rect.centerX())
                    put("centerY", rect.centerY())
                })
                if (arr.length() >= 40) break
            }
            return arr.toString()
        }

        fun clickElementById(viewId: String): Boolean {
            val svc = instance ?: return false
            val q = viewId.trim().lowercase()
            if (q.isEmpty()) return false
            val target = svc.collectAllNodes(preferForeign = true).firstOrNull { node ->
                val vid = node.viewIdResourceName?.lowercase().orEmpty()
                vid == q || vid.endsWith("/$q")
            } ?: return false
            return svc.clickSelfOrParent(target)
        }

        fun setTextByElementDetailed(viewId: String, text: String, submit: Boolean): JSONObject {
            val svc = instance ?: return JSONObject().apply {
                put("ok", false)
                put("dispatched", false)
                put("executed", false)
                put("verified", false)
                put("status", "failed")
                put("errorCode", "PERMISSION_DENIED")
                put("reason", "Accessibility service is not active.")
            }
            val q = viewId.trim().lowercase()
            val nodes = svc.collectAllNodes(preferForeign = true)
            val target = if (q.isEmpty()) {
                svc.findEditableTarget(nodes)
            } else {
                nodes.firstOrNull { node ->
                    val vid = node.viewIdResourceName?.lowercase().orEmpty()
                    node.isEditable && (vid == q || vid.endsWith("/$q"))
                }
            } ?: return JSONObject().apply {
                put("ok", false)
                put("dispatched", false)
                put("executed", false)
                put("verified", false)
                put("status", "failed")
                put("errorCode", "EXECUTION_FAILED")
                put("reason", if (q.isEmpty()) "No editable field found." else "Editable viewId \"$viewId\" not found.")
            }
            return svc.applyTextAndSubmitDetailed(target, text, submit)
        }

        fun setTextByElement(viewId: String, text: String, submit: Boolean): Boolean {
            return setTextByElementDetailed(viewId, text, submit).optBoolean("verified", false)
        }

        fun setLiveMonitorActive(enabled: Boolean): Boolean {
            if (enabled && instance == null) return false
            liveMonitorEnabled = enabled
            lastMonitorHash = ""
            if (enabled) {
                instance?.scheduleLiveMonitorEmit()
            }
            return true
        }

        fun dumpScreenJson(): String {
            val service = instance ?: return "{\"error\":\"SERVICE_OFF\",\"nodes\":[]}"
            return try {
                service.dumpScreenJsonInternal()
            } catch (e: Exception) {
                "{\"error\":\"${e.message?.replace("\"", "'") ?: "DUMP_FAILED"}\",\"nodes\":[]}"
            }
        }

        fun clickAt(x: Float, y: Float): Boolean {
            val service = instance ?: return false
            return service.dispatchTap(x, y)
        }

        fun swipeCoords(startX: Float, startY: Float, endX: Float, endY: Float, durationMs: Long): Boolean {
            val service = instance ?: return false
            return service.dispatchSwipe(startX, startY, endX, endY, durationMs)
        }

        fun startMacroRecording(): Boolean {
            val service = instance ?: return false
            service.startMacroRecordingInternal()
            return true
        }

        fun stopMacroRecordingJson(): String {
            val service = instance ?: return "[]"
            return service.stopMacroRecordingJsonInternal()
        }

        fun isMacroRecording(): Boolean {
            return instance?.isRecordingMacro ?: false
        }

        fun clearBackgroundTasks(): Boolean {
            val service = instance ?: return false
            return service.tryClearRecentsInternal()
        }

        fun performAction(action: String): Boolean {
            val service = instance ?: return false
            val actionCode = when (action) {
                "home" -> GLOBAL_ACTION_HOME
                "back" -> GLOBAL_ACTION_BACK
                "recents" -> GLOBAL_ACTION_RECENTS
                "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
                "quick-settings" -> GLOBAL_ACTION_QUICK_SETTINGS
                "power-dialog" -> GLOBAL_ACTION_POWER_DIALOG
                "split-screen" -> GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN
                "lock-screen" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    GLOBAL_ACTION_LOCK_SCREEN
                } else {
                    return false
                }
                "screenshot" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    GLOBAL_ACTION_TAKE_SCREENSHOT
                } else {
                    return false
                }
                else -> return false
            }
            return service.performGlobalAction(actionCode)
        }

        fun scroll(direction: String): Boolean {
            val service = instance ?: return false
            val dm = service.resources.displayMetrics
            val cx = dm.widthPixels * 0.5f
            val cy = dm.heightPixels * 0.5f
            return when (direction.lowercase()) {
                "down" -> service.dispatchSwipe(cx, dm.heightPixels * 0.72f, cx, dm.heightPixels * 0.25f)
                "up" -> service.dispatchSwipe(cx, dm.heightPixels * 0.28f, cx, dm.heightPixels * 0.75f)
                "left" -> service.dispatchSwipe(dm.widthPixels * 0.8f, cy, dm.widthPixels * 0.2f, cy)
                "right" -> service.dispatchSwipe(dm.widthPixels * 0.2f, cy, dm.widthPixels * 0.8f, cy)
                else -> false
            }
        }

        fun tapPercent(xPct: Float, yPct: Float): Boolean {
            val service = instance ?: return false
            val dm = service.resources.displayMetrics
            val x = (xPct.coerceIn(0.02f, 0.98f)) * dm.widthPixels
            val y = (yPct.coerceIn(0.02f, 0.98f)) * dm.heightPixels
            return service.dispatchTap(x, y)
        }

        fun clickByText(query: String): Boolean {
            val service = instance ?: return false
            return service.findAndClickText(query)
        }

        fun clearBackgroundTasksDetailed(): JSONObject {
            val service = instance ?: return JSONObject().apply {
                put("ok", false)
                put("dispatched", false)
                put("executed", false)
                put("verified", false)
                put("status", "failed")
                put("errorCode", "PERMISSION_DENIED")
                put("reason", "Accessibility service is not active.")
            }
            return service.tryClearRecentsDetailed()
        }

        fun typeTextDetailed(text: String, submit: Boolean): JSONObject {
            val service = instance ?: return JSONObject().apply {
                put("ok", false)
                put("dispatched", false)
                put("executed", false)
                put("verified", false)
                put("status", "failed")
                put("errorCode", "PERMISSION_DENIED")
                put("reason", "Accessibility service is not active.")
            }
            val result = service.findAndTypeTextDetailed(text, submit)
            if (!result.optBoolean("verified", false) && result.optString("status") == "failed") {
                mainHandler.postDelayed({
                    instance?.findAndTypeTextDetailed(text, submit)
                }, 650L)
                return JSONObject().apply {
                    put("ok", true)
                    put("dispatched", true)
                    put("executed", false)
                    put("verified", false)
                    put("status", "dispatched")
                    put("reason", "No editable target ready immediately; delayed retry scheduled and unverified.")
                }
            }
            return result
        }

        fun typeText(text: String, submit: Boolean): Boolean {
            // Honest boolean return: true only when text readback actually verified.
            val service = instance ?: return false
            return service.findAndTypeTextDetailed(text, submit).optBoolean("verified", false)
        }

        fun isSensitivePackage(packageName: String): Boolean {
            val pkg = packageName.trim().lowercase()
            if (pkg.isEmpty()) return false
            val sensitiveKeywords = listOf(
                "paisa", "phonepe", "paytm", "npci", "upiapp", "dreamplug",
                "freecharge", "mobikwik", "sbi", "icici", "hdfc", "axis",
                "kotak", "paypal", "bitwarden", "onepassword", "keepass",
                "authenticator2", "authy", "bank", "wallet", "finance", "pay"
            )
            return sensitiveKeywords.any { pkg.contains(it) }
        }

        fun isCurrentScreenSensitive(): Boolean {
            val service = instance ?: return false
            val root = service.getBestActiveRoot(preferForeign = true)
            val pkg = root?.packageName?.toString().orEmpty()
            if (isSensitivePackage(pkg)) return true
            return try {
                service.collectAllNodes().any { it.isPassword }
            } catch (_: Exception) {
                false
            }
        }

        fun longPressAt(x: Float, y: Float, durationMs: Long = 650L): Boolean {
            val service = instance ?: return false
            return service.dispatchLongPress(x, y, durationMs)
        }

        fun captureScreenshotBase64(
            maxWidth: Int = 720,
            quality: Int = 65,
            onResult: (JSONObject) -> Unit
        ) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                onResult(JSONObject().put("ok", false).put("errorCode", "UNSUPPORTED_API"))
                return
            }
            if (isCurrentScreenSensitive()) {
                onResult(JSONObject().put("ok", false).put("errorCode", "SENSITIVE_SCREEN_BLOCKED"))
                return
            }
            val service = instance
            if (service == null) {
                onResult(JSONObject().put("ok", false).put("errorCode", "SERVICE_OFF"))
                return
            }

            try {
                service.takeScreenshot(
                    android.view.Display.DEFAULT_DISPLAY,
                    service.mainExecutor,
                    object : AccessibilityService.TakeScreenshotCallback {
                        override fun onSuccess(screenshot: AccessibilityService.ScreenshotResult) {
                            var hardwareBuffer: android.hardware.HardwareBuffer? = null
                            var bitmap: Bitmap? = null
                            var scaled: Bitmap? = null
                            try {
                                val hw = screenshot.hardwareBuffer
                                hardwareBuffer = hw
                                val colorSpace = screenshot.colorSpace
                                val wrapped = Bitmap.wrapHardwareBuffer(hw, colorSpace)
                                bitmap = wrapped
                                if (wrapped == null) {
                                    onResult(JSONObject().put("ok", false).put("errorCode", "SCREENSHOT_FAILED").put("nativeErrorCode", "WRAP_NULL"))
                                    return
                                }
                                val swBitmap = wrapped.copy(Bitmap.Config.ARGB_8888, false)
                                if (swBitmap == null) {
                                    onResult(JSONObject().put("ok", false).put("errorCode", "SCREENSHOT_FAILED").put("nativeErrorCode", "COPY_NULL"))
                                    return
                                }

                                val origW = swBitmap.width
                                val origH = swBitmap.height
                                val targetW = maxWidth.coerceIn(320, 1280)
                                val targetH = if (origW > targetW) {
                                    ((targetW.toFloat() / origW.toFloat()) * origH).roundToInt()
                                } else {
                                    origH
                                }

                                val finalBitmap = if (origW != targetW || origH != targetH) {
                                    Bitmap.createScaledBitmap(swBitmap, targetW, targetH, true)
                                } else {
                                    swBitmap
                                }
                                scaled = finalBitmap

                                if (finalBitmap !== swBitmap) {
                                    swBitmap.recycle()
                                }

                                val stream = ByteArrayOutputStream()
                                val q = quality.coerceIn(40, 85)
                                finalBitmap.compress(Bitmap.CompressFormat.JPEG, q, stream)
                                val bytes = stream.toByteArray()
                                val base64Str = Base64.encodeToString(bytes, Base64.NO_WRAP)

                                val root = service.getBestActiveRoot(preferForeign = true)
                                val pkgName = root?.packageName?.toString().orEmpty()

                                val resObj = JSONObject().apply {
                                    put("ok", true)
                                    put("mimeType", "image/jpeg")
                                    put("width", finalBitmap.width)
                                    put("height", finalBitmap.height)
                                    put("packageName", pkgName)
                                    put("base64", base64Str)
                                    put("timestamp", System.currentTimeMillis())
                                }
                                onResult(resObj)
                            } catch (e: Throwable) {
                                onResult(JSONObject().put("ok", false).put("errorCode", "SCREENSHOT_FAILED").put("nativeErrorCode", e.message ?: "UNKNOWN"))
                            } finally {
                                try {
                                    hardwareBuffer?.close()
                                } catch (_: Exception) {}
                                try {
                                    bitmap?.recycle()
                                } catch (_: Exception) {}
                                try {
                                    scaled?.recycle()
                                } catch (_: Exception) {}
                            }
                        }

                        override fun onFailure(errorCode: Int) {
                            onResult(
                                JSONObject()
                                    .put("ok", false)
                                    .put("errorCode", "SCREENSHOT_FAILED")
                                    .put("nativeErrorCode", errorCode)
                            )
                        }
                    }
                )
            } catch (e: Throwable) {
                onResult(
                    JSONObject()
                        .put("ok", false)
                        .put("errorCode", "SCREENSHOT_FAILED")
                        .put("nativeErrorCode", e.message ?: "EXCEPTION")
                )
            }
        }

        fun scheduleYouTubeAutoPlay() {
            if (instance == null) return
            val delays = longArrayOf(1800L, 3000L)
            var clicked = false
            for (delay in delays) {
                mainHandler.postDelayed({
                    if (!clicked) {
                        clicked = instance?.tryAutoClickFirstYouTubeResult() == true
                    }
                }, delay)
            }
        }

        fun scheduleInAppSearch(query: String) {
            if (instance == null || query.isBlank()) return
            mainHandler.postDelayed({
                val svc = instance ?: return@postDelayed
                val typedImmediately = svc.findAndTypeText(query, true)
                if (!typedImmediately) {
                    mainHandler.postDelayed({
                        instance?.findAndTypeText(query, true)
                    }, 900L)
                }
            }, 1500L)
        }

        fun getScreenSummary(): String {
            val service = instance ?: return ""
            val root = service.getBestActiveRoot(preferForeign = true) ?: return ""
            val pkg = root.packageName?.toString().orEmpty()
            val items = mutableListOf<String>()
            val seen = HashSet<String>()
            for (node in service.collectAllNodes()) {
                if (node.isPassword) continue
                val txt = node.text?.toString()?.trim().orEmpty()
                val desc = node.contentDescription?.toString()?.trim().orEmpty()
                val label = txt.ifEmpty { desc }
                if (label.length in 2..80 && seen.add(label)) {
                    items.add(label)
                    if (items.size >= 15) break
                }
            }
            return "Active app: $pkg\nVisible items: ${items.joinToString(" | ")}"
        }
    }
}
