/**
 * NEXUS Phase 5.2 — Local Gemma 4 E2B Provider Adapter (LiteRT-LM Android)
 *
 * Implements AiProviderAdapter for strictly on-device offline inference.
 * IMPORTANT:
 * - Never sends any prompt, history, or metadata to cloud APIs.
 * - Never silently falls back to Gemini.
 * - Honestly reports unsupported/not-installed/not-loaded states.
 */

import {
  defaultLocalGemmaBridge,
  type LocalGemmaBridgeAdapter,
} from './localGemmaBridge.ts';
import {
  LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS,
  LOCAL_GEMMA_MODEL_ID,
  type LocalGemmaStatus,
} from './localGemmaTypes.ts';
import {
  ProviderError,
  type AiProviderAdapter,
  type ModelMetadata,
  type NormalizedProviderError,
  type ProviderCapability,
  type ProviderChatRequest,
  type ProviderChatResult,
  type ProviderConfigValidation,
  type ProviderErrorCode,
  type ProviderHealthReport,
  type ProviderStreamEvent,
} from './providerTypes.ts';

export const LOCAL_GEMMA_PROVIDER_ID = 'local-gemma' as const;

export function buildLocalGemmaModelMetadata(available = false): ModelMetadata {
  return {
    id: LOCAL_GEMMA_MODEL_ID,
    provider: LOCAL_GEMMA_PROVIDER_ID,
    modelId: LOCAL_GEMMA_MODEL_ID,
    displayName: 'Gemma 4 E2B Instruct (On-Device)',
    description:
      'Local offline inference via LiteRT-LM 0.21.0 (.litertlm weights stored outside APK). CPU default with optional GPU fallback.',
    capabilities: ['chat', 'streaming', 'reasoning'],
    contextWindowTokens: LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS,
    specsVerified: true,
    supportsStreaming: true,
    supportsVision: false,
    supportsJson: false,
    available,
    configRequirements: [
      {
        envVar: 'ANDROID_LITERTLM_MODEL_FILE',
        required: true,
        description:
          'User-downloaded or imported gemma-4-E2B-it.litertlm weights stored in app noBackupFilesDir.',
        secret: false,
      },
    ],
  };
}

let requestSeq = 0;

export class LocalGemmaProvider implements AiProviderAdapter {
  readonly id = LOCAL_GEMMA_PROVIDER_ID;
  readonly displayName = 'Local Gemma 4 E2B (LiteRT-LM)';
  readonly supportedCapabilities: ProviderCapability[] = ['chat', 'streaming', 'reasoning'];

  private readonly bridge: LocalGemmaBridgeAdapter;

  constructor(bridge?: LocalGemmaBridgeAdapter) {
    this.bridge = bridge ?? defaultLocalGemmaBridge;
  }

  getBridge(): LocalGemmaBridgeAdapter {
    return this.bridge;
  }

  getStatus(): LocalGemmaStatus {
    return this.bridge.getStatus();
  }

  validateConfig(): ProviderConfigValidation {
    const status = this.bridge.getStatus();
    if (!status.supported) {
      return {
        valid: false,
        configured: false,
        missingEnvVars: [],
        errors: [status.lastError ?? 'On-device Gemma 4 E2B requires the native Android APK (arm64-v8a).'],
      };
    }
    if (!status.installed) {
      return {
        valid: false,
        configured: false,
        missingEnvVars: [],
        errors: ['Gemma 4 E2B model file is not installed. Download or import .litertlm weights in Settings.'],
      };
    }
    if (!status.loaded) {
      return {
        valid: true,
        configured: false,
        missingEnvVars: [],
        errors: ['Gemma 4 E2B is installed but not loaded into memory. Load the model in Settings first.'],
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

  listModels(): ModelMetadata[] {
    const status = this.bridge.getStatus();
    return [buildLocalGemmaModelMetadata(status.supported && status.installed && status.loaded)];
  }

  async checkHealth(): Promise<ProviderHealthReport> {
    const status = this.bridge.getStatus();
    const checkedAt = new Date().toISOString();

    if (!status.supported) {
      return {
        provider: this.id,
        displayName: this.displayName,
        status: 'unconfigured',
        configured: false,
        liveChecked: false,
        latencyMs: null,
        checkedAt,
        message: status.lastError ?? 'Requires native Android APK (arm64-v8a).',
        errorCode: 'UNSUPPORTED_CAPABILITY',
      };
    }

    if (!status.installed) {
      return {
        provider: this.id,
        displayName: this.displayName,
        status: 'unconfigured',
        configured: false,
        liveChecked: false,
        latencyMs: null,
        checkedAt,
        message: 'Gemma 4 E2B weights not installed on device.',
        errorCode: 'MODEL_NOT_FOUND',
      };
    }

    if (!status.loaded) {
      return {
        provider: this.id,
        displayName: this.displayName,
        status: 'degraded',
        configured: false,
        liveChecked: false,
        latencyMs: null,
        checkedAt,
        message: 'Model installed on device but currently unloaded.',
      };
    }

    const backendNote = status.gpuFallbackUsed
      ? 'CPU (GPU fallback)'
      : status.backend.toUpperCase();
    return {
      provider: this.id,
      displayName: this.displayName,
      status: 'healthy',
      configured: true,
      liveChecked: true,
      latencyMs: 0,
      checkedAt,
      message: `Ready offline on ${backendNote} · ${status.contextWindowTokens} token window.`,
    };
  }

  async chat(request: ProviderChatRequest): Promise<ProviderChatResult> {
    return this.streamChat(request, () => {});
  }

  async streamChat(
    request: ProviderChatRequest,
    onEvent: (event: ProviderStreamEvent) => void
  ): Promise<ProviderChatResult> {
    if (request.modelId && request.modelId !== LOCAL_GEMMA_MODEL_ID) {
      throw new ProviderError({
        code: 'MODEL_NOT_FOUND',
        status: 404,
        message: `Local Gemma provider only supports "${LOCAL_GEMMA_MODEL_ID}", not "${request.modelId}".`,
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }

    const status = this.bridge.getStatus();
    if (!status.supported) {
      throw new ProviderError({
        code: 'UNSUPPORTED_CAPABILITY',
        status: 400,
        message: status.lastError ?? 'On-device Gemma 4 E2B requires the native Android APK (arm64-v8a).',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    if (!status.installed) {
      throw new ProviderError({
        code: 'MODEL_NOT_FOUND',
        status: 404,
        message: 'Gemma 4 E2B model weights are not installed. Download or import a .litertlm file in Settings.',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    if (!status.loaded) {
      throw new ProviderError({
        code: 'INVALID_CONFIG',
        status: 503,
        message: 'Gemma 4 E2B is installed but not loaded into RAM. Tap Load Model in Settings before chatting.',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }
    if (request.signal?.aborted) {
      throw new ProviderError({
        code: 'CANCELLED',
        status: 499,
        message: 'Local Gemma request was cancelled.',
        provider: this.id,
        retryable: false,
        redacted: false,
      });
    }

    const startedAt = Date.now();
    const requestId = `lgemma-${Date.now()}-${++requestSeq}`;

    return new Promise<ProviderChatResult>((resolve, reject) => {
      let fullText = '';
      let settled = false;
      let unsubscribe = () => {};

      const cleanup = () => {
        unsubscribe();
        if (request.signal) {
          request.signal.removeEventListener('abort', onAbort);
        }
      };

      const fail = (err: ProviderError) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        try {
          this.bridge.cancelInference(requestId);
        } catch {
          // Ignore native cancel errors during abort teardown
        }
        fail(
          new ProviderError({
            code: 'CANCELLED',
            status: 499,
            message: 'Local Gemma inference cancelled.',
            provider: this.id,
            retryable: false,
            redacted: false,
          })
        );
      };

      unsubscribe = this.bridge.subscribeStream((event) => {
        if (settled || event.requestId !== requestId) return;

        if (event.type === 'meta') {
          onEvent({
            type: 'meta',
            interactionId: requestId,
            modelId: event.modelId || LOCAL_GEMMA_MODEL_ID,
            provider: this.id,
          });
        } else if (event.type === 'delta' && typeof event.text === 'string') {
          fullText += event.text;
          onEvent({
            type: 'delta',
            text: event.text,
            interactionId: requestId,
            modelId: event.modelId || LOCAL_GEMMA_MODEL_ID,
            provider: this.id,
          });
        } else if (event.type === 'done') {
          settled = true;
          cleanup();
          onEvent({
            type: 'done',
            interactionId: requestId,
            modelId: event.modelId || LOCAL_GEMMA_MODEL_ID,
            provider: this.id,
          });
          resolve({
            text: fullText,
            interactionId: requestId,
            modelId: event.modelId || LOCAL_GEMMA_MODEL_ID,
            provider: this.id,
            latencyMs: Math.max(0, Date.now() - startedAt),
          });
        } else if (event.type === 'error') {
          const code: ProviderErrorCode =
            event.errorCode === 'CANCELLED' ? 'CANCELLED' : 'UPSTREAM_ERROR';
          fail(
            new ProviderError({
              code,
              status: code === 'CANCELLED' ? 499 : 500,
              message: event.errorMessage || 'Local Gemma inference failed.',
              provider: this.id,
              retryable: false,
              redacted: false,
            })
          );
        }
      });

      if (request.signal) {
        request.signal.addEventListener('abort', onAbort, { once: true });
      }

      const startRes = this.bridge.startInference({
        requestId,
        message: request.message,
        systemInstruction: request.systemInstruction,
        history: request.history,
      });

      if (!startRes.ok) {
        const errCode: ProviderErrorCode =
          startRes.errorCode === 'INVALID_REQUEST'
            ? 'INVALID_REQUEST'
            : startRes.errorCode === 'UNSUPPORTED_PLATFORM'
              ? 'UNSUPPORTED_CAPABILITY'
              : 'UPSTREAM_ERROR';
        fail(
          new ProviderError({
            code: errCode,
            status: errCode === 'INVALID_REQUEST' ? 400 : 503,
            message: startRes.message || 'Could not start on-device Gemma inference.',
            provider: this.id,
            retryable: false,
            redacted: false,
          })
        );
      }
    });
  }

  normalizeError(err: unknown): NormalizedProviderError {
    if (err instanceof ProviderError) {
      return err.toJSON();
    }
    const msg = err instanceof Error ? err.message : String(err ?? 'Local Gemma error');
    return {
      code: msg.toLowerCase().includes('cancel') ? 'CANCELLED' : 'UPSTREAM_ERROR',
      status: msg.toLowerCase().includes('cancel') ? 499 : 500,
      message: msg,
      provider: this.id,
      retryable: false,
      redacted: false,
    };
  }
}
