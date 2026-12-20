/**
 * NEXUS Phase 5.1 — Scheduler Types & Interfaces
 *
 * Defines structured scheduled tasks, execution states, delay parsing,
 * verification evidence, and recovery payloads.
 */

import type { NativeCommandName } from '../native/nativeCommandLayer.ts';
import type { NmaiStructuredError } from '../nmai/errorRecovery.ts';
import type { VerificationEvidence, VerificationOutcomeState } from '../nmai/verificationEngine.ts';

export type SchedulerTaskState =
  | 'created'
  | 'scheduled'
  | 'countdown'
  | 'waiting'
  | 'executing'
  | 'executed'
  | 'verified'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'unconfirmed';

export interface ScheduledTask {
  id: string;
  rawPrompt: string;
  actionTitle: string;
  nativeCommand: NativeCommandName;
  params: Record<string, unknown>;
  canonicalActionId?: string;
  createdAt: string;
  scheduledFor: string; // ISO timestamp
  delaySeconds: number;
  remainingSeconds: number;
  status: SchedulerTaskState;
  approved: boolean;
  recurring?: boolean;
  executionResult?: {
    ok: boolean;
    verified: boolean;
    verificationStatus?: VerificationOutcomeState;
    verificationEvidence?: VerificationEvidence | null;
    durationMs?: number;
    error?: NmaiStructuredError | null;
    note?: string;
  };
  cancellationReason?: string;
  updatedAt: string;
}

export interface DelayParseResult {
  success: boolean;
  actionTitle: string;
  nativeCommand: NativeCommandName;
  params: Record<string, unknown>;
  delaySeconds: number;
  canonicalActionId?: string;
  error?: string;
}
