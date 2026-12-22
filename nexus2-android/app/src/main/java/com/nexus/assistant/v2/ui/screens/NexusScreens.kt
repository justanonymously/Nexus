package com.nexus.assistant.v2.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nexus.assistant.v2.agent.loop.AgentLoopController
import com.nexus.assistant.v2.agent.loop.AgentRunState
import com.nexus.assistant.v2.core.config.NexusSettingsState
import com.nexus.assistant.v2.core.model.ActionSource
import com.nexus.assistant.v2.core.model.AndroidLimitNotice
import com.nexus.assistant.v2.core.model.AutonomyLevel
import com.nexus.assistant.v2.core.model.PermissionItem
import com.nexus.assistant.v2.core.model.PermissionState
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.policy.ActionPipeline
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.data.db.ActionLogEntity
import com.nexus.assistant.v2.data.db.ChatMessageEntity
import com.nexus.assistant.v2.data.db.TaskCheckpointEntity
import com.nexus.assistant.v2.diagnostics.PermissionInspector
import com.nexus.assistant.v2.services.NexusOverlayService
import com.nexus.assistant.v2.ui.theme.NexusAmber
import com.nexus.assistant.v2.ui.theme.NexusBg
import com.nexus.assistant.v2.ui.theme.NexusDanger
import com.nexus.assistant.v2.ui.theme.NexusOutline
import com.nexus.assistant.v2.ui.theme.NexusSurfaceHigh
import com.nexus.assistant.v2.ui.theme.NexusTeal
import com.nexus.assistant.v2.ui.theme.NexusText
import com.nexus.assistant.v2.ui.theme.NexusTextMuted
import com.nexus.assistant.v2.voice.VoiceEngine
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun HomeScreen(
    settings: NexusSettingsState,
    emergencyStopped: Boolean,
    lastStopReason: String?,
    localGemmaLoaded: Boolean,
    chatMessages: List<ChatMessageEntity>,
    voiceEngine: VoiceEngine,
    actionPipeline: ActionPipeline,
    permissionInspector: PermissionInspector,
    onSubmitGoal: (String) -> Unit,
    onOpenTools: () -> Unit,
    onOpenModels: () -> Unit,
    onOpenDiagnostics: () -> Unit,
    onOpenLiveTask: () -> Unit,
    onRequestMicPermission: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val voiceState by voiceEngine.state.collectAsState()
    var inputText by remember { mutableStateOf("") }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text(
                text = "NEXUS 2",
                color = NexusTeal,
                fontSize = 24.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 2.sp,
            )
            Text(
                text = "Local-First Autonomous Android Assistant",
                color = NexusTextMuted,
                fontSize = 12.sp,
            )
        }

        item {
            StatusCard(title = "COMMAND & VOICE") {
                OutlinedTextField(
                    value = inputText,
                    onValueChange = { inputText = it },
                    label = { Text("Ask or command (e.g., 'battery status', 'open YouTube')") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            val g = inputText.trim()
                            if (g.isNotEmpty()) {
                                inputText = ""
                                onSubmitGoal(g)
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = NexusTeal),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text("Run", color = NexusBg, fontWeight = FontWeight.Bold)
                    }
                    OutlinedButton(
                        onClick = {
                            if (voiceState.listening) {
                                voiceEngine.stopListening()
                            } else {
                                onRequestMicPermission()
                                voiceEngine.startListening(foregroundSession = false)
                            }
                        },
                        border = BorderStroke(1.dp, if (voiceState.listening) NexusAmber else NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            text = if (voiceState.listening) "Stop Mic" else "Speak",
                            color = if (voiceState.listening) NexusAmber else NexusTeal,
                        )
                    }
                }
                if (voiceState.lastTranscript.isNotBlank()) {
                    Spacer(Modifier.height(4.dp))
                    Text("Heard: \"${voiceState.lastTranscript}\"", color = NexusTextMuted, fontSize = 11.sp)
                }
                voiceState.lastError?.let { err ->
                    Text(err, color = NexusAmber, fontSize = 11.sp)
                }
            }
        }

        if (chatMessages.isNotEmpty()) {
            item {
                StatusCard(title = "RECENT CONVERSATION") {
                    chatMessages.takeLast(6).forEach { msg ->
                        val color = if (msg.role == "user") NexusTeal else NexusText
                        Text(
                            text = "${if (msg.role == "user") "You" else "NEXUS [${msg.routeSource}]"}: ${msg.text}",
                            color = color,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(vertical = 2.dp),
                        )
                    }
                }
            }
        }

        item {
            StatusCard(title = "SECURITY POSTURE") {
                KeyValueLine("Mode", if (settings.localOnlyMode) "Local only (default)" else "Cloud opt-in")
                KeyValueLine("Planner", when {
                    localGemmaLoaded -> "Gemma 4 E2B (on-device)"
                    settings.cloudModeEnabled && settings.hasCloudApiKey -> "Local Intent + Cloud Opt-in"
                    else -> "Local Intent Planner"
                })
                KeyValueLine("Autonomy", settings.autonomyLevel.name)
                KeyValueLine("Emergency Stop", if (emergencyStopped) "ACTIVE ($lastStopReason)" else "Armed & ready")
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            if (emergencyStopped) EmergencyStopBus.reset()
                            else EmergencyStopBus.triggerStop("in_app_button")
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (emergencyStopped) NexusTeal else NexusDanger
                        ),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            text = if (emergencyStopped) "Reset E-Stop" else "EMERGENCY STOP",
                            color = if (emergencyStopped) NexusBg else Color.White,
                            fontWeight = FontWeight.Bold,
                            fontSize = 12.sp,
                        )
                    }
                    OutlinedButton(
                        onClick = {
                            if (NexusOverlayService.isRunning) NexusOverlayService.stop(context)
                            else NexusOverlayService.start(context)
                        },
                        border = BorderStroke(1.dp, NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            text = if (NexusOverlayService.isRunning) "Stop Overlay" else "Start Overlay",
                            color = NexusText,
                            fontSize = 12.sp,
                        )
                    }
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onOpenTools, border = BorderStroke(1.dp, NexusOutline), modifier = Modifier.weight(1f)) {
                        Text("Tools", color = NexusTeal, fontSize = 12.sp)
                    }
                    OutlinedButton(onClick = onOpenModels, border = BorderStroke(1.dp, NexusOutline), modifier = Modifier.weight(1f)) {
                        Text("Models", color = NexusTeal, fontSize = 12.sp)
                    }
                    OutlinedButton(onClick = onOpenLiveTask, border = BorderStroke(1.dp, NexusOutline), modifier = Modifier.weight(1f)) {
                        Text("Task", color = NexusTeal, fontSize = 12.sp)
                    }
                    OutlinedButton(onClick = onOpenDiagnostics, border = BorderStroke(1.dp, NexusOutline), modifier = Modifier.weight(1f)) {
                        Text("Diag", color = NexusTeal, fontSize = 12.sp)
                    }
                }
            }
        }

        item {
            StatusCard(title = "POLICY ENGINE SANDBOX") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                actionPipeline.evaluateAndExecute(
                                    call = ToolCall(
                                        callId = "demo-notif-${System.currentTimeMillis()}",
                                        toolName = "comm.whatsapp.send",
                                        arguments = mapOf("target" to "Alex", "content" to "Sent from notification"),
                                        expectedChange = "Simulate tainted R2 send",
                                        source = ActionSource.NOTIFICATION,
                                    ),
                                    autonomyLevel = AutonomyLevel.AUTOMATIC,
                                    grantedPermissions = permissionInspector.grantedPermissionIds(),
                                )
                            }
                        },
                        border = BorderStroke(1.dp, NexusAmber.copy(alpha = 0.6f)),
                        modifier = Modifier.weight(1f),
                    ) { Text("Test Tainted R2", color = NexusAmber, fontSize = 11.sp) }
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                actionPipeline.evaluateAndExecute(
                                    call = ToolCall(
                                        callId = "demo-r3-${System.currentTimeMillis()}",
                                        toolName = "storage.file.delete",
                                        arguments = mapOf("path" to "/sdcard/Download/demo.txt"),
                                        expectedChange = "Simulate R3 biometric gate",
                                        source = ActionSource.USER_DIRECT,
                                    ),
                                    autonomyLevel = AutonomyLevel.AUTOMATIC,
                                    grantedPermissions = setOf("MANAGE_EXTERNAL_STORAGE"),
                                )
                            }
                        },
                        border = BorderStroke(1.dp, NexusDanger.copy(alpha = 0.6f)),
                        modifier = Modifier.weight(1f),
                    ) { Text("Test R3 Biometric", color = NexusDanger, fontSize = 11.sp) }
                }
                Spacer(Modifier.height(6.dp))
                OutlinedButton(
                    onClick = {
                        scope.launch {
                            actionPipeline.evaluateAndExecute(
                                call = ToolCall(
                                    callId = "demo-self-${System.currentTimeMillis()}",
                                    toolName = "screen.tap",
                                    arguments = mapOf("elementId" to "confirm_btn"),
                                    targetPackage = "com.nexus.assistant.v2",
                                    source = ActionSource.USER_DIRECT,
                                ),
                                autonomyLevel = settings.autonomyLevel,
                                grantedPermissions = permissionInspector.grantedPermissionIds() + "ACCESSIBILITY",
                            )
                        }
                    },
                    border = BorderStroke(1.dp, NexusOutline),
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Test Self-Window Block (should REFUSE)", color = NexusText, fontSize = 11.sp) }
            }
        }
    }
}

@Composable
fun LiveTaskScreen(
    agentLoop: AgentLoopController,
    checkpoints: List<TaskCheckpointEntity>,
    emergencyStopped: Boolean,
    lastStopReason: String?,
) {
    val task by agentLoop.status.collectAsState()

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text("Live Task", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        }
        item {
            StatusCard(title = "EXECUTION ENGINE") {
                KeyValueLine("State", if (emergencyStopped) "STOPPED ($lastStopReason)" else task.state.name)
                KeyValueLine("Goal", task.goal.ifBlank { "None" })
                KeyValueLine("Steps", "${task.stepIndex} / ${task.maxSteps}")
                Spacer(Modifier.height(4.dp))
                Text(task.currentDetail, color = NexusText, fontSize = 12.sp)
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(
                        onClick = {
                            if (task.state == AgentRunState.PAUSED || task.state == AgentRunState.TAKEOVER) agentLoop.resume()
                            else agentLoop.pause()
                        },
                        border = BorderStroke(1.dp, NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) { Text(if (task.state == AgentRunState.PAUSED || task.state == AgentRunState.TAKEOVER) "Resume" else "Pause", color = NexusTeal, fontSize = 12.sp) }
                    OutlinedButton(
                        onClick = { agentLoop.stepOnce() },
                        border = BorderStroke(1.dp, NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) { Text("Step", color = NexusText, fontSize = 12.sp) }
                    OutlinedButton(
                        onClick = { agentLoop.takeOver() },
                        border = BorderStroke(1.dp, NexusAmber.copy(alpha = 0.6f)),
                        modifier = Modifier.weight(1f),
                    ) { Text("Take Over", color = NexusAmber, fontSize = 12.sp) }
                }
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = { EmergencyStopBus.triggerStop("live_task_screen") },
                    colors = ButtonDefaults.buttonColors(containerColor = NexusDanger),
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("STOP ALL OPERATIONS", color = Color.White, fontWeight = FontWeight.Bold) }
            }
        }
        items(task.steps, key = { "st-${it.index}" }) { st ->
            StatusCard(title = "STEP ${st.index} · ${st.toolName}") {
                Text("${st.outcome.name}: ${st.message}", color = NexusText, fontSize = 12.sp)
                if (st.screenHashBefore.isNotBlank() || st.screenHashAfter.isNotBlank()) {
                    Text("Screen hash: ${st.screenHashBefore} -> ${st.screenHashAfter}", color = NexusTextMuted, fontSize = 10.sp, fontFamily = FontFamily.Monospace)
                }
            }
        }
        if (checkpoints.isNotEmpty()) {
            item { Text("Recent Checkpoints", color = NexusTextMuted, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
            items(checkpoints.take(10), key = { it.taskId }) { cp ->
                StatusCard(title = "${cp.state} · ${cp.stepIndex}/${cp.maxSteps}") {
                    Text(cp.goal, color = NexusText, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    Text(cp.lastOutcome, color = NexusTextMuted, fontSize = 11.sp)
                }
            }
        }
    }
}

@Composable
fun PermissionCenterScreen(
    permissions: List<PermissionItem>,
    onOpenSettings: (String) -> Unit,
    onRequestRuntime: (String) -> Unit,
    onRefresh: () -> Unit,
) {
    val runtimeIds = remember { setOf("POST_NOTIFICATIONS", "RECORD_AUDIO", "CAMERA", "CALL_PHONE", "READ_CONTACTS", "READ_SMS") }
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text("Permission Center", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text("Transparent status, rationale, and Android restrictions.", color = NexusTextMuted, fontSize = 12.sp)
                }
                OutlinedButton(onClick = onRefresh, border = BorderStroke(1.dp, NexusOutline)) {
                    Text("Refresh", color = NexusTeal, fontSize = 12.sp)
                }
            }
        }

        items(permissions, key = { it.id }) { item ->
            val stateColor = when (item.state) {
                PermissionState.GRANTED, PermissionState.NOT_REQUIRED -> NexusTeal
                PermissionState.BLOCKED_BY_OS -> NexusDanger
                PermissionState.DENIED -> NexusAmber
                PermissionState.NEEDS_MANUAL_CHECK -> NexusTextMuted
            }
            StatusCard(title = item.title.uppercase()) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(item.state.name, color = stateColor, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    if (item.state == PermissionState.DENIED && item.id in runtimeIds) {
                        Text(
                            text = "Grant Now",
                            color = NexusTeal,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.clickable { onRequestRuntime(item.id) }.padding(4.dp),
                        )
                    } else if (item.state != PermissionState.BLOCKED_BY_OS && item.state != PermissionState.NOT_REQUIRED) {
                        Text(
                            text = "Open Settings",
                            color = NexusTeal,
                            fontSize = 12.sp,
                            modifier = Modifier.clickable { onOpenSettings(item.id) }.padding(4.dp),
                        )
                    }
                }
                Spacer(Modifier.height(4.dp))
                Text(item.whyNeeded, color = NexusText, fontSize = 12.sp)
                Text(item.detail, color = NexusTextMuted, fontSize = 11.sp)
                if (!item.restrictionNote.isNullOrBlank()) {
                    Spacer(Modifier.height(4.dp))
                    Text(item.restrictionNote, color = NexusAmber, fontSize = 11.sp)
                }
            }
        }
    }
}

@Composable
fun HistoryScreen(logs: List<ActionLogEntity>, onClear: () -> Unit) {
    val fmt = SimpleDateFormat("HH:mm:ss", Locale.US)
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text("Action History", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text("Room audit log (${logs.size} records)", color = NexusTextMuted, fontSize = 12.sp)
                }
                OutlinedButton(onClick = onClear, border = BorderStroke(1.dp, NexusOutline)) {
                    Text("Clear", color = NexusTextMuted, fontSize = 12.sp)
                }
            }
        }
        if (logs.isEmpty()) {
            item {
                StatusCard(title = "EMPTY") {
                    Text("Run a command or tool test to record real audit entries.", color = NexusTextMuted, fontSize = 12.sp)
                }
            }
        } else {
            items(logs, key = { it.id }) { log ->
                val badgeColor = when (log.outcome) {
                    "VERIFIED" -> NexusTeal
                    "REFUSED", "FAILED", "CANCELLED" -> NexusDanger
                    "UNCONFIRMED" -> NexusAmber
                    else -> NexusTextMuted
                }
                StatusCard(title = "${log.riskLevel} · ${log.toolName}") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text("${log.decision} / ${log.outcome}", color = badgeColor, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                        Text(fmt.format(Date(log.timestampEpochMs)), color = NexusTextMuted, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(log.reason, color = NexusText, fontSize = 12.sp)
                    if (log.untrustedSources.isNotBlank()) {
                        Text("Tainted by: ${log.untrustedSources}", color = NexusAmber, fontSize = 11.sp)
                    }
                    if (log.argumentsJson.isNotBlank() && log.argumentsJson != "{}") {
                        Text(log.argumentsJson, color = NexusTextMuted, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
                    }
                }
            }
        }
    }
}

@Composable
fun SettingsScreen(
    settings: NexusSettingsState,
    onSelectAutonomy: (AutonomyLevel) -> Unit,
    onToggleSpeakReplies: (Boolean) -> Unit,
    onOpenTools: () -> Unit,
    onOpenMemory: () -> Unit,
    onOpenSkills: () -> Unit,
    onOpenModels: () -> Unit,
    onOpenDiagnostics: () -> Unit,
) {
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item { Text("Settings", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold) }

        item {
            StatusCard(title = "AUTONOMY LEVEL") {
                AutonomyLevel.entries.forEach { level ->
                    val selected = settings.autonomyLevel == level
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (selected) NexusTeal.copy(alpha = 0.14f) else NexusSurfaceHigh,
                        border = BorderStroke(1.dp, if (selected) NexusTeal else NexusOutline),
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 4.dp)
                            .clickable { onSelectAutonomy(level) },
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(
                                text = level.name + if (level == AutonomyLevel.ASSISTED) " (Default)" else "",
                                color = if (selected) NexusTeal else NexusText,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 14.sp,
                            )
                            Text(
                                text = when (level) {
                                    AutonomyLevel.CAREFUL -> "Confirm every mutating change (R1, R2, R3)."
                                    AutonomyLevel.ASSISTED -> "R0 & R1 automatic; R2 & R3 require confirmation."
                                    AutonomyLevel.AUTOMATIC -> "R2 automatic ONLY for pre-approved exact-match skills. R3 always needs tap + biometric."
                                },
                                color = NexusTextMuted,
                                fontSize = 12.sp,
                            )
                        }
                    }
                }
            }
        }

        item {
            StatusCard(title = "VOICE & LIMITS") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Speak assistant replies (offline TTS)", color = NexusText, fontSize = 12.sp)
                    Switch(checked = settings.speakReplies, onCheckedChange = onToggleSpeakReplies)
                }
                KeyValueLine("Max Steps per Task", "${settings.maxSteps}")
                KeyValueLine("Max Duration per Task", "${settings.maxDurationSeconds}s")
            }
        }

        item {
            StatusCard(title = "NEXUS 2 MODULES") {
                NavRowButton("Tools Catalog & Live Test Buttons", onOpenTools)
                NavRowButton("Local Memory", onOpenMemory)
                NavRowButton("Skills, Teach Mode, Routines & Reminders", onOpenSkills)
                NavRowButton("Models (Gemma 4 E2B / Cloud) & Vision / Sentry", onOpenModels)
                NavRowButton("Diagnostics & Android OS Limits", onOpenDiagnostics)
            }
        }
    }
}

@Composable
private fun NavRowButton(label: String, onClick: () -> Unit) {
    OutlinedButton(
        onClick = onClick,
        border = BorderStroke(1.dp, NexusOutline),
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp),
    ) {
        Text(label, color = NexusTeal, fontSize = 12.sp)
    }
}

@Composable
fun DiagnosticsScreen(notices: List<AndroidLimitNotice>, toolCount: Int, blockedAppCount: Int) {
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Text("Diagnostics", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text("Android limits & core safety inventory", color = NexusTextMuted, fontSize = 12.sp)
        }
        item {
            StatusCard(title = "CORE COUNTS") {
                KeyValueLine("Registered Tools", "$toolCount")
                KeyValueLine("Privacy-Blocked App Packages", "$blockedAppCount+ (plus keyword match)")
                KeyValueLine("Self-Window Automation Guard", "ACTIVE (com.nexus.assistant.v2)")
                KeyValueLine("Backup / Cloud Extraction", "DISABLED")
                KeyValueLine("Offline OCR / Barcode (ML Kit)", "NOT IMPLEMENTED")
                KeyValueLine("Low-Power DSP Wake Word", "NOT IMPLEMENTED")
            }
        }
        items(notices, key = { it.id }) { notice ->
            val color = when (notice.severity) {
                "blocked" -> NexusDanger
                "warn" -> NexusAmber
                else -> NexusTeal
            }
            StatusCard(title = notice.title.uppercase()) {
                Text(notice.severity.uppercase(), color = color, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(4.dp))
                Text(notice.explanation, color = NexusText, fontSize = 12.sp)
                Spacer(Modifier.height(4.dp))
                Text(notice.actionHint, color = NexusTextMuted, fontSize = 11.sp)
            }
        }
    }
}
