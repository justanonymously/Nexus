/**
 * NEXUS Phase 5.6 — Reproducible, Leakage-Free Dataset Splitter & Eval Builder
 *
 * Guarantees:
 *   - Deterministic seeded shuffling (mulberry32 PRNG) recording exact `seed`.
 *   - Group-aware assignment: examples sharing a `groupKey`,
 *     `sourceConversationId`, or `contentHash` are NEVER split across
 *     train/validation/test sets (prevents data leakage).
 *   - Preserves a held-out `test` split strictly for evaluation (`heldOutOnly: true`).
 */

import { fnv1aHex } from '../memory/memoryPrivacy.ts';
import { tokenizeSemantic } from '../memory/memoryRetrieval.ts';
import type {
  DatasetExampleRecord,
  DatasetSplitConfig,
  DatasetSplitName,
  DatasetSplitReport,
  EvaluationBenchmarkRecord,
} from './datasetTypes.ts';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Derives a deterministic grouping key so examples from the same conversation
 * or closely related prompt/task stay in the same split.
 */
export function deriveExampleGroupKey(params: {
  sourceConversationId?: string;
  taskType: string;
  inputPrompt: string;
}): string {
  if (params.sourceConversationId && params.sourceConversationId.trim().length > 0) {
    return `conv:${params.sourceConversationId.trim()}`;
  }
  const tokens = Array.from(tokenizeSemantic(params.inputPrompt)).sort().slice(0, 4);
  if (tokens.length > 0) {
    return `task:${params.taskType}:${fnv1aHex(tokens.join('|'))}`;
  }
  return `task:${params.taskType}:${fnv1aHex(params.inputPrompt.toLowerCase().trim())}`;
}

export function validateSplitConfig(config: DatasetSplitConfig): { ok: true } | { ok: false; message: string } {
  if (
    !Number.isFinite(config.trainRatio) ||
    !Number.isFinite(config.validationRatio) ||
    !Number.isFinite(config.testRatio) ||
    !Number.isFinite(config.seed)
  ) {
    return { ok: false, message: 'Split ratios and seed must be finite numbers.' };
  }
  if (config.trainRatio <= 0 || config.testRatio <= 0 || config.validationRatio < 0) {
    return {
      ok: false,
      message: 'trainRatio and testRatio must be > 0 (to preserve a held-out test set), and validationRatio >= 0.',
    };
  }
  const sum = config.trainRatio + config.validationRatio + config.testRatio;
  if (Math.abs(sum - 1) > 0.01) {
    return {
      ok: false,
      message: `Split ratios must sum to 1.0 (got ${sum.toFixed(4)}).`,
    };
  }
  return { ok: true };
}

/**
 * Verifies zero groupKey, sourceConversationId, or contentHash leakage across
 * train / validation / test splits.
 */
export function verifySplitLeakage(examples: readonly DatasetExampleRecord[]): {
  leakageDetected: boolean;
  leakageGroupKeys: string[];
} {
  const seenGroup = new Map<string, Set<DatasetSplitName>>();
  const seenConv = new Map<string, Set<DatasetSplitName>>();
  const seenHash = new Map<string, Set<DatasetSplitName>>();

  const add = (map: Map<string, Set<DatasetSplitName>>, key: string, split: DatasetSplitName) => {
    const set = map.get(key) ?? new Set<DatasetSplitName>();
    set.add(split);
    map.set(key, set);
  };

  for (const ex of examples) {
    if (ex.approvalStatus !== 'approved' || !ex.split) continue;
    add(seenGroup, ex.groupKey, ex.split);
    if (ex.sourceConversationId) add(seenConv, ex.sourceConversationId, ex.split);
    add(seenHash, ex.contentHash, ex.split);
  }

  const leaked = new Set<string>();
  for (const [key, splits] of seenGroup.entries()) {
    if (splits.size > 1) leaked.add(key);
  }
  for (const [conv, splits] of seenConv.entries()) {
    if (splits.size > 1) leaked.add(`conv:${conv}`);
  }
  for (const [hash, splits] of seenHash.entries()) {
    if (splits.size > 1) leaked.add(`hash:${hash}`);
  }

  return {
    leakageDetected: leaked.size > 0,
    leakageGroupKeys: Array.from(leaked).sort(),
  };
}

/**
 * Assigns approved dataset examples deterministically to train/validation/test
 * splits grouped by `groupKey` to prevent data leakage.
 */
export function assignGroupedSplits(
  examples: readonly DatasetExampleRecord[],
  config: DatasetSplitConfig
): {
  ok: true;
  examples: DatasetExampleRecord[];
  report: DatasetSplitReport;
} | { ok: false; message: string } {
  const check = validateSplitConfig(config);
  if (!check.ok) return check;

  const approved = examples.filter((e) => e.approvalStatus === 'approved');
  if (approved.length === 0) {
    return { ok: false, message: 'No approved examples available to split.' };
  }

  // Group approved examples strictly by groupKey
  const groups = new Map<string, DatasetExampleRecord[]>();
  for (const ex of approved) {
    const list = groups.get(ex.groupKey) ?? [];
    list.push(ex);
    groups.set(ex.groupKey, list);
  }

  // Sort deterministically before seeded Fisher-Yates shuffle
  const groupKeys = Array.from(groups.keys()).sort();
  const rng = mulberry32(Math.floor(config.seed));
  for (let i = groupKeys.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [groupKeys[i], groupKeys[j]] = [groupKeys[j], groupKeys[i]];
  }

  const totalGroups = groupKeys.length;
  const assignment = new Map<string, DatasetSplitName>();

  // Guarantee held-out test group when >= 2 groups exist
  let testGroupTarget = config.testRatio > 0 ? Math.max(1, Math.round(totalGroups * config.testRatio)) : 0;
  let valGroupTarget =
    config.validationRatio > 0 && totalGroups >= 3
      ? Math.max(1, Math.round(totalGroups * config.validationRatio))
      : Math.round(totalGroups * config.validationRatio);

  if (totalGroups === 1) {
    // Only 1 group: keep in train and report 0 held-out test (cannot leak a single group)
    testGroupTarget = 0;
    valGroupTarget = 0;
  } else {
    while (testGroupTarget + valGroupTarget >= totalGroups) {
      if (valGroupTarget > 0) valGroupTarget -= 1;
      else if (testGroupTarget > 1) testGroupTarget -= 1;
      else break;
    }
  }

  for (let i = 0; i < groupKeys.length; i += 1) {
    let split: DatasetSplitName;
    if (i < testGroupTarget) {
      split = 'test';
    } else if (i < testGroupTarget + valGroupTarget) {
      split = 'validation';
    } else {
      split = 'train';
    }
    assignment.set(groupKeys[i], split);
  }

  const updated = examples.map((ex) => {
    if (ex.approvalStatus !== 'approved') {
      return { ...ex, split: undefined };
    }
    return {
      ...ex,
      split: assignment.get(ex.groupKey) ?? 'train',
      updatedAt: new Date().toISOString(),
    };
  });

  const counts = { train: 0, validation: 0, test: 0 };
  const groupCounts = { train: 0, validation: 0, test: 0 };
  for (const s of assignment.values()) groupCounts[s] += 1;
  for (const ex of updated) {
    if (ex.approvalStatus === 'approved' && ex.split) counts[ex.split] += 1;
  }
  const total = approved.length;
  const leakage = verifySplitLeakage(updated);

  return {
    ok: true,
    examples: updated,
    report: {
      seed: Math.floor(config.seed),
      requestedRatios: {
        train: config.trainRatio,
        validation: config.validationRatio,
        test: config.testRatio,
      },
      counts,
      groupCounts,
      actualRatios: {
        train: Number((counts.train / total).toFixed(3)),
        validation: Number((counts.validation / total).toFixed(3)),
        test: Number((counts.test / total).toFixed(3)),
      },
      leakageDetected: leakage.leakageDetected,
      leakageGroupKeys: leakage.leakageGroupKeys,
      heldOutTestCount: counts.test,
      splitAt: new Date().toISOString(),
    },
  };
}

/**
 * Extracts the strictly held-out evaluation benchmark set from `split === 'test'`.
 */
export function buildEvaluationSetFromTestSplit(
  examples: readonly DatasetExampleRecord[],
  datasetId: string,
  datasetVersion: string
): EvaluationBenchmarkRecord[] {
  return examples
    .filter((e) => e.approvalStatus === 'approved' && e.split === 'test')
    .map((e) => ({
      id: `eval-${e.id}`,
      datasetId,
      datasetVersion,
      sourceExampleId: e.id,
      sourceFeedbackId: e.sourceFeedbackId,
      heldOutOnly: true as const,
      split: 'test' as const,
      categories: e.evaluationCategories,
      inputPrompt: e.inputPrompt,
      referenceOutput: e.targetOutput,
      taskType: e.taskType,
    }));
}
