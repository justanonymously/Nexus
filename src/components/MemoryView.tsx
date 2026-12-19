import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BrainCircuit,
  CheckCircle2,
  Download,
  GitBranch,
  Loader2,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  GeminiModelId,
  MemoryCategory,
  MemoryEntry,
  MemoryExpirationPolicy,
  MemoryFactStatus,
  MemoryLayer,
  NexusProfile,
} from '../core/types';
import { evolveNexusProfile } from '../modules/ai/nexusAdvancedService';
import {
  ALL_EXPIRATION_POLICIES,
  ALL_FACT_STATUSES,
  ALL_MEMORY_CATEGORIES,
  ALL_MEMORY_LAYERS,
  buildKnowledgeGraphFromMemories,
  buildMemoryContextForAI,
  consolidateMemories,
  DEFAULT_MEMORY_STORAGE_LIMITS,
  detectMemoryConflicts,
  exportMemoryVaultJson,
  getMemoryEngineStats,
  loadKnowledgeGraphSnapshot,
  loadMemoryBackups,
  parseImportedMemories,
  resolveMemoryConflict,
  restoreMemoryBackup,
  runMemoryMaintenance,
  saveMemoryBackup,
  validateMemoryVault,
  type ConflictResolutionAction,
  type MemoryIntegrityReport,
} from '../modules/memory/memoryService';
import type { KnowledgeNodeType } from '../modules/platform/nexus21Contracts';

interface MemoryViewProps {
  memories: MemoryEntry[];
  storageBackend: 'IndexedDB' | 'localStorage';
  shareMemoryWithAI: boolean;
  nexusProfile: NexusProfile;
  selectedModel: GeminiModelId;
  recentHistoryText: string[];
  onToggleShareMemory: (enabled: boolean) => void;
  onUpdateNexusProfile: (profile: NexusProfile) => void;
  onAddMemory: (
    title: string,
    content: string,
    category: MemoryCategory,
    pinned: boolean,
    extras?: Partial<
      Pick<MemoryEntry, 'importance' | 'confidence' | 'factStatus' | 'expirationPolicy' | 'memoryLayer' | 'projectId'>
    >
  ) => void;
  onUpdateMemory: (entry: MemoryEntry) => void;
  onDeleteMemory: (id: string) => void;
  onImportMemories: (entries: MemoryEntry[]) => void;
  onClearMemories: () => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

type VaultTab = 'browser' | 'conflicts' | 'graph' | 'stats';

const FACT_STATUS_STYLE: Record<MemoryFactStatus, string> = {
  'confirmed-fact': 'text-emerald-300',
  'user-stated': 'text-sky-300',
  assumption: 'text-amber-300',
  temporary: 'text-slate-400',
  'ai-conclusion': 'text-purple-300',
};

const NODE_TYPES: ('all' | KnowledgeNodeType)[] = [
  'all',
  'person',
  'project',
  'concept',
  'goal',
  'preference',
  'fact',
  'event',
  'app',
  'device',
];

export const MemoryView: React.FC<MemoryViewProps> = ({
  memories,
  storageBackend,
  shareMemoryWithAI,
  nexusProfile,
  selectedModel,
  recentHistoryText,
  onToggleShareMemory,
  onUpdateNexusProfile,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onImportMemories,
  onClearMemories,
  onLogEvent,
}) => {
  const [activeTab, setActiveTab] = useState<VaultTab>('browser');
  const [search, setSearch] = useState('');
  const [layerFilter, setLayerFilter] = useState<'all' | MemoryLayer>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | MemoryCategory>('all');
  const [graphTypeFilter, setGraphTypeFilter] = useState<'all' | KnowledgeNodeType>('all');
  const [graphRefreshTick, setGraphRefreshTick] = useState(0);
  const [backupRefreshTick, setBackupRefreshTick] = useState(0);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('note');
  const [pinned, setPinned] = useState(false);
  const [importance, setImportance] = useState(6);
  const [confidence, setConfidence] = useState(0.9);
  const [factStatus, setFactStatus] = useState<MemoryFactStatus>('user-stated');
  const [expirationPolicy, setExpirationPolicy] = useState<MemoryExpirationPolicy>('never');
  const [projectId, setProjectId] = useState('');

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [integrityReport, setIntegrityReport] = useState<MemoryIntegrityReport | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [isEvolving, setIsEvolving] = useState(false);
  const [showEvolutionPanel, setShowEvolutionPanel] = useState(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const stats = useMemo(() => getMemoryEngineStats(memories), [memories]);
  const conflicts = useMemo(() => detectMemoryConflicts(memories), [memories]);
  const graphSnapshot = useMemo(() => {
    void graphRefreshTick;
    void memories.length;
    return loadKnowledgeGraphSnapshot();
  }, [graphRefreshTick, memories.length]);
  const backups = useMemo(() => {
    void backupRefreshTick;
    return loadMemoryBackups();
  }, [backupRefreshTick]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return memories.filter((item) => {
      if (layerFilter !== 'all' && (item.memoryLayer ?? 'long-term') !== layerFilter) return false;
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q) ||
        (item.projectId ?? '').toLowerCase().includes(q) ||
        (item.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
        (item.source ?? '').toLowerCase().includes(q)
      );
    });
  }, [memories, search, layerFilter, categoryFilter]);

  const filteredGraphNodes = useMemo(() => {
    return graphSnapshot.nodes
      .filter((n) => (graphTypeFilter === 'all' ? true : n.type === graphTypeFilter))
      .slice(0, 60);
  }, [graphSnapshot.nodes, graphTypeFilter]);

  const nodeLabelMap = useMemo(
    () => new Map(graphSnapshot.nodes.map((n) => [n.id, n.label])),
    [graphSnapshot.nodes]
  );

  const handleSelfEvolve = async () => {
    if (isEvolving) return;
    setIsEvolving(true);
    setStatusMessage(null);
    try {
      const memList = buildMemoryContextForAI(memories);
      const evolved = await evolveNexusProfile({
        currentProfile: nexusProfile,
        memories: memList,
        recentHistory: recentHistoryText,
        model: selectedModel,
      });
      onUpdateNexusProfile({
        ...nexusProfile,
        operatorProfile: evolved.operatorProfile,
        agentProtocols: evolved.agentProtocols,
        lastEvolvedAt: new Date().toISOString(),
      });
      setStatusMessage(`NEXUS Self-Evolution updated: ${evolved.summary}`);
      onLogEvent('info', 'SelfEvolution', evolved.summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Self-evolution failed.';
      setStatusMessage(msg);
      onLogEvent('error', 'SelfEvolution', msg);
    } finally {
      setIsEvolving(false);
    }
  };

  const resetForm = () => {
    setTitle('');
    setContent('');
    setCategory('note');
    setPinned(false);
    setImportance(6);
    setConfidence(0.9);
    setFactStatus('user-stated');
    setExpirationPolicy('never');
    setProjectId('');
    setEditingId(null);
    setShowForm(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;

    if (editingId) {
      const existing = memories.find((m) => m.id === editingId);
      if (existing) {
        onUpdateMemory({
          ...existing,
          title: title.trim() || 'Untitled Note',
          content: content.trim(),
          category,
          pinned,
          importance,
          confidence,
          factStatus,
          expirationPolicy,
          projectId: projectId.trim() || undefined,
          lastVerifiedAt: new Date().toISOString(),
          version: (existing.version ?? 1) + 1,
          updatedAt: new Date().toISOString(),
        });
        setStatusMessage('Updated memory entry on device.');
      }
    } else {
      onAddMemory(title.trim() || 'Personal Note', content.trim(), category, pinned, {
        importance,
        confidence,
        factStatus,
        expirationPolicy,
        projectId: projectId.trim() || undefined,
      });
      setStatusMessage('Processed & saved memory entry locally.');
    }
    resetForm();
  };

  const handleStartEdit = (entry: MemoryEntry) => {
    setEditingId(entry.id);
    setTitle(entry.title);
    setContent(entry.content);
    setCategory(entry.category);
    setPinned(entry.pinned);
    setImportance(entry.importance ?? 6);
    setConfidence(entry.confidence ?? 0.9);
    setFactStatus(entry.factStatus ?? 'user-stated');
    setExpirationPolicy(entry.expirationPolicy ?? 'never');
    setProjectId(entry.projectId ?? '');
    setActiveTab('browser');
    setShowForm(true);
  };

  const handleExport = () => {
    const json = exportMemoryVaultJson(memories);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-memory-vault-v2-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onLogEvent('info', 'Memory', `Exported ${memories.length} memory entries (v2 envelope + graph) to JSON.`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      saveMemoryBackup(memories, 'Pre-import backup');
      setBackupRefreshTick((t) => t + 1);
      const raw = await file.text();
      const imported = parseImportedMemories(raw);
      onImportMemories(imported);
      setStatusMessage(`Migrated & imported ${imported.length} memory records (v2 schema).`);
      onLogEvent('info', 'Memory', `Imported ${imported.length} records from JSON.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import backup JSON.';
      setStatusMessage(msg);
      onLogEvent('error', 'Memory', msg);
    }
  };

  const handleResolveConflict = (entryAId: string, entryBId: string, action: ConflictResolutionAction) => {
    saveMemoryBackup(memories, 'Pre-conflict resolution backup');
    const updated = resolveMemoryConflict(memories, entryAId, entryBId, action);
    onImportMemories(updated);
    setBackupRefreshTick((t) => t + 1);
    setGraphRefreshTick((t) => t + 1);
    setStatusMessage(`Resolved conflict with action: ${action}.`);
  };

  return (
    <section aria-label="Local Memory Vault" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Memory Intelligence Vault
          </h2>
          <p className="text-xs text-slate-400">
            Phase 4.5 · Schema v2 · {storageBackend} · {memories.length} records · {graphSnapshot.nodes.length} graph nodes
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importInputRef}
            type="file"
            accept="application/json"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-sky-400/50"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Import</span>
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={memories.length === 0}
            className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-sky-400/50 disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export v2</span>
          </button>
          <button
            type="button"
            onClick={() => {
              saveMemoryBackup(memories, 'Pre-consolidation backup');
              const { entries: cleaned, removedCount, preservedConflicts } = consolidateMemories(memories);
              onImportMemories(cleaned);
              setBackupRefreshTick((t) => t + 1);
              setGraphRefreshTick((t) => t + 1);
              setStatusMessage(
                `Backup saved. Merged ${removedCount} duplicate(s), preserved ${preservedConflicts} contradiction(s).`
              );
              onLogEvent('info', 'Memory', `Consolidated ${removedCount} duplicate(s), kept ${preservedConflicts} conflict(s).`);
            }}
            disabled={memories.length === 0}
            className="flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-emerald-400/50 disabled:opacity-45"
          >
            <Shield className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Consolidate</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (showForm) resetForm();
              else {
                setActiveTab('browser');
                setShowForm(true);
              }
            }}
            className="flex min-h-[38px] items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{showForm ? 'Close' : 'Add Memory'}</span>
          </button>
        </div>
      </div>

      {/* Explicit AI Context Consent Bar */}
      <div className="nexus-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
        <div className="flex items-start gap-2.5">
          <Shield className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" aria-hidden="true" />
          <div className="text-xs">
            <p className="font-medium text-slate-100">
              Query-Aware AI Memory Retrieval:{' '}
              <span className={shareMemoryWithAI ? 'text-sky-300' : 'text-slate-400'}>
                {shareMemoryWithAI ? 'Enabled (informational only — never authorizes tools)' : 'Disabled (100% private on-device)'}
              </span>
            </p>
            <p className="mt-0.5 text-slate-400">
              Secrets are automatically redacted/blocked before persistence and kept separate from routing telemetry.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onToggleShareMemory(!shareMemoryWithAI)}
          className={`min-h-[38px] rounded-xl border px-3.5 text-xs font-medium transition-colors ${
            shareMemoryWithAI
              ? 'border-sky-400/50 bg-sky-500/20 text-sky-100'
              : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-400/40'
          }`}
        >
          {shareMemoryWithAI ? 'Disable AI Sharing' : 'Allow in AI Prompts'}
        </button>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-white/[0.08] bg-black/25 p-1">
        {(
          [
            { id: 'browser', label: `Browser (${memories.length})`, icon: BrainCircuit },
            { id: 'conflicts', label: `Conflicts (${conflicts.length})`, icon: AlertTriangle },
            { id: 'graph', label: `Knowledge Graph (${graphSnapshot.nodes.length})`, icon: GitBranch },
            { id: 'stats', label: 'Stats & Backup', icon: Archive },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                active
                  ? 'border border-sky-400/40 bg-sky-500/20 text-sky-100'
                  : 'border border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {statusMessage && (
        <div className="flex items-center justify-between rounded-xl border border-sky-400/35 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-100">
          <span>{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-sky-200 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* TAB 1: BROWSER */}
      {activeTab === 'browser' && (
        <div className="space-y-4">
          {showForm && (
            <form onSubmit={handleSubmit} className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
              <p className="font-display text-sm font-semibold text-slate-100">
                {editingId ? 'Edit Memory Entry' : 'New Local Memory'}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <input
                  type="text"
                  placeholder="Title (e.g. Project architecture or preference)"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="h-10 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none sm:col-span-2"
                />
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                  aria-label="Memory category"
                  className="h-10 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
                >
                  {ALL_MEMORY_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                rows={3}
                required
                placeholder="Write what you want NEXUS to remember locally on this device..."
                value={content}
                onChange={(e) => setContent(e.target.value)}
                className="w-full rounded-xl border border-white/12 bg-[#141A22] p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
              />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="text-[11px] text-slate-400 space-y-1">
                  <span>Fact Status</span>
                  <select
                    value={factStatus}
                    onChange={(e) => setFactStatus(e.target.value as MemoryFactStatus)}
                    className="h-9 w-full rounded-lg border border-white/12 bg-[#141A22] px-2 text-xs text-slate-100"
                  >
                    {ALL_FACT_STATUSES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] text-slate-400 space-y-1">
                  <span>Expiration</span>
                  <select
                    value={expirationPolicy}
                    onChange={(e) => setExpirationPolicy(e.target.value as MemoryExpirationPolicy)}
                    className="h-9 w-full rounded-lg border border-white/12 bg-[#141A22] px-2 text-xs text-slate-100"
                  >
                    {ALL_EXPIRATION_POLICIES.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] text-slate-400 space-y-1">
                  <span>Importance ({importance}/10)</span>
                  <input
                    type="range"
                    min={1}
                    max={10}
                    value={importance}
                    onChange={(e) => setImportance(Number(e.target.value))}
                    className="w-full accent-teal-400"
                  />
                </label>
                <label className="text-[11px] text-slate-400 space-y-1">
                  <span>Confidence ({Math.round(confidence * 100)}%)</span>
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.05}
                    value={confidence}
                    onChange={(e) => setConfidence(Number(e.target.value))}
                    className="w-full accent-sky-400"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pinned}
                      onChange={(e) => setPinned(e.target.checked)}
                      className="h-4 w-4 accent-teal-400"
                    />
                    <span>Pin to top</span>
                  </label>
                  <input
                    type="text"
                    placeholder="Project tag (optional)"
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="h-9 rounded-lg border border-white/12 bg-[#141A22] px-2.5 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={resetForm}
                    className="min-h-[38px] rounded-xl border border-slate-700 px-4 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="min-h-[38px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    {editingId ? 'Update Memory' : 'Save Locally'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* NEXUS Self-Evolution Engine */}
          <div className="nexus-panel rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-100">
                  NEXUS Evolving Identity &amp; Protocols
                </h3>
                <p className="text-xs text-slate-400">
                  Distills your preferences, habits, and response rules into NEXUS&apos;s permanent system prompt.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowEvolutionPanel((prev) => !prev)}
                  className="min-h-[36px] rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-sky-400/40"
                >
                  {showEvolutionPanel ? 'Hide Profile' : 'Edit Profile'}
                </button>
                <button
                  type="button"
                  disabled={isEvolving}
                  onClick={() => void handleSelfEvolve()}
                  className="flex min-h-[36px] items-center gap-1.5 rounded-xl bg-sky-500 px-3 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                >
                  {isEvolving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{isEvolving ? 'Evolving...' : 'Self-Evolve'}</span>
                </button>
              </div>
            </div>
            {showEvolutionPanel && (
              <div className="space-y-3 pt-1">
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">NEXUS Core Identity</label>
                  <textarea
                    rows={2}
                    value={nexusProfile.coreIdentity}
                    onChange={(e) => onUpdateNexusProfile({ ...nexusProfile, coreIdentity: e.target.value })}
                    className="w-full rounded-xl border border-white/12 bg-[#141A22] p-2.5 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Operator Profile</label>
                  <textarea
                    rows={2}
                    value={nexusProfile.operatorProfile}
                    onChange={(e) => onUpdateNexusProfile({ ...nexusProfile, operatorProfile: e.target.value })}
                    className="w-full rounded-xl border border-white/12 bg-[#141A22] p-2.5 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Agent Protocols</label>
                  <textarea
                    rows={3}
                    value={nexusProfile.agentProtocols}
                    onChange={(e) => onUpdateNexusProfile({ ...nexusProfile, agentProtocols: e.target.value })}
                    className="w-full rounded-xl border border-white/12 bg-[#141A22] p-2.5 text-xs text-slate-100"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Search & Filters */}
          <div className="nexus-panel rounded-2xl p-4 space-y-3">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
              <div className="relative sm:col-span-2">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search content, projects, tags, sources..."
                  className="h-10 w-full rounded-xl border border-white/12 bg-black/25 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
                />
              </div>
              <select
                value={layerFilter}
                onChange={(e) => setLayerFilter(e.target.value as 'all' | MemoryLayer)}
                aria-label="Filter by memory layer"
                className="h-10 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100"
              >
                <option value="all">All Layers</option>
                {ALL_MEMORY_LAYERS.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as 'all' | MemoryCategory)}
                aria-label="Filter by category"
                className="h-10 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100"
              >
                <option value="all">All Categories</option>
                {ALL_MEMORY_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            {filtered.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400 space-y-1">
                <BrainCircuit className="h-7 w-7 mx-auto text-slate-500" aria-hidden="true" />
                <p className="text-slate-300 font-medium">
                  {memories.length === 0 ? 'Your Memory Vault is empty' : 'No matching memories found'}
                </p>
                <p>Add a memory, save a Vision analysis, or say &quot;remember that...&quot; in chat.</p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {filtered.map((entry) => {
                  const status = entry.factStatus ?? 'user-stated';
                  return (
                    <div
                      key={entry.id}
                      className={`rounded-xl border p-3.5 space-y-1.5 ${
                        entry.conflictsWithIds && entry.conflictsWithIds.length > 0
                          ? 'border-amber-400/40 bg-amber-500/5'
                          : 'border-white/[0.08] bg-black/25'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <h3 className="font-display text-sm font-semibold text-slate-100 truncate">
                              {entry.title}
                            </h3>
                            <span className="text-[11px] capitalize text-sky-300">
                              {entry.memoryLayer ?? 'long-term'} / {entry.category}
                            </span>
                            {entry.pinned && <span className="text-[11px] text-amber-300">Pinned</span>}
                            {entry.supersededById && <span className="text-[11px] text-slate-400">Superseded</span>}
                            {entry.outdated && !entry.supersededById && (
                              <span className="text-[11px] text-amber-300">Outdated</span>
                            )}
                            {entry.conflictsWithIds && entry.conflictsWithIds.length > 0 && (
                              <span className="text-[11px] text-rose-300">Conflict</span>
                            )}
                          </div>
                          <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
                            {entry.content}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                            <span className={FACT_STATUS_STYLE[status]}>{status}</span>
                            <span>Imp: {entry.importance ?? 5}/10</span>
                            <span>Conf: {Math.round((entry.confidence ?? 0.85) * 100)}%</span>
                            <span>Src: {entry.source ?? 'user'}</span>
                            {entry.projectId && <span>Proj: {entry.projectId}</span>}
                            {entry.redacted && <span className="text-amber-300">Redacted</span>}
                            <span>v{entry.version ?? 1}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateMemory({
                                ...entry,
                                pinned: !entry.pinned,
                                updatedAt: new Date().toISOString(),
                              })
                            }
                            aria-label={entry.pinned ? 'Unpin memory' : 'Pin memory'}
                            className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                              entry.pinned ? 'text-amber-300 hover:bg-amber-500/15' : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            <Pin className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEdit(entry)}
                            aria-label="Edit memory"
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-sky-300"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteMemory(entry.id)}
                            aria-label="Delete memory"
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {memories.length > 0 && (
              <div className="flex justify-end pt-2 border-t border-white/[0.08]">
                {confirmClear ? (
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-red-200">Delete all local memories?</span>
                    <button
                      type="button"
                      onClick={() => {
                        saveMemoryBackup(memories, 'Pre-clear backup');
                        onClearMemories();
                        setBackupRefreshTick((t) => t + 1);
                        setConfirmClear(false);
                      }}
                      className="rounded-lg bg-red-500 px-3 py-1.5 font-medium text-white"
                    >
                      Confirm Delete All
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="text-xs text-slate-400 hover:text-red-300"
                  >
                    Clear All Local Memories
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: CONFLICTS & DUPLICATES */}
      {activeTab === 'conflicts' && (
        <div className="nexus-panel rounded-2xl p-4 space-y-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Contradiction &amp; Duplicate Review
            </h3>
            <p className="text-xs text-slate-400">
              Conflicting statements are never silently overwritten. Choose which entry stays authoritative or keep both.
            </p>
          </div>
          {conflicts.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400 space-y-1">
              <CheckCircle2 className="h-6 w-6 mx-auto text-emerald-400" aria-hidden="true" />
              <p className="text-slate-200 font-medium">No conflicts or duplicates detected</p>
            </div>
          ) : (
            <div className="space-y-3">
              {conflicts.map((c) => (
                <div
                  key={`${c.entryA.id}-${c.entryB.id}`}
                  className="rounded-xl border border-white/10 bg-black/25 p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className={c.type === 'contradiction' ? 'font-semibold text-amber-300' : 'font-semibold text-sky-300'}>
                      {c.type === 'contradiction' ? 'Contradiction' : 'Possible Duplicate'} ({Math.round(c.score * 100)}% overlap)
                    </span>
                    <span className="text-slate-400">{c.reason}</span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                    <div className="rounded-lg border border-white/[0.08] p-2.5">
                      <p className="font-medium text-slate-100">A: {c.entryA.title}</p>
                      <p className="mt-1 text-slate-300">{c.entryA.content}</p>
                    </div>
                    <div className="rounded-lg border border-white/[0.08] p-2.5">
                      <p className="font-medium text-slate-100">B: {c.entryB.title}</p>
                      <p className="mt-1 text-slate-300">{c.entryB.content}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleResolveConflict(c.entryA.id, c.entryB.id, 'keep-both')}
                      className="rounded-lg border border-white/12 px-2.5 py-1.5 text-[11px] text-slate-200 hover:border-sky-400/50"
                    >
                      Keep Both
                    </button>
                    <button
                      type="button"
                      onClick={() => handleResolveConflict(c.entryA.id, c.entryB.id, 'keep-a-supersede-b')}
                      className="rounded-lg border border-emerald-400/40 px-2.5 py-1.5 text-[11px] text-emerald-200 hover:bg-emerald-500/15"
                    >
                      Keep A (Supersede B)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleResolveConflict(c.entryA.id, c.entryB.id, 'keep-b-supersede-a')}
                      className="rounded-lg border border-emerald-400/40 px-2.5 py-1.5 text-[11px] text-emerald-200 hover:bg-emerald-500/15"
                    >
                      Keep B (Supersede A)
                    </button>
                    {c.type === 'duplicate' && (
                      <button
                        type="button"
                        onClick={() => handleResolveConflict(c.entryA.id, c.entryB.id, 'merge-duplicate')}
                        className="rounded-lg border border-sky-400/40 px-2.5 py-1.5 text-[11px] text-sky-200 hover:bg-sky-500/15"
                      >
                        Merge Duplicate
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: KNOWLEDGE GRAPH */}
      {activeTab === 'graph' && (
        <div className="nexus-panel rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-100">
                Local Knowledge Graph
              </h3>
              <p className="text-xs text-slate-400">
                {graphSnapshot.nodes.length} nodes · {graphSnapshot.edges.length} relationships · Updated{' '}
                {new Date(graphSnapshot.updatedAt).toLocaleTimeString()}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={graphTypeFilter}
                onChange={(e) => setGraphTypeFilter(e.target.value as 'all' | KnowledgeNodeType)}
                aria-label="Filter graph nodes"
                className="h-9 rounded-lg border border-white/12 bg-[#141A22] px-2.5 text-xs text-slate-100"
              >
                {NODE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t === 'all' ? 'All Types' : t}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  buildKnowledgeGraphFromMemories(memories);
                  setGraphRefreshTick((t) => t + 1);
                  setStatusMessage('Rebuilt local Knowledge Graph from Memory Vault.');
                }}
                className="flex h-9 items-center gap-1.5 rounded-lg border border-white/12 px-3 text-xs text-slate-200 hover:border-sky-400/50"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Rebuild</span>
              </button>
            </div>
          </div>

          {filteredGraphNodes.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">
              No graph entities yet. Add memories to build local relationships.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {filteredGraphNodes.map((node) => {
                const relatedEdges = graphSnapshot.edges
                  .filter((e) => e.fromNodeId === node.id || e.toNodeId === node.id)
                  .slice(0, 4);
                return (
                  <div key={node.id} className="rounded-xl border border-white/[0.08] bg-black/25 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-100 truncate">{node.label}</p>
                      <span className="text-[11px] capitalize text-sky-300">{node.type}</span>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      {node.sourceMemoryIds.length} linked memory(s) · Conf {Math.round(node.confidence * 100)}%
                    </p>
                    {relatedEdges.length > 0 && (
                      <div className="space-y-0.5 text-[11px] text-slate-300">
                        {relatedEdges.map((edge) => {
                          const targetId = edge.fromNodeId === node.id ? edge.toNodeId : edge.fromNodeId;
                          const targetLabel = nodeLabelMap.get(targetId) ?? targetId;
                          return (
                            <p
                              key={edge.id}
                              className={edge.relation === 'contradicts' ? 'text-amber-300' : 'text-slate-400'}
                            >
                              {edge.relation} → {targetLabel}
                            </p>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: STATS & BACKUP */}
      {activeTab === 'stats' && (
        <div className="space-y-4">
          <div className="nexus-panel rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-100">
                Vault Statistics &amp; Storage Governance
              </h3>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const report = validateMemoryVault(memories, DEFAULT_MEMORY_STORAGE_LIMITS);
                    setIntegrityReport(report);
                    setStatusMessage(
                      report.valid
                        ? `Integrity check passed (${report.checksum}).`
                        : `Integrity issues found: ${report.issues.join(' ')}`
                    );
                  }}
                  className="rounded-lg border border-white/12 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-400/50"
                >
                  Verify Integrity
                </button>
                <button
                  type="button"
                  onClick={() => {
                    saveMemoryBackup(memories, 'Pre-maintenance cleanup');
                    const result = runMemoryMaintenance(memories);
                    onImportMemories(result.entries);
                    setIntegrityReport(result.integrity);
                    setBackupRefreshTick((t) => t + 1);
                    setStatusMessage(
                      `Cleanup complete: removed ${result.removedExpired} expired, ${result.removedOverflow} overflow, cleaned ${result.cleanedRefs} stale ref(s).`
                    );
                  }}
                  className="rounded-lg border border-white/12 px-3 py-1.5 text-xs text-slate-200 hover:border-emerald-400/50"
                >
                  Cleanup &amp; Prune
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
              <div className="rounded-xl border border-white/[0.08] bg-black/25 p-3">
                <p className="text-slate-400">Records</p>
                <p className="mt-1 text-base font-semibold text-slate-100">
                  {stats.total} / {stats.maxEntries}
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.08] bg-black/25 p-3">
                <p className="text-slate-400">Storage Used</p>
                <p className="mt-1 text-base font-semibold text-slate-100">
                  {(stats.estimatedBytes / 1024).toFixed(1)} KB
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.08] bg-black/25 p-3">
                <p className="text-slate-400">Avg Importance / Conf</p>
                <p className="mt-1 text-base font-semibold text-slate-100">
                  {stats.avgImportance} · {Math.round(stats.avgConfidence * 100)}%
                </p>
              </div>
              <div className="rounded-xl border border-white/[0.08] bg-black/25 p-3">
                <p className="text-slate-400">Conflicts / Outdated</p>
                <p className="mt-1 text-base font-semibold text-slate-100">
                  {stats.conflicts} / {stats.outdated}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
              <div className="rounded-xl border border-white/[0.08] bg-black/25 p-3 space-y-1">
                <p className="font-medium text-slate-200">By Memory Layer</p>
                {ALL_MEMORY_LAYERS.map((l) => (
                  <div key={l.id} className="flex justify-between text-slate-400">
                    <span>{l.label}</span>
                    <span className="text-slate-200">{stats.byLayer[l.id] ?? 0}</span>
                  </div>
                ))}
              </div>
              <div className="rounded-xl border border-white/[0.08] bg-black/25 p-3 space-y-1">
                <p className="font-medium text-slate-200">By Fact Status</p>
                {ALL_FACT_STATUSES.map((s) => (
                  <div key={s.id} className="flex justify-between text-slate-400">
                    <span>{s.label}</span>
                    <span className="text-slate-200">{stats.byFactStatus[s.id] ?? 0}</span>
                  </div>
                ))}
                <div className="pt-2 border-t border-white/[0.06] flex justify-between text-slate-400">
                  <span>Redacted (Privacy)</span>
                  <span className="text-amber-300">{stats.redacted}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Pinned / Superseded</span>
                  <span className="text-slate-200">
                    {stats.pinned} / {stats.superseded}
                  </span>
                </div>
              </div>
            </div>

            {integrityReport && (
              <div className="rounded-xl border border-white/10 bg-black/25 p-3 text-xs space-y-1">
                <p className={integrityReport.valid ? 'font-semibold text-emerald-300' : 'font-semibold text-amber-300'}>
                  Integrity: {integrityReport.valid ? 'VALID' : 'ISSUES DETECTED'} · Checksum {integrityReport.checksum}
                </p>
                {integrityReport.issues.length > 0 && (
                  <p className="text-slate-300">{integrityReport.issues.join(' · ')}</p>
                )}
              </div>
            )}
          </div>

          {/* Backups & Restore */}
          <div className="nexus-panel rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-100">
                Local Backup Snapshots ({backups.length})
              </h3>
              <button
                type="button"
                disabled={memories.length === 0}
                onClick={() => {
                  saveMemoryBackup(memories, 'Manual snapshot');
                  setBackupRefreshTick((t) => t + 1);
                  setStatusMessage('Created manual backup snapshot.');
                }}
                className="rounded-lg border border-white/12 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-400/50 disabled:opacity-45"
              >
                Create Snapshot
              </button>
            </div>
            {backups.length === 0 ? (
              <p className="text-xs text-slate-400">
                No snapshots yet. Backups are automatically created before consolidation, import, cleanup, and conflict resolution.
              </p>
            ) : (
              <div className="space-y-2">
                {backups.map((bk) => (
                  <div
                    key={bk.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-black/25 p-3 text-xs"
                  >
                    <div>
                      <p className="font-medium text-slate-100">{bk.reason}</p>
                      <p className="text-slate-400">
                        {new Date(bk.timestamp).toLocaleString()} · {bk.count} records
                        {bk.schemaVersion ? ` · v${bk.schemaVersion}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const restored = restoreMemoryBackup(bk.id);
                        if (restored) {
                          onImportMemories(restored);
                          setGraphRefreshTick((t) => t + 1);
                          setStatusMessage(`Restored ${restored.length} records from backup.`);
                        }
                      }}
                      className="flex items-center gap-1.5 rounded-lg border border-sky-400/40 px-2.5 py-1.5 text-[11px] text-sky-200 hover:bg-sky-500/15"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>Restore</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
