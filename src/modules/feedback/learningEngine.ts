/**
 * NEXUS Phase 5.5 — Deterministic Feedback-Based Learning Engine
 *
 * Strictly structured preference adaptation — NOT neural-network training:
 *   - NEVER modifies model weights or fine-tunes Gemma / Gemini.
 *   - NEVER treats a single isolated negative rating as a permanent preference.
 *   - Requires repeated evidence (default >= 2 matching records) before
 *     proposing a structured preference recommendation.
 *   - Every recommendation stays `pending` until explicitly approved by the user.
 *   - Preserves user `approved` / `rejected` decisions across re-analysis.
 *   - Provides explicit evidence IDs, counts, contradicting signals, and reasons.
 */

import { tokenizeSemantic } from '../memory/memoryRetrieval.ts';
import { fnv1aHex } from '../memory/memoryPrivacy.ts';
import {
  FEEDBACK_SCHEMA_VERSION,
  type ApprovedUserPreference,
  type FeedbackQualityTag,
  type FeedbackRecord,
  type FeedbackTaskType,
  type LearningAnalysisResult,
  type PreferenceRecommendation,
  type QualityIssueSummary,
  type TaskOutcomeSummary,
} from './feedbackTypes.ts';

export const MIN_EVIDENCE_FOR_PREFERENCE = 2;

const QUALITY_PROBLEM_TAGS = new Set<FeedbackQualityTag>([
  'too_verbose',
  'too_brief',
  'inaccurate',
  'off_topic',
  'tone_mismatch',
  'incomplete_steps',
  'formatting_issue',
  'tool_failure',
]);

interface PreferenceRule {
  tag: FeedbackQualityTag;
  contradictingTag?: FeedbackQualityTag;
  key: string;
  kind: PreferenceRecommendation['kind'];
  title: string;
  proposedValue: string;
  summary: string;
}

const PREFERENCE_RULES: PreferenceRule[] = [
  {
    tag: 'too_verbose',
    contradictingTag: 'too_brief',
    key: 'response_verbosity',
    kind: 'preference',
    title: 'Prefer shorter, concise responses',
    proposedValue: 'short',
    summary: 'Repeated feedback indicates responses are often too long. Switch preferred verbosity to concise.',
  },
  {
    tag: 'too_brief',
    contradictingTag: 'too_verbose',
    key: 'response_verbosity',
    kind: 'preference',
    title: 'Prefer more detailed responses',
    proposedValue: 'detailed',
    summary: 'Repeated feedback indicates responses omit helpful detail. Switch preferred verbosity to detailed.',
  },
  {
    tag: 'tone_mismatch',
    key: 'response_tone',
    kind: 'preference',
    title: 'Use a clearer, neutral tone',
    proposedValue: 'neutral_clear',
    summary: 'Multiple responses were flagged for tone mismatch. Prefer direct, neutral phrasing.',
  },
  {
    tag: 'incomplete_steps',
    key: 'response_structure',
    kind: 'preference',
    title: 'Provide complete step-by-step instructions',
    proposedValue: 'step_by_step',
    summary: 'Multiple responses missed steps. Prefer explicit numbered step-by-step answers for multi-step tasks.',
  },
  {
    tag: 'formatting_issue',
    key: 'response_format',
    kind: 'preference',
    title: 'Use structured headings and bullet points',
    proposedValue: 'structured_markdown',
    summary: 'Repeated formatting feedback suggests organizing replies cleanly with headings and concise lists.',
  },
  {
    tag: 'inaccurate',
    contradictingTag: 'accurate',
    key: 'verification_rigor',
    kind: 'quality_alert',
    title: 'Double-check factual accuracy before answering',
    proposedValue: 'verify_claims',
    summary: 'Recurring inaccuracy reports detected. Flag responses to state uncertainty and verify claims explicitly.',
  },
  {
    tag: 'off_topic',
    key: 'focus_strictness',
    kind: 'quality_alert',
    title: 'Stay strictly focused on the user prompt',
    proposedValue: 'strict_focus',
    summary: 'Recurring off-topic ratings detected. Tighten responses to address the direct question first.',
  },
  {
    tag: 'tool_failure',
    key: 'tool_execution_caution',
    kind: 'quality_alert',
    title: 'Confirm prerequisites before automated actions',
    proposedValue: 'confirm_prerequisites',
    summary: 'Repeated tool failures reported. Check permissions and prerequisites before executing device actions.',
  },
];

function computeConfidence(support: number, contradict: number): number {
  const total = support + contradict;
  if (total <= 0) return 0;
  const ratio = support / total;
  const sampleWeight = Math.min(1, support / 5); // saturates gently around 5 confirmations
  const raw = ratio * (0.55 + 0.4 * sampleWeight);
  return Number(Math.max(0, Math.min(0.95, raw)).toFixed(2));
}

function buildProviderBreakdown(records: readonly FeedbackRecord[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of records) {
    const key = r.providerId ?? 'unknown';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function formatProviderBreakdown(counts: Record<string, number>): string {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return 'unspecified provider';
  return entries.map(([k, v]) => `${k}: ${v}`).join(', ');
}

function computeTaskOutcomes(records: readonly FeedbackRecord[]): TaskOutcomeSummary[] {
  const byType = new Map<
    FeedbackTaskType,
    {
      success: number;
      failure: number;
      byProvider: Record<string, { success: number; failure: number }>;
    }
  >();

  for (const r of records) {
    if (r.category !== 'task_success' && r.category !== 'task_failure') continue;
    const bucket = byType.get(r.taskType) ?? { success: 0, failure: 0, byProvider: {} };
    const providerKey = r.providerId ?? 'unknown';
    if (!bucket.byProvider[providerKey]) {
      bucket.byProvider[providerKey] = { success: 0, failure: 0 };
    }
    if (r.category === 'task_success') {
      bucket.success += 1;
      bucket.byProvider[providerKey].success += 1;
    } else {
      bucket.failure += 1;
      bucket.byProvider[providerKey].failure += 1;
    }
    byType.set(r.taskType, bucket);
  }

  const summaries: TaskOutcomeSummary[] = [];
  for (const [taskType, data] of byType.entries()) {
    const total = data.success + data.failure;
    summaries.push({
      taskType,
      total,
      successCount: data.success,
      failureCount: data.failure,
      successRate: total > 0 ? Number((data.success / total).toFixed(2)) : 0,
      byProvider: data.byProvider,
    });
  }
  summaries.sort((a, b) => b.total - a.total);
  return summaries;
}

function computeQualityIssues(
  records: readonly FeedbackRecord[],
  minEvidence: number
): QualityIssueSummary[] {
  const map = new Map<FeedbackQualityTag, FeedbackRecord[]>();
  for (const r of records) {
    for (const tag of r.qualityTags) {
      if (!QUALITY_PROBLEM_TAGS.has(tag)) continue;
      const list = map.get(tag) ?? [];
      list.push(r);
      map.set(tag, list);
    }
  }

  const issues: QualityIssueSummary[] = [];
  for (const [tag, list] of map.entries()) {
    issues.push({
      tag,
      count: list.length,
      affectedProviders: buildProviderBreakdown(list),
      feedbackIds: list.map((r) => r.id),
      isRecurring: list.length >= minEvidence,
    });
  }
  issues.sort((a, b) => b.count - a.count);
  return issues;
}

function extractRepeatedCorrectionRecommendations(
  records: readonly FeedbackRecord[],
  minEvidence: number,
  nowIso: string
): PreferenceRecommendation[] {
  const candidates = records.filter(
    (r) =>
      (r.category === 'correction' && Boolean(r.correction)) ||
      (r.category === 'preferred_answer' && Boolean(r.preferredAnswer))
  );
  if (candidates.length < minEvidence) return [];

  const textOf = (r: FeedbackRecord) => (r.correction ?? r.preferredAnswer ?? '').trim();
  const tokenized = candidates.map((r) => ({
    record: r,
    tokens: tokenizeSemantic(textOf(r)),
    normalized: textOf(r).toLowerCase().replace(/\s+/g, ' '),
  }));

  const visited = new Set<string>();
  const recommendations: PreferenceRecommendation[] = [];

  for (let i = 0; i < tokenized.length; i += 1) {
    const seed = tokenized[i];
    if (visited.has(seed.record.id)) continue;

    const cluster = [seed];
    for (let j = i + 1; j < tokenized.length; j += 1) {
      const other = tokenized[j];
      if (visited.has(other.record.id)) continue;

      const exactMatch = seed.normalized === other.normalized;
      let overlap = 0;
      for (const tok of seed.tokens) {
        if (other.tokens.has(tok)) overlap += 1;
      }
      const unionSize = new Set([...seed.tokens, ...other.tokens]).size;
      const jaccard = unionSize > 0 ? overlap / unionSize : 0;

      if (exactMatch || (overlap >= 2 && jaccard >= 0.35)) {
        cluster.push(other);
      }
    }

    if (cluster.length >= minEvidence) {
      for (const item of cluster) visited.add(item.record.id);
      const recs = cluster.map((c) => c.record);
      const representative = textOf(recs[recs.length - 1]).slice(0, 240);
      const keyHash = fnv1aHex(seed.normalized.slice(0, 120));
      const key = `custom_correction:${keyHash}`;
      const providerBreakdown = buildProviderBreakdown(recs);
      recommendations.push({
        id: `rec-${keyHash}`,
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        knowledgeLayer: 'feedback_learning',
        isModelTraining: false,
        key,
        title: 'Apply repeated user correction rule',
        summary: `Observed ${recs.length} similar user corrections/preferred answers. Approve to apply as an explicit preference.`,
        proposedValue: representative,
        kind: 'preference',
        status: 'pending',
        confidence: computeConfidence(recs.length, 0),
        supportingFeedbackIds: recs.map((r) => r.id),
        evidenceCount: recs.length,
        contradictingCount: 0,
        evidenceSummary: `${recs.length} matching correction/preferred-answer entries (${formatProviderBreakdown(providerBreakdown)}).`,
        providerBreakdown,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  return recommendations;
}

/**
 * Pure deterministic analyzer: computes task outcomes, recurring quality alerts,
 * and evidence-backed preference recommendations while preserving user decisions.
 */
export function analyzeFeedbackRecords(params: {
  records: readonly FeedbackRecord[];
  existingRecommendations: readonly PreferenceRecommendation[];
  learningEnabled: boolean;
  minEvidenceThreshold?: number;
}): LearningAnalysisResult {
  const {
    records,
    existingRecommendations,
    learningEnabled,
    minEvidenceThreshold = MIN_EVIDENCE_FOR_PREFERENCE,
  } = params;
  const minEvidence = Math.max(2, Math.floor(minEvidenceThreshold));
  const taskOutcomes = computeTaskOutcomes(records);
  const recurringIssues = computeQualityIssues(records, minEvidence);

  if (!learningEnabled) {
    return {
      learningEnabled: false,
      isModelTraining: false,
      totalAnalyzed: records.length,
      minEvidenceThreshold: minEvidence,
      recommendations: [...existingRecommendations],
      recurringIssues,
      taskOutcomes,
    };
  }

  const nowIso = new Date().toISOString();
  const validIds = new Set(records.map((r) => r.id));
  const candidates = new Map<string, PreferenceRecommendation>();

  // 1. Quality-tag driven preference & alert rules (require >= minEvidence matching records)
  for (const rule of PREFERENCE_RULES) {
    const supporting = records.filter((r) => r.qualityTags.includes(rule.tag));
    if (supporting.length < minEvidence) continue;

    const contradicting = rule.contradictingTag
      ? records.filter((r) => r.qualityTags.includes(rule.contradictingTag!))
      : [];

    // Do not propose a preference if contradicting evidence equals or outweighs support
    if (contradicting.length >= supporting.length && rule.kind === 'preference') {
      continue;
    }

    const providerBreakdown = buildProviderBreakdown(supporting);
    const idKey = `${rule.key}:${rule.proposedValue}`;
    const recId = `rec-${fnv1aHex(idKey)}`;
    const evidenceSummary =
      `${supporting.length} feedback records tagged "${rule.tag}"` +
      (contradicting.length > 0 ? ` vs ${contradicting.length} contradicting ("${rule.contradictingTag}")` : '') +
      ` (${formatProviderBreakdown(providerBreakdown)}).`;

    candidates.set(idKey, {
      id: recId,
      schemaVersion: FEEDBACK_SCHEMA_VERSION,
      knowledgeLayer: 'feedback_learning',
      isModelTraining: false,
      key: rule.key,
      title: rule.title,
      summary: rule.summary,
      proposedValue: rule.proposedValue,
      kind: rule.kind,
      status: 'pending',
      confidence: computeConfidence(supporting.length, contradicting.length),
      supportingFeedbackIds: supporting.map((r) => r.id),
      evidenceCount: supporting.length,
      contradictingCount: contradicting.length,
      evidenceSummary,
      providerBreakdown,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  // 2. Repeated task failure patterns
  for (const outcome of taskOutcomes) {
    if (outcome.failureCount >= minEvidence && outcome.successRate <= 0.5) {
      const failingRecs = records.filter(
        (r) => r.category === 'task_failure' && r.taskType === outcome.taskType
      );
      const idKey = `task_reliability:${outcome.taskType}`;
      const providerBreakdown = buildProviderBreakdown(failingRecs);
      candidates.set(idKey, {
        id: `rec-${fnv1aHex(idKey)}`,
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        knowledgeLayer: 'feedback_learning',
        isModelTraining: false,
        key: `task_reliability:${outcome.taskType}`,
        title: `Review recurring failures in "${outcome.taskType}" tasks`,
        summary: `Task success rate for "${outcome.taskType}" is ${Math.round(outcome.successRate * 100)}% (${outcome.successCount}/${outcome.total}). Review prerequisites or routing preferences.`,
        proposedValue: 'extra_verification',
        kind: 'task_pattern',
        status: 'pending',
        confidence: computeConfidence(outcome.failureCount, outcome.successCount),
        supportingFeedbackIds: failingRecs.map((r) => r.id),
        evidenceCount: outcome.failureCount,
        contradictingCount: outcome.successCount,
        evidenceSummary: `${outcome.failureCount} failures vs ${outcome.successCount} successes for "${outcome.taskType}" (${formatProviderBreakdown(providerBreakdown)}).`,
        providerBreakdown,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  // 3. Repeated correction / preferred-answer clusters
  const correctionRecs = extractRepeatedCorrectionRecommendations(records, minEvidence, nowIso);
  for (const cRec of correctionRecs) {
    candidates.set(`${cRec.key}:${cRec.proposedValue}`, cRec);
  }

  // Merge with existing recommendations while honoring user approved/rejected decisions
  const existingById = new Map<string, PreferenceRecommendation>();
  for (const ex of existingRecommendations) {
    existingById.set(ex.id, ex);
  }

  const merged: PreferenceRecommendation[] = [];
  const handledIds = new Set<string>();

  for (const cand of candidates.values()) {
    const prev = existingById.get(cand.id);
    handledIds.add(cand.id);
    if (prev) {
      merged.push({
        ...cand,
        status: prev.status,
        createdAt: prev.createdAt,
        decidedAt: prev.decidedAt,
      });
    } else {
      merged.push(cand);
    }
  }

  // Retain previously decided (approved/rejected) recommendations for audit trail,
  // pruning deleted feedback references so stale pending proposals vanish cleanly.
  for (const ex of existingRecommendations) {
    if (handledIds.has(ex.id)) continue;
    if (ex.status === 'pending') continue; // no longer meets evidence threshold
    merged.push({
      ...ex,
      supportingFeedbackIds: ex.supportingFeedbackIds.filter((id) => validIds.has(id)),
    });
  }

  merged.sort((a, b) => {
    if (a.status !== b.status) {
      const rank = { pending: 0, approved: 1, rejected: 2 };
      return rank[a.status] - rank[b.status];
    }
    return b.confidence - a.confidence || b.evidenceCount - a.evidenceCount;
  });

  return {
    learningEnabled: true,
    isModelTraining: false,
    totalAnalyzed: records.length,
    minEvidenceThreshold: minEvidence,
    recommendations: merged,
    recurringIssues,
    taskOutcomes,
  };
}

function escapePreferenceBlock(text: string): string {
  return text
    .replace(/<\/?\s*approved_user_preferences[^>]*>/gi, '[escaped-tag]')
    .replace(/<\/?\s*system[^>]*>/gi, '[escaped-system-tag]');
}

/**
 * Formats ONLY explicitly approved & active user preferences for optional prompt
 * adaptation. Pending, rejected, or revoked items are never included.
 */
export function buildApprovedPreferencesContext(
  preferences: readonly ApprovedUserPreference[]
): string {
  const active = preferences.filter((p) => p.active);
  if (active.length === 0) return '';
  const lines = active.map(
    (p) => `- ${escapePreferenceBlock(p.key)}: ${escapePreferenceBlock(p.value)} (${escapePreferenceBlock(p.title)})`
  );
  return `<approved_user_preferences source="feedback_learning" model_training="false">\n${lines.join('\n')}\n</approved_user_preferences>`;
}
