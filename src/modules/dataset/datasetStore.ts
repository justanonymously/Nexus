/**
 * NEXUS Phase 5.6 — Local Persistent Dataset Store
 *
 * Mirrors the injectable storage driver pattern (`conversationStore.ts`,
 * `ragStore.ts`, `feedbackStore.ts`):
 *   - Browser default: IndexedDB (`nexus_dataset_vault_v1`)
 *   - Fallback: localStorage (`nexus_dataset_snapshot_v1`)
 *   - Node/Tests: injectable in-memory driver
 *
 * Strictly local-only by default. Recovers cleanly from corrupted snapshots.
 */

import { fnv1aHex } from '../memory/memoryPrivacy.ts';
import {
  DATASET_SCHEMA_VERSION,
  DEFAULT_DATASET_SPLIT_CONFIG,
  type DatasetApprovalStatus,
  type DatasetExampleKind,
  type DatasetExampleRecord,
  type DatasetStoreSnapshot,
  type DatasetVersionRecord,
  type FineTuningModelVersionMetadata,
} from './datasetTypes.ts';

const DB_NAME = 'nexus_dataset_vault_v1';
const DB_VERSION = 1;
const STORE_NAME = 'snapshot';
const SNAPSHOT_KEY = 'primary';
const LS_FALLBACK_KEY = 'nexus_dataset_snapshot_v1';

const VALID_KINDS = new Set<DatasetExampleKind>([
  'positive',
  'correction',
  'preferred_answer',
  'task_success',
]);

const VALID_APPROVALS = new Set<DatasetApprovalStatus>(['pending', 'approved', 'rejected']);

export interface DatasetStorageDriver {
  readonly backend: 'IndexedDB' | 'localStorage' | 'memory';
  load(): Promise<string | null>;
  save(serialized: string): Promise<void>;
  clear(): Promise<void>;
}

export function createEmptyDatasetSnapshot(): DatasetStoreSnapshot {
  return {
    schemaVersion: DATASET_SCHEMA_VERSION,
    datasets: [],
    modelVersions: [],
    updatedAt: new Date().toISOString(),
  };
}

export function createInMemoryDatasetDriver(): DatasetStorageDriver {
  let raw: string | null = null;
  return {
    backend: 'memory',
    async load() {
      return raw;
    },
    async save(serialized: string) {
      raw = serialized;
    },
    async clear() {
      raw = null;
    },
  };
}

function createLocalStorageDatasetDriver(): DatasetStorageDriver {
  return {
    backend: 'localStorage',
    async load() {
      if (typeof window === 'undefined' || !window.localStorage) return null;
      return window.localStorage.getItem(LS_FALLBACK_KEY);
    },
    async save(serialized: string) {
      if (typeof window === 'undefined' || !window.localStorage) return;
      window.localStorage.setItem(LS_FALLBACK_KEY, serialized);
    },
    async clear() {
      if (typeof window === 'undefined' || !window.localStorage) return;
      window.localStorage.removeItem(LS_FALLBACK_KEY);
    },
  };
}

function openDatasetIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window) || !window.indexedDB) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open dataset IndexedDB'));
  });
}

function createIndexedDbDatasetDriver(): DatasetStorageDriver {
  return {
    backend: 'IndexedDB',
    async load() {
      const db = await openDatasetIndexedDb();
      return new Promise<string | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(SNAPSHOT_KEY);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => reject(req.error ?? new Error('Dataset IndexedDB read failed'));
      });
    },
    async save(serialized: string) {
      const db = await openDatasetIndexedDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(serialized, SNAPSHOT_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('Dataset IndexedDB write failed'));
      });
    },
    async clear() {
      const db = await openDatasetIndexedDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.delete(SNAPSHOT_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('Dataset IndexedDB clear failed'));
      });
    },
  };
}

export function createDefaultDatasetDriver(): DatasetStorageDriver {
  if (typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB) {
    return createIndexedDbDatasetDriver();
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    return createLocalStorageDatasetDriver();
  }
  return createInMemoryDatasetDriver();
}

export function computeDatasetChecksum(examples: readonly DatasetExampleRecord[]): string {
  const canonical = examples
    .map((e) => `${e.id}:${e.sourceFeedbackId}:${e.contentHash}:${e.approvalStatus}:${e.split ?? 'none'}`)
    .sort()
    .join('|');
  return fnv1aHex(canonical);
}

function isValidExample(raw: unknown): raw is DatasetExampleRecord {
  if (!raw || typeof raw !== 'object') return false;
  const e = raw as Partial<DatasetExampleRecord>;
  return (
    typeof e.id === 'string' &&
    e.id.length > 0 &&
    typeof e.sourceFeedbackId === 'string' &&
    e.sourceFeedbackId.length > 0 &&
    typeof e.groupKey === 'string' &&
    e.groupKey.length > 0 &&
    typeof e.inputPrompt === 'string' &&
    e.inputPrompt.trim().length > 0 &&
    typeof e.targetOutput === 'string' &&
    e.targetOutput.trim().length > 0 &&
    typeof e.contentHash === 'string' &&
    e.kind !== undefined &&
    VALID_KINDS.has(e.kind) &&
    e.approvalStatus !== undefined &&
    VALID_APPROVALS.has(e.approvalStatus)
  );
}

function isValidModelVersion(raw: unknown): raw is FineTuningModelVersionMetadata {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Partial<FineTuningModelVersionMetadata>;
  return (
    typeof m.id === 'string' &&
    typeof m.baseModelId === 'string' &&
    typeof m.datasetId === 'string' &&
    typeof m.datasetVersion === 'string'
  );
}

export function parseAndRecoverDatasetSnapshot(raw: string | null): {
  snapshot: DatasetStoreSnapshot;
  recoveredFromCorruption: boolean;
  droppedEntries: number;
} {
  if (!raw) {
    return {
      snapshot: createEmptyDatasetSnapshot(),
      recoveredFromCorruption: false,
      droppedEntries: 0,
    };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return {
        snapshot: createEmptyDatasetSnapshot(),
        recoveredFromCorruption: true,
        droppedEntries: 0,
      };
    }

    const obj = parsed as Partial<DatasetStoreSnapshot>;
    if (!Array.isArray(obj.datasets)) {
      return {
        snapshot: createEmptyDatasetSnapshot(),
        recoveredFromCorruption: true,
        droppedEntries: 0,
      };
    }

    let droppedEntries = 0;
    const datasets: DatasetVersionRecord[] = [];
    for (const rawDs of obj.datasets) {
      if (
        !rawDs ||
        typeof rawDs !== 'object' ||
        typeof rawDs.id !== 'string' ||
        typeof rawDs.version !== 'string' ||
        typeof rawDs.name !== 'string' ||
        !Array.isArray(rawDs.examples)
      ) {
        droppedEntries += 1;
        continue;
      }

      const examples: DatasetExampleRecord[] = [];
      for (const ex of rawDs.examples) {
        if (!isValidExample(ex)) {
          droppedEntries += 1;
          continue;
        }
        const privacyScope =
          ex.privacyScope === 'cloud-authorized' ? 'cloud-authorized' : 'local-only';
        examples.push({
          ...ex,
          schemaVersion: DATASET_SCHEMA_VERSION,
          knowledgeLayer: 'training_dataset',
          sourceLayer: 'feedback_learning',
          privacyScope,
          allowCloudUpload:
            privacyScope === 'cloud-authorized' ? Boolean(ex.allowCloudUpload) : false,
          redactedFields: Array.isArray(ex.redactedFields)
            ? ex.redactedFields.filter((f): f is string => typeof f === 'string')
            : [],
          evaluationCategories: Array.isArray(ex.evaluationCategories)
            ? ex.evaluationCategories
            : [],
        });
      }

      const dsPrivacy =
        rawDs.privacyScope === 'cloud-authorized' ? 'cloud-authorized' : 'local-only';
      datasets.push({
        ...rawDs,
        schemaVersion: DATASET_SCHEMA_VERSION,
        knowledgeLayer: 'training_dataset',
        privacyScope: dsPrivacy,
        allowCloudUpload:
          dsPrivacy === 'cloud-authorized' ? Boolean(rawDs.allowCloudUpload) : false,
        examples,
        splitConfig: rawDs.splitConfig ?? { ...DEFAULT_DATASET_SPLIT_CONFIG },
        checksum:
          typeof rawDs.checksum === 'string' && rawDs.checksum.length > 0
            ? rawDs.checksum
            : computeDatasetChecksum(examples),
      });
    }

    const modelVersions: FineTuningModelVersionMetadata[] = [];
    if (Array.isArray(obj.modelVersions)) {
      for (const mv of obj.modelVersions) {
        if (!isValidModelVersion(mv)) {
          droppedEntries += 1;
          continue;
        }
        modelVersions.push({
          ...mv,
          schemaVersion: DATASET_SCHEMA_VERSION,
          trainingExecuted: false,
          autoReplacedBaseModel: false,
        });
      }
    }

    return {
      snapshot: {
        schemaVersion: DATASET_SCHEMA_VERSION,
        datasets,
        modelVersions,
        updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
      },
      recoveredFromCorruption: false,
      droppedEntries,
    };
  } catch {
    return {
      snapshot: createEmptyDatasetSnapshot(),
      recoveredFromCorruption: true,
      droppedEntries: 0,
    };
  }
}
