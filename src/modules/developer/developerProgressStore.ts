import type { NexusSettings } from '../../core/types';
import {
  ALLOWED_RISK_LEVELS,
  ALLOWED_STATUSES,
  boundString,
  boundStringArray,
  computeChecksum,
  createSafeId,
  redactSecrets,
  sanitizeForStorage,
} from './developerSecurity';
import type {
  DevAnalysisResult,
  DevAuditLog,
  DevAuditSeverity,
  DevBuildStatus,
  DevCheckpoint,
  DevCheckpointReason,
  DevConfigSnapshot,
  DevPreferencesSnapshot,
  DevProgressSummary,
  DevProjectMeta,
  DevSyncQueueItem,
  DevTask,
  DevTaskStatus,
} from './developerTypes';

export const DEV_SCHEMA_VERSION = 1;
export const DEFAULT_APP_VERSION = '0.0.0';

export const STORAGE_KEYS = {
  meta: 'nexus_dev_meta_v1',
  tasks: 'nexus_dev_tasks_v1',
  checkpoints: 'nexus_dev_checkpoints_v1',
  audit: 'nexus_dev_audit_v1',
  syncQueue: 'nexus_dev_sync_queue_v1',
} as const;

const MAX_LOCAL_TASKS = 80;
const MAX_LOCAL_CHECKPOINTS = 40;
const MAX_LOCAL_AUDIT = 120;
const MAX_SYNC_QUEUE = 100;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const memoryFallback = new Map<string, string>();
const fallbackStorage: StorageLike = {
  getItem: (k) => memoryFallback.get(k) ?? null,
  setItem: (k, v) => {
    memoryFallback.set(k, v);
  },
  removeItem: (k) => {
    memoryFallback.delete(k);
  },
};

function getStorage(override?: StorageLike): StorageLike {
  if (override) return override;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return fallbackStorage;
}

function readJson<T>(key: string, fallback: T, storage?: StorageLike): T {
  try {
    const raw = getStorage(storage).getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown, storage?: StorageLike): void {
  try {
    getStorage(storage).setItem(key, JSON.stringify(sanitizeForStorage(value)));
  } catch {
    // Ignore storage quota failures silently; callers track sync queue state.
  }
}

export function createDefaultDevMeta(appVersion = DEFAULT_APP_VERSION): DevProjectMeta {
  const now = new Date().toISOString();
  const revId = `rev_${Date.now().toString(36)}`;
  return {
    appVersion: boundString(appVersion, 64, DEFAULT_APP_VERSION),
    schemaVersion: DEV_SCHEMA_VERSION,
    currentStage: 'Developer Mode & Cloud Continuity',
    stableRevisionId: revId,
    latestRevisionId: revId,
    buildStatus: 'passing',
    developerModeEnabled: false,
    autoSyncOnCheckpoint: true,
    autoBackupBeforeChanges: true,
    lastKnownAppVersion: boundString(appVersion, 64, DEFAULT_APP_VERSION),
    lastKnownSchemaVersion: DEV_SCHEMA_VERSION,
    architectureSummary:
      'React 19 + Vite SPA, Express backend (server.ts), Firebase Firestore Cloud Continuity, optional Three.js 3D Core, Android WebView bridge.',
    createdAtIso: now,
    updatedAtIso: now,
  };
}

export function loadDevMeta(storage?: StorageLike, appVersion = DEFAULT_APP_VERSION): DevProjectMeta {
  const stored = readJson<Partial<DevProjectMeta> | null>(STORAGE_KEYS.meta, null, storage);
  if (!stored || typeof stored !== 'object') {
    return createDefaultDevMeta(appVersion);
  }
  const base = createDefaultDevMeta(appVersion);
  return {
    ...base,
    ...stored,
    appVersion: boundString(stored.appVersion || appVersion, 64, DEFAULT_APP_VERSION),
    schemaVersion:
      typeof stored.schemaVersion === 'number' && stored.schemaVersion >= 1
        ? stored.schemaVersion
        : DEV_SCHEMA_VERSION,
    currentStage: boundString(stored.currentStage || base.currentStage, 120),
    stableRevisionId: boundString(stored.stableRevisionId || base.stableRevisionId, 128),
    latestRevisionId: boundString(stored.latestRevisionId || base.latestRevisionId, 128),
    buildStatus: (['passing', 'failing', 'blocked', 'unknown'].includes(String(stored.buildStatus))
      ? stored.buildStatus
      : 'unknown') as DevBuildStatus,
    developerModeEnabled: Boolean(stored.developerModeEnabled),
    autoSyncOnCheckpoint:
      typeof stored.autoSyncOnCheckpoint === 'boolean' ? stored.autoSyncOnCheckpoint : true,
    autoBackupBeforeChanges:
      typeof stored.autoBackupBeforeChanges === 'boolean' ? stored.autoBackupBeforeChanges : true,
  };
}

export function saveDevMeta(
  meta: DevProjectMeta,
  storage?: StorageLike,
  options?: { queueSync?: boolean }
): DevProjectMeta {
  const updated: DevProjectMeta = {
    ...meta,
    updatedAtIso: new Date().toISOString(),
  };
  updated.checksum = computeChecksum({
    appVersion: updated.appVersion,
    schemaVersion: updated.schemaVersion,
    currentStage: updated.currentStage,
    stableRevisionId: updated.stableRevisionId,
    latestRevisionId: updated.latestRevisionId,
    buildStatus: updated.buildStatus,
  });
  writeJson(STORAGE_KEYS.meta, updated, storage);
  if (options?.queueSync !== false) {
    enqueueSyncItem('meta', 'meta', storage);
  }
  return updated;
}

export function loadDevTasks(storage?: StorageLike): DevTask[] {
  const list = readJson<DevTask[]>(STORAGE_KEYS.tasks, [], storage);
  return Array.isArray(list) ? list : [];
}

export function saveDevTasks(tasks: DevTask[], storage?: StorageLike): DevTask[] {
  const bounded = tasks.slice(0, MAX_LOCAL_TASKS);
  writeJson(STORAGE_KEYS.tasks, bounded, storage);
  return bounded;
}

export function createTaskFromAnalysis(
  rawPrompt: string,
  analysis: DevAnalysisResult,
  revisionId?: string,
  storage?: StorageLike
): DevTask {
  const now = new Date().toISOString();
  const isRestricted = analysis.riskLevel === 'restricted';
  const task: DevTask = {
    id: createSafeId('task'),
    title: boundString(analysis.title, 200, 'Development Instruction'),
    prompt: redactSecrets(boundString(rawPrompt, 4000)),
    track: analysis.track,
    status: isRestricted ? 'blocked' : 'awaiting_approval',
    riskLevel: ALLOWED_RISK_LEVELS.has(analysis.riskLevel) ? analysis.riskLevel : 'medium',
    scopeEstimate: boundString(analysis.scopeEstimate, 120),
    summary: redactSecrets(boundString(analysis.summary, 4000)),
    affectedFiles: boundStringArray(analysis.affectedFiles, 40),
    existingFiles: boundStringArray(analysis.existingFiles ?? [], 40),
    proposedNewFiles: boundStringArray(analysis.proposedNewFiles ?? [], 40),
    dependencies: boundStringArray(analysis.dependencies ?? [], 20),
    potentialConflicts: boundStringArray(analysis.potentialConflicts ?? [], 20),
    verificationSteps: boundStringArray(analysis.verificationSteps, 25),
    risks: boundStringArray(analysis.risks, 25),
    patchPreview: redactSecrets(boundString(analysis.patchPreview, 4000)),
    revisionId: revisionId ? boundString(revisionId, 128) : undefined,
    createdAtIso: now,
    updatedAtIso: now,
  };

  const tasks = loadDevTasks(storage);
  saveDevTasks([task, ...tasks], storage);
  enqueueSyncItem('task', task.id, storage);
  appendDevAuditLog(
    isRestricted ? 'task_blocked_safety' : 'task_planned',
    isRestricted ? 'critical' : 'info',
    isRestricted
      ? `Blocked restricted prompt: "${task.title}".`
      : `Planned "${task.title}" (${task.riskLevel} risk) awaiting owner approval.`,
    task.id,
    storage
  );
  return task;
}

const VALID_TRANSITIONS: Record<DevTaskStatus, DevTaskStatus[]> = {
  planned: ['awaiting_approval', 'approved', 'rejected', 'blocked'],
  awaiting_approval: ['approved', 'rejected', 'blocked'],
  approved: ['executing', 'completed', 'failed', 'rejected', 'blocked'],
  executing: ['completed', 'failed', 'blocked'],
  completed: [],
  failed: ['awaiting_approval', 'approved', 'rejected'],
  rejected: ['awaiting_approval'],
  blocked: ['rejected'],
};

export function transitionTaskStatus(
  taskId: string,
  nextStatus: DevTaskStatus,
  metaInfo?: {
    approvedBy?: string;
    revisionId?: string;
    errorNote?: string;
    requiresReviewAfterUpdate?: boolean;
  },
  storage?: StorageLike
): { ok: boolean; task?: DevTask; error?: string } {
  if (!ALLOWED_STATUSES.has(nextStatus)) {
    return { ok: false, error: `Invalid task status: ${nextStatus}` };
  }
  const tasks = loadDevTasks(storage);
  const idx = tasks.findIndex((t) => t.id === taskId);
  if (idx === -1) {
    return { ok: false, error: 'Task not found.' };
  }
  const current = tasks[idx];

  // Hard security gate: restricted tasks may never be approved or executed
  if (current.riskLevel === 'restricted' && (nextStatus === 'approved' || nextStatus === 'executing' || nextStatus === 'completed')) {
    return { ok: false, error: 'Restricted tasks are blocked by safety policy and cannot be approved.' };
  }

  // Require explicit approver before moving to approved/executing/completed
  if (nextStatus === 'approved' && !metaInfo?.approvedBy) {
    return { ok: false, error: 'Explicit owner approval identity is required.' };
  }

  if (current.status !== nextStatus && !VALID_TRANSITIONS[current.status]?.includes(nextStatus)) {
    return { ok: false, error: `Cannot transition task from "${current.status}" to "${nextStatus}".` };
  }

  const updated: DevTask = {
    ...current,
    status: nextStatus,
    approvedBy: metaInfo?.approvedBy ? boundString(metaInfo.approvedBy, 128) : current.approvedBy,
    revisionId: metaInfo?.revisionId ? boundString(metaInfo.revisionId, 128) : current.revisionId,
    errorNote: metaInfo?.errorNote ? redactSecrets(boundString(metaInfo.errorNote, 1000)) : current.errorNote,
    requiresReviewAfterUpdate:
      typeof metaInfo?.requiresReviewAfterUpdate === 'boolean'
        ? metaInfo.requiresReviewAfterUpdate
        : current.requiresReviewAfterUpdate,
    updatedAtIso: new Date().toISOString(),
  };

  tasks[idx] = updated;
  saveDevTasks(tasks, storage);
  enqueueSyncItem('task', updated.id, storage);
  appendDevAuditLog(
    `task_${nextStatus}`,
    nextStatus === 'failed' ? 'warn' : nextStatus === 'blocked' ? 'critical' : 'info',
    `Task "${updated.title}" moved ${current.status} → ${nextStatus}.`,
    updated.id,
    storage
  );
  return { ok: true, task: updated };
}

export function extractCompatiblePreferences(settings: Partial<NexusSettings>): DevPreferencesSnapshot {
  const snapshot: DevPreferencesSnapshot = {
    coreAppearance: settings.coreAppearance,
    coreQuality: settings.coreQuality,
    accentPreset: settings.accentPreset,
    activeCustomPresetId: settings.activeCustomPresetId,
    animationIntensity: settings.animationIntensity,
    reducedMotion: settings.reducedMotion,
    backgroundEnabled: settings.backgroundEnabled,
    routingMode: settings.routingMode,
    selectedModel: settings.selectedModel,
    privateConversationMode: settings.privateConversationMode,
    shareMemoryWithAI: settings.shareMemoryWithAI,
    allowCloudHistoryUpload: settings.allowCloudHistoryUpload,
    continuousVoiceMode: settings.continuousVoiceMode,
  };
  if (settings.dashboardWidgets && typeof settings.dashboardWidgets === 'object') {
    const cleanWidgets: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(settings.dashboardWidgets)) {
      if (typeof v === 'boolean') cleanWidgets[k] = v;
    }
    snapshot.dashboardWidgets = cleanWidgets;
  }
  return Object.fromEntries(
    Object.entries(snapshot).filter(([, v]) => v !== undefined)
  ) as DevPreferencesSnapshot;
}

export function buildProgressSummary(tasks: DevTask[]): DevProgressSummary {
  const pendingTaskIds = tasks
    .filter((t) => t.status === 'awaiting_approval' || t.status === 'approved' || t.status === 'executing')
    .slice(0, 15)
    .map((t) => t.id);
  return {
    totalTasks: tasks.length,
    activeTasks: tasks.filter((t) => t.status === 'executing' || t.status === 'approved').length,
    completedTasks: tasks.filter((t) => t.status === 'completed').length,
    pendingApprovalTasks: tasks.filter((t) => t.status === 'awaiting_approval').length,
    failedTasks: tasks.filter((t) => t.status === 'failed').length,
    blockedTasks: tasks.filter((t) => t.status === 'blocked').length,
    pendingTaskIds,
  };
}

export function loadDevCheckpoints(storage?: StorageLike): DevCheckpoint[] {
  const list = readJson<DevCheckpoint[]>(STORAGE_KEYS.checkpoints, [], storage);
  return Array.isArray(list) ? list : [];
}

export function saveDevCheckpoints(checkpoints: DevCheckpoint[], storage?: StorageLike): DevCheckpoint[] {
  const bounded = checkpoints.slice(0, MAX_LOCAL_CHECKPOINTS);
  writeJson(STORAGE_KEYS.checkpoints, bounded, storage);
  return bounded;
}

export function createRecoveryCheckpoint(
  input: {
    label: string;
    reason: DevCheckpointReason;
    appVersion?: string;
    buildStatus?: DevBuildStatus;
    testsSummary?: string;
    modifiedFiles?: string[];
    notes?: string;
    settings?: Partial<NexusSettings>;
  },
  storage?: StorageLike
): DevCheckpoint {
  const meta = loadDevMeta(storage, input.appVersion || DEFAULT_APP_VERSION);
  const tasks = loadDevTasks(storage);
  const now = new Date().toISOString();
  const revisionId = `rev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const preferencesSnapshot = input.settings
    ? extractCompatiblePreferences(input.settings)
    : undefined;
  const devConfigSnapshot: DevConfigSnapshot = {
    developerModeEnabled: meta.developerModeEnabled,
    autoSyncOnCheckpoint: meta.autoSyncOnCheckpoint,
    autoBackupBeforeChanges: meta.autoBackupBeforeChanges,
    currentStage: meta.currentStage,
    schemaVersion: meta.schemaVersion,
  };
  const progressSummary = buildProgressSummary(tasks);
  const checksum = computeChecksum({
    appVersion: input.appVersion || meta.appVersion,
    schemaVersion: meta.schemaVersion,
    revisionId,
    preferencesSnapshot,
    devConfigSnapshot,
    progressSummary,
  });

  const checkpoint: DevCheckpoint = {
    id: createSafeId('chk'),
    label: redactSecrets(boundString(input.label, 160, 'Recovery Checkpoint')),
    reason: input.reason,
    appVersion: boundString(input.appVersion || meta.appVersion, 64, DEFAULT_APP_VERSION),
    schemaVersion: meta.schemaVersion,
    revisionId,
    checksum,
    buildStatus: input.buildStatus || meta.buildStatus,
    testsSummary: input.testsSummary ? boundString(input.testsSummary, 500) : undefined,
    modifiedFiles: boundStringArray(input.modifiedFiles ?? [], 60),
    preferencesSnapshot,
    devConfigSnapshot,
    progressSummary,
    notes: input.notes ? redactSecrets(boundString(input.notes, 2000)) : undefined,
    source: 'local',
    createdAtIso: now,
  };

  const existing = loadDevCheckpoints(storage);
  saveDevCheckpoints([checkpoint, ...existing], storage);
  enqueueSyncItem('checkpoint', checkpoint.id, storage);

  const nextMeta: DevProjectMeta = {
    ...meta,
    latestRevisionId: revisionId,
    stableRevisionId: checkpoint.buildStatus === 'passing' ? revisionId : meta.stableRevisionId,
    lastBackupAt: now,
  };
  saveDevMeta(nextMeta, storage);

  appendDevAuditLog(
    'checkpoint_created',
    'info',
    `Created checkpoint "${checkpoint.label}" (${checkpoint.reason}) · ${checkpoint.checksum}.`,
    checkpoint.id,
    storage
  );
  return checkpoint;
}

export function verifyCheckpointIntegrity(checkpoint: DevCheckpoint): boolean {
  if (!checkpoint.checksum || !checkpoint.revisionId) return false;
  const expected = computeChecksum({
    appVersion: checkpoint.appVersion,
    schemaVersion: checkpoint.schemaVersion,
    revisionId: checkpoint.revisionId,
    preferencesSnapshot: checkpoint.preferencesSnapshot,
    devConfigSnapshot: checkpoint.devConfigSnapshot,
    progressSummary: checkpoint.progressSummary,
  });
  return expected === checkpoint.checksum;
}

export function loadDevAuditLogs(storage?: StorageLike): DevAuditLog[] {
  const list = readJson<DevAuditLog[]>(STORAGE_KEYS.audit, [], storage);
  return Array.isArray(list) ? list : [];
}

export function appendDevAuditLog(
  action: string,
  severity: DevAuditSeverity,
  summary: string,
  targetRef?: string,
  storage?: StorageLike
): DevAuditLog {
  const entry: DevAuditLog = {
    id: createSafeId('aud'),
    action: boundString(action, 120, 'dev_action'),
    severity,
    summary: redactSecrets(boundString(summary, 1000)),
    targetRef: targetRef ? boundString(targetRef, 200) : undefined,
    createdAtIso: new Date().toISOString(),
  };
  const existing = loadDevAuditLogs(storage);
  writeJson(STORAGE_KEYS.audit, [entry, ...existing].slice(0, MAX_LOCAL_AUDIT), storage);
  enqueueSyncItem('audit', entry.id, storage);
  return entry;
}

export function loadSyncQueue(storage?: StorageLike): DevSyncQueueItem[] {
  const list = readJson<DevSyncQueueItem[]>(STORAGE_KEYS.syncQueue, [], storage);
  return Array.isArray(list) ? list : [];
}

export function saveSyncQueue(items: DevSyncQueueItem[], storage?: StorageLike): void {
  writeJson(STORAGE_KEYS.syncQueue, items.slice(0, MAX_SYNC_QUEUE), storage);
}

export function enqueueSyncItem(
  kind: DevSyncQueueItem['kind'],
  targetId: string,
  storage?: StorageLike
): void {
  const queue = loadSyncQueue(storage);
  const exists = queue.some((item) => item.kind === kind && item.targetId === targetId);
  if (exists) return;
  queue.push({
    id: createSafeId('sq'),
    kind,
    targetId,
    queuedAtIso: new Date().toISOString(),
    attempts: 0,
  });
  saveSyncQueue(queue, storage);
}

export function clearSyncedFromQueue(
  syncedKeys: Set<string>,
  storage?: StorageLike
): DevSyncQueueItem[] {
  const remaining = loadSyncQueue(storage).filter(
    (item) => !syncedKeys.has(`${item.kind}:${item.targetId}`)
  );
  saveSyncQueue(remaining, storage);
  return remaining;
}

export function mergeCloudCheckpoints(
  cloudCheckpoints: DevCheckpoint[],
  storage?: StorageLike
): DevCheckpoint[] {
  const local = loadDevCheckpoints(storage);
  const byId = new Map<string, DevCheckpoint>();
  for (const cp of local) byId.set(cp.id, cp);
  for (const cp of cloudCheckpoints) {
    if (!byId.has(cp.id)) {
      byId.set(cp.id, { ...cp, source: 'cloud' });
    }
  }
  const merged = Array.from(byId.values()).sort(
    (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime()
  );
  return saveDevCheckpoints(merged, storage);
}

export function mergeCloudTasks(
  cloudTasks: DevTask[],
  storage?: StorageLike
): DevTask[] {
  const local = loadDevTasks(storage);
  const byId = new Map<string, DevTask>();
  for (const task of local) byId.set(task.id, task);
  for (const task of cloudTasks) {
    const existing = byId.get(task.id);
    if (!existing) {
      byId.set(task.id, task);
      continue;
    }
    const existingTime = new Date(existing.updatedAtIso).getTime() || 0;
    const cloudTime = new Date(task.updatedAtIso).getTime() || 0;
    // Never blindly overwrite newer local task with older cloud version
    if (cloudTime > existingTime) {
      byId.set(task.id, task);
    }
  }
  const merged = Array.from(byId.values()).sort(
    (a, b) => new Date(b.updatedAtIso).getTime() - new Date(a.updatedAtIso).getTime()
  );
  return saveDevTasks(merged, storage);
}
