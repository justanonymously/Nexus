/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 5
 * Approval-Gated Skill Improvement Bridge
 *
 * Connects verified Stage 5 automation execution feedback to the existing
 * Phase 4.7 Verified Skill Memory Store (`src/modules/autonomous/skillMemoryStore.ts`).
 *
 * SECURITY & TRUST INVARIANTS:
 *   - Learned procedures are NEVER promoted directly into Skill Memory.
 *   - Every candidate starts as `pending_approval` and requires explicit owner approval.
 *   - Unverified, unconfirmed, or failed evidence is strictly rejected.
 *   - Every step must map to a registered planner tool AND unified NMAI action (when native).
 *   - Approval gates (`requiresApproval`) are NEVER stripped during promotion.
 *   - Promoting a procedure NEVER auto-executes it.
 */

import { saveVerifiedSkill } from '../autonomous/skillMemoryStore.ts';
import type { ReusableSkillRecord } from '../autonomous/autonomousTypes.ts';
import { getToolDescriptor, isRegisteredTool } from '../planner/toolCatalog.ts';
import {
  resolvePlannerToolToCanonicalAction,
  resolveUnifiedAction,
} from './unifiedActionRegistry.ts';
import {
  NMAI_STAGE5_SCHEMA_VERSION,
  type LearnedProcedureCandidate,
  type LearnedProcedureStep,
} from './executionFeedbackTypes.ts';
import {
  getStage5StorageLimits,
  loadStage5Snapshot,
  sanitizeFeedbackText,
  saveStage5Snapshot,
} from './executionFeedbackStore.ts';

export interface ProposeLearnedProcedureInput {
  name: string;
  description: string;
  sourceWorkflowId?: string;
  sourceMacroId?: string;
  steps: LearnedProcedureStep[];
  successCriteria: string[];
  evidenceRecordIds: string[];
}

export interface ProposeCandidateResult {
  created: boolean;
  candidate?: LearnedProcedureCandidate;
  reason?: string;
}

export interface ApproveProcedureResult {
  ok: boolean;
  candidate?: LearnedProcedureCandidate;
  promotedSkill?: ReusableSkillRecord;
  reason?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Validates and stages a learned procedure candidate strictly as `pending_approval`.
 * Rejects unverified, empty, unregistered, or non-evidenced procedures.
 */
export function proposeLearnedProcedure(
  input: ProposeLearnedProcedureInput
): ProposeCandidateResult {
  const cleanName = sanitizeFeedbackText(input.name, 72).text ?? '';
  const cleanDesc = sanitizeFeedbackText(input.description, 240).text ?? '';

  if (!cleanName || input.steps.length === 0) {
    return {
      created: false,
      reason: 'Procedure name and at least one step are required.',
    };
  }

  if (input.successCriteria.length === 0) {
    return {
      created: false,
      reason: 'Explicit success criteria are required before proposing a reusable procedure.',
    };
  }

  const snap = loadStage5Snapshot();
  const evidenceRecords = input.evidenceRecordIds
    .map((id) => snap.records.find((r) => r.id === id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r));

  if (evidenceRecords.length === 0) {
    return {
      created: false,
      reason: 'At least one persisted Stage 5 execution feedback record is required as evidence.',
    };
  }

  const verifiedEvidence = evidenceRecords.filter(
    (r) => r.outcome === 'verified_success' || r.outcome === 'recovered_success'
  );
  if (verifiedEvidence.length === 0) {
    return {
      created: false,
      reason: 'Only verified or recovered execution evidence can propose a reusable procedure (dispatched, unconfirmed, or failed outcomes are rejected).',
    };
  }

  const hasUnverifiedFailureOnly = verifiedEvidence.length < evidenceRecords.filter((r) => r.outcome === 'verified_failure').length;
  if (hasUnverifiedFailureOnly) {
    return {
      created: false,
      reason: 'Referenced evidence contains more verified failures than verified successes; fix reliability before proposing.',
    };
  }

  const normalizedSteps: LearnedProcedureStep[] = [];
  for (const step of input.steps) {
    if (!isRegisteredTool(step.requiredTool)) {
      return {
        created: false,
        reason: `Unregistered planner tool "${step.requiredTool}" cannot enter learned procedures.`,
      };
    }

    const canonicalFromStep = step.canonicalActionId
      ? resolveUnifiedAction(step.canonicalActionId)?.canonicalActionId
      : resolvePlannerToolToCanonicalAction(step.requiredTool, step.label);

    if (step.canonicalActionId && !canonicalFromStep) {
      return {
        created: false,
        reason: `Action "${step.canonicalActionId}" is not registered in the NMAI Unified Action Registry.`,
      };
    }

    const toolDesc = getToolDescriptor(step.requiredTool);
    const actionDef = canonicalFromStep ? resolveUnifiedAction(canonicalFromStep) : null;
    const mustRequireApproval = Boolean(
      step.requiresApproval || toolDesc.requiresUserApproval || actionDef?.requiresApproval
    );

    normalizedSteps.push({
      id: step.id,
      label: sanitizeFeedbackText(step.label, 120).text ?? step.id,
      requiredTool: step.requiredTool,
      canonicalActionId: canonicalFromStep ?? step.requiredTool,
      dependencies: [...step.dependencies],
      expectedOutcome: sanitizeFeedbackText(step.expectedOutcome, 160).text ?? 'Verified step outcome.',
      requiresApproval: mustRequireApproval,
    });
  }

  const now = nowIso();
  const candidate: LearnedProcedureCandidate = {
    id: `cand-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    schemaVersion: NMAI_STAGE5_SCHEMA_VERSION,
    name: cleanName,
    description: cleanDesc || `Proposed from ${verifiedEvidence.length} verified automation record(s).`,
    sourceWorkflowId: input.sourceWorkflowId,
    sourceMacroId: input.sourceMacroId,
    steps: normalizedSteps,
    successCriteria: input.successCriteria
      .map((s) => sanitizeFeedbackText(s, 160).text)
      .filter((s): s is string => Boolean(s)),
    evidenceRecordIds: verifiedEvidence.map((r) => r.id),
    verifiedSuccessCount: verifiedEvidence.length,
    requiresApproval: normalizedSteps.some((s) => s.requiresApproval),
    status: 'pending_approval',
    createdAt: now,
    updatedAt: now,
  };

  const limits = getStage5StorageLimits();
  snap.candidates = [candidate, ...snap.candidates].slice(0, limits.maxCandidates);
  saveStage5Snapshot(snap);

  return { created: true, candidate };
}

/**
 * Explicitly approves (and promotes into Verified Skill Memory) or rejects a
 * staged learned procedure candidate. Never auto-executes promoted skills.
 */
export function approveAndPromoteProcedure(
  candidateId: string,
  decision: { approved: boolean; decisionNote?: string }
): ApproveProcedureResult {
  const snap = loadStage5Snapshot();
  const candidate = snap.candidates.find((c) => c.id === candidateId);
  if (!candidate) {
    return { ok: false, reason: `Learned procedure candidate "${candidateId}" not found.` };
  }

  if (candidate.status !== 'pending_approval') {
    return {
      ok: false,
      candidate,
      reason: `Candidate "${candidate.name}" was already resolved as "${candidate.status}".`,
    };
  }

  const cleanNote = sanitizeFeedbackText(decision.decisionNote, 200).text;

  if (!decision.approved) {
    candidate.status = 'rejected';
    candidate.decisionNote = cleanNote ?? 'Rejected by owner.';
    candidate.updatedAt = nowIso();
    saveStage5Snapshot(snap);
    return { ok: true, candidate };
  }

  // Re-verify every step against live tool catalog & registry at approval time
  for (const step of candidate.steps) {
    if (!isRegisteredTool(step.requiredTool)) {
      return {
        ok: false,
        candidate,
        reason: `Tool "${step.requiredTool}" is no longer registered; cannot promote.`,
      };
    }
  }

  if (candidate.verifiedSuccessCount <= 0 || candidate.evidenceRecordIds.length === 0) {
    return {
      ok: false,
      candidate,
      reason: 'Candidate lacks verified execution evidence; cannot promote.',
    };
  }

  const saved = saveVerifiedSkill({
    name: candidate.name,
    description: `${candidate.description} (Promoted with owner approval from NMAI Stage 5 feedback)`,
    ioContract: {
      requiredInputs: ['userGoal', 'plannerContext'],
      expectedOutputs: candidate.steps.map((s) => s.expectedOutcome),
    },
    preconditions: [
      'Required Android capabilities and permissions verified at runtime',
      'User approval gates remain enforced',
    ],
    steps: candidate.steps.map((s) => ({
      id: s.id,
      label: s.label,
      requiredTool: s.requiredTool,
      dependencies: [...s.dependencies],
      expectedOutcome: s.expectedOutcome,
      requiresApproval: s.requiresApproval,
    })),
    successCriteria: candidate.successCriteria,
    knownLimitations: [
      'Promoted via deterministic NMAI Stage 5 execution feedback (not neural model training).',
      'Re-validated against live tool availability and approval gates before execution.',
    ],
    verified: true,
  });

  if (!saved.saved || !saved.skill) {
    return {
      ok: false,
      candidate,
      reason: saved.reason ?? 'Skill Memory rejected promotion.',
    };
  }

  candidate.status = 'approved_promoted';
  candidate.promotedSkillId = saved.skill.id;
  candidate.decisionNote = cleanNote ?? 'Approved and promoted to Verified Skill Memory by owner.';
  candidate.updatedAt = nowIso();
  saveStage5Snapshot(snap);

  return {
    ok: true,
    candidate,
    promotedSkill: saved.skill,
  };
}

export function listLearnedProcedureCandidates(): LearnedProcedureCandidate[] {
  return [...loadStage5Snapshot().candidates];
}

export function getPendingProcedureApprovals(): LearnedProcedureCandidate[] {
  return loadStage5Snapshot().candidates.filter((c) => c.status === 'pending_approval');
}
