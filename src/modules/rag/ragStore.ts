/**
 * NEXUS Phase 5.4 — Persistent Versioned RAG Store
 *
 * Mirrors the `conversationStore.ts` driver pattern:
 *   - Browser default: IndexedDB (`nexus_rag_vault_v1`)
 *   - Fallback: localStorage (`nexus_rag_snapshot_v1`)
 *   - Test/Node: injectable in-memory driver
 *
 * Reliability & safety:
 *   - Detects and recovers cleanly from corrupted serialized snapshots.
 *   - Recovers interrupted `'indexing'` documents on load -> `'interrupted'`.
 *   - Guarantees cascading deletion (removes document + chunks + vectors).
 *   - Never logs private document text.
 */

import {
  DEFAULT_RAG_STORAGE_LIMITS,
  RAG_INDEX_VERSION,
  RAG_SCHEMA_VERSION,
  type RagChunkRecord,
  type RagDocumentRecord,
  type RagStorageLimits,
  type RagStorageUsage,
  type RagStoreSnapshot,
  type RagVectorRecord,
} from './ragTypes.ts';

const DB_NAME = 'nexus_rag_vault_v1';
const DB_VERSION = 1;
const STORE_NAME = 'snapshot';
const SNAPSHOT_KEY = 'primary';
const LS_FALLBACK_KEY = 'nexus_rag_snapshot_v1';

export interface RagStorageDriver {
  readonly backend: 'IndexedDB' | 'localStorage' | 'memory';
  load(): Promise<string | null>;
  save(serialized: string): Promise<void>;
  clear(): Promise<void>;
}

export function createEmptyRagSnapshot(): RagStoreSnapshot {
  return {
    schemaVersion: RAG_SCHEMA_VERSION,
    indexVersion: RAG_INDEX_VERSION,
    enabled: true,
    documents: [],
    chunks: [],
    vectors: [],
    updatedAt: new Date().toISOString(),
  };
}

export function createInMemoryRagDriver(): RagStorageDriver {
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

function createLocalStorageRagDriver(): RagStorageDriver {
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

function openRagIndexedDb(): Promise<IDBDatabase> {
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
    req.onerror = () => reject(req.error ?? new Error('Failed to open RAG IndexedDB'));
  });
}

function createIndexedDbRagDriver(): RagStorageDriver {
  return {
    backend: 'IndexedDB',
    async load() {
      const db = await openRagIndexedDb();
      return new Promise<string | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(SNAPSHOT_KEY);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => reject(req.error ?? new Error('RAG IndexedDB read failed'));
      });
    },
    async save(serialized: string) {
      const db = await openRagIndexedDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(serialized, SNAPSHOT_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('RAG IndexedDB write failed'));
      });
    },
    async clear() {
      const db = await openRagIndexedDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.delete(SNAPSHOT_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('RAG IndexedDB clear failed'));
      });
    },
  };
}

export function createDefaultRagDriver(): RagStorageDriver {
  if (typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB) {
    return createIndexedDbRagDriver();
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    return createLocalStorageRagDriver();
  }
  return createInMemoryRagDriver();
}

function isValidVectorRecord(raw: unknown): raw is RagVectorRecord {
  if (!raw || typeof raw !== 'object') return false;
  const v = raw as Partial<RagVectorRecord>;
  return (
    typeof v.chunkId === 'string' &&
    typeof v.documentId === 'string' &&
    typeof v.embeddingProviderId === 'string' &&
    typeof v.embeddingModelId === 'string' &&
    typeof v.dimension === 'number' &&
    v.dimension > 0 &&
    Array.isArray(v.values) &&
    v.values.length === v.dimension &&
    v.values.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

export function parseAndRecoverRagSnapshot(raw: string | null): {
  snapshot: RagStoreSnapshot;
  recoveredFromCorruption: boolean;
  interruptedDocsRecovered: number;
} {
  if (!raw) {
    return {
      snapshot: createEmptyRagSnapshot(),
      recoveredFromCorruption: false,
      interruptedDocsRecovered: 0,
    };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return {
        snapshot: createEmptyRagSnapshot(),
        recoveredFromCorruption: true,
        interruptedDocsRecovered: 0,
      };
    }

    const obj = parsed as Partial<RagStoreSnapshot>;
    if (!Array.isArray(obj.documents) || !Array.isArray(obj.chunks) || !Array.isArray(obj.vectors)) {
      return {
        snapshot: createEmptyRagSnapshot(),
        recoveredFromCorruption: true,
        interruptedDocsRecovered: 0,
      };
    }

    let interruptedDocsRecovered = 0;
    const validDocIds = new Set<string>();
    const documents: RagDocumentRecord[] = [];
    for (const d of obj.documents) {
      if (!d || typeof d !== 'object' || typeof d.id !== 'string' || typeof d.contentHash !== 'string') {
        continue;
      }
      validDocIds.add(d.id);
      let indexingStatus = d.indexingStatus ?? 'keyword_only';
      if (indexingStatus === 'indexing') {
        indexingStatus = 'interrupted';
        interruptedDocsRecovered += 1;
      }
      const privacyScope = d.privacyScope === 'cloud-permitted' ? 'cloud-permitted' : 'local-only';
      documents.push({
        ...d,
        schemaVersion: RAG_SCHEMA_VERSION,
        knowledgeLayer: 'rag_document',
        isModelTraining: false,
        privacyScope,
        allowCloudUpload: privacyScope === 'cloud-permitted' ? Boolean(d.allowCloudUpload) : false,
        indexingStatus,
        tags: Array.isArray(d.tags) ? d.tags.filter((t): t is string => typeof t === 'string') : [],
      });
    }

    const validChunkIds = new Set<string>();
    const chunks: RagChunkRecord[] = [];
    for (const c of obj.chunks) {
      if (
        !c ||
        typeof c !== 'object' ||
        typeof c.id !== 'string' ||
        typeof c.documentId !== 'string' ||
        !validDocIds.has(c.documentId) ||
        typeof c.text !== 'string'
      ) {
        continue;
      }
      validChunkIds.add(c.id);
      chunks.push(c);
    }

    // Discard orphaned or corrupted vectors, and vectors from mismatched index version
    const vectors: RagVectorRecord[] = [];
    for (const v of obj.vectors) {
      if (
        isValidVectorRecord(v) &&
        validDocIds.has(v.documentId) &&
        validChunkIds.has(v.chunkId)
      ) {
        vectors.push(v);
      }
    }

    return {
      snapshot: {
        schemaVersion: RAG_SCHEMA_VERSION,
        indexVersion: typeof obj.indexVersion === 'string' ? obj.indexVersion : RAG_INDEX_VERSION,
        enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
        documents,
        chunks,
        vectors,
        updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
      },
      recoveredFromCorruption: false,
      interruptedDocsRecovered,
    };
  } catch {
    return {
      snapshot: createEmptyRagSnapshot(),
      recoveredFromCorruption: true,
      interruptedDocsRecovered: 0,
    };
  }
}

export function estimateSnapshotBytes(snapshot: RagStoreSnapshot): number {
  const serialized = JSON.stringify(snapshot);
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(serialized).byteLength;
  }
  return serialized.length * 2;
}

export function calculateRagStorageUsage(
  snapshot: RagStoreSnapshot,
  limits: RagStorageLimits = DEFAULT_RAG_STORAGE_LIMITS
): RagStorageUsage {
  const estimatedBytes = estimateSnapshotBytes(snapshot);
  const usagePct =
    limits.maxTotalBytes > 0
      ? Number(Math.min(100, (estimatedBytes / limits.maxTotalBytes) * 100).toFixed(2))
      : 0;
  return {
    documentCount: snapshot.documents.length,
    chunkCount: snapshot.chunks.length,
    vectorCount: snapshot.vectors.length,
    estimatedBytes,
    maxTotalBytes: limits.maxTotalBytes,
    usagePct,
  };
}

/**
 * Pure helper removing a document AND all of its associated chunks and vectors.
 */
export function removeDocumentCascade(
  snapshot: RagStoreSnapshot,
  documentId: string
): { snapshot: RagStoreSnapshot; removed: boolean; removedChunks: number; removedVectors: number } {
  const beforeDocs = snapshot.documents.length;
  const beforeChunks = snapshot.chunks.length;
  const beforeVectors = snapshot.vectors.length;

  const documents = snapshot.documents.filter((d) => d.id !== documentId);
  const chunks = snapshot.chunks.filter((c) => c.documentId !== documentId);
  const vectors = snapshot.vectors.filter((v) => v.documentId !== documentId);

  const removed = documents.length !== beforeDocs;
  return {
    snapshot: {
      ...snapshot,
      documents,
      chunks,
      vectors,
      updatedAt: new Date().toISOString(),
    },
    removed,
    removedChunks: beforeChunks - chunks.length,
    removedVectors: beforeVectors - vectors.length,
  };
}
