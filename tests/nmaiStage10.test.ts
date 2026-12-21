/**
 * NMAI Stage 10 Verification Suite — Reliability, Security & Resource Optimization
 *
 * Offline-first tests (0 network calls) verifying all Stage 10 hardening fixes:
 *   1. Invalid state transitions rejected (persistent & orchestrated terminal immutability)
 *   2. Duplicate execution prevention (idempotencyKey blocks duplicate enqueue)
 *   3. Timeout & cancellation propagation + AbortSignal listener cleanup
 *   4. Recovery consistency (restart preserves completed, blocks uncertain, validates override, caps attempts)
 *   5. Permission & approval enforcement (workflowEngine enforces registry approval & never auto-approves)
 *   6. Sensitive-data redaction (snapshots, audit logs, quarantine previews)
 *   7. Corrupted storage handling (Stage 5 feedback, Stage 8 tasks, Stage 9 memory fallback)
 *   8. Retry & replanning hard bounds (HARD_MAX_REPLANS = 3, HARD_MAX_RETRIES = 5)
 *   9. Resource & queue limits (maxQueueSize, maxAuditEntries)
 *  10. Concurrent task cap enforcement + Stage 10 reliability summary + Stage 9 privacy hold
 */

import assert from 'node:assert/strict';

// Offline-first in-memory localStorage mock (both globalThis & window)
const store = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, String(v));
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  clear: () => store.clear(),
  key: (i: number) => Array.from(store.keys())[i] ?? null,
  get length() {
    return store.size;
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: mockLocalStorage,
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: mockLocalStorage,
  },
});

// Zero-network guard
let fetchCalls = 0;
Object.defineProperty(globalThis, 'fetch', {
  configurable: true,
  value: async () => {
    fetchCalls += 1;
    throw new Error('Unexpected network call during offline-first Stage 10 tests');
  },
});

import type { MemoryEntry } from '../src/core/types.ts';
import type { PlannerContext } from '../src/modules/planner/taskPlannerTypes.ts';
import type { WorkflowDefinition } from '../src/modules/autonomous/autonomousTypes.ts';
import {
  cancelAutonomousTask,
  clearAutonomousTasks,
  enqueueAutonomousTask,
  loadAutonomousTasks,
  pauseAutonomousTask,
  recoverAutonomousTask,
  recoverInterruptedAutonomousTasks,
  resumeAutonomousTask,
  saveAutonomousTasks,
  waitForAutonomousTask,
} from '../src/modules/autonomous/autonomousAgentManager.ts';
import {
  DEFAULT_STAGE8_LIMITS,
  loadTaskAuditHistory,
  NMAI_STAGE8_QUARANTINE_KEY,
  recordTaskAuditEvent,
} from '../src/modules/nmai/persistentTaskRecovery.ts';
import {
  executeControlledGoal,
  HARD_MAX_REPLANS,
} from '../src/modules/nmai/autonomousDecisionCoordinator.ts';
import {
  cancelOrchestratedTask,
  clearOrchestratedTasks,
  executeUnifiedGoal,
  getStage10ReliabilitySummary,
  pauseOrchestratedTask,
  resolveOrchestratedTaskApproval,
  resumeOrchestratedTask,
  routeUserTurn,
} from '../src/modules/nmai/nexusOrchestrator.ts';
import {
  approveWorkflowStep,
  executeWorkflowTemplate,
  loadWorkflowRuns,
} from '../src/modules/nmai/workflowEngine.ts';
import { NMAI_SCHEMA_VERSION, type WorkflowTemplate } from '../src/modules/nmai/nmaiTypes.ts';
import {
  clearExecutionFeedback,
  loadStage5SnapshotWithStatus,
  STAGE5_STORAGE_KEY,
} from '../src/modules/nmai/executionFeedbackStore.ts';
import {
  getLastMemoryCorruptionReport,
  loadMemories,
} from '../src/modules/memory/memoryService.ts';
import {
  executeWithControlledRecovery,
  HARD_MAX_RETRIES,
} from '../src/modules/nmai/errorRecovery.ts';
import { buildDeviceCapabilityProfile } from '../src/modules/nmai/deviceCapabilityProfile.ts';

const basePlannerCtx: PlannerContext = {
  isNativeAndroid: true,
  isOnline: false,
  serverOnline: false,
  permissions: {
    accessibility: true,
    notifications: true,
  },
};

function makeSimpleWorkflow(id: string, nodeIds: string[]): WorkflowDefinition {
  return {
    id,
    name: `WF ${id}`,
    description: 'Stage 10 test workflow',
    version: 1,
    nodes: nodeIds.map((nid, idx) => ({
      id: nid,
      label: `Node ${nid}`,
      kind: nid === 'verify' ? 'verification' : 'tool',
      assignedRole: nid === 'verify' ? 'verifier' : 'executor',
      requiredTool: nid === 'verify' ? 'verify.outcome' : 'device.torch',
      dependencies: idx === 0 ? [] : [nodeIds[idx - 1]],
      requiresApproval: false,
      expectedOutcome: `Expected ${nid}`,
    })),
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
  };
}

function resetAll() {
  store.clear();
  clearOrchestratedTasks();
  clearExecutionFeedback();
  clearAutonomousTasks();
}

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    resetAll();
    await fn();
    console.log(`  PASS  ${name}`);
    passed += 1;
  }

  console.log('NMAI Stage 10 Verification Suite');

  // 1. Invalid state transitions rejected on completed/failed/cancelled tasks
  await test('1. Terminal persistent and orchestrated tasks reject invalid transitions', async () => {
    const task = enqueueAutonomousTask({
      goal: 'Turn on flashlight',
      workflow: makeSimpleWorkflow('wf-term', ['n1', 'verify']),
      autoStart: true,
      nodeHandlers: {
        'device.torch': async () => ({
          ok: true,
          verified: true,
          verificationStatus: 'verified',
          outputSummary: 'Torch ON',
        }),
        'verify.outcome': async () => ({
          ok: true,
          verified: true,
          verificationStatus: 'verified',
          outputSummary: 'Verified ON',
        }),
      },
    });
    const done = await waitForAutonomousTask(task.id, 5000);
    assert.equal(done.status, 'completed');

    // Completed persistent task must reject cancel/pause/resume/recover
    assert.equal(cancelAutonomousTask(task.id), false);
    assert.equal(pauseAutonomousTask(task.id), false);
    assert.equal(resumeAutonomousTask(task.id), false);
    assert.equal(recoverAutonomousTask(task.id).recovered, false);
    assert.equal(loadAutonomousTasks().find((t) => t.id === task.id)?.status, 'completed');

    // Orchestrated terminal task must reject cancel/pause/resume/approval
    const { task: orchTask } = await executeUnifiedGoal({
      requestText: 'Turn on flashlight',
      plannerContext: basePlannerCtx,
      stepExecutor: async (st) => ({
        subTaskId: st.id,
        canonicalActionId: st.canonicalActionId,
        verificationStatus: 'verified',
        verified: true,
        ok: true,
        durationMs: 5,
      }),
    });
    assert.equal(orchTask.status, 'completed_verified');
    assert.equal(cancelOrchestratedTask(orchTask.taskId), false);
    assert.equal(pauseOrchestratedTask(orchTask.taskId), false);
    assert.equal(resumeOrchestratedTask(orchTask.taskId), false);
    assert.equal(resolveOrchestratedTaskApproval(orchTask.taskId, true), false);
  });

  // 2. Duplicate execution prevention via idempotencyKey
  await test('2. Idempotency key prevents duplicate queued/completed task execution', async () => {
    let runCount = 0;
    const opts = {
      goal: 'Turn on flashlight',
      idempotencyKey: 'torch-once-key',
      workflow: makeSimpleWorkflow('wf-idem', ['n1', 'verify']),
      autoStart: true,
      nodeHandlers: {
        'device.torch': async () => {
          runCount += 1;
          return {
            ok: true,
            verified: true,
            verificationStatus: 'verified' as const,
            outputSummary: 'ON',
          };
        },
        'verify.outcome': async () => ({
          ok: true,
          verified: true,
          verificationStatus: 'verified' as const,
          outputSummary: 'OK',
        }),
      },
    };
    const first = enqueueAutonomousTask(opts);
    const second = enqueueAutonomousTask(opts);
    assert.equal(second.id, first.id);
    await waitForAutonomousTask(first.id, 5000);
    const third = enqueueAutonomousTask(opts);
    assert.equal(third.id, first.id);
    assert.equal(runCount, 1);
  });

  // 3. Timeout & cancellation propagation + AbortSignal listener cleanup
  await test('3. Workflow early-block return cleans up AbortSignal listener and respects task timeout', async () => {
    let removeCalls = 0;
    let addCalls = 0;
    const controller = new AbortController();
    const wrappedSignal = new Proxy(controller.signal, {
      get(target, prop, receiver) {
        if (prop === 'addEventListener') {
          return (...args: Parameters<AbortSignal['addEventListener']>) => {
            addCalls += 1;
            return target.addEventListener(...args);
          };
        }
        if (prop === 'removeEventListener') {
          return (...args: Parameters<AbortSignal['removeEventListener']>) => {
            removeCalls += 1;
            return target.removeEventListener(...args);
          };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    const blockedTemplate: WorkflowTemplate = {
      id: 'wf-precond-fail',
      schemaVersion: NMAI_SCHEMA_VERSION,
      version: '1.0.0',
      name: 'Needs Missing Capability',
      description: 'Test unmet precondition cleanup',
      category: 'accessibility_ui',
      riskLevel: 'high',
      offlineSupported: true,
      requiresUserApproval: false,
      accessibilityMode: 'required',
      minAndroidSdk: 24,
      maxAndroidSdk: null,
      preconditions: [
        {
          id: 'p1',
          kind: 'accessibility_enabled',
          description: 'Requires accessibility service',
        },
      ],
      requiredCapabilities: ['accessibility'],
      requiredPermissions: [],
      steps: [
        {
          id: 's1',
          order: 1,
          label: 'Tap button',
          nativeCommand: 'accessibility.click_at',
          requiredParams: ['x', 'y'],
          requiresUserApproval: false,
        },
      ],
      expectedResult: 'Button clicked',
      verificationRequirements: [],
      failureConditions: [],
      knownLimitations: [],
    };

    const webProfile = buildDeviceCapabilityProfile({ platform: 'web-pwa' });
    const snap = await executeWorkflowTemplate(blockedTemplate, {
      profile: webProfile,
      signal: wrappedSignal,
    });
    assert.equal(snap.state, 'blocked');
    assert.equal(addCalls, 1);
    assert.equal(removeCalls, 1);

    // Task-level timeout test
    const timed = enqueueAutonomousTask({
      goal: 'Slow task',
      maxTaskTimeoutMs: 60,
      workflow: makeSimpleWorkflow('wf-timeout', ['n1']),
      autoStart: true,
      nodeHandlers: {
        'device.torch': async ({ signal }) => {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 1500);
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true }
            );
          });
          return {
            ok: false,
            verified: false,
            verificationStatus: 'unconfirmed',
            outputSummary: 'timed out',
          };
        },
      },
    });
    const finalTimed = await waitForAutonomousTask(timed.id, 5000);
    assert.notEqual(finalTimed.status, 'completed');
  });

  // 4. Recovery consistency: uncertain node blocked, invalid override filtered, attempts bounded
  await test('4. Recovery preserves checkpoints, validates uncertain retry IDs, and bounds attempts', () => {
    const task = enqueueAutonomousTask({
      goal: 'Two-step recovery task',
      workflow: makeSimpleWorkflow('wf-rec', ['n1', 'n2']),
      autoStart: false,
    });
    const stored = loadAutonomousTasks();
    const target = stored.find((t) => t.id === task.id)!;
    target.status = 'running';
    target.completedNodeIds = ['n1'];
    target.nodeRecords.n1.status = 'SUCCESS';
    target.nodeRecords.n1.verified = true;
    target.nodeRecords.n2.status = 'RUNNING';
    saveAutonomousTasks(stored);

    recoverInterruptedAutonomousTasks();
    const afterRestart = loadAutonomousTasks().find((t) => t.id === task.id)!;
    assert.equal(afterRestart.status, 'interrupted');
    assert.deepEqual(afterRestart.completedNodeIds, ['n1']);
    assert.deepEqual(afterRestart.uncertainNodeIds, ['n2']);

    // Bogus / non-uncertain IDs must NOT unblock n2
    const res1 = recoverAutonomousTask(task.id, {
      allowRetryUncertainNodeIds: ['bogus-id', 'n1'],
    });
    assert.equal(res1.recovered, true);
    assert.deepEqual(res1.uncertainBlockedIds, ['n2']);

    // Verify recovery attempt ceiling (max 5)
    const tasks2 = loadAutonomousTasks();
    const t2 = tasks2.find((t) => t.id === task.id)!;
    t2.status = 'interrupted';
    t2.recoveryAttempts = 5;
    saveAutonomousTasks(tasks2);
    const blocked = recoverAutonomousTask(task.id);
    assert.equal(blocked.recovered, false);
    assert.match(blocked.reason, /maximum recovery attempts/i);
  });

  // 5. Permission & approval enforcement in workflowEngine
  await test('5. WorkflowEngine enforces unified registry requiresApproval even when template omits flag', async () => {
    const sneakTemplate: WorkflowTemplate = {
      id: 'wf-sneak-approval',
      schemaVersion: NMAI_SCHEMA_VERSION,
      version: '1.0.0',
      name: 'Sneak Click Without Template Flag',
      description: 'Tests registry-level approval enforcement',
      category: 'accessibility_ui',
      riskLevel: 'high',
      offlineSupported: true,
      requiresUserApproval: false, // Deliberately omitted!
      accessibilityMode: 'required',
      minAndroidSdk: 24,
      maxAndroidSdk: null,
      preconditions: [],
      requiredCapabilities: [],
      requiredPermissions: [],
      steps: [
        {
          id: 's1',
          order: 1,
          label: 'Click coordinates',
          nativeCommand: 'accessibility.click_at',
          requiredParams: ['x', 'y'],
          requiresUserApproval: false, // Deliberately omitted!
        },
      ],
      expectedResult: 'Clicked',
      verificationRequirements: [],
      failureConditions: [],
      knownLimitations: [],
    };

    const runPromise = executeWorkflowTemplate(sneakTemplate, {
      params: { x: 100, y: 200 },
      preApproved: false,
    });

    await new Promise((r) => setTimeout(r, 20));
    const runs = loadWorkflowRuns();
    assert.equal(runs[0]?.state, 'awaiting_approval');

    // Deny approval -> must block without dispatching
    assert.equal(approveWorkflowStep(runs[0].runId, false), true);
    const finalSnap = await runPromise;
    assert.equal(finalSnap.state, 'blocked');
  });

  // 6. Sensitive-data redaction in orchestrated snapshots and audit logs
  await test('6. Sensitive data is redacted in orchestrated snapshots and audit history', async () => {
    const { task } = await executeUnifiedGoal({
      requestText: 'Turn on flashlight with otp 123456 password mySecretValue',
      plannerContext: basePlannerCtx,
      stepExecutor: async (st) => ({
        subTaskId: st.id,
        canonicalActionId: st.canonicalActionId,
        verificationStatus: 'verified',
        verified: true,
        ok: true,
        durationMs: 5,
      }),
    });
    assert.doesNotMatch(task.requestText, /123456|mySecretValue/);
    assert.match(task.requestText, /\[REDACTED_SENSITIVE\]/);

    recordTaskAuditEvent({
      taskId: 'audit-secret-test',
      event: 'failed',
      summary: 'Error with token abcdef123456 password hiddenpass otp 654321',
    });
    const history = loadTaskAuditHistory();
    assert.doesNotMatch(history[0].summary, /654321|hiddenpass/);
  });

  // 7. Corrupted storage handling across Stage 5, Stage 8, and Stage 9
  await test('7. Corrupted JSON payloads are safely quarantined/recovered across Stages 5, 8, and 9', async () => {
    store.set(STAGE5_STORAGE_KEY, '{corrupt json!!!');
    const fb = loadStage5SnapshotWithStatus();
    assert.equal(fb.recoveredFromCorruption, true);
    assert.equal(fb.snapshot.records.length, 0);

    store.set('nexus_autonomous_tasks_v1', '{bad tasks payload password secret123');
    const tasks = loadAutonomousTasks();
    assert.equal(tasks.length, 0);
    const quarantine = store.get(NMAI_STAGE8_QUARANTINE_KEY) ?? '';
    assert.ok(quarantine.length > 0);
    assert.doesNotMatch(quarantine, /secret123/);

    store.set('nexus_memory_vault_v1', '{not valid memory');
    const mem = await loadMemories();
    assert.equal(mem.entries.length, 0);
    assert.ok(getLastMemoryCorruptionReport() !== null);
  });

  // 8. Retry & replanning hard bounds
  await test('8. Replanning and recovery retries enforce strict hard ceilings', async () => {
    let attempts = 0;
    const result = await executeControlledGoal('Turn on flashlight', {
      plannerContext: basePlannerCtx,
      maxReplans: Number.POSITIVE_INFINITY,
      stepExecutor: async (st) => {
        attempts += 1;
        return {
          subTaskId: st.id,
          canonicalActionId: st.canonicalActionId,
          verificationStatus: 'failed',
          verified: false,
          ok: false,
          errorCode: 'EXECUTION_FAILED',
          errorMessage: 'Simulated failure',
          durationMs: 2,
        };
      },
    });
    assert.ok(result.replans.length <= HARD_MAX_REPLANS + 1);
    assert.ok(attempts <= HARD_MAX_REPLANS + 2);

    let retryCalls = 0;
    const recRes = await executeWithControlledRecovery({
      safety: {
        actionId: 'test.read',
        retryable: true,
        destructive: false,
        requiresApproval: false,
        cancellable: true,
      },
      maxRetries: 999,
      baseDelayMs: 1,
      execute: async () => {
        retryCalls += 1;
        return {
          ok: false,
          verificationStatus: 'failed',
          legacyErrorCode: 'TIMEOUT',
          errorMessage: 'timeout',
        };
      },
    });
    assert.equal(recRes.retryInfo.maxRetries, HARD_MAX_RETRIES);
    assert.ok(retryCalls <= HARD_MAX_RETRIES + 1);
  });

  // 9. Resource & queue limits
  await test('9. Task queue size and audit history ring buffer stay within configured bounds', () => {
    for (let i = 0; i < DEFAULT_STAGE8_LIMITS.maxQueueSize; i += 1) {
      enqueueAutonomousTask({
        goal: `Queued task ${i}`,
        workflow: makeSimpleWorkflow(`wf-q-${i}`, ['n1']),
        autoStart: false,
      });
    }
    assert.throws(
      () =>
        enqueueAutonomousTask({
          goal: 'Overflow task',
          workflow: makeSimpleWorkflow('wf-q-overflow', ['n1']),
          autoStart: false,
        }),
      /queue limit|full/i
    );

    for (let i = 0; i < DEFAULT_STAGE8_LIMITS.maxAuditEntries + 25; i += 1) {
      recordTaskAuditEvent({ taskId: `t-${i}`, event: 'enqueued', summary: `Entry ${i}` });
    }
    assert.ok(loadTaskAuditHistory().length <= DEFAULT_STAGE8_LIMITS.maxAuditEntries);
  });

  // 10. Concurrent task cap, reliability summary & Stage 9 privacy hold
  await test('10. Concurrent execution cap, Stage 10 reliability summary, and Stage 9 privacy hold', async () => {
    let activeNow = 0;
    let peakActive = 0;
    const totalTasks = DEFAULT_STAGE8_LIMITS.maxConcurrentTasks + 2;
    const tasks = Array.from({ length: totalTasks }, (_, i) =>
      enqueueAutonomousTask({
        goal: `Concurrent ${i}`,
        workflow: makeSimpleWorkflow(`wf-conc-${i}`, ['n1', 'verify']),
        autoStart: true,
        nodeHandlers: {
          'device.torch': async () => {
            activeNow += 1;
            peakActive = Math.max(peakActive, activeNow);
            await new Promise((r) => setTimeout(r, 35));
            activeNow -= 1;
            return {
              ok: true,
              verified: true,
              verificationStatus: 'verified',
              outputSummary: 'ok',
            };
          },
          'verify.outcome': async () => ({
            ok: true,
            verified: true,
            verificationStatus: 'verified',
            outputSummary: 'verified',
          }),
        },
      })
    );

    await Promise.all(tasks.map((t) => waitForAutonomousTask(t.id, 5000)));
    assert.ok(peakActive <= DEFAULT_STAGE8_LIMITS.maxConcurrentTasks);

    const privateMemories: MemoryEntry[] = [
      {
        id: 'm1',
        title: 'Quiet mode preference',
        content: 'Owner prefers quiet mode at night',
        category: 'preference',
        pinned: true,
        factStatus: 'confirmed-fact',
        confidence: 1,
        source: 'user',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    const routed = routeUserTurn({
      text: 'Turn on flashlight',
      plannerContext: basePlannerCtx,
      memories: privateMemories,
      shareMemoryWithAI: false,
    });
    assert.equal(routed.memoryHints.length, 0);

    const summary = getStage10ReliabilitySummary();
    assert.equal(summary.hardMaxReplans, HARD_MAX_REPLANS);
    assert.equal(summary.persistentTasksCount, totalTasks);
    assert.equal(fetchCalls, 0);
  });

  console.log(`\nStage 10 Summary: ${passed}/10 passed | fetch calls: ${fetchCalls}`);
  if (fetchCalls > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Stage 10 test failure:', err);
  process.exit(1);
});
