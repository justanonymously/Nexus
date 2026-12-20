import React, { useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Bot,
  Cpu,
  Play,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  executeOrchestratedStep,
  generateEvolutionProposal,
  INITIAL_AGENTS,
  loadEvolutionHistory,
  loadTasks,
  planMultiAgentGoal,
  saveEvolutionHistory,
  saveTasks,
  type AgentDescriptor,
  type EvolutionRecord,
  type NexusTaskRecord,
  type TaskStatus,
  type TaskStepRecord,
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
  createIntelligentTaskPlan,
  loadTaskPlans,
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
  { feature: 'Genuine Task Execution & Honest Statuses', status: 'IMPLEMENTED AND TESTED', note: 'Runs real registered tools; non-native/unmatched steps honestly marked SIMULATED.' },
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
  const [taskPlans, setTaskPlans] = useState<TaskPlan[]>(() => loadTaskPlans());
  const [executionRuns, setExecutionRuns] = useState<ExecutionRunSnapshot[]>(() => loadExecutionRuns());
  const [goalInput, setGoalInput] = useState('');
  const [isPlanning, setIsPlanning] = useState(false);
  const cancelledIdsRef = useRef<Set<string>>(new Set());

  React.useEffect(() => {
    return subscribeExecutionRuns((runs) => setExecutionRuns(runs));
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
      const plan = await createIntelligentTaskPlan({
        request,
        model: selectedModel,
        context: { serverOnline, memoryHints: memoryContext },
      });
      const updated = loadTaskPlans();
      setTaskPlans(updated);
      onPlanUpdated?.(plan);
      setGoalInput('');
      onLogEvent(
        plan.validation.valid ? 'info' : 'warn',
        'TaskPlanner',
        `Plan generated (${plan.steps.length} steps, ${plan.validation.status}, plan-only).`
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
      const result = await startPlanExecution(plan, {
        model: selectedModel,
        memories,
        context: { serverOnline, memoryHints: memoryContext },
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
    const taskId = `task-${Date.now()}`;
    const initial: NexusTaskRecord = {
      id: taskId,
      goal,
      status: 'PLANNED',
      priority: 'normal',
      steps: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const withNew = [initial, ...tasks];
    setTasks(withNew);
    saveTasks(withNew);

    try {
      const plan = await planMultiAgentGoal({ goal, model: selectedModel, contextHints: memoryContext });
      const steps: TaskStepRecord[] = plan.steps.map((s, idx) => ({
        id: `${taskId}-s${idx}`,
        agent: s.agent,
        action: s.action,
        detail: s.detail,
        status: 'PLANNED' as TaskStatus,
      }));
      let currentTask: NexusTaskRecord = {
        ...initial,
        status: 'RUNNING',
        steps,
        resultSummary: plan.summary,
        updatedAt: new Date().toISOString(),
      };
      setTasks((prev) => {
        const updated = prev.map((t) => (t.id === taskId ? currentTask : t));
        saveTasks(updated);
        return updated;
      });

      const executedSteps = [...steps];
      for (let i = 0; i < executedSteps.length; i++) {
        if (cancelledIdsRef.current.has(taskId)) {
          currentTask = {
            ...currentTask,
            status: 'CANCELLED',
            steps: executedSteps,
            resultSummary: 'Cancelled by owner during execution.',
            updatedAt: new Date().toISOString(),
          };
          setTasks((prev) => {
            const updated = prev.map((t) => (t.id === taskId ? currentTask : t));
            saveTasks(updated);
            return updated;
          });
          return;
        }

        const step = executedSteps[i];
        setAgents((prev) =>
          prev.map((a) => (a.id === step.agent ? { ...a, status: 'working', lastActivity: step.action } : a))
        );
        executedSteps[i] = { ...step, status: step.agent === 'verification' ? 'VERIFYING' : 'RUNNING', startedAt: new Date().toISOString() };
        currentTask = { ...currentTask, status: step.agent === 'verification' ? 'VERIFYING' : 'RUNNING', steps: [...executedSteps] };
        setTasks((prev) => prev.map((t) => (t.id === taskId ? currentTask : t)));

        const result = await executeOrchestratedStep({
          goal,
          step,
          previousSteps: executedSteps.slice(0, i),
          memories,
          serverOnline,
        });

        executedSteps[i] = {
          ...executedSteps[i],
          status: result.status,
          outcome: result.outcome,
          finishedAt: new Date().toISOString(),
        };
        setAgents((prev) =>
          prev.map((a) =>
            a.id === step.agent
              ? {
                  ...a,
                  status: result.status === 'FAILED' ? 'error' : 'idle',
                  completedRuns: a.completedRuns + (result.status === 'COMPLETED' ? 1 : 0),
                  failedRuns: a.failedRuns + (result.status === 'FAILED' ? 1 : 0),
                  lastActivity: `${result.status}: ${step.action}`,
                }
              : a
          )
        );
        currentTask = { ...currentTask, steps: [...executedSteps], updatedAt: new Date().toISOString() };
        setTasks((prev) => {
          const updated = prev.map((t) => (t.id === taskId ? currentTask : t));
          saveTasks(updated);
          return updated;
        });
      }

      const hasFailed = executedSteps.some((s) => s.status === 'FAILED');
      const hasSimulated = executedSteps.some((s) => s.status === 'SIMULATED');
      const finalStatus: TaskStatus = hasFailed ? 'FAILED' : hasSimulated ? 'SIMULATED' : 'COMPLETED';

      const finalTask: NexusTaskRecord = {
        ...currentTask,
        status: finalStatus,
        resultSummary:
          finalStatus === 'COMPLETED'
            ? `${plan.summary} (Verified real outcomes)`
            : finalStatus === 'SIMULATED'
              ? `${plan.summary} — some steps are SIMULATED (native APK/user action needed).`
              : `${plan.summary} — one or more steps failed.`,
        updatedAt: new Date().toISOString(),
      };
      setTasks((prev) => {
        const updated = prev.map((t) => (t.id === taskId ? finalTask : t));
        saveTasks(updated);
        return updated;
      });
      onLogEvent(hasFailed ? 'warn' : 'info', 'Orchestrator', `Task "${goal}" finished with status ${finalStatus}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Orchestration failed.';
      setTasks((prev) => {
        const updated = prev.map((t) =>
          t.id === taskId ? { ...t, status: 'FAILED' as const, errorMessage: msg, updatedAt: new Date().toISOString() } : t
        );
        saveTasks(updated);
        return updated;
      });
      onLogEvent('error', 'Orchestrator', msg);
    } finally {
      setIsPlanning(false);
    }
  };

  const handleCancelTask = (id: string) => {
    cancelledIdsRef.current.add(id);
    const target = tasks.find((t) => t.id === id);
    const next = tasks.map((t) => (t.id === id ? { ...t, status: 'CANCELLED' as const, updatedAt: new Date().toISOString() } : t));
    setTasks(next);
    saveTasks(next);
    recordTimelineEvent({
      category: 'agent',
      status: 'cancelled',
      title: 'Agent task cancelled',
      summary: target ? target.goal : `Cancelled task ${id}`,
      source: 'ControlHub',
      metadata: { taskId: id },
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

          <div className="nexus-panel flex flex-col gap-2 p-4">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">Task Queue ({tasks.length})</p>
              {tasks.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setTasks([]);
                    saveTasks([]);
                  }}
                  className="text-[11px] text-rose-300 hover:underline"
                >
                  Clear History
                </button>
              )}
            </div>
            {tasks.length === 0 ? (
              <p className="text-xs text-[#8995A3]">No orchestrated tasks recorded yet.</p>
            ) : (
              tasks.slice(0, 6).map((t) => (
                <div key={t.id} className="rounded-xl border border-white/10 bg-black/25 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{t.goal}</p>
                      <p className="text-[10px] text-[#8995A3]">{t.resultSummary || t.errorMessage}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className={`rounded-lg border px-2 py-0.5 font-mono text-[9px] font-bold ${badgeClassForStatus(t.status)}`}>
                        {t.status}
                      </span>
                      {(t.status === 'PLANNED' || t.status === 'RUNNING' || t.status === 'VERIFYING') && (
                        <button type="button" onClick={() => handleCancelTask(t.id)} className="text-rose-300">
                          <XCircle className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  {t.steps.length > 0 && (
                    <div className="mt-2 flex flex-col gap-1.5 border-t border-white/5 pt-2">
                      {t.steps.map((s) => (
                        <div key={s.id} className="flex flex-col gap-0.5 text-[10px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-300 truncate">
                              <span className="font-mono uppercase text-[#19E6D4]">[{s.agent}]</span> {s.action}
                            </span>
                            <span className={`rounded border px-1.5 py-0.5 font-mono text-[8px] font-bold ${badgeClassForStatus(s.status)}`}>
                              {s.status}
                            </span>
                          </div>
                          {s.outcome && <p className="text-[9px] text-slate-400">{s.outcome}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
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
