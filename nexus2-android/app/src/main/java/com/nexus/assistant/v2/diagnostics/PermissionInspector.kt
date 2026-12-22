package com.nexus.assistant.v2.diagnostics

import android.Manifest
import android.app.AlarmManager
import android.app.AppOpsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.os.Process
import android.provider.Settings
import android.text.TextUtils
import androidx.biometric.BiometricManager
import androidx.core.content.ContextCompat
import com.nexus.assistant.v2.core.model.PermissionItem
import com.nexus.assistant.v2.core.model.PermissionState

class PermissionInspector(private val context: Context) {

    fun inspectAll(): List<PermissionItem> {
        val items = mutableListOf<PermissionItem>()

        items.add(
            PermissionItem(
                id = "ACCESSIBILITY",
                title = "Accessibility Service",
                whyNeeded = "Read screen elements, tap, scroll, type, and take API 30+ screenshots.",
                state = if (isAccessibilityServiceEnabled()) PermissionState.GRANTED else PermissionState.DENIED,
                detail = if (isAccessibilityServiceEnabled()) "Active (service enabled in system settings)." else "Disabled — enable in Accessibility Settings.",
                isSpecialAccess = true,
                restrictionNote = buildAccessibilityRestrictionNote(),
            )
        )

        items.add(
            PermissionItem(
                id = "NOTIFICATION_LISTENER",
                title = "Notification Access",
                whyNeeded = "Read, filter, dismiss, and summarize notifications (including email alerts).",
                state = if (isNotificationListenerEnabled()) PermissionState.GRANTED else PermissionState.DENIED,
                detail = if (isNotificationListenerEnabled()) "Enabled." else "Not enabled — grant in Notification Access Settings.",
                isSpecialAccess = true,
                restrictionNote = if (Build.VERSION.SDK_INT >= 35) {
                    "Android 15+ hides one-time codes (OTP) and sensitive notifications from listeners automatically."
                } else null,
            )
        )

        items.add(
            PermissionItem(
                id = "OVERLAY",
                title = "Display Over Other Apps",
                whyNeeded = "Show the floating emergency STOP button and live task status orb.",
                state = if (Settings.canDrawOverlays(context)) PermissionState.GRANTED else PermissionState.DENIED,
                detail = if (Settings.canDrawOverlays(context)) "Allowed." else "Denied — notification STOP remains active.",
                isSpecialAccess = true,
            )
        )

        items.add(
            PermissionItem(
                id = "BATTERY_OPTIMIZATION",
                title = "Unrestricted Battery Usage",
                whyNeeded = "Prevents Android/OEM (OPPO, Xiaomi, Samsung) from killing voice or task services.",
                state = if (isIgnoringBatteryOptimizations()) PermissionState.GRANTED else PermissionState.DENIED,
                detail = if (isIgnoringBatteryOptimizations()) "Battery optimizations ignored." else "Optimized — background services may be stopped.",
                isSpecialAccess = true,
            )
        )

        items.add(
            runtimeItem(
                id = "POST_NOTIFICATIONS",
                permission = Manifest.permission.POST_NOTIFICATIONS,
                minSdkRequired = 33,
                title = "Notifications",
                whyNeeded = "Persistent emergency STOP, camera/mic active indicator, and reminders.",
            )
        )

        items.add(
            runtimeItem(
                id = "RECORD_AUDIO",
                permission = Manifest.permission.RECORD_AUDIO,
                title = "Microphone",
                whyNeeded = "Offline speech recognition and wake word (Phase 5).",
            )
        )

        items.add(
            runtimeItem(
                id = "CAMERA",
                permission = Manifest.permission.CAMERA,
                title = "Camera",
                whyNeeded = "Document scan, OCR, visual Q&A, and sentry capture (Phase 7/8).",
            )
        )

        items.add(
            runtimeItem(
                id = "CALL_PHONE",
                permission = Manifest.permission.CALL_PHONE,
                title = "Phone Calls",
                whyNeeded = "Direct dialing (always R2 confirmed in Assisted mode).",
            )
        )

        items.add(
            runtimeItem(
                id = "READ_CONTACTS",
                permission = Manifest.permission.READ_CONTACTS,
                title = "Contacts",
                whyNeeded = "Resolve contact names locally for calls, SMS, and WhatsApp drafts.",
            )
        )

        items.add(
            runtimeItem(
                id = "READ_SMS",
                permission = Manifest.permission.READ_SMS,
                title = "Read SMS",
                whyNeeded = "Read SMS history locally (treated strictly as untrusted data).",
            )
        )

        items.add(
            PermissionItem(
                id = "WRITE_SETTINGS",
                title = "Modify System Settings",
                whyNeeded = "Adjust screen brightness directly (Phase 2).",
                state = if (Settings.System.canWrite(context)) PermissionState.GRANTED else PermissionState.DENIED,
                detail = if (Settings.System.canWrite(context)) "Allowed." else "Denied.",
                isSpecialAccess = true,
            )
        )

        items.add(
            PermissionItem(
                id = "PACKAGE_USAGE_STATS",
                title = "Usage Access",
                whyNeeded = "Read app usage stats and foreground app fallback.",
                state = if (hasUsageStatsAccess()) PermissionState.GRANTED else PermissionState.DENIED,
                detail = if (hasUsageStatsAccess()) "Allowed." else "Denied.",
                isSpecialAccess = true,
            )
        )

        items.add(
            PermissionItem(
                id = "MANAGE_EXTERNAL_STORAGE",
                title = "All Files Access",
                whyNeeded = "Local file management across Downloads/Documents (SAF picker works without it).",
                state = if (hasAllFilesAccess()) PermissionState.GRANTED else PermissionState.DENIED,
                detail = if (hasAllFilesAccess()) "Allowed." else "Denied — scoped pickers still available.",
                isSpecialAccess = true,
            )
        )

        items.add(
            PermissionItem(
                id = "SCHEDULE_EXACT_ALARM",
                title = "Exact Alarms & Reminders",
                whyNeeded = "Fire reminders at the exact minute requested.",
                state = if (canScheduleExactAlarms()) PermissionState.GRANTED else PermissionState.DENIED,
                detail = if (canScheduleExactAlarms()) "Allowed." else "Denied — WorkManager inexact fallback only.",
                isSpecialAccess = true,
            )
        )

        items.add(
            PermissionItem(
                id = "BIOMETRIC",
                title = "Biometric Authentication",
                whyNeeded = "Required for all R3 destructive/security actions at every autonomy level.",
                state = checkBiometricState(),
                detail = when (checkBiometricState()) {
                    PermissionState.GRANTED -> "Biometric / device credential available."
                    else -> "Enroll fingerprint/face or screen lock to authorize R3 actions."
                },
            )
        )

        items.add(
            PermissionItem(
                id = "QUERY_ALL_PACKAGES",
                title = "Query All Apps",
                whyNeeded = "List and launch installed apps by name or package.",
                state = PermissionState.GRANTED,
                detail = "Declared in manifest for personal APK.",
            )
        )

        items.add(
            PermissionItem(
                id = "ARP_TABLE",
                title = "Local Network ARP Table",
                whyNeeded = "Inspect local LAN neighbors (/proc/net/arp).",
                state = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    PermissionState.BLOCKED_BY_OS
                } else {
                    PermissionState.NEEDS_MANUAL_CHECK
                },
                detail = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    "Blocked by Android 10+ SELinux policy (/proc/net/arp unreadable)."
                } else {
                    "Readable on Android 9 and earlier only."
                },
            )
        )

        return items
    }

    fun grantedPermissionIds(): Set<String> =
        inspectAll()
            .filter { it.state == PermissionState.GRANTED || it.state == PermissionState.NOT_REQUIRED }
            .map { it.id }
            .toSet()

    fun buildSettingsIntent(permissionId: String): Intent {
        val pkgUri = Uri.parse("package:${context.packageName}")
        return when (permissionId) {
            "ACCESSIBILITY" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            "NOTIFICATION_LISTENER" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
            "OVERLAY" -> Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, pkgUri)
            "BATTERY_OPTIMIZATION" -> Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            "WRITE_SETTINGS" -> Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, pkgUri)
            "PACKAGE_USAGE_STATS" -> Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
            "MANAGE_EXTERNAL_STORAGE" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, pkgUri)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
            }
            "SCHEDULE_EXACT_ALARM" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkgUri)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
            }
            "POST_NOTIFICATIONS" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                }
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
            }
            else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    fun isIgnoringBatteryOptimizations(): Boolean {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    fun isAccessibilityServiceEnabled(): Boolean {
        val expected = "${context.packageName}/"
        val enabledServices = Settings.Secure.getString(
            context.contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        ) ?: return false
        val splitter = TextUtils.SimpleStringSplitter(':')
        splitter.setString(enabledServices)
        while (splitter.hasNext()) {
            if (splitter.next().startsWith(expected, ignoreCase = true)) {
                return true
            }
        }
        return false
    }

    fun isNotificationListenerEnabled(): Boolean {
        val flat = Settings.Secure.getString(
            context.contentResolver,
            "enabled_notification_listeners"
        ) ?: return false
        return flat.split(':').any { raw ->
            ComponentName.unflattenFromString(raw)?.packageName == context.packageName
        }
    }

    private fun hasUsageStatsAccess(): Boolean {
        val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager ?: return false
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
        return mode == AppOpsManager.MODE_ALLOWED
    }

    private fun hasAllFilesAccess(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED
        }
    }

    private fun canScheduleExactAlarms(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
        return am.canScheduleExactAlarms()
    }

    private fun checkBiometricState(): PermissionState {
        val mgr = BiometricManager.from(context)
        val res = mgr.canAuthenticate(
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.DEVICE_CREDENTIAL
        )
        return if (res == BiometricManager.BIOMETRIC_SUCCESS) {
            PermissionState.GRANTED
        } else {
            PermissionState.DENIED
        }
    }

    private fun runtimeItem(
        id: String,
        permission: String,
        title: String,
        whyNeeded: String,
        minSdkRequired: Int = Build.VERSION_CODES.BASE,
    ): PermissionItem {
        if (Build.VERSION.SDK_INT < minSdkRequired) {
            return PermissionItem(
                id = id,
                title = title,
                whyNeeded = whyNeeded,
                state = PermissionState.NOT_REQUIRED,
                detail = "Not required on API ${Build.VERSION.SDK_INT}.",
            )
        }
        val granted = ContextCompat.checkSelfPermission(context, permission) ==
            PackageManager.PERMISSION_GRANTED
        return PermissionItem(
            id = id,
            title = title,
            whyNeeded = whyNeeded,
            state = if (granted) PermissionState.GRANTED else PermissionState.DENIED,
            detail = if (granted) "Granted." else "Not granted.",
        )
    }

    private fun buildAccessibilityRestrictionNote(): String? {
        return when {
            Build.VERSION.SDK_INT >= 37 ->
                "Android 17+ Advanced Protection blocks non-isAccessibilityTool accessibility services. NEXUS 2 will NOT falsely claim that flag or bypass protection."
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU ->
                "On Android 13+, sideloaded APKs show 'Restricted setting'. Open App Info -> 3-dot menu -> Allow restricted settings."
            else -> null
        }
    }
}
