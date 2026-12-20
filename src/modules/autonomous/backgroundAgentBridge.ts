/**
 * NEXUS Phase 4.7 — Background Operation & Lifecycle Abstraction
 *
 * Compatible with React Web/PWA AND the native Kotlin Android shell (com.nexus.assistant).
 * Respects OS lifecycle limits strictly:
 *   - NEVER promises continuous execution when Android Doze / App Standby / Web tab close
 *     terminates the JS WebView or background service.
 *   - Checkpoints progress continuously and triggers clean interrupted-task recovery
 *     upon resume/reopen.
 */

import {
  isNativeAndroidApk,
  isNativeBatteryOptimizationIgnored,
  isNativeOverlayRunning,
} from '../../core/nativeBridge';
import { dispatchNativeCommand } from '../native/nativeCommandLayer';
import type { BackgroundCapabilityReport } from './autonomousTypes';

export function getBackgroundCapabilityStatus(): BackgroundCapabilityReport {
  const nativeAndroid = isNativeAndroidApk();
  const overlayRunning = nativeAndroid ? isNativeOverlayRunning() : false;
  const batteryIgnored = nativeAndroid ? isNativeBatteryOptimizationIgnored() : false;

  if (nativeAndroid) {
    return {
      platform: 'android-apk',
      foregroundServiceActive: overlayRunning,
      persistentWakeSupported: overlayRunning,
      osRestrictionsSummary: overlayRunning
        ? 'Native APK foreground overlay service active; WorkManager handles deferrable checkpoints under Doze limits.'
        : batteryIgnored
          ? 'Android WorkManager available with unrestricted battery optimization; OS process termination pauses active JS workflows until reopen.'
          : 'Android Doze/battery optimization active; deferrable tasks use WorkManager while JS workflows recover from checkpoints on reopen.',
      recoveryMechanism: 'android-foreground-or-alarm-recovery',
      canContinueWhenTerminated: false,
    };
  }

  return {
    platform: 'web-pwa',
    foregroundServiceActive: false,
    persistentWakeSupported: false,
    osRestrictionsSummary:
      'Browser/PWA execution suspends when backgrounded or closed. Workflows checkpoint safely and resume manually on reopen.',
    recoveryMechanism: 'checkpoint-resume',
    canContinueWhenTerminated: false,
  };
}

export async function scheduleNativeCheckpointWork(params: {
  taskId: string;
  title: string;
  note: string;
  delaySeconds?: number;
}): Promise<{ scheduled: boolean; reason: string }> {
  if (!isNativeAndroidApk()) {
    return {
      scheduled: false,
      reason: 'WorkManager background scheduling is only available in the native Android APK.',
    };
  }
  const res = await dispatchNativeCommand({
    command: 'background.schedule_work',
    params: {
      taskId: params.taskId,
      taskType: 'checkpoint_sync',
      title: params.title,
      note: params.note,
      delaySeconds: params.delaySeconds ?? 1,
      requiresNetwork: false,
      requiresBatteryNotLow: false,
    },
  });
  return {
    scheduled: res.ok && res.verified,
    reason: res.ok ? 'Enqueued deferrable WorkManager checkpoint.' : res.errorMessage ?? 'Schedule failed.',
  };
}

export function registerBackgroundLifecycleHandlers(params: {
  onBeforeSuspend: () => void;
  onForegroundResume: () => void;
}): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return () => {};
  }

  const handleVisibility = () => {
    if (document.visibilityState === 'hidden') {
      params.onBeforeSuspend();
    } else if (document.visibilityState === 'visible') {
      params.onForegroundResume();
    }
  };

  const handlePageHide = () => {
    params.onBeforeSuspend();
  };

  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('pagehide', handlePageHide);

  return () => {
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('pagehide', handlePageHide);
  };
}
