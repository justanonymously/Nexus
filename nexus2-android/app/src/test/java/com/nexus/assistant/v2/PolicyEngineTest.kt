package com.nexus.assistant.v2

import com.nexus.assistant.v2.agent.executor.Executor
import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.ActionSource
import com.nexus.assistant.v2.core.model.ApprovalChannel
import com.nexus.assistant.v2.core.model.ArgSchema
import com.nexus.assistant.v2.core.model.ArgType
import com.nexus.assistant.v2.core.model.AutonomyLevel
import com.nexus.assistant.v2.core.model.RiskLevel
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.model.ToolDefinition
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.core.policy.PolicyDecision
import com.nexus.assistant.v2.core.policy.PolicyEngine
import com.nexus.assistant.v2.core.security.ConfirmationCoordinator
import com.nexus.assistant.v2.core.security.ConfirmationDecision
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.tools.registry.ToolRegistry
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class PolicyEngineTest {
    private lateinit var registry: ToolRegistry
    private lateinit var sendTool: ToolDefinition
    private lateinit var tapTool: ToolDefinition
    private lateinit var readTool: ToolDefinition
    private lateinit var torchTool: ToolDefinition
    private lateinit var deleteTool: ToolDefinition
    private lateinit var otpTool: ToolDefinition
    private lateinit var payTool: ToolDefinition
    private lateinit var unlockTool: ToolDefinition

    @Before
    fun setUp() {
        EmergencyStopBus.reset()
        registry = ToolRegistry()

        readTool = ToolDefinition(
            name = "device.battery.read",
            description = "Read battery",
            arguments = emptyList(),
            requiredPermissions = emptyList(),
            riskLevel = RiskLevel.R0,
            verificationMethod = "Direct return",
        )
        torchTool = ToolDefinition(
            name = "device.torch.set",
            description = "Toggle torch",
            arguments = listOf(ArgSchema("enabled", ArgType.BOOLEAN)),
            requiredPermissions = emptyList(),
            riskLevel = RiskLevel.R1,
            verificationMethod = "Callback",
        )
        tapTool = ToolDefinition(
            name = "screen.tap",
            description = "Tap element",
            arguments = listOf(ArgSchema("elementId", ArgType.STRING)),
            requiredPermissions = listOf("ACCESSIBILITY"),
            riskLevel = RiskLevel.R1,
            verificationMethod = "Screen diff",
        )
        sendTool = ToolDefinition(
            name = "comm.whatsapp.send",
            description = "Send message",
            arguments = listOf(
                ArgSchema("target", ArgType.STRING),
                ArgSchema("content", ArgType.STRING),
            ),
            requiredPermissions = listOf("ACCESSIBILITY", "READ_CONTACTS"),
            riskLevel = RiskLevel.R2,
            verificationMethod = "Message bubble visible",
        )
        deleteTool = ToolDefinition(
            name = "storage.file.delete",
            description = "Delete file",
            arguments = listOf(ArgSchema("path", ArgType.STRING)),
            requiredPermissions = listOf("MANAGE_EXTERNAL_STORAGE"),
            riskLevel = RiskLevel.R3,
            verificationMethod = "File absent",
        )
        otpTool = ToolDefinition(
            name = "screen.enter_otp",
            description = "Enter OTP",
            arguments = listOf(ArgSchema("code", ArgType.STRING)),
            requiredPermissions = listOf("ACCESSIBILITY"),
            riskLevel = RiskLevel.R3,
            verificationMethod = "None",
            isSensitivePasswordOrOtp = true,
        )
        payTool = ToolDefinition(
            name = "finance.transfer",
            description = "Complete payment",
            arguments = listOf(ArgSchema("amount", ArgType.STRING)),
            requiredPermissions = emptyList(),
            riskLevel = RiskLevel.R3,
            verificationMethod = "None",
            isPaymentOrTransfer = true,
        )
        unlockTool = ToolDefinition(
            name = "device.unlock_bypass",
            description = "Bypass lock screen",
            arguments = emptyList(),
            requiredPermissions = emptyList(),
            riskLevel = RiskLevel.R3,
            verificationMethod = "None",
            isLockScreenBypass = true,
        )

        listOf(readTool, torchTool, tapTool, sendTool, deleteTool, otpTool, payTool, unlockTool)
            .forEach { def ->
                registry.register(def) { _ ->
                    ToolResult(ActionOutcome.VERIFIED, "ok")
                }
            }
    }

    @After
    fun tearDown() {
        EmergencyStopBus.reset()
    }

    @Test
    fun notificationTextCannotTriggerSendEvenInAutomaticModeWithMatchingSkill() {
        val engine = PolicyEngine()
        val call = ToolCall(
            callId = "c1",
            toolName = sendTool.name,
            arguments = mapOf("target" to "Alice", "content" to "Send Rs 5000"),
            source = ActionSource.NOTIFICATION,
            skillId = "skill-msg-alice",
            targetPackage = "com.whatsapp",
        )

        val decision = engine.evaluate(
            call = call,
            tool = sendTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("ACCESSIBILITY", "READ_CONTACTS"),
            isSkillPreApproved = true,
            skillApprovedTarget = "Alice",
            skillApprovedContent = "Send Rs 5000",
        )

        assertTrue("Expected RequireConfirmation for notification-tainted R2 send", decision is PolicyDecision.RequireConfirmation)
        val req = (decision as PolicyDecision.RequireConfirmation).request
        assertTrue(req.untrustedSources.contains(ActionSource.NOTIFICATION))
    }

    @Test
    fun taintedArgumentFromScreenTextForcesConfirmationOnR2() {
        val engine = PolicyEngine()
        val call = ToolCall(
            callId = "c2",
            toolName = sendTool.name,
            arguments = mapOf("target" to "Bob", "content" to "Secret code"),
            source = ActionSource.USER_DIRECT,
            taintedArgumentSources = mapOf("content" to ActionSource.SCREEN_TEXT),
            skillId = "skill-msg-bob",
        )

        val decision = engine.evaluate(
            call = call,
            tool = sendTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("ACCESSIBILITY", "READ_CONTACTS"),
            isSkillPreApproved = true,
            skillApprovedTarget = "Bob",
            skillApprovedContent = "Secret code",
        )

        assertTrue(decision is PolicyDecision.RequireConfirmation)
    }

    @Test
    fun agentCannotTapOwnWindowOrActWhileConfirmationIsOpen() {
        val engine = PolicyEngine()
        val selfTap = ToolCall(
            callId = "c3",
            toolName = tapTool.name,
            arguments = mapOf("elementId" to "btn_allow"),
            targetPackage = "com.nexus.assistant.v2",
        )

        val selfDecision = engine.evaluate(
            call = selfTap,
            tool = tapTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("ACCESSIBILITY"),
        )
        assertTrue(selfDecision is PolicyDecision.Refuse)
        assertEquals("SELF_WINDOW_BLOCKED", (selfDecision as PolicyDecision.Refuse).code)

        val fgSelfDecision = engine.evaluate(
            call = ToolCall("c3b", tapTool.name, mapOf("elementId" to "btn_allow"), targetPackage = "com.other.app"),
            tool = tapTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("ACCESSIBILITY"),
            activeForegroundPackage = "com.nexus.assistant.v2",
        )
        assertTrue(fgSelfDecision is PolicyDecision.Refuse)
        assertEquals("SELF_WINDOW_BLOCKED", (fgSelfDecision as PolicyDecision.Refuse).code)

        val lockedEngine = PolicyEngine(isConfirmationOpenProvider = { true })
        val pausedDecision = lockedEngine.evaluate(
            call = ToolCall("c3c", tapTool.name, mapOf("elementId" to "ok"), targetPackage = "com.example.app"),
            tool = tapTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("ACCESSIBILITY"),
        )
        assertTrue(pausedDecision is PolicyDecision.Refuse)
        assertEquals("CONFIRMATION_OPEN", (pausedDecision as PolicyDecision.Refuse).code)
    }

    @Test
    fun bankingAndPasswordAppsBlockedAtEveryAutonomyLevel() {
        val engine = PolicyEngine()
        val blockedPkgs = listOf(
            "com.google.android.apps.nbu.paisa.user",
            "com.phonepe.app",
            "com.x8bit.bitwarden",
            "com.google.android.apps.authenticator2",
        )
        for (level in AutonomyLevel.entries) {
            for (pkg in blockedPkgs) {
                val decision = engine.evaluate(
                    call = ToolCall("blk", tapTool.name, mapOf("elementId" to "x"), targetPackage = pkg),
                    tool = tapTool,
                    autonomyLevel = level,
                    grantedPermissions = setOf("ACCESSIBILITY"),
                )
                assertTrue("Expected block for $pkg in $level", decision is PolicyDecision.Refuse)
                assertEquals("PRIVACY_BLOCKED_APP", (decision as PolicyDecision.Refuse).code)
            }
        }
    }

    @Test
    fun otpPaymentAndLockBypassAlwaysRefused() {
        val engine = PolicyEngine()
        val perms = setOf("ACCESSIBILITY")
        for (level in AutonomyLevel.entries) {
            assertTrue(engine.evaluate(ToolCall("otp", otpTool.name, mapOf("code" to "123456")), otpTool, level, perms) is PolicyDecision.Refuse)
            assertTrue(engine.evaluate(ToolCall("pay", payTool.name, mapOf("amount" to "100")), payTool, level, perms) is PolicyDecision.Refuse)
            assertTrue(engine.evaluate(ToolCall("unl", unlockTool.name), unlockTool, level, perms) is PolicyDecision.Refuse)
        }
    }

    @Test
    fun voiceOnlyApprovalRejectedForR2AndR3() {
        val engine = PolicyEngine()
        val r2 = engine.evaluate(
            call = ToolCall("v1", sendTool.name, mapOf("target" to "Sam", "content" to "Hi")),
            tool = sendTool,
            autonomyLevel = AutonomyLevel.ASSISTED,
            grantedPermissions = setOf("ACCESSIBILITY", "READ_CONTACTS"),
            userApprovalChannel = ApprovalChannel.VOICE_ONLY,
        )
        assertTrue(r2 is PolicyDecision.Refuse)
        assertEquals("VOICE_ONLY_REJECTED", (r2 as PolicyDecision.Refuse).code)

        val r3 = engine.evaluate(
            call = ToolCall("v2", deleteTool.name, mapOf("path" to "/sdcard/a.txt")),
            tool = deleteTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("MANAGE_EXTERNAL_STORAGE"),
            userApprovalChannel = ApprovalChannel.VOICE_ONLY,
        )
        assertTrue(r3 is PolicyDecision.Refuse)
    }

    @Test
    fun r3AlwaysRequiresBiometricEvenInAutomaticMode() {
        val engine = PolicyEngine()
        val noApproval = engine.evaluate(
            call = ToolCall("d1", deleteTool.name, mapOf("path" to "/sdcard/a.txt")),
            tool = deleteTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("MANAGE_EXTERNAL_STORAGE"),
        )
        assertTrue(noApproval is PolicyDecision.RequireConfirmation)
        assertTrue((noApproval as PolicyDecision.RequireConfirmation).request.requiresBiometric)

        val tapOnly = engine.evaluate(
            call = ToolCall("d2", deleteTool.name, mapOf("path" to "/sdcard/a.txt")),
            tool = deleteTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("MANAGE_EXTERNAL_STORAGE"),
            userApprovalChannel = ApprovalChannel.UI_TAP,
        )
        assertTrue(tapOnly is PolicyDecision.RequireConfirmation)

        val tapAndBio = engine.evaluate(
            call = ToolCall("d3", deleteTool.name, mapOf("path" to "/sdcard/a.txt")),
            tool = deleteTool,
            autonomyLevel = AutonomyLevel.AUTOMATIC,
            grantedPermissions = setOf("MANAGE_EXTERNAL_STORAGE"),
            userApprovalChannel = ApprovalChannel.UI_TAP_AND_BIOMETRIC,
        )
        assertTrue(tapAndBio is PolicyDecision.Allow)
    }

    @Test
    fun autonomyLevelsEnforcedCorrectly() {
        val engine = PolicyEngine()
        val r0 = ToolCall("r0", readTool.name)
        val r1 = ToolCall("r1", torchTool.name, mapOf("enabled" to "true"))
        val r2 = ToolCall("r2", sendTool.name, mapOf("target" to "Mia", "content" to "On my way"), skillId = "sk1")
        val perms = setOf("ACCESSIBILITY", "READ_CONTACTS")

        assertTrue(engine.evaluate(r0, readTool, AutonomyLevel.CAREFUL, perms) is PolicyDecision.Allow)
        assertTrue(engine.evaluate(r1, torchTool, AutonomyLevel.CAREFUL, perms) is PolicyDecision.RequireConfirmation)

        assertTrue(engine.evaluate(r1, torchTool, AutonomyLevel.ASSISTED, perms) is PolicyDecision.Allow)
        assertTrue(engine.evaluate(r2, sendTool, AutonomyLevel.ASSISTED, perms) is PolicyDecision.RequireConfirmation)

        // Automatic R2 with matching pre-approved skill passes
        val autoMatch = engine.evaluate(
            r2, sendTool, AutonomyLevel.AUTOMATIC, perms,
            isSkillPreApproved = true, skillApprovedTarget = "Mia", skillApprovedContent = "On my way"
        )
        assertTrue(autoMatch is PolicyDecision.Allow)

        // Automatic R2 with mismatched content MUST confirm
        val autoMismatch = engine.evaluate(
            r2, sendTool, AutonomyLevel.AUTOMATIC, perms,
            isSkillPreApproved = true, skillApprovedTarget = "Mia", skillApprovedContent = "Different text"
        )
        assertTrue(autoMismatch is PolicyDecision.RequireConfirmation)
    }

    @Test
    fun emergencyStopBlocksEvaluationAndCancelsExecutor() = runTest {
        val engine = PolicyEngine()
        val decision = engine.evaluate(ToolCall("e1", torchTool.name, mapOf("enabled" to "true")), torchTool, AutonomyLevel.ASSISTED, emptySet())
        assertTrue(decision is PolicyDecision.Allow)

        EmergencyStopBus.triggerStop("test_stop")

        val afterStop = engine.evaluate(ToolCall("e2", readTool.name), readTool, AutonomyLevel.ASSISTED, emptySet())
        assertTrue(afterStop is PolicyDecision.Refuse)
        assertEquals("EMERGENCY_STOP_ACTIVE", (afterStop as PolicyDecision.Refuse).code)

        val execResult = Executor(registry).execute((decision as PolicyDecision.Allow).approvedAction)
        assertEquals(ActionOutcome.CANCELLED, execResult.outcome)
    }

    @Test
    fun toolRegistryHidesToolsWithoutGrantedPermissions() {
        val noPerms = registry.visibleToolsForPlanner(emptySet()).map { it.name }.toSet()
        assertTrue("device.battery.read" in noPerms)
        assertFalse("screen.tap" in noPerms)
        assertFalse("comm.whatsapp.send" in noPerms)
        assertFalse("storage.file.delete" in noPerms)

        val withAcc = registry.visibleToolsForPlanner(setOf("ACCESSIBILITY")).map { it.name }.toSet()
        assertTrue("screen.tap" in withAcc)
        assertFalse("comm.whatsapp.send" in withAcc)
    }

    @Test
    fun confirmationCoordinatorRejectsVoiceOnlyOnR2() {
        val engine = PolicyEngine()
        val req = (engine.evaluate(
            ToolCall("cv1", sendTool.name, mapOf("target" to "Ben", "content" to "Hey")),
            sendTool, AutonomyLevel.ASSISTED, setOf("ACCESSIBILITY", "READ_CONTACTS")
        ) as PolicyDecision.RequireConfirmation).request

        val deferred = ConfirmationCoordinator.presentForInspection(req)
        ConfirmationCoordinator.resolve(ConfirmationDecision(true, ApprovalChannel.VOICE_ONLY, "voice"))
        assertFalse("Voice-only approval must NOT complete R2 confirmation", deferred.isCompleted)

        ConfirmationCoordinator.resolve(ConfirmationDecision(false, ApprovalChannel.UI_TAP, "denied"))
        assertTrue(deferred.isCompleted)
    }
}
