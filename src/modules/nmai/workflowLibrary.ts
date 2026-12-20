/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Declarative Workflow Library
 *
 * Versioned, offline workflow templates defining preconditions, required
 * capabilities/permissions, typed native command steps, expected results,
 * verification requirements, failure conditions, and known limitations.
 *
 * STAGE 1 STRICT BOUNDARY:
 *   - Declarative templates and read-only precondition checking ONLY.
 *   - ZERO execution logic. ZERO verification execution. ZERO error recovery.
 *   - All step definitions reference the existing typed `NativeCommandName`
 *     union so future stages never bypass the native command layer.
 */

import {
  NMAI_SCHEMA_VERSION,
  type AppCapabilityEntry,
  type DeviceCapabilityProfile,
  type WorkflowAccessibilityMode,
  type WorkflowCategory,
  type WorkflowPrecondition,
  type WorkflowPreconditionReport,
  type WorkflowTemplate,
} from './nmaiTypes.ts';

export const WORKFLOW_LIBRARY_VERSION = '1.0.0' as const;

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  {
    id: 'wf-launch-app-verify',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    name: 'Launch Installed App and Verify Foreground',
    description:
      'Launches an installed Android app via PackageManager launcher intent and optionally confirms foreground package when AccessibilityService is enabled.',
    category: 'app_launch',
    riskLevel: 'low',
    offlineSupported: true,
    requiresUserApproval: false,
    accessibilityMode: 'optional',
    minAndroidSdk: 26,
    maxAndroidSdk: null,
    preconditions: [
      {
        id: 'pc-native-apk',
        description: 'Must run inside the native Android APK shell.',
        kind: 'native_apk',
      },
      {
        id: 'pc-target-installed',
        description: 'Target app package must be confirmed installed on device.',
        kind: 'app_installed',
      },
    ],
    requiredCapabilities: ['apps.launch_package', 'apps.launch_name'],
    requiredPermissions: [],
    steps: [
      {
        id: 'step-launch',
        order: 1,
        label: 'Dispatch launcher intent for target package',
        nativeCommand: 'apps.launch_package',
        requiredToolId: 'app.launch',
        requiredParams: ['packageName'],
        optionalParams: ['appName'],
        requiresUserApproval: false,
        notes: 'Uses typed native command layer; never bypasses NexusNativeBridge.',
      },
      {
        id: 'step-verify-foreground',
        order: 2,
        label: 'Read foreground package context (optional if Accessibility is enabled)',
        nativeCommand: 'accessibility.foreground_context',
        requiredToolId: 'verify.outcome',
        requiredParams: [],
        requiresUserApproval: false,
        notes: 'Skipped gracefully when AccessibilityService is disabled; report launch dispatch only.',
      },
    ],
    expectedResult:
      'Target app launcher intent dispatches cleanly and foreground package matches when observable.',
    verificationRequirements: [
      {
        id: 'vr-fg-match',
        predicate: 'foreground_package_matches',
        description: 'Foreground package name matches the requested package when Accessibility is active.',
        requiredForSuccess: false,
      },
    ],
    failureConditions: [
      {
        code: 'APP_NOT_INSTALLED',
        description: 'Target package has no launcher activity or is not installed.',
        stopWithoutRetry: true,
      },
      {
        code: 'BAL_BLOCKED',
        description: 'Background Activity Launch restriction prevented opening the target app.',
        stopWithoutRetry: true,
      },
    ],
    knownLimitations: [
      'API 30+ package visibility requires <queries> declarations or QUERY_ALL_PACKAGES.',
      'Without AccessibilityService, NEXUS can confirm intent dispatch but cannot independently verify foreground state.',
    ],
  },
  {
    id: 'wf-open-deep-link',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    name: 'Open Verified App Deep Link',
    description:
      'Opens an allowlisted, registry-verified URI template (e.g., spotify:search:, roblox://placeId=, geo:, https:) using ACTION_VIEW.',
    category: 'deep_link',
    riskLevel: 'low',
    offlineSupported: true,
    requiresUserApproval: false,
    accessibilityMode: 'optional',
    minAndroidSdk: 26,
    maxAndroidSdk: null,
    preconditions: [
      {
        id: 'pc-native-apk',
        description: 'Must run inside the native Android APK shell.',
        kind: 'native_apk',
      },
      {
        id: 'pc-deep-link-supported',
        description: 'Target app must explicitly declare deep_link capability as supported.',
        kind: 'deep_link_supported',
      },
    ],
    requiredCapabilities: ['apps.open_deep_link'],
    requiredPermissions: [],
    steps: [
      {
        id: 'step-dispatch-uri',
        order: 1,
        label: 'Open allowlisted deep-link URI through typed native command layer',
        nativeCommand: 'apps.open_deep_link',
        requiredToolId: 'app.launch',
        requiredParams: ['url'],
        optionalParams: ['packageName'],
        requiresUserApproval: false,
        notes: 'Block unsafe schemes (file://, content://, javascript:) before dispatch.',
      },
      {
        id: 'step-check-handler',
        order: 2,
        label: 'Observe foreground context when AccessibilityService is enabled',
        nativeCommand: 'accessibility.foreground_context',
        requiredToolId: 'verify.outcome',
        requiredParams: [],
        requiresUserApproval: false,
      },
    ],
    expectedResult:
      'A valid Android handler resolves and opens the allowlisted URI without throwing ActivityNotFoundException.',
    verificationRequirements: [
      {
        id: 'vr-intent-resolved',
        predicate: 'intent_handler_resolved',
        description: 'OS confirmed a matching activity resolved the deep-link URI.',
        requiredForSuccess: true,
      },
      {
        id: 'vr-fg-optional',
        predicate: 'foreground_package_matches',
        description: 'Foreground package matches expected handler when Accessibility is enabled.',
        requiredForSuccess: false,
      },
    ],
    failureConditions: [
      {
        code: 'UNSAFE_URI_SCHEME',
        description: 'URI scheme is not on the approved allowlist.',
        stopWithoutRetry: true,
      },
      {
        code: 'NO_ACTIVITY_HANDLER',
        description: 'No installed app can handle the requested deep-link URI.',
        stopWithoutRetry: true,
      },
    ],
    knownLimitations: [
      'Deep-link support varies by app version and cannot be assumed from launchability alone.',
      'Opening a search URI does not guarantee automatic media playback or result selection.',
    ],
  },
  {
    id: 'wf-adjust-hardware-setting',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    name: 'Adjust Device Hardware Setting with Readback',
    description:
      'Changes flashlight torch, media volume, or global screen brightness via typed hardware commands and verifies via direct OS readback.',
    category: 'hardware_control',
    riskLevel: 'low',
    offlineSupported: true,
    requiresUserApproval: false,
    accessibilityMode: 'none',
    minAndroidSdk: 26,
    maxAndroidSdk: null,
    preconditions: [
      {
        id: 'pc-native-apk',
        description: 'Must run inside the native Android APK shell.',
        kind: 'native_apk',
      },
      {
        id: 'pc-hw-supported',
        description: 'Device must expose the requested hardware capability (e.g., camera flash for torch).',
        kind: 'hardware_supported',
      },
      {
        id: 'pc-write-settings',
        description: 'Global screen brightness changes require WRITE_SETTINGS special app access.',
        kind: 'permission_granted',
        target: 'android.permission.WRITE_SETTINGS',
      },
    ],
    requiredCapabilities: ['device.set_torch', 'device.set_volume', 'device.set_brightness'],
    requiredPermissions: ['android.permission.WRITE_SETTINGS'],
    steps: [
      {
        id: 'step-set-torch',
        order: 1,
        label: 'Set flashlight torch state (when targeting torch)',
        nativeCommand: 'device.set_torch',
        requiredToolId: 'device.torch',
        requiredParams: ['enabled'],
        requiresUserApproval: false,
      },
      {
        id: 'step-set-volume',
        order: 2,
        label: 'Set media volume percentage (when targeting volume)',
        nativeCommand: 'device.set_volume',
        requiredToolId: 'device.volume',
        requiredParams: ['percent'],
        requiresUserApproval: false,
      },
      {
        id: 'step-set-brightness',
        order: 3,
        label: 'Set global screen brightness percentage (when targeting brightness)',
        nativeCommand: 'device.set_brightness',
        requiredToolId: 'device.brightness',
        requiredParams: ['percent'],
        requiresUserApproval: false,
        notes: 'Requires WRITE_SETTINGS granted by the user.',
      },
      {
        id: 'step-readback-diagnostics',
        order: 4,
        label: 'Read back hardware telemetry state for verification',
        nativeCommand: 'device.diagnostics',
        requiredToolId: 'verify.outcome',
        requiredParams: [],
        requiresUserApproval: false,
      },
    ],
    expectedResult:
      'Hardware setting matches the requested state/range according to OS readback.',
    verificationRequirements: [
      {
        id: 'vr-torch',
        predicate: 'torch_state_readback',
        description: 'Torch state matches requested boolean value when torch was changed.',
        requiredForSuccess: false,
      },
      {
        id: 'vr-volume',
        predicate: 'volume_range_readback',
        description: 'AudioManager stream volume readback falls within tolerance of target.',
        requiredForSuccess: false,
      },
      {
        id: 'vr-brightness',
        predicate: 'brightness_range_readback',
        description: 'System brightness readback falls within tolerance of target.',
        requiredForSuccess: false,
      },
    ],
    failureConditions: [
      {
        code: 'PERMISSION_DENIED',
        description: 'WRITE_SETTINGS is not granted for brightness adjustments.',
        stopWithoutRetry: true,
      },
      {
        code: 'HARDWARE_UNAVAILABLE',
        description: 'Requested hardware feature (e.g., camera flash) is absent or busy.',
        stopWithoutRetry: true,
      },
      {
        code: 'VERIFICATION_MISMATCH',
        description: 'OS readback did not match the requested state (e.g., DND or volume cap).',
        stopWithoutRetry: false,
      },
    ],
    knownLimitations: [
      'Do Not Disturb, OEM volume limits, or camera occupancy can override requested changes.',
      'WRITE_SETTINGS cannot be requested via standard runtime dialog and requires user settings navigation.',
    ],
  },
  {
    id: 'wf-prepare-message-draft',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    name: 'Prepare Communication Draft (User Sends Manually)',
    description:
      'Opens an SMS (sms:/smsto:) or email (mailto:) composer pre-filled with recipient and draft content. Never sends messages silently.',
    category: 'communication_draft',
    riskLevel: 'high',
    offlineSupported: true,
    requiresUserApproval: true,
    accessibilityMode: 'none',
    minAndroidSdk: 26,
    maxAndroidSdk: null,
    preconditions: [
      {
        id: 'pc-native-apk',
        description: 'Must run inside the native Android APK shell.',
        kind: 'native_apk',
      },
      {
        id: 'pc-user-confirmation',
        description: 'Explicit user confirmation is required before opening a pre-filled communication draft.',
        kind: 'user_confirmation',
      },
    ],
    requiredCapabilities: ['apps.open_deep_link'],
    requiredPermissions: [],
    steps: [
      {
        id: 'step-open-draft',
        order: 1,
        label: 'Open allowlisted mailto:/sms: draft composer',
        nativeCommand: 'apps.open_deep_link',
        requiredToolId: 'app.launch',
        requiredParams: ['url'],
        requiresUserApproval: true,
        notes: 'Uses ACTION_SENDTO draft intent only; final send remains strictly user-initiated.',
      },
    ],
    expectedResult:
      'System SMS or email composer opens with draft fields populated for explicit user review and send.',
    verificationRequirements: [
      {
        id: 'vr-draft-opened',
        predicate: 'draft_composer_opened',
        description: 'OS confirmed a composer activity handled the draft intent.',
        requiredForSuccess: true,
      },
    ],
    failureConditions: [
      {
        code: 'APPROVAL_REQUIRED',
        description: 'User did not confirm opening the communication draft.',
        stopWithoutRetry: true,
      },
      {
        code: 'NO_ACTIVITY_HANDLER',
        description: 'No SMS or email app is installed to handle the draft scheme.',
        stopWithoutRetry: true,
      },
    ],
    knownLimitations: [
      'NEXUS cannot guarantee third-party email/SMS apps preserve every optional query parameter.',
      'Silent background sending is intentionally unsupported.',
    ],
  },
  {
    id: 'wf-selector-accessibility-action',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    name: 'Optional Selector-Based Accessibility UI Action',
    description:
      'Performs a guarded, selector-based UI inspection/action using AccessibilityService with viewId -> contentDescription -> text fallback ordering and strict password-field guards.',
    category: 'accessibility_ui',
    riskLevel: 'high',
    offlineSupported: true,
    requiresUserApproval: true,
    accessibilityMode: 'required',
    minAndroidSdk: 26,
    maxAndroidSdk: null,
    preconditions: [
      {
        id: 'pc-native-apk',
        description: 'Must run inside the native Android APK shell.',
        kind: 'native_apk',
      },
      {
        id: 'pc-a11y-enabled',
        description: 'User must manually enable NEXUS AccessibilityService in Android Settings.',
        kind: 'accessibility_enabled',
      },
      {
        id: 'pc-user-confirmation',
        description: 'Explicit user confirmation is required before mutating third-party app UI.',
        kind: 'user_confirmation',
      },
    ],
    requiredCapabilities: [
      'accessibility.find_elements',
      'accessibility.click_id',
      'accessibility.type_text',
    ],
    requiredPermissions: ['android.permission.BIND_ACCESSIBILITY_SERVICE'],
    steps: [
      {
        id: 'step-find-target',
        order: 1,
        label: 'Locate target node using selector fallback order',
        nativeCommand: 'accessibility.find_elements',
        requiredToolId: 'screen.agent',
        requiredParams: ['query'],
        requiresUserApproval: false,
        selectorFallbackOrder: ['viewId', 'contentDescription', 'text'],
        notes: 'Must reject password nodes (isPassword=true) and never log sensitive input.',
      },
      {
        id: 'step-click-node',
        order: 2,
        label: 'Click resolved node by viewId (or approved fallback)',
        nativeCommand: 'accessibility.click_id',
        requiredToolId: 'screen.agent',
        requiredParams: ['viewId'],
        requiresUserApproval: true,
        selectorFallbackOrder: ['viewId', 'contentDescription', 'text'],
      },
      {
        id: 'step-type-text',
        order: 3,
        label: 'Optional: enter non-sensitive text into focused editable node',
        nativeCommand: 'accessibility.type_text',
        requiredToolId: 'screen.agent',
        requiredParams: ['text'],
        requiresUserApproval: true,
        notes: 'Skip when action is click-only; never target password/OTP/PIN fields.',
      },
      {
        id: 'step-verify-screen-state',
        order: 4,
        label: 'Inspect resulting screen dump to confirm state change',
        nativeCommand: 'accessibility.dump_screen',
        requiredToolId: 'verify.outcome',
        requiredParams: [],
        requiresUserApproval: false,
      },
    ],
    expectedResult:
      'Target UI element is located by semantic selector and post-action screen state reflects the expected change.',
    verificationRequirements: [
      {
        id: 'vr-node-present',
        predicate: 'node_text_or_id_present',
        description: 'Target selector existed prior to dispatch and was not a password node.',
        requiredForSuccess: true,
      },
      {
        id: 'vr-state-changed',
        predicate: 'screen_state_changed',
        description: 'Post-action screen snapshot changed as expected.',
        requiredForSuccess: true,
      },
    ],
    failureConditions: [
      {
        code: 'ACCESSIBILITY_DISABLED',
        description: 'AccessibilityService is disabled or unbound by OS/OEM cleanup.',
        stopWithoutRetry: true,
      },
      {
        code: 'FLAG_SECURE_PROTECTED',
        description: 'Active window blocks inspection via FLAG_SECURE.',
        stopWithoutRetry: true,
      },
      {
        code: 'PASSWORD_FIELD_BLOCKED',
        description: 'Target node is a password field; automation must abort immediately.',
        stopWithoutRetry: true,
      },
    ],
    knownLimitations: [
      'Custom canvas/game surfaces and some WebViews expose incomplete node trees.',
      'OEM skins (including ColorOS) may unbind AccessibilityService after aggressive cleanup.',
      'Selector IDs may change without notice after third-party app updates.',
    ],
  },
  {
    id: 'wf-notification-triage-summary',
    schemaVersion: NMAI_SCHEMA_VERSION,
    version: '1.0.0',
    name: 'Read-Only Redacted Notification Triage Summary',
    description:
      'Reads active notifications through NotificationListenerService in redacted summary form only. Does not store raw OTPs, PINs, or full private message bodies.',
    category: 'notification_triage',
    riskLevel: 'medium',
    offlineSupported: true,
    requiresUserApproval: false,
    accessibilityMode: 'none',
    minAndroidSdk: 26,
    maxAndroidSdk: null,
    preconditions: [
      {
        id: 'pc-native-apk',
        description: 'Must run inside the native Android APK shell.',
        kind: 'native_apk',
      },
      {
        id: 'pc-notif-listener',
        description: 'User must enable Notification Access for NEXUS in Android Settings.',
        kind: 'notification_listener_enabled',
      },
    ],
    requiredCapabilities: ['notifications.summary'],
    requiredPermissions: ['android.permission.BIND_NOTIFICATION_LISTENER_SERVICE'],
    steps: [
      {
        id: 'step-fetch-summary',
        order: 1,
        label: 'Retrieve redacted notification summary',
        nativeCommand: 'notifications.summary',
        requiredParams: [],
        requiresUserApproval: false,
        notes: 'Redacts sensitive tokens (OTPs, PINs, passwords) locally on device.',
      },
    ],
    expectedResult:
      'Returns a privacy-redacted count/category summary of currently active notifications.',
    verificationRequirements: [
      {
        id: 'vr-summary-returned',
        predicate: 'redacted_summary_non_empty',
        description: 'Summary payload returned cleanly without exposing raw secrets.',
        requiredForSuccess: false,
      },
    ],
    failureConditions: [
      {
        code: 'NOTIFICATION_ACCESS_DISABLED',
        description: 'NotificationListenerService is not enabled or currently disconnected.',
        stopWithoutRetry: true,
      },
    ],
    knownLimitations: [
      'Only notifications currently posted while the listener service is connected are visible.',
      'Cannot access historical dismissed notifications or another app’s internal inbox.',
    ],
  },
];

export interface WorkflowFilter {
  category?: WorkflowCategory;
  accessibilityMode?: WorkflowAccessibilityMode;
  offlineOnly?: boolean;
  sdkInt?: number | null;
}

export function listWorkflowTemplates(filter?: WorkflowFilter): WorkflowTemplate[] {
  if (!filter) return [...WORKFLOW_TEMPLATES];
  return WORKFLOW_TEMPLATES.filter((wf) => {
    if (filter.category && wf.category !== filter.category) return false;
    if (filter.accessibilityMode && wf.accessibilityMode !== filter.accessibilityMode) return false;
    if (filter.offlineOnly && !wf.offlineSupported) return false;
    if (typeof filter.sdkInt === 'number' && Number.isFinite(filter.sdkInt)) {
      if (filter.sdkInt < wf.minAndroidSdk) return false;
      if (wf.maxAndroidSdk !== null && filter.sdkInt > wf.maxAndroidSdk) return false;
    }
    return true;
  });
}

export function getWorkflowTemplate(
  id: string,
  version?: string
): WorkflowTemplate | undefined {
  return WORKFLOW_TEMPLATES.find((wf) => {
    if (wf.id !== id) return false;
    if (version !== undefined && wf.version !== version) return false;
    return true;
  });
}

/**
 * Pure, read-only precondition checker. Does NOT execute any workflow step,
 * request any permission, or trigger any UI prompt.
 */
export function checkWorkflowPreconditions(
  template: WorkflowTemplate,
  profile: DeviceCapabilityProfile,
  appEntry?: AppCapabilityEntry
): WorkflowPreconditionReport {
  const unmetPreconditions: WorkflowPreconditionReport['unmetPreconditions'] = [];
  let requiresUserConfirmation = template.requiresUserApproval;

  const pushIssue = (
    precondition: WorkflowPrecondition,
    status: 'unmet' | 'unknown',
    reason: string
  ) => {
    unmetPreconditions.push({ precondition, status, reason });
  };

  for (const pc of template.preconditions) {
    switch (pc.kind) {
      case 'native_apk':
        if (profile.platform !== 'android-apk') {
          pushIssue(pc, 'unmet', 'Current runtime is web-pwa; native Android APK is required.');
        }
        break;

      case 'app_installed':
        if (!appEntry) {
          pushIssue(pc, 'unknown', 'No app entry provided to verify installation status.');
        } else if (appEntry.installed === false) {
          pushIssue(pc, 'unmet', `${appEntry.displayName} is not installed on this device.`);
        } else if (appEntry.installed === 'unknown') {
          pushIssue(
            pc,
            'unknown',
            `Installation status of ${appEntry.displayName} has not been verified.`
          );
        }
        break;

      case 'deep_link_supported':
        if (!appEntry) {
          pushIssue(pc, 'unknown', 'No app entry provided to verify deep-link capability.');
        } else if (appEntry.capabilities.deep_link === 'unsupported') {
          pushIssue(pc, 'unmet', `${appEntry.displayName} does not support verified deep links.`);
        } else if (appEntry.capabilities.deep_link === 'unknown') {
          pushIssue(
            pc,
            'unknown',
            `Deep-link support for ${appEntry.displayName} is unverified.`
          );
        }
        break;

      case 'permission_granted': {
        const target = pc.target?.toLowerCase() ?? '';
        if (!target) {
          pushIssue(pc, 'unknown', 'Permission precondition is missing a target permission name.');
          break;
        }
        if (target.includes('write_settings')) {
          const state = profile.optionalServices.writeSettingsGranted;
          if (state === false) {
            pushIssue(pc, 'unmet', `${pc.target} is not granted.`);
          } else if (state === 'unknown') {
            pushIssue(pc, 'unknown', `${pc.target} status is unknown.`);
          }
          break;
        }
        const matched = profile.permissions.find((p) => p.name.toLowerCase() === target);
        if (!matched || matched.status === 'UNKNOWN') {
          pushIssue(pc, 'unknown', `${pc.target} status is unknown.`);
        } else if (matched.status !== 'GRANTED') {
          pushIssue(pc, 'unmet', `${pc.target} status is ${matched.status}.`);
        }
        break;
      }

      case 'accessibility_enabled': {
        const state = profile.optionalServices.accessibilityEnabled;
        if (state === false) {
          pushIssue(pc, 'unmet', 'AccessibilityService is disabled by user/OS.');
        } else if (state === 'unknown') {
          pushIssue(pc, 'unknown', 'AccessibilityService state is unknown.');
        }
        break;
      }

      case 'notification_listener_enabled': {
        const state = profile.optionalServices.notificationListenerEnabled;
        if (state === false) {
          pushIssue(pc, 'unmet', 'NotificationListenerService is disabled.');
        } else if (state === 'unknown') {
          pushIssue(pc, 'unknown', 'NotificationListenerService state is unknown.');
        }
        break;
      }

      case 'user_confirmation':
        requiresUserConfirmation = true;
        break;

      case 'hardware_supported':
        if (profile.platform !== 'android-apk') {
          pushIssue(pc, 'unmet', 'Hardware capability verification requires native Android APK.');
        }
        break;
    }
  }

  return {
    workflowId: template.id,
    workflowVersion: template.version,
    satisfied: unmetPreconditions.length === 0,
    unmetPreconditions,
    requiresUserConfirmation,
  };
}
