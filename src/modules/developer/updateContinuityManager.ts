import type { NexusSettings } from '../../core/types';
import {
  appendDevAuditLog,
  createRecoveryCheckpoint,
  DEV_SCHEMA_VERSION,
  loadDevCheckpoints,
  loadDevMeta,
  loadDevTasks,
  saveDevMeta,
  saveDevTasks,
  verifyCheckpointIntegrity,
  type StorageLike,
} from './developerProgressStore';
import { restorePreferencesFromCheckpoint } from './developerCloudSync';
import type {
  DevCheckpoint,
  UpdateCategory,
  UpdateCategoryInfo,
  UpdateRestorationReport,
} from './developerTypes';

export function getUpdateCategories(appVersion: string, settingsSchemaVersion: number): UpdateCategoryInfo[] {
  return [
    {
      category: 'app',
      label: 'Application Updates',
      description: 'Web UI bundle, server logic, or signed Android APK binary installed via Android-authorized flow.',
      storageLocation: 'Vite build / GitHub Actions APK artifact',
      autoApplyAllowed: false,
      lastVersion: `v${appVersion}`,
    },
    {
      category: 'dev-project',
      label: 'Development Project Updates',
      description: 'Planned tasks, revisions, architecture analyses, and recovery checkpoints.',
      storageLocation: 'Local store + Firebase /users/{uid}/dev*',
      autoApplyAllowed: true,
      lastVersion: `schema v${DEV_SCHEMA_VERSION}`,
    },
    {
      category: 'knowledge-base',
      label: 'Knowledge Base & Memory',
      description: 'User memories, profiles, conversation history, and reusable workflows.',
      storageLocation: 'IndexedDB / localStorage (privacy-scoped)',
      autoApplyAllowed: false,
      lastVersion: 'local-only default',
    },
    {
      category: 'config',
      label: 'Configuration & Customisation',
      description: 'Core appearance (Default / 3D Reactive Core), themes, widgets, and Developer Mode flags.',
      storageLocation: 'nexus_settings_v6 + checkpoint snapshots',
      autoApplyAllowed: true,
      lastVersion: `settings v${settingsSchemaVersion}`,
    },
    {
      category: 'db-schema',
      label: 'Database Schema Updates',
      description: 'Versioned Firestore blueprint and security rules deployed explicitly via CI or approved deploy.',
      storageLocation: 'firebase-blueprint.json + firestore.rules',
      autoApplyAllowed: false,
      lastVersion: `schema v${DEV_SCHEMA_VERSION}`,
    },
  ];
}

export function runPreUpdateCheckpoint(
  settings: Partial<NexusSettings>,
  label = 'Pre-Update Safety Checkpoint',
  storage?: StorageLike
): DevCheckpoint {
  return createRecoveryCheckpoint(
    {
      label,
      reason: 'pre-update',
      settings,
      notes: 'Captured prior to application update for post-update verification and restoration.',
    },
    storage
  );
}

/**
 * Checks whether the application or Developer Mode schema updated since the last launch.
 * Safely verifies schema compatibility, restores compatible preferences (Core appearance,
 * customisation, Developer Mode config), verifies checkpoint checksum integrity, and marks
 * interrupted/executing tasks as needing review instead of auto-resuming sensitive actions.
 */
export function checkAndReconcileAfterUpdate(
  currentAppVersion: string,
  currentSettings: NexusSettings,
  storage?: StorageLike
): {
  report: UpdateRestorationReport;
  restoredSettingsPartial: Partial<NexusSettings>;
} {
  const meta = loadDevMeta(storage, currentAppVersion);
  const previousAppVersion = meta.lastKnownAppVersion || meta.appVersion;
  const previousSchemaVersion = meta.lastKnownSchemaVersion || meta.schemaVersion;
  const detectedUpdate =
    previousAppVersion !== currentAppVersion || previousSchemaVersion !== DEV_SCHEMA_VERSION;
  const schemaCompatible = previousSchemaVersion <= DEV_SCHEMA_VERSION;

  const checkpoints = loadDevCheckpoints(storage);
  const latestCheckpoint = checkpoints[0];
  const restoredFields: string[] = [];
  const skippedFields: string[] = [];
  const notes: string[] = [];
  let restoredSettingsPartial: Partial<NexusSettings> = {};
  let checksumVerified = true;

  if (detectedUpdate) {
    notes.push(`Detected version transition ${previousAppVersion} → ${currentAppVersion}.`);
  }

  if (latestCheckpoint) {
    checksumVerified = verifyCheckpointIntegrity(latestCheckpoint);
    if (!checksumVerified) {
      notes.push(`Latest checkpoint ${latestCheckpoint.id} failed integrity checksum verification; skipped auto-restore.`);
      skippedFields.push('preferencesSnapshot (checksum mismatch)');
    } else if (detectedUpdate && schemaCompatible && latestCheckpoint.preferencesSnapshot) {
      const restored = restorePreferencesFromCheckpoint(latestCheckpoint, currentSettings);
      restoredSettingsPartial = restored.nextSettings;
      restoredFields.push(...restored.restoredKeys);
      if (latestCheckpoint.devConfigSnapshot) {
        restoredFields.push('developerModeConfig');
      }
      if (restoredFields.length > 0) {
        notes.push(`Restored ${restoredFields.length} compatible preference field(s) from ${latestCheckpoint.id}.`);
      }
    }
  } else if (detectedUpdate) {
    notes.push('No prior checkpoint found to restore from; keeping current local preferences.');
  }

  // Safety rule: never auto-resume executing or sensitive actions after an update
  const tasks = loadDevTasks(storage);
  let pendingTasksFlaggedForReview = 0;
  if (detectedUpdate && tasks.length > 0) {
    const updatedTasks = tasks.map((task) => {
      if (task.status === 'executing') {
        pendingTasksFlaggedForReview += 1;
        return {
          ...task,
          status: 'awaiting_approval' as const,
          requiresReviewAfterUpdate: true,
          errorNote: 'Paused automatically after application update; review before resuming.',
          updatedAtIso: new Date().toISOString(),
        };
      }
      if (task.status === 'approved' || task.status === 'awaiting_approval') {
        pendingTasksFlaggedForReview += 1;
        return {
          ...task,
          requiresReviewAfterUpdate: true,
        };
      }
      return task;
    });
    if (pendingTasksFlaggedForReview > 0) {
      saveDevTasks(updatedTasks, storage);
      notes.push(
        `Flagged ${pendingTasksFlaggedForReview} pending/active task(s) for review; no sensitive action was auto-resumed.`
      );
    }
  }

  if (detectedUpdate) {
    saveDevMeta(
      {
        ...meta,
        appVersion: currentAppVersion,
        schemaVersion: DEV_SCHEMA_VERSION,
        lastKnownAppVersion: currentAppVersion,
        lastKnownSchemaVersion: DEV_SCHEMA_VERSION,
      },
      storage
    );
    appendDevAuditLog(
      'post_update_reconciliation',
      checksumVerified ? 'info' : 'warn',
      `Update continuity check ${previousAppVersion} → ${currentAppVersion}: schema ${schemaCompatible ? 'compatible' : 'incompatible'}, checksum ${checksumVerified ? 'valid' : 'mismatch'}.`,
      latestCheckpoint?.id,
      storage
    );
  }

  const report: UpdateRestorationReport = {
    detectedUpdate,
    previousAppVersion,
    currentAppVersion,
    previousSchemaVersion,
    currentSchemaVersion: DEV_SCHEMA_VERSION,
    schemaCompatible,
    restoredFields,
    skippedFields,
    pendingTasksFlaggedForReview,
    checksumVerified,
    sourceCheckpointId: latestCheckpoint?.id,
    conflictStatus: 'unknown',
    notes,
    checkedAtIso: new Date().toISOString(),
  };

  return { report, restoredSettingsPartial };
}

export function classifyUpdateCategory(description: string): UpdateCategory {
  const lower = description.toLowerCase();
  if (/(apk|android release|app update|play store|install package|version bump)/.test(lower)) {
    return 'app';
  }
  if (/(schema|migration|firestore\.rules|blueprint|database column)/.test(lower)) {
    return 'db-schema';
  }
  if (/(memory|knowledge|profile|persona|training|conversation)/.test(lower)) {
    return 'knowledge-base';
  }
  if (/(theme|core appearance|widget|settings|customis|customiz|preset|accent)/.test(lower)) {
    return 'config';
  }
  return 'dev-project';
}
