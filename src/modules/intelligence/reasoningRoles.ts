/**
 * NEXUS Phase 4.6 — Specialized Modular Reasoning Roles
 *
 * Each role strictly reuses existing verified NEXUS subsystems rather than creating
 * independent agent loops or duplicate persistent state:
 *   - PlannerRole    -> taskPlannerService.ts + planValidator.ts
 *   - ResearcherRole -> memoryEngine.ts + knowledgeGraph.ts
 *   - ExecutorRole   -> toolCatalog.ts + safetyGuardrails.ts + agentExecutionService.ts
 *   - VerifierRole   -> validates tool verification flags, plans, & outputs honestly
 *   - RecoveryRole   -> bounded failure diagnosis & fallback recovery (zero infinite loops)
 *   - SummarizerRole -> concise final synthesis + decision summary (no private traces)
 */

import { loadKnowledgeGraphSnapshot, queryKnowledgeSubgraph } from '../memory/knowledgeGraph';
import { retrieveMemoriesForTask } from '../memory/memoryEngine';
import {
  cancelExecution,
  startPlanExecution,
} from '../planner/agentExecutionService';
import { createIntelligentTaskPlan } from '../planner/taskPlannerService';
import {
  evaluateToolAvailability,
  getToolDescriptor,
  isRegisteredTool,
} from '../planner/toolCatalog';
import { detectSensitiveAction } from '../safety/safetyGuardrails';
import type {
  ExecutorRole,
  PlannerRole,
  ReasoningRoleBundle,
  RecoveryEventRecord,
  RecoveryRole,
  ResearcherRole,
  SummarizerRole,
  ToolEligibilitySummary,
  VerificationReport,
  VerifierRole,
} from './intelligenceTypes';

export function createPlannerRole(): PlannerRole {
  return {
    roleId: 'planner',
    async decompose({ objective, model, context }) {
      return createIntelligentTaskPlan({
        request: objective,
        model,
        context,
      });
    },
  };
}

export function createResearcherRole(): ResearcherRole {
  return {
    roleId: 'researcher',
    gatherContext({ query, memories, projectId, conversationId, limit = 6 }) {
      const retrieval = retrieveMemoriesForTask(memories, {
        query,
        projectId,
        conversationId,
        limit,
      });

      const snap = loadKnowledgeGraphSnapshot();
      const sub = queryKnowledgeSubgraph(snap, {
        seedText: projectId || query.split(/\s+/).slice(0, 2).join(' '),
        maxDepth: 1,
        limit: 8,
      });

      const graphFacts: string[] = [];
      const nodeById = new Map(sub.nodes.map((n) => [n.id, n]));
      for (const edge of sub.edges.slice(0, 5)) {
        const from = nodeById.get(edge.fromNodeId);
        const to = nodeById.get(edge.toNodeId);
        if (from && to) {
          graphFacts.push(`${from.label} ${edge.relation} ${to.label}`);
        }
      }

      const evidence: string[] = [];
      if (retrieval.items.length > 0) {
        evidence.push(`Retrieved ${retrieval.items.length} relevant memory record(s).`);
      }
      if (graphFacts.length > 0) {
        evidence.push(`Matched ${graphFacts.length} local Knowledge Graph relationship(s).`);
      }
      if (retrieval.contextSignal.hasConflicts) {
        evidence.push('Notice: conflicting memories exist in this topic — preserved distinction.');
      }

      return { retrieval, graphFacts, evidence };
    },
  };
}

export function createExecutorRole(): ExecutorRole {
  return {
    roleId: 'executor',
    checkEligibility(plan, context): ToolEligibilitySummary[] {
      return plan.steps.map((step) => {
        const sensitive = detectSensitiveAction(step.objective);
        if (!isRegisteredTool(step.requiredTool)) {
          return {
            toolId: step.requiredTool,
            available: false,
            requiresApproval: true,
            sensitiveBlocked: sensitive.sensitive,
            reason: `Tool "${step.requiredTool}" is not registered.`,
          };
        }
        const desc = getToolDescriptor(step.requiredTool);
        const avail = evaluateToolAvailability(step.requiredTool, context);
        const isAvail = avail.state === 'available';
        return {
          toolId: step.requiredTool,
          available: isAvail,
          requiresApproval: Boolean(step.requiresApproval || desc.requiresUserApproval || sensitive.sensitive),
          sensitiveBlocked: Boolean(sensitive.sensitive),
          reason: isAvail
            ? desc.requiresUserApproval || sensitive.sensitive
              ? 'Available — requires explicit user approval before execution.'
              : 'Available and authorized for controlled execution.'
            : avail.reason ?? 'Tool unavailable in current runtime environment.',
        };
      });
    },
    async executeApprovedPlan({
      plan,
      memories,
      model,
      context,
      preApprovedStepIds,
      onUpdate,
      signal,
    }) {
      let currentRunId: string | null = null;
      const onAbort = () => {
        if (currentRunId) cancelExecution(currentRunId);
      };
      if (signal) {
        if (signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        const snapshot = await startPlanExecution(plan, {
          model,
          memories,
          context,
          preApprovedStepIds,
          onUpdate: (snap) => {
            currentRunId = snap.runId;
            if (signal?.aborted) cancelExecution(snap.runId);
            onUpdate?.(snap);
          },
        });
        return snapshot;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    },
  };
}

export function createVerifierRole(): VerifierRole {
  return {
    roleId: 'verifier',
    verify({ workflow, replyText, plan, executionRun, retrieval, cancelled }): VerificationReport {
      if (cancelled) {
        return {
          status: 'cancelled',
          confidence: 0,
          checkedItems: 1,
          passedItems: 0,
          issues: ['Operation cancelled before completion.'],
          evidence: [],
        };
      }

      const issues: string[] = [];
      const evidence: string[] = [];
      let checkedItems = 0;
      let passedItems = 0;

      if (retrieval && retrieval.contextSignal.hasConflicts) {
        issues.push('Retrieved context contains flagged contradictory memories.');
      }

      if (workflow === 'controlled-execution' && executionRun) {
        const records = Object.values(executionRun.stepStates);
        checkedItems = records.length;
        for (const r of records) {
          if (r.state === 'SUCCESS' && r.verified) {
            passedItems++;
            if (r.outputSummary) {
              evidence.push(`${r.stepId} (${r.requiredTool}): ${r.outputSummary.slice(0, 120)}`);
            }
          } else if (r.state === 'SUCCESS' && !r.verified) {
            issues.push(`Step ${r.stepId} claimed success without verification.`);
          } else if (r.state === 'FAILED') {
            issues.push(`Step ${r.stepId} failed: ${r.errorMessage ?? r.errorCode ?? 'unknown error'}.`);
          } else if (r.state === 'SKIPPED') {
            issues.push(`Step ${r.stepId} skipped due to unmet dependency or rejection.`);
          } else if (r.state === 'CANCELLED') {
            issues.push(`Step ${r.stepId} was cancelled.`);
          }
        }

        if (executionRun.status === 'cancelled') {
          return {
            status: 'cancelled',
            confidence: 0.1,
            checkedItems,
            passedItems,
            issues,
            evidence,
          };
        }
        if (executionRun.failedCount > 0 && passedItems === 0) {
          return {
            status: 'failed',
            confidence: 0.15,
            checkedItems,
            passedItems,
            issues,
            evidence,
          };
        }
        if (executionRun.failedCount > 0 || executionRun.skippedCount > 0 || issues.length > 0) {
          const ratio = checkedItems > 0 ? passedItems / checkedItems : 0.5;
          return {
            status: 'partial',
            confidence: Number(Math.max(0.2, Math.min(0.85, ratio)).toFixed(2)),
            checkedItems,
            passedItems,
            issues,
            evidence,
          };
        }
        return {
          status: passedItems > 0 ? 'verified' : 'unverified',
          confidence: passedItems > 0 ? 0.94 : 0.4,
          checkedItems,
          passedItems,
          issues,
          evidence,
        };
      }

      if (workflow === 'multi-step-plan' && plan) {
        checkedItems = 1 + plan.steps.length;
        if (plan.validation.valid) passedItems++;
        else issues.push(...plan.validation.issues.map((i) => i.message));

        for (const s of plan.steps) {
          const isAvail = !s.toolAvailability || s.toolAvailability.state === 'available';
          if (isAvail) {
            passedItems++;
            evidence.push(`Step ${s.order} (${s.requiredTool}): available.`);
          } else {
            issues.push(`Step ${s.order} (${s.requiredTool}) unavailable: ${s.toolAvailability?.reason ?? 'missing capability'}.`);
          }
        }
        return {
          status: plan.validation.valid && issues.length === 0 ? 'verified' : passedItems > 0 ? 'partial' : 'failed',
          confidence: plan.validation.valid ? (issues.length === 0 ? 0.9 : 0.72) : 0.35,
          checkedItems,
          passedItems,
          issues,
          evidence,
        };
      }

      // Direct / memory-augmented / research chat verification
      checkedItems = 1;
      const clean = (replyText ?? '').trim();
      if (!clean) {
        issues.push('Model produced an empty response.');
        return {
          status: 'failed',
          confidence: 0.1,
          checkedItems,
          passedItems: 0,
          issues,
          evidence,
        };
      }
      passedItems = 1;
      evidence.push(`Non-empty verified response (${clean.length} chars).`);
      if (retrieval && retrieval.contextSignal.matchCount > 0) {
        evidence.push(`Grounded against ${retrieval.contextSignal.matchCount} local memory hint(s).`);
      }

      const conf =
        workflow === 'research-synthesis'
          ? issues.length > 0
            ? 0.72
            : 0.85
          : issues.length > 0
            ? 0.78
            : 0.9;

      return {
        status: issues.length > 0 ? 'partial' : 'verified',
        confidence: conf,
        checkedItems,
        passedItems,
        issues,
        evidence,
      };
    },
  };
}

export function createRecoveryRole(): RecoveryRole {
  return {
    roleId: 'recovery',
    async diagnoseAndRecover({ stage, error, attempt, maxAttempts, plan, fallbackFn }) {
      const msg = error instanceof Error ? error.message : String(error ?? 'Unknown error');
      const lower = msg.toLowerCase();

      const isAborted =
        (error instanceof DOMException && error.name === 'AbortError') ||
        /\babort(ed)?\b|\bcancel(led)?\b/i.test(lower);
      const isTimeout = /\btimeout\b|\btimed out\b/i.test(lower);
      const isRateLimit = /\b429\b|\brate limit\b|\bquota\b/i.test(lower);
      const isUnavailable = /\b503\b|\b502\b|\bunavailable\b|\boffline\b/i.test(lower);

      const reasonCode = isAborted
        ? 'CANCELLED'
        : isTimeout
          ? 'TIMEOUT'
          : isRateLimit
            ? 'QUOTA_EXCEEDED'
            : isUnavailable
              ? 'PROVIDER_UNAVAILABLE'
              : 'EXECUTION_ERROR';

      const ts = new Date().toISOString();

      if (isAborted || attempt >= maxAttempts) {
        return {
          recovered: false,
          event: {
            id: `rec-${Date.now()}-${attempt}`,
            stage,
            reasonCode,
            actionTaken: 'abort-cleanly',
            attempt,
            maxAttempts,
            succeeded: false,
            summary: isAborted
              ? 'Aborted cleanly on user/system cancellation.'
              : `Reached recovery limit (${attempt}/${maxAttempts}): ${msg.slice(0, 120)}`,
            timestamp: ts,
          },
        };
      }

      if (fallbackFn && (isTimeout || isRateLimit || isUnavailable)) {
        try {
          await fallbackFn();
          return {
            recovered: true,
            event: {
              id: `rec-${Date.now()}-${attempt}`,
              stage,
              reasonCode,
              actionTaken: isRateLimit || isUnavailable ? 'fallback-provider' : 'retry-bounded',
              attempt: attempt + 1,
              maxAttempts,
              succeeded: true,
              summary: `Recovered at stage "${stage}" after ${reasonCode}.`,
              timestamp: new Date().toISOString(),
            },
          };
        } catch (retryErr) {
          const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
          return {
            recovered: false,
            event: {
              id: `rec-${Date.now()}-${attempt}`,
              stage,
              reasonCode,
              actionTaken: 'abort-cleanly',
              attempt: attempt + 1,
              maxAttempts,
              succeeded: false,
              summary: `Recovery attempt failed cleanly: ${retryMsg.slice(0, 120)}`,
              timestamp: new Date().toISOString(),
            },
          };
        }
      }

      if (plan?.revisedPlan) {
        const promoted = {
          ...plan.revisedPlan,
          revisedPlan: undefined,
          updatedAt: new Date().toISOString(),
        };
        return {
          recovered: true,
          revisedPlan: promoted,
          event: {
            id: `rec-${Date.now()}-${attempt}`,
            stage,
            reasonCode: 'PLAN_VALIDATION_REVISED',
            actionTaken: 'revise-plan',
            attempt: attempt + 1,
            maxAttempts,
            succeeded: true,
            summary: `Switched to safer revised plan (${promoted.steps.length} steps).`,
            timestamp: new Date().toISOString(),
          },
        };
      }

      return {
        recovered: false,
        event: {
          id: `rec-${Date.now()}-${attempt}`,
          stage,
          reasonCode,
          actionTaken: 'abort-cleanly',
          attempt,
          maxAttempts,
          succeeded: false,
          summary: `No automatic recovery path at stage "${stage}": ${msg.slice(0, 120)}`,
          timestamp: ts,
        },
      };
    },
  };
}

export function createSummarizerRole(): SummarizerRole {
  return {
    roleId: 'summarizer',
    synthesize({ workflow, replyText, plan, executionRun, verification, contextResolution }) {
      if (contextResolution?.handled) {
        return {
          finalText: contextResolution.summary,
          decisionSummary: `Resolved pending action directly (${contextResolution.action}).`,
        };
      }

      if (workflow === 'controlled-execution' && executionRun) {
        const finalText =
          executionRun.status === 'completed'
            ? `Execution completed (${executionRun.completedCount}/${executionRun.totalSteps} verified steps).`
            : executionRun.status === 'cancelled'
              ? `Execution cancelled (${executionRun.completedCount}/${executionRun.totalSteps} completed prior to cancel).`
              : `Execution finished with status "${executionRun.status}" (${executionRun.completedCount}/${executionRun.totalSteps} verified, ${executionRun.failedCount} failed).`;
        const decisionSummary = `Controlled execution ${executionRun.status}; verification=${verification.status} (${Math.round(verification.confidence * 100)}%).`;
        return {
          finalText,
          decisionSummary,
          workingMemoryNote: `${finalText} [Verification: ${verification.status}]`,
        };
      }

      if (workflow === 'multi-step-plan' && plan) {
        const finalText =
          `Prepared ${plan.steps.length}-step plan (${plan.priority} priority, plan-only mode): ${plan.summary}.` +
          (verification.issues.length > 0 ? ` Note: ${verification.issues[0]}` : '');
        const decisionSummary = `Generated ${plan.steps.length}-step validated plan (${plan.totalWaves} parallel wave(s)); execution awaits user start.`;
        return {
          finalText,
          decisionSummary,
          workingMemoryNote: `Planned ${plan.steps.length} steps for "${plan.analysis.objective.slice(0, 80)}".`,
        };
      }

      const text = (replyText ?? '').trim() || 'Done.';
      return {
        finalText: text,
        decisionSummary: `Workflow ${workflow}; verification=${verification.status} (${Math.round(verification.confidence * 100)}%).`,
      };
    },
  };
}

export function createDefaultReasoningRoles(): ReasoningRoleBundle {
  return {
    planner: createPlannerRole(),
    researcher: createResearcherRole(),
    executor: createExecutorRole(),
    verifier: createVerifierRole(),
    recovery: createRecoveryRole(),
    summarizer: createSummarizerRole(),
  };
}
