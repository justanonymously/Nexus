import { apiUrl } from '../../core/nativeBridge';
import type { GeminiModelId, MemoryCategory, MemoryEntry } from '../../core/types';
import { resolveModelForTask } from '../ai/modelManager';
import { recordTimelineEvent } from '../timeline/timelineStore';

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

export interface MemoryBackupSnapshot {
  id: string;
  timestamp: string;
  count: number;
  reason: string;
  entries: MemoryEntry[];
}

function openMemoryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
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

function readLocalFallback(): MemoryEntry[] {
  try {
    const raw = window.localStorage.getItem(FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as MemoryEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalFallback(entries: MemoryEntry[]): void {
  try {
    window.localStorage.setItem(FALLBACK_KEY, JSON.stringify(entries));
  } catch {
    // Ignore quota errors
  }
}

export function loadMemoryBackups(): MemoryBackupSnapshot[] {
  try {
    const raw = window.localStorage.getItem(BACKUP_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as MemoryBackupSnapshot[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveMemoryBackup(entries: MemoryEntry[], reason: string): void {
  try {
    const existing = loadMemoryBackups();
    const snapshot: MemoryBackupSnapshot = {
      id: `bk-${Date.now()}`,
      timestamp: new Date().toISOString(),
      count: entries.length,
      reason,
      entries: entries.slice(0, 200),
    };
    window.localStorage.setItem(BACKUP_KEY, JSON.stringify([snapshot, ...existing].slice(0, 5)));
  } catch {
    // Ignore storage errors
  }
}

export async function loadMemories(): Promise<{
  entries: MemoryEntry[];
  backend: 'IndexedDB' | 'localStorage';
}> {
  try {
    const db = await openMemoryDb();
    const entries = await new Promise<MemoryEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as MemoryEntry[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Read failed'));
    });
    db.close();

    if (entries.length === 0) {
      const local = readLocalFallback();
      if (local.length > 0) {
        return { entries: pruneExpiredMemories(sortMemories(local)), backend: 'localStorage' };
      }
    }
    const sorted = pruneExpiredMemories(sortMemories(entries));
    writeLocalFallback(sorted);
    return { entries: sorted, backend: 'IndexedDB' };
  } catch {
    return { entries: pruneExpiredMemories(sortMemories(readLocalFallback())), backend: 'localStorage' };
  }
}

export async function persistAllMemories(entries: MemoryEntry[]): Promise<void> {
  const sorted = sortMemories(entries);
  writeLocalFallback(sorted);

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
    // Already mirrored in localStorage
  }
}

export function pruneExpiredMemories(entries: MemoryEntry[]): MemoryEntry[] {
  const now = Date.now();
  return entries.filter((e) => {
    if (!e.expiresAt || e.pinned) return true;
    const exp = Date.parse(e.expiresAt);
    return Number.isNaN(exp) || exp > now;
  });
}

export function sortMemories(entries: MemoryEntry[]): MemoryEntry[] {
  return [...entries].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const impDiff = (b.importance ?? 5) - (a.importance ?? 5);
    if (impDiff !== 0) return impDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function tokenize(text: string): Set<string> {
  const stopWords = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'have', 'you', 'your']);
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !stopWords.has(w))
  );
}

export function computeSimilarity(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let overlap = 0;
  for (const word of ta) {
    if (tb.has(word)) overlap++;
  }
  return overlap / Math.min(ta.size, tb.size);
}

export function searchMemoriesContextual(entries: MemoryEntry[], query: string, limit = 10): MemoryEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return sortMemories(entries).slice(0, limit);
  const qTokens = tokenize(q);

  const results = [...entries]
    .map((entry) => {
      const hay = `${entry.title} ${entry.content} ${entry.category} ${(entry.tags ?? []).join(' ')}`.toLowerCase();
      let score = 0;
      if (hay.includes(q)) score += 6;
      const eTokens = tokenize(hay);
      for (const tok of qTokens) {
        if (eTokens.has(tok)) score += 2.5;
      }
      if (entry.pinned) score += 2;
      score += ((entry.importance ?? 5) / 10) * 1.5;
      score += (entry.confidence ?? 0.85) * 0.8;
      return { entry, score };
    })
    .filter((x) => x.score >= 2.2)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.entry);
  if (entries.length > 0 && q.length >= 2) {
    recordTimelineEvent({
      category: 'memory',
      status: 'success',
      title: 'Memory retrieval',
      summary: `Found ${results.length} matching memory record(s) out of ${entries.length}.`,
      source: 'MemoryService',
      metadata: {
        queryLength: q.length,
        matchCount: results.length,
        totalScanned: entries.length,
      },
    });
  }
  return results;
}

export interface MemoryConflict {
  type: 'duplicate' | 'contradiction';
  entryA: MemoryEntry;
  entryB: MemoryEntry;
  score: number;
  reason: string;
}

const NEGATION_RX = /\b(not|never|don't|dont|no|hate|dislike|avoid|stop|without|disabled|disable|off)\b/i;
const OPPOSING_PAIRS: [RegExp, RegExp][] = [
  [/\bshort(?:er)?\b|\bbrief\b|\bconcise\b/i, /\blong(?:er)?\b|\bdetailed\b|\bthorough\b/i],
  [/\bprefer\b|\blike\b|\blove\b|\balways\b/i, /\bhate\b|\bdislike\b|\bavoid\b|\bnever\b/i],
  [/\bdark\b|\bamoled\b/i, /\blight\b|\bbright\b/i],
  [/\benable(?:d)?\b|\bon\b/i, /\bdisable(?:d)?\b|\boff\b/i],
];

export function isContradictoryPair(a: MemoryEntry, b: MemoryEntry): boolean {
  const sim = computeSimilarity(`${a.title} ${a.content}`, `${b.title} ${b.content}`);
  if (sim < 0.5) return false;
  if (NEGATION_RX.test(a.content) !== NEGATION_RX.test(b.content)) {
    return true;
  }
  for (const [rxA, rxB] of OPPOSING_PAIRS) {
    const aHasFirst = rxA.test(a.content);
    const aHasSecond = rxB.test(a.content);
    const bHasFirst = rxA.test(b.content);
    const bHasSecond = rxB.test(b.content);
    if ((aHasFirst && bHasSecond && !aHasSecond && !bHasFirst) || (aHasSecond && bHasFirst && !aHasFirst && !bHasSecond)) {
      return true;
    }
  }
  return false;
}

export function detectMemoryConflicts(entries: MemoryEntry[]): MemoryConflict[] {
  const conflicts: MemoryConflict[] = [];

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      const sim = computeSimilarity(`${a.title} ${a.content}`, `${b.title} ${b.content}`);
      // Check contradictions BEFORE duplicates so opposing negated statements
      // with high token overlap are never misclassified as duplicates.
      if (isContradictoryPair(a, b)) {
        conflicts.push({
          type: 'contradiction',
          entryA: a,
          entryB: b,
          score: sim,
          reason: `Opposing preference, negation, or conflicting value detected (${Math.round(sim * 100)}% topic overlap).`,
        });
      } else if (sim >= 0.78) {
        conflicts.push({
          type: 'duplicate',
          entryA: a,
          entryB: b,
          score: sim,
          reason: `${Math.round(sim * 100)}% overlapping terms in ${a.category}/${b.category}.`,
        });
      }
    }
  }
  return conflicts.slice(0, 20);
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
        updatedAt: new Date().toISOString(),
      };
      removedCount++;
      continue;
    }

    // Never merge opposing statements; keep both as separate records for owner review
    const conflictIdx = kept.findIndex((k) => isContradictoryPair(k, item));
    if (conflictIdx >= 0) {
      preservedConflicts++;
      kept.push(item);
      continue;
    }

    kept.push(item);
  }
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
}): MemoryEntry {
  const now = new Date().toISOString();
  return {
    id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: params.title.trim() || 'Untitled Note',
    content: params.content.trim(),
    category: params.category,
    pinned: Boolean(params.pinned),
    importance: params.importance ?? 6,
    confidence: params.confidence ?? 0.9,
    source: params.source ?? 'user',
    tags: params.tags ?? [],
    version: 1,
    expiresAt: params.expiresAt,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildMemoryContextForAI(entries: MemoryEntry[], query?: string): string[] {
  const selected = query
    ? searchMemoriesContextual(entries, query, 8)
    : sortMemories(entries).slice(0, 10);
  return selected.map(
    (e) =>
      `[${e.category}|imp:${e.importance ?? 5}] ${e.title}: ${e.content}`
  );
}

export function parseImportedMemories(rawJson: string): MemoryEntry[] {
  const parsed = JSON.parse(rawJson) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries)
      ? (parsed as { entries: unknown[] }).entries
      : null;

  if (!list) {
    throw new Error('JSON file must contain an array of memory entries.');
  }

  const normalized: MemoryEntry[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<MemoryEntry>;
    if (typeof obj.content !== 'string' || !obj.content.trim()) continue;
    const now = new Date().toISOString();
    normalized.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id : `mem-${Date.now()}-${normalized.length}`,
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'Imported Note',
      content: obj.content.trim(),
      category: obj.category && VALID_CATEGORIES.has(obj.category) ? obj.category : 'note',
      pinned: Boolean(obj.pinned),
      importance: typeof obj.importance === 'number' ? Math.min(10, Math.max(1, obj.importance)) : 5,
      confidence: typeof obj.confidence === 'number' ? Math.min(1, Math.max(0, obj.confidence)) : 0.85,
      source: obj.source ?? 'import',
      tags: Array.isArray(obj.tags) ? obj.tags.map(String) : [],
      version: typeof obj.version === 'number' ? obj.version : 1,
      expiresAt: typeof obj.expiresAt === 'string' ? obj.expiresAt : undefined,
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : now,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : now,
    });
  }

  return normalized;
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

export function extractLocalHeuristicMemories(userMessage: string): MemoryEntry[] {
  const text = userMessage.trim();
  if (text.length < 10) return [];
  const extracted: MemoryEntry[] = [];

  if (/\b(i prefer|always\s+(?:use|reply|answer|keep)|shorter answers|concise answers|detailed answers)\b/i.test(text)) {
    extracted.push(
      createMemoryEntry({
        title: 'Communication / Workflow Preference',
        content: text.slice(0, 220),
        category: 'preference',
        importance: 8,
        confidence: 0.85,
        source: 'auto-learned',
        tags: ['auto', 'preference'],
      })
    );
  } else if (/\b(you made a mistake|wrong|correction|actually i meant|next time)\b/i.test(text)) {
    extracted.push(
      createMemoryEntry({
        title: 'Learned Correction',
        content: text.slice(0, 220),
        category: 'correction',
        importance: 9,
        confidence: 0.88,
        source: 'correction',
        tags: ['auto', 'correction'],
      })
    );
  } else if (/\b(my name is|i am working on|my project|my goal is|i live in|i study)\b/i.test(text)) {
    const category: MemoryCategory = /goal/i.test(text)
      ? 'goal'
      : /project|working on/i.test(text)
        ? 'project'
        : 'fact';
    extracted.push(
      createMemoryEntry({
        title: `Auto-Learned ${category === 'goal' ? 'Goal' : category === 'project' ? 'Project' : 'Fact'}`,
        content: text.slice(0, 220),
        category,
        importance: 7,
        confidence: 0.82,
        source: 'auto-learned',
        tags: ['auto', category],
      })
    );
  }
  return extracted;
}

export async function extractMemoriesFromTurn(params: {
  userMessage: string;
  assistantReply: string;
  model?: GeminiModelId;
}): Promise<MemoryEntry[]> {
  try {
    const routed = resolveModelForTask('memory-extract', params.model);
    const res = await fetch(apiUrl('/api/ai/memory-extract'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...params, model: routed.model }),
    });
    if (!res.ok) return extractLocalHeuristicMemories(params.userMessage);
    const data = (await res.json()) as {
      memories?: { title?: string; content?: string; category?: MemoryCategory; importance?: number; confidence?: number }[];
    };
    if (!Array.isArray(data.memories) || data.memories.length === 0) return [];
    const extracted = data.memories
      .filter((m) => typeof m.content === 'string' && m.content.trim().length >= 5)
      .map((m) =>
        createMemoryEntry({
          title: m.title || 'Learned Insight',
          content: m.content!.trim(),
          category: m.category && VALID_CATEGORIES.has(m.category) ? m.category : 'insight',
          importance: typeof m.importance === 'number' ? Math.min(10, Math.max(1, m.importance)) : 7,
          confidence: typeof m.confidence === 'number' ? Math.min(1, Math.max(0, m.confidence)) : 0.85,
          source: 'auto-learned',
          tags: ['auto-learned'],
        })
      );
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
    return extractLocalHeuristicMemories(params.userMessage);
  }
}

