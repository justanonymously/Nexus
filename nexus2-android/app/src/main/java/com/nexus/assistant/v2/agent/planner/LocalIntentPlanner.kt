package com.nexus.assistant.v2.agent.planner

import com.nexus.assistant.v2.core.model.ActionSource
import com.nexus.assistant.v2.core.model.ToolCall
import java.util.UUID

data class PlannedTurn(
    val routeSource: String, // LOCAL_INTENT | LOCAL_GEMMA | OPT_IN_CLOUD
    val replyText: String,
    val calls: List<ToolCall> = emptyList(),
)

/**
 * Pure Kotlin deterministic offline planner for common device/app/screen intents.
 * Lets NEXUS 2 execute governed ToolCalls immediately on-device even before the
 * 2.6 GB Gemma 4 E2B weights are downloaded.
 */
object LocalIntentPlanner {
    private val APP_KEYWORDS = mapOf(
        "youtube" to "com.google.android.youtube",
        "yt" to "com.google.android.youtube",
        "whatsapp" to "com.whatsapp",
        "chrome" to "com.android.chrome",
        "browser" to "com.android.chrome",
        "maps" to "com.google.android.apps.maps",
        "gmail" to "com.google.android.gm",
        "spotify" to "com.spotify.music",
        "telegram" to "org.telegram.messenger",
        "instagram" to "com.instagram.android",
        "settings" to "com.android.settings",
        "play store" to "com.android.vending",
    )

    fun plan(userInput: String, source: ActionSource = ActionSource.USER_DIRECT): PlannedTurn? {
        val raw = userInput.trim()
        val lower = raw.lowercase()
        if (lower.isEmpty()) return null

        fun call(tool: String, args: Map<String, String> = emptyMap(), expected: String = "", pkg: String? = null) =
            ToolCall(
                callId = "plan-${UUID.randomUUID().toString().take(8)}",
                toolName = tool,
                arguments = args,
                expectedChange = expected,
                source = source,
                targetPackage = pkg,
            )

        return when {
            lower.contains("battery") || lower.contains("charge") ->
                PlannedTurn("LOCAL_INTENT", "Checking battery status.", listOf(call("device.battery.read", expected = "Read battery telemetry")))

            lower.contains("storage") || lower.contains("free space") ->
                PlannedTurn("LOCAL_INTENT", "Checking internal storage.", listOf(call("device.storage.read", expected = "Read free storage")))

            lower.contains("ram") || lower.contains("memory usage") ->
                PlannedTurn("LOCAL_INTENT", "Checking available RAM.", listOf(call("device.memory.read", expected = "Read memory status")))

            lower.contains("wifi") && (lower.contains("status") || lower.contains("connected") || lower.contains("internet") || lower.contains("online")) ->
                PlannedTurn("LOCAL_INTENT", "Checking connectivity.", listOf(call("device.connectivity.read")))

            lower.contains("flashlight on") || lower.contains("torch on") || lower == "turn on flashlight" || lower == "turn on torch" ->
                PlannedTurn("LOCAL_INTENT", "Turning flashlight ON.", listOf(call("device.torch.set", mapOf("enabled" to "true"), "Enable flashlight")))

            lower.contains("flashlight off") || lower.contains("torch off") || lower == "turn off flashlight" || lower == "turn off torch" ->
                PlannedTurn("LOCAL_INTENT", "Turning flashlight OFF.", listOf(call("device.torch.set", mapOf("enabled" to "false"), "Disable flashlight")))

            lower.contains("next song") || lower.contains("next track") ->
                PlannedTurn("LOCAL_INTENT", "Skipping to next track.", listOf(call("device.media.control", mapOf("command" to "next"))))

            lower.contains("previous song") || lower.contains("previous track") ->
                PlannedTurn("LOCAL_INTENT", "Going to previous track.", listOf(call("device.media.control", mapOf("command" to "previous"))))

            lower.contains("pause music") || lower.contains("play music") || lower.contains("play pause") ->
                PlannedTurn("LOCAL_INTENT", "Toggling media playback.", listOf(call("device.media.control", mapOf("command" to "play-pause"))))

            lower.contains("screenshot") ->
                PlannedTurn("LOCAL_INTENT", "Taking screenshot.", listOf(call("screen.screenshot")))

            lower.contains("read screen") || lower.contains("what is on my screen") || lower.contains("observe screen") ->
                PlannedTurn("LOCAL_INTENT", "Observing active screen.", listOf(call("screen.observe")))

            lower.contains("scroll down") ->
                PlannedTurn("LOCAL_INTENT", "Scrolling down.", listOf(call("screen.scroll", mapOf("direction" to "down"))))

            lower.contains("scroll up") ->
                PlannedTurn("LOCAL_INTENT", "Scrolling up.", listOf(call("screen.scroll", mapOf("direction" to "up"))))

            lower == "go home" || lower == "home screen" ->
                PlannedTurn("LOCAL_INTENT", "Going home.", listOf(call("screen.global_action", mapOf("action" to "home"))))

            lower == "go back" || lower == "back" ->
                PlannedTurn("LOCAL_INTENT", "Going back.", listOf(call("screen.global_action", mapOf("action" to "back"))))

            lower.contains("notifications") && (lower.contains("read") || lower.contains("list") || lower.contains("show") || lower.contains("check")) ->
                PlannedTurn("LOCAL_INTENT", "Reading recent notifications.", listOf(call("notifications.list")))

            lower.startsWith("volume ") || lower.contains("set volume") -> {
                val pct = Regex("\\d{1,3}").find(lower)?.value?.toIntOrNull()?.coerceIn(0, 100) ?: 50
                val stream = when {
                    lower.contains("alarm") -> "alarm"
                    lower.contains("ring") -> "ring"
                    lower.contains("notif") -> "notification"
                    else -> "media"
                }
                PlannedTurn("LOCAL_INTENT", "Setting $stream volume to $pct%.", listOf(call("device.volume.set", mapOf("stream" to stream, "percent" to pct.toString()))))
            }

            lower.startsWith("brightness ") || lower.contains("set brightness") -> {
                val pct = Regex("\\d{1,3}").find(lower)?.value?.toIntOrNull()?.coerceIn(5, 100) ?: 50
                PlannedTurn("LOCAL_INTENT", "Setting brightness to $pct%.", listOf(call("device.brightness.set", mapOf("percent" to pct.toString()))))
            }

            lower.startsWith("search ") || lower.startsWith("google ") -> {
                val q = raw.substringAfter(' ').trim()
                if (q.isNotEmpty()) PlannedTurn("LOCAL_INTENT", "Searching web for '$q'.", listOf(call("apps.search_web", mapOf("query" to q))))
                else null
            }

            lower.startsWith("play ") && lower.contains("youtube") -> {
                val q = raw.replace(Regex("(?i)^play\\s+|\\s+on\\s+youtube$"), "").trim()
                PlannedTurn("LOCAL_INTENT", "Playing '$q' on YouTube.", listOf(call("apps.youtube.play", mapOf("query" to q))))
            }

            lower.startsWith("navigate to ") || lower.startsWith("directions to ") -> {
                val dest = raw.replace(Regex("(?i)^(navigate|directions)\\s+to\\s+"), "").trim()
                PlannedTurn("LOCAL_INTENT", "Opening Maps for '$dest'.", listOf(call("apps.maps.navigate", mapOf("destination" to dest))))
            }

            lower.startsWith("remind me to ") -> {
                val mins = Regex("in\\s+(\\d+)\\s*(min|minute|minutes)").find(lower)?.groupValues?.get(1)?.toIntOrNull() ?: 10
                val title = raw.replace(Regex("(?i)^remind\\s+me\\s+to\\s+|\\s+in\\s+\\d+\\s*(min|minute|minutes).*$"), "").trim().ifBlank { "Reminder" }
                PlannedTurn("LOCAL_INTENT", "Setting reminder '$title' in $mins min.", listOf(call("device.reminder.set", mapOf("title" to title, "minutesFromNow" to mins.toString()))))
            }

            lower.startsWith("call ") -> {
                val target = raw.substringAfter(' ').trim()
                if (target.isNotEmpty()) PlannedTurn("LOCAL_INTENT", "Preparing call to $target (confirmation required).", listOf(call("comm.call.place", mapOf("target" to target), "Place phone call")))
                else null
            }

            lower.startsWith("open ") -> {
                val target = raw.substringAfter(' ').trim().lowercase()
                val pkg = APP_KEYWORDS[target] ?: target
                PlannedTurn("LOCAL_INTENT", "Launching $target.", listOf(call("apps.launch", mapOf("packageName" to pkg), "Open app $target", pkg = pkg)))
            }

            else -> null
        }
    }
}
