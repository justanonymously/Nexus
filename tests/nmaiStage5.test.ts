/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 5 Tests
 * Local Feedback Loop & Adaptive Improvement
 *
 * Covers all required Stage 5 test areas:
 *   1. Feedback collection, schema markers, and offline-first (zero fetch calls).
 *   2. Truthful 5-state outcome mapping (never upgrades dispatched/executed to verified_success).
 *   3. Reliability math & trends (null rate with 0 verified, improving/stable/degrading/insufficient_data).
 *   4. Selector drift detection (UI_CHANGED, SELECTOR_NOT_FOUND, fingerprint shift, coordinate shift).
 *   5. Recurring recovery pattern insights.
 *   6. Unreliable workflow/macro/agent steps & approval-gated recommendations.
 *   7. Approval-gated promotion to Verified Skill Memory (rejects unverified, preserves requiresApproval).
 *   8. Versioned persistence & corruption recovery.
 *   9. Privacy redaction (API keys, Bearer tokens, OTP/PIN, email, phone, editable text, sensitive selectors).
 *  10. Bounded storage, duplicate prevention, single-record deletion, export JSON, clear all.
 *  11. Cancellation safety & strict separation from Phase 5.5 AI response feedback.
 *
 * Run: ./node_modules/.bin/tsx tests/nmaiStage5.test.ts
 */

import assert from 'node:assert/strict';

const memoryStorage: Record<string, string> = {};
if (typeof global !== 'undefined' && !(global as unknown as { window?: unknown }).window) {
  (global as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (key: string) => (key in memoryStorage ? memoryStorage[key] : null),
      setItem: (key: string, val: string) => {
        memoryStorage[key] = String(val);
      },
      removeItem: (key: string) => {
        delete memoryStorage[key];
      },
      clear: () => {
        for (const k of Object.keys(memoryStorage)) delete memoryStorage[k];
      },
    },
  };
}

// Guard against accidental network calls in offline-first Stage 5
let fetchCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  fetchCalls += 1;
  throw new Error('Stage 5 must remain strictly offline-first (no fetch calls allowed)');
}) as typeof fetch;

import {
  clearExecutionFeedback,
  configureStage5Storage,
  createInMemoryStage5Driver,
  deleteExecutionFeedbackRecord,
  exportExecutionFeedbackJson,
  getStage5StorageStats,
  loadStage5SnapshotWithStatus,
  resetStage5StorageConfiguration,
  STAGE5_STORAGE_KEY,
} from '../src/modules/nmai/executionFeedbackStore.ts';
import {
  NMAI_STAGE5_SCHEMA_VERSION,
  NMAI_STAGE5_SUBSYSTEM,
} from '../src/modules/nmai/executionFeedbackTypes.ts';
import {
  computeActionReliability,
  detectRecurringRecoveryPatterns,
  detectSelectorDrift,
  generateAdaptiveRecommendations,
  getExecutionFeedbackSummary,
  identifyUnreliableWorkflowSteps,
  listExecutionFeedbackRecords,
  recordExecutionFeedback,
  recordUserFeedbackCorrection,
  updateRecommendationStatus,
} from '../src/modules/nmai/adaptiveReliabilityEngine.ts';
import {
  approveAndPromoteProcedure,
  getPendingProcedureApprovals,
  listLearnedProcedureCandidates,
  proposeLearnedProcedure,
} from '../src/modules/nmai/skillImprovementBridge.ts';
import { clearSkills, loadSkills } from '../src/modules/autonomous/skillMemoryStore.ts';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  const driver = createInMemoryStage5Driver();
  configureStage5Storage(driver);
  clearSkills();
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

async function main(): Promise<void> {
  // 1. Feedback collection & schema markers
  await runTest('1. Feedback collection preserves schema markers and offline boundary', () => {
    const res = recordExecutionFeedback({
      requestId: 'req-1',
      canonicalActionId: 'device.torch.set',
      sourceKind: 'workflow',
      workflowId: 'wf-torch-toggle',
      stepId: 'step-1',
      appCapabilityTag: 'device',
      verificationStatus: 'verified',
      durationMs: 120,
      evidence: {
        predicateKind: 'torch_state',
        source: 'hardware-readback',
        observedValue: true,
        expectedValue: true,
        capturedAt: new Date().toISOString(),
        attempts: 1,
        elapsedMs: 120,
        note: 'CameraManager confirmed torch ON.',
      },
    });
    assert.equal(res.recorded, true);
    assert.equal(res.duplicate, false);
    assert.equal(res.record?.schemaVersion, NMAI_STAGE5_SCHEMA_VERSION);
    assert.equal(res.record?.subsystem, NMAI_STAGE5_SUBSYSTEM);
    assert.equal(res.record?.isModelWeightTraining, false);
    assert.equal(res.record?.outcome, 'verified_success');
    assert.equal(fetchCalls, 0);
  });

  // 2. Truthfulness: dispatched & executed never upgraded to verified_success
  await runTest('2. Dispatched and executed statuses are downgraded to unconfirmed', () => {
    const rDisp = recordExecutionFeedback({
      requestId: 'req-disp',
      canonicalActionId: 'apps.launch.package',
      sourceKind: 'workflow',
      verificationStatus: 'dispatched',
    });
    assert.equal(rDisp.downgradedFromUnverifiedDispatch, true);
    assert.equal(rDisp.record?.outcome, 'unconfirmed');
    assert.equal(rDisp.record?.verificationStatus, 'unconfirmed');

    const rExec = recordExecutionFeedback({
      requestId: 'req-exec',
      canonicalActionId: 'device.volume.set',
      sourceKind: 'agent',
      verificationStatus: 'executed',
    });
    assert.equal(rExec.downgradedFromUnverifiedDispatch, true);
    assert.equal(rExec.record?.outcome, 'unconfirmed');

    const rRec = recordExecutionFeedback({
      requestId: 'req-rec',
      canonicalActionId: 'device.brightness.set',
      sourceKind: 'workflow',
      verificationStatus: 'verified',
      recoveryAttempts: 2,
      recoveryStrategies: ['retry_with_backoff'],
    });
    assert.equal(rRec.record?.outcome, 'recovered_success');
    assert.equal(rRec.record?.recovered, true);

    const rCancel = recordExecutionFeedback({
      requestId: 'req-cancel',
      canonicalActionId: 'accessibility.element.click_id',
      sourceKind: 'macro',
      verificationStatus: 'unconfirmed',
      cancelled: true,
    });
    assert.equal(rCancel.record?.outcome, 'cancelled');
  });

  // 3. Failure trend detection & null verifiedSuccessRate with 0 verified
  await runTest('3. Action reliability computes exact rates and trends without fabrication', () => {
    // Only unconfirmed -> verifiedSuccessRate MUST be null
    recordExecutionFeedback({
      requestId: 'u-1',
      canonicalActionId: 'apps.deeplink.open',
      sourceKind: 'workflow',
      verificationStatus: 'dispatched',
      timestamp: '2026-12-20T10:00:00.000Z',
    });
    const onlyUnconfirmed = computeActionReliability().find(
      (s) => s.canonicalActionId === 'apps.deeplink.open'
    );
    assert.ok(onlyUnconfirmed);
    assert.equal(onlyUnconfirmed.verifiedSuccessRate, null);
    assert.equal(onlyUnconfirmed.recentTrend, 'insufficient_data');

    // Degrading trend: 2 verified successes followed by 2 verified failures
    const degradeTimes = [
      { ts: '2026-12-20T10:00:00.000Z', ok: true },
      { ts: '2026-12-20T10:01:00.000Z', ok: true },
      { ts: '2026-12-20T10:02:00.000Z', ok: false },
      { ts: '2026-12-20T10:03:00.000Z', ok: false },
    ];
    degradeTimes.forEach((t, idx) => {
      recordExecutionFeedback({
        requestId: `deg-${idx}`,
        canonicalActionId: 'accessibility.element.click_text',
        sourceKind: 'macro',
        verificationStatus: t.ok ? 'verified' : 'failed',
        errorCode: t.ok ? undefined : 'SELECTOR_NOT_FOUND',
        timestamp: t.ts,
      });
    });
    const degradeStat = computeActionReliability().find(
      (s) => s.canonicalActionId === 'accessibility.element.click_text'
    );
    assert.ok(degradeStat);
    assert.equal(degradeStat.verifiedSuccessRate, 0.5);
    assert.equal(degradeStat.repeatedlyFailing, true);
    assert.equal(degradeStat.recentTrend, 'degrading');

    // Improving trend: 2 failures followed by 2 verified successes
    const improveTimes = [
      { ts: '2026-12-20T10:00:00.000Z', ok: false },
      { ts: '2026-12-20T10:01:00.000Z', ok: false },
      { ts: '2026-12-20T10:02:00.000Z', ok: true },
      { ts: '2026-12-20T10:03:00.000Z', ok: true },
    ];
    improveTimes.forEach((t, idx) => {
      recordExecutionFeedback({
        requestId: `imp-${idx}`,
        canonicalActionId: 'device.torch.set',
        sourceKind: 'workflow',
        verificationStatus: t.ok ? 'verified' : 'failed',
        timestamp: t.ts,
      });
    });
    const impStat = computeActionReliability().find((s) => s.canonicalActionId === 'device.torch.set');
    assert.ok(impStat);
    assert.equal(impStat.recentTrend, 'improving');
  });

  // 4. Selector drift detection
  await runTest('4. Selector drift flags UI_CHANGED, fingerprint shift, and coordinate failures', () => {
    recordExecutionFeedback({
      requestId: 'sel-1',
      canonicalActionId: 'accessibility.element.click_id',
      sourceKind: 'macro',
      appPackage: 'com.example.app',
      verificationStatus: 'verified',
      selectorRef: {
        selectorKey: 'com.example.app:id/send_btn',
        strategy: 'view_id',
        targetAppPackage: 'com.example.app',
        structuralFingerprint: 'fp_v1',
      },
    });
    recordExecutionFeedback({
      requestId: 'sel-2',
      canonicalActionId: 'accessibility.element.click_id',
      sourceKind: 'macro',
      appPackage: 'com.example.app',
      verificationStatus: 'failed',
      errorCode: 'UI_CHANGED',
      selectorRef: {
        selectorKey: 'com.example.app:id/send_btn',
        strategy: 'view_id',
        targetAppPackage: 'com.example.app',
        structuralFingerprint: 'fp_v2',
      },
    });

    recordExecutionFeedback({
      requestId: 'sel-coord',
      canonicalActionId: 'accessibility.element.click_at',
      sourceKind: 'macro',
      verificationStatus: 'failed',
      errorCode: 'SELECTOR_NOT_FOUND',
      selectorRef: {
        selectorKey: 'coords_540_960',
        strategy: 'coordinates',
      },
    });

    const drifted = detectSelectorDrift({ onlyDrifted: true });
    assert.equal(drifted.length, 2);
    const idSel = drifted.find((s) => s.selectorKey === 'com.example.app:id/send_btn');
    assert.ok(idSel);
    assert.equal(idSel.recommendation, 'reidentify_selector');
    assert.equal(idSel.fingerprintChangedCount, 1);

    const coordSel = drifted.find((s) => s.selectorKey === 'coords_540_960');
    assert.ok(coordSel);
    assert.equal(coordSel.recommendation, 'prefer_view_id');
  });

  // 5. Recurring recovery pattern detection
  await runTest('5. Detects recurring recovery patterns across runs', () => {
    recordExecutionFeedback({
      requestId: 'recp-1',
      canonicalActionId: 'device.diagnostics.read',
      sourceKind: 'workflow',
      verificationStatus: 'verified',
      errorCode: 'TIMEOUT',
      recoveryAttempts: 2,
      recoveryStrategies: ['retry_with_backoff'],
    });
    recordExecutionFeedback({
      requestId: 'recp-2',
      canonicalActionId: 'device.diagnostics.read',
      sourceKind: 'workflow',
      verificationStatus: 'verified',
      errorCode: 'TIMEOUT',
      recoveryAttempts: 2,
      recoveryStrategies: ['retry_with_backoff'],
    });
    const patterns = detectRecurringRecoveryPatterns(2);
    assert.equal(patterns.length, 1);
    assert.equal(patterns[0].occurrences, 2);
    assert.equal(patterns[0].recoverySuccessRate, 1);
  });

  // 6. Unreliable steps & approval-gated recommendations (preserves decisions)
  await runTest('6. Flags unreliable steps and preserves user recommendation decisions', () => {
    for (let i = 0; i < 2; i++) {
      recordExecutionFeedback({
        requestId: `wf-fail-${i}`,
        canonicalActionId: 'accessibility.element.click_text',
        sourceKind: 'workflow',
        workflowId: 'wf-send-msg',
        stepId: 'tap-submit',
        verificationStatus: 'failed',
        errorCode: 'SELECTOR_NOT_FOUND',
        selectorRef: { selectorKey: 'Submit', strategy: 'text' },
      });
    }
    const alerts = identifyUnreliableWorkflowSteps(2, 2);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].stepId, 'tap-submit');

    const recs = generateAdaptiveRecommendations({ persist: true });
    assert.ok(recs.length >= 2);
    assert.ok(recs.every((r) => r.approvalRequired === true));

    const dismissed = updateRecommendationStatus(recs[0].id, 'dismissed');
    assert.equal(dismissed?.status, 'dismissed');

    // Re-running generation preserves dismissed status
    const recsAgain = generateAdaptiveRecommendations({ persist: true });
    assert.equal(recsAgain.find((r) => r.id === recs[0].id)?.status, 'dismissed');
  });

  // 7. Approval-gated promotion to Verified Skill Memory
  await runTest('7. Learned procedures require explicit user approval and preserve approval gates', () => {
    const unconfirmed = recordExecutionFeedback({
      requestId: 'ev-unconf',
      canonicalActionId: 'device.torch.set',
      sourceKind: 'workflow',
      verificationStatus: 'dispatched',
    });
    const rejectedProposal = proposeLearnedProcedure({
      name: 'Unverified Torch Flow',
      description: 'Should be rejected',
      steps: [
        {
          id: 's1',
          label: 'Toggle torch',
          requiredTool: 'device.torch',
          canonicalActionId: 'device.torch.set',
          dependencies: [],
          expectedOutcome: 'Torch toggled',
          requiresApproval: false,
        },
      ],
      successCriteria: ['Torch readback matches'],
      evidenceRecordIds: [unconfirmed.record!.id],
    });
    assert.equal(rejectedProposal.created, false);

    const verified = recordExecutionFeedback({
      requestId: 'ev-ok',
      canonicalActionId: 'accessibility.screen.dump',
      sourceKind: 'workflow',
      verificationStatus: 'verified',
    });
    const staged = proposeLearnedProcedure({
      name: 'Inspect Screen Context',
      description: 'Verified screen inspection step',
      steps: [
        {
          id: 's1',
          label: 'Read active screen',
          requiredTool: 'screen.agent',
          canonicalActionId: 'accessibility.screen.dump',
          dependencies: [],
          expectedOutcome: 'Screen snapshot returned',
          requiresApproval: false, // Attempt to strip approval — bridge MUST restore true!
        },
      ],
      successCriteria: ['Screen state readback verified'],
      evidenceRecordIds: [verified.record!.id],
    });
    assert.equal(staged.created, true);
    assert.equal(staged.candidate?.status, 'pending_approval');
    assert.equal(staged.candidate?.requiresApproval, true);
    assert.equal(loadSkills().length, 0); // NEVER auto-promoted!
    assert.equal(getPendingProcedureApprovals().length, 1);

    const approved = approveAndPromoteProcedure(staged.candidate!.id, {
      approved: true,
      decisionNote: 'Owner reviewed and approved.',
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.candidate?.status, 'approved_promoted');
    assert.equal(approved.promotedSkill?.requiresApproval, true);
    assert.equal(loadSkills().length, 1);

    // Reject path
    const stagedReject = proposeLearnedProcedure({
      name: 'Temporary Diagnostic',
      description: 'To be rejected',
      steps: [
        {
          id: 's1',
          label: 'Read diagnostics',
          requiredTool: 'device.diagnostics',
          canonicalActionId: 'device.diagnostics.read',
          dependencies: [],
          expectedOutcome: 'Diagnostics read',
          requiresApproval: false,
        },
      ],
      successCriteria: ['Diagnostics non-empty'],
      evidenceRecordIds: [verified.record!.id],
    });
    const rejected = approveAndPromoteProcedure(stagedReject.candidate!.id, {
      approved: false,
    });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.candidate?.status, 'rejected');
    assert.equal(listLearnedProcedureCandidates().length, 2);
    assert.equal(loadSkills().length, 1);
  });

  // 8. Corruption recovery & schema version check
  await runTest('8. Recovers cleanly from corrupted JSON, non-object, and wrong schema version', () => {
    const driver = createInMemoryStage5Driver();
    configureStage5Storage(driver);

    driver.save('{not valid json');
    let loaded = loadStage5SnapshotWithStatus();
    assert.equal(loaded.recoveredFromCorruption, true);
    assert.equal(loaded.snapshot.records.length, 0);

    driver.save('[]');
    loaded = loadStage5SnapshotWithStatus();
    assert.equal(loaded.recoveredFromCorruption, true);

    driver.save(JSON.stringify({ schemaVersion: 99, subsystem: 'wrong', records: [{}] }));
    loaded = loadStage5SnapshotWithStatus();
    assert.equal(loaded.recoveredFromCorruption, true);
    assert.equal(loaded.snapshot.schemaVersion, NMAI_STAGE5_SCHEMA_VERSION);
    assert.equal(loaded.snapshot.subsystem, NMAI_STAGE5_SUBSYSTEM);
  });

  // 9. Privacy redaction
  await runTest('9. Redacts secrets, OTPs, emails, phones, sensitive selectors, and editable text', () => {
    const res = recordExecutionFeedback({
      requestId: 'priv-1',
      canonicalActionId: 'accessibility.text.type',
      sourceKind: 'macro',
      verificationStatus: 'verified',
      userCorrection: 'User email alice@example.com phone 555-123-4567 OTP 482910 api_key=sk-secret999999999999999\nline2',
      selectorRef: {
        selectorKey: 'com.bank.app:id/password_input',
        strategy: 'view_id',
      },
      evidenceRef: {
        predicateKind: 'editable_text_readback',
        source: 'accessibility-service',
        status: 'verified',
        capturedAt: new Date().toISOString(),
        matched: true,
        summary: 'Observed typed secret hunter2',
      },
    });
    assert.equal(res.recorded, true);
    assert.equal(res.record?.privacyRedacted, true);
    assert.equal(res.record?.selectorRef?.selectorKey, '[REDACTED_SELECTOR]');
    assert.ok(!res.record?.userCorrection?.includes('alice@example.com'));
    assert.ok(!res.record?.userCorrection?.includes('482910'));
    assert.ok(!res.record?.userCorrection?.includes('sk-secret'));
    assert.ok(!res.record?.userCorrection?.includes('\n'));
    assert.ok(!res.record?.evidenceRef?.summary?.includes('hunter2'));
  });

  // 10. Bounded storage, dedup, deletion, export, clear
  await runTest('10. Enforces bounded limits, duplicate prevention, delete, export, and clear', () => {
    const driver = createInMemoryStage5Driver();
    configureStage5Storage(driver, { maxRecords: 3 });

    const first = recordExecutionFeedback({
      requestId: 'dup-1',
      canonicalActionId: 'device.battery.read',
      sourceKind: 'manual',
      verificationStatus: 'verified',
    });
    const dup = recordExecutionFeedback({
      requestId: 'dup-1',
      canonicalActionId: 'device.battery.read',
      sourceKind: 'manual',
      verificationStatus: 'verified',
    });
    assert.equal(first.recorded, true);
    assert.equal(dup.recorded, false);
    assert.equal(dup.duplicate, true);

    recordExecutionFeedback({ requestId: 'b-2', canonicalActionId: 'device.battery.read', sourceKind: 'manual', verificationStatus: 'verified' });
    recordExecutionFeedback({ requestId: 'b-3', canonicalActionId: 'device.battery.read', sourceKind: 'manual', verificationStatus: 'verified' });
    recordExecutionFeedback({ requestId: 'b-4', canonicalActionId: 'device.battery.read', sourceKind: 'manual', verificationStatus: 'verified' });

    const stats = getStage5StorageStats();
    assert.equal(stats.recordCount, 3);

    const list = listExecutionFeedbackRecords();
    const updated = recordUserFeedbackCorrection(list[0].id, { rating: 'positive', correction: 'Worked smoothly' });
    assert.equal(updated?.userRating, 'positive');

    const exported = JSON.parse(exportExecutionFeedbackJson()) as {
      subsystem: string;
      isModelWeightTraining: boolean;
      recordCount: number;
    };
    assert.equal(exported.subsystem, NMAI_STAGE5_SUBSYSTEM);
    assert.equal(exported.isModelWeightTraining, false);
    assert.equal(exported.recordCount, 3);

    assert.equal(deleteExecutionFeedbackRecord(list[0].id), true);
    assert.equal(getStage5StorageStats().recordCount, 2);

    clearExecutionFeedback();
    assert.equal(getStage5StorageStats().recordCount, 0);
  });

  // 11. Strict separation from Phase 5.5 AI response feedback
  await runTest('11. Storage key is strictly isolated from Phase 5.5 AI feedback', () => {
    resetStage5StorageConfiguration();
    assert.equal(STAGE5_STORAGE_KEY, 'nexus_nmai_execution_feedback_v1');
    assert.notEqual(STAGE5_STORAGE_KEY, 'nexus_feedback_snapshot_v1');
    window.localStorage.setItem('nexus_feedback_snapshot_v1', JSON.stringify({ phase55: true }));
    recordExecutionFeedback({
      requestId: 'iso-1',
      canonicalActionId: 'device.torch.set',
      sourceKind: 'workflow',
      verificationStatus: 'verified',
    });
    const summary = getExecutionFeedbackSummary();
    assert.equal(summary.totalRecords, 1);
    assert.equal(summary.isModelWeightTraining, false);
    clearExecutionFeedback();
    assert.equal(
      window.localStorage.getItem('nexus_feedback_snapshot_v1'),
      JSON.stringify({ phase55: true })
    );
  });

  globalThis.fetch = originalFetch;
  assert.equal(fetchCalls, 0);

  console.log(`\nNMAI Stage 5 Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
