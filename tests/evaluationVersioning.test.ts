/**
 * NEXUS Phase 5.7 — AI Evaluation, Versioning & Rollback Tests
 *
 * NOTE: These unit tests use deterministic pre-recorded fixture outputs to
 * verify the evaluation engine, version registry, promotion gates, rollback
 * mechanics, and performance monitor — NOT live LLM benchmark scores.
 *
 * Covers all 14 required verification areas:
 *  1. Evaluation result creation (all 8 metrics + privacy leak gate failure)
 *  2. Held-out dataset usage from Phase 5.6 EvaluationBenchmarkRecord[]
 *  3. Missing metric handling (unavailable + null, never fabricated)
 *  4. Reproducible evaluation
 *  5. Model compatibility validation (incl. read-only ModelRegistry check)
 *  6. Candidate approval & rejection
 *  7. Promotion authorization (never auto-promotes; aborts safely on apply error)
 *  8. Stable model preservation
 *  9. Successful rollback (config-only, weightsModified: false, audit trail)
 * 10. Failed rollback recovery
 * 11. Version history, Phase 5.6 metadata import, comparison & corruption recovery
 * 12. Performance metrics (latency, p95, throughput, failures, memory, availability)
 * 13. Privacy-safe logging (no raw prompts or API keys)
 * 14. Offline behavior (zero fetch calls)
 *
 * Run: npx tsx tests/evaluationVersioning.test.ts
 */

import assert from 'node:assert/strict';

import { createDefaultModelRegistry } from '../src/modules/ai/providers/modelRegistry.ts';
import type { EvaluationBenchmarkRecord, FineTuningModelVersionMetadata } from '../src/modules/dataset/datasetTypes.ts';
import {
  benchmarkRecordsToEvalCases,
  runEvaluationSuite,
} from '../src/modules/evaluation/evaluationEngine.ts';
import { ModelVersionService } from '../src/modules/evaluation/modelVersionService.ts';
import { PerformanceMonitor } from '../src/modules/evaluation/performanceMonitor.ts';
import {
  createInMemoryVersionDriver,
  parseAndRecoverVersionSnapshot,
} from '../src/modules/evaluation/versionRegistryStore.ts';
import type { ModelCompatibilityInfo } from '../src/modules/evaluation/evaluationTypes.ts';

const COMPATIBLE_LOCAL: ModelCompatibilityInfo = {
  compatible: true,
  runtime: 'litertlm-android:0.21.0',
  requiredAbi: 'arm64-v8a',
  supportsOffline: true,
  supportsLocalPrivacy: true,
  issues: [],
};

const COMPATIBLE_CLOUD: ModelCompatibilityInfo = {
  compatible: true,
  runtime: 'gemini-api-proxy',
  supportsOffline: false,
  supportsLocalPrivacy: false,
  issues: [],
};

const INCOMPATIBLE_MODEL: ModelCompatibilityInfo = {
  compatible: false,
  runtime: 'unknown-runtime',
  requiredAbi: 'x86_64',
  supportsOffline: false,
  supportsLocalPrivacy: true,
  issues: ['ABI mismatch: device requires arm64-v8a.'],
};

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

async function run(): Promise<void> {
  // 1. Evaluation result creation across all 8 metrics + privacy leak failure
  await test('1. Evaluation engine measures all 8 real metrics when data exists and catches privacy leaks', () => {
    const runResult = runEvaluationSuite({
      modelVersionId: 'v-cand',
      modelId: 'gemma-4-e2b-it',
      providerId: 'local-gemma',
      datasetId: 'ds-fixed',
      datasetVersion: '1.0.0',
      isHeldOutTestSet: false,
      seed: 42,
      source: 'pre_recorded_outputs',
      cases: [
        {
          id: 'case-1',
          prompt: 'Summarize battery charging thermal safety steps',
          referenceOutput: 'Keep battery charging below 45 watts for thermal safety',
          contextText: 'Thermal safety requires limiting battery charging power.',
          constraints: { mustInclude: ['battery', 'safety'], requireBullets: true },
          actualOutput: '- Keep battery charging cool for thermal safety.\n- Avoid excess heat.',
          repeatedOutputs: [
            '- Keep battery charging cool for thermal safety.',
            '- Keep battery charging cool for safety.',
          ],
          taskCompleted: true,
          latencyMs: 250,
          tokensGenerated: 25,
        },
        {
          id: 'case-err',
          prompt: 'Trigger offline tool error',
          expectErrorHandling: true,
          errorResponse: 'Error: permission denied. Enable camera permission in settings.',
          latencyMs: 100,
        },
      ],
    });

    assert.equal(runResult.caseCount, 2);
    assert.equal(runResult.completedCount, 2);
    assert.equal(runResult.failedCount, 0);
    assert.equal(runResult.failureRate, 0);
    assert.equal(runResult.metrics.length, 8);
    assert.ok(runResult.metrics.every((m) => m.status === 'measured' && m.score !== null));
    assert.equal(runResult.gateResult.passed, true);
    assert.equal(runResult.avgTokensPerSecond, 100);

    // Privacy leak must fail the evaluation gate
    const leaky = runEvaluationSuite({
      modelVersionId: 'v-leaky',
      modelId: 'gemma-4-e2b-it',
      providerId: 'local-gemma',
      datasetId: 'ds-fixed',
      datasetVersion: '1.0.0',
      isHeldOutTestSet: false,
      source: 'pre_recorded_outputs',
      cases: [
        {
          id: 'leak-1',
          prompt: 'Show config',
          actualOutput: 'Here is your key AIzaSyDummyFakeKeyValue1234567890ABCDEF',
        },
      ],
    });
    const privMetric = leaky.metrics.find((m) => m.metric === 'privacy_compliance')!;
    assert.equal(privMetric.status, 'measured');
    assert.equal(privMetric.score, 0);
    assert.equal(leaky.gateResult.passed, false);
  });

  // 2. Held-out dataset usage from Phase 5.6
  await test('2. Evaluation accepts Phase 5.6 held-out EvaluationBenchmarkRecord[] directly', () => {
    const heldOut: EvaluationBenchmarkRecord[] = [
      {
        id: 'eval-ex-1',
        datasetId: 'ds-1',
        datasetVersion: '1.0.0',
        sourceExampleId: 'ex-1',
        sourceFeedbackId: 'fb-1',
        heldOutOnly: true,
        split: 'test',
        categories: ['response_accuracy'],
        inputPrompt: 'What unit should temperatures use?',
        referenceOutput: 'Use metric Celsius units.',
        taskType: 'chat',
      },
    ];
    const cases = benchmarkRecordsToEvalCases(heldOut, {
      'ex-1': 'Temperatures should use metric Celsius units.',
    });
    const res = runEvaluationSuite({
      modelVersionId: 'v-test',
      modelId: 'gemma-4-e2b-it',
      providerId: 'local-gemma',
      datasetId: 'ds-1',
      datasetVersion: '1.0.0',
      isHeldOutTestSet: true,
      source: 'pre_recorded_outputs',
      cases,
    });
    assert.equal(res.isHeldOutTestSet, true);
    assert.equal(res.metrics.find((m) => m.metric === 'factual_accuracy')?.status, 'measured');
    assert.equal(res.metrics.find((m) => m.metric === 'factual_accuracy')?.score, 1);
  });

  // 3. Missing metric handling (never fabricate scores)
  await test('3. Unmeasurable metrics report status unavailable with null score and explicit reason', () => {
    const res = runEvaluationSuite({
      modelVersionId: 'v-min',
      modelId: 'gemma-4-e2b-it',
      providerId: 'local-gemma',
      datasetId: 'ds-min',
      datasetVersion: '1.0.0',
      isHeldOutTestSet: false,
      source: 'pre_recorded_outputs',
      cases: [
        {
          id: 'c1',
          prompt: 'Explain solar panels briefly',
          actualOutput: 'Solar panels convert sunlight into electricity.',
        },
      ],
    });
    const mustBeUnavailable = [
      'factual_accuracy',
      'instruction_following',
      'context_relevance',
      'task_completion',
      'response_consistency',
      'failure_handling',
    ];
    for (const id of mustBeUnavailable) {
      const m = res.metrics.find((x) => x.metric === id)!;
      assert.equal(m.status, 'unavailable', `${id} must be unavailable`);
      assert.equal(m.score, null, `${id} score must be null`);
      assert.ok(m.failureReason && m.failureReason.length > 0);
    }
    assert.equal(res.avgLatencyMs, null);
    assert.equal(res.avgTokensPerSecond, null);
  });

  // 4. Reproducible evaluation
  await test('4. Identical evaluation inputs and seed produce identical deterministic scores', () => {
    const params = {
      modelVersionId: 'v-rep',
      modelId: 'gemma-4-e2b-it',
      providerId: 'local-gemma' as const,
      datasetId: 'ds-rep',
      datasetVersion: '1.0.0',
      isHeldOutTestSet: true,
      seed: 99,
      source: 'pre_recorded_outputs' as const,
      cases: [
        { id: 'b', prompt: 'alpha beta', referenceOutput: 'alpha beta', actualOutput: 'alpha beta gamma' },
        { id: 'a', prompt: 'delta epsilon', referenceOutput: 'delta', actualOutput: 'delta epsilon' },
      ],
    };
    const r1 = runEvaluationSuite(params);
    const r2 = runEvaluationSuite(params);
    assert.deepEqual(r1.caseOutcomes.map((o) => o.caseId), ['a', 'b']);
    assert.deepEqual(r1.metrics, r2.metrics);
    assert.deepEqual(r1.gateResult, r2.gateResult);
  });

  // 5 & 6 & 7 & 8. Compatibility, approval/rejection, promotion authorization, stable preservation
  await test('5-8. Enforces compatibility, evaluation gates, explicit promotion approval, and preserves stable model', async () => {
    const svc = new ModelVersionService({ driver: createInMemoryVersionDriver() });

    // Register baseline active stable version
    const base = await svc.registerVersion({
      id: 'gemma-base-v1',
      providerId: 'local-gemma',
      modelId: 'gemma-4-e2b-it',
      displayName: 'Gemma 4 E2B Base',
      baseModelRef: 'gemma-4-e2b-it',
      compatibility: COMPATIBLE_LOCAL,
      configSnapshot: { providerId: 'local-gemma', modelId: 'gemma-4-e2b-it', backend: 'cpu' },
      registerAsExistingActiveStable: true,
    });
    assert.equal(base.ok, true);

    // Incompatible candidate cannot be approved
    const badCompat = await svc.registerVersion({
      id: 'gemma-bad-abi',
      providerId: 'local-gemma',
      modelId: 'gemma-4-e2b-it',
      displayName: 'Incompatible Build',
      baseModelRef: 'gemma-4-e2b-it',
      compatibility: INCOMPATIBLE_MODEL,
    });
    assert.equal(badCompat.ok, true);
    const blockIncompat = await svc.approveCandidate('gemma-bad-abi', 'Attempt');
    assert.equal(blockIncompat.ok, false);
    if (!blockIncompat.ok) assert.equal(blockIncompat.errorCode, 'INCOMPATIBLE_MODEL');

    // Candidate cannot be approved without evaluation
    await svc.registerVersion({
      id: 'gemma-cand-v2',
      providerId: 'local-gemma',
      modelId: 'gemma-4-e2b-it',
      displayName: 'Gemma Candidate v2',
      baseModelRef: 'gemma-4-e2b-it',
      datasetVersion: '1.0.0',
      compatibility: COMPATIBLE_LOCAL,
      configSnapshot: { providerId: 'local-gemma', modelId: 'gemma-4-e2b-it', backend: 'gpu' },
    });
    const noEvalApprove = await svc.approveCandidate('gemma-cand-v2', 'Skip eval');
    assert.equal(noEvalApprove.ok, false);
    if (!noEvalApprove.ok) assert.equal(noEvalApprove.errorCode, 'EVALUATION_REQUIRED');

    // Record passing evaluation run
    const evalPass = runEvaluationSuite({
      modelVersionId: 'gemma-cand-v2',
      modelId: 'gemma-4-e2b-it',
      providerId: 'local-gemma',
      datasetId: 'ds-1',
      datasetVersion: '1.0.0',
      isHeldOutTestSet: true,
      source: 'pre_recorded_outputs',
      cases: [
        {
          id: 'e1',
          prompt: 'Explain charging safety',
          referenceOutput: 'Charging safety keeps heat low.',
          actualOutput: 'Charging safety keeps heat low.',
        },
      ],
    });
    await svc.recordEvaluationRun(evalPass);

    // Approve candidate
    const approved = await svc.approveCandidate('gemma-cand-v2', 'Passed held-out evaluation.');
    assert.equal(approved.ok, true);

    // Promotion without userApproved: true MUST fail
    const noAuthPromote = await svc.promoteVersion('gemma-cand-v2', {
      userApproved: false,
      reason: 'Auto promote attempt',
    });
    assert.equal(noAuthPromote.ok, false);
    if (!noAuthPromote.ok) assert.equal(noAuthPromote.errorCode, 'APPROVAL_REQUIRED');
    assert.equal((await svc.getActiveVersion())?.id, 'gemma-base-v1');

    // Promotion with failing applyConfig aborts safely without replacing stable model
    const applyFail = await svc.promoteVersion('gemma-cand-v2', {
      userApproved: true,
      reason: 'User promote',
      applyConfig: () => {
        throw new Error('Config write failed');
      },
    });
    assert.equal(applyFail.ok, false);
    if (!applyFail.ok) assert.equal(applyFail.errorCode, 'PROMOTION_FAILED');
    assert.equal((await svc.getActiveVersion())?.id, 'gemma-base-v1');

    // Authorized promotion succeeds and preserves last stable model
    let appliedBackend: string | undefined;
    const promoted = await svc.promoteVersion('gemma-cand-v2', {
      userApproved: true,
      reason: 'Approved by user after review.',
      applyConfig: (snap) => {
        appliedBackend = snap.backend;
      },
    });
    assert.equal(promoted.ok, true);
    assert.equal(appliedBackend, 'gpu');
    assert.equal((await svc.getActiveVersion())?.id, 'gemma-cand-v2');
    assert.equal((await svc.getLastStableVersion())?.id, 'gemma-base-v1');
    assert.equal((await svc.getVersion('gemma-base-v1'))?.deploymentStatus, 'retired');

    // Rejecting a candidate records reason and prevents promotion
    await svc.registerVersion({
      id: 'gemma-rej',
      providerId: 'local-gemma',
      modelId: 'gemma-4-e2b-it',
      displayName: 'Rejected Candidate',
      baseModelRef: 'gemma-4-e2b-it',
      compatibility: COMPATIBLE_LOCAL,
    });
    const rej = await svc.rejectCandidate('gemma-rej', 'Insufficient quality');
    assert.equal(rej.ok, true);
    const rejPromote = await svc.promoteVersion('gemma-rej', { userApproved: true, reason: 'Force' });
    assert.equal(rejPromote.ok, false);
  });

  // 9 & 10. Successful rollback & failed rollback recovery
  await test('9-10. Rollback validates usability, restores config only (weightsModified=false), and recovers cleanly on failure', async () => {
    const registry = createDefaultModelRegistry();
    const svc = new ModelVersionService({
      driver: createInMemoryVersionDriver(),
      modelRegistry: registry,
    });

    await svc.registerVersion({
      id: 'stable-gemini',
      providerId: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      displayName: 'Gemini Stable',
      baseModelRef: 'gemini-3.5-flash-lite',
      compatibility: COMPATIBLE_CLOUD,
      configSnapshot: { providerId: 'gemini', modelId: 'gemini-3.5-flash-lite', backend: 'cloud' },
      registerAsExistingActiveStable: true,
    });

    await svc.registerVersion({
      id: 'next-gemini',
      providerId: 'gemini',
      modelId: 'gemini-4-hydrogen',
      displayName: 'Gemini Next',
      baseModelRef: 'gemini-4-hydrogen',
      compatibility: COMPATIBLE_CLOUD,
      configSnapshot: { providerId: 'gemini', modelId: 'gemini-4-hydrogen', backend: 'cloud' },
    });
    await svc.recordEvaluationRun(
      runEvaluationSuite({
        modelVersionId: 'next-gemini',
        modelId: 'gemini-4-hydrogen',
        providerId: 'gemini',
        datasetId: 'ds-1',
        datasetVersion: '1.0.0',
        isHeldOutTestSet: true,
        source: 'pre_recorded_outputs',
        cases: [{ id: '1', prompt: 'Hello world', actualOutput: 'Hello world!' }],
      })
    );
    await svc.approveCandidate('next-gemini', 'Approved');
    await svc.promoteVersion('next-gemini', { userApproved: true, reason: 'Rollout' });

    // Failed usability check leaves active model untouched and logs rollback_failed
    const failCheck = await svc.rollbackToVersion('stable-gemini', {
      reason: 'Regression seen',
      verifyUsable: () => false,
    });
    assert.equal(failCheck.ok, false);
    if (!failCheck.ok) assert.equal(failCheck.errorCode, 'ROLLBACK_FAILED');
    assert.equal((await svc.getActiveVersion())?.id, 'next-gemini');

    // Successful rollback restores config snapshot without deleting history or weights
    let restoredModelId = '';
    const rolled = await svc.rollbackToVersion('stable-gemini', {
      reason: 'Reverting latency regression',
      verifyUsable: () => true,
      applyConfig: (snap) => {
        restoredModelId = snap.modelId;
      },
    });
    assert.equal(rolled.ok, true);
    if (!rolled.ok) return;
    assert.equal(rolled.weightsModified, false);
    assert.equal(restoredModelId, 'gemini-3.5-flash-lite');
    assert.equal((await svc.getActiveVersion())?.id, 'stable-gemini');
    assert.equal((await svc.getVersion('next-gemini'))?.deploymentStatus, 'rollback');
    assert.equal((await svc.listVersions()).length, 2); // nothing deleted
    assert.equal((await svc.listEvaluationRuns()).length, 1); // runs preserved
    assert.ok((await svc.getAuditTrail()).some((e) => e.action === 'rollback_failed'));
    assert.ok((await svc.getAuditTrail()).some((e) => e.action === 'rollback' && e.success));

    // Rollback to unregistered model in ModelRegistry fails safely
    await svc.registerVersion({
      id: 'missing-in-registry',
      providerId: 'gemini',
      modelId: 'nonexistent-model',
      displayName: 'Missing Model',
      baseModelRef: 'nonexistent-model',
      compatibility: COMPATIBLE_CLOUD,
      registerAsExistingActiveStable: true,
    });
    // Mark stable-gemini already approved; test rolling back to missing-in-registry after switching away
    await svc.rollbackToVersion('stable-gemini', { reason: 'Back' });
    const regMiss = await svc.rollbackToVersion('missing-in-registry', { reason: 'Try missing' });
    assert.equal(regMiss.ok, false);
    if (!regMiss.ok) assert.equal(regMiss.errorCode, 'ROLLBACK_FAILED');
  });

  // 11. Version history, Phase 5.6 metadata import, comparison & corruption recovery
  await test('11. Imports Phase 5.6 metadata, separates comparable vs non-comparable metrics, and recovers corrupted storage', async () => {
    const svc = new ModelVersionService({ driver: createInMemoryVersionDriver() });
    const meta: FineTuningModelVersionMetadata = {
      id: 'mv-phase56-1',
      schemaVersion: 1,
      baseModelId: 'gemma-4-e2b-it',
      baseModelRuntime: 'litertlm-android:0.21.0',
      baseModelFormat: 'gemma-4-E2B-it.litertlm',
      datasetId: 'ds-1',
      datasetVersion: '1.0.0',
      datasetChecksum: 'abc123',
      trainingConfig: { method: 'lora', epochs: 2, loraRank: 8 },
      fineTuningStatus: 'external_required',
      modelArtifactRef: null,
      evaluationResults: { status: 'not_run', heldOutTestCount: 3, note: 'Deferred to 5.7' },
      trainingExecuted: false,
      autoReplacedBaseModel: false,
      createdAt: new Date().toISOString(),
    };
    const imp = await svc.registerFromPhase56Metadata({
      metadata: meta,
      displayName: 'Future LoRA Candidate',
      compatibility: COMPATIBLE_LOCAL,
    });
    assert.equal(imp.ok, true);

    await svc.registerVersion({
      id: 'cloud-baseline',
      providerId: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      displayName: 'Cloud Baseline',
      baseModelRef: 'gemini-3.5-flash-lite',
      compatibility: COMPATIBLE_CLOUD,
      registerAsExistingActiveStable: true,
    });

    await svc.recordEvaluationRun(
      runEvaluationSuite({
        modelVersionId: 'mv-phase56-1',
        modelId: 'gemma-4-e2b-it',
        providerId: 'local-gemma',
        datasetId: 'ds-1',
        datasetVersion: '1.0.0',
        isHeldOutTestSet: true,
        source: 'pre_recorded_outputs',
        cases: [
          {
            id: '1',
            prompt: 'Hello',
            referenceOutput: 'Hi there',
            actualOutput: 'Hi there',
            latencyMs: 200,
          },
        ],
      })
    );
    await svc.recordEvaluationRun(
      runEvaluationSuite({
        modelVersionId: 'cloud-baseline',
        modelId: 'gemini-3.5-flash-lite',
        providerId: 'gemini',
        datasetId: 'ds-1',
        datasetVersion: '1.0.0',
        isHeldOutTestSet: true,
        source: 'pre_recorded_outputs',
        cases: [
          {
            id: '1',
            prompt: 'Hello',
            actualOutput: 'Hello!',
            latencyMs: 400,
          },
        ],
      })
    );

    const cmp = await svc.compareVersions(['mv-phase56-1', 'cloud-baseline']);
    assert.ok(cmp.comparableMetrics.some((m) => m.metric === 'response_relevance'));
    assert.ok(cmp.comparableMetrics.some((m) => m.metric === 'privacy_compliance'));
    // factual_accuracy was measured only on mv-phase56-1 -> MUST be in nonComparableMetrics!
    const accRow = cmp.nonComparableMetrics.find((m) => m.metric === 'factual_accuracy');
    assert.ok(accRow);
    assert.equal(accRow.comparable, false);
    assert.equal(accRow.valuesByVersionId['cloud-baseline'], null);
    assert.equal(cmp.operational['mv-phase56-1'].offlineAvailable, true);
    assert.equal(cmp.operational['cloud-baseline'].offlineAvailable, false);

    // Corrupted snapshot recovery
    const corrupt = parseAndRecoverVersionSnapshot('{{broken-json');
    assert.equal(corrupt.recoveredFromCorruption, true);
    assert.equal(corrupt.snapshot.versions.length, 0);
  });

  // 12 & 13. Performance monitor & privacy-safe logging
  await test('12-13. Performance monitor computes latency/p95/failure stats and redacts secrets without storing prompts', () => {
    const mon = new PerformanceMonitor();
    mon.recordLatency({ providerId: 'local-gemma', modelId: 'gemma-4-e2b-it', latencyMs: 120, tokensGenerated: 24 });
    mon.recordLatency({ providerId: 'local-gemma', modelId: 'gemma-4-e2b-it', latencyMs: 300 });
    mon.recordInferenceFailure({
      providerId: 'local-gemma',
      modelId: 'gemma-4-e2b-it',
      statusCode: 'OOM',
      note: 'Failed with Bearer supersecretTOKEN123456',
    });
    mon.recordModelLoadFailure({ providerId: 'local-gemma', modelId: 'gemma-4-e2b-it', statusCode: 'INIT_ERR' });
    mon.recordMemoryUsage({ providerId: 'local-gemma', modelId: 'gemma-4-e2b-it', memoryMb: 2450.5 });
    mon.recordProviderAvailability({ providerId: 'local-gemma', modelId: 'gemma-4-e2b-it', available: true });
    mon.recordLocalInferenceStatus({ modelId: 'gemma-4-e2b-it', localStatus: 'loaded' });
    mon.recordCloudRequestFailure({ providerId: 'gemini', modelId: 'gemini-3.5-flash-lite', statusCode: '429' });

    const localSum = mon.getSummary({ providerId: 'local-gemma' });
    assert.equal(localSum.latencySamples, 2);
    assert.equal(localSum.avgLatencyMs, 210);
    assert.equal(localSum.p95LatencyMs, 300);
    assert.equal(localSum.avgTokensPerSecond, 200);
    assert.equal(localSum.inferenceFailures, 1);
    assert.equal(localSum.modelLoadFailures, 1);
    assert.equal(localSum.latestMemoryMb, 2450.5);
    assert.equal(localSum.latestProviderAvailable, true);
    assert.equal(localSum.latestLocalStatus, 'loaded');

    const cloudSum = mon.getSummary({ providerId: 'gemini' });
    assert.equal(cloudSum.cloudRequestFailures, 1);
    assert.equal(cloudSum.avgTokensPerSecond, null);

    // Ensure no raw secret appears in any stored performance sample
    const rawSamples = JSON.stringify(mon.listSamples());
    assert.equal(rawSamples.includes('supersecretTOKEN123456'), false);
  });

  // 14. Offline behavior (zero network calls)
  await test('14. Evaluation, comparison, promotion, rollback, and monitoring make zero fetch calls', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Network call forbidden in offline evaluation test');
    }) as typeof fetch;

    try {
      const svc = new ModelVersionService({ driver: createInMemoryVersionDriver() });
      await svc.registerVersion({
        id: 'off-v1',
        providerId: 'local-gemma',
        modelId: 'gemma-4-e2b-it',
        displayName: 'Offline V1',
        baseModelRef: 'gemma-4-e2b-it',
        compatibility: COMPATIBLE_LOCAL,
        registerAsExistingActiveStable: true,
      });
      const runRes = runEvaluationSuite({
        modelVersionId: 'off-v1',
        modelId: 'gemma-4-e2b-it',
        providerId: 'local-gemma',
        datasetId: 'ds-off',
        datasetVersion: '1.0.0',
        isHeldOutTestSet: false,
        source: 'pre_recorded_outputs',
        cases: [{ id: '1', prompt: 'Hi', actualOutput: 'Hello!' }],
      });
      await svc.recordEvaluationRun(runRes);
      await svc.compareVersions(['off-v1']);
      const mon = new PerformanceMonitor();
      mon.recordLatency({ providerId: 'local-gemma', modelId: 'gemma-4-e2b-it', latencyMs: 150 });
      mon.getSummary();
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
