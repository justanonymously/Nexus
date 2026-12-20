/**
 * NEXUS Phase 5.6 — Dataset Creation & Fine-Tuning Preparation Pipeline Tests
 *
 * Covers all 13 required verification areas:
 *  1. Dataset creation, versioning, and knowledge-layer separation (`training_dataset`)
 *  2. Feedback eligibility (positive/correction/preferred_answer/task_success vs negative/task_failure)
 *  3. User approval requirements & example approval/rejection lifecycle
 *  4. Sensitive-data filtering (secret blocking + secret/PII redaction)
 *  5. Duplicate detection
 *  6. Dataset splitting (configurable ratios, held-out test set & eval extraction)
 *  7. Reproducibility (seeded splits record exact seed)
 *  8. Data leakage prevention (grouped conversation/task splitting + verifier)
 *  9. Export & import validation (jsonl_sft, jsonl_chat, jsonl_dpo, json_archive, checksum/provenance)
 * 10. Dataset deletion (source feedback remains intact)
 * 11. Corrupted dataset recovery
 * 12. Offline operation (zero fetch calls)
 * 13. Model compatibility reporting & Phase 5.6 non-executing metadata stubs
 *
 * Run: npx tsx tests/datasetPipeline.test.ts
 */

import assert from 'node:assert/strict';

import {
  cleanAndValidateExampleText,
  evaluateDatasetCloudSharePolicy,
} from '../src/modules/dataset/datasetPrivacy.ts';
import { DatasetManagerService } from '../src/modules/dataset/datasetService.ts';
import { verifySplitLeakage } from '../src/modules/dataset/datasetSplitter.ts';
import {
  createInMemoryDatasetDriver,
  parseAndRecoverDatasetSnapshot,
} from '../src/modules/dataset/datasetStore.ts';
import {
  DATASET_SCHEMA_VERSION,
  type DatasetExampleRecord,
} from '../src/modules/dataset/datasetTypes.ts';
import { FeedbackLearningService } from '../src/modules/feedback/feedbackService.ts';
import { createInMemoryFeedbackDriver } from '../src/modules/feedback/feedbackStore.ts';
import type { FeedbackRecord } from '../src/modules/feedback/feedbackTypes.ts';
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

function makeFeedback(overrides: Partial<FeedbackRecord> & { id: string }): FeedbackRecord {
  return {
    schemaVersion: 1,
    knowledgeLayer: 'feedback_learning',
    isModelTraining: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    taskType: 'chat',
    category: 'positive',
    value: 'thumbs_up',
    qualityTags: [],
    fingerprint: `fp-${overrides.id}`,
    privacyScope: 'local-only',
    allowCloudUpload: false,
    redactedFields: [],
    ...overrides,
  };
}

async function run(): Promise<void> {
  // 1. Dataset creation & versioning
  await test('1. Dataset creation, versioning, duplicate guard, and layer separation', async () => {
    const svc = new DatasetManagerService({ driver: createInMemoryDatasetDriver() });
    const created = await svc.createDataset({
      name: 'NEXUS Assistant Core',
      version: '1.0.0',
      description: 'Curated local examples',
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;

    assert.equal(created.dataset.schemaVersion, DATASET_SCHEMA_VERSION);
    const layer: KnowledgeLayer = created.dataset.knowledgeLayer;
    assert.equal(layer, 'training_dataset');
    assert.notEqual(layer, 'feedback_learning');
    assert.equal(created.dataset.privacyScope, 'local-only');
    assert.equal(created.dataset.allowCloudUpload, false);

    // Duplicate name + version rejected
    const dup = await svc.createDataset({ name: 'nexus assistant core', version: '1.0.0' });
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.errorCode, 'DUPLICATE_DATASET');

    // New version allowed
    const v2 = await svc.createDataset({ name: 'NEXUS Assistant Core', version: '1.1.0' });
    assert.equal(v2.ok, true);
  });

  // 2. Feedback eligibility
  await test('2. Only positive, correction, preferred_answer, and task_success are eligible; provenance retained', async () => {
    const svc = new DatasetManagerService({ driver: createInMemoryDatasetDriver() });
    const dsRes = await svc.createDataset({ name: 'Eligibility', version: '1.0.0' });
    assert.equal(dsRes.ok, true);
    if (!dsRes.ok) return;

    const fbPos = makeFeedback({ id: 'fb-pos', category: 'positive', value: 'thumbs_up', conversationId: 'c1', responseId: 'r1' });
    const fbCorr = makeFeedback({ id: 'fb-corr', category: 'correction', value: 'corrected', correction: 'Use Celsius.' });
    const fbPref = makeFeedback({ id: 'fb-pref', category: 'preferred_answer', value: 'preferred', preferredAnswer: 'Concise bullet answer.' });
    const fbTaskOk = makeFeedback({ id: 'fb-ok', category: 'task_success', value: 'success', taskType: 'automation' });
    const fbNeg = makeFeedback({ id: 'fb-neg', category: 'negative', value: 'thumbs_down' });
    const fbTaskFail = makeFeedback({ id: 'fb-fail', category: 'task_failure', value: 'failure' });

    const allIds = [fbPos, fbCorr, fbPref, fbTaskOk, fbNeg, fbTaskFail].map((f) => f.id);
    const res = await svc.ingestFromFeedback(
      dsRes.dataset.id,
      [
        { feedback: fbPos, inputPrompt: 'What is 2+2?', targetOutput: '4' },
        { feedback: fbCorr, inputPrompt: 'Temp units?', rejectedOutput: 'Use Fahrenheit.' },
        { feedback: fbPref, inputPrompt: 'How to summarize?' },
        { feedback: fbTaskOk, inputPrompt: 'Turn on flashlight', targetOutput: 'Flashlight enabled.' },
        { feedback: fbNeg, inputPrompt: 'Bad answer prompt', targetOutput: 'Should skip.' },
        { feedback: fbTaskFail, inputPrompt: 'Failed task', targetOutput: 'Should skip.' },
      ],
      { userApprovedFeedbackIds: allIds }
    );

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.addedCount, 4);
    assert.equal(res.skipped.length, 2);
    assert.ok(res.skipped.every((s) => s.reasonCode === 'INELIGIBLE_CATEGORY'));
    assert.ok(res.dataset.examples.every((e) => e.sourceLayer === 'feedback_learning'));
    assert.ok(res.dataset.examples.every((e) => e.sourceFeedbackId.startsWith('fb-')));
    assert.equal(res.dataset.examples[0].sourceConversationId, 'c1');
    assert.equal(res.dataset.examples[0].sourceResponseId, 'r1');
  });

  // 3. Explicit user approval requirements
  await test('3. Never auto-includes unapproved feedback; supports example approve/reject lifecycle', async () => {
    const svc = new DatasetManagerService({ driver: createInMemoryDatasetDriver() });
    const dsRes = await svc.createDataset({ name: 'Approval', version: '1.0.0' });
    assert.equal(dsRes.ok, true);
    if (!dsRes.ok) return;

    const fb1 = makeFeedback({ id: 'fb-approved' });
    const fb2 = makeFeedback({ id: 'fb-not-approved' });

    const ing = await svc.ingestFromFeedback(
      dsRes.dataset.id,
      [
        { feedback: fb1, inputPrompt: 'Approved prompt', targetOutput: 'Approved output' },
        { feedback: fb2, inputPrompt: 'Unapproved prompt', targetOutput: 'Unapproved output' },
      ],
      { userApprovedFeedbackIds: ['fb-approved'] }
    );
    assert.equal(ing.ok, true);
    if (!ing.ok) return;
    assert.equal(ing.addedCount, 1);
    assert.equal(ing.skipped[0].reasonCode, 'APPROVAL_REQUIRED');

    // Newly ingested examples start 'pending' unless autoApproveExamples is set
    const exId = ing.dataset.examples[0].id;
    assert.equal(ing.dataset.examples[0].approvalStatus, 'pending');

    const expPending = await svc.exportDataset(dsRes.dataset.id, 'jsonl_sft');
    assert.equal(expPending.ok, false);
    if (!expPending.ok) assert.equal(expPending.errorCode, 'NO_APPROVED_EXAMPLES');

    // Approve then reject
    const app = await svc.approveExample(dsRes.dataset.id, exId);
    assert.equal(app.ok, true);
    if (app.ok) assert.equal(app.example.approvalStatus, 'approved');

    const rej = await svc.rejectExample(dsRes.dataset.id, exId);
    assert.equal(rej.ok, true);
    if (rej.ok) assert.equal(rej.example.approvalStatus, 'rejected');
  });

  // 4. Sensitive-data filtering & PII redaction
  await test('4. Rejects raw credentials/API keys and redacts inline secrets & PII', async () => {
    const blocked = cleanAndValidateExampleText('AIzaSyDummyFakeKeyValue1234567890ABCDEF', 'inputPrompt', 500);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.errorCode, 'SENSITIVE_CONTENT_BLOCKED');

    const pii = cleanAndValidateExampleText(
      'Contact jane@example.com or 555-123-4567, SSN 123-45-6789, IP 192.168.1.42, Bearer supersecretTOKEN999',
      'inputPrompt',
      500
    );
    assert.equal(pii.ok, true);
    if (pii.ok) {
      assert.equal(pii.redacted, true);
      assert.equal(pii.text.includes('jane@example.com'), false);
      assert.equal(pii.text.includes('555-123-4567'), false);
      assert.equal(pii.text.includes('123-45-6789'), false);
      assert.equal(pii.text.includes('192.168.1.42'), false);
      assert.equal(pii.text.includes('supersecretTOKEN999'), false);
      assert.ok(pii.text.includes('[REDACTED_EMAIL]'));
      assert.ok(pii.text.includes('[REDACTED_PHONE]'));
    }

    // Cloud policy keeps local-only datasets blocked without explicit authorization
    const blockedPolicy = evaluateDatasetCloudSharePolicy({
      privacyScope: 'local-only',
      allowCloudUpload: false,
    });
    assert.equal(blockedPolicy.allowed, false);
    assert.equal(blockedPolicy.requiresConsent, true);

    const authPolicy = evaluateDatasetCloudSharePolicy({
      privacyScope: 'local-only',
      allowCloudUpload: false,
      userApprovedUpload: true,
    });
    assert.equal(authPolicy.allowed, true);
  });

  // 5. Duplicate detection
  await test('5. Duplicate normalized prompt/target pairs are rejected cleanly', async () => {
    const svc = new DatasetManagerService({ driver: createInMemoryDatasetDriver() });
    const dsRes = await svc.createDataset({ name: 'Dedup', version: '1.0.0' });
    assert.equal(dsRes.ok, true);
    if (!dsRes.ok) return;

    const fb1 = makeFeedback({ id: 'fb-d1' });
    const fb2 = makeFeedback({ id: 'fb-d2' });
    const res = await svc.ingestFromFeedback(
      dsRes.dataset.id,
      [
        { feedback: fb1, inputPrompt: 'What is battery health?', targetOutput: 'Limit charge cycles.' },
        { feedback: fb2, inputPrompt: '  what is   battery health? ', targetOutput: 'limit charge cycles.' },
      ],
      { userApprovedFeedbackIds: ['fb-d1', 'fb-d2'], autoApproveExamples: true }
    );
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.addedCount, 1);
    assert.equal(res.skipped[0].reasonCode, 'DUPLICATE_EXAMPLE');
  });

  // 6 & 7 & 8. Splitting, reproducibility, held-out eval set, and leakage prevention
  await test('6-8. Splits are reproducible by seed, prevent conversation leakage, and preserve held-out test eval set', async () => {
    const driverA = createInMemoryDatasetDriver();
    const driverB = createInMemoryDatasetDriver();
    const svcA = new DatasetManagerService({ driver: driverA });
    const svcB = new DatasetManagerService({ driver: driverB });

    const dsA = await svcA.createDataset({ name: 'SplitTest', version: '1.0.0' });
    const dsB = await svcB.createDataset({ name: 'SplitTest', version: '1.0.0' });
    assert.equal(dsA.ok && dsB.ok, true);
    if (!dsA.ok || !dsB.ok) return;

    // 10 distinct conversations (two examples share conv-0 to verify group integrity!)
    const candidates = [
      {
        feedback: makeFeedback({ id: 'f0a', conversationId: 'conv-0' }),
        inputPrompt: 'Explain orbit mechanics part one',
        targetOutput: 'Gravity governs elliptical orbits.',
      },
      {
        feedback: makeFeedback({ id: 'f0b', conversationId: 'conv-0' }),
        inputPrompt: 'Explain orbit mechanics part two',
        targetOutput: 'Periapsis is the closest point.',
      },
    ];
    for (let i = 1; i <= 9; i += 1) {
      candidates.push({
        feedback: makeFeedback({ id: `f${i}`, conversationId: `conv-${i}` }),
        inputPrompt: `Distinct topic prompt number ${i}`,
        targetOutput: `Distinct verified answer number ${i}`,
      });
    }
    const ids = candidates.map((c) => c.feedback.id);

    await svcA.ingestFromFeedback(dsA.dataset.id, candidates, {
      userApprovedFeedbackIds: ids,
      autoApproveExamples: true,
    });
    await svcB.ingestFromFeedback(dsB.dataset.id, candidates, {
      userApprovedFeedbackIds: ids,
      autoApproveExamples: true,
    });

    // Invalid split config rejected
    const badRatio = await svcA.splitDataset(dsA.dataset.id, {
      trainRatio: 0.8,
      validationRatio: 0.2,
      testRatio: 0,
      seed: 42,
    });
    assert.equal(badRatio.ok, false);
    if (!badRatio.ok) assert.equal(badRatio.errorCode, 'INVALID_SPLIT_CONFIG');

    // Run reproducible split with seed 12345 on both services
    const splitA = await svcA.splitDataset(dsA.dataset.id, {
      trainRatio: 0.6,
      validationRatio: 0.2,
      testRatio: 0.2,
      seed: 12345,
    });
    const splitB = await svcB.splitDataset(dsB.dataset.id, {
      trainRatio: 0.6,
      validationRatio: 0.2,
      testRatio: 0.2,
      seed: 12345,
    });
    assert.equal(splitA.ok && splitB.ok, true);
    if (!splitA.ok || !splitB.ok) return;

    assert.equal(splitA.dataset.splitReport?.seed, 12345);
    assert.equal(splitA.dataset.splitReport?.leakageDetected, false);
    assert.ok((splitA.dataset.splitReport?.heldOutTestCount ?? 0) >= 1);

    // Same seed -> exact same split assignment per sourceFeedbackId
    const mapA = new Map(splitA.dataset.examples.map((e) => [e.sourceFeedbackId, e.split]));
    const mapB = new Map(splitB.dataset.examples.map((e) => [e.sourceFeedbackId, e.split]));
    assert.deepEqual(Array.from(mapA.entries()).sort(), Array.from(mapB.entries()).sort());

    // Both conv-0 examples MUST stay in the exact same split (zero leakage)
    assert.equal(mapA.get('f0a'), mapA.get('f0b'));

    // Held-out evaluation benchmark set contains ONLY test split examples
    const evalSet = await svcA.getEvaluationSet(dsA.dataset.id);
    assert.equal(evalSet.length, splitA.dataset.splitReport?.heldOutTestCount);
    assert.ok(evalSet.every((item) => item.heldOutOnly && item.split === 'test'));
    assert.ok(evalSet.every((item) => item.categories.length >= 1));

    // Integrity check passes
    const integrity = await svcA.validateDatasetIntegrity(dsA.dataset.id);
    assert.ok(integrity);
    assert.equal(integrity.valid, true);
    assert.equal(integrity.checksumMatch, true);
    assert.equal(integrity.leakageGroupKeys.length, 0);

    // Direct leakage verifier catches synthetic cross-split leakage
    const syntheticLeak: DatasetExampleRecord[] = [
      { ...splitA.dataset.examples[0], groupKey: 'conv-dup', sourceConversationId: 'conv-dup', split: 'train', approvalStatus: 'approved' },
      { ...splitA.dataset.examples[1], groupKey: 'conv-dup', sourceConversationId: 'conv-dup', split: 'test', approvalStatus: 'approved' },
    ];
    const leakCheck = verifySplitLeakage(syntheticLeak);
    assert.equal(leakCheck.leakageDetected, true);
    assert.ok(leakCheck.leakageGroupKeys.includes('conv-dup'));
  });

  // 9. Export & import validation
  await test('9. Exports jsonl_sft/chat/dpo/json_archive and validates imported archives & checksums', async () => {
    const svc = new DatasetManagerService({ driver: createInMemoryDatasetDriver() });
    const dsRes = await svc.createDataset({ name: 'ExportTest', version: '2.0.0' });
    assert.equal(dsRes.ok, true);
    if (!dsRes.ok) return;

    await svc.ingestFromFeedback(
      dsRes.dataset.id,
      [
        {
          feedback: makeFeedback({ id: 'fe1', category: 'correction', value: 'corrected', correction: 'Use metric units.' }),
          inputPrompt: 'Give distance in preferred units.',
          rejectedOutput: '10 miles.',
        },
        {
          feedback: makeFeedback({ id: 'fe2', category: 'positive', value: 'thumbs_up' }),
          inputPrompt: 'Say hello',
          targetOutput: 'Hello! How can I help?',
        },
      ],
      { userApprovedFeedbackIds: ['fe1', 'fe2'], autoApproveExamples: true }
    );

    const sft = await svc.exportDataset(dsRes.dataset.id, 'jsonl_sft');
    assert.equal(sft.ok, true);
    if (sft.ok) {
      assert.equal(sft.recordCount, 2);
      assert.equal(sft.externalUploadAuthorized, false);
      const firstLine = JSON.parse(sft.content.split('\n')[0]);
      assert.ok(firstLine.prompt && firstLine.completion && firstLine.provenance.sourceFeedbackId);
    }

    const chat = await svc.exportDataset(dsRes.dataset.id, 'jsonl_chat');
    assert.equal(chat.ok, true);
    if (chat.ok) {
      const firstLine = JSON.parse(chat.content.split('\n')[0]);
      assert.equal(firstLine.messages.length, 2);
    }

    const dpo = await svc.exportDataset(dsRes.dataset.id, 'jsonl_dpo');
    assert.equal(dpo.ok, true);
    if (dpo.ok) {
      assert.equal(dpo.recordCount, 1);
      const line = JSON.parse(dpo.content);
      assert.equal(line.chosen, 'Use metric units.');
      assert.equal(line.rejected, '10 miles.');
    }

    const archive = await svc.exportDataset(dsRes.dataset.id, 'json_archive');
    assert.equal(archive.ok, true);
    if (!archive.ok) return;

    // Valid import succeeds and resets privacy to local-only
    const imp = await svc.importDatasetArchive(archive.content);
    assert.equal(imp.ok, true);
    if (imp.ok) {
      assert.equal(imp.dataset.examples.length, 2);
      assert.equal(imp.dataset.privacyScope, 'local-only');
      assert.equal(imp.dataset.allowCloudUpload, false);
    }

    // Tampered checksum rejected
    const tampered = JSON.parse(archive.content);
    tampered.checksum = '00000000';
    const badCheck = await svc.importDatasetArchive(JSON.stringify(tampered));
    assert.equal(badCheck.ok, false);
    if (!badCheck.ok) assert.equal(badCheck.errorCode, 'CHECKSUM_MISMATCH');

    // Malformed JSON rejected
    const badJson = await svc.importDatasetArchive('{bad json');
    assert.equal(badJson.ok, false);
    if (!badJson.ok) assert.equal(badJson.errorCode, 'INVALID_ARCHIVE');

    // Missing provenance rejected
    const noProv = JSON.parse(archive.content);
    delete noProv.checksum;
    noProv.dataset.examples[0].sourceFeedbackId = '';
    const badProv = await svc.importDatasetArchive(JSON.stringify(noProv));
    assert.equal(badProv.ok, false);
    if (!badProv.ok) assert.equal(badProv.errorCode, 'MISSING_PROVENANCE');
  });

  // 10. Dataset deletion does not delete source feedback
  await test('10. Deleting a dataset preserves source feedback records intact', async () => {
    const fbSvc = new FeedbackLearningService({ driver: createInMemoryFeedbackDriver() });
    const fbRes = await fbSvc.recordFeedback({
      responseId: 'r-src',
      category: 'positive',
      value: 'thumbs_up',
    });
    assert.equal(fbRes.ok, true);
    if (!fbRes.ok) return;

    const dsSvc = new DatasetManagerService({ driver: createInMemoryDatasetDriver() });
    const dsRes = await dsSvc.createDataset({ name: 'Disposable', version: '1.0.0' });
    assert.equal(dsRes.ok, true);
    if (!dsRes.ok) return;

    await dsSvc.ingestFromFeedback(
      dsRes.dataset.id,
      [{ feedback: fbRes.record, inputPrompt: 'Hello', targetOutput: 'Hi' }],
      { userApprovedFeedbackIds: [fbRes.record.id], autoApproveExamples: true }
    );

    const del = await dsSvc.deleteDataset(dsRes.dataset.id);
    assert.equal(del.removed, true);
    assert.equal(await dsSvc.getDataset(dsRes.dataset.id), null);
    // Source feedback MUST still exist!
    assert.ok(await fbSvc.getFeedback(fbRes.record.id));
  });

  // 11. Corrupted dataset recovery
  await test('11. Corrupted snapshots recover cleanly and drop invalid examples while enforcing local-only privacy', async () => {
    const corruptDriver = createInMemoryDatasetDriver();
    await corruptDriver.save('{{{invalid-json');
    const svc = new DatasetManagerService({ driver: corruptDriver });
    const st = await svc.init();
    assert.equal(st.recoveredFromCorruption, true);
    assert.equal(st.datasetCount, 0);

    const partial = parseAndRecoverDatasetSnapshot(
      JSON.stringify({
        schemaVersion: 1,
        datasets: [
          {
            id: 'ds-1',
            version: '1.0.0',
            name: 'Recovered',
            privacyScope: 'local-only',
            allowCloudUpload: true,
            examples: [
              { invalid: true },
              {
                id: 'ex-1',
                sourceFeedbackId: 'fb-1',
                groupKey: 'g1',
                kind: 'positive',
                inputPrompt: 'Prompt',
                targetOutput: 'Answer',
                contentHash: 'abcd',
                approvalStatus: 'approved',
                privacyScope: 'local-only',
                allowCloudUpload: true,
              },
            ],
          },
        ],
        modelVersions: [],
      })
    );
    assert.equal(partial.recoveredFromCorruption, false);
    assert.equal(partial.droppedEntries, 1);
    assert.equal(partial.snapshot.datasets[0].allowCloudUpload, false);
    assert.equal(partial.snapshot.datasets[0].examples.length, 1);
    assert.equal(partial.snapshot.datasets[0].examples[0].allowCloudUpload, false);
  });

  // 12. Offline operation (zero fetch calls)
  await test('12. Entire dataset preparation, split, validate, export, and delete flow makes zero fetch calls', async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Network call forbidden in offline dataset test');
    }) as typeof fetch;

    try {
      const svc = new DatasetManagerService({ driver: createInMemoryDatasetDriver() });
      const ds = await svc.createDataset({ name: 'Offline', version: '1.0.0' });
      assert.equal(ds.ok, true);
      if (!ds.ok) return;

      await svc.ingestFromFeedback(
        ds.dataset.id,
        [
          { feedback: makeFeedback({ id: 'o1', conversationId: 'c1' }), inputPrompt: 'Q1', targetOutput: 'A1' },
          { feedback: makeFeedback({ id: 'o2', conversationId: 'c2' }), inputPrompt: 'Q2', targetOutput: 'A2' },
        ],
        { userApprovedFeedbackIds: ['o1', 'o2'], autoApproveExamples: true }
      );
      await svc.splitDataset(ds.dataset.id);
      await svc.getDatasetStats(ds.dataset.id);
      await svc.validateDatasetIntegrity(ds.dataset.id);
      await svc.exportDataset(ds.dataset.id, 'jsonl_sft');
      await svc.deleteDataset(ds.dataset.id);
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // 13. Model compatibility reporting & non-executing metadata stubs
  await test('13. Compatibility report honestly confirms LiteRT-LM lacks training and metadata stubs never execute training', async () => {
    const svc = new DatasetManagerService({ driver: createInMemoryDatasetDriver() });
    const report = svc.getCompatibilityReport();
    assert.equal(report.onDeviceFineTuningSupported, false);
    assert.equal(report.litertLmSupportsTraining, false);
    assert.equal(report.trainingExecutedInPhase56, false);
    assert.equal(report.baseWeightsModified, false);
    assert.equal(report.stages.length, 4);
    assert.equal(report.stages.find((s) => s.stage === 'dataset_preparation')?.supportedOnDevice, true);
    assert.equal(report.stages.find((s) => s.stage === 'model_fine_tuning')?.supportedOnDevice, false);
    assert.equal(report.stages.find((s) => s.stage === 'model_conversion')?.supportedOnDevice, false);
    assert.equal(report.stages.find((s) => s.stage === 'on_device_inference')?.supportedOnDevice, true);

    const ds = await svc.createDataset({ name: 'MetaTest', version: '1.0.0' });
    assert.equal(ds.ok, true);
    if (!ds.ok) return;

    const mv = await svc.createModelVersionMetadata(ds.dataset.id, {
      method: 'qlora',
      epochs: 2,
      loraRank: 8,
    });
    assert.equal(mv.ok, true);
    if (!mv.ok) return;
    assert.equal(mv.metadata.fineTuningStatus, 'external_required');
    assert.equal(mv.metadata.modelArtifactRef, null);
    assert.equal(mv.metadata.trainingExecuted, false);
    assert.equal(mv.metadata.autoReplacedBaseModel, false);
    assert.equal(mv.metadata.evaluationResults.status, 'not_run');
    assert.equal(mv.metadata.datasetChecksum, ds.dataset.checksum);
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
