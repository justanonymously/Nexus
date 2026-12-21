/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 9 Tests
 * Advanced Context & Memory Intelligence
 *
 * Covers:
 *   1. Context relevance, recency & explainable ranking (with informational-only authorization).
 *   2. Retrieval accuracy & redundant near-duplicate suppression (while preserving conflicts).
 *   3. Outdated & expired memory exclusion + safe temporary archival preserving pinned/confirmed facts.
 *   4. Conflicting memory protection & safe resolution advisory (never lets uncertain override confirmed).
 *   5. Duplicate memory prevention at ingestion (via existing memoryEngine).
 *   6. Temporary working context vs. persistent memory separation (never auto-promoted).
 *   7. Corrupted memory vault fallback quarantine & recovery reporting (with secret redaction).
 *   8. Bounded storage limits enforcement (max entries & dangling ref cleanup).
 *   9. Privacy protections (shareMemoryWithAI=false returns zero private memories; secret redaction).
 *  10. Outcome-aware context (Stage 5 + Stage 8: verified success vs failure vs unconfirmed/dispatched)
 *      and full integration with nexusOrchestrator.ts (zero fetch calls).
 *
 * Run: ./node_modules/.bin/tsx tests/nmaiStage9.test.ts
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
  throw new Error('NMAI Stage 9 tests must remain offline-first (zero fetch calls allowed)');
}) as typeof fetch;

import type { MemoryEntry } from '../src/core/types.ts';
import {
  clearAutonomousTasks,
  enqueueAutonomousTask,
  recoverInterruptedAutonomousTasks,
  saveAutonomousTasks,
  loadAutonomousTasks,
} from '../src/modules/autonomous/autonomousAgentManager.ts';
import { clearSkills, saveVerifiedSkill } from '../src/modules/autonomous/skillMemoryStore.ts';
import {
  clearWorkingMemory,
  ingestMemoryCandidates,
  retrieveMemoriesForTask,
  setWorkingMemoryItem,
} from '../src/modules/memory/memoryEngine.ts';
import {
  createMemoryEntry,
  getLastMemoryCorruptionReport,
  loadMemories,
} from '../src/modules/memory/memoryService.ts';
import {
  configureStage5Storage,
  createInMemoryStage5Driver,
} from '../src/modules/nmai/executionFeedbackStore.ts';
import { recordExecutionFeedback } from '../src/modules/nmai/adaptiveReliabilityEngine.ts';
import {
  archiveExpiredTemporaryContext,
  buildTaskContextPackage,
  NMAI_STAGE9_SCHEMA_VERSION,
  NMAI_STAGE9_SUBSYSTEM,
  recommendSafeConflictResolution,
  summarizeOutcomesForContext,
} from '../src/modules/nmai/contextMemoryIntelligence.ts';
import {
  buildIntegratedTaskPlan,
  buildTaskContextIntelligence,
  routeUserTurn,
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

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  configureStage5Storage(createInMemoryStage5Driver());
  clearWorkingMemory();
  clearAutonomousTasks();
  clearSkills();
  for (const k of Object.keys(memoryStorage)) delete memoryStorage[k];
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
  // 1. Context relevance, recency & explainable ranking
  await runTest('1. Ranks relevant recent confirmed memories highest with explainable matchReasons', () => {
    const now = Date.now();
    const fresh = createMemoryEntry({
      title: 'Battery Saver Preference',
      content: 'Turn on battery saver mode whenever phone battery drops below 20 percent.',
      category: 'preference',
      factStatus: 'confirmed-fact',
      importance: 9,
      confidence: 0.95,
    });
    const staleOld: MemoryEntry = {
      ...createMemoryEntry({
        title: 'Old Battery Note',
        content: 'Maybe battery saver helps sometimes.',
        category: 'note',
        factStatus: 'assumption',
        importance: 4,
        confidence: 0.5,
      }),
      createdAt: new Date(now - 60 * 86400_000).toISOString(),
      updatedAt: new Date(now - 60 * 86400_000).toISOString(),
      lastVerifiedAt: new Date(now - 60 * 86400_000).toISOString(),
    };
    const unrelated = createMemoryEntry({
      title: 'Pasta Recipe',
      content: 'Boil salted water and add basil sauce for dinner.',
      category: 'note',
      factStatus: 'confirmed-fact',
      importance: 8,
    });

    const pkg = buildTaskContextPackage({
      query: 'battery saver mode below 20',
      entries: [unrelated, staleOld, fresh],
      shareMemoryWithAI: true,
      nowMs: now,
    });

    assert.equal(pkg.schemaVersion, NMAI_STAGE9_SCHEMA_VERSION);
    assert.equal(pkg.subsystem, NMAI_STAGE9_SUBSYSTEM);
    assert.equal(pkg.authorizationLevel, 'informational-only');
    assert.equal(pkg.isSemanticAiModelCall, false);
    assert.ok(pkg.persistentMemories.length >= 1);
    assert.equal(pkg.persistentMemories[0].entry.id, fresh.id);
    assert.ok(pkg.persistentMemories[0].matchReasons.length > 0);
    assert.ok(!pkg.persistentMemories.some((m) => m.entry.id === unrelated.id));
    assert.equal(pkg.userPreferences.length, 1);
  });

  // 2. Redundant near-duplicate suppression at retrieval time (preserving conflicts)
  await runTest('2. Suppresses near-duplicate memories in retrieval output while preserving conflicting pairs', () => {
    const dupA = createMemoryEntry({
      title: 'Dark Theme Preference',
      content: 'Always use dark amoled theme inside NEXUS app interface.',
      category: 'preference',
      importance: 9,
    });
    const dupB = createMemoryEntry({
      title: 'Dark Theme Preference',
      content: 'Always use dark amoled theme inside NEXUS app interface.',
      category: 'preference',
      importance: 7,
    });
    const conflictA = createMemoryEntry({
      title: 'Reply Style',
      content: 'I prefer very concise short answers in chat.',
      category: 'preference',
      importance: 8,
    });
    const conflictB: MemoryEntry = {
      ...createMemoryEntry({
        title: 'Reply Style',
        content: 'I prefer detailed long answers in chat.',
        category: 'preference',
        importance: 8,
      }),
      conflictsWithIds: [conflictA.id],
    };
    conflictA.conflictsWithIds = [conflictB.id];

    const dupResult = retrieveMemoriesForTask([dupA, dupB], {
      query: 'dark amoled theme NEXUS',
      limit: 5,
    });
    assert.equal(dupResult.items.length, 1, 'Near-duplicate non-conflicting entries must be suppressed');

    const conflictResult = retrieveMemoriesForTask([conflictA, conflictB], {
      query: 'reply style answers',
      limit: 5,
    });
    assert.equal(conflictResult.items.length, 2, 'Conflicting entries must BOTH be preserved');
    assert.equal(conflictResult.contextSignal.hasConflicts, true);
  });

  // 3. Outdated/expired temporary context archival preserving durable & pinned memories
  await runTest('3. Archives expired and stale temporary context without touching pinned or confirmed facts', () => {
    const now = Date.now();
    const expiredTemp: MemoryEntry = {
      ...createMemoryEntry({
        title: 'Today WiFi Temp',
        content: 'Connected to cafe guest wifi temporarily.',
        category: 'short-term',
        factStatus: 'temporary',
      }),
      expiresAt: new Date(now - 3600_000).toISOString(),
    };
    const pinnedDurable: MemoryEntry = {
      ...createMemoryEntry({
        title: 'Core User Name',
        content: 'Owner name is Alex.',
        category: 'fact',
        factStatus: 'confirmed-fact',
        pinned: true,
      }),
      expiresAt: new Date(now - 3600_000).toISOString(), // pinned never expires
    };
    const confirmedFact = createMemoryEntry({
      title: 'Android Target',
      content: 'Target package is com.nexus.assistant.',
      category: 'project',
      factStatus: 'confirmed-fact',
    });

    const result = archiveExpiredTemporaryContext([expiredTemp, pinnedDurable, confirmedFact], {
      nowMs: now,
    });
    assert.equal(result.archived.length, 1);
    assert.equal(result.archived[0].id, expiredTemp.id);
    assert.ok(result.active.some((e) => e.id === pinnedDurable.id));
    assert.ok(result.active.some((e) => e.id === confirmedFact.id));
  });

  // 4. Conflicting memory protection & safe advisory
  await runTest('4. Never lets temporary/assumption entries silently override confirmed facts', () => {
    const confirmed = createMemoryEntry({
      title: 'Preferred Reply Length',
      content: 'Always give concise replies.',
      category: 'preference',
      factStatus: 'confirmed-fact',
      source: 'user',
      confidence: 0.95,
    });
    const weakTemp = createMemoryEntry({
      title: 'Preferred Reply Length',
      content: 'Maybe give long detailed replies today.',
      category: 'short-term',
      factStatus: 'temporary',
      source: 'auto-learned',
      confidence: 0.55,
    });
    const advisory = recommendSafeConflictResolution(confirmed, weakTemp);
    assert.equal(advisory.recommendedAction, 'keep-a-supersede-b');
    assert.equal(advisory.protectedEntryId, confirmed.id);
    assert.equal(advisory.safeToAutoResolve, false);

    // Reversed order still protects confirmed fact
    const advisoryRev = recommendSafeConflictResolution(weakTemp, confirmed);
    assert.equal(advisoryRev.recommendedAction, 'keep-b-supersede-a');
    assert.equal(advisoryRev.protectedEntryId, confirmed.id);
    assert.equal(advisoryRev.safeToAutoResolve, false);

    // Equal reliability requires explicit owner review
    const peerA = createMemoryEntry({
      title: 'Theme',
      content: 'Prefer blue theme.',
      category: 'preference',
      factStatus: 'user-stated',
      source: 'user',
      confidence: 0.85,
    });
    const peerB = createMemoryEntry({
      title: 'Theme',
      content: 'Prefer green theme.',
      category: 'preference',
      factStatus: 'user-stated',
      source: 'user',
      confidence: 0.85,
    });
    const tie = recommendSafeConflictResolution(peerA, peerB);
    assert.equal(tie.recommendedAction, 'require-user-review');
    assert.equal(tie.safeToAutoResolve, false);
  });

  // 5. Duplicate memory prevention at ingestion
  await runTest('5. Ingestion merges true duplicates and preserves contradictions separately', () => {
    const base = createMemoryEntry({
      title: 'Voice Language',
      content: 'Owner prefers English replies in voice assistant.',
      category: 'preference',
    });
    const dupIngest = ingestMemoryCandidates([base], [
      {
        title: 'Voice Language',
        content: 'Owner prefers English replies in voice assistant.',
        category: 'preference',
        source: 'user',
      },
    ]);
    assert.equal(dupIngest.mergedDuplicates.length, 1);
    assert.equal(dupIngest.entries.length, 1);

    const contraIngest = ingestMemoryCandidates([base], [
      {
        title: 'Voice Language',
        content: 'Owner does not prefer English replies in voice assistant.',
        category: 'preference',
        source: 'user',
      },
    ]);
    assert.equal(contraIngest.preservedContradictions.length, 1);
    assert.equal(contraIngest.entries.length, 2);
  });

  // 6. Temporary working context vs persistent memory separation
  await runTest('6. Working context stays separated from persistent memory and never auto-promotes', () => {
    const persistent = createMemoryEntry({
      title: 'Flashlight Habit',
      content: 'Keep flashlight handy for night walks.',
      category: 'preference',
    });
    setWorkingMemoryItem({
      key: 'current-step',
      value: 'Checking flashlight permission on screen right now.',
      source: 'planner',
    });

    const pkg = buildTaskContextPackage({
      query: 'flashlight',
      entries: [persistent],
      shareMemoryWithAI: true,
    });
    assert.equal(pkg.sessionWorkingContext.length, 1);
    assert.equal(pkg.persistentMemories.length, 1);
    assert.ok(pkg.promptLines.some((l) => l.startsWith('[working|temporary]')));
    // Persistent entries array untouched
    assert.equal(persistent.memoryLayer, 'preference');
  });

  // 7. Corrupted memory fallback quarantine & recovery reporting
  await runTest('7. Quarantines corrupt memory fallback JSON with secret redaction', async () => {
    window.localStorage.setItem(
      'nexus_memory_vault_v1',
      '{"broken": "Bearer secret-jwt-token-xyz123"'
    );
    const loaded = await loadMemories();
    assert.deepEqual(loaded.entries, []);
    const report = getLastMemoryCorruptionReport();
    assert.ok(report);
    assert.ok(report.reason.includes('Corrupt JSON'));
    const quarantinedRaw = window.localStorage.getItem('nexus_memory_quarantine_v1') ?? '';
    assert.ok(!quarantinedRaw.includes('secret-jwt-token-xyz123'));
  });

  // 8. Bounded storage limits & dangling reference cleanup
  await runTest('8. Enforces bounded maxEntries and cleans dangling relationship links', () => {
    const entries: MemoryEntry[] = [];
    for (let i = 0; i < 8; i += 1) {
      entries.push({
        ...createMemoryEntry({
          title: `Note ${i}`,
          content: `Unique content index ${i} for storage limit test.`,
          category: 'note',
          importance: i + 1,
        }),
        relatedIds: ['non-existent-id'],
      });
    }
    const res = archiveExpiredTemporaryContext(entries, {
      limits: {
        maxEntries: 4,
        maxContentChars: 2400,
        maxTotalBytes: 100_000,
        staleTemporaryDays: 14,
        staleUnverifiedDays: 90,
      },
    });
    assert.equal(res.active.length, 4);
    assert.equal(res.removedOverflow, 4);
    assert.ok(res.cleanedRefs >= 4);
    assert.ok(res.active.every((e) => !e.relatedIds?.includes('non-existent-id')));
  });

  // 9. Privacy protection (shareMemoryWithAI=false + secret redaction)
  await runTest('9. Blocks private memory sharing when disabled and redacts credentials in working context', () => {
    const secretSafe = createMemoryEntry({
      title: 'Private Note',
      content: 'Owner prefers quiet hours after 10pm.',
      category: 'preference',
    });
    setWorkingMemoryItem({
      key: 'temp-debug',
      value: 'Debug note with api_key=sk-1234567890abcdef123456',
      source: 'assistant',
    });

    const hidden = buildTaskContextPackage({
      query: 'quiet hours',
      entries: [secretSafe],
      shareMemoryWithAI: false,
    });
    assert.equal(hidden.privacySharedWithAI, false);
    assert.equal(hidden.persistentMemories.length, 0);
    assert.equal(hidden.sessionWorkingContext.length, 0);
    assert.equal(hidden.promptLines.length, 0);

    const shared = buildTaskContextPackage({
      query: 'quiet hours',
      entries: [secretSafe],
      shareMemoryWithAI: true,
    });
    assert.ok(shared.sessionWorkingContext.every((w) => !w.value.includes('sk-1234567890abcdef123456')));
  });

  // 10. Outcome-aware context (Stage 5 + Stage 8) & nexusOrchestrator integration
  await runTest('10. Distinguishes verified vs unconfirmed/dispatched/uncertain outcomes and integrates with nexusOrchestrator', () => {
    recordExecutionFeedback({
      requestId: 's9-ok-1',
      canonicalActionId: 'device.torch.set',
      sourceKind: 'workflow',
      verificationStatus: 'verified',
    });
    recordExecutionFeedback({
      requestId: 's9-disp-1',
      canonicalActionId: 'device.volume.set',
      sourceKind: 'workflow',
      verificationStatus: 'dispatched',
    });
    recordExecutionFeedback({
      requestId: 's9-fail-1',
      canonicalActionId: 'accessibility.element.click',
      sourceKind: 'workflow',
      verificationStatus: 'failed',
      errorCode: 'SELECTOR_NOT_FOUND',
    });

    // Seed an interrupted Stage 8 task with an uncertain RUNNING node
    const t = enqueueAutonomousTask({
      goal: 'Stage 8 interrupted check',
      context: CTX,
      autoStart: false,
      workflow: {
        id: 'wf-s9-int',
        name: 'Interrupted Check',
        description: 'Test',
        version: 1,
        defaultTimeoutMs: 5000,
        defaultRetryPolicy: { maxRetries: 0, baseDelayMs: 10, retryableOnly: true },
        nodes: [
          {
            id: 'u1',
            label: 'Mid-flight node',
            kind: 'tool',
            assignedRole: 'executor',
            requiredTool: 'memory.search',
            dependencies: [],
            expectedOutcome: 'ok',
          },
        ],
      },
    });
    saveAutonomousTasks(
      loadAutonomousTasks().map((item) =>
        item.id === t.id
          ? {
              ...item,
              status: 'running' as const,
              nodeRecords: { ...item.nodeRecords, u1: { ...item.nodeRecords.u1, status: 'RUNNING' as const } },
            }
          : item
      )
    );
    recoverInterruptedAutonomousTasks();

    const summary = summarizeOutcomesForContext();
    assert.equal(summary.verifiedSuccessCount, 1);
    assert.equal(summary.verifiedFailureCount, 1);
    assert.ok(summary.unconfirmedCount >= 2, 'Stage 5 downgrades dispatched -> unconfirmed and Stage 8 adds interrupted unconfirmed');
    assert.ok(summary.uncertainCount >= 1);
    assert.ok(summary.recentVerifiedActions.includes('device.torch.set'));
    assert.ok(!summary.recentVerifiedActions.includes('device.volume.set'), 'dispatched must NEVER be treated as verified success');
    assert.ok(summary.recentUnreliableActions.includes('accessibility.element.click'));
    assert.ok(summary.recentUncertainTaskIds.includes(t.id));

    // Verified Skill Memory integration
    const skill = saveVerifiedSkill({
      name: 'turn on flashlight',
      description: 'Turn flashlight on with verification.',
      ioContract: { requiredInputs: [], expectedOutputs: ['torch_state'] },
      preconditions: [],
      steps: [
        {
          id: 'sk1',
          label: 'Toggle torch on',
          requiredTool: 'device.torch',
          dependencies: [],
          expectedOutcome: 'Torch ON',
          requiresApproval: false,
        },
      ],
      successCriteria: ['Torch readback ON'],
      verified: true,
    });
    assert.equal(skill.saved, true);

    const mem = createMemoryEntry({
      title: 'Flashlight Reminder',
      content: 'Use flashlight when checking dark rooms.',
      category: 'preference',
    });

    const ctxPkg = buildTaskContextIntelligence({
      query: 'turn on flashlight',
      memories: [mem],
      shareMemoryWithAI: true,
      plannerContext: CTX,
    });
    assert.ok(ctxPkg.verifiedSkillIds.includes(skill.skill!.id));
    assert.ok(ctxPkg.outcomeSummary.unconfirmedCount >= 2);

    const routed = routeUserTurn({
      text: 'turn on flashlight',
      source: 'text',
      plannerContext: CTX,
      memories: [mem],
      shareMemoryWithAI: true,
    });
    assert.ok(routed.contextPackage);
    assert.equal(routed.contextPackage.authorizationLevel, 'informational-only');

    const planned = buildIntegratedTaskPlan({
      request: 'turn on flashlight',
      plannerContext: CTX,
      memories: [mem],
      shareMemoryWithAI: true,
    });
    assert.ok(planned.contextPackage);
    assert.equal(planned.taskPlan.executionMode, 'plan-only');
  });

  assert.equal(fetchCalls, 0, 'Stage 9 must make zero network fetch calls');
  globalThis.fetch = originalFetch;

  console.log(`\nNMAI Stage 9 Tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  globalThis.fetch = originalFetch;
  console.error(err);
  process.exit(1);
});
