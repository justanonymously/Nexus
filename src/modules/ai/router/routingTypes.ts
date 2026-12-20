/**
 * NEXUS Phase 4.4 — Automatic Intelligent Model Router Types
 *
 * Defines task categories, deterministic request classification, user routing
 * preferences, circuit-breaker snapshots, and privacy-safe telemetry records
 * (never persists prompt contents or API credentials).
 */

import type {
  ModelMetadata,
  ProviderCapability,
  ProviderErrorCode,
  ProviderId,
} from '../providers/providerTypes.ts';

export type RoutingCategory =
  | 'general-conversation'
  | 'complex-reasoning'
  | 'coding-debugging'
  | 'research'
  | 'image-understanding'
  | 'document-analysis'
  | 'voice-transcription'
  | 'planning-agent'
  | 'simple-factual';

export type LatencyTarget = 'low' | 'balanced' | 'thorough';

export type CostConstraint = 'free-first' | 'balanced' | 'quality-first';

export type CircuitBreakerState = 'closed' | 'open' | 'half-open';

export interface RoutingClassification {
  category: RoutingCategory;
  /** 1 (trivial) to 5 (deep multi-step reasoning). */
  complexity: 1 | 2 | 3 | 4 | 5;
  requiredCapabilities: ProviderCapability[];
  /** Approximate token estimate derived from input length (chars / 4). */
  contextEstimateTokens: number;
  latencyTarget: LatencyTarget;
  classifierMode: 'deterministic';
  reason: string;
}

export interface UserRoutingPreferences {
  autoRoutingEnabled: boolean;
  preferredProvider: ProviderId | 'auto';
  manualProviderOverride: ProviderId | null;
  manualModelOverride: string | null;
  fallbackEnabled: boolean;
  costConstraint: CostConstraint;
}

export const DEFAULT_USER_ROUTING_PREFERENCES: UserRoutingPreferences = {
  autoRoutingEnabled: true,
  preferredProvider: 'auto',
  manualProviderOverride: null,
  manualModelOverride: null,
  fallbackEnabled: true,
  costConstraint: 'balanced',
};

export interface RoutingCandidate {
  provider: ProviderId;
  modelId: string;
  registryId: string;
  displayName: string;
  score: number;
  reason: string;
  model: ModelMetadata;
}

export interface RoutingDecision {
  decisionId: string;
  decidedAt: string;
  classification: RoutingClassification;
  selected: {
    provider: ProviderId;
    modelId: string;
    displayName: string;
    reason: string;
  };
  fallbackChain: {
    provider: ProviderId;
    modelId: string;
    reason: string;
  }[];
  mode: 'auto' | 'manual-override' | 'preferred-provider';
  skipped: {
    provider: ProviderId;
    modelId: string;
    reason: string;
  }[];
}

export interface RoutingAttemptRecord {
  provider: ProviderId;
  modelId: string;
  attempt: number;
  ok: boolean;
  latencyMs: number;
  errorCode?: ProviderErrorCode;
  errorMessage?: string;
}

export interface CircuitBreakerSnapshot {
  provider: ProviderId;
  state: CircuitBreakerState;
  consecutiveFailures: number;
  totalTrips: number;
  openedAt: string | null;
  retryAfterMs: number;
  lastErrorCode?: ProviderErrorCode;
}

export interface ProviderTelemetryRecord {
  provider: ProviderId;
  requests: number;
  successes: number;
  failures: number;
  timeouts: number;
  rateLimits: number;
  retries: number;
  fallbacksFrom: number;
  fallbacksTo: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  lastLatencyMs: number;
  lastUsedAt: string | null;
}

export interface CategoryTelemetryRecord {
  category: RoutingCategory;
  requests: number;
  successes: number;
  failures: number;
  fallbacks: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  modelSelections: Record<string, number>;
}

/**
 * Privacy-safe recent routing event — strictly excludes prompt contents & secrets.
 */
export interface RecentRoutingDecision {
  decisionId: string;
  timestamp: string;
  category: RoutingCategory;
  complexity: 1 | 2 | 3 | 4 | 5;
  mode: RoutingDecision['mode'];
  selectedProvider: ProviderId;
  selectedModel: string;
  fallbackUsed: boolean;
  fallbackFrom?: ProviderId;
  ok: boolean;
  latencyMs: number;
  errorCode?: ProviderErrorCode;
  reason: string;
}

export interface RouterTelemetrySnapshot {
  totalRequests: number;
  totalFallbacks: number;
  totalDuplicatesBlocked: number;
  totalCircuitBreaks: number;
  providers: ProviderTelemetryRecord[];
  categories: CategoryTelemetryRecord[];
  modelSelectionCounts: Record<string, number>;
  recentDecisions: RecentRoutingDecision[];
  circuitBreakers: CircuitBreakerSnapshot[];
  updatedAt: string;
}

export interface RoutedChatMeta {
  decisionId: string;
  category: RoutingCategory;
  complexity: 1 | 2 | 3 | 4 | 5;
  mode: RoutingDecision['mode'];
  provider: ProviderId;
  modelId: string;
  reason: string;
  fallbackUsed: boolean;
  fallbackFrom?: ProviderId;
  attemptCount: number;
  latencyMs: number;
}
