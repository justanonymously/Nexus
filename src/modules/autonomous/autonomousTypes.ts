/**
 * NEXUS Phase 4.7 — Advanced Autonomous Agent Architecture Types
 *
 * Typed contracts connecting all 7 coordinated roles (Orchestrator, Planner,
 * Researcher, Executor, Verifier, Recovery, Optimizer), reusable WorkflowEngine,
 * Persistent Task Manager, Skill Memory, Adaptive Optimization, and Background
 * Lifecycle Abstraction.
 */

import type { GeminiModelId, MemoryEntry } from '../../core/types';
import type { ModelExecutionPort } from '../intelligence/intelligenceTypes';
import type { VerificationOutcomeState } from '../nmai/verificationEngine';
import type { ExecutionRunSnapshot } from '../planner/executionTypes';
import type {
  PlannerContext,
  TaskPlan,
  TaskPriority,
  TaskToolId,
} from '../planner/taskPlannerTypes';

export type AutonomousRoleId =
  | 'orchestrator'
  | 'planner'
  | 'researcher'
  | 'executor'
  | 'verifier'
  | 'recovery'
  | 'optimizer';

export type AutonomousTaskStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'awaiting_approval'
  | 'interrupted'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type WorkflowNodeKind =
  | 'tool'
  | 'branch'
  | 'checkpoint'
  | 'verification'
  | 'recovery'
  | 'ai-reasoning';

export type WorkflowNodeStatus =
  | 'PENDING'
  | 'READY'
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED'
  | 'SKIPPED'
  | 'CANCELLED';

export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  retryableOnly: boolean;
}

export interface WorkflowNode {
  id: string;
  label: string;
  kind: WorkflowNodeKind;
  assignedRole: AutonomousRoleId;
  requiredTool?: TaskToolId;
  dependencies: string[];
  /** Optional deterministic branch predicate evaluated over blackboard facts */
  conditionKey?: string;
  conditionExpected?: string | boolean | number;
  /** Optional recovery node ID triggered on bounded failure */
  recoveryNodeId?: string;
  requiresApproval?: boolean;
  timeoutMs?: number;
  retryPolicy?: RetryPolicy;
  expectedOutcome: string;
  note?: string;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  version: number;
  nodes: WorkflowNode[];
  defaultTimeoutMs: number;
  defaultRetryPolicy: RetryPolicy;
  sourceSkillId?: string;
}

export interface WorkflowCheckpoint {
  id: string;
  nodeId: string;
  completedNodeIds: string[];
  factsSnapshot: Record<string, string | number | boolean>;
  createdAt: string;
}

export interface WorkflowNodeExecutionRecord {
  nodeId: string;
  label: string;
  kind: WorkflowNodeKind;
  assignedRole: AutonomousRoleId;
  requiredTool?: TaskToolId;
  status: WorkflowNodeStatus;
  attempts: number;
  verified: boolean;
  /** Stage 2 truthful verification state when reported by handler/executor. */
  verificationStatus?: VerificationOutcomeState;
  /** True when execution started/dispatched without verified readback (never auto-repeat). */
  uncertainOutcome?: boolean;
  requiresApproval: boolean;
  approvedAt?: string;
  outputSummary?: string;
  errorCode?: string;
  errorMessage?: string;
  durationMs?: number;
  startedAt?: string;
  finishedAt?: string;
}

export interface AgentMessageEnvelope {
  id: string;
  fromRole: AutonomousRoleId;
  toRole: AutonomousRoleId | 'all';
  messageType: 'plan' | 'context' | 'execute' | 'verify' | 'recover' | 'optimize' | 'approval' | 'halt';
  summary: string;
  payload?: Record<string, string | number | boolean | null>;
  timestamp: string;
}

export interface SharedTaskBlackboard {
  taskId: string;
  objective: string;
  facts: Record<string, string | number | boolean>;
  evidence: string[];
  issues: string[];
  messages: AgentMessageEnvelope[];
  activePlan?: TaskPlan | null;
  executionRun?: ExecutionRunSnapshot | null;
}

export interface SkillContractIO {
  requiredInputs: string[];
  expectedOutputs: string[];
}

export interface SkillExecutionStep {
  id: string;
  label: string;
  requiredTool: TaskToolId;
  dependencies: string[];
  expectedOutcome: string;
  requiresApproval: boolean;
}

export interface ReusableSkillRecord {
  id: string;
  schemaVersion: 1;
  name: string;
  description: string;
  requiredCapabilities: TaskToolId[];
  ioContract: SkillContractIO;
  preconditions: string[];
  steps: SkillExecutionStep[];
  successCriteria: string[];
  knownLimitations: string[];
  verified: true; // Only verified procedures may enter Skill Memory
  requiresApproval: boolean;
  metrics: {
    successCount: number;
    failureCount: number;
    avgDurationMs: number;
    lastVerifiedAt: string;
    lastRunStatus?: 'completed' | 'failed';
  };
  createdAt: string;
  updatedAt: string;
}

export type OptimizationKind =
  | 'redundant-step'
  | 'repeated-failure'
  | 'slow-operation'
  | 'parallel-reordering'
  | 'skill-candidate';

export interface OptimizationInsight {
  id: string;
  kind: OptimizationKind;
  severity: 'info' | 'advisory';
  title: string;
  detail: string;
  targetTool?: TaskToolId;
  suggestion: string;
  advisoryOnly: true; // Never self-modifies source code, permissions, or trust policies
  createdAt: string;
}

export interface BackgroundCapabilityReport {
  platform: 'android-apk' | 'web-pwa';
  foregroundServiceActive: boolean;
  persistentWakeSupported: boolean;
  osRestrictionsSummary: string;
  recoveryMechanism: 'checkpoint-resume' | 'android-foreground-or-alarm-recovery';
  canContinueWhenTerminated: false; // Honest OS limit guarantee
}

export interface PersistentAutonomousTask {
  id: string;
  schemaVersion: 1;
  goal: string;
  priority: TaskPriority;
  status: AutonomousTaskStatus;
  dependencies: string[]; // IDs of prerequisite AutonomousTasks
  workflow: WorkflowDefinition;
  nodeRecords: Record<string, WorkflowNodeExecutionRecord>;
  checkpoints: WorkflowCheckpoint[];
  completedNodeIds: string[];
  blackboard: SharedTaskBlackboard;
  progressPct: number;
  verificationConfidence: number; // 0..1
  verificationPassed: boolean;
  recoveryAttempts: number;
  pendingApprovalNodeId?: string;
  pendingApprovalReason?: string;
  sourceSkillId?: string;
  optimizationApplied?: string[];
  backgroundDeferred?: boolean;
  /** Optional idempotency key to prevent duplicate execution of the same task. */
  idempotencyKey?: string;
  /** Node IDs whose prior execution outcome is uncertain and must not auto-repeat. */
  uncertainNodeIds?: string[];
  /** Task-level execution timeout cap enforced by Stage 8. */
  maxTaskTimeoutMs?: number;
  timedOut?: boolean;
  unconfirmedCount?: number;
  lastRecoveryAt?: string;
  errorSummary?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface EnqueueAutonomousTaskOptions {
  goal: string;
  priority?: TaskPriority;
  dependencies?: string[];
  workflow?: WorkflowDefinition;
  sourceSkillId?: string;
  /** Optional idempotency key to prevent duplicate execution. */
  idempotencyKey?: string;
  /** Optional task-level timeout cap in ms (bounded by Stage 8 limits). */
  maxTaskTimeoutMs?: number;
  /** Node IDs the owner explicitly authorizes retrying despite prior uncertain outcome. */
  allowRetryUncertainNodeIds?: string[];
  model?: GeminiModelId;
  memories?: MemoryEntry[];
  context?: Partial<PlannerContext>;
  preApprovedNodeIds?: string[];
  useSkillMemory?: boolean;
  useOptimizer?: boolean;
  modelPort?: ModelExecutionPort;
  autoStart?: boolean;
  nodeHandlers?: Partial<
    Record<
      TaskToolId,
      (ctx: {
        taskId: string;
        node: WorkflowNode;
        blackboard: SharedTaskBlackboard;
        signal: AbortSignal;
      }) => Promise<{
        ok: boolean;
        verified: boolean;
        verificationStatus?: VerificationOutcomeState;
        outputSummary: string;
        retryable?: boolean;
        errorCode?: string;
      }>
    >
  >;
}

export interface OptimizerRole {
  readonly roleId: 'optimizer';
  analyzeHistory(params: {
    tasks: PersistentAutonomousTask[];
    runs: ExecutionRunSnapshot[];
    skills: ReusableSkillRecord[];
  }): OptimizationInsight[];
  optimizeWorkflow(
    workflow: WorkflowDefinition,
    insights: OptimizationInsight[]
  ): { workflow: WorkflowDefinition; appliedNotes: string[] };
}
