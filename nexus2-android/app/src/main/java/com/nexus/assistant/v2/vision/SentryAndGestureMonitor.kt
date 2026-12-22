package com.nexus.assistant.v2.vision

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.services.NexusAccessibilityService
import com.nexus.assistant.v2.services.NexusReminderReceiver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.sqrt

data class SentryGestureState(
    val sentryArmed: Boolean = false,
    val airGesturesArmed: Boolean = false,
    val lastEvent: String = "Idle",
    val breachCount: Int = 0,
)

/**
 * Port of NEXUS v1 Sentry Motion Watchdog (accelerometer) and Air Gestures (proximity sensor).
 * - Automatically disarms when EmergencyStopBus fires.
 * - Air gesture wave -> next track, double wave -> screenshot, palm hover -> play/pause.
 */
class SentryAndGestureMonitor(
    private val context: Context,
    private val cameraManager: CameraAndVisionManager,
    private val speakCallback: (String) -> Boolean,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val sensorManager = context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

    private var lastAccelMag = 0f
    private var lastBreachMs = 0L
    private var proximityNearMs = 0L
    private var lastWaveMs = 0L

    private val _state = MutableStateFlow(SentryGestureState())
    val state: StateFlow<SentryGestureState> = _state.asStateFlow()

    private val sentryListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
            if (!_state.value.sentryArmed || event == null || EmergencyStopBus.isStopped.value) return
            val x = event.values[0]
            val y = event.values[1]
            val z = event.values[2]
            val mag = sqrt((x * x + y * y + z * z).toDouble()).toFloat()
            if (lastAccelMag == 0f) {
                lastAccelMag = mag
                return
            }
            val delta = abs(mag - lastAccelMag)
            lastAccelMag = mag
            val now = System.currentTimeMillis()
            if (delta > 2.4f && (now - lastBreachMs) > 6_000L) {
                lastBreachMs = now
                onSentryBreach(delta)
            }
        }
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    private val gestureListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent?) {
            if (!_state.value.airGesturesArmed || event == null || EmergencyStopBus.isStopped.value) return
            val dist = event.values[0]
            val max = event.sensor.maximumRange
            val isNear = (dist < max && dist <= 4.0f) || dist == 0f
            val now = System.currentTimeMillis()
            if (isNear) {
                if (proximityNearMs == 0L) proximityNearMs = now
            } else if (proximityNearMs > 0L) {
                val dur = now - proximityNearMs
                proximityNearMs = 0L
                if (dur in 25L..800L) {
                    if ((now - lastWaveMs) in 80L..1200L) {
                        lastWaveMs = 0L
                        onGesture("double_wave")
                    } else {
                        lastWaveMs = now
                        mainHandler.postDelayed({
                            if (lastWaveMs == now) onGesture("wave")
                        }, 420L)
                    }
                } else if (dur in 801L..3500L) {
                    onGesture("palm_hover")
                }
            }
        }
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    init {
        EmergencyStopBus.registerListener {
            setSentryArmed(false)
            setAirGesturesArmed(false)
        }
    }

    fun setSentryArmed(armed: Boolean): Boolean {
        val sm = sensorManager ?: return false
        if (armed) {
            val accel = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return false
            lastAccelMag = 0f
            sm.registerListener(sentryListener, accel, SensorManager.SENSOR_DELAY_NORMAL)
            _state.value = _state.value.copy(sentryArmed = true, lastEvent = "Sentry watchdog armed")
        } else {
            runCatching { sm.unregisterListener(sentryListener) }
            _state.value = _state.value.copy(sentryArmed = false, lastEvent = "Sentry disarmed")
        }
        return true
    }

    fun setAirGesturesArmed(armed: Boolean): Boolean {
        val sm = sensorManager ?: return false
        if (armed) {
            val prox = sm.getDefaultSensor(Sensor.TYPE_PROXIMITY) ?: return false
            sm.registerListener(gestureListener, prox, SensorManager.SENSOR_DELAY_NORMAL)
            _state.value = _state.value.copy(airGesturesArmed = true, lastEvent = "Air gestures active")
        } else {
            runCatching { sm.unregisterListener(gestureListener) }
            _state.value = _state.value.copy(airGesturesArmed = false, lastEvent = "Air gestures off")
        }
        return true
    }

    private fun onSentryBreach(delta: Float) {
        val count = _state.value.breachCount + 1
        _state.value = _state.value.copy(
            breachCount = count,
            lastEvent = "Sentry motion alert (delta=${"%.2f".format(delta)})",
        )
        NexusReminderReceiver.showReminderNotification(
            context,
            7700 + count,
            "NEXUS 2 Sentry Alert",
            "Movement detected (delta=${"%.2f".format(delta)}).",
        )
        speakCallback("Security alert. Movement detected by NEXUS 2.")
        scope.launch {
            cameraManager.captureSnapshot(useFrontCamera = true)
        }
    }

    private fun onGesture(gesture: String) {
        val detail = when (gesture) {
            "wave" -> {
                dispatchMedia(KeyEvent.KEYCODE_MEDIA_NEXT)
                "Wave -> Next track"
            }
            "double_wave" -> {
                NexusAccessibilityService.instance?.performGlobal("screenshot")
                "Double wave -> Screenshot"
            }
            "palm_hover" -> {
                dispatchMedia(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
                "Palm hover -> Play/Pause"
            }
            else -> gesture
        }
        _state.value = _state.value.copy(lastEvent = detail)
    }

    private fun dispatchMedia(keyCode: Int) {
        val am = audioManager ?: return
        val now = SystemClock.uptimeMillis()
        am.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0))
        am.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0))
    }

    fun release() {
        setSentryArmed(false)
        setAirGesturesArmed(false)
        mainHandler.removeCallbacksAndMessages(null)
    }
}
