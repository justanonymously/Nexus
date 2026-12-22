package com.nexus.assistant.v2.ui.confirmation

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.nexus.assistant.v2.core.model.ApprovalChannel
import com.nexus.assistant.v2.core.model.ConfirmationRequest
import com.nexus.assistant.v2.core.model.RiskLevel
import com.nexus.assistant.v2.core.security.ConfirmationCoordinator
import com.nexus.assistant.v2.core.security.ConfirmationDecision
import com.nexus.assistant.v2.ui.theme.NexusAmber
import com.nexus.assistant.v2.ui.theme.NexusDanger
import com.nexus.assistant.v2.ui.theme.NexusOutline
import com.nexus.assistant.v2.ui.theme.NexusSurface
import com.nexus.assistant.v2.ui.theme.NexusSurfaceHigh
import com.nexus.assistant.v2.ui.theme.NexusTeal
import com.nexus.assistant.v2.ui.theme.NexusText
import com.nexus.assistant.v2.ui.theme.NexusTextMuted

/**
 * Native Kotlin confirmation modal built STRICTLY from real ToolCall arguments.
 * Freeform model text is never used to represent the action target or content.
 * Accessibility gestures are paused while this dialog is active.
 */
@Composable
fun NexusConfirmationDialog(request: ConfirmationRequest) {
    val context = LocalContext.current
    var authError by remember(request.requestId) { mutableStateOf<String?>(null) }

    val riskColor = when (request.riskLevel) {
        RiskLevel.R3 -> NexusDanger
        RiskLevel.R2 -> NexusAmber
        else -> NexusTeal
    }

    Dialog(
        onDismissRequest = {
            ConfirmationCoordinator.resolve(
                ConfirmationDecision(false, ApprovalChannel.UI_TAP, "Dismissed by user.")
            )
        },
        properties = DialogProperties(dismissOnBackPress = true, dismissOnClickOutside = false),
    ) {
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = NexusSurface,
            border = BorderStroke(1.dp, riskColor.copy(alpha = 0.6f)),
        ) {
            Column(modifier = Modifier.padding(20.dp)) {
                Text(
                    text = "CONFIRM ${request.riskLevel} ACTION",
                    color = riskColor,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 1.2.sp,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = request.toolName,
                    color = NexusText,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.SemiBold,
                    fontFamily = FontFamily.Monospace,
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    text = request.reason,
                    color = NexusTextMuted,
                    fontSize = 13.sp,
                )

                if (request.untrustedSources.isNotEmpty()) {
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = "Untrusted data influence: ${request.untrustedSources.joinToString { it.name }}",
                        color = NexusAmber,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(NexusAmber.copy(alpha = 0.12f), RoundedCornerShape(8.dp))
                            .padding(8.dp),
                    )
                }

                Spacer(Modifier.height(12.dp))
                Text(
                    text = "EXACT TOOL ARGUMENTS",
                    color = NexusTextMuted,
                    fontSize = 11.sp,
                    letterSpacing = 0.8.sp,
                )
                Spacer(Modifier.height(4.dp))
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(NexusSurfaceHigh, RoundedCornerShape(10.dp))
                        .padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (request.targetPackage != null) {
                        ArgRow("targetPackage", request.targetPackage)
                    }
                    if (request.realArguments.isEmpty()) {
                        Text("(no arguments)", color = NexusTextMuted, fontSize = 12.sp)
                    } else {
                        request.realArguments.forEach { (k, v) -> ArgRow(k, v) }
                    }
                    if (request.expectedChange.isNotBlank()) {
                        ArgRow("expectedChange", request.expectedChange)
                    }
                }

                if (authError != null) {
                    Spacer(Modifier.height(8.dp))
                    Text(text = authError!!, color = NexusDanger, fontSize = 12.sp)
                }

                Spacer(Modifier.height(16.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        onClick = {
                            ConfirmationCoordinator.resolve(
                                ConfirmationDecision(false, ApprovalChannel.UI_TAP, "Denied by user.")
                            )
                        },
                        border = BorderStroke(1.dp, NexusOutline),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text("Deny", color = NexusText)
                    }

                    Button(
                        onClick = {
                            if (request.requiresBiometric) {
                                val activity = context as? FragmentActivity
                                if (activity == null) {
                                    authError = "Biometric prompt unavailable in current host."
                                    return@Button
                                }
                                launchBiometricConfirmation(
                                    activity = activity,
                                    toolName = request.toolName,
                                    onSuccess = {
                                        ConfirmationCoordinator.resolve(
                                            ConfirmationDecision(
                                                approved = true,
                                                channel = ApprovalChannel.UI_TAP_AND_BIOMETRIC,
                                                reason = "Approved with tap + biometric."
                                            )
                                        )
                                    },
                                    onError = { msg -> authError = msg },
                                )
                            } else {
                                ConfirmationCoordinator.resolve(
                                    ConfirmationDecision(
                                        approved = true,
                                        channel = ApprovalChannel.UI_TAP,
                                        reason = "Approved with explicit UI tap."
                                    )
                                )
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = riskColor),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            text = if (request.requiresBiometric) "Verify & Allow" else "Allow",
                            color = if (request.riskLevel == RiskLevel.R3) Color.White else Color(0xFF0B0F14),
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ArgRow(key: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth()) {
        Text(
            text = "$key: ",
            color = NexusTeal,
            fontSize = 12.sp,
            fontFamily = FontFamily.Monospace,
        )
        Text(
            text = value,
            color = NexusText,
            fontSize = 12.sp,
            fontFamily = FontFamily.Monospace,
        )
    }
}

private fun launchBiometricConfirmation(
    activity: FragmentActivity,
    toolName: String,
    onSuccess: () -> Unit,
    onError: (String) -> Unit,
) {
    val executor = ContextCompat.getMainExecutor(activity)
    val prompt = BiometricPrompt(
        activity,
        executor,
        object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                onSuccess()
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                onError("Biometric cancelled/failed: $errString")
            }

            override fun onAuthenticationFailed() {
                onError("Authentication not recognized. Try again.")
            }
        }
    )

    val promptInfo = BiometricPrompt.PromptInfo.Builder()
        .setTitle("Authorize R3 Action")
        .setSubtitle(toolName)
        .setAllowedAuthenticators(
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.DEVICE_CREDENTIAL
        )
        .build()

    prompt.authenticate(promptInfo)
}
