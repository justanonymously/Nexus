/**
 * NEXUS Phase 4.5 — Memory Intelligence Engine
 *
 * Centralizes working memory, smart extraction filtering, duplicate detection,
 * contradiction preservation (never silently overwrites conflicting facts),
 * explicit memory superseding, conflict resolution, and vault statistics.
 */

import type { MemoryCategory, MemoryEntry } from '../../core/types';
import {
  buildKnowledgeGraphFromMemories,
  loadKnowledgeGraphSnapshot,
} from './knowledgeGraph';
import {
  estimateMemoryBytes,
  filterSensitiveMemoryContent,
} from './memoryPrivacy';
import { retrieveRelevantMemories } from './memoryRetrieval';
import {
  computeExpiresAt,
  enforceMemoryStorageLimits,
  inferExpirationPolicy,
  inferFactStatus,
  inferMemoryLayer,
  isEntryExpired,
  isEntryOutdated,
} from './memorySchema';
import {
  DEFAULT_MEMORY_STORAGE_LIMITS,
  MEMORY_SCHEMA_VERSION,
  type ConflictResolutionAction,
  type MemoryCandidate,
  type MemoryIngestionReport,
  type MemoryRetrievalRequest,
  type MemoryRetrievalResult,
  type MemoryStats,
  type WorkingMemoryItem,
} from './memoryTypes';

// ---------------------------------------------------------------------------
// 1. Working Memory (ephemeral turn/task-scoped scratchpad)
// ---------------------------------------------------------------------------

const MAX_WORKING_ITEMS = 12;
const DEFAULT_WORKING_TTL_MS = 30 * 60 * 1000; // 30 minutes
let workingMemoryItems: WorkingMemoryItem[] = [];

export function setWorkingMemoryItem(params: {
  key: string;
  value: string;
  conversationId?: string;
  projectId?: string;
  source?: WorkingMemoryItem['source'];
  ttlMs?: number;
}): WorkingMemoryItem | null {
  const privacy = filterSensitiveMemoryContent(params.value);
  if (privacy.blocked || !privacy.text) return null;

  const now = Date.now();
  workingMemoryItems = workingMemoryItems.filter((w) => Date.parse(w.expiresAt) > now);
  const item: WorkingMemoryItem = {
    id: `wm-${now}-${Math.random().toString(36).slice(2, 6)}`,
    key: params.key.trim().slice(0, 60) || 'context',
    value: privacy.text.slice(0, 360),
    conversationId: params.conversationId,
    projectId: params.projectId,
    source: params.source ?? 'assistant',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + Math.max(60_000, params.ttlMs ?? DEFAULT_WORKING_TTL_MS)).toISOString(),
  };

  workingMemoryItems = [
    item,
    ...workingMemoryItems.filter(
      (w) => !(w.key === item.key && w.conversationId === item.conversationId)
    ),
  ].slice(0, MAX_WORKING_ITEMS);

  return item;
}

export function getWorkingMemoryItems(conversationId?: string): WorkingMemoryItem[] {
  const now = Date.now();
  workingMemoryItems = workingMemoryItems.filter((w) => Date.parse(w.expiresAt) > now);
  if (!conversationId) return [...workingMemoryItems];
  return workingMemoryItems.filter((w) => !w.conversationId || w.conversationId === conversationId);
}

export function clearWorkingMemory(conversationId?: string): void {
  if (!conversationId) {
    workingMemoryItems = [];
    return;
  }
  workingMemoryItems = workingMemoryItems.filter((w) => w.conversationId !== conversationId);
}

// ---------------------------------------------------------------------------
// 2. Low-value / conversational noise guard
// ---------------------------------------------------------------------------

const LOW_VALUE_RE =
  /^(?:hi|hello|hey|good\s+(?:morning|afternoon|evening|night)|ok(?:ay)?|k|yes|no|yep|nope|sure|thanks|thank\s+you|cool|nice|great|got\s+it|bye|goodbye|what\s+time\s+is\s+it|how\s+are\s+you|tell\s+me\s+a\s+joke)[.!?\s]*$/i;

export function isLowValueStatement(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 8) return true;
  if (clean.split(/\s+/).length < 2) return true;
  if (LOW_VALUE_RE.test(clean)) return true;
  // Pure short questions without factual assertion shouldn't be auto-saved
  if (clean.endsWith('?') && clean.length < 60 && !/\b(prefer|remember|my\s+name|project)\b/i.test(clean)) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 3. Similarity & Contradiction Detection (shared with memoryService.ts)
// ---------------------------------------------------------------------------

const SIM_STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'have', 'you', 'your']);

function tok(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !SIM_STOP.has(w))
  );
}

export function computeEntrySimilarity(a: string, b: string): number {
  const ta = tok(a);
  const tb = tok(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let overlap = 0;
  for (const w of ta) {
    if (tb.has(w)) overlap++;
  }
  return overlap / Math.min(ta.size, tb.size);
}

const NEGATION_RX = /\b(not|never|don't|dont|no|hate|dislike|avoid|stop|without|disabled|disable|off)\b/i;
const OPPOSING_PAIRS: [RegExp, RegExp][] = [
  [/\bshort(?:er)?\b|\bbrief\b|\bconcise\b/i, /\blong(?:er)?\b|\bdetailed\b|\bthorough\b/i],
  [/\bprefer\b|\blike\b|\blove\b|\balways\b/i, /\bhate\b|\bdislike\b|\bavoid\b|\bnever\b/i],
  [/\bdark\b|\bamoled\b/i, /\blight\b|\bbright\b/i],
  [/\benable(?:d)?\b|\bon\b/i, /\bdisable(?:d)?\b|\boff\b/i],
  [/\buse\s+groq\b|\bgroq\s+only\b/i, /\buse\s+gemini\b|\bgemini\s+only\b/i],
];

export function checkContradiction(a: { title: string; content: string }, b: { title: string; content: string }): {
  contradicts: boolean;
  similarity: number;
  reason?: string;
} {
  const sim = computeEntrySimilarity(`${a.title} ${a.content}`, `${b.title} ${b.content}`);
  if (sim < 0.45) return { contradicts: false, similarity: sim };

  if (NEGATION_RX.test(a.content) !== NEGATION_RX.test(b.content)) {
    return {
      contradicts: true,
      similarity: sim,
      reason: `Negation mismatch detected (${Math.round(sim * 100)}% topic overlap).`,
    };
  }
  for (const [rxA, rxB] of OPPOSING_PAIRS) {
    const a1 = rxA.test(a.content);
    const a2 = rxB.test(a.content);
    const b1 = rxA.test(b.content);
    const b2 = rxB.test(b.content);
    if ((a1 && b2 && !a2 && !b1) || (a2 && b1 && !a1 && !b2)) {
      return {
        contradicts: true,
        similarity: sim,
        reason: `Opposing preference or value detected (${Math.round(sim * 100)}% topic overlap).`,
      };
    }
  }
  return { contradicts: false, similarity: sim };
}

// ---------------------------------------------------------------------------
// 4. Smart Ingestion Pipeline
// ---------------------------------------------------------------------------

function buildNormalizedCandidateEntry(candidate: MemoryCandidate, nowIso: string): {
  entry: MemoryEntry | null;
  blockedReason?: string;
} {
  const contentFilter = filterSensitiveMemoryContent(candidate.content);
  if (contentFilter.blocked) {
    return { entry: null, blockedReason: contentFilter.reason ?? 'Sensitive content blocked.' };
  }
  const titleFilter = filterSensitiveMemoryContent(candidate.title || 'Memory Note');
  const memoryLayer = inferMemoryLayer(candidate.category, candidate.memoryLayer);
  const source = candidate.source ?? 'auto-learned';
  const factStatus = inferFactStatus({
    source,
    category: candidate.category,
    content: contentFilter.text,
    explicit: candidate.factStatus,
  });
  const expirationPolicy = inferExpirationPolicy({
    layer: memoryLayer,
    factStatus,
    expiresAt: candidate.expiresAt,
    explicit: candidate.expirationPolicy,
  });
  const expiresAt = candidate.expiresAt ?? computeExpiresAt(expirationPolicy, nowIso);

  const entry: MemoryEntry = {
    id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: titleFilter.blocked ? 'Redacted Memory' : titleFilter.text.slice(0, 120),
    content: contentFilter.text.slice(0, DEFAULT_MEMORY_STORAGE_LIMITS.maxContentChars),
    category: candidate.category,
    pinned: Boolean(candidate.pinned),
    importance: Math.min(10, Math.max(1, Math.round(candidate.importance ?? 6))),
    confidence: Number(
      Math.min(
        1,
        Math.max(
          0,
          candidate.confidence ?? (factStatus === 'confirmed-fact' ? 0.92 : factStatus === 'assumption' ? 0.55 : 0.78)
        )
      ).toFixed(2)
    ),
    source,
    tags: Array.from(new Set((candidate.tags ?? []).map((t) => t.trim()).filter(Boolean))).slice(0, 12),
    version: 1,
    expiresAt,
    schemaVersion: MEMORY_SCHEMA_VERSION,
    memoryLayer,
    factStatus,
    expirationPolicy,
    lastVerifiedAt: nowIso,
    projectId: candidate.projectId?.trim().slice(0, 80) || undefined,
    conversationId: candidate.conversationId?.trim().slice(0, 100) || undefined,
    outdated: false,
    accessCount: 0,
    redacted: Boolean(contentFilter.redacted || titleFilter.redacted) || undefined,
    relationships: candidate.relationships,
    visualMetadata: candidate.visualMetadata
      ? {
          ...candidate.visualMetadata,
          ocrText: candidate.visualMetadata.ocrText
            ? (() => {
                const f = filterSensitiveMemoryContent(candidate.visualMetadata!.ocrText!);
                return f.blocked ? undefined : f.text.slice(0, 1200);
              })()
            : undefined,
        }
      : undefined,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return { entry };
}

/**
 * Ingest one or more candidate memories with:
 *   - Sensitive data blocking/redaction
 *   - Low-value noise rejection (for auto-learned items)
 *   - Contradiction check BEFORE duplicate merge (preserves both & links conflictsWithIds)
 *   - True duplicate merge (bumps version, confidence, importance, lastVerifiedAt)
 *   - Storage limit enforcement
 */
export function ingestMemoryCandidates(
  existingEntries: MemoryEntry[],
  candidates: MemoryCandidate[],
  options?: { allowLowValue?: boolean; rebuildGraph?: boolean }
): MemoryIngestionReport {
  const working: MemoryEntry[] = existingEntries.map((e) => ({
    ...e,
    conflictsWithIds: e.conflictsWithIds ? [...e.conflictsWithIds] : undefined,
    relatedIds: e.relatedIds ? [...e.relatedIds] : undefined,
  }));
  const accepted: MemoryEntry[] = [];
  const mergedDuplicates: { existingId: string; mergedTitle: string }[] = [];
  const preservedContradictions: { existingId: string; newEntryId: string; reason: string }[] = [];
  const blockedSensitive: { title: string; reason: string }[] = [];
  const rejectedLowValue: { title: string; reason: string }[] = [];

  const nowIso = new Date().toISOString();

  for (const cand of candidates) {
    if (!options?.allowLowValue && cand.source !== 'user' && isLowValueStatement(cand.content)) {
      rejectedLowValue.push({
        title: cand.title || 'Candidate',
        reason: 'Low-value or transient conversational statement skipped.',
      });
      continue;
    }

    const built = buildNormalizedCandidateEntry(cand, nowIso);
    if (!built.entry) {
      blockedSensitive.push({
        title: cand.title || 'Candidate',
        reason: built.blockedReason ?? 'Blocked sensitive content.',
      });
      continue;
    }
    const nextEntry = built.entry;

    // 1. Check contradictions BEFORE duplicates so opposing statements NEVER merge silently
    const contradicting = working.filter(
      (k) => !k.supersededById && checkContradiction(k, nextEntry).contradicts
    );
    if (contradicting.length > 0) {
      const target = contradicting[0];
      const check = checkContradiction(target, nextEntry);
      nextEntry.conflictsWithIds = Array.from(new Set([...(nextEntry.conflictsWithIds ?? []), target.id]));
      target.conflictsWithIds = Array.from(new Set([...(target.conflictsWithIds ?? []), nextEntry.id]));
      target.updatedAt = nowIso;
      working.unshift(nextEntry);
      accepted.push(nextEntry);
      preservedContradictions.push({
        existingId: target.id,
        newEntryId: nextEntry.id,
        reason: check.reason ?? 'Conflicting memory preserved for review.',
      });
      continue;
    }

    // 2. Merge true non-contradictory duplicates (including matching visual/document fingerprints)
    const fp = nextEntry.visualMetadata?.fingerprint;
    const dupIdx = working.findIndex((k) => {
      if (k.supersededById) return false;
      if (fp && k.visualMetadata?.fingerprint === fp) return true;
      return computeEntrySimilarity(`${k.title} ${k.content}`, `${nextEntry.title} ${nextEntry.content}`) >= 0.84;
    });
    if (dupIdx >= 0) {
      const existing = working[dupIdx];
      const mergedContent =
        fp && existing.visualMetadata?.fingerprint === fp && existing.content !== nextEntry.content
          ? existing.content.includes(nextEntry.content)
            ? existing.content
            : `${existing.content}\n[Updated note]: ${nextEntry.content}`.slice(
                0,
                DEFAULT_MEMORY_STORAGE_LIMITS.maxContentChars
              )
          : existing.content;

      working[dupIdx] = {
        ...existing,
        content: mergedContent,
        importance: Math.max(existing.importance ?? 5, nextEntry.importance ?? 5),
        confidence: Number(
          Math.max(existing.confidence ?? 0.8, nextEntry.confidence ?? 0.8).toFixed(2)
        ),
        pinned: existing.pinned || nextEntry.pinned,
        version: (existing.version ?? 1) + 1,
        lastVerifiedAt: nowIso,
        updatedAt: nowIso,
        outdated: false,
        tags: Array.from(new Set([...(existing.tags ?? []), ...(nextEntry.tags ?? [])])).slice(0, 12),
        visualMetadata: nextEntry.visualMetadata
          ? {
              ...(existing.visualMetadata ?? nextEntry.visualMetadata),
              ...nextEntry.visualMetadata,
              ocrText:
                nextEntry.visualMetadata.ocrText || existing.visualMetadata?.ocrText,
            }
          : existing.visualMetadata,
        factStatus:
          nextEntry.factStatus === 'confirmed-fact' || existing.factStatus === 'confirmed-fact'
            ? 'confirmed-fact'
            : existing.factStatus ?? nextEntry.factStatus,
      };
      mergedDuplicates.push({ existingId: existing.id, mergedTitle: existing.title });
      continue;
    }

    // 3. Save as new distinct memory
    working.unshift(nextEntry);
    accepted.push(nextEntry);
  }

  const limited = enforceMemoryStorageLimits(working, DEFAULT_MEMORY_STORAGE_LIMITS);
  if (options?.rebuildGraph !== false) {
    buildKnowledgeGraphFromMemories(limited.entries);
  }

  return {
    accepted,
    mergedDuplicates,
    preservedContradictions,
    blockedSensitive,
    rejectedLowValue,
    entries: limited.entries,
  };
}

// ---------------------------------------------------------------------------
// 5. Conflict Resolution & Explicit Updates
// ---------------------------------------------------------------------------

export function resolveConflictPair(
  entries: MemoryEntry[],
  entryAId: string,
  entryBId: string,
  action: ConflictResolutionAction
): MemoryEntry[] {
  const nowIso = new Date().toISOString();
  const next: MemoryEntry[] = entries.map((e) => ({
    ...e,
    conflictsWithIds: e.conflictsWithIds ? [...e.conflictsWithIds] : undefined,
  }));

  const aIdx = next.findIndex((e) => e.id === entryAId);
  const bIdx = next.findIndex((e) => e.id === entryBId);
  if (aIdx < 0 || bIdx < 0) return entries;

  const unlinkConflict = (entry: MemoryEntry, otherId: string) => {
    const filtered = (entry.conflictsWithIds ?? []).filter((id) => id !== otherId);
    entry.conflictsWithIds = filtered.length > 0 ? filtered : undefined;
  };

  if (action === 'keep-both') {
    unlinkConflict(next[aIdx], entryBId);
    unlinkConflict(next[bIdx], entryAId);
    next[aIdx].updatedAt = nowIso;
    next[bIdx].updatedAt = nowIso;
  } else if (action === 'keep-a-supersede-b') {
    unlinkConflict(next[aIdx], entryBId);
    unlinkConflict(next[bIdx], entryAId);
    next[bIdx].supersededById = next[aIdx].id;
    next[bIdx].outdated = true;
    next[bIdx].updatedAt = nowIso;
    next[aIdx].lastVerifiedAt = nowIso;
    next[aIdx].version = (next[aIdx].version ?? 1) + 1;
    next[aIdx].updatedAt = nowIso;
  } else if (action === 'keep-b-supersede-a') {
    unlinkConflict(next[aIdx], entryBId);
    unlinkConflict(next[bIdx], entryAId);
    next[aIdx].supersededById = next[bIdx].id;
    next[aIdx].outdated = true;
    next[aIdx].updatedAt = nowIso;
    next[bIdx].lastVerifiedAt = nowIso;
    next[bIdx].version = (next[bIdx].version ?? 1) + 1;
    next[bIdx].updatedAt = nowIso;
  } else if (action === 'merge-duplicate') {
    const merged: MemoryEntry = {
      ...next[aIdx],
      importance: Math.max(next[aIdx].importance ?? 5, next[bIdx].importance ?? 5),
      confidence: Math.max(next[aIdx].confidence ?? 0.8, next[bIdx].confidence ?? 0.8),
      pinned: next[aIdx].pinned || next[bIdx].pinned,
      version: (next[aIdx].version ?? 1) + 1,
      lastVerifiedAt: nowIso,
      updatedAt: nowIso,
      tags: Array.from(new Set([...(next[aIdx].tags ?? []), ...(next[bIdx].tags ?? [])])).slice(0, 12),
    };
    unlinkConflict(merged, entryBId);
    next[aIdx] = merged;
    next.splice(bIdx, 1);
  }

  buildKnowledgeGraphFromMemories(next);
  return next;
}

// ---------------------------------------------------------------------------
// 6. Stats & Retrieval Convenience
// ---------------------------------------------------------------------------

export function computeMemoryStats(entries: MemoryEntry[]): MemoryStats {
  const nowMs = Date.now();
  const byLayer: MemoryStats['byLayer'] = {
    working: getWorkingMemoryItems().length,
    'short-term': 0,
    'long-term': 0,
    episodic: 0,
    semantic: 0,
    procedural: 0,
    project: 0,
    preference: 0,
  };
  const byFactStatus: MemoryStats['byFactStatus'] = {
    'confirmed-fact': 0,
    'user-stated': 0,
    assumption: 0,
    temporary: 0,
    'ai-conclusion': 0,
  };
  const byCategory: MemoryStats['byCategory'] = {};
  const bySource: Record<string, number> = {};

  let pinned = 0;
  let outdated = 0;
  let superseded = 0;
  let conflicts = 0;
  let redacted = 0;
  let expired = 0;
  let impSum = 0;
  let confSum = 0;

  for (const e of entries) {
    const layer = e.memoryLayer ?? inferMemoryLayer(e.category);
    if (layer !== 'working') byLayer[layer] = (byLayer[layer] ?? 0) + 1;
    const status = e.factStatus ?? 'user-stated';
    byFactStatus[status] = (byFactStatus[status] ?? 0) + 1;
    byCategory[e.category] = (byCategory[e.category] ?? 0) + 1;
    const src = e.source ?? 'user';
    bySource[src] = (bySource[src] ?? 0) + 1;

    if (e.pinned) pinned++;
    if (e.supersededById) superseded++;
    if (e.conflictsWithIds && e.conflictsWithIds.length > 0) conflicts++;
    if (e.redacted) redacted++;
    if (isEntryExpired(e, nowMs)) expired++;
    if (e.outdated || isEntryOutdated(e, DEFAULT_MEMORY_STORAGE_LIMITS, nowMs)) outdated++;
    impSum += e.importance ?? 5;
    confSum += e.confidence ?? 0.85;
  }

  return {
    total: entries.length,
    pinned,
    outdated,
    superseded,
    conflicts,
    redacted,
    expired,
    avgImportance: entries.length > 0 ? Number((impSum / entries.length).toFixed(1)) : 0,
    avgConfidence: entries.length > 0 ? Number((confSum / entries.length).toFixed(2)) : 0,
    estimatedBytes: estimateMemoryBytes(entries),
    maxEntries: DEFAULT_MEMORY_STORAGE_LIMITS.maxEntries,
    byLayer,
    byFactStatus,
    byCategory,
    bySource,
  };
}

export function retrieveMemoriesForTask(
  entries: MemoryEntry[],
  request: MemoryRetrievalRequest
): MemoryRetrievalResult {
  // Always ensure graph snapshot is available if cached
  loadKnowledgeGraphSnapshot();
  return retrieveRelevantMemories(entries, request, getWorkingMemoryItems(request.conversationId));
}
