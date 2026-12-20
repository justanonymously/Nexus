/**
 * NEXUS Phase 5.6 — Dataset Creation & Fine-Tuning Preparation Types
 *
 * Strict architectural separation:
 *   - `feedback_learning` : raw feedback & approved preference rules (Phase 5.5)
 *   - `training_dataset`  : curated, redacted, split training/eval datasets (THIS subsystem)
 *
 * IMPORTANT BOUNDARY:
 *   A dataset pipeline is NOT a fine-tuned model.
 *   This subsystem prepares, cleans, splits, validates, and exports local datasets
 *   plus metadata stubs for future external fine-tuning. It NEVER modifies model
 *   weights, executes training, or uploads datasets to cloud services.
 */

export const DATASET_SCHEMA_VERSION = 1 as const;

export type DatasetPrivacyScope = 'local-only' | 'cloud-authorized';

export type DatasetSplitName = 'train' | 'validation' | 'test';

export type DatasetExampleKind =
  | 'positive'
  | 'correction'
  | 'preferred_answer'
  | 'task_success';

export type DatasetApprovalStatus = 'pending' | 'approved' | 'rejected';

export type EvaluationCategory =
  | 'response_accuracy'
  | 'instruction_following'
  | 'context_relevance'
  | 'task_completion'
  | 'privacy_compliance'
  | 'regression';

export type DatasetExportFormat =
  | 'jsonl_sft'
  | 'jsonl_chat'
  | 'jsonl_dpo'
  | 'json_archive';

export interface DatasetStorageLimits {
  maxDatasets: number;
  maxExamplesPerDataset: number;
  maxTextLength: number;
}

export const DEFAULT_DATASET_STORAGE_LIMITS: DatasetStorageLimits = {
  maxDatasets: 40,
  maxExamplesPerDataset: 2000,
  maxTextLength: 4000,
};

export interface DatasetSplitConfig {
  trainRatio: number;
  validationRatio: number;
  testRatio: number;
  seed: number;
}

export const DEFAULT_DATASET_SPLIT_CONFIG: DatasetSplitConfig = {
  trainRatio: 0.7,
  validationRatio: 0.15,
  testRatio: 0.15,
  seed: 42,
};

export interface DatasetExampleRecord {
  id: string;
  schemaVersion: typeof DATASET_SCHEMA_VERSION;
  knowledgeLayer: 'training_dataset';
  sourceLayer: 'feedback_learning';
  /** Provenance link back to the originating feedback record. */
  sourceFeedbackId: string;
  sourceConversationId?: string;
  sourceResponseId?: string;
  /** Grouping key preventing related examples from leaking across splits. */
  groupKey: string;
  kind: DatasetExampleKind;
  taskType: string;
  providerId?: string;
  modelId?: string;
  inputPrompt: string;
  targetOutput: string;
  rejectedOutput?: string;
  qualityNote?: string;
  redactedFields: string[];
  contentHash: string;
  approvalStatus: DatasetApprovalStatus;
  split?: DatasetSplitName;
  evaluationCategories: EvaluationCategory[];
  privacyScope: DatasetPrivacyScope;
  allowCloudUpload: boolean;
  createdAt: string;
  updatedAt: string;
  decidedAt?: string;
}

export interface DatasetSplitReport {
  seed: number;
  requestedRatios: {
    train: number;
    validation: number;
    test: number;
  };
  counts: {
    train: number;
    validation: number;
    test: number;
  };
  groupCounts: {
    train: number;
    validation: number;
    test: number;
  };
  actualRatios: {
    train: number;
    validation: number;
    test: number;
  };
  leakageDetected: boolean;
  leakageGroupKeys: string[];
  heldOutTestCount: number;
  splitAt: string;
}

export interface DatasetVersionRecord {
  id: string;
  schemaVersion: typeof DATASET_SCHEMA_VERSION;
  knowledgeLayer: 'training_dataset';
  version: string;
  name: string;
  description: string;
  privacyScope: DatasetPrivacyScope;
  allowCloudUpload: boolean;
  examples: DatasetExampleRecord[];
  splitConfig: DatasetSplitConfig;
  splitReport?: DatasetSplitReport;
  checksum: string;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetStats {
  datasetId: string;
  version: string;
  totalExamples: number;
  approvedExamples: number;
  pendingExamples: number;
  rejectedExamples: number;
  byKind: Record<string, number>;
  bySplit: {
    train: number;
    validation: number;
    test: number;
    unassigned: number;
  };
  redactedExampleCount: number;
  uniqueGroups: number;
  checksum: string;
}

export interface DatasetIntegrityReport {
  valid: boolean;
  datasetId: string;
  version: string;
  totalExamples: number;
  approvedCount: number;
  checksumMatch: boolean;
  missingProvenanceIds: string[];
  duplicateHashes: string[];
  malformedExampleIds: string[];
  leakageGroupKeys: string[];
  issues: string[];
}

export interface EvaluationBenchmarkRecord {
  id: string;
  datasetId: string;
  datasetVersion: string;
  sourceExampleId: string;
  sourceFeedbackId: string;
  heldOutOnly: true;
  split: 'test';
  categories: EvaluationCategory[];
  inputPrompt: string;
  referenceOutput: string;
  taskType: string;
}

export interface FineTuningModelVersionMetadata {
  id: string;
  schemaVersion: typeof DATASET_SCHEMA_VERSION;
  baseModelId: string;
  baseModelRuntime: string;
  baseModelFormat: string;
  datasetId: string;
  datasetVersion: string;
  datasetChecksum: string;
  trainingConfig: {
    method: 'lora' | 'qlora' | 'full';
    epochs?: number;
    learningRate?: number;
    batchSize?: number;
    loraRank?: number;
  };
  fineTuningStatus: 'not_started' | 'prepared_local_only' | 'external_required';
  /** Null until an external fine-tuning & conversion pipeline produces a real artifact. */
  modelArtifactRef: string | null;
  evaluationResults: {
    status: 'not_run';
    heldOutTestCount: number;
    note: string;
  };
  /** Always false in Phase 5.6. */
  trainingExecuted: false;
  /** Always false in Phase 5.6: never replaces installed base Gemma weights. */
  autoReplacedBaseModel: false;
  createdAt: string;
}

export type DatasetErrorCode =
  | 'NOT_FOUND'
  | 'DUPLICATE_DATASET'
  | 'DUPLICATE_EXAMPLE'
  | 'INELIGIBLE_CATEGORY'
  | 'APPROVAL_REQUIRED'
  | 'MALFORMED_EXAMPLE'
  | 'MISSING_PROVENANCE'
  | 'SENSITIVE_CONTENT_BLOCKED'
  | 'TEXT_TOO_LONG'
  | 'INVALID_SPLIT_CONFIG'
  | 'NO_APPROVED_EXAMPLES'
  | 'INVALID_ARCHIVE'
  | 'CHECKSUM_MISMATCH'
  | 'MAX_LIMIT_REACHED';

export interface DatasetStoreSnapshot {
  schemaVersion: typeof DATASET_SCHEMA_VERSION;
  datasets: DatasetVersionRecord[];
  modelVersions: FineTuningModelVersionMetadata[];
  updatedAt: string;
}

export interface DatasetStatusSnapshot {
  schemaVersion: typeof DATASET_SCHEMA_VERSION;
  knowledgeLayer: 'training_dataset';
  backend: 'IndexedDB' | 'localStorage' | 'memory';
  datasetCount: number;
  totalExamples: number;
  approvedExamples: number;
  modelVersionMetadataCount: number;
  trainingExecuted: false;
  recoveredFromCorruption: boolean;
}
