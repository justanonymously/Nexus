/**
 * NEXUS Phase 4.8 — Autonomous Agent <-> Native Android Adapter
 *
 * Bridges Autonomous Agent tasks and Tool Catalog operations with the typed
 * native command layer while enforcing:
 *   1. Capability discovery (fails honestly on Web/PWA or unsupported hardware)
 *   2. Required permission checks
 *   3. Parameter validation
 *   4. Approval gates for sensitive/interactive UI or notification actions
 *   5. Cancellation support via AbortSignal
 *   6. Audit logging + verified execution results
 */

import { isNativeAndroidApk } from '../../core/nativeBridge';
import type { PlannerContext, TaskToolId } from '../planner/taskPlannerTypes';
import { evaluateToolAvailability } from '../planner/toolCatalog';
import type { ToolExecutionResult } from '../planner/executionTypes';
import { recordAuditLog } from '../safety/safetyGuardrails';
import {
  discoverNativeCapabilities,
  dispatchNativeCommand,
  type NativeCommandName,
} from './nativeCommandLayer';
import {
  getActionCapabilityId,
  resolveUnifiedAction,
} from '../nmai/unifiedActionRegistry';
import { classifyNativeError } from '../nmai/errorRecovery';

export interface NativeAgentCommandInput {
  toolId: TaskToolId;
  command: NativeCommandName;
  params?: Record<string, unknown>;
  plannerContext: PlannerContext;
  approved?: boolean;
  signal?: AbortSignal;
}

function findMatchingCapabilityId(command: NativeCommandName): string | null {
  return getActionCapabilityId(command);
}

function toToolData(
  raw?: Record<string, unknown>
): Record<string, string | number | boolean | null> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const normalized: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      normalized[k] = v;
    } else if (v !== undefined) {
      normalized[k] = JSON.stringify(v);
    }
  }
  return normalized;
}

export async function executeAuthorizedNativeAgentCommand(
  input: NativeAgentCommandInput
): Promise<ToolExecutionResult> {
  if (input.signal?.aborted) {
    return {
      ok: false,
      verified: false,
      retryable: false,
      errorCode: 'CANCELLED',
      errorMessage: 'Native agent operation aborted before execution.',
      outputSummary: 'Operation cancelled.',
    };
  }

  // 1. Validate registered tool availability in PlannerContext
  const availability = evaluateToolAvailability(input.toolId, input.plannerContext);
  if (availability.state !== 'available') {
    return {
      ok: false,
      verified: false,
      retryable: false,
      errorCode: availability.state.toUpperCase().replace(/-/g, '_'),
      errorMessage: availability.reason,
      outputSummary: availability.reason,
    };
  }

  // 2. Discover live native bridge capability & permission state
  if (isNativeAndroidApk()) {
    const health = discoverNativeCapabilities();
    const capId = findMatchingCapabilityId(input.command);
    if (capId) {
      const cap = health.capabilities.find((c) => c.id === capId);
      if (cap && !cap.supported) {
        return {
          ok: false,
          verified: false,
          retryable: false,
          errorCode: 'UNSUPPORTED_BY_OS',
          errorMessage: cap.reason || `Capability "${capId}" is unsupported on this device.`,
          outputSummary: cap.reason || 'Capability unsupported.',
        };
      }
      if (cap && !cap.permissionGranted) {
        recordAuditLog({
          actionType: input.command,
          title: `Blocked native tool (${input.toolId}): missing permission`,
          target: capId,
          status: 'failed',
          executedBy: 'agent',
        });
        return {
          ok: false,
          verified: false,
          retryable: false,
          errorCode: 'PERMISSION_DENIED',
          errorMessage: cap.reason || `Missing required Android permission for ${capId}.`,
          outputSummary: cap.reason || 'Required Android permission missing.',
        };
      }
    }
  }

  // 3. Dispatch through typed native command layer (enforces params, approval, timeout & verification)
  const response = await dispatchNativeCommand({
    command: input.command,
    params: input.params,
    approved: input.approved,
    signal: input.signal,
  });

  const verificationStatus =
    response.verificationStatus ??
    (response.ok && response.verified
      ? 'verified'
      : !response.ok
        ? 'failed'
        : response.executed
          ? 'executed'
          : response.dispatched
            ? 'dispatched'
            : 'unconfirmed');

  const mergedData = toToolData({
    ...(response.data && typeof response.data === 'object' ? response.data : {}),
    verificationStatus,
    ...(typeof response.dispatched === 'boolean' ? { dispatched: response.dispatched } : {}),
    ...(typeof response.executed === 'boolean' ? { executed: response.executed } : {}),
  });

  const unifiedDef = resolveUnifiedAction(input.command);
  const canonicalActionId = response.canonicalActionId ?? unifiedDef?.canonicalActionId;

  if (!response.ok || !response.verified || verificationStatus !== 'verified') {
    const derivedErrorCode =
      response.errorCode ??
      (verificationStatus === 'unconfirmed'
        ? 'VERIFICATION_UNCONFIRMED'
        : verificationStatus === 'dispatched'
          ? 'VERIFICATION_PENDING'
          : 'VERIFICATION_FAILED');
    const detailReason =
      response.verificationReason ??
      response.errorMessage ??
      `Native command "${input.command}" finished with status "${verificationStatus}" (not verified).`;

    const structuredError =
      response.structuredError ??
      classifyNativeError({
        legacyErrorCode: derivedErrorCode,
        message: detailReason,
        verificationStatus,
        requestId: response.requestId,
        actionId: canonicalActionId ?? input.command,
        safety: unifiedDef
          ? {
              actionId: unifiedDef.canonicalActionId,
              retryable: unifiedDef.retryable,
              destructive: unifiedDef.destructive,
              requiresApproval: unifiedDef.requiresApproval,
              cancellable: unifiedDef.cancellable,
            }
          : undefined,
      });

    return {
      ok: false,
      verified: false,
      verificationStatus,
      verificationReason: detailReason,
      verificationEvidence: response.verificationEvidence ?? null,
      retryable: structuredError.retryable,
      errorCode: derivedErrorCode,
      errorMessage: detailReason,
      outputSummary: detailReason,
      canonicalActionId,
      requestId: response.requestId,
      structuredError,
      data: mergedData,
    };
  }

  const verifiedSummary =
    response.verificationReason ??
    `Verified native execution of ${input.command} in ${response.durationMs}ms.`;

  return {
    ok: true,
    verified: true,
    verificationStatus: 'verified',
    verificationReason: verifiedSummary,
    verificationEvidence: response.verificationEvidence ?? null,
    outputSummary: verifiedSummary,
    canonicalActionId,
    requestId: response.requestId,
    data: mergedData,
  };
}
