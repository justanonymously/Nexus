/**
 * NEXUS Phase 4.3 — Unified Provider Manager
 *
 * Central coordination layer for registered AI provider adapters, the
 * ModelRegistry, and ProviderHealthService.
 *
 * IMPORTANT (Phase 4.3 Scope):
 *   - Does NOT perform automatic multi-provider routing or fallback.
 *   - Dispatches strictly to the explicitly requested provider/model
 *     (defaulting to Gemini so all existing NEXUS flows remain unchanged).
 *   - Never exposes API keys or secret config values in public snapshots.
 */

import { GeminiProvider } from './geminiProvider.ts';
import { LocalGemmaProvider } from './localGemmaProvider.ts';
import { createDefaultModelRegistry, ModelRegistry } from './modelRegistry.ts';
import { OpenAICompatibleProvider } from './openAICompatibleProvider.ts';
import { ProviderHealthService } from './providerHealthService.ts';
import {
  ProviderError,
  type AiProviderAdapter,
  type ModelMetadata,
  type ProviderCapability,
  type ProviderChatRequest,
  type ProviderChatResult,
  type ProviderHealthReport,
  type ProviderId,
  type ProviderStreamEvent,
  type PublicProviderInfo,
} from './providerTypes.ts';

export class ProviderManager {
  readonly registry: ModelRegistry;
  readonly health: ProviderHealthService;
  private readonly providers = new Map<ProviderId, AiProviderAdapter>();
  private readonly defaultProviderId: ProviderId;

  constructor(options?: {
    registry?: ModelRegistry;
    health?: ProviderHealthService;
    defaultProviderId?: ProviderId;
  }) {
    this.registry = options?.registry ?? createDefaultModelRegistry();
    this.health = options?.health ?? new ProviderHealthService();
    this.defaultProviderId = options?.defaultProviderId ?? 'gemini';
  }

  registerProvider(adapter: AiProviderAdapter): void {
    if (this.providers.has(adapter.id)) {
      throw new Error(`Provider "${adapter.id}" is already registered.`);
    }
    this.providers.set(adapter.id, adapter);
    this.syncProviderModels(adapter);
  }

  replaceProvider(adapter: AiProviderAdapter): void {
    this.providers.set(adapter.id, adapter);
    this.syncProviderModels(adapter);
    this.health.invalidate(adapter.id);
  }

  syncProviderModels(adapter?: AiProviderAdapter): void {
    const targets = adapter ? [adapter] : Array.from(this.providers.values());
    for (const p of targets) {
      for (const model of p.listModels()) {
        this.registry.register(model);
      }
    }
  }

  getProvider(providerId?: ProviderId): AiProviderAdapter {
    const id = providerId ?? this.defaultProviderId;
    const provider = this.providers.get(id);
    if (!provider) {
      throw new ProviderError({
        code: 'MODEL_NOT_FOUND',
        status: 404,
        message: `AI provider "${id}" is not registered.`,
        provider: id,
        retryable: false,
        redacted: false,
      });
    }
    return provider;
  }

  listProviders(): AiProviderAdapter[] {
    return Array.from(this.providers.values());
  }

  listModels(filter?: {
    provider?: ProviderId;
    capability?: ProviderCapability;
    onlyAvailable?: boolean;
  }): ModelMetadata[] {
    this.syncProviderModels();
    return this.registry.list(filter);
  }

  resolveModelAndProvider(params: {
    providerId?: ProviderId;
    modelId: string;
    requiredCapabilities?: ProviderCapability[];
  }): { provider: AiProviderAdapter; model: ModelMetadata } {
    const model = this.registry.get(params.modelId);
    if (!model) {
      throw new ProviderError({
        code: 'MODEL_NOT_FOUND',
        status: 404,
        message: `Model "${params.modelId}" is not registered.`,
        provider: params.providerId ?? this.defaultProviderId,
        retryable: false,
        redacted: false,
      });
    }

    if (params.providerId && params.providerId !== model.provider) {
      throw new ProviderError({
        code: 'INVALID_REQUEST',
        status: 400,
        message: `Model "${params.modelId}" belongs to provider "${model.provider}", not "${params.providerId}".`,
        provider: params.providerId,
        retryable: false,
        redacted: false,
      });
    }

    const provider = this.getProvider(model.provider);
    const cfg = provider.validateConfig();
    if (!cfg.configured) {
      throw new ProviderError({
        code: cfg.missingEnvVars.length > 0 ? 'MISSING_KEY' : 'INVALID_CONFIG',
        status: 503,
        message: cfg.errors.join(' ') || `Provider "${provider.id}" is not configured.`,
        provider: provider.id,
        retryable: false,
        redacted: false,
      });
    }

    for (const cap of params.requiredCapabilities ?? []) {
      if (!model.capabilities.includes(cap)) {
        throw new ProviderError({
          code: 'UNSUPPORTED_CAPABILITY',
          status: 400,
          message: `Model "${model.modelId}" does not support capability "${cap}".`,
          provider: provider.id,
          retryable: false,
          redacted: false,
        });
      }
    }

    return { provider, model };
  }

  async chat(request: ProviderChatRequest & { providerId?: ProviderId }): Promise<ProviderChatResult> {
    const { provider, model } = this.resolveModelAndProvider({
      providerId: request.providerId,
      modelId: request.modelId,
      requiredCapabilities: ['chat'],
    });
    return provider.chat({ ...request, modelId: model.modelId });
  }

  async streamChat(
    request: ProviderChatRequest & { providerId?: ProviderId },
    onEvent: (event: ProviderStreamEvent) => void
  ): Promise<ProviderChatResult> {
    const { provider, model } = this.resolveModelAndProvider({
      providerId: request.providerId,
      modelId: request.modelId,
      requiredCapabilities: ['chat', 'streaming'],
    });
    return provider.streamChat({ ...request, modelId: model.modelId }, onEvent);
  }

  async checkHealth(options?: {
    providerId?: ProviderId;
    live?: boolean;
    forceRefresh?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<ProviderHealthReport[]> {
    if (options?.providerId) {
      const adapter = this.getProvider(options.providerId);
      const report = await this.health.checkProvider(adapter, options);
      return [report];
    }
    return this.health.checkAll(this.listProviders(), options);
  }

  /**
   * Returns safe, client-facing provider metadata with zero secret values.
   */
  async getPublicProviderSnapshot(options?: { liveHealth?: boolean }): Promise<PublicProviderInfo[]> {
    const adapters = this.listProviders();
    const healthReports = await this.health.checkAll(adapters, { live: Boolean(options?.liveHealth) });
    const healthById = new Map(healthReports.map((h) => [h.provider, h]));

    return adapters.map((adapter) => {
      const cfg = adapter.validateConfig();
      const health = healthById.get(adapter.id)!;
      return {
        id: adapter.id,
        displayName: adapter.displayName,
        configured: cfg.configured,
        available: cfg.configured && health.status !== 'unconfigured',
        configErrors: cfg.errors,
        missingEnvVars: cfg.missingEnvVars,
        supportedCapabilities: [...adapter.supportedCapabilities],
        health,
      };
    });
  }
}

export function createDefaultProviderManager(): ProviderManager {
  const manager = new ProviderManager({ defaultProviderId: 'gemini' });
  manager.registerProvider(new GeminiProvider());
  manager.registerProvider(new OpenAICompatibleProvider());
  return manager;
}

/**
 * Explicit client-side helper for Phase 5.2 on-device inference.
 * Kept separate from createDefaultProviderManager() so server.ts and
 * the Phase 4.4 cloud ModelRouter never route cloud prompts locally or
 * silently send local prompts to cloud providers.
 */
export function createClientLocalGemmaProvider(): LocalGemmaProvider {
  return new LocalGemmaProvider();
}
