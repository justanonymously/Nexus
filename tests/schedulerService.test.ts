/**
 * NEXUS Phase 5.1 — Scheduler Service & Delay Parser Tests
 *
 * Covers:
 *   1. Natural-language delay parsing (seconds, minutes, hours, action extraction).
 *   2. Task scheduling, lifecycle states, and persistence.
 *   3. Real-clock / simulated countdown ticker & expiration.
 *   4. Cancellation before execution.
 *   5. Restart recovery & expired task handling.
 *
 * Run: npx tsx tests/schedulerService.test.ts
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

import { parseDelayedCommandPrompt } from '../src/modules/scheduler/delayParser.ts';
import {
  cancelScheduledTask,
  initSchedulerService,
  loadScheduledTasks,
  saveScheduledTasks,
  scheduleTaskFromPrompt,
  stopSchedulerService,
  tickScheduler,
} from '../src/modules/scheduler/schedulerService.ts';
import {
  clearExecutionFeedback,
} from '../src/modules/nmai/executionFeedbackStore.ts';
import {
  listExecutionFeedbackRecords,
} from '../src/modules/nmai/adaptiveReliabilityEngine.ts';

async function waitForCondition(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for scheduled task completion.');
}

async function runSchedulerTests() {
  console.log('--- Running Phase 5.1 Scheduler & Delay Parser Tests ---');
  window.localStorage.clear();
  clearExecutionFeedback();
  stopSchedulerService();

  // Test 1: Delay Parsing
  {
    console.log('Test 1: Delay parsing for various natural-language prompts...');
    const p1 = parseDelayedCommandPrompt('Open YouTube after 10 seconds');
    assert.equal(p1.success, true);
    assert.equal(p1.delaySeconds, 10);
    assert.equal(p1.nativeCommand, 'apps.open_deep_link');

    const p2 = parseDelayedCommandPrompt('Open Instagram in 2 minutes');
    assert.equal(p2.success, true);
    assert.equal(p2.delaySeconds, 120);
    assert.equal(p2.nativeCommand, 'apps.launch_name');

    const p3 = parseDelayedCommandPrompt('Start diagnostics after 30 secs');
    assert.equal(p3.success, true);
    assert.equal(p3.delaySeconds, 30);
    assert.equal(p3.nativeCommand, 'device.diagnostics');

    const invalid = parseDelayedCommandPrompt('Open YouTube immediately');
    assert.equal(invalid.success, false);
    console.log('  ✔ Test 1 passed.');
  }

  // Test 2: Task Scheduling & Persistence
  {
    console.log('Test 2: Task scheduling and persistence...');
    const result = scheduleTaskFromPrompt('Open YouTube after 5 seconds');
    assert.equal('id' in result, true);

    const tasks = loadScheduledTasks();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].status, 'scheduled');
    assert.equal(tasks[0].delaySeconds, 5);
    console.log('  ✔ Test 2 passed.');
  }

  // Test 3: Task Cancellation
  {
    console.log('Test 3: Task cancellation...');
    const tasks = loadScheduledTasks();
    assert.equal(tasks.length, 1);
    const taskId = tasks[0].id;

    const cancelled = cancelScheduledTask(taskId);
    assert.equal(cancelled, true);

    const updated = loadScheduledTasks();
    assert.equal(updated[0].status, 'cancelled');
    console.log('  ✔ Test 3 passed.');
  }

  // Test 4: Countdown Expiration Triggers Execution & Records Stage 5 Feedback
  {
    console.log('Test 4: Countdown expiration persists executing state and runs executeDueTask + Stage 5 feedback...');
    clearExecutionFeedback();
    const scheduled = scheduleTaskFromPrompt('Start diagnostics after 2 seconds');
    assert.equal('id' in scheduled, true);
    if (!('id' in scheduled)) throw new Error('Expected scheduled task');

    // 4a. Without APK bridge, countdown expiration must execute and truthfully settle as failed (never stuck in 'executing')
    const pastIso = new Date(Date.now() - 500).toISOString();
    saveScheduledTasks(
      loadScheduledTasks().map((t) =>
        t.id === scheduled.id ? { ...t, scheduledFor: pastIso } : t
      )
    );

    tickScheduler();

    await waitForCondition(() => {
      const found = loadScheduledTasks().find((t) => t.id === scheduled.id);
      return Boolean(found && found.status !== 'executing' && found.executionResult);
    });

    const settledFail = loadScheduledTasks().find((t) => t.id === scheduled.id)!;
    assert.notEqual(settledFail.status, 'executing');
    assert.equal(settledFail.status, 'failed');
    assert.equal(settledFail.executionResult?.verified, false);

    const fbAfterFail = listExecutionFeedbackRecords();
    assert.ok(
      fbAfterFail.some(
        (r) => r.sourceKind === 'scheduler' && r.stepId === scheduled.id && r.outcome === 'verified_failure'
      ),
      'Expected Stage 5 verified_failure feedback record without native APK bridge'
    );

    // 4b. With Android v2 bridge returning verified readback, countdown settles as 'verified' and records verified_success
    const win = window as unknown as { NexusNative?: unknown };
    const prevBridge = win.NexusNative;
    win.NexusNative = {
      isNativeAndroid: () => true,
      executeTypedCommand: (jsonStr: string) => {
        const req = JSON.parse(jsonStr) as { requestId: string; command: string };
        return JSON.stringify({
          ok: true,
          verified: true,
          verificationStatus: 'verified',
          dispatched: true,
          executed: true,
          requestId: req.requestId,
          command: req.command,
          verificationReason: 'Diagnostics readback verified.',
          verificationEvidence: {
            predicateKind: 'none',
            source: 'hardware-readback',
            observedValue: 'ok',
            expectedValue: 'ok',
            capturedAt: new Date().toISOString(),
            attempts: 1,
            elapsedMs: 5,
            note: 'Verified test bridge.',
          },
          data: { batteryLevel: 88 },
        });
      },
    };

    try {
      const scheduled2 = scheduleTaskFromPrompt('Start diagnostics after 2 seconds');
      assert.equal('id' in scheduled2, true);
      if (!('id' in scheduled2)) throw new Error('Expected second scheduled task');

      saveScheduledTasks(
        loadScheduledTasks().map((t) =>
          t.id === scheduled2.id ? { ...t, scheduledFor: new Date(Date.now() - 500).toISOString() } : t
        )
      );

      tickScheduler();

      await waitForCondition(() => {
        const found = loadScheduledTasks().find((t) => t.id === scheduled2.id);
        return Boolean(found && found.status !== 'executing' && found.executionResult);
      });

      const settledOk = loadScheduledTasks().find((t) => t.id === scheduled2.id)!;
      assert.equal(settledOk.status, 'verified');
      assert.equal(settledOk.executionResult?.verified, true);

      const fbAfterOk = listExecutionFeedbackRecords();
      assert.ok(
        fbAfterOk.some(
          (r) =>
            r.sourceKind === 'scheduler' &&
            r.stepId === scheduled2.id &&
            r.outcome === 'verified_success'
        ),
        'Expected Stage 5 verified_success feedback record for verified scheduled task'
      );
    } finally {
      if (prevBridge === undefined) {
        delete win.NexusNative;
      } else {
        win.NexusNative = prevBridge;
      }
    }
    console.log('  ✔ Test 4 passed.');
  }

  // Test 5: App Restart Recovery Expires Stale Scheduled Tasks
  {
    console.log('Test 5: Restart recovery expires stale overdue tasks on initSchedulerService...');
    stopSchedulerService();
    const staleTaskId = 'task-stale-restart-1';
    saveScheduledTasks([
      {
        id: staleTaskId,
        rawPrompt: 'Open YouTube after 1 second',
        actionTitle: 'Open YouTube',
        nativeCommand: 'apps.open_deep_link',
        params: { target: 'youtube' },
        createdAt: new Date(Date.now() - 60_000).toISOString(),
        scheduledFor: new Date(Date.now() - 10_000).toISOString(),
        delaySeconds: 1,
        remainingSeconds: 1,
        status: 'countdown',
        approved: true,
        updatedAt: new Date(Date.now() - 60_000).toISOString(),
      },
    ]);

    initSchedulerService();
    const recovered = loadScheduledTasks().find((t) => t.id === staleTaskId);
    assert.ok(recovered);
    assert.equal(recovered.status, 'expired');
    stopSchedulerService();
    console.log('  ✔ Test 5 passed.');
  }

  console.log('🎉 All Phase 5.1 Scheduler Tests passed successfully!');
}

runSchedulerTests().catch((err) => {
  console.error('❌ Scheduler Test failed:', err);
  process.exit(1);
});
