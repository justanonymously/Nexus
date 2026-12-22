import { Component, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BatteryCharging,
  Bell,
  Brain,
  Eye,
  Hand,
  Home,
  LayoutGrid,
  Settings,
  ShieldAlert,
  Workflow,
  X,
} from 'lucide-react';
import { AppControlView } from './components/AppControlView';
import { AppLockModal } from './components/AppLockModal';
import { BackendAuthModal } from './components/BackendAuthModal';
import { BrainDumpModal } from './components/BrainDumpModal';
import { CodeBlackOverlay } from './components/CodeBlackOverlay';
import { ControlHubView } from './components/ControlHubView';
import { CustomizationStudio } from './components/CustomizationStudio';
import { DeveloperConsole } from './components/DeveloperConsole';
import { DeveloperModeView } from './components/DeveloperModeView';
import { DEFAULT_APP_VERSION } from './modules/developer/developerProgressStore';
import { checkAndReconcileAfterUpdate } from './modules/developer/updateContinuityManager';
import type { UpdateRestorationReport } from './modules/developer/developerTypes';
import { HeaderBar } from './components/HeaderBar';
import { HomeView } from './components/HomeView';
import { MacrosView } from './components/MacrosView';
import { MemoryView } from './components/MemoryView';
import { RoutingConsentModal } from './components/RoutingConsentModal';
import { SafetyConfirmModal } from './components/SafetyConfirmModal';
import { SchedulesView } from './components/SchedulesView';
import { SettingsView } from './components/SettingsView';
import { SkillsView } from './components/SkillsView';
import { VisionView } from './components/VisionView';
import {
  getActivityStatsSnapshot,
  recordActivityEvent,
  subscribeActivityStats,
  type ActivityStatsSnapshot,
} from './core/activityStore';
import {
  createLogEntry,
  fetchServerStatus,
  probeDeviceTelemetry,
  probePermissions,
} from './core/diagnostics';
import {
  apiUrl,
  cancelNativeAlarm,
  hasNativeRuntimePermission,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  isNativeOverlayRunning,
  launchNativeAppByName,
  openNativeAccessibilitySettings,
  openNotificationListenerSettingsNative,
  openStorageManageSettingsNative,
  openUsageStatsSettingsNative,
  requestNativeOverlayPermission,
  requestNativeRuntimePermission,
  requestNativeWriteSettingsPermission,
  scheduleNativeAlarm,
  setLiveMonitorEnabledNative,
  stopSentryModeNative,
  subscribeBridgeErrors,
  subscribeNativeEvents,
  updateNativeOverlayAgentState,
  type BridgeErrorEvent,
} from './core/nativeBridge';
import {
  getApiAuthHeaders,
  getBackendAuthSnapshot,
  handleBackendUnauthorized,
  refreshBackendAuthStatus,
  subscribeBackendAuth,
  type BackendAuthSnapshot,
} from './core/apiAuth';
import { attachNativeEventTimelineObserver } from './modules/native/nativeCommandLayer';
import {
  applyThemeVariables,
  loadSettings,
  resetSettings,
  saveSettings,
} from './core/settingsStore';
import {
  loadSavedBackgrounds,
  subscribeBackgroundsUpdated,
  type SavedBackgroundPhoto,
} from './core/backgroundStore';
import type {
  AirGestureEventData,
  AssistantState,
  AutomationRoutine,
  ChargingTelemetry,
  DeviceTelemetry,
  DiagnosticLogEntry,
  GeminiModelId,
  HybridRoutingMode,
  LiveMonitorConfig,
  LiveMonitorLogEntry,
  MemoryCategory,
  MemoryEntry,
  NavSection,
  NexusProfile,
  NexusSettings,
  PermissionSnapshot,
  RepeatRule,
  RoutineExecutionLog,
  ScheduleReminder,
  ScreenDump,
  SentryBreachEventData,
  SystemStatusResponse,
} from './core/types';
import {
  isLocalGemmaModelId,
  streamGeminiChat,
  streamLocalGemmaChat,
} from './modules/ai/aiService';
import { analyzeMultimodalWithNexus } from './modules/vision/visionService';
import { loadUserRoutingPreferences } from './modules/ai/router/routingPreferencesStore';
import { defaultLocalGemmaBridge } from './modules/ai/providers/localGemmaBridge';
import type { LocalGemmaStatus } from './modules/ai/providers/localGemmaTypes';
import {
  evaluateHybridRoute,
  type HybridProviderId,
  type HybridRoutingDecision,
} from './modules/ai/router/hybridRouter';
import {
  buildProfileContextString,
  executeMonitorDecision,
  loadLiveMonitorConfig,
  loadNexusProfile,
  requestMonitorStep,
  runLocalFastMonitorRules,
  saveLiveMonitorConfig,
  saveNexusProfile,
} from './modules/ai/nexusAdvancedService';
import {
  convertAgentLogsToMacroSteps,
  runScreenAgentLoop,
  stopActiveAgent,
  subscribeAgentState,
  type AgentRunState,
} from './modules/agent/screenAgentEngine';
import {
  executeHardwareSkill,
  executeMapsSkill,
  executeRobloxSkill,
  executeSpotifySkill,
  executeYouTubeSkill,
} from './modules/skills/skillsRegistry';
import { createMacro } from './modules/automation/macroService';
import {
  detectSensitiveAction,
  evaluateTrustDecision,
  isAppLockConfigured,
  loadAppLockSettings,
  migrateLegacyAppLockIfNeeded,
  recordAuditLog,
  type AppLockSettings,
  type PendingCriticalAction,
} from './modules/safety/safetyGuardrails';
import { isWithinQuietHours, resolveModelForTask } from './modules/ai/modelManager';
import { recordTimelineEvent } from './modules/timeline/timelineStore';
import {
  applyRevisedPlanToStore,
  getActiveTaskPlan,
  getDefaultPlannerContext,
  loadTaskPlans,
  saveTaskPlans,
  setActiveTaskPlanId,
} from './modules/planner/taskPlannerService';
import { intelligenceCore } from './modules/intelligence/intelligenceCore';
import {
  buildIntegratedTaskPlan,
  buildTaskContextIntelligence,
  cancelOrchestratedTask,
  executeUnifiedGoal,
  getStage10ReliabilitySummary,
  listOrchestratedTasks,
  recoverStage8PersistentTasks,
  routeUserTurn,
  speakOrchestratedOutcome,
  subscribeOrchestratedTasks,
  suspendStage8TasksForBackground,
  type OrchestratedTaskSnapshot,
} from './modules/nmai/nexusOrchestrator';
import { registerBackgroundLifecycleHandlers } from './modules/autonomous/backgroundAgentBridge';
import type {
  ModelExecutionPort,
  RoutingComplexity,
} from './modules/intelligence/intelligenceTypes';
import type { RoutingCategory } from './modules/ai/router/routingTypes';
import type { TaskPlan } from './modules/planner/taskPlannerTypes';
import {
  cancelExecution,
  getLatestRunForPlan,
  pauseExecution,
  recoverInterruptedRuns,
  resolveStepApproval,
  resumeExecution,
  startPlanExecution,
  subscribeExecutionRuns,
} from './modules/planner/agentExecutionService';
import type { ExecutionRunSnapshot } from './modules/planner/executionTypes';
import {
  appendConversationMessage,
  clearAllConversations,
  createConversationSession,
  deleteConversationSession,
  getOrCreateActiveConversation,
  listConversationSessions,
  switchActiveConversation,
  updateConversationMessage,
  updateSessionMeta,
} from './modules/conversation/conversationStore';
import {
  detectAssistantPendingQuestion,
  resolveContextualReply,
} from './modules/conversation/contextResolver';
import type {
  ConversationMessage,
  ConversationSession,
  ConversationStorageBackend,
} from './modules/conversation/conversationTypes';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useServerHealth } from './hooks/useServerHealth';
import {
  loadCustomShortcuts,
  saveCustomShortcuts,
  type AppShortcut,
} from './modules/android/phoneControlService';
import {
  loadRoutineLogs,
  loadRoutines,
  saveRoutineLogs,
  saveRoutines,
} from './modules/automation/automationService';
import {
  buildKnowledgeGraphFromMemories,
  buildMemoryContextForAI,
  clearKnowledgeGraphCache,
  extractMemoriesFromTurn,
  ingestExtractedMemories,
  loadMemories,
  persistAllMemories,
  retrieveMemoriesForTask,
  setWorkingMemoryItem,
} from './modules/memory/memoryService';
import {
  computeNextOccurrence,
  createReminder,
  findDueReminders,
  loadReminders,
  saveReminders,
  sortReminders,
} from './modules/schedules/scheduleService';
import {
  initSchedulerService,
  stopSchedulerService,
} from './modules/scheduler/schedulerService';
import {
  getCurrentVoiceEnergy,
  getVoicePlaybackState,
  isSpeechRecognitionSupported,
  pauseSpeaking,
  resumeSpeaking,
  speakText,
  startPushToTalk,
  stopSpeaking,
  subscribeVoicePlaybackState,
  unlockAudioPlayback,
  type PushToTalkSession,
  type VoicePlaybackSnapshot,
} from './modules/voice/voiceService';
import {
  resolveResponseVoiceLocale,
  resolveSpeechLocale,
} from './modules/voice/voiceLanguage';
import { analyzeVoiceTurn } from './modules/voice/voiceCommandEngine';
import {
  voiceSessionManager,
  type VoiceSessionSnapshot,
} from './modules/voice/voiceSessionManager';

type SecondaryView =
  | 'schedules'
  | 'vision'
  | 'appcontrol'
  | 'console'
  | 'studio'
  | 'hub'
  | 'developer'
  | null;

const NAV_ITEMS: {
  id: 'home' | 'skills' | 'macros' | 'memory' | 'settings';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'skills', label: 'Skills', icon: LayoutGrid },
  { id: 'macros', label: 'Macros', icon: Workflow },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'settings', label: 'Settings', icon: Settings },
];

class ViewErrorBoundary extends Component<
  { viewKey: string; onResetView: () => void; children: ReactNode },
  { errorMessage: string | null }
> {
  state = { errorMessage: null as string | null };

  static getDerivedStateFromError(error: Error) {
    return { errorMessage: error?.message || 'Unexpected UI error.' };
  }

  componentDidUpdate(prevProps: { viewKey: string }) {
    if (prevProps.viewKey !== this.props.viewKey && this.state.errorMessage) {
      this.setState({ errorMessage: null });
    }
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div className="nexus-panel rounded-2xl p-5 space-y-3 text-xs text-red-200 border border-red-400/35">
          <p className="font-display text-sm font-semibold text-red-100">
            View failed to render
          </p>
          <p className="text-red-200/90">{this.state.errorMessage}</p>
          <button
            type="button"
            onClick={() => {
              this.setState({ errorMessage: null });
              this.props.onResetView();
            }}
            className="min-h-[40px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950"
          >
            Return to Dashboard
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const isOnline = useOnlineStatus();
  const serverHealth = useServerHealth();
  const [activeNav, setActiveNav] = useState<'home' | 'skills' | 'macros' | 'memory' | 'settings'>('home');
  const [skillsInitialCategory, setSkillsInitialCategory] = useState<string>('entertainment');
  const [secondaryView, setSecondaryView] = useState<SecondaryView>(null);
  const [updateRestorationReport, setUpdateRestorationReport] =
    useState<UpdateRestorationReport | null>(null);
  const didRunContinuityCheckRef = useRef(false);
  const [coreState, setCoreState] = useState<AssistantState>('idle');
  const [settings, setSettings] = useState<NexusSettings>(() => loadSettings());

  useEffect(() => {
    if (didRunContinuityCheckRef.current) return;
    didRunContinuityCheckRef.current = true;
    const { report, restoredSettingsPartial } = checkAndReconcileAfterUpdate(
      DEFAULT_APP_VERSION,
      settings
    );
    setUpdateRestorationReport(report);
    if (Object.keys(restoredSettingsPartial).length > 0) {
      setSettings((prev) => {
        const merged = { ...prev, ...restoredSettingsPartial };
        saveSettings(merged);
        applyThemeVariables(merged);
        return merged;
      });
    }
  }, [settings]);
  const [savedBackgrounds, setSavedBackgrounds] = useState<SavedBackgroundPhoto[]>([]);

  // App Lock on open & resume
  const [lockSettings, setLockSettings] = useState<AppLockSettings>(() => loadAppLockSettings());
  const [isUnlocked, setIsUnlocked] = useState<boolean>(() => !isAppLockConfigured(loadAppLockSettings()));
  const [backendAuth, setBackendAuth] = useState<BackendAuthSnapshot>(() => getBackendAuthSnapshot());

  // Safety Confirmation Modal
  const [pendingSafetyAction, setPendingSafetyAction] = useState<PendingCriticalAction | null>(null);

  // Native Bridge Error Banner
  const [bridgeErrorBanner, setBridgeErrorBanner] = useState<BridgeErrorEvent | null>(null);

  // Live Agent State
  const [agentState, setAgentState] = useState<AgentRunState>({
    isActive: false,
    goal: '',
    currentStep: 0,
    maxSteps: 25,
    status: 'idle',
    logs: [],
  });
  const [activeTaskPlan, setActiveTaskPlan] = useState<TaskPlan | null>(() => getActiveTaskPlan());
  const [isPlanningTask, setIsPlanningTask] = useState(false);
  const [activeExecutionRun, setActiveExecutionRun] = useState<ExecutionRunSnapshot | null>(() => {
    const recovered = recoverInterruptedRuns();
    const activePlan = getActiveTaskPlan();
    return activePlan ? recovered.find((r) => r.planId === activePlan.id) ?? null : null;
  });
  const activeExecutionRunRef = useRef<ExecutionRunSnapshot | null>(activeExecutionRun);
  const [activeOrchestratedTask, setActiveOrchestratedTask] =
    useState<OrchestratedTaskSnapshot | null>(() => {
      const tasks = listOrchestratedTasks();
      return (
        tasks.find(
          (t) => t.status === 'running' || t.status === 'awaiting_approval' || t.status === 'paused'
        ) ?? null
      );
    });
  const overlayHudWasRunningRef = useRef(false);

  // Phase 5.3: Hybrid Local/Cloud Model Routing state
  const [localGemmaStatus, setLocalGemmaStatus] = useState<LocalGemmaStatus>(() =>
    defaultLocalGemmaBridge.getStatus()
  );
  const [lastRoutingDecision, setLastRoutingDecision] = useState<HybridRoutingDecision | null>(null);
  const [pendingRoutingPrompt, setPendingRoutingPrompt] = useState<{
    cmd: string;
    decision: HybridRoutingDecision;
    opts?: { source?: 'text' | 'voice'; clientRequestId?: string; skipUserLog?: boolean };
  } | null>(null);

  useEffect(() => {
    initSchedulerService();
    recoverStage8PersistentTasks();
    const unsubLifecycle = registerBackgroundLifecycleHandlers({
      onBeforeSuspend: () => {
        void suspendStage8TasksForBackground();
      },
      onForegroundResume: () => {
        recoverStage8PersistentTasks();
      },
    });
    const unsubNativeTimeline = attachNativeEventTimelineObserver();

    // Migrate legacy plaintext PINs safely without locking out user & refresh backend auth status
    void migrateLegacyAppLockIfNeeded().then(({ settings: migratedLock }) => {
      setLockSettings(migratedLock);
    });
    void refreshBackendAuthStatus();
    const unsubBackendAuth = subscribeBackendAuth(setBackendAuth);
    const unsubLocalGemma = defaultLocalGemmaBridge.subscribeState(setLocalGemmaStatus);
    const handleAppLockUpdated = () => {
      setLockSettings(loadAppLockSettings());
    };
    window.addEventListener('nexus-applock-updated', handleAppLockUpdated);

    const lockIfRequiredOnResume = () => {
      const latest = loadAppLockSettings();
      if (latest.requireOnResume && isAppLockConfigured(latest)) {
        setIsUnlocked(false);
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        lockIfRequiredOnResume();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const unsubNativeLockLifecycle = subscribeNativeEvents((eventType, data) => {
      if (eventType === 'app_lifecycle') {
        if (data.state === 'paused' || data.state === 'background') {
          lockIfRequiredOnResume();
          void suspendStage8TasksForBackground();
        } else if (data.state === 'resumed' || data.state === 'foreground') {
          recoverStage8PersistentTasks();
        }
      }
    });

    return () => {
      stopSchedulerService();
      unsubLifecycle();
      unsubNativeTimeline();
      unsubBackendAuth();
      unsubLocalGemma();
      window.removeEventListener('nexus-applock-updated', handleAppLockUpdated);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubNativeLockLifecycle();
    };
  }, []);

  useEffect(() => {
    activeExecutionRunRef.current = activeExecutionRun;
  }, [activeExecutionRun]);

  useEffect(() => {
    return subscribeExecutionRuns((runs) => {
      setActiveExecutionRun((prev) => {
        const planId = activeTaskPlan?.id ?? prev?.planId;
        if (!planId) return runs[0] ?? null;
        return runs.find((r) => r.planId === planId) ?? prev;
      });
    });
  }, [activeTaskPlan?.id]);

  useEffect(() => {
    return subscribeOrchestratedTasks((tasks) => {
      const active =
        tasks.find(
          (t) => t.status === 'running' || t.status === 'awaiting_approval' || t.status === 'paused'
        ) ?? null;
      setActiveOrchestratedTask(active);
    });
  }, []);

  // Broadcast live Screen Agent, Orchestrated Task, and Planner Execution state to Android Floating HUD
  useEffect(() => {
    if (!isNativeOverlayRunning()) {
      overlayHudWasRunningRef.current = false;
      return;
    }

    if (agentState.isActive) {
      const latestLog = agentState.logs[agentState.logs.length - 1];
      const actionLabel = latestLog
        ? `${latestLog.action}${latestLog.target ? `: ${latestLog.target}` : ''}`
        : agentState.status === 'paused'
          ? 'Paused'
          : 'Executing screen step';
      overlayHudWasRunningRef.current = true;
      updateNativeOverlayAgentState(
        agentState.goal || 'Screen Agent',
        actionLabel,
        agentState.currentStep,
        agentState.maxSteps || 25,
        true
      );
      return;
    }

    if (
      activeOrchestratedTask &&
      (activeOrchestratedTask.status === 'running' ||
        activeOrchestratedTask.status === 'awaiting_approval' ||
        activeOrchestratedTask.status === 'paused')
    ) {
      const completed =
        activeOrchestratedTask.verifiedCount +
        activeOrchestratedTask.unconfirmedCount +
        activeOrchestratedTask.failedCount;
      const actionLabel =
        activeOrchestratedTask.status === 'awaiting_approval'
          ? `Approval: ${activeOrchestratedTask.pendingApprovalLabel ?? 'Pending step'}`
          : activeOrchestratedTask.status === 'paused'
            ? 'Paused'
            : activeOrchestratedTask.summary || 'Executing goal';
      overlayHudWasRunningRef.current = true;
      updateNativeOverlayAgentState(
        activeOrchestratedTask.requestText || 'NEXUS Orchestrator',
        actionLabel,
        completed,
        Math.max(1, activeOrchestratedTask.totalSteps),
        true
      );
      return;
    }

    if (
      activeExecutionRun &&
      (activeExecutionRun.status === 'running' ||
        activeExecutionRun.status === 'awaiting_approval' ||
        activeExecutionRun.status === 'paused')
    ) {
      const activeStepId =
        activeExecutionRun.pendingApprovalStepId ?? activeExecutionRun.currentStepIds[0];
      const activeStep = activeStepId ? activeExecutionRun.stepStates[activeStepId] : undefined;
      const actionLabel =
        activeExecutionRun.status === 'awaiting_approval'
          ? `Approval: ${activeStep?.objective ?? 'Confirm step'}`
          : activeStep?.objective ?? activeExecutionRun.status;
      overlayHudWasRunningRef.current = true;
      updateNativeOverlayAgentState(
        activeExecutionRun.planObjective || 'Task Plan',
        actionLabel,
        activeExecutionRun.completedCount,
        Math.max(1, activeExecutionRun.totalSteps),
        true
      );
      return;
    }

    if (overlayHudWasRunningRef.current) {
      overlayHudWasRunningRef.current = false;
      updateNativeOverlayAgentState('NEXUS Ready', 'Standing by', 0, 25, false);
    }
  }, [agentState, activeOrchestratedTask, activeExecutionRun]);

  // Real Activity Stats
  const [activityStats, setActivityStats] = useState<ActivityStatsSnapshot>(() =>
    getActivityStatsSnapshot(7)
  );

  // Voice Controls State (Phase 4.9)
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [lastAssistantReply, setLastAssistantReply] = useState<string | null>(null);
  const [voicePlayback, setVoicePlayback] = useState<VoicePlaybackSnapshot>(() =>
    getVoicePlaybackState()
  );
  const [voiceSession, setVoiceSession] = useState<VoiceSessionSnapshot>(() =>
    voiceSessionManager.getSnapshot()
  );
  const pttSessionRef = useRef<PushToTalkSession | null>(null);
  const autoRearmTimerRef = useRef<number | null>(null);
  const lastInputSourceRef = useRef<'text' | 'voice'>('text');
  const handleToggleMicRef = useRef<() => void>(() => {});

  // Stage 4: Shortcuts
  const [customShortcuts, setCustomShortcuts] = useState<AppShortcut[]>(() =>
    loadCustomShortcuts()
  );

  // Stage 5: Local Memory Vault
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [memoryBackend, setMemoryBackend] = useState<'IndexedDB' | 'localStorage'>(
    'IndexedDB'
  );
  const memoryContext = useMemo(
    () => buildMemoryContextForAI(memories),
    [memories]
  );

  // Stage 6: Schedules & Automation
  const [reminders, setReminders] = useState<ScheduleReminder[]>(() =>
    loadReminders()
  );
  const [dueAlerts, setDueAlerts] = useState<ScheduleReminder[]>([]);
  const [routines, setRoutines] = useState<AutomationRoutine[]>(() =>
    loadRoutines()
  );
  const [routineLogs, setRoutineLogs] = useState<RoutineExecutionLog[]>(() =>
    loadRoutineLogs()
  );
  const [notifPermission, setNotifPermission] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported'
  );

  const [telemetry, setTelemetry] = useState<DeviceTelemetry | null>(null);
  const [permissions, setPermissions] = useState<PermissionSnapshot[]>([]);
  const [serverStatus, setServerStatus] = useState<SystemStatusResponse | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [logs, setLogs] = useState<DiagnosticLogEntry[]>(() => [
    createLogEntry(
      'info',
      'NEXUS',
      'NEXUS Core active: AI, Voice, Skills, Autonomous Agent, Macros, Safety Guardrails & Memory initialized.'
    ),
  ]);

  const [nexusProfile, setNexusProfile] = useState<NexusProfile>(() => loadNexusProfile());
  const [liveMonitorConfig, setLiveMonitorConfig] = useState<LiveMonitorConfig>(() =>
    loadLiveMonitorConfig()
  );
  const [liveMonitorLogs, setLiveMonitorLogs] = useState<LiveMonitorLogEntry[]>([]);
  const [liveMonitorLastApp, setLiveMonitorLastApp] = useState<string>('');
  const liveMonitorConfigRef = useRef<LiveMonitorConfig>(liveMonitorConfig);
  const monitorBusyRef = useRef(false);
  const lastMonitorActionMsRef = useRef(0);
  const recentMonitorActionsRef = useRef<string[]>([]);

  const [codeBlackOpen, setCodeBlackOpen] = useState(false);
  const [brainDumpOpen, setBrainDumpOpen] = useState(false);
  const [brainDumpInitialText, setBrainDumpInitialText] = useState('');
  const [chargingBanner, setChargingBanner] = useState<ChargingTelemetry | null>(null);
  const [airGestureToast, setAirGestureToast] = useState<string | null>(null);
  const [sentryBreach, setSentryBreach] = useState<SentryBreachEventData | null>(null);
  const [commandHistory, setCommandHistory] = useState<{ role: string; text: string }[]>([]);
  // Phase 4.2.1: Persistent conversation session & transcript (IndexedDB)
  const [convSession, setConvSession] = useState<ConversationSession | null>(null);
  const [convSessions, setConvSessions] = useState<ConversationSession[]>([]);
  const [convMessages, setConvMessages] = useState<ConversationMessage[]>([]);
  const [convBackend, setConvBackend] = useState<ConversationStorageBackend>('IndexedDB');
  const [isConvStreaming, setIsConvStreaming] = useState(false);
  const convAbortRef = useRef<AbortController | null>(null);
  const convInFlightRef = useRef(false);
  const convSessionRef = useRef<ConversationSession | null>(null);
  const convMessagesRef = useRef<ConversationMessage[]>([]);

  useEffect(() => {
    convSessionRef.current = convSession;
  }, [convSession]);
  useEffect(() => {
    convMessagesRef.current = convMessages;
  }, [convMessages]);

  const appendLog = useCallback(
    (level: DiagnosticLogEntry['level'], source: string, message: string) => {
      setLogs((prev) => [createLogEntry(level, source, message), ...prev].slice(0, 80));
    },
    []
  );

  const refreshConversationSessions = useCallback(async () => {
    const all = await listConversationSessions();
    setConvSessions(all);
  }, []);

  const restoreActiveConversation = useCallback(async () => {
    try {
      const restored = await getOrCreateActiveConversation();
      setConvSession(restored.session);
      setConvMessages(restored.messages);
      setConvBackend(restored.backend);
      convSessionRef.current = restored.session;
      convMessagesRef.current = restored.messages;
      setCommandHistory(
        restored.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-20)
          .map((m) => ({ role: m.role === 'user' ? 'user' : 'nexus', text: m.text }))
      );
      await refreshConversationSessions();
      if (restored.recoveredCount > 0) {
        appendLog(
          'warn',
          'Conversation',
          `Recovered ${restored.recoveredCount} interrupted message(s) after restart.`
        );
      }
      const lastProv = [...restored.messages]
        .reverse()
        .find((m) => m.role === 'assistant' && typeof m.metadata?.provider === 'string')
        ?.metadata?.provider;
      if (lastProv === 'local-gemma' || lastProv === 'gemini') {
        setLastRoutingDecision((prev) =>
          prev
            ? prev
            : evaluateHybridRoute({
                message: 'Hello NEXUS',
                mode: settings.routingMode,
                preferredModel: settings.selectedModel,
                lastSessionProvider: lastProv,
                availability: {
                  local: localGemmaStatus,
                  internetOnline: isOnline,
                  cloudConfigured: serverStatus?.geminiKeyConfigured !== false,
                },
                privacy: {
                  isPrivateConversation: Boolean(restored.session?.isPrivate || settings.privateConversationMode),
                  shareMemoryWithAI: settings.shareMemoryWithAI,
                  allowCloudHistoryUpload: settings.allowCloudHistoryUpload,
                  requireCloudConsentOnFallback: settings.requireCloudConsentOnFallback,
                },
              })
        );
      }
    } catch {
      // Ignore unexpected storage error
    }
  }, [
    appendLog,
    isOnline,
    localGemmaStatus,
    refreshConversationSessions,
    serverStatus?.geminiKeyConfigured,
    settings.allowCloudHistoryUpload,
    settings.privateConversationMode,
    settings.requireCloudConsentOnFallback,
    settings.routingMode,
    settings.selectedModel,
    settings.shareMemoryWithAI,
  ]);

  useEffect(() => {
    void restoreActiveConversation();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !convInFlightRef.current) {
        void restoreActiveConversation();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
    };
  }, [restoreActiveConversation]);

  const recordTranscriptEvent = useCallback(
    async (
      entry: Omit<ConversationMessage, 'id' | 'conversationId' | 'timestamp' | 'redacted'> & {
        id?: string;
      }
    ): Promise<ConversationMessage | null> => {
      let active = convSessionRef.current;
      if (!active) {
        const init = await getOrCreateActiveConversation();
        active = init.session;
        setConvSession(active);
        convSessionRef.current = active;
      }
      const { message, duplicate } = await appendConversationMessage({
        ...entry,
        conversationId: active.id,
      });
      if (!duplicate) {
        setConvMessages((prev) => {
          if (prev.some((m) => m.id === message.id)) return prev;
          return [...prev, message];
        });
        if (message.role === 'user' || message.role === 'assistant') {
          setCommandHistory((prev) => [
            ...prev.slice(-19),
            { role: message.role === 'user' ? 'user' : 'nexus', text: message.text },
          ]);
        }
        await refreshConversationSessions();
      }
      return duplicate ? null : message;
    },
    [refreshConversationSessions]
  );

  const refreshProbes = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const [dev, perms, srv] = await Promise.all([
        probeDeviceTelemetry(),
        probePermissions(),
        fetchServerStatus(),
      ]);
      setTelemetry(dev);
      setPermissions(perms);
      setServerStatus(srv.data);
      setServerError(srv.error);
      if ('Notification' in window) {
        setNotifPermission(Notification.permission);
      }

      if (srv.error) {
        appendLog('warn', 'ServerProbe', `Backend check returned: ${srv.error}`);
      } else {
        appendLog('info', 'Diagnostics', 'Refreshed device telemetry and permission probes.');
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [appendLog]);

  useEffect(() => {
    applyThemeVariables(settings);
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    let active = true;
    const sync = () => {
      void loadSavedBackgrounds().then((list) => {
        if (active) setSavedBackgrounds(list);
      });
    };
    sync();
    const unsub = subscribeBackgroundsUpdated(sync);
    return () => {
      active = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    liveMonitorConfigRef.current = liveMonitorConfig;
    saveLiveMonitorConfig(liveMonitorConfig);
  }, [liveMonitorConfig]);

  useEffect(() => {
    saveCustomShortcuts(customShortcuts);
  }, [customShortcuts]);

  useEffect(() => {
    saveReminders(reminders);
  }, [reminders]);

  useEffect(() => {
    saveRoutines(routines);
  }, [routines]);

  useEffect(() => {
    saveRoutineLogs(routineLogs);
  }, [routineLogs]);

  useEffect(() => {
    void loadMemories().then(({ entries, backend }) => {
      setMemories(entries);
      setMemoryBackend(backend);
    });
  }, []);

  useEffect(() => {
    void refreshProbes();
  }, [refreshProbes]);

  useEffect(() => {
    const unsubAgent = subscribeAgentState((next) => {
      setAgentState(next);
      if (next.isActive) setCoreState('executing');
    });
    const unsubStats = subscribeActivityStats((snap) => setActivityStats(snap));
    const unsubErrors = subscribeBridgeErrors((errEvent) => {
      setBridgeErrorBanner(errEvent);
      appendLog('error', `Bridge:${errEvent.action}`, errEvent.message);
    });
    return () => {
      unsubAgent();
      unsubStats();
      unsubErrors();
    };
  }, [appendLog]);

  // Reflect offline state on the AI core when idle
  useEffect(() => {
    if (serverHealth.status === 'offline' && coreState === 'idle') {
      setCoreState('offline');
    } else if (serverHealth.status === 'online' && coreState === 'offline') {
      setCoreState('idle');
    }
  }, [serverHealth.status, coreState]);

  // Sample real voice energy for audio-reactive orb rings while listening/speaking
  useEffect(() => {
    if (!isListening && !isSpeaking) {
      setVoiceLevel(0);
      return;
    }
    const id = window.setInterval(() => {
      setVoiceLevel(getCurrentVoiceEnergy());
    }, 80);
    return () => window.clearInterval(id);
  }, [isListening, isSpeaking]);

  // Phase 4.9: Voice playback & session orchestration + lifecycle cleanup
  useEffect(() => {
    const unsubPlayback = subscribeVoicePlaybackState((snap) => {
      setVoicePlayback(snap);
      setIsSpeaking(snap.status === 'speaking' || snap.status === 'loading');
    });
    const unsubSession = voiceSessionManager.subscribe(setVoiceSession);

    const onVisibilityOrHide = () => {
      if (document.visibilityState === 'hidden') {
        if (autoRearmTimerRef.current) {
          window.clearTimeout(autoRearmTimerRef.current);
          autoRearmTimerRef.current = null;
        }
        voiceSessionManager.handleLifecyclePause();
        if (!voiceSessionManager.getSnapshot().listening) {
          pttSessionRef.current = null;
          setIsListening(false);
          setInterimTranscript('');
        }
      }
    };
    const onPageHide = () => {
      if (autoRearmTimerRef.current) {
        window.clearTimeout(autoRearmTimerRef.current);
        autoRearmTimerRef.current = null;
      }
      voiceSessionManager.handleLifecyclePause();
      if (!voiceSessionManager.getSnapshot().listening) {
        pttSessionRef.current = null;
        setIsListening(false);
        setInterimTranscript('');
      }
    };

    document.addEventListener('visibilitychange', onVisibilityOrHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      if (autoRearmTimerRef.current) {
        window.clearTimeout(autoRearmTimerRef.current);
        autoRearmTimerRef.current = null;
      }
      document.removeEventListener('visibilitychange', onVisibilityOrHide);
      window.removeEventListener('pagehide', onPageHide);
      unsubPlayback();
      unsubSession();
      voiceSessionManager.dispose();
    };
  }, []);

  useEffect(() => {
    voiceSessionManager.setConsentGranted(Boolean(settings.voiceConsentAccepted));
    voiceSessionManager.setAutoRearmArmed(
      Boolean(settings.voiceConsentAccepted && settings.continuousVoiceMode)
    );
    voiceSessionManager.setForegroundSessionActive(
      Boolean(
        settings.voiceConsentAccepted &&
          settings.continuousVoiceMode &&
          settings.foregroundVoiceSessionEnabled
      )
    );
  }, [
    settings.voiceConsentAccepted,
    settings.continuousVoiceMode,
    settings.foregroundVoiceSessionEnabled,
  ]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeNav, secondaryView]);

  // Native hardware, sensor & live screen monitor event listener
  useEffect(() => {
    let toastTimer: number | null = null;
    const appendMonitorLog = (
      pkg: string,
      action: string,
      reason: string,
      mode: LiveMonitorLogEntry['mode']
    ) => {
      const ts = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
      setLiveMonitorLogs((prev) =>
        [
          {
            id: `mon-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            timestamp: ts,
            packageName: pkg || 'unknown',
            action,
            reason,
            mode,
          },
          ...prev,
        ].slice(0, 30)
      );
    };

    const unsubscribe = subscribeNativeEvents((eventType, raw) => {
      if (eventType === 'power_connected') {
        const telemetryData = raw as unknown as ChargingTelemetry;
        setChargingBanner(telemetryData);
        appendLog(
          'info',
          'PowerHUD',
          `Charger connected: ${telemetryData.chargeType} · ${telemetryData.wattage}W (${telemetryData.batteryLevel}%)`
        );
      } else if (eventType === 'power_disconnected') {
        setChargingBanner(null);
        appendLog('info', 'PowerHUD', 'External power disconnected.');
      } else if (eventType === 'air_gesture') {
        const ev = raw as unknown as AirGestureEventData;
        const msg = `Air Gesture [${ev.gesture}] → ${ev.action}`;
        setAirGestureToast(msg);
        appendLog('info', 'AirGestures', msg);
        if (toastTimer) window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(() => setAirGestureToast(null), 3200);
      } else if (eventType === 'sentry_breach') {
        const breach = raw as unknown as SentryBreachEventData;
        setSentryBreach(breach);
        appendLog('warn', 'Sentry', `Unauthorized movement detected (Δ${breach.delta?.toFixed?.(2) ?? ''}).`);
      } else if (eventType === 'agent_emergency_stop') {
        stopActiveAgent('Stopped from Android Floating HUD.');
        const currentRun = activeExecutionRunRef.current;
        if (
          currentRun &&
          (currentRun.status === 'running' ||
            currentRun.status === 'awaiting_approval' ||
            currentRun.status === 'paused')
        ) {
          cancelExecution(currentRun.runId);
        }
        for (const task of listOrchestratedTasks()) {
          if (
            task.status === 'running' ||
            task.status === 'awaiting_approval' ||
            task.status === 'paused'
          ) {
            cancelOrchestratedTask(task.taskId);
          }
        }
        overlayHudWasRunningRef.current = false;
        if (isNativeOverlayRunning()) {
          updateNativeOverlayAgentState('NEXUS Ready', 'Emergency stop completed', 0, 25, false);
        }
        setCoreState('idle');
        recordTimelineEvent({
          category: 'agent',
          status: 'failure',
          title: 'Emergency STOP triggered',
          summary: 'Active execution halted from Android floating overlay HUD.',
          source: 'OverlayHUD',
        });
        appendLog('warn', 'OverlayHUD', 'Emergency STOP pressed: active agent and running tasks halted.');
      } else if (eventType === 'screen_monitor_tick') {
        const cfg = liveMonitorConfigRef.current;
        if (!cfg.enabled) return;
        const screen = raw as unknown as ScreenDump;
        const pkg = screen.packageName || '';
        setLiveMonitorLastApp(pkg);

        const now = Date.now();
        if (now - lastMonitorActionMsRef.current < 2200) return;

        // 1. Zero-latency local reflex rules (Skip Ad, Dismiss popup)
        const reflex = runLocalFastMonitorRules(
          screen,
          cfg.autoSkipAds,
          cfg.autoDismissPopups
        );
        if (reflex?.matched) {
          lastMonitorActionMsRef.current = now;
          recentMonitorActionsRef.current = [
            ...recentMonitorActionsRef.current.slice(-4),
            `${pkg}: ${reflex.reason}`,
          ];
          appendMonitorLog(pkg, reflex.action, reflex.reason, 'reflex');
          appendLog('info', 'LiveMonitor', `${pkg} -> ${reflex.reason}`);
          return;
        }

        // 2. AI Live Watch Directive evaluation (throttled & guarded against overlap)
        if (!cfg.directive.trim() || monitorBusyRef.current) return;
        if (now - lastMonitorActionMsRef.current < 3200) return;

        monitorBusyRef.current = true;
        void requestMonitorStep({
          directive: cfg.directive,
          recentActions: recentMonitorActionsRef.current,
          screenState: screen,
        })
          .then((decision) => {
            if (!liveMonitorConfigRef.current.enabled) return;
            if (decision.action === 'none') return;

            const result = executeMonitorDecision(decision);
            lastMonitorActionMsRef.current = Date.now();
            recentMonitorActionsRef.current = [
              ...recentMonitorActionsRef.current.slice(-4),
              `${pkg}: ${decision.action} (${decision.reason})`,
            ];
            appendMonitorLog(pkg, decision.action, decision.reason || result.label, 'ai');
            appendLog('info', 'LiveMonitor', `${pkg} [${decision.action}]: ${decision.reason}`);

            if (decision.action === 'speak' || cfg.speakAlerts) {
              speakText({
                text: decision.reason,
                language: settings.speechLanguage,
                rate: settings.ttsRate,
                pitch: settings.ttsPitch,
                ttsEngine: 'device-tts',
                geminiVoice: settings.geminiVoice,
                voiceProfile: settings.voiceProfile,
                selectedVoiceURI: settings.selectedVoiceURI,
                preferMale: true,
              });
            }
          })
          .catch(() => {
            // Silently ignore transient AI network ticks during live monitoring
          })
          .finally(() => {
            monitorBusyRef.current = false;
          });
      }
    });
    return () => {
      unsubscribe();
      if (toastTimer) window.clearTimeout(toastTimer);
    };
  }, [
    appendLog,
    settings.geminiVoice,
    settings.selectedVoiceURI,
    settings.speechLanguage,
    settings.ttsPitch,
    settings.ttsRate,
    settings.voiceProfile,
  ]);

  // Stage 6 live reminder checker (every 12 seconds while NEXUS is active)
  useEffect(() => {
    const checkDue = () => {
      setReminders((prev) => {
        const due = findDueReminders(prev, new Date());
        if (due.length === 0) return prev;

        setDueAlerts((current) => {
          const seen = new Set(current.map((a) => a.id));
          return [...due.filter((d) => !seen.has(d.id)), ...current];
        });

        const quietNow =
          !settings.proactiveEnabled ||
          isWithinQuietHours(new Date(), settings.quietHoursStart, settings.quietHoursEnd);

        for (const rem of due) {
          if (
            !quietNow &&
            'Notification' in window &&
            Notification.permission === 'granted'
          ) {
            try {
              new Notification(`${settings.assistantName || 'NEXUS'} Reminder: ${rem.title}`, {
                body: rem.note || 'Scheduled reminder is due now.',
                icon: '/pwa-192x192.png',
              });
            } catch {
              // Ignore notification errors in restricted contexts
            }
          }
          appendLog(
            'info',
            'Schedules',
            quietNow
              ? `Reminder queued silently (quiet hours / proactive muted): "${rem.title}"`
              : `Reminder due: "${rem.title}"`
          );
          recordTimelineEvent({
            category: 'automation',
            status: 'success',
            title: quietNow ? 'Reminder queued (quiet hours)' : 'Reminder triggered',
            summary: rem.title,
            source: 'Schedules',
            metadata: { quietHoursSuppressed: quietNow },
          });
        }

        if (settings.autoSpeakResponses && !quietNow) {
          const first = due[0];
          speakText({
            text: `Reminder due: ${first.title}.`,
            language: settings.speechLanguage,
            rate: settings.ttsRate,
            pitch: settings.ttsPitch,
            ttsEngine: settings.ttsEngine,
            geminiVoice: settings.geminiVoice,
            voiceProfile: settings.voiceProfile,
            selectedVoiceURI: settings.selectedVoiceURI,
            preferMale: settings.voiceProfile !== 'custom',
          });
        }

        const dueIds = new Set(due.map((d) => d.id));
        return prev.map((r) =>
          dueIds.has(r.id) ? { ...r, notifiedForDueAt: r.dueAt } : r
        );
      });
    };

    checkDue();
    const timer = window.setInterval(checkDue, 12_000);
    return () => window.clearInterval(timer);
  }, [
    appendLog,
    settings.assistantName,
    settings.autoSpeakResponses,
    settings.geminiVoice,
    settings.proactiveEnabled,
    settings.quietHoursEnd,
    settings.quietHoursStart,
    settings.selectedVoiceURI,
    settings.speechLanguage,
    settings.ttsEngine,
    settings.ttsPitch,
    settings.ttsRate,
    settings.voiceProfile,
  ]);

  const handleUpdateNexusProfile = (nextProfile: NexusProfile) => {
    setNexusProfile(nextProfile);
    saveNexusProfile(nextProfile);
    appendLog('info', 'SelfEvolution', 'Updated NEXUS evolving identity & protocols.');
  };

  const handleToggleLiveMonitor = (enabled: boolean, customDirective?: string): { ok: boolean; message: string } => {
    if (!isNativeAndroidApk()) {
      return { ok: false, message: 'Live Screen Monitoring requires the installed Android APK.' };
    }
    if (enabled && !isNativeAccessibilityEnabled()) {
      openNativeAccessibilitySettings();
      return {
        ok: false,
        message: 'Opened Android Accessibility Settings. Enable NEXUS Assistant Control to arm Live Screen Monitor.',
      };
    }
    const ok = setLiveMonitorEnabledNative(enabled);
    if (!ok && enabled) {
      return { ok: false, message: 'Could not activate native Accessibility Live Monitor.' };
    }
    setLiveMonitorConfig((prev) => ({
      ...prev,
      enabled,
      directive: customDirective?.trim() ? customDirective.trim() : prev.directive,
    }));
    const msg = enabled
      ? `Live Screen Monitor ACTIVE (${customDirective?.trim() || liveMonitorConfig.directive})`
      : 'Live Screen Monitor paused.';
    appendLog('info', 'LiveMonitor', msg);
    return { ok: true, message: msg };
  };

  const handleUpdateLiveMonitorConfig = (partial: Partial<LiveMonitorConfig>) => {
    setLiveMonitorConfig((prev) => ({ ...prev, ...partial }));
  };

  const handleUpdateSettings = (partial: Partial<NexusSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      if ('voiceListeningMode' in partial && !('continuousVoiceMode' in partial)) {
        next.continuousVoiceMode = partial.voiceListeningMode === 'auto';
      } else if ('continuousVoiceMode' in partial && !('voiceListeningMode' in partial)) {
        next.voiceListeningMode = partial.continuousVoiceMode ? 'auto' : 'manual';
      }
      if (partial.voiceConsentAccepted === false) {
        next.foregroundVoiceSessionEnabled = false;
        next.continuousVoiceMode = false;
        next.voiceListeningMode = 'manual';
      }
      return next;
    });
    appendLog('info', 'Settings', `Updated ${Object.keys(partial).join(', ')}.`);
  };

  const handleResetSettings = () => {
    const defaults = resetSettings();
    setSettings(defaults);
    appendLog('info', 'Settings', 'Restored default NEXUS settings.');
  };

  const handleAddCustomShortcut = (shortcut: AppShortcut) => {
    setCustomShortcuts((prev) => [shortcut, ...prev]);
  };

  const handleRemoveCustomShortcut = (id: string) => {
    setCustomShortcuts((prev) => prev.filter((item) => item.id !== id));
    appendLog('info', 'AppControl', 'Removed custom app shortcut.');
  };

  // Stage 5 / Phase 4.5 Memory handlers
  const handleAddMemory = (
    title: string,
    content: string,
    category: MemoryCategory,
    pinned = false,
    extras?: Partial<Pick<MemoryEntry, 'importance' | 'confidence' | 'factStatus' | 'expirationPolicy' | 'memoryLayer' | 'projectId'>>
  ) => {
    const report = ingestExtractedMemories(memories, [
      {
        title,
        content,
        category,
        pinned,
        source: 'user',
        importance: extras?.importance,
        confidence: extras?.confidence,
        factStatus: extras?.factStatus,
        expirationPolicy: extras?.expirationPolicy,
        memoryLayer: extras?.memoryLayer,
        projectId: extras?.projectId,
      },
    ]);
    if (report.blockedSensitive.length > 0) {
      appendLog('warn', 'MemoryPrivacy', report.blockedSensitive[0].reason);
      return;
    }
    setMemories(report.entries);
    void persistAllMemories(report.entries);
    if (report.preservedContradictions.length > 0) {
      appendLog('warn', 'Memory', 'Contradiction detected — both memories preserved for review.');
    }
    const created = report.accepted[0];
    recordTimelineEvent({
      category: 'memory',
      status: 'success',
      title: created ? 'Memory created' : 'Duplicate memory updated',
      summary: created ? `${created.category}: ${created.title}` : `Merged duplicate: ${title}`,
      source: 'MemoryVault',
      metadata: {
        memoryId: created?.id ?? null,
        category,
        pinned,
        conflictsFlagged: report.preservedContradictions.length,
      },
    });
  };

  const handleUpdateMemory = (updated: MemoryEntry) => {
    setMemories((prev) => {
      const next = prev.map((m) => (m.id === updated.id ? updated : m));
      buildKnowledgeGraphFromMemories(next);
      void persistAllMemories(next);
      return next;
    });
    recordTimelineEvent({
      category: 'memory',
      status: 'success',
      title: 'Memory updated',
      summary: `${updated.category}: ${updated.title}`,
      source: 'MemoryVault',
      metadata: { memoryId: updated.id, category: updated.category },
    });
  };

  const handleDeleteMemory = (id: string) => {
    setMemories((prev) => {
      const next = prev
        .filter((m) => m.id !== id)
        .map((m) => ({
          ...m,
          conflictsWithIds: m.conflictsWithIds?.filter((cid) => cid !== id),
          relatedIds: m.relatedIds?.filter((rid) => rid !== id),
        }));
      buildKnowledgeGraphFromMemories(next);
      void persistAllMemories(next);
      return next;
    });
    recordTimelineEvent({
      category: 'memory',
      status: 'success',
      title: 'Memory deleted',
      summary: `Removed record ${id}`,
      source: 'MemoryVault',
      metadata: { memoryId: id },
    });
  };

  const handleImportMemories = (imported: MemoryEntry[]) => {
    setMemories(() => {
      buildKnowledgeGraphFromMemories(imported);
      void persistAllMemories(imported);
      return imported;
    });
  };

  const handleClearMemories = () => {
    setMemories([]);
    clearKnowledgeGraphCache();
    void persistAllMemories([]);
    appendLog('warn', 'Memory', 'Cleared all local memory records.');
  };

  // Stage 6 Schedule handlers
  const handleAddReminder = (
    title: string,
    dueAt: string,
    repeat: RepeatRule,
    note = ''
  ) => {
    if (isNativeAndroidApk() && !hasNativeRuntimePermission('notifications')) {
      requestNativeRuntimePermission('notifications');
    }
    const item = createReminder({ title, dueAt, repeat, note });
    setReminders((prev) => sortReminders([item, ...prev]));
    scheduleNativeAlarm(item.id, item.title, item.note, item.dueAt);
    appendLog('info', 'Schedules', `Created reminder "${item.title}".`);
  };

  const handleToggleReminderComplete = (id: string) => {
    setDueAlerts((prev) => prev.filter((a) => a.id !== id));
    setReminders((prev) => {
      const next: ScheduleReminder[] = [];
      for (const rem of prev) {
        if (rem.id !== id) {
          next.push(rem);
          continue;
        }
        const nextOcc = !rem.completed
          ? computeNextOccurrence(rem.dueAt, rem.repeat)
          : null;
        if (nextOcc) {
          scheduleNativeAlarm(rem.id, rem.title, rem.note, nextOcc);
          next.push({
            ...rem,
            dueAt: nextOcc,
            completed: false,
            notifiedForDueAt: undefined,
          });
        } else {
          cancelNativeAlarm(rem.id);
          next.push({ ...rem, completed: !rem.completed });
        }
      }
      return sortReminders(next);
    });
  };

  const handleSnoozeReminder = (id: string, minutes: number) => {
    setDueAlerts((prev) => prev.filter((a) => a.id !== id));
    const snoozedDue = new Date(Date.now() + minutes * 60_000).toISOString();
    setReminders((prev) =>
      sortReminders(
        prev.map((r) => {
          if (r.id !== id) return r;
          scheduleNativeAlarm(r.id, r.title, r.note, snoozedDue);
          return { ...r, dueAt: snoozedDue, notifiedForDueAt: undefined };
        })
      )
    );
    appendLog('info', 'Schedules', `Snoozed reminder by ${minutes} minutes.`);
  };

  const handleDeleteReminder = (id: string) => {
    cancelNativeAlarm(id);
    setDueAlerts((prev) => prev.filter((a) => a.id !== id));
    setReminders((prev) => prev.filter((r) => r.id !== id));
  };

  const handleClearCompletedReminders = () => {
    setReminders((prev) => prev.filter((r) => !r.completed));
  };

  // Stage 6 Automation handlers
  const handleAddRoutine = (routine: AutomationRoutine) => {
    setRoutines((prev) => [routine, ...prev]);
  };

  const handleDeleteRoutine = (id: string) => {
    setRoutines((prev) => prev.filter((r) => r.id !== id));
  };

  const handleRecordRoutineRun = (routineId: string, log: RoutineExecutionLog) => {
    setRoutines((prev) =>
      prev.map((r) =>
        r.id === routineId ? { ...r, lastRunAt: log.timestamp } : r
      )
    );
    setRoutineLogs((prev) => [log, ...prev].slice(0, 30));
  };

  const handleNavigate = (section: NavSection, skillsTab?: string) => {
    setSecondaryView(null);
    if (section === 'skills' || section === 'macros' || section === 'memory' || section === 'settings' || section === 'home') {
      setActiveNav(section);
      if (section === 'skills' && skillsTab) {
        setSkillsInitialCategory(skillsTab);
      }
      return;
    }
    if (section === 'dashboard') setActiveNav('home');
    else if (section === 'phone') setSecondaryView('appcontrol');
    else if (section === 'console') setSecondaryView('console');
    else setActiveNav('skills');
  };

  const speakConfirmation = useCallback(
    (text: string) => {
      setLastAssistantReply(text);
      const sessionSnap = voiceSessionManager.getSnapshot();
      if (lastInputSourceRef.current === 'voice') {
        voiceSessionManager.recordTurn({
          role: 'assistant',
          text,
          language: sessionSnap.detectedLanguage,
          backend: 'tts',
        });
      }
      if (!settings.autoSpeakResponses) return;
      unlockAudioPlayback();
      const targetLocale = resolveResponseVoiceLocale(
        settings.voiceLanguageMode ?? 'auto',
        text,
        sessionSnap.detectedLanguage
      );
      speakText({
        text,
        language: targetLocale || settings.speechLanguage,
        rate: settings.ttsRate,
        pitch: settings.ttsPitch,
        volume: settings.ttsVolume ?? 1.0,
        ttsEngine: settings.ttsEngine,
        geminiVoice: settings.geminiVoice,
        voiceProfile: settings.voiceProfile,
        selectedVoiceURI: settings.selectedVoiceURI,
        preferMale: settings.voiceProfile !== 'custom',
        onStart: () => {
          setIsSpeaking(true);
          setCoreState('speaking');
        },
        onEnd: () => {
          setIsSpeaking(false);
          setCoreState((prev) => (prev === 'speaking' ? 'idle' : prev));
          if (
            lastInputSourceRef.current === 'voice' &&
            voiceSessionManager.canAutoRearmAfterSpeech()
          ) {
            if (autoRearmTimerRef.current) {
              window.clearTimeout(autoRearmTimerRef.current);
            }
            autoRearmTimerRef.current = window.setTimeout(() => {
              autoRearmTimerRef.current = null;
              if (voiceSessionManager.canAutoRearmAfterSpeech()) {
                handleToggleMicRef.current();
              }
            }, 280);
          }
        },
        onError: () => {
          setIsSpeaking(false);
          setCoreState((prev) => (prev === 'speaking' ? 'idle' : prev));
        },
      });
    },
    [settings]
  );

  const handleRunAutonomousGoal = useCallback(
    (goal: string) => {
      if (serverHealth.status === 'offline') {
        const msg = 'Screen Agent requires the backend AI server. Check Settings → AI & Backend.';
        setCoreState('offline');
        setLastAssistantReply(msg);
        appendLog('warn', 'ScreenAgent', msg);
        return;
      }
      setCoreState('executing');
      recordActivityEvent('interaction');
      const cloudModel: GeminiModelId = isLocalGemmaModelId(settings.selectedModel)
        ? 'gemini-3.5-flash-lite'
        : settings.selectedModel;
      void runScreenAgentLoop({
        goal,
        model: cloudModel,
        maxSteps: 25,
      }).then((res) => {
        setCoreState(res.completed ? 'success' : 'error');
        appendLog(res.completed ? 'info' : 'warn', 'ScreenAgent', res.summary);
        speakConfirmation(res.summary);
      });
    },
    [appendLog, serverHealth.status, settings.selectedModel, speakConfirmation]
  );

  const executeQuickCommandCore = useCallback(
    async (
      raw: string,
      opts?: {
        source?: 'text' | 'voice';
        clientRequestId?: string;
        skipUserLog?: boolean;
        userApprovedCloudForRequest?: boolean;
        userApprovedLocalHistoryUpload?: boolean;
        userApprovedMemoryUpload?: boolean;
        manualChoice?: HybridProviderId;
      }
    ) => {
      const cmd = raw.trim();
      if (!cmd) return;
      const inputSource = opts?.source ?? 'text';
      lastInputSourceRef.current = inputSource;

      const lower = cmd.toLowerCase();
      const cmdStart = Date.now();
      recordActivityEvent('interaction');
      recordTimelineEvent({
        category: 'command',
        status: 'success',
        title: inputSource === 'voice' ? 'Voice transcript received' : 'User command received',
        summary: cmd,
        source: inputSource === 'voice' ? 'Voice' : 'CommandBar',
        metadata: { charCount: cmd.length, source: inputSource },
      });

      // Ensure persistent conversation session exists
      let activeSession = convSessionRef.current;
      if (!activeSession) {
        const init = await getOrCreateActiveConversation();
        activeSession = init.session;
        setConvSession(activeSession);
        convSessionRef.current = activeSession;
        setConvMessages(init.messages);
        convMessagesRef.current = init.messages;
      }

      // Check for duplicate submission while streaming or within double-click window
      if (!opts?.skipUserLog) {
        const loggedUser = await recordTranscriptEvent({
          role: 'user',
          kind: inputSource === 'voice' ? 'voice' : 'chat',
          text: cmd,
          status: 'complete',
          source: inputSource,
          clientRequestId: opts?.clientRequestId,
        });
        if (!loggedUser && opts?.clientRequestId) {
          return; // Deduplicated exact submission
        }
      }

      // Resolve short replies ("yes", "ok", "no", "proceed", "continue", "cancel") in context!
      const pendingExecApproval =
        activeExecutionRun?.pendingApprovalStepId &&
        activeExecutionRun.status === 'awaiting_approval'
          ? {
              runId: activeExecutionRun.runId,
              stepId: activeExecutionRun.pendingApprovalStepId,
              objective:
                activeExecutionRun.stepStates[activeExecutionRun.pendingApprovalStepId]?.objective ??
                'Pending step',
            }
          : null;

      const resolution = resolveContextualReply({
        rawInput: cmd,
        messages: convMessagesRef.current,
        pendingState: activeSession.pendingState,
        pendingExecutionApproval: pendingExecApproval,
        pendingSafetyAction: pendingSafetyAction
          ? { id: pendingSafetyAction.id, title: pendingSafetyAction.title }
          : null,
      });

      if (resolution.handled) {
        if (resolution.action === 'approve_execution_step' && resolution.runId && resolution.stepId) {
          resolveStepApproval(resolution.runId, resolution.stepId, true);
        } else if (resolution.action === 'reject_execution_step' && resolution.runId && resolution.stepId) {
          resolveStepApproval(resolution.runId, resolution.stepId, false);
        } else if (resolution.action === 'cancel_execution' && resolution.runId) {
          cancelExecution(resolution.runId);
        } else if (resolution.action === 'confirm_safety' && pendingSafetyAction) {
          const act = pendingSafetyAction;
          setPendingSafetyAction(null);
          void act.onConfirm();
        } else if (resolution.action === 'cancel_safety' && pendingSafetyAction) {
          const act = pendingSafetyAction;
          setPendingSafetyAction(null);
          act.onCancel?.();
        }
        await recordTranscriptEvent({
          role: 'system',
          kind: 'approval',
          text: resolution.summary,
          status: 'complete',
          source: 'system',
        });
        await updateSessionMeta(activeSession.id, { pendingState: null });
        setConvSession((prev) => (prev && prev.id === activeSession!.id ? { ...prev, pendingState: null } : prev));
        setLastAssistantReply(resolution.summary);
        speakConfirmation(resolution.summary);
        return;
      }

      // Helper to log local tool outcome into persistent transcript
      const finishLocalTool = async (summary: string, ok: boolean, toolName: string) => {
        setCoreState(ok ? 'success' : 'error');
        recordActivityEvent(ok ? 'success' : 'failure');
        await recordTranscriptEvent({
          role: 'system',
          kind: 'tool',
          text: `[${toolName}] ${summary}`,
          status: ok ? 'complete' : 'error',
          source: 'tool',
        });
        setLastAssistantReply(summary);
        speakConfirmation(summary);
      };

      if (lower.startsWith('agent:')) {
        handleRunAutonomousGoal(cmd.slice(6).trim());
        return;
      }

      const isPrivateConversation = Boolean(
        activeSession.isPrivate || settings.privateConversationMode
      );
      const plannerContext = getDefaultPlannerContext({
        serverOnline: serverHealth.status === 'online',
      });
      const shareMemoryAllowed = settings.shareMemoryWithAI && !isPrivateConversation;
      const routedTurn = routeUserTurn({
        text: cmd,
        source: inputSource,
        plannerContext,
        memories,
        shareMemoryWithAI: shareMemoryAllowed,
        currentLanguageMode: settings.voiceLanguageMode ?? 'auto',
      });

      if (routedTurn.route === 'blocked_infeasible') {
        const blockMsg = routedTurn.blockedReason || 'Request cannot be executed safely or feasibly.';
        setCoreState('error');
        recordActivityEvent('failure');
        recordTimelineEvent({
          category: 'agent',
          status: 'failure',
          title: 'Goal blocked (infeasible / policy)',
          summary: blockMsg,
          source: 'NexusOrchestrator',
          durationMs: Date.now() - cmdStart,
        });
        appendLog('warn', 'NMAI-Orchestrator', blockMsg);
        await finishLocalTool(blockMsg, false, 'nmai.blocked');
        return;
      }

      if (routedTurn.route === 'needs_clarification') {
        const clarMsg =
          routedTurn.clarificationQuestions?.join(' ') ||
          'Please clarify the missing details before executing this task.';
        setCoreState('idle');
        await recordTranscriptEvent({
          role: 'assistant',
          kind: 'chat',
          text: clarMsg,
          status: 'complete',
          source: 'ai',
        });
        setLastAssistantReply(clarMsg);
        speakConfirmation(clarMsg);
        return;
      }

      const actionSubTasks =
        routedTurn.composedPlan?.subTasks.filter(
          (s) => s.requiredTool !== 'verify.outcome' && s.requiredTool !== 'memory.search'
        ) ?? [];
      const isExplicitPlanOnly =
        /\b(create\s+(?:a|an)\s+(?:action\s+)?plan|make\s+a\s+plan|plan\s+out|step[- ]by[- ]step\s+plan|multi[- ]step|task\s+graph)\b|^plan\s+/i.test(
          cmd
        );
      const allowSingleShortcut = actionSubTasks.length <= 1 && !isExplicitPlanOnly;

      // Offline-first single-intent hardware & media shortcuts
      if (allowSingleShortcut && (lower.includes('flashlight') || lower.includes('torch'))) {
        const action = lower.includes('off')
          ? 'torch_off'
          : lower.includes('on')
            ? 'torch_on'
            : 'torch_toggle';
        const res = executeHardwareSkill(action);
        recordTimelineEvent({
          category: 'tool',
          status: res.success ? 'success' : 'failure',
          title: `Hardware tool: ${action}`,
          summary: res.message,
          source: 'LocalSkill',
          durationMs: Date.now() - cmdStart,
        });
        appendLog('info', 'LocalSkill', res.message);
        await finishLocalTool(res.message, res.success, action);
        return;
      }

      if (allowSingleShortcut && (lower.includes('volume up') || lower.includes('louder'))) {
        const res = executeHardwareSkill('volume_up');
        await finishLocalTool(res.message, res.success, 'volume_up');
        return;
      }
      if (allowSingleShortcut && (lower.includes('volume down') || lower.includes('quieter'))) {
        const res = executeHardwareSkill('volume_down');
        await finishLocalTool(res.message, res.success, 'volume_down');
        return;
      }
      if (allowSingleShortcut && lower.includes('mute')) {
        const res = executeHardwareSkill('mute');
        await finishLocalTool(res.message, res.success, 'mute');
        return;
      }
      if (allowSingleShortcut && (lower.includes('wifi') || lower.includes('wi-fi'))) {
        const res = executeHardwareSkill('wifi');
        await finishLocalTool(res.message, res.success, 'wifi');
        return;
      }
      if (allowSingleShortcut && lower.includes('bluetooth')) {
        const res = executeHardwareSkill('bluetooth');
        await finishLocalTool(res.message, res.success, 'bluetooth');
        return;
      }

      if (allowSingleShortcut && lower.includes('roblox')) {
        const query = cmd.replace(/^.*?(?:roblox(?:\s+and\s+play|\s+play)?)\s*/i, '').trim();
        const res = await executeRobloxSkill(query || 'Blox Fruits');
        appendLog(res.success ? 'info' : 'warn', 'Roblox', res.message);
        await finishLocalTool(res.message, res.success, 'app.roblox');
        return;
      }

      if (allowSingleShortcut && lower.includes('youtube') && (lower.includes('play') || lower.includes('search'))) {
        const query = cmd
          .replace(/\b(?:play|search|open|on youtube|youtube|for)\b/gi, '')
          .trim();
        const res = await executeYouTubeSkill({ action: 'play', query: query || cmd });
        appendLog(res.success ? 'info' : 'warn', 'YouTube', res.message);
        await finishLocalTool(res.message, res.success, 'app.youtube');
        return;
      }

      if (allowSingleShortcut && lower.includes('spotify')) {
        const q = cmd.replace(/\b(?:play|search|open|on spotify|spotify)\b/gi, '').trim();
        const res = executeSpotifySkill(q || cmd);
        await finishLocalTool(res.message, res.success, 'app.spotify');
        return;
      }

      const mapsMatch = allowSingleShortcut
        ? lower.match(/(?:navigate|directions|route)\s+(?:to\s+)?(.+)/i)
        : null;
      if (mapsMatch) {
        const res = executeMapsSkill(mapsMatch[1].trim());
        await finishLocalTool(res.message, res.success, 'app.maps');
        return;
      }

      const openMatch = allowSingleShortcut ? lower.match(/^(?:open|launch)\s+([a-z0-9\s]+)$/i) : null;
      if (openMatch) {
        const appName = openMatch[1].trim();
        const ok = launchNativeAppByName(appName);
        const msg = ok ? `Launched ${appName}.` : `Could not launch "${appName}".`;
        recordTimelineEvent({
          category: 'device',
          status: ok ? 'success' : 'failure',
          title: `App launch: ${appName}`,
          summary: msg,
          source: 'AppLaunch',
          durationMs: Date.now() - cmdStart,
        });
        appendLog(ok ? 'info' : 'warn', 'AppLaunch', msg);
        await finishLocalTool(msg, Boolean(ok), 'app.launch');
        return;
      }

      if (routedTurn.route === 'goal_plan') {
        if (isExplicitPlanOnly && routedTurn.taskPlan) {
          const existing = loadTaskPlans().filter((p) => p.id !== routedTurn.taskPlan!.id);
          saveTaskPlans([routedTurn.taskPlan, ...existing]);
          setActiveTaskPlanId(routedTurn.taskPlan.id);
          setActiveTaskPlan(routedTurn.taskPlan);
          const planMsg = `Generated ${routedTurn.taskPlan.steps.length}-step plan (${routedTurn.matchedVerifiedSkillIds.length} verified skill${routedTurn.matchedVerifiedSkillIds.length === 1 ? '' : 's'}, plan-only): ${routedTurn.taskPlan.summary}`;
          setCoreState('idle');
          await recordTranscriptEvent({
            role: 'assistant',
            kind: 'chat',
            text: planMsg,
            status: 'complete',
            source: 'ai',
          });
          setLastAssistantReply(planMsg);
          speakConfirmation(planMsg);
          appendLog('info', 'NMAI-Orchestrator', planMsg);
          return;
        }

        if (routedTurn.taskPlan) {
          setActiveTaskPlan(routedTurn.taskPlan);
        }
        setCoreState('executing');
        const cloudModel: GeminiModelId = isLocalGemmaModelId(settings.selectedModel)
          ? 'gemini-3.5-flash-lite'
          : settings.selectedModel;
        try {
          const { task } = await executeUnifiedGoal({
            requestText: cmd,
            source: inputSource,
            plannerContext,
            memories,
            shareMemoryWithAI: shareMemoryAllowed,
            model: cloudModel,
            approvalHandler: (subTask, decision) =>
              new Promise<boolean>((resolve) => {
                setPendingSafetyAction({
                  id: `nmai-approve-${subTask.id}`,
                  type: 'device-action',
                  title: `Approve Step: ${subTask.label}`,
                  description:
                    decision.reason ||
                    'This orchestrated step modifies device state or invokes a protected capability.',
                  target: `${subTask.requiredTool} (${subTask.canonicalActionId ?? 'action'})`,
                  onConfirm: () => resolve(true),
                  onCancel: () => resolve(false),
                });
              }),
          });
          const ok = task.status === 'completed_verified';
          setCoreState(
            ok
              ? 'success'
              : task.status === 'cancelled'
                ? 'idle'
                : task.status === 'completed_with_unconfirmed'
                  ? 'thinking'
                  : 'error'
          );
          recordActivityEvent(ok ? 'success' : 'failure');
          await recordTranscriptEvent({
            role: 'system',
            kind: 'tool',
            text: `[NMAI:${task.status}] ${task.summary} (${task.verifiedCount}/${task.totalSteps} verified, ${task.unconfirmedCount} unconfirmed)`,
            status: ok ? 'complete' : task.status === 'cancelled' ? 'cancelled' : 'error',
            source: 'tool',
          });
          recordTimelineEvent({
            category: 'agent',
            status: ok ? 'success' : task.status === 'cancelled' ? 'cancelled' : 'failure',
            title: `Unified Goal (${task.status})`,
            summary: task.summary,
            source: 'NexusOrchestrator',
            durationMs: Date.now() - cmdStart,
            metadata: {
              taskId: task.taskId,
              verifiedCount: task.verifiedCount,
              unconfirmedCount: task.unconfirmedCount,
              failedCount: task.failedCount,
            },
          });
          setLastAssistantReply(task.summary);
          appendLog(ok ? 'info' : 'warn', 'NMAI-Orchestrator', task.summary);
          speakOrchestratedOutcome(task, {
            enabled: settings.autoSpeakResponses,
            locale: resolveResponseVoiceLocale(
              settings.voiceLanguageMode ?? 'auto',
              task.summary
            ),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Orchestrated execution failed.';
          setCoreState('error');
          recordActivityEvent('failure');
          await finishLocalTool(msg, false, 'nmai.execute');
        }
        return;
      }

      const activeCloudModel: GeminiModelId = isLocalGemmaModelId(settings.selectedModel)
        ? 'gemini-3.5-flash-lite'
        : settings.selectedModel;

      // Stage 9 structured context & memory intelligence package (respects privacy & shareMemoryWithAI)
      const stage9Context =
        routedTurn.contextPackage ??
        buildTaskContextIntelligence({
          query: cmd,
          memories,
          shareMemoryWithAI: shareMemoryAllowed,
          plannerContext,
          conversationId: activeSession.id,
          limit: 6,
        });

      // Phase 5.3: Evaluate intelligent local/cloud route BEFORE sending any data.
      const historyTextLength = convMessagesRef.current
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text.trim().length > 0)
        .slice(-8)
        .reduce((acc, m) => acc + m.text.length, 0);
      const lastProviderRaw = [...convMessagesRef.current]
        .reverse()
        .find((m) => m.role === 'assistant' && typeof m.metadata?.provider === 'string')
        ?.metadata?.provider;
      const lastSessionProvider: HybridProviderId | null =
        lastProviderRaw === 'local-gemma'
          ? 'local-gemma'
          : lastProviderRaw === 'gemini'
            ? 'gemini'
            : null;
      const cloudConfigured = serverStatus?.geminiKeyConfigured !== false;

      const routingDecision = evaluateHybridRoute({
        message: cmd,
        historyTextLength,
        extraContextTokens: shareMemoryAllowed ? stage9Context.stats.estimatedTokens : 0,
        mode: settings.routingMode,
        preferredModel: settings.selectedModel,
        lastSessionProvider,
        availability: {
          local: localGemmaStatus,
          internetOnline: isOnline,
          cloudConfigured,
          cloudReachable: serverHealth.status !== 'online' ? false : true,
        },
        privacy: {
          isPrivateConversation,
          shareMemoryWithAI: settings.shareMemoryWithAI,
          allowCloudHistoryUpload: settings.allowCloudHistoryUpload,
          requireCloudConsentOnFallback: settings.requireCloudConsentOnFallback,
          userApprovedCloudForRequest: opts?.userApprovedCloudForRequest,
          userApprovedLocalHistoryUpload: opts?.userApprovedLocalHistoryUpload,
          userApprovedMemoryUpload: opts?.userApprovedMemoryUpload,
        },
        manualChoice: opts?.manualChoice ?? null,
      });
      setLastRoutingDecision(routingDecision);

      // Pause and ask the user explicitly when permission or manual choice is required.
      if (
        routingDecision.action === 'request_consent' ||
        routingDecision.action === 'manual_choice'
      ) {
        setPendingRoutingPrompt({ cmd, decision: routingDecision, opts });
        setCoreState('idle');
        appendLog('info', 'HybridRouter', `Awaiting user choice: ${routingDecision.reason}`);
        return;
      }

      // Blocked: explain limitation honestly — zero silent fallback, zero retry loops.
      if (routingDecision.action === 'blocked') {
        const msg = routingDecision.limitationNote
          ? `${routingDecision.reason} ${routingDecision.limitationNote}`
          : routingDecision.reason;
        setCoreState(routingDecision.cloudAvailable ? 'error' : 'offline');
        setLastAssistantReply(msg);
        await recordTranscriptEvent({
          role: 'assistant',
          kind: 'error',
          text: msg,
          status: 'error',
          source: 'system',
          errorCode: 'ROUTING_BLOCKED',
          errorMessage: routingDecision.reason,
          retryPrompt: cmd,
          metadata: {
            routingMode: routingDecision.mode,
            fallbackUsed: false,
          },
        });
        appendLog('warn', 'HybridRouter', msg);
        return;
      }

      const executeLocally = routingDecision.action === 'execute_local';

      // Prevent overlapping duplicate streams on the same session
      if (convInFlightRef.current) {
        convAbortRef.current?.abort();
      }

      setCoreState('thinking');
      setIsConvStreaming(true);
      convInFlightRef.current = true;
      const controller = new AbortController();
      convAbortRef.current = controller;

      const routed = resolveModelForTask('chat', activeCloudModel);
      let usedModel: string = executeLocally
        ? routingDecision.targetModelId || 'gemma-4-e2b-it'
        : routed.model;
      let usedProvider: string = executeLocally ? 'local-gemma' : 'gemini';
      let usedFallback = false;
      let routingCategory: string = routingDecision.classification.category;
      let routingMode: string = routingDecision.mode;

      const routingPrefs = loadUserRoutingPreferences();

      // Create ONE assistant placeholder message that receives progressive SSE/local deltas
      const assistantPlaceholder = await recordTranscriptEvent({
        role: 'assistant',
        kind: 'chat',
        text: '',
        status: 'streaming',
        source: 'ai',
        model: usedModel,
        retryPrompt: cmd,
      });
      const replyMsgId = assistantPlaceholder?.id ?? `ai-${Date.now()}`;
      let accumulatedText = '';
      let lastPersistMs = 0;

      const applyDelta = (chunk: string) => {
        accumulatedText += chunk;
        const cleaned = accumulatedText;
        setConvMessages((prev) =>
          prev.map((m) =>
            m.id === replyMsgId ? { ...m, text: cleaned, status: 'streaming' } : m
          )
        );
        // Periodically checkpoint partial response to IndexedDB (never lose partial replies!)
        const now = Date.now();
        if (now - lastPersistMs > 450) {
          lastPersistMs = now;
          void updateConversationMessage(activeSession!.id, replyMsgId, {
            text: cleaned,
            status: 'streaming',
          });
        }
      };

      const modelPort: ModelExecutionPort = {
        async previewRoute(previewParams) {
          const resp = await fetch(apiUrl('/api/ai/routing/preview'), {
            method: 'POST',
            headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              message: previewParams.message,
              history: previewParams.history,
              stream: previewParams.stream,
              hasImage: previewParams.hasImage,
              hasDocument: previewParams.hasDocument,
              categoryHint: previewParams.categoryHint,
              preferences: previewParams.preferences,
            }),
          });
          if (!resp.ok) {
            if (resp.status === 401) {
              handleBackendUnauthorized('AUTH_REQUIRED');
            }
            throw new Error(`Routing preview HTTP ${resp.status}`);
          }
          const payload = (await resp.json()) as {
            decision: {
              selected: {
                provider: string;
                modelId: string;
                reason: string;
              };
              mode: string;
              classification: {
                category: RoutingCategory;
                complexity: RoutingComplexity;
              };
            };
          };
          return {
            category: payload.decision.classification.category,
            complexity: payload.decision.classification.complexity,
            provider: payload.decision.selected.provider,
            modelId: payload.decision.selected.modelId,
            mode: payload.decision.mode,
            reason: payload.decision.selected.reason,
          };
        },
        async runChat(chatParams) {
          const res = await streamGeminiChat({
            message: chatParams.message,
            model: chatParams.model,
            thinkingLevel: settings.thinkingLevel,
            previousInteractionId: routingDecision.stripHistoryForCloud
              ? undefined
              : chatParams.previousInteractionId,
            recentHistory: routingDecision.stripHistoryForCloud ? undefined : chatParams.history,
            memoryContext: routingDecision.stripMemoriesForCloud ? undefined : chatParams.memoryContext,
            memorySignal: routingDecision.stripMemoriesForCloud ? undefined : chatParams.memorySignal,
            personaContext: buildProfileContextString(nexusProfile),
            assistantName: settings.assistantName,
            personalityTone: settings.personalityTone,
            responseVerbosity: settings.responseVerbosity,
            customInstructions: settings.customInstructions,
            clientRequestId: chatParams.clientRequestId,
            routingPreferences: chatParams.routingPreferences,
            signal: chatParams.signal,
            onDelta: (chunk) => {
              chatParams.onDelta?.(chunk);
            },
            onMeta: chatParams.onMeta,
            onRouting: chatParams.onRouting,
          });
          return res;
        },
        async runMultimodal(mmParams) {
          const resp = await analyzeMultimodalWithNexus({
            prompt: mmParams.message,
            images: mmParams.images,
            documents: mmParams.documents,
            mode: mmParams.mode,
            ocrLanguage: mmParams.ocrLanguage,
            model: mmParams.model,
            recentHistory: routingDecision.stripHistoryForCloud ? undefined : mmParams.history,
            memoryContext: routingDecision.stripMemoriesForCloud ? undefined : mmParams.memoryContext,
            routingPreferences: mmParams.routingPreferences,
            clientRequestId: mmParams.clientRequestId,
            signal: mmParams.signal,
          });
          return {
            interactionId: resp.interactionId,
            fullText: resp.text,
            provider: resp.provider,
            model: resp.model,
            routing: resp.routing,
            structured: resp.structured,
          };
        },
      };

      try {
        let reply = '';
        let nextInteractionId = activeSession.interactionId;
        let orchWorkflow = 'local-gemma';
        let orchVerificationStatus = 'not-applicable';
        let orchConfidence = 1;
        let orchMatchCount = 0;

        if (executeLocally) {
          // Phase 5.2 / 5.3: Strictly on-device offline inference with Stage 9 context intelligence.
          // Deduplicate current cmd from tail of history if already added to session transcript
          const allTurns = convMessagesRef.current.filter(
            (m) => (m.role === 'user' || m.role === 'assistant') && m.text.trim().length > 0
          );
          const priorTurns =
            allTurns.length > 0 &&
            allTurns[allTurns.length - 1].role === 'user' &&
            allTurns[allTurns.length - 1].text.trim() === cmd.trim()
              ? allTurns.slice(0, -1)
              : allTurns;
          const recentHistory = priorTurns
            .slice(-10)
            .map((m) => ({
              role: (m.role === 'assistant' ? 'nexus' : 'user') as 'user' | 'nexus',
              text: m.text,
            }));
          const includeLocalMemories = shareMemoryAllowed;
          const localHints =
            stage9Context.promptLines.length > 0 ? stage9Context.promptLines : memoryContext;
          const localRes = await streamLocalGemmaChat({
            message: cmd,
            recentHistory,
            memoryContext: includeLocalMemories ? localHints : undefined,
            personaContext: buildProfileContextString(nexusProfile),
            assistantName: settings.assistantName,
            personalityTone: settings.personalityTone,
            responseVerbosity: settings.responseVerbosity,
            customInstructions: settings.customInstructions,
            signal: controller.signal,
            onDelta: applyDelta,
          });
          usedModel = localRes.model;
          usedProvider = 'local-gemma';
          usedFallback = false;
          routingCategory = routingDecision.classification.category;
          routingMode = routingDecision.mode;
          nextInteractionId = localRes.interactionId || nextInteractionId;
          reply = localRes.fullText.trim() || accumulatedText.trim() || 'Done.';
          orchMatchCount = includeLocalMemories
            ? stage9Context.persistentMemories.length || localHints.length
            : 0;
        } else {
          const allowCloudMemories = !routingDecision.stripMemoriesForCloud;
          const scopedCloudMemories = allowCloudMemories
            ? stage9Context.persistentMemories.length > 0
              ? stage9Context.persistentMemories.map((s) => s.entry)
              : memories
            : [];
          const orchResult = await intelligenceCore.orchestrate({
            userInput: cmd,
            conversationId: activeSession.id,
            messages: routingDecision.stripHistoryForCloud ? [] : convMessagesRef.current,
            pendingState: activeSession.pendingState,
            pendingExecutionApproval: pendingExecApproval,
            pendingSafetyAction: pendingSafetyAction
              ? { id: pendingSafetyAction.id, title: pendingSafetyAction.title }
              : null,
            previousInteractionId: routingDecision.stripHistoryForCloud
              ? undefined
              : activeSession.interactionId,
            memories: scopedCloudMemories,
            shareMemoryWithAI: allowCloudMemories,
            selectedModel: routed.model,
            routingPreferences: routingPrefs,
            plannerContext: {
              ...plannerContext,
              memoryHints: allowCloudMemories ? stage9Context.promptLines : [],
            },
            allowExecution: false,
            clientRequestId: opts?.clientRequestId,
            signal: controller.signal,
            modelPort,
            onDelta: applyDelta,
          });

          if (orchResult.plan) {
            setActiveTaskPlan(orchResult.plan);
          }

          if (orchResult.decision.modelId) usedModel = orchResult.decision.modelId;
          if (orchResult.decision.provider) usedProvider = orchResult.decision.provider;
          usedFallback = Boolean(orchResult.decision.fallbackUsed);
          routingCategory = orchResult.decision.intentCategory || routingCategory;
          routingMode = orchResult.decision.routingMode || routingMode;
          nextInteractionId = orchResult.interactionId || nextInteractionId;
          orchWorkflow = orchResult.decision.workflow;
          orchVerificationStatus = orchResult.state.verification.status;
          orchConfidence = orchResult.state.verification.confidence;
          orchMatchCount =
            orchResult.state.retrievalSummary.matchCount ||
            stage9Context.persistentMemories.length;

          reply = orchResult.finalText.trim() || accumulatedText.trim() || 'Done.';
        }
        const pendingNext = detectAssistantPendingQuestion(reply);

        // Update EXISTING assistant message (never create a duplicate!)
        await updateConversationMessage(activeSession.id, replyMsgId, {
          text: reply,
          status: 'complete',
          model: usedModel,
          errorCode: undefined,
          errorMessage: undefined,
          metadata: {
            provider: usedProvider,
            category: routingCategory,
            routingMode,
            fallbackUsed: usedFallback,
          },
        });
        setConvMessages((prev) =>
          prev.map((m) =>
            m.id === replyMsgId
              ? {
                  ...m,
                  text: reply,
                  status: 'complete',
                  model: usedModel,
                  errorCode: undefined,
                  errorMessage: undefined,
                  metadata: {
                    provider: usedProvider,
                    category: routingCategory,
                    routingMode,
                    fallbackUsed: usedFallback,
                  },
                }
              : m
          )
        );
        const updatedSession = await updateSessionMeta(activeSession.id, {
          interactionId: nextInteractionId,
          pendingState: pendingNext,
        });
        if (updatedSession) setConvSession(updatedSession);
        await refreshConversationSessions();

        setCoreState('success');
        recordActivityEvent('success');
        recordTimelineEvent({
          category: 'ai-response',
          status: 'success',
          title: usedFallback
            ? `AI response (${usedProvider}:${usedModel}, fallback)`
            : `AI response (${usedProvider}:${usedModel})`,
          summary: reply.slice(0, 240),
          source: executeLocally ? 'LocalGemma' : 'IntelligenceCore',
          durationMs: Date.now() - cmdStart,
          metadata: {
            provider: usedProvider,
            model: usedModel,
            category: routingCategory,
            routingMode,
            workflow: orchWorkflow,
            verificationStatus: orchVerificationStatus,
            confidence: orchConfidence,
            usedFallback,
            memoryContextCount: orchMatchCount,
            conversationId: activeSession.id,
          },
        });
        setLastAssistantReply(reply);
        setCommandHistory((prev) => [...prev.slice(-19), { role: 'nexus', text: reply }]);
        appendLog('info', executeLocally ? 'LocalGemma' : 'AI', reply.slice(0, 140));
        speakConfirmation(reply);

        if (
          settings.autoLearnMemories &&
          !executeLocally &&
          !isPrivateConversation &&
          !routingDecision.privateGuardActive
        ) {
          void extractMemoriesFromTurn({
            userMessage: cmd,
            assistantReply: reply,
            model: activeCloudModel,
            conversationId: activeSession.id,
          }).then((learned) => {
            if (learned.length === 0) return;
            setMemories((prev) => {
              const report = ingestExtractedMemories(prev, learned);
              void persistAllMemories(report.entries);
              if (report.preservedContradictions.length > 0) {
                appendLog(
                  'warn',
                  'AutoMemory',
                  `Preserved ${report.preservedContradictions.length} contradiction(s) for review.`
                );
              }
              return report.entries;
            });
            appendLog('info', 'AutoMemory', `Processed ${learned.length} extracted memory candidate(s).`);
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          const partial = accumulatedText.trim();
          await updateConversationMessage(activeSession.id, replyMsgId, {
            text: partial || 'Request cancelled.',
            status: partial ? 'interrupted' : 'cancelled',
            errorCode: 'ABORTED',
            errorMessage: partial ? 'Stream cancelled; partial text preserved.' : 'Cancelled by user.',
          });
          setConvMessages((prev) =>
            prev.map((m) =>
              m.id === replyMsgId
                ? {
                    ...m,
                    text: partial || 'Request cancelled.',
                    status: partial ? 'interrupted' : 'cancelled',
                    errorCode: 'ABORTED',
                    errorMessage: partial ? 'Stream cancelled; partial text preserved.' : 'Cancelled by user.',
                  }
                : m
            )
          );
          setCoreState('idle');
          return;
        }

        const msg = err instanceof Error ? err.message : 'Network error reaching backend.';
        const partial = accumulatedText.trim();
        await updateConversationMessage(activeSession.id, replyMsgId, {
          text: partial || msg,
          status: partial ? 'interrupted' : 'error',
          errorCode: 'AI_STREAM_ERROR',
          errorMessage: msg,
        });
        setConvMessages((prev) =>
          prev.map((m) =>
            m.id === replyMsgId
              ? {
                  ...m,
                  text: partial || msg,
                  status: partial ? 'interrupted' : 'error',
                  errorCode: 'AI_STREAM_ERROR',
                  errorMessage: msg,
                }
              : m
          )
        );
        setCoreState('error');
        recordActivityEvent('failure');
        recordTimelineEvent({
          category: 'error',
          status: 'failure',
          title: 'AI request failed',
          summary: msg,
          source: 'ModelRouter',
          durationMs: Date.now() - cmdStart,
          errorMessage: msg,
          metadata: { model: usedModel, usedFallback, conversationId: activeSession.id },
        });
        setLastAssistantReply(msg);
        appendLog('error', 'AI', msg);
      } finally {
        convInFlightRef.current = false;
        convAbortRef.current = null;
        setIsConvStreaming(false);
        await refreshConversationSessions();
      }
    },
    [
      activeExecutionRun,
      appendLog,
      handleRunAutonomousGoal,
      isOnline,
      localGemmaStatus,
      memories,
      memoryContext,
      nexusProfile,
      pendingSafetyAction,
      recordTranscriptEvent,
      refreshConversationSessions,
      serverHealth.status,
      serverStatus?.geminiKeyConfigured,
      settings.allowCloudHistoryUpload,
      settings.assistantName,
      settings.autoLearnMemories,
      settings.autoSpeakResponses,
      settings.customInstructions,
      settings.personalityTone,
      settings.privateConversationMode,
      settings.requireCloudConsentOnFallback,
      settings.responseVerbosity,
      settings.routingMode,
      settings.selectedModel,
      settings.shareMemoryWithAI,
      settings.speechLanguage,
      settings.thinkingLevel,
      settings.voiceLanguageMode,
      speakConfirmation,
    ]
  );

  const handleQuickCommand = useCallback(
    (command: string, opts?: { source?: 'text' | 'voice' }) => {
      const clientRequestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const sensitive = detectSensitiveAction(command);
      if (sensitive.sensitive && sensitive.type) {
        const trustDecision = evaluateTrustDecision({
          actionType: sensitive.type,
        });

        if (trustDecision.decision === 'deny') {
          setCoreState('error');
          setLastAssistantReply(trustDecision.reason);
          void recordTranscriptEvent({
            role: 'system',
            kind: 'approval',
            text: `Blocked (${sensitive.label ?? 'Sensitive Action'}): ${trustDecision.reason}`,
            status: 'error',
            source: 'system',
          });
          appendLog('warn', 'TrustPolicy', trustDecision.reason);
          recordAuditLog({
            actionType: sensitive.type,
            title: sensitive.label ?? 'Blocked Action',
            target: command,
            status: 'rejected',
            executedBy: 'user',
          });
          return;
        }

        if (trustDecision.decision === 'allow') {
          appendLog('info', 'TrustPolicy', trustDecision.reason);
          recordAuditLog({
            actionType: sensitive.type,
            title: sensitive.label ?? 'Preauthorized Action',
            target: command,
            status: 'auto-allowed',
            executedBy: 'user',
          });
          void executeQuickCommandCore(command, { source: opts?.source, clientRequestId });
          return;
        }

        void recordTranscriptEvent({
          role: 'system',
          kind: 'approval',
          text: `Approval requested for ${sensitive.label ?? 'Sensitive Action'}: "${command}". Reply "yes" to confirm or "no" to cancel.`,
          status: 'complete',
          source: 'system',
        });
        setPendingSafetyAction({
          id: `safe-${Date.now()}`,
          type: sensitive.type,
          title: `Confirm ${sensitive.label ?? 'Sensitive Action'} (L${trustDecision.level})`,
          description: trustDecision.reason,
          target: command,
          onConfirm: () => {
            void executeQuickCommandCore(command, { source: opts?.source, clientRequestId });
          },
          onCancel: () => {
            void recordTranscriptEvent({
              role: 'system',
              kind: 'approval',
              text: `Cancelled ${sensitive.label ?? 'Sensitive Action'}: "${command}".`,
              status: 'cancelled',
              source: 'system',
            });
          },
        });
        return;
      }
      void executeQuickCommandCore(command, { source: opts?.source, clientRequestId });
    },
    [appendLog, executeQuickCommandCore, recordTranscriptEvent]
  );

  const handleNewConversation = useCallback(async () => {
    convAbortRef.current?.abort();
    setIsConvStreaming(false);
    const fresh = await createConversationSession('New Conversation');
    setConvSession(fresh);
    setConvMessages([]);
    convSessionRef.current = fresh;
    convMessagesRef.current = [];
    setCommandHistory([]);
    setLastAssistantReply(null);
    await refreshConversationSessions();
    appendLog('info', 'Conversation', 'Started a new persistent conversation (plans & memory preserved).');
  }, [appendLog, refreshConversationSessions]);

  const handleSwitchConversation = useCallback(async (conversationId: string) => {
    convAbortRef.current?.abort();
    setIsConvStreaming(false);
    const switched = await switchActiveConversation(conversationId);
    if (!switched) return;
    setConvSession(switched.session);
    setConvMessages(switched.messages);
    convSessionRef.current = switched.session;
    convMessagesRef.current = switched.messages;
    setCommandHistory(
      switched.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-20)
        .map((m) => ({ role: m.role === 'user' ? 'user' : 'nexus', text: m.text }))
    );
    await refreshConversationSessions();
  }, [refreshConversationSessions]);

  const handleDeleteConversation = useCallback(async (conversationId: string) => {
    await deleteConversationSession(conversationId);
    if (convSessionRef.current?.id === conversationId) {
      await restoreActiveConversation();
    } else {
      await refreshConversationSessions();
    }
  }, [refreshConversationSessions, restoreActiveConversation]);

  const handleClearAllConversations = useCallback(async () => {
    convAbortRef.current?.abort();
    setIsConvStreaming(false);
    await clearAllConversations();
    const fresh = await createConversationSession('NEXUS Conversation');
    setConvSession(fresh);
    setConvMessages([]);
    convSessionRef.current = fresh;
    convMessagesRef.current = [];
    setCommandHistory([]);
    setLastAssistantReply(null);
    await refreshConversationSessions();
    appendLog('info', 'Conversation', 'Cleared all saved conversations (plans & memory preserved).');
  }, [appendLog, refreshConversationSessions]);

  const handleCancelConversationStream = useCallback(() => {
    convAbortRef.current?.abort();
  }, []);

  const handleRetryConversationMessage = useCallback(
    (message: ConversationMessage) => {
      if (!message.retryPrompt) return;
      void executeQuickCommandCore(message.retryPrompt, {
        source: 'text',
        skipUserLog: true,
      });
    },
    [executeQuickCommandCore]
  );

  const handleToggleMic = useCallback(() => {
    if (autoRearmTimerRef.current) {
      window.clearTimeout(autoRearmTimerRef.current);
      autoRearmTimerRef.current = null;
    }

    if (isListening && pttSessionRef.current) {
      voiceSessionManager.setAutoRearmArmed(false);
      pttSessionRef.current.stop();
      pttSessionRef.current = null;
      setIsListening(false);
      setInterimTranscript('');
      voiceSessionManager.setPartialTranscript('');
      setCoreState('idle');
      return;
    }

    if (!settings.voiceConsentAccepted) {
      const consentMsg =
        'Microphone access requires your explicit consent. Click "Allow Voice Access" in the Voice panel.';
      voiceSessionManager.setError({
        code: 'consent-required',
        message: consentMsg,
        isPermissionError: false,
      });
      setLastAssistantReply(consentMsg);
      appendLog('info', 'VoiceConsent', consentMsg);
      return;
    }

    stopSpeaking();
    unlockAudioPlayback();
    setInterimTranscript('');
    voiceSessionManager.setPartialTranscript('');
    voiceSessionManager.setError(null);
    voiceSessionManager.setAutoRearmArmed(Boolean(settings.continuousVoiceMode));
    voiceSessionManager.setForegroundSessionActive(
      Boolean(settings.continuousVoiceMode && settings.foregroundVoiceSessionEnabled)
    );
    setIsListening(true);
    setCoreState('listening');

    const locale = resolveSpeechLocale(
      settings.voiceLanguageMode ?? 'auto',
      settings.speechLanguage
    );

    const session = startPushToTalk({
      language: locale,
      silenceMs: settings.voiceSilenceMs ?? 1500,
      vadSensitivity: settings.voiceVadSensitivity ?? 0.45,
      foregroundSession: Boolean(
        settings.continuousVoiceMode && settings.foregroundVoiceSessionEnabled
      ),
      preventDuplicate: true,
      onVoiceLevel: (lvl) => {
        setVoiceLevel(lvl);
      },
      onInterim: (text, meta) => {
        setInterimTranscript(text);
        voiceSessionManager.setPartialTranscript(text);
        if (meta?.detectedLanguage) {
          voiceSessionManager.setDetectedLanguage(meta.detectedLanguage);
        }
      },
      onFinal: (text, meta) => {
        setInterimTranscript('');
        voiceSessionManager.setPartialTranscript('');
        setIsListening(false);
        pttSessionRef.current = null;
        const clean = text.trim();
        if (!clean) {
          setCoreState('idle');
          return;
        }

        let effectiveText = clean;
        if (settings.wakeWordEnabled && settings.continuousVoiceMode) {
          const phrase = settings.wakeWordPhrase.trim().toLowerCase();
          if (phrase && !clean.toLowerCase().includes(phrase)) {
            setCoreState('idle');
            return;
          }
          effectiveText = clean.toLowerCase().replace(phrase, '').trim();
          if (!effectiveText) {
            setCoreState('idle');
            return;
          }
        }

        lastInputSourceRef.current = 'voice';
        const analyzed = analyzeVoiceTurn(effectiveText, {
          currentLanguageMode: settings.voiceLanguageMode ?? 'auto',
        });
        voiceSessionManager.setDetectedLanguage(
          meta?.detectedLanguage ?? analyzed.detectedLanguage
        );
        voiceSessionManager.recordTurn({
          role: 'user',
          text: effectiveText,
          language: analyzed.detectedLanguage,
          intentKind: analyzed.kind,
          backend:
            voiceSessionManager.getSnapshot().capabilities.asrBackend === 'native-android'
              ? 'native-android'
              : 'web-speech',
        });

        if (analyzed.kind === 'voice-control') {
          switch (analyzed.voiceControlAction) {
            case 'stop-speaking':
              stopSpeaking();
              setIsSpeaking(false);
              setCoreState('idle');
              break;
            case 'pause-speaking':
              pauseSpeaking();
              break;
            case 'resume-speaking':
              resumeSpeaking();
              break;
            case 'stop-listening':
              voiceSessionManager.setAutoRearmArmed(false);
              stopSpeaking();
              setCoreState('idle');
              break;
            case 'switch-language':
              if (analyzed.targetLanguageMode) {
                handleUpdateSettings({ voiceLanguageMode: analyzed.targetLanguageMode });
                speakConfirmation(
                  `Voice language switched to ${analyzed.targetLanguageMode}.`
                );
              }
              break;
            default:
              setCoreState('idle');
          }
          return;
        }

        handleQuickCommand(analyzed.normalizedCommandText, { source: 'voice' });
      },
      onError: (err) => {
        setIsListening(false);
        setInterimTranscript('');
        voiceSessionManager.setPartialTranscript('');
        pttSessionRef.current = null;
        voiceSessionManager.setError(err);
        if (err.isPermissionError) {
          handleUpdateSettings({
            foregroundVoiceSessionEnabled: false,
            continuousVoiceMode: false,
            voiceListeningMode: 'manual',
          });
        }
        if (err.code === 'no-speech' || err.code === 'aborted') {
          setCoreState('idle');
          appendLog('info', 'Voice', err.message);
          return;
        }
        setCoreState('error');
        setLastAssistantReply(err.message);
        appendLog('warn', 'Voice', err.message);
      },
      onEnd: () => {
        setIsListening(false);
        pttSessionRef.current = null;
      },
    });

    if (!session) {
      const supported = isSpeechRecognitionSupported();
      const msg = !supported
        ? isNativeAndroidApk()
          ? 'Native Android speech recognizer unavailable on this device. Use the text command bar below.'
          : 'Speech recognition is unavailable on this browser/device. Use Chrome or text input below.'
        : 'Could not start speech recognition session.';
      setIsListening(false);
      setCoreState('error');
      setLastAssistantReply(msg);
      appendLog('warn', 'Voice', msg);
      return;
    }
    pttSessionRef.current = session;
  }, [
    appendLog,
    handleQuickCommand,
    isListening,
    settings.continuousVoiceMode,
    settings.foregroundVoiceSessionEnabled,
    settings.speechLanguage,
    settings.voiceConsentAccepted,
    settings.voiceLanguageMode,
    settings.voiceSilenceMs,
    settings.voiceVadSensitivity,
    settings.wakeWordEnabled,
    settings.wakeWordPhrase,
    speakConfirmation,
  ]);

  useEffect(() => {
    handleToggleMicRef.current = handleToggleMic;
  }, [handleToggleMic]);

  const handleSaveAgentAsMacro = useCallback(() => {
    const steps = convertAgentLogsToMacroSteps(agentState.logs);
    if (steps.length === 0) return;
    createMacro({
      name: agentState.goal.slice(0, 32) || 'Agent Task Macro',
      description: 'Saved from autonomous screen agent run',
      steps,
    });
    appendLog('info', 'Macro', `Saved "${agentState.goal.slice(0, 32)}" with ${steps.length} steps.`);
  }, [agentState.goal, agentState.logs, appendLog]);

  const handlePlanTask = useCallback(
    async (request: string) => {
      const cleaned = request.trim();
      if (!cleaned || isPlanningTask) return;
      setIsPlanningTask(true);
      setCoreState('thinking');
      try {
        const plannerContext = getDefaultPlannerContext({
          serverOnline: serverHealth.status === 'online',
        });
        const integrated = buildIntegratedTaskPlan({
          request: cleaned,
          plannerContext,
          memories,
          shareMemoryWithAI: settings.shareMemoryWithAI,
        });
        const existingPlans = loadTaskPlans().filter((p) => p.id !== integrated.taskPlan.id);
        saveTaskPlans([integrated.taskPlan, ...existingPlans]);
        setActiveTaskPlanId(integrated.taskPlan.id);
        setActiveTaskPlan(integrated.taskPlan);
        appendLog(
          integrated.taskPlan.validation.valid ? 'info' : 'warn',
          'NMAI-Orchestrator',
          `Generated ${integrated.taskPlan.steps.length}-step integrated plan (${integrated.matchedVerifiedSkillIds.length} verified skill${integrated.matchedVerifiedSkillIds.length === 1 ? '' : 's'}, ${integrated.taskPlan.validation.status}, plan-only).`
        );
        setCoreState('idle');
      } catch (err) {
        setCoreState('error');
        appendLog(
          'error',
          'TaskPlanner',
          err instanceof Error ? err.message : 'Could not generate task plan.'
        );
      } finally {
        setIsPlanningTask(false);
      }
    },
    [appendLog, isPlanningTask, memories, serverHealth.status, settings.shareMemoryWithAI]
  );

  const handleApplyRevisedPlan = useCallback(
    (planId: string) => {
      const promoted = applyRevisedPlanToStore(planId);
      if (promoted) {
        setActiveTaskPlan(promoted);
        appendLog('info', 'TaskPlanner', `Applied revised plan (${promoted.steps.length} steps, plan-only).`);
      }
    },
    [appendLog]
  );

  const handleClearActivePlan = useCallback((planId: string) => {
    setActiveTaskPlan((prev) => (prev?.id === planId ? null : prev));
    setActiveExecutionRun((prev) => (prev?.planId === planId ? null : prev));
    setActiveTaskPlanId(null);
  }, []);

  const handleStartPlanExecution = useCallback(
    async (plan: TaskPlan) => {
      const prior = getLatestRunForPlan(plan.id);
      setCoreState('executing');
      try {
        const plannerContext = getDefaultPlannerContext({
          serverOnline: serverHealth.status === 'online',
        });
        const contextPkg = buildTaskContextIntelligence({
          query: plan.summary,
          memories,
          shareMemoryWithAI: settings.shareMemoryWithAI,
          plannerContext,
          conversationId: convSessionRef.current?.id,
          limit: 6,
        });
        const result = await startPlanExecution(plan, {
          model: isLocalGemmaModelId(settings.selectedModel)
            ? 'gemini-3.5-flash-lite'
            : settings.selectedModel,
          memories,
          context: {
            ...plannerContext,
            memoryHints: contextPkg.promptLines,
          },
          alreadyCompletedSignatures:
            prior?.status === 'interrupted' ? prior.completedSignatures : undefined,
        });
        const stepRecords = Object.values(result.stepStates);
        const unconfirmedCount = stepRecords.filter(
          (r) =>
            r.verificationStatus === 'dispatched' ||
            r.verificationStatus === 'executed' ||
            r.verificationStatus === 'unconfirmed'
        ).length;
        const verifiedCount = stepRecords.filter(
          (r) =>
            r.state === 'SUCCESS' &&
            r.verified === true &&
            (!r.verificationStatus || r.verificationStatus === 'verified')
        ).length;
        const outcomeSuffix =
          unconfirmedCount > 0
            ? `${verifiedCount}/${result.totalSteps} verified, ${unconfirmedCount} unconfirmed`
            : `${verifiedCount}/${result.totalSteps} verified`;
        const reliability = getStage10ReliabilitySummary();
        setWorkingMemoryItem({
          key: `last-execution-${plan.id.slice(-6)}`,
          value: `Plan "${plan.summary.slice(0, 80)}" finished ${result.status} (${outcomeSuffix}).`,
          source: 'planner',
        });
        setActiveExecutionRun(result);
        setCoreState(
          result.status === 'completed' && unconfirmedCount === 0
            ? 'success'
            : result.status === 'cancelled'
              ? 'idle'
              : unconfirmedCount > 0
                ? 'thinking'
                : 'error'
        );
        appendLog(
          result.status === 'completed' && unconfirmedCount === 0 ? 'info' : 'warn',
          'ExecutionEngine',
          `Execution finished: ${result.status} (${outcomeSuffix}) · active orchestrated controls=${reliability.activeOrchestratedControls}.`
        );
      } catch (err) {
        setCoreState('error');
        appendLog(
          'error',
          'ExecutionEngine',
          err instanceof Error ? err.message : 'Execution failed to start.'
        );
      }
    },
    [appendLog, memories, serverHealth.status, settings.selectedModel, settings.shareMemoryWithAI]
  );

  const handleTestPermission = async (permissionId: string) => {
    try {
      if (permissionId === 'overlay' && isNativeAndroidApk()) {
        requestNativeOverlayPermission();
        appendLog('info', 'Permissions', 'Opened Android Display Over Other Apps settings.');
      } else if (permissionId === 'accessibility' && isNativeAndroidApk()) {
        openNativeAccessibilitySettings();
        appendLog('info', 'Permissions', 'Opened Android Accessibility settings.');
      } else if (permissionId === 'write_settings' && isNativeAndroidApk()) {
        requestNativeWriteSettingsPermission();
        appendLog('info', 'Permissions', 'Opened Android Modify System Settings permission.');
      } else if (permissionId === 'notification_listener' && isNativeAndroidApk()) {
        openNotificationListenerSettingsNative();
        appendLog('info', 'Permissions', 'Opened Android Notification Listener settings.');
      } else if (permissionId === 'usage_stats' && isNativeAndroidApk()) {
        openUsageStatsSettingsNative();
        appendLog('info', 'Permissions', 'Opened Android Usage Access settings.');
      } else if (permissionId === 'manage_storage' && isNativeAndroidApk()) {
        openStorageManageSettingsNative();
        appendLog('info', 'Permissions', 'Opened Android All Files Access settings.');
      } else if (
        isNativeAndroidApk() &&
        (permissionId === 'microphone' ||
          permissionId === 'camera' ||
          permissionId === 'notifications' ||
          permissionId === 'call' ||
          permissionId === 'read_sms' ||
          permissionId === 'read_contacts')
      ) {
        const alreadyGranted = requestNativeRuntimePermission(permissionId);
        appendLog(
          'info',
          'Permissions',
          alreadyGranted
            ? `${permissionId} permission is already granted.`
            : `Requested Android ${permissionId} permission.`
        );
      } else if (permissionId === 'notifications' && 'Notification' in window) {
        const result = await Notification.requestPermission();
        setNotifPermission(result);
        appendLog('info', 'Permissions', `Notification permission: ${result}`);
      } else if (permissionId === 'microphone' && navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        appendLog('info', 'Permissions', 'Microphone permission granted and test stream closed.');
      } else if (permissionId === 'camera' && navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        stream.getTracks().forEach((t) => t.stop());
        appendLog('info', 'Permissions', 'Camera permission granted and test stream closed.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Permission request rejected';
      appendLog('error', 'Permissions', `${permissionId}: ${msg}`);
    }
    void refreshProbes();
  };

  const activeReminderCount = reminders.filter((r) => !r.completed).length;
  const activeWallpaper = useMemo(() => {
    if (!settings.backgroundEnabled || !settings.backgroundId) return null;
    return savedBackgrounds.find((bg) => bg.id === settings.backgroundId) ?? null;
  }, [savedBackgrounds, settings.backgroundEnabled, settings.backgroundId]);

  return (
    <div
      className={`hud-grid-backdrop min-h-screen bg-[#0B0F14] text-white flex flex-col ${
        activeWallpaper ? 'has-custom-wallpaper' : ''
      }`}
    >
      {/* Custom Gallery Background Photo Layer */}
      {activeWallpaper && (
        <div
          className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#070a0e]"
          aria-hidden="true"
        >
          <img
            src={activeWallpaper.dataUrl}
            alt=""
            className={`h-full w-full ${
              settings.backgroundFit === 'contain' ? 'object-contain' : 'object-cover'
            } transition-all duration-300`}
            style={{
              filter: settings.backgroundBlur > 0 ? `blur(${settings.backgroundBlur}px)` : undefined,
              transform: settings.backgroundBlur > 0 ? 'scale(1.06)' : undefined,
            }}
          />
          <div
            className="absolute inset-0"
            style={{
              backgroundColor: `rgba(7, 10, 14, ${Math.min(0.85, Math.max(0, settings.backgroundDim / 100))})`,
            }}
          />
        </div>
      )}

      {/* Subtle Slate / Teal / Amber atmosphere */}
      <div
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background: activeWallpaper
            ? 'radial-gradient(circle at 22% 8%, rgba(25, 230, 212, 0.05) 0%, rgba(255, 159, 28, 0.025) 36%, rgba(11, 15, 20, 0) 68%)'
            : 'radial-gradient(circle at 22% 8%, rgba(25, 230, 212, 0.08) 0%, rgba(255, 159, 28, 0.03) 34%, rgba(11, 15, 20, 0) 64%)',
        }}
        aria-hidden="true"
      />

      <HeaderBar
        isOnline={serverHealth.status === 'online'}
        onOpenSettings={() => {
          setSecondaryView(null);
          setActiveNav('settings');
        }}
        onLogoClick={() => {
          setSecondaryView(null);
          setActiveNav('home');
        }}
        onLogEvent={appendLog}
      />

      <div className="relative z-10 mx-auto flex w-full max-w-7xl flex-1 gap-6 px-4 pt-5 pb-24 sm:px-6 lg:pb-8">
        {/* Desktop Navigation Rail */}
        <aside
          aria-label="Primary Navigation"
          className="hidden lg:flex lg:w-56 lg:shrink-0 lg:flex-col lg:gap-1.5"
        >
          <div className="nexus-panel sticky top-20 rounded-[24px] p-3 space-y-1.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = !secondaryView && activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSecondaryView(null);
                    setActiveNav(item.id);
                  }}
                  className={`flex min-h-[44px] w-full items-center gap-3 rounded-2xl px-3 py-2 text-sm font-medium transition-all whitespace-nowrap ${
                    active
                      ? 'bg-[#19E6D4]/15 text-[#19E6D4] border border-[#19E6D4]/35'
                      : 'text-[#8995A3] hover:bg-white/[0.04] hover:text-white border border-transparent'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="font-display">{item.label}</span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Main Viewport */}
        <main className="min-w-0 flex-1 space-y-4">
          {/* Native Bridge Error Toast */}
          {bridgeErrorBanner && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-2xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs text-rose-100"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                <p className="truncate">
                  <span className="font-mono font-bold">{bridgeErrorBanner.action}:</span>{' '}
                  {bridgeErrorBanner.message}
                </p>
              </div>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setBridgeErrorBanner(null)}
                className="text-rose-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Last spoken/assistant reply toast */}
          {lastAssistantReply && activeNav === 'home' && !secondaryView && convMessages.length === 0 && (
            <div className="flex items-start justify-between gap-3 rounded-2xl border border-[#19E6D4]/25 bg-[#121A22]/90 px-4 py-3 text-xs text-slate-200">
              <p className="leading-relaxed">{lastAssistantReply}</p>
              <button
                type="button"
                onClick={() => setLastAssistantReply(null)}
                aria-label="Dismiss response"
                className="shrink-0 text-[#8995A3] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Charging Telemetry Banner */}
          {chargingBanner && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#FF9F1C]/35 bg-[#FF9F1C]/10 px-4 py-3 text-xs text-[#FFD294]"
              role="status"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <BatteryCharging className="h-4 w-4 shrink-0 text-[#FF9F1C]" />
                <div className="min-w-0">
                  <p className="font-semibold">
                    Charging: {chargingBanner.wattage}W · {chargingBanner.batteryLevel}% ({chargingBanner.chargeType})
                  </p>
                  <p className="font-mono text-[10px] opacity-85">
                    {chargingBanner.voltageMv} mV · {chargingBanner.currentMa} mA · {chargingBanner.temperatureC}°C
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setChargingBanner(null)} aria-label="Dismiss">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Live Screen Monitor Active Banner */}
          {liveMonitorConfig.enabled && (
            <div
              className="flex items-center justify-between gap-2 rounded-2xl border border-[#19E6D4]/35 bg-[#19E6D4]/12 px-4 py-2.5 text-xs text-[#BFFAF4]"
              role="status"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Eye className="h-4 w-4 shrink-0 text-[#19E6D4] animate-pulse" />
                <span className="truncate">
                  Live Monitor Active{liveMonitorLastApp ? ` · ${liveMonitorLastApp}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleToggleLiveMonitor(false)}
                className="shrink-0 rounded-full border border-[#FF9F1C]/40 bg-[#FF9F1C]/15 px-3 py-1 text-[11px] font-semibold text-[#FFD294]"
              >
                Stop
              </button>
            </div>
          )}

          {/* Air Gesture Toast */}
          {airGestureToast && (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#19E6D4]/35 bg-[#19E6D4]/12 px-4 py-2.5 text-xs text-[#BFFAF4]">
              <div className="flex items-center gap-2">
                <Hand className="h-4 w-4 text-[#19E6D4]" />
                <span>{airGestureToast}</span>
              </div>
              <button type="button" onClick={() => setAirGestureToast(null)} aria-label="Dismiss">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Due Reminder Alerts */}
          {dueAlerts.length > 0 && (
            <div className="space-y-2" role="status">
              {dueAlerts.map((alert) => (
                <div
                  key={alert.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#19E6D4]/35 bg-[#19E6D4]/12 px-4 py-3 text-xs text-[#BFFAF4]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Bell className="h-4 w-4 shrink-0 text-[#19E6D4]" />
                    <p className="font-semibold truncate">Reminder Due: {alert.title}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleSnoozeReminder(alert.id, 10)}
                      className="rounded-full border border-white/15 px-3 py-1 text-[11px]"
                    >
                      Snooze 10m
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleReminderComplete(alert.id)}
                      className="rounded-full bg-[#FF9F1C] px-3 py-1 text-[11px] font-bold text-[#0B0F14]"
                    >
                      Done
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Secondary View Back Header */}
          {secondaryView && (
            <button
              type="button"
              onClick={() => setSecondaryView(null)}
              className="flex items-center gap-1.5 rounded-2xl border border-white/10 bg-[#121A22] px-3.5 py-2 text-xs font-medium text-[#19E6D4]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to {activeNav}
            </button>
          )}

          <ViewErrorBoundary
            viewKey={`${activeNav}-${secondaryView ?? 'main'}`}
            onResetView={() => {
              setSecondaryView(null);
              setActiveNav('home');
            }}
          >
            {secondaryView === 'schedules' && (
              <SchedulesView
                reminders={reminders}
                notificationPermission={notifPermission}
                onRequestNotificationPermission={() => void handleTestPermission('notifications')}
                onAddReminder={handleAddReminder}
                onToggleComplete={handleToggleReminderComplete}
                onSnoozeReminder={handleSnoozeReminder}
                onDeleteReminder={handleDeleteReminder}
                onClearCompleted={handleClearCompletedReminders}
              />
            )}

            {secondaryView === 'vision' && (
              <VisionView
                selectedModel={
                  isLocalGemmaModelId(settings.selectedModel)
                    ? 'gemini-3.5-flash-lite'
                    : settings.selectedModel
                }
                thinkingLevel={settings.thinkingLevel}
                allowVisionUploads={settings.allowVisionUploads}
                ttsEngine={settings.ttsEngine}
                geminiVoice={settings.geminiVoice}
                voiceProfile={settings.voiceProfile}
                selectedVoiceURI={settings.selectedVoiceURI}
                speechLanguage={settings.speechLanguage}
                ttsRate={settings.ttsRate}
                ttsPitch={settings.ttsPitch}
                memories={memories}
                activeConversationId={convSession?.id}
                onEnableVisionUploads={(enabled) =>
                  handleUpdateSettings({ allowVisionUploads: enabled })
                }
                onSaveToMemory={(title, content, category) =>
                  handleAddMemory(title, content, category, false)
                }
                onLogEvent={appendLog}
                onNavigateToChat={(msg) => {
                  setSecondaryView(null);
                  if (msg) {
                    void handleQuickCommand(msg);
                  }
                }}
              />
            )}

            {secondaryView === 'appcontrol' && (
              <AppControlView
                customShortcuts={customShortcuts}
                requireConfirmation={settings.requireConfirmationForActions}
                onAddCustomShortcut={handleAddCustomShortcut}
                onRemoveCustomShortcut={handleRemoveCustomShortcut}
                onTriggerCodeBlack={() => setCodeBlackOpen(true)}
                onLogEvent={appendLog}
              />
            )}

            {secondaryView === 'console' && (
              <DeveloperConsole
                isOnline={isOnline}
                settings={settings}
                telemetry={telemetry}
                permissions={permissions}
                serverStatus={serverStatus}
                serverError={serverHealth.errorReason || serverError}
                logs={logs}
                isRefreshing={isRefreshing}
                onRefresh={() => {
                  void refreshProbes();
                  void serverHealth.retryNow();
                }}
                onClearLogs={() => setLogs([])}
                onTestPermission={(id) => void handleTestPermission(id)}
              />
            )}

            {secondaryView === 'studio' && (
              <CustomizationStudio
                settings={settings}
                onApply={(next) => {
                  setSettings(next);
                  saveSettings(next);
                  applyThemeVariables(next);
                  appendLog('info', 'Studio', `Applied customization (${next.activeCustomPresetId}).`);
                }}
                onClose={() => setSecondaryView(null)}
              />
            )}

            {secondaryView === 'hub' && (
              <ControlHubView
                selectedModel={
                  isLocalGemmaModelId(settings.selectedModel)
                    ? 'gemini-3.5-flash-lite'
                    : settings.selectedModel
                }
                serverOnline={serverHealth.status === 'online'}
                memoryContext={memoryContext}
                memories={memories}
                onClose={() => setSecondaryView(null)}
                onLogEvent={appendLog}
                onPlanUpdated={(plan) => setActiveTaskPlan(plan)}
              />
            )}

            {secondaryView === 'developer' && (
              <DeveloperModeView
                settings={settings}
                onUpdateSettings={handleUpdateSettings}
                onClose={() => setSecondaryView(null)}
                onLogEvent={appendLog}
                initialRestorationReport={updateRestorationReport}
              />
            )}

            {!secondaryView && activeNav === 'home' && (
              <HomeView
                coreState={coreState}
                onSetCoreState={(next) => setCoreState(next)}
                voiceLevel={voiceLevel}
                isListening={isListening}
                isSpeaking={isSpeaking}
                continuousVoiceMode={settings.continuousVoiceMode}
                interimTranscript={interimTranscript}
                onToggleMic={handleToggleMic}
                onToggleContinuousVoice={() =>
                  handleUpdateSettings({ continuousVoiceMode: !settings.continuousVoiceMode })
                }
                serverStatus={serverHealth.status}
                serverError={serverHealth.errorReason}
                onRetryServer={() => void serverHealth.retryNow()}
                agentState={agentState}
                onStopAgent={() => stopActiveAgent('Stopped from Home HUD.')}
                onSaveAgentAsMacro={handleSaveAgentAsMacro}
                activityStats={activityStats}
                permissions={permissions}
                onOpenPermissionSetting={(id) => void handleTestPermission(id)}
                telemetry={
                  telemetry ?? {
                    online: isOnline,
                    standaloneMode: false,
                    platformLabel: 'Android',
                    speechRecognitionSupported: false,
                    speechSynthesisSupported: true,
                    notificationsSupported: false,
                    cameraSupported: false,
                    batteryLevel: null,
                    batteryCharging: null,
                    connectionType: null,
                    indexedDbSupported: true,
                  }
                }
                settings={settings}
                memoryCount={memories.length}
                onNavigate={(section, tab) => handleNavigate(section, tab)}
                onQuickCommand={handleQuickCommand}
                activePlan={activeTaskPlan}
                isPlanningTask={isPlanningTask}
                onPlanTask={(req) => void handlePlanTask(req)}
                onApplyRevisedPlan={handleApplyRevisedPlan}
                onClearActivePlan={handleClearActivePlan}
                activeExecutionRun={activeExecutionRun}
                onStartExecution={(plan) => void handleStartPlanExecution(plan)}
                onPauseExecution={(runId) => pauseExecution(runId)}
                onResumeExecution={(runId) => resumeExecution(runId)}
                onCancelExecution={(runId) => cancelExecution(runId)}
                onApproveStep={(runId, stepId) => resolveStepApproval(runId, stepId, true)}
                onRejectStep={(runId, stepId) => resolveStepApproval(runId, stepId, false)}
                conversationSession={convSession}
                conversationSessions={convSessions}
                conversationMessages={convMessages}
                conversationBackend={convBackend}
                isConversationStreaming={isConvStreaming}
                onNewConversation={() => void handleNewConversation()}
                onSwitchConversation={(id) => void handleSwitchConversation(id)}
                onDeleteConversation={(id) => void handleDeleteConversation(id)}
                onClearAllConversations={() => void handleClearAllConversations()}
                onCancelStream={handleCancelConversationStream}
                onRetryConversationMessage={handleRetryConversationMessage}
                voicePlayback={voicePlayback}
                voiceSession={voiceSession}
                onPauseSpeech={() => {
                  pauseSpeaking();
                }}
                onResumeSpeech={() => {
                  resumeSpeaking();
                }}
                onStopSpeech={() => {
                  stopSpeaking();
                  setIsSpeaking(false);
                  setCoreState((prev) => (prev === 'speaking' ? 'idle' : prev));
                }}
                onAcceptVoiceConsent={() => {
                  handleUpdateSettings({ voiceConsentAccepted: true });
                  voiceSessionManager.setConsentGranted(true);
                  voiceSessionManager.setError(null);
                }}
                onClearVoiceHistory={() => voiceSessionManager.clearHistory()}
                onUpdateSettings={handleUpdateSettings}
                localGemmaStatus={localGemmaStatus}
                cloudAvailable={
                  isOnline &&
                  serverHealth.status !== 'offline' &&
                  serverStatus?.geminiKeyConfigured !== false
                }
                internetOnline={isOnline}
                lastRoutingDecision={lastRoutingDecision}
                onChangeRoutingMode={(mode: HybridRoutingMode) =>
                  handleUpdateSettings({ routingMode: mode })
                }
                onTogglePrivateConversation={() => {
                  const s = convSessionRef.current;
                  if (s) {
                    const nextPrivate = !s.isPrivate;
                    void updateSessionMeta(s.id, { isPrivate: nextPrivate }).then((updated) => {
                      if (updated) {
                        setConvSession(updated);
                        convSessionRef.current = updated;
                      }
                    });
                    appendLog(
                      'info',
                      'Privacy',
                      nextPrivate
                        ? 'Private conversation enabled (Local Gemma by default).'
                        : 'Private conversation disabled.'
                    );
                  } else {
                    handleUpdateSettings({
                      privateConversationMode: !settings.privateConversationMode,
                    });
                  }
                }}
              />
            )}

            {!secondaryView && activeNav === 'skills' && (
              <SkillsView
                initialCategory={skillsInitialCategory}
                onLogEvent={appendLog}
                onRequestSafetyConfirmation={(action) => setPendingSafetyAction(action)}
                onRunAutonomousGoal={handleRunAutonomousGoal}
                onOpenView={(view) => {
                  if (view === 'macros') {
                    setSecondaryView(null);
                    setActiveNav('macros');
                  } else {
                    setSecondaryView(view);
                  }
                }}
              />
            )}

            {!secondaryView && activeNav === 'macros' && (
              <MacrosView
                onLogEvent={appendLog}
                onOpenSchedules={() => setSecondaryView('schedules')}
              />
            )}

            {!secondaryView && activeNav === 'memory' && (
              <MemoryView
                memories={memories}
                storageBackend={memoryBackend}
                shareMemoryWithAI={settings.shareMemoryWithAI}
                nexusProfile={nexusProfile}
                selectedModel={
                  isLocalGemmaModelId(settings.selectedModel)
                    ? 'gemini-3.5-flash-lite'
                    : settings.selectedModel
                }
                recentHistoryText={commandHistory.slice(-10).map((c) => `${c.role}: ${c.text}`)}
                onToggleShareMemory={(enabled) =>
                  handleUpdateSettings({ shareMemoryWithAI: enabled })
                }
                onUpdateNexusProfile={handleUpdateNexusProfile}
                onAddMemory={handleAddMemory}
                onUpdateMemory={handleUpdateMemory}
                onDeleteMemory={handleDeleteMemory}
                onImportMemories={handleImportMemories}
                onClearMemories={handleClearMemories}
                onLogEvent={appendLog}
              />
            )}

            {!secondaryView && activeNav === 'settings' && (
              <SettingsView
                settings={settings}
                permissions={permissions}
                serverStatus={serverStatus}
                serverHealthState={serverHealth.status}
                serverHealthError={serverHealth.errorReason}
                onUpdateSettings={handleUpdateSettings}
                onResetSettings={handleResetSettings}
                onClearAllConversations={handleClearAllConversations}
                onNavigateToConsole={() => setSecondaryView('console')}
                onOpenStudio={() => setSecondaryView('studio')}
                onOpenControlHub={() => setSecondaryView('hub')}
                onOpenDeveloperMode={() => setSecondaryView('developer')}
                onRefreshServer={() => {
                  void serverHealth.retryNow();
                  void refreshProbes();
                }}
                onRefreshPermissions={() => void refreshProbes()}
              />
            )}
          </ViewErrorBoundary>
        </main>
      </div>

      {/* Fixed Safe-Area Bottom Navigation (5 Tabs: Home, Skills, Macros, Memory, Settings) */}
      <nav
        aria-label="Mobile Navigation"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-white/[0.08] bg-[#0B0F14]/92 backdrop-blur-xl pb-safe lg:hidden"
      >
        <div className="mx-auto grid h-16 max-w-lg grid-cols-5 items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = !secondaryView && activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSecondaryView(null);
                  setActiveNav(item.id);
                }}
                className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                  active ? 'text-[#19E6D4]' : 'text-[#8995A3] hover:text-white'
                }`}
              >
                <span
                  className={`flex h-7 w-10 items-center justify-center rounded-full transition-all ${
                    active ? 'bg-[#19E6D4]/20 text-[#19E6D4]' : 'text-[#8995A3]'
                  }`}
                >
                  <Icon className="h-4.5 w-4.5" aria-hidden="true" />
                </span>
                <span className="font-display whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Safety Confirmation Modal */}
      <SafetyConfirmModal
        action={pendingSafetyAction}
        onConfirm={() => {
          const act = pendingSafetyAction;
          setPendingSafetyAction(null);
          if (!act) return;
          recordAuditLog({
            actionType: act.type,
            title: act.title,
            target: act.target,
            status: 'executed',
            executedBy: 'user',
          });
          act.onConfirm();
        }}
        onCancel={() => {
          const act = pendingSafetyAction;
          setPendingSafetyAction(null);
          if (act) {
            recordAuditLog({
              actionType: act.type,
              title: act.title,
              target: act.target,
              status: 'rejected',
              executedBy: 'user',
            });
            act.onCancel?.();
          }
        }}
      />

      {/* Phase 5.3: Hybrid Routing Consent / Manual Selection Modal */}
      <RoutingConsentModal
        decision={pendingRoutingPrompt?.decision ?? null}
        hasLocalHistory={convMessages.some((m) => m.role === 'user' || m.role === 'assistant')}
        onChooseLocal={() => {
          const pending = pendingRoutingPrompt;
          setPendingRoutingPrompt(null);
          if (!pending) return;
          void executeQuickCommandCore(pending.cmd, {
            ...pending.opts,
            skipUserLog: true,
            manualChoice: 'local-gemma',
          });
        }}
        onApproveCloud={({ includeLocalHistory, includeMemories }) => {
          const pending = pendingRoutingPrompt;
          setPendingRoutingPrompt(null);
          if (!pending) return;
          void executeQuickCommandCore(pending.cmd, {
            ...pending.opts,
            skipUserLog: true,
            userApprovedCloudForRequest: true,
            userApprovedLocalHistoryUpload: includeLocalHistory,
            userApprovedMemoryUpload: includeMemories,
          });
        }}
        onCancel={() => {
          const pending = pendingRoutingPrompt;
          setPendingRoutingPrompt(null);
          if (!pending) return;
          void recordTranscriptEvent({
            role: 'system',
            kind: 'status',
            text: 'Request cancelled — no prompt was sent to Cloud Gemini.',
            status: 'cancelled',
            source: 'system',
          });
          appendLog('info', 'HybridRouter', 'User cancelled pending routing choice.');
        }}
      />

      {/* App Lock Modal */}
      {!isUnlocked && isAppLockConfigured(lockSettings) && (
        <AppLockModal
          pinLength={lockSettings.pinLength ?? 4}
          onUnlocked={() => setIsUnlocked(true)}
        />
      )}

      {/* Backend API Session Unlock / Setup Modal */}
      <BackendAuthModal
        authState={backendAuth}
        onAuthenticated={() => {
          void serverHealth.retryNow();
        }}
      />

      {/* Brain Dump Multi-Tasker Modal */}
      <BrainDumpModal
        open={brainDumpOpen}
        initialText={brainDumpInitialText}
        selectedModel={
          isLocalGemmaModelId(settings.selectedModel)
            ? 'gemini-3.5-flash-lite'
            : settings.selectedModel
        }
        speechLanguage={settings.speechLanguage}
        onClose={() => setBrainDumpOpen(false)}
        onSaveMemory={(title, content, category) =>
          handleAddMemory(title, content, category, false)
        }
        onAddQuickReminder={(title, dueAt, repeat) =>
          handleAddReminder(title, dueAt, repeat)
        }
        onReportSummary={(summaryText) => {
          setCommandHistory((prev) => [...prev.slice(-19), { role: 'nexus', text: summaryText }]);
          setLastAssistantReply(summaryText);
        }}
        onLogEvent={appendLog}
      />

      {/* Sentry Security Breach Photo Alert Modal */}
      {sentryBreach && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Sentry Watchdog Security Breach"
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div className="nexus-panel w-full max-w-md rounded-2xl border border-amber-400/50 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-amber-400" aria-hidden="true" />
                <h3 className="font-display text-base font-semibold text-amber-100">
                  NEXUS Sentry Movement Alert
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSentryBreach(null)}
                aria-label="Close sentry alert"
                className="text-slate-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300">
              Motion impulse detected at {new Date(sentryBreach.timestamp).toLocaleTimeString()} (Δ
              {sentryBreach.delta.toFixed(2)} m/s²).
            </p>
            {sentryBreach.base64 ? (
              <img
                src={`data:image/jpeg;base64,${sentryBreach.base64}`}
                alt="Sentry front camera capture"
                className="w-full max-h-64 rounded-xl border border-slate-700 object-cover"
              />
            ) : (
              <div className="rounded-xl border border-white/[0.08] bg-[#141A22] p-3 text-xs text-slate-400">
                Front camera snapshot unavailable (grant Camera permission to enable silent captures).
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  stopSentryModeNative();
                  setSentryBreach(null);
                  appendLog('info', 'Sentry', 'Sentry Watchdog disarmed from breach alert.');
                }}
                className="min-h-[40px] rounded-xl border border-amber-400/40 bg-amber-500/20 px-4 text-xs font-semibold text-amber-100"
              >
                Disarm Sentry
              </button>
              <button
                type="button"
                onClick={() => setSentryBreach(null)}
                className="min-h-[40px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950"
              >
                Acknowledge
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Code Black Deceptive Lockout Overlay */}
      <CodeBlackOverlay
        open={codeBlackOpen}
        onUnlock={() => setCodeBlackOpen(false)}
        onLogEvent={appendLog}
      />
    </div>
  );
}
