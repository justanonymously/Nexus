package com.nexus.assistant.v2.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nexus.assistant.v2.automation.RoutineWorker
import com.nexus.assistant.v2.core.config.NexusSettingsState
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.data.db.MemoryDao
import com.nexus.assistant.v2.data.db.MemoryEntity
import com.nexus.assistant.v2.data.db.ReminderDao
import com.nexus.assistant.v2.data.db.ReminderEntity
import com.nexus.assistant.v2.data.db.RoutineDao
import com.nexus.assistant.v2.data.db.RoutineEntity
import com.nexus.assistant.v2.data.db.SkillDao
import com.nexus.assistant.v2.data.db.SkillEntity
import com.nexus.assistant.v2.diagnostics.PermissionInspector
import com.nexus.assistant.v2.services.NexusAccessibilityService
import com.nexus.assistant.v2.skills.SkillRunner
import com.nexus.assistant.v2.tools.device.ReminderScheduler
import com.nexus.assistant.v2.ui.theme.NexusAmber
import com.nexus.assistant.v2.ui.theme.NexusBg
import com.nexus.assistant.v2.ui.theme.NexusDanger
import com.nexus.assistant.v2.ui.theme.NexusOutline
import com.nexus.assistant.v2.ui.theme.NexusTeal
import com.nexus.assistant.v2.ui.theme.NexusText
import com.nexus.assistant.v2.ui.theme.NexusTextMuted
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Composable
fun MemoryScreen(
    memories: List<MemoryEntity>,
    memoryDao: MemoryDao,
) {
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf("") }
    var content by remember { mutableStateOf("") }
    var search by remember { mutableStateOf("") }

    val shown = memories.filter {
        search.isBlank() || it.title.contains(search, true) || it.content.contains(search, true)
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Text("Local Memory", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text("Stored locally in Room. Pinned memories inform the local planner as data only.", color = NexusTextMuted, fontSize = 12.sp)
        }
        item {
            StatusCard(title = "ADD MEMORY") {
                OutlinedTextField(value = title, onValueChange = { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(value = content, onValueChange = { content = it }, label = { Text("Fact or preference") }, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(8.dp))
                Button(
                    onClick = {
                        if (title.isNotBlank() && content.isNotBlank()) {
                            val t = title.trim()
                            val c = content.trim()
                            title = ""
                            content = ""
                            scope.launch { memoryDao.insert(MemoryEntity(title = t, content = c)) }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = NexusTeal),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Save Memory", color = NexusBg, fontWeight = FontWeight.Bold)
                }
            }
        }
        item {
            OutlinedTextField(value = search, onValueChange = { search = it }, label = { Text("Search memories") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        }
        items(shown, key = { it.id }) { mem ->
            StatusCard(title = (if (mem.pinned) "PINNED · " else "") + mem.category.uppercase()) {
                Text(mem.title, color = NexusTeal, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                Text(mem.content, color = NexusText, fontSize = 12.sp)
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { scope.launch { memoryDao.update(mem.copy(pinned = !mem.pinned, updatedAtEpochMs = System.currentTimeMillis())) } }, border = BorderStroke(1.dp, NexusOutline)) {
                        Text(if (mem.pinned) "Unpin" else "Pin", color = NexusText, fontSize = 12.sp)
                    }
                    OutlinedButton(onClick = { scope.launch { memoryDao.deleteById(mem.id) } }, border = BorderStroke(1.dp, NexusDanger.copy(alpha = 0.6f))) {
                        Text("Delete", color = NexusDanger, fontSize = 12.sp)
                    }
                }
            }
        }
    }
}

@Composable
fun SkillsRoutinesScreen(
    skills: List<SkillEntity>,
    routines: List<RoutineEntity>,
    reminders: List<ReminderEntity>,
    skillDao: SkillDao,
    routineDao: RoutineDao,
    reminderDao: ReminderDao,
    reminderScheduler: ReminderScheduler,
    skillRunner: SkillRunner,
    settings: NexusSettingsState,
    permissionInspector: PermissionInspector,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val json = remember { Json { encodeDefaults = false } }
    var skillName by remember { mutableStateOf("") }
    var macroStatus by remember { mutableStateOf("Idle") }
    var lastRunSummary by remember { mutableStateOf("") }
    var routineName by remember { mutableStateOf("") }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Text("Skills, Routines & Reminders", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            if (lastRunSummary.isNotBlank()) {
                Text(lastRunSummary, color = NexusTeal, fontSize = 12.sp)
            }
        }

        item {
            StatusCard(title = "TEACH MODE (MACRO RECORDER)") {
                KeyValueLine("Status", macroStatus)
                OutlinedTextField(value = skillName, onValueChange = { skillName = it }, label = { Text("Skill name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            val svc = NexusAccessibilityService.instance
                            macroStatus = if (svc == null) "Enable Accessibility first" else svc.startMacroRecording().message
                        },
                        border = BorderStroke(1.dp, NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) { Text("Record", color = NexusTeal, fontSize = 12.sp) }
                    OutlinedButton(
                        onClick = {
                            val svc = NexusAccessibilityService.instance
                            if (svc == null) {
                                macroStatus = "Accessibility off"
                            } else {
                                val events = svc.stopMacroRecording()
                                val calls = events.mapNotNull { ev ->
                                    when (ev.type) {
                                        "click" -> if (ev.label.isNotBlank()) ToolCall("m-${ev.timestampEpochMs}", "screen.tap_text", mapOf("text" to ev.label)) else null
                                        "type" -> ToolCall("m-${ev.timestampEpochMs}", "screen.type", mapOf("text" to ev.text))
                                        "scroll" -> ToolCall("m-${ev.timestampEpochMs}", "screen.scroll", mapOf("direction" to "down"))
                                        else -> null
                                    }
                                }
                                macroStatus = "Captured ${calls.size} step(s)"
                                if (calls.isNotEmpty()) {
                                    val name = skillName.trim().ifBlank { "Recorded Skill ${skills.size + 1}" }
                                    skillName = ""
                                    scope.launch {
                                        skillDao.insert(
                                            SkillEntity(
                                                name = name,
                                                description = "Recorded via Teach Mode (${calls.size} steps)",
                                                stepsJson = json.encodeToString(calls),
                                            )
                                        )
                                    }
                                }
                            }
                        },
                        border = BorderStroke(1.dp, NexusAmber.copy(alpha = 0.6f)),
                        modifier = Modifier.weight(1f),
                    ) { Text("Stop & Save", color = NexusAmber, fontSize = 12.sp) }
                }
            }
        }

        items(skills, key = { "skill-${it.id}" }) { skill ->
            StatusCard(title = "SKILL · RUNS=${skill.runCount}") {
                Text(skill.name, color = NexusTeal, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Text(skill.description, color = NexusTextMuted, fontSize = 12.sp)
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                val res = skillRunner.runSkill(skill, settings.autonomyLevel, permissionInspector.grantedPermissionIds())
                                lastRunSummary = "Skill '${skill.name}': " + res.joinToString { it.outcome.name }
                            }
                        },
                        border = BorderStroke(1.dp, NexusOutline),
                    ) { Text("Run", color = NexusTeal, fontSize = 12.sp) }
                    OutlinedButton(
                        onClick = { scope.launch { skillDao.deleteById(skill.id) } },
                        border = BorderStroke(1.dp, NexusDanger.copy(alpha = 0.6f)),
                    ) { Text("Delete", color = NexusDanger, fontSize = 12.sp) }
                }
            }
        }

        item {
            StatusCard(title = "ROUTINES (WORKMANAGER)") {
                OutlinedTextField(value = routineName, onValueChange = { routineName = it }, label = { Text("New battery-check routine name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(6.dp))
                Button(
                    onClick = {
                        val name = routineName.trim().ifBlank { "Battery Watch (${routines.size + 1})" }
                        routineName = ""
                        scope.launch {
                            val callJson = json.encodeToString(ToolCall("r-bat", "device.battery.read"))
                            val id = routineDao.insert(
                                RoutineEntity(
                                    name = name,
                                    triggerType = "interval_hours",
                                    triggerValue = "6",
                                    toolCallJson = callJson,
                                    enabled = true,
                                )
                            )
                            RoutineWorker.schedulePeriodic(context, id, 6L)
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = NexusTeal),
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Add 6h Routine", color = NexusBg, fontWeight = FontWeight.Bold) }
            }
        }

        items(routines, key = { "rt-${it.id}" }) { rt ->
            StatusCard(title = "ROUTINE · ${rt.triggerType.uppercase()} (${if (rt.enabled) "ON" else "OFF"})") {
                Text(rt.name, color = NexusText, fontWeight = FontWeight.SemiBold)
                Text("Last: ${rt.lastStatus}", color = NexusTextMuted, fontSize = 11.sp)
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = {
                        scope.launch {
                            val next = !rt.enabled
                            routineDao.update(rt.copy(enabled = next))
                            if (next) RoutineWorker.schedulePeriodic(context, rt.id, rt.triggerValue.toLongOrNull() ?: 6L)
                            else RoutineWorker.cancel(context, rt.id)
                        }
                    }, border = BorderStroke(1.dp, NexusOutline)) { Text(if (rt.enabled) "Disable" else "Enable", color = NexusText, fontSize = 12.sp) }
                    OutlinedButton(onClick = {
                        scope.launch {
                            RoutineWorker.cancel(context, rt.id)
                            routineDao.deleteById(rt.id)
                        }
                    }, border = BorderStroke(1.dp, NexusDanger.copy(alpha = 0.6f))) { Text("Delete", color = NexusDanger, fontSize = 12.sp) }
                }
            }
        }

        items(reminders, key = { "rem-${it.id}" }) { rem ->
            StatusCard(title = if (rem.completed) "REMINDER · DONE" else "REMINDER · PENDING") {
                Text(rem.title, color = NexusText, fontWeight = FontWeight.SemiBold)
                if (rem.note.isNotBlank()) Text(rem.note, color = NexusTextMuted, fontSize = 11.sp)
                OutlinedButton(
                    onClick = {
                        reminderScheduler.cancel(rem.id)
                        scope.launch { reminderDao.deleteById(rem.id) }
                    },
                    border = BorderStroke(1.dp, NexusDanger.copy(alpha = 0.6f)),
                ) { Text("Cancel & Delete", color = NexusDanger, fontSize = 12.sp) }
            }
        }
    }
}
