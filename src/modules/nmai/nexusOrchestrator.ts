/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 7
 * Unified System Integration & Orchestration Layer
 *
 * Additive facade connecting existing NEXUS subsystems without duplicating them:
 *   - AI Conversation & Voice Input/Output (`voiceCommandEngine.ts`, `voiceService.ts`)
 *   - NMAI Stage 6 Goal Intelligence & Controlled Decisions (`goalIntelligenceEngine.ts`, `autonomousDecisionCoordinator.ts`, `decisionOptimizationEngine.ts`)
 *   - NMAI Stage 4 Execution Runners (`agentExecutionService.ts`, `workflowEngine.ts`)
 *   - NMAI Stage 2 Verification Truthfulness (`verificationEngine.ts`)
 *   - NMAI Stage 5 Local Feedback Loop (`adaptiveReliabilityEngine.ts`, `skillImprovementBridge.ts`)
 *   - Existing Memory Vault & Retrieval (`memoryRetrieval.ts`, `memoryEngine.ts`)
 *   - Existing Verified Skill Memory (`skillMemoryStore.ts`)
 *
 * STRICT INVARIANTS:
 *   - NEVER treats `dispatched` or `executed` as verified success.
 *   - NEVER bypasses permissions, approval gates, or privacy settings (`shareMemoryWithAI`).
 *   - NEVER executes unapproved Stage 5 learned procedures.
 *   - Voice input NEVER elevates trust or bypasses confirmation gates.
 *   - Offline-first planning & execution feedback; zero neural weight training.
 */

import type { MemoryEntry, VoiceLanguageMode } from '../../core/types';
import { retrieveMemoriesForTask, setWorkingMemoryItem } from '../memory/memoryEngine';
import {
  cancelExecution,
  pauseExecution,
  resolveStepApproval,
  resumeExecution,
  startPlanExecution,
} from '../planner/agentExecutionService';
import type {
  ExecutionRunSnapshot,
  StartExecutionOptions,
} from '../planner/executionTypes';
import type { PlannerContext, TaskPlan } from '../planner/taskPlannerTypes';
import { findMatchingSkills, validateSkillForExecution } from '../autonomous/skillMemoryStore';
import {
  cancelAutonomousTask,
  coordinateBackgroundSuspend,
  enqueueAutonomousTask,
  getLastTaskRecoveryReport,
  loadAutonomousTasks,
  pauseAutonomousTask,
  recoverAutonomousTask,
  recoverInterruptedAutonomousTasks,
  resumeAutonomousTask,
  waitForAutonomousTask,
} from '../autonomous/autonomousAgentManager';
import type {
  EnqueueAutonomousTaskOptions,
  PersistentAutonomousTask,
  WorkflowDefinition,
  WorkflowNode,
} from '../autonomous/autonomousTypes';
import {
  loadTaskAuditHistory,
  type TaskAuditEntry,
  type TaskRecoveryReport,
} from './persistentTaskRecovery';
import {
  buildTaskContextPackage,
  type TaskContextPackage,
} from './contextMemoryIntelligence';
import { analyzeVoiceTurn, type AnalyzedVoiceTurn } from '../voice/voiceCommandEngine';
import { speakText } from '../voice/voiceService';
import type { VerificationOutcomeState } from './verificationEngine';
import { listWorkflowTemplates } from './workflowLibrary';
import {
  cancelWorkflow,
  executeWorkflowTemplate,
  pauseWorkflow,
  resumeWorkflow,
  type WorkflowExecutionOptions,
} from './workflowEngine';
import {
  composedPlanToTaskPlan,
  composeCrossWorkflowPlan,
  parseStructuredGoal,
} from './goalIntelligenceEngine';
import { getLastMemoryCorruptionReport } from '../memory/memoryService';
import { redactSensitiveBridgeText } from '../native/nativeCommandLayer';
import {
  executeControlledGoal,
  HARD_MAX_REPLANS,
  planAndDecideGoal,
  type ExecuteControlledGoalOptions,
} from './autonomousDecisionCoordinator';
import { verifyLearnedProcedureEligibility } from './decisionOptimizationEngine';
import type {
  ComposedWorkflowPlan,
  ControlledGoalExecutionResult,
  DecisionContext,
  DecisionResult,
  DecomposedSubTask,
  SubTaskExecutionOutcome,
} from './autonomousDecisionTypes';
import type { NmaiErrorCode } from './errorRecovery';

export const NMAI_STAGE7_SCHEMA_VERSION = 1 as const;
export const NMAI_STAGE7_SUBSYSTEM = 'nmai_system_orchestrator' as const;

export type OrchestratedTaskStatus =
  | 'planning'
  | 'planned'
  | 'awaiting_approval'
  | 'running'
  | 'paused'
  | 'completed_verified'
  | 'completed_with_unconfirmed'
  | 'needs_clarification'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export interface OrchestratedTaskSnapshot {
  taskId: string;
  schemaVersion: typeof NMAI_STAGE7_SCHEMA_VERSION;
  subsystem: typeof NMAI_STAGE7_SUBSYSTEM;
  isModelWeightTraining: false;
  requestText: string;
  source: 'text' | 'voice';
  status: OrchestratedTaskStatus;
  /** Strictly true ONLY when every executed required step achieved Stage 2 verificationStatus === 'verified'. */
  allVerified: boolean;
  verifiedCount: number;
  unconfirmedCount: number;
  failedCount: number;
  totalSteps: number;
  linkedRunId?: string;
  linkedRunKind?: 'agent' | 'workflow';
  pendingApprovalStepId?: string;
  pendingApprovalLabel?: string;
  plan?: TaskPlan;
  composedPlan?: ComposedWorkflowPlan;
  summary: string;
  memoryHintsCount: number;
  matchedVerifiedSkillsCount: number;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export type TurnRouteKind =
  | 'voice_control'
  | 'conversation'
  | 'goal_plan'
  | 'needs_clarification'
  | 'blocked_infeasible';

export interface RoutedUserTurnResult {
  route: TurnRouteKind;
  normalizedText: string;
  source: 'text' | 'voice';
  voiceAnalysis?: AnalyzedVoiceTurn;
  memoryHints: string[];
  /** Stage 9 structured, privacy-preserving context intelligence package. */
  contextPackage?: TaskContextPackage;
  matchedVerifiedSkillIds: string[];
  composedPlan?: ComposedWorkflowPlan;
  decisions?: Record<string, DecisionResult>;
  taskPlan?: TaskPlan;
  blockedReason?: string;
  clarificationQuestions?: string[];
  requiresApproval: boolean;
  /** Voice never elevates trust or bypasses confirmation gates. */
  trustElevatedByVoice: false;
}

interface InternalTaskControl {
  taskId: string;
  abortController: AbortController;
  linkedRunId?: string;
  linkedRunKind?: 'agent' | 'workflow';
  approvalResolver?: (approved: boolean) => void;
  paused: boolean;
  cancelled: boolean;
}

const orchestratedTasks = new Map<string, OrchestratedTaskSnapshot>();
const activeTaskControls = new Map<string, InternalTaskControl>();
const taskListeners = new Set<(tasks: OrchestratedTaskSnapshot[]) => void>();
const MAX_TRACKED_TASKS = 30;
const TERMINAL_ORCHESTRATED_STATUSES = new Set<OrchestratedTaskStatus>([
  'completed_verified',
  'completed_with_unconfirmed',
  'needs_clarification',
  'failed',
  'blocked',
  'cancelled',
]);

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function cloneSnapshot(s: OrchestratedTaskSnapshot): OrchestratedTaskSnapshot {
  return { ...s };
}

function emitTaskSnapshots(): void {
  const list = listOrchestratedTasks();
  for (const listener of taskListeners) {
    try {
      listener(list);
    } catch {
      // Never break orchestrator on subscriber errors
    }
  }
}

function upsertTaskSnapshot(snap: OrchestratedTaskSnapshot): OrchestratedTaskSnapshot {
  snap.updatedAt = nowIso();
  orchestratedTasks.set(snap.taskId, snap);
  if (orchestratedTasks.size > MAX_TRACKED_TASKS) {
    const oldestKey = orchestratedTasks.keys().next().value;
    if (oldestKey) orchestratedTasks.delete(oldestKey);
  }
  emitTaskSnapshots();
  return cloneSnapshot(snap);
}

export function listOrchestratedTasks(): OrchestratedTaskSnapshot[] {
  return Array.from(orchestratedTasks.values())
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(cloneSnapshot);
}

export function getOrchestratedTask(taskId: string): OrchestratedTaskSnapshot | null {
  const found = orchestratedTasks.get(taskId);
  return found ? cloneSnapshot(found) : null;
}

export function subscribeOrchestratedTasks(
  listener: (tasks: OrchestratedTaskSnapshot[]) => void
): () => void {
  taskListeners.add(listener);
  return () => taskListeners.delete(listener);
}

export function clearOrchestratedTasks(): void {
  for (const ctrl of activeTaskControls.values()) {
    ctrl.cancelled = true;
    ctrl.abortController.abort();
    if (ctrl.approvalResolver) {
      const resolve = ctrl.approvalResolver;
      ctrl.approvalResolver = undefined;
      resolve(false);
    }
    if (ctrl.linkedRunId) {
      if (ctrl.linkedRunKind === 'workflow') cancelWorkflow(ctrl.linkedRunId);
      else if (ctrl.linkedRunKind === 'agent') cancelExecution(ctrl.linkedRunId);
    }
  }
  activeTaskControls.clear();
  orchestratedTasks.clear();
  emitTaskSnapshots();
}

/**
 * Unified Pause / Resume / Cancel / Approval controls propagating across
 * Stage 6 AbortController AND linked Stage 4 execution runners.
 * Terminal task states are immutable and reject invalid transitions.
 */
export function cancelOrchestratedTask(taskId: string): boolean {
  const ctrl = activeTaskControls.get(taskId);
  const snap = orchestratedTasks.get(taskId);
  if (!ctrl && !snap) {
    return cancelAutonomousTask(taskId);
  }
  if (snap && TERMINAL_ORCHESTRATED_STATUSES.has(snap.status)) {
    return false;
  }
  if (ctrl) {
    ctrl.cancelled = true;
    ctrl.abortController.abort();
    if (ctrl.approvalResolver) {
      const resolve = ctrl.approvalResolver;
      ctrl.approvalResolver = undefined;
      resolve(false);
    }
    if (ctrl.linkedRunId) {
      if (ctrl.linkedRunKind === 'workflow') cancelWorkflow(ctrl.linkedRunId);
      else if (ctrl.linkedRunKind === 'agent') cancelExecution(ctrl.linkedRunId);
    }
  }
  if (snap) {
    snap.status = 'cancelled';
    snap.allVerified = false;
    snap.finishedAt = nowIso();
    snap.summary = 'Task cancelled by owner.';
    upsertTaskSnapshot(snap);
  }
  return true;
}

export function pauseOrchestratedTask(taskId: string): boolean {
  const ctrl = activeTaskControls.get(taskId);
  const snap = orchestratedTasks.get(taskId);
  if (!ctrl || !snap) {
    return pauseAutonomousTask(taskId);
  }
  if (ctrl.cancelled || ctrl.paused || TERMINAL_ORCHESTRATED_STATUSES.has(snap.status)) {
    return false;
  }
  ctrl.paused = true;
  if (ctrl.linkedRunId) {
    if (ctrl.linkedRunKind === 'workflow') pauseWorkflow(ctrl.linkedRunId);
    else if (ctrl.linkedRunKind === 'agent') pauseExecution(ctrl.linkedRunId);
  }
  snap.status = 'paused';
  upsertTaskSnapshot(snap);
  return true;
}

export function resumeOrchestratedTask(taskId: string): boolean {
  const ctrl = activeTaskControls.get(taskId);
  const snap = orchestratedTasks.get(taskId);
  if (!ctrl || !snap) {
    return resumeAutonomousTask(taskId);
  }
  if (ctrl.cancelled || !ctrl.paused || TERMINAL_ORCHESTRATED_STATUSES.has(snap.status)) {
    return false;
  }
  ctrl.paused = false;
  if (ctrl.linkedRunId) {
    if (ctrl.linkedRunKind === 'workflow') resumeWorkflow(ctrl.linkedRunId);
    else if (ctrl.linkedRunKind === 'agent') resumeExecution(ctrl.linkedRunId);
  }
  snap.status = 'running';
  upsertTaskSnapshot(snap);
  return true;
}

export function resolveOrchestratedTaskApproval(
  taskId: string,
  approved: boolean
): boolean {
  const ctrl = activeTaskControls.get(taskId);
  const snap = orchestratedTasks.get(taskId);
  if (!ctrl || ctrl.cancelled) return false;
  if (snap && (TERMINAL_ORCHESTRATED_STATUSES.has(snap.status) || snap.status !== 'awaiting_approval')) {
    return false;
  }

  if (ctrl.linkedRunId && ctrl.linkedRunKind === 'agent' && snap?.pendingApprovalStepId) {
    return resolveStepApproval(ctrl.linkedRunId, snap.pendingApprovalStepId, approved);
  }

  if (ctrl.approvalResolver) {
    const resolve = ctrl.approvalResolver;
    ctrl.approvalResolver = undefined;
    resolve(approved);
    return true;
  }
  return false;
}

/**
 * Generates an honest spoken summary using existing `voiceService.speakText()`.
 * NEVER claims a task is "completed and verified" when any step is unconfirmed/dispatched.
 */
export function speakOrchestratedOutcome(
  snapshot: OrchestratedTaskSnapshot,
  opts?: { enabled?: boolean; locale?: string }
): boolean {
  if (!opts?.enabled) return false;
  let spoken: string;
  if (snapshot.status === 'completed_verified' && snapshot.allVerified) {
    spoken = `Done. Verified all ${snapshot.verifiedCount} steps.`;
  } else if (snapshot.status === 'completed_with_unconfirmed') {
    spoken = `Finished with ${snapshot.unconfirmedCount} unconfirmed step${snapshot.unconfirmedCount === 1 ? '' : 's'}. Please verify on screen.`;
  } else if (snapshot.status === 'awaiting_approval') {
    spoken = `Approval required before running ${snapshot.pendingApprovalLabel ?? 'the next step'}.`;
  } else if (snapshot.status === 'cancelled') {
    spoken = 'Task cancelled.';
  } else if (snapshot.status === 'blocked') {
    spoken = 'Task blocked by permission, approval, or safety policy.';
  } else if (snapshot.status === 'needs_clarification') {
    spoken = 'I need a quick clarification before planning that task.';
  } else {
    spoken = snapshot.summary || 'Task did not complete.';
  }

  return speakText({
    text: spoken,
    language: opts.locale ?? 'en-US',
    rate: 1.0,
    pitch: 1.0,
  });
}

/**
 * Routes a typed or spoken user turn cleanly between:
 *   - voice playback/session control
 *   - ordinary AI conversation / informational question
 *   - NMAI Stage 6 structured goal understanding & decision plan (plan-only!)
 *
 * Respects `shareMemoryWithAI` privacy boundary and never elevates trust for voice.
 */
export function routeUserTurn(params: {
  text: string;
  source?: 'text' | 'voice';
  plannerContext: PlannerContext;
  memories?: MemoryEntry[];
  shareMemoryWithAI?: boolean;
  currentLanguageMode?: VoiceLanguageMode;
  decisionContext?: Partial<DecisionContext>;
  forceGoalPlan?: boolean;
}): RoutedUserTurnResult {
  const source = params.source ?? 'text';
  const raw = params.text.trim();
  const voiceAnalysis =
    source === 'voice'
      ? analyzeVoiceTurn(raw, { currentLanguageMode: params.currentLanguageMode })
      : undefined;

  if (voiceAnalysis?.kind === 'voice-control') {
    return {
      route: 'voice_control',
      normalizedText: voiceAnalysis.normalizedCommandText,
      source,
      voiceAnalysis,
      memoryHints: [],
      matchedVerifiedSkillIds: [],
      requiresApproval: false,
      trustElevatedByVoice: false,
    };
  }

  const normalizedText = voiceAnalysis?.normalizedCommandText || raw;
  const contextPackage = buildTaskContextPackage({
    query: normalizedText,
    entries: params.memories ?? [],
    shareMemoryWithAI: Boolean(params.shareMemoryWithAI),
    plannerContext: params.plannerContext,
    limit: 5,
  });
  const memoryHints = contextPackage.promptLines;

  const goal = parseStructuredGoal(normalizedText, params.plannerContext);
  if (!goal.feasible) {
    return {
      route: 'blocked_infeasible',
      normalizedText,
      source,
      voiceAnalysis,
      memoryHints,
      contextPackage,
      matchedVerifiedSkillIds: [],
      blockedReason: goal.infeasibilityReason ?? 'Goal is infeasible or disallowed.',
      requiresApproval: false,
      trustElevatedByVoice: false,
    };
  }

  const isActionCandidate =
    Boolean(params.forceGoalPlan) ||
    voiceAnalysis?.kind === 'command' ||
    /\b(turn\s+on|turn\s+off|set\s+(?:volume|brightness)|mute|unmute|launch|open\s+(?:app|settings|youtube|spotify|maps|roblox)|check\s+(?:battery|diagnostics)|dismiss\s+notification|plan\s+)/i.test(
      normalizedText
    );

  if (!isActionCandidate) {
    return {
      route: 'conversation',
      normalizedText,
      source,
      voiceAnalysis,
      memoryHints,
      contextPackage,
      matchedVerifiedSkillIds: [],
      requiresApproval: false,
      trustElevatedByVoice: false,
    };
  }

  const requiredClarifications = goal.clarificationsNeeded.filter((c) => c.required);
  if (requiredClarifications.length > 0) {
    return {
      route: 'needs_clarification',
      normalizedText,
      source,
      voiceAnalysis,
      memoryHints,
      matchedVerifiedSkillIds: [],
      clarificationQuestions: requiredClarifications.map((c) => c.question),
      requiresApproval: false,
      trustElevatedByVoice: false,
    };
  }

  const enrichedContext: PlannerContext = {
    ...params.plannerContext,
    memoryHints,
  };
  const { plan, decisions } = planAndDecideGoal(normalizedText, {
    plannerContext: enrichedContext,
    decisionContext: params.decisionContext,
  });

  // Only include strictly verified, eligible skills
  const matchedVerifiedSkillIds = findMatchingSkills(normalizedText, 3)
    .filter((s) => s.verified === true && validateSkillForExecution(s, enrichedContext).eligible)
    .map((s) => s.id);

  const taskPlan = composedPlanToTaskPlan(plan, enrichedContext);

  return {
    route: 'goal_plan',
    normalizedText,
    source,
    voiceAnalysis,
    memoryHints,
    contextPackage,
    matchedVerifiedSkillIds,
    composedPlan: plan,
    decisions,
    taskPlan,
    requiresApproval:
      plan.requiresUserApproval ||
      Boolean(voiceAnalysis?.requiresPlannerApprovalCheck) ||
      Object.values(decisions).some((d) => d.approvalRequired),
    trustElevatedByVoice: false,
  };
}

/**
 * Convenience helper for `App.tsx` TaskPlanner integration: builds a validated,
 * Stage 6-enriched `TaskPlan` (strictly `plan-only`) reusing memory & verified skills.
 */
export function buildIntegratedTaskPlan(params: {
  request: string;
  plannerContext: PlannerContext;
  memories?: MemoryEntry[];
  shareMemoryWithAI?: boolean;
}): {
  taskPlan: TaskPlan;
  composedPlan: ComposedWorkflowPlan;
  matchedVerifiedSkillIds: string[];
  contextPackage: TaskContextPackage;
} {
  const contextPackage = buildTaskContextPackage({
    query: params.request,
    entries: params.memories ?? [],
    shareMemoryWithAI: Boolean(params.shareMemoryWithAI),
    plannerContext: params.plannerContext,
    limit: 6,
  });
  const ctx: PlannerContext = { ...params.plannerContext, memoryHints: contextPackage.promptLines };
  const goal = parseStructuredGoal(params.request, ctx);
  const composedPlan = composeCrossWorkflowPlan([goal], ctx);
  const taskPlan = composedPlanToTaskPlan(composedPlan, ctx);
  const matchedVerifiedSkillIds = composedPlan.matchedSkills.map((s) => s.id);
  return { taskPlan, composedPlan, matchedVerifiedSkillIds, contextPackage };
}

export function buildTaskContextIntelligence(params: {
  query: string;
  memories: MemoryEntry[];
  shareMemoryWithAI: boolean;
  plannerContext?: PlannerContext;
  conversationId?: string;
  projectId?: string;
  limit?: number;
}): TaskContextPackage {
  return buildTaskContextPackage({
    query: params.query,
    entries: params.memories,
    shareMemoryWithAI: params.shareMemoryWithAI,
    plannerContext: params.plannerContext,
    conversationId: params.conversationId,
    projectId: params.projectId,
    limit: params.limit,
  });
}

/**
 * Creates a Stage 6 `stepExecutor` backed by the REAL Stage 4 execution runners
 * (`executeWorkflowTemplate` for template-backed steps or `startPlanExecution`
 * for planner tool steps). Preserves Stage 2 5-state verification truthfulness.
 */
export function createStage4StepExecutor(params: {
  taskId: string;
  plannerContext: PlannerContext;
  memories?: MemoryEntry[];
  model?: StartExecutionOptions['model'];
  toolHandlers?: StartExecutionOptions['toolHandlers'];
  workflowOptions?: Partial<WorkflowExecutionOptions>;
}): ExecuteControlledGoalOptions['stepExecutor'] {
  return async (subTask: DecomposedSubTask, signal: AbortSignal): Promise<SubTaskExecutionOutcome> => {
    const startMs = Date.now();
    const ctrl = activeTaskControls.get(params.taskId);

    // Block unverified/unapproved skills even at execution bridge boundary
    if (subTask.matchedSkillId) {
      const eligibility = verifyLearnedProcedureEligibility({
        sourceSkillId: subTask.matchedSkillId,
      });
      if (!eligibility.eligible) {
        return {
          subTaskId: subTask.id,
          canonicalActionId: subTask.canonicalActionId,
          verificationStatus: 'failed',
          verified: false,
          ok: false,
          errorCode: 'PERMISSION_REQUIRED',
          errorMessage: eligibility.reason,
          durationMs: Date.now() - startMs,
        };
      }
    }

    // Option A: Route matching declarative workflow template via Stage 4 workflowEngine
    const matchingTemplate = subTask.matchedWorkflowTemplateId
      ? listWorkflowTemplates().find((t) => t.id === subTask.matchedWorkflowTemplateId)
      : undefined;

    if (matchingTemplate && !params.toolHandlers && params.workflowOptions?.params) {
      const wfSnap = await executeWorkflowTemplate(matchingTemplate, {
        ...params.workflowOptions,
        preApproved: true,
        signal,
      });
      if (ctrl) {
        ctrl.linkedRunId = wfSnap.runId;
        ctrl.linkedRunKind = 'workflow';
      }
      const lastStep = wfSnap.stepResults[wfSnap.stepResults.length - 1];
      const verStatus: VerificationOutcomeState =
        wfSnap.state === 'completed'
          ? 'verified'
          : wfSnap.state === 'unconfirmed'
            ? 'unconfirmed'
            : wfSnap.state === 'cancelled'
              ? 'unconfirmed'
              : lastStep?.verificationStatus ?? 'failed';

      return {
        subTaskId: subTask.id,
        canonicalActionId: subTask.canonicalActionId,
        verificationStatus: verStatus,
        verified: verStatus === 'verified' && wfSnap.state === 'completed',
        ok: wfSnap.state === 'completed' || wfSnap.state === 'unconfirmed',
        cancelled: wfSnap.state === 'cancelled',
        errorCode: (wfSnap.error?.errorCode as NmaiErrorCode | undefined) ?? undefined,
        errorMessage: wfSnap.state === 'completed' ? undefined : wfSnap.summary,
        evidence: lastStep?.verificationEvidence ?? null,
        recoveryAttempts: lastStep?.retryInfo?.attempts ?? 1,
        recoveryStrategies: lastStep?.retryInfo?.history?.map((h) => h.strategy) ?? [],
        durationMs: Date.now() - startMs,
      };
    }

    // Option B: Route through real Phase 4.2 / NMAI Stage 4 `startPlanExecution`
    const singlePlan: TaskPlan = {
      id: `s7-${params.taskId}-${subTask.id}`,
      schemaVersion: 1,
      executionMode: 'plan-only',
      source: 'local-deterministic',
      createdAt: nowIso(),
      updatedAt: nowIso(),
      summary: subTask.label,
      analysis: {
        rawRequest: subTask.label,
        objective: subTask.label,
        requiredActions: [subTask.label],
        dependenciesSummary: [],
        constraints: [],
        priority: 'normal',
        priorityReason: 'Stage 7 single-step runner delegation.',
        clarificationsNeeded: [],
        hasContradiction: false,
        detectedImpossibleActions: [],
      },
      priority: 'normal',
      steps: [
        {
          id: subTask.id,
          order: 1,
          objective: subTask.label,
          agent: 'planning',
          requiredTool: subTask.requiredTool,
          dependencies: [],
          expectedResult: subTask.expectedResult,
          canRunIndependently: false,
          parallelGroup: 0,
          requiresApproval: subTask.requiresApproval,
          status: 'PLANNED',
          canonicalActionId: subTask.canonicalActionId ?? undefined,
        },
      ],
      validation: {
        valid: true,
        status: 'valid',
        issues: [],
        unavailableTools: [],
        checkedAt: nowIso(),
      },
      totalWaves: 1,
      status: 'PLANNED',
      disclaimer: 'Executed through Stage 4 controlled runner.',
    };

    const onAbort = () => {
      if (ctrl?.linkedRunId && ctrl.linkedRunKind === 'agent') {
        cancelExecution(ctrl.linkedRunId);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      const runSnap: ExecutionRunSnapshot = await startPlanExecution(singlePlan, {
        context: params.plannerContext,
        memories: params.memories,
        model: params.model,
        toolHandlers: params.toolHandlers,
        preApprovedStepIds: [subTask.id], // Only called AFTER Stage 6 approval gate succeeded
        onUpdate: (live) => {
          if (ctrl && !ctrl.linkedRunId) {
            ctrl.linkedRunId = live.runId;
            ctrl.linkedRunKind = 'agent';
          }
          if (signal.aborted) {
            cancelExecution(live.runId);
          }
        },
      });

      const rec = runSnap.stepStates[subTask.id];
      const rawStatus = rec?.verificationStatus;
      const verStatus: VerificationOutcomeState =
        runSnap.status === 'cancelled' || rec?.state === 'CANCELLED'
          ? 'unconfirmed'
          : rec?.state === 'SUCCESS' && rec.verified && rawStatus === 'verified'
            ? 'verified'
            : rawStatus === 'dispatched' || rawStatus === 'executed' || rawStatus === 'unconfirmed'
              ? rawStatus
              : rec?.state === 'SUCCESS' && rec.verified && !rawStatus
                ? 'verified'
                : 'failed';

      return {
        subTaskId: subTask.id,
        canonicalActionId: subTask.canonicalActionId,
        verificationStatus: verStatus,
        verified: verStatus === 'verified' && rec?.state === 'SUCCESS',
        ok: rec?.state === 'SUCCESS' || verStatus === 'dispatched' || verStatus === 'executed',
        cancelled: runSnap.status === 'cancelled' || rec?.state === 'CANCELLED',
        errorCode: (rec?.errorCode as NmaiErrorCode | undefined) ?? undefined,
        errorMessage: rec?.errorMessage ?? runSnap.errorSummary,
        recoveryAttempts: rec?.retryInfo?.attempts ?? rec?.attempts ?? 1,
        recoveryStrategies: rec?.retryInfo?.history?.map((h) => h.strategy) ?? [],
        durationMs: rec?.durationMs ?? Date.now() - startMs,
      };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };
}

export interface ExecuteUnifiedGoalParams {
  requestText: string;
  source?: 'text' | 'voice';
  plannerContext: PlannerContext;
  memories?: MemoryEntry[];
  shareMemoryWithAI?: boolean;
  decisionContext?: Partial<DecisionContext>;
  model?: StartExecutionOptions['model'];
  toolHandlers?: StartExecutionOptions['toolHandlers'];
  workflowOptions?: Partial<WorkflowExecutionOptions>;
  /** Custom executor override (otherwise delegates to real Stage 4 runners). */
  stepExecutor?: ExecuteControlledGoalOptions['stepExecutor'];
  /** Owner approval handler. If omitted, execution halts cleanly as `awaiting_approval`. */
  approvalHandler?: ExecuteControlledGoalOptions['approvalHandler'];
  maxReplans?: number;
  signal?: AbortSignal;
  voiceFeedback?: { enabled: boolean; locale?: string };
}

/**
 * Full end-to-end Stage 7 orchestration:
 * Input (text/voice) -> Memory + Verified Skills -> Stage 6 Goal & Decision ->
 * Unified Approval Gate -> Stage 4 Execution Runner -> Stage 2 Verification ->
 * Stage 5 Local Feedback -> Working Memory Summary -> Optional Honest Voice Summary.
 */
export async function executeUnifiedGoal(
  params: ExecuteUnifiedGoalParams
): Promise<{
  task: OrchestratedTaskSnapshot;
  result: ControlledGoalExecutionResult;
}> {
  const taskId = makeId('s7task');
  const startedAt = nowIso();
  const abortController = new AbortController();
  const onExternalAbort = () => cancelOrchestratedTask(taskId);

  if (params.signal) {
    if (params.signal.aborted) abortController.abort();
    else params.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const ctrl: InternalTaskControl = {
    taskId,
    abortController,
    paused: false,
    cancelled: abortController.signal.aborted,
  };
  activeTaskControls.set(taskId, ctrl);

  const memoryHints =
    params.shareMemoryWithAI && params.memories && params.memories.length > 0
      ? retrieveMemoriesForTask(params.memories, { query: params.requestText, limit: 6 }).promptLines
      : [];
  const enrichedPlannerContext: PlannerContext = {
    ...params.plannerContext,
    memoryHints,
  };

  const safeRequestText = redactSensitiveBridgeText(params.requestText).text;
  const snap: OrchestratedTaskSnapshot = {
    taskId,
    schemaVersion: NMAI_STAGE7_SCHEMA_VERSION,
    subsystem: NMAI_STAGE7_SUBSYSTEM,
    isModelWeightTraining: false,
    requestText: safeRequestText,
    source: params.source ?? 'text',
    status: 'running',
    allVerified: false,
    verifiedCount: 0,
    unconfirmedCount: 0,
    failedCount: 0,
    totalSteps: 0,
    memoryHintsCount: memoryHints.length,
    matchedVerifiedSkillsCount: 0,
    summary: 'Orchestrating goal across NMAI Stages 1–6...',
    startedAt,
    updatedAt: startedAt,
  };
  upsertTaskSnapshot(snap);

  // Avoid double-recording Stage 5 feedback when delegating to Stage 4 runners
  const usingStage4Runner = !params.stepExecutor;
  const executor =
    params.stepExecutor ??
    createStage4StepExecutor({
      taskId,
      plannerContext: enrichedPlannerContext,
      memories: params.memories,
      model: params.model,
      toolHandlers: params.toolHandlers,
      workflowOptions: params.workflowOptions,
    });

  const wrappedApprovalHandler: ExecuteControlledGoalOptions['approvalHandler'] =
    params.approvalHandler
      ? async (subTask, decision) => {
          snap.status = 'awaiting_approval';
          snap.pendingApprovalStepId = subTask.id;
          snap.pendingApprovalLabel = subTask.label;
          snap.summary = `Awaiting explicit owner approval for "${subTask.label}".`;
          upsertTaskSnapshot(snap);
          const approved = await params.approvalHandler!(subTask, decision);
          snap.pendingApprovalStepId = undefined;
          snap.pendingApprovalLabel = undefined;
          if (approved && !ctrl.cancelled) {
            snap.status = 'running';
            upsertTaskSnapshot(snap);
          }
          return approved;
        }
      : undefined;

  try {
    const clampedReplans =
      params.maxReplans !== undefined && Number.isFinite(params.maxReplans)
        ? Math.max(0, Math.min(Math.floor(params.maxReplans), HARD_MAX_REPLANS))
        : undefined;
    const result = await executeControlledGoal(params.requestText, {
      plannerContext: enrichedPlannerContext,
      decisionContext: params.decisionContext,
      stepExecutor: executor,
      approvalHandler: wrappedApprovalHandler,
      maxReplans: clampedReplans,
      signal: abortController.signal,
      recordStage5Feedback: !usingStage4Runner,
    });

    const latestBySubTask = new Map<string, SubTaskExecutionOutcome>();
    for (const outcome of result.stepOutcomes) {
      latestBySubTask.set(outcome.subTaskId, outcome);
    }
    const finalOutcomes = Array.from(latestBySubTask.values());
    const verifiedCount = finalOutcomes.filter(
      (o) => o.verificationStatus === 'verified' && o.verified
    ).length;
    const unconfirmedCount = finalOutcomes.filter(
      (o) =>
        o.verificationStatus === 'dispatched' ||
        o.verificationStatus === 'executed' ||
        o.verificationStatus === 'unconfirmed'
    ).length;
    const failedCount = finalOutcomes.filter(
      (o) => o.verificationStatus === 'failed' && !o.cancelled
    ).length;

    snap.status =
      result.status === 'replanned_failed' ? 'failed' : result.status;
    snap.allVerified = result.allRequiredVerified;
    snap.verifiedCount = verifiedCount;
    snap.unconfirmedCount = unconfirmedCount;
    snap.failedCount = failedCount;
    snap.totalSteps = result.plan.subTasks.length;
    snap.linkedRunId = ctrl.linkedRunId;
    snap.linkedRunKind = ctrl.linkedRunKind;
    snap.pendingApprovalStepId = result.pendingApprovalSubTaskId;
    snap.composedPlan = result.plan;
    snap.plan = composedPlanToTaskPlan(result.plan, enrichedPlannerContext);
    snap.matchedVerifiedSkillsCount = result.plan.matchedSkills.length;
    snap.summary = redactSensitiveBridgeText(result.summary).text;
    snap.finishedAt = result.finishedAt;

    upsertTaskSnapshot(snap);

    // Record compact, privacy-safe summary into working memory
    try {
      setWorkingMemoryItem({
        key: `nmai-s7-${taskId.slice(-6)}`,
        value: `Goal finished as ${snap.status} (${verifiedCount}/${snap.totalSteps} verified, ${unconfirmedCount} unconfirmed).`,
        source: 'planner',
      });
    } catch {
      // Never break execution on working memory write error
    }

    if (params.voiceFeedback?.enabled) {
      speakOrchestratedOutcome(snap, params.voiceFeedback);
    }

    return { task: cloneSnapshot(snap), result };
  } finally {
    if (params.signal) {
      params.signal.removeEventListener('abort', onExternalAbort);
    }
    activeTaskControls.delete(taskId);
  }
}

// ---------------------------------------------------------------------------
// Stage 8 — Persistent Autonomous Task Integration (Zero Duplicate Managers)
// ---------------------------------------------------------------------------

export interface SubmitPersistentGoalTaskParams {
  requestText: string;
  plannerContext: PlannerContext;
  memories?: MemoryEntry[];
  shareMemoryWithAI?: boolean;
  priority?: PersistentAutonomousTask['priority'];
  dependencies?: string[];
  idempotencyKey?: string;
  maxTaskTimeoutMs?: number;
  preApprovedNodeIds?: string[];
  autoStart?: boolean;
  workflow?: WorkflowDefinition;
  nodeHandlers?: EnqueueAutonomousTaskOptions['nodeHandlers'];
}

/**
 * Routes a goal through Stage 6/7 planning (honoring `shareMemoryWithAI` and
 * verified Skill Memory only) and submits it into the existing persistent
 * `autonomousAgentManager.ts` queue with Stage 8 safety guards.
 */
export function submitPersistentGoalTask(
  params: SubmitPersistentGoalTaskParams
): { task: PersistentAutonomousTask; matchedVerifiedSkillIds: string[] } {
  const safeMemories = params.shareMemoryWithAI ? params.memories ?? [] : [];
  const integrated = buildIntegratedTaskPlan({
    request: params.requestText,
    plannerContext: params.plannerContext,
    memories: safeMemories,
    shareMemoryWithAI: params.shareMemoryWithAI,
  });

  const nodes: WorkflowNode[] = integrated.taskPlan.steps.map((s) => ({
    id: s.id,
    label: s.objective,
    kind: s.requiredTool === 'verify.outcome' ? 'verification' : 'tool',
    assignedRole:
      s.requiredTool === 'verify.outcome'
        ? 'verifier'
        : s.requiredTool === 'memory.search'
          ? 'researcher'
          : 'executor',
    requiredTool: s.requiredTool,
    dependencies: [...s.dependencies],
    requiresApproval: s.requiresApproval,
    expectedOutcome: s.expectedResult,
    note: s.note,
  }));

  if (!nodes.some((n) => n.kind === 'verification')) {
    nodes.push({
      id: 'verify-s8-final',
      label: 'Verify all step outcomes honestly',
      kind: 'verification',
      assignedRole: 'verifier',
      requiredTool: 'verify.outcome',
      dependencies: nodes.map((n) => n.id),
      expectedOutcome: 'Stage 2 verification evidence confirmed for all upstream steps.',
    });
  }

  const workflow: WorkflowDefinition =
    params.workflow ?? {
      id: `wf-s8-${integrated.taskPlan.id}`,
      name: integrated.taskPlan.summary.slice(0, 64),
      description: integrated.taskPlan.analysis.objective,
      version: 1,
      nodes,
      defaultTimeoutMs: 25_000,
      defaultRetryPolicy: { maxRetries: 1, baseDelayMs: 200, retryableOnly: true },
    };

  const task = enqueueAutonomousTask({
    goal: params.requestText,
    priority: params.priority ?? integrated.taskPlan.priority,
    dependencies: params.dependencies,
    workflow,
    idempotencyKey: params.idempotencyKey,
    maxTaskTimeoutMs: params.maxTaskTimeoutMs,
    preApprovedNodeIds: params.preApprovedNodeIds,
    memories: safeMemories,
    context: params.plannerContext,
    autoStart: params.autoStart,
    nodeHandlers: params.nodeHandlers,
    useSkillMemory: false, // Already resolved strictly through Stage 6/7
    useOptimizer: false,
  });

  return { task, matchedVerifiedSkillIds: integrated.matchedVerifiedSkillIds };
}

export function recoverStage8PersistentTasks(): {
  tasks: PersistentAutonomousTask[];
  report: TaskRecoveryReport | null;
} {
  const tasks = recoverInterruptedAutonomousTasks();
  return { tasks, report: getLastTaskRecoveryReport() };
}

export function recoverStage8Task(
  taskId: string,
  options?: {
    allowRetryUncertainNodeIds?: string[];
    nodeHandlers?: EnqueueAutonomousTaskOptions['nodeHandlers'];
  }
): { recovered: boolean; reason: string; uncertainBlockedIds: string[] } {
  return recoverAutonomousTask(taskId, options);
}

export function listStage8PersistentTasks(): PersistentAutonomousTask[] {
  return loadAutonomousTasks();
}

export function getStage8PersistentTask(taskId: string): PersistentAutonomousTask | null {
  return loadAutonomousTasks().find((t) => t.id === taskId) ?? null;
}

export function listStage8TaskAuditHistory(): TaskAuditEntry[] {
  return loadTaskAuditHistory();
}

export async function suspendStage8TasksForBackground(): Promise<{
  suspendedCount: number;
  nativeScheduledCount: number;
  canContinueWhenTerminated: false;
}> {
  return coordinateBackgroundSuspend();
}

export function waitForStage8Task(
  taskId: string,
  timeoutMs = 30_000
): Promise<PersistentAutonomousTask> {
  return waitForAutonomousTask(taskId, timeoutMs);
}

// ---------------------------------------------------------------------------
// Stage 10 — Read-Only Reliability, Security & Resource Summary (Zero Polling)
// ---------------------------------------------------------------------------

export interface Stage10ReliabilitySummary {
  trackedOrchestratedTasks: number;
  activeOrchestratedControls: number;
  maxTrackedOrchestratedTasks: number;
  persistentTasksCount: number;
  interruptedPersistentTasksCount: number;
  auditEntriesCount: number;
  hardMaxReplans: number;
  lastTaskRecoveryReport: TaskRecoveryReport | null;
  lastMemoryCorruptionReport: ReturnType<typeof getLastMemoryCorruptionReport>;
}

export function getStage10ReliabilitySummary(): Stage10ReliabilitySummary {
  const persistent = loadAutonomousTasks();
  return {
    trackedOrchestratedTasks: orchestratedTasks.size,
    activeOrchestratedControls: activeTaskControls.size,
    maxTrackedOrchestratedTasks: MAX_TRACKED_TASKS,
    persistentTasksCount: persistent.length,
    interruptedPersistentTasksCount: persistent.filter((t) => t.status === 'interrupted').length,
    auditEntriesCount: loadTaskAuditHistory().length,
    hardMaxReplans: HARD_MAX_REPLANS,
    lastTaskRecoveryReport: getLastTaskRecoveryReport(),
    lastMemoryCorruptionReport: getLastMemoryCorruptionReport(),
  };
}


