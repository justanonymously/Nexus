import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Filter,
  Lock,
  Search,
  Settings2,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  ALL_TIMELINE_CATEGORIES,
  clearTimeline,
  exportTimelineJson,
  getTimelineStats,
  loadTimelineSettings,
  queryTimelineEvents,
  saveTimelineSettings,
  subscribeTimeline,
  type TimelineCategory,
  type TimelineEvent,
  type TimelineSettings,
  type TimelineStatus,
} from '../modules/timeline/timelineStore';
import { getNexus21ModuleRegistry } from '../modules/platform/nexus21Contracts';

const CATEGORY_META: Record<
  TimelineCategory,
  { label: string; icon: React.ComponentType<{ className?: string }>; tone: string }
> = {
  command: { label: 'Command', icon: Terminal, tone: 'text-[#19E6D4] border-[#19E6D4]/30 bg-[#19E6D4]/10' },
  'ai-response': { label: 'AI Response', icon: Sparkles, tone: 'text-sky-300 border-sky-400/30 bg-sky-500/10' },
  agent: { label: 'Agent', icon: Bot, tone: 'text-violet-300 border-violet-400/30 bg-violet-500/10' },
  tool: { label: 'Tool', icon: Wrench, tone: 'text-amber-300 border-amber-400/30 bg-amber-500/10' },
  memory: { label: 'Memory', icon: Brain, tone: 'text-emerald-300 border-emerald-400/30 bg-emerald-500/10' },
  automation: { label: 'Automation', icon: Zap, tone: 'text-[#FF9F1C] border-[#FF9F1C]/35 bg-[#FF9F1C]/10' },
  error: { label: 'Error', icon: AlertTriangle, tone: 'text-rose-300 border-rose-400/35 bg-rose-500/10' },
  device: { label: 'Device', icon: Smartphone, tone: 'text-slate-200 border-white/20 bg-white/5' },
};

const STATUS_BADGE: Record<TimelineStatus, { label: string; className: string; icon: React.ComponentType<{ className?: string }> }> = {
  success: { label: 'Success', className: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300', icon: CheckCircle2 },
  failure: { label: 'Failed', className: 'border-rose-400/35 bg-rose-500/15 text-rose-300', icon: XCircle },
  pending: { label: 'Pending', className: 'border-[#19E6D4]/40 bg-[#19E6D4]/15 text-[#19E6D4]', icon: Clock },
  cancelled: { label: 'Cancelled', className: 'border-amber-400/35 bg-amber-500/15 text-amber-200', icon: AlertTriangle },
};

function formatDuration(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const TimelineView: React.FC = () => {
  const [version, setVersion] = useState(0);
  const [settings, setSettings] = useState<TimelineSettings>(() => loadTimelineSettings());
  const [search, setSearch] = useState('');
  const [selectedCategories, setSelectedCategories] = useState<TimelineCategory[]>([]);
  const [selectedStatuses, setSelectedStatuses] = useState<TimelineStatus[]>([]);
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeTimeline(() => {
      setVersion((v) => v + 1);
      setSettings(loadTimelineSettings());
    });
    return unsub;
  }, []);

  const events = useMemo<TimelineEvent[]>(
    () =>
      queryTimelineEvents({
        search,
        categories: selectedCategories,
        statuses: selectedStatuses,
        sort: sortOrder,
      }),
    [search, selectedCategories, selectedStatuses, sortOrder, version]
  );

  const stats = useMemo(() => getTimelineStats(events), [events]);
  const phase2Modules = useMemo(() => getNexus21ModuleRegistry(), []);

  const toggleCategory = (cat: TimelineCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const toggleStatus = (st: TimelineStatus) => {
    setSelectedStatuses((prev) =>
      prev.includes(st) ? prev.filter((s) => s !== st) : [...prev, st]
    );
  };

  const handleExport = () => {
    const payload = exportTimelineJson({
      search,
      categories: selectedCategories,
      statuses: selectedStatuses,
      sort: sortOrder,
    });
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-timeline-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setExportNotice(`Exported ${events.length} event(s).`);
    setTimeout(() => setExportNotice(null), 2600);
  };

  const handleClear = () => {
    clearTimeline();
    setConfirmClear(false);
    setExpandedId(null);
  };

  const handleSettingChange = (patch: Partial<TimelineSettings>) => {
    const next = saveTimelineSettings(patch);
    setSettings(next);
  };

  const handleCategoryToggle = (cat: TimelineCategory) => {
    const next = saveTimelineSettings({
      categories: {
        ...settings.categories,
        [cat]: !settings.categories[cat],
      },
    });
    setSettings(next);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Summary Header & Actions */}
      <div className="nexus-panel flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[#19E6D4]" />
            <div>
              <h3 className="text-sm font-semibold text-white">Activity &amp; Intelligence Timeline</h3>
              <p className="text-[11px] text-[#8995A3]">
                {settings.enabled
                  ? `Recording live events · ${settings.privacyMode === 'strict' ? 'Strict' : 'Standard'} redaction`
                  : 'Recording paused'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowPrivacy((v) => !v)}
              className={`flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold ${
                showPrivacy
                  ? 'border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4]'
                  : 'border-white/10 bg-white/5 text-slate-200'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              Privacy
            </button>
            <button
              type="button"
              onClick={handleExport}
              className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:border-[#19E6D4]/40"
            >
              <Download className="h-3.5 w-3.5" />
              Export
            </button>
            {confirmClear ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleClear}
                  className="rounded-xl border border-rose-400/50 bg-rose-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-rose-200"
                >
                  Confirm Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-xl border border-white/10 bg-white/5 px-2 py-1.5 text-[11px] text-[#8995A3]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-rose-300 hover:border-rose-400/40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
            )}
          </div>
        </div>

        {exportNotice && (
          <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3 py-1.5 text-[11px] text-emerald-200">
            {exportNotice}
          </div>
        )}

        {/* Real Live Metrics */}
        <div className="grid grid-cols-4 gap-2 text-center">
          <div className="rounded-xl border border-white/10 bg-[#0B0F14]/70 py-2">
            <p className="font-mono text-sm font-bold text-white">{stats.total}</p>
            <p className="text-[10px] text-[#8995A3]">Events</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#0B0F14]/70 py-2">
            <p className="font-mono text-sm font-bold text-emerald-300">{stats.byStatus.success}</p>
            <p className="text-[10px] text-[#8995A3]">Success</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#0B0F14]/70 py-2">
            <p className="font-mono text-sm font-bold text-rose-300">{stats.byStatus.failure}</p>
            <p className="text-[10px] text-[#8995A3]">Failed</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-[#0B0F14]/70 py-2">
            <p className="font-mono text-sm font-bold text-[#19E6D4]">
              {stats.avgDurationMs !== null ? formatDuration(stats.avgDurationMs) : '—'}
            </p>
            <p className="text-[10px] text-[#8995A3]">Avg Time</p>
          </div>
        </div>

        {/* Privacy & Retention Settings Drawer */}
        {showPrivacy && (
          <div className="rounded-2xl border border-[#19E6D4]/25 bg-[#0B0F14]/85 p-3 text-xs">
            <div className="mb-2.5 flex items-center gap-1.5 text-[#19E6D4]">
              <Lock className="h-3.5 w-3.5" />
              <span className="font-semibold">Privacy &amp; Retention Controls</span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-3 py-2">
                <span className="text-slate-200">Enable timeline recording</span>
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  onChange={(e) => handleSettingChange({ enabled: e.target.checked })}
                  className="accent-[#19E6D4]"
                />
              </label>

              <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-3 py-2">
                <span className="text-slate-200">Privacy mode</span>
                <select
                  value={settings.privacyMode}
                  onChange={(e) =>
                    handleSettingChange({
                      privacyMode: e.target.value === 'strict' ? 'strict' : 'standard',
                    })
                  }
                  className="rounded-lg border border-white/15 bg-[#0B0F14] px-2 py-1 text-[11px] text-white"
                >
                  <option value="standard">Standard (redact secrets)</option>
                  <option value="strict">Strict (redact secrets + PII)</option>
                </select>
              </label>

              <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-3 py-2">
                <span className="text-slate-200">Retention window</span>
                <select
                  value={settings.retentionDays}
                  onChange={(e) => handleSettingChange({ retentionDays: Number(e.target.value) })}
                  className="rounded-lg border border-white/15 bg-[#0B0F14] px-2 py-1 text-[11px] text-white"
                >
                  <option value={7}>7 days</option>
                  <option value={14}>14 days</option>
                  <option value={30}>30 days</option>
                  <option value={90}>90 days</option>
                  <option value={0}>Keep until cleared</option>
                </select>
              </label>

              <label className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-3 py-2">
                <span className="text-slate-200">Max stored events</span>
                <select
                  value={settings.maxEntries}
                  onChange={(e) => handleSettingChange({ maxEntries: Number(e.target.value) })}
                  className="rounded-lg border border-white/15 bg-[#0B0F14] px-2 py-1 text-[11px] text-white"
                >
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                  <option value={500}>500</option>
                  <option value={1000}>1000</option>
                  <option value={2000}>2000</option>
                </select>
              </label>
            </div>

            <div className="mt-3">
              <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#8995A3]">
                Recorded Categories
              </p>
              <div className="flex flex-wrap gap-1.5">
                {ALL_TIMELINE_CATEGORIES.map((cat) => {
                  const enabled = settings.categories[cat.id];
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => handleCategoryToggle(cat.id)}
                      className={`rounded-xl border px-2 py-1 text-[10px] font-semibold ${
                        enabled
                          ? 'border-[#19E6D4]/40 bg-[#19E6D4]/15 text-[#19E6D4]'
                          : 'border-white/10 bg-white/5 text-[#8995A3]'
                      }`}
                    >
                      {enabled ? 'ON · ' : 'OFF · '}
                      {cat.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <p className="mt-2 text-[10px] text-[#8995A3]">
              Passwords, API keys, Bearer tokens, PINs, OTPs, and sensitive metadata keys are automatically stripped before local storage.
            </p>
          </div>
        )}
      </div>

      {/* Search & Filters */}
      <div className="nexus-panel flex flex-col gap-2.5 p-3.5">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8995A3]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search commands, tools, errors, sources..."
              className="w-full rounded-xl border border-white/10 bg-[#0B0F14]/80 py-2 pl-9 pr-3 text-xs text-white placeholder:text-[#8995A3]/70 focus:border-[#19E6D4]/50 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setSortOrder((s) => (s === 'newest' ? 'oldest' : 'newest'))}
            className="shrink-0 rounded-xl border border-white/10 bg-white/5 px-2.5 py-2 font-mono text-[10px] text-slate-200"
          >
            {sortOrder === 'newest' ? 'Newest ↓' : 'Oldest ↑'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="flex items-center gap-1 pr-1 text-[10px] text-[#8995A3]">
            <Filter className="h-3 w-3" /> Category:
          </span>
          {ALL_TIMELINE_CATEGORIES.map((cat) => {
            const active = selectedCategories.includes(cat.id);
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => toggleCategory(cat.id)}
                className={`rounded-xl border px-2 py-1 text-[10px] font-semibold ${
                  active
                    ? 'border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4]'
                    : 'border-white/10 bg-white/5 text-[#8995A3] hover:text-white'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="pr-1 text-[10px] text-[#8995A3]">Status:</span>
          {(['success', 'failure', 'pending', 'cancelled'] as TimelineStatus[]).map((st) => {
            const active = selectedStatuses.includes(st);
            return (
              <button
                key={st}
                type="button"
                onClick={() => toggleStatus(st)}
                className={`rounded-xl border px-2 py-1 text-[10px] font-semibold capitalize ${
                  active
                    ? STATUS_BADGE[st].className
                    : 'border-white/10 bg-white/5 text-[#8995A3] hover:text-white'
                }`}
              >
                {st}
              </button>
            );
          })}
          {(selectedCategories.length > 0 || selectedStatuses.length > 0 || search) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setSelectedCategories([]);
                setSelectedStatuses([]);
              }}
              className="ml-auto text-[10px] font-semibold text-[#19E6D4] hover:underline"
            >
              Reset filters
            </button>
          )}
        </div>
      </div>

      {/* Event List */}
      <div className="flex flex-col gap-2">
        {events.length === 0 ? (
          <div className="nexus-panel flex flex-col items-center gap-2 p-6 text-center">
            <Activity className="h-6 w-6 text-[#8995A3]" />
            <p className="text-xs font-semibold text-white">No matching timeline events yet</p>
            <p className="max-w-sm text-[11px] text-[#8995A3]">
              Only real NEXUS commands, AI responses, memory operations, agent runs, automations, tool calls, and device events are recorded here.
            </p>
          </div>
        ) : (
          events.map((ev) => {
            const catMeta = CATEGORY_META[ev.category];
            const CatIcon = catMeta.icon;
            const stMeta = STATUS_BADGE[ev.status];
            const StatusIcon = stMeta.icon;
            const expanded = expandedId === ev.id;
            const duration = formatDuration(ev.durationMs);

            return (
              <div
                key={ev.id}
                className="nexus-panel overflow-hidden transition-colors hover:border-[#19E6D4]/30"
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : ev.id)}
                  className="flex w-full items-start gap-3 p-3.5 text-left"
                >
                  <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${catMeta.tone}`}>
                    <CatIcon className="h-4 w-4" />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-white">{ev.title}</span>
                      <span className={`inline-flex items-center gap-1 rounded-lg border px-1.5 py-0.5 font-mono text-[9px] font-bold ${stMeta.className}`}>
                        <StatusIcon className="h-2.5 w-2.5" />
                        {stMeta.label}
                      </span>
                      {ev.redacted && (
                        <span className="inline-flex items-center gap-0.5 rounded-lg border border-amber-400/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] text-amber-200">
                          <Lock className="h-2.5 w-2.5" /> Redacted
                        </span>
                      )}
                    </div>

                    {ev.summary && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-slate-300">{ev.summary}</p>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-[#8995A3]">
                      <span>{formatTimestamp(ev.timestamp)}</span>
                      <span>·</span>
                      <span>{ev.source}</span>
                      {duration && (
                        <>
                          <span>·</span>
                          <span className="text-[#19E6D4]">{duration}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <span className="mt-1 text-[#8995A3]">
                    {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </span>
                </button>

                {expanded && (
                  <div className="border-t border-white/10 bg-[#0B0F14]/80 p-3.5 text-[11px]">
                    <div className="grid grid-cols-2 gap-2 font-mono text-[10px] text-slate-300 sm:grid-cols-3">
                      <div>
                        <span className="text-[#8995A3]">ID:</span> {ev.id}
                      </div>
                      <div>
                        <span className="text-[#8995A3]">Category:</span> {ev.category}
                      </div>
                      <div>
                        <span className="text-[#8995A3]">Duration:</span> {duration ?? 'n/a'}
                      </div>
                    </div>

                    {ev.errorMessage && (
                      <div className="mt-2 rounded-xl border border-rose-400/35 bg-rose-500/10 p-2 text-rose-200">
                        <span className="font-semibold">Error:</span> {ev.errorMessage}
                      </div>
                    )}

                    {ev.metadata && (
                      <pre className="mt-2 max-h-48 overflow-auto rounded-xl border border-white/10 bg-black/50 p-2.5 font-mono text-[10px] text-[#19E6D4]">
                        {JSON.stringify(ev.metadata, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Phase 2 Prepared Integration Interfaces (read-only architecture status) */}
      <div className="nexus-panel flex flex-col gap-2.5 p-4">
        <div>
          <h4 className="text-xs font-semibold text-white">NEXUS 2.1 Phase 2 — Prepared Interfaces</h4>
          <p className="text-[11px] text-[#8995A3]">
            Clean TypeScript contracts registered in <code className="font-mono text-[#19E6D4]">nexus21Contracts.ts</code> (not yet executing).
          </p>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {phase2Modules.map((mod) => (
            <div key={mod.id} className="rounded-xl border border-white/10 bg-[#0B0F14]/70 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">{mod.name}</span>
                <span
                  className={`rounded-lg border px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                    mod.readiness === 'partial'
                      ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                      : 'border-white/15 bg-white/5 text-[#8995A3]'
                  }`}
                >
                  {mod.readiness}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-[#8995A3]">{mod.description}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
