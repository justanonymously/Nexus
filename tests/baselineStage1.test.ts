/**
 * NEXUS Stage 1 — Model Override & Routine Storage Contract Tests
 *
 * Covers:
 *  1. resolveModelForTask() honors explicit model overrides and updates fallback accordingly
 *  2. resolveModelForTask() uses saved per-task routing rule when override is omitted
 *  3. AutomationRoutine storage (loadRoutines/saveRoutines) stays separate from PersonalRoutine storage
 *  4. loadRoutines() filters out incompatible PersonalRoutine objects from nexus_routines_v1
 *  5. RoutineExecutionLog (nexus_routine_logs_v1) and PersonalRoutineExecutionLog (nexus_personal_routine_logs_v1) stay separated
 *  6. executeApprovedRoutine() honestly returns not-implemented/pending instead of fake success
 *
 * Run: npx tsx tests/baselineStage1.test.ts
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

import {
  resolveModelForTask,
  saveRoutingRule,
} from '../src/modules/ai/modelManager';
import {
  executeApprovedRoutine,
  loadPersonalRoutineLogs,
  loadPersonalRoutines,
  loadRoutineLogs,
  loadRoutines,
  savePersonalRoutineLogs,
  savePersonalRoutines,
  saveRoutineLogs,
  saveRoutines,
} from '../src/modules/automation/automationService';
import type { AutomationRoutine, RoutineExecutionLog } from '../src/core/types';
import type { PersonalRoutine } from '../src/modules/automation/automationTypes';

interface TestCase {
  name: string;
  run: () => Promise<void> | void;
}

const tests: TestCase[] = [];
function test(name: string, run: () => Promise<void> | void) {
  tests.push({ name, run });
}

function resetStorage() {
  for (const k of Object.keys(memoryStorage)) delete memoryStorage[k];
}

test('1. resolveModelForTask() honors explicit model override over saved task rule', () => {
  resetStorage();
  saveRoutingRule('chat', 'gemini-3.5-flash-lite');

  const overridden = resolveModelForTask('chat', 'gemini-4-hydrogen');
  assert.equal(overridden.model, 'gemini-4-hydrogen');
  assert.equal(overridden.fallback, 'gemini-3.5-flash-lite');

  saveRoutingRule('planning', 'gemini-4-hydrogen');
  const overriddenLite = resolveModelForTask('planning', 'gemini-3.5-flash-lite');
  assert.equal(overriddenLite.model, 'gemini-3.5-flash-lite');
  assert.equal(overriddenLite.fallback, 'gemini-4-hydrogen');
});

test('2. resolveModelForTask() falls back to task routing rule when override is omitted', () => {
  resetStorage();
  saveRoutingRule('chat', 'gemini-4-hydrogen');
  const resolved = resolveModelForTask('chat');
  assert.equal(resolved.model, 'gemini-4-hydrogen');
  assert.equal(resolved.fallback, 'gemini-3.5-flash-lite');
});

test('3. AutomationRoutine and PersonalRoutine storage contracts remain cleanly separated', () => {
  resetStorage();

  const macroRoutine: AutomationRoutine = {
    id: 'macro-r1',
    name: 'Dev Sanity Check',
    description: 'Check device status',
    triggerLabel: 'Manual',
    steps: [{ id: 's1', kind: 'device-telemetry', label: 'Check battery' }],
  };
  saveRoutines([macroRoutine]);

  const personalRoutine: PersonalRoutine = {
    id: 'personal-r1',
    kind: 'work',
    title: 'Deep Work Sprint',
    description: 'Focus block',
    enabled: true,
    scheduledTime: '10:00',
    daysOfWeek: [1, 3, 5],
    steps: [{ id: 'ps1', title: 'Focus', objective: 'Work 45 mins', completed: false }],
    streakCount: 2,
    missedCount: 0,
  };
  savePersonalRoutines([personalRoutine]);

  const loadedMacros = loadRoutines();
  assert.equal(loadedMacros.length, 1);
  assert.equal(loadedMacros[0].name, 'Dev Sanity Check');
  assert.equal(loadedMacros[0].steps[0].label, 'Check battery');

  const loadedPersonal = loadPersonalRoutines();
  assert.equal(loadedPersonal.length, 1);
  assert.equal(loadedPersonal[0].title, 'Deep Work Sprint');
  assert.equal(loadedPersonal[0].streakCount, 2);
});

test('4. loadRoutines() filters corrupted or PersonalRoutine-shaped entries from nexus_routines_v1', () => {
  resetStorage();
  memoryStorage['nexus_routines_v1'] = JSON.stringify([
    {
      id: 'personal-shaped',
      kind: 'morning',
      title: 'Wrong Shape',
      description: 'Missing name and triggerLabel',
      enabled: true,
      scheduledTime: '08:00',
      daysOfWeek: [1],
      steps: [{ id: 's1', title: 'Step', objective: 'Obj', completed: false }],
      streakCount: 0,
      missedCount: 0,
    },
  ]);

  const loaded = loadRoutines();
  assert.ok(loaded.length >= 1, 'Should return built-in fallback AutomationRoutine[]');
  assert.ok(typeof loaded[0].name === 'string' && loaded[0].name.length > 0);
  assert.ok(typeof loaded[0].triggerLabel === 'string');
  assert.ok(typeof loaded[0].steps[0].label === 'string');
});

test('5. RoutineExecutionLog and PersonalRoutineExecutionLog use distinct keys and schemas', () => {
  resetStorage();

  const macroLog: RoutineExecutionLog = {
    id: 'log-1',
    routineId: 'macro-r1',
    routineName: 'Dev Sanity Check',
    timestamp: '09:00:00',
    status: 'cancelled',
    summary: 'Not executed.',
  };
  saveRoutineLogs([macroLog]);

  savePersonalRoutineLogs([
    {
      id: 'plog-1',
      routineId: 'personal-r1',
      routineTitle: 'Deep Work Sprint',
      timestamp: '10:00:00',
      status: 'pending',
      summary: 'Awaiting trigger.',
    },
  ]);

  // Inject mismatched item into legacy log key to confirm strict filtering
  const injected = JSON.parse(memoryStorage['nexus_routine_logs_v1']) as unknown[];
  injected.push({
    id: 'bad-log',
    routineId: 'x',
    routineTitle: 'Old Phase 5.1 Shape',
    timestamp: '11:00:00',
    status: 'success',
    summary: 'Should be filtered out',
  });
  memoryStorage['nexus_routine_logs_v1'] = JSON.stringify(injected);

  const loadedMacroLogs = loadRoutineLogs();
  assert.equal(loadedMacroLogs.length, 1);
  assert.equal(loadedMacroLogs[0].routineName, 'Dev Sanity Check');

  const loadedPersonalLogs = loadPersonalRoutineLogs();
  assert.equal(loadedPersonalLogs.length, 1);
  assert.equal(loadedPersonalLogs[0].routineTitle, 'Deep Work Sprint');
});

test('6. executeApprovedRoutine() honestly returns not-implemented instead of fake success', async () => {
  resetStorage();
  const routine: AutomationRoutine = {
    id: 'r-test',
    name: 'Test Routine',
    description: 'Should not fake success',
    triggerLabel: 'Manual',
    steps: [
      { id: 's1', kind: 'device-telemetry', label: 'Read battery' },
      { id: 's2', kind: 'speak-briefing', label: 'Speak summary' },
    ],
  };

  const streamed: string[] = [];
  let spoke = false;
  const result = await executeApprovedRoutine({
    routine,
    model: 'gemini-3.5-flash-lite',
    thinkingLevel: 'low',
    activeReminderCount: 0,
    shortcuts: [],
    onStepUpdate: (outcome) => streamed.push(`${outcome.stepId}:${outcome.ok}:${outcome.status}`),
    onSpeakText: () => {
      spoke = true;
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.implemented, false);
  assert.equal(result.status, 'not-implemented');
  assert.equal(result.outcomes.length, 2);
  assert.ok(result.outcomes.every((o) => o.ok === false && o.status === 'not-implemented'));
  assert.deepEqual(streamed, ['s1:false:not-implemented', 's2:false:not-implemented']);
  assert.equal(spoke, false, 'Must not speak or execute steps while unimplemented');
  assert.match(result.summaryText.toLowerCase(), /not executed|not implemented|pending/);
});

async function run() {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.run();
      passed++;
      console.log(`PASS  ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL  ${t.name}`);
      console.error(`      ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    }
  }
  console.log(`\nBaseline Stage 1 Suite: ${passed} passed, ${failed} failed (total ${tests.length}).`);
  if (failed > 0) process.exit(1);
}

void run();
