/**
 * NEXUS Phase 5.5 — Local Feedback & Preference Store
 *
 * Mirrors the `conversationStore.ts` / `ragStore.ts` injectable driver pattern:
 *   - Browser default: IndexedDB (`nexus_feedback_vault_v1`)
 *   - Fallback: localStorage (`nexus_feedback_snapshot_v1`)
 *   - Test/Node: injectable in-memory driver
 *
 * Privacy & reliability:
 *   - Stored strictly locally on-device by default.
 *   - Separate from Conversation History, Memory Vault, and RAG Documents.
 *   - Detects and recovers cleanly from corrupted serialized snapshots.
 *   - Never logs private feedback explanations, corrections, or secrets.
 */

import {
  FEEDBACK_SCHEMA_VERSION,
  type ApprovedUserPreference,
  type FeedbackCategory,
  type FeedbackQualityTag,
  type FeedbackRecord,
  type FeedbackStorageUsage,
  type FeedbackStoreSnapshot,
  type FeedbackTaskType,
  type PreferenceRecommendation,
  type RecommendationKind,
  type RecommendationStatus,
} from './feedbackTypes.ts';

const DB_NAME = 'nexus_feedback_vault_v1';
const DB_VERSION = 1;
const STORE_NAME = 'snapshot';
const SNAPSHOT_KEY = 'primary';
const LS_FALLBACK_KEY = 'nexus_feedback_snapshot_v1';

const VALID_CATEGORIES = new Set<FeedbackCategory>([
  'positive',
  'negative',
  'correction',
  'preferred_answer',
  'task_success',
  'task_failure',
]);

const VALID_QUALITY_TAGS = new Set<FeedbackQualityTag>([
  'too_verbose',
  'too_brief',
  'inaccurate',
  'off_topic',
  'tone_mismatch',
  'incomplete_steps',
  'formatting_issue',
  'tool_failure',
  'helpful',
  'accurate',
  'well_structured',
  'other',
]);

const VALID_TASK_TYPES = new Set<FeedbackTaskType>([
  'chat',
  'coding',
  'summary',
  'planning',
  'automation',
  'rag',
  'other',
]);

const VALID_REC_KINDS = new Set<RecommendationKind>([
  'preference',
  'quality_alert',
  'task_pattern',
]);

const VALID_REC_STATUSES = new Set<RecommendationStatus>([
  'pending',
  'approved',
  'rejected',
]);

export interface FeedbackStorageDriver {
  readonly backend: 'IndexedDB' | 'localStorage' | 'memory';
  load(): Promise<string | null>;
  save(serialized: string): Promise<void>;
  clear(): Promise<void>;
}

export function createEmptyFeedbackSnapshot(): FeedbackStoreSnapshot {
  return {
    schemaVersion: FEEDBACK_SCHEMA_VERSION,
    enabled: true,
    records: [],
    recommendations: [],
    approvedPreferences: [],
    updatedAt: new Date().toISOString(),
  };
}

export function createInMemoryFeedbackDriver(): FeedbackStorageDriver {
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

function createLocalStorageFeedbackDriver(): FeedbackStorageDriver {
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

function openFeedbackIndexedDb(): Promise<IDBDatabase> {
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
    req.onerror = () => reject(req.error ?? new Error('Failed to open feedback IndexedDB'));
  });
}

function createIndexedDbFeedbackDriver(): FeedbackStorageDriver {
  return {
    backend: 'IndexedDB',
    async load() {
      const db = await openFeedbackIndexedDb();
      return new Promise<string | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(SNAPSHOT_KEY);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => reject(req.error ?? new Error('Feedback IndexedDB read failed'));
      });
    },
    async save(serialized: string) {
      const db = await openFeedbackIndexedDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(serialized, SNAPSHOT_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('Feedback IndexedDB write failed'));
      });
    },
    async clear() {
      const db = await openFeedbackIndexedDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.delete(SNAPSHOT_KEY);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('Feedback IndexedDB clear failed'));
      });
    },
  };
}

export function createDefaultFeedbackDriver(): FeedbackStorageDriver {
  if (typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB) {
    return createIndexedDbFeedbackDriver();
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    return createLocalStorageFeedbackDriver();
  }
  return createInMemoryFeedbackDriver();
}

function isValidRecord(raw: unknown): raw is FeedbackRecord {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<FeedbackRecord>;
  return (
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    typeof r.createdAt === 'string' &&
    typeof r.fingerprint === 'string' &&
    r.category !== undefined &&
    VALID_CATEGORIES.has(r.category) &&
    r.value !== undefined
  );
}

function isValidRecommendation(raw: unknown): raw is PreferenceRecommendation {
  if (!raw || typeof raw !== 'object') return false;
  const rec = raw as Partial<PreferenceRecommendation>;
  return (
    typeof rec.id === 'string' &&
    typeof rec.key === 'string' &&
    typeof rec.title === 'string' &&
    typeof rec.proposedValue === 'string' &&
    rec.kind !== undefined &&
    VALID_REC_KINDS.has(rec.kind) &&
    rec.status !== undefined &&
    VALID_REC_STATUSES.has(rec.status) &&
    Array.isArray(rec.supportingFeedbackIds)
  );
}

function isValidApprovedPreference(raw: unknown): raw is ApprovedUserPreference {
  if (!raw || typeof raw !== 'object') return false;
  const pref = raw as Partial<ApprovedUserPreference>;
  return (
    typeof pref.id === 'string' &&
    typeof pref.key === 'string' &&
    typeof pref.value === 'string' &&
    typeof pref.sourceRecommendationId === 'string' &&
    Array.isArray(pref.supportingFeedbackIds)
  );
}

export function parseAndRecoverFeedbackSnapshot(raw: string | null): {
  snapshot: FeedbackStoreSnapshot;
  recoveredFromCorruption: boolean;
  droppedEntries: number;
} {
  if (!raw) {
    return {
      snapshot: createEmptyFeedbackSnapshot(),
      recoveredFromCorruption: false,
      droppedEntries: 0,
    };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return {
        snapshot: createEmptyFeedbackSnapshot(),
        recoveredFromCorruption: true,
        droppedEntries: 0,
      };
    }

    const obj = parsed as Partial<FeedbackStoreSnapshot>;
    if (
      !Array.isArray(obj.records) ||
      !Array.isArray(obj.recommendations) ||
      !Array.isArray(obj.approvedPreferences)
    ) {
      return {
        snapshot: createEmptyFeedbackSnapshot(),
        recoveredFromCorruption: true,
        droppedEntries: 0,
      };
    }

    let droppedEntries = 0;
    const records: FeedbackRecord[] = [];
    for (const rawRec of obj.records) {
      if (!isValidRecord(rawRec)) {
        droppedEntries += 1;
        continue;
      }
      const privacyScope =
        rawRec.privacyScope === 'cloud-authorized' ? 'cloud-authorized' : 'local-only';
      const taskType = VALID_TASK_TYPES.has(rawRec.taskType) ? rawRec.taskType : 'other';
      const qualityTags = Array.isArray(rawRec.qualityTags)
        ? rawRec.qualityTags.filter((t): t is FeedbackQualityTag => VALID_QUALITY_TAGS.has(t))
        : [];
      records.push({
        ...rawRec,
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        knowledgeLayer: 'feedback_learning',
        isModelTraining: false,
        taskType,
        qualityTags,
        privacyScope,
        allowCloudUpload:
          privacyScope === 'cloud-authorized' ? Boolean(rawRec.allowCloudUpload) : false,
        redactedFields: Array.isArray(rawRec.redactedFields)
          ? rawRec.redactedFields.filter((f): f is string => typeof f === 'string')
          : [],
      });
    }

    const recommendations: PreferenceRecommendation[] = [];
    for (const rawRec of obj.recommendations) {
      if (!isValidRecommendation(rawRec)) {
        droppedEntries += 1;
        continue;
      }
      recommendations.push({
        ...rawRec,
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        knowledgeLayer: 'feedback_learning',
        isModelTraining: false,
        confidence:
          typeof rawRec.confidence === 'number' && Number.isFinite(rawRec.confidence)
            ? Math.max(0, Math.min(1, rawRec.confidence))
            : 0,
        supportingFeedbackIds: rawRec.supportingFeedbackIds.filter(
          (id): id is string => typeof id === 'string'
        ),
        evidenceCount:
          typeof rawRec.evidenceCount === 'number' ? Math.max(0, rawRec.evidenceCount) : 0,
        contradictingCount:
          typeof rawRec.contradictingCount === 'number'
            ? Math.max(0, rawRec.contradictingCount)
            : 0,
        providerBreakdown:
          rawRec.providerBreakdown && typeof rawRec.providerBreakdown === 'object'
            ? rawRec.providerBreakdown
            : {},
      });
    }

    const approvedPreferences: ApprovedUserPreference[] = [];
    for (const rawPref of obj.approvedPreferences) {
      if (!isValidApprovedPreference(rawPref)) {
        droppedEntries += 1;
        continue;
      }
      approvedPreferences.push({
        ...rawPref,
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        knowledgeLayer: 'feedback_learning',
        isModelTraining: false,
        active: typeof rawPref.active === 'boolean' ? rawPref.active : true,
        supportingFeedbackIds: rawPref.supportingFeedbackIds.filter(
          (id): id is string => typeof id === 'string'
        ),
      });
    }

    return {
      snapshot: {
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
        records,
        recommendations,
        approvedPreferences,
        updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
      },
      recoveredFromCorruption: false,
      droppedEntries,
    };
  } catch {
    return {
      snapshot: createEmptyFeedbackSnapshot(),
      recoveredFromCorruption: true,
      droppedEntries: 0,
    };
  }
}

export function estimateFeedbackBytes(snapshot: FeedbackStoreSnapshot): number {
  const serialized = JSON.stringify(snapshot);
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(serialized).byteLength;
  }
  return serialized.length * 2;
}

export function calculateFeedbackStorageUsage(
  snapshot: FeedbackStoreSnapshot
): FeedbackStorageUsage {
  return {
    recordCount: snapshot.records.length,
    recommendationCount: snapshot.recommendations.length,
    approvedPreferenceCount: snapshot.approvedPreferences.length,
    estimatedBytes: estimateFeedbackBytes(snapshot),
  };
}
