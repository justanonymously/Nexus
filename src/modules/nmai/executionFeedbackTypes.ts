/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 5
 * Local Execution Feedback & Adaptive Improvement Types
 *
 * STRICT ARCHITECTURAL SEPARATION:
 *   - Phase 5.5 (`src/modules/feedback/`): AI response quality feedback & user preferences.
 *   - NMAI Stage 5 (THIS subsystem): Android automation execution feedback, reliability
 *     trends, selector drift detection, and approval-gated workflow/skill recommendations.
 *
 * IMPORTANT BOUNDARY:
 *   All analytics are deterministic, explainable, and strictly local/offline-first.
 *   This subsystem NEVER trains, fine-tunes, or modifies neural-network model weights.
 */

import type { NmaiErrorCategory, NmaiErrorCode, RecoveryStrategy } from './errorRecovery.ts';
import type { VerificationEvidenceSource, VerificationOutcomeState, VerificationPredicateSpec } from './verificationEngine.ts';
import type { TaskToolId } from '../planner/taskPlannerTypes.ts';

export const NMAI_STAGE5_SCHEMA_VERSION = 1 as const;
export const NMAI_STAGE5_SUBSYSTEM = 'nmai_automation_feedback' as const;

export type ExecutionFeedbackOutcome =
  | 'verified_success'
  | 'verified_failure'
  | 'unconfirmed'
  | 'cancelled'
  | 'recovered_success';

export type ExecutionSourceKind =
  | 'workflow'
  | 'macro'
  | 'agent'
  | 'native_command'
  | 'scheduler'
  | 'manual';

export type SelectorStrategy =
  | 'view_id'
  | 'text'
  | 'coordinates'
  | 'deep_link'
  | 'package'
  | 'unknown';

/**
 * Privacy-safe selector reference. Never stores full screen dumps, password values,
 * raw editable field text, or sensitive UI content.
 */
export interface SelectorReference {
  /** Stable, redacted identifier (e.g. view ID or hashed/redacted label). */
  selectorKey: string;
  strategy: SelectorStrategy;
  targetAppPackage?: string;
  /** Compact structural hash/summary only (never raw node hierarchy). */
  structuralFingerprint?: string;
}

/**
 * Compact, privacy-safe reference to Stage 2 verification evidence.
 * Raw observed values are stripped when sensitive or password-related.
 */
export interface VerificationEvidenceRef {
  predicateKind: VerificationPredicateSpec['kind'] | 'none';
  source: VerificationEvidenceSource;
  status: VerificationOutcomeState;
  capturedAt: string;
  matched: boolean;
  summary?: string;
}

export interface ExecutionFeedbackRecord {
  id: string;
  schemaVersion: typeof NMAI_STAGE5_SCHEMA_VERSION;
  subsystem: typeof NMAI_STAGE5_SUBSYSTEM;
  /** Always false: deterministic automation feedback never trains model weights. */
  isModelWeightTraining: false;
  requestId: string;
  canonicalActionId: string;
  rawCommand?: string;
  sourceKind: ExecutionSourceKind;
  workflowId?: string;
  macroId?: string;
  stepId?: string;
  appPackage?: string;
  appCapabilityTag?: string;
  outcome: ExecutionFeedbackOutcome;
  verificationStatus: VerificationOutcomeState;
  errorCode?: NmaiErrorCode;
  errorCategory?: NmaiErrorCategory;
  recoveryAttempts: number;
  recoveryStrategies: RecoveryStrategy[];
  recovered: boolean;
  evidenceRef?: VerificationEvidenceRef;
  selectorRef?: SelectorReference;
  userCorrection?: string;
  userRating?: 'positive' | 'negative' | 'neutral';
  durationMs: number;
  privacyRedacted: boolean;
  /** Deterministic dedup fingerprint preventing duplicate ingestion. */
  fingerprint: string;
  timestamp: string;
}

export type ReliabilityTrend =
  | 'improving'
  | 'stable'
  | 'degrading'
  | 'insufficient_data';

export interface ActionReliabilityStats {
  canonicalActionId: string;
  appPackage?: string;
  totalRecords: number;
  verifiedSuccessCount: number;
  recoveredSuccessCount: number;
  verifiedFailureCount: number;
  unconfirmedCount: number;
  cancelledCount: number;
  /**
   * Strictly `(verifiedSuccess + recoveredSuccess) / (verifiedSuccess + recoveredSuccess + verifiedFailure)`.
   * Null when zero verified outcomes exist (never fabricates a score).
   */
  verifiedSuccessRate: number | null;
  unconfirmedRate: number;
  avgDurationMs: number;
  repeatedlyFailing: boolean;
  recentTrend: ReliabilityTrend;
  commonErrorCodes: Array<{ code: NmaiErrorCode; count: number }>;
  denominatorNote: string;
  lastTimestamp: string;
}

export type SelectorDriftRecommendation =
  | 'stable'
  | 'reidentify_selector'
  | 'prefer_view_id'
  | 'insufficient_data';

export interface SelectorReliabilityRecord {
  selectorKey: string;
  strategy: SelectorStrategy;
  appPackage?: string;
  canonicalActionId: string;
  successCount: number;
  failureCount: number;
  uiChangedCount: number;
  selectorNotFoundCount: number;
  lastStructuralFingerprint?: string;
  fingerprintChangedCount: number;
  driftDetected: boolean;
  driftReason?: string;
  recommendation: SelectorDriftRecommendation;
  lastSeenAt: string;
}

export interface RecoveryPatternInsight {
  id: string;
  canonicalActionId: string;
  errorCode: NmaiErrorCode;
  strategy: RecoveryStrategy;
  occurrences: number;
  recoveredCount: number;
  failedCount: number;
  recoverySuccessRate: number;
  evidenceRecordIds: string[];
  summary: string;
}

export interface UnreliableStepAlert {
  sourceKind: ExecutionSourceKind;
  containerId: string;
  stepId: string;
  canonicalActionId: string;
  failureCount: number;
  unconfirmedCount: number;
  totalCount: number;
  reason: string;
  evidenceRecordIds: string[];
}

export type AdaptiveRecommendationKind =
  | 'selector_reidentification'
  | 'alternative_procedure'
  | 'recovery_strategy_note'
  | 'unreliable_step_alert'
  | 'workflow_promotion_candidate';

export interface WorkflowRecommendation {
  id: string;
  kind: AdaptiveRecommendationKind;
  title: string;
  summary: string;
  canonicalActionId: string;
  appPackage?: string;
  suggestedAlternativeActionId?: string;
  evidenceRecordIds: string[];
  sampleSize: number;
  calculationBasis: string;
  /** Every recommendation requires explicit user approval before reuse/promotion. */
  approvalRequired: true;
  status: 'pending' | 'approved' | 'dismissed';
  createdAt: string;
}

export interface LearnedProcedureStep {
  id: string;
  label: string;
  requiredTool: TaskToolId;
  canonicalActionId: string;
  dependencies: string[];
  expectedOutcome: string;
  requiresApproval: boolean;
}

export type CandidateApprovalStatus = 'pending_approval' | 'approved_promoted' | 'rejected';

export interface LearnedProcedureCandidate {
  id: string;
  schemaVersion: typeof NMAI_STAGE5_SCHEMA_VERSION;
  name: string;
  description: string;
  sourceWorkflowId?: string;
  sourceMacroId?: string;
  steps: LearnedProcedureStep[];
  successCriteria: string[];
  evidenceRecordIds: string[];
  verifiedSuccessCount: number;
  requiresApproval: boolean;
  status: CandidateApprovalStatus;
  promotedSkillId?: string;
  decisionNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Stage5StorageLimits {
  maxRecords: number;
  maxSelectorRecords: number;
  maxRecommendations: number;
  maxCandidates: number;
  maxTextLength: number;
}

export const DEFAULT_STAGE5_STORAGE_LIMITS: Stage5StorageLimits = {
  maxRecords: 400,
  maxSelectorRecords: 150,
  maxRecommendations: 80,
  maxCandidates: 50,
  maxTextLength: 400,
};

export interface ExecutionFeedbackSnapshot {
  schemaVersion: typeof NMAI_STAGE5_SCHEMA_VERSION;
  subsystem: typeof NMAI_STAGE5_SUBSYSTEM;
  records: ExecutionFeedbackRecord[];
  selectorRecords: SelectorReliabilityRecord[];
  recommendations: WorkflowRecommendation[];
  candidates: LearnedProcedureCandidate[];
  updatedAt: string;
}

export interface Stage5StorageLoadResult {
  snapshot: ExecutionFeedbackSnapshot;
  recoveredFromCorruption: boolean;
  warning?: string;
}
