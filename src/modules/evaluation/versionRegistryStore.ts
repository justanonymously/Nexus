/**
 * NEXUS Phase 5.7 — Persistent Model Version Registry Store
 *
 * Mirrors the injectable local storage driver pattern (`conversationStore.ts`,
 * `ragStore.ts`, `feedbackStore.ts`, `datasetStore.ts`):
 *   - Browser default: IndexedDB (`nexus_model_versions_v1`)
 *   - Fallback: localStorage (`nexus_model_versions_snapshot_v1`)
 *   - Node/Tests: injectable in-memory driver
 *
 * Recovers cleanly from corrupted snapshots while preserving valid audit history.
 */

import {
  EVAL_SCHEMA_VERSION,
  type EvaluationRunResult,
  type ModelAuditEvent,
  type ModelVersionEntry,
  type ModelVersionStatus,
  type VersionRegistrySnapshot,
} from './evaluationTypes.ts';

const DB_NAME = 'nexus_model_versions_v1';
const DB_VERSION = 1;
const STORE_NAME = 'snapshot';
const SNAPSHOT_KEY = 'primary';
const LS_FALLBACK_KEY = 'nexus_model_versions_snapshot_v1';

const VALID_STATUSES = new Set<ModelVersionStatus>([
  'candidate',
  'evaluating',
  'approved',
  'active',
  'rejected',
  'retired',
  'rollback',
]);

export interface VersionStorageDriver {
  readonly backend: 'IndexedDB' | 'localStorage' | 'memory';
  load(): Promise<string | null>;
  save(serialized: string): Promise<void>;
  clear(): Promise<void>;
}

export function createEmptyVersionSnapshot(): VersionRegistrySnapshot {
  return {
    schemaVersion: EVAL_SCHEMA_VERSION,
    versions: [],
    evaluationRuns: [],
    auditTrail: [],
    activeVersionId: null,
    lastStableVersionId: null,
    updatedAt: new Date().toISOString(),
  };
}

export function createInMemoryVersionDriver(): VersionStorageDriver {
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

function createLocalStorageVersionDriver(): VersionStorageDriver {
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

function openVersionIndexedDb(): Promise<IDBDatabase> {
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
    req.onerror = () => reject(req.error ?? new Error('Failed to open model version IndexedDB'));
  });
}

function createIndexedDbVersionDriver(): VersionStorageDriver {
  return {
    backend: 'IndexedDB',
    async load() {
      const db = await openVersionIndexedDb();
      return new Promise<string | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(SNAPSHOT_KEY);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => reject(req.error ?? new Error('Model version IndexedDB read failed'));
      });
    },
    async save(serialized: string) {
      const db = await openVersionIndexedDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(serialized, SNAPSHOT_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('Model version IndexedDB write failed'));
      });
    },
    async clear() {
      const db = await openVersionIndexedDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.delete(SNAPSHOT_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('Model version IndexedDB clear failed'));
      });
    },
  };
}

export function createDefaultVersionDriver(): VersionStorageDriver {
  if (typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB) {
    return createIndexedDbVersionDriver();
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    return createLocalStorageVersionDriver();
  }
  return createInMemoryVersionDriver();
}

function isValidVersionEntry(raw: unknown): raw is ModelVersionEntry {
  if (!raw || typeof raw !== 'object') return false;
  const v = raw as Partial<ModelVersionEntry>;
  return (
    typeof v.id === 'string' &&
    v.id.length > 0 &&
    typeof v.providerId === 'string' &&
    typeof v.modelId === 'string' &&
    v.modelId.length > 0 &&
    typeof v.baseModelRef === 'string' &&
    v.deploymentStatus !== undefined &&
    VALID_STATUSES.has(v.deploymentStatus) &&
    v.compatibility !== undefined &&
    typeof v.compatibility.compatible === 'boolean' &&
    v.configSnapshot !== undefined &&
    typeof v.configSnapshot.modelId === 'string'
  );
}

function isValidEvalRun(raw: unknown): raw is EvaluationRunResult {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<EvaluationRunResult>;
  return (
    typeof r.id === 'string' &&
    typeof r.modelVersionId === 'string' &&
    Array.isArray(r.metrics) &&
    r.gateResult !== undefined
  );
}

function isValidAuditEvent(raw: unknown): raw is ModelAuditEvent {
  if (!raw || typeof raw !== 'object') return false;
  const a = raw as Partial<ModelAuditEvent>;
  return typeof a.id === 'string' && typeof a.action === 'string' && typeof a.modelVersionId === 'string';
}

export function parseAndRecoverVersionSnapshot(raw: string | null): {
  snapshot: VersionRegistrySnapshot;
  recoveredFromCorruption: boolean;
  droppedEntries: number;
} {
  if (!raw) {
    return {
      snapshot: createEmptyVersionSnapshot(),
      recoveredFromCorruption: false,
      droppedEntries: 0,
    };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return {
        snapshot: createEmptyVersionSnapshot(),
        recoveredFromCorruption: true,
        droppedEntries: 0,
      };
    }

    const obj = parsed as Partial<VersionRegistrySnapshot>;
    if (!Array.isArray(obj.versions) || !Array.isArray(obj.evaluationRuns) || !Array.isArray(obj.auditTrail)) {
      return {
        snapshot: createEmptyVersionSnapshot(),
        recoveredFromCorruption: true,
        droppedEntries: 0,
      };
    }

    let droppedEntries = 0;
    const versions: ModelVersionEntry[] = [];
    const validVersionIds = new Set<string>();
    for (const v of obj.versions) {
      if (!isValidVersionEntry(v)) {
        droppedEntries += 1;
        continue;
      }
      validVersionIds.add(v.id);
      versions.push({
        ...v,
        schemaVersion: EVAL_SCHEMA_VERSION,
        evaluationRunIds: Array.isArray(v.evaluationRunIds)
          ? v.evaluationRunIds.filter((id): id is string => typeof id === 'string')
          : [],
      });
    }

    const evaluationRuns: EvaluationRunResult[] = [];
    for (const r of obj.evaluationRuns) {
      if (!isValidEvalRun(r)) {
        droppedEntries += 1;
        continue;
      }
      evaluationRuns.push(r);
    }

    const auditTrail: ModelAuditEvent[] = [];
    for (const a of obj.auditTrail) {
      if (!isValidAuditEvent(a)) {
        droppedEntries += 1;
        continue;
      }
      auditTrail.push(a);
    }

    const activeVersionId =
      typeof obj.activeVersionId === 'string' && validVersionIds.has(obj.activeVersionId)
        ? obj.activeVersionId
        : null;
    const lastStableVersionId =
      typeof obj.lastStableVersionId === 'string' && validVersionIds.has(obj.lastStableVersionId)
        ? obj.lastStableVersionId
        : null;

    return {
      snapshot: {
        schemaVersion: EVAL_SCHEMA_VERSION,
        versions,
        evaluationRuns,
        auditTrail,
        activeVersionId,
        lastStableVersionId,
        updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
      },
      recoveredFromCorruption: false,
      droppedEntries,
    };
  } catch {
    return {
      snapshot: createEmptyVersionSnapshot(),
      recoveredFromCorruption: true,
      droppedEntries: 0,
    };
  }
}
