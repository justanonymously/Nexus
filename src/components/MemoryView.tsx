import React, { useMemo, useRef, useState } from 'react';
import {
  BrainCircuit,
  Download,
  Loader2,
  Pencil,
  Pin,
  Plus,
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
  NexusProfile,
} from '../core/types';
import { evolveNexusProfile } from '../modules/ai/nexusAdvancedService';
import {
  ALL_MEMORY_CATEGORIES,
  buildMemoryContextForAI,
  consolidateMemories,
  detectMemoryConflicts,
  parseImportedMemories,
  saveMemoryBackup,
} from '../modules/memory/memoryService';

interface MemoryViewProps {
  memories: MemoryEntry[];
  storageBackend: 'IndexedDB' | 'localStorage';
  shareMemoryWithAI: boolean;
  nexusProfile: NexusProfile;
  selectedModel: GeminiModelId;
  recentHistoryText: string[];
  onToggleShareMemory: (enabled: boolean) => void;
  onUpdateNexusProfile: (profile: NexusProfile) => void;
  onAddMemory: (title: string, content: string, category: MemoryCategory, pinned: boolean) => void;
  onUpdateMemory: (entry: MemoryEntry) => void;
  onDeleteMemory: (id: string) => void;
  onImportMemories: (entries: MemoryEntry[]) => void;
  onClearMemories: () => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

const CATEGORIES: { id: 'all' | MemoryCategory; label: string }[] = [
  { id: 'all', label: 'All' },
  ...ALL_MEMORY_CATEGORIES,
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
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | MemoryCategory>('all');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('note');
  const [pinned, setPinned] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [isEvolving, setIsEvolving] = useState(false);
  const [showEvolutionPanel, setShowEvolutionPanel] = useState(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);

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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return memories.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q)
      );
    });
  }, [memories, search, categoryFilter]);

  const resetForm = () => {
    setTitle('');
    setContent('');
    setCategory('note');
    setPinned(false);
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
          updatedAt: new Date().toISOString(),
        });
        setStatusMessage('Updated memory entry on device.');
      }
    } else {
      onAddMemory(title.trim() || 'Personal Note', content.trim(), category, pinned);
      setStatusMessage('Saved new memory entry locally.');
    }
    resetForm();
  };

  const handleStartEdit = (entry: MemoryEntry) => {
    setEditingId(entry.id);
    setTitle(entry.title);
    setContent(entry.content);
    setCategory(entry.category);
    setPinned(entry.pinned);
    setShowForm(true);
  };

  const handleExport = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      source: 'NEXUS Local Memory Vault',
      entries: memories,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-memory-backup-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onLogEvent('info', 'Memory', `Exported ${memories.length} memory entries to JSON.`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const raw = await file.text();
      const imported = parseImportedMemories(raw);
      onImportMemories(imported);
      setStatusMessage(`Imported ${imported.length} memory records from backup.`);
      onLogEvent('info', 'Memory', `Imported ${imported.length} records from JSON.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import backup JSON.';
      setStatusMessage(msg);
      onLogEvent('error', 'Memory', msg);
    }
  };

  return (
    <section aria-label="Local Memory Vault" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            Local Memory Vault
          </h2>
          <p className="text-xs text-slate-400">
            Stage 5 · Stored strictly on-device ({storageBackend}) · {memories.length} records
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
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-sky-400/50"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Import</span>
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={memories.length === 0}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-sky-400/50 disabled:opacity-45"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const conflicts = detectMemoryConflicts(memories);
              setStatusMessage(
                conflicts.length === 0
                  ? 'Memory health check: 0 duplicates or contradictions detected.'
                  : `Detected ${conflicts.length} potential duplicate/contradiction item(s). Tap Consolidate to merge duplicates.`
              );
              onLogEvent('info', 'Memory', `Conflict scan: ${conflicts.length} finding(s).`);
            }}
            disabled={memories.length < 2}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-amber-400/50 disabled:opacity-45"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Scan</span>
          </button>
          <button
            type="button"
            onClick={() => {
              saveMemoryBackup(memories, 'Pre-consolidation backup');
              const { entries: cleaned, removedCount } = consolidateMemories(memories);
              if (removedCount > 0) {
                onImportMemories(cleaned);
                setStatusMessage(`Backed up vault and consolidated ${removedCount} duplicate memory record(s).`);
              } else {
                setStatusMessage('Backup saved. No high-overlap duplicates needed merging.');
              }
              onLogEvent('info', 'Memory', `Consolidated ${removedCount} duplicate(s).`);
            }}
            disabled={memories.length === 0}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-emerald-400/50 disabled:opacity-45"
          >
            <Shield className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Consolidate</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (showForm) resetForm();
              else setShowForm(true);
            }}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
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
              AI Prompt Context Sharing:{' '}
              <span className={shareMemoryWithAI ? 'text-sky-300' : 'text-slate-400'}>
                {shareMemoryWithAI ? 'Enabled (Top 8 memories attached)' : 'Disabled (100% private on-device)'}
              </span>
            </p>
            <p className="mt-0.5 text-slate-400">
              You control whether Gemini sees your pinned & recent notes during chat.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onToggleShareMemory(!shareMemoryWithAI)}
          className={`min-h-[40px] rounded-xl border px-3.5 text-xs font-medium transition-colors ${
            shareMemoryWithAI
              ? 'border-sky-400/50 bg-sky-500/20 text-sky-100'
              : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-400/40'
          }`}
        >
          {shareMemoryWithAI ? 'Disable AI Sharing' : 'Allow in AI Prompts'}
        </button>
      </div>

      {/* NEXUS Self-Evolution Engine */}
      <div className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3">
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
              className="min-h-[38px] rounded-xl border border-white/12 px-3 text-xs font-medium text-slate-200 hover:border-sky-400/40"
            >
              {showEvolutionPanel ? 'Hide Profile' : 'Edit Profile'}
            </button>
            <button
              type="button"
              disabled={isEvolving}
              onClick={() => void handleSelfEvolve()}
              className="flex min-h-[38px] items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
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
              <label className="block text-[11px] font-medium text-slate-300 mb-1">
                NEXUS Core Identity
              </label>
              <textarea
                rows={2}
                value={nexusProfile.coreIdentity}
                onChange={(e) =>
                  onUpdateNexusProfile({ ...nexusProfile, coreIdentity: e.target.value })
                }
                className="w-full rounded-xl border border-white/12 bg-[#141A22] p-2.5 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">
                Operator Profile (Habits &amp; Context)
              </label>
              <textarea
                rows={2}
                value={nexusProfile.operatorProfile}
                onChange={(e) =>
                  onUpdateNexusProfile({ ...nexusProfile, operatorProfile: e.target.value })
                }
                className="w-full rounded-xl border border-white/12 bg-[#141A22] p-2.5 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">
                Agent Protocols (Execution Rules)
              </label>
              <textarea
                rows={3}
                value={nexusProfile.agentProtocols}
                onChange={(e) =>
                  onUpdateNexusProfile({ ...nexusProfile, agentProtocols: e.target.value })
                }
                className="w-full rounded-xl border border-white/12 bg-[#141A22] p-2.5 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
              />
            </div>
            {nexusProfile.lastEvolvedAt && (
              <p className="text-[11px] text-slate-400">
                Last evolved: {new Date(nexusProfile.lastEvolvedAt).toLocaleString()}
              </p>
            )}
          </div>
        )}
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

      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="nexus-panel rounded-2xl p-4 sm:p-5 space-y-3"
        >
          <p className="font-display text-sm font-semibold text-slate-100">
            {editingId ? 'Edit Memory Entry' : 'New Local Memory'}
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="text"
              placeholder="Title (e.g. Wi-Fi Note or Preference)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-11 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none sm:col-span-2"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as MemoryCategory)}
              aria-label="Memory category"
              className="h-11 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 focus:border-teal-300/60 focus:outline-none"
            >
              <option value="note">Note</option>
              <option value="preference">Preference</option>
              <option value="fact">Fact</option>
              <option value="shortcut">App Shortcut</option>
              <option value="roblox">Roblox Game</option>
              <option value="macro">Learned Macro</option>
              <option value="vision">Vision</option>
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
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
                className="h-4 w-4 accent-teal-400"
              />
              <span>Pin to top of vault</span>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={resetForm}
                className="min-h-[40px] rounded-xl border border-slate-700 px-4 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[40px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                {editingId ? 'Update Memory' : 'Save Locally'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Search & Filter */}
      <div className="nexus-panel rounded-2xl p-4 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search saved notes, facts, or vision captures..."
              className="h-11 w-full rounded-xl border border-white/12 bg-black/25 pl-10 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-1 rounded-xl border border-white/[0.08] bg-black/25 p-1">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategoryFilter(cat.id)}
                className={`min-h-[34px] rounded-lg px-2.5 text-xs font-medium transition-colors ${
                  categoryFilter === cat.id
                    ? 'bg-sky-500/20 text-sky-100 border border-sky-400/40'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 space-y-1">
            <BrainCircuit className="h-7 w-7 mx-auto text-slate-500" aria-hidden="true" />
            <p className="text-slate-300 font-medium">
              {memories.length === 0 ? 'Your Local Memory Vault is empty' : 'No matching memories found'}
            </p>
            <p>
              Tap &quot;Add Memory&quot;, save an analysis from Vision, or say &quot;remember that my meeting is at 4 PM&quot; in chat.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filtered.map((entry) => (
              <div
                key={entry.id}
                className="rounded-xl border border-white/[0.08] bg-black/25 p-3.5 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-sm font-semibold text-slate-100 truncate">
                        {entry.title}
                      </h3>
                      <span className="text-[11px] capitalize text-sky-300">
                        · {entry.category}
                      </span>
                      {entry.pinned && (
                        <span className="text-[11px] text-amber-300">· Pinned</span>
                      )}
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
                      {entry.content}
                    </p>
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
                      className={`flex h-9 w-9 items-center justify-center rounded-lg ${
                        entry.pinned
                          ? 'text-amber-300 hover:bg-amber-500/15'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Pin className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStartEdit(entry)}
                      aria-label="Edit memory"
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:text-sky-300"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteMemory(entry.id)}
                      aria-label="Delete memory"
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:text-red-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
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
                    onClearMemories();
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
    </section>
  );
};
