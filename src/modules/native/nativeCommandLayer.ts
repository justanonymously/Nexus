/**
 * NEXUS Phase 4.8 — Typed Native Android Integration Layer
 *
 * Provides typed command requests & responses, capability discovery, version
 * compatibility checks, timeout & abort protection, error normalization,
 * sensitive-content redaction, PWA fallback honesty, and security/approval checks.
 *
 * Package ID preserved: com.nexus.assistant
 */

import {
  accessibilityClickAtNative,
  canWriteNativeSettings,
  cancelRawTypedCommand,
  consumePendingNativeCommandResults,
  getNativeBridgeMetadataRaw,
  getNativeBridgeStatus,
  getNativeCapabilitiesRaw,
  getNativeDeviceIntelligenceReport,
  getNativeInstalledApps,
  getNativeProtectedScreenContext,
  getNativeVisionCapabilities,
  hasAsyncTypedCommandSupport,
  hasNativeTorch,
  invokeRawTypedCommand,
  invokeRawTypedCommandAsync,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  isNativeTorchOn,
  launchNativeAppByName,
  launchNativePackage,
  notifyNativeJsBridgeReady,
  openNativeSystemSettings,
  openNativeUrl,
  pickNativeDocument,
  pickNativeImage,
  reportBridgeError,
  setNativeBrightness,
  setNativeMute,
  setNativeTorch,
  setNativeVolumePercent,
  subscribeNativeEvents,
  type NativeEventType,
  type SystemSettingsScreen,
} from '../../core/nativeBridge';
import { recordAuditLog } from '../safety/safetyGuardrails';
import { recordTimelineEvent } from '../timeline/timelineStore';
import {
  classifyNativeVerificationStatus,
  type VerificationEvidence,
  type VerificationOutcomeState,
} from '../nmai/verificationEngine';
import {
  classifyNativeError,
  type NmaiStructuredError,
} from '../nmai/errorRecovery';
import {
  requiresActionApproval,
  resolveUnifiedAction,
  validateActionArguments,
} from '../nmai/unifiedActionRegistry';

export const NATIVE_BRIDGE_MIN_VERSION = 2;

export type NativeErrorCode =
  | 'NATIVE_UNAVAILABLE'
  | 'PERMISSION_DENIED'
  | 'UNSUPPORTED_BY_OS'
  | 'UNSUPPORTED_COMMAND'
  | 'VERIFICATION_FAILED'
  | 'VERIFICATION_UNCONFIRMED'
  | 'VERIFICATION_PENDING'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'INVALID_PARAMS'
  | 'ACTIVITY_NOT_FOUND'
  | 'APPROVAL_REQUIRED'
  | 'VERSION_INCOMPATIBLE'
  | 'EXECUTION_FAILED';

export type NativeCommandName =
  | 'device.diagnostics'
  | 'device.battery'
  | 'device.connectivity'
  | 'device.set_torch'
  | 'device.set_volume'
  | 'device.set_mute'
  | 'device.set_brightness'
  | 'device.open_settings'
  | 'accessibility.status'
  | 'accessibility.dump_screen'
  | 'accessibility.foreground_context'
  | 'accessibility.find_elements'
  | 'accessibility.click_text'
  | 'accessibility.click_id'
  | 'accessibility.click_at'
  | 'accessibility.type_text'
  | 'accessibility.scroll'
  | 'accessibility.global_action'
  | 'notifications.summary'
  | 'notifications.list'
  | 'notifications.dismiss'
  | 'notifications.trigger_action'
  | 'apps.list'
  | 'apps.launch_package'
  | 'apps.launch_name'
  | 'apps.open_deep_link'
  | 'background.schedule_work'
  | 'background.cancel_work'
  | 'background.list_work'
  | 'background.battery_optimization_status'
  | 'voice.capabilities'
  | 'voice.start_listening'
  | 'voice.stop_listening'
  | 'voice.cancel_listening'
  | 'voice.speak'
  | 'voice.stop_speaking'
  | 'vision.capabilities'
  | 'vision.pick_image'
  | 'vision.pick_document'
  | 'vision.screen_context'
  | 'camera.flash';

export interface NativeCommandRequest {
  requestId?: string;
  command: NativeCommandName;
  params?: Record<string, unknown>;
  timeoutMs?: number;
  /** Commands marked interactive/sensitive require explicit approval=true */
  approved?: boolean;
  signal?: AbortSignal;
}

export type CancellationOutcome =
  | 'cancelled_before_start'
  | 'cancelled_cooperatively'
  | 'abort_not_interruptible'
  | 'completed_before_cancel';

export interface NativeCommandResponse<T = Record<string, unknown>> {
  ok: boolean;
  verified: boolean;
  /** Explicit 5-state NMAI verification outcome (backward-compatible optional). */
  verificationStatus?: VerificationOutcomeState;
  dispatched?: boolean;
  executed?: boolean;
  verificationReason?: string;
  verificationEvidence?: VerificationEvidence | null;
  requestId: string;
  command: NativeCommandName;
  /** Canonical NMAI Stage 3 action ID resolved from the unified registry. */
  canonicalActionId?: string;
  platform: 'android-apk' | 'web-pwa';
  bridgeVersion: number;
  durationMs: number;
  errorCode?: NativeErrorCode;
  errorMessage?: string;
  /** Structured NMAI Stage 3 error payload when not verified. */
  structuredError?: NmaiStructuredError;
  data?: T;
  deduplicated?: boolean;
  cancellationOutcome?: CancellationOutcome;
}

export interface NativeCapabilityDescriptor {
  id: string;
  category: 'accessibility' | 'notifications' | 'apps' | 'device' | 'background' | 'overlay' | 'vision';
  label: string;
  supported: boolean;
  permissionGranted: boolean;
  requiresApproval: boolean;
  reason: string;
}

export interface NativeBridgeHealthSummary {
  isApk: boolean;
  bridgeAvailable: boolean;
  bridgeVersion: number;
  versionCompatible: boolean;
  packageId: string;
  sdkInt: number | null;
  androidVersion: string;
  isIgnoringBatteryOptimizations: boolean;
  workManagerAvailable: boolean;
  methodCount: number;
  capabilities: NativeCapabilityDescriptor[];
}

export interface WorkManagerTaskRecord {
  taskId: string;
  workId?: string;
  taskType: string;
  title: string;
  note?: string;
  status: 'ENQUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'BLOCKED';
  workManagerState?: string;
  delaySeconds?: number;
  requiresNetwork?: boolean;
  requiresBatteryNotLow?: boolean;
  scheduledAt?: number;
  completedAt?: number;
  error?: string;
}

export interface NativeFilteredNotification {
  key: string;
  package: string;
  category: 'email' | 'sms' | 'messaging' | 'system' | 'other';
  title: string;
  text: string;
  subText?: string;
  timestamp: number;
  id: string;
  isClearable: boolean;
  sensitiveRedacted: boolean;
  actions: string[];
}

export interface NotificationSummaryReport {
  connected: boolean;
  totalCaptured: number;
  emailCount: number;
  smsCount: number;
  redactedCount: number;
  byApp: Array<{
    packageName: string;
    category: string;
    count: number;
    latestTitle: string;
    latestTimestamp: number;
  }>;
}

export interface NativeEventRecord {
  id: string;
  type: NativeEventType;
  timestamp: number;
  summary: string;
  data: Record<string, unknown>;
}

const COMMANDS_REQUIRING_APPROVAL = new Set<NativeCommandName>([
  'accessibility.click_text',
  'accessibility.click_id',
  'accessibility.click_at',
  'accessibility.type_text',
  'accessibility.scroll',
  'accessibility.global_action',
  'notifications.dismiss',
  'notifications.trigger_action',
]);

const SENSITIVE_PATTERN = /\b(?:otp|verification\s+code|passcode|pin|password|token|secret|cvv)\b[^\n]{0,36}|\b\d{6,8}\b/gi;

export function redactSensitiveBridgeText(input: string): { text: string; redacted: boolean } {
  if (!input) return { text: '', redacted: false };
  let redacted = false;
  const text = input.replace(SENSITIVE_PATTERN, () => {
    redacted = true;
    return '[REDACTED_SENSITIVE]';
  });
  return { text, redacted };
}

export function discoverNativeCapabilities(): NativeBridgeHealthSummary {
  const status = getNativeBridgeStatus();
  const isApk = isNativeAndroidApk();
  if (!isApk || !status.available) {
    return {
      isApk,
      bridgeAvailable: false,
      bridgeVersion: 0,
      versionCompatible: false,
      packageId: 'com.nexus.assistant',
      sdkInt: null,
      androidVersion: 'Web / PWA Environment',
      isIgnoringBatteryOptimizations: false,
      workManagerAvailable: false,
      methodCount: status.methodCount,
      capabilities: [
        {
          id: 'accessibility.inspection',
          category: 'accessibility',
          label: 'Screen Structure Inspection & Interactive Control',
          supported: false,
          permissionGranted: false,
          requiresApproval: true,
          reason: 'Requires Android APK (com.nexus.assistant) with Accessibility Service enabled.',
        },
        {
          id: 'notifications.listener',
          category: 'notifications',
          label: 'Notification Summaries & History',
          supported: false,
          permissionGranted: false,
          requiresApproval: true,
          reason: 'Android NotificationListenerService is unavailable in Web/PWA browsers.',
        },
        {
          id: 'apps.integration',
          category: 'apps',
          label: 'Installed App Discovery & Intent Launching',
          supported: false,
          permissionGranted: false,
          requiresApproval: false,
          reason: 'Android package launching requires the installed APK.',
        },
        {
          id: 'device.controls',
          category: 'device',
          label: 'Torch, Brightness & Volume Controls',
          supported: false,
          permissionGranted: false,
          requiresApproval: false,
          reason: 'Hardware controls require Android native APIs.',
        },
        {
          id: 'background.workmanager',
          category: 'background',
          label: 'WorkManager Deferrable Tasks',
          supported: false,
          permissionGranted: false,
          requiresApproval: false,
          reason: 'PWA/Browser execution uses checkpoint recovery rather than Android WorkManager.',
        },
      ],
    };
  }

  const meta = getNativeBridgeMetadataRaw();
  const bridgeVersion = typeof meta?.bridgeVersion === 'number' ? meta.bridgeVersion : 1;
  const rawCaps = getNativeCapabilitiesRaw();

  const capabilities: NativeCapabilityDescriptor[] = rawCaps.map((c) => ({
    id: String(c.id ?? 'unknown'),
    category: (c.category as NativeCapabilityDescriptor['category']) ?? 'device',
    label: String(c.label ?? 'Native Capability'),
    supported: Boolean(c.supported),
    permissionGranted: Boolean(c.permissionGranted),
    requiresApproval: Boolean(c.requiresApproval),
    reason: String(c.reason ?? ''),
  }));

  return {
    isApk: true,
    bridgeAvailable: true,
    bridgeVersion,
    versionCompatible: bridgeVersion >= NATIVE_BRIDGE_MIN_VERSION,
    packageId: String(meta?.packageId ?? 'com.nexus.assistant'),
    sdkInt: typeof meta?.sdkInt === 'number' ? meta.sdkInt : null,
    androidVersion: String(meta?.androidVersion ?? 'Android'),
    isIgnoringBatteryOptimizations: Boolean(meta?.isIgnoringBatteryOptimizations),
    workManagerAvailable: Boolean(meta?.workManagerAvailable),
    methodCount: status.methodCount,
    capabilities,
  };
}

function validateCommandParams(
  command: NativeCommandName,
  params: Record<string, unknown>
): string | null {
  const unified = resolveUnifiedAction(command);
  if (unified) {
    const check = validateActionArguments(unified, params);
    if (!check.valid) return check.errorMessage;
  }
  switch (command) {
    case 'device.set_volume':
      if (params.percent !== undefined) {
        const p = Number(params.percent);
        if (Number.isNaN(p) || p < 0 || p > 100) return 'Volume percent must be 0..100.';
      }
      return null;
    case 'device.set_brightness': {
      const p = Number(params.percent);
      if (Number.isNaN(p) || p < 1 || p > 100) return 'Brightness percent must be 1..100.';
      return null;
    }
    case 'accessibility.click_text':
      if (typeof params.query !== 'string' || !params.query.trim()) {
        return 'accessibility.click_text requires a non-empty query.';
      }
      return null;
    case 'accessibility.click_id':
      if (typeof params.viewId !== 'string' || !params.viewId.trim()) {
        return 'accessibility.click_id requires a non-empty viewId.';
      }
      return null;
    case 'accessibility.click_at': {
      const x = Number(params.x);
      const y = Number(params.y);
      if (typeof params.x !== 'number' || typeof params.y !== 'number' || Number.isNaN(x) || Number.isNaN(y)) {
        return 'accessibility.click_at requires numeric x and y coordinates.';
      }
      return null;
    }
    case 'accessibility.type_text':
      if (typeof params.text !== 'string') {
        return 'accessibility.type_text requires string text.';
      }
      return null;
    case 'apps.launch_package':
      if (typeof params.packageName !== 'string' || !params.packageName.trim()) {
        return 'apps.launch_package requires packageName.';
      }
      return null;
    case 'apps.launch_name':
      if (typeof params.query !== 'string' || !params.query.trim()) {
        return 'apps.launch_name requires query.';
      }
      return null;
    case 'apps.open_deep_link': {
      const url = typeof params.url === 'string' ? params.url.trim() : '';
      if (!url) return 'apps.open_deep_link requires url.';
      if (/^(javascript|data|file|content):/i.test(url)) {
        return 'Unsafe URI scheme blocked by bridge security policy.';
      }
      return null;
    }
    case 'notifications.dismiss':
    case 'notifications.trigger_action':
      if (typeof params.key !== 'string' || !params.key.trim()) {
        return `${command} requires notification key.`;
      }
      return null;
    case 'background.cancel_work':
      if (typeof params.taskId !== 'string' || !params.taskId.trim()) {
        return 'background.cancel_work requires taskId.';
      }
      return null;
    default:
      return null;
  }
}

function tryLegacyFallback<T>(
  command: NativeCommandName,
  params: Record<string, unknown>,
  requestId: string,
  startedMs: number
): NativeCommandResponse<T> | null {
  switch (command) {
    case 'device.diagnostics': {
      const report = getNativeDeviceIntelligenceReport();
      const ok = Boolean(report);
      return {
        ok,
        verified: ok,
        verificationStatus: ok ? 'verified' : 'failed',
        dispatched: true,
        executed: ok,
        verificationReason: ok
          ? 'Live device diagnostics report returned by native bridge.'
          : 'Device intelligence report unavailable.',
        verificationEvidence: ok
          ? {
              predicateKind: 'none',
              source: 'hardware-readback',
              observedValue: 'report-present',
              expectedValue: 'report-present',
              capturedAt: new Date().toISOString(),
              attempts: 1,
              elapsedMs: Date.now() - startedMs,
              note: 'Live device diagnostics report readback snapshot.',
            }
          : null,
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'EXECUTION_FAILED',
        errorMessage: ok ? undefined : 'Device intelligence report unavailable.',
        data: (report ?? undefined) as T | undefined,
      };
    }
    case 'device.set_torch': {
      if (!hasNativeTorch()) {
        return {
          ok: false,
          verified: false,
          requestId,
          command,
          platform: 'android-apk',
          bridgeVersion: 1,
          durationMs: Date.now() - startedMs,
          errorCode: 'UNSUPPORTED_BY_OS',
          errorMessage: 'Camera flash hardware unavailable.',
        };
      }
      const target =
        typeof params.enabled === 'boolean' ? params.enabled : !isNativeTorchOn();
      const ok = setNativeTorch(target);
      const actualTorch = isNativeTorchOn();
      const matched = ok && actualTorch === target;
      return {
        ok: matched,
        verified: matched,
        verificationStatus: matched ? 'verified' : 'failed',
        dispatched: true,
        executed: ok,
        verificationReason: matched
          ? `Torch state readback verified as ${actualTorch ? 'ON' : 'OFF'}.`
          : `Torch state readback mismatch: expected ${target}, observed ${actualTorch}.`,
        verificationEvidence: {
          predicateKind: 'torch_state',
          source: 'hardware-readback',
          observedValue: actualTorch,
          expectedValue: target,
          capturedAt: new Date().toISOString(),
          attempts: 1,
          elapsedMs: Date.now() - startedMs,
        },
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: matched ? undefined : 'VERIFICATION_FAILED',
        data: ({ torchOn: actualTorch } as unknown) as T,
      };
    }
    case 'device.set_volume': {
      const stream = (params.stream as 'media' | 'ring' | 'alarm' | 'notification' | 'call') ?? 'media';
      const pct = Number(params.percent ?? 50);
      const actual = setNativeVolumePercent(stream, pct);
      const validRange = actual >= 0 && actual <= 100;
      const matched = validRange && Math.abs(actual - pct) <= 8;
      return {
        ok: matched,
        verified: matched,
        verificationStatus: matched ? 'verified' : 'failed',
        dispatched: true,
        executed: validRange,
        verificationReason: matched
          ? `Volume (${stream}) readback verified at ${actual}% (target ${pct}% ±8%).`
          : `Volume (${stream}) readback mismatch: observed ${actual}%, expected ${pct}% (±8%).`,
        verificationEvidence: {
          predicateKind: 'volume_range',
          source: 'hardware-readback',
          observedValue: actual,
          expectedValue: pct,
          capturedAt: new Date().toISOString(),
          attempts: 1,
          elapsedMs: Date.now() - startedMs,
        },
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: matched ? undefined : 'VERIFICATION_FAILED',
        data: ({ stream, percent: actual } as unknown) as T,
      };
    }
    case 'device.set_mute': {
      const muted = Boolean(params.muted ?? true);
      const ok = setNativeMute(muted);
      return {
        ok,
        verified: false,
        verificationStatus: ok ? 'unconfirmed' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? 'Mute command executed on legacy bridge; no independent mute readback available.'
          : 'Mute call failed.',
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'EXECUTION_FAILED',
      };
    }
    case 'device.set_brightness': {
      if (!canWriteNativeSettings()) {
        return {
          ok: false,
          verified: false,
          verificationStatus: 'failed',
          dispatched: false,
          executed: false,
          verificationReason: 'Modify System Settings (WRITE_SETTINGS) is not granted.',
          requestId,
          command,
          platform: 'android-apk',
          bridgeVersion: 1,
          durationMs: Date.now() - startedMs,
          errorCode: 'PERMISSION_DENIED',
          errorMessage: 'Modify System Settings (WRITE_SETTINGS) is not granted.',
        };
      }
      const pct = Number(params.percent ?? 50);
      const ok = setNativeBrightness(pct);
      return {
        ok,
        verified: false,
        verificationStatus: ok ? 'unconfirmed' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? 'Brightness write executed on legacy v1 bridge without readback verification.'
          : 'Brightness write returned false.',
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'VERIFICATION_FAILED',
      };
    }
    case 'device.open_settings': {
      const screen = (params.screen as SystemSettingsScreen) ?? 'settings';
      const ok = openNativeSystemSettings(screen);
      return {
        ok,
        verified: false,
        verificationStatus: ok ? 'dispatched' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? `Settings intent (${screen}) dispatched; foreground arrival not yet verified.`
          : `Unable to open settings screen: ${screen}.`,
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'ACTIVITY_NOT_FOUND',
      };
    }
    case 'apps.list': {
      const apps = getNativeInstalledApps();
      return {
        ok: true,
        verified: true,
        verificationStatus: 'verified',
        dispatched: true,
        executed: true,
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        data: ({ apps, count: apps.length } as unknown) as T,
      };
    }
    case 'apps.launch_package': {
      const pkg = String(params.packageName ?? '');
      const ok = launchNativePackage(pkg);
      return {
        ok,
        verified: false,
        verificationStatus: ok ? 'dispatched' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? `Launcher intent dispatched for ${pkg}; foreground arrival not yet verified.`
          : `Package ${pkg} could not be launched.`,
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'ACTIVITY_NOT_FOUND',
      };
    }
    case 'apps.launch_name': {
      const q = String(params.query ?? '');
      const launchedName = launchNativeAppByName(q);
      const ok = Boolean(launchedName);
      return {
        ok,
        verified: false,
        verificationStatus: ok ? 'dispatched' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? `Launcher intent dispatched for "${launchedName}"; foreground arrival not yet verified.`
          : `No matching launchable app for "${q}".`,
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'ACTIVITY_NOT_FOUND',
        data: ({ launchedName } as unknown) as T,
      };
    }
    case 'apps.open_deep_link': {
      const url = String(params.url ?? '');
      const ok = openNativeUrl(url);
      return {
        ok,
        verified: false,
        verificationStatus: ok ? 'dispatched' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? 'Deep-link intent dispatched; handler UI arrival not yet verified.'
          : 'No handler found for deep link.',
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'ACTIVITY_NOT_FOUND',
      };
    }
    case 'vision.capabilities': {
      const caps = getNativeVisionCapabilities();
      const ok = Boolean(caps);
      return {
        ok,
        verified: ok,
        verificationStatus: ok ? 'verified' : 'unconfirmed',
        dispatched: true,
        executed: ok,
        verificationReason: ok
          ? 'Native vision capabilities descriptor read successfully.'
          : 'Vision capabilities descriptor was empty.',
        verificationEvidence: ok
          ? {
              predicateKind: 'none',
              source: 'hardware-readback',
              observedValue: 'capabilities-present',
              expectedValue: 'capabilities-present',
              capturedAt: new Date().toISOString(),
              attempts: 1,
              elapsedMs: Date.now() - startedMs,
              note: 'Native vision capabilities readback snapshot.',
            }
          : null,
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        data: (caps as unknown) as T,
      };
    }
    case 'vision.pick_image': {
      const ok = pickNativeImage();
      return {
        ok,
        verified: false,
        verificationStatus: ok ? 'dispatched' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? 'Image picker activity dispatched; user file selection is not yet confirmed.'
          : 'Image picker could not be launched.',
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'EXECUTION_FAILED',
      };
    }
    case 'vision.pick_document': {
      const ok = pickNativeDocument();
      return {
        ok,
        verified: false,
        verificationStatus: ok ? 'dispatched' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? 'Document picker activity dispatched; user file selection is not yet confirmed.'
          : 'Document picker could not be launched.',
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'EXECUTION_FAILED',
      };
    }
    case 'vision.screen_context': {
      const screenCtx = getNativeProtectedScreenContext();
      const ok = Boolean(screenCtx && screenCtx.ok !== false);
      return {
        ok,
        verified: ok,
        verificationStatus: ok ? 'verified' : 'failed',
        dispatched: true,
        executed: ok,
        verificationReason: ok
          ? 'Protected screen context snapshot retrieved.'
          : 'Protected screen context unavailable or permission denied.',
        verificationEvidence: ok
          ? {
              predicateKind: 'none',
              source: 'accessibility-service',
              observedValue: 'screen-context-present',
              expectedValue: 'screen-context-present',
              capturedAt: new Date().toISOString(),
              attempts: 1,
              elapsedMs: Date.now() - startedMs,
              note: 'Protected screen context snapshot retrieved.',
            }
          : null,
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'PERMISSION_DENIED',
        data: (screenCtx as unknown) as T,
      };
    }
    case 'accessibility.click_at': {
      const x = Number(params.x ?? 0);
      const y = Number(params.y ?? 0);
      const ok = accessibilityClickAtNative(x, y);
      return {
        ok,
        verified: ok,
        verificationStatus: ok ? 'dispatched' : 'failed',
        dispatched: ok,
        executed: ok,
        verificationReason: ok
          ? `Click at coordinates (${x}, ${y}) dispatched.`
          : 'Click at coordinates failed or requires Accessibility Service.',
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: ok ? undefined : 'EXECUTION_FAILED',
      };
    }
    case 'camera.flash': {
      if (!hasNativeTorch()) {
        return {
          ok: false,
          verified: false,
          verificationStatus: 'failed',
          dispatched: false,
          executed: false,
          verificationReason: 'Camera flash hardware unavailable.',
          requestId,
          command,
          platform: 'android-apk',
          bridgeVersion: 1,
          durationMs: Date.now() - startedMs,
          errorCode: 'UNSUPPORTED_BY_OS',
          errorMessage: 'Camera flash hardware unavailable.',
        };
      }
      const nextState = typeof params.enabled === 'boolean' ? params.enabled : !isNativeTorchOn();
      const ok = setNativeTorch(nextState);
      const actualTorch = isNativeTorchOn();
      const matched = ok && actualTorch === nextState;
      return {
        ok: matched,
        verified: matched,
        verificationStatus: matched ? 'verified' : 'failed',
        dispatched: true,
        executed: ok,
        verificationReason: matched
          ? `Torch state readback verified as ${actualTorch ? 'ON' : 'OFF'} (alias camera.flash -> device.torch.set).`
          : `Torch state readback mismatch: expected ${nextState}, observed ${actualTorch}.`,
        verificationEvidence: {
          predicateKind: 'torch_state',
          source: 'hardware-readback',
          observedValue: actualTorch,
          expectedValue: nextState,
          capturedAt: new Date().toISOString(),
          attempts: 1,
          elapsedMs: Date.now() - startedMs,
        },
        requestId,
        command,
        platform: 'android-apk',
        bridgeVersion: 1,
        durationMs: Date.now() - startedMs,
        errorCode: matched ? undefined : 'VERIFICATION_FAILED',
        data: ({ torchEnabled: actualTorch, torchOn: actualTorch } as unknown) as T,
      };
    }
    default:
      return null;
  }
}

interface PendingAsyncEntry {
  requestId: string;
  command: NativeCommandName;
  startedMs: number;
  settled: boolean;
  timerId?: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  abortHandler?: () => void;
  resolve: (response: NativeCommandResponse<Record<string, unknown>>) => void;
}

let requestSequence = 0;
const pendingAsyncCommands = new Map<string, PendingAsyncEntry>();
const inFlightCommandPromises = new Map<string, Promise<NativeCommandResponse<unknown>>>();
let boundWindowRef: unknown = null;
let unsubscribeBridgeResults: (() => void) | null = null;
let cleanupLifecycleDrains: (() => void) | null = null;

function generateUniqueRequestId(): string {
  requestSequence += 1;
  return `ncmd-${Date.now()}-${requestSequence}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeNativeResultPayload<T = Record<string, unknown>>(
  raw: Record<string, unknown>,
  requestId: string,
  command: NativeCommandName,
  startedMs: number,
  defaultVersion = 2
): NativeCommandResponse<T> {
  const outcome =
    typeof raw.cancellationOutcome === 'string'
      ? (raw.cancellationOutcome as CancellationOutcome)
      : undefined;
  const ok = Boolean(raw.ok);
  const verified = Boolean(raw.verified);
  const dispatched = typeof raw.dispatched === 'boolean' ? raw.dispatched : undefined;
  const executed = typeof raw.executed === 'boolean' ? raw.executed : undefined;
  const errorCode =
    typeof raw.errorCode === 'string' ? (raw.errorCode as NativeErrorCode) : undefined;
  const rawStatus =
    typeof raw.verificationStatus === 'string'
      ? (raw.verificationStatus as VerificationOutcomeState)
      : undefined;
  const verificationStatus = classifyNativeVerificationStatus({
    ok,
    verified,
    dispatched,
    executed,
    verificationStatus: rawStatus,
    errorCode,
  });
  const verificationReason =
    typeof raw.verificationReason === 'string' ? raw.verificationReason : undefined;
  const verificationEvidence =
    raw.verificationEvidence && typeof raw.verificationEvidence === 'object'
      ? (raw.verificationEvidence as VerificationEvidence)
      : null;

  return {
    ok,
    verified: verificationStatus === 'verified',
    verificationStatus,
    dispatched,
    executed,
    verificationReason,
    verificationEvidence,
    requestId,
    command: (typeof raw.command === 'string' && raw.command ? raw.command : command) as NativeCommandName,
    platform: 'android-apk',
    bridgeVersion: typeof raw.bridgeVersion === 'number' ? raw.bridgeVersion : defaultVersion,
    durationMs: typeof raw.durationMs === 'number' ? raw.durationMs : Date.now() - startedMs,
    errorCode,
    errorMessage: typeof raw.errorMessage === 'string' ? raw.errorMessage : undefined,
    data: raw.data as T | undefined,
    cancellationOutcome: outcome,
  };
}

function cleanupPendingEntry(entry: PendingAsyncEntry): void {
  if (entry.timerId !== undefined) {
    clearTimeout(entry.timerId);
    entry.timerId = undefined;
  }
  if (entry.abortHandler && entry.signal) {
    entry.signal.removeEventListener('abort', entry.abortHandler);
    entry.abortHandler = undefined;
  }
  pendingAsyncCommands.delete(entry.requestId);
}

function handleIncomingCommandResultPayload(payload: Record<string, unknown>): void {
  const requestId = typeof payload.requestId === 'string' ? payload.requestId.trim() : '';
  if (!requestId) return;
  const entry = pendingAsyncCommands.get(requestId);
  if (!entry || entry.settled) return;
  entry.settled = true;
  cleanupPendingEntry(entry);
  entry.resolve(normalizeNativeResultPayload(payload, requestId, entry.command, entry.startedMs, 3));
}

export function drainPendingNativeCommandResults(): void {
  const buffered = consumePendingNativeCommandResults();
  for (const item of buffered) {
    handleIncomingCommandResultPayload(item);
  }
}

export function ensureNativeCommandBridgeInitialized(): void {
  if (typeof window === 'undefined') return;
  if (boundWindowRef === window && unsubscribeBridgeResults) {
    return;
  }
  unsubscribeBridgeResults?.();
  unsubscribeBridgeResults = null;
  cleanupLifecycleDrains?.();
  cleanupLifecycleDrains = null;

  boundWindowRef = window;
  unsubscribeBridgeResults = subscribeNativeEvents((eventType, data) => {
    if (eventType === 'command_result') {
      handleIncomingCommandResultPayload(data);
    } else if (eventType === 'app_lifecycle') {
      const state = typeof data.state === 'string' ? data.state : '';
      if (state === 'resumed' || state === 'foreground') {
        drainPendingNativeCommandResults();
      }
    }
  });

  const onResumeDrain = () => {
    drainPendingNativeCommandResults();
  };
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('focus', onResumeDrain);
  }
  const doc = typeof document !== 'undefined' ? document : null;
  const onVisibility = () => {
    if (doc && doc.visibilityState === 'visible') {
      drainPendingNativeCommandResults();
    }
  };
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', onVisibility);
  }

  cleanupLifecycleDrains = () => {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('focus', onResumeDrain);
    }
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', onVisibility);
    }
  };

  const queuedOnBoot = notifyNativeJsBridgeReady();
  for (const item of queuedOnBoot) {
    handleIncomingCommandResultPayload(item);
  }
}

export function getPendingNativeCommandCount(): number {
  return pendingAsyncCommands.size;
}

export function resetNativeCommandBridgeForTests(): void {
  for (const entry of pendingAsyncCommands.values()) {
    entry.settled = true;
    cleanupPendingEntry(entry);
  }
  pendingAsyncCommands.clear();
  inFlightCommandPromises.clear();
  unsubscribeBridgeResults?.();
  unsubscribeBridgeResults = null;
  cleanupLifecycleDrains?.();
  cleanupLifecycleDrains = null;
  boundWindowRef = null;
}

/**
 * Unified typed native command dispatcher with unique request IDs, non-blocking
 * async native execution (Bridge v3), duplicate execution protection, explicit
 * cancellation/timeout handling, error separation, and local audit logging.
 */
export async function dispatchNativeCommand<T = Record<string, unknown>>(
  request: NativeCommandRequest
): Promise<NativeCommandResponse<T>> {
  const startedMs = Date.now();
  const explicitRequestId = request.requestId?.trim();
  const requestId = explicitRequestId || generateUniqueRequestId();
  const params = request.params ?? {};

  const unifiedDef = resolveUnifiedAction(request.command);
  const canonicalActionId = unifiedDef?.canonicalActionId;
  const attachError = (resp: NativeCommandResponse<T>): NativeCommandResponse<T> => {
    const withCanonical: NativeCommandResponse<T> = {
      ...resp,
      canonicalActionId,
    };
    if (!withCanonical.ok || !withCanonical.verified) {
      withCanonical.structuredError = classifyNativeError({
        legacyErrorCode: withCanonical.errorCode,
        message: withCanonical.errorMessage ?? withCanonical.verificationReason,
        verificationStatus: withCanonical.verificationStatus,
        requestId,
        actionId: canonicalActionId ?? request.command,
        safety: unifiedDef
          ? {
              actionId: unifiedDef.canonicalActionId,
              retryable: unifiedDef.retryable,
              destructive: unifiedDef.destructive,
              requiresApproval: unifiedDef.requiresApproval,
              cancellable: unifiedDef.cancellable,
            }
          : undefined,
      });
    }
    return withCanonical;
  };

  if (request.signal?.aborted) {
    return attachError({
      ok: false,
      verified: false,
      verificationStatus: 'failed',
      requestId,
      command: request.command,
      platform: isNativeAndroidApk() ? 'android-apk' : 'web-pwa',
      bridgeVersion: 0,
      durationMs: 0,
      errorCode: 'CANCELLED',
      errorMessage: 'Native command aborted prior to execution.',
      cancellationOutcome: 'cancelled_before_start',
    });
  }

  const paramError = validateCommandParams(request.command, params);
  if (paramError) {
    return attachError({
      ok: false,
      verified: false,
      verificationStatus: 'failed',
      requestId,
      command: request.command,
      platform: isNativeAndroidApk() ? 'android-apk' : 'web-pwa',
      bridgeVersion: 0,
      durationMs: Date.now() - startedMs,
      errorCode: 'INVALID_PARAMS',
      errorMessage: paramError,
    });
  }

  if (
    (COMMANDS_REQUIRING_APPROVAL.has(request.command) || requiresActionApproval(request.command)) &&
    request.approved !== true
  ) {
    recordAuditLog({
      actionType: request.command,
      title: `Blocked unapproved native command: ${request.command}`,
      target: requestId,
      status: 'rejected',
      executedBy: 'agent',
    });
    return attachError({
      ok: false,
      verified: false,
      verificationStatus: 'failed',
      requestId,
      command: request.command,
      platform: isNativeAndroidApk() ? 'android-apk' : 'web-pwa',
      bridgeVersion: 0,
      durationMs: Date.now() - startedMs,
      errorCode: 'APPROVAL_REQUIRED',
      errorMessage: `Command "${request.command}" modifies device/app UI or notifications and requires explicit user approval.`,
    });
  }

  if (!isNativeAndroidApk()) {
    return attachError({
      ok: false,
      verified: false,
      verificationStatus: 'failed',
      requestId,
      command: request.command,
      platform: 'web-pwa',
      bridgeVersion: 0,
      durationMs: Date.now() - startedMs,
      errorCode: 'NATIVE_UNAVAILABLE',
      errorMessage: `Native Android command "${request.command}" is unavailable in Web/PWA mode (requires APK com.nexus.assistant).`,
    });
  }

  // Protect against concurrent duplicate execution for the same explicit requestId
  if (explicitRequestId) {
    const existingFlight = inFlightCommandPromises.get(explicitRequestId);
    if (existingFlight) {
      const existingResult = (await existingFlight) as NativeCommandResponse<T>;
      return {
        ...existingResult,
        deduplicated: true,
      };
    }
  }

  const timeoutMs = Math.max(50, Math.min(30_000, request.timeoutMs ?? 6000));
  const payloadJson = JSON.stringify({
    requestId,
    command: request.command,
    params,
  });

  const runPromise = (async (): Promise<NativeCommandResponse<T>> => {
    let result: NativeCommandResponse<T>;

    if (hasAsyncTypedCommandSupport()) {
      ensureNativeCommandBridgeInitialized();
      result = await new Promise<NativeCommandResponse<T>>((resolve) => {
        const entry: PendingAsyncEntry = {
          requestId,
          command: request.command,
          startedMs,
          settled: false,
          signal: request.signal,
          resolve: (res) => resolve(res as NativeCommandResponse<T>),
        };
        pendingAsyncCommands.set(requestId, entry);

        entry.timerId = setTimeout(() => {
          // Attempt one last drain in case result arrived while WebView JS was paused
          drainPendingNativeCommandResults();
          if (entry.settled) return;
          entry.settled = true;
          cleanupPendingEntry(entry);
          const cancelAck = cancelRawTypedCommand(requestId);
          resolve({
            ok: false,
            verified: false,
            requestId,
            command: request.command,
            platform: 'android-apk',
            bridgeVersion: 3,
            durationMs: Date.now() - startedMs,
            errorCode: 'TIMEOUT',
            errorMessage: `Native command "${request.command}" timed out after ${timeoutMs}ms.`,
            cancellationOutcome:
              cancelAck.status === 'cancelled_before_start'
                ? 'cancelled_before_start'
                : cancelAck.cancellable
                  ? 'cancelled_cooperatively'
                  : 'abort_not_interruptible',
          });
        }, timeoutMs);

        if (request.signal) {
          entry.abortHandler = () => {
            if (entry.settled) return;
            entry.settled = true;
            cleanupPendingEntry(entry);
            const cancelAck = cancelRawTypedCommand(requestId);
            resolve({
              ok: false,
              verified: false,
              requestId,
              command: request.command,
              platform: 'android-apk',
              bridgeVersion: 3,
              durationMs: Date.now() - startedMs,
              errorCode: 'CANCELLED',
              errorMessage: cancelAck.message
                ? `Native command "${request.command}" cancelled (${cancelAck.message}).`
                : `Native command "${request.command}" cancelled.`,
              cancellationOutcome:
                cancelAck.status === 'cancelled_before_start'
                  ? 'cancelled_before_start'
                  : cancelAck.cancellable
                    ? 'cancelled_cooperatively'
                    : 'abort_not_interruptible',
            });
          };
          request.signal.addEventListener('abort', entry.abortHandler, { once: true });
        }

        const asyncInvoke = invokeRawTypedCommandAsync(payloadJson);
        if (asyncInvoke.status === 'error') {
          if (!entry.settled) {
            entry.settled = true;
            cleanupPendingEntry(entry);
            resolve({
              ok: false,
              verified: false,
              requestId,
              command: request.command,
              platform: 'android-apk',
              bridgeVersion: 3,
              durationMs: Date.now() - startedMs,
              errorCode: 'EXECUTION_FAILED',
              errorMessage: asyncInvoke.message,
            });
          }
          return;
        }

        if (asyncInvoke.status === 'ack') {
          const ack = asyncInvoke.ack;
          if (ack.accepted === false) {
            if (!entry.settled) {
              entry.settled = true;
              cleanupPendingEntry(entry);
              resolve({
                ok: false,
                verified: false,
                requestId,
                command: request.command,
                platform: 'android-apk',
                bridgeVersion: typeof ack.bridgeVersion === 'number' ? ack.bridgeVersion : 3,
                durationMs: Date.now() - startedMs,
                errorCode: (ack.errorCode as NativeErrorCode) ?? 'EXECUTION_FAILED',
                errorMessage: ack.errorMessage ?? `Native command "${request.command}" rejected.`,
              });
            }
            return;
          }
          if (ack.duplicate && ack.status === 'ALREADY_COMPLETED' && ack.result) {
            if (!entry.settled) {
              entry.settled = true;
              cleanupPendingEntry(entry);
              const normalized = normalizeNativeResultPayload<T>(
                ack.result,
                requestId,
                request.command,
                startedMs,
                3
              );
              resolve({
                ...normalized,
                deduplicated: true,
              });
            }
          }
        }
      });
    } else {
      // Bridge v2 synchronous or Bridge v1 legacy invocation
      const syncInvoke = invokeRawTypedCommand(payloadJson);
      if (syncInvoke.status === 'ok') {
        try {
          const parsed = JSON.parse(syncInvoke.raw) as Record<string, unknown>;
          if (!parsed || typeof parsed !== 'object') {
            result = {
              ok: false,
              verified: false,
              requestId,
              command: request.command,
              platform: 'android-apk',
              bridgeVersion: 2,
              durationMs: Date.now() - startedMs,
              errorCode: 'EXECUTION_FAILED',
              errorMessage: 'Native executeTypedCommand returned a non-object JSON payload.',
            };
          } else {
            result = normalizeNativeResultPayload<T>(parsed, requestId, request.command, startedMs, 2);
          }
        } catch (parseErr) {
          reportBridgeError(request.command, parseErr);
          result = {
            ok: false,
            verified: false,
            requestId,
            command: request.command,
            platform: 'android-apk',
            bridgeVersion: 2,
            durationMs: Date.now() - startedMs,
            errorCode: 'EXECUTION_FAILED',
            errorMessage:
              parseErr instanceof Error
                ? `Malformed native JSON response: ${parseErr.message}`
                : 'Malformed JSON response from native bridge.',
          };
        }
      } else if (syncInvoke.status === 'error') {
        // Explicit v2 native error: NEVER misclassify as VERSION_INCOMPATIBLE
        result = {
          ok: false,
          verified: false,
          requestId,
          command: request.command,
          platform: 'android-apk',
          bridgeVersion: 2,
          durationMs: Date.now() - startedMs,
          errorCode: 'EXECUTION_FAILED',
          errorMessage: syncInvoke.message,
        };
      } else {
        // True Legacy v1 bridge (neither executeTypedCommandAsync nor executeTypedCommand exists)
        const legacy = tryLegacyFallback<T>(request.command, params, requestId, startedMs);
        result =
          legacy ??
          ({
            ok: false,
            verified: false,
            requestId,
            command: request.command,
            platform: 'android-apk',
            bridgeVersion: 1,
            durationMs: Date.now() - startedMs,
            errorCode: 'VERSION_INCOMPATIBLE',
            errorMessage: `Command "${request.command}" requires Android bridge v${NATIVE_BRIDGE_MIN_VERSION}+.`,
          } as NativeCommandResponse<T>);
      }
    }

    const enrichedResult = attachError(result);
    recordAuditLog({
      actionType: request.command,
      title: `Native command: ${request.command}`,
      target: requestId,
      status: enrichedResult.ok && enrichedResult.verified ? 'executed' : 'failed',
      executedBy: 'agent',
    });
    return enrichedResult;
  })();

  inFlightCommandPromises.set(requestId, runPromise as Promise<NativeCommandResponse<unknown>>);
  try {
    return await runPromise;
  } finally {
    inFlightCommandPromises.delete(requestId);
  }
}

export function subscribeTypedNativeEvents(
  handler: (event: NativeEventRecord) => void
): () => void {
  return subscribeNativeEvents((rawType, data) => {
    const eventType = rawType as NativeEventType;
    const summary = buildEventSummary(eventType, data);
    handler({
      id: `nev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type: eventType,
      timestamp: typeof data.timestamp === 'number' ? data.timestamp : Date.now(),
      summary,
      data,
    });
  });
}

function buildEventSummary(type: NativeEventType, data: Record<string, unknown>): string {
  switch (type) {
    case 'app_lifecycle':
      return `App lifecycle -> ${String(data.state ?? 'unknown')}`;
    case 'battery_changed':
    case 'power_connected':
    case 'power_disconnected':
      return `Power ${type === 'power_disconnected' ? 'disconnected' : 'update'} · ${String(data.batteryLevel ?? '?')}%`;
    case 'connectivity_changed':
      return `Connectivity -> Wi-Fi=${Boolean(data.wifiConnected)}, Mobile=${Boolean(data.mobileConnected)}, Online=${Boolean(data.internetConnected)}`;
    case 'permission_changed':
      return `Permission "${String(data.permissionId ?? 'unknown')}" -> ${String(data.status ?? 'UNKNOWN')}`;
    case 'notification_posted':
      return `Notification from ${String(data.package ?? 'app')}: ${String(data.title ?? '')}`.slice(0, 100);
    case 'notification_removed':
      return `Notification dismissed (${String(data.package ?? 'app')})`;
    case 'native_task_update':
      return `WorkManager ${String(data.taskId ?? '')} -> ${String(data.status ?? 'UPDATED')}`;
    case 'deep_link_received':
      return `Deep link received: ${String(data.host ?? data.url ?? '')}`;
    case 'screen_monitor_tick':
      return `Screen update: ${String(data.packageName ?? 'foreground')}`;
    case 'voice_state':
      return `Voice state -> ${String(data.state ?? 'idle')}`;
    case 'voice_partial':
      return `Voice partial (${String(data.language ?? 'auto')}): ${String(data.transcript ?? '').slice(0, 60)}`;
    case 'voice_final':
      return `Voice transcript (${String(data.language ?? 'auto')}): ${String(data.transcript ?? '').slice(0, 80)}`;
    case 'voice_audio_focus':
      return `Audio focus -> ${String(data.state ?? 'unknown')}`;
    case 'voice_error':
      return `Voice error (${String(data.code ?? 'error')}): ${String(data.message ?? '')}`;
    case 'tts_state':
      return `Speech synthesis -> ${String(data.state ?? 'idle')}`;
    default:
      return `Native event: ${type}`;
  }
}

export function attachNativeEventTimelineObserver(): () => void {
  return subscribeTypedNativeEvents((event) => {
    if (
      event.type === 'permission_changed' ||
      event.type === 'connectivity_changed' ||
      event.type === 'native_task_update' ||
      event.type === 'deep_link_received'
    ) {
      recordTimelineEvent({
        category: 'device',
        status: event.data.status === 'FAILED' ? 'failure' : 'success',
        title: `Android: ${event.type}`,
        summary: event.summary,
        source: 'NativeBridge',
        metadata: {
          eventType: event.type,
        },
      });
    }
  });
}

export function getAccessibilityLiveState(): {
  enabledInSettings: boolean;
  isApk: boolean;
} {
  return {
    enabledInSettings: isNativeAccessibilityEnabled(),
    isApk: isNativeAndroidApk(),
  };
}
