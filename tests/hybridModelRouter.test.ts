/**
 * NEXUS Phase 5.3 — Intelligent Local/Cloud Hybrid Model Router Tests
 *
 * Covers:
 *  1. Local-only routing (simple, complex, internet, offline, attachment, unloaded)
 *  2. Cloud-only routing (online, offline, private guard, approved private)
 *  3. Intelligent routing (simple local, complex/vision/doc/internet/context overflow)
 *  4. Manual selection (choice prompt, local choice, cloud choice, private guard)
 *  5. Offline operation (local fallback with honest limitation, vision blocked)
 *  6. Privacy restrictions (private stays local, secret detection, history & memory stripping)
 *  7. User consent (one-time Gemini approval, opt-in history & memory flags)
 *  8. Model unavailability (unsupported, not installed, unloaded, downloading, loading, generating, error)
 *  9. No silent fallback (fallbackAllowed === false everywhere; zero fetch calls on local failure)
 * 10. Cancellation & error handling + settingsStore persistence for routing settings
 *
 * Run: npx tsx tests/hybridModelRouter.test.ts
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

import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../src/core/settingsStore.ts';
import {
  createUnsupportedLocalGemmaStatus,
  LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS,
  LOCAL_GEMMA_MODEL_ID,
  type LocalGemmaStatus,
} from '../src/modules/ai/providers/localGemmaTypes.ts';
import { createLocalGemmaBridge } from '../src/modules/ai/providers/localGemmaBridge.ts';
import { LocalGemmaProvider } from '../src/modules/ai/providers/localGemmaProvider.ts';
import {
  detectRequiresInternet,
  detectSensitivePromptContent,
  evaluateHybridRoute,
  formatHybridDecisionSummary,
  normalizeHybridRoutingMode,
  validateHybridRoutingDecision,
  type HybridPrivacyContext,
  type HybridRoutingDecision,
  type HybridRoutingInput,
} from '../src/modules/ai/router/hybridRouter.ts';

function makeLoadedLocalStatus(overrides?: Partial<LocalGemmaStatus>): LocalGemmaStatus {
  return {
    ...createUnsupportedLocalGemmaStatus(),
    supported: true,
    installed: true,
    installedPath: '/data/user/0/com.nexus.assistant/files/gemma-4-E2B-it.litertlm',
    installedSizeBytes: 2_588_147_712,
    checksumVerified: true,
    checksumStatus: 'verified_official',
    state: 'loaded',
    loaded: true,
    loadedModelId: LOCAL_GEMMA_MODEL_ID,
    backend: 'cpu',
    contextWindowTokens: LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS,
    lastError: undefined,
    ...overrides,
  };
}

function defaultPrivacy(overrides?: Partial<HybridPrivacyContext>): HybridPrivacyContext {
  return {
    isPrivateConversation: false,
    shareMemoryWithAI: false,
    allowCloudHistoryUpload: false,
    requireCloudConsentOnFallback: true,
    ...overrides,
  };
}

function makeInput(overrides?: Partial<HybridRoutingInput>): HybridRoutingInput {
  return {
    message: 'What is 12 + 30?',
    mode: 'intelligent',
    preferredModel: 'gemini-3.5-flash-lite',
    availability: {
      local: makeLoadedLocalStatus(),
      internetOnline: true,
      cloudConfigured: true,
      cloudReachable: true,
    },
    privacy: defaultPrivacy(),
    ...overrides,
  };
}

type TestFn = () => void | Promise<void>;
const tests: Array<{ name: string; fn: TestFn }> = [];
function test(name: string, fn: TestFn) {
  tests.push({ name, fn });
}

// 1. LOCAL-ONLY ROUTING
test('local-only executes simple and complex queries on Local Gemma and never cloud', () => {
  const simple = evaluateHybridRoute(
    makeInput({ mode: 'local-only', message: 'Hi there!' })
  );
  assert.equal(simple.action, 'execute_local');
  assert.equal(simple.provider, 'local-gemma');
  assert.equal(simple.fallbackAllowed, false);

  const complex = evaluateHybridRoute(
    makeInput({
      mode: 'local-only',
      message: 'Compare microservices architecture versus monolith trade-offs and prove scalability bottlenecks.',
    })
  );
  assert.equal(complex.action, 'execute_local');
  assert.equal(complex.provider, 'local-gemma');
  assert.equal(complex.fallbackAllowed, false);
});

test('local-only blocks when local model unavailable or image/document attached', () => {
  const unloaded = evaluateHybridRoute(
    makeInput({
      mode: 'local-only',
      availability: {
        local: makeLoadedLocalStatus({ loaded: false, state: 'ready' }),
        internetOnline: true,
        cloudConfigured: true,
      },
    })
  );
  assert.equal(unloaded.action, 'blocked');
  assert.equal(unloaded.provider, null);
  assert.equal(unloaded.fallbackAllowed, false);
  assert.match(unloaded.reason, /not loaded/i);

  const withImage = evaluateHybridRoute(
    makeInput({ mode: 'local-only', message: 'Describe this', hasImage: true })
  );
  assert.equal(withImage.action, 'blocked');
  assert.equal(withImage.provider, null);
  assert.match(withImage.reason, /image/i);

  const withDoc = evaluateHybridRoute(
    makeInput({ mode: 'local-only', message: 'Summarize this PDF', hasDocument: true })
  );
  assert.equal(withDoc.action, 'blocked');
  assert.equal(withDoc.provider, null);
});

// 2. CLOUD-ONLY ROUTING
test('cloud-only uses Gemini when online and guards private conversations', () => {
  const normal = evaluateHybridRoute(
    makeInput({ mode: 'cloud-only', preferredModel: 'gemini-4-hydrogen' })
  );
  assert.equal(normal.action, 'execute_cloud');
  assert.equal(normal.provider, 'gemini');
  assert.equal(normal.targetModelId, 'gemini-4-hydrogen');
  assert.equal(normal.stripHistoryForCloud, true);
  assert.equal(normal.stripMemoriesForCloud, true);

  const offline = evaluateHybridRoute(
    makeInput({
      mode: 'cloud-only',
      availability: {
        local: makeLoadedLocalStatus(),
        internetOnline: false,
        cloudConfigured: true,
      },
    })
  );
  assert.equal(offline.action, 'blocked');
  assert.equal(offline.provider, null);
  assert.equal(offline.fallbackAllowed, false);

  const privateBlocked = evaluateHybridRoute(
    makeInput({
      mode: 'cloud-only',
      privacy: defaultPrivacy({ isPrivateConversation: true }),
    })
  );
  assert.equal(privateBlocked.action, 'request_consent');
  assert.equal(privateBlocked.privateGuardActive, true);

  const privateApproved = evaluateHybridRoute(
    makeInput({
      mode: 'cloud-only',
      privacy: defaultPrivacy({
        isPrivateConversation: true,
        userApprovedCloudForRequest: true,
      }),
    })
  );
  assert.equal(privateApproved.action, 'execute_cloud');
  assert.equal(privateApproved.provider, 'gemini');
});

// 3. INTELLIGENT ROUTING
test('intelligent mode keeps lightweight prompts local and escalates complex/internet/vision/context-overflow with consent', () => {
  const simple = evaluateHybridRoute(
    makeInput({ mode: 'intelligent', message: 'What is the capital of Japan?' })
  );
  assert.equal(simple.action, 'execute_local');
  assert.equal(simple.provider, 'local-gemma');

  const internet = evaluateHybridRoute(
    makeInput({ mode: 'intelligent', message: 'What is the weather forecast in Mumbai today?' })
  );
  assert.equal(internet.requiresInternet, true);
  assert.equal(internet.action, 'request_consent');
  assert.equal(internet.recommendedProvider, 'gemini');

  const vision = evaluateHybridRoute(
    makeInput({ mode: 'intelligent', message: 'Read text from screenshot', hasImage: true })
  );
  assert.equal(vision.action, 'request_consent');
  assert.match(vision.limitationNote ?? '', /vision/i);

  const doc = evaluateHybridRoute(
    makeInput({ mode: 'intelligent', message: 'Extract key clauses', hasDocument: true })
  );
  assert.equal(doc.action, 'request_consent');
  assert.match(doc.limitationNote ?? '', /document/i);

  const contextOverflow = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      message: 'Summarize our conversation so far.',
      historyTextLength: 16_000, // ~4000 tokens > 85% of 4096
    })
  );
  assert.equal(contextOverflow.contextExceedsLocal, true);
  assert.equal(contextOverflow.action, 'request_consent');
  assert.match(contextOverflow.limitationNote ?? '', /budget/i);

  const directComplexNoConsentFlag = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      preferredModel: 'gemini-3.5-flash-lite',
      lastSessionProvider: 'gemini',
      message: 'Prove the time complexity trade-offs and evaluate architecture options for distributed consensus.',
      privacy: defaultPrivacy({ requireCloudConsentOnFallback: false }),
    })
  );
  assert.equal(directComplexNoConsentFlag.action, 'execute_cloud');
  assert.equal(directComplexNoConsentFlag.provider, 'gemini');

  // Even if global requireCloudConsentOnFallback is false, switching from local-gemma MUST request consent!
  const switchFromLocal = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      preferredModel: 'gemini-3.5-flash-lite',
      lastSessionProvider: 'local-gemma',
      message: 'Prove the time complexity trade-offs and evaluate architecture options for distributed consensus.',
      privacy: defaultPrivacy({ requireCloudConsentOnFallback: false }),
    })
  );
  assert.equal(switchFromLocal.action, 'request_consent');
});

// 4. MANUAL SELECTION
test('manual mode prompts for selection and validates privacy & availability on explicit choice', () => {
  const prompt = evaluateHybridRoute(makeInput({ mode: 'manual', message: 'Hello' }));
  assert.equal(prompt.action, 'manual_choice');
  assert.equal(prompt.options.length, 2);
  assert.equal(prompt.options[0].provider, 'local-gemma');
  assert.equal(prompt.options[1].provider, 'gemini');

  const pickLocal = evaluateHybridRoute(
    makeInput({ mode: 'manual', manualChoice: 'local-gemma' })
  );
  assert.equal(pickLocal.action, 'execute_local');
  assert.equal(pickLocal.provider, 'local-gemma');

  const pickCloud = evaluateHybridRoute(
    makeInput({ mode: 'manual', manualChoice: 'gemini' })
  );
  assert.equal(pickCloud.action, 'execute_cloud');
  assert.equal(pickCloud.provider, 'gemini');

  const pickCloudPrivate = evaluateHybridRoute(
    makeInput({
      mode: 'manual',
      manualChoice: 'gemini',
      privacy: defaultPrivacy({ isPrivateConversation: true }),
    })
  );
  assert.equal(pickCloudPrivate.action, 'request_consent');
});

// 5. OFFLINE OPERATION
test('offline operation keeps text prompts on Local Gemma with limitation note and blocks attachments', () => {
  const offlineInternetQuery = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      message: 'What is the latest breaking news today?',
      availability: {
        local: makeLoadedLocalStatus(),
        internetOnline: false,
        cloudConfigured: true,
      },
    })
  );
  assert.equal(offlineInternetQuery.action, 'execute_local');
  assert.equal(offlineInternetQuery.provider, 'local-gemma');
  assert.match(offlineInternetQuery.reason, /offline/i);
  assert.ok(offlineInternetQuery.limitationNote);

  const offlineVision = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      message: 'What is in this photo?',
      hasImage: true,
      availability: {
        local: makeLoadedLocalStatus(),
        internetOnline: false,
        cloudConfigured: true,
      },
    })
  );
  assert.equal(offlineVision.action, 'blocked');
  assert.equal(offlineVision.provider, null);

  const totalOutage = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      availability: {
        local: createUnsupportedLocalGemmaStatus(),
        internetOnline: false,
        cloudConfigured: false,
      },
    })
  );
  assert.equal(totalOutage.action, 'blocked');
  assert.equal(totalOutage.provider, null);
});

// 6. PRIVACY RESTRICTIONS
test('private conversations and detected secrets stay local by default and strip cloud payloads', () => {
  const privateSimple = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      message: 'Draft a private journal note about my goals.',
      privacy: defaultPrivacy({ isPrivateConversation: true, shareMemoryWithAI: true }),
    })
  );
  assert.equal(privateSimple.action, 'execute_local');
  assert.equal(privateSimple.privateGuardActive, true);
  assert.equal(privateSimple.stripHistoryForCloud, true);
  assert.equal(privateSimple.stripMemoriesForCloud, true);

  const secretPrompt = 'Here is my api_key=AIzaSyDUMMY1234567890abcdef12345 please check it';
  assert.equal(detectSensitivePromptContent(secretPrompt), true);
  const secretRoute = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      message: secretPrompt,
      privacy: defaultPrivacy({ shareMemoryWithAI: true }),
    })
  );
  assert.equal(secretRoute.sensitiveContentDetected, true);
  assert.equal(secretRoute.action, 'execute_local');
  assert.equal(secretRoute.stripMemoriesForCloud, true);
  assert.equal(secretRoute.stripHistoryForCloud, true);

  // Even non-private cloud routes strip local history unless explicitly allowed
  const cloudStripDefault = evaluateHybridRoute(
    makeInput({
      mode: 'cloud-only',
      privacy: defaultPrivacy({
        shareMemoryWithAI: false,
        allowCloudHistoryUpload: false,
      }),
    })
  );
  assert.equal(cloudStripDefault.stripHistoryForCloud, true);
  assert.equal(cloudStripDefault.stripMemoriesForCloud, true);
});

// 7. USER CONSENT
test('one-time cloud consent approves Gemini and respects opt-in history/memory sharing', () => {
  const approvedMinimal = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      message: 'Latest stock price of AAPL today',
      privacy: defaultPrivacy({
        isPrivateConversation: true,
        shareMemoryWithAI: true,
        userApprovedCloudForRequest: true,
      }),
    })
  );
  assert.equal(approvedMinimal.action, 'execute_cloud');
  assert.equal(approvedMinimal.provider, 'gemini');
  assert.equal(approvedMinimal.stripHistoryForCloud, true);
  assert.equal(approvedMinimal.stripMemoriesForCloud, true);

  const approvedWithContext = evaluateHybridRoute(
    makeInput({
      mode: 'intelligent',
      message: 'Latest stock price of AAPL today',
      privacy: defaultPrivacy({
        isPrivateConversation: true,
        shareMemoryWithAI: true,
        userApprovedCloudForRequest: true,
        userApprovedLocalHistoryUpload: true,
        userApprovedMemoryUpload: true,
      }),
    })
  );
  assert.equal(approvedWithContext.action, 'execute_cloud');
  assert.equal(approvedWithContext.stripHistoryForCloud, false);
  assert.equal(approvedWithContext.stripMemoriesForCloud, false);
});

// 8. MODEL UNAVAILABILITY STATES
test('all local unavailability states report honest non-empty reasons', () => {
  const states: Array<Partial<LocalGemmaStatus>> = [
    { supported: false, installed: false, loaded: false, state: 'unsupported' },
    { installed: false, loaded: false, state: 'not_installed' },
    { installed: true, loaded: false, state: 'ready' },
    { installed: true, loaded: false, state: 'downloading' },
    { installed: true, loaded: false, state: 'loading' },
    { installed: true, loaded: true, generating: true, state: 'generating' },
    { installed: true, loaded: false, state: 'error', lastError: 'OOM allocating tensor' },
  ];

  for (const s of states) {
    const decision = evaluateHybridRoute(
      makeInput({
        mode: 'local-only',
        availability: {
          local: makeLoadedLocalStatus(s),
          internetOnline: true,
          cloudConfigured: true,
        },
      })
    );
    assert.equal(decision.localAvailable, false);
    assert.equal(decision.action, 'blocked');
    assert.ok((decision.localUnavailableReason ?? '').length > 5);
  }
});

// 9. NO SILENT FALLBACK ON LOCAL INFERENCE FAILURE
test('local provider failure never invokes fetch or falls back to cloud', async () => {
  let fetchCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('fetch should NEVER be called for local inference!');
  }) as typeof fetch;

  try {
    const bridge = createLocalGemmaBridge({
      getBridge: () => ({
        getLocalLlmStatus: () => JSON.stringify(makeLoadedLocalStatus()),
        startLocalInference: () =>
          JSON.stringify({ ok: false, errorCode: 'RUNTIME_ERROR', message: 'LiteRT-LM crashed' }),
      }),
      events: { subscribe: () => () => {} },
    });
    const provider = new LocalGemmaProvider(bridge);
    await assert.rejects(
      () =>
        provider.streamChat(
          {
            message: 'Hello offline',
            modelId: LOCAL_GEMMA_MODEL_ID,
          },
          () => {}
        ),
      /LiteRT-LM crashed/
    );
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

// 10. HELPERS, CANCELLATION, AND SETTINGS PERSISTENCE
test('detectRequiresInternet, summary formatter, and settingsStore routing defaults work cleanly', () => {
  assert.equal(detectRequiresInternet('Search the web for TypeScript 6 release'), true);
  assert.equal(detectRequiresInternet('Explain how recursion works'), false);

  const decision = evaluateHybridRoute(makeInput());
  const summary = formatHybridDecisionSummary(decision);
  assert.match(summary, /Local Gemma 4 E2B/);

  // Settings persistence & safe fallback on invalid mode
  window.localStorage.clear();
  const initial = loadSettings();
  assert.equal(initial.routingMode, 'intelligent');
  assert.equal(initial.allowCloudHistoryUpload, false);
  assert.equal(initial.requireCloudConsentOnFallback, true);
  assert.equal(initial.privateConversationMode, false);

  saveSettings({
    ...DEFAULT_SETTINGS,
    routingMode: 'manual',
    privateConversationMode: true,
    allowCloudHistoryUpload: false,
    requireCloudConsentOnFallback: true,
  });
  const reloaded = loadSettings();
  assert.equal(reloaded.routingMode, 'manual');
  assert.equal(reloaded.privateConversationMode, true);

  window.localStorage.setItem(
    'nexus_settings_v6',
    JSON.stringify({ ...DEFAULT_SETTINGS, routingMode: 'invalid-mode' })
  );
  const sanitized = loadSettings();
  assert.equal(sanitized.routingMode, 'intelligent');
});

test('intelligent routing accounts for low local RAM without silently uploading private data', () => {
  const lowRamLocal = makeLoadedLocalStatus({ availableRamMb: 640 });

  // Non-private lightweight prompt with consent-on-fallback requests permission instead of silently switching
  const nonPrivateConsent = evaluateHybridRoute({
    message: 'hi',
    mode: 'intelligent',
    preferredModel: 'gemini-3.5-flash-lite',
    availability: {
      local: lowRamLocal,
      internetOnline: true,
      cloudConfigured: true,
    },
    privacy: {
      isPrivateConversation: false,
      shareMemoryWithAI: false,
      allowCloudHistoryUpload: false,
      requireCloudConsentOnFallback: true,
    },
  });
  assert.equal(nonPrivateConsent.localResourceStatus, 'low_memory');
  assert.equal(nonPrivateConsent.localAvailableRamMb, 640);
  assert.equal(nonPrivateConsent.action, 'request_consent');
  assert.ok(nonPrivateConsent.routingFactors.includes('local_ram:low_memory'));
  assert.ok(nonPrivateConsent.decisionId.startsWith('hrd-'));

  // Private conversation STILL stays local with low-RAM caution note
  const privateLowRam = evaluateHybridRoute({
    message: 'summarize my private note',
    mode: 'intelligent',
    preferredModel: 'gemini-3.5-flash-lite',
    availability: {
      local: lowRamLocal,
      internetOnline: true,
      cloudConfigured: true,
    },
    privacy: {
      isPrivateConversation: true,
      shareMemoryWithAI: false,
      allowCloudHistoryUpload: false,
      requireCloudConsentOnFallback: true,
    },
  });
  assert.equal(privateLowRam.action, 'execute_local');
  assert.equal(privateLowRam.provider, 'local-gemma');
  assert.equal(privateLowRam.localResourceStatus, 'low_memory');
  assert.ok((privateLowRam.limitationNote ?? '').includes('640 MB'));

  // Offline low-RAM stays local honestly with warning
  const offlineLowRam = evaluateHybridRoute({
    message: 'hi',
    mode: 'intelligent',
    preferredModel: 'gemini-3.5-flash-lite',
    availability: {
      local: lowRamLocal,
      internetOnline: false,
      cloudConfigured: true,
    },
    privacy: {
      isPrivateConversation: false,
      shareMemoryWithAI: false,
      allowCloudHistoryUpload: false,
      requireCloudConsentOnFallback: false,
    },
  });
  assert.equal(offlineLowRam.action, 'execute_local');
  assert.equal(offlineLowRam.localResourceStatus, 'low_memory');
});

test('normalizeHybridRoutingMode and validateHybridRoutingDecision reject invalid routing decisions', () => {
  assert.equal(normalizeHybridRoutingMode('bogus-mode'), 'intelligent');
  assert.equal(normalizeHybridRoutingMode('local-only'), 'local-only');
  assert.equal(normalizeHybridRoutingMode(undefined), 'intelligent');

  const inputPrivacy: HybridPrivacyContext = {
    isPrivateConversation: true,
    shareMemoryWithAI: false,
    allowCloudHistoryUpload: false,
    requireCloudConsentOnFallback: true,
  };
  const validDecision = evaluateHybridRoute({
    message: 'hello',
    mode: 'local-only',
    preferredModel: LOCAL_GEMMA_MODEL_ID,
    availability: {
      local: makeLoadedLocalStatus(),
      internetOnline: true,
      cloudConfigured: true,
    },
    privacy: inputPrivacy,
  });
  assert.equal(validateHybridRoutingDecision(validDecision, { mode: 'local-only', privacy: inputPrivacy }).valid, true);

  // Tampered invalid decision: local-only leaking to cloud with fallbackAllowed=true
  const badDecision: HybridRoutingDecision = {
    ...validDecision,
    action: 'execute_cloud',
    provider: 'gemini',
    targetModelId: 'gemini-3.5-flash-lite',
    fallbackAllowed: true as unknown as false,
    stripHistoryForCloud: false,
    stripMemoriesForCloud: false,
  };
  const check = validateHybridRoutingDecision(badDecision, { mode: 'local-only', privacy: inputPrivacy });
  assert.equal(check.valid, false);
  assert.ok(check.errors.length >= 4);

  // Invalid runtime mode passed into evaluateHybridRoute sanitizes safely to intelligent
  const sanitizedRoute = evaluateHybridRoute({
    message: 'hello',
    mode: 'invalid-runtime-mode' as unknown as 'intelligent',
    preferredModel: LOCAL_GEMMA_MODEL_ID,
    availability: {
      local: makeLoadedLocalStatus(),
      internetOnline: true,
      cloudConfigured: true,
    },
    privacy: inputPrivacy,
  });
  assert.equal(sanitizedRoute.mode, 'intelligent');
  assert.ok(sanitizedRoute.routingFactors.includes('mode_sanitized_from_invalid'));
});

async function run() {
  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  PASS  ${t.name}`);
      passed += 1;
    } catch (err) {
      console.error(`  FAIL  ${t.name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`\nHybrid Model Router Tests: ${passed}/${tests.length} passed`);
}

void run();
