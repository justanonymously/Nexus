package com.nexus.assistant

import android.app.Notification
import android.app.PendingIntent
import android.content.Intent
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

/**
 * NEXUS Phase 4.8 — Privacy-Aware NotificationListenerService.
 *
 * Captures authorized notification feeds when explicitly enabled by the user in Android Settings:
 *   - Email & SMS inbox feeds (legacy + inbox views)
 *   - General app-specific notifications & summaries within bounded limits (MAX_ALL_SAVED = 60)
 *   - Automatic sensitive-content filtering (redacts OTP / PIN / password / bearer strings in stored snapshots)
 *   - Explicit user-approved notification dismissal & action execution
 *   - Live event emission on notification posted / removed / listener state change
 */
class NexusNotificationListenerService : NotificationListenerService() {

    companion object {
        @Volatile
        var isConnected: Boolean = false
            private set

        @Volatile
        var notificationEventListener: ((String, JSONObject) -> Unit)? = null

        @Volatile
        private var activeInstance: NexusNotificationListenerService? = null

        private val capturedEmailNotifications = CopyOnWriteArrayList<Map<String, Any>>()
        private val capturedSmsNotifications = CopyOnWriteArrayList<Map<String, Any>>()
        private val capturedAllNotifications = CopyOnWriteArrayList<Map<String, Any>>()
        private const val MAX_SAVED = 40
        private const val MAX_ALL_SAVED = 60

        private val SENSITIVE_CODE_REGEX = Regex(
            "(?i)\\b(?:otp|verification\\s+code|passcode|pin|password|token|secret|cvv)\\b[^\\n]{0,36}|\\b\\d{6,8}\\b"
        )

        fun redactSensitiveText(input: String): Pair<String, Boolean> {
            if (input.isBlank()) return "" to false
            var redacted = false
            val cleaned = SENSITIVE_CODE_REGEX.replace(input) {
                redacted = true
                "[REDACTED_SENSITIVE]"
            }
            return cleaned to redacted
        }

        fun getRecentEmailsJson(): String = toJsonString(capturedEmailNotifications)
        fun getRecentSmsJson(): String = toJsonString(capturedSmsNotifications)

        fun getNotificationsJson(packageFilter: String = "", limit: Int = 30): String {
            val filter = packageFilter.trim().lowercase()
            val safeLimit = limit.coerceIn(1, MAX_ALL_SAVED)
            val filtered = if (filter.isEmpty()) {
                capturedAllNotifications.take(safeLimit)
            } else {
                capturedAllNotifications.filter {
                    val pkg = (it["package"] as? String).orEmpty().lowercase()
                    val cat = (it["category"] as? String).orEmpty().lowercase()
                    pkg.contains(filter) || cat == filter
                }.take(safeLimit)
            }
            return toJsonString(filtered)
        }

        fun getSummaryJson(): String {
            val byApp = linkedMapOf<String, MutableMap<String, Any>>()
            var redactedCount = 0
            for (item in capturedAllNotifications) {
                val pkg = (item["package"] as? String).orEmpty().ifEmpty { "unknown" }
                if (item["sensitiveRedacted"] == true) redactedCount++
                val bucket = byApp.getOrPut(pkg) {
                    mutableMapOf(
                        "packageName" to pkg,
                        "category" to ((item["category"] as? String) ?: "other"),
                        "count" to 0,
                        "latestTitle" to ((item["title"] as? String) ?: ""),
                        "latestTimestamp" to ((item["timestamp"] as? Long) ?: 0L)
                    )
                }
                bucket["count"] = ((bucket["count"] as? Int) ?: 0) + 1
            }

            val appsArr = JSONArray()
            for ((_, b) in byApp) {
                appsArr.put(JSONObject().apply {
                    put("packageName", b["packageName"])
                    put("category", b["category"])
                    put("count", b["count"])
                    put("latestTitle", b["latestTitle"])
                    put("latestTimestamp", b["latestTimestamp"])
                })
            }

            return JSONObject().apply {
                put("connected", isConnected)
                put("totalCaptured", capturedAllNotifications.size)
                put("emailCount", capturedEmailNotifications.size)
                put("smsCount", capturedSmsNotifications.size)
                put("redactedCount", redactedCount)
                put("byApp", appsArr)
            }.toString()
        }

        fun dismissNotificationByKeyDetailed(key: String): JSONObject {
            val svc = activeInstance ?: return JSONObject().apply {
                put("ok", false)
                put("dispatched", false)
                put("executed", false)
                put("verified", false)
                put("status", "failed")
                put("errorCode", "PERMISSION_DENIED")
                put("reason", "NotificationListenerService is not active.")
            }
            if (!isConnected || key.isBlank()) {
                return JSONObject().apply {
                    put("ok", false)
                    put("dispatched", false)
                    put("executed", false)
                    put("verified", false)
                    put("status", "failed")
                    put("errorCode", if (!isConnected) "PERMISSION_DENIED" else "INVALID_PARAMS")
                    put("reason", if (!isConnected) "NotificationListenerService is disconnected." else "Notification key is required.")
                }
            }
            return try {
                val beforeList = svc.activeNotifications
                if (beforeList != null) {
                    val target = beforeList.firstOrNull { it.key == key }
                    if (target == null) {
                        return JSONObject().apply {
                            put("ok", false)
                            put("dispatched", false)
                            put("executed", false)
                            put("verified", false)
                            put("status", "failed")
                            put("errorCode", "EXECUTION_FAILED")
                            put("reason", "Notification key is not currently active.")
                        }
                    }
                    if (!target.isClearable) {
                        return JSONObject().apply {
                            put("ok", false)
                            put("dispatched", false)
                            put("executed", false)
                            put("verified", false)
                            put("status", "failed")
                            put("errorCode", "EXECUTION_FAILED")
                            put("reason", "Notification is ongoing or non-clearable.")
                        }
                    }
                }

                svc.cancelNotification(key)

                val afterList = try {
                    svc.activeNotifications
                } catch (_: Exception) {
                    null
                }
                if (afterList == null) {
                    return JSONObject().apply {
                        put("ok", true)
                        put("dispatched", true)
                        put("executed", true)
                        put("verified", false)
                        put("status", "unconfirmed")
                        put("reason", "cancelNotification dispatched; activeNotifications readback unavailable.")
                    }
                }

                val stillPresent = afterList.any { it.key == key }
                if (!stillPresent) {
                    capturedAllNotifications.removeIf { it["key"] == key }
                    JSONObject().apply {
                        put("ok", true)
                        put("dispatched", true)
                        put("executed", true)
                        put("verified", true)
                        put("status", "verified")
                        put("reason", "Notification confirmed removed from activeNotifications.")
                        put("evidence", JSONObject().apply {
                            put("predicateKind", "notification_removed")
                            put("source", "notification-listener")
                            put("observedValue", false)
                            put("expectedValue", false)
                        })
                    }
                } else {
                    JSONObject().apply {
                        put("ok", true)
                        put("dispatched", true)
                        put("executed", true)
                        put("verified", false)
                        put("status", "dispatched")
                        put("reason", "cancelNotification dispatched; notification is still active pending asynchronous removal.")
                        put("evidence", JSONObject().apply {
                            put("predicateKind", "notification_removed")
                            put("source", "notification-listener")
                            put("observedValue", true)
                            put("expectedValue", false)
                        })
                    }
                }
            } catch (e: Exception) {
                JSONObject().apply {
                    put("ok", false)
                    put("dispatched", false)
                    put("executed", false)
                    put("verified", false)
                    put("status", "failed")
                    put("errorCode", "EXECUTION_FAILED")
                    put("reason", e.message ?: "cancelNotification threw an exception.")
                }
            }
        }

        fun dismissNotificationByKey(key: String): Boolean {
            return dismissNotificationByKeyDetailed(key).optBoolean("verified", false)
        }

        fun triggerActionByKey(key: String, actionIndex: Int): Boolean {
            val svc = activeInstance ?: return false
            if (!isConnected || key.isBlank() || actionIndex < 0) return false
            return try {
                val active = svc.activeNotifications ?: return false
                val target = active.firstOrNull { it.key == key } ?: return false
                val actions = target.notification?.actions ?: return false
                if (actionIndex >= actions.size) return false
                val pending: PendingIntent = actions[actionIndex].actionIntent ?: return false
                pending.send()
                true
            } catch (_: Exception) {
                false
            }
        }

        private fun toJsonString(list: List<Map<String, Any>>): String {
            val arr = JSONArray()
            for (item in list) {
                arr.put(JSONObject().apply {
                    put("key", item["key"] ?: "")
                    put("package", item["package"] ?: "")
                    put("category", item["category"] ?: "other")
                    put("title", item["title"] ?: "")
                    put("text", item["text"] ?: "")
                    put("subText", item["subText"] ?: "")
                    put("timestamp", item["timestamp"] ?: 0L)
                    put("id", item["id"] ?: "")
                    put("isClearable", item["isClearable"] ?: true)
                    put("sensitiveRedacted", item["sensitiveRedacted"] ?: false)
                    @Suppress("UNCHECKED_CAST")
                    val actionTitles = item["actions"] as? List<String> ?: emptyList()
                    put("actions", JSONArray(actionTitles))
                })
            }
            return arr.toString()
        }
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        activeInstance = this
        isConnected = true
        try {
            val active = activeNotifications
            if (active != null) {
                for (sbn in active) {
                    processNotification(sbn, emitEvent = false)
                }
            }
        } catch (_: Exception) {
            // Ignore active notification fetch failure
        }
        notificationEventListener?.invoke(
            "permission_changed",
            JSONObject()
                .put("permissionId", "notification_listener")
                .put("status", "GRANTED")
                .put("timestamp", System.currentTimeMillis())
        )
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        isConnected = false
        if (activeInstance === this) activeInstance = null
        notificationEventListener?.invoke(
            "permission_changed",
            JSONObject()
                .put("permissionId", "notification_listener")
                .put("status", "NOT_GRANTED")
                .put("timestamp", System.currentTimeMillis())
        )
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        super.onNotificationPosted(sbn)
        if (sbn == null) return
        processNotification(sbn, emitEvent = true)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        super.onNotificationRemoved(sbn)
        if (sbn == null) return
        val pkg = sbn.packageName.orEmpty()
        if (pkg == packageName) return
        capturedAllNotifications.removeIf { it["key"] == sbn.key }
        notificationEventListener?.invoke(
            "notification_removed",
            JSONObject()
                .put("key", sbn.key)
                .put("package", pkg)
                .put("timestamp", System.currentTimeMillis())
        )
    }

    private fun processNotification(sbn: StatusBarNotification, emitEvent: Boolean) {
        val pkg = sbn.packageName ?: ""
        if (pkg == packageName) return
        val extras = sbn.notification?.extras ?: return

        val rawTitle = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: ""
        val rawText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()
            ?: extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim()
            ?: ""
        val rawSubText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim() ?: ""
        val postTime = sbn.postTime

        if (rawTitle.isBlank() && rawText.isBlank()) return

        val (safeTitle, titleRedacted) = redactSensitiveText(rawTitle)
        val (safeText, textRedacted) = redactSensitiveText(rawText)
        val wasRedacted = titleRedacted || textRedacted

        val isEmail = pkg.contains("mail", ignoreCase = true) ||
            pkg.contains("outlook", ignoreCase = true) ||
            pkg == "com.google.android.gm" ||
            pkg == "com.microsoft.office.outlook" ||
            pkg == "com.yahoo.mobile.client.android.mail" ||
            pkg == "com.samsung.android.email.provider"

        val isSms = pkg.contains("messaging", ignoreCase = true) ||
            pkg.contains("mms", ignoreCase = true) ||
            pkg == "com.google.android.apps.messaging" ||
            pkg == "com.android.mms" ||
            pkg == "com.samsung.android.messaging"

        val isMessaging = isSms ||
            pkg.contains("whatsapp", ignoreCase = true) ||
            pkg.contains("telegram", ignoreCase = true) ||
            pkg.contains("slack", ignoreCase = true) ||
            pkg.contains("discord", ignoreCase = true)

        val category = when {
            isEmail -> "email"
            isSms -> "sms"
            isMessaging -> "messaging"
            pkg == "android" || pkg.startsWith("com.android.systemui") -> "system"
            else -> "other"
        }

        val actionTitles = sbn.notification?.actions
            ?.mapNotNull { it.title?.toString()?.trim()?.takeIf { t -> t.isNotEmpty() } }
            ?.take(3)
            ?: emptyList()

        val item = mapOf<String, Any>(
            "key" to sbn.key,
            "package" to pkg,
            "category" to category,
            "title" to safeTitle.take(120),
            "text" to safeText.take(280),
            "subText" to rawSubText.take(80),
            "timestamp" to postTime,
            "id" to sbn.id.toString(),
            "isClearable" to sbn.isClearable,
            "sensitiveRedacted" to wasRedacted,
            "actions" to actionTitles
        )

        capturedAllNotifications.removeIf { it["key"] == sbn.key || (it["package"] == pkg && it["title"] == safeTitle && it["text"] == safeText) }
        capturedAllNotifications.add(0, item)
        while (capturedAllNotifications.size > MAX_ALL_SAVED) {
            capturedAllNotifications.removeAt(capturedAllNotifications.size - 1)
        }

        if (isEmail) {
            capturedEmailNotifications.removeIf { it["title"] == safeTitle && it["text"] == safeText }
            capturedEmailNotifications.add(0, item)
            while (capturedEmailNotifications.size > MAX_SAVED) {
                capturedEmailNotifications.removeAt(capturedEmailNotifications.size - 1)
            }
        } else if (isSms) {
            capturedSmsNotifications.removeIf { it["title"] == safeTitle && it["text"] == safeText }
            capturedSmsNotifications.add(0, item)
            while (capturedSmsNotifications.size > MAX_SAVED) {
                capturedSmsNotifications.removeAt(capturedSmsNotifications.size - 1)
            }
        }

        if (emitEvent) {
            notificationEventListener?.invoke(
                "notification_posted",
                JSONObject().apply {
                    put("key", sbn.key)
                    put("package", pkg)
                    put("category", category)
                    put("title", safeTitle.take(80))
                    put("sensitiveRedacted", wasRedacted)
                    put("timestamp", postTime)
                }
            )
        }
    }
}
