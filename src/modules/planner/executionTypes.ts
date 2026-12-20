/**
 * NEXUS 2.1 — Phase 4.2: Controlled Agent Execution Engine Types
 *
 * Defines strict step lifecycle states, run snapshots, tool execution outputs,
 * approval gates, retry policies, and persistence structures.
 */

import type { GeminiModelId, MemoryEntry } from '../../core/types';
import type { PlannerContext, PlanStep, TaskToolId } from './taskPlannerTypes';
import type { NmaiStructuredError, RetryInfo } from '../nmai/errorRecovery';

export type ExecutionStepState =
  | 'PLANNED'
  | 'READY'
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED'
  | 'SKIPPED'
  | 'CANCELLED';

export type ExecutionRunStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'completed'
  | 'completed_with_errors'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface ToolExecutionResult {
  ok: boolean;
  /** Must be explicitly true AND outputSummary non-empty before marking SUCCESS. */
  verified: boolean;
  /** Explicit 5-state NMAI verification outcome (dispatched/executed/verified/failed/unconfirmed). */
  verificationStatus?: 'dispatched' | 'executed' | 'verified' | 'failed' | 'unconfirmed';
  verificationReason?: string;
  verificationEvidence?: {
    predicateKind: string;
    source: string;
    observedValue: string | number | boolean | null;
    expectedValue: string | number | boolean | null;
    capturedAt?: string;
    attempts?: number;
    elapsedMs?: number;
    note?: string;
  } | null;
  /** Eligible for bounded retry (transient network, timeout, rate limit, 5xx). */
  retryable?: boolean;
  outputSummary: string;
  data?: Record<string, string | number | boolean | null>;
  errorCode?: string;
  errorMessage?: string;
  /** Optional NMAI Stage 3 unified action contract fields. */
  canonicalActionId?: string;
  requestId?: string;
  retryInfo?: RetryInfo;
  structuredError?: NmaiStructuredError;
  timestamps?: {
    startedAt: string;
    finishedAt: string;
    durationMs: number;
  };
}

export interface StepExecutionRecord {
  stepId: string;
  order: number;
  objective: string;
  requiredTool: TaskToolId;
  dependencies: string[];
  state: ExecutionStepState;
  attempts: number;
  maxAttempts: number;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  outputSummary?: string;
  errorCode?: string;
  errorMessage?: string;
  skippedReason?: string;
  requiresApproval: boolean;
  approvedAt?: string;
  verified: boolean;
  signature: string;
  canonicalActionId?: string;
  verificationStatus?: 'dispatched' | 'executed' | 'verified' | 'failed' | 'unconfirmed';
  verificationEvidence?: Record<string, unknown> | null;
  structuredError?: NmaiStructuredError;
  retryInfo?: RetryInfo;
}

export interface ExecutionLogEntry {
  id: string;
  timestamp: string;
  stepId?: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface ExecutionRunSnapshot {
  runId: string;
  planId: string;
  planObjective: string;
  status: ExecutionRunStatus;
  executionMode: 'controlled';
  currentStepIds: string[];
  pendingApprovalStepId?: string;
  pendingApprovalReason?: string;
  stepStates: Record<string, StepExecutionRecord>;
  totalSteps: number;
  completedCount: number;
  failedCount: number;
  skippedCount: number;
  cancelledCount: number;
  progressPct: number;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  errorSummary?: string;
  completedSignatures: string[];
  logs: ExecutionLogEntry[];
}

export interface ToolExecutorContext {
  planId: string;
  runId: string;
  step: PlanStep;
  priorResults: Record<string, StepExecutionRecord>;
  plannerContext: PlannerContext;
  memories: MemoryEntry[];
  model: GeminiModelId;
  signal: AbortSignal;
}

export type ToolExecutorFn = (ctx: ToolExecutorContext) => Promise<ToolExecutionResult>;

export interface StartExecutionOptions {
  maxRetries?: number; // Default 2 (up to 3 total attempts)
  retryDelayMs?: number; // Default 400ms linear backoff
  stepTimeoutMs?: number; // Default 30_000ms
  context?: Partial<PlannerContext>;
  memories?: MemoryEntry[];
  model?: GeminiModelId;
  /** Optional override handlers (used for deterministic unit testing). */
  toolHandlers?: Partial<Record<TaskToolId, ToolExecutorFn>>;
  /** Subscribe to live snapshot updates during this run. */
  onUpdate?: (snapshot: ExecutionRunSnapshot) => void;
  /** Resumed completed signatures to prevent duplicate actions after recovery. */
  alreadyCompletedSignatures?: string[];
  /** Explicit pre-approved step IDs (never auto-bypasses sensitive actions unless caller adds). */
  preApprovedStepIds?: string[];
}
