import assert from 'node:assert/strict';
import {
  cancelExecution,
  pauseExecution,
  recoverInterruptedRuns,
  resolveStepApproval,
  resumeExecution,
  saveExecutionRuns,
  startPlanExecution,
  loadExecutionRuns,
} from '../src/modules/planner/agentExecutionService';
import { REAL_TOOL_EXECUTORS, validateToolExecutionResult } from '../src/modules/planner/toolExecutors';
import { ALL_TOOL_IDS } from '../src/modules/planner/toolCatalog';
import { analyzeTaskRequest } from '../src/modules/planner/taskPlannerService';
import type { PlannerContext, PlanStep, TaskPlan, TaskToolId } from '../src/modules/planner/taskPlannerTypes';
import type { ExecutionRunSnapshot } from '../src/modules/planner/executionTypes';

// Minimal in-memory localStorage mock for Node.js tests
const memStore = new Map<string, string>();
(globalThis as unknown as { window: { localStorage: Storage } }).window = {
  localStorage: {
    get length() { return memStore.size; },
    clear() { memStore.clear(); },
    getItem(k: string) { return memStore.get(k) ?? null; },
    key(i: number) { return Array.from(memStore.keys())[i] ?? null; },
    removeItem(k: string) { memStore.delete(k); },
    setItem(k: string, v: string) { memStore.set(k, v); },
  },
};

const FULL_CTX: PlannerContext = {
  isNativeAndroid: true,
  isOnline: true,
  serverOnline: true,
  permissions: {
    accessibility: true,
    camera: true,
    microphone: true,
    notifications: true,
    overlay: true,
  },
};

function makePlan(id: string, steps: Array<Partial<PlanStep> & { id: string; requiredTool: TaskToolId }>): TaskPlan {
  const fullSteps: PlanStep[] = steps.map((s, idx) => ({
    id: s.id,
    order: idx + 1,
    objective: s.objective ?? `Step ${s.id}`,
    agent: s.agent ?? 'orchestrator',
    requiredTool: s.requiredTool,
    dependencies: s.dependencies ?? [],
    expectedResult: s.expectedResult ?? `Result for ${s.id}`,
    canRunIndependently: s.canRunIndependently ?? false,
    parallelGroup: s.parallelGroup ?? 0,
    requiresApproval: s.requiresApproval ?? false,
    status: 'PLANNED',
  }));
  return {
    id,
    schemaVersion: 1,
    executionMode: 'plan-only',
    source: 'local-deterministic',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    summary: `Test plan ${id}`,
    analysis: analyzeTaskRequest(`Test plan ${id}`),
    priority: 'normal',
    steps: fullSteps,
    validation: { valid: true, status: 'valid', issues: [], unavailableTools: [], checkedAt: new Date().toISOString() },
    totalWaves: 1,
    status: 'PLANNED',
    disclaimer: 'Plan only.',
  };
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`PASS ${passed}: ${name}`);
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await test('REAL_TOOL_EXECUTORS covers all 18 registered catalog tools', () => {
    assert.equal(ALL_TOOL_IDS.length, 18);
    for (const toolId of ALL_TOOL_IDS) {
      assert.equal(typeof REAL_TOOL_EXECUTORS[toolId], 'function', `Missing executor for ${toolId}`);
    }
  });

  await test('Output validator rejects unverified or empty tool results', () => {
    assert.equal(validateToolExecutionResult({ ok: true, verified: false, outputSummary: 'Done' }).valid, false);
    assert.equal(validateToolExecutionResult({ ok: true, verified: true, outputSummary: '   ' }).valid, false);
    assert.equal(validateToolExecutionResult({ ok: false, verified: true, outputSummary: 'Fail' }).valid, false);
    assert.equal(validateToolExecutionResult({ ok: true, verified: true, outputSummary: 'Verified OK' }).valid, true);
  });

  await test('Executes independent steps in parallel and respects DAG dependencies', async () => {
    const plan = makePlan('p-parallel', [
      { id: 'a', requiredTool: 'memory.search', dependencies: [] },
      { id: 'b', requiredTool: 'device.diagnostics', dependencies: [] },
      { id: 'c', requiredTool: 'verify.outcome', dependencies: ['a', 'b'] },
    ]);

    let active = 0;
    let maxActive = 0;
    const order: string[] = [];

    const snap = await startPlanExecution(plan, {
      context: FULL_CTX,
      toolHandlers: {
        'memory.search': async () => {
          active++; maxActive = Math.max(maxActive, active);
          await delay(40);
          order.push('a'); active--;
          return { ok: true, verified: true, outputSummary: 'Memory OK' };
        },
        'device.diagnostics': async () => {
          active++; maxActive = Math.max(maxActive, active);
          await delay(40);
          order.push('b'); active--;
          return { ok: true, verified: true, outputSummary: 'Diag OK' };
        },
        'verify.outcome': async () => {
          order.push('c');
          return { ok: true, verified: true, outputSummary: 'Verified a+b' };
        },
      },
    });

    assert.equal(snap.status, 'completed');
    assert.equal(snap.progressPct, 100);
    assert.equal(maxActive, 2, 'Steps a and b must overlap concurrently');
    assert.equal(order[2], 'c', 'Dependent step c must execute after a and b');
  });

  await test('Refuses to mark step SUCCESS when tool returns ok=true with verified=false', async () => {
    const plan = makePlan('p-unverified', [
      { id: 'u1', requiredTool: 'memory.search', dependencies: [] },
      { id: 'u2', requiredTool: 'verify.outcome', dependencies: ['u1'] },
    ]);
    const snap = await startPlanExecution(plan, {
      context: FULL_CTX,
      toolHandlers: {
        'memory.search': async () => ({ ok: true, verified: false, outputSummary: 'Pretend done' }),
      },
    });
    assert.equal(snap.stepStates.u1.state, 'FAILED');
    assert.equal(snap.stepStates.u1.errorCode, 'UNVERIFIED_OUTPUT');
    assert.equal(snap.stepStates.u2.state, 'SKIPPED');
  });

  await test('Retries retryable transient failures with bounded attempts and succeeds on retry', async () => {
    let calls = 0;
    const plan = makePlan('p-retry', [
      { id: 'r1', requiredTool: 'ai.chat', dependencies: [] },
    ]);
    const snap = await startPlanExecution(plan, {
      context: FULL_CTX,
      maxRetries: 2,
      retryDelayMs: 10,
      toolHandlers: {
        'ai.chat': async () => {
          calls++;
          if (calls < 2) {
            return { ok: false, verified: false, retryable: true, errorMessage: 'Temporary 503', outputSummary: '503' };
          }
          return { ok: true, verified: true, outputSummary: 'AI response verified' };
        },
      },
    });
    assert.equal(calls, 2);
    assert.equal(snap.stepStates.r1.state, 'SUCCESS');
    assert.equal(snap.stepStates.r1.attempts, 2);
  });

  await test('Skips dependent steps on prerequisite failure while independent sibling still runs', async () => {
    const plan = makePlan('p-skip', [
      { id: 'fail1', requiredTool: 'memory.search', dependencies: [] },
      { id: 'dep1', requiredTool: 'ai.chat', dependencies: ['fail1'] },
      { id: 'sib1', requiredTool: 'device.diagnostics', dependencies: [] },
    ]);
    const snap = await startPlanExecution(plan, {
      context: FULL_CTX,
      maxRetries: 0,
      toolHandlers: {
        'memory.search': async () => ({ ok: false, verified: false, retryable: false, errorMessage: 'Disk error', outputSummary: 'Failed' }),
        'ai.chat': async () => ({ ok: true, verified: true, outputSummary: 'Should not run' }),
        'device.diagnostics': async () => ({ ok: true, verified: true, outputSummary: 'Sibling OK' }),
      },
    });
    assert.equal(snap.status, 'completed_with_errors');
    assert.equal(snap.stepStates.fail1.state, 'FAILED');
    assert.equal(snap.stepStates.dep1.state, 'SKIPPED');
    assert.ok(snap.stepStates.dep1.skippedReason?.includes('fail1'));
    assert.equal(snap.stepStates.sib1.state, 'SUCCESS');
  });

  await test('Handles unavailable native-only and offline tools honestly before execution', async () => {
    const plan = makePlan('p-unavail', [
      { id: 't1', requiredTool: 'device.torch', dependencies: [] },
      { id: 't2', requiredTool: 'ai.chat', dependencies: [] },
    ]);
    const snap = await startPlanExecution(plan, {
      context: { isNativeAndroid: false, isOnline: false, serverOnline: false },
    });
    assert.equal(snap.status, 'failed');
    assert.equal(snap.stepStates.t1.state, 'FAILED');
    assert.equal(snap.stepStates.t1.errorCode, 'NATIVE_ONLY');
    assert.equal(snap.stepStates.t2.state, 'FAILED');
    assert.equal(snap.stepStates.t2.errorCode, 'REQUIRES_ONLINE');
  });

  await test('Timeout aborts stalled step with retryable TIMEOUT error code', async () => {
    const plan = makePlan('p-timeout', [
      { id: 'slow', requiredTool: 'ai.chat', dependencies: [] },
    ]);
    const snap = await startPlanExecution(plan, {
      context: FULL_CTX,
      maxRetries: 0,
      stepTimeoutMs: 25,
      toolHandlers: {
        'ai.chat': async ({ signal }) => {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 200);
            signal.addEventListener('abort', () => {
              clearTimeout(t);
              resolve();
            }, { once: true });
          });
          return { ok: true, verified: true, outputSummary: 'Too late' };
        },
      },
    });
    assert.equal(snap.stepStates.slow.state, 'FAILED');
    assert.equal(snap.stepStates.slow.errorCode, 'TIMEOUT');
  });

  await test('Prevents duplicate concurrent execution of the same planId', async () => {
    const plan = makePlan('p-dup-lock', [
      { id: 'x1', requiredTool: 'memory.search', dependencies: [] },
    ]);
    const firstPromise = startPlanExecution(plan, {
      context: FULL_CTX,
      toolHandlers: {
        'memory.search': async () => {
          await delay(60);
          return { ok: true, verified: true, outputSummary: 'Done' };
        },
      },
    });
    await assert.rejects(() => startPlanExecution(plan, { context: FULL_CTX }), /already executing/i);
    const snap = await firstPromise;
    assert.equal(snap.status, 'completed');
  });

  await test('Pause and Resume work cleanly without duplicating completed steps', async () => {
    let runIdCaptured = '';
    const counts = { s1: 0, s2: 0 };
    const plan = makePlan('p-pause', [
      { id: 's1', requiredTool: 'memory.search', dependencies: [] },
      { id: 's2', requiredTool: 'device.diagnostics', dependencies: ['s1'] },
    ]);
    const promise = startPlanExecution(plan, {
      context: FULL_CTX,
      onUpdate: (snap) => {
        runIdCaptured = snap.runId;
        if (snap.stepStates.s1.state === 'RUNNING') {
          pauseExecution(snap.runId);
        }
      },
      toolHandlers: {
        'memory.search': async () => {
          counts.s1++;
          await delay(30);
          return { ok: true, verified: true, outputSummary: 'S1 done' };
        },
        'device.diagnostics': async () => {
          counts.s2++;
          return { ok: true, verified: true, outputSummary: 'S2 done' };
        },
      },
    });
    await delay(80);
    assert.equal(counts.s2, 0, 's2 must wait while paused');
    resumeExecution(runIdCaptured);
    const snap = await promise;
    assert.equal(snap.status, 'completed');
    assert.equal(counts.s1, 1);
    assert.equal(counts.s2, 1);
  });

  await test('Cancel aborts remaining steps and marks them CANCELLED', async () => {
    const plan = makePlan('p-cancel', [
      { id: 'c1', requiredTool: 'memory.search', dependencies: [] },
      { id: 'c2', requiredTool: 'device.diagnostics', dependencies: ['c1'] },
    ]);
    const promise = startPlanExecution(plan, {
      context: FULL_CTX,
      onUpdate: (snap) => {
        if (snap.stepStates.c1.state === 'RUNNING') {
          cancelExecution(snap.runId);
        }
      },
      toolHandlers: {
        'memory.search': async () => {
          await delay(40);
          return { ok: true, verified: true, outputSummary: 'Finished late' };
        },
        'device.diagnostics': async () => ({ ok: true, verified: true, outputSummary: 'Should not run' }),
      },
    });
    const snap = await promise;
    assert.equal(snap.status, 'cancelled');
    assert.equal(snap.stepStates.c2.state, 'CANCELLED');
  });

  await test('Approval gate waits for explicit approval or skips when rejected', async () => {
    const plan = makePlan('p-approve', [
      { id: 'ap1', requiredTool: 'memory.search', objective: 'Delete file old_notes.txt', requiresApproval: true, dependencies: [] },
    ]);
    let seenApproval = false;
    const rejectedPromise = startPlanExecution(plan, {
      context: FULL_CTX,
      onUpdate: (snap) => {
        if (snap.status === 'awaiting_approval' && snap.pendingApprovalStepId === 'ap1' && !seenApproval) {
          seenApproval = true;
          resolveStepApproval(snap.runId, 'ap1', false);
        }
      },
      toolHandlers: {
        'memory.search': async () => ({ ok: true, verified: true, outputSummary: 'Should NOT execute' }),
      },
    });
    const rejectedSnap = await rejectedPromise;
    assert.equal(rejectedSnap.stepStates.ap1.state, 'SKIPPED');

    let approvedOnce = false;
    const approvedPromise = startPlanExecution(makePlan('p-approve-2', [
      { id: 'ap2', requiredTool: 'memory.search', objective: 'Delete file temp.txt', requiresApproval: true, dependencies: [] },
    ]), {
      context: FULL_CTX,
      onUpdate: (snap) => {
        if (snap.status === 'awaiting_approval' && snap.pendingApprovalStepId === 'ap2' && !approvedOnce) {
          approvedOnce = true;
          resolveStepApproval(snap.runId, 'ap2', true);
        }
      },
      toolHandlers: {
        'memory.search': async () => ({ ok: true, verified: true, outputSummary: 'Approved & executed' }),
      },
    });
    const approvedSnap = await approvedPromise;
    assert.equal(approvedSnap.stepStates.ap2.state, 'SUCCESS');
  });

  await test('Restart recovery transitions running run to interrupted and prevents duplicate actions', async () => {
    const stuck: ExecutionRunSnapshot = {
      runId: 'run-stuck-1',
      planId: 'p-recover',
      planObjective: 'Recover test',
      status: 'running',
      executionMode: 'controlled',
      currentStepIds: ['k2'],
      stepStates: {
        k1: {
          stepId: 'k1', order: 1, objective: 'Done before crash', requiredTool: 'memory.search',
          dependencies: [], state: 'SUCCESS', attempts: 1, maxAttempts: 3, requiresApproval: false,
          verified: true, outputSummary: 'Saved', signature: 'k1::memory.search',
        },
        k2: {
          stepId: 'k2', order: 2, objective: 'Running during crash', requiredTool: 'device.diagnostics',
          dependencies: ['k1'], state: 'RUNNING', attempts: 1, maxAttempts: 3, requiresApproval: false,
          verified: false, signature: 'k2::device.diagnostics',
        },
      },
      totalSteps: 2, completedCount: 1, failedCount: 0, skippedCount: 0, cancelledCount: 0, progressPct: 50,
      startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      completedSignatures: ['k1::memory.search'], logs: [],
    };
    saveExecutionRuns([stuck]);
    recoverInterruptedRuns();

    const recovered = loadExecutionRuns().find((r) => r.runId === 'run-stuck-1')!;
    assert.equal(recovered.status, 'interrupted');
    assert.equal(recovered.stepStates.k1.state, 'SUCCESS');
    assert.equal(recovered.stepStates.k2.state, 'FAILED');
    assert.equal(recovered.stepStates.k2.errorCode, 'INTERRUPTED');

    let k1Executions = 0;
    let k2Executions = 0;
    const resumed = await startPlanExecution(
      makePlan('p-recover', [
        { id: 'k1', requiredTool: 'memory.search', dependencies: [] },
        { id: 'k2', requiredTool: 'device.diagnostics', dependencies: ['k1'] },
      ]),
      {
        context: FULL_CTX,
        alreadyCompletedSignatures: recovered.completedSignatures,
        toolHandlers: {
          'memory.search': async () => { k1Executions++; return { ok: true, verified: true, outputSummary: 'Dup!' }; },
          'device.diagnostics': async () => { k2Executions++; return { ok: true, verified: true, outputSummary: 'Recovered OK' }; },
        },
      }
    );
    assert.equal(resumed.status, 'completed');
    assert.equal(k1Executions, 0, 'Already-completed k1 must NOT re-execute');
    assert.equal(k2Executions, 1, 'Interrupted k2 must execute once');
  });

  console.log(`ALL_AGENT_EXECUTION_TESTS_PASSED=${passed}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
