import React, { useEffect, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  History,
  Mic,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Square,
  Trash2,
  Workflow,
  XCircle,
} from 'lucide-react';
import {
  createMacro,
  deleteMacro,
  loadMacroHistory,
  loadSavedMacros,
  renameMacro,
  replayMacro,
  startRecording,
  stopAndSaveRecording,
  type MacroRunLog,
  type SavedMacro,
} from '../modules/automation/macroService';
import { loadRoutines } from '../modules/automation/automationService';
import type { AutomationRoutine, MacroRecordedStep } from '../core/types';
import { isNativeAccessibilityEnabled, isNativeAndroidApk } from '../core/nativeBridge';

interface MacrosViewProps {
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
  onOpenSchedules?: () => void;
}

export const MacrosView: React.FC<MacrosViewProps> = ({ onLogEvent, onOpenSchedules }) => {
  const [activeTab, setActiveTab] = useState<'macros' | 'routines' | 'history'>('macros');
  const [macros, setMacros] = useState<SavedMacro[]>([]);
  const [history, setHistory] = useState<MacroRunLog[]>([]);
  const [routines, setRoutines] = useState<AutomationRoutine[]>([]);
  const [recordingActive, setRecordingActive] = useState(false);

  // Save recorded macro dialog
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [macroName, setMacroName] = useState('');
  const [voiceTrigger, setVoiceTrigger] = useState('');

  // Manual create macro form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newTrigger, setNewTrigger] = useState('');
  const [draftSteps, setDraftSteps] = useState<MacroRecordedStep[]>([
    { type: 'click', text: '', timestamp: Date.now() },
  ]);

  // Inline rename & delete confirm
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [replayProgress, setReplayProgress] = useState<{ current: number; total: number } | null>(null);

  const refreshAll = () => {
    setMacros(loadSavedMacros());
    setHistory(loadMacroHistory());
    setRoutines(loadRoutines());
  };

  useEffect(() => {
    refreshAll();
  }, []);

  const handleStartRecord = () => {
    if (!isNativeAndroidApk()) {
      onLogEvent('warn', 'Macro', 'Macro recording requires the installed Android APK.');
      return;
    }
    if (!isNativeAccessibilityEnabled()) {
      onLogEvent('warn', 'Macro', 'Enable Accessibility Service in Settings to record UI taps.');
      return;
    }
    if (startRecording()) {
      setRecordingActive(true);
      onLogEvent('info', 'Macro', 'Started recording UI taps and screen inputs.');
    }
  };

  const handleStopRecord = () => {
    setRecordingActive(false);
    setShowSaveDialog(true);
  };

  const handleSaveRecorded = () => {
    const saved = stopAndSaveRecording(macroName, 'Custom recorded sequence', voiceTrigger);
    if (saved) {
      refreshAll();
      onLogEvent('info', 'Macro', `Saved macro "${saved.name}" (${saved.steps.length} steps).`);
    } else {
      onLogEvent('warn', 'Macro', 'No screen actions were captured to save.');
    }
    setShowSaveDialog(false);
    setMacroName('');
    setVoiceTrigger('');
  };

  const handleCreateManual = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedSteps = draftSteps.filter(
      (s) => s.type === 'scroll' || (s.text && s.text.trim().length > 0)
    );
    if (!newName.trim() || cleanedSteps.length === 0) return;
    createMacro({
      name: newName,
      description: 'Manual step sequence',
      voiceTrigger: newTrigger,
      steps: cleanedSteps,
    });
    setShowCreateForm(false);
    setNewName('');
    setNewTrigger('');
    setDraftSteps([{ type: 'click', text: '', timestamp: Date.now() }]);
    refreshAll();
    onLogEvent('info', 'Macro', `Created manual macro "${newName.trim()}".`);
  };

  const handleRenameSave = (id: string) => {
    if (!editName.trim()) return;
    renameMacro(id, editName);
    setEditingId(null);
    setEditName('');
    refreshAll();
  };

  const handleReplay = async (macro: SavedMacro) => {
    setReplayingId(macro.id);
    onLogEvent('info', 'Macro', `Replaying macro: "${macro.name}"...`);
    const res = await replayMacro(macro, (curr, tot) => {
      setReplayProgress({ current: curr, total: tot });
    });
    setReplayingId(null);
    setReplayProgress(null);
    refreshAll();
    onLogEvent(
      res.success ? 'info' : 'warn',
      'Macro',
      res.note || `Replay finished: ${res.executedSteps}/${macro.steps.length} steps executed.`
    );
  };

  const handleConfirmDelete = (id: string) => {
    deleteMacro(id);
    setConfirmDeleteId(null);
    refreshAll();
    onLogEvent('info', 'Macro', 'Deleted saved macro.');
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-24 text-white">
      {/* Segmented Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
        <button
          type="button"
          onClick={() => setActiveTab('macros')}
          className={`flex items-center gap-2 whitespace-nowrap rounded-2xl border px-4 py-2.5 text-xs font-semibold transition-all ${
            activeTab === 'macros'
              ? 'border-[#19E6D4]/45 bg-[#19E6D4]/15 text-[#19E6D4]'
              : 'border-white/10 bg-[#121A22] text-[#8995A3] hover:text-white'
          }`}
        >
          <Workflow className="h-4 w-4" />
          Macros ({macros.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('routines')}
          className={`flex items-center gap-2 whitespace-nowrap rounded-2xl border px-4 py-2.5 text-xs font-semibold transition-all ${
            activeTab === 'routines'
              ? 'border-[#19E6D4]/45 bg-[#19E6D4]/15 text-[#19E6D4]'
              : 'border-white/10 bg-[#121A22] text-[#8995A3] hover:text-white'
          }`}
        >
          <Repeat className="h-4 w-4" />
          Routines ({routines.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`flex items-center gap-2 whitespace-nowrap rounded-2xl border px-4 py-2.5 text-xs font-semibold transition-all ${
            activeTab === 'history'
              ? 'border-[#19E6D4]/45 bg-[#19E6D4]/15 text-[#19E6D4]'
              : 'border-white/10 bg-[#121A22] text-[#8995A3] hover:text-white'
          }`}
        >
          <History className="h-4 w-4" />
          History ({history.length})
        </button>
      </div>

      {activeTab === 'macros' && (
        <div className="space-y-4">
          {/* Action Header */}
          <div className="nexus-panel flex flex-wrap items-center justify-between gap-3 rounded-[24px] p-5">
            <div className="flex items-center gap-3">
              <div
                className={`rounded-2xl border p-2.5 ${
                  recordingActive
                    ? 'animate-pulse border-rose-500/45 bg-rose-500/20 text-rose-400'
                    : 'border-[#19E6D4]/25 bg-[#19E6D4]/15 text-[#19E6D4]'
                }`}
              >
                <Workflow className="h-5 w-5" />
              </div>
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Macro Management
                </h2>
                <p className="text-xs text-[#8995A3]">
                  Create, record, rename, and replay reusable flows
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowCreateForm((v) => !v)}
                className="flex items-center gap-1.5 rounded-2xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white hover:border-[#19E6D4]/40"
              >
                <Plus className="h-3.5 w-3.5" />
                Create
              </button>

              {recordingActive ? (
                <button
                  type="button"
                  onClick={handleStopRecord}
                  className="flex items-center gap-1.5 rounded-2xl bg-rose-500 px-4 py-2 text-xs font-bold text-white"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Stop & Save
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStartRecord}
                  className="flex items-center gap-1.5 rounded-2xl bg-[#19E6D4] px-4 py-2 text-xs font-bold text-[#0B0F14]"
                >
                  Record
                </button>
              )}
            </div>
          </div>

          {/* Save Recorded Macro Dialog */}
          {showSaveDialog && (
            <div className="nexus-panel space-y-3 rounded-[24px] border border-[#19E6D4]/35 p-5">
              <h3 className="font-mono text-xs uppercase tracking-wider text-[#19E6D4]">
                Save Recorded Macro
              </h3>
              <input
                type="text"
                placeholder="Macro name"
                value={macroName}
                onChange={(e) => setMacroName(e.target.value)}
                className="w-full rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white focus:border-[#19E6D4]/50 focus:outline-none"
              />
              <input
                type="text"
                placeholder="Optional voice trigger phrase"
                value={voiceTrigger}
                onChange={(e) => setVoiceTrigger(e.target.value)}
                className="w-full rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white focus:border-[#19E6D4]/50 focus:outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowSaveDialog(false)}
                  className="rounded-xl px-3.5 py-2 text-xs text-[#8995A3]"
                >
                  Discard
                </button>
                <button
                  type="button"
                  onClick={handleSaveRecorded}
                  className="rounded-xl bg-[#19E6D4] px-4 py-2 text-xs font-bold text-[#0B0F14]"
                >
                  Save Macro
                </button>
              </div>
            </div>
          )}

          {/* Create Manual Macro Form */}
          {showCreateForm && (
            <form
              onSubmit={handleCreateManual}
              className="nexus-panel space-y-3 rounded-[24px] border border-[#19E6D4]/30 p-5"
            >
              <h3 className="font-mono text-xs uppercase tracking-wider text-[#19E6D4]">
                Create Macro Manually
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  required
                  placeholder="Macro name (e.g. Check Inbox)"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white focus:border-[#19E6D4]/50 focus:outline-none"
                />
                <input
                  type="text"
                  placeholder="Voice trigger (optional)"
                  value={newTrigger}
                  onChange={(e) => setNewTrigger(e.target.value)}
                  className="rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white focus:border-[#19E6D4]/50 focus:outline-none"
                />
              </div>

              <div className="space-y-2">
                {draftSteps.map((st, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <span className="w-5 text-center font-mono text-[10px] text-[#8995A3]">
                      {idx + 1}
                    </span>
                    <select
                      value={st.type}
                      onChange={(e) =>
                        setDraftSteps((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? {
                                  ...item,
                                  type: e.target.value as MacroRecordedStep['type'],
                                  direction: e.target.value === 'scroll' ? 'down' : undefined,
                                }
                              : item
                          )
                        )
                      }
                      className="rounded-xl border border-white/10 bg-[#0B0F14] px-2.5 py-2 text-xs text-white"
                    >
                      <option value="click">Tap text</option>
                      <option value="type">Type text</option>
                      <option value="scroll">Scroll</option>
                    </select>
                    {st.type === 'scroll' ? (
                      <select
                        value={st.direction || 'down'}
                        onChange={(e) =>
                          setDraftSteps((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, direction: e.target.value as 'up' | 'down' }
                                : item
                            )
                          )
                        }
                        className="flex-1 rounded-xl border border-white/10 bg-[#0B0F14] px-2.5 py-2 text-xs text-white"
                      >
                        <option value="down">Down</option>
                        <option value="up">Up</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        placeholder={st.type === 'click' ? 'Button text to tap...' : 'Text to type...'}
                        value={st.text || ''}
                        onChange={(e) =>
                          setDraftSteps((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, text: e.target.value } : item
                            )
                          )
                        }
                        className="flex-1 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2 text-xs text-white"
                      />
                    )}
                    {draftSteps.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setDraftSteps((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1.5 text-[#8995A3] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    setDraftSteps((prev) => [
                      ...prev,
                      { type: 'click', text: '', timestamp: Date.now() },
                    ])
                  }
                  className="text-xs font-medium text-[#19E6D4]"
                >
                  + Add step
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCreateForm(false)}
                    className="rounded-xl px-3 py-2 text-xs text-[#8995A3]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-xl bg-[#19E6D4] px-4 py-2 text-xs font-bold text-[#0B0F14]"
                  >
                    Save Macro
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Replaying Banner */}
          {replayingId && (
            <div className="flex items-center gap-2 rounded-2xl border border-[#19E6D4]/35 bg-[#19E6D4]/10 p-3.5 font-mono text-xs text-[#19E6D4]">
              <RefreshCw className="h-4 w-4 animate-spin" />
              <span>
                Replaying step {replayProgress?.current ?? 1} of {replayProgress?.total ?? 1}...
              </span>
            </div>
          )}

          {/* Saved Macro Timeline Cards */}
          <div className="space-y-3">
            {macros.length === 0 ? (
              <div className="nexus-panel rounded-[24px] p-8 text-center font-mono text-xs text-[#8995A3]">
                No saved macros yet. Create one manually, record taps on Android, or save a completed Agent task from Home.
              </div>
            ) : (
              macros.map((m) => (
                <div key={m.id} className="nexus-panel space-y-3 rounded-[24px] p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      {editingId === m.id ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="flex-1 rounded-xl border border-[#19E6D4]/45 bg-[#0B0F14] px-2.5 py-1.5 text-xs text-white focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleRenameSave(m.id)}
                            className="rounded-xl bg-[#19E6D4] px-3 py-1.5 text-[11px] font-bold text-[#0B0F14]"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="text-[11px] text-[#8995A3]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="font-display text-sm font-bold text-white">{m.name}</h4>
                          <span className="font-mono text-[10px] text-[#19E6D4]">
                            {m.steps.length} steps
                          </span>
                        </div>
                      )}

                      {m.voiceTrigger && (
                        <p className="flex items-center gap-1 font-mono text-[10px] text-[#FF9F1C]">
                          <Mic className="h-3 w-3" />
                          "{m.voiceTrigger}"
                        </p>
                      )}
                      <p className="font-mono text-[10px] text-[#8995A3]">
                        Created {new Date(m.createdAt).toLocaleDateString()}
                        {m.lastRunAt ? ` · Last run ${new Date(m.lastRunAt).toLocaleTimeString()}` : ''}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleReplay(m)}
                        disabled={Boolean(replayingId)}
                        className="flex items-center gap-1 rounded-2xl border border-[#19E6D4]/40 bg-[#19E6D4]/15 px-3.5 py-2 text-xs font-bold text-[#19E6D4] disabled:opacity-45"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        Replay
                      </button>
                      <button
                        type="button"
                        aria-label="Rename macro"
                        onClick={() => {
                          setEditingId(m.id);
                          setEditName(m.name);
                        }}
                        className="rounded-xl p-2 text-[#8995A3] hover:text-white"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Delete macro"
                        onClick={() => setConfirmDeleteId(m.id)}
                        className="rounded-xl p-2 text-[#8995A3] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Inline Delete Confirmation */}
                  {confirmDeleteId === m.id && (
                    <div className="flex items-center justify-between gap-2 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs">
                      <span className="text-rose-200">Delete "{m.name}"?</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="text-[#8995A3] hover:text-white"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleConfirmDelete(m.id)}
                          className="rounded-xl bg-rose-500 px-3 py-1 font-bold text-white"
                        >
                          Confirm
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Compact Timeline Step Cards */}
                  <div className="relative space-y-1.5 border-l border-white/10 pl-3.5">
                    {m.steps.map((st, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-[#0B0F14]/70 px-3 py-1.5 font-mono text-[10px]"
                      >
                        <span className="text-slate-200">
                          <span className="text-[#19E6D4]">0{idx + 1}</span> · {st.type.toUpperCase()}
                          {st.text ? ` "${st.text}"` : st.direction ? ` ${st.direction}` : ''}
                        </span>
                        {st.x != null && st.y != null && (
                          <span className="text-[#8995A3]">
                            ({st.x}, {st.y})
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {activeTab === 'routines' && (
        <div className="space-y-4">
          <div className="nexus-panel flex items-center justify-between gap-3 rounded-[24px] p-4">
            <div>
              <h3 className="font-display text-sm font-bold text-white">Scheduled Routines</h3>
              <p className="text-xs text-[#8995A3]">Morning, evening, and custom time-based workflows</p>
            </div>
            {onOpenSchedules && (
              <button
                type="button"
                onClick={onOpenSchedules}
                className="flex items-center gap-1.5 rounded-2xl bg-[#19E6D4] px-3.5 py-2 text-xs font-bold text-[#0B0F14]"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                Manage Schedules
              </button>
            )}
          </div>

          {routines.map((r) => (
            <div key={r.id} className="nexus-panel space-y-3 rounded-[24px] p-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="font-display text-sm font-bold text-white">{r.name}</h4>
                  <p className="text-xs text-[#8995A3]">{r.description}</p>
                </div>
                <span className="rounded-xl border border-white/10 bg-[#0B0F14] px-2.5 py-1 font-mono text-[10px] text-[#19E6D4]">
                  {r.triggerLabel}
                </span>
              </div>
              <div className="space-y-1.5 border-l border-white/10 pl-3.5">
                {r.steps.map((st, i) => (
                  <div
                    key={st.id}
                    className="flex items-center gap-2 rounded-xl border border-white/[0.06] bg-[#0B0F14]/70 px-3 py-1.5 text-xs text-slate-300"
                  >
                    <span className="font-mono text-[10px] text-[#19E6D4]">0{i + 1}</span>
                    <span>{st.label}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="space-y-3">
          {history.length === 0 ? (
            <div className="nexus-panel rounded-[24px] p-8 text-center font-mono text-xs text-[#8995A3]">
              No macro execution history recorded yet.
            </div>
          ) : (
            history.map((log) => (
              <div
                key={log.id}
                className="nexus-panel flex items-center justify-between gap-3 rounded-[24px] p-4"
              >
                <div className="flex items-center gap-3">
                  {log.success ? (
                    <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
                  ) : (
                    <XCircle className="h-5 w-5 shrink-0 text-rose-400" />
                  )}
                  <div>
                    <p className="text-xs font-bold text-white">{log.macroName}</p>
                    <p className="font-mono text-[10px] text-[#8995A3]">
                      {log.note || `${log.executedSteps}/${log.totalSteps} steps`}
                    </p>
                  </div>
                </div>
                <span className="flex items-center gap-1 font-mono text-[10px] text-[#8995A3]">
                  <Clock className="h-3 w-3" />
                  {new Date(log.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
