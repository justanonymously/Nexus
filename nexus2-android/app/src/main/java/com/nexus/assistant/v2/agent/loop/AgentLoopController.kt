package com.nexus.assistant.v2.agent.loop

import com.nexus.assistant.v2.core.model.ActionOutcome
import com.nexus.assistant.v2.core.model.AutonomyLevel
import com.nexus.assistant.v2.core.model.ToolCall
import com.nexus.assistant.v2.core.policy.ActionPipeline
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.data.db.TaskCheckpointDao
import com.nexus.assistant.v2.data.db.TaskCheckpointEntity
import com.nexus.assistant.v2.services.NexusAccessibilityService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.util.UUID

enum class AgentRunState {
    IDLE,
    RUNNING,
    PAUSED,
    TAKEOVER,
    COMPLETED,
    FAILED,
    STOPPED,
}

data class AgentStepRecord(
    val index: Int,
    val toolName: String,
    val outcome: ActionOutcome,
    val message: String,
    val screenHashBefore: String,
    val screenHashAfter: String,
)

data class AgentTaskStatus(
    val taskId: String = "",
    val goal: String = "",
    val state: AgentRunState = AgentRunState.IDLE,
    val stepIndex: Int = 0,
    val maxSteps: Int = 25,
    val currentDetail: String = "Ready.",
    val steps: List<AgentStepRecord> = emptyList(),
)

/**
 * Governed Observe -> Policy -> Act -> Verify -> Checkpoint execution loop.
 * Supports Pause, Resume, Step, Take Over, Stop, max-step/duration budgets,
 * and stuck-screen repetition detection.
 */
class AgentLoopController(
    private val actionPipeline: ActionPipeline,
    private val checkpointDao: TaskCheckpointDao,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val json = Json { encodeDefaults = false }

    private val _status = MutableStateFlow(AgentTaskStatus())
    val status: StateFlow<AgentTaskStatus> = _status.asStateFlow()

    @Volatile
    private var activeJob: Job? = null

    @Volatile
    private var pauseRequested = false

    @Volatile
    private var stepOnceRequested = false

    @Volatile
    private var pendingCalls: MutableList<ToolCall> = mutableListOf()

    @Volatile
    private var activeAutonomy: AutonomyLevel = AutonomyLevel.ASSISTED

    @Volatile
    private var activePermissionsProvider: () -> Set<String> = { emptySet() }

    init {
        EmergencyStopBus.registerListener { reason ->
            stop("Emergency stop: $reason")
        }
    }

    fun startPlan(
        goal: String,
        calls: List<ToolCall>,
        autonomyLevel: AutonomyLevel,
        maxSteps: Int,
        maxDurationSeconds: Int,
        permissionsProvider: () -> Set<String>,
    ) {
        if (calls.isEmpty()) {
            _status.value = AgentTaskStatus(
                taskId = "task-${UUID.randomUUID().toString().take(8)}",
                goal = goal,
                state = AgentRunState.FAILED,
                currentDetail = "Planner produced no executable steps.",
            )
            return
        }
        activeJob?.cancel()
        pauseRequested = false
        stepOnceRequested = false
        pendingCalls = calls.toMutableList()
        activeAutonomy = autonomyLevel
        activePermissionsProvider = permissionsProvider

        val taskId = "task-${UUID.randomUUID().toString().take(8)}"
        val startedAt = System.currentTimeMillis()
        val deadline = startedAt + maxDurationSeconds.coerceIn(30, 900) * 1000L
        val cappedSteps = maxSteps.coerceIn(1, 60)

        _status.value = AgentTaskStatus(
            taskId = taskId,
            goal = goal,
            state = AgentRunState.RUNNING,
            stepIndex = 0,
            maxSteps = cappedSteps,
            currentDetail = "Starting ${calls.size} step(s)...",
        )

        activeJob = scope.launch {
            val history = mutableListOf<AgentStepRecord>()
            var repeatHashCount = 0
            var prevHash = ""

            persistCheckpoint(taskId, goal, AgentRunState.RUNNING, 0, cappedSteps, "", "started", history)

            var idx = 0
            while (pendingCalls.isNotEmpty()) {
                if (EmergencyStopBus.isStopped.value) {
                    finish(taskId, goal, AgentRunState.STOPPED, idx, cappedSteps, prevHash, "Emergency stop activated.", history)
                    return@launch
                }
                if (System.currentTimeMillis() > deadline) {
                    finish(taskId, goal, AgentRunState.FAILED, idx, cappedSteps, prevHash, "Max duration (${maxDurationSeconds}s) reached.", history)
                    return@launch
                }
                if (idx >= cappedSteps) {
                    finish(taskId, goal, AgentRunState.FAILED, idx, cappedSteps, prevHash, "Max steps ($cappedSteps) reached.", history)
                    return@launch
                }

                while (pauseRequested && !stepOnceRequested && !EmergencyStopBus.isStopped.value) {
                    delay(150L)
                }
                if (EmergencyStopBus.isStopped.value) {
                    finish(taskId, goal, AgentRunState.STOPPED, idx, cappedSteps, prevHash, "Stopped while paused.", history)
                    return@launch
                }
                stepOnceRequested = false

                val call = pendingCalls.removeAt(0)
                idx++

                val hashBefore = NexusAccessibilityService.instance?.observeCompactScreen()?.screenHash.orEmpty()
                _status.value = _status.value.copy(
                    state = if (pauseRequested) AgentRunState.PAUSED else AgentRunState.RUNNING,
                    stepIndex = idx,
                    currentDetail = "Step $idx: ${call.toolName}",
                )

                val result = actionPipeline.evaluateAndExecute(
                    call = call,
                    autonomyLevel = activeAutonomy,
                    grantedPermissions = activePermissionsProvider(),
                    activeForegroundPackage = NexusAccessibilityService.lastForegroundPackage.value.ifBlank { null },
                )

                delay(220L)
                val hashAfter = NexusAccessibilityService.instance?.observeCompactScreen()?.screenHash.orEmpty()

                if (hashAfter.isNotBlank() && hashAfter == prevHash && call.toolName.startsWith("screen.") && call.toolName != "screen.observe") {
                    repeatHashCount++
                } else {
                    repeatHashCount = 0
                }
                prevHash = hashAfter

                val record = AgentStepRecord(
                    index = idx,
                    toolName = call.toolName,
                    outcome = result.outcome,
                    message = result.message,
                    screenHashBefore = hashBefore,
                    screenHashAfter = hashAfter,
                )
                history.add(record)
                _status.value = _status.value.copy(
                    steps = history.toList(),
                    currentDetail = "${result.outcome.name}: ${result.message}",
                )
                persistCheckpoint(taskId, goal, _status.value.state, idx, cappedSteps, hashAfter, result.message, history)

                if (result.outcome == ActionOutcome.CANCELLED || result.outcome == ActionOutcome.REFUSED) {
                    finish(taskId, goal, AgentRunState.STOPPED, idx, cappedSteps, hashAfter, result.message, history)
                    return@launch
                }
                if (result.outcome == ActionOutcome.FAILED) {
                    finish(taskId, goal, AgentRunState.FAILED, idx, cappedSteps, hashAfter, result.message, history)
                    return@launch
                }
                if (repeatHashCount >= 3) {
                    finish(taskId, goal, AgentRunState.PAUSED, idx, cappedSteps, hashAfter, "Loop detected (screen unchanged 3 times). Take over or adjust.", history)
                    return@launch
                }
            }

            finish(taskId, goal, AgentRunState.COMPLETED, idx, cappedSteps, prevHash, "Completed $idx step(s).", history)
        }
    }

    fun pause() {
        pauseRequested = true
        if (_status.value.state == AgentRunState.RUNNING) {
            _status.value = _status.value.copy(state = AgentRunState.PAUSED, currentDetail = "Paused by user.")
        }
    }

    fun resume() {
        pauseRequested = false
        if (_status.value.state == AgentRunState.PAUSED || _status.value.state == AgentRunState.TAKEOVER) {
            _status.value = _status.value.copy(state = AgentRunState.RUNNING, currentDetail = "Resuming task...")
        }
    }

    fun stepOnce() {
        pauseRequested = true
        stepOnceRequested = true
    }

    fun takeOver() {
        pauseRequested = true
        _status.value = _status.value.copy(
            state = AgentRunState.TAKEOVER,
            currentDetail = "User took over manually. Tap Resume when ready.",
        )
    }

    fun stop(reason: String = "Stopped by user.") {
        pauseRequested = false
        stepOnceRequested = false
        pendingCalls.clear()
        activeJob?.cancel()
        activeJob = null
        val cur = _status.value
        if (cur.state == AgentRunState.RUNNING || cur.state == AgentRunState.PAUSED || cur.state == AgentRunState.TAKEOVER) {
            _status.value = cur.copy(state = AgentRunState.STOPPED, currentDetail = reason)
        }
    }

    private suspend fun finish(
        taskId: String,
        goal: String,
        state: AgentRunState,
        idx: Int,
        maxSteps: Int,
        hash: String,
        msg: String,
        history: List<AgentStepRecord>,
    ) {
        _status.value = _status.value.copy(
            state = state,
            stepIndex = idx,
            currentDetail = msg,
            steps = history.toList(),
        )
        persistCheckpoint(taskId, goal, state, idx, maxSteps, hash, msg, history)
    }

    private suspend fun persistCheckpoint(
        taskId: String,
        goal: String,
        state: AgentRunState,
        idx: Int,
        maxSteps: Int,
        hash: String,
        outcome: String,
        history: List<AgentStepRecord>,
    ) {
        runCatching {
            checkpointDao.upsert(
                TaskCheckpointEntity(
                    taskId = taskId,
                    goal = goal,
                    state = state.name,
                    stepIndex = idx,
                    maxSteps = maxSteps,
                    lastScreenHash = hash,
                    lastOutcome = outcome,
                    stepsJson = json.encodeToString(history.map { "${it.index}:${it.toolName}:${it.outcome.name}" }),
                )
            )
        }
    }
}
