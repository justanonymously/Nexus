package com.nexus.assistant.v2.automation

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.nexus.assistant.v2.NexusApp
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import kotlinx.coroutines.flow.first
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json
import java.util.concurrent.TimeUnit

/**
 * WorkManager worker executing enabled routines strictly through ActionPipeline.
 * Zero bypass of PolicyEngine or Privacy Shield.
 */
class RoutineWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {
    private val json = Json { ignoreUnknownKeys = true }

    override suspend fun doWork(): Result {
        if (EmergencyStopBus.isStopped.value) return Result.success()
        val routineId = inputData.getLong(KEY_ROUTINE_ID, -1L)
        if (routineId <= 0L) return Result.success()

        val app = applicationContext as? NexusApp ?: return Result.failure()
        val routine = app.database.routineDao().getById(routineId) ?: return Result.success()
        if (!routine.enabled) return Result.success()

        val settings = app.preferences.settings.first()
        val perms = app.permissionInspector.grantedPermissionIds()
        var status = "executed"

        if (routine.skillId != null) {
            val skill = app.database.skillDao().getById(routine.skillId)
            if (skill != null) {
                val results = app.skillRunner.runSkill(skill, settings.autonomyLevel, perms)
                status = results.lastOrNull()?.outcome?.name ?: "EMPTY"
            }
        } else if (!routine.toolCallJson.isNullOrBlank()) {
            val call = runCatching { json.decodeFromString<ToolCall>(routine.toolCallJson) }.getOrNull()
            if (call != null) {
                val res = app.actionPipeline.evaluateAndExecute(call, settings.autonomyLevel, perms)
                status = res.outcome.name
            }
        }

        app.database.routineDao().update(
            routine.copy(lastStatus = status, lastRunEpochMs = System.currentTimeMillis())
        )
        return Result.success()
    }

    companion object {
        const val KEY_ROUTINE_ID = "routine_id"

        fun schedulePeriodic(context: Context, routineId: Long, intervalHours: Long, requiresCharging: Boolean = false) {
            val safeHours = intervalHours.coerceAtLeast(1L)
            val constraints = Constraints.Builder()
                .setRequiresCharging(requiresCharging)
                .setRequiredNetworkType(NetworkType.NOT_REQUIRED)
                .build()
            val req = PeriodicWorkRequestBuilder<RoutineWorker>(safeHours, TimeUnit.HOURS)
                .setConstraints(constraints)
                .setInputData(Data.Builder().putLong(KEY_ROUTINE_ID, routineId).build())
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "nexus_routine_$routineId",
                ExistingPeriodicWorkPolicy.UPDATE,
                req,
            )
        }

        fun cancel(context: Context, routineId: Long) {
            WorkManager.getInstance(context).cancelUniqueWork("nexus_routine_$routineId")
        }
    }
}
