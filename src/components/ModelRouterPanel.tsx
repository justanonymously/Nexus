import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw, Shuffle } from 'lucide-react';
import { getApiAuthHeaders, handleBackendUnauthorized } from '../core/apiAuth';
import { apiUrl } from '../core/nativeBridge';
import type { PublicProviderInfo } from '../modules/ai/providers/providerTypes';
import {
  loadUserRoutingPreferences,
  saveUserRoutingPreferences,
} from '../modules/ai/router/routingPreferencesStore';
import type {
  CostConstraint,
  RouterTelemetrySnapshot,
  UserRoutingPreferences,
} from '../modules/ai/router/routingTypes';

interface RoutingStatusResponse {
  routingMode: string;
  preferences: UserRoutingPreferences;
  telemetry: RouterTelemetrySnapshot;
  providers: PublicProviderInfo[];
}

interface ModelRouterPanelProps {
  serverOnline: boolean;
  onLogEvent?: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

export const ModelRouterPanel: React.FC<ModelRouterPanelProps> = ({
  serverOnline,
  onLogEvent,
}) => {
  const [prefs, setPrefs] = useState<UserRoutingPreferences>(() => loadUserRoutingPreferences());
  const [status, setStatus] = useState<RoutingStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    if (!serverOnline) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(apiUrl('/api/ai/routing/status'), {
        cache: 'no-store',
        headers: getApiAuthHeaders({ Accept: 'application/json' }),
      });
      if (res.status === 401) {
        handleBackendUnauthorized('AUTH_REQUIRED');
        throw new Error('Unlock backend session to inspect router diagnostics.');
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as RoutingStatusResponse;
      setStatus(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch routing diagnostics.');
    } finally {
      setLoading(false);
    }
  }, [serverOnline]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const updatePrefs = async (patch: Partial<UserRoutingPreferences>) => {
    const next = saveUserRoutingPreferences({ ...prefs, ...patch });
    setPrefs(next);
    if (!serverOnline) return;
    try {
      const res = await fetch(apiUrl('/api/ai/routing/preferences'), {
        method: 'POST',
        headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(next),
      });
      if (res.status === 401) {
        handleBackendUnauthorized('AUTH_REQUIRED');
        return;
      }
      if (res.ok) {
        onLogEvent?.('info', 'ModelRouter', 'Updated automatic routing preferences.');
        void fetchStatus();
      }
    } catch {
      // Saved locally even if server sync temporarily fails
    }
  };

  const handleReset = async () => {
    if (!serverOnline) return;
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/ai/routing/reset'), {
        method: 'POST',
        headers: getApiAuthHeaders(),
      });
      if (res.status === 401) {
        handleBackendUnauthorized('AUTH_REQUIRED');
        return;
      }
      if (res.ok) {
        onLogEvent?.('info', 'ModelRouter', 'Reset circuit breakers and routing diagnostics.');
        await fetchStatus();
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="nexus-panel flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shuffle className="h-4 w-4 text-[#19E6D4]" />
          <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">
            Automatic Model Router (Phase 4.4)
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void fetchStatus()}
            disabled={loading || !serverOnline}
            className="rounded-lg border border-white/10 bg-black/25 px-2 py-1 font-mono text-[9px] text-slate-300 hover:border-[#19E6D4]/40 disabled:opacity-40"
          >
            <RefreshCw className={`inline h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => void handleReset()}
            disabled={loading || !serverOnline}
            title="Reset circuit breakers & diagnostics"
            className="rounded-lg border border-white/10 bg-black/25 px-2 py-1 font-mono text-[9px] text-slate-300 hover:border-amber-400/40 disabled:opacity-40"
          >
            <RotateCcw className="inline h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Toggles */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => void updatePrefs({ autoRoutingEnabled: !prefs.autoRoutingEnabled })}
          className={`rounded-xl border px-3 py-2 text-left text-[11px] transition ${
            prefs.autoRoutingEnabled
              ? 'border-[#19E6D4]/45 bg-[#19E6D4]/15 text-[#19E6D4]'
              : 'border-white/10 bg-black/25 text-[#8995A3]'
          }`}
        >
          <div className="font-mono text-[9px] uppercase">Auto Routing</div>
          <div className="font-semibold">{prefs.autoRoutingEnabled ? 'Enabled (Default)' : 'Disabled'}</div>
        </button>

        <button
          type="button"
          onClick={() => void updatePrefs({ fallbackEnabled: !prefs.fallbackEnabled })}
          className={`rounded-xl border px-3 py-2 text-left text-[11px] transition ${
            prefs.fallbackEnabled
              ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
              : 'border-white/10 bg-black/25 text-[#8995A3]'
          }`}
        >
          <div className="font-mono text-[9px] uppercase">Auto Fallback</div>
          <div className="font-semibold">{prefs.fallbackEnabled ? 'Enabled' : 'Disabled'}</div>
        </button>
      </div>

      {/* Selectors */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1 rounded-xl border border-white/10 bg-black/25 px-3 py-2">
          <span className="font-mono text-[9px] uppercase text-[#8995A3]">Preferred Provider</span>
          <select
            value={prefs.preferredProvider}
            onChange={(e) =>
              void updatePrefs({
                preferredProvider: e.target.value as UserRoutingPreferences['preferredProvider'],
              })
            }
            className="rounded-lg border border-white/10 bg-[#0F151D] px-2 py-1 text-[11px] text-slate-200"
          >
            <option value="auto">Auto (Best Match)</option>
            <option value="gemini">Google Gemini</option>
            <option value="openai-compatible">Groq / OpenAI-Compatible</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 rounded-xl border border-white/10 bg-black/25 px-3 py-2">
          <span className="font-mono text-[9px] uppercase text-[#8995A3]">Manual Override</span>
          <select
            value={prefs.manualProviderOverride ?? 'none'}
            onChange={(e) =>
              void updatePrefs({
                manualProviderOverride:
                  e.target.value === 'none'
                    ? null
                    : (e.target.value as UserRoutingPreferences['manualProviderOverride']),
              })
            }
            className="rounded-lg border border-white/10 bg-[#0F151D] px-2 py-1 text-[11px] text-slate-200"
          >
            <option value="none">None (Automatic)</option>
            <option value="gemini">Force Gemini</option>
            <option value="openai-compatible">Force Groq / Compatible</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 rounded-xl border border-white/10 bg-black/25 px-3 py-2">
          <span className="font-mono text-[9px] uppercase text-[#8995A3]">Cost Constraint</span>
          <select
            value={prefs.costConstraint}
            onChange={(e) => void updatePrefs({ costConstraint: e.target.value as CostConstraint })}
            className="rounded-lg border border-white/10 bg-[#0F151D] px-2 py-1 text-[11px] text-slate-200"
          >
            <option value="balanced">Balanced</option>
            <option value="free-first">Fast / Free First</option>
            <option value="quality-first">Quality First</option>
          </select>
        </label>
      </div>

      {error && (
        <p className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-1.5 text-[10px] text-rose-200">
          {error}
        </p>
      )}

      {/* Diagnostics */}
      {status && (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-white/10 bg-black/25 p-2">
              <p className="font-mono text-[9px] uppercase text-[#8995A3]">Routed</p>
              <p className="font-mono text-xs font-bold text-white">{status.telemetry.totalRequests}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/25 p-2">
              <p className="font-mono text-[9px] uppercase text-[#8995A3]">Fallbacks</p>
              <p className="font-mono text-xs font-bold text-amber-300">{status.telemetry.totalFallbacks}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/25 p-2">
              <p className="font-mono text-[9px] uppercase text-[#8995A3]">Breakers</p>
              <p className="font-mono text-xs font-bold text-rose-300">{status.telemetry.totalCircuitBreaks}</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/25 p-2">
              <p className="font-mono text-[9px] uppercase text-[#8995A3]">Deduped</p>
              <p className="font-mono text-xs font-bold text-[#19E6D4]">{status.telemetry.totalDuplicatesBlocked}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {status.providers.map((p) => {
              const breaker = status.telemetry.circuitBreakers.find((b) => b.provider === p.id);
              const stats = status.telemetry.providers.find((s) => s.provider === p.id);
              return (
                <div key={p.id} className="rounded-xl border border-white/10 bg-black/25 p-2.5 text-[10px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[#19E6D4]">{p.id}</span>
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[8px] uppercase ${
                        breaker?.state === 'open'
                          ? 'border-rose-400/40 text-rose-200'
                          : p.configured
                            ? 'border-emerald-400/40 text-emerald-200'
                            : 'border-white/15 text-[#8995A3]'
                      }`}
                    >
                      {breaker?.state === 'open'
                        ? 'BREAKER OPEN'
                        : p.configured
                          ? 'READY'
                          : 'UNCONFIGURED'}
                    </span>
                  </div>
                  <p className="mt-1 text-[#8995A3]">
                    OK: {stats?.successes ?? 0} · Fail: {stats?.failures ?? 0} · Avg: {stats?.avgLatencyMs ?? 0}ms
                  </p>
                </div>
              );
            })}
          </div>

          {status.telemetry.recentDecisions.length > 0 && (
            <div className="flex flex-col gap-1 rounded-xl border border-white/10 bg-black/20 p-2.5">
              <p className="font-mono text-[9px] uppercase text-[#8995A3]">Recent Routing Decisions</p>
              {status.telemetry.recentDecisions.slice(0, 5).map((d) => (
                <div
                  key={d.decisionId}
                  className="flex flex-wrap items-center justify-between gap-1 border-b border-white/5 pb-1 text-[10px] last:border-b-0 last:pb-0"
                >
                  <span className="font-mono text-slate-200">
                    {d.category} → {d.selectedProvider}:{d.selectedModel}
                  </span>
                  <span className={`font-mono text-[9px] ${d.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {d.fallbackUsed ? 'FALLBACK · ' : ''}{d.latencyMs}ms
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
