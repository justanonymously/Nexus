import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
} from '../../core/firebaseClient';
import type { NexusSettings } from '../../core/types';
import {
  appendDevAuditLog,
  clearSyncedFromQueue,
  createRecoveryCheckpoint,
  loadDevAuditLogs,
  loadDevCheckpoints,
  loadDevMeta,
  loadDevTasks,
  loadSyncQueue,
  mergeCloudCheckpoints,
  mergeCloudTasks,
  saveDevMeta,
  saveSyncQueue,
  type StorageLike,
} from './developerProgressStore';
import {
  ALLOWED_AUDIT_SEVERITIES,
  ALLOWED_BUILD_STATUSES,
  ALLOWED_CHECKPOINT_REASONS,
  ALLOWED_RISK_LEVELS,
  ALLOWED_STATUSES,
  ALLOWED_TRACKS,
  boundString,
  boundStringArray,
  isValidFirestoreId,
  sanitizeForStorage,
} from './developerSecurity';
import type {
  CloudConflictReport,
  DevAuditLog,
  DevCheckpoint,
  DevCheckpointReason,
  DevCloudSyncResult,
  DevPreferencesSnapshot,
  DevProjectMeta,
  DevTask,
} from './developerTypes';

function timestampToIso(value: unknown, fallback?: string): string {
  if (value && typeof (value as Timestamp).toDate === 'function') {
    return (value as Timestamp).toDate().toISOString();
  }
  if (typeof value === 'string' && value.length > 0) return value;
  return fallback || new Date().toISOString();
}

function getVerifiedUid(): string {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Google to enable Firebase Cloud Continuity.');
  }
  if (!user.emailVerified) {
    throw new Error('A verified Google email is required to access cloud backups.');
  }
  return user.uid;
}

function sanitizeMetaPayload(meta: DevProjectMeta, uid: string, isCreate: boolean) {
  const base: Record<string, unknown> = {
    appVersion: boundString(meta.appVersion, 64, '0.0.0'),
    schemaVersion: Math.max(1, Math.min(100, Number(meta.schemaVersion) || 1)),
    currentStage: boundString(meta.currentStage, 120, 'Development'),
    stableRevisionId: boundString(meta.stableRevisionId, 128, 'rev_init'),
    latestRevisionId: boundString(meta.latestRevisionId, 128, 'rev_init'),
    buildStatus: ALLOWED_BUILD_STATUSES.has(meta.buildStatus) ? meta.buildStatus : 'unknown',
    developerModeEnabled: Boolean(meta.developerModeEnabled),
    autoSyncOnCheckpoint: Boolean(meta.autoSyncOnCheckpoint),
    autoBackupBeforeChanges: Boolean(meta.autoBackupBeforeChanges),
    updatedAt: serverTimestamp(),
  };
  if (meta.lastBackupAt) base.lastBackupAt = boundString(meta.lastBackupAt, 64);
  if (meta.lastSyncAt) base.lastSyncAt = boundString(meta.lastSyncAt, 64);
  if (meta.checksum) base.checksum = boundString(meta.checksum, 128);
  if (meta.architectureSummary) {
    base.architectureSummary = boundString(meta.architectureSummary, 4000);
  }
  if (isCreate) {
    base.ownerId = uid;
    base.createdAt = serverTimestamp();
  }
  return base;
}

function sanitizeTaskPayload(task: DevTask, uid: string, isCreate: boolean) {
  if (isCreate) {
    const payload: Record<string, unknown> = {
      ownerId: uid,
      title: boundString(task.title, 200, 'Development Task'),
      prompt: boundString(task.prompt, 4000, 'No prompt recorded'),
      track: ALLOWED_TRACKS.has(task.track) ? task.track : 'source-code',
      status: ALLOWED_STATUSES.has(task.status) ? task.status : 'awaiting_approval',
      riskLevel: ALLOWED_RISK_LEVELS.has(task.riskLevel) ? task.riskLevel : 'medium',
      summary: boundString(task.summary, 4000, 'Planned task'),
      affectedFiles: boundStringArray(task.affectedFiles, 40),
      verificationSteps: boundStringArray(task.verificationSteps, 25),
      risks: boundStringArray(task.risks, 25),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (task.scopeEstimate) payload.scopeEstimate = boundString(task.scopeEstimate, 120);
    if (task.revisionId) payload.revisionId = boundString(task.revisionId, 128);
    if (task.approvedBy) payload.approvedBy = boundString(task.approvedBy, 128);
    if (task.errorNote) payload.errorNote = boundString(task.errorNote, 1000);
    return payload;
  }
  // Matches affectedKeys().hasOnly() for task status transition in firestore.rules
  const updatePayload: Record<string, unknown> = {
    status: ALLOWED_STATUSES.has(task.status) ? task.status : 'awaiting_approval',
    updatedAt: serverTimestamp(),
  };
  if (task.approvedBy) updatePayload.approvedBy = boundString(task.approvedBy, 128);
  if (task.revisionId) updatePayload.revisionId = boundString(task.revisionId, 128);
  if (task.errorNote) updatePayload.errorNote = boundString(task.errorNote, 1000);
  return updatePayload;
}

function sanitizeCheckpointPayload(cp: DevCheckpoint, uid: string) {
  const payload: Record<string, unknown> = {
    ownerId: uid,
    label: boundString(cp.label, 160, 'Recovery Checkpoint'),
    reason: ALLOWED_CHECKPOINT_REASONS.has(cp.reason) ? cp.reason : 'manual',
    appVersion: boundString(cp.appVersion, 64, '0.0.0'),
    schemaVersion: Math.max(1, Math.min(100, Number(cp.schemaVersion) || 1)),
    revisionId: boundString(cp.revisionId, 128, 'rev_init'),
    checksum: boundString(cp.checksum, 128, 'fnv_00000000'),
    buildStatus: ALLOWED_BUILD_STATUSES.has(cp.buildStatus) ? cp.buildStatus : 'unknown',
    modifiedFiles: boundStringArray(cp.modifiedFiles, 60),
    createdAt: serverTimestamp(),
  };
  if (cp.testsSummary) payload.testsSummary = boundString(cp.testsSummary, 500);
  if (cp.notes) payload.notes = boundString(cp.notes, 2000);
  if (cp.preferencesSnapshot) {
    payload.preferencesSnapshot = sanitizeForStorage(cp.preferencesSnapshot);
  }
  if (cp.devConfigSnapshot) {
    payload.devConfigSnapshot = sanitizeForStorage(cp.devConfigSnapshot);
  }
  if (cp.progressSummary) {
    payload.progressSummary = sanitizeForStorage(cp.progressSummary);
  }
  return payload;
}

function sanitizeAuditPayload(log: DevAuditLog, uid: string) {
  const payload: Record<string, unknown> = {
    ownerId: uid,
    action: boundString(log.action, 120, 'dev_action'),
    severity: ALLOWED_AUDIT_SEVERITIES.has(log.severity) ? log.severity : 'info',
    summary: boundString(log.summary, 1000, 'Action logged'),
    createdAt: serverTimestamp(),
  };
  if (log.targetRef) payload.targetRef = boundString(log.targetRef, 200);
  return payload;
}

export function detectCloudLocalConflict(
  localMeta: DevProjectMeta,
  cloudMeta: DevProjectMeta | null
): CloudConflictReport {
  if (!cloudMeta) {
    return {
      status: 'no-cloud',
      summary: 'No cloud backup record exists yet for this account.',
      localRevisionId: localMeta.latestRevisionId,
      localAppVersion: localMeta.appVersion,
      recommendedAction: 'push-local',
    };
  }

  if (
    localMeta.latestRevisionId === cloudMeta.latestRevisionId &&
    (!localMeta.checksum || !cloudMeta.checksum || localMeta.checksum === cloudMeta.checksum)
  ) {
    return {
      status: 'in-sync',
      summary: 'Local state matches the latest cloud backup revision.',
      localRevisionId: localMeta.latestRevisionId,
      cloudRevisionId: cloudMeta.latestRevisionId,
      localUpdatedAt: localMeta.updatedAtIso,
      cloudUpdatedAt: cloudMeta.updatedAtIso,
      localAppVersion: localMeta.appVersion,
      cloudAppVersion: cloudMeta.appVersion,
      recommendedAction: 'none',
    };
  }

  const localTs = new Date(localMeta.updatedAtIso).getTime() || 0;
  const cloudTs = new Date(cloudMeta.updatedAtIso).getTime() || 0;

  if (localTs > cloudTs && localMeta.appVersion >= cloudMeta.appVersion) {
    return {
      status: 'local-newer',
      summary: 'Local revision is newer than cloud backup. Local changes will not be overwritten.',
      localRevisionId: localMeta.latestRevisionId,
      cloudRevisionId: cloudMeta.latestRevisionId,
      localUpdatedAt: localMeta.updatedAtIso,
      cloudUpdatedAt: cloudMeta.updatedAtIso,
      localAppVersion: localMeta.appVersion,
      cloudAppVersion: cloudMeta.appVersion,
      recommendedAction: 'push-local',
    };
  }

  if (cloudTs > localTs) {
    return {
      status: 'cloud-newer',
      summary: 'A newer cloud backup is available. Review before restoring or merging.',
      localRevisionId: localMeta.latestRevisionId,
      cloudRevisionId: cloudMeta.latestRevisionId,
      localUpdatedAt: localMeta.updatedAtIso,
      cloudUpdatedAt: cloudMeta.updatedAtIso,
      localAppVersion: localMeta.appVersion,
      cloudAppVersion: cloudMeta.appVersion,
      recommendedAction: 'merge-safe',
    };
  }

  return {
    status: 'diverged',
    summary: 'Local and cloud revisions have diverged. Manual review is recommended.',
    localRevisionId: localMeta.latestRevisionId,
    cloudRevisionId: cloudMeta.latestRevisionId,
    localUpdatedAt: localMeta.updatedAtIso,
    cloudUpdatedAt: cloudMeta.updatedAtIso,
    localAppVersion: localMeta.appVersion,
    cloudAppVersion: cloudMeta.appVersion,
    recommendedAction: 'manual-review',
  };
}

export async function fetchLatestCloudState(): Promise<{
  meta: DevProjectMeta | null;
  tasks: DevTask[];
  checkpoints: DevCheckpoint[];
  auditLogs: DevAuditLog[];
}> {
  const uid = getVerifiedUid();

  let meta: DevProjectMeta | null = null;
  const metaPath = `users/${uid}/devProfile/meta`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'devProfile', 'meta'));
    if (snap.exists()) {
      const data = snap.data();
      meta = {
        appVersion: String(data.appVersion || '0.0.0'),
        schemaVersion: Number(data.schemaVersion || 1),
        currentStage: String(data.currentStage || 'Development'),
        stableRevisionId: String(data.stableRevisionId || 'rev_init'),
        latestRevisionId: String(data.latestRevisionId || 'rev_init'),
        buildStatus: ALLOWED_BUILD_STATUSES.has(data.buildStatus) ? data.buildStatus : 'unknown',
        developerModeEnabled: Boolean(data.developerModeEnabled),
        autoSyncOnCheckpoint: Boolean(data.autoSyncOnCheckpoint),
        autoBackupBeforeChanges: Boolean(data.autoBackupBeforeChanges),
        lastBackupAt: data.lastBackupAt ? String(data.lastBackupAt) : undefined,
        lastSyncAt: data.lastSyncAt ? String(data.lastSyncAt) : undefined,
        checksum: data.checksum ? String(data.checksum) : undefined,
        architectureSummary: data.architectureSummary ? String(data.architectureSummary) : undefined,
        createdAtIso: timestampToIso(data.createdAt),
        updatedAtIso: timestampToIso(data.updatedAt),
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, metaPath);
  }

  const tasks: DevTask[] = [];
  const tasksPath = `users/${uid}/devTasks`;
  try {
    const q = query(
      collection(db, 'users', uid, 'devTasks'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const data = d.data();
      tasks.push({
        id: d.id,
        title: String(data.title || ''),
        prompt: String(data.prompt || ''),
        track: ALLOWED_TRACKS.has(data.track) ? data.track : 'source-code',
        status: ALLOWED_STATUSES.has(data.status) ? data.status : 'awaiting_approval',
        riskLevel: ALLOWED_RISK_LEVELS.has(data.riskLevel) ? data.riskLevel : 'medium',
        scopeEstimate: data.scopeEstimate ? String(data.scopeEstimate) : undefined,
        summary: String(data.summary || ''),
        affectedFiles: Array.isArray(data.affectedFiles) ? data.affectedFiles.map(String) : [],
        verificationSteps: Array.isArray(data.verificationSteps) ? data.verificationSteps.map(String) : [],
        risks: Array.isArray(data.risks) ? data.risks.map(String) : [],
        revisionId: data.revisionId ? String(data.revisionId) : undefined,
        approvedBy: data.approvedBy ? String(data.approvedBy) : undefined,
        errorNote: data.errorNote ? String(data.errorNote) : undefined,
        createdAtIso: timestampToIso(data.createdAt),
        updatedAtIso: timestampToIso(data.updatedAt),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, tasksPath);
  }

  const checkpoints: DevCheckpoint[] = [];
  const cpPath = `users/${uid}/devCheckpoints`;
  try {
    const q = query(
      collection(db, 'users', uid, 'devCheckpoints'),
      where('ownerId', '==', uid),
      limit(40)
    );
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const data = d.data();
      checkpoints.push({
        id: d.id,
        label: String(data.label || 'Cloud Checkpoint'),
        reason: ALLOWED_CHECKPOINT_REASONS.has(data.reason) ? data.reason : 'manual',
        appVersion: String(data.appVersion || '0.0.0'),
        schemaVersion: Number(data.schemaVersion || 1),
        revisionId: String(data.revisionId || 'rev_init'),
        checksum: String(data.checksum || ''),
        buildStatus: ALLOWED_BUILD_STATUSES.has(data.buildStatus) ? data.buildStatus : 'unknown',
        testsSummary: data.testsSummary ? String(data.testsSummary) : undefined,
        modifiedFiles: Array.isArray(data.modifiedFiles) ? data.modifiedFiles.map(String) : [],
        preferencesSnapshot: data.preferencesSnapshot as DevPreferencesSnapshot | undefined,
        devConfigSnapshot: data.devConfigSnapshot as DevCheckpoint['devConfigSnapshot'],
        progressSummary: data.progressSummary as DevCheckpoint['progressSummary'],
        notes: data.notes ? String(data.notes) : undefined,
        source: 'cloud',
        createdAtIso: timestampToIso(data.createdAt),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, cpPath);
  }

  const auditLogs: DevAuditLog[] = [];
  const auditPath = `users/${uid}/devAuditLogs`;
  try {
    const q = query(
      collection(db, 'users', uid, 'devAuditLogs'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      const data = d.data();
      auditLogs.push({
        id: d.id,
        action: String(data.action || ''),
        severity: ALLOWED_AUDIT_SEVERITIES.has(data.severity) ? data.severity : 'info',
        summary: String(data.summary || ''),
        targetRef: data.targetRef ? String(data.targetRef) : undefined,
        createdAtIso: timestampToIso(data.createdAt),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, auditPath);
  }

  tasks.sort((a, b) => new Date(b.updatedAtIso).getTime() - new Date(a.updatedAtIso).getTime());
  checkpoints.sort((a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime());
  auditLogs.sort((a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime());

  return { meta, tasks, checkpoints, auditLogs };
}

export async function syncDeveloperStateToCloud(
  options?: { forceFull?: boolean },
  storage?: StorageLike
): Promise<DevCloudSyncResult> {
  const uid = getVerifiedUid();
  const syncedKeys = new Set<string>();
  const nowIso = new Date().toISOString();

  let syncedMeta = false;
  let syncedTasks = 0;
  let syncedCheckpoints = 0;
  let syncedAudits = 0;

  const meta = loadDevMeta(storage);
  const queue = loadSyncQueue(storage);
  const tasks = loadDevTasks(storage);
  const checkpoints = loadDevCheckpoints(storage);
  const audits = loadDevAuditLogs(storage);

  try {
    // 1. Sync metadata document
    const metaRef = doc(db, 'users', uid, 'devProfile', 'meta');
    const metaSnap = await getDoc(metaRef);
    const nextMeta: DevProjectMeta = { ...meta, lastSyncAt: nowIso };
    await setDoc(metaRef, sanitizeMetaPayload(nextMeta, uid, !metaSnap.exists()), {
      merge: metaSnap.exists(),
    });
    saveDevMeta(nextMeta, storage, { queueSync: false });
    syncedMeta = true;
    syncedKeys.add('meta:meta');

    // 2. Sync queued (or full) tasks
    const taskTargetIds = options?.forceFull
      ? new Set(tasks.slice(0, 25).map((t) => t.id))
      : new Set(queue.filter((q) => q.kind === 'task').map((q) => q.targetId));
    for (const task of tasks) {
      if (!taskTargetIds.has(task.id) || !isValidFirestoreId(task.id)) continue;
      const taskRef = doc(db, 'users', uid, 'devTasks', task.id);
      const existing = await getDoc(taskRef);
      if (existing.exists()) {
        await setDoc(taskRef, sanitizeTaskPayload(task, uid, false), { merge: true });
      } else {
        await setDoc(taskRef, sanitizeTaskPayload(task, uid, true));
      }
      syncedTasks += 1;
      syncedKeys.add(`task:${task.id}`);
    }

    // 3. Sync immutable checkpoints (create-only; skip if already present)
    const cpTargetIds = options?.forceFull
      ? new Set(checkpoints.slice(0, 20).map((c) => c.id))
      : new Set(queue.filter((q) => q.kind === 'checkpoint').map((q) => q.targetId));
    for (const cp of checkpoints) {
      if (!cpTargetIds.has(cp.id) || !isValidFirestoreId(cp.id)) continue;
      const cpRef = doc(db, 'users', uid, 'devCheckpoints', cp.id);
      const existing = await getDoc(cpRef);
      if (!existing.exists()) {
        await setDoc(cpRef, sanitizeCheckpointPayload(cp, uid));
        syncedCheckpoints += 1;
      }
      syncedKeys.add(`checkpoint:${cp.id}`);
    }

    // 4. Sync append-only audit logs (create-only)
    const auditTargetIds = options?.forceFull
      ? new Set(audits.slice(0, 20).map((a) => a.id))
      : new Set(queue.filter((q) => q.kind === 'audit').map((q) => q.targetId));
    for (const log of audits) {
      if (!auditTargetIds.has(log.id) || !isValidFirestoreId(log.id)) continue;
      const logRef = doc(db, 'users', uid, 'devAuditLogs', log.id);
      const existing = await getDoc(logRef);
      if (!existing.exists()) {
        await setDoc(logRef, sanitizeAuditPayload(log, uid));
        syncedAudits += 1;
      }
      syncedKeys.add(`audit:${log.id}`);
    }

    const remaining = clearSyncedFromQueue(syncedKeys, storage);
    return {
      ok: true,
      syncedMeta,
      syncedTasks,
      syncedCheckpoints,
      syncedAudits,
      queuedRemaining: remaining.length,
      syncedAtIso: nowIso,
    };
  } catch (err) {
    // Increment retry attempt count so interrupted syncs remain recoverable
    const updatedQueue = loadSyncQueue(storage).map((item) => ({
      ...item,
      attempts: item.attempts + 1,
      lastError: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
    }));
    saveSyncQueue(updatedQueue, storage);
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }
}

export async function createCloudBackupCheckpoint(
  input: {
    label: string;
    reason: DevCheckpointReason;
    appVersion?: string;
    testsSummary?: string;
    modifiedFiles?: string[];
    notes?: string;
    settings?: Partial<NexusSettings>;
  },
  storage?: StorageLike
): Promise<{ checkpoint: DevCheckpoint; sync: DevCloudSyncResult }> {
  const checkpoint = createRecoveryCheckpoint(input, storage);
  const sync = await syncDeveloperStateToCloud({}, storage);
  return { checkpoint, sync };
}

export async function pullAndMergeCloudState(
  storage?: StorageLike
): Promise<{
  conflict: CloudConflictReport;
  mergedCheckpoints: DevCheckpoint[];
  mergedTasks: DevTask[];
  cloudMeta: DevProjectMeta | null;
  cloudAuditLogs: DevAuditLog[];
}> {
  const localMeta = loadDevMeta(storage);
  const cloud = await fetchLatestCloudState();
  const conflict = detectCloudLocalConflict(localMeta, cloud.meta);
  const mergedCheckpoints = mergeCloudCheckpoints(cloud.checkpoints, storage);
  const mergedTasks = mergeCloudTasks(cloud.tasks, storage);

  appendDevAuditLog(
    'cloud_state_checked',
    conflict.status === 'diverged' ? 'warn' : 'info',
    `Checked cloud continuity: ${conflict.status} (${cloud.checkpoints.length} checkpoints, ${cloud.tasks.length} tasks).`,
    cloud.meta?.latestRevisionId,
    storage
  );

  return {
    conflict,
    mergedCheckpoints,
    mergedTasks,
    cloudMeta: cloud.meta,
    cloudAuditLogs: cloud.auditLogs,
  };
}

export function restorePreferencesFromCheckpoint(
  checkpoint: DevCheckpoint,
  currentSettings: NexusSettings
): { nextSettings: Partial<NexusSettings>; restoredKeys: string[] } {
  const snap = checkpoint.preferencesSnapshot;
  if (!snap) return { nextSettings: {}, restoredKeys: [] };

  const nextSettings: Partial<NexusSettings> = {};
  const restoredKeys: string[] = [];

  const allowCopy = <K extends keyof NexusSettings>(key: K, val: unknown) => {
    if (val !== undefined && val !== null) {
      nextSettings[key] = val as NexusSettings[K];
      restoredKeys.push(String(key));
    }
  };

  if (snap.coreAppearance === 'default' || snap.coreAppearance === 'reactive-3d') {
    allowCopy('coreAppearance', snap.coreAppearance);
  }
  if (['auto', 'high', 'balanced', 'low'].includes(String(snap.coreQuality))) {
    allowCopy('coreQuality', snap.coreQuality);
  }
  if (snap.accentPreset) allowCopy('accentPreset', snap.accentPreset);
  if (snap.activeCustomPresetId) allowCopy('activeCustomPresetId', snap.activeCustomPresetId);
  if (['minimal', 'balanced', 'cinematic'].includes(String(snap.animationIntensity))) {
    allowCopy('animationIntensity', snap.animationIntensity);
  }
  if (typeof snap.reducedMotion === 'boolean') allowCopy('reducedMotion', snap.reducedMotion);
  if (typeof snap.backgroundEnabled === 'boolean') {
    allowCopy('backgroundEnabled', snap.backgroundEnabled);
  }
  if (typeof snap.shareMemoryWithAI === 'boolean') {
    allowCopy('shareMemoryWithAI', snap.shareMemoryWithAI);
  }
  // Never silently turn cloud history upload ON during restore if user currently has it OFF
  if (typeof snap.allowCloudHistoryUpload === 'boolean' && currentSettings.allowCloudHistoryUpload) {
    allowCopy('allowCloudHistoryUpload', snap.allowCloudHistoryUpload);
  }
  if (typeof snap.privateConversationMode === 'boolean') {
    allowCopy('privateConversationMode', snap.privateConversationMode);
  }
  if (snap.dashboardWidgets && typeof snap.dashboardWidgets === 'object') {
    nextSettings.dashboardWidgets = {
      ...currentSettings.dashboardWidgets,
      ...snap.dashboardWidgets,
    };
    restoredKeys.push('dashboardWidgets');
  }

  return { nextSettings, restoredKeys };
}
