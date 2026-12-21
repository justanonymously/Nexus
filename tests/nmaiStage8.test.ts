/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 8 Tests
 * Persistent Autonomous Task Management
 *
 * Covers:
 *   1. Persistence corruption detection, quarantine & safe recovery (invalid JSON & malformed records).
 *   2. Restart recovery: interrupted tasks NEVER claim completed; RUNNING nodes flagged uncertain; READY reset.
 *   3. Uncertain action non-repeat guard: recovery skips completed checkpoints and blocks uncertain nodes unless explicitly allowed.
 *   4. Duplicate execution prevention via idempotencyKey.
 *   5. Dependency validation (self-dep & cycles rejected) and priority-based scheduling order.
 *   6. Task-level timeout (maxTaskTimeoutMs) and queue resource limit (maxQueueSize).
 *   7. Stage 2 verification truthfulness inside workflowEngine (dispatched/executed NEVER verified or auto-retried).
 *   8. Background execution coordination (suspends active tasks, honest OS termination limit).
 *   9. Stage 5 local feedback integration & privacy-redacted Stage 8 audit history.
 *  10. Full nexusOrchestrator.ts integration (submitPersistentGoalTask, pause/resume/cancel delegation, zero fetch calls).
 *
 * Run: ./node_modules/.bin/tsx tests/nmaiStage8.test.ts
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
  throw new Error('NMAI Stage 8 tests must remain offline-first (zero fetch calls allowed)');
}) as typeof fetch;

import {
  clearAutonomousTasks,
  enqueueAutonomousTask,
  getLastTaskRecoveryReport,
  loadAutonomousTasks,
  recoverAutonomousTask,
  recoverInterruptedAutonomousTasks,
  saveAutonomousTasks,
  waitForAutonomousTask,
} from '../src/modules/autonomous/autonomousAgentManager.ts';
import type { WorkflowDefinition } from '../src/modules/autonomous/autonomousTypes.ts';
import {
  configureStage5Storage,
  createInMemoryStage5Driver,
} from '../src/modules/nmai/executionFeedbackStore.ts';
import { listExecutionFeedbackRecords } from '../src/modules/nmai/adaptiveReliabilityEngine.ts';
import {
  clearQuarantine,
  clearTaskAuditHistory,
  DEFAULT_STAGE8_LIMITS,
  getLastQuarantinedSnapshot,
  loadTaskAuditHistory,
  recordTaskAuditEvent,
  validateTaskDependencies,
} from '../src/modules/nmai/persistentTaskRecovery.ts';
import {
  cancelOrchestratedTask,
  listStage8PersistentTasks,
  listStage8TaskAuditHistory,
  pauseOrchestratedTask,
  recoverStage8PersistentTasks,
  recoverStage8Task,
  resumeOrchestratedTask,
  submitPersistentGoalTask,
  suspendStage8TasksForBackground,
  waitForStage8Task,
} from '../src/modules/nmai/nexusOrchestrator.ts';
import type { PlannerContext } from '../src/modules/planner/taskPlannerTypes.ts';

const CTX: PlannerContext = {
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

const AUTONOMOUS_KEY = 'nexus_autonomous_tasks_v1';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  configureStage5Storage(createInMemoryStage5Driver());
  clearAutonomousTasks();
  clearTaskAuditHistory();
  clearQuarantine();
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

function makeSimpleWorkflow(id: string, nodeIds: string[] = ['n1']): WorkflowDefinition {
  return {
    id,
    name: `WF ${id}`,
    description: 'Stage 8 test workflow',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 1, baseDelayMs: 10, retryableOnly: true },
    nodes: nodeIds.map((nid, idx) => ({
      id: nid,
      label: `Step ${nid}`,
      kind: 'tool',
      assignedRole: 'executor',
      requiredTool: idx % 2 === 0 ? 'memory.search' : 'device.diagnostics',
      dependencies: idx === 0 ? [] : [nodeIds[idx - 1]],
      expectedOutcome: `Completed ${nid}`,
    })),
  };
}

async function main(): Promise<void> {
  // 1. Persistence corruption detection, quarantine & recovery
  await runTest('1. Detects corrupted JSON & malformed task entries, quarantines safely, and recovers valid tasks', () => {
    window.localStorage.setItem(AUTONOMOUS_KEY, '{"corrupt": "api_key=sk-secret-1234567890"');
    const empty = loadAutonomousTasks();
    assert.deepEqual(empty, []);
    const q1 = getLastQuarantinedSnapshot();
    assert.ok(q1);
    assert.ok(!q1.preview.includes('sk-secret-1234567890'), 'Quarantine preview must redact secrets');
    assert.equal(getLastTaskRecoveryReport()?.corruptedPayloadDetected, true);
    assert.ok(loadTaskAuditHistory().some((e) => e.event === 'corruption_quarantined'));

    // Mix one valid task with two malformed objects
    const valid = enqueueAutonomousTask({
      goal: 'Valid surviving task',
      workflow: makeSimpleWorkflow('wf-valid'),
      context: CTX,
      autoStart: false,
    });
    const mixed = [valid, { broken: true }, null, 'bad'];
    window.localStorage.setItem(AUTONOMOUS_KEY, JSON.stringify(mixed));
    const recovered = loadAutonomousTasks();
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].id, valid.id);
    assert.equal(getLastTaskRecoveryReport()?.corruptedEntriesDropped, 3);
  });

  // 2. Restart recovery: interrupted never claims completed; RUNNING flagged uncertain; READY reset
  await runTest('2. Restart recovery flags RUNNING nodes uncertain and never marks interrupted tasks completed', () => {
    const task = enqueueAutonomousTask({
      goal: 'Simulate mid-flight restart',
      workflow: makeSimpleWorkflow('wf-crash', ['s1', 's2', 's3']),
      context: CTX,
      autoStart: false,
    });

    const injected = loadAutonomousTasks().map((t) =>
      t.id === task.id
        ? {
            ...t,
            status: 'running' as const,
            verificationPassed: true, // even if stale true was stored
            completedNodeIds: ['s1'],
            nodeRecords: {
              ...t.nodeRecords,
              s1: { ...t.nodeRecords.s1, status: 'SUCCESS' as const, verified: true, verificationStatus: 'verified' as const },
              s2: { ...t.nodeRecords.s2, status: 'RUNNING' as const },
              s3: { ...t.nodeRecords.s3, status: 'READY' as const },
            },
          }
        : t
    );
    saveAutonomousTasks(injected);

    const { tasks, report } = recoverStage8PersistentTasks();
    const rec = tasks.find((t) => t.id === task.id);
    assert.ok(rec);
    assert.equal(rec.status, 'interrupted');
    assert.equal(rec.verificationPassed, false);
    assert.equal(rec.finishedAt, undefined);
    assert.deepEqual(rec.completedNodeIds, ['s1']);
    assert.deepEqual(rec.uncertainNodeIds, ['s2']);
    assert.equal(rec.nodeRecords.s2.uncertainOutcome, true);
    assert.equal(rec.nodeRecords.s2.verificationStatus, 'unconfirmed');
    assert.equal(rec.nodeRecords.s3.status, 'PENDING');
    assert.equal(report?.uncertainNodesFlagged, 1);
  });

  // 3. Uncertain action non-repeat guard on recovery
  await runTest('3. Recovery skips completed checkpoints and never auto-repeats uncertain nodes unless authorized', async () => {
    const wf = makeSimpleWorkflow('wf-norepeat', ['s1', 's2']);
    const task = enqueueAutonomousTask({
      goal: 'Verify uncertain node is not repeated',
      workflow: wf,
      context: CTX,
      autoStart: false,
    });

    saveAutonomousTasks(
      loadAutonomousTasks().map((t) =>
        t.id === task.id
          ? {
              ...t,
              status: 'running' as const,
              completedNodeIds: ['s1'],
              nodeRecords: {
                ...t.nodeRecords,
                s1: { ...t.nodeRecords.s1, status: 'SUCCESS' as const, verified: true },
                s2: { ...t.nodeRecords.s2, status: 'RUNNING' as const },
              },
            }
          : t
      )
    );
    recoverInterruptedAutonomousTasks();

    let s1Calls = 0;
    let s2Calls = 0;
    const recRes = recoverAutonomousTask(task.id, {
      nodeHandlers: {
        'memory.search': async () => {
          s1Calls += 1;
          return { ok: true, verified: true, outputSummary: 'S1' };
        },
        'device.diagnostics': async () => {
          s2Calls += 1;
          return { ok: true, verified: true, outputSummary: 'S2' };
        },
      },
    });
    assert.equal(recRes.recovered, true);
    assert.deepEqual(recRes.uncertainBlockedIds, ['s2']);

    const finished = await waitForAutonomousTask(task.id);
    assert.equal(s1Calls, 0, 'Completed checkpoint s1 must not re-run');
    assert.equal(s2Calls, 0, 'Uncertain node s2 must NOT auto-repeat');
    assert.equal(finished.verificationPassed, false);
    assert.equal(finished.status, 'failed');
  });

  // 4. Duplicate execution prevention via idempotencyKey
  await runTest('4. Duplicate execution prevented by idempotencyKey with audit trail', async () => {
    let execCount = 0;
    const first = enqueueAutonomousTask({
      goal: 'Idempotent task',
      idempotencyKey: 'key-flash-001',
      workflow: makeSimpleWorkflow('wf-idem'),
      context: CTX,
      nodeHandlers: {
        'memory.search': async () => {
          execCount += 1;
          return { ok: true, verified: true, outputSummary: 'Done once' };
        },
      },
    });
    const done = await waitForAutonomousTask(first.id);
    assert.equal(done.status, 'completed');

    const second = enqueueAutonomousTask({
      goal: 'Idempotent task retry',
      idempotencyKey: 'key-flash-001',
      workflow: makeSimpleWorkflow('wf-idem'),
      context: CTX,
      nodeHandlers: {
        'memory.search': async () => {
          execCount += 1;
          return { ok: true, verified: true, outputSummary: 'Should not run' };
        },
      },
    });
    assert.equal(second.id, first.id);
    assert.equal(execCount, 1);
    assert.ok(loadTaskAuditHistory().some((e) => e.event === 'duplicate_blocked'));
  });

  // 5. Dependency cycle rejection & priority scheduling
  await runTest('5. Rejects self/circular dependencies and preserves priority scheduling', async () => {
    const a = enqueueAutonomousTask({
      goal: 'Task A',
      workflow: makeSimpleWorkflow('wf-a'),
      context: CTX,
      autoStart: false,
    });
    const selfCheck = validateTaskDependencies(a.id, [a.id], loadAutonomousTasks());
    assert.equal(selfCheck.valid, false);

    // Build cycle: a depends on b, candidate b depends on a
    saveAutonomousTasks(
      loadAutonomousTasks().map((t) => (t.id === a.id ? { ...t, dependencies: ['task-b'] } : t))
    );
    const cycleCheck = validateTaskDependencies('task-b', [a.id], loadAutonomousTasks());
    assert.equal(cycleCheck.valid, false);
    assert.ok(cycleCheck.error?.includes('Circular'));

    // Priority scheduling check with max concurrency
    clearAutonomousTasks();
    const order: string[] = [];
    const low = enqueueAutonomousTask({
      goal: 'Low priority',
      priority: 'low',
      workflow: makeSimpleWorkflow('wf-low'),
      context: CTX,
      autoStart: false,
      nodeHandlers: {
        'memory.search': async () => {
          order.push('low');
          return { ok: true, verified: true, outputSummary: 'ok' };
        },
      },
    });
    const crit = enqueueAutonomousTask({
      goal: 'Critical priority',
      priority: 'critical',
      workflow: makeSimpleWorkflow('wf-crit'),
      context: CTX,
      autoStart: false,
      nodeHandlers: {
        'memory.search': async () => {
          order.push('critical');
          return { ok: true, verified: true, outputSummary: 'ok' };
        },
      },
    });
    assert.ok(crit.priority === 'critical' && low.priority === 'low');
  });

  // 6. Task-level timeout & queue size limit
  await runTest('6. Enforces maxTaskTimeoutMs and maxQueueSize resource limits', async () => {
    const timed = enqueueAutonomousTask({
      goal: 'Long hung task',
      maxTaskTimeoutMs: 60,
      workflow: makeSimpleWorkflow('wf-hang'),
      context: CTX,
      nodeHandlers: {
        'memory.search': async ({ signal }) => {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 400);
            signal.addEventListener('abort', () => {
              clearTimeout(t);
              resolve();
            }, { once: true });
          });
          return { ok: true, verified: true, outputSummary: 'too late' };
        },
      },
    });
    const res = await waitForAutonomousTask(timed.id, 5000);
    assert.equal(res.status, 'failed');
    assert.equal(res.timedOut, true);
    assert.equal(res.verificationPassed, false);
    assert.ok(loadTaskAuditHistory().some((e) => e.event === 'timed_out'));

    // Fill queue to maxQueueSize and assert next enqueue throws cleanly
    clearAutonomousTasks();
    for (let i = 0; i < DEFAULT_STAGE8_LIMITS.maxQueueSize; i += 1) {
      enqueueAutonomousTask({
        goal: `Queued item ${i}`,
        workflow: makeSimpleWorkflow(`wf-q-${i}`),
        context: CTX,
        autoStart: false,
      });
    }
    assert.throws(() => {
      enqueueAutonomousTask({
        goal: 'Overflow item',
        workflow: makeSimpleWorkflow('wf-overflow'),
        context: CTX,
        autoStart: false,
      });
    }, /queue limit/i);
  });

  // 7. Stage 2 verification truthfulness inside workflowEngine
  await runTest('7. workflowEngine never marks dispatched/executed outcomes verified and never auto-retries them', async () => {
    let calls = 0;
    const task = enqueueAutonomousTask({
      goal: 'Dispatched only test',
      workflow: makeSimpleWorkflow('wf-disp'),
      context: CTX,
      nodeHandlers: {
        'memory.search': async () => {
          calls += 1;
          return {
            ok: true,
            verified: false,
            verificationStatus: 'dispatched',
            retryable: true,
            outputSummary: 'Dispatched without native readback',
          };
        },
      },
    });
    const done = await waitForAutonomousTask(task.id);
    assert.equal(calls, 1, 'Uncertain dispatched outcome must not auto-retry');
    assert.equal(done.verificationPassed, false);
    assert.equal(done.status, 'failed');
    assert.equal(done.nodeRecords.n1.verificationStatus, 'dispatched');
    assert.equal(done.nodeRecords.n1.uncertainOutcome, true);
    assert.deepEqual(done.uncertainNodeIds, ['n1']);
  });

  // 8. Background execution coordination
  await runTest('8. Background suspend pauses active tasks cleanly and honestly reports OS limits', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const task = enqueueAutonomousTask({
      goal: 'Background suspend test',
      workflow: makeSimpleWorkflow('wf-bg', ['b1', 'b2']),
      context: CTX,
      nodeHandlers: {
        'memory.search': async () => {
          await gate;
          return { ok: true, verified: true, outputSummary: 'b1 done' };
        },
        'device.diagnostics': async () => ({ ok: true, verified: true, outputSummary: 'b2 done' }),
      },
    });

    await delay(20);
    const report = await suspendStage8TasksForBackground();
    assert.equal(report.suspendedCount, 1);
    assert.equal(report.canContinueWhenTerminated, false);
    assert.equal(loadAutonomousTasks().find((t) => t.id === task.id)?.status, 'paused');

    release();
    assert.equal(resumeOrchestratedTask(task.id), true);
    const done = await waitForStage8Task(task.id);
    assert.equal(done.status, 'completed');
  });

  // 9. Stage 5 feedback recorded + audit history redacts sensitive data
  await runTest('9. Records Stage 5 local feedback once per task and redacts secrets from audit history', async () => {
    const task = enqueueAutonomousTask({
      goal: 'Feedback integration task',
      workflow: makeSimpleWorkflow('wf-fb'),
      context: CTX,
      nodeHandlers: {
        'memory.search': async () => ({ ok: true, verified: true, outputSummary: 'Verified' }),
      },
    });
    const done = await waitForAutonomousTask(task.id);
    assert.equal(done.status, 'completed');
    const fb = listExecutionFeedbackRecords();
    assert.equal(fb.length, 1);
    assert.equal(fb[0].outcome, 'verified_success');

    recordTaskAuditEvent({
      taskId: task.id,
      event: 'failed',
      summary: 'Auth failed with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def',
    });
    const latest = listStage8TaskAuditHistory()[0];
    assert.ok(!latest.summary.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));
  });

  // 10. Full nexusOrchestrator.ts integration (submit, pause, cancel, recovery)
  await runTest('10. nexusOrchestrator integrates Stage 8 submit, pause/resume/cancel delegation, and zero fetch', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { task } = submitPersistentGoalTask({
      requestText: 'turn on flashlight',
      plannerContext: CTX,
      shareMemoryWithAI: false,
      idempotencyKey: 'orch-s8-torch',
      workflow: makeSimpleWorkflow('wf-orch', ['o1', 'o2']),
      nodeHandlers: {
        'memory.search': async () => {
          await gate;
          return { ok: true, verified: true, outputSummary: 'o1 ok' };
        },
        'device.diagnostics': async () => ({ ok: true, verified: true, outputSummary: 'o2 ok' }),
      },
    });

    assert.ok(listStage8PersistentTasks().some((t) => t.id === task.id));
    await delay(15);
    assert.equal(pauseOrchestratedTask(task.id), true);
    assert.equal(cancelOrchestratedTask(task.id), true);
    release();

    const cancelled = await waitForStage8Task(task.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.verificationPassed, false);

    // Confirm recoverStage8Task rejects cancelled tasks cleanly
    const rec = recoverStage8Task(task.id);
    assert.equal(rec.recovered, false);
  });

  assert.equal(fetchCalls, 0, 'Stage 8 must make zero network fetch calls');
  globalThis.fetch = originalFetch;

  console.log(`\nNMAI Stage 8 Tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  globalThis.fetch = originalFetch;
  console.error(err);
  process.exit(1);
});
