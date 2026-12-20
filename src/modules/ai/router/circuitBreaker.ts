/**
 * NEXUS Phase 4.4 — Circuit Breaker & Duplicate Request Protection
 *
 * Prevents cascading failures, infinite retries, and duplicate upstream calls.
 * Never stores raw prompt contents or credentials.
 */

import type { ProviderErrorCode, ProviderId } from '../providers/providerTypes.ts';
import type { CircuitBreakerSnapshot, CircuitBreakerState } from './routingTypes.ts';

export interface CircuitBreakerOptions {
  /** Number of consecutive failures required to open the circuit (default 3). */
  failureThreshold?: number;
  /** Cooldown period in ms before allowing a half-open probe (default 30s). */
  cooldownMs?: number;
  /** Shorter cooldown applied on 429 rate-limit responses (default 15s). */
  rateLimitCooldownMs?: number;
  /** Injectable clock for deterministic unit testing. */
  now?: () => number;
}

interface InternalBreakerState {
  state: CircuitBreakerState;
  consecutiveFailures: number;
  totalTrips: number;
  openedAtMs: number | null;
  cooldownDurationMs: number;
  halfOpenInFlight: boolean;
  lastErrorCode?: ProviderErrorCode;
}

export class CircuitBreakerRegistry {
  private readonly states = new Map<ProviderId, InternalBreakerState>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly rateLimitCooldownMs: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
    this.cooldownMs = Math.max(100, options.cooldownMs ?? 30_000);
    this.rateLimitCooldownMs = Math.max(100, options.rateLimitCooldownMs ?? 15_000);
    this.now = options.now ?? (() => Date.now());
  }

  private getOrCreate(provider: ProviderId): InternalBreakerState {
    let cur = this.states.get(provider);
    if (!cur) {
      cur = {
        state: 'closed',
        consecutiveFailures: 0,
        totalTrips: 0,
        openedAtMs: null,
        cooldownDurationMs: this.cooldownMs,
        halfOpenInFlight: false,
      };
      this.states.set(provider, cur);
    }
    return cur;
  }

  canAttempt(provider: ProviderId): { allowed: boolean; state: CircuitBreakerState; retryAfterMs: number } {
    const cur = this.getOrCreate(provider);
    if (cur.state === 'closed') {
      return { allowed: true, state: 'closed', retryAfterMs: 0 };
    }

    const elapsed = cur.openedAtMs ? this.now() - cur.openedAtMs : cur.cooldownDurationMs;
    if (cur.state === 'open') {
      if (elapsed >= cur.cooldownDurationMs) {
        cur.state = 'half-open';
        cur.halfOpenInFlight = true;
        return { allowed: true, state: 'half-open', retryAfterMs: 0 };
      }
      return {
        allowed: false,
        state: 'open',
        retryAfterMs: Math.max(0, cur.cooldownDurationMs - elapsed),
      };
    }

    // half-open: allow only one probe at a time
    if (cur.halfOpenInFlight) {
      return { allowed: false, state: 'half-open', retryAfterMs: 1_000 };
    }
    cur.halfOpenInFlight = true;
    return { allowed: true, state: 'half-open', retryAfterMs: 0 };
  }

  recordSuccess(provider: ProviderId): void {
    const cur = this.getOrCreate(provider);
    cur.state = 'closed';
    cur.consecutiveFailures = 0;
    cur.openedAtMs = null;
    cur.halfOpenInFlight = false;
    cur.cooldownDurationMs = this.cooldownMs;
    cur.lastErrorCode = undefined;
  }

  recordFailure(provider: ProviderId, errorCode: ProviderErrorCode): { tripped: boolean } {
    const cur = this.getOrCreate(provider);
    cur.halfOpenInFlight = false;
    cur.lastErrorCode = errorCode;

    // Rate-limit (429) immediately opens a bounded short cooldown so we route around it
    if (errorCode === 'QUOTA_EXCEEDED') {
      const wasOpen = cur.state === 'open';
      cur.state = 'open';
      cur.consecutiveFailures += 1;
      cur.openedAtMs = this.now();
      cur.cooldownDurationMs = this.rateLimitCooldownMs;
      if (!wasOpen) cur.totalTrips += 1;
      return { tripped: !wasOpen };
    }

    // Non-retryable client mistakes shouldn't trip the provider breaker
    if (errorCode === 'INVALID_REQUEST' || errorCode === 'UNSUPPORTED_CAPABILITY' || errorCode === 'CANCELLED') {
      return { tripped: false };
    }

    cur.consecutiveFailures += 1;
    if (cur.state === 'half-open' || cur.consecutiveFailures >= this.failureThreshold) {
      const wasOpen = cur.state === 'open';
      cur.state = 'open';
      cur.openedAtMs = this.now();
      cur.cooldownDurationMs = this.cooldownMs;
      if (!wasOpen) cur.totalTrips += 1;
      return { tripped: !wasOpen };
    }

    return { tripped: false };
  }

  snapshot(provider: ProviderId): CircuitBreakerSnapshot {
    const cur = this.getOrCreate(provider);
    const elapsed = cur.openedAtMs ? this.now() - cur.openedAtMs : 0;
    const retryAfterMs =
      cur.state === 'open' ? Math.max(0, cur.cooldownDurationMs - elapsed) : 0;
    return {
      provider,
      state: cur.state,
      consecutiveFailures: cur.consecutiveFailures,
      totalTrips: cur.totalTrips,
      openedAt: cur.openedAtMs ? new Date(cur.openedAtMs).toISOString() : null,
      retryAfterMs,
      lastErrorCode: cur.lastErrorCode,
    };
  }

  listSnapshots(knownProviders: ProviderId[]): CircuitBreakerSnapshot[] {
    const all = new Set<ProviderId>([...knownProviders, ...this.states.keys()]);
    return Array.from(all).map((id) => this.snapshot(id));
  }

  reset(provider?: ProviderId): void {
    if (provider) {
      this.states.delete(provider);
    } else {
      this.states.clear();
    }
  }
}

/**
 * In-flight & short-window duplicate request guard.
 * Keys are caller-provided `clientRequestId` or a non-reversible numeric hash
 * so raw user prompts are never retained in memory.
 */
export class DuplicateRequestGuard {
  private readonly recent = new Map<string, number>();
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options?: { windowMs?: number; now?: () => number }) {
    this.windowMs = options?.windowMs ?? 2_000;
    this.now = options?.now ?? (() => Date.now());
  }

  static fingerprint(parts: string[]): string {
    // Simple deterministic FNV-1a 64-bit-like hash encoded in hex (never stores raw prompt)
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    const joined = parts.join('\u0000');
    for (let i = 0; i < joined.length; i++) {
      const c = joined.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + i;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `fp-${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`;
  }

  private prune(currentMs: number): void {
    if (this.recent.size < 200) return;
    for (const [k, expiresAt] of this.recent.entries()) {
      if (currentMs >= expiresAt) this.recent.delete(k);
    }
  }

  /**
   * Returns `true` if this key was already seen within the dedup window.
   */
  checkAndMark(key: string): boolean {
    const clean = key.trim();
    if (!clean) return false;
    const current = this.now();
    this.prune(current);
    const expiresAt = this.recent.get(clean);
    if (expiresAt !== undefined && current < expiresAt) {
      return true;
    }
    this.recent.set(clean, current + this.windowMs);
    return false;
  }

  release(key: string): void {
    if (key.trim()) this.recent.delete(key.trim());
  }

  clear(): void {
    this.recent.clear();
  }
}
