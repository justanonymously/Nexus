/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 6
 * Controlled Autonomous Decision Coordinator
 *
 * Orchestrates the end-to-end Stage 6 loop while reusing Stages 1–5:
 *   1. Understand goal (`parseStructuredGoal`)
 *   2. Decompose & reason across workflows (`composeCrossWorkflowPlan`)
 *   3. Evaluate confidence & safety gates (`selectOptimalAction`)
 *   4. Enforce explicit owner approval gates & block unapproved learned procedures
 *   5. Execute via caller-supplied Stage 4 bridge / injected executor
 *   6. Gate completion strictly on Stage 2 verification (`evaluateVerificationAwareDecision`)
 *   7. Replan dynamically within bounded `maxReplans` (`planDynamicReplan`)
 *   8. Record real execution outcomes offline-first into Stage 5 (`recordExecutionFeedback`)
 *
 * NEVER bypasses permissions, approval gates, or Stage 2 truthfulness.
 * NEVER auto-executes unapproved learned procedures.
 * NEVER trains neural-network model weights or makes cloud calls.
 */

import type { PlannerContext } from '../planner/taskPlannerTypes.ts';
import { recordExecutionFeedback } from './adaptiveReliabilityEngine.ts';
import {
  NMAI_STAGE6_SCHEMA_VERSION,
  NMAI_STAGE6_SUBSYSTEM,
  type ActionCandidate,
  type AutonomousDecisionTrace,
  type ComposedWorkflowPlan,
  type ControlledGoalExecutionResult,
  type ControlledGoalFinalStatus,
  type DecisionContext,
  type DecisionResult,
  type DecomposedSubTask,
  type ReplanProposal,
  type SubTaskExecutionOutcome,
} from './autonomousDecisionTypes.ts';
import {
  DEFAULT_MAX_REPLANS,
  evaluateVerificationAwareDecision,
  planDynamicReplan,
  selectOptimalAction,
} from './decisionOptimizationEngine.ts';
import {
  composeCrossWorkflowPlan,
  parseStructuredGoal,
} from './goalIntelligenceEngine.ts';

export interface PlanAndDecideOptions {
  plannerContext: PlannerContext;
  decisionContext?: Partial<DecisionContext>;
  /** Optional multi-goal cross-workflow input. */
  additionalRequests?: string[];
  /** Optional pre-built candidates keyed by sub-task requiredTool or canonicalActionId. */
  alternativeCandidates?: Record<string, ActionCandidate[]>;
}

export interface ExecuteControlledGoalOptions extends PlanAndDecideOptions {
  /** Required to execute steps whose `requiresApproval === true`. Without it, halts as `awaiting_approval`. */
  approvalHandler?: (subTask: DecomposedSubTask, decision: DecisionResult) => Promise<boolean> | boolean;
  /** Real step executor (e.g., backed by Stage 4 `startPlanExecution` / `executeWorkflowTemplate`). */
  stepExecutor: (subTask: DecomposedSubTask, signal: AbortSignal) => Promise<SubTaskExecutionOutcome>;
  /** Bounded replan ceiling (defaults to 2). */
  maxReplans?: number;
  signal?: AbortSignal;
  /** Disable Stage 5 recording only if caller already records via Stage 4 runner (avoids duplicates). */
  recordStage5Feedback?: boolean;
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildCandidatesForSubTask(
  subTask: DecomposedSubTask,
  customMap?: Record<string, ActionCandidate[]>
): ActionCandidate[] {
  const canonical = subTask.canonicalActionId ?? subTask.requiredTool;
  const custom = customMap?.[canonical] ?? customMap?.[subTask.requiredTool];
  if (custom && custom.length > 0) return custom;

  const list: ActionCandidate[] = [
    {
      id: `cand-${subTask.id}`,
      canonicalActionId: canonical,
      requiredTool: subTask.requiredTool,
      label: subTask.label,
      sourceSkillId: subTask.matchedSkillId,
      requiresApproval: subTask.requiresApproval,
      destructive: subTask.destructive,
    },
  ];

  // Offer click_id as a deterministic alternative for brittle click_text / click_at
  if (canonical === 'accessibility.element.click_text' || canonical === 'accessibility.element.click_at') {
    list.push({
      id: `cand-${subTask.id}-alt-id`,
      canonicalActionId: 'accessibility.element.click_id',
      requiredTool: subTask.requiredTool,
      label: `${subTask.label} (view ID alternative)`,
      selectorStrategy: 'view_id',
      requiresApproval: true,
      destructive: subTask.destructive,
    });
  }

  return list;
}

/**
 * Pure, side-effect-free Stage 6 planning & decision pass.
 * Never executes any action or modifies device state.
 */
export function planAndDecideGoal(
  rawRequest: string,
  options: PlanAndDecideOptions
): {
  plan: ComposedWorkflowPlan;
  decisions: Record<string, DecisionResult>;
  traces: AutonomousDecisionTrace[];
} {
  const traces: AutonomousDecisionTrace[] = [];
  let seq = 1;
  const trace = (
    stage: AutonomousDecisionTrace['stage'],
    summary: string,
    outcome: string,
    subTaskId?: string
  ) => {
    traces.push({
      step: seq++,
      stage,
      subTaskId,
      summary,
      outcome,
      timestamp: nowIso(),
    });
  };

  const requests = [rawRequest, ...(options.additionalRequests ?? [])];
  const goals = requests.map((r) => parseStructuredGoal(r, options.plannerContext));
  trace(
    'goal_parse',
    `Parsed ${goals.length} goal(s): ${goals.map((g) => `${g.intent} (${g.priority})`).join(', ')}`,
    goals.every((g) => g.feasible) ? 'feasible' : 'infeasible'
  );

  const plan = composeCrossWorkflowPlan(goals, options.plannerContext);
  trace(
    'decompose',
    `Decomposed into ${plan.subTasks.length} sub-task(s) across ${plan.totalWaves} wave(s) (${plan.deduplicatedCount} deduplicated).`,
    plan.blockedReasons.length > 0 ? 'blocked' : 'ready'
  );

  const decisions: Record<string, DecisionResult> = {};
  const decisionContext: DecisionContext = {
    plannerContext: options.plannerContext,
    ...options.decisionContext,
  };

  for (const st of plan.subTasks) {
    const candidates = buildCandidatesForSubTask(st, options.alternativeCandidates);
    const decision = selectOptimalAction(candidates, decisionContext);
    decisions[st.id] = decision;
    trace('decide', `Sub-task "${st.label}": ${decision.reason}`, decision.outcome, st.id);
  }

  return { plan, decisions, traces };
}

/**
 * Runs a controlled, auditable Stage 6 autonomous loop with strict permission
 * checks, approval gates, Stage 2 verification gating, bounded dynamic
 * replanning, and offline-first Stage 5 feedback logging.
 */
export const HARD_MAX_REPLANS = 3;

export async function executeControlledGoal(
  rawRequest: string,
  options: ExecuteControlledGoalOptions
): Promise<ControlledGoalExecutionResult> {
  const startedAt = nowIso();
  const runId = `s6run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const rawMaxReplans = options.maxReplans ?? DEFAULT_MAX_REPLANS;
  const maxReplans = Number.isFinite(rawMaxReplans)
    ? Math.max(0, Math.min(Math.floor(rawMaxReplans), HARD_MAX_REPLANS))
    : DEFAULT_MAX_REPLANS;
  const controller = new AbortController();

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const { plan, decisions, traces } = planAndDecideGoal(rawRequest, options);
  const stepOutcomes: SubTaskExecutionOutcome[] = [];
  const replans: ReplanProposal[] = [];
  let replanCount = 0;

  let seq = traces.length + 1;
  const trace = (
    stage: AutonomousDecisionTrace['stage'],
    summary: string,
    outcome: string,
    subTaskId?: string
  ) => {
    traces.push({
      step: seq++,
      stage,
      subTaskId,
      summary,
      outcome,
      timestamp: nowIso(),
    });
  };

  const finish = (
    status: ControlledGoalFinalStatus,
    summary: string,
    pendingApprovalSubTaskId?: string
  ): ControlledGoalExecutionResult => {
    const allRequiredVerified =
      plan.subTasks.length > 0 &&
      plan.subTasks.every((st) => {
        let latest: SubTaskExecutionOutcome | undefined;
        for (let i = stepOutcomes.length - 1; i >= 0; i--) {
          const o = stepOutcomes[i];
          if (o.subTaskId === st.id || o.subTaskId.startsWith(`${st.id}-`)) {
            latest = o;
            break;
          }
        }
        return Boolean(
          latest && latest.verificationStatus === 'verified' && latest.verified && !latest.errorCode
        );
      });

    // Strict truthfulness guard: never emit completed_verified unless every required step is verified
    const truthfulStatus: ControlledGoalFinalStatus =
      status === 'completed_verified' && !allRequiredVerified
        ? 'completed_with_unconfirmed'
        : status;

    trace('complete', summary, truthfulStatus);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }

    return {
      runId,
      schemaVersion: NMAI_STAGE6_SCHEMA_VERSION,
      subsystem: NMAI_STAGE6_SUBSYSTEM,
      isModelWeightTraining: false,
      status: truthfulStatus,
      allRequiredVerified,
      plan,
      decisions,
      stepOutcomes,
      replans,
      traces,
      pendingApprovalSubTaskId,
      summary,
      startedAt,
      finishedAt: nowIso(),
    };
  };

  try {
    // 1. Abort before start
    if (controller.signal.aborted) {
      return finish('cancelled', 'Goal execution cancelled before starting.');
    }

    // 2. Hard block infeasible/impossible/contradictory goals
    if (plan.blockedReasons.length > 0 || plan.subTasks.length === 0) {
      return finish('blocked', plan.blockedReasons.join(' ') || 'No executable sub-tasks generated.');
    }

    // 3. Clarification required for ambiguous goals
    const requiredClarifications = plan.goals.flatMap((g) =>
      g.clarificationsNeeded.filter((c) => c.required)
    );
    if (requiredClarifications.length > 0) {
      return finish(
        'needs_clarification',
        `Clarification required: ${requiredClarifications.map((c) => c.question).join(' ')}`
      );
    }

    const decisionContext: DecisionContext = {
      plannerContext: options.plannerContext,
      ...options.decisionContext,
    };

    const queue: DecomposedSubTask[] = [...plan.subTasks];
    let hasUnconfirmed = false;
    let deferredCount = 0;

    while (queue.length > 0) {
      if (controller.signal.aborted) {
        return finish('cancelled', 'Goal execution cancelled during execution.');
      }

      const subTask = queue.shift()!;
      const decision =
        decisions[subTask.id] ??
        selectOptimalAction(buildCandidatesForSubTask(subTask, options.alternativeCandidates), decisionContext);
      decisions[subTask.id] = decision;

      if (decision.outcome === 'blocked' || !decision.selected) {
        return finish('blocked', `Blocked at "${subTask.label}": ${decision.reason}`);
      }

      // Apply selected alternative action ID if decision fell back
      const effectiveSubTask: DecomposedSubTask =
        decision.selected.candidate.canonicalActionId !== subTask.canonicalActionId
          ? {
              ...subTask,
              canonicalActionId: decision.selected.candidate.canonicalActionId,
              requiresApproval: decision.selected.requiresApproval,
            }
          : subTask;

      // Approval gate — NEVER bypass!
      if (decision.approvalRequired || effectiveSubTask.requiresApproval) {
        if (!options.approvalHandler) {
          trace(
            'approval_gate',
            `Awaiting explicit owner approval for "${effectiveSubTask.label}".`,
            'awaiting_approval',
            effectiveSubTask.id
          );
          return finish(
            'awaiting_approval',
            `Paused: explicit owner approval required for "${effectiveSubTask.label}".`,
            effectiveSubTask.id
          );
        }

        const approved = await options.approvalHandler(effectiveSubTask, decision);
        trace(
          'approval_gate',
          approved
            ? `Owner approved "${effectiveSubTask.label}".`
            : `Owner denied approval for "${effectiveSubTask.label}".`,
          approved ? 'approved' : 'denied',
          effectiveSubTask.id
        );

        if (!approved) {
          return finish('blocked', `Owner rejected approval for "${effectiveSubTask.label}".`);
        }
      }

      if (controller.signal.aborted) {
        return finish('cancelled', 'Goal execution cancelled before step dispatch.');
      }

      // Execute step via injected Stage 4 executor
      const stepStartMs = Date.now();
      let outcome: SubTaskExecutionOutcome;
      try {
        outcome = await options.stepExecutor(effectiveSubTask, controller.signal);
      } catch (err) {
        outcome = {
          subTaskId: effectiveSubTask.id,
          canonicalActionId: effectiveSubTask.canonicalActionId,
          verificationStatus: 'failed',
          verified: false,
          ok: false,
          errorCode: 'EXECUTION_FAILED',
          errorMessage: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - stepStartMs,
        };
      }

      stepOutcomes.push(outcome);
      trace(
        'execute',
        `Executed "${effectiveSubTask.label}" -> ${outcome.verificationStatus}`,
        outcome.ok ? 'ok' : outcome.errorCode ?? 'failed',
        effectiveSubTask.id
      );

      // Record Stage 5 feedback offline-first (unless caller explicitly opted out)
      if (options.recordStage5Feedback !== false) {
        try {
          recordExecutionFeedback({
            requestId: `${runId}-${effectiveSubTask.id}`,
            canonicalActionId: effectiveSubTask.canonicalActionId ?? effectiveSubTask.requiredTool,
            rawCommand: effectiveSubTask.requiredTool,
            sourceKind: 'agent',
            workflowId: plan.id,
            stepId: effectiveSubTask.id,
            appPackage: decisionContext.appPackage,
            verificationStatus: outcome.verificationStatus,
            cancelled: outcome.cancelled || controller.signal.aborted,
            errorCode: outcome.errorCode,
            recoveryAttempts: outcome.recoveryAttempts ?? 1,
            recoveryStrategies: outcome.recoveryStrategies,
            evidence: outcome.evidence ?? null,
            durationMs: outcome.durationMs ?? Date.now() - stepStartMs,
          });
        } catch {
          // Never disrupt execution on feedback storage errors
        }
      }

      // Strictly evaluate post-step verification using Stage 2 taxonomy
      const verCheck = evaluateVerificationAwareDecision({
        verificationStatus: outcome.verificationStatus,
        cancelled: outcome.cancelled || controller.signal.aborted,
        errorCode: outcome.errorCode,
      });
      trace('verify', verCheck.reason, verCheck.decision, effectiveSubTask.id);

      if (verCheck.decision === 'cancelled_stop') {
        return finish('cancelled', verCheck.reason);
      }

      if (verCheck.decision === 'verified_complete') {
        continue;
      }

      if (verCheck.decision === 'unconfirmed_hold') {
        hasUnconfirmed = true;
        const holdProposal = planDynamicReplan({
          failedSubTask: effectiveSubTask,
          remainingSubTasks: queue,
          errorCode: outcome.errorCode,
          verificationStatus: outcome.verificationStatus,
          replanAttempt: replanCount,
          maxReplans,
          context: decisionContext,
        });
        replans.push(holdProposal);
        trace('replan', holdProposal.reason, holdProposal.action, effectiveSubTask.id);
        continue;
      }

      // Failure -> bounded dynamic replanning
      const proposal = planDynamicReplan({
        failedSubTask: effectiveSubTask,
        remainingSubTasks: queue,
        errorCode: outcome.errorCode,
        verificationStatus: outcome.verificationStatus,
        replanAttempt: replanCount,
        maxReplans,
        context: decisionContext,
      });
      replans.push(proposal);
      trace('replan', proposal.reason, proposal.action, effectiveSubTask.id);

      if (!proposal.shouldReplan) {
        return finish(
          replanCount > 0 ? 'replanned_failed' : 'failed',
          proposal.reason,
          proposal.approvalRequired ? effectiveSubTask.id : undefined
        );
      }

      replanCount = proposal.replanAttempt;
      if (proposal.action === 'defer_online_step') {
        deferredCount += 1;
        continue;
      }

      if (proposal.replacementSubTask) {
        queue.unshift(proposal.replacementSubTask);
      }
    }

    if (hasUnconfirmed || deferredCount > 0) {
      return finish(
        'completed_with_unconfirmed',
        `Finished with ${stepOutcomes.filter((o) => o.verified).length} verified, ${hasUnconfirmed ? 'unconfirmed step(s)' : ''}${deferredCount > 0 ? ` ${deferredCount} deferred offline step(s)` : ''}.`.trim()
      );
    }

    return finish(
      'completed_verified',
      `Completed and Stage 2 verified all ${plan.subTasks.length} sub-task(s) across ${plan.totalWaves} wave(s).`
    );
  } finally {
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
