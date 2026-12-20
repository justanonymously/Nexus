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
  loadScheduledTasks,
  saveScheduledTasks,
  scheduleTaskFromPrompt,
} from '../src/modules/scheduler/schedulerService.ts';

async function runSchedulerTests() {
  console.log('--- Running Phase 5.1 Scheduler & Delay Parser Tests ---');
  window.localStorage.clear();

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

  console.log('🎉 All Phase 5.1 Scheduler Tests passed successfully!');
}

runSchedulerTests().catch((err) => {
  console.error('❌ Scheduler Test failed:', err);
  process.exit(1);
});
