package com.nexus.assistant

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.ArrayDeque

class NexusAccessibilityService : AccessibilityService() {

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Active window inspection and gestures are executed on demand by user commands
    }

    override fun onInterrupt() {
        // No continuous interruption cleanup needed
    }

    override fun onUnbind(intent: Intent?): Boolean {
        if (instance === this) {
            instance = null
        }
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        super.onDestroy()
    }

    private fun dispatchTap(x: Float, y: Float, durationMs: Long = 90L): Boolean {
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    private fun dispatchSwipe(startX: Float, startY: Float, endX: Float, endY: Float, durationMs: Long = 320L): Boolean {
        val path = Path().apply {
            moveTo(startX, startY)
            lineTo(endX, endY)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    private fun collectAllNodes(): List<AccessibilityNodeInfo> {
        val root = rootInActiveWindow ?: return emptyList()
        val list = mutableListOf<AccessibilityNodeInfo>()
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        while (queue.isNotEmpty() && list.size < 450) {
            val node = queue.removeFirst()
            list.add(node)
            for (i in 0 until node.childCount) {
                val child = node.getChild(i)
                if (child != null) queue.add(child)
            }
        }
        return list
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

    private fun findAndTypeText(text: String, submit: Boolean): Boolean {
        val nodes = collectAllNodes()
        var target: AccessibilityNodeInfo? = nodes.firstOrNull { it.isEditable && it.isFocused }
            ?: nodes.firstOrNull { it.isEditable }

        if (target == null) {
            val searchTrigger = nodes.firstOrNull { node ->
                val desc = node.contentDescription?.toString()?.lowercase().orEmpty()
                val txt = node.text?.toString()?.lowercase().orEmpty()
                val id = node.viewIdResourceName?.lowercase().orEmpty()
                (desc.contains("search") || txt.contains("search") || id.contains("search")) &&
                    (node.isClickable || node.parent?.isClickable == true)
            }
            if (searchTrigger != null) {
                clickSelfOrParent(searchTrigger)
                return false
            }
            return false
        }

        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        val setOk = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)

        if (submit) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
            }
            mainHandler.postDelayed({
                val refreshed = collectAllNodes()
                val submitBtn = refreshed.firstOrNull { node ->
                    val desc = node.contentDescription?.toString()?.lowercase().orEmpty()
                    val txt = node.text?.toString()?.lowercase().orEmpty()
                    !node.isEditable &&
                        (desc == "search" || desc == "go" || txt == "search" || txt == "go")
                }
                if (submitBtn != null) {
                    clickSelfOrParent(submitBtn)
                }
            }, 350L)
        }
        return setOk
    }

    private fun tryAutoClickFirstYouTubeResult(): Boolean {
        val root = rootInActiveWindow ?: return false
        val pkg = root.packageName?.toString().orEmpty()
        if (!pkg.contains("youtube", ignoreCase = true)) return false

        val metrics = resources.displayMetrics
        val screenH = metrics.heightPixels
        val screenW = metrics.widthPixels
        val nodes = collectAllNodes()

        // If already inside a watching player (like/dislike/subscribe/pause controls visible), stop clicking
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

        // Fallback tap on first video thumbnail/title area in YouTube search results
        return dispatchTap(screenW * 0.45f, screenH * 0.34f)
    }

    companion object {
        private val mainHandler = Handler(Looper.getMainLooper())

        @Volatile
        var instance: NexusAccessibilityService? = null
            private set

        fun isRunning(): Boolean = instance != null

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

        fun typeText(text: String, submit: Boolean): Boolean {
            val service = instance ?: return false
            val typed = service.findAndTypeText(text, submit)
            if (!typed) {
                mainHandler.postDelayed({
                    instance?.findAndTypeText(text, submit)
                }, 650L)
            }
            return true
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
            val root = service.rootInActiveWindow ?: return ""
            val pkg = root.packageName?.toString().orEmpty()
            val items = mutableListOf<String>()
            val seen = HashSet<String>()
            for (node in service.collectAllNodes()) {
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
