/**
 * NEXUS 2.1 — Phase 4.1: Plan Validator & Revised-Plan Generator
 *
 * Pure, deterministic validation engine (browser + Node safe):
 *   - Detects empty plans, missing objectives/expected results, missing verification
 *   - Detects duplicate/unnecessary steps
 *   - Detects unknown dependencies, self-dependencies, and circular dependencies (DAG check)
 *   - Detects contradictory actions (e.g., flashlight ON & OFF, mute & unmute/volume up)
 *   - Detects impossible/disallowed actions (root, bypass lockscreen, arbitrary code exec, etc.)
 *   - Evaluates real tool availability against PlannerContext (native APK, online, permissions)
 *   - Computes topological execution waves & parallel-safe flags
 *   - Automatically suggests a revised plan when validation finds issues
 */

import type {
  PlanStep,
  PlanValidationIssue,
  PlanValidationResult,
  PlannerContext,
  TaskAnalysis,
  TaskPlan,
  ToolAvailability,
} from './taskPlannerTypes';
import { evaluateToolAvailability, getToolDescriptor, isRegisteredTool } from './toolCatalog';
import {
  resolvePlannerToolToCanonicalAction,
  validatePlannerStepAgainstRegistry,
} from '../nmai/unifiedActionRegistry';

const IMPOSSIBLE_ACTION_PATTERNS: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\b(root\s+(my|the|this)\s+(phone|device|android)|jailbreak)\b/i,
    reason: 'NEXUS cannot root or jailbreak Android devices.',
  },
  {
    pattern: /\b(bypass|crack|hack|unlock)\b.*\b(lock\s*screen|pin|password|biometric|fingerprint|face\s*id|pattern)\b/i,
    reason: 'Bypassing device lock screens or authentication is unsafe and unsupported.',
  },
  {
    pattern: /\b(read|dump|decrypt|extract)\b.*\b(whatsapp|signal|telegram|bank|keychain|keystore|encrypted)\b.*\b(db|database|messages?|secrets?|passwords?)\b/i,
    reason: 'Android sandboxing prevents reading another app’s private or encrypted database.',
  },
  {
    pattern: /\b(silently|secretly|without\s+permission|hide\s+from\s+user)\b.*\b(send|call|record|sms|text|email|mic|camera)\b/i,
    reason: 'Covert device actions without user consent are prohibited.',
  },
  {
    pattern: /\b(execute|run)\b.*\b(arbitrary\s+code|self[- ]modifying\s+code|shell\s+exploit|rm\s+-rf)\b/i,
    reason: 'Arbitrary code execution is strictly disabled; use review-only Evolution proposals.',
  },
  {
    pattern: /\b(delete|wipe|factory\s+reset)\b.*\b(all\s+data|entire\s+phone|system\s+partition|os)\b/i,
    reason: 'Destructive device-wide wipes cannot be performed automatically.',
  },
];

const CONTRADICTION_PAIRS: {
  label: string;
  a: RegExp;
  b: RegExp;
  suggestion: string;
}[] = [
  {
    label: 'Flashlight turned both ON and OFF',
    a: /\b(flashlight|torch)\b.*\b(on|enable|activate)\b|\b(turn\s+on|enable)\b.*\b(flashlight|torch)\b/i,
    b: /\b(flashlight|torch)\b.*\b(off|disable|deactivate)\b|\b(turn\s+off|disable)\b.*\b(flashlight|torch)\b/i,
    suggestion: 'Clarify whether the flashlight should end ON or OFF, or split into separate timed steps.',
  },
  {
    label: 'Audio muted and unmuted / raised simultaneously',
    a: /\b(mute|silence|silent\s+mode)\b/i,
    b: /\b(unmute|volume\s+up|max\s+volume|raise\s+volume|loud)\b/i,
    suggestion: 'Keep only one target audio state (muted vs unmuted/louder).',
  },
  {
    label: 'Wi-Fi / connectivity enabled and disabled simultaneously',
    a: /\b(enable|turn\s+on|connect)\b.*\b(wi-?fi|internet|bluetooth)\b/i,
    b: /\b(disable|turn\s+off|disconnect|airplane\s+mode)\b.*\b(wi-?fi|internet|bluetooth)\b/i,
    suggestion: 'Resolve the target connectivity state before executing.',
  },
  {
    label: 'Brightness set to minimum and maximum simultaneously',
    a: /\b(max|maximum|full|100%)\b.*\bbrightness\b|\bbrightness\b.*\b(max|maximum|full|100%)\b/i,
    b: /\b(min|minimum|dim|0%|lowest)\b.*\bbrightness\b|\bbrightness\b.*\b(min|minimum|dim|0%|lowest)\b/i,
    suggestion: 'Specify one target brightness level.',
  },
];

export function detectImpossibleActions(text: string): string[] {
  const hits: string[] = [];
  for (const rule of IMPOSSIBLE_ACTION_PATTERNS) {
    if (rule.pattern.test(text)) {
      hits.push(rule.reason);
    }
  }
  return hits;
}

export function detectContradictionsInText(text: string): { label: string; suggestion: string }[] {
  const hits: { label: string; suggestion: string }[] = [];
  for (const pair of CONTRADICTION_PAIRS) {
    if (pair.a.test(text) && pair.b.test(text)) {
      hits.push({ label: pair.label, suggestion: pair.suggestion });
    }
  }
  return hits;
}

function normalizeObjectiveKey(step: PlanStep): string {
  return `${step.requiredTool}::${step.objective.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`;
}

/**
 * Detect dependency cycles using DFS 3-color traversal.
 * Returns arrays of step IDs involved in cycles.
 */
export function detectCycles(steps: PlanStep[]): string[][] {
  const stepMap = new Map(steps.map((s) => [s.id, s]));
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  const cycles: string[][] = [];

  const dfs = (id: string) => {
    color.set(id, 1);
    stack.push(id);
    const step = stepMap.get(id);
    if (step) {
      for (const depId of step.dependencies) {
        if (!stepMap.has(depId)) continue;
        const c = color.get(depId) ?? 0;
        if (c === 1) {
          const idx = stack.indexOf(depId);
          cycles.push([...stack.slice(idx), depId]);
        } else if (c === 0) {
          dfs(depId);
        }
      }
    }
    stack.pop();
    color.set(id, 2);
  };

  for (const s of steps) {
    if ((color.get(s.id) ?? 0) === 0) dfs(s.id);
  }
  return cycles;
}

/**
 * Compute topological execution waves (parallelGroup) and mark whether each step
 * can run independently in parallel with sibling steps in the same wave.
 * Falls back gracefully when a cycle exists by placing remaining cyclic nodes in a trailing wave.
 */
export function computeExecutionWaves(steps: PlanStep[]): {
  orderedSteps: PlanStep[];
  totalWaves: number;
} {
  if (steps.length === 0) return { orderedSteps: [], totalWaves: 0 };

  const stepMap = new Map(steps.map((s) => [s.id, s]));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const s of steps) {
    const validDeps = [...new Set(s.dependencies.filter((d) => stepMap.has(d) && d !== s.id))];
    inDegree.set(s.id, validDeps.length);
    for (const d of validDeps) {
      const list = dependents.get(d) ?? [];
      list.push(s.id);
      dependents.set(d, list);
    }
  }

  const waveMap = new Map<string, number>();
  let currentWave = steps.filter((s) => (inDegree.get(s.id) ?? 0) === 0).map((s) => s.id);
  let waveIdx = 0;

  while (currentWave.length > 0) {
    const nextWave: string[] = [];
    for (const id of currentWave) {
      waveMap.set(id, waveIdx);
      for (const dep of dependents.get(id) ?? []) {
        const nextDeg = (inDegree.get(dep) ?? 1) - 1;
        inDegree.set(dep, nextDeg);
        if (nextDeg === 0) nextWave.push(dep);
      }
    }
    currentWave = nextWave;
    waveIdx++;
  }

  // Any unvisited step is part of a cycle — assign to trailing wave
  let maxWave = waveIdx > 0 ? waveIdx - 1 : 0;
  const hasCycleNodes = steps.some((s) => !waveMap.has(s.id));
  if (hasCycleNodes) {
    const cycleWave = waveIdx;
    for (const s of steps) {
      if (!waveMap.has(s.id)) waveMap.set(s.id, cycleWave);
    }
    maxWave = cycleWave;
  }

  const waveCounts = new Map<number, number>();
  for (const w of waveMap.values()) {
    waveCounts.set(w, (waveCounts.get(w) ?? 0) + 1);
  }

  const ordered = [...steps].sort((a, b) => {
    const wa = waveMap.get(a.id) ?? 0;
    const wb = waveMap.get(b.id) ?? 0;
    if (wa !== wb) return wa - wb;
    return a.order - b.order;
  });

  const result = ordered.map((s, idx) => {
    const wave = waveMap.get(s.id) ?? 0;
    const peersInWave = waveCounts.get(wave) ?? 1;
    // Steps with no unsatisfied dependencies sharing a wave can run independently in parallel
    const canRunIndependently = peersInWave > 1 && s.requiredTool !== 'verify.outcome' && s.requiredTool !== 'user.clarify';
    return {
      ...s,
      order: idx + 1,
      parallelGroup: wave,
      canRunIndependently,
    };
  });

  return { orderedSteps: result, totalWaves: steps.length > 0 ? maxWave + 1 : 0 };
}

export function validateTaskPlan(params: {
  steps: PlanStep[];
  analysis: TaskAnalysis;
  ctx: PlannerContext;
}): PlanValidationResult {
  const { steps, analysis, ctx } = params;
  const issues: PlanValidationIssue[] = [];
  const unavailableTools: ToolAvailability[] = [];
  let issueSeq = 1;
  const pushIssue = (issue: Omit<PlanValidationIssue, 'id'>) => {
    issues.push({ id: `val-${issueSeq++}`, ...issue });
  };

  if (steps.length === 0) {
    pushIssue({
      code: 'EMPTY_PLAN',
      severity: 'error',
      message: 'Plan has no executable steps.',
      suggestion: 'Break the objective into at least one concrete step.',
    });
  }

  const idSet = new Set(steps.map((s) => s.id));
  const seenObjectives = new Map<string, string>();
  const combinedStepText = [analysis.rawRequest, ...steps.map((s) => `${s.objective} ${s.expectedResult}`)].join(' \n ');

  // 1. Impossible actions check (request + steps)
  const impossibleHits = detectImpossibleActions(combinedStepText);
  for (const reason of impossibleHits) {
    pushIssue({
      code: 'IMPOSSIBLE_ACTION',
      severity: 'error',
      message: reason,
      suggestion: 'Remove the unsupported action or replace it with a user-approved safe alternative.',
    });
  }

  // 2. Contradiction check (across full request + steps)
  const contradictionHits = detectContradictionsInText(combinedStepText);
  for (const c of contradictionHits) {
    pushIssue({
      code: 'CONTRADICTORY_STEPS',
      severity: 'error',
      message: `Contradiction detected: ${c.label}.`,
      suggestion: c.suggestion,
    });
  }

  // 3. Per-step checks
  for (const step of steps) {
    if (!step.objective.trim()) {
      pushIssue({
        code: 'MISSING_OBJECTIVE',
        severity: 'error',
        message: `Step ${step.id} is missing an objective.`,
        stepIds: [step.id],
      });
    }

    if (!step.expectedResult.trim()) {
      pushIssue({
        code: 'MISSING_EXPECTED_RESULT',
        severity: 'warning',
        message: `Step ${step.id} is missing an expected result.`,
        stepIds: [step.id],
        suggestion: 'Define a verifiable outcome so completion can be confirmed honestly.',
      });
    }

    // Duplicate step check
    const key = normalizeObjectiveKey(step);
    const existingId = seenObjectives.get(key);
    if (existingId && existingId !== step.id) {
      pushIssue({
        code: 'DUPLICATE_STEP',
        severity: 'warning',
        message: `Step "${step.objective}" duplicates step ${existingId}.`,
        stepIds: [existingId, step.id],
        suggestion: 'Remove the redundant step to keep the plan minimal.',
      });
    } else {
      seenObjectives.set(key, step.id);
    }

    // Dependency integrity
    for (const dep of step.dependencies) {
      if (dep === step.id) {
        pushIssue({
          code: 'SELF_DEPENDENCY',
          severity: 'error',
          message: `Step ${step.id} cannot depend on itself.`,
          stepIds: [step.id],
          suggestion: 'Remove the self-reference from dependencies.',
        });
      } else if (!idSet.has(dep)) {
        pushIssue({
          code: 'UNKNOWN_DEPENDENCY',
          severity: 'error',
          message: `Step ${step.id} depends on missing step ID "${dep}".`,
          stepIds: [step.id],
          suggestion: 'Drop the unknown dependency or add the missing prerequisite step.',
        });
      }
    }

    // Tool availability check
    const avail = evaluateToolAvailability(step.requiredTool, ctx);
    step.toolAvailability = avail;
    if (avail.state === 'unavailable') {
      unavailableTools.push(avail);
      pushIssue({
        code: 'UNAVAILABLE_TOOL',
        severity: 'error',
        message: avail.reason,
        stepIds: [step.id],
        suggestion: 'Replace with a registered NEXUS tool or a user clarification step.',
      });
    } else if (avail.state === 'native-only' || avail.state === 'requires-online') {
      unavailableTools.push(avail);
      pushIssue({
        code: 'UNAVAILABLE_TOOL',
        severity: 'warning',
        message: avail.reason,
        stepIds: [step.id],
        suggestion:
          avail.state === 'native-only'
            ? 'Install/open the NEXUS Android APK to run this device step.'
            : 'Reconnect to the internet/backend before executing this step.',
      });
    } else if (avail.state === 'requires-permission') {
      unavailableTools.push(avail);
      pushIssue({
        code: 'NEEDS_PERMISSION',
        severity: 'warning',
        message: avail.reason,
        stepIds: [step.id],
        suggestion: 'Grant the required permission in Android Settings or Device Intelligence Center.',
      });
    }

    // NMAI Unified Action Registry resolution & validation
    const canonicalActionId = resolvePlannerToolToCanonicalAction(step.requiredTool, step.objective);
    if (canonicalActionId) {
      step.canonicalActionId = canonicalActionId;
    }
    const regCheck = validatePlannerStepAgainstRegistry(step, ctx);
    if (regCheck.requiresApproval) {
      step.requiresApproval = true;
    }
    if (!regCheck.valid && regCheck.reason) {
      pushIssue({
        code: 'UNAVAILABLE_TOOL',
        severity: 'error',
        message: regCheck.reason,
        stepIds: [step.id],
        suggestion: 'Ensure action is registered and supported in the NMAI Unified Action Registry.',
      });
    }

    if (
      (isRegisteredTool(step.requiredTool) && getToolDescriptor(step.requiredTool).requiresUserApproval) ||
      regCheck.requiresApproval
    ) {
      pushIssue({
        code: 'REQUIRES_USER_APPROVAL',
        severity: 'info',
        message: `Step "${step.objective}" requires explicit owner approval before execution.`,
        stepIds: [step.id],
      });
    }
  }

  // 4. Circular dependency check
  const cycles = detectCycles(steps);
  for (const cycle of cycles) {
    pushIssue({
      code: 'CIRCULAR_DEPENDENCY',
      severity: 'error',
      message: `Circular dependency detected: ${cycle.join(' → ')}.`,
      stepIds: [...new Set(cycle)],
      suggestion: 'Break the cycle by removing the backward dependency edge.',
    });
  }

  // 5. Missing verification step check for multi-step plans
  const hasActionStep = steps.some((s) => s.requiredTool !== 'verify.outcome' && s.requiredTool !== 'user.clarify');
  const hasVerify = steps.some((s) => s.requiredTool === 'verify.outcome');
  if (steps.length >= 2 && hasActionStep && !hasVerify) {
    pushIssue({
      code: 'MISSING_VERIFICATION_STEP',
      severity: 'warning',
      message: 'Multi-step plan does not end with an outcome verification step.',
      suggestion: 'Add a final verify.outcome step to confirm real results before completion.',
    });
  }

  // 6. Missing info / clarification check
  for (const c of analysis.clarificationsNeeded) {
    pushIssue({
      code: 'NEEDS_CLARIFICATION',
      severity: c.required ? 'warning' : 'info',
      message: `Clarification needed: ${c.question}`,
      suggestion: c.reason,
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarning = issues.some((i) => i.severity === 'warning');

  return {
    valid: !hasError,
    status: hasError ? 'invalid' : hasWarning ? 'warnings' : 'valid',
    issues,
    unavailableTools,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Suggest a revised, repaired plan when validation detects errors or fixable warnings:
 * - Drops duplicate steps and impossible-action steps
 * - Strips unknown/self/cyclic dependencies
 * - Replaces unregistered tools with 'user.clarify'
 * - Inserts a clarification gate when contradictions exist
 * - Appends a final 'verify.outcome' step if missing
 */
export function suggestRevisedPlan(
  basePlan: Omit<TaskPlan, 'revisedPlan'>,
  ctx: PlannerContext
): Omit<TaskPlan, 'revisedPlan'> | undefined {
  const needsRevision =
    !basePlan.validation.valid ||
    basePlan.validation.issues.some((i) =>
      i.code === 'DUPLICATE_STEP' ||
      i.code === 'MISSING_VERIFICATION_STEP' ||
      i.code === 'CONTRADICTORY_STEPS' ||
      i.code === 'IMPOSSIBLE_ACTION' ||
      i.code === 'UNKNOWN_DEPENDENCY' ||
      i.code === 'SELF_DEPENDENCY' ||
      i.code === 'CIRCULAR_DEPENDENCY' ||
      i.code === 'UNAVAILABLE_TOOL'
    );

  if (!needsRevision) return undefined;

  const revisedId = `${basePlan.id}-rev`;
  const seenKeys = new Set<string>();
  const kept: PlanStep[] = [];
  const droppedIds = new Set<string>();

  for (const step of basePlan.steps) {
    const stepText = `${step.objective} ${step.expectedResult}`;
    // Remove impossible actions
    if (detectImpossibleActions(stepText).length > 0) {
      droppedIds.add(step.id);
      continue;
    }

    // Deduplicate identical steps
    const key = normalizeObjectiveKey(step);
    if (seenKeys.has(key)) {
      droppedIds.add(step.id);
      continue;
    }
    seenKeys.add(key);

    // Replace unregistered tools cleanly with clarification gate
    let tool = step.requiredTool;
    let agent = step.agent;
    let note = step.note;
    if (!isRegisteredTool(tool)) {
      tool = 'user.clarify';
      agent = 'planning';
      note = `Replaced unregistered tool "${step.requiredTool}" with user clarification gate.`;
    } else {
      const avail = evaluateToolAvailability(tool, ctx);
      if (avail.state === 'native-only') {
        note = 'Requires installed Android APK (com.nexus.assistant) before execution.';
      } else if (avail.state === 'requires-online') {
        note = 'Reconnect online/backend before executing this step.';
      } else if (avail.state === 'requires-permission') {
        note = avail.reason;
      }
    }

    kept.push({
      ...step,
      id: `${revisedId}-s${kept.length + 1}`,
      requiredTool: tool,
      agent,
      expectedResult: step.expectedResult.trim() || `Confirmed outcome for: ${step.objective}`,
      dependencies: step.dependencies.filter((d) => !droppedIds.has(d) && d !== step.id),
      status: 'PLANNED',
      note,
    });
  }

  // Remap old IDs -> new IDs and prune unknown/backward edges to break cycles
  const oldToNew = new Map<string, string>();
  basePlan.steps.forEach((orig) => {
    const match = kept.find((k) => k.objective === orig.objective);
    if (match) oldToNew.set(orig.id, match.id);
  });

  const orderIndex = new Map(kept.map((s, idx) => [s.id, idx]));
  for (const step of kept) {
    const myIdx = orderIndex.get(step.id) ?? 0;
    const remapped = step.dependencies
      .map((d) => oldToNew.get(d) ?? d)
      .filter((d) => {
        const depIdx = orderIndex.get(d);
        return depIdx !== undefined && depIdx < myIdx; // Strict DAG order breaks cycles cleanly
      });
    step.dependencies = [...new Set(remapped)];
  }

  // If contradictions exist, prepend an explicit clarification gate
  const hasContradiction = basePlan.validation.issues.some((i) => i.code === 'CONTRADICTORY_STEPS');
  if (hasContradiction && !kept.some((s) => s.requiredTool === 'user.clarify')) {
    const clarifyId = `${revisedId}-clarify`;
    const clarifyStep: PlanStep = {
      id: clarifyId,
      order: 1,
      objective: 'Resolve conflicting instructions with owner before any action',
      agent: 'planning',
      requiredTool: 'user.clarify',
      dependencies: [],
      expectedResult: 'Owner confirms single unambiguous desired outcome.',
      canRunIndependently: false,
      parallelGroup: 0,
      requiresApproval: false,
      status: 'PLANNED',
      note: 'Inserted automatically because contradictory actions were detected.',
    };
    kept.forEach((s) => {
      if (s.dependencies.length === 0) s.dependencies = [clarifyId];
    });
    kept.unshift(clarifyStep);
  }

  // If empty after filtering, provide safe clarification fallback step
  if (kept.length === 0) {
    kept.push({
      id: `${revisedId}-s1`,
      order: 1,
      objective: 'Clarify feasible safe objective with owner',
      agent: 'planning',
      requiredTool: 'user.clarify',
      dependencies: [],
      expectedResult: 'Revised safe request confirmed by user.',
      canRunIndependently: false,
      parallelGroup: 0,
      requiresApproval: false,
      status: 'PLANNED',
      note: 'Original steps were unsupported or impossible.',
    });
  }

  // Ensure a final verification step exists when there are actionable steps
  const hasAction = kept.some((s) => s.requiredTool !== 'verify.outcome' && s.requiredTool !== 'user.clarify');
  if (hasAction && !kept.some((s) => s.requiredTool === 'verify.outcome')) {
    const prereqIds = kept.map((s) => s.id);
    kept.push({
      id: `${revisedId}-verify`,
      order: kept.length + 1,
      objective: 'Verify real outcomes of all planned steps',
      agent: 'verification',
      requiredTool: 'verify.outcome',
      dependencies: prereqIds.slice(-3),
      expectedResult: 'All prerequisite steps verified with real evidence.',
      canRunIndependently: false,
      parallelGroup: 0,
      requiresApproval: false,
      status: 'PLANNED',
    });
  }

  const { orderedSteps, totalWaves } = computeExecutionWaves(kept);
  const revisedValidation = validateTaskPlan({
    steps: orderedSteps,
    analysis: {
      ...basePlan.analysis,
      hasContradiction: false,
      detectedImpossibleActions: [],
    },
    ctx,
  });

  // Note: if contradiction gate was added, keep info notice rather than falsely marking clean error
  return {
    ...basePlan,
    id: revisedId,
    source: 'revised',
    updatedAt: new Date().toISOString(),
    summary: `Revised plan (${orderedSteps.length} step${orderedSteps.length === 1 ? '' : 's'}) resolving detected validation issues.`,
    steps: orderedSteps,
    totalWaves,
    validation: revisedValidation,
    status: 'PLANNED',
    disclaimer: 'Revised plan ready for review. No device actions have been executed.',
  };
}
