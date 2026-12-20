/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 2: Truthful Verification Engine
 *
 * Enforces an explicit 5-state outcome contract so a successful OS dispatch is
 * NEVER automatically treated as a verified execution:
 *   - dispatched   : handed off to Android OS (Intent, gesture, postDelayed, cancelNotification)
 *   - executed     : synchronous action API returned without error, awaiting state readback
 *   - verified     : post-action readback explicitly matched expected predicate with evidence
 *   - failed       : action failed or post-action readback directly contradicted expectation
 *   - unconfirmed  : readback unavailable (e.g. Accessibility off, FLAG_SECURE, password redaction)
 *
 * Reuses Stage 1 types from `nmaiTypes.ts`. Pure, offline-capable, zero execution
 * logic, zero external dependencies. Also exports `MacroStepVerificationContract`
 * so Stage 3 macros can verify every step individually.
 */

import type { NativeCommandName } from '../native/nativeCommandLayer.ts';
import type { WorkflowVerificationRequirement } from './nmaiTypes.ts';

export const VERIFICATION_ENGINE_VERSION = '1.0.0' as const;

export type VerificationOutcomeState =
  | 'dispatched'
  | 'executed'
  | 'verified'
  | 'failed'
  | 'unconfirmed';

export type UnconfirmedReason =
  | 'accessibility_disabled'
  | 'notification_listener_disabled'
  | 'readback_unavailable'
  | 'password_field_redacted'
  | 'flag_secure'
  | 'timeout'
  | 'unsupported_predicate'
  | 'unknown_state';

export type VerificationEvidenceSource =
  | 'accessibility-service'
  | 'hardware-readback'
  | 'notification-listener'
  | 'intent-resolution'
  | 'os-callback'
  | 'unavailable';

export type VerificationPredicateSpec =
  | {
      kind: 'foreground_package';
      expectedPackage: string;
    }
  | {
      kind: 'screen_state_changed';
      baselineHash: string | null;
    }
  | {
      kind: 'visible_node_text';
      expectedText: string;
      matchMode?: 'exact' | 'contains';
      caseSensitive?: boolean;
    }
  | {
      kind: 'editable_text_readback';
      expectedText: string;
      viewId?: string;
      isPasswordField?: boolean;
    }
  | {
      kind: 'torch_state';
      expectedOn: boolean;
    }
  | {
      kind: 'volume_range';
      stream?: string;
      targetPercent: number;
      /** Defaults to 8% to allow discrete Android AudioManager volume steps. */
      tolerancePercent?: number;
    }
  | {
      kind: 'brightness_range';
      targetPercent: number;
      /** Defaults to 10% to allow OS scaling/rounding differences. */
      tolerancePercent?: number;
    }
  | {
      kind: 'notification_removed';
      notificationKey: string;
    };

export interface VerificationEvidence {
  predicateKind: VerificationPredicateSpec['kind'] | 'none';
  source: VerificationEvidenceSource;
  observedValue: string | number | boolean | null;
  expectedValue: string | number | boolean | null;
  capturedAt: string;
  attempts: number;
  elapsedMs: number;
  note?: string;
}

export interface VerificationResult {
  status: VerificationOutcomeState;
  /** Strictly `true` ONLY when `status === 'verified'`. */
  verified: boolean;
  dispatched: boolean;
  executed: boolean;
  predicateKind: VerificationPredicateSpec['kind'] | 'none';
  reason: string;
  evidence: VerificationEvidence | null;
  unconfirmedReason?: UnconfirmedReason;
  attempts: number;
  durationMs: number;
}

/**
 * Forward-compatible per-step verification contract for Stage 3 macro refactor.
 * Stage 2 does not refactor macro execution; it only establishes this contract.
 */
export interface MacroStepVerificationContract {
  stepId: string;
  command: NativeCommandName;
  predicate: VerificationPredicateSpec;
  timeoutMs: number;
  pollIntervalMs: number;
  requiredForStepSuccess: boolean;
  onUnconfirmed: 'fail' | 'mark_unconfirmed';
}

export interface VerificationNodeSnapshot {
  text?: string;
  contentDescription?: string;
  viewId?: string;
  isEditable?: boolean;
  isPassword?: boolean;
}

export interface VerificationProbes {
  getForegroundContext?: () => Promise<{
    ok: boolean;
    packageName?: string;
    error?: string;
  } | null>;
  getScreenHash?: () => Promise<{
    ok: boolean;
    hash?: string;
    flagSecure?: boolean;
    error?: string;
  } | null>;
  findVisibleNodes?: (query: string) => Promise<{
    ok: boolean;
    nodes?: VerificationNodeSnapshot[];
    error?: string;
  } | null>;
  readEditableText?: (viewId?: string) => Promise<{
    ok: boolean;
    text?: string;
    found?: boolean;
    isPassword?: boolean;
    error?: string;
  } | null>;
  readTorchState?: () => Promise<{
    ok: boolean;
    torchOn?: boolean;
    error?: string;
  } | null>;
  readVolumePercent?: (stream: string) => Promise<{
    ok: boolean;
    percent?: number;
    error?: string;
  } | null>;
  readBrightnessPercent?: () => Promise<{
    ok: boolean;
    percent?: number;
    error?: string;
  } | null>;
  isNotificationActive?: (key: string) => Promise<{
    ok: boolean;
    active?: boolean;
    error?: string;
  } | null>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface VerifyPredicateOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  maxAttempts?: number;
  signal?: AbortSignal;
  dispatchConfirmed?: boolean;
  executedConfirmed?: boolean;
}

export const DEFAULT_VERIFICATION_TIMEOUT_MS = 2500;
export const DEFAULT_VERIFICATION_POLL_INTERVAL_MS = 250;
export const DEFAULT_VOLUME_TOLERANCE_PERCENT = 8;
export const DEFAULT_BRIGHTNESS_TOLERANCE_PERCENT = 10;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function classifyErrorAsUnconfirmed(error?: string): UnconfirmedReason | null {
  if (!error) return null;
  const code = error.trim().toUpperCase();
  if (
    code === 'SERVICE_OFF' ||
    code === 'ACCESSIBILITY_DISABLED' ||
    code === 'PERMISSION_DENIED'
  ) {
    return 'accessibility_disabled';
  }
  if (code === 'NOTIFICATION_ACCESS_DISABLED' || code === 'LISTENER_DISCONNECTED') {
    return 'notification_listener_disabled';
  }
  if (code === 'FLAG_SECURE' || code === 'PROTECTED_WINDOW') {
    return 'flag_secure';
  }
  if (code === 'PASSWORD_FIELD_REDACTED') {
    return 'password_field_redacted';
  }
  if (code === 'UNAVAILABLE' || code === 'READBACK_UNAVAILABLE') {
    return 'readback_unavailable';
  }
  return null;
}

/**
 * Deterministic, privacy-safe 32-bit FNV-1a hash of visible screen context.
 * Strictly omits password node text so credentials are never hashed or leaked.
 */
export function computeScreenStateHash(input: {
  packageName?: string;
  nodes?: VerificationNodeSnapshot[];
}): string {
  const parts: string[] = [`pkg:${(input.packageName ?? '').trim()}`];
  const nodes = input.nodes ?? [];
  for (const node of nodes) {
    const vid = (node.viewId ?? '').trim();
    const desc = (node.contentDescription ?? '').trim().slice(0, 80);
    const txt = node.isPassword ? '[REDACTED_PASSWORD]' : (node.text ?? '').trim().slice(0, 80);
    if (!vid && !desc && !txt) continue;
    parts.push(`${vid}|${desc}|${txt}`);
  }
  const canonical = parts.join('\n');
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Maps a raw native command response into the strict 5-state contract without
 * ever upgrading `dispatched`, `executed`, or `unconfirmed` into `verified`.
 */
export function classifyNativeVerificationStatus(payload: {
  ok: boolean;
  verified: boolean;
  dispatched?: boolean;
  executed?: boolean;
  verificationStatus?: VerificationOutcomeState;
  errorCode?: string;
}): VerificationOutcomeState {
  if (payload.verificationStatus) {
    // Safety invariant: never accept 'verified' if verified flag is explicitly false
    if (payload.verificationStatus === 'verified' && !payload.verified) {
      return payload.ok ? 'unconfirmed' : 'failed';
    }
    return payload.verificationStatus;
  }

  if (payload.ok && payload.verified) {
    return 'verified';
  }
  if (!payload.ok) {
    if (payload.errorCode === 'VERIFICATION_UNCONFIRMED') return 'unconfirmed';
    if (payload.dispatched && !payload.executed) return 'dispatched';
    return 'failed';
  }
  // ok === true && verified === false: NEVER silently upgrade to 'verified'
  if (payload.executed) return 'executed';
  if (payload.dispatched) return 'dispatched';
  return 'unconfirmed';
}

interface SingleProbeOutcome {
  kind: 'matched' | 'mismatch' | 'unconfirmed_permanent' | 'unconfirmed_transient';
  source: VerificationEvidenceSource;
  observedValue: string | number | boolean | null;
  expectedValue: string | number | boolean | null;
  reason: string;
  unconfirmedReason?: UnconfirmedReason;
  note?: string;
}

async function evaluatePredicateOnce(
  spec: VerificationPredicateSpec,
  probes: VerificationProbes
): Promise<SingleProbeOutcome> {
  switch (spec.kind) {
    case 'foreground_package': {
      if (!probes.getForegroundContext) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'unavailable',
          observedValue: null,
          expectedValue: spec.expectedPackage,
          reason: 'Foreground context probe is unavailable (AccessibilityService required).',
          unconfirmedReason: 'readback_unavailable',
        };
      }
      const res = await probes.getForegroundContext();
      if (!res) {
        return {
          kind: 'unconfirmed_transient',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.expectedPackage,
          reason: 'Foreground context probe returned empty response.',
          unconfirmedReason: 'unknown_state',
        };
      }
      if (!res.ok) {
        const permanent = classifyErrorAsUnconfirmed(res.error);
        if (permanent) {
          return {
            kind: 'unconfirmed_permanent',
            source: 'accessibility-service',
            observedValue: null,
            expectedValue: spec.expectedPackage,
            reason: `Cannot inspect foreground package: ${res.error ?? permanent}.`,
            unconfirmedReason: permanent,
          };
        }
        return {
          kind: 'unconfirmed_transient',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.expectedPackage,
          reason: `Foreground package temporarily unavailable: ${res.error ?? 'NO_ACTIVE_WINDOW'}.`,
          unconfirmedReason: 'unknown_state',
        };
      }
      const observed = (res.packageName ?? '').trim();
      const expected = spec.expectedPackage.trim();
      if (!observed) {
        return {
          kind: 'unconfirmed_transient',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: expected,
          reason: 'Active window reported empty packageName.',
          unconfirmedReason: 'unknown_state',
        };
      }
      if (observed === expected) {
        return {
          kind: 'matched',
          source: 'accessibility-service',
          observedValue: observed,
          expectedValue: expected,
          reason: `Foreground package matched "${expected}".`,
        };
      }
      return {
        kind: 'mismatch',
        source: 'accessibility-service',
        observedValue: observed,
        expectedValue: expected,
        reason: `Expected foreground package "${expected}", observed "${observed}".`,
      };
    }

    case 'screen_state_changed': {
      if (!probes.getScreenHash) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'unavailable',
          observedValue: null,
          expectedValue: spec.baselineHash ? `!= ${spec.baselineHash}` : 'non-empty-hash',
          reason: 'Screen state hash probe is unavailable.',
          unconfirmedReason: 'readback_unavailable',
        };
      }
      const res = await probes.getScreenHash();
      if (!res) {
        return {
          kind: 'unconfirmed_transient',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.baselineHash ? `!= ${spec.baselineHash}` : 'non-empty-hash',
          reason: 'Screen state hash probe returned empty response.',
          unconfirmedReason: 'unknown_state',
        };
      }
      if (res.flagSecure) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.baselineHash ? `!= ${spec.baselineHash}` : 'non-empty-hash',
          reason: 'Active window is protected by FLAG_SECURE; screen state cannot be verified.',
          unconfirmedReason: 'flag_secure',
        };
      }
      if (!res.ok) {
        const permanent = classifyErrorAsUnconfirmed(res.error);
        return {
          kind: permanent ? 'unconfirmed_permanent' : 'unconfirmed_transient',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.baselineHash ? `!= ${spec.baselineHash}` : 'non-empty-hash',
          reason: `Screen hash readback failed: ${res.error ?? 'unknown'}.`,
          unconfirmedReason: permanent ?? 'unknown_state',
        };
      }
      const observedHash = (res.hash ?? '').trim();
      if (!observedHash) {
        return {
          kind: 'unconfirmed_transient',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.baselineHash ? `!= ${spec.baselineHash}` : 'non-empty-hash',
          reason: 'Screen hash probe returned an empty hash.',
          unconfirmedReason: 'unknown_state',
        };
      }
      if (!spec.baselineHash) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'accessibility-service',
          observedValue: observedHash,
          expectedValue: null,
          reason: 'Baseline screen hash was not captured; cannot prove screen state changed.',
          unconfirmedReason: 'unknown_state',
        };
      }
      if (observedHash !== spec.baselineHash) {
        return {
          kind: 'matched',
          source: 'accessibility-service',
          observedValue: observedHash,
          expectedValue: `!= ${spec.baselineHash}`,
          reason: `Screen state hash changed from ${spec.baselineHash} to ${observedHash}.`,
        };
      }
      return {
        kind: 'mismatch',
        source: 'accessibility-service',
        observedValue: observedHash,
        expectedValue: `!= ${spec.baselineHash}`,
        reason: `Screen state hash remained unchanged (${observedHash}).`,
      };
    }

    case 'visible_node_text': {
      if (!probes.findVisibleNodes) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'unavailable',
          observedValue: null,
          expectedValue: spec.expectedText,
          reason: 'Visible node inspection probe is unavailable.',
          unconfirmedReason: 'readback_unavailable',
        };
      }
      const res = await probes.findVisibleNodes(spec.expectedText);
      if (!res || !res.ok) {
        const permanent = classifyErrorAsUnconfirmed(res?.error);
        return {
          kind: permanent ? 'unconfirmed_permanent' : 'unconfirmed_transient',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.expectedText,
          reason: `Cannot inspect visible nodes: ${res?.error ?? 'no response'}.`,
          unconfirmedReason: permanent ?? 'unknown_state',
        };
      }
      const nodes = res.nodes ?? [];
      const mode = spec.matchMode ?? 'contains';
      const expectedRaw = spec.expectedText;
      const expectedCmp = spec.caseSensitive ? expectedRaw : expectedRaw.toLowerCase();

      let matchedText: string | null = null;
      for (const node of nodes) {
        if (node.isPassword) continue;
        const candidates = [node.text ?? '', node.contentDescription ?? ''];
        for (const candidate of candidates) {
          const cmp = spec.caseSensitive ? candidate : candidate.toLowerCase();
          const hit = mode === 'exact' ? cmp === expectedCmp : cmp.includes(expectedCmp);
          if (hit) {
            matchedText = candidate;
            break;
          }
        }
        if (matchedText !== null) break;
      }

      if (matchedText !== null) {
        return {
          kind: 'matched',
          source: 'accessibility-service',
          observedValue: matchedText.slice(0, 120),
          expectedValue: expectedRaw,
          reason: `Found visible node matching "${expectedRaw}".`,
        };
      }
      return {
        kind: 'mismatch',
        source: 'accessibility-service',
        observedValue: nodes.length === 0 ? null : `${nodes.length} nodes checked`,
        expectedValue: expectedRaw,
        reason: `No visible node text/description matched "${expectedRaw}".`,
      };
    }

    case 'editable_text_readback': {
      if (spec.isPasswordField) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: '[REDACTED_PASSWORD]',
          reason: 'Password field readback is strictly redacted for privacy.',
          unconfirmedReason: 'password_field_redacted',
        };
      }
      if (!probes.readEditableText) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'unavailable',
          observedValue: null,
          expectedValue: spec.expectedText,
          reason: 'Editable text readback probe is unavailable.',
          unconfirmedReason: 'readback_unavailable',
        };
      }
      const res = await probes.readEditableText(spec.viewId);
      if (!res || !res.ok) {
        const permanent = classifyErrorAsUnconfirmed(res?.error);
        return {
          kind: permanent ? 'unconfirmed_permanent' : 'unconfirmed_transient',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.expectedText,
          reason: `Editable text readback failed: ${res?.error ?? 'no response'}.`,
          unconfirmedReason: permanent ?? 'unknown_state',
        };
      }
      if (res.isPassword) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: '[REDACTED_PASSWORD]',
          reason: 'Target editable node is a password field; readback redacted.',
          unconfirmedReason: 'password_field_redacted',
        };
      }
      if (res.found === false) {
        return {
          kind: 'mismatch',
          source: 'accessibility-service',
          observedValue: null,
          expectedValue: spec.expectedText,
          reason: spec.viewId
            ? `Editable field "${spec.viewId}" not found for readback.`
            : 'No focused/editable field found for readback.',
        };
      }
      const observed = res.text ?? '';
      if (observed === spec.expectedText) {
        return {
          kind: 'matched',
          source: 'accessibility-service',
          observedValue: observed,
          expectedValue: spec.expectedText,
          reason: 'Editable text readback matched expected text exactly.',
        };
      }
      return {
        kind: 'mismatch',
        source: 'accessibility-service',
        observedValue: observed,
        expectedValue: spec.expectedText,
        reason: `Editable text mismatch: expected "${spec.expectedText}", observed "${observed}".`,
      };
    }

    case 'torch_state': {
      if (!probes.readTorchState) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'unavailable',
          observedValue: null,
          expectedValue: spec.expectedOn,
          reason: 'Torch hardware readback probe is unavailable.',
          unconfirmedReason: 'readback_unavailable',
        };
      }
      const res = await probes.readTorchState();
      if (!res || !res.ok || typeof res.torchOn !== 'boolean') {
        const permanent = classifyErrorAsUnconfirmed(res?.error);
        return {
          kind: permanent ? 'unconfirmed_permanent' : 'unconfirmed_transient',
          source: 'hardware-readback',
          observedValue: null,
          expectedValue: spec.expectedOn,
          reason: `Torch state readback unavailable: ${res?.error ?? 'invalid state'}.`,
          unconfirmedReason: permanent ?? 'unknown_state',
        };
      }
      if (res.torchOn === spec.expectedOn) {
        return {
          kind: 'matched',
          source: 'hardware-readback',
          observedValue: res.torchOn,
          expectedValue: spec.expectedOn,
          reason: `Torch state verified as ${res.torchOn ? 'ON' : 'OFF'}.`,
        };
      }
      return {
        kind: 'mismatch',
        source: 'hardware-readback',
        observedValue: res.torchOn,
        expectedValue: spec.expectedOn,
        reason: `Torch state mismatch: expected ${spec.expectedOn}, observed ${res.torchOn}.`,
      };
    }

    case 'volume_range': {
      const stream = spec.stream ?? 'media';
      const tolerance = spec.tolerancePercent ?? DEFAULT_VOLUME_TOLERANCE_PERCENT;
      if (!probes.readVolumePercent) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'unavailable',
          observedValue: null,
          expectedValue: spec.targetPercent,
          reason: 'AudioManager volume readback probe is unavailable.',
          unconfirmedReason: 'readback_unavailable',
        };
      }
      const res = await probes.readVolumePercent(stream);
      if (!res || !res.ok || typeof res.percent !== 'number' || !Number.isFinite(res.percent)) {
        const permanent = classifyErrorAsUnconfirmed(res?.error);
        return {
          kind: permanent ? 'unconfirmed_permanent' : 'unconfirmed_transient',
          source: 'hardware-readback',
          observedValue: null,
          expectedValue: spec.targetPercent,
          reason: `Volume readback unavailable for stream "${stream}": ${res?.error ?? 'invalid value'}.`,
          unconfirmedReason: permanent ?? 'unknown_state',
        };
      }
      const delta = Math.abs(res.percent - spec.targetPercent);
      if (delta <= tolerance) {
        return {
          kind: 'matched',
          source: 'hardware-readback',
          observedValue: res.percent,
          expectedValue: spec.targetPercent,
          reason: `Volume (${stream}) verified at ${res.percent}% (target ${spec.targetPercent}% ±${tolerance}%).`,
        };
      }
      return {
        kind: 'mismatch',
        source: 'hardware-readback',
        observedValue: res.percent,
        expectedValue: spec.targetPercent,
        reason: `Volume (${stream}) mismatch: observed ${res.percent}%, expected ${spec.targetPercent}% (±${tolerance}%).`,
      };
    }

    case 'brightness_range': {
      const tolerance = spec.tolerancePercent ?? DEFAULT_BRIGHTNESS_TOLERANCE_PERCENT;
      if (!probes.readBrightnessPercent) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'unavailable',
          observedValue: null,
          expectedValue: spec.targetPercent,
          reason: 'System brightness readback probe is unavailable.',
          unconfirmedReason: 'readback_unavailable',
        };
      }
      const res = await probes.readBrightnessPercent();
      if (!res || !res.ok || typeof res.percent !== 'number' || !Number.isFinite(res.percent)) {
        const permanent = classifyErrorAsUnconfirmed(res?.error);
        return {
          kind: permanent ? 'unconfirmed_permanent' : 'unconfirmed_transient',
          source: 'hardware-readback',
          observedValue: null,
          expectedValue: spec.targetPercent,
          reason: `Brightness readback unavailable: ${res?.error ?? 'invalid value'}.`,
          unconfirmedReason: permanent ?? 'unknown_state',
        };
      }
      const delta = Math.abs(res.percent - spec.targetPercent);
      if (delta <= tolerance) {
        return {
          kind: 'matched',
          source: 'hardware-readback',
          observedValue: res.percent,
          expectedValue: spec.targetPercent,
          reason: `Screen brightness verified at ${res.percent}% (target ${spec.targetPercent}% ±${tolerance}%).`,
        };
      }
      return {
        kind: 'mismatch',
        source: 'hardware-readback',
        observedValue: res.percent,
        expectedValue: spec.targetPercent,
        reason: `Screen brightness mismatch: observed ${res.percent}%, expected ${spec.targetPercent}% (±${tolerance}%).`,
      };
    }

    case 'notification_removed': {
      if (!probes.isNotificationActive) {
        return {
          kind: 'unconfirmed_permanent',
          source: 'unavailable',
          observedValue: null,
          expectedValue: false,
          reason: 'NotificationListener readback probe is unavailable.',
          unconfirmedReason: 'readback_unavailable',
        };
      }
      const res = await probes.isNotificationActive(spec.notificationKey);
      if (!res || !res.ok || typeof res.active !== 'boolean') {
        const permanent = classifyErrorAsUnconfirmed(res?.error);
        if (permanent === 'accessibility_disabled') {
          return {
            kind: 'unconfirmed_permanent',
            source: 'notification-listener',
            observedValue: null,
            expectedValue: false,
            reason: `NotificationListener access unavailable: ${res?.error ?? 'permission denied'}.`,
            unconfirmedReason: 'notification_listener_disabled',
          };
        }
        return {
          kind: permanent ? 'unconfirmed_permanent' : 'unconfirmed_transient',
          source: 'notification-listener',
          observedValue: null,
          expectedValue: false,
          reason: `Notification status readback unavailable: ${res?.error ?? 'invalid response'}.`,
          unconfirmedReason: permanent ?? 'unknown_state',
        };
      }
      if (res.active === false) {
        return {
          kind: 'matched',
          source: 'notification-listener',
          observedValue: false,
          expectedValue: false,
          reason: `Notification "${spec.notificationKey}" confirmed removed from active notifications.`,
        };
      }
      return {
        kind: 'mismatch',
        source: 'notification-listener',
        observedValue: true,
        expectedValue: false,
        reason: `Notification "${spec.notificationKey}" is still present in active notifications.`,
      };
    }
  }
}

/**
 * Executes a bounded, read-only post-action verification loop against real
 * probe readbacks. Handles delayed Android operations honestly without ever
 * fabricating success on timeout or missing permissions.
 */
export async function verifyPredicate(
  spec: VerificationPredicateSpec,
  probes: VerificationProbes,
  options: VerifyPredicateOptions = {}
): Promise<VerificationResult> {
  const now = probes.now ?? (() => Date.now());
  const sleep = probes.sleep ?? defaultSleep;
  const startedAt = now();
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_VERIFICATION_TIMEOUT_MS);
  const pollIntervalMs = Math.max(0, options.pollIntervalMs ?? DEFAULT_VERIFICATION_POLL_INTERVAL_MS);
  const maxAttempts = Math.max(1, options.maxAttempts ?? 20);
  const dispatched = options.dispatchConfirmed ?? true;
  const executed = options.executedConfirmed ?? false;

  if (options.signal?.aborted) {
    const durationMs = Math.max(0, now() - startedAt);
    return {
      status: 'unconfirmed',
      verified: false,
      dispatched,
      executed,
      predicateKind: spec.kind,
      reason: 'Verification aborted before probe execution.',
      unconfirmedReason: 'unknown_state',
      evidence: null,
      attempts: 0,
      durationMs,
    };
  }

  let attempts = 0;
  let lastOutcome: SingleProbeOutcome | null = null;

  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      lastOutcome = await evaluatePredicateOnce(spec, probes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastOutcome = {
        kind: 'unconfirmed_transient',
        source: 'unavailable',
        observedValue: null,
        expectedValue: null,
        reason: `Verification probe threw an error: ${msg}`,
        unconfirmedReason: 'readback_unavailable',
      };
    }

    const elapsedMs = Math.max(0, now() - startedAt);
    const evidence: VerificationEvidence = {
      predicateKind: spec.kind,
      source: lastOutcome.source,
      observedValue: lastOutcome.observedValue,
      expectedValue: lastOutcome.expectedValue,
      capturedAt: new Date(now()).toISOString(),
      attempts,
      elapsedMs,
      note: lastOutcome.note,
    };

    if (lastOutcome.kind === 'matched') {
      return {
        status: 'verified',
        verified: true,
        dispatched,
        executed: true,
        predicateKind: spec.kind,
        reason: lastOutcome.reason,
        evidence,
        attempts,
        durationMs: elapsedMs,
      };
    }

    if (lastOutcome.kind === 'unconfirmed_permanent') {
      return {
        status: 'unconfirmed',
        verified: false,
        dispatched,
        executed,
        predicateKind: spec.kind,
        reason: lastOutcome.reason,
        unconfirmedReason: lastOutcome.unconfirmedReason ?? 'readback_unavailable',
        evidence,
        attempts,
        durationMs: elapsedMs,
      };
    }

    if (elapsedMs >= timeoutMs || attempts >= maxAttempts) {
      break;
    }
    if (options.signal?.aborted) {
      return {
        status: 'unconfirmed',
        verified: false,
        dispatched,
        executed,
        predicateKind: spec.kind,
        reason: 'Verification aborted while waiting for Android state update.',
        unconfirmedReason: 'unknown_state',
        evidence,
        attempts,
        durationMs: elapsedMs,
      };
    }

    const remainingMs = timeoutMs - elapsedMs;
    await sleep(Math.min(pollIntervalMs, Math.max(0, remainingMs)));
  }

  const finalElapsedMs = Math.max(0, now() - startedAt);
  const finalOutcome = lastOutcome!;
  const finalEvidence: VerificationEvidence = {
    predicateKind: spec.kind,
    source: finalOutcome.source,
    observedValue: finalOutcome.observedValue,
    expectedValue: finalOutcome.expectedValue,
    capturedAt: new Date(now()).toISOString(),
    attempts,
    elapsedMs: finalElapsedMs,
    note: `Timed out after ${finalElapsedMs}ms (${attempts} attempt${attempts === 1 ? '' : 's'}).`,
  };

  if (finalOutcome.kind === 'mismatch') {
    return {
      status: 'failed',
      verified: false,
      dispatched,
      executed,
      predicateKind: spec.kind,
      reason: finalOutcome.reason,
      evidence: finalEvidence,
      attempts,
      durationMs: finalElapsedMs,
    };
  }

  return {
    status: 'unconfirmed',
    verified: false,
    dispatched,
    executed,
    predicateKind: spec.kind,
    reason: finalOutcome.reason || 'Verification timed out without readable state.',
    unconfirmedReason: finalOutcome.unconfirmedReason ?? 'timeout',
    evidence: finalEvidence,
    attempts,
    durationMs: finalElapsedMs,
  };
}

/**
 * Bridges Stage 1 `WorkflowVerificationRequirement` records directly into
 * Stage 2 truthful predicate verification.
 */
export async function verifyWorkflowRequirement(
  requirement: WorkflowVerificationRequirement,
  context: {
    expectedPackage?: string;
    baselineScreenHash?: string | null;
    expectedText?: string;
    expectedTorchOn?: boolean;
    targetVolumePercent?: number;
    volumeStream?: string;
    targetBrightnessPercent?: number;
    notificationKey?: string;
  },
  probes: VerificationProbes,
  options?: VerifyPredicateOptions
): Promise<VerificationResult> {
  switch (requirement.predicate) {
    case 'foreground_package_matches':
      if (!context.expectedPackage) {
        return makeUnsupportedResult('Missing expectedPackage for foreground_package_matches.');
      }
      return verifyPredicate(
        { kind: 'foreground_package', expectedPackage: context.expectedPackage },
        probes,
        options
      );
    case 'screen_state_changed':
      return verifyPredicate(
        { kind: 'screen_state_changed', baselineHash: context.baselineScreenHash ?? null },
        probes,
        options
      );
    case 'node_text_or_id_present':
      if (!context.expectedText) {
        return makeUnsupportedResult('Missing expectedText for node_text_or_id_present.');
      }
      return verifyPredicate(
        { kind: 'visible_node_text', expectedText: context.expectedText },
        probes,
        options
      );
    case 'torch_state_readback':
      if (typeof context.expectedTorchOn !== 'boolean') {
        return makeUnsupportedResult('Missing expectedTorchOn for torch_state_readback.');
      }
      return verifyPredicate(
        { kind: 'torch_state', expectedOn: context.expectedTorchOn },
        probes,
        options
      );
    case 'volume_range_readback':
      if (typeof context.targetVolumePercent !== 'number') {
        return makeUnsupportedResult('Missing targetVolumePercent for volume_range_readback.');
      }
      return verifyPredicate(
        {
          kind: 'volume_range',
          stream: context.volumeStream,
          targetPercent: context.targetVolumePercent,
        },
        probes,
        options
      );
    case 'brightness_range_readback':
      if (typeof context.targetBrightnessPercent !== 'number') {
        return makeUnsupportedResult(
          'Missing targetBrightnessPercent for brightness_range_readback.'
        );
      }
      return verifyPredicate(
        { kind: 'brightness_range', targetPercent: context.targetBrightnessPercent },
        probes,
        options
      );
    default:
      return makeUnsupportedResult(
        `Workflow predicate "${requirement.predicate}" requires caller-specific readback in a later stage.`
      );
  }
}

function makeUnsupportedResult(reason: string): VerificationResult {
  return {
    status: 'unconfirmed',
    verified: false,
    dispatched: true,
    executed: false,
    predicateKind: 'none',
    reason,
    unconfirmedReason: 'unsupported_predicate',
    evidence: null,
    attempts: 0,
    durationMs: 0,
  };
}
