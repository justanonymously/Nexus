import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookmarkPlus,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  Gamepad2,
  MapPin,
  Phone,
  PlaySquare,
  RefreshCw,
  ShieldCheck,
  Square,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { CoreRenderer } from './core/CoreRenderer';
import type {
  AssistantState,
  DeviceTelemetry,
  NavSection,
  NexusSettings,
  PermissionSnapshot,
} from '../core/types';
import type { ServerConnectionStatus } from '../hooks/useServerHealth';
import type { AgentRunState } from '../modules/agent/screenAgentEngine';
import type { ActivityStatsSnapshot } from '../core/activityStore';
import type { TaskPlan } from '../modules/planner/taskPlannerTypes';
import type { ExecutionRunSnapshot } from '../modules/planner/executionTypes';
import type {
  ConversationMessage,
  ConversationSession,
  ConversationStorageBackend,
} from '../modules/conversation/conversationTypes';
import { TaskPlanPanel } from './TaskPlanPanel';
import { ConversationTranscript } from './ConversationTranscript';
import { VoiceConsolePanel } from './VoiceConsolePanel';
import { ModelRoutingBar } from './ModelRoutingBar';
import type { VoicePlaybackSnapshot } from '../modules/voice/voiceService';
import type { VoiceSessionSnapshot } from '../modules/voice/voiceSessionManager';
import type { HybridRoutingMode } from '../core/types';
import type { LocalGemmaStatus } from '../modules/ai/providers/localGemmaTypes';
import type { HybridRoutingDecision } from '../modules/ai/router/hybridRouter';

interface HomeViewProps {
  coreState: AssistantState;
  onSetCoreState: (state: AssistantState) => void;
  voiceLevel: number;
  isListening: boolean;
  isSpeaking: boolean;
  continuousVoiceMode: boolean;
  interimTranscript: string;
  onToggleMic: () => void;
  onToggleContinuousVoice: () => void;
  serverStatus: ServerConnectionStatus;
  serverError: string | null;
  onRetryServer: () => void;
  agentState: AgentRunState;
  onStopAgent: () => void;
  onSaveAgentAsMacro: () => void;
  activityStats: ActivityStatsSnapshot;
  permissions: PermissionSnapshot[];
  onOpenPermissionSetting: (id: PermissionSnapshot['id']) => void;
  telemetry: DeviceTelemetry;
  settings: NexusSettings;
  memoryCount?: number;
  tasksCount?: number;
  onNavigate: (section: NavSection, skillsTab?: string) => void;
  onQuickCommand: (command: string) => void;
  activePlan?: TaskPlan | null;
  isPlanningTask?: boolean;
  onPlanTask?: (request: string) => void;
  onApplyRevisedPlan?: (planId: string) => void;
  onClearActivePlan?: (planId: string) => void;
  activeExecutionRun?: ExecutionRunSnapshot | null;
  onStartExecution?: (plan: TaskPlan) => void;
  onPauseExecution?: (runId: string) => void;
  onResumeExecution?: (runId: string) => void;
  onCancelExecution?: (runId: string) => void;
  onApproveStep?: (runId: string, stepId: string) => void;
  onRejectStep?: (runId: string, stepId: string) => void;
  conversationSession?: ConversationSession | null;
  conversationSessions?: ConversationSession[];
  conversationMessages?: ConversationMessage[];
  conversationBackend?: ConversationStorageBackend;
  isConversationStreaming?: boolean;
  onNewConversation?: () => void;
  onSwitchConversation?: (conversationId: string) => void;
  onDeleteConversation?: (conversationId: string) => void;
  onClearAllConversations?: () => void;
  onCancelStream?: () => void;
  onRetryConversationMessage?: (message: ConversationMessage) => void;
  voicePlayback?: VoicePlaybackSnapshot;
  voiceSession?: VoiceSessionSnapshot;
  onPauseSpeech?: () => void;
  onResumeSpeech?: () => void;
  onStopSpeech?: () => void;
  onAcceptVoiceConsent?: () => void;
  onClearVoiceHistory?: () => void;
  onUpdateSettings?: (patch: Partial<NexusSettings>) => void;
  localGemmaStatus?: LocalGemmaStatus;
  cloudAvailable?: boolean;
  internetOnline?: boolean;
  lastRoutingDecision?: HybridRoutingDecision | null;
  onChangeRoutingMode?: (mode: HybridRoutingMode) => void;
  onTogglePrivateConversation?: () => void;
}

const CARD_LABELS = ['Live Agent', 'Quick Skills', 'Activity', 'Permissions'];

export const HomeView: React.FC<HomeViewProps> = ({
  coreState,
  onSetCoreState,
  voiceLevel,
  isListening,
  isSpeaking,
  continuousVoiceMode,
  interimTranscript,
  onToggleMic,
  onToggleContinuousVoice,
  serverStatus,
  serverError,
  onRetryServer,
  agentState,
  onStopAgent,
  onSaveAgentAsMacro,
  activityStats,
  permissions,
  onOpenPermissionSetting,
  telemetry,
  settings,
  memoryCount = 0,
  tasksCount = 0,
  onNavigate,
  onQuickCommand,
  activePlan = null,
  isPlanningTask = false,
  onPlanTask,
  onApplyRevisedPlan,
  onClearActivePlan,
  activeExecutionRun = null,
  onStartExecution,
  onPauseExecution,
  onResumeExecution,
  onCancelExecution,
  onApproveStep,
  onRejectStep,
  conversationSession = null,
  conversationSessions = [],
  conversationMessages = [],
  conversationBackend = 'IndexedDB',
  isConversationStreaming = false,
  onNewConversation,
  onSwitchConversation,
  onDeleteConversation,
  onClearAllConversations,
  onCancelStream,
  onRetryConversationMessage,
  voicePlayback,
  voiceSession,
  onPauseSpeech,
  onResumeSpeech,
  onStopSpeech,
  onAcceptVoiceConsent,
  onClearVoiceHistory,
  onUpdateSettings,
  localGemmaStatus,
  cloudAvailable = false,
  internetOnline = true,
  lastRoutingDecision = null,
  onChangeRoutingMode,
  onTogglePrivateConversation,
}) => {
  const [commandText, setCommandText] = useState('');
  const [logExpanded, setLogExpanded] = useState(false);
  const [activeCardIndex, setActiveCardIndex] = useState(0);
  const [savedMacroNotice, setSavedMacroNotice] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const completedSteps = agentState.logs.filter((l) => l.status === 'success').length;
  const progressPct =
    agentState.maxSteps > 0
      ? Math.min(100, Math.round((agentState.currentStep / agentState.maxSteps) * 100))
      : 0;

  const canSaveMacro =
    !agentState.isActive &&
    agentState.status === 'completed' &&
    agentState.logs.some((l) => l.status === 'success' && (l.action === 'tap' || l.action === 'type' || l.action === 'scroll'));

  const handleSubmitCommand = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = commandText.trim();
    if (!trimmed) return;
    onQuickCommand(trimmed);
    setCommandText('');
  };

  const scrollToCard = (idx: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const child = el.children[idx] as HTMLElement | undefined;
    if (child) {
      child.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
      setActiveCardIndex(idx);
    }
  };

  const handleScrollerScroll = () => {
    const el = scrollerRef.current;
    if (!el || el.children.length === 0) return;
    const viewportCenter = el.scrollLeft + el.clientWidth / 2;
    let closestIdx = 0;
    let closestDist = Number.POSITIVE_INFINITY;
    for (let i = 0; i < el.children.length; i++) {
      const child = el.children[i] as HTMLElement;
      const childCenter = child.offsetLeft + child.offsetWidth / 2;
      const dist = Math.abs(childCenter - viewportCenter);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = i;
      }
    }
    setActiveCardIndex(Math.min(CARD_LABELS.length - 1, Math.max(0, closestIdx)));
  };

  // Compute SVG line chart points strictly from real activityStats
  const chartData = useMemo(() => {
    const days = activityStats.days;
    const maxVal = Math.max(1, ...days.map((d) => d.interactions));
    const width = 280;
    const height = 84;
    const padX = 10;
    const padY = 10;
    const stepX = days.length > 1 ? (width - padX * 2) / (days.length - 1) : 0;

    const points = days.map((d, i) => {
      const x = padX + i * stepX;
      const y = height - padY - (d.interactions / maxVal) * (height - padY * 2);
      return { x, y, ...d };
    });

    const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaPath =
      points.length > 0
        ? `M ${points[0].x.toFixed(1)},${height - padY} ` +
          points.map((p) => `L ${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') +
          ` L ${points[points.length - 1].x.toFixed(1)},${height - padY} Z`
        : '';

    return { width, height, padY, points, polyline, areaPath };
  }, [activityStats.days]);

  const accessibilityPerm = permissions.find((p) => p.id === 'accessibility');
  const notifListenerPerm = permissions.find((p) => p.id === 'notification_listener');
  const micPerm = permissions.find((p) => p.id === 'microphone');

  const permTone = (state?: PermissionSnapshot['state']) => {
    if (state === 'granted') return 'text-emerald-400 bg-emerald-500/15 border-emerald-400/30';
    if (state === 'native-only') return 'text-[#8995A3] bg-white/5 border-white/10';
    return 'text-[#FF9F1C] bg-[#FF9F1C]/15 border-[#FF9F1C]/35';
  };

  const permLabel = (state?: PermissionSnapshot['state']) => {
    if (state === 'granted') return 'Granted';
    if (state === 'native-only') return 'APK Only';
    if (state === 'denied') return 'Denied';
    return 'Missing';
  };

  const quickSkills = [
    {
      id: 'youtube',
      label: 'YouTube',
      sub: 'Search & play',
      icon: PlaySquare,
      color: 'text-rose-400 bg-rose-500/15 border-rose-500/25',
      onClick: () => onNavigate('skills', 'entertainment'),
    },
    {
      id: 'roblox',
      label: 'Roblox',
      sub: 'Deep link vault',
      icon: Gamepad2,
      color: 'text-[#FF9F1C] bg-[#FF9F1C]/15 border-[#FF9F1C]/25',
      onClick: () => onNavigate('skills', 'entertainment'),
    },
    {
      id: 'calls',
      label: 'Calls',
      sub: 'Dial & contacts',
      icon: Phone,
      color: 'text-[#19E6D4] bg-[#19E6D4]/15 border-[#19E6D4]/25',
      onClick: () => onNavigate('skills', 'communication'),
    },
    {
      id: 'maps',
      label: 'Maps',
      sub: 'Turn-by-turn',
      icon: MapPin,
      color: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/25',
      onClick: () => onNavigate('skills', 'navigation'),
    },
    {
      id: 'files',
      label: 'Files',
      sub: 'Find & manage',
      icon: FolderOpen,
      color: 'text-sky-400 bg-sky-500/15 border-sky-500/25',
      onClick: () => onNavigate('skills', 'files'),
    },
    {
      id: 'routines',
      label: 'Routines',
      sub: 'Schedules & macros',
      icon: CalendarClock,
      color: 'text-violet-400 bg-violet-500/15 border-violet-500/25',
      onClick: () => onNavigate('macros'),
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 pb-24 text-white">
      {/* SERVER OFFLINE BANNER */}
      {serverStatus === 'offline' && (
        <div className="flex items-center justify-between gap-3 rounded-[24px] border border-[#FF9F1C]/35 bg-[#FF9F1C]/10 px-4 py-3 shadow-lg">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-[#FF9F1C]/20 text-[#FF9F1C]">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#FF9F1C]">
                Server Offline · Local Fallback Active
              </p>
              <p className="truncate text-xs text-slate-300">
                {serverError || 'Device actions (apps, torch, volume, alarms, calls) still work.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRetryServer}
            className="flex shrink-0 items-center gap-1.5 rounded-2xl bg-[#FF9F1C] px-3 py-2 text-xs font-bold text-[#0B0F14] transition-transform active:scale-95"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* CONFIGURABLE DASHBOARD WIDGETS (visibility, order, sizing) */}
      {(settings.dashboardWidgets ?? []).filter((w) => w.visible).map((widget) => {
        const sizePad =
          widget.size === 'compact'
            ? 'p-3'
            : widget.size === 'large'
              ? 'p-5'
              : 'p-4';
        if (widget.id === 'orb') {
          const scaleFactor =
            (settings.orbSizeScale ?? 1) *
            (widget.size === 'compact' ? 0.85 : widget.size === 'large' ? 1.04 : 0.94);
          return (
            <div key={widget.id} style={{ transform: `scale(${scaleFactor})`, transformOrigin: 'center top' }}>
              <CoreRenderer
                appearance={settings.coreAppearance}
                quality={settings.coreQuality}
                state={coreState}
                density={settings.coreDensity}
                orbShape={settings.orbShape}
                speedScale={settings.orbSpeedScale}
                primaryColor={settings.customPrimaryColor}
                amberColor={settings.customAmberColor}
                assistantName={settings.assistantName}
                voiceLevel={voiceLevel}
                batteryLevel={telemetry.batteryLevel}
                batteryCharging={telemetry.batteryCharging}
                isOnline={serverStatus === 'online'}
                reducedMotion={settings.reducedMotion}
                onCycleState={onSetCoreState}
              />
            </div>
          );
        }
        if (widget.id === 'status') {
          return (
            <div key={widget.id} className={`nexus-panel flex items-center justify-between gap-2 rounded-[24px] ${sizePad} text-xs`}>
              <span className="font-mono uppercase tracking-wider text-[#8995A3]">
                {settings.assistantName || 'NEXUS'} · {serverStatus}
              </span>
              <span className="font-mono text-[#19E6D4]">
                BAT {telemetry.batteryLevel !== null ? `${telemetry.batteryLevel}%` : '—'} · {coreState.toUpperCase()}
              </span>
            </div>
          );
        }
        if (widget.id === 'memory-peek') {
          return (
            <button
              key={widget.id}
              type="button"
              onClick={() => onNavigate('memory')}
              className={`nexus-panel-interactive flex w-full items-center justify-between rounded-[24px] ${sizePad} text-left text-xs`}
            >
              <span className="font-semibold text-white">Active Memory Vault</span>
              <span className="font-mono text-[#19E6D4]">{memoryCount} saved</span>
            </button>
          );
        }
        if (widget.id === 'tasks-peek') {
          return (
            <button
              key={widget.id}
              type="button"
              onClick={() => onNavigate('macros')}
              className={`nexus-panel-interactive flex w-full items-center justify-between rounded-[24px] ${sizePad} text-left text-xs`}
            >
              <span className="font-semibold text-white">Tasks & Automation</span>
              <span className="font-mono text-[#FF9F1C]">{tasksCount} queued · {agentState.status}</span>
            </button>
          );
        }
        if (widget.id === 'quick-actions') {
          return (
            <div key={widget.id} className={`nexus-panel grid grid-cols-3 gap-2 rounded-[24px] ${sizePad}`}>
              {quickSkills.slice(0, 6).map((qa) => {
                const Icon = qa.icon;
                return (
                  <button
                    key={qa.id}
                    type="button"
                    onClick={qa.onClick}
                    className="flex flex-col items-center gap-1 rounded-2xl border border-white/10 bg-black/25 p-2.5 text-center"
                  >
                    <Icon className="h-4 w-4 text-[#19E6D4]" />
                    <span className="text-[10px] font-semibold text-white">{qa.label}</span>
                  </button>
                );
              })}
            </div>
          );
        }
        return (
          /* voice widget (Phase 4.9 Advanced Voice Intelligence Console) */
          <VoiceConsolePanel
            key={widget.id}
            isListening={isListening}
            isSpeaking={isSpeaking}
            voiceLevel={voiceLevel}
            interimTranscript={interimTranscript}
            playback={
              voicePlayback ?? {
                status: isSpeaking ? 'speaking' : 'idle',
                playbackId: null,
                activeText: '',
                charIndex: 0,
                language: settings.speechLanguage,
                volume: settings.ttsVolume ?? 1,
                rate: settings.ttsRate,
              }
            }
            voiceSession={
              voiceSession ?? {
                consentGranted: Boolean(settings.voiceConsentAccepted),
                listening: isListening,
                activeSessionId: null,
                autoRearmArmed: continuousVoiceMode,
                foregroundSessionActive: Boolean(settings.foregroundVoiceSessionEnabled),
                lastError: null,
                detectedLanguage: 'english',
                partialTranscript: interimTranscript,
                history: [],
                capabilities: {
                  isApk: false,
                  asrBackend: telemetry.speechRecognitionSupported ? 'web-speech' : 'unavailable',
                  ttsBackend: telemetry.speechSynthesisSupported ? 'web-speech-synthesis' : 'unavailable',
                  speechRecognitionAvailable: telemetry.speechRecognitionSupported,
                  speechSynthesisAvailable: telemetry.speechSynthesisSupported,
                  microphonePermission: 'prompt',
                  foregroundVoiceSupported: false,
                  foregroundVoiceRunning: false,
                  activeSessionId: null,
                  supportedLanguages: ['auto', 'en-US', 'en-IN', 'hi-IN'],
                },
              }
            }
            settings={settings}
            sizePad={sizePad}
            commandText={commandText}
            onChangeCommandText={setCommandText}
            onSubmitCommand={handleSubmitCommand}
            onToggleMic={onToggleMic}
            onToggleAutoMode={onToggleContinuousVoice}
            onPauseSpeech={onPauseSpeech ?? (() => {})}
            onResumeSpeech={onResumeSpeech ?? (() => {})}
            onStopSpeech={onStopSpeech ?? (() => {})}
            onAcceptConsent={onAcceptVoiceConsent ?? (() => {})}
            onOpenMicPermission={() => onOpenPermissionSetting('microphone')}
            onClearVoiceHistory={onClearVoiceHistory ?? (() => {})}
            onUpdateSettings={onUpdateSettings ?? (() => {})}
          />
        );
      })}

      {/* INTELLIGENT LOCAL/CLOUD ROUTING BAR (Phase 5.3) */}
      {localGemmaStatus && onChangeRoutingMode && onTogglePrivateConversation && (
        <ModelRoutingBar
          routingMode={settings.routingMode}
          privateConversation={Boolean(conversationSession?.isPrivate || settings.privateConversationMode)}
          shareMemoryWithAI={settings.shareMemoryWithAI}
          allowCloudHistoryUpload={settings.allowCloudHistoryUpload}
          localStatus={localGemmaStatus}
          cloudAvailable={cloudAvailable}
          internetOnline={internetOnline}
          lastDecision={lastRoutingDecision}
          onChangeMode={onChangeRoutingMode}
          onTogglePrivate={onTogglePrivateConversation}
          onToggleCloudHistory={() => onUpdateSettings?.({ allowCloudHistoryUpload: !settings.allowCloudHistoryUpload })}
          onOpenSettings={() => onNavigate('settings')}
        />
      )}

      {/* PERSISTENT LIVE CONVERSATION TRANSCRIPT (Phase 4.2.1) */}
      {onNewConversation &&
        onSwitchConversation &&
        onDeleteConversation &&
        onClearAllConversations &&
        onCancelStream &&
        onRetryConversationMessage && (
          <ConversationTranscript
            session={conversationSession}
            sessions={conversationSessions}
            messages={conversationMessages}
            backend={conversationBackend}
            isStreaming={isConversationStreaming}
            assistantName={settings.assistantName || 'NEXUS'}
            onNewConversation={onNewConversation}
            onSwitchConversation={onSwitchConversation}
            onDeleteConversation={onDeleteConversation}
            onClearAllConversations={onClearAllConversations}
            onCancelStream={onCancelStream}
            onRetryMessage={onRetryConversationMessage}
          />
        )}

      {/* SWIPEABLE HUD CARDS */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between px-1">
          <span className="font-mono text-[11px] uppercase tracking-wider text-[#8995A3]">
            {CARD_LABELS[activeCardIndex]}
          </span>
          <div className="flex items-center gap-1.5" role="tablist" aria-label="Dashboard Cards">
            {CARD_LABELS.map((label, idx) => (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={activeCardIndex === idx}
                aria-label={label}
                onClick={() => scrollToCard(idx)}
                className={`h-1.5 rounded-full transition-all ${
                  activeCardIndex === idx ? 'w-6 bg-[#19E6D4]' : 'w-1.5 bg-white/20'
                }`}
              />
            ))}
          </div>
        </div>

        <div
          ref={scrollerRef}
          onScroll={handleScrollerScroll}
          className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-2 scrollbar-none"
        >
          {/* CARD 1: LIVE AGENT ACTIVITY */}
          <div className="nexus-panel w-[90%] shrink-0 snap-center rounded-[24px] p-4 sm:w-[420px]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[#19E6D4]" />
                <h3 className="font-display text-sm font-semibold text-white">
                  Live Agent Activity
                </h3>
              </div>
              <span
                className={`font-mono text-[10px] uppercase tracking-wider ${
                  agentState.isActive
                    ? 'text-[#19E6D4]'
                    : agentState.status === 'failed'
                      ? 'text-rose-400'
                      : agentState.status === 'completed'
                        ? 'text-emerald-400'
                        : 'text-[#8995A3]'
                }`}
              >
                {agentState.status}
              </span>
            </div>

            <div className="mt-3 space-y-2.5">
              <p className="line-clamp-2 text-xs text-slate-200">
                {agentState.goal || 'No active task. Issue a multi-step command to start the Observe → Think → Act agent.'}
              </p>

              {/* Progress */}
              <div className="space-y-1">
                <div className="flex items-center justify-between font-mono text-[10px] text-[#8995A3]">
                  <span>
                    Step {agentState.currentStep}/{agentState.maxSteps}
                  </span>
                  <span>{completedSteps} completed</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      agentState.status === 'failed' ? 'bg-rose-500' : 'bg-[#19E6D4]'
                    }`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>

              {agentState.diagnosisHint && (
                <p className="rounded-xl border border-[#FF9F1C]/30 bg-[#FF9F1C]/10 px-2.5 py-1.5 text-[11px] text-[#FFD294]">
                  {agentState.diagnosisHint}
                </p>
              )}

              {activePlan && (
                <TaskPlanPanel
                  plan={activePlan}
                  compact
                  executionRun={activeExecutionRun}
                  onApplyRevised={onApplyRevisedPlan}
                  onClear={onClearActivePlan}
                  onStartExecution={onStartExecution}
                  onPauseExecution={onPauseExecution}
                  onResumeExecution={onResumeExecution}
                  onCancelExecution={onCancelExecution}
                  onApproveStep={onApproveStep}
                  onRejectStep={onRejectStep}
                />
              )}

              {onPlanTask && (
                <button
                  type="button"
                  disabled={isPlanningTask}
                  onClick={() => {
                    const seed = commandText.trim() || agentState.goal.trim();
                    if (seed) {
                      onPlanTask(seed);
                      setCommandText('');
                    } else {
                      onNavigate('home');
                    }
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#19E6D4]/30 bg-[#19E6D4]/10 px-2.5 py-1.5 font-mono text-[10px] font-semibold text-[#19E6D4] transition-opacity disabled:opacity-50"
                >
                  {isPlanningTask ? 'Analyzing & Validating Plan…' : 'Plan Command (No Auto-Execute)'}
                </button>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {agentState.isActive && (
                  <button
                    type="button"
                    onClick={onStopAgent}
                    className="flex items-center gap-1.5 rounded-2xl bg-rose-500 px-3.5 py-2 text-xs font-bold text-white shadow-lg shadow-rose-500/25 active:scale-95"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    STOP
                  </button>
                )}

                {canSaveMacro && (
                  <button
                    type="button"
                    onClick={() => {
                      onSaveAgentAsMacro();
                      setSavedMacroNotice(true);
                      setTimeout(() => setSavedMacroNotice(false), 2400);
                    }}
                    className="flex items-center gap-1.5 rounded-2xl border border-[#19E6D4]/40 bg-[#19E6D4]/15 px-3 py-1.5 text-[11px] font-semibold text-[#19E6D4]"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    {savedMacroNotice ? 'Saved to Macros' : 'Save as Macro'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setLogExpanded((v) => !v)}
                  className="ml-auto flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 font-mono text-[10px] text-[#8995A3] hover:text-white"
                >
                  Log ({agentState.logs.length})
                  {logExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                </button>
              </div>

              {logExpanded && (
                <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-2xl border border-white/[0.08] bg-[#0B0F14]/90 p-2.5 font-mono text-[10px]">
                  {agentState.logs.length === 0 ? (
                    <p className="text-[#8995A3]">Execution log is empty.</p>
                  ) : (
                    agentState.logs.map((item) => (
                      <div key={item.id} className="flex items-start justify-between gap-2">
                        <span className="text-slate-300">
                          <span className="text-[#19E6D4]">#{item.stepNumber}</span> {item.action}
                          {item.target ? ` → ${item.target}` : ''}
                        </span>
                        <span
                          className={
                            item.status === 'success'
                              ? 'text-emerald-400'
                              : item.status === 'failed'
                                ? 'text-rose-400'
                                : 'text-[#FF9F1C]'
                          }
                        >
                          {item.status}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>

          {/* CARD 2: QUICK SKILLS (6 TILES) */}
          <div className="nexus-panel w-[90%] shrink-0 snap-center rounded-[24px] p-4 sm:w-[420px]">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-white">Quick Skills</h3>
              <button
                type="button"
                onClick={() => onNavigate('skills')}
                className="font-mono text-[10px] text-[#19E6D4]"
              >
                All skills →
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {quickSkills.map((tile) => {
                const Icon = tile.icon;
                return (
                  <button
                    key={tile.id}
                    type="button"
                    onClick={tile.onClick}
                    className="flex flex-col items-start rounded-2xl border border-white/[0.08] bg-[#0B0F14]/70 p-2.5 text-left transition-all hover:border-[#19E6D4]/35 active:scale-[0.98]"
                  >
                    <div className={`mb-2 rounded-xl border p-1.5 ${tile.color}`}>
                      <Icon className="h-4 w-4" />
                    </div>
                    <span className="text-xs font-semibold text-white">{tile.label}</span>
                    <span className="truncate font-mono text-[9px] text-[#8995A3]">{tile.sub}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* CARD 3: ACTIVITY STATISTICS (REAL DATA ONLY) */}
          <div className="nexus-panel w-[90%] shrink-0 snap-center rounded-[24px] p-4 sm:w-[420px]">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-white">
                Activity Statistics
              </h3>
              <span className="font-mono text-[10px] text-[#8995A3]">Last 7 days</span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 p-2.5">
                <p className="font-mono text-[10px] text-[#8995A3]">Today Done</p>
                <p className="font-mono text-lg font-bold text-[#19E6D4]">
                  {activityStats.dailyTasksCompleted}
                </p>
              </div>
              <div className="rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 p-2.5">
                <p className="font-mono text-[10px] text-[#8995A3]">Interactions</p>
                <p className="font-mono text-lg font-bold text-white">
                  {activityStats.totalInteractions}
                </p>
              </div>
              <div className="rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 p-2.5">
                <p className="font-mono text-[10px] text-[#8995A3]">Successful</p>
                <p className="font-mono text-lg font-bold text-emerald-400">
                  {activityStats.successfulTasks}
                </p>
              </div>
              <div className="rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 p-2.5">
                <p className="font-mono text-[10px] text-[#8995A3]">Failed</p>
                <p className="font-mono text-lg font-bold text-rose-400">
                  {activityStats.failedTasks}
                </p>
              </div>
            </div>

            {/* Real inline SVG daily usage line chart */}
            <div className="mt-3 rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 p-2.5">
              <svg
                viewBox={`0 0 ${chartData.width} ${chartData.height}`}
                className="h-20 w-full overflow-visible"
                role="img"
                aria-label="Daily NEXUS usage line chart"
              >
                <defs>
                  <linearGradient id="nexusUsageFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#19E6D4" stopOpacity="0.32" />
                    <stop offset="100%" stopColor="#19E6D4" stopOpacity="0" />
                  </linearGradient>
                </defs>
                {chartData.areaPath && (
                  <path d={chartData.areaPath} fill="url(#nexusUsageFill)" />
                )}
                {chartData.polyline && (
                  <polyline
                    points={chartData.polyline}
                    fill="none"
                    stroke="#19E6D4"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
                {chartData.points.map((pt) => (
                  <circle
                    key={pt.date}
                    cx={pt.x}
                    cy={pt.y}
                    r="2.8"
                    fill={pt.interactions > 0 ? '#19E6D4' : '#334155'}
                  />
                ))}
              </svg>
              <div className="mt-1 flex justify-between font-mono text-[9px] text-[#8995A3]">
                {activityStats.days.map((d) => (
                  <span key={d.date}>{d.label}</span>
                ))}
              </div>
            </div>
          </div>

          {/* CARD 4: PERMISSIONS HEALTH */}
          <div className="nexus-panel w-[90%] shrink-0 snap-center rounded-[24px] p-4 sm:w-[420px]">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#19E6D4]" />
                <h3 className="font-display text-sm font-semibold text-white">
                  Permissions Health
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="font-mono text-[10px] text-[#19E6D4]"
              >
                Diagnostics →
              </button>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => onOpenPermissionSetting('accessibility')}
                className="flex w-full items-center justify-between rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 px-3 py-2.5 text-left"
              >
                <span className="text-xs text-slate-200">Accessibility Service</span>
                <span className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${permTone(accessibilityPerm?.state)}`}>
                  {permLabel(accessibilityPerm?.state)}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onOpenPermissionSetting('notification_listener')}
                className="flex w-full items-center justify-between rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 px-3 py-2.5 text-left"
              >
                <span className="text-xs text-slate-200">Notification Listener</span>
                <span className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${permTone(notifListenerPerm?.state)}`}>
                  {permLabel(notifListenerPerm?.state)}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onOpenPermissionSetting('microphone')}
                className="flex w-full items-center justify-between rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 px-3 py-2.5 text-left"
              >
                <span className="text-xs text-slate-200">Microphone</span>
                <span className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${permTone(micPerm?.state)}`}>
                  {permLabel(micPerm?.state)}
                </span>
              </button>

              <button
                type="button"
                onClick={onRetryServer}
                className="flex w-full items-center justify-between rounded-2xl border border-white/[0.06] bg-[#0B0F14]/70 px-3 py-2.5 text-left"
              >
                <span className="flex items-center gap-1.5 text-xs text-slate-200">
                  {serverStatus === 'online' ? (
                    <Wifi className="h-3.5 w-3.5 text-[#19E6D4]" />
                  ) : (
                    <WifiOff className="h-3.5 w-3.5 text-[#FF9F1C]" />
                  )}
                  Backend Connection
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                    serverStatus === 'online'
                      ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-400'
                      : 'border-[#FF9F1C]/35 bg-[#FF9F1C]/15 text-[#FF9F1C]'
                  }`}
                >
                  {serverStatus === 'online' ? 'Online' : serverStatus === 'checking' ? 'Checking' : 'Offline'}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
