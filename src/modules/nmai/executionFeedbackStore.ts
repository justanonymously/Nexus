/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 5
 * Dedicated Versioned Persistence & Privacy Layer
 *
 * Uses a dedicated storage key (`nexus_nmai_execution_feedback_v1`) strictly
 * separate from Phase 5.5 AI response feedback (`nexus_feedback_snapshot_v1`).
 *
 * Guarantees:
 *   - Schema versioning & automatic corruption recovery
 *   - Bounded storage limits (FIFO eviction of oldest records)
 *   - Duplicate prevention via deterministic fingerprints
 *   - Privacy redaction (strips credentials, OTPs, emails, phones, and raw screen dumps)
 *   - Offline-first local persistence with injectable test/memory driver
 *   - Export and deletion controls
 */

import { redactErrorMessage } from './errorRecovery.ts';
import {
  DEFAULT_STAGE5_STORAGE_LIMITS,
  NMAI_STAGE5_SCHEMA_VERSION,
  NMAI_STAGE5_SUBSYSTEM,
  type ExecutionFeedbackOutcome,
  type ExecutionFeedbackRecord,
  type ExecutionFeedbackSnapshot,
  type LearnedProcedureCandidate,
  type SelectorReference,
  type SelectorReliabilityRecord,
  type Stage5StorageLimits,
  type Stage5StorageLoadResult,
  type VerificationEvidenceRef,
  type WorkflowRecommendation,
} from './executionFeedbackTypes.ts';

export const STAGE5_STORAGE_KEY = 'nexus_nmai_execution_feedback_v1';

const VALID_OUTCOMES = new Set<ExecutionFeedbackOutcome>([
  'verified_success',
  'verified_failure',
  'unconfirmed',
  'cancelled',
  'recovered_success',
]);

const SENSITIVE_KEY_RX = /(?:^|[^a-z0-9])(?:password|passwd|passcode|pin|otp|secret|token|apikey|api_key|bearer|cvv|ssn|credential|auth)(?:[^a-z0-9]|$)/i;

export interface Stage5StorageDriver {
  readonly backend: 'localStorage' | 'memory';
  load(): string | null;
  save(serialized: string): void;
  clear(): void;
}

export function createEmptyStage5Snapshot(): ExecutionFeedbackSnapshot {
  return {
    schemaVersion: NMAI_STAGE5_SCHEMA_VERSION,
    subsystem: NMAI_STAGE5_SUBSYSTEM,
    records: [],
    selectorRecords: [],
    recommendations: [],
    candidates: [],
    updatedAt: new Date().toISOString(),
  };
}

export function createInMemoryStage5Driver(): Stage5StorageDriver {
  let data: string | null = null;
  return {
    backend: 'memory',
    load: () => data,
    save: (serialized: string) => {
      data = serialized;
    },
    clear: () => {
      data = null;
    },
  };
}

function createDefaultBrowserDriver(): Stage5StorageDriver {
  return {
    backend: 'localStorage',
    load: () => {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return null;
        return window.localStorage.getItem(STAGE5_STORAGE_KEY);
      } catch {
        return null;
      }
    },
    save: (serialized: string) => {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return;
        window.localStorage.setItem(STAGE5_STORAGE_KEY, serialized);
      } catch {
        // Ignore quota errors cleanly; never crash execution pipeline
      }
    },
    clear: () => {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return;
        window.localStorage.removeItem(STAGE5_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    },
  };
}

let activeDriver: Stage5StorageDriver = createDefaultBrowserDriver();
let activeLimits: Stage5StorageLimits = { ...DEFAULT_STAGE5_STORAGE_LIMITS };

/** Inject a deterministic driver (e.g. in-memory for tests) and optional limits. */
export function configureStage5Storage(
  driver: Stage5StorageDriver,
  limits?: Partial<Stage5StorageLimits>
): void {
  activeDriver = driver;
  activeLimits = { ...DEFAULT_STAGE5_STORAGE_LIMITS, ...(limits ?? {}) };
}

export function resetStage5StorageConfiguration(): void {
  activeDriver = createDefaultBrowserDriver();
  activeLimits = { ...DEFAULT_STAGE5_STORAGE_LIMITS };
}

export function getStage5StorageLimits(): Stage5StorageLimits {
  return { ...activeLimits };
}

/**
 * Redacts sensitive content and truncates to max length so credentials, OTPs,
 * private notifications, or full screen dumps are never persisted.
 */
export function sanitizeFeedbackText(
  raw: string | undefined,
  maxLength = activeLimits.maxTextLength
): { text: string | undefined; redacted: boolean } {
  if (!raw || typeof raw !== 'string') return { text: undefined, redacted: false };
  const trimmed = raw.trim();
  if (!trimmed) return { text: undefined, redacted: false };
  const { text, redacted } = redactErrorMessage(trimmed);
  // Strip any accidental multi-line screen-dump payloads
  const singleLine = text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const truncated = singleLine.length > maxLength ? `${singleLine.slice(0, maxLength)}…` : singleLine;
  return { text: truncated, redacted: redacted || singleLine.length > maxLength };
}

/**
 * Sanitizes a selector reference. Coordinate selectors store rounded buckets
 * (not raw sensitive input text), and sensitive labels are redacted.
 */
export function sanitizeSelectorReference(
  ref: SelectorReference | undefined
): { ref: SelectorReference | undefined; redacted: boolean } {
  if (!ref || !ref.selectorKey) return { ref: undefined, redacted: false };
  let redacted = false;
  let selectorKey = ref.selectorKey.trim();

  if (SENSITIVE_KEY_RX.test(selectorKey)) {
    selectorKey = '[REDACTED_SELECTOR]';
    redacted = true;
  } else {
    const clean = sanitizeFeedbackText(selectorKey, 120);
    selectorKey = clean.text ?? 'unknown';
    redacted = clean.redacted;
  }

  let structuralFingerprint: string | undefined;
  if (ref.structuralFingerprint) {
    const cleanFp = sanitizeFeedbackText(ref.structuralFingerprint, 64);
    structuralFingerprint = cleanFp.text;
    redacted = redacted || cleanFp.redacted;
  }

  return {
    ref: {
      selectorKey,
      strategy: ref.strategy,
      targetAppPackage: ref.targetAppPackage?.trim().slice(0, 128) || undefined,
      structuralFingerprint,
    },
    redacted,
  };
}

/** Sanitizes a compact Stage 2 verification evidence reference. */
export function sanitizeEvidenceRef(
  ref: VerificationEvidenceRef | undefined
): { ref: VerificationEvidenceRef | undefined; redacted: boolean } {
  if (!ref) return { ref: undefined, redacted: false };
  if (ref.predicateKind === 'editable_text_readback') {
    // Never retain typed user text in feedback history
    return {
      ref: {
        predicateKind: ref.predicateKind,
        source: ref.source,
        status: ref.status,
        capturedAt: ref.capturedAt,
        matched: Boolean(ref.matched),
        summary: ref.matched ? 'Editable text readback matched.' : 'Editable text readback did not match.',
      },
      redacted: true,
    };
  }
  const cleanSummary = sanitizeFeedbackText(ref.summary, 200);
  return {
    ref: {
      predicateKind: ref.predicateKind,
      source: ref.source,
      status: ref.status,
      capturedAt: ref.capturedAt,
      matched: Boolean(ref.matched),
      summary: cleanSummary.text,
    },
    redacted: cleanSummary.redacted,
  };
}

export function computeRecordFingerprint(input: {
  requestId: string;
  canonicalActionId: string;
  sourceKind: string;
  workflowId?: string;
  macroId?: string;
  stepId?: string;
  outcome: ExecutionFeedbackOutcome;
}): string {
  return [
    input.requestId.trim(),
    input.canonicalActionId.trim(),
    input.sourceKind,
    input.workflowId ?? '',
    input.macroId ?? '',
    input.stepId ?? '',
    input.outcome,
  ].join('|');
}

function isValidRecord(value: unknown): value is ExecutionFeedbackRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<ExecutionFeedbackRecord>;
  return (
    typeof r.id === 'string' &&
    r.schemaVersion === NMAI_STAGE5_SCHEMA_VERSION &&
    r.subsystem === NMAI_STAGE5_SUBSYSTEM &&
    r.isModelWeightTraining === false &&
    typeof r.requestId === 'string' &&
    typeof r.canonicalActionId === 'string' &&
    typeof r.outcome === 'string' &&
    VALID_OUTCOMES.has(r.outcome as ExecutionFeedbackOutcome) &&
    typeof r.fingerprint === 'string' &&
    typeof r.timestamp === 'string'
  );
}

function isValidSelectorRecord(value: unknown): value is SelectorReliabilityRecord {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<SelectorReliabilityRecord>;
  return (
    typeof s.selectorKey === 'string' &&
    typeof s.canonicalActionId === 'string' &&
    typeof s.successCount === 'number' &&
    typeof s.failureCount === 'number'
  );
}

function isValidRecommendation(value: unknown): value is WorkflowRecommendation {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Partial<WorkflowRecommendation>;
  return (
    typeof rec.id === 'string' &&
    typeof rec.title === 'string' &&
    typeof rec.canonicalActionId === 'string' &&
    rec.approvalRequired === true &&
    Array.isArray(rec.evidenceRecordIds)
  );
}

function isValidCandidate(value: unknown): value is LearnedProcedureCandidate {
  if (!value || typeof value !== 'object') return false;
  const c = value as Partial<LearnedProcedureCandidate>;
  return (
    typeof c.id === 'string' &&
    c.schemaVersion === NMAI_STAGE5_SCHEMA_VERSION &&
    typeof c.name === 'string' &&
    Array.isArray(c.steps) &&
    Array.isArray(c.evidenceRecordIds)
  );
}

export function loadStage5SnapshotWithStatus(): Stage5StorageLoadResult {
  const raw = activeDriver.load();
  if (!raw) {
    return { snapshot: createEmptyStage5Snapshot(), recoveredFromCorruption: false };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<ExecutionFeedbackSnapshot>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const empty = createEmptyStage5Snapshot();
      saveStage5Snapshot(empty);
      return {
        snapshot: empty,
        recoveredFromCorruption: true,
        warning: 'Corrupted NMAI Stage 5 feedback storage (non-object payload); reset cleanly.',
      };
    }

    if (parsed.schemaVersion !== NMAI_STAGE5_SCHEMA_VERSION || parsed.subsystem !== NMAI_STAGE5_SUBSYSTEM) {
      const empty = createEmptyStage5Snapshot();
      saveStage5Snapshot(empty);
      return {
        snapshot: empty,
        recoveredFromCorruption: true,
        warning: `Incompatible Stage 5 schema/subsystem (${String(parsed.schemaVersion)}/${String(parsed.subsystem)}); reset cleanly.`,
      };
    }

    const snapshot: ExecutionFeedbackSnapshot = {
      schemaVersion: NMAI_STAGE5_SCHEMA_VERSION,
      subsystem: NMAI_STAGE5_SUBSYSTEM,
      records: Array.isArray(parsed.records)
        ? parsed.records.filter(isValidRecord).slice(0, activeLimits.maxRecords)
        : [],
      selectorRecords: Array.isArray(parsed.selectorRecords)
        ? parsed.selectorRecords.filter(isValidSelectorRecord).slice(0, activeLimits.maxSelectorRecords)
        : [],
      recommendations: Array.isArray(parsed.recommendations)
        ? parsed.recommendations.filter(isValidRecommendation).slice(0, activeLimits.maxRecommendations)
        : [],
      candidates: Array.isArray(parsed.candidates)
        ? parsed.candidates.filter(isValidCandidate).slice(0, activeLimits.maxCandidates)
        : [],
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };

    const droppedAny =
      (Array.isArray(parsed.records) && snapshot.records.length !== Math.min(parsed.records.length, activeLimits.maxRecords)) ||
      (Array.isArray(parsed.selectorRecords) && snapshot.selectorRecords.length !== Math.min(parsed.selectorRecords.length, activeLimits.maxSelectorRecords));

    return {
      snapshot,
      recoveredFromCorruption: droppedAny,
      warning: droppedAny ? 'Dropped malformed entries during Stage 5 snapshot load.' : undefined,
    };
  } catch {
    const empty = createEmptyStage5Snapshot();
    saveStage5Snapshot(empty);
    return {
      snapshot: empty,
      recoveredFromCorruption: true,
      warning: 'Failed to parse NMAI Stage 5 feedback JSON; recovered with clean empty store.',
    };
  }
}

export function loadStage5Snapshot(): ExecutionFeedbackSnapshot {
  return loadStage5SnapshotWithStatus().snapshot;
}

export function saveStage5Snapshot(snapshot: ExecutionFeedbackSnapshot): void {
  const bounded: ExecutionFeedbackSnapshot = {
    schemaVersion: NMAI_STAGE5_SCHEMA_VERSION,
    subsystem: NMAI_STAGE5_SUBSYSTEM,
    records: snapshot.records.slice(0, activeLimits.maxRecords),
    selectorRecords: snapshot.selectorRecords.slice(0, activeLimits.maxSelectorRecords),
    recommendations: snapshot.recommendations.slice(0, activeLimits.maxRecommendations),
    candidates: snapshot.candidates.slice(0, activeLimits.maxCandidates),
    updatedAt: new Date().toISOString(),
  };
  activeDriver.save(JSON.stringify(bounded));
}

export function deleteExecutionFeedbackRecord(recordId: string): boolean {
  const snap = loadStage5Snapshot();
  const next = snap.records.filter((r) => r.id !== recordId);
  if (next.length === snap.records.length) return false;
  snap.records = next;
  saveStage5Snapshot(snap);
  return true;
}

export function clearExecutionFeedback(): void {
  activeDriver.clear();
}

export function exportExecutionFeedbackJson(): string {
  const snap = loadStage5Snapshot();
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      subsystem: NMAI_STAGE5_SUBSYSTEM,
      schemaVersion: NMAI_STAGE5_SCHEMA_VERSION,
      isModelWeightTraining: false,
      privacyNote: 'Local automation feedback export. Credentials, OTPs, editable text, and raw screen dumps are redacted.',
      recordCount: snap.records.length,
      records: snap.records,
      selectorRecords: snap.selectorRecords,
      recommendations: snap.recommendations,
      candidates: snap.candidates,
    },
    null,
    2
  );
}

export function getStage5StorageStats(): {
  backend: 'localStorage' | 'memory';
  recordCount: number;
  selectorRecordCount: number;
  recommendationCount: number;
  candidateCount: number;
  limits: Stage5StorageLimits;
} {
  const snap = loadStage5Snapshot();
  return {
    backend: activeDriver.backend,
    recordCount: snap.records.length,
    selectorRecordCount: snap.selectorRecords.length,
    recommendationCount: snap.recommendations.length,
    candidateCount: snap.candidates.length,
    limits: { ...activeLimits },
  };
}
