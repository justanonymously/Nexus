import type {
  AppUsageStat,
  ArpDevice,
  ChargingTelemetry,
  InboxMessage,
  MacroRecordedStep,
  ScreenDump,
  StorageFileEntry,
  SystemDiagnostics,
} from './types.ts';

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
  notificationListenerEnabled?: boolean;
  usageStatsGranted?: boolean;
  storageManageGranted?: boolean;
  airGesturesArmed?: boolean;
  sentryArmed?: boolean;
  liveMonitorEnabled?: boolean;
}

export type NativePermissionStatus =
  | 'GRANTED'
  | 'NOT_GRANTED'
  | 'RESTRICTED'
  | 'UNSUPPORTED'
  | 'UNKNOWN';

export interface NativePermissionEntry {
  id: string;
  label: string;
  androidPermission: string;
  status: NativePermissionStatus;
  settingsScreen: SystemSettingsScreen;
  detail?: string;
}

export interface NativeDeviceIntelligenceReport {
  capturedAt?: number;
  model?: string;
  manufacturer?: string;
  androidVersion?: string;
  sdkInt?: number;
  appVersionName?: string;
  appVersionCode?: number;
  deviceUptimeMs?: number;
  appUptimeMs?: number;
  batteryLevel?: number;
  batteryCharging?: boolean;
  batteryTemperatureC?: number;
  batteryHealth?: 'GOOD' | 'OVERHEAT' | 'DEAD' | 'OVER_VOLTAGE' | 'COLD' | 'UNSPECIFIED_FAILURE' | 'UNKNOWN';
  chargeSource?: 'AC' | 'USB' | 'WIRELESS' | 'BATTERY' | 'UNKNOWN';
  totalStorageBytes?: number;
  availableStorageBytes?: number;
  wifiConnected?: boolean;
  mobileConnected?: boolean;
  ethernetConnected?: boolean;
  internetConnected?: boolean;
  metered?: boolean;
  permissions?: NativePermissionEntry[];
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
  | 'usage-access'
  | 'notification-listener'
  | 'battery-optimization'
  | 'storage-manage'
  | 'exact-alarm'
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
export type NativeRuntimePermissionType =
  | 'microphone'
  | 'camera'
  | 'notifications'
  | 'call'
  | 'read_sms'
  | 'read_contacts';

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
  updateOverlayAgentState?: (
    task: string,
    action: string,
    step: number,
    maxSteps: number,
    running: boolean
  ) => boolean;
  isAccessibilityEnabled?: () => boolean;
  openAccessibilitySettings?: () => boolean;
  performGlobalAction?: (action: string) => boolean;
  accessibilityScroll?: (direction: string) => boolean;
  accessibilityClickText?: (query: string) => boolean;
  accessibilityTypeText?: (text: string, submit: boolean) => boolean;
  accessibilityTapPercent?: (xPct: number, yPct: number) => boolean;
  accessibilityClickAt?: (x: number, y: number) => boolean;
  accessibilitySwipe?: (
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    durationMs: number
  ) => boolean;
  dumpScreenJson?: () => string;
  getScreenSummary?: () => string;
  startMacroRecording?: () => boolean;
  stopMacroRecordingJson?: () => string;
  isMacroRecording?: () => boolean;
  clearBackgroundTasks?: () => boolean;
  setLiveMonitorEnabled?: (enabled: boolean) => boolean;
  isLiveMonitorEnabled?: () => boolean;
  isNotificationListenerEnabled?: () => boolean;
  openNotificationListenerSettings?: () => boolean;
  getEmailNotifications?: () => string;
  getSmsMessages?: (limit: number) => string;
  getChargingTelemetry?: () => string;
  getSystemDiagnostics?: () => string;
  hasUsageStatsPermission?: () => boolean;
  openUsageStatsSettings?: () => boolean;
  getAppUsageStats?: () => string;
  getNetworkArpTable?: () => string;
  startAirGestures?: () => boolean;
  stopAirGestures?: () => boolean;
  isAirGesturesArmed?: () => boolean;
  startSentryMode?: () => boolean;
  stopSentryMode?: () => boolean;
  isSentryArmed?: () => boolean;
  hasStorageManagePermission?: () => boolean;
  openStorageManageSettings?: () => boolean;
  manageStorageFile?: (
    action: string,
    folder: string,
    fileName: string,
    content: string,
    append: boolean
  ) => string;
  requestRuntimePermission?: (permissionType: string) => boolean;
  hasRuntimePermission?: (permissionType: string) => boolean;
  isNativeTtsAvailable?: () => boolean;
  speakNative?: (text: string, rate: number, pitch: number) => boolean;
  speakNativeQueued?: (text: string, rate: number, pitch: number, flush: boolean) => boolean;
  stopNativeSpeech?: () => void;
  scheduleNativeAlarm?: (
    id: string,
    title: string,
    note: string,
    triggerAtMs: number
  ) => boolean;
  cancelNativeAlarm?: (id: string) => void;
  getDeviceInfo?: () => string;
  getDeviceIntelligenceReport?: () => string;
  getBrightnessPercent?: () => number;
  getBridgeMetadata?: () => string;
  getConnectivityStatus?: () => string;
  getNativeCapabilities?: () => string;
  getAccessibilityStatus?: () => string;
  getForegroundAppContext?: () => string;
  getNotificationSummary?: () => string;
  getNotificationsFiltered?: (packageFilter: string, limit: number) => string;
  dismissNotificationByKey?: (key: string) => boolean;
  triggerNotificationAction?: (key: string, actionIndex: number) => boolean;
  scheduleWorkManagerTask?: (
    taskId: string,
    taskType: string,
    title: string,
    note: string,
    delaySeconds: number,
    requiresNetwork: boolean,
    requiresBatteryNotLow: boolean
  ) => string;
  cancelWorkManagerTask?: (taskId: string) => boolean;
  getWorkManagerTasks?: () => string;
  isBatteryOptimizationIgnored?: () => boolean;
  executeTypedCommand?: (commandJson: string) => string;
  executeTypedCommandAsync?: (commandJson: string) => string;
  cancelTypedCommand?: (requestId: string) => string;
  consumePendingCommandResults?: () => string;
  notifyJsBridgeReady?: () => string;
  speakNativeWithOptions?: (
    text: string,
    rate: number,
    pitch: number,
    volume: number,
    language: string,
    flush: boolean
  ) => boolean;
  getVoiceCapabilities?: () => string;
  startVoiceListening?: (configJson: string) => string;
  stopVoiceListening?: () => boolean;
  cancelVoiceListening?: () => boolean;
  stopForegroundVoiceSession?: () => boolean;
  getVisionCapabilities?: () => string;
  pickImageFromPhotoPicker?: () => boolean;
  pickDocumentFromStorage?: () => boolean;
  getProtectedScreenContext?: () => string;
  getLocalLlmStatus?: () => string;
  startLocalModelDownload?: (modelId: string, customUrlJson: string) => string;
  cancelLocalModelDownload?: () => string;
  pickLocalModelFile?: () => boolean;
  deleteLocalModel?: (modelId: string) => string;
  loadLocalModel?: (modelId: string, preferGpu: boolean) => string;
  unloadLocalModel?: () => string;
  startLocalInference?: (requestJson: string) => string;
  cancelLocalInference?: (requestId: string) => string;
}

const SERVER_URL_STORAGE_KEY = 'nexus_apk_server_url_v1';
export const DEFAULT_HOSTED_SERVER_URL =
  'https://nexus-personal-assistant.ai.studio';

export interface BridgeErrorEvent {
  action: string;
  message: string;
  timestamp: string;
}

const bridgeErrorHistory: BridgeErrorEvent[] = [];

export function getRecentBridgeErrors(): BridgeErrorEvent[] {
  return [...bridgeErrorHistory];
}

export function clearRecentBridgeErrors(): void {
  bridgeErrorHistory.length = 0;
}

export function reportBridgeError(action: string, err: unknown): void {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : `Native bridge call "${action}" failed.`;
  const entry: BridgeErrorEvent = {
    action,
    message,
    timestamp: new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }),
  };
  bridgeErrorHistory.unshift(entry);
  if (bridgeErrorHistory.length > 25) bridgeErrorHistory.pop();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('nexus-bridge-error', { detail: entry }));
  }
}

export function subscribeBridgeErrors(
  handler: (event: BridgeErrorEvent) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<BridgeErrorEvent>;
    if (custom.detail) handler(custom.detail);
  };
  window.addEventListener('nexus-bridge-error', listener);
  return () => window.removeEventListener('nexus-bridge-error', listener);
}

export function getNativeBridgeStatus(): {
  available: boolean;
  isApk: boolean;
  methodCount: number;
  recentErrorCount: number;
} {
  const bridge = getBridge();
  const isApk = isNativeAndroidApk();
  if (!bridge) {
    return {
      available: false,
      isApk,
      methodCount: 0,
      recentErrorCount: bridgeErrorHistory.length,
    };
  }
  const methods = Object.keys(bridge).filter(
    (k) => typeof (bridge as Record<string, unknown>)[k] === 'function'
  );
  return {
    available: true,
    isApk,
    methodCount: methods.length || 30,
    recentErrorCount: bridgeErrorHistory.length,
  };
}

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
    window.location?.hostname === 'appassets.androidplatform.net'
  );
}

export const isNativeAndroid = isNativeAndroidApk;

const LOCAL_DEV_SERVER_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
  '::1',
  '10.0.2.2',
]);

export interface ServerUrlValidationResult {
  valid: boolean;
  normalized: string;
  error?: string;
}

export function validateServerBaseUrl(rawUrl: string): ServerUrlValidationResult {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      normalized: '',
      error: 'Enter a valid URL (for example, https://your-nexus-server.example).',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalized: '',
      error: 'Server URL must not contain embedded username or password credentials.',
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      valid: false,
      normalized: '',
      error: 'Server base URL must not include query parameters or fragments.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return {
      valid: false,
      normalized: '',
      error: 'Server URL must specify a valid hostname.',
    };
  }

  if (parsed.protocol === 'https:') {
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return {
      valid: true,
      normalized: `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`,
    };
  }

  if (parsed.protocol === 'http:') {
    if (!LOCAL_DEV_SERVER_HOSTS.has(host)) {
      return {
        valid: false,
        normalized: '',
        error: 'HTTPS is required for non-local backend URLs (HTTP is only allowed for localhost / 127.0.0.1 / 10.0.2.2).',
      };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return {
      valid: true,
      normalized: `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`,
    };
  }

  return {
    valid: false,
    normalized: '',
    error: `Unsupported URL scheme "${parsed.protocol}". Use https:// (or http:// for localhost development).`,
  };
}

export function getApiBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const saved = window.localStorage.getItem(SERVER_URL_STORAGE_KEY)?.trim() ?? '';
    if (saved) {
      const checked = validateServerBaseUrl(saved);
      if (checked.valid && checked.normalized) {
        return checked.normalized;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  if (isNativeAndroidApk()) {
    return DEFAULT_HOSTED_SERVER_URL;
  }
  return '';
}

export function setApiBaseUrl(url: string): { ok: boolean; normalized: string; error?: string } {
  const checked = validateServerBaseUrl(url);
  if (!checked.valid) {
    reportBridgeError('setApiBaseUrl', checked.error ?? 'Invalid backend URL.');
    return { ok: false, normalized: '', error: checked.error };
  }
  if (typeof window === 'undefined') {
    return { ok: true, normalized: checked.normalized };
  }
  try {
    if (!checked.normalized) {
      window.localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SERVER_URL_STORAGE_KEY, checked.normalized);
    }
    return { ok: true, normalized: checked.normalized };
  } catch (err) {
    reportBridgeError('setApiBaseUrl', err);
    return {
      ok: false,
      normalized: '',
      error: err instanceof Error ? err.message : 'Unable to save server URL.',
    };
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

export function updateNativeOverlayAgentState(
  task: string,
  action: string,
  step: number,
  maxSteps: number,
  running: boolean
): boolean {
  const bridge = getBridge();
  if (!bridge?.updateOverlayAgentState) return false;
  try {
    return Boolean(
      bridge.updateOverlayAgentState(
        task,
        action,
        Math.max(0, Math.round(step)),
        Math.max(1, Math.round(maxSteps)),
        running
      )
    );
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
  pitch = 0.78,
  flush = true
): boolean {
  const bridge = getBridge();
  if (!bridge) return false;
  try {
    if (bridge.speakNativeQueued) {
      return Boolean(bridge.speakNativeQueued(text, rate, pitch, flush));
    }
    if (bridge.speakNative) {
      return Boolean(bridge.speakNative(text, rate, pitch));
    }
    return false;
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

export function getNativeDeviceIntelligenceReport(): NativeDeviceIntelligenceReport | null {
  const bridge = getBridge();
  if (!bridge?.getDeviceIntelligenceReport) return null;
  try {
    const raw = bridge.getDeviceIntelligenceReport();
    if (!raw || raw === '{}') return null;
    const parsed = JSON.parse(raw) as NativeDeviceIntelligenceReport;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    reportBridgeError('getDeviceIntelligenceReport', err);
    return null;
  }
}

export function dumpScreenNative(): ScreenDump {
  const bridge = getBridge();
  if (!bridge?.dumpScreenJson) {
    return { error: 'APK_ONLY', nodes: [] };
  }
  try {
    const parsed = JSON.parse(bridge.dumpScreenJson()) as ScreenDump;
    return {
      ...parsed,
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
    };
  } catch {
    return { error: 'PARSE_ERROR', nodes: [] };
  }
}

export function accessibilityClickAtNative(x: number, y: number): boolean {
  const bridge = getBridge();
  if (!bridge?.accessibilityClickAt) return false;
  try {
    return Boolean(bridge.accessibilityClickAt(x, y));
  } catch {
    return false;
  }
}

export function accessibilitySwipeNative(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  durationMs = 340
): boolean {
  const bridge = getBridge();
  if (!bridge?.accessibilitySwipe) return false;
  try {
    return Boolean(bridge.accessibilitySwipe(startX, startY, endX, endY, durationMs));
  } catch {
    return false;
  }
}

export function startMacroRecordingNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.startMacroRecording) return false;
  try {
    return Boolean(bridge.startMacroRecording());
  } catch {
    return false;
  }
}

export function stopMacroRecordingNative(): MacroRecordedStep[] {
  const bridge = getBridge();
  if (!bridge?.stopMacroRecordingJson) return [];
  try {
    const parsed = JSON.parse(bridge.stopMacroRecordingJson()) as MacroRecordedStep[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function isMacroRecordingNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.isMacroRecording) return false;
  try {
    return Boolean(bridge.isMacroRecording());
  } catch {
    return false;
  }
}

export function clearBackgroundTasksNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.clearBackgroundTasks) return false;
  try {
    return Boolean(bridge.clearBackgroundTasks());
  } catch {
    return false;
  }
}

export function setLiveMonitorEnabledNative(enabled: boolean): boolean {
  const bridge = getBridge();
  if (!bridge?.setLiveMonitorEnabled) return false;
  try {
    return Boolean(bridge.setLiveMonitorEnabled(enabled));
  } catch {
    return false;
  }
}

export function isLiveMonitorEnabledNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.isLiveMonitorEnabled) return false;
  try {
    return Boolean(bridge.isLiveMonitorEnabled());
  } catch {
    return false;
  }
}

export function isNotificationListenerEnabledNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.isNotificationListenerEnabled) return false;
  try {
    return Boolean(bridge.isNotificationListenerEnabled());
  } catch {
    return false;
  }
}

export function openNotificationListenerSettingsNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.openNotificationListenerSettings) return false;
  try {
    return Boolean(bridge.openNotificationListenerSettings());
  } catch {
    return false;
  }
}

export function getEmailNotificationsNative(): InboxMessage[] {
  const bridge = getBridge();
  if (!bridge?.getEmailNotifications) return [];
  try {
    const parsed = JSON.parse(bridge.getEmailNotifications()) as InboxMessage[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getSmsMessagesNative(limit = 15): InboxMessage[] {
  const bridge = getBridge();
  if (!bridge?.getSmsMessages) return [];
  try {
    const parsed = JSON.parse(bridge.getSmsMessages(limit)) as InboxMessage[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getChargingTelemetryNative(): ChargingTelemetry | null {
  const bridge = getBridge();
  if (!bridge?.getChargingTelemetry) return null;
  try {
    const parsed = JSON.parse(bridge.getChargingTelemetry()) as ChargingTelemetry;
    return typeof parsed.batteryLevel === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

export function getSystemDiagnosticsNative(): SystemDiagnostics | null {
  const bridge = getBridge();
  if (!bridge?.getSystemDiagnostics) return null;
  try {
    const parsed = JSON.parse(bridge.getSystemDiagnostics()) as SystemDiagnostics;
    return typeof parsed.totalRamMb === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

export function hasUsageStatsPermissionNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.hasUsageStatsPermission) return false;
  try {
    return Boolean(bridge.hasUsageStatsPermission());
  } catch {
    return false;
  }
}

export function openUsageStatsSettingsNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.openUsageStatsSettings) return false;
  try {
    return Boolean(bridge.openUsageStatsSettings());
  } catch {
    return false;
  }
}

export function getAppUsageStatsNative(): AppUsageStat[] {
  const bridge = getBridge();
  if (!bridge?.getAppUsageStats) return [];
  try {
    const parsed = JSON.parse(bridge.getAppUsageStats()) as AppUsageStat[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getNetworkArpTableNative(): ArpDevice[] {
  const bridge = getBridge();
  if (!bridge?.getNetworkArpTable) return [];
  try {
    const parsed = JSON.parse(bridge.getNetworkArpTable()) as ArpDevice[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function startAirGesturesNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.startAirGestures) return false;
  try {
    return Boolean(bridge.startAirGestures());
  } catch {
    return false;
  }
}

export function stopAirGesturesNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.stopAirGestures) return false;
  try {
    return Boolean(bridge.stopAirGestures());
  } catch {
    return false;
  }
}

export function isAirGesturesArmedNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.isAirGesturesArmed) return false;
  try {
    return Boolean(bridge.isAirGesturesArmed());
  } catch {
    return false;
  }
}

export function startSentryModeNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.startSentryMode) return false;
  try {
    return Boolean(bridge.startSentryMode());
  } catch {
    return false;
  }
}

export function stopSentryModeNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.stopSentryMode) return false;
  try {
    return Boolean(bridge.stopSentryMode());
  } catch {
    return false;
  }
}

export function isSentryArmedNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.isSentryArmed) return false;
  try {
    return Boolean(bridge.isSentryArmed());
  } catch {
    return false;
  }
}

export function hasStorageManagePermissionNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.hasStorageManagePermission) return false;
  try {
    return Boolean(bridge.hasStorageManagePermission());
  } catch {
    return false;
  }
}

export function openStorageManageSettingsNative(): boolean {
  const bridge = getBridge();
  if (!bridge?.openStorageManageSettings) return false;
  try {
    return Boolean(bridge.openStorageManageSettings());
  } catch {
    return false;
  }
}

export function manageStorageFileNative(
  action: 'list' | 'create' | 'write' | 'read' | 'delete',
  folder: string,
  fileName = '',
  content = '',
  append = false
): {
  success: boolean;
  message?: string;
  folder?: string;
  path?: string;
  content?: string;
  size?: number;
  files?: StorageFileEntry[];
} {
  const bridge = getBridge();
  if (!bridge?.manageStorageFile) {
    return {
      success: false,
      message: 'Phone storage file management requires the native Android APK.',
    };
  }
  try {
    return JSON.parse(
      bridge.manageStorageFile(action, folder, fileName, content, append)
    ) as {
      success: boolean;
      message?: string;
      folder?: string;
      path?: string;
      content?: string;
      size?: number;
      files?: StorageFileEntry[];
    };
  } catch {
    return { success: false, message: 'Failed to parse storage response.' };
  }
}

export function subscribeNativeEvents(
  handler: (eventType: string, data: Record<string, unknown>) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<{ type?: string; data?: Record<string, unknown> }>;
    const detail = custom.detail;
    if (detail?.type) {
      handler(detail.type, detail.data ?? {});
    }
  };
  window.addEventListener('nexus-native-event', listener);
  return () => window.removeEventListener('nexus-native-event', listener);
}

export type NativeEventType =
  | 'app_lifecycle'
  | 'battery_changed'
  | 'power_connected'
  | 'power_disconnected'
  | 'connectivity_changed'
  | 'permission_changed'
  | 'notification_posted'
  | 'notification_removed'
  | 'native_task_update'
  | 'command_result'
  | 'deep_link_received'
  | 'screen_monitor_tick'
  | 'air_gesture'
  | 'sentry_breach'
  | 'voice_state'
  | 'voice_partial'
  | 'voice_final'
  | 'voice_rms'
  | 'voice_error'
  | 'voice_audio_focus'
  | 'tts_state'
  | 'vision_media_picked'
  | 'vision_media_cancelled'
  | 'vision_error'
  | 'local_llm_state'
  | 'local_llm_download_progress'
  | 'local_llm_stream';

export function getNativeBridgeMetadataRaw(): Record<string, unknown> | null {
  const bridge = getBridge();
  if (!bridge?.getBridgeMetadata) return null;
  try {
    const parsed = JSON.parse(bridge.getBridgeMetadata()) as Record<string, unknown>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    reportBridgeError('getBridgeMetadata', err);
    return null;
  }
}

export function getNativeCapabilitiesRaw(): Array<Record<string, unknown>> {
  const bridge = getBridge();
  if (!bridge?.getNativeCapabilities) return [];
  try {
    const parsed = JSON.parse(bridge.getNativeCapabilities()) as Array<Record<string, unknown>>;
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    reportBridgeError('getNativeCapabilities', err);
    return [];
  }
}

export function getNativeBrightnessPercent(): number {
  const bridge = getBridge();
  if (!bridge?.getBrightnessPercent) return -1;
  try {
    return Number(bridge.getBrightnessPercent());
  } catch {
    return -1;
  }
}

export function getNativeConnectivityStatusRaw(): Record<string, unknown> | null {
  const bridge = getBridge();
  if (!bridge?.getConnectivityStatus) return null;
  try {
    const parsed = JSON.parse(bridge.getConnectivityStatus()) as Record<string, unknown>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function isNativeBatteryOptimizationIgnored(): boolean {
  const bridge = getBridge();
  if (!bridge?.isBatteryOptimizationIgnored) return false;
  try {
    return Boolean(bridge.isBatteryOptimizationIgnored());
  } catch {
    return false;
  }
}

export function executeRawTypedCommand(commandJson: string): string | null {
  const bridge = getBridge();
  if (!bridge?.executeTypedCommand) return null;
  try {
    return bridge.executeTypedCommand(commandJson);
  } catch (err) {
    reportBridgeError('executeTypedCommand', err);
    return null;
  }
}

export interface TypedCommandAsyncAck {
  accepted: boolean;
  async?: boolean;
  duplicate?: boolean;
  status?: 'ALREADY_IN_FLIGHT' | 'ALREADY_COMPLETED';
  requestId?: string;
  command?: string;
  bridgeVersion?: number;
  cancellableBeforeStart?: boolean;
  cooperativeCancelSupported?: boolean;
  errorCode?: string;
  errorMessage?: string;
  result?: Record<string, unknown>;
}

export type RawBridgeInvocationResult =
  | { status: 'unsupported'; reason: string }
  | { status: 'ok'; raw: string }
  | { status: 'error'; message: string };

export function hasAsyncTypedCommandSupport(): boolean {
  return typeof getBridge()?.executeTypedCommandAsync === 'function';
}

export function invokeRawTypedCommand(commandJson: string): RawBridgeInvocationResult {
  const bridge = getBridge();
  if (!bridge?.executeTypedCommand) {
    return { status: 'unsupported', reason: 'Sync executeTypedCommand is not available on bridge.' };
  }
  try {
    const raw = bridge.executeTypedCommand(commandJson);
    if (typeof raw !== 'string' || !raw.trim()) {
      const msg = 'Native executeTypedCommand returned an empty or null response.';
      reportBridgeError('executeTypedCommand', msg);
      return { status: 'error', message: msg };
    }
    return { status: 'ok', raw };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err || 'Native executeTypedCommand threw an error.');
    reportBridgeError('executeTypedCommand', err);
    return { status: 'error', message };
  }
}

export function invokeRawTypedCommandAsync(
  commandJson: string
):
  | { status: 'unsupported' }
  | { status: 'ack'; ack: TypedCommandAsyncAck }
  | { status: 'error'; message: string } {
  const bridge = getBridge();
  if (!bridge?.executeTypedCommandAsync) {
    return { status: 'unsupported' };
  }
  try {
    const raw = bridge.executeTypedCommandAsync(commandJson);
    if (typeof raw !== 'string' || !raw.trim()) {
      const msg = 'Native executeTypedCommandAsync returned an empty or null ACK.';
      reportBridgeError('executeTypedCommandAsync', msg);
      return { status: 'error', message: msg };
    }
    const parsed = JSON.parse(raw) as TypedCommandAsyncAck;
    if (!parsed || typeof parsed !== 'object') {
      const msg = 'Native executeTypedCommandAsync returned a non-object ACK.';
      reportBridgeError('executeTypedCommandAsync', msg);
      return { status: 'error', message: msg };
    }
    return { status: 'ack', ack: parsed };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err || 'Native async command invocation failed.');
    reportBridgeError('executeTypedCommandAsync', err);
    return { status: 'error', message };
  }
}

export function cancelRawTypedCommand(requestId: string): {
  supported: boolean;
  cancelled: boolean;
  cancellable: boolean;
  status?: string;
  alreadyCompleted?: boolean;
  notFound?: boolean;
  message?: string;
} {
  const bridge = getBridge();
  if (!bridge?.cancelTypedCommand) {
    return {
      supported: false,
      cancelled: false,
      cancellable: false,
      message: 'Native bridge does not expose cancelTypedCommand.',
    };
  }
  try {
    const raw = bridge.cancelTypedCommand(requestId);
    const parsed = JSON.parse(raw) as {
      cancelled?: boolean;
      cancellable?: boolean;
      status?: string;
      alreadyCompleted?: boolean;
      notFound?: boolean;
      message?: string;
    };
    return {
      supported: true,
      cancelled: Boolean(parsed?.cancelled),
      cancellable: Boolean(parsed?.cancellable),
      status: parsed?.status,
      alreadyCompleted: Boolean(parsed?.alreadyCompleted),
      notFound: Boolean(parsed?.notFound),
      message: parsed?.message,
    };
  } catch (err) {
    reportBridgeError('cancelTypedCommand', err);
    return {
      supported: true,
      cancelled: false,
      cancellable: false,
      message: err instanceof Error ? err.message : 'Native cancelTypedCommand failed.',
    };
  }
}

export function consumePendingNativeCommandResults(): Array<Record<string, unknown>> {
  const bridge = getBridge();
  if (!bridge?.consumePendingCommandResults) return [];
  try {
    const raw = bridge.consumePendingCommandResults();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      : [];
  } catch (err) {
    reportBridgeError('consumePendingCommandResults', err);
    return [];
  }
}

export function notifyNativeJsBridgeReady(): Array<Record<string, unknown>> {
  if (typeof window !== 'undefined') {
    (window as unknown as { __nexusBridgeReady?: boolean }).__nexusBridgeReady = true;
  }
  const bridge = getBridge();
  if (!bridge?.notifyJsBridgeReady) {
    return consumePendingNativeCommandResults();
  }
  try {
    const raw = bridge.notifyJsBridgeReady();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      : [];
  } catch (err) {
    reportBridgeError('notifyJsBridgeReady', err);
    return [];
  }
}

export interface NativeVoiceCapabilityReport {
  isApk: boolean;
  hasMicrophoneHardware: boolean;
  microphoneGranted: boolean;
  speechRecognitionAvailable: boolean;
  nativeTtsReady: boolean;
  audioFocusSupported: boolean;
  foregroundVoiceRunning: boolean;
  activeSessionId: string;
  listening: boolean;
  supportedLanguages: string[];
}

export function getNativeVoiceCapabilities(): NativeVoiceCapabilityReport | null {
  const bridge = getBridge();
  if (!bridge?.getVoiceCapabilities) return null;
  try {
    const parsed = JSON.parse(bridge.getVoiceCapabilities()) as NativeVoiceCapabilityReport;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    reportBridgeError('getVoiceCapabilities', err);
    return null;
  }
}

export function startNativeVoiceListening(config: {
  sessionId: string;
  language: string;
  silenceMs?: number;
  foregroundSession?: boolean;
}): { ok: boolean; sessionId?: string; language?: string; errorCode?: string; errorMessage?: string } | null {
  const bridge = getBridge();
  if (!bridge?.startVoiceListening) return null;
  try {
    const raw = bridge.startVoiceListening(JSON.stringify(config));
    return JSON.parse(raw) as {
      ok: boolean;
      sessionId?: string;
      language?: string;
      errorCode?: string;
      errorMessage?: string;
    };
  } catch (err) {
    reportBridgeError('startVoiceListening', err);
    return {
      ok: false,
      errorCode: 'EXECUTION_FAILED',
      errorMessage: err instanceof Error ? err.message : 'Native voice recognition failed.',
    };
  }
}

export function stopNativeVoiceListening(): boolean {
  const bridge = getBridge();
  if (!bridge?.stopVoiceListening) return false;
  try {
    return Boolean(bridge.stopVoiceListening());
  } catch {
    return false;
  }
}

export function cancelNativeVoiceListening(): boolean {
  const bridge = getBridge();
  if (!bridge?.cancelVoiceListening) return false;
  try {
    return Boolean(bridge.cancelVoiceListening());
  } catch {
    return false;
  }
}

export function stopNativeForegroundVoiceSession(): boolean {
  const bridge = getBridge();
  if (!bridge?.stopForegroundVoiceSession) return false;
  try {
    return Boolean(bridge.stopForegroundVoiceSession());
  } catch {
    return false;
  }
}

export function speakNativeTtsWithOptions(
  text: string,
  rate = 1.02,
  pitch = 0.78,
  volume = 1.0,
  language = 'en-US',
  flush = true
): boolean {
  const bridge = getBridge();
  if (bridge?.speakNativeWithOptions) {
    try {
      return Boolean(bridge.speakNativeWithOptions(text, rate, pitch, volume, language, flush));
    } catch (err) {
      reportBridgeError('speakNativeWithOptions', err);
      return false;
    }
  }
  if (bridge?.speakNativeQueued) {
    try {
      return Boolean(bridge.speakNativeQueued(text, rate, pitch, flush));
    } catch {
      return false;
    }
  }
  return false;
}

export interface NativeVisionCapabilityReport {
  hasCamera: boolean;
  hasFlash: boolean;
  torchAvailable: boolean;
  cameraPermissionGranted: boolean;
  photoPickerAvailable: boolean;
  documentPickerAvailable: boolean;
  screenContextAvailable: boolean;
}

export function getNativeVisionCapabilities(): NativeVisionCapabilityReport | null {
  const bridge = getBridge();
  if (!bridge?.getVisionCapabilities) return null;
  try {
    const parsed = JSON.parse(bridge.getVisionCapabilities()) as NativeVisionCapabilityReport;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    reportBridgeError('getVisionCapabilities', err);
    return null;
  }
}

export function pickNativeImage(): boolean {
  const bridge = getBridge();
  if (!bridge?.pickImageFromPhotoPicker) return false;
  try {
    return Boolean(bridge.pickImageFromPhotoPicker());
  } catch (err) {
    reportBridgeError('pickImageFromPhotoPicker', err);
    return false;
  }
}

export function pickNativeDocument(): boolean {
  const bridge = getBridge();
  if (!bridge?.pickDocumentFromStorage) return false;
  try {
    return Boolean(bridge.pickDocumentFromStorage());
  } catch (err) {
    reportBridgeError('pickDocumentFromStorage', err);
    return false;
  }
}

export function getNativeProtectedScreenContext(): Record<string, unknown> | null {
  const bridge = getBridge();
  if (!bridge?.getProtectedScreenContext) return null;
  try {
    const parsed = JSON.parse(bridge.getProtectedScreenContext()) as Record<string, unknown>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    reportBridgeError('getProtectedScreenContext', err);
    return null;
  }
}

export function getRawNexusNativeBridge(): NexusNativeInterface | null {
  return getBridge();
}
