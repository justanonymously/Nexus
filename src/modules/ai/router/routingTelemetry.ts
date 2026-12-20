/**
 * NEXUS Phase 4.4 — Privacy-Safe Routing Telemetry Store
 *
 * Tracks provider latency, success/failure rates, retries, fallbacks, model
 * selection frequency, and per-category performance WITHOUT ever storing
 * private prompt contents or credentials.
 */

import type { ProviderErrorCode, ProviderId } from '../providers/providerTypes.ts';
import type {
  CategoryTelemetryRecord,
  CircuitBreakerSnapshot,
  ProviderTelemetryRecord,
  RecentRoutingDecision,
  RouterTelemetrySnapshot,
  RoutingCategory,
  RoutingDecision,
} from './routingTypes.ts';

const MAX_RECENT_DECISIONS = 30;

export class RoutingTelemetryStore {
  private totalRequests = 0;
  private totalFallbacks = 0;
  private totalDuplicatesBlocked = 0;
  private totalCircuitBreaks = 0;
  private readonly providers = new Map<ProviderId, ProviderTelemetryRecord>();
  private readonly categories = new Map<RoutingCategory, CategoryTelemetryRecord>();
  private readonly modelSelectionCounts = new Map<string, number>();
  private readonly recentDecisions: RecentRoutingDecision[] = [];

  private getOrCreateProvider(provider: ProviderId): ProviderTelemetryRecord {
    let rec = this.providers.get(provider);
    if (!rec) {
      rec = {
        provider,
        requests: 0,
        successes: 0,
        failures: 0,
        timeouts: 0,
        rateLimits: 0,
        retries: 0,
        fallbacksFrom: 0,
        fallbacksTo: 0,
        totalLatencyMs: 0,
        avgLatencyMs: 0,
        lastLatencyMs: 0,
        lastUsedAt: null,
      };
      this.providers.set(provider, rec);
    }
    return rec;
  }

  private getOrCreateCategory(category: RoutingCategory): CategoryTelemetryRecord {
    let rec = this.categories.get(category);
    if (!rec) {
      rec = {
        category,
        requests: 0,
        successes: 0,
        failures: 0,
        fallbacks: 0,
        totalLatencyMs: 0,
        avgLatencyMs: 0,
        modelSelections: {},
      };
      this.categories.set(category, rec);
    }
    return rec;
  }

  recordDuplicateBlocked(): void {
    this.totalDuplicatesBlocked += 1;
  }

  recordCircuitBreak(): void {
    this.totalCircuitBreaks += 1;
  }

  recordAttempt(params: {
    provider: ProviderId;
    ok: boolean;
    latencyMs: number;
    isRetry?: boolean;
    errorCode?: ProviderErrorCode;
  }): void {
    const rec = this.getOrCreateProvider(params.provider);
    const ms = Math.max(0, Math.round(params.latencyMs));
    rec.requests += 1;
    rec.lastLatencyMs = ms;
    rec.totalLatencyMs += ms;
    rec.avgLatencyMs = Math.round(rec.totalLatencyMs / rec.requests);
    rec.lastUsedAt = new Date().toISOString();
    if (params.isRetry) rec.retries += 1;
    if (params.ok) {
      rec.successes += 1;
    } else {
      rec.failures += 1;
      if (params.errorCode === 'TIMEOUT') rec.timeouts += 1;
      if (params.errorCode === 'QUOTA_EXCEEDED') rec.rateLimits += 1;
    }
  }

  recordOutcome(params: {
    decision: RoutingDecision;
    finalProvider: ProviderId;
    finalModel: string;
    ok: boolean;
    latencyMs: number;
    fallbackUsed: boolean;
    fallbackFrom?: ProviderId;
    errorCode?: ProviderErrorCode;
  }): void {
    this.totalRequests += 1;
    const ms = Math.max(0, Math.round(params.latencyMs));

    const modelKey = `${params.finalProvider}:${params.finalModel}`;
    this.modelSelectionCounts.set(modelKey, (this.modelSelectionCounts.get(modelKey) ?? 0) + 1);

    const cat = this.getOrCreateCategory(params.decision.classification.category);
    cat.requests += 1;
    cat.totalLatencyMs += ms;
    cat.avgLatencyMs = Math.round(cat.totalLatencyMs / cat.requests);
    cat.modelSelections[modelKey] = (cat.modelSelections[modelKey] ?? 0) + 1;

    if (params.ok) cat.successes += 1;
    else cat.failures += 1;

    if (params.fallbackUsed) {
      this.totalFallbacks += 1;
      cat.fallbacks += 1;
      if (params.fallbackFrom) {
        this.getOrCreateProvider(params.fallbackFrom).fallbacksFrom += 1;
      }
      this.getOrCreateProvider(params.finalProvider).fallbacksTo += 1;
    }

    const recent: RecentRoutingDecision = {
      decisionId: params.decision.decisionId,
      timestamp: new Date().toISOString(),
      category: params.decision.classification.category,
      complexity: params.decision.classification.complexity,
      mode: params.decision.mode,
      selectedProvider: params.finalProvider,
      selectedModel: params.finalModel,
      fallbackUsed: params.fallbackUsed,
      fallbackFrom: params.fallbackFrom,
      ok: params.ok,
      latencyMs: ms,
      errorCode: params.errorCode,
      reason: params.decision.selected.reason,
    };
    this.recentDecisions.unshift(recent);
    if (this.recentDecisions.length > MAX_RECENT_DECISIONS) {
      this.recentDecisions.pop();
    }
  }

  snapshot(circuitBreakers: CircuitBreakerSnapshot[]): RouterTelemetrySnapshot {
    return {
      totalRequests: this.totalRequests,
      totalFallbacks: this.totalFallbacks,
      totalDuplicatesBlocked: this.totalDuplicatesBlocked,
      totalCircuitBreaks: this.totalCircuitBreaks,
      providers: Array.from(this.providers.values()).map((p) => ({ ...p })),
      categories: Array.from(this.categories.values()).map((c) => ({
        ...c,
        modelSelections: { ...c.modelSelections },
      })),
      modelSelectionCounts: Object.fromEntries(this.modelSelectionCounts.entries()),
      recentDecisions: this.recentDecisions.map((d) => ({ ...d })),
      circuitBreakers: circuitBreakers.map((b) => ({ ...b })),
      updatedAt: new Date().toISOString(),
    };
  }

  reset(): void {
    this.totalRequests = 0;
    this.totalFallbacks = 0;
    this.totalDuplicatesBlocked = 0;
    this.totalCircuitBreaks = 0;
    this.providers.clear();
    this.categories.clear();
    this.modelSelectionCounts.clear();
    this.recentDecisions.length = 0;
  }
}
