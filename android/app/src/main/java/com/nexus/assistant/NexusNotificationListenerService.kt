package com.nexus.assistant

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Captures live email and SMS notifications from Gmail, Outlook, Yahoo, and Android Messaging apps
 * so NEXUS can triage and summarize inbox activity on demand.
 */
class NexusNotificationListenerService : NotificationListenerService() {

    companion object {
        @Volatile
        var isConnected: Boolean = false
            private set

        private val capturedEmailNotifications = CopyOnWriteArrayList<Map<String, Any>>()
        private val capturedSmsNotifications = CopyOnWriteArrayList<Map<String, Any>>()
        private const val MAX_SAVED = 40

        fun getRecentEmailsJson(): String = toJsonString(capturedEmailNotifications)
        fun getRecentSmsJson(): String = toJsonString(capturedSmsNotifications)

        private fun toJsonString(list: List<Map<String, Any>>): String {
            val arr = JSONArray()
            for (item in list) {
                arr.put(JSONObject().apply {
                    put("package", item["package"] ?: "")
                    put("title", item["title"] ?: "")
                    put("text", item["text"] ?: "")
                    put("subText", item["subText"] ?: "")
                    put("timestamp", item["timestamp"] ?: 0L)
                    put("id", item["id"] ?: "")
                })
            }
            return arr.toString()
        }
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        isConnected = true
        try {
            val active = activeNotifications
            if (active != null) {
                for (sbn in active) {
                    processNotification(sbn)
                }
            }
        } catch (_: Exception) {
            // Ignore active notification fetch failure
        }
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        isConnected = false
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        super.onNotificationPosted(sbn)
        if (sbn == null) return
        processNotification(sbn)
    }

    private fun processNotification(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: ""
        val extras = sbn.notification?.extras ?: return

        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: ""
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()
            ?: extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim()
            ?: ""
        val subText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim() ?: ""
        val postTime = sbn.postTime

        if (title.isBlank() && text.isBlank()) return

        val item = mapOf<String, Any>(
            "package" to pkg,
            "title" to title,
            "text" to text,
            "subText" to subText,
            "timestamp" to postTime,
            "id" to sbn.id.toString()
        )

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

        if (isEmail) {
            capturedEmailNotifications.removeIf { it["title"] == title && it["text"] == text }
            capturedEmailNotifications.add(0, item)
            while (capturedEmailNotifications.size > MAX_SAVED) {
                capturedEmailNotifications.removeAt(capturedEmailNotifications.size - 1)
            }
        } else if (isSms) {
            capturedSmsNotifications.removeIf { it["title"] == title && it["text"] == text }
            capturedSmsNotifications.add(0, item)
            while (capturedSmsNotifications.size > MAX_SAVED) {
                capturedSmsNotifications.removeAt(capturedSmsNotifications.size - 1)
            }
        }
    }
}
