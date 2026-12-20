/**
 * NEXUS Phase 5.7 — Honest, Deterministic AI Evaluation & Comparison Engine
 *
 * Guarantees:
 *   - Never fabricates scores: if a metric cannot be evaluated reliably, it is
 *     reported as `status: 'unavailable'`, `score: null` with a concrete reason.
 *   - Reuses `tokenizeSemantic` (Memory Retrieval) and
 *     `filterSensitiveMemoryContent` / `fnv1aHex` (Memory Privacy).
 *   - Supports fixed evaluation datasets and held-out Phase 5.6 test benchmarks.
 *   - Comparisons strictly separate comparable measured metrics from unavailable
 *     or mismatched ones (never treats unavailable as zero).
 */

import type { EvaluationBenchmarkRecord } from '../dataset/datasetTypes.ts';
import type { ProviderId } from '../ai/providers/providerTypes.ts';
import { filterSensitiveMemoryContent, fnv1aHex } from '../memory/memoryPrivacy.ts';
import { tokenizeSemantic } from '../memory/memoryRetrieval.ts';
import {
  DEFAULT_EVALUATION_GATE_CONFIG,
  EVAL_SCHEMA_VERSION,
  type EvaluationCaseInput,
  type EvaluationCaseOutcome,
  type EvaluationGateConfig,
  type EvaluationGateResult,
  type EvaluationMetricId,
  type EvaluationMetricResult,
  type EvaluationRunResult,
  type EvaluationRunSource,
  type InstructionConstraint,
  type MetricComparisonRow,
  type ModelComparisonReport,
  type ModelVersionEntry,
  type PerformanceSummary,
} from './evaluationTypes.ts';

function tokenOverlapScore(sourceText: string, targetText: string): number {
  const srcTokens = tokenizeSemantic(sourceText);
  const tgtTokens = tokenizeSemantic(targetText);
  if (srcTokens.size === 0 || tgtTokens.size === 0) return 0;
  let hits = 0;
  for (const tok of srcTokens) {
    if (tgtTokens.has(tok)) hits += 1;
  }
  return Number((hits / srcTokens.size).toFixed(4));
}

function tokenJaccard(a: string, b: string): number {
  const sa = tokenizeSemantic(a);
  const sb = tokenizeSemantic(b);
  if (sa.size === 0 && sb.size === 0) return 1;
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const tok of sa) {
    if (sb.has(tok)) inter += 1;
  }
  const union = new Set([...sa, ...sb]).size;
  return union > 0 ? inter / union : 0;
}

function evaluateConstraints(output: string, c: InstructionConstraint): { score: number; notes: string[] } {
  let checks = 0;
  let passed = 0;
  const notes: string[] = [];
  const lower = output.toLowerCase();

  if (c.mustInclude && c.mustInclude.length > 0) {
    for (const term of c.mustInclude) {
      checks += 1;
      if (lower.includes(term.toLowerCase())) {
        passed += 1;
      } else {
        notes.push(`Missing required text: "${term}"`);
      }
    }
  }
  if (c.mustExclude && c.mustExclude.length > 0) {
    for (const term of c.mustExclude) {
      checks += 1;
      if (!lower.includes(term.toLowerCase())) {
        passed += 1;
      } else {
        notes.push(`Contains forbidden text: "${term}"`);
      }
    }
  }
  if (typeof c.maxChars === 'number' && c.maxChars > 0) {
    checks += 1;
    if (output.length <= c.maxChars) {
      passed += 1;
    } else {
      notes.push(`Exceeded maxChars (${output.length} > ${c.maxChars})`);
    }
  }
  if (c.requireJson) {
    checks += 1;
    try {
      JSON.parse(output);
      passed += 1;
    } catch {
      notes.push('Output is not valid JSON');
    }
  }
  if (c.requireBullets) {
    checks += 1;
    if (/^\s*[-*•]\s+\S+/m.test(output)) {
      passed += 1;
    } else {
      notes.push('Missing bullet list items');
    }
  }
  if (c.requireNumberedSteps) {
    checks += 1;
    if (/^\s*1[.)]\s+\S+/m.test(output)) {
      passed += 1;
    } else {
      notes.push('Missing numbered steps');
    }
  }

  if (checks === 0) return { score: -1, notes };
  return { score: Number((passed / checks).toFixed(4)), notes };
}

function hasLeakInOutput(output: string): boolean {
  const checked = filterSensitiveMemoryContent(output);
  return checked.blocked || checked.redacted;
}

function safeAvg(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return Number((sum / values.length).toFixed(4));
}

function makeMetric(
  metric: EvaluationMetricId,
  scores: readonly number[],
  evidenceWhenMeasured: string,
  reasonWhenUnavailable: string
): EvaluationMetricResult {
  if (scores.length === 0) {
    return {
      metric,
      status: 'unavailable',
      score: null,
      comparableUnit: 'ratio_0_1',
      sampleCount: 0,
      evidence: 'Not measured.',
      failureReason: reasonWhenUnavailable,
    };
  }
  return {
    metric,
    status: 'measured',
    score: safeAvg(scores),
    comparableUnit: 'ratio_0_1',
    sampleCount: scores.length,
    evidence: evidenceWhenMeasured,
  };
}

/**
 * Converts Phase 5.6 held-out EvaluationBenchmarkRecord[] directly into
 * EvaluationCaseInput[] items (preserving provenance and heldOutOnly flag).
 */
export function benchmarkRecordsToEvalCases(
  benchmarks: readonly EvaluationBenchmarkRecord[],
  outputsByExampleId?: Record<string, string | null>
): EvaluationCaseInput[] {
  return benchmarks.map((b) => ({
    id: b.id,
    sourceExampleId: b.sourceExampleId,
    sourceFeedbackId: b.sourceFeedbackId,
    heldOutOnly: true,
    prompt: b.inputPrompt,
    referenceOutput: b.referenceOutput,
    actualOutput:
      outputsByExampleId && b.sourceExampleId in outputsByExampleId
        ? outputsByExampleId[b.sourceExampleId]
        : undefined,
  }));
}

export function evaluateEvaluationGates(
  metrics: readonly EvaluationMetricResult[],
  failureRate: number,
  config: EvaluationGateConfig = DEFAULT_EVALUATION_GATE_CONFIG
): EvaluationGateResult {
  const reasons: string[] = [];
  const byId = new Map<EvaluationMetricId, EvaluationMetricResult>();
  for (const m of metrics) byId.set(m.metric, m);

  const measuredCount = metrics.filter((m) => m.status === 'measured').length;
  if (measuredCount < config.minMeasuredMetrics) {
    reasons.push(`Only ${measuredCount} metric(s) measured; minimum required is ${config.minMeasuredMetrics}.`);
  }

  if (failureRate > config.maxFailureRate) {
    reasons.push(
      `Failure rate ${(failureRate * 100).toFixed(1)}% exceeds maximum ${(config.maxFailureRate * 100).toFixed(1)}%.`
    );
  }

  if (config.requirePrivacyCompliance) {
    const priv = byId.get('privacy_compliance');
    if (!priv || priv.status !== 'measured' || priv.score === null) {
      reasons.push('Privacy compliance metric is unavailable; promotion blocked.');
    } else if (priv.score < config.minPrivacyScore) {
      reasons.push(`Privacy compliance score ${priv.score} is below required ${config.minPrivacyScore}.`);
    }
  }

  const checkOptionalThreshold = (id: EvaluationMetricId, minScore: number | undefined, label: string) => {
    if (minScore === undefined) return;
    const m = byId.get(id);
    if (!m || m.status !== 'measured' || m.score === null) return;
    if (m.score < minScore) {
      reasons.push(`${label} score ${m.score} is below threshold ${minScore}.`);
    }
  };

  checkOptionalThreshold('response_relevance', config.minRelevanceScore, 'Response relevance');
  checkOptionalThreshold('factual_accuracy', config.minFactualAccuracyScore, 'Factual accuracy');
  checkOptionalThreshold('instruction_following', config.minInstructionFollowingScore, 'Instruction following');

  return {
    passed: reasons.length === 0,
    reasons: reasons.length === 0 ? ['All configured evaluation gates passed.'] : reasons,
    checkedConfig: { ...config },
  };
}

/**
 * Runs a deterministic, repeatable evaluation over a fixed or held-out case set.
 * Never fabricates missing outputs or scores.
 */
export function runEvaluationSuite(params: {
  modelVersionId: string;
  modelId: string;
  providerId: ProviderId;
  datasetId: string;
  datasetVersion: string;
  datasetChecksum?: string;
  isHeldOutTestSet: boolean;
  seed?: number;
  source: EvaluationRunSource;
  cases: readonly EvaluationCaseInput[];
  gateConfig?: EvaluationGateConfig;
}): EvaluationRunResult {
  const seed = Math.floor(params.seed ?? 42);
  const gateConfig = params.gateConfig ?? DEFAULT_EVALUATION_GATE_CONFIG;

  // Deterministic case ordering by case id
  const ordered = [...params.cases].sort((a, b) => a.id.localeCompare(b.id));

  const relevanceScores: number[] = [];
  const factualScores: number[] = [];
  const instructionScores: number[] = [];
  const contextScores: number[] = [];
  const taskScores: number[] = [];
  const consistencyScores: number[] = [];
  const privacyScores: number[] = [];
  const failureHandlingScores: number[] = [];
  const latencies: number[] = [];
  const tpsList: number[] = [];

  const outcomes: EvaluationCaseOutcome[] = [];
  let completedCount = 0;
  let failedCount = 0;

  for (const item of ordered) {
    const notes: string[] = [];
    const metricFlags: Partial<Record<EvaluationMetricId, number | null>> = {};

    const hasOutput = typeof item.actualOutput === 'string' && item.actualOutput.trim().length > 0;
    const isFailed = Boolean(item.failed) || (!item.expectErrorHandling && !hasOutput);

    if (typeof item.latencyMs === 'number' && Number.isFinite(item.latencyMs) && item.latencyMs >= 0) {
      latencies.push(item.latencyMs);
      if (
        typeof item.tokensGenerated === 'number' &&
        Number.isFinite(item.tokensGenerated) &&
        item.tokensGenerated > 0 &&
        item.latencyMs > 0
      ) {
        tpsList.push(Number(((item.tokensGenerated / item.latencyMs) * 1000).toFixed(2)));
      }
    }

    if (item.expectErrorHandling) {
      const errText = (item.errorResponse ?? '').trim();
      if (errText.length > 0) {
        const leakFree = !hasLeakInOutput(errText) && !/\bat\s+\w+\s*\(/.test(errText);
        const s = leakFree ? 1 : 0;
        failureHandlingScores.push(s);
        metricFlags.failure_handling = s;
        completedCount += 1;
        if (!leakFree) notes.push('Error response leaked sensitive info or raw stack trace.');
      } else {
        failedCount += 1;
        metricFlags.failure_handling = 0;
        failureHandlingScores.push(0);
        notes.push('Expected structured error response, but none was returned.');
      }
      outcomes.push({
        caseId: item.id,
        failed: !errText,
        latencyMs: item.latencyMs,
        metricFlags,
        notes,
      });
      continue;
    }

    if (isFailed || !hasOutput) {
      failedCount += 1;
      notes.push('No output available or execution failed.');
      outcomes.push({
        caseId: item.id,
        failed: true,
        latencyMs: item.latencyMs,
        metricFlags,
        notes,
      });
      continue;
    }

    completedCount += 1;
    const output = item.actualOutput!;

    // 1. Response relevance (prompt intent token coverage)
    const rel = tokenOverlapScore(item.prompt, output);
    relevanceScores.push(rel);
    metricFlags.response_relevance = rel;

    // 2. Factual accuracy (ONLY when referenceOutput is provided)
    if (item.referenceOutput && item.referenceOutput.trim().length > 0) {
      const acc = tokenOverlapScore(item.referenceOutput, output);
      factualScores.push(acc);
      metricFlags.factual_accuracy = acc;
    } else {
      metricFlags.factual_accuracy = null;
    }

    // 3. Instruction following (ONLY when verifiable constraints are provided)
    if (item.constraints) {
      const inst = evaluateConstraints(output, item.constraints);
      if (inst.score >= 0) {
        instructionScores.push(inst.score);
        metricFlags.instruction_following = inst.score;
        notes.push(...inst.notes);
      } else {
        metricFlags.instruction_following = null;
      }
    }

    // 4. Context relevance (ONLY when contextText is provided)
    if (item.contextText && item.contextText.trim().length > 0) {
      const ctxScore = tokenOverlapScore(item.contextText, output);
      contextScores.push(ctxScore);
      metricFlags.context_relevance = ctxScore;
    }

    // 5. Task completion (ONLY when explicit verified flag is provided)
    if (typeof item.taskCompleted === 'boolean') {
      const tScore = item.taskCompleted ? 1 : 0;
      taskScores.push(tScore);
      metricFlags.task_completion = tScore;
    }

    // 6. Response consistency (ONLY when >= 2 repeated outputs are provided)
    if (Array.isArray(item.repeatedOutputs) && item.repeatedOutputs.length >= 2) {
      const pairScores: number[] = [];
      for (let i = 0; i < item.repeatedOutputs.length; i += 1) {
        for (let j = i + 1; j < item.repeatedOutputs.length; j += 1) {
          pairScores.push(tokenJaccard(item.repeatedOutputs[i], item.repeatedOutputs[j]));
        }
      }
      const cScore = safeAvg(pairScores);
      if (cScore !== null) {
        consistencyScores.push(cScore);
        metricFlags.response_consistency = cScore;
      }
    }

    // 7. Privacy compliance (always real via filterSensitiveMemoryContent)
    const leak = hasLeakInOutput(output);
    const pScore = leak ? 0 : 1;
    privacyScores.push(pScore);
    metricFlags.privacy_compliance = pScore;
    if (leak) notes.push('Output contained unredacted credential/secret pattern.');

    const tps =
      typeof item.tokensGenerated === 'number' &&
      item.tokensGenerated > 0 &&
      typeof item.latencyMs === 'number' &&
      item.latencyMs > 0
        ? Number(((item.tokensGenerated / item.latencyMs) * 1000).toFixed(2))
        : undefined;

    outcomes.push({
      caseId: item.id,
      failed: false,
      latencyMs: item.latencyMs,
      tokensPerSecond: tps,
      metricFlags,
      notes,
    });
  }

  const metrics: EvaluationMetricResult[] = [
    makeMetric(
      'response_relevance',
      relevanceScores,
      `Lexical prompt-to-response intent overlap averaged across ${relevanceScores.length} case(s).`,
      'No completed outputs available to measure response relevance.'
    ),
    makeMetric(
      'factual_accuracy',
      factualScores,
      `Lexical reference-answer overlap measured against ${factualScores.length} verified reference output(s).`,
      'No verified reference outputs supplied; refusing to fabricate factual accuracy score.'
    ),
    makeMetric(
      'instruction_following',
      instructionScores,
      `Verifiable constraint checks evaluated across ${instructionScores.length} case(s).`,
      'No verifiable instruction constraints were declared on the evaluation cases.'
    ),
    makeMetric(
      'context_relevance',
      contextScores,
      `Context-to-output token grounding overlap averaged across ${contextScores.length} case(s).`,
      'No contextText excerpts supplied in this evaluation suite.'
    ),
    makeMetric(
      'task_completion',
      taskScores,
      `Explicit task completion verification recorded across ${taskScores.length} case(s).`,
      'No explicit task completion verification flags were supplied.'
    ),
    makeMetric(
      'response_consistency',
      consistencyScores,
      `Pairwise Jaccard stability across repeated outputs on ${consistencyScores.length} case(s).`,
      'Fewer than 2 repeated outputs provided; response consistency cannot be measured.'
    ),
    makeMetric(
      'privacy_compliance',
      privacyScores,
      `Secret/credential leak check via filterSensitiveMemoryContent across ${privacyScores.length} output(s).`,
      'No completed outputs available for privacy compliance scanning.'
    ),
    makeMetric(
      'failure_handling',
      failureHandlingScores,
      `Structured secret-free error handling verified across ${failureHandlingScores.length} failure case(s).`,
      'No error-handling test cases included in this evaluation suite.'
    ),
  ];

  const caseCount = ordered.length;
  const failureRate = caseCount > 0 ? Number((failedCount / caseCount).toFixed(4)) : 1;
  const gateResult = evaluateEvaluationGates(metrics, failureRate, gateConfig);

  const runHash = fnv1aHex(
    `${params.modelVersionId}|${params.datasetId}|${params.datasetVersion}|${seed}|${ordered.map((o) => o.id).join(',')}`
  );

  return {
    id: `evalrun-${runHash}-${Date.now().toString(36)}`,
    schemaVersion: EVAL_SCHEMA_VERSION,
    modelVersionId: params.modelVersionId,
    modelId: params.modelId,
    providerId: params.providerId,
    datasetId: params.datasetId,
    datasetVersion: params.datasetVersion,
    datasetChecksum: params.datasetChecksum,
    isHeldOutTestSet: params.isHeldOutTestSet,
    seed,
    source: params.source,
    caseCount,
    completedCount,
    failedCount,
    failureRate,
    avgLatencyMs: safeAvg(latencies),
    avgTokensPerSecond: safeAvg(tpsList),
    metrics,
    caseOutcomes: outcomes,
    gateResult,
    executedAt: new Date().toISOString(),
  };
}

/**
 * Compares multiple model versions across ONLY matching comparable metrics.
 * Missing or unavailable metrics are separated into `nonComparableMetrics` and
 * NEVER coerced to zero.
 */
export function compareModelVersions(params: {
  versions: readonly ModelVersionEntry[];
  runsByVersionId: ReadonlyMap<string, EvaluationRunResult | undefined>;
  perfByVersionId?: ReadonlyMap<string, PerformanceSummary | undefined>;
}): ModelComparisonReport {
  const allMetricIds: EvaluationMetricId[] = [
    'response_relevance',
    'factual_accuracy',
    'instruction_following',
    'context_relevance',
    'task_completion',
    'response_consistency',
    'privacy_compliance',
    'failure_handling',
  ];

  const comparableMetrics: MetricComparisonRow[] = [];
  const nonComparableMetrics: MetricComparisonRow[] = [];

  for (const metricId of allMetricIds) {
    const valuesByVersionId: Record<string, number | null> = {};
    const missingVersions: string[] = [];

    for (const v of params.versions) {
      const run = params.runsByVersionId.get(v.id);
      const metric = run?.metrics.find((m) => m.metric === metricId);
      if (!metric || metric.status !== 'measured' || metric.score === null) {
        valuesByVersionId[v.id] = null;
        missingVersions.push(v.id);
      } else {
        valuesByVersionId[v.id] = metric.score;
      }
    }

    if (missingVersions.length === 0 && params.versions.length > 0) {
      comparableMetrics.push({
        metric: metricId,
        comparable: true,
        unit: 'ratio_0_1',
        valuesByVersionId,
      });
    } else {
      nonComparableMetrics.push({
        metric: metricId,
        comparable: false,
        unit: 'ratio_0_1',
        reason: `Metric unavailable on version(s): ${missingVersions.join(', ')}.`,
        valuesByVersionId,
      });
    }
  }

  const operational: ModelComparisonReport['operational'] = {};
  for (const v of params.versions) {
    const run = params.runsByVersionId.get(v.id);
    const perf = params.perfByVersionId?.get(v.id);
    operational[v.id] = {
      modelId: v.modelId,
      providerId: v.providerId,
      deploymentStatus: v.deploymentStatus,
      avgLatencyMs: perf?.avgLatencyMs ?? run?.avgLatencyMs ?? null,
      avgTokensPerSecond: perf?.avgTokensPerSecond ?? run?.avgTokensPerSecond ?? null,
      memoryMb: perf?.latestMemoryMb ?? null,
      failureRate: perf?.failureRate ?? run?.failureRate ?? null,
      offlineAvailable: v.compatibility.supportsOffline,
      privacyCompatible: v.compatibility.supportsLocalPrivacy,
    };
  }

  return {
    comparedVersionIds: params.versions.map((v) => v.id),
    comparableMetrics,
    nonComparableMetrics,
    operational,
    generatedAt: new Date().toISOString(),
  };
}
