import React from 'react';
import { ArrowLeft, Check, Cpu, Lock, ShieldCheck } from 'lucide-react';
import type { ModuleId, NavSection } from '../core/types';
import { NEXUS_MODULES } from '../modules/registry';

interface ModuleDetailViewProps {
  selectedModuleId: ModuleId | null;
  onSelectModule: (id: ModuleId) => void;
  onNavigate: (section: NavSection, moduleId?: ModuleId) => void;
}

export const ModuleDetailView: React.FC<ModuleDetailViewProps> = ({
  selectedModuleId,
  onSelectModule,
  onNavigate,
}) => {
  const activeModule =
    NEXUS_MODULES.find((m) => m.id === selectedModuleId) ?? NEXUS_MODULES[0];

  return (
    <section aria-label="Module Architecture" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Module Architecture & Roadmap
          </h2>
          <p className="text-xs text-slate-400">
            Honest stage boundaries between Android PWA capabilities and Native Kotlin SDK modules
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('dashboard')}
          className="flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-sky-400/50 hover:text-sky-200 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Dashboard</span>
        </button>
      </div>

      {/* Module switcher */}
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-800/80 bg-[#060B16]/70 p-1">
        {NEXUS_MODULES.map((mod) => {
          const selected = mod.id === activeModule.id;
          return (
            <button
              key={mod.id}
              type="button"
              onClick={() => onSelectModule(mod.id)}
              className={`min-h-[38px] rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                selected
                  ? 'bg-sky-500/20 text-sky-100 border border-sky-400/40'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              {mod.title}
            </button>
          );
        })}
      </div>

      {/* Selected Module Spec */}
      <div className="nexus-panel rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-800/80 pb-4">
          <div>
            <h3 className="font-display text-xl font-semibold tracking-wide text-slate-100">
              {activeModule.title}
            </h3>
            <p className="mt-1 text-xs text-sky-300">
              {activeModule.stageLabel} ·{' '}
              {activeModule.status === 'active'
                ? 'Active in Current Build'
                : activeModule.status === 'requires-native-android'
                  ? 'Requires Native Kotlin Module for Full Control'
                  : 'Available in Upcoming Build Stage'}
            </p>
          </div>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate-300">
          {activeModule.summary}
        </p>

        <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-800/90 bg-[#060B16]/70 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Check className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span>Supported in Android Chrome / PWA</span>
            </div>
            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-300">
              {activeModule.pwaCapabilities.map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-sky-400" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#060B16]/70 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Cpu className="h-4 w-4 text-amber-300" aria-hidden="true" />
              <span>Requires Native Kotlin / ColorOS Bridge</span>
            </div>
            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-slate-300">
              {activeModule.nativeAndroidRequirements.map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-amber-300" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#060B16]/70 px-4 py-3 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <Lock className="h-4 w-4 text-sky-400 shrink-0" aria-hidden="true" />
            <span>
              Permissions Required:{' '}
              <strong className="font-medium text-slate-100">
                {activeModule.permissionsNeeded.join(', ')}
              </strong>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {activeModule.id === 'app-control' && (
              <button
                type="button"
                onClick={() => onNavigate('phone')}
                className="rounded-lg border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25"
              >
                Open Phone & App Control
              </button>
            )}
            {(activeModule.id === 'vision' ||
              activeModule.id === 'memory' ||
              activeModule.id === 'schedules' ||
              activeModule.id === 'automation') && (
              <button
                type="button"
                onClick={() => onNavigate('modules', activeModule.id)}
                className="rounded-lg border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25"
              >
                Open {activeModule.title} Workspace
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('console')}
              className="flex items-center gap-1.5 font-medium text-sky-300 hover:text-sky-200"
            >
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>Inspect in Console</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
