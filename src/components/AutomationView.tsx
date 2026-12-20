import React, { useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  CircleDot,
  ExternalLink,
  Eye,
  Info,
  Loader2,
  Play,
  Plus,
  ShieldCheck,
  Square,
  Trash2,
  Workflow,
  XCircle,
} from 'lucide-react';
import {
  isMacroRecordingNative,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  openNativeAccessibilitySettings,
  startMacroRecordingNative,
  stopMacroRecordingNative,
} from '../core/nativeBridge';
import type {
  AutomationRoutine,
  GeminiMaleVoice,
  GeminiModelId,
  LiveMonitorConfig,
  LiveMonitorLogEntry,
  NexusMacro,
  RoutineExecutionLog,
  RoutineStep,
  RoutineStepKind,
  ThinkingLevelPreset,
  TtsEngineMode,
  VoiceProfilePreset,
} from '../core/types';
import {
  loadMacros,
  replayNexusMacro,
  runAutonomousScreenAgent,
  saveMacros,
  type AgentStepLog,
} from '../modules/ai/nexusAdvancedService';
import type { AppShortcut } from '../modules/android/phoneControlService';
import {
  executeApprovedRoutine,
  type RoutineStepOutcome,
} from '../modules/automation/automationService';
import { speakText, unlockAudioPlayback } from '../modules/voice/voiceService';

interface AutomationViewProps {
  routines: AutomationRoutine[];
  logs: RoutineExecutionLog[];
  shortcuts: AppShortcut[];
  activeReminderCount: number;
  selectedModel: GeminiModelId;
  thinkingLevel: ThinkingLevelPreset;
  ttsEngine: TtsEngineMode;
  geminiVoice: GeminiMaleVoice;
  voiceProfile: VoiceProfilePreset;
  selectedVoiceURI: string;
  speechLanguage: string;
  ttsRate: number;
  ttsPitch: number;
  liveMonitorConfig: LiveMonitorConfig;
  liveMonitorLogs: LiveMonitorLogEntry[];
  liveMonitorLastApp: string;
  onToggleLiveMonitor: (
    enabled: boolean,
    customDirective?: string
  ) => { ok: boolean; message: string };
  onUpdateLiveMonitorConfig: (partial: Partial<LiveMonitorConfig>) => void;
  onClearLiveMonitorLogs: () => void;
  onAddRoutine: (routine: AutomationRoutine) => void;
  onDeleteRoutine: (id: string) => void;
  onRecordRun: (routineId: string, log: RoutineExecutionLog) => void;
  onClearLogs: () => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

const STEP_OPTIONS: { kind: RoutineStepKind; label: string }[] = [
  { kind: 'device-telemetry', label: 'Read Battery & Network Status' },
  { kind: 'ai-summary', label: 'Generate Gemini AI Summary' },
  { kind: 'speak-briefing', label: 'Speak Briefing via Male Voice' },
  { kind: 'haptic-cue', label: 'Trigger Haptic Pulse' },
  { kind: 'open-shortcut', label: 'Prepare App Link (YouTube, Maps, etc.)' },
];

export const AutomationView: React.FC<AutomationViewProps> = ({
  routines,
  logs,
  shortcuts,
  activeReminderCount,
  selectedModel,
  thinkingLevel,
  ttsEngine,
  geminiVoice,
  voiceProfile,
  selectedVoiceURI,
  speechLanguage,
  ttsRate,
  ttsPitch,
  liveMonitorConfig,
  liveMonitorLogs,
  liveMonitorLastApp,
  onToggleLiveMonitor,
  onUpdateLiveMonitorConfig,
  onClearLiveMonitorLogs,
  onAddRoutine,
  onDeleteRoutine,
  onRecordRun,
  onClearLogs,
  onLogEvent,
}) => {
  const [showBuilder, setShowBuilder] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [draftSteps, setDraftSteps] = useState<RoutineStep[]>([
    {
      id: 'draft-1',
      kind: 'device-telemetry',
      label: 'Read live battery & network status',
    },
  ]);

  const [pendingRoutine, setPendingRoutine] = useState<AutomationRoutine | null>(null);
  const [runningRoutineName, setRunningRoutineName] = useState<string | null>(null);
  const [stepOutcomes, setStepOutcomes] = useState<RoutineStepOutcome[]>([]);
  const [pendingLinks, setPendingLinks] = useState<AppShortcut[]>([]);

  // Autonomous Screen Agent state
  const [agentGoal, setAgentGoal] = useState('');
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentSteps, setAgentSteps] = useState<AgentStepLog[]>([]);
  const [agentResult, setAgentResult] = useState<string | null>(null);
  const agentAbortRef = useRef<AbortController | null>(null);

  // Macro Skill Recorder state
  const [macros, setMacros] = useState<NexusMacro[]>(() => loadMacros());
  const [isRecordingMacro, setIsRecordingMacro] = useState(() =>
    isNativeAndroidApk() ? isMacroRecordingNative() : false
  );
  const [macroNameInput, setMacroNameInput] = useState('');
  const [macroStatus, setMacroStatus] = useState<string | null>(null);
  const [replayingMacroId, setReplayingMacroId] = useState<string | null>(null);

  const nativeMode = isNativeAndroidApk();
  const accessibilityReady = nativeMode ? isNativeAccessibilityEnabled() : false;

  const handleStartAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    const goal = agentGoal.trim();
    if (!goal || agentRunning) return;

    const controller = new AbortController();
    agentAbortRef.current = controller;
    setAgentRunning(true);
    setAgentSteps([]);
    setAgentResult(null);
    onLogEvent('info', 'ScreenAgent', `Started autonomous goal: "${goal}"`);

    try {
      const outcome = await runAutonomousScreenAgent({
        goal,
        model: selectedModel,
        signal: controller.signal,
        onStep: (st) => setAgentSteps((prev) => [...prev, st]),
      });
      setAgentResult(outcome.finalSummary);
      onLogEvent(
        outcome.completed ? 'info' : 'warn',
        'ScreenAgent',
        outcome.finalSummary
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Screen Agent error.';
      setAgentResult(msg);
      onLogEvent('error', 'ScreenAgent', msg);
    } finally {
      agentAbortRef.current = null;
      setAgentRunning(false);
    }
  };

  const handleStopAgent = () => {
    agentAbortRef.current?.abort();
    setAgentRunning(false);
  };

  const handleToggleMacroRecord = () => {
    if (!nativeMode) {
      setMacroStatus('Macro recording requires the installed Android APK.');
      return;
    }
    if (!accessibilityReady) {
      openNativeAccessibilitySettings();
      setMacroStatus('Opened Accessibility Settings. Enable NEXUS first to record screen gestures.');
      return;
    }
    if (!isRecordingMacro) {
      const ok = startMacroRecordingNative();
      setIsRecordingMacro(ok);
      setMacroStatus(
        ok
          ? 'Recording taps, typing & scrolls across apps... Perform your steps, then tap Stop & Save.'
          : 'Could not start macro recorder.'
      );
    } else {
      const steps = stopMacroRecordingNative();
      setIsRecordingMacro(false);
      if (steps.length === 0) {
        setMacroStatus('Stopped recording, but no UI interactions were captured.');
        return;
      }
      const nextMacro: NexusMacro = {
        id: `macro-${Date.now()}`,
        name: macroNameInput.trim() || `Macro ${macros.length + 1} (${steps.length} steps)`,
        createdAt: new Date().toISOString(),
        steps,
      };
      const updated = [nextMacro, ...macros];
      setMacros(updated);
      saveMacros(updated);
      setMacroNameInput('');
      setMacroStatus(`Saved "${nextMacro.name}" with ${steps.length} recorded actions.`);
      onLogEvent('info', 'MacroRecorder', `Saved macro "${nextMacro.name}".`);
    }
  };

  const handleReplayMacro = async (macro: NexusMacro) => {
    if (!nativeMode || !accessibilityReady) {
      setMacroStatus('Enable NEXUS Accessibility Service in the Phone tab to replay macros.');
      return;
    }
    setReplayingMacroId(macro.id);
    setMacroStatus(`Replaying "${macro.name}"...`);
    try {
      const res = await replayNexusMacro(macro, (msg) => setMacroStatus(msg));
      setMacroStatus(`Finished "${macro.name}": ${res.executed}/${res.total} steps executed.`);
      onLogEvent('info', 'MacroRecorder', `Replayed "${macro.name}" (${res.executed}/${res.total}).`);
    } finally {
      setReplayingMacroId(null);
    }
  };

  const handleDeleteMacro = (id: string) => {
    const updated = macros.filter((m) => m.id !== id);
    setMacros(updated);
    saveMacros(updated);
  };

  const handleAddDraftStep = (kind: RoutineStepKind) => {
    const meta = STEP_OPTIONS.find((s) => s.kind === kind)!;
    setDraftSteps((prev) => [
      ...prev,
      {
        id: `step-${Date.now()}-${prev.length}`,
        kind,
        label: meta.label,
        param:
          kind === 'ai-summary'
            ? 'Give a crisp 2-sentence status update.'
            : kind === 'open-shortcut'
              ? 'youtube'
              : undefined,
      },
    ]);
  };

  const handleSaveRoutine = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || draftSteps.length === 0) return;
    const created: AutomationRoutine = {
      id: `routine-${Date.now()}`,
      name: newName.trim(),
      description: newDesc.trim() || 'Custom user-approved NEXUS routine.',
      triggerLabel: 'Manual · User-approved',
      steps: draftSteps,
    };
    onAddRoutine(created);
    onLogEvent('info', 'Automation', `Created routine "${created.name}".`);
    setNewName('');
    setNewDesc('');
    setDraftSteps([
      {
        id: 'draft-1',
        kind: 'device-telemetry',
        label: 'Read live battery & network status',
      },
    ]);
    setShowBuilder(false);
  };

  const handleApproveAndRun = async () => {
    if (!pendingRoutine) return;
    const routine = pendingRoutine;
    setPendingRoutine(null);
    setRunningRoutineName(routine.name);
    setStepOutcomes([]);
    setPendingLinks([]);
    unlockAudioPlayback();

    const controller = new AbortController();
    onLogEvent('info', 'Automation', `Started approved routine "${routine.name}".`);

    const result = await executeApprovedRoutine({
      routine,
      model: selectedModel,
      thinkingLevel,
      activeReminderCount,
      shortcuts,
      signal: controller.signal,
      onStepUpdate: (outcome) => {
        setStepOutcomes((prev) => [...prev, outcome]);
      },
      onSpeakText: (text) => {
        speakText({
          text,
          language: speechLanguage,
          rate: ttsRate,
          pitch: ttsPitch,
          ttsEngine,
          geminiVoice,
          voiceProfile,
          selectedVoiceURI,
          preferMale: voiceProfile !== 'custom',
        });
      },
    });

    setPendingLinks(result.pendingShortcuts);
    setRunningRoutineName(null);

    const logEntry: RoutineExecutionLog = {
      id: `rlog-${Date.now()}`,
      routineId: routine.id,
      routineName: routine.name,
      timestamp: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }),
      status: result.implemented
        ? result.outcomes.every((o) => o.ok)
          ? 'completed'
          : 'partial'
        : 'cancelled',
      summary: result.summaryText,
    };
    onRecordRun(routine.id, logEntry);
    onLogEvent(
      'info',
      'Automation',
      `Finished "${routine.name}": ${result.summaryText}`
    );
  };

  return (
    <section aria-label="Automation Routines" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Autonomous Agent, Macros &amp; Routines
          </h2>
          <p className="text-xs text-slate-400">
            Observe-Think-Act Screen Agent, Recorded Action Macros &amp; Multi-Step Routines
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowBuilder((prev) => !prev)}
          className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>{showBuilder ? 'Close Builder' : 'New Routine'}</span>
        </button>
      </div>

      {/* Autonomous Screen Agent (Observe-Think-Act) */}
      <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Autonomous Screen Agent (Observe-Think-Act)
            </h3>
          </div>
          <span
            className={`text-[11px] font-medium ${
              accessibilityReady ? 'text-sky-300' : 'text-amber-300'
            }`}
          >
            {nativeMode
              ? accessibilityReady
                ? 'Accessibility Vision Active'
                : 'Accessibility Service OFF'
              : 'APK Required'}
          </span>
        </div>

        <form onSubmit={(e) => void handleStartAgent(e)} className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={agentGoal}
            onChange={(e) => setAgentGoal(e.target.value)}
            placeholder='Describe multi-step UI goal (e.g. "Open Settings and check Wi-Fi")...'
            className="h-11 flex-1 rounded-xl border border-white/12 bg-[#141A22] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
          />
          {agentRunning ? (
            <button
              type="button"
              onClick={handleStopAgent}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-red-400/50 bg-red-500/20 px-4 text-xs font-semibold text-red-100"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Stop Agent</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!agentGoal.trim()}
              className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Run Agent</span>
            </button>
          )}
        </form>

        {(agentSteps.length > 0 || agentResult) && (
          <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-black/25 p-3 text-xs">
            {agentSteps.map((st) => (
              <div key={st.step} className="flex items-start gap-2">
                {st.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-sky-400 mt-0.5" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0 text-amber-300 mt-0.5" />
                )}
                <div>
                  <p className="text-slate-200 font-medium">
                    Step {st.step} [{st.action}]: {st.summary}
                  </p>
                  <p className="text-slate-400 text-[11px]">{st.thought}</p>
                </div>
              </div>
            ))}
            {agentResult && (
              <p className="pt-1 font-medium text-sky-200 border-t border-white/[0.08]">
                Final Status: {agentResult}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Live Screen Monitor & Autonomous Auto-Pilot */}
      <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-cyan-300" aria-hidden="true" />
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-100">
                Live Screen Monitor &amp; Autonomous Action
              </h3>
              <p className="text-[11px] text-slate-400">
                Continuously observes foreground apps via Accessibility and acts automatically
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              const res = onToggleLiveMonitor(!liveMonitorConfig.enabled);
              if (!res.ok) {
                setMacroStatus(res.message);
              }
            }}
            className={`flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 text-xs font-semibold transition-colors ${
              liveMonitorConfig.enabled
                ? 'border border-amber-400/60 bg-amber-500/20 text-amber-100'
                : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
            }`}
          >
            {liveMonitorConfig.enabled ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>Stop Monitoring</span>
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Start Live Monitor</span>
              </>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-400/20 bg-black/25 px-3 py-2 text-xs">
          <span className="text-slate-300">
            Status:{' '}
            <strong className={liveMonitorConfig.enabled ? 'text-cyan-300' : 'text-slate-400'}>
              {liveMonitorConfig.enabled ? 'ACTIVE · Watching Live Screen' : 'Standby'}
            </strong>
          </span>
          {liveMonitorLastApp && (
            <span className="font-mono-tabular text-[11px] text-amber-200">
              App: {liveMonitorLastApp}
            </span>
          )}
        </div>

        <div>
          <label
            htmlFor="live-monitor-directive"
            className="block text-[11px] text-slate-400 mb-1"
          >
            Active Watch Rule / Directive
          </label>
          <input
            id="live-monitor-directive"
            type="text"
            value={liveMonitorConfig.directive}
            onChange={(e) => onUpdateLiveMonitorConfig({ directive: e.target.value })}
            placeholder='e.g. "Skip ads automatically, dismiss popups, and play next video"'
            className="h-11 w-full rounded-xl border border-white/12 bg-[#141A22] px-3.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[
              'Skip ads automatically and dismiss annoying popups.',
              'If YouTube search results are visible, tap the top video automatically.',
              'Read any urgent notification or error dialog on screen aloud.',
            ].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onUpdateLiveMonitorConfig({ directive: preset })}
                className="rounded-lg border border-cyan-400/25 bg-cyan-500/8 px-2.5 py-1 text-[11px] text-cyan-200 hover:border-cyan-400/60 text-left"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs pt-1">
          <label className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/25 px-3 py-2 cursor-pointer">
            <span className="text-slate-200">Instant Ad-Skip</span>
            <input
              type="checkbox"
              checked={liveMonitorConfig.autoSkipAds}
              onChange={(e) => onUpdateLiveMonitorConfig({ autoSkipAds: e.target.checked })}
              className="h-4 w-4 accent-cyan-400"
            />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/25 px-3 py-2 cursor-pointer">
            <span className="text-slate-200">Dismiss Popups</span>
            <input
              type="checkbox"
              checked={liveMonitorConfig.autoDismissPopups}
              onChange={(e) => onUpdateLiveMonitorConfig({ autoDismissPopups: e.target.checked })}
              className="h-4 w-4 accent-cyan-400"
            />
          </label>
          <label className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-black/25 px-3 py-2 cursor-pointer">
            <span className="text-slate-200">Speak Actions</span>
            <input
              type="checkbox"
              checked={liveMonitorConfig.speakAlerts}
              onChange={(e) => onUpdateLiveMonitorConfig({ speakAlerts: e.target.checked })}
              className="h-4 w-4 accent-cyan-400"
            />
          </label>
        </div>

        {liveMonitorLogs.length > 0 && (
          <div className="space-y-1.5 rounded-xl border border-white/[0.08] bg-black/25 p-3 text-xs">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Live Monitor Action Feed</span>
              <button
                type="button"
                onClick={onClearLiveMonitorLogs}
                className="text-slate-400 hover:text-red-300"
              >
                Clear
              </button>
            </div>
            <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
              {liveMonitorLogs.map((item) => (
                <div key={item.id} className="flex items-start justify-between gap-2 text-[11px]">
                  <span className="text-slate-200">
                    <span className="font-mono-tabular text-cyan-300">[{item.action}]</span>{' '}
                    {item.reason}
                  </span>
                  <span className="font-mono-tabular text-slate-500 shrink-0">
                    {item.timestamp}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Macro Skill Recorder */}
      <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CircleDot
              className={`h-4 w-4 ${isRecordingMacro ? 'animate-pulse text-red-400' : 'text-sky-400'}`}
              aria-hidden="true"
            />
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Macro Skill Recorder
            </h3>
          </div>
          <span className="text-[11px] text-slate-400">
            {macros.length} saved macro{macros.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={macroNameInput}
            onChange={(e) => setMacroNameInput(e.target.value)}
            placeholder="Macro name (optional before saving)..."
            className="h-11 flex-1 rounded-xl border border-white/12 bg-[#141A22] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleToggleMacroRecord}
            className={`min-h-[44px] rounded-xl border px-4 text-xs font-semibold transition-colors ${
              isRecordingMacro
                ? 'border-red-400 bg-red-500 text-white'
                : 'border-sky-400/40 bg-sky-500/15 text-sky-100 hover:bg-sky-500/25'
            }`}
          >
            {isRecordingMacro ? 'Stop & Save Macro' : 'Record Actions'}
          </button>
        </div>

        {macroStatus && (
          <p className="text-xs text-sky-200 bg-sky-500/10 border border-sky-400/25 rounded-xl px-3 py-2">
            {macroStatus}
          </p>
        )}

        {macros.length > 0 && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {macros.map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/25 px-3 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-medium text-slate-100 truncate">{m.name}</p>
                  <p className="text-[11px] text-slate-400">{m.steps.length} recorded gestures</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={replayingMacroId === m.id}
                    onClick={() => void handleReplayMacro(m)}
                    className="flex min-h-[34px] items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 text-[11px] font-medium text-sky-100 hover:bg-sky-500/25"
                  >
                    <Play className="h-3 w-3" aria-hidden="true" />
                    <span>{replayingMacroId === m.id ? 'Running...' : 'Replay'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteMacro(m.id)}
                    aria-label={`Delete ${m.name}`}
                    className="p-1.5 text-slate-400 hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {showBuilder && (
        <form
          onSubmit={handleSaveRoutine}
          className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3"
        >
          <p className="font-display text-sm font-semibold text-slate-100">
            Create User-Approved Routine
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              placeholder="Routine Name (e.g. Evening Check)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="h-11 rounded-xl border border-white/12 bg-[#141A22] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
            />
            <input
              type="text"
              placeholder="Short description"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              className="h-11 rounded-xl border border-white/12 bg-[#141A22] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
            />
          </div>

          <div>
            <p className="text-xs text-slate-400 mb-2">Add Action Steps</p>
            <div className="flex flex-wrap gap-1.5">
              {STEP_OPTIONS.map((opt) => (
                <button
                  key={opt.kind}
                  type="button"
                  onClick={() => handleAddDraftStep(opt.kind)}
                  className="min-h-[36px] rounded-lg border border-white/12 bg-black/25 px-2.5 text-xs text-slate-200 hover:border-sky-400/50"
                >
                  + {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            {draftSteps.map((st, idx) => (
              <div
                key={st.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/25 p-2.5 text-xs"
              >
                <span className="text-slate-200">
                  {idx + 1}. {st.label}
                </span>
                <div className="flex items-center gap-2">
                  {(st.kind === 'ai-summary' || st.kind === 'open-shortcut') && (
                    <input
                      type="text"
                      value={st.param ?? ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraftSteps((prev) =>
                          prev.map((item) =>
                            item.id === st.id ? { ...item, param: val } : item
                          )
                        );
                      }}
                      placeholder={
                        st.kind === 'ai-summary' ? 'AI prompt...' : 'App name (youtube, maps...)'
                      }
                      className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2 text-xs text-slate-200"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDraftSteps((prev) => prev.filter((item) => item.id !== st.id))
                    }
                    className="text-slate-400 hover:text-red-300"
                    aria-label="Remove step"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="submit"
              disabled={draftSteps.length === 0}
              className="min-h-[40px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              Save Routine
            </button>
          </div>
        </form>
      )}

      {/* Live Execution Feed */}
      {(runningRoutineName || stepOutcomes.length > 0) && (
        <div className="nexus-panel rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {runningRoutineName ? (
                <Loader2 className="h-4 w-4 animate-spin text-sky-400" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-sky-400" aria-hidden="true" />
              )}
              <span className="font-display text-sm font-semibold text-slate-100">
                {runningRoutineName
                  ? `Running: ${runningRoutineName}`
                  : 'Last Routine Run'}
              </span>
            </div>
            {!runningRoutineName && (
              <button
                type="button"
                onClick={() => {
                  setStepOutcomes([]);
                  setPendingLinks([]);
                }}
                className="text-xs text-slate-400 hover:text-slate-200"
              >
                Dismiss
              </button>
            )}
          </div>

          <div className="space-y-1.5 text-xs">
            {stepOutcomes.map((out) => (
              <div
                key={out.stepId}
                className="flex items-start gap-2 rounded-lg bg-black/25 px-3 py-2"
              >
                {out.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-sky-400 mt-0.5" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0 text-amber-300 mt-0.5" />
                )}
                <div>
                  <p className="font-medium text-slate-200">{out.label}</p>
                  <p className="text-slate-400">{out.output}</p>
                </div>
              </div>
            ))}
          </div>

          {pendingLinks.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {pendingLinks.map((app) => (
                <a
                  key={app.id}
                  href={app.launchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                >
                  <span>Open {app.name}</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Routines Grid */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {routines.map((routine) => (
          <div
            key={routine.id}
            className="nexus-panel rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4"
          >
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Workflow className="h-4 w-4 text-sky-400 shrink-0" aria-hidden="true" />
                  <h3 className="font-display text-sm font-semibold text-slate-100">
                    {routine.name}
                  </h3>
                </div>
                {!routine.isBuiltin && (
                  <button
                    type="button"
                    onClick={() => onDeleteRoutine(routine.id)}
                    aria-label={`Delete ${routine.name}`}
                    className="text-slate-400 hover:text-red-300"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              <p className="text-xs leading-relaxed text-slate-400">
                {routine.description}
              </p>
              <ol className="space-y-1 text-xs text-slate-300 pt-1">
                {routine.steps.map((step, i) => (
                  <li key={step.id}>
                    <span className="text-sky-400 font-mono-tabular">{i + 1}.</span>{' '}
                    {step.label}
                  </li>
                ))}
              </ol>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] pt-3">
              <span className="text-[11px] text-slate-400">
                {routine.lastRunAt ? `Last run: ${routine.lastRunAt}` : routine.triggerLabel}
              </span>
              <button
                type="button"
                disabled={Boolean(runningRoutineName)}
                onClick={() => setPendingRoutine(routine)}
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-sky-400/40 bg-sky-500/15 px-3.5 text-xs font-medium text-sky-100 hover:bg-sky-500/25 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Run Routine</span>
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Execution History Logs */}
      <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Routine Execution Logs
          </h3>
          {logs.length > 0 && (
            <button
              type="button"
              onClick={onClearLogs}
              className="text-xs text-slate-400 hover:text-red-300"
            >
              Clear Logs
            </button>
          )}
        </div>

        {logs.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-400">
            No routine runs recorded yet.
          </p>
        ) : (
          <div className="space-y-2 max-h-52 overflow-y-auto pr-1 text-xs">
            {logs.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-black/25 px-3 py-2"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono-tabular text-slate-500">
                    {entry.timestamp}
                  </span>
                  <span className="font-medium text-slate-200">{entry.routineName}</span>
                </div>
                <span className="text-sky-300">{entry.summary}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-black/25 p-3.5 text-xs leading-relaxed text-slate-400">
        <Info className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" aria-hidden="true" />
        <span>
          Every routine requires your explicit approval before executing. Background OS triggers (boot start, ColorOS battery exemption, Wi-Fi/Bluetooth system toggles) will be wired in the Native Android APK stage.
        </span>
      </div>

      {/* Confirmation Modal */}
      {pendingRoutine && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-routine-title"
        >
          <div className="nexus-panel w-full max-w-md rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-sky-400" aria-hidden="true" />
              <h3
                id="confirm-routine-title"
                className="font-display text-base font-semibold text-slate-100"
              >
                Approve Routine: {pendingRoutine.name}
              </h3>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-black/25 p-3.5 text-xs space-y-1.5 text-slate-300">
              <p className="text-slate-200 font-medium">Steps to execute:</p>
              {pendingRoutine.steps.map((s, idx) => (
                <p key={s.id} className="text-slate-400">
                  {idx + 1}. {s.label}
                </p>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setPendingRoutine(null)}
                className="min-h-[44px] rounded-xl border border-slate-700 px-4 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleApproveAndRun()}
                className="min-h-[44px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                Approve & Run Routine
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
