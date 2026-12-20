/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 3
 * Structured Error Taxonomy & Controlled Recovery Engine
 *
 * Defines the canonical 20-code NMAI error taxonomy, legacy NativeErrorCode
 * normalization, sensitive-data redaction, and a bounded, auditable recovery
 * engine that strictly refuses to auto-retry destructive, approval-gated,
 * permission-blocked, cancelled, or unverified operations.
 */

import { filterSensitiveMemoryContent } from '../memory/memoryPrivacy.ts';

export const NMAI_ERROR_CODES = [
  'ACTION_NOT_FOUND',
  'INVALID_ARGUMENT',
  'PERMISSION_DENIED',
  'PERMISSION_REQUIRED',
  'CAPABILITY_UNAVAILABLE',
  'DEVICE_UNAVAILABLE',
  'APP_NOT_INSTALLED',
  'APP_LAUNCH_FAILED',
  'TIMEOUT',
  'CANCELLED',
  'ABORT_NOT_INTERRUPTIBLE',
  'NATIVE_BRIDGE_UNAVAILABLE',
  'EXECUTION_FAILED',
  'VERIFICATION_FAILED',
  'VERIFICATION_UNCONFIRMED',
  'SELECTOR_NOT_FOUND',
  'UI_CHANGED',
  'NETWORK_UNAVAILABLE',
  'RESOURCE_UNAVAILABLE',
  'UNKNOWN_ERROR',
] as const;

export type NmaiErrorCode = (typeof NMAI_ERROR_CODES)[number];

export type NmaiErrorCategory =
  | 'registry'
  | 'validation'
  | 'permission'
  | 'capability'
  | 'app'
  | 'timing'
  | 'cancellation'
  | 'bridge'
  | 'execution'
  | 'verification'
  | 'ui'
  | 'environment'
  | 'unknown';

export type RecoveryStrategy =
  | 'none'
  | 'retry_with_backoff'
  | 'check_bridge_and_retry'
  | 'refresh_screen_and_reassess'
  | 'stop_and_refresh_ui'
  | 'request_user_action'
  | 'suggest_app_discovery'
  | 'explain_limitation'
  | 'surface_unverified_evidence';

export interface NmaiStructuredError {
  errorCode: NmaiErrorCode;
  category: NmaiErrorCategory;
  message: string;
  recoverable: boolean;
  retryable: boolean;
  suggestedRecovery: RecoveryStrategy;
  recoveryGuidance: string;
  requestId?: string;
  actionId?: string;
  legacyErrorCode?: string;
  redacted?: boolean;
  timestamp: string;
}

export interface RecoveryAttemptRecord {
  attempt: number;
  errorCode: NmaiErrorCode | null;
  strategy: RecoveryStrategy;
  delayMs: number;
  outcome: 'succeeded' | 'failed' | 'unconfirmed' | 'cancelled' | 'stopped';
  message: string;
  timestamp: string;
}

export interface RetryInfo {
  attempts: number;
  maxRetries: number;
  retried: boolean;
  history: RecoveryAttemptRecord[];
}

export interface ActionSafetyMetadata {
  actionId: string;
  retryable?: boolean;
  destructive?: boolean;
  requiresApproval?: boolean;
  cancellable?: boolean;
}

export interface ClassifyErrorInput {
  legacyErrorCode?: string;
  message?: string;
  verificationStatus?: 'dispatched' | 'executed' | 'verified' | 'failed' | 'unconfirmed';
  requestId?: string;
  actionId?: string;
  safety?: Partial<ActionSafetyMetadata>;
  timestamp?: string;
}

export const DEFAULT_MAX_RETRIES = 2;
export const HARD_MAX_RETRIES = 5;
export const DEFAULT_BASE_BACKOFF_MS = 250;
export const HARD_MAX_BACKOFF_MS = 10_000;

const EXTRA_SENSITIVE_ERROR_PATTERNS: Array<{ rx: RegExp; replacement: string }> = [
  { rx: /\b(?:otp|verification\s+code|passcode|pin|password|token|secret|cvv)\b[^\n,;]{0,36}/gi, replacement: '[REDACTED_SENSITIVE]' },
  { rx: /\b\d{6,8}\b/g, replacement: '[REDACTED_CODE]' },
  { rx: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replacement: '[REDACTED_EMAIL]' },
  { rx: /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, replacement: '[REDACTED_PHONE]' },
];

export function redactErrorMessage(raw: string): { text: string; redacted: boolean } {
  if (!raw) return { text: '', redacted: false };
  const base = filterSensitiveMemoryContent(raw);
  let text = base.text;
  let redacted = base.redacted;
  for (const rule of EXTRA_SENSITIVE_ERROR_PATTERNS) {
    rule.rx.lastIndex = 0;
    const next = text.replace(rule.rx, rule.replacement);
    if (next !== text) {
      redacted = true;
      text = next;
    }
  }
  return { text, redacted };
}

interface ErrorCodeMeta {
  category: NmaiErrorCategory;
  recoverable: boolean;
  inherentlyRetryable: boolean;
  defaultStrategy: RecoveryStrategy;
  guidance: string;
}

const ERROR_CODE_META: Record<NmaiErrorCode, ErrorCodeMeta> = {
  ACTION_NOT_FOUND: {
    category: 'registry',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'none',
    guidance: 'The requested action is not registered in the NMAI unified action registry.',
  },
  INVALID_ARGUMENT: {
    category: 'validation',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'none',
    guidance: 'Fix the invalid or missing action arguments before dispatching again.',
  },
  PERMISSION_DENIED: {
    category: 'permission',
    recoverable: true,
    inherentlyRetryable: false,
    defaultStrategy: 'request_user_action',
    guidance: 'Ask the user to grant the required Android permission in Settings; do not auto-retry.',
  },
  PERMISSION_REQUIRED: {
    category: 'permission',
    recoverable: true,
    inherentlyRetryable: false,
    defaultStrategy: 'request_user_action',
    guidance: 'Explicit user permission or approval is required before executing this action.',
  },
  CAPABILITY_UNAVAILABLE: {
    category: 'capability',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'explain_limitation',
    guidance: 'This capability is unsupported on the current device or Android API level.',
  },
  DEVICE_UNAVAILABLE: {
    category: 'capability',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'explain_limitation',
    guidance: 'The target hardware or device service is currently unavailable.',
  },
  APP_NOT_INSTALLED: {
    category: 'app',
    recoverable: true,
    inherentlyRetryable: false,
    defaultStrategy: 'suggest_app_discovery',
    guidance: 'The requested app is not installed. Refresh installed apps or suggest an alternative.',
  },
  APP_LAUNCH_FAILED: {
    category: 'app',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'explain_limitation',
    guidance: 'Android did not confirm launching the requested app activity.',
  },
  TIMEOUT: {
    category: 'timing',
    recoverable: true,
    inherentlyRetryable: true,
    defaultStrategy: 'retry_with_backoff',
    guidance: 'The action timed out. Retry with bounded backoff only if it is safe and non-destructive.',
  },
  CANCELLED: {
    category: 'cancellation',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'none',
    guidance: 'The action was cancelled by the caller or user. Stop immediately without retrying.',
  },
  ABORT_NOT_INTERRUPTIBLE: {
    category: 'cancellation',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'none',
    guidance: 'Cancellation was requested, but the underlying native operation could not be interrupted safely.',
  },
  NATIVE_BRIDGE_UNAVAILABLE: {
    category: 'bridge',
    recoverable: true,
    inherentlyRetryable: true,
    defaultStrategy: 'check_bridge_and_retry',
    guidance: 'Verify native Android bridge availability before retrying; on Web/PWA, explain native requirement.',
  },
  EXECUTION_FAILED: {
    category: 'execution',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'none',
    guidance: 'The underlying action failed to execute. Inspect error details before taking further action.',
  },
  VERIFICATION_FAILED: {
    category: 'verification',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'surface_unverified_evidence',
    guidance: 'Post-action readback contradicted the expected outcome. Never report this action as successful.',
  },
  VERIFICATION_UNCONFIRMED: {
    category: 'verification',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'surface_unverified_evidence',
    guidance: 'The action may have been dispatched, but truthful verification could not be confirmed. Report honestly.',
  },
  SELECTOR_NOT_FOUND: {
    category: 'ui',
    recoverable: true,
    inherentlyRetryable: true,
    defaultStrategy: 'refresh_screen_and_reassess',
    guidance: 'Refresh the Accessibility screen hierarchy and reassess before selecting a target.',
  },
  UI_CHANGED: {
    category: 'ui',
    recoverable: true,
    inherentlyRetryable: false,
    defaultStrategy: 'stop_and_refresh_ui',
    guidance: 'The active UI changed during interaction. Stop the stale action and request a fresh observation.',
  },
  NETWORK_UNAVAILABLE: {
    category: 'environment',
    recoverable: true,
    inherentlyRetryable: true,
    defaultStrategy: 'retry_with_backoff',
    guidance: 'Network connectivity is unavailable. Retry only for transient offline blips when safe.',
  },
  RESOURCE_UNAVAILABLE: {
    category: 'environment',
    recoverable: true,
    inherentlyRetryable: false,
    defaultStrategy: 'explain_limitation',
    guidance: 'A required local resource (storage, memory, or service) is currently unavailable.',
  },
  UNKNOWN_ERROR: {
    category: 'unknown',
    recoverable: false,
    inherentlyRetryable: false,
    defaultStrategy: 'none',
    guidance: 'An unrecognized error occurred. Do not auto-retry without inspecting the failure cause.',
  },
};

export function isNmaiErrorCode(value: string | undefined): value is NmaiErrorCode {
  return Boolean(value && (NMAI_ERROR_CODES as readonly string[]).includes(value));
}

function resolveErrorCode(input: ClassifyErrorInput): NmaiErrorCode {
  const code = input.legacyErrorCode?.trim().toUpperCase();
  const msg = (input.message ?? '').toLowerCase();

  // Direct match against the canonical 20 codes first
  if (isNmaiErrorCode(code)) {
    return code;
  }

  // Known legacy NativeErrorCode / planner error code mappings
  switch (code) {
    case 'UNSUPPORTED_COMMAND':
    case 'UNREGISTERED_TOOL':
    case 'NO_EXECUTOR':
      return 'ACTION_NOT_FOUND';
    case 'INVALID_PARAMS':
    case 'MISSING_ARGUMENT':
      return 'INVALID_ARGUMENT';
    case 'APPROVAL_REQUIRED':
    case 'MANUAL_SCREEN_AGENT_REQUIRED':
    case 'REQUIRES_USER_CLARIFICATION':
      return 'PERMISSION_REQUIRED';
    case 'PERMISSION_DENIED':
      return 'PERMISSION_DENIED';
    case 'UNSUPPORTED_BY_OS':
    case 'CAPABILITY_MISSING':
      return 'CAPABILITY_UNAVAILABLE';
    case 'NATIVE_REQUIRED':
    case 'NATIVE_UNAVAILABLE':
    case 'VERSION_INCOMPATIBLE':
      return 'NATIVE_BRIDGE_UNAVAILABLE';
    case 'ACTIVITY_NOT_FOUND':
      if (/not installed|no app|unknown package/.test(msg)) return 'APP_NOT_INSTALLED';
      return 'APP_LAUNCH_FAILED';
    case 'VERIFICATION_PENDING':
      return 'VERIFICATION_UNCONFIRMED';
    case 'STORAGE_VERIFY_FAILED':
      return 'VERIFICATION_FAILED';
    case 'INTERRUPTED':
      return 'CANCELLED';
    case 'TORCH_FAILED':
    case 'VOLUME_FAILED':
    case 'BRIGHTNESS_FAILED':
    case 'SETTINGS_FAILED':
    case 'YOUTUBE_FAILED':
    case 'SPOTIFY_FAILED':
    case 'MAPS_FAILED':
    case 'ROBLOX_FAILED':
    case 'EVOLUTION_FAILED':
    case 'TOOL_EXCEPTION':
    case 'STEP_FAILED':
      break; // fall through to message/verification inspection
    default:
      break;
  }

  // Verification status takes precedence over generic failure labels
  if (input.verificationStatus === 'unconfirmed' || input.verificationStatus === 'dispatched' || input.verificationStatus === 'executed') {
    return 'VERIFICATION_UNCONFIRMED';
  }
  if (code === 'VERIFICATION_FAILED' || /verification failed|mismatch|readback/.test(msg)) {
    return 'VERIFICATION_FAILED';
  }

  // Message-based deterministic classification
  if (/abort_not_interruptible|not interruptible/.test(msg)) return 'ABORT_NOT_INTERRUPTIBLE';
  if (/cancel|aborted|interrupted/.test(msg)) return 'CANCELLED';
  if (/time(?:d)?\s*out|timeout|deadline exceeded/.test(msg)) return 'TIMEOUT';
  if (/permission denied|missing.*permission|not granted|denied by user/.test(msg)) return 'PERMISSION_DENIED';
  if (/approval|requires explicit user|user confirmation/.test(msg)) return 'PERMISSION_REQUIRED';
  if (/ui changed|window changed|foreground changed|stale node|hierarchy changed/.test(msg)) return 'UI_CHANGED';
  if (/selector not found|node not found|element not found|view id not found|no matching node/.test(msg)) return 'SELECTOR_NOT_FOUND';
  if (/not installed|package not found|unknown package/.test(msg)) return 'APP_NOT_INSTALLED';
  if (/launch failed|activity not found|cannot start activity/.test(msg)) return 'APP_LAUNCH_FAILED';
  if (/bridge unavailable|native android|web\/pwa|requires.*apk|version incompatible/.test(msg)) return 'NATIVE_BRIDGE_UNAVAILABLE';
  if (/unsupported|not supported|api level|requires android/.test(msg)) return 'CAPABILITY_UNAVAILABLE';
  if (/device unavailable|hardware unavailable|camera.*unavailable|flash.*unavailable/.test(msg)) return 'DEVICE_UNAVAILABLE';
  if (/offline|network|no internet|failed to fetch|enotfound|econnrefused|econnreset|500|502|503|429|service unavailable/i.test(msg)) return 'NETWORK_UNAVAILABLE';
  if (/out of memory|storage full|resource unavailable|low memory|busy/.test(msg)) return 'RESOURCE_UNAVAILABLE';
  if (/invalid|must be|requires a non-empty|unsafe uri/.test(msg)) return 'INVALID_ARGUMENT';
  if (/unknown command|not registered|action not found/.test(msg)) return 'ACTION_NOT_FOUND';
  if (code === 'EXECUTION_FAILED' || code === 'TORCH_FAILED' || code === 'VOLUME_FAILED' || code === 'BRIGHTNESS_FAILED' || code === 'SETTINGS_FAILED') {
    return 'EXECUTION_FAILED';
  }
  return 'UNKNOWN_ERROR';
}

/**
 * Classifies any legacy NativeErrorCode, planner error, or raw message into the
 * canonical 20-code NMAI structured error contract with sensitive-data redaction.
 */
export function classifyNativeError(input: ClassifyErrorInput): NmaiStructuredError {
  const errorCode = resolveErrorCode(input);
  const meta = ERROR_CODE_META[errorCode];
  const callerMessage = (input.message ?? '').trim();
  const rawMessage = callerMessage || meta.guidance;
  const sanitized = redactErrorMessage(rawMessage);

  // Enforce strict safety gates: destructive or approval-gated actions are never auto-retried
  const actionBlockedFromRetry =
    input.safety?.destructive === true ||
    input.safety?.requiresApproval === true ||
    input.safety?.retryable === false;

  let retryable = meta.inherentlyRetryable && !actionBlockedFromRetry;

  let suggestedRecovery = meta.defaultStrategy;
  let recoveryGuidance = meta.guidance;

  if (errorCode === 'TIMEOUT' && !retryable) {
    suggestedRecovery = 'explain_limitation';
    recoveryGuidance = 'Action timed out and cannot be safely auto-retried (destructive, approval-gated, or non-retryable).';
  } else if (errorCode === 'SELECTOR_NOT_FOUND' && !retryable) {
    suggestedRecovery = 'stop_and_refresh_ui';
    recoveryGuidance = 'UI selector was not found; refresh screen state and request user guidance before retrying.';
  } else if (errorCode === 'NATIVE_BRIDGE_UNAVAILABLE' && /web\/pwa|requires.*apk/i.test(callerMessage)) {
    retryable = false;
    suggestedRecovery = 'explain_limitation';
    recoveryGuidance = 'Native Android bridge is unavailable in Web/PWA mode; no retry attempted.';
  }

  return {
    errorCode,
    category: meta.category,
    message: sanitized.text,
    recoverable: meta.recoverable,
    retryable,
    suggestedRecovery,
    recoveryGuidance,
    requestId: input.requestId,
    actionId: input.actionId,
    legacyErrorCode: input.legacyErrorCode,
    redacted: sanitized.redacted,
    timestamp: input.timestamp ?? new Date().toISOString(),
  };
}

export function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs = DEFAULT_BASE_BACKOFF_MS,
  mode: 'linear' | 'exponential' = 'exponential',
  maxDelayMs = HARD_MAX_BACKOFF_MS
): number {
  const safeBase = Math.max(0, Math.min(baseDelayMs, maxDelayMs));
  const safeAttempt = Math.max(1, attempt);
  const raw = mode === 'exponential' ? safeBase * Math.pow(2, safeAttempt - 1) : safeBase * safeAttempt;
  return Math.min(Math.round(raw), Math.max(0, maxDelayMs));
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RecoveryAttemptOutcome<T> {
  ok: boolean;
  verificationStatus: 'dispatched' | 'executed' | 'verified' | 'failed' | 'unconfirmed';
  value?: T;
  legacyErrorCode?: string;
  errorMessage?: string;
}

export interface ControlledRecoveryOptions<T> {
  safety: ActionSafetyMetadata;
  requestId?: string;
  maxRetries?: number;
  baseDelayMs?: number;
  backoffMode?: 'linear' | 'exponential';
  signal?: AbortSignal;
  /** Runs one execution attempt (1-indexed). */
  execute: (attempt: number) => Promise<RecoveryAttemptOutcome<T>>;
  /** Optional bridge readiness check for NATIVE_BRIDGE_UNAVAILABLE. */
  onCheckBridgeReady?: () => Promise<boolean>;
  /** Optional screen state refresh callback for SELECTOR_NOT_FOUND / UI_CHANGED. */
  onRefreshScreen?: () => Promise<boolean>;
  /** Optional custom sleep injection for fast deterministic tests. */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<boolean>;
}

export interface ControlledRecoveryResult<T> {
  ok: boolean;
  verificationStatus: 'dispatched' | 'executed' | 'verified' | 'failed' | 'unconfirmed';
  value?: T;
  error: NmaiStructuredError | null;
  retryInfo: RetryInfo;
}

/**
 * Executes an action with bounded, policy-aware recovery and an immutable audit trail.
 * Guarantees:
 *   - Zero retries for destructive, approval-gated, non-retryable, permission, capability,
 *     app-missing, cancelled, or unverified/verification-failed outcomes.
 *   - Never upgrades `unconfirmed`, `dispatched`, `executed`, or `failed` to `verified`.
 *   - Bounded retries capped at HARD_MAX_RETRIES (5).
 */
export async function executeWithControlledRecovery<T>(
  options: ControlledRecoveryOptions<T>
): Promise<ControlledRecoveryResult<T>> {
  const maxRetries = Math.max(0, Math.min(options.maxRetries ?? DEFAULT_MAX_RETRIES, HARD_MAX_RETRIES));
  const maxAttempts = 1 + maxRetries;
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_BASE_BACKOFF_MS);
  const backoffMode = options.backoffMode ?? 'exponential';
  const sleep = options.sleepFn ?? sleepAbortable;
  const history: RecoveryAttemptRecord[] = [];

  if (options.signal?.aborted) {
    const cancelError = classifyNativeError({
      legacyErrorCode: 'CANCELLED',
      message: `Action "${options.safety.actionId}" cancelled before execution.`,
      requestId: options.requestId,
      actionId: options.safety.actionId,
      safety: options.safety,
    });
    history.push({
      attempt: 0,
      errorCode: cancelError.errorCode,
      strategy: 'none',
      delayMs: 0,
      outcome: 'cancelled',
      message: cancelError.message,
      timestamp: cancelError.timestamp,
    });
    return {
      ok: false,
      verificationStatus: 'failed',
      error: cancelError,
      retryInfo: { attempts: 0, maxRetries, retried: false, history },
    };
  }

  let lastError: NmaiStructuredError | null = null;
  let lastStatus: ControlledRecoveryResult<T>['verificationStatus'] = 'failed';
  let lastValue: T | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let rawOutcome: RecoveryAttemptOutcome<T>;
    try {
      rawOutcome = await options.execute(attempt);
    } catch (err) {
      rawOutcome = {
        ok: false,
        verificationStatus: 'failed',
        legacyErrorCode: 'EXECUTION_FAILED',
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    lastValue = rawOutcome.value;
    lastStatus = rawOutcome.verificationStatus;

    // Only a genuinely verified outcome counts as full success.
    if (rawOutcome.ok && rawOutcome.verificationStatus === 'verified') {
      history.push({
        attempt,
        errorCode: null,
        strategy: 'none',
        delayMs: 0,
        outcome: 'succeeded',
        message: 'Action executed and verified.',
        timestamp: new Date().toISOString(),
      });
      return {
        ok: true,
        verificationStatus: 'verified',
        value: rawOutcome.value,
        error: null,
        retryInfo: {
          attempts: attempt,
          maxRetries,
          retried: attempt > 1,
          history,
        },
      };
    }

    const structured = classifyNativeError({
      legacyErrorCode: rawOutcome.legacyErrorCode,
      message: rawOutcome.errorMessage,
      verificationStatus: rawOutcome.verificationStatus,
      requestId: options.requestId,
      actionId: options.safety.actionId,
      safety: options.safety,
    });
    lastError = structured;

    // Stop immediately on abort
    if (options.signal?.aborted || structured.errorCode === 'CANCELLED' || structured.errorCode === 'ABORT_NOT_INTERRUPTIBLE') {
      history.push({
        attempt,
        errorCode: structured.errorCode,
        strategy: 'none',
        delayMs: 0,
        outcome: 'cancelled',
        message: structured.message,
        timestamp: structured.timestamp,
      });
      return {
        ok: false,
        verificationStatus: lastStatus,
        value: lastValue,
        error: structured,
        retryInfo: {
          attempts: attempt,
          maxRetries,
          retried: attempt > 1,
          history,
        },
      };
    }

    // Never upgrade unconfirmed/dispatched/executed to verified, and never auto-retry
    const isUnconfirmedState =
      rawOutcome.verificationStatus === 'unconfirmed' ||
      rawOutcome.verificationStatus === 'dispatched' ||
      rawOutcome.verificationStatus === 'executed';
    if (isUnconfirmedState || structured.errorCode === 'VERIFICATION_UNCONFIRMED' || structured.errorCode === 'VERIFICATION_FAILED') {
      history.push({
        attempt,
        errorCode: structured.errorCode,
        strategy: 'surface_unverified_evidence',
        delayMs: 0,
        outcome: isUnconfirmedState ? 'unconfirmed' : 'failed',
        message: structured.message,
        timestamp: structured.timestamp,
      });
      return {
        ok: false,
        verificationStatus: lastStatus,
        value: lastValue,
        error: structured,
        retryInfo: {
          attempts: attempt,
          maxRetries,
          retried: attempt > 1,
          history,
        },
      };
    }

    // UI changed -> notify refresh callback if supplied, then STOP stale action (no blind retry)
    if (structured.errorCode === 'UI_CHANGED') {
      if (options.onRefreshScreen) {
        try {
          await options.onRefreshScreen();
        } catch {
          // Non-fatal; still stop stale action
        }
      }
      history.push({
        attempt,
        errorCode: structured.errorCode,
        strategy: 'stop_and_refresh_ui',
        delayMs: 0,
        outcome: 'stopped',
        message: structured.message,
        timestamp: structured.timestamp,
      });
      return {
        ok: false,
        verificationStatus: 'failed',
        value: lastValue,
        error: structured,
        retryInfo: {
          attempts: attempt,
          maxRetries,
          retried: attempt > 1,
          history,
        },
      };
    }

    // Check whether another bounded retry is allowed
    const canRetry = structured.retryable && attempt < maxAttempts;
    if (!canRetry) {
      history.push({
        attempt,
        errorCode: structured.errorCode,
        strategy: structured.suggestedRecovery,
        delayMs: 0,
        outcome: 'stopped',
        message: structured.message,
        timestamp: structured.timestamp,
      });
      return {
        ok: false,
        verificationStatus: lastStatus,
        value: lastValue,
        error: structured,
        retryInfo: {
          attempts: attempt,
          maxRetries,
          retried: attempt > 1,
          history,
        },
      };
    }

    // Execute targeted pre-retry recovery probe when appropriate
    if (structured.errorCode === 'NATIVE_BRIDGE_UNAVAILABLE' && options.onCheckBridgeReady) {
      let bridgeReady = false;
      try {
        bridgeReady = await options.onCheckBridgeReady();
      } catch {
        bridgeReady = false;
      }
      if (!bridgeReady) {
        history.push({
          attempt,
          errorCode: structured.errorCode,
          strategy: 'check_bridge_and_retry',
          delayMs: 0,
          outcome: 'stopped',
          message: `${structured.message} (bridge readiness check returned false)`,
          timestamp: new Date().toISOString(),
        });
        return {
          ok: false,
          verificationStatus: 'failed',
          value: lastValue,
          error: structured,
          retryInfo: {
            attempts: attempt,
            maxRetries,
            retried: attempt > 1,
            history,
          },
        };
      }
    }

    if (structured.errorCode === 'SELECTOR_NOT_FOUND') {
      if (!options.onRefreshScreen) {
        history.push({
          attempt,
          errorCode: structured.errorCode,
          strategy: 'stop_and_refresh_ui',
          delayMs: 0,
          outcome: 'stopped',
          message: `${structured.message} (no screen refresh handler available)`,
          timestamp: new Date().toISOString(),
        });
        return {
          ok: false,
          verificationStatus: 'failed',
          value: lastValue,
          error: structured,
          retryInfo: {
            attempts: attempt,
            maxRetries,
            retried: attempt > 1,
            history,
          },
        };
      }
      let refreshed = false;
      try {
        refreshed = await options.onRefreshScreen();
      } catch {
        refreshed = false;
      }
      if (!refreshed) {
        history.push({
          attempt,
          errorCode: structured.errorCode,
          strategy: 'refresh_screen_and_reassess',
          delayMs: 0,
          outcome: 'stopped',
          message: `${structured.message} (screen refresh failed)`,
          timestamp: new Date().toISOString(),
        });
        return {
          ok: false,
          verificationStatus: 'failed',
          value: lastValue,
          error: structured,
          retryInfo: {
            attempts: attempt,
            maxRetries,
            retried: attempt > 1,
            history,
          },
        };
      }
    }

    const delayMs = computeBackoffDelayMs(attempt, baseDelayMs, backoffMode);
    history.push({
      attempt,
      errorCode: structured.errorCode,
      strategy: structured.suggestedRecovery,
      delayMs,
      outcome: 'failed',
      message: structured.message,
      timestamp: structured.timestamp,
    });

    const continued = await sleep(delayMs, options.signal);
    if (!continued) {
      const cancelErr = classifyNativeError({
        legacyErrorCode: 'CANCELLED',
        message: `Action "${options.safety.actionId}" cancelled during retry backoff.`,
        requestId: options.requestId,
        actionId: options.safety.actionId,
        safety: options.safety,
      });
      history.push({
        attempt,
        errorCode: cancelErr.errorCode,
        strategy: 'none',
        delayMs: 0,
        outcome: 'cancelled',
        message: cancelErr.message,
        timestamp: cancelErr.timestamp,
      });
      return {
        ok: false,
        verificationStatus: 'failed',
        value: lastValue,
        error: cancelErr,
        retryInfo: {
          attempts: attempt,
          maxRetries,
          retried: attempt > 1,
          history,
        },
      };
    }
  }

  return {
    ok: false,
    verificationStatus: lastStatus,
    value: lastValue,
    error:
      lastError ??
      classifyNativeError({
        legacyErrorCode: 'UNKNOWN_ERROR',
        requestId: options.requestId,
        actionId: options.safety.actionId,
        safety: options.safety,
      }),
    retryInfo: {
      attempts: history.length,
      maxRetries,
      retried: history.length > 1,
      history,
    },
  };
}
