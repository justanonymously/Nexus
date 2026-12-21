/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 6
 * Autonomous Intelligence & Decision Optimization Types
 *
 * Pure contracts uniting Stages 1–5:
 *   - Stage 1: DeviceCapabilityProfile, AppCapabilityEntry, WorkflowTemplate
 *   - Stage 2: 5-state VerificationOutcomeState & VerificationEvidence
 *   - Stage 3: Unified Action Registry & NmaiErrorCode / RecoveryStrategy
 *   - Stage 4: TaskPlan / PlannerContext / DAG waves
 *   - Stage 5: ExecutionFeedback, ActionReliabilityStats, SelectorDrift, SkillCandidates
 *
 * STRICT BOUNDARIES:
 *   - Offline-first, deterministic, explainable reasoning only.
 *   - NEVER trains or modifies neural-network model weights.
 *   - NEVER treats `dispatched` or `executed` as verified success.
 *   - NEVER bypasses permissions, approval gates, or unapproved learned procedures.
 */

import type { NmaiErrorCode, RecoveryStrategy } from './errorRecovery.ts';
import type { VerificationEvidence, VerificationOutcomeState } from './verificationEngine.ts';
import type { DeviceCapabilityProfile, WorkflowTemplate } from './nmaiTypes.ts';
import type {
  ClarificationItem,
  PlannerContext,
  TaskPriority,
  TaskToolId,
} from '../planner/taskPlannerTypes.ts';
import type { ReusableSkillRecord } from '../autonomous/autonomousTypes.ts';
import type {
  ActionReliabilityStats,
  SelectorReliabilityRecord,
} from './executionFeedbackTypes.ts';

export const NMAI_STAGE6_SCHEMA_VERSION = 1 as const;
export const NMAI_STAGE6_SUBSYSTEM = 'nmai_autonomous_intelligence' as const;

export type GoalIntentCategory =
  | 'hardware_control'
  | 'app_launch'
  | 'deep_link'
  | 'screen_automation'
  | 'information_retrieval'
  | 'notification_triage'
  | 'scheduling'
  | 'multi_domain'
  | 'unsupported'
  | 'unknown';

export interface GoalEntity {
  kind: 'app' | 'hardware_setting' | 'percentage' | 'url' | 'query' | 'action_target';
  value: string;
  normalized?: string;
  packageName?: string;
}

export interface GoalConstraint {
  kind: 'offline_only' | 'requires_native_apk' | 'requires_permission' | 'requires_approval' | 'destructive' | 'privacy_sensitive' | 'deadline';
  detail: string;
}

export interface GoalSuccessCriterion {
  id: string;
  description: string;
  predicateHint:
    | 'torch_state'
    | 'volume_range'
    | 'brightness_range'
    | 'foreground_package'
    | 'screen_state_changed'
    | 'notification_removed'
    | 'readback_snapshot'
    | 'user_confirmation'
    | 'none';
  requiredForCompletion: boolean;
}

export interface StructuredGoal {
  id: string;
  schemaVersion: typeof NMAI_STAGE6_SCHEMA_VERSION;
  subsystem: typeof NMAI_STAGE6_SUBSYSTEM;
  isModelWeightTraining: false;
  rawRequest: string;
  objective: string;
  intent: GoalIntentCategory;
  priority: TaskPriority;
  priorityReason: string;
  deadlineText?: string;
  deadlineIso?: string;
  entities: GoalEntity[];
  constraints: GoalConstraint[];
  successCriteria: GoalSuccessCriterion[];
  clarificationsNeeded: ClarificationItem[];
  contradictions: Array<{ label: string; suggestion: string }>;
  impossibleActions: string[];
  feasible: boolean;
  infeasibilityReason?: string;
  createdAt: string;
}

export interface DecomposedSubTask {
  id: string;
  order: number;
  parallelGroup: number;
  goalId: string;
  label: string;
  requiredTool: TaskToolId;
  canonicalActionId: string | null;
  dependencies: string[];
  expectedResult: string;
  requiresApproval: boolean;
  destructive: boolean;
  requiresNativeAndroid: boolean;
  requiresNetwork: boolean;
  requiredPermissions: string[];
  matchedSkillId?: string;
  matchedWorkflowTemplateId?: string;
  verificationHint: GoalSuccessCriterion['predicateHint'];
  canRunIndependently: boolean;
  note?: string;
}

export interface CrossWorkflowLink {
  id: string;
  kind: 'shared_prerequisite' | 'resource_conflict_order' | 'priority_order' | 'deduplicated_readonly';
  fromSubTaskId: string;
  toSubTaskId: string;
  resourceKey?: string;
  reason: string;
}

export interface ComposedWorkflowPlan {
  id: string;
  schemaVersion: typeof NMAI_STAGE6_SCHEMA_VERSION;
  goals: StructuredGoal[];
  subTasks: DecomposedSubTask[];
  crossLinks: CrossWorkflowLink[];
  deduplicatedCount: number;
  totalWaves: number;
  matchedSkills: ReusableSkillRecord[];
  matchedTemplates: WorkflowTemplate[];
  blockedReasons: string[];
  requiresUserApproval: boolean;
  createdAt: string;
}

export interface DecisionContext {
  plannerContext: PlannerContext;
  deviceProfile?: DeviceCapabilityProfile;
  /** Optional explicit override of installed packages (otherwise from AppCapabilityRegistry). */
  installedPackages?: Record<string, boolean>;
  /** Optional Stage 5 overrides for deterministic pure testing. */
  reliabilityStats?: ActionReliabilityStats[];
  driftedSelectors?: SelectorReliabilityRecord[];
  selectorKey?: string;
  appPackage?: string;
  /** Minimum Stage 5 verified success rate before caution/approval kicks in. */
  minSafeConfidence?: number;
  /** Current Stage 2 verification state when assessing post-step outcome. */
  currentVerificationState?: VerificationOutcomeState;
  /** True only when user explicitly approved the specific action/step. */
  userApproved?: boolean;
}

export interface ActionCandidate {
  id: string;
  canonicalActionId: string;
  requiredTool?: TaskToolId;
  label: string;
  selectorKey?: string;
  selectorStrategy?: 'view_id' | 'text' | 'coordinates' | 'deep_link' | 'package' | 'unknown';
  appPackage?: string;
  /** If sourced from Phase 4.7 Skill Memory, MUST have verified===true. */
  sourceSkillId?: string;
  /** If sourced from a Stage 5 candidate, MUST be blocked unless approved_promoted. */
  sourceCandidateId?: string;
  requiresApproval?: boolean;
  destructive?: boolean;
  params?: Record<string, unknown>;
}

export interface CandidateScoreBreakdown {
  evidenceSampleSize: number;
  verifiedSuccessRate: number | null;
  driftPenalty: number;
  skillBonus: number;
  environmentPenalty: number;
  recoveryAdjustment: number;
  basis: string;
}

export type DecisionPolicyOutcome =
  | 'proceed'
  | 'proceed_with_caution'
  | 'require_approval'
  | 'request_clarification'
  | 'fallback_alternative'
  | 'blocked';

export interface EvaluatedActionCandidate {
  candidate: ActionCandidate;
  eligible: boolean;
  /**
   * Deterministic confidence in [0, 1], or `null` when zero verified evidence exists.
   * Never fabricates a confidence score without real evidence.
   */
  confidence: number | null;
  confidenceLabel: 'high' | 'moderate' | 'low' | 'insufficient_evidence';
  requiresApproval: boolean;
  blockedReasons: string[];
  cautionNotes: string[];
  breakdown: CandidateScoreBreakdown;
}

export interface DecisionResult {
  outcome: DecisionPolicyOutcome;
  selected: EvaluatedActionCandidate | null;
  alternatives: EvaluatedActionCandidate[];
  reason: string;
  approvalRequired: boolean;
  verificationNote: string;
  isModelWeightTraining: false;
  decidedAt: string;
}

export type VerificationAwareDecision =
  | 'verified_complete'
  | 'unconfirmed_hold'
  | 'failed_replan'
  | 'cancelled_stop';

export type ReplanTriggerReason =
  | 'selector_drift'
  | 'action_failed'
  | 'app_unavailable'
  | 'offline_mode'
  | 'verification_unconfirmed'
  | 'timeout_transient'
  | 'permission_blocked'
  | 'cancelled'
  | 'approval_denied';

export interface ReplanProposal {
  shouldReplan: boolean;
  trigger: ReplanTriggerReason;
  action:
    | 'substitute_action'
    | 'retry_with_strategy'
    | 'defer_online_step'
    | 'request_reidentify_selector'
    | 'request_user_action'
    | 'halt';
  replacementSubTask?: DecomposedSubTask;
  recoveryStrategy: RecoveryStrategy;
  remainingSubTaskIds: string[];
  approvalRequired: boolean;
  reason: string;
  replanAttempt: number;
  maxReplans: number;
}

export type ControlledGoalFinalStatus =
  | 'completed_verified'
  | 'completed_with_unconfirmed'
  | 'awaiting_approval'
  | 'needs_clarification'
  | 'replanned_failed'
  | 'failed'
  | 'blocked'
  | 'cancelled';

export interface SubTaskExecutionOutcome {
  subTaskId: string;
  canonicalActionId: string | null;
  verificationStatus: VerificationOutcomeState;
  verified: boolean;
  ok: boolean;
  cancelled?: boolean;
  errorCode?: NmaiErrorCode;
  errorMessage?: string;
  evidence?: VerificationEvidence | null;
  recoveryAttempts?: number;
  recoveryStrategies?: RecoveryStrategy[];
  durationMs?: number;
}

export interface AutonomousDecisionTrace {
  step: number;
  stage: 'goal_parse' | 'decompose' | 'decide' | 'approval_gate' | 'execute' | 'verify' | 'replan' | 'complete';
  subTaskId?: string;
  summary: string;
  outcome: string;
  timestamp: string;
}

export interface ControlledGoalExecutionResult {
  runId: string;
  schemaVersion: typeof NMAI_STAGE6_SCHEMA_VERSION;
  subsystem: typeof NMAI_STAGE6_SUBSYSTEM;
  isModelWeightTraining: false;
  status: ControlledGoalFinalStatus;
  /** Strictly true ONLY when every required sub-task has Stage 2 verificationStatus === 'verified'. */
  allRequiredVerified: boolean;
  plan: ComposedWorkflowPlan;
  decisions: Record<string, DecisionResult>;
  stepOutcomes: SubTaskExecutionOutcome[];
  replans: ReplanProposal[];
  traces: AutonomousDecisionTrace[];
  pendingApprovalSubTaskId?: string;
  summary: string;
  startedAt: string;
  finishedAt: string;
}
