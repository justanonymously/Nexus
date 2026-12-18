package com.nexus.assistant

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

class NexusNativeBridge(
    private val context: Context,
    private val permissionRequester: ((Array<String>) -> Unit)? = null
) {

    private val cameraManager: CameraManager? =
        context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
    private val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    private var torchEnabledState = false
    private var torchCameraId: String? = null
    private var torchCallbackRegistered = false

    private var tts: TextToSpeech? = null
    @Volatile
    private var ttsReady = false

    private val torchCallback = object : CameraManager.TorchCallback() {
        override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
            if (cameraId == torchCameraId) {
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
            for (id in cm.cameraIdList) {
                val chars = cm.getCameraCharacteristics(id)
                val hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
                val lensFacing = chars.get(CameraCharacteristics.LENS_FACING)
                if (hasFlash && (lensFacing == CameraCharacteristics.LENS_FACING_BACK || torchCameraId == null)) {
                    torchCameraId = id
                    if (lensFacing == CameraCharacteristics.LENS_FACING_BACK) break
                }
            }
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
    @Suppress("DEPRECATION")
    fun launchAppByName(query: String): String {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return ""
        return try {
            val pm = context.packageManager
            val launcherIntent = Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
            }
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

            if (bestPkg.isNotEmpty() && launchAppByPackage(bestPkg)) {
                bestName
            } else {
                ""
            }
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun openSystemSettings(screen: String): Boolean {
        return try {
            val intent = when (screen) {
                "wifi" -> Intent(Settings.ACTION_WIFI_SETTINGS)
                "bluetooth" -> Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
                "display" -> Intent(Settings.ACTION_DISPLAY_SETTINGS)
                "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                "overlay" -> Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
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
            false
        }
    }

    @JavascriptInterface
    fun hasTorch(): Boolean {
        if (torchCameraId == null) initTorch()
        return torchCameraId != null
    }

    @JavascriptInterface
    fun isTorchEnabled(): Boolean = torchEnabledState

    @JavascriptInterface
    fun setTorchEnabled(enabled: Boolean): Boolean {
        if (torchCameraId == null) initTorch()
        val id = torchCameraId ?: return false
        val cm = cameraManager ?: return false
        return try {
            cm.setTorchMode(id, enabled)
            torchEnabledState = enabled
            true
        } catch (_: Exception) {
            false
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
    fun requestRuntimePermission(permissionType: String): Boolean {
        val perm = when (permissionType) {
            "microphone" -> Manifest.permission.RECORD_AUDIO
            "camera" -> Manifest.permission.CAMERA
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

            JSONObject().apply {
                put("model", fullModel.ifEmpty { "Android Device" })
                put("androidVersion", "Android ${Build.VERSION.RELEASE}")
                if (level in 0..100) {
                    put("batteryLevel", level)
                }
                put("batteryCharging", charging)
            }.toString()
        } catch (_: Exception) {
            "{}"
        }
    }
}
