import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Battery,
  BatteryCharging,
  CheckCircle2,
  Cpu,
  ExternalLink,
  HardDrive,
  Info,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  createDeviceIntelligenceProvider,
  formatBytes,
  formatUptime,
  recordDeviceAlertsToTimeline,
  type CapabilityPermissionState,
  type DeviceIntelligenceReport,
  type PermissionMonitorItem,
} from '../modules/device/deviceIntelligenceService';
import { recordTimelineEvent } from '../modules/timeline/timelineStore';
import { NativeAndroidHubPanel } from './NativeAndroidHubPanel';

const REFRESH_INTERVAL_MS = 30_000;

const PERM_BADGE: Record<CapabilityPermissionState, { label: string; className: string }> = {
  GRANTED: { label: 'GRANTED', className: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300' },
  NOT_GRANTED: { label: 'NOT GRANTED', className: 'border-amber-400/40 bg-amber-500/15 text-amber-200' },
  RESTRICTED: { label: 'RESTRICTED', className: 'border-rose-400/40 bg-rose-500/15 text-rose-300' },
  UNSUPPORTED: { label: 'UNSUPPORTED', className: 'border-white/15 bg-white/5 text-[#8995A3]' },
  UNKNOWN: { label: 'UNKNOWN', className: 'border-sky-400/35 bg-sky-500/10 text-sky-200' },
};

const SOURCE_LABEL: Record<'android-native' | 'web-api' | 'unavailable', string> = {
  'android-native': 'Native Android',
  'web-api': 'Web API',
  unavailable: 'Not exposed',
};

export const DeviceIntelligenceView: React.FC = () => {
  const provider = useMemo(() => createDeviceIntelligenceProvider(), []);
  const [report, setReport] = useState<DeviceIntelligenceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastActionNote, setLastActionNote] = useState<string | null>(null);
  const prevAlertIdsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  const runProbe = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true);
      try {
        const next = await provider.captureDetailedReport();
        if (!mountedRef.current) return;
        setReport(next);
        prevAlertIdsRef.current = recordDeviceAlertsToTimeline(next.alerts, prevAlertIdsRef.current);
        if (manual) {
          recordTimelineEvent({
            category: 'device',
            status: next.backend.online ? 'success' : 'failure',
            title: 'Device Intelligence refreshed',
            summary: `${next.platform} · Backend ${next.backend.online ? `online (${next.backend.latencyMs ?? 0}ms)` : 'offline'} · ${next.alerts.length} alert(s).`,
            source: 'DeviceIntelligence',
            durationMs: next.backend.latencyMs ?? undefined,
          });
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [provider]
  );

  // Lifecycle-aware polling: refresh only when visible & re-check immediately on focus return
  useEffect(() => {
    mountedRef.current = true;
    void runProbe(false);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void runProbe(false);
      }
    };

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void runProbe(false);
      }
    }, REFRESH_INTERVAL_MS);

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [runProbe]);

  const handleOpenSettings = (item: PermissionMonitorItem) => {
    const opened = provider.openPermissionSettings(item);
    if (opened) {
      setLastActionNote(
        `Opened Android settings for ${item.label}. Return to NEXUS to automatically re-check its real status.`
      );
    } else {
      setLastActionNote(
        `Unable to open Android settings for ${item.label} in this environment (requires installed APK).`
      );
    }
    setTimeout(() => setLastActionNote(null), 5000);
  };

  if (loading && !report) {
    return (
      <div className="nexus-panel flex items-center justify-center gap-2 p-8 text-xs text-[#8995A3]">
        <RefreshCw className="h-4 w-4 animate-spin text-[#19E6D4]" />
        Probing live device intelligence...
      </div>
    );
  }

  if (!report) return null;

  const storagePct = report.storage.usedPercent;
  const connText = (v: boolean | null) => (v === true ? 'Connected' : v === false ? 'Disconnected' : 'Not exposed');
  const criticalCount = report.alerts.filter((a) => a.severity === 'critical').length;
  const warningCount = report.alerts.filter((a) => a.severity === 'warning').length;
  const grantedCount = report.permissions.filter((p) => p.status === 'GRANTED').length;

  return (
    <div className="flex flex-col gap-3">
      {/* Header */}
      <div className="nexus-panel flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Smartphone className="h-4 w-4 text-[#19E6D4]" />
            <div>
              <h3 className="text-sm font-semibold text-white">Device Intelligence Center</h3>
              <p className="text-[11px] text-[#8995A3]">{report.dataSourceSummary}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void runProbe(true)}
            disabled={refreshing}
            className="flex items-center gap-1.5 rounded-xl border border-[#19E6D4]/40 bg-[#19E6D4]/15 px-3 py-1.5 text-[11px] font-semibold text-[#19E6D4] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Checking…' : 'Refresh'}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl border border-white/10 bg-[#0B0F14]/70 py-2">
            <p className="font-mono text-sm font-bold text-emerald-300">
              {grantedCount}/{report.permissions.length}
            </p>
            <p className="text-[10px] text-[#8995A3]">Granted</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#0B0F14]/70 py-2">
            <p className="font-mono text-sm font-bold text-amber-300">{warningCount}</p>
            <p className="text-[10px] text-[#8995A3]">Warnings</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#0B0F14]/70 py-2">
            <p className="font-mono text-sm font-bold text-rose-300">{criticalCount}</p>
            <p className="text-[10px] text-[#8995A3]">Critical</p>
          </div>
        </div>

        <p className="font-mono text-[10px] text-[#8995A3]">
          Read-only monitoring · Refreshes every 30s while visible &amp; on return from settings · Last check:{' '}
          {new Date(report.capturedAt).toLocaleTimeString()}
        </p>
      </div>

      {/* Telemetry Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {/* Battery */}
        <div className="nexus-panel flex flex-col gap-2 p-3.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
              {report.battery.charging ? (
                <BatteryCharging className="h-4 w-4 text-emerald-400" />
              ) : (
                <Battery className="h-4 w-4 text-[#19E6D4]" />
              )}
              Battery
            </span>
            <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] text-[#8995A3]">
              {SOURCE_LABEL[report.battery.source]}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div>
              <span className="text-[#8995A3]">Level:</span>{' '}
              <span className="font-mono font-semibold text-white">
                {report.battery.level !== null ? `${report.battery.level}%` : 'Not exposed'}
              </span>
            </div>
            <div>
              <span className="text-[#8995A3]">Status:</span>{' '}
              <span className="font-semibold text-white">
                {report.battery.charging === true
                  ? `Charging${report.battery.chargeSource && report.battery.chargeSource !== 'UNKNOWN' ? ` (${report.battery.chargeSource})` : ''}`
                  : report.battery.charging === false
                    ? 'Discharging'
                    : 'Not exposed'}
              </span>
            </div>
            <div>
              <span className="text-[#8995A3]">Temp:</span>{' '}
              <span className="font-mono text-white">
                {report.battery.temperatureC !== null ? `${report.battery.temperatureC.toFixed(1)}°C` : 'Not exposed'}
              </span>
            </div>
            <div>
              <span className="text-[#8995A3]">Health:</span>{' '}
              <span className="font-mono text-white">
                {report.battery.health ?? 'Not exposed'}
              </span>
            </div>
          </div>
        </div>

        {/* Storage */}
        <div className="nexus-panel flex flex-col gap-2 p-3.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <HardDrive className="h-4 w-4 text-[#19E6D4]" />
              Storage
            </span>
            <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] text-[#8995A3]">
              {SOURCE_LABEL[report.storage.source]}
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[#8995A3]">Available</span>
            <span className="font-mono font-semibold text-white">
              {formatBytes(report.storage.availableBytes)}
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[#8995A3]">Total</span>
            <span className="font-mono text-white">{formatBytes(report.storage.totalBytes)}</span>
          </div>
          {storagePct !== null && (
            <div className="mt-1">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full rounded-full ${storagePct >= 90 ? 'bg-rose-400' : storagePct >= 80 ? 'bg-amber-400' : 'bg-[#19E6D4]'}`}
                  style={{ width: `${Math.min(100, Math.max(0, storagePct))}%` }}
                />
              </div>
              <p className="mt-1 font-mono text-[9px] text-[#8995A3]">
                {storagePct}% used {report.platform === 'web-pwa' ? '(origin sandbox quota)' : '(device data partition)'}
              </p>
            </div>
          )}
        </div>

        {/* Connectivity */}
        <div className="nexus-panel flex flex-col gap-2 p-3.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
              {report.connectivity.internetConnected ? (
                <Wifi className="h-4 w-4 text-emerald-400" />
              ) : (
                <WifiOff className="h-4 w-4 text-rose-400" />
              )}
              Connectivity
            </span>
            <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] text-[#8995A3]">
              {SOURCE_LABEL[report.connectivity.source]}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            <div>
              <span className="text-[#8995A3]">Internet:</span>{' '}
              <span className="font-semibold text-white">{connText(report.connectivity.internetConnected)}</span>
            </div>
            <div>
              <span className="text-[#8995A3]">Wi-Fi:</span>{' '}
              <span className="text-white">{connText(report.connectivity.wifiConnected)}</span>
            </div>
            <div>
              <span className="text-[#8995A3]">Mobile:</span>{' '}
              <span className="text-white">{connText(report.connectivity.mobileConnected)}</span>
            </div>
            <div>
              <span className="text-[#8995A3]">
                {report.connectivity.effectiveType ? 'Link:' : 'Metered:'}
              </span>{' '}
              <span className="font-mono text-white">
                {report.connectivity.effectiveType
                  ? report.connectivity.effectiveType
                  : report.connectivity.metered === null
                    ? 'Not exposed'
                    : report.connectivity.metered
                      ? 'Yes'
                      : 'No'}
              </span>
            </div>
          </div>
        </div>

        {/* Backend Status & Latency */}
        <div className="nexus-panel flex flex-col gap-2 p-3.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <Server className={`h-4 w-4 ${report.backend.online ? 'text-emerald-400' : 'text-rose-400'}`} />
              Backend API
            </span>
            <span
              className={`rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                report.backend.online
                  ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                  : 'border-rose-400/35 bg-rose-500/15 text-rose-300'
              }`}
            >
              {report.backend.online ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            <div>
              <span className="text-[#8995A3]">Latency:</span>{' '}
              <span className="font-mono font-semibold text-[#19E6D4]">
                {report.backend.latencyMs !== null ? `${report.backend.latencyMs}ms` : '—'}
              </span>
            </div>
            <div>
              <span className="text-[#8995A3]">HTTP:</span>{' '}
              <span className="font-mono text-white">{report.backend.statusCode ?? '—'}</span>
            </div>
          </div>
          {report.backend.error && (
            <p className="text-[10px] text-rose-300">Error: {report.backend.error}</p>
          )}
        </div>
      </div>

      {/* Device, OS & App Version */}
      <div className="nexus-panel flex flex-col gap-2 p-3.5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <Cpu className="h-4 w-4 text-[#19E6D4]" />
            System &amp; Application
          </span>
          <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] text-[#8995A3]">
            {SOURCE_LABEL[report.device.source]}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-3">
          <div>
            <span className="text-[#8995A3]">Model:</span>{' '}
            <span className="font-mono text-white">{report.device.model ?? 'Not exposed'}</span>
          </div>
          <div>
            <span className="text-[#8995A3]">Android:</span>{' '}
            <span className="font-mono text-white">
              {report.device.androidVersion ? `Android ${report.device.androidVersion}` : 'Not exposed'}
            </span>
          </div>
          <div>
            <span className="text-[#8995A3]">SDK:</span>{' '}
            <span className="font-mono text-white">{report.device.sdkInt ?? 'Not exposed'}</span>
          </div>
          <div>
            <span className="text-[#8995A3]">App Version:</span>{' '}
            <span className="font-mono text-white">
              {report.device.appVersionName ?? 'Not exposed'}
              {report.device.appVersionCode !== null ? ` (${report.device.appVersionCode})` : ''}
            </span>
          </div>
          <div>
            <span className="text-[#8995A3]">App Uptime:</span>{' '}
            <span className="font-mono text-white">{formatUptime(report.device.appUptimeMs)}</span>
          </div>
          <div>
            <span className="text-[#8995A3]">Device Uptime:</span>{' '}
            <span className="font-mono text-white">{formatUptime(report.device.deviceUptimeMs)}</span>
          </div>
        </div>
      </div>

      {/* Diagnostic Intelligence Alerts */}
      <div className="nexus-panel flex flex-col gap-2 p-4">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-[#FF9F1C]" />
          <h4 className="text-xs font-semibold text-white">Diagnostic Alerts ({report.alerts.length})</h4>
        </div>
        {report.alerts.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            All monitored capabilities and backend checks look healthy.
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {report.alerts.map((alert) => {
              const Icon =
                alert.severity === 'critical'
                  ? XCircle
                  : alert.severity === 'warning'
                    ? AlertTriangle
                    : Info;
              const tone =
                alert.severity === 'critical'
                  ? 'border-rose-400/40 bg-rose-500/10 text-rose-200'
                  : alert.severity === 'warning'
                    ? 'border-amber-400/35 bg-amber-500/10 text-amber-100'
                    : 'border-white/10 bg-[#0B0F14]/75 text-slate-200';
              return (
                <div key={alert.id} className={`rounded-xl border p-2.5 text-[11px] ${tone}`}>
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{alert.title}</span>
                  </div>
                  <p className="mt-1 opacity-90">{alert.detail}</p>
                  {alert.recommendedAction && (
                    <p className="mt-1 text-[10px] opacity-75">Tip: {alert.recommendedAction}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Permission & Capability Monitor */}
      <div className="nexus-panel flex flex-col gap-2.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#19E6D4]" />
            <h4 className="text-xs font-semibold text-white">Permission &amp; Capability Monitor</h4>
          </div>
          <span className="font-mono text-[10px] text-[#8995A3]">Live re-check</span>
        </div>

        {lastActionNote && (
          <div className="rounded-xl border border-[#19E6D4]/35 bg-[#19E6D4]/10 p-2.5 text-[11px] text-[#19E6D4]">
            {lastActionNote}
          </div>
        )}

        <div className="flex flex-col gap-2">
          {report.permissions.map((perm) => {
            const badge = PERM_BADGE[perm.status];
            return (
              <div
                key={perm.id}
                className="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-[#0B0F14]/75 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-white">{perm.label}</span>
                    <span className={`rounded-md border px-1.5 py-0.5 font-mono text-[9px] font-bold ${badge.className}`}>
                      {badge.label}
                    </span>
                    <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[8px] text-[#8995A3]">
                      {SOURCE_LABEL[perm.source]}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[10px] text-slate-300">{perm.requiredFor}</p>
                  <p className="text-[10px] text-[#8995A3]">{perm.detail}</p>
                  <p className="font-mono text-[9px] text-[#8995A3]/70">{perm.androidPermission}</p>
                </div>

                {perm.canOpenSettings && perm.status !== 'GRANTED' && (
                  <button
                    type="button"
                    onClick={() => handleOpenSettings(perm)}
                    className="flex shrink-0 items-center justify-center gap-1 rounded-xl border border-[#19E6D4]/40 bg-[#19E6D4]/10 px-2.5 py-1.5 text-[10px] font-semibold text-[#19E6D4] hover:bg-[#19E6D4]/20"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Open Settings
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <p className="text-[10px] text-[#8995A3]">
          NEXUS never claims a permission is granted without re-checking the OS after you return. Values marked &ldquo;Not exposed&rdquo; or &ldquo;UNSUPPORTED&rdquo; are never fabricated.
        </p>
      </div>

      <NativeAndroidHubPanel />
    </div>
  );
};
