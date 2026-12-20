/**
 * NEXUS Phase 4.7 — Verified Skill Memory Store
 *
 * Stores ONLY verified reusable procedures with explicit capability requirements,
 * input/output contracts, preconditions, success criteria, known limitations, and
 * historical success metrics.
 *
 * Security Invariants:
 *   - Unverified procedures or failed executions are NEVER saved as verified skills.
 *   - Saved skills NEVER bypass security guardrails, Trust L1/L2/L3 approval gates,
 *     or current runtime tool/permission checks.
 */

import type { PlannerContext, TaskToolId } from '../planner/taskPlannerTypes';
import { evaluateToolAvailability, getToolDescriptor, isRegisteredTool } from '../planner/toolCatalog';
import { detectSensitiveAction } from '../safety/safetyGuardrails';
import type {
  PersistentAutonomousTask,
  ReusableSkillRecord,
  SkillContractIO,
  SkillExecutionStep,
} from './autonomousTypes';

const SKILLS_STORAGE_KEY = 'nexus_autonomous_skills_v1';
const MAX_SKILLS = 40;

function hasStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function loadSkills(): ReusableSkillRecord[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(SKILLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (s): s is ReusableSkillRecord =>
        Boolean(s && typeof s === 'object' && (s as ReusableSkillRecord).verified === true)
    );
  } catch {
    return [];
  }
}

export function saveSkills(skills: ReusableSkillRecord[]): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(
      SKILLS_STORAGE_KEY,
      JSON.stringify(skills.slice(0, MAX_SKILLS))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearSkills(): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.removeItem(SKILLS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function deleteSkill(skillId: string): ReusableSkillRecord[] {
  const next = loadSkills().filter((s) => s.id !== skillId);
  saveSkills(next);
  return next;
}

function stepRequiresSecurityApproval(step: SkillExecutionStep): boolean {
  if (step.requiresApproval) return true;
  if (!isRegisteredTool(step.requiredTool)) return true;
  if (getToolDescriptor(step.requiredTool).requiresUserApproval) return true;
  return detectSensitiveAction(step.label).sensitive;
}

/**
 * Persist a verified procedure into Skill Memory.
 * Rejects unverified, empty, or contract-incomplete skills.
 */
export function saveVerifiedSkill(params: {
  id?: string;
  name: string;
  description: string;
  ioContract: SkillContractIO;
  preconditions: string[];
  steps: SkillExecutionStep[];
  successCriteria: string[];
  knownLimitations?: string[];
  verified: boolean;
  initialDurationMs?: number;
}): { saved: boolean; skill?: ReusableSkillRecord; reason?: string } {
  if (!params.verified) {
    return { saved: false, reason: 'Only verified procedures may be saved to Skill Memory.' };
  }
  const cleanName = params.name.trim();
  if (!cleanName || params.steps.length === 0) {
    return { saved: false, reason: 'Skill name and at least one verified execution step are required.' };
  }
  if (params.successCriteria.length === 0) {
    return { saved: false, reason: 'Skill must declare explicit success criteria.' };
  }

  for (const step of params.steps) {
    if (!isRegisteredTool(step.requiredTool)) {
      return { saved: false, reason: `Unregistered tool "${step.requiredTool}" cannot enter Skill Memory.` };
    }
  }

  // Enforce strict security flags: never allow saved skill to strip approval requirements
  const normalizedSteps: SkillExecutionStep[] = params.steps.map((s) => ({
    ...s,
    requiresApproval: stepRequiresSecurityApproval(s),
  }));
  const requiresApproval = normalizedSteps.some((s) => s.requiresApproval);
  const requiredCapabilities = Array.from(
    new Set(normalizedSteps.map((s) => s.requiredTool))
  );

  const now = new Date().toISOString();
  const skills = loadSkills();
  const existingIdx = skills.findIndex(
    (s) => s.id === params.id || s.name.toLowerCase() === cleanName.toLowerCase()
  );

  if (existingIdx >= 0) {
    const existing = skills[existingIdx];
    const updated: ReusableSkillRecord = {
      ...existing,
      description: params.description.trim() || existing.description,
      requiredCapabilities,
      ioContract: params.ioContract,
      preconditions: params.preconditions,
      steps: normalizedSteps,
      successCriteria: params.successCriteria,
      knownLimitations: params.knownLimitations ?? existing.knownLimitations,
      requiresApproval,
      metrics: {
        ...existing.metrics,
        successCount: existing.metrics.successCount + 1,
        avgDurationMs:
          params.initialDurationMs !== undefined
            ? Math.round((existing.metrics.avgDurationMs + params.initialDurationMs) / 2)
            : existing.metrics.avgDurationMs,
        lastVerifiedAt: now,
        lastRunStatus: 'completed',
      },
      updatedAt: now,
    };
    skills[existingIdx] = updated;
    saveSkills(skills);
    return { saved: true, skill: updated };
  }

  const created: ReusableSkillRecord = {
    id: params.id || `skill-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    schemaVersion: 1,
    name: cleanName,
    description: params.description.trim(),
    requiredCapabilities,
    ioContract: params.ioContract,
    preconditions: params.preconditions,
    steps: normalizedSteps,
    successCriteria: params.successCriteria,
    knownLimitations: params.knownLimitations ?? [],
    verified: true,
    requiresApproval,
    metrics: {
      successCount: 1,
      failureCount: 0,
      avgDurationMs: Math.max(0, Math.round(params.initialDurationMs ?? 0)),
      lastVerifiedAt: now,
      lastRunStatus: 'completed',
    },
    createdAt: now,
    updatedAt: now,
  };

  saveSkills([created, ...skills]);
  return { saved: true, skill: created };
}

/**
 * Promote a completed, verified autonomous task into reusable Skill Memory.
 */
export function saveSkillFromCompletedTask(
  task: PersistentAutonomousTask
): { saved: boolean; skill?: ReusableSkillRecord; reason?: string } {
  if (task.status !== 'completed' || !task.verificationPassed) {
    return {
      saved: false,
      reason: 'Task must finish completed with passed verification before promoting to Skill Memory.',
    };
  }

  const toolSteps: SkillExecutionStep[] = task.workflow.nodes
    .filter((n) => n.kind === 'tool' && n.requiredTool && task.nodeRecords[n.id]?.status === 'SUCCESS')
    .map((n) => ({
      id: n.id,
      label: n.label,
      requiredTool: n.requiredTool!,
      dependencies: [...n.dependencies],
      expectedOutcome: n.expectedOutcome,
      requiresApproval: Boolean(
        n.requiresApproval ||
          (n.requiredTool && isRegisteredTool(n.requiredTool) && getToolDescriptor(n.requiredTool).requiresUserApproval) ||
          detectSensitiveAction(n.label).sensitive
      ),
    }));

  if (toolSteps.length === 0) {
    return { saved: false, reason: 'Completed task contained no verified tool steps.' };
  }

  const durations = Object.values(task.nodeRecords)
    .map((r) => r.durationMs ?? 0)
    .reduce((a, b) => a + b, 0);

  return saveVerifiedSkill({
    name: task.goal.slice(0, 72),
    description: `Verified procedure learned from task ${task.id} (${toolSteps.length} steps).`,
    ioContract: {
      requiredInputs: ['userGoal', 'plannerContext'],
      expectedOutputs: toolSteps.map((s) => s.expectedOutcome),
    },
    preconditions: ['All required capabilities available in current environment', 'Approval gates respected'],
    steps: toolSteps,
    successCriteria: [
      'Every step outputs verified=true',
      `Verification confidence >= ${Math.round(task.verificationConfidence * 100)}%`,
    ],
    knownLimitations: toolSteps.some((s) => {
      const d = getToolDescriptor(s.requiredTool);
      return d.requiresNativeAndroid;
    })
      ? ['Includes native Android capability requiring installed APK']
      : [],
    verified: true,
    initialDurationMs: durations,
  });
}

export function recordSkillOutcome(
  skillId: string,
  ok: boolean,
  durationMs: number
): void {
  const skills = loadSkills();
  const idx = skills.findIndex((s) => s.id === skillId);
  if (idx < 0) return;
  const target = skills[idx];
  const totalRuns = target.metrics.successCount + target.metrics.failureCount + 1;
  target.metrics = {
    ...target.metrics,
    successCount: target.metrics.successCount + (ok ? 1 : 0),
    failureCount: target.metrics.failureCount + (ok ? 0 : 1),
    avgDurationMs: Math.round(
      (target.metrics.avgDurationMs * (totalRuns - 1) + Math.max(0, durationMs)) / totalRuns
    ),
    lastVerifiedAt: ok ? new Date().toISOString() : target.metrics.lastVerifiedAt,
    lastRunStatus: ok ? 'completed' : 'failed',
  };
  target.updatedAt = new Date().toISOString();
  saveSkills(skills);
}

/**
 * Re-validate every capability & security precondition of a saved skill before reuse.
 * Learned skills can NEVER bypass runtime permission or approval rules.
 */
export function validateSkillForExecution(
  skill: ReusableSkillRecord,
  context: PlannerContext
): {
  eligible: boolean;
  requiresApproval: boolean;
  blockedReasons: string[];
  requiredCapabilities: TaskToolId[];
} {
  const blockedReasons: string[] = [];
  let requiresApproval = skill.requiresApproval;

  for (const cap of skill.requiredCapabilities) {
    if (!isRegisteredTool(cap)) {
      blockedReasons.push(`Capability "${cap}" is not registered.`);
      continue;
    }
    const avail = evaluateToolAvailability(cap, context);
    if (avail.state !== 'available') {
      blockedReasons.push(`${cap}: ${avail.reason}`);
    }
    if (getToolDescriptor(cap).requiresUserApproval) {
      requiresApproval = true;
    }
  }

  for (const step of skill.steps) {
    if (stepRequiresSecurityApproval(step)) {
      requiresApproval = true;
    }
  }

  return {
    eligible: blockedReasons.length === 0,
    requiresApproval,
    blockedReasons,
    requiredCapabilities: skill.requiredCapabilities,
  };
}

export function findMatchingSkills(query: string, limit = 3): ReusableSkillRecord[] {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2);
  if (tokens.length === 0) return [];

  const skills = loadSkills();
  return skills
    .map((skill) => {
      const hay = `${skill.name} ${skill.description} ${skill.requiredCapabilities.join(' ')}`.toLowerCase();
      const hits = tokens.filter((t) => hay.includes(t)).length;
      const reliability =
        skill.metrics.successCount /
        Math.max(1, skill.metrics.successCount + skill.metrics.failureCount);
      return { skill, score: hits * 2 + reliability };
    })
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.skill);
}
