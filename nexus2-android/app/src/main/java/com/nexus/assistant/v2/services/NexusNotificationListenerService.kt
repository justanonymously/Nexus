package com.nexus.assistant.v2.services

import android.app.Notification
import android.app.PendingIntent
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.core.security.NotificationRedactor
import com.nexus.assistant.v2.core.security.PrivacyBlocklist
import com.nexus.assistant.v2.core.security.SelfWindowGuard
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import java.util.concurrent.CopyOnWriteArrayList

@Serializable
data class CapturedNotification(
    val key: String,
    val packageName: String,
    val category: String,
    val title: String,
    val text: String,
    val timestampEpochMs: Long,
    val isClearable: Boolean,
    val sensitiveRedacted: Boolean,
    val actions: List<String>,
)

/**
 * Privacy-aware NotificationListenerService for NEXUS 2.
 * - Redacts OTP, PIN, password, CVV, and bearer strings before storing.
 * - Respects PrivacyBlocklist (skips banking/UPI/authenticator notification bodies).
 * - Never acts on NEXUS 2's own notifications.
 * - All captured text is treated strictly as untrusted ActionSource.NOTIFICATION data.
 */
class NexusNotificationListenerService : NotificationListenerService() {

    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
        _isConnected.value = true
        runCatching {
            activeNotifications?.forEach { processNotification(it) }
        }
        publishSnapshot()
    }

    override fun onListenerDisconnected() {
        _isConnected.value = false
        if (instance === this) instance = null
        super.onListenerDisconnected()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        processNotification(sbn)
        publishSnapshot()
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (SelfWindowGuard.isOwnWindow(sbn.packageName)) return
        captured.removeIf { it.key == sbn.key }
        publishSnapshot()
    }

    private fun processNotification(sbn: StatusBarNotification) {
        val pkg = sbn.packageName.orEmpty()
        if (pkg.isBlank() || SelfWindowGuard.isOwnWindow(pkg)) return
        val extras = sbn.notification?.extras ?: return

        val rawTitle = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val rawText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()
            ?: extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim()
            ?: ""
        if (rawTitle.isBlank() && rawText.isBlank()) return

        val blocked = PrivacyBlocklist.isBlockedPackage(pkg)
        val safeTitle: String
        val safeText: String
        val redacted: Boolean
        if (blocked) {
            safeTitle = "[PROTECTED_APP]"
            safeText = "[REDACTED_BY_PRIVACY_SHIELD]"
            redacted = true
        } else {
            val t = NotificationRedactor.redact(rawTitle)
            val b = NotificationRedactor.redact(rawText)
            safeTitle = t.text.take(120)
            safeText = b.text.take(280)
            redacted = t.wasRedacted || b.wasRedacted
        }

        val category = classifyPackage(pkg)
        val actions = sbn.notification?.actions
            ?.mapNotNull { it.title?.toString()?.trim()?.takeIf { title -> title.isNotEmpty() } }
            ?.take(3)
            .orEmpty()

        val entry = CapturedNotification(
            key = sbn.key,
            packageName = pkg,
            category = category,
            title = safeTitle,
            text = safeText,
            timestampEpochMs = sbn.postTime,
            isClearable = sbn.isClearable,
            sensitiveRedacted = redacted,
            actions = actions,
        )

        captured.removeIf { it.key == sbn.key }
        captured.add(0, entry)
        while (captured.size > MAX_SAVED) {
            captured.removeAt(captured.size - 1)
        }
    }

    private fun classifyPackage(pkg: String): String {
        val lower = pkg.lowercase()
        return when {
            lower.contains("mail") || lower.contains("outlook") || lower == "com.google.android.gm" -> "email"
            lower.contains("messaging") || lower.contains("mms") -> "sms"
            lower.contains("whatsapp") || lower.contains("telegram") || lower.contains("slack") || lower.contains("discord") -> "messaging"
            lower == "android" || lower.startsWith("com.android.systemui") -> "system"
            else -> "other"
        }
    }

    companion object {
        private const val MAX_SAVED = 60

        @Volatile
        private var instance: NexusNotificationListenerService? = null

        private val _isConnected = MutableStateFlow(false)
        val isConnected: StateFlow<Boolean> = _isConnected.asStateFlow()

        private val captured = CopyOnWriteArrayList<CapturedNotification>()

        private val _notifications = MutableStateFlow<List<CapturedNotification>>(emptyList())
        val notifications: StateFlow<List<CapturedNotification>> = _notifications.asStateFlow()

        private fun publishSnapshot() {
            _notifications.value = captured.toList()
        }

        fun getRecent(packageFilter: String = "", limit: Int = 25): List<CapturedNotification> {
            val f = packageFilter.trim().lowercase()
            val safeLimit = limit.coerceIn(1, MAX_SAVED)
            val list = if (f.isEmpty()) {
                captured.toList()
            } else {
                captured.filter {
                    it.packageName.lowercase().contains(f) || it.category == f
                }
            }
            return list.take(safeLimit)
        }

        fun getSummary(): Map<String, Any> {
            val snapshot = captured.toList()
            return mapOf(
                "connected" to _isConnected.value,
                "total" to snapshot.size,
                "email" to snapshot.count { it.category == "email" },
                "sms" to snapshot.count { it.category == "sms" },
                "messaging" to snapshot.count { it.category == "messaging" },
                "redacted" to snapshot.count { it.sensitiveRedacted },
            )
        }

        fun dismissByKey(key: String): ToolResult {
            val svc = instance ?: return ToolResult(
                outcome = ActionOutcome.FAILED,
                message = "NotificationListenerService is not connected.",
                errorCode = "PERMISSION_DENIED",
            )
            if (key.isBlank()) {
                return ToolResult(
                    outcome = ActionOutcome.FAILED,
                    message = "Notification key is required.",
                    errorCode = "INVALID_PARAMS",
                )
            }
            return try {
                val before = svc.activeNotifications
                    ?: return ToolResult(ActionOutcome.FAILED, "Cannot read active notifications.", errorCode = "UNAVAILABLE")
                val target = before.firstOrNull { it.key == key }
                    ?: return ToolResult(ActionOutcome.FAILED, "Notification key is no longer active.", errorCode = "NOT_FOUND")
                if (PrivacyBlocklist.isBlockedPackage(target.packageName)) {
                    return ToolResult(ActionOutcome.REFUSED, "Blocked by Privacy Shield.", errorCode = "PRIVACY_BLOCKED_APP")
                }
                if (!target.isClearable) {
                    return ToolResult(ActionOutcome.FAILED, "Notification is ongoing or non-clearable.", errorCode = "NON_CLEARABLE")
                }
                svc.cancelNotification(key)
                val stillActive = svc.activeNotifications?.any { it.key == key } == true
                if (!stillActive) {
                    captured.removeIf { it.key == key }
                    publishSnapshot()
                    ToolResult(ActionOutcome.VERIFIED, "Notification dismissed and confirmed absent.")
                } else {
                    ToolResult(ActionOutcome.DISPATCHED, "Dismiss dispatched; notification pending removal.")
                }
            } catch (e: Exception) {
                ToolResult(ActionOutcome.FAILED, e.message ?: "Dismiss failed.", errorCode = "EXCEPTION")
            }
        }

        fun triggerAction(key: String, actionIndex: Int): ToolResult {
            val svc = instance ?: return ToolResult(
                outcome = ActionOutcome.FAILED,
                message = "NotificationListenerService is not connected.",
                errorCode = "PERMISSION_DENIED",
            )
            if (key.isBlank() || actionIndex < 0) {
                return ToolResult(ActionOutcome.FAILED, "Invalid notification key or action index.", errorCode = "INVALID_PARAMS")
            }
            return try {
                val target = svc.activeNotifications?.firstOrNull { it.key == key }
                    ?: return ToolResult(ActionOutcome.FAILED, "Notification not found.", errorCode = "NOT_FOUND")
                if (PrivacyBlocklist.isBlockedPackage(target.packageName)) {
                    return ToolResult(ActionOutcome.REFUSED, "Blocked by Privacy Shield.", errorCode = "PRIVACY_BLOCKED_APP")
                }
                val actions = target.notification?.actions
                    ?: return ToolResult(ActionOutcome.FAILED, "Notification has no actions.", errorCode = "NO_ACTIONS")
                if (actionIndex >= actions.size) {
                    return ToolResult(ActionOutcome.FAILED, "Action index out of range.", errorCode = "OUT_OF_RANGE")
                }
                val pending: PendingIntent = actions[actionIndex].actionIntent
                    ?: return ToolResult(ActionOutcome.FAILED, "Action PendingIntent is null.", errorCode = "NULL_INTENT")
                pending.send()
                ToolResult(ActionOutcome.DISPATCHED, "Triggered notification action '${actions[actionIndex].title}'.")
            } catch (e: Exception) {
                ToolResult(ActionOutcome.FAILED, e.message ?: "Action failed.", errorCode = "EXCEPTION")
            }
        }
    }
}
