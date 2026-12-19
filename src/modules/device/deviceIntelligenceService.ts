/**
 * NEXUS 2.1 — Phase 3: Device Intelligence Center Provider
 *
 * Implements the DeviceIntelligenceProvider contract from nexus21Contracts.ts
 * using strictly real device data:
 *   - On native Android APK: reads NexusNative.getDeviceIntelligenceReport()
 *   - On Web / PWA: reads genuine browser APIs (Battery, StorageManager,
 *     NetworkInformation, Permissions API, Notification API) and explicitly
 *     labels Android-only metrics/permissions as UNSUPPORTED or UNKNOWN.
 *
 * Zero fake readings. Read-only monitoring by default.
 */

import {
  apiUrl,
  getNativeDeviceInfo,
  getNativeDeviceIntelligenceReport,
  isNativeAndroidApk,
  openNativeSystemSettings,
  requestNativeRuntimePermission,
  type NativeDeviceIntelligenceReport,
  type NativePermissionStatus,
  type NativeRuntimePermissionType,
  type SystemSettingsScreen,
} from '../../core/nativeBridge';
import type {
  DeviceCapabilityStatus,
  DeviceContextSignal,
  DeviceIntelligenceProvider,
  DeviceIntelligenceSnapshot,
  NexusModuleDescriptor,
} from '../platform/nexus21Contracts';
import { recordTimelineEvent } from '../timeline/timelineStore';

export type CapabilityPermissionState = NativePermissionStatus;

export interface PermissionMonitorItem {
  id: string;
  label: string;
  androidPermission: string;
  status: CapabilityPermissionState;
  source: 'android-native' | 'web-api' | 'unavailable';
  requiredFor: string;
  detail: string;
  settingsScreen: SystemSettingsScreen;
  runtimeRequestType?: NativeRuntimePermissionType;
  canOpenSettings: boolean;
}

export interface DeviceAlert {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  code:
    | 'backend-offline'
    | 'backend-slow'
    | 'battery-low'
    | 'battery-health'
    | 'storage-low'
    | 'no-internet'
    | 'permission-missing'
    | 'permission-restricted';
  title: string;
  detail: string;
  recommendedAction?: string;
}

export interface DeviceIntelligenceReport {
  capturedAt: string;
  platform: 'android-apk' | 'web-pwa';
  dataSourceSummary: string;
  battery: {
    level: number | null;
    charging: boolean | null;
    temperatureC: number | null;
    health: string | null; // null when OS/browser does not expose reliable health
    chargeSource: string | null;
    source: 'android-native' | 'web-api' | 'unavailable';
  };
  storage: {
    availableBytes: number | null;
    totalBytes: number | null;
    usedPercent: number | null;
    source: 'android-native' | 'web-api' | 'unavailable';
  };
  connectivity: {
    wifiConnected: boolean | null;
    mobileConnected: boolean | null;
    ethernetConnected: boolean | null;
    internetConnected: boolean | null;
    metered: boolean | null;
    effectiveType: string | null;
    source: 'android-native' | 'web-api' | 'unavailable';
  };
  device: {
    model: string | null;
    manufacturer: string | null;
    androidVersion: string | null;
    sdkInt: number | null;
    appVersionName: string | null;
    appVersionCode: number | null;
    deviceUptimeMs: number | null;
    appUptimeMs: number | null;
    source: 'android-native' | 'web-api' | 'unavailable';
  };
  backend: {
    online: boolean;
    latencyMs: number | null;
    statusCode: number | null;
    error: string | null;
    endpoint: string;
    checkedAt: string;
  };
  permissions: PermissionMonitorItem[];
  alerts: DeviceAlert[];
  signals: DeviceContextSignal[];
}

export interface BackendHealthProbeResult {
  online: boolean;
  latencyMs: number | null;
  statusCode: number | null;
  error: string | null;
  endpoint: string;
  checkedAt: string;
}

export interface DeviceIntelligenceProviderOptions {
  isNativeApk?: () => boolean;
  readNativeReport?: () => NativeDeviceIntelligenceReport | null;
  probeBackend?: () => Promise<BackendHealthProbeResult>;
  openSettings?: (screen: SystemSettingsScreen) => boolean;
  requestRuntimePerm?: (perm: NativeRuntimePermissionType) => boolean;
  appStartTimeMs?: number;
}

const DEFAULT_APP_START_MS = Date.now();

const REQUIRED_FOR_MAP: Record<string, { requiredFor: string; runtime?: NativeRuntimePermissionType; screen: SystemSettingsScreen }> = {
  accessibility: { requiredFor: 'Screen reading, app automation & global actions', screen: 'accessibility' },
  notification_listener: { requiredFor: 'Reading Gmail, Outlook & message notifications', screen: 'notification-listener' },
  overlay: { requiredFor: 'Floating assistant orb over other apps', screen: 'overlay' },
  microphone: { requiredFor: 'Push-to-talk voice commands', runtime: 'microphone', screen: 'app-details' },
  camera: { requiredFor: 'Live vision analysis & hardware torch', runtime: 'camera', screen: 'app-details' },
  notifications: { requiredFor: 'Scheduled reminders & diagnostic alerts', runtime: 'notifications', screen: 'notifications' },
  usage_stats: { requiredFor: 'App usage & screen-time diagnostics', screen: 'usage-access' },
  storage: { requiredFor: 'Managing Downloads & Documents files', screen: 'storage-manage' },
  write_settings: { requiredFor: 'Direct system brightness adjustment', screen: 'write-settings' },
  exact_alarm: { requiredFor: 'Exact-time reminder alarms', screen: 'exact-alarm' },
  phone_call: { requiredFor: 'Direct voice calling', runtime: 'call', screen: 'app-details' },
  read_sms: { requiredFor: 'Reading incoming SMS inbox', runtime: 'read_sms', screen: 'app-details' },
  read_contacts: { requiredFor: 'Looking up contacts by name', runtime: 'read_contacts', screen: 'app-details' },
};

const CRITICAL_PERMISSION_IDS = new Set([
  'accessibility',
  'notification_listener',
  'overlay',
  'microphone',
  'camera',
  'notifications',
  'usage_stats',
  'storage',
]);

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return 'Not exposed';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function formatUptime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return 'Not exposed';
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export async function probeBackendHealth(): Promise<BackendHealthProbeResult> {
  const endpoint = apiUrl('/api/system/status');
  const start = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  const checkedAt = new Date().toISOString();
  try {
    const res = await fetch(endpoint, { cache: 'no-store' });
    const elapsed =
      (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - start;
    if (!res.ok) {
      return {
        online: false,
        latencyMs: Math.round(elapsed),
        statusCode: res.status,
        error: `HTTP ${res.status}`,
        endpoint,
        checkedAt,
      };
    }
    return {
      online: true,
      latencyMs: Math.round(elapsed),
      statusCode: res.status,
      error: null,
      endpoint,
      checkedAt,
    };
  } catch (err) {
    const elapsed =
      (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - start;
    return {
      online: false,
      latencyMs: Math.round(elapsed),
      statusCode: null,
      error: err instanceof Error ? err.message : 'Network error',
      endpoint,
      checkedAt,
    };
  }
}

async function queryWebPermission(name: string): Promise<CapabilityPermissionState> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) return 'UNKNOWN';
  try {
    const res = await navigator.permissions.query({ name: name as PermissionName });
    if (res.state === 'granted') return 'GRANTED';
    if (res.state === 'denied') return 'RESTRICTED';
    if (res.state === 'prompt') return 'NOT_GRANTED';
    return 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

async function probeWebPermissions(): Promise<PermissionMonitorItem[]> {
  const mic = await queryWebPermission('microphone');
  const cam = await queryWebPermission('camera');

  let notif: CapabilityPermissionState = 'UNSUPPORTED';
  let notifDetail = 'Notification API unavailable in this browser.';
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') {
      notif = 'GRANTED';
      notifDetail = 'Browser notifications permitted.';
    } else if (Notification.permission === 'denied') {
      notif = 'RESTRICTED';
      notifDetail = 'Blocked by browser site settings.';
    } else {
      notif = 'NOT_GRANTED';
      notifDetail = 'Permission has not been requested yet.';
    }
  }

  let storageStatus: CapabilityPermissionState = 'UNKNOWN';
  let storageDetail = 'Browser storage quota managed automatically by OS/browser.';
  if (typeof navigator !== 'undefined' && typeof (navigator.storage as Partial<StorageManager> | undefined)?.estimate === 'function') {
    storageStatus = 'RESTRICTED';
    storageDetail = 'Sandboxed browser origin storage only (All Files Access requires Android APK).';
  }

  const nativeOnly = (id: string, label: string, androidPermission: string): PermissionMonitorItem => ({
    id,
    label,
    androidPermission,
    status: 'UNSUPPORTED',
    source: 'unavailable',
    requiredFor: REQUIRED_FOR_MAP[id]?.requiredFor ?? 'Android native integration',
    detail: 'Requires the installed NEXUS Android APK (not exposed to web browsers).',
    settingsScreen: REQUIRED_FOR_MAP[id]?.screen ?? 'settings',
    canOpenSettings: false,
  });

  return [
    nativeOnly('accessibility', 'Accessibility Service', 'BIND_ACCESSIBILITY_SERVICE'),
    nativeOnly('notification_listener', 'Notification Listener', 'BIND_NOTIFICATION_LISTENER_SERVICE'),
    nativeOnly('overlay', 'Display Over Other Apps', 'android.permission.SYSTEM_ALERT_WINDOW'),
    {
      id: 'microphone',
      label: 'Microphone',
      androidPermission: 'android.permission.RECORD_AUDIO',
      status: mic,
      source: mic === 'UNKNOWN' ? 'unavailable' : 'web-api',
      requiredFor: REQUIRED_FOR_MAP.microphone.requiredFor,
      detail:
        mic === 'GRANTED'
          ? 'Browser microphone access granted.'
          : mic === 'RESTRICTED'
            ? 'Blocked in browser/site settings.'
            : mic === 'NOT_GRANTED'
              ? 'Not yet granted for voice commands.'
              : 'Permissions API did not report microphone state.',
      settingsScreen: 'app-details',
      canOpenSettings: false,
    },
    {
      id: 'camera',
      label: 'Camera & Torch',
      androidPermission: 'android.permission.CAMERA',
      status: cam,
      source: cam === 'UNKNOWN' ? 'unavailable' : 'web-api',
      requiredFor: REQUIRED_FOR_MAP.camera.requiredFor,
      detail:
        cam === 'GRANTED'
          ? 'Browser camera access granted.'
          : cam === 'RESTRICTED'
            ? 'Blocked in browser/site settings.'
            : cam === 'NOT_GRANTED'
              ? 'Not yet granted for Vision capture.'
              : 'Permissions API did not report camera state.',
      settingsScreen: 'app-details',
      canOpenSettings: false,
    },
    {
      id: 'notifications',
      label: 'Notifications',
      androidPermission: 'android.permission.POST_NOTIFICATIONS',
      status: notif,
      source: notif === 'UNSUPPORTED' ? 'unavailable' : 'web-api',
      requiredFor: REQUIRED_FOR_MAP.notifications.requiredFor,
      detail: notifDetail,
      settingsScreen: 'notifications',
      canOpenSettings: false,
    },
    nativeOnly('usage_stats', 'Usage Access', 'android.permission.PACKAGE_USAGE_STATS'),
    {
      id: 'storage',
      label: 'Storage Access',
      androidPermission: 'android.permission.MANAGE_EXTERNAL_STORAGE',
      status: storageStatus,
      source: storageStatus === 'UNKNOWN' ? 'unavailable' : 'web-api',
      requiredFor: REQUIRED_FOR_MAP.storage.requiredFor,
      detail: storageDetail,
      settingsScreen: 'storage-manage',
      canOpenSettings: false,
    },
    nativeOnly('write_settings', 'Modify System Settings', 'android.permission.WRITE_SETTINGS'),
    nativeOnly('exact_alarm', 'Exact Alarms', 'android.permission.SCHEDULE_EXACT_ALARM'),
    nativeOnly('phone_call', 'Direct Phone Calls', 'android.permission.CALL_PHONE'),
    nativeOnly('read_sms', 'SMS Inbox Access', 'android.permission.READ_SMS'),
    nativeOnly('read_contacts', 'Contacts Access', 'android.permission.READ_CONTACTS'),
  ];
}

export function evaluateDeviceAlerts(report: DeviceIntelligenceReport): DeviceAlert[] {
  const alerts: DeviceAlert[] = [];

  // Backend connectivity & latency
  if (!report.backend.online) {
    alerts.push({
      id: 'backend-offline',
      severity: 'critical',
      code: 'backend-offline',
      title: 'Backend server disconnected',
      detail: report.backend.error
        ? `Unable to reach ${report.backend.endpoint} (${report.backend.error}).`
        : `Unable to reach ${report.backend.endpoint}.`,
      recommendedAction: 'Check internet connection or verify backend server status. Local device tools remain usable.',
    });
  } else if (typeof report.backend.latencyMs === 'number' && report.backend.latencyMs > 1500) {
    alerts.push({
      id: 'backend-slow',
      severity: 'warning',
      code: 'backend-slow',
      title: 'High backend API latency',
      detail: `Last status probe took ${report.backend.latencyMs}ms.`,
      recommendedAction: 'Check Wi-Fi/mobile signal quality; AI streaming may respond slower than usual.',
    });
  }

  // Internet connectivity
  if (report.connectivity.internetConnected === false) {
    alerts.push({
      id: 'no-internet',
      severity: 'critical',
      code: 'no-internet',
      title: 'No validated internet connection',
      detail: 'Device reports offline or unvalidated network access.',
      recommendedAction: 'Reconnect Wi-Fi or mobile data in Android network settings.',
    });
  }

  // Battery level & health
  if (typeof report.battery.level === 'number' && report.battery.charging !== true) {
    if (report.battery.level <= 10) {
      alerts.push({
        id: 'battery-critical',
        severity: 'critical',
        code: 'battery-low',
        title: `Critical battery (${report.battery.level}%)`,
        detail: 'Device is discharging below 10%. Background agents and voice may be throttled by Android.',
        recommendedAction: 'Connect a charger to maintain reliable operation.',
      });
    } else if (report.battery.level <= 20) {
      alerts.push({
        id: 'battery-low',
        severity: 'warning',
        code: 'battery-low',
        title: `Low battery (${report.battery.level}%)`,
        detail: 'Battery is below 20% and not charging.',
        recommendedAction: 'Consider charging soon or pausing non-essential automation.',
      });
    }
  }

  if (
    report.battery.health &&
    report.battery.health !== 'GOOD' &&
    report.battery.health !== 'UNKNOWN'
  ) {
    alerts.push({
      id: `battery-health-${report.battery.health.toLowerCase()}`,
      severity: report.battery.health === 'OVERHEAT' || report.battery.health === 'DEAD' ? 'critical' : 'warning',
      code: 'battery-health',
      title: `Battery health alert: ${report.battery.health}`,
      detail:
        typeof report.battery.temperatureC === 'number'
          ? `Reported temperature: ${report.battery.temperatureC.toFixed(1)}°C.`
          : 'Android battery health status indicates an abnormal condition.',
      recommendedAction: 'Reduce heavy workloads and unplug if device feels warm.',
    });
  } else if (typeof report.battery.temperatureC === 'number' && report.battery.temperatureC >= 43) {
    alerts.push({
      id: 'battery-temp-high',
      severity: report.battery.temperatureC >= 46 ? 'critical' : 'warning',
      code: 'battery-health',
      title: `Elevated battery temperature (${report.battery.temperatureC.toFixed(1)}°C)`,
      detail: 'Battery temperature exceeds normal operating range.',
      recommendedAction: 'Allow device to cool before running sustained AI or camera tasks.',
    });
  }

  // Storage pressure
  if (
    typeof report.storage.availableBytes === 'number' &&
    typeof report.storage.totalBytes === 'number' &&
    report.storage.totalBytes > 0
  ) {
    const freePct = (report.storage.availableBytes / report.storage.totalBytes) * 100;
    const freeGb = report.storage.availableBytes / (1024 * 1024 * 1024);
    if (freePct <= 5 || (report.platform === 'android-apk' && freeGb < 1)) {
      alerts.push({
        id: 'storage-critical',
        severity: 'critical',
        code: 'storage-low',
        title: 'Critically low storage',
        detail: `${formatBytes(report.storage.availableBytes)} free of ${formatBytes(report.storage.totalBytes)} (${freePct.toFixed(1)}% available).`,
        recommendedAction: 'Free space in Android Storage settings to prevent crashes or failed memory writes.',
      });
    } else if (freePct <= 15) {
      alerts.push({
        id: 'storage-low',
        severity: 'warning',
        code: 'storage-low',
        title: 'Low storage space',
        detail: `${formatBytes(report.storage.availableBytes)} free of ${formatBytes(report.storage.totalBytes)} (${freePct.toFixed(1)}% available).`,
        recommendedAction: 'Review cached media or temporary files.',
      });
    }
  }

  // Missing or restricted permissions on capabilities actually used by NEXUS
  for (const perm of report.permissions) {
    if (!CRITICAL_PERMISSION_IDS.has(perm.id)) continue;
    if (perm.status === 'NOT_GRANTED') {
      alerts.push({
        id: `perm-missing-${perm.id}`,
        severity: 'info',
        code: 'permission-missing',
        title: `${perm.label} not granted`,
        detail: `${perm.requiredFor}. Current state: NOT GRANTED.`,
        recommendedAction: perm.canOpenSettings
          ? 'Open Android settings to grant if you want this capability.'
          : 'Enable in browser site settings or install the Android APK.',
      });
    } else if (perm.status === 'RESTRICTED') {
      alerts.push({
        id: `perm-restricted-${perm.id}`,
        severity: 'warning',
        code: 'permission-restricted',
        title: `${perm.label} is restricted`,
        detail: perm.detail,
        recommendedAction: perm.canOpenSettings
          ? 'Review OS restriction in Android settings.'
          : 'Adjust permission in browser/OS settings.',
      });
    }
  }

  return alerts;
}

export function recordDeviceAlertsToTimeline(
  alerts: DeviceAlert[],
  previousAlertIds: Set<string>
): Set<string> {
  const currentIds = new Set(alerts.map((a) => a.id));

  for (const alert of alerts) {
    if (!previousAlertIds.has(alert.id) && (alert.severity === 'critical' || alert.severity === 'warning')) {
      recordTimelineEvent({
        category: alert.severity === 'critical' ? 'error' : 'device',
        status: alert.severity === 'critical' ? 'failure' : 'success',
        title: `Device alert: ${alert.title}`,
        summary: alert.detail,
        source: 'DeviceIntelligence',
        metadata: { code: alert.code, severity: alert.severity },
      });
    }
  }

  return currentIds;
}

function mapCapabilityId(id: string): DeviceCapabilityStatus['id'] | null {
  switch (id) {
    case 'accessibility':
      return 'accessibility';
    case 'notification_listener':
      return 'notification-listener';
    case 'overlay':
      return 'overlay';
    case 'camera':
      return 'camera';
    case 'microphone':
      return 'microphone';
    default:
      return null;
  }
}

export interface NexusDeviceIntelligenceProvider extends DeviceIntelligenceProvider {
  captureDetailedReport(): Promise<DeviceIntelligenceReport>;
  openPermissionSettings(item: PermissionMonitorItem): boolean;
}

export function createDeviceIntelligenceProvider(
  options: DeviceIntelligenceProviderOptions = {}
): NexusDeviceIntelligenceProvider {
  const isNative = options.isNativeApk ?? isNativeAndroidApk;
  const readNative = options.readNativeReport ?? getNativeDeviceIntelligenceReport;
  const probeBackend = options.probeBackend ?? probeBackendHealth;
  const openSettings = options.openSettings ?? openNativeSystemSettings;
  const requestRuntime = options.requestRuntimePerm ?? requestNativeRuntimePermission;
  const appStartMs = options.appStartTimeMs ?? DEFAULT_APP_START_MS;

  const descriptor: NexusModuleDescriptor = {
    id: 'device-intelligence',
    name: 'Device Intelligence Center',
    phase: 'NEXUS 2.1 · Phase 3',
    readiness: 'partial',
    description: 'Read-only live device telemetry, 5-state permission monitor, backend latency, and Timeline alerts.',
    dependsOn: ['src/core/nativeBridge.ts', 'src/core/diagnostics.ts', 'src/modules/timeline/timelineStore.ts'],
  };

  async function captureDetailedReport(): Promise<DeviceIntelligenceReport> {
    const capturedAt = new Date().toISOString();
    const nativeMode = isNative();
    const backend = await probeBackend();

    if (nativeMode) {
      const nativeReport = readNative();
      const fallbackInfo = !nativeReport ? getNativeDeviceInfo() : null;

      if (nativeReport) {
        const totalBytes = typeof nativeReport.totalStorageBytes === 'number' ? nativeReport.totalStorageBytes : null;
        const availBytes = typeof nativeReport.availableStorageBytes === 'number' ? nativeReport.availableStorageBytes : null;
        const usedPercent =
          totalBytes && totalBytes > 0 && availBytes !== null
            ? Math.round(((totalBytes - availBytes) / totalBytes) * 100)
            : null;

        const permissions: PermissionMonitorItem[] = (nativeReport.permissions ?? []).map((p) => ({
          id: p.id,
          label: p.label,
          androidPermission: p.androidPermission,
          status: p.status,
          source: 'android-native',
          requiredFor: REQUIRED_FOR_MAP[p.id]?.requiredFor ?? 'NEXUS device capability',
          detail: p.detail ?? '',
          settingsScreen: p.settingsScreen ?? REQUIRED_FOR_MAP[p.id]?.screen ?? 'settings',
          runtimeRequestType: REQUIRED_FOR_MAP[p.id]?.runtime,
          canOpenSettings: p.status !== 'UNSUPPORTED',
        }));

        const signals: DeviceContextSignal[] = [];
        if (typeof nativeReport.batteryLevel === 'number') {
          signals.push({ key: 'battery.level', value: nativeReport.batteryLevel, confidence: 1, observedAt: capturedAt });
        }
        if (typeof nativeReport.batteryCharging === 'boolean') {
          signals.push({ key: 'battery.charging', value: nativeReport.batteryCharging, confidence: 1, observedAt: capturedAt });
        }
        if (typeof nativeReport.wifiConnected === 'boolean') {
          signals.push({ key: 'connectivity.wifi', value: nativeReport.wifiConnected, confidence: 1, observedAt: capturedAt });
        }
        if (typeof nativeReport.mobileConnected === 'boolean') {
          signals.push({ key: 'connectivity.mobile', value: nativeReport.mobileConnected, confidence: 1, observedAt: capturedAt });
        }
        if (typeof nativeReport.internetConnected === 'boolean') {
          signals.push({ key: 'connectivity.internet', value: nativeReport.internetConnected, confidence: 1, observedAt: capturedAt });
        }

        const report: DeviceIntelligenceReport = {
          capturedAt,
          platform: 'android-apk',
          dataSourceSummary: 'Android Native Bridge (read-only OS APIs)',
          battery: {
            level: typeof nativeReport.batteryLevel === 'number' ? nativeReport.batteryLevel : null,
            charging: typeof nativeReport.batteryCharging === 'boolean' ? nativeReport.batteryCharging : null,
            temperatureC: typeof nativeReport.batteryTemperatureC === 'number' ? nativeReport.batteryTemperatureC : null,
            health: nativeReport.batteryHealth ?? 'UNKNOWN',
            chargeSource: nativeReport.chargeSource ?? 'UNKNOWN',
            source: 'android-native',
          },
          storage: {
            availableBytes: availBytes,
            totalBytes,
            usedPercent,
            source: totalBytes !== null ? 'android-native' : 'unavailable',
          },
          connectivity: {
            wifiConnected: typeof nativeReport.wifiConnected === 'boolean' ? nativeReport.wifiConnected : null,
            mobileConnected: typeof nativeReport.mobileConnected === 'boolean' ? nativeReport.mobileConnected : null,
            ethernetConnected: typeof nativeReport.ethernetConnected === 'boolean' ? nativeReport.ethernetConnected : null,
            internetConnected: typeof nativeReport.internetConnected === 'boolean' ? nativeReport.internetConnected : null,
            metered: typeof nativeReport.metered === 'boolean' ? nativeReport.metered : null,
            effectiveType: null,
            source: 'android-native',
          },
          device: {
            model: nativeReport.model ?? null,
            manufacturer: nativeReport.manufacturer ?? null,
            androidVersion: nativeReport.androidVersion ?? null,
            sdkInt: typeof nativeReport.sdkInt === 'number' ? nativeReport.sdkInt : null,
            appVersionName: nativeReport.appVersionName ?? null,
            appVersionCode: typeof nativeReport.appVersionCode === 'number' ? nativeReport.appVersionCode : null,
            deviceUptimeMs: typeof nativeReport.deviceUptimeMs === 'number' ? nativeReport.deviceUptimeMs : null,
            appUptimeMs: typeof nativeReport.appUptimeMs === 'number' ? nativeReport.appUptimeMs : null,
            source: 'android-native',
          },
          backend,
          permissions,
          alerts: [],
          signals,
        };
        report.alerts = evaluateDeviceAlerts(report);
        return report;
      }

      // Older APK shell without getDeviceIntelligenceReport() — report honestly what exists
      const report: DeviceIntelligenceReport = {
        capturedAt,
        platform: 'android-apk',
        dataSourceSummary: 'Legacy Android Bridge (rebuild APK to enable full Phase 3 native telemetry)',
        battery: {
          level: typeof fallbackInfo?.batteryLevel === 'number' ? fallbackInfo.batteryLevel : null,
          charging: typeof fallbackInfo?.batteryCharging === 'boolean' ? fallbackInfo.batteryCharging : null,
          temperatureC: null,
          health: 'UNKNOWN',
          chargeSource: 'UNKNOWN',
          source: fallbackInfo ? 'android-native' : 'unavailable',
        },
        storage: { availableBytes: null, totalBytes: null, usedPercent: null, source: 'unavailable' },
        connectivity: {
          wifiConnected: null,
          mobileConnected: null,
          ethernetConnected: null,
          internetConnected: typeof navigator !== 'undefined' ? navigator.onLine : null,
          metered: null,
          effectiveType: null,
          source: 'unavailable',
        },
        device: {
          model: fallbackInfo?.model ?? null,
          manufacturer: null,
          androidVersion: fallbackInfo?.androidVersion ?? null,
          sdkInt: null,
          appVersionName: null,
          appVersionCode: null,
          deviceUptimeMs: null,
          appUptimeMs: Date.now() - appStartMs,
          source: fallbackInfo ? 'android-native' : 'unavailable',
        },
        backend,
        permissions: [
          {
            id: 'accessibility',
            label: 'Accessibility Service',
            androidPermission: 'BIND_ACCESSIBILITY_SERVICE',
            status: fallbackInfo ? (fallbackInfo.accessibilityEnabled ? 'GRANTED' : 'NOT_GRANTED') : 'UNKNOWN',
            source: fallbackInfo ? 'android-native' : 'unavailable',
            requiredFor: REQUIRED_FOR_MAP.accessibility.requiredFor,
            detail: 'Reported via legacy getDeviceInfo().',
            settingsScreen: 'accessibility',
            canOpenSettings: true,
          },
          {
            id: 'notification_listener',
            label: 'Notification Listener',
            androidPermission: 'BIND_NOTIFICATION_LISTENER_SERVICE',
            status: fallbackInfo ? (fallbackInfo.notificationListenerEnabled ? 'GRANTED' : 'NOT_GRANTED') : 'UNKNOWN',
            source: fallbackInfo ? 'android-native' : 'unavailable',
            requiredFor: REQUIRED_FOR_MAP.notification_listener.requiredFor,
            detail: 'Reported via legacy getDeviceInfo().',
            settingsScreen: 'notification-listener',
            canOpenSettings: true,
          },
          {
            id: 'overlay',
            label: 'Display Over Other Apps',
            androidPermission: 'android.permission.SYSTEM_ALERT_WINDOW',
            status: fallbackInfo ? (fallbackInfo.overlayGranted ? 'GRANTED' : 'NOT_GRANTED') : 'UNKNOWN',
            source: fallbackInfo ? 'android-native' : 'unavailable',
            requiredFor: REQUIRED_FOR_MAP.overlay.requiredFor,
            detail: 'Reported via legacy getDeviceInfo().',
            settingsScreen: 'overlay',
            canOpenSettings: true,
          },
        ],
        alerts: [],
        signals: [],
      };
      report.alerts = evaluateDeviceAlerts(report);
      return report;
    }

    // --- Web / PWA mode (real browser APIs only) ---
    let batteryLevel: number | null = null;
    let batteryCharging: boolean | null = null;
    let batterySource: 'web-api' | 'unavailable' = 'unavailable';
    if (typeof navigator !== 'undefined') {
      const navAny = navigator as Navigator & {
        getBattery?: () => Promise<{ level: number; charging: boolean }>;
        connection?: { type?: string; effectiveType?: string; saveData?: boolean };
      };
      if (typeof navAny.getBattery === 'function') {
        try {
          const bat = await navAny.getBattery();
          batteryLevel = Math.round(bat.level * 100);
          batteryCharging = bat.charging;
          batterySource = 'web-api';
        } catch {
          // Blocked by browser
        }
      }
    }

    let totalBytes: number | null = null;
    let availableBytes: number | null = null;
    let usedPercent: number | null = null;
    let storageSource: 'web-api' | 'unavailable' = 'unavailable';
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        if (typeof est.quota === 'number' && est.quota > 0) {
          totalBytes = est.quota;
          const usage = typeof est.usage === 'number' ? est.usage : 0;
          availableBytes = Math.max(0, est.quota - usage);
          usedPercent = Math.round((usage / est.quota) * 100);
          storageSource = 'web-api';
        }
      } catch {
        // Storage estimate unavailable
      }
    }

    const navConn =
      typeof navigator !== 'undefined'
        ? (navigator as Navigator & { connection?: { type?: string; effectiveType?: string } }).connection
        : undefined;
    const online = typeof navigator !== 'undefined' ? navigator.onLine : null;
    const connType = navConn?.type ?? null;
    const permissions = await probeWebPermissions();

    const signals: DeviceContextSignal[] = [];
    if (online !== null) {
      signals.push({ key: 'connectivity.internet', value: online, confidence: 0.9, observedAt: capturedAt });
    }
    if (batteryLevel !== null) {
      signals.push({ key: 'battery.level', value: batteryLevel, confidence: 0.9, observedAt: capturedAt });
    }

    const report: DeviceIntelligenceReport = {
      capturedAt,
      platform: 'web-pwa',
      dataSourceSummary: 'Web/PWA Browser APIs (Android-only sensors/permissions marked UNSUPPORTED or Not exposed)',
      battery: {
        level: batteryLevel,
        charging: batteryCharging,
        temperatureC: null, // Never exposed to browsers
        health: null, // Never exposed to browsers
        chargeSource: null,
        source: batterySource,
      },
      storage: {
        availableBytes,
        totalBytes,
        usedPercent,
        source: storageSource,
      },
      connectivity: {
        wifiConnected: connType === 'wifi' ? true : connType ? false : null,
        mobileConnected: connType === 'cellular' ? true : connType ? false : null,
        ethernetConnected: connType === 'ethernet' ? true : connType ? false : null,
        internetConnected: online,
        metered: null,
        effectiveType: navConn?.effectiveType ?? null,
        source: navConn || online !== null ? 'web-api' : 'unavailable',
      },
      device: {
        model: null,
        manufacturer: null,
        androidVersion: null,
        sdkInt: null,
        appVersionName: 'NEXUS 2.1 (web)',
        appVersionCode: null,
        deviceUptimeMs: null,
        appUptimeMs: Math.max(0, Date.now() - appStartMs),
        source: 'web-api',
      },
      backend,
      permissions,
      alerts: [],
      signals,
    };
    report.alerts = evaluateDeviceAlerts(report);
    return report;
  }

  async function getCapabilities(): Promise<DeviceCapabilityStatus[]> {
    const report = await captureDetailedReport();
    const list: DeviceCapabilityStatus[] = [];

    for (const p of report.permissions) {
      const id = mapCapabilityId(p.id);
      if (!id) continue;
      list.push({
        id,
        available: p.status !== 'UNSUPPORTED',
        granted: p.status === 'GRANTED',
        source: p.source,
        detail: `${p.status}${p.detail ? ` — ${p.detail}` : ''}`,
      });
    }

    list.push({
      id: 'battery',
      available: report.battery.level !== null,
      granted: report.battery.level !== null,
      source: report.battery.source,
      detail:
        report.battery.level !== null
          ? `${report.battery.level}%${report.battery.charging ? ' (charging)' : ''}`
          : 'Not exposed by platform',
    });

    list.push({
      id: 'connectivity',
      available: report.connectivity.internetConnected !== null,
      granted: report.connectivity.internetConnected === true,
      source: report.connectivity.source,
      detail:
        report.connectivity.internetConnected === true
          ? 'Online'
          : report.connectivity.internetConnected === false
            ? 'Offline'
            : 'Unknown',
    });

    return list;
  }

  async function captureSnapshot(): Promise<DeviceIntelligenceSnapshot> {
    const report = await captureDetailedReport();
    const capabilities = await getCapabilities();
    return {
      capturedAt: report.capturedAt,
      platform: report.platform,
      batteryLevel: report.battery.level,
      batteryCharging: report.battery.charging,
      online: report.backend.online || report.connectivity.internetConnected === true,
      capabilities,
      signals: report.signals,
    };
  }

  function openPermissionSettings(item: PermissionMonitorItem): boolean {
    if (!isNative()) return false;
    // Never claim a permission was granted — caller must re-probe on return/focus
    if (item.runtimeRequestType && item.status === 'NOT_GRANTED') {
      const requested = requestRuntime(item.runtimeRequestType);
      recordTimelineEvent({
        category: 'device',
        status: 'pending',
        title: `Permission prompt opened: ${item.label}`,
        summary: 'Awaiting owner action in Android dialog/settings (will re-verify on return).',
        source: 'DeviceIntelligence',
        metadata: { permissionId: item.id, method: 'runtime-prompt', returnedImmediate: requested },
      });
      return true;
    }
    const opened = openSettings(item.settingsScreen);
    recordTimelineEvent({
      category: 'device',
      status: opened ? 'pending' : 'failure',
      title: `Settings opened: ${item.label}`,
      summary: opened
        ? `Opened Android settings screen (${item.settingsScreen}). Status will be re-checked on return.`
        : `Failed to open settings screen (${item.settingsScreen}).`,
      source: 'DeviceIntelligence',
      metadata: { permissionId: item.id, settingsScreen: item.settingsScreen },
    });
    return opened;
  }

  return {
    descriptor,
    captureSnapshot,
    getCapabilities,
    captureDetailedReport,
    openPermissionSettings,
  };
}
