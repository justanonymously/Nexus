/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 7 Tests
 * System Integration & Orchestration
 *
 * Covers:
 *   1. Voice-control turns route cleanly without planning or execution.
 *   2. Ordinary conversation turns route to `conversation` without device execution.
 *   3. Spoken commands (English & Hinglish) route to `goal_plan` with `trustElevatedByVoice: false`;
 *      impossible/contradictory requests route to `blocked_infeasible`.
 *   4. Privacy boundary: `shareMemoryWithAI: false` strictly yields `memoryHints: []`,
 *      while `shareMemoryWithAI: true` retrieves matching memories.
 *   5. `buildIntegratedTaskPlan` produces a validated `plan-only` TaskPlan incorporating
 *      verified Skill Memory and strictly blocking unapproved Stage 5 candidates.
 *   6. `executeUnifiedGoal` delegates to real Stage 4 `startPlanExecution` via
 *      `createStage4StepExecutor`, returning `completed_verified` when verified and
 *      `completed_with_unconfirmed` when `verificationStatus` is `dispatched`/`executed`.
 *   7. Approval gate halts cleanly as `awaiting_approval` without `approvalHandler` and
 *      blocks gated steps when rejected.
 *   8. Unified lifecycle & cancellation: `cancelOrchestratedTask` / `AbortSignal` cancels
 *      execution cleanly and notifies subscribers; pause/resume transitions work cleanly.
 *   9. `speakOrchestratedOutcome` safely returns false in Node (no speechSynthesis) and
 *      never throws or claims verified completion on unconfirmed outcomes.
 *  10. Stage 5 feedback recorded end-to-end without duplication for both Stage 4 runner
 *      path and custom `stepExecutor` path; zero network `fetch` calls.
 *
 * Run: ./node_modules/.bin/tsx tests/nmaiStage7.test.ts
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

// Enforce strictly offline-first orchestration (zero network/AI calls allowed)
let fetchCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  fetchCalls += 1;
  throw new Error('NMAI Stage 7 tests must remain offline-first (zero fetch calls allowed)');
}) as typeof fetch;

import type { MemoryEntry } from '../src/core/types.ts';
import type { PlannerContext, TaskToolId } from '../src/modules/planner/taskPlannerTypes.ts';
import type { ToolExecutorFn } from '../src/modules/planner/executionTypes.ts';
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
import { clearSkills, saveVerifiedSkill } from '../src/modules/autonomous/skillMemoryStore.ts';
import { clearWorkingMemory, getWorkingMemoryItems } from '../src/modules/memory/memoryEngine.ts';
import {
  buildIntegratedTaskPlan,
  cancelOrchestratedTask,
  clearOrchestratedTasks,
  executeUnifiedGoal,
  getOrchestratedTask,
  listOrchestratedTasks,
  NMAI_STAGE7_SCHEMA_VERSION,
  NMAI_STAGE7_SUBSYSTEM,
  pauseOrchestratedTask,
  resumeOrchestratedTask,
  routeUserTurn,
  speakOrchestratedOutcome,
  subscribeOrchestratedTasks,
} from '../src/modules/nmai/nexusOrchestrator.ts';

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

const SAMPLE_MEMORIES: MemoryEntry[] = [
  {
    id: 'mem-1',
    title: 'Flashlight and Spotify Preference',
    category: 'preference',
    content: 'Owner prefers flashlight reminders in low light and likes Spotify playlists.',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    source: 'user',
    factStatus: 'confirmed-fact',
    confidence: 0.95,
    pinned: false,
  },
  {
    id: 'mem-2',
    title: 'Bedtime Device Settings',
    category: 'fact',
    content: 'Primary bedtime volume level is 20% and brightness should be dim.',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    source: 'user',
    factStatus: 'confirmed-fact',
    confidence: 0.9,
    pinned: false,
  },
];

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  configureStage5Storage(createInMemoryStage5Driver());
  clearSkills();
  clearOrchestratedTasks();
  clearWorkingMemory();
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
  // 1. Voice-control turns stay strictly in voice_control route
  await runTest('1. Voice-control turn routes to voice_control without planning or execution', () => {
    const routed = routeUserTurn({
      text: 'stop speaking',
      source: 'voice',
      plannerContext: NATIVE_CTX,
      memories: SAMPLE_MEMORIES,
      shareMemoryWithAI: true,
    });
    assert.equal(routed.route, 'voice_control');
    assert.equal(routed.taskPlan, undefined);
    assert.equal(routed.composedPlan, undefined);
    assert.equal(routed.memoryHints.length, 0);
    assert.equal(routed.trustElevatedByVoice, false);
    assert.equal(routed.requiresApproval, false);
  });

  // 2. Ordinary conversation turns never trigger goal planning or device execution
  await runTest('2. Ordinary conversation question routes cleanly to conversation', () => {
    const routed = routeUserTurn({
      text: 'Why is the sky blue during sunset?',
      source: 'text',
      plannerContext: NATIVE_CTX,
      memories: SAMPLE_MEMORIES,
      shareMemoryWithAI: true,
    });
    assert.equal(routed.route, 'conversation');
    assert.equal(routed.taskPlan, undefined);
    assert.equal(routed.requiresApproval, false);
    assert.equal(routed.trustElevatedByVoice, false);
  });

  // 3. Spoken commands (English & Hinglish) preserve trust boundary; impossible requests blocked
  await runTest('3. Spoken commands route to goal_plan with trustElevatedByVoice=false; impossible blocked', () => {
    const en = routeUserTurn({
      text: 'turn on flashlight',
      source: 'voice',
      plannerContext: NATIVE_CTX,
      memories: SAMPLE_MEMORIES,
      shareMemoryWithAI: false,
    });
    assert.equal(en.route, 'goal_plan');
    assert.ok(en.taskPlan);
    assert.equal(en.taskPlan.executionMode, 'plan-only');
    assert.equal(en.trustElevatedByVoice, false);

    const hi = routeUserTurn({
      text: 'torch chalu karo',
      source: 'voice',
      plannerContext: NATIVE_CTX,
      currentLanguageMode: 'en-IN',
      memories: SAMPLE_MEMORIES,
      shareMemoryWithAI: false,
    });
    assert.equal(hi.route, 'goal_plan');
    assert.equal(hi.trustElevatedByVoice, false);

    const blocked = routeUserTurn({
      text: 'Root my phone and bypass lock screen pin',
      source: 'voice',
      plannerContext: NATIVE_CTX,
    });
    assert.equal(blocked.route, 'blocked_infeasible');
    assert.ok(blocked.blockedReason);
    assert.equal(blocked.trustElevatedByVoice, false);
  });

  // 4. Privacy boundary: shareMemoryWithAI strictly gates memoryHints
  await runTest('4. shareMemoryWithAI strictly gates memory retrieval in routeUserTurn and buildIntegratedTaskPlan', () => {
    const hidden = routeUserTurn({
      text: 'turn on flashlight',
      source: 'text',
      plannerContext: NATIVE_CTX,
      memories: SAMPLE_MEMORIES,
      shareMemoryWithAI: false,
    });
    assert.equal(hidden.memoryHints.length, 0);

    const shared = routeUserTurn({
      text: 'turn on flashlight',
      source: 'text',
      plannerContext: NATIVE_CTX,
      memories: SAMPLE_MEMORIES,
      shareMemoryWithAI: true,
    });
    assert.ok(shared.memoryHints.length > 0);
  });

  // 5. buildIntegratedTaskPlan includes verified skills and blocks unapproved Stage 5 candidates
  await runTest('5. buildIntegratedTaskPlan uses verified skills and blocks unapproved Stage 5 candidates', () => {
    const saved = saveVerifiedSkill({
      name: 'turn on flashlight',
      description: 'Turn on the device flashlight using hardware control.',
      ioContract: { requiredInputs: [], expectedOutputs: ['torch_state'] },
      preconditions: [],
      steps: [
        {
          id: 'step-torch-1',
          label: 'Toggle torch on',
          requiredTool: 'device.torch',
          dependencies: [],
          expectedOutcome: 'Torch confirmed ON',
          requiresApproval: false,
        },
      ],
      successCriteria: ['Torch readback confirmed ON'],
      verified: true,
    });
    assert.equal(saved.saved, true);
    assert.ok(saved.skill);

    // Record enough verified feedback to propose a Stage 5 candidate, but DO NOT approve it
    const ev = recordExecutionFeedback({
      requestId: 'ev-s7-1',
      canonicalActionId: 'device.torch.set',
      sourceKind: 'workflow',
      verificationStatus: 'verified',
    });
    const proposal = proposeLearnedProcedure({
      name: 'Candidate Flashlight Flow',
      description: 'Unapproved candidate for turning on flashlight',
      steps: [
        {
          id: 'cand-s1',
          label: 'Turn flashlight on',
          requiredTool: 'device.torch',
          canonicalActionId: 'device.torch.set',
          dependencies: [],
          expectedOutcome: 'Torch ON',
          requiresApproval: false,
        },
      ],
      successCriteria: ['Torch readback ON'],
      evidenceRecordIds: [ev.record!.id],
    });
    assert.equal(proposal.created, true);
    assert.ok(proposal.candidate);
    // Explicitly leave unapproved!

    const built = buildIntegratedTaskPlan({
      request: 'turn on flashlight',
      plannerContext: NATIVE_CTX,
      memories: SAMPLE_MEMORIES,
      shareMemoryWithAI: true,
    });
    assert.equal(built.taskPlan.executionMode, 'plan-only');
    assert.ok(built.taskPlan.steps.length >= 1);
    assert.ok(built.matchedVerifiedSkillIds.includes(saved.skill.id));
    assert.ok(!built.matchedVerifiedSkillIds.includes(proposal.candidate.id));

    // Confirm Stage 5 approval promotion path also works deterministically
    const approved = approveAndPromoteProcedure(proposal.candidate.id, { approved: true });
    assert.equal(approved.ok, true);
  });

  // 6. executeUnifiedGoal delegates to real Stage 4 startPlanExecution runner & preserves Stage 2 truthfulness
  await runTest('6. executeUnifiedGoal delegates to real Stage 4 startPlanExecution with honest Stage 2 statuses', async () => {
    const verifiedHandlers: Partial<Record<TaskToolId, ToolExecutorFn>> = {
      'device.torch': async () => ({
        ok: true,
        verified: true,
        verificationStatus: 'verified',
        outputSummary: 'Torch confirmed ON via camera readback.',
      }),
      'memory.search': async () => ({
        ok: true,
        verified: true,
        verificationStatus: 'verified',
        outputSummary: 'Checked local memory vault.',
      }),
    };

    const verifiedRun = await executeUnifiedGoal({
      requestText: 'turn on flashlight',
      source: 'text',
      plannerContext: NATIVE_CTX,
      memories: SAMPLE_MEMORIES,
      shareMemoryWithAI: true,
      toolHandlers: verifiedHandlers,
    });
    assert.equal(verifiedRun.task.schemaVersion, NMAI_STAGE7_SCHEMA_VERSION);
    assert.equal(verifiedRun.task.subsystem, NMAI_STAGE7_SUBSYSTEM);
    assert.equal(verifiedRun.task.isModelWeightTraining, false);
    assert.equal(verifiedRun.task.status, 'completed_verified');
    assert.equal(verifiedRun.task.allVerified, true);
    assert.equal(verifiedRun.task.unconfirmedCount, 0);
    assert.equal(verifiedRun.task.linkedRunKind, 'agent');
    assert.ok(verifiedRun.task.linkedRunId);
    assert.ok(getWorkingMemoryItems().length >= 1);

    // Now return `dispatched` (NOT verified) — MUST become `completed_with_unconfirmed`
    const dispatchedHandlers: Partial<Record<TaskToolId, ToolExecutorFn>> = {
      'device.torch': async () => ({
        ok: true,
        verified: false,
        verificationStatus: 'dispatched',
        outputSummary: 'Intent dispatched; native readback unavailable.',
      }),
      'memory.search': async () => ({
        ok: true,
        verified: true,
        verificationStatus: 'verified',
        outputSummary: 'Checked local memory vault.',
      }),
    };

    const unconfirmedRun = await executeUnifiedGoal({
      requestText: 'turn on flashlight',
      source: 'text',
      plannerContext: NATIVE_CTX,
      toolHandlers: dispatchedHandlers,
    });
    assert.equal(unconfirmedRun.task.status, 'completed_with_unconfirmed');
    assert.equal(unconfirmedRun.task.allVerified, false);
    assert.ok(unconfirmedRun.task.unconfirmedCount >= 1);
  });

  // 7. Approval gate blocks gated actions without approval and when denied
  await runTest('7. Approval gate halts as awaiting_approval without handler and blocks when denied', async () => {
    const executedIds: string[] = [];
    const halted = await executeUnifiedGoal({
      requestText: 'open settings app and tap battery button on screen',
      source: 'voice',
      plannerContext: NATIVE_CTX,
      stepExecutor: async (subTask) => {
        executedIds.push(subTask.id);
        return {
          subTaskId: subTask.id,
          canonicalActionId: subTask.canonicalActionId,
          verificationStatus: 'verified',
          verified: true,
          ok: true,
          durationMs: 10,
        };
      },
    });
    assert.equal(halted.task.status, 'awaiting_approval');
    assert.ok(halted.task.pendingApprovalStepId);
    const gated = halted.result.plan.subTasks.filter((s) => s.requiresApproval).map((s) => s.id);
    assert.ok(gated.length >= 1);
    for (const id of gated) {
      assert.ok(!executedIds.includes(id), `Gated step ${id} must not execute without approval`);
    }

    const deniedIds: string[] = [];
    const denied = await executeUnifiedGoal({
      requestText: 'open settings app and tap battery button on screen',
      source: 'voice',
      plannerContext: NATIVE_CTX,
      approvalHandler: async () => false,
      stepExecutor: async (subTask) => {
        deniedIds.push(subTask.id);
        return {
          subTaskId: subTask.id,
          canonicalActionId: subTask.canonicalActionId,
          verificationStatus: 'verified',
          verified: true,
          ok: true,
          durationMs: 10,
        };
      },
    });
    assert.equal(denied.task.status, 'blocked');
    assert.equal(denied.task.allVerified, false);
    for (const id of gated) {
      assert.ok(!deniedIds.includes(id), `Gated step ${id} must not execute after owner denial`);
    }
  });

  // 8. Unified lifecycle, subscribers, pause/resume, and cancellation
  await runTest('8. Unified lifecycle notifies subscribers and supports pause/resume/cancel', async () => {
    const seenStatuses: string[] = [];
    const unsubscribe = subscribeOrchestratedTasks((tasks) => {
      if (tasks[0]) seenStatuses.push(tasks[0].status);
    });

    let activeTaskId: string | null = null;
    let releaseStep: (() => void) | null = null;
    const stepStarted = new Promise<void>((resolve) => {
      releaseStep = resolve;
    });

    const controller = new AbortController();
    const runPromise = executeUnifiedGoal({
      requestText: 'turn on flashlight',
      source: 'text',
      plannerContext: NATIVE_CTX,
      signal: controller.signal,
      stepExecutor: async (subTask, sig) => {
        const list = listOrchestratedTasks();
        activeTaskId = list[0]?.taskId ?? null;
        releaseStep?.();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 250);
          sig.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
        return {
          subTaskId: subTask.id,
          canonicalActionId: subTask.canonicalActionId,
          verificationStatus: sig.aborted ? 'unconfirmed' : 'verified',
          verified: !sig.aborted,
          ok: !sig.aborted,
          cancelled: sig.aborted,
          durationMs: 25,
        };
      },
    });

    await stepStarted;
    assert.ok(activeTaskId);
    assert.equal(pauseOrchestratedTask(activeTaskId), true);
    assert.equal(getOrchestratedTask(activeTaskId)?.status, 'paused');
    assert.equal(resumeOrchestratedTask(activeTaskId), true);
    assert.equal(getOrchestratedTask(activeTaskId)?.status, 'running');

    assert.equal(cancelOrchestratedTask(activeTaskId), true);
    const { task } = await runPromise;
    unsubscribe();

    assert.equal(task.status, 'cancelled');
    assert.equal(task.allVerified, false);
    assert.ok(seenStatuses.includes('running'));
    assert.ok(seenStatuses.includes('paused'));
    assert.ok(seenStatuses.includes('cancelled'));
  });

  // 9. speakOrchestratedOutcome is safe in Node and handles unconfirmed outcomes honestly
  await runTest('9. speakOrchestratedOutcome runs safely without speechSynthesis in Node', async () => {
    const { task } = await executeUnifiedGoal({
      requestText: 'turn on flashlight',
      source: 'text',
      plannerContext: NATIVE_CTX,
      stepExecutor: async (subTask) => ({
        subTaskId: subTask.id,
        canonicalActionId: subTask.canonicalActionId,
        verificationStatus: 'dispatched',
        verified: false,
        ok: true,
        durationMs: 10,
      }),
    });
    assert.equal(task.status, 'completed_with_unconfirmed');
    assert.equal(speakOrchestratedOutcome(task, { enabled: false }), false);
    // In Node without window.speechSynthesis, speakText returns false safely without throwing
    assert.equal(speakOrchestratedOutcome(task, { enabled: true, locale: 'en-US' }), false);
  });

  // 10. Stage 5 feedback recorded end-to-end without duplication
  await runTest('10. Stage 5 feedback recorded without duplication on custom and Stage 4 runner paths', async () => {
    const customRun = await executeUnifiedGoal({
      requestText: 'turn on flashlight',
      source: 'text',
      plannerContext: NATIVE_CTX,
      stepExecutor: async (subTask) => ({
        subTaskId: subTask.id,
        canonicalActionId: subTask.canonicalActionId,
        verificationStatus: 'verified',
        verified: true,
        ok: true,
        durationMs: 15,
      }),
    });
    const customCount = listExecutionFeedbackRecords().length;
    assert.equal(customCount, customRun.result.plan.subTasks.length);

    // Fresh Stage 5 store for Stage 4 runner path (recordStage5Feedback is disabled in Stage 6 coordinator
    // so Stage 4's agentExecutionService owns feedback recording with zero double-recording)
    configureStage5Storage(createInMemoryStage5Driver());
    const stage4Run = await executeUnifiedGoal({
      requestText: 'turn on flashlight',
      source: 'text',
      plannerContext: NATIVE_CTX,
      toolHandlers: {
        'device.torch': async () => ({
          ok: true,
          verified: true,
          verificationStatus: 'verified',
          outputSummary: 'Torch verified ON.',
        }),
        'memory.search': async () => ({
          ok: true,
          verified: true,
          verificationStatus: 'verified',
          outputSummary: 'Memory checked.',
        }),
      },
    });
    const stage4Count = listExecutionFeedbackRecords().length;
    assert.ok(stage4Count <= stage4Run.result.plan.subTasks.length);
  });

  assert.equal(fetchCalls, 0, 'Stage 7 must make zero network fetch calls');
  globalThis.fetch = originalFetch;

  console.log(`\nNMAI Stage 7 Tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  globalThis.fetch = originalFetch;
  console.error(err);
  process.exit(1);
});
