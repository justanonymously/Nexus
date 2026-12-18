import {
  apiUrl,
  canDrawNativeOverlays,
  canWriteNativeSettings,
  getNativeDeviceInfo,
  hasNativeRuntimePermission,
  hasStorageManagePermissionNative,
  hasUsageStatsPermissionNative,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  isNativeTtsAvailable,
  isNotificationListenerEnabledNative,
} from './nativeBridge';
import type {
  DeviceTelemetry,
  DiagnosticLogEntry,
  PermissionCheckState,
  PermissionSnapshot,
  SystemStatusResponse,
} from './types';

interface BatteryManagerLike {
  level: number;
  charging: boolean;
}

interface NavigatorWithExtras extends Navigator {
  getBattery?: () => Promise<BatteryManagerLike>;
  connection?: { effectiveType?: string; type?: string };
  standalone?: boolean;
}

interface WindowWithSpeech extends Window {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
}

export function createLogEntry(
  level: DiagnosticLogEntry['level'],
  source: string,
  message: string
): DiagnosticLogEntry {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }),
    level,
    source,
    message,
  };
}

export async function probeDeviceTelemetry(): Promise<DeviceTelemetry> {
  const nav = navigator as NavigatorWithExtras;
  const win = window as WindowWithSpeech;

  let batteryLevel: number | null = null;
  let batteryCharging: boolean | null = null;
  if (typeof nav.getBattery === 'function') {
    try {
      const bat = await nav.getBattery();
      batteryLevel = Math.round(bat.level * 100);
      batteryCharging = bat.charging;
    } catch {
      // Battery API blocked or unavailable
    }
  }

  const nativeInfo = getNativeDeviceInfo();
  if (batteryLevel === null && typeof nativeInfo?.batteryLevel === 'number') {
    batteryLevel = nativeInfo.batteryLevel;
    batteryCharging =
      typeof nativeInfo.batteryCharging === 'boolean'
        ? nativeInfo.batteryCharging
        : null;
  }

  const standaloneMode =
    isNativeAndroidApk() ||
    window.matchMedia('(display-mode: standalone)').matches ||
    nav.standalone === true;

  const isAndroid = /android/i.test(navigator.userAgent);
  const platformLabel = isNativeAndroidApk()
    ? `Android Native APK (${nativeInfo?.model ?? 'Android'})`
    : isAndroid
      ? standaloneMode
        ? 'Android PWA (Standalone)'
        : 'Android Browser'
      : standaloneMode
        ? 'Desktop PWA (Standalone)'
        : 'Web Browser';

  return {
    online: navigator.onLine,
    standaloneMode,
    platformLabel,
    speechRecognitionSupported: Boolean(
      win.SpeechRecognition || win.webkitSpeechRecognition
    ),
    speechSynthesisSupported: 'speechSynthesis' in window || isNativeTtsAvailable(),
    notificationsSupported: 'Notification' in window,
    cameraSupported: Boolean(navigator.mediaDevices?.getUserMedia),
    batteryLevel,
    batteryCharging,
    connectionType:
      nav.connection?.effectiveType ?? nav.connection?.type ?? null,
    indexedDbSupported: 'indexedDB' in window,
  };
}

async function queryBrowserPermission(name: string): Promise<PermissionCheckState> {
  if (!('permissions' in navigator) || !navigator.permissions?.query) {
    return 'unsupported';
  }
  try {
    const result = await navigator.permissions.query({
      name: name as PermissionName,
    });
    if (result.state === 'granted' || result.state === 'denied' || result.state === 'prompt') {
      return result.state;
    }
    return 'unsupported';
  } catch {
    return 'unsupported';
  }
}

export async function probePermissions(): Promise<PermissionSnapshot[]> {
  const micState = await queryBrowserPermission('microphone');
  const camState = await queryBrowserPermission('camera');

  let notifState: PermissionCheckState = 'unsupported';
  if ('Notification' in window) {
    if (Notification.permission === 'granted') notifState = 'granted';
    else if (Notification.permission === 'denied') notifState = 'denied';
    else notifState = 'prompt';
  }

  const nativeActive = isNativeAndroidApk();

  const resolvedMic: PermissionCheckState = nativeActive
    ? hasNativeRuntimePermission('microphone')
      ? 'granted'
      : 'prompt'
    : micState;
  const resolvedCam: PermissionCheckState = nativeActive
    ? hasNativeRuntimePermission('camera')
      ? 'granted'
      : 'prompt'
    : camState;
  const resolvedNotif: PermissionCheckState = nativeActive
    ? hasNativeRuntimePermission('notifications')
      ? 'granted'
      : 'prompt'
    : notifState;

  return [
    {
      id: 'microphone',
      label: 'Microphone Access',
      androidEquivalent: 'android.permission.RECORD_AUDIO',
      state: resolvedMic,
      requiredFor: 'Stage 3 push-to-talk voice commands',
      canTestInBrowser: true,
    },
    {
      id: 'camera',
      label: 'Camera & Torch Access',
      androidEquivalent: 'android.permission.CAMERA',
      state: resolvedCam,
      requiredFor: 'Stage 5 live vision & hardware flashlight',
      canTestInBrowser: true,
    },
    {
      id: 'notifications',
      label: 'Notifications',
      androidEquivalent: 'android.permission.POST_NOTIFICATIONS',
      state: resolvedNotif,
      requiredFor: 'Stage 6 scheduled reminders & alerts',
      canTestInBrowser: true,
    },
    {
      id: 'call',
      label: 'Direct Phone Calls',
      androidEquivalent: 'android.permission.CALL_PHONE',
      state: nativeActive
        ? hasNativeRuntimePermission('call')
          ? 'granted'
          : 'prompt'
        : 'native-only',
      requiredFor: 'Place direct calls without extra dialer tap',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'overlay',
      label: 'Display Over Other Apps',
      androidEquivalent: 'android.permission.SYSTEM_ALERT_WINDOW',
      state: nativeActive ? (canDrawNativeOverlays() ? 'granted' : 'prompt') : 'native-only',
      requiredFor: 'Floating NEXUS orb over other apps',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'accessibility',
      label: 'Accessibility Automation',
      androidEquivalent: 'BIND_ACCESSIBILITY_SERVICE',
      state: nativeActive
        ? isNativeAccessibilityEnabled()
          ? 'granted'
          : 'prompt'
        : 'native-only',
      requiredFor: 'Auto-play videos, tap/type/scroll in apps, screenshot & lock',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'write_settings',
      label: 'Modify System Settings',
      androidEquivalent: 'android.permission.WRITE_SETTINGS',
      state: nativeActive
        ? canWriteNativeSettings()
          ? 'granted'
          : 'prompt'
        : 'native-only',
      requiredFor: 'Direct screen brightness & system display control',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'notification_listener',
      label: 'Email & Notification Inbox',
      androidEquivalent: 'BIND_NOTIFICATION_LISTENER_SERVICE',
      state: nativeActive
        ? isNotificationListenerEnabledNative()
          ? 'granted'
          : 'prompt'
        : 'native-only',
      requiredFor: 'Live Gmail, Outlook & message notification reader',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'read_sms',
      label: 'SMS Inbox Access',
      androidEquivalent: 'android.permission.READ_SMS',
      state: nativeActive
        ? hasNativeRuntimePermission('read_sms')
          ? 'granted'
          : 'prompt'
        : 'native-only',
      requiredFor: 'Read incoming SMS texts & OTP alerts directly',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'usage_stats',
      label: 'App Usage & Screen Time',
      androidEquivalent: 'android.permission.PACKAGE_USAGE_STATS',
      state: nativeActive
        ? hasUsageStatsPermissionNative()
          ? 'granted'
          : 'prompt'
        : 'native-only',
      requiredFor: 'Daily screen time & most-used apps breakdown',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'manage_storage',
      label: 'Phone Storage Manager',
      androidEquivalent: 'android.permission.MANAGE_EXTERNAL_STORAGE',
      state: nativeActive
        ? hasStorageManagePermissionNative()
          ? 'granted'
          : 'prompt'
        : 'native-only',
      requiredFor: 'Create, read & organize files in Downloads / Documents',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'read_contacts',
      label: 'Contacts Access',
      androidEquivalent: 'android.permission.READ_CONTACTS',
      state: nativeActive
        ? hasNativeRuntimePermission('read_contacts')
          ? 'granted'
          : 'prompt'
        : 'native-only',
      requiredFor: 'Voice & text calling and messaging by contact name',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'query_all_packages',
      label: 'Installed App Discovery',
      androidEquivalent: 'QUERY_ALL_PACKAGES (Native Android SDK)',
      state: nativeActive ? 'granted' : 'native-only',
      requiredFor: 'Stage 4 direct native app launcher',
      canTestInBrowser: nativeActive,
    },
    {
      id: 'background_work',
      label: 'Alarms, Timers & Autostart',
      androidEquivalent: 'AlarmManager / SET_ALARM / ColorOS Autostart',
      state: nativeActive ? 'granted' : 'native-only',
      requiredFor: 'Stage 6 timers, alarms & reliable routines',
      canTestInBrowser: nativeActive,
    },
  ];
}

export async function fetchServerStatus(): Promise<{
  data: SystemStatusResponse | null;
  error: string | null;
}> {
  try {
    const res = await fetch(apiUrl('/api/system/status'), { cache: 'no-store' });
    if (!res.ok) {
      return {
        data: null,
        error: `Server returned HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as SystemStatusResponse;
    return { data, error: null };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : 'Network request failed',
    };
  }
}
