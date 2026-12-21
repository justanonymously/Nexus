/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 3
 * Unified Native Action Registry & Standardized Action Contracts
 *
 * Single canonical source of truth for all native Android actions, legacy
 * command aliases (e.g. `camera.flash` -> `device.torch.set`), argument schemas
 * & validation rules, capability/permission requirements, approval & safety flags,
 * timeout/cancellation metadata, verification requirements, and standardized
 * execution result contracts.
 */

import type { NativeCommandName } from '../native/nativeCommandLayer.ts';
import type {
  VerificationEvidence,
  VerificationOutcomeState,
  VerificationPredicateSpec,
} from './verificationEngine.ts';
import type { NmaiStructuredError, RetryInfo } from './errorRecovery.ts';

export type UnifiedActionCategory =
  | 'device'
  | 'accessibility'
  | 'notifications'
  | 'apps'
  | 'background'
  | 'voice'
  | 'vision';

export type ExecutionEnvironment = 'android-apk' | 'hybrid' | 'web-pwa';

export type UnifiedExecutionStatus =
  | 'completed'
  | 'failed'
  | 'unconfirmed'
  | 'cancelled'
  | 'blocked';

export type ArgumentType = 'string' | 'number' | 'boolean' | 'object' | 'array';

export interface ActionArgumentSpec {
  name: string;
  type: ArgumentType;
  required?: boolean;
  nonEmpty?: boolean;
  min?: number;
  max?: number;
  enumValues?: readonly (string | number | boolean)[];
  safeUri?: boolean;
  description: string;
}

export interface ActionVerificationRequirement {
  predicateKind: VerificationPredicateSpec['kind'] | 'readback_snapshot' | 'none';
  requiredForVerified: boolean;
  note: string;
}

export interface UnifiedActionDefinition {
  canonicalActionId: string;
  legacyCommand: NativeCommandName;
  legacyAliases: readonly NativeCommandName[];
  category: UnifiedActionCategory;
  label: string;
  environment: ExecutionEnvironment;
  /** Primary capability descriptor ID from discoverNativeCapabilities(), if mapped. */
  capabilityId: string | null;
  requiredCapabilities: readonly string[];
  requiredPermissions: readonly string[];
  requiresApproval: boolean;
  destructive: boolean;
  retryable: boolean;
  defaultTimeoutMs: number;
  cancellable: boolean;
  verificationRequirement: ActionVerificationRequirement;
  argsSpec: readonly ActionArgumentSpec[];
}

export interface UnifiedActionValidationResult {
  valid: boolean;
  errors: string[];
  errorMessage: string | null;
}

export interface UnifiedActionTimestamps {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}

export interface UnifiedActionExecutionResult<T = Record<string, unknown>> {
  /** Original action or legacy command ID supplied by the caller. */
  actionId: string;
  /** Canonical NMAI action ID resolved from the unified registry. */
  canonicalActionId: string | null;
  requestId: string;
  arguments: Record<string, unknown>;
  executionStatus: UnifiedExecutionStatus;
  /** Preserves Stage 2's 5-state truthful verification taxonomy. */
  verificationStatus: VerificationOutcomeState;
  /** Strictly true if and only if verificationStatus === 'verified'. */
  verified: boolean;
  evidence: VerificationEvidence | null;
  data?: T;
  error: NmaiStructuredError | null;
  retryInfo: RetryInfo;
  timestamps: UnifiedActionTimestamps;
}

const BLOCKED_URI_SCHEMES = /^(javascript|data|file|content):/i;

export const UNIFIED_ACTION_DEFINITIONS: readonly UnifiedActionDefinition[] = [
  // ---- Device ----
  {
    canonicalActionId: 'device.diagnostics.read',
    legacyCommand: 'device.diagnostics',
    legacyAliases: ['device.diagnostics'],
    category: 'device',
    label: 'Read Device Diagnostics',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['device.telemetry'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 5000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires non-empty live diagnostics report from native bridge.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'device.battery.read',
    legacyCommand: 'device.battery',
    legacyAliases: ['device.battery'],
    category: 'device',
    label: 'Read Battery Telemetry',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['device.telemetry'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 4000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires battery telemetry payload from Android BatteryManager.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'device.connectivity.read',
    legacyCommand: 'device.connectivity',
    legacyAliases: ['device.connectivity'],
    category: 'device',
    label: 'Read Connectivity State',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['device.telemetry'],
    requiredPermissions: ['ACCESS_NETWORK_STATE'],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 4000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires connectivity snapshot from ConnectivityManager.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'device.torch.set',
    legacyCommand: 'device.set_torch',
    legacyAliases: ['device.set_torch', 'camera.flash'],
    category: 'device',
    label: 'Set Flashlight Torch State',
    environment: 'android-apk',
    capabilityId: 'device.torch',
    requiredCapabilities: ['device.torch'],
    requiredPermissions: ['CAMERA'],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 4000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'torch_state',
      requiredForVerified: true,
      note: 'Verify actual torch state via CameraManager callback/readback.',
    },
    argsSpec: [
      { name: 'enabled', type: 'boolean', required: false, description: 'Target torch state; toggles when omitted.' },
    ],
  },
  {
    canonicalActionId: 'device.volume.set',
    legacyCommand: 'device.set_volume',
    legacyAliases: ['device.set_volume'],
    category: 'device',
    label: 'Set Audio Stream Volume',
    environment: 'android-apk',
    capabilityId: 'device.volume',
    requiredCapabilities: ['device.volume'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 4000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'volume_range',
      requiredForVerified: true,
      note: 'Verify observed AudioManager stream percent matches expected range.',
    },
    argsSpec: [
      { name: 'stream', type: 'string', required: false, enumValues: ['media', 'ring', 'alarm', 'notification', 'call'], description: 'Audio stream name.' },
      { name: 'percent', type: 'number', required: false, min: 0, max: 100, description: 'Absolute volume percentage (0..100).' },
      { name: 'delta', type: 'number', required: false, min: -100, max: 100, description: 'Relative volume step delta.' },
    ],
  },
  {
    canonicalActionId: 'device.mute.set',
    legacyCommand: 'device.set_mute',
    legacyAliases: ['device.set_mute'],
    category: 'device',
    label: 'Set Audio Mute State',
    environment: 'android-apk',
    capabilityId: 'device.volume',
    requiredCapabilities: ['device.volume'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 4000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'volume_range',
      requiredForVerified: true,
      note: 'Verify mute/unmute state readback from AudioManager.',
    },
    argsSpec: [
      { name: 'muted', type: 'boolean', required: false, description: 'Target mute state.' },
    ],
  },
  {
    canonicalActionId: 'device.brightness.set',
    legacyCommand: 'device.set_brightness',
    legacyAliases: ['device.set_brightness'],
    category: 'device',
    label: 'Set Screen Brightness',
    environment: 'android-apk',
    capabilityId: 'device.brightness',
    requiredCapabilities: ['device.brightness'],
    requiredPermissions: ['WRITE_SETTINGS'],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 4000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'brightness_range',
      requiredForVerified: true,
      note: 'Verify observed system brightness percent matches target range.',
    },
    argsSpec: [
      { name: 'percent', type: 'number', required: true, min: 1, max: 100, description: 'Brightness percent (1..100).' },
    ],
  },
  {
    canonicalActionId: 'device.settings.open',
    legacyCommand: 'device.open_settings',
    legacyAliases: ['device.open_settings'],
    category: 'device',
    label: 'Open Android Settings Screen',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['apps.integration'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 5000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'foreground_package',
      requiredForVerified: false,
      note: 'Settings intent dispatch is reported as dispatched until foreground arrival is confirmed.',
    },
    argsSpec: [
      { name: 'screen', type: 'string', required: false, nonEmpty: true, description: 'Settings screen key (wifi, bluetooth, accessibility, etc.).' },
    ],
  },

  // ---- Accessibility ----
  {
    canonicalActionId: 'accessibility.status.read',
    legacyCommand: 'accessibility.status',
    legacyAliases: ['accessibility.status'],
    category: 'accessibility',
    label: 'Read Accessibility Service Status',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 4000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires explicit enabled/connected status object.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'accessibility.screen.dump',
    legacyCommand: 'accessibility.dump_screen',
    legacyAliases: ['accessibility.dump_screen'],
    category: 'accessibility',
    label: 'Dump Active Screen Hierarchy',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'screen_state_changed',
      requiredForVerified: true,
      note: 'Requires live Accessibility node tree snapshot.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'accessibility.foreground.read',
    legacyCommand: 'accessibility.foreground_context',
    legacyAliases: ['accessibility.foreground_context'],
    category: 'accessibility',
    label: 'Read Foreground App Context',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 4000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'foreground_package',
      requiredForVerified: true,
      note: 'Requires active foreground package metadata.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'accessibility.elements.find',
    legacyCommand: 'accessibility.find_elements',
    legacyAliases: ['accessibility.find_elements'],
    category: 'accessibility',
    label: 'Find Screen UI Elements',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 5000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'visible_node_text',
      requiredForVerified: true,
      note: 'Reports matched Accessibility node list from current window.',
    },
    argsSpec: [
      { name: 'query', type: 'string', required: false, description: 'Search text or label query.' },
    ],
  },
  {
    canonicalActionId: 'accessibility.element.click_text',
    legacyCommand: 'accessibility.click_text',
    legacyAliases: ['accessibility.click_text'],
    category: 'accessibility',
    label: 'Click Element by Text',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: true,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'screen_state_changed',
      requiredForVerified: true,
      note: 'Verify screen state changed after click; never trust dispatch boolean alone.',
    },
    argsSpec: [
      { name: 'query', type: 'string', required: true, nonEmpty: true, description: 'Target element visible text.' },
    ],
  },
  {
    canonicalActionId: 'accessibility.element.click_id',
    legacyCommand: 'accessibility.click_id',
    legacyAliases: ['accessibility.click_id'],
    category: 'accessibility',
    label: 'Click Element by View ID',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: true,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'screen_state_changed',
      requiredForVerified: true,
      note: 'Verify screen state changed after view ID click.',
    },
    argsSpec: [
      { name: 'viewId', type: 'string', required: true, nonEmpty: true, description: 'Target Android resource view ID.' },
    ],
  },
  {
    canonicalActionId: 'accessibility.element.click_at',
    legacyCommand: 'accessibility.click_at',
    legacyAliases: ['accessibility.click_at'],
    category: 'accessibility',
    label: 'Click Element by Screen Coordinates',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: true,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'screen_state_changed',
      requiredForVerified: true,
      note: 'Verify screen state changed after coordinate click; never trust dispatch boolean alone.',
    },
    argsSpec: [
      { name: 'x', type: 'number', required: true, min: 0, description: 'X screen coordinate in pixels.' },
      { name: 'y', type: 'number', required: true, min: 0, description: 'Y screen coordinate in pixels.' },
    ],
  },
  {
    canonicalActionId: 'accessibility.text.type',
    legacyCommand: 'accessibility.type_text',
    legacyAliases: ['accessibility.type_text'],
    category: 'accessibility',
    label: 'Type Text into Focused Field',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: true,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'editable_text_readback',
      requiredForVerified: true,
      note: 'Verify typed text via AccessibilityNodeInfo readback.',
    },
    argsSpec: [
      { name: 'text', type: 'string', required: true, description: 'Text to input into editable node.' },
    ],
  },
  {
    canonicalActionId: 'accessibility.screen.scroll',
    legacyCommand: 'accessibility.scroll',
    legacyAliases: ['accessibility.scroll'],
    category: 'accessibility',
    label: 'Scroll Active Screen',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: true,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'screen_state_changed',
      requiredForVerified: true,
      note: 'Verify screen hash or visible nodes changed after scroll.',
    },
    argsSpec: [
      { name: 'direction', type: 'string', required: false, enumValues: ['up', 'down', 'left', 'right', 'forward', 'backward'], description: 'Scroll direction.' },
    ],
  },
  {
    canonicalActionId: 'accessibility.global_action.perform',
    legacyCommand: 'accessibility.global_action',
    legacyAliases: ['accessibility.global_action'],
    category: 'accessibility',
    label: 'Perform Accessibility Global Action',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: true,
    destructive: true,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'screen_state_changed',
      requiredForVerified: true,
      note: 'Verify window/package change after global navigation action.',
    },
    argsSpec: [
      { name: 'action', type: 'string', required: false, nonEmpty: true, description: 'Global action name (back, home, recents, notifications, etc.).' },
    ],
  },

  // ---- Notifications ----
  {
    canonicalActionId: 'notifications.summary.read',
    legacyCommand: 'notifications.summary',
    legacyAliases: ['notifications.summary'],
    category: 'notifications',
    label: 'Read Notification Summary',
    environment: 'android-apk',
    capabilityId: 'notifications.listener',
    requiredCapabilities: ['notifications.listener'],
    requiredPermissions: ['BIND_NOTIFICATION_LISTENER_SERVICE'],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 4000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires NotificationListenerService connected summary payload.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'notifications.list.read',
    legacyCommand: 'notifications.list',
    legacyAliases: ['notifications.list'],
    category: 'notifications',
    label: 'List Active Notifications',
    environment: 'android-apk',
    capabilityId: 'notifications.listener',
    requiredCapabilities: ['notifications.listener'],
    requiredPermissions: ['BIND_NOTIFICATION_LISTENER_SERVICE'],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 5000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires redacted notification array from NotificationListenerService.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'notifications.dismiss',
    legacyCommand: 'notifications.dismiss',
    legacyAliases: ['notifications.dismiss'],
    category: 'notifications',
    label: 'Dismiss Notification by Key',
    environment: 'android-apk',
    capabilityId: 'notifications.listener',
    requiredCapabilities: ['notifications.listener'],
    requiredPermissions: ['BIND_NOTIFICATION_LISTENER_SERVICE'],
    requiresApproval: true,
    destructive: true,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'notification_removed',
      requiredForVerified: true,
      note: 'Confirm target notification key is absent from activeNotifications after dismissal.',
    },
    argsSpec: [
      { name: 'key', type: 'string', required: true, nonEmpty: true, description: 'Active notification key.' },
    ],
  },
  {
    canonicalActionId: 'notifications.action.trigger',
    legacyCommand: 'notifications.trigger_action',
    legacyAliases: ['notifications.trigger_action'],
    category: 'notifications',
    label: 'Trigger Notification Action',
    environment: 'android-apk',
    capabilityId: 'notifications.listener',
    requiredCapabilities: ['notifications.listener'],
    requiredPermissions: ['BIND_NOTIFICATION_LISTENER_SERVICE'],
    requiresApproval: true,
    destructive: true,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'screen_state_changed',
      requiredForVerified: false,
      note: 'PendingIntent dispatch cannot guarantee target app internal action completion.',
    },
    argsSpec: [
      { name: 'key', type: 'string', required: true, nonEmpty: true, description: 'Active notification key.' },
      { name: 'actionIndex', type: 'number', required: false, min: 0, max: 20, description: 'Zero-based action button index.' },
    ],
  },

  // ---- Apps ----
  {
    canonicalActionId: 'apps.list.read',
    legacyCommand: 'apps.list',
    legacyAliases: ['apps.list'],
    category: 'apps',
    label: 'List Installed Apps',
    environment: 'android-apk',
    capabilityId: 'apps.integration',
    requiredCapabilities: ['apps.integration'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires array of launchable installed packages.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'apps.launch.package',
    legacyCommand: 'apps.launch_package',
    legacyAliases: ['apps.launch_package'],
    category: 'apps',
    label: 'Launch App by Package Name',
    environment: 'android-apk',
    capabilityId: 'apps.integration',
    requiredCapabilities: ['apps.integration'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'foreground_package',
      requiredForVerified: true,
      note: 'Confirm target package reached foreground when Accessibility verification is available.',
    },
    argsSpec: [
      { name: 'packageName', type: 'string', required: true, nonEmpty: true, description: 'Android package name.' },
    ],
  },
  {
    canonicalActionId: 'apps.launch.name',
    legacyCommand: 'apps.launch_name',
    legacyAliases: ['apps.launch_name'],
    category: 'apps',
    label: 'Launch App by Display Name',
    environment: 'android-apk',
    capabilityId: 'apps.integration',
    requiredCapabilities: ['apps.integration'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'foreground_package',
      requiredForVerified: true,
      note: 'Confirm matched package reached foreground when Accessibility verification is available.',
    },
    argsSpec: [
      { name: 'query', type: 'string', required: true, nonEmpty: true, description: 'App name or alias query.' },
    ],
  },
  {
    canonicalActionId: 'apps.deeplink.open',
    legacyCommand: 'apps.open_deep_link',
    legacyAliases: ['apps.open_deep_link'],
    category: 'apps',
    label: 'Open Deep Link URI',
    environment: 'android-apk',
    capabilityId: 'apps.integration',
    requiredCapabilities: ['apps.integration'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'foreground_package',
      requiredForVerified: false,
      note: 'Reports dispatched until target activity foreground arrival is verified.',
    },
    argsSpec: [
      { name: 'url', type: 'string', required: true, nonEmpty: true, safeUri: true, description: 'Target URI with safe scheme.' },
    ],
  },

  // ---- Background Work ----
  {
    canonicalActionId: 'background.work.schedule',
    legacyCommand: 'background.schedule_work',
    legacyAliases: ['background.schedule_work'],
    category: 'background',
    label: 'Schedule Background WorkManager Task',
    environment: 'android-apk',
    capabilityId: 'background.workmanager',
    requiredCapabilities: ['background.workmanager'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires returned taskId and WorkManager ENQUEUED acknowledgement.',
    },
    argsSpec: [
      { name: 'taskType', type: 'string', required: false, nonEmpty: true, description: 'Work task category.' },
      { name: 'title', type: 'string', required: false, description: 'Human-readable task label.' },
      { name: 'delaySeconds', type: 'number', required: false, min: 0, max: 604800, description: 'Initial delay in seconds.' },
    ],
  },
  {
    canonicalActionId: 'background.work.cancel',
    legacyCommand: 'background.cancel_work',
    legacyAliases: ['background.cancel_work'],
    category: 'background',
    label: 'Cancel Background WorkManager Task',
    environment: 'android-apk',
    capabilityId: 'background.workmanager',
    requiredCapabilities: ['background.workmanager'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: true,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Verify cancellation status from WorkManager task ledger.',
    },
    argsSpec: [
      { name: 'taskId', type: 'string', required: true, nonEmpty: true, description: 'Scheduled WorkManager task ID.' },
    ],
  },
  {
    canonicalActionId: 'background.work.list',
    legacyCommand: 'background.list_work',
    legacyAliases: ['background.list_work'],
    category: 'background',
    label: 'List Background WorkManager Tasks',
    environment: 'android-apk',
    capabilityId: 'background.workmanager',
    requiredCapabilities: ['background.workmanager'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 5000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires task array from WorkManager ledger.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'background.battery_optimization.read',
    legacyCommand: 'background.battery_optimization_status',
    legacyAliases: ['background.battery_optimization_status'],
    category: 'background',
    label: 'Read Battery Optimization Status',
    environment: 'android-apk',
    capabilityId: 'background.workmanager',
    requiredCapabilities: ['background.workmanager'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 4000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires boolean ignoring-optimizations readback from PowerManager.',
    },
    argsSpec: [],
  },

  // ---- Voice ----
  {
    canonicalActionId: 'voice.capabilities.read',
    legacyCommand: 'voice.capabilities',
    legacyAliases: ['voice.capabilities'],
    category: 'voice',
    label: 'Read Voice Capabilities',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['voice.native'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 4000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires native SpeechRecognizer / TTS availability descriptor.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'voice.listening.start',
    legacyCommand: 'voice.start_listening',
    legacyAliases: ['voice.start_listening'],
    category: 'voice',
    label: 'Start Voice Listening',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['voice.native'],
    requiredPermissions: ['RECORD_AUDIO'],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'none',
      requiredForVerified: false,
      note: 'Async audio capture starts via voice_state events.',
    },
    argsSpec: [
      { name: 'language', type: 'string', required: false, description: 'BCP-47 language tag.' },
    ],
  },
  {
    canonicalActionId: 'voice.listening.stop',
    legacyCommand: 'voice.stop_listening',
    legacyAliases: ['voice.stop_listening'],
    category: 'voice',
    label: 'Stop Voice Listening',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['voice.native'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 4000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'none',
      requiredForVerified: false,
      note: 'Stop request acknowledged by SpeechRecognizer.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'voice.listening.cancel',
    legacyCommand: 'voice.cancel_listening',
    legacyAliases: ['voice.cancel_listening'],
    category: 'voice',
    label: 'Cancel Voice Listening',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['voice.native'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 4000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'none',
      requiredForVerified: false,
      note: 'Cancel request acknowledged by SpeechRecognizer.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'voice.tts.speak',
    legacyCommand: 'voice.speak',
    legacyAliases: ['voice.speak'],
    category: 'voice',
    label: 'Speak Text via Native TTS',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['voice.native'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'none',
      requiredForVerified: false,
      note: 'Speech synthesis playback completion is emitted via tts_state events.',
    },
    argsSpec: [
      { name: 'text', type: 'string', required: true, nonEmpty: true, description: 'Text to synthesize.' },
      { name: 'language', type: 'string', required: false, description: 'BCP-47 language tag.' },
    ],
  },
  {
    canonicalActionId: 'voice.tts.stop',
    legacyCommand: 'voice.stop_speaking',
    legacyAliases: ['voice.stop_speaking'],
    category: 'voice',
    label: 'Stop Native TTS Playback',
    environment: 'android-apk',
    capabilityId: null,
    requiredCapabilities: ['voice.native'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 4000,
    cancellable: false,
    verificationRequirement: {
      predicateKind: 'none',
      requiredForVerified: false,
      note: 'TTS stop request acknowledged by native synthesizer.',
    },
    argsSpec: [],
  },

  // ---- Vision ----
  {
    canonicalActionId: 'vision.capabilities.read',
    legacyCommand: 'vision.capabilities',
    legacyAliases: ['vision.capabilities'],
    category: 'vision',
    label: 'Read Vision Capabilities',
    environment: 'android-apk',
    capabilityId: 'vision.input',
    requiredCapabilities: ['vision.input'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 4000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires non-null vision capabilities descriptor.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'vision.image.pick',
    legacyCommand: 'vision.pick_image',
    legacyAliases: ['vision.pick_image'],
    category: 'vision',
    label: 'Launch Image Picker',
    environment: 'android-apk',
    capabilityId: 'vision.input',
    requiredCapabilities: ['vision.input'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'none',
      requiredForVerified: false,
      note: 'Launching picker only dispatches the Activity; user file selection is confirmed later.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'vision.document.pick',
    legacyCommand: 'vision.pick_document',
    legacyAliases: ['vision.pick_document'],
    category: 'vision',
    label: 'Launch Document Picker',
    environment: 'android-apk',
    capabilityId: 'vision.input',
    requiredCapabilities: ['vision.input'],
    requiredPermissions: [],
    requiresApproval: false,
    destructive: false,
    retryable: false,
    defaultTimeoutMs: 6000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'none',
      requiredForVerified: false,
      note: 'Launching picker only dispatches the Activity; user file selection is confirmed later.',
    },
    argsSpec: [],
  },
  {
    canonicalActionId: 'vision.screen_context.read',
    legacyCommand: 'vision.screen_context',
    legacyAliases: ['vision.screen_context'],
    category: 'vision',
    label: 'Read Protected Screen Context',
    environment: 'android-apk',
    capabilityId: 'accessibility.inspection',
    requiredCapabilities: ['accessibility.inspection'],
    requiredPermissions: ['BIND_ACCESSIBILITY_SERVICE'],
    requiresApproval: false,
    destructive: false,
    retryable: true,
    defaultTimeoutMs: 5000,
    cancellable: true,
    verificationRequirement: {
      predicateKind: 'readback_snapshot',
      requiredForVerified: true,
      note: 'Requires explicit protected screen context snapshot with ok !== false.',
    },
    argsSpec: [],
  },
];

const BY_CANONICAL_ID = new Map<string, UnifiedActionDefinition>();
const BY_ALIAS = new Map<string, UnifiedActionDefinition>();

for (const def of UNIFIED_ACTION_DEFINITIONS) {
  BY_CANONICAL_ID.set(def.canonicalActionId, def);
  BY_ALIAS.set(def.legacyCommand, def);
  for (const alias of def.legacyAliases) {
    BY_ALIAS.set(alias, def);
  }
}

export function listUnifiedActions(category?: UnifiedActionCategory): UnifiedActionDefinition[] {
  if (!category) return [...UNIFIED_ACTION_DEFINITIONS];
  return UNIFIED_ACTION_DEFINITIONS.filter((def) => def.category === category);
}

export function getUnifiedAction(canonicalActionId: string): UnifiedActionDefinition | null {
  return BY_CANONICAL_ID.get(canonicalActionId) ?? null;
}

/**
 * Resolves either a canonical action ID or a legacy NativeCommandName alias
 * (for example, `'camera.flash'` -> canonical `'device.torch.set'`).
 */
export function resolveUnifiedAction(actionOrLegacyId: string): UnifiedActionDefinition | null {
  return BY_CANONICAL_ID.get(actionOrLegacyId) ?? BY_ALIAS.get(actionOrLegacyId) ?? null;
}

export function isLegacyCommandAlias(actionOrLegacyId: string): boolean {
  const def = resolveUnifiedAction(actionOrLegacyId);
  if (!def) return false;
  return actionOrLegacyId !== def.canonicalActionId && def.legacyAliases.includes(actionOrLegacyId as NativeCommandName);
}

export function getActionCapabilityId(actionOrLegacyId: string): string | null {
  return resolveUnifiedAction(actionOrLegacyId)?.capabilityId ?? null;
}

export function requiresActionApproval(actionOrLegacyId: string): boolean {
  return resolveUnifiedAction(actionOrLegacyId)?.requiresApproval === true;
}

export function validateActionArguments(
  actionOrLegacyId: string | UnifiedActionDefinition,
  rawArgs?: Record<string, unknown>
): UnifiedActionValidationResult {
  const def =
    typeof actionOrLegacyId === 'string'
      ? resolveUnifiedAction(actionOrLegacyId)
      : actionOrLegacyId;

  if (!def) {
    return {
      valid: false,
      errors: [`Unknown action "${String(actionOrLegacyId)}".`],
      errorMessage: `Unknown action "${String(actionOrLegacyId)}".`,
    };
  }

  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const errors: string[] = [];

  for (const spec of def.argsSpec) {
    const value = args[spec.name];
    if (value === undefined || value === null) {
      if (spec.required) {
        errors.push(`${def.canonicalActionId} requires "${spec.name}".`);
      }
      continue;
    }

    const actualType: string = Array.isArray(value) ? 'array' : typeof value;
    if (spec.type === 'number') {
      const n = typeof value === 'number' ? value : Number(value);
      if (typeof value === 'boolean' || Number.isNaN(n) || !Number.isFinite(n)) {
        errors.push(`${def.canonicalActionId} parameter "${spec.name}" must be a finite number.`);
        continue;
      }
      if (spec.min !== undefined && n < spec.min) {
        errors.push(`${def.canonicalActionId} parameter "${spec.name}" must be >= ${spec.min}.`);
      }
      if (spec.max !== undefined && n > spec.max) {
        errors.push(`${def.canonicalActionId} parameter "${spec.name}" must be <= ${spec.max}.`);
      }
      continue;
    }

    if (actualType !== spec.type) {
      errors.push(`${def.canonicalActionId} parameter "${spec.name}" must be of type ${spec.type}.`);
      continue;
    }

    if (spec.type === 'string') {
      const str = value as string;
      if (spec.nonEmpty && !str.trim()) {
        errors.push(`${def.canonicalActionId} parameter "${spec.name}" must be a non-empty string.`);
      }
      if (spec.safeUri && BLOCKED_URI_SCHEMES.test(str.trim())) {
        errors.push(`Unsafe URI scheme blocked by bridge security policy for "${spec.name}".`);
      }
    }

    if (spec.enumValues && !spec.enumValues.includes(value as string | number | boolean)) {
      errors.push(
        `${def.canonicalActionId} parameter "${spec.name}" must be one of: ${spec.enumValues.join(', ')}.`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    errorMessage: errors.length > 0 ? errors.join(' ') : null,
  };
}

export interface UnifiedRegistryIntegrityReport {
  valid: boolean;
  canonicalCount: number;
  aliasCount: number;
  duplicateCanonicalIds: string[];
  conflictingAliases: string[];
  missingCapabilityMappings: string[];
}

export function validateUnifiedRegistryIntegrity(): UnifiedRegistryIntegrityReport {
  const seenCanonical = new Set<string>();
  const duplicateCanonicalIds: string[] = [];
  const seenAliases = new Map<string, string>();
  const conflictingAliases: string[] = [];
  const missingCapabilityMappings: string[] = [];

  for (const def of UNIFIED_ACTION_DEFINITIONS) {
    if (seenCanonical.has(def.canonicalActionId)) {
      duplicateCanonicalIds.push(def.canonicalActionId);
    }
    seenCanonical.add(def.canonicalActionId);

    const allAliases = new Set<string>([def.legacyCommand, ...def.legacyAliases]);
    for (const alias of allAliases) {
      const existingOwner = seenAliases.get(alias);
      if (existingOwner && existingOwner !== def.canonicalActionId) {
        conflictingAliases.push(`${alias} -> [${existingOwner}, ${def.canonicalActionId}]`);
      } else {
        seenAliases.set(alias, def.canonicalActionId);
      }
    }

    if (def.capabilityId === null) {
      missingCapabilityMappings.push(def.canonicalActionId);
    }
  }

  return {
    valid: duplicateCanonicalIds.length === 0 && conflictingAliases.length === 0,
    canonicalCount: seenCanonical.size,
    aliasCount: seenAliases.size,
    duplicateCanonicalIds,
    conflictingAliases,
    missingCapabilityMappings,
  };
}

export function buildUnifiedActionResult<T = Record<string, unknown>>(params: {
  actionId: string;
  requestId: string;
  arguments?: Record<string, unknown>;
  verificationStatus: VerificationOutcomeState;
  evidence?: VerificationEvidence | null;
  data?: T;
  error?: NmaiStructuredError | null;
  retryInfo?: RetryInfo;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  executionStatus?: UnifiedExecutionStatus;
}): UnifiedActionExecutionResult<T> {
  const def = resolveUnifiedAction(params.actionId);
  const finishedAt = params.finishedAt ?? new Date().toISOString();
  const durationMs =
    params.durationMs ??
    Math.max(0, new Date(finishedAt).getTime() - new Date(params.startedAt).getTime());

  // Truthfulness invariant: verified === true ONLY when verificationStatus === 'verified' AND no error
  const verified = params.verificationStatus === 'verified' && !params.error;

  const executionStatus: UnifiedExecutionStatus =
    params.executionStatus ??
    (params.error?.errorCode === 'CANCELLED' || params.error?.errorCode === 'ABORT_NOT_INTERRUPTIBLE'
      ? 'cancelled'
      : params.error?.errorCode === 'PERMISSION_DENIED' ||
          params.error?.errorCode === 'PERMISSION_REQUIRED'
        ? 'blocked'
        : verified
          ? 'completed'
          : params.verificationStatus === 'unconfirmed' ||
              params.verificationStatus === 'dispatched' ||
              params.verificationStatus === 'executed'
            ? 'unconfirmed'
            : 'failed');

  return {
    actionId: params.actionId,
    canonicalActionId: def?.canonicalActionId ?? null,
    requestId: params.requestId,
    arguments: params.arguments ?? {},
    executionStatus,
    verificationStatus: params.verificationStatus,
    verified,
    evidence: params.evidence ?? null,
    data: params.data,
    error: params.error ?? null,
    retryInfo: params.retryInfo ?? {
      attempts: 1,
      maxRetries: 0,
      retried: false,
      history: [],
    },
    timestamps: {
      startedAt: params.startedAt,
      finishedAt,
      durationMs,
    },
  };
}

/**
 * Resolves a high-level TaskPlanner toolId (e.g. 'device.torch', 'device.volume')
 * or raw action name to its canonical NMAI action ID.
 */
export function resolvePlannerToolToCanonicalAction(
  toolId: string,
  objective?: string
): string | null {
  const lowerObj = (objective || '').toLowerCase();
  switch (toolId) {
    case 'device.torch':
      return 'device.torch.set';
    case 'device.volume':
      if (/\b(?:mute|unmute|silence)\b/i.test(lowerObj)) return 'device.mute.set';
      return 'device.volume.set';
    case 'device.brightness':
      return 'device.brightness.set';
    case 'device.settings':
      return 'device.settings.open';
    case 'device.diagnostics':
      return 'device.diagnostics.read';
    case 'app.launch':
      return 'apps.launch.name';
    case 'app.youtube':
    case 'app.spotify':
    case 'app.maps':
    case 'app.roblox':
      return 'apps.deeplink.open';
    case 'screen.agent':
      return 'accessibility.screen.dump';
    default: {
      const resolved = resolveUnifiedAction(toolId);
      return resolved?.canonicalActionId ?? null;
    }
  }
}

export interface PlannerStepRegistryValidation {
  valid: boolean;
  canonicalActionId: string | null;
  requiresApproval: boolean;
  requiresNativeAndroid: boolean;
  requiredCapabilities: readonly string[];
  requiredPermissions: readonly string[];
  reason?: string;
}

/**
 * Validates a planner step against the unified action registry:
 * checks canonical action resolution, required capabilities, and approval.
 */
export function validatePlannerStepAgainstRegistry(
  step: { requiredTool: string; objective?: string; params?: Record<string, unknown> },
  ctx: { isNativeAndroid?: boolean; permissions?: Record<string, boolean> }
): PlannerStepRegistryValidation {
  const canonicalId = resolvePlannerToolToCanonicalAction(step.requiredTool, step.objective);
  if (!canonicalId) {
    // Non-native or local planner tool (e.g. verify.outcome, memory.search, etc.)
    return {
      valid: true,
      canonicalActionId: null,
      requiresApproval: false,
      requiresNativeAndroid: false,
      requiredCapabilities: [],
      requiredPermissions: [],
    };
  }

  const def = getUnifiedAction(canonicalId);
  if (!def) {
    return {
      valid: false,
      canonicalActionId: canonicalId,
      requiresApproval: false,
      requiresNativeAndroid: false,
      requiredCapabilities: [],
      requiredPermissions: [],
      reason: `Action "${canonicalId}" is not registered in the NMAI unified registry.`,
    };
  }

  if (step.params) {
    const argCheck = validateActionArguments(def, step.params);
    if (!argCheck.valid) {
      return {
        valid: false,
        canonicalActionId: canonicalId,
        requiresApproval: def.requiresApproval,
        requiresNativeAndroid: def.environment === 'android-apk',
        requiredCapabilities: def.requiredCapabilities,
        requiredPermissions: def.requiredPermissions,
        reason: argCheck.errorMessage ?? 'Invalid action arguments.',
      };
    }
  }

  if (def.environment === 'android-apk' && !ctx.isNativeAndroid) {
    return {
      valid: false,
      canonicalActionId: canonicalId,
      requiresApproval: def.requiresApproval,
      requiresNativeAndroid: true,
      requiredCapabilities: def.requiredCapabilities,
      requiredPermissions: def.requiredPermissions,
      reason: `${def.label} requires the native Android APK environment.`,
    };
  }

  return {
    valid: true,
    canonicalActionId: canonicalId,
    requiresApproval: def.requiresApproval,
    requiresNativeAndroid: def.environment === 'android-apk',
    requiredCapabilities: def.requiredCapabilities,
    requiredPermissions: def.requiredPermissions,
  };
}

let nativeLockTail: Promise<void> = Promise.resolve();

/**
 * Concurrency gate: serializes incompatible concurrent native operations
 * so simultaneous planner/agent/workflow steps never race on Android device hardware.
 */
export async function acquireNativeExecutionLock(
  _actionId: string,
  timeoutMs = 15_000
): Promise<() => void> {
  let release!: () => void;
  const currentLock = new Promise<void>((resolve) => {
    release = resolve;
  });

  const prev = nativeLockTail;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<void>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Native lock acquisition timed out after ${timeoutMs}ms.`)), timeoutMs);
  });

  nativeLockTail = Promise.race([prev, timeoutPromise])
    .catch(() => {})
    .then(() => currentLock);

  try {
    await Promise.race([prev, timeoutPromise]);
  } catch (err) {
    release();
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }

  let released = false;
  return () => {
    if (!released) {
      released = true;
      release();
    }
  };
}
