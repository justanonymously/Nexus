import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Layers,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { GeminiModelId, MemoryEntry } from '../core/types';
import {
  cancelAutonomousTask,
  clearAutonomousTasks,
  enqueueAutonomousTask,
  getAutonomousTaskBuckets,
  getLiveOptimizationInsights,
  loadAutonomousTasks,
  pauseAutonomousTask,
  resumeAutonomousTask,
  resolveAutonomousTaskApproval,
  subscribeAutonomousTasks,
} from '../modules/autonomous/autonomousAgentManager';
import type {
  OptimizationInsight,
  PersistentAutonomousTask,
  ReusableSkillRecord,
} from '../modules/autonomous/autonomousTypes';
import { getBackgroundCapabilityStatus } from '../modules/autonomous/backgroundAgentBridge';
import { clearSkills, deleteSkill, loadSkills } from '../modules/autonomous/skillMemoryStore';
import type { TaskPriority } from '../modules/planner/taskPlannerTypes';

interface AutonomousHubPanelProps {
  selectedModel: GeminiModelId;
  serverOnline: boolean;
  memories: MemoryEntry[];
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
}

type BucketTab = 'active' | 'queued' | 'completed' | 'failed';

function badgeForStatus(status: PersistentAutonomousTask['status']): string {
  switch (status) {
    case 'completed':
      return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300';
    case 'failed':
    case 'cancelled':
      return 'border-rose-400/40 bg-rose-500/15 text-rose-300';
    case 'interrupted':
    case 'awaiting_approval':
    case 'paused':
      return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
    case 'running':
      return 'border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4]';
    default:
      return 'border-white/15 bg-white/5 text-slate-300';
  }
}

export const AutonomousHubPanel: React.FC<AutonomousHubPanelProps> = ({
  selectedModel,
  serverOnline,
  memories,
  onLogEvent,
}) => {
  const [tasks, setTasks] = useState<PersistentAutonomousTask[]>(() => loadAutonomousTasks());
  const [skills, setSkills] = useState<ReusableSkillRecord[]>(() => loadSkills());
  const [insights, setInsights] = useState<OptimizationInsight[]>(() => getLiveOptimizationInsights());
  const [bucket, setBucket] = useState<BucketTab>('active');
  const [goalInput, setGoalInput] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [useSkills, setUseSkills] = useState(true);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  const bgStatus = getBackgroundCapabilityStatus();

  useEffect(() => {
    const refreshExtras = () => {
      setSkills(loadSkills());
      setInsights(getLiveOptimizationInsights());
    };
    const unsub = subscribeAutonomousTasks((next) => {
      setTasks(next);
      refreshExtras();
    });
    return unsub;
  }, []);

  const buckets = getAutonomousTaskBuckets();
  const visibleTasks =
    bucket === 'active'
      ? buckets.active
      : bucket === 'queued'
        ? buckets.queued
        : bucket === 'completed'
          ? buckets.completed
          : buckets.failed;

  const handleLaunchWorkflow = (e: React.FormEvent) => {
    e.preventDefault();
    const goal = goalInput.trim();
    if (!goal) return;
    const task = enqueueAutonomousTask({
      goal,
      priority,
      model: selectedModel,
      memories,
      context: { serverOnline },
      useSkillMemory: useSkills,
      useOptimizer: true,
    });
    setGoalInput('');
    setExpandedTaskId(task.id);
    setBucket(task.status === 'queued' ? 'queued' : 'active');
    onLogEvent('info', 'AutonomousManager', `Queued "${goal.slice(0, 60)}" (priority=${priority}).`);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Phase 4.7 Autonomous Workflow Launcher */}
      <form onSubmit={handleLaunchWorkflow} className="nexus-panel flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#19E6D4]">
              Autonomous Multi-Agent Workflows · Phase 4.7
            </p>
            <p className="text-[11px] text-[#8995A3]">
              7 Coordinated Roles · Priority Queue · Checkpoints · Skill Memory · Advisory Optimizer
            </p>
          </div>
          <span className="rounded-lg border border-white/10 bg-black/30 px-2 py-0.5 font-mono text-[9px] text-slate-300">
            {bgStatus.platform === 'android-apk' ? 'ANDROID SHELL' : 'WEB/PWA'} · CHECKPOINT RECOVERY
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value)}
            placeholder='e.g. "Check device diagnostics, search memory for Apollo, and verify outcome"'
            className="min-w-[200px] flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white outline-none focus:border-[#19E6D4]/60"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as TaskPriority)}
            aria-label="Workflow Priority"
            className="rounded-xl border border-white/10 bg-[#0F151D] px-2.5 py-2 text-xs text-slate-200"
          >
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
          </select>
          <button
            type="submit"
            disabled={!goalInput.trim()}
            className="flex items-center gap-1.5 rounded-xl bg-[#19E6D4] px-3.5 py-2 text-xs font-bold text-[#0B0F14] disabled:opacity-45"
          >
            <Play className="h-3.5 w-3.5" />
            Launch Workflow
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#8995A3]">
          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={useSkills}
              onChange={(e) => setUseSkills(e.target.checked)}
              className="accent-[#19E6D4]"
            />
            Reuse verified Skill Memory when eligible (security & approval checks preserved)
          </label>
          <span>{bgStatus.osRestrictionsSummary}</span>
        </div>
      </form>

      {/* Task Buckets */}
      <div className="nexus-panel flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'active', label: `Active (${buckets.active.length})` },
                { id: 'queued', label: `Queued (${buckets.queued.length})` },
                { id: 'completed', label: `Completed (${buckets.completed.length})` },
                { id: 'failed', label: `Failed / Interrupted (${buckets.failed.length})` },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setBucket(item.id)}
                className={`rounded-lg border px-2.5 py-1 font-mono text-[10px] font-semibold transition-colors ${
                  bucket === item.id
                    ? 'border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4]'
                    : 'border-white/10 bg-black/25 text-[#8995A3] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          {tasks.length > 0 && (
            <button
              type="button"
              onClick={() => clearAutonomousTasks()}
              className="text-[11px] text-rose-300 hover:underline"
            >
              Clear Workflows
            </button>
          )}
        </div>

        {visibleTasks.length === 0 ? (
          <p className="text-xs text-[#8995A3]">No {bucket} autonomous workflows right now.</p>
        ) : (
          visibleTasks.slice(0, 8).map((task) => {
            const expanded = expandedTaskId === task.id;
            const nodeList = Object.values(task.nodeRecords);
            return (
              <div key={task.id} className="rounded-xl border border-white/10 bg-black/25 p-3 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${badgeForStatus(task.status)}`}>
                        {task.status}
                      </span>
                      <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 font-mono text-[9px] uppercase text-slate-300">
                        {task.priority}
                      </span>
                      {task.sourceSkillId && (
                        <span className="rounded border border-emerald-400/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                          SKILL REUSE
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-[#8995A3]">
                        {task.progressPct}% · {task.checkpoints.length} checkpoint(s)
                      </span>
                    </div>
                    <p className="mt-1 text-xs font-semibold text-white">{task.goal}</p>
                    {task.errorSummary && (
                      <p className="mt-0.5 text-[10px] text-rose-300">{task.errorSummary}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {task.status === 'running' && (
                      <button
                        type="button"
                        onClick={() => pauseAutonomousTask(task.id)}
                        title="Pause task"
                        className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-amber-200 hover:bg-white/10"
                      >
                        <Pause className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {(task.status === 'paused' || task.status === 'interrupted') && (
                      <button
                        type="button"
                        onClick={() => resumeAutonomousTask(task.id)}
                        title="Resume from checkpoint"
                        className="rounded-lg border border-[#19E6D4]/40 bg-[#19E6D4]/15 p-1.5 text-[#19E6D4] hover:bg-[#19E6D4]/25"
                      >
                        {task.status === 'interrupted' ? (
                          <RefreshCw className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                    {(task.status === 'queued' ||
                      task.status === 'running' ||
                      task.status === 'paused' ||
                      task.status === 'awaiting_approval' ||
                      task.status === 'interrupted') && (
                      <button
                        type="button"
                        onClick={() => cancelAutonomousTask(task.id)}
                        title="Cancel task"
                        className="rounded-lg border border-rose-400/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setExpandedTaskId(expanded ? null : task.id)}
                      className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] text-slate-300 hover:text-white"
                    >
                      {expanded ? 'Hide' : 'Details'}
                    </button>
                  </div>
                </div>

                {/* Progress bar */}
                <progress
                  value={task.progressPct}
                  max={100}
                  aria-label={`Progress ${task.progressPct}%`}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-white/10 accent-[#19E6D4]"
                />

                {/* Pending Approval Gate */}
                {task.status === 'awaiting_approval' && task.pendingApprovalNodeId && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/40 bg-amber-500/15 p-2.5 text-[11px] text-amber-100">
                    <div className="flex items-center gap-1.5">
                      <ShieldAlert className="h-4 w-4 text-amber-300 shrink-0" />
                      <span>{task.pendingApprovalReason}</span>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          resolveAutonomousTaskApproval(task.id, task.pendingApprovalNodeId!, true)
                        }
                        className="rounded-lg bg-emerald-500 px-2.5 py-1 text-[10px] font-bold text-[#0B0F14]"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          resolveAutonomousTaskApproval(task.id, task.pendingApprovalNodeId!, false)
                        }
                        className="rounded-lg border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-[10px] font-bold text-rose-200"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                )}

                {expanded && (
                  <div className="space-y-2.5 border-t border-white/10 pt-2.5 text-[10px]">
                    {/* Workflow Nodes & Evidence */}
                    <div>
                      <p className="font-mono uppercase tracking-wider text-[#8995A3] mb-1">
                        Workflow Nodes ({nodeList.length}) · Verification: {task.verificationPassed ? 'PASSED' : 'UNVERIFIED'} ({Math.round(task.verificationConfidence * 100)}%)
                      </p>
                      <div className="space-y-1">
                        {nodeList.map((n) => (
                          <div key={n.nodeId} className="rounded-lg border border-white/10 bg-black/30 p-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-slate-200 font-medium truncate">
                                <span className="font-mono text-[#19E6D4]">[{n.assignedRole}]</span> {n.label}
                              </span>
                              <span className="font-mono text-[9px] text-slate-300 shrink-0">
                                {n.status}{n.attempts > 1 ? ` (${n.attempts}x)` : ''}
                              </span>
                            </div>
                            {n.outputSummary && (
                              <p className="mt-0.5 text-[10px] text-emerald-300/90">Evidence: {n.outputSummary}</p>
                            )}
                            {n.errorMessage && (
                              <p className="mt-0.5 text-[10px] text-rose-300">{n.errorMessage}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Inter-Agent Activity Messages */}
                    {task.blackboard.messages.length > 0 && (
                      <div>
                        <p className="font-mono uppercase tracking-wider text-[#8995A3] mb-1">
                          Agent Activity ({task.blackboard.messages.length})
                        </p>
                        <div className="max-h-36 overflow-y-auto space-y-1">
                          {task.blackboard.messages.slice(-10).map((m) => (
                            <div key={m.id} className="flex items-start gap-1.5 text-[10px] text-slate-300">
                              <span className="font-mono text-[#FF9F1C] shrink-0">
                                {m.fromRole}→{m.toRole}:
                              </span>
                              <span>{m.summary}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Verified Skill Memory & Adaptive Optimizer */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="nexus-panel flex flex-col gap-2 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-[#19E6D4]" />
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">
                Verified Skill Memory ({skills.length})
              </p>
            </div>
            {skills.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearSkills();
                  setSkills([]);
                }}
                className="text-[10px] text-rose-300 hover:underline"
              >
                Clear
              </button>
            )}
          </div>
          {skills.length === 0 ? (
            <p className="text-[11px] text-[#8995A3]">
              Completed, verified workflows automatically save here for safe low-overhead reuse.
            </p>
          ) : (
            skills.slice(0, 5).map((s) => (
              <div key={s.id} className="rounded-xl border border-white/10 bg-black/25 p-2.5 text-[10px]">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-semibold text-white">{s.name}</span>
                  <button
                    type="button"
                    onClick={() => setSkills(deleteSkill(s.id))}
                    className="text-[#8995A3] hover:text-rose-300"
                    title="Delete skill"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
                <p className="text-[#8995A3] mt-0.5">{s.description}</p>
                <div className="mt-1 flex flex-wrap gap-2 font-mono text-[9px] text-emerald-300">
                  <span className="flex items-center gap-0.5">
                    <CheckCircle2 className="h-2.5 w-2.5" /> {s.metrics.successCount} OK / {s.metrics.failureCount} fail
                  </span>
                  <span>~{s.metrics.avgDurationMs}ms</span>
                  <span>Tools: {s.requiredCapabilities.join(', ')}</span>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="nexus-panel flex flex-col gap-2 p-4">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-[#FF9F1C]" />
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">
              Adaptive Optimizer Insights ({insights.length})
            </p>
          </div>
          <p className="text-[10px] text-[#8995A3]">
            Advisory suggestions only — never alters security policies, permissions, or source code.
          </p>
          {insights.length === 0 ? (
            <p className="text-[11px] text-[#8995A3]">
              Run workflows to gather latency, failure, and parallel reordering insights.
            </p>
          ) : (
            insights.slice(0, 5).map((ins) => (
              <div key={ins.id} className="rounded-xl border border-white/10 bg-black/25 p-2.5 text-[10px]">
                <div className="flex items-center gap-1.5">
                  <Cpu className="h-3 w-3 text-[#FF9F1C]" />
                  <span className="font-semibold text-white">{ins.title}</span>
                </div>
                <p className="mt-0.5 text-slate-300">{ins.detail}</p>
                <p className="mt-0.5 text-[#19E6D4]">{ins.suggestion}</p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
