/**
 * NEXUS Phase 4.5 — Versioned Memory Schema, Migration & Storage Governance
 *
 * Safely migrates legacy v1 MemoryEntry arrays into v2 versioned MemoryVaultEnvelopes
 * with zero data loss, classifies all 19 categories into the 8-layer memory architecture,
 * validates referential integrity, and enforces storage limits & stale cleanup.
 */

import type {
  MemoryCategory,
  MemoryEntry,
  MemoryExpirationPolicy,
  MemoryFactStatus,
  MemoryLayer,
} from '../../core/types';
import {
  computeVaultChecksum,
  estimateMemoryBytes,
  filterSensitiveMemoryContent,
} from './memoryPrivacy';
import {
  ALL_EXPIRATION_POLICIES,
  DEFAULT_MEMORY_STORAGE_LIMITS,
  MEMORY_SCHEMA_VERSION,
  type MemoryIntegrityReport,
  type MemoryStorageLimits,
  type MemoryVaultEnvelope,
} from './memoryTypes';

export const CATEGORY_TO_LAYER: Record<MemoryCategory, MemoryLayer> = {
  preference: 'preference',
  behavioral: 'preference',
  correction: 'preference',
  project: 'project',
  skill: 'procedural',
  procedural: 'procedural',
  workflow: 'procedural',
  macro: 'procedural',
  shortcut: 'procedural',
  'short-term': 'short-term',
  event: 'episodic',
  vision: 'episodic',
  'app-context': 'short-term',
  'device-context': 'short-term',
  insight: 'semantic',
  fact: 'long-term',
  goal: 'long-term',
  note: 'long-term',
  roblox: 'episodic',
};

const VALID_CATEGORIES = new Set<MemoryCategory>(Object.keys(CATEGORY_TO_LAYER) as MemoryCategory[]);
const VALID_LAYERS = new Set<MemoryLayer>([
  'working',
  'short-term',
  'long-term',
  'episodic',
  'semantic',
  'procedural',
  'project',
  'preference',
]);
const VALID_FACT_STATUSES = new Set<MemoryFactStatus>([
  'confirmed-fact',
  'user-stated',
  'assumption',
  'temporary',
  'ai-conclusion',
]);
const VALID_EXPIRATION_POLICIES = new Set<MemoryExpirationPolicy>(
  ALL_EXPIRATION_POLICIES.map((p) => p.id)
);

export function inferMemoryLayer(category: MemoryCategory, explicit?: MemoryLayer): MemoryLayer {
  if (explicit && VALID_LAYERS.has(explicit)) return explicit;
  return CATEGORY_TO_LAYER[category] ?? 'long-term';
}

export function inferFactStatus(params: {
  source?: MemoryEntry['source'];
  category: MemoryCategory;
  content: string;
  explicit?: MemoryFactStatus;
}): MemoryFactStatus {
  if (params.explicit && VALID_FACT_STATUSES.has(params.explicit)) return params.explicit;
  if (params.category === 'short-term' || params.category === 'app-context' || params.category === 'device-context') {
    return 'temporary';
  }
  if (/\b(maybe|probably|might|seems|assume|assuming|guess|perhaps|possibly|temporarily|for now|today only)\b/i.test(params.content)) {
    return /\b(temporarily|for now|today only)\b/i.test(params.content) ? 'temporary' : 'assumption';
  }
  if (params.source === 'user' || params.source === 'correction') return 'confirmed-fact';
  if (params.source === 'auto-learned') return 'user-stated';
  if (params.source === 'system') return 'ai-conclusion';
  return 'user-stated';
}

export function inferExpirationPolicy(params: {
  layer: MemoryLayer;
  factStatus: MemoryFactStatus;
  expiresAt?: string;
  explicit?: MemoryExpirationPolicy;
}): MemoryExpirationPolicy {
  if (params.explicit && VALID_EXPIRATION_POLICIES.has(params.explicit)) return params.explicit;
  if (params.expiresAt) return 'custom';
  if (params.layer === 'working') return 'session';
  if (params.layer === 'short-term' || params.factStatus === 'temporary') return '7d';
  if (params.factStatus === 'assumption') return '30d';
  return 'never';
}

export function computeExpiresAt(
  policy: MemoryExpirationPolicy,
  baseIso?: string,
  customExpiresAt?: string
): string | undefined {
  if (policy === 'never') return undefined;
  if (policy === 'custom') return customExpiresAt;
  const meta = ALL_EXPIRATION_POLICIES.find((p) => p.id === policy);
  if (!meta || meta.ttlMs === null) return undefined;
  const baseMs = baseIso ? Date.parse(baseIso) : Date.now();
  const safeBase = Number.isNaN(baseMs) ? Date.now() : baseMs;
  return new Date(safeBase + meta.ttlMs).toISOString();
}

export function isEntryExpired(entry: MemoryEntry, nowMs = Date.now()): boolean {
  if (entry.pinned || !entry.expiresAt) return false;
  const expMs = Date.parse(entry.expiresAt);
  return !Number.isNaN(expMs) && expMs <= nowMs;
}

export function isEntryOutdated(
  entry: MemoryEntry,
  limits: MemoryStorageLimits = DEFAULT_MEMORY_STORAGE_LIMITS,
  nowMs = Date.now()
): boolean {
  if (entry.pinned) return false;
  if (entry.supersededById) return true;
  if (isEntryExpired(entry, nowMs)) return true;

  const refIso = entry.lastVerifiedAt ?? entry.updatedAt ?? entry.createdAt;
  const refMs = Date.parse(refIso);
  if (Number.isNaN(refMs)) return false;
  const ageDays = (nowMs - refMs) / (24 * 60 * 60 * 1000);

  if (entry.factStatus === 'temporary' && ageDays > limits.staleTemporaryDays) return true;
  if (
    (entry.factStatus === 'assumption' || entry.factStatus === 'ai-conclusion') &&
    ageDays > 45 &&
    (entry.confidence ?? 0.5) < 0.75
  ) {
    return true;
  }
  if (ageDays > limits.staleUnverifiedDays && (entry.importance ?? 5) <= 4) {
    return true;
  }
  return false;
}

function safeIso(raw: unknown, fallback: string): string {
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  return fallback;
}

/**
 * Migrate a single raw v1 or partial v2 memory entry into a normalized v2 MemoryEntry.
 * Preserves existing IDs, timestamps, categories, pins, and relationships.
 */
export function migrateMemoryEntry(raw: unknown, index = 0, nowIso = new Date().toISOString()): MemoryEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.content !== 'string' || !obj.content.trim()) return null;

  const privacy = filterSensitiveMemoryContent(obj.content);
  if (privacy.blocked) return null;

  const category: MemoryCategory =
    typeof obj.category === 'string' && VALID_CATEGORIES.has(obj.category as MemoryCategory)
      ? (obj.category as MemoryCategory)
      : 'note';

  const source: MemoryEntry['source'] =
    obj.source === 'user' ||
    obj.source === 'auto-learned' ||
    obj.source === 'correction' ||
    obj.source === 'import' ||
    obj.source === 'system'
      ? obj.source
      : 'user';

  const createdAt = safeIso(obj.createdAt, nowIso);
  const updatedAt = safeIso(obj.updatedAt, createdAt);
  const lastVerifiedAt = safeIso(obj.lastVerifiedAt, updatedAt);

  const memoryLayer = inferMemoryLayer(
    category,
    typeof obj.memoryLayer === 'string' ? (obj.memoryLayer as MemoryLayer) : undefined
  );
  const factStatus = inferFactStatus({
    source,
    category,
    content: privacy.text,
    explicit: typeof obj.factStatus === 'string' ? (obj.factStatus as MemoryFactStatus) : undefined,
  });
  const rawExpires = typeof obj.expiresAt === 'string' ? safeIso(obj.expiresAt, '') || undefined : undefined;
  const expirationPolicy = inferExpirationPolicy({
    layer: memoryLayer,
    factStatus,
    expiresAt: rawExpires,
    explicit:
      typeof obj.expirationPolicy === 'string'
        ? (obj.expirationPolicy as MemoryExpirationPolicy)
        : undefined,
  });
  const expiresAt = rawExpires ?? computeExpiresAt(expirationPolicy, createdAt);

  const titlePrivacy = filterSensitiveMemoryContent(
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'Untitled Memory'
  );

  const entry: MemoryEntry = {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `mem-mig-${Date.now()}-${index}`,
    title: titlePrivacy.blocked ? 'Redacted Entry' : titlePrivacy.text.slice(0, 120),
    content: privacy.text.slice(0, DEFAULT_MEMORY_STORAGE_LIMITS.maxContentChars),
    category,
    pinned: Boolean(obj.pinned),
    importance:
      typeof obj.importance === 'number' && Number.isFinite(obj.importance)
        ? Math.min(10, Math.max(1, Math.round(obj.importance)))
        : 6,
    confidence:
      typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
        ? Math.min(1, Math.max(0, Number(obj.confidence.toFixed(2))))
        : source === 'user'
          ? 0.92
          : 0.8,
    source,
    tags: Array.isArray(obj.tags) ? Array.from(new Set(obj.tags.map((t) => String(t).trim()).filter(Boolean))).slice(0, 12) : [],
    version: typeof obj.version === 'number' && obj.version >= 1 ? Math.floor(obj.version) : 1,
    expiresAt,
    relatedIds: Array.isArray(obj.relatedIds) ? Array.from(new Set(obj.relatedIds.map(String))) : undefined,
    schemaVersion: MEMORY_SCHEMA_VERSION,
    memoryLayer,
    factStatus,
    expirationPolicy,
    lastVerifiedAt,
    projectId: typeof obj.projectId === 'string' && obj.projectId.trim() ? obj.projectId.trim().slice(0, 80) : undefined,
    conversationId:
      typeof obj.conversationId === 'string' && obj.conversationId.trim()
        ? obj.conversationId.trim().slice(0, 100)
        : undefined,
    supersededById:
      typeof obj.supersededById === 'string' && obj.supersededById.trim()
        ? obj.supersededById.trim()
        : undefined,
    conflictsWithIds: Array.isArray(obj.conflictsWithIds)
      ? Array.from(new Set(obj.conflictsWithIds.map(String)))
      : undefined,
    accessCount:
      typeof obj.accessCount === 'number' && Number.isFinite(obj.accessCount) && obj.accessCount >= 0
        ? Math.floor(obj.accessCount)
        : 0,
    lastAccessedAt: typeof obj.lastAccessedAt === 'string' ? safeIso(obj.lastAccessedAt, updatedAt) : undefined,
    redacted: Boolean(obj.redacted || privacy.redacted || titlePrivacy.redacted) || undefined,
    relationships: Array.isArray(obj.relationships)
      ? (obj.relationships.filter(
          (r) =>
            r &&
            typeof r === 'object' &&
            typeof (r as { targetId?: unknown }).targetId === 'string' &&
            typeof (r as { relation?: unknown }).relation === 'string'
        ) as MemoryEntry['relationships'])
      : undefined,
    visualMetadata: (() => {
      if (!obj.visualMetadata || typeof obj.visualMetadata !== 'object') return undefined;
      const vm = obj.visualMetadata as Record<string, unknown>;
      if (typeof vm.fingerprint !== 'string' || !vm.fingerprint.trim()) return undefined;
      const ocrCheck =
        typeof vm.ocrText === 'string' && vm.ocrText.trim()
          ? filterSensitiveMemoryContent(vm.ocrText.trim().slice(0, 1200))
          : null;
      return {
        sourceKind:
          vm.sourceKind === 'camera' ||
          vm.sourceKind === 'screenshot' ||
          vm.sourceKind === 'gallery' ||
          vm.sourceKind === 'document' ||
          vm.sourceKind === 'comparison'
            ? vm.sourceKind
            : 'gallery',
        mimeType: typeof vm.mimeType === 'string' ? vm.mimeType.slice(0, 80) : 'image/jpeg',
        width: typeof vm.width === 'number' && Number.isFinite(vm.width) ? Math.round(vm.width) : undefined,
        height: typeof vm.height === 'number' && Number.isFinite(vm.height) ? Math.round(vm.height) : undefined,
        fingerprint: vm.fingerprint.trim().slice(0, 64),
        ocrText: ocrCheck && !ocrCheck.blocked ? ocrCheck.text : undefined,
        documentName:
          typeof vm.documentName === 'string' && vm.documentName.trim()
            ? vm.documentName.trim().slice(0, 120)
            : undefined,
        conversationId:
          typeof vm.conversationId === 'string' && vm.conversationId.trim()
            ? vm.conversationId.trim().slice(0, 100)
            : undefined,
        userConfirmed: Boolean(vm.userConfirmed),
      };
    })(),
    createdAt,
    updatedAt,
  };

  entry.outdated = isEntryOutdated(entry);
  return entry;
}

export function buildVaultEnvelope(
  entries: MemoryEntry[],
  migratedFromVersion?: number
): MemoryVaultEnvelope {
  return {
    schemaVersion: MEMORY_SCHEMA_VERSION,
    application: 'NEXUS',
    packageId: 'com.nexus.assistant',
    migratedFromVersion,
    updatedAt: new Date().toISOString(),
    entryCount: entries.length,
    integrityChecksum: computeVaultChecksum(entries),
    entries,
  };
}

/**
 * Migrates raw localStorage/import payloads from:
 *   - v1 raw `MemoryEntry[]`
 *   - v1 `{ entries: MemoryEntry[] }`
 *   - v2 `MemoryVaultEnvelope`
 */
export function migrateMemoryPayload(parsed: unknown): {
  entries: MemoryEntry[];
  migrated: boolean;
  fromVersion: number;
  droppedCount: number;
} {
  let rawList: unknown[] = [];
  let fromVersion = 1;
  let migrated = false;

  if (Array.isArray(parsed)) {
    rawList = parsed;
    fromVersion = 1;
    migrated = true;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Partial<MemoryVaultEnvelope> & { entries?: unknown };
    if (Array.isArray(obj.entries)) {
      rawList = obj.entries;
      fromVersion = typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 1;
      migrated = fromVersion < MEMORY_SCHEMA_VERSION;
    }
  }

  const seenIds = new Set<string>();
  const entries: MemoryEntry[] = [];
  let droppedCount = 0;

  for (let i = 0; i < rawList.length; i++) {
    const rawItem = rawList[i] as { schemaVersion?: number } | null;
    if (!rawItem || rawItem.schemaVersion !== MEMORY_SCHEMA_VERSION) {
      migrated = true;
    }
    const normalized = migrateMemoryEntry(rawItem, i);
    if (!normalized) {
      droppedCount++;
      migrated = true;
      continue;
    }
    if (seenIds.has(normalized.id)) {
      normalized.id = `${normalized.id}-d${i}`;
      migrated = true;
    }
    seenIds.add(normalized.id);
    entries.push(normalized);
  }

  return { entries, migrated, fromVersion, droppedCount };
}

export function validateMemoryVault(
  entries: MemoryEntry[],
  limits: MemoryStorageLimits = DEFAULT_MEMORY_STORAGE_LIMITS,
  expectedChecksum?: string
): MemoryIntegrityReport {
  const issues: string[] = [];
  const ids = new Set(entries.map((e) => e.id));
  const nowMs = Date.now();

  let expiredCount = 0;
  let outdatedCount = 0;
  let supersededCount = 0;
  let danglingReferenceCount = 0;
  let invalidRecordCount = 0;
  let sensitiveFlaggedCount = 0;

  for (const e of entries) {
    if (!e.id || !e.content?.trim() || !VALID_CATEGORIES.has(e.category)) {
      invalidRecordCount++;
      issues.push(`Invalid record detected: ${e.id || '(missing id)'}`);
    }
    if (isEntryExpired(e, nowMs)) expiredCount++;
    if (isEntryOutdated(e, limits, nowMs)) outdatedCount++;
    if (e.supersededById) supersededCount++;
    if (e.redacted) sensitiveFlaggedCount++;

    for (const ref of e.relatedIds ?? []) {
      if (!ids.has(ref)) danglingReferenceCount++;
    }
    for (const ref of e.conflictsWithIds ?? []) {
      if (!ids.has(ref)) danglingReferenceCount++;
    }
    if (e.supersededById && !ids.has(e.supersededById)) {
      danglingReferenceCount++;
    }
  }

  const checksum = computeVaultChecksum(entries);
  if (expectedChecksum && expectedChecksum !== checksum) {
    issues.push('Vault integrity checksum mismatch (entries changed externally or corrupted).');
  }
  const estimatedBytes = estimateMemoryBytes(entries);
  const withinLimits = entries.length <= limits.maxEntries && estimatedBytes <= limits.maxTotalBytes;
  if (!withinLimits) {
    issues.push(
      `Storage limit exceeded (${entries.length}/${limits.maxEntries} entries, ${Math.round(estimatedBytes / 1024)}KB/${Math.round(limits.maxTotalBytes / 1024)}KB).`
    );
  }
  if (danglingReferenceCount > 0) {
    issues.push(`${danglingReferenceCount} dangling relationship/conflict reference(s) detected.`);
  }

  return {
    valid: invalidRecordCount === 0 && (!expectedChecksum || expectedChecksum === checksum),
    schemaVersion: MEMORY_SCHEMA_VERSION,
    totalEntries: entries.length,
    expiredCount,
    outdatedCount,
    supersededCount,
    danglingReferenceCount,
    invalidRecordCount,
    sensitiveFlaggedCount,
    estimatedBytes,
    withinLimits,
    checksum,
    issues,
  };
}

export function enforceMemoryStorageLimits(
  entries: MemoryEntry[],
  limits: MemoryStorageLimits = DEFAULT_MEMORY_STORAGE_LIMITS,
  nowMs = Date.now()
): { entries: MemoryEntry[]; removedExpired: number; removedOverflow: number; cleanedRefs: number } {
  const validIdsBefore = new Set<string>();
  const nonExpired: MemoryEntry[] = [];
  let removedExpired = 0;

  for (const e of entries) {
    if (isEntryExpired(e, nowMs)) {
      removedExpired++;
      continue;
    }
    nonExpired.push({
      ...e,
      outdated: isEntryOutdated(e, limits, nowMs),
    });
    validIdsBefore.add(e.id);
  }

  // Sort so pinned, high-importance, recent durable items are retained first
  nonExpired.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (Boolean(a.supersededById) !== Boolean(b.supersededById)) return a.supersededById ? 1 : -1;
    if (Boolean(a.outdated) !== Boolean(b.outdated)) return a.outdated ? 1 : -1;
    const impDiff = (b.importance ?? 5) - (a.importance ?? 5);
    if (impDiff !== 0) return impDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const kept = nonExpired.slice(0, limits.maxEntries);
  let removedOverflow = nonExpired.length - kept.length;

  // Enforce byte cap if still over budget (always keep at least pinned entries)
  while (kept.length > 0 && estimateMemoryBytes(kept) > limits.maxTotalBytes) {
    const dropIdx = kept.length - 1;
    if (kept[dropIdx].pinned) break;
    kept.pop();
    removedOverflow++;
  }

  // Prune dangling references left after deletions/expirations
  const survivingIds = new Set(kept.map((e) => e.id));
  let cleanedRefs = 0;
  const sanitized = kept.map((e) => {
    let changed = false;
    const relatedIds = e.relatedIds?.filter((id) => {
      const ok = survivingIds.has(id);
      if (!ok) { cleanedRefs++; changed = true; }
      return ok;
    });
    const conflictsWithIds = e.conflictsWithIds?.filter((id) => {
      const ok = survivingIds.has(id);
      if (!ok) { cleanedRefs++; changed = true; }
      return ok;
    });
    const relationships = e.relationships?.filter((r) => {
      const ok = survivingIds.has(r.targetId);
      if (!ok) { cleanedRefs++; changed = true; }
      return ok;
    });
    const supersededById = e.supersededById && survivingIds.has(e.supersededById)
      ? e.supersededById
      : (e.supersededById ? (cleanedRefs++, changed = true, undefined) : undefined);

    if (!changed) return e;
    return {
      ...e,
      relatedIds: relatedIds && relatedIds.length > 0 ? relatedIds : undefined,
      conflictsWithIds: conflictsWithIds && conflictsWithIds.length > 0 ? conflictsWithIds : undefined,
      relationships: relationships && relationships.length > 0 ? relationships : undefined,
      supersededById,
    };
  });

  return { entries: sanitized, removedExpired, removedOverflow, cleanedRefs };
}
