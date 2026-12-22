import React, { useMemo } from 'react';
import { Box, Check, Cpu, RotateCcw, Sparkles } from 'lucide-react';
import {
  CORE_APPEARANCE_OPTIONS,
  CORE_QUALITY_OPTIONS,
  DEFAULT_CORE_APPEARANCE,
  DEFAULT_CORE_QUALITY,
  normalizeCoreAppearance,
  normalizeCoreQuality,
  type CoreAppearanceId,
  type CoreRenderQuality,
} from './coreAppearanceSettings';
import { isWebGLAvailable } from './CoreRenderer';

interface CoreSelectorProps {
  selected: CoreAppearanceId | string | undefined;
  quality?: CoreRenderQuality | string | undefined;
  reducedMotion?: boolean;
  onSelect: (id: CoreAppearanceId) => void;
  onSelectQuality?: (quality: CoreRenderQuality) => void;
  onRestoreDefault?: () => void;
  compact?: boolean;
}

export const CoreSelector: React.FC<CoreSelectorProps> = ({
  selected,
  quality,
  reducedMotion = false,
  onSelect,
  onSelectQuality,
  onRestoreDefault,
  compact = false,
}) => {
  const activeId = normalizeCoreAppearance(selected);
  const activeQuality = normalizeCoreQuality(quality);
  const webglReady = useMemo(() => isWebGLAvailable(), []);
  const isCustomSelection =
    activeId !== DEFAULT_CORE_APPEARANCE || activeQuality !== DEFAULT_CORE_QUALITY;

  const handleRestore = () => {
    if (onRestoreDefault) {
      onRestoreDefault();
      return;
    }
    onSelect(DEFAULT_CORE_APPEARANCE);
    onSelectQuality?.(DEFAULT_CORE_QUALITY);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">
            AI Core Appearance
          </p>
          {!compact && (
            <p className="mt-0.5 text-[11px] text-slate-400">
              Switch live between the classic particle orb and the optional 3D glass core.
            </p>
          )}
        </div>
        {isCustomSelection && (
          <button
            type="button"
            onClick={handleRestore}
            className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[10px] font-medium text-slate-300 transition-colors hover:border-[#19E6D4]/40 hover:text-[#19E6D4]"
          >
            <RotateCcw className="h-3 w-3" />
            Restore Default
          </button>
        )}
      </div>

      <div
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
        role="radiogroup"
        aria-label="AI Core Appearance"
      >
        {CORE_APPEARANCE_OPTIONS.map((option) => {
          const isSelected = activeId === option.id;
          const is3D = option.id === 'reactive-3d';
          const unavailable = is3D && !webglReady;

          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              onClick={() => onSelect(option.id)}
              className={`group flex flex-col items-start gap-2 rounded-2xl border p-3.5 text-left transition-all ${
                isSelected
                  ? 'border-[#19E6D4]/60 bg-[#19E6D4]/12 shadow-[0_0_24px_rgba(25,230,212,0.12)]'
                  : 'border-white/10 bg-[#0B0F14]/80 hover:border-white/25'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border ${
                      isSelected
                        ? 'border-[#19E6D4]/50 bg-[#19E6D4]/20 text-[#19E6D4]'
                        : 'border-white/10 bg-white/5 text-slate-300'
                    }`}
                  >
                    {is3D ? <Box className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-white">{option.name}</p>
                    <p className="truncate text-[10px] text-[#8995A3]">{option.subtitle}</p>
                  </div>
                </div>
                <span
                  className={`shrink-0 flex h-5 w-5 items-center justify-center rounded-full border ${
                    isSelected
                      ? 'border-[#19E6D4] bg-[#19E6D4] text-[#0B0F14]'
                      : 'border-white/20 bg-transparent text-transparent'
                  }`}
                  aria-hidden="true"
                >
                  <Check className="h-3 w-3 stroke-[3]" />
                </span>
              </div>

              {!compact && (
                <p className="text-[11px] leading-relaxed text-slate-300">
                  {option.description}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[9px] uppercase tracking-wider">
                <span
                  className={`rounded-md border px-1.5 py-0.5 ${
                    isSelected
                      ? 'border-[#19E6D4]/40 bg-[#19E6D4]/15 text-[#BFFAF4]'
                      : 'border-white/10 bg-white/[0.03] text-[#8995A3]'
                  }`}
                >
                  {option.badge}
                </span>
                {unavailable && (
                  <span className="rounded-md border border-amber-400/35 bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                    Fallback Ready
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Adaptive Quality controls (shown only when Reactive 3D Core is active) */}
      {activeId === 'reactive-3d' && onSelectQuality && (
        <div className="rounded-2xl border border-white/[0.08] bg-black/25 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">
              <Cpu className="h-3.5 w-3.5 text-[#19E6D4]" />
              3D Render Quality
            </span>
            <span className="font-mono text-[9px] text-slate-400">
              {reducedMotion
                ? 'Reduced motion active'
                : webglReady
                  ? 'WebGL ready'
                  : 'WebGL unavailable (auto fallback)'}
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {CORE_QUALITY_OPTIONS.map((q) => {
              const active = activeQuality === q.id;
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => onSelectQuality(q.id)}
                  title={q.description}
                  className={`rounded-xl border py-1.5 text-[10px] font-semibold transition-colors ${
                    active
                      ? 'border-[#19E6D4]/55 bg-[#19E6D4]/15 text-[#19E6D4]'
                      : 'border-white/10 bg-white/[0.03] text-[#8995A3] hover:text-white'
                  }`}
                >
                  {q.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
