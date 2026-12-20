import React, { useEffect, useState } from 'react';
import { Cloud, Cpu, Lock, ShieldAlert, X } from 'lucide-react';
import type { HybridRoutingDecision } from '../modules/ai/router/hybridRouter';

export interface RoutingConsentModalProps {
  decision: HybridRoutingDecision | null;
  hasLocalHistory: boolean;
  onChooseLocal: () => void;
  onApproveCloud: (opts: { includeLocalHistory: boolean; includeMemories: boolean }) => void;
  onCancel: () => void;
}

export const RoutingConsentModal: React.FC<RoutingConsentModalProps> = ({
  decision,
  hasLocalHistory,
  onChooseLocal,
  onApproveCloud,
  onCancel,
}) => {
  const [includeLocalHistory, setIncludeLocalHistory] = useState(false);
  const [includeMemories, setIncludeMemories] = useState(false);

  // Always reset unchecked-by-default whenever a new consent prompt opens.
  useEffect(() => {
    setIncludeLocalHistory(false);
    setIncludeMemories(false);
  }, [decision?.timestamp]);

  if (!decision) return null;

  const isManual = decision.action === 'manual_choice';
  const cloudOption = decision.options.find((o) => o.provider === 'gemini');
  const localOption = decision.options.find((o) => o.provider === 'local-gemma');
  const canUseCloud = Boolean(cloudOption?.available);
  const canUseLocal = Boolean(localOption?.available);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="routing-consent-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-white/15 bg-[#0c1219]/95 p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/10 text-amber-300">
              {decision.privateGuardActive ? (
                <Lock className="h-4 w-4" />
              ) : (
                <ShieldAlert className="h-4 w-4" />
              )}
            </div>
            <div>
              <h2 id="routing-consent-title" className="text-sm font-semibold text-white">
                {isManual ? 'Choose AI Provider' : 'Permission Required for Cloud Gemini'}
              </h2>
              <p className="text-[11px] text-slate-400">
                Mode: {decision.mode} · No silent switching
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
            aria-label="Cancel request"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-2.5 text-xs leading-relaxed text-slate-300">
          <p>{decision.reason}</p>

          {decision.limitationNote && (
            <div className="rounded-lg border border-amber-400/20 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
              <strong className="font-medium">Local Gemma note:</strong> {decision.limitationNote}
            </div>
          )}

          {decision.localUnavailableReason && !canUseLocal && (
            <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] text-slate-400">
              Local Gemma status: {decision.localUnavailableReason}
            </div>
          )}

          {canUseCloud && (
            <div className="rounded-lg border border-cyan-400/20 bg-cyan-500/[0.06] px-3 py-2.5 text-[11px] text-slate-200">
              <p className="mb-2 text-cyan-200">
                If you allow Gemini for this prompt, only this request is sent to the cloud backend.
              </p>

              {hasLocalHistory && decision.stripHistoryForCloud && (
                <label className="mt-1.5 flex cursor-pointer items-start gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={includeLocalHistory}
                    onChange={(e) => setIncludeLocalHistory(e.target.checked)}
                    className="mt-0.5 rounded border-white/25 bg-black/50 accent-cyan-400"
                  />
                  <span>Include recent local conversation history for this turn only</span>
                </label>
              )}

              {decision.stripMemoriesForCloud && (
                <label className="mt-1.5 flex cursor-pointer items-start gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={includeMemories}
                    onChange={(e) => setIncludeMemories(e.target.checked)}
                    className="mt-0.5 rounded border-white/25 bg-black/50 accent-cyan-400"
                  />
                  <span>Allow Memory Vault context for this turn only</span>
                </label>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-white/15 bg-white/[0.04] px-3 py-2 text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            Cancel
          </button>

          <button
            type="button"
            disabled={!canUseLocal}
            onClick={onChooseLocal}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-3 py-2 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Cpu className="h-3.5 w-3.5" />
            Use Local Gemma
          </button>

          <button
            type="button"
            disabled={!canUseCloud}
            onClick={() =>
              onApproveCloud({
                includeLocalHistory,
                includeMemories,
              })
            }
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/20 px-3 py-2 text-xs font-medium text-cyan-100 transition hover:bg-cyan-500/30 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Cloud className="h-3.5 w-3.5" />
            {isManual ? 'Use Cloud Gemini' : 'Allow Gemini (Once)'}
          </button>
        </div>
      </div>
    </div>
  );
};
