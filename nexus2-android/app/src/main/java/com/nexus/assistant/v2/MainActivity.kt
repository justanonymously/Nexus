package com.nexus.assistant.v2

import android.Manifest
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.fragment.app.FragmentActivity
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.nexus.assistant.v2.core.config.NexusSettingsState
import com.nexus.assistant.v2.core.security.ConfirmationCoordinator
import com.nexus.assistant.v2.core.security.EmergencyStopBus
import com.nexus.assistant.v2.core.security.PrivacyBlocklist
import com.nexus.assistant.v2.data.db.ChatMessageEntity
import com.nexus.assistant.v2.ui.confirmation.NexusConfirmationDialog
import com.nexus.assistant.v2.ui.screens.DiagnosticsScreen
import com.nexus.assistant.v2.ui.screens.HistoryScreen
import com.nexus.assistant.v2.ui.screens.HomeScreen
import com.nexus.assistant.v2.ui.screens.LiveTaskScreen
import com.nexus.assistant.v2.ui.screens.MemoryScreen
import com.nexus.assistant.v2.ui.screens.ModelsAndVisionScreen
import com.nexus.assistant.v2.ui.screens.PermissionCenterScreen
import com.nexus.assistant.v2.ui.screens.SettingsScreen
import com.nexus.assistant.v2.ui.screens.SkillsRoutinesScreen
import com.nexus.assistant.v2.ui.screens.ToolsScreen
import com.nexus.assistant.v2.ui.theme.NexusBg
import com.nexus.assistant.v2.ui.theme.NexusSurface
import com.nexus.assistant.v2.ui.theme.NexusTeal
import com.nexus.assistant.v2.ui.theme.NexusTextMuted
import com.nexus.assistant.v2.ui.theme.NexusTheme
import kotlinx.coroutines.launch

/**
 * Single-activity Compose host for NEXUS 2 (all Phases 1-8).
 * Extends FragmentActivity for BiometricPrompt R3 confirmations.
 * Holding Volume Down for >= 900ms triggers global Emergency Stop while foregrounded.
 */
class MainActivity : FragmentActivity() {
    private val keyHandler = Handler(Looper.getMainLooper())
    private var volumeStopTriggered = false
    private val volumeHoldRunnable = Runnable {
        volumeStopTriggered = true
        EmergencyStopBus.triggerStop("volume_down_long_press")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as NexusApp
        setContent {
            NexusTheme {
                NexusRootShell(app)
            }
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN && event?.repeatCount == 0) {
            volumeStopTriggered = false
            keyHandler.postDelayed(volumeHoldRunnable, 900L)
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            keyHandler.removeCallbacks(volumeHoldRunnable)
            if (volumeStopTriggered) {
                volumeStopTriggered = false
                return true
            }
        }
        return super.onKeyUp(keyCode, event)
    }

    override fun onDestroy() {
        keyHandler.removeCallbacks(volumeHoldRunnable)
        super.onDestroy()
    }
}

private enum class NexusRoute(val route: String, val label: String) {
    HOME("home", "Home"),
    LIVE_TASK("live_task", "Task"),
    TOOLS("tools", "Tools"),
    HISTORY("history", "History"),
    SETTINGS("settings", "Settings"),
    PERMISSIONS("permissions", "Perms"),
    MEMORY("memory", "Memory"),
    SKILLS("skills", "Skills"),
    MODELS("models", "Models"),
    DIAGNOSTICS("diagnostics", "Diagnostics"),
}

@Composable
private fun NexusRootShell(app: NexusApp) {
    val navController = rememberNavController()
    val backStack by navController.currentBackStackEntryAsState()
    val currentRoute = backStack?.destination?.route ?: NexusRoute.HOME.route
    val scope = rememberCoroutineScope()

    val settings by app.preferences.settings.collectAsState(initial = NexusSettingsState())
    val emergencyStopped by EmergencyStopBus.isStopped.collectAsState()
    val lastStopReason by EmergencyStopBus.lastTriggerReason.collectAsState()
    val activeConfirmation by ConfirmationCoordinator.activeRequest.collectAsState()
    val gemmaState by app.localGemma.state.collectAsState()

    val logs by app.database.actionLogDao().observeRecent(200).collectAsState(initial = emptyList())
    val chatMessages by app.database.chatMessageDao().observeRecent(60).collectAsState(initial = emptyList())
    val checkpoints by app.database.taskCheckpointDao().observeRecent().collectAsState(initial = emptyList())
    val memories by app.database.memoryDao().observeAll().collectAsState(initial = emptyList())
    val skills by app.database.skillDao().observeAll().collectAsState(initial = emptyList())
    val routines by app.database.routineDao().observeAll().collectAsState(initial = emptyList())
    val reminders by app.database.reminderDao().observeAll().collectAsState(initial = emptyList())

    var permissionsSnapshot by remember { mutableStateOf(app.permissionInspector.inspectAll()) }
    var limitsSnapshot by remember { mutableStateOf(app.limitsDetector.detect()) }

    val runtimePermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        permissionsSnapshot = app.permissionInspector.inspectAll()
    }

    val modelPickerLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) app.localGemma.importFromDocumentUri(uri)
    }

    fun submitGoal(rawGoal: String) {
        val goal = rawGoal.trim()
        if (goal.isEmpty()) return
        scope.launch {
            app.database.chatMessageDao().insert(
                ChatMessageEntity(role = "user", text = goal, routeSource = "USER")
            )
            val recent = chatMessages.takeLast(6).joinToString("\n") { "${it.role}: ${it.text}" }
            val perms = app.permissionInspector.grantedPermissionIds()
            val planned = app.modelRouter.route(goal, perms, recent)
            app.database.chatMessageDao().insert(
                ChatMessageEntity(role = "assistant", text = planned.replyText, routeSource = planned.routeSource)
            )
            if (settings.speakReplies) {
                app.voiceEngine.speak(planned.replyText)
            }
            if (planned.calls.isNotEmpty()) {
                app.agentLoop.startPlan(
                    goal = goal,
                    calls = planned.calls,
                    autonomyLevel = settings.autonomyLevel,
                    maxSteps = settings.maxSteps,
                    maxDurationSeconds = settings.maxDurationSeconds,
                    permissionsProvider = { app.permissionInspector.grantedPermissionIds() },
                )
            }
        }
    }

    DisposableEffect(Unit) {
        app.voiceEngine.onFinalTranscript = { transcript -> submitGoal(transcript) }
        onDispose { app.voiceEngine.onFinalTranscript = null }
    }

    val bottomTabs = listOf(
        Triple(NexusRoute.HOME, Icons.Default.Home, "Home"),
        Triple(NexusRoute.LIVE_TASK, Icons.Default.PlayArrow, "Task"),
        Triple(NexusRoute.TOOLS, Icons.Default.Build, "Tools"),
        Triple(NexusRoute.HISTORY, Icons.Default.History, "History"),
        Triple(NexusRoute.SETTINGS, Icons.Default.Settings, "Settings"),
    )

    Scaffold(
        containerColor = NexusBg,
        bottomBar = {
            NavigationBar(containerColor = NexusSurface) {
                bottomTabs.forEach { (tab, icon, label) ->
                    NavigationBarItem(
                        selected = currentRoute == tab.route,
                        onClick = {
                            navController.navigate(tab.route) {
                                popUpTo(NexusRoute.HOME.route) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        },
                        icon = { Icon(icon, contentDescription = label) },
                        label = { Text(label) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = NexusTeal,
                            selectedTextColor = NexusTeal,
                            indicatorColor = NexusTeal.copy(alpha = 0.14f),
                            unselectedIconColor = NexusTextMuted,
                            unselectedTextColor = NexusTextMuted,
                        ),
                    )
                }
            }
        },
    ) { padding ->
        NavHost(
            navController = navController,
            startDestination = NexusRoute.HOME.route,
            modifier = Modifier.padding(padding),
        ) {
            composable(NexusRoute.HOME.route) {
                HomeScreen(
                    settings = settings,
                    emergencyStopped = emergencyStopped,
                    lastStopReason = lastStopReason,
                    localGemmaLoaded = gemmaState.loaded,
                    chatMessages = chatMessages,
                    voiceEngine = app.voiceEngine,
                    actionPipeline = app.actionPipeline,
                    permissionInspector = app.permissionInspector,
                    onSubmitGoal = ::submitGoal,
                    onOpenTools = { navController.navigate(NexusRoute.TOOLS.route) },
                    onOpenModels = { navController.navigate(NexusRoute.MODELS.route) },
                    onOpenDiagnostics = {
                        limitsSnapshot = app.limitsDetector.detect()
                        navController.navigate(NexusRoute.DIAGNOSTICS.route)
                    },
                    onOpenLiveTask = { navController.navigate(NexusRoute.LIVE_TASK.route) },
                    onRequestMicPermission = {
                        runtimePermLauncher.launch(Manifest.permission.RECORD_AUDIO)
                    },
                )
            }
            composable(NexusRoute.LIVE_TASK.route) {
                LiveTaskScreen(
                    agentLoop = app.agentLoop,
                    checkpoints = checkpoints,
                    emergencyStopped = emergencyStopped,
                    lastStopReason = lastStopReason,
                )
            }
            composable(NexusRoute.TOOLS.route) {
                ToolsScreen(
                    tools = app.toolRegistry.allDefinitions(),
                    settings = settings,
                    actionPipeline = app.actionPipeline,
                    permissionInspector = app.permissionInspector,
                )
            }
            composable(NexusRoute.PERMISSIONS.route) {
                PermissionCenterScreen(
                    permissions = permissionsSnapshot,
                    onOpenSettings = { id ->
                        runCatching { app.startActivity(app.permissionInspector.buildSettingsIntent(id)) }
                    },
                    onRequestRuntime = { id ->
                        val perm = when (id) {
                            "RECORD_AUDIO" -> Manifest.permission.RECORD_AUDIO
                            "CAMERA" -> Manifest.permission.CAMERA
                            "CALL_PHONE" -> Manifest.permission.CALL_PHONE
                            "READ_CONTACTS" -> Manifest.permission.READ_CONTACTS
                            "READ_SMS" -> Manifest.permission.READ_SMS
                            "POST_NOTIFICATIONS" -> if (Build.VERSION.SDK_INT >= 33) Manifest.permission.POST_NOTIFICATIONS else null
                            else -> null
                        }
                        if (perm != null) runtimePermLauncher.launch(perm)
                    },
                    onRefresh = { permissionsSnapshot = app.permissionInspector.inspectAll() },
                )
            }
            composable(NexusRoute.HISTORY.route) {
                HistoryScreen(
                    logs = logs,
                    onClear = { scope.launch { app.database.actionLogDao().clearAll() } },
                )
            }
            composable(NexusRoute.SETTINGS.route) {
                SettingsScreen(
                    settings = settings,
                    onSelectAutonomy = { level -> scope.launch { app.preferences.setAutonomyLevel(level) } },
                    onToggleSpeakReplies = { enabled -> scope.launch { app.preferences.setSpeakReplies(enabled) } },
                    onOpenTools = { navController.navigate(NexusRoute.TOOLS.route) },
                    onOpenMemory = { navController.navigate(NexusRoute.MEMORY.route) },
                    onOpenSkills = { navController.navigate(NexusRoute.SKILLS.route) },
                    onOpenModels = { navController.navigate(NexusRoute.MODELS.route) },
                    onOpenDiagnostics = {
                        limitsSnapshot = app.limitsDetector.detect()
                        navController.navigate(NexusRoute.DIAGNOSTICS.route)
                    },
                )
            }
            composable(NexusRoute.MEMORY.route) {
                MemoryScreen(memories = memories, memoryDao = app.database.memoryDao())
            }
            composable(NexusRoute.SKILLS.route) {
                SkillsRoutinesScreen(
                    skills = skills,
                    routines = routines,
                    reminders = reminders,
                    skillDao = app.database.skillDao(),
                    routineDao = app.database.routineDao(),
                    reminderDao = app.database.reminderDao(),
                    reminderScheduler = app.reminderScheduler,
                    skillRunner = app.skillRunner,
                    settings = settings,
                    permissionInspector = app.permissionInspector,
                )
            }
            composable(NexusRoute.MODELS.route) {
                ModelsAndVisionScreen(
                    settings = settings,
                    preferences = app.preferences,
                    localGemma = app.localGemma,
                    sentryMonitor = app.sentryMonitor,
                    cameraVision = app.cameraVision,
                    onPickModelFile = { modelPickerLauncher.launch(arrayOf("*/*")) },
                )
            }
            composable(NexusRoute.DIAGNOSTICS.route) {
                DiagnosticsScreen(
                    notices = limitsSnapshot,
                    toolCount = app.toolRegistry.allDefinitions().size,
                    blockedAppCount = PrivacyBlocklist.blockedPackageCount(),
                )
            }
        }
    }

    if (activeConfirmation != null) {
        NexusConfirmationDialog(request = activeConfirmation!!)
    }
}
