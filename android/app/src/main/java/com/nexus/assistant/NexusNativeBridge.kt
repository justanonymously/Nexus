package com.nexus.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.AlarmManager
import android.app.AppOpsManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.SearchManager
import android.app.usage.UsageStatsManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.ImageFormat
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.TotalCaptureResult
import android.media.AudioManager
import android.media.ImageReader
import android.media.MediaScannerConnection
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.StatFs
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.AlarmClock
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.util.Base64
import android.view.KeyEvent
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.util.Calendar
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sqrt

class NexusNativeBridge(
    private val context: Context,
    private val permissionRequester: ((Array<String>) -> Unit)? = null,
    private val eventEmitter: ((String, String) -> Unit)? = null
) {

    private val cameraManager: CameraManager? =
        context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
    private val audioManager: AudioManager? =
        context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    private val sensorManager: SensorManager? =
        context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private val bridgeStartedAtMs: Long = SystemClock.elapsedRealtime()

    @Volatile
    private var torchEnabledState = false
    private val torchCameraIds = mutableListOf<String>()
    private var torchCameraId: String? = null
    private var torchCallbackRegistered = false

    private var tts: TextToSpeech? = null
    @Volatile
    private var ttsReady = false

    // Sentry Watchdog state
    @Volatile
    private var isSentryArmedState = false
    private var lastAccelMagnitude = 0f
    private var sentryLastTriggerTime = 0L

    // Air Gestures Proximity state
    @Volatile
    private var isAirGesturesArmedState = false
    private var proximityNearTime = 0L
    private var lastWaveTime = 0L

    // Power Telemetry receiver
    private var powerReceiver: BroadcastReceiver? = null

    private val torchCallback = object : CameraManager.TorchCallback() {
        override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
            if (cameraId == torchCameraId || torchCameraIds.contains(cameraId)) {
                torchEnabledState = enabled
            }
        }
    }

    private val sentrySensorListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
            if (!isSentryArmedState || event == null) return
            val x = event.values[0]
            val y = event.values[1]
            val z = event.values[2]
            val magnitude = sqrt((x * x + y * y + z * z).toDouble()).toFloat()
            if (lastAccelMagnitude == 0f) {
                lastAccelMagnitude = magnitude
                return
            }
            val delta = abs(magnitude - lastAccelMagnitude)
            lastAccelMagnitude = magnitude
            if (delta > 2.4f) {
                val now = System.currentTimeMillis()
                if (now - sentryLastTriggerTime > 6000L) {
                    sentryLastTriggerTime = now
                    triggerSentryBreach(delta)
                }
            }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    private val airGestureListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
            if (!isAirGesturesArmedState || event == null) return
            val distance = event.values[0]
            val maxRange = event.sensor.maximumRange
            val isNear = (distance < maxRange && distance <= 4.0f) || distance == 0f

            val now = System.currentTimeMillis()
            if (isNear) {
                if (proximityNearTime == 0L) {
                    proximityNearTime = now
                }
            } else if (proximityNearTime > 0L) {
                val duration = now - proximityNearTime
                proximityNearTime = 0L
                if (duration in 25L..800L) {
                    val waveDelta = now - lastWaveTime
                    if (waveDelta in 80L..1200L) {
                        lastWaveTime = 0L
                        dispatchAirGesture("double_wave", duration)
                    } else {
                        lastWaveTime = now
                        mainHandler.postDelayed({
                            if (lastWaveTime == now) {
                                dispatchAirGesture("wave", duration)
                            }
                        }, 400L)
                    }
                } else if (duration in 801L..3500L) {
                    dispatchAirGesture("palm_hover", duration)
                }
            }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    init {
        initTorch()
        initTts()
        setupPowerReceiver()
        NexusAccessibilityService.screenMonitorListener = { payload ->
            eventEmitter?.invoke("screen_monitor_tick", payload)
        }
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
                    val engine = tts
                    engine?.language = Locale.US
                    try {
                        val voices = engine?.voices
                        if (!voices.isNullOrEmpty()) {
                            val maleHints = listOf("iom", "iol", "sfg", "tpd", "male", "guy", "daniel", "arthur", "ryan")
                            val offlineMale = voices.firstOrNull { v ->
                                !v.isNetworkConnectionRequired &&
                                    v.locale.language == "en" &&
                                    maleHints.any { h -> v.name.lowercase().contains(h) }
                            } ?: voices.firstOrNull { v ->
                                !v.isNetworkConnectionRequired && v.locale.language == "en"
                            }
                            if (offlineMale != null) {
                                engine.voice = offlineMale
                            }
                        }
                    } catch (_: Exception) {
                        // Keep default voice if voice enumeration is restricted
                    }
                    ttsReady = true
                }
            }
        } catch (_: Exception) {
            ttsReady = false
        }
    }

    private fun setupPowerReceiver() {
        if (powerReceiver != null) return
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
        }
        powerReceiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                val action = intent?.action ?: return
                val isConnected = action == Intent.ACTION_POWER_CONNECTED
                val json = buildBatteryTelemetryJson(isConnected).toString()
                val eventName = if (isConnected) "power_connected" else "power_disconnected"
                eventEmitter?.invoke(eventName, json)
            }
        }
        try {
            ContextCompat.registerReceiver(
                context,
                powerReceiver,
                filter,
                ContextCompat.RECEIVER_EXPORTED
            )
        } catch (_: Exception) {
            powerReceiver = null
        }
    }

    fun shutdown() {
        isSentryArmedState = false
        isAirGesturesArmedState = false
        NexusAccessibilityService.setLiveMonitorActive(false)
        NexusAccessibilityService.screenMonitorListener = null
        try {
            sensorManager?.unregisterListener(sentrySensorListener)
            sensorManager?.unregisterListener(airGestureListener)
        } catch (_: Exception) {
            // Ignore sensor cleanup error
        }
        try {
            if (powerReceiver != null) {
                context.unregisterReceiver(powerReceiver)
                powerReceiver = null
            }
        } catch (_: Exception) {
            // Ignore receiver unregister error
        }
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

    private fun dispatchAirGesture(gesture: String, durationMs: Long) {
        val actionLabel = when (gesture) {
            "wave" -> {
                mediaControl("next")
                "next_track"
            }
            "double_wave" -> {
                NexusAccessibilityService.performAction("screenshot")
                "screenshot"
            }
            "palm_hover" -> {
                mediaControl("play-pause")
                "play_pause"
            }
            else -> "none"
        }
        vibrate(45L)
        val payload = JSONObject().apply {
            put("gesture", gesture)
            put("durationMs", durationMs)
            put("action", actionLabel)
            put("timestamp", System.currentTimeMillis())
        }.toString()
        eventEmitter?.invoke("air_gesture", payload)
    }

    private fun triggerSentryBreach(deltaMagnitude: Float) {
        mainHandler.post {
            vibrate(500L)
            speakNative("Security alert. Unauthorized movement detected by NEXUS.", 1.0f, 0.75f)
            captureFrontCameraPhotoSilent { b64, path ->
                val payload = JSONObject().apply {
                    put("timestamp", System.currentTimeMillis())
                    put("delta", deltaMagnitude.toDouble())
                    put("base64", b64 ?: "")
                    put("path", path ?: "")
                }.toString()
                eventEmitter?.invoke("sentry_breach", payload)
            }
        }
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun captureFrontCameraPhotoSilent(onCaptured: (String?, String?) -> Unit) {
        val delivered = AtomicBoolean(false)
        fun complete(b64: String?, path: String?) {
            if (delivered.compareAndSet(false, true)) {
                onCaptured(b64, path)
            }
        }

        val hasCam = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED
        val cm = cameraManager
        if (!hasCam || cm == null) {
            complete(null, null)
            return
        }

        try {
            val frontId = cm.cameraIdList.firstOrNull { id ->
                cm.getCameraCharacteristics(id)
                    .get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_FRONT
            } ?: cm.cameraIdList.firstOrNull()

            if (frontId == null) {
                complete(null, null)
                return
            }

            val photoDir = File(context.cacheDir, "sentry_snapshots").apply { mkdirs() }
            val photoFile = File(photoDir, "nexus_sentry_${System.currentTimeMillis()}.jpg")
            val reader = ImageReader.newInstance(640, 480, ImageFormat.JPEG, 2)

            reader.setOnImageAvailableListener({ ir ->
                try {
                    val img = ir.acquireLatestImage()
                    if (img != null) {
                        val buffer = img.planes[0].buffer
                        val bytes = ByteArray(buffer.remaining())
                        buffer.get(bytes)
                        img.close()
                        photoFile.writeBytes(bytes)
                        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                        complete(b64, photoFile.absolutePath)
                        return@setOnImageAvailableListener
                    }
                } catch (_: Exception) {
                    // Fallback below
                }
                complete(null, null)
            }, mainHandler)

            cm.openCamera(frontId, object : CameraDevice.StateCallback() {
                override fun onOpened(camera: CameraDevice) {
                    try {
                        val req = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE)
                        req.addTarget(reader.surface)
                        camera.createCaptureSession(
                            listOf(reader.surface),
                            object : CameraCaptureSession.StateCallback() {
                                override fun onConfigured(session: CameraCaptureSession) {
                                    try {
                                        session.capture(
                                            req.build(),
                                            object : CameraCaptureSession.CaptureCallback() {
                                                override fun onCaptureCompleted(
                                                    s: CameraCaptureSession,
                                                    request: CaptureRequest,
                                                    total: TotalCaptureResult
                                                ) {
                                                    mainHandler.postDelayed({
                                                        try { camera.close() } catch (_: Exception) {}
                                                        try { reader.close() } catch (_: Exception) {}
                                                    }, 450L)
                                                }
                                            },
                                            mainHandler
                                        )
                                    } catch (_: Exception) {
                                        try { camera.close() } catch (_: Exception) {}
                                        try { reader.close() } catch (_: Exception) {}
                                        complete(null, null)
                                    }
                                }

                                override fun onConfigureFailed(session: CameraCaptureSession) {
                                    try { camera.close() } catch (_: Exception) {}
                                    try { reader.close() } catch (_: Exception) {}
                                    complete(null, null)
                                }
                            },
                            mainHandler
                        )
                    } catch (_: Exception) {
                        try { camera.close() } catch (_: Exception) {}
                        try { reader.close() } catch (_: Exception) {}
                        complete(null, null)
                    }
                }

                override fun onDisconnected(camera: CameraDevice) {
                    try { camera.close() } catch (_: Exception) {}
                    try { reader.close() } catch (_: Exception) {}
                    complete(null, null)
                }

                override fun onError(camera: CameraDevice, error: Int) {
                    try { camera.close() } catch (_: Exception) {}
                    try { reader.close() } catch (_: Exception) {}
                    complete(null, null)
                }
            }, mainHandler)
        } catch (_: Exception) {
            complete(null, null)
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
                "battery-optimization" -> Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                "storage" -> Intent(Settings.ACTION_INTERNAL_STORAGE_SETTINGS)
                "storage-manage" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    Intent(
                        Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:${context.packageName}")
                    )
                } else {
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
                }
                "location" -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
                "apps" -> Intent(Settings.ACTION_APPLICATION_SETTINGS)
                "usage-access" -> Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
                "notification-listener" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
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
                "exact-alarm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    Intent(
                        Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                        Uri.parse("package:${context.packageName}")
                    )
                } else {
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
                }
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
    fun accessibilityClickAt(x: Float, y: Float): Boolean {
        return NexusAccessibilityService.clickAt(x, y)
    }

    @JavascriptInterface
    fun accessibilitySwipe(startX: Float, startY: Float, endX: Float, endY: Float, durationMs: Long): Boolean {
        return NexusAccessibilityService.swipeCoords(startX, startY, endX, endY, durationMs)
    }

    @JavascriptInterface
    fun dumpScreenJson(): String {
        return NexusAccessibilityService.dumpScreenJson()
    }

    @JavascriptInterface
    fun getScreenSummary(): String {
        return NexusAccessibilityService.getScreenSummary()
    }

    @JavascriptInterface
    fun startMacroRecording(): Boolean {
        return NexusAccessibilityService.startMacroRecording()
    }

    @JavascriptInterface
    fun stopMacroRecordingJson(): String {
        return NexusAccessibilityService.stopMacroRecordingJson()
    }

    @JavascriptInterface
    fun isMacroRecording(): Boolean {
        return NexusAccessibilityService.isMacroRecording()
    }

    @JavascriptInterface
    fun clearBackgroundTasks(): Boolean {
        return NexusAccessibilityService.clearBackgroundTasks()
    }

    @JavascriptInterface
    fun setLiveMonitorEnabled(enabled: Boolean): Boolean {
        return NexusAccessibilityService.setLiveMonitorActive(enabled)
    }

    @JavascriptInterface
    fun isLiveMonitorEnabled(): Boolean {
        return NexusAccessibilityService.liveMonitorEnabled
    }

    // ---------------------------------------------------------
    // Live Email & SMS Inbox Reader
    // ---------------------------------------------------------
    @JavascriptInterface
    fun isNotificationListenerEnabled(): Boolean {
        val flat = try {
            Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
        } catch (_: Exception) {
            null
        }
        return NexusNotificationListenerService.isConnected ||
            (flat != null && flat.contains(context.packageName))
    }

    @JavascriptInterface
    fun openNotificationListenerSettings(): Boolean {
        return openSystemSettings("notification-listener")
    }

    @JavascriptInterface
    fun getEmailNotifications(): String {
        return NexusNotificationListenerService.getRecentEmailsJson()
    }

    @JavascriptInterface
    fun getSmsMessages(limit: Int): String {
        val safeLimit = limit.coerceIn(1, 50)
        val hasSmsPerm = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_SMS
        ) == PackageManager.PERMISSION_GRANTED

        if (hasSmsPerm) {
            try {
                val arr = JSONArray()
                val cursor = context.contentResolver.query(
                    Uri.parse("content://sms/inbox"),
                    arrayOf("_id", "address", "body", "date", "read"),
                    null,
                    null,
                    "date DESC LIMIT $safeLimit"
                )
                cursor?.use { c ->
                    val idIdx = c.getColumnIndex("_id")
                    val addressIdx = c.getColumnIndex("address")
                    val bodyIdx = c.getColumnIndex("body")
                    val dateIdx = c.getColumnIndex("date")
                    val readIdx = c.getColumnIndex("read")
                    while (c.moveToNext()) {
                        arr.put(JSONObject().apply {
                            put("id", if (idIdx >= 0) (c.getString(idIdx) ?: "") else "")
                            put("title", if (addressIdx >= 0) (c.getString(addressIdx) ?: "Unknown") else "Unknown")
                            put("text", if (bodyIdx >= 0) (c.getString(bodyIdx) ?: "") else "")
                            put("timestamp", if (dateIdx >= 0) c.getLong(dateIdx) else 0L)
                            put("isRead", if (readIdx >= 0) c.getInt(readIdx) == 1 else false)
                            put("package", "sms_inbox")
                        })
                    }
                }
                if (arr.length() > 0) {
                    return arr.toString()
                }
            } catch (_: Exception) {
                // Fall back to notification listener cache
            }
        }
        return NexusNotificationListenerService.getRecentSmsJson()
    }

    // ---------------------------------------------------------
    // Hardware Diagnostics, Charging Telemetry & Screen Time
    // ---------------------------------------------------------
    private fun buildBatteryTelemetryJson(forceChargingState: Boolean? = null): JSONObject {
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        var level = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        if (level !in 0..100) {
            val rawLevel = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
            if (rawLevel >= 0 && scale > 0) level = (rawLevel * 100) / scale
        }
        val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val isCharging = forceChargingState ?: (
            (bm?.isCharging == true) ||
                status == BatteryManager.BATTERY_STATUS_CHARGING ||
                status == BatteryManager.BATTERY_STATUS_FULL
            )
        val voltageMv = batteryIntent?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, 0) ?: 0
        val tempRaw = batteryIntent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0
        val tempC = tempRaw / 10.0
        val plugged = batteryIntent?.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) ?: -1
        val currentUa = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW) ?: 0
        val currentMa = abs(currentUa) / 1000

        val chargeType = when (plugged) {
            BatteryManager.BATTERY_PLUGGED_AC -> "AC Fast Adapter"
            BatteryManager.BATTERY_PLUGGED_USB -> "USB Bus Terminal"
            BatteryManager.BATTERY_PLUGGED_WIRELESS -> "Wireless Flux"
            else -> if (isCharging) "Direct Power Line" else "Battery Cell"
        }

        val volts = if (voltageMv > 0) voltageMv / 1000.0 else 4.0
        val amps = if (currentMa > 0) currentMa / 1000.0 else if (isCharging) 2.5 else 0.4
        val wattage = ((volts * amps) * 10.0).roundToInt() / 10.0

        return JSONObject().apply {
            put("isCharging", isCharging)
            put("batteryLevel", level)
            put("voltageMv", voltageMv)
            put("temperatureC", tempC)
            put("currentMa", currentMa)
            put("chargeType", chargeType)
            put("wattage", wattage)
            put("timestamp", System.currentTimeMillis())
        }
    }

    @JavascriptInterface
    fun getChargingTelemetry(): String {
        return try {
            buildBatteryTelemetryJson().toString()
        } catch (_: Exception) {
            "{}"
        }
    }

    @JavascriptInterface
    fun getSystemDiagnostics(): String {
        return try {
            val actManager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val memInfo = ActivityManager.MemoryInfo()
            actManager.getMemoryInfo(memInfo)
            val totalRamMb = (memInfo.totalMem / (1024 * 1024)).toInt()
            val availRamMb = (memInfo.availMem / (1024 * 1024)).toInt()
            val usedRamMb = totalRamMb - availRamMb

            val statFs = StatFs(Environment.getDataDirectory().path)
            val totalRomGb = (statFs.totalBytes.toDouble() / (1024 * 1024 * 1024)).roundToInt()
            val freeRomGb = (statFs.availableBytes.toDouble() / (1024 * 1024 * 1024)).roundToInt()
            val usedRomGb = (totalRomGb - freeRomGb).coerceAtLeast(0)

            val batJson = buildBatteryTelemetryJson()
            batJson.apply {
                put("androidVersion", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
                put("manufacturer", Build.MANUFACTURER)
                put("model", Build.MODEL)
                put("device", Build.DEVICE)
                put("totalRamMb", totalRamMb)
                put("availRamMb", availRamMb)
                put("usedRamMb", usedRamMb)
                put("totalRomGb", totalRomGb)
                put("freeRomGb", freeRomGb)
                put("usedRomGb", usedRomGb)
            }.toString()
        } catch (_: Exception) {
            "{}"
        }
    }

    @JavascriptInterface
    fun hasUsageStatsPermission(): Boolean {
        return try {
            val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                appOps.unsafeCheckOpNoThrow(
                    AppOpsManager.OPSTR_GET_USAGE_STATS,
                    Process.myUid(),
                    context.packageName
                )
            } else {
                @Suppress("DEPRECATION")
                appOps.checkOpNoThrow(
                    AppOpsManager.OPSTR_GET_USAGE_STATS,
                    Process.myUid(),
                    context.packageName
                )
            }
            mode == AppOpsManager.MODE_ALLOWED
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun openUsageStatsSettings(): Boolean {
        return openSystemSettings("usage-access")
    }

    @JavascriptInterface
    fun getAppUsageStats(): String {
        return try {
            val usm = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
                ?: return "[]"
            val cal = Calendar.getInstance()
            val endTime = cal.timeInMillis
            cal.set(Calendar.HOUR_OF_DAY, 0)
            cal.set(Calendar.MINUTE, 0)
            cal.set(Calendar.SECOND, 0)
            val startTime = cal.timeInMillis

            val stats = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, startTime, endTime)
            if (stats.isNullOrEmpty()) return "[]"

            val pm = context.packageManager
            val arr = JSONArray()
            stats.filter { it.totalTimeInForeground > 60_000L }
                .sortedByDescending { it.totalTimeInForeground }
                .take(10)
                .forEach { stat ->
                    val appName = try {
                        val appInfo = pm.getApplicationInfo(stat.packageName, 0)
                        pm.getApplicationLabel(appInfo).toString()
                    } catch (_: Exception) {
                        stat.packageName
                    }
                    val minutes = stat.totalTimeInForeground / 60_000L
                    val hours = minutes / 60L
                    val remMin = minutes % 60L
                    val formatted = if (hours > 0) "${hours}h ${remMin}m" else "${remMin}m"
                    arr.put(JSONObject().apply {
                        put("name", appName)
                        put("packageName", stat.packageName)
                        put("minutes", minutes)
                        put("formatted", formatted)
                    })
                }
            arr.toString()
        } catch (_: Exception) {
            "[]"
        }
    }

    @JavascriptInterface
    fun getNetworkArpTable(): String {
        return try {
            val arr = JSONArray()
            val file = File("/proc/net/arp")
            if (file.exists() && file.canRead()) {
                file.forEachLine { line ->
                    val parts = line.trim().split(Regex("\\s+"))
                    if (parts.size >= 4 && parts[0] != "IP" && parts[3] != "00:00:00:00:00:00") {
                        arr.put(JSONObject().apply {
                            put("ip", parts[0])
                            put("mac", parts[3])
                            put("device", if (parts.size > 5) parts[5] else "wlan0")
                        })
                    }
                }
            }
            arr.toString()
        } catch (_: Exception) {
            "[]"
        }
    }

    // ---------------------------------------------------------
    // Proximity Air Gestures & Sentry Watchdog
    // ---------------------------------------------------------
    @JavascriptInterface
    fun startAirGestures(): Boolean {
        return try {
            val prox = sensorManager?.getDefaultSensor(Sensor.TYPE_PROXIMITY) ?: return false
            isAirGesturesArmedState = true
            proximityNearTime = 0L
            lastWaveTime = 0L
            sensorManager.registerListener(airGestureListener, prox, SensorManager.SENSOR_DELAY_UI)
            true
        } catch (_: Exception) {
            isAirGesturesArmedState = false
            false
        }
    }

    @JavascriptInterface
    fun stopAirGestures(): Boolean {
        isAirGesturesArmedState = false
        try {
            sensorManager?.unregisterListener(airGestureListener)
        } catch (_: Exception) {
            // Ignore
        }
        return true
    }

    @JavascriptInterface
    fun isAirGesturesArmed(): Boolean = isAirGesturesArmedState

    @JavascriptInterface
    fun startSentryMode(): Boolean {
        return try {
            val accel = sensorManager?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return false
            isSentryArmedState = true
            lastAccelMagnitude = 0f
            sentryLastTriggerTime = 0L
            sensorManager.registerListener(sentrySensorListener, accel, SensorManager.SENSOR_DELAY_NORMAL)
            true
        } catch (_: Exception) {
            isSentryArmedState = false
            false
        }
    }

    @JavascriptInterface
    fun stopSentryMode(): Boolean {
        isSentryArmedState = false
        try {
            sensorManager?.unregisterListener(sentrySensorListener)
        } catch (_: Exception) {
            // Ignore
        }
        return true
    }

    @JavascriptInterface
    fun isSentryArmed(): Boolean = isSentryArmedState

    // ---------------------------------------------------------
    // Direct Phone Storage File Manager (Download, Documents, etc.)
    // ---------------------------------------------------------
    @JavascriptInterface
    fun hasStorageManagePermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            true
        }
    }

    @JavascriptInterface
    fun openStorageManageSettings(): Boolean {
        return openSystemSettings("storage-manage")
    }

    private fun resolveTargetFolder(folder: String?): File {
        val dir = when (folder?.lowercase()?.trim()) {
            "documents", "document", "docs" ->
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS)
            "pictures", "picture", "images", "photos" ->
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
            "music", "audio" ->
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC)
            "dcim" ->
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM)
            else ->
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        }
        dir.mkdirs()
        return dir
    }

    @JavascriptInterface
    fun manageStorageFile(
        action: String,
        folder: String,
        fileName: String,
        content: String,
        append: Boolean
    ): String {
        val act = action.trim().lowercase()
        val targetDir = resolveTargetFolder(folder)
        val cleanName = fileName.trim().replace(Regex("[/\\\\]"), "")

        fun errJson(code: String, msg: String): String =
            JSONObject().apply {
                put("success", false)
                put("code", code)
                put("message", msg)
            }.toString()

        return try {
            when (act) {
                "list" -> {
                    val arr = JSONArray()
                    targetDir.listFiles()?.sortedByDescending { it.lastModified() }?.take(60)?.forEach { f ->
                        arr.put(JSONObject().apply {
                            put("name", f.name)
                            put("path", f.absolutePath)
                            put("isDirectory", f.isDirectory)
                            put("size", f.length())
                            put("lastModified", f.lastModified())
                        })
                    }
                    JSONObject().apply {
                        put("success", true)
                        put("folder", targetDir.absolutePath)
                        put("files", arr)
                    }.toString()
                }
                "create", "write" -> {
                    if (cleanName.isEmpty()) return errJson("INVALID_FILE", "File name cannot be empty.")
                    val file = File(targetDir, cleanName)
                    if (!file.canonicalPath.startsWith(targetDir.canonicalPath)) {
                        return errJson("INVALID_PATH", "Invalid target path.")
                    }
                    if (append && file.exists()) {
                        file.appendText(content)
                    } else {
                        file.writeText(content)
                    }
                    MediaScannerConnection.scanFile(context, arrayOf(file.absolutePath), null, null)
                    JSONObject().apply {
                        put("success", true)
                        put("path", file.absolutePath)
                        put("size", file.length())
                        put("message", "Saved ${file.name} in ${targetDir.name}.")
                    }.toString()
                }
                "read" -> {
                    if (cleanName.isEmpty()) return errJson("INVALID_FILE", "File name cannot be empty.")
                    val file = File(targetDir, cleanName)
                    if (!file.canonicalPath.startsWith(targetDir.canonicalPath) || !file.exists()) {
                        return errJson("NOT_FOUND", "File $cleanName not found in ${targetDir.name}.")
                    }
                    val text = file.readText()
                    JSONObject().apply {
                        put("success", true)
                        put("content", text)
                        put("path", file.absolutePath)
                        put("size", file.length())
                    }.toString()
                }
                "delete" -> {
                    if (cleanName.isEmpty()) return errJson("INVALID_FILE", "File name cannot be empty.")
                    val file = File(targetDir, cleanName)
                    val deleted = file.canonicalPath.startsWith(targetDir.canonicalPath) &&
                        file.exists() && file.delete()
                    JSONObject().apply {
                        put("success", deleted)
                        put("message", if (deleted) "Deleted $cleanName." else "Could not delete $cleanName.")
                    }.toString()
                }
                else -> errJson("UNKNOWN_ACTION", "Unsupported file action: $action")
            }
        } catch (e: Exception) {
            errJson("STORAGE_ERROR", e.message ?: "Storage access failed (enable All Files Access in Phone Permissions).")
        }
    }

    @JavascriptInterface
    fun requestRuntimePermission(permissionType: String): Boolean {
        val perm = when (permissionType) {
            "microphone" -> Manifest.permission.RECORD_AUDIO
            "camera" -> Manifest.permission.CAMERA
            "call" -> Manifest.permission.CALL_PHONE
            "read_sms" -> Manifest.permission.READ_SMS
            "read_contacts" -> Manifest.permission.READ_CONTACTS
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
            "read_sms" -> Manifest.permission.READ_SMS
            "read_contacts" -> Manifest.permission.READ_CONTACTS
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
        return speakNativeQueued(text, rate, pitch, true)
    }

    @JavascriptInterface
    fun speakNativeQueued(text: String, rate: Float, pitch: Float, flush: Boolean): Boolean {
        val engine = tts ?: return false
        if (!ttsReady || text.isBlank()) return false
        return try {
            engine.setSpeechRate(rate.coerceIn(0.6f, 1.5f))
            engine.setPitch(pitch.coerceIn(0.5f, 1.4f))
            val mode = if (flush) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            engine.speak(text, mode, null, "nexus-${System.currentTimeMillis()}")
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
                put("notificationListenerEnabled", isNotificationListenerEnabled())
                put("usageStatsGranted", hasUsageStatsPermission())
                put("storageManageGranted", hasStorageManagePermission())
                put("airGesturesArmed", isAirGesturesArmedState)
                put("sentryArmed", isSentryArmedState)
                put("liveMonitorEnabled", NexusAccessibilityService.liveMonitorEnabled)
            }.toString()
        } catch (_: Exception) {
            "{}"
        }
    }

    /**
     * Read-only native Device Intelligence report for NEXUS 2.1 Phase 3.
     * Collects only non-personal device diagnostics, connectivity transport
     * states, exact storage bytes, battery health/temperature (when exposed),
     * app/device uptime, and honest 5-state permission checks.
     * Never collects IMEI, serial, phone number, Wi-Fi SSID/MAC, or identifiers.
     */
    @JavascriptInterface
    fun getDeviceIntelligenceReport(): String {
        return try {
            val pm = context.packageManager

            // --- Battery (no fabricated defaults) ---
            val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
            val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            var batteryLevel: Int? = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
                ?.takeIf { it in 0..100 }
            if (batteryLevel == null && batteryIntent != null) {
                val rawLevel = batteryIntent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                val scale = batteryIntent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
                if (rawLevel >= 0 && scale > 0) {
                    batteryLevel = ((rawLevel * 100) / scale).coerceIn(0, 100)
                }
            }
            val statusInt = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
            val batteryCharging: Boolean? = if (bm != null || statusInt >= 0) {
                (bm?.isCharging == true) ||
                    statusInt == BatteryManager.BATTERY_STATUS_CHARGING ||
                    statusInt == BatteryManager.BATTERY_STATUS_FULL
            } else {
                null
            }
            val tempRaw = batteryIntent?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE) ?: Int.MIN_VALUE
            val batteryTempC: Double? = if (tempRaw > 0 && tempRaw < 1500) tempRaw / 10.0 else null
            val healthInt = batteryIntent?.getIntExtra(BatteryManager.EXTRA_HEALTH, BatteryManager.BATTERY_HEALTH_UNKNOWN)
                ?: BatteryManager.BATTERY_HEALTH_UNKNOWN
            val batteryHealth = when (healthInt) {
                BatteryManager.BATTERY_HEALTH_GOOD -> "GOOD"
                BatteryManager.BATTERY_HEALTH_OVERHEAT -> "OVERHEAT"
                BatteryManager.BATTERY_HEALTH_DEAD -> "DEAD"
                BatteryManager.BATTERY_HEALTH_OVER_VOLTAGE -> "OVER_VOLTAGE"
                BatteryManager.BATTERY_HEALTH_COLD -> "COLD"
                BatteryManager.BATTERY_HEALTH_UNSPECIFIED_FAILURE -> "UNSPECIFIED_FAILURE"
                else -> "UNKNOWN"
            }
            val pluggedInt = batteryIntent?.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) ?: -1
            val chargeSource = when (pluggedInt) {
                BatteryManager.BATTERY_PLUGGED_AC -> "AC"
                BatteryManager.BATTERY_PLUGGED_USB -> "USB"
                BatteryManager.BATTERY_PLUGGED_WIRELESS -> "WIRELESS"
                0 -> "BATTERY"
                else -> "UNKNOWN"
            }

            // --- Storage (exact bytes from StatFs) ---
            val dataDir = Environment.getDataDirectory()
            val statFs = StatFs(dataDir.path)
            val totalStorageBytes = statFs.totalBytes
            val availableStorageBytes = statFs.availableBytes

            // --- Connectivity (ConnectivityManager + NetworkCapabilities) ---
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val activeNet = cm?.activeNetwork
            val caps = activeNet?.let { cm?.getNetworkCapabilities(it) }
            val wifiConnected = caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ?: false
            val mobileConnected = caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ?: false
            val ethernetConnected = caps?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ?: false
            val internetConnected = (caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ?: false) &&
                (caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) ?: false)
            val metered: Boolean? = if (cm != null && activeNet != null) cm?.isActiveNetworkMetered else null

            // --- Device & App Version / Uptime ---
            val manufacturer = Build.MANUFACTURER.orEmpty().trim()
            val model = Build.MODEL.orEmpty().trim()
            val fullModel = if (model.lowercase().startsWith(manufacturer.lowercase())) {
                model
            } else {
                "$manufacturer $model".trim()
            }
            val pkgInfo = try {
                pm.getPackageInfo(context.packageName, 0)
            } catch (_: Exception) {
                null
            }
            val appVersionName = pkgInfo?.versionName ?: "unknown"
            val appVersionCode: Long = if (pkgInfo == null) {
                -1L
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pkgInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                pkgInfo.versionCode.toLong()
            }
            val deviceUptimeMs = SystemClock.elapsedRealtime()
            val appUptimeMs = (deviceUptimeMs - bridgeStartedAtMs).coerceAtLeast(0L)

            // --- Honest 5-State Permission & Capability Matrix ---
            fun permObj(
                id: String,
                label: String,
                androidPermission: String,
                status: String,
                settingsScreen: String,
                detail: String
            ): JSONObject = JSONObject().apply {
                put("id", id)
                put("label", label)
                put("androidPermission", androidPermission)
                put("status", status)
                put("settingsScreen", settingsScreen)
                put("detail", detail)
            }

            fun checkRuntimePerm(perm: String): String = try {
                if (ContextCompat.checkSelfPermission(context, perm) == PackageManager.PERMISSION_GRANTED) {
                    "GRANTED"
                } else {
                    "NOT_GRANTED"
                }
            } catch (_: Exception) {
                "UNKNOWN"
            }

            val hasCamera = pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
            val hasMic = pm.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)
            val hasTelephony = pm.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)

            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            val osNotifsEnabled = nm?.areNotificationsEnabled() ?: true
            val notifStatus = when {
                !osNotifsEnabled -> "RESTRICTED"
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ->
                    checkRuntimePerm(Manifest.permission.POST_NOTIFICATIONS)
                else -> "GRANTED"
            }

            val storageStatus = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                if (Environment.isExternalStorageManager()) "GRANTED" else "RESTRICTED"
            } else {
                checkRuntimePerm(Manifest.permission.READ_EXTERNAL_STORAGE)
            }

            val exactAlarmStatus = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                when {
                    am == null -> "UNKNOWN"
                    am.canScheduleExactAlarms() -> "GRANTED"
                    else -> "NOT_GRANTED"
                }
            } else {
                "GRANTED"
            }

            val perms = JSONArray().apply {
                put(permObj(
                    "accessibility",
                    "Accessibility Service",
                    "BIND_ACCESSIBILITY_SERVICE",
                    if (isAccessibilityEnabled()) "GRANTED" else "NOT_GRANTED",
                    "accessibility",
                    if (isAccessibilityEnabled()) "Active and bound to NEXUS." else "Disabled in Android Accessibility settings."
                ))
                put(permObj(
                    "notification_listener",
                    "Notification Listener",
                    "BIND_NOTIFICATION_LISTENER_SERVICE",
                    if (isNotificationListenerEnabled()) "GRANTED" else "NOT_GRANTED",
                    "notification-listener",
                    if (isNotificationListenerEnabled()) "Enabled for inbox summaries." else "Disabled in Notification Access settings."
                ))
                put(permObj(
                    "overlay",
                    "Display Over Other Apps",
                    "android.permission.SYSTEM_ALERT_WINDOW",
                    if (Settings.canDrawOverlays(context)) "GRANTED" else "NOT_GRANTED",
                    "overlay",
                    if (Settings.canDrawOverlays(context)) "Floating overlay allowed." else "Overlay permission not enabled."
                ))
                put(permObj(
                    "microphone",
                    "Microphone",
                    "android.permission.RECORD_AUDIO",
                    if (!hasMic) "UNSUPPORTED" else checkRuntimePerm(Manifest.permission.RECORD_AUDIO),
                    "app-details",
                    if (!hasMic) "No microphone hardware feature reported." else "Used for push-to-talk voice input."
                ))
                put(permObj(
                    "camera",
                    "Camera & Torch",
                    "android.permission.CAMERA",
                    if (!hasCamera) "UNSUPPORTED" else checkRuntimePerm(Manifest.permission.CAMERA),
                    "app-details",
                    if (!hasCamera) "No camera hardware feature reported." else "Used for Vision tab and hardware torch."
                ))
                put(permObj(
                    "notifications",
                    "Notifications",
                    "android.permission.POST_NOTIFICATIONS",
                    notifStatus,
                    "notifications",
                    when (notifStatus) {
                        "RESTRICTED" -> "Notifications are disabled at the OS app-settings level."
                        "GRANTED" -> "Allowed to deliver reminder and diagnostic alerts."
                        else -> "Runtime notification permission not yet granted."
                    }
                ))
                put(permObj(
                    "usage_stats",
                    "Usage Access",
                    "android.permission.PACKAGE_USAGE_STATS",
                    if (hasUsageStatsPermission()) "GRANTED" else "NOT_GRANTED",
                    "usage-access",
                    if (hasUsageStatsPermission()) "Screen time telemetry enabled." else "Special app access not enabled."
                ))
                put(permObj(
                    "storage",
                    "Storage Access",
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) "android.permission.MANAGE_EXTERNAL_STORAGE" else "android.permission.READ_EXTERNAL_STORAGE",
                    storageStatus,
                    "storage-manage",
                    if (storageStatus == "RESTRICTED") "Scoped storage only; All Files Access not granted." else "Required for managing Downloads/Documents files."
                ))
                put(permObj(
                    "write_settings",
                    "Modify System Settings",
                    "android.permission.WRITE_SETTINGS",
                    if (Settings.System.canWrite(context)) "GRANTED" else "NOT_GRANTED",
                    "write-settings",
                    "Used for direct brightness adjustment."
                ))
                put(permObj(
                    "exact_alarm",
                    "Exact Alarms",
                    "android.permission.SCHEDULE_EXACT_ALARM",
                    exactAlarmStatus,
                    "exact-alarm",
                    "Ensures scheduled reminders fire precisely on time."
                ))
                put(permObj(
                    "phone_call",
                    "Direct Phone Calls",
                    "android.permission.CALL_PHONE",
                    if (!hasTelephony) "UNSUPPORTED" else checkRuntimePerm(Manifest.permission.CALL_PHONE),
                    "app-details",
                    if (!hasTelephony) "No telephony hardware reported." else "Optional for direct voice calls."
                ))
                put(permObj(
                    "read_sms",
                    "SMS Inbox Access",
                    "android.permission.READ_SMS",
                    if (!hasTelephony) "UNSUPPORTED" else checkRuntimePerm(Manifest.permission.READ_SMS),
                    "app-details",
                    if (!hasTelephony) "No telephony hardware reported." else "Optional for SMS inbox reading."
                ))
                put(permObj(
                    "read_contacts",
                    "Contacts Access",
                    "android.permission.READ_CONTACTS",
                    checkRuntimePerm(Manifest.permission.READ_CONTACTS),
                    "app-details",
                    "Optional for contact name lookup."
                ))
            }

            JSONObject().apply {
                put("capturedAt", System.currentTimeMillis())
                put("model", fullModel.ifEmpty { "Android Device" })
                put("manufacturer", manufacturer)
                put("androidVersion", Build.VERSION.RELEASE ?: "unknown")
                put("sdkInt", Build.VERSION.SDK_INT)
                put("appVersionName", appVersionName)
                if (appVersionCode >= 0) put("appVersionCode", appVersionCode)
                put("deviceUptimeMs", deviceUptimeMs)
                put("appUptimeMs", appUptimeMs)
                if (batteryLevel != null) put("batteryLevel", batteryLevel)
                if (batteryCharging != null) put("batteryCharging", batteryCharging)
                if (batteryTempC != null) put("batteryTemperatureC", batteryTempC)
                put("batteryHealth", batteryHealth)
                put("chargeSource", chargeSource)
                put("totalStorageBytes", totalStorageBytes)
                put("availableStorageBytes", availableStorageBytes)
                put("wifiConnected", wifiConnected)
                put("mobileConnected", mobileConnected)
                put("ethernetConnected", ethernetConnected)
                put("internetConnected", internetConnected)
                if (metered != null) put("metered", metered)
                put("permissions", perms)
            }.toString()
        } catch (_: Exception) {
            "{}"
        }
    }
}
