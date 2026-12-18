export interface InstalledAndroidApp {
  name: string;
  packageName: string;
}

export interface NativeDeviceInfo {
  model?: string;
  androidVersion?: string;
  batteryLevel?: number;
  batteryCharging?: boolean;
  mediaVolumePct?: number;
  brightnessPct?: number;
  torchOn?: boolean;
  overlayGranted?: boolean;
  accessibilityEnabled?: boolean;
  writeSettingsGranted?: boolean;
}

export type SystemSettingsScreen =
  | 'wifi'
  | 'bluetooth'
  | 'display'
  | 'sound'
  | 'battery'
  | 'storage'
  | 'location'
  | 'apps'
  | 'notifications'
  | 'accessibility'
  | 'overlay'
  | 'write-settings'
  | 'app-details'
  | 'settings';

export type NativeGlobalAction =
  | 'home'
  | 'back'
  | 'recents'
  | 'notifications'
  | 'quick-settings'
  | 'lock-screen'
  | 'screenshot'
  | 'power-dialog'
  | 'split-screen';

export type AudioStreamType = 'media' | 'ring' | 'alarm' | 'notification' | 'call';
export type MediaControlAction = 'play-pause' | 'next' | 'previous' | 'stop';
export type ScrollDirection = 'up' | 'down' | 'left' | 'right';
export type NativeRuntimePermissionType = 'microphone' | 'camera' | 'notifications' | 'call';

interface NexusNativeInterface {
  isNativeAndroid?: () => boolean;
  getInstalledApps?: () => string;
  launchAppByPackage?: (packageName: string) => boolean;
  launchAppByName?: (query: string) => string;
  openUrl?: (rawUrl: string) => boolean;
  searchWeb?: (query: string) => boolean;
  playYouTube?: (query: string, autoPlay: boolean) => boolean;
  searchInApp?: (appQuery: string, searchQuery: string) => string;
  navigateMaps?: (destination: string) => boolean;
  dialOrCall?: (phoneNumber: string, directCall: boolean) => boolean;
  openSms?: (phoneNumber: string, body: string) => boolean;
  sendWhatsApp?: (message: string) => boolean;
  setClockTimer?: (seconds: number, label: string) => boolean;
  setClockAlarm?: (hour24: number, minute: number, label: string) => boolean;
  adjustVolume?: (stream: string, delta: number) => number;
  setVolumePercent?: (stream: string, percent: number) => number;
  setMute?: (muted: boolean) => boolean;
  mediaControl?: (action: string) => boolean;
  canWriteSettings?: () => boolean;
  requestWriteSettingsPermission?: () => boolean;
  setBrightnessPercent?: (percent: number) => boolean;
  vibrate?: (durationMs: number) => boolean;
  openSystemSettings?: (screen: string) => boolean;
  hasTorch?: () => boolean;
  isTorchEnabled?: () => boolean;
  setTorchEnabled?: (enabled: boolean) => boolean;
  toggleTorch?: () => boolean;
  canDrawOverlays?: () => boolean;
  requestOverlayPermission?: () => boolean;
  isOverlayRunning?: () => boolean;
  setOverlayEnabled?: (enabled: boolean) => boolean;
  isAccessibilityEnabled?: () => boolean;
  openAccessibilitySettings?: () => boolean;
  performGlobalAction?: (action: string) => boolean;
  accessibilityScroll?: (direction: string) => boolean;
  accessibilityClickText?: (query: string) => boolean;
  accessibilityTypeText?: (text: string, submit: boolean) => boolean;
  accessibilityTapPercent?: (xPct: number, yPct: number) => boolean;
  getScreenSummary?: () => string;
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

export function openNativeUrl(url: string): boolean {
  const bridge = getBridge();
  if (!bridge?.openUrl) return false;
  try {
    return Boolean(bridge.openUrl(url));
  } catch {
    return false;
  }
}

export function searchNativeWeb(query: string): boolean {
  const bridge = getBridge();
  if (!bridge?.searchWeb) return false;
  try {
    return Boolean(bridge.searchWeb(query));
  } catch {
    return false;
  }
}

export function playNativeYouTube(query: string, autoPlay = true): boolean {
  const bridge = getBridge();
  if (!bridge?.playYouTube) return false;
  try {
    return Boolean(bridge.playYouTube(query, autoPlay));
  } catch {
    return false;
  }
}

export function searchNativeInApp(appQuery: string, searchQuery: string): string {
  const bridge = getBridge();
  if (!bridge?.searchInApp) return '';
  try {
    return bridge.searchInApp(appQuery, searchQuery) || '';
  } catch {
    return '';
  }
}

export function navigateNativeMaps(destination: string): boolean {
  const bridge = getBridge();
  if (!bridge?.navigateMaps) return false;
  try {
    return Boolean(bridge.navigateMaps(destination));
  } catch {
    return false;
  }
}

export function dialOrCallNative(phoneNumber: string, directCall = false): boolean {
  const bridge = getBridge();
  if (!bridge?.dialOrCall) return false;
  try {
    return Boolean(bridge.dialOrCall(phoneNumber, directCall));
  } catch {
    return false;
  }
}

export function openNativeSms(phoneNumber: string, body = ''): boolean {
  const bridge = getBridge();
  if (!bridge?.openSms) return false;
  try {
    return Boolean(bridge.openSms(phoneNumber, body));
  } catch {
    return false;
  }
}

export function sendNativeWhatsApp(message: string): boolean {
  const bridge = getBridge();
  if (!bridge?.sendWhatsApp) return false;
  try {
    return Boolean(bridge.sendWhatsApp(message));
  } catch {
    return false;
  }
}

export function setNativeClockTimer(seconds: number, label = ''): boolean {
  const bridge = getBridge();
  if (!bridge?.setClockTimer) return false;
  try {
    return Boolean(bridge.setClockTimer(seconds, label));
  } catch {
    return false;
  }
}

export function setNativeClockAlarm(hour24: number, minute: number, label = ''): boolean {
  const bridge = getBridge();
  if (!bridge?.setClockAlarm) return false;
  try {
    return Boolean(bridge.setClockAlarm(hour24, minute, label));
  } catch {
    return false;
  }
}

export function adjustNativeVolume(stream: AudioStreamType, delta: number): number {
  const bridge = getBridge();
  if (!bridge?.adjustVolume) return -1;
  try {
    return Number(bridge.adjustVolume(stream, delta));
  } catch {
    return -1;
  }
}

export function setNativeVolumePercent(stream: AudioStreamType, percent: number): number {
  const bridge = getBridge();
  if (!bridge?.setVolumePercent) return -1;
  try {
    return Number(bridge.setVolumePercent(stream, percent));
  } catch {
    return -1;
  }
}

export function setNativeMute(muted: boolean): boolean {
  const bridge = getBridge();
  if (!bridge?.setMute) return false;
  try {
    return Boolean(bridge.setMute(muted));
  } catch {
    return false;
  }
}

export function controlNativeMedia(action: MediaControlAction): boolean {
  const bridge = getBridge();
  if (!bridge?.mediaControl) return false;
  try {
    return Boolean(bridge.mediaControl(action));
  } catch {
    return false;
  }
}

export function canWriteNativeSettings(): boolean {
  const bridge = getBridge();
  if (!bridge?.canWriteSettings) return false;
  try {
    return Boolean(bridge.canWriteSettings());
  } catch {
    return false;
  }
}

export function requestNativeWriteSettingsPermission(): boolean {
  const bridge = getBridge();
  if (!bridge?.requestWriteSettingsPermission) return false;
  try {
    return Boolean(bridge.requestWriteSettingsPermission());
  } catch {
    return false;
  }
}

export function setNativeBrightness(percent: number): boolean {
  const bridge = getBridge();
  if (!bridge?.setBrightnessPercent) return false;
  try {
    return Boolean(bridge.setBrightnessPercent(percent));
  } catch {
    return false;
  }
}

export function vibrateNativeDevice(durationMs = 80): boolean {
  const bridge = getBridge();
  if (!bridge?.vibrate) return false;
  try {
    return Boolean(bridge.vibrate(durationMs));
  } catch {
    return false;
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

export function toggleNativeTorch(): boolean {
  const bridge = getBridge();
  if (bridge?.toggleTorch) {
    try {
      return Boolean(bridge.toggleTorch());
    } catch {
      return false;
    }
  }
  return setNativeTorch(!isNativeTorchOn());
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

export function accessibilityScrollNative(direction: ScrollDirection): boolean {
  const bridge = getBridge();
  if (!bridge?.accessibilityScroll) return false;
  try {
    return Boolean(bridge.accessibilityScroll(direction));
  } catch {
    return false;
  }
}

export function accessibilityClickTextNative(query: string): boolean {
  const bridge = getBridge();
  if (!bridge?.accessibilityClickText) return false;
  try {
    return Boolean(bridge.accessibilityClickText(query));
  } catch {
    return false;
  }
}

export function accessibilityTypeTextNative(text: string, submit = true): boolean {
  const bridge = getBridge();
  if (!bridge?.accessibilityTypeText) return false;
  try {
    return Boolean(bridge.accessibilityTypeText(text, submit));
  } catch {
    return false;
  }
}

export function accessibilityTapPercentNative(xPct: number, yPct: number): boolean {
  const bridge = getBridge();
  if (!bridge?.accessibilityTapPercent) return false;
  try {
    return Boolean(bridge.accessibilityTapPercent(xPct, yPct));
  } catch {
    return false;
  }
}

export function getNativeScreenSummary(): string {
  const bridge = getBridge();
  if (!bridge?.getScreenSummary) return '';
  try {
    return bridge.getScreenSummary() || '';
  } catch {
    return '';
  }
}

export function requestNativeRuntimePermission(
  permissionType: NativeRuntimePermissionType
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
  permissionType: NativeRuntimePermissionType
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
