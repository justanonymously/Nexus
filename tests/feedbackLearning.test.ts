/**
 * NEXUS Phase 5.5 — Feedback-Based Learning System Tests
 *
 * Covers all 12 required verification areas:
 *  1. Feedback creation & persistence across reload
 *  2. Positive & negative feedback with provider/model/reference metadata
 *  3. Correction records, preferred answers, and task outcomes
 *  4. Duplicate feedback prevention
 *  5. Preference extraction (repeated evidence required; single negative != preference; contradicting signals; clusters)
 *  6. Preference approval, rejection preservation, superseding, and revocation
 *  7. Privacy enforcement (local-only default, secret redaction/blocking, cloud gate, zero private logs)
 *  8. Deletion & cascading recommendation cleanup
 *  9. Disabled learning mode
 * 10. Invalid & incomplete feedback rejection + max limits
 * 11. Offline operation (zero fetch calls)
 * 12. Recovery from corrupted storage & layer separation (`feedback_learning`, `isModelTraining: false`)
 *
 * Run: npx tsx tests/feedbackLearning.test.ts
 */

import assert from 'node:assert/strict';

import {
  evaluateFeedbackCloudSharePolicy,
  FeedbackLearningService,
} from '../src/modules/feedback/feedbackService.ts';
import {
  createInMemoryFeedbackDriver,
  parseAndRecoverFeedbackSnapshot,
} from '../src/modules/feedback/feedbackStore.ts';
import {
  FEEDBACK_SCHEMA_VERSION,
  type FeedbackStorageLimits,
} from '../src/modules/feedback/feedbackTypes.ts';
import { MIN_EVIDENCE_FOR_PREFERENCE } from '../src/modules/feedback/learningEngine.ts';
import type { KnowledgeLayer } from '../src/modules/rag/ragTypes.ts';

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
  // 1. Creation & persistence across service reload
  await test('1. Feedback creation persists across fresh service instance on shared driver', async () => {
    const driver = createInMemoryFeedbackDriver();
    const svc1 = new FeedbackLearningService({ driver });
    const created = await svc1.recordFeedback({
      conversationId: 'conv-1',
      responseId: 'resp-1',
      taskType: 'chat',
      category: 'positive',
      value: 'thumbs_up',
      qualityTags: ['helpful', 'accurate'],
      explanation: 'Clear and direct answer.',
      providerId: 'local-gemma',
      modelId: 'gemma-4-e2b-it',
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    assert.equal(created.record.schemaVersion, FEEDBACK_SCHEMA_VERSION);
    assert.equal(created.record.knowledgeLayer, 'feedback_learning');
    assert.equal(created.record.isModelTraining, false);
    assert.equal(created.record.privacyScope, 'local-only');
    assert.equal(created.record.allowCloudUpload, false);

    // Reload from same driver
    const svc2 = new FeedbackLearningService({ driver });
    const loaded = await svc2.getFeedback(created.record.id);
    assert.ok(loaded);
    assert.equal(loaded.conversationId, 'conv-1');
    assert.equal(loaded.responseId, 'resp-1');
    assert.equal(loaded.providerId, 'local-gemma');
    assert.equal(loaded.modelId, 'gemma-4-e2b-it');
    assert.equal(loaded.value, 'thumbs_up');
  });

  // 2. Positive & negative feedback + filtering
  await test('2. Positive and negative feedback support filtering by category, provider, task, and privacy', async () => {
    const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });
    await svc.recordFeedback({
      conversationId: 'c1',
      responseId: 'r1',
      category: 'positive',
      value: 1,
      providerId: 'gemini',
      taskType: 'coding',
    });
    await svc.recordFeedback({
      conversationId: 'c1',
      responseId: 'r2',
      category: 'negative',
      value: -1,
      qualityTags: ['too_verbose'],
      providerId: 'local-gemma',
      taskType: 'summary',
      explanation: 'Response was overly long.',
    });

    const positives = await svc.listFeedback({ categories: ['positive'] });
    assert.equal(positives.length, 1);
    assert.equal(positives[0].providerId, 'gemini');

    const localOnly = await svc.listFeedback({ providerId: 'local-gemma' });
    assert.equal(localOnly.length, 1);
    assert.equal(localOnly[0].category, 'negative');

    const summaryTask = await svc.listFeedback({ taskType: 'summary' });
    assert.equal(summaryTask.length, 1);
  });

  // 3. Correction records, preferred answers & task outcomes
  await test('3. Supports correction, preferred_answer, task_success, and task_failure records', async () => {
    const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });

    const corr = await svc.recordFeedback({
      responseId: 'r-corr',
      category: 'correction',
      value: 'corrected',
      correction: 'Use metric Celsius units instead of Fahrenheit.',
      providerId: 'local-gemma',
    });
    assert.equal(corr.ok, true);

    const pref = await svc.recordFeedback({
      responseId: 'r-pref',
      category: 'preferred_answer',
      value: 'preferred',
      preferredAnswer: 'Short bullet list with exact commands first.',
      providerId: 'gemini',
    });
    assert.equal(pref.ok, true);

    const succ = await svc.recordFeedback({
      responseId: 'r-ok',
      category: 'task_success',
      value: 'success',
      taskType: 'automation',
      providerId: 'local-gemma',
    });
    const fail = await svc.recordFeedback({
      responseId: 'r-fail',
      category: 'task_failure',
      value: 'failure',
      taskType: 'automation',
      qualityTags: ['tool_failure'],
      providerId: 'gemini',
    });
    assert.equal(succ.ok && fail.ok, true);

    const analysis = await svc.analyzeAndRecommend();
    assert.equal(analysis.isModelTraining, false);
    const autoOutcome = analysis.taskOutcomes.find((o) => o.taskType === 'automation');
    assert.ok(autoOutcome);
    assert.equal(autoOutcome.total, 2);
    assert.equal(autoOutcome.successCount, 1);
    assert.equal(autoOutcome.failureCount, 1);
    assert.equal(autoOutcome.successRate, 0.5);
    assert.equal(autoOutcome.byProvider['local-gemma'].success, 1);
    assert.equal(autoOutcome.byProvider['gemini'].failure, 1);
  });

  // 4. Duplicate feedback detection
  await test('4. Duplicate feedback is rejected with DUPLICATE_FEEDBACK and existingFeedbackId', async () => {
    const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });
    const first = await svc.recordFeedback({
      conversationId: 'c-dup',
      responseId: 'r-dup',
      category: 'negative',
      value: 'thumbs_down',
      explanation: 'Too long for quick check.',
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const dup = await svc.recordFeedback({
      conversationId: 'c-dup',
      responseId: 'r-dup',
      category: 'negative',
      value: 'thumbs_down',
      explanation: '  too long for quick check.  ',
    });
    assert.equal(dup.ok, false);
    if (!dup.ok) {
      assert.equal(dup.errorCode, 'DUPLICATE_FEEDBACK');
      assert.equal(dup.existingFeedbackId, first.record.id);
    }
  });

  // 5. Preference extraction (repeated evidence, single negative ignored, contradiction check, correction clusters, task patterns)
  await test('5. Learning engine requires repeated evidence and never turns one negative rating into a preference', async () => {
    const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });
    assert.equal(MIN_EVIDENCE_FOR_PREFERENCE, 2);

    // Single negative rating must NOT produce a preference recommendation
    await svc.recordFeedback({
      responseId: 'r1',
      category: 'negative',
      value: 'thumbs_down',
      qualityTags: ['too_verbose'],
      providerId: 'local-gemma',
    });
    const afterOne = await svc.analyzeAndRecommend();
    assert.equal(afterOne.recommendations.length, 0);
    const singleIssue = afterOne.recurringIssues.find((i) => i.tag === 'too_verbose');
    assert.ok(singleIssue);
    assert.equal(singleIssue.isRecurring, false);

    // Second matching feedback crosses threshold -> pending recommendation with evidence
    await svc.recordFeedback({
      responseId: 'r2',
      category: 'negative',
      value: 'thumbs_down',
      qualityTags: ['too_verbose'],
      providerId: 'gemini',
    });
    const afterTwo = await svc.analyzeAndRecommend();
    const verbRec = afterTwo.recommendations.find((r) => r.key === 'response_verbosity');
    assert.ok(verbRec);
    assert.equal(verbRec.status, 'pending');
    assert.equal(verbRec.proposedValue, 'short');
    assert.equal(verbRec.evidenceCount, 2);
    assert.equal(verbRec.supportingFeedbackIds.length, 2);
    assert.equal(verbRec.isModelTraining, false);
    assert.match(verbRec.evidenceSummary, /too_verbose/);
    assert.equal(verbRec.providerBreakdown['local-gemma'], 1);
    assert.equal(verbRec.providerBreakdown['gemini'], 1);

    // Two contradicting too_brief signals suppress ambiguous verbosity preference
    await svc.recordFeedback({
      responseId: 'r3',
      category: 'negative',
      value: 'thumbs_down',
      qualityTags: ['too_brief'],
    });
    await svc.recordFeedback({
      responseId: 'r4',
      category: 'negative',
      value: 'thumbs_down',
      qualityTags: ['too_brief'],
    });
    const balanced = await svc.analyzeAndRecommend();
    assert.equal(balanced.recommendations.some((r) => r.key === 'response_verbosity'), false);

    // Repeated similar corrections cluster into a pending recommendation
    await svc.recordFeedback({
      responseId: 'rc1',
      category: 'correction',
      value: 'corrected',
      correction: 'Always report temperatures in Celsius metric units.',
    });
    await svc.recordFeedback({
      responseId: 'rc2',
      category: 'correction',
      value: 'corrected',
      correction: 'Report temperatures in Celsius metric units please.',
    });
    // Repeated task failures produce a task_pattern recommendation
    await svc.recordFeedback({
      responseId: 'tf1',
      category: 'task_failure',
      value: 'failure',
      taskType: 'planning',
    });
    await svc.recordFeedback({
      responseId: 'tf2',
      category: 'task_failure',
      value: 'failure',
      taskType: 'planning',
    });

    const enriched = await svc.analyzeAndRecommend();
    assert.ok(enriched.recommendations.some((r) => r.key.startsWith('custom_correction:')));
    assert.ok(enriched.recommendations.some((r) => r.kind === 'task_pattern' && r.key === 'task_reliability:planning'));
  });

  // 6. Preference approval, rejection preservation, superseding, and revocation
  await test('6. Approval workflow activates only approved preferences, preserves rejections, and supports revocation', async () => {
    const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });

    await svc.recordFeedback({ responseId: 'v1', category: 'negative', value: 'thumbs_down', qualityTags: ['too_verbose'] });
    await svc.recordFeedback({ responseId: 'v2', category: 'negative', value: 'thumbs_down', qualityTags: ['too_verbose'] });
    await svc.recordFeedback({ responseId: 't1', category: 'negative', value: 'thumbs_down', qualityTags: ['tone_mismatch'] });
    await svc.recordFeedback({ responseId: 't2', category: 'negative', value: 'thumbs_down', qualityTags: ['tone_mismatch'] });

    const analysis = await svc.analyzeAndRecommend();
    const verbRec = analysis.recommendations.find((r) => r.key === 'response_verbosity')!;
    const toneRec = analysis.recommendations.find((r) => r.key === 'response_tone')!;
    assert.ok(verbRec && toneRec);

    // Pending recommendations are NOT injected into context before approval
    assert.equal(await svc.getApprovedPreferencesContext(), '');

    // Reject tone recommendation -> stays rejected across re-analysis
    const rej = await svc.rejectRecommendation(toneRec.id);
    assert.equal(rej.ok, true);
    const reRun = await svc.analyzeAndRecommend();
    assert.equal(reRun.recommendations.find((r) => r.id === toneRec.id)?.status, 'rejected');
    assert.equal((await svc.listApprovedPreferences()).length, 0);

    // Approve verbosity recommendation -> becomes active preference
    const app = await svc.approveRecommendation(verbRec.id);
    assert.equal(app.ok, true);
    if (!app.ok) return;
    assert.equal(app.recommendation.status, 'approved');
    assert.equal(app.preference.active, true);
    assert.equal(app.preference.value, 'short');
    assert.equal(app.preference.isModelTraining, false);

    const ctx = await svc.getApprovedPreferencesContext();
    assert.ok(ctx.includes('response_verbosity: short'));
    assert.ok(ctx.includes('model_training="false"'));
    assert.equal(ctx.includes('response_tone'), false);

    // Revoking deactivates preference and clears context
    const rev = await svc.revokePreference(app.preference.id);
    assert.equal(rev.removed, true);
    assert.equal((await svc.listApprovedPreferences(true)).length, 0);
    assert.equal(await svc.getApprovedPreferencesContext(), '');
  });

  // 7. Privacy enforcement, secret redaction/blocking, cloud gate & zero private logs
  await test('7. Privacy defaults to local-only, redacts/blocks secrets, gates cloud uploads, and never logs private text', async () => {
    const secretMarker = 'PRIVATE_FEEDBACK_NOTE_884422';
    const logged: string[] = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;
    const capture = (...args: unknown[]) => logged.push(args.map(String).join(' '));
    console.log = capture;
    console.warn = capture;
    console.error = capture;

    try {
      const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });

      // Pure raw API key submission is blocked outright
      const blockedKey = await svc.recordFeedback({
        responseId: 'r-key',
        category: 'negative',
        value: 'thumbs_down',
        explanation: 'AIzaSyDummyFakeKeyValue1234567890ABCDEF',
      });
      assert.equal(blockedKey.ok, false);
      if (!blockedKey.ok) assert.equal(blockedKey.errorCode, 'SENSITIVE_CONTENT_BLOCKED');

      // Mixed explanation with inline secret is redacted before persistence
      const inlineRedacted = await svc.recordFeedback({
        responseId: 'r-mix',
        category: 'negative',
        value: 'thumbs_down',
        explanation: `Note ${secretMarker} failed with Bearer supersecretTOKEN123456`,
        privacyScope: 'local-only',
        allowCloudUpload: true, // must be forced false!
      });
      assert.equal(inlineRedacted.ok, true);
      if (!inlineRedacted.ok) return;
      assert.equal(inlineRedacted.record.allowCloudUpload, false);
      assert.equal(inlineRedacted.record.explanation?.includes('supersecretTOKEN123456'), false);
      assert.deepEqual(inlineRedacted.record.redactedFields, ['explanation']);

      const authorized = await svc.recordFeedback({
        responseId: 'r-cloud-ok',
        category: 'positive',
        value: 'thumbs_up',
        privacyScope: 'cloud-authorized',
        allowCloudUpload: true,
      });
      assert.equal(authorized.ok, true);
      if (!authorized.ok) return;

      const records = [inlineRedacted.record, authorized.record];

      // Local Gemma keeps everything on-device
      const localPolicy = evaluateFeedbackCloudSharePolicy({
        routingProvider: 'local-gemma',
        records,
      });
      assert.equal(localPolicy.requiresConsent, false);
      assert.equal(localPolicy.blockedFeedbackIds.length, 0);

      // Cloud Gemini blocks local-only feedback without explicit authorization
      const cloudPolicy = evaluateFeedbackCloudSharePolicy({
        routingProvider: 'gemini',
        records,
      });
      assert.equal(cloudPolicy.requiresConsent, true);
      assert.deepEqual(cloudPolicy.allowedFeedbackIds, [authorized.record.id]);
      assert.deepEqual(cloudPolicy.blockedFeedbackIds, [inlineRedacted.record.id]);

      // Explicit per-record approval unlocks upload
      const approvedPolicy = evaluateFeedbackCloudSharePolicy({
        routingProvider: 'gemini',
        records,
        userApprovedFeedbackIds: [inlineRedacted.record.id],
      });
      assert.equal(approvedPolicy.requiresConsent, false);
      assert.equal(approvedPolicy.allowedFeedbackIds.length, 2);

      // Null provider keeps everything local
      const nullPolicy = evaluateFeedbackCloudSharePolicy({
        routingProvider: null,
        records,
      });
      assert.equal(nullPolicy.requiresConsent, true);
      assert.equal(nullPolicy.allowedFeedbackIds.length, 0);

      // Updating privacy propagates
      const toggled = await svc.setFeedbackPrivacy(inlineRedacted.record.id, 'cloud-authorized', true);
      assert.equal(toggled?.allowCloudUpload, true);
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
    }

    assert.equal(logged.some((l) => l.includes(secretMarker)), false);
  });

  // 8. Deletion & recommendation cleanup
  await test('8. Deleting feedback records removes stale pending recommendations and supports clearAll', async () => {
    const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });
    const a = await svc.recordFeedback({ responseId: 'd1', category: 'negative', value: 'thumbs_down', qualityTags: ['off_topic'] });
    const b = await svc.recordFeedback({ responseId: 'd2', category: 'negative', value: 'thumbs_down', qualityTags: ['off_topic'] });
    assert.equal(a.ok && b.ok, true);
    if (!a.ok || !b.ok) return;

    await svc.analyzeAndRecommend();
    assert.equal((await svc.listRecommendations('pending')).length, 1);

    const del = await svc.deleteFeedback(a.record.id);
    assert.equal(del.removed, true);
    assert.equal((await svc.listFeedback()).length, 1);
    // Dropping below min evidence removes the pending recommendation cleanly
    assert.equal((await svc.listRecommendations('pending')).length, 0);

    const delMissing = await svc.deleteFeedback('unknown-id');
    assert.equal(delMissing.removed, false);

    await svc.clearAll();
    const status = await svc.getStatus();
    assert.equal(status.storage.recordCount, 0);
    assert.equal(status.storage.recommendationCount, 0);
  });

  // 9. Disabled learning mode
  await test('9. Disabled learning mode blocks recording, recommendation generation, and approvals while allowing inspection/deletion', async () => {
    const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });
    const initial = await svc.recordFeedback({
      responseId: 'pre-off-1',
      category: 'negative',
      value: 'thumbs_down',
      qualityTags: ['too_verbose'],
    });
    assert.equal(initial.ok, true);
    if (!initial.ok) return;

    await svc.setEnabled(false);
    const status = await svc.getStatus();
    assert.equal(status.enabled, false);

    const blocked = await svc.recordFeedback({
      responseId: 'while-off',
      category: 'positive',
      value: 'thumbs_up',
    });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.errorCode, 'LEARNING_DISABLED');

    const analysis = await svc.analyzeAndRecommend();
    assert.equal(analysis.learningEnabled, false);
    assert.equal(await svc.getApprovedPreferencesContext(), '');

    // User can still inspect and delete existing feedback when disabled
    assert.equal((await svc.listFeedback()).length, 1);
    const del = await svc.deleteFeedback(initial.record.id);
    assert.equal(del.removed, true);
  });

  // 10. Invalid & incomplete feedback + storage limits
  await test('10. Rejects invalid categories, mismatched values, missing corrections/preferred answers, oversized text, and max records', async () => {
    const tightLimits: FeedbackStorageLimits = {
      maxRecords: 1,
      maxRecommendations: 10,
      maxApprovedPreferences: 10,
      maxTextLength: 40,
    };
    const svc = new FeedbackLearningService({
      driver: createInMemoryFeedbackDriver(),
      limits: tightLimits,
    });

    const badCat = await svc.recordFeedback({
      category: 'not_real' as never,
      value: 'thumbs_up',
    });
    assert.equal(badCat.ok, false);
    if (!badCat.ok) assert.equal(badCat.errorCode, 'INVALID_CATEGORY');

    const mismatch = await svc.recordFeedback({
      category: 'positive',
      value: 'thumbs_down',
    });
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.errorCode, 'VALUE_CATEGORY_MISMATCH');

    const noCorr = await svc.recordFeedback({
      category: 'correction',
      value: 'corrected',
      correction: '   ',
    });
    assert.equal(noCorr.ok, false);
    if (!noCorr.ok) assert.equal(noCorr.errorCode, 'MISSING_CORRECTION');

    const noPref = await svc.recordFeedback({
      category: 'preferred_answer',
      value: 'preferred',
    });
    assert.equal(noPref.ok, false);
    if (!noPref.ok) assert.equal(noPref.errorCode, 'MISSING_PREFERRED_ANSWER');

    const tooLong = await svc.recordFeedback({
      category: 'negative',
      value: 'thumbs_down',
      explanation: 'x'.repeat(100),
    });
    assert.equal(tooLong.ok, false);
    if (!tooLong.ok) assert.equal(tooLong.errorCode, 'TEXT_TOO_LONG');

    const first = await svc.recordFeedback({ category: 'positive', value: 'thumbs_up' });
    assert.equal(first.ok, true);
    const overCap = await svc.recordFeedback({ category: 'negative', value: 'thumbs_down' });
    assert.equal(overCap.ok, false);
    if (!overCap.ok) assert.equal(overCap.errorCode, 'MAX_RECORDS_REACHED');
  });

  // 11. Offline operation (zero fetch calls)
  await test('11. Full feedback collection, analysis, approval, and deletion lifecycle makes zero fetch calls', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Network call forbidden in offline feedback test');
    }) as typeof fetch;

    try {
      const svc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });
      const r1 = await svc.recordFeedback({
        responseId: 'off-1',
        category: 'negative',
        value: 'thumbs_down',
        qualityTags: ['incomplete_steps'],
      });
      const r2 = await svc.recordFeedback({
        responseId: 'off-2',
        category: 'negative',
        value: 'thumbs_down',
        qualityTags: ['incomplete_steps'],
      });
      assert.equal(r1.ok && r2.ok, true);
      const analysis = await svc.analyzeAndRecommend();
      assert.ok(analysis.recommendations.length >= 1);
      await svc.approveRecommendation(analysis.recommendations[0].id);
      await svc.getApprovedPreferencesContext();
      if (r1.ok) await svc.deleteFeedback(r1.record.id);
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // 12. Recovery from corrupted storage & strict knowledge-layer separation
  await test('12. Corrupted snapshots recover cleanly, invalid entries drop safely, and layer separation holds', async () => {
    const corruptDriver = createInMemoryFeedbackDriver();
    await corruptDriver.save('{{{not valid json');
    const svc = new FeedbackLearningService({ driver: corruptDriver });
    const status = await svc.init();
    assert.equal(status.recoveredFromCorruption, true);
    assert.equal(status.storage.recordCount, 0);

    const layer: KnowledgeLayer = status.knowledgeLayer;
    assert.equal(layer, 'feedback_learning');
    assert.notEqual(layer, 'rag_document');
    assert.notEqual(layer, 'conversation');
    assert.notEqual(layer, 'memory_vault');
    assert.equal(status.isModelTraining, false);

    // Partial corruption drops bad record while normalizing valid record privacy
    const partial = parseAndRecoverFeedbackSnapshot(
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        records: [
          { bad: true },
          {
            id: 'ok-1',
            createdAt: '2026-01-01T00:00:00.000Z',
            fingerprint: 'abcd1234',
            category: 'positive',
            value: 'thumbs_up',
            privacyScope: 'local-only',
            allowCloudUpload: true, // must be reset to false!
          },
        ],
        recommendations: [{ invalid: true }],
        approvedPreferences: [],
      })
    );
    assert.equal(partial.recoveredFromCorruption, false);
    assert.equal(partial.droppedEntries, 2);
    assert.equal(partial.snapshot.records.length, 1);
    assert.equal(partial.snapshot.records[0].allowCloudUpload, false);
    assert.equal(partial.snapshot.records[0].isModelTraining, false);
    assert.equal(partial.snapshot.records[0].knowledgeLayer, 'feedback_learning');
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
