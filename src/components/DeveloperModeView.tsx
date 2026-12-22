import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudOff,
  Code2,
  Database,
  GitBranch,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { getApiAuthHeaders, openBackendAuthPrompt } from '../core/apiAuth';
import {
  getFirebaseProjectSummary,
  signInCloudWithGoogle,
  signOutCloud,
  subscribeCloudAuth,
  testFirestoreConnection,
} from '../core/firebaseClient';
import { apiUrl } from '../core/nativeBridge';
import type { NexusSettings } from '../core/types';
import {
  createCloudBackupCheckpoint,
  pullAndMergeCloudState,
  restorePreferencesFromCheckpoint,
  syncDeveloperStateToCloud,
} from '../modules/developer/developerCloudSync';
import {
  appendDevAuditLog,
  buildProgressSummary,
  createRecoveryCheckpoint,
  createTaskFromAnalysis,
  DEFAULT_APP_VERSION,
  loadDevAuditLogs,
  loadDevCheckpoints,
  loadDevMeta,
  loadDevTasks,
  loadSyncQueue,
  saveDevMeta,
  saveDevTasks,
  transitionTaskStatus,
  verifyCheckpointIntegrity,
} from '../modules/developer/developerProgressStore';
import { assessDeveloperPromptSafety } from '../modules/developer/developerSecurity';
import type {
  CloudConflictReport,
  DevAnalysisResult,
  DevAuditLog,
  DevBackendMeta,
  DevCheckpoint,
  DevProjectMeta,
  DevRiskLevel,
  DevTask,
  UpdateRestorationReport,
} from '../modules/developer/developerTypes';
import {
  checkAndReconcileAfterUpdate,
  getUpdateCategories,
  runPreUpdateCheckpoint,
} from '../modules/developer/updateContinuityManager';

interface DeveloperModeViewProps {
  settings: NexusSettings;
  onUpdateSettings: (partial: Partial<NexusSettings>) => void;
  onClose: () => void;
  onLogEvent?: (level: 'info' | 'warn' | 'error', source: string, message: string) => void;
  initialRestorationReport?: UpdateRestorationReport | null;
}

type DevTab = 'dashboard' | 'console' | 'checkpoints' | 'security';

const QUICK_PROMPTS = [
  'Add offline retry status indicator for Cloud Continuity sync',
  'Inspect 3D Reactive Core memory cleanup and fallback tests',
  'Review GitHub Actions APK build workflow and version bump steps',
  'Audit settingsStore schema migrations for post-update restoration',
];

function riskBadgeClass(risk: DevRiskLevel): string {
  switch (risk) {
    case 'low':
      return 'border-[#19E6D4]/40 bg-[#19E6D4]/10 text-[#19E6D4]';
    case 'medium':
      return 'border-[#FF9F1C]/40 bg-[#FF9F1C]/10 text-[#FF9F1C]';
    case 'high':
      return 'border-orange-400/50 bg-orange-500/15 text-orange-300';
    case 'restricted':
      return 'border-rose-500/60 bg-rose-500/20 text-rose-300';
  }
}

function statusBadgeClass(status: DevTask['status']): string {
  switch (status) {
    case 'completed':
      return 'border-emerald-400/40 bg-emerald-500/10 text-emerald-300';
    case 'approved':
    case 'executing':
      return 'border-[#19E6D4]/40 bg-[#19E6D4]/10 text-[#19E6D4]';
    case 'awaiting_approval':
    case 'planned':
      return 'border-[#FF9F1C]/40 bg-[#FF9F1C]/10 text-[#FF9F1C]';
    case 'blocked':
    case 'failed':
    case 'rejected':
      return 'border-rose-400/40 bg-rose-500/10 text-rose-300';
  }
}

function formatTime(iso?: string): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function buildLocalFallbackAnalysis(prompt: string): DevAnalysisResult {
  const safety = assessDeveloperPromptSafety(prompt);
  if (!safety.allowedForPlanning) {
    return {
      title: safety.sanitizedPrompt.slice(0, 100) || 'Restricted Prompt',
      track: 'security',
      riskLevel: 'restricted',
      scopeEstimate: 'Blocked by safety policy',
      summary:
        'Blocked locally before contacting the backend because the instruction triggered Developer Mode safety rules.',
      affectedFiles: [],
      existingFiles: [],
      proposedNewFiles: [],
      dependencies: [],
      potentialConflicts: [],
      verificationSteps: ['Revise the prompt to stay within safe, authorized boundaries.'],
      risks: safety.reasons,
      patchPreview: '',
      safetyFlags: safety.flags,
      analyzerMode: 'safety-blocked',
      repoFilesScanned: 0,
    };
  }
  return {
    title: safety.sanitizedPrompt.split(/[.\n]/)[0]?.slice(0, 100) || 'Development Instruction',
    track: 'source-code',
    riskLevel: safety.riskLevel,
    scopeEstimate: 'Offline estimate (backend not authenticated)',
    summary:
      'Local safety pre-screen completed. Unlock backend authentication or retry online to inspect exact repository file matches and generate a full architectural plan.',
    affectedFiles: [],
    existingFiles: [],
    proposedNewFiles: [],
    dependencies: ['Backend session auth (/api/developer/analyze)'],
    potentialConflicts: [],
    verificationSteps: [
      'Unlock backend session and re-run analysis for exact repo file scanning',
      'Run npx tsc --noEmit and npm run build before checkpointing',
    ],
    risks:
      safety.reasons.length > 0
        ? safety.reasons
        : ['Local offline preview only — zero files inspected or modified.'],
    patchPreview: '// Sign in to backend session for repository-aware planning.',
    safetyFlags: safety.flags,
    analyzerMode: 'deterministic-repo',
    repoFilesScanned: 0,
  };
}

export const DeveloperModeView: React.FC<DeveloperModeViewProps> = ({
  settings,
  onUpdateSettings,
  onClose,
  onLogEvent,
  initialRestorationReport,
}) => {
  const [activeTab, setActiveTab] = useState<DevTab>('dashboard');
  const [meta, setMeta] = useState<DevProjectMeta>(() => loadDevMeta(undefined, DEFAULT_APP_VERSION));
  const [tasks, setTasks] = useState<DevTask[]>(() => loadDevTasks());
  const [checkpoints, setCheckpoints] = useState<DevCheckpoint[]>(() => loadDevCheckpoints());
  const [auditLogs, setAuditLogs] = useState<DevAuditLog[]>(() => loadDevAuditLogs());
  const [queuedCount, setQueuedCount] = useState<number>(() => loadSyncQueue().length);

  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [cloudConnState, setCloudConnState] = useState<'checking' | 'connected' | 'offline' | 'error'>('checking');
  const [cloudNote, setCloudNote] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [conflict, setConflict] = useState<CloudConflictReport | null>(null);

  const [backendMeta, setBackendMeta] = useState<DevBackendMeta | null>(null);
  const [backendMetaError, setBackendMetaError] = useState<string | null>(null);
  const [loadingBackend, setLoadingBackend] = useState(false);

  const [promptInput, setPromptInput] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [latestAnalysis, setLatestAnalysis] = useState<DevAnalysisResult | null>(null);
  const [latestTaskId, setLatestTaskId] = useState<string | null>(null);

  const [checkpointLabel, setCheckpointLabel] = useState('');
  const [restorationReport, setRestorationReport] = useState<UpdateRestorationReport | null>(
    initialRestorationReport ?? null
  );
  const [actionBanner, setActionBanner] = useState<{
    tone: 'info' | 'warn' | 'error' | 'ok';
    text: string;
  } | null>(null);

  const firebaseInfo = useMemo(() => getFirebaseProjectSummary(), []);
  const progress = useMemo(() => buildProgressSummary(tasks), [tasks]);
  const updateCategories = useMemo(
    () => getUpdateCategories(meta.appVersion, settings.schemaVersion ?? 6),
    [meta.appVersion, settings.schemaVersion]
  );

  const reloadLocal = useCallback(() => {
    setMeta(loadDevMeta(undefined, backendMeta?.appVersion || DEFAULT_APP_VERSION));
    setTasks(loadDevTasks());
    setCheckpoints(loadDevCheckpoints());
    setAuditLogs(loadDevAuditLogs());
    setQueuedCount(loadSyncQueue().length);
  }, [backendMeta?.appVersion]);

  const showBanner = useCallback(
    (tone: 'info' | 'warn' | 'error' | 'ok', text: string) => {
      setActionBanner({ tone, text });
      onLogEvent?.(tone === 'error' ? 'error' : tone === 'warn' ? 'warn' : 'info', 'DevMode', text);
    },
    [onLogEvent]
  );

  const refreshBackendMeta = useCallback(async () => {
    setLoadingBackend(true);
    setBackendMetaError(null);
    try {
      const res = await fetch(apiUrl('/api/developer/meta'), {
        headers: {
          ...getApiAuthHeaders(),
        },
      });
      if (res.status === 401) {
        setBackendMetaError('Backend session locked — tap Unlock to read live Git & repo metadata.');
        return;
      }
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        setBackendMetaError(errBody.message || `HTTP ${res.status}`);
        return;
      }
      const data = (await res.json()) as DevBackendMeta;
      setBackendMeta(data);
      const currentMeta = loadDevMeta(undefined, data.appVersion);
      if (currentMeta.appVersion !== data.appVersion) {
        const updated = saveDevMeta({ ...currentMeta, appVersion: data.appVersion }, undefined, {
          queueSync: false,
        });
        setMeta(updated);
      }
    } catch (err) {
      setBackendMetaError(err instanceof Error ? err.message : 'Unable to reach backend.');
    } finally {
      setLoadingBackend(false);
    }
  }, []);

  useEffect(() => {
    const unsub = subscribeCloudAuth((user) => {
      setCloudUser(user);
    });
    void testFirestoreConnection().then((res) => {
      if (res.ok) {
        setCloudConnState('connected');
      } else if (res.offline) {
        setCloudConnState('offline');
        setCloudNote(res.error || 'Firestore offline');
      } else {
        setCloudConnState('error');
        setCloudNote(res.error || 'Connection error');
      }
    });
    void refreshBackendMeta();
    return unsub;
  }, [refreshBackendMeta]);

  const handleToggleDevFlag = (
    key: 'developerModeEnabled' | 'autoSyncOnCheckpoint' | 'autoBackupBeforeChanges'
  ) => {
    const nextValue = !meta[key];
    const updated = saveDevMeta({ ...meta, [key]: nextValue });
    appendDevAuditLog(
      `config_${key}`,
      key === 'developerModeEnabled' ? 'warn' : 'info',
      `Set ${key} to ${nextValue ? 'ON' : 'OFF'}.`
    );
    setMeta(updated);
    setAuditLogs(loadDevAuditLogs());
    setQueuedCount(loadSyncQueue().length);
  };

  const handleSignInCloud = async () => {
    try {
      const user = await signInCloudWithGoogle();
      setCloudUser(user);
      showBanner('ok', `Signed in to Cloud Continuity as ${user.email || user.uid}.`);
    } catch (err) {
      showBanner(
        'error',
        err instanceof Error ? err.message : 'Google sign-in failed or was cancelled.'
      );
    }
  };

  const handleSignOutCloud = async () => {
    try {
      await signOutCloud();
      setCloudUser(null);
      setConflict(null);
      showBanner('info', 'Signed out of Cloud Continuity. Local records remain saved.');
    } catch (err) {
      showBanner('error', err instanceof Error ? err.message : 'Sign-out failed.');
    }
  };

  const handleCloudSyncNow = async (forceFull = false) => {
    if (!cloudUser) {
      showBanner('warn', 'Sign in with Google first to sync to Firebase Cloud Continuity.');
      return;
    }
    setIsSyncing(true);
    try {
      const res = await syncDeveloperStateToCloud({ forceFull });
      reloadLocal();
      showBanner(
        'ok',
        `Cloud sync complete: meta=${res.syncedMeta ? 'ok' : 'skip'}, ${res.syncedTasks} task(s), ${res.syncedCheckpoints} checkpoint(s), ${res.syncedAudits} audit log(s). Queue remaining: ${res.queuedRemaining}.`
      );
    } catch (err) {
      reloadLocal();
      showBanner(
        'error',
        `Cloud sync interrupted (queued for retry): ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      setIsSyncing(false);
    }
  };

  const handlePullAndCheckCloud = async () => {
    if (!cloudUser) {
      showBanner('warn', 'Sign in with Google first to check cloud backups.');
      return;
    }
    setIsSyncing(true);
    try {
      const res = await pullAndMergeCloudState();
      setConflict(res.conflict);
      reloadLocal();
      showBanner('info', res.conflict.summary);
    } catch (err) {
      showBanner('error', err instanceof Error ? err.message : 'Failed to fetch cloud backups.');
    } finally {
      setIsSyncing(false);
    }
  };

  const handleCreateCheckpoint = async (
    reason: DevCheckpoint['reason'],
    customLabel?: string
  ) => {
    const label =
      (customLabel ?? checkpointLabel).trim() ||
      (reason === 'pre-update'
        ? `Pre-Update Snapshot v${meta.appVersion}`
        : `Manual Checkpoint v${meta.appVersion}`);

    if (cloudUser && meta.autoSyncOnCheckpoint) {
      setIsSyncing(true);
      try {
        const { checkpoint, sync } = await createCloudBackupCheckpoint({
          label,
          reason,
          appVersion: backendMeta?.appVersion || meta.appVersion,
          modifiedFiles: backendMeta?.git.dirtyFiles ?? [],
          testsSummary: 'Manual checkpoint captured from Developer Mode UI',
          settings,
        });
        setCheckpointLabel('');
        reloadLocal();
        showBanner(
          'ok',
          `Checkpoint "${checkpoint.label}" saved locally & synced to cloud (${sync.syncedCheckpoints} new).`
        );
      } catch (err) {
        reloadLocal();
        showBanner(
          'warn',
          `Checkpoint saved locally, but cloud sync failed (queued for retry): ${err instanceof Error ? err.message : 'error'}`
        );
      } finally {
        setIsSyncing(false);
      }
      return;
    }

    const cp =
      reason === 'pre-update'
        ? runPreUpdateCheckpoint(settings, label)
        : createRecoveryCheckpoint({
            label,
            reason,
            appVersion: backendMeta?.appVersion || meta.appVersion,
            modifiedFiles: backendMeta?.git.dirtyFiles ?? [],
            settings,
          });
    setCheckpointLabel('');
    reloadLocal();
    showBanner('ok', `Local checkpoint "${cp.label}" created (${cp.checksum}).`);
  };

  const handleRestoreCheckpoint = (cp: DevCheckpoint) => {
    const valid = verifyCheckpointIntegrity(cp);
    if (!valid) {
      showBanner('error', `Checksum verification failed for ${cp.id}; restoration aborted.`);
      return;
    }
    const { nextSettings, restoredKeys } = restorePreferencesFromCheckpoint(cp, settings);
    if (restoredKeys.length === 0) {
      showBanner('warn', 'This checkpoint has no restorable preference snapshot.');
      return;
    }
    onUpdateSettings(nextSettings);
    appendDevAuditLog(
      'checkpoint_restored',
      'info',
      `Restored ${restoredKeys.length} preference field(s) from checkpoint "${cp.label}".`,
      cp.id
    );
    reloadLocal();
    showBanner('ok', `Restored ${restoredKeys.join(', ')} from "${cp.label}".`);
  };

  const handleRunUpdateCheck = () => {
    const { report, restoredSettingsPartial } = checkAndReconcileAfterUpdate(
      backendMeta?.appVersion || meta.appVersion,
      settings
    );
    if (Object.keys(restoredSettingsPartial).length > 0) {
      onUpdateSettings(restoredSettingsPartial);
    }
    setRestorationReport(report);
    reloadLocal();
    showBanner(
      report.detectedUpdate ? 'warn' : 'ok',
      report.detectedUpdate
        ? `Update detected (${report.previousAppVersion} → ${report.currentAppVersion}). Review restoration report.`
        : `No pending version mismatch (v${report.currentAppVersion}, schema v${report.currentSchemaVersion}).`
    );
  };

  const handleAnalyzePrompt = async () => {
    const prompt = promptInput.trim();
    if (!prompt) {
      showBanner('warn', 'Enter a development instruction first.');
      return;
    }
    if (!meta.developerModeEnabled) {
      showBanner('warn', 'Enable Developer Mode in Version & Security before submitting tasks.');
      setActiveTab('security');
      return;
    }

    setIsAnalyzing(true);
    setLatestAnalysis(null);
    setLatestTaskId(null);

    try {
      const safety = assessDeveloperPromptSafety(prompt);
      let analysis: DevAnalysisResult;

      if (!safety.allowedForPlanning) {
        analysis = buildLocalFallbackAnalysis(prompt);
      } else {
        const res = await fetch(apiUrl('/api/developer/analyze'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getApiAuthHeaders(),
          },
          body: JSON.stringify({ prompt, model: 'gemini-3.5-flash-lite' }),
        });
        if (res.status === 401 || !res.ok) {
          analysis = buildLocalFallbackAnalysis(prompt);
          if (res.status === 401) {
            showBanner('warn', 'Backend auth required for full repository scan; showing safe local preview.');
          }
        } else {
          analysis = (await res.json()) as DevAnalysisResult;
        }
      }

      if (meta.autoBackupBeforeChanges && analysis.riskLevel !== 'restricted') {
        createRecoveryCheckpoint({
          label: `Pre-change: ${analysis.title.slice(0, 60)}`,
          reason: 'pre-change',
          appVersion: backendMeta?.appVersion || meta.appVersion,
          settings,
        });
      }

      const task = createTaskFromAnalysis(prompt, analysis, meta.latestRevisionId);
      setLatestAnalysis(analysis);
      setLatestTaskId(task.id);
      reloadLocal();
      showBanner(
        analysis.riskLevel === 'restricted' ? 'error' : 'ok',
        analysis.riskLevel === 'restricted'
          ? 'Instruction blocked by Developer Mode safety policy.'
          : `Plan created (${analysis.riskLevel} risk) — awaiting explicit owner approval.`
      );
    } catch (err) {
      const fallback = buildLocalFallbackAnalysis(prompt);
      const task = createTaskFromAnalysis(prompt, fallback, meta.latestRevisionId);
      setLatestAnalysis(fallback);
      setLatestTaskId(task.id);
      reloadLocal();
      showBanner(
        'warn',
        `Network unavailable; saved local pre-screen (${err instanceof Error ? err.message : 'offline'}).`
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleTaskAction = (taskId: string, action: 'approve' | 'reject' | 'mark_verified') => {
    const actor = cloudUser?.email || 'local-owner';
    const nextStatus =
      action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'completed';
    const result = transitionTaskStatus(taskId, nextStatus, {
      approvedBy: actor,
      revisionId: meta.latestRevisionId,
    });
    if (!result.ok) {
      showBanner('error', result.error || 'Could not update task.');
      return;
    }
    reloadLocal();
    showBanner('ok', `Task updated to "${nextStatus}".`);
  };

  const handleDeleteTask = (taskId: string) => {
    const remaining = loadDevTasks().filter((t) => t.id !== taskId);
    saveDevTasks(remaining);
    appendDevAuditLog('task_removed', 'info', `Removed task record ${taskId} locally.`, taskId);
    reloadLocal();
  };

  const tabBtn = (id: DevTab, label: string, Icon: React.ComponentType<{ className?: string }>) => {
    const active = activeTab === id;
    return (
      <button
        type="button"
        onClick={() => setActiveTab(id)}
        className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition ${
          active
            ? 'border border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4]'
            : 'border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
        }`}
      >
        <Icon className="h-3.5 w-3.5" />
        {label}
      </button>
    );
  };

  return (
    <div className="space-y-4 pb-6">
      {/* Header */}
      <div className="nexus-panel flex flex-wrap items-center justify-between gap-3 rounded-[24px] p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[#19E6D4]/40 bg-[#19E6D4]/10 text-[#19E6D4]">
            <Terminal className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-lg font-bold text-white">Developer Mode</h2>
              <span
                className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                  meta.developerModeEnabled
                    ? 'border-[#19E6D4]/40 bg-[#19E6D4]/15 text-[#19E6D4]'
                    : 'border-white/15 bg-white/5 text-slate-400'
                }`}
              >
                {meta.developerModeEnabled ? 'Active' : 'Read-Only'}
              </span>
            </div>
            <p className="text-xs text-[#8995A3]">
              Cloud Continuity · Checkpoints · Safe Prompt Planning · v{meta.appVersion}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
          Close
        </button>
      </div>

      {/* Status banner */}
      {actionBanner && (
        <div
          className={`flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-xs ${
            actionBanner.tone === 'error'
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              : actionBanner.tone === 'warn'
                ? 'border-[#FF9F1C]/40 bg-[#FF9F1C]/10 text-amber-200'
                : actionBanner.tone === 'ok'
                  ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200'
                  : 'border-[#19E6D4]/30 bg-[#19E6D4]/10 text-cyan-100'
          }`}
        >
          <span>{actionBanner.text}</span>
          <button
            type="button"
            onClick={() => setActionBanner(null)}
            className="text-white/60 hover:text-white"
            aria-label="Dismiss message"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2">
        {tabBtn('dashboard', 'Dashboard', Code2)}
        {tabBtn('console', 'Prompt Console', Sparkles)}
        {tabBtn('checkpoints', 'Checkpoints & Restore', History)}
        {tabBtn('security', 'Version & Security', Shield)}
      </div>

      {/* TAB 1: DASHBOARD */}
      {activeTab === 'dashboard' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="nexus-panel rounded-2xl p-3.5">
              <p className="text-[10px] uppercase tracking-wider text-[#8995A3]">Version</p>
              <p className="mt-1 font-mono text-base font-bold text-white">v{meta.appVersion}</p>
              <p className="text-[10px] text-[#8995A3]">schema v{meta.schemaVersion}</p>
            </div>
            <div className="nexus-panel rounded-2xl p-3.5">
              <p className="text-[10px] uppercase tracking-wider text-[#8995A3]">Build Status</p>
              <p className="mt-1 font-mono text-base font-bold capitalize text-[#19E6D4]">
                {meta.buildStatus}
              </p>
              <p className="text-[10px] text-[#8995A3]">APK: CI-only</p>
            </div>
            <div className="nexus-panel rounded-2xl p-3.5">
              <p className="text-[10px] uppercase tracking-wider text-[#8995A3]">Tasks</p>
              <p className="mt-1 font-mono text-base font-bold text-white">
                {progress.completedTasks}/{progress.totalTasks}
              </p>
              <p className="text-[10px] text-[#FF9F1C]">
                {progress.pendingApprovalTasks} awaiting approval
              </p>
            </div>
            <div className="nexus-panel rounded-2xl p-3.5">
              <p className="text-[10px] uppercase tracking-wider text-[#8995A3]">Sync Queue</p>
              <p className="mt-1 font-mono text-base font-bold text-white">{queuedCount}</p>
              <p className="text-[10px] text-[#8995A3]">
                {progress.blockedTasks} blocked
              </p>
            </div>
          </div>

          {/* Cloud Continuity Panel */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {cloudConnState === 'connected' ? (
                  <Cloud className="h-4 w-4 text-[#19E6D4]" />
                ) : (
                  <CloudOff className="h-4 w-4 text-[#FF9F1C]" />
                )}
                <h3 className="font-display text-sm font-bold text-white">
                  Firebase Cloud Continuity
                </h3>
              </div>
              <span className="font-mono text-[10px] text-[#8995A3]">
                {firebaseInfo.projectId} · {cloudConnState}
              </span>
            </div>

            {cloudNote && (
              <p className="text-xs text-[#FF9F1C]">{cloudNote}</p>
            )}

            <div className="grid grid-cols-1 gap-2 text-xs text-slate-300 sm:grid-cols-3">
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <p className="text-[10px] uppercase text-[#8995A3]">Last Backup</p>
                <p className="mt-0.5 font-mono text-white">{formatTime(meta.lastBackupAt)}</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <p className="text-[10px] uppercase text-[#8995A3]">Last Cloud Sync</p>
                <p className="mt-0.5 font-mono text-white">{formatTime(meta.lastSyncAt)}</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                <p className="text-[10px] uppercase text-[#8995A3]">Latest Revision</p>
                <p className="mt-0.5 truncate font-mono text-white">{meta.latestRevisionId}</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              {!cloudUser ? (
                <button
                  type="button"
                  onClick={() => void handleSignInCloud()}
                  className="flex items-center gap-1.5 rounded-xl border border-[#19E6D4]/50 bg-[#19E6D4]/15 px-3.5 py-2 text-xs font-semibold text-[#19E6D4] hover:bg-[#19E6D4]/25"
                >
                  <Cloud className="h-3.5 w-3.5" />
                  Sign in with Google
                </button>
              ) : (
                <>
                  <span className="flex items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {cloudUser.email}
                  </span>
                  <button
                    type="button"
                    disabled={isSyncing}
                    onClick={() => void handleCloudSyncNow(false)}
                    className="flex items-center gap-1.5 rounded-xl border border-[#19E6D4]/40 bg-[#19E6D4]/15 px-3 py-2 text-xs font-semibold text-[#19E6D4] disabled:opacity-50"
                  >
                    <Upload className={`h-3.5 w-3.5 ${isSyncing ? 'animate-pulse' : ''}`} />
                    {isSyncing ? 'Syncing…' : 'Sync Now'}
                  </button>
                  <button
                    type="button"
                    disabled={isSyncing}
                    onClick={() => void handleCreateCheckpoint('manual')}
                    className="flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-white hover:bg-white/10 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Manual Backup
                  </button>
                  <button
                    type="button"
                    disabled={isSyncing}
                    onClick={() => void handlePullAndCheckCloud()}
                    className="flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-medium text-white hover:bg-white/10 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Check Conflicts
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSignOutCloud()}
                    className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-slate-400 hover:text-white"
                  >
                    Sign Out
                  </button>
                </>
              )}
            </div>

            {conflict && conflict.status !== 'in-sync' && (
              <div className="rounded-xl border border-[#FF9F1C]/40 bg-[#FF9F1C]/10 p-3 text-xs text-amber-100">
                <p className="font-semibold">Sync Status: {conflict.status}</p>
                <p className="mt-0.5 opacity-90">{conflict.summary}</p>
                <p className="mt-1 font-mono text-[10px] opacity-80">
                  Local: {conflict.localRevisionId} · Cloud: {conflict.cloudRevisionId || 'none'}
                </p>
              </div>
            )}
          </div>

          {/* Live Repository & Git Snapshot */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitBranch className="h-4 w-4 text-[#19E6D4]" />
                <h3 className="font-display text-sm font-bold text-white">
                  Repository & Stage Snapshot
                </h3>
              </div>
              <div className="flex items-center gap-2">
                {backendMetaError && (
                  <button
                    type="button"
                    onClick={() => openBackendAuthPrompt()}
                    className="rounded-lg border border-[#FF9F1C]/40 bg-[#FF9F1C]/10 px-2.5 py-1 text-[11px] font-semibold text-[#FF9F1C]"
                  >
                    Unlock Backend
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void refreshBackendMeta()}
                  className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingBackend ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
            </div>

            {backendMetaError && (
              <p className="text-xs text-[#FF9F1C]">{backendMetaError}</p>
            )}

            <p className="text-xs text-slate-300">
              <span className="text-[#8995A3]">Stage:</span> {meta.currentStage}
            </p>
            {backendMeta && (
              <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <p className="text-[10px] uppercase text-[#8995A3]">Git Branch / Commit</p>
                  <p className="mt-0.5 font-mono text-white">
                    {backendMeta.git.available
                      ? `${backendMeta.git.branch} @ ${backendMeta.git.commitHash}`
                      : 'Unavailable'}
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <p className="text-[10px] uppercase text-[#8995A3]">Repo Files / Workflows</p>
                  <p className="mt-0.5 font-mono text-white">
                    {backendMeta.repoFileCount} files · {backendMeta.workflows.length} CI
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <p className="text-[10px] uppercase text-[#8995A3]">Dirty Files</p>
                  <p className="mt-0.5 font-mono text-white">
                    {backendMeta.git.dirtyFiles.length}
                  </p>
                </div>
              </div>
            )}
            <p className="text-[11px] text-[#8995A3]">{meta.architectureSummary}</p>
          </div>
        </div>
      )}

      {/* TAB 2: PROMPT CONSOLE */}
      {activeTab === 'console' && (
        <div className="space-y-4">
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#19E6D4]" />
                <h3 className="font-display text-sm font-bold text-white">
                  Natural-Language Development Console
                </h3>
              </div>
              {!meta.developerModeEnabled && (
                <button
                  type="button"
                  onClick={() => handleToggleDevFlag('developerModeEnabled')}
                  className="rounded-lg border border-[#FF9F1C]/40 bg-[#FF9F1C]/15 px-2.5 py-1 text-[11px] font-semibold text-[#FF9F1C]"
                >
                  Enable Developer Mode
                </button>
              )}
            </div>

            <p className="text-[11px] text-[#8995A3]">
              Instructions are treated as untrusted input: scanned for safety, matched against real
              repository files, and held for explicit owner approval. Zero source files are edited
              automatically.
            </p>

            <textarea
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              rows={4}
              maxLength={4000}
              placeholder="Describe a NEXUS feature, bug fix, audit, or checkpoint request..."
              className="w-full rounded-2xl border border-white/10 bg-[#070B12] p-3 text-xs text-white placeholder:text-slate-500 focus:border-[#19E6D4]/50 focus:outline-none"
            />

            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setPromptInput(q)}
                  className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] text-slate-300 hover:border-[#19E6D4]/40 hover:text-white"
                >
                  {q}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] text-[#8995A3]">
                {promptInput.length}/4000 chars
              </span>
              <button
                type="button"
                disabled={isAnalyzing || !promptInput.trim()}
                onClick={() => void handleAnalyzePrompt()}
                className="flex items-center gap-1.5 rounded-xl border border-[#19E6D4]/50 bg-[#19E6D4]/15 px-4 py-2 text-xs font-semibold text-[#19E6D4] hover:bg-[#19E6D4]/25 disabled:opacity-50"
              >
                <Sparkles className={`h-3.5 w-3.5 ${isAnalyzing ? 'animate-spin' : ''}`} />
                {isAnalyzing ? 'Analysing…' : 'Analyse & Plan'}
              </button>
            </div>
          </div>

          {latestAnalysis && (
            <div className="nexus-panel space-y-3 rounded-[24px] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-display text-sm font-bold text-white">
                  {latestAnalysis.title}
                </h4>
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${riskBadgeClass(
                      latestAnalysis.riskLevel
                    )}`}
                  >
                    {latestAnalysis.riskLevel} risk
                  </span>
                  <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-slate-300">
                    {latestAnalysis.analyzerMode}
                  </span>
                </div>
              </div>
              <p className="text-xs text-slate-300">{latestAnalysis.summary}</p>
              <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
                  <p className="text-[10px] font-semibold uppercase text-[#8995A3]">
                    Existing Files ({latestAnalysis.existingFiles.length})
                  </p>
                  <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-[#19E6D4]">
                    {latestAnalysis.existingFiles.length > 0 ? (
                      latestAnalysis.existingFiles.map((f) => <li key={f}>{f}</li>)
                    ) : (
                      <li className="text-slate-500">None matched</li>
                    )}
                  </ul>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
                  <p className="text-[10px] font-semibold uppercase text-[#8995A3]">
                    Risks & Conflicts
                  </p>
                  <ul className="mt-1 space-y-0.5 text-[11px] text-amber-200">
                    {[...latestAnalysis.risks, ...latestAnalysis.potentialConflicts].map((r, i) => (
                      <li key={`${r}-${i}`}>• {r}</li>
                    ))}
                  </ul>
                </div>
              </div>
              {latestAnalysis.patchPreview && (
                <pre className="max-h-48 overflow-auto rounded-xl border border-white/10 bg-[#05080F] p-3 font-mono text-[11px] text-slate-300">
                  {latestAnalysis.patchPreview}
                </pre>
              )}
              {latestTaskId && latestAnalysis.riskLevel !== 'restricted' && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleTaskAction(latestTaskId, 'approve')}
                    className="flex items-center gap-1 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Approve Plan
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTaskAction(latestTaskId, 'reject')}
                    className="flex items-center gap-1 rounded-xl border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Reject
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Task History */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <h3 className="font-display text-sm font-bold text-white">
              Development Task History ({tasks.length})
            </h3>
            {tasks.length === 0 ? (
              <p className="text-xs text-[#8995A3]">No planned instructions recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {tasks.slice(0, 20).map((task) => (
                  <div
                    key={task.id}
                    className="space-y-2 rounded-2xl border border-white/10 bg-white/[0.03] p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-white">{task.title}</p>
                        <p className="mt-0.5 text-[11px] text-[#8995A3]">
                          {task.track} · {formatTime(task.updatedAtIso)}
                          {task.approvedBy ? ` · approved by ${task.approvedBy}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase ${riskBadgeClass(
                            task.riskLevel
                          )}`}
                        >
                          {task.riskLevel}
                        </span>
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${statusBadgeClass(
                            task.status
                          )}`}
                        >
                          {task.status.replace('_', ' ')}
                        </span>
                      </div>
                    </div>
                    {task.requiresReviewAfterUpdate && (
                      <p className="text-[11px] text-[#FF9F1C]">
                        Flagged for review after update (not auto-resumed).
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {task.status === 'awaiting_approval' && task.riskLevel !== 'restricted' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleTaskAction(task.id, 'approve')}
                            className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-200"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleTaskAction(task.id, 'reject')}
                            className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200"
                          >
                            Reject
                          </button>
                        </>
                      )}
                      {task.status === 'approved' && (
                        <button
                          type="button"
                          onClick={() => handleTaskAction(task.id, 'mark_verified')}
                          className="rounded-lg border border-[#19E6D4]/30 bg-[#19E6D4]/10 px-2.5 py-1 text-[11px] text-[#19E6D4]"
                        >
                          Mark Verified
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteTask(task.id)}
                        className="ml-auto text-slate-500 hover:text-rose-300"
                        aria-label="Remove local task record"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: CHECKPOINTS & RESTORE */}
      {activeTab === 'checkpoints' && (
        <div className="space-y-4">
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <h3 className="font-display text-sm font-bold text-white">
              Create Recovery Checkpoint
            </h3>
            <p className="text-[11px] text-[#8995A3]">
              Captures compatible preferences (Core appearance, quality, themes, widgets), Developer
              Mode settings, task summary, and a verification checksum. Secrets are redacted.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={checkpointLabel}
                onChange={(e) => setCheckpointLabel(e.target.value)}
                maxLength={120}
                placeholder="Checkpoint label (optional)"
                className="min-w-[200px] flex-1 rounded-xl border border-white/10 bg-[#070B12] px-3 py-2 text-xs text-white placeholder:text-slate-500"
              />
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => void handleCreateCheckpoint('manual')}
                className="flex items-center gap-1.5 rounded-xl border border-[#19E6D4]/50 bg-[#19E6D4]/15 px-3.5 py-2 text-xs font-semibold text-[#19E6D4] disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                Save Checkpoint
              </button>
              <button
                type="button"
                disabled={isSyncing}
                onClick={() => void handleCreateCheckpoint('pre-update')}
                className="flex items-center gap-1.5 rounded-xl border border-[#FF9F1C]/40 bg-[#FF9F1C]/15 px-3.5 py-2 text-xs font-semibold text-[#FF9F1C] disabled:opacity-50"
              >
                <Shield className="h-3.5 w-3.5" />
                Pre-Update Backup
              </button>
            </div>
          </div>

          {/* Post-Update Continuity Check */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-bold text-white">
                Post-Update Continuity & Restoration
              </h3>
              <button
                type="button"
                onClick={handleRunUpdateCheck}
                className="flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Run Continuity Check
              </button>
            </div>
            {restorationReport ? (
              <div className="space-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs">
                <p className="font-semibold text-white">
                  {restorationReport.detectedUpdate
                    ? `Updated ${restorationReport.previousAppVersion} → ${restorationReport.currentAppVersion}`
                    : `Stable at v${restorationReport.currentAppVersion}`}
                </p>
                <p className="text-[#8995A3]">
                  Schema: {restorationReport.schemaCompatible ? 'compatible' : 'incompatible'} ·
                  Checksum: {restorationReport.checksumVerified ? 'verified' : 'mismatch'} ·
                  Flagged tasks: {restorationReport.pendingTasksFlaggedForReview}
                </p>
                {restorationReport.notes.map((n, i) => (
                  <p key={`${n}-${i}`} className="text-[11px] text-slate-300">
                    • {n}
                  </p>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#8995A3]">
                Run a continuity check to inspect version changes, schema compatibility, and safe
                preference restoration.
              </p>
            )}
          </div>

          {/* Checkpoints List */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <h3 className="font-display text-sm font-bold text-white">
              Saved Checkpoints ({checkpoints.length})
            </h3>
            {checkpoints.length === 0 ? (
              <p className="text-xs text-[#8995A3]">No checkpoints captured yet.</p>
            ) : (
              <div className="space-y-2">
                {checkpoints.map((cp) => {
                  const intact = verifyCheckpointIntegrity(cp);
                  return (
                    <div
                      key={cp.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-white">{cp.label}</span>
                          <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-[#8995A3]">
                            {cp.source}
                          </span>
                          <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                            {cp.reason}
                          </span>
                          {intact ? (
                            <span className="text-[10px] text-emerald-300">checksum ok</span>
                          ) : (
                            <span className="text-[10px] text-rose-300">checksum mismatch</span>
                          )}
                        </div>
                        <p className="mt-0.5 font-mono text-[10px] text-[#8995A3]">
                          v{cp.appVersion} · {cp.revisionId} · {cp.checksum} ·{' '}
                          {formatTime(cp.createdAtIso)}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!intact || !cp.preferencesSnapshot}
                        onClick={() => handleRestoreCheckpoint(cp)}
                        className="flex items-center gap-1 rounded-xl border border-[#19E6D4]/40 bg-[#19E6D4]/10 px-3 py-1.5 text-xs font-semibold text-[#19E6D4] disabled:opacity-40"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Restore Prefs
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: VERSION & SECURITY */}
      {activeTab === 'security' && (
        <div className="space-y-4">
          {/* Developer Mode Security Controls */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-[#FF9F1C]" />
              <h3 className="font-display text-sm font-bold text-white">
                Developer Mode Controls & Safeguards
              </h3>
            </div>
            {(
              [
                {
                  key: 'developerModeEnabled',
                  label: 'Enable Developer Mode',
                  desc: 'Required before creating development plans or approval-gated tasks.',
                },
                {
                  key: 'autoBackupBeforeChanges',
                  label: 'Auto-backup before significant changes',
                  desc: 'Captures a local safety checkpoint before new task plans.',
                },
                {
                  key: 'autoSyncOnCheckpoint',
                  label: 'Auto-sync checkpoints to Firebase',
                  desc: 'Uploads new checkpoints immediately when signed into Google.',
                },
              ] as const
            ).map((item) => (
              <label
                key={item.key}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-3"
              >
                <div>
                  <p className="text-xs font-semibold text-white">{item.label}</p>
                  <p className="text-[11px] text-[#8995A3]">{item.desc}</p>
                </div>
                <input
                  type="checkbox"
                  checked={meta[item.key]}
                  onChange={() => handleToggleDevFlag(item.key)}
                  className="h-4 w-4 accent-[#19E6D4]"
                />
              </label>
            ))}
          </div>

          {/* 5 Update Categories */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-[#19E6D4]" />
              <h3 className="font-display text-sm font-bold text-white">
                Update Management Categories
              </h3>
            </div>
            <div className="space-y-2">
              {updateCategories.map((cat) => (
                <div
                  key={cat.category}
                  className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">{cat.label}</span>
                    <span className="font-mono text-[10px] text-[#19E6D4]">{cat.lastVersion}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#8995A3]">{cat.description}</p>
                  <p className="mt-1 font-mono text-[10px] text-slate-400">
                    {cat.storageLocation} · {cat.autoApplyAllowed ? 'auto-sync safe' : 'manual approval required'}
                  </p>
                </div>
              ))}
            </div>
            <div className="flex items-start gap-2 rounded-xl border border-[#FF9F1C]/30 bg-[#FF9F1C]/10 p-3 text-[11px] text-amber-100">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF9F1C]" />
              <span>
                Android APK compilation is blocked in this cloud environment (no local Java/Android
                SDK). Use GitHub Actions workflows ({backendMeta?.workflows.join(', ') || 'build-android-apk.yml'})
                and Android-authorized installation only.
              </span>
            </div>
          </div>

          {/* Append-only Audit Log */}
          <div className="nexus-panel space-y-3 rounded-[24px] p-5">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-[#19E6D4]" />
              <h3 className="font-display text-sm font-bold text-white">
                Append-Only Security & Action Audit Log ({auditLogs.length})
              </h3>
            </div>
            {auditLogs.length === 0 ? (
              <p className="text-xs text-[#8995A3]">No Developer Mode events recorded yet.</p>
            ) : (
              <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                {auditLogs.slice(0, 40).map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-white/10 bg-[#070B12] px-3 py-2 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-mono font-semibold ${
                          entry.severity === 'critical'
                            ? 'text-rose-300'
                            : entry.severity === 'warn'
                              ? 'text-[#FF9F1C]'
                              : 'text-[#19E6D4]'
                        }`}
                      >
                        {entry.action}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {formatTime(entry.createdAtIso)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-slate-300">{entry.summary}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
