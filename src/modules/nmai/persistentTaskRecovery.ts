/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 8
 * Persistent Task Recovery, Validation, Limits & Audit Helpers
 *
 * Additive companion to the existing Phase 4.7 `autonomousAgentManager.ts`
 * (NO duplicate task manager or second queue).
 *
 * Provides:
 *   - Strict schema validation & corruption quarantine for persisted tasks
 *   - Dependency cycle / self-dependency validation
 *   - Uncertain-outcome classification (never auto-repeat uncertain actions)
 *   - Idempotency / duplicate-execution prevention
 *   - Configurable resource & timeout limits
 *   - Privacy-redacted persistent task history & audit log ring buffer
 */

import type { PersistentAutonomousTask, WorkflowNodeExecutionRecord } from '../autonomous/autonomousTypes';
import { sanitizeFeedbackText } from './executionFeedbackStore';
import type { VerificationOutcomeState } from './verificationEngine';

export const NMAI_STAGE8_SCHEMA_VERSION = 1 as const;
export const NMAI_STAGE8_SUBSYSTEM = 'nmai_persistent_tasks' as const;
export const NMAI_STAGE8_HISTORY_KEY = 'nexus_nmai_stage8_history_v1';
export const NMAI_STAGE8_QUARANTINE_KEY = 'nexus_nmai_stage8_quarantine_v1';

export interface Stage8ResourceLimits {
  maxStoredTasks: number;
  maxQueueSize: number;
  maxConcurrentTasks: number;
  maxCheckpointsPerTask: number;
  defaultTaskTimeoutMs: number;
  maxTaskTimeoutMs: number;
  maxAuditEntries: number;
}

export const DEFAULT_STAGE8_LIMITS: Stage8ResourceLimits = {
  maxStoredTasks: 40,
  maxQueueSize: 25,
  maxConcurrentTasks: 3,
  maxCheckpointsPerTask: 30,
  defaultTaskTimeoutMs: 5 * 60 * 1000, // 5 minutes
  maxTaskTimeoutMs: 30 * 60 * 1000, // 30 minutes
  maxAuditEntries: 120,
};

export interface PersistedTaskParseResult {
  tasks: PersistentAutonomousTask[];
  corrupted: boolean;
  corruptedCount: number;
  errorMessage?: string;
}

export interface QuarantinedPayloadRecord {
  quarantinedAt: string;
  reason: string;
  byteLength: number;
  preview: string; // privacy-redacted truncated preview
}

export interface TaskRecoveryReport {
  timestamp: string;
  recoveredTaskIds: string[];
  uncertainNodesFlagged: number;
  corruptedPayloadDetected: boolean;
  corruptedEntriesDropped: number;
  quarantineReason?: string;
}

export type TaskAuditEventKind =
  | 'enqueued'
  | 'duplicate_blocked'
  | 'started'
  | 'paused'
  | 'resumed'
  | 'cancelled'
  | 'timed_out'
  | 'interrupted'
  | 'recovered'
  | 'uncertain_blocked'
  | 'completed_verified'
  | 'completed_unconfirmed'
  | 'failed'
  | 'dependency_rejected'
  | 'limit_rejected'
  | 'corruption_quarantined'
  | 'background_suspended';

export interface TaskAuditEntry {
  id: string;
  schemaVersion: typeof NMAI_STAGE8_SCHEMA_VERSION;
  subsystem: typeof NMAI_STAGE8_SUBSYSTEM;
  taskId: string;
  event: TaskAuditEventKind;
  summary: string;
  verificationStatus?: VerificationOutcomeState;
  metadata?: Record<string, string | number | boolean>;
  timestamp: string;
}

const VALID_STATUSES = new Set([
  'queued',
  'running',
  'paused',
  'awaiting_approval',
  'interrupted',
  'completed',
  'failed',
  'cancelled',
]);

const VALID_PRIORITIES = new Set(['critical', 'high', 'normal', 'low']);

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

function isValidTaskShape(candidate: unknown): candidate is PersistentAutonomousTask {
  if (!candidate || typeof candidate !== 'object') return false;
  const t = candidate as Partial<PersistentAutonomousTask>;
  if (typeof t.id !== 'string' || t.id.trim().length === 0) return false;
  if (typeof t.goal !== 'string') return false;
  if (typeof t.status !== 'string' || !VALID_STATUSES.has(t.status)) return false;
  if (typeof t.priority !== 'string' || !VALID_PRIORITIES.has(t.priority)) return false;
  if (!Array.isArray(t.dependencies)) return false;
  if (!Array.isArray(t.completedNodeIds)) return false;
  if (!Array.isArray(t.checkpoints)) return false;
  if (!t.workflow || typeof t.workflow !== 'object' || !Array.isArray(t.workflow.nodes)) return false;
  if (!t.nodeRecords || typeof t.nodeRecords !== 'object') return false;
  if (!t.blackboard || typeof t.blackboard !== 'object') return false;
  return true;
}

/**
 * Parses and strictly validates persisted autonomous tasks JSON.
 * Never throws; surfaces corruption clearly so callers can quarantine the bad payload.
 */
export function parseAndValidatePersistedTasks(
  raw: string | null,
  maxStoredTasks = DEFAULT_STAGE8_LIMITS.maxStoredTasks
): PersistedTaskParseResult {
  if (!raw) {
    return { tasks: [], corrupted: false, corruptedCount: 0 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      tasks: [],
      corrupted: true,
      corruptedCount: 1,
      errorMessage: err instanceof Error ? `Corrupt JSON: ${err.message}` : 'Corrupt task storage JSON.',
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      tasks: [],
      corrupted: true,
      corruptedCount: 1,
      errorMessage: 'Persisted autonomous task store is not an array.',
    };
  }

  const valid: PersistentAutonomousTask[] = [];
  let dropped = 0;
  for (const item of parsed) {
    if (isValidTaskShape(item)) {
      valid.push(item);
    } else {
      dropped += 1;
    }
  }

  return {
    tasks: valid.slice(0, maxStoredTasks),
    corrupted: dropped > 0,
    corruptedCount: dropped,
    errorMessage: dropped > 0 ? `Dropped ${dropped} malformed task record(s) during validation.` : undefined,
  };
}

export function quarantineCorruptedPayload(raw: string, reason: string): QuarantinedPayloadRecord | null {
  const safePreview = sanitizeFeedbackText(raw.slice(0, 240), 240).text ?? '[redacted]';
  const record: QuarantinedPayloadRecord = {
    quarantinedAt: nowIso(),
    reason: sanitizeFeedbackText(reason, 180).text ?? 'Corrupted storage payload.',
    byteLength: raw.length,
    preview: safePreview,
  };
  if (hasStorage()) {
    try {
      window.localStorage.setItem(NMAI_STAGE8_QUARANTINE_KEY, JSON.stringify(record));
    } catch {
      // Ignore quota errors
    }
  }
  return record;
}

export function getLastQuarantinedSnapshot(): QuarantinedPayloadRecord | null {
  if (!hasStorage()) return null;
  try {
    const raw = window.localStorage.getItem(NMAI_STAGE8_QUARANTINE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as QuarantinedPayloadRecord;
  } catch {
    return null;
  }
}

export function clearQuarantine(): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.removeItem(NMAI_STAGE8_QUARANTINE_KEY);
  } catch {
    // Ignore
  }
}

/**
 * Classifies whether a workflow node's previous execution outcome is uncertain
 * and must NEVER be automatically repeated without explicit owner confirmation.
 */
export function isUncertainNodeOutcome(rec: WorkflowNodeExecutionRecord | undefined): boolean {
  if (!rec) return false;
  if (rec.uncertainOutcome === true) return true;
  if (
    rec.verificationStatus === 'dispatched' ||
    rec.verificationStatus === 'executed' ||
    rec.verificationStatus === 'unconfirmed'
  ) {
    return true;
  }
  return false;
}

/**
 * Validates task dependencies against self-dependencies, unknown warnings, and circular cycles.
 */
export function validateTaskDependencies(
  taskId: string,
  dependencies: string[],
  existingTasks: PersistentAutonomousTask[]
): { valid: boolean; error?: string; missingIds: string[] } {
  const uniqueDeps = Array.from(new Set(dependencies.filter((d) => typeof d === 'string' && d.trim().length > 0)));
  if (uniqueDeps.includes(taskId)) {
    return { valid: false, error: `Task "${taskId}" cannot depend on itself.`, missingIds: [] };
  }

  const byId = new Map(existingTasks.map((t) => [t.id, t]));
  const missingIds = uniqueDeps.filter((id) => !byId.has(id));

  // Build adjacency map including the candidate task
  const adj = new Map<string, string[]>();
  for (const t of existingTasks) {
    adj.set(t.id, [...t.dependencies]);
  }
  adj.set(taskId, uniqueDeps);

  // Detect any cycle reachable from taskId
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const hasCycle = (nodeId: string): boolean => {
    if (visiting.has(nodeId)) return true;
    if (visited.has(nodeId)) return false;
    visiting.add(nodeId);
    for (const dep of adj.get(nodeId) ?? []) {
      if (hasCycle(dep)) return true;
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
    return false;
  };

  if (hasCycle(taskId)) {
    return {
      valid: false,
      error: `Circular task dependency detected involving "${taskId}".`,
      missingIds,
    };
  }

  return { valid: true, missingIds };
}

/**
 * Duplicate execution guard: prevents re-enqueueing/running a task whose
 * idempotencyKey matches an active, queued, interrupted-with-uncertain-outcome,
 * or already completed task.
 */
export function findDuplicateByIdempotencyKey(
  idempotencyKey: string | undefined,
  existingTasks: PersistentAutonomousTask[]
): PersistentAutonomousTask | null {
  if (!idempotencyKey || !idempotencyKey.trim()) return null;
  const key = idempotencyKey.trim();
  return (
    existingTasks.find(
      (t) =>
        t.idempotencyKey === key &&
        t.status !== 'cancelled' &&
        t.status !== 'failed'
    ) ?? null
  );
}

/**
 * Normalizes and bounds a requested task timeout within configured Stage 8 resource limits.
 */
export function resolveBoundedTaskTimeoutMs(
  requestedMs: number | undefined,
  limits: Stage8ResourceLimits = DEFAULT_STAGE8_LIMITS
): number {
  if (typeof requestedMs !== 'number' || !Number.isFinite(requestedMs) || requestedMs <= 0) {
    return limits.defaultTaskTimeoutMs;
  }
  return Math.max(50, Math.min(limits.maxTaskTimeoutMs, Math.round(requestedMs)));
}

/**
 * Privacy-redacted persistent audit history ring buffer (Stage 8).
 */
export function loadTaskAuditHistory(
  maxEntries = DEFAULT_STAGE8_LIMITS.maxAuditEntries
): TaskAuditEntry[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(NMAI_STAGE8_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as TaskAuditEntry[]).slice(0, maxEntries);
  } catch {
    return [];
  }
}

export function recordTaskAuditEvent(params: {
  taskId: string;
  event: TaskAuditEventKind;
  summary: string;
  verificationStatus?: VerificationOutcomeState;
  metadata?: Record<string, string | number | boolean>;
}): TaskAuditEntry {
  const safeSummary = sanitizeFeedbackText(params.summary, 240).text ?? params.event;
  const entry: TaskAuditEntry = {
    id: `s8aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    schemaVersion: NMAI_STAGE8_SCHEMA_VERSION,
    subsystem: NMAI_STAGE8_SUBSYSTEM,
    taskId: params.taskId,
    event: params.event,
    summary: safeSummary,
    verificationStatus: params.verificationStatus,
    metadata: params.metadata,
    timestamp: nowIso(),
  };

  if (hasStorage()) {
    try {
      const existing = loadTaskAuditHistory();
      const next = [entry, ...existing].slice(0, DEFAULT_STAGE8_LIMITS.maxAuditEntries);
      window.localStorage.setItem(NMAI_STAGE8_HISTORY_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return entry;
}

export function clearTaskAuditHistory(): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.removeItem(NMAI_STAGE8_HISTORY_KEY);
  } catch {
    // Ignore
  }
}
