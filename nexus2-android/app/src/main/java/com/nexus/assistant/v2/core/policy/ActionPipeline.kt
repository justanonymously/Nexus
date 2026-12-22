package com.nexus.assistant.v2.core.policy

import com.nexus.assistant.v2.agent.executor.Executor
import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.AutonomyLevel
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.core.security.ConfirmationCoordinator
import com.nexus.assistant.v2.data.db.ActionLogDao
import com.nexus.assistant.v2.data.db.ActionLogEntity
import com.nexus.assistant.v2.tools.registry.ToolRegistry
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/**
 * Single governed pipeline enforcing:
 *   ToolCall -> PolicyEngine -> (optional native Confirmation UI) -> Executor -> Room ActionLog
 */
class ActionPipeline(
    private val toolRegistry: ToolRegistry,
    private val policyEngine: PolicyEngine,
    private val executor: Executor,
    private val actionLogDao: ActionLogDao,
) {
    private val json = Json { encodeDefaults = false }

    suspend fun evaluateAndExecute(
        call: ToolCall,
        autonomyLevel: AutonomyLevel,
        grantedPermissions: Set<String>,
        activeForegroundPackage: String? = null,
    ): ToolResult {
        val definition = toolRegistry.getDefinition(call.toolName)
        val initialDecision = policyEngine.evaluate(
            call = call,
            tool = definition,
            autonomyLevel = autonomyLevel,
            grantedPermissions = grantedPermissions,
            activeForegroundPackage = activeForegroundPackage,
        )

        val finalApproved: ApprovedAction?
        when (initialDecision) {
            is PolicyDecision.Refuse -> {
                log(
                    call = call,
                    riskLevel = definition?.riskLevel?.name ?: "UNKNOWN",
                    decision = "REFUSED",
                    outcome = ActionOutcome.REFUSED,
                    channel = "NONE",
                    reason = initialDecision.reason,
                    errorCode = initialDecision.code,
                )
                return ToolResult(
                    outcome = ActionOutcome.REFUSED,
                    message = initialDecision.reason,
                    errorCode = initialDecision.code,
                )
            }

            is PolicyDecision.Allow -> {
                finalApproved = initialDecision.approvedAction
            }

            is PolicyDecision.RequireConfirmation -> {
                log(
                    call = call,
                    riskLevel = definition?.riskLevel?.name ?: "UNKNOWN",
                    decision = "CONFIRM_REQUIRED",
                    outcome = ActionOutcome.UNCONFIRMED,
                    channel = "PENDING_UI",
                    reason = initialDecision.request.reason,
                    errorCode = null,
                )
                val userDecision = ConfirmationCoordinator.requestConfirmation(initialDecision.request)
                if (!userDecision.approved) {
                    log(
                        call = call,
                        riskLevel = definition?.riskLevel?.name ?: "UNKNOWN",
                        decision = "REFUSED",
                        outcome = ActionOutcome.CANCELLED,
                        channel = userDecision.channel.name,
                        reason = userDecision.reason,
                        errorCode = "USER_DECLINED",
                    )
                    return ToolResult(
                        outcome = ActionOutcome.CANCELLED,
                        message = userDecision.reason,
                        errorCode = "USER_DECLINED",
                    )
                }

                // Re-evaluate strictly with the user's explicit channel so PolicyEngine still mints ApprovedAction.
                val approvedDecision = policyEngine.evaluate(
                    call = call,
                    tool = definition,
                    autonomyLevel = autonomyLevel,
                    grantedPermissions = grantedPermissions,
                    activeForegroundPackage = activeForegroundPackage,
                    userApprovalChannel = userDecision.channel,
                )
                finalApproved = when (approvedDecision) {
                    is PolicyDecision.Allow -> approvedDecision.approvedAction
                    is PolicyDecision.Refuse -> {
                        log(
                            call = call,
                            riskLevel = definition?.riskLevel?.name ?: "UNKNOWN",
                            decision = "REFUSED",
                            outcome = ActionOutcome.REFUSED,
                            channel = userDecision.channel.name,
                            reason = approvedDecision.reason,
                            errorCode = approvedDecision.code,
                        )
                        return ToolResult(
                            outcome = ActionOutcome.REFUSED,
                            message = approvedDecision.reason,
                            errorCode = approvedDecision.code,
                        )
                    }
                    is PolicyDecision.RequireConfirmation -> {
                        return ToolResult(
                            outcome = ActionOutcome.REFUSED,
                            message = approvedDecision.request.reason,
                            errorCode = "ADDITIONAL_AUTH_REQUIRED",
                        )
                    }
                }
            }
        }

        val result = executor.execute(finalApproved)
        log(
            call = call,
            riskLevel = finalApproved.tool.riskLevel.name,
            decision = "ALLOWED",
            outcome = result.outcome,
            channel = finalApproved.approvedBy.name,
            reason = "${finalApproved.decisionReason} -> ${result.message}",
            errorCode = result.errorCode,
        )
        return result
    }

    private suspend fun log(
        call: ToolCall,
        riskLevel: String,
        decision: String,
        outcome: ActionOutcome,
        channel: String,
        reason: String,
        errorCode: String?,
    ) {
        actionLogDao.insert(
            ActionLogEntity(
                callId = call.callId,
                toolName = call.toolName,
                riskLevel = riskLevel,
                decision = decision,
                outcome = outcome.name,
                approvalChannel = channel,
                argumentsJson = json.encodeToString(call.arguments),
                targetPackage = call.targetPackage,
                untrustedSources = call.untrustedSources().joinToString(",") { it.name },
                reason = reason,
                errorCode = errorCode,
                timestampEpochMs = System.currentTimeMillis(),
            )
        )
    }
}
