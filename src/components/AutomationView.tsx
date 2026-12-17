import React, { useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  Workflow,
  XCircle,
} from 'lucide-react';
import type {
  AutomationRoutine,
  GeminiMaleVoice,
  GeminiModelId,
  RoutineExecutionLog,
  RoutineStep,
  RoutineStepKind,
  ThinkingLevelPreset,
  TtsEngineMode,
  VoiceProfilePreset,
} from '../core/types';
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
      status: result.outcomes.every((o) => o.ok) ? 'completed' : 'partial',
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
            Automation Routines
          </h2>
          <p className="text-xs text-slate-400">
            Stage 6 · User-approved multi-step routines with live execution logs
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
              className="h-11 rounded-xl border border-slate-700/80 bg-[#060B16] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
            />
            <input
              type="text"
              placeholder="Short description"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              className="h-11 rounded-xl border border-slate-700/80 bg-[#060B16] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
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
                  className="min-h-[36px] rounded-lg border border-slate-700/80 bg-[#060B16]/80 px-2.5 text-xs text-slate-200 hover:border-sky-400/50"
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
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#060B16]/75 p-2.5 text-xs"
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
                className="flex items-start gap-2 rounded-lg bg-[#060B16]/80 px-3 py-2"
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

            <div className="flex items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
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
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#060B16]/75 px-3 py-2"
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

      <div className="flex items-start gap-2.5 rounded-xl border border-slate-800/80 bg-[#060B16]/70 p-3.5 text-xs leading-relaxed text-slate-400">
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

            <div className="rounded-xl border border-slate-800 bg-[#060B16]/85 p-3.5 text-xs space-y-1.5 text-slate-300">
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
