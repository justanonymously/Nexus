package com.nexus.assistant

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.app.SearchManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.AlarmClock
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.view.KeyEvent
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.Locale

class NexusNativeBridge(
    private val context: Context,
    private val permissionRequester: ((Array<String>) -> Unit)? = null
) {

    private val cameraManager: CameraManager? =
        context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
    private val audioManager: AudioManager? =
        context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var torchEnabledState = false
    private val torchCameraIds = mutableListOf<String>()
    private var torchCameraId: String? = null
    private var torchCallbackRegistered = false

    private var tts: TextToSpeech? = null
    @Volatile
    private var ttsReady = false

    private val torchCallback = object : CameraManager.TorchCallback() {
        override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
            if (cameraId == torchCameraId || torchCameraIds.contains(cameraId)) {
                torchEnabledState = enabled
            }
        }
    }

    init {
        initTorch()
        initTts()
    }

    private fun initTorch() {
        val cm = cameraManager ?: return
        try {
            torchCameraIds.clear()
            val backFlashIds = mutableListOf<String>()
            val otherFlashIds = mutableListOf<String>()
            for (id in cm.cameraIdList) {
                val chars = cm.getCameraCharacteristics(id)
                val hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
                if (!hasFlash) continue
                val lensFacing = chars.get(CameraCharacteristics.LENS_FACING)
                if (lensFacing == CameraCharacteristics.LENS_FACING_BACK) {
                    backFlashIds.add(id)
                } else {
                    otherFlashIds.add(id)
                }
            }
            torchCameraIds.addAll(backFlashIds)
            torchCameraIds.addAll(otherFlashIds)
            torchCameraId = torchCameraIds.firstOrNull()
            if (torchCameraId != null && !torchCallbackRegistered) {
                cm.registerTorchCallback(torchCallback, mainHandler)
                torchCallbackRegistered = true
            }
        } catch (_: Exception) {
            // Camera flash unavailable
        }
    }

    private fun initTts() {
        try {
            tts = TextToSpeech(context.applicationContext) { status ->
                if (status == TextToSpeech.SUCCESS) {
                    tts?.language = Locale.US
                    ttsReady = true
                }
            }
        } catch (_: Exception) {
            ttsReady = false
        }
    }

    fun shutdown() {
        try {
            if (torchCallbackRegistered) {
                cameraManager?.unregisterTorchCallback(torchCallback)
                torchCallbackRegistered = false
            }
        } catch (_: Exception) {
            // Ignore cleanup errors
        }
        try {
            tts?.stop()
            tts?.shutdown()
            tts = null
            ttsReady = false
        } catch (_: Exception) {
            // Ignore cleanup errors
        }
    }

    @JavascriptInterface
    fun isNativeAndroid(): Boolean = true

    @JavascriptInterface
    @Suppress("DEPRECATION")
    fun getInstalledApps(): String {
        val result = JSONArray()
        return try {
            val pm = context.packageManager
            val launcherIntent = Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
            }
            val resolved = pm.queryIntentActivities(launcherIntent, PackageManager.MATCH_ALL)
            val seenPackages = HashSet<String>()
            val items = mutableListOf<Pair<String, String>>()

            for (info in resolved) {
                val pkg = info.activityInfo?.packageName ?: continue
                if (pkg == context.packageName || !seenPackages.add(pkg)) continue
                val label = info.loadLabel(pm)?.toString()?.trim().orEmpty().ifEmpty { pkg }
                items.add(label to pkg)
            }

            items.sortBy { it.first.lowercase() }
            for ((name, pkg) in items) {
                result.put(
                    JSONObject().apply {
                        put("name", name)
                        put("packageName", pkg)
                    }
                )
            }
            result.toString()
        } catch (_: Exception) {
            "[]"
        }
    }

    private fun resolveAppPackage(query: String): Pair<String, String>? {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return null

        val aliases = mapOf(
            "yt" to "com.google.android.youtube",
            "youtube" to "com.google.android.youtube",
            "wa" to "com.whatsapp",
            "whatsapp" to "com.whatsapp",
            "ig" to "com.instagram.android",
            "insta" to "com.instagram.android",
            "instagram" to "com.instagram.android",
            "fb" to "com.facebook.katana",
            "facebook" to "com.facebook.katana",
            "chrome" to "com.android.chrome",
            "browser" to "com.android.chrome",
            "maps" to "com.google.android.apps.maps",
            "google maps" to "com.google.android.apps.maps",
            "gmail" to "com.google.android.gm",
            "spotify" to "com.spotify.music",
            "play store" to "com.android.vending",
            "playstore" to "com.android.vending",
            "telegram" to "org.telegram.messenger",
            "snapchat" to "com.snapchat.android",
            "snap" to "com.snapchat.android",
            "amazon" to "in.amazon.mShop.android.shopping",
            "flipkart" to "com.flipkart.android"
        )

        val aliasPkg = aliases[q]
        if (aliasPkg != null && context.packageManager.getLaunchIntentForPackage(aliasPkg) != null) {
            return aliasPkg to query.trim()
        }

        return try {
            val pm = context.packageManager
            val launcherIntent = Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
            }
            @Suppress("DEPRECATION")
            val resolved = pm.queryIntentActivities(launcherIntent, PackageManager.MATCH_ALL)
            var bestPkg = ""
            var bestName = ""

            for (info in resolved) {
                val pkg = info.activityInfo?.packageName ?: continue
                if (pkg == context.packageName) continue
                val label = info.loadLabel(pm)?.toString()?.trim().orEmpty()
                val lowerLabel = label.lowercase()
                if (lowerLabel == q) {
                    bestPkg = pkg
                    bestName = label
                    break
                }
                if (bestPkg.isEmpty() && (lowerLabel.contains(q) || pkg.lowercase().contains(q))) {
                    bestPkg = pkg
                    bestName = label.ifEmpty { pkg }
                }
            }
            if (bestPkg.isNotEmpty()) bestPkg to bestName else null
        } catch (_: Exception) {
            null
        }
    }

    @JavascriptInterface
    fun launchAppByPackage(packageName: String): Boolean {
        if (packageName.isBlank()) return false
        return try {
            val launchIntent = context.packageManager.getLaunchIntentForPackage(packageName)
                ?: return false
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(launchIntent)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun launchAppByName(query: String): String {
        val hit = resolveAppPackage(query) ?: return ""
        return if (launchAppByPackage(hit.first)) hit.second else ""
    }

    @JavascriptInterface
    fun openUrl(rawUrl: String): Boolean {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return false
        val url = if (trimmed.contains("://") ||
            trimmed.startsWith("tel:") ||
            trimmed.startsWith("smsto:") ||
            trimmed.startsWith("sms:") ||
            trimmed.startsWith("mailto:") ||
            trimmed.startsWith("geo:")
        ) {
            trimmed
        } else {
            "https://$trimmed"
        }
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun searchWeb(query: String): Boolean {
        val q = query.trim()
        if (q.isEmpty()) return false
        val encoded = URLEncoder.encode(q, "UTF-8")
        return openUrl("https://www.google.com/search?q=$encoded")
    }

    @JavascriptInterface
    fun playYouTube(query: String, autoPlay: Boolean): Boolean {
        val q = query.trim()
        if (q.isEmpty()) {
            return launchAppByPackage("com.google.android.youtube") ||
                openUrl("https://m.youtube.com")
        }
        val encoded = URLEncoder.encode(q, "UTF-8")
        val ytUrl = "https://www.youtube.com/results?search_query=$encoded"
        val ytPkg = "com.google.android.youtube"

        return try {
            val ytInstalled = context.packageManager.getLaunchIntentForPackage(ytPkg) != null
            if (ytInstalled) {
                val searchIntent = Intent(Intent.ACTION_SEARCH).apply {
                    setPackage(ytPkg)
                    putExtra(SearchManager.QUERY, q)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                try {
                    context.startActivity(searchIntent)
                } catch (_: Exception) {
                    val viewIntent = Intent(Intent.ACTION_VIEW, Uri.parse(ytUrl)).apply {
                        setPackage(ytPkg)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(viewIntent)
                }
                if (autoPlay && NexusAccessibilityService.isRunning()) {
                    NexusAccessibilityService.scheduleYouTubeAutoPlay()
                }
                true
            } else {
                openUrl(ytUrl)
            }
        } catch (_: Exception) {
            openUrl(ytUrl)
        }
    }

    @JavascriptInterface
    fun searchInApp(appQuery: String, searchQuery: String): String {
        val app = appQuery.trim().lowercase()
        val q = searchQuery.trim()
        if (q.isEmpty()) {
            val opened = launchAppByName(app)
            return if (opened.isNotEmpty()) "Opened $opened." else ""
        }

        val encoded = URLEncoder.encode(q, "UTF-8")
        if (app.contains("youtube") || app == "yt") {
            val ok = playYouTube(q, true)
            return if (ok) "Searching & opening \"$q\" on YouTube." else ""
        }
        if (app.contains("google") || app.contains("chrome") || app.contains("browser") || app.contains("web")) {
            val ok = searchWeb(q)
            return if (ok) "Searching \"$q\" in your browser." else ""
        }
        if (app.contains("map")) {
            val ok = navigateMaps(q)
            return if (ok) "Searching \"$q\" on Google Maps." else ""
        }
        if (app.contains("play store") || app.contains("playstore")) {
            val ok = openUrl("https://play.google.com/store/search?q=$encoded&c=apps")
            return if (ok) "Searching \"$q\" on Google Play Store." else ""
        }
        if (app.contains("spotify")) {
            val ok = openUrl("spotify:search:$encoded") ||
                openUrl("https://open.spotify.com/search/$encoded")
            return if (ok) "Searching \"$q\" on Spotify." else ""
        }

        val resolved = resolveAppPackage(app) ?: return ""
        val launched = launchAppByPackage(resolved.first)
        if (!launched) return ""

        if (NexusAccessibilityService.isRunning()) {
            NexusAccessibilityService.scheduleInAppSearch(q)
            return "Opened ${resolved.second} and entered search for \"$q\"."
        }
        return "Opened ${resolved.second}. Enable NEXUS Accessibility Service to auto-type searches inside any app."
    }

    @JavascriptInterface
    fun navigateMaps(destination: String): Boolean {
        val dest = destination.trim()
        if (dest.isEmpty()) return false
        val encoded = URLEncoder.encode(dest, "UTF-8")
        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=$encoded")).apply {
                setPackage("com.google.android.apps.maps")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            openUrl("https://www.google.com/maps/search/?api=1&query=$encoded")
        }
    }

    @JavascriptInterface
    fun dialOrCall(phoneNumber: String, directCall: Boolean): Boolean {
        val clean = phoneNumber.replace(Regex("[^0-9+*#]"), "")
        if (clean.isEmpty()) {
            return openUrl("tel:")
        }
        val canCall = directCall && ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CALL_PHONE
        ) == PackageManager.PERMISSION_GRANTED
        val action = if (canCall) Intent.ACTION_CALL else Intent.ACTION_DIAL
        return try {
            val intent = Intent(action, Uri.parse("tel:$clean")).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun openSms(phoneNumber: String, body: String): Boolean {
        val clean = phoneNumber.replace(Regex("[^0-9+*#]"), "")
        return try {
            val intent = Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:$clean")).apply {
                if (body.isNotBlank()) putExtra("sms_body", body)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun sendWhatsApp(message: String): Boolean {
        val msg = message.trim()
        val waPkg = "com.whatsapp"
        return try {
            if (msg.isEmpty()) {
                launchAppByPackage(waPkg) || openUrl("https://wa.me/")
            } else if (context.packageManager.getLaunchIntentForPackage(waPkg) != null) {
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    setPackage(waPkg)
                    putExtra(Intent.EXTRA_TEXT, msg)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                true
            } else {
                val encoded = URLEncoder.encode(msg, "UTF-8")
                openUrl("https://wa.me/?text=$encoded")
            }
        } catch (_: Exception) {
            val encoded = URLEncoder.encode(msg, "UTF-8")
            openUrl("https://wa.me/?text=$encoded")
        }
    }

    @JavascriptInterface
    fun setClockTimer(seconds: Int, label: String): Boolean {
        if (seconds <= 0) return false
        return try {
            val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
                putExtra(AlarmClock.EXTRA_LENGTH, seconds)
                if (label.isNotBlank()) putExtra(AlarmClock.EXTRA_MESSAGE, label)
                putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun setClockAlarm(hour24: Int, minute: Int, label: String): Boolean {
        return try {
            val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                putExtra(AlarmClock.EXTRA_HOUR, hour24.coerceIn(0, 23))
                putExtra(AlarmClock.EXTRA_MINUTES, minute.coerceIn(0, 59))
                if (label.isNotBlank()) putExtra(AlarmClock.EXTRA_MESSAGE, label)
                putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun resolveAudioStream(stream: String): Int {
        return when (stream.lowercase()) {
            "ring" -> AudioManager.STREAM_RING
            "alarm" -> AudioManager.STREAM_ALARM
            "notification" -> AudioManager.STREAM_NOTIFICATION
            "call" -> AudioManager.STREAM_VOICE_CALL
            else -> AudioManager.STREAM_MUSIC
        }
    }

    @JavascriptInterface
    fun adjustVolume(stream: String, delta: Int): Int {
        val am = audioManager ?: return -1
        val streamType = resolveAudioStream(stream)
        val direction = when {
            delta > 0 -> AudioManager.ADJUST_RAISE
            delta < 0 -> AudioManager.ADJUST_LOWER
            else -> AudioManager.ADJUST_SAME
        }
        return try {
            am.adjustStreamVolume(streamType, direction, AudioManager.FLAG_SHOW_UI)
            val max = am.getStreamMaxVolume(streamType).coerceAtLeast(1)
            val cur = am.getStreamVolume(streamType)
            (cur * 100) / max
        } catch (_: Exception) {
            -1
        }
    }

    @JavascriptInterface
    fun setVolumePercent(stream: String, percent: Int): Int {
        val am = audioManager ?: return -1
        val streamType = resolveAudioStream(stream)
        val clamped = percent.coerceIn(0, 100)
        return try {
            val max = am.getStreamMaxVolume(streamType).coerceAtLeast(1)
            val target = Math.round((clamped / 100f) * max)
            am.setStreamVolume(streamType, target, AudioManager.FLAG_SHOW_UI)
            (am.getStreamVolume(streamType) * 100) / max
        } catch (_: Exception) {
            -1
        }
    }

    @JavascriptInterface
    fun setMute(muted: Boolean): Boolean {
        val am = audioManager ?: return false
        return try {
            val dir = if (muted) AudioManager.ADJUST_MUTE else AudioManager.ADJUST_UNMUTE
            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, dir, AudioManager.FLAG_SHOW_UI)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun mediaControl(action: String): Boolean {
        val am = audioManager ?: return false
        val keyCode = when (action.lowercase()) {
            "play", "pause", "play-pause", "toggle" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
            "previous", "prev" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            "stop" -> KeyEvent.KEYCODE_MEDIA_STOP
            else -> return false
        }
        return try {
            am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
            am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun canWriteSettings(): Boolean {
        return Settings.System.canWrite(context)
    }

    @JavascriptInterface
    fun requestWriteSettingsPermission(): Boolean {
        return openSystemSettings("write-settings")
    }

    @JavascriptInterface
    fun setBrightnessPercent(percent: Int): Boolean {
        if (!Settings.System.canWrite(context)) {
            requestWriteSettingsPermission()
            return false
        }
        val clamped = percent.coerceIn(1, 100)
        val value = (clamped * 255) / 100
        return try {
            Settings.System.putInt(
                context.contentResolver,
                Settings.System.SCREEN_BRIGHTNESS_MODE,
                Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
            )
            Settings.System.putInt(
                context.contentResolver,
                Settings.System.SCREEN_BRIGHTNESS,
                value.coerceIn(1, 255)
            )
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun vibrate(durationMs: Long): Boolean {
        val safeDuration = durationMs.coerceIn(25L, 1200L)
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                val vib = vm?.defaultVibrator ?: return false
                vib.vibrate(VibrationEffect.createOneShot(safeDuration, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                val vib = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return false
                vib.vibrate(VibrationEffect.createOneShot(safeDuration, VibrationEffect.DEFAULT_AMPLITUDE))
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun openSystemSettings(screen: String): Boolean {
        return try {
            val intent = when (screen) {
                "wifi" -> Intent(Settings.ACTION_WIFI_SETTINGS)
                "bluetooth" -> Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
                "display" -> Intent(Settings.ACTION_DISPLAY_SETTINGS)
                "sound" -> Intent(Settings.ACTION_SOUND_SETTINGS)
                "battery" -> Intent(Intent.ACTION_POWER_USAGE_SUMMARY)
                "storage" -> Intent(Settings.ACTION_INTERNAL_STORAGE_SETTINGS)
                "location" -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
                "apps" -> Intent(Settings.ACTION_APPLICATION_SETTINGS)
                "notifications" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                        putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    }
                } else {
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
                }
                "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                "overlay" -> Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${context.packageName}")
                )
                "write-settings" -> Intent(
                    Settings.ACTION_MANAGE_WRITE_SETTINGS,
                    Uri.parse("package:${context.packageName}")
                )
                "app-details" -> Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:${context.packageName}")
                )
                else -> Intent(Settings.ACTION_SETTINGS)
            }.apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            try {
                val fallback = Intent(Settings.ACTION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(fallback)
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    @JavascriptInterface
    fun hasTorch(): Boolean {
        if (torchCameraIds.isEmpty()) initTorch()
        return torchCameraIds.isNotEmpty()
    }

    @JavascriptInterface
    fun isTorchEnabled(): Boolean = torchEnabledState

    @JavascriptInterface
    fun setTorchEnabled(enabled: Boolean): Boolean {
        if (torchCameraIds.isEmpty()) initTorch()
        val cm = cameraManager ?: return false
        for (id in torchCameraIds) {
            try {
                cm.setTorchMode(id, enabled)
                torchCameraId = id
                torchEnabledState = enabled
                return true
            } catch (_: Exception) {
                // Try next flash-capable camera ID on multi-lens OPPO hardware
            }
        }
        return false
    }

    @JavascriptInterface
    fun toggleTorch(): Boolean {
        return setTorchEnabled(!torchEnabledState)
    }

    @JavascriptInterface
    fun canDrawOverlays(): Boolean = Settings.canDrawOverlays(context)

    @JavascriptInterface
    fun requestOverlayPermission(): Boolean {
        return openSystemSettings("overlay")
    }

    @JavascriptInterface
    fun isOverlayRunning(): Boolean = NexusOverlayService.isServiceRunning

    @JavascriptInterface
    fun setOverlayEnabled(enabled: Boolean): Boolean {
        if (enabled && !Settings.canDrawOverlays(context)) {
            requestOverlayPermission()
            return false
        }
        return try {
            val intent = Intent(context, NexusOverlayService::class.java)
            if (enabled) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } else {
                intent.action = NexusOverlayService.ACTION_STOP
                context.stopService(Intent(context, NexusOverlayService::class.java))
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun isAccessibilityEnabled(): Boolean {
        if (NexusAccessibilityService.isRunning()) return true
        return try {
            val enabledServices = Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
            ) ?: return false
            val expected = ComponentName(context, NexusAccessibilityService::class.java)
                .flattenToString()
            enabledServices.split(':').any { it.equals(expected, ignoreCase = true) }
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun openAccessibilitySettings(): Boolean {
        return openSystemSettings("accessibility")
    }

    @JavascriptInterface
    fun performGlobalAction(action: String): Boolean {
        return NexusAccessibilityService.performAction(action)
    }

    @JavascriptInterface
    fun accessibilityScroll(direction: String): Boolean {
        return NexusAccessibilityService.scroll(direction)
    }

    @JavascriptInterface
    fun accessibilityClickText(query: String): Boolean {
        return NexusAccessibilityService.clickByText(query)
    }

    @JavascriptInterface
    fun accessibilityTypeText(text: String, submit: Boolean): Boolean {
        return NexusAccessibilityService.typeText(text, submit)
    }

    @JavascriptInterface
    fun accessibilityTapPercent(xPct: Float, yPct: Float): Boolean {
        return NexusAccessibilityService.tapPercent(xPct, yPct)
    }

    @JavascriptInterface
    fun getScreenSummary(): String {
        return NexusAccessibilityService.getScreenSummary()
    }

    @JavascriptInterface
    fun requestRuntimePermission(permissionType: String): Boolean {
        val perm = when (permissionType) {
            "microphone" -> Manifest.permission.RECORD_AUDIO
            "camera" -> Manifest.permission.CAMERA
            "call" -> Manifest.permission.CALL_PHONE
            "notifications" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Manifest.permission.POST_NOTIFICATIONS
            } else {
                return true
            }
            else -> return false
        }
        val granted = ContextCompat.checkSelfPermission(context, perm) ==
            PackageManager.PERMISSION_GRANTED
        if (granted) return true
        permissionRequester?.invoke(arrayOf(perm))
        return false
    }

    @JavascriptInterface
    fun hasRuntimePermission(permissionType: String): Boolean {
        val perm = when (permissionType) {
            "microphone" -> Manifest.permission.RECORD_AUDIO
            "camera" -> Manifest.permission.CAMERA
            "call" -> Manifest.permission.CALL_PHONE
            "notifications" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Manifest.permission.POST_NOTIFICATIONS
            } else {
                return true
            }
            else -> return false
        }
        return ContextCompat.checkSelfPermission(context, perm) ==
            PackageManager.PERMISSION_GRANTED
    }

    @JavascriptInterface
    fun isNativeTtsAvailable(): Boolean = tts != null

    @JavascriptInterface
    fun speakNative(text: String, rate: Float, pitch: Float): Boolean {
        val engine = tts ?: return false
        if (!ttsReady || text.isBlank()) return false
        return try {
            engine.setSpeechRate(rate.coerceIn(0.6f, 1.5f))
            engine.setPitch(pitch.coerceIn(0.5f, 1.4f))
            engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "nexus-${System.currentTimeMillis()}")
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun stopNativeSpeech() {
        try {
            tts?.stop()
        } catch (_: Exception) {
            // Ignore stop error
        }
    }

    @JavascriptInterface
    fun scheduleNativeAlarm(id: String, title: String, note: String, triggerAtMs: Long): Boolean {
        if (id.isBlank()) return false
        return try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                ?: return false
            val intent = Intent(context, NexusReminderReceiver::class.java).apply {
                putExtra(NexusReminderReceiver.EXTRA_ID, id)
                putExtra(NexusReminderReceiver.EXTRA_TITLE, title)
                putExtra(NexusReminderReceiver.EXTRA_NOTE, note)
            }
            val pendingIntent = PendingIntent.getBroadcast(
                context,
                id.hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val safeTriggerMs = maxOf(triggerAtMs, System.currentTimeMillis() + 1000L)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (alarmManager.canScheduleExactAlarms()) {
                    alarmManager.setExactAndAllowWhileIdle(
                        AlarmManager.RTC_WAKEUP,
                        safeTriggerMs,
                        pendingIntent
                    )
                } else {
                    alarmManager.setAndAllowWhileIdle(
                        AlarmManager.RTC_WAKEUP,
                        safeTriggerMs,
                        pendingIntent
                    )
                }
            } else {
                alarmManager.setExactAndAllowWhileIdle(
                    AlarmManager.RTC_WAKEUP,
                    safeTriggerMs,
                    pendingIntent
                )
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun cancelNativeAlarm(id: String) {
        if (id.isBlank()) return
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                ?: return
            val intent = Intent(context, NexusReminderReceiver::class.java)
            val pendingIntent = PendingIntent.getBroadcast(
                context,
                id.hashCode(),
                intent,
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
            ) ?: return
            alarmManager.cancel(pendingIntent)
            pendingIntent.cancel()
        } catch (_: Exception) {
            // Ignore cancel failures
        }
    }

    @JavascriptInterface
    fun getDeviceInfo(): String {
        return try {
            val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
            var level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
            var charging = bm?.isCharging ?: false

            if (level < 0 || level > 100) {
                val batteryStatus = context.registerReceiver(
                    null,
                    IntentFilter(Intent.ACTION_BATTERY_CHANGED)
                )
                val rawLevel = batteryStatus?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
                val scale = batteryStatus?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
                if (rawLevel >= 0 && scale > 0) {
                    level = (rawLevel * 100) / scale
                }
                val status = batteryStatus?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
                charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                    status == BatteryManager.BATTERY_STATUS_FULL
            }

            val manufacturer = Build.MANUFACTURER.orEmpty().trim()
            val model = Build.MODEL.orEmpty().trim()
            val fullModel = if (model.lowercase().startsWith(manufacturer.lowercase())) {
                model
            } else {
                "$manufacturer $model".trim()
            }

            val musicMax = audioManager?.getStreamMaxVolume(AudioManager.STREAM_MUSIC)?.coerceAtLeast(1) ?: 1
            val musicCur = audioManager?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: 0
            val mediaVolPct = (musicCur * 100) / musicMax

            val rawBright = try {
                Settings.System.getInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS)
            } catch (_: Exception) {
                128
            }
            val brightnessPct = ((rawBright.coerceIn(0, 255) * 100) / 255)

            JSONObject().apply {
                put("model", fullModel.ifEmpty { "Android Device" })
                put("androidVersion", "Android ${Build.VERSION.RELEASE}")
                if (level in 0..100) {
                    put("batteryLevel", level)
                }
                put("batteryCharging", charging)
                put("mediaVolumePct", mediaVolPct)
                put("brightnessPct", brightnessPct)
                put("torchOn", torchEnabledState)
                put("overlayGranted", Settings.canDrawOverlays(context))
                put("accessibilityEnabled", isAccessibilityEnabled())
                put("writeSettingsGranted", Settings.System.canWrite(context))
            }.toString()
        } catch (_: Exception) {
            "{}"
        }
    }
}
