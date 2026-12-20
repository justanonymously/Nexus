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

export interface NativeAgentCommandInput {
  toolId: TaskToolId;
  command: NativeCommandName;
  params?: Record<string, unknown>;
  plannerContext: PlannerContext;
  approved?: boolean;
  signal?: AbortSignal;
}

const CAPABILITY_BY_COMMAND_PREFIX: Record<string, string> = {
  accessibility: 'accessibility.inspection',
  notifications: 'notifications.listener',
  apps: 'apps.integration',
  'device.set_torch': 'device.torch',
  'device.set_brightness': 'device.brightness',
  'device.set_volume': 'device.volume',
  'device.set_mute': 'device.volume',
  background: 'background.workmanager',
};

function findMatchingCapabilityId(command: NativeCommandName): string | null {
  if (CAPABILITY_BY_COMMAND_PREFIX[command]) {
    return CAPABILITY_BY_COMMAND_PREFIX[command];
  }
  const prefix = command.split('.')[0];
  return CAPABILITY_BY_COMMAND_PREFIX[prefix] ?? null;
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

  if (!response.ok || !response.verified) {
    return {
      ok: false,
      verified: false,
      retryable: response.errorCode === 'TIMEOUT',
      errorCode: response.errorCode ?? 'NATIVE_EXECUTION_FAILED',
      errorMessage: response.errorMessage ?? `Native command "${input.command}" did not verify.`,
      outputSummary: response.errorMessage ?? `Command "${input.command}" failed.`,
      data: toToolData(response.data),
    };
  }

  return {
    ok: true,
    verified: true,
    outputSummary: `Verified native execution of ${input.command} in ${response.durationMs}ms.`,
    data: toToolData(response.data),
  };
}
