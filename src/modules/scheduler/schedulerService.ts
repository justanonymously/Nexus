/**
 * NEXUS Phase 5.1 — Scheduler & Countdown Service
 *
 * Manages foreground delayed task scheduling, real-clock countdown updates,
 * unified native execution, error recovery, verification, and persistence.
 */

import type { ScheduledTask, SchedulerTaskState } from './schedulerTypes.ts';
import { parseDelayedCommandPrompt } from './delayParser.ts';
import {
  dispatchNativeCommand,
  type NativeCommandName,
} from '../native/nativeCommandLayer.ts';
import { executeWithControlledRecovery } from '../nmai/errorRecovery.ts';
import { recordExecutionFeedback } from '../nmai/adaptiveReliabilityEngine.ts';
import { recordAuditLog } from '../safety/safetyGuardrails';

const TASKS_STORAGE_KEY = 'nexus_scheduled_tasks_v1';
const MAX_SAVED_TASKS = 50;

type TaskListener = (tasks: ScheduledTask[]) => void;
const listeners = new Set<TaskListener>();

let activeTasks: ScheduledTask[] = [];
let tickerInterval: any = null;
let initialized = false;

function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadScheduledTasks(): ScheduledTask[] {
  if (!hasStorage()) return activeTasks;
  try {
    const raw = window.localStorage.getItem(TASKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ScheduledTask[];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_SAVED_TASKS) : [];
  } catch {
    return activeTasks;
  }
}

export function saveScheduledTasks(tasks: ScheduledTask[]): void {
  activeTasks = tasks.slice(0, MAX_SAVED_TASKS);
  if (hasStorage()) {
    try {
      window.localStorage.setItem(TASKS_STORAGE_KEY, JSON.stringify(activeTasks));
    } catch {
      // Ignore storage quota errors
    }
  }
  notifyListeners();
}

export function subscribeScheduler(listener: TaskListener): () => void {
  listeners.add(listener);
  listener(activeTasks);
  return () => {
    listeners.delete(listener);
  };
}

function notifyListeners(): void {
  for (const l of listeners) {
    try {
      l(activeTasks);
    } catch {
      // Ignore listener errors
    }
  }
}

export function initSchedulerService(): void {
  if (initialized) return;
  initialized = true;
  activeTasks = loadScheduledTasks();

  // Restart recovery: expire tasks that became due while process was stopped
  const now = Date.now();
  let changed = false;
  activeTasks = activeTasks.map((t) => {
    if (t.status === 'scheduled' || t.status === 'countdown' || t.status === 'waiting') {
      const targetTime = new Date(t.scheduledFor).getTime();
      if (targetTime <= now) {
        changed = true;
        return {
          ...t,
          status: 'expired',
          remainingSeconds: 0,
          updatedAt: new Date().toISOString(),
          cancellationReason: 'Task expired while process was inactive.',
        };
      }
    }
    return t;
  });

  if (changed) {
    saveScheduledTasks(activeTasks);
  }

  startTicker();
}

export function stopSchedulerService(): void {
  if (tickerInterval) {
    clearInterval(tickerInterval);
    tickerInterval = null;
  }
  initialized = false;
}

function startTicker(): void {
  if (tickerInterval) return;
  tickerInterval = setInterval(() => {
    tickScheduler();
  }, 1000);
  if (tickerInterval && typeof tickerInterval.unref === 'function') {
    tickerInterval.unref();
  }
}

export function tickScheduler(): void {
  // Always sync from storage in case tasks were updated externally
  activeTasks = loadScheduledTasks();
  const now = Date.now();
  let updated = false;
  const dueTaskIds: string[] = [];

  const nextTasks = activeTasks.map((task) => {
    if (task.status !== 'scheduled' && task.status !== 'countdown' && task.status !== 'waiting') {
      return task;
    }

    const targetTime = new Date(task.scheduledFor).getTime();
    const remainingMs = targetTime - now;
    const remainingSeconds = Math.max(0, Math.ceil(remainingMs / 1000));

    if (remainingSeconds <= 0) {
      // Mark executing and queue execution AFTER state is persisted to avoid status read race
      updated = true;
      dueTaskIds.push(task.id);
      return {
        ...task,
        status: 'executing' as SchedulerTaskState,
        remainingSeconds: 0,
        updatedAt: new Date().toISOString(),
      };
    } else {
      if (task.remainingSeconds !== remainingSeconds) {
        updated = true;
        return {
          ...task,
          status: 'countdown' as SchedulerTaskState,
          remainingSeconds,
          updatedAt: new Date().toISOString(),
        };
      }
    }
    return task;
  });

  if (updated) {
    saveScheduledTasks(nextTasks);
  }

  for (const taskId of dueTaskIds) {
    void executeDueTask(taskId);
  }
}

export function scheduleTaskFromPrompt(prompt: string, approved = true): ScheduledTask | { success: false; error: string } {
  const parsed = parseDelayedCommandPrompt(prompt);
  if (!parsed.success) {
    return { success: false, error: parsed.error ?? 'Failed to parse delayed command.' };
  }

  const now = Date.now();
  const scheduledFor = new Date(now + parsed.delaySeconds * 1000).toISOString();
  const taskId = `task-${now}-${Math.random().toString(36).slice(2, 6)}`;

  const newTask: ScheduledTask = {
    id: taskId,
    rawPrompt: prompt.trim(),
    actionTitle: parsed.actionTitle,
    nativeCommand: parsed.nativeCommand,
    params: parsed.params,
    canonicalActionId: parsed.canonicalActionId,
    createdAt: new Date().toISOString(),
    scheduledFor,
    delaySeconds: parsed.delaySeconds,
    remainingSeconds: parsed.delaySeconds,
    status: 'scheduled',
    approved,
    updatedAt: new Date().toISOString(),
  };

  const current = loadScheduledTasks();
  saveScheduledTasks([newTask, ...current]);

  recordAuditLog({
    actionType: 'task-scheduled',
    title: `Scheduled: ${newTask.actionTitle}`,
    target: `In ${parsed.delaySeconds}s`,
    status: 'executed',
    executedBy: 'user',
  });

  initSchedulerService();
  return newTask;
}

export function cancelScheduledTask(taskId: string): boolean {
  const current = loadScheduledTasks();
  let found = false;
  const updated = current.map((t) => {
    if (t.id === taskId && (t.status === 'scheduled' || t.status === 'countdown' || t.status === 'waiting')) {
      found = true;
      return {
        ...t,
        status: 'cancelled' as SchedulerTaskState,
        cancellationReason: 'Cancelled by user request.',
        updatedAt: new Date().toISOString(),
      };
    }
    return t;
  });

  if (found) {
    saveScheduledTasks(updated);
    recordAuditLog({
      actionType: 'task-cancelled',
      title: `Cancelled Scheduled Task`,
      target: taskId,
      status: 'executed',
      executedBy: 'user',
    });
  }
  return found;
}

export function deleteScheduledTask(taskId: string): void {
  const current = loadScheduledTasks();
  saveScheduledTasks(current.filter((t) => t.id !== taskId));
}

async function executeDueTask(taskId: string): Promise<void> {
  const tasks = loadScheduledTasks();
  const task = tasks.find((t) => t.id === taskId);
  if (!task || task.status !== 'executing') return;

  const reqId = `exec-${task.id}`;
  const startedMs = Date.now();
  const canonicalActionId = task.canonicalActionId ?? task.nativeCommand;

  try {
    const recoveryResult = await executeWithControlledRecovery({
      safety: {
        actionId: canonicalActionId,
        retryable: true,
        destructive: false,
        requiresApproval: task.approved,
        cancellable: true,
      },
      requestId: reqId,
      maxRetries: 1,
      baseDelayMs: 300,
      execute: async () => {
        const res = await dispatchNativeCommand({
          command: task.nativeCommand,
          params: task.params,
          approved: task.approved,
          requestId: reqId,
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

    const finishedTasks = loadScheduledTasks();
    const isVerified = recoveryResult.ok && recoveryResult.verificationStatus === 'verified';
    const finalStatus: SchedulerTaskState = isVerified
      ? 'verified'
      : recoveryResult.ok
        ? recoveryResult.verificationStatus === 'unconfirmed'
          ? 'unconfirmed'
          : 'executed'
        : 'failed';
    const durationMs = Date.now() - startedMs;

    const updated = finishedTasks.map((t) => {
      if (t.id === taskId) {
        return {
          ...t,
          status: finalStatus,
          executionResult: {
            ok: recoveryResult.ok,
            verified: isVerified,
            verificationStatus: recoveryResult.verificationStatus,
            verificationEvidence: recoveryResult.value?.verificationEvidence,
            durationMs,
            error: recoveryResult.error,
            note: recoveryResult.value?.verificationReason ?? recoveryResult.value?.errorMessage ?? (isVerified ? 'Task verified successfully.' : 'Task executed.'),
          },
          updatedAt: new Date().toISOString(),
        };
      }
      return t;
    });

    saveScheduledTasks(updated);

    try {
      recordExecutionFeedback({
        requestId: reqId,
        canonicalActionId,
        rawCommand: task.rawPrompt,
        sourceKind: 'scheduler',
        stepId: task.id,
        verificationStatus: recoveryResult.verificationStatus,
        errorCode: recoveryResult.error?.errorCode,
        recoveryAttempts: recoveryResult.retryInfo.attempts,
        recoveryStrategies: recoveryResult.retryInfo.history
          .map((h) => h.strategy)
          .filter((s) => s !== 'none'),
        evidence: recoveryResult.value?.verificationEvidence ?? undefined,
        durationMs,
      });
    } catch {
      // Non-fatal feedback error
    }

    recordAuditLog({
      actionType: 'task-executed',
      title: `Executed Scheduled Task: ${task.actionTitle}`,
      target: finalStatus,
      status: isVerified ? 'executed' : 'failed',
      executedBy: 'user',
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const durationMs = Date.now() - startedMs;
    const finishedTasks = loadScheduledTasks();
    const updated = finishedTasks.map((t) => {
      if (t.id === taskId) {
        return {
          ...t,
          status: 'failed' as SchedulerTaskState,
          executionResult: {
            ok: false,
            verified: false,
            verificationStatus: 'failed' as const,
            durationMs,
            note: `Execution exception: ${msg}`,
          },
          updatedAt: new Date().toISOString(),
        };
      }
      return t;
    });
    saveScheduledTasks(updated);

    try {
      recordExecutionFeedback({
        requestId: reqId,
        canonicalActionId,
        rawCommand: task.rawPrompt,
        sourceKind: 'scheduler',
        stepId: task.id,
        verificationStatus: 'failed',
        errorCode: 'EXECUTION_FAILED',
        recoveryAttempts: 1,
        durationMs,
      });
    } catch {
      // Non-fatal feedback error
    }
  }
}
