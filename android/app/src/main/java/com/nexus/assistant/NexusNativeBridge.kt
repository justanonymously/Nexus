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
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.ImageReader
import android.media.MediaScannerConnection
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.StatFs
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.AlarmClock
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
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
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.OpenableColumns
import java.io.ByteArrayOutputStream
import java.util.LinkedHashMap
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.ThreadFactory
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sqrt

class NexusNativeBridge(
    private val context: Context,
    private val permissionRequester: ((Array<String>) -> Unit)? = null,
    private val eventEmitter: ((String, String) -> Unit)? = null,
    private val mediaPickerRequester: ((isDocument: Boolean, mimeTypes: Array<String>) -> Unit)? = null,
    private val jsBridgeReadyFlusher: (() -> Unit)? = null,
    private val localModelPickerRequester: (() -> Unit)? = null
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
    private val torchLock = Any()

    // Stage 3 — Asynchronous Typed Command Executor & Request Registry
    private data class ActiveCommandEntry(
        val requestId: String,
        val command: String,
        val cooperativeCancelSupported: Boolean,
        val cancelRequested: AtomicBoolean = AtomicBoolean(false),
        val started: AtomicBoolean = AtomicBoolean(false),
        val finalized: AtomicBoolean = AtomicBoolean(false),
        @Volatile var future: Future<*>? = null
    )

    private val bridgeShuttingDown = AtomicBoolean(false)
    private val commandThreadSeq = AtomicInteger(1)
    private val commandExecutor: ExecutorService = Executors.newFixedThreadPool(
        3,
        ThreadFactory { runnable ->
            Thread(runnable, "nexus-bridge-cmd-${commandThreadSeq.getAndIncrement()}").apply {
                isDaemon = true
            }
        }
    )
    private val commandRegistryLock = Any()
    private val activeCommands = ConcurrentHashMap<String, ActiveCommandEntry>()
    private val recentCommandResults = object : LinkedHashMap<String, String>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?): Boolean = size > 64
    }
    private val pendingCommandResults = LinkedHashMap<String, String>()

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

    // Power, Battery & Overlay Emergency Stop receivers
    private var powerReceiver: BroadcastReceiver? = null
    private var batteryChangedReceiver: BroadcastReceiver? = null
    private var emergencyStopReceiver: BroadcastReceiver? = null
    private var lastBatteryEmitMs: Long = 0L
    private var lastBatteryPct: Int = -1
    private var lastBatteryCharging: Boolean? = null

    // Connectivity NetworkCallback
    private var connectivityCallback: ConnectivityManager.NetworkCallback? = null

    // Permission snapshot cache for change detection
    private var lastPermissionMap: Map<String, String> = emptyMap()

    // Phase 5.2 — On-device LiteRT-LM Gemma 4 E2B Manager
    private val localGemmaManager = NexusLocalGemmaManager(context, eventEmitter)

    // Phase 4.9 — Native SpeechRecognizer & AudioFocus state
    private var speechRecognizer: SpeechRecognizer? = null
    @Volatile
    private var voiceListeningActive = false
    @Volatile
    private var activeVoiceSessionId = ""
    @Volatile
    private var foregroundVoiceRequested = false
    private var activeAudioFocusRequest: AudioFocusRequest? = null
    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        val stateName = when (focusChange) {
            AudioManager.AUDIOFOCUS_GAIN -> "gained"
            AudioManager.AUDIOFOCUS_LOSS -> {
                stopNativeSpeech()
                if (voiceListeningActive) stopVoiceListeningInternal("audio-focus-lost")
                "lost"
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                stopNativeSpeech()
                if (voiceListeningActive) stopVoiceListeningInternal("audio-focus-transient-lost")
                "lost_transient"
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> "duck"
            else -> "unknown"
        }
        eventEmitter?.invoke(
            "voice_audio_focus",
            JSONObject()
                .put("state", stateName)
                .put("timestamp", System.currentTimeMillis())
                .toString()
        )
    }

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
        setupEmergencyStopReceiver()
        setupConnectivityCallback()
        lastPermissionMap = buildCurrentPermissionMap()
        NexusAccessibilityService.screenMonitorListener = { payload ->
            eventEmitter?.invoke("screen_monitor_tick", payload)
        }
        NexusAccessibilityService.serviceStateListener = { connected ->
            eventEmitter?.invoke(
                "permission_changed",
                JSONObject()
                    .put("permissionId", "accessibility")
                    .put("status", if (connected) "GRANTED" else "NOT_GRANTED")
                    .put("timestamp", System.currentTimeMillis())
                    .toString()
            )
            lastPermissionMap = buildCurrentPermissionMap()
        }
        NexusNotificationListenerService.notificationEventListener = { eventName, obj ->
            eventEmitter?.invoke(eventName, obj.toString())
            if (eventName == "permission_changed") {
                lastPermissionMap = buildCurrentPermissionMap()
            }
        }
        NexusBackgroundWorker.taskEventListener = { eventName, obj ->
            eventEmitter?.invoke(eventName, obj.toString())
        }
    }

    private fun initTorch() {
        val cm = cameraManager ?: return
        synchronized(torchLock) {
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
                    engine?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(utteranceId: String?) {
                            eventEmitter?.invoke(
                                "tts_state",
                                JSONObject().put("state", "speaking").put("utteranceId", utteranceId.orEmpty()).toString()
                            )
                        }

                        override fun onDone(utteranceId: String?) {
                            abandonAudioFocusInternal()
                            eventEmitter?.invoke(
                                "tts_state",
                                JSONObject().put("state", "idle").put("utteranceId", utteranceId.orEmpty()).toString()
                            )
                        }

                        @Deprecated("Deprecated in Java")
                        override fun onError(utteranceId: String?) {
                            abandonAudioFocusInternal()
                            eventEmitter?.invoke(
                                "tts_state",
                                JSONObject().put("state", "error").put("utteranceId", utteranceId.orEmpty()).toString()
                            )
                        }
                    })
                }
            }
        } catch (_: Exception) {
            ttsReady = false
        }
    }

    private fun setupPowerReceiver() {
        if (powerReceiver == null) {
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
                    eventEmitter?.invoke("battery_changed", json)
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

        if (batteryChangedReceiver == null) {
            val batFilter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
            batteryChangedReceiver = object : BroadcastReceiver() {
                override fun onReceive(ctx: Context?, intent: Intent?) {
                    if (intent == null) return
                    val rawLevel = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                    val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
                    val pct = if (rawLevel >= 0 && scale > 0) (rawLevel * 100) / scale else -1
                    val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
                    val charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                        status == BatteryManager.BATTERY_STATUS_FULL
                    val now = System.currentTimeMillis()
                    val changed = (pct >= 0 && pct != lastBatteryPct) || charging != lastBatteryCharging
                    if (changed && (now - lastBatteryEmitMs >= 5000L || lastBatteryCharging != charging)) {
                        lastBatteryPct = pct
                        lastBatteryCharging = charging
                        lastBatteryEmitMs = now
                        eventEmitter?.invoke("battery_changed", buildBatteryTelemetryJson(charging).toString())
                    }
                }
            }
            try {
                ContextCompat.registerReceiver(
                    context,
                    batteryChangedReceiver,
                    batFilter,
                    ContextCompat.RECEIVER_NOT_EXPORTED
                )
            } catch (_: Exception) {
                batteryChangedReceiver = null
            }
        }
    }

    private fun setupEmergencyStopReceiver() {
        if (emergencyStopReceiver != null) return
        val filter = IntentFilter(NexusOverlayService.ACTION_EMERGENCY_STOP)
        emergencyStopReceiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                if (intent?.action != NexusOverlayService.ACTION_EMERGENCY_STOP) return
                NexusOverlayService.pushAgentState("Stopped", "Emergency stop triggered", 0, 25, false)
                eventEmitter?.invoke(
                    "agent_emergency_stop",
                    JSONObject()
                        .put("source", "floating_overlay")
                        .put("timestamp", System.currentTimeMillis())
                        .toString()
                )
            }
        }
        try {
            ContextCompat.registerReceiver(
                context,
                emergencyStopReceiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED
            )
        } catch (_: Exception) {
            emergencyStopReceiver = null
        }
    }

    private fun setupConnectivityCallback() {
        if (connectivityCallback != null) return
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                emitConnectivityChanged()
            }

            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                emitConnectivityChanged()
            }

            override fun onLost(network: Network) {
                emitConnectivityChanged()
            }
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                cm.registerDefaultNetworkCallback(callback)
            } else {
                cm.registerNetworkCallback(NetworkRequest.Builder().build(), callback)
            }
            connectivityCallback = callback
        } catch (_: Exception) {
            connectivityCallback = null
        }
    }

    private fun emitConnectivityChanged() {
        eventEmitter?.invoke("connectivity_changed", getConnectivityStatus())
    }

    fun notifyAppLifecycle(state: String) {
        val payload = JSONObject().apply {
            put("state", state)
            put("accessibilityConnected", NexusAccessibilityService.isRunning())
            put("notificationListenerConnected", NexusNotificationListenerService.isConnected)
            put("timestamp", System.currentTimeMillis())
        }.toString()
        eventEmitter?.invoke("app_lifecycle", payload)
    }

    private fun buildCurrentPermissionMap(): Map<String, String> {
        return mapOf(
            "accessibility" to if (isAccessibilityEnabled()) "GRANTED" else "NOT_GRANTED",
            "notification_listener" to if (isNotificationListenerEnabled()) "GRANTED" else "NOT_GRANTED",
            "overlay" to if (Settings.canDrawOverlays(context)) "GRANTED" else "NOT_GRANTED",
            "write_settings" to if (Settings.System.canWrite(context)) "GRANTED" else "NOT_GRANTED",
            "usage_stats" to if (hasUsageStatsPermission()) "GRANTED" else "NOT_GRANTED",
            "storage" to if (hasStorageManagePermission()) "GRANTED" else "RESTRICTED",
            "microphone" to if (hasRuntimePermission("microphone")) "GRANTED" else "NOT_GRANTED",
            "camera" to if (hasRuntimePermission("camera")) "GRANTED" else "NOT_GRANTED",
            "notifications" to if (hasRuntimePermission("notifications")) "GRANTED" else "NOT_GRANTED"
        )
    }

    fun checkAndEmitPermissionChanges() {
        val current = buildCurrentPermissionMap()
        if (lastPermissionMap.isNotEmpty()) {
            for ((permId, status) in current) {
                val prev = lastPermissionMap[permId]
                if (prev != null && prev != status) {
                    eventEmitter?.invoke(
                        "permission_changed",
                        JSONObject()
                            .put("permissionId", permId)
                            .put("previousStatus", prev)
                            .put("status", status)
                            .put("timestamp", System.currentTimeMillis())
                            .toString()
                    )
                }
            }
        }
        lastPermissionMap = current
    }

    fun shutdown() {
        bridgeShuttingDown.set(true)
        synchronized(commandRegistryLock) {
            for ((_, entry) in activeCommands) {
                entry.cancelRequested.set(true)
                try {
                    entry.future?.cancel(false)
                } catch (_: Exception) {
                    // Ignore cancellation errors on shutdown
                }
            }
            activeCommands.clear()
            pendingCommandResults.clear()
        }
        try {
            commandExecutor.shutdownNow()
        } catch (_: Exception) {
            // Ignore executor shutdown error
        }
        isSentryArmedState = false
        isAirGesturesArmedState = false
        NexusAccessibilityService.setLiveMonitorActive(false)
        NexusAccessibilityService.screenMonitorListener = null
        NexusAccessibilityService.serviceStateListener = null
        NexusNotificationListenerService.notificationEventListener = null
        NexusBackgroundWorker.taskEventListener = null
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
            if (batteryChangedReceiver != null) {
                context.unregisterReceiver(batteryChangedReceiver)
                batteryChangedReceiver = null
            }
            if (emergencyStopReceiver != null) {
                context.unregisterReceiver(emergencyStopReceiver)
                emergencyStopReceiver = null
            }
        } catch (_: Exception) {
            // Ignore receiver unregister error
        }
        try {
            val cb = connectivityCallback
            if (cb != null) {
                val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                cm?.unregisterNetworkCallback(cb)
                connectivityCallback = null
            }
        } catch (_: Exception) {
            // Ignore network callback unregister error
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
            stopVoiceListeningInternal("shutdown")
            NexusVoiceService.stop(context)
            NexusVoiceService.onStopRequested = null
            abandonAudioFocusInternal()
            tts?.stop()
            tts?.shutdown()
            tts = null
            ttsReady = false
        } catch (_: Exception) {
            // Ignore cleanup errors
        }
        try {
            localGemmaManager.shutdown()
        } catch (_: Exception) {
            // Ignore local Gemma cleanup errors
        }
    }

    fun onActivityPaused() {
        if (voiceListeningActive && !foregroundVoiceRequested) {
            stopVoiceListeningInternal("activity-paused")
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
        var timeoutRunnable: Runnable? = null
        fun complete(b64: String?, path: String?) {
            if (delivered.compareAndSet(false, true)) {
                timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
                onCaptured(b64, path)
            }
        }

        val tRunnable = Runnable {
            if (!delivered.get()) {
                complete(null, null)
            }
        }
        timeoutRunnable = tRunnable
        mainHandler.postDelayed(tRunnable, 6000L)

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
        if (trimmed.isEmpty() || trimmed.length > 2048) return false
        if (trimmed.any { it == '\n' || it == '\r' || it == '\u0000' }) return false

        val candidate = if (trimmed.contains("://") || trimmed.contains(":")) {
            trimmed
        } else {
            "https://$trimmed"
        }

        val parsedUri = try {
            Uri.parse(candidate)
        } catch (_: Exception) {
            return false
        }

        val scheme = parsedUri.scheme?.lowercase().orEmpty()
        val allowedSchemes = setOf(
            "https",
            "http",
            "geo",
            "google.navigation",
            "tel",
            "smsto",
            "sms",
            "mailto",
            "spotify",
            "roblox",
            "nexus"
        )
        if (scheme !in allowedSchemes) {
            return false
        }
        if ((scheme == "https" || scheme == "http") && parsedUri.host.isNullOrBlank()) {
            return false
        }

        return try {
            val intent = Intent(Intent.ACTION_VIEW, parsedUri).apply {
                if (scheme == "https" || scheme == "http") {
                    addCategory(Intent.CATEGORY_BROWSABLE)
                }
                component = null
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun accessibilityLongPressAt(x: Float, y: Float, durationMs: Long): Boolean {
        return NexusAccessibilityService.longPressAt(x, y, durationMs)
    }

    @JavascriptInterface
    fun accessibilityClickViewId(viewId: String): Boolean {
        return NexusAccessibilityService.clickElementById(viewId)
    }

    @JavascriptInterface
    fun isCurrentScreenSensitive(): Boolean {
        return NexusAccessibilityService.isCurrentScreenSensitive()
    }

    @JavascriptInterface
    fun captureScreenSnapshotAsync(requestId: String, maxWidth: Int, quality: Int): Boolean {
        val reqId = requestId.trim()
        val running = NexusAccessibilityService.isRunning()
        if (!running) return false

        NexusAccessibilityService.captureScreenshotBase64(maxWidth, quality) { resultObj ->
            resultObj.put("requestId", reqId)
            eventEmitter?.invoke("screen_screenshot_result", resultObj.toString())
        }
        return true
    }

    @JavascriptInterface
    fun openPlayStoreApp(queryOrPackage: String): Boolean {
        val q = queryOrPackage.trim()
        if (q.isEmpty()) return false
        val isPackage = q.matches(Regex("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+$"))
        val uriStr = if (isPackage) {
            val encodedPkg = URLEncoder.encode(q, "UTF-8")
            "market://details?id=$encodedPkg"
        } else {
            val encodedQuery = URLEncoder.encode(q, "UTF-8")
            "market://search?q=$encodedQuery&c=apps"
        }
        val fallbackUrl = if (isPackage) {
            val encodedPkg = URLEncoder.encode(q, "UTF-8")
            "https://play.google.com/store/apps/details?id=$encodedPkg"
        } else {
            val encodedQuery = URLEncoder.encode(q, "UTF-8")
            "https://play.google.com/store/search?q=$encodedQuery&c=apps"
        }

        return try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uriStr)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            openUrl(fallbackUrl)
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
    fun getBrightnessPercent(): Int {
        return try {
            val raw = Settings.System.getInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS)
            ((raw.coerceIn(0, 255) * 100f) / 255f).roundToInt().coerceIn(0, 100)
        } catch (_: Exception) {
            -1
        }
    }

    @JavascriptInterface
    fun setBrightnessPercent(percent: Int): Boolean {
        if (!Settings.System.canWrite(context)) {
            requestWriteSettingsPermission()
            return false
        }
        val clamped = percent.coerceIn(1, 100)
        val value = ((clamped * 255) / 100).coerceIn(1, 255)
        return try {
            Settings.System.putInt(
                context.contentResolver,
                Settings.System.SCREEN_BRIGHTNESS_MODE,
                Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
            )
            val wrote = Settings.System.putInt(
                context.contentResolver,
                Settings.System.SCREEN_BRIGHTNESS,
                value
            )
            if (!wrote) return false
            val readBack = Settings.System.getInt(
                context.contentResolver,
                Settings.System.SCREEN_BRIGHTNESS,
                -1
            )
            readBack in 0..255 && abs(readBack - value) <= 4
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
        synchronized(torchLock) {
            if (torchCameraIds.isEmpty()) initTorch()
            return torchCameraIds.isNotEmpty()
        }
    }

    @JavascriptInterface
    fun isTorchEnabled(): Boolean = torchEnabledState

    @JavascriptInterface
    fun setTorchEnabled(enabled: Boolean): Boolean {
        val cm = cameraManager ?: return false
        synchronized(torchLock) {
            if (torchCameraIds.isEmpty()) initTorch()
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
    }

    @JavascriptInterface
    fun toggleTorch(): Boolean {
        synchronized(torchLock) {
            return setTorchEnabled(!torchEnabledState)
        }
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
                context.stopService(intent)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun updateOverlayAgentState(
        task: String,
        action: String,
        step: Int,
        maxSteps: Int,
        running: Boolean
    ): Boolean {
        return try {
            NexusOverlayService.pushAgentState(task, action, step, maxSteps.coerceAtLeast(1), running)
            NexusOverlayService.isServiceRunning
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
                        val rawTitle = if (addressIdx >= 0) (c.getString(addressIdx) ?: "Unknown") else "Unknown"
                        val rawBody = if (bodyIdx >= 0) (c.getString(bodyIdx) ?: "") else ""
                        val (safeTitle, titleRedacted) = NexusNotificationListenerService.redactSensitiveText(rawTitle)
                        val (safeBody, bodyRedacted) = NexusNotificationListenerService.redactSensitiveText(rawBody)
                        arr.put(JSONObject().apply {
                            put("id", if (idIdx >= 0) (c.getString(idIdx) ?: "") else "")
                            put("title", safeTitle.ifBlank { "Unknown" })
                            put("text", safeBody)
                            put("timestamp", if (dateIdx >= 0) c.getLong(dateIdx) else 0L)
                            put("isRead", if (readIdx >= 0) c.getInt(readIdx) == 1 else false)
                            put("sensitiveRedacted", titleRedacted || bodyRedacted)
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
        val wattageUnknown = currentMa == 0
        val amps = if (currentMa > 0) currentMa / 1000.0 else 0.0
        val wattage = if (wattageUnknown) 0.0 else ((volts * amps) * 10.0).roundToInt() / 10.0

        return JSONObject().apply {
            put("isCharging", isCharging)
            put("batteryLevel", level)
            put("voltageMv", voltageMv)
            put("temperatureC", tempC)
            put("currentMa", currentMa)
            put("chargeType", chargeType)
            put("wattage", wattage)
            put("wattageUnknown", wattageUnknown)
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
                    if (cleanName.isEmpty() || cleanName == "." || cleanName == "..") return errJson("INVALID_FILE", "File name cannot be empty or relative navigation.")
                    val file = File(targetDir, cleanName)
                    val allowedPrefix = targetDir.canonicalPath + File.separator
                    if (!file.canonicalPath.startsWith(allowedPrefix)) {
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
                    if (cleanName.isEmpty() || cleanName == "." || cleanName == "..") return errJson("INVALID_FILE", "File name cannot be empty or relative navigation.")
                    val file = File(targetDir, cleanName)
                    val allowedPrefix = targetDir.canonicalPath + File.separator
                    if (!file.canonicalPath.startsWith(allowedPrefix) || !file.exists()) {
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
                    if (cleanName.isEmpty() || cleanName == "." || cleanName == "..") return errJson("INVALID_FILE", "File name cannot be empty or relative navigation.")
                    val file = File(targetDir, cleanName)
                    val allowedPrefix = targetDir.canonicalPath + File.separator
                    val deleted = file.canonicalPath.startsWith(allowedPrefix) &&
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
        return speakNativeWithOptions(text, rate, pitch, 1.0f, "en-US", flush)
    }

    @JavascriptInterface
    fun speakNativeWithOptions(
        text: String,
        rate: Float,
        pitch: Float,
        volume: Float,
        language: String,
        flush: Boolean
    ): Boolean {
        val engine = tts ?: return false
        if (!ttsReady || text.isBlank()) return false
        return try {
            requestAudioFocusInternal()
            val locale = when (language.lowercase(Locale.US)) {
                "hi-in", "hi" -> Locale("hi", "IN")
                "en-in" -> Locale("en", "IN")
                else -> Locale.US
            }
            val langAvail = engine.isLanguageAvailable(locale)
            if (langAvail >= TextToSpeech.LANG_AVAILABLE) {
                engine.language = locale
            }
            engine.setSpeechRate(rate.coerceIn(0.6f, 1.6f))
            engine.setPitch(pitch.coerceIn(0.5f, 1.4f))
            val params = Bundle().apply {
                putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, volume.coerceIn(0.0f, 1.0f))
            }
            val mode = if (flush) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            engine.speak(text, mode, params, "nexus-${System.currentTimeMillis()}")
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun stopNativeSpeech() {
        try {
            tts?.stop()
            abandonAudioFocusInternal()
        } catch (_: Exception) {
            // Ignore stop error
        }
    }

    // ---------------------------------------------------------
    // NEXUS Phase 4.9 — Native SpeechRecognizer, VAD & AudioFocus
    // ---------------------------------------------------------

    private fun requestAudioFocusInternal(): Boolean {
        val am = audioManager ?: return false
        return try {
            if (activeAudioFocusRequest == null) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                activeAudioFocusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .setOnAudioFocusChangeListener(audioFocusListener, mainHandler)
                    .build()
            }
            am.requestAudioFocus(activeAudioFocusRequest!!) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        } catch (_: Exception) {
            false
        }
    }

    private fun abandonAudioFocusInternal() {
        val am = audioManager ?: return
        val req = activeAudioFocusRequest ?: return
        try {
            am.abandonAudioFocusRequest(req)
        } catch (_: Exception) {
            // Ignore focus release failures
        }
    }

    @JavascriptInterface
    fun getVoiceCapabilities(): String {
        val hasMicHw = context.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)
        val micGranted = hasRuntimePermission("microphone")
        val recognizerAvailable = try {
            SpeechRecognizer.isRecognitionAvailable(context)
        } catch (_: Exception) {
            false
        }
        return JSONObject().apply {
            put("isApk", true)
            put("hasMicrophoneHardware", hasMicHw)
            put("microphoneGranted", micGranted)
            put("speechRecognitionAvailable", recognizerAvailable)
            put("nativeTtsReady", ttsReady)
            put("audioFocusSupported", audioManager != null)
            put("foregroundVoiceRunning", NexusVoiceService.isRunning)
            put("activeSessionId", activeVoiceSessionId)
            put("listening", voiceListeningActive)
            put("supportedLanguages", JSONArray(listOf("en-US", "en-IN", "hi-IN", "auto")))
        }.toString()
    }

    @JavascriptInterface
    fun startVoiceListening(configJson: String): String {
        val cfg = try {
            if (configJson.isBlank()) JSONObject() else JSONObject(configJson)
        } catch (_: Exception) {
            JSONObject()
        }

        if (!hasRuntimePermission("microphone")) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "PERMISSION_DENIED")
                .put("errorMessage", "Microphone permission (RECORD_AUDIO) is required.")
                .toString()
        }

        val recognizerAvail = try {
            SpeechRecognizer.isRecognitionAvailable(context)
        } catch (_: Exception) {
            false
        }
        if (!recognizerAvail) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "UNSUPPORTED_BY_OS")
                .put("errorMessage", "Android SpeechRecognizer service is unavailable on this device.")
                .toString()
        }

        if (voiceListeningActive) {
            return JSONObject()
                .put("ok", false)
                .put("errorCode", "SESSION_ALREADY_ACTIVE")
                .put("sessionId", activeVoiceSessionId)
                .put("errorMessage", "A voice listening session is already active.")
                .toString()
        }

        val requestedLang = cfg.optString("language", "en-US").trim()
        val effectiveLang = when (requestedLang.lowercase(Locale.US)) {
            "hi-in", "hi" -> "hi-IN"
            "en-in", "hinglish" -> "en-IN"
            "auto" -> "en-IN"
            else -> requestedLang.ifEmpty { "en-US" }
        }
        val silenceMs = cfg.optLong("silenceMs", 1500L).coerceIn(600L, 5000L)
        val allowForeground = cfg.optBoolean("foregroundSession", false)
        val sessionId = cfg.optString("sessionId", "nvoice-${System.currentTimeMillis()}")

        foregroundVoiceRequested = allowForeground
        activeVoiceSessionId = sessionId
        voiceListeningActive = true

        if (allowForeground) {
            NexusVoiceService.onStopRequested = {
                stopVoiceListeningInternal("notification-stop")
            }
            NexusVoiceService.start(context)
        }

        mainHandler.post {
            try {
                stopNativeSpeech()
                requestAudioFocusInternal()
                speechRecognizer?.destroy()
                val sr = SpeechRecognizer.createSpeechRecognizer(context.applicationContext)
                speechRecognizer = sr
                sr.setRecognitionListener(object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {
                        emitVoiceState("listening", sessionId, effectiveLang)
                    }

                    override fun onBeginningOfSpeech() {
                        emitVoiceState("speech_detected", sessionId, effectiveLang)
                    }

                    override fun onRmsChanged(rmsdB: Float) {
                        val normalized = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f)
                        eventEmitter?.invoke(
                            "voice_rms",
                            JSONObject()
                                .put("sessionId", sessionId)
                                .put("level", normalized.toDouble())
                                .put("rmsDb", rmsdB.toDouble())
                                .toString()
                        )
                    }

                    override fun onBufferReceived(buffer: ByteArray?) {}

                    override fun onEndOfSpeech() {
                        emitVoiceState("processing", sessionId, effectiveLang)
                    }

                    override fun onError(error: Int) {
                        val mapped = mapAndroidSpeechError(error)
                        voiceListeningActive = false
                        activeVoiceSessionId = ""
                        cleanupRecognizerOnMain()
                        abandonAudioFocusInternal()
                        eventEmitter?.invoke(
                            "voice_error",
                            JSONObject()
                                .put("sessionId", sessionId)
                                .put("code", mapped.first)
                                .put("message", mapped.second)
                                .put("nativeCode", error)
                                .toString()
                        )
                        emitVoiceState("idle", sessionId, effectiveLang)
                    }

                    override fun onResults(results: Bundle?) {
                        val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val scores = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                        val best = matches?.firstOrNull()?.trim().orEmpty()
                        val conf = if (scores != null && scores.isNotEmpty()) scores[0].toDouble() else 0.85
                        voiceListeningActive = false
                        activeVoiceSessionId = ""
                        cleanupRecognizerOnMain()
                        abandonAudioFocusInternal()
                        eventEmitter?.invoke(
                            "voice_final",
                            JSONObject()
                                .put("sessionId", sessionId)
                                .put("transcript", best)
                                .put("confidence", conf)
                                .put("language", effectiveLang)
                                .put("alternatives", JSONArray(matches ?: emptyList<String>()))
                                .put("timestamp", System.currentTimeMillis())
                                .toString()
                        )
                        emitVoiceState("idle", sessionId, effectiveLang)
                    }

                    override fun onPartialResults(partialResults: Bundle?) {
                        val partials = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val best = partials?.firstOrNull()?.trim().orEmpty()
                        if (best.isNotEmpty()) {
                            eventEmitter?.invoke(
                                "voice_partial",
                                JSONObject()
                                    .put("sessionId", sessionId)
                                    .put("transcript", best)
                                    .put("language", effectiveLang)
                                    .put("timestamp", System.currentTimeMillis())
                                    .toString()
                            )
                        }
                    }

                    override fun onEvent(eventType: Int, params: Bundle?) {}
                })

                val recognizerIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, effectiveLang)
                    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, silenceMs)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, silenceMs)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 400L)
                }
                sr.startListening(recognizerIntent)
            } catch (e: Exception) {
                voiceListeningActive = false
                activeVoiceSessionId = ""
                cleanupRecognizerOnMain()
                eventEmitter?.invoke(
                    "voice_error",
                    JSONObject()
                        .put("sessionId", sessionId)
                        .put("code", "start-failed")
                        .put("message", e.message ?: "Failed to start native SpeechRecognizer.")
                        .toString()
                )
            }
        }

        return JSONObject()
            .put("ok", true)
            .put("sessionId", sessionId)
            .put("language", effectiveLang)
            .toString()
    }

    @JavascriptInterface
    fun stopVoiceListening(): Boolean {
        stopVoiceListeningInternal("user-stop")
        return true
    }

    @JavascriptInterface
    fun cancelVoiceListening(): Boolean {
        stopVoiceListeningInternal("user-cancel")
        return true
    }

    @JavascriptInterface
    fun stopForegroundVoiceSession(): Boolean {
        foregroundVoiceRequested = false
        NexusVoiceService.stop(context)
        NexusVoiceService.onStopRequested = null
        return true
    }

    private fun stopVoiceListeningInternal(reason: String) {
        val sid = activeVoiceSessionId
        voiceListeningActive = false
        activeVoiceSessionId = ""
        mainHandler.post {
            try {
                if (reason == "user-stop") {
                    speechRecognizer?.stopListening()
                } else {
                    speechRecognizer?.cancel()
                    cleanupRecognizerOnMain()
                }
            } catch (_: Exception) {
                cleanupRecognizerOnMain()
            }
            abandonAudioFocusInternal()
            emitVoiceState("idle", sid, reason)
        }
    }

    private fun cleanupRecognizerOnMain() {
        try {
            speechRecognizer?.destroy()
        } catch (_: Exception) {
            // Ignore destroy errors
        } finally {
            speechRecognizer = null
        }
    }

    private fun emitVoiceState(state: String, sessionId: String, detail: String) {
        eventEmitter?.invoke(
            "voice_state",
            JSONObject()
                .put("state", state)
                .put("sessionId", sessionId)
                .put("detail", detail)
                .put("timestamp", System.currentTimeMillis())
                .toString()
        )
    }

    private fun mapAndroidSpeechError(error: Int): Pair<String, String> {
        return when (error) {
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
                "not-allowed" to "Microphone permission (RECORD_AUDIO) denied."
            SpeechRecognizer.ERROR_AUDIO ->
                "audio-capture" to "Audio recording error — check whether another app holds the mic."
            SpeechRecognizer.ERROR_NO_MATCH ->
                "no-speech" to "No recognizable speech detected."
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                "no-speech" to "Speech input timed out waiting for voice activity."
            SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                "network" to "Speech recognition network error."
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY ->
                "audio-capture" to "Speech recognizer is currently busy."
            SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                "language-not-supported" to "Selected speech language pack is unavailable on device."
            else ->
                "speech-error" to "Android SpeechRecognizer error ($error)."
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

    // ---------------------------------------------------------
    // NEXUS Phase 4.8 — Deep Native Integration Protocol
    // ---------------------------------------------------------

    @JavascriptInterface
    fun getBridgeMetadata(): String {
        return try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val ignoringBatteryOpt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && pm != null) {
                pm.isIgnoringBatteryOptimizations(context.packageName)
            } else {
                true
            }
            JSONObject().apply {
                put("bridgeVersion", 3)
                put("phase", "Stages 1-10")
                put("asyncCommandsSupported", true)
                put("packageId", context.packageName)
                put("sdkInt", Build.VERSION.SDK_INT)
                put("androidVersion", Build.VERSION.RELEASE ?: "unknown")
                put("isIgnoringBatteryOptimizations", ignoringBatteryOpt)
                put("workManagerAvailable", true)
                put("supportedEvents", JSONArray(listOf(
                    "app_lifecycle",
                    "battery_changed",
                    "power_connected",
                    "power_disconnected",
                    "connectivity_changed",
                    "permission_changed",
                    "notification_posted",
                    "notification_removed",
                    "native_task_update",
                    "command_result",
                    "deep_link_received",
                    "screen_monitor_tick",
                    "air_gesture",
                    "sentry_breach",
                    "agent_emergency_stop",
                    "voice_state",
                    "voice_partial",
                    "voice_final",
                    "voice_rms",
                    "voice_error",
                    "voice_audio_focus",
                    "tts_state",
                    "vision_media_picked",
                    "vision_media_cancelled",
                    "vision_error",
                    "local_llm_state",
                    "local_llm_download_progress",
                    "local_llm_stream"
                )))
            }.toString()
        } catch (_: Exception) {
            "{}"
        }
    }

    @JavascriptInterface
    fun getConnectivityStatus(): String {
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val activeNet = cm?.activeNetwork
            val caps = activeNet?.let { cm?.getNetworkCapabilities(it) }
            val wifi = caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ?: false
            val cellular = caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ?: false
            val ethernet = caps?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ?: false
            val validated = (caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ?: false) &&
                (caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) ?: false)
            val metered = if (cm != null && activeNet != null) cm.isActiveNetworkMetered else null

            JSONObject().apply {
                put("wifiConnected", wifi)
                put("mobileConnected", cellular)
                put("ethernetConnected", ethernet)
                put("internetConnected", validated)
                if (metered != null) put("metered", metered)
                put("timestamp", System.currentTimeMillis())
            }.toString()
        } catch (_: Exception) {
            "{}"
        }
    }

    @JavascriptInterface
    fun getNativeCapabilities(): String {
        val accEnabled = isAccessibilityEnabled()
        val accBound = NexusAccessibilityService.isRunning()
        val notifEnabled = isNotificationListenerEnabled()
        val writeSettings = Settings.System.canWrite(context)
        val hasFlash = hasTorch()
        val overlayGranted = Settings.canDrawOverlays(context)
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val batteryUnrestricted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && pm != null) {
            pm.isIgnoringBatteryOptimizations(context.packageName)
        } else {
            true
        }

        val items = JSONArray()
        fun addCap(
            id: String,
            category: String,
            label: String,
            supported: Boolean,
            permissionGranted: Boolean,
            requiresApproval: Boolean,
            reason: String
        ) {
            items.put(JSONObject().apply {
                put("id", id)
                put("category", category)
                put("label", label)
                put("supported", supported)
                put("permissionGranted", permissionGranted)
                put("requiresApproval", requiresApproval)
                put("reason", reason)
            })
        }

        addCap(
            "accessibility.inspection",
            "accessibility",
            "Screen Structure Inspection & Interactive Control",
            true,
            accEnabled && accBound,
            true,
            if (accBound) "Accessibility service bound with password redaction."
            else if (accEnabled) "Enabled in Settings; waiting for Android Accessibility binding."
            else "Disabled in Android Accessibility Settings."
        )
        addCap(
            "notifications.listener",
            "notifications",
            "Notification Summaries & History",
            true,
            notifEnabled,
            true,
            if (notifEnabled) "Notification listener active (sensitive OTP/PIN filtering enabled)."
            else "Notification access not granted."
        )
        addCap(
            "apps.integration",
            "apps",
            "Installed App Discovery & Intent Launching",
            true,
            true,
            false,
            "Android sandboxed launcher & URI intent resolution active."
        )
        addCap(
            "device.torch",
            "device",
            "Hardware Flashlight",
            hasFlash,
            hasFlash,
            false,
            if (hasFlash) "CameraManager torch available." else "No camera flash hardware detected."
        )
        addCap(
            "device.brightness",
            "device",
            "Screen Brightness Control",
            true,
            writeSettings,
            false,
            if (writeSettings) "WRITE_SETTINGS granted." else "Requires Modify System Settings access."
        )
        addCap(
            "device.volume",
            "device",
            "Audio Stream Volume & Media Keys",
            audioManager != null,
            audioManager != null,
            false,
            if (audioManager != null) "AudioManager stream controls ready." else "AudioManager unavailable."
        )
        addCap(
            "background.workmanager",
            "background",
            "WorkManager Deferrable Tasks",
            true,
            true,
            false,
            if (batteryUnrestricted) "WorkManager ready (unrestricted battery mode)."
            else "WorkManager ready; OS battery optimization active (subject to Doze)."
        )
        addCap(
            "overlay.hud",
            "overlay",
            "Floating Agent HUD",
            true,
            overlayGranted,
            true,
            if (overlayGranted) "Display over other apps permission granted." else "Requires SYSTEM_ALERT_WINDOW."
        )
        val micGranted = hasRuntimePermission("microphone")
        val recognizerAvail = try { SpeechRecognizer.isRecognitionAvailable(context) } catch (_: Exception) { false }
        addCap(
            "voice.recognition",
            "device",
            "Native Speech Recognition & Audio Focus",
            recognizerAvail,
            micGranted,
            false,
            if (!recognizerAvail) "Android SpeechRecognizer service unavailable on device."
            else if (!micGranted) "Requires RECORD_AUDIO microphone permission."
            else "Native SpeechRecognizer & AudioFocus ready (English/Hinglish/Hindi)."
        )
        val camGranted = hasRuntimePermission("camera")
        val hasBackCam = context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
        addCap(
            "vision.multimodal",
            "vision",
            "Visual & Multimodal Intelligence",
            hasBackCam,
            camGranted,
            false,
            if (!hasBackCam) "No camera hardware detected on device."
            else if (!camGranted) "Camera permission not granted; Scoped Photo Picker still available."
            else "Camera hardware, Scoped Photo Picker, and Accessibility Screen Context ready."
        )
        val hasArm64 = Build.SUPPORTED_ABIS.any { it.equals("arm64-v8a", ignoreCase = true) }
        addCap(
            "local_llm.gemma4",
            "ai",
            "On-Device Gemma 4 E2B (LiteRT-LM)",
            hasArm64,
            hasArm64,
            false,
            if (hasArm64) "LiteRT-LM 0.21.0 arm64-v8a runtime ready (weights stored outside APK)."
            else "Requires arm64-v8a Android hardware."
        )
        return items.toString()
    }

    // ---------------------------------------------------------
    // Phase 5.0 Visual Intelligence & Scoped Media Picker Bridge
    // ---------------------------------------------------------

    fun handleMediaPicked(uri: Uri, isDocument: Boolean) {
        Thread {
            try {
                if (uri.scheme?.lowercase() != "content") {
                    eventEmitter?.invoke(
                        "vision_error",
                        JSONObject().put("code", "INVALID_URI_SCHEME").put("message", "Only content:// URIs are permitted.").toString()
                    )
                    return@Thread
                }

                val cr = context.contentResolver
                val mimeType = cr.getType(uri) ?: if (isDocument) "application/pdf" else "image/jpeg"

                var displayName = if (isDocument) "document" else "image"
                var sizeBytes = -1L
                try {
                    cr.query(
                        uri,
                        arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                        null,
                        null,
                        null
                    )?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            if (nameIdx >= 0) displayName = cursor.getString(nameIdx) ?: displayName
                            val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                            if (sizeIdx >= 0) sizeBytes = cursor.getLong(sizeIdx)
                        }
                    }
                } catch (_: Exception) {}

                if (sizeBytes > 6 * 1024 * 1024) {
                    eventEmitter?.invoke(
                        "vision_error",
                        JSONObject().put("code", "PAYLOAD_TOO_LARGE").put("message", "Selected file exceeds 6 MB limit.").toString()
                    )
                    return@Thread
                }

                if (!isDocument) {
                    val boundsOptions = BitmapFactory.Options().apply {
                        inJustDecodeBounds = true
                    }
                    cr.openInputStream(uri)?.use { stream ->
                        BitmapFactory.decodeStream(stream, null, boundsOptions)
                    }

                    val origWidth = boundsOptions.outWidth
                    val origHeight = boundsOptions.outHeight
                    var inSampleSize = 1
                    val maxDim = 1280
                    while (origWidth / (inSampleSize * 2) >= maxDim || origHeight / (inSampleSize * 2) >= maxDim) {
                        inSampleSize *= 2
                    }

                    val decodeOptions = BitmapFactory.Options().apply {
                        this.inSampleSize = inSampleSize
                        inPreferredConfig = Bitmap.Config.RGB_565
                    }

                    val bitmap = cr.openInputStream(uri)?.use { stream ->
                        BitmapFactory.decodeStream(stream, null, decodeOptions)
                    }

                    if (bitmap == null) {
                        eventEmitter?.invoke(
                            "vision_error",
                            JSONObject().put("code", "DECODE_FAILED").put("message", "Could not decode selected image.").toString()
                        )
                        return@Thread
                    }

                    val baos = ByteArrayOutputStream()
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 85, baos)
                    val outBytes = baos.toByteArray()
                    bitmap.recycle()

                    val base64 = Base64.encodeToString(outBytes, Base64.NO_WRAP)
                    val payload = JSONObject().apply {
                        put("base64", base64)
                        put("mimeType", "image/jpeg")
                        put("fileName", displayName)
                        put("width", boundsOptions.outWidth)
                        put("height", boundsOptions.outHeight)
                        put("sizeBytes", outBytes.size)
                        put("isDocument", false)
                    }
                    eventEmitter?.invoke("vision_media_picked", payload.toString())
                } else {
                    val bytes = cr.openInputStream(uri)?.use { it.readBytes() }
                    if (bytes == null || bytes.isEmpty()) {
                        eventEmitter?.invoke(
                            "vision_error",
                            JSONObject().put("code", "READ_FAILED").put("message", "Document was empty or could not be read.").toString()
                        )
                        return@Thread
                    }
                    val isText = mimeType.startsWith("text/")
                    val base64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                    val textContent = if (isText) String(bytes, Charsets.UTF_8).take(60000) else null

                    val payload = JSONObject().apply {
                        put("base64", base64)
                        put("mimeType", mimeType)
                        put("fileName", displayName)
                        put("sizeBytes", bytes.size)
                        if (textContent != null) put("textContent", textContent)
                        put("isDocument", true)
                    }
                    eventEmitter?.invoke("vision_media_picked", payload.toString())
                }
            } catch (e: Exception) {
                eventEmitter?.invoke(
                    "vision_error",
                    JSONObject().put("code", "EXECUTION_FAILED").put("message", e.message ?: "Failed to process picked media.").toString()
                )
            }
        }.start()
    }

    fun handleMediaPickCancelled() {
        eventEmitter?.invoke(
            "vision_media_cancelled",
            JSONObject().put("cancelled", true).toString()
        )
    }

    @JavascriptInterface
    fun getVisionCapabilities(): String {
        return try {
            val pm = context.packageManager
            val hasCamera = pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
            val hasFlash = pm.hasSystemFeature(PackageManager.FEATURE_CAMERA_FLASH)
            val camPermission = hasRuntimePermission("camera")
            val accessibilityBound = NexusAccessibilityService.isRunning()

            JSONObject().apply {
                put("hasCamera", hasCamera)
                put("hasFlash", hasFlash)
                put("torchAvailable", hasTorch())
                put("cameraPermissionGranted", camPermission)
                put("photoPickerAvailable", true)
                put("documentPickerAvailable", true)
                put("screenContextAvailable", accessibilityBound)
            }.toString()
        } catch (_: Exception) {
            "{}"
        }
    }

    @JavascriptInterface
    fun pickImageFromPhotoPicker(): Boolean {
        return try {
            mediaPickerRequester?.invoke(false, emptyArray())
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun pickDocumentFromStorage(): Boolean {
        return try {
            mediaPickerRequester?.invoke(true, arrayOf("application/pdf", "image/*", "text/plain", "text/csv"))
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun getProtectedScreenContext(): String {
        return try {
            if (!NexusAccessibilityService.isRunning()) {
                return JSONObject().put("ok", false).put("error", "ACCESSIBILITY_NOT_RUNNING").toString()
            }
            val fg = JSONObject(NexusAccessibilityService.getForegroundContextJson())
            val dumpObj = JSONObject(NexusAccessibilityService.dumpScreenJson())
            if (dumpObj.has("error") && dumpObj.optString("error").isNotEmpty()) {
                return JSONObject().put("ok", false).put("error", dumpObj.optString("error")).toString()
            }
            val nodesArr = dumpObj.optJSONArray("nodes") ?: JSONArray()
            // Respect FLAG_SECURE & redact password views
            val sanitizedNodes = JSONArray()
            for (i in 0 until nodesArr.length()) {
                val node = nodesArr.optJSONObject(i) ?: continue
                val isPassword = node.optBoolean("isPassword", false) ||
                    node.optString("className", "").lowercase().contains("password")
                if (isPassword) {
                    node.put("text", "[REDACTED_PASSWORD_FIELD]")
                }
                sanitizedNodes.put(node)
            }
            JSONObject().apply {
                put("ok", true)
                put("packageName", fg.optString("packageName"))
                put("appLabel", fg.optString("appLabel"))
                put("nodes", sanitizedNodes)
                put("flagSecureEnforced", true)
            }.toString()
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: "Failed to read screen context").toString()
        }
    }

    @JavascriptInterface
    fun getAccessibilityStatus(): String {
        return NexusAccessibilityService.getStatusJson()
    }

    @JavascriptInterface
    fun getForegroundAppContext(): String {
        return NexusAccessibilityService.getForegroundContextJson()
    }

    @JavascriptInterface
    fun getNotificationSummary(): String {
        return NexusNotificationListenerService.getSummaryJson()
    }

    @JavascriptInterface
    fun getNotificationsFiltered(packageFilter: String, limit: Int): String {
        return NexusNotificationListenerService.getNotificationsJson(packageFilter, limit)
    }

    @JavascriptInterface
    fun dismissNotificationByKey(key: String): Boolean {
        return NexusNotificationListenerService.dismissNotificationByKey(key)
    }

    @JavascriptInterface
    fun triggerNotificationAction(key: String, actionIndex: Int): Boolean {
        return NexusNotificationListenerService.triggerActionByKey(key, actionIndex)
    }

    @JavascriptInterface
    fun scheduleWorkManagerTask(
        taskId: String,
        taskType: String,
        title: String,
        note: String,
        delaySeconds: Long,
        requiresNetwork: Boolean,
        requiresBatteryNotLow: Boolean
    ): String {
        return try {
            NexusBackgroundWorker.scheduleOneTime(
                context = context,
                taskId = taskId,
                taskType = taskType,
                title = title,
                checkpointNote = note,
                delaySeconds = delaySeconds,
                requiresNetwork = requiresNetwork,
                requiresBatteryNotLow = requiresBatteryNotLow
            ).toString()
        } catch (e: Exception) {
            JSONObject()
                .put("error", e.message ?: "WORKMANAGER_SCHEDULE_FAILED")
                .toString()
        }
    }

    @JavascriptInterface
    fun cancelWorkManagerTask(taskId: String): Boolean {
        return try {
            NexusBackgroundWorker.cancelTask(context, taskId)
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun getWorkManagerTasks(): String {
        return try {
            NexusBackgroundWorker.listTasksJson(context)
        } catch (_: Exception) {
            "[]"
        }
    }

    @JavascriptInterface
    fun isBatteryOptimizationIgnored(): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            pm.isIgnoringBatteryOptimizations(context.packageName)
        } else {
            true
        }
    }

    private fun isCooperativelyCancellable(command: String): Boolean {
        return when (command) {
            "device.diagnostics",
            "apps.list",
            "accessibility.dump_screen",
            "accessibility.find_elements",
            "vision.screen_context",
            "background.list_work",
            "notifications.summary",
            "notifications.list" -> true
            else -> false
        }
    }

    private fun recordCompletedResult(
        entry: ActiveCommandEntry,
        resultJson: String
    ) {
        synchronized(commandRegistryLock) {
            recentCommandResults[entry.requestId] = resultJson
            if (pendingCommandResults.size >= 64) {
                val eldestKey = pendingCommandResults.keys.firstOrNull()
                if (eldestKey != null) pendingCommandResults.remove(eldestKey)
            }
            pendingCommandResults[entry.requestId] = resultJson
            activeCommands.remove(entry.requestId)
        }
    }

    private fun buildCancelledJson(
        requestId: String,
        command: String,
        startedMs: Long,
        bridgeVersion: Int,
        outcome: String,
        message: String
    ): JSONObject {
        return JSONObject().apply {
            put("ok", false)
            put("verified", false)
            put("requestId", requestId)
            put("command", command)
            put("bridgeVersion", bridgeVersion)
            put("durationMs", (SystemClock.elapsedRealtime() - startedMs).coerceAtLeast(0L))
            put("errorCode", "CANCELLED")
            put("errorMessage", message)
            put("cancellationOutcome", outcome)
        }
    }

    fun markCommandResultDelivered(requestId: String) {
        if (requestId.isBlank()) return
        synchronized(commandRegistryLock) {
            pendingCommandResults.remove(requestId)
        }
    }

    fun peekPendingCommandResults(): List<String> {
        synchronized(commandRegistryLock) {
            return pendingCommandResults.values.toList()
        }
    }

    @JavascriptInterface
    fun consumePendingCommandResults(): String {
        val arr = JSONArray()
        synchronized(commandRegistryLock) {
            for (raw in pendingCommandResults.values) {
                try {
                    arr.put(JSONObject(raw))
                } catch (_: Exception) {
                    // Skip malformed entry
                }
            }
            pendingCommandResults.clear()
        }
        return arr.toString()
    }

    @JavascriptInterface
    fun notifyJsBridgeReady(): String {
        jsBridgeReadyFlusher?.invoke()
        return consumePendingCommandResults()
    }

    @JavascriptInterface
    fun executeTypedCommandAsync(commandJson: String): String {
        val submittedMs = SystemClock.elapsedRealtime()
        if (bridgeShuttingDown.get()) {
            return JSONObject().apply {
                put("accepted", false)
                put("errorCode", "EXECUTION_FAILED")
                put("errorMessage", "Native bridge is shutting down.")
            }.toString()
        }

        val req = try {
            JSONObject(commandJson)
        } catch (_: Exception) {
            return JSONObject().apply {
                put("accepted", false)
                put("errorCode", "INVALID_PARAMS")
                put("errorMessage", "Malformed command JSON payload.")
            }.toString()
        }

        val fallbackId = "cmd-${System.currentTimeMillis()}-${commandThreadSeq.getAndIncrement()}"
        val requestId = req.optString("requestId", "").trim().ifEmpty { fallbackId }
        val command = req.optString("command", "").trim()
        val params = req.optJSONObject("params") ?: JSONObject()

        if (command.isEmpty()) {
            return JSONObject().apply {
                put("accepted", false)
                put("requestId", requestId)
                put("errorCode", "INVALID_PARAMS")
                put("errorMessage", "Command name is required.")
            }.toString()
        }

        val coopCancel = isCooperativelyCancellable(command)
        val entry: ActiveCommandEntry
        synchronized(commandRegistryLock) {
            val existing = activeCommands[requestId]
            if (existing != null) {
                return JSONObject().apply {
                    put("accepted", true)
                    put("async", true)
                    put("duplicate", true)
                    put("status", "ALREADY_IN_FLIGHT")
                    put("requestId", requestId)
                    put("command", existing.command)
                    put("bridgeVersion", 3)
                }.toString()
            }
            val cached = recentCommandResults[requestId]
            if (cached != null) {
                return JSONObject().apply {
                    put("accepted", true)
                    put("async", true)
                    put("duplicate", true)
                    put("status", "ALREADY_COMPLETED")
                    put("requestId", requestId)
                    put("command", command)
                    put("bridgeVersion", 3)
                    put("result", JSONObject(cached))
                }.toString()
            }
            entry = ActiveCommandEntry(
                requestId = requestId,
                command = command,
                cooperativeCancelSupported = coopCancel
            )
            activeCommands[requestId] = entry
        }

        try {
            val future = commandExecutor.submit {
                if (bridgeShuttingDown.get()) {
                    synchronized(commandRegistryLock) { activeCommands.remove(requestId) }
                    return@submit
                }
                if (entry.cancelRequested.get()) {
                    if (entry.finalized.compareAndSet(false, true)) {
                        val cancelledJson = buildCancelledJson(
                            requestId = requestId,
                            command = command,
                            startedMs = submittedMs,
                            bridgeVersion = 3,
                            outcome = "cancelled_before_start",
                            message = "Command \"$command\" was cancelled prior to native execution."
                        ).toString()
                        recordCompletedResult(entry, cancelledJson)
                        eventEmitter?.invoke("command_result", cancelledJson)
                    }
                    return@submit
                }

                entry.started.set(true)
                val resultObj = executeTypedCommandInternal(
                    requestId = requestId,
                    command = command,
                    params = params,
                    startedMs = submittedMs,
                    bridgeVersion = 3,
                    cancelFlag = entry.cancelRequested
                )

                if (entry.cancelRequested.get()) {
                    if (resultObj.optString("errorCode") == "CANCELLED") {
                        resultObj.put("cancellationOutcome", "cancelled_cooperatively")
                    } else {
                        resultObj.put("cancellationRequestedWhileRunning", true)
                        resultObj.put("cancellationOutcome", "completed_before_cancel")
                    }
                }

                if (entry.finalized.compareAndSet(false, true)) {
                    val finalJson = resultObj.toString()
                    recordCompletedResult(entry, finalJson)
                    if (!bridgeShuttingDown.get()) {
                        eventEmitter?.invoke("command_result", finalJson)
                    }
                }
            }
            entry.future = future
        } catch (e: Exception) {
            synchronized(commandRegistryLock) { activeCommands.remove(requestId) }
            return JSONObject().apply {
                put("accepted", false)
                put("requestId", requestId)
                put("command", command)
                put("errorCode", "EXECUTION_FAILED")
                put("errorMessage", e.message ?: "Failed to enqueue async native command.")
            }.toString()
        }

        return JSONObject().apply {
            put("accepted", true)
            put("async", true)
            put("requestId", requestId)
            put("command", command)
            put("bridgeVersion", 3)
            put("cancellableBeforeStart", true)
            put("cooperativeCancelSupported", coopCancel)
        }.toString()
    }

    @JavascriptInterface
    fun cancelTypedCommand(requestId: String): String {
        val cleanId = requestId.trim()
        if (cleanId.isEmpty()) {
            return JSONObject().apply {
                put("cancelled", false)
                put("cancellable", false)
                put("errorCode", "INVALID_PARAMS")
                put("message", "requestId is required.")
            }.toString()
        }

        val entry = activeCommands[cleanId]
        if (entry == null) {
            val completedRaw = synchronized(commandRegistryLock) { recentCommandResults[cleanId] }
            return JSONObject().apply {
                put("requestId", cleanId)
                put("cancelled", false)
                put("cancellable", false)
                put("alreadyCompleted", completedRaw != null)
                put("notFound", completedRaw == null)
                put(
                    "message",
                    if (completedRaw != null) "Command already completed before cancellation arrived."
                    else "No active command registered for requestId."
                )
            }.toString()
        }

        entry.cancelRequested.set(true)
        val preventedBeforeStart = if (!entry.started.get()) {
            try {
                entry.future?.cancel(false) == true
            } catch (_: Exception) {
                false
            }
        } else {
            false
        }

        if (preventedBeforeStart && entry.finalized.compareAndSet(false, true)) {
            val cancelledJson = buildCancelledJson(
                requestId = cleanId,
                command = entry.command,
                startedMs = SystemClock.elapsedRealtime(),
                bridgeVersion = 3,
                outcome = "cancelled_before_start",
                message = "Command \"${entry.command}\" was cancelled prior to native execution."
            ).toString()
            recordCompletedResult(entry, cancelledJson)
            if (!bridgeShuttingDown.get()) {
                eventEmitter?.invoke("command_result", cancelledJson)
            }
            return JSONObject().apply {
                put("requestId", cleanId)
                put("cancelled", true)
                put("cancellable", true)
                put("status", "cancelled_before_start")
                put("message", "Queued command cancelled prior to native execution.")
            }.toString()
        }

        val coop = entry.cooperativeCancelSupported
        return JSONObject().apply {
            put("requestId", cleanId)
            put("cancelled", coop)
            put("cancellable", coop)
            put("status", if (coop) "cancel_requested" else "abort_not_interruptible")
            put(
                "message",
                if (coop) "Cooperative cancellation flagged for in-flight command."
                else "Command is already executing in Android OS APIs and cannot be forcibly interrupted; JS timeout/abort only stops awaiting."
            )
        }.toString()
    }

    @JavascriptInterface
    fun executeTypedCommand(commandJson: String): String {
        val startedMs = SystemClock.elapsedRealtime()
        val fallbackId = "cmd-${System.currentTimeMillis()}-${commandThreadSeq.getAndIncrement()}"
        val req = try {
            JSONObject(commandJson)
        } catch (_: Exception) {
            return JSONObject().apply {
                put("ok", false)
                put("verified", false)
                put("requestId", fallbackId)
                put("command", "")
                put("bridgeVersion", 2)
                put("durationMs", 0L)
                put("errorCode", "INVALID_PARAMS")
                put("errorMessage", "Malformed command JSON payload.")
            }.toString()
        }

        val requestId = req.optString("requestId", fallbackId).trim().ifEmpty { fallbackId }
        val command = req.optString("command", "").trim()
        val params = req.optJSONObject("params") ?: JSONObject()

        if (command.isEmpty()) {
            return JSONObject().apply {
                put("ok", false)
                put("verified", false)
                put("requestId", requestId)
                put("command", "")
                put("bridgeVersion", 2)
                put("durationMs", (SystemClock.elapsedRealtime() - startedMs).coerceAtLeast(0L))
                put("errorCode", "INVALID_PARAMS")
                put("errorMessage", "Command name is required.")
            }.toString()
        }

        return executeTypedCommandInternal(
            requestId = requestId,
            command = command,
            params = params,
            startedMs = startedMs,
            bridgeVersion = 2,
            cancelFlag = null
        ).toString()
    }

    private fun executeTypedCommandInternal(
        requestId: String,
        command: String,
        params: JSONObject,
        startedMs: Long,
        bridgeVersion: Int,
        cancelFlag: AtomicBoolean?
    ): JSONObject {
        fun reply(
            ok: Boolean,
            verified: Boolean,
            errorCode: String? = null,
            errorMessage: String? = null,
            data: Any? = null,
            verificationStatus: String? = null,
            dispatched: Boolean? = null,
            executed: Boolean? = null,
            verificationReason: String? = null,
            verificationEvidence: JSONObject? = null
        ): JSONObject {
            val resolvedStatus = verificationStatus ?: when {
                ok && verified -> "verified"
                !ok -> "failed"
                executed == true -> "executed"
                dispatched == true -> "dispatched"
                else -> "unconfirmed"
            }
            return JSONObject().apply {
                put("ok", ok)
                put("verified", verified)
                put("verificationStatus", resolvedStatus)
                if (dispatched != null) put("dispatched", dispatched)
                if (executed != null) put("executed", executed)
                if (verificationReason != null) put("verificationReason", verificationReason)
                if (verificationEvidence != null) put("verificationEvidence", verificationEvidence)
                put("requestId", requestId)
                put("command", command)
                put("bridgeVersion", bridgeVersion)
                put("durationMs", (SystemClock.elapsedRealtime() - startedMs).coerceAtLeast(0L))
                if (errorCode != null) put("errorCode", errorCode)
                if (errorMessage != null) put("errorMessage", errorMessage)
                if (data != null) put("data", data)
            }
        }

        if (cancelFlag?.get() == true) {
            return reply(false, false, "CANCELLED", "Command \"$command\" cancelled prior to execution.")
        }

        return try {
            when (command) {
                "device.diagnostics" -> {
                    val diag = JSONObject(getDeviceIntelligenceReport())
                    if (cancelFlag?.get() == true) {
                        return reply(false, false, "CANCELLED", "Command \"$command\" cancelled during collection.")
                    }
                    reply(diag.length() > 0, diag.length() > 0, if (diag.length() > 0) null else "EXECUTION_FAILED", null, diag)
                }
                "device.battery" -> {
                    val bat = JSONObject(getChargingTelemetry())
                    reply(bat.length() > 0, bat.length() > 0, if (bat.length() > 0) null else "EXECUTION_FAILED", null, bat)
                }
                "device.connectivity" -> {
                    val conn = JSONObject(getConnectivityStatus())
                    reply(conn.length() > 0, conn.length() > 0, null, null, conn)
                }
                "device.set_torch" -> {
                    if (!hasTorch()) {
                        return reply(false, false, "UNSUPPORTED_BY_OS", "Camera flash hardware is not available.")
                    }
                    val enabled = if (params.has("enabled")) params.optBoolean("enabled") else !torchEnabledState
                    val ok = setTorchEnabled(enabled)
                    val verifiedState = isTorchEnabled()
                    val matched = ok && verifiedState == enabled
                    reply(
                        matched,
                        matched,
                        if (matched) null else "VERIFICATION_FAILED",
                        if (matched) null else "Torch command did not verify state=$enabled.",
                        JSONObject().put("torchOn", verifiedState)
                    )
                }
                "device.set_volume" -> {
                    val stream = params.optString("stream", "media")
                    val hasPct = params.has("percent")
                    val requestedPct = if (hasPct) params.optInt("percent", 50).coerceIn(0, 100) else null
                    val actual = if (hasPct) {
                        setVolumePercent(stream, requestedPct!!)
                    } else {
                        adjustVolume(stream, params.optInt("delta", 1))
                    }
                    val validRange = actual in 0..100
                    val matched = validRange && (requestedPct == null || kotlin.math.abs(actual - requestedPct) <= 8)
                    val ev = JSONObject().apply {
                        put("predicateKind", "volume_range")
                        put("source", "hardware-readback")
                        put("observedValue", actual)
                        put("expectedValue", requestedPct ?: JSONObject.NULL)
                    }
                    reply(
                        ok = matched,
                        verified = matched,
                        errorCode = if (matched) null else "VERIFICATION_FAILED",
                        errorMessage = if (matched) null else "AudioManager volume readback ($actual%) did not match requested range for $stream.",
                        data = JSONObject().put("stream", stream).put("percent", actual),
                        verificationStatus = if (matched) "verified" else "failed",
                        dispatched = true,
                        executed = validRange,
                        verificationReason = if (matched) "Volume readback verified at $actual%." else "Volume readback mismatch ($actual%).",
                        verificationEvidence = ev
                    )
                }
                "device.set_mute" -> {
                    val muted = params.optBoolean("muted", true)
                    val ok = setMute(muted)
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "EXECUTION_FAILED",
                        errorMessage = if (ok) null else "AudioManager mute call failed.",
                        data = JSONObject().put("muted", muted),
                        verificationStatus = if (ok) "unconfirmed" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = if (ok) "Mute command executed; no independent stream mute readback confirmed." else "Mute call returned false."
                    )
                }
                "device.set_brightness" -> {
                    if (!Settings.System.canWrite(context)) {
                        return reply(false, false, "PERMISSION_DENIED", "Modify System Settings (WRITE_SETTINGS) is not granted.")
                    }
                    val pct = params.optInt("percent", 50).coerceIn(1, 100)
                    val ok = setBrightnessPercent(pct)
                    val actual = getBrightnessPercent()
                    val readable = actual in 0..100
                    val matched = ok && readable && kotlin.math.abs(actual - pct) <= 10
                    val ev = JSONObject().apply {
                        put("predicateKind", "brightness_range")
                        put("source", "hardware-readback")
                        put("observedValue", if (readable) actual else JSONObject.NULL)
                        put("expectedValue", pct)
                    }
                    reply(
                        ok = matched,
                        verified = matched,
                        errorCode = if (matched) null else "VERIFICATION_FAILED",
                        errorMessage = if (matched) null else "Brightness readback ($actual%) did not match requested $pct%.",
                        data = JSONObject().put("requestedPercent", pct).put("actualPercent", actual),
                        verificationStatus = if (matched) "verified" else if (ok && !readable) "unconfirmed" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = when {
                            matched -> "Brightness readback verified at $actual%."
                            ok && !readable -> "Brightness write executed; readback value unavailable."
                            else -> "Brightness readback mismatch: expected $pct%, observed $actual%."
                        },
                        verificationEvidence = ev
                    )
                }
                "device.open_settings" -> {
                    val screen = params.optString("screen", "settings")
                    val ok = openSystemSettings(screen)
                    reply(ok, ok, if (ok) null else "ACTIVITY_NOT_FOUND", if (ok) null else "Unable to open settings: $screen")
                }
                "accessibility.status" -> {
                    val st = JSONObject(NexusAccessibilityService.getStatusJson())
                    reply(true, true, null, null, st)
                }
                "accessibility.dump_screen" -> {
                    if (!NexusAccessibilityService.isRunning()) {
                        return reply(false, false, "PERMISSION_DENIED", "Accessibility service is not active.")
                    }
                    val dump = JSONObject(NexusAccessibilityService.dumpScreenJson())
                    if (cancelFlag?.get() == true) {
                        return reply(false, false, "CANCELLED", "Command \"$command\" cancelled.")
                    }
                    val hasErr = dump.has("error") && dump.optString("error").isNotEmpty()
                    reply(!hasErr, !hasErr, if (hasErr) "EXECUTION_FAILED" else null, dump.optString("error", null), dump)
                }
                "accessibility.foreground_context" -> {
                    if (!NexusAccessibilityService.isRunning()) {
                        return reply(false, false, "PERMISSION_DENIED", "Accessibility service is not active.")
                    }
                    val ctx = JSONObject(NexusAccessibilityService.getForegroundContextJson())
                    val ok = ctx.optBoolean("ok", false)
                    reply(ok, ok, if (ok) null else "EXECUTION_FAILED", ctx.optString("error", null), ctx)
                }
                "accessibility.find_elements" -> {
                    if (!NexusAccessibilityService.isRunning()) {
                        return reply(false, false, "PERMISSION_DENIED", "Accessibility service is not active.")
                    }
                    val query = params.optString("query", "")
                    val arr = JSONArray(NexusAccessibilityService.findElementsJson(query))
                    if (cancelFlag?.get() == true) {
                        return reply(false, false, "CANCELLED", "Command \"$command\" cancelled.")
                    }
                    reply(true, true, null, null, JSONObject().put("elements", arr).put("count", arr.length()))
                }
                "accessibility.click_text" -> {
                    if (!NexusAccessibilityService.isRunning()) {
                        return reply(false, false, "PERMISSION_DENIED", "Accessibility service is not active.")
                    }
                    val query = params.optString("query", "")
                    if (query.isBlank()) return reply(false, false, "INVALID_PARAMS", "query is required.")
                    val ok = NexusAccessibilityService.clickByText(query)
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "EXECUTION_FAILED",
                        errorMessage = if (ok) null else "Element \"$query\" could not be clicked.",
                        verificationStatus = if (ok) "executed" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = if (ok) "Click dispatched for \"$query\"; post-action screen state not yet verified." else "Element \"$query\" was not found or click failed."
                    )
                }
                "accessibility.click_id" -> {
                    if (!NexusAccessibilityService.isRunning()) {
                        return reply(false, false, "PERMISSION_DENIED", "Accessibility service is not active.")
                    }
                    val viewId = params.optString("viewId", "")
                    if (viewId.isBlank()) return reply(false, false, "INVALID_PARAMS", "viewId is required.")
                    val ok = NexusAccessibilityService.clickElementById(viewId)
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "EXECUTION_FAILED",
                        errorMessage = if (ok) null else "ViewId \"$viewId\" not found or not clickable.",
                        verificationStatus = if (ok) "executed" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = if (ok) "Click dispatched for viewId \"$viewId\"; post-action screen state not yet verified." else "ViewId \"$viewId\" not found or click failed."
                    )
                }
                "accessibility.type_text" -> {
                    if (!NexusAccessibilityService.isRunning()) {
                        return reply(false, false, "PERMISSION_DENIED", "Accessibility service is not active.")
                    }
                    val text = params.optString("text", "")
                    val viewId = params.optString("viewId", "")
                    val submit = params.optBoolean("submit", false)
                    val outcome = if (viewId.isNotBlank()) {
                        NexusAccessibilityService.setTextByElementDetailed(viewId, text, submit)
                    } else {
                        NexusAccessibilityService.typeTextDetailed(text, submit)
                    }
                    val ok = outcome.optBoolean("ok", false)
                    val verified = outcome.optBoolean("verified", false)
                    val status = outcome.optString("status", if (verified) "verified" else if (ok) "unconfirmed" else "failed")
                    val reason = outcome.optString("reason", "")
                    val errCode = outcome.optString("errorCode", "").ifEmpty { if (!ok) "EXECUTION_FAILED" else "" }.ifEmpty { null }
                    reply(
                        ok = ok,
                        verified = verified,
                        errorCode = errCode,
                        errorMessage = if (ok) null else reason.ifEmpty { "Text entry failed verification." },
                        data = JSONObject().put("status", status),
                        verificationStatus = status,
                        dispatched = outcome.optBoolean("dispatched", false),
                        executed = outcome.optBoolean("executed", false),
                        verificationReason = reason.ifEmpty { null },
                        verificationEvidence = outcome.optJSONObject("evidence")
                    )
                }
                "accessibility.scroll" -> {
                    if (!NexusAccessibilityService.isRunning()) {
                        return reply(false, false, "PERMISSION_DENIED", "Accessibility service is not active.")
                    }
                    val dir = params.optString("direction", "down")
                    val ok = NexusAccessibilityService.scroll(dir)
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "EXECUTION_FAILED",
                        errorMessage = if (ok) null else "Scroll $dir failed.",
                        verificationStatus = if (ok) "dispatched" else "failed",
                        dispatched = ok,
                        executed = false,
                        verificationReason = if (ok) "Scroll gesture ($dir) accepted by Android; screen change not yet verified." else "Scroll gesture ($dir) was rejected."
                    )
                }
                "accessibility.global_action" -> {
                    if (!NexusAccessibilityService.isRunning()) {
                        return reply(false, false, "PERMISSION_DENIED", "Accessibility service is not active.")
                    }
                    val action = params.optString("action", "")
                    val ok = NexusAccessibilityService.performAction(action)
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "EXECUTION_FAILED",
                        errorMessage = if (ok) null else "Global action \"$action\" failed.",
                        verificationStatus = if (ok) "dispatched" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = if (ok) "Global action \"$action\" dispatched; resulting OS state not yet verified." else "Global action \"$action\" returned false."
                    )
                }
                "notifications.summary" -> {
                    if (!isNotificationListenerEnabled()) {
                        return reply(false, false, "PERMISSION_DENIED", "Notification Listener is not enabled.")
                    }
                    val summary = JSONObject(NexusNotificationListenerService.getSummaryJson())
                    reply(true, true, null, null, summary)
                }
                "notifications.list" -> {
                    if (!isNotificationListenerEnabled()) {
                        return reply(false, false, "PERMISSION_DENIED", "Notification Listener is not enabled.")
                    }
                    val filter = params.optString("packageFilter", "")
                    val limit = params.optInt("limit", 25)
                    val arr = JSONArray(NexusNotificationListenerService.getNotificationsJson(filter, limit))
                    reply(true, true, null, null, JSONObject().put("items", arr).put("count", arr.length()))
                }
                "notifications.dismiss" -> {
                    if (!isNotificationListenerEnabled()) {
                        return reply(false, false, "PERMISSION_DENIED", "Notification Listener is not enabled.")
                    }
                    val key = params.optString("key", "")
                    val outcome = NexusNotificationListenerService.dismissNotificationByKeyDetailed(key)
                    val ok = outcome.optBoolean("ok", false)
                    val verified = outcome.optBoolean("verified", false)
                    val status = outcome.optString("status", if (verified) "verified" else if (ok) "dispatched" else "failed")
                    val reason = outcome.optString("reason", "")
                    val errCode = outcome.optString("errorCode", "").ifEmpty { if (!ok) "EXECUTION_FAILED" else "" }.ifEmpty { null }
                    reply(
                        ok = ok,
                        verified = verified,
                        errorCode = errCode,
                        errorMessage = if (ok) null else reason.ifEmpty { "Could not dismiss notification." },
                        data = JSONObject().put("key", key).put("status", status),
                        verificationStatus = status,
                        dispatched = outcome.optBoolean("dispatched", false),
                        executed = outcome.optBoolean("executed", false),
                        verificationReason = reason.ifEmpty { null },
                        verificationEvidence = outcome.optJSONObject("evidence")
                    )
                }
                "notifications.trigger_action" -> {
                    if (!isNotificationListenerEnabled()) {
                        return reply(false, false, "PERMISSION_DENIED", "Notification Listener is not enabled.")
                    }
                    val key = params.optString("key", "")
                    val idx = params.optInt("actionIndex", 0)
                    val ok = NexusNotificationListenerService.triggerActionByKey(key, idx)
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "EXECUTION_FAILED",
                        errorMessage = if (ok) null else "Notification action failed.",
                        verificationStatus = if (ok) "dispatched" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = if (ok) "Notification PendingIntent dispatched; downstream app state not verified." else "Notification action dispatch failed."
                    )
                }
                "apps.list" -> {
                    val apps = JSONArray(getInstalledApps())
                    if (cancelFlag?.get() == true) {
                        return reply(false, false, "CANCELLED", "Command \"$command\" cancelled.")
                    }
                    reply(true, true, null, null, JSONObject().put("apps", apps).put("count", apps.length()))
                }
                "apps.launch_package" -> {
                    val pkg = params.optString("packageName", "").trim()
                    if (pkg.isEmpty()) return reply(false, false, "INVALID_PARAMS", "packageName is required.")
                    val ok = launchAppByPackage(pkg)
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "ACTIVITY_NOT_FOUND",
                        errorMessage = if (ok) null else "Package $pkg cannot be launched.",
                        data = JSONObject().put("packageName", pkg).put("dispatched", ok),
                        verificationStatus = if (ok) "dispatched" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = if (ok) "Launcher intent dispatched for $pkg; foreground arrival not yet verified." else "Package $pkg could not be launched."
                    )
                }
                "apps.launch_name" -> {
                    val query = params.optString("query", "").trim()
                    if (query.isEmpty()) return reply(false, false, "INVALID_PARAMS", "query is required.")
                    val hit = resolveAppPackage(query)
                    val ok = hit != null && launchAppByPackage(hit.first)
                    val launched = if (ok) hit!!.second else ""
                    val pkg = if (ok) hit!!.first else ""
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "ACTIVITY_NOT_FOUND",
                        errorMessage = if (ok) null else "No matching launchable app for \"$query\".",
                        data = JSONObject().put("launchedName", launched).put("packageName", pkg).put("dispatched", ok),
                        verificationStatus = if (ok) "dispatched" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = if (ok) "Launcher intent dispatched for $pkg; foreground arrival not yet verified." else "No matching launchable app for \"$query\"."
                    )
                }
                "apps.open_deep_link" -> {
                    val url = params.optString("url", "").trim()
                    val parsed = try { Uri.parse(url) } catch (_: Exception) { null }
                    val scheme = parsed?.scheme?.lowercase().orEmpty()
                    val allowed = setOf("https", "http", "nexus", "geo", "spotify", "roblox", "google.navigation", "tel", "smsto", "mailto")
                    if (url.isEmpty() || !allowed.contains(scheme)) {
                        return reply(false, false, "INVALID_PARAMS", "Blocked or invalid deep-link scheme: \"$scheme\".")
                    }
                    val ok = openUrl(url)
                    reply(
                        ok = ok,
                        verified = false,
                        errorCode = if (ok) null else "ACTIVITY_NOT_FOUND",
                        errorMessage = if (ok) null else "No handler found for deep link.",
                        data = JSONObject().put("scheme", scheme).put("dispatched", ok),
                        verificationStatus = if (ok) "dispatched" else "failed",
                        dispatched = ok,
                        executed = ok,
                        verificationReason = if (ok) "Deep-link intent ($scheme:) dispatched; handler UI arrival not yet verified." else "No handler resolved for deep link."
                    )
                }
                "background.schedule_work" -> {
                    val record = NexusBackgroundWorker.scheduleOneTime(
                        context = context,
                        taskId = params.optString("taskId", requestId),
                        taskType = params.optString("taskType", "checkpoint_sync"),
                        title = params.optString("title", "NEXUS Background Task"),
                        checkpointNote = params.optString("note", ""),
                        delaySeconds = params.optLong("delaySeconds", 0L),
                        requiresNetwork = params.optBoolean("requiresNetwork", false),
                        requiresBatteryNotLow = params.optBoolean("requiresBatteryNotLow", false)
                    )
                    reply(true, true, null, null, record)
                }
                "background.cancel_work" -> {
                    val taskId = params.optString("taskId", "")
                    val ok = NexusBackgroundWorker.cancelTask(context, taskId)
                    reply(ok, ok, if (ok) null else "INVALID_PARAMS", if (ok) null else "taskId required.")
                }
                "background.list_work" -> {
                    val arr = JSONArray(NexusBackgroundWorker.listTasksJson(context))
                    if (cancelFlag?.get() == true) {
                        return reply(false, false, "CANCELLED", "Command \"$command\" cancelled.")
                    }
                    reply(true, true, null, null, JSONObject().put("tasks", arr).put("count", arr.length()))
                }
                "background.battery_optimization_status" -> {
                    val ignored = isBatteryOptimizationIgnored()
                    reply(
                        true,
                        true,
                        null,
                        null,
                        JSONObject()
                            .put("ignoringBatteryOptimizations", ignored)
                            .put("dozeNotice", if (ignored) "Unrestricted background standby." else "Battery optimization active; OS Doze limits apply.")
                    )
                }
                "voice.capabilities" -> {
                    val vCaps = JSONObject(getVoiceCapabilities())
                    reply(true, true, null, null, vCaps)
                }
                "voice.start_listening" -> {
                    val startRes = JSONObject(startVoiceListening(params.toString()))
                    val ok = startRes.optBoolean("ok", false)
                    reply(
                        ok,
                        ok,
                        if (ok) null else startRes.optString("errorCode", "EXECUTION_FAILED"),
                        if (ok) null else startRes.optString("errorMessage", "Unable to start listening."),
                        startRes
                    )
                }
                "voice.stop_listening" -> {
                    val ok = stopVoiceListening()
                    reply(ok, ok, null, null, JSONObject().put("stopped", ok))
                }
                "voice.cancel_listening" -> {
                    val ok = cancelVoiceListening()
                    reply(ok, ok, null, null, JSONObject().put("cancelled", ok))
                }
                "voice.speak" -> {
                    val txt = params.optString("text", "")
                    if (txt.isBlank()) return reply(false, false, "INVALID_PARAMS", "text is required.")
                    val ok = speakNativeWithOptions(
                        txt,
                        params.optDouble("rate", 1.0).toFloat(),
                        params.optDouble("pitch", 0.78).toFloat(),
                        params.optDouble("volume", 1.0).toFloat(),
                        params.optString("language", "en-US"),
                        params.optBoolean("flush", true)
                    )
                    reply(ok, ok, if (ok) null else "UNSUPPORTED_BY_OS", if (ok) null else "Native TTS unavailable or not ready.")
                }
                "voice.stop_speaking" -> {
                    stopNativeSpeech()
                    reply(true, true, null, null, JSONObject().put("stopped", true))
                }
                "vision.capabilities" -> {
                    val caps = JSONObject(getVisionCapabilities())
                    reply(true, true, null, null, caps)
                }
                "vision.pick_image" -> {
                    val launched = pickImageFromPhotoPicker()
                    reply(
                        launched,
                        launched,
                        if (launched) null else "EXECUTION_FAILED",
                        if (launched) null else "Unable to launch Scoped Photo Picker.",
                        JSONObject().put("launched", launched)
                    )
                }
                "vision.pick_document" -> {
                    val launched = pickDocumentFromStorage()
                    reply(
                        launched,
                        launched,
                        if (launched) null else "EXECUTION_FAILED",
                        if (launched) null else "Unable to launch Document Picker.",
                        JSONObject().put("launched", launched)
                    )
                }
                "vision.screen_context" -> {
                    val screenJson = JSONObject(getProtectedScreenContext())
                    if (cancelFlag?.get() == true) {
                        return reply(false, false, "CANCELLED", "Command \"$command\" cancelled.")
                    }
                    val ok = screenJson.optBoolean("ok", false)
                    reply(
                        ok,
                        ok,
                        if (ok) null else "PERMISSION_DENIED",
                        if (ok) null else screenJson.optString("error", "Accessibility service not active."),
                        screenJson
                    )
                }
                "camera.flash" -> {
                    val enabled = params.optBoolean("enabled", !torchEnabledState)
                    val ok = setTorchEnabled(enabled)
                    reply(
                        ok,
                        ok,
                        if (ok) null else "UNSUPPORTED_BY_OS",
                        if (ok) null else "No hardware flash or camera busy.",
                        JSONObject().put("torchEnabled", torchEnabledState)
                    )
                }
                else -> reply(false, false, "UNSUPPORTED_COMMAND", "Unknown typed command: $command")
            }
        } catch (e: Exception) {
            reply(false, false, "EXECUTION_FAILED", e.message ?: "Native command threw exception.")
        }
    }

    // ---------------------------------------------------------
    // Phase 5.2 — On-Device Local Gemma 4 E2B (LiteRT-LM) Bridge
    // ---------------------------------------------------------

    fun handleLocalModelPicked(uri: Uri) {
        localGemmaManager.handlePickedModelUri(uri)
    }

    fun handleLocalModelPickCancelled() {
        eventEmitter?.invoke(
            "local_llm_download_progress",
            JSONObject()
                .put("modelId", NexusLocalGemmaManager.MODEL_ID)
                .put("phase", "cancelled")
                .put("downloadedBytes", 0)
                .put("totalBytes", NexusLocalGemmaManager.EXPECTED_SIZE_BYTES)
                .put("percent", 0)
                .put("message", "File selection cancelled.")
                .put("timestamp", System.currentTimeMillis())
                .toString()
        )
    }

    @JavascriptInterface
    fun getLocalLlmStatus(): String {
        return try {
            localGemmaManager.getStatusJson()
        } catch (e: Exception) {
            JSONObject()
                .put("supported", false)
                .put("state", "error")
                .put("lastError", e.message ?: "Unable to read local Gemma status.")
                .toString()
        }
    }

    @JavascriptInterface
    fun startLocalModelDownload(modelId: String, customUrlJson: String): String {
        val customUrl = try {
            if (customUrlJson.isBlank()) {
                ""
            } else if (customUrlJson.trim().startsWith("{")) {
                JSONObject(customUrlJson).optString("url", "")
            } else {
                customUrlJson.trim()
            }
        } catch (_: Exception) {
            ""
        }
        return try {
            localGemmaManager.startDownload(modelId, customUrl)
        } catch (e: Exception) {
            JSONObject()
                .put("ok", false)
                .put("errorCode", "EXECUTION_FAILED")
                .put("message", e.message ?: "Failed to start model download.")
                .toString()
        }
    }

    @JavascriptInterface
    fun cancelLocalModelDownload(): String {
        return try {
            localGemmaManager.cancelDownload()
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("message", e.message ?: "Cancel failed.").toString()
        }
    }

    @JavascriptInterface
    fun pickLocalModelFile(): Boolean {
        return try {
            val requester = localModelPickerRequester ?: return false
            requester.invoke()
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun deleteLocalModel(modelId: String): String {
        return try {
            localGemmaManager.deleteModel(modelId)
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("message", e.message ?: "Delete failed.").toString()
        }
    }

    @JavascriptInterface
    fun loadLocalModel(modelId: String, preferGpu: Boolean): String {
        return try {
            localGemmaManager.loadModel(modelId, preferGpu)
        } catch (e: Exception) {
            JSONObject()
                .put("ok", false)
                .put("errorCode", "EXECUTION_FAILED")
                .put("message", e.message ?: "Load failed.")
                .toString()
        }
    }

    @JavascriptInterface
    fun unloadLocalModel(): String {
        return try {
            localGemmaManager.unloadModel()
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("message", e.message ?: "Unload failed.").toString()
        }
    }

    @JavascriptInterface
    fun startLocalInference(requestJson: String): String {
        return try {
            localGemmaManager.startInference(requestJson)
        } catch (e: Exception) {
            JSONObject()
                .put("ok", false)
                .put("errorCode", "EXECUTION_FAILED")
                .put("message", e.message ?: "Inference start failed.")
                .toString()
        }
    }

    @JavascriptInterface
    fun cancelLocalInference(requestId: String): String {
        return try {
            localGemmaManager.cancelInference(requestId)
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("cancelled", false).put("message", e.message ?: "Cancel failed.").toString()
        }
    }
}
