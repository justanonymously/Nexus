/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 5
 * Adaptive Reliability Engine & Selector Drift Detection
 *
 * Purely deterministic, explainable, offline-first analytics over local
 * automation execution feedback records (`nexus_nmai_execution_feedback_v1`).
 *
 * STRICT GUARANTEES:
 *   - NEVER upgrades `dispatched` or `executed` to `verified_success`.
 *   - NEVER fabricates confidence or success-rate scores (`null` when 0 verified outcomes).
 *   - NEVER calls Gemini, external APIs, or uploads execution logs.
 *   - NEVER trains or modifies neural-network model weights.
 *   - Every generated recommendation requires explicit user approval (`approvalRequired: true`).
 */

import {
  type NmaiErrorCategory,
  type NmaiErrorCode,
  type RecoveryStrategy,
} from './errorRecovery.ts';
import type {
  VerificationEvidence,
  VerificationOutcomeState,
} from './verificationEngine.ts';
import {
  NMAI_STAGE5_SCHEMA_VERSION,
  NMAI_STAGE5_SUBSYSTEM,
  type ActionReliabilityStats,
  type ExecutionFeedbackOutcome,
  type ExecutionFeedbackRecord,
  type ExecutionFeedbackSnapshot,
  type ExecutionSourceKind,
  type RecoveryPatternInsight,
  type ReliabilityTrend,
  type SelectorDriftRecommendation,
  type SelectorReference,
  type SelectorReliabilityRecord,
  type UnreliableStepAlert,
  type VerificationEvidenceRef,
  type WorkflowRecommendation,
} from './executionFeedbackTypes.ts';
import {
  computeRecordFingerprint,
  getStage5StorageLimits,
  loadStage5Snapshot,
  sanitizeEvidenceRef,
  sanitizeFeedbackText,
  sanitizeSelectorReference,
  saveStage5Snapshot,
} from './executionFeedbackStore.ts';

export interface RecordExecutionFeedbackInput {
  requestId: string;
  canonicalActionId: string;
  rawCommand?: string;
  sourceKind: ExecutionSourceKind;
  workflowId?: string;
  macroId?: string;
  stepId?: string;
  appPackage?: string;
  appCapabilityTag?: string;
  verificationStatus: VerificationOutcomeState;
  cancelled?: boolean;
  errorCode?: NmaiErrorCode;
  errorCategory?: NmaiErrorCategory;
  recoveryAttempts?: number;
  recoveryStrategies?: RecoveryStrategy[];
  evidence?: VerificationEvidence | null;
  evidenceRef?: VerificationEvidenceRef;
  selectorRef?: SelectorReference;
  userCorrection?: string;
  userRating?: 'positive' | 'negative' | 'neutral';
  durationMs?: number;
  timestamp?: string;
}

export interface RecordFeedbackResult {
  recorded: boolean;
  duplicate: boolean;
  record?: ExecutionFeedbackRecord;
  downgradedFromUnverifiedDispatch: boolean;
}

const DEFAULT_MIN_TREND_SAMPLES = 4;
const DEFAULT_REPEATED_FAILURE_THRESHOLD = 2;

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function roundRatio(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.round((num / den) * 1000) / 1000;
}

/**
 * Resolves the truthful Stage 5 execution outcome from Stage 2 verification status.
 * Strictly forbids upgrading `dispatched` or `executed` to `verified_success`.
 */
export function deriveTruthfulOutcome(params: {
  verificationStatus: VerificationOutcomeState;
  cancelled?: boolean;
  errorCode?: NmaiErrorCode;
  recoveryAttempts: number;
}): { outcome: ExecutionFeedbackOutcome; downgradedFromUnverifiedDispatch: boolean } {
  if (params.cancelled || params.errorCode === 'CANCELLED' || params.errorCode === 'ABORT_NOT_INTERRUPTIBLE') {
    return { outcome: 'cancelled', downgradedFromUnverifiedDispatch: false };
  }

  if (params.verificationStatus === 'verified' && params.recoveryAttempts > 1) {
    return {
      outcome: 'recovered_success',
      downgradedFromUnverifiedDispatch: false,
    };
  }

  if (params.verificationStatus === 'verified' && !params.errorCode) {
    return {
      outcome: 'verified_success',
      downgradedFromUnverifiedDispatch: false,
    };
  }

  if (params.verificationStatus === 'dispatched' || params.verificationStatus === 'executed') {
    return { outcome: 'unconfirmed', downgradedFromUnverifiedDispatch: true };
  }

  if (params.verificationStatus === 'unconfirmed') {
    return { outcome: 'unconfirmed', downgradedFromUnverifiedDispatch: false };
  }

  return { outcome: 'verified_failure', downgradedFromUnverifiedDispatch: false };
}

function buildEvidenceRefFromStage2(
  evidence: VerificationEvidence | null | undefined,
  verificationStatus: VerificationOutcomeState,
  matched: boolean
): VerificationEvidenceRef | undefined {
  if (!evidence) return undefined;
  return {
    predicateKind: evidence.predicateKind,
    source: evidence.source,
    status: verificationStatus,
    capturedAt: evidence.capturedAt,
    matched,
    summary: evidence.note,
  };
}

function updateSelectorRecordInSnapshot(
  snapshot: ExecutionFeedbackSnapshot,
  record: ExecutionFeedbackRecord
): void {
  if (!record.selectorRef) return;
  const sel = record.selectorRef;
  const key = `${sel.targetAppPackage ?? record.appPackage ?? ''}::${record.canonicalActionId}::${sel.selectorKey}`;

  let existing = snapshot.selectorRecords.find(
    (s) => `${s.appPackage ?? ''}::${s.canonicalActionId}::${s.selectorKey}` === key
  );

  if (!existing) {
    existing = {
      selectorKey: sel.selectorKey,
      strategy: sel.strategy,
      appPackage: sel.targetAppPackage ?? record.appPackage,
      canonicalActionId: record.canonicalActionId,
      successCount: 0,
      failureCount: 0,
      uiChangedCount: 0,
      selectorNotFoundCount: 0,
      lastStructuralFingerprint: sel.structuralFingerprint,
      fingerprintChangedCount: 0,
      driftDetected: false,
      recommendation: 'insufficient_data',
      lastSeenAt: record.timestamp,
    };
    snapshot.selectorRecords.unshift(existing);
  }

  const isSuccess = record.outcome === 'verified_success' || record.outcome === 'recovered_success';
  const isFailure = record.outcome === 'verified_failure';

  if (isSuccess) {
    existing.successCount += 1;
  } else if (isFailure) {
    existing.failureCount += 1;
  }

  if (record.errorCode === 'UI_CHANGED') {
    existing.uiChangedCount += 1;
  }
  if (record.errorCode === 'SELECTOR_NOT_FOUND') {
    existing.selectorNotFoundCount += 1;
  }

  if (sel.structuralFingerprint) {
    if (
      existing.lastStructuralFingerprint &&
      existing.lastStructuralFingerprint !== sel.structuralFingerprint
    ) {
      existing.fingerprintChangedCount += 1;
    }
    existing.lastStructuralFingerprint = sel.structuralFingerprint;
  }

  existing.lastSeenAt = record.timestamp;

  // Deterministic drift evaluation
  const driftReasons: string[] = [];
  if (existing.uiChangedCount >= 1) {
    driftReasons.push(`${existing.uiChangedCount} UI_CHANGED event(s)`);
  }
  if (existing.selectorNotFoundCount >= 2 || (existing.successCount > 0 && existing.selectorNotFoundCount >= 1)) {
    driftReasons.push(`${existing.selectorNotFoundCount} SELECTOR_NOT_FOUND failure(s)`);
  }
  if (existing.fingerprintChangedCount >= 1) {
    driftReasons.push(`${existing.fingerprintChangedCount} structural fingerprint shift(s)`);
  }
  if (existing.successCount >= 1 && existing.failureCount >= 2) {
    driftReasons.push(`failed ${existing.failureCount} time(s) after ${existing.successCount} prior verified success(es)`);
  }

  const totalObserved = existing.successCount + existing.failureCount;
  if (driftReasons.length > 0) {
    existing.driftDetected = true;
    existing.driftReason = driftReasons.join('; ');
    existing.recommendation = 'reidentify_selector';
  } else if (existing.strategy === 'coordinates' && existing.failureCount >= 1) {
    existing.driftDetected = true;
    existing.driftReason = 'Coordinate-based selector failed; layout shift likely.';
    existing.recommendation = 'prefer_view_id';
  } else if (existing.strategy === 'text' && existing.failureCount >= 2) {
    existing.driftDetected = true;
    existing.driftReason = 'Text-based selector failed repeatedly; label wording may have changed.';
    existing.recommendation = 'prefer_view_id';
  } else if (totalObserved < 2) {
    existing.driftDetected = false;
    existing.driftReason = undefined;
    existing.recommendation = 'insufficient_data';
  } else {
    existing.driftDetected = false;
    existing.driftReason = undefined;
    existing.recommendation = 'stable';
  }

  const limits = getStage5StorageLimits();
  if (snapshot.selectorRecords.length > limits.maxSelectorRecords) {
    snapshot.selectorRecords = snapshot.selectorRecords
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .slice(0, limits.maxSelectorRecords);
  }
}

/**
 * Persists a single sanitized, deduplicated automation execution feedback record.
 * Safe to invoke from workflow, macro, and agent runners without throwing.
 */
export function recordExecutionFeedback(
  input: RecordExecutionFeedbackInput
): RecordFeedbackResult {
  const recoveryAttempts = Math.max(1, Math.round(input.recoveryAttempts ?? 1));
  const { outcome, downgradedFromUnverifiedDispatch } = deriveTruthfulOutcome({
    verificationStatus: input.verificationStatus,
    cancelled: input.cancelled,
    errorCode: input.errorCode,
    recoveryAttempts,
  });

  const normalizedVerificationStatus: VerificationOutcomeState = downgradedFromUnverifiedDispatch
    ? 'unconfirmed'
    : input.verificationStatus;

  const fingerprint = computeRecordFingerprint({
    requestId: input.requestId || generateId('req'),
    canonicalActionId: input.canonicalActionId,
    sourceKind: input.sourceKind,
    workflowId: input.workflowId,
    macroId: input.macroId,
    stepId: input.stepId,
    outcome,
  });

  const snap = loadStage5Snapshot();
  if (snap.records.some((r) => r.fingerprint === fingerprint)) {
    return {
      recorded: false,
      duplicate: true,
      downgradedFromUnverifiedDispatch,
    };
  }

  const cleanCorrection = sanitizeFeedbackText(input.userCorrection);
  const cleanSelector = sanitizeSelectorReference(input.selectorRef);
  const rawEvidenceRef =
    input.evidenceRef ??
    buildEvidenceRefFromStage2(
      input.evidence,
      normalizedVerificationStatus,
      outcome === 'verified_success' || outcome === 'recovered_success'
    );
  const cleanEvidence = sanitizeEvidenceRef(rawEvidenceRef);
  const cleanRawCommand = sanitizeFeedbackText(input.rawCommand, 120);

  const uniqueStrategies = Array.from(
    new Set((input.recoveryStrategies ?? []).filter((s) => s && s !== 'none'))
  );

  const record: ExecutionFeedbackRecord = {
    id: generateId('nmaifb'),
    schemaVersion: NMAI_STAGE5_SCHEMA_VERSION,
    subsystem: NMAI_STAGE5_SUBSYSTEM,
    isModelWeightTraining: false,
    requestId: input.requestId || generateId('req'),
    canonicalActionId: input.canonicalActionId.trim(),
    rawCommand: cleanRawCommand.text,
    sourceKind: input.sourceKind,
    workflowId: input.workflowId,
    macroId: input.macroId,
    stepId: input.stepId,
    appPackage: input.appPackage?.trim().slice(0, 128) || undefined,
    appCapabilityTag: input.appCapabilityTag?.trim().slice(0, 64) || undefined,
    outcome,
    verificationStatus: normalizedVerificationStatus,
    errorCode: input.errorCode,
    errorCategory: input.errorCategory,
    recoveryAttempts,
    recoveryStrategies: uniqueStrategies,
    recovered: outcome === 'recovered_success',
    evidenceRef: cleanEvidence.ref,
    selectorRef: cleanSelector.ref,
    userCorrection: cleanCorrection.text,
    userRating: input.userRating,
    durationMs: Math.max(0, Math.round(input.durationMs ?? 0)),
    privacyRedacted: Boolean(
      cleanCorrection.redacted || cleanSelector.redacted || cleanEvidence.redacted || cleanRawCommand.redacted
    ),
    fingerprint,
    timestamp: input.timestamp ?? nowIso(),
  };

  const limits = getStage5StorageLimits();
  snap.records = [record, ...snap.records].slice(0, limits.maxRecords);
  updateSelectorRecordInSnapshot(snap, record);
  saveStage5Snapshot(snap);

  return {
    recorded: true,
    duplicate: false,
    record,
    downgradedFromUnverifiedDispatch,
  };
}

/**
 * Attaches an optional user rating or privacy-redacted correction note to an existing record.
 */
export function recordUserFeedbackCorrection(
  recordId: string,
  update: { rating?: 'positive' | 'negative' | 'neutral'; correction?: string }
): ExecutionFeedbackRecord | null {
  const snap = loadStage5Snapshot();
  const target = snap.records.find((r) => r.id === recordId);
  if (!target) return null;

  if (update.rating) {
    target.userRating = update.rating;
  }
  if (update.correction !== undefined) {
    const clean = sanitizeFeedbackText(update.correction);
    target.userCorrection = clean.text;
    target.privacyRedacted = target.privacyRedacted || clean.redacted;
  }

  saveStage5Snapshot(snap);
  return target;
}

export function listExecutionFeedbackRecords(filter?: {
  canonicalActionId?: string;
  workflowId?: string;
  macroId?: string;
  sourceKind?: ExecutionSourceKind;
  limit?: number;
}): ExecutionFeedbackRecord[] {
  const snap = loadStage5Snapshot();
  let list = snap.records;
  if (filter?.canonicalActionId) {
    list = list.filter((r) => r.canonicalActionId === filter.canonicalActionId);
  }
  if (filter?.workflowId) {
    list = list.filter((r) => r.workflowId === filter.workflowId);
  }
  if (filter?.macroId) {
    list = list.filter((r) => r.macroId === filter.macroId);
  }
  if (filter?.sourceKind) {
    list = list.filter((r) => r.sourceKind === filter.sourceKind);
  }
  if (filter?.limit && filter.limit > 0) {
    list = list.slice(0, filter.limit);
  }
  return list;
}

function computeRecentTrend(chronologicalRecords: ExecutionFeedbackRecord[], minSamples: number): ReliabilityTrend {
  const verifiedOnly = chronologicalRecords.filter(
    (r) =>
      r.outcome === 'verified_success' ||
      r.outcome === 'recovered_success' ||
      r.outcome === 'verified_failure'
  );
  if (verifiedOnly.length < minSamples) {
    return 'insufficient_data';
  }
  const midpoint = Math.floor(verifiedOnly.length / 2);
  const older = verifiedOnly.slice(0, midpoint);
  const newer = verifiedOnly.slice(midpoint);
  const score = (items: ExecutionFeedbackRecord[]) => {
    const ok = items.filter((r) => r.outcome === 'verified_success' || r.outcome === 'recovered_success').length;
    return ok / items.length;
  };
  const delta = score(newer) - score(older);
  if (delta >= 0.15) return 'improving';
  if (delta <= -0.15) return 'degrading';
  return 'stable';
}

export interface ComputeReliabilityOptions {
  minTrendSamples?: number;
  repeatedFailureThreshold?: number;
  appPackage?: string;
}

/**
 * Computes deterministic, explainable per-action reliability metrics.
 * `verifiedSuccessRate` is strictly `null` when zero verified outcomes exist.
 */
export function computeActionReliability(
  options: ComputeReliabilityOptions = {}
): ActionReliabilityStats[] {
  const minTrendSamples = options.minTrendSamples ?? DEFAULT_MIN_TREND_SAMPLES;
  const repeatedFailureThreshold = options.repeatedFailureThreshold ?? DEFAULT_REPEATED_FAILURE_THRESHOLD;
  const snap = loadStage5Snapshot();

  const grouped = new Map<string, ExecutionFeedbackRecord[]>();
  for (const rec of snap.records) {
    if (options.appPackage && rec.appPackage !== options.appPackage) continue;
    const groupKey = `${rec.canonicalActionId}::${rec.appPackage ?? ''}`;
    const list = grouped.get(groupKey) ?? [];
    list.push(rec);
    grouped.set(groupKey, list);
  }

  const stats: ActionReliabilityStats[] = [];
  for (const records of grouped.values()) {
    // Chronological order (oldest -> newest) for deterministic trend split
    const sorted = [...records].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const sample = sorted[sorted.length - 1];

    const verifiedSuccessCount = sorted.filter((r) => r.outcome === 'verified_success').length;
    const recoveredSuccessCount = sorted.filter((r) => r.outcome === 'recovered_success').length;
    const verifiedFailureCount = sorted.filter((r) => r.outcome === 'verified_failure').length;
    const unconfirmedCount = sorted.filter((r) => r.outcome === 'unconfirmed').length;
    const cancelledCount = sorted.filter((r) => r.outcome === 'cancelled').length;

    const verifiedDenominator = verifiedSuccessCount + recoveredSuccessCount + verifiedFailureCount;
    const verifiedSuccessRate =
      verifiedDenominator > 0
        ? roundRatio(verifiedSuccessCount + recoveredSuccessCount, verifiedDenominator)
        : null;

    const nonCancelledCount = sorted.length - cancelledCount;
    const unconfirmedRate = nonCancelledCount > 0 ? roundRatio(unconfirmedCount, nonCancelledCount) : 0;

    const totalDuration = sorted.reduce((acc, r) => acc + r.durationMs, 0);
    const avgDurationMs = sorted.length > 0 ? Math.round(totalDuration / sorted.length) : 0;

    const errorCounts = new Map<NmaiErrorCode, number>();
    for (const r of sorted) {
      if (r.errorCode) {
        errorCounts.set(r.errorCode, (errorCounts.get(r.errorCode) ?? 0) + 1);
      }
    }
    const commonErrorCodes = Array.from(errorCounts.entries())
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    const denominatorNote =
      verifiedDenominator > 0
        ? `${verifiedSuccessCount + recoveredSuccessCount} verified/recovered out of ${verifiedDenominator} verified outcome(s); ${unconfirmedCount} unconfirmed and ${cancelledCount} cancelled excluded from rate.`
        : `No verified outcomes yet (${unconfirmedCount} unconfirmed, ${cancelledCount} cancelled); success rate is unavailable (null).`;

    stats.push({
      canonicalActionId: sample.canonicalActionId,
      appPackage: sample.appPackage,
      totalRecords: sorted.length,
      verifiedSuccessCount,
      recoveredSuccessCount,
      verifiedFailureCount,
      unconfirmedCount,
      cancelledCount,
      verifiedSuccessRate,
      unconfirmedRate,
      avgDurationMs,
      repeatedlyFailing: verifiedFailureCount >= repeatedFailureThreshold,
      recentTrend: computeRecentTrend(sorted, minTrendSamples),
      commonErrorCodes,
      denominatorNote,
      lastTimestamp: sample.timestamp,
    });
  }

  return stats.sort((a, b) => {
    if (a.repeatedlyFailing !== b.repeatedlyFailing) return a.repeatedlyFailing ? -1 : 1;
    return b.lastTimestamp.localeCompare(a.lastTimestamp);
  });
}

/**
 * Returns tracked selector records where UI drift, missing selectors, or
 * structural fingerprint shifts were observed.
 */
export function detectSelectorDrift(options?: {
  onlyDrifted?: boolean;
  appPackage?: string;
}): SelectorReliabilityRecord[] {
  const snap = loadStage5Snapshot();
  let list = [...snap.selectorRecords];
  if (options?.appPackage) {
    list = list.filter((s) => s.appPackage === options.appPackage);
  }
  if (options?.onlyDrifted !== false) {
    list = list.filter((s) => s.driftDetected);
  }
  return list.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

/**
 * Detects recurring recovery strategies that actually resolved (or repeatedly
 * failed to resolve) specific error codes.
 */
export function detectRecurringRecoveryPatterns(minOccurrences = 2): RecoveryPatternInsight[] {
  const snap = loadStage5Snapshot();
  const map = new Map<
    string,
    {
      canonicalActionId: string;
      errorCode: NmaiErrorCode;
      strategy: RecoveryStrategy;
      recoveredCount: number;
      failedCount: number;
      evidenceRecordIds: string[];
    }
  >();

  for (const r of snap.records) {
    if (!r.errorCode || r.recoveryStrategies.length === 0) continue;
    for (const strategy of r.recoveryStrategies) {
      const key = `${r.canonicalActionId}::${r.errorCode}::${strategy}`;
      const entry = map.get(key) ?? {
        canonicalActionId: r.canonicalActionId,
        errorCode: r.errorCode,
        strategy,
        recoveredCount: 0,
        failedCount: 0,
        evidenceRecordIds: [],
      };
      if (r.outcome === 'recovered_success' || r.outcome === 'verified_success') {
        entry.recoveredCount += 1;
      } else if (r.outcome === 'verified_failure') {
        entry.failedCount += 1;
      }
      entry.evidenceRecordIds.push(r.id);
      map.set(key, entry);
    }
  }

  const insights: RecoveryPatternInsight[] = [];
  for (const [key, entry] of map.entries()) {
    const occurrences = entry.evidenceRecordIds.length;
    if (occurrences < minOccurrences) continue;
    const totalResolved = entry.recoveredCount + entry.failedCount;
    const recoverySuccessRate = totalResolved > 0 ? roundRatio(entry.recoveredCount, totalResolved) : 0;
    insights.push({
      id: `recpat-${key}`,
      canonicalActionId: entry.canonicalActionId,
      errorCode: entry.errorCode,
      strategy: entry.strategy,
      occurrences,
      recoveredCount: entry.recoveredCount,
      failedCount: entry.failedCount,
      recoverySuccessRate,
      evidenceRecordIds: entry.evidenceRecordIds.slice(0, 10),
      summary: `Strategy "${entry.strategy}" after ${entry.errorCode} on ${entry.canonicalActionId}: ${entry.recoveredCount} recovered, ${entry.failedCount} failed (${occurrences} occurrence(s)).`,
    });
  }

  return insights.sort((a, b) => b.occurrences - a.occurrences);
}

/**
 * Flags workflow, macro, or agent steps with repeated verified failures or
 * high unconfirmed rates.
 */
export function identifyUnreliableWorkflowSteps(
  minFailures = 2,
  minUnconfirmed = 2
): UnreliableStepAlert[] {
  const snap = loadStage5Snapshot();
  const map = new Map<
    string,
    {
      sourceKind: ExecutionSourceKind;
      containerId: string;
      stepId: string;
      canonicalActionId: string;
      failureCount: number;
      unconfirmedCount: number;
      totalCount: number;
      evidenceRecordIds: string[];
    }
  >();

  for (const r of snap.records) {
    const containerId = r.workflowId ?? r.macroId;
    if (!containerId || !r.stepId) continue;
    const key = `${r.sourceKind}::${containerId}::${r.stepId}`;
    const entry = map.get(key) ?? {
      sourceKind: r.sourceKind,
      containerId,
      stepId: r.stepId,
      canonicalActionId: r.canonicalActionId,
      failureCount: 0,
      unconfirmedCount: 0,
      totalCount: 0,
      evidenceRecordIds: [],
    };
    entry.totalCount += 1;
    if (r.outcome === 'verified_failure') entry.failureCount += 1;
    if (r.outcome === 'unconfirmed') entry.unconfirmedCount += 1;
    entry.evidenceRecordIds.push(r.id);
    map.set(key, entry);
  }

  const alerts: UnreliableStepAlert[] = [];
  for (const entry of map.values()) {
    if (entry.failureCount < minFailures && entry.unconfirmedCount < minUnconfirmed) continue;
    const reasons: string[] = [];
    if (entry.failureCount >= minFailures) {
      reasons.push(`${entry.failureCount} verified failure(s)`);
    }
    if (entry.unconfirmedCount >= minUnconfirmed) {
      reasons.push(`${entry.unconfirmedCount} unconfirmed outcome(s)`);
    }
    alerts.push({
      sourceKind: entry.sourceKind,
      containerId: entry.containerId,
      stepId: entry.stepId,
      canonicalActionId: entry.canonicalActionId,
      failureCount: entry.failureCount,
      unconfirmedCount: entry.unconfirmedCount,
      totalCount: entry.totalCount,
      reason: `${entry.sourceKind} "${entry.containerId}" step "${entry.stepId}" recorded ${reasons.join(' and ')} across ${entry.totalCount} run(s).`,
      evidenceRecordIds: entry.evidenceRecordIds.slice(0, 10),
    });
  }

  return alerts.sort((a, b) => b.failureCount - a.failureCount || b.unconfirmedCount - a.unconfirmedCount);
}

/**
 * Generates deterministic, evidence-backed recommendations and persists them
 * while preserving any prior user `approved`/`dismissed` decisions.
 * Every recommendation requires explicit user approval before reuse or promotion.
 */
export function generateAdaptiveRecommendations(options?: {
  persist?: boolean;
}): WorkflowRecommendation[] {
  const snap = loadStage5Snapshot();
  const actionStats = computeActionReliability();
  const driftedSelectors = detectSelectorDrift({ onlyDrifted: true });
  const recoveryPatterns = detectRecurringRecoveryPatterns(2);
  const unreliableSteps = identifyUnreliableWorkflowSteps(2, 2);

  const generated: WorkflowRecommendation[] = [];
  const createdAt = nowIso();

  // 1. Selector re-identification recommendations
  for (const sel of driftedSelectors) {
    const matchingRecords = snap.records
      .filter((r) => r.selectorRef?.selectorKey === sel.selectorKey && r.canonicalActionId === sel.canonicalActionId)
      .slice(0, 10);
    const id = `rec-sel-${sel.canonicalActionId}-${sel.selectorKey}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    generated.push({
      id,
      kind: 'selector_reidentification',
      title:
        sel.recommendation === 'prefer_view_id'
          ? `Replace brittle ${sel.strategy} selector for ${sel.canonicalActionId}`
          : `Re-identify drifted selector for ${sel.canonicalActionId}`,
      summary: `${sel.driftReason ?? 'Selector drift detected.'} Avoid blind retries; inspect live UI hierarchy and re-identify a stable view ID.`,
      canonicalActionId: sel.canonicalActionId,
      appPackage: sel.appPackage,
      suggestedAlternativeActionId:
        sel.strategy !== 'view_id' && sel.canonicalActionId.startsWith('accessibility.element.')
          ? 'accessibility.element.click_id'
          : undefined,
      evidenceRecordIds: matchingRecords.map((r) => r.id),
      sampleSize: sel.successCount + sel.failureCount,
      calculationBasis: `successCount=${sel.successCount}, failureCount=${sel.failureCount}, uiChanged=${sel.uiChangedCount}, selectorNotFound=${sel.selectorNotFoundCount}, fingerprintShifts=${sel.fingerprintChangedCount}`,
      approvalRequired: true,
      status: 'pending',
      createdAt,
    });
  }

  // 2. Alternative verified procedures when a click_text / click_at fails repeatedly
  for (const stat of actionStats) {
    if (!stat.repeatedlyFailing && stat.recentTrend !== 'degrading') continue;
    if (
      stat.canonicalActionId === 'accessibility.element.click_text' ||
      stat.canonicalActionId === 'accessibility.element.click_at'
    ) {
      const alt = actionStats.find(
        (s) =>
          s.canonicalActionId === 'accessibility.element.click_id' &&
          s.appPackage === stat.appPackage &&
          s.verifiedSuccessRate !== null &&
          (stat.verifiedSuccessRate === null || s.verifiedSuccessRate > stat.verifiedSuccessRate)
      );
      if (alt) {
        const evidenceIds = snap.records
          .filter((r) => r.canonicalActionId === stat.canonicalActionId || r.canonicalActionId === alt.canonicalActionId)
          .slice(0, 10)
          .map((r) => r.id);
        const id = `rec-alt-${stat.canonicalActionId}-${stat.appPackage ?? 'any'}`.replace(/[^a-zA-Z0-9_-]/g, '_');
        generated.push({
          id,
          kind: 'alternative_procedure',
          title: `Prefer verified view-ID click over ${stat.canonicalActionId}`,
          summary: `${stat.canonicalActionId} verified rate=${stat.verifiedSuccessRate ?? 'N/A'} vs ${alt.canonicalActionId} verified rate=${alt.verifiedSuccessRate}.`,
          canonicalActionId: stat.canonicalActionId,
          appPackage: stat.appPackage,
          suggestedAlternativeActionId: alt.canonicalActionId,
          evidenceRecordIds: evidenceIds,
          sampleSize: stat.totalRecords + alt.totalRecords,
          calculationBasis: `${stat.denominatorNote} Alternative: ${alt.denominatorNote}`,
          approvalRequired: true,
          status: 'pending',
          createdAt,
        });
      }
    }
  }

  // 3. Recurring recovery pattern notes
  for (const pat of recoveryPatterns) {
    const id = `rec-pat-${pat.canonicalActionId}-${pat.errorCode}-${pat.strategy}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    generated.push({
      id,
      kind: 'recovery_strategy_note',
      title: `Recurring recovery pattern on ${pat.canonicalActionId}`,
      summary: pat.summary,
      canonicalActionId: pat.canonicalActionId,
      evidenceRecordIds: pat.evidenceRecordIds,
      sampleSize: pat.occurrences,
      calculationBasis: `recovered=${pat.recoveredCount}, failed=${pat.failedCount}, rate=${pat.recoverySuccessRate}`,
      approvalRequired: true,
      status: 'pending',
      createdAt,
    });
  }

  // 4. Unreliable workflow/macro/agent steps
  for (const alert of unreliableSteps) {
    const id = `rec-step-${alert.containerId}-${alert.stepId}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    generated.push({
      id,
      kind: 'unreliable_step_alert',
      title: `Unreliable step "${alert.stepId}" in ${alert.containerId}`,
      summary: alert.reason,
      canonicalActionId: alert.canonicalActionId,
      evidenceRecordIds: alert.evidenceRecordIds,
      sampleSize: alert.totalCount,
      calculationBasis: `failures=${alert.failureCount}, unconfirmed=${alert.unconfirmedCount}, total=${alert.totalCount}`,
      approvalRequired: true,
      status: 'pending',
      createdAt,
    });
  }

  // Preserve previous user decisions
  const priorById = new Map(snap.recommendations.map((r) => [r.id, r]));
  const merged = generated.map((rec) => {
    const prior = priorById.get(rec.id);
    if (prior && prior.status !== 'pending') {
      return { ...rec, status: prior.status, createdAt: prior.createdAt };
    }
    return rec;
  });

  if (options?.persist !== false) {
    const limits = getStage5StorageLimits();
    snap.recommendations = merged.slice(0, limits.maxRecommendations);
    saveStage5Snapshot(snap);
  }

  return merged;
}

export function updateRecommendationStatus(
  recommendationId: string,
  status: 'approved' | 'dismissed'
): WorkflowRecommendation | null {
  const snap = loadStage5Snapshot();
  const target = snap.recommendations.find((r) => r.id === recommendationId);
  if (!target) return null;
  target.status = status;
  saveStage5Snapshot(snap);
  return target;
}

export function getExecutionFeedbackSummary(): {
  totalRecords: number;
  verifiedSuccess: number;
  recoveredSuccess: number;
  verifiedFailure: number;
  unconfirmed: number;
  cancelled: number;
  driftedSelectors: number;
  pendingRecommendations: number;
  pendingCandidateApprovals: number;
  isModelWeightTraining: false;
} {
  const snap = loadStage5Snapshot();
  return {
    totalRecords: snap.records.length,
    verifiedSuccess: snap.records.filter((r) => r.outcome === 'verified_success').length,
    recoveredSuccess: snap.records.filter((r) => r.outcome === 'recovered_success').length,
    verifiedFailure: snap.records.filter((r) => r.outcome === 'verified_failure').length,
    unconfirmed: snap.records.filter((r) => r.outcome === 'unconfirmed').length,
    cancelled: snap.records.filter((r) => r.outcome === 'cancelled').length,
    driftedSelectors: snap.selectorRecords.filter((s) => s.driftDetected).length,
    pendingRecommendations: snap.recommendations.filter((r) => r.status === 'pending').length,
    pendingCandidateApprovals: snap.candidates.filter((c) => c.status === 'pending_approval').length,
    isModelWeightTraining: false,
  };
}
