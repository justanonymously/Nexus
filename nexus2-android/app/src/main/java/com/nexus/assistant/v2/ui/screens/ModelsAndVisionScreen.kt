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
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nexus.assistant.v2.ai.local.LocalGemmaConfig
import com.nexus.assistant.v2.ai.local.LocalGemmaManager
import com.nexus.assistant.v2.core.config.AppPreferences
import com.nexus.assistant.v2.core.config.NexusSettingsState
import com.nexus.assistant.v2.ui.theme.NexusAmber
import com.nexus.assistant.v2.ui.theme.NexusBg
import com.nexus.assistant.v2.ui.theme.NexusDanger
import com.nexus.assistant.v2.ui.theme.NexusOutline
import com.nexus.assistant.v2.ui.theme.NexusTeal
import com.nexus.assistant.v2.ui.theme.NexusText
import com.nexus.assistant.v2.ui.theme.NexusTextMuted
import com.nexus.assistant.v2.vision.CameraAndVisionManager
import com.nexus.assistant.v2.vision.SentryAndGestureMonitor
import kotlinx.coroutines.launch

@Composable
fun ModelsAndVisionScreen(
    settings: NexusSettingsState,
    preferences: AppPreferences,
    localGemma: LocalGemmaManager,
    sentryMonitor: SentryAndGestureMonitor,
    cameraVision: CameraAndVisionManager,
    onPickModelFile: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val gemma by localGemma.state.collectAsState()
    val sentry by sentryMonitor.state.collectAsState()
    var apiKeyInput by remember { mutableStateOf("") }
    var visionStatus by remember { mutableStateOf("Ready") }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(NexusBg)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Text("Models & Vision", color = NexusTeal, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text("Local-first LiteRT-LM Gemma 4 E2B + opt-in encrypted cloud + camera/sentry.", color = NexusTextMuted, fontSize = 12.sp)
        }

        item {
            StatusCard(title = "ON-DEVICE GEMMA 4 E2B (LITERT-LM ${LocalGemmaConfig.RUNTIME_VERSION})") {
                KeyValueLine("State", gemma.runtimeState.uppercase())
                KeyValueLine("Installed", if (gemma.installed) "${gemma.installedSizeMb} MB" else "No")
                KeyValueLine("Checksum", gemma.checksumStatus)
                KeyValueLine("Backend", gemma.backend.uppercase() + if (gemma.gpuFallbackUsed) " (fallback)" else "")
                KeyValueLine("Free Storage / RAM", "${gemma.freeStorageMb} MB / ${gemma.availableRamMb} MB")
                Spacer(Modifier.height(4.dp))
                Text(gemma.statusMessage, color = NexusTextMuted, fontSize = 11.sp)
                if (gemma.runtimeState == "downloading" || gemma.runtimeState == "importing") {
                    Spacer(Modifier.height(6.dp))
                    LinearProgressIndicator(
                        progress = { (gemma.downloadPercent / 100f).coerceIn(0f, 1f) },
                        color = NexusTeal,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Spacer(Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Prefer GPU backend (falls back to CPU)", color = NexusText, fontSize = 12.sp)
                    Switch(
                        checked = settings.preferGpuForLocalGemma,
                        onCheckedChange = { scope.launch { preferences.setPreferGpu(it) } },
                    )
                }
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { localGemma.startOfficialDownload() },
                        colors = ButtonDefaults.buttonColors(containerColor = NexusTeal),
                        modifier = Modifier.weight(1f),
                    ) { Text("Download", color = NexusBg, fontWeight = FontWeight.Bold, fontSize = 12.sp) }
                    OutlinedButton(
                        onClick = onPickModelFile,
                        border = BorderStroke(1.dp, NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) { Text("Import File", color = NexusTeal, fontSize = 12.sp) }
                }
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = { if (gemma.loaded) localGemma.unload() else localGemma.load(settings.preferGpuForLocalGemma) },
                        border = BorderStroke(1.dp, NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) { Text(if (gemma.loaded) "Unload" else "Load Model", color = NexusText, fontSize = 12.sp) }
                    OutlinedButton(
                        onClick = {
                            if (gemma.runtimeState == "downloading" || gemma.runtimeState == "importing") localGemma.cancelDownloadOrImport()
                            else localGemma.deleteWeights()
                        },
                        border = BorderStroke(1.dp, NexusDanger.copy(alpha = 0.6f)),
                        modifier = Modifier.weight(1f),
                    ) { Text(if (gemma.runtimeState == "downloading" || gemma.runtimeState == "importing") "Cancel" else "Delete", color = NexusDanger, fontSize = 12.sp) }
                }
            }
        }

        item {
            StatusCard(title = "OPT-IN CLOUD AI (DEFAULT OFF)") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Enable opt-in Cloud Gemini fallback", color = NexusText, fontSize = 12.sp)
                    Switch(
                        checked = settings.cloudModeEnabled,
                        onCheckedChange = { scope.launch { preferences.setCloudModeEnabled(it) } },
                    )
                }
                KeyValueLine("API Key (Keystore AES-256)", if (settings.hasCloudApiKey) "Saved (encrypted)" else "Not set")
                OutlinedTextField(
                    value = apiKeyInput,
                    onValueChange = { apiKeyInput = it },
                    label = { Text("Gemini API key (stored locally encrypted)") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        onClick = {
                            val k = apiKeyInput
                            apiKeyInput = ""
                            scope.launch { preferences.setCloudApiKey(k) }
                        },
                        border = BorderStroke(1.dp, NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) { Text("Save Key", color = NexusTeal, fontSize = 12.sp) }
                    OutlinedButton(
                        onClick = { scope.launch { preferences.setCloudApiKey("") } },
                        border = BorderStroke(1.dp, NexusDanger.copy(alpha = 0.6f)),
                        modifier = Modifier.weight(1f),
                    ) { Text("Clear Key", color = NexusDanger, fontSize = 12.sp) }
                }
            }
        }

        item {
            StatusCard(title = "CAMERA, SENTRY WATCHDOG & AIR GESTURES") {
                KeyValueLine("Last Event", sentry.lastEvent)
                KeyValueLine("Sentry Alerts", "${sentry.breachCount}")
                KeyValueLine("Camera Test", visionStatus)
                Spacer(Modifier.height(6.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Sentry Motion Watchdog (accelerometer)", color = NexusText, fontSize = 12.sp)
                    Switch(checked = sentry.sentryArmed, onCheckedChange = { sentryMonitor.setSentryArmed(it) })
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Proximity Air Gestures", color = NexusText, fontSize = 12.sp)
                    Switch(checked = sentry.airGesturesArmed, onCheckedChange = { sentryMonitor.setAirGesturesArmed(it) })
                }
                Spacer(Modifier.height(6.dp))
                OutlinedButton(
                    onClick = {
                        scope.launch {
                            visionStatus = cameraVision.captureSnapshot(true).first.message
                        }
                    },
                    border = BorderStroke(1.dp, NexusOutline),
                    modifier = Modifier.fillMaxWidth(),
                ) { Text("Capture Front Camera Test Snapshot", color = NexusTeal, fontSize = 12.sp) }
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "NOT IMPLEMENTED: Offline ML Kit OCR/barcode scanning and low-power DSP hotword wake word ('Hey Nexus') are not bundled yet.",
                    color = NexusAmber,
                    fontSize = 11.sp,
                )
            }
        }
    }
}
