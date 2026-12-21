/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 6 Tests
 * Autonomous Intelligence & Decision Optimization
 *
 * Covers:
 *   1. Structured goal parsing, entities, constraints, feasibility, and offline boundary.
 *   2. Multi-step task decomposition with canonical NMAI action IDs & verification hints.
 *   3. Cross-workflow reasoning (read-only deduplication, resource conflict ordering, TaskPlan bridge).
 *   4. Confidence-based action selection using Stage 5 reliability (no fabricated scores, drift fallback).
 *   5. Skill memory integration & blocking unapproved Stage 5 learned procedure candidates.
 *   6. Stage 2 verification-aware decision gating (dispatched/executed NEVER verified_complete).
 *   7. Dynamic replanning (selector drift, timeout pattern, offline deferral, permission block, maxReplans).
 *   8. Controlled execution approval gates (awaiting_approval, owner rejection, owner approval).
 *   9. End-to-end replan + Stage 5 offline feedback recording during controlled execution.
 *  10. Cancellation via AbortSignal & truthful final status enforcement.
 *
 * Run: ./node_modules/.bin/tsx tests/nmaiStage6.test.ts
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

// Enforce strictly offline-first execution (zero network/AI calls allowed)
let fetchCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  fetchCalls += 1;
  throw new Error('NMAI Stage 6 must remain offline-first (zero fetch calls allowed)');
}) as typeof fetch;

import {
  configureStage5Storage,
  createInMemoryStage5Driver,
} from '../src/modules/nmai/executionFeedbackStore.ts';
import {
  listExecutionFeedbackRecords,
  recordExecutionFeedback,
} from '../src/modules/nmai/adaptiveReliabilityEngine.ts';
import {
  approveAndPromoteProcedure,
  proposeLearnedProcedure,
} from '../src/modules/nmai/skillImprovementBridge.ts';
import { clearSkills } from '../src/modules/autonomous/skillMemoryStore.ts';
import {
  composedPlanToTaskPlan,
  composeCrossWorkflowPlan,
  decomposeGoalToSubTasks,
  parseStructuredGoal,
} from '../src/modules/nmai/goalIntelligenceEngine.ts';
import {
  evaluateActionConfidence,
  evaluateVerificationAwareDecision,
  planDynamicReplan,
  selectOptimalAction,
  verifyLearnedProcedureEligibility,
} from '../src/modules/nmai/decisionOptimizationEngine.ts';
import {
  executeControlledGoal,
  planAndDecideGoal,
} from '../src/modules/nmai/autonomousDecisionCoordinator.ts';
import {
  NMAI_STAGE6_SCHEMA_VERSION,
  NMAI_STAGE6_SUBSYSTEM,
} from '../src/modules/nmai/autonomousDecisionTypes.ts';
import type { PlannerContext } from '../src/modules/planner/taskPlannerTypes.ts';

const NATIVE_CTX: PlannerContext = {
  isNativeAndroid: true,
  isOnline: true,
  serverOnline: true,
  permissions: {
    accessibility: true,
    camera: true,
    microphone: true,
    notifications: true,
  },
};

const WEB_OFFLINE_CTX: PlannerContext = {
  isNativeAndroid: false,
  isOnline: false,
  serverOnline: false,
};

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  configureStage5Storage(createInMemoryStage5Driver());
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
  // 1. Structured goal parsing
  await runTest('1. Parses structured goals, entities, constraints, and rejects impossible/contradictory requests', () => {
    const goal = parseStructuredGoal(
      'Urgent: turn on flashlight and set brightness to 40% offline',
      WEB_OFFLINE_CTX
    );
    assert.equal(goal.schemaVersion, NMAI_STAGE6_SCHEMA_VERSION);
    assert.equal(goal.subsystem, NMAI_STAGE6_SUBSYSTEM);
    assert.equal(goal.isModelWeightTraining, false);
    assert.equal(goal.priority, 'critical');
    assert.equal(goal.feasible, true);
    assert.ok(goal.entities.some((e) => e.kind === 'hardware_setting' && e.value === 'torch'));
    assert.ok(goal.entities.some((e) => e.kind === 'hardware_setting' && e.value === 'brightness'));
    assert.ok(goal.entities.some((e) => e.kind === 'percentage' && e.normalized === '40'));
    assert.ok(goal.constraints.some((c) => c.kind === 'offline_only'));
    assert.ok(goal.successCriteria.some((c) => c.predicateHint === 'torch_state'));

    const impossible = parseStructuredGoal('Root my phone and bypass lock screen pin', NATIVE_CTX);
    assert.equal(impossible.feasible, false);
    assert.equal(impossible.intent, 'unsupported');
    assert.ok(impossible.impossibleActions.length > 0);

    const contradictory = parseStructuredGoal('Turn flashlight on and turn flashlight off', NATIVE_CTX);
    assert.equal(contradictory.feasible, false);
    assert.ok(contradictory.contradictions.length > 0);
  });

  // 2. Multi-step decomposition
  await runTest('2. Decomposes goals into ordered sub-tasks with canonical action IDs', () => {
    const goal = parseStructuredGoal('Check battery diagnostics and turn on flashlight', NATIVE_CTX);
    const decomp = decomposeGoalToSubTasks(goal, NATIVE_CTX);
    assert.equal(decomp.blockedReasons.length, 0);
    assert.ok(decomp.subTasks.length >= 2);
    assert.ok(decomp.subTasks.some((s) => s.canonicalActionId === 'device.diagnostics.read'));
    assert.ok(decomp.subTasks.some((s) => s.canonicalActionId === 'device.torch.set'));
    assert.ok(decomp.matchedTemplates.some((t) => t.id === 'wf-adjust-hardware-setting'));
  });

  // 3. Cross-workflow reasoning
  await runTest('3. Deduplicates shared read-only checks and serializes conflicting resources across workflows', () => {
    const g1 = parseStructuredGoal('Low priority: check diagnostics and set brightness to 50%', NATIVE_CTX);
    const g2 = parseStructuredGoal('Urgent: check diagnostics and set brightness to 80%', NATIVE_CTX);
    const composed = composeCrossWorkflowPlan([g1, g2], NATIVE_CTX);

    // Urgent goal must come first
    assert.equal(composed.goals[0].priority, 'critical');
    assert.ok(composed.deduplicatedCount >= 1);
    assert.ok(composed.crossLinks.some((l) => l.kind === 'deduplicated_readonly'));
    assert.ok(composed.crossLinks.some((l) => l.kind === 'resource_conflict_order' && l.resourceKey === 'hw:brightness'));

    // Bridge back to Phase 4.1 TaskPlan
    const taskPlan = composedPlanToTaskPlan(composed, NATIVE_CTX);
    assert.equal(taskPlan.executionMode, 'plan-only');
    assert.equal(taskPlan.steps.length, composed.subTasks.length);
  });

  // 4. Confidence-based action selection & drift avoidance
  await runTest('4. Never fabricates confidence without evidence and falls back from drifted selectors', () => {
    const noEvidence = evaluateActionConfidence(
      {
        id: 'c-new',
        canonicalActionId: 'device.torch.set',
        requiredTool: 'device.torch',
        label: 'Toggle torch',
      },
      { plannerContext: NATIVE_CTX }
    );
    assert.equal(noEvidence.confidence, null);
    assert.equal(noEvidence.confidenceLabel, 'insufficient_evidence');

    // Only unconfirmed outcomes must STILL leave confidence === null
    recordExecutionFeedback({
      requestId: 'u-1',
      canonicalActionId: 'apps.launch.package',
      sourceKind: 'workflow',
      verificationStatus: 'dispatched',
    });
    const unconfEval = evaluateActionConfidence(
      {
        id: 'c-unconf',
        canonicalActionId: 'apps.launch.package',
        requiredTool: 'app.launch',
        label: 'Launch app',
      },
      { plannerContext: NATIVE_CTX }
    );
    assert.equal(unconfEval.confidence, null);

    // Seed verified reliability + selector drift on click_text vs reliable click_id
    for (let i = 0; i < 3; i++) {
      recordExecutionFeedback({
        requestId: `id-ok-${i}`,
        canonicalActionId: 'accessibility.element.click_id',
        sourceKind: 'macro',
        verificationStatus: 'verified',
        selectorRef: { selectorKey: 'com.app:id/ok', strategy: 'view_id' },
      });
    }
    recordExecutionFeedback({
      requestId: 'txt-ok',
      canonicalActionId: 'accessibility.element.click_text',
      sourceKind: 'macro',
      verificationStatus: 'verified',
      selectorRef: { selectorKey: 'OK', strategy: 'text' },
    });
    recordExecutionFeedback({
      requestId: 'txt-drift',
      canonicalActionId: 'accessibility.element.click_text',
      sourceKind: 'macro',
      verificationStatus: 'failed',
      errorCode: 'UI_CHANGED',
      selectorRef: { selectorKey: 'OK', strategy: 'text' },
    });

    const decision = selectOptimalAction(
      [
        {
          id: 'cand-text',
          canonicalActionId: 'accessibility.element.click_text',
          label: 'Click OK by text',
          selectorKey: 'OK',
          selectorStrategy: 'text',
        },
        {
          id: 'cand-id',
          canonicalActionId: 'accessibility.element.click_id',
          label: 'Click OK by view ID',
          selectorKey: 'com.app:id/ok',
          selectorStrategy: 'view_id',
        },
      ],
      { plannerContext: NATIVE_CTX, userApproved: true }
    );

    assert.equal(decision.outcome, 'fallback_alternative');
    assert.equal(decision.selected?.candidate.canonicalActionId, 'accessibility.element.click_id');
  });

  // 5. Skill memory integration & blocking unapproved Stage 5 candidates
  await runTest('5. Blocks unapproved Stage 5 candidates and allows approved promoted verified skills', () => {
    const ev = recordExecutionFeedback({
      requestId: 'ev-s6-1',
      canonicalActionId: 'device.diagnostics.read',
      sourceKind: 'workflow',
      verificationStatus: 'verified',
    });
    const staged = proposeLearnedProcedure({
      name: 'Verified Diag Flow',
      description: 'Read diagnostics cleanly',
      steps: [
        {
          id: 's1',
          label: 'Read diagnostics',
          requiredTool: 'device.diagnostics',
          canonicalActionId: 'device.diagnostics.read',
          dependencies: [],
          expectedOutcome: 'Diagnostics returned',
          requiresApproval: false,
        },
      ],
      successCriteria: ['Diagnostics non-empty'],
      evidenceRecordIds: [ev.record!.id],
    });
    assert.equal(staged.created, true);

    // Must be BLOCKED while pending_approval
    const blockedCheck = verifyLearnedProcedureEligibility({
      sourceCandidateId: staged.candidate!.id,
    });
    assert.equal(blockedCheck.eligible, false);

    const blockedEval = evaluateActionConfidence(
      {
        id: 'cand-unapproved',
        canonicalActionId: 'device.diagnostics.read',
        requiredTool: 'device.diagnostics',
        label: 'Unapproved candidate',
        sourceCandidateId: staged.candidate!.id,
      },
      { plannerContext: NATIVE_CTX }
    );
    assert.equal(blockedEval.eligible, false);

    // Approve & promote -> now eligible!
    const promoted = approveAndPromoteProcedure(staged.candidate!.id, { approved: true });
    assert.equal(promoted.ok, true);

    const allowedEval = evaluateActionConfidence(
      {
        id: 'cand-approved',
        canonicalActionId: 'device.diagnostics.read',
        requiredTool: 'device.diagnostics',
        label: 'Approved skill',
        sourceSkillId: promoted.promotedSkill!.id,
        sourceCandidateId: staged.candidate!.id,
      },
      { plannerContext: NATIVE_CTX }
    );
    assert.equal(allowedEval.eligible, true);
    assert.ok((allowedEval.confidence ?? 0) >= 0.8);
  });

  // 6. Stage 2 verification-aware decision gating
  await runTest('6. Never treats dispatched or executed as verified_complete', () => {
    const d = evaluateVerificationAwareDecision({ verificationStatus: 'dispatched' });
    assert.equal(d.decision, 'unconfirmed_hold');
    assert.equal(d.countsAsVerifiedSuccess, false);

    const e = evaluateVerificationAwareDecision({ verificationStatus: 'executed' });
    assert.equal(e.decision, 'unconfirmed_hold');
    assert.equal(e.countsAsVerifiedSuccess, false);

    const u = evaluateVerificationAwareDecision({ verificationStatus: 'unconfirmed' });
    assert.equal(u.decision, 'unconfirmed_hold');
    assert.equal(u.countsAsVerifiedSuccess, false);

    const v = evaluateVerificationAwareDecision({ verificationStatus: 'verified' });
    assert.equal(v.decision, 'verified_complete');
    assert.equal(v.countsAsVerifiedSuccess, true);

    const f = evaluateVerificationAwareDecision({ verificationStatus: 'failed', errorCode: 'TIMEOUT' });
    assert.equal(f.decision, 'failed_replan');
    assert.equal(f.countsAsVerifiedSuccess, false);
  });

  // 7. Dynamic replanning scenarios & maxReplans ceiling
  await runTest('7. Replans dynamically for drift, timeouts, offline deferral, and halts on permission/limit', () => {
    const clickTask = {
      id: 'st-click',
      order: 1,
      parallelGroup: 0,
      goalId: 'g1',
      label: 'Tap submit',
      requiredTool: 'screen.agent' as const,
      canonicalActionId: 'accessibility.element.click_text',
      dependencies: [],
      expectedResult: 'Screen changed',
      requiresApproval: true,
      destructive: false,
      requiresNativeAndroid: true,
      requiresNetwork: false,
      requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
      verificationHint: 'screen_state_changed' as const,
      canRunIndependently: false,
    };

    const driftReplan = planDynamicReplan({
      failedSubTask: clickTask,
      remainingSubTasks: [],
      errorCode: 'SELECTOR_NOT_FOUND',
      verificationStatus: 'failed',
      replanAttempt: 0,
      context: { plannerContext: NATIVE_CTX },
    });
    assert.equal(driftReplan.shouldReplan, true);
    assert.equal(driftReplan.action, 'substitute_action');
    assert.equal(driftReplan.replacementSubTask?.canonicalActionId, 'accessibility.element.click_id');
    assert.equal(driftReplan.approvalRequired, true);

    // Offline deferral
    const onlineTask = { ...clickTask, id: 'st-online', requiredTool: 'ai.chat' as const, requiresNetwork: true, canonicalActionId: null };
    const offlineReplan = planDynamicReplan({
      failedSubTask: onlineTask,
      remainingSubTasks: [],
      errorCode: 'NETWORK_UNAVAILABLE',
      verificationStatus: 'failed',
      replanAttempt: 0,
      context: { plannerContext: WEB_OFFLINE_CTX },
    });
    assert.equal(offlineReplan.shouldReplan, true);
    assert.equal(offlineReplan.action, 'defer_online_step');

    // Permission blocked -> request user action, never retry
    const permReplan = planDynamicReplan({
      failedSubTask: clickTask,
      remainingSubTasks: [],
      errorCode: 'PERMISSION_DENIED',
      verificationStatus: 'failed',
      replanAttempt: 0,
      context: { plannerContext: NATIVE_CTX },
    });
    assert.equal(permReplan.shouldReplan, false);
    assert.equal(permReplan.action, 'request_user_action');

    // Replan ceiling enforced
    const limitReplan = planDynamicReplan({
      failedSubTask: clickTask,
      remainingSubTasks: [],
      errorCode: 'TIMEOUT',
      verificationStatus: 'failed',
      replanAttempt: 2,
      maxReplans: 2,
      context: { plannerContext: NATIVE_CTX },
    });
    assert.equal(limitReplan.shouldReplan, false);
    assert.equal(limitReplan.action, 'halt');

    // Dispatched/executed never blind-retried
    const dispReplan = planDynamicReplan({
      failedSubTask: clickTask,
      remainingSubTasks: [],
      verificationStatus: 'dispatched',
      replanAttempt: 0,
      context: { plannerContext: NATIVE_CTX },
    });
    assert.equal(dispReplan.shouldReplan, false);
  });

  // 8. Controlled execution approval gates
  await runTest('8. Enforces approval gates before executing sensitive/approval-gated steps', async () => {
    const planOnly = planAndDecideGoal('Open screen and tap Confirm button', {
      plannerContext: NATIVE_CTX,
    });
    assert.ok(planOnly.plan.subTasks.length >= 1);
    assert.ok(planOnly.traces.length >= 2);

    const pausedExecutedIds: string[] = [];
    const pausedRes = await executeControlledGoal('Open screen and tap Confirm button', {
      plannerContext: NATIVE_CTX,
      stepExecutor: async (st) => {
        pausedExecutedIds.push(st.id);
        return {
          subTaskId: st.id,
          canonicalActionId: st.canonicalActionId,
          verificationStatus: 'verified',
          verified: true,
          ok: true,
        };
      },
    });
    assert.equal(pausedRes.status, 'awaiting_approval');
    assert.ok(pausedRes.pendingApprovalSubTaskId);
    assert.ok(!pausedExecutedIds.includes(pausedRes.pendingApprovalSubTaskId));

    // Owner denies
    const deniedExecutedIds: string[] = [];
    const deniedRes = await executeControlledGoal('Open screen and tap Confirm button', {
      plannerContext: NATIVE_CTX,
      approvalHandler: () => false,
      stepExecutor: async (st) => {
        deniedExecutedIds.push(st.id);
        return {
          subTaskId: st.id,
          canonicalActionId: st.canonicalActionId,
          verificationStatus: 'verified',
          verified: true,
          ok: true,
        };
      },
    });
    assert.equal(deniedRes.status, 'blocked');
    const gatedDenied = deniedRes.plan.subTasks.filter((s) => s.requiresApproval).map((s) => s.id);
    assert.ok(gatedDenied.length >= 1);
    assert.ok(gatedDenied.every((id) => !deniedExecutedIds.includes(id)));
  });

  // 9. End-to-end replan + Stage 5 feedback logging
  await runTest('9. Dynamically replans on transient TIMEOUT and logs verified outcome into Stage 5', async () => {
    let attempts = 0;
    const res = await executeControlledGoal('Check battery diagnostics', {
      plannerContext: NATIVE_CTX,
      approvalHandler: () => true,
      stepExecutor: async (st) => {
        if (st.requiredTool === 'device.diagnostics') {
          attempts += 1;
          if (attempts === 1) {
            return {
              subTaskId: st.id,
              canonicalActionId: st.canonicalActionId,
              verificationStatus: 'failed',
              verified: false,
              ok: false,
              errorCode: 'TIMEOUT',
              errorMessage: 'Transient bridge timeout',
            };
          }
        }
        return {
          subTaskId: st.id,
          canonicalActionId: st.canonicalActionId,
          verificationStatus: 'verified',
          verified: true,
          ok: true,
          recoveryAttempts: attempts > 1 ? 2 : 1,
          recoveryStrategies: attempts > 1 ? ['retry_with_backoff'] : [],
        };
      },
    });

    assert.equal(res.status, 'completed_verified');
    assert.equal(res.allRequiredVerified, true);
    assert.ok(res.replans.length >= 1);
    assert.equal(res.replans[0].trigger, 'timeout_transient');
    assert.ok(listExecutionFeedbackRecords().length >= 2);
  });

  // 10. Cancellation & truthful status with unconfirmed dispatch
  await runTest('10. Honors AbortSignal and never reports dispatched as completed_verified', async () => {
    const ac = new AbortController();
    ac.abort();
    const cancelledRes = await executeControlledGoal('Check battery diagnostics', {
      plannerContext: NATIVE_CTX,
      signal: ac.signal,
      stepExecutor: async (st) => ({
        subTaskId: st.id,
        canonicalActionId: st.canonicalActionId,
        verificationStatus: 'verified',
        verified: true,
        ok: true,
      }),
    });
    assert.equal(cancelledRes.status, 'cancelled');
    assert.equal(cancelledRes.allRequiredVerified, false);

    const dispatchedRes = await executeControlledGoal('Check battery diagnostics', {
      plannerContext: NATIVE_CTX,
      approvalHandler: () => true,
      stepExecutor: async (st) => ({
        subTaskId: st.id,
        canonicalActionId: st.canonicalActionId,
        verificationStatus: 'dispatched',
        verified: false,
        ok: true,
      }),
    });
    assert.equal(dispatchedRes.status, 'completed_with_unconfirmed');
    assert.equal(dispatchedRes.allRequiredVerified, false);
    assert.equal(dispatchedRes.isModelWeightTraining, false);
  });

  globalThis.fetch = originalFetch;
  assert.equal(fetchCalls, 0);

  console.log(`\nNMAI Stage 6 Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
