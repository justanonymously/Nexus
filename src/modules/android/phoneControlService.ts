import type { DeviceTelemetry } from '../../core/types';
import { probeDeviceTelemetry } from '../../core/diagnostics';
import {
  getNativeInstalledApps,
  isNativeAndroidApk,
  type NativeGlobalAction,
  type SystemSettingsScreen,
} from '../../core/nativeBridge';

export interface AppShortcut {
  id: string;
  name: string;
  category: 'Media' | 'Google' | 'Communication' | 'Utilities' | 'Custom';
  launchUrl: string;
  androidPackage: string;
  description: string;
  isCustom?: boolean;
}

export interface PendingPhoneAction {
  id: string;
  title: string;
  explanation: string;
  targetDisplay: string;
  permissionScope: string;
  kind: 'open-url' | 'web-share' | 'haptic' | 'telemetry';
  launchUrl?: string;
  shareText?: string;
}

export interface ActionExecutionResult {
  success: boolean;
  message: string;
  timestamp: string;
}

const CUSTOM_SHORTCUTS_KEY = 'nexus_custom_app_shortcuts_v1';

export const BUILTIN_ANDROID_SHORTCUTS: AppShortcut[] = [
  {
    id: 'youtube',
    name: 'YouTube',
    category: 'Media',
    launchUrl: 'https://m.youtube.com',
    androidPackage: 'com.google.android.youtube',
    description: 'Opens YouTube via Android App Link or mobile web',
  },
  {
    id: 'maps',
    name: 'Google Maps',
    category: 'Utilities',
    launchUrl: 'https://maps.google.com',
    androidPackage: 'com.google.android.apps.maps',
    description: 'Opens Google Maps navigation & location search',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'Communication',
    launchUrl: 'https://mail.google.com',
    androidPackage: 'com.google.android.gm',
    description: 'Opens Gmail inbox via Android App Link or web',
  },
  {
    id: 'calendar',
    name: 'Google Calendar',
    category: 'Google',
    launchUrl: 'https://calendar.google.com',
    androidPackage: 'com.google.android.calendar',
    description: 'Opens Google Calendar events and reminders',
  },
  {
    id: 'drive',
    name: 'Google Drive',
    category: 'Google',
    launchUrl: 'https://drive.google.com',
    androidPackage: 'com.google.android.apps.docs',
    description: 'Opens Google Drive files and cloud storage',
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    category: 'Communication',
    launchUrl: 'https://wa.me/',
    androidPackage: 'com.whatsapp',
    description: 'Opens WhatsApp Android deep link',
  },
  {
    id: 'spotify',
    name: 'Spotify',
    category: 'Media',
    launchUrl: 'https://open.spotify.com',
    androidPackage: 'com.spotify.music',
    description: 'Opens Spotify player via App Link',
  },
  {
    id: 'dialer',
    name: 'Phone Dialer',
    category: 'Communication',
    launchUrl: 'tel:',
    androidPackage: 'com.android.dialer',
    description: 'Opens native Android phone dialer without auto-calling',
  },
  {
    id: 'messages',
    name: 'Messages (SMS)',
    category: 'Communication',
    launchUrl: 'sms:',
    androidPackage: 'com.google.android.apps.messaging',
    description: 'Opens native Android SMS composer',
  },
];

export function loadCustomShortcuts(): AppShortcut[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_SHORTCUTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AppShortcut[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomShortcuts(items: AppShortcut[]): void {
  try {
    window.localStorage.setItem(CUSTOM_SHORTCUTS_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage errors
  }
}

export function isValidLaunchUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('sms:') ||
    trimmed.startsWith('mailto:')
  );
}

export async function getLiveDeviceSnapshot(): Promise<
  DeviceTelemetry & {
    shareSupported: boolean;
    vibrateSupported: boolean;
    screenLabel: string;
  }
> {
  const base = await probeDeviceTelemetry();
  return {
    ...base,
    shareSupported: typeof navigator !== 'undefined' && typeof navigator.share === 'function',
    vibrateSupported:
      typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function',
    screenLabel:
      typeof window !== 'undefined'
        ? `${window.screen.width} × ${window.screen.height}`
        : 'Unknown',
  };
}

export async function executeWebShare(
  title: string,
  text: string
): Promise<ActionExecutionResult> {
  const timestamp = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return {
      success: false,
      message:
        'Web Share API is unavailable in this browser. It works natively in Chrome on Android.',
      timestamp,
    };
  }

  try {
    await navigator.share({ title, text });
    return {
      success: true,
      message: 'Opened Android system Share sheet and completed share.',
      timestamp,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        success: false,
        message: 'Share cancelled by user.',
        timestamp,
      };
    }
    return {
      success: false,
      message: err instanceof Error ? err.message : 'Share failed.',
      timestamp,
    };
  }
}

export function triggerHapticPulse(): ActionExecutionResult {
  const timestamp = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return {
      success: false,
      message: 'Vibration API is not supported on this device or browser.',
      timestamp,
    };
  }

  const triggered = navigator.vibrate([45, 35, 70]);
  return {
    success: triggered,
    message: triggered
      ? 'Triggered Android haptic pulse ([45ms, pause 35ms, 70ms]).'
      : 'Device declined vibration request (check silent/haptic settings).',
    timestamp,
  };
}

export type MatchedPhoneCommand =
  | { type: 'launch-app'; app: AppShortcut }
  | { type: 'battery-info' }
  | { type: 'network-info' }
  | { type: 'share-text'; text: string }
  | { type: 'haptic' }
  | { type: 'torch'; enabled: boolean }
  | { type: 'overlay'; enabled?: boolean; openSettings?: boolean }
  | { type: 'accessibility'; action?: NativeGlobalAction; openSettings?: boolean }
  | { type: 'system-settings'; screen: SystemSettingsScreen; label: string }
  | { type: 'native-restricted'; requestedName: string; reason: string };

export function matchStage4Command(
  rawText: string,
  allShortcuts: AppShortcut[]
): MatchedPhoneCommand | null {
  const lower = rawText.trim().toLowerCase();

  // Torch / Flashlight controls
  if (
    /(?:turn\s+on|enable|start|switch\s+on)\s+(?:the\s+)?(?:torch|flashlight|flash\s*light)/.test(
      lower
    ) ||
    lower === 'torch on' ||
    lower === 'flashlight on'
  ) {
    return { type: 'torch', enabled: true };
  }
  if (
    /(?:turn\s+off|disable|stop|switch\s+off)\s+(?:the\s+)?(?:torch|flashlight|flash\s*light)/.test(
      lower
    ) ||
    lower === 'torch off' ||
    lower === 'flashlight off'
  ) {
    return { type: 'torch', enabled: false };
  }

  // Floating overlay / Display over other apps
  if (
    lower.includes('display over apps') ||
    lower.includes('overlay permission') ||
    lower === 'open overlay settings'
  ) {
    return { type: 'overlay', openSettings: true };
  }
  if (
    lower.includes('show floating orb') ||
    lower.includes('turn on overlay') ||
    lower.includes('enable overlay') ||
    lower.includes('start overlay')
  ) {
    return { type: 'overlay', enabled: true };
  }
  if (
    lower.includes('hide floating orb') ||
    lower.includes('turn off overlay') ||
    lower.includes('disable overlay') ||
    lower.includes('stop overlay')
  ) {
    return { type: 'overlay', enabled: false };
  }

  // Accessibility & global Android actions
  if (
    lower.includes('accessibility permission') ||
    lower.includes('accessibility settings') ||
    lower === 'open accessibility' ||
    lower === 'enable accessibility'
  ) {
    return { type: 'accessibility', openSettings: true };
  }
  if (lower === 'go home' || lower === 'home screen') {
    return { type: 'accessibility', action: 'home' };
  }
  if (lower === 'open notifications' || lower === 'show notifications') {
    return { type: 'accessibility', action: 'notifications' };
  }
  if (lower === 'open quick settings' || lower === 'show quick settings') {
    return { type: 'accessibility', action: 'quick-settings' };
  }
  if (lower === 'show recents' || lower === 'recent apps') {
    return { type: 'accessibility', action: 'recents' };
  }

  if (
    lower.includes('battery') ||
    lower === 'power status' ||
    lower === 'check battery'
  ) {
    return { type: 'battery-info' };
  }

  if (
    lower.includes('network status') ||
    lower.includes('connectivity') ||
    lower === 'check network' ||
    lower === 'wifi status'
  ) {
    return { type: 'network-info' };
  }

  if (lower === 'vibrate' || lower === 'test vibration' || lower === 'haptic test') {
    return { type: 'haptic' };
  }

  if (lower.startsWith('share ')) {
    const shareBody = rawText.trim().slice(6).trim();
    if (shareBody) {
      return { type: 'share-text', text: shareBody };
    }
  }

  const openMatch = /^(?:open|launch|start|run)\s+(.+)$/i.exec(rawText.trim());
  if (openMatch) {
    const target = openMatch[1].trim().replace(/[.!?]+$/, '');
    const targetLower = target.toLowerCase();
    const nativeMode = isNativeAndroidApk();

    if (targetLower === 'wifi settings' || targetLower === 'wi-fi settings') {
      if (nativeMode) {
        return { type: 'system-settings', screen: 'wifi', label: 'Wi-Fi Settings' };
      }
      return {
        type: 'native-restricted',
        requestedName: target,
        reason:
          'Opening Android / ColorOS Wi-Fi settings requires the native Kotlin APK.',
      };
    }

    if (targetLower === 'bluetooth settings') {
      if (nativeMode) {
        return {
          type: 'system-settings',
          screen: 'bluetooth',
          label: 'Bluetooth Settings',
        };
      }
      return {
        type: 'native-restricted',
        requestedName: target,
        reason:
          'Opening Android / ColorOS Bluetooth settings requires the native Kotlin APK.',
      };
    }

    if (targetLower === 'display settings') {
      if (nativeMode) {
        return {
          type: 'system-settings',
          screen: 'display',
          label: 'Display Settings',
        };
      }
      return {
        type: 'native-restricted',
        requestedName: target,
        reason:
          'Opening Android / ColorOS Display settings requires the native Kotlin APK.',
      };
    }

    if (
      targetLower === 'app settings' ||
      targetLower === 'app info' ||
      targetLower === 'app permissions'
    ) {
      if (nativeMode) {
        return {
          type: 'system-settings',
          screen: 'app-details',
          label: 'NEXUS App Info & Permissions',
        };
      }
      return {
        type: 'native-restricted',
        requestedName: target,
        reason:
          'Opening Android App Info & Permissions directly requires the native Kotlin APK.',
      };
    }

    if (
      targetLower === 'android settings' ||
      targetLower === 'system settings'
    ) {
      if (nativeMode) {
        return {
          type: 'system-settings',
          screen: 'settings',
          label: 'Android Settings',
        };
      }
      return {
        type: 'native-restricted',
        requestedName: target,
        reason:
          'Opening Android / ColorOS system settings screens directly requires native Kotlin Android SDK Intents (Settings.ACTION_*) which browsers cannot invoke.',
      };
    }

    if (nativeMode) {
      const installed = getNativeInstalledApps();
      const nativeHit =
        installed.find((app) => app.name.toLowerCase() === targetLower) ??
        installed.find((app) => app.name.toLowerCase().includes(targetLower));
      if (nativeHit) {
        return {
          type: 'launch-app',
          app: {
            id: `pkg-${nativeHit.packageName}`,
            name: nativeHit.name,
            category: 'Utilities',
            launchUrl: `android-app://${nativeHit.packageName}`,
            androidPackage: nativeHit.packageName,
            description: `Installed Android app (${nativeHit.packageName})`,
          },
        };
      }
    }

    if (targetLower === 'camera') {
      return {
        type: 'native-restricted',
        requestedName: target,
        reason:
          'Direct camera launch & image capture activates in Stage 5 (Vision) after explicit camera permission.',
      };
    }

    if (targetLower === 'chrome' && !nativeMode) {
      return {
        type: 'native-restricted',
        requestedName: 'Chrome',
        reason:
          'NEXUS is already running inside Android Chrome. Opening external system settings or switching to another app by package name requires native Kotlin Android Intents.',
      };
    }

    const found = allShortcuts.find(
      (s) =>
        s.name.toLowerCase() === targetLower ||
        s.id.toLowerCase() === targetLower ||
        s.name.toLowerCase().includes(targetLower)
    );

    if (found) {
      return { type: 'launch-app', app: found };
    }

    return {
      type: 'native-restricted',
      requestedName: target,
      reason: nativeMode
        ? `Could not find "${target}" among installed Android apps. Open the Phone tab to search all installed apps.`
        : `"${target}" is not in your verified Stage 4 App Shortcuts list. Automatic scanning of all installed Android apps requires the native Kotlin APK with QUERY_ALL_PACKAGES, or you can add a custom shortcut URL in the Phone tab.`,
    };
  }

  return null;
}
