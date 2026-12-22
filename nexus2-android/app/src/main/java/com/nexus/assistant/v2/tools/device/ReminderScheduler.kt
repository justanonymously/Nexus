package com.nexus.assistant.v2.tools.device

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.nexus.assistant.v2.data.db.NexusDatabase
import com.nexus.assistant.v2.data.db.ReminderEntity
import com.nexus.assistant.v2.services.NexusReminderReceiver
import kotlinx.coroutines.runBlocking
import java.util.concurrent.TimeUnit

class ReminderScheduler(private val context: Context) {

    fun schedule(reminder: ReminderEntity): Boolean {
        val delayMs = (reminder.triggerAtEpochMs - System.currentTimeMillis()).coerceAtLeast(1_000L)
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am?.canScheduleExactAlarms() == true

        if (am != null && canExact) {
            val intent = Intent(context, NexusReminderReceiver::class.java).apply {
                action = NexusReminderReceiver.ACTION_REMINDER_TRIGGER
                putExtra(NexusReminderReceiver.EXTRA_REMINDER_ID, reminder.id)
                putExtra(NexusReminderReceiver.EXTRA_TITLE, reminder.title)
                putExtra(NexusReminderReceiver.EXTRA_NOTE, reminder.note)
            }
            val pi = PendingIntent.getBroadcast(
                context,
                reminder.id.toInt(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val ok = runCatching {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, reminder.triggerAtEpochMs, pi)
            }.isSuccess
            if (ok) return true
        }

        // Honest fallback: WorkManager inexact one-time reminder.
        val data = Data.Builder()
            .putLong(NexusReminderReceiver.EXTRA_REMINDER_ID, reminder.id)
            .putString(NexusReminderReceiver.EXTRA_TITLE, reminder.title)
            .putString(NexusReminderReceiver.EXTRA_NOTE, reminder.note)
            .build()
        val req = OneTimeWorkRequestBuilder<ReminderFallbackWorker>()
            .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
            .setInputData(data)
            .build()
        WorkManager.getInstance(context)
            .enqueueUniqueWork("nexus_reminder_${reminder.id}", ExistingWorkPolicy.REPLACE, req)
        return false
    }

    fun cancel(reminderId: Long) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        if (am != null) {
            val intent = Intent(context, NexusReminderReceiver::class.java).apply {
                action = NexusReminderReceiver.ACTION_REMINDER_TRIGGER
            }
            val pi = PendingIntent.getBroadcast(
                context,
                reminderId.toInt(),
                intent,
                PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
            )
            if (pi != null) am.cancel(pi)
        }
        WorkManager.getInstance(context).cancelUniqueWork("nexus_reminder_$reminderId")
    }
}

class ReminderFallbackWorker(
    context: Context,
    params: WorkerParameters,
) : Worker(context, params) {
    override fun doWork(): Result {
        val id = inputData.getLong(NexusReminderReceiver.EXTRA_REMINDER_ID, -1L)
        val title = inputData.getString(NexusReminderReceiver.EXTRA_TITLE).orEmpty().ifBlank { "NEXUS 2 Reminder" }
        val note = inputData.getString(NexusReminderReceiver.EXTRA_NOTE).orEmpty()
        NexusReminderReceiver.showReminderNotification(applicationContext, id.toInt().coerceAtLeast(3000), title, note)
        if (id > 0L) {
            runBlocking {
                runCatching { NexusDatabase.getInstance(applicationContext).reminderDao().markCompleted(id) }
            }
        }
        return Result.success()
    }
}
