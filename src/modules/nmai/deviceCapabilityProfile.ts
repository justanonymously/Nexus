/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Device Capability Profile
 *
 * Produces a structured, honest snapshot of real device and OS capabilities by
 * wrapping existing NEXUS telemetry types (`DeviceIntelligenceReport`,
 * `NativeDeviceInfo`, `InstalledAndroidApp`, `LocalGemmaStatus`, and
 * `queryAndroidKnowledge`).
 *
 * STRICT HONESTY POLICY:
 *   - NEVER invent device specs, screen resolution, RAM, ABI, or permissions.
 *   - Any unavailable or unverified field is explicitly set to `null` or
 *     `'unknown'` and recorded in `unavailableFields`.
 *   - Uses injectable collectors so Node/unit tests execute offline with zero
 *     DOM/window globals and zero network requests.
 */

import type {
  InstalledAndroidApp,
  NativeDeviceInfo,
  NativePermissionStatus,
} from '../../core/nativeBridge.ts';
import type { LocalGemmaStatus } from '../ai/providers/localGemmaTypes.ts';
import type { DeviceIntelligenceReport } from '../device/deviceIntelligenceService.ts';
import { queryAndroidKnowledge } from './androidKnowledgeBase.ts';
import {
  NMAI_SCHEMA_VERSION,
  type AutomationModeAvailability,
  type DeviceCapabilityProfile,
} from './nmaiTypes.ts';

export interface ScreenMetricsSnapshot {
  widthPx: number | null;
  heightPx: number | null;
  densityDpi: number | null;
}

export interface DeviceCapabilityProfileInputs {
  capturedAt?: string;
  platform: 'android-apk' | 'web-pwa';
  deviceReport?: DeviceIntelligenceReport | null;
  nativeDeviceInfo?: NativeDeviceInfo | null;
  installedApps?: InstalledAndroidApp[] | null;
  installedAppsPermitted?: boolean | 'unknown';
  localGemmaStatus?: LocalGemmaStatus | null;
  screenMetrics?: ScreenMetricsSnapshot | null;
  ignoringBatteryOptimizations?: boolean | 'unknown';
  cloudAiAvailable?: boolean;
  /** Optional override for installed-app list error/unavailability */
  installedAppsUnavailable?: boolean;
}

export interface DeviceCapabilityCollectors {
  isNativeAndroid?: () => boolean;
  getDeviceReport?: () => Promise<DeviceIntelligenceReport | null>;
  getNativeDeviceInfo?: () => NativeDeviceInfo | null;
  getInstalledApps?: () => InstalledAndroidApp[] | null;
  getLocalGemmaStatus?: () => Promise<LocalGemmaStatus | null> | LocalGemmaStatus | null;
  getScreenMetrics?: () => ScreenMetricsSnapshot | null;
  isBatteryOptimizationIgnored?: () => Promise<boolean | 'unknown'> | boolean | 'unknown';
  isCloudAiAvailable?: () => boolean;
}

function normalizeOemFamily(manufacturer: string | null): string | null {
  if (!manufacturer) return null;
  const normalized = manufacturer.trim().toLowerCase();
  if (!normalized) return null;
  if (
    normalized.includes('oppo') ||
    normalized.includes('oneplus') ||
    normalized.includes('realme')
  ) {
    return 'coloros-family';
  }
  return normalized;
}

function asPositiveNumber(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value;
}

function resolvePermissionFromList(
  permissions: DeviceCapabilityProfile['permissions'],
  matcher: string
): boolean | 'unknown' {
  const lower = matcher.toLowerCase();
  const match = permissions.find((p) => p.name.toLowerCase().includes(lower));
  if (!match) return 'unknown';
  if (match.status === 'GRANTED') return true;
  if (match.status === 'NOT_GRANTED' || match.status === 'RESTRICTED' || match.status === 'UNSUPPORTED') {
    return false;
  }
  return 'unknown';
}

/**
 * Pure builder converting real collected snapshots into a DeviceCapabilityProfile.
 * Never fabricates missing hardware, OS, or permission values.
 */
export function buildDeviceCapabilityProfile(
  inputs: DeviceCapabilityProfileInputs
): DeviceCapabilityProfile {
  const capturedAt = inputs.capturedAt ?? new Date().toISOString();
  const unavailableFields: string[] = [];

  const report = inputs.deviceReport ?? null;
  const nativeInfo = inputs.nativeDeviceInfo ?? null;
  const gemma = inputs.localGemmaStatus ?? null;

  const androidVersion =
    report?.device.androidVersion ??
    (typeof nativeInfo?.androidVersion === 'string' && nativeInfo.androidVersion.trim()
      ? nativeInfo.androidVersion.trim()
      : null);
  if (androidVersion === null) unavailableFields.push('androidVersion');

  const sdkInt =
    typeof report?.device.sdkInt === 'number' && Number.isFinite(report.device.sdkInt)
      ? report.device.sdkInt
      : null;
  if (sdkInt === null) unavailableFields.push('sdkInt');

  const manufacturer =
    typeof report?.device.manufacturer === 'string' && report.device.manufacturer.trim()
      ? report.device.manufacturer.trim()
      : null;
  if (manufacturer === null) unavailableFields.push('manufacturer');

  const model =
    report?.device.model ??
    (typeof nativeInfo?.model === 'string' && nativeInfo.model.trim()
      ? nativeInfo.model.trim()
      : null);
  if (model === null) unavailableFields.push('model');

  const oemFamily = normalizeOemFamily(manufacturer);

  // Screen metrics (never fabricated)
  const widthPx = asPositiveNumber(inputs.screenMetrics?.widthPx);
  const heightPx = asPositiveNumber(inputs.screenMetrics?.heightPx);
  const densityDpi = asPositiveNumber(inputs.screenMetrics?.densityDpi);
  if (widthPx === null) unavailableFields.push('screen.widthPx');
  if (heightPx === null) unavailableFields.push('screen.heightPx');
  if (densityDpi === null) unavailableFields.push('screen.densityDpi');
  const screenPresentCount = [widthPx, heightPx, densityDpi].filter((v) => v !== null).length;
  const screenStatus: DeviceCapabilityProfile['screen']['status'] =
    screenPresentCount === 3 ? 'available' : screenPresentCount > 0 ? 'partial' : 'unknown';

  // Hardware specs (sourced strictly from LocalGemmaStatus / DeviceIntelligenceReport)
  const supportedAbis =
    gemma && Array.isArray(gemma.supportedAbis) && gemma.supportedAbis.length > 0
      ? [...gemma.supportedAbis]
      : null;
  const totalRamMb = asPositiveNumber(gemma?.totalRamMb);
  const availableRamMb = asPositiveNumber(gemma?.availableRamMb);
  const availableStorageBytes =
    asPositiveNumber(report?.storage.availableBytes) ??
    asPositiveNumber(gemma?.availableStorageBytes);

  if (supportedAbis === null) unavailableFields.push('hardware.supportedAbis');
  if (totalRamMb === null) unavailableFields.push('hardware.totalRamMb');
  if (availableRamMb === null) unavailableFields.push('hardware.availableRamMb');
  if (availableStorageBytes === null) unavailableFields.push('hardware.availableStorageBytes');

  const hwPresentCount = [supportedAbis, totalRamMb, availableRamMb, availableStorageBytes].filter(
    (v) => v !== null
  ).length;
  const hardwareStatus: DeviceCapabilityProfile['hardware']['status'] =
    hwPresentCount === 4 ? 'available' : hwPresentCount > 0 ? 'partial' : 'unknown';

  // Permissions (strictly non-sensitive status entries)
  const permissions: DeviceCapabilityProfile['permissions'] = report
    ? report.permissions.map((p) => ({
        name: p.androidPermission || p.id,
        status: p.status as NativePermissionStatus,
        source: p.source,
      }))
    : [];
  if (!report) unavailableFields.push('permissions');

  // Optional services
  const accessibilityEnabled: boolean | 'unknown' =
    typeof nativeInfo?.accessibilityEnabled === 'boolean'
      ? nativeInfo.accessibilityEnabled
      : resolvePermissionFromList(permissions, 'accessibility');
  if (accessibilityEnabled === 'unknown') {
    unavailableFields.push('optionalServices.accessibilityEnabled');
  }

  const notificationListenerEnabled: boolean | 'unknown' =
    typeof nativeInfo?.notificationListenerEnabled === 'boolean'
      ? nativeInfo.notificationListenerEnabled
      : resolvePermissionFromList(permissions, 'notification_listener');
  if (notificationListenerEnabled === 'unknown') {
    unavailableFields.push('optionalServices.notificationListenerEnabled');
  }

  const overlayGranted: boolean | 'unknown' =
    typeof nativeInfo?.overlayGranted === 'boolean'
      ? nativeInfo.overlayGranted
      : resolvePermissionFromList(permissions, 'system_alert_window');
  if (overlayGranted === 'unknown') {
    unavailableFields.push('optionalServices.overlayGranted');
  }

  const writeSettingsGranted: boolean | 'unknown' =
    typeof nativeInfo?.writeSettingsGranted === 'boolean'
      ? nativeInfo.writeSettingsGranted
      : resolvePermissionFromList(permissions, 'write_settings');
  if (writeSettingsGranted === 'unknown') {
    unavailableFields.push('optionalServices.writeSettingsGranted');
  }

  const ignoringBatteryOptimizations: boolean | 'unknown' =
    inputs.ignoringBatteryOptimizations ?? 'unknown';
  if (ignoringBatteryOptimizations === 'unknown') {
    unavailableFields.push('optionalServices.ignoringBatteryOptimizations');
  }

  // Installed apps snapshot (never guessed)
  let installedAppsStatus: DeviceCapabilityProfile['installedApps']['status'] = 'unknown';
  let installedAppsPermitted: boolean | 'unknown' = inputs.installedAppsPermitted ?? 'unknown';
  let appsList: InstalledAndroidApp[] = [];
  let appsCount: number | null = null;

  if (inputs.installedAppsUnavailable) {
    installedAppsStatus = 'unavailable';
    if (installedAppsPermitted === 'unknown') installedAppsPermitted = false;
    unavailableFields.push('installedApps');
  } else if (Array.isArray(inputs.installedApps)) {
    appsList = inputs.installedApps
      .filter((a) => typeof a?.packageName === 'string' && a.packageName.trim().length > 0)
      .map((a) => ({
        name: a.name?.trim() || a.packageName.trim(),
        packageName: a.packageName.trim(),
      }));
    appsCount = appsList.length;
    installedAppsStatus = 'available';
    if (installedAppsPermitted === 'unknown') {
      installedAppsPermitted = appsList.length > 0 ? true : 'unknown';
    }
  } else {
    unavailableFields.push('installedApps');
  }

  // Local Gemma runtime status (strictly reflects Phase 5.2 status object)
  const localGemma: DeviceCapabilityProfile['localGemma'] = gemma
    ? {
        supported: Boolean(gemma.supported),
        installed: Boolean(gemma.installed),
        loaded: Boolean(gemma.loaded),
        state: gemma.state,
        backend: gemma.backend,
        contextWindowTokens: asPositiveNumber(gemma.contextWindowTokens),
      }
    : {
        supported: false,
        installed: false,
        loaded: false,
        state: 'unsupported',
        backend: 'none',
        contextWindowTokens: null,
      };
  if (!gemma) unavailableFields.push('localGemma');

  // Supported automation modes derived strictly from verified platform & service state
  const isNative = inputs.platform === 'android-apk';
  const internetConnected = report?.connectivity.internetConnected ?? null;
  const backendOnline = report?.backend.online ?? null;
  const cloudAvailable =
    inputs.cloudAiAvailable ??
    (backendOnline === true && internetConnected !== false);

  const supportedAutomationModes: AutomationModeAvailability[] = [
    {
      id: 'intents_only',
      available: isNative,
      reason: isNative
        ? 'Native Android APK supports public launcher and allowlisted deep-link intents.'
        : 'Web/PWA runtime cannot dispatch native Android intents.',
    },
    {
      id: 'hardware_controls',
      available: isNative,
      reason: isNative
        ? 'Native bridge exposes torch, volume, and brightness commands with permission checks.'
        : 'Web/PWA runtime cannot control Android torch, stream volume, or global brightness.',
    },
    {
      id: 'intent_plus_accessibility',
      available: isNative && accessibilityEnabled === true,
      reason: !isNative
        ? 'Requires native Android APK and user-enabled AccessibilityService.'
        : accessibilityEnabled === true
          ? 'AccessibilityService is enabled; optional selector-based UI actions are available.'
          : 'AccessibilityService is disabled or unknown; stay in intent/hardware mode.',
    },
    {
      id: 'notification_assisted',
      available: isNative && notificationListenerEnabled === true,
      reason: !isNative
        ? 'Requires native Android APK and user-enabled NotificationListenerService.'
        : notificationListenerEnabled === true
          ? 'NotificationListenerService is enabled for redacted triage summaries.'
          : 'NotificationListenerService is disabled or unknown.',
    },
    {
      id: 'offline_local_ai',
      available: isNative && localGemma.supported && localGemma.installed,
      reason: !isNative
        ? 'Local Gemma 4 E2B LiteRT-LM runtime runs only on native Android APK.'
        : !localGemma.supported
          ? 'Local Gemma runtime is unsupported on this device.'
          : !localGemma.installed
            ? 'Local Gemma weights are not installed.'
            : 'Local Gemma weights are installed and eligible for offline inference.',
    },
    {
      id: 'cloud_ai_assisted',
      available: cloudAvailable,
      reason: cloudAvailable
        ? 'Cloud AI backend is reachable.'
        : 'Cloud AI backend or internet connectivity is currently unavailable.',
    },
  ];

  // Attach offline Android knowledge entries applicable to this SDK and OEM
  const applicableKnowledge = queryAndroidKnowledge({
    sdkInt,
    manufacturer,
  });

  return {
    schemaVersion: NMAI_SCHEMA_VERSION,
    capturedAt,
    platform: inputs.platform,
    androidVersion,
    sdkInt,
    manufacturer,
    model,
    oemFamily,
    screen: {
      widthPx,
      heightPx,
      densityDpi,
      status: screenStatus,
    },
    hardware: {
      supportedAbis,
      totalRamMb,
      availableRamMb,
      availableStorageBytes,
      status: hardwareStatus,
    },
    installedApps: {
      permitted: installedAppsPermitted,
      count: appsCount,
      apps: appsList,
      status: installedAppsStatus,
    },
    permissions,
    optionalServices: {
      accessibilityEnabled,
      notificationListenerEnabled,
      overlayGranted,
      writeSettingsGranted,
      ignoringBatteryOptimizations,
    },
    localGemma,
    supportedAutomationModes,
    applicableKnowledge,
    unavailableFields,
  };
}

/**
 * Collects a live DeviceCapabilityProfile using caller-injected collectors.
 * Safely degrades any throwing/missing collector to `null`/`'unknown'` without
 * crashing or inventing fallback values.
 */
export async function collectDeviceCapabilityProfile(
  collectors: DeviceCapabilityCollectors = {}
): Promise<DeviceCapabilityProfile> {
  const isNative = (() => {
    try {
      return Boolean(collectors.isNativeAndroid?.());
    } catch {
      return false;
    }
  })();

  const [deviceReport, localGemmaStatus, ignoringBatteryOptimizations] = await Promise.all([
    Promise.resolve()
      .then(() => collectors.getDeviceReport?.() ?? null)
      .catch(() => null),
    Promise.resolve()
      .then(() => collectors.getLocalGemmaStatus?.() ?? null)
      .catch(() => null),
    Promise.resolve()
      .then(() => collectors.isBatteryOptimizationIgnored?.() ?? ('unknown' as const))
      .catch(() => 'unknown' as const),
  ]);

  let nativeDeviceInfo: NativeDeviceInfo | null = null;
  try {
    nativeDeviceInfo = collectors.getNativeDeviceInfo?.() ?? null;
  } catch {
    nativeDeviceInfo = null;
  }

  let installedApps: InstalledAndroidApp[] | null = null;
  let installedAppsUnavailable = false;
  if (collectors.getInstalledApps) {
    try {
      const result = collectors.getInstalledApps();
      if (Array.isArray(result)) {
        installedApps = result;
      } else {
        installedAppsUnavailable = true;
      }
    } catch {
      installedAppsUnavailable = true;
    }
  }

  let screenMetrics: ScreenMetricsSnapshot | null = null;
  try {
    screenMetrics = collectors.getScreenMetrics?.() ?? null;
  } catch {
    screenMetrics = null;
  }

  let cloudAiAvailable: boolean | undefined;
  try {
    cloudAiAvailable = collectors.isCloudAiAvailable?.();
  } catch {
    cloudAiAvailable = undefined;
  }

  return buildDeviceCapabilityProfile({
    platform: isNative ? 'android-apk' : 'web-pwa',
    deviceReport,
    nativeDeviceInfo,
    installedApps,
    installedAppsUnavailable,
    localGemmaStatus,
    screenMetrics,
    ignoringBatteryOptimizations,
    cloudAiAvailable,
  });
}
