/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 9
 * Advanced Context & Memory Intelligence
 *
 * Additive, offline-first intelligence layer composing EXISTING subsystems
 * (ZERO duplicate memory stores, retrieval engines, or feedback engines):
 *   - Memory Vault & Retrieval (`memoryEngine.ts`, `memoryRetrieval.ts`, `memorySchema.ts`, `memoryPrivacy.ts`)
 *   - Verified Skill Memory (`skillMemoryStore.ts`)
 *   - Stage 5 Execution Reliability (`adaptiveReliabilityEngine.ts`)
 *   - Stage 8 Persistent Task History (`autonomousAgentManager.ts`, `persistentTaskRecovery.ts`)
 *
 * STRICT INVARIANTS:
 *   - Purely deterministic & offline-first (zero external AI calls).
 *   - Always marks context `authorizationLevel: 'informational-only'` (never grants permissions).
 *   - NEVER silently promotes temporary/working context into permanent memory.
 *   - NEVER lets uncertain/temporary records silently replace reliable confirmed facts.
 *   - NEVER treats `dispatched`, `executed`, or `unconfirmed` outcomes as proof of success.
 *   - Strictly honors `shareMemoryWithAI` privacy control.
 */

import type { MemoryEntry, MemoryFactStatus } from '../../core/types';
import { loadAutonomousTasks } from '../autonomous/autonomousAgentManager';
import { findMatchingSkills, validateSkillForExecution } from '../autonomous/skillMemoryStore';
import { getWorkingMemoryItems, retrieveMemoriesForTask } from '../memory/memoryEngine';
import { filterSensitiveMemoryContent } from '../memory/memoryPrivacy';
import {
  enforceMemoryStorageLimits,
  isEntryExpired,
  isEntryOutdated,
} from '../memory/memorySchema';
import {
  DEFAULT_MEMORY_STORAGE_LIMITS,
  type MemoryRetrievalResult,
  type MemoryStorageLimits,
  type ScoredMemoryItem,
  type WorkingMemoryItem,
} from '../memory/memoryTypes';
import type { PlannerContext } from '../planner/taskPlannerTypes';
import {
  computeActionReliability,
  listExecutionFeedbackRecords,
} from './adaptiveReliabilityEngine';
import type { ExecutionFeedbackRecord } from './executionFeedbackTypes';

export const NMAI_STAGE9_SCHEMA_VERSION = 1 as const;
export const NMAI_STAGE9_SUBSYSTEM = 'nmai_context_memory_intelligence' as const;

export interface VerifiedOutcomeSummary {
  verifiedSuccessCount: number;
  verifiedFailureCount: number;
  unconfirmedCount: number;
  uncertainCount: number;
  dispatchedOnlyCount: number;
  recentVerifiedActions: string[];
  recentUnreliableActions: string[];
  recentUncertainTaskIds: string[];
  /** Strictly true ONLY when verifiedSuccessCount > 0 and no recent failure/uncertainty dominates. */
  hasReliableSuccessEvidence: boolean;
}

export interface ConflictAdvisory {
  entryAId: string;
  entryBId: string;
  recommendedAction: 'keep-a-supersede-b' | 'keep-b-supersede-a' | 'keep-both' | 'require-user-review';
  safeToAutoResolve: false; // Stage 9 never silently deletes/overwrites conflicting user memories
  protectedEntryId?: string;
  reason: string;
}

export interface TaskContextPackage {
  schemaVersion: typeof NMAI_STAGE9_SCHEMA_VERSION;
  subsystem: typeof NMAI_STAGE9_SUBSYSTEM;
  authorizationLevel: 'informational-only';
  isSemanticAiModelCall: false;
  query: string;
  privacySharedWithAI: boolean;
  /** Temporary current-session context (strictly separated from persistent memory). */
  sessionWorkingContext: WorkingMemoryItem[];
  /** Ranked, de-duplicated persistent memories with explainable scores & matchReasons. */
  persistentMemories: ScoredMemoryItem[];
  /** Durable user preference memories relevant to this turn. */
  userPreferences: ScoredMemoryItem[];
  /** Prompt-ready lines strictly respecting privacy & bounded token budgets. */
  promptLines: string[];
  /** Relevant verified Skill Memory IDs (never unapproved Stage 5 candidates). */
  verifiedSkillIds: string[];
  /** Stage 5 + Stage 8 outcome intelligence (never counts dispatched/unconfirmed as success). */
  outcomeSummary: VerifiedOutcomeSummary;
  /** Advisory recommendations for any conflicting memories returned. */
  conflictAdvisories: ConflictAdvisory[];
  /** Metadata explaining retrieval filtering decisions. */
  stats: {
    totalCandidatesScanned: number;
    returnedPersistentCount: number;
    returnedWorkingCount: number;
    outdatedOrExpiredExcluded: boolean;
    estimatedTokens: number;
    hasConflicts: boolean;
    projectMatched: boolean;
  };
  generatedAt: string;
}

const FACT_RELIABILITY_RANK: Record<MemoryFactStatus, number> = {
  'confirmed-fact': 5,
  'user-stated': 4,
  'ai-conclusion': 2,
  assumption: 1,
  temporary: 1,
};

function getEntryReliabilityScore(entry: MemoryEntry): number {
  const statusRank = FACT_RELIABILITY_RANK[entry.factStatus ?? 'user-stated'] ?? 3;
  const sourceBonus =
    entry.source === 'correction' ? 1.2 : entry.source === 'user' ? 0.8 : entry.source === 'auto-learned' ? 0.2 : 0;
  const confBonus = (entry.confidence ?? 0.7) * 1.5;
  const pinBonus = entry.pinned ? 1.5 : 0;
  return statusRank + sourceBonus + confBonus + pinBonus;
}

function getEntryTimestampMs(entry: MemoryEntry): number {
  const ms = Date.parse(entry.lastVerifiedAt ?? entry.updatedAt ?? entry.createdAt);
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Deterministic, safety-first conflict resolution advisor.
 * - NEVER allows a temporary/assumption/ai-conclusion entry to silently supersede a confirmed-fact.
 * - Always returns `safeToAutoResolve: false` so user control is preserved.
 */
export function recommendSafeConflictResolution(
  entryA: MemoryEntry,
  entryB: MemoryEntry
): ConflictAdvisory {
  const relA = getEntryReliabilityScore(entryA);
  const relB = getEntryReliabilityScore(entryB);
  const statusA = entryA.factStatus ?? 'user-stated';
  const statusB = entryB.factStatus ?? 'user-stated';
  const timeA = getEntryTimestampMs(entryA);
  const timeB = getEntryTimestampMs(entryB);

  // Protect confirmed/pinned memories from uncertain/temporary overrides
  const aIsDurable = statusA === 'confirmed-fact' || entryA.pinned;
  const bIsDurable = statusB === 'confirmed-fact' || entryB.pinned;
  const aIsWeak = statusA === 'temporary' || statusA === 'assumption' || statusA === 'ai-conclusion';
  const bIsWeak = statusB === 'temporary' || statusB === 'assumption' || statusB === 'ai-conclusion';

  if (aIsDurable && bIsWeak) {
    return {
      entryAId: entryA.id,
      entryBId: entryB.id,
      recommendedAction: 'keep-a-supersede-b',
      safeToAutoResolve: false,
      protectedEntryId: entryA.id,
      reason: `Protected reliable "${statusA}" record from being overridden by "${statusB}" entry.`,
    };
  }
  if (bIsDurable && aIsWeak) {
    return {
      entryAId: entryA.id,
      entryBId: entryB.id,
      recommendedAction: 'keep-b-supersede-a',
      safeToAutoResolve: false,
      protectedEntryId: entryB.id,
      reason: `Protected reliable "${statusB}" record from being overridden by "${statusA}" entry.`,
    };
  }

  // User corrections take explicit priority over older non-correction entries
  if (entryA.source === 'correction' && entryB.source !== 'correction' && timeA >= timeB) {
    return {
      entryAId: entryA.id,
      entryBId: entryB.id,
      recommendedAction: 'keep-a-supersede-b',
      safeToAutoResolve: false,
      protectedEntryId: entryA.id,
      reason: 'Entry A is a more recent explicit user correction.',
    };
  }
  if (entryB.source === 'correction' && entryA.source !== 'correction' && timeB >= timeA) {
    return {
      entryAId: entryA.id,
      entryBId: entryB.id,
      recommendedAction: 'keep-b-supersede-a',
      safeToAutoResolve: false,
      protectedEntryId: entryB.id,
      reason: 'Entry B is a more recent explicit user correction.',
    };
  }

  // Clear reliability gap (>= 1.5 points) favors the higher-reliability entry
  if (relA - relB >= 1.5) {
    return {
      entryAId: entryA.id,
      entryBId: entryB.id,
      recommendedAction: 'keep-a-supersede-b',
      safeToAutoResolve: false,
      protectedEntryId: entryA.id,
      reason: 'Entry A has significantly higher source reliability and confidence.',
    };
  }
  if (relB - relA >= 1.5) {
    return {
      entryAId: entryA.id,
      entryBId: entryB.id,
      recommendedAction: 'keep-b-supersede-a',
      safeToAutoResolve: false,
      protectedEntryId: entryB.id,
      reason: 'Entry B has significantly higher source reliability and confidence.',
    };
  }

  // Ambiguous or equally reliable conflict -> require explicit user review
  return {
    entryAId: entryA.id,
    entryBId: entryB.id,
    recommendedAction: 'require-user-review',
    safeToAutoResolve: false,
    reason: 'Both records have comparable reliability; explicit owner review is required.',
  };
}

/**
 * Summarizes Stage 5 feedback + Stage 8 persistent task outcomes strictly distinguishing
 * verified success, verified failure, uncertain outcomes, and dispatched-only records.
 * NEVER treats dispatched/executed/unconfirmed outcomes as proof of success.
 */
export function summarizeOutcomesForContext(params?: {
  feedbackRecords?: ExecutionFeedbackRecord[];
  maxRecentActions?: number;
}): VerifiedOutcomeSummary {
  const maxRecent = Math.max(1, Math.min(10, params?.maxRecentActions ?? 5));
  const records = params?.feedbackRecords ?? listExecutionFeedbackRecords();

  let verifiedSuccessCount = 0;
  let verifiedFailureCount = 0;
  let unconfirmedCount = 0;
  let uncertainCount = 0;
  let dispatchedOnlyCount = 0;

  const recentVerifiedSet = new Set<string>();
  const recentUnreliableSet = new Set<string>();

  for (const rec of records) {
    if (rec.outcome === 'verified_success' || rec.outcome === 'recovered_success') {
      verifiedSuccessCount += 1;
      if (recentVerifiedSet.size < maxRecent) recentVerifiedSet.add(rec.canonicalActionId);
    } else if (rec.outcome === 'verified_failure') {
      verifiedFailureCount += 1;
      if (recentUnreliableSet.size < maxRecent) recentUnreliableSet.add(rec.canonicalActionId);
    } else if (rec.verificationStatus === 'dispatched') {
      dispatchedOnlyCount += 1;
      unconfirmedCount += 1;
    } else if (rec.outcome === 'unconfirmed' || rec.verificationStatus === 'executed' || rec.verificationStatus === 'unconfirmed') {
      unconfirmedCount += 1;
    }
  }

  // Include Stage 8 uncertain/interrupted tasks
  const recentUncertainTaskIds: string[] = [];
  try {
    const tasks = loadAutonomousTasks();
    for (const t of tasks) {
      const hasUncertain =
        (t.uncertainNodeIds && t.uncertainNodeIds.length > 0) || t.status === 'interrupted';
      if (hasUncertain) {
        uncertainCount += Math.max(1, t.uncertainNodeIds?.length ?? 0);
        if (recentUncertainTaskIds.length < maxRecent) recentUncertainTaskIds.push(t.id);
      }
    }
  } catch {
    // Non-fatal if task store unavailable
  }

  // Also cross-check Stage 5 reliability metrics for unreliable actions
  try {
    const stats = computeActionReliability();
    for (const stat of stats) {
      if (
        (stat.repeatedlyFailing ||
          (stat.verifiedSuccessRate !== null && stat.verifiedSuccessRate <= 0.5)) &&
        recentUnreliableSet.size < maxRecent
      ) {
        recentUnreliableSet.add(stat.canonicalActionId);
      }
    }
  } catch {
    // Non-fatal
  }

  return {
    verifiedSuccessCount,
    verifiedFailureCount,
    unconfirmedCount,
    uncertainCount,
    dispatchedOnlyCount,
    recentVerifiedActions: Array.from(recentVerifiedSet),
    recentUnreliableActions: Array.from(recentUnreliableSet),
    recentUncertainTaskIds,
    hasReliableSuccessEvidence:
      verifiedSuccessCount > 0 && verifiedSuccessCount >= verifiedFailureCount,
  };
}

/**
 * Safely expires and archives temporary/outdated memory entries without deleting
 * durable confirmed facts or pinned entries, and enforces bounded storage limits.
 */
export function archiveExpiredTemporaryContext(
  entries: MemoryEntry[],
  opts?: { limits?: MemoryStorageLimits; nowMs?: number }
): {
  active: MemoryEntry[];
  archived: MemoryEntry[];
  removedExpired: number;
  removedOverflow: number;
  cleanedRefs: number;
} {
  const limits = opts?.limits ?? DEFAULT_MEMORY_STORAGE_LIMITS;
  const nowMs = opts?.nowMs ?? Date.now();
  const archived: MemoryEntry[] = [];
  const candidates: MemoryEntry[] = [];

  for (const e of entries) {
    if (e.pinned) {
      candidates.push(e);
      continue;
    }
    const expired = isEntryExpired(e, nowMs);
    const staleTemp =
      (e.factStatus === 'temporary' || e.memoryLayer === 'short-term') &&
      isEntryOutdated(e, limits, nowMs);

    if (expired || staleTemp) {
      archived.push({ ...e, outdated: true });
    } else {
      candidates.push(e);
    }
  }

  const limited = enforceMemoryStorageLimits(candidates, limits, nowMs);
  return {
    active: limited.entries,
    archived,
    removedExpired: limited.removedExpired + archived.length,
    removedOverflow: limited.removedOverflow,
    cleanedRefs: limited.cleanedRefs,
  };
}

/**
 * Builds a structured, privacy-preserving, explainable TaskContextPackage
 * for an incoming task or conversation turn.
 *
 * Strictly enforces:
 *   - `shareMemoryWithAI === false` => ZERO persistent memories or working memory exposed in promptLines.
 *   - Working/temporary context kept separate from persistent memories (never auto-promoted).
 *   - Redacts accidental secret patterns in working context notes.
 *   - Returns `authorizationLevel: 'informational-only'`.
 */
export function buildTaskContextPackage(params: {
  query: string;
  entries: MemoryEntry[];
  shareMemoryWithAI: boolean;
  plannerContext?: PlannerContext;
  conversationId?: string;
  projectId?: string;
  limit?: number;
  nowMs?: number;
  feedbackRecords?: ExecutionFeedbackRecord[];
}): TaskContextPackage {
  const nowMs = params.nowMs ?? Date.now();
  const cleanQuery = params.query.trim();
  const limit = Math.min(12, Math.max(1, params.limit ?? 6));

  const outcomeSummary = summarizeOutcomesForContext({
    feedbackRecords: params.feedbackRecords,
  });

  // Strictly respect privacy toggle: expose zero private memories when disabled
  if (!params.shareMemoryWithAI) {
    return {
      schemaVersion: NMAI_STAGE9_SCHEMA_VERSION,
      subsystem: NMAI_STAGE9_SUBSYSTEM,
      authorizationLevel: 'informational-only',
      isSemanticAiModelCall: false,
      query: cleanQuery,
      privacySharedWithAI: false,
      sessionWorkingContext: [],
      persistentMemories: [],
      userPreferences: [],
      promptLines: [],
      verifiedSkillIds: [],
      outcomeSummary,
      conflictAdvisories: [],
      stats: {
        totalCandidatesScanned: params.entries.length,
        returnedPersistentCount: 0,
        returnedWorkingCount: 0,
        outdatedOrExpiredExcluded: true,
        estimatedTokens: 0,
        hasConflicts: false,
        projectMatched: false,
      },
      generatedAt: new Date(nowMs).toISOString(),
    };
  }

  const retrieval: MemoryRetrievalResult = retrieveMemoriesForTask(params.entries, {
    query: cleanQuery,
    limit,
    conversationId: params.conversationId,
    projectId: params.projectId,
    includeOutdated: false,
    includeSuperseded: false,
    includeWorkingMemory: true,
    nowMs,
  });

  // Separate temporary working items & redact any accidental secret patterns
  const rawWorking = retrieval.workingItems.length > 0
    ? retrieval.workingItems
    : getWorkingMemoryItems(params.conversationId).slice(0, 3);
  const safeWorking: WorkingMemoryItem[] = rawWorking
    .map((w) => {
      const check = filterSensitiveMemoryContent(w.value);
      if (check.blocked) return null;
      return { ...w, value: check.text.slice(0, 180) };
    })
    .filter((w): w is WorkingMemoryItem => Boolean(w));

  const userPreferences = retrieval.items.filter(
    (item) => item.entry.memoryLayer === 'preference' || item.entry.category === 'preference'
  );

  // Build conflict advisories for any returned entries linked via conflictsWithIds
  const conflictAdvisories: ConflictAdvisory[] = [];
  const seenPairs = new Set<string>();
  const byId = new Map(params.entries.map((e) => [e.id, e]));
  for (const item of retrieval.items) {
    for (const otherId of item.entry.conflictsWithIds ?? []) {
      const pairKey = [item.entry.id, otherId].sort().join('::');
      if (seenPairs.has(pairKey)) continue;
      const other = byId.get(otherId);
      if (!other || other.supersededById) continue;
      seenPairs.add(pairKey);
      conflictAdvisories.push(recommendSafeConflictResolution(item.entry, other));
    }
  }

  // Verified Skill Memory matches only (never unapproved Stage 5 candidates)
  const verifiedSkillIds = params.plannerContext
    ? findMatchingSkills(cleanQuery, 3)
        .filter((s) => s.verified === true && validateSkillForExecution(s, params.plannerContext!).eligible)
        .map((s) => s.id)
    : [];

  return {
    schemaVersion: NMAI_STAGE9_SCHEMA_VERSION,
    subsystem: NMAI_STAGE9_SUBSYSTEM,
    authorizationLevel: 'informational-only',
    isSemanticAiModelCall: false,
    query: cleanQuery,
    privacySharedWithAI: true,
    sessionWorkingContext: safeWorking,
    persistentMemories: retrieval.items,
    userPreferences,
    promptLines: retrieval.promptLines,
    verifiedSkillIds,
    outcomeSummary,
    conflictAdvisories,
    stats: {
      totalCandidatesScanned: params.entries.length,
      returnedPersistentCount: retrieval.items.length,
      returnedWorkingCount: safeWorking.length,
      outdatedOrExpiredExcluded: true,
      estimatedTokens: retrieval.contextSignal.estimatedTokens,
      hasConflicts: retrieval.contextSignal.hasConflicts || conflictAdvisories.length > 0,
      projectMatched: retrieval.contextSignal.projectMatched,
    },
    generatedAt: new Date(nowMs).toISOString(),
  };
}
