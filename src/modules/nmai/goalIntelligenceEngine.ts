/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 6
 * Goal Intelligence, Task Decomposition & Cross-Workflow Reasoning
 *
 * Strictly reuses existing NEXUS modules without duplicating them:
 *   - `src/modules/planner/taskPlannerService.ts` (`analyzeTaskRequest`, `buildDeterministicPlan`)
 *   - `src/modules/planner/planValidator.ts` (`computeExecutionWaves`, `detectImpossibleActions`, `detectContradictionsInText`)
 *   - `src/modules/nmai/appCapabilityRegistry.ts` (`resolveAppCapability`)
 *   - `src/modules/nmai/workflowLibrary.ts` (`listWorkflowTemplates`)
 *   - `src/modules/nmai/unifiedActionRegistry.ts` (`resolvePlannerToolToCanonicalAction`, `resolveUnifiedAction`)
 *   - `src/modules/autonomous/skillMemoryStore.ts` (`findMatchingSkills`, `validateSkillForExecution`)
 *
 * Offline-first, deterministic, zero network/AI API calls.
 */

import {
  analyzeTaskRequest,
  buildDeterministicPlan,
} from '../planner/taskPlannerService.ts';
import {
  computeExecutionWaves,
  detectContradictionsInText,
  detectImpossibleActions,
} from '../planner/planValidator.ts';
import { getToolDescriptor, isRegisteredTool } from '../planner/toolCatalog.ts';
import type {
  PlannerContext,
  PlanStep,
  TaskPlan,
  TaskPriority,
  TaskToolId,
} from '../planner/taskPlannerTypes.ts';
import {
  findMatchingSkills,
  validateSkillForExecution,
} from '../autonomous/skillMemoryStore.ts';
import type { ReusableSkillRecord } from '../autonomous/autonomousTypes.ts';
import { resolveAppCapability } from './appCapabilityRegistry.ts';
import { listWorkflowTemplates } from './workflowLibrary.ts';
import type { WorkflowTemplate } from './nmaiTypes.ts';
import {
  resolvePlannerToolToCanonicalAction,
  resolveUnifiedAction,
} from './unifiedActionRegistry.ts';
import {
  NMAI_STAGE6_SCHEMA_VERSION,
  NMAI_STAGE6_SUBSYSTEM,
  type ComposedWorkflowPlan,
  type CrossWorkflowLink,
  type DecomposedSubTask,
  type GoalConstraint,
  type GoalEntity,
  type GoalIntentCategory,
  type GoalSuccessCriterion,
  type StructuredGoal,
} from './autonomousDecisionTypes.ts';

const PRIORITY_RANK: Record<TaskPriority, number> = {
  critical: 4,
  high: 3,
  normal: 2,
  low: 1,
};

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

const KNOWN_APP_HINTS = [
  'youtube',
  'yt',
  'whatsapp',
  'wa',
  'instagram',
  'insta',
  'spotify',
  'maps',
  'google maps',
  'roblox',
  'settings',
  'chrome',
  'camera',
  'gmail',
  'telegram',
];

function extractGoalEntities(rawRequest: string): GoalEntity[] {
  const entities: GoalEntity[] = [];
  const lower = rawRequest.toLowerCase();

  // Hardware setting entities
  if (/\b(flashlight|torch)\b/.test(lower)) {
    entities.push({ kind: 'hardware_setting', value: 'torch', normalized: 'device.torch.set' });
  }
  if (/\b(volume|mute|unmute|silence|audio)\b/.test(lower)) {
    entities.push({
      kind: 'hardware_setting',
      value: /\b(mute|unmute|silence)\b/.test(lower) ? 'mute' : 'volume',
      normalized: /\b(mute|unmute|silence)\b/.test(lower) ? 'device.mute.set' : 'device.volume.set',
    });
  }
  if (/\b(brightness|dim|screen\s+light)\b/.test(lower)) {
    entities.push({ kind: 'hardware_setting', value: 'brightness', normalized: 'device.brightness.set' });
  }
  if (/\b(wi-?fi|bluetooth|settings?)\b/.test(lower)) {
    entities.push({ kind: 'hardware_setting', value: 'settings', normalized: 'device.settings.open' });
  }

  // Percentage values
  const pctMatch = rawRequest.match(/\b(\d{1,3})\s*%/);
  if (pctMatch) {
    const val = Math.min(100, Math.max(0, Number(pctMatch[1])));
    entities.push({ kind: 'percentage', value: `${val}%`, normalized: String(val) });
  }

  // URL / deep link entities
  const urlMatch = rawRequest.match(/\b(https?:\/\/\S+|spotify:\S+|roblox:\S+|geo:\S+)/i);
  if (urlMatch) {
    entities.push({ kind: 'url', value: urlMatch[1], normalized: urlMatch[1] });
  }

  // App entities resolved via Stage 1 AppCapabilityRegistry
  const seenPackages = new Set<string>();
  for (const hint of KNOWN_APP_HINTS) {
    const rx = new RegExp(`\\b${hint.replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (rx.test(lower)) {
      const entry = resolveAppCapability(hint);
      if (entry && entry.source === 'built_in_registry' && !seenPackages.has(entry.packageName)) {
        seenPackages.add(entry.packageName);
        entities.push({
          kind: 'app',
          value: entry.displayName,
          normalized: entry.id,
          packageName: entry.packageName,
        });
      }
    }
  }

  return entities;
}

function classifyGoalIntent(
  entities: GoalEntity[],
  rawRequest: string,
  impossibleActions: string[]
): GoalIntentCategory {
  if (impossibleActions.length > 0) return 'unsupported';
  const lower = rawRequest.toLowerCase();
  const domains = new Set<GoalIntentCategory>();

  if (entities.some((e) => e.kind === 'hardware_setting')) domains.add('hardware_control');
  if (entities.some((e) => e.kind === 'url')) domains.add('deep_link');
  if (entities.some((e) => e.kind === 'app') && /\b(open|launch|start|switch\s+to)\b/.test(lower)) {
    domains.add('app_launch');
  }
  if (/\b(tap|click|scroll|type|fill|press|screen)\b/.test(lower)) {
    domains.add('screen_automation');
  }
  if (/\b(notification|dismiss|clear\s+alerts?|inbox|unread)\b/.test(lower)) {
    domains.add('notification_triage');
  }
  if (/\b(remind|schedule|alarm|timer)\b/.test(lower)) {
    domains.add('scheduling');
  }
  if (/\b(battery|diagnostic|status|check|remember|recall|search|summarize|find)\b/.test(lower)) {
    domains.add('information_retrieval');
  }

  if (domains.size === 0) return 'unknown';
  if (domains.size > 1) return 'multi_domain';
  return Array.from(domains)[0];
}

function buildSuccessCriteria(
  intent: GoalIntentCategory,
  entities: GoalEntity[],
  rawRequest: string
): GoalSuccessCriterion[] {
  const criteria: GoalSuccessCriterion[] = [];
  const lower = rawRequest.toLowerCase();

  for (const e of entities) {
    if (e.kind === 'hardware_setting' && e.value === 'torch') {
      criteria.push({
        id: 'sc-torch',
        description: 'Hardware torch readback matches requested on/off state.',
        predicateHint: 'torch_state',
        requiredForCompletion: true,
      });
    } else if (e.kind === 'hardware_setting' && (e.value === 'volume' || e.value === 'mute')) {
      criteria.push({
        id: 'sc-volume',
        description: 'AudioManager stream volume/mute readback matches requested range.',
        predicateHint: 'volume_range',
        requiredForCompletion: true,
      });
    } else if (e.kind === 'hardware_setting' && e.value === 'brightness') {
      criteria.push({
        id: 'sc-brightness',
        description: 'System brightness readback matches requested range.',
        predicateHint: 'brightness_range',
        requiredForCompletion: true,
      });
    } else if (e.kind === 'app' && e.packageName) {
      criteria.push({
        id: `sc-fg-${e.packageName}`,
        description: `Foreground package matches ${e.packageName} when Accessibility is enabled.`,
        predicateHint: 'foreground_package',
        requiredForCompletion: intent === 'app_launch',
      });
    }
  }

  if (intent === 'screen_automation' || /\b(tap|click|scroll)\b/.test(lower)) {
    criteria.push({
      id: 'sc-screen',
      description: 'Screen state hash or visible node snapshot changed after UI interaction.',
      predicateHint: 'screen_state_changed',
      requiredForCompletion: true,
    });
  }

  if (intent === 'notification_triage') {
    criteria.push({
      id: 'sc-notif',
      description: 'Target notification readback reflects dismissed/updated state.',
      predicateHint: 'notification_removed',
      requiredForCompletion: true,
    });
  }

  if (criteria.length === 0) {
    criteria.push({
      id: 'sc-readback',
      description: 'Step outputs return Stage 2 verified evidence before completion.',
      predicateHint: 'readback_snapshot',
      requiredForCompletion: true,
    });
  }

  return criteria;
}

/**
 * Parses a natural-language goal into a structured, verifiable Goal representation
 * by reusing Phase 4.1 TaskPlanner analysis and Stage 1 AppCapabilityRegistry.
 */
export function parseStructuredGoal(
  rawRequest: string,
  context?: Partial<PlannerContext>
): StructuredGoal {
  const cleaned = rawRequest.trim();
  const analysis = analyzeTaskRequest(cleaned);
  const impossibleActions = detectImpossibleActions(cleaned);
  const contradictions = detectContradictionsInText(cleaned);
  const entities = extractGoalEntities(cleaned);
  const intent = classifyGoalIntent(entities, cleaned, impossibleActions);
  const successCriteria = buildSuccessCriteria(intent, entities, cleaned);

  const constraints: GoalConstraint[] = [];
  const lower = cleaned.toLowerCase();

  if (context?.isOnline === false || /\boffline\b|\bno\s+internet\b/.test(lower)) {
    constraints.push({ kind: 'offline_only', detail: 'Execute strictly using offline-capable actions.' });
  }
  if (analysis.deadlineText) {
    constraints.push({ kind: 'deadline', detail: `Target timing: ${analysis.deadlineText}` });
  }
  if (
    intent === 'screen_automation' ||
    /\b(send|post|delete|remove|pay|buy|transfer|message|email|call|dismiss|tap|click|type|press|scroll|swipe)\b/.test(lower)
  ) {
    constraints.push({ kind: 'requires_approval', detail: 'Sensitive/UI side-effect requires explicit owner approval.' });
  }
  if (/\b(delete|remove|dismiss|reset|uninstall)\b/.test(lower)) {
    constraints.push({ kind: 'destructive', detail: 'Destructive action cannot be auto-retried or executed silently.' });
  }
  if (/\b(password|pin|otp|bank|private|secret)\b/.test(lower)) {
    constraints.push({ kind: 'privacy_sensitive', detail: 'Strict privacy redaction enforced; no raw content persisted.' });
  }
  if (
    entities.some((e) => e.kind === 'hardware_setting' || e.kind === 'app') ||
    intent === 'screen_automation'
  ) {
    constraints.push({ kind: 'requires_native_apk', detail: 'Native Android APK bridge required for device execution.' });
  }

  let feasible = true;
  let infeasibilityReason: string | undefined;
  if (!cleaned) {
    feasible = false;
    infeasibilityReason = 'Goal request is empty.';
  } else if (impossibleActions.length > 0) {
    feasible = false;
    infeasibilityReason = impossibleActions.join(' ');
  } else if (contradictions.length > 0) {
    feasible = false;
    infeasibilityReason = `Contradictory requirements detected: ${contradictions.map((c) => c.label).join('; ')}`;
  }

  return {
    id: makeId('goal'),
    schemaVersion: NMAI_STAGE6_SCHEMA_VERSION,
    subsystem: NMAI_STAGE6_SUBSYSTEM,
    isModelWeightTraining: false,
    rawRequest: cleaned,
    objective: analysis.objective || cleaned,
    intent,
    priority: analysis.priority,
    priorityReason: analysis.priorityReason,
    deadlineText: analysis.deadlineText,
    deadlineIso: analysis.deadlineIso,
    entities,
    constraints,
    successCriteria,
    clarificationsNeeded: analysis.clarificationsNeeded,
    contradictions,
    impossibleActions,
    feasible,
    infeasibilityReason,
    createdAt: nowIso(),
  };
}

function inferVerificationHint(
  canonicalActionId: string | null,
  toolId: TaskToolId
): GoalSuccessCriterion['predicateHint'] {
  if (canonicalActionId) {
    const def = resolveUnifiedAction(canonicalActionId);
    if (def) {
      const kind = def.verificationRequirement.predicateKind;
      if (
        kind === 'torch_state' ||
        kind === 'volume_range' ||
        kind === 'brightness_range' ||
        kind === 'foreground_package' ||
        kind === 'screen_state_changed' ||
        kind === 'notification_removed' ||
        kind === 'readback_snapshot'
      ) {
        return kind;
      }
    }
  }
  if (toolId === 'verify.outcome') return 'readback_snapshot';
  if (toolId === 'user.clarify') return 'user_confirmation';
  return 'none';
}

function findMatchingTemplatesForGoal(goal: StructuredGoal): WorkflowTemplate[] {
  const all = listWorkflowTemplates();
  const matched: WorkflowTemplate[] = [];
  for (const tpl of all) {
    if (goal.intent === 'hardware_control' && tpl.category === 'hardware_control') matched.push(tpl);
    else if (goal.intent === 'app_launch' && tpl.category === 'app_launch') matched.push(tpl);
    else if (goal.intent === 'deep_link' && tpl.category === 'deep_link') matched.push(tpl);
    else if (goal.intent === 'screen_automation' && tpl.category === 'accessibility_ui') matched.push(tpl);
    else if (goal.intent === 'notification_triage' && tpl.category === 'notification_triage') matched.push(tpl);
    else if (goal.intent === 'multi_domain' && tpl.offlineSupported) {
      if (
        (goal.entities.some((e) => e.kind === 'hardware_setting') && tpl.category === 'hardware_control') ||
        (goal.entities.some((e) => e.kind === 'app') && tpl.category === 'app_launch')
      ) {
        matched.push(tpl);
      }
    }
  }
  return matched;
}

/**
 * Decomposes a StructuredGoal into dependency-ordered sub-tasks by reusing
 * Phase 4.1 `buildDeterministicPlan`, Stage 3 unified action resolution, and
 * Phase 4.7 Verified Skill Memory (never unapproved Stage 5 candidates!).
 */
export function decomposeGoalToSubTasks(
  goal: StructuredGoal,
  context: PlannerContext
): {
  subTasks: DecomposedSubTask[];
  matchedSkills: ReusableSkillRecord[];
  matchedTemplates: WorkflowTemplate[];
  blockedReasons: string[];
} {
  const blockedReasons: string[] = [];
  if (!goal.feasible) {
    return {
      subTasks: [],
      matchedSkills: [],
      matchedTemplates: [],
      blockedReasons: [goal.infeasibilityReason ?? 'Goal is not feasible.'],
    };
  }

  const matchedTemplates = findMatchingTemplatesForGoal(goal);
  const rawSkills = findMatchingSkills(goal.rawRequest, 3);
  const eligibleSkills: ReusableSkillRecord[] = [];
  for (const skill of rawSkills) {
    // Only strictly verified skills may ever be reused
    if (skill.verified !== true) continue;
    const check = validateSkillForExecution(skill, context);
    if (check.eligible) {
      eligibleSkills.push(skill);
    }
  }

  const plan = buildDeterministicPlan(goal.rawRequest, context);
  const subTasks: DecomposedSubTask[] = plan.steps.map((step) => {
    const canonicalActionId =
      step.canonicalActionId ??
      resolvePlannerToolToCanonicalAction(step.requiredTool, step.objective) ??
      null;
    const actionDef = canonicalActionId ? resolveUnifiedAction(canonicalActionId) : null;
    const toolDesc = isRegisteredTool(step.requiredTool)
      ? getToolDescriptor(step.requiredTool)
      : null;

    const matchingSkill = eligibleSkills.find((s) =>
      s.requiredCapabilities.includes(step.requiredTool)
    );
    const matchingTemplate = matchedTemplates.find((t) =>
      t.steps.some((st) => st.requiredToolId === step.requiredTool)
    );

    const requiresApproval = Boolean(
      step.requiresApproval ||
        actionDef?.requiresApproval ||
        toolDesc?.requiresUserApproval ||
        matchingSkill?.requiresApproval ||
        matchingTemplate?.requiresUserApproval
    );

    return {
      id: step.id,
      order: step.order,
      parallelGroup: step.parallelGroup,
      goalId: goal.id,
      label: step.objective,
      requiredTool: step.requiredTool,
      canonicalActionId,
      dependencies: [...step.dependencies],
      expectedResult: step.expectedResult,
      requiresApproval,
      destructive: Boolean(actionDef?.destructive || (toolDesc ? !toolDesc.reversible : false)),
      requiresNativeAndroid: Boolean(toolDesc?.requiresNativeAndroid),
      requiresNetwork: Boolean(toolDesc?.requiresNetwork),
      requiredPermissions: actionDef ? [...actionDef.requiredPermissions] : toolDesc?.requiredPermission ? [toolDesc.requiredPermission] : [],
      matchedSkillId: matchingSkill?.id,
      matchedWorkflowTemplateId: matchingTemplate?.id,
      verificationHint: inferVerificationHint(canonicalActionId, step.requiredTool),
      canRunIndependently: step.canRunIndependently,
      note: step.note,
    };
  });

  // Preserve goal-level approval constraint on non-readonly action steps
  if (goal.constraints.some((c) => c.kind === 'requires_approval')) {
    for (const st of subTasks) {
      if (st.requiredTool !== 'memory.search' && st.requiredTool !== 'device.diagnostics' && st.requiredTool !== 'verify.outcome') {
        st.requiresApproval = true;
      }
    }
  }

  return {
    subTasks,
    matchedSkills: eligibleSkills,
    matchedTemplates,
    blockedReasons,
  };
}

function getResourceKey(subTask: DecomposedSubTask): string | null {
  if (!subTask.canonicalActionId) return null;
  if (subTask.canonicalActionId.startsWith('device.torch')) return 'hw:torch';
  if (subTask.canonicalActionId.startsWith('device.volume') || subTask.canonicalActionId.startsWith('device.mute')) {
    return 'hw:audio';
  }
  if (subTask.canonicalActionId.startsWith('device.brightness')) return 'hw:brightness';
  if (subTask.canonicalActionId.startsWith('apps.launch') || subTask.canonicalActionId.startsWith('apps.deeplink')) {
    return 'ui:foreground_app';
  }
  if (subTask.canonicalActionId.startsWith('accessibility.')) return 'ui:accessibility';
  return null;
}

/**
 * Cross-workflow reasoning across one or more goals:
 *   - Deduplicates redundant read-only diagnostic/memory sub-tasks.
 *   - Serializes conflicting hardware/UI mutations by priority so two workflows
 *     never fight over torch, audio, brightness, or foreground focus simultaneously.
 *   - Recomputes DAG parallel execution waves via `computeExecutionWaves`.
 */
export function composeCrossWorkflowPlan(
  goals: StructuredGoal[],
  context: PlannerContext
): ComposedWorkflowPlan {
  const orderedGoals = [...goals].sort(
    (a, b) => PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]
  );

  const allSubTasks: DecomposedSubTask[] = [];
  const crossLinks: CrossWorkflowLink[] = [];
  const allMatchedSkills = new Map<string, ReusableSkillRecord>();
  const allMatchedTemplates = new Map<string, WorkflowTemplate>();
  const blockedReasons: string[] = [];

  const seenReadOnlyByTool = new Map<TaskToolId, string>();
  const remapIds = new Map<string, string>();
  const lastMutatorByResource = new Map<string, string>();
  let deduplicatedCount = 0;

  for (const goal of orderedGoals) {
    const decomp = decomposeGoalToSubTasks(goal, context);
    blockedReasons.push(...decomp.blockedReasons);
    for (const s of decomp.matchedSkills) allMatchedSkills.set(s.id, s);
    for (const t of decomp.matchedTemplates) allMatchedTemplates.set(t.id, t);

    for (const rawTask of decomp.subTasks) {
      const remappedDeps = Array.from(
        new Set(rawTask.dependencies.map((d) => remapIds.get(d) ?? d))
      );

      // Deduplicate redundant read-only checks across workflows
      const isReadOnlyCheck =
        rawTask.requiredTool === 'device.diagnostics' || rawTask.requiredTool === 'memory.search';
      if (isReadOnlyCheck && seenReadOnlyByTool.has(rawTask.requiredTool)) {
        const canonicalId = seenReadOnlyByTool.get(rawTask.requiredTool)!;
        remapIds.set(rawTask.id, canonicalId);
        deduplicatedCount += 1;
        crossLinks.push({
          id: makeId('xlink'),
          kind: 'deduplicated_readonly',
          fromSubTaskId: canonicalId,
          toSubTaskId: rawTask.id,
          reason: `Reused read-only "${rawTask.requiredTool}" result across workflows to avoid redundant work.`,
        });
        continue;
      }

      if (isReadOnlyCheck) {
        seenReadOnlyByTool.set(rawTask.requiredTool, rawTask.id);
      }

      const task: DecomposedSubTask = {
        ...rawTask,
        dependencies: remappedDeps.filter((d) => d !== rawTask.id),
      };

      // Serialize mutations on the same hardware/foreground resource
      const resKey = getResourceKey(task);
      if (resKey) {
        const priorMutatorId = lastMutatorByResource.get(resKey);
        if (priorMutatorId && !task.dependencies.includes(priorMutatorId)) {
          task.dependencies.push(priorMutatorId);
          crossLinks.push({
            id: makeId('xlink'),
            kind: 'resource_conflict_order',
            fromSubTaskId: priorMutatorId,
            toSubTaskId: task.id,
            resourceKey: resKey,
            reason: `Ordered access to "${resKey}" across workflows by priority.`,
          });
        }
        lastMutatorByResource.set(resKey, task.id);
      }

      allSubTasks.push(task);
    }
  }

  // Recompute topological waves using Phase 4.1 `computeExecutionWaves`
  const waveInput: PlanStep[] = allSubTasks.map((t, idx) => ({
    id: t.id,
    order: idx + 1,
    objective: t.label,
    agent: isRegisteredTool(t.requiredTool) ? getToolDescriptor(t.requiredTool).agent : 'planning',
    requiredTool: t.requiredTool,
    dependencies: t.dependencies,
    expectedResult: t.expectedResult,
    canRunIndependently: t.canRunIndependently,
    parallelGroup: t.parallelGroup,
    requiresApproval: t.requiresApproval,
    status: 'PLANNED',
    canonicalActionId: t.canonicalActionId ?? undefined,
  }));

  const { orderedSteps, totalWaves } = computeExecutionWaves(waveInput);
  const byId = new Map(allSubTasks.map((t) => [t.id, t]));
  const orderedSubTasks: DecomposedSubTask[] = orderedSteps
    .map((ws) => {
      const orig = byId.get(ws.id);
      if (!orig) return null;
      return {
        ...orig,
        order: ws.order,
        parallelGroup: ws.parallelGroup,
        canRunIndependently: ws.canRunIndependently,
      };
    })
    .filter((x): x is DecomposedSubTask => Boolean(x));

  return {
    id: makeId('cplan'),
    schemaVersion: NMAI_STAGE6_SCHEMA_VERSION,
    goals: orderedGoals,
    subTasks: orderedSubTasks,
    crossLinks,
    deduplicatedCount,
    totalWaves,
    matchedSkills: Array.from(allMatchedSkills.values()),
    matchedTemplates: Array.from(allMatchedTemplates.values()),
    blockedReasons: Array.from(new Set(blockedReasons)),
    requiresUserApproval: orderedSubTasks.some((s) => s.requiresApproval),
    createdAt: nowIso(),
  };
}

/**
 * Converts a Stage 6 ComposedWorkflowPlan into a standard Phase 4.1 TaskPlan
 * so existing Stage 4 runners (`startPlanExecution`) can execute it directly.
 */
export function composedPlanToTaskPlan(
  composed: ComposedWorkflowPlan,
  context: PlannerContext
): TaskPlan {
  const primary = composed.goals[0];
  const steps: PlanStep[] = composed.subTasks.map((t) => ({
    id: t.id,
    order: t.order,
    objective: t.label,
    agent: isRegisteredTool(t.requiredTool) ? getToolDescriptor(t.requiredTool).agent : 'planning',
    requiredTool: t.requiredTool,
    dependencies: [...t.dependencies],
    expectedResult: t.expectedResult,
    canRunIndependently: t.canRunIndependently,
    parallelGroup: t.parallelGroup,
    requiresApproval: t.requiresApproval,
    status: 'PLANNED',
    canonicalActionId: t.canonicalActionId ?? undefined,
    note: t.note,
  }));

  const now = nowIso();
  return {
    id: composed.id,
    schemaVersion: 1,
    executionMode: 'plan-only',
    source: 'local-deterministic',
    createdAt: now,
    updatedAt: now,
    summary: primary ? primary.objective : `Composed plan (${composed.goals.length} goals)`,
    analysis: {
      rawRequest: primary?.rawRequest ?? '',
      objective: primary?.objective ?? '',
      requiredActions: steps.map((s) => s.objective),
      dependenciesSummary: composed.crossLinks.map((l) => l.reason),
      constraints: primary?.constraints.map((c) => c.detail) ?? [],
      priority: primary?.priority ?? 'normal',
      priorityReason: primary?.priorityReason ?? 'Derived from Stage 6 goal analysis.',
      deadlineText: primary?.deadlineText,
      deadlineIso: primary?.deadlineIso,
      clarificationsNeeded: primary?.clarificationsNeeded ?? [],
      hasContradiction: composed.goals.some((g) => g.contradictions.length > 0),
      detectedImpossibleActions: composed.goals.flatMap((g) => g.impossibleActions),
    },
    priority: primary?.priority ?? 'normal',
    deadlineText: primary?.deadlineText,
    deadlineIso: primary?.deadlineIso,
    steps,
    validation: {
      valid: composed.blockedReasons.length === 0,
      status: composed.blockedReasons.length > 0 ? 'invalid' : composed.requiresUserApproval ? 'warnings' : 'valid',
      issues: composed.blockedReasons.map((msg, i) => ({
        id: `s6-issue-${i}`,
        code: 'IMPOSSIBLE_ACTION',
        severity: 'error',
        message: msg,
      })),
      unavailableTools: [],
      checkedAt: now,
    },
    totalWaves: composed.totalWaves,
    status: 'PLANNED',
    disclaimer: context.isNativeAndroid
      ? 'Stage 6 plan generated offline. Sensitive actions remain approval-gated.'
      : 'Stage 6 plan generated offline in web-pwa mode; native Android actions require the installed APK.',
  };
}
