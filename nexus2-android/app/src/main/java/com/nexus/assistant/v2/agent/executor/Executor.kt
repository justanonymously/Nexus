package com.nexus.assistant.v2.agent.executor

import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.core.policy.ApprovedAction
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.tools.registry.ToolRegistry
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Sole component permitted to execute device/app actions.
 * Accepts ONLY an [ApprovedAction] sealed by [com.nexus.assistant.v2.core.policy.PolicyEngine].
 */
class Executor(
    private val registry: ToolRegistry,
) {
    suspend fun execute(action: ApprovedAction): ToolResult {
        if (EmergencyStopBus.isStopped.value) {
            return ToolResult(
                outcome = ActionOutcome.CANCELLED,
                message = "Cancelled: Emergency stop is active.",
                errorCode = "EMERGENCY_STOP_ACTIVE",
            )
        }

        val registered = registry.get(action.call.toolName)
            ?: return ToolResult(
                outcome = ActionOutcome.FAILED,
                message = "Tool '${action.call.toolName}' is missing from ToolRegistry.",
                errorCode = "UNKNOWN_TOOL",
            )

        val timeoutMs = registered.definition.timeoutMs.coerceIn(500L, 60_000L)
        return withTimeoutOrNull(timeoutMs) {
            try {
                registered.handler.execute(action.call)
            } catch (e: Exception) {
                ToolResult(
                    outcome = ActionOutcome.FAILED,
                    message = e.message ?: "Tool execution failed.",
                    errorCode = "HANDLER_EXCEPTION",
                )
            }
        } ?: ToolResult(
            outcome = ActionOutcome.FAILED,
            message = "Tool '${action.call.toolName}' timed out after ${timeoutMs}ms.",
            errorCode = "TIMEOUT",
        )
    }
}
