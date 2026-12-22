package com.nexus.assistant.v2.skills

import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.AutonomyLevel
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.core.policy.ActionPipeline
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.data.db.SkillDao
import com.nexus.assistant.v2.data.db.SkillEntity
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json

/**
 * Replays saved reusable skills strictly step-by-step through ActionPipeline.
 * PolicyEngine still checks every step (only exact-match pre-approved R2 skills skip
 * confirmation in AUTOMATIC mode; R3 always requires tap + biometric).
 */
class SkillRunner(
    private val actionPipeline: ActionPipeline,
    private val skillDao: SkillDao,
) {
    private val json = Json { ignoreUnknownKeys = true }

    suspend fun runSkill(
        skill: SkillEntity,
        autonomyLevel: AutonomyLevel,
        grantedPermissions: Set<String>,
    ): List<ToolResult> {
        val calls = runCatching { json.decodeFromString<List<ToolCall>>(skill.stepsJson) }
            .getOrElse {
                return listOf(ToolResult(ActionOutcome.FAILED, "Skill steps JSON invalid: ${it.message}", errorCode = "INVALID_SKILL"))
            }
        val results = mutableListOf<ToolResult>()
        for (rawCall in calls) {
            if (EmergencyStopBus.isStopped.value) {
                results.add(ToolResult(ActionOutcome.CANCELLED, "Stopped by Emergency Stop.", errorCode = "EMERGENCY_STOP_ACTIVE"))
                break
            }
            val call = rawCall.copy(
                skillId = skill.id.toString(),
                preApprovedTarget = if (skill.preApproved) skill.preApprovedTarget else null,
                preApprovedContent = if (skill.preApproved) skill.preApprovedContent else null,
            )
            val res = actionPipeline.evaluateAndExecute(
                call = call,
                autonomyLevel = autonomyLevel,
                grantedPermissions = grantedPermissions,
            )
            results.add(res)
            if (res.outcome == ActionOutcome.REFUSED || res.outcome == ActionOutcome.CANCELLED || res.outcome == ActionOutcome.FAILED) {
                break
            }
        }
        runCatching {
            skillDao.update(skill.copy(runCount = skill.runCount + 1, lastRunEpochMs = System.currentTimeMillis()))
        }
        return results
    }
}
