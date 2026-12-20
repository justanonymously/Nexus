/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 3 Tests
 *
 * Covers all 17 required verification areas deterministically using mock fixtures
 * (zero fabricated Android execution claims):
 *   1. Registry uniqueness
 *   2. Action lookup (canonical & category)
 *   3. Argument validation (required, types, ranges, enums, safe URI schemes)
 *   4. Legacy command compatibility (all 40 NativeCommandName entries + camera.flash alias)
 *   5. Error classification (all 20 canonical error codes + legacy NativeErrorCode mapping)
 *   6. Permission-denied recovery (zero auto-retries, user-action guidance)
 *   7. Missing capability recovery (zero auto-retries, explains limitation)
 *   8. Timeout handling (bounded retry when safe & transient)
 *   9. Cancellation handling (pre-aborted & mid-backoff, zero retries)
 *  10. Bounded retries & backoff (respects maxRetries, hard cap of 5)
 *  11. Non-retryable / destructive / approval-gated actions (never auto-retried)
 *  12. Selector drift (SELECTOR_NOT_FOUND refresh) & UI_CHANGED (stop stale action)
 *  13. Verification failure (never reports success, zero retries)
 *  14. Unconfirmed outcomes (never upgraded to verified)
 *  15. Recovery audit history (attempts, delays, strategies, final outcome)
 *  16. Offline behavior (zero fetch calls)
 *  17. Sensitive-data redaction (API keys, Bearer tokens, OTP/PIN, email, phone)
 *
 * Run: npx tsx tests/nmaiStage3.test.ts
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
  buildUnifiedActionResult,
  getActionCapabilityId,
  getUnifiedAction,
  isLegacyCommandAlias,
  listUnifiedActions,
  requiresActionApproval,
  resolveUnifiedAction,
  validateActionArguments,
  validateUnifiedRegistryIntegrity,
} from '../src/modules/nmai/unifiedActionRegistry.ts';
import {
  classifyNativeError,
  computeBackoffDelayMs,
  executeWithControlledRecovery,
  HARD_MAX_RETRIES,
  NMAI_ERROR_CODES,
  redactErrorMessage,
} from '../src/modules/nmai/errorRecovery.ts';
import type { NativeCommandName } from '../src/modules/native/nativeCommandLayer.ts';

const ALL_40_NATIVE_COMMANDS: readonly NativeCommandName[] = [
  'device.diagnostics',
  'device.battery',
  'device.connectivity',
  'device.set_torch',
  'device.set_volume',
  'device.set_mute',
  'device.set_brightness',
  'device.open_settings',
  'accessibility.status',
  'accessibility.dump_screen',
  'accessibility.foreground_context',
  'accessibility.find_elements',
  'accessibility.click_text',
  'accessibility.click_id',
  'accessibility.type_text',
  'accessibility.scroll',
  'accessibility.global_action',
  'notifications.summary',
  'notifications.list',
  'notifications.dismiss',
  'notifications.trigger_action',
  'apps.list',
  'apps.launch_package',
  'apps.launch_name',
  'apps.open_deep_link',
  'background.schedule_work',
  'background.cancel_work',
  'background.list_work',
  'background.battery_optimization_status',
  'voice.capabilities',
  'voice.start_listening',
  'voice.stop_listening',
  'voice.cancel_listening',
  'voice.speak',
  'voice.stop_speaking',
  'vision.capabilities',
  'vision.pick_image',
  'vision.pick_document',
  'vision.screen_context',
  'camera.flash',
];

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

async function run(): Promise<void> {
  // 1. Registry uniqueness
  await test('1. Registry uniqueness and integrity check', () => {
    const integrity = validateUnifiedRegistryIntegrity();
    assert.equal(integrity.valid, true);
    assert.deepEqual(integrity.duplicateCanonicalIds, []);
    assert.deepEqual(integrity.conflictingAliases, []);
    assert.equal(integrity.canonicalCount, 40);
    assert.equal(integrity.aliasCount, 41);
  });

  // 2. Action lookup
  await test('2. Canonical and category action lookup', () => {
    const torch = getUnifiedAction('device.torch.set');
    assert.ok(torch);
    assert.equal(torch.category, 'device');
    assert.equal(getActionCapabilityId('device.torch.set'), 'device.torch');
    assert.equal(getUnifiedAction('does.not.exist'), null);

    const a11y = listUnifiedActions('accessibility');
    assert.equal(a11y.length, 10);
    const all = listUnifiedActions();
    assert.equal(all.length, 40);
  });

  // 3. Argument validation
  await test('3. Argument validation enforces required fields, ranges, enums, and safe URIs', () => {
    assert.equal(validateActionArguments('device.brightness.set', { percent: 55 }).valid, true);
    assert.equal(validateActionArguments('device.brightness.set', {}).valid, false);
    assert.equal(validateActionArguments('device.brightness.set', { percent: 0 }).valid, false);
    assert.equal(validateActionArguments('device.brightness.set', { percent: 101 }).valid, false);
    assert.equal(validateActionArguments('device.volume.set', { stream: 'invalid', percent: 50 }).valid, false);
    assert.equal(validateActionArguments('device.volume.set', { stream: 'media', percent: 50 }).valid, true);
    assert.equal(validateActionArguments('apps.open_deep_link', { url: 'javascript:alert(1)' }).valid, false);
    assert.equal(validateActionArguments('apps.open_deep_link', { url: 'https://example.com' }).valid, true);
    assert.equal(validateActionArguments('accessibility.click_text', { query: '   ' }).valid, false);
    assert.equal(validateActionArguments('unknown.action', {}).valid, false);
  });

  // 4. Legacy command compatibility
  await test('4. All 40 NativeCommandName commands resolve and camera.flash aliases device.torch.set', () => {
    for (const cmd of ALL_40_NATIVE_COMMANDS) {
      const def = resolveUnifiedAction(cmd);
      assert.ok(def, `Missing registry entry for legacy command "${cmd}"`);
    }
    const flash = resolveUnifiedAction('camera.flash');
    assert.equal(flash?.canonicalActionId, 'device.torch.set');
    assert.equal(isLegacyCommandAlias('camera.flash'), true);
    assert.equal(isLegacyCommandAlias('device.torch.set'), false);
    assert.equal(requiresActionApproval('notifications.dismiss'), true);
    assert.equal(requiresActionApproval('device.battery'), false);
  });

  // 5. Error classification (all 20 codes + legacy mappings)
  await test('5. All 20 canonical error codes and legacy NativeErrorCode mappings classify accurately', () => {
    assert.equal(NMAI_ERROR_CODES.length, 20);
    for (const code of NMAI_ERROR_CODES) {
      const err = classifyNativeError({ legacyErrorCode: code, message: `test ${code}` });
      assert.equal(err.errorCode, code);
      assert.ok(err.recoveryGuidance.length > 0);
    }
    assert.equal(classifyNativeError({ legacyErrorCode: 'INVALID_PARAMS' }).errorCode, 'INVALID_ARGUMENT');
    assert.equal(classifyNativeError({ legacyErrorCode: 'APPROVAL_REQUIRED' }).errorCode, 'PERMISSION_REQUIRED');
    assert.equal(classifyNativeError({ legacyErrorCode: 'NATIVE_UNAVAILABLE' }).errorCode, 'NATIVE_BRIDGE_UNAVAILABLE');
    assert.equal(classifyNativeError({ legacyErrorCode: 'UNSUPPORTED_COMMAND' }).errorCode, 'ACTION_NOT_FOUND');
    assert.equal(classifyNativeError({ legacyErrorCode: 'UNSUPPORTED_BY_OS' }).errorCode, 'CAPABILITY_UNAVAILABLE');
    assert.equal(classifyNativeError({ legacyErrorCode: 'ACTIVITY_NOT_FOUND', message: 'App not installed' }).errorCode, 'APP_NOT_INSTALLED');
    assert.equal(classifyNativeError({ legacyErrorCode: 'ACTIVITY_NOT_FOUND', message: 'Cannot start activity' }).errorCode, 'APP_LAUNCH_FAILED');
    assert.equal(classifyNativeError({ legacyErrorCode: 'VERIFICATION_PENDING' }).errorCode, 'VERIFICATION_UNCONFIRMED');
  });

  // 6. Permission-denied recovery
  await test('6. Permission denied does not retry and requests user action', async () => {
    let calls = 0;
    const res = await executeWithControlledRecovery({
      safety: { actionId: 'accessibility.screen.dump', retryable: true },
      maxRetries: 3,
      sleepFn: async () => true,
      execute: async () => {
        calls++;
        return {
          ok: false,
          verificationStatus: 'failed',
          legacyErrorCode: 'PERMISSION_DENIED',
          errorMessage: 'Accessibility permission not granted',
        };
      },
    });
    assert.equal(calls, 1);
    assert.equal(res.ok, false);
    assert.equal(res.error?.errorCode, 'PERMISSION_DENIED');
    assert.equal(res.error?.suggestedRecovery, 'request_user_action');
    assert.equal(res.retryInfo.retried, false);
  });

  // 7. Missing capability recovery
  await test('7. Missing capability does not retry and explains limitation', async () => {
    let calls = 0;
    const res = await executeWithControlledRecovery({
      safety: { actionId: 'device.diagnostics.read', retryable: true },
      maxRetries: 2,
      sleepFn: async () => true,
      execute: async () => {
        calls++;
        return {
          ok: false,
          verificationStatus: 'failed',
          legacyErrorCode: 'CAPABILITY_UNAVAILABLE',
          errorMessage: 'Hardware capability unsupported on this API level',
        };
      },
    });
    assert.equal(calls, 1);
    assert.equal(res.error?.errorCode, 'CAPABILITY_UNAVAILABLE');
    assert.equal(res.error?.suggestedRecovery, 'explain_limitation');
  });

  // 8. Timeout handling
  await test('8. Timeout performs bounded retry for safe retryable action and succeeds on recovery', async () => {
    let calls = 0;
    const delays: number[] = [];
    const res = await executeWithControlledRecovery({
      safety: { actionId: 'device.battery.read', retryable: true },
      maxRetries: 2,
      baseDelayMs: 100,
      backoffMode: 'exponential',
      sleepFn: async (ms) => {
        delays.push(ms);
        return true;
      },
      execute: async () => {
        calls++;
        if (calls < 2) {
          return {
            ok: false,
            verificationStatus: 'failed',
            legacyErrorCode: 'TIMEOUT',
            errorMessage: 'Timed out waiting for BatteryManager',
          };
        }
        return { ok: true, verificationStatus: 'verified', value: { level: 82 } };
      },
    });
    assert.equal(calls, 2);
    assert.deepEqual(delays, [100]);
    assert.equal(res.ok, true);
    assert.equal(res.verificationStatus, 'verified');
    assert.equal(res.retryInfo.retried, true);
    assert.equal(res.retryInfo.attempts, 2);
  });

  // 9. Cancellation handling
  await test('9. Pre-aborted and mid-backoff cancellation stop immediately without retrying', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    let preCalls = 0;
    const r1 = await executeWithControlledRecovery({
      safety: { actionId: 'device.battery.read', retryable: true },
      signal: preAborted.signal,
      execute: async () => {
        preCalls++;
        return { ok: true, verificationStatus: 'verified' };
      },
    });
    assert.equal(preCalls, 0);
    assert.equal(r1.error?.errorCode, 'CANCELLED');

    const midAbort = new AbortController();
    let midCalls = 0;
    const r2 = await executeWithControlledRecovery({
      safety: { actionId: 'device.battery.read', retryable: true },
      maxRetries: 3,
      signal: midAbort.signal,
      sleepFn: async () => {
        midAbort.abort();
        return false;
      },
      execute: async () => {
        midCalls++;
        return { ok: false, verificationStatus: 'failed', legacyErrorCode: 'TIMEOUT' };
      },
    });
    assert.equal(midCalls, 1);
    assert.equal(r2.error?.errorCode, 'CANCELLED');
    assert.equal(r2.retryInfo.history.at(-1)?.outcome, 'cancelled');
  });

  // 10. Bounded retries & backoff
  await test('10. Retry loop is strictly bounded and capped at HARD_MAX_RETRIES', async () => {
    let calls = 0;
    const delays: number[] = [];
    const res = await executeWithControlledRecovery({
      safety: { actionId: 'device.diagnostics.read', retryable: true },
      maxRetries: 99,
      baseDelayMs: 50,
      backoffMode: 'exponential',
      sleepFn: async (ms) => {
        delays.push(ms);
        return true;
      },
      execute: async () => {
        calls++;
        return { ok: false, verificationStatus: 'failed', legacyErrorCode: 'TIMEOUT' };
      },
    });
    assert.equal(res.retryInfo.maxRetries, HARD_MAX_RETRIES);
    assert.equal(calls, 1 + HARD_MAX_RETRIES);
    assert.deepEqual(delays, [50, 100, 200, 400, 800]);
    assert.equal(computeBackoffDelayMs(3, 100, 'linear'), 300);
  });

  // 11. Non-retryable / destructive / approval-gated actions
  await test('11. Destructive and approval-gated actions are never auto-retried even on TIMEOUT', async () => {
    for (const safety of [
      { actionId: 'notifications.dismiss', destructive: true, requiresApproval: true, retryable: false },
      { actionId: 'accessibility.element.click_text', requiresApproval: true, retryable: true },
      { actionId: 'device.torch.set', retryable: false },
    ]) {
      let calls = 0;
      const res = await executeWithControlledRecovery({
        safety,
        maxRetries: 3,
        sleepFn: async () => true,
        execute: async () => {
          calls++;
          return { ok: false, verificationStatus: 'failed', legacyErrorCode: 'TIMEOUT' };
        },
      });
      assert.equal(calls, 1, `Action ${safety.actionId} must never auto-retry`);
      assert.equal(res.error?.retryable, false);
    }
  });

  // 12. Selector drift & UI changed
  await test('12. SELECTOR_NOT_FOUND triggers screen refresh; UI_CHANGED stops stale interaction', async () => {
    let refreshes = 0;
    let calls = 0;
    const selectorRes = await executeWithControlledRecovery({
      safety: { actionId: 'accessibility.elements.find', retryable: true },
      maxRetries: 1,
      sleepFn: async () => true,
      onRefreshScreen: async () => {
        refreshes++;
        return true;
      },
      execute: async () => {
        calls++;
        if (calls === 1) {
          return {
            ok: false,
            verificationStatus: 'failed',
            errorMessage: 'Selector not found in current tree',
          };
        }
        return { ok: true, verificationStatus: 'verified', value: { found: true } };
      },
    });
    assert.equal(refreshes, 1);
    assert.equal(calls, 2);
    assert.equal(selectorRes.ok, true);

    let uiRefreshCount = 0;
    let uiCalls = 0;
    const uiChangedRes = await executeWithControlledRecovery({
      safety: { actionId: 'accessibility.elements.find', retryable: true },
      maxRetries: 3,
      sleepFn: async () => true,
      onRefreshScreen: async () => {
        uiRefreshCount++;
        return true;
      },
      execute: async () => {
        uiCalls++;
        return {
          ok: false,
          verificationStatus: 'failed',
          errorMessage: 'UI changed during interaction (stale node)',
        };
      },
    });
    assert.equal(uiCalls, 1);
    assert.equal(uiRefreshCount, 1);
    assert.equal(uiChangedRes.error?.errorCode, 'UI_CHANGED');
    assert.equal(uiChangedRes.error?.suggestedRecovery, 'stop_and_refresh_ui');
  });

  // 13. Verification failure
  await test('13. Verification failure never reports success and never retries', async () => {
    let calls = 0;
    const res = await executeWithControlledRecovery({
      safety: { actionId: 'device.volume.set', retryable: true },
      maxRetries: 2,
      sleepFn: async () => true,
      execute: async () => {
        calls++;
        return {
          ok: false,
          verificationStatus: 'failed',
          legacyErrorCode: 'VERIFICATION_FAILED',
          errorMessage: 'Readback mismatch: expected 60%, observed 20%',
        };
      },
    });
    assert.equal(calls, 1);
    assert.equal(res.ok, false);
    assert.equal(res.verificationStatus, 'failed');
    assert.equal(res.error?.errorCode, 'VERIFICATION_FAILED');
  });

  // 14. Unconfirmed outcomes
  await test('14. Unconfirmed, dispatched, and executed states are never upgraded to verified', async () => {
    for (const status of ['unconfirmed', 'dispatched', 'executed'] as const) {
      let calls = 0;
      const res = await executeWithControlledRecovery({
        safety: { actionId: 'apps.deeplink.open', retryable: true },
        maxRetries: 2,
        sleepFn: async () => true,
        execute: async () => {
          calls++;
          return { ok: true, verificationStatus: status, errorMessage: 'No readback probe' };
        },
      });
      assert.equal(calls, 1);
      assert.equal(res.ok, false);
      assert.equal(res.verificationStatus, status);
      assert.equal(res.error?.errorCode, 'VERIFICATION_UNCONFIRMED');

      const contract = buildUnifiedActionResult({
        actionId: 'apps.open_deep_link',
        requestId: `req-${status}`,
        verificationStatus: status,
        startedAt: new Date().toISOString(),
      });
      assert.equal(contract.verified, false);
      assert.equal(contract.canonicalActionId, 'apps.deeplink.open');
      assert.equal(contract.executionStatus, 'unconfirmed');
    }
  });

  // 15. Recovery audit history
  await test('15. Recovery audit history records attempts, delays, strategies, and final outcome', async () => {
    let calls = 0;
    let bridgeChecks = 0;
    const res = await executeWithControlledRecovery({
      safety: { actionId: 'device.connectivity.read', retryable: true },
      maxRetries: 2,
      baseDelayMs: 25,
      sleepFn: async () => true,
      onCheckBridgeReady: async () => {
        bridgeChecks++;
        return true;
      },
      execute: async () => {
        calls++;
        if (calls === 1) {
          return { ok: false, verificationStatus: 'failed', legacyErrorCode: 'NATIVE_BRIDGE_UNAVAILABLE' };
        }
        return { ok: true, verificationStatus: 'verified' };
      },
    });
    assert.equal(bridgeChecks, 1);
    assert.equal(res.retryInfo.history.length, 2);
    assert.equal(res.retryInfo.history[0].errorCode, 'NATIVE_BRIDGE_UNAVAILABLE');
    assert.equal(res.retryInfo.history[0].strategy, 'check_bridge_and_retry');
    assert.equal(res.retryInfo.history[0].delayMs, 25);
    assert.equal(res.retryInfo.history[0].outcome, 'failed');
    assert.equal(res.retryInfo.history[1].outcome, 'succeeded');
  });

  // 16. Offline behavior
  await test('16. Registry, classification, and recovery operate 100% offline with zero fetch calls', async () => {
    const origFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('Unexpected network call');
    }) as typeof fetch;
    try {
      validateUnifiedRegistryIntegrity();
      resolveUnifiedAction('camera.flash');
      validateActionArguments('device.brightness.set', { percent: 40 });
      classifyNativeError({ legacyErrorCode: 'NETWORK_UNAVAILABLE', message: 'Offline mode' });
      await executeWithControlledRecovery({
        safety: { actionId: 'device.battery.read', retryable: true },
        maxRetries: 1,
        sleepFn: async () => true,
        execute: async () => ({ ok: true, verificationStatus: 'verified' }),
      });
      assert.equal(fetchCalled, false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 17. Sensitive-data redaction
  await test('17. Error messages redact API keys, Bearer tokens, OTP/PIN, emails, and phone numbers', () => {
    const secretMsg =
      'Failed with AIzaSyDUMMYKEYVALUE1234567890abcdef and Bearer secret.jwt.token plus otp=482910 email user@example.com phone 555-123-4567';
    const red = redactErrorMessage(secretMsg);
    assert.equal(red.redacted, true);
    assert.equal(red.text.includes('AIzaSyDUMMYKEYVALUE'), false);
    assert.equal(red.text.includes('secret.jwt.token'), false);
    assert.equal(red.text.includes('482910'), false);
    assert.equal(red.text.includes('user@example.com'), false);
    assert.equal(red.text.includes('555-123-4567'), false);

    const structured = classifyNativeError({
      legacyErrorCode: 'EXECUTION_FAILED',
      message: secretMsg,
    });
    assert.equal(structured.redacted, true);
    assert.equal(structured.message.includes('AIzaSyDUMMYKEYVALUE'), false);
    assert.equal(structured.message.includes('482910'), false);
  });

  console.log(`\nNMAI Stage 3 tests complete: ${passed}/${passed + failed} passed`);
  if (failed > 0) process.exit(1);
}

run();
