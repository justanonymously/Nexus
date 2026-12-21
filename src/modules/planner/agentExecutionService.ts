/**
 * NEXUS 2.1 — Phase 4.2: Controlled Agent Execution Engine
 *
 * Executes approved Phase 4.1 TaskPlans with:
 *   - Strict DAG dependency ordering & parallel execution of independent READY steps
 *   - Honest step states: PLANNED, READY, RUNNING, SUCCESS, FAILED, SKIPPED, CANCELLED
 *   - Pre-execution tool availability, environment, permission, & connectivity verification
 *   - Strict output validation (never marks SUCCESS unless ok && verified && non-empty summary)
 *   - Bounded retry for retryable transient errors with backoff
 *   - Dependent-step skipping when prerequisites fail/skip/cancel
 *   - Start, Pause, Resume, and Cancel controls + duplicate execution lock
 *   - Explicit approval gate for sensitive/destructive/irreversible steps
 *   - Restart recovery (converts persisted running runs to 'interrupted') & duplicate-action prevention
 *   - Full Timeline integration
 */

import { detectSensitiveAction, recordAuditLog } from '../safety/safetyGuardrails';
import { recordTimelineEvent } from '../timeline/timelineStore';
import { getDefaultPlannerContext } from './taskPlannerService';
import type { TaskPlan } from './taskPlannerTypes';
import { evaluateToolAvailability, getToolDescriptor, isRegisteredTool } from './toolCatalog';
import {
  resolveToolExecutor,
  runWithTimeout,
  validateToolExecutionResult,
} from './toolExecutors';
import { executeWithControlledRecovery } from '../nmai/errorRecovery';
import {
  acquireNativeExecutionLock,
  resolvePlannerToolToCanonicalAction,
} from '../nmai/unifiedActionRegistry';
import { recordExecutionFeedback } from '../nmai/adaptiveReliabilityEngine';
import type { NmaiErrorCode } from '../nmai/errorRecovery';
import type {
  ExecutionLogEntry,
  ExecutionRunSnapshot,
  StartExecutionOptions,
  StepExecutionRecord,
} from './executionTypes';

const RUNS_STORAGE_KEY = 'nexus_execution_runs_v1';
const MAX_SAVED_RUNS = 20;
const MAX_LOG_ENTRIES = 120;

interface InternalRunController {
  runId: string;
  planId: string;
  paused: boolean;
  cancelled: boolean;
  abortController: AbortController;
  resumeWaiters: Array<() => void>;
  approvalResolvers: Map<string, (approved: boolean) => void>;
}

const activeRunsByRunId = new Map<string, InternalRunController>();
const activeRunIdByPlanId = new Map<string, string>();
const listeners = new Set<(runs: ExecutionRunSnapshot[]) => void>();

function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function nowIso(): string {
  return new Date().toISOString();
}

function stepSignature(stepId: string, requiredTool: string): string {
  return `${stepId}::${requiredTool}`;
}

function cloneSnapshot(snapshot: ExecutionRunSnapshot): ExecutionRunSnapshot {
  const stepStates: Record<string, StepExecutionRecord> = {};
  for (const [k, v] of Object.entries(snapshot.stepStates)) {
    stepStates[k] = { ...v, dependencies: [...v.dependencies] };
  }
  return {
    ...snapshot,
    currentStepIds: [...snapshot.currentStepIds],
    completedSignatures: [...snapshot.completedSignatures],
    logs: snapshot.logs.map((l) => ({ ...l })),
    stepStates,
  };
}

function recomputeCounters(snapshot: ExecutionRunSnapshot): void {
  const records = Object.values(snapshot.stepStates);
  snapshot.totalSteps = records.length;
  snapshot.completedCount = records.filter((r) => r.state === 'SUCCESS').length;
  snapshot.failedCount = records.filter((r) => r.state === 'FAILED').length;
  snapshot.skippedCount = records.filter((r) => r.state === 'SKIPPED').length;
  snapshot.cancelledCount = records.filter((r) => r.state === 'CANCELLED').length;
  snapshot.progressPct =
    snapshot.totalSteps > 0
      ? Math.round((snapshot.completedCount / snapshot.totalSteps) * 100)
      : 0;
  snapshot.currentStepIds = records
    .filter((r) => r.state === 'RUNNING')
    .map((r) => r.stepId);
}

function appendRunLog(
  snapshot: ExecutionRunSnapshot,
  level: ExecutionLogEntry['level'],
  message: string,
  stepId?: string
): void {
  snapshot.logs.push({
    id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: nowIso(),
    stepId,
    level,
    message,
  });
  if (snapshot.logs.length > MAX_LOG_ENTRIES) {
    snapshot.logs = snapshot.logs.slice(-MAX_LOG_ENTRIES);
  }
}

function emitAll(runs: ExecutionRunSnapshot[]): void {
  for (const cb of listeners) {
    try {
      cb(runs.map(cloneSnapshot));
    } catch {
      // Ignore subscriber errors
    }
  }
}

// ---------------------------------------------------------------------------
// Persistence & Restart Recovery
// ---------------------------------------------------------------------------

export function loadExecutionRuns(): ExecutionRunSnapshot[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(RUNS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ExecutionRunSnapshot[]).slice(0, MAX_SAVED_RUNS) : [];
  } catch {
    return [];
  }
}

export function saveExecutionRuns(runs: ExecutionRunSnapshot[]): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(
      RUNS_STORAGE_KEY,
      JSON.stringify(runs.slice(0, MAX_SAVED_RUNS))
    );
  } catch {
    // Ignore quota errors
  }
}

function persistSnapshot(snapshot: ExecutionRunSnapshot): void {
  recomputeCounters(snapshot);
  snapshot.updatedAt = nowIso();
  const existing = loadExecutionRuns().filter((r) => r.runId !== snapshot.runId);
  const next = [cloneSnapshot(snapshot), ...existing].slice(0, MAX_SAVED_RUNS);
  saveExecutionRuns(next);
  emitAll(next);
}

/**
 * Safely recover any execution runs left in 'running' or 'awaiting_approval'
 * across an app restart/reload. Never silently re-executes side effects.
 */
export function recoverInterruptedRuns(): ExecutionRunSnapshot[] {
  const runs = loadExecutionRuns();
  let changed = false;
  const recovered = runs.map((run) => {
    if (
      (run.status === 'running' || run.status === 'awaiting_approval' || run.status === 'paused') &&
      !activeRunsByRunId.has(run.runId)
    ) {
      changed = true;
      const copy = cloneSnapshot(run);
      copy.status = 'interrupted';
      copy.pendingApprovalStepId = undefined;
      copy.pendingApprovalReason = undefined;
      copy.finishedAt = nowIso();
      copy.errorSummary = 'Execution interrupted by app restart. Completed steps preserved to prevent duplicates.';
      for (const rec of Object.values(copy.stepStates)) {
        if (rec.state === 'RUNNING' || rec.state === 'READY') {
          rec.state = 'FAILED';
          rec.errorCode = 'INTERRUPTED';
          rec.errorMessage = 'Interrupted by app restart before verification completed.';
          rec.finishedAt = nowIso();
        }
      }
      appendRunLog(copy, 'warn', copy.errorSummary);
      recomputeCounters(copy);
      recordTimelineEvent({
        category: 'error',
        status: 'cancelled',
        title: 'Execution run interrupted',
        summary: `${copy.completedCount}/${copy.totalSteps} step(s) completed before restart.`,
        source: 'ExecutionEngine',
        metadata: { runId: copy.runId, planId: copy.planId, completedCount: copy.completedCount },
      });
      return copy;
    }
    return run;
  });

  if (changed) {
    saveExecutionRuns(recovered);
    emitAll(recovered);
  }
  return recovered;
}

export function getLatestRunForPlan(planId: string): ExecutionRunSnapshot | null {
  const runs = loadExecutionRuns();
  return runs.find((r) => r.planId === planId) ?? null;
}

export function subscribeExecutionRuns(
  listener: (runs: ExecutionRunSnapshot[]) => void
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function clearExecutionHistory(): void {
  // Keep any currently running snapshots intact
  const active = loadExecutionRuns().filter((r) => activeRunsByRunId.has(r.runId));
  saveExecutionRuns(active);
  emitAll(active);
}

// ---------------------------------------------------------------------------
// Controls: Pause, Resume, Cancel, Approval
// ---------------------------------------------------------------------------

export function isPlanCurrentlyExecuting(planId: string): boolean {
  return activeRunIdByPlanId.has(planId);
}

export function pauseExecution(runId: string): boolean {
  const ctrl = activeRunsByRunId.get(runId);
  if (!ctrl || ctrl.cancelled) return false;
  ctrl.paused = true;
  return true;
}

export function resumeExecution(runId: string): boolean {
  const ctrl = activeRunsByRunId.get(runId);
  if (!ctrl || ctrl.cancelled) return false;
  ctrl.paused = false;
  const waiters = ctrl.resumeWaiters.splice(0, ctrl.resumeWaiters.length);
  for (const w of waiters) w();
  return true;
}

export function cancelExecution(runId: string): boolean {
  const ctrl = activeRunsByRunId.get(runId);
  if (!ctrl) return false;
  ctrl.cancelled = true;
  ctrl.paused = false;
  ctrl.abortController.abort();
  const waiters = ctrl.resumeWaiters.splice(0, ctrl.resumeWaiters.length);
  for (const w of waiters) w();
  for (const resolver of ctrl.approvalResolvers.values()) {
    resolver(false);
  }
  ctrl.approvalResolvers.clear();
  return true;
}

export function resolveStepApproval(
  runId: string,
  stepId: string,
  approved: boolean
): boolean {
  const ctrl = activeRunsByRunId.get(runId);
  if (!ctrl) return false;
  const resolver = ctrl.approvalResolvers.get(stepId);
  if (!resolver) return false;
  ctrl.approvalResolvers.delete(stepId);
  resolver(approved);
  return true;
}

function waitWhilePaused(ctrl: InternalRunController): Promise<void> {
  if (!ctrl.paused || ctrl.cancelled) return Promise.resolve();
  return new Promise<void>((resolve) => {
    ctrl.resumeWaiters.push(resolve);
  });
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

// ---------------------------------------------------------------------------
// Core Engine
// ---------------------------------------------------------------------------

export async function startPlanExecution(
  plan: TaskPlan,
  options: StartExecutionOptions = {}
): Promise<ExecutionRunSnapshot> {
  // Duplicate execution prevention
  if (activeRunIdByPlanId.has(plan.id)) {
    throw new Error(`Plan "${plan.id}" is already executing.`);
  }

  const maxRetries = Math.max(0, Math.min(options.maxRetries ?? 2, 5));
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 400);
  const stepTimeoutMs = Math.max(0, options.stepTimeoutMs ?? 30_000);
  const plannerContext = getDefaultPlannerContext(options.context);
  const memories = options.memories ?? [];
  const model = options.model ?? 'gemini-3.5-flash-lite';
  const preApproved = new Set(options.preApprovedStepIds ?? []);
  const priorCompleted = new Set(options.alreadyCompletedSignatures ?? []);

  const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const ctrl: InternalRunController = {
    runId,
    planId: plan.id,
    paused: false,
    cancelled: false,
    abortController: new AbortController(),
    resumeWaiters: [],
    approvalResolvers: new Map(),
  };

  activeRunsByRunId.set(runId, ctrl);
  activeRunIdByPlanId.set(plan.id, runId);

  const stepStates: Record<string, StepExecutionRecord> = {};
  for (const step of plan.steps) {
    const sensitive = detectSensitiveAction(step.objective);
    const toolReqApproval = isRegisteredTool(step.requiredTool)
      ? getToolDescriptor(step.requiredTool).requiresUserApproval
      : true;
    const sig = stepSignature(step.id, step.requiredTool);
    const alreadyDone = priorCompleted.has(sig);

    const canonicalActionId =
      step.canonicalActionId ||
      resolvePlannerToolToCanonicalAction(step.requiredTool, step.objective) ||
      undefined;

    stepStates[step.id] = {
      stepId: step.id,
      order: step.order,
      objective: step.objective,
      requiredTool: step.requiredTool,
      canonicalActionId,
      dependencies: [...step.dependencies],
      state: alreadyDone ? 'SUCCESS' : 'PLANNED',
      attempts: 0,
      maxAttempts: 1 + maxRetries,
      requiresApproval: Boolean(step.requiresApproval || toolReqApproval || sensitive.sensitive),
      verified: alreadyDone,
      outputSummary: alreadyDone ? 'Skipped duplicate run — already completed in prior session.' : undefined,
      signature: sig,
    };
  }

  const snapshot: ExecutionRunSnapshot = {
    runId,
    planId: plan.id,
    planObjective: plan.analysis.objective,
    status: 'running',
    executionMode: 'controlled',
    currentStepIds: [],
    stepStates,
    totalSteps: plan.steps.length,
    completedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    cancelledCount: 0,
    progressPct: 0,
    startedAt: nowIso(),
    updatedAt: nowIso(),
    completedSignatures: [...priorCompleted],
    logs: [],
  };

  const notify = () => {
    persistSnapshot(snapshot);
    options.onUpdate?.(cloneSnapshot(snapshot));
  };

  appendRunLog(
    snapshot,
    'info',
    `Started controlled execution for "${plan.analysis.objective}" (${plan.steps.length} step(s), maxRetries=${maxRetries}).`
  );
  recordTimelineEvent({
    category: 'agent',
    status: 'pending',
    title: 'Execution started',
    summary: `${plan.steps.length} step(s) queued for "${plan.analysis.objective.slice(0, 80)}"`,
    source: 'ExecutionEngine',
    metadata: { runId, planId: plan.id, totalSteps: plan.steps.length, maxRetries },
  });
  notify();

  const stepMap = new Map(plan.steps.map((s) => [s.id, s]));

  const executeSingleStep = async (stepId: string): Promise<void> => {
    const step = stepMap.get(stepId);
    const rec = snapshot.stepStates[stepId];
    if (!step || !rec || ctrl.cancelled) return;

    // Duplicate-action guard
    if (snapshot.completedSignatures.includes(rec.signature) && rec.state === 'SUCCESS') {
      return;
    }

    // Check tool registration & environment availability BEFORE execution
    if (!isRegisteredTool(step.requiredTool)) {
      rec.state = 'FAILED';
      rec.errorCode = 'UNREGISTERED_TOOL';
      rec.errorMessage = `Tool "${step.requiredTool}" is not registered in NEXUS.`;
      rec.finishedAt = nowIso();
      appendRunLog(snapshot, 'error', rec.errorMessage, stepId);
      recordTimelineEvent({
        category: 'tool',
        status: 'failure',
        title: `Step failed: ${step.requiredTool}`,
        summary: rec.errorMessage,
        source: 'ExecutionEngine',
        metadata: { runId, stepId, errorCode: rec.errorCode },
      });
      notify();
      return;
    }

    const avail = evaluateToolAvailability(step.requiredTool, plannerContext);
    if (avail.state !== 'available') {
      rec.state = 'FAILED';
      rec.errorCode = avail.state.toUpperCase().replace(/-/g, '_');
      rec.errorMessage = avail.reason;
      rec.finishedAt = nowIso();
      appendRunLog(snapshot, 'warn', `Blocked (${avail.state}): ${avail.reason}`, stepId);
      recordTimelineEvent({
        category: 'tool',
        status: 'failure',
        title: `Tool unavailable: ${step.requiredTool}`,
        summary: avail.reason,
        source: 'ExecutionEngine',
        metadata: { runId, stepId, toolState: avail.state },
      });
      notify();
      return;
    }

    // Explicit approval gate for sensitive, destructive, or irreversible steps
    if (rec.requiresApproval && !preApproved.has(stepId) && !rec.approvedAt) {
      snapshot.status = 'awaiting_approval';
      snapshot.pendingApprovalStepId = stepId;
      snapshot.pendingApprovalReason = `Requires explicit owner approval (${step.requiredTool}): ${step.objective}`;
      appendRunLog(snapshot, 'warn', snapshot.pendingApprovalReason, stepId);
      recordTimelineEvent({
        category: 'agent',
        status: 'pending',
        title: 'Awaiting owner approval',
        summary: snapshot.pendingApprovalReason,
        source: 'ExecutionEngine',
        metadata: { runId, stepId, requiredTool: step.requiredTool },
      });
      let resolveApproval!: (approved: boolean) => void;
      const approvalPromise = new Promise<boolean>((resolve) => {
        resolveApproval = resolve;
      });
      ctrl.approvalResolvers.set(stepId, resolveApproval);
      notify();

      const approved = await approvalPromise;

      snapshot.pendingApprovalStepId = undefined;
      snapshot.pendingApprovalReason = undefined;
      if (ctrl.cancelled) {
        rec.state = 'CANCELLED';
        rec.finishedAt = nowIso();
        appendRunLog(snapshot, 'warn', 'Step cancelled while awaiting approval.', stepId);
        notify();
        return;
      }
      if (!approved) {
        rec.state = 'SKIPPED';
        rec.skippedReason = 'Rejected by owner during approval gate.';
        rec.finishedAt = nowIso();
        appendRunLog(snapshot, 'warn', rec.skippedReason, stepId);
        recordAuditLog({
          actionType: step.requiredTool,
          title: step.objective,
          target: stepId,
          status: 'rejected',
          executedBy: 'agent',
        });
        snapshot.status = ctrl.paused ? 'paused' : 'running';
        notify();
        return;
      }

      rec.approvedAt = nowIso();
      recordAuditLog({
        actionType: step.requiredTool,
        title: step.objective,
        target: stepId,
        status: 'confirmed',
        executedBy: 'user',
      });
      snapshot.status = ctrl.paused ? 'paused' : 'running';
      notify();
    }

    const executor = resolveToolExecutor(step.requiredTool, options.toolHandlers);
    if (!executor) {
      rec.state = 'FAILED';
      rec.errorCode = 'NO_EXECUTOR';
      rec.errorMessage = `No executor registered for tool "${step.requiredTool}".`;
      rec.finishedAt = nowIso();
      appendRunLog(snapshot, 'error', rec.errorMessage, stepId);
      notify();
      return;
    }

    rec.state = 'RUNNING';
    rec.startedAt = rec.startedAt ?? nowIso();
    const runStartMs = Date.now();
    appendRunLog(snapshot, 'info', `Running [${step.requiredTool}] ${step.objective}`, stepId);
    notify();

    const canonicalActionId =
      rec.canonicalActionId ||
      resolvePlannerToolToCanonicalAction(step.requiredTool, step.objective) ||
      undefined;
    rec.canonicalActionId = canonicalActionId;

    const isNativeStep =
      isRegisteredTool(step.requiredTool) &&
      (getToolDescriptor(step.requiredTool).requiresNativeAndroid ||
        step.requiredTool.startsWith('device.') ||
        step.requiredTool.startsWith('app.') ||
        step.requiredTool === 'screen.agent');

    const recoveryResult = await executeWithControlledRecovery<import('./executionTypes').ToolExecutionResult>({
      safety: {
        actionId: canonicalActionId || step.requiredTool,
        retryable: isRegisteredTool(step.requiredTool) ? getToolDescriptor(step.requiredTool).reversible : true,
        destructive: isRegisteredTool(step.requiredTool) ? !getToolDescriptor(step.requiredTool).reversible : false,
        requiresApproval: rec.requiresApproval,
        cancellable: true,
      },
      requestId: `${runId}-${stepId}`,
      maxRetries,
      baseDelayMs: retryDelayMs,
      backoffMode: 'linear',
      signal: ctrl.abortController.signal,
      execute: async (attempt) => {
        if (ctrl.cancelled) {
          return {
            ok: false,
            verificationStatus: 'failed',
            legacyErrorCode: 'CANCELLED',
            errorMessage: 'Step cancelled.',
          };
        }
        rec.attempts = attempt;
        if (attempt > 1) {
          appendRunLog(
            snapshot,
            'warn',
            `Attempt ${attempt}/${rec.maxAttempts} [${step.requiredTool}] — executing retry...`,
            stepId
          );
          recordTimelineEvent({
            category: 'tool',
            status: 'pending',
            title: `Retrying step (${attempt}/${rec.maxAttempts})`,
            summary: `Retrying [${step.requiredTool}]`,
            source: 'ExecutionEngine',
            metadata: { runId, stepId, requiredTool: step.requiredTool, attempt },
          });
          notify();
        }

        let releaseNativeLock: (() => void) | null = null;
        if (isNativeStep) {
          releaseNativeLock = await acquireNativeExecutionLock(canonicalActionId || step.requiredTool);
        }

        try {
          if (ctrl.cancelled) {
            return {
              ok: false,
              verificationStatus: 'failed',
              legacyErrorCode: 'CANCELLED',
              errorMessage: 'Step cancelled.',
            };
          }
          const result = await runWithTimeout(
            executor,
            {
              planId: plan.id,
              runId,
              step,
              priorResults: { ...snapshot.stepStates },
              plannerContext,
              memories,
              model,
              signal: ctrl.abortController.signal,
            },
            stepTimeoutMs
          );

          const check = validateToolExecutionResult(result);
          const isVerified = check.valid && result.ok && result.verified;
          const vStatus =
            result.verificationStatus ??
            (isVerified ? 'verified' : result.ok ? 'executed' : 'failed');

          return {
            ok: isVerified,
            verificationStatus: vStatus,
            value: result,
            legacyErrorCode: result.errorCode,
            errorMessage: result.errorMessage || check.reason,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unexpected tool error.';
          return {
            ok: false,
            verificationStatus: 'failed',
            legacyErrorCode: 'TOOL_EXCEPTION',
            errorMessage: msg,
          };
        } finally {
          releaseNativeLock?.();
        }
      },
    });

    rec.retryInfo = recoveryResult.retryInfo;
    rec.attempts = Math.max(rec.attempts, recoveryResult.retryInfo.attempts || 1);
    rec.durationMs = Date.now() - runStartMs;
    rec.finishedAt = nowIso();

    if (ctrl.cancelled || recoveryResult.error?.errorCode === 'CANCELLED') {
      rec.state = 'CANCELLED';
      rec.verified = false;
      appendRunLog(snapshot, 'warn', 'Step cancelled.', stepId);
      try {
        recordExecutionFeedback({
          requestId: `${runId}-${stepId}`,
          canonicalActionId: canonicalActionId || step.requiredTool,
          rawCommand: step.requiredTool,
          sourceKind: 'agent',
          workflowId: plan.id,
          stepId,
          verificationStatus: recoveryResult.verificationStatus,
          cancelled: true,
          errorCode: recoveryResult.error?.errorCode ?? 'CANCELLED',
          errorCategory: recoveryResult.error?.category,
          recoveryAttempts: rec.attempts,
          durationMs: rec.durationMs,
        });
      } catch {
        // Never disrupt agent execution on feedback persistence failure
      }
      notify();
      return;
    }

    if (recoveryResult.ok && recoveryResult.verificationStatus === 'verified') {
      rec.state = 'SUCCESS';
      rec.verified = true;
      rec.verificationStatus = 'verified';
      rec.outputSummary = recoveryResult.value?.outputSummary || 'Step completed and verified.';
      rec.verificationEvidence = (recoveryResult.value?.verificationEvidence as Record<string, unknown>) ?? null;
      rec.errorCode = undefined;
      rec.errorMessage = undefined;
      if (!snapshot.completedSignatures.includes(rec.signature)) {
        snapshot.completedSignatures.push(rec.signature);
      }
      appendRunLog(snapshot, 'success', `Succeeded: ${rec.outputSummary}`, stepId);
      recordTimelineEvent({
        category: 'tool',
        status: 'success',
        title: `Step succeeded: ${step.requiredTool}`,
        summary: rec.outputSummary,
        source: 'ExecutionEngine',
        durationMs: rec.durationMs,
        metadata: { runId, stepId, attempts: rec.attempts, verified: true },
      });
      try {
        const strategies = recoveryResult.retryInfo.history
          .map((h) => h.strategy)
          .filter((s) => s && s !== 'none');
        const recoveredErrorCode =
          recoveryResult.retryInfo.history.find((h) => h.errorCode)?.errorCode ?? undefined;
        recordExecutionFeedback({
          requestId: `${runId}-${stepId}`,
          canonicalActionId: canonicalActionId || step.requiredTool,
          rawCommand: step.requiredTool,
          sourceKind: 'agent',
          workflowId: plan.id,
          stepId,
          verificationStatus: 'verified',
          errorCode: recoveredErrorCode,
          recoveryAttempts: rec.attempts,
          recoveryStrategies: strategies,
          durationMs: rec.durationMs,
        });
      } catch {
        // Never disrupt agent execution on feedback persistence failure
      }
      notify();
      return;
    }

    // Final failure for this step
    rec.state = 'FAILED';
    rec.verified = false;
    rec.verificationStatus = recoveryResult.verificationStatus;
    rec.outputSummary = recoveryResult.value?.outputSummary || recoveryResult.error?.message || 'Step failed.';
    rec.verificationEvidence = (recoveryResult.value?.verificationEvidence as Record<string, unknown>) ?? null;
    rec.errorCode =
      (recoveryResult.value?.ok && !recoveryResult.value?.verified
        ? 'UNVERIFIED_OUTPUT'
        : recoveryResult.value?.errorCode || recoveryResult.error?.errorCode || 'STEP_FAILED');
    rec.errorMessage = recoveryResult.error?.message || recoveryResult.value?.errorMessage || 'Step failed.';
    rec.structuredError = recoveryResult.error ?? undefined;
    appendRunLog(snapshot, 'error', `Failed (${rec.errorCode}): ${rec.errorMessage}`, stepId);
    recordTimelineEvent({
      category: 'tool',
      status: 'failure',
      title: `Step failed: ${step.requiredTool}`,
      summary: rec.errorMessage,
      source: 'ExecutionEngine',
      durationMs: rec.durationMs,
      errorMessage: rec.errorMessage,
      metadata: { runId, stepId, attempts: rec.attempts, errorCode: rec.errorCode },
    });
    try {
      const strategies = recoveryResult.retryInfo.history
        .map((h) => h.strategy)
        .filter((s) => s && s !== 'none');
      recordExecutionFeedback({
        requestId: `${runId}-${stepId}`,
        canonicalActionId: canonicalActionId || step.requiredTool,
        rawCommand: step.requiredTool,
        sourceKind: 'agent',
        workflowId: plan.id,
        stepId,
        verificationStatus: recoveryResult.verificationStatus,
        errorCode: (recoveryResult.error?.errorCode ?? undefined) as NmaiErrorCode | undefined,
        errorCategory: recoveryResult.error?.category,
        recoveryAttempts: rec.attempts,
        recoveryStrategies: strategies,
        durationMs: rec.durationMs,
      });
    } catch {
      // Never disrupt agent execution on feedback persistence failure
    }
    notify();
    return;
  };

  try {
    // Dependency-driven scheduler loop (supports parallel execution of READY steps)
    while (true) {
      if (ctrl.paused && !ctrl.cancelled) {
        snapshot.status = 'paused';
        appendRunLog(snapshot, 'info', 'Execution paused by owner.');
        notify();
        await waitWhilePaused(ctrl);
        if (!ctrl.cancelled) {
          snapshot.status = 'running';
          appendRunLog(snapshot, 'info', 'Execution resumed by owner.');
          notify();
        }
      }

      if (ctrl.cancelled) {
        for (const rec of Object.values(snapshot.stepStates)) {
          if (rec.state === 'PLANNED' || rec.state === 'READY') {
            rec.state = 'CANCELLED';
            rec.finishedAt = nowIso();
          }
        }
        snapshot.status = 'cancelled';
        snapshot.finishedAt = nowIso();
        snapshot.errorSummary = 'Cancelled by owner.';
        appendRunLog(snapshot, 'warn', 'Execution cancelled by owner.');
        break;
      }

      // 1. Re-evaluate dependencies: skip dependents of failed/skipped/cancelled steps
      let skippedAny = false;
      for (const rec of Object.values(snapshot.stepStates)) {
        if (rec.state !== 'PLANNED' && rec.state !== 'READY') continue;
        const badDep = rec.dependencies
          .map((id) => snapshot.stepStates[id])
          .find((d) => d && (d.state === 'FAILED' || d.state === 'SKIPPED' || d.state === 'CANCELLED'));
        if (badDep) {
          rec.state = 'SKIPPED';
          rec.skippedReason = `Skipped because prerequisite "${badDep.stepId}" ended as ${badDep.state}.`;
          rec.finishedAt = nowIso();
          appendRunLog(snapshot, 'warn', rec.skippedReason, rec.stepId);
          skippedAny = true;
        }
      }
      if (skippedAny) notify();

      // 2. Collect all PLANNED steps whose dependencies are all SUCCESS (or missing)
      const readyIds: string[] = [];
      for (const rec of Object.values(snapshot.stepStates)) {
        if (rec.state !== 'PLANNED' && rec.state !== 'READY') continue;
        const allDepsOk = rec.dependencies.every((depId) => {
          const dep = snapshot.stepStates[depId];
          return !dep || dep.state === 'SUCCESS';
        });
        if (allDepsOk) {
          rec.state = 'READY';
          readyIds.push(rec.stepId);
        }
      }

      if (readyIds.length === 0) {
        // Check if any step is blocked by circular/unresolvable dependencies
        const stranded = Object.values(snapshot.stepStates).filter(
          (r) => r.state === 'PLANNED' || r.state === 'READY'
        );
        for (const rec of stranded) {
          rec.state = 'SKIPPED';
          rec.skippedReason = 'Skipped due to unresolved or circular dependency.';
          rec.finishedAt = nowIso();
          appendRunLog(snapshot, 'error', rec.skippedReason, rec.stepId);
        }
        break;
      }

      notify();
      // 3. Execute all independent READY steps in parallel
      await Promise.all(readyIds.map((id) => executeSingleStep(id)));
    }

    if (snapshot.status !== 'cancelled') {
      recomputeCounters(snapshot);
      snapshot.finishedAt = nowIso();
      if (snapshot.failedCount === 0 && snapshot.skippedCount === 0 && snapshot.completedCount === snapshot.totalSteps) {
        snapshot.status = 'completed';
      } else if (snapshot.completedCount > 0 && (snapshot.failedCount > 0 || snapshot.skippedCount > 0)) {
        snapshot.status = 'completed_with_errors';
        snapshot.errorSummary = `${snapshot.failedCount} failed, ${snapshot.skippedCount} skipped.`;
      } else {
        snapshot.status = 'failed';
        snapshot.errorSummary = `${snapshot.failedCount} failed, ${snapshot.skippedCount} skipped.`;
      }
      appendRunLog(
        snapshot,
        snapshot.status === 'completed' ? 'success' : 'warn',
        `Execution finished with status "${snapshot.status}" (${snapshot.completedCount}/${snapshot.totalSteps} verified success).`
      );
    }

    recordTimelineEvent({
      category: 'agent',
      status:
        snapshot.status === 'completed'
          ? 'success'
          : snapshot.status === 'cancelled'
            ? 'cancelled'
            : 'failure',
      title: `Execution ${snapshot.status}`,
      summary: `${snapshot.completedCount}/${snapshot.totalSteps} succeeded · ${snapshot.failedCount} failed · ${snapshot.skippedCount} skipped`,
      source: 'ExecutionEngine',
      durationMs: Math.max(0, Date.now() - new Date(snapshot.startedAt).getTime()),
      errorMessage: snapshot.errorSummary,
      metadata: {
        runId,
        planId: plan.id,
        status: snapshot.status,
        completedCount: snapshot.completedCount,
        failedCount: snapshot.failedCount,
        skippedCount: snapshot.skippedCount,
      },
    });

    notify();
    return cloneSnapshot(snapshot);
  } finally {
    activeRunsByRunId.delete(runId);
    if (activeRunIdByPlanId.get(plan.id) === runId) {
      activeRunIdByPlanId.delete(plan.id);
    }
  }
}
