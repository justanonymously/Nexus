/**
 * NEXUS Phase 4.7 — Reusable DAG Workflow Engine
 *
 * Executes structured WorkflowDefinitions supporting:
 *   - Sequential steps & Parallel independent wave execution
 *   - Conditional branches (skips non-taken branch targets cleanly)
 *   - Retry policies with bounded exponential/linear backoff
 *   - Node timeouts via AbortSignal + Promise.race
 *   - Checkpoints persisted after completed nodes for restart/resume safety
 *   - Dedicated Verification stages (never marks complete without actual checks)
 *   - Bounded Recovery paths on recoverable node failure
 *   - Tool eligibility + Security Approval Gate enforcement
 */

import type { GeminiModelId, MemoryEntry } from '../../core/types';
import type { VerificationOutcomeState } from '../nmai/verificationEngine';
import { getDefaultPlannerContext } from '../planner/taskPlannerService';
import type { PlannerContext, TaskToolId } from '../planner/taskPlannerTypes';
import { evaluateToolAvailability, getToolDescriptor, isRegisteredTool } from '../planner/toolCatalog';
import { resolveToolExecutor, runWithTimeout, validateToolExecutionResult } from '../planner/toolExecutors';
import { detectSensitiveAction, recordAuditLog } from '../safety/safetyGuardrails';
import type {
  SharedTaskBlackboard,
  WorkflowCheckpoint,
  WorkflowDefinition,
  WorkflowNode,
  WorkflowNodeExecutionRecord,
} from './autonomousTypes';

export interface WorkflowRunOptions {
  taskId: string;
  workflow: WorkflowDefinition;
  blackboard: SharedTaskBlackboard;
  memories?: MemoryEntry[];
  model?: GeminiModelId;
  context?: Partial<PlannerContext>;
  preApprovedNodeIds?: string[];
  completedNodeIds?: string[];
  /** Prior node IDs whose execution outcome is uncertain (never auto-repeated). */
  priorUncertainNodeIds?: string[];
  /** Node IDs explicitly approved by owner for retry despite prior uncertainty. */
  allowRetryUncertainNodeIds?: string[];
  signal: AbortSignal;
  waitIfPaused: () => Promise<void>;
  isPaused: () => boolean;
  onApprovalRequired: (node: WorkflowNode, reason: string) => Promise<boolean>;
  onCheckpoint: (checkpoint: WorkflowCheckpoint, nodeRecords: Record<string, WorkflowNodeExecutionRecord>) => void;
  onProgress: (nodeRecords: Record<string, WorkflowNodeExecutionRecord>) => void;
  nodeHandlers?: Partial<
    Record<
      TaskToolId,
      (ctx: {
        taskId: string;
        node: WorkflowNode;
        blackboard: SharedTaskBlackboard;
        signal: AbortSignal;
      }) => Promise<{
        ok: boolean;
        verified: boolean;
        verificationStatus?: VerificationOutcomeState;
        outputSummary: string;
        retryable?: boolean;
        errorCode?: string;
      }>
    >
  >;
}

export interface WorkflowRunOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  nodeRecords: Record<string, WorkflowNodeExecutionRecord>;
  completedNodeIds: string[];
  unconfirmedNodeIds: string[];
  checkpoints: WorkflowCheckpoint[];
  verificationPassed: boolean;
  verificationConfidence: number;
  errorSummary?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function runWorkflowGraph(options: WorkflowRunOptions): Promise<WorkflowRunOutcome> {
  const { workflow, blackboard, signal, taskId } = options;
  const plannerContext = getDefaultPlannerContext(options.context);
  const preApproved = new Set(options.preApprovedNodeIds ?? []);
  const priorDone = new Set(options.completedNodeIds ?? []);
  const allowRetryUncertain = new Set(options.allowRetryUncertainNodeIds ?? []);
  const priorUncertain = new Set(
    (options.priorUncertainNodeIds ?? []).filter((id) => !allowRetryUncertain.has(id))
  );
  const checkpoints: WorkflowCheckpoint[] = [];

  const nodeRecords: Record<string, WorkflowNodeExecutionRecord> = {};
  for (const node of workflow.nodes) {
    const alreadyDone = priorDone.has(node.id);
    const blockedUncertain = !alreadyDone && priorUncertain.has(node.id);
    const toolReqApproval =
      node.requiredTool && isRegisteredTool(node.requiredTool)
        ? getToolDescriptor(node.requiredTool).requiresUserApproval
        : false;
    const sensitive = detectSensitiveAction(node.label).sensitive;

    nodeRecords[node.id] = {
      nodeId: node.id,
      label: node.label,
      kind: node.kind,
      assignedRole: node.assignedRole,
      requiredTool: node.requiredTool,
      status: alreadyDone ? 'SUCCESS' : blockedUncertain ? 'SKIPPED' : 'PENDING',
      attempts: 0,
      verified: alreadyDone,
      verificationStatus: alreadyDone ? 'verified' : blockedUncertain ? 'unconfirmed' : undefined,
      uncertainOutcome: blockedUncertain ? true : undefined,
      requiresApproval: Boolean(node.requiresApproval || toolReqApproval || sensitive),
      errorCode: blockedUncertain ? 'UNCERTAIN_PRIOR_OUTCOME' : undefined,
      errorMessage: blockedUncertain
        ? 'Blocked automatic retry: previous execution outcome is uncertain and requires owner confirmation.'
        : undefined,
      outputSummary: alreadyDone
        ? 'Restored from checkpoint.'
        : blockedUncertain
          ? 'Skipped to avoid repeating an uncertain prior action.'
          : undefined,
    };
  }

  const nodeMap = new Map(workflow.nodes.map((n) => [n.id, n]));
  const executedRecoveryIds = new Set<string>();

  const snapshotCheckpoint = (nodeId: string) => {
    const doneIds = Object.values(nodeRecords)
      .filter((r) => r.status === 'SUCCESS')
      .map((r) => r.nodeId);
    const cp: WorkflowCheckpoint = {
      id: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      nodeId,
      completedNodeIds: doneIds,
      factsSnapshot: { ...blackboard.facts },
      createdAt: nowIso(),
    };
    checkpoints.push(cp);
    options.onCheckpoint(cp, { ...nodeRecords });
  };

  const runSingleNode = async (node: WorkflowNode): Promise<void> => {
    const rec = nodeRecords[node.id];
    if (!rec || signal.aborted || rec.status === 'SUCCESS') return;

    // Evaluate conditional branch if specified
    if (node.kind === 'branch' || node.conditionKey) {
      const actualVal = blackboard.facts[node.conditionKey ?? ''];
      const expectedVal = node.conditionExpected ?? true;
      const conditionMet = actualVal === expectedVal;
      if (!conditionMet) {
        rec.status = 'SKIPPED';
        rec.verified = true;
        rec.outputSummary = `Branch skipped (${node.conditionKey}=${String(actualVal)} !== ${String(expectedVal)}).`;
        rec.finishedAt = nowIso();
        options.onProgress({ ...nodeRecords });
        return;
      }
      if (node.kind === 'branch') {
        rec.status = 'SUCCESS';
        rec.verified = true;
        rec.outputSummary = `Branch condition satisfied (${node.conditionKey}=${String(actualVal)}).`;
        rec.finishedAt = nowIso();
        snapshotCheckpoint(node.id);
        options.onProgress({ ...nodeRecords });
        return;
      }
    }

    // Handle checkpoint marker node
    if (node.kind === 'checkpoint') {
      rec.status = 'SUCCESS';
      rec.verified = true;
      rec.outputSummary = `Checkpoint recorded (${Object.values(nodeRecords).filter((r) => r.status === 'SUCCESS').length} completed).`;
      rec.finishedAt = nowIso();
      snapshotCheckpoint(node.id);
      options.onProgress({ ...nodeRecords });
      return;
    }

    // Handle verification node
    if (node.kind === 'verification') {
      const priorRecords = Object.values(nodeRecords).filter((r) => r.nodeId !== node.id);
      const failures = priorRecords.filter((r) => {
        if (r.status !== 'FAILED') return false;
        const recoveryId = nodeMap.get(r.nodeId)?.recoveryNodeId;
        return !(recoveryId && nodeRecords[recoveryId]?.status === 'SUCCESS');
      });
      const unverified = priorRecords.filter((r) => r.status === 'SUCCESS' && !r.verified);
      rec.startedAt = nowIso();
      rec.attempts = 1;
      if (failures.length > 0 || unverified.length > 0) {
        rec.status = 'FAILED';
        rec.verified = false;
        rec.errorCode = 'VERIFICATION_FAILED';
        rec.errorMessage =
          failures.length > 0
            ? `Verification failed: ${failures.length} upstream node(s) failed.`
            : `Verification failed: ${unverified.length} node(s) lack verification evidence.`;
        blackboard.issues.push(rec.errorMessage);
      } else {
        rec.status = 'SUCCESS';
        rec.verified = true;
        rec.outputSummary = `Verified ${priorRecords.filter((r) => r.status === 'SUCCESS').length} completed node(s) with real outputs.`;
        blackboard.evidence.push(rec.outputSummary);
      }
      rec.finishedAt = nowIso();
      snapshotCheckpoint(node.id);
      options.onProgress({ ...nodeRecords });
      return;
    }

    // Tool node or recovery tool node: verify registration, environment, and approval gates
    const toolId = node.requiredTool ?? 'device.diagnostics';
    if (!isRegisteredTool(toolId)) {
      rec.status = 'FAILED';
      rec.errorCode = 'UNREGISTERED_TOOL';
      rec.errorMessage = `Tool "${toolId}" is not registered.`;
      rec.finishedAt = nowIso();
      options.onProgress({ ...nodeRecords });
      return;
    }

    const customHandler = options.nodeHandlers?.[toolId];
    if (!customHandler) {
      const avail = evaluateToolAvailability(toolId, plannerContext);
      if (avail.state !== 'available') {
        rec.status = 'FAILED';
        rec.errorCode = avail.state.toUpperCase().replace(/-/g, '_');
        rec.errorMessage = avail.reason;
        rec.finishedAt = nowIso();
        options.onProgress({ ...nodeRecords });
        return;
      }
    }

    // Approval gate enforcement (never bypassed)
    if (rec.requiresApproval && !preApproved.has(node.id) && !rec.approvedAt) {
      const reason = `Approval required for "${node.label}" (${toolId}).`;
      options.onProgress({ ...nodeRecords });
      const approved = await options.onApprovalRequired(node, reason);
      if (signal.aborted) {
        rec.status = 'CANCELLED';
        rec.finishedAt = nowIso();
        return;
      }
      if (!approved) {
        rec.status = 'SKIPPED';
        rec.errorCode = 'APPROVAL_REJECTED';
        rec.errorMessage = 'Rejected by owner at approval gate.';
        rec.finishedAt = nowIso();
        recordAuditLog({
          actionType: toolId,
          title: node.label,
          target: node.id,
          status: 'rejected',
          executedBy: 'agent',
        });
        options.onProgress({ ...nodeRecords });
        return;
      }
      rec.approvedAt = nowIso();
      recordAuditLog({
        actionType: toolId,
        title: node.label,
        target: node.id,
        status: 'confirmed',
        executedBy: 'user',
      });
    }

    const retryPolicy = node.retryPolicy ?? workflow.defaultRetryPolicy;
    const maxAttempts = 1 + Math.max(0, Math.min(3, retryPolicy.maxRetries));
    const timeoutMs = node.timeoutMs ?? workflow.defaultTimeoutMs;
    const startedMs = Date.now();
    rec.status = 'RUNNING';
    rec.startedAt = nowIso();
    options.onProgress({ ...nodeRecords });

    const executor = resolveToolExecutor(toolId);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal.aborted) {
        rec.status = 'CANCELLED';
        rec.finishedAt = nowIso();
        rec.durationMs = Date.now() - startedMs;
        return;
      }

      rec.attempts = attempt;
      let result: {
        ok: boolean;
        verified: boolean;
        verificationStatus?: VerificationOutcomeState;
        outputSummary: string;
        retryable?: boolean;
        errorCode?: string;
        errorMessage?: string;
      };
      try {
        if (customHandler) {
          let timerId: ReturnType<typeof setTimeout> | undefined;
          try {
            result = await Promise.race([
              customHandler({ taskId, node, blackboard, signal }),
              new Promise<never>((_, reject) => {
                timerId = setTimeout(
                  () => reject(new Error(`Node "${node.id}" timed out after ${timeoutMs}ms`)),
                  timeoutMs
                );
              }),
            ]);
          } finally {
            if (timerId !== undefined) clearTimeout(timerId);
          }
        } else if (executor) {
          result = await runWithTimeout(
            executor,
            {
              planId: taskId,
              runId: taskId,
              step: {
                id: node.id,
                order: 1,
                objective: node.label,
                agent: 'orchestrator',
                requiredTool: toolId,
                dependencies: node.dependencies,
                expectedResult: node.expectedOutcome,
                canRunIndependently: true,
                parallelGroup: 0,
                requiresApproval: rec.requiresApproval,
                status: 'RUNNING',
              },
              priorResults: {},
              plannerContext,
              memories: options.memories ?? [],
              model: options.model ?? 'gemini-3.5-flash-lite',
              signal,
            },
            timeoutMs
          );
        } else {
          result = {
            ok: false,
            verified: false,
            errorCode: 'NO_EXECUTOR',
            outputSummary: `No executor for ${toolId}`,
            errorMessage: `No executor for ${toolId}`,
          };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Node execution error.';
        result = {
          ok: false,
          verified: false,
          retryable: /\b(timeout|timed out|429|502|503|network)\b/i.test(msg),
          errorCode: /\btimed out\b/i.test(msg) ? 'TIMEOUT' : 'EXECUTION_ERROR',
          errorMessage: msg,
          outputSummary: msg,
        };
      }

      if (signal.aborted) {
        rec.status = 'CANCELLED';
        rec.finishedAt = nowIso();
        rec.durationMs = Date.now() - startedMs;
        return;
      }

      const reportedStatus = result.verificationStatus;
      const isUncertainResult =
        reportedStatus === 'dispatched' ||
        reportedStatus === 'executed' ||
        reportedStatus === 'unconfirmed';

      if (isUncertainResult) {
        // NEVER treat dispatched/executed/unconfirmed as verified success, and NEVER auto-repeat!
        rec.status = 'FAILED';
        rec.verified = false;
        rec.verificationStatus = reportedStatus;
        rec.uncertainOutcome = true;
        rec.outputSummary = result.outputSummary;
        rec.errorCode = result.errorCode ?? 'UNCONFIRMED_OUTCOME';
        rec.errorMessage = `Outcome is ${reportedStatus} (not verified); halted without auto-retry.`;
        rec.finishedAt = nowIso();
        rec.durationMs = Date.now() - startedMs;
        blackboard.issues.push(`${node.id}: ${rec.errorMessage}`);
        options.onProgress({ ...nodeRecords });
        return;
      }

      const check = validateToolExecutionResult(result);
      if (check.valid) {
        rec.status = 'SUCCESS';
        rec.verified = true;
        rec.verificationStatus = 'verified';
        rec.uncertainOutcome = false;
        rec.outputSummary = result.outputSummary;
        rec.errorCode = undefined;
        rec.errorMessage = undefined;
        rec.finishedAt = nowIso();
        rec.durationMs = Date.now() - startedMs;
        blackboard.evidence.push(`${node.id}: ${result.outputSummary}`);
        blackboard.facts[`node_${node.id}_ok`] = true;
        snapshotCheckpoint(node.id);
        options.onProgress({ ...nodeRecords });
        return;
      }

      const canRetry =
        (!retryPolicy.retryableOnly || Boolean(result.retryable)) &&
        attempt < maxAttempts &&
        result.errorCode !== 'TIMEOUT' &&
        !signal.aborted;
      if (canRetry) {
        await sleepAbortable(retryPolicy.baseDelayMs * attempt, signal);
        continue;
      }

      rec.status = 'FAILED';
      rec.verified = false;
      rec.verificationStatus = result.errorCode === 'TIMEOUT' ? 'unconfirmed' : 'failed';
      rec.uncertainOutcome = result.errorCode === 'TIMEOUT';
      rec.outputSummary = result.outputSummary;
      rec.errorCode = result.errorCode ?? 'NODE_FAILED';
      rec.errorMessage = check.reason || result.errorMessage || 'Node failed verification.';
      rec.finishedAt = nowIso();
      rec.durationMs = Date.now() - startedMs;
      blackboard.issues.push(`${node.id}: ${rec.errorMessage}`);
      options.onProgress({ ...nodeRecords });

      // Bounded recovery path if configured and not already attempted
      if (node.recoveryNodeId && !executedRecoveryIds.has(node.recoveryNodeId)) {
        const recNode = nodeMap.get(node.recoveryNodeId);
        if (recNode) {
          executedRecoveryIds.add(recNode.id);
          await runSingleNode(recNode);
        }
      }
      return;
    }
  };

  // DAG wave scheduler loop
  while (true) {
    if (options.isPaused() && !signal.aborted) {
      await options.waitIfPaused();
    }
    if (signal.aborted) {
      for (const rec of Object.values(nodeRecords)) {
        if (rec.status === 'PENDING' || rec.status === 'READY') {
          rec.status = 'CANCELLED';
          rec.finishedAt = nowIso();
        }
      }
      return {
        status: 'cancelled',
        nodeRecords,
        completedNodeIds: Object.values(nodeRecords).filter((r) => r.status === 'SUCCESS').map((r) => r.nodeId),
        unconfirmedNodeIds: Object.values(nodeRecords)
          .filter((r) => r.uncertainOutcome || r.verificationStatus === 'dispatched' || r.verificationStatus === 'executed' || r.verificationStatus === 'unconfirmed')
          .map((r) => r.nodeId),
        checkpoints,
        verificationPassed: false,
        verificationConfidence: 0,
        errorSummary: 'Workflow cancelled.',
      };
    }

    // Skip dependents of failed/skipped/cancelled upstream nodes (unless a recovery node succeeded)
    for (const rec of Object.values(nodeRecords)) {
      if (rec.status !== 'PENDING' && rec.status !== 'READY') continue;
      const nodeDef = nodeMap.get(rec.nodeId);
      const deps = nodeDef?.dependencies ?? [];
      const badDep = deps
        .map((id) => ({ id, state: nodeRecords[id], recoveryId: nodeMap.get(id)?.recoveryNodeId }))
        .find((d) => {
          if (!d.state) return false;
          if (d.state.status === 'SKIPPED' && nodeDef?.kind === 'verification') return false;
          if (d.state.status === 'FAILED' && d.recoveryId && nodeRecords[d.recoveryId]?.status === 'SUCCESS') {
            return false; // Recovery node rescued this dependency!
          }
          return d.state.status === 'FAILED' || d.state.status === 'SKIPPED' || d.state.status === 'CANCELLED';
        });

      if (badDep) {
        rec.status = 'SKIPPED';
        rec.errorCode = 'DEPENDENCY_UNMET';
        rec.errorMessage = `Skipped because prerequisite "${badDep.id}" ended as ${badDep.state?.status}.`;
        rec.finishedAt = nowIso();
      }
    }

    // Collect all READY independent nodes (excluding stand-alone recovery nodes triggered only on failure)
    const recoveryTargetIds = new Set(
      workflow.nodes.map((n) => n.recoveryNodeId).filter((x): x is string => Boolean(x))
    );
    const readyNodes: WorkflowNode[] = [];
    for (const node of workflow.nodes) {
      const rec = nodeRecords[node.id];
      if (!rec || (rec.status !== 'PENDING' && rec.status !== 'READY')) continue;
      if (recoveryTargetIds.has(node.id) && node.kind === 'recovery') continue;

      const depsOk = node.dependencies.every((depId) => {
        const dep = nodeRecords[depId];
        if (!dep) return true;
        if (dep.status === 'SUCCESS') return true;
        if (dep.status === 'SKIPPED' && node.kind === 'verification') return true;
        const depDef = nodeMap.get(depId);
        if (dep.status === 'FAILED' && depDef?.recoveryNodeId && nodeRecords[depDef.recoveryNodeId]?.status === 'SUCCESS') {
          return true;
        }
        return false;
      });
      if (depsOk) {
        rec.status = 'READY';
        readyNodes.push(node);
      }
    }

    if (readyNodes.length === 0) break;

    options.onProgress({ ...nodeRecords });
    await Promise.all(readyNodes.map((n) => runSingleNode(n)));
  }

  const allRecords = Object.values(nodeRecords);
  const completedIds = allRecords.filter((r) => r.status === 'SUCCESS').map((r) => r.nodeId);
  const unconfirmedNodeIds = allRecords
    .filter(
      (r) =>
        r.uncertainOutcome ||
        r.verificationStatus === 'dispatched' ||
        r.verificationStatus === 'executed' ||
        r.verificationStatus === 'unconfirmed'
    )
    .map((r) => r.nodeId);
  const failedNonRescued = allRecords.filter((r) => {
    if (r.status !== 'FAILED') return false;
    const recId = nodeMap.get(r.nodeId)?.recoveryNodeId;
    return !(recId && nodeRecords[recId]?.status === 'SUCCESS');
  });

  const verificationNodes = allRecords.filter((r) => r.kind === 'verification');
  const verificationPassed =
    failedNonRescued.length === 0 &&
    unconfirmedNodeIds.length === 0 &&
    completedIds.length > 0 &&
    (verificationNodes.length === 0 || verificationNodes.every((v) => v.status === 'SUCCESS' && v.verified));

  const denom = Math.max(1, allRecords.filter((r) => r.status !== 'SKIPPED').length);
  const confidence = Number(Math.min(0.96, completedIds.length / denom).toFixed(2));

  return {
    status: failedNonRescued.length > 0 || unconfirmedNodeIds.length > 0 ? 'failed' : 'completed',
    nodeRecords,
    completedNodeIds: completedIds,
    unconfirmedNodeIds,
    checkpoints,
    verificationPassed,
    verificationConfidence: verificationPassed ? Math.max(0.85, confidence) : Math.min(0.45, confidence),
    errorSummary:
      failedNonRescued.length > 0
        ? failedNonRescued.map((f) => `${f.nodeId}: ${f.errorMessage ?? 'failed'}`).join('; ')
        : unconfirmedNodeIds.length > 0
          ? `Unconfirmed prior outcome on node(s): ${unconfirmedNodeIds.join(', ')}.`
          : undefined,
  };
}
