import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Accessibility,
  Battery,
  CheckCircle2,
  ExternalLink,
  Flashlight,
  Info,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  Smartphone,
  Trash2,
  Vibrate,
  Wifi,
  X,
} from 'lucide-react';
import {
  canDrawNativeOverlays,
  getNativeInstalledApps,
  hasNativeTorch,
  isNativeAccessibilityEnabled,
  isNativeAndroidApk,
  isNativeOverlayRunning,
  isNativeTorchOn,
  launchNativePackage,
  openNativeAccessibilitySettings,
  openNativeSystemSettings,
  performNativeGlobalAction,
  requestNativeOverlayPermission,
  setNativeOverlayEnabled,
  setNativeTorch,
  type NativeGlobalAction,
  type SystemSettingsScreen,
} from '../core/nativeBridge';
import type { DeviceTelemetry } from '../core/types';
import {
  BUILTIN_ANDROID_SHORTCUTS,
  executeWebShare,
  getLiveDeviceSnapshot,
  isValidLaunchUrl,
  triggerHapticPulse,
  type ActionExecutionResult,
  type AppShortcut,
  type PendingPhoneAction,
} from '../modules/android/phoneControlService';

interface AppControlViewProps {
  customShortcuts: AppShortcut[];
  requireConfirmation: boolean;
  onAddCustomShortcut: (shortcut: AppShortcut) => void;
  onRemoveCustomShortcut: (id: string) => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

export const AppControlView: React.FC<AppControlViewProps> = ({
  customShortcuts,
  requireConfirmation,
  onAddCustomShortcut,
  onRemoveCustomShortcut,
  onLogEvent,
}) => {
  const [search, setSearch] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const [shareNote, setShareNote] = useState('Sent via NEXUS Android Assistant');
  const [pendingAction, setPendingAction] = useState<PendingPhoneAction | null>(null);
  const [lastResult, setLastResult] = useState<ActionExecutionResult | null>(null);

  const nativeMode = isNativeAndroidApk();
  const [torchSupported, setTorchSupported] = useState(() =>
    nativeMode ? hasNativeTorch() : false
  );
  const [torchOn, setTorchOn] = useState(() =>
    nativeMode ? isNativeTorchOn() : false
  );
  const [overlayGranted, setOverlayGranted] = useState(() =>
    nativeMode ? canDrawNativeOverlays() : false
  );
  const [overlayActive, setOverlayActive] = useState(() =>
    nativeMode ? isNativeOverlayRunning() : false
  );
  const [accessibilityActive, setAccessibilityActive] = useState(() =>
    nativeMode ? isNativeAccessibilityEnabled() : false
  );

  const [snapshot, setSnapshot] = useState<
    | (DeviceTelemetry & {
        shareSupported: boolean;
        vibrateSupported: boolean;
        screenLabel: string;
      })
    | null
  >(null);
  const [loadingSnap, setLoadingSnap] = useState(false);

  const refreshNativeStatuses = useCallback(() => {
    if (!nativeMode) return;
    setTorchSupported(hasNativeTorch());
    setTorchOn(isNativeTorchOn());
    setOverlayGranted(canDrawNativeOverlays());
    setOverlayActive(isNativeOverlayRunning());
    setAccessibilityActive(isNativeAccessibilityEnabled());
  }, [nativeMode]);

  const refreshTelemetry = useCallback(async () => {
    setLoadingSnap(true);
    try {
      const data = await getLiveDeviceSnapshot();
      setSnapshot(data);
      refreshNativeStatuses();
    } finally {
      setLoadingSnap(false);
    }
  }, [refreshNativeStatuses]);

  useEffect(() => {
    void refreshTelemetry();
    const onFocus = () => refreshNativeStatuses();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshTelemetry, refreshNativeStatuses]);

  const [nativeApps] = useState<AppShortcut[]>(() =>
    nativeMode
      ? getNativeInstalledApps().map((app) => ({
          id: `pkg-${app.packageName}`,
          name: app.name,
          category: 'Utilities' as const,
          launchUrl: `android-app://${app.packageName}`,
          androidPackage: app.packageName,
          description: `Installed Android app (${app.packageName})`,
        }))
      : []
  );

  const allShortcuts = useMemo(
    () =>
      nativeMode
        ? [...customShortcuts, ...nativeApps]
        : [...customShortcuts, ...BUILTIN_ANDROID_SHORTCUTS],
    [customShortcuts, nativeApps, nativeMode]
  );

  const filteredShortcuts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allShortcuts;
    return allShortcuts.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.androidPackage.toLowerCase().includes(q)
    );
  }, [allShortcuts, search]);

  const nowStamp = () =>
    new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

  const handleToggleTorch = (nextState: boolean) => {
    const ok = setNativeTorch(nextState);
    if (ok) {
      setTorchOn(nextState);
    }
    const res: ActionExecutionResult = {
      success: ok,
      message: ok
        ? `Turned ${nextState ? 'ON' : 'OFF'} OPPO rear camera flashlight.`
        : nativeMode
          ? 'Could not toggle flashlight on this device.'
          : 'Flashlight control requires the native Kotlin APK.',
      timestamp: nowStamp(),
    };
    setLastResult(res);
    onLogEvent(ok ? 'info' : 'warn', 'Torch', res.message);
  };

  const handleOverlayToggle = (enable: boolean) => {
    if (enable && !canDrawNativeOverlays()) {
      requestNativeOverlayPermission();
      const res: ActionExecutionResult = {
        success: true,
        message: 'Opened Display Over Other Apps permission screen. Enable NEXUS then return here.',
        timestamp: nowStamp(),
      };
      setLastResult(res);
      onLogEvent('info', 'Overlay', res.message);
      return;
    }
    const ok = setNativeOverlayEnabled(enable);
    refreshNativeStatuses();
    const res: ActionExecutionResult = {
      success: ok,
      message: ok
        ? enable
          ? 'Floating NEXUS orb is now active over other apps.'
          : 'Stopped floating NEXUS orb overlay.'
        : 'Overlay permission is required before showing the floating orb.',
      timestamp: nowStamp(),
    };
    setLastResult(res);
    onLogEvent(ok ? 'info' : 'warn', 'Overlay', res.message);
  };

  const handleOpenAccessibility = () => {
    const ok = openNativeAccessibilitySettings();
    const res: ActionExecutionResult = {
      success: ok,
      message: ok
        ? 'Opened Android Accessibility Settings. Find "NEXUS Assistant Control" and turn it ON.'
        : 'Accessibility settings require the native Kotlin APK.',
      timestamp: nowStamp(),
    };
    setLastResult(res);
    onLogEvent(ok ? 'info' : 'warn', 'Accessibility', res.message);
  };

  const handleGlobalAction = (action: NativeGlobalAction, label: string) => {
    const ok = performNativeGlobalAction(action);
    const res: ActionExecutionResult = {
      success: ok,
      message: ok
        ? `Executed Accessibility global action: ${label}.`
        : 'Enable "NEXUS Assistant Control" in Accessibility Settings first.',
      timestamp: nowStamp(),
    };
    setLastResult(res);
    onLogEvent(ok ? 'info' : 'warn', 'Accessibility', res.message);
  };

  const handleCreateShortcut = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    const url = newUrl.trim();
    if (!name) {
      setFormError('App name is required.');
      return;
    }
    if (!isValidLaunchUrl(url)) {
      setFormError('Enter a valid https://, tel:, sms:, or mailto: URI.');
      return;
    }

    onAddCustomShortcut({
      id: `custom-${Date.now()}`,
      name,
      category: 'Custom',
      launchUrl: url,
      androidPackage: 'Custom App Link',
      description: newDesc.trim() || 'User-configured Android deep link or web shortcut',
      isCustom: true,
    });
    onLogEvent('info', 'AppControl', `Added custom shortcut "${name}".`);
    setNewName('');
    setNewUrl('');
    setNewDesc('');
    setFormError(null);
    setShowAddForm(false);
  };

  const requestLaunchApp = (app: AppShortcut) => {
    if (nativeMode && !requireConfirmation && app.launchUrl.startsWith('android-app://')) {
      const pkg = app.launchUrl.replace('android-app://', '');
      const launched = launchNativePackage(pkg);
      const res: ActionExecutionResult = {
        success: launched,
        message: launched
          ? `Launched ${app.name} directly.`
          : `Could not launch package ${pkg}.`,
        timestamp: nowStamp(),
      };
      setLastResult(res);
      onLogEvent(launched ? 'info' : 'warn', 'KotlinBridge', res.message);
      return;
    }

    setPendingAction({
      id: `act-${Date.now()}`,
      title: `Open ${app.name}`,
      explanation: nativeMode
        ? `NEXUS will launch ${app.name} directly on your Android device.`
        : `NEXUS will ask Android Chrome to open ${app.name} using its verified link.`,
      targetDisplay: `${app.launchUrl} (${app.androidPackage})`,
      permissionScope: 'External app navigation (user-approved)',
      kind: 'open-url',
      launchUrl: app.launchUrl,
    });
  };

  const handleRequestShare = async () => {
    if (!requireConfirmation) {
      const res = await executeWebShare('NEXUS Assistant', shareNote);
      setLastResult(res);
      onLogEvent(res.success ? 'info' : 'warn', 'PhoneControl', res.message);
      return;
    }
    setPendingAction({
      id: `share-${Date.now()}`,
      title: 'Open Android Share Sheet',
      explanation: 'NEXUS will hand your text snippet to the ColorOS system Share dialog.',
      targetDisplay: shareNote,
      permissionScope: 'Web Share API (user chooses target app)',
      kind: 'web-share',
      shareText: shareNote,
    });
  };

  const handleRequestHaptic = () => {
    if (!requireConfirmation) {
      const res = triggerHapticPulse();
      setLastResult(res);
      onLogEvent(res.success ? 'info' : 'warn', 'PhoneControl', res.message);
      return;
    }
    setPendingAction({
      id: `haptic-${Date.now()}`,
      title: 'Trigger Device Haptic Pulse',
      explanation: 'NEXUS will vibrate your device briefly using the Vibration API.',
      targetDisplay: 'Pattern: 45ms · pause 35ms · 70ms',
      permissionScope: 'Device vibration motor (foreground tab only)',
      kind: 'haptic',
    });
  };

  const handleExecutePending = async () => {
    if (!pendingAction) return;
    const action = pendingAction;
    setPendingAction(null);

    if (action.kind === 'web-share') {
      const res = await executeWebShare('NEXUS Assistant', action.shareText ?? shareNote);
      setLastResult(res);
      onLogEvent(res.success ? 'info' : 'warn', 'PhoneControl', res.message);
      return;
    }

    if (action.kind === 'haptic') {
      const res = triggerHapticPulse();
      setLastResult(res);
      onLogEvent(res.success ? 'info' : 'warn', 'PhoneControl', res.message);
      return;
    }

    if (action.kind === 'open-url') {
      if (nativeMode && action.launchUrl?.startsWith('android-app://')) {
        const pkg = action.launchUrl.replace('android-app://', '');
        const launched = launchNativePackage(pkg);
        const res: ActionExecutionResult = {
          success: launched,
          message: launched
            ? `Launched ${action.title} natively via Android PackageManager.`
            : `Could not launch package ${pkg}.`,
          timestamp: nowStamp(),
        };
        setLastResult(res);
        onLogEvent(launched ? 'info' : 'warn', 'KotlinBridge', res.message);
        return;
      }

      const res: ActionExecutionResult = {
        success: true,
        message: `Approved & opened ${action.title}. If the native app is installed, Android handles the deep link.`,
        timestamp: nowStamp(),
      };
      setLastResult(res);
      onLogEvent('info', 'AppControl', res.message);
    }
  };

  const handleOpenSystemSettings = (screen: SystemSettingsScreen, label: string) => {
    const ok = openNativeSystemSettings(screen);
    const res: ActionExecutionResult = {
      success: ok,
      message: ok
        ? `Opened Android ${label} screen via Kotlin Intent.`
        : `Direct ${label} Intent requires the compiled Kotlin APK.`,
      timestamp: nowStamp(),
    };
    setLastResult(res);
    onLogEvent(ok ? 'info' : 'warn', 'KotlinBridge', res.message);
  };

  return (
    <section aria-label="Android App & Phone Control" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Phone & App Control
          </h2>
          <p className="text-xs text-slate-400">
            Stage 4 · User-approved Android deep links, hardware telemetry, and system actions
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refreshTelemetry()}
          disabled={loadingSnap}
          className="flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-4 py-2 text-xs font-medium text-slate-200 hover:border-sky-400/50 hover:text-sky-200 transition-colors"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loadingSnap ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh Device Info</span>
        </button>
      </div>

      {/* Step 4 Execution Result Banner */}
      {lastResult && (
        <div
          className={`flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-xs ${
            lastResult.success
              ? 'border-sky-400/35 bg-sky-500/12 text-sky-100'
              : 'border-amber-400/35 bg-amber-500/10 text-amber-200'
          }`}
          role="status"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-medium">Action Result · {lastResult.timestamp}</p>
              <p className="mt-0.5 opacity-90">{lastResult.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLastResult(null)}
            className="shrink-0 text-slate-300 hover:text-white"
            aria-label="Dismiss result"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Live Device Telemetry & Supported Hardware Actions */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <div className="nexus-panel rounded-2xl p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Battery className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <span>Battery Telemetry</span>
          </div>
          <p className="mt-2 font-mono-tabular text-lg font-semibold text-slate-100">
            {snapshot?.batteryLevel !== null && snapshot?.batteryLevel !== undefined
              ? `${snapshot.batteryLevel}%`
              : 'Unavailable'}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {snapshot?.batteryCharging === true
              ? 'Charging connected'
              : snapshot?.batteryCharging === false
                ? 'On battery power'
                : 'Battery API restricted by browser'}
          </p>
        </div>

        <div className="nexus-panel rounded-2xl p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Wifi className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <span>Connectivity</span>
          </div>
          <p className="mt-2 font-display text-lg font-semibold text-slate-100">
            {snapshot?.online ? 'Online' : 'Offline'}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {snapshot?.connectionType
              ? `Link: ${snapshot.connectionType.toUpperCase()}`
              : 'Standard browser network check'}
            {' · '}
            {snapshot?.screenLabel ?? ''}
          </p>
        </div>

        <div className="nexus-panel rounded-2xl p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Share2 className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <span>System Share Sheet</span>
          </div>
          <input
            type="text"
            value={shareNote}
            onChange={(e) => setShareNote(e.target.value)}
            aria-label="Text to share"
            className="h-9 rounded-lg border border-slate-700/80 bg-[#060B16] px-2.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void handleRequestShare()}
            className="min-h-[38px] rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
          >
            Share via Android
          </button>
        </div>

        <div className="nexus-panel rounded-2xl p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Vibrate className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <span>Haptic Feedback</span>
          </div>
          <p className="text-xs text-slate-400">
            {snapshot?.vibrateSupported
              ? 'Vibration motor API available'
              : 'Requires Android Chrome'}
          </p>
          <button
            type="button"
            onClick={handleRequestHaptic}
            className="min-h-[38px] rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
          >
            Test Haptic Pulse
          </button>
        </div>
      </div>

      {/* Native Android Hardware, Overlay & Accessibility Controls */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {/* Flashlight / Torch */}
        <div className="nexus-panel rounded-2xl p-4 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Flashlight className="h-4 w-4 text-sky-400" aria-hidden="true" />
                <span>Torch / Flashlight</span>
              </div>
              <span
                className={`text-[11px] font-medium ${
                  torchOn ? 'text-amber-300' : 'text-slate-400'
                }`}
              >
                {nativeMode
                  ? torchSupported
                    ? torchOn
                      ? 'ON'
                      : 'OFF'
                    : 'No Flash'
                  : 'APK Only'}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-400">
              Toggle rear LED flashlight directly or say &quot;turn on torch&quot; / &quot;turn off torch&quot;.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => handleToggleTorch(true)}
              className={`flex-1 min-h-[40px] rounded-xl border px-3 text-xs font-medium transition-colors ${
                torchOn
                  ? 'border-amber-400/60 bg-amber-500/20 text-amber-100'
                  : 'border-sky-400/35 bg-sky-500/15 text-sky-100 hover:bg-sky-500/25'
              }`}
            >
              Torch ON
            </button>
            <button
              type="button"
              onClick={() => handleToggleTorch(false)}
              className="flex-1 min-h-[40px] rounded-xl border border-slate-700 bg-slate-900/80 px-3 text-xs font-medium text-slate-200 hover:border-slate-500 transition-colors"
            >
              Torch OFF
            </button>
          </div>
        </div>

        {/* Display Over Other Apps (Floating Orb) */}
        <div className="nexus-panel rounded-2xl p-4 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Layers className="h-4 w-4 text-sky-400" aria-hidden="true" />
                <span>Display Over Apps</span>
              </div>
              <span
                className={`text-[11px] font-medium ${
                  overlayGranted ? 'text-sky-300' : 'text-amber-300'
                }`}
              >
                {nativeMode
                  ? overlayGranted
                    ? overlayActive
                      ? 'Orb Active'
                      : 'Permitted'
                    : 'Permission Needed'
                  : 'APK Only'}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-400">
              Show a draggable floating NEXUS orb over WhatsApp, YouTube, and any screen.
            </p>
          </div>
          <div className="flex gap-2">
            {!overlayGranted && (
              <button
                type="button"
                onClick={() => handleOverlayToggle(true)}
                className="flex-1 min-h-[40px] rounded-xl border border-amber-400/45 bg-amber-500/15 px-3 text-xs font-medium text-amber-100 hover:bg-amber-500/25"
              >
                Allow Overlay
              </button>
            )}
            <button
              type="button"
              onClick={() => handleOverlayToggle(!overlayActive)}
              className="flex-1 min-h-[40px] rounded-xl border border-sky-400/35 bg-sky-500/15 px-3 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
            >
              {overlayActive ? 'Hide Floating Orb' : 'Show Floating Orb'}
            </button>
          </div>
        </div>

        {/* Accessibility Service & Global Navigation */}
        <div className="nexus-panel rounded-2xl p-4 flex flex-col justify-between gap-3">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Accessibility className="h-4 w-4 text-sky-400" aria-hidden="true" />
                <span>Accessibility Control</span>
              </div>
              <span
                className={`text-[11px] font-medium ${
                  accessibilityActive ? 'text-sky-300' : 'text-amber-300'
                }`}
              >
                {nativeMode
                  ? accessibilityActive
                    ? 'Enabled'
                    : 'Not Enabled'
                  : 'APK Only'}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-400">
              Enable &quot;NEXUS Assistant Control&quot; for global Home, Back, Recents & Notifications actions.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={handleOpenAccessibility}
              className="min-h-[38px] rounded-xl border border-sky-400/35 bg-sky-500/15 px-3 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
            >
              {accessibilityActive ? 'Accessibility Settings' : 'Enable Accessibility'}
            </button>
            {accessibilityActive &&
              (
                [
                  { id: 'home', label: 'Home' },
                  { id: 'back', label: 'Back' },
                  { id: 'recents', label: 'Recents' },
                  { id: 'notifications', label: 'Notifs' },
                ] as { id: NativeGlobalAction; label: string }[]
              ).map((act) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={() => handleGlobalAction(act.id, act.label)}
                  className="min-h-[38px] rounded-xl border border-slate-700 bg-slate-900/80 px-2.5 text-xs font-medium text-slate-200 hover:border-sky-400/40"
                >
                  {act.label}
                </button>
              ))}
          </div>
        </div>
      </div>

      {/* App Launcher & Deep-Link Directory */}
      <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Android App Links & Custom Shortcuts
            </h3>
          </div>

          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/15 px-3.5 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{showAddForm ? 'Close Form' : 'Add Shortcut'}</span>
          </button>
        </div>

        {showAddForm && (
          <form
            onSubmit={handleCreateShortcut}
            className="rounded-xl border border-slate-800 bg-[#060B16]/85 p-4 space-y-3"
          >
            <p className="text-xs font-medium text-slate-200">
              Register Custom App Link or URI Scheme
            </p>
            {formError && (
              <p className="text-xs text-red-300">{formError}</p>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <input
                type="text"
                placeholder="App Name (e.g. Notion)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="h-11 rounded-xl border border-slate-700/80 bg-[#060B16] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <input
                type="text"
                placeholder="https://... or tel: / sms:"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                className="h-11 rounded-xl border border-slate-700/80 bg-[#060B16] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <input
                type="text"
                placeholder="Short note (optional)"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                className="h-11 rounded-xl border border-slate-700/80 bg-[#060B16] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="submit"
                className="min-h-[40px] rounded-xl bg-sky-500 px-4 text-xs font-medium text-slate-950 hover:bg-sky-400"
              >
                Save Shortcut
              </button>
            </div>
          </form>
        )}

        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search apps, packages, or categories..."
            aria-label="Search Android app shortcuts"
            className="h-11 w-full rounded-xl border border-slate-700/80 bg-[#060B16]/90 pl-10 pr-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {filteredShortcuts.map((app) => (
            <div
              key={app.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#060B16]/75 p-3.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-display text-sm font-semibold text-slate-100 truncate">
                    {app.name}
                  </span>
                  <span className="text-[11px] text-slate-400 shrink-0">
                    · {app.category}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-xs text-slate-400">
                  {app.description}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {app.isCustom && (
                  <button
                    type="button"
                    onClick={() => onRemoveCustomShortcut(app.id)}
                    className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-400 hover:text-red-300"
                    aria-label={`Remove ${app.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => requestLaunchApp(app)}
                  className="flex min-h-[40px] items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/25 transition-colors"
                >
                  <span>Open</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>

        {nativeMode && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-400/25 bg-sky-500/8 p-3">
            <span className="text-xs font-medium text-sky-200 mr-1">
              Kotlin System Settings:
            </span>
            {(
              [
                { id: 'wifi', label: 'Wi-Fi' },
                { id: 'bluetooth', label: 'Bluetooth' },
                { id: 'display', label: 'Display' },
                { id: 'overlay', label: 'Overlay' },
                { id: 'accessibility', label: 'Accessibility' },
                { id: 'app-details', label: 'App Info' },
                { id: 'settings', label: 'All Settings' },
              ] as { id: SystemSettingsScreen; label: string }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleOpenSystemSettings(item.id, item.label)}
                className="min-h-[36px] rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-start gap-2.5 rounded-xl border border-slate-800/80 bg-[#060B16]/70 p-3.5 text-xs leading-relaxed text-slate-400">
          <Info className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" aria-hidden="true" />
          <span>
            {nativeMode
              ? `Native Kotlin APK bridge active: ${nativeApps.length} installed OPPO/Android apps discovered via PackageManager.`
              : 'Browser PWAs launch apps via verified Android App Links & URI schemes with your approval. When packaged with the Kotlin Android project, NEXUS automatically scans all installed apps via PackageManager and opens ColorOS settings screens.'}
          </span>
        </div>
      </div>

      {/* 4-Step Confirmation Modal */}
      {pendingAction && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-action-title"
        >
          <div className="nexus-panel w-full max-w-md rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-sky-400" aria-hidden="true" />
              <h3
                id="confirm-action-title"
                className="font-display text-base font-semibold text-slate-100"
              >
                Confirm Action: {pendingAction.title}
              </h3>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-800 bg-[#060B16]/80 p-3.5 text-xs">
              <p className="text-slate-200">{pendingAction.explanation}</p>
              <p className="text-slate-400 break-all">
                <strong className="text-slate-300">Target:</strong>{' '}
                {pendingAction.targetDisplay}
              </p>
              <p className="text-slate-400">
                <strong className="text-slate-300">Scope:</strong>{' '}
                {pendingAction.permissionScope}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="min-h-[44px] rounded-xl border border-slate-700 px-4 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>

              {pendingAction.kind === 'open-url' &&
              pendingAction.launchUrl &&
              !pendingAction.launchUrl.startsWith('android-app://') ? (
                <a
                  href={pendingAction.launchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => void handleExecutePending()}
                  className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                >
                  <span>Approve & Open</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleExecutePending()}
                  className="min-h-[44px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                >
                  Approve & Execute
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
