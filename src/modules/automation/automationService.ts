/**
 * NEXUS Phase 5.1 — Proactive Intelligence & Automation Service
 *
 * Implements:
 *   - Proactive suggestion generation from memory and unfinished tasks
 *   - Event trigger evaluation with condition guards (battery, charging, network, time-window)
 *   - Duplicate event prevention and cooldowns
 *   - Routine intelligence & streak management
 *   - Quiet hours and notification deduplication
 *   - Checkpoint persistence and restart recovery
 */

import type {
  AutomationRoutine,
  GeminiModelId,
  MemoryEntry,
  RoutineExecutionLog,
  RoutineStepKind,
  ScheduleReminder,
  ThinkingLevelPreset,
} from '../../core/types.ts';
import type { TaskPlan } from '../planner/taskPlannerTypes.ts';
import type { AppShortcut } from '../android/phoneControlService.ts';
import type {
  AutomationRule,
  PersonalRoutine,
  ProactiveSuggestion,
  ProactiveNotificationConfig,
  AutomationStateSnapshot,
  AutomationCondition,
} from './automationTypes.ts';

const AUTOMATION_STORAGE_KEY = 'nexus_automation_state_v1';
const LEGACY_ROUTINES_STORAGE_KEY = 'nexus_routines_v1';
const LEGACY_ROUTINE_LOGS_STORAGE_KEY = 'nexus_routine_logs_v1';
const PERSONAL_ROUTINE_LOGS_STORAGE_KEY = 'nexus_personal_routine_logs_v1';

const DEFAULT_NOTIFICATION_CONFIG: ProactiveNotificationConfig = {
  quietHoursStart: '22:00',
  quietHoursEnd: '07:00',
  hidePrivateContentOnLockScreen: true,
  groupByCategory: true,
  suppressDuplicates: true,
};

export function loadAutomationState(): AutomationStateSnapshot {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(AUTOMATION_STORAGE_KEY) : null;
    const defaults = getDefaultAutomationState();
    if (!raw) {
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<AutomationStateSnapshot>;
    return {
      rules: Array.isArray(parsed.rules) ? parsed.rules : defaults.rules,
      routines: Array.isArray(parsed.routines) && parsed.routines.length > 0 ? parsed.routines : defaults.routines,
      suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions : defaults.suggestions,
      notificationConfig: {
        ...DEFAULT_NOTIFICATION_CONFIG,
        ...(parsed.notificationConfig ?? {}),
      },
      activeWorkflows: Array.isArray(parsed.activeWorkflows) ? parsed.activeWorkflows : defaults.activeWorkflows,
    };
  } catch {
    return getDefaultAutomationState();
  }
}

export function saveAutomationState(state: AutomationStateSnapshot): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(AUTOMATION_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage errors
  }
}

const DEFAULT_AUTOMATION_ROUTINES: AutomationRoutine[] = [
  {
    id: 'builtin-morning-briefing',
    name: 'Morning Briefing',
    description: 'Read live battery & network status, review reminders, and prepare an executive summary.',
    triggerLabel: 'Manual / Daily 08:00',
    isBuiltin: true,
    steps: [
      { id: 'mb-1', kind: 'device-telemetry', label: 'Read live battery & network status' },
      { id: 'mb-2', kind: 'ai-summary', label: 'Generate briefing summary' },
      { id: 'mb-3', kind: 'speak-briefing', label: 'Speak briefing via voice output' },
    ],
  },
  {
    id: 'builtin-evening-checkin',
    name: 'Evening Check-In',
    description: 'Check device diagnostics and summarize open reminders before quiet hours.',
    triggerLabel: 'Manual / Daily 21:30',
    isBuiltin: true,
    steps: [
      { id: 'ec-1', kind: 'device-telemetry', label: 'Inspect battery & connectivity status' },
      { id: 'ec-2', kind: 'ai-summary', label: 'Summarize pending reminders' },
    ],
  },
];

function isValidAutomationRoutine(value: unknown): value is AutomationRoutine {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<AutomationRoutine>;
  return (
    typeof r.id === 'string' &&
    typeof r.name === 'string' &&
    typeof r.description === 'string' &&
    typeof r.triggerLabel === 'string' &&
    Array.isArray(r.steps) &&
    r.steps.every(
      (s) =>
        s &&
        typeof s === 'object' &&
        typeof (s as { id?: unknown }).id === 'string' &&
        typeof (s as { label?: unknown }).label === 'string' &&
        typeof (s as { kind?: unknown }).kind === 'string'
    )
  );
}

function isValidRoutineExecutionLog(value: unknown): value is RoutineExecutionLog {
  if (!value || typeof value !== 'object') return false;
  const l = value as Partial<RoutineExecutionLog>;
  return (
    typeof l.id === 'string' &&
    typeof l.routineId === 'string' &&
    typeof l.routineName === 'string' &&
    typeof l.timestamp === 'string' &&
    (l.status === 'completed' || l.status === 'cancelled' || l.status === 'partial') &&
    typeof l.summary === 'string'
  );
}

export function loadRoutines(): AutomationRoutine[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(LEGACY_ROUTINES_STORAGE_KEY) : null;
    if (!raw) return DEFAULT_AUTOMATION_ROUTINES;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return DEFAULT_AUTOMATION_ROUTINES;
    const valid = parsed.filter(isValidAutomationRoutine);
    return valid.length > 0 ? valid : DEFAULT_AUTOMATION_ROUTINES;
  } catch {
    return DEFAULT_AUTOMATION_ROUTINES;
  }
}

export function saveRoutines(routines: AutomationRoutine[]): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LEGACY_ROUTINES_STORAGE_KEY, JSON.stringify(routines));
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadRoutineLogs(): RoutineExecutionLog[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(LEGACY_ROUTINE_LOGS_STORAGE_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isValidRoutineExecutionLog) : [];
  } catch {
    return [];
  }
}

export function saveRoutineLogs(logs: RoutineExecutionLog[]): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LEGACY_ROUTINE_LOGS_STORAGE_KEY, JSON.stringify(logs));
    }
  } catch {
    // Ignore storage errors
  }
}

export interface PersonalRoutineExecutionLog {
  id: string;
  routineId: string;
  routineTitle: string;
  timestamp: string;
  status: 'pending' | 'success' | 'partial' | 'failed';
  summary: string;
}

export function loadPersonalRoutines(): PersonalRoutine[] {
  return loadAutomationState().routines;
}

export function savePersonalRoutines(routines: PersonalRoutine[]): void {
  const state = loadAutomationState();
  state.routines = routines;
  saveAutomationState(state);
}

export function loadPersonalRoutineLogs(): PersonalRoutineExecutionLog[] {
  try {
    const raw =
      typeof window !== 'undefined'
        ? window.localStorage.getItem(PERSONAL_ROUTINE_LOGS_STORAGE_KEY)
        : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PersonalRoutineExecutionLog =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as Partial<PersonalRoutineExecutionLog>).id === 'string' &&
        typeof (item as Partial<PersonalRoutineExecutionLog>).routineId === 'string' &&
        typeof (item as Partial<PersonalRoutineExecutionLog>).routineTitle === 'string'
    );
  } catch {
    return [];
  }
}

export function savePersonalRoutineLogs(logs: PersonalRoutineExecutionLog[]): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PERSONAL_ROUTINE_LOGS_STORAGE_KEY, JSON.stringify(logs));
    }
  } catch {
    // Ignore storage errors
  }
}

export interface RoutineStepOutcome {
  stepId: string;
  kind: RoutineStepKind;
  label: string;
  ok: boolean;
  status: 'pending' | 'not-implemented';
  output: string;
}

export interface ExecuteApprovedRoutineParams {
  routine: AutomationRoutine;
  model: GeminiModelId;
  thinkingLevel: ThinkingLevelPreset;
  activeReminderCount: number;
  shortcuts: AppShortcut[];
  signal?: AbortSignal;
  onStepUpdate?: (outcome: RoutineStepOutcome) => void;
  onSpeakText?: (text: string) => void;
}

export interface ExecuteApprovedRoutineResult {
  ok: false;
  implemented: false;
  status: 'not-implemented';
  pendingShortcuts: AppShortcut[];
  summaryText: string;
  outcomes: RoutineStepOutcome[];
}

/**
 * Stage 1 fail-closed guard: routines in `AutomationRoutine` format do not execute directly here
 * and honestly report `status: 'not-implemented'` until scheduled/executed via `nexusOrchestrator` / `workflowEngine`.
 */
export async function executeApprovedRoutine(
  params: ExecuteApprovedRoutineParams
): Promise<ExecuteApprovedRoutineResult> {
  const outcomes: RoutineStepOutcome[] = [];
  for (const step of params.routine.steps) {
    const outcome: RoutineStepOutcome = {
      stepId: step.id,
      kind: step.kind,
      label: step.label,
      ok: false,
      status: 'not-implemented',
      output: 'Pending: routine step execution is not implemented yet.',
    };
    outcomes.push(outcome);
    params.onStepUpdate?.(outcome);
  }
  return {
    ok: false,
    implemented: false,
    status: 'not-implemented',
    pendingShortcuts: [],
    summaryText: `Routine "${params.routine.name}" not executed (pending: routine execution engine is not implemented).`,
    outcomes,
  };
}

function getDefaultRoutines(): PersonalRoutine[] {
  return [
    {
      id: 'routine-morning',
      kind: 'morning',
      title: 'Morning Briefing & Setup',
      description: 'Review daily schedule, check battery and weather, and plan top priorities.',
      enabled: false,
      scheduledTime: '08:00',
      daysOfWeek: [1, 2, 3, 4, 5],
      steps: [
        { id: 's1', title: 'Check Reminders & Due Dates', objective: 'Review today schedule reminders', completed: false },
        { id: 's2', title: 'System Diagnostics & Battery Check', objective: 'Check device battery and health status', completed: false },
      ],
      streakCount: 0,
      missedCount: 0,
    },
    {
      id: 'routine-evening',
      kind: 'evening',
      title: 'Evening Review & Sync',
      description: 'Summarize completed tasks, archive memory candidates, and verify backups.',
      enabled: false,
      scheduledTime: '21:30',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      steps: [
        { id: 'e1', title: 'Review Completed Tasks', objective: 'Inspect today accomplishments', completed: false },
        { id: 'e2', title: 'Memory Consolidation', objective: 'Consolidate short-term memory vault', completed: false },
      ],
      streakCount: 0,
      missedCount: 0,
    },
  ];
}

export function getDefaultAutomationState(): AutomationStateSnapshot {
  return {
    rules: [
      {
        id: 'rule-battery-saver',
        title: 'Low Battery Optimization Warning',
        description: 'Suggest power saving when battery drops below 20% while unplugged.',
        enabled: true,
        triggerType: 'battery-level',
        conditions: [
          { id: 'c1', type: 'battery-below', thresholdValue: 20 },
          { id: 'c2', type: 'is-charging', thresholdValue: false },
          { id: 'c3', type: 'quiet-hours-inactive', thresholdValue: true },
        ],
        actions: [
          {
            id: 'a1',
            kind: 'send-notification',
            targetObjective: 'Battery is below 20% and device is not charging. Consider enabling power saving.',
            requiresApproval: false,
          },
        ],
        executionCount: 0,
        timeoutMs: 5000,
        cooldownMs: 3600_000, // 1 hour cooldown
        requiresUserApproval: false,
        auditLog: [],
      },
    ],
    routines: getDefaultRoutines(),
    suggestions: [],
    notificationConfig: DEFAULT_NOTIFICATION_CONFIG,
    activeWorkflows: [],
  };
}

// -----------------------------------------------------------------------------
// 1. Proactive Intelligence Recommendations Generator
// -----------------------------------------------------------------------------
export function generateProactiveSuggestions(params: {
  reminders: ScheduleReminder[];
  memories: MemoryEntry[];
  activePlans?: TaskPlan[];
  existingSuggestions?: ProactiveSuggestion[];
  currentTime?: Date;
}): ProactiveSuggestion[] {
  const now = params.currentTime ?? new Date();
  const suggestions: ProactiveSuggestion[] = [...(params.existingSuggestions ?? [])];
  const nowMs = now.getTime();

  // 1. Check for approaching deadlines (due within next 2 hours)
  for (const rem of params.reminders) {
    if (rem.completed) continue;
    const dueMs = new Date(rem.dueAt).getTime();
    if (!Number.isNaN(dueMs)) {
      const diffMins = (dueMs - nowMs) / 60_000;
      if (diffMins > 0 && diffMins <= 120) {
        const id = `sugg-deadline-${rem.id}`;
        if (!suggestions.some((s) => s.id === id && !s.dismissed)) {
          suggestions.push({
            id,
            category: 'approaching-deadline',
            title: `Approaching Deadline: "${rem.title}"`,
            explanation: `This reminder is due in ${Math.round(diffMins)} minutes.`,
            actionLabel: 'Mark Complete or Review',
            actionObjective: `Review due reminder: ${rem.title}`,
            confidence: 0.92,
            dismissed: false,
            createdAt: new Date().toISOString(),
            expiresAt: new Date(nowMs + 3600_000 * 3).toISOString(),
          });
        }
      }
    }
  }

  // 2. Check for unfinished items in memories or active plans
  for (const plan of params.activePlans ?? []) {
    if (plan.status === 'PLANNED' || plan.source === 'revised') {
      const objective = (plan.analysis?.objective || plan.summary || 'Pending workflow').trim();
      const id = `sugg-plan-${plan.id}`;
      if (!suggestions.some((s) => s.id === id && !s.dismissed)) {
        suggestions.push({
          id,
          category: 'unfinished-task',
          title: `Pending Workflow Plan: "${objective.slice(0, 36)}"`,
          explanation: `A multi-step plan with ${plan.steps.length} steps is waiting for approval or execution.`,
          actionLabel: 'Resume Plan',
          actionObjective: `Execute plan: ${objective}`,
          confidence: 0.85,
          dismissed: false,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(nowMs + 3600_000 * 6).toISOString(),
        });
      }
    }
  }

  return suggestions.filter((s) => !s.dismissed && new Date(s.expiresAt).getTime() > nowMs);
}

// -----------------------------------------------------------------------------
// 2. Event Trigger Evaluation & Condition Guards
// -----------------------------------------------------------------------------
export interface DeviceSensorContext {
  batteryLevel?: number; // 0 - 100
  isCharging?: boolean;
  isOnline?: boolean;
  currentHour?: number; // 0 - 23
  currentMinute?: number; // 0 - 59
}

export function evaluateCondition(cond: AutomationCondition, ctx: DeviceSensorContext): boolean {
  switch (cond.type) {
    case 'battery-above': {
      const threshold = Number(cond.thresholdValue ?? 50);
      const level = ctx.batteryLevel ?? 100;
      const res = level >= threshold;
      return cond.negate ? !res : res;
    }
    case 'battery-below': {
      const threshold = Number(cond.thresholdValue ?? 20);
      const level = ctx.batteryLevel ?? 100;
      const res = level <= threshold;
      return cond.negate ? !res : res;
    }
    case 'is-charging': {
      const expected = Boolean(cond.thresholdValue ?? true);
      const charging = Boolean(ctx.isCharging);
      const res = charging === expected;
      return cond.negate ? !res : res;
    }
    case 'is-online': {
      const expected = Boolean(cond.thresholdValue ?? true);
      const online = Boolean(ctx.isOnline);
      const res = online === expected;
      return cond.negate ? !res : res;
    }
    case 'quiet-hours-inactive': {
      const hour = ctx.currentHour ?? new Date().getHours();
      // Quiet hours default 22:00 to 07:00
      const isQuiet = hour >= 22 || hour < 7;
      const expectedInactive = Boolean(cond.thresholdValue ?? true);
      const res = !isQuiet === expectedInactive;
      return cond.negate ? !res : res;
    }
    default:
      return true;
  }
}

export function evaluateAutomationRules(
  rules: AutomationRule[],
  triggerType: string,
  ctx: DeviceSensorContext,
  nowMs = Date.now()
): { triggeredRules: AutomationRule[]; updatedRules: AutomationRule[] } {
  const triggeredRules: AutomationRule[] = [];
  const updatedRules = rules.map((rule) => {
    if (!rule.enabled) return rule;
    if (rule.triggerType !== triggerType) return rule;

    // Check execution count limits
    if (rule.executionLimitCount !== undefined && rule.executionCount >= rule.executionLimitCount) {
      return rule;
    }

    // Check cooldown
    if (rule.lastExecutedAt) {
      const lastMs = new Date(rule.lastExecutedAt).getTime();
      if (!Number.isNaN(lastMs) && nowMs - lastMs < rule.cooldownMs) {
        return rule;
      }
    }

    // Evaluate all conditions
    const allPassed = rule.conditions.every((cond) => evaluateCondition(cond, ctx));
    if (!allPassed) {
      return rule;
    }

    // Rule matches!
    const auditStatus: AutomationRule['auditLog'][number]['status'] =
      rule.requiresUserApproval ? 'approval-pending' : 'success';
    const firedRule: AutomationRule = {
      ...rule,
      executionCount: rule.executionCount + 1,
      lastExecutedAt: new Date(nowMs).toISOString(),
      auditLog: [
        {
          timestamp: new Date(nowMs).toISOString(),
          status: auditStatus,
          reason: `Triggered by ${triggerType} with sensor context passed.`,
        },
        ...rule.auditLog,
      ].slice(0, 30),
    };
    triggeredRules.push(firedRule);
    return firedRule;
  });

  return { triggeredRules, updatedRules };
}

// -----------------------------------------------------------------------------
// 3. Quiet Hours Notification Filter
// -----------------------------------------------------------------------------
export function shouldSuppressNotificationForQuietHours(
  config: ProactiveNotificationConfig,
  now = new Date()
): boolean {
  const [startH, startM] = config.quietHoursStart.split(':').map(Number);
  const [endH, endM] = config.quietHoursEnd.split(':').map(Number);
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const startMinutes = (startH || 22) * 60 + (startM || 0);
  const endMinutes = (endH || 7) * 60 + (endM || 0);

  if (startMinutes > endMinutes) {
    // e.g. 22:00 to 07:00 crosses midnight
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
  return currentMinutes >= startMinutes && currentMinutes < endMinutes;
}
