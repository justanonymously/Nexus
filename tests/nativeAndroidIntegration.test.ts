/**
 * NEXUS Phase 4.8 — Deep Native Android Integration Test Suite
 *
 * Covers:
 *  1. Web/PWA honest fallback & capability reporting
 *  2. Mocked Android APK bridge v2 handshake & typed command execution
 *  3. Parameter validation & unsafe deep-link URI scheme blocking
 *  4. Approval gate enforcement & audit logging for interactive UI / notification actions
 *  5. Autonomous Agent adapter (capability, permission, cancellation, verification)
 *  6. Legacy bridge v1 fallback & VERSION_INCOMPATIBLE handling
 *  7. Sensitive content redaction (OTP, passwords, tokens, PINs)
 *  8. Native Event System (app_lifecycle, battery, connectivity, permission, notifications, WorkManager, deep_link) & cleanup
 *  9. WorkManager scheduling & OS lifecycle honesty (canContinueWhenTerminated = false)
 * 10. Physical-Device APK Verification Checklist defaults & persistence
 */

import assert from 'node:assert/strict';
import {
  getBackgroundCapabilityStatus,
  scheduleNativeCheckpointWork,
} from '../src/modules/autonomous/backgroundAgentBridge';
import { executeAuthorizedNativeAgentCommand } from '../src/modules/native/nativeAgentAdapter';
import {
  attachNativeEventTimelineObserver,
  discoverNativeCapabilities,
  dispatchNativeCommand,
  getPendingNativeCommandCount,
  NATIVE_BRIDGE_MIN_VERSION,
  redactSensitiveBridgeText,
  resetNativeCommandBridgeForTests,
  subscribeTypedNativeEvents,
  type NativeEventRecord,
} from '../src/modules/native/nativeCommandLayer';
import {
  DEFAULT_PHYSICAL_DEVICE_CHECKS,
  loadPhysicalDeviceChecklist,
  resetPhysicalDeviceChecklist,
  updatePhysicalDeviceCheck,
} from '../src/modules/native/deviceVerificationChecklist';
import type { PlannerContext } from '../src/modules/planner/taskPlannerTypes';
import { loadAuditLogs } from '../src/modules/safety/safetyGuardrails';
import {
  isNativeOverlayRunning,
  subscribeNativeEvents,
  updateNativeOverlayAgentState,
} from '../src/core/nativeBridge';
import { executeHardwareSkill } from '../src/modules/skills/skillsRegistry';
import { loadTimelineEvents } from '../src/modules/timeline/timelineStore';

interface TestCase {
  name: string;
  run: () => Promise<void> | void;
}

const tests: TestCase[] = [];
function test(name: string, run: () => Promise<void> | void) {
  tests.push({ name, run });
}

function setupMockWindow(nexusNative?: Record<string, unknown>) {
  resetNativeCommandBridgeForTests();
  const store = new Map<string, string>();
  const listeners = new Map<string, Set<(ev: unknown) => void>>();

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

  class MockCustomEvent<T = unknown> {
    type: string;
    detail: T;
    constructor(type: string, init?: { detail?: T }) {
      this.type = type;
      this.detail = init?.detail as T;
    }
  }

  (globalThis as unknown as { CustomEvent?: unknown }).CustomEvent = MockCustomEvent;

  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: mockLocalStorage,
    location: { hostname: nexusNative ? 'appassets.androidplatform.net' : 'localhost' },
    NexusNative: nexusNative,
    addEventListener: (type: string, cb: (ev: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener: (type: string, cb: (ev: unknown) => void) => {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent: (ev: { type: string }) => {
      const set = listeners.get(ev.type);
      if (set) {
        for (const cb of [...set]) cb(ev);
      }
      return true;
    },
  };

  return {
    getListenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  };
}

const ANDROID_CTX: PlannerContext = {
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

const WEB_CTX: PlannerContext = {
  isNativeAndroid: false,
  isOnline: true,
  serverOnline: false,
  permissions: {
    accessibility: false,
    camera: false,
    microphone: false,
    notifications: false,
    overlay: false,
  },
};

test('1. Web/PWA mode reports unsupported native capabilities honestly without throwing', async () => {
  setupMockWindow(undefined);

  const health = discoverNativeCapabilities();
  assert.equal(health.isApk, false);
  assert.equal(health.bridgeAvailable, false);
  assert.equal(health.bridgeVersion, 0);
  assert.equal(health.versionCompatible, false);
  assert.equal(health.packageId, 'com.nexus.assistant');
  assert.ok(health.capabilities.length >= 5);
  assert.ok(health.capabilities.every((c) => c.supported === false && c.permissionGranted === false));

  const res = await dispatchNativeCommand({ command: 'device.set_torch', params: { enabled: true } });
  assert.equal(res.ok, false);
  assert.equal(res.verified, false);
  assert.equal(res.platform, 'web-pwa');
  assert.equal(res.errorCode, 'NATIVE_UNAVAILABLE');

  const bg = getBackgroundCapabilityStatus();
  assert.equal(bg.platform, 'web-pwa');
  assert.equal(bg.canContinueWhenTerminated, false);

  const work = await scheduleNativeCheckpointWork({
    taskId: 't-web',
    title: 'Checkpoint',
    note: 'Web check',
  });
  assert.equal(work.scheduled, false);
});

test('2. Mocked Android APK bridge v2 executes typed commands & discovers capabilities', async () => {
  setupMockWindow({
    isNativeAndroid: () => true,
    isBatteryOptimizationIgnored: () => true,
    isOverlayServiceRunning: () => false,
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
          id: 'accessibility.inspection',
          category: 'accessibility',
          label: 'Accessibility Service',
          supported: true,
          permissionGranted: true,
          requiresApproval: true,
          reason: 'Connected',
        },
        {
          id: 'device.brightness',
          category: 'device',
          label: 'Brightness Control',
          supported: true,
          permissionGranted: true,
          requiresApproval: false,
          reason: 'WRITE_SETTINGS granted',
        },
        {
          id: 'background.workmanager',
          category: 'background',
          label: 'WorkManager',
          supported: true,
          permissionGranted: true,
          requiresApproval: false,
          reason: 'Available',
        },
      ]),
    executeTypedCommand: (rawJson: string) => {
      const req = JSON.parse(rawJson) as { requestId: string; command: string; params?: Record<string, unknown> };
      return JSON.stringify({
        ok: true,
        verified: true,
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 2,
        durationMs: 4,
        data: { echoParams: req.params, verifiedValue: 65 },
      });
    },
  });

  const health = discoverNativeCapabilities();
  assert.equal(health.isApk, true);
  assert.equal(health.bridgeAvailable, true);
  assert.equal(health.bridgeVersion, 2);
  assert.ok(health.versionCompatible);
  assert.equal(health.sdkInt, 35);
  assert.equal(health.packageId, 'com.nexus.assistant');
  assert.equal(health.isIgnoringBatteryOptimizations, true);
  assert.equal(health.workManagerAvailable, true);

  const res = await dispatchNativeCommand<{ verifiedValue: number }>({
    command: 'device.set_brightness',
    params: { percent: 65 },
  });
  assert.equal(res.ok, true);
  assert.equal(res.verified, true);
  assert.equal(res.platform, 'android-apk');
  assert.equal(res.bridgeVersion, NATIVE_BRIDGE_MIN_VERSION);
  assert.equal(res.data?.verifiedValue, 65);
});

test('3. Parameter validation and deep-link URI scheme policy block bad inputs', async () => {
  setupMockWindow({
    isNativeAndroid: () => true,
    executeTypedCommand: () => {
      throw new Error('Should not reach native bridge when params invalid');
    },
  });

  const badBrightness = await dispatchNativeCommand({
    command: 'device.set_brightness',
    params: { percent: 150 },
  });
  assert.equal(badBrightness.ok, false);
  assert.equal(badBrightness.errorCode, 'INVALID_PARAMS');

  const badVolume = await dispatchNativeCommand({
    command: 'device.set_volume',
    params: { percent: -5 },
  });
  assert.equal(badVolume.ok, false);
  assert.equal(badVolume.errorCode, 'INVALID_PARAMS');

  for (const unsafeUrl of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'content://com.android.contacts/contacts',
  ]) {
    const blocked = await dispatchNativeCommand({
      command: 'apps.open_deep_link',
      params: { url: unsafeUrl },
    });
    assert.equal(blocked.ok, false, `Expected ${unsafeUrl} to be blocked`);
    assert.equal(blocked.errorCode, 'INVALID_PARAMS');
  }
});

test('4. Security approval gate blocks unapproved interactive commands and audits attempts', async () => {
  let calledNative = false;
  setupMockWindow({
    isNativeAndroid: () => true,
    executeTypedCommand: (rawJson: string) => {
      calledNative = true;
      const req = JSON.parse(rawJson) as { requestId: string; command: string };
      return JSON.stringify({
        ok: true,
        verified: true,
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 2,
      });
    },
  });

  const blockedTap = await dispatchNativeCommand({
    command: 'accessibility.click_text',
    params: { query: 'Send' },
  });
  assert.equal(blockedTap.ok, false);
  assert.equal(blockedTap.errorCode, 'APPROVAL_REQUIRED');
  assert.equal(calledNative, false);

  const blockedDismiss = await dispatchNativeCommand({
    command: 'notifications.dismiss',
    params: { key: '0|com.example|1|null|1000' },
  });
  assert.equal(blockedDismiss.ok, false);
  assert.equal(blockedDismiss.errorCode, 'APPROVAL_REQUIRED');
  assert.equal(calledNative, false);

  const audits = loadAuditLogs();
  assert.ok(audits.some((a) => a.actionType === 'accessibility.click_text' && a.status === 'rejected'));

  const approvedTap = await dispatchNativeCommand({
    command: 'accessibility.click_text',
    params: { query: 'Send' },
    approved: true,
  });
  assert.equal(approvedTap.ok, true);
  assert.equal(approvedTap.verified, true);
  assert.equal(calledNative, true);
});

test('5. Autonomous Agent adapter enforces permissions, cancellation & verification', async () => {
  setupMockWindow({
    isNativeAndroid: () => true,
    getBridgeMetadata: () => JSON.stringify({ bridgeVersion: 2, packageId: 'com.nexus.assistant' }),
    getNativeCapabilities: () =>
      JSON.stringify([
        {
          id: 'device.brightness',
          category: 'device',
          label: 'Brightness',
          supported: true,
          permissionGranted: false,
          requiresApproval: false,
          reason: 'WRITE_SETTINGS permission not granted.',
        },
        {
          id: 'device.torch',
          category: 'device',
          label: 'Torch',
          supported: true,
          permissionGranted: true,
          requiresApproval: false,
          reason: 'Hardware ready',
        },
      ]),
    executeTypedCommand: (rawJson: string) => {
      const req = JSON.parse(rawJson) as { requestId: string; command: string };
      // Simulate unverified result for device.set_torch if command is brightness vs torch
      return JSON.stringify({
        ok: true,
        verified: req.command !== 'device.set_torch' ? true : false,
        requestId: req.requestId,
        command: req.command,
        errorCode: req.command === 'device.set_torch' ? 'VERIFICATION_FAILED' : undefined,
        errorMessage: req.command === 'device.set_torch' ? 'Torch hardware readback did not match.' : undefined,
        bridgeVersion: 2,
      });
    },
  });

  // 5a. Missing Android permission blocked prior to execution
  const denied = await executeAuthorizedNativeAgentCommand({
    toolId: 'device.brightness',
    command: 'device.set_brightness',
    params: { percent: 50 },
    plannerContext: ANDROID_CTX,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.errorCode, 'PERMISSION_DENIED');

  // 5b. Unverified native execution is rejected (never reports success without verification)
  const unverified = await executeAuthorizedNativeAgentCommand({
    toolId: 'device.torch',
    command: 'device.set_torch',
    params: { enabled: true },
    plannerContext: ANDROID_CTX,
  });
  assert.equal(unverified.ok, false);
  assert.equal(unverified.verified, false);
  assert.equal(unverified.errorCode, 'VERIFICATION_FAILED');

  // 5c. Cancelled AbortSignal aborts cleanly
  const controller = new AbortController();
  controller.abort();
  const cancelled = await executeAuthorizedNativeAgentCommand({
    toolId: 'device.torch',
    command: 'device.set_torch',
    params: { enabled: true },
    plannerContext: ANDROID_CTX,
    signal: controller.signal,
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.errorCode, 'CANCELLED');

  // 5d. Web/PWA mode refuses unavailable native tools in PlannerContext
  setupMockWindow(undefined);
  const webDenied = await executeAuthorizedNativeAgentCommand({
    toolId: 'device.brightness',
    command: 'device.set_brightness',
    params: { percent: 50 },
    plannerContext: WEB_CTX,
  });
  assert.equal(webDenied.ok, false);
});

test('6. Legacy bridge v1 compatibility & honest hardware skill failure verification', async () => {
  let torchState = false;
  setupMockWindow({
    isNativeAndroid: () => true,
    hasTorch: () => true,
    isTorchEnabled: () => torchState,
    setTorchEnabled: (on: boolean) => {
      torchState = on;
      return true;
    },
    canWriteSettings: () => false,
    setBrightnessPercent: () => false,
    setVolumePercent: () => -1,
    setMuted: () => false,
  });

  // Fallback succeeds on legacy v1 bridge for device.set_torch
  const torchOk = await dispatchNativeCommand<{ torchOn: boolean }>({
    command: 'device.set_torch',
    params: { enabled: true },
  });
  assert.equal(torchOk.ok, true);
  assert.equal(torchOk.verified, true);
  assert.equal(torchOk.bridgeVersion, 1);
  assert.equal(torchOk.data?.torchOn, true);

  // V2-only command fails cleanly with VERSION_INCOMPATIBLE on v1 bridge
  const v2Only = await dispatchNativeCommand({ command: 'notifications.summary' });
  assert.equal(v2Only.ok, false);
  assert.equal(v2Only.errorCode, 'VERSION_INCOMPATIBLE');

  // Honest executeHardwareSkill verification: brightness & mute failure never claim success
  const brightSkill = executeHardwareSkill('brightness', 80);
  assert.equal(brightSkill.success, false);
  assert.ok(/permission|failed/i.test(brightSkill.message));

  const muteSkill = executeHardwareSkill('mute');
  assert.equal(muteSkill.success, false);
  assert.ok(/failed/i.test(muteSkill.message));
});

test('7. Sensitive content redaction scrubs OTPs, passcodes, tokens, and numeric codes', () => {
  const otp = redactSensitiveBridgeText('Your verification code is 492817 for Bank Login');
  assert.equal(otp.redacted, true);
  assert.equal(otp.text.includes('492817'), false);
  assert.ok(otp.text.includes('[REDACTED_SENSITIVE]'));

  const tok = redactSensitiveBridgeText('Use token=ghp_abc123SecretValue to sign in');
  assert.equal(tok.redacted, true);
  assert.equal(tok.text.includes('ghp_abc123SecretValue'), false);

  const benign = redactSensitiveBridgeText('Meeting moved to Room 4B at 3pm');
  assert.equal(benign.redacted, false);
  assert.equal(benign.text, 'Meeting moved to Room 4B at 3pm');
});

test('8. Native Event System delivers typed events, feeds Timeline observer, and cleans up on unsubscribe', () => {
  const env = setupMockWindow({ isNativeAndroid: () => true });
  const received: NativeEventRecord[] = [];

  const unsubEvents = subscribeTypedNativeEvents((ev) => received.push(ev));
  const unsubTimeline = attachNativeEventTimelineObserver();
  assert.equal(env.getListenerCount('nexus-native-event'), 2);

  const emit = (type: string, data: Record<string, unknown>) => {
    window.dispatchEvent(new CustomEvent('nexus-native-event', { detail: { type, data } }));
  };

  emit('app_lifecycle', { state: 'RESUMED' });
  emit('battery_changed', { batteryLevel: 82, batteryCharging: true });
  emit('connectivity_changed', { wifiConnected: true, mobileConnected: false, internetConnected: true });
  emit('permission_changed', { permissionId: 'accessibility', status: 'GRANTED' });
  emit('notification_posted', { package: 'com.Slack', title: 'Deploy ready' });
  emit('native_task_update', { taskId: 'wk-1', status: 'SUCCEEDED' });
  emit('deep_link_received', { url: 'nexus://control', host: 'control' });

  assert.equal(received.length, 7);
  assert.ok(received.some((e) => e.type === 'app_lifecycle' && e.summary.includes('RESUMED')));
  assert.ok(received.some((e) => e.type === 'battery_changed' && e.summary.includes('82%')));
  assert.ok(received.some((e) => e.type === 'permission_changed' && e.summary.includes('GRANTED')));
  assert.ok(received.some((e) => e.type === 'deep_link_received' && e.summary.includes('control')));

  const timeline = loadTimelineEvents();
  assert.ok(timeline.some((t) => t.title === 'Android: permission_changed'));
  assert.ok(timeline.some((t) => t.title === 'Android: native_task_update'));
  assert.ok(timeline.some((t) => t.title === 'Android: deep_link_received'));

  // Verify clean teardown leaves zero listeners
  unsubEvents();
  unsubTimeline();
  assert.equal(env.getListenerCount('nexus-native-event'), 0);

  emit('battery_changed', { batteryLevel: 10 });
  assert.equal(received.length, 7);
});

test('9. WorkManager scheduling & background capability honesty on APK', async () => {
  setupMockWindow({
    isNativeAndroid: () => true,
    isOverlayServiceRunning: () => false,
    isBatteryOptimizationIgnored: () => false,
    executeTypedCommand: (rawJson: string) => {
      const req = JSON.parse(rawJson) as { requestId: string; command: string; params: Record<string, unknown> };
      return JSON.stringify({
        ok: true,
        verified: true,
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 2,
        data: { workId: 'wm-uuid-1', status: 'ENQUEUED', taskId: req.params.taskId },
      });
    },
  });

  const bg = getBackgroundCapabilityStatus();
  assert.equal(bg.platform, 'android-apk');
  assert.equal(bg.canContinueWhenTerminated, false);
  assert.ok(/Doze|WorkManager/i.test(bg.osRestrictionsSummary));

  const scheduled = await scheduleNativeCheckpointWork({
    taskId: 'chk-1',
    title: 'Sync Telemetry',
    note: 'Checkpoint test',
    delaySeconds: 2,
  });
  assert.equal(scheduled.scheduled, true);
});

test('10. Physical-Device Verification Checklist covers all 9 areas, defaults PENDING, & persists cleanly', () => {
  setupMockWindow(undefined);
  resetPhysicalDeviceChecklist();

  assert.equal(DEFAULT_PHYSICAL_DEVICE_CHECKS.length, 9);
  const initial = loadPhysicalDeviceChecklist();
  assert.equal(initial.length, 9);
  assert.ok(initial.every((c) => c.status === 'PENDING_DEVICE_TEST'));

  const updated = updatePhysicalDeviceCheck('check-bridge', 'PASSED_ON_DEVICE', 'Tested on Pixel');
  const bridgeItem = updated.find((c) => c.id === 'check-bridge');
  assert.equal(bridgeItem?.status, 'PASSED_ON_DEVICE');
  assert.equal(bridgeItem?.notes, 'Tested on Pixel');

  // Other 8 remain PENDING_DEVICE_TEST
  assert.equal(updated.filter((c) => c.status === 'PENDING_DEVICE_TEST').length, 8);

  const reloaded = loadPhysicalDeviceChecklist();
  assert.equal(reloaded.find((c) => c.id === 'check-bridge')?.status, 'PASSED_ON_DEVICE');

  const reset = resetPhysicalDeviceChecklist();
  assert.ok(reset.every((c) => c.status === 'PENDING_DEVICE_TEST'));
});

test('11. Bridge v3 async execution runs non-blocking with unique monotonic requestIds and clean registry', async () => {
  const receivedRequestIds: string[] = [];
  let notifyReadyCalled = false;

  setupMockWindow({
    isNativeAndroid: () => true,
    getBridgeMetadata: () =>
      JSON.stringify({
        bridgeVersion: 3,
        asyncCommandsSupported: true,
        packageId: 'com.nexus.assistant',
      }),
    notifyJsBridgeReady: () => {
      notifyReadyCalled = true;
      return '[]';
    },
    consumePendingCommandResults: () => '[]',
    cancelTypedCommand: () => JSON.stringify({ cancelled: false, cancellable: false, notFound: true }),
    executeTypedCommandAsync: (rawJson: string) => {
      const req = JSON.parse(rawJson) as { requestId: string; command: string; params?: Record<string, unknown> };
      receivedRequestIds.push(req.requestId);
      const delayMs = req.command === 'apps.list' ? 35 : 15;
      setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('nexus-native-event', {
            detail: {
              type: 'command_result',
              data: {
                ok: true,
                verified: true,
                requestId: req.requestId,
                command: req.command,
                bridgeVersion: 3,
                durationMs: delayMs,
                data: { apps: req.command === 'apps.list' ? [{ name: 'Settings' }] : [], delayMs },
              },
            },
          })
        );
      }, delayMs);
      return JSON.stringify({
        accepted: true,
        async: true,
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 3,
        cancellableBeforeStart: true,
        cooperativeCancelSupported: true,
      });
    },
  });

  const health = discoverNativeCapabilities();
  assert.equal(health.bridgeVersion, 3);
  assert.equal(health.versionCompatible, true);

  // Dispatch two concurrent async commands; fast one resolves via non-blocking event loop
  const [resSlow, resFast] = await Promise.all([
    dispatchNativeCommand<{ apps: Array<{ name: string }> }>({ command: 'apps.list' }),
    dispatchNativeCommand<{ delayMs: number }>({ command: 'device.connectivity' }),
  ]);

  assert.equal(notifyReadyCalled, true);
  assert.equal(resSlow.ok, true);
  assert.equal(resSlow.verified, true);
  assert.equal(resSlow.bridgeVersion, 3);
  assert.equal(resFast.ok, true);
  assert.equal(resFast.bridgeVersion, 3);
  assert.equal(receivedRequestIds.length, 2);
  assert.notEqual(receivedRequestIds[0], receivedRequestIds[1]);
  assert.equal(getPendingNativeCommandCount(), 0);
});

test('12. Async timeout fires on non-blocking bridge, invokes cancelTypedCommand, and cleans pending state', async () => {
  const cancelledIds: string[] = [];
  setupMockWindow({
    isNativeAndroid: () => true,
    notifyJsBridgeReady: () => '[]',
    consumePendingCommandResults: () => '[]',
    executeTypedCommandAsync: (rawJson: string) => {
      const req = JSON.parse(rawJson) as { requestId: string; command: string };
      // Never emits completion event — simulates stalled OS binder call
      return JSON.stringify({
        accepted: true,
        async: true,
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 3,
        cancellableBeforeStart: true,
        cooperativeCancelSupported: true,
      });
    },
    cancelTypedCommand: (requestId: string) => {
      cancelledIds.push(requestId);
      return JSON.stringify({
        requestId,
        cancelled: true,
        cancellable: true,
        status: 'cancel_requested',
        message: 'Cooperative cancellation flagged for in-flight command.',
      });
    },
  });

  const res = await dispatchNativeCommand({
    requestId: 'timeout-req-1',
    command: 'device.diagnostics',
    timeoutMs: 60,
  });

  assert.equal(res.ok, false);
  assert.equal(res.verified, false);
  assert.equal(res.errorCode, 'TIMEOUT');
  assert.equal(res.cancellationOutcome, 'cancelled_cooperatively');
  assert.deepEqual(cancelledIds, ['timeout-req-1']);
  assert.equal(getPendingNativeCommandCount(), 0);
});

test('13. AbortSignal mid-flight reports honest abort_not_interruptible & duplicate requestId coalesces execution', async () => {
  let nativeCalls = 0;
  setupMockWindow({
    isNativeAndroid: () => true,
    notifyJsBridgeReady: () => '[]',
    consumePendingCommandResults: () => '[]',
    executeTypedCommandAsync: (rawJson: string) => {
      nativeCalls += 1;
      const req = JSON.parse(rawJson) as { requestId: string; command: string };
      if (req.requestId === 'dup-req-42') {
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('nexus-native-event', {
              detail: {
                type: 'command_result',
                data: {
                  ok: true,
                  verified: true,
                  requestId: req.requestId,
                  command: req.command,
                  bridgeVersion: 3,
                  durationMs: 12,
                  data: { deduplicatedTest: true },
                },
              },
            })
          );
        }, 25);
      }
      return JSON.stringify({
        accepted: true,
        async: true,
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 3,
      });
    },
    cancelTypedCommand: (requestId: string) =>
      JSON.stringify({
        requestId,
        cancelled: false,
        cancellable: false,
        status: 'abort_not_interruptible',
        message: 'Command is already executing in Android OS APIs and cannot be forcibly interrupted.',
      }),
  });

  // 13a. AbortSignal on non-interruptible command in flight
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const aborted = await dispatchNativeCommand({
    requestId: 'abort-nonint-1',
    command: 'apps.launch_package',
    params: { packageName: 'com.whatsapp' },
    timeoutMs: 2000,
    signal: controller.signal,
  });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.errorCode, 'CANCELLED');
  assert.equal(aborted.cancellationOutcome, 'abort_not_interruptible');

  // 13b. Concurrent duplicate requestId executes native side only once
  nativeCalls = 0;
  const [first, second] = await Promise.all([
    dispatchNativeCommand<{ deduplicatedTest: boolean }>({
      requestId: 'dup-req-42',
      command: 'device.connectivity',
    }),
    dispatchNativeCommand<{ deduplicatedTest: boolean }>({
      requestId: 'dup-req-42',
      command: 'device.connectivity',
    }),
  ]);
  assert.equal(nativeCalls, 1);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.deduplicated, true);
  assert.equal(getPendingNativeCommandCount(), 0);
});

test('14. Bridge v2 failures & malformed JSON return EXECUTION_FAILED instead of misclassifying as VERSION_INCOMPATIBLE', async () => {
  // 14a. executeTypedCommand throws an error
  setupMockWindow({
    isNativeAndroid: () => true,
    executeTypedCommand: () => {
      throw new Error('Binder DeadObjectException');
    },
  });
  const thrownRes = await dispatchNativeCommand({ command: 'notifications.summary' });
  assert.equal(thrownRes.ok, false);
  assert.equal(thrownRes.errorCode, 'EXECUTION_FAILED');
  assert.match(thrownRes.errorMessage ?? '', /Binder DeadObjectException/);

  // 14b. executeTypedCommand returns malformed JSON
  setupMockWindow({
    isNativeAndroid: () => true,
    executeTypedCommand: () => '{broken-json',
  });
  const badJsonRes = await dispatchNativeCommand({ command: 'notifications.summary' });
  assert.equal(badJsonRes.ok, false);
  assert.equal(badJsonRes.errorCode, 'EXECUTION_FAILED');
  assert.match(badJsonRes.errorMessage ?? '', /Malformed native JSON/i);

  // 14c. Unknown command returns UNSUPPORTED_COMMAND when reported by native bridge
  setupMockWindow({
    isNativeAndroid: () => true,
    executeTypedCommand: (rawJson: string) => {
      const req = JSON.parse(rawJson) as { requestId: string; command: string };
      return JSON.stringify({
        ok: false,
        verified: false,
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 2,
        errorCode: 'UNSUPPORTED_COMMAND',
        errorMessage: 'Unknown typed command',
      });
    },
  });
  const unknownRes = await dispatchNativeCommand({ command: 'notifications.summary' });
  assert.equal(unknownRes.ok, false);
  assert.equal(unknownRes.errorCode, 'UNSUPPORTED_COMMAND');
});

test('15. WebView pause/resume recovery drains missed command_result without stalling or double-resolving', async () => {
  let queuedResults: Array<Record<string, unknown>> = [];

  setupMockWindow({
    isNativeAndroid: () => true,
    notifyJsBridgeReady: () => '[]',
    consumePendingCommandResults: () => {
      const out = queuedResults;
      queuedResults = [];
      return JSON.stringify(out);
    },
    cancelTypedCommand: (requestId: string) =>
      JSON.stringify({ requestId, cancelled: false, cancellable: false, alreadyCompleted: true }),
    executeTypedCommandAsync: (rawJson: string) => {
      const req = JSON.parse(rawJson) as { requestId: string; command: string };
      // Simulate WebView paused: native finishes command and queues result instead of live JS event
      setTimeout(() => {
        queuedResults.push({
          ok: true,
          verified: true,
          requestId: req.requestId,
          command: req.command,
          bridgeVersion: 3,
          durationMs: 18,
          data: { recoveredAfterResume: true },
        });
        window.dispatchEvent(
          new CustomEvent('nexus-native-event', {
            detail: { type: 'app_lifecycle', data: { state: 'resumed' } },
          })
        );
      }, 20);
      return JSON.stringify({
        accepted: true,
        async: true,
        requestId: req.requestId,
        command: req.command,
        bridgeVersion: 3,
      });
    },
  });

  const recovered = await dispatchNativeCommand<{ recoveredAfterResume: boolean }>({
    requestId: 'resume-recover-1',
    command: 'device.connectivity',
    timeoutMs: 1000,
  });

  assert.equal(recovered.ok, true);
  assert.equal(recovered.verified, true);
  assert.equal(recovered.data?.recoveredAfterResume, true);
  assert.equal(queuedResults.length, 0);
  assert.equal(getPendingNativeCommandCount(), 0);
});

test('16. Overlay active-run state broadcasts cleanly & agent_emergency_stop event propagates', async () => {
  const hudUpdates: Array<{
    task: string;
    action: string;
    step: number;
    maxSteps: number;
    running: boolean;
  }> = [];

  setupMockWindow({
    isNativeAndroid: () => true,
    isOverlayRunning: () => true,
    updateOverlayAgentState: (
      task: string,
      action: string,
      step: number,
      maxSteps: number,
      running: boolean
    ) => {
      hudUpdates.push({ task, action, step, maxSteps, running });
      return true;
    },
  });

  assert.equal(isNativeOverlayRunning(), true);
  const updated = updateNativeOverlayAgentState('Check inbox', 'Reading Gmail', 2, 10, true);
  assert.equal(updated, true);
  assert.equal(hudUpdates.length, 1);
  assert.deepEqual(hudUpdates[0], {
    task: 'Check inbox',
    action: 'Reading Gmail',
    step: 2,
    maxSteps: 10,
    running: true,
  });

  const receivedEvents: Array<{ type: string; source?: unknown }> = [];
  const unsub = subscribeNativeEvents((type, data) => {
    receivedEvents.push({ type, source: data.source });
  });

  window.dispatchEvent(
    new CustomEvent('nexus-native-event', {
      detail: {
        type: 'agent_emergency_stop',
        data: { source: 'floating_overlay', timestamp: Date.now() },
      },
    })
  );
  unsub();

  assert.equal(receivedEvents.length, 1);
  assert.equal(receivedEvents[0].type, 'agent_emergency_stop');
  assert.equal(receivedEvents[0].source, 'floating_overlay');
});

async function runAll() {
  let passed = 0;
  for (const t of tests) {
    await t.run();
    passed++;
    console.log(`PASS ${passed}: ${t.name}`);
  }
  console.log(`\nNative Android Integration verification passed: ${passed}/${tests.length} tests.`);
}

runAll().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
