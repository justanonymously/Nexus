/**
 * NEXUS Phase 4.6 — Unified Intelligence & Reasoning Core
 *
 * Central 10-stage orchestration engine coordinating:
 *   1. Intent understanding (reuses Phase 4.4 deterministic classifier + short-reply intent)
 *   2. Context resolution (reuses Phase 4.2.1 contextResolver + conversationStore history)
 *   3. Relevant memory retrieval (reuses Phase 4.5 Memory Engine & Knowledge Graph; informational only)
 *   4. Task complexity & adaptive workflow selection (avoids unnecessary multi-agent overhead)
 *   5. Model selection via Phase 4.4 ModelRouter (zero duplicate fallback loops)
 *   6. Structured intermediate reasoning & planning (no private CoT leakage; uses Phase 4.1 TaskPlanner)
 *   7. Tool eligibility & safety guardrail checks (never bypasses permissions or approval gates)
 *   8. Execution coordination (only when explicitly requested/approved via Phase 4.2 Engine)
 *   9. Independent verification & confidence estimation
 *  10. Response synthesis, safe memory working notes (never auto-confirmed facts), & Timeline telemetry
 */

import { classifyRoutingRequest } from '../ai/router/requestClassifier';
import type { RoutingCategory } from '../ai/router/routingTypes';
import { resolveContextualReply } from '../conversation/contextResolver';
import { buildModelHistory } from '../conversation/conversationStore';
import { setWorkingMemoryItem } from '../memory/memoryEngine';
import { analyzeTaskRequest } from '../planner/taskPlannerService';
import type { PlanStep } from '../planner/taskPlannerTypes';
import { recordTimelineEvent } from '../timeline/timelineStore';
import type {
  AdaptiveWorkflow,
  IntelligenceTaskState,
  OrchestrationRequest,
  OrchestrationResult,
  OrchestrationStage,
  ReasoningRoleBundle,
  ReasoningRoleId,
  RoutingComplexity,
  ToolEligibilitySummary,
} from './intelligenceTypes';
import { createDefaultReasoningRoles } from './reasoningRoles';

const EXPLICIT_PLAN_RE =
  /\b(create\s+(?:a|an)\s+(?:action\s+)?plan|make\s+a\s+plan|plan\s+out|step[- ]by[- ]step\s+plan|multi[- ]step|task\s+graph|workflow\s+to|break\s+down\s+this\s+goal)\b/i;

const EXPLICIT_EXECUTION_RE =
  /\b(run\s+(?:the\s+)?(?:plan|workflow)|execute\s+(?:the\s+)?(?:plan|steps)|turn\s+(?:on|off)\s+(?:torch|flashlight|wifi|bluetooth)|open\s+app|launch\s+app)\b/i;

export function selectAdaptiveWorkflow(params: {
  intentCategory: RoutingCategory;
  complexity: RoutingComplexity;
  userInput: string;
  allowExecution?: boolean;
}): { workflow: AdaptiveWorkflow; activeRoles: ReasoningRoleId[] } {
  const { intentCategory, complexity, userInput, allowExecution } = params;

  if (allowExecution && (intentCategory === 'planning-agent' || EXPLICIT_EXECUTION_RE.test(userInput))) {
    return {
      workflow: 'controlled-execution',
      activeRoles: ['planner', 'researcher', 'executor', 'verifier', 'recovery', 'summarizer'],
    };
  }

  if (intentCategory === 'planning-agent' || EXPLICIT_PLAN_RE.test(userInput)) {
    return {
      workflow: 'multi-step-plan',
      activeRoles: ['planner', 'researcher', 'verifier', 'summarizer'],
    };
  }

  if (
    complexity >= 3 ||
    intentCategory === 'complex-reasoning' ||
    intentCategory === 'research' ||
    intentCategory === 'document-analysis'
  ) {
    return {
      workflow: 'research-synthesis',
      activeRoles: ['researcher', 'verifier', 'recovery', 'summarizer'],
    };
  }

  return {
    workflow: intentCategory === 'simple-factual' ? 'direct-response' : 'memory-augmented-chat',
    activeRoles: ['researcher', 'verifier', 'recovery', 'summarizer'],
  };
}

export class IntelligenceCoreService {
  private readonly roles: ReasoningRoleBundle;

  constructor(roles: ReasoningRoleBundle = createDefaultReasoningRoles()) {
    this.roles = roles;
  }

  async orchestrate(req: OrchestrationRequest): Promise<OrchestrationResult> {
    const startedAt = Date.now();
    const orchestrationId = `orch-${startedAt}-${Math.random().toString(36).slice(2, 6)}`;
    const maxRecoveryAttempts = Math.max(0, Math.min(3, req.maxRecoveryAttempts ?? 2));
    const signal = req.signal ?? new AbortController().signal;

    const completedStages: OrchestrationStage[] = [];
    const advanceStage = (stage: OrchestrationStage, state: IntelligenceTaskState) => {
      state.currentStage = stage;
      state.updatedAt = new Date().toISOString();
      req.onStageChange?.(stage, state);
    };
    const markCompleted = (stage: OrchestrationStage, state: IntelligenceTaskState) => {
      if (!completedStages.includes(stage)) completedStages.push(stage);
      state.completedStages = [...completedStages];
      state.updatedAt = new Date().toISOString();
    };

    const throwIfAborted = () => {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
    };

    // -----------------------------------------------------------------------
    // Stage 1: Intent Understanding
    // -----------------------------------------------------------------------
    const historyTurns = buildModelHistory(req.messages, 10);
    const historyChars = historyTurns.reduce((sum, t) => sum + t.text.length, 0);
    const hasMultimodalImages = Boolean(req.multimodal?.images && req.multimodal.images.length > 0);
    const hasMultimodalBinaryDocs = Boolean(
      req.multimodal?.documents?.some((d) => d.mimeType === 'application/pdf')
    );
    const hasAnyMultimodalDocs = Boolean(req.multimodal?.documents && req.multimodal.documents.length > 0);

    const initialClassification = classifyRoutingRequest({
      message: req.userInput,
      historyTextLength: historyChars,
      hasImage: hasMultimodalImages,
      hasDocument: hasMultimodalBinaryDocs || hasAnyMultimodalDocs,
    });

    const selected = selectAdaptiveWorkflow({
      intentCategory: initialClassification.category,
      complexity: initialClassification.complexity,
      userInput: req.userInput,
      allowExecution: hasMultimodalImages || hasAnyMultimodalDocs ? false : req.allowExecution,
    });
    const workflow = req.workflowOverride ?? selected.workflow;
    const activeRoles: ReasoningRoleId[] =
      workflow === 'multi-step-plan'
        ? ['planner', 'researcher', 'verifier', 'summarizer']
        : workflow === 'controlled-execution'
          ? ['planner', 'researcher', 'executor', 'verifier', 'recovery', 'summarizer']
          : selected.activeRoles;

    const state: IntelligenceTaskState = {
      orchestrationId,
      currentStage: 'intent',
      completedStages: [],
      intentCategory: initialClassification.category,
      complexity: initialClassification.complexity,
      workflow,
      activeRoles,
      assumptions: [],
      missingInformation: [],
      dependencies: [],
      toolEligibility: [],
      retrievalSummary: {
        matchCount: 0,
        estimatedTokens: 0,
        projectMatched: false,
        hasConflicts: false,
        authorizationLevel: 'informational-only',
      },
      verification: {
        status: 'unverified',
        confidence: 0.5,
        checkedItems: 0,
        passedItems: 0,
        issues: [],
        evidence: [],
      },
      recoveryEvents: [],
      maxRecoveryAttempts,
      cancelled: false,
      requiresUserApproval: false,
      decisionSummary: '',
      updatedAt: new Date().toISOString(),
    };

    advanceStage('intent', state);
    throwIfAborted();
    markCompleted('intent', state);

    // -----------------------------------------------------------------------
    // Stage 2: Context Resolution (Phase 4.2.1 short-reply & approval resolver)
    // -----------------------------------------------------------------------
    advanceStage('context', state);
    const contextResolution = resolveContextualReply({
      rawInput: req.userInput,
      messages: req.messages,
      pendingState: req.pendingState,
      pendingExecutionApproval: req.pendingExecutionApproval,
      pendingSafetyAction: req.pendingSafetyAction,
    });
    markCompleted('context', state);

    // Fast path for resolved active approval/safety reply
    if (contextResolution.handled) {
      const verification = this.roles.verifier.verify({
        workflow: 'direct-response',
        replyText: contextResolution.summary,
      });
      state.verification = verification;
      const synth = this.roles.summarizer.synthesize({
        workflow: 'direct-response',
        replyText: contextResolution.summary,
        verification,
        contextResolution,
      });
      state.decisionSummary = synth.decisionSummary;
      markCompleted('response-synthesis', state);
      this.recordObservability(state, {
        provider: 'local-context',
        modelId: 'context-resolver',
        routingMode: 'deterministic',
        fallbackUsed: false,
        executionStatus: 'completed',
        durationMs: Date.now() - startedAt,
      });
      return {
        orchestrationId,
        state,
        decision: {
          decisionId: orchestrationId,
          intentCategory: state.intentCategory,
          complexity: state.complexity,
          workflow: 'direct-response',
          activeRoles: ['verifier', 'summarizer'],
          provider: 'local-context',
          modelId: 'context-resolver',
          routingMode: 'deterministic',
          fallbackUsed: false,
          summary: synth.decisionSummary,
        },
        contextResolution,
        resolvedControlAction: contextResolution,
        finalText: synth.finalText,
        durationMs: Date.now() - startedAt,
      };
    }

    throwIfAborted();

    // -----------------------------------------------------------------------
    // Stage 3: Relevant Memory Retrieval (Phase 4.5 — strictly informational)
    // -----------------------------------------------------------------------
    advanceStage('memory', state);
    const researched = req.shareMemoryWithAI
      ? this.roles.researcher.gatherContext({
          query: req.userInput,
          memories: req.memories,
          projectId: req.projectId,
          conversationId: req.conversationId,
          limit: workflow === 'direct-response' ? 4 : 8,
        })
      : null;

    if (researched) {
      state.retrievalSummary = {
        ...researched.retrieval.contextSignal,
        authorizationLevel: 'informational-only',
      };
      if (researched.retrieval.contextSignal.hasConflicts) {
        state.assumptions.push({
          id: 'asm-conflict',
          statement: 'Conflicting historical memories exist for this topic; distinction preserved.',
          confidence: 0.65,
          verified: true,
        });
      }
    }
    markCompleted('memory', state);
    throwIfAborted();

    // -----------------------------------------------------------------------
    // Stage 4: Task Complexity & Clarification Analysis
    // -----------------------------------------------------------------------
    advanceStage('complexity', state);
    const messageForModel = contextResolution.contextualMessage || req.userInput.trim();
    const goalAnalysis = analyzeTaskRequest(req.userInput);
    state.missingInformation = goalAnalysis.clarificationsNeeded;
    if (contextResolution.usedPreviousTurn) {
      state.assumptions.push({
        id: 'asm-continuity',
        statement: 'Resolved brief reply against preceding conversation turn.',
        confidence: 0.9,
        verified: true,
      });
    }
    markCompleted('complexity', state);

    // -----------------------------------------------------------------------
    // Stage 5: Model Selection (Phase 4.4 ModelRouter only)
    // -----------------------------------------------------------------------
    advanceStage('model-selection', state);
    let routedProvider: string | undefined;
    let routedModel: string | undefined = req.selectedModel;
    let routingMode = 'auto';
    let fallbackUsed = false;

    if (req.modelPort.previewRoute) {
      try {
        const preview = await req.modelPort.previewRoute({
          message: messageForModel,
          history: historyTurns,
          stream: workflow !== 'multi-step-plan' && workflow !== 'controlled-execution' && !hasMultimodalImages && !hasAnyMultimodalDocs,
          hasImage: hasMultimodalImages,
          hasDocument: hasMultimodalBinaryDocs,
          categoryHint: state.intentCategory,
          extraContextTokens: state.retrievalSummary.estimatedTokens,
          preferences: req.routingPreferences,
        });
        routedProvider = preview.provider;
        routedModel = preview.modelId;
        routingMode = preview.mode;
        state.intentCategory = preview.category;
        state.complexity = preview.complexity;
      } catch {
        // Preview is advisory; runChat/runMultimodal uses Phase 4.4 ModelRouter authoritatively.
      }
    }
    markCompleted('model-selection', state);
    throwIfAborted();

    // -----------------------------------------------------------------------
    // Stages 6-8: Adaptive Execution Path
    // -----------------------------------------------------------------------
    let plan = null;
    let executionRun = null;
    let replyText = '';
    let interactionId = req.previousInteractionId;
    let structuredMultimodal: OrchestrationResult['structuredMultimodal'] = null;
    let sensitiveDataRedacted = false;
    let sensitiveWarnings: string[] = [];
    let untrustedInstructionNotice: string | undefined;

    if (workflow === 'multi-step-plan' || workflow === 'controlled-execution') {
      // Stage 6: Reasoning & Planning (Phase 4.1 TaskPlanner)
      advanceStage('reasoning-planning', state);
      const memoryHints = researched ? researched.retrieval.promptLines : [];
      plan = await this.roles.planner.decompose({
        objective: req.userInput,
        model: req.selectedModel,
        context: {
          ...req.plannerContext,
          memoryHints,
        },
      });
      state.dependencies = plan.steps.map((s) => ({
        stepId: s.id,
        dependsOn: [...s.dependencies],
      }));
      if (!plan.validation.valid && plan.revisedPlan && state.recoveryEvents.length < maxRecoveryAttempts) {
        const rec = await this.roles.recovery.diagnoseAndRecover({
          stage: 'reasoning-planning',
          error: new Error(plan.validation.issues.map((i) => i.message).join('; ') || 'Invalid plan'),
          attempt: state.recoveryEvents.length,
          maxAttempts: maxRecoveryAttempts,
          plan,
        });
        state.recoveryEvents.push(rec.event);
        if (rec.recovered && rec.revisedPlan) {
          plan = rec.revisedPlan;
          state.dependencies = plan.steps.map((s) => ({
            stepId: s.id,
            dependsOn: [...s.dependencies],
          }));
        }
      }
      markCompleted('reasoning-planning', state);
      throwIfAborted();

      // Stage 7: Tool Eligibility & Security Guardrails (never bypassed)
      advanceStage('tool-eligibility', state);
      const eligibility: ToolEligibilitySummary[] = this.roles.executor.checkEligibility(
        plan,
        req.plannerContext
      );
      state.toolEligibility = eligibility;
      const preApproved = new Set(req.preApprovedStepIds ?? []);
      const unapprovedSensitive = eligibility.filter(
        (t) => t.requiresApproval && !plan!.steps.every((s: PlanStep) => s.requiredTool !== t.toolId || preApproved.has(s.id))
      );
      state.requiresUserApproval = unapprovedSensitive.length > 0;
      markCompleted('tool-eligibility', state);
      throwIfAborted();

      // Stage 8: Controlled Execution (ONLY if explicitly requested & plan valid)
      advanceStage('execution', state);
      if (workflow === 'controlled-execution' && plan.validation.valid && !state.requiresUserApproval) {
        try {
          executionRun = await this.roles.executor.executeApprovedPlan({
            plan,
            memories: req.memories,
            model: req.selectedModel,
            context: { ...req.plannerContext, memoryHints },
            preApprovedStepIds: req.preApprovedStepIds,
            onUpdate: req.onExecutionUpdate,
            signal,
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            state.cancelled = true;
            throw err;
          }
          const rec = await this.roles.recovery.diagnoseAndRecover({
            stage: 'execution',
            error: err,
            attempt: state.recoveryEvents.length,
            maxAttempts: maxRecoveryAttempts,
            plan,
          });
          state.recoveryEvents.push(rec.event);
        }
      } else if (workflow === 'controlled-execution' && state.requiresUserApproval) {
        state.assumptions.push({
          id: 'asm-approval-gate',
          statement: 'Execution paused at security gate: explicit user approval required for sensitive/mutating tool steps.',
          confidence: 1,
          verified: true,
        });
      }
      markCompleted('execution', state);
    } else {
      // Adaptive light/research chat path — skip heavy TaskPlanner / ExecutionEngine
      advanceStage('reasoning-planning', state);
      const memoryLines = researched ? researched.retrieval.promptLines : [];
      if (researched && researched.graphFacts.length > 0) {
        for (const fact of researched.graphFacts.slice(0, 3)) {
          if (memoryLines.length < 10) memoryLines.push(`[knowledge-graph|relation] ${fact}`);
        }
      }
      markCompleted('reasoning-planning', state);

      advanceStage('tool-eligibility', state);
      markCompleted('tool-eligibility', state);

      advanceStage('execution', state);
      let attempt = 0;
      const runModelAttempt = async () => {
        if ((hasMultimodalImages || hasAnyMultimodalDocs) && req.modelPort.runMultimodal) {
          const mmRes = await req.modelPort.runMultimodal({
            message: messageForModel,
            images: req.multimodal?.images,
            documents: req.multimodal?.documents,
            mode: req.multimodal?.mode,
            ocrLanguage: req.multimodal?.ocrLanguage,
            model: req.selectedModel,
            history: historyTurns,
            memoryContext: memoryLines,
            routingPreferences: req.routingPreferences,
            clientRequestId: req.clientRequestId,
            signal,
          });
          replyText = mmRes.fullText;
          interactionId = mmRes.interactionId || interactionId;
          if (mmRes.provider) routedProvider = mmRes.provider;
          if (mmRes.model) routedModel = mmRes.model;
          if (mmRes.routing) {
            fallbackUsed = fallbackUsed || Boolean(mmRes.routing.fallbackUsed);
            routingMode = mmRes.routing.mode;
          }
          structuredMultimodal = mmRes.structured ?? null;
          sensitiveDataRedacted = Boolean(mmRes.sensitiveDataRedacted);
          sensitiveWarnings = mmRes.sensitiveWarnings ?? [];
          untrustedInstructionNotice = mmRes.untrustedInstructionNotice;
          return;
        }

        const res = await req.modelPort.runChat({
          message: messageForModel,
          model: req.selectedModel,
          history: historyTurns,
          memoryContext: memoryLines,
          memorySignal: researched
            ? {
                matchCount: researched.retrieval.contextSignal.matchCount,
                estimatedTokens: researched.retrieval.contextSignal.estimatedTokens,
                projectMatched: researched.retrieval.contextSignal.projectMatched,
              }
            : undefined,
          previousInteractionId: req.previousInteractionId,
          categoryHint: state.intentCategory,
          routingPreferences: req.routingPreferences,
          clientRequestId: req.clientRequestId,
          signal,
          onDelta: req.onDelta,
          onMeta: (meta) => {
            if (meta.model) routedModel = meta.model;
            if (meta.provider) routedProvider = meta.provider;
          },
          onRouting: (r) => {
            routedProvider = r.provider || routedProvider;
            routedModel = r.modelId || routedModel;
            routingMode = r.mode || routingMode;
            fallbackUsed = Boolean(r.fallbackUsed);
          },
        });
        replyText = res.fullText;
        interactionId = res.interactionId || interactionId;
        if (res.provider) routedProvider = res.provider;
        if (res.model) routedModel = res.model;
        if (res.routing) {
          fallbackUsed = fallbackUsed || Boolean(res.routing.fallbackUsed);
          routingMode = res.routing.mode;
        }
      };

      try {
        await runModelAttempt();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          state.cancelled = true;
          throw err;
        }
        // Bounded recovery (only if no deltas were already emitted to user)
        if (!replyText && attempt < maxRecoveryAttempts) {
          attempt++;
          const rec = await this.roles.recovery.diagnoseAndRecover({
            stage: 'execution',
            error: err,
            attempt: state.recoveryEvents.length,
            maxAttempts: maxRecoveryAttempts,
            fallbackFn: runModelAttempt,
          });
          state.recoveryEvents.push(rec.event);
          if (!rec.recovered) {
            throw err;
          }
        } else {
          throw err;
        }
      }
      markCompleted('execution', state);
    }

    throwIfAborted();

    // -----------------------------------------------------------------------
    // Stage 9: Independent Result Verification
    // -----------------------------------------------------------------------
    advanceStage('verification', state);
    const verification = this.roles.verifier.verify({
      workflow: state.requiresUserApproval ? 'multi-step-plan' : workflow,
      replyText,
      plan,
      executionRun,
      retrieval: researched?.retrieval ?? null,
      cancelled: signal.aborted,
    });
    state.verification = verification;
    markCompleted('verification', state);

    // -----------------------------------------------------------------------
    // Stage 10: Response Synthesis & Safe Working Memory Update
    // -----------------------------------------------------------------------
    advanceStage('response-synthesis', state);
    const synth = this.roles.summarizer.synthesize({
      workflow: state.requiresUserApproval ? 'multi-step-plan' : workflow,
      replyText,
      plan,
      executionRun,
      verification,
      contextResolution,
    });
    state.decisionSummary = synth.decisionSummary;

    // Never auto-promote execution/AI outputs to user-confirmed facts; store as short-lived working note only
    if (synth.workingMemoryNote) {
      setWorkingMemoryItem({
        key: `orch-${orchestrationId.slice(-6)}`,
        value: synth.workingMemoryNote,
        conversationId: req.conversationId,
        projectId: req.projectId,
        source: 'planner',
      });
    }
    markCompleted('response-synthesis', state);

    const durationMs = Date.now() - startedAt;
    this.recordObservability(state, {
      provider: routedProvider,
      modelId: routedModel,
      routingMode,
      fallbackUsed,
      executionStatus: executionRun?.status ?? (plan ? 'planned' : 'completed'),
      durationMs,
    });

    return {
      orchestrationId,
      state,
      decision: {
        decisionId: orchestrationId,
        intentCategory: state.intentCategory,
        complexity: state.complexity,
        workflow,
        activeRoles,
        provider: routedProvider,
        modelId: routedModel,
        routingMode,
        fallbackUsed,
        summary: synth.decisionSummary,
      },
      contextResolution,
      finalText: synth.finalText,
      interactionId,
      structuredMultimodal,
      sensitiveDataRedacted,
      sensitiveWarnings,
      untrustedInstructionNotice,
      plan,
      executionRun,
      memoryCandidatesForReview: {
        workingMemoryNote: synth.workingMemoryNote,
        isExecutionOutcome: Boolean(executionRun),
      },
      durationMs,
    };
  }

  private recordObservability(
    state: IntelligenceTaskState,
    meta: {
      provider?: string;
      modelId?: string;
      routingMode?: string;
      fallbackUsed: boolean;
      executionStatus: string;
      durationMs: number;
    }
  ): void {
    // Privacy invariant: NEVER log raw prompts, private memories, or credentials.
    recordTimelineEvent({
      category: 'agent',
      status:
        state.cancelled
          ? 'cancelled'
          : state.verification.status === 'failed'
            ? 'failure'
            : 'success',
      title: `Intelligence Core (${state.workflow})`,
      summary: `${state.intentCategory} -> ${meta.provider ?? 'local'}:${meta.modelId ?? 'n/a'} | verification=${state.verification.status} (${Math.round(state.verification.confidence * 100)}%)`,
      source: 'IntelligenceCore',
      durationMs: meta.durationMs,
      metadata: {
        orchestrationId: state.orchestrationId,
        intentCategory: state.intentCategory,
        complexity: state.complexity,
        workflow: state.workflow,
        rolesCount: state.activeRoles.length,
        provider: meta.provider ?? null,
        model: meta.modelId ?? null,
        routingMode: meta.routingMode ?? null,
        fallbackUsed: meta.fallbackUsed,
        executionStatus: meta.executionStatus,
        verificationStatus: state.verification.status,
        confidence: state.verification.confidence,
        recoveryCount: state.recoveryEvents.length,
        memoryMatches: state.retrievalSummary.matchCount,
      },
    });
  }
}

export const intelligenceCore = new IntelligenceCoreService();
