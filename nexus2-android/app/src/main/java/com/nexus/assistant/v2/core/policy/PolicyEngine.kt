package com.nexus.assistant.v2.core.policy

import com.nexus.assistant.v2.core.model.ActionSource
import com.nexus.assistant.v2.core.model.ApprovalChannel
import com.nexus.assistant.v2.core.model.AutonomyLevel
import com.nexus.assistant.v2.core.model.ConfirmationRequest
import com.nexus.assistant.v2.core.model.RiskLevel
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.model.ToolDefinition
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.core.security.PrivacyBlocklist
import com.nexus.assistant.v2.core.security.SelfWindowGuard
import java.util.UUID

/**
 * Result of [PolicyEngine.evaluate]. Only [Allow] contains an [ApprovedAction].
 */
sealed class PolicyDecision {
    data class Allow(val approvedAction: ApprovedAction) : PolicyDecision()
    data class RequireConfirmation(val request: ConfirmationRequest) : PolicyDecision()
    data class Refuse(val code: String, val reason: String) : PolicyDecision()
}

/**
 * An action structurally sealed inside this file by [PolicyEngine].
 * Because [ApprovedAction] is a `sealed interface` and its only implementation
 * [SealedApprovedAction] is `private` to this file, Kotlin's compiler guarantees
 * that NO other file in the module can construct, subclass, or forge an ApprovedAction.
 */
sealed interface ApprovedAction {
    val call: ToolCall
    val tool: ToolDefinition
    val decisionReason: String
    val approvedBy: ApprovalChannel
    val approvedAtEpochMs: Long
}

private data class SealedApprovedAction(
    override val call: ToolCall,
    override val tool: ToolDefinition,
    override val decisionReason: String,
    override val approvedBy: ApprovalChannel,
    override val approvedAtEpochMs: Long,
) : ApprovedAction

/**
 * Single authority that decides whether a [ToolCall] may run, must ask the user, or is refused.
 * Enforces Sections 7, 8, and 9 of the NEXUS 2 Master Spec.
 */
class PolicyEngine(
    private val isConfirmationOpenProvider: () -> Boolean = { false },
    private val isEmergencyStoppedProvider: () -> Boolean = { EmergencyStopBus.isStopped.value },
    private val isPackageBlockedProvider: (String?) -> Boolean = { PrivacyBlocklist.isBlockedPackage(it) },
    private val isOwnWindowProvider: (String?) -> Boolean = { SelfWindowGuard.isOwnWindow(it) },
) {
    fun evaluate(
        call: ToolCall,
        tool: ToolDefinition?,
        autonomyLevel: AutonomyLevel,
        grantedPermissions: Set<String>,
        activeForegroundPackage: String? = null,
        isSkillPreApproved: Boolean = false,
        skillApprovedTarget: String? = null,
        skillApprovedContent: String? = null,
        userApprovalChannel: ApprovalChannel? = null,
    ): PolicyDecision {
        // 1. Emergency stop halts everything instantly.
        if (isEmergencyStoppedProvider()) {
            return PolicyDecision.Refuse(
                code = "EMERGENCY_STOP_ACTIVE",
                reason = "Emergency stop is active. Reset emergency stop before running any action."
            )
        }

        // 2. Reject unknown tools.
        if (tool == null) {
            return PolicyDecision.Refuse(
                code = "UNKNOWN_TOOL",
                reason = "Tool '${call.toolName}' is not registered in ToolRegistry."
            )
        }

        // 3. Reject missing permissions.
        val missingPerms = tool.requiredPermissions.filter { it !in grantedPermissions }
        if (missingPerms.isNotEmpty()) {
            return PolicyDecision.Refuse(
                code = "MISSING_PERMISSION",
                reason = "Missing required permission(s): ${missingPerms.joinToString(", ")}"
            )
        }

        // 4. Never execute actions while a confirmation dialog is open (prevents gesture races / self-tap).
        if (isConfirmationOpenProvider()) {
            return PolicyDecision.Refuse(
                code = "CONFIRMATION_OPEN",
                reason = "All agent actions are paused while a confirmation dialog is visible."
            )
        }

        // 5. Hard block: NEXUS 2 own windows (agent can never approve itself).
        if (isOwnWindowProvider(call.targetPackage) || isOwnWindowProvider(activeForegroundPackage)) {
            return PolicyDecision.Refuse(
                code = "SELF_WINDOW_BLOCKED",
                reason = "Blocked: agent cannot perform actions on NEXUS 2's own window or confirmations."
            )
        }

        // 6. Hard block: banking, payment, UPI, password manager, authenticator apps.
        if (isPackageBlockedProvider(call.targetPackage) || isPackageBlockedProvider(activeForegroundPackage)) {
            return PolicyDecision.Refuse(
                code = "PRIVACY_BLOCKED_APP",
                reason = "Blocked by Privacy Shield: banking, payment, password manager, or authenticator app."
            )
        }

        // 7. Hard blocks: never allowed at ANY autonomy level (Section 8).
        if (tool.isSensitivePasswordOrOtp) {
            return PolicyDecision.Refuse(
                code = "PASSWORD_OR_OTP_FORBIDDEN",
                reason = "NEXUS 2 never enters passwords or one-time codes at any autonomy level."
            )
        }
        if (tool.isPaymentOrTransfer) {
            return PolicyDecision.Refuse(
                code = "PAYMENT_FORBIDDEN",
                reason = "NEXUS 2 never completes payments or bank transfers. Handing over to you."
            )
        }
        if (tool.isLockScreenBypass) {
            return PolicyDecision.Refuse(
                code = "SECURITY_BYPASS_FORBIDDEN",
                reason = "NEXUS 2 never bypasses the lock screen or Android protections."
            )
        }

        // 8. Check untrusted-data taint (screen, notification, SMS, email, web, file, OCR/image).
        val untrustedSources: Set<ActionSource> = call.untrustedSources()
        val taintedSensitiveAction = untrustedSources.isNotEmpty() &&
            (tool.riskLevel == RiskLevel.R2 || tool.riskLevel == RiskLevel.R3)

        // 9. Validate explicit user approval channel when supplied.
        if (userApprovalChannel != null) {
            if (userApprovalChannel == ApprovalChannel.VOICE_ONLY &&
                (tool.riskLevel == RiskLevel.R2 || tool.riskLevel == RiskLevel.R3)
            ) {
                return PolicyDecision.Refuse(
                    code = "VOICE_ONLY_REJECTED",
                    reason = "Voice-only confirmation is never accepted for R2 or R3 actions. Tap on screen."
                )
            }
            if (tool.riskLevel == RiskLevel.R3 && userApprovalChannel != ApprovalChannel.UI_TAP_AND_BIOMETRIC) {
                return PolicyDecision.RequireConfirmation(
                    buildConfirmation(
                        call = call,
                        tool = tool,
                        reason = "R3 action always requires explicit tap and biometric verification.",
                        untrustedSources = untrustedSources,
                        requiresBiometric = true,
                    )
                )
            }
            if (userApprovalChannel == ApprovalChannel.UI_TAP ||
                userApprovalChannel == ApprovalChannel.UI_TAP_AND_BIOMETRIC
            ) {
                return PolicyDecision.Allow(
                    mintApprovedAction(
                        call = call,
                        tool = tool,
                        reason = "Explicitly approved via $userApprovalChannel.",
                        channel = userApprovalChannel,
                    )
                )
            }
        }

        // 10. R0 (read-only) always allowed once hard blocks pass.
        if (tool.riskLevel == RiskLevel.R0) {
            return PolicyDecision.Allow(
                mintApprovedAction(
                    call = call,
                    tool = tool,
                    reason = "R0 read-only action permitted.",
                    channel = ApprovalChannel.POLICY_AUTO,
                )
            )
        }

        // 11. Untrusted-source taint rule: ANY R2/R3 influenced by untrusted data MUST confirm.
        if (taintedSensitiveAction) {
            return PolicyDecision.RequireConfirmation(
                buildConfirmation(
                    call = call,
                    tool = tool,
                    reason = "Target or content came from untrusted source(s): ${untrustedSources.joinToString { it.name }}. Explicit confirmation required.",
                    untrustedSources = untrustedSources,
                    requiresBiometric = tool.riskLevel == RiskLevel.R3,
                )
            )
        }

        // 12. Autonomy matrix.
        return when (autonomyLevel) {
            AutonomyLevel.CAREFUL -> PolicyDecision.RequireConfirmation(
                buildConfirmation(
                    call = call,
                    tool = tool,
                    reason = "Careful mode confirms every mutating (${tool.riskLevel}) action.",
                    untrustedSources = untrustedSources,
                    requiresBiometric = tool.riskLevel == RiskLevel.R3,
                )
            )

            AutonomyLevel.ASSISTED -> when (tool.riskLevel) {
                RiskLevel.R0, RiskLevel.R1 -> PolicyDecision.Allow(
                    mintApprovedAction(
                        call = call,
                        tool = tool,
                        reason = "Assisted mode permits reversible R1 actions automatically.",
                        channel = ApprovalChannel.POLICY_AUTO,
                    )
                )
                RiskLevel.R2, RiskLevel.R3 -> PolicyDecision.RequireConfirmation(
                    buildConfirmation(
                        call = call,
                        tool = tool,
                        reason = "Assisted mode requires confirmation for ${tool.riskLevel} actions.",
                        untrustedSources = untrustedSources,
                        requiresBiometric = tool.riskLevel == RiskLevel.R3,
                    )
                )
            }

            AutonomyLevel.AUTOMATIC -> when (tool.riskLevel) {
                RiskLevel.R0, RiskLevel.R1 -> PolicyDecision.Allow(
                    mintApprovedAction(
                        call = call,
                        tool = tool,
                        reason = "Automatic mode permits R0/R1 actions.",
                        channel = ApprovalChannel.POLICY_AUTO,
                    )
                )
                RiskLevel.R2 -> {
                    val targetArg = call.arguments["target"] ?: call.arguments["recipient"] ?: call.arguments["username"]
                    val contentArg = call.arguments["content"] ?: call.arguments["message"] ?: call.arguments["text"]
                    val exactMatch = isSkillPreApproved &&
                        !call.skillId.isNullOrBlank() &&
                        !skillApprovedTarget.isNullOrBlank() &&
                        targetArg == skillApprovedTarget &&
                        contentArg == (skillApprovedContent ?: "")
                    if (exactMatch) {
                        PolicyDecision.Allow(
                            mintApprovedAction(
                                call = call,
                                tool = tool,
                                reason = "Pre-approved skill matched exact target and content.",
                                channel = ApprovalChannel.PREAPPROVED_SKILL,
                            )
                        )
                    } else {
                        PolicyDecision.RequireConfirmation(
                            buildConfirmation(
                                call = call,
                                tool = tool,
                                reason = "Automatic mode only skips R2 confirmation inside a skill with exact pre-approved target and content.",
                                untrustedSources = untrustedSources,
                                requiresBiometric = false,
                            )
                        )
                    }
                }
                RiskLevel.R3 -> PolicyDecision.RequireConfirmation(
                    buildConfirmation(
                        call = call,
                        tool = tool,
                        reason = "R3 actions always require explicit confirmation and biometric verification.",
                        untrustedSources = untrustedSources,
                        requiresBiometric = true,
                    )
                )
            }
        }
    }

    private fun buildConfirmation(
        call: ToolCall,
        tool: ToolDefinition,
        reason: String,
        untrustedSources: Set<ActionSource>,
        requiresBiometric: Boolean,
    ): ConfirmationRequest = ConfirmationRequest(
        requestId = "conf-${UUID.randomUUID()}",
        toolName = tool.name,
        riskLevel = tool.riskLevel,
        realArguments = call.arguments.toMap(),
        targetPackage = call.targetPackage,
        expectedChange = call.expectedChange,
        reason = reason,
        untrustedSources = untrustedSources,
        requiresBiometric = requiresBiometric,
    )

    private fun mintApprovedAction(
        call: ToolCall,
        tool: ToolDefinition,
        reason: String,
        channel: ApprovalChannel,
    ): ApprovedAction = SealedApprovedAction(
        call = call,
        tool = tool,
        decisionReason = reason,
        approvedBy = channel,
        approvedAtEpochMs = System.currentTimeMillis(),
    )
}
