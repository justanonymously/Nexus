package com.nexus.assistant.v2.services

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.nexus.assistant.v2.R
import com.nexus.assistant.v2.data.db.NexusDatabase
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Fires persisted local reminders scheduled via AlarmManager (or WorkManager fallback).
 */
class NexusReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_REMINDER_TRIGGER) return
        val reminderId = intent.getLongExtra(EXTRA_REMINDER_ID, -1L)
        val title = intent.getStringExtra(EXTRA_TITLE).orEmpty().ifBlank { "NEXUS 2 Reminder" }
        val note = intent.getStringExtra(EXTRA_NOTE).orEmpty()

        showReminderNotification(context, reminderId.toInt().coerceAtLeast(3000), title, note)

        if (reminderId > 0L) {
            val pendingResult = goAsync()
            CoroutineScope(Dispatchers.IO).launch {
                runCatching {
                    NexusDatabase.getInstance(context).reminderDao().markCompleted(reminderId)
                }
                pendingResult.finish()
            }
        }
    }

    companion object {
        const val ACTION_REMINDER_TRIGGER = "com.nexus.assistant.v2.ACTION_REMINDER_TRIGGER"
        const val EXTRA_REMINDER_ID = "reminder_id"
        const val EXTRA_TITLE = "title"
        const val EXTRA_NOTE = "note"
        const val CHANNEL_ID = "nexus2_reminders_channel"

        fun showReminderNotification(context: Context, id: Int, title: String, note: String) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    context.getString(R.string.reminders_channel_name),
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = context.getString(R.string.reminders_channel_desc)
                }
                nm.createNotificationChannel(ch)
            }
            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(note.ifBlank { "Scheduled by NEXUS 2" })
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .build()
            runCatching { nm.notify(id, notification) }
        }
    }
}
