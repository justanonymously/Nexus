/**
 * NEXUS Phase 4.3 — Provider Health Service
 *
 * Runs honest, bounded health checks across registered AI providers with TTL
 * caching so repeated dashboard polls never spam upstream APIs or invent fake
 * "healthy" statuses.
 */

import {
  redactProviderSecrets,
  type AiProviderAdapter,
  type ProviderHealthReport,
  type ProviderId,
} from './providerTypes.ts';

export interface ProviderHealthServiceOptions {
  /** Cache TTL for live probe results in milliseconds (default 60s). */
  cacheTtlMs?: number;
  /** Hard timeout per probe in milliseconds (default 10s). */
  probeTimeoutMs?: number;
}

interface CachedHealthEntry {
  report: ProviderHealthReport;
  expiresAt: number;
}

export class ProviderHealthService {
  private readonly cache = new Map<ProviderId, CachedHealthEntry>();
  private readonly cacheTtlMs: number;
  private readonly probeTimeoutMs: number;

  constructor(options: ProviderHealthServiceOptions = {}) {
    this.cacheTtlMs = options.cacheTtlMs ?? 60_000;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 10_000;
  }

  getCached(providerId: ProviderId): ProviderHealthReport | null {
    const entry = this.cache.get(providerId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(providerId);
      return null;
    }
    return { ...entry.report };
  }

  invalidate(providerId?: ProviderId): void {
    if (providerId) {
      this.cache.delete(providerId);
    } else {
      this.cache.clear();
    }
  }

  async checkProvider(
    adapter: AiProviderAdapter,
    options?: { live?: boolean; forceRefresh?: boolean; timeoutMs?: number; signal?: AbortSignal }
  ): Promise<ProviderHealthReport> {
    const live = Boolean(options?.live);
    if (!options?.forceRefresh && live) {
      const cached = this.getCached(adapter.id);
      if (cached && cached.liveChecked) return cached;
    }

    // Without live probe, return honest config status (never fake "healthy")
    if (!live) {
      const cfg = adapter.validateConfig();
      const cachedLive = this.getCached(adapter.id);
      if (cachedLive && cachedLive.liveChecked && cfg.configured) {
        return cachedLive;
      }
      return {
        provider: adapter.id,
        displayName: adapter.displayName,
        status: cfg.configured ? 'unknown' : cfg.missingEnvVars.length > 0 ? 'unconfigured' : 'error',
        configured: cfg.configured,
        liveChecked: false,
        latencyMs: null,
        checkedAt: new Date().toISOString(),
        message: cfg.configured
          ? 'Configured on server. Run a live health probe to verify upstream reachability.'
          : cfg.errors.join(' ') || 'Provider is not configured.',
        errorCode: cfg.configured ? undefined : cfg.missingEnvVars.length > 0 ? 'MISSING_KEY' : 'INVALID_CONFIG',
      };
    }

    try {
      const raw = await adapter.checkHealth({
        live: true,
        timeoutMs: options?.timeoutMs ?? this.probeTimeoutMs,
        signal: options?.signal,
      });
      const safeMsg = redactProviderSecrets(raw.message).text;
      const report: ProviderHealthReport = { ...raw, message: safeMsg };
      this.cache.set(adapter.id, {
        report,
        expiresAt: Date.now() + this.cacheTtlMs,
      });
      return { ...report };
    } catch (err) {
      const normalized = adapter.normalizeError(err);
      const report: ProviderHealthReport = {
        provider: adapter.id,
        displayName: adapter.displayName,
        status:
          normalized.code === 'NETWORK_ERROR' || normalized.code === 'TIMEOUT'
            ? 'unreachable'
            : 'error',
        configured: adapter.isConfigured(),
        liveChecked: true,
        latencyMs: null,
        checkedAt: new Date().toISOString(),
        message: normalized.message,
        errorCode: normalized.code,
      };
      this.cache.set(adapter.id, {
        report,
        expiresAt: Date.now() + Math.min(this.cacheTtlMs, 15_000),
      });
      return { ...report };
    }
  }

  async checkAll(
    adapters: AiProviderAdapter[],
    options?: { live?: boolean; forceRefresh?: boolean; timeoutMs?: number; signal?: AbortSignal }
  ): Promise<ProviderHealthReport[]> {
    return Promise.all(adapters.map((adapter) => this.checkProvider(adapter, options)));
  }
}
