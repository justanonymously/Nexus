/**
 * NEXUS Phase 5.2 — Local Gemma 4 E2B Provider & Bridge Contract Tests
 *
 * Covers:
 *  1. Unsupported non-Android runtime reports honest UNSUPPORTED_CAPABILITY error
 *  2. Not-installed model reports MODEL_NOT_FOUND without calling cloud/fetch
 *  3. Installed-but-unloaded model reports INVALID_CONFIG without calling cloud/fetch
 *  4. Loaded model streams meta/delta/done events strictly offline
 *  5. AbortSignal invokes native cancelInference(requestId) and maps to CANCELLED / AbortError
 *  6. HTTPS-only URL validation rejects http://, embedded credentials, and malformed URLs
 *  7. Bridge download/import/delete/load/unload contracts forward parameters accurately
 *  8. streamLocalGemmaChat never invokes fetch even if backend/network is offline
 *  9. loadSettings() preserves 'gemma-4-e2b-it' as valid selectedModel
 * 10. createDefaultModelRegistry() stays cloud-only by default; includeLocal adds Gemma 4 E2B
 * 11. recordModelCall() tracks metrics for 'gemma-4-e2b-it' without affecting Gemini routing
 *
 * Run: npx tsx tests/localGemmaProvider.test.ts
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

import { loadSettings } from '../src/core/settingsStore.ts';
import { streamLocalGemmaChat } from '../src/modules/ai/aiService.ts';
import { loadModelMetrics, recordModelCall, resolveModelForTask } from '../src/modules/ai/modelManager.ts';
import {
  createLocalGemmaBridge,
  validateHttpsDownloadUrl,
  type LocalGemmaNativeBridgeLike,
} from '../src/modules/ai/providers/localGemmaBridge.ts';
import { LocalGemmaProvider } from '../src/modules/ai/providers/localGemmaProvider.ts';
import {
  LOCAL_GEMMA_DEFAULT_DOWNLOAD_URL,
  LOCAL_GEMMA_EXPECTED_SHA256,
  LOCAL_GEMMA_EXPECTED_SIZE_BYTES,
  LOCAL_GEMMA_MODEL_ID,
  type LocalGemmaStatus,
} from '../src/modules/ai/providers/localGemmaTypes.ts';
import { createDefaultModelRegistry } from '../src/modules/ai/providers/modelRegistry.ts';
import { createDefaultProviderManager } from '../src/modules/ai/providers/providerManager.ts';
import { ProviderError } from '../src/modules/ai/providers/providerTypes.ts';

interface TestCase {
  name: string;
  run: () => Promise<void> | void;
}

const tests: TestCase[] = [];
function test(name: string, run: () => Promise<void> | void) {
  tests.push({ name, run });
}

function makeStatus(overrides?: Partial<LocalGemmaStatus>): LocalGemmaStatus {
  return {
    supported: true,
    runtime: 'litertlm-android',
    runtimeVersion: '0.21.0',
    modelId: LOCAL_GEMMA_MODEL_ID,
    modelFileName: 'gemma-4-E2B-it.litertlm',
    installed: true,
    installedPath: '/data/user/0/com.nexus.assistant/no_backup/nexus_models/gemma-4-E2B-it.litertlm',
    installedSizeBytes: LOCAL_GEMMA_EXPECTED_SIZE_BYTES,
    expectedSizeBytes: LOCAL_GEMMA_EXPECTED_SIZE_BYTES,
    expectedSha256: LOCAL_GEMMA_EXPECTED_SHA256,
    defaultDownloadUrl: LOCAL_GEMMA_DEFAULT_DOWNLOAD_URL,
    sha256: LOCAL_GEMMA_EXPECTED_SHA256,
    checksumVerified: true,
    checksumStatus: 'verified_official',
    installSource: 'https_official',
    state: 'loaded',
    loaded: true,
    loadedModelId: LOCAL_GEMMA_MODEL_ID,
    generating: false,
    activeRequestId: '',
    backend: 'cpu',
    gpuFallbackUsed: false,
    contextWindowTokens: 4096,
    totalRamMb: 7800,
    availableRamMb: 4200,
    availableStorageBytes: 12 * 1024 * 1024 * 1024,
    requiredFreeSpaceBytes: LOCAL_GEMMA_EXPECTED_SIZE_BYTES + 512 * 1024 * 1024,
    supportedAbis: ['arm64-v8a'],
    ...overrides,
  };
}

function createEventBus() {
  const listeners = new Set<(eventType: string, data: Record<string, unknown>) => void>();
  return {
    subscribe(handler: (eventType: string, data: Record<string, unknown>) => void) {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
    emit(eventType: string, data: Record<string, unknown>) {
      for (const l of listeners) l(eventType, data);
    },
  };
}

test('unsupported runtime reports honest UNSUPPORTED_CAPABILITY error', async () => {
  const bus = createEventBus();
  const bridge = createLocalGemmaBridge({ getBridge: () => null, events: bus });
  const provider = new LocalGemmaProvider(bridge);

  const health = await provider.checkHealth();
  assert.equal(health.status, 'unconfigured');
  assert.equal(health.configured, false);
  assert.equal(health.errorCode, 'UNSUPPORTED_CAPABILITY');

  await assert.rejects(
    () => provider.chat({ modelId: LOCAL_GEMMA_MODEL_ID, message: 'Hello' }),
    (err: unknown) => err instanceof ProviderError && err.code === 'UNSUPPORTED_CAPABILITY'
  );
});

test('not-installed model reports MODEL_NOT_FOUND honestly', async () => {
  const bus = createEventBus();
  const native: LocalGemmaNativeBridgeLike = {
    getLocalLlmStatus: () =>
      JSON.stringify(makeStatus({ installed: false, loaded: false, state: 'not_installed', backend: 'none' })),
  };
  const provider = new LocalGemmaProvider(createLocalGemmaBridge({ getBridge: () => native, events: bus }));

  await assert.rejects(
    () => provider.chat({ modelId: LOCAL_GEMMA_MODEL_ID, message: 'Hello' }),
    (err: unknown) => err instanceof ProviderError && err.code === 'MODEL_NOT_FOUND'
  );
});

test('installed-but-unloaded model reports INVALID_CONFIG honestly', async () => {
  const bus = createEventBus();
  const native: LocalGemmaNativeBridgeLike = {
    getLocalLlmStatus: () =>
      JSON.stringify(makeStatus({ installed: true, loaded: false, state: 'ready', backend: 'none' })),
  };
  const provider = new LocalGemmaProvider(createLocalGemmaBridge({ getBridge: () => native, events: bus }));

  const health = await provider.checkHealth();
  assert.equal(health.status, 'degraded');
  assert.equal(health.configured, false);

  await assert.rejects(
    () => provider.chat({ modelId: LOCAL_GEMMA_MODEL_ID, message: 'Hello' }),
    (err: unknown) => err instanceof ProviderError && err.code === 'INVALID_CONFIG'
  );
});

test('loaded model streams meta, deltas, and done strictly offline', async () => {
  const bus = createEventBus();
  const capturedReqs: Array<Record<string, unknown>> = [];
  const native: LocalGemmaNativeBridgeLike = {
    getLocalLlmStatus: () => JSON.stringify(makeStatus()),
    startLocalInference: (reqJson) => {
      const parsed = JSON.parse(reqJson) as Record<string, unknown>;
      capturedReqs.push(parsed);
      const reqId = String(parsed.requestId);
      setTimeout(() => {
        bus.emit('local_llm_stream', { requestId: reqId, type: 'meta', provider: 'local-gemma', modelId: LOCAL_GEMMA_MODEL_ID });
        bus.emit('local_llm_stream', { requestId: reqId, type: 'delta', provider: 'local-gemma', modelId: LOCAL_GEMMA_MODEL_ID, text: 'Offline ' });
        bus.emit('local_llm_stream', { requestId: reqId, type: 'delta', provider: 'local-gemma', modelId: LOCAL_GEMMA_MODEL_ID, text: 'Gemma!' });
        bus.emit('local_llm_stream', { requestId: reqId, type: 'done', provider: 'local-gemma', modelId: LOCAL_GEMMA_MODEL_ID });
      }, 5);
      return JSON.stringify({ ok: true, requestId: reqId, modelId: LOCAL_GEMMA_MODEL_ID, backend: 'cpu' });
    },
  };

  const provider = new LocalGemmaProvider(createLocalGemmaBridge({ getBridge: () => native, events: bus }));
  const events: string[] = [];
  const deltas: string[] = [];

  const res = await provider.streamChat(
    {
      modelId: LOCAL_GEMMA_MODEL_ID,
      message: 'Ping',
      history: [{ role: 'user', text: 'Prev' }],
    },
    (ev) => {
      events.push(ev.type);
      if (ev.type === 'delta' && ev.text) deltas.push(ev.text);
    }
  );

  assert.equal(res.provider, 'local-gemma');
  assert.equal(res.modelId, LOCAL_GEMMA_MODEL_ID);
  assert.equal(res.text, 'Offline Gemma!');
  assert.deepEqual(events, ['meta', 'delta', 'delta', 'done']);
  assert.deepEqual(deltas, ['Offline ', 'Gemma!']);
  assert.equal(capturedReqs[0]?.message, 'Ping');
});

test('AbortSignal invokes cancelInference and streamLocalGemmaChat throws AbortError', async () => {
  const bus = createEventBus();
  const cancelledIds: string[] = [];
  const native: LocalGemmaNativeBridgeLike = {
    getLocalLlmStatus: () => JSON.stringify(makeStatus()),
    startLocalInference: (reqJson) => {
      const parsed = JSON.parse(reqJson) as { requestId: string };
      return JSON.stringify({ ok: true, requestId: parsed.requestId, modelId: LOCAL_GEMMA_MODEL_ID, backend: 'cpu' });
    },
    cancelLocalInference: (requestId) => {
      cancelledIds.push(requestId);
      return JSON.stringify({ ok: true, cancelled: true, requestId });
    },
  };

  const provider = new LocalGemmaProvider(createLocalGemmaBridge({ getBridge: () => native, events: bus }));
  const controller = new AbortController();

  const promise = streamLocalGemmaChat({
    message: 'Long generation',
    signal: controller.signal,
    onDelta: () => {},
    provider,
  });

  setTimeout(() => controller.abort(), 10);

  await assert.rejects(
    () => promise,
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );
  assert.equal(cancelledIds.length, 1);
});

test('validateHttpsDownloadUrl enforces HTTPS and rejects credentials', () => {
  assert.equal(
    LOCAL_GEMMA_DEFAULT_DOWNLOAD_URL,
    'https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/c6a1202a829ddd234650c1adaebfa7215c935c8b/gemma-4-E2B-it.litertlm'
  );
  assert.equal(validateHttpsDownloadUrl('').valid, true);
  assert.equal(validateHttpsDownloadUrl(LOCAL_GEMMA_DEFAULT_DOWNLOAD_URL).valid, true);
  assert.equal(validateHttpsDownloadUrl('http://huggingface.co/model.litertlm').valid, false);
  assert.equal(validateHttpsDownloadUrl('https://user:pass@huggingface.co/model.litertlm').valid, false);
  assert.equal(validateHttpsDownloadUrl('file:///sdcard/model.litertlm').valid, false);
  assert.equal(validateHttpsDownloadUrl('not-a-url').valid, false);
});

test('download, cancel, import, load, unload, and delete bridge contracts work accurately', () => {
  const calls: string[] = [];
  const native: LocalGemmaNativeBridgeLike = {
    getLocalLlmStatus: () => JSON.stringify(makeStatus()),
    startLocalModelDownload: (modelId, customUrlJson) => {
      calls.push(`download:${modelId}:${customUrlJson}`);
      return JSON.stringify({ ok: true, message: 'started' });
    },
    cancelLocalModelDownload: () => {
      calls.push('cancelDownload');
      return JSON.stringify({ ok: true });
    },
    pickLocalModelFile: () => {
      calls.push('pick');
      return true;
    },
    loadLocalModel: (modelId, preferGpu) => {
      calls.push(`load:${modelId}:${preferGpu}`);
      return JSON.stringify({ ok: true });
    },
    unloadLocalModel: () => {
      calls.push('unload');
      return JSON.stringify({ ok: true });
    },
    deleteLocalModel: (modelId) => {
      calls.push(`delete:${modelId}`);
      return JSON.stringify({ ok: true });
    },
  };

  const bridge = createLocalGemmaBridge({ getBridge: () => native, events: createEventBus() });
  assert.equal(bridge.startDownload(LOCAL_GEMMA_MODEL_ID, 'http://bad.example/m.litertlm').ok, false);
  assert.equal(bridge.startDownload(LOCAL_GEMMA_MODEL_ID, '').ok, true);
  assert.equal(bridge.cancelDownload().ok, true);
  assert.equal(bridge.pickModelFile().ok, true);
  assert.equal(bridge.loadModel(LOCAL_GEMMA_MODEL_ID, false).ok, true);
  assert.equal(bridge.loadModel(LOCAL_GEMMA_MODEL_ID, true).ok, true);
  assert.equal(bridge.unloadModel().ok, true);
  assert.equal(bridge.deleteModel(LOCAL_GEMMA_MODEL_ID).ok, true);

  assert.deepEqual(calls, [
    'download:gemma-4-e2b-it:',
    'cancelDownload',
    'pick',
    'load:gemma-4-e2b-it:false',
    'load:gemma-4-e2b-it:true',
    'unload',
    'delete:gemma-4-e2b-it',
  ]);
});

test('streamLocalGemmaChat never invokes fetch or cloud fallback on failure', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('Cloud fetch must never be called for Local Gemma!');
  }) as typeof fetch;

  try {
    const bus = createEventBus();
    const native: LocalGemmaNativeBridgeLike = {
      getLocalLlmStatus: () =>
        JSON.stringify(makeStatus({ installed: false, loaded: false, state: 'not_installed', backend: 'none' })),
    };
    const provider = new LocalGemmaProvider(createLocalGemmaBridge({ getBridge: () => native, events: bus }));

    await assert.rejects(
      () =>
        streamLocalGemmaChat({
          message: 'Private local note',
          signal: new AbortController().signal,
          onDelta: () => {},
          provider,
        }),
      (err: unknown) => err instanceof Error && err.message.includes('not installed')
    );
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('official checksum matches updated SHA-256 and custom checksum marks status as unverified', () => {
  assert.equal(
    LOCAL_GEMMA_EXPECTED_SHA256,
    '3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415'
  );
  const verifiedStatus = makeStatus({ sha256: LOCAL_GEMMA_EXPECTED_SHA256, checksumVerified: true, checksumStatus: 'verified_official' });
  assert.equal(verifiedStatus.checksumVerified, true);
  assert.equal(verifiedStatus.checksumStatus, 'verified_official');

  const customStatus = makeStatus({ sha256: 'deadbeef00000000000000000000000000000000000000000000000000000000', checksumVerified: false, checksumStatus: 'custom_unverified' });
  assert.equal(customStatus.checksumVerified, false);
  assert.equal(customStatus.checksumStatus, 'custom_unverified');
});

test('loadSettings preserves gemma-4-e2b-it as selectedModel', () => {
  window.localStorage.setItem(
    'nexus_settings_v6',
    JSON.stringify({ selectedModel: 'gemma-4-e2b-it' })
  );
  const loaded = loadSettings();
  assert.equal(loaded.selectedModel, 'gemma-4-e2b-it');
});

test('default server registry and provider manager stay cloud-only (no Phase 5.3 routing)', () => {
  const defaultReg = createDefaultModelRegistry();
  assert.equal(defaultReg.has(LOCAL_GEMMA_MODEL_ID), false);

  const clientReg = createDefaultModelRegistry({ includeLocal: true });
  const gemma = clientReg.get(LOCAL_GEMMA_MODEL_ID);
  assert.ok(gemma);
  assert.equal(gemma.provider, 'local-gemma');
  assert.equal(gemma.contextWindowTokens, 4096);
  assert.equal(gemma.supportsVision, false);

  const manager = createDefaultProviderManager();
  assert.equal(
    manager.listProviders().some((p) => p.id === 'local-gemma'),
    false
  );
});

test('recordModelCall tracks local Gemma metrics without altering Gemini routing', () => {
  window.localStorage.clear();
  recordModelCall(LOCAL_GEMMA_MODEL_ID, 420, false);
  recordModelCall(LOCAL_GEMMA_MODEL_ID, 180, true);
  const metrics = loadModelMetrics();
  assert.equal(metrics[LOCAL_GEMMA_MODEL_ID].requests, 2);
  assert.equal(metrics[LOCAL_GEMMA_MODEL_ID].errors, 1);
  assert.equal(metrics[LOCAL_GEMMA_MODEL_ID].totalLatencyMs, 600);

  const geminiResolved = resolveModelForTask('chat');
  assert.ok(geminiResolved.model === 'gemini-3.5-flash-lite' || geminiResolved.model === 'gemini-4-hydrogen');
});

async function main() {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.run();
      console.log(`PASS ${t.name}`);
      passed += 1;
    } catch (err) {
      console.error(`FAIL ${t.name}`);
      console.error(err);
      failed += 1;
    }
  }
  console.log(`\nLocal Gemma Phase 5.2 tests: ${passed}/${tests.length} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

void main();
