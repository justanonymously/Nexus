export interface InstalledAndroidApp {
  name: string;
  packageName: string;
}

export interface NativeDeviceInfo {
  model?: string;
  androidVersion?: string;
  batteryLevel?: number;
  batteryCharging?: boolean;
}

export type SystemSettingsScreen =
  | 'wifi'
  | 'bluetooth'
  | 'settings'
  | 'display'
  | 'accessibility'
  | 'overlay'
  | 'app-details';

export type NativeGlobalAction =
  | 'home'
  | 'back'
  | 'recents'
  | 'notifications'
  | 'quick-settings';

interface NexusNativeInterface {
  isNativeAndroid?: () => boolean;
  getInstalledApps?: () => string;
  launchAppByPackage?: (packageName: string) => boolean;
  launchAppByName?: (query: string) => string;
  openSystemSettings?: (screen: string) => boolean;
  hasTorch?: () => boolean;
  isTorchEnabled?: () => boolean;
  setTorchEnabled?: (enabled: boolean) => boolean;
  canDrawOverlays?: () => boolean;
  requestOverlayPermission?: () => boolean;
  isOverlayRunning?: () => boolean;
  setOverlayEnabled?: (enabled: boolean) => boolean;
  isAccessibilityEnabled?: () => boolean;
  openAccessibilitySettings?: () => boolean;
  performGlobalAction?: (action: string) => boolean;
  requestRuntimePermission?: (permissionType: string) => boolean;
  hasRuntimePermission?: (permissionType: string) => boolean;
  isNativeTtsAvailable?: () => boolean;
  speakNative?: (text: string, rate: number, pitch: number) => boolean;
  stopNativeSpeech?: () => void;
  scheduleNativeAlarm?: (
    id: string,
    title: string,
    note: string,
    triggerAtMs: number
  ) => boolean;
  cancelNativeAlarm?: (id: string) => void;
  getDeviceInfo?: () => string;
}

const SERVER_URL_STORAGE_KEY = 'nexus_apk_server_url_v1';
export const DEFAULT_HOSTED_SERVER_URL =
  'https://ais-pre-kf5zw6fsyep4ftb44jym2z-275275019430.asia-southeast1.run.app';

function getBridge(): NexusNativeInterface | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { NexusNative?: NexusNativeInterface };
  return win.NexusNative ?? null;
}

export function isNativeAndroidApk(): boolean {
  const bridge = getBridge();
  if (bridge && typeof bridge.isNativeAndroid === 'function') {
    try {
      return Boolean(bridge.isNativeAndroid());
    } catch {
      return true;
    }
  }
  return (
    typeof window !== 'undefined' &&
    window.location.hostname === 'appassets.androidplatform.net'
  );
}

export function getApiBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const saved = window.localStorage.getItem(SERVER_URL_STORAGE_KEY)?.trim() ?? '';
    if (saved) return saved.replace(/\/+$/, '');
  } catch {
    // Ignore storage read errors
  }
  if (isNativeAndroidApk()) {
    return DEFAULT_HOSTED_SERVER_URL;
  }
  return '';
}

export function setApiBaseUrl(url: string): void {
  if (typeof window === 'undefined') return;
  const normalized = url.trim().replace(/\/+$/, '');
  try {
    if (!normalized) {
      window.localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SERVER_URL_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage errors
  }
}

export function apiUrl(path: string): string {
  const base = getApiBaseUrl();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function getNativeInstalledApps(): InstalledAndroidApp[] {
  const bridge = getBridge();
  if (!bridge?.getInstalledApps) return [];
  try {
    const raw = bridge.getInstalledApps();
    const parsed = JSON.parse(raw) as InstalledAndroidApp[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function launchNativePackage(packageName: string): boolean {
  const bridge = getBridge();
  if (!bridge?.launchAppByPackage) return false;
  try {
    return Boolean(bridge.launchAppByPackage(packageName));
  } catch {
    return false;
  }
}

export function launchNativeAppByName(query: string): string {
  const bridge = getBridge();
  if (!bridge?.launchAppByName) return '';
  try {
    return bridge.launchAppByName(query) || '';
  } catch {
    return '';
  }
}

export function openNativeSystemSettings(screen: SystemSettingsScreen): boolean {
  const bridge = getBridge();
  if (!bridge?.openSystemSettings) return false;
  try {
    return Boolean(bridge.openSystemSettings(screen));
  } catch {
    return false;
  }
}

export function hasNativeTorch(): boolean {
  const bridge = getBridge();
  if (!bridge?.hasTorch) return false;
  try {
    return Boolean(bridge.hasTorch());
  } catch {
    return false;
  }
}

export function isNativeTorchOn(): boolean {
  const bridge = getBridge();
  if (!bridge?.isTorchEnabled) return false;
  try {
    return Boolean(bridge.isTorchEnabled());
  } catch {
    return false;
  }
}

export function setNativeTorch(enabled: boolean): boolean {
  const bridge = getBridge();
  if (!bridge?.setTorchEnabled) return false;
  try {
    return Boolean(bridge.setTorchEnabled(enabled));
  } catch {
    return false;
  }
}

export function canDrawNativeOverlays(): boolean {
  const bridge = getBridge();
  if (!bridge?.canDrawOverlays) return false;
  try {
    return Boolean(bridge.canDrawOverlays());
  } catch {
    return false;
  }
}

export function requestNativeOverlayPermission(): boolean {
  const bridge = getBridge();
  if (!bridge?.requestOverlayPermission) return false;
  try {
    return Boolean(bridge.requestOverlayPermission());
  } catch {
    return false;
  }
}

export function isNativeOverlayRunning(): boolean {
  const bridge = getBridge();
  if (!bridge?.isOverlayRunning) return false;
  try {
    return Boolean(bridge.isOverlayRunning());
  } catch {
    return false;
  }
}

export function setNativeOverlayEnabled(enabled: boolean): boolean {
  const bridge = getBridge();
  if (!bridge?.setOverlayEnabled) return false;
  try {
    return Boolean(bridge.setOverlayEnabled(enabled));
  } catch {
    return false;
  }
}

export function isNativeAccessibilityEnabled(): boolean {
  const bridge = getBridge();
  if (!bridge?.isAccessibilityEnabled) return false;
  try {
    return Boolean(bridge.isAccessibilityEnabled());
  } catch {
    return false;
  }
}

export function openNativeAccessibilitySettings(): boolean {
  const bridge = getBridge();
  if (!bridge?.openAccessibilitySettings) return false;
  try {
    return Boolean(bridge.openAccessibilitySettings());
  } catch {
    return false;
  }
}

export function performNativeGlobalAction(action: NativeGlobalAction): boolean {
  const bridge = getBridge();
  if (!bridge?.performGlobalAction) return false;
  try {
    return Boolean(bridge.performGlobalAction(action));
  } catch {
    return false;
  }
}

export function requestNativeRuntimePermission(
  permissionType: 'microphone' | 'camera' | 'notifications'
): boolean {
  const bridge = getBridge();
  if (!bridge?.requestRuntimePermission) return false;
  try {
    return Boolean(bridge.requestRuntimePermission(permissionType));
  } catch {
    return false;
  }
}

export function hasNativeRuntimePermission(
  permissionType: 'microphone' | 'camera' | 'notifications'
): boolean {
  const bridge = getBridge();
  if (!bridge?.hasRuntimePermission) return false;
  try {
    return Boolean(bridge.hasRuntimePermission(permissionType));
  } catch {
    return false;
  }
}

export function isNativeTtsAvailable(): boolean {
  const bridge = getBridge();
  if (!bridge?.isNativeTtsAvailable) return false;
  try {
    return Boolean(bridge.isNativeTtsAvailable());
  } catch {
    return false;
  }
}

export function speakNativeTts(
  text: string,
  rate = 0.98,
  pitch = 0.78
): boolean {
  const bridge = getBridge();
  if (!bridge?.speakNative) return false;
  try {
    return Boolean(bridge.speakNative(text, rate, pitch));
  } catch {
    return false;
  }
}

export function stopNativeTts(): void {
  const bridge = getBridge();
  if (!bridge?.stopNativeSpeech) return;
  try {
    bridge.stopNativeSpeech();
  } catch {
    // Ignore stop errors
  }
}

export function scheduleNativeAlarm(
  id: string,
  title: string,
  note: string,
  dueIso: string
): boolean {
  const bridge = getBridge();
  if (!bridge?.scheduleNativeAlarm) return false;
  const triggerAtMs = new Date(dueIso).getTime();
  if (Number.isNaN(triggerAtMs)) return false;
  try {
    return Boolean(bridge.scheduleNativeAlarm(id, title, note, triggerAtMs));
  } catch {
    return false;
  }
}

export function cancelNativeAlarm(id: string): void {
  const bridge = getBridge();
  if (!bridge?.cancelNativeAlarm) return;
  try {
    bridge.cancelNativeAlarm(id);
  } catch {
    // Ignore native alarm cancel errors
  }
}

export function getNativeDeviceInfo(): NativeDeviceInfo | null {
  const bridge = getBridge();
  if (!bridge?.getDeviceInfo) return null;
  try {
    return JSON.parse(bridge.getDeviceInfo()) as NativeDeviceInfo;
  } catch {
    return null;
  }
}
