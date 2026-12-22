package com.nexus.assistant.v2

import android.app.Application
import com.nexus.assistant.v2.agent.executor.Executor
import com.nexus.assistant.v2.agent.loop.AgentLoopController
import com.nexus.assistant.v2.agent.planner.ToolCallParser
import com.nexus.assistant.v2.ai.cloud.CloudGeminiClient
import com.nexus.assistant.v2.ai.local.LocalGemmaManager
import com.nexus.assistant.v2.ai.router.HybridModelRouter
import com.nexus.assistant.v2.core.config.AppPreferences
import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.ArgSchema
import com.nexus.assistant.v2.core.model.ArgType
import com.nexus.assistant.v2.core.model.RiskLevel
import com.nexus.assistant.v2.core.model.ToolDefinition
import com.nexus.assistant.v2.core.model.ToolResult
import com.nexus.assistant.v2.core.policy.ActionPipeline
import com.nexus.assistant.v2.core.policy.PolicyEngine
import com.nexus.assistant.v2.core.security.ConfirmationCoordinator
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.data.db.NexusDatabase
import com.nexus.assistant.v2.diagnostics.AndroidLimitsDetector
import com.nexus.assistant.v2.diagnostics.PermissionInspector
import com.nexus.assistant.v2.skills.SkillRunner
import com.nexus.assistant.v2.tools.device.DirectDeviceTools
import com.nexus.assistant.v2.tools.device.ReminderScheduler
import com.nexus.assistant.v2.tools.registry.ToolRegistry
import com.nexus.assistant.v2.tools.screen.ScreenTools
import com.nexus.assistant.v2.vision.CameraAndVisionManager
import com.nexus.assistant.v2.vision.SentryAndGestureMonitor
import com.nexus.assistant.v2.voice.VoiceEngine

/**
 * Single explicit dependency container for NEXUS 2 (all Phases 1-8 wired).
 * Zero reflection/DI bloat; every mutating action flows through PolicyEngine -> Executor.
 */
class NexusApp : Application() {
    lateinit var preferences: AppPreferences
        private set
    lateinit var database: NexusDatabase
        private set
    lateinit var toolRegistry: ToolRegistry
        private set
    lateinit var toolCallParser: ToolCallParser
        private set
    lateinit var policyEngine: PolicyEngine
        private set
    lateinit var executor: Executor
        private set
    lateinit var actionPipeline: ActionPipeline
        private set
    lateinit var permissionInspector: PermissionInspector
        private set
    lateinit var limitsDetector: AndroidLimitsDetector
        private set
    lateinit var reminderScheduler: ReminderScheduler
        private set
    lateinit var voiceEngine: VoiceEngine
        private set
    lateinit var directDeviceTools: DirectDeviceTools
        private set
    lateinit var screenTools: ScreenTools
        private set
    lateinit var cameraVision: CameraAndVisionManager
        private set
    lateinit var sentryMonitor: SentryAndGestureMonitor
        private set
    lateinit var localGemma: LocalGemmaManager
        private set
    lateinit var cloudClient: CloudGeminiClient
        private set
    lateinit var modelRouter: HybridModelRouter
        private set
    lateinit var agentLoop: AgentLoopController
        private set
    lateinit var skillRunner: SkillRunner
        private set

    override fun onCreate() {
        super.onCreate()
        preferences = AppPreferences(this)
        database = NexusDatabase.getInstance(this)
        permissionInspector = PermissionInspector(this)
        limitsDetector = AndroidLimitsDetector(this, permissionInspector)
        reminderScheduler = ReminderScheduler(this)
        voiceEngine = VoiceEngine(this)
        cameraVision = CameraAndVisionManager(this)
        sentryMonitor = SentryAndGestureMonitor(this, cameraVision) { text -> voiceEngine.speak(text) }
        localGemma = LocalGemmaManager(this)
        cloudClient = CloudGeminiClient()

        toolRegistry = ToolRegistry()
        directDeviceTools = DirectDeviceTools(
            context = this,
            reminderDao = database.reminderDao(),
            reminderScheduler = reminderScheduler,
            speakCallback = { text -> voiceEngine.speak(text) },
        )
        directDeviceTools.registerAll(toolRegistry)

        screenTools = ScreenTools(this)
        screenTools.registerAll(toolRegistry)

        registerVisionAndSentryTools()

        toolCallParser = ToolCallParser(toolRegistry)
        policyEngine = PolicyEngine(
            isConfirmationOpenProvider = { ConfirmationCoordinator.isConfirmationOpen.value },
            isEmergencyStoppedProvider = { EmergencyStopBus.isStopped.value },
        )
        executor = Executor(toolRegistry)
        actionPipeline = ActionPipeline(
            toolRegistry = toolRegistry,
            policyEngine = policyEngine,
            executor = executor,
            actionLogDao = database.actionLogDao(),
        )
        modelRouter = HybridModelRouter(
            localGemma = localGemma,
            cloudClient = cloudClient,
            preferences = preferences,
            toolRegistry = toolRegistry,
            toolCallParser = toolCallParser,
            memoryDao = database.memoryDao(),
        )
        agentLoop = AgentLoopController(
            actionPipeline = actionPipeline,
            checkpointDao = database.taskCheckpointDao(),
        )
        skillRunner = SkillRunner(
            actionPipeline = actionPipeline,
            skillDao = database.skillDao(),
        )
    }

    private fun registerVisionAndSentryTools() {
        toolRegistry.register(
            ToolDefinition(
                name = "camera.snapshot",
                description = "Capture a camera snapshot to app cache with brightness summary (R2: confirmed in Assisted mode).",
                arguments = listOf(ArgSchema("front", ArgType.BOOLEAN, required = false)),
                requiredPermissions = listOf("CAMERA"),
                riskLevel = RiskLevel.R2,
                verificationMethod = "Camera2 JPEG file saved & luminance readback",
                phaseImplemented = 7,
                isBuilt = true,
            )
        ) { call ->
            cameraVision.captureSnapshot(call.arguments["front"]?.toBooleanStrictOrNull() ?: true).first
        }

        toolRegistry.register(
            ToolDefinition(
                name = "sentry.set",
                description = "Arm or disarm the accelerometer Sentry motion watchdog.",
                arguments = listOf(ArgSchema("armed", ArgType.BOOLEAN, required = true)),
                requiredPermissions = emptyList(),
                riskLevel = RiskLevel.R1,
                verificationMethod = "SensorManager listener state",
                phaseImplemented = 7,
                isBuilt = true,
            )
        ) { call ->
            val armed = call.arguments["armed"]?.toBooleanStrictOrNull() ?: false
            val ok = sentryMonitor.setSentryArmed(armed)
            if (ok) ToolResult(ActionOutcome.VERIFIED, "Sentry watchdog ${if (armed) "ARMED" else "DISARMED"}.")
            else ToolResult(ActionOutcome.FAILED, "Accelerometer unavailable.", errorCode = "NO_SENSOR")
        }

        toolRegistry.register(
            ToolDefinition(
                name = "gestures.set",
                description = "Enable or disable proximity air gestures (wave=next, double-wave=screenshot, hover=play/pause).",
                arguments = listOf(ArgSchema("enabled", ArgType.BOOLEAN, required = true)),
                requiredPermissions = emptyList(),
                riskLevel = RiskLevel.R1,
                verificationMethod = "SensorManager proximity listener state",
                phaseImplemented = 7,
                isBuilt = true,
            )
        ) { call ->
            val enabled = call.arguments["enabled"]?.toBooleanStrictOrNull() ?: false
            val ok = sentryMonitor.setAirGesturesArmed(enabled)
            if (ok) ToolResult(ActionOutcome.VERIFIED, "Air gestures ${if (enabled) "ENABLED" else "DISABLED"}.")
            else ToolResult(ActionOutcome.FAILED, "Proximity sensor unavailable.", errorCode = "NO_SENSOR")
        }

        toolRegistry.register(
            ToolDefinition(
                name = "vision.ocr",
                description = "Offline OCR text extraction (ML Kit dependency not bundled yet).",
                arguments = emptyList(),
                requiredPermissions = emptyList(),
                riskLevel = RiskLevel.R0,
                verificationMethod = "NOT IMPLEMENTED",
                phaseImplemented = 7,
                isBuilt = false,
            )
        ) {
            ToolResult(
                outcome = ActionOutcome.NOT_IMPLEMENTED,
                message = "NOT IMPLEMENTED — offline OCR/barcode requires adding a pinned ML Kit artifact.",
                errorCode = "NOT_IMPLEMENTED",
            )
        }
    }

    override fun onTerminate() {
        directDeviceTools.release()
        sentryMonitor.release()
        voiceEngine.shutdown()
        localGemma.shutdown()
        super.onTerminate()
    }
}
