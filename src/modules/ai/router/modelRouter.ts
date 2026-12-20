/**
 * NEXUS Phase 4.4 — Automatic Intelligent Model Router
 *
 * Selects the best available, verified, healthy provider + model for each
 * request strictly using capabilities declared in ModelRegistry.
 *
 * Guarantees:
 *   - Deterministic classification across all 9 categories
 *   - Never assumes unverified vision, JSON, reasoning, or tool capabilities
 *   - Automatic fallback with bounded attempts & zero infinite retry loops
 *   - Pre-delta SSE fallback (never duplicates already-streamed partial text)
 *   - Per-provider circuit breaker & rate-limit cooldown
 *   - Duplicate-request protection using non-reversible hashes
 *   - Privacy-safe telemetry (zero prompts or API secrets stored)
 *   - Full manual override & preference control
 */

import { ProviderManager } from '../providers/providerManager.ts';
import {
  ProviderError,
  redactProviderSecrets,
  type ModelMetadata,
  type ProviderChatRequest,
  type ProviderChatResult,
  type ProviderId,
  type ProviderStreamEvent,
} from '../providers/providerTypes.ts';
import {
  CircuitBreakerRegistry,
  DuplicateRequestGuard,
  type CircuitBreakerOptions,
} from './circuitBreaker.ts';
import { classifyRoutingRequest, type ClassifierInput } from './requestClassifier.ts';
import { RoutingTelemetryStore } from './routingTelemetry.ts';
import {
  DEFAULT_USER_ROUTING_PREFERENCES,
  type RoutedChatMeta,
  type RouterTelemetrySnapshot,
  type RoutingCandidate,
  type RoutingClassification,
  type RoutingDecision,
  type UserRoutingPreferences,
} from './routingTypes.ts';

export interface ModelRouterOptions {
  breaker?: CircuitBreakerOptions;
  dedupWindowMs?: number;
  maxFallbackCandidates?: number;
  maxTransientRetriesPerProvider?: number;
  defaultTimeoutMs?: number;
  defaultPreferences?: Partial<UserRoutingPreferences>;
}

export interface RoutedChatInput extends Omit<ProviderChatRequest, 'modelId'> {
  /** Optional model hint from caller/UI (used as tie-breaker or manual model). */
  preferredModelId?: string;
  /** Optional client request ID for duplicate-submission protection. */
  clientRequestId?: string;
  /** Optional metadata to improve deterministic classification. */
  classificationHints?: Omit<ClassifierInput, 'message' | 'historyTextLength' | 'requiresStreaming'>;
  /** Optional per-request routing preferences overriding router defaults. */
  preferences?: Partial<UserRoutingPreferences>;
  /** Set true to skip duplicate protection (e.g. explicit user retry). */
  allowDuplicate?: boolean;
}

export interface RoutedExecutionResult extends ProviderChatResult {
  routing: RoutedChatMeta;
  decision: RoutingDecision;
}

export function sanitizeUserRoutingPreferences(
  raw: unknown,
  base: UserRoutingPreferences = DEFAULT_USER_ROUTING_PREFERENCES
): UserRoutingPreferences {
  if (!raw || typeof raw !== 'object') return { ...base };
  const input = raw as Record<string, unknown>;
  const autoRoutingEnabled =
    typeof input.autoRoutingEnabled === 'boolean' ? input.autoRoutingEnabled : base.autoRoutingEnabled;
  const fallbackEnabled =
    typeof input.fallbackEnabled === 'boolean' ? input.fallbackEnabled : base.fallbackEnabled;

  const preferredProvider =
    input.preferredProvider === 'auto' ||
    input.preferredProvider === 'gemini' ||
    input.preferredProvider === 'openai-compatible'
      ? input.preferredProvider
      : base.preferredProvider;

  const manualProviderOverride =
    input.manualProviderOverride === null
      ? null
      : input.manualProviderOverride === 'gemini' ||
          input.manualProviderOverride === 'openai-compatible'
        ? input.manualProviderOverride
        : base.manualProviderOverride;

  const manualModelOverride =
    input.manualModelOverride === null
      ? null
      : typeof input.manualModelOverride === 'string' && input.manualModelOverride.trim()
        ? input.manualModelOverride.trim().slice(0, 128)
        : base.manualModelOverride;

  const costConstraint =
    input.costConstraint === 'free-first' ||
    input.costConstraint === 'balanced' ||
    input.costConstraint === 'quality-first'
      ? input.costConstraint
      : base.costConstraint;

  return {
    autoRoutingEnabled,
    preferredProvider,
    manualProviderOverride,
    manualModelOverride,
    fallbackEnabled,
    costConstraint,
  };
}

export class ModelRouter {
  readonly manager: ProviderManager;
  readonly breakers: CircuitBreakerRegistry;
  readonly telemetry: RoutingTelemetryStore;
  readonly dedup: DuplicateRequestGuard;

  private readonly maxFallbackCandidates: number;
  private readonly maxTransientRetriesPerProvider: number;
  private readonly defaultTimeoutMs: number;
  private defaultPreferences: UserRoutingPreferences;

  constructor(manager: ProviderManager, options: ModelRouterOptions = {}) {
    this.manager = manager;
    this.breakers = new CircuitBreakerRegistry(options.breaker);
    this.telemetry = new RoutingTelemetryStore();
    this.dedup = new DuplicateRequestGuard({ windowMs: options.dedupWindowMs ?? 2_000 });
    this.maxFallbackCandidates = Math.max(1, options.maxFallbackCandidates ?? 3);
    this.maxTransientRetriesPerProvider = Math.max(0, options.maxTransientRetriesPerProvider ?? 1);
    this.defaultTimeoutMs = Math.max(100, options.defaultTimeoutMs ?? 45_000);
    this.defaultPreferences = sanitizeUserRoutingPreferences(
      options.defaultPreferences,
      DEFAULT_USER_ROUTING_PREFERENCES
    );
  }

  getDefaultPreferences(): UserRoutingPreferences {
    return { ...this.defaultPreferences };
  }

  setDefaultPreferences(patch: Partial<UserRoutingPreferences>): UserRoutingPreferences {
    this.defaultPreferences = sanitizeUserRoutingPreferences(patch, this.defaultPreferences);
    return this.getDefaultPreferences();
  }

  getTelemetrySnapshot(): RouterTelemetrySnapshot {
    const providerIds = this.manager.listProviders().map((p) => p.id);
    return this.telemetry.snapshot(this.breakers.listSnapshots(providerIds));
  }

  resetDiagnostics(): void {
    this.breakers.reset();
    this.telemetry.reset();
    this.dedup.clear();
  }

  private mergePreferences(overrides?: Partial<UserRoutingPreferences>): UserRoutingPreferences {
    return sanitizeUserRoutingPreferences(overrides, this.defaultPreferences);
  }

  private scoreCandidate(
    model: ModelMetadata,
    classification: RoutingClassification,
    prefs: UserRoutingPreferences,
    preferredModelId?: string
  ): { score: number; reason: string } {
    let score = 50;
    const reasons: string[] = [];

    // Verified specs get slight trust preference for complex/structured tasks
    if (model.specsVerified) {
      score += classification.complexity >= 3 ? 8 : 2;
    }

    // Category-aware capability and speed scoring (strictly based on verified metadata)
    const isGroqCompat = model.provider === 'openai-compatible';
    const isFlashLite = model.modelId === 'gemini-3.5-flash-lite';
    const isHydrogen = model.modelId === 'gemini-4-hydrogen';

    switch (classification.category) {
      case 'simple-factual':
      case 'general-conversation':
      case 'voice-transcription':
        if (isGroqCompat) {
          score += 22;
          reasons.push('fast external chat/streaming adapter');
        } else if (isFlashLite) {
          score += 16;
          reasons.push('low-latency Gemini Flash Lite');
        } else if (isHydrogen) {
          score += 2;
        }
        break;
      case 'research':
      case 'document-analysis':
        if (isGroqCompat && classification.contextEstimateTokens <= 2000) {
          score += 20;
          reasons.push('high-throughput research/summary model');
        } else if (isHydrogen && classification.contextEstimateTokens > 2000) {
          score += 16;
          reasons.push('deeper analysis for longer context');
        } else if (isFlashLite) {
          score += 12;
          reasons.push('balanced fast Gemini analysis');
        }
        break;
      case 'coding-debugging':
        if (isHydrogen) {
          score += 20;
          reasons.push('higher-depth reasoning for coding/debugging');
        } else if (isGroqCompat && !classification.requiredCapabilities.includes('reasoning')) {
          score += 18;
          reasons.push('fast coding assistant (non-verified reasoning)');
        } else if (isFlashLite) {
          score += 12;
          reasons.push('fast coding response');
        }
        break;
      case 'complex-reasoning':
        if (isHydrogen) {
          score += 26;
          reasons.push('verified multi-level reasoning model');
        } else if (isFlashLite) {
          score += 8;
        }
        break;
      case 'planning-agent':
      case 'image-understanding':
        if (isFlashLite) {
          score += 20;
          reasons.push('verified multimodal/tool-planning model');
        } else if (isHydrogen) {
          score += 16;
          reasons.push('verified deep multimodal/planning model');
        }
        break;
    }

    // Cost constraint adjustments
    if (prefs.costConstraint === 'free-first') {
      if (isGroqCompat || isFlashLite) {
        score += 12;
        reasons.push('free/fast cost preference');
      } else if (isHydrogen) {
        score -= 8;
      }
    } else if (prefs.costConstraint === 'quality-first') {
      if (isHydrogen) {
        score += 14;
        reasons.push('quality-first preference');
      }
    }

    // User preferred provider boost
    if (prefs.preferredProvider !== 'auto' && model.provider === prefs.preferredProvider) {
      score += 22;
      reasons.push(`preferred provider (${model.provider})`);
    }

    // Mild tie-breaker for caller's selected model when auto-routing
    if (preferredModelId && model.modelId === preferredModelId) {
      score += 2;
    }

    // Adjust using observed failure rate if provider has telemetry
    const providerStats = this.telemetry
      .snapshot([])
      .providers.find((p) => p.provider === model.provider);
    if (providerStats && providerStats.requests >= 3) {
      const failRate = providerStats.failures / providerStats.requests;
      if (failRate > 0.5) {
        score -= 15;
        reasons.push('recent elevated failure rate');
      }
    }

    return {
      score,
      reason: reasons.length > 0 ? reasons.join(', ') : 'capable and available',
    };
  }

  /**
   * Deterministic routing preview — computes classification, selected candidate,
   * fallback chain, and skipped models with zero upstream API calls.
   */
  decide(params: {
    message: string;
    history?: { role: string; text: string }[];
    attachments?: ProviderChatRequest['attachments'];
    requiresJson?: boolean;
    preferredModelId?: string;
    stream?: boolean;
    classificationHints?: Omit<ClassifierInput, 'message' | 'historyTextLength' | 'requiresStreaming'>;
    preferences?: Partial<UserRoutingPreferences>;
  }): RoutingDecision {
    const prefs = this.mergePreferences(params.preferences);
    const historyChars = (params.history ?? []).reduce((sum, t) => sum + (t.text?.length ?? 0), 0);
    const hasImageAttachment = Boolean(params.attachments?.some((a) => a.kind === 'image'));
    const hasDocAttachment = Boolean(params.attachments?.some((a) => a.kind === 'document'));
    const textDocChars = (params.attachments ?? [])
      .filter((a) => a.kind === 'text' && a.textContent)
      .reduce((sum, a) => sum + (a.textContent?.length ?? 0), 0);

    const classification = classifyRoutingRequest({
      message: params.message,
      historyTextLength: historyChars + textDocChars,
      requiresStreaming: params.stream !== false,
      hasImage: hasImageAttachment || params.classificationHints?.hasImage,
      hasDocument: hasDocAttachment || params.classificationHints?.hasDocument,
      requiresJson: params.requiresJson ?? params.classificationHints?.requiresJson,
      ...params.classificationHints,
    });

    const allModels = this.manager.listModels();
    const skipped: RoutingDecision['skipped'] = [];
    const eligible: RoutingCandidate[] = [];

    const hasManualOverride = !prefs.autoRoutingEnabled || Boolean(prefs.manualProviderOverride);

    for (const model of allModels) {
      const adapter = (() => {
        try {
          return this.manager.getProvider(model.provider);
        } catch {
          return null;
        }
      })();

      if (!adapter || !adapter.isConfigured()) {
        skipped.push({
          provider: model.provider,
          modelId: model.modelId,
          reason: 'Provider not configured on server.',
        });
        continue;
      }

      const missingCaps = classification.requiredCapabilities.filter(
        (cap) => !model.capabilities.includes(cap)
      );
      if (missingCaps.length > 0) {
        skipped.push({
          provider: model.provider,
          modelId: model.modelId,
          reason: `Missing required capability: ${missingCaps.join(', ')}.`,
        });
        continue;
      }

      // Check circuit breaker (still allow fallback visibility, skip open breakers)
      const breakerCheck = this.breakers.canAttempt(model.provider);
      if (!breakerCheck.allowed) {
        skipped.push({
          provider: model.provider,
          modelId: model.modelId,
          reason: `Circuit breaker ${breakerCheck.state} (retry in ${Math.ceil(breakerCheck.retryAfterMs / 1000)}s).`,
        });
        continue;
      }

      const { score, reason } = this.scoreCandidate(
        model,
        classification,
        prefs,
        params.preferredModelId
      );

      eligible.push({
        provider: model.provider,
        modelId: model.modelId,
        registryId: model.id,
        displayName: model.displayName,
        score,
        reason,
        model,
      });
    }

    // Apply manual override when explicitly disabled auto-routing or manualProviderOverride set
    let ordered: RoutingCandidate[] = [...eligible].sort((a, b) => b.score - a.score);
    let mode: RoutingDecision['mode'] =
      prefs.preferredProvider !== 'auto' ? 'preferred-provider' : 'auto';

    if (hasManualOverride) {
      mode = 'manual-override';
      const targetProvider = prefs.manualProviderOverride ?? 'gemini';
      const targetModel = prefs.manualModelOverride ?? params.preferredModelId ?? null;

      const manualMatches = ordered.filter((c) => c.provider === targetProvider);
      if (manualMatches.length > 0) {
        const exact = targetModel
          ? manualMatches.find((c) => c.modelId === targetModel)
          : undefined;
        const primaryManual = exact ?? manualMatches[0];
        const rest = ordered.filter((c) => c.registryId !== primaryManual.registryId);
        ordered = prefs.fallbackEnabled ? [primaryManual, ...rest] : [primaryManual];
        ordered[0] = {
          ...ordered[0],
          reason: `manual override (${targetProvider}:${ordered[0].modelId})`,
        };
      } else if (!prefs.fallbackEnabled) {
        const manualAdapter = (() => {
          try {
            return this.manager.getProvider(targetProvider);
          } catch {
            return null;
          }
        })();
        const isConfigured = Boolean(manualAdapter?.isConfigured());
        // Honor strict manual override even when unavailable or lacking capabilities — fail honestly
        throw new ProviderError({
          code: isConfigured ? 'UNSUPPORTED_CAPABILITY' : 'MISSING_KEY',
          status: isConfigured ? 400 : 503,
          message: `Manual provider override "${targetProvider}" is ${
            isConfigured
              ? `missing required capability (${classification.requiredCapabilities.join(', ')})`
              : 'not configured'
          }.`,
          provider: targetProvider,
          retryable: false,
          redacted: false,
        });
      }
    } else if (!prefs.fallbackEnabled && ordered.length > 1) {
      ordered = [ordered[0]];
    }

    if (ordered.length === 0) {
      const targetProvider: ProviderId = prefs.manualProviderOverride ?? 'gemini';
      throw new ProviderError({
        code: 'UNSUPPORTED_CAPABILITY',
        status: 503,
        message: `No healthy configured provider supports required capabilities: ${classification.requiredCapabilities.join(', ')}.`,
        provider: targetProvider,
        retryable: true,
        redacted: false,
      });
    }

    // Limit candidate chain strictly so infinite retry loops are impossible
    const bounded = ordered.slice(0, this.maxFallbackCandidates);
    const primary = bounded[0];
    const fallbacks = bounded.slice(1).map((c) => ({
      provider: c.provider,
      modelId: c.modelId,
      reason: c.reason,
    }));

    return {
      decisionId: `rt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      decidedAt: new Date().toISOString(),
      classification,
      selected: {
        provider: primary.provider,
        modelId: primary.modelId,
        displayName: primary.displayName,
        reason: primary.reason,
      },
      fallbackChain: fallbacks,
      mode,
      skipped,
    };
  }

  private buildDedupKey(input: RoutedChatInput, stream: boolean): string {
    if (input.clientRequestId?.trim()) {
      return `req:${input.clientRequestId.trim().slice(0, 128)}`;
    }
    return DuplicateRequestGuard.fingerprint([
      input.message.trim(),
      String(input.history?.length ?? 0),
      input.preferredModelId ?? '',
      input.preferences?.manualProviderOverride ?? '',
      String(stream),
    ]);
  }

  private getThinkingLevelForModel(
    modelId: string,
    classification: RoutingClassification,
    requested?: ProviderChatRequest['thinkingLevel']
  ): ProviderChatRequest['thinkingLevel'] {
    if (modelId === 'gemini-3.5-flash-lite') return 'minimal';
    if (requested === 'medium' || requested === 'high' || requested === 'low') return requested;
    if (modelId === 'gemini-4-hydrogen') {
      return classification.complexity >= 4 ? 'medium' : 'low';
    }
    return undefined;
  }

  private async runWithFallback(
    input: RoutedChatInput,
    stream: boolean,
    onEvent?: (event: ProviderStreamEvent) => void
  ): Promise<RoutedExecutionResult> {
    const dedupKey = input.allowDuplicate ? '' : this.buildDedupKey(input, stream);
    if (dedupKey && this.dedup.checkAndMark(dedupKey)) {
      this.telemetry.recordDuplicateBlocked();
      throw new ProviderError({
        code: 'INVALID_REQUEST',
        status: 429,
        message: 'Duplicate request suppressed while an identical request is already active.',
        provider: input.preferences?.manualProviderOverride ?? 'gemini',
        retryable: false,
        redacted: false,
      });
    }

    const overallStartedAt = Date.now();
    try {
      const decision = this.decide({
        message: input.message,
        history: input.history,
        attachments: input.attachments,
        requiresJson: Boolean(input.responseSchema) || input.classificationHints?.requiresJson,
        preferredModelId: input.preferredModelId,
        stream,
        classificationHints: input.classificationHints,
        preferences: input.preferences,
      });

      const candidates = [decision.selected, ...decision.fallbackChain];
      let attemptCount = 0;
      let lastErr: ProviderError | null = null;
      let firstFailedProvider: ProviderId | undefined;

      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i];
        const maxAttemptsForThis =
          candidate.provider === 'gemini' || candidate.provider === 'openai-compatible'
            ? 1 + this.maxTransientRetriesPerProvider
            : 1;

        for (let tryIdx = 0; tryIdx < maxAttemptsForThis; tryIdx++) {
          attemptCount++;
          const attemptStart = Date.now();
          let emittedAnyDelta = false;

          try {
            const req: ProviderChatRequest & { providerId: ProviderId } = {
              providerId: candidate.provider,
              modelId: candidate.modelId,
              message: input.message,
              systemInstruction: input.systemInstruction,
              history: input.history,
              attachments: input.attachments,
              responseSchema: input.responseSchema,
              thinkingLevel: this.getThinkingLevelForModel(
                candidate.modelId,
                decision.classification,
                input.thinkingLevel
              ),
              timeoutMs: input.timeoutMs ?? this.defaultTimeoutMs,
              signal: input.signal,
              stream,
            };

            const result = stream && onEvent
              ? await this.manager.streamChat(req, (ev) => {
                  if (ev.type === 'delta' && ev.text) {
                    emittedAnyDelta = true;
                  }
                  onEvent(ev);
                })
              : await this.manager.chat(req);

            const attemptLatency = Date.now() - attemptStart;
            this.breakers.recordSuccess(candidate.provider);
            this.telemetry.recordAttempt({
              provider: candidate.provider,
              ok: true,
              latencyMs: attemptLatency,
              isRetry: tryIdx > 0,
            });

            const fallbackUsed = i > 0;
            this.telemetry.recordOutcome({
              decision,
              finalProvider: candidate.provider,
              finalModel: result.modelId,
              ok: true,
              latencyMs: Date.now() - overallStartedAt,
              fallbackUsed,
              fallbackFrom: fallbackUsed ? firstFailedProvider : undefined,
            });

            return {
              ...result,
              decision,
              routing: {
                decisionId: decision.decisionId,
                category: decision.classification.category,
                complexity: decision.classification.complexity,
                mode: decision.mode,
                provider: result.provider,
                modelId: result.modelId,
                reason: fallbackUsed
                  ? `Fallback from ${firstFailedProvider} -> ${candidate.provider} (${candidate.reason})`
                  : decision.selected.reason,
                fallbackUsed,
                fallbackFrom: fallbackUsed ? firstFailedProvider : undefined,
                attemptCount,
                latencyMs: Date.now() - overallStartedAt,
              },
            };
          } catch (rawErr) {
            const attemptLatency = Date.now() - attemptStart;
            const adapter = (() => {
              try {
                return this.manager.getProvider(candidate.provider);
              } catch {
                return null;
              }
            })();

            const normalized =
              rawErr instanceof ProviderError
                ? rawErr
                : new ProviderError(
                    adapter
                      ? adapter.normalizeError(rawErr)
                      : {
                          code: 'UPSTREAM_ERROR',
                          status: 502,
                          message: redactProviderSecrets(
                            rawErr instanceof Error ? rawErr.message : String(rawErr)
                          ).text,
                          provider: candidate.provider,
                          retryable: false,
                          redacted: true,
                        }
                  );

            lastErr = normalized;
            this.telemetry.recordAttempt({
              provider: candidate.provider,
              ok: false,
              latencyMs: attemptLatency,
              isRetry: tryIdx > 0,
              errorCode: normalized.code,
            });

            // Never retry or silently switch if the user cancelled or partial text already streamed!
            if (normalized.code === 'CANCELLED' || input.signal?.aborted || emittedAnyDelta) {
              this.telemetry.recordOutcome({
                decision,
                finalProvider: candidate.provider,
                finalModel: candidate.modelId,
                ok: false,
                latencyMs: Date.now() - overallStartedAt,
                fallbackUsed: i > 0,
                fallbackFrom: i > 0 ? firstFailedProvider : undefined,
                errorCode: normalized.code,
              });
              throw normalized;
            }

            const trip = this.breakers.recordFailure(candidate.provider, normalized.code);
            if (trip.tripped) {
              this.telemetry.recordCircuitBreak();
            }

            if (!firstFailedProvider) {
              firstFailedProvider = candidate.provider;
            }

            // Do not retry same provider on 429 quota, invalid key, or missing model; move to fallback
            const canRetrySame =
              normalized.retryable &&
              normalized.code !== 'QUOTA_EXCEEDED' &&
              tryIdx + 1 < maxAttemptsForThis;

            if (!canRetrySame) {
              break;
            }
          }
        }
      }

      const finalErr =
        lastErr ??
        new ProviderError({
          code: 'UPSTREAM_ERROR',
          status: 502,
          message: 'All routed AI providers failed.',
          provider: decision.selected.provider,
          retryable: false,
          redacted: false,
        });

      this.telemetry.recordOutcome({
        decision,
        finalProvider: finalErr.provider,
        finalModel: candidates[candidates.length - 1]?.modelId ?? decision.selected.modelId,
        ok: false,
        latencyMs: Date.now() - overallStartedAt,
        fallbackUsed: candidates.length > 1 && firstFailedProvider !== undefined,
        fallbackFrom: firstFailedProvider,
        errorCode: finalErr.code,
      });

      throw finalErr;
    } finally {
      if (dedupKey) {
        this.dedup.release(dedupKey);
      }
    }
  }

  async executeChat(input: RoutedChatInput): Promise<RoutedExecutionResult> {
    return this.runWithFallback(input, false);
  }

  async executeStreamChat(
    input: RoutedChatInput,
    onEvent: (event: ProviderStreamEvent) => void
  ): Promise<RoutedExecutionResult> {
    return this.runWithFallback(input, true, onEvent);
  }
}
