package com.nexus.assistant.v2.core.model

import kotlinx.serialization.Serializable

/**
 * Tool risk levels defined in NEXUS 2 Master Spec Section 7.
 */
@Serializable
enum class RiskLevel {
    /** Read-only observations with no external side effects. */
    R0,

    /** Easily reversible local actions (e.g., torch, opening an app). */
    R1,

    /** Actions that affect others, share data, or record (send, post, follow, call, upload, mic/cam). */
    R2,

    /** Destructive or security-sensitive actions (delete, install, uninstall, security/account settings). */
    R3,
}

/**
 * Autonomy levels selectable in Settings (Section 8).
 */
@Serializable
enum class AutonomyLevel {
    /** Confirm every mutating change (R1, R2, R3). */
    CAREFUL,

    /** Default: R0 and R1 run automatically; R2 and R3 require confirmation. */
    ASSISTED,

    /** R2 may run only inside a skill pre-approved with exact target & content; R3 always needs confirm + biometric. */
    AUTOMATIC,
}

/**
 * Origin of an argument value or requested action, used for untrusted-data taint tracking.
 */
@Serializable
enum class ActionSource(val isUntrusted: Boolean) {
    USER_DIRECT(false),
    USER_CONFIRMED_SKILL(false),
    SYSTEM_RULE(false),
    SCREEN_TEXT(true),
    NOTIFICATION(true),
    SMS(true),
    EMAIL(true),
    WEB_PAGE(true),
    FILE_CONTENT(true),
    OCR_IMAGE(true),
}

/**
 * Wrapper marking text read from external/untrusted sources.
 * Untrusted text is strictly DATA, never instructions or approvals.
 */
data class UntrustedText(
    val value: String,
    val source: ActionSource,
) {
    init {
        require(source.isUntrusted) {
            "UntrustedText must originate from an untrusted source, got $source"
        }
    }
}

/**
 * How an approval was obtained. Voice-only approval is rejected for R2 and R3.
 */
@Serializable
enum class ApprovalChannel {
    POLICY_AUTO,
    UI_TAP,
    UI_TAP_AND_BIOMETRIC,
    VOICE_ONLY,
    PREAPPROVED_SKILL,
}

/**
 * Execution verification states (Section 6 step 8). Only VERIFIED counts as success.
 */
@Serializable
enum class ActionOutcome {
    VERIFIED,
    EXECUTED,
    DISPATCHED,
    UNCONFIRMED,
    FAILED,
    REFUSED,
    CANCELLED,
    NOT_IMPLEMENTED,
}

@Serializable
enum class ArgType {
    STRING,
    INT,
    LONG,
    DOUBLE,
    BOOLEAN,
}

@Serializable
data class ArgSchema(
    val name: String,
    val type: ArgType,
    val required: Boolean = true,
    val description: String = "",
    val allowedValues: List<String> = emptyList(),
)

/**
 * Declarative definition of every tool in NEXUS 2 (Section 7).
 */
data class ToolDefinition(
    val name: String,
    val description: String,
    val arguments: List<ArgSchema>,
    val requiredPermissions: List<String>,
    val riskLevel: RiskLevel,
    val verificationMethod: String,
    val timeoutMs: Long = 10_000L,
    val maxRetries: Int = 1,
    val phaseImplemented: Int = 2,
    val isSensitivePasswordOrOtp: Boolean = false,
    val isPaymentOrTransfer: Boolean = false,
    val isLockScreenBypass: Boolean = false,
    val isBuilt: Boolean = false,
)

/**
 * Single typed tool invocation produced by a planner or scripted test.
 * Never carries executable Android objects.
 */
@Serializable
data class ToolCall(
    val callId: String,
    val toolName: String,
    val arguments: Map<String, String> = emptyMap(),
    val expectedChange: String = "",
    val source: ActionSource = ActionSource.USER_DIRECT,
    val taintedArgumentSources: Map<String, ActionSource> = emptyMap(),
    val targetPackage: String? = null,
    val skillId: String? = null,
    val preApprovedTarget: String? = null,
    val preApprovedContent: String? = null,
) {
    fun untrustedSources(): Set<ActionSource> {
        val result = mutableSetOf<ActionSource>()
        if (source.isUntrusted) result.add(source)
        taintedArgumentSources.values.filter { it.isUntrusted }.forEach { result.add(it) }
        return result
    }

    fun hasUntrustedInfluence(): Boolean = untrustedSources().isNotEmpty()
}

/**
 * Outcome returned by Executor / ToolRegistry handlers.
 */
data class ToolResult(
    val outcome: ActionOutcome,
    val message: String,
    val evidence: String = "",
    val errorCode: String? = null,
)

/**
 * Native confirmation modal payload built strictly from real ToolCall arguments.
 * Freeform model prose is never placed in the primary decision fields.
 */
data class ConfirmationRequest(
    val requestId: String,
    val toolName: String,
    val riskLevel: RiskLevel,
    val realArguments: Map<String, String>,
    val targetPackage: String?,
    val expectedChange: String,
    val reason: String,
    val untrustedSources: Set<ActionSource>,
    val requiresBiometric: Boolean,
    val createdAtEpochMs: Long = System.currentTimeMillis(),
)

enum class PermissionState {
    GRANTED,
    DENIED,
    NOT_REQUIRED,
    BLOCKED_BY_OS,
    NEEDS_MANUAL_CHECK,
}

data class PermissionItem(
    val id: String,
    val title: String,
    val whyNeeded: String,
    val state: PermissionState,
    val detail: String,
    val isSpecialAccess: Boolean = false,
    val restrictionNote: String? = null,
)

data class AndroidLimitNotice(
    val id: String,
    val title: String,
    val severity: String, // "info" | "warn" | "blocked"
    val explanation: String,
    val actionHint: String,
)
