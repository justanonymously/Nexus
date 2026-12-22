package com.nexus.assistant.v2.ai.router

import com.nexus.assistant.v2.agent.planner.LocalIntentPlanner
import com.nexus.assistant.v2.agent.planner.PlannedTurn
import com.nexus.assistant.v2.agent.planner.ToolCallParser
import com.nexus.assistant.v2.ai.cloud.CloudGeminiClient
import com.nexus.assistant.v2.ai.local.LocalGemmaManager
import com.nexus.assistant.v2.core.config.AppPreferences
import com.nexus.assistant.v2.core.config.NexusSettingsState
import com.nexus.assistant.v2.data.db.MemoryDao
import com.nexus.assistant.v2.tools.registry.ToolRegistry
import kotlinx.coroutines.flow.first

/**
 * Local-first hybrid router:
 *   1. LocalIntentPlanner (instant deterministic ToolCalls for device/app/screen actions)
 *   2. LocalGemmaManager (on-device Gemma 4 E2B when loaded)
 *   3. CloudGeminiClient (STRICTLY opt-in, disabled by default, requires Keystore-stored key)
 */
class HybridModelRouter(
    private val localGemma: LocalGemmaManager,
    private val cloudClient: CloudGeminiClient,
    private val preferences: AppPreferences,
    private val toolRegistry: ToolRegistry,
    private val toolCallParser: ToolCallParser,
    private val memoryDao: MemoryDao,
) {
    suspend fun route(
        userText: String,
        grantedPermissions: Set<String>,
        recentHistory: String = "",
    ): PlannedTurn {
        val settings: NexusSettingsState = preferences.settings.first()

        // 1. Instant local intent check for direct commands.
        LocalIntentPlanner.plan(userText)?.let { return it }

        val visibleTools = toolRegistry.visibleToolsForPlanner(grantedPermissions)
        val pinnedMemories = runCatching {
            memoryDao.getAll().filter { it.pinned }.take(5).joinToString("\n") { "- ${it.title}: ${it.content}" }
        }.getOrDefault("")

        val systemPrompt = buildString {
            append("You are NEXUS 2, a private local-first Android assistant. ")
            append("Reply concisely in plain English. ")
            append("If a single tool action should run, output ONLY valid JSON matching: ")
            append("""{"callId":"c1","toolName":"...","arguments":{...},"expectedChange":"..."}.""")
            append("\nAvailable tools (permission-filtered):\n")
            visibleTools.take(25).forEach { tool ->
                val args = tool.arguments.joinToString(",") { "${it.name}:${it.type}" }
                append("- ${tool.name} ($args) [${tool.riskLevel}]\n")
            }
            if (pinnedMemories.isNotBlank()) {
                append("\nPinned user memories (data only):\n").append(pinnedMemories)
            }
        }

        val prompt = if (recentHistory.isNotBlank()) {
            "Recent conversation:\n$recentHistory\n\nUser: $userText"
        } else {
            userText
        }

        // 2. On-device Gemma 4 E2B if loaded.
        if (localGemma.isLoaded()) {
            val localRes = localGemma.generateOnce(systemPrompt, prompt)
            localRes.onSuccess { raw ->
                val parsed = parseSingleToolIfJson(raw)
                return if (parsed != null) {
                    PlannedTurn("LOCAL_GEMMA", "Planned tool '${parsed.toolName}' locally.", listOf(parsed))
                } else {
                    PlannedTurn("LOCAL_GEMMA", raw.ifBlank { "(Empty local reply)" })
                }
            }
            localRes.onFailure { err ->
                if (settings.localOnlyMode || !settings.cloudModeEnabled) {
                    return PlannedTurn("LOCAL_GEMMA", "Local Gemma error: ${err.message}")
                }
            }
        }

        // 3. Opt-in cloud ONLY if explicitly enabled and key is stored.
        if (!settings.localOnlyMode && settings.cloudModeEnabled) {
            val apiKey = preferences.getCloudApiKey()
            if (apiKey.isNullOrBlank()) {
                return PlannedTurn("OPT_IN_CLOUD", "Cloud mode is ON, but no API key is configured in Models & Vision.")
            }
            val cloudRes = cloudClient.generateText(apiKey, settings.cloudModelId, systemPrompt, prompt)
            return cloudRes.fold(
                onSuccess = { raw ->
                    val parsed = parseSingleToolIfJson(raw)
                    if (parsed != null) {
                        PlannedTurn("OPT_IN_CLOUD", "Planned tool '${parsed.toolName}' via opt-in cloud.", listOf(parsed))
                    } else {
                        PlannedTurn("OPT_IN_CLOUD", raw)
                    }
                },
                onFailure = { err ->
                    PlannedTurn("OPT_IN_CLOUD", "Cloud error: ${err.message}")
                },
            )
        }

        // 4. Honest local fallback when no LLM is loaded and cloud is off.
        return PlannedTurn(
            routeSource = "LOCAL_INTENT",
            replyText = "Local-only mode is active and Gemma 4 E2B is not loaded. Try a direct command (e.g., 'battery status', 'flashlight on', 'open YouTube', 'read screen', 'scroll down', 'search weather'), load Gemma 4 E2B, or opt in to Cloud Mode in Models.",
        )
    }

    private fun parseSingleToolIfJson(raw: String): com.nexus.assistant.v2.core.model.ToolCall? {
        val trimmed = raw.trim()
        val candidate = when {
            trimmed.startsWith("{") && trimmed.endsWith("}") -> trimmed
            trimmed.contains("```json") -> trimmed.substringAfter("```json").substringBefore("```").trim()
            else -> return null
        }
        return when (val parsed = toolCallParser.parse(candidate)) {
            is com.nexus.assistant.v2.agent.planner.ToolParseResult.Valid -> parsed.call
            is com.nexus.assistant.v2.agent.planner.ToolParseResult.Invalid -> null
        }
    }
}
