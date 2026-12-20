/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 2 Verification Engine Tests
 *
 * Covers:
 *  1. Successful verified operations (all 8 predicates)
 *  2. Dispatch success but verification failure / no silent upgrade
 *  3. Delayed Android operations (multi-poll convergence with deterministic clock)
 *  4. Missing Accessibility permission (immediate unconfirmed, no fake pass)
 *  5. Incorrect foreground package (failed with observed/expected evidence)
 *  6. Editable text mismatch & password field redaction
 *  7. Notification still present vs removed vs listener disabled
 *  8. Verification timeout (mismatch -> failed, unreadable -> unconfirmed)
 *  9. Unknown verification state (missing probes, FLAG_SECURE, empty baseline, abort, thrown probe)
 * 10. Stage 1 workflow bridge, screen hash privacy, and Stage 3 macro step contract
 * 11. nativeCommandLayer & nativeAgentAdapter integration preserving verification evidence
 *
 * Run: npx tsx tests/nmaiVerification.test.ts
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
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

import {
  classifyNativeVerificationStatus,
  computeScreenStateHash,
  type MacroStepVerificationContract,
  verifyPredicate,
  verifyWorkflowRequirement,
} from '../src/modules/nmai/verificationEngine.ts';
import { getWorkflowTemplate } from '../src/modules/nmai/workflowLibrary.ts';
import { executeAuthorizedNativeAgentCommand } from '../src/modules/native/nativeAgentAdapter.ts';
import {
  dispatchNativeCommand,
  resetNativeCommandBridgeForTests,
} from '../src/modules/native/nativeCommandLayer.ts';
import type { PlannerContext } from '../src/modules/planner/taskPlannerTypes.ts';

interface TestCase {
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [];
function test(name: string, fn: () => void | Promise<void>) {
  tests.push({ name, fn });
}

function makeFakeClock(initialMs = 1_000_000) {
  let current = initialMs;
  return {
    now: () => current,
    sleep: async (ms: number) => {
      current += Math.max(0, ms);
    },
  };
}

// 1. All 8 predicates succeed with concrete evidence
test('all 8 verification predicates return verified with explicit evidence', async () => {
  const clock = makeFakeClock();
  const baseHash = computeScreenStateHash({
    packageName: 'com.nexus.assistant',
    nodes: [{ text: 'Home', viewId: 'home_title' }],
  });
  const nextHash = computeScreenStateHash({
    packageName: 'com.spotify.music',
    nodes: [{ text: 'Search', viewId: 'search_bar' }],
  });

  const probes = {
    ...clock,
    getForegroundContext: async () => ({ ok: true, packageName: 'com.spotify.music' }),
    getScreenHash: async () => ({ ok: true, hash: nextHash }),
    findVisibleNodes: async () => ({
      ok: true,
      nodes: [{ text: 'Now Playing', contentDescription: 'Player', viewId: 'player' }],
    }),
    readEditableText: async () => ({ ok: true, found: true, text: 'lofi beats', isPassword: false }),
    readTorchState: async () => ({ ok: true, torchOn: true }),
    readVolumePercent: async () => ({ ok: true, percent: 54 }),
    readBrightnessPercent: async () => ({ ok: true, percent: 72 }),
    isNotificationActive: async () => ({ ok: true, active: false }),
  };

  const fg = await verifyPredicate({ kind: 'foreground_package', expectedPackage: 'com.spotify.music' }, probes);
  assert.equal(fg.status, 'verified');
  assert.equal(fg.verified, true);
  assert.equal(fg.evidence?.observedValue, 'com.spotify.music');
  assert.equal(fg.evidence?.source, 'accessibility-service');

  const sh = await verifyPredicate({ kind: 'screen_state_changed', baselineHash: baseHash }, probes);
  assert.equal(sh.status, 'verified');
  assert.equal(sh.evidence?.observedValue, nextHash);

  const vn = await verifyPredicate({ kind: 'visible_node_text', expectedText: 'playing' }, probes);
  assert.equal(vn.status, 'verified');
  assert.equal(vn.evidence?.observedValue, 'Now Playing');

  const et = await verifyPredicate({ kind: 'editable_text_readback', expectedText: 'lofi beats' }, probes);
  assert.equal(et.status, 'verified');
  assert.equal(et.evidence?.observedValue, 'lofi beats');

  const torch = await verifyPredicate({ kind: 'torch_state', expectedOn: true }, probes);
  assert.equal(torch.status, 'verified');
  assert.equal(torch.evidence?.observedValue, true);

  const vol = await verifyPredicate({ kind: 'volume_range', targetPercent: 50, tolerancePercent: 8 }, probes);
  assert.equal(vol.status, 'verified');
  assert.equal(vol.evidence?.observedValue, 54);

  const bright = await verifyPredicate({ kind: 'brightness_range', targetPercent: 80, tolerancePercent: 10 }, probes);
  assert.equal(bright.status, 'verified');
  assert.equal(bright.evidence?.observedValue, 72);

  const notif = await verifyPredicate({ kind: 'notification_removed', notificationKey: 'k1' }, probes);
  assert.equal(notif.status, 'verified');
  assert.equal(notif.evidence?.observedValue, false);
});

// 2. Dispatch success never auto-promotes to verified
test('classifyNativeVerificationStatus strictly separates dispatched, executed, verified, failed, and unconfirmed', () => {
  assert.equal(
    classifyNativeVerificationStatus({ ok: true, verified: false, dispatched: true, executed: false }),
    'dispatched'
  );
  assert.equal(
    classifyNativeVerificationStatus({ ok: true, verified: false, dispatched: true, executed: true }),
    'executed'
  );
  assert.equal(
    classifyNativeVerificationStatus({ ok: true, verified: false }),
    'unconfirmed'
  );
  // Invariant: explicit verificationStatus='verified' cannot override verified=false
  assert.equal(
    classifyNativeVerificationStatus({
      ok: true,
      verified: false,
      verificationStatus: 'verified',
    }),
    'unconfirmed'
  );
  assert.equal(
    classifyNativeVerificationStatus({ ok: false, verified: false }),
    'failed'
  );
  assert.equal(
    classifyNativeVerificationStatus({ ok: true, verified: true }),
    'verified'
  );
});

// 3. Delayed Android operations converge cleanly across bounded polling
test('delayed Android foreground launch and notification removal verify after multiple polls', async () => {
  const clock = makeFakeClock();
  let fgCalls = 0;
  let notifCalls = 0;

  const fgRes = await verifyPredicate(
    { kind: 'foreground_package', expectedPackage: 'com.whatsapp' },
    {
      ...clock,
      getForegroundContext: async () => {
        fgCalls += 1;
        return fgCalls < 3
          ? { ok: true, packageName: 'com.nexus.assistant' }
          : { ok: true, packageName: 'com.whatsapp' };
      },
    },
    { timeoutMs: 2000, pollIntervalMs: 250, dispatchConfirmed: true }
  );

  assert.equal(fgRes.status, 'verified');
  assert.equal(fgRes.verified, true);
  assert.equal(fgRes.attempts, 3);
  assert.equal(fgRes.dispatched, true);
  assert.equal(fgRes.executed, true);
  assert.equal(fgRes.durationMs, 500);

  const notifRes = await verifyPredicate(
    { kind: 'notification_removed', notificationKey: 'notif-42' },
    {
      ...clock,
      isNotificationActive: async () => {
        notifCalls += 1;
        return { ok: true, active: notifCalls < 2 };
      },
    },
    { timeoutMs: 1000, pollIntervalMs: 200 }
  );
  assert.equal(notifRes.status, 'verified');
  assert.equal(notifRes.attempts, 2);
});

// 4. Missing Accessibility permission stops immediately as unconfirmed
test('missing Accessibility permission returns unconfirmed immediately without retries', async () => {
  const clock = makeFakeClock();
  let calls = 0;
  const res = await verifyPredicate(
    { kind: 'foreground_package', expectedPackage: 'com.android.chrome' },
    {
      ...clock,
      getForegroundContext: async () => {
        calls += 1;
        return { ok: false, error: 'SERVICE_OFF' };
      },
    },
    { timeoutMs: 2500, pollIntervalMs: 250, dispatchConfirmed: true }
  );
  assert.equal(res.status, 'unconfirmed');
  assert.equal(res.verified, false);
  assert.equal(res.dispatched, true);
  assert.equal(res.unconfirmedReason, 'accessibility_disabled');
  assert.equal(calls, 1);
  assert.ok(res.reason.length > 0);
});

// 5. Incorrect foreground package fails with evidence
test('incorrect foreground package returns failed with observed and expected package evidence', async () => {
  const clock = makeFakeClock();
  const res = await verifyPredicate(
    { kind: 'foreground_package', expectedPackage: 'com.google.android.youtube' },
    {
      ...clock,
      getForegroundContext: async () => ({ ok: true, packageName: 'com.android.launcher' }),
    },
    { timeoutMs: 500, pollIntervalMs: 250, executedConfirmed: true }
  );
  assert.equal(res.status, 'failed');
  assert.equal(res.verified, false);
  assert.equal(res.evidence?.observedValue, 'com.android.launcher');
  assert.equal(res.evidence?.expectedValue, 'com.google.android.youtube');
  assert.match(res.reason, /com\.android\.launcher/);
});

// 6. Editable text mismatch & password field redaction
test('editable text mismatch fails and password fields remain strictly redacted/unconfirmed', async () => {
  const clock = makeFakeClock();
  const mismatch = await verifyPredicate(
    { kind: 'editable_text_readback', expectedText: 'nexus test', viewId: 'search_src_text' },
    {
      ...clock,
      readEditableText: async () => ({ ok: true, found: true, text: 'nexus', isPassword: false }),
    },
    { timeoutMs: 300, pollIntervalMs: 150, executedConfirmed: true }
  );
  assert.equal(mismatch.status, 'failed');
  assert.equal(mismatch.verified, false);
  assert.equal(mismatch.evidence?.observedValue, 'nexus');
  assert.equal(mismatch.evidence?.expectedValue, 'nexus test');

  const pwRes = await verifyPredicate(
    { kind: 'editable_text_readback', expectedText: 'super-secret-value', isPasswordField: false },
    {
      ...clock,
      readEditableText: async () => ({
        ok: true,
        found: true,
        text: 'super-secret-value',
        isPassword: true,
      }),
    }
  );
  assert.equal(pwRes.status, 'unconfirmed');
  assert.equal(pwRes.verified, false);
  assert.equal(pwRes.unconfirmedReason, 'password_field_redacted');
  assert.equal(pwRes.evidence?.observedValue, null);
  assert.equal(pwRes.evidence?.expectedValue, '[REDACTED_PASSWORD]');
  assert.ok(!JSON.stringify(pwRes).includes('super-secret-value'));
});

// 7. Notification still present vs listener disabled
test('notification still active fails after timeout and disabled listener returns unconfirmed', async () => {
  const clock = makeFakeClock();
  const stillActive = await verifyPredicate(
    { kind: 'notification_removed', notificationKey: 'k-sticky' },
    {
      ...clock,
      isNotificationActive: async () => ({ ok: true, active: true }),
    },
    { timeoutMs: 400, pollIntervalMs: 200 }
  );
  assert.equal(stillActive.status, 'failed');
  assert.equal(stillActive.verified, false);
  assert.equal(stillActive.evidence?.observedValue, true);

  const listenerOff = await verifyPredicate(
    { kind: 'notification_removed', notificationKey: 'k-sticky' },
    {
      ...clock,
      isNotificationActive: async () => ({ ok: false, error: 'NOTIFICATION_ACCESS_DISABLED' }),
    }
  );
  assert.equal(listenerOff.status, 'unconfirmed');
  assert.equal(listenerOff.unconfirmedReason, 'notification_listener_disabled');
});

// 8. Verification timeout (unreadable vs mismatch)
test('verification timeout yields unconfirmed for unreadable state and failed for persistent mismatch', async () => {
  const clock = makeFakeClock();
  const unreadable = await verifyPredicate(
    { kind: 'foreground_package', expectedPackage: 'com.spotify.music' },
    {
      ...clock,
      getForegroundContext: async () => ({ ok: false, error: 'NO_ACTIVE_WINDOW' }),
    },
    { timeoutMs: 600, pollIntervalMs: 200 }
  );
  assert.equal(unreadable.status, 'unconfirmed');
  assert.equal(unreadable.verified, false);
  assert.equal(unreadable.attempts, 4);
  assert.equal(unreadable.durationMs, 600);

  const volMismatch = await verifyPredicate(
    { kind: 'volume_range', stream: 'media', targetPercent: 80, tolerancePercent: 5 },
    {
      ...clock,
      readVolumePercent: async () => ({ ok: true, percent: 25 }),
    },
    { timeoutMs: 400, pollIntervalMs: 200 }
  );
  assert.equal(volMismatch.status, 'failed');
  assert.equal(volMismatch.evidence?.observedValue, 25);
});

// 9. Unknown verification states (missing probes, FLAG_SECURE, empty baseline, abort, thrown error)
test('unknown states (missing probe, FLAG_SECURE, empty baseline, abort, thrown error) never fabricate success', async () => {
  const clock = makeFakeClock();

  const missingProbe = await verifyPredicate({ kind: 'torch_state', expectedOn: true }, clock);
  assert.equal(missingProbe.status, 'unconfirmed');
  assert.equal(missingProbe.unconfirmedReason, 'readback_unavailable');

  const flagSecure = await verifyPredicate(
    { kind: 'screen_state_changed', baselineHash: 'deadbeef' },
    {
      ...clock,
      getScreenHash: async () => ({ ok: false, flagSecure: true }),
    }
  );
  assert.equal(flagSecure.status, 'unconfirmed');
  assert.equal(flagSecure.unconfirmedReason, 'flag_secure');

  const noBaseline = await verifyPredicate(
    { kind: 'screen_state_changed', baselineHash: null },
    {
      ...clock,
      getScreenHash: async () => ({ ok: true, hash: 'a1b2c3d4' }),
    }
  );
  assert.equal(noBaseline.status, 'unconfirmed');
  assert.equal(noBaseline.verified, false);

  const ac = new AbortController();
  ac.abort();
  const aborted = await verifyPredicate(
    { kind: 'torch_state', expectedOn: false },
    { ...clock, readTorchState: async () => ({ ok: true, torchOn: false }) },
    { signal: ac.signal }
  );
  assert.equal(aborted.status, 'unconfirmed');
  assert.equal(aborted.attempts, 0);

  const thrown = await verifyPredicate(
    { kind: 'brightness_range', targetPercent: 50 },
    {
      ...clock,
      readBrightnessPercent: async () => {
        throw new Error('sensor failure');
      },
    },
    { timeoutMs: 0 }
  );
  assert.equal(thrown.status, 'unconfirmed');
  assert.match(thrown.reason, /sensor failure/);
});

// 10. Stage 1 workflow bridge, privacy-safe hash, and Stage 3 macro contract
test('integrates with Stage 1 WorkflowVerificationRequirement, redacts passwords in hash, and supports macro contract', async () => {
  const hashA = computeScreenStateHash({
    packageName: 'com.app',
    nodes: [{ viewId: 'pw', text: 'secret1', isPassword: true }],
  });
  const hashB = computeScreenStateHash({
    packageName: 'com.app',
    nodes: [{ viewId: 'pw', text: 'secret2', isPassword: true }],
  });
  assert.equal(hashA, hashB, 'Password contents must never influence screen hash');

  const launchWf = getWorkflowTemplate('wf-launch-app-verify');
  assert.ok(launchWf);
  const res = await verifyWorkflowRequirement(
    launchWf.verificationRequirements[0],
    { expectedPackage: 'com.spotify.music' },
    {
      ...makeFakeClock(),
      getForegroundContext: async () => ({ ok: true, packageName: 'com.spotify.music' }),
    }
  );
  assert.equal(res.status, 'verified');

  const macroContract: MacroStepVerificationContract = {
    stepId: 'macro-step-1',
    command: 'apps.launch_package',
    predicate: { kind: 'foreground_package', expectedPackage: 'com.spotify.music' },
    timeoutMs: 2500,
    pollIntervalMs: 250,
    requiredForStepSuccess: true,
    onUnconfirmed: 'mark_unconfirmed',
  };
  assert.equal(macroContract.onUnconfirmed, 'mark_unconfirmed');
});

// 11. nativeCommandLayer & nativeAgentAdapter preserve verification evidence
test('nativeCommandLayer and nativeAgentAdapter distinguish dispatched from verified and preserve evidence', async () => {
  resetNativeCommandBridgeForTests();
  const win = window as unknown as Record<string, unknown>;
  const prevNative = win.NexusNative;

  let mode: 'dispatched_launch' | 'verified_torch' | 'unconfirmed_password' = 'dispatched_launch';

  win.NexusNative = {
    isNativeAndroid: () => true,
    getBridgeMetadata: () =>
      JSON.stringify({
        bridgeVersion: 2,
        packageId: 'com.nexus.assistant',
        sdkInt: 35,
        androidVersion: '15',
        isIgnoringBatteryOptimizations: true,
        workManagerAvailable: true,
      }),
    getNativeCapabilities: () =>
      JSON.stringify([
        {
          id: 'apps.integration',
          category: 'apps',
          label: 'Apps',
          supported: true,
          permissionGranted: true,
          requiresApproval: false,
          reason: 'ok',
        },
        {
          id: 'device.torch',
          category: 'device',
          label: 'Torch',
          supported: true,
          permissionGranted: true,
          requiresApproval: false,
          reason: 'ok',
        },
        {
          id: 'accessibility.inspection',
          category: 'accessibility',
          label: 'A11y',
          supported: true,
          permissionGranted: true,
          requiresApproval: true,
          reason: 'ok',
        },
      ]),
    executeTypedCommand: (raw: string) => {
      const req = JSON.parse(raw) as { requestId: string; command: string };
      if (mode === 'dispatched_launch') {
        return JSON.stringify({
          ok: true,
          verified: false,
          verificationStatus: 'dispatched',
          dispatched: true,
          executed: true,
          verificationReason: 'Launcher intent dispatched; foreground arrival not yet verified.',
          requestId: req.requestId,
          command: req.command,
          bridgeVersion: 2,
          durationMs: 12,
        });
      }
      if (mode === 'unconfirmed_password') {
        return JSON.stringify({
          ok: true,
          verified: false,
          verificationStatus: 'unconfirmed',
          dispatched: true,
          executed: true,
          verificationReason: 'Password field readback redacted.',
          requestId: req.requestId,
          command: req.command,
          bridgeVersion: 2,
          durationMs: 18,
        });
      }
      return JSON.stringify({
        ok: true,
        verified: true,
        verificationStatus: 'verified',
        dispatched: true,
        executed: true,
        verificationReason: 'Torch state readback verified as ON.',
        verificationEvidence: {
          predicateKind: 'torch_state',
          source: 'hardware-readback',
          observedValue: true,
          expectedValue: true,
          capturedAt: '2026-12-20T00:00:00.000Z',
          attempts: 1,
          elapsedMs: 15,
        },
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 2,
        durationMs: 15,
        data: { torchOn: true },
      });
    },
  };

  const ctx: PlannerContext = {
    isNativeAndroid: true,
    isOnline: true,
    serverOnline: true,
    permissions: {
      accessibility: true,
      notifications: true,
      camera: true,
      microphone: true,
      overlay: true,
    },
  };

  try {
    // Dispatched launch is NOT falsely treated as verified success
    mode = 'dispatched_launch';
    const cmdRes = await dispatchNativeCommand({
      command: 'apps.launch_package',
      params: { packageName: 'com.spotify.music' },
    });
    assert.equal(cmdRes.ok, true);
    assert.equal(cmdRes.verified, false);
    assert.equal(cmdRes.verificationStatus, 'dispatched');
    assert.equal(cmdRes.dispatched, true);

    const agentLaunch = await executeAuthorizedNativeAgentCommand({
      toolId: 'app.launch',
      command: 'apps.launch_package',
      params: { packageName: 'com.spotify.music' },
      plannerContext: ctx,
    });
    assert.equal(agentLaunch.ok, false);
    assert.equal(agentLaunch.verified, false);
    assert.equal(agentLaunch.verificationStatus, 'dispatched');
    assert.equal(agentLaunch.errorCode, 'VERIFICATION_PENDING');
    assert.equal(agentLaunch.data?.verificationStatus, 'dispatched');

    // Unconfirmed password text entry keeps approval gate & returns VERIFICATION_UNCONFIRMED
    mode = 'unconfirmed_password';
    const blockedWithoutApproval = await executeAuthorizedNativeAgentCommand({
      toolId: 'screen.agent',
      command: 'accessibility.type_text',
      params: { text: 'hello' },
      plannerContext: ctx,
      approved: false,
    });
    assert.equal(blockedWithoutApproval.ok, false);
    assert.equal(blockedWithoutApproval.errorCode, 'APPROVAL_REQUIRED');

    const agentPw = await executeAuthorizedNativeAgentCommand({
      toolId: 'screen.agent',
      command: 'accessibility.type_text',
      params: { text: 'hello' },
      plannerContext: ctx,
      approved: true,
    });
    assert.equal(agentPw.ok, false);
    assert.equal(agentPw.verified, false);
    assert.equal(agentPw.verificationStatus, 'unconfirmed');
    assert.equal(agentPw.errorCode, 'VERIFICATION_UNCONFIRMED');

    // Verified torch preserves full evidence object
    mode = 'verified_torch';
    const agentTorch = await executeAuthorizedNativeAgentCommand({
      toolId: 'device.torch',
      command: 'device.set_torch',
      params: { enabled: true },
      plannerContext: ctx,
    });
    assert.equal(agentTorch.ok, true);
    assert.equal(agentTorch.verified, true);
    assert.equal(agentTorch.verificationStatus, 'verified');
    assert.equal(agentTorch.verificationEvidence?.predicateKind, 'torch_state');
    assert.equal(agentTorch.verificationEvidence?.observedValue, true);
  } finally {
    if (prevNative === undefined) {
      delete win.NexusNative;
    } else {
      win.NexusNative = prevNative;
    }
    resetNativeCommandBridgeForTests();
  }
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
  console.log(`\nNMAI Stage 2 Verification Tests: ${passed}/${tests.length} passed`);
}

void run();
