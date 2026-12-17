import type {
  AutomationRoutine,
  GeminiModelId,
  RoutineExecutionLog,
  ThinkingLevelPreset,
} from '../../core/types';
import { streamGeminiChat } from '../ai/aiService';
import {
  getLiveDeviceSnapshot,
  triggerHapticPulse,
  type AppShortcut,
} from '../android/phoneControlService';

const ROUTINES_KEY = 'nexus_automation_routines_v1';
const ROUTINE_LOGS_KEY = 'nexus_automation_logs_v1';

export const BUILTIN_ROUTINES: AutomationRoutine[] = [
  {
    id: 'routine-morning-briefing',
    name: 'Daily Briefing',
    description:
      'Checks live phone battery/network status, generates a concise Gemini focus tip, and speaks a summary.',
    triggerLabel: 'Manual · User-approved',
    isBuiltin: true,
    steps: [
      {
        id: 'step-1',
        kind: 'device-telemetry',
        label: 'Read live battery & network status',
      },
      {
        id: 'step-2',
        kind: 'ai-summary',
        label: 'Generate brief daily focus insight via Gemini',
        param: 'Give a crisp 2-sentence morning productivity briefing.',
      },
      {
        id: 'step-3',
        kind: 'speak-briefing',
        label: 'Speak briefing aloud via NEXUS Voice',
      },
      {
        id: 'step-4',
        kind: 'haptic-cue',
        label: 'Play gentle completion haptic pulse',
      },
    ],
  },
  {
    id: 'routine-system-check',
    name: 'System & Link Check',
    description:
      'Verifies battery, network link, and haptic motor, then prepares a quick Calendar App Link.',
    triggerLabel: 'Manual · User-approved',
    isBuiltin: true,
    steps: [
      {
        id: 'step-1',
        kind: 'device-telemetry',
        label: 'Probe device battery & network',
      },
      {
        id: 'step-2',
        kind: 'haptic-cue',
        label: 'Test Android haptic pulse',
      },
      {
        id: 'step-3',
        kind: 'open-shortcut',
        label: 'Prepare verified Google Calendar link',
        param: 'calendar',
      },
    ],
  },
];

export function loadRoutines(): AutomationRoutine[] {
  try {
    const raw = window.localStorage.getItem(ROUTINES_KEY);
    if (!raw) return BUILTIN_ROUTINES;
    const parsed = JSON.parse(raw) as AutomationRoutine[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : BUILTIN_ROUTINES;
  } catch {
    return BUILTIN_ROUTINES;
  }
}

export function saveRoutines(routines: AutomationRoutine[]): void {
  try {
    window.localStorage.setItem(ROUTINES_KEY, JSON.stringify(routines));
  } catch {
    // Ignore storage errors
  }
}

export function loadRoutineLogs(): RoutineExecutionLog[] {
  try {
    const raw = window.localStorage.getItem(ROUTINE_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RoutineExecutionLog[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveRoutineLogs(logs: RoutineExecutionLog[]): void {
  try {
    window.localStorage.setItem(ROUTINE_LOGS_KEY, JSON.stringify(logs.slice(0, 30)));
  } catch {
    // Ignore storage errors
  }
}

export interface RoutineStepOutcome {
  stepId: string;
  label: string;
  ok: boolean;
  output: string;
  pendingShortcut?: AppShortcut;
}

export async function executeApprovedRoutine(params: {
  routine: AutomationRoutine;
  model: GeminiModelId;
  thinkingLevel: ThinkingLevelPreset;
  activeReminderCount: number;
  shortcuts: AppShortcut[];
  onStepUpdate: (outcome: RoutineStepOutcome) => void;
  onSpeakText?: (text: string) => void;
  signal: AbortSignal;
}): Promise<{
  outcomes: RoutineStepOutcome[];
  summaryText: string;
  pendingShortcuts: AppShortcut[];
}> {
  const outcomes: RoutineStepOutcome[] = [];
  const pendingShortcuts: AppShortcut[] = [];
  let telemetryLine = '';
  let aiInsightLine = '';

  for (const step of params.routine.steps) {
    if (params.signal.aborted) break;

    if (step.kind === 'device-telemetry') {
      const snap = await getLiveDeviceSnapshot();
      const bat =
        snap.batteryLevel !== null
          ? `Battery ${snap.batteryLevel}%${snap.batteryCharging ? ' (charging)' : ''}`
          : 'Battery API unavailable';
      const net = `${snap.online ? 'Online' : 'Offline'}${
        snap.connectionType ? ` (${snap.connectionType.toUpperCase()})` : ''
      }`;
      telemetryLine = `${bat} · ${net} · ${params.activeReminderCount} active reminders`;
      const outcome: RoutineStepOutcome = {
        stepId: step.id,
        label: step.label,
        ok: true,
        output: telemetryLine,
      };
      outcomes.push(outcome);
      params.onStepUpdate(outcome);
    } else if (step.kind === 'ai-summary') {
      try {
        const res = await streamGeminiChat({
          message:
            step.param?.trim() ||
            'Provide a brief, helpful 2-sentence status briefing for the user.',
          model: params.model,
          thinkingLevel: params.thinkingLevel,
          signal: params.signal,
          onDelta: () => {},
        });
        aiInsightLine = res.fullText.trim();
        const outcome: RoutineStepOutcome = {
          stepId: step.id,
          label: step.label,
          ok: Boolean(aiInsightLine),
          output: aiInsightLine || 'Gemini returned no text.',
        };
        outcomes.push(outcome);
        params.onStepUpdate(outcome);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gemini briefing skipped.';
        const outcome: RoutineStepOutcome = {
          stepId: step.id,
          label: step.label,
          ok: false,
          output: msg,
        };
        outcomes.push(outcome);
        params.onStepUpdate(outcome);
      }
    } else if (step.kind === 'speak-briefing') {
      const spoken = [
        telemetryLine ? `Status: ${telemetryLine}.` : '',
        aiInsightLine || step.param || `Routine ${params.routine.name} completed.`,
      ]
        .filter(Boolean)
        .join(' ');
      if (params.onSpeakText && spoken.trim()) {
        params.onSpeakText(spoken);
      }
      const outcome: RoutineStepOutcome = {
        stepId: step.id,
        label: step.label,
        ok: true,
        output: `Spoken briefing queued (${spoken.slice(0, 90)}${spoken.length > 90 ? '...' : ''})`,
      };
      outcomes.push(outcome);
      params.onStepUpdate(outcome);
    } else if (step.kind === 'haptic-cue') {
      const res = triggerHapticPulse();
      const outcome: RoutineStepOutcome = {
        stepId: step.id,
        label: step.label,
        ok: res.success,
        output: res.message,
      };
      outcomes.push(outcome);
      params.onStepUpdate(outcome);
    } else if (step.kind === 'open-shortcut') {
      const targetKey = (step.param ?? '').toLowerCase();
      const found = params.shortcuts.find(
        (s) =>
          s.id.toLowerCase() === targetKey ||
          s.name.toLowerCase().includes(targetKey)
      );
      if (found) {
        pendingShortcuts.push(found);
      }
      const outcome: RoutineStepOutcome = {
        stepId: step.id,
        label: step.label,
        ok: Boolean(found),
        output: found
          ? `Prepared verified link for ${found.name} (tap Open below to launch).`
          : `Shortcut "${step.param ?? ''}" not found.`,
        pendingShortcut: found,
      };
      outcomes.push(outcome);
      params.onStepUpdate(outcome);
    }
  }

  const succeeded = outcomes.filter((o) => o.ok).length;
  const summaryText = `${succeeded}/${outcomes.length} steps succeeded.`;
  return { outcomes, summaryText, pendingShortcuts };
}
