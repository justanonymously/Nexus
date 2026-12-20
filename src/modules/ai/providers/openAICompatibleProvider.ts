/**
 * NEXUS Phase 4.3 — OpenAI-Compatible Provider Adapter (Foundation Only)
 *
 * Prepares a clean, secure backend adapter for future OpenAI-compatible AI
 * endpoints (e.g., hosted inference APIs exposing /chat/completions & /models).
 *
 * Strict Rules:
 *   - Disabled / 'unconfigured' honestly until env vars are provided
 *   - Does NOT automatically replace or reroute any existing Gemini call
 *   - Never exposes API keys in responses, errors, or logs
 *   - Validates base URL scheme & blocks cloud metadata / private SSRF hosts
 *   - Reuses parseSseFrame() from aiService.ts (no duplicate SSE parser)
 */

import { parseSseFrame } from '../aiService.ts';
import {
  createTimeoutController,
  normalizeCommonError,
  ProviderError,
  type AiProviderAdapter,
  type ModelMetadata,
  type NormalizedProviderError,
  type ProviderCapability,
  type ProviderChatRequest,
  type ProviderChatResult,
  type ProviderConfigValidation,
  type ProviderHealthReport,
  type ProviderStreamEvent,
} from './providerTypes.ts';

export interface OpenAICompatibleProviderOptions {
  getBaseUrl?: () => string;
  getApiKey?: () => string;
  getModelId?: () => string;
  allowLocalHttp?: boolean;
  defaultTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 45_000;

function isBlockedPrivateHost(hostname: string, allowLocalHttp: boolean): boolean {
  const host = hostname.toLowerCase();
  // Always block cloud metadata addresses
  if (host === '169.254.169.254' || host === 'metadata.google.internal' || host === 'metadata') {
    return true;
  }
  if (allowLocalHttp && (host === 'localhost' || host === '127.0.0.1' || host === '::1')) {
    return false;
  }
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') {
    return true;
  }
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return true;
  return false;
}

export function validateOpenAICompatibleBaseUrl(
  rawUrl: string,
  allowLocalHttp = false
): { valid: boolean; normalizedUrl?: string; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, error: 'OPENAI_COMPATIBLE_BASE_URL is empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'OPENAI_COMPATIBLE_BASE_URL is not a valid URL.' };
  }

  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp =
    allowLocalHttp &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');

  if (!isHttps && !isLocalHttp) {
    return { valid: false, error: 'Provider base URL must use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Provider base URL must not embed credentials.' };
  }
  if (isBlockedPrivateHost(parsed.hostname, allowLocalHttp)) {
    return { valid: false, error: 'Provider base URL host is not allowed.' };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return {
    valid: true,
    normalizedUrl: `${parsed.origin}${cleanPath}`,
  };
}

export class OpenAICompatibleProvider implements AiProviderAdapter {
  readonly id = 'openai-compatible' as const;
  readonly displayName = 'OpenAI-Compatible Provider';
  readonly supportedCapabilities: ProviderCapability[] = ['chat', 'streaming'];

  private readonly getBaseUrlFn: () => string;
  private readonly getApiKeyFn: () => string;
  private readonly getModelIdFn: () => string;
  private readonly allowLocalHttp: boolean;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleProviderOptions = {}) {
    this.getBaseUrlFn =
      options.getBaseUrl ?? (() => process.env.OPENAI_COMPATIBLE_BASE_URL?.trim() ?? '');
    this.getApiKeyFn =
      options.getApiKey ?? (() => process.env.OPENAI_COMPATIBLE_API_KEY?.trim() ?? '');
    this.getModelIdFn =
      options.getModelId ?? (() => process.env.OPENAI_COMPATIBLE_MODEL?.trim() ?? '');
    this.allowLocalHttp = Boolean(options.allowLocalHttp);
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  validateConfig(): ProviderConfigValidation {
    const missing: string[] = [];
    const errors: string[] = [];

    const baseUrl = this.getBaseUrlFn().trim();
    const apiKey = this.getApiKeyFn().trim();
    const modelId = this.getModelIdFn().trim();

    if (!baseUrl) missing.push('OPENAI_COMPATIBLE_BASE_URL');
    if (!apiKey) missing.push('OPENAI_COMPATIBLE_API_KEY');
    if (!modelId) missing.push('OPENAI_COMPATIBLE_MODEL');

    if (baseUrl) {
      const urlCheck = validateOpenAICompatibleBaseUrl(baseUrl, this.allowLocalHttp);
      if (!urlCheck.valid) {
        errors.push(urlCheck.error ?? 'Invalid OPENAI_COMPATIBLE_BASE_URL.');
      }
    }

    if (missing.length > 0) {
      errors.unshift(`Missing required env var(s): ${missing.join(', ')}.`);
    }

    return {
      valid: missing.length === 0 && errors.length === 0,
      configured: missing.length === 0 && errors.length === 0,
      missingEnvVars: missing,
      errors,
    };
  }

  isConfigured(): boolean {
    return this.validateConfig().configured;
  }

  listModels(): ModelMetadata[] {
    const modelId = this.getModelIdFn().trim();
    if (!modelId) return [];
    const configured = this.isConfigured();
    return [
      {
        id: `openai-compatible:${modelId}`,
        provider: this.id,
        modelId,
        displayName: modelId,
        description:
          'User-configured OpenAI-compatible model. Context window and vision/JSON capabilities are unverified until probed.',
        capabilities: ['chat', 'streaming'],
        contextWindowTokens: null,
        specsVerified: false,
        supportsStreaming: true,
        supportsVision: false,
        supportsJson: false,
        available: configured,
        configRequirements: [
          { envVar: 'OPENAI_COMPATIBLE_BASE_URL', required: true, description: 'HTTPS base URL (e.g. https://api.example.com/v1).', secret: false },
          { envVar: 'OPENAI_COMPATIBLE_API_KEY', required: true, description: 'Server-side bearer API key.', secret: true },
          { envVar: 'OPENAI_COMPATIBLE_MODEL', required: true, description: 'Upstream model identifier.', secret: false },
        ],
      },
    ];
  }

  normalizeError(err: unknown, didTimeout?: boolean): NormalizedProviderError {
    const key = this.getApiKeyFn().trim();
    return normalizeCommonError(this.id, err, {
      didTimeout,
      extraSecrets: key ? [key] : [],
      label: 'OpenAI-Compatible',
    });
  }

  private getValidatedConfig(): { baseUrl: string; apiKey: string; defaultModelId: string } {
    const cfg = this.validateConfig();
    if (!cfg.configured) {
      throw new ProviderError({
        code: cfg.missingEnvVars.length > 0 ? 'MISSING_KEY' : 'INVALID_CONFIG',
        status: 503,
        message: cfg.errors.join(' ') || 'OpenAI-compatible provider is not configured.',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    const checked = validateOpenAICompatibleBaseUrl(this.getBaseUrlFn(), this.allowLocalHttp);
    if (!checked.valid || !checked.normalizedUrl) {
      throw new ProviderError({
        code: 'INVALID_CONFIG',
        status: 400,
        message: checked.error ?? 'Invalid OPENAI_COMPATIBLE_BASE_URL.',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    return {
      baseUrl: checked.normalizedUrl,
      apiKey: this.getApiKeyFn().trim(),
      defaultModelId: this.getModelIdFn().trim(),
    };
  }

  private buildMessages(request: ProviderChatRequest) {
    const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [];
    if (request.systemInstruction?.trim()) {
      messages.push({ role: 'system', content: request.systemInstruction.trim() });
    }
    for (const turn of (request.history ?? []).slice(-8)) {
      if (turn.text?.trim()) {
        messages.push({ role: turn.role, content: turn.text });
      }
    }
    messages.push({ role: 'user', content: request.message });
    return messages;
  }

  async checkHealth(options?: {
    live?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ProviderHealthReport> {
    const checkedAt = new Date().toISOString();
    const cfg = this.validateConfig();
    if (!cfg.configured) {
      return {
        provider: this.id,
        displayName: this.displayName,
        status: cfg.missingEnvVars.length > 0 ? 'unconfigured' : 'error',
        configured: false,
        liveChecked: false,
        latencyMs: null,
        checkedAt,
        message: cfg.errors.join(' '),
        errorCode: cfg.missingEnvVars.length > 0 ? 'MISSING_KEY' : 'INVALID_CONFIG',
      };
    }

    if (!options?.live) {
      return {
        provider: this.id,
        displayName: this.displayName,
        status: 'unknown',
        configured: true,
        liveChecked: false,
        latencyMs: null,
        checkedAt,
        message: 'Provider credentials are configured. Live network probe has not been run yet.',
      };
    }

    const startedAt = Date.now();
    const timeout = createTimeoutController(options.timeoutMs ?? 8_000, options.signal);
    try {
      const { baseUrl, apiKey } = this.getValidatedConfig();
      const res = await this.fetchImpl(`${baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: timeout.signal,
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        const normalized = this.normalizeError(
          new Error(`HTTP ${res.status} ${bodyText.slice(0, 180)}`),
          false
        );
        return {
          provider: this.id,
          displayName: this.displayName,
          status: normalized.code === 'INVALID_KEY' ? 'error' : 'degraded',
          configured: true,
          liveChecked: true,
          latencyMs: Date.now() - startedAt,
          checkedAt: new Date().toISOString(),
          message: normalized.message,
          errorCode: normalized.code,
        };
      }

      return {
        provider: this.id,
        displayName: this.displayName,
        status: 'healthy',
        configured: true,
        liveChecked: true,
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
        message: 'Live /models probe succeeded.',
      };
    } catch (err) {
      const normalized = this.normalizeError(err, timeout.didTimeout());
      return {
        provider: this.id,
        displayName: this.displayName,
        status: normalized.code === 'NETWORK_ERROR' || normalized.code === 'TIMEOUT' ? 'unreachable' : 'error',
        configured: true,
        liveChecked: true,
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
        message: normalized.message,
        errorCode: normalized.code,
      };
    } finally {
      timeout.cleanup();
    }
  }

  async chat(request: ProviderChatRequest): Promise<ProviderChatResult> {
    if (request.attachments?.some((a) => a.kind === 'image' || a.kind === 'document')) {
      throw new ProviderError({
        code: 'UNSUPPORTED_CAPABILITY',
        status: 400,
        message: 'OpenAI-compatible text adapter does not support image or binary PDF attachments.',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    const startedAt = Date.now();
    const timeout = createTimeoutController(
      request.timeoutMs ?? this.defaultTimeoutMs,
      request.signal
    );

    try {
      const { baseUrl, apiKey, defaultModelId } = this.getValidatedConfig();
      const targetModel = request.modelId || defaultModelId;
      const res = await this.fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        body: JSON.stringify({
          model: targetModel,
          messages: this.buildMessages(request),
          stream: false,
        }),
        signal: timeout.signal,
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${bodyText.slice(0, 240)}`);
      }

      const json = (await res.json()) as {
        id?: string;
        model?: string;
        choices?: { message?: { content?: string } }[];
      };
      const text = json.choices?.[0]?.message?.content ?? '';
      return {
        text,
        interactionId: json.id ?? '',
        modelId: json.model ?? targetModel,
        provider: this.id,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      throw new ProviderError(this.normalizeError(err, timeout.didTimeout()));
    } finally {
      timeout.cleanup();
    }
  }

  async streamChat(
    request: ProviderChatRequest,
    onEvent: (event: ProviderStreamEvent) => void
  ): Promise<ProviderChatResult> {
    if (request.attachments?.some((a) => a.kind === 'image' || a.kind === 'document')) {
      throw new ProviderError({
        code: 'UNSUPPORTED_CAPABILITY',
        status: 400,
        message: 'OpenAI-compatible text adapter does not support image or binary PDF attachments.',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    const startedAt = Date.now();
    const timeout = createTimeoutController(
      request.timeoutMs ?? this.defaultTimeoutMs,
      request.signal
    );

    try {
      const { baseUrl, apiKey, defaultModelId } = this.getValidatedConfig();
      const targetModel = request.modelId || defaultModelId;
      const res = await this.fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          model: targetModel,
          messages: this.buildMessages(request),
          stream: true,
        }),
        signal: timeout.signal,
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${bodyText.slice(0, 240)}`);
      }

      const reader = res.body?.getReader();
      if (!reader) {
        throw new ProviderError({
          code: 'MALFORMED_RESPONSE',
          status: 502,
          message: 'OpenAI-compatible provider returned no readable stream body.',
          provider: this.id,
          retryable: false,
          redacted: false,
        });
      }

      const decoder = new TextDecoder();
      let buffer = '';
      let interactionId = '';
      let fullText = '';

      const processRawFrame = (rawFrame: string) => {
        const frame = parseSseFrame(rawFrame);
        if (!frame) return;
        if (frame.rawData.trim() === '[DONE]') {
          return;
        }
        try {
          const payload = JSON.parse(frame.rawData) as {
            id?: string;
            model?: string;
            choices?: { delta?: { content?: string } }[];
          };
          if (payload.id && !interactionId) {
            interactionId = payload.id;
            onEvent({
              type: 'meta',
              interactionId,
              modelId: payload.model ?? targetModel,
              provider: this.id,
            });
          }
          const delta = payload.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            fullText += delta;
            onEvent({
              type: 'delta',
              text: delta,
              modelId: payload.model ?? targetModel,
              provider: this.id,
            });
          }
        } catch {
          // Ignore non-JSON keep-alive frames safely
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const frame of parts) processRawFrame(frame);
      }

      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const frame of buffer.split(/\r?\n\r?\n/)) processRawFrame(frame);
      }

      if (timeout.didTimeout()) {
        throw new Error('Request timed out');
      }

      if (!timeout.signal.aborted) {
        onEvent({
          type: 'done',
          interactionId,
          modelId: targetModel,
          provider: this.id,
        });
      }

      return {
        text: fullText,
        interactionId,
        modelId: targetModel,
        provider: this.id,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      throw new ProviderError(this.normalizeError(err, timeout.didTimeout()));
    } finally {
      timeout.cleanup();
    }
  }
}
