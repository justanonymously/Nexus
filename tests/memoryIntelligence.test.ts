/**
 * NEXUS Phase 4.5 — Advanced Memory Intelligence Engine Verification Suite
 *
 * Tests all 8 memory layers, extraction quality, duplicate merging, contradiction
 * preservation & resolution, persistence & restart migration (v1 -> v2), semantic/
 * graph-boosted retrieval relevance, sensitive data filtering, Knowledge Graph
 * contract compliance, backup/restore, storage limits, deletion cleanup, and
 * privacy separation from routing telemetry.
 */

import assert from 'node:assert/strict';
import {
  buildKnowledgeGraphFromMemories,
  clearKnowledgeGraphCache,
  createLocalKnowledgeGraphProvider,
  loadKnowledgeGraphSnapshot,
  queryKnowledgeSubgraph,
} from '../src/modules/memory/knowledgeGraph';
import {
  clearWorkingMemory,
  computeMemoryStats,
  getWorkingMemoryItems,
  ingestMemoryCandidates,
  isLowValueStatement,
  resolveConflictPair,
  retrieveMemoriesForTask,
  setWorkingMemoryItem,
} from '../src/modules/memory/memoryEngine';
import {
  computeVaultChecksum,
  filterSensitiveMemoryContent,
} from '../src/modules/memory/memoryPrivacy';
import {
  buildVaultEnvelope,
  enforceMemoryStorageLimits,
  inferFactStatus,
  inferMemoryLayer,
  migrateMemoryPayload,
  validateMemoryVault,
} from '../src/modules/memory/memorySchema';
import {
  createMemoryEntry,
  detectMemoryConflicts,
  exportMemoryVaultJson,
  extractLocalHeuristicMemories,
  loadMemories,
  parseImportedMemories,
  persistAllMemories,
  restoreMemoryBackup,
  runMemoryMaintenance,
  saveMemoryBackup,
} from '../src/modules/memory/memoryService';
import { classifyRoutingRequest } from '../src/modules/ai/router/requestClassifier';
import { RoutingTelemetryStore } from '../src/modules/ai/router/routingTelemetry';

// Minimal localStorage shim for persistence/restart tests in Node
function installMockWindowStorage() {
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
  };
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: mockLocalStorage,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return store;
}

const tests: { name: string; run: () => Promise<void> | void }[] = [];
const test = (name: string, run: () => Promise<void> | void) => tests.push({ name, run });

test('1. Supports all 8 memory layers accurately', () => {
  assert.equal(inferMemoryLayer('short-term'), 'short-term');
  assert.equal(inferMemoryLayer('fact'), 'long-term');
  assert.equal(inferMemoryLayer('event'), 'episodic');
  assert.equal(inferMemoryLayer('insight'), 'semantic');
  assert.equal(inferMemoryLayer('procedural'), 'procedural');
  assert.equal(inferMemoryLayer('workflow'), 'procedural');
  assert.equal(inferMemoryLayer('project'), 'project');
  assert.equal(inferMemoryLayer('preference'), 'preference');
  assert.equal(inferMemoryLayer('correction'), 'preference');

  clearWorkingMemory();
  const wm = setWorkingMemoryItem({ key: 'active-task', value: 'Refactor memory engine', conversationId: 'c1' });
  assert.ok(wm);
  assert.equal(getWorkingMemoryItems('c1').length, 1);
  assert.equal(getWorkingMemoryItems('c2').length, 0);
  clearWorkingMemory();
});

test('2. Extraction filters low-value chatter and distinguishes factStatus', () => {
  assert.equal(isLowValueStatement('hi'), true);
  assert.equal(isLowValueStatement('thanks!'), true);
  assert.equal(isLowValueStatement('ok'), true);
  assert.equal(isLowValueStatement('What time is it?'), true);
  assert.equal(isLowValueStatement('I prefer concise dark-mode UI summaries'), false);

  assert.equal(extractLocalHeuristicMemories('hello').length, 0);
  assert.equal(extractLocalHeuristicMemories('ok thanks').length, 0);

  const pref = extractLocalHeuristicMemories('I prefer concise answers with numbered steps', {
    conversationId: 'conv-1',
  });
  assert.equal(pref.length, 1);
  assert.equal(pref[0].category, 'preference');
  assert.equal(pref[0].memoryLayer, 'preference');
  assert.equal(pref[0].factStatus, 'user-stated');

  const temp = extractLocalHeuristicMemories('I am working on the migration script temporarily for now');
  assert.equal(temp.length, 1);
  assert.equal(temp[0].factStatus, 'temporary');
  assert.equal(temp[0].expirationPolicy, '7d');

  assert.equal(
    inferFactStatus({ source: 'auto-learned', category: 'insight', content: 'The user probably enjoys Kotlin' }),
    'assumption'
  );
  assert.equal(
    inferFactStatus({ source: 'system', category: 'insight', content: 'Derived latency baseline' }),
    'ai-conclusion'
  );
  assert.equal(
    inferFactStatus({ source: 'user', category: 'fact', content: 'My timezone is UTC+8' }),
    'confirmed-fact'
  );
});

test('3. Duplicate detection merges true duplicates and preserves version history', () => {
  const report1 = ingestMemoryCandidates([], [
    {
      title: 'Response Style',
      content: 'Always provide concise bullet answers for coding questions.',
      category: 'preference',
      source: 'user',
      importance: 7,
      confidence: 0.85,
      tags: ['style'],
    },
  ]);
  assert.equal(report1.accepted.length, 1);
  assert.equal(report1.entries.length, 1);

  const report2 = ingestMemoryCandidates(report1.entries, [
    {
      title: 'Response Style',
      content: 'Always provide concise bullet answers for coding questions.',
      category: 'preference',
      source: 'auto-learned',
      importance: 9,
      confidence: 0.92,
      tags: ['coding'],
    },
  ]);
  assert.equal(report2.entries.length, 1, 'Exact duplicate should merge instead of duplicating');
  assert.equal(report2.mergedDuplicates.length, 1);
  assert.equal(report2.entries[0].version, 2);
  assert.equal(report2.entries[0].importance, 9);
  assert.ok(report2.entries[0].tags?.includes('coding'));
});

test('4. Contradiction detection preserves both entries and supports explicit resolution', () => {
  const first = ingestMemoryCandidates([], [
    {
      title: 'Answer Length',
      content: 'I prefer concise short answers whenever asking questions.',
      category: 'preference',
      source: 'user',
    },
  ]);
  const second = ingestMemoryCandidates(first.entries, [
    {
      title: 'Answer Length',
      content: 'I prefer detailed long answers whenever asking questions.',
      category: 'preference',
      source: 'user',
    },
  ]);

  assert.equal(second.entries.length, 2, 'Contradiction must NEVER silently overwrite existing entry');
  assert.equal(second.preservedContradictions.length, 1);
  assert.equal(second.mergedDuplicates.length, 0);

  const detected = detectMemoryConflicts(second.entries);
  assert.equal(detected.length, 1);
  assert.equal(detected[0].type, 'contradiction');

  // Verify explicit link on both entries
  assert.ok(second.entries[0].conflictsWithIds?.includes(second.entries[1].id));
  assert.ok(second.entries[1].conflictsWithIds?.includes(second.entries[0].id));

  // Resolve by superseding B with A
  const resolved = resolveConflictPair(
    second.entries,
    second.entries[0].id,
    second.entries[1].id,
    'keep-a-supersede-b'
  );
  const kept = resolved.find((e) => e.id === second.entries[0].id)!;
  const superseded = resolved.find((e) => e.id === second.entries[1].id)!;
  assert.equal(kept.conflictsWithIds, undefined);
  assert.equal(superseded.supersededById, kept.id);
  assert.equal(superseded.outdated, true);
  assert.equal(detectMemoryConflicts(resolved).length, 0);
});

test('5. Schema migration upgrades v1 raw arrays to v2 envelope without losing data', async () => {
  const rawStore = installMockWindowStorage();
  const legacyV1 = [
    {
      id: 'legacy-1',
      title: 'Favorite Language',
      content: 'User builds Android apps with Kotlin and TypeScript.',
      category: 'project',
      pinned: true,
      createdAt: '2025-11-01T10:00:00.000Z',
      updatedAt: '2025-11-02T10:00:00.000Z',
    },
    {
      id: 'legacy-secret',
      title: 'Accidental key paste',
      content: 'gsk_1234567890abcdefghijklmnop',
      category: 'note',
      pinned: false,
      createdAt: '2025-11-03T10:00:00.000Z',
      updatedAt: '2025-11-03T10:00:00.000Z',
    },
    {
      id: 'legacy-embedded',
      title: 'Server Config',
      content: 'Backend uses api_key=AIzaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5 for staging.',
      category: 'note',
      pinned: false,
      createdAt: '2025-11-04T10:00:00.000Z',
      updatedAt: '2025-11-04T10:00:00.000Z',
    },
  ];
  rawStore.set('nexus_memory_vault_v1', JSON.stringify(legacyV1));

  const migrated = migrateMemoryPayload(legacyV1);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.fromVersion, 1);
  assert.equal(migrated.droppedCount, 1, 'Standalone raw secret must be dropped during migration');
  assert.equal(migrated.entries.length, 2);
  assert.equal(migrated.entries[0].schemaVersion, 2);
  assert.equal(migrated.entries[0].memoryLayer, 'project');
  assert.equal(migrated.entries[1].redacted, true);
  assert.ok(!migrated.entries[1].content.includes('AIzaSyA1B2C3D4E5F6'));

  // Simulate full load -> persist -> restart reload cycle
  const loaded = await loadMemories();
  assert.equal(loaded.backend, 'localStorage');
  assert.equal(loaded.migratedFromVersion, 1);
  assert.equal(loaded.entries.length, 2);

  // Check stored envelope is now v2 with checksum
  const savedEnvelope = JSON.parse(rawStore.get('nexus_memory_vault_v1')!);
  assert.equal(savedEnvelope.schemaVersion, 2);
  assert.equal(savedEnvelope.integrityChecksum, computeVaultChecksum(savedEnvelope.entries));

  await persistAllMemories(loaded.entries);
  const reloaded = await loadMemories();
  assert.equal(reloaded.entries.length, 2);
  assert.equal(reloaded.entries.find((e) => e.id === 'legacy-1')?.pinned, true);
});

test('6. Retrieval relevance ranks semantic/project/continuity matches and skips noise', () => {
  clearWorkingMemory();
  clearKnowledgeGraphCache();

  const nexusProj = createMemoryEntry({
    title: 'NEXUS Backend URL',
    content: 'Production server endpoint is https://nexus-personal-assistant.ai.studio for Android sync.',
    category: 'project',
    projectId: 'nexus-app',
    conversationId: 'conv-alpha',
    importance: 9,
  });
  const stylePref = createMemoryEntry({
    title: 'Tone Preference',
    content: 'Keep spoken answers brief and concise on mobile.',
    category: 'preference',
    importance: 8,
  });
  const unrelated = createMemoryEntry({
    title: 'Pasta Recipe',
    content: 'Boil water with salt and simmer marinara sauce with fresh basil.',
    category: 'note',
    importance: 9,
  });
  const superseded = {
    ...createMemoryEntry({
      title: 'Old Server URL',
      content: 'Old NEXUS backend endpoint was localhost:4000.',
      category: 'project',
      projectId: 'nexus-app',
    }),
    supersededById: nexusProj.id,
    outdated: true,
  };
  const expired = createMemoryEntry({
    title: 'Yesterday NEXUS check',
    content: 'Temporary NEXUS server maintenance window.',
    category: 'short-term',
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });

  const all = [nexusProj, stylePref, unrelated, superseded, expired];
  buildKnowledgeGraphFromMemories(all);

  // Query about NEXUS server should return nexusProj, NOT pasta recipe, superseded, or expired
  const serverRes = retrieveMemoriesForTask(all, {
    query: 'What is the NEXUS backend server URL?',
    projectId: 'nexus-app',
    conversationId: 'conv-alpha',
  });
  assert.equal(serverRes.authorizationLevel, 'informational-only');
  assert.ok(serverRes.items.some((i) => i.entry.id === nexusProj.id));
  assert.ok(!serverRes.items.some((i) => i.entry.id === unrelated.id), 'Irrelevant note must not be injected');
  assert.ok(!serverRes.items.some((i) => i.entry.id === superseded.id), 'Superseded entry excluded by default');
  assert.ok(!serverRes.items.some((i) => i.entry.id === expired.id), 'Expired entry excluded');
  assert.equal(serverRes.contextSignal.projectMatched, true);

  // Semantic recall: querying "format response length" should retrieve "brief and concise" preference
  const semRes = retrieveMemoriesForTask(all, {
    query: 'How should you format your response?',
  });
  assert.ok(semRes.items.some((i) => i.entry.id === stylePref.id));

  // Greeting-only turn must NOT inject unrelated non-pinned memories
  const greetRes = retrieveMemoriesForTask(all, { query: 'hello' });
  assert.equal(greetRes.items.length, 0);
});

test('7. Sensitive information filtering blocks raw secrets and redacts embedded credentials', () => {
  const rawGsk = filterSensitiveMemoryContent('gsk_1234567890abcdefghijklmnop');
  assert.equal(rawGsk.blocked, true);

  const rawPw = filterSensitiveMemoryContent('my password is SuperSecretPassword123');
  assert.equal(rawPw.blocked, true);

  const embedded = filterSensitiveMemoryContent('Use Bearer eyJhbGciOiJIUzI1NiJ9.abcdef.123456 for API debug');
  assert.equal(embedded.blocked, false);
  assert.equal(embedded.redacted, true);
  assert.ok(!embedded.text.includes('eyJhbGciOiJIUzI1NiJ9'));

  const ingestBlocked = ingestMemoryCandidates([], [
    { title: 'API Key', content: 'sk-1234567890abcdefghijklmnop', category: 'note', source: 'user' },
  ]);
  assert.equal(ingestBlocked.blockedSensitive.length, 1);
  assert.equal(ingestBlocked.entries.length, 0);
});

test('8. Knowledge Graph extracts typed entities, edges, contradictions, and obeys contract', async () => {
  clearKnowledgeGraphCache();
  const m1 = createMemoryEntry({
    title: 'Meet Alice',
    content: 'Review roadmap.pdf with Alice using Notion for project Nexus.',
    category: 'event',
    projectId: 'Nexus',
  });
  const m2 = createMemoryEntry({
    title: 'Dark Theme',
    content: 'I prefer dark mode in Notion on Android.',
    category: 'preference',
    projectId: 'Nexus',
  });
  const m3 = {
    ...createMemoryEntry({
      title: 'Light Theme',
      content: 'I prefer light mode in Notion on Android.',
      category: 'preference',
      projectId: 'Nexus',
    }),
    conflictsWithIds: [m2.id],
  };
  m2.conflictsWithIds = [m3.id];

  const provider = createLocalKnowledgeGraphProvider(() => [m1, m2, m3]);
  assert.equal(provider.descriptor.id, 'knowledge-graph');
  assert.equal(provider.descriptor.readiness, 'ready');

  const rebuilt = await provider.rebuildFromMemories();
  assert.ok(rebuilt.nodeCount >= 4);
  assert.ok(rebuilt.edgeCount >= 3);

  const sub = await provider.querySubgraph({ seedText: 'Notion', maxDepth: 1 });
  assert.ok(sub.nodes.length >= 2);
  assert.ok(sub.nodes.some((n) => n.label.toLowerCase() === 'notion'));

  const contradictions = await provider.findContradictions();
  assert.ok(contradictions.length >= 1);

  const snap = loadKnowledgeGraphSnapshot();
  assert.ok(snap.nodes.some((n) => n.type === 'person' && n.label === 'Alice'));
  assert.ok(snap.nodes.some((n) => n.type === 'app' && n.label === 'Notion'));
  assert.ok(queryKnowledgeSubgraph(snap, { nodeTypes: ['project'] }).nodes.length >= 1);
});

test('9. Deletion cleanup, storage limits, backup/restore, export & integrity validation', () => {
  installMockWindowStorage();
  const a = createMemoryEntry({ title: 'A', content: 'Project specification alpha note.', category: 'project', pinned: true });
  const b = createMemoryEntry({ title: 'B', content: 'Temporary note beta.', category: 'short-term', expiresAt: new Date(Date.now() - 10_000).toISOString() });
  const c = createMemoryEntry({ title: 'C', content: 'Linked note gamma.', category: 'note' });
  a.relatedIds = [c.id, 'missing-id'];

  const validationBefore = validateMemoryVault([a, b, c]);
  assert.equal(validationBefore.expiredCount, 1);
  assert.equal(validationBefore.danglingReferenceCount, 1);

  const maintenance = runMemoryMaintenance([a, b, c]);
  assert.equal(maintenance.removedExpired, 1);
  assert.equal(maintenance.cleanedRefs, 1);
  assert.equal(maintenance.entries.length, 2);
  assert.deepEqual(maintenance.entries.find((e) => e.id === a.id)?.relatedIds, [c.id]);

  // Storage overflow cap keeps pinned & highest importance
  const many = [
    a,
    ...Array.from({ length: 10 }, (_, i) =>
      createMemoryEntry({ title: `Item ${i}`, content: `Note content number ${i} stored cleanly.`, category: 'note', importance: i + 1 })
    ),
  ];
  const capped = enforceMemoryStorageLimits(many, {
    maxEntries: 5,
    maxContentChars: 2400,
    maxTotalBytes: 2 * 1024 * 1024,
    staleTemporaryDays: 7,
    staleUnverifiedDays: 120,
  });
  assert.equal(capped.entries.length, 5);
  assert.ok(capped.entries.some((e) => e.id === a.id), 'Pinned entry preserved across overflow cleanup');

  // Backup & restore + v2 JSON export/import roundtrip
  const snap = saveMemoryBackup(maintenance.entries, 'Unit test snapshot');
  assert.ok(snap);
  const restored = restoreMemoryBackup(snap!.id);
  assert.equal(restored?.length, 2);

  const exportedJson = exportMemoryVaultJson(maintenance.entries);
  const parsedExport = JSON.parse(exportedJson);
  assert.equal(parsedExport.schemaVersion, 2);
  assert.equal(parsedExport.packageId, 'com.nexus.assistant');
  assert.ok(parsedExport.knowledgeGraph);

  const reimported = parseImportedMemories(exportedJson);
  assert.equal(reimported.length, 2);

  const stats = computeMemoryStats(maintenance.entries);
  assert.equal(stats.total, 2);
  assert.equal(stats.pinned, 1);

  // Envelope checksum validation catches tampering
  const env = buildVaultEnvelope(maintenance.entries);
  assert.equal(validateMemoryVault(maintenance.entries, undefined, env.integrityChecksum).valid, true);
  assert.equal(validateMemoryVault(maintenance.entries, undefined, 'v2-bad00000').valid, false);
});

test('10. Routing integration keeps private memory text out of telemetry', () => {
  const withoutMemory = classifyRoutingRequest({
    message: 'Summarize this architecture note',
  });
  const withMemory = classifyRoutingRequest({
    message: 'Summarize this architecture note',
    extraContextTokens: 850,
  });
  assert.equal(withMemory.contextEstimateTokens, withoutMemory.contextEstimateTokens + 850);

  const telemetry = new RoutingTelemetryStore();
  telemetry.recordAttempt({
    provider: 'gemini',
    ok: true,
    latencyMs: 320,
  });
  telemetry.recordOutcome({
    decision: {
      decisionId: 'rt-mem-test',
      decidedAt: new Date().toISOString(),
      classification: withMemory,
      selected: {
        provider: 'gemini',
        modelId: 'gemini-3.5-flash-lite',
        displayName: 'Gemini 3.5 Flash Lite',
        reason: 'memory-aware routing check',
      },
      fallbackChain: [],
      mode: 'auto',
      skipped: [],
    },
    finalProvider: 'gemini',
    finalModel: 'gemini-3.5-flash-lite',
    ok: true,
    latencyMs: 320,
    fallbackUsed: false,
  });
  const snapJson = JSON.stringify(telemetry.snapshot([]));
  assert.ok(!snapJson.includes('architecture note'));
  assert.ok(!snapJson.includes('SuperSecret'));
});

async function run() {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.run();
      console.log(`PASS  ${t.name}`);
      passed++;
    } catch (err) {
      failed++;
      console.error(`FAIL  ${t.name}`);
      console.error(err);
    }
  }
  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${tests.length})`);
  if (failed > 0) process.exit(1);
}

void run();
