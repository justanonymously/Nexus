import React, { useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Cpu,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  generateEvolutionProposal,
  INITIAL_AGENTS,
  loadEvolutionHistory,
  loadTasks,
  saveEvolutionHistory,
  saveTasks,
  type AgentDescriptor,
  type EvolutionRecord,
  type NexusTaskRecord,
  type TaskStatus,
} from '../modules/agents/orchestrator';
import {
  loadModelMetrics,
  loadRoutingRules,
  saveRoutingRule,
  type ModelRoutingRule,
} from '../modules/ai/modelManager';
import {
  loadTrustRules,
  resetTrustRules,
  saveTrustRuleLevel,
  type TrustCapabilityRule,
  type TrustLevel,
} from '../modules/safety/safetyGuardrails';
import type { GeminiModelId, MemoryEntry } from '../core/types';
import { recordTimelineEvent } from '../modules/timeline/timelineStore';
import { TimelineView } from './TimelineView';
import { DeviceIntelligenceView } from './DeviceIntelligenceView';
import { ModelRouterPanel } from './ModelRouterPanel';
import { AutonomousHubPanel } from './AutonomousHubPanel';
import { TaskPlanPanel } from './TaskPlanPanel';
import {
  applyRevisedPlanToStore,
  clearTaskPlans,
  getDefaultPlannerContext,
  loadTaskPlans,
  saveTaskPlans,
  setActiveTaskPlanId,
} from '../modules/planner/taskPlannerService';
import type { TaskPlan } from '../modules/planner/taskPlannerTypes';
import {
  cancelExecution,
  getLatestRunForPlan,
  loadExecutionRuns,
  pauseExecution,
  resolveStepApproval,
  resumeExecution,
  startPlanExecution,
  subscribeExecutionRuns,
} from '../modules/planner/agentExecutionService';
import type { ExecutionRunSnapshot } from '../modules/planner/executionTypes';
import {
  buildIntegratedTaskPlan,
  buildTaskContextIntelligence,
  cancelOrchestratedTask,
  clearOrchestratedTasks,
  executeUnifiedGoal,
  listOrchestratedTasks,
  pauseOrchestratedTask,
  resumeOrchestratedTask,
  subscribeOrchestratedTasks,
  type OrchestratedTaskSnapshot,
  type OrchestratedTaskStatus,
} from '../modules/nmai/nexusOrchestrator';

interface ControlHubViewProps {
  selectedModel: GeminiModelId;
  serverOnline: boolean;
  memoryContext: string[];
  memories?: MemoryEntry[];
  onClose: () => void;
  onLogEvent: (level: 'info' | 'warn' | 'error', source: string, msg: string) => void;
  onPlanUpdated?: (plan: TaskPlan | null) => void;
}

type HubTab = 'agents' | 'device' | 'timeline' | 'evolution' | 'trust' | 'models';

const FEATURE_STATUS_MATRIX: { feature: string; status: string; note: string }[] = [
  { feature: 'Visual & Multimodal Intelligence (P5.0)', status: 'IMPLEMENTED (DEVICE CHECK PENDING)', note: '5 analysis modes (Scene, OCR English/Hindi, Screenshot, Multi-Image Comparison, Q&A), native Photo Picker/Document Picker with scoped URIs, camera stream & torch control, untrusted prompt injection defense & credential redaction, Visual Memory Vault integration without duplicate DB.' },
  { feature: 'Advanced Voice Intelligence (P4.9)', status: 'IMPLEMENTED (DEVICE CHECK PENDING)', note: 'Native Android SpeechRecognizer + Web Speech fallback, English/Hinglish/Hindi support, interruptible TTS controls, AudioFocus & Voice Console UI.' },
  { feature: 'Deep Native Android Integration (P4.8)', status: 'IMPLEMENTED (DEVICE CHECK PENDING)', note: 'Typed native bridge v2, capability discovery, redacted Accessibility & NotificationListener, WorkManager checkpoints, lifecycle/system events & APK checklist.' },
  { feature: 'Autonomous Multi-Agent Architecture (P4.7)', status: 'IMPLEMENTED AND TESTED', note: '7 coordinated roles, persistent concurrent task queue, DAG workflows, verified Skill Memory, Adaptive Optimizer & checkpoint recovery.' },
  { feature: 'Unified Intelligence & Reasoning Core (P4.6)', status: 'IMPLEMENTED AND TESTED', note: '10-stage adaptive orchestrator, 6 modular roles (Planner, Researcher, Executor, Verifier, Recovery, Summarizer), verification & safety gates.' },
  { feature: 'Memory Intelligence Engine (P4.5)', status: 'IMPLEMENTED AND TESTED', note: '8-layer v2 schema, migration, privacy filter, semantic/graph retrieval, conflict resolution, Knowledge Graph & backups.' },
  { feature: 'Automatic Model Router (P4.4)', status: 'IMPLEMENTED AND TESTED', note: '9-category classifier, capability matching, fallback, retries, circuit breaker, dedup, telemetry & overrides.' },
  { feature: 'Multi-Model Infrastructure (P4.3)', status: 'IMPLEMENTED AND TESTED', note: 'ModelRegistry, ProviderManager, GeminiProvider, OpenAI-compatible adapter (Groq verified) & health probes.' },
  { feature: 'Persistent Conversation & Transcript (2.1 P4.2.1)', status: 'IMPLEMENTED AND TESTED', note: 'IndexedDB (+localStorage fallback), redaction, dedup, short-reply resolver, live SSE streaming & recovery.' },
  { feature: 'Controlled Execution Engine (2.1 P4.2)', status: 'IMPLEMENTED AND TESTED', note: 'DAG parallel runner, 18-tool catalog, retries, timeouts, Pause/Resume/Cancel, approvals, recovery & Timeline.' },
  { feature: 'Intelligent Task Planner (2.1 P4.1)', status: 'IMPLEMENTED AND TESTED', note: 'Plan-only analyzer, DAG wave ordering, priority/deadlines, validation, revised plans & Timeline sync.' },
  { feature: 'Device Intelligence Center (2.1 P3)', status: 'IMPLEMENTED (APK DEVICE CHECK PENDING)', note: 'Real Kotlin + Web provider, 5-state permissions, latency, alerts & Timeline sync. No fake metrics.' },
  { feature: 'Activity & Intelligence Timeline (2.1 P1)', status: 'IMPLEMENTED AND TESTED', note: 'Persistent redacted timeline wired to commands, AI, agents, tools, memory, reminders, errors & trust.' },
  { feature: 'NEXUS 2.1 Phase 2 Interfaces', status: 'MOSTLY IMPLEMENTED', note: 'Device Intelligence, Multi-Model & Knowledge Graph ready; Visual Automation contract prepared.' },
  { feature: 'Trust Policy Enforcement (L1 / L2 / L3)', status: 'IMPLEMENTED AND TESTED', note: 'evaluateTrustDecision() enforced directly in App.tsx command pipeline.' },
  { feature: 'Memory Contradiction & Duplicate Fix', status: 'IMPLEMENTED AND TESTED', note: 'Opposing negations/antonyms checked before merge; separate records preserved.' },
  { feature: 'Genuine Task Execution & Honest Verification', status: 'IMPLEMENTED AND TESTED', note: 'Unified NMAI Stages 1–10 orchestrator runs real tools with 5-state verification truthfulness (verified, unconfirmed, dispatched, executed, failed) and zero simulated execution.' },
  { feature: 'Dashboard Widget Customization', status: 'IMPLEMENTED AND TESTED', note: 'HomeView reads visibility, order, and sizing live from settings.dashboardWidgets.' },
  { feature: 'Model Routing & Quiet Hours', status: 'IMPLEMENTED AND TESTED', note: 'Routing rules with fallback wired to API calls; quiet hours suppress proactive alerts only.' },
  { feature: 'Repo-Aware Evolution Center', status: 'IMPLEMENTED AND TESTED', note: 'Scans real workspace file tree; separates verified existingFiles vs proposedNewFiles.' },
  { feature: 'Android Accessibility / Overlay / Notifications', status: 'IMPLEMENTED BUT NOT DEVICE-TESTED', note: 'Kotlin services present; requires signed APK compile via GitHub Actions & device grants.' },
  { feature: 'Native WebView Speech Recognition', status: 'IMPLEMENTED VIA KOTLIN BRIDGE (DEVICE CHECK PENDING)', note: 'Uses native Android SpeechRecognizer + AudioFocus via NexusNative bridge with Web Speech & text-input fallback.' },
];

function badgeClassForStatus(status: TaskStatus): string {
  switch (status) {
    case 'COMPLETED':
      return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300';
    case 'FAILED':
    case 'CANCELLED':
      return 'border-rose-400/40 bg-rose-500/15 text-rose-300';
    case 'SIMULATED':
      return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
    case 'RUNNING':
    case 'VERIFYING':
      return 'border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4]';
    default:
      return 'border-white/15 bg-white/5 text-slate-300';
  }
}

function badgeClassForOrchestratedStatus(status: OrchestratedTaskStatus): string {
  switch (status) {
    case 'completed_verified':
      return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300';
    case 'completed_with_unconfirmed':
    case 'awaiting_approval':
    case 'paused':
    case 'needs_clarification':
      return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
    case 'failed':
    case 'blocked':
    case 'cancelled':
      return 'border-rose-400/40 bg-rose-500/15 text-rose-300';
    case 'running':
    case 'planning':
      return 'border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4]';
    default:
      return 'border-white/15 bg-white/5 text-slate-300';
  }
}

export const ControlHubView: React.FC<ControlHubViewProps> = ({
  selectedModel,
  serverOnline,
  memoryContext,
  memories = [],
  onClose,
  onLogEvent,
  onPlanUpdated,
}) => {
  const [tab, setTab] = useState<HubTab>('agents');
  const [agents, setAgents] = useState<AgentDescriptor[]>(INITIAL_AGENTS);
  const [tasks, setTasks] = useState<NexusTaskRecord[]>(() => loadTasks());
  const [orchestratedTasks, setOrchestratedTasks] = useState<OrchestratedTaskSnapshot[]>(() =>
    listOrchestratedTasks()
  );
  const [pendingStepApproval, setPendingStepApproval] = useState<{
    label: string;
    rationale: string;
    tool: string;
    resolve: (approved: boolean) => void;
  } | null>(null);
  const [taskPlans, setTaskPlans] = useState<TaskPlan[]>(() => loadTaskPlans());
  const [executionRuns, setExecutionRuns] = useState<ExecutionRunSnapshot[]>(() => loadExecutionRuns());
  const [goalInput, setGoalInput] = useState('');
  const [isPlanning, setIsPlanning] = useState(false);

  React.useEffect(() => {
    const unsubRuns = subscribeExecutionRuns((runs) => setExecutionRuns(runs));
    const unsubOrch = subscribeOrchestratedTasks((list) => setOrchestratedTasks(list));
    return () => {
      unsubRuns();
      unsubOrch();
    };
  }, []);

  const [evoPrompt, setEvoPrompt] = useState('');
  const [evoBusy, setEvoBusy] = useState(false);
  const [evoHistory, setEvoHistory] = useState<EvolutionRecord[]>(() => loadEvolutionHistory());
  const [evoError, setEvoError] = useState<string | null>(null);

  const [trustRules, setTrustRules] = useState<TrustCapabilityRule[]>(() => loadTrustRules());
  const [routingRules, setRoutingRules] = useState<ModelRoutingRule[]>(() => loadRoutingRules());
  const [metrics] = useState(() => loadModelMetrics());

  const handleGeneratePlanOnly = async () => {
    const request = goalInput.trim();
    if (!request || isPlanning) return;
    setIsPlanning(true);
    try {
      const plannerContext = {
        ...getDefaultPlannerContext({ serverOnline }),
        memoryHints: memoryContext,
      };
      const integrated = buildIntegratedTaskPlan({
        request,
        plannerContext,
        memories,
        shareMemoryWithAI: true,
      });
      const existing = loadTaskPlans().filter((p) => p.id !== integrated.taskPlan.id);
      const nextPlans = [integrated.taskPlan, ...existing];
      saveTaskPlans(nextPlans);
      setActiveTaskPlanId(integrated.taskPlan.id);
      setTaskPlans(loadTaskPlans());
      onPlanUpdated?.(integrated.taskPlan);
      setGoalInput('');
      onLogEvent(
        integrated.taskPlan.validation.valid ? 'info' : 'warn',
        'NMAI-Orchestrator',
        `Plan generated (${integrated.taskPlan.steps.length} steps, ${integrated.matchedVerifiedSkillIds.length} verified skills, ${integrated.taskPlan.validation.status}, plan-only).`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate plan.';
      onLogEvent('error', 'TaskPlanner', msg);
    } finally {
      setIsPlanning(false);
    }
  };

  const handleApplyRevisedPlan = (planId: string) => {
    const promoted = applyRevisedPlanToStore(planId);
    if (!promoted) return;
    const updated = loadTaskPlans();
    setTaskPlans(updated);
    onPlanUpdated?.(promoted);
    onLogEvent('info', 'TaskPlanner', `Applied revised plan (${promoted.steps.length} steps, plan-only).`);
  };

  const handleClearPlans = () => {
    clearTaskPlans();
    setTaskPlans([]);
    onPlanUpdated?.(null);
  };

  const handleStartPlanRun = async (plan: TaskPlan) => {
    const prior = getLatestRunForPlan(plan.id);
    try {
      const plannerContext = getDefaultPlannerContext({ serverOnline });
      const contextPkg = buildTaskContextIntelligence({
        query: plan.summary,
        memories,
        shareMemoryWithAI: true,
        plannerContext,
        limit: 6,
      });
      const result = await startPlanExecution(plan, {
        model: selectedModel,
        memories,
        context: {
          ...plannerContext,
          memoryHints: contextPkg.promptLines.length > 0 ? contextPkg.promptLines : memoryContext,
        },
        alreadyCompletedSignatures:
          prior?.status === 'interrupted' ? prior.completedSignatures : undefined,
      });
      onLogEvent(
        result.status === 'completed' ? 'info' : 'warn',
        'ExecutionEngine',
        `Plan run finished: ${result.status} (${result.completedCount}/${result.totalSteps} verified).`
      );
    } catch (err) {
      onLogEvent(
        'error',
        'ExecutionEngine',
        err instanceof Error ? err.message : 'Execution failed to start.'
      );
    }
  };

  const handleRunOrchestratedGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    const goal = goalInput.trim();
    if (!goal || isPlanning) return;

    setIsPlanning(true);
    setGoalInput('');
    setAgents((prev) =>
      prev.map((a) =>
        a.id === 'orchestrator' || a.id === 'planning'
          ? { ...a, status: 'working', lastActivity: goal.slice(0, 60) }
          : a
      )
    );

    try {
      const plannerContext = {
        ...getDefaultPlannerContext({ serverOnline }),
        memoryHints: memoryContext,
      };
      const { task } = await executeUnifiedGoal({
        requestText: goal,
        source: 'text',
        plannerContext,
        memories,
        shareMemoryWithAI: true,
        model: selectedModel,
        approvalHandler: (subTask, decision) =>
          new Promise<boolean>((resolve) => {
            setPendingStepApproval({
              label: subTask.label,
              rationale:
                decision.reason ||
                'Explicit owner confirmation required before invoking this capability.',
              tool: subTask.requiredTool,
              resolve: (approved) => {
                setPendingStepApproval(null);
                resolve(approved);
              },
            });
          }),
      });

      if (task.plan) {
        onPlanUpdated?.(task.plan);
      }

      const verifiedOk = task.status === 'completed_verified';
      setAgents((prev) =>
        prev.map((a) => {
          if (a.id === 'orchestrator' || a.id === 'planning' || a.id === 'verification') {
            return {
              ...a,
              status: task.status === 'failed' || task.status === 'blocked' ? 'error' : 'idle',
              completedRuns: a.completedRuns + (verifiedOk ? 1 : 0),
              failedRuns: a.failedRuns + (task.status === 'failed' ? 1 : 0),
              lastActivity: `${task.status}: ${task.summary.slice(0, 50)}`,
            };
          }
          return a;
        })
      );

      recordTimelineEvent({
        category: 'agent',
        status: verifiedOk ? 'success' : task.status === 'cancelled' ? 'cancelled' : 'failure',
        title: `NMAI Orchestrator (${task.status})`,
        summary: `${task.summary} (${task.verifiedCount}/${task.totalSteps} verified, ${task.unconfirmedCount} unconfirmed)`,
        source: 'ControlHub',
        metadata: {
          taskId: task.taskId,
          verifiedCount: task.verifiedCount,
          unconfirmedCount: task.unconfirmedCount,
          failedCount: task.failedCount,
        },
      });
      onLogEvent(
        verifiedOk ? 'info' : 'warn',
        'NMAI-Orchestrator',
        `Task "${goal}" finished with status ${task.status} (${task.verifiedCount}/${task.totalSteps} verified).`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Orchestration failed.';
      setAgents((prev) =>
        prev.map((a) =>
          a.id === 'orchestrator' ? { ...a, status: 'error', failedRuns: a.failedRuns + 1, lastActivity: msg } : a
        )
      );
      onLogEvent('error', 'NMAI-Orchestrator', msg);
    } finally {
      setIsPlanning(false);
    }
  };

  const handleCancelOrchestratedTask = (taskId: string) => {
    cancelOrchestratedTask(taskId);
    recordTimelineEvent({
      category: 'agent',
      status: 'cancelled',
      title: 'Orchestrated task cancelled',
      summary: `Cancelled NMAI task ${taskId}`,
      source: 'ControlHub',
      metadata: { taskId },
    });
  };

  const handleGenerateEvolution = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = evoPrompt.trim();
    if (!prompt || evoBusy) return;
    setEvoBusy(true);
    setEvoError(null);
    try {
      const proposal = await generateEvolutionProposal({ prompt, model: selectedModel });
      const next = [proposal, ...evoHistory].slice(0, 20);
      setEvoHistory(next);
      saveEvolutionHistory(next);
      setEvoPrompt('');
      onLogEvent('info', 'Evolution', `Generated ${proposal.track} proposal (${proposal.existingFiles.length} verified existing files).`);
    } catch (err) {
      setEvoError(err instanceof Error ? err.message : 'Evolution analyzer failed.');
    } finally {
      setEvoBusy(false);
    }
  };

  const handleChangeTrust = (ruleId: string, level: TrustLevel) => {
    setTrustRules(saveTrustRuleLevel(ruleId, level));
  };

  const handleChangeRouting = (taskType: ModelRoutingRule['taskType'], model: GeminiModelId) => {
    setRoutingRules(saveRoutingRule(taskType, model));
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 pb-28 text-white">
      <div className="nexus-panel flex items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 hover:text-white"
            aria-label="Back"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <h2 className="font-display text-base font-bold">NEXUS 2.1 Control Center</h2>
            <p className="text-[11px] text-[#8995A3]">Agents · Device · Timeline · Evolution · Trust · Models</p>
          </div>
        </div>
        <span className={`rounded-xl border px-2.5 py-1 font-mono text-[10px] font-bold ${serverOnline ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300' : 'border-amber-400/35 bg-amber-500/10 text-amber-300'}`}>
          {serverOnline ? 'AI ONLINE' : 'LOCAL MODE'}
        </span>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-6 gap-1 rounded-2xl border border-white/10 bg-black/30 p-1.5">
        {[
          { id: 'agents' as const, label: 'Agents', icon: Bot },
          { id: 'device' as const, label: 'Device', icon: Smartphone },
          { id: 'timeline' as const, label: 'Timeline', icon: Activity },
          { id: 'evolution' as const, label: 'Evolution', icon: Sparkles },
          { id: 'trust' as const, label: 'Trust', icon: ShieldCheck },
          { id: 'models' as const, label: 'Models', icon: Cpu },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl py-2 text-[9px] font-semibold ${
                active ? 'border border-[#19E6D4]/40 bg-[#19E6D4]/15 text-[#19E6D4]' : 'border border-transparent text-[#8995A3] hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* DEVICE INTELLIGENCE CENTER */}
      {tab === 'device' && <DeviceIntelligenceView />}

      {/* ACTIVITY & INTELLIGENCE TIMELINE */}
      {tab === 'timeline' && <TimelineView />}

      {/* AGENTS & TASK MANAGER */}
      {tab === 'agents' && (
        <div className="flex flex-col gap-4">
          <AutonomousHubPanel
            selectedModel={selectedModel}
            serverOnline={serverOnline}
            memories={memories}
            onLogEvent={onLogEvent}
          />
          <form onSubmit={handleRunOrchestratedGoal} className="nexus-panel flex flex-col gap-2.5 p-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Intelligent Task Planner & Orchestrator</p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={goalInput}
                onChange={(e) => setGoalInput(e.target.value)}
                placeholder='e.g. "Before 6pm, check battery, open YouTube lo-fi & remind me to take a break"'
                className="min-w-[180px] flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white outline-none focus:border-[#19E6D4]/60"
              />
              <button
                type="button"
                onClick={() => void handleGeneratePlanOnly()}
                disabled={isPlanning || !goalInput.trim()}
                className="flex items-center gap-1.5 rounded-xl border border-[#19E6D4]/50 bg-[#19E6D4]/15 px-3 py-2 text-xs font-bold text-[#19E6D4] disabled:opacity-50"
              >
                {isPlanning ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Plan Only
              </button>
              <button
                type="submit"
                disabled={isPlanning}
                className="flex items-center gap-1.5 rounded-xl bg-[#19E6D4] px-3.5 py-2 text-xs font-bold text-[#0B0F14] disabled:opacity-50"
              >
                {isPlanning ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                Run
              </button>
            </div>
          </form>

          {taskPlans.length > 0 && (
            <div className="nexus-panel flex flex-col gap-2.5 p-4">
              <div className="flex items-center justify-between">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">
                  Intelligent Plans ({taskPlans.length}) · Phase 4.1
                </p>
                <button
                  type="button"
                  onClick={handleClearPlans}
                  className="text-[11px] text-rose-300 hover:underline"
                >
                  Clear Plans
                </button>
              </div>
              {taskPlans.slice(0, 4).map((p) => {
                const run = executionRuns.find((r) => r.planId === p.id) ?? null;
                return (
                  <TaskPlanPanel
                    key={p.id}
                    plan={p}
                    executionRun={run}
                    onApplyRevised={handleApplyRevisedPlan}
                    onStartExecution={(plan) => void handleStartPlanRun(plan)}
                    onPauseExecution={(runId) => pauseExecution(runId)}
                    onResumeExecution={(runId) => resumeExecution(runId)}
                    onCancelExecution={(runId) => cancelExecution(runId)}
                    onApproveStep={(runId, stepId) => resolveStepApproval(runId, stepId, true)}
                    onRejectStep={(runId, stepId) => resolveStepApproval(runId, stepId, false)}
                  />
                );
              })}
            </div>
          )}

          {pendingStepApproval && (
            <div className="nexus-panel flex flex-col gap-2.5 border border-amber-400/40 bg-amber-500/10 p-4">
              <div className="flex items-center gap-2 text-amber-200">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <p className="text-xs font-bold">Owner Approval Required: {pendingStepApproval.label}</p>
              </div>
              <p className="text-[11px] text-slate-200">{pendingStepApproval.rationale}</p>
              <p className="font-mono text-[10px] text-amber-300">Tool: {pendingStepApproval.tool}</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => pendingStepApproval.resolve(true)}
                  className="flex items-center gap-1 rounded-xl bg-emerald-400 px-3 py-1.5 text-xs font-bold text-[#0B0F14]"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve Step
                </button>
                <button
                  type="button"
                  onClick={() => pendingStepApproval.resolve(false)}
                  className="rounded-xl border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200"
                >
                  Reject
                </button>
              </div>
            </div>
          )}

          <div className="nexus-panel flex flex-col gap-2 p-4">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">
                NMAI Orchestrated Runs ({orchestratedTasks.length})
              </p>
              {(orchestratedTasks.length > 0 || tasks.length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    clearOrchestratedTasks();
                    setTasks([]);
                    saveTasks([]);
                  }}
                  className="text-[11px] text-rose-300 hover:underline"
                >
                  Clear History
                </button>
              )}
            </div>
            {orchestratedTasks.length === 0 && tasks.length === 0 ? (
              <p className="text-xs text-[#8995A3]">No orchestrated tasks recorded yet.</p>
            ) : (
              <>
                {orchestratedTasks.slice(0, 6).map((t) => {
                  const isActive = t.status === 'running' || t.status === 'planning' || t.status === 'paused' || t.status === 'awaiting_approval';
                  return (
                    <div key={t.taskId} className="rounded-xl border border-white/10 bg-black/25 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">{t.requestText}</p>
                          <p className="text-[10px] text-[#8995A3]">{t.summary}</p>
                          <p className="mt-1 font-mono text-[9px] text-slate-400">
                            Verified: {t.verifiedCount}/{t.totalSteps} · Unconfirmed: {t.unconfirmedCount} · Failed: {t.failedCount}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className={`rounded-lg border px-2 py-0.5 font-mono text-[9px] font-bold ${badgeClassForOrchestratedStatus(t.status)}`}>
                            {t.status}
                          </span>
                          {t.status === 'running' && (
                            <button type="button" onClick={() => pauseOrchestratedTask(t.taskId)} aria-label="Pause task" className="text-amber-300">
                              <Pause className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {t.status === 'paused' && (
                            <button type="button" onClick={() => resumeOrchestratedTask(t.taskId)} aria-label="Resume task" className="text-emerald-300">
                              <Play className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {isActive && (
                            <button type="button" onClick={() => handleCancelOrchestratedTask(t.taskId)} aria-label="Cancel task" className="text-rose-300">
                              <XCircle className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {tasks.slice(0, 4).map((t) => (
                  <div key={t.id} className="rounded-xl border border-white/10 bg-black/20 p-3 opacity-80">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">{t.goal}</p>
                        <p className="text-[10px] text-[#8995A3]">{t.resultSummary || t.errorMessage}</p>
                      </div>
                      <span className={`rounded-lg border px-2 py-0.5 font-mono text-[9px] font-bold ${badgeClassForStatus(t.status)}`}>
                        {t.status}
                      </span>
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>

          <div className="nexus-panel flex flex-col gap-2 p-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Specialized Agents Roster (10)</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {agents.map((a) => (
                <div key={a.id} className="rounded-xl border border-white/10 bg-black/25 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">{a.name}</span>
                    <span className={`font-mono text-[9px] uppercase ${a.status === 'working' ? 'text-[#FF9F1C]' : a.status === 'error' ? 'text-rose-300' : 'text-emerald-300'}`}>
                      {a.status}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[10px] text-[#8995A3]">{a.role}</p>
                  <p className="mt-1 font-mono text-[9px] text-slate-400 truncate">
                    OK: {a.completedRuns} · Fail: {a.failedRuns} · {a.lastActivity}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SELF-EVOLUTION CENTER */}
      {tab === 'evolution' && (
        <div className="flex flex-col gap-4">
          <div className="nexus-panel p-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Repo-Aware Controlled Evolution</p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
              Scans the real workspace file tree and classifies verified existing files vs proposed new files. Proposals are strictly reviewable plans—arbitrary generated code is never executed inside NEXUS.
            </p>
          </div>
          <form onSubmit={handleGenerateEvolution} className="nexus-panel flex flex-col gap-2.5 p-4">
            <textarea
              rows={2}
              value={evoPrompt}
              onChange={(e) => setEvoPrompt(e.target.value)}
              placeholder='Describe an upgrade, e.g. "Add offline banner retry countdown in HomeView"'
              className="rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white outline-none focus:border-[#19E6D4]/60"
            />
            <button
              type="submit"
              disabled={evoBusy || !serverOnline}
              className="flex items-center justify-center gap-1.5 rounded-xl bg-[#19E6D4] px-3 py-2 text-xs font-bold text-[#0B0F14] disabled:opacity-45"
            >
              {evoBusy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              Generate Evolution Proposal
            </button>
            {evoError && <p className="text-[11px] text-rose-300">{evoError}</p>}
          </form>

          {evoHistory.map((item) => (
            <div key={item.id} className="nexus-panel flex flex-col gap-2 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-lg border border-[#19E6D4]/40 bg-[#19E6D4]/10 px-2 py-0.5 font-mono text-[9px] uppercase text-[#19E6D4]">
                    {item.track}
                  </span>
                  {typeof item.repoFilesScanned === 'number' && (
                    <span className="font-mono text-[9px] text-slate-400">
                      {item.repoFilesScanned} repo files scanned
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const next = evoHistory.filter((x) => x.id !== item.id);
                    setEvoHistory(next);
                    saveEvolutionHistory(next);
                  }}
                  className="text-[#8995A3] hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="text-xs font-bold text-white">{item.prompt}</p>
              <p className="text-[11px] text-slate-300">{item.summary}</p>
              {item.existingFiles?.length > 0 && (
                <div className="rounded-lg border border-emerald-400/25 bg-emerald-500/10 p-2 font-mono text-[10px] text-emerald-200">
                  VERIFIED EXISTING: {item.existingFiles.join(', ')}
                </div>
              )}
              {item.proposedNewFiles?.length > 0 && (
                <div className="rounded-lg border border-amber-400/25 bg-amber-500/10 p-2 font-mono text-[10px] text-amber-200">
                  NEW FILE PROPOSAL: {item.proposedNewFiles.join(', ')}
                </div>
              )}
              {item.patchPreview && (
                <pre className="overflow-x-auto rounded-xl border border-white/10 bg-black/50 p-2.5 font-mono text-[10px] text-slate-200">
                  {item.patchPreview}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}

      {/* SMART TRUST MANAGER */}
      {tab === 'trust' && (
        <div className="nexus-panel flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">3-Tier Smart Trust Policy (Enforced)</p>
              <p className="text-[11px] text-slate-300">L1 Auto · L2 Conditional · L3 Explicit Approval</p>
            </div>
            <button
              type="button"
              onClick={() => setTrustRules(resetTrustRules())}
              className="text-[11px] font-semibold text-[#19E6D4] hover:underline"
            >
              Reset
            </button>
          </div>
          {trustRules.map((rule) => (
            <div key={rule.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 p-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-white">{rule.label}</p>
                <p className="text-[10px] text-[#8995A3]">{rule.description}</p>
              </div>
              <div className="flex gap-1">
                {([1, 2, 3] as TrustLevel[]).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => handleChangeTrust(rule.id, lvl)}
                    className={`rounded-lg border px-2.5 py-1 font-mono text-[10px] font-bold ${
                      rule.level === lvl
                        ? lvl === 1
                          ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                          : lvl === 2
                            ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
                            : 'border-rose-400/50 bg-rose-500/20 text-rose-200'
                        : 'border-white/10 bg-white/5 text-[#8995A3]'
                    }`}
                  >
                    L{lvl}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* MODELS, TELEMETRY & AUDIT MATRIX */}
      {tab === 'models' && (
        <div className="flex flex-col gap-4">
          <ModelRouterPanel serverOnline={serverOnline} onLogEvent={onLogEvent} />

          <div className="nexus-panel flex flex-col gap-2.5 p-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Task-Based Model Routing (Active)</p>
            {routingRules.map((r) => (
              <div key={r.taskType} className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">{r.label}</p>
                  <p className="font-mono text-[9px] text-[#8995A3]">Fallback: {r.fallback}</p>
                </div>
                <select
                  value={r.model}
                  onChange={(e) => handleChangeRouting(r.taskType, e.target.value as GeminiModelId)}
                  className="rounded-lg border border-white/10 bg-[#0F151D] px-2 py-1 text-[11px] text-slate-200"
                >
                  <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash Lite</option>
                  <option value="gemini-4-hydrogen">Gemini 4 Hydrogen</option>
                </select>
              </div>
            ))}
          </div>

          <div className="nexus-panel flex flex-col gap-2 p-4">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#19E6D4]" />
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Model Telemetry</p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {Object.values(metrics).map((m) => (
                <div key={m.model} className="rounded-xl border border-white/10 bg-black/25 p-3">
                  <p className="font-mono text-[10px] font-bold text-[#19E6D4] truncate">{m.model}</p>
                  <p className="mt-1 text-xs text-white">Requests: {m.requests} · Errors: {m.errors}</p>
                  <p className="text-[10px] text-[#8995A3]">
                    Avg: {m.requests > 0 ? Math.round(m.totalLatencyMs / m.requests) : 0}ms
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="nexus-panel flex flex-col gap-2 p-4">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Feature Validation & Status Report</p>
            {FEATURE_STATUS_MATRIX.map((row) => (
              <div key={row.feature} className="rounded-xl border border-white/10 bg-black/25 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">{row.feature}</span>
                  <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[8px] font-bold text-[#19E6D4]">
                    {row.status}
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] text-[#8995A3]">{row.note}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
