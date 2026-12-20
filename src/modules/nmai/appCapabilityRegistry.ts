/**
 * NEXUS Mobile Automation Intelligence (NMAI) — App Capability Registry
 *
 * Offline registry mapping app names, aliases, and package IDs to explicit,
 * verified capabilities, deep links, risk classifications, and optional
 * Accessibility metadata.
 *
 * STRICT HONESTY POLICY:
 *   - Built-in entries migrate the exact package aliases from
 *     `NexusNativeBridge.kt` (lines 822–845) plus Roblox from `skillsRegistry.ts`.
 *   - Unverified capabilities MUST remain `'unknown'`. Never infer
 *     `internal_search`, `navigation`, `media_playback`, `compose_draft`,
 *     `notification_actions`, or `accessibility_ui` from launchability alone.
 *   - Zero network calls. Zero execution logic.
 */

import type { InstalledAndroidApp } from '../../core/nativeBridge.ts';
import {
  NMAI_SCHEMA_VERSION,
  type AppCapabilityEntry,
  type AppCapabilityId,
  type AppCapabilitySupport,
  type AppDeepLinkTemplate,
  type AppRiskLevel,
} from './nmaiTypes.ts';

export const APP_CAPABILITY_REGISTRY_VERSION = '1.0.0' as const;

function createUnknownCapabilities(
  overrides?: Partial<Record<AppCapabilityId, AppCapabilitySupport>>
): Record<AppCapabilityId, AppCapabilitySupport> {
  return {
    launch: 'unknown',
    deep_link: 'unknown',
    internal_search: 'unknown',
    navigation: 'unknown',
    media_playback: 'unknown',
    compose_draft: 'unknown',
    notification_actions: 'unknown',
    accessibility_ui: 'unknown',
    ...overrides,
  };
}

function defaultVersionCompat(notes: string) {
  return {
    minAndroidSdk: 26,
    maxAndroidSdk: null,
    notes,
  };
}

function defaultAccessibilityNote(notes: string) {
  return {
    optional: true as const,
    status: 'unknown' as const,
    minAppVersionCode: null,
    notes,
  };
}

/**
 * Verified built-in entries aligned with existing NEXUS Kotlin aliases and
 * deep-link integrations. `installed` stays `'unknown'` until device
 * installed-app discovery actually executes.
 */
export const BUILT_IN_APP_CAPABILITIES: readonly AppCapabilityEntry[] = [
  {
    id: 'app-youtube',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'YouTube',
    aliases: ['yt', 'youtube'],
    packageName: 'com.google.android.youtube',
    category: 'media',
    riskLevel: 'low',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'App UI tree varies across YouTube releases; no verified selector contract in Stage 1.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-whatsapp',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'WhatsApp',
    aliases: ['wa', 'whatsapp'],
    packageName: 'com.whatsapp',
    category: 'messaging',
    riskLevel: 'high',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'Messaging app with high privacy risk; silent sending is forbidden. UI selectors unverified.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-instagram',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Instagram',
    aliases: ['ig', 'insta', 'instagram'],
    packageName: 'com.instagram.android',
    category: 'social',
    riskLevel: 'medium',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'Dynamic social feed UI; no verified selector contract in Stage 1.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-facebook',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Facebook',
    aliases: ['fb', 'facebook'],
    packageName: 'com.facebook.katana',
    category: 'social',
    riskLevel: 'medium',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'Social feed UI changes frequently; no verified selector contract in Stage 1.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-chrome',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Google Chrome',
    aliases: ['chrome', 'browser'],
    packageName: 'com.android.chrome',
    category: 'browser',
    riskLevel: 'medium',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
      deep_link: 'supported',
    }),
    deepLinks: [
      {
        id: 'dl-chrome-https',
        label: 'Open HTTPS web URL',
        scheme: 'https',
        template: 'https://{host}{path}',
        requiredParams: ['host'],
        verified: true,
        riskLevel: 'medium',
        notes: 'Uses standard ACTION_VIEW allowlisted https: scheme verified in phoneControlService.ts.',
      },
    ],
    accessibilitySupport: defaultAccessibilityNote(
      'WebView/browser page DOM is not reliably exposed as native accessibility nodes.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher and https ACTION_VIEW intents supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-google-maps',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Google Maps',
    aliases: ['maps', 'google maps'],
    packageName: 'com.google.android.apps.maps',
    category: 'maps',
    riskLevel: 'low',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
      deep_link: 'supported',
      navigation: 'supported',
    }),
    deepLinks: [
      {
        id: 'dl-maps-geo-search',
        label: 'Search location on map',
        scheme: 'geo',
        template: 'geo:0,0?q={query}',
        requiredParams: ['query'],
        verified: true,
        riskLevel: 'low',
        notes: 'Standard Android Common Intents geo: URI; requires handler resolution check.',
      },
      {
        id: 'dl-maps-navigation',
        label: 'Open turn-by-turn navigation',
        scheme: 'google.navigation',
        template: 'google.navigation:q={destination}',
        requiredParams: ['destination'],
        verified: true,
        riskLevel: 'low',
        notes: 'Relies on Google Maps being installed to resolve google.navigation: scheme.',
      },
    ],
    accessibilitySupport: defaultAccessibilityNote(
      'Prefer geo:/google.navigation: intents over UI tapping.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher and geo:/google.navigation: intents supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-gmail',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Gmail',
    aliases: ['gmail'],
    packageName: 'com.google.android.gm',
    category: 'email',
    riskLevel: 'high',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
      deep_link: 'supported',
      compose_draft: 'supported',
    }),
    deepLinks: [
      {
        id: 'dl-gmail-mailto',
        label: 'Compose email draft',
        scheme: 'mailto',
        template: 'mailto:{address}',
        requiredParams: ['address'],
        verified: true,
        riskLevel: 'high',
        notes: 'Opens draft composer via ACTION_SENDTO/mailto: allowlisted in phoneControlService.ts; never sends silently.',
      },
    ],
    accessibilitySupport: defaultAccessibilityNote(
      'Email app with high privacy risk; prefer mailto: drafts requiring explicit user send.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher and mailto: draft intents supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-spotify',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Spotify',
    aliases: ['spotify'],
    packageName: 'com.spotify.music',
    category: 'media',
    riskLevel: 'low',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
      deep_link: 'supported',
      internal_search: 'supported',
    }),
    deepLinks: [
      {
        id: 'dl-spotify-search',
        label: 'Open Spotify search',
        scheme: 'spotify',
        template: 'spotify:search:{query}',
        requiredParams: ['query'],
        verified: true,
        riskLevel: 'low',
        notes: 'Matches existing NEXUS integration in skillsRegistry.ts. Opens search results; does not guarantee playback.',
      },
    ],
    accessibilitySupport: defaultAccessibilityNote(
      'Use spotify:search: deep link where applicable; playback UI selectors unverified.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher and spotify:search: URI supported on API 26–35 when Spotify is installed.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-play-store',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Google Play Store',
    aliases: ['play store', 'playstore'],
    packageName: 'com.android.vending',
    category: 'store',
    riskLevel: 'medium',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'Store actions involving installs or purchases must stay user-controlled.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35 on GMS devices.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-telegram',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Telegram',
    aliases: ['telegram'],
    packageName: 'org.telegram.messenger',
    category: 'messaging',
    riskLevel: 'high',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'Messaging app with high privacy risk; silent sending is forbidden. UI selectors unverified.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-snapchat',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Snapchat',
    aliases: ['snapchat', 'snap'],
    packageName: 'com.snapchat.android',
    category: 'messaging',
    riskLevel: 'high',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'Camera-first messaging UI; no verified selector contract in Stage 1.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-amazon',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Amazon',
    aliases: ['amazon'],
    packageName: 'in.amazon.mShop.android.shopping',
    category: 'shopping',
    riskLevel: 'medium',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'Shopping app; checkout/purchase flows require explicit user confirmation.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35 (India package ID matching NexusNativeBridge.kt).'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-flipkart',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Flipkart',
    aliases: ['flipkart'],
    packageName: 'com.flipkart.android',
    category: 'shopping',
    riskLevel: 'medium',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
    }),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'Shopping app; checkout/purchase flows require explicit user confirmation.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher intent supported on API 26–35.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
  {
    id: 'app-roblox',
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: 'Roblox',
    aliases: ['roblox'],
    packageName: 'com.roblox.client',
    category: 'gaming',
    riskLevel: 'low',
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities({
      launch: 'supported',
      deep_link: 'supported',
    }),
    deepLinks: [
      {
        id: 'dl-roblox-place',
        label: 'Launch Roblox place by ID',
        scheme: 'roblox',
        template: 'roblox://placeId={placeId}',
        requiredParams: ['placeId'],
        verified: true,
        riskLevel: 'low',
        notes: 'Matches existing NEXUS integration in skillsRegistry.ts.',
      },
    ],
    accessibilitySupport: defaultAccessibilityNote(
      'OpenGL/game canvas does not expose actionable accessibility UI nodes.'
    ),
    versionCompatibility: defaultVersionCompat('Launcher and roblox://placeId= URI supported when Roblox is installed.'),
    source: 'built_in_registry',
    installed: 'unknown',
  },
];

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function cloneEntry(entry: AppCapabilityEntry): AppCapabilityEntry {
  return {
    ...entry,
    aliases: [...entry.aliases],
    capabilities: { ...entry.capabilities },
    deepLinks: entry.deepLinks.map((dl) => ({
      ...dl,
      requiredParams: [...dl.requiredParams],
    })),
    accessibilitySupport: { ...entry.accessibilitySupport },
    versionCompatibility: { ...entry.versionCompatibility },
  };
}

/**
 * Creates a mutable registry snapshot seeded from built-in verified entries.
 * If installed-app discovery results are provided, merges them honestly.
 */
export function createAppCapabilityRegistry(
  installedApps?: InstalledAndroidApp[]
): AppCapabilityEntry[] {
  const base = BUILT_IN_APP_CAPABILITIES.map(cloneEntry);
  if (!installedApps) {
    return base;
  }
  return mergeInstalledApps(base, installedApps);
}

/**
 * Merges real installed-app discovery records into an existing registry.
 * - Built-in apps found on device get `installed: true` and `discoveredLabel`.
 * - Built-in apps absent from the discovery list get `installed: false`.
 * - Unknown installed apps are added with `launch: 'supported'` ONLY; every
 *   other capability stays explicitly `'unknown'`.
 */
export function mergeInstalledApps(
  registry: readonly AppCapabilityEntry[],
  installedApps: readonly InstalledAndroidApp[]
): AppCapabilityEntry[] {
  const installedByPkg = new Map<string, InstalledAndroidApp>();
  for (const app of installedApps) {
    const pkg = app.packageName?.trim();
    if (!pkg) continue;
    installedByPkg.set(pkg, {
      name: app.name?.trim() || pkg,
      packageName: pkg,
    });
  }

  const merged: AppCapabilityEntry[] = registry.map((entry) => {
    const next = cloneEntry(entry);
    const match = installedByPkg.get(entry.packageName);
    if (match) {
      next.installed = true;
      next.discoveredLabel = match.name;
      installedByPkg.delete(entry.packageName);
    } else if (entry.source === 'built_in_registry') {
      next.installed = false;
    }
    return next;
  });

  for (const discovered of installedByPkg.values()) {
    const normalizedLabel = normalizeToken(discovered.name);
    merged.push({
      id: `discovered-${discovered.packageName}`,
      schemaVersion: NMAI_SCHEMA_VERSION,
      displayName: discovered.name,
      aliases: normalizedLabel ? [normalizedLabel] : [],
      packageName: discovered.packageName,
      category: 'other',
      riskLevel: 'medium',
      launchIntent: 'ACTION_MAIN_LAUNCHER',
      capabilities: createUnknownCapabilities({
        launch: 'supported',
      }),
      deepLinks: [],
      accessibilitySupport: defaultAccessibilityNote(
        'Discovered installed app with no verified Accessibility selector contract.'
      ),
      versionCompatibility: defaultVersionCompat(
        'Discovered via launcher query; capabilities beyond launch remain unknown.'
      ),
      source: 'discovered_installed',
      installed: true,
      discoveredLabel: discovered.name,
    });
  }

  return merged;
}

export function lookupAppByPackage(
  packageName: string,
  registry: readonly AppCapabilityEntry[] = BUILT_IN_APP_CAPABILITIES
): AppCapabilityEntry | undefined {
  const target = packageName.trim();
  if (!target) return undefined;
  return registry.find((entry) => entry.packageName === target);
}

/**
 * Resolves an app query by package ID, exact display name, exact alias, or
 * unambiguous discovered label. Returns `undefined` if no confident match exists.
 */
export function resolveAppCapability(
  query: string,
  registry: readonly AppCapabilityEntry[] = BUILT_IN_APP_CAPABILITIES
): AppCapabilityEntry | undefined {
  const q = normalizeToken(query);
  if (!q) return undefined;

  // 1. Exact package match
  const exactPkg = registry.find((e) => e.packageName.toLowerCase() === q);
  if (exactPkg) return exactPkg;

  // 2. Exact alias match
  const exactAlias = registry.find((e) =>
    e.aliases.some((alias) => normalizeToken(alias) === q)
  );
  if (exactAlias) return exactAlias;

  // 3. Exact display name or discovered label match
  const exactName = registry.find(
    (e) =>
      normalizeToken(e.displayName) === q ||
      (e.discoveredLabel !== undefined && normalizeToken(e.discoveredLabel) === q)
  );
  if (exactName) return exactName;

  return undefined;
}

/**
 * Checks a single capability without ever guessing or inferring support from
 * unrelated capabilities (e.g. `launch: 'supported'` never implies `internal_search`).
 */
export function checkAppCapability(
  entry: AppCapabilityEntry | undefined,
  capabilityId: AppCapabilityId
): AppCapabilitySupport {
  if (!entry) return 'unknown';
  return entry.capabilities[capabilityId] ?? 'unknown';
}

export function getSupportedDeepLinks(
  entry: AppCapabilityEntry | undefined
): AppDeepLinkTemplate[] {
  if (!entry || entry.capabilities.deep_link !== 'supported') {
    return [];
  }
  return entry.deepLinks.filter((dl) => dl.verified);
}

/**
 * Constructs an honest placeholder entry for an unresolved/unknown app.
 * Every capability remains `'unknown'` so callers never fabricate support.
 */
export function createUnknownAppEntry(query: string): AppCapabilityEntry {
  const cleaned = query.trim();
  const riskLevel: AppRiskLevel = 'medium';
  return {
    id: `unknown-${normalizeToken(cleaned) || 'app'}`,
    schemaVersion: NMAI_SCHEMA_VERSION,
    displayName: cleaned || 'Unknown App',
    aliases: cleaned ? [normalizeToken(cleaned)] : [],
    packageName: '',
    category: 'other',
    riskLevel,
    launchIntent: 'ACTION_MAIN_LAUNCHER',
    capabilities: createUnknownCapabilities(),
    deepLinks: [],
    accessibilitySupport: defaultAccessibilityNote(
      'App is not in the verified registry or installed-app snapshot.'
    ),
    versionCompatibility: defaultVersionCompat('Compatibility unknown until verified on device.'),
    source: 'unknown',
    installed: 'unknown',
  };
}
