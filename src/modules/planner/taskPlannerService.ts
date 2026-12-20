/**
 * NEXUS 2.1 — Phase 4.1: Intelligent Task Planner Service
 *
 * Converts complex natural-language requests into structured, validated,
 * dependency-ordered, priority-classified TaskPlans.
 *
 * Strict honesty rules:
 *   - executionMode is always 'plan-only'.
 *   - Generating a plan NEVER triggers device actions or pretends completion.
 *   - All generated plans persist to localStorage and emit real events to Timeline.
 */

import { getApiAuthHeaders, handleBackendUnauthorized } from '../../core/apiAuth';
import { apiUrl, isNativeAndroidApk } from '../../core/nativeBridge';
import type { GeminiModelId } from '../../core/types';
import { resolveModelForTask, recordModelCall } from '../ai/modelManager';
import type { AgentId } from '../agents/orchestrator';
import type { TaskPlannerProvider } from '../platform/nexus21Contracts';
import { recordTimelineEvent } from '../timeline/timelineStore';
import {
  computeExecutionWaves,
  detectContradictionsInText,
  detectImpossibleActions,
  suggestRevisedPlan,
  validateTaskPlan,
} from './planValidator';
import type {
  ClarificationItem,
  PlannerContext,
  PlanStep,
  TaskAnalysis,
  TaskPlan,
  TaskPriority,
  TaskToolId,
} from './taskPlannerTypes';
import { getToolDescriptor, isRegisteredTool } from './toolCatalog';

const PLANS_STORAGE_KEY = 'nexus_task_plans_v1';
const ACTIVE_PLAN_ID_KEY = 'nexus_active_task_plan_id_v1';
const MAX_SAVED_PLANS = 25;

export function getDefaultPlannerContext(
  overrides?: Partial<PlannerContext>
): PlannerContext {
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  let nativeAndroid = false;
  if (typeof overrides?.isNativeAndroid === 'boolean') {
    nativeAndroid = overrides.isNativeAndroid;
  } else if (typeof window !== 'undefined' && window.location) {
    try {
      nativeAndroid = isNativeAndroidApk();
    } catch {
      nativeAndroid = false;
    }
  }
  return {
    isNativeAndroid: nativeAndroid,
    isOnline: overrides?.isOnline ?? isOnline,
    serverOnline: overrides?.serverOnline ?? (overrides?.isOnline ?? isOnline),
    permissions: overrides?.permissions,
    memoryHints: overrides?.memoryHints,
  };
}

// ---------------------------------------------------------------------------
// Storage (safe in both browser & Node unit tests)
// ---------------------------------------------------------------------------

function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadTaskPlans(): TaskPlan[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(PLANS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as TaskPlan[]).slice(0, MAX_SAVED_PLANS) : [];
  } catch {
    return [];
  }
}

export function saveTaskPlans(plans: TaskPlan[]): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(PLANS_STORAGE_KEY, JSON.stringify(plans.slice(0, MAX_SAVED_PLANS)));
  } catch {
    // Ignore quota errors
  }
}

export function getActiveTaskPlan(): TaskPlan | null {
  const plans = loadTaskPlans();
  if (plans.length === 0) return null;
  if (!hasStorage()) return plans[0];
  try {
    const activeId = window.localStorage.getItem(ACTIVE_PLAN_ID_KEY);
    if (activeId) {
      const match = plans.find((p) => p.id === activeId);
      if (match) return match;
    }
  } catch {
    // Fall through
  }
  return plans[0];
}

export function setActiveTaskPlanId(planId: string | null): void {
  if (!hasStorage()) return;
  try {
    if (planId) window.localStorage.setItem(ACTIVE_PLAN_ID_KEY, planId);
    else window.localStorage.removeItem(ACTIVE_PLAN_ID_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function clearTaskPlans(): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.removeItem(PLANS_STORAGE_KEY);
    window.localStorage.removeItem(ACTIVE_PLAN_ID_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function applyRevisedPlanToStore(planId: string): TaskPlan | null {
  const plans = loadTaskPlans();
  const idx = plans.findIndex((p) => p.id === planId);
  if (idx === -1) return null;
  const current = plans[idx];
  if (!current.revisedPlan) return current;

  const promoted: TaskPlan = {
    ...current.revisedPlan,
    revisedPlan: undefined,
    updatedAt: new Date().toISOString(),
  };
  plans[idx] = promoted;
  saveTaskPlans(plans);
  setActiveTaskPlanId(promoted.id);

  recordTimelineEvent({
    category: 'agent',
    status: 'success',
    title: 'Revised task plan applied',
    summary: `${promoted.steps.length} step(s) ready (plan-only, not executed).`,
    source: 'TaskPlanner',
    metadata: { planId: promoted.id, source: 'revised', stepCount: promoted.steps.length },
  });
  return promoted;
}

// ---------------------------------------------------------------------------
// Deterministic Task Analysis (Priority, Deadlines, Constraints, Clarification)
// ---------------------------------------------------------------------------

export function detectPriority(text: string): { priority: TaskPriority; reason: string } {
  const lower = text.toLowerCase();
  if (/\b(urgent|asap|emergency|immediately|right now|critical|sos|911|help me now)\b/.test(lower)) {
    return { priority: 'critical', reason: 'Detected urgent/immediate keyword in request.' };
  }
  if (/\b(important|deadline|tonight|today|this\s+morning|exam|meeting|flight|interview)\b|\b(?:before|by)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/.test(lower)) {
    return { priority: 'high', reason: 'Time-sensitive or high-stakes obligation detected.' };
  }
  if (/\b(whenever|later|someday|no\s+rush|optional|when\s+free|low\s+priority|eventually)\b/.test(lower)) {
    return { priority: 'low', reason: 'Request explicitly indicates non-urgent timing.' };
  }
  return { priority: 'normal', reason: 'Standard priority multi-step request.' };
}

export function detectDeadline(text: string): { deadlineText?: string; deadlineIso?: string } {
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    return { deadlineText: isoMatch[1], deadlineIso: `${isoMatch[1]}T17:00:00.000Z` };
  }

  const byTimeMatch = text.match(/\b(?:by|before|at)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/i);
  if (byTimeMatch) {
    return { deadlineText: byTimeMatch[0].trim() };
  }

  const inDurationMatch = text.match(/\bin\s+(\d+\s*(?:min|mins|minute|minutes|hr|hrs|hour|hours|day|days))\b/i);
  if (inDurationMatch) {
    return { deadlineText: inDurationMatch[0].trim() };
  }

  const relativeMatch = text.match(/\b(tonight|tomorrow|today|this\s+evening|this\s+afternoon|next\s+week|end\s+of\s+day)\b/i);
  if (relativeMatch) {
    return { deadlineText: relativeMatch[0].trim() };
  }

  return {};
}

export function analyzeTaskRequest(rawRequest: string): TaskAnalysis {
  const cleaned = rawRequest.trim();
  const lower = cleaned.toLowerCase();
  const { priority, reason: priorityReason } = detectPriority(cleaned);
  const { deadlineText, deadlineIso } = detectDeadline(cleaned);

  const requiredActions: string[] = [];
  const constraints: string[] = [];
  const dependenciesSummary: string[] = [];
  const clarificationsNeeded: ClarificationItem[] = [];

  if (/\b(remember|recall|preferences?|history|last\s+time|notes?|favorite|study|project)\b/.test(lower)) {
    requiredActions.push('Retrieve relevant context from Memory Vault');
  }
  if (/\b(flashlight|torch)\b/.test(lower)) requiredActions.push('Adjust device flashlight');
  if (/\b(volume|mute|unmute|silence|audio)\b/.test(lower)) requiredActions.push('Adjust device volume/mute');
  if (/\b(brightness|dim|screen\s+light)\b/.test(lower)) requiredActions.push('Adjust screen brightness');
  if (/\b(wi-?fi|bluetooth|settings?)\b/.test(lower)) requiredActions.push('Open Android system settings');
  if (/\b(youtube|video|lo-?fi|tutorial)\b/.test(lower)) requiredActions.push('Open YouTube deep link');
  if (/\b(spotify|music|song|playlist)\b/.test(lower)) requiredActions.push('Open Spotify music link');
  if (/\b(maps?|navigate|directions?|route|commute)\b/.test(lower)) requiredActions.push('Launch Maps navigation');
  if (/\b(roblox|blox\s+fruits|brookhaven)\b/.test(lower)) requiredActions.push('Launch Roblox experience');
  if (/\b(remind|reminder|alarm|schedule|notify)\b/.test(lower)) requiredActions.push('Schedule persistent reminder');
  if (/\b(battery|health|diagnostic|permission|status|network)\b/.test(lower)) requiredActions.push('Inspect device diagnostics');
  if (/\b(screenshot|camera|scan|ocr|photo|image)\b/.test(lower)) requiredActions.push('Analyze visual input with Vision');
  if (/\b(code|bug|patch|upgrade|refactor|feature|evolution)\b/.test(lower)) requiredActions.push('Generate code evolution proposal');
  if (/\b(research|plan|compare|summarize|explain|write|draft|brief|study)\b/.test(lower)) requiredActions.push('Synthesize reasoning with AI');

  // Detect constraints
  if (deadlineText) constraints.push(`Deadline: ${deadlineText}`);
  if (/\b(offline|without\s+internet|no\s+data)\b/.test(lower)) constraints.push('Must operate offline where possible');
  if (/\b(quiet|silent|do\s+not\s+disturb|dnd)\b/.test(lower)) constraints.push('Minimize audible notifications');
  if (/\b(ask|confirm|check\s+with\s+me|approval|before\s+running)\b/.test(lower)) constraints.push('Require owner confirmation before action');
  if (/\b(low\s+battery|save\s+battery|battery\s+saver)\b/.test(lower)) constraints.push('Preserve battery consumption');

  // Detect sequence keywords
  if (/\b(then|after\s+that|once\s+done|before|first|finally|next)\b/.test(lower)) {
    dependenciesSummary.push('Explicit execution order specified in request');
  }

  // Genuine clarification checks (avoid trivial questions)
  if (cleaned.split(/\s+/).length <= 2 && requiredActions.length === 0) {
    clarificationsNeeded.push({
      id: 'clar-scope',
      question: 'What specific outcome do you want NEXUS to plan?',
      reason: 'The request is too brief to infer concrete steps or target apps.',
      field: 'scope',
      required: true,
    });
  }
  if (/\b(message|text|email|call|dm|send)\b/.test(lower) && !/\b(to|him|her|mom|dad|boss|friend)\s+[a-z0-9@._-]+/i.test(cleaned)) {
    clarificationsNeeded.push({
      id: 'clar-target',
      question: 'Who is the intended recipient for this message or call?',
      reason: 'No specific recipient was identified.',
      field: 'target',
      required: true,
    });
  }
  if (/\b(remind|schedule|alarm)\b/.test(lower) && !deadlineText) {
    clarificationsNeeded.push({
      id: 'clar-time',
      question: 'When should this reminder trigger?',
      reason: 'A reminder requires a date or time.',
      field: 'time',
      required: true,
    });
  }
  if (/\b(navigate|directions|route)\b/.test(lower) && !/\bto\s+[a-z0-9]/i.test(cleaned)) {
    clarificationsNeeded.push({
      id: 'clar-dest',
      question: 'What destination should Maps navigate to?',
      reason: 'No destination was provided.',
      field: 'target',
      required: true,
    });
  }

  const contradictions = detectContradictionsInText(cleaned);
  for (const c of contradictions) {
    clarificationsNeeded.push({
      id: `clar-contra-${clarificationsNeeded.length + 1}`,
      question: `${c.label}. Which outcome should take priority?`,
      reason: c.suggestion,
      field: 'confirmation',
      required: true,
    });
  }

  const impossible = detectImpossibleActions(cleaned);

  return {
    rawRequest: cleaned,
    objective: cleaned.length > 140 ? `${cleaned.slice(0, 137)}...` : cleaned,
    requiredActions: requiredActions.length > 0 ? requiredActions : ['Analyze objective and synthesize response'],
    dependenciesSummary,
    constraints,
    priority,
    priorityReason,
    deadlineText,
    deadlineIso,
    clarificationsNeeded,
    hasContradiction: contradictions.length > 0,
    detectedImpossibleActions: impossible,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Local Plan Builder (fallback & offline mode)
// ---------------------------------------------------------------------------

export function buildDeterministicPlan(
  rawRequest: string,
  ctx: PlannerContext
): TaskPlan {
  const planId = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const analysis = analyzeTaskRequest(rawRequest);
  const lower = rawRequest.toLowerCase();

  const rawSteps: PlanStep[] = [];
  let seq = 1;
  const addStep = (
    tool: TaskToolId,
    objective: string,
    expectedResult: string,
    dependencies: string[] = [],
    note?: string
  ): string => {
    const desc = getToolDescriptor(tool);
    const id = `${planId}-s${seq++}`;
    rawSteps.push({
      id,
      order: rawSteps.length + 1,
      objective,
      agent: desc.agent,
      requiredTool: tool,
      dependencies,
      expectedResult,
      canRunIndependently: false,
      parallelGroup: 0,
      requiresApproval: desc.requiresUserApproval,
      status: 'PLANNED',
      note,
    });
    return id;
  };

  // Wave 0: independent context/diagnostic gathering steps (can run in parallel!)
  const gatherIds: string[] = [];
  const memId = addStep(
    'memory.search',
    'Retrieve relevant memories, preferences, and prior context',
    'Relevant local facts identified (or confirmed none stored).'
  );
  gatherIds.push(memId);

  if (/\b(battery|health|diagnostic|permission|status|network|offline|wifi|bluetooth|torch|flashlight|volume|brightness)\b/.test(lower)) {
    const diagId = addStep(
      'device.diagnostics',
      'Check live device runtime, battery, connectivity, and permission state',
      'Current platform capability snapshot captured.'
    );
    gatherIds.push(diagId);
  }

  // Clarification gate if genuinely missing info or contradictions exist
  let prereqIds = [...gatherIds];
  if (analysis.clarificationsNeeded.some((c) => c.required)) {
    const clarifyId = addStep(
      'user.clarify',
      analysis.clarificationsNeeded.map((c) => c.question).join(' / '),
      'Owner provides missing detail or resolves contradiction.',
      [...gatherIds],
      'Required before executing dependent steps.'
    );
    prereqIds = [clarifyId];
  }

  // Action steps (independent actions share dependencies so they form parallel waves!)
  const actionIds: string[] = [];
  if (/\b(flashlight|torch)\b/.test(lower)) {
    const state = /\boff\b/.test(lower) ? 'OFF' : /\bon\b/.test(lower) ? 'ON' : 'toggled';
    actionIds.push(
      addStep('device.torch', `Set device flashlight ${state}`, `Torch state confirmed ${state}.`, prereqIds)
    );
  }
  if (/\b(volume|mute|unmute|silence)\b/.test(lower)) {
    actionIds.push(
      addStep('device.volume', 'Adjust device media volume or mute state', 'Volume/mute state applied on device.', prereqIds)
    );
  }
  if (/\b(brightness|dim)\b/.test(lower)) {
    actionIds.push(
      addStep('device.brightness', 'Adjust screen brightness level', 'Target brightness level applied.', prereqIds)
    );
  }
  if (/\b(wi-?fi|bluetooth)\b/.test(lower)) {
    actionIds.push(
      addStep('device.settings', 'Open relevant Android connectivity settings screen', 'System settings screen displayed to owner.', prereqIds)
    );
  }
  if (/\b(youtube|video|lo-?fi|tutorial)\b/.test(lower)) {
    actionIds.push(
      addStep('app.youtube', 'Open YouTube with the requested query', 'YouTube deep link launched.', prereqIds)
    );
  }
  if (/\b(spotify|music|song|playlist)\b/.test(lower)) {
    actionIds.push(
      addStep('app.spotify', 'Open Spotify with requested track/playlist search', 'Spotify deep link launched.', prereqIds)
    );
  }
  if (/\b(maps?|navigate|directions?|route)\b/.test(lower)) {
    actionIds.push(
      addStep('app.maps', 'Prepare Google Maps navigation route', 'Maps navigation opened with destination.', prereqIds)
    );
  }
  if (/\b(roblox|blox\s+fruits|brookhaven)\b/.test(lower)) {
    actionIds.push(
      addStep('app.roblox', 'Open Roblox experience via saved placeId link', 'Roblox deep link launched.', prereqIds)
    );
  }
  if (/\b(remind|reminder|alarm|schedule)\b/.test(lower)) {
    actionIds.push(
      addStep(
        'schedule.reminder',
        `Create reminder${analysis.deadlineText ? ` (${analysis.deadlineText})` : ''}`,
        'Persistent reminder saved in Schedules store.',
        prereqIds
      )
    );
  }
  if (/\b(screenshot|camera|scan|ocr|photo|image)\b/.test(lower)) {
    actionIds.push(
      addStep('ai.vision', 'Analyze user-selected image/camera frame with Vision', 'Structured visual findings produced.', prereqIds)
    );
  }
  if (/\b(code|bug|patch|upgrade|refactor|feature|evolution)\b/.test(lower)) {
    actionIds.push(
      addStep('evolution.proposal', 'Generate review-only Evolution Center proposal', 'Repo-aware diff proposal ready for owner review.', prereqIds)
    );
  }
  if (actionIds.length === 0 && (/\b(research|plan|compare|summarize|explain|write|draft|brief|study)\b/.test(lower) || !analysis.clarificationsNeeded.length)) {
    actionIds.push(
      addStep('ai.chat', `Synthesize structured guidance for: "${analysis.objective.slice(0, 72)}"`, 'Clear, grounded response generated.', prereqIds)
    );
  }

  // Trailing verification step depending on all actions
  const verifyDeps = actionIds.length > 0 ? actionIds : prereqIds;
  addStep(
    'verify.outcome',
    'Verify each step outcome with real evidence before marking complete',
    'All steps confirmed or explicitly marked blocked/simulated.',
    verifyDeps
  );

  const { orderedSteps, totalWaves } = computeExecutionWaves(rawSteps);
  const validation = validateTaskPlan({ steps: orderedSteps, analysis, ctx });

  const basePlan: Omit<TaskPlan, 'revisedPlan'> = {
    id: planId,
    schemaVersion: 1,
    executionMode: 'plan-only',
    source: 'local-deterministic',
    createdAt: now,
    updatedAt: now,
    summary: `Structured ${orderedSteps.length}-step plan across ${totalWaves} wave${totalWaves === 1 ? '' : 's'} (plan-only).`,
    analysis,
    priority: analysis.priority,
    deadlineText: analysis.deadlineText,
    deadlineIso: analysis.deadlineIso,
    steps: orderedSteps,
    validation,
    totalWaves,
    status: 'PLANNED',
    disclaimer: 'Plan only — no device or app actions have been executed.',
  };

  const revisedPlan = suggestRevisedPlan(basePlan, ctx);
  return revisedPlan ? { ...basePlan, revisedPlan } : basePlan;
}

// ---------------------------------------------------------------------------
// AI-Powered Intelligent Planner (/api/ai/plan) with safe local fallback
// ---------------------------------------------------------------------------

interface RawAiPlanStep {
  id?: string;
  objective?: string;
  agent?: string;
  requiredTool?: string;
  dependencies?: string[];
  expectedResult?: string;
  note?: string;
}

interface RawAiPlanResponse {
  summary?: string;
  objective?: string;
  priority?: string;
  priorityReason?: string;
  deadlineText?: string;
  constraints?: string[];
  requiredActions?: string[];
  clarificationsNeeded?: { question?: string; reason?: string; field?: string; required?: boolean }[];
  steps?: RawAiPlanStep[];
}

const VALID_AGENTS = new Set<AgentId>([
  'orchestrator', 'research', 'memory', 'phone', 'planning',
  'vision', 'voice', 'coding', 'diagnostic', 'verification',
]);

const VALID_PRIORITIES = new Set<TaskPriority>(['critical', 'high', 'normal', 'low']);

export async function createIntelligentTaskPlan(params: {
  request: string;
  model: GeminiModelId;
  context?: Partial<PlannerContext>;
  persist?: boolean;
}): Promise<TaskPlan> {
  const startedAt = Date.now();
  const request = params.request.trim();
  const ctx = getDefaultPlannerContext(params.context);
  const persist = params.persist !== false;

  let plan: TaskPlan | null = null;

  if (ctx.isOnline && ctx.serverOnline && request.length > 0) {
    const routed = resolveModelForTask('planning', params.model);
    const candidates: GeminiModelId[] = [routed.model, routed.fallback];

    for (const model of candidates) {
      const attemptStart = Date.now();
      try {
        const res = await fetch(apiUrl('/api/ai/plan'), {
          method: 'POST',
          headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            request,
            model,
            isNativeAndroid: ctx.isNativeAndroid,
            isOnline: ctx.isOnline,
            memoryHints: ctx.memoryHints?.slice(0, 6) ?? [],
          }),
        });
        recordModelCall(model, Date.now() - attemptStart, !res.ok);
        if (!res.ok) {
          if (res.status === 401) {
            handleBackendUnauthorized('AUTH_REQUIRED');
            break;
          }
          if (res.status === 404 || res.status === 429 || res.status === 502 || res.status === 503) {
            continue;
          }
          break;
        }

        const data = (await res.json()) as RawAiPlanResponse;
        if (Array.isArray(data.steps) && data.steps.length > 0) {
          const planId = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const now = new Date().toISOString();
          const localAnalysis = analyzeTaskRequest(request);

          // Remap AI step IDs into unique globally scoped IDs
          const idMap = new Map<string, string>();
          data.steps.forEach((s, idx) => {
            const rawId = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `s${idx + 1}`;
            idMap.set(rawId, `${planId}-s${idx + 1}`);
          });

          const normalizedSteps: PlanStep[] = data.steps.map((s, idx) => {
            const rawTool = typeof s.requiredTool === 'string' ? s.requiredTool.trim() : 'ai.chat';
            const tool: TaskToolId = isRegisteredTool(rawTool) ? rawTool : 'ai.chat';
            const desc = getToolDescriptor(tool);
            const rawAgent = typeof s.agent === 'string' ? s.agent.trim() : desc.agent;
            const agent: AgentId = VALID_AGENTS.has(rawAgent as AgentId) ? (rawAgent as AgentId) : desc.agent;
            const deps = Array.isArray(s.dependencies)
              ? s.dependencies
                  .map((d) => String(d).trim())
                  .filter(Boolean)
                  .map((d) => idMap.get(d) ?? d)
              : [];

            return {
              id: `${planId}-s${idx + 1}`,
              order: idx + 1,
              objective: String(s.objective || `Step ${idx + 1}`).trim(),
              agent,
              requiredTool: tool,
              dependencies: deps,
              expectedResult: String(s.expectedResult || '').trim(),
              canRunIndependently: false,
              parallelGroup: 0,
              requiresApproval: desc.requiresUserApproval,
              status: 'PLANNED',
              note: !isRegisteredTool(rawTool)
                ? `Model suggested unregistered tool "${rawTool}" — mapped to ${tool} for validation.`
                : typeof s.note === 'string'
                  ? s.note
                  : undefined,
            };
          });

          const aiClarifications: ClarificationItem[] = Array.isArray(data.clarificationsNeeded)
            ? data.clarificationsNeeded
                .filter((c) => c && typeof c.question === 'string' && c.question.trim())
                .map((c, idx) => ({
                  id: `ai-clar-${idx + 1}`,
                  question: String(c.question).trim(),
                  reason: String(c.reason || 'Needed to complete the plan unambiguously.').trim(),
                  field:
                    c.field === 'target' || c.field === 'time' || c.field === 'app' ||
                    c.field === 'scope' || c.field === 'confirmation'
                      ? c.field
                      : 'detail',
                  required: c.required !== false,
                }))
            : [];

          const mergedClarifications = [
            ...localAnalysis.clarificationsNeeded,
            ...aiClarifications.filter(
              (ac) => !localAnalysis.clarificationsNeeded.some((lc) => lc.question.toLowerCase() === ac.question.toLowerCase())
            ),
          ];

          const priority: TaskPriority =
            typeof data.priority === 'string' && VALID_PRIORITIES.has(data.priority as TaskPriority)
              ? (data.priority as TaskPriority)
              : localAnalysis.priority;

          const analysis: TaskAnalysis = {
            ...localAnalysis,
            objective: typeof data.objective === 'string' && data.objective.trim() ? data.objective.trim() : localAnalysis.objective,
            requiredActions:
              Array.isArray(data.requiredActions) && data.requiredActions.length > 0
                ? data.requiredActions.map(String)
                : localAnalysis.requiredActions,
            constraints: [
              ...new Set([
                ...localAnalysis.constraints,
                ...(Array.isArray(data.constraints) ? data.constraints.map(String) : []),
              ]),
            ],
            priority,
            priorityReason: typeof data.priorityReason === 'string' && data.priorityReason.trim()
              ? data.priorityReason.trim()
              : localAnalysis.priorityReason,
            deadlineText: typeof data.deadlineText === 'string' && data.deadlineText.trim()
              ? data.deadlineText.trim()
              : localAnalysis.deadlineText,
            clarificationsNeeded: mergedClarifications,
          };

          const { orderedSteps, totalWaves } = computeExecutionWaves(normalizedSteps);
          const validation = validateTaskPlan({ steps: orderedSteps, analysis, ctx });

          const basePlan: Omit<TaskPlan, 'revisedPlan'> = {
            id: planId,
            schemaVersion: 1,
            executionMode: 'plan-only',
            source: 'ai',
            createdAt: now,
            updatedAt: now,
            summary: typeof data.summary === 'string' && data.summary.trim()
              ? data.summary.trim()
              : `Structured ${orderedSteps.length}-step plan across ${totalWaves} wave${totalWaves === 1 ? '' : 's'}.`,
            analysis,
            priority,
            deadlineText: analysis.deadlineText,
            deadlineIso: analysis.deadlineIso,
            steps: orderedSteps,
            validation,
            totalWaves,
            status: 'PLANNED',
            disclaimer: 'Plan only — no device or app actions have been executed.',
          };

          const revisedPlan = suggestRevisedPlan(basePlan, ctx);
          plan = revisedPlan ? { ...basePlan, revisedPlan } : basePlan;
          break;
        }
      } catch {
        recordModelCall(model, Date.now() - attemptStart, true);
        if (model === candidates[candidates.length - 1]) break;
      }
    }
  }

  if (!plan) {
    plan = buildDeterministicPlan(request, ctx);
  }

  if (persist) {
    const existing = loadTaskPlans().filter((p) => p.id !== plan!.id);
    saveTaskPlans([plan, ...existing]);
    setActiveTaskPlanId(plan.id);
  }

  recordTimelineEvent({
    category: 'agent',
    status: plan.validation.valid ? 'success' : 'failure',
    title: `Task plan generated (${plan.priority.toUpperCase()})`,
    summary: `${plan.steps.length} step(s) · ${plan.validation.status.toUpperCase()} · plan-only (not executed)`,
    source: 'TaskPlanner',
    durationMs: Date.now() - startedAt,
    metadata: {
      planId: plan.id,
      source: plan.source,
      stepCount: plan.steps.length,
      waves: plan.totalWaves,
      validationStatus: plan.validation.status,
      executionMode: 'plan-only',
    },
  });

  return plan;
}

export function createTaskPlannerProvider(): TaskPlannerProvider {
  return {
    descriptor: {
      id: 'task-planner',
      name: 'Intelligent Task Planner',
      phase: 'NEXUS 2.1 · Phase 4.1',
      readiness: 'ready',
      description: 'Plan-only task analyzer, DAG dependency ordering, priority/deadline detection, tool-availability validation, and revised-plan suggestions.',
      dependsOn: ['src/modules/planner/planValidator.ts', 'src/modules/planner/toolCatalog.ts', 'src/modules/timeline/timelineStore.ts'],
    },
    async planGoal(request, options) {
      const plan = await createIntelligentTaskPlan({
        request,
        model: options?.model ?? 'gemini-3.5-flash-lite',
        context: { memoryHints: options?.memoryHints },
      });
      return {
        id: plan.id,
        summary: plan.summary,
        priority: plan.priority,
        stepCount: plan.steps.length,
        valid: plan.validation.valid,
        executionMode: 'plan-only',
      };
    },
  };
}
