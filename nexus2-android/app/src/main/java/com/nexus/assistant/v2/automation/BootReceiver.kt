package com.nexus.assistant.v2.automation

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.nexus.assistant.v2.data.db.NexusDatabase
import com.nexus.assistant.v2.tools.device.ReminderScheduler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Reschedules persisted pending reminders & enabled periodic routines after device reboot.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            runCatching {
                val db = NexusDatabase.getInstance(context)
                val scheduler = ReminderScheduler(context)
                val now = System.currentTimeMillis()
                db.reminderDao().getPending().filter { it.triggerAtEpochMs > now }.forEach {
                    scheduler.schedule(it)
                }
                db.routineDao().getEnabled().forEach { routine ->
                    if (routine.triggerType == "interval_hours" || routine.triggerType == "charging") {
                        val hours = routine.triggerValue.toLongOrNull() ?: 6L
                        RoutineWorker.schedulePeriodic(
                            context = context,
                            routineId = routine.id,
                            intervalHours = hours,
                            requiresCharging = routine.triggerType == "charging",
                        )
                    }
                }
            }
            pending.finish()
        }
    }
}
