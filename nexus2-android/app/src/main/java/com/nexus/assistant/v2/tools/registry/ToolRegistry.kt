package com.nexus.assistant.v2.tools.registry

import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.ArgSchema
import com.nexus.assistant.v2.core.model.ArgType
import com.nexus.assistant.v2.core.model.RiskLevel
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.model.ToolDefinition
import com.nexus.assistant.v2.core.model.ToolResult

fun interface ToolHandler {
    suspend fun execute(call: ToolCall): ToolResult
}

data class RegisteredTool(
    val definition: ToolDefinition,
    val handler: ToolHandler,
)

/**
 * Single registry for all NEXUS 2 tools (Section 7).
 * The planner only sees tools whose required permissions are currently granted.
 */
class ToolRegistry {
    private val tools = linkedMapOf<String, RegisteredTool>()

    fun register(definition: ToolDefinition, handler: ToolHandler) {
        tools[definition.name] = RegisteredTool(definition, handler)
    }

    fun get(name: String): RegisteredTool? = tools[name]

    fun getDefinition(name: String): ToolDefinition? = tools[name]?.definition

    fun allDefinitions(): List<ToolDefinition> = tools.values.map { it.definition }

    /**
     * Returns only tools whose required permissions are granted.
     * Enforces Section 7: "The planner sees only tools whose permissions are granted."
     */
    fun visibleToolsForPlanner(grantedPermissions: Set<String>): List<ToolDefinition> {
        return tools.values
            .map { it.definition }
            .filter { def -> def.requiredPermissions.all { it in grantedPermissions } }
    }

    companion object {
        /**
         * Phase 1 catalog metadata. Every handler honestly returns NOT_IMPLEMENTED
         * until Phase 2 (direct device tools) and Phase 3 (screen control) wire real APIs.
         */
        fun createPhase1Catalog(): ToolRegistry {
            val registry = ToolRegistry()

            fun registerPlaceholder(def: ToolDefinition) {
                registry.register(def) { _ ->
                    ToolResult(
                        outcome = ActionOutcome.NOT_IMPLEMENTED,
                        message = "NOT IMPLEMENTED — scheduled for Phase ${def.phaseImplemented}.",
                        errorCode = "NOT_IMPLEMENTED"
                    )
                }
            }

            registerPlaceholder(
                ToolDefinition(
                    name = "device.battery.read",
                    description = "Read battery level, charging state, voltage, temperature, and current.",
                    arguments = emptyList(),
                    requiredPermissions = emptyList(),
                    riskLevel = RiskLevel.R0,
                    verificationMethod = "Direct BatteryManager return payload",
                    phaseImplemented = 2,
                )
            )
            registerPlaceholder(
                ToolDefinition(
                    name = "device.torch.set",
                    description = "Turn device flashlight on or off.",
                    arguments = listOf(ArgSchema("enabled", ArgType.BOOLEAN, required = true)),
                    requiredPermissions = emptyList(),
                    riskLevel = RiskLevel.R1,
                    verificationMethod = "CameraManager.TorchCallback state confirmation",
                    phaseImplemented = 2,
                )
            )
            registerPlaceholder(
                ToolDefinition(
                    name = "apps.launch",
                    description = "Launch an installed app by exact package name.",
                    arguments = listOf(ArgSchema("packageName", ArgType.STRING, required = true)),
                    requiredPermissions = listOf("QUERY_ALL_PACKAGES"),
                    riskLevel = RiskLevel.R1,
                    verificationMethod = "Verify foreground package matches target",
                    phaseImplemented = 2,
                )
            )
            registerPlaceholder(
                ToolDefinition(
                    name = "comm.whatsapp.send",
                    description = "Send a WhatsApp message to a contact after explicit preview and confirmation.",
                    arguments = listOf(
                        ArgSchema("target", ArgType.STRING, required = true),
                        ArgSchema("content", ArgType.STRING, required = true),
                    ),
                    requiredPermissions = listOf("ACCESSIBILITY", "READ_CONTACTS"),
                    riskLevel = RiskLevel.R2,
                    verificationMethod = "Verify sent message bubble appears in chat thread",
                    phaseImplemented = 3,
                )
            )
            registerPlaceholder(
                ToolDefinition(
                    name = "comm.call.place",
                    description = "Place a direct phone call.",
                    arguments = listOf(
                        ArgSchema("target", ArgType.STRING, required = true),
                    ),
                    requiredPermissions = listOf("CALL_PHONE"),
                    riskLevel = RiskLevel.R2,
                    verificationMethod = "Verify TelecomManager / call state active",
                    phaseImplemented = 2,
                )
            )
            registerPlaceholder(
                ToolDefinition(
                    name = "storage.file.delete",
                    description = "Delete a file from user storage.",
                    arguments = listOf(
                        ArgSchema("path", ArgType.STRING, required = true),
                    ),
                    requiredPermissions = listOf("MANAGE_EXTERNAL_STORAGE"),
                    riskLevel = RiskLevel.R3,
                    verificationMethod = "Verify File.exists() is false after delete",
                    phaseImplemented = 2,
                )
            )
            registerPlaceholder(
                ToolDefinition(
                    name = "screen.tap",
                    description = "Tap an element on screen by ID from AccessibilityTreeCompact.",
                    arguments = listOf(
                        ArgSchema("elementId", ArgType.STRING, required = true),
                    ),
                    requiredPermissions = listOf("ACCESSIBILITY"),
                    riskLevel = RiskLevel.R1,
                    verificationMethod = "Re-observe screen diff after tap",
                    phaseImplemented = 3,
                )
            )
            return registry
        }
    }
}
