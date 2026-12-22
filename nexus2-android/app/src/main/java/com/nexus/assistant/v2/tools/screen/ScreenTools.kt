package com.nexus.assistant.v2.tools.screen

import android.content.Context
import android.content.Intent
import android.net.Uri
import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.ArgSchema
import com.nexus.assistant.v2.core.model.ArgType
import com.nexus.assistant.v2.core.model.RiskLevel
import com.nexus.assistant.v2.core.model.ToolDefinition
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.services.NexusAccessibilityService
import com.nexus.assistant.v2.tools.registry.ToolRegistry
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.net.URLEncoder

/**
 * Phase 3 — Governed Screen Control, Macro Recording & WhatsApp Draft/Send tools.
 */
class ScreenTools(private val context: Context) {
    private val json = Json { prettyPrint = false }

    fun registerAll(registry: ToolRegistry) {
        registry.register(
            ToolDefinition(
                name = "screen.observe",
                description = "Read compact UI element tree with element IDs (blocked on own & sensitive apps).",
                arguments = emptyList(),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R0,
                verificationMethod = "CompactScreenSnapshot with hash & element IDs",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) {
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            val snap = svc.observeCompactScreen()
            if (snap.sensitiveScreen) {
                ToolResult(ActionOutcome.REFUSED, "Screen blocked: ${snap.blockedReason}", errorCode = snap.blockedReason)
            } else {
                val preview = snap.elements.take(15).joinToString("\n") {
                    "${it.id}: [${it.className}] ${it.text.ifEmpty { it.contentDescription }} (${if (it.isEditable) "edit" else if (it.isClickable) "tap" else "txt"})"
                }
                ToolResult(
                    outcome = ActionOutcome.VERIFIED,
                    message = "Observed ${snap.packageName} (${snap.elements.size} elements, hash=${snap.screenHash}).",
                    evidence = preview,
                )
            }
        }

        registry.register(
            ToolDefinition(
                name = "screen.tap",
                description = "Tap an element on screen by ID from screen.observe.",
                arguments = listOf(ArgSchema("elementId", ArgType.STRING, required = true)),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "Re-observe screen diff after tap",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.tapElementById(call.arguments["elementId"].orEmpty())
        }

        registry.register(
            ToolDefinition(
                name = "screen.tap_text",
                description = "Tap a visible element matching text or content description.",
                arguments = listOf(ArgSchema("text", ArgType.STRING, required = true)),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "ACTION_CLICK / gesture dispatch",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.tapByText(call.arguments["text"].orEmpty())
        }

        registry.register(
            ToolDefinition(
                name = "screen.tap_coords",
                description = "Tap screen coordinates (x, y) in pixels.",
                arguments = listOf(
                    ArgSchema("x", ArgType.INT, required = true),
                    ArgSchema("y", ArgType.INT, required = true),
                ),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "Gesture dispatch",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            NexusAccessibilityService.tapCoords(
                x = (call.arguments["x"]?.toFloatOrNull() ?: 540f),
                y = (call.arguments["y"]?.toFloatOrNull() ?: 960f),
            )
        }

        registry.register(
            ToolDefinition(
                name = "screen.long_press",
                description = "Long-press screen coordinates (x, y) for durationMs.",
                arguments = listOf(
                    ArgSchema("x", ArgType.INT, required = true),
                    ArgSchema("y", ArgType.INT, required = true),
                    ArgSchema("durationMs", ArgType.LONG, required = false),
                ),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "Gesture dispatch",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            NexusAccessibilityService.tapCoords(
                x = (call.arguments["x"]?.toFloatOrNull() ?: 540f),
                y = (call.arguments["y"]?.toFloatOrNull() ?: 960f),
                durationMs = (call.arguments["durationMs"]?.toLongOrNull() ?: 650L).coerceIn(400L, 1500L),
            )
        }

        registry.register(
            ToolDefinition(
                name = "screen.type",
                description = "Type text into the focused/visible editable field (refuses password fields).",
                arguments = listOf(
                    ArgSchema("text", ArgType.STRING, required = true),
                    ArgSchema("submit", ArgType.BOOLEAN, required = false),
                ),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "Editable text readback",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.typeText(
                text = call.arguments["text"].orEmpty(),
                submit = call.arguments["submit"]?.toBooleanStrictOrNull() ?: false,
            )
        }

        registry.register(
            ToolDefinition(
                name = "screen.scroll",
                description = "Scroll the active window up, down, left, or right.",
                arguments = listOf(
                    ArgSchema("direction", ArgType.STRING, required = true, allowedValues = listOf("up", "down", "left", "right")),
                ),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "Swipe gesture dispatch",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.scroll(call.arguments["direction"] ?: "down")
        }

        registry.register(
            ToolDefinition(
                name = "screen.swipe",
                description = "Swipe from (startX, startY) to (endX, endY).",
                arguments = listOf(
                    ArgSchema("startX", ArgType.INT, required = true),
                    ArgSchema("startY", ArgType.INT, required = true),
                    ArgSchema("endX", ArgType.INT, required = true),
                    ArgSchema("endY", ArgType.INT, required = true),
                ),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "Gesture dispatch",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            NexusAccessibilityService.swipe(
                sx = call.arguments["startX"]?.toFloatOrNull() ?: 540f,
                sy = call.arguments["startY"]?.toFloatOrNull() ?: 1400f,
                ex = call.arguments["endX"]?.toFloatOrNull() ?: 540f,
                ey = call.arguments["endY"]?.toFloatOrNull() ?: 500f,
            )
        }

        registry.register(
            ToolDefinition(
                name = "screen.global_action",
                description = "Trigger system action (home, back, recents, notifications, quick-settings, screenshot, lock-screen).",
                arguments = listOf(
                    ArgSchema(
                        "action",
                        ArgType.STRING,
                        required = true,
                        allowedValues = listOf("home", "back", "recents", "notifications", "quick-settings", "power-dialog", "split-screen", "lock-screen", "screenshot"),
                    ),
                ),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "performGlobalAction boolean return",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.performGlobal(call.arguments["action"] ?: "home")
        }

        registry.register(
            ToolDefinition(
                name = "screen.screenshot",
                description = "Capture a screenshot of the active third-party app (API 30+, Privacy Shield enforced).",
                arguments = emptyList(),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R0,
                verificationMethod = "AccessibilityService.takeScreenshot callback",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) {
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.captureScreenshotBase64().first
        }

        registry.register(
            ToolDefinition(
                name = "comm.whatsapp.send",
                description = "Open WhatsApp draft to a phone/contact with message (explicitly confirmed before action).",
                arguments = listOf(
                    ArgSchema("target", ArgType.STRING, required = true),
                    ArgSchema("content", ArgType.STRING, required = true),
                ),
                requiredPermissions = emptyList(),
                riskLevel = RiskLevel.R2,
                verificationMethod = "WhatsApp deep-link intent dispatch (user verifies send)",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) { call ->
            val rawTarget = call.arguments["target"].orEmpty().filter { it.isDigit() }
            val text = URLEncoder.encode(call.arguments["content"].orEmpty(), "UTF-8")
            val url = if (rawTarget.length >= 7) {
                "https://api.whatsapp.com/send?phone=$rawTarget&text=$text"
            } else {
                "https://api.whatsapp.com/send?text=$text"
            }
            runCatching {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                ToolResult(ActionOutcome.DISPATCHED, "Opened WhatsApp message composer (tap Send in WhatsApp to finish).")
            }.getOrElse {
                ToolResult(ActionOutcome.FAILED, it.message ?: "WhatsApp not available.", errorCode = "INTENT_FAILED")
            }
        }

        registry.register(
            ToolDefinition(
                name = "macro.start",
                description = "Start recording user actions in Teach Mode (excludes NEXUS 2, blocked apps, and passwords).",
                arguments = emptyList(),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R1,
                verificationMethod = "AccessibilityService macro buffer",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) {
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            svc.startMacroRecording()
        }

        registry.register(
            ToolDefinition(
                name = "macro.stop",
                description = "Stop Teach Mode recording and return captured events JSON.",
                arguments = emptyList(),
                requiredPermissions = listOf("ACCESSIBILITY"),
                riskLevel = RiskLevel.R0,
                verificationMethod = "Recorded macro event list",
                phaseImplemented = 3,
                isBuilt = true,
            )
        ) {
            val svc = NexusAccessibilityService.instance
                ?: return@register ToolResult(ActionOutcome.FAILED, "AccessibilityService is off.", errorCode = "SERVICE_OFF")
            val events = svc.stopMacroRecording()
            ToolResult(
                outcome = ActionOutcome.VERIFIED,
                message = "Captured ${events.size} macro event(s).",
                evidence = json.encodeToString(events),
            )
        }
    }
}
