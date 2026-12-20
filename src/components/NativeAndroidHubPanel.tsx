import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Cpu,
  Eye,
  ExternalLink,
  Flashlight,
  Layers,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Volume2,
  Wrench,
} from 'lucide-react';
import {
  isNativeAndroidApk,
  openNativeAccessibilitySettings,
  openNativeSystemSettings,
  openNotificationListenerSettingsNative,
} from '../core/nativeBridge';
import {
  discoverNativeCapabilities,
  dispatchNativeCommand,
  subscribeTypedNativeEvents,
  type NativeBridgeHealthSummary,
  type NativeEventRecord,
  type NotificationSummaryReport,
  type WorkManagerTaskRecord,
} from '../modules/native/nativeCommandLayer';
import {
  loadPhysicalDeviceChecklist,
  resetPhysicalDeviceChecklist,
  updatePhysicalDeviceCheck,
  type PhysicalCheckStatus,
  type PhysicalDeviceCheckItem,
} from '../modules/native/deviceVerificationChecklist';

const STATUS_BADGE: Record<PhysicalCheckStatus, string> = {
  PENDING_DEVICE_TEST: 'border-amber-400/35 bg-amber-500/10 text-amber-200',
  PASSED_ON_DEVICE: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
  FAILED_ON_DEVICE: 'border-rose-400/40 bg-rose-500/15 text-rose-300',
  NOT_SUPPORTED_ON_HW: 'border-white/15 bg-white/5 text-[#8995A3]',
};

export const NativeAndroidHubPanel: React.FC = () => {
  const [health, setHealth] = useState<NativeBridgeHealthSummary>(() =>
    discoverNativeCapabilities()
  );
  const [events, setEvents] = useState<NativeEventRecord[]>([]);
  const [workTasks, setWorkTasks] = useState<WorkManagerTaskRecord[]>([]);
  const [notifSummary, setNotifSummary] = useState<NotificationSummaryReport | null>(null);
  const [commandNote, setCommandNote] = useState<string | null>(null);
  const [checklist, setChecklist] = useState<PhysicalDeviceCheckItem[]>(() =>
    loadPhysicalDeviceChecklist()
  );
  const [showChecklist, setShowChecklist] = useState(false);

  const refreshBridgeState = useCallback(async () => {
    const summary = discoverNativeCapabilities();
    setHealth(summary);
    if (summary.isApk) {
      const workRes = await dispatchNativeCommand<{ tasks?: WorkManagerTaskRecord[] }>({
        command: 'background.list_work',
      });
      if (workRes.ok && workRes.data?.tasks) {
        setWorkTasks(workRes.data.tasks);
      }
      const notifRes = await dispatchNativeCommand<NotificationSummaryReport>({
        command: 'notifications.summary',
      });
      if (notifRes.ok && notifRes.data) {
        setNotifSummary(notifRes.data);
      }
    }
  }, []);

  useEffect(() => {
    void refreshBridgeState();
    const unsub = subscribeTypedNativeEvents((ev) => {
      setEvents((prev) => [ev, ...prev].slice(0, 20));
      if (ev.type === 'permission_changed' || ev.type === 'native_task_update') {
        void refreshBridgeState();
      }
    });
    return () => {
      unsub();
    };
  }, [refreshBridgeState]);

  const handleQuickCommand = async (
    command:
      | 'device.set_torch'
      | 'device.set_volume'
      | 'device.connectivity'
      | 'background.schedule_work'
      | 'apps.list',
    params?: Record<string, unknown>
  ) => {
    const res = await dispatchNativeCommand({ command, params });
    if (res.ok && res.verified) {
      setCommandNote(`Verified: ${command} completed in ${res.durationMs}ms.`);
      void refreshBridgeState();
    } else {
      setCommandNote(`${res.errorCode ?? 'ERROR'}: ${res.errorMessage ?? 'Command not executed.'}`);
    }
  };

  const handleUpdateCheck = (id: string, status: PhysicalCheckStatus) => {
    setChecklist(updatePhysicalDeviceCheck(id, status));
  };

  const passedDeviceCount = checklist.filter((c) => c.status === 'PASSED_ON_DEVICE').length;

  return (
    <div className="space-y-3 rounded-2xl border border-[#19E6D4]/25 bg-[#0F1722]/90 p-3.5">
      {/* Header & Bridge Compatibility */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-[#19E6D4]" />
          <div>
            <h4 className="text-xs font-semibold text-white">
              Deep Native Android Bridge (Phase 4.8)
            </h4>
            <p className="text-[10px] text-[#8995A3]">
              Package {health.packageId} &middot;{' '}
              {health.isApk
                ? `Bridge v${health.bridgeVersion} (${health.versionCompatible ? 'Compatible' : 'Legacy'}) · SDK ${health.sdkInt ?? '?'}`
                : 'Web / PWA Mode — Native Android features honestly gated'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void refreshBridgeState()}
            className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-medium text-slate-200 hover:bg-white/10"
          >
            <RefreshCw className="h-3 w-3" />
            Probe Bridge
          </button>
          <button
            type="button"
            onClick={() => setShowChecklist((v) => !v)}
            className="flex items-center gap-1 rounded-xl border border-[#19E6D4]/35 bg-[#19E6D4]/10 px-2.5 py-1 text-[10px] font-semibold text-[#19E6D4]"
          >
            <ClipboardCheck className="h-3 w-3" />
            APK Checklist ({passedDeviceCount}/{checklist.length})
          </button>
        </div>
      </div>

      {commandNote && (
        <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
          {commandNote}
        </div>
      )}

      {/* Capability Matrix */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {health.capabilities.map((cap) => (
          <div
            key={cap.id}
            className="rounded-xl border border-white/10 bg-[#0B0F14]/75 p-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] font-semibold text-white">{cap.label}</span>
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                  !cap.supported
                    ? 'bg-white/5 text-[#8995A3]'
                    : cap.permissionGranted
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-amber-500/15 text-amber-200'
                }`}
              >
                {!cap.supported
                  ? 'UNAVAILABLE'
                  : cap.permissionGranted
                    ? 'READY'
                    : 'NEEDS PERMISSION'}
              </span>
            </div>
            <p className="mt-1 text-[10px] text-[#8995A3]">{cap.reason}</p>
          </div>
        ))}
      </div>

      {/* Explicit Service Quick Routes & Verified Controls */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => {
            const ok = openNativeAccessibilitySettings();
            if (!ok) setCommandNote('Accessibility Settings route requires Android APK.');
          }}
          className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-[10px] text-slate-200 hover:bg-white/10"
        >
          <Eye className="h-3 w-3 text-[#19E6D4]" />
          Accessibility Settings
          <ExternalLink className="h-2.5 w-2.5 opacity-60" />
        </button>
        <button
          type="button"
          onClick={() => {
            const ok = openNotificationListenerSettingsNative();
            if (!ok) setCommandNote('Notification Listener Settings route requires Android APK.');
          }}
          className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-[10px] text-slate-200 hover:bg-white/10"
        >
          <Bell className="h-3 w-3 text-[#19E6D4]" />
          Notification Access
          <ExternalLink className="h-2.5 w-2.5 opacity-60" />
        </button>
        <button
          type="button"
          onClick={() => {
            const ok = openNativeSystemSettings('battery-optimization');
            if (!ok) setCommandNote('Battery optimization screen requires Android APK.');
          }}
          className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-[10px] text-slate-200 hover:bg-white/10"
        >
          <Cpu className="h-3 w-3 text-[#19E6D4]" />
          Battery Optimization ({health.isIgnoringBatteryOptimizations ? 'Unrestricted' : 'OS Managed'})
        </button>
        <button
          type="button"
          onClick={() => void handleQuickCommand('device.set_torch')}
          className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-[10px] text-slate-200 hover:bg-white/10"
        >
          <Flashlight className="h-3 w-3 text-amber-300" />
          Verify Torch
        </button>
        <button
          type="button"
          onClick={() => void handleQuickCommand('device.set_volume', { stream: 'media', delta: 0 })}
          className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-[10px] text-slate-200 hover:bg-white/10"
        >
          <Volume2 className="h-3 w-3 text-sky-300" />
          Check Volume
        </button>
        <button
          type="button"
          onClick={() =>
            void handleQuickCommand('background.schedule_work', {
              taskId: `chk-${Date.now()}`,
              taskType: 'checkpoint_sync',
              title: 'Manual Checkpoint Verification',
              note: 'Verified from Device Intelligence',
              delaySeconds: 1,
            })
          }
          className="flex items-center gap-1 rounded-xl border border-[#19E6D4]/30 bg-[#19E6D4]/10 px-2.5 py-1.5 text-[10px] text-[#19E6D4] hover:bg-[#19E6D4]/20"
        >
          <Clock className="h-3 w-3" />
          Schedule WorkManager Checkpoint
        </button>
      </div>

      {/* Notifications & WorkManager Snapshots (when APK active) */}
      {(notifSummary || workTasks.length > 0) && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {notifSummary && (
            <div className="rounded-xl border border-white/10 bg-[#0B0F14]/75 p-2.5 text-[10px]">
              <div className="flex items-center gap-1.5 font-semibold text-white">
                <Bell className="h-3 w-3 text-[#19E6D4]" />
                Notification Summary ({notifSummary.totalCaptured})
              </div>
              <p className="mt-1 text-[#8995A3]">
                Emails: {notifSummary.emailCount} &middot; SMS: {notifSummary.smsCount} &middot; Redacted OTP/secrets: {notifSummary.redactedCount}
              </p>
            </div>
          )}
          {workTasks.length > 0 && (
            <div className="rounded-xl border border-white/10 bg-[#0B0F14]/75 p-2.5 text-[10px]">
              <div className="flex items-center gap-1.5 font-semibold text-white">
                <Layers className="h-3 w-3 text-[#19E6D4]" />
                WorkManager Checkpoints ({workTasks.length})
              </div>
              <p className="mt-1 truncate text-[#8995A3]">
                Latest: {workTasks[0]?.title} ({workTasks[0]?.status})
              </p>
            </div>
          )}
        </div>
      )}

      {/* Live Native Events Feed */}
      <div className="rounded-xl border border-white/10 bg-[#0B0F14]/75 p-2.5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold text-white">
            <Activity className="h-3.5 w-3.5 text-[#19E6D4]" />
            Native Lifecycle &amp; System Events ({events.length})
          </span>
          <span className="font-mono text-[9px] text-[#8995A3]">
            {isNativeAndroidApk() ? 'APK stream ready' : 'PWA idle'}
          </span>
        </div>
        {events.length === 0 ? (
          <p className="mt-1 text-[10px] text-[#8995A3]">
            No native Android events captured in this session yet. Events fire on lifecycle, battery, connectivity, permission, notification, or WorkManager updates.
          </p>
        ) : (
          <div className="mt-1.5 max-h-28 space-y-1 overflow-y-auto">
            {events.slice(0, 8).map((ev) => (
              <div
                key={ev.id}
                className="flex items-center justify-between gap-2 rounded bg-white/5 px-2 py-1 text-[10px]"
              >
                <span className="truncate text-slate-200">{ev.summary}</span>
                <span className="shrink-0 font-mono text-[9px] text-[#8995A3]">{ev.type}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Physical-Device APK Verification Checklist */}
      {showChecklist && (
        <div className="space-y-2 rounded-xl border border-white/10 bg-[#0B0F14]/90 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Wrench className="h-3.5 w-3.5 text-[#19E6D4]" />
              <span className="text-xs font-semibold text-white">
                Physical-Device APK Verification Checklist
              </span>
            </div>
            <button
              type="button"
              onClick={() => setChecklist(resetPhysicalDeviceChecklist())}
              className="rounded border border-white/15 px-2 py-0.5 text-[10px] text-[#8995A3] hover:text-white"
            >
              Reset All
            </button>
          </div>
          <p className="text-[10px] text-amber-200/90">
            Automated Node tests verify TypeScript contracts and mocks only. Actual Android OS verification below must be recorded on a physical device running the compiled APK.
          </p>

          <div className="space-y-2">
            {checklist.map((item) => (
              <div
                key={item.id}
                className="rounded-lg border border-white/10 bg-[#0F1722]/75 p-2.5 text-[10px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-semibold text-white">
                    {item.area}: {item.title}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold ${STATUS_BADGE[item.status]}`}
                  >
                    {item.status}
                  </span>
                </div>
                <p className="mt-1 text-slate-300">{item.steps}</p>
                <p className="mt-0.5 text-[#8995A3]">Expected: {item.expectedOutcome}</p>
                <p className="mt-0.5 font-mono text-[9px] text-sky-300/80">
                  Automated: {item.automatedCoverage}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleUpdateCheck(item.id, 'PASSED_ON_DEVICE')}
                    className="flex items-center gap-1 rounded border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 text-[9px] font-semibold text-emerald-300"
                  >
                    <CheckCircle2 className="h-2.5 w-2.5" />
                    Mark Device Passed
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUpdateCheck(item.id, 'FAILED_ON_DEVICE')}
                    className="rounded border border-rose-400/35 bg-rose-500/10 px-2 py-0.5 text-[9px] font-semibold text-rose-300"
                  >
                    Mark Failed
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUpdateCheck(item.id, 'NOT_SUPPORTED_ON_HW')}
                    className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[9px] text-[#8995A3]"
                  >
                    HW Unsupported
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-start gap-1.5 text-[10px] text-[#8995A3]">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#19E6D4]" />
        <span>
          Privacy &amp; Safety Guardrails: Password inputs and OTP/secret notification tokens are redacted automatically. Interactive Accessibility taps and notification dismissals require explicit approval.
        </span>
      </div>
    </div>
  );
};
