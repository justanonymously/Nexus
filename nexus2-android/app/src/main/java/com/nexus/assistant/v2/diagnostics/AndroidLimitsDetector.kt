package com.nexus.assistant.v2.diagnostics

import android.content.Context
import android.os.Build
import android.provider.Settings
import com.nexus.assistant.v2.core.model.AndroidLimitNotice

/**
 * Detects and transparently explains Android OS restrictions without attempting any bypass (Section 16).
 */
class AndroidLimitsDetector(
    private val context: Context,
    private val permissionInspector: PermissionInspector,
) {
    fun detect(): List<AndroidLimitNotice> {
        val notices = mutableListOf<AndroidLimitNotice>()

        // 1. Battery optimization killing background/voice services
        if (!permissionInspector.isIgnoringBatteryOptimizations()) {
            notices.add(
                AndroidLimitNotice(
                    id = "BATTERY_OPT",
                    title = "Battery optimization is active",
                    severity = "warn",
                    explanation = "Android and OEM skins (OPPO/ColorOS, Xiaomi, Samsung) can stop foreground voice, overlay, and scheduled task services when battery optimization is enabled.",
                    actionHint = "Permission Center -> Unrestricted Battery Usage.",
                )
            )
        }

        // 2. Sideloaded restricted settings (Android 13+)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val installer = runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
                } else {
                    @Suppress("DEPRECATION")
                    context.packageManager.getInstallerPackageName(context.packageName)
                }
            }.getOrNull()
            val isSideloaded = installer == null || installer != "com.android.vending"
            if (isSideloaded) {
                notices.add(
                    AndroidLimitNotice(
                        id = "RESTRICTED_SETTINGS",
                        title = "Sideloaded app restricted settings (Android 13+)",
                        severity = "info",
                        explanation = "If Accessibility or Notification Access is greyed out, Android requires manual approval for sideloaded APKs.",
                        actionHint = "Settings -> Apps -> NEXUS 2 -> 3-dot menu -> Allow restricted settings.",
                    )
                )
            }
        }

        // 3. Background activity start restrictions (Android 10+)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            notices.add(
                AndroidLimitNotice(
                    id = "BG_START_LIMITS",
                    title = "Background activity start limits (Android 10+)",
                    severity = "info",
                    explanation = "Android restricts launching UI screens from the background without an active notification tap, overlay permission, or approved foreground service.",
                    actionHint = "Keep overlay or notification controls enabled for reliable task handover.",
                )
            )
        }

        // 4. Android 15+ OTP redaction from notification listeners
        if (Build.VERSION.SDK_INT >= 35) {
            notices.add(
                AndroidLimitNotice(
                    id = "OTP_REDACTED",
                    title = "One-time codes hidden from listeners (Android 15+)",
                    severity = "info",
                    explanation = "Android 15+ automatically hides OTP and sensitive notifications from NotificationListenerService. NEXUS 2 never attempts to read or enter OTPs.",
                    actionHint = "Manual handover only for OTP/2FA verification.",
                )
            )
        }

        // 5. Android 17 Advanced Protection Mode (AAPM) blocking non-accessibility-tool services
        if (Build.VERSION.SDK_INT >= 37) {
            val aapmDetected = detectAdvancedProtectionHint()
            notices.add(
                AndroidLimitNotice(
                    id = "ANDROID_17_AAPM",
                    title = if (aapmDetected) {
                        "Android 17 Advanced Protection appears ACTIVE"
                    } else {
                        "Android 17 Advanced Protection check"
                    },
                    severity = if (aapmDetected) "blocked" else "warn",
                    explanation = "Android 17 Advanced Protection blocks AccessibilityService for apps that are not verified accessibility tools. NEXUS 2 does NOT declare isAccessibilityTool and will NOT try to bypass it.",
                    actionHint = "Verify in Settings -> Security & Privacy -> Advanced Protection. Screen automation requires it disabled.",
                )
            )
        }

        // 6. Local ARP table blocked on Android 10+
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            notices.add(
                AndroidLimitNotice(
                    id = "ARP_BLOCKED",
                    title = "Local network ARP table blocked (Android 10+)",
                    severity = "blocked",
                    explanation = "SELinux blocks reading /proc/net/arp on Android 10+. This parity item remains listed honestly as OS-blocked.",
                    actionHint = "No workaround without elevated privileges; standard connectivity info still works.",
                )
            )
        }

        return notices
    }

    private fun detectAdvancedProtectionHint(): Boolean {
        // Best-effort non-invasive check of known system setting keys (never throws on absent keys).
        val candidates = listOf("advanced_protection_enabled", "aapm_enabled")
        for (key in candidates) {
            val value = runCatching {
                Settings.Global.getInt(context.contentResolver, key, 0)
            }.getOrDefault(0)
            if (value == 1) return true
        }
        return false
    }
}
