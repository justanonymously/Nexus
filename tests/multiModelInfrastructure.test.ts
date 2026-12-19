/**
 * NEXUS Phase 4.3 — Multi-Model Infrastructure Unit Tests
 *
 * Tests:
 *   1. Gemini compatibility (models, chat, streaming, store: false)
 *   2. Provider registration (add, list, duplicate error, replace, no auto-routing)
 *   3. Configuration validation (missing key, placeholder, URL & SSRF blocking)
 *   4. Unsupported capabilities & unknown/mismatched models
 *   5. Provider error normalization (401/403, 429, 404, network, upstream)
 *   6. Timeout enforcement & abort handling
 *   7. Streaming (Gemini stream events + OpenAI-compatible SSE parsing)
 *   8. Credential redaction (errors, health reports, public snapshots)
 *   9. Health service (never fakes healthy, TTL caching, failure reporting)
 *  10. Strict explicit-only dispatch (never auto-routes across providers)
 *
 * Run: npx tsx tests/multiModelInfrastructure.test.ts
 */

import assert from 'node:assert/strict';
import type { GoogleGenAI } from '@google/genai';
import { GeminiProvider } from '../src/modules/ai/providers/geminiProvider';
import { createDefaultModelRegistry, ModelRegistry } from '../src/modules/ai/providers/modelRegistry';
import {
  OpenAICompatibleProvider,
  validateOpenAICompatibleBaseUrl,
} from '../src/modules/ai/providers/openAICompatibleProvider';
import { ProviderHealthService } from '../src/modules/ai/providers/providerHealthService';
import { ProviderManager } from '../src/modules/ai/providers/providerManager';
import {
  ProviderError,
  redactProviderSecrets,
  type ProviderStreamEvent,
} from '../src/modules/ai/providers/providerTypes';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(`      ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  }
}

function makeFakeGeminiClient(
  handler: (params: Record<string, unknown>, opts?: { signal?: AbortSignal }) => unknown
): GoogleGenAI {
  return {
    interactions: {
      create: async (params: Record<string, unknown>, opts?: { signal?: AbortSignal }) =>
        handler(params, opts),
    },
  } as unknown as GoogleGenAI;
}

async function* asyncEvents(events: Record<string, unknown>[]) {
  for (const ev of events) {
    yield ev;
  }
}

async function run() {
  // 1. Gemini compatibility
  await test('1. Gemini compatibility: default models, non-streaming chat, and store: false preserved', async () => {
    let capturedParams: Record<string, unknown> | null = null;
    const gemini = new GeminiProvider({
      getApiKey: () => 'AIzaTestFakeKey1234567890ABCDEFGH',
      clientFactory: () =>
        makeFakeGeminiClient((params) => {
          capturedParams = params;
          return asyncEvents([
            { event_type: 'interaction.created', interaction: { id: 'ix-123' } },
            { event_type: 'step.delta', delta: { type: 'text', text: 'Hello ' } },
            { event_type: 'step.delta', delta: { type: 'text', text: 'NEXUS!' } },
            { event_type: 'interaction.completed', interaction: { id: 'ix-123' } },
          ]);
        }),
    });

    const manager = new ProviderManager({ defaultProviderId: 'gemini' });
    manager.registerProvider(gemini);

    const models = manager.listModels({ provider: 'gemini' });
    assert.ok(models.some((m) => m.modelId === 'gemini-3.5-flash-lite'));
    assert.ok(models.some((m) => m.modelId === 'gemini-4-hydrogen'));
    assert.ok(models.some((m) => m.modelId === 'gemini-3.8-flash-lite-tts'));
    // Unverified context windows must stay null (never invented)
    for (const m of models) {
      assert.equal(m.contextWindowTokens, null);
    }

    const res = await manager.chat({
      providerId: 'gemini',
      modelId: 'gemini-3.5-flash-lite',
      message: 'Ping',
      history: [{ role: 'user', text: 'Earlier turn' }],
      systemInstruction: 'Stay concise.',
    });

    assert.equal(res.text, 'Hello NEXUS!');
    assert.equal(res.interactionId, 'ix-123');
    assert.equal(res.provider, 'gemini');
    assert.equal(capturedParams?.['store'], false);
    assert.equal(capturedParams?.['model'], 'gemini-3.5-flash-lite');
    assert.ok(Array.isArray(capturedParams?.['input']));
  });

  // 2. Provider registration
  await test('2. Provider registration prevents duplicates, supports replacement, and hides secrets', async () => {
    const manager = new ProviderManager();
    const g1 = new GeminiProvider({ getApiKey: () => 'AIzaSecretValue1234567890ABCDEFGH' });
    const oai = new OpenAICompatibleProvider({ getBaseUrl: () => '', getApiKey: () => '', getModelId: () => '' });

    manager.registerProvider(g1);
    manager.registerProvider(oai);
    assert.equal(manager.listProviders().length, 2);

    assert.throws(() => manager.registerProvider(g1), /already registered/);

    const g2 = new GeminiProvider({ getApiKey: () => 'AIzaReplacement1234567890ABCDEFG' });
    manager.replaceProvider(g2);
    assert.equal(manager.getProvider('gemini'), g2);

    const snapshot = await manager.getPublicProviderSnapshot();
    const serialized = JSON.stringify(snapshot);
    assert.doesNotMatch(serialized, /AIzaReplacement/);
    assert.equal(snapshot.find((p) => p.id === 'gemini')?.configured, true);
    assert.equal(snapshot.find((p) => p.id === 'openai-compatible')?.configured, false);
  });

  // 3. Configuration validation
  await test('3. Configuration validation blocks placeholders, insecure URLs, embedded credentials, and SSRF hosts', () => {
    const missingGemini = new GeminiProvider({ getApiKey: () => '' });
    assert.equal(missingGemini.validateConfig().configured, false);
    assert.deepEqual(missingGemini.validateConfig().missingEnvVars, ['GEMINI_API_KEY']);

    const placeholderGemini = new GeminiProvider({ getApiKey: () => 'MY_GEMINI_API_KEY' });
    assert.equal(placeholderGemini.validateConfig().configured, false);

    assert.equal(validateOpenAICompatibleBaseUrl('http://api.example.com/v1').valid, false);
    assert.equal(validateOpenAICompatibleBaseUrl('https://user:pass@api.example.com/v1').valid, false);
    assert.equal(validateOpenAICompatibleBaseUrl('https://169.254.169.254/latest/meta-data').valid, false);
    assert.equal(validateOpenAICompatibleBaseUrl('https://127.0.0.1:8080/v1').valid, false);
    assert.equal(validateOpenAICompatibleBaseUrl('https://192.168.1.10/v1').valid, false);
    assert.equal(validateOpenAICompatibleBaseUrl('https://10.0.0.5/v1').valid, false);
    assert.equal(validateOpenAICompatibleBaseUrl('https://172.16.0.9/v1').valid, false);

    const valid = validateOpenAICompatibleBaseUrl('https://api.example.com/v1/');
    assert.equal(valid.valid, true);
    assert.equal(valid.normalizedUrl, 'https://api.example.com/v1');

    const localAllowed = validateOpenAICompatibleBaseUrl('http://127.0.0.1:11434/v1', true);
    assert.equal(localAllowed.valid, true);

    const badOai = new OpenAICompatibleProvider({
      getBaseUrl: () => 'https://169.254.169.254/latest',
      getApiKey: () => 'sk-test-1234567890abcdef',
      getModelId: () => 'llama-3',
    });
    assert.equal(badOai.validateConfig().configured, false);
    assert.equal(badOai.validateConfig().valid, false);
  });

  // 4. Unsupported capabilities & unknown models
  await test('4. Rejects unsupported capabilities, unknown models, and mismatched providers', async () => {
    const manager = new ProviderManager();
    manager.registerProvider(new GeminiProvider({ getApiKey: () => 'AIzaFakeTestKey1234567890ABCDEFG' }));

    await assert.rejects(
      () => manager.streamChat({ modelId: 'gemini-3.8-flash-lite-tts', message: 'Hi' }, () => {}),
      (err: unknown) => err instanceof ProviderError && err.code === 'UNSUPPORTED_CAPABILITY'
    );

    await assert.rejects(
      () => manager.chat({ modelId: 'nonexistent-model', message: 'Hi' }),
      (err: unknown) => err instanceof ProviderError && err.code === 'MODEL_NOT_FOUND'
    );

    await assert.rejects(
      () =>
        manager.chat({
          providerId: 'openai-compatible',
          modelId: 'gemini-3.5-flash-lite',
          message: 'Hi',
        }),
      (err: unknown) => err instanceof ProviderError && err.code === 'INVALID_REQUEST'
    );

    const registry: ModelRegistry = createDefaultModelRegistry();
    assert.equal(registry.supportsCapability('gemini-3.8-flash-lite-tts', 'audio-tts'), true);
    assert.equal(registry.supportsCapability('gemini-3.8-flash-lite-tts', 'streaming'), false);
    assert.equal(registry.supportsCapability('gemini-3.5-flash-lite', 'vision'), true);
  });

  // 5. Provider error normalization
  await test('5. Normalizes 401/403, 429, 404, network, and upstream errors accurately', () => {
    const gemini = new GeminiProvider({ getApiKey: () => 'AIzaSecretKey1234567890ABCDEFGHI' });

    const authErr = gemini.normalizeError(new Error('403 PERMISSION_DENIED API_KEY_INVALID'));
    assert.equal(authErr.code, 'INVALID_KEY');
    assert.equal(authErr.status, 403);
    assert.equal(authErr.retryable, false);

    const quotaErr = gemini.normalizeError(new Error('429 RESOURCE_EXHAUSTED quota exceeded'));
    assert.equal(quotaErr.code, 'QUOTA_EXCEEDED');
    assert.equal(quotaErr.status, 429);
    assert.equal(quotaErr.retryable, true);

    const notFoundErr = gemini.normalizeError(new Error('404 MODEL_NOT_FOUND'));
    assert.equal(notFoundErr.code, 'MODEL_NOT_FOUND');
    assert.equal(notFoundErr.status, 404);

    const netErr = gemini.normalizeError(new Error('fetch failed ECONNREFUSED'));
    assert.equal(netErr.code, 'NETWORK_ERROR');
    assert.equal(netErr.retryable, true);

    const genericErr = gemini.normalizeError(new Error('Upstream crash with AIzaSecretKey1234567890ABCDEFGHI'));
    assert.equal(genericErr.code, 'UPSTREAM_ERROR');
    assert.equal(genericErr.redacted, true);
    assert.doesNotMatch(genericErr.message, /AIzaSecretKey1234567890ABCDEFGHI/);
  });

  // 6. Timeouts
  await test('6. Enforces hard timeout on hung Gemini and OpenAI-compatible requests', async () => {
    const hungGemini = new GeminiProvider({
      getApiKey: () => 'AIzaFakeTimeoutKey1234567890ABCD',
      clientFactory: () =>
        makeFakeGeminiClient(
          (_params, opts) =>
            new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener('abort', () => reject(new Error('AbortError: aborted')));
            })
        ),
    });

    await assert.rejects(
      () =>
        hungGemini.chat({
          modelId: 'gemini-3.5-flash-lite',
          message: 'Wait forever',
          timeoutMs: 40,
        }),
      (err: unknown) => err instanceof ProviderError && err.code === 'TIMEOUT' && err.status === 504 && err.retryable
    );

    const hungOai = new OpenAICompatibleProvider({
      getBaseUrl: () => 'https://api.example.com/v1',
      getApiKey: () => 'sk-test-timeout-1234567890abcdef',
      getModelId: () => 'test-model',
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('AbortError: aborted')));
        }),
    });

    await assert.rejects(
      () => hungOai.chat({ modelId: 'test-model', message: 'Hang', timeoutMs: 40 }),
      (err: unknown) => err instanceof ProviderError && err.code === 'TIMEOUT'
    );
  });

  // 7. Streaming (Gemini & OpenAI-compatible SSE)
  await test('7. Streaming emits meta/delta/done for Gemini and parses OpenAI-compatible SSE cleanly', async () => {
    const gemini = new GeminiProvider({
      getApiKey: () => 'AIzaFakeStreamKey1234567890ABCDE',
      clientFactory: () =>
        makeFakeGeminiClient(() =>
          asyncEvents([
            { event_type: 'interaction.created', interaction: { id: 'ix-stream' } },
            { event_type: 'step.delta', delta: { type: 'text', text: 'Part 1 ' } },
            { event_type: 'step.delta', delta: { type: 'text', text: 'Part 2' } },
            { event_type: 'interaction.completed', interaction: { id: 'ix-stream' } },
          ])
        ),
    });

    const gemEvents: ProviderStreamEvent[] = [];
    const gemRes = await gemini.streamChat(
      { modelId: 'gemini-4-hydrogen', message: 'Stream test', thinkingLevel: 'high' },
      (ev) => gemEvents.push(ev)
    );
    assert.equal(gemRes.text, 'Part 1 Part 2');
    assert.ok(gemEvents.some((e) => e.type === 'meta' && e.interactionId === 'ix-stream'));
    assert.equal(gemEvents.filter((e) => e.type === 'delta').length, 2);
    assert.ok(gemEvents.some((e) => e.type === 'done'));

    const encoder = new TextEncoder();
    const sseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"id":"cmpl-1","model":"gpt-compat","choices":[{"delta":{"content":"Hi "}}]}\n\n'
          )
        );
        controller.enqueue(
          encoder.encode(
            'data: {"id":"cmpl-1","model":"gpt-compat","choices":[{"delta":{"content":"there!"}}]}\n\n'
          )
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });

    const oai = new OpenAICompatibleProvider({
      getBaseUrl: () => 'https://api.example.com/v1',
      getApiKey: () => 'sk-test-stream-1234567890abcdef',
      getModelId: () => 'gpt-compat',
      fetchImpl: async () =>
        new Response(sseBody, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    });

    const oaiEvents: ProviderStreamEvent[] = [];
    const oaiRes = await oai.streamChat({ modelId: 'gpt-compat', message: 'Hello' }, (ev) =>
      oaiEvents.push(ev)
    );
    assert.equal(oaiRes.text, 'Hi there!');
    assert.equal(oaiRes.interactionId, 'cmpl-1');
    assert.equal(oaiEvents.filter((e) => e.type === 'delta').length, 2);
    assert.ok(oaiEvents.some((e) => e.type === 'done'));
  });

  // 8. Credential redaction
  await test('8. Credential redaction scrubs Gemini, OpenAI, Bearer, and header secrets', () => {
    const sample =
      'Failed: x-goog-api-key: AIzaSySecret12345678901234567890, Bearer eyJhbGciOi.fake.sig, sk-proj-9876543210abcdef, api_key="mysecretval"';
    const res = redactProviderSecrets(sample);
    assert.equal(res.redacted, true);
    assert.doesNotMatch(res.text, /AIzaSySecret/);
    assert.doesNotMatch(res.text, /eyJhbGciOi/);
    assert.doesNotMatch(res.text, /sk-proj-9876543210/);
    assert.doesNotMatch(res.text, /mysecretval/);
  });

  // 9. Health service honest status & caching
  await test('9. Health service never fakes healthy status, caches live probes, and reports failures', async () => {
    const health = new ProviderHealthService({ cacheTtlMs: 5_000 });

    const unconfigured = new OpenAICompatibleProvider({
      getBaseUrl: () => '',
      getApiKey: () => '',
      getModelId: () => '',
    });
    const rUnconf = await health.checkProvider(unconfigured, { live: true });
    assert.equal(rUnconf.status, 'unconfigured');
    assert.equal(rUnconf.liveChecked, false);

    let probeCount = 0;
    const configuredOai = new OpenAICompatibleProvider({
      getBaseUrl: () => 'https://api.example.com/v1',
      getApiKey: () => 'sk-test-health-1234567890abcdef',
      getModelId: () => 'test-model',
      fetchImpl: async () => {
        probeCount++;
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      },
    });

    const rNoLive = await health.checkProvider(configuredOai, { live: false });
    assert.equal(rNoLive.status, 'unknown');
    assert.equal(rNoLive.liveChecked, false);
    assert.equal(probeCount, 0);

    const rLive1 = await health.checkProvider(configuredOai, { live: true });
    assert.equal(rLive1.status, 'healthy');
    assert.equal(rLive1.liveChecked, true);
    assert.equal(probeCount, 1);

    // Second live check should hit cache
    const rLive2 = await health.checkProvider(configuredOai, { live: true });
    assert.equal(rLive2.status, 'healthy');
    assert.equal(probeCount, 1);

    // Force refresh sees failure honestly
    health.invalidate('openai-compatible');
    const failingOai = new OpenAICompatibleProvider({
      getBaseUrl: () => 'https://api.example.com/v1',
      getApiKey: () => 'sk-bad-key-1234567890abcdef',
      getModelId: () => 'test-model',
      fetchImpl: async () => new Response('401 unauthorized sk-bad-key-1234567890abcdef', { status: 401 }),
    });
    const rFail = await health.checkProvider(failingOai, { live: true, forceRefresh: true });
    assert.equal(rFail.status, 'error');
    assert.equal(rFail.errorCode, 'INVALID_KEY');
    assert.doesNotMatch(rFail.message, /sk-bad-key/);
  });

  // 10. Strict explicit-only dispatch (NO automatic routing)
  await test('10. Does NOT automatically reroute requests from an unconfigured provider to Gemini', async () => {
    let geminiCalled = false;
    const manager = new ProviderManager({ defaultProviderId: 'gemini' });
    manager.registerProvider(
      new GeminiProvider({
        getApiKey: () => 'AIzaFakeKey1234567890ABCDEFGHIJ',
        clientFactory: () =>
          makeFakeGeminiClient(() => {
            geminiCalled = true;
            return asyncEvents([]);
          }),
      })
    );
    manager.registerProvider(
      new OpenAICompatibleProvider({
        getBaseUrl: () => '',
        getApiKey: () => '',
        getModelId: () => 'custom-model',
      })
    );

    await assert.rejects(
      () =>
        manager.chat({
          providerId: 'openai-compatible',
          modelId: 'custom-model',
          message: 'Must not fall back automatically',
        }),
      (err: unknown) =>
        err instanceof ProviderError &&
        err.provider === 'openai-compatible' &&
        err.code === 'MISSING_KEY'
    );
    assert.equal(geminiCalled, false);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
