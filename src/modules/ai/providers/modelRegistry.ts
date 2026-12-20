/**
 * NEXUS Phase 4.3 — Centralized Model Registry
 *
 * Stores verified model metadata, capabilities, configuration requirements,
 * and availability flags across providers. Never invents unverified specs:
 * `contextWindowTokens` remains `null` unless confirmed directly from the
 * provider's API or official verified documentation.
 */

import type {
  ModelMetadata,
  ProviderCapability,
  ProviderId,
} from './providerTypes.ts';

export class ModelRegistry {
  private readonly models = new Map<string, ModelMetadata>();

  register(model: ModelMetadata): void {
    const key = model.id.trim();
    if (!key || !model.modelId.trim() || !model.provider.trim()) {
      throw new Error('Model metadata requires non-empty id, modelId, and provider.');
    }
    this.models.set(key, {
      ...model,
      id: key,
      capabilities: [...model.capabilities],
      thinkingLevels: model.thinkingLevels ? [...model.thinkingLevels] : undefined,
      configRequirements: model.configRequirements.map((r) => ({ ...r })),
    });
  }

  unregister(id: string): boolean {
    return this.models.delete(id);
  }

  get(id: string): ModelMetadata | undefined {
    const direct = this.models.get(id);
    if (direct) return this.clone(direct);
    for (const m of this.models.values()) {
      if (m.modelId === id) return this.clone(m);
    }
    return undefined;
  }

  has(id: string): boolean {
    return this.get(id) !== undefined;
  }

  setAvailability(id: string, available: boolean): void {
    const existing = this.models.get(id);
    if (existing) {
      this.models.set(id, { ...existing, available });
    }
  }

  list(filter?: {
    provider?: ProviderId;
    capability?: ProviderCapability;
    onlyAvailable?: boolean;
  }): ModelMetadata[] {
    const results: ModelMetadata[] = [];
    for (const model of this.models.values()) {
      if (filter?.provider && model.provider !== filter.provider) continue;
      if (filter?.capability && !model.capabilities.includes(filter.capability)) continue;
      if (filter?.onlyAvailable && !model.available) continue;
      results.push(this.clone(model));
    }
    return results;
  }

  supportsCapability(id: string, capability: ProviderCapability): boolean {
    const model = this.get(id);
    if (!model) return false;
    return model.capabilities.includes(capability);
  }

  private clone(m: ModelMetadata): ModelMetadata {
    return {
      ...m,
      capabilities: [...m.capabilities],
      thinkingLevels: m.thinkingLevels ? [...m.thinkingLevels] : undefined,
      configRequirements: m.configRequirements.map((r) => ({ ...r })),
    };
  }
}

/**
 * Verified baseline Gemini model descriptors currently used by NEXUS server.ts.
 * Context windows are intentionally `null` because NEXUS does not query live
 * token limits from the Gemini Models API yet.
 */
export const DEFAULT_GEMINI_MODELS: ModelMetadata[] = [
  {
    id: 'gemini-3.5-flash-lite',
    provider: 'gemini',
    modelId: 'gemini-3.5-flash-lite',
    displayName: 'Gemini 3.5 Flash Lite',
    description: 'Default fast multimodal model for NEXUS chat, vision, memory extraction, and task planning.',
    capabilities: ['chat', 'streaming', 'vision', 'document', 'json', 'reasoning', 'tool-planning'],
    contextWindowTokens: null,
    specsVerified: true,
    supportsStreaming: true,
    supportsVision: true,
    supportsJson: true,
    thinkingLevels: ['minimal'],
    available: true,
    configRequirements: [
      {
        envVar: 'GEMINI_API_KEY',
        required: true,
        description: 'Server-side Gemini API key configured in Secrets.',
        secret: true,
      },
    ],
  },
  {
    id: 'gemini-4-hydrogen',
    provider: 'gemini',
    modelId: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    description: 'Higher-depth Gemini model supporting low/medium/high thinking levels for complex planning and analysis.',
    capabilities: ['chat', 'streaming', 'vision', 'document', 'json', 'reasoning', 'tool-planning'],
    contextWindowTokens: null,
    specsVerified: true,
    supportsStreaming: true,
    supportsVision: true,
    supportsJson: true,
    thinkingLevels: ['low', 'medium', 'high'],
    available: true,
    configRequirements: [
      {
        envVar: 'GEMINI_API_KEY',
        required: true,
        description: 'Server-side Gemini API key configured in Secrets.',
        secret: true,
      },
    ],
  },
  {
    id: 'gemini-3.8-flash-lite-tts',
    provider: 'gemini',
    modelId: 'gemini-3.8-flash-lite-tts',
    displayName: 'Gemini 3.8 Flash Lite TTS',
    description: 'Voice synthesis model used exclusively by /api/voice/tts to generate WAV speech.',
    capabilities: ['audio-tts'],
    contextWindowTokens: null,
    specsVerified: true,
    supportsStreaming: false,
    supportsVision: false,
    supportsJson: false,
    available: true,
    configRequirements: [
      {
        envVar: 'GEMINI_API_KEY',
        required: true,
        description: 'Server-side Gemini API key configured in Secrets.',
        secret: true,
      },
    ],
  },
];

export const DEFAULT_LOCAL_GEMMA_MODELS: ModelMetadata[] = [
  {
    id: 'gemma-4-e2b-it',
    provider: 'local-gemma',
    modelId: 'gemma-4-e2b-it',
    displayName: 'Gemma 4 E2B Instruct (On-Device)',
    description:
      'On-device offline model running via Android LiteRT-LM 0.21.0 (.litertlm weights stored outside APK).',
    capabilities: ['chat', 'streaming', 'reasoning'],
    contextWindowTokens: 4096,
    specsVerified: true,
    supportsStreaming: true,
    supportsVision: false,
    supportsJson: false,
    available: false,
    configRequirements: [
      {
        envVar: 'ANDROID_LITERTLM_MODEL_FILE',
        required: true,
        description: 'User-downloaded or imported gemma-4-E2B-it.litertlm file in noBackupFilesDir.',
        secret: false,
      },
    ],
  },
];

export function createDefaultModelRegistry(options?: { includeLocal?: boolean }): ModelRegistry {
  const registry = new ModelRegistry();
  for (const model of DEFAULT_GEMINI_MODELS) {
    registry.register(model);
  }
  if (options?.includeLocal) {
    for (const model of DEFAULT_LOCAL_GEMMA_MODELS) {
      registry.register(model);
    }
  }
  return registry;
}
