export type DevTaskTrack =
  | 'memory'
  | 'personality'
  | 'workflow'
  | 'source-code'
  | 'apk-build'
  | 'core'
  | 'security'
  | 'docs';

export type DevTaskStatus =
  | 'planned'
  | 'awaiting_approval'
  | 'approved'
  | 'executing'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'blocked';

export type DevRiskLevel = 'low' | 'medium' | 'high' | 'restricted';

export type DevBuildStatus = 'passing' | 'failing' | 'blocked' | 'unknown';

export type DevCheckpointReason =
  | 'manual'
  | 'pre-change'
  | 'pre-update'
  | 'post-build'
  | 'milestone'
  | 'rollback-safety';

export type DevAuditSeverity = 'info' | 'warn' | 'critical';

export type UpdateCategory =
  | 'app'
  | 'dev-project'
  | 'knowledge-base'
  | 'config'
  | 'db-schema';

export type CloudConflictStatus =
  | 'in-sync'
  | 'local-newer'
  | 'cloud-newer'
  | 'diverged'
  | 'no-cloud'
  | 'unknown';

export interface DevProjectMeta {
  appVersion: string;
  schemaVersion: number;
  currentStage: string;
  stableRevisionId: string;
  latestRevisionId: string;
  buildStatus: DevBuildStatus;
  developerModeEnabled: boolean;
  autoSyncOnCheckpoint: boolean;
  autoBackupBeforeChanges: boolean;
  lastBackupAt?: string;
  lastSyncAt?: string;
  lastKnownAppVersion?: string;
  lastKnownSchemaVersion?: number;
  checksum?: string;
  architectureSummary?: string;
  updatedAtIso: string;
  createdAtIso: string;
}

export interface DevTask {
  id: string;
  title: string;
  prompt: string;
  track: DevTaskTrack;
  status: DevTaskStatus;
  riskLevel: DevRiskLevel;
  scopeEstimate?: string;
  summary: string;
  affectedFiles: string[];
  existingFiles?: string[];
  proposedNewFiles?: string[];
  dependencies?: string[];
  potentialConflicts?: string[];
  verificationSteps: string[];
  risks: string[];
  patchPreview?: string;
  revisionId?: string;
  approvedBy?: string;
  errorNote?: string;
  requiresReviewAfterUpdate?: boolean;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface DevPreferencesSnapshot {
  coreAppearance?: string;
  coreQuality?: string;
  accentPreset?: string;
  activeCustomPresetId?: string;
  animationIntensity?: string;
  reducedMotion?: boolean;
  backgroundEnabled?: boolean;
  routingMode?: string;
  selectedModel?: string;
  privateConversationMode?: boolean;
  shareMemoryWithAI?: boolean;
  allowCloudHistoryUpload?: boolean;
  continuousVoiceMode?: boolean;
  dashboardWidgets?: Record<string, boolean>;
}

export interface DevConfigSnapshot {
  developerModeEnabled: boolean;
  autoSyncOnCheckpoint: boolean;
  autoBackupBeforeChanges: boolean;
  currentStage: string;
  schemaVersion: number;
}

export interface DevProgressSummary {
  totalTasks: number;
  activeTasks: number;
  completedTasks: number;
  pendingApprovalTasks: number;
  failedTasks: number;
  blockedTasks: number;
  pendingTaskIds: string[];
}

export interface DevCheckpoint {
  id: string;
  label: string;
  reason: DevCheckpointReason;
  appVersion: string;
  schemaVersion: number;
  revisionId: string;
  checksum: string;
  buildStatus: DevBuildStatus;
  testsSummary?: string;
  modifiedFiles: string[];
  preferencesSnapshot?: DevPreferencesSnapshot;
  devConfigSnapshot?: DevConfigSnapshot;
  progressSummary?: DevProgressSummary;
  notes?: string;
  source: 'local' | 'cloud';
  createdAtIso: string;
}

export interface DevAuditLog {
  id: string;
  action: string;
  severity: DevAuditSeverity;
  summary: string;
  targetRef?: string;
  createdAtIso: string;
}

export interface DevSyncQueueItem {
  id: string;
  kind: 'meta' | 'task' | 'checkpoint' | 'audit';
  targetId: string;
  queuedAtIso: string;
  attempts: number;
  lastError?: string;
}

export interface PromptSafetyAssessment {
  allowedForPlanning: boolean;
  riskLevel: DevRiskLevel;
  flags: string[];
  reasons: string[];
  sanitizedPrompt: string;
}

export interface GitSnapshot {
  available: boolean;
  branch?: string;
  commitHash?: string;
  dirtyFiles: string[];
  recentCommits: string[];
  error?: string;
}

export interface DevBackendMeta {
  appName: string;
  appVersion: string;
  repoFileCount: number;
  workflows: string[];
  git: GitSnapshot;
  geminiKeyConfigured: boolean;
  androidSdkAvailable: boolean;
  timestamp: string;
}

export interface DevAnalysisResult {
  title: string;
  track: DevTaskTrack;
  riskLevel: DevRiskLevel;
  scopeEstimate: string;
  summary: string;
  affectedFiles: string[];
  existingFiles: string[];
  proposedNewFiles: string[];
  dependencies: string[];
  potentialConflicts: string[];
  verificationSteps: string[];
  risks: string[];
  patchPreview: string;
  safetyFlags: string[];
  analyzerMode: 'gemini+repo' | 'deterministic-repo' | 'safety-blocked';
  repoFilesScanned: number;
}

export interface CloudConflictReport {
  status: CloudConflictStatus;
  summary: string;
  localRevisionId: string;
  cloudRevisionId?: string;
  localUpdatedAt?: string;
  cloudUpdatedAt?: string;
  localAppVersion: string;
  cloudAppVersion?: string;
  recommendedAction: 'none' | 'push-local' | 'pull-cloud' | 'merge-safe' | 'manual-review';
}

export interface UpdateCategoryInfo {
  category: UpdateCategory;
  label: string;
  description: string;
  storageLocation: string;
  autoApplyAllowed: boolean;
  lastVersion: string;
}

export interface UpdateRestorationReport {
  detectedUpdate: boolean;
  previousAppVersion: string;
  currentAppVersion: string;
  previousSchemaVersion: number;
  currentSchemaVersion: number;
  schemaCompatible: boolean;
  restoredFields: string[];
  skippedFields: string[];
  pendingTasksFlaggedForReview: number;
  checksumVerified: boolean;
  sourceCheckpointId?: string;
  conflictStatus: CloudConflictStatus;
  notes: string[];
  checkedAtIso: string;
}

export interface DevCloudSyncResult {
  ok: boolean;
  syncedMeta: boolean;
  syncedTasks: number;
  syncedCheckpoints: number;
  syncedAudits: number;
  queuedRemaining: number;
  syncedAtIso?: string;
  error?: string;
}
