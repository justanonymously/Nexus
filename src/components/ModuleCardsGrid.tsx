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
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="font-display text-base font-semibold tracking-wide text-slate-100">
          Assistant Modules
        </h2>
        <span className="text-xs text-slate-400">
          Select a module to inspect Stage status & requirements
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {NEXUS_MODULES.map((mod) => {
          const Icon = MODULE_ICONS[mod.id];
          return (
            <button
              key={mod.id}
              type="button"
              onClick={() => onSelectModule(mod.id)}
              className="nexus-panel-interactive group flex min-h-[116px] flex-col justify-between rounded-2xl p-4 text-left focus-visible:outline-2 focus-visible:outline-sky-400"
            >
              <div className="flex w-full items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 border border-sky-400/25 text-sky-300">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <h3 className="font-display text-sm font-semibold tracking-wider text-slate-100">
                    {mod.title}
                  </h3>
                </div>
                <ChevronRight
                  className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:text-sky-300"
                  aria-hidden="true"
                />
              </div>

              <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-slate-400">
                {mod.summary}
              </p>

              <div className="mt-3 flex items-center gap-2 text-[11px] text-slate-400">
                <span className="text-sky-300/90 font-medium">
                  Stage {mod.stage}
                </span>
                <span aria-hidden="true">·</span>
                <span>{statusLabel(mod)}</span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
