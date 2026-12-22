package com.nexus.assistant.v2.agent.planner

import com.nexus.assistant.v2.core.model.ActionSource
import com.nexus.assistant.v2.core.model.ArgType
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.model.ToolDefinition
import com.nexus.assistant.v2.tools.registry.ToolRegistry
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import java.util.UUID

sealed class ToolParseResult {
    data class Valid(val call: ToolCall) : ToolParseResult()
    data class Invalid(val errorCode: String, val message: String) : ToolParseResult()
}

/**
 * Strictly validates planner JSON tool calls against the registered [ToolDefinition] schema.
 * Rejects malformed JSON, unknown fields, missing required args, wrong types, and invalid enums.
 */
class ToolCallParser(private val registry: ToolRegistry) {
    private val json = Json {
        ignoreUnknownKeys = false
        isLenient = false
    }

    private val allowedTopLevelKeys = setOf(
        "callId",
        "toolName",
        "arguments",
        "expectedChange",
        "targetPackage",
        "skillId",
    )

    fun parse(
        rawJson: String,
        source: ActionSource = ActionSource.USER_DIRECT,
        taintedArgumentSources: Map<String, ActionSource> = emptyMap(),
    ): ToolParseResult {
        val trimmed = rawJson.trim()
        if (trimmed.isEmpty()) {
            return ToolParseResult.Invalid("EMPTY_JSON", "Tool call JSON is empty.")
        }

        val root: JsonObject = try {
            json.parseToJsonElement(trimmed).jsonObject
        } catch (e: Exception) {
            return ToolParseResult.Invalid("MALFORMED_JSON", "Invalid JSON object: ${e.message}")
        }

        val unknownTopKeys = root.keys - allowedTopLevelKeys
        if (unknownTopKeys.isNotEmpty()) {
            return ToolParseResult.Invalid(
                "UNKNOWN_FIELD",
                "Unexpected top-level field(s): ${unknownTopKeys.joinToString(", ")}"
            )
        }

        val toolName = (root["toolName"] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.contentOrNull
            ?.trim()
            .orEmpty()
        if (toolName.isEmpty()) {
            return ToolParseResult.Invalid("MISSING_TOOL_NAME", "Field 'toolName' must be a non-empty string.")
        }

        val definition: ToolDefinition = registry.getDefinition(toolName)
            ?: return ToolParseResult.Invalid("UNKNOWN_TOOL", "Tool '$toolName' is not registered.")

        val rawArgsElement = root["arguments"]
        val argsObj: JsonObject = when {
            rawArgsElement == null -> JsonObject(emptyMap())
            rawArgsElement is JsonObject -> rawArgsElement
            else -> return ToolParseResult.Invalid("INVALID_ARGUMENTS", "'arguments' must be a JSON object.")
        }

        val schemaByName = definition.arguments.associateBy { it.name }
        val unknownArgs = argsObj.keys - schemaByName.keys
        if (unknownArgs.isNotEmpty()) {
            return ToolParseResult.Invalid(
                "UNKNOWN_ARGUMENT",
                "Unexpected argument(s) for '$toolName': ${unknownArgs.joinToString(", ")}"
            )
        }

        val validatedArgs = linkedMapOf<String, String>()
        for (schema in definition.arguments) {
            val elem = argsObj[schema.name]
            if (elem == null) {
                if (schema.required) {
                    return ToolParseResult.Invalid(
                        "MISSING_ARGUMENT",
                        "Missing required argument '${schema.name}' for '$toolName'."
                    )
                }
                continue
            }
            val prim = elem as? JsonPrimitive
                ?: return ToolParseResult.Invalid(
                    "INVALID_TYPE",
                    "Argument '${schema.name}' must be a scalar ${schema.type}."
                )

            val okType = when (schema.type) {
                ArgType.STRING -> prim.isString
                ArgType.BOOLEAN -> !prim.isString && prim.booleanOrNull != null
                ArgType.INT -> !prim.isString && prim.intOrNull != null
                ArgType.LONG -> !prim.isString && prim.longOrNull != null
                ArgType.DOUBLE -> !prim.isString && prim.doubleOrNull != null
            }
            if (!okType) {
                return ToolParseResult.Invalid(
                    "INVALID_TYPE",
                    "Argument '${schema.name}' expected ${schema.type}, got '${prim.content}'."
                )
            }

            val valueStr = prim.content
            if (schema.allowedValues.isNotEmpty() && valueStr !in schema.allowedValues) {
                return ToolParseResult.Invalid(
                    "INVALID_ENUM",
                    "Argument '${schema.name}' value '$valueStr' not in allowed set ${schema.allowedValues}."
                )
            }
            validatedArgs[schema.name] = valueStr
        }

        val callId = (root["callId"] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.contentOrNull
            ?.takeIf { it.isNotBlank() }
            ?: "call-${UUID.randomUUID()}"

        val expectedChange = (root["expectedChange"] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.contentOrNull
            .orEmpty()

        val targetPackage = (root["targetPackage"] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.contentOrNull
            ?.takeIf { it.isNotBlank() }

        val skillId = (root["skillId"] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.contentOrNull
            ?.takeIf { it.isNotBlank() }

        return ToolParseResult.Valid(
            ToolCall(
                callId = callId,
                toolName = toolName,
                arguments = validatedArgs,
                expectedChange = expectedChange,
                source = source,
                taintedArgumentSources = taintedArgumentSources,
                targetPackage = targetPackage,
                skillId = skillId,
            )
        )
    }
}
