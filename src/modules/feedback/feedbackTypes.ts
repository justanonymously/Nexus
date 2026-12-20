/**
 * NEXUS Phase 5.5 — Feedback-Based Learning Types
 *
 * Strict architectural separation:
 *   - `conversation`      : chat transcripts (conversationStore.ts)
 *   - `memory_vault`      : curated user facts/preferences (memoryService.ts)
 *   - `rag_document`      : ingested external/local documents (ragService.ts)
 *   - `feedback_learning` : structured feedback & approved preferences (THIS subsystem)
 *
 * IMPORTANT BOUNDARY:
 *   This subsystem performs structured preference adaptation ONLY.
 *   It NEVER modifies, fine-tunes, or trains neural-network model weights.
 */

export const FEEDBACK_SCHEMA_VERSION = 1 as const;

export type FeedbackPrivacyScope = 'local-only' | 'cloud-authorized';

export type FeedbackCategory =
  | 'positive'
  | 'negative'
  | 'correction'
  | 'preferred_answer'
  | 'task_success'
  | 'task_failure';

export type FeedbackValue =
  | 'thumbs_up'
  | 'thumbs_down'
  | 'corrected'
  | 'preferred'
  | 'success'
  | 'failure'
  | 1
  | -1;

export type FeedbackQualityTag =
  | 'too_verbose'
  | 'too_brief'
  | 'inaccurate'
  | 'off_topic'
  | 'tone_mismatch'
  | 'incomplete_steps'
  | 'formatting_issue'
  | 'tool_failure'
  | 'helpful'
  | 'accurate'
  | 'well_structured'
  | 'other';

export type FeedbackTaskType =
  | 'chat'
  | 'coding'
  | 'summary'
  | 'planning'
  | 'automation'
  | 'rag'
  | 'other';

export type FeedbackProviderRef = 'gemini' | 'local-gemma' | 'other';

export interface FeedbackStorageLimits {
  maxRecords: number;
  maxRecommendations: number;
  maxApprovedPreferences: number;
  maxTextLength: number;
}

export const DEFAULT_FEEDBACK_STORAGE_LIMITS: FeedbackStorageLimits = {
  maxRecords: 500,
  maxRecommendations: 100,
  maxApprovedPreferences: 50,
  maxTextLength: 2000,
};

export interface FeedbackRecord {
  id: string;
  schemaVersion: typeof FEEDBACK_SCHEMA_VERSION;
  knowledgeLayer: 'feedback_learning';
  /** Always false: feedback storage never trains or modifies model weights. */
  isModelTraining: false;
  createdAt: string;
  updatedAt: string;
  /** Minimal reference IDs only; never duplicates full conversation history. */
  conversationId?: string;
  responseId?: string;
  taskType: FeedbackTaskType;
  category: FeedbackCategory;
  value: FeedbackValue;
  qualityTags: FeedbackQualityTag[];
  explanation?: string;
  correction?: string;
  preferredAnswer?: string;
  providerId?: FeedbackProviderRef;
  modelId?: string;
  fingerprint: string;
  privacyScope: FeedbackPrivacyScope;
  allowCloudUpload: boolean;
  redactedFields: string[];
}

export interface FeedbackInput {
  conversationId?: string;
  responseId?: string;
  taskType?: FeedbackTaskType;
  category: FeedbackCategory;
  value: FeedbackValue;
  qualityTags?: FeedbackQualityTag[];
  explanation?: string;
  correction?: string;
  preferredAnswer?: string;
  providerId?: FeedbackProviderRef;
  modelId?: string;
  privacyScope?: FeedbackPrivacyScope;
  allowCloudUpload?: boolean;
}

export type FeedbackErrorCode =
  | 'LEARNING_DISABLED'
  | 'INVALID_CATEGORY'
  | 'INVALID_VALUE'
  | 'VALUE_CATEGORY_MISMATCH'
  | 'MISSING_CORRECTION'
  | 'MISSING_PREFERRED_ANSWER'
  | 'TEXT_TOO_LONG'
  | 'SENSITIVE_CONTENT_BLOCKED'
  | 'DUPLICATE_FEEDBACK'
  | 'MAX_RECORDS_REACHED'
  | 'NOT_FOUND';

export interface FeedbackRecordFilter {
  categories?: FeedbackCategory[];
  providerId?: FeedbackProviderRef;
  taskType?: FeedbackTaskType;
  conversationId?: string;
  responseId?: string;
  privacyScope?: FeedbackPrivacyScope;
}

export type RecommendationKind = 'preference' | 'quality_alert' | 'task_pattern';
export type RecommendationStatus = 'pending' | 'approved' | 'rejected';

export interface PreferenceRecommendation {
  id: string;
  schemaVersion: typeof FEEDBACK_SCHEMA_VERSION;
  knowledgeLayer: 'feedback_learning';
  isModelTraining: false;
  key: string;
  title: string;
  summary: string;
  proposedValue: string;
  kind: RecommendationKind;
  status: RecommendationStatus;
  confidence: number;
  supportingFeedbackIds: string[];
  evidenceCount: number;
  contradictingCount: number;
  evidenceSummary: string;
  providerBreakdown: Record<string, number>;
  createdAt: string;
  updatedAt: string;
  decidedAt?: string;
}

export interface ApprovedUserPreference {
  id: string;
  schemaVersion: typeof FEEDBACK_SCHEMA_VERSION;
  knowledgeLayer: 'feedback_learning';
  isModelTraining: false;
  key: string;
  title: string;
  value: string;
  sourceRecommendationId: string;
  supportingFeedbackIds: string[];
  evidenceCount: number;
  approvedAt: string;
  updatedAt: string;
  active: boolean;
}

export interface TaskOutcomeSummary {
  taskType: FeedbackTaskType;
  total: number;
  successCount: number;
  failureCount: number;
  successRate: number;
  byProvider: Record<string, { success: number; failure: number }>;
}

export interface QualityIssueSummary {
  tag: FeedbackQualityTag;
  count: number;
  affectedProviders: Record<string, number>;
  feedbackIds: string[];
  isRecurring: boolean;
}

export interface LearningAnalysisResult {
  learningEnabled: boolean;
  isModelTraining: false;
  totalAnalyzed: number;
  minEvidenceThreshold: number;
  recommendations: PreferenceRecommendation[];
  recurringIssues: QualityIssueSummary[];
  taskOutcomes: TaskOutcomeSummary[];
}

export interface FeedbackStoreSnapshot {
  schemaVersion: typeof FEEDBACK_SCHEMA_VERSION;
  enabled: boolean;
  records: FeedbackRecord[];
  recommendations: PreferenceRecommendation[];
  approvedPreferences: ApprovedUserPreference[];
  updatedAt: string;
}

export interface FeedbackStorageUsage {
  recordCount: number;
  recommendationCount: number;
  approvedPreferenceCount: number;
  estimatedBytes: number;
}

export interface FeedbackStatusSnapshot {
  enabled: boolean;
  schemaVersion: typeof FEEDBACK_SCHEMA_VERSION;
  knowledgeLayer: 'feedback_learning';
  isModelTraining: false;
  backend: 'IndexedDB' | 'localStorage' | 'memory';
  storage: FeedbackStorageUsage;
  pendingRecommendations: number;
  approvedRecommendations: number;
  activePreferences: number;
  recoveredFromCorruption: boolean;
}
