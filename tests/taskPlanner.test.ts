import assert from 'node:assert/strict';
import {
  analyzeTaskRequest,
  buildDeterministicPlan,
  detectDeadline,
  detectPriority,
} from '../src/modules/planner/taskPlannerService';
import {
  computeExecutionWaves,
  detectCycles,
  suggestRevisedPlan,
  validateTaskPlan,
} from '../src/modules/planner/planValidator';
import { evaluateToolAvailability } from '../src/modules/planner/toolCatalog';
import { getNexus21ModuleRegistry } from '../src/modules/platform/nexus21Contracts';
import type { PlannerContext, PlanStep, TaskPlan } from '../src/modules/planner/taskPlannerTypes';

const WEB_ONLINE_CTX: PlannerContext = {
  isNativeAndroid: false,
  isOnline: true,
  serverOnline: true,
  permissions: {
    accessibility: false,
    camera: false,
    notifications: true,
  },
};

const ANDROID_FULL_CTX: PlannerContext = {
  isNativeAndroid: true,
  isOnline: true,
  serverOnline: true,
  permissions: {
    accessibility: true,
    camera: true,
    notifications: true,
  },
};

const OFFLINE_WEB_CTX: PlannerContext = {
  isNativeAndroid: false,
  isOnline: false,
  serverOnline: false,
};

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`PASS ${passed}: ${name}`);
}

test('Priority classification detects critical, high, normal, and low', () => {
  assert.equal(detectPriority('URGENT: check battery immediately').priority, 'critical');
  assert.equal(detectPriority('Important: prepare meeting notes before 5pm').priority, 'high');
  assert.equal(detectPriority('Check YouTube lo-fi tutorial').priority, 'normal');
  assert.equal(detectPriority('Whenever you are free, organize notes').priority, 'low');
});

test('Deadline extraction handles ISO dates, times, durations, and relative phrases', () => {
  assert.equal(detectDeadline('Finish report by 2026-12-25').deadlineText, '2026-12-25');
  assert.equal(detectDeadline('Remind me by 6:30 pm to study').deadlineText, 'by 6:30 pm');
  assert.equal(detectDeadline('Check battery in 2 hours').deadlineText, 'in 2 hours');
  assert.equal(detectDeadline('Summarize notes tomorrow').deadlineText, 'tomorrow');
  assert.equal(detectDeadline('Open YouTube music').deadlineText, undefined);
});

test('Task analysis detects missing info for genuine clarification cases only', () => {
  const reminderNoTime = analyzeTaskRequest('Remind me to submit the form');
  assert.ok(reminderNoTime.clarificationsNeeded.some((c) => c.field === 'time'));

  const navNoDest = analyzeTaskRequest('Navigate using maps');
  assert.ok(navNoDest.clarificationsNeeded.some((c) => c.field === 'target'));

  const clearRequest = analyzeTaskRequest('Check battery and open YouTube lo-fi study music');
  assert.equal(clearRequest.clarificationsNeeded.length, 0);
});

test('Deterministic plan produces unique IDs, parallel waves, and honest plan-only status', () => {
  const plan = buildDeterministicPlan(
    'Check battery health, remember my study notes, and open YouTube lo-fi before 6pm',
    ANDROID_FULL_CTX
  );
  assert.equal(plan.executionMode, 'plan-only');
  assert.equal(plan.status, 'PLANNED');
  assert.equal(plan.deadlineText, 'before 6pm');
  assert.equal(plan.priority, 'high');

  const ids = new Set(plan.steps.map((s) => s.id));
  assert.equal(ids.size, plan.steps.length, 'Every step must have a unique ID');
  assert.ok(plan.steps.every((s) => s.status === 'PLANNED'), 'No step may claim execution');
  // Wave 0 has memory.search and device.diagnostics running independently in parallel
  assert.ok(plan.steps.some((s) => s.canRunIndependently), 'Should identify parallel-safe steps');
  assert.equal(plan.steps[plan.steps.length - 1].requiredTool, 'verify.outcome');
  assert.equal(plan.validation.valid, true);
});

test('Tool availability accurately detects native-only, offline, permission, and unregistered tools', () => {
  assert.equal(evaluateToolAvailability('device.torch', WEB_ONLINE_CTX).state, 'native-only');
  assert.equal(evaluateToolAvailability('device.torch', ANDROID_FULL_CTX).state, 'available');
  assert.equal(evaluateToolAvailability('ai.chat', OFFLINE_WEB_CTX).state, 'requires-online');
  assert.equal(evaluateToolAvailability('screen.agent', ANDROID_FULL_CTX).state, 'available');
  assert.equal(
    evaluateToolAvailability('screen.agent', { ...ANDROID_FULL_CTX, permissions: { accessibility: false } }).state,
    'requires-permission'
  );
  assert.equal(evaluateToolAvailability('nonexistent.tool', ANDROID_FULL_CTX).state, 'unavailable');
});

test('Validator detects circular dependencies, self-dependencies, and unknown dependencies', () => {
  const badSteps: PlanStep[] = [
    {
      id: 's1', order: 1, objective: 'First', agent: 'planning', requiredTool: 'memory.search',
      dependencies: ['s2'], expectedResult: 'Done 1', canRunIndependently: false, parallelGroup: 0,
      requiresApproval: false, status: 'PLANNED',
    },
    {
      id: 's2', order: 2, objective: 'Second', agent: 'diagnostic', requiredTool: 'device.diagnostics',
      dependencies: ['s1', 's99'], expectedResult: 'Done 2', canRunIndependently: false, parallelGroup: 0,
      requiresApproval: false, status: 'PLANNED',
    },
    {
      id: 's3', order: 3, objective: 'Self', agent: 'research', requiredTool: 'ai.chat',
      dependencies: ['s3'], expectedResult: 'Done 3', canRunIndependently: false, parallelGroup: 0,
      requiresApproval: false, status: 'PLANNED',
    },
  ];
  const cycles = detectCycles(badSteps);
  assert.ok(cycles.length >= 1, 'Cycle s1 <-> s2 must be detected');

  const analysis = analyzeTaskRequest('Test dependencies');
  const validation = validateTaskPlan({ steps: badSteps, analysis, ctx: ANDROID_FULL_CTX });
  assert.equal(validation.valid, false);
  const codes = new Set(validation.issues.map((i) => i.code));
  assert.ok(codes.has('CIRCULAR_DEPENDENCY'));
  assert.ok(codes.has('UNKNOWN_DEPENDENCY'));
  assert.ok(codes.has('SELF_DEPENDENCY'));

  // Revised plan breaks cycles, removes bad edges, and appends verification
  const basePlan: Omit<TaskPlan, 'revisedPlan'> = {
    id: 'p-bad', schemaVersion: 1, executionMode: 'plan-only', source: 'ai',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    summary: 'Bad', analysis, priority: 'normal', steps: badSteps, validation,
    totalWaves: 1, status: 'PLANNED', disclaimer: 'Plan only.',
  };
  const revised = suggestRevisedPlan(basePlan, ANDROID_FULL_CTX);
  assert.ok(revised, 'Revised plan must be suggested');
  assert.equal(detectCycles(revised!.steps).length, 0, 'Revised plan must be acyclic');
  assert.ok(revised!.steps.some((s) => s.requiredTool === 'verify.outcome'));
  assert.equal(revised!.executionMode, 'plan-only');
});

test('Validator detects contradictions and impossible actions and suggests safe revised plan', () => {
  const plan = buildDeterministicPlan(
    'Turn on flashlight and turn off flashlight and root my phone',
    ANDROID_FULL_CTX
  );
  assert.equal(plan.validation.valid, false);
  const codes = new Set(plan.validation.issues.map((i) => i.code));
  assert.ok(codes.has('CONTRADICTORY_STEPS'), 'Contradiction must be flagged');
  assert.ok(codes.has('IMPOSSIBLE_ACTION'), 'Impossible action must be flagged');
  assert.ok(plan.revisedPlan, 'Safe revised plan must be generated');
  assert.ok(
    plan.revisedPlan!.steps.some((s) => s.requiredTool === 'user.clarify'),
    'Revised plan must include a clarification gate for contradictions'
  );
});

test('Validator detects duplicate steps and missing verification step, then deduplicates in revision', () => {
  const steps: PlanStep[] = [
    {
      id: 'd1', order: 1, objective: 'Check battery status', agent: 'diagnostic', requiredTool: 'device.diagnostics',
      dependencies: [], expectedResult: 'Battery snapshot', canRunIndependently: false, parallelGroup: 0,
      requiresApproval: false, status: 'PLANNED',
    },
    {
      id: 'd2', order: 2, objective: 'Check battery status', agent: 'diagnostic', requiredTool: 'device.diagnostics',
      dependencies: ['d1'], expectedResult: 'Battery snapshot', canRunIndependently: false, parallelGroup: 1,
      requiresApproval: false, status: 'PLANNED',
    },
  ];
  const analysis = analyzeTaskRequest('Check battery status');
  const validation = validateTaskPlan({ steps, analysis, ctx: ANDROID_FULL_CTX });
  const codes = new Set(validation.issues.map((i) => i.code));
  assert.ok(codes.has('DUPLICATE_STEP'));
  assert.ok(codes.has('MISSING_VERIFICATION_STEP'));

  const { totalWaves } = computeExecutionWaves(steps);
  assert.equal(totalWaves, 2);

  const revised = suggestRevisedPlan({
    id: 'dup', schemaVersion: 1, executionMode: 'plan-only', source: 'ai',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    summary: 'Dup', analysis, priority: 'normal', steps, validation,
    totalWaves, status: 'PLANNED', disclaimer: 'Plan only.',
  }, ANDROID_FULL_CTX);
  assert.ok(revised);
  const diagSteps = revised!.steps.filter((s) => s.requiredTool === 'device.diagnostics');
  assert.equal(diagSteps.length, 1, 'Duplicate step must be removed in revised plan');
  assert.ok(revised!.steps.some((s) => s.requiredTool === 'verify.outcome'), 'Missing verification must be added');
});

test('NEXUS 2.1 module registry registers Phase 4.1 task-planner as ready', () => {
  const registry = getNexus21ModuleRegistry();
  const entry = registry.find((m) => m.id === 'task-planner');
  assert.ok(entry);
  assert.equal(entry!.readiness, 'ready');
});

console.log(`ALL_TASK_PLANNER_TESTS_PASSED=${passed}`);
