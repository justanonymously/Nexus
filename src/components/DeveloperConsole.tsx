import React from 'react';
import {
  Activity,
  CheckCircle2,
  Download,
  RefreshCw,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  DeviceTelemetry,
  DiagnosticLogEntry,
  NexusSettings,
  PermissionSnapshot,
  SystemStatusResponse,
} from '../core/types';

interface DeveloperConsoleProps {
  isOnline: boolean;
  settings: NexusSettings;
  telemetry: DeviceTelemetry | null;
  permissions: PermissionSnapshot[];
  serverStatus: SystemStatusResponse | null;
  serverError: string | null;
  logs: DiagnosticLogEntry[];
  isRefreshing: boolean;
  onRefresh: () => void;
  onClearLogs: () => void;
  onTestPermission: (permissionId: string) => void;
}

export const DeveloperConsole: React.FC<DeveloperConsoleProps> = ({
  isOnline,
  settings,
  telemetry,
  permissions,
  serverStatus,
  serverError,
  logs,
  isRefreshing,
  onRefresh,
  onClearLogs,
  onTestPermission,
}) => {
  const handleExportLogs = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      stage: 6,
      online: isOnline,
      telemetry,
      permissions,
      serverStatus,
      logs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-diagnostics-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section aria-label="Developer Console" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Developer Console
          </h2>
          <p className="text-xs text-slate-400">
            Live connection, server AI readiness, Android/browser permissions, and event logs
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing}
          className="flex min-h-[42px] items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-4 py-2 text-xs font-medium text-teal-100 transition-colors hover:border-teal-300/40 hover:bg-white/[0.08] disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{isRefreshing ? 'Probing...' : 'Refresh Probes'}</span>
        </button>
      </div>

      {/* Top diagnostic status cards */}
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
        <div className="nexus-panel rounded-2xl p-4.5">
          <p className="text-xs text-slate-400">Connection Status</p>
          <div className="mt-2 flex items-center gap-2">
            {isOnline ? (
              <CheckCircle2 className="h-4 w-4 text-teal-300" aria-hidden="true" />
            ) : (
              <XCircle className="h-4 w-4 text-amber-400" aria-hidden="true" />
            )}
            <span className="font-display text-base font-semibold text-slate-50">
              {isOnline ? 'Network Connected' : 'Offline Mode'}
            </span>
          </div>
          <p className="mt-1.5 font-mono-tabular text-xs text-slate-400">
            {telemetry?.platformLabel ?? 'Detecting platform...'}
            {telemetry?.connectionType ? ` · ${telemetry.connectionType.toUpperCase()}` : ''}
          </p>
        </div>

        <div className="nexus-panel rounded-2xl p-4.5">
          <p className="text-xs text-slate-400">AI Model & Backend</p>
          <div className="mt-2 flex items-center gap-2">
            {serverStatus?.serverOnline ? (
              <Activity className="h-4 w-4 text-teal-300" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-red-400" aria-hidden="true" />
            )}
            <span className="font-display text-base font-semibold text-slate-50 truncate">
              {settings.selectedModel}
            </span>
          </div>
          <p className="mt-1.5 text-xs text-slate-400">
            {serverError
              ? `Backend unreachable: ${serverError}`
              : serverStatus
                ? `Server online · Key ${
                    serverStatus.geminiKeyConfigured ? 'configured' : 'missing'
                  } · ${serverStatus.aiEndpointReady ? 'AI Ready' : 'Awaiting key'}`
                : 'Checking server status...'}
          </p>
        </div>

        <div className="nexus-panel rounded-2xl p-4.5">
          <p className="text-xs text-slate-400">Service Availability</p>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono-tabular text-base font-semibold text-amber-200">
              {telemetry?.batteryLevel !== null && telemetry?.batteryLevel !== undefined
                ? `${telemetry.batteryLevel}% Battery`
                : 'All Systems Active'}
            </span>
            {telemetry?.batteryCharging && (
              <span className="text-xs text-teal-300">Charging</span>
            )}
          </div>
          <p className="mt-1.5 text-xs text-slate-400">
            Speech Rec: {telemetry?.speechRecognitionSupported ? 'Supported' : 'Unavailable'} · TTS:{' '}
            {telemetry?.speechSynthesisSupported ? 'Supported' : 'Unavailable'}
          </p>
        </div>
      </div>

      {/* Permission table */}
      <div className="nexus-panel rounded-3xl p-4 sm:p-5">
        <h3 className="font-display text-sm font-semibold text-slate-50">
          Permission Status & Native Android Boundaries
        </h3>
        <div className="mt-3 divide-y divide-white/[0.08]">
          {permissions.map((perm) => (
            <div
              key={perm.id}
              className="flex flex-col gap-2 py-3 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-100">
                  <span>{perm.label}</span>
                  <span className="text-xs font-normal text-slate-400">
                    · {perm.androidEquivalent}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-400">{perm.requiredFor}</p>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span
                  className={`text-xs font-medium capitalize ${
                    perm.state === 'granted'
                      ? 'text-teal-300'
                      : perm.state === 'denied'
                        ? 'text-red-300'
                        : perm.state === 'native-only'
                          ? 'text-slate-400'
                          : 'text-amber-300'
                  }`}
                >
                  {perm.state === 'native-only' ? 'Native APK Only' : perm.state}
                </span>

                {perm.canTestInBrowser && perm.state !== 'unsupported' && (
                  <button
                    type="button"
                    onClick={() => onTestPermission(perm.id)}
                    className="min-h-[36px] rounded-full border border-white/10 bg-white/[0.05] px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:border-teal-300/45 hover:text-teal-200 transition-colors"
                  >
                    Request
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Diagnostic Event & Error Logs */}
      <div className="nexus-panel rounded-3xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
          <h3 className="font-display text-sm font-semibold text-slate-100">
            System & Error Logs
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportLogs}
              className="flex min-h-[36px] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-xs text-slate-300 hover:border-teal-300/40 hover:text-teal-200 transition-colors"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              onClick={onClearLogs}
              className="flex min-h-[36px] items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-xs text-slate-300 hover:border-red-400/40 hover:text-red-200 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {logs.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            No diagnostic events recorded in this session.
          </p>
        ) : (
          <div className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1">
            {logs.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-col gap-1 rounded-2xl border border-white/[0.06] bg-black/25 px-3.5 py-2.5 text-xs sm:flex-row sm:items-baseline sm:gap-3"
              >
                <span className="font-mono-tabular text-[11px] text-slate-500 shrink-0">
                  {entry.timestamp}
                </span>
                <span
                  className={`font-mono-tabular text-[11px] font-semibold uppercase shrink-0 ${
                    entry.level === 'error'
                      ? 'text-red-400'
                      : entry.level === 'warn'
                        ? 'text-amber-300'
                        : 'text-teal-300'
                  }`}
                >
                  {entry.level}
                </span>
                <span className="font-medium text-slate-300 shrink-0">
                  {entry.source}
                </span>
                <span className="text-slate-300 break-words">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
