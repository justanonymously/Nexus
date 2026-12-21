/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 4
 * Workflow Execution & Verification Engine
 *
 * Executes versioned, declarative WorkflowTemplates from workflowLibrary.ts through:
 *   - Precondition evaluation via checkWorkflowPreconditions()
 *   - Unified Action Registry resolution & argument schema validation
 *   - Centralized bounded recovery via executeWithControlledRecovery()
 *   - Stage 2 verification engine readback & postcondition validation
 *   - Checkpoint persistence, pause, resume, and cancellation support
 *   - Strict truthfulness: never marks a workflow completed if required steps are unverified
 */

import type { NativeCommandName } from '../native/nativeCommandLayer.ts';
import { dispatchNativeCommand } from '../native/nativeCommandLayer.ts';
import type {
  AppCapabilityEntry,
  DeviceCapabilityProfile,
  WorkflowPreconditionReport,
  WorkflowStepTemplate,
  WorkflowTemplate,
} from './nmaiTypes.ts';
import { checkWorkflowPreconditions, getWorkflowTemplate } from './workflowLibrary.ts';
import { buildDeviceCapabilityProfile } from './deviceCapabilityProfile.ts';
import {
  getUnifiedAction,
  resolveUnifiedAction,
  validateActionArguments,
} from './unifiedActionRegistry.ts';
import {
  classifyNativeError,
  executeWithControlledRecovery,
  HARD_MAX_RETRIES,
  type NmaiStructuredError,
  type RetryInfo,
} from './errorRecovery.ts';
import type {
  VerificationEvidence,
  VerificationOutcomeState,
} from './verificationEngine.ts';
import { recordExecutionFeedback } from './adaptiveReliabilityEngine.ts';

export type WorkflowExecutionState =
  | 'idle'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'unconfirmed'
  | 'cancelled'
  | 'blocked';

export interface WorkflowStepResult {
  stepId: string;
  order: number;
  label: string;
  nativeCommand: NativeCommandName;
  canonicalActionId: string | null;
  requestId: string;
  params: Record<string, unknown>;
  ok: boolean;
  verified: boolean;
  verificationStatus: VerificationOutcomeState;
  verificationEvidence: VerificationEvidence | null;
  outputSummary: string;
  structuredError: NmaiStructuredError | null;
  retryInfo: RetryInfo;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

export interface WorkflowCheckpoint {
  stepOrder: number;
  stepId: string;
  timestamp: string;
  snapshotState: WorkflowExecutionState;
}

export interface WorkflowExecutionSnapshot {
  runId: string;
  workflowId: string;
  workflowVersion: string;
  workflowName: string;
  state: WorkflowExecutionState;
  currentStepOrder: number;
  totalSteps: number;
  completedCount: number;
  failedCount: number;
  unconfirmedCount: number;
  preconditionReport: WorkflowPreconditionReport | null;
  stepResults: WorkflowStepResult[];
  checkpoints: WorkflowCheckpoint[];
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  summary: string;
  error?: NmaiStructuredError | null;
}

export interface WorkflowExecutionOptions {
  profile?: DeviceCapabilityProfile;
  appEntry?: AppCapabilityEntry;
  params?: Record<string, unknown>;
  preApproved?: boolean;
  maxRetries?: number;
  stepDelayMs?: number;
  signal?: AbortSignal;
  onStepProgress?: (step: WorkflowStepResult, snapshot: WorkflowExecutionSnapshot) => void;
  /** Start from specific step order (1-indexed) after crash/checkpoint recovery */
  resumeFromStepOrder?: number;
}

interface ActiveWorkflowController {
  runId: string;
  paused: boolean;
  cancelled: boolean;
  abortController: AbortController;
  resumeWaiters: Array<() => void>;
  approvalResolver?: (approved: boolean) => void;
}

const activeControllers = new Map<string, ActiveWorkflowController>();
const WORKFLOW_RUNS_STORAGE_KEY = 'nexus_workflow_runs_v1';
const MAX_SAVED_WORKFLOW_RUNS = 20;

function nowIso(): string {
  return new Date().toISOString();
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadWorkflowRuns(): WorkflowExecutionSnapshot[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(WORKFLOW_RUNS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as WorkflowExecutionSnapshot[]).slice(0, MAX_SAVED_WORKFLOW_RUNS) : [];
  } catch {
    return [];
  }
}

export function saveWorkflowRuns(runs: WorkflowExecutionSnapshot[]): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(WORKFLOW_RUNS_STORAGE_KEY, JSON.stringify(runs.slice(0, MAX_SAVED_WORKFLOW_RUNS)));
  } catch {
    // Ignore quota errors
  }
}

function persistWorkflowSnapshot(snapshot: WorkflowExecutionSnapshot): void {
  const existing = loadWorkflowRuns().filter((r) => r.runId !== snapshot.runId);
  saveWorkflowRuns([snapshot, ...existing]);
}

export function pauseWorkflow(runId: string): boolean {
  const ctrl = activeControllers.get(runId);
  if (!ctrl || ctrl.paused || ctrl.cancelled) return false;
  ctrl.paused = true;
  return true;
}

export function resumeWorkflow(runId: string): boolean {
  const ctrl = activeControllers.get(runId);
  if (!ctrl || !ctrl.paused || ctrl.cancelled) return false;
  ctrl.paused = false;
  const waiters = [...ctrl.resumeWaiters];
  ctrl.resumeWaiters = [];
  waiters.forEach((w) => w());
  return true;
}

export function cancelWorkflow(runId: string): boolean {
  const ctrl = activeControllers.get(runId);
  if (!ctrl || ctrl.cancelled) return false;
  ctrl.cancelled = true;
  ctrl.abortController.abort();
  const waiters = [...ctrl.resumeWaiters];
  ctrl.resumeWaiters = [];
  waiters.forEach((w) => w());
  if (ctrl.approvalResolver) {
    const resolve = ctrl.approvalResolver;
    ctrl.approvalResolver = undefined;
    resolve(false);
  }
  return true;
}

export function approveWorkflowStep(runId: string, approved: boolean): boolean {
  const ctrl = activeControllers.get(runId);
  if (!ctrl || !ctrl.approvalResolver) return false;
  ctrl.approvalResolver(approved);
  ctrl.approvalResolver = undefined;
  return true;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitWhilePaused(ctrl: ActiveWorkflowController): Promise<void> {
  while (ctrl.paused && !ctrl.cancelled) {
    await new Promise<void>((resolve) => {
      ctrl.resumeWaiters.push(resolve);
    });
  }
}

/**
 * Executes a declarative WorkflowTemplate through the NMAI Stage 4 centralized pipeline:
 * Preconditions -> Registry Validation -> Approval -> Centralized Recovery -> Truthful Verification.
 */
export async function executeWorkflowTemplate(
  templateOrId: WorkflowTemplate | string,
  options: WorkflowExecutionOptions = {}
): Promise<WorkflowExecutionSnapshot> {
  const template =
    typeof templateOrId === 'string' ? getWorkflowTemplate(templateOrId) : templateOrId;

  if (!template) {
    const missingSnapshot: WorkflowExecutionSnapshot = {
      runId: `wf-missing-${Date.now()}`,
      workflowId: typeof templateOrId === 'string' ? templateOrId : 'unknown',
      workflowVersion: '1.0.0',
      workflowName: 'Unknown Workflow',
      state: 'failed',
      currentStepOrder: 0,
      totalSteps: 0,
      completedCount: 0,
      failedCount: 1,
      unconfirmedCount: 0,
      preconditionReport: null,
      stepResults: [],
      checkpoints: [],
      startedAt: nowIso(),
      updatedAt: nowIso(),
      finishedAt: nowIso(),
      summary: `Workflow template "${String(templateOrId)}" not found in WorkflowLibrary.`,
      error: classifyNativeError({
        legacyErrorCode: 'ACTION_NOT_FOUND',
        message: `Workflow template "${String(templateOrId)}" not found.`,
      }),
    };
    persistWorkflowSnapshot(missingSnapshot);
    return missingSnapshot;
  }

  const runId = `wfrun-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const ctrl: ActiveWorkflowController = {
    runId,
    paused: false,
    cancelled: false,
    abortController: new AbortController(),
    resumeWaiters: [],
  };

  const onExternalAbort = () => {
    ctrl.cancelled = true;
    ctrl.abortController.abort();
    const waiters = [...ctrl.resumeWaiters];
    ctrl.resumeWaiters = [];
    waiters.forEach((w) => w());
    ctrl.approvalResolver?.(false);
    ctrl.approvalResolver = undefined;
  };

  if (options.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  activeControllers.set(runId, ctrl);

  // 1. Evaluate Preconditions
  let preReport: WorkflowPreconditionReport | null = null;
  if (options.profile || options.appEntry) {
    preReport = checkWorkflowPreconditions(
      template,
      options.profile ?? buildDeviceCapabilityProfile({ platform: 'android-apk' }),
      options.appEntry
    );

    if (!preReport.satisfied) {
      const unmetReasons = preReport.unmetPreconditions.map((u) => u.precondition.description).join('; ');
      const blockedSnapshot: WorkflowExecutionSnapshot = {
        runId,
        workflowId: template.id,
        workflowVersion: template.version,
        workflowName: template.name,
        state: 'blocked',
        currentStepOrder: 0,
        totalSteps: template.steps.length,
        completedCount: 0,
        failedCount: 0,
        unconfirmedCount: 0,
        preconditionReport: preReport,
        stepResults: [],
        checkpoints: [],
        startedAt: nowIso(),
        updatedAt: nowIso(),
        finishedAt: nowIso(),
        summary: `Workflow preconditions unmet: ${unmetReasons}`,
        error: classifyNativeError({
          legacyErrorCode: 'CAPABILITY_UNAVAILABLE',
          message: `Preconditions unmet: ${unmetReasons}`,
          actionId: template.id,
        }),
      };
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
      activeControllers.delete(runId);
      persistWorkflowSnapshot(blockedSnapshot);
      return blockedSnapshot;
    }
  }

  const snapshot: WorkflowExecutionSnapshot = {
    runId,
    workflowId: template.id,
    workflowVersion: template.version,
    workflowName: template.name,
    state: 'running',
    currentStepOrder: 0,
    totalSteps: template.steps.length,
    completedCount: 0,
    failedCount: 0,
    unconfirmedCount: 0,
    preconditionReport: preReport,
    stepResults: [],
    checkpoints: [],
    startedAt: nowIso(),
    updatedAt: nowIso(),
    summary: `Executing workflow "${template.name}" (${template.steps.length} steps)...`,
  };

  persistWorkflowSnapshot(snapshot);

  const startOrder = Math.max(1, options.resumeFromStepOrder ?? 1);

  try {
    for (const step of template.steps) {
      if (step.order < startOrder) {
        continue;
      }

      if (ctrl.cancelled) {
        snapshot.state = 'cancelled';
        snapshot.summary = 'Workflow cancelled by user or caller.';
        break;
      }

      await waitWhilePaused(ctrl);

      if (ctrl.cancelled) {
        snapshot.state = 'cancelled';
        break;
      }

      snapshot.currentStepOrder = step.order;
      snapshot.updatedAt = nowIso();

      // Resolve action definition before approval gate so registry-mandated approvals cannot be bypassed
      const stepStartMs = Date.now();
      const stepStartedAt = nowIso();
      const reqId = `${runId}-s${step.order}`;
      const unifiedDef = resolveUnifiedAction(step.nativeCommand);
      const canonicalActionId = unifiedDef?.canonicalActionId ?? null;

      // Check approval requirements (fail closed on concurrent resolver conflict)
      const actionRequiresApproval = Boolean(
        step.requiresUserApproval || template.requiresUserApproval || unifiedDef?.requiresApproval
      );
      const requiresApproval = actionRequiresApproval && options.preApproved !== true;
      let approvalGranted = !requiresApproval;

      if (requiresApproval) {
        snapshot.state = 'awaiting_approval';
        persistWorkflowSnapshot(snapshot);

        let approvalPromise: Promise<boolean>;
        if (ctrl.approvalResolver) {
          // Fail closed rather than auto-approving when an approval slot is already occupied
          approvalPromise = Promise.resolve(false);
        } else {
          approvalPromise = new Promise<boolean>((resolve) => {
            ctrl.approvalResolver = resolve;
          });
        }

        const approved = await approvalPromise;
        ctrl.approvalResolver = undefined;
        approvalGranted = approved;
        if (ctrl.cancelled || !approved) {
          snapshot.state = ctrl.cancelled ? 'cancelled' : 'blocked';
          snapshot.summary = `Step ${step.order} (${step.label}) was rejected or cancelled.`;
          break;
        }

        snapshot.state = 'running';
        persistWorkflowSnapshot(snapshot);
      }

      // Extract and validate params
      const stepParams: Record<string, unknown> = {
        ...(options.params ?? {}),
      };

      if (unifiedDef) {
        const val = validateActionArguments(unifiedDef, stepParams);
        if (!val.valid) {
          const structErr = classifyNativeError({
            legacyErrorCode: 'INVALID_ARGUMENT',
            message: val.errorMessage ?? 'Invalid step arguments',
            requestId: reqId,
            actionId: canonicalActionId ?? step.nativeCommand,
          });
          const stepResult: WorkflowStepResult = {
            stepId: step.id,
            order: step.order,
            label: step.label,
            nativeCommand: step.nativeCommand,
            canonicalActionId,
            requestId: reqId,
            params: stepParams,
            ok: false,
            verified: false,
            verificationStatus: 'failed',
            verificationEvidence: null,
            outputSummary: val.errorMessage ?? 'Validation failed.',
            structuredError: structErr,
            retryInfo: { attempts: 0, maxRetries: 0, retried: false, history: [] },
            startedAt: stepStartedAt,
            finishedAt: nowIso(),
            durationMs: Date.now() - stepStartMs,
          };
          snapshot.stepResults.push(stepResult);
          snapshot.failedCount++;
          snapshot.state = 'failed';
          snapshot.error = structErr;
          snapshot.summary = `Step ${step.order} argument validation failed: ${val.errorMessage}`;
          try {
            recordExecutionFeedback({
              requestId: reqId,
              canonicalActionId: canonicalActionId ?? step.nativeCommand,
              rawCommand: step.nativeCommand,
              sourceKind: 'workflow',
              workflowId: template.id,
              stepId: step.id,
              appPackage: options.appEntry?.packageName,
              appCapabilityTag: unifiedDef?.category,
              verificationStatus: 'failed',
              errorCode: structErr.errorCode,
              errorCategory: structErr.category,
              recoveryAttempts: 1,
              durationMs: stepResult.durationMs,
            });
          } catch {
            // Never disrupt workflow execution on feedback persistence failure
          }
          break;
        }
      }

      // Bounded Recovery Execution
      const recoveryResult = await executeWithControlledRecovery({
        safety: {
          actionId: canonicalActionId ?? step.nativeCommand,
          retryable: unifiedDef?.retryable ?? false,
          destructive: unifiedDef?.destructive ?? false,
          requiresApproval: unifiedDef?.requiresApproval ?? false,
          cancellable: unifiedDef?.cancellable ?? true,
        },
        requestId: reqId,
        maxRetries: (() => {
          const raw = options.maxRetries ?? (unifiedDef?.retryable ? 2 : 0);
          return Number.isFinite(raw) ? Math.max(0, Math.min(Math.floor(raw), HARD_MAX_RETRIES)) : 0;
        })(),
        baseDelayMs: 250,
        signal: ctrl.abortController.signal,
        execute: async () => {
          const res = await dispatchNativeCommand({
            command: step.nativeCommand,
            params: stepParams,
            approved: options.preApproved === true || approvalGranted,
            requestId: reqId,
            signal: ctrl.abortController.signal,
          });

          return {
            ok: res.ok,
            verificationStatus: res.verificationStatus ?? (res.ok && res.verified ? 'verified' : 'failed'),
            value: res,
            legacyErrorCode: res.errorCode,
            errorMessage: res.errorMessage ?? res.verificationReason,
          };
        },
      });

      const finishedAt = nowIso();
      const durationMs = Date.now() - stepStartMs;
      const resp = recoveryResult.value;

      const isVerified = recoveryResult.ok && recoveryResult.verificationStatus === 'verified';
      const stepResult: WorkflowStepResult = {
        stepId: step.id,
        order: step.order,
        label: step.label,
        nativeCommand: step.nativeCommand,
        canonicalActionId,
        requestId: reqId,
        params: stepParams,
        ok: recoveryResult.ok,
        verified: isVerified,
        verificationStatus: recoveryResult.verificationStatus,
        verificationEvidence: resp?.verificationEvidence ?? null,
        outputSummary: resp?.verificationReason ?? resp?.errorMessage ?? (isVerified ? 'Verified' : 'Executed'),
        structuredError: recoveryResult.error,
        retryInfo: recoveryResult.retryInfo,
        startedAt: stepStartedAt,
        finishedAt,
        durationMs,
      };

      snapshot.stepResults.push(stepResult);

      if (isVerified) {
        snapshot.completedCount++;
      } else if (recoveryResult.verificationStatus === 'unconfirmed' || recoveryResult.verificationStatus === 'dispatched' || recoveryResult.verificationStatus === 'executed') {
        snapshot.unconfirmedCount++;
      } else {
        snapshot.failedCount++;
      }

      // Save bounded checkpoint after step
      snapshot.checkpoints.push({
        stepOrder: step.order,
        stepId: step.id,
        timestamp: finishedAt,
        snapshotState: isVerified ? 'running' : 'failed',
      });
      if (snapshot.checkpoints.length > 100) {
        snapshot.checkpoints.splice(0, snapshot.checkpoints.length - 100);
      }

      options.onStepProgress?.(stepResult, snapshot);
      persistWorkflowSnapshot(snapshot);

      try {
        const strategies = recoveryResult.retryInfo.history
          .map((h) => h.strategy)
          .filter((s) => s && s !== 'none');
        const recoveredErrorCode =
          recoveryResult.error?.errorCode ??
          recoveryResult.retryInfo.history.find((h) => h.errorCode)?.errorCode ??
          undefined;
        recordExecutionFeedback({
          requestId: reqId,
          canonicalActionId: canonicalActionId ?? step.nativeCommand,
          rawCommand: step.nativeCommand,
          sourceKind: 'workflow',
          workflowId: template.id,
          stepId: step.id,
          appPackage: options.appEntry?.packageName,
          appCapabilityTag: unifiedDef?.category,
          verificationStatus: recoveryResult.verificationStatus,
          cancelled: ctrl.cancelled || recoveryResult.error?.errorCode === 'CANCELLED',
          errorCode: recoveredErrorCode,
          errorCategory: recoveryResult.error?.category,
          recoveryAttempts: recoveryResult.retryInfo.attempts,
          recoveryStrategies: strategies,
          evidence: resp?.verificationEvidence ?? null,
          durationMs,
        });
      } catch {
        // Never disrupt workflow execution on feedback persistence failure
      }

      // Check if failure condition mandates halting
      if (!isVerified) {
        const failureDef = template.failureConditions.find((f) => f.code === recoveryResult.error?.errorCode);
        if (failureDef?.stopWithoutRetry || !recoveryResult.error?.retryable) {
          snapshot.state = recoveryResult.verificationStatus === 'unconfirmed' ? 'unconfirmed' : 'failed';
          snapshot.summary = `Workflow halted at step ${step.order} (${step.label}): ${stepResult.outputSummary}`;
          snapshot.error = recoveryResult.error;
          break;
        }
      }

      if (options.stepDelayMs && options.stepDelayMs > 0) {
        await sleepAbortable(options.stepDelayMs, ctrl.abortController.signal);
      }
    }

    // Determine final workflow state
    snapshot.finishedAt = nowIso();
    snapshot.updatedAt = nowIso();

    if (snapshot.state === 'running') {
      const allVerified = snapshot.stepResults.every((r) => r.verified && r.verificationStatus === 'verified');
      const hasUnconfirmed = snapshot.stepResults.some((r) => r.verificationStatus === 'unconfirmed' || r.verificationStatus === 'dispatched' || r.verificationStatus === 'executed');
      const hasFailed = snapshot.stepResults.some((r) => r.verificationStatus === 'failed' || !r.ok);

      if (allVerified && snapshot.stepResults.length === template.steps.length) {
        snapshot.state = 'completed';
        snapshot.summary = `Workflow "${template.name}" completed and verified (${snapshot.completedCount}/${template.steps.length} steps).`;
      } else if (hasFailed) {
        snapshot.state = 'failed';
        snapshot.summary = `Workflow "${template.name}" failed (${snapshot.failedCount} step(s) failed).`;
      } else if (hasUnconfirmed) {
        snapshot.state = 'unconfirmed';
        snapshot.summary = `Workflow "${template.name}" dispatched but postconditions could not be confirmed without Accessibility Service.`;
      } else {
        snapshot.state = 'failed';
        snapshot.summary = `Workflow "${template.name}" incomplete (${snapshot.stepResults.length}/${template.steps.length} executed).`;
      }
    }
  } finally {
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
    activeControllers.delete(runId);
    persistWorkflowSnapshot(snapshot);
  }

  return snapshot;
}
