/**
 * NEXUS Phase 4.4 — Automatic Intelligent Model Router Tests
 *
 * Covers every required scenario:
 *   1. All 9 routing categories
 *   2. Model capability matching strictly from ModelRegistry
 *   3. Provider unavailable & automatic fallback success
 *   4. Fallback failure (bounded attempts, zero infinite loops)
 *   5. Timeout handling & bounded transient retry
 *   6. Rate limiting (429 short cooldown + immediate fallback)
 *   7. Circuit breaker lifecycle (closed -> open -> half-open -> closed)
 *   8. Manual override (strict vs fallback enabled)
 *   9. SSE streaming compatibility + pre-delta fallback vs mid-stream error
 *  10. Conversation continuity (history + interactionId preserved)
 *  11. Secret redaction including standalone gsk_... & privacy-safe telemetry
 *  12. Duplicate-request protection
 *  13. Default hosted backend server URL check
 *
 * Run: npx tsx tests/modelRouter.test.ts
 */

import assert from 'node:assert/strict';
import { DEFAULT_HOSTED_SERVER_URL } from '../src/core/nativeBridge';
import { DEFAULT_GEMINI_MODELS } from '../src/modules/ai/providers/modelRegistry';
import { ProviderManager } from '../src/modules/ai/providers/providerManager';
import {
  ProviderError,
  redactProviderSecrets,
  type AiProviderAdapter,
  type ModelMetadata,
  type ProviderCapability,
  type ProviderChatRequest,
  type ProviderChatResult,
  type ProviderErrorCode,
  type ProviderHealthReport,
  type ProviderId,
  type ProviderStreamEvent,
} from '../src/modules/ai/providers/providerTypes';
import { CircuitBreakerRegistry } from '../src/modules/ai/router/circuitBreaker';
import { ModelRouter } from '../src/modules/ai/router/modelRouter';
import { classifyRoutingRequest } from '../src/modules/ai/router/requestClassifier';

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

function makeGroqModel(modelId = 'openai/gpt-oss-120b'): ModelMetadata {
  return {
    id: `openai-compatible:${modelId}`,
    provider: 'openai-compatible',
    modelId,
    displayName: modelId,
    description: 'Mock Groq model with verified chat/streaming only.',
    capabilities: ['chat', 'streaming'],
    contextWindowTokens: null,
    specsVerified: false,
    supportsStreaming: true,
    supportsVision: false,
    supportsJson: false,
    available: true,
    configRequirements: [],
  };
}

function makeFakeAdapter(params: {
  id: ProviderId;
  displayName: string;
  configured?: boolean;
  models: ModelMetadata[];
  capabilities: ProviderCapability[];
  onChat?: (req: ProviderChatRequest) => Promise<ProviderChatResult>;
  onStream?: (req: ProviderChatRequest, onEvent: (ev: ProviderStreamEvent) => void) => Promise<ProviderChatResult>;
}): AiProviderAdapter {
  const configured = params.configured !== false;
  return {
    id: params.id,
    displayName: params.displayName,
    supportedCapabilities: params.capabilities,
    validateConfig: () => ({
      valid: configured,
      configured,
      missingEnvVars: configured ? [] : ['MOCK_KEY'],
      errors: configured ? [] : ['Unconfigured mock provider'],
    }),
    isConfigured: () => configured,
    listModels: () => params.models.map((m) => ({ ...m, available: configured })),
    checkHealth: async (): Promise<ProviderHealthReport> => ({
      provider: params.id,
      displayName: params.displayName,
      status: configured ? 'healthy' : 'unconfigured',
      configured,
      liveChecked: true,
      latencyMs: 5,
      checkedAt: new Date().toISOString(),
      message: configured ? 'Mock healthy' : 'Unconfigured',
    }),
    chat: async (req) => {
      if (params.onChat) return params.onChat(req);
      return {
        text: `reply from ${params.id}:${req.modelId}`,
        interactionId: `ix-${params.id}`,
        modelId: req.modelId,
        provider: params.id,
        latencyMs: 12,
      };
    },
    streamChat: async (req, onEvent) => {
      if (params.onStream) return params.onStream(req, onEvent);
      onEvent({ type: 'meta', interactionId: `ix-${params.id}`, modelId: req.modelId, provider: params.id });
      onEvent({ type: 'delta', text: 'stream-', modelId: req.modelId, provider: params.id });
      onEvent({ type: 'delta', text: params.id, modelId: req.modelId, provider: params.id });
      onEvent({ type: 'done', interactionId: `ix-${params.id}`, modelId: req.modelId, provider: params.id });
      return {
        text: `stream-${params.id}`,
        interactionId: `ix-${params.id}`,
        modelId: req.modelId,
        provider: params.id,
        latencyMs: 15,
      };
    },
    normalizeError: (err) => {
      if (err instanceof ProviderError) return err.toJSON();
      return {
        code: 'UPSTREAM_ERROR',
        status: 502,
        message: err instanceof Error ? err.message : String(err),
        provider: params.id,
        retryable: false,
        redacted: false,
      };
    },
  };
}

function makeDualRouter(overrides?: {
  geminiConfigured?: boolean;
  groqConfigured?: boolean;
  onGeminiChat?: (req: ProviderChatRequest) => Promise<ProviderChatResult>;
  onGroqChat?: (req: ProviderChatRequest) => Promise<ProviderChatResult>;
  onGeminiStream?: (req: ProviderChatRequest, onEvent: (ev: ProviderStreamEvent) => void) => Promise<ProviderChatResult>;
  onGroqStream?: (req: ProviderChatRequest, onEvent: (ev: ProviderStreamEvent) => void) => Promise<ProviderChatResult>;
  breakerNow?: () => number;
  failureThreshold?: number;
  maxTransientRetriesPerProvider?: number;
}) {
  const manager = new ProviderManager({ defaultProviderId: 'gemini' });
  manager.registerProvider(
    makeFakeAdapter({
      id: 'gemini',
      displayName: 'Google Gemini',
      configured: overrides?.geminiConfigured ?? true,
      models: DEFAULT_GEMINI_MODELS,
      capabilities: ['chat', 'streaming', 'vision', 'json', 'reasoning', 'audio-tts', 'tool-planning'],
      onChat: overrides?.onGeminiChat,
      onStream: overrides?.onGeminiStream,
    })
  );
  manager.registerProvider(
    makeFakeAdapter({
      id: 'openai-compatible',
      displayName: 'OpenAI-Compatible Provider',
      configured: overrides?.groqConfigured ?? true,
      models: [makeGroqModel()],
      capabilities: ['chat', 'streaming'],
      onChat: overrides?.onGroqChat,
      onStream: overrides?.onGroqStream,
    })
  );

  const router = new ModelRouter(manager, {
    breaker: {
      failureThreshold: overrides?.failureThreshold ?? 3,
      cooldownMs: 30_000,
      rateLimitCooldownMs: 15_000,
      now: overrides?.breakerNow,
    },
    maxTransientRetriesPerProvider: overrides?.maxTransientRetriesPerProvider ?? 1,
  });

  return { manager, router };
}

function providerErr(provider: ProviderId, code: ProviderErrorCode, status: number, retryable: boolean): ProviderError {
  return new ProviderError({ code, status, message: `${provider} ${code}`, provider, retryable, redacted: false });
}

async function run() {
  // 1. All 9 routing categories
  await test('1. Deterministic classifier handles all 9 required routing categories', () => {
    assert.equal(classifyRoutingRequest({ message: 'Hey how are you today?' }).category, 'general-conversation');
    assert.equal(
      classifyRoutingRequest({ message: 'Evaluate the architectural trade-offs and prove why approach A scales better.' }).category,
      'complex-reasoning'
    );
    assert.equal(
      classifyRoutingRequest({ message: 'Fix this TypeScript bug in my API route function.' }).category,
      'coding-debugging'
    );
    assert.equal(
      classifyRoutingRequest({ message: 'Research the latest benchmark options for mobile edge inference.' }).category,
      'research'
    );
    assert.equal(
      classifyRoutingRequest({ message: 'Describe what is in this screenshot photo.' }).category,
      'image-understanding'
    );
    assert.equal(
      classifyRoutingRequest({ message: 'Summarize this PDF report document for me.' }).category,
      'document-analysis'
    );
    assert.equal(
      classifyRoutingRequest({ message: 'Transcribe this voice memo audio clip.' }).category,
      'voice-transcription'
    );
    assert.equal(
      classifyRoutingRequest({ message: 'Create an action plan and multi-step workflow for my morning routine.' }).category,
      'planning-agent'
    );
    assert.equal(
      classifyRoutingRequest({ message: 'What is the capital of Japan?' }).category,
      'simple-factual'
    );
  });

  // 2. Model capability matching
  await test('2. Capability matching strictly uses ModelRegistry (never assumes Groq supports vision/tools/reasoning)', () => {
    const { router } = makeDualRouter();

    const visionDecision = router.decide({ message: 'Read this screenshot OCR please.' });
    assert.equal(visionDecision.selected.provider, 'gemini');
    assert.ok(visionDecision.skipped.some((s) => s.provider === 'openai-compatible' && /vision/.test(s.reason)));

    const planningDecision = router.decide({ message: 'Create an action plan for my study schedule.' });
    assert.equal(planningDecision.selected.provider, 'gemini');
    assert.ok(planningDecision.skipped.some((s) => s.provider === 'openai-compatible' && /tool-planning/.test(s.reason)));

    const reasoningDecision = router.decide({ message: 'Compare trade-offs and evaluate both architectures carefully.' });
    assert.equal(reasoningDecision.selected.provider, 'gemini');
    assert.equal(reasoningDecision.selected.modelId, 'gemini-4-hydrogen');

    const factualDecision = router.decide({ message: 'What is 12 * 14?' });
    assert.equal(factualDecision.selected.provider, 'openai-compatible');
    assert.ok(factualDecision.fallbackChain.some((f) => f.provider === 'gemini'));
  });

  // 3. Provider unavailable -> fallback success
  await test('3. Automatically routes to healthy provider when one is unconfigured or fails', async () => {
    const { router: noGroq } = makeDualRouter({ groqConfigured: false });
    const d1 = noGroq.decide({ message: 'What is the capital of France?' });
    assert.equal(d1.selected.provider, 'gemini');

    let groqCalls = 0;
    const { router: groqDown } = makeDualRouter({
      onGroqChat: async () => {
        groqCalls++;
        throw providerErr('openai-compatible', 'NETWORK_ERROR', 503, true);
      },
    });
    const res = await groqDown.executeChat({
      message: 'What is the capital of Spain?',
      allowDuplicate: true,
    });
    assert.equal(groqCalls, 2, '1 initial attempt + 1 bounded retry');
    assert.equal(res.provider, 'gemini');
    assert.equal(res.routing.fallbackUsed, true);
    assert.equal(res.routing.fallbackFrom, 'openai-compatible');
  });

  // 4. Fallback failure (bounded, zero infinite loops)
  await test('4. Stops cleanly after bounded candidates when all providers fail', async () => {
    let attempts = 0;
    const { router } = makeDualRouter({
      maxTransientRetriesPerProvider: 0,
      onGroqChat: async () => {
        attempts++;
        throw providerErr('openai-compatible', 'UPSTREAM_ERROR', 502, false);
      },
      onGeminiChat: async () => {
        attempts++;
        throw providerErr('gemini', 'UPSTREAM_ERROR', 502, false);
      },
    });

    await assert.rejects(
      () => router.executeChat({ message: 'Hi there', allowDuplicate: true }),
      (err: unknown) => err instanceof ProviderError && err.code === 'UPSTREAM_ERROR'
    );
    // Max candidates = 3 (groq + flash-lite + hydrogen), no infinite loops
    assert.ok(attempts >= 2 && attempts <= 3);
  });

  // 5. Timeout handling & retry limit
  await test('5. Handles timeout with bounded retry then falls back to next provider', async () => {
    let groqTries = 0;
    const { router } = makeDualRouter({
      maxTransientRetriesPerProvider: 1,
      onGroqChat: async () => {
        groqTries++;
        throw providerErr('openai-compatible', 'TIMEOUT', 504, true);
      },
    });

    const res = await router.executeChat({ message: 'What is 5 + 5?', allowDuplicate: true });
    assert.equal(groqTries, 2);
    assert.equal(res.provider, 'gemini');
    assert.equal(res.routing.fallbackUsed, true);
    const stats = router.getTelemetrySnapshot().providers.find((p) => p.provider === 'openai-compatible');
    assert.equal(stats?.timeouts, 2);
    assert.equal(stats?.retries, 1);
  });

  // 6. Rate limiting (429 triggers immediate fallback & short cooldown)
  await test('6. Rate limit (429) skips same-provider retry, opens cooldown, and falls back immediately', async () => {
    let groqTries = 0;
    const { router } = makeDualRouter({
      maxTransientRetriesPerProvider: 2,
      onGroqChat: async () => {
        groqTries++;
        throw providerErr('openai-compatible', 'QUOTA_EXCEEDED', 429, true);
      },
    });

    const res = await router.executeChat({ message: 'Define entropy.', allowDuplicate: true });
    assert.equal(groqTries, 1, '429 must not retry same provider immediately');
    assert.equal(res.provider, 'gemini');
    const breaker = router.breakers.snapshot('openai-compatible');
    assert.equal(breaker.state, 'open');
    assert.equal(breaker.lastErrorCode, 'QUOTA_EXCEEDED');
  });

  // 7. Circuit breaker lifecycle
  await test('7. Circuit breaker transitions closed -> open -> half-open -> closed after cooldown', () => {
    let clock = 1_000_000;
    const breakers = new CircuitBreakerRegistry({
      failureThreshold: 2,
      cooldownMs: 10_000,
      now: () => clock,
    });

    assert.equal(breakers.canAttempt('openai-compatible').allowed, true);
    breakers.recordFailure('openai-compatible', 'UPSTREAM_ERROR');
    assert.equal(breakers.snapshot('openai-compatible').state, 'closed');
    const trip = breakers.recordFailure('openai-compatible', 'UPSTREAM_ERROR');
    assert.equal(trip.tripped, true);
    assert.equal(breakers.snapshot('openai-compatible').state, 'open');
    assert.equal(breakers.canAttempt('openai-compatible').allowed, false);

    clock += 10_001;
    const probe = breakers.canAttempt('openai-compatible');
    assert.equal(probe.allowed, true);
    assert.equal(probe.state, 'half-open');

    breakers.recordSuccess('openai-compatible');
    assert.equal(breakers.snapshot('openai-compatible').state, 'closed');
    assert.equal(breakers.snapshot('openai-compatible').consecutiveFailures, 0);
  });

  // 8. Manual override
  await test('8. Manual override honors forced provider strictly when fallbackEnabled=false and falls back when true', async () => {
    const { router } = makeDualRouter({
      onGeminiChat: async () => {
        throw providerErr('gemini', 'UPSTREAM_ERROR', 502, false);
      },
    });

    await assert.rejects(
      () =>
        router.executeChat({
          message: 'Hello',
          allowDuplicate: true,
          preferences: {
            autoRoutingEnabled: false,
            manualProviderOverride: 'gemini',
            fallbackEnabled: false,
          },
        }),
      (err: unknown) => err instanceof ProviderError && err.provider === 'gemini'
    );

    const recovered = await router.executeChat({
      message: 'Hello',
      allowDuplicate: true,
      preferences: {
        autoRoutingEnabled: false,
        manualProviderOverride: 'gemini',
        fallbackEnabled: true,
      },
    });
    assert.equal(recovered.provider, 'openai-compatible');
    assert.equal(recovered.routing.fallbackUsed, true);
  });

  // 9. SSE streaming compatibility & pre-delta fallback vs mid-stream error
  await test('9. Streaming falls back pre-delta safely and refuses to duplicate text mid-stream', async () => {
    const { router: preDeltaRouter } = makeDualRouter({
      onGroqStream: async () => {
        throw providerErr('openai-compatible', 'NETWORK_ERROR', 503, false);
      },
    });
    const events1: ProviderStreamEvent[] = [];
    const okRes = await preDeltaRouter.executeStreamChat(
      { message: 'What is water?', allowDuplicate: true },
      (ev) => events1.push(ev)
    );
    assert.equal(okRes.provider, 'gemini');
    assert.equal(okRes.routing.fallbackUsed, true);
    assert.ok(events1.some((e) => e.type === 'delta'));

    let geminiStreamCalls = 0;
    const { router: midStreamRouter } = makeDualRouter({
      onGroqStream: async (_req, onEvent) => {
        onEvent({ type: 'delta', text: 'partial ', provider: 'openai-compatible', modelId: 'openai/gpt-oss-120b' });
        throw providerErr('openai-compatible', 'NETWORK_ERROR', 503, true);
      },
      onGeminiStream: async () => {
        geminiStreamCalls++;
        throw new Error('Should not run after partial delta');
      },
    });
    await assert.rejects(
      () => midStreamRouter.executeStreamChat({ message: 'Tell me more', allowDuplicate: true }, () => {}),
      (err: unknown) => err instanceof ProviderError && err.provider === 'openai-compatible'
    );
    assert.equal(geminiStreamCalls, 0, 'Must never fallback mid-stream after emitting partial text');
  });

  // 10. Conversation continuity preserved
  await test('10. Preserves conversation history and interactionId across routed calls', async () => {
    let sawHistoryCount = 0;
    const { router } = makeDualRouter({
      onGroqChat: async (req) => {
        sawHistoryCount = req.history?.length ?? 0;
        return {
          text: 'Continuing our plan.',
          interactionId: 'chatcmpl-cont-1',
          modelId: req.modelId,
          provider: 'openai-compatible',
          latencyMs: 25,
        };
      },
    });

    const res = await router.executeChat({
      message: 'yes',
      history: [
        { role: 'user', text: 'Set up study notes.' },
        { role: 'assistant', text: 'Should I proceed?' },
      ],
      allowDuplicate: true,
    });
    assert.equal(sawHistoryCount, 2);
    assert.equal(res.interactionId, 'chatcmpl-cont-1');
    assert.equal(res.text, 'Continuing our plan.');
  });

  // 11. Secret redaction (including standalone gsk_...) & privacy-safe telemetry
  await test('11. Redacts standalone gsk_... keys and stores zero private prompts in telemetry', async () => {
    const sample = 'Upstream error with gsk_ABC1234567890XYZ987654321 and AIzaSyFAKE123456789012345';
    const scrubbed = redactProviderSecrets(sample);
    assert.equal(scrubbed.redacted, true);
    assert.doesNotMatch(scrubbed.text, /gsk_ABC/);
    assert.doesNotMatch(scrubbed.text, /AIzaSyFAKE/);

    const { router } = makeDualRouter();
    await router.executeChat({
      message: 'My private journal sentence 998877',
      allowDuplicate: true,
    });
    const serialized = JSON.stringify(router.getTelemetrySnapshot());
    assert.doesNotMatch(serialized, /private journal sentence 998877/);
  });

  // 12. Duplicate-request protection
  await test('12. Blocks duplicate concurrent/identical clientRequestId submissions', async () => {
    let release!: () => void;
    const { router } = makeDualRouter({
      onGroqChat: () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              text: 'ok',
              interactionId: 'ix-dedup',
              modelId: 'openai/gpt-oss-120b',
              provider: 'openai-compatible',
              latencyMs: 5,
            });
        }),
    });

    const p1 = router.executeChat({ message: 'Ping', clientRequestId: 'dup-id-1' });
    await assert.rejects(
      () => router.executeChat({ message: 'Ping', clientRequestId: 'dup-id-1' }),
      (err: unknown) => err instanceof ProviderError && err.status === 429
    );
    release();
    await p1;
    assert.equal(router.getTelemetrySnapshot().totalDuplicatesBlocked, 1);
  });

  // 13. Default backend server URL check
  await test('13. Default hosted backend server URL is set to https://nexus-personal-assistant.ai.studio', () => {
    assert.equal(DEFAULT_HOSTED_SERVER_URL, 'https://nexus-personal-assistant.ai.studio');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
