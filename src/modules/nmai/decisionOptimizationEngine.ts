/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 6
 * Context-Aware Decision Optimization, Verification Gating & Dynamic Replanning
 *
 * Strictly reuses:
 *   - Stage 5 `computeActionReliability`, `detectSelectorDrift`, `detectRecurringRecoveryPatterns`
 *   - Stage 5 `listLearnedProcedureCandidates` (to BLOCK unapproved candidates from execution!)
 *   - Stage 3 `resolveUnifiedAction` & `NmaiErrorCode`
 *   - Stage 2 `VerificationOutcomeState` (never treats `dispatched`/`executed` as verified!)
 *   - Phase 4.7 `loadSkills`, `validateSkillForExecution` (only `verified === true`)
 *   - Phase 4.1 `evaluateToolAvailability`, `getToolDescriptor`, `isRegisteredTool`
 *
 * Offline-first, deterministic, explainable. Never fabricates confidence scores.
 */

import { evaluateToolAvailability, getToolDescriptor, isRegisteredTool } from '../planner/toolCatalog.ts';
import { loadSkills, validateSkillForExecution } from '../autonomous/skillMemoryStore.ts';
import type { NmaiErrorCode } from './errorRecovery.ts';
import type { VerificationOutcomeState } from './verificationEngine.ts';
import { resolveUnifiedAction } from './unifiedActionRegistry.ts';
import {
  computeActionReliability,
  detectRecurringRecoveryPatterns,
  detectSelectorDrift,
} from './adaptiveReliabilityEngine.ts';
import { listLearnedProcedureCandidates } from './skillImprovementBridge.ts';
import type {
  ActionCandidate,
  DecisionContext,
  DecisionResult,
  DecomposedSubTask,
  EvaluatedActionCandidate,
  ReplanProposal,
  ReplanTriggerReason,
  VerificationAwareDecision,
} from './autonomousDecisionTypes.ts';

export const DEFAULT_MIN_SAFE_CONFIDENCE = 0.6;
export const DEFAULT_MAX_REPLANS = 2;

const NON_RETRYABLE_ERRORS = new Set<NmaiErrorCode>([
  'PERMISSION_DENIED',
  'PERMISSION_REQUIRED',
  'CANCELLED',
  'ABORT_NOT_INTERRUPTIBLE',
  'INVALID_ARGUMENT',
  'ACTION_NOT_FOUND',
]);

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Math.round(value * 1000) / 1000));
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Explicitly verifies whether a Stage 5 candidate or Phase 4.7 skill ID is
 * authorized for execution. Rejects pending or rejected Stage 5 candidates.
 */
export function verifyLearnedProcedureEligibility(params: {
  sourceSkillId?: string;
  sourceCandidateId?: string;
}): { eligible: boolean; reason: string; requiresApproval: boolean } {
  if (params.sourceCandidateId) {
    const candidate = listLearnedProcedureCandidates().find(
      (c) => c.id === params.sourceCandidateId
    );
    if (!candidate) {
      return {
        eligible: false,
        reason: `Stage 5 learned procedure candidate "${params.sourceCandidateId}" not found.`,
        requiresApproval: true,
      };
    }
    if (candidate.status !== 'approved_promoted') {
      return {
        eligible: false,
        reason: `Learned procedure "${candidate.name}" is "${candidate.status}" and has NOT been approved by the owner.`,
        requiresApproval: true,
      };
    }
  }

  if (params.sourceSkillId) {
    const skill = loadSkills().find((s) => s.id === params.sourceSkillId);
    if (!skill || skill.verified !== true) {
      return {
        eligible: false,
        reason: `Skill "${params.sourceSkillId}" is missing or unverified.`,
        requiresApproval: true,
      };
    }
    return {
      eligible: true,
      reason: `Verified skill "${skill.name}" is eligible for reuse.`,
      requiresApproval: skill.requiresApproval,
    };
  }

  return { eligible: true, reason: 'Standard registered action.', requiresApproval: false };
}

/**
 * Computes a deterministic, explainable evaluation of a single ActionCandidate
 * using Stage 5 verified reliability, selector drift, environment/permission
 * checks, and Phase 4.7 Skill Memory.
 *
 * Returns `confidence: null` when ZERO verified Stage 5 outcomes and NO verified
 * skill metrics exist (never fabricates a score).
 */
export function evaluateActionConfidence(
  candidate: ActionCandidate,
  context: DecisionContext
): EvaluatedActionCandidate {
  const blockedReasons: string[] = [];
  const cautionNotes: string[] = [];

  const actionDef = resolveUnifiedAction(candidate.canonicalActionId);
  const toolId = candidate.requiredTool;
  const toolDesc = toolId && isRegisteredTool(toolId) ? getToolDescriptor(toolId) : null;

  let requiresApproval = Boolean(
    candidate.requiresApproval ||
      actionDef?.requiresApproval ||
      toolDesc?.requiresUserApproval ||
      candidate.destructive ||
      actionDef?.destructive
  );

  // 1. Guard: block unapproved Stage 5 candidates / unverified skills
  const procCheck = verifyLearnedProcedureEligibility({
    sourceSkillId: candidate.sourceSkillId,
    sourceCandidateId: candidate.sourceCandidateId,
  });
  if (!procCheck.eligible) {
    blockedReasons.push(procCheck.reason);
  }
  if (procCheck.requiresApproval) {
    requiresApproval = true;
  }

  // 2. Guard: unknown action / unregistered tool
  if (!actionDef && !toolDesc) {
    blockedReasons.push(
      `Action "${candidate.canonicalActionId}" is not registered in the NMAI Unified Action Registry.`
    );
  }

  // 3. Guard: runtime environment, network, and permission availability
  let environmentPenalty = 0;
  if (actionDef) {
    if (actionDef.environment === 'android-apk' && !context.plannerContext.isNativeAndroid) {
      blockedReasons.push(`${actionDef.canonicalActionId} requires the native Android APK.`);
    }
    const perms = context.plannerContext.permissions;
    if (perms) {
      for (const perm of actionDef.requiredPermissions) {
        const lower = perm.toLowerCase();
        if (lower.includes('accessibility') && perms.accessibility === false) {
          blockedReasons.push(`Missing required Accessibility permission for ${actionDef.canonicalActionId}.`);
        }
        if (lower.includes('record_audio') && perms.microphone === false) {
          blockedReasons.push(`Missing required Microphone permission for ${actionDef.canonicalActionId}.`);
        }
        if (lower.includes('camera') && perms.camera === false) {
          blockedReasons.push(`Missing required Camera permission for ${actionDef.canonicalActionId}.`);
        }
        if (lower.includes('notification_listener') && perms.notifications === false) {
          blockedReasons.push(`Missing required Notification Listener permission for ${actionDef.canonicalActionId}.`);
        }
      }
    }
  }

  if (toolId) {
    const avail = evaluateToolAvailability(toolId, context.plannerContext);
    if (avail.state !== 'available') {
      blockedReasons.push(avail.reason);
    }
  }

  // App installation check
  const targetPkg = candidate.appPackage ?? context.appPackage;
  if (targetPkg && context.installedPackages && context.installedPackages[targetPkg] === false) {
    blockedReasons.push(`Target app "${targetPkg}" is not installed on this device.`);
  }

  // 4. Skill Memory backing (only strictly verified skills)
  let skillBonus = 0;
  let skillVerifiedSamples = 0;
  if (candidate.sourceSkillId && procCheck.eligible) {
    const skill = loadSkills().find((s) => s.id === candidate.sourceSkillId);
    if (skill && skill.verified === true) {
      const check = validateSkillForExecution(skill, context.plannerContext);
      if (!check.eligible) {
        blockedReasons.push(...check.blockedReasons);
      } else {
        skillVerifiedSamples = skill.metrics.successCount + skill.metrics.failureCount;
        const skillRate =
          skillVerifiedSamples > 0 ? skill.metrics.successCount / skillVerifiedSamples : 0;
        skillBonus = Math.round(skillRate * 0.08 * 1000) / 1000;
        if (check.requiresApproval) requiresApproval = true;
      }
    }
  }

  // 5. Stage 5 reliability statistics (NEVER counts dispatched/executed/unconfirmed as success)
  const allStats = context.reliabilityStats ?? computeActionReliability({ appPackage: targetPkg });
  const stat =
    allStats.find(
      (s) =>
        s.canonicalActionId === candidate.canonicalActionId &&
        (s.appPackage === targetPkg || (!s.appPackage && !targetPkg))
    ) ?? allStats.find((s) => s.canonicalActionId === candidate.canonicalActionId);

  const verifiedSampleSize = stat
    ? stat.verifiedSuccessCount + stat.recoveredSuccessCount + stat.verifiedFailureCount
    : 0;
  const verifiedSuccessRate = stat ? stat.verifiedSuccessRate : null;

  // 6. Stage 5 selector drift penalty
  const allDrift =
    context.driftedSelectors ?? detectSelectorDrift({ onlyDrifted: true, appPackage: targetPkg });
  const selectorToCheck = candidate.selectorKey ?? context.selectorKey;
  const driftMatch = allDrift.find(
    (d) =>
      d.canonicalActionId === candidate.canonicalActionId &&
      (!selectorToCheck || d.selectorKey === selectorToCheck)
  );
  let driftPenalty = 0;
  if (driftMatch) {
    driftPenalty = driftMatch.recommendation === 'reidentify_selector' ? 0.35 : 0.25;
    cautionNotes.push(
      `Selector drift detected (${driftMatch.driftReason ?? 'UI shift'}); recommendation: ${driftMatch.recommendation}.`
    );
  } else if (candidate.selectorStrategy === 'coordinates') {
    environmentPenalty = 0.08;
    cautionNotes.push('Coordinate-based selector is more brittle than a stable resource view ID.');
  }

  // 7. Recovery adjustment & trend cautions
  let recoveryAdjustment = 0;
  if (stat) {
    if (stat.recentTrend === 'degrading') {
      recoveryAdjustment -= 0.1;
      cautionNotes.push(`Reliability trend is degrading for ${candidate.canonicalActionId}.`);
    } else if (stat.recentTrend === 'improving') {
      recoveryAdjustment += 0.05;
    }
    if (stat.repeatedlyFailing) {
      cautionNotes.push(
        `${candidate.canonicalActionId} recorded ${stat.verifiedFailureCount} verified failure(s).`
      );
    }
    if (stat.unconfirmedCount > 0 && stat.verifiedSuccessRate === null) {
      cautionNotes.push(
        `Only ${stat.unconfirmedCount} unconfirmed outcome(s) exist; no verified success rate available.`
      );
    }
  }

  // 8. Compute honest confidence (null when zero verified evidence exists)
  const totalEvidence = verifiedSampleSize + skillVerifiedSamples;
  let confidence: number | null = null;
  let confidenceLabel: EvaluatedActionCandidate['confidenceLabel'] = 'insufficient_evidence';
  let basis = 'No verified Stage 5 runs or verified skill metrics yet (confidence is null, never fabricated).';

  if (verifiedSuccessRate !== null) {
    confidence = clamp01(
      verifiedSuccessRate - driftPenalty - environmentPenalty + skillBonus + recoveryAdjustment
    );
    basis = `verifiedSuccessRate=${verifiedSuccessRate} (n=${verifiedSampleSize}), driftPenalty=${driftPenalty}, envPenalty=${environmentPenalty}, skillBonus=${skillBonus}, trendAdj=${recoveryAdjustment}`;
  } else if (skillVerifiedSamples > 0) {
    const skill = loadSkills().find((s) => s.id === candidate.sourceSkillId);
    const rate = skill
      ? skill.metrics.successCount / Math.max(1, skill.metrics.successCount + skill.metrics.failureCount)
      : 0;
    confidence = clamp01(rate - driftPenalty - environmentPenalty);
    basis = `verifiedSkillRate=${Math.round(rate * 1000) / 1000} (n=${skillVerifiedSamples}), driftPenalty=${driftPenalty}, envPenalty=${environmentPenalty}`;
  }

  if (confidence !== null) {
    if (confidence >= 0.8) confidenceLabel = 'high';
    else if (confidence >= 0.55) confidenceLabel = 'moderate';
    else confidenceLabel = 'low';
  }

  const eligible = blockedReasons.length === 0;

  return {
    candidate,
    eligible,
    confidence,
    confidenceLabel,
    requiresApproval,
    blockedReasons,
    cautionNotes,
    breakdown: {
      evidenceSampleSize: totalEvidence,
      verifiedSuccessRate,
      driftPenalty,
      skillBonus,
      environmentPenalty,
      recoveryAdjustment,
      basis,
    },
  };
}

/**
 * Selects the optimal eligible action candidate deterministically using
 * Stage 5 reliability, drift avoidance, safety/approval gates, and permissions.
 */
export function selectOptimalAction(
  candidates: ActionCandidate[],
  context: DecisionContext
): DecisionResult {
  const decidedAt = nowIso();
  const minSafe = context.minSafeConfidence ?? DEFAULT_MIN_SAFE_CONFIDENCE;

  if (candidates.length === 0) {
    return {
      outcome: 'blocked',
      selected: null,
      alternatives: [],
      reason: 'No action candidates provided.',
      approvalRequired: false,
      verificationNote: 'Stage 2 verification required before any execution can be marked complete.',
      isModelWeightTraining: false,
      decidedAt,
    };
  }

  const evaluated = candidates.map((c) => evaluateActionConfidence(c, context));
  const eligible = evaluated.filter((e) => e.eligible);

  if (eligible.length === 0) {
    const reasons = evaluated
      .flatMap((e) => e.blockedReasons)
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .join('; ');
    return {
      outcome: 'blocked',
      selected: null,
      alternatives: evaluated,
      reason: reasons || 'All candidate actions are blocked by environment, permissions, or approval policy.',
      approvalRequired: evaluated.some((e) => e.requiresApproval),
      verificationNote: 'No action executed; blocked cleanly before dispatch.',
      isModelWeightTraining: false,
      decidedAt,
    };
  }

  // Deterministic ranking:
  // 1. Prefer candidates without selector drift
  // 2. Prefer higher verified confidence (null ranks below positive verified score, above 0.35 failing)
  // 3. Prefer non-destructive, non-coordinate actions as tie-breaker
  const rankValue = (e: EvaluatedActionCandidate): number => {
    const base = e.confidence ?? 0.5;
    const driftPenalty = e.breakdown.driftPenalty > 0 ? 0.25 : 0;
    const viewIdBonus = e.candidate.selectorStrategy === 'view_id' ? 0.05 : 0;
    const nonDestructiveBonus = e.candidate.destructive ? -0.1 : 0.02;
    return base - driftPenalty + viewIdBonus + nonDestructiveBonus;
  };

  const sorted = [...eligible].sort((a, b) => rankValue(b) - rankValue(a));
  const winner = sorted[0];
  const alternatives = sorted.slice(1);
  const originalFirst = evaluated[0];
  const fellBack =
    winner.candidate.id !== originalFirst.candidate.id &&
    (!originalFirst.eligible || originalFirst.breakdown.driftPenalty > 0 || (originalFirst.confidence ?? 1) < minSafe);

  const needsApproval = winner.requiresApproval && !context.userApproved;

  let outcome: DecisionResult['outcome'] = 'proceed';
  let reason = `Selected "${winner.candidate.label}" (${winner.candidate.canonicalActionId}).`;

  if (needsApproval) {
    outcome = 'require_approval';
    reason = `Selected "${winner.candidate.label}", but explicit owner approval is required before execution.`;
  } else if (fellBack) {
    outcome = 'fallback_alternative';
    reason = `Switched from "${originalFirst.candidate.label}" to more reliable eligible alternative "${winner.candidate.label}".`;
  } else if (winner.confidence === null || winner.confidence < minSafe || winner.cautionNotes.length > 0) {
    outcome = 'proceed_with_caution';
    reason =
      winner.confidence === null
        ? `Insufficient verified Stage 5 evidence for "${winner.candidate.label}"; proceeding cautiously with Stage 2 verification required.`
        : `Selected "${winner.candidate.label}" with confidence ${winner.confidence} (< ${minSafe} or with caution notes).`;
  }

  return {
    outcome,
    selected: winner,
    alternatives,
    reason,
    approvalRequired: needsApproval,
    verificationNote: 'Stage 2 verification required: dispatched/executed alone will never count as verified success.',
    isModelWeightTraining: false,
    decidedAt,
  };
}

/**
 * Strictly maps Stage 2 VerificationOutcomeState to a Stage 6 decision.
 * NEVER treats `dispatched` or `executed` as `verified_complete`.
 */
export function evaluateVerificationAwareDecision(params: {
  verificationStatus: VerificationOutcomeState;
  cancelled?: boolean;
  errorCode?: NmaiErrorCode;
}): {
  decision: VerificationAwareDecision;
  countsAsVerifiedSuccess: boolean;
  reason: string;
} {
  if (params.cancelled || params.errorCode === 'CANCELLED' || params.errorCode === 'ABORT_NOT_INTERRUPTIBLE') {
    return {
      decision: 'cancelled_stop',
      countsAsVerifiedSuccess: false,
      reason: 'Execution was cancelled; stop immediately without retrying.',
    };
  }

  if (params.verificationStatus === 'verified' && !params.errorCode) {
    return {
      decision: 'verified_complete',
      countsAsVerifiedSuccess: true,
      reason: 'Stage 2 readback verified the expected postcondition with evidence.',
    };
  }

  if (
    params.verificationStatus === 'dispatched' ||
    params.verificationStatus === 'executed' ||
    params.verificationStatus === 'unconfirmed'
  ) {
    return {
      decision: 'unconfirmed_hold',
      countsAsVerifiedSuccess: false,
      reason: `Stage 2 outcome is "${params.verificationStatus}"; NOT counted as verified success. Hold or ask user confirmation.`,
    };
  }

  return {
    decision: 'failed_replan',
    countsAsVerifiedSuccess: false,
    reason: `Execution failed (${params.errorCode ?? params.verificationStatus}); eligible for bounded dynamic replanning.`,
  };
}

/**
 * Generates a bounded dynamic replan proposal after a step fails, drifts, or
 * becomes unavailable. Strictly respects `maxReplans`, permissions, and
 * approval gates; never blind-retries drifted selectors or destructive steps.
 */
export function planDynamicReplan(params: {
  failedSubTask: DecomposedSubTask;
  remainingSubTasks: DecomposedSubTask[];
  errorCode?: NmaiErrorCode;
  verificationStatus: VerificationOutcomeState;
  replanAttempt: number;
  maxReplans?: number;
  context: DecisionContext;
}): ReplanProposal {
  const maxReplans = params.maxReplans ?? DEFAULT_MAX_REPLANS;
  const remainingSubTaskIds = params.remainingSubTasks.map((s) => s.id);
  const code = params.errorCode;

  const baseHalt = (trigger: ReplanTriggerReason, reason: string, strategy: ReplanProposal['recoveryStrategy'] = 'none'): ReplanProposal => ({
    shouldReplan: false,
    trigger,
    action: 'halt',
    recoveryStrategy: strategy,
    remainingSubTaskIds,
    approvalRequired: false,
    reason,
    replanAttempt: params.replanAttempt,
    maxReplans,
  });

  if (code === 'CANCELLED' || code === 'ABORT_NOT_INTERRUPTIBLE') {
    return baseHalt('cancelled', 'Action was cancelled; replanning halted.');
  }

  if (code === 'PERMISSION_DENIED' || code === 'PERMISSION_REQUIRED') {
    return {
      shouldReplan: false,
      trigger: 'permission_blocked',
      action: 'request_user_action',
      recoveryStrategy: 'request_user_action',
      remainingSubTaskIds,
      approvalRequired: true,
      reason: `Permission required for "${params.failedSubTask.label}"; user must grant access before retrying.`,
      replanAttempt: params.replanAttempt,
      maxReplans,
    };
  }

  if (params.replanAttempt >= maxReplans) {
    return baseHalt(
      'action_failed',
      `Reached bounded replan limit (${maxReplans}/${maxReplans}); halting safely without blind retries.`,
      'explain_limitation'
    );
  }

  if (code && NON_RETRYABLE_ERRORS.has(code)) {
    return baseHalt('action_failed', `Non-retryable error "${code}" on "${params.failedSubTask.label}".`);
  }

  // Verification unconfirmed (dispatched/executed/unconfirmed) — never blind-retry side effects
  if (
    params.verificationStatus === 'dispatched' ||
    params.verificationStatus === 'executed' ||
    params.verificationStatus === 'unconfirmed'
  ) {
    return {
      shouldReplan: false,
      trigger: 'verification_unconfirmed',
      action: 'halt',
      recoveryStrategy: 'surface_unverified_evidence',
      remainingSubTaskIds,
      approvalRequired: false,
      reason: `Outcome "${params.verificationStatus}" cannot be verified; refusing to blindly re-dispatch "${params.failedSubTask.label}".`,
      replanAttempt: params.replanAttempt,
      maxReplans,
    };
  }

  // Selector drift / UI changed -> substitute view_id or request selector re-identification
  if (code === 'SELECTOR_NOT_FOUND' || code === 'UI_CHANGED') {
    const canSubstituteClickId =
      params.failedSubTask.canonicalActionId === 'accessibility.element.click_text' ||
      params.failedSubTask.canonicalActionId === 'accessibility.element.click_at';

    if (canSubstituteClickId) {
      const replacement: DecomposedSubTask = {
        ...params.failedSubTask,
        id: `${params.failedSubTask.id}-replan-${params.replanAttempt + 1}`,
        canonicalActionId: 'accessibility.element.click_id',
        label: `${params.failedSubTask.label} (re-identified via view ID)`,
        requiresApproval: true,
        note: `Replanned after ${code}: switched from brittle selector to resource view ID.`,
      };
      return {
        shouldReplan: true,
        trigger: 'selector_drift',
        action: 'substitute_action',
        replacementSubTask: replacement,
        recoveryStrategy: 'refresh_screen_and_reassess',
        remainingSubTaskIds,
        approvalRequired: true,
        reason: `Selector drift (${code}) detected; proposing view-ID substitution with explicit approval instead of blind retry.`,
        replanAttempt: params.replanAttempt + 1,
        maxReplans,
      };
    }

    return {
      shouldReplan: false,
      trigger: 'selector_drift',
      action: 'request_reidentify_selector',
      recoveryStrategy: 'stop_and_refresh_ui',
      remainingSubTaskIds,
      approvalRequired: true,
      reason: `UI/selector drift (${code}) on "${params.failedSubTask.canonicalActionId ?? params.failedSubTask.label}"; inspect live screen and re-identify selector.`,
      replanAttempt: params.replanAttempt + 1,
      maxReplans,
    };
  }

  // Network unavailable -> defer online-only step while preserving offline steps
  if (code === 'NETWORK_UNAVAILABLE' || !params.context.plannerContext.isOnline) {
    if (params.failedSubTask.requiresNetwork) {
      return {
        shouldReplan: true,
        trigger: 'offline_mode',
        action: 'defer_online_step',
        recoveryStrategy: 'explain_limitation',
        remainingSubTaskIds: remainingSubTaskIds.filter((id) => id !== params.failedSubTask.id),
        approvalRequired: false,
        reason: `Device is offline; deferred online-only step "${params.failedSubTask.label}" and kept offline-capable steps.`,
        replanAttempt: params.replanAttempt + 1,
        maxReplans,
      };
    }
  }

  // App missing -> suggest discovery / alternative
  if (code === 'APP_NOT_INSTALLED') {
    return {
      shouldReplan: false,
      trigger: 'app_unavailable',
      action: 'request_user_action',
      recoveryStrategy: 'suggest_app_discovery',
      remainingSubTaskIds,
      approvalRequired: false,
      reason: `Target app for "${params.failedSubTask.label}" is not installed; cannot proceed automatically.`,
      replanAttempt: params.replanAttempt + 1,
      maxReplans,
    };
  }

  // Transient timeout on non-destructive, non-approval-gated action -> consult Stage 5 recovery patterns
  if (code === 'TIMEOUT' && !params.failedSubTask.destructive) {
    const patterns = detectRecurringRecoveryPatterns(1);
    const matching = patterns.find(
      (p) =>
        p.canonicalActionId === params.failedSubTask.canonicalActionId &&
        p.errorCode === 'TIMEOUT' &&
        p.recoverySuccessRate >= 0.5
    );
    const strategy: ReplanProposal['recoveryStrategy'] = matching?.strategy ?? 'retry_with_backoff';
    return {
      shouldReplan: true,
      trigger: 'timeout_transient',
      action: 'retry_with_strategy',
      replacementSubTask: {
        ...params.failedSubTask,
        id: `${params.failedSubTask.id}-retry-${params.replanAttempt + 1}`,
        note: `Bounded retry via Stage 5 strategy "${strategy}".`,
      },
      recoveryStrategy: strategy,
      remainingSubTaskIds,
      approvalRequired: params.failedSubTask.requiresApproval,
      reason: matching
        ? `Transient TIMEOUT; Stage 5 shows "${strategy}" recovered ${matching.recoveredCount}/${matching.recoveredCount + matching.failedCount} prior run(s).`
        : `Transient TIMEOUT on non-destructive action; allowing bounded retry (${params.replanAttempt + 1}/${maxReplans}).`,
      replanAttempt: params.replanAttempt + 1,
      maxReplans,
    };
  }

  return baseHalt(
    'action_failed',
    `No safe automatic alternative found for "${params.failedSubTask.label}" (${code ?? params.verificationStatus}).`
  );
}
