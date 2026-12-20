/**
 * NEXUS Phase 4.3 — Multi-Model Infrastructure: Unified Provider Types & Security Helpers
 *
 * Defines vendor-agnostic contracts for AI model adapters, health reporting,
 * normalized error classification, streaming events, and credential redaction.
 *
 * NOTE: Phase 4.3 provides infrastructure only — NO automatic routing is performed.
 */

export type ProviderId = 'gemini' | 'openai-compatible' | (string & {});

export type ProviderCapability =
  | 'chat'
  | 'streaming'
  | 'vision'
  | 'document'
  | 'json'
  | 'reasoning'
  | 'audio-tts'
  | 'tool-planning';

export type ProviderHealthStatus =
  | 'healthy'
  | 'degraded'
  | 'unconfigured'
  | 'unreachable'
  | 'error'
  | 'unknown';

export type ProviderErrorCode =
  | 'MISSING_KEY'
  | 'INVALID_CONFIG'
  | 'INVALID_REQUEST'
  | 'INVALID_KEY'
  | 'QUOTA_EXCEEDED'
  | 'MODEL_NOT_FOUND'
  | 'UNSUPPORTED_CAPABILITY'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'NETWORK_ERROR'
  | 'MALFORMED_RESPONSE'
  | 'UPSTREAM_ERROR';

export interface ProviderConfigRequirement {
  envVar: string;
  required: boolean;
  description: string;
  /** True for secret values that must never be returned to clients or logged. */
  secret: boolean;
}

export interface ModelMetadata {
  /** Unique registry key (usually equals modelId, or provider:modelId if needed). */
  id: string;
  provider: ProviderId;
  modelId: string;
  displayName: string;
  description: string;
  capabilities: ProviderCapability[];
  /**
   * Verified context window in tokens when confirmed from provider docs/API.
   * Left null rather than inventing an unverified number.
   */
  contextWindowTokens: number | null;
  /** True only when specs have been explicitly verified against the backend adapter. */
  specsVerified: boolean;
  supportsStreaming: boolean;
  supportsVision: boolean;
  supportsJson: boolean;
  /** Optional provider-specific generation metadata (e.g. supported thinking levels). */
  thinkingLevels?: ('minimal' | 'low' | 'medium' | 'high')[];
  available: boolean;
  configRequirements: ProviderConfigRequirement[];
}

export interface NormalizedProviderError {
  code: ProviderErrorCode;
  status: number;
  message: string;
  provider: ProviderId;
  retryable: boolean;
  redacted: boolean;
}

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status: number;
  readonly provider: ProviderId;
  readonly retryable: boolean;
  readonly redacted: boolean;

  constructor(info: NormalizedProviderError) {
    super(info.message);
    this.name = 'ProviderError';
    this.code = info.code;
    this.status = info.status;
    this.provider = info.provider;
    this.retryable = info.retryable;
    this.redacted = info.redacted;
  }

  toJSON(): NormalizedProviderError {
    return {
      code: this.code,
      status: this.status,
      message: this.message,
      provider: this.provider,
      retryable: this.retryable,
      redacted: this.redacted,
    };
  }
}

export interface ProviderChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface MultimodalInputAttachment {
  kind: 'image' | 'document' | 'text';
  mimeType: string;
  base64?: string;
  textContent?: string;
  label?: string;
  fileName?: string;
}

export interface ProviderChatRequest {
  modelId: string;
  message: string;
  systemInstruction?: string;
  history?: ProviderChatTurn[];
  attachments?: MultimodalInputAttachment[];
  responseSchema?: Record<string, unknown>;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Explicit flag indicating whether streaming is requested. */
  stream?: boolean;
}

export interface ProviderStreamEvent {
  type: 'meta' | 'delta' | 'done';
  text?: string;
  interactionId?: string;
  modelId?: string;
  provider?: ProviderId;
}

export interface ProviderChatResult {
  text: string;
  interactionId: string;
  modelId: string;
  provider: ProviderId;
  latencyMs: number;
}

export interface ProviderConfigValidation {
  valid: boolean;
  configured: boolean;
  missingEnvVars: string[];
  errors: string[];
}

export interface ProviderHealthReport {
  provider: ProviderId;
  displayName: string;
  status: ProviderHealthStatus;
  configured: boolean;
  /** True only when a real live network probe succeeded or failed during this check. */
  liveChecked: boolean;
  latencyMs: number | null;
  checkedAt: string;
  message: string;
  errorCode?: ProviderErrorCode;
}

export interface PublicProviderInfo {
  id: ProviderId;
  displayName: string;
  configured: boolean;
  available: boolean;
  configErrors: string[];
  missingEnvVars: string[];
  supportedCapabilities: ProviderCapability[];
  health: ProviderHealthReport;
}

export interface AiProviderAdapter {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly supportedCapabilities: ProviderCapability[];
  validateConfig(): ProviderConfigValidation;
  isConfigured(): boolean;
  listModels(): ModelMetadata[];
  checkHealth(options?: { live?: boolean; timeoutMs?: number; signal?: AbortSignal }): Promise<ProviderHealthReport>;
  chat(request: ProviderChatRequest): Promise<ProviderChatResult>;
  streamChat(
    request: ProviderChatRequest,
    onEvent: (event: ProviderStreamEvent) => void
  ): Promise<ProviderChatResult>;
  normalizeError(err: unknown): NormalizedProviderError;
}

// ---------------------------------------------------------------------------
// Security: Credential & Secret Redaction (never expose keys in errors/logs)
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z\-_]{16,}/g,
  /gsk_[A-Za-z0-9]{16,}/g,
  /sk-[A-Za-z0-9\-_]{12,}/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /(x-goog-api-key|authorization|api[_-]?key|secret|token|password|credential)\s*[:=]\s*["']?[^\s"',;]{4,}["']?/gi,
];

export function redactProviderSecrets(
  input: string,
  extraSecrets: string[] = []
): { text: string; redacted: boolean } {
  let out = String(input ?? '');
  let redacted = false;

  // Scrub any exact known secret values first (if length >= 6)
  for (const secret of extraSecrets) {
    const clean = secret.trim();
    if (clean.length >= 6 && out.includes(clean)) {
      redacted = true;
      out = out.split(clean).join('[REDACTED]');
    }
  }

  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(out)) {
      redacted = true;
      pattern.lastIndex = 0;
      out = out.replace(pattern, (match) => {
        const sepIdx = match.search(/[:=]/);
        if (
          sepIdx > 0 &&
          /^(x-goog-api-key|authorization|api|secret|token|password|credential)/i.test(match)
        ) {
          return `${match.slice(0, sepIdx + 1)}[REDACTED]`;
        }
        return '[REDACTED]';
      });
    }
  }

  return { text: out, redacted };
}

/**
 * Create a combined AbortController enforcing a hard timeout while honoring
 * caller-supplied cancellation signals cleanly.
 */
export function createTimeoutController(
  timeoutMs: number,
  callerSignal?: AbortSignal
): {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new Error('Caller aborted'));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}

/**
 * Shared baseline error normalizer for HTTP/network/abort errors across adapters.
 */
export function normalizeCommonError(
  provider: ProviderId,
  err: unknown,
  options?: { didTimeout?: boolean; extraSecrets?: string[]; label?: string }
): NormalizedProviderError {
  if (err instanceof ProviderError) {
    const safe = redactProviderSecrets(err.message, options?.extraSecrets);
    return {
      ...err.toJSON(),
      message: safe.text,
      redacted: err.redacted || safe.redacted,
    };
  }

  const label = options?.label ?? String(provider);
  if (options?.didTimeout) {
    return {
      code: 'TIMEOUT',
      status: 504,
      message: `${label} request timed out before completing.`,
      provider,
      retryable: true,
      redacted: false,
    };
  }

  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const safe = redactProviderSecrets(raw, options?.extraSecrets);
  const upper = safe.text.toUpperCase();
  const isAbort =
    (err instanceof Error && err.name === 'AbortError') ||
    upper.includes('ABORTED') ||
    upper.includes('CALLER ABORTED');

  if (isAbort) {
    return {
      code: 'CANCELLED',
      status: 499,
      message: `${label} request was cancelled.`,
      provider,
      retryable: false,
      redacted: safe.redacted,
    };
  }

  if (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('INVALID_API_KEY') ||
    upper.includes('UNAUTHORIZED') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('401') ||
    upper.includes('403')
  ) {
    return {
      code: 'INVALID_KEY',
      status: 403,
      message: `${label} API key was rejected or unauthorized. Verify server-side credentials.`,
      provider,
      retryable: false,
      redacted: safe.redacted,
    };
  }

  if (upper.includes('RESOURCE_EXHAUSTED') || upper.includes('429') || upper.includes('QUOTA') || upper.includes('RATE LIMIT')) {
    return {
      code: 'QUOTA_EXCEEDED',
      status: 429,
      message: `${label} rate limit or quota exceeded. Wait briefly before retrying.`,
      provider,
      retryable: true,
      redacted: safe.redacted,
    };
  }

  if (upper.includes('NOT_FOUND') || upper.includes('MODEL_NOT_FOUND') || upper.includes('404')) {
    return {
      code: 'MODEL_NOT_FOUND',
      status: 404,
      message: `Requested ${label} model is unavailable.`,
      provider,
      retryable: false,
      redacted: safe.redacted,
    };
  }

  if (
    upper.includes('ECONNREFUSED') ||
    upper.includes('ENOTFOUND') ||
    upper.includes('FETCH FAILED') ||
    upper.includes('NETWORK')
  ) {
    return {
      code: 'NETWORK_ERROR',
      status: 503,
      message: `Could not reach ${label} upstream endpoint.`,
      provider,
      retryable: true,
      redacted: safe.redacted,
    };
  }

  return {
    code: 'UPSTREAM_ERROR',
    status: 502,
    message: `${label} service error: ${safe.text.slice(0, 260)}`,
    provider,
    retryable: false,
    redacted: safe.redacted,
  };
}
