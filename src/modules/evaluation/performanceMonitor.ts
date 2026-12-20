/**
 * NEXUS Phase 5.7 — Privacy-Safe Performance Monitor
 *
 * Tracks measurable operational metrics without EVER storing raw private
 * prompts, response bodies, or API credentials:
 *   - Response latency & optional measured token throughput
 *   - Inference failures
 *   - Provider availability
 *   - Memory usage (when genuinely measurable)
 *   - Model load failures
 *   - Local inference status
 *   - Cloud request failures
 */

import type { ProviderId } from '../ai/providers/providerTypes.ts';
import { filterSensitiveMemoryContent } from '../memory/memoryPrivacy.ts';
import type { PerformanceSample, PerformanceSummary } from './evaluationTypes.ts';

const DEFAULT_MAX_SAMPLES = 500;

function sanitizeNote(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 160);
  if (!trimmed) return undefined;
  const filtered = filterSensitiveMemoryContent(trimmed);
  if (filtered.blocked) return '[REDACTED_SENSITIVE_NOTE]';
  return filtered.text;
}

function percentile95(sortedValues: readonly number[]): number | null {
  if (sortedValues.length === 0) return null;
  const idx = Math.min(sortedValues.length - 1, Math.ceil(0.95 * sortedValues.length) - 1);
  return sortedValues[idx];
}

export class PerformanceMonitor {
  private readonly maxSamples: number;
  private samples: PerformanceSample[] = [];

  constructor(maxSamples = DEFAULT_MAX_SAMPLES) {
    this.maxSamples = Math.max(50, Math.floor(maxSamples));
  }

  private push(sample: Omit<PerformanceSample, 'id' | 'timestamp'>): PerformanceSample {
    const entry: PerformanceSample = {
      ...sample,
      id: `perf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      note: sanitizeNote(sample.note),
    };
    this.samples.push(entry);
    if (this.samples.length > this.maxSamples) {
      this.samples = this.samples.slice(this.samples.length - this.maxSamples);
    }
    return { ...entry };
  }

  recordLatency(params: {
    providerId: ProviderId;
    modelId: string;
    latencyMs: number;
    tokensGenerated?: number;
  }): PerformanceSample {
    const cleanLatency = Math.max(0, Math.round(params.latencyMs));
    const tps =
      typeof params.tokensGenerated === 'number' &&
      Number.isFinite(params.tokensGenerated) &&
      params.tokensGenerated > 0 &&
      cleanLatency > 0
        ? Number(((params.tokensGenerated / cleanLatency) * 1000).toFixed(2))
        : undefined;
    return this.push({
      kind: 'response_latency',
      providerId: params.providerId,
      modelId: params.modelId,
      latencyMs: cleanLatency,
      tokensPerSecond: tps,
    });
  }

  recordInferenceFailure(params: {
    providerId: ProviderId;
    modelId: string;
    statusCode?: string;
    note?: string;
  }): PerformanceSample {
    return this.push({
      kind: 'inference_failure',
      providerId: params.providerId,
      modelId: params.modelId,
      statusCode: params.statusCode?.slice(0, 40),
      note: params.note,
    });
  }

  recordProviderAvailability(params: {
    providerId: ProviderId;
    modelId: string;
    available: boolean;
    note?: string;
  }): PerformanceSample {
    return this.push({
      kind: 'provider_availability',
      providerId: params.providerId,
      modelId: params.modelId,
      available: Boolean(params.available),
      note: params.note,
    });
  }

  recordMemoryUsage(params: {
    providerId: ProviderId;
    modelId: string;
    memoryMb: number;
  }): PerformanceSample {
    return this.push({
      kind: 'memory_usage',
      providerId: params.providerId,
      modelId: params.modelId,
      memoryMb: Math.max(0, Number(params.memoryMb.toFixed(1))),
    });
  }

  recordModelLoadFailure(params: {
    providerId: ProviderId;
    modelId: string;
    statusCode?: string;
    note?: string;
  }): PerformanceSample {
    return this.push({
      kind: 'model_load_failure',
      providerId: params.providerId,
      modelId: params.modelId,
      statusCode: params.statusCode?.slice(0, 40),
      note: params.note,
    });
  }

  recordLocalInferenceStatus(params: {
    modelId: string;
    localStatus: string;
    note?: string;
  }): PerformanceSample {
    return this.push({
      kind: 'local_inference_status',
      providerId: 'local-gemma',
      modelId: params.modelId,
      localStatus: params.localStatus.slice(0, 40),
      note: params.note,
    });
  }

  recordCloudRequestFailure(params: {
    providerId: ProviderId;
    modelId: string;
    statusCode?: string;
    note?: string;
  }): PerformanceSample {
    return this.push({
      kind: 'cloud_request_failure',
      providerId: params.providerId,
      modelId: params.modelId,
      statusCode: params.statusCode?.slice(0, 40),
      note: params.note,
    });
  }

  listSamples(filter?: { providerId?: ProviderId; modelId?: string }): PerformanceSample[] {
    return this.samples
      .filter((s) => {
        if (filter?.providerId && s.providerId !== filter.providerId) return false;
        if (filter?.modelId && s.modelId !== filter.modelId) return false;
        return true;
      })
      .map((s) => ({ ...s }));
  }

  getSummary(filter?: { providerId?: ProviderId; modelId?: string }): PerformanceSummary {
    const filtered = this.listSamples(filter);
    const latencies = filtered
      .filter((s) => s.kind === 'response_latency' && typeof s.latencyMs === 'number')
      .map((s) => s.latencyMs!)
      .sort((a, b) => a - b);
    const tpsValues = filtered
      .filter((s) => s.kind === 'response_latency' && typeof s.tokensPerSecond === 'number')
      .map((s) => s.tokensPerSecond!);

    const inferenceFailures = filtered.filter((s) => s.kind === 'inference_failure').length;
    const modelLoadFailures = filtered.filter((s) => s.kind === 'model_load_failure').length;
    const cloudRequestFailures = filtered.filter((s) => s.kind === 'cloud_request_failure').length;
    const totalAttempts = latencies.length + inferenceFailures + cloudRequestFailures;

    let latestMemoryMb: number | null = null;
    let latestProviderAvailable: boolean | null = null;
    let latestLocalStatus: string | null = null;
    for (let i = filtered.length - 1; i >= 0; i -= 1) {
      const s = filtered[i];
      if (latestMemoryMb === null && s.kind === 'memory_usage' && typeof s.memoryMb === 'number') {
        latestMemoryMb = s.memoryMb;
      }
      if (latestProviderAvailable === null && s.kind === 'provider_availability' && typeof s.available === 'boolean') {
        latestProviderAvailable = s.available;
      }
      if (latestLocalStatus === null && s.kind === 'local_inference_status' && s.localStatus) {
        latestLocalStatus = s.localStatus;
      }
    }

    return {
      providerId: filter?.providerId,
      modelId: filter?.modelId,
      totalSamples: filtered.length,
      latencySamples: latencies.length,
      avgLatencyMs:
        latencies.length > 0
          ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(1))
          : null,
      p95LatencyMs: percentile95(latencies),
      maxLatencyMs: latencies.length > 0 ? latencies[latencies.length - 1] : null,
      avgTokensPerSecond:
        tpsValues.length > 0
          ? Number((tpsValues.reduce((a, b) => a + b, 0) / tpsValues.length).toFixed(2))
          : null,
      inferenceFailures,
      modelLoadFailures,
      cloudRequestFailures,
      failureRate:
        totalAttempts > 0
          ? Number(((inferenceFailures + cloudRequestFailures) / totalAttempts).toFixed(4))
          : null,
      latestMemoryMb,
      latestProviderAvailable,
      latestLocalStatus,
    };
  }

  clear(): void {
    this.samples = [];
  }
}
