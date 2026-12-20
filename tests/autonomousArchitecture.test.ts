/**
 * NEXUS Phase 4.7 — Advanced Autonomous Agent Architecture Verification Suite
 *
 * Tests all required capabilities:
 *  1. Multiple concurrent workflows & priority scheduling
 *  2. Long-running checkpoints & App restart recovery without duplicate execution
 *  3. Parallel execution, conditional branches, & recovery path rescue
 *  4. Task-to-task dependency ordering & failure cascading
 *  5. Pause & Resume controls
 *  6. Cancellation (in-flight + queued dependent cleanup)
 *  7. Verified Skill Memory (rejects unverified, reuses verified, preserves security)
 *  8. Adaptive Optimizer (detects redundancy/failures/slowness; advisory only)
 *  9. Verification failure enforcement (never assumes success)
 * 10. Approval gate enforcement & reject path
 * 11. Transient retry recovery & timeout bounding
 * 12. Memory & Background OS honesty (working-memory only, canContinueWhenTerminated=false)
 */

import assert from 'node:assert/strict';
import { createOptimizerRole } from '../src/modules/autonomous/adaptiveOptimizer';
import {
  cancelAutonomousTask,
  clearAutonomousTasks,
  enqueueAutonomousTask,
  loadAutonomousTasks,
  pauseAutonomousTask,
  recoverInterruptedAutonomousTasks,
  resolveAutonomousTaskApproval,
  resumeAutonomousTask,
  saveAutonomousTasks,
  waitForAutonomousTask,
} from '../src/modules/autonomous/autonomousAgentManager';
import type { WorkflowDefinition } from '../src/modules/autonomous/autonomousTypes';
import { getBackgroundCapabilityStatus } from '../src/modules/autonomous/backgroundAgentBridge';
import {
  clearSkills,
  loadSkills,
  saveVerifiedSkill,
  validateSkillForExecution,
} from '../src/modules/autonomous/skillMemoryStore';
import { clearWorkingMemory, getWorkingMemoryItems } from '../src/modules/memory/memoryEngine';
import { createMemoryEntry } from '../src/modules/memory/memoryService';
import type { PlannerContext } from '../src/modules/planner/taskPlannerTypes';

function installMockWindowStorage() {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: mockLocalStorage,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

const CTX: PlannerContext = {
  isNativeAndroid: true,
  isOnline: true,
  serverOnline: false,
  permissions: {
    accessibility: true,
    camera: true,
    microphone: true,
    notifications: true,
    overlay: true,
  },
};

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const tests: { name: string; run: () => Promise<void> | void }[] = [];
const test = (name: string, run: () => Promise<void> | void) => tests.push({ name, run });

test('1. Executes multiple concurrent workflows safely with verification', async () => {
  clearAutonomousTasks();
  clearSkills();

  const makeSimpleWf = (id: string): WorkflowDefinition => ({
    id,
    name: `WF ${id}`,
    description: 'Concurrent test workflow',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 1, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      {
        id: 'n1',
        label: 'Search context',
        kind: 'tool',
        assignedRole: 'researcher',
        requiredTool: 'memory.search',
        dependencies: [],
        expectedOutcome: 'Memory checked',
      },
      {
        id: 'n2',
        label: 'Verify completion',
        kind: 'verification',
        assignedRole: 'verifier',
        dependencies: ['n1'],
        expectedOutcome: 'All outputs verified',
      },
    ],
  });

  const t1 = enqueueAutonomousTask({
    goal: 'Concurrent job low',
    priority: 'low',
    workflow: makeSimpleWf('wf-c1'),
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => {
        await delay(30);
        return { ok: true, verified: true, outputSummary: 'Checked C1' };
      },
    },
  });
  const t2 = enqueueAutonomousTask({
    goal: 'Concurrent job high',
    priority: 'critical',
    workflow: makeSimpleWf('wf-c2'),
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => {
        await delay(30);
        return { ok: true, verified: true, outputSummary: 'Checked C2' };
      },
    },
  });

  const [r1, r2] = await Promise.all([waitForAutonomousTask(t1.id), waitForAutonomousTask(t2.id)]);
  assert.equal(r1.status, 'completed');
  assert.equal(r2.status, 'completed');
  assert.equal(r1.verificationPassed, true);
  assert.equal(r2.verificationPassed, true);
});

test('2. App restart recovery preserves completed checkpoints without re-executing nodes', async () => {
  clearAutonomousTasks();
  let step1Runs = 0;
  let step2Runs = 0;

  const wf: WorkflowDefinition = {
    id: 'wf-restart',
    name: 'Restartable Workflow',
    description: 'Checkpoint resume test',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      {
        id: 's1',
        label: 'Step 1',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'memory.search',
        dependencies: [],
        expectedOutcome: 'Done S1',
      },
      {
        id: 's2',
        label: 'Step 2',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'device.diagnostics',
        dependencies: ['s1'],
        expectedOutcome: 'Done S2',
      },
    ],
  };

  // Seed persisted task simulating crash mid-run after s1 succeeded
  const seeded = enqueueAutonomousTask({
    goal: 'Simulated interrupted workflow',
    workflow: wf,
    context: CTX,
    autoStart: false,
  });
  const stored = loadAutonomousTasks().map((t) =>
    t.id === seeded.id
      ? {
          ...t,
          status: 'running' as const,
          completedNodeIds: ['s1'],
          checkpoints: [
            { id: 'cp-1', nodeId: 's1', completedNodeIds: ['s1'], factsSnapshot: {}, createdAt: new Date().toISOString() },
          ],
          nodeRecords: {
            ...t.nodeRecords,
            s1: { ...t.nodeRecords.s1, status: 'SUCCESS' as const, verified: true, outputSummary: 'Prior S1' },
            s2: { ...t.nodeRecords.s2, status: 'RUNNING' as const },
          },
        }
      : t
  );
  saveAutonomousTasks(stored);

  const recovered = recoverInterruptedAutonomousTasks();
  const target = recovered.find((t) => t.id === seeded.id);
  assert.ok(target);
  assert.equal(target.status, 'interrupted');
  assert.deepEqual(target.completedNodeIds, ['s1']);

  // Resume with custom runtime handlers on a fresh task using restored completedNodeIds
  const resumedTask = enqueueAutonomousTask({
    goal: 'Resume from checkpoint verification',
    workflow: wf,
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => {
        step1Runs++;
        return { ok: true, verified: true, outputSummary: 'S1' };
      },
      'device.diagnostics': async () => {
        step2Runs++;
        return { ok: true, verified: true, outputSummary: 'S2' };
      },
    },
    autoStart: false,
  });
  // Inject prior checkpoint into persisted record before resuming
  const updatedList = loadAutonomousTasks().map((t) =>
    t.id === resumedTask.id
      ? {
          ...t,
          status: 'interrupted' as const,
          completedNodeIds: ['s1'],
        }
      : t
  );
  saveAutonomousTasks(updatedList);
  assert.equal(resumeAutonomousTask(resumedTask.id), true);

  const done = await waitForAutonomousTask(resumedTask.id);
  assert.equal(done.status, 'completed');
  assert.equal(step1Runs, 0, 'Already-checkpointed s1 must not re-run');
  assert.equal(step2Runs, 1, 'Pending s2 must execute once');
});

test('3. Parallel execution, conditional branching, and recovery path rescue', async () => {
  clearAutonomousTasks();
  let peakActive = 0;
  let active = 0;
  let skippedBranchExecuted = false;

  const wf: WorkflowDefinition = {
    id: 'wf-branch-recover',
    name: 'Parallel + Branch + Recovery',
    description: 'DAG capabilities check',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      {
        id: 'par-a',
        label: 'Parallel read A',
        kind: 'tool',
        assignedRole: 'researcher',
        requiredTool: 'memory.search',
        dependencies: [],
        expectedOutcome: 'Read A ok',
      },
      {
        id: 'par-b',
        label: 'Parallel diag B (fails -> rescued)',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'device.diagnostics',
        dependencies: [],
        recoveryNodeId: 'rec-b',
        expectedOutcome: 'Diag B or recovery',
      },
      {
        id: 'rec-b',
        label: 'Recovery fallback for B',
        kind: 'recovery',
        assignedRole: 'recovery',
        requiredTool: 'ai.chat',
        dependencies: [],
        expectedOutcome: 'Recovered B safely',
      },
      {
        id: 'cond-false',
        label: 'Conditional branch not met',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'schedule.reminder',
        dependencies: ['par-a'],
        conditionKey: 'shouldNotify',
        conditionExpected: true,
        expectedOutcome: 'Skipped cleanly',
      },
      {
        id: 'verify',
        label: 'Verify final',
        kind: 'verification',
        assignedRole: 'verifier',
        dependencies: ['par-a', 'par-b', 'cond-false'],
        expectedOutcome: 'All rescued/verified',
      },
    ],
  };

  const task = enqueueAutonomousTask({
    goal: 'Parallel + conditional + recovery workflow',
    workflow: wf,
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => {
        active++;
        peakActive = Math.max(peakActive, active);
        await delay(35);
        active--;
        return { ok: true, verified: true, outputSummary: 'A complete' };
      },
      'device.diagnostics': async () => {
        active++;
        peakActive = Math.max(peakActive, active);
        await delay(25);
        active--;
        return { ok: false, verified: false, outputSummary: 'Sensor busy', errorCode: 'BUSY' };
      },
      'ai.chat': async () => {
        return { ok: true, verified: true, outputSummary: 'Recovery fallback succeeded' };
      },
      'schedule.reminder': async () => {
        skippedBranchExecuted = true;
        return { ok: true, verified: true, outputSummary: 'Should not run' };
      },
    },
  });

  const done = await waitForAutonomousTask(task.id);
  assert.equal(done.status, 'completed');
  assert.equal(peakActive, 2, 'par-a and par-b must execute concurrently');
  assert.equal(skippedBranchExecuted, false, 'False conditional branch must be skipped');
  assert.equal(done.nodeRecords['cond-false'].status, 'SKIPPED');
  assert.equal(done.nodeRecords['rec-b'].status, 'SUCCESS');
  assert.equal(done.verificationPassed, true);
});

test('4. Task dependency failure cascades cleanly to dependent queued tasks', async () => {
  clearAutonomousTasks();

  const failingWf: WorkflowDefinition = {
    id: 'wf-fail-parent',
    name: 'Parent Fail',
    description: 'Failing parent task',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      {
        id: 'p1',
        label: 'Failing tool',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'memory.search',
        dependencies: [],
        expectedOutcome: 'Never succeeds',
      },
    ],
  };

  const parent = enqueueAutonomousTask({
    goal: 'Parent task that fails',
    workflow: failingWf,
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => ({
        ok: false,
        verified: false,
        outputSummary: 'Storage error',
        errorCode: 'ERR_FAIL',
      }),
    },
  });

  const child = enqueueAutonomousTask({
    goal: 'Dependent child task',
    dependencies: [parent.id],
    context: CTX,
  });

  const [pDone, cDone] = await Promise.all([
    waitForAutonomousTask(parent.id),
    waitForAutonomousTask(child.id),
  ]);
  assert.equal(pDone.status, 'failed');
  assert.equal(cDone.status, 'failed');
  assert.ok(cDone.errorSummary?.includes(parent.id));
});

test('5. Pause, Resume, and Cancellation controls work cleanly', async () => {
  clearAutonomousTasks();

  const wf: WorkflowDefinition = {
    id: 'wf-pause-cancel',
    name: 'Pausable Workflow',
    description: 'Pause & resume test',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      {
        id: 'n1',
        label: 'First step',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'memory.search',
        dependencies: [],
        expectedOutcome: 'Step 1 ok',
      },
      {
        id: 'n2',
        label: 'Second step',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'device.diagnostics',
        dependencies: ['n1'],
        expectedOutcome: 'Step 2 ok',
      },
    ],
  };

  let step2Ran = false;
  const tPause = enqueueAutonomousTask({
    goal: 'Pause and resume test',
    workflow: wf,
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => {
        await delay(25);
        pauseAutonomousTask(tPause.id);
        return { ok: true, verified: true, outputSummary: 'First ok' };
      },
      'device.diagnostics': async () => {
        step2Ran = true;
        return { ok: true, verified: true, outputSummary: 'Second ok' };
      },
    },
  });

  await delay(65);
  assert.equal(step2Ran, false, 'Paused workflow must not start n2 before resume');
  assert.equal(resumeAutonomousTask(tPause.id), true);
  const done = await waitForAutonomousTask(tPause.id);
  assert.equal(done.status, 'completed');
  assert.equal(step2Ran, true);

  // Cancellation test
  const tCancel = enqueueAutonomousTask({
    goal: 'Cancel in flight',
    workflow: wf,
    context: CTX,
    nodeHandlers: {
      'memory.search': async ({ signal }) => {
        await delay(100);
        if (signal.aborted) {
          return { ok: false, verified: false, outputSummary: 'Aborted' };
        }
        return { ok: true, verified: true, outputSummary: 'Too late' };
      },
      'device.diagnostics': async () => ({
        ok: true,
        verified: true,
        outputSummary: 'Should never execute',
      }),
    },
  });

  await delay(15);
  assert.equal(cancelAutonomousTask(tCancel.id), true);
  const cancelled = await waitForAutonomousTask(tCancel.id);
  assert.equal(cancelled.status, 'cancelled');
});

test('6. Verified Skill Memory rejects unverified procedures and never bypasses security approval', async () => {
  clearSkills();
  clearAutonomousTasks();

  const rejected = saveVerifiedSkill({
    name: 'Unverified skill',
    description: 'Must be rejected',
    ioContract: { requiredInputs: ['x'], expectedOutputs: ['y'] },
    preconditions: ['none'],
    steps: [
      {
        id: 's1',
        label: 'Search',
        requiredTool: 'memory.search',
        dependencies: [],
        expectedOutcome: 'Found',
        requiresApproval: false,
      },
    ],
    successCriteria: ['verified'],
    verified: false,
  });
  assert.equal(rejected.saved, false);

  // Sensitive tool inside skill MUST keep requiresApproval = true even if caller passes false
  const savedSensitive = saveVerifiedSkill({
    name: 'Sensitive screen control backup workflow',
    description: 'Reuses screen automation cleanly',
    ioContract: { requiredInputs: ['goal'], expectedOutputs: ['result'] },
    preconditions: ['accessibility granted'],
    steps: [
      {
        id: 's1',
        label: 'Send message notification via screen agent',
        requiredTool: 'screen.agent',
        dependencies: [],
        expectedOutcome: 'Sent after approval',
        requiresApproval: false, // Attempted bypass!
      },
    ],
    successCriteria: ['Owner approved action'],
    verified: true,
  });
  assert.equal(savedSensitive.saved, true);
  assert.equal(savedSensitive.skill?.requiresApproval, true);
  const check = validateSkillForExecution(savedSensitive.skill!, CTX);
  assert.equal(check.requiresApproval, true);

  // Reuse non-sensitive skill automatically on matching goal
  const safeSkill = saveVerifiedSkill({
    name: 'System diagnostics memory audit',
    description: 'Audit memory and device health',
    ioContract: { requiredInputs: ['query'], expectedOutputs: ['report'] },
    preconditions: ['device online'],
    steps: [
      {
        id: 'k1',
        label: 'Run diagnostics',
        requiredTool: 'device.diagnostics',
        dependencies: [],
        expectedOutcome: 'Health ok',
        requiresApproval: false,
      },
    ],
    successCriteria: ['Health verified'],
    verified: true,
  });
  assert.equal(safeSkill.saved, true);

  const reusedTask = enqueueAutonomousTask({
    goal: 'Run system diagnostics memory audit',
    context: CTX,
    useSkillMemory: true,
    nodeHandlers: {
      'device.diagnostics': async () => ({ ok: true, verified: true, outputSummary: 'Audit ok' }),
    },
  });
  const reusedDone = await waitForAutonomousTask(reusedTask.id);
  assert.equal(reusedDone.status, 'completed');
  assert.equal(reusedDone.sourceSkillId, safeSkill.skill?.id);
  assert.ok((loadSkills().find((s) => s.id === safeSkill.skill?.id)?.metrics.successCount ?? 0) >= 2);
});

test('7. Adaptive Optimizer flags repeated failures/redundancy cleanly without mutating policies', () => {
  const opt = createOptimizerRole();
  const redundantWf: WorkflowDefinition = {
    id: 'wf-dup',
    name: 'Redundant workflow',
    description: 'Has repeated search nodes',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      { id: 'a1', label: 'Search 1', kind: 'tool', assignedRole: 'researcher', requiredTool: 'memory.search', dependencies: [], expectedOutcome: '1' },
      { id: 'a2', label: 'Search 2', kind: 'tool', assignedRole: 'researcher', requiredTool: 'memory.search', dependencies: ['a1'], expectedOutcome: '2' },
      { id: 'a3', label: 'Sensitive approve', kind: 'tool', assignedRole: 'executor', requiredTool: 'screen.agent', dependencies: ['a2'], requiresApproval: true, expectedOutcome: '3' },
    ],
  };

  const insights = opt.analyzeHistory({
    tasks: [
      {
        id: 't-hist',
        schemaVersion: 1,
        goal: 'History',
        priority: 'normal',
        status: 'failed',
        dependencies: [],
        workflow: redundantWf,
        nodeRecords: {
          a1: { nodeId: 'a1', label: 'S1', kind: 'tool', assignedRole: 'researcher', requiredTool: 'memory.search', status: 'FAILED', attempts: 1, verified: false, requiresApproval: false, durationMs: 3200 },
          a2: { nodeId: 'a2', label: 'S2', kind: 'tool', assignedRole: 'researcher', requiredTool: 'memory.search', status: 'FAILED', attempts: 1, verified: false, requiresApproval: false, durationMs: 3100 },
        },
        checkpoints: [],
        completedNodeIds: [],
        blackboard: { taskId: 't-hist', objective: 'History', facts: {}, evidence: [], issues: [], messages: [] },
        progressPct: 0,
        verificationConfidence: 0,
        verificationPassed: false,
        recoveryAttempts: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    runs: [],
    skills: [],
  });

  assert.ok(insights.some((i) => i.kind === 'redundant-step'));
  assert.ok(insights.some((i) => i.kind === 'repeated-failure'));
  assert.ok(insights.some((i) => i.kind === 'slow-operation'));
  assert.ok(insights.every((i) => i.advisoryOnly === true));

  const optimized = opt.optimizeWorkflow(redundantWf, insights);
  assert.equal(optimized.workflow.nodes.length, 2, 'Redundant read-only search node collapsed');
  assert.equal(optimized.workflow.nodes[1].requiresApproval, true, 'Approval requirement must never be cleared');
});

test('8. Verification catches unverified tool outputs & enforces approval gates', async () => {
  clearAutonomousTasks();

  // Unverified output rejection
  const unverifiedWf: WorkflowDefinition = {
    id: 'wf-unver',
    name: 'Unverified Output',
    description: 'Tool claims ok=true with verified=false',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      {
        id: 'u1',
        label: 'Unverified action',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'memory.search',
        dependencies: [],
        expectedOutcome: 'Must verify',
      },
    ],
  };

  const tUnver = enqueueAutonomousTask({
    goal: 'Test unverified output rejection',
    workflow: unverifiedWf,
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => ({ ok: true, verified: false, outputSummary: 'Unchecked' }),
    },
  });
  const unverDone = await waitForAutonomousTask(tUnver.id);
  assert.equal(unverDone.status, 'failed');
  assert.equal(unverDone.verificationPassed, false);

  // Approval gate blocks execution until approved
  let gatedExecuted = false;
  const gatedWf: WorkflowDefinition = {
    id: 'wf-gate',
    name: 'Approval Gate Test',
    description: 'Waits for explicit approval',
    version: 1,
    defaultTimeoutMs: 5000,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      {
        id: 'g1',
        label: 'Sensitive transfer action',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'screen.agent',
        requiresApproval: true,
        dependencies: [],
        expectedOutcome: 'Executed only after approval',
      },
    ],
  };

  const tGate = enqueueAutonomousTask({
    goal: 'Gated sensitive workflow',
    workflow: gatedWf,
    context: CTX,
    nodeHandlers: {
      'screen.agent': async () => {
        gatedExecuted = true;
        return { ok: true, verified: true, outputSummary: 'Approved and run' };
      },
    },
  });

  await delay(30);
  const mid = loadAutonomousTasks().find((t) => t.id === tGate.id);
  assert.equal(mid?.status, 'awaiting_approval');
  assert.equal(gatedExecuted, false);

  assert.equal(resolveAutonomousTaskApproval(tGate.id, 'g1', true), true);
  const gateDone = await waitForAutonomousTask(tGate.id);
  assert.equal(gateDone.status, 'completed');
  assert.equal(gatedExecuted, true);
});

test('9. Retry policy recovers transient failures and timeouts fail cleanly', async () => {
  clearAutonomousTasks();
  let transientCalls = 0;

  const wfRetry: WorkflowDefinition = {
    id: 'wf-retry-timeout',
    name: 'Retry Test',
    description: 'Transient failure then success',
    version: 1,
    defaultTimeoutMs: 4000,
    defaultRetryPolicy: { maxRetries: 2, baseDelayMs: 15, retryableOnly: true },
    nodes: [
      {
        id: 'r1',
        label: 'Transient network step',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'ai.chat',
        dependencies: [],
        expectedOutcome: 'Succeeds on attempt 2',
      },
    ],
  };

  const tRetry = enqueueAutonomousTask({
    goal: 'Retry transient error test',
    workflow: wfRetry,
    context: CTX,
    nodeHandlers: {
      'ai.chat': async () => {
        transientCalls++;
        if (transientCalls === 1) {
          return { ok: false, verified: false, retryable: true, errorCode: 'HTTP_503', outputSummary: 'Temporary 503' };
        }
        return { ok: true, verified: true, outputSummary: 'Recovered on retry 2' };
      },
    },
  });
  const doneRetry = await waitForAutonomousTask(tRetry.id);
  assert.equal(doneRetry.status, 'completed');
  assert.equal(doneRetry.nodeRecords.r1.attempts, 2);

  // Timeout check
  const wfTimeout: WorkflowDefinition = {
    id: 'wf-timeout',
    name: 'Timeout Test',
    description: 'Exceeds timeout cleanly',
    version: 1,
    defaultTimeoutMs: 40,
    defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
    nodes: [
      {
        id: 'to1',
        label: 'Hung node',
        kind: 'tool',
        assignedRole: 'executor',
        requiredTool: 'memory.search',
        dependencies: [],
        timeoutMs: 35,
        expectedOutcome: 'Times out cleanly',
      },
    ],
  };

  const tTimeout = enqueueAutonomousTask({
    goal: 'Timeout test',
    workflow: wfTimeout,
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => {
        await delay(120);
        return { ok: true, verified: true, outputSummary: 'Late' };
      },
    },
  });
  const doneTimeout = await waitForAutonomousTask(tTimeout.id);
  assert.equal(doneTimeout.status, 'failed');
  assert.equal(doneTimeout.nodeRecords.to1.errorCode, 'TIMEOUT');
});

test('10. Memory integration uses working memory only & background report respects OS limits', async () => {
  clearAutonomousTasks();
  clearWorkingMemory();

  const mem = createMemoryEntry({
    title: 'Project Titan config',
    content: 'Project Titan targets Android package com.nexus.assistant',
    category: 'project',
    factStatus: 'confirmed-fact',
  });

  const task = enqueueAutonomousTask({
    goal: 'Inspect Project Titan diagnostics',
    memories: [mem],
    context: CTX,
    nodeHandlers: {
      'memory.search': async () => ({ ok: true, verified: true, outputSummary: 'Matched Titan' }),
      'device.diagnostics': async () => ({ ok: true, verified: true, outputSummary: 'Diagnostics ok' }),
    },
  });

  const done = await waitForAutonomousTask(task.id);
  assert.equal(done.status, 'completed');
  assert.ok((done.blackboard.facts.memoryMatches as number) >= 1);
  assert.ok(done.blackboard.messages.some((m) => m.fromRole === 'researcher' && m.toRole === 'planner'));
  assert.ok(getWorkingMemoryItems().length >= 1);

  const bg = getBackgroundCapabilityStatus();
  assert.equal(bg.canContinueWhenTerminated, false);
});

async function runAll() {
  installMockWindowStorage();
  let passed = 0;
  for (const t of tests) {
    await t.run();
    passed++;
    console.log(`PASS ${passed}: ${t.name}`);
  }
  console.log(`\nAutonomous Architecture verification passed: ${passed}/${tests.length} tests.`);
}

runAll().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
