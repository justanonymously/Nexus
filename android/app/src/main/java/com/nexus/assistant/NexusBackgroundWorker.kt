package com.nexus.assistant

import android.content.Context
import android.os.BatteryManager
import android.os.Environment
import android.os.StatFs
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * NEXUS Phase 4.8 — Deferrable Background Worker powered by AndroidX WorkManager.
 *
 * Handles deferrable maintenance, checkpoint persistence, and scheduled task sync
 * cleanly within Android Doze / App Standby / battery limits.
 * Never promises continuous uninterrupted execution when the OS kills or pauses apps.
 */
class NexusBackgroundWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val taskId = inputData.getString(KEY_TASK_ID) ?: id.toString()
        val taskType = inputData.getString(KEY_TASK_TYPE) ?: "checkpoint_sync"
        val title = inputData.getString(KEY_TITLE) ?: "NEXUS Background Task"
        val checkpointNote = inputData.getString(KEY_CHECKPOINT_NOTE) ?: ""
        val now = System.currentTimeMillis()

        return try {
            val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val bm = applicationContext.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
            val batteryLevel = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
            val statFs = StatFs(Environment.getDataDirectory().path)
            val availMb = (statFs.availableBytes / (1024L * 1024L))

            val checkpointRecord = JSONObject().apply {
                put("taskId", taskId)
                put("workId", id.toString())
                put("taskType", taskType)
                put("title", title)
                put("note", checkpointNote)
                put("status", "SUCCEEDED")
                put("batteryLevel", batteryLevel)
                put("availableStorageMb", availMb)
                put("completedAt", now)
                put("attempt", runAttemptCount + 1)
            }

            prefs.edit().putString("task_$taskId", checkpointRecord.toString()).apply()

            taskEventListener?.invoke(
                "native_task_update",
                checkpointRecord.apply {
                    put("state", "SUCCEEDED")
                }
            )

            val outData = Data.Builder()
                .putString(KEY_TASK_ID, taskId)
                .putString("status", "SUCCEEDED")
                .putLong("completedAt", now)
                .build()

            Result.success(outData)
        } catch (e: Exception) {
            val failRecord = JSONObject().apply {
                put("taskId", taskId)
                put("workId", id.toString())
                put("taskType", taskType)
                put("title", title)
                put("status", "FAILED")
                put("error", e.message ?: "WorkManager execution failed")
                put("failedAt", now)
                put("attempt", runAttemptCount + 1)
            }
            applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString("task_$taskId", failRecord.toString())
                .apply()

            taskEventListener?.invoke("native_task_update", failRecord)
            if (runAttemptCount < 2) Result.retry() else Result.failure()
        }
    }

    companion object {
        const val PREFS_NAME = "nexus_workmanager_checkpoints_v1"
        const val KEY_TASK_ID = "nexus_task_id"
        const val KEY_TASK_TYPE = "nexus_task_type"
        const val KEY_TITLE = "nexus_title"
        const val KEY_CHECKPOINT_NOTE = "nexus_checkpoint_note"
        private const val TAG_NEXUS_WORK = "nexus_background_task"

        @Volatile
        var taskEventListener: ((String, JSONObject) -> Unit)? = null

        fun scheduleOneTime(
            context: Context,
            taskId: String,
            taskType: String,
            title: String,
            checkpointNote: String,
            delaySeconds: Long,
            requiresNetwork: Boolean,
            requiresBatteryNotLow: Boolean
        ): JSONObject {
            val cleanId = taskId.trim().ifEmpty { "task-${System.currentTimeMillis()}" }
            val safeDelay = delaySeconds.coerceIn(0L, 86_400L)

            val constraints = Constraints.Builder()
                .setRequiredNetworkType(if (requiresNetwork) NetworkType.CONNECTED else NetworkType.NOT_REQUIRED)
                .setRequiresBatteryNotLow(requiresBatteryNotLow)
                .build()

            val data = Data.Builder()
                .putString(KEY_TASK_ID, cleanId)
                .putString(KEY_TASK_TYPE, taskType.ifBlank { "checkpoint_sync" })
                .putString(KEY_TITLE, title.ifBlank { "NEXUS Scheduled Work" })
                .putString(KEY_CHECKPOINT_NOTE, checkpointNote.take(1000))
                .build()

            val request = OneTimeWorkRequestBuilder<NexusBackgroundWorker>()
                .setConstraints(constraints)
                .setInputData(data)
                .setInitialDelay(safeDelay, TimeUnit.SECONDS)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
                .addTag(TAG_NEXUS_WORK)
                .addTag("task:$cleanId")
                .build()

            val wm = WorkManager.getInstance(context.applicationContext)
            wm.enqueueUniqueWork(
                "nexus_work_$cleanId",
                ExistingWorkPolicy.REPLACE,
                request
            )

            val initialRecord = JSONObject().apply {
                put("taskId", cleanId)
                put("workId", request.id.toString())
                put("taskType", taskType.ifBlank { "checkpoint_sync" })
                put("title", title.ifBlank { "NEXUS Scheduled Work" })
                put("note", checkpointNote.take(1000))
                put("status", "ENQUEUED")
                put("delaySeconds", safeDelay)
                put("requiresNetwork", requiresNetwork)
                put("requiresBatteryNotLow", requiresBatteryNotLow)
                put("scheduledAt", System.currentTimeMillis())
            }

            context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString("task_$cleanId", initialRecord.toString())
                .apply()

            taskEventListener?.invoke("native_task_update", initialRecord)
            return initialRecord
        }

        fun cancelTask(context: Context, taskId: String): Boolean {
            if (taskId.isBlank()) return false
            val wm = WorkManager.getInstance(context.applicationContext)
            wm.cancelUniqueWork("nexus_work_$taskId")
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val existingRaw = prefs.getString("task_$taskId", null)
            val record = if (existingRaw != null) JSONObject(existingRaw) else JSONObject().put("taskId", taskId)
            record.put("status", "CANCELLED")
            record.put("cancelledAt", System.currentTimeMillis())
            prefs.edit().putString("task_$taskId", record.toString()).apply()
            taskEventListener?.invoke("native_task_update", record)
            return true
        }

        fun listTasksJson(context: Context): String {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val wm = WorkManager.getInstance(context.applicationContext)
            val arr = JSONArray()
            val liveStates = mutableMapOf<String, WorkInfo>()

            try {
                val infos = wm.getWorkInfosByTag(TAG_NEXUS_WORK).get(600, TimeUnit.MILLISECONDS)
                for (info in infos) {
                    val taskTag = info.tags.firstOrNull { it.startsWith("task:") }?.removePrefix("task:")
                    if (taskTag != null) {
                        liveStates[taskTag] = info
                    }
                }
            } catch (_: Exception) {
                // Return persisted checkpoint snapshot if WorkInfo future times out
            }

            for ((key, value) in prefs.all) {
                if (!key.startsWith("task_") || value !is String) continue
                try {
                    val obj = JSONObject(value)
                    val taskId = obj.optString("taskId")
                    val live = liveStates[taskId]
                    if (live != null) {
                        obj.put("workManagerState", live.state.name)
                        if (live.state == WorkInfo.State.RUNNING ||
                            live.state == WorkInfo.State.ENQUEUED ||
                            live.state == WorkInfo.State.BLOCKED
                        ) {
                            obj.put("status", live.state.name)
                        }
                    }
                    arr.put(obj)
                } catch (_: Exception) {
                    // Ignore corrupted entries
                }
            }
            return arr.toString()
        }
    }
}
