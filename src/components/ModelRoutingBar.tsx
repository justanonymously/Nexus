import React from 'react';
import {
  Cloud,
  CloudOff,
  Cpu,
  Lock,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Unlock,
} from 'lucide-react';
import type { HybridRoutingMode } from '../core/types';
import type { LocalGemmaStatus } from '../modules/ai/providers/localGemmaTypes';
import type { HybridRoutingDecision } from '../modules/ai/router/hybridRouter';

export interface ModelRoutingBarProps {
  routingMode: HybridRoutingMode;
  privateConversation: boolean;
  shareMemoryWithAI: boolean;
  allowCloudHistoryUpload: boolean;
  localStatus: LocalGemmaStatus;
  cloudAvailable: boolean;
  internetOnline: boolean;
  lastDecision: HybridRoutingDecision | null;
  onChangeMode: (mode: HybridRoutingMode) => void;
  onTogglePrivate: () => void;
  onToggleCloudHistory?: () => void;
  onOpenSettings?: () => void;
}

const MODE_OPTIONS: { value: HybridRoutingMode; label: string }[] = [
  { value: 'intelligent', label: 'Intelligent' },
  { value: 'local-only', label: 'Local Only' },
  { value: 'cloud-only', label: 'Cloud Only' },
  { value: 'manual', label: 'Manual' },
];

function getLocalStatusLabel(status: LocalGemmaStatus): {
  label: string;
  tone: 'ok' | 'warn' | 'muted' | 'err';
} {
  if (!status.supported) return { label: 'Gemma: APK only', tone: 'muted' };
  if (status.state === 'error') return { label: 'Gemma: Error', tone: 'err' };
  if (status.state === 'downloading' || status.state === 'importing') {
    return { label: 'Gemma: Installing', tone: 'warn' };
  }
  if (status.state === 'loading') return { label: 'Gemma: Loading', tone: 'warn' };
  if (status.state === 'generating' || status.generating) {
    return { label: 'Gemma: Generating', tone: 'ok' };
  }
  if (status.loaded && status.installed) {
    const backendLabel = status.backend === 'gpu' ? 'GPU' : 'CPU';
    return { label: `Gemma: Loaded (${backendLabel})`, tone: 'ok' };
  }
  if (status.installed) return { label: 'Gemma: Unloaded', tone: 'warn' };
  return { label: 'Gemma: Not installed', tone: 'muted' };
}

function getActiveProviderBadge(decision: HybridRoutingDecision | null, mode: HybridRoutingMode) {
  if (!decision) {
    if (mode === 'local-only') {
      return { label: 'Local Gemma', icon: Cpu, cls: 'text-emerald-300 border-emerald-400/30 bg-emerald-500/10' };
    }
    if (mode === 'cloud-only') {
      return { label: 'Cloud Gemini', icon: Cloud, cls: 'text-cyan-300 border-cyan-400/30 bg-cyan-500/10' };
    }
    if (mode === 'manual') {
      return { label: 'Ask per prompt', icon: SlidersHorizontal, cls: 'text-amber-300 border-amber-400/30 bg-amber-500/10' };
    }
    return { label: 'Auto Routing', icon: Sparkles, cls: 'text-cyan-300 border-cyan-400/30 bg-cyan-500/10' };
  }
  if (decision.provider === 'local-gemma') {
    return { label: 'Local Gemma 4 E2B', icon: Cpu, cls: 'text-emerald-300 border-emerald-400/30 bg-emerald-500/10' };
  }
  if (decision.provider === 'gemini') {
    const label = decision.targetModelId === 'gemini-4-hydrogen' ? 'Gemini 4 Hydrogen' : 'Gemini 3.5 Flash Lite';
    return { label, icon: Cloud, cls: 'text-cyan-300 border-cyan-400/30 bg-cyan-500/10' };
  }
  if (decision.action === 'request_consent' || decision.action === 'manual_choice') {
    return { label: 'Awaiting Choice', icon: ShieldAlert, cls: 'text-amber-300 border-amber-400/35 bg-amber-500/10' };
  }
  return { label: 'Blocked', icon: ShieldAlert, cls: 'text-rose-300 border-rose-400/35 bg-rose-500/10' };
}

export const ModelRoutingBar: React.FC<ModelRoutingBarProps> = ({
  routingMode,
  privateConversation,
  shareMemoryWithAI,
  allowCloudHistoryUpload,
  localStatus,
  cloudAvailable,
  internetOnline,
  lastDecision,
  onChangeMode,
  onTogglePrivate,
  onToggleCloudHistory,
  onOpenSettings,
}) => {
  const localBadge = getLocalStatusLabel(localStatus);
  const activeBadge = getActiveProviderBadge(lastDecision, routingMode);
  const ActiveIcon = activeBadge.icon;

  const localToneClass =
    localBadge.tone === 'ok'
      ? 'text-emerald-300 border-emerald-400/25 bg-emerald-500/10'
      : localBadge.tone === 'warn'
        ? 'text-amber-300 border-amber-400/25 bg-amber-500/10'
        : localBadge.tone === 'err'
          ? 'text-rose-300 border-rose-400/25 bg-rose-500/10'
          : 'text-slate-400 border-white/10 bg-white/[0.03]';

  const cloudToneClass = cloudAvailable
    ? 'text-cyan-300 border-cyan-400/25 bg-cyan-500/10'
    : 'text-slate-400 border-white/10 bg-white/[0.03]';

  return (
    <div
      className="mb-3 rounded-xl border border-white/10 bg-black/35 px-3 py-2.5 backdrop-blur-md"
      role="region"
      aria-label="Model routing and privacy controls"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: Active provider + availability badges */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium tracking-wide ${activeBadge.cls}`}
            title="Active or last routed provider"
          >
            <ActiveIcon className="h-3 w-3 shrink-0" />
            {activeBadge.label}
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-mono ${localToneClass}`}
            title={localStatus.lastError || localBadge.label}
          >
            <Cpu className="h-3 w-3 shrink-0" />
            {localBadge.label}
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-mono ${cloudToneClass}`}
            title={
              cloudAvailable
                ? 'Cloud Gemini backend available'
                : internetOnline
                  ? 'Cloud Gemini unavailable'
                  : 'Offline'
            }
          >
            {cloudAvailable ? (
              <Cloud className="h-3 w-3 shrink-0" />
            ) : (
              <CloudOff className="h-3 w-3 shrink-0" />
            )}
            {cloudAvailable ? 'Cloud: Online' : internetOnline ? 'Cloud: Unavail' : 'Cloud: Offline'}
          </span>
        </div>

        {/* Right: Mode selector + Private toggle */}
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="sr-only" htmlFor="nexus-routing-mode-select">
            Routing mode
          </label>
          <select
            id="nexus-routing-mode-select"
            value={routingMode}
            onChange={(e) => onChangeMode(e.target.value as HybridRoutingMode)}
            className="rounded-md border border-white/15 bg-black/55 px-2 py-1 text-[11px] text-slate-200 focus:border-cyan-400/50 focus:outline-none"
            aria-label="Model routing mode"
          >
            {MODE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-slate-950 text-slate-100">
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={onTogglePrivate}
            aria-pressed={privateConversation}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
              privateConversation
                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                : 'border-white/15 bg-white/[0.04] text-slate-300 hover:border-white/25'
            }`}
            title={
              privateConversation
                ? 'Private conversation enabled: prompts stay on Local Gemma unless you explicitly approve Cloud Gemini.'
                : 'Enable private conversation mode to keep prompts on Local Gemma by default.'
            }
          >
            {privateConversation ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
            {privateConversation ? 'Private' : 'Standard'}
          </button>

          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] text-slate-300 transition hover:border-white/25 hover:text-white"
            >
              Setup
            </button>
          )}
        </div>
      </div>

      {/* Bottom row: routing reason & active privacy guard summary */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-1.5 text-[10.5px] text-slate-400">
        <p className="min-w-0 flex-1 truncate" title={lastDecision?.reason ?? 'Routing engine ready'}>
          {lastDecision ? (
            <>
              <span className="text-slate-300">Route:</span> {lastDecision.reason}
              {lastDecision.limitationNote ? (
                <span className="ml-1.5 text-amber-300/90">({lastDecision.limitationNote})</span>
              ) : null}
            </>
          ) : (
            'Intelligent local/cloud routing ready. No silent provider switching.'
          )}
        </p>

        <div className="flex shrink-0 items-center gap-2 text-[10px] text-slate-400">
          <button
            type="button"
            onClick={onToggleCloudHistory}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition cursor-pointer ${
              privateConversation
                ? 'border border-emerald-400/30 bg-emerald-500/10 text-emerald-300'
                : allowCloudHistoryUpload
                  ? 'border border-teal-400/30 bg-teal-500/10 text-teal-300 hover:bg-teal-500/20'
                  : 'border border-amber-400/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
            }`}
            title={
              privateConversation
                ? 'Private mode active: prompt history stays local-only.'
                : allowCloudHistoryUpload
                  ? 'Context memory active: sends up to 16 recent conversation turns to Cloud Gemini for conversational continuity. Click to disable.'
                  : 'Stateless mode active: each turn is evaluated in isolation. Tap to enable context memory (remember previous turns).'
            }
          >
            {privateConversation ? (
              <>
                <ShieldCheck className="h-3 w-3" />
                <span>Private · Local only</span>
              </>
            ) : allowCloudHistoryUpload ? (
              <>
                <Sparkles className="h-3 w-3" />
                <span>Continuing chat (last 16 turns)</span>
              </>
            ) : (
              <>
                <ShieldAlert className="h-3 w-3" />
                <span>Stateless · Tap to remember previous turns</span>
              </>
            )}
          </button>
          {!shareMemoryWithAI && (
            <span className="inline-flex items-center gap-1 text-slate-300">
              <ShieldCheck className="h-3 w-3" />
              Memories blocked
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
