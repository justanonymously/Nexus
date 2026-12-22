package com.nexus.assistant.v2.core.security

import com.nexus.assistant.v2.core.model.ApprovalChannel
import com.nexus.assistant.v2.core.model.ConfirmationRequest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class ConfirmationDecision(
    val approved: Boolean,
    val channel: ApprovalChannel,
    val reason: String,
)

/**
 * Coordinates the native Kotlin confirmation modal.
 * While [isConfirmationOpen] is true, accessibility gesture dispatch must pause.
 * Voice-only approval is strictly rejected for R2 and R3 actions.
 */
object ConfirmationCoordinator {
    private val _activeRequest = MutableStateFlow<ConfirmationRequest?>(null)
    val activeRequest: StateFlow<ConfirmationRequest?> = _activeRequest.asStateFlow()

    private val _isConfirmationOpen = MutableStateFlow(false)
    val isConfirmationOpen: StateFlow<Boolean> = _isConfirmationOpen.asStateFlow()

    @Volatile
    private var pendingDeferred: CompletableDeferred<ConfirmationDecision>? = null

    init {
        EmergencyStopBus.registerListener {
            resolve(
                ConfirmationDecision(
                    approved = false,
                    channel = ApprovalChannel.UI_TAP,
                    reason = "Cancelled by Emergency Stop."
                )
            )
        }
    }

    suspend fun requestConfirmation(request: ConfirmationRequest): ConfirmationDecision {
        // Cancel any stale prompt defensively
        pendingDeferred?.complete(
            ConfirmationDecision(false, ApprovalChannel.UI_TAP, "Superseded by newer request.")
        )
        val deferred = CompletableDeferred<ConfirmationDecision>()
        pendingDeferred = deferred
        _activeRequest.value = request
        _isConfirmationOpen.value = true
        return try {
            deferred.await()
        } finally {
            if (_activeRequest.value?.requestId == request.requestId) {
                _activeRequest.value = null
                _isConfirmationOpen.value = false
            }
        }
    }

    /**
     * Shows a request synchronously for UI demos/tests and returns true if queued.
     */
    fun presentForInspection(request: ConfirmationRequest): CompletableDeferred<ConfirmationDecision> {
        pendingDeferred?.complete(
            ConfirmationDecision(false, ApprovalChannel.UI_TAP, "Superseded.")
        )
        val deferred = CompletableDeferred<ConfirmationDecision>()
        pendingDeferred = deferred
        _activeRequest.value = request
        _isConfirmationOpen.value = true
        return deferred
    }

    fun resolve(decision: ConfirmationDecision) {
        val current = _activeRequest.value
        val deferred = pendingDeferred
        if (current != null && decision.approved && decision.channel == ApprovalChannel.VOICE_ONLY) {
            if (current.riskLevel == com.nexus.assistant.v2.core.model.RiskLevel.R2 ||
                current.riskLevel == com.nexus.assistant.v2.core.model.RiskLevel.R3
            ) {
                // Reject voice-only approval for R2/R3; keep confirmation open or deny explicitly.
                return
            }
        }
        if (current != null && decision.approved && current.requiresBiometric &&
            decision.channel != ApprovalChannel.UI_TAP_AND_BIOMETRIC
        ) {
            // R3 requires explicit UI tap + biometric verification.
            return
        }
        pendingDeferred = null
        _activeRequest.value = null
        _isConfirmationOpen.value = false
        deferred?.complete(decision)
    }
}
