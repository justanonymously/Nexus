/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 1 Foundation Tests
 *
 * Covers:
 *  1. Android Knowledge Base lookup (category, tag, searchText, permission, OEM)
 *  2. API version compatibility (API 26–35) & verified vs unverified OEM separation
 *  3. App capability aliases & package matching (all Kotlin aliases + Roblox)
 *  4. Unknown app handling & installed-app discovery merge
 *  5. Missing capability honesty (never infer internal_search from launch)
 *  6. Device capability profile availability (web minimal vs native full, no invented specs)
 *  7. Workflow precondition checking (native APK, installed, deep_link, permission, a11y, notif, confirmation)
 *  8. Workflow versioning & filtering
 *  9. Strictly offline operation (zero network/fetch calls across all modules)
 * 10. Privacy & sensitive-data handling (draft approval, password guard, sandbox & opt-in KB entries)
 *
 * Run: npx tsx tests/nmaiArchitecture.test.ts
 */

import assert from 'node:assert/strict';

import {
  ANDROID_KNOWLEDGE_ENTRIES,
  ANDROID_KNOWLEDGE_VERSION,
  getAndroidKnowledgeStats,
  getKnowledgeEntryById,
  isKnowledgeEntryApplicableToSdk,
  queryAndroidKnowledge,
} from '../src/modules/nmai/androidKnowledgeBase.ts';
import {
  APP_CAPABILITY_REGISTRY_VERSION,
  BUILT_IN_APP_CAPABILITIES,
  checkAppCapability,
  createAppCapabilityRegistry,
  createUnknownAppEntry,
  getSupportedDeepLinks,
  lookupAppByPackage,
  mergeInstalledApps,
  resolveAppCapability,
} from '../src/modules/nmai/appCapabilityRegistry.ts';
import {
  buildDeviceCapabilityProfile,
  collectDeviceCapabilityProfile,
} from '../src/modules/nmai/deviceCapabilityProfile.ts';
import { NMAI_SCHEMA_VERSION } from '../src/modules/nmai/nmaiTypes.ts';
import {
  checkWorkflowPreconditions,
  getWorkflowTemplate,
  listWorkflowTemplates,
  WORKFLOW_LIBRARY_VERSION,
  WORKFLOW_TEMPLATES,
} from '../src/modules/nmai/workflowLibrary.ts';
import type { LocalGemmaStatus } from '../src/modules/ai/providers/localGemmaTypes.ts';
import type { DeviceIntelligenceReport } from '../src/modules/device/deviceIntelligenceService.ts';

interface TestCase {
  name: string;
  fn: () => void | Promise<void>;
}

const tests: TestCase[] = [];
function test(name: string, fn: () => void | Promise<void>) {
  tests.push({ name, fn });
}

function makeSampleDeviceReport(overrides?: Partial<DeviceIntelligenceReport>): DeviceIntelligenceReport {
  return {
    capturedAt: '2026-12-20T00:00:00.000Z',
    platform: 'android-apk',
    dataSourceSummary: 'test-fixture',
    battery: {
      level: 78,
      charging: false,
      temperatureC: 31,
      health: null,
      chargeSource: null,
      source: 'android-native',
    },
    storage: {
      availableBytes: 24_000_000_000,
      totalBytes: 128_000_000_000,
      usedPercent: 81,
      source: 'android-native',
    },
    connectivity: {
      wifiConnected: true,
      mobileConnected: false,
      ethernetConnected: false,
      internetConnected: true,
      metered: false,
      effectiveType: 'wifi',
      source: 'android-native',
    },
    device: {
      model: 'TestDevice',
      manufacturer: 'OPPO',
      androidVersion: '15',
      sdkInt: 35,
      appVersionName: '2.1.0',
      appVersionCode: 21,
      deviceUptimeMs: 123_456,
      appUptimeMs: 5_000,
      source: 'android-native',
    },
    backend: {
      online: true,
      latencyMs: 42,
      statusCode: 200,
      error: null,
      endpoint: '/api/health',
      checkedAt: '2026-12-20T00:00:00.000Z',
    },
    permissions: [
      {
        id: 'write-settings',
        label: 'Write Settings',
        androidPermission: 'android.permission.WRITE_SETTINGS',
        status: 'GRANTED',
        source: 'android-native',
        requiredFor: 'Brightness',
        detail: 'Granted',
        settingsScreen: 'write-settings',
        canOpenSettings: true,
      },
      {
        id: 'a11y',
        label: 'Accessibility',
        androidPermission: 'android.permission.BIND_ACCESSIBILITY_SERVICE',
        status: 'NOT_GRANTED',
        source: 'android-native',
        requiredFor: 'Optional UI automation',
        detail: 'Off',
        settingsScreen: 'accessibility',
        canOpenSettings: true,
      },
    ],
    alerts: [],
    signals: [],
    ...overrides,
  };
}

function makeSampleGemmaStatus(overrides?: Partial<LocalGemmaStatus>): LocalGemmaStatus {
  return {
    supported: true,
    runtime: 'litertlm-android',
    runtimeVersion: '0.21.0',
    modelId: 'gemma-4-e2b-it',
    modelFileName: 'gemma-4-E2B-it.litertlm',
    installed: true,
    installedPath: '/data/user/0/com.nexus.assistant/no_backup/models/gemma-4-E2B-it.litertlm',
    installedSizeBytes: 2_588_147_712,
    expectedSizeBytes: 2_588_147_712,
    expectedSha256: 'abc',
    defaultDownloadUrl: 'https://example.invalid/model.litertlm',
    sha256: 'abc',
    checksumVerified: true,
    checksumStatus: 'verified_official',
    installSource: 'user_download',
    state: 'loaded',
    loaded: true,
    loadedModelId: 'gemma-4-e2b-it',
    generating: false,
    activeRequestId: '',
    backend: 'cpu',
    gpuFallbackUsed: false,
    contextWindowTokens: 4096,
    totalRamMb: 7800,
    availableRamMb: 3200,
    availableStorageBytes: 20_000_000_000,
    requiredFreeSpaceBytes: 4_000_000_000,
    supportedAbis: ['arm64-v8a'],
    ...overrides,
  };
}

// 1. Android Knowledge Base lookup
test('knowledge base filters by category, tag, permission, searchText, and OEM', () => {
  assert.equal(ANDROID_KNOWLEDGE_VERSION, '1.0.0');
  const stats = getAndroidKnowledgeStats();
  assert.equal(stats.total, ANDROID_KNOWLEDGE_ENTRIES.length);
  assert.equal(stats.verifiedDocsCount + stats.unverifiedOemCount, stats.total);
  assert.ok(stats.verifiedDocsCount >= 15);
  assert.ok(stats.unverifiedOemCount >= 3);

  const intentEntries = queryAndroidKnowledge({ category: 'intent_contract' });
  assert.ok(intentEntries.length >= 4);
  assert.ok(intentEntries.every((e) => e.category === 'intent_contract'));

  const colorOsEntries = queryAndroidKnowledge({
    category: 'oem_quirk',
    manufacturer: 'OPPO',
  });
  assert.ok(colorOsEntries.some((e) => e.id === 'kb-oem-oppo-bg-limits'));
  assert.ok(colorOsEntries.every((e) => e.confidence === 'unverified_oem_observation'));

  const samsungOem = queryAndroidKnowledge({
    category: 'oem_quirk',
    manufacturer: 'Samsung',
  });
  assert.ok(!samsungOem.some((e) => e.id === 'kb-oem-oppo-bg-limits'));
  assert.ok(samsungOem.some((e) => e.id === 'kb-oem-a11y-revocation'));

  const byTag = queryAndroidKnowledge({ tag: 'sandbox' });
  assert.equal(byTag.length, 1);
  assert.equal(byTag[0].id, 'kb-sec-non-root-sandbox');

  const byPerm = queryAndroidKnowledge({ permission: 'POST_NOTIFICATIONS' });
  assert.equal(byPerm.length, 1);
  assert.equal(byPerm[0].id, 'kb-perm-post-notifications');

  const byText = queryAndroidKnowledge({ searchText: 'ACTION_SENDTO' });
  assert.ok(byText.some((e) => e.id === 'kb-intent-comm-drafts'));
});

// 2. API version compatibility & verified vs unverified OEM separation
test('knowledge entries respect API 26–35 bounds and strict confidence separation', () => {
  const pkgVis = getKnowledgeEntryById('kb-perm-package-visibility');
  const postNotif = getKnowledgeEntryById('kb-perm-post-notifications');
  const exactAlarm = getKnowledgeEntryById('kb-perm-exact-alarms');
  const fgsTypes = getKnowledgeEntryById('kb-bg-fgs-types');

  assert.ok(pkgVis && postNotif && exactAlarm && fgsTypes);
  assert.equal(isKnowledgeEntryApplicableToSdk(pkgVis, 29), false);
  assert.equal(isKnowledgeEntryApplicableToSdk(pkgVis, 30), true);
  assert.equal(isKnowledgeEntryApplicableToSdk(exactAlarm, 30), false);
  assert.equal(isKnowledgeEntryApplicableToSdk(exactAlarm, 31), true);
  assert.equal(isKnowledgeEntryApplicableToSdk(postNotif, 32), false);
  assert.equal(isKnowledgeEntryApplicableToSdk(postNotif, 33), true);
  assert.equal(isKnowledgeEntryApplicableToSdk(fgsTypes, 33), false);
  assert.equal(isKnowledgeEntryApplicableToSdk(fgsTypes, 34), true);
  assert.equal(isKnowledgeEntryApplicableToSdk(fgsTypes, 35), true);

  for (const entry of ANDROID_KNOWLEDGE_ENTRIES) {
    assert.equal(entry.schemaVersion, NMAI_SCHEMA_VERSION);
    if (entry.confidence === 'verified_android_docs') {
      assert.equal(entry.verified, true);
    } else {
      assert.equal(entry.verified, false);
    }
  }
});

// 3. App capability aliases & package matching
test('app registry migrates all NexusNativeBridge.kt aliases and Roblox deep link', () => {
  assert.equal(APP_CAPABILITY_REGISTRY_VERSION, '1.0.0');
  const expectedAliases: Array<[string, string]> = [
    ['yt', 'com.google.android.youtube'],
    ['YouTube', 'com.google.android.youtube'],
    ['wa', 'com.whatsapp'],
    ['whatsapp', 'com.whatsapp'],
    ['ig', 'com.instagram.android'],
    ['insta', 'com.instagram.android'],
    ['instagram', 'com.instagram.android'],
    ['fb', 'com.facebook.katana'],
    ['facebook', 'com.facebook.katana'],
    ['chrome', 'com.android.chrome'],
    ['browser', 'com.android.chrome'],
    ['maps', 'com.google.android.apps.maps'],
    ['google maps', 'com.google.android.apps.maps'],
    ['gmail', 'com.google.android.gm'],
    ['spotify', 'com.spotify.music'],
    ['play store', 'com.android.vending'],
    ['playstore', 'com.android.vending'],
    ['telegram', 'org.telegram.messenger'],
    ['snapchat', 'com.snapchat.android'],
    ['snap', 'com.snapchat.android'],
    ['amazon', 'in.amazon.mShop.android.shopping'],
    ['flipkart', 'com.flipkart.android'],
    ['roblox', 'com.roblox.client'],
  ];

  for (const [alias, expectedPkg] of expectedAliases) {
    const resolved = resolveAppCapability(alias);
    assert.ok(resolved, `Missing alias: ${alias}`);
    assert.equal(resolved.packageName, expectedPkg, `Wrong package for alias ${alias}`);
  }

  const roblox = lookupAppByPackage('com.roblox.client');
  assert.ok(roblox);
  assert.equal(getSupportedDeepLinks(roblox)[0]?.template, 'roblox://placeId={placeId}');
  assert.equal(resolveAppCapability('com.spotify.music')?.id, 'app-spotify');
  assert.equal(resolveAppCapability('nonexistent-xyz-app'), undefined);
});

// 4. Unknown app handling & installed-app discovery merge
test('unknown apps and discovered installed apps never fabricate capabilities', () => {
  const unknown = createUnknownAppEntry('MysteryApp');
  assert.equal(unknown.source, 'unknown');
  assert.equal(unknown.installed, 'unknown');
  assert.equal(unknown.packageName, '');
  assert.equal(checkAppCapability(unknown, 'launch'), 'unknown');
  assert.equal(checkAppCapability(unknown, 'internal_search'), 'unknown');
  assert.equal(checkAppCapability(unknown, 'accessibility_ui'), 'unknown');

  const merged = mergeInstalledApps(BUILT_IN_APP_CAPABILITIES, [
    { name: 'Spotify', packageName: 'com.spotify.music' },
    { name: 'Custom Note Pad', packageName: 'org.example.notes' },
  ]);

  const spotify = lookupAppByPackage('com.spotify.music', merged);
  const youtube = lookupAppByPackage('com.google.android.youtube', merged);
  const custom = resolveAppCapability('custom note pad', merged);

  assert.equal(spotify?.installed, true);
  assert.equal(youtube?.installed, false);
  assert.ok(custom);
  assert.equal(custom.source, 'discovered_installed');
  assert.equal(custom.installed, true);
  assert.equal(checkAppCapability(custom, 'launch'), 'supported');
  assert.equal(checkAppCapability(custom, 'deep_link'), 'unknown');
  assert.equal(checkAppCapability(custom, 'internal_search'), 'unknown');
  assert.equal(checkAppCapability(custom, 'compose_draft'), 'unknown');
  assert.equal(checkAppCapability(custom, 'accessibility_ui'), 'unknown');
  assert.equal(custom.accessibilitySupport.optional, true);
  assert.equal(custom.accessibilitySupport.status, 'unknown');

  const freshRegistry = createAppCapabilityRegistry();
  assert.ok(freshRegistry.every((e) => e.installed === 'unknown'));
});

// 5. Missing capability honesty
test('launch capability never implies deep_link, search, playback, or UI support', () => {
  const yt = resolveAppCapability('youtube');
  assert.ok(yt);
  assert.equal(checkAppCapability(yt, 'launch'), 'supported');
  assert.equal(checkAppCapability(yt, 'internal_search'), 'unknown');
  assert.equal(checkAppCapability(yt, 'media_playback'), 'unknown');
  assert.equal(checkAppCapability(yt, 'deep_link'), 'unknown');
  assert.equal(getSupportedDeepLinks(yt).length, 0);

  const wa = resolveAppCapability('whatsapp');
  assert.ok(wa);
  assert.equal(wa.riskLevel, 'high');
  assert.equal(checkAppCapability(wa, 'compose_draft'), 'unknown');
  assert.equal(checkAppCapability(wa, 'notification_actions'), 'unknown');

  const spotify = resolveAppCapability('spotify');
  assert.equal(checkAppCapability(spotify, 'internal_search'), 'supported');
  assert.equal(checkAppCapability(spotify, 'media_playback'), 'unknown');
  assert.equal(checkAppCapability(undefined, 'launch'), 'unknown');
});

// 6. Device capability profile availability & zero fabricated specs
test('device capability profile marks unavailable fields explicitly and computes modes accurately', async () => {
  const webProfile = buildDeviceCapabilityProfile({
    platform: 'web-pwa',
    capturedAt: '2026-12-20T00:00:00.000Z',
  });

  assert.equal(webProfile.platform, 'web-pwa');
  assert.equal(webProfile.androidVersion, null);
  assert.equal(webProfile.sdkInt, null);
  assert.equal(webProfile.manufacturer, null);
  assert.equal(webProfile.model, null);
  assert.equal(webProfile.screen.status, 'unknown');
  assert.equal(webProfile.hardware.status, 'unknown');
  assert.equal(webProfile.hardware.totalRamMb, null);
  assert.equal(webProfile.hardware.supportedAbis, null);
  assert.equal(webProfile.installedApps.status, 'unknown');
  assert.equal(webProfile.optionalServices.accessibilityEnabled, 'unknown');
  assert.ok(webProfile.unavailableFields.includes('sdkInt'));
  assert.ok(webProfile.unavailableFields.includes('hardware.totalRamMb'));
  assert.ok(webProfile.unavailableFields.includes('screen.widthPx'));
  assert.ok(webProfile.unavailableFields.includes('installedApps'));

  const mode = (id: string, p: typeof webProfile) =>
    p.supportedAutomationModes.find((m) => m.id === id)?.available;
  assert.equal(mode('intents_only', webProfile), false);
  assert.equal(mode('hardware_controls', webProfile), false);
  assert.equal(mode('intent_plus_accessibility', webProfile), false);
  assert.equal(mode('offline_local_ai', webProfile), false);

  const nativeProfile = await collectDeviceCapabilityProfile({
    isNativeAndroid: () => true,
    getDeviceReport: async () => makeSampleDeviceReport(),
    getNativeDeviceInfo: () => ({
      model: 'TestDevice',
      androidVersion: '15',
      accessibilityEnabled: false,
      notificationListenerEnabled: true,
      overlayGranted: false,
      writeSettingsGranted: true,
    }),
    getInstalledApps: () => [{ name: 'Spotify', packageName: 'com.spotify.music' }],
    getLocalGemmaStatus: () => makeSampleGemmaStatus(),
    getScreenMetrics: () => {
      throw new Error('metrics unavailable');
    },
    isBatteryOptimizationIgnored: () => false,
  });

  assert.equal(nativeProfile.platform, 'android-apk');
  assert.equal(nativeProfile.oemFamily, 'coloros-family');
  assert.equal(nativeProfile.sdkInt, 35);
  assert.equal(nativeProfile.screen.status, 'unknown');
  assert.ok(nativeProfile.unavailableFields.includes('screen.widthPx'));
  assert.equal(nativeProfile.hardware.status, 'available');
  assert.equal(nativeProfile.installedApps.count, 1);
  assert.equal(mode('intents_only', nativeProfile), true);
  assert.equal(mode('hardware_controls', nativeProfile), true);
  assert.equal(mode('intent_plus_accessibility', nativeProfile), false);
  assert.equal(mode('notification_assisted', nativeProfile), true);
  assert.equal(mode('offline_local_ai', nativeProfile), true);
  assert.equal(mode('cloud_ai_assisted', nativeProfile), true);
  assert.ok(nativeProfile.applicableKnowledge.some((e) => e.id === 'kb-oem-oppo-bg-limits'));
});

// 7. Workflow preconditions
test('workflow precondition checker enforces native APK, app state, permissions, and opt-in services', () => {
  const webProfile = buildDeviceCapabilityProfile({ platform: 'web-pwa' });
  const launchWf = getWorkflowTemplate('wf-launch-app-verify');
  const deepLinkWf = getWorkflowTemplate('wf-open-deep-link');
  const hwWf = getWorkflowTemplate('wf-adjust-hardware-setting');
  const a11yWf = getWorkflowTemplate('wf-selector-accessibility-action');
  const notifWf = getWorkflowTemplate('wf-notification-triage-summary');
  const draftWf = getWorkflowTemplate('wf-prepare-message-draft');

  assert.ok(launchWf && deepLinkWf && hwWf && a11yWf && notifWf && draftWf);

  // Web runtime fails native_apk precondition
  const webLaunchReport = checkWorkflowPreconditions(launchWf, webProfile);
  assert.equal(webLaunchReport.satisfied, false);
  assert.ok(webLaunchReport.unmetPreconditions.some((u) => u.precondition.kind === 'native_apk'));

  const nativeProfile = buildDeviceCapabilityProfile({
    platform: 'android-apk',
    deviceReport: makeSampleDeviceReport(),
    nativeDeviceInfo: {
      accessibilityEnabled: false,
      notificationListenerEnabled: true,
      writeSettingsGranted: true,
    },
    installedApps: [{ name: 'Spotify', packageName: 'com.spotify.music' }],
  });

  const registry = createAppCapabilityRegistry(nativeProfile.installedApps.apps);
  const spotify = resolveAppCapability('spotify', registry);
  const youtube = resolveAppCapability('youtube', registry);

  assert.equal(checkWorkflowPreconditions(launchWf, nativeProfile, spotify).satisfied, true);
  assert.equal(checkWorkflowPreconditions(launchWf, nativeProfile, youtube).satisfied, false);
  assert.equal(checkWorkflowPreconditions(deepLinkWf, nativeProfile, spotify).satisfied, true);
  assert.equal(checkWorkflowPreconditions(deepLinkWf, nativeProfile, youtube).satisfied, false);
  assert.equal(checkWorkflowPreconditions(hwWf, nativeProfile).satisfied, true);
  assert.equal(checkWorkflowPreconditions(notifWf, nativeProfile).satisfied, true);

  const a11yReport = checkWorkflowPreconditions(a11yWf, nativeProfile);
  assert.equal(a11yReport.satisfied, false);
  assert.equal(a11yReport.requiresUserConfirmation, true);
  assert.ok(
    a11yReport.unmetPreconditions.some(
      (u) => u.precondition.kind === 'accessibility_enabled' && u.status === 'unmet'
    )
  );

  const draftReport = checkWorkflowPreconditions(draftWf, nativeProfile);
  assert.equal(draftReport.satisfied, true);
  assert.equal(draftReport.requiresUserConfirmation, true);
});

// 8. Workflow versioning & filtering
test('workflow templates are versioned, offline-capable, and filterable', () => {
  assert.equal(WORKFLOW_LIBRARY_VERSION, '1.0.0');
  assert.ok(WORKFLOW_TEMPLATES.length >= 6);

  for (const wf of WORKFLOW_TEMPLATES) {
    assert.equal(wf.schemaVersion, NMAI_SCHEMA_VERSION);
    assert.match(wf.version, /^\d+\.\d+\.\d+$/);
    assert.ok(wf.steps.length >= 1);
    assert.ok(wf.verificationRequirements.length >= 1);
    assert.ok(wf.failureConditions.length >= 1);
    assert.ok(wf.knownLimitations.length >= 1);
  }

  assert.ok(getWorkflowTemplate('wf-launch-app-verify', '1.0.0'));
  assert.equal(getWorkflowTemplate('wf-launch-app-verify', '9.9.9'), undefined);

  const requiredA11y = listWorkflowTemplates({ accessibilityMode: 'required' });
  assert.equal(requiredA11y.length, 1);
  assert.equal(requiredA11y[0].id, 'wf-selector-accessibility-action');

  const offlineApi26 = listWorkflowTemplates({ offlineOnly: true, sdkInt: 26 });
  assert.equal(offlineApi26.length, WORKFLOW_TEMPLATES.length);
});

// 9. Strictly offline operation (zero network calls)
test('all NMAI Stage 1 modules operate completely offline with zero fetch calls', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('Unexpected network call in offline NMAI Stage 1');
  }) as typeof fetch;

  try {
    queryAndroidKnowledge({ sdkInt: 34, manufacturer: 'OPPO', searchText: 'permission' });
    const reg = createAppCapabilityRegistry([{ name: 'Maps', packageName: 'com.google.android.apps.maps' }]);
    const maps = resolveAppCapability('maps', reg);
    const profile = await collectDeviceCapabilityProfile({
      isNativeAndroid: () => true,
      getDeviceReport: async () => makeSampleDeviceReport(),
      getInstalledApps: () => [{ name: 'Maps', packageName: 'com.google.android.apps.maps' }],
    });
    const wf = getWorkflowTemplate('wf-open-deep-link');
    assert.ok(wf);
    checkWorkflowPreconditions(wf, profile, maps);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// 10. Privacy & sensitive-data handling
test('privacy boundaries, draft consent, and password guards are codified', () => {
  const sandbox = getKnowledgeEntryById('kb-sec-non-root-sandbox');
  const a11yOptIn = getKnowledgeEntryById('kb-a11y-opt-in');
  assert.ok(sandbox && a11yOptIn);
  assert.equal(sandbox.confidence, 'verified_android_docs');
  assert.equal(a11yOptIn.confidence, 'verified_android_docs');

  const draftWf = getWorkflowTemplate('wf-prepare-message-draft');
  assert.ok(draftWf);
  assert.equal(draftWf.requiresUserApproval, true);
  assert.ok(draftWf.preconditions.some((p) => p.kind === 'user_confirmation'));

  const a11yWf = getWorkflowTemplate('wf-selector-accessibility-action');
  assert.ok(a11yWf);
  assert.deepEqual(a11yWf.steps[0].selectorFallbackOrder, [
    'viewId',
    'contentDescription',
    'text',
  ]);
  assert.ok(a11yWf.failureConditions.some((f) => f.code === 'PASSWORD_FIELD_BLOCKED'));

  // Device profile telemetry never injects credential/token/password fields
  const profile = buildDeviceCapabilityProfile({
    platform: 'android-apk',
    deviceReport: makeSampleDeviceReport(),
  });
  const { applicableKnowledge: _docs, ...telemetryOnly } = profile;
  const serializedTelemetry = JSON.stringify(telemetryOnly).toLowerCase();
  assert.ok(!serializedTelemetry.includes('access_key'));
  assert.ok(!serializedTelemetry.includes('session_secret'));
  assert.ok(!serializedTelemetry.includes('password'));
  assert.ok(_docs.some((e) => e.id === 'kb-a11y-opt-in'));
});

async function run() {
  let passed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  PASS  ${t.name}`);
      passed += 1;
    } catch (err) {
      console.error(`  FAIL  ${t.name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`\nNMAI Stage 1 Architecture Tests: ${passed}/${tests.length} passed`);
}

void run();
