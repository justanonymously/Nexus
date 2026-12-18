import React from 'react';
import {
  BrainCircuit,
  CalendarClock,
  ChevronRight,
  Eye,
  MessageSquare,
  Smartphone,
  Workflow,
} from 'lucide-react';
import type { ModuleId, NexusModuleDescriptor } from '../core/types';
import { NEXUS_MODULES } from '../modules/registry';

interface ModuleCardsGridProps {
  onSelectModule: (id: ModuleId) => void;
}

const MODULE_ICONS: Record<ModuleId, React.ComponentType<{ className?: string }>> = {
  'ai-chat': MessageSquare,
  'app-control': Smartphone,
  vision: Eye,
  memory: BrainCircuit,
  automation: Workflow,
  schedules: CalendarClock,
};

function statusLabel(mod: NexusModuleDescriptor): string {
  if (mod.status === 'active') {
    return 'Active';
  }
  if (mod.status === 'requires-native-android') {
    return 'Requires Native Android';
  }
  return 'In Development';
}

export const ModuleCardsGrid: React.FC<ModuleCardsGridProps> = ({
  onSelectModule,
}) => {
  return (
    <section aria-label="NEXUS Modules">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-base font-semibold tracking-tight text-slate-50">
          Assistant Modules
        </h2>
        <span className="text-xs text-slate-400">
          Select a module to inspect status & controls
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
        {NEXUS_MODULES.map((mod) => {
          const Icon = MODULE_ICONS[mod.id];
          return (
            <button
              key={mod.id}
              type="button"
              onClick={() => onSelectModule(mod.id)}
              className="nexus-panel-interactive group flex min-h-[118px] flex-col justify-between rounded-2xl p-4.5 text-left focus-visible:outline-2 focus-visible:outline-teal-400"
            >
              <div className="flex w-full items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-teal-300 transition-colors group-hover:border-teal-300/45 group-hover:bg-teal-400/15 group-hover:text-teal-200">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <h3 className="font-display text-sm font-semibold text-slate-50">
                    {mod.title}
                  </h3>
                </div>
                <ChevronRight
                  className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:text-amber-300"
                  aria-hidden="true"
                />
              </div>

              <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-slate-300/85">
                {mod.summary}
              </p>

              <div className="mt-3 flex items-center gap-2 font-mono-tabular text-[11px] text-slate-400">
                <span className="text-amber-300 font-medium">
                  Stage {mod.stage}
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-teal-200/90">{statusLabel(mod)}</span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
