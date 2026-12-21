import { apiUrl } from '../../core/nativeBridge';
import { getApiAuthHeaders } from '../../core/apiAuth';
import type {
  GeminiModelId,
  MemoryCategory,
  MemoryEntry,
  MemoryExpirationPolicy,
  MemoryFactStatus,
  MemoryLayer,
} from '../../core/types';
import { resolveModelForTask } from '../ai/modelManager';
import { recordTimelineEvent } from '../timeline/timelineStore';
import {
  buildKnowledgeGraphFromMemories,
  clearKnowledgeGraphCache,
  createLocalKnowledgeGraphProvider,
  loadKnowledgeGraphSnapshot,
} from './knowledgeGraph';
import {
  checkContradiction,
  computeEntrySimilarity,
  computeMemoryStats,
  ingestMemoryCandidates,
  isLowValueStatement,
  resolveConflictPair,
  retrieveMemoriesForTask,
  setWorkingMemoryItem,
} from './memoryEngine';
import { computeVaultChecksum, filterSensitiveMemoryContent } from './memoryPrivacy';
import {
  buildVaultEnvelope,
  computeExpiresAt,
  enforceMemoryStorageLimits,
  inferExpirationPolicy,
  inferFactStatus,
  inferMemoryLayer,
  migrateMemoryEntry,
  migrateMemoryPayload,
  validateMemoryVault,
} from './memorySchema';
import {
  DEFAULT_MEMORY_STORAGE_LIMITS,
  MEMORY_SCHEMA_VERSION,
  type ConflictResolutionAction,
  type MemoryBackupSnapshotV2,
  type MemoryCandidate,
  type MemoryIngestionReport,
  type MemoryIntegrityReport,
  type MemoryRetrievalRequest,
  type MemoryRetrievalResult,
  type MemoryStats,
} from './memoryTypes';

export {
  buildKnowledgeGraphFromMemories,
  clearKnowledgeGraphCache,
  computeMemoryStats,
  createLocalKnowledgeGraphProvider,
  enforceMemoryStorageLimits,
  filterSensitiveMemoryContent,
  ingestMemoryCandidates,
  loadKnowledgeGraphSnapshot,
  migrateMemoryEntry,
  migrateMemoryPayload,
  resolveConflictPair,
  retrieveMemoriesForTask,
  setWorkingMemoryItem,
  validateMemoryVault,
};
export * from './memoryTypes';

const DB_NAME = 'nexus_memory_db_v1';
const STORE_NAME = 'memories';
const FALLBACK_KEY = 'nexus_memory_vault_v1';
const BACKUP_KEY = 'nexus_memory_backups_v1';

export const ALL_MEMORY_CATEGORIES: { id: MemoryCategory; label: string }[] = [
  { id: 'fact', label: 'Personal Facts' },
  { id: 'preference', label: 'Preferences' },
  { id: 'behavioral', label: 'Behavioral Instructions' },
  { id: 'goal', label: 'Long-term Goals' },
  { id: 'project', label: 'Projects' },
  { id: 'skill', label: 'Skills' },
  { id: 'procedural', label: 'Procedural Knowledge' },
  { id: 'app-context', label: 'App Context' },
  { id: 'device-context', label: 'Device Context' },
  { id: 'insight', label: 'Conversation Insights' },
  { id: 'correction', label: 'Learned Corrections' },
  { id: 'workflow', label: 'Workflows' },
  { id: 'short-term', label: 'Short-term Context' },
  { id: 'event', label: 'Important Events' },
  { id: 'vision', label: 'Vision & Objectives' },
  { id: 'note', label: 'Notes' },
  { id: 'shortcut', label: 'Shortcuts' },
  { id: 'roblox', label: 'Roblox Games' },
  { id: 'macro', label: 'Macros' },
];

const VALID_CATEGORIES = new Set<MemoryCategory>(ALL_MEMORY_CATEGORIES.map((c) => c.id));

export interface MemoryBackupSnapshot extends Partial<MemoryBackupSnapshotV2> {
  id: string;
  timestamp: string;
  count: number;
  reason: string;
  entries: MemoryEntry[];
}

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function openMemoryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    // Keep DB version 1 & object store 'memories' so existing IndexedDB data is preserved with zero lock/reset risk.
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

const CORRUPTION_QUARANTINE_KEY = 'nexus_memory_quarantine_v1';
let lastCorruptionReport: { detectedAt: string; reason: string; byteLength: number } | null = null;

export function getLastMemoryCorruptionReport(): {
  detectedAt: string;
  reason: string;
  byteLength: number;
} | null {
  return lastCorruptionReport ? { ...lastCorruptionReport } : null;
}

function readLocalFallbackEnvelope(): {
  entries: MemoryEntry[];
  migrated: boolean;
  fromVersion: number;
} {
  if (!hasLocalStorage()) return { entries: [], migrated: false, fromVersion: MEMORY_SCHEMA_VERSION };
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(FALLBACK_KEY);
    if (!raw) return { entries: [], migrated: false, fromVersion: MEMORY_SCHEMA_VERSION };
    const parsed = JSON.parse(raw) as unknown;
    const res = migrateMemoryPayload(parsed);
    if (res.droppedCount > 0) {
      lastCorruptionReport = {
        detectedAt: new Date().toISOString(),
        reason: `Dropped ${res.droppedCount} malformed or blocked entry(s) during vault migration.`,
        byteLength: raw.length,
      };
    }
    return { entries: res.entries, migrated: res.migrated, fromVersion: res.fromVersion };
  } catch (err) {
    if (raw) {
      const safePreview = filterSensitiveMemoryContent(raw.slice(0, 200)).text;
      lastCorruptionReport = {
        detectedAt: new Date().toISOString(),
        reason: err instanceof Error ? `Corrupt JSON: ${err.message}` : 'Corrupted memory vault JSON.',
        byteLength: raw.length,
      };
      try {
        window.localStorage.setItem(
          CORRUPTION_QUARANTINE_KEY,
          JSON.stringify({ ...lastCorruptionReport, preview: safePreview })
        );
      } catch {
        // Ignore quota errors
      }
    }
    return { entries: [], migrated: false, fromVersion: MEMORY_SCHEMA_VERSION };
  }
}

function writeLocalFallbackEnvelope(entries: MemoryEntry[], migratedFromVersion?: number): void {
  if (!hasLocalStorage()) return;
  try {
    const envelope = buildVaultEnvelope(entries, migratedFromVersion);
    window.localStorage.setItem(FALLBACK_KEY, JSON.stringify(envelope));
  } catch {
    // Ignore quota errors
  }
}

export function loadMemoryBackups(): MemoryBackupSnapshot[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(BACKUP_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as MemoryBackupSnapshot[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveMemoryBackup(entries: MemoryEntry[], reason: string): MemoryBackupSnapshot | null {
  if (!hasLocalStorage()) return null;
  try {
    const existing = loadMemoryBackups();
    const trimmed = entries.slice(0, DEFAULT_MEMORY_STORAGE_LIMITS.maxEntries);
    const snapshot: MemoryBackupSnapshot = {
      id: `bk-${Date.now()}`,
      schemaVersion: MEMORY_SCHEMA_VERSION,
      timestamp: new Date().toISOString(),
      count: trimmed.length,
      reason,
      integrityChecksum: computeVaultChecksum(trimmed),
      entries: trimmed,
    };
    window.localStorage.setItem(BACKUP_KEY, JSON.stringify([snapshot, ...existing].slice(0, 6)));
    recordTimelineEvent({
      category: 'memory',
      status: 'success',
      title: 'Memory backup created',
      summary: `Saved snapshot (${trimmed.length} entries): ${reason}.`,
      source: 'MemoryService',
      metadata: { count: trimmed.length, schemaVersion: MEMORY_SCHEMA_VERSION },
    });
    return snapshot;
  } catch {
    return null;
  }
}

export function restoreMemoryBackup(backupId: string): MemoryEntry[] | null {
  const backups = loadMemoryBackups();
  const target = backups.find((b) => b.id === backupId);
  if (!target || !Array.isArray(target.entries)) return null;
  const migrated = migrateMemoryPayload(target.entries);
  const limited = enforceMemoryStorageLimits(migrated.entries, DEFAULT_MEMORY_STORAGE_LIMITS);
  buildKnowledgeGraphFromMemories(limited.entries);
  recordTimelineEvent({
    category: 'memory',
    status: 'success',
    title: 'Memory backup restored',
    summary: `Restored ${limited.entries.length} entries from backup (${target.reason}).`,
    source: 'MemoryService',
    metadata: { backupId, restoredCount: limited.entries.length, schemaVersion: MEMORY_SCHEMA_VERSION },
  });
  return sortMemories(limited.entries);
}

export async function loadMemories(): Promise<{
  entries: MemoryEntry[];
  backend: 'IndexedDB' | 'localStorage';
  migratedFromVersion?: number;
}> {
  try {
    const db = await openMemoryDb();
    const rawEntries = await new Promise<unknown[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as unknown[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Read failed'));
    });
    db.close();

    if (rawEntries.length === 0) {
      const local = readLocalFallbackEnvelope();
      if (local.entries.length > 0) {
        const limited = enforceMemoryStorageLimits(local.entries, DEFAULT_MEMORY_STORAGE_LIMITS);
        const sorted = sortMemories(limited.entries);
        if (local.migrated) {
          writeLocalFallbackEnvelope(sorted, local.fromVersion);
          recordTimelineEvent({
            category: 'memory',
            status: 'success',
            title: 'Memory schema migrated',
            summary: `Upgraded ${sorted.length} entries from v${local.fromVersion} to v${MEMORY_SCHEMA_VERSION}.`,
            source: 'MemoryService',
            metadata: { fromVersion: local.fromVersion, toVersion: MEMORY_SCHEMA_VERSION, count: sorted.length },
          });
        }
        buildKnowledgeGraphFromMemories(sorted);
        return {
          entries: sorted,
          backend: 'localStorage',
          migratedFromVersion: local.migrated ? local.fromVersion : undefined,
        };
      }
    }

    const migration = migrateMemoryPayload(rawEntries);
    const limited = enforceMemoryStorageLimits(migration.entries, DEFAULT_MEMORY_STORAGE_LIMITS);
    const sorted = sortMemories(limited.entries);
    writeLocalFallbackEnvelope(sorted, migration.migrated ? migration.fromVersion : undefined);
    buildKnowledgeGraphFromMemories(sorted);

    if (migration.migrated || limited.removedExpired > 0 || limited.removedOverflow > 0) {
      await persistAllMemories(sorted);
      if (migration.migrated) {
        recordTimelineEvent({
          category: 'memory',
          status: 'success',
          title: 'Memory schema migrated',
          summary: `Upgraded ${sorted.length} entries from v${migration.fromVersion} to v${MEMORY_SCHEMA_VERSION}.`,
          source: 'MemoryService',
          metadata: { fromVersion: migration.fromVersion, toVersion: MEMORY_SCHEMA_VERSION, count: sorted.length },
        });
      }
    }

    return {
      entries: sorted,
      backend: 'IndexedDB',
      migratedFromVersion: migration.migrated ? migration.fromVersion : undefined,
    };
  } catch {
    const local = readLocalFallbackEnvelope();
    const limited = enforceMemoryStorageLimits(local.entries, DEFAULT_MEMORY_STORAGE_LIMITS);
    const sorted = sortMemories(limited.entries);
    if (local.migrated) writeLocalFallbackEnvelope(sorted, local.fromVersion);
    buildKnowledgeGraphFromMemories(sorted);
    return {
      entries: sorted,
      backend: 'localStorage',
      migratedFromVersion: local.migrated ? local.fromVersion : undefined,
    };
  }
}

export async function persistAllMemories(entries: MemoryEntry[]): Promise<void> {
  const limited = enforceMemoryStorageLimits(entries, DEFAULT_MEMORY_STORAGE_LIMITS);
  const sorted = sortMemories(limited.entries);
  writeLocalFallbackEnvelope(sorted);

  try {
    const db = await openMemoryDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      for (const item of sorted) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Write failed'));
    });
    db.close();
  } catch {
    // Already mirrored in versioned localStorage envelope
  }
}

export function pruneExpiredMemories(entries: MemoryEntry[]): MemoryEntry[] {
  return enforceMemoryStorageLimits(entries, DEFAULT_MEMORY_STORAGE_LIMITS).entries;
}

export function sortMemories(entries: MemoryEntry[]): MemoryEntry[] {
  return [...entries].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (Boolean(a.supersededById) !== Boolean(b.supersededById)) return a.supersededById ? 1 : -1;
    const impDiff = (b.importance ?? 5) - (a.importance ?? 5);
    if (impDiff !== 0) return impDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function computeSimilarity(a: string, b: string): number {
  return computeEntrySimilarity(a, b);
}

export function searchMemoriesContextual(entries: MemoryEntry[], query: string, limit = 10): MemoryEntry[] {
  const q = query.trim();
  if (!q) return sortMemories(entries).slice(0, limit);
  const result = retrieveMemoriesForTask(entries, {
    query: q,
    limit,
    minScore: 1.8,
    includeOutdated: false,
    includeWorkingMemory: false,
  });
  if (entries.length > 0 && q.length >= 2) {
    recordTimelineEvent({
      category: 'memory',
      status: 'success',
      title: 'Memory retrieval',
      summary: `Found ${result.items.length} matching memory record(s) out of ${entries.length}.`,
      source: 'MemoryService',
      metadata: {
        queryLength: q.length,
        matchCount: result.items.length,
        totalScanned: entries.length,
        estimatedTokens: result.contextSignal.estimatedTokens,
      },
    });
  }
  return result.items.map((item) => item.entry);
}

export interface MemoryConflict {
  type: 'duplicate' | 'contradiction';
  entryA: MemoryEntry;
  entryB: MemoryEntry;
  score: number;
  reason: string;
}

export function isContradictoryPair(a: MemoryEntry, b: MemoryEntry): boolean {
  return checkContradiction(a, b).contradicts;
}

export function detectMemoryConflicts(entries: MemoryEntry[]): MemoryConflict[] {
  const conflicts: MemoryConflict[] = [];
  const active = entries.filter((e) => !e.supersededById);

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      const check = checkContradiction(a, b);
      // Check contradictions BEFORE duplicates so opposing negated statements
      // with high token overlap are never misclassified as duplicates.
      if (check.contradicts) {
        conflicts.push({
          type: 'contradiction',
          entryA: a,
          entryB: b,
          score: check.similarity,
          reason: check.reason ?? `Opposing preference, negation, or conflicting value detected (${Math.round(check.similarity * 100)}% topic overlap).`,
        });
      } else if (check.similarity >= 0.78) {
        conflicts.push({
          type: 'duplicate',
          entryA: a,
          entryB: b,
          score: check.similarity,
          reason: `${Math.round(check.similarity * 100)}% overlapping terms in ${a.category}/${b.category}.`,
        });
      }
    }
  }
  return conflicts.slice(0, 30);
}

export function consolidateMemories(entries: MemoryEntry[]): {
  entries: MemoryEntry[];
  removedCount: number;
  preservedConflicts: number;
} {
  const sorted = sortMemories(entries);
  const kept: MemoryEntry[] = [];
  let removedCount = 0;
  let preservedConflicts = 0;

  for (const item of sorted) {
    // First check if this item is a true (non-contradictory) duplicate of an already-kept entry
    const dupIndex = kept.findIndex(
      (k) =>
        !k.supersededById &&
        !item.supersededById &&
        !isContradictoryPair(k, item) &&
        computeSimilarity(`${k.title} ${k.content}`, `${item.title} ${item.content}`) >= 0.85
    );
    if (dupIndex >= 0) {
      const existing = kept[dupIndex];
      kept[dupIndex] = {
        ...existing,
        importance: Math.max(existing.importance ?? 5, item.importance ?? 5),
        confidence: Math.max(existing.confidence ?? 0.8, item.confidence ?? 0.8),
        pinned: existing.pinned || item.pinned,
        version: (existing.version ?? 1) + 1,
        lastVerifiedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tags: Array.from(new Set([...(existing.tags ?? []), ...(item.tags ?? [])])).slice(0, 12),
      };
      removedCount++;
      continue;
    }

    // Never merge opposing statements; keep both as separate records and link conflictsWithIds
    const conflictIdx = kept.findIndex((k) => !k.supersededById && isContradictoryPair(k, item));
    if (conflictIdx >= 0) {
      preservedConflicts++;
      const other = kept[conflictIdx];
      kept[conflictIdx] = {
        ...other,
        conflictsWithIds: Array.from(new Set([...(other.conflictsWithIds ?? []), item.id])),
      };
      kept.push({
        ...item,
        conflictsWithIds: Array.from(new Set([...(item.conflictsWithIds ?? []), other.id])),
      });
      continue;
    }

    kept.push(item);
  }

  buildKnowledgeGraphFromMemories(kept);
  if (removedCount > 0 || preservedConflicts > 0) {
    recordTimelineEvent({
      category: 'memory',
      status: 'success',
      title: 'Memory consolidation',
      summary: `Merged ${removedCount} duplicate(s), preserved ${preservedConflicts} contradiction(s).`,
      source: 'MemoryService',
      metadata: { removedCount, preservedConflicts, totalAfter: kept.length },
    });
  }
  return { entries: kept, removedCount, preservedConflicts };
}

export function resolveMemoryConflict(
  entries: MemoryEntry[],
  entryAId: string,
  entryBId: string,
  action: ConflictResolutionAction
): MemoryEntry[] {
  const next = resolveConflictPair(entries, entryAId, entryBId, action);
  recordTimelineEvent({
    category: 'memory',
    status: 'success',
    title: 'Memory conflict resolved',
    summary: `Applied "${action}" resolution between two memory entries.`,
    source: 'MemoryService',
    metadata: { action, entryAId, entryBId },
  });
  return next;
}

export function runMemoryMaintenance(entries: MemoryEntry[]): {
  entries: MemoryEntry[];
  removedExpired: number;
  removedOverflow: number;
  cleanedRefs: number;
  integrity: MemoryIntegrityReport;
} {
  const result = enforceMemoryStorageLimits(entries, DEFAULT_MEMORY_STORAGE_LIMITS);
  buildKnowledgeGraphFromMemories(result.entries);
  const integrity = validateMemoryVault(result.entries, DEFAULT_MEMORY_STORAGE_LIMITS);
  if (result.removedExpired > 0 || result.removedOverflow > 0 || result.cleanedRefs > 0) {
    recordTimelineEvent({
      category: 'memory',
      status: 'success',
      title: 'Memory maintenance cleanup',
      summary: `Removed ${result.removedExpired} expired, ${result.removedOverflow} overflow, cleaned ${result.cleanedRefs} stale link(s).`,
      source: 'MemoryService',
      metadata: {
        removedExpired: result.removedExpired,
        removedOverflow: result.removedOverflow,
        cleanedRefs: result.cleanedRefs,
      },
    });
  }
  return { ...result, integrity };
}

export function createMemoryEntry(params: {
  title: string;
  content: string;
  category: MemoryCategory;
  pinned?: boolean;
  importance?: number;
  confidence?: number;
  source?: MemoryEntry['source'];
  tags?: string[];
  expiresAt?: string;
  memoryLayer?: MemoryLayer;
  factStatus?: MemoryFactStatus;
  expirationPolicy?: MemoryExpirationPolicy;
  projectId?: string;
  conversationId?: string;
}): MemoryEntry {
  const now = new Date().toISOString();
  const contentFilter = filterSensitiveMemoryContent(params.content);
  const titleFilter = filterSensitiveMemoryContent(params.title || 'Untitled Note');
  const memoryLayer = inferMemoryLayer(params.category, params.memoryLayer);
  const factStatus = inferFactStatus({
    source: params.source ?? 'user',
    category: params.category,
    content: contentFilter.text,
    explicit: params.factStatus,
  });
  const expirationPolicy = inferExpirationPolicy({
    layer: memoryLayer,
    factStatus,
    expiresAt: params.expiresAt,
    explicit: params.expirationPolicy,
  });
  const expiresAt = params.expiresAt ?? computeExpiresAt(expirationPolicy, now);

  return {
    id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: titleFilter.blocked ? 'Redacted Note' : titleFilter.text.trim() || 'Untitled Note',
    content: contentFilter.blocked
      ? '[BLOCKED_SENSITIVE_VALUE]'
      : contentFilter.text.trim().slice(0, DEFAULT_MEMORY_STORAGE_LIMITS.maxContentChars),
    category: params.category,
    pinned: Boolean(params.pinned),
    importance: params.importance ?? 6,
    confidence: params.confidence ?? (factStatus === 'confirmed-fact' ? 0.95 : 0.85),
    source: params.source ?? 'user',
    tags: params.tags ?? [],
    version: 1,
    expiresAt,
    schemaVersion: MEMORY_SCHEMA_VERSION,
    memoryLayer,
    factStatus,
    expirationPolicy,
    lastVerifiedAt: now,
    projectId: params.projectId?.trim().slice(0, 80) || undefined,
    conversationId: params.conversationId?.trim().slice(0, 100) || undefined,
    outdated: false,
    accessCount: 0,
    redacted: Boolean(contentFilter.redacted || titleFilter.redacted) || undefined,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildMemoryContextForAI(
  entries: MemoryEntry[],
  query?: string,
  opts?: Omit<MemoryRetrievalRequest, 'query'>
): string[] {
  if (query && query.trim()) {
    return retrieveMemoriesForTask(entries, { query, ...opts }).promptLines;
  }
  const active = sortMemories(entries)
    .filter((e) => !e.supersededById && !e.outdated)
    .slice(0, 8);
  return active.map(
    (e) =>
      `[${e.memoryLayer ?? inferMemoryLayer(e.category)}|${e.category}|${e.factStatus ?? 'user-stated'}|imp:${e.importance ?? 5}] ${e.title}: ${e.content}`
  );
}

export function exportMemoryVaultJson(entries: MemoryEntry[]): string {
  const envelope = buildVaultEnvelope(entries);
  const graph = loadKnowledgeGraphSnapshot();
  return JSON.stringify(
    {
      ...envelope,
      exportType: 'nexus-memory-intelligence-vault',
      knowledgeGraph: {
        nodeCount: graph.nodes.length,
        edgeCount: graph.edges.length,
        nodes: graph.nodes,
        edges: graph.edges,
      },
    },
    null,
    2
  );
}

export function parseImportedMemories(rawJson: string): MemoryEntry[] {
  const parsed = JSON.parse(rawJson) as unknown;
  const migration = migrateMemoryPayload(parsed);
  if (
    migration.entries.length === 0 &&
    !Array.isArray(parsed) &&
    !(parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries))
  ) {
    throw new Error('JSON file must contain an array of memory entries or a v2 memory vault envelope.');
  }
  return enforceMemoryStorageLimits(migration.entries, DEFAULT_MEMORY_STORAGE_LIMITS).entries;
}

export function matchMemorySaveCommand(rawText: string): string | null {
  const trimmed = rawText.trim();
  const patterns = [
    /^remember(?:\s+that)?\s+(.+)$/i,
    /^save\s+(?:to\s+)?memory[:\s]+(.+)$/i,
    /^save\s+note[:\s]+(.+)$/i,
  ];
  for (const rx of patterns) {
    const m = rx.exec(trimmed);
    if (m && m[1]?.trim()) {
      return m[1].trim();
    }
  }
  return null;
}

export function extractLocalHeuristicMemories(
  userMessage: string,
  meta?: { conversationId?: string; projectId?: string }
): MemoryEntry[] {
  const text = userMessage.trim();
  if (isLowValueStatement(text)) return [];
  const privacy = filterSensitiveMemoryContent(text);
  if (privacy.blocked) return [];
  const safeText = privacy.text;
  const extracted: MemoryEntry[] = [];

  if (/\b(i prefer|always\s+(?:use|reply|answer|keep)|shorter answers|concise answers|detailed answers)\b/i.test(safeText)) {
    extracted.push(
      createMemoryEntry({
        title: 'Communication / Workflow Preference',
        content: safeText.slice(0, 220),
        category: 'preference',
        memoryLayer: 'preference',
        factStatus: 'user-stated',
        importance: 8,
        confidence: 0.85,
        source: 'auto-learned',
        tags: ['auto', 'preference'],
        conversationId: meta?.conversationId,
        projectId: meta?.projectId,
      })
    );
  } else if (/\b(you made a mistake|wrong|correction|actually i meant|next time)\b/i.test(safeText)) {
    extracted.push(
      createMemoryEntry({
        title: 'Learned Correction',
        content: safeText.slice(0, 220),
        category: 'correction',
        memoryLayer: 'preference',
        factStatus: 'confirmed-fact',
        importance: 9,
        confidence: 0.9,
        source: 'correction',
        tags: ['auto', 'correction'],
        conversationId: meta?.conversationId,
        projectId: meta?.projectId,
      })
    );
  } else if (/\b(my name is|i am working on|my project|my goal is|i live in|i study|i use)\b/i.test(safeText)) {
    const category: MemoryCategory = /goal/i.test(safeText)
      ? 'goal'
      : /project|working on/i.test(safeText)
        ? 'project'
        : 'fact';
    const isTemporary = /\b(temporarily|for now|today|this week)\b/i.test(safeText);
    extracted.push(
      createMemoryEntry({
        title: `Auto-Learned ${category === 'goal' ? 'Goal' : category === 'project' ? 'Project' : 'Fact'}`,
        content: safeText.slice(0, 220),
        category,
        memoryLayer: inferMemoryLayer(category),
        factStatus: isTemporary ? 'temporary' : 'user-stated',
        expirationPolicy: isTemporary ? '7d' : 'never',
        importance: isTemporary ? 5 : 7,
        confidence: isTemporary ? 0.68 : 0.84,
        source: 'auto-learned',
        tags: ['auto', category],
        conversationId: meta?.conversationId,
        projectId: meta?.projectId,
      })
    );
  }
  return extracted;
}

export async function extractMemoriesFromTurn(params: {
  userMessage: string;
  assistantReply: string;
  model?: GeminiModelId;
  conversationId?: string;
  projectId?: string;
}): Promise<MemoryEntry[]> {
  if (isLowValueStatement(params.userMessage)) return [];
  const msgPrivacy = filterSensitiveMemoryContent(params.userMessage);
  if (msgPrivacy.blocked) return [];

  try {
    const routed = resolveModelForTask('memory-extract', params.model);
    const res = await fetch(apiUrl('/api/ai/memory-extract'), {
      method: 'POST',
      headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        userMessage: msgPrivacy.text,
        assistantReply: filterSensitiveMemoryContent(params.assistantReply).text,
        model: routed.model,
      }),
    });
    if (!res.ok) {
      return extractLocalHeuristicMemories(msgPrivacy.text, {
        conversationId: params.conversationId,
        projectId: params.projectId,
      });
    }
    const data = (await res.json()) as {
      memories?: {
        title?: string;
        content?: string;
        category?: MemoryCategory;
        memoryLayer?: MemoryLayer;
        factStatus?: MemoryFactStatus;
        expirationPolicy?: MemoryExpirationPolicy;
        importance?: number;
        confidence?: number;
      }[];
    };
    if (!Array.isArray(data.memories) || data.memories.length === 0) return [];
    const extracted: MemoryEntry[] = [];
    for (const m of data.memories) {
      if (typeof m.content !== 'string' || m.content.trim().length < 8) continue;
      if (isLowValueStatement(m.content)) continue;
      const filter = filterSensitiveMemoryContent(m.content);
      if (filter.blocked) continue;
      extracted.push(
        createMemoryEntry({
          title: m.title || 'Learned Insight',
          content: filter.text.trim(),
          category: m.category && VALID_CATEGORIES.has(m.category) ? m.category : 'insight',
          memoryLayer: m.memoryLayer,
          factStatus: m.factStatus,
          expirationPolicy: m.expirationPolicy,
          importance: typeof m.importance === 'number' ? Math.min(10, Math.max(1, m.importance)) : 7,
          confidence: typeof m.confidence === 'number' ? Math.min(1, Math.max(0, m.confidence)) : 0.82,
          source: 'auto-learned',
          tags: ['auto-learned'],
          conversationId: params.conversationId,
          projectId: params.projectId,
        })
      );
    }
    if (extracted.length > 0) {
      recordTimelineEvent({
        category: 'memory',
        status: 'success',
        title: 'Auto-extracted memories',
        summary: `Extracted ${extracted.length} memory item(s) via ${routed.model}.`,
        source: 'MemoryService',
        metadata: { count: extracted.length, model: routed.model },
      });
    }
    return extracted;
  } catch {
    return extractLocalHeuristicMemories(msgPrivacy.text, {
      conversationId: params.conversationId,
      projectId: params.projectId,
    });
  }
}

export function ingestExtractedMemories(
  existingEntries: MemoryEntry[],
  candidates: MemoryCandidate[]
): MemoryIngestionReport {
  const report = ingestMemoryCandidates(existingEntries, candidates);
  if (
    report.accepted.length > 0 ||
    report.mergedDuplicates.length > 0 ||
    report.preservedContradictions.length > 0 ||
    report.blockedSensitive.length > 0
  ) {
    recordTimelineEvent({
      category: 'memory',
      status: report.blockedSensitive.length > 0 ? 'pending' : 'success',
      title: 'Memory ingestion',
      summary: `Saved ${report.accepted.length}, merged ${report.mergedDuplicates.length} duplicate(s), flagged ${report.preservedContradictions.length} contradiction(s), blocked ${report.blockedSensitive.length} sensitive item(s).`,
      source: 'MemoryEngine',
      metadata: {
        accepted: report.accepted.length,
        mergedDuplicates: report.mergedDuplicates.length,
        contradictions: report.preservedContradictions.length,
        blockedSensitive: report.blockedSensitive.length,
      },
    });
  }
  return report;
}

export function getMemoryEngineStats(entries: MemoryEntry[]): MemoryStats {
  return computeMemoryStats(entries);
}
