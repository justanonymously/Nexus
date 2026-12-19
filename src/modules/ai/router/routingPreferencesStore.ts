/**
 * NEXUS Phase 4.4 — Client-Side Routing Preferences Persistence
 *
 * Stores user routing preferences (auto-routing toggle, manual override,
 * preferred provider, fallback toggle, cost constraint) in localStorage.
 * Never stores API keys or conversation contents.
 */

import {
  DEFAULT_USER_ROUTING_PREFERENCES,
  type UserRoutingPreferences,
} from './routingTypes';

const ROUTING_PREFS_KEY = 'nexus_routing_preferences_v1';

export function loadUserRoutingPreferences(): UserRoutingPreferences {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_USER_ROUTING_PREFERENCES };
  }
  try {
    const raw = window.localStorage.getItem(ROUTING_PREFS_KEY);
    if (!raw) return { ...DEFAULT_USER_ROUTING_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<UserRoutingPreferences>;
    return {
      autoRoutingEnabled:
        typeof parsed.autoRoutingEnabled === 'boolean'
          ? parsed.autoRoutingEnabled
          : DEFAULT_USER_ROUTING_PREFERENCES.autoRoutingEnabled,
      preferredProvider:
        parsed.preferredProvider === 'auto' ||
        parsed.preferredProvider === 'gemini' ||
        parsed.preferredProvider === 'openai-compatible'
          ? parsed.preferredProvider
          : DEFAULT_USER_ROUTING_PREFERENCES.preferredProvider,
      manualProviderOverride:
        parsed.manualProviderOverride === 'gemini' ||
        parsed.manualProviderOverride === 'openai-compatible'
          ? parsed.manualProviderOverride
          : null,
      manualModelOverride:
        typeof parsed.manualModelOverride === 'string' && parsed.manualModelOverride.trim()
          ? parsed.manualModelOverride.trim()
          : null,
      fallbackEnabled:
        typeof parsed.fallbackEnabled === 'boolean'
          ? parsed.fallbackEnabled
          : DEFAULT_USER_ROUTING_PREFERENCES.fallbackEnabled,
      costConstraint:
        parsed.costConstraint === 'free-first' ||
        parsed.costConstraint === 'balanced' ||
        parsed.costConstraint === 'quality-first'
          ? parsed.costConstraint
          : DEFAULT_USER_ROUTING_PREFERENCES.costConstraint,
    };
  } catch {
    return { ...DEFAULT_USER_ROUTING_PREFERENCES };
  }
}

export function saveUserRoutingPreferences(
  prefs: UserRoutingPreferences
): UserRoutingPreferences {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(ROUTING_PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota errors
    }
  }
  return prefs;
}
