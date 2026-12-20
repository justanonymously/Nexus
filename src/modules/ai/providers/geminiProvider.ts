/**
 * NEXUS Phase 4.3 — Gemini Provider Adapter
 *
 * Wraps the existing @google/genai GoogleGenAI Interactions API behind the
 * unified AiProviderAdapter interface without changing any Gemini behavior.
 *
 * Security:
 *   - Reads GEMINI_API_KEY strictly from server-side config/env
 *   - Never exposes or logs the API key
 *   - Scrubs any key/token fragments from normalized error messages
 *   - Enforces bounded request timeouts with clean abort propagation
 */

import { GoogleGenAI } from '@google/genai';
import { DEFAULT_GEMINI_MODELS } from './modelRegistry.ts';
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

export interface GeminiProviderOptions {
  /** Defaults to reading process.env.GEMINI_API_KEY dynamically. */
  getApiKey?: () => string;
  /** Optional custom client factory for deterministic unit tests. */
  clientFactory?: (apiKey: string, apiVersion?: string) => GoogleGenAI;
  /** Default request timeout in ms (bounded). */
  defaultTimeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 45_000;
const PLACEHOLDER_KEY = 'MY_GEMINI_API_KEY';

export class GeminiProvider implements AiProviderAdapter {
  readonly id = 'gemini' as const;
  readonly displayName = 'Google Gemini';
  readonly supportedCapabilities: ProviderCapability[] = [
    'chat',
    'streaming',
    'vision',
    'document',
    'json',
    'reasoning',
    'audio-tts',
    'tool-planning',
  ];

  private readonly getApiKeyFn: () => string;
  private readonly clientFactory: (apiKey: string, apiVersion?: string) => GoogleGenAI;
  private readonly defaultTimeoutMs: number;

  private cachedClient: GoogleGenAI | null = null;
  private cachedAudioClient: GoogleGenAI | null = null;
  private cachedKey = '';

  constructor(options: GeminiProviderOptions = {}) {
    this.getApiKeyFn = options.getApiKey ?? (() => process.env.GEMINI_API_KEY?.trim() ?? '');
    this.clientFactory =
      options.clientFactory ??
      ((apiKey: string, apiVersion?: string) =>
        new GoogleGenAI({
          apiKey,
          ...(apiVersion ? { apiVersion } : {}),
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        }));
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private resolveKey(): string {
    return this.getApiKeyFn().trim();
  }

  validateConfig(): ProviderConfigValidation {
    const key = this.resolveKey();
    if (!key || key === PLACEHOLDER_KEY) {
      return {
        valid: false,
        configured: false,
        missingEnvVars: ['GEMINI_API_KEY'],
        errors: ['GEMINI_API_KEY is not configured on the backend server.'],
      };
    }
    return {
      valid: true,
      configured: true,
      missingEnvVars: [],
      errors: [],
    };
  }

  isConfigured(): boolean {
    return this.validateConfig().configured;
  }

  getClient(): GoogleGenAI {
    const cfg = this.validateConfig();
    if (!cfg.configured) {
      throw new ProviderError({
        code: 'MISSING_KEY',
        status: 503,
        message: 'GEMINI_API_KEY is not configured on the server. Add it in AI Studio Settings > Secrets.',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    const key = this.resolveKey();
    if (!this.cachedClient || this.cachedKey !== key) {
      this.cachedClient = this.clientFactory(key);
      this.cachedAudioClient = this.clientFactory(key, 'v1beta');
      this.cachedKey = key;
    }
    return this.cachedClient;
  }

  getAudioClient(): GoogleGenAI {
    this.getClient();
    return this.cachedAudioClient!;
  }

  listModels(): ModelMetadata[] {
    const configured = this.isConfigured();
    return DEFAULT_GEMINI_MODELS.map((m) => ({
      ...m,
      available: configured,
      capabilities: [...m.capabilities],
      thinkingLevels: m.thinkingLevels ? [...m.thinkingLevels] : undefined,
      configRequirements: m.configRequirements.map((r) => ({ ...r })),
    }));
  }

  normalizeError(err: unknown, didTimeout?: boolean): NormalizedProviderError {
    const key = this.resolveKey();
    return normalizeCommonError(this.id, err, {
      didTimeout,
      extraSecrets: key ? [key] : [],
      label: 'Gemini',
    });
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
        status: 'unconfigured',
        configured: false,
        liveChecked: false,
        latencyMs: null,
        checkedAt,
        message: 'GEMINI_API_KEY is not set on the backend server.',
        errorCode: 'MISSING_KEY',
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
        message: 'API key is configured on the server. Live network probe has not been run yet.',
      };
    }

    const startedAt = Date.now();
    const timeout = createTimeoutController(options.timeoutMs ?? 10_000, options.signal);
    try {
      const ai = this.getClient();
      const stream = await ai.interactions.create(
        {
          model: 'gemini-3.5-flash-lite',
          input: 'Reply with OK.',
          generation_config: { thinking_level: 'minimal' },
          store: false,
          stream: false,
        },
        { signal: timeout.signal }
      );
      const okText = stream.output_text?.trim() ?? '';
      return {
        provider: this.id,
        displayName: this.displayName,
        status: okText ? 'healthy' : 'degraded',
        configured: true,
        liveChecked: true,
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
        message: okText
          ? 'Live Gemini probe succeeded.'
          : 'Gemini responded without output text.',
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

  private buildInput(request: ProviderChatRequest) {
    const historyTurns = Array.isArray(request.history)
      ? request.history.filter((t) => t.text && t.text.trim().length > 0).slice(-8)
      : [];
    const attachments = Array.isArray(request.attachments) ? request.attachments : [];

    if (historyTurns.length === 0 && attachments.length === 0) {
      return request.message;
    }

    const currentParts: Array<Record<string, unknown>> = [];
    for (const att of attachments) {
      if (att.kind === 'image' && att.base64) {
        if (att.label) {
          currentParts.push({ type: 'text', text: `[Attachment: ${att.label}]` });
        }
        currentParts.push({
          type: 'image',
          mime_type: att.mimeType,
          data: att.base64,
        });
      } else if (att.kind === 'document' && att.base64) {
        if (att.fileName) {
          currentParts.push({ type: 'text', text: `[PDF Document: ${att.fileName}]` });
        }
        currentParts.push({
          type: 'document',
          mime_type: att.mimeType || 'application/pdf',
          data: att.base64,
        });
      } else if (att.kind === 'text' && att.textContent) {
        currentParts.push({
          type: 'text',
          text: att.textContent,
        });
      }
    }
    currentParts.push({ type: 'text', text: request.message });

    if (historyTurns.length === 0) {
      return currentParts;
    }

    return [
      ...historyTurns.map((t) => ({
        type: t.role === 'user' ? ('user_input' as const) : ('model_output' as const),
        content: [{ type: 'text' as const, text: t.text }],
      })),
      {
        type: 'user_input' as const,
        content: currentParts,
      },
    ];
  }

  private buildGenerationConfig(modelId: string, thinkingLevel?: ProviderChatRequest['thinkingLevel']) {
    if (modelId === 'gemini-3.5-flash-lite') {
      return { thinking_level: 'minimal' as const };
    }
    const level =
      thinkingLevel === 'medium' || thinkingLevel === 'high' ? thinkingLevel : 'low';
    return { thinking_level: level };
  }

  private assertModelSupportsRequest(request: ProviderChatRequest): void {
    const modelId = request.modelId;
    const meta = DEFAULT_GEMINI_MODELS.find((m) => m.modelId === modelId);
    if (!meta) {
      throw new ProviderError({
        code: 'MODEL_NOT_FOUND',
        status: 404,
        message: `Model "${modelId}" is not registered for Gemini provider.`,
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    if (!meta.capabilities.includes('chat')) {
      throw new ProviderError({
        code: 'UNSUPPORTED_CAPABILITY',
        status: 400,
        message: `Model "${modelId}" does not support text chat.`,
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    if (
      request.attachments?.some((a) => a.kind === 'image') &&
      !meta.capabilities.includes('vision')
    ) {
      throw new ProviderError({
        code: 'UNSUPPORTED_CAPABILITY',
        status: 400,
        message: `Model "${modelId}" does not have verified vision capability.`,
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    if (
      request.attachments?.some((a) => a.kind === 'document') &&
      !meta.capabilities.includes('document')
    ) {
      throw new ProviderError({
        code: 'UNSUPPORTED_CAPABILITY',
        status: 400,
        message: `Model "${modelId}" does not have verified PDF document capability.`,
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
  }

  async chat(request: ProviderChatRequest): Promise<ProviderChatResult> {
    this.assertModelSupportsRequest(request);
    const startedAt = Date.now();
    const timeout = createTimeoutController(
      request.timeoutMs ?? this.defaultTimeoutMs,
      request.signal
    );

    try {
      const ai = this.getClient();
      const inputSteps = this.buildInput(request);
      const useJsonSchema = Boolean(request.responseSchema);

      if (useJsonSchema) {
        const interaction = await ai.interactions.create(
          {
            model: request.modelId,
            input: inputSteps as Parameters<typeof ai.interactions.create>[0]['input'],
            ...(request.systemInstruction ? { system_instruction: request.systemInstruction } : {}),
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: request.responseSchema,
            },
            generation_config: this.buildGenerationConfig(request.modelId, request.thinkingLevel),
            store: false,
          },
          { signal: timeout.signal }
        );
        if (timeout.didTimeout()) {
          throw new Error('Request timed out');
        }
        return {
          text: interaction.output_text?.trim() ?? '',
          interactionId: interaction.id ?? '',
          modelId: request.modelId,
          provider: this.id,
          latencyMs: Date.now() - startedAt,
        };
      }

      const stream = await ai.interactions.create(
        {
          model: request.modelId,
          input: inputSteps as Parameters<typeof ai.interactions.create>[0]['input'],
          ...(request.systemInstruction ? { system_instruction: request.systemInstruction } : {}),
          generation_config: this.buildGenerationConfig(request.modelId, request.thinkingLevel),
          store: false,
          stream: true,
        },
        { signal: timeout.signal }
      );

      let interactionId = '';
      let text = '';
      for await (const event of stream) {
        if (timeout.signal.aborted) break;
        if (
          event.event_type === 'interaction.created' ||
          event.event_type === 'interaction.completed'
        ) {
          interactionId = event.interaction?.id ?? interactionId;
        } else if (
          event.event_type === 'step.delta' &&
          event.delta?.type === 'text' &&
          event.delta.text
        ) {
          text += event.delta.text;
        }
      }

      if (timeout.didTimeout()) {
        throw new Error('Request timed out');
      }

      return {
        text,
        interactionId,
        modelId: request.modelId,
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
    this.assertModelSupportsRequest(request);
    const startedAt = Date.now();
    const timeout = createTimeoutController(
      request.timeoutMs ?? this.defaultTimeoutMs,
      request.signal
    );

    try {
      const ai = this.getClient();
      const inputSteps = this.buildInput(request);
      const stream = await ai.interactions.create(
        {
          model: request.modelId,
          input: inputSteps as Parameters<typeof ai.interactions.create>[0]['input'],
          ...(request.systemInstruction ? { system_instruction: request.systemInstruction } : {}),
          generation_config: this.buildGenerationConfig(request.modelId, request.thinkingLevel),
          store: false,
          stream: true,
        },
        { signal: timeout.signal }
      );

      let interactionId = '';
      let fullText = '';
      for await (const event of stream) {
        if (timeout.signal.aborted) break;

        if (
          event.event_type === 'interaction.created' ||
          event.event_type === 'interaction.completed'
        ) {
          interactionId = event.interaction?.id ?? interactionId;
          if (interactionId) {
            onEvent({
              type: 'meta',
              interactionId,
              modelId: request.modelId,
              provider: this.id,
            });
          }
        } else if (
          event.event_type === 'step.delta' &&
          event.delta?.type === 'text' &&
          event.delta.text
        ) {
          fullText += event.delta.text;
          onEvent({
            type: 'delta',
            text: event.delta.text,
            modelId: request.modelId,
            provider: this.id,
          });
        }
      }

      if (timeout.didTimeout()) {
        throw new Error('Request timed out');
      }

      if (!timeout.signal.aborted) {
        onEvent({
          type: 'done',
          interactionId,
          modelId: request.modelId,
          provider: this.id,
        });
      }

      return {
        text: fullText,
        interactionId,
        modelId: request.modelId,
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
