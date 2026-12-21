import React, { useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  GitBranch,
  HelpCircle,
  ListChecks,
  Loader2,
  Pause,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  ExecutionRunSnapshot,
  ExecutionStepState,
} from '../modules/planner/executionTypes';
import type {
  PlanStep,
  TaskPlan,
  TaskPriority,
} from '../modules/planner/taskPlannerTypes';

interface TaskPlanPanelProps {
  plan: TaskPlan;
  compact?: boolean;
  executionRun?: ExecutionRunSnapshot | null;
  onApplyRevised?: (planId: string) => void;
  onClear?: (planId: string) => void;
  onStartExecution?: (plan: TaskPlan) => void;
  onPauseExecution?: (runId: string) => void;
  onResumeExecution?: (runId: string) => void;
  onCancelExecution?: (runId: string) => void;
  onApproveStep?: (runId: string, stepId: string) => void;
  onRejectStep?: (runId: string, stepId: string) => void;
}

function priorityBadgeClass(priority: TaskPriority): string {
  switch (priority) {
    case 'critical':
      return 'border-rose-400/50 bg-rose-500/15 text-rose-300';
    case 'high':
      return 'border-[#FF9F1C]/50 bg-[#FF9F1C]/15 text-[#FF9F1C]';
    case 'low':
      return 'border-slate-500/40 bg-white/5 text-slate-300';
    default:
      return 'border-[#19E6D4]/40 bg-[#19E6D4]/10 text-[#19E6D4]';
  }
}

function validationBadgeClass(status: TaskPlan['validation']['status']): string {
  switch (status) {
    case 'valid':
      return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300';
    case 'warnings':
      return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
    case 'invalid':
      return 'border-rose-400/45 bg-rose-500/15 text-rose-300';
  }
}

function stepStateClass(state: ExecutionStepState | PlanStep['status']): string {
  switch (state) {
    case 'SUCCESS':
    case 'COMPLETED':
      return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300';
    case 'RUNNING':
    case 'VERIFYING':
      return 'border-[#19E6D4]/55 bg-[#19E6D4]/20 text-[#19E6D4]';
    case 'READY':
      return 'border-sky-400/45 bg-sky-500/15 text-sky-300';
    case 'FAILED':
      return 'border-rose-400/45 bg-rose-500/15 text-rose-300';
    case 'SKIPPED':
      return 'border-amber-400/35 bg-amber-500/10 text-amber-200';
    case 'CANCELLED':
      return 'border-slate-400/35 bg-slate-500/15 text-slate-300';
    case 'SIMULATED':
      return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
    default:
      return 'border-white/15 bg-white/5 text-slate-300';
  }
}

function runStatusLabel(status: ExecutionRunSnapshot['status']): string {
  switch (status) {
    case 'running':
      return 'Executing';
    case 'paused':
      return 'Paused';
    case 'awaiting_approval':
      return 'Needs Approval';
    case 'completed':
      return 'Completed';
    case 'completed_with_errors':
      return 'Partial';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    case 'interrupted':
      return 'Interrupted';
    default:
      return 'Idle';
  }
}

export const TaskPlanPanel: React.FC<TaskPlanPanelProps> = ({
  plan,
  compact = false,
  executionRun = null,
  onApplyRevised,
  onClear,
  onStartExecution,
  onPauseExecution,
  onResumeExecution,
  onCancelExecution,
  onApproveStep,
  onRejectStep,
}) => {
  const [expanded, setExpanded] = useState(!compact);
  const [logsExpanded, setLogsExpanded] = useState(false);

  const matchingRun = executionRun && executionRun.planId === plan.id ? executionRun : null;
  const isLive =
    matchingRun?.status === 'running' ||
    matchingRun?.status === 'paused' ||
    matchingRun?.status === 'awaiting_approval';

  const totalSteps = plan.steps.length;
  const unconfirmedCount = matchingRun
    ? Object.values(matchingRun.stepStates).filter(
        (r) =>
          r.verificationStatus === 'dispatched' ||
          r.verificationStatus === 'executed' ||
          r.verificationStatus === 'unconfirmed'
      ).length
    : 0;
  const completedCount = matchingRun
    ? Object.values(matchingRun.stepStates).filter(
        (r) =>
          r.state === 'SUCCESS' &&
          r.verified === true &&
          (!r.verificationStatus || r.verificationStatus === 'verified')
      ).length
    : plan.steps.filter((s) => s.status === 'COMPLETED').length;
  const progressPct = matchingRun
    ? matchingRun.progressPct
    : totalSteps > 0
      ? Math.round((completedCount / totalSteps) * 100)
      : 0;
  const parallelCount = plan.steps.filter((s) => s.canRunIndependently).length;
  const errorIssues = plan.validation.issues.filter((i) => i.severity === 'error');
  const warnIssues = plan.validation.issues.filter((i) => i.severity === 'warning');

  const runningStepRecords = matchingRun
    ? matchingRun.currentStepIds.map((id) => matchingRun.stepStates[id]).filter(Boolean)
    : [];
  const pendingApprovalRecord =
    matchingRun?.pendingApprovalStepId
      ? matchingRun.stepStates[matchingRun.pendingApprovalStepId]
      : null;

  return (
    <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-[#0B0F14]/80 p-3">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <ListChecks className="h-3.5 w-3.5 shrink-0 text-[#19E6D4]" />
          <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-white">
            {matchingRun ? runStatusLabel(matchingRun.status) : `Plan-Only · ${plan.source === 'ai' ? 'AI' : plan.source === 'revised' ? 'Revised' : 'Local'}`}
          </span>
          <span className={`rounded-md border px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase ${priorityBadgeClass(plan.priority)}`}>
            {plan.priority}
          </span>
          <span className={`rounded-md border px-1.5 py-0.5 font-mono text-[8px] font-bold uppercase ${validationBadgeClass(plan.validation.status)}`}>
            {plan.validation.status === 'valid'
              ? 'Valid'
              : plan.validation.status === 'warnings'
                ? 'Warnings'
                : 'Needs Fix'}
          </span>
        </div>
        {onClear && !isLive && (
          <button
            type="button"
            onClick={() => onClear(plan.id)}
            aria-label="Dismiss task plan"
            className="text-[#8995A3] hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Objective */}
      <p className="line-clamp-2 text-xs font-medium text-slate-100">{plan.analysis.objective}</p>

      {/* Metadata */}
      <div className="flex flex-wrap items-center gap-2 font-mono text-[9px] text-[#8995A3]">
        <span>
          {totalSteps} steps · {plan.totalWaves} wave{plan.totalWaves === 1 ? '' : 's'}
        </span>
        {parallelCount > 0 && (
          <span className="flex items-center gap-0.5 text-[#19E6D4]">
            <GitBranch className="h-2.5 w-2.5" />
            {parallelCount} parallel-safe
          </span>
        )}
        {plan.deadlineText && (
          <span className="flex items-center gap-0.5 text-[#FF9F1C]">
            <Clock className="h-2.5 w-2.5" />
            Due: {plan.deadlineText}
          </span>
        )}
      </div>

      {/* Currently executing step banner */}
      {runningStepRecords.length > 0 && (
        <div className="flex items-center gap-1.5 rounded-xl border border-[#19E6D4]/35 bg-[#19E6D4]/10 px-2.5 py-1.5 font-mono text-[9px] text-[#19E6D4]">
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
          <span className="truncate">
            Running: {runningStepRecords.map((r) => `#${r.order} ${r.requiredTool}`).join(' ∥ ')}
          </span>
        </div>
      )}

      {/* Honest disclaimer when plan-only */}
      {!matchingRun && (
        <p className="rounded-lg border border-white/[0.06] bg-white/[0.03] px-2 py-1 font-mono text-[9px] text-[#8995A3]">
          {plan.disclaimer}
        </p>
      )}

      {/* Interrupted / error summary */}
      {matchingRun?.errorSummary && (
        <p className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-2 py-1 font-mono text-[9px] text-amber-200">
          {matchingRun.errorSummary}
        </p>
      )}

      {/* Progress bar */}
      <div className="space-y-1">
        <div className="flex items-center justify-between font-mono text-[9px] text-[#8995A3]">
          <span>
            Progress: {completedCount}/{totalSteps} verified
            {unconfirmedCount > 0 ? ` · ${unconfirmedCount} unconfirmed` : ''}
            {matchingRun && matchingRun.failedCount > 0 ? ` · ${matchingRun.failedCount} failed` : ''}
            {matchingRun && matchingRun.skippedCount > 0 ? ` · ${matchingRun.skippedCount} skipped` : ''}
          </span>
          <span>{progressPct}%</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              matchingRun?.status === 'failed' ? 'bg-rose-500' : 'bg-[#19E6D4]'
            }`}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Execution controls */}
      {(onStartExecution || isLive) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {!isLive && onStartExecution && (
            <button
              type="button"
              onClick={() => onStartExecution(plan)}
              className="inline-flex items-center gap-1 rounded-xl bg-[#19E6D4] px-2.5 py-1.5 text-[10px] font-bold text-[#0B0F14] transition-transform active:scale-95"
            >
              <Play className="h-3 w-3" />
              {matchingRun?.status === 'interrupted'
                ? 'Resume Remaining'
                : matchingRun
                  ? 'Re-run Plan'
                  : 'Start Execution'}
            </button>
          )}
          {matchingRun?.status === 'running' && onPauseExecution && (
            <button
              type="button"
              onClick={() => onPauseExecution(matchingRun.runId)}
              className="inline-flex items-center gap-1 rounded-xl border border-[#FF9F1C]/45 bg-[#FF9F1C]/15 px-2.5 py-1.5 text-[10px] font-semibold text-[#FF9F1C]"
            >
              <Pause className="h-3 w-3" />
              Pause
            </button>
          )}
          {matchingRun?.status === 'paused' && onResumeExecution && (
            <button
              type="button"
              onClick={() => onResumeExecution(matchingRun.runId)}
              className="inline-flex items-center gap-1 rounded-xl bg-[#19E6D4] px-2.5 py-1.5 text-[10px] font-bold text-[#0B0F14]"
            >
              <Play className="h-3 w-3" />
              Resume
            </button>
          )}
          {isLive && matchingRun && onCancelExecution && (
            <button
              type="button"
              onClick={() => onCancelExecution(matchingRun.runId)}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-400/45 bg-rose-500/15 px-2.5 py-1.5 text-[10px] font-semibold text-rose-300"
            >
              <Square className="h-3 w-3 fill-current" />
              Cancel
            </button>
          )}
          {matchingRun && (
            <button
              type="button"
              onClick={() => setLogsExpanded((v) => !v)}
              className="ml-auto inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 font-mono text-[9px] text-[#8995A3] hover:text-white"
            >
              Log ({matchingRun.logs.length})
              {logsExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
        </div>
      )}

      {/* Explicit approval gate */}
      {matchingRun && pendingApprovalRecord && onApproveStep && onRejectStep && (
        <div className="space-y-2 rounded-xl border border-[#FF9F1C]/45 bg-[#FF9F1C]/15 p-2.5">
          <div className="flex items-center gap-1.5 font-mono text-[9px] font-bold uppercase text-[#FF9F1C]">
            <ShieldCheck className="h-3.5 w-3.5" />
            Explicit Owner Approval Required
          </div>
          <p className="text-[11px] text-white">
            Step #{pendingApprovalRecord.order} ({pendingApprovalRecord.requiredTool}):{' '}
            {pendingApprovalRecord.objective}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onApproveStep(matchingRun.runId, pendingApprovalRecord.stepId)}
              className="inline-flex items-center gap-1 rounded-lg bg-[#19E6D4] px-2.5 py-1 text-[10px] font-bold text-[#0B0F14]"
            >
              <CheckCircle2 className="h-3 w-3" />
              Approve & Run
            </button>
            <button
              type="button"
              onClick={() => onRejectStep(matchingRun.runId, pendingApprovalRecord.stepId)}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-400/45 bg-rose-500/20 px-2.5 py-1 text-[10px] font-semibold text-rose-200"
            >
              <Ban className="h-3 w-3" />
              Reject & Skip
            </button>
          </div>
        </div>
      )}

      {/* Clarifications Needed */}
      {plan.analysis.clarificationsNeeded.length > 0 && !matchingRun && (
        <div className="space-y-1 rounded-xl border border-[#FF9F1C]/35 bg-[#FF9F1C]/10 p-2">
          <div className="flex items-center gap-1 font-mono text-[9px] font-bold uppercase text-[#FF9F1C]">
            <HelpCircle className="h-3 w-3" />
            Clarification Needed
          </div>
          {plan.analysis.clarificationsNeeded.map((c) => (
            <p key={c.id} className="text-[10px] text-[#FFE2B3]">
              • {c.question}
            </p>
          ))}
        </div>
      )}

      {/* Validation issues summary (when not yet executing) */}
      {(errorIssues.length > 0 || warnIssues.length > 0) && !matchingRun && (
        <div className={`space-y-1 rounded-xl border p-2 ${errorIssues.length > 0 ? 'border-rose-400/35 bg-rose-500/10' : 'border-amber-400/30 bg-amber-500/10'}`}>
          <div className={`flex items-center gap-1 font-mono text-[9px] font-bold uppercase ${errorIssues.length > 0 ? 'text-rose-300' : 'text-amber-200'}`}>
            {errorIssues.length > 0 ? <ShieldAlert className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
            Validation ({errorIssues.length} error{errorIssues.length === 1 ? '' : 's'}, {warnIssues.length} warning{warnIssues.length === 1 ? '' : 's'})
          </div>
          {[...errorIssues, ...warnIssues].slice(0, compact ? 2 : 6).map((issue) => (
            <p key={issue.id} className="text-[10px] text-slate-200">
              • {issue.message}
            </p>
          ))}
          {plan.revisedPlan && onApplyRevised && (
            <button
              type="button"
              onClick={() => onApplyRevised(plan.id)}
              className="mt-1 inline-flex items-center gap-1 rounded-lg bg-[#19E6D4] px-2.5 py-1 text-[10px] font-bold text-[#0B0F14] transition-transform active:scale-95"
            >
              <Sparkles className="h-3 w-3" />
              Apply Revised Plan ({plan.revisedPlan.steps.length} steps)
            </button>
          )}
        </div>
      )}

      {/* Live Execution Log */}
      {logsExpanded && matchingRun && (
        <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl border border-white/[0.08] bg-black/50 p-2 font-mono text-[9px]">
          {matchingRun.logs.length === 0 ? (
            <p className="text-[#8995A3]">No execution logs yet.</p>
          ) : (
            matchingRun.logs.map((entry) => (
              <p
                key={entry.id}
                className={
                  entry.level === 'success'
                    ? 'text-emerald-300'
                    : entry.level === 'error'
                      ? 'text-rose-300'
                      : entry.level === 'warn'
                        ? 'text-amber-200'
                        : 'text-slate-300'
                }
              >
                {entry.message}
              </p>
            ))
          )}
        </div>
      )}

      {/* Toggle Steps */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 font-mono text-[10px] text-[#8995A3] hover:text-white"
      >
        <span>Plan Steps ({totalSteps})</span>
        {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>

      {expanded && (
        <div className={`${compact ? 'max-h-48' : 'max-h-72'} space-y-1.5 overflow-y-auto pr-0.5`}>
          {plan.steps.map((step) => {
            const rec = matchingRun?.stepStates[step.id];
            const displayState: ExecutionStepState | PlanStep['status'] = rec ? rec.state : step.status;
            const isUnconfirmed =
              rec?.verificationStatus === 'dispatched' ||
              rec?.verificationStatus === 'executed' ||
              rec?.verificationStatus === 'unconfirmed';
            const isVerifiedStep =
              rec?.verificationStatus === 'verified' ||
              (rec?.state === 'SUCCESS' && rec.verified === true && !isUnconfirmed);
            return (
              <div
                key={step.id}
                className="rounded-xl border border-white/[0.06] bg-black/40 p-2 text-[10px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1 font-mono text-[9px] text-[#8995A3]">
                      <span className="font-bold text-[#19E6D4]">#{step.order}</span>
                      <span>W{step.parallelGroup + 1}</span>
                      {step.canRunIndependently && (
                        <span className="rounded border border-[#19E6D4]/30 bg-[#19E6D4]/10 px-1 text-[#19E6D4]">
                          ∥ parallel
                        </span>
                      )}
                      <span className="text-slate-400">{step.requiredTool}</span>
                      {isUnconfirmed && rec?.verificationStatus && (
                        <span className="rounded border border-amber-400/40 bg-amber-500/15 px-1 text-amber-200">
                          {rec.verificationStatus}
                        </span>
                      )}
                      {rec && rec.attempts > 1 && (
                        <span className="rounded border border-amber-400/35 bg-amber-500/10 px-1 text-amber-200">
                          try {rec.attempts}/{rec.maxAttempts}
                        </span>
                      )}
                      {!rec && step.toolAvailability && step.toolAvailability.state !== 'available' && (
                        <span className="rounded border border-amber-400/35 bg-amber-500/10 px-1 text-amber-200">
                          {step.toolAvailability.state}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] font-medium text-slate-100">{step.objective}</p>
                    {rec?.outputSummary && (
                      <p
                        className={`mt-0.5 text-[9px] ${
                          isVerifiedStep
                            ? 'text-emerald-200/90'
                            : isUnconfirmed
                              ? 'text-amber-200/90'
                              : 'text-slate-300'
                        }`}
                      >
                        {rec.outputSummary}
                      </p>
                    )}
                    {rec?.errorMessage && (
                      <p className="mt-0.5 text-[9px] text-rose-300">{rec.errorMessage}</p>
                    )}
                    {rec?.skippedReason && (
                      <p className="mt-0.5 text-[9px] text-amber-200">{rec.skippedReason}</p>
                    )}
                    {!rec && step.expectedResult && (
                      <p className="mt-0.5 text-[9px] text-[#8995A3]">
                        Expected: {step.expectedResult}
                      </p>
                    )}
                    {step.dependencies.length > 0 && (
                      <p className="mt-0.5 font-mono text-[8px] text-slate-500">
                        Depends on: {step.dependencies.map((d) => d.split('-').pop()).join(', ')}
                      </p>
                    )}
                    {!rec && step.note && (
                      <p className="mt-0.5 text-[9px] text-[#FFD294]">Note: {step.note}</p>
                    )}
                  </div>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[8px] font-bold ${
                      isUnconfirmed
                        ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                        : stepStateClass(displayState)
                    }`}
                  >
                    {displayState === 'SUCCESS' && isVerifiedStep && (
                      <CheckCircle2 className="mr-0.5 inline h-2.5 w-2.5" />
                    )}
                    {isUnconfirmed && <AlertTriangle className="mr-0.5 inline h-2.5 w-2.5" />}
                    {displayState === 'RUNNING' && <Loader2 className="mr-0.5 inline h-2.5 w-2.5 animate-spin" />}
                    {isUnconfirmed && rec?.verificationStatus ? rec.verificationStatus.toUpperCase() : displayState}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
