/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Offline Android Knowledge Base
 *
 * Structured, version-tagged reference covering Android API 26–35 (Android 8.0–15).
 * STRICT ACCURACY POLICY:
 *   - Official Android platform behavior is tagged `confidence: 'verified_android_docs'`.
 *   - OEM-specific behavior (e.g., OPPO ColorOS) is tagged `confidence: 'unverified_oem_observation'`
 *     so planners never treat empirical quirks as guaranteed OS contracts.
 *   - Zero network calls, zero execution logic, zero sensitive user data.
 */

import {
  NMAI_SCHEMA_VERSION,
  type AndroidKnowledgeEntry,
  type AndroidKnowledgeQuery,
} from './nmaiTypes.ts';

export const ANDROID_KNOWLEDGE_VERSION = '1.0.0' as const;

const LAST_REVIEWED = '2026-12-20';

export const ANDROID_KNOWLEDGE_ENTRIES: readonly AndroidKnowledgeEntry[] = [
  // ---------------------------------------------------------------------------
  // Intent Contracts (Verified Android Docs)
  // ---------------------------------------------------------------------------
  {
    id: 'kb-intent-launcher',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'intent_contract',
    title: 'App Launch via PackageManager Launcher Intent',
    summary: 'Apps are launched using PackageManager.getLaunchIntentForPackage() with FLAG_ACTIVITY_NEW_TASK.',
    details: [
      'Returns null if the package is not installed, disabled, or has no MAIN/LAUNCHER activity.',
      'Starting on API 30+, package visibility requires <queries> declarations or QUERY_ALL_PACKAGES.',
      'Returning true from startActivity() only confirms dispatch, not that the app reached foreground.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: PackageManager.getLaunchIntentForPackage',
    intentActions: ['android.intent.action.MAIN'],
    tags: ['intent', 'launch', 'app', 'package-manager'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-intent-deep-link',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'intent_contract',
    title: 'Deep Link Resolution via ACTION_VIEW',
    summary: 'External URIs must be validated against an allowlisted scheme and checked with resolveActivity() before launch.',
    details: [
      'Do not assume an app supports arbitrary search or internal routes simply because it is installed.',
      'Unvalidated schemes (file://, content://, javascript:) must be blocked to prevent unsafe dispatch.',
      'If no handler exists, ActivityNotFoundException occurs unless checked beforehand.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Create Deep Links to App Content',
    intentActions: ['android.intent.action.VIEW'],
    tags: ['intent', 'deep-link', 'uri', 'security'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-intent-comm-drafts',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'intent_contract',
    title: 'Communication Draft Intents (Dial, SMS, Email)',
    summary: 'ACTION_DIAL, ACTION_SENDTO (smsto:/mailto:) open user-facing composers without silently sending or calling.',
    details: [
      'ACTION_DIAL opens the dialer without CALL_PHONE permission; ACTION_CALL requires CALL_PHONE runtime permission.',
      'ACTION_SENDTO with smsto: opens the SMS app with a pre-filled draft and requires explicit user send action.',
      'ACTION_SENDTO with mailto: opens an email composer draft without background send privileges.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Common Intents (Phone, Text Messaging, Email)',
    intentActions: ['android.intent.action.DIAL', 'android.intent.action.SENDTO'],
    tags: ['intent', 'sms', 'dial', 'email', 'draft', 'consent'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-intent-clock-maps',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'intent_contract',
    title: 'Clock Alarms, Timers, and Geo Navigation Intents',
    summary: 'AlarmClock intents (SET_ALARM/SET_TIMER) and geo: URIs delegate cleanly to system or map handlers.',
    details: [
      'SET_ALARM and SET_TIMER require com.android.alarm.permission.SET_ALARM.',
      'geo: and google.navigation: URIs rely on an installed handler app supporting those schemes.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Common Intents (Alarm Clock, Maps)',
    requiredPermissions: ['com.android.alarm.permission.SET_ALARM'],
    intentActions: ['android.intent.action.SET_ALARM', 'android.intent.action.SET_TIMER', 'android.intent.action.VIEW'],
    tags: ['intent', 'alarm', 'timer', 'maps', 'geo'],
    lastReviewed: LAST_REVIEWED,
  },

  // ---------------------------------------------------------------------------
  // Permissions & API-Level Evolution (Verified Android Docs)
  // ---------------------------------------------------------------------------
  {
    id: 'kb-perm-package-visibility',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'permission',
    title: 'Package Visibility Restrictions (API 30+)',
    summary: 'Android 11+ filters installed-app queries unless declared in <queries> or granted QUERY_ALL_PACKAGES.',
    details: [
      'Apps targeting API 30+ cannot enumerate arbitrary packages by default.',
      'QUERY_ALL_PACKAGES is a high-sensitivity permission subject to Play Store policy justification.',
      'Prefer narrow <queries> entries whenever only specific intents or packages are required.',
    ],
    apiRange: { minSdk: 30, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Package visibility filtering on Android 11+',
    requiredPermissions: ['android.permission.QUERY_ALL_PACKAGES'],
    tags: ['permission', 'packages', 'api-30', 'privacy'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-perm-post-notifications',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'permission',
    title: 'POST_NOTIFICATIONS Runtime Permission (API 33+)',
    summary: 'Android 13+ requires runtime user consent to display non-exempt app notifications.',
    details: [
      'Without POST_NOTIFICATIONS granted on API 33+, reminder and status notifications are suppressed by the OS.',
      'Check permission state at runtime before promising visible notification delivery.',
    ],
    apiRange: { minSdk: 33, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Notification runtime permission (Android 13+)',
    requiredPermissions: ['android.permission.POST_NOTIFICATIONS'],
    tags: ['permission', 'notifications', 'api-33'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-perm-exact-alarms',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'permission',
    title: 'Exact Alarm Scheduling Restrictions (API 31+)',
    summary: 'SCHEDULE_EXACT_ALARM requires special app access on Android 12+ and is denied by default on Android 14+.',
    details: [
      'Apps must verify AlarmManager.canScheduleExactAlarms() before scheduling exact alarms.',
      'If denied, fall back honestly to inexact alarms or prompt the user to open Exact Alarm settings.',
    ],
    apiRange: { minSdk: 31, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Schedule exact alarms',
    requiredPermissions: ['android.permission.SCHEDULE_EXACT_ALARM'],
    tags: ['permission', 'alarms', 'api-31', 'api-34'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-perm-write-settings',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'permission',
    title: 'WRITE_SETTINGS Special Access for System Brightness',
    summary: 'Modifying global screen brightness requires explicit user enablement of Settings.System.canWrite().',
    details: [
      'WRITE_SETTINGS cannot be requested via standard runtime permission dialog; it requires opening ACTION_MANAGE_WRITE_SETTINGS.',
      'Read back Settings.System.SCREEN_BRIGHTNESS after writing to verify actual applied value.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Settings.System.canWrite',
    requiredPermissions: ['android.permission.WRITE_SETTINGS'],
    tags: ['permission', 'brightness', 'settings'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-perm-overlay',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'permission',
    title: 'SYSTEM_ALERT_WINDOW Overlay Permission',
    summary: 'Floating HUD overlays require Settings.canDrawOverlays() enabled by the user.',
    details: [
      'Must be paired with a foreground service notification on modern Android versions.',
      'Untrusted touch blocking (API 31+) may prevent overlays from passing touches through to sensitive windows.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Settings.canDrawOverlays',
    requiredPermissions: ['android.permission.SYSTEM_ALERT_WINDOW'],
    tags: ['permission', 'overlay', 'hud'],
    lastReviewed: LAST_REVIEWED,
  },

  // ---------------------------------------------------------------------------
  // Security & Non-Root Boundaries (Verified Android Docs)
  // ---------------------------------------------------------------------------
  {
    id: 'kb-sec-non-root-sandbox',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'security_boundary',
    title: 'Non-Root Application Sandbox & Data Isolation',
    summary: 'Android strictly isolates each app’s UID, private files, databases, and Keystore entries.',
    details: [
      'Non-root apps cannot read another app’s private SQLite/SharedPreferences databases or encrypted chats.',
      'NEXUS must never attempt to bypass lock screens, biometrics, FLAG_SECURE, or OS permission prompts.',
      'Cross-app automation is limited to public Intents, user-enabled NotificationListener, or optional AccessibilityService.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Security Documentation: Application Sandbox',
    tags: ['security', 'sandbox', 'non-root', 'privacy'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-sec-bal',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'security_boundary',
    title: 'Background Activity Launch (BAL) Restrictions (API 29–35)',
    summary: 'Android blocks apps in the background from launching activities unexpectedly without valid exemptions.',
    details: [
      'Apps should launch third-party activities from foreground user interactions or permitted notifications.',
      'API 34+ further restricts PendingIntent background launches unless explicitly opted in.',
    ],
    apiRange: { minSdk: 29, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Restrictions on starting activities from the background',
    tags: ['security', 'background', 'activity-launch', 'api-29', 'api-34'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-sec-scoped-storage',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'security_boundary',
    title: 'Scoped Storage & External File Access (API 29+)',
    summary: 'Storage Access Framework (SAF) and Photo Picker are preferred over broad MANAGE_EXTERNAL_STORAGE.',
    details: [
      'App-specific internal files (e.g. noBackupFilesDir) require no storage permission and stay private.',
      'MANAGE_EXTERNAL_STORAGE is a restricted special access permission subject to strict policy review.',
    ],
    apiRange: { minSdk: 29, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Data and file storage overview',
    requiredPermissions: ['android.permission.MANAGE_EXTERNAL_STORAGE'],
    tags: ['security', 'storage', 'scoped-storage', 'api-29'],
    lastReviewed: LAST_REVIEWED,
  },

  // ---------------------------------------------------------------------------
  // Accessibility & Notification Listener (Verified Android Docs)
  // ---------------------------------------------------------------------------
  {
    id: 'kb-a11y-opt-in',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'accessibility',
    title: 'AccessibilityService Is Optional and User-Controlled',
    summary: 'Accessibility APIs require manual user activation in Android Settings and cannot be auto-enabled.',
    details: [
      'Apps must gracefully degrade to intent/deep-link/hardware mode when AccessibilityService is disabled.',
      'Password fields (node.isPassword) must never be logged, persisted, or uploaded.',
      'Apps displaying FLAG_SECURE or custom canvas/WebView hierarchies may expose incomplete node trees.',
      'dispatchGesture() returning true confirms gesture acceptance by the system, not UI state completion.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: AccessibilityService & GestureDescription',
    requiredPermissions: ['android.permission.BIND_ACCESSIBILITY_SERVICE'],
    tags: ['accessibility', 'consent', 'privacy', 'limitations'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-notif-listener',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'accessibility',
    title: 'NotificationListenerService Boundaries',
    summary: 'Requires explicit user opt-in in Notification Access settings and provides redacted read/action access only.',
    details: [
      'Only notifications posted while the service is enabled and connected are observable.',
      'Sensitive fields (OTPs, PINs, passwords, tokens) must be redacted locally before storage.',
      'Triggering a notification action executes its PendingIntent and does not guarantee downstream app state.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: NotificationListenerService',
    requiredPermissions: ['android.permission.BIND_NOTIFICATION_LISTENER_SERVICE'],
    tags: ['notifications', 'consent', 'privacy'],
    lastReviewed: LAST_REVIEWED,
  },

  // ---------------------------------------------------------------------------
  // Background Execution & Hardware Controls (Verified Android Docs)
  // ---------------------------------------------------------------------------
  {
    id: 'kb-bg-fgs-types',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'background_execution',
    title: 'Foreground Service Types Required (API 34+)',
    summary: 'Android 14+ enforces explicit foregroundServiceType declarations and matching runtime permissions.',
    details: [
      'Microphone FGS requires FOREGROUND_SERVICE_MICROPHONE and RECORD_AUDIO granted before launch.',
      'Special-use FGS requires PROPERTY_SPECIAL_USE_FGS_SUBTYPE metadata in AndroidManifest.xml.',
    ],
    apiRange: { minSdk: 34, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: Foreground service types (Android 14+)',
    requiredPermissions: [
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_MICROPHONE',
      'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
    ],
    tags: ['background', 'foreground-service', 'api-34'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-bg-workmanager-doze',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'background_execution',
    title: 'WorkManager & Doze Mode Deferrable Limits',
    summary: 'WorkManager respects Doze, App Standby buckets, and OEM battery limits; exact timing is not guaranteed.',
    details: [
      'Use WorkManager for deferrable checkpoints/sync rather than real-time UI automation.',
      'Always handle process death and recover persisted interrupted tasks honestly on restart.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: WorkManager & Optimize for Doze',
    tags: ['background', 'workmanager', 'doze', 'battery'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-hw-torch-audio',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'hardware_control',
    title: 'Hardware Torch & AudioManager Verification Contracts',
    summary: 'CameraManager.TorchCallback and AudioManager stream getters provide direct readback verification.',
    details: [
      'Check FEATURE_CAMERA_FLASH / camera characteristics before claiming torch support.',
      'Read back AudioManager.getStreamVolume() after adjustments to detect DND or volume-limit overrides.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'verified_android_docs',
    verified: true,
    sourceNote: 'Android Developer Documentation: CameraManager.setTorchMode & AudioManager',
    tags: ['hardware', 'torch', 'volume', 'verification'],
    lastReviewed: LAST_REVIEWED,
  },

  // ---------------------------------------------------------------------------
  // OEM-Specific Observations (UNVERIFIED — Clearly Distinguished!)
  // ---------------------------------------------------------------------------
  {
    id: 'kb-oem-oppo-bg-limits',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'oem_quirk',
    title: 'OPPO ColorOS Background Process & Auto-Launch Throttling',
    summary: 'Observed on OPPO ColorOS devices: aggressive background task killing may terminate foreground/worker services unless whitelisted.',
    details: [
      'UNVERIFIED OEM OBSERVATION: Exact menu names and thresholds vary across ColorOS versions and regions.',
      'Users may need to allow background activity / auto-launch manually in device Battery settings.',
      'Never promise uninterrupted background execution on OPPO/ColorOS without device-specific testing.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'unverified_oem_observation',
    verified: false,
    sourceNote: 'Unverified OEM observation for OPPO/ColorOS (requires physical-device testing on target OPPO Reno 16C 5G).',
    oemManufacturers: ['oppo', 'oneplus', 'realme'],
    tags: ['oem', 'oppo', 'coloros', 'battery', 'background'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-oem-oppo-recents',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'oem_quirk',
    title: 'OPPO ColorOS Recents Screen Labels & Clear-All Timing',
    summary: 'Observed on ColorOS builds: Recents "Close All" button IDs, labels, and animation timing differ from stock AOSP.',
    details: [
      'UNVERIFIED OEM OBSERVATION: Do not rely on a single hardcoded viewId or fixed delay for Recents actions.',
      'Always verify post-action screen state before reporting clear-recents as succeeded.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'unverified_oem_observation',
    verified: false,
    sourceNote: 'Unverified OEM observation for OPPO/ColorOS Recents UI.',
    oemManufacturers: ['oppo', 'oneplus', 'realme'],
    tags: ['oem', 'oppo', 'coloros', 'recents', 'accessibility'],
    lastReviewed: LAST_REVIEWED,
  },
  {
    id: 'kb-oem-a11y-revocation',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    category: 'oem_quirk',
    title: 'OEM Accessibility Service Reset After Force-Stop or Cleanup',
    summary: 'Some Android OEM skins unbind or disable AccessibilityService after aggressive memory cleanup or force-stop.',
    details: [
      'UNVERIFIED OEM OBSERVATION: Behavior varies by OEM ROM version.',
      'Always check live Accessibility connection state before running UI workflows and prompt user gracefully if unbound.',
    ],
    apiRange: { minSdk: 26, maxSdk: null },
    confidence: 'unverified_oem_observation',
    verified: false,
    sourceNote: 'Unverified cross-OEM observation; confirm on target physical hardware.',
    oemManufacturers: ['oppo', 'xiaomi', 'vivo', 'samsung', 'oneplus', 'realme'],
    tags: ['oem', 'accessibility', 'lifecycle'],
    lastReviewed: LAST_REVIEWED,
  },
];

export function isKnowledgeEntryApplicableToSdk(
  entry: AndroidKnowledgeEntry,
  sdkInt: number | null | undefined
): boolean {
  if (sdkInt === null || sdkInt === undefined || !Number.isFinite(sdkInt)) {
    return true;
  }
  if (sdkInt < entry.apiRange.minSdk) return false;
  if (entry.apiRange.maxSdk !== null && sdkInt > entry.apiRange.maxSdk) return false;
  return true;
}

export function getKnowledgeEntryById(id: string): AndroidKnowledgeEntry | undefined {
  return ANDROID_KNOWLEDGE_ENTRIES.find((e) => e.id === id);
}

/**
 * Pure offline query over the Android Knowledge Base.
 */
export function queryAndroidKnowledge(query?: AndroidKnowledgeQuery): AndroidKnowledgeEntry[] {
  if (!query) return [...ANDROID_KNOWLEDGE_ENTRIES];

  const mfr = query.manufacturer?.trim().toLowerCase() ?? '';
  const perm = query.permission?.trim().toLowerCase() ?? '';
  const tag = query.tag?.trim().toLowerCase() ?? '';
  const text = query.searchText?.trim().toLowerCase() ?? '';

  return ANDROID_KNOWLEDGE_ENTRIES.filter((entry) => {
    if (!isKnowledgeEntryApplicableToSdk(entry, query.sdkInt)) return false;
    if (query.category && entry.category !== query.category) return false;
    if (query.confidence && entry.confidence !== query.confidence) return false;
    if (mfr && entry.oemManufacturers && entry.oemManufacturers.length > 0) {
      const matchesOem = entry.oemManufacturers.some((o) => mfr.includes(o.toLowerCase()));
      if (!matchesOem) return false;
    }
    if (perm) {
      const hasPerm = entry.requiredPermissions?.some((p) => p.toLowerCase().includes(perm));
      if (!hasPerm) return false;
    }
    if (tag && !entry.tags.some((t) => t.toLowerCase() === tag)) return false;
    if (text) {
      const hay = `${entry.title} ${entry.summary} ${entry.details.join(' ')} ${entry.tags.join(' ')}`.toLowerCase();
      if (!hay.includes(text)) return false;
    }
    return true;
  });
}

export function getAndroidKnowledgeStats(): {
  version: string;
  total: number;
  verifiedDocsCount: number;
  unverifiedOemCount: number;
} {
  const verifiedDocsCount = ANDROID_KNOWLEDGE_ENTRIES.filter(
    (e) => e.confidence === 'verified_android_docs'
  ).length;
  return {
    version: ANDROID_KNOWLEDGE_VERSION,
    total: ANDROID_KNOWLEDGE_ENTRIES.length,
    verifiedDocsCount,
    unverifiedOemCount: ANDROID_KNOWLEDGE_ENTRIES.length - verifiedDocsCount,
  };
}
