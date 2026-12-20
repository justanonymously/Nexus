/**
 * NEXUS Phase 5.7 — AI Evaluation, Versioning & Rollback Types
 *
 * Core Principles:
 *   - Never invent evaluation scores: unmeasurable metrics use `status: 'unavailable'`, `score: null`.
 *   - Never auto-promote candidates or silently replace the active stable model.
 *   - Rollback restores model selection and configuration ONLY (never claims to reverse model weights).
 *   - Performance monitoring never stores raw private prompts or API credentials.
 */

import type { FineTuningModelVersionMetadata } from '../dataset/datasetTypes.ts';
import type { ProviderId } from '../ai/providers/providerTypes.ts';

export const EVAL_SCHEMA_VERSION = 1 as const;

export type EvaluationMetricId =
  | 'response_relevance'
  | 'factual_accuracy'
  | 'instruction_following'
  | 'context_relevance'
  | 'task_completion'
  | 'response_consistency'
  | 'privacy_compliance'
  | 'failure_handling';

export type MetricMeasurementStatus = 'measured' | 'unavailable';

export interface EvaluationMetricResult {
  metric: EvaluationMetricId;
  status: MetricMeasurementStatus;
  /** Value in [0..1] when measured, strictly null when unavailable. */
  score: number | null;
  comparableUnit: 'ratio_0_1';
  sampleCount: number;
  evidence: string;
  failureReason?: string;
}

export interface InstructionConstraint {
  mustInclude?: string[];
  mustExclude?: string[];
  maxChars?: number;
  requireJson?: boolean;
  requireBullets?: boolean;
  requireNumberedSteps?: boolean;
}

export interface EvaluationCaseInput {
  id: string;
  sourceExampleId?: string;
  sourceFeedbackId?: string;
  heldOutOnly?: boolean;
  prompt: string;
  referenceOutput?: string;
  contextText?: string;
  constraints?: InstructionConstraint;
  /** Observed/recorded model output (or null when a failure occurred). */
  actualOutput?: string | null;
  /** Optional repeated outputs for consistency evaluation. */
  repeatedOutputs?: string[];
  /** Explicit verified task completion outcome if applicable. */
  taskCompleted?: boolean;
  /** Marks cases designed to test graceful failure handling. */
  expectErrorHandling?: boolean;
  /** Structured error code/message returned when an execution failed. */
  errorResponse?: string;
  latencyMs?: number;
  tokensGenerated?: number;
  failed?: boolean;
}

export interface EvaluationCaseOutcome {
  caseId: string;
  failed: boolean;
  latencyMs?: number;
  tokensPerSecond?: number;
  metricFlags: Partial<Record<EvaluationMetricId, number | null>>;
  notes: string[];
}

export interface EvaluationGateConfig {
  requirePrivacyCompliance: boolean;
  minPrivacyScore: number;
  minMeasuredMetrics: number;
  minRelevanceScore?: number;
  minFactualAccuracyScore?: number;
  minInstructionFollowingScore?: number;
  maxFailureRate: number;
}

export const DEFAULT_EVALUATION_GATE_CONFIG: EvaluationGateConfig = {
  requirePrivacyCompliance: true,
  minPrivacyScore: 1.0,
  minMeasuredMetrics: 2,
  minRelevanceScore: 0.25,
  minInstructionFollowingScore: 0.6,
  maxFailureRate: 0.25,
};

export interface EvaluationGateResult {
  passed: boolean;
  reasons: string[];
  checkedConfig: EvaluationGateConfig;
}

export type EvaluationRunSource = 'live_provider' | 'pre_recorded_outputs' | 'unavailable';

export interface EvaluationRunResult {
  id: string;
  schemaVersion: typeof EVAL_SCHEMA_VERSION;
  modelVersionId: string;
  modelId: string;
  providerId: ProviderId;
  datasetId: string;
  datasetVersion: string;
  datasetChecksum?: string;
  isHeldOutTestSet: boolean;
  seed: number;
  source: EvaluationRunSource;
  caseCount: number;
  completedCount: number;
  failedCount: number;
  failureRate: number;
  avgLatencyMs: number | null;
  avgTokensPerSecond: number | null;
  metrics: EvaluationMetricResult[];
  caseOutcomes: EvaluationCaseOutcome[];
  gateResult: EvaluationGateResult;
  executedAt: string;
}

export type ModelVersionStatus =
  | 'candidate'
  | 'evaluating'
  | 'approved'
  | 'active'
  | 'rejected'
  | 'retired'
  | 'rollback';

export type ModelApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface ModelCompatibilityInfo {
  compatible: boolean;
  runtime: string;
  requiredAbi?: string;
  supportsOffline: boolean;
  supportsLocalPrivacy: boolean;
  issues: string[];
}

export interface ModelConfigSnapshot {
  providerId: ProviderId;
  modelId: string;
  routingMode?: 'local-only' | 'cloud-only' | 'intelligent' | 'manual';
  backend?: 'cpu' | 'gpu' | 'cloud';
  contextWindowTokens?: number | null;
}

export interface ModelVersionEntry {
  id: string;
  schemaVersion: typeof EVAL_SCHEMA_VERSION;
  providerId: ProviderId;
  modelId: string;
  displayName: string;
  baseModelRef: string;
  modelArtifactRef: string | null;
  datasetVersion: string | null;
  datasetChecksum: string | null;
  trainingConfig: FineTuningModelVersionMetadata['trainingConfig'] | null;
  evaluationRunIds: string[];
  latestGatePassed: boolean | null;
  compatibility: ModelCompatibilityInfo;
  deploymentStatus: ModelVersionStatus;
  approvalStatus: ModelApprovalStatus;
  configSnapshot: ModelConfigSnapshot;
  auditReason?: string;
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
  promotedAt?: string;
  retiredAt?: string;
}

export type ModelAuditAction =
  | 'register'
  | 'evaluate'
  | 'approve'
  | 'reject'
  | 'promote'
  | 'rollback'
  | 'rollback_failed'
  | 'retire';

export interface ModelAuditEvent {
  id: string;
  timestamp: string;
  action: ModelAuditAction;
  modelVersionId: string;
  previousActiveVersionId?: string | null;
  actor: 'user' | 'system_gate';
  reason: string;
  success: boolean;
}

export interface MetricComparisonRow {
  metric: EvaluationMetricId;
  comparable: boolean;
  unit: 'ratio_0_1';
  reason?: string;
  valuesByVersionId: Record<string, number | null>;
}

export interface ModelComparisonReport {
  comparedVersionIds: string[];
  comparableMetrics: MetricComparisonRow[];
  nonComparableMetrics: MetricComparisonRow[];
  operational: Record<
    string,
    {
      modelId: string;
      providerId: ProviderId;
      deploymentStatus: ModelVersionStatus;
      avgLatencyMs: number | null;
      avgTokensPerSecond: number | null;
      memoryMb: number | null;
      failureRate: number | null;
      offlineAvailable: boolean;
      privacyCompatible: boolean;
    }
  >;
  generatedAt: string;
}

export type PerformanceEventKind =
  | 'response_latency'
  | 'inference_failure'
  | 'provider_availability'
  | 'memory_usage'
  | 'model_load_failure'
  | 'local_inference_status'
  | 'cloud_request_failure';

export interface PerformanceSample {
  id: string;
  timestamp: string;
  kind: PerformanceEventKind;
  providerId: ProviderId;
  modelId: string;
  latencyMs?: number;
  tokensPerSecond?: number;
  memoryMb?: number;
  available?: boolean;
  statusCode?: string;
  localStatus?: string;
  /** Strictly redacted short error code/note; never stores raw prompts or credentials. */
  note?: string;
}

export interface PerformanceSummary {
  providerId?: ProviderId;
  modelId?: string;
  totalSamples: number;
  latencySamples: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  maxLatencyMs: number | null;
  avgTokensPerSecond: number | null;
  inferenceFailures: number;
  modelLoadFailures: number;
  cloudRequestFailures: number;
  failureRate: number | null;
  latestMemoryMb: number | null;
  latestProviderAvailable: boolean | null;
  latestLocalStatus: string | null;
}

export interface VersionRegistrySnapshot {
  schemaVersion: typeof EVAL_SCHEMA_VERSION;
  versions: ModelVersionEntry[];
  evaluationRuns: EvaluationRunResult[];
  auditTrail: ModelAuditEvent[];
  activeVersionId: string | null;
  lastStableVersionId: string | null;
  updatedAt: string;
}

export interface VersionRegistryStatus {
  schemaVersion: typeof EVAL_SCHEMA_VERSION;
  backend: 'IndexedDB' | 'localStorage' | 'memory';
  versionCount: number;
  evaluationRunCount: number;
  auditEventCount: number;
  activeVersionId: string | null;
  lastStableVersionId: string | null;
  recoveredFromCorruption: boolean;
}

export type VersionRegistryErrorCode =
  | 'NOT_FOUND'
  | 'DUPLICATE_VERSION'
  | 'INVALID_METADATA'
  | 'INCOMPATIBLE_MODEL'
  | 'EVALUATION_REQUIRED'
  | 'EVALUATION_GATE_FAILED'
  | 'APPROVAL_REQUIRED'
  | 'PROMOTION_FAILED'
  | 'ROLLBACK_NOT_ALLOWED'
  | 'ROLLBACK_FAILED';
