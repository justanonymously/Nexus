package com.nexus.assistant.v2.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nexus.assistant.v2.core.config.NexusSettingsState
import com.nexus.assistant.v2.core.model.ActionSource
import com.nexus.assistant.v2.core.model.RiskLevel
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.model.ToolDefinition
import com.nexus.assistant.v2.core.policy.ActionPipeline
import com.nexus.assistant.v2.diagnostics.PermissionInspector
import com.nexus.assistant.v2.ui.theme.NexusAmber
import com.nexus.assistant.v2.ui.theme.NexusBg
import com.nexus.assistant.v2.ui.theme.NexusDanger
import com.nexus.assistant.v2.ui.theme.NexusOutline
import com.nexus.assistant.v2.ui.theme.NexusTeal
import com.nexus.assistant.v2.ui.theme.NexusText
import com.nexus.assistant.v2.ui.theme.NexusTextMuted
import kotlinx.coroutines.launch

@Composable
fun ToolsScreen(
    tools: List<ToolDefinition>,
    settings: NexusSettingsState,
    actionPipeline: ActionPipeline,
    permissionInspector: PermissionInspector,
) {
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    val results = remember { mutableStateMapOf<String, String>() }

    val filtered = tools.filter {
        query.isBlank() ||
            it.name.contains(query, ignoreCase = true) ||
            it.description.contains(query, ignoreCase = true)
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Text("Tools (${tools.size})", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text("Every Test button runs through PolicyEngine -> Confirmation -> Executor -> Room Log.", color = NexusTextMuted, fontSize = 12.sp)
            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                label = { Text("Filter tools") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        items(filtered, key = { it.name }) { tool ->
            val riskColor = when (tool.riskLevel) {
                RiskLevel.R0 -> NexusTeal
                RiskLevel.R1 -> NexusText
                RiskLevel.R2 -> NexusAmber
                RiskLevel.R3 -> NexusDanger
            }
            StatusCard(title = "${tool.riskLevel} · PHASE ${tool.phaseImplemented} · ${if (tool.isBuilt) "BUILT" else "NOT IMPLEMENTED"}") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(tool.name, color = riskColor, fontSize = 13.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                val res = actionPipeline.evaluateAndExecute(
                                    call = ToolCall(
                                        callId = "test-${tool.name}-${System.currentTimeMillis()}",
                                        toolName = tool.name,
                                        arguments = sampleArgsForTool(tool.name),
                                        expectedChange = "Manual test from Tools screen",
                                        source = ActionSource.USER_DIRECT,
                                    ),
                                    autonomyLevel = settings.autonomyLevel,
                                    grantedPermissions = permissionInspector.grantedPermissionIds(),
                                )
                                results[tool.name] = "${res.outcome.name}: ${res.message}"
                            }
                        },
                        border = BorderStroke(1.dp, NexusOutline),
                    ) {
                        Text("Test", color = NexusTeal, fontSize = 12.sp)
                    }
                }
                Spacer(Modifier.height(4.dp))
                Text(tool.description, color = NexusText, fontSize = 12.sp)
                if (tool.requiredPermissions.isNotEmpty()) {
                    Text("Perms: ${tool.requiredPermissions.joinToString(", ")}", color = NexusTextMuted, fontSize = 11.sp)
                }
                results[tool.name]?.let { out ->
                    Spacer(Modifier.height(6.dp))
                    Text(out, color = NexusTeal, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                }
            }
        }
    }
}

private fun sampleArgsForTool(toolName: String): Map<String, String> = when (toolName) {
    "device.torch.set" -> mapOf("enabled" to "true")
    "device.volume.set" -> mapOf("stream" to "media", "percent" to "50")
    "device.brightness.set" -> mapOf("percent" to "60")
    "device.media.control" -> mapOf("command" to "play-pause")
    "device.vibrate" -> mapOf("durationMs" to "100")
    "device.clipboard.write" -> mapOf("text" to "NEXUS 2 test")
    "device.tts.speak" -> mapOf("text" to "NEXUS 2 voice test successful.")
    "device.settings.open" -> mapOf("page" to "wifi")
    "apps.launch" -> mapOf("packageName" to "com.android.settings")
    "apps.open_url" -> mapOf("url" to "https://example.com")
    "apps.search_web" -> mapOf("query" to "NEXUS Android")
    "apps.youtube.play" -> mapOf("query" to "lofi beats")
    "apps.maps.navigate" -> mapOf("destination" to "coffee near me")
    "apps.play_store" -> mapOf("query" to "calculator")
    "device.alarm.set" -> mapOf("hour" to "7", "minute" to "30", "label" to "NEXUS Test")
    "device.timer.set" -> mapOf("seconds" to "60", "label" to "NEXUS Test")
    "device.reminder.set" -> mapOf("title" to "NEXUS 2 test reminder", "minutesFromNow" to "2")
    "device.reminder.delete" -> mapOf("id" to "1")
    "comm.call.place" -> mapOf("target" to "12345")
    "comm.sms.draft" -> mapOf("target" to "12345", "content" to "Hello from NEXUS 2")
    "comm.email.draft" -> mapOf("target" to "test@example.com", "subject" to "NEXUS 2", "content" to "Draft test")
    "comm.contacts.search" -> mapOf("query" to "a")
    "comm.sms.read" -> mapOf("limit" to "5")
    "comm.whatsapp.send" -> mapOf("target" to "12345", "content" to "Hello from NEXUS 2")
    "notifications.list" -> mapOf("limit" to "5")
    "notifications.dismiss" -> mapOf("key" to "sample-key")
    "notifications.action" -> mapOf("key" to "sample-key", "actionIndex" to "0")
    "storage.file.read" -> mapOf("path" to "/sdcard/Download/test.txt")
    "storage.file.write" -> mapOf("path" to "/sdcard/Download/nexus2_test.txt", "content" to "ok")
    "storage.file.delete" -> mapOf("path" to "/sdcard/Download/nexus2_test.txt")
    "screen.tap" -> mapOf("elementId" to "e1")
    "screen.tap_text" -> mapOf("text" to "OK")
    "screen.tap_coords" -> mapOf("x" to "540", "y" to "960")
    "screen.long_press" -> mapOf("x" to "540", "y" to "960", "durationMs" to "600")
    "screen.type" -> mapOf("text" to "hello", "submit" to "false")
    "screen.scroll" -> mapOf("direction" to "down")
    "screen.swipe" -> mapOf("startX" to "540", "startY" to "1400", "endX" to "540", "endY" to "500")
    "screen.global_action" -> mapOf("action" to "recents")
    "camera.snapshot" -> mapOf("front" to "true")
    "sentry.set" -> mapOf("armed" to "false")
    "gestures.set" -> mapOf("enabled" to "false")
    else -> emptyMap()
}
