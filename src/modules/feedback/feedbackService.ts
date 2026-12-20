/**
 * NEXUS Phase 5.5 — Unified Feedback Collection & Learning Service
 *
 * Manages:
 *   - Validated feedback collection (positive, negative, correction, preferred_answer, task_success, task_failure)
 *   - Secret/credential redaction (reusing `filterSensitiveMemoryContent`)
 *   - Deterministic duplicate prevention (reusing `fnv1aHex`)
 *   - Local-only privacy defaults & explicit cloud-share authorization gate
 *   - Evidence-backed preference recommendations & user approval workflow
 *   - Inspection, deletion, disabling learning, and corruption recovery
 *
 * Zero network requests. Zero neural-network training. Zero logging of private text.
 */

import type { HybridProviderId } from '../ai/router/hybridRouter.ts';
import { filterSensitiveMemoryContent, fnv1aHex } from '../memory/memoryPrivacy.ts';
import {
  calculateFeedbackStorageUsage,
  createDefaultFeedbackDriver,
  createEmptyFeedbackSnapshot,
  parseAndRecoverFeedbackSnapshot,
  type FeedbackStorageDriver,
} from './feedbackStore.ts';
import {
  analyzeFeedbackRecords,
  buildApprovedPreferencesContext,
  MIN_EVIDENCE_FOR_PREFERENCE,
} from './learningEngine.ts';
import {
  DEFAULT_FEEDBACK_STORAGE_LIMITS,
  FEEDBACK_SCHEMA_VERSION,
  type ApprovedUserPreference,
  type FeedbackCategory,
  type FeedbackErrorCode,
  type FeedbackInput,
  type FeedbackPrivacyScope,
  type FeedbackQualityTag,
  type FeedbackRecord,
  type FeedbackRecordFilter,
  type FeedbackStatusSnapshot,
  type FeedbackStorageLimits,
  type FeedbackStoreSnapshot,
  type FeedbackTaskType,
  type FeedbackValue,
  type LearningAnalysisResult,
  type PreferenceRecommendation,
} from './feedbackTypes.ts';

const ALLOWED_VALUES_BY_CATEGORY: Record<FeedbackCategory, readonly FeedbackValue[]> = {
  positive: ['thumbs_up', 1],
  negative: ['thumbs_down', -1],
  correction: ['corrected'],
  preferred_answer: ['preferred'],
  task_success: ['success', 1],
  task_failure: ['failure', -1],
};

const VALID_TASK_TYPES = new Set<FeedbackTaskType>([
  'chat',
  'coding',
  'summary',
  'planning',
  'automation',
  'rag',
  'other',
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

export interface FeedbackMutationFailure {
  ok: false;
  errorCode: FeedbackErrorCode;
  message: string;
  existingFeedbackId?: string;
}

export type FeedbackRecordResult =
  | { ok: true; record: FeedbackRecord }
  | FeedbackMutationFailure;

export interface FeedbackCloudSharePolicyResult {
  allowedFeedbackIds: string[];
  blockedFeedbackIds: string[];
  requiresConsent: boolean;
  reason: string;
}

/**
 * Privacy gate ensuring feedback records remain strictly local unless explicitly
 * authorized for Cloud Gemini.
 */
export function evaluateFeedbackCloudSharePolicy(params: {
  routingProvider: HybridProviderId | null;
  records: readonly FeedbackRecord[];
  userApprovedFeedbackUpload?: boolean;
  userApprovedFeedbackIds?: string[];
}): FeedbackCloudSharePolicyResult {
  const allIds = params.records.map((r) => r.id);
  if (allIds.length === 0) {
    return {
      allowedFeedbackIds: [],
      blockedFeedbackIds: [],
      requiresConsent: false,
      reason: 'No feedback records attached.',
    };
  }

  if (params.routingProvider === 'local-gemma') {
    return {
      allowedFeedbackIds: allIds,
      blockedFeedbackIds: [],
      requiresConsent: false,
      reason: 'Local Gemma keeps all feedback data strictly on-device.',
    };
  }

  if (params.routingProvider !== 'gemini') {
    return {
      allowedFeedbackIds: [],
      blockedFeedbackIds: allIds,
      requiresConsent: true,
      reason: 'Cloud provider is not authorized; feedback records remain local.',
    };
  }

  const approvedSet = new Set(params.userApprovedFeedbackIds ?? []);
  const allowedFeedbackIds: string[] = [];
  const blockedFeedbackIds: string[] = [];

  for (const r of params.records) {
    const explicitlyApproved =
      Boolean(params.userApprovedFeedbackUpload) || approvedSet.has(r.id);
    const permittedOnRecord = r.privacyScope === 'cloud-authorized' && r.allowCloudUpload;
    if (explicitlyApproved || permittedOnRecord) {
      allowedFeedbackIds.push(r.id);
    } else {
      blockedFeedbackIds.push(r.id);
    }
  }

  if (blockedFeedbackIds.length > 0) {
    return {
      allowedFeedbackIds,
      blockedFeedbackIds,
      requiresConsent: true,
      reason: `Blocked ${blockedFeedbackIds.length} local-only feedback record(s) from Cloud Gemini without explicit authorization.`,
    };
  }

  return {
    allowedFeedbackIds,
    blockedFeedbackIds: [],
    requiresConsent: false,
    reason: 'All feedback records are explicitly authorized for Cloud Gemini.',
  };
}

function sanitizeOptionalText(
  raw: string | undefined,
  fieldName: string,
  maxLen: number
):
  | { ok: true; value?: string; redacted: boolean }
  | { ok: false; errorCode: FeedbackErrorCode; message: string } {
  if (raw === undefined) return { ok: true, value: undefined, redacted: false };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined, redacted: false };
  if (trimmed.length > maxLen) {
    return {
      ok: false,
      errorCode: 'TEXT_TOO_LONG',
      message: `${fieldName} exceeds max length of ${maxLen} characters.`,
    };
  }
  const filtered = filterSensitiveMemoryContent(trimmed);
  if (filtered.blocked) {
    return {
      ok: false,
      errorCode: 'SENSITIVE_CONTENT_BLOCKED',
      message: `${fieldName} was blocked because it contains sensitive credentials or secrets.`,
    };
  }
  return { ok: true, value: filtered.text, redacted: filtered.redacted };
}

function sanitizeRefId(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, 128);
}

export interface FeedbackServiceOptions {
  driver?: FeedbackStorageDriver;
  limits?: FeedbackStorageLimits;
  minEvidenceThreshold?: number;
}

export class FeedbackLearningService {
  private readonly driver: FeedbackStorageDriver;
  private readonly limits: FeedbackStorageLimits;
  private readonly minEvidenceThreshold: number;
  private snapshot: FeedbackStoreSnapshot = createEmptyFeedbackSnapshot();
  private initialized = false;
  private recoveredFromCorruption = false;

  constructor(options: FeedbackServiceOptions = {}) {
    this.driver = options.driver ?? createDefaultFeedbackDriver();
    this.limits = options.limits ?? DEFAULT_FEEDBACK_STORAGE_LIMITS;
    this.minEvidenceThreshold = Math.max(
      2,
      Math.floor(options.minEvidenceThreshold ?? MIN_EVIDENCE_FOR_PREFERENCE)
    );
  }

  async init(): Promise<FeedbackStatusSnapshot> {
    if (this.initialized) return this.getStatus();
    const raw = await this.driver.load().catch(() => null);
    const recovered = parseAndRecoverFeedbackSnapshot(raw);
    this.snapshot = recovered.snapshot;
    this.recoveredFromCorruption = recovered.recoveredFromCorruption;
    this.initialized = true;
    if (recovered.recoveredFromCorruption || recovered.droppedEntries > 0) {
      await this.persist();
    }
    return this.getStatus();
  }

  private async ensureInit(): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }
  }

  private async persist(): Promise<void> {
    this.snapshot.updatedAt = new Date().toISOString();
    await this.driver.save(JSON.stringify(this.snapshot));
  }

  async setEnabled(enabled: boolean): Promise<FeedbackStatusSnapshot> {
    await this.ensureInit();
    this.snapshot.enabled = Boolean(enabled);
    await this.persist();
    return this.getStatus();
  }

  async getStatus(): Promise<FeedbackStatusSnapshot> {
    await this.ensureInit();
    return {
      enabled: this.snapshot.enabled,
      schemaVersion: FEEDBACK_SCHEMA_VERSION,
      knowledgeLayer: 'feedback_learning',
      isModelTraining: false,
      backend: this.driver.backend,
      storage: calculateFeedbackStorageUsage(this.snapshot),
      pendingRecommendations: this.snapshot.recommendations.filter((r) => r.status === 'pending').length,
      approvedRecommendations: this.snapshot.recommendations.filter((r) => r.status === 'approved').length,
      activePreferences: this.snapshot.approvedPreferences.filter((p) => p.active).length,
      recoveredFromCorruption: this.recoveredFromCorruption,
    };
  }

  async recordFeedback(input: FeedbackInput): Promise<FeedbackRecordResult> {
    await this.ensureInit();
    if (!this.snapshot.enabled) {
      return {
        ok: false,
        errorCode: 'LEARNING_DISABLED',
        message: 'Feedback learning is currently disabled by user setting.',
      };
    }

    if (this.snapshot.records.length >= this.limits.maxRecords) {
      return {
        ok: false,
        errorCode: 'MAX_RECORDS_REACHED',
        message: `Feedback storage limit reached (${this.limits.maxRecords}). Delete older records first.`,
      };
    }

    if (!input || !(input.category in ALLOWED_VALUES_BY_CATEGORY)) {
      return {
        ok: false,
        errorCode: 'INVALID_CATEGORY',
        message: 'Invalid or missing feedback category.',
      };
    }

    const allowedValues = ALLOWED_VALUES_BY_CATEGORY[input.category];
    if (input.value === undefined || !allowedValues.includes(input.value)) {
      return {
        ok: false,
        errorCode: 'VALUE_CATEGORY_MISMATCH',
        message: `Feedback value "${String(input.value)}" does not match category "${input.category}".`,
      };
    }

    const explanationRes = sanitizeOptionalText(
      input.explanation,
      'explanation',
      this.limits.maxTextLength
    );
    if (!explanationRes.ok) return explanationRes;

    const correctionRes = sanitizeOptionalText(
      input.correction,
      'correction',
      this.limits.maxTextLength
    );
    if (!correctionRes.ok) return correctionRes;

    const preferredRes = sanitizeOptionalText(
      input.preferredAnswer,
      'preferredAnswer',
      this.limits.maxTextLength
    );
    if (!preferredRes.ok) return preferredRes;

    if (input.category === 'correction' && !correctionRes.value) {
      return {
        ok: false,
        errorCode: 'MISSING_CORRECTION',
        message: 'A correction explanation/text is required for correction feedback.',
      };
    }
    if (input.category === 'preferred_answer' && !preferredRes.value) {
      return {
        ok: false,
        errorCode: 'MISSING_PREFERRED_ANSWER',
        message: 'A preferred answer is required for preferred_answer feedback.',
      };
    }

    const redactedFields: string[] = [];
    if (explanationRes.redacted) redactedFields.push('explanation');
    if (correctionRes.redacted) redactedFields.push('correction');
    if (preferredRes.redacted) redactedFields.push('preferredAnswer');

    const conversationId = sanitizeRefId(input.conversationId);
    const responseId = sanitizeRefId(input.responseId);
    const taskType: FeedbackTaskType =
      input.taskType && VALID_TASK_TYPES.has(input.taskType) ? input.taskType : 'chat';
    const qualityTags = Array.from(
      new Set((input.qualityTags ?? []).filter((t) => VALID_QUALITY_TAGS.has(t)))
    );

    const fingerprintSource = [
      conversationId ?? '',
      responseId ?? '',
      input.category,
      String(input.value),
      (correctionRes.value ?? '').toLowerCase(),
      (preferredRes.value ?? '').toLowerCase(),
      (explanationRes.value ?? '').toLowerCase(),
    ].join('|');
    const fingerprint = fnv1aHex(fingerprintSource);

    const duplicate = this.snapshot.records.find((r) => r.fingerprint === fingerprint);
    if (duplicate) {
      return {
        ok: false,
        errorCode: 'DUPLICATE_FEEDBACK',
        message: 'Duplicate feedback record already exists.',
        existingFeedbackId: duplicate.id,
      };
    }

    // Strict privacy default: strictly local-only unless explicitly cloud-authorized
    const privacyScope: FeedbackPrivacyScope = input.privacyScope ?? 'local-only';
    const allowCloudUpload =
      privacyScope === 'cloud-authorized' ? Boolean(input.allowCloudUpload) : false;

    const nowIso = new Date().toISOString();
    const record: FeedbackRecord = {
      id: `fb-${Date.now().toString(36)}-${fingerprint}`,
      schemaVersion: FEEDBACK_SCHEMA_VERSION,
      knowledgeLayer: 'feedback_learning',
      isModelTraining: false,
      createdAt: nowIso,
      updatedAt: nowIso,
      conversationId,
      responseId,
      taskType,
      category: input.category,
      value: input.value,
      qualityTags,
      explanation: explanationRes.value,
      correction: correctionRes.value,
      preferredAnswer: preferredRes.value,
      providerId: input.providerId,
      modelId: sanitizeRefId(input.modelId),
      fingerprint,
      privacyScope,
      allowCloudUpload,
      redactedFields,
    };

    this.snapshot.records.push(record);
    await this.persist();
    return { ok: true, record: { ...record, qualityTags: [...record.qualityTags], redactedFields: [...record.redactedFields] } };
  }

  async listFeedback(filter?: FeedbackRecordFilter): Promise<FeedbackRecord[]> {
    await this.ensureInit();
    return this.snapshot.records
      .filter((r) => {
        if (!filter) return true;
        if (filter.categories && filter.categories.length > 0 && !filter.categories.includes(r.category)) {
          return false;
        }
        if (filter.providerId && r.providerId !== filter.providerId) return false;
        if (filter.taskType && r.taskType !== filter.taskType) return false;
        if (filter.conversationId && r.conversationId !== filter.conversationId) return false;
        if (filter.responseId && r.responseId !== filter.responseId) return false;
        if (filter.privacyScope && r.privacyScope !== filter.privacyScope) return false;
        return true;
      })
      .map((r) => ({ ...r, qualityTags: [...r.qualityTags], redactedFields: [...r.redactedFields] }));
  }

  async getFeedback(feedbackId: string): Promise<FeedbackRecord | null> {
    await this.ensureInit();
    const found = this.snapshot.records.find((r) => r.id === feedbackId);
    return found
      ? { ...found, qualityTags: [...found.qualityTags], redactedFields: [...found.redactedFields] }
      : null;
  }

  async setFeedbackPrivacy(
    feedbackId: string,
    privacyScope: FeedbackPrivacyScope,
    allowCloudUpload: boolean
  ): Promise<FeedbackRecord | null> {
    await this.ensureInit();
    const idx = this.snapshot.records.findIndex((r) => r.id === feedbackId);
    if (idx === -1) return null;
    const nextAllow = privacyScope === 'cloud-authorized' ? Boolean(allowCloudUpload) : false;
    this.snapshot.records[idx] = {
      ...this.snapshot.records[idx],
      privacyScope,
      allowCloudUpload: nextAllow,
      updatedAt: new Date().toISOString(),
    };
    await this.persist();
    const updated = this.snapshot.records[idx];
    return { ...updated, qualityTags: [...updated.qualityTags], redactedFields: [...updated.redactedFields] };
  }

  async deleteFeedback(feedbackId: string): Promise<{ removed: boolean }> {
    await this.ensureInit();
    const before = this.snapshot.records.length;
    this.snapshot.records = this.snapshot.records.filter((r) => r.id !== feedbackId);
    const removed = this.snapshot.records.length !== before;
    if (removed) {
      // Remove references to the deleted feedback and refresh recommendations honestly
      const refreshed = analyzeFeedbackRecords({
        records: this.snapshot.records,
        existingRecommendations: this.snapshot.recommendations.map((rec) => ({
          ...rec,
          supportingFeedbackIds: rec.supportingFeedbackIds.filter((id) => id !== feedbackId),
        })),
        learningEnabled: this.snapshot.enabled,
        minEvidenceThreshold: this.minEvidenceThreshold,
      });
      this.snapshot.recommendations = refreshed.recommendations.slice(
        0,
        this.limits.maxRecommendations
      );
      await this.persist();
    }
    return { removed };
  }

  async analyzeAndRecommend(): Promise<LearningAnalysisResult> {
    await this.ensureInit();
    const result = analyzeFeedbackRecords({
      records: this.snapshot.records,
      existingRecommendations: this.snapshot.recommendations,
      learningEnabled: this.snapshot.enabled,
      minEvidenceThreshold: this.minEvidenceThreshold,
    });
    if (this.snapshot.enabled) {
      this.snapshot.recommendations = result.recommendations.slice(
        0,
        this.limits.maxRecommendations
      );
      await this.persist();
    }
    return result;
  }

  async listRecommendations(status?: PreferenceRecommendation['status']): Promise<PreferenceRecommendation[]> {
    await this.ensureInit();
    return this.snapshot.recommendations
      .filter((r) => !status || r.status === status)
      .map((r) => ({ ...r, supportingFeedbackIds: [...r.supportingFeedbackIds], providerBreakdown: { ...r.providerBreakdown } }));
  }

  async approveRecommendation(
    recommendationId: string
  ): Promise<
    | { ok: true; recommendation: PreferenceRecommendation; preference: ApprovedUserPreference }
    | FeedbackMutationFailure
  > {
    await this.ensureInit();
    if (!this.snapshot.enabled) {
      return {
        ok: false,
        errorCode: 'LEARNING_DISABLED',
        message: 'Cannot approve recommendations while feedback learning is disabled.',
      };
    }

    const idx = this.snapshot.recommendations.findIndex((r) => r.id === recommendationId);
    if (idx === -1) {
      return {
        ok: false,
        errorCode: 'NOT_FOUND',
        message: `Recommendation "${recommendationId}" not found.`,
      };
    }

    const nowIso = new Date().toISOString();
    const rec: PreferenceRecommendation = {
      ...this.snapshot.recommendations[idx],
      status: 'approved',
      decidedAt: nowIso,
      updatedAt: nowIso,
    };
    this.snapshot.recommendations[idx] = rec;

    // Supersede any older active preference for the exact same key
    const existingIdx = this.snapshot.approvedPreferences.findIndex(
      (p) => p.key === rec.key && p.active
    );
    let preference: ApprovedUserPreference;
    if (existingIdx !== -1) {
      preference = {
        ...this.snapshot.approvedPreferences[existingIdx],
        title: rec.title,
        value: rec.proposedValue,
        sourceRecommendationId: rec.id,
        supportingFeedbackIds: [...rec.supportingFeedbackIds],
        evidenceCount: rec.evidenceCount,
        updatedAt: nowIso,
        active: true,
      };
      this.snapshot.approvedPreferences[existingIdx] = preference;
    } else {
      if (this.snapshot.approvedPreferences.length >= this.limits.maxApprovedPreferences) {
        return {
          ok: false,
          errorCode: 'MAX_RECORDS_REACHED',
          message: `Approved preference limit reached (${this.limits.maxApprovedPreferences}).`,
        };
      }
      preference = {
        id: `pref-${fnv1aHex(rec.key)}`,
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        knowledgeLayer: 'feedback_learning',
        isModelTraining: false,
        key: rec.key,
        title: rec.title,
        value: rec.proposedValue,
        sourceRecommendationId: rec.id,
        supportingFeedbackIds: [...rec.supportingFeedbackIds],
        evidenceCount: rec.evidenceCount,
        approvedAt: nowIso,
        updatedAt: nowIso,
        active: true,
      };
      this.snapshot.approvedPreferences.push(preference);
    }

    await this.persist();
    return {
      ok: true,
      recommendation: { ...rec, supportingFeedbackIds: [...rec.supportingFeedbackIds] },
      preference: { ...preference, supportingFeedbackIds: [...preference.supportingFeedbackIds] },
    };
  }

  async rejectRecommendation(
    recommendationId: string
  ): Promise<{ ok: true; recommendation: PreferenceRecommendation } | FeedbackMutationFailure> {
    await this.ensureInit();
    const idx = this.snapshot.recommendations.findIndex((r) => r.id === recommendationId);
    if (idx === -1) {
      return {
        ok: false,
        errorCode: 'NOT_FOUND',
        message: `Recommendation "${recommendationId}" not found.`,
      };
    }
    const nowIso = new Date().toISOString();
    const rec: PreferenceRecommendation = {
      ...this.snapshot.recommendations[idx],
      status: 'rejected',
      decidedAt: nowIso,
      updatedAt: nowIso,
    };
    this.snapshot.recommendations[idx] = rec;
    await this.persist();
    return { ok: true, recommendation: { ...rec, supportingFeedbackIds: [...rec.supportingFeedbackIds] } };
  }

  async listApprovedPreferences(activeOnly = true): Promise<ApprovedUserPreference[]> {
    await this.ensureInit();
    return this.snapshot.approvedPreferences
      .filter((p) => !activeOnly || p.active)
      .map((p) => ({ ...p, supportingFeedbackIds: [...p.supportingFeedbackIds] }));
  }

  async revokePreference(preferenceId: string): Promise<{ removed: boolean }> {
    await this.ensureInit();
    const idx = this.snapshot.approvedPreferences.findIndex((p) => p.id === preferenceId);
    if (idx === -1) return { removed: false };
    this.snapshot.approvedPreferences[idx] = {
      ...this.snapshot.approvedPreferences[idx],
      active: false,
      updatedAt: new Date().toISOString(),
    };
    await this.persist();
    return { removed: true };
  }

  async getApprovedPreferencesContext(): Promise<string> {
    await this.ensureInit();
    if (!this.snapshot.enabled) return '';
    return buildApprovedPreferencesContext(this.snapshot.approvedPreferences);
  }

  async clearAll(): Promise<void> {
    this.snapshot = createEmptyFeedbackSnapshot();
    this.recoveredFromCorruption = false;
    this.initialized = true;
    await this.driver.clear();
  }
}
