/**
 * NEXUS Phase 4.7 — Persistent Autonomous Multi-Agent Task Manager & Coordinator
 *
 * Coordinates all 7 specialized agent roles through typed messages & shared
 * SharedTaskBlackboard state:
 *   1. Orchestrator  — priority queue, concurrency pool, task dependencies, background lifecycle
 *   2. Planner       — reuses Phase 4.1 TaskPlanner & Skill Memory (zero redundant AI calls)
 *   3. Researcher    — reuses Phase 4.5 Memory Engine & Knowledge Graph
 *   4. Executor      — reuses WorkflowEngine & Phase 4.2 tool executors
 *   5. Verifier      — strictly verifies real execution evidence before completion
 *   6. Recovery      — bounded recovery + restart checkpoint resumption
 *   7. Optimizer     — advisory workflow efficiency improvements
 *
 * Strictly enforces safety & control invariants:
 *   - Never marks tasks completed without real verification.
 *   - Never bypasses approval gates, tool availability, or Trust policies.
 *   - Never logs raw prompts, memories, or credentials to Timeline.
 */

import type { MemoryEntry } from '../../core/types';
import { createDefaultReasoningRoles } from '../intelligence/reasoningRoles';
import { setWorkingMemoryItem } from '../memory/memoryEngine';
import { loadExecutionRuns } from '../planner/agentExecutionService';
import {
  buildDeterministicPlan,
  getDefaultPlannerContext,
} from '../planner/taskPlannerService';
import type { TaskPlan, TaskPriority } from '../planner/taskPlannerTypes';
import { recordAuditLog } from '../safety/safetyGuardrails';
import { recordTimelineEvent } from '../timeline/timelineStore';
import { createOptimizerRole } from './adaptiveOptimizer';
import type {
  AgentMessageEnvelope,
  AutonomousRoleId,
  AutonomousTaskStatus,
  EnqueueAutonomousTaskOptions,
  OptimizationInsight,
  PersistentAutonomousTask,
  ReusableSkillRecord,
  SharedTaskBlackboard,
  WorkflowDefinition,
  WorkflowNode,
  WorkflowNodeExecutionRecord,
} from './autonomousTypes';
import { recordExecutionFeedback } from '../nmai/adaptiveReliabilityEngine';
import {
  DEFAULT_STAGE8_LIMITS,
  findDuplicateByIdempotencyKey,
  isUncertainNodeOutcome,
  parseAndValidatePersistedTasks,
  quarantineCorruptedPayload,
  recordTaskAuditEvent,
  resolveBoundedTaskTimeoutMs,
  validateTaskDependencies,
  type TaskRecoveryReport,
} from '../nmai/persistentTaskRecovery';
import {
  getBackgroundCapabilityStatus,
  scheduleNativeCheckpointWork,
} from './backgroundAgentBridge';
import {
  findMatchingSkills,
  loadSkills,
  recordSkillOutcome,
  saveSkillFromCompletedTask,
  validateSkillForExecution,
} from './skillMemoryStore';
import { runWorkflowGraph } from './workflowEngine';

const AUTONOMOUS_TASKS_KEY = 'nexus_autonomous_tasks_v1';
const MAX_STORED_TASKS = DEFAULT_STAGE8_LIMITS.maxStoredTasks;
const MAX_CONCURRENT_TASKS = DEFAULT_STAGE8_LIMITS.maxConcurrentTasks;
let lastRecoveryReport: TaskRecoveryReport | null = null;

const PRIORITY_WEIGHT: Record<TaskPriority, number> = {
  critical: 4,
  high: 3,
  normal: 2,
  low: 1,
};

interface ActiveTaskControl {
  taskId: string;
  paused: boolean;
  cancelled: boolean;
  abortController: AbortController;
  resumeWaiters: Array<() => void>;
  approvalResolvers: Map<string, (approved: boolean) => void>;
  promise: Promise<PersistentAutonomousTask>;
  options: EnqueueAutonomousTaskOptions;
}

const activeControls = new Map<string, ActiveTaskControl>();
const taskWaiters = new Map<string, Array<(task: PersistentAutonomousTask) => void>>();
const queuedRuntimeOptions = new Map<string, EnqueueAutonomousTaskOptions>();
const subscribers = new Set<(tasks: PersistentAutonomousTask[]) => void>();
const roles = createDefaultReasoningRoles();
const optimizer = createOptimizerRole();

function hasStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function cloneTask(task: PersistentAutonomousTask): PersistentAutonomousTask {
  return JSON.parse(JSON.stringify(task)) as PersistentAutonomousTask;
}

export function loadAutonomousTasks(): PersistentAutonomousTask[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(AUTONOMOUS_TASKS_KEY);
    if (!raw) return [];
    const parsed = parseAndValidatePersistedTasks(raw, MAX_STORED_TASKS);
    if (parsed.corrupted) {
      const reason = parsed.errorMessage ?? 'Corrupted autonomous task storage.';
      quarantineCorruptedPayload(raw, reason);
      lastRecoveryReport = {
        timestamp: nowIso(),
        recoveredTaskIds: [],
        uncertainNodesFlagged: 0,
        corruptedPayloadDetected: true,
        corruptedEntriesDropped: parsed.corruptedCount,
        quarantineReason: reason,
      };
      recordTaskAuditEvent({
        taskId: 'storage',
        event: 'corruption_quarantined',
        summary: reason,
        metadata: { dropped: parsed.corruptedCount },
      });
      // Replace corrupt blob safely with validated records so subsequent reads stay clean
      saveAutonomousTasks(parsed.tasks);
    }
    return parsed.tasks;
  } catch {
    return [];
  }
}

export function getLastTaskRecoveryReport(): TaskRecoveryReport | null {
  return lastRecoveryReport ? { ...lastRecoveryReport } : null;
}

export function saveAutonomousTasks(tasks: PersistentAutonomousTask[]): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(
      AUTONOMOUS_TASKS_KEY,
      JSON.stringify(tasks.slice(0, MAX_STORED_TASKS))
    );
  } catch {
    // Ignore storage quota errors
  }
}

function emitSubscribers(tasks: PersistentAutonomousTask[]): void {
  const cloned = tasks.map(cloneTask);
  for (const cb of subscribers) {
    try {
      cb(cloned);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function upsertTask(task: PersistentAutonomousTask): void {
  const list = loadAutonomousTasks().filter((t) => t.id !== task.id);
  const next = [cloneTask(task), ...list].slice(0, MAX_STORED_TASKS);
  saveAutonomousTasks(next);
  emitSubscribers(next);
}

export function clearAutonomousTasks(): void {
  for (const ctrl of activeControls.values()) {
    ctrl.cancelled = true;
    ctrl.abortController.abort();
  }
  activeControls.clear();
  queuedRuntimeOptions.clear();
  saveAutonomousTasks([]);
  emitSubscribers([]);
}

export function subscribeAutonomousTasks(
  listener: (tasks: PersistentAutonomousTask[]) => void
): () => void {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

function postAgentMessage(
  blackboard: SharedTaskBlackboard,
  fromRole: AutonomousRoleId,
  toRole: AutonomousRoleId | 'all',
  messageType: AgentMessageEnvelope['messageType'],
  summary: string,
  payload?: Record<string, string | number | boolean | null>
): void {
  blackboard.messages.push({
    id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    fromRole,
    toRole,
    messageType,
    summary,
    payload,
    timestamp: nowIso(),
  });
  if (blackboard.messages.length > 60) {
    blackboard.messages = blackboard.messages.slice(-60);
  }
}

function taskPlanToWorkflow(plan: TaskPlan): WorkflowDefinition {
  const nodes: WorkflowNode[] = plan.steps.map((s) => ({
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
      id: 'verify-final',
      label: 'Verify all workflow step results honestly',
      kind: 'verification',
      assignedRole: 'verifier',
      requiredTool: 'verify.outcome',
      dependencies: nodes.map((n) => n.id),
      expectedOutcome: 'Verified execution evidence for all upstream nodes.',
    });
  }

  return {
    id: `wf-${plan.id}`,
    name: plan.summary.slice(0, 64),
    description: plan.analysis.objective,
    version: 1,
    nodes,
    defaultTimeoutMs: 25_000,
    defaultRetryPolicy: { maxRetries: 1, baseDelayMs: 250, retryableOnly: true },
  };
}

function skillToWorkflow(skill: ReusableSkillRecord): WorkflowDefinition {
  const nodes: WorkflowNode[] = skill.steps.map((s) => ({
    id: s.id,
    label: s.label,
    kind: s.requiredTool === 'verify.outcome' ? 'verification' : 'tool',
    assignedRole: s.requiredTool === 'verify.outcome' ? 'verifier' : 'executor',
    requiredTool: s.requiredTool,
    dependencies: [...s.dependencies],
    requiresApproval: s.requiresApproval,
    expectedOutcome: s.expectedOutcome,
  }));

  if (!nodes.some((n) => n.kind === 'verification')) {
    nodes.push({
      id: 'verify-skill',
      label: 'Verify skill execution criteria',
      kind: 'verification',
      assignedRole: 'verifier',
      requiredTool: 'verify.outcome',
      dependencies: nodes.map((n) => n.id),
      expectedOutcome: skill.successCriteria.join('; '),
    });
  }

  return {
    id: `wf-skill-${skill.id}`,
    name: skill.name,
    description: skill.description,
    version: 1,
    nodes,
    defaultTimeoutMs: 25_000,
    defaultRetryPolicy: { maxRetries: 1, baseDelayMs: 250, retryableOnly: true },
    sourceSkillId: skill.id,
  };
}

function computeProgress(nodeRecords: Record<string, WorkflowNodeExecutionRecord>): number {
  const recs = Object.values(nodeRecords);
  if (recs.length === 0) return 0;
  const done = recs.filter((r) => r.status === 'SUCCESS' || r.status === 'SKIPPED').length;
  return Math.round((done / recs.length) * 100);
}

/**
 * Recover any tasks left running/paused/awaiting_approval across an app reload or Android process kill.
 * Preserves checkpoints so recovery resumes without re-executing completed steps.
 */
export function recoverInterruptedAutonomousTasks(): PersistentAutonomousTask[] {
  const tasks = loadAutonomousTasks();
  let changed = false;
  const recoveredIds: string[] = [];
  let uncertainNodesFlagged = 0;

  const updated = tasks.map((task) => {
    if (
      (task.status === 'running' ||
        task.status === 'paused' ||
        task.status === 'awaiting_approval') &&
      !activeControls.has(task.id)
    ) {
      changed = true;
      recoveredIds.push(task.id);
      const copy = cloneTask(task);
      const uncertainSet = new Set<string>(copy.uncertainNodeIds ?? []);

      copy.status = 'interrupted';
      copy.verificationPassed = false; // NEVER claim an interrupted task completed
      copy.finishedAt = undefined;
      copy.pendingApprovalNodeId = undefined;
      copy.pendingApprovalReason = undefined;
      copy.backgroundDeferred = true;
      copy.lastRecoveryAt = nowIso();
      copy.updatedAt = nowIso();

      for (const rec of Object.values(copy.nodeRecords)) {
        if (rec.status === 'RUNNING') {
          // CRITICAL SAFETY INVARIANT: mid-flight node outcome is UNCERTAIN — never auto-repeat!
          rec.status = 'SKIPPED';
          rec.verified = false;
          rec.verificationStatus = 'unconfirmed';
          rec.uncertainOutcome = true;
          rec.errorCode = 'INTERRUPTED_UNCERTAIN';
          rec.errorMessage =
            'Interrupted mid-execution; outcome is uncertain. Owner confirmation required before retry.';
          uncertainSet.add(rec.nodeId);
          uncertainNodesFlagged += 1;
        } else if (rec.status === 'READY') {
          // READY nodes had not started side-effects yet, safe to reset to PENDING
          rec.status = 'PENDING';
        } else if (isUncertainNodeOutcome(rec)) {
          uncertainSet.add(rec.nodeId);
        }
      }

      copy.uncertainNodeIds = Array.from(uncertainSet);
      copy.unconfirmedCount = copy.uncertainNodeIds.length;
      copy.errorSummary =
        copy.uncertainNodeIds.length > 0
          ? `Task interrupted by restart. ${copy.completedNodeIds.length} checkpointed; ${copy.uncertainNodeIds.length} uncertain node(s) blocked from automatic repeat.`
          : 'Task interrupted by app restart or background termination. Preserved completed checkpoints for safe resume.';

      postAgentMessage(
        copy.blackboard,
        'recovery',
        'all',
        'recover',
        `Recovered interrupted task (${copy.completedNodeIds.length} checkpointed, ${copy.uncertainNodeIds.length} uncertain).`,
        {
          checkpoints: copy.checkpoints.length,
          completedNodes: copy.completedNodeIds.length,
          uncertainNodes: copy.uncertainNodeIds.length,
        }
      );
      recordTaskAuditEvent({
        taskId: copy.id,
        event: 'interrupted',
        summary: copy.errorSummary,
        verificationStatus: 'unconfirmed',
        metadata: {
          completedNodes: copy.completedNodeIds.length,
          uncertainNodes: copy.uncertainNodeIds.length,
        },
      });
      try {
        recordExecutionFeedback({
          requestId: `s8-interrupt-${copy.id}-${copy.recoveryAttempts}`,
          canonicalActionId: 'workflow.run',
          sourceKind: 'workflow',
          workflowId: copy.workflow.id,
          verificationStatus: 'unconfirmed',
        });
      } catch {
        // Non-fatal feedback write
      }
      recordTimelineEvent({
        category: 'agent',
        status: 'cancelled',
        title: 'Autonomous task interrupted & recovered',
        summary: `${copy.completedNodeIds.length} checkpoint(s) preserved · ${copy.uncertainNodeIds.length} uncertain blocked.`,
        source: 'AutonomousManager',
        metadata: {
          taskId: copy.id,
          completedNodes: copy.completedNodeIds.length,
          uncertainNodes: copy.uncertainNodeIds.length,
        },
      });
      return copy;
    }
    return task;
  });

  if (changed) {
    saveAutonomousTasks(updated);
    emitSubscribers(updated);
  }
  lastRecoveryReport = {
    timestamp: nowIso(),
    recoveredTaskIds: recoveredIds,
    uncertainNodesFlagged,
    corruptedPayloadDetected: lastRecoveryReport?.corruptedPayloadDetected ?? false,
    corruptedEntriesDropped: lastRecoveryReport?.corruptedEntriesDropped ?? 0,
    quarantineReason: lastRecoveryReport?.quarantineReason,
  };
  return updated;
}

/**
 * Explicit safe recovery for an interrupted task.
 * Preserves completed checkpoints and NEVER auto-repeats uncertain nodes unless
 * the owner explicitly provides `allowRetryUncertainNodeIds`.
 */
export function recoverAutonomousTask(
  taskId: string,
  options?: { allowRetryUncertainNodeIds?: string[]; nodeHandlers?: EnqueueAutonomousTaskOptions['nodeHandlers'] }
): { recovered: boolean; reason: string; uncertainBlockedIds: string[] } {
  const task = loadAutonomousTasks().find((t) => t.id === taskId);
  if (!task) {
    return { recovered: false, reason: `Task "${taskId}" not found.`, uncertainBlockedIds: [] };
  }
  if (task.status !== 'interrupted' && task.status !== 'paused') {
    return {
      recovered: false,
      reason: `Task "${taskId}" is in status "${task.status}" and cannot be recovered.`,
      uncertainBlockedIds: task.uncertainNodeIds ?? [],
    };
  }
  const maxRecoveryAttempts = 5;
  if ((task.recoveryAttempts ?? 0) >= maxRecoveryAttempts) {
    return {
      recovered: false,
      reason: `Task "${taskId}" reached maximum recovery attempts (${maxRecoveryAttempts}).`,
      uncertainBlockedIds: task.uncertainNodeIds ?? [],
    };
  }
  const actualUncertain = new Set(task.uncertainNodeIds ?? []);
  const requestedAllow = Array.isArray(options?.allowRetryUncertainNodeIds)
    ? options.allowRetryUncertainNodeIds.filter(
        (id): id is string => typeof id === 'string' && actualUncertain.has(id)
      )
    : [];
  const allowed = new Set(requestedAllow);
  const uncertainBlockedIds = (task.uncertainNodeIds ?? []).filter((id) => !allowed.has(id));
  const priorOpts = queuedRuntimeOptions.get(taskId) ?? { goal: task.goal };
  const mergedOpts: EnqueueAutonomousTaskOptions = {
    ...priorOpts,
    nodeHandlers: options?.nodeHandlers ?? priorOpts.nodeHandlers,
    allowRetryUncertainNodeIds: Array.from(allowed),
  };

  task.recoveryAttempts = (task.recoveryAttempts ?? 0) + 1;
  task.lastRecoveryAt = nowIso();
  task.status = 'queued';
  task.errorSummary =
    uncertainBlockedIds.length > 0
      ? `Resuming from checkpoint; ${uncertainBlockedIds.length} uncertain node(s) remain blocked.`
      : undefined;
  task.updatedAt = nowIso();
  upsertTask(task);

  recordTaskAuditEvent({
    taskId: task.id,
    event: 'recovered',
    summary: `Queued safe recovery attempt #${task.recoveryAttempts} (${uncertainBlockedIds.length} uncertain blocked${allowed.size > 0 ? `, ${allowed.size} explicitly authorized for retry` : ''}).`,
    metadata: {
      attempt: task.recoveryAttempts,
      uncertainBlocked: uncertainBlockedIds.length,
      explicitRetryCount: allowed.size,
    },
  });
  queuedRuntimeOptions.set(taskId, mergedOpts);
  scheduleQueue();
  return {
    recovered: true,
    reason:
      uncertainBlockedIds.length > 0
        ? `Recovery queued; ${uncertainBlockedIds.length} uncertain node(s) will NOT auto-repeat.`
        : 'Recovery queued from persisted checkpoints.',
    uncertainBlockedIds,
  };
}

export function pauseAutonomousTask(taskId: string): boolean {
  const ctrl = activeControls.get(taskId);
  if (!ctrl || ctrl.cancelled) return false;
  ctrl.paused = true;
  const tasks = loadAutonomousTasks();
  const target = tasks.find((t) => t.id === taskId);
  if (target && target.status === 'running') {
    target.status = 'paused';
    target.updatedAt = nowIso();
    postAgentMessage(target.blackboard, 'orchestrator', 'all', 'halt', 'Task paused by user.');
    upsertTask(target);
  }
  return true;
}

export function resumeAutonomousTask(taskId: string): boolean {
  const ctrl = activeControls.get(taskId);
  if (ctrl && !ctrl.cancelled) {
    ctrl.paused = false;
    const waiters = ctrl.resumeWaiters.splice(0, ctrl.resumeWaiters.length);
    for (const w of waiters) w();
    const target = loadAutonomousTasks().find((t) => t.id === taskId);
    if (target && target.status === 'paused') {
      target.status = 'running';
      target.updatedAt = nowIso();
      upsertTask(target);
    }
    return true;
  }

  // Also support resuming an interrupted task from persisted checkpoints
  const task = loadAutonomousTasks().find((t) => t.id === taskId);
  if (task && task.status === 'interrupted') {
    const savedOpts = queuedRuntimeOptions.get(taskId) ?? { goal: task.goal };
    task.status = 'queued';
    task.errorSummary = undefined;
    task.updatedAt = nowIso();
    upsertTask(task);
    queuedRuntimeOptions.set(taskId, savedOpts);
    scheduleQueue();
    return true;
  }
  return false;
}

export function cancelAutonomousTask(taskId: string): boolean {
  const ctrl = activeControls.get(taskId);
  if (ctrl) {
    ctrl.cancelled = true;
    ctrl.paused = false;
    ctrl.abortController.abort();
    const waiters = ctrl.resumeWaiters.splice(0, ctrl.resumeWaiters.length);
    for (const w of waiters) w();
    for (const resolver of ctrl.approvalResolvers.values()) {
      resolver(false);
    }
    ctrl.approvalResolvers.clear();
  }

  const tasks = loadAutonomousTasks();
  const target = tasks.find((t) => t.id === taskId);
  if (!target) return false;
  if (
    target.status === 'completed' ||
    target.status === 'failed' ||
    target.status === 'cancelled'
  ) {
    return false;
  }
  if (
    target.status === 'queued' ||
    target.status === 'interrupted' ||
    target.status === 'paused' ||
    !ctrl
  ) {
    target.status = 'cancelled';
    target.finishedAt = nowIso();
    target.updatedAt = nowIso();
    target.errorSummary = 'Cancelled by owner.';
    for (const rec of Object.values(target.nodeRecords)) {
      if (rec.status === 'PENDING' || rec.status === 'READY' || rec.status === 'RUNNING') {
        rec.status = 'CANCELLED';
      }
    }
    postAgentMessage(target.blackboard, 'orchestrator', 'all', 'halt', 'Task cancelled cleanly.');
    upsertTask(target);
    recordTimelineEvent({
      category: 'agent',
      status: 'cancelled',
      title: 'Autonomous task cancelled',
      summary: `Task ${taskId} cancelled safely.`,
      source: 'AutonomousManager',
      metadata: { taskId },
    });
    notifyTaskWaiters(target);
    scheduleQueue();
  }
  return true;
}

export function resolveAutonomousTaskApproval(
  taskId: string,
  nodeId: string,
  approved: boolean
): boolean {
  const ctrl = activeControls.get(taskId);
  if (!ctrl) return false;
  const resolver = ctrl.approvalResolvers.get(nodeId);
  if (!resolver) return false;
  ctrl.approvalResolvers.delete(nodeId);
  resolver(approved);
  return true;
}

export function suspendActiveTasksForBackground(): number {
  let count = 0;
  for (const [id, ctrl] of activeControls.entries()) {
    if (!ctrl.paused && !ctrl.cancelled) {
      if (pauseAutonomousTask(id)) {
        count++;
        recordTaskAuditEvent({
          taskId: id,
          event: 'background_suspended',
          summary: 'Suspended safely when app moved to background.',
        });
      }
    }
  }
  return count;
}

/**
 * Coordinates safe background suspension with native Android WorkManager checkpoint
 * scheduling when running inside the APK. Honestly reports OS termination limits.
 */
export async function coordinateBackgroundSuspend(): Promise<{
  suspendedCount: number;
  nativeScheduledCount: number;
  canContinueWhenTerminated: false;
}> {
  const suspendedCount = suspendActiveTasksForBackground();
  let nativeScheduledCount = 0;
  if (suspendedCount > 0) {
    const pausedTasks = loadAutonomousTasks().filter((t) => t.status === 'paused').slice(0, 3);
    for (const t of pausedTasks) {
      const res = await scheduleNativeCheckpointWork({
        taskId: t.id,
        title: 'NEXUS Task Checkpoint',
        note: `Resume checkpoint (${t.completedNodeIds.length} completed nodes).`,
      });
      if (res.scheduled) nativeScheduledCount += 1;
    }
  }
  return { suspendedCount, nativeScheduledCount, canContinueWhenTerminated: false };
}

function notifyTaskWaiters(task: PersistentAutonomousTask): void {
  const waiters = taskWaiters.get(task.id);
  if (!waiters || waiters.length === 0) return;
  taskWaiters.delete(task.id);
  for (const w of waiters) {
    w(cloneTask(task));
  }
}

export function waitForAutonomousTask(
  taskId: string,
  timeoutMs = 30_000
): Promise<PersistentAutonomousTask> {
  const existing = loadAutonomousTasks().find((t) => t.id === taskId);
  if (
    existing &&
    (existing.status === 'completed' ||
      existing.status === 'failed' ||
      existing.status === 'cancelled' ||
      existing.status === 'interrupted')
  ) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for autonomous task "${taskId}".`));
    }, timeoutMs);
    const list = taskWaiters.get(taskId) ?? [];
    list.push((t) => {
      clearTimeout(timer);
      resolve(t);
    });
    taskWaiters.set(taskId, list);
  });
}

async function executeTaskLifecycle(
  initialTask: PersistentAutonomousTask,
  options: EnqueueAutonomousTaskOptions
): Promise<PersistentAutonomousTask> {
  const task = cloneTask(initialTask);
  const ctrl: ActiveTaskControl = {
    taskId: task.id,
    paused: false,
    cancelled: false,
    abortController: new AbortController(),
    resumeWaiters: [],
    approvalResolvers: new Map(),
    promise: Promise.resolve(task),
    options,
  };
  activeControls.set(task.id, ctrl);

  const startedMs = Date.now();
  task.status = 'running';
  task.startedAt = task.startedAt ?? nowIso();
  task.updatedAt = nowIso();
  postAgentMessage(
    task.blackboard,
    'orchestrator',
    'all',
    'plan',
    `Starting autonomous workflow (${task.workflow.nodes.length} nodes, priority=${task.priority}).`
  );
  upsertTask(task);

  recordTimelineEvent({
    category: 'agent',
    status: 'pending',
    title: 'Autonomous workflow started',
    summary: `Priority=${task.priority} · ${task.workflow.nodes.length} nodes`,
    source: 'AutonomousManager',
    metadata: { taskId: task.id, priority: task.priority, nodeCount: task.workflow.nodes.length },
  });

  const maxTaskTimeoutMs = resolveBoundedTaskTimeoutMs(
    options.maxTaskTimeoutMs ?? task.maxTaskTimeoutMs
  );
  task.maxTaskTimeoutMs = maxTaskTimeoutMs;
  let timedOut = false;
  const taskTimeoutTimer = setTimeout(() => {
    if (!ctrl.cancelled) {
      timedOut = true;
      ctrl.cancelled = true;
      ctrl.abortController.abort();
      const waiters = ctrl.resumeWaiters.splice(0, ctrl.resumeWaiters.length);
      for (const w of waiters) w();
      for (const resolver of ctrl.approvalResolvers.values()) resolver(false);
      ctrl.approvalResolvers.clear();
    }
  }, maxTaskTimeoutMs);
  if (typeof (taskTimeoutTimer as unknown as { unref?: () => void }).unref === 'function') {
    (taskTimeoutTimer as unknown as { unref: () => void }).unref();
  }

  recordTaskAuditEvent({
    taskId: task.id,
    event: 'started',
    summary: `Started workflow "${task.workflow.name}" (priority=${task.priority}, timeout=${maxTaskTimeoutMs}ms).`,
  });

  try {
    const waitIfPaused = async () => {
      if (!ctrl.paused || ctrl.cancelled) return;
      task.status = 'paused';
      task.updatedAt = nowIso();
      upsertTask(task);
      await new Promise<void>((resolve) => ctrl.resumeWaiters.push(resolve));
      if (!ctrl.cancelled) {
        task.status = 'running';
        task.updatedAt = nowIso();
        upsertTask(task);
      }
    };

    const outcome = await runWorkflowGraph({
      taskId: task.id,
      workflow: task.workflow,
      blackboard: task.blackboard,
      memories: options.memories,
      model: options.model,
      context: options.context,
      preApprovedNodeIds: options.preApprovedNodeIds,
      completedNodeIds: task.completedNodeIds,
      priorUncertainNodeIds: task.uncertainNodeIds,
      allowRetryUncertainNodeIds: options.allowRetryUncertainNodeIds,
      signal: ctrl.abortController.signal,
      waitIfPaused,
      isPaused: () => ctrl.paused,
      nodeHandlers: options.nodeHandlers,
      onApprovalRequired: async (node, reason) => {
        task.status = 'awaiting_approval';
        task.pendingApprovalNodeId = node.id;
        task.pendingApprovalReason = reason;
        task.updatedAt = nowIso();
        postAgentMessage(task.blackboard, 'executor', 'orchestrator', 'approval', reason, {
          nodeId: node.id,
        });
        upsertTask(task);

        const approved = await new Promise<boolean>((resolve) => {
          ctrl.approvalResolvers.set(node.id, resolve);
        });
        task.pendingApprovalNodeId = undefined;
        task.pendingApprovalReason = undefined;
        if (!ctrl.cancelled) {
          task.status = ctrl.paused ? 'paused' : 'running';
          upsertTask(task);
        }
        return approved;
      },
      onCheckpoint: (cp, nodeRecords) => {
        task.checkpoints.push(cp);
        if (task.checkpoints.length > DEFAULT_STAGE8_LIMITS.maxCheckpointsPerTask) {
          task.checkpoints = task.checkpoints.slice(-DEFAULT_STAGE8_LIMITS.maxCheckpointsPerTask);
        }
        task.completedNodeIds = [...cp.completedNodeIds];
        task.nodeRecords = nodeRecords;
        task.progressPct = computeProgress(nodeRecords);
        task.updatedAt = nowIso();
        upsertTask(task);
      },
      onProgress: (nodeRecords) => {
        task.nodeRecords = nodeRecords;
        task.progressPct = computeProgress(nodeRecords);
        task.updatedAt = nowIso();
        upsertTask(task);
      },
    });

    task.nodeRecords = outcome.nodeRecords;
    task.completedNodeIds = outcome.completedNodeIds;
    task.uncertainNodeIds = outcome.unconfirmedNodeIds;
    task.unconfirmedCount = outcome.unconfirmedNodeIds.length;
    task.verificationPassed = outcome.verificationPassed && !timedOut;
    task.verificationConfidence = outcome.verificationConfidence;
    task.timedOut = timedOut;
    task.progressPct =
      outcome.status === 'completed' && !timedOut ? 100 : computeProgress(outcome.nodeRecords);
    task.finishedAt = nowIso();
    task.updatedAt = nowIso();

    if (timedOut) {
      task.status = 'failed';
      task.verificationPassed = false;
      task.errorSummary = `Task exceeded maxTaskTimeoutMs (${maxTaskTimeoutMs}ms).`;
      recordTaskAuditEvent({
        taskId: task.id,
        event: 'timed_out',
        summary: task.errorSummary,
        verificationStatus: 'unconfirmed',
      });
    } else if (outcome.status === 'cancelled' || ctrl.cancelled) {
      task.status = 'cancelled';
      task.errorSummary = outcome.errorSummary ?? 'Cancelled.';
      recordTaskAuditEvent({
        taskId: task.id,
        event: 'cancelled',
        summary: task.errorSummary,
      });
    } else if (outcome.status === 'completed' && outcome.verificationPassed) {
      task.status = 'completed';
      postAgentMessage(
        task.blackboard,
        'verifier',
        'orchestrator',
        'verify',
        `Workflow verified (${Math.round(outcome.verificationConfidence * 100)}% confidence).`
      );
      recordTaskAuditEvent({
        taskId: task.id,
        event: 'completed_verified',
        summary: `Verified ${task.completedNodeIds.length}/${task.workflow.nodes.length} nodes.`,
        verificationStatus: 'verified',
      });
      if (task.sourceSkillId) {
        recordSkillOutcome(task.sourceSkillId, true, Date.now() - startedMs);
      } else {
        saveSkillFromCompletedTask(task);
      }
      // Save short-lived working note only (never auto-promoted confirmed-fact!)
      setWorkingMemoryItem({
        key: `auto-${task.id.slice(-6)}`,
        value: `Workflow "${task.workflow.name}" completed (${task.completedNodeIds.length} verified nodes).`,
        source: 'planner',
      });
    } else {
      task.status = 'failed';
      task.errorSummary = outcome.errorSummary ?? 'Workflow failed verification.';
      postAgentMessage(task.blackboard, 'recovery', 'orchestrator', 'recover', task.errorSummary);
      recordTaskAuditEvent({
        taskId: task.id,
        event: outcome.unconfirmedNodeIds.length > 0 ? 'completed_unconfirmed' : 'failed',
        summary: task.errorSummary,
        verificationStatus: outcome.unconfirmedNodeIds.length > 0 ? 'unconfirmed' : 'failed',
        metadata: { unconfirmedCount: outcome.unconfirmedNodeIds.length },
      });
      if (task.sourceSkillId) {
        recordSkillOutcome(task.sourceSkillId, false, Date.now() - startedMs);
      }
    }

    // Record Stage 5 local feedback once per finalized task (deduplicated by requestId)
    try {
      recordExecutionFeedback({
        requestId: `s8-task-${task.id}-${task.recoveryAttempts}`,
        canonicalActionId: 'workflow.run',
        sourceKind: 'workflow',
        workflowId: task.workflow.id,
        verificationStatus:
          task.status === 'completed' && task.verificationPassed
            ? 'verified'
            : outcome.unconfirmedNodeIds.length > 0 || timedOut
              ? 'unconfirmed'
              : 'failed',
        durationMs: Date.now() - startedMs,
        errorCode: timedOut ? 'TIMEOUT' : undefined,
      });
    } catch {
      // Non-fatal feedback write
    }

    recordAuditLog({
      actionType: 'autonomous.workflow',
      title: task.workflow.name,
      target: task.id,
      status: task.status === 'completed' ? 'executed' : task.status === 'cancelled' ? 'rejected' : 'failed',
      executedBy: 'agent',
    });

    recordTimelineEvent({
      category: 'agent',
      status:
        task.status === 'completed'
          ? 'success'
          : task.status === 'cancelled'
            ? 'cancelled'
            : 'failure',
      title: `Autonomous task ${task.status}`,
      summary: `${task.completedNodeIds.length}/${task.workflow.nodes.length} nodes verified · confidence=${Math.round(task.verificationConfidence * 100)}%`,
      source: 'AutonomousManager',
      durationMs: Date.now() - startedMs,
      errorMessage: task.errorSummary,
      metadata: {
        taskId: task.id,
        status: task.status,
        verified: task.verificationPassed,
        confidence: task.verificationConfidence,
      },
    });

    upsertTask(task);
    return task;
  } finally {
    clearTimeout(taskTimeoutTimer);
    activeControls.delete(task.id);
    queuedRuntimeOptions.delete(task.id);
    notifyTaskWaiters(task);
    scheduleQueue();
  }
}

export function scheduleQueue(): void {
  const tasks = loadAutonomousTasks();
  const byId = new Map(tasks.map((t) => [t.id, t]));

  // Cascade failure/cancellation to any queued tasks whose dependencies failed or cancelled
  let cascaded = false;
  for (const t of tasks) {
    if (t.status !== 'queued') continue;
    const badDep = t.dependencies
      .map((depId) => byId.get(depId))
      .find((d) => d && (d.status === 'failed' || d.status === 'cancelled'));
    if (badDep) {
      t.status = 'failed';
      t.finishedAt = nowIso();
      t.updatedAt = nowIso();
      t.errorSummary = `Blocked: prerequisite task "${badDep.id}" finished as ${badDep.status}.`;
      postAgentMessage(t.blackboard, 'orchestrator', 'all', 'halt', t.errorSummary);
      cascaded = true;
      notifyTaskWaiters(t);
    }
  }
  if (cascaded) {
    saveAutonomousTasks(tasks);
    emitSubscribers(tasks);
  }

  const runningCount = activeControls.size;
  const availableSlots = Math.max(0, MAX_CONCURRENT_TASKS - runningCount);
  if (availableSlots === 0) return;

  const readyQueued = tasks
    .filter((t) => t.status === 'queued')
    .filter((t) =>
      t.dependencies.every((depId) => {
        const dep = byId.get(depId);
        return !dep || dep.status === 'completed';
      })
    )
    .sort((a, b) => {
      const pDiff = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority];
      if (pDiff !== 0) return pDiff;
      return a.createdAt.localeCompare(b.createdAt);
    });

  for (const nextTask of readyQueued.slice(0, availableSlots)) {
    const opts = queuedRuntimeOptions.get(nextTask.id) ?? { goal: nextTask.goal };
    const p = executeTaskLifecycle(nextTask, opts);
    const activeCtrl = activeControls.get(nextTask.id);
    if (activeCtrl) activeCtrl.promise = p;
  }
}

/**
 * Enqueue a new persistent multi-agent task.
 * Runs Researcher, Planner (or Skill Memory match), and Optimizer to construct
 * a typed WorkflowDefinition before queuing into the concurrent scheduler.
 */
export function enqueueAutonomousTask(
  options: EnqueueAutonomousTaskOptions
): PersistentAutonomousTask {
  const existingTasks = loadAutonomousTasks();

  // Stage 8 Duplicate Execution Prevention via idempotencyKey
  const duplicate = findDuplicateByIdempotencyKey(options.idempotencyKey, existingTasks);
  if (duplicate) {
    recordTaskAuditEvent({
      taskId: duplicate.id,
      event: 'duplicate_blocked',
      summary: `Blocked duplicate enqueue for idempotencyKey "${options.idempotencyKey}".`,
    });
    return duplicate;
  }

  const cleanGoal = options.goal.trim();
  const taskId = `auto-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const now = nowIso();
  const plannerContext = getDefaultPlannerContext(options.context);

  // Stage 8 Dependency cycle & self-dependency validation
  const depCheck = validateTaskDependencies(taskId, options.dependencies ?? [], existingTasks);
  if (!depCheck.valid) {
    recordTaskAuditEvent({
      taskId,
      event: 'dependency_rejected',
      summary: depCheck.error ?? 'Invalid task dependency graph.',
    });
    throw new Error(depCheck.error ?? 'Invalid task dependency graph.');
  }

  // Stage 8 Resource limit: bound queue size
  const queuedCount = existingTasks.filter((t) => t.status === 'queued').length;
  if (queuedCount >= DEFAULT_STAGE8_LIMITS.maxQueueSize) {
    const msg = `Task queue limit reached (${DEFAULT_STAGE8_LIMITS.maxQueueSize}).`;
    recordTaskAuditEvent({ taskId, event: 'limit_rejected', summary: msg });
    throw new Error(msg);
  }

  const blackboard: SharedTaskBlackboard = {
    taskId,
    objective: cleanGoal,
    facts: {},
    evidence: [],
    issues: [],
    messages: [],
    activePlan: null,
    executionRun: null,
  };

  // Role 3: Researcher gathers informational memory & Knowledge Graph context (no LLM call)
  const researched = roles.researcher.gatherContext({
    query: cleanGoal,
    memories: (options.memories ?? []) as MemoryEntry[],
    limit: 6,
  });
  blackboard.facts.memoryMatches = researched.retrieval.contextSignal.matchCount;
  postAgentMessage(
    blackboard,
    'researcher',
    'planner',
    'context',
    `Retrieved ${researched.retrieval.contextSignal.matchCount} memory hint(s) and ${researched.graphFacts.length} graph relation(s).`,
    { memoryMatches: researched.retrieval.contextSignal.matchCount }
  );

  // Role 2: Planner checks Skill Memory first (verified procedures save planning latency), else TaskPlanner
  let workflow: WorkflowDefinition;
  let sourceSkillId = options.sourceSkillId;
  let priority: TaskPriority = options.priority ?? 'normal';

  if (options.workflow) {
    workflow = options.workflow;
    postAgentMessage(blackboard, 'planner', 'orchestrator', 'plan', `Loaded explicit workflow "${workflow.name}".`);
  } else {
    const matchedSkill =
      options.useSkillMemory !== false ? findMatchingSkills(cleanGoal, 1)[0] : undefined;
    const skillCheck = matchedSkill
      ? validateSkillForExecution(matchedSkill, plannerContext)
      : null;

    if (matchedSkill && skillCheck?.eligible) {
      workflow = skillToWorkflow(matchedSkill);
      sourceSkillId = matchedSkill.id;
      postAgentMessage(
        blackboard,
        'planner',
        'orchestrator',
        'plan',
        `Reusing verified skill "${matchedSkill.name}" (approval=${skillCheck.requiresApproval}).`
      );
    } else {
      const plan = buildDeterministicPlan(cleanGoal, {
        ...plannerContext,
        memoryHints: researched.retrieval.promptLines,
      });
      blackboard.activePlan = plan;
      priority = options.priority ?? plan.priority;
      workflow = taskPlanToWorkflow(plan);
      postAgentMessage(
        blackboard,
        'planner',
        'orchestrator',
        'plan',
        `Decomposed goal into ${workflow.nodes.length}-node DAG workflow.`
      );
    }
  }

  // Role 7: Optimizer applies safe non-security advisory refinements
  let optimizationApplied: string[] = [];
  if (options.useOptimizer !== false) {
    const insights = optimizer.analyzeHistory({
      tasks: loadAutonomousTasks(),
      runs: loadExecutionRuns(),
      skills: loadSkills(),
    });
    const optimized = optimizer.optimizeWorkflow(workflow, insights);
    workflow = optimized.workflow;
    optimizationApplied = optimized.appliedNotes;
    if (optimizationApplied.length > 0) {
      postAgentMessage(
        blackboard,
        'optimizer',
        'orchestrator',
        'optimize',
        optimizationApplied.join(' ')
      );
    }
  }

  const nodeRecords: Record<string, WorkflowNodeExecutionRecord> = {};
  for (const node of workflow.nodes) {
    nodeRecords[node.id] = {
      nodeId: node.id,
      label: node.label,
      kind: node.kind,
      assignedRole: node.assignedRole,
      requiredTool: node.requiredTool,
      status: 'PENDING',
      attempts: 0,
      verified: false,
      requiresApproval: Boolean(node.requiresApproval),
    };
  }

  const bgCap = getBackgroundCapabilityStatus();
  const task: PersistentAutonomousTask = {
    id: taskId,
    schemaVersion: 1,
    goal: cleanGoal,
    priority,
    status: 'queued',
    dependencies: [...(options.dependencies ?? [])],
    workflow,
    nodeRecords,
    checkpoints: [],
    completedNodeIds: [],
    blackboard,
    progressPct: 0,
    verificationConfidence: 0,
    verificationPassed: false,
    recoveryAttempts: 0,
    sourceSkillId,
    optimizationApplied,
    backgroundDeferred: bgCap.canContinueWhenTerminated,
    idempotencyKey: options.idempotencyKey?.trim() || undefined,
    uncertainNodeIds: [],
    maxTaskTimeoutMs: resolveBoundedTaskTimeoutMs(options.maxTaskTimeoutMs),
    createdAt: now,
    updatedAt: now,
  };

  queuedRuntimeOptions.set(taskId, options);
  upsertTask(task);
  recordTaskAuditEvent({
    taskId,
    event: 'enqueued',
    summary: `Enqueued persistent task (priority=${priority}, deps=${task.dependencies.length}).`,
    metadata: { priority, depCount: task.dependencies.length },
  });

  if (options.autoStart !== false) {
    scheduleQueue();
  }

  return loadAutonomousTasks().find((t) => t.id === taskId) ?? task;
}

export function getAutonomousTaskBuckets(): {
  active: PersistentAutonomousTask[];
  queued: PersistentAutonomousTask[];
  completed: PersistentAutonomousTask[];
  failed: PersistentAutonomousTask[];
  all: PersistentAutonomousTask[];
} {
  const all = loadAutonomousTasks();
  return {
    active: all.filter(
      (t) => t.status === 'running' || t.status === 'paused' || t.status === 'awaiting_approval'
    ),
    queued: all.filter((t) => t.status === 'queued'),
    completed: all.filter((t) => t.status === 'completed'),
    failed: all.filter(
      (t) => t.status === 'failed' || t.status === 'cancelled' || t.status === 'interrupted'
    ),
    all,
  };
}

export function getLiveOptimizationInsights(): OptimizationInsight[] {
  return optimizer.analyzeHistory({
    tasks: loadAutonomousTasks(),
    runs: loadExecutionRuns(),
    skills: loadSkills(),
  });
}
