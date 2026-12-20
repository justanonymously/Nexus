/**
 * NEXUS Mobile Automation Intelligence (NMAI) — Stage 1 Types
 *
 * Pure, versioned TypeScript contracts for the offline knowledge foundation:
 *   - Android Knowledge Base (API 26–35 verified docs vs unverified OEM notes)
 *   - App Capability Registry (explicitly distinguishing supported/unsupported/unknown)
 *   - Device Capability Profile (wraps existing deviceIntelligenceService & native discovery)
 *   - Workflow Library (declarative, versioned templates — NO execution in Stage 1)
 *
 * No dependencies. Zero side effects. Zero execution logic.
 */

import type {
  InstalledAndroidApp,
  NativePermissionStatus,
} from '../../core/nativeBridge.ts';
import type {
  LocalGemmaBackend,
  LocalGemmaRuntimeState,
} from '../ai/providers/localGemmaTypes.ts';
import type { NativeCommandName } from '../native/nativeCommandLayer.ts';
import type { TaskToolId } from '../planner/taskPlannerTypes.ts';

export const NMAI_SCHEMA_VERSION = 1 as const;

// ---------------------------------------------------------------------------
// 1. Android Knowledge Base Types
// ---------------------------------------------------------------------------

export type KnowledgeSourceConfidence =
  | 'verified_android_docs'
  | 'unverified_oem_observation';

export type KnowledgeCategory =
  | 'intent_contract'
  | 'permission'
  | 'security_boundary'
  | 'accessibility'
  | 'background_execution'
  | 'hardware_control'
  | 'oem_quirk';

export interface AndroidApiRange {
  /** Inclusive minimum Android API level (e.g. 26 for Android 8.0). */
  minSdk: number;
  /** Inclusive maximum Android API level, or null if still applicable on latest SDK (35+). */
  maxSdk: number | null;
}

export interface AndroidKnowledgeEntry {
  id: string;
  schemaVersion: typeof NMAI_SCHEMA_VERSION;
  version: string;
  category: KnowledgeCategory;
  title: string;
  summary: string;
  details: string[];
  apiRange: AndroidApiRange;
  /** Explicitly separates official Android documentation from unverified OEM observations. */
  confidence: KnowledgeSourceConfidence;
  verified: boolean;
  sourceNote: string;
  oemManufacturers?: string[];
  requiredPermissions?: string[];
  intentActions?: string[];
  tags: string[];
  lastReviewed: string;
}

export interface AndroidKnowledgeQuery {
  sdkInt?: number | null;
  category?: KnowledgeCategory;
  confidence?: KnowledgeSourceConfidence;
  manufacturer?: string | null;
  permission?: string;
  tag?: string;
  searchText?: string;
}

// ---------------------------------------------------------------------------
// 2. App Capability Registry Types
// ---------------------------------------------------------------------------

export type AppRiskLevel = 'low' | 'medium' | 'high' | 'critical';

/**
 * Capability status MUST remain 'unknown' when not explicitly verified.
 * Never infer internal search or automation support from launchability alone.
 */
export type AppCapabilitySupport = 'supported' | 'unsupported' | 'unknown';

export type AppCapabilityId =
  | 'launch'
  | 'deep_link'
  | 'internal_search'
  | 'navigation'
  | 'media_playback'
  | 'compose_draft'
  | 'notification_actions'
  | 'accessibility_ui';

export interface AppDeepLinkTemplate {
  id: string;
  label: string;
  scheme: string;
  /** URI template with `{placeholder}` parameters. */
  template: string;
  requiredParams: string[];
  verified: boolean;
  riskLevel: AppRiskLevel;
  notes: string;
}

export interface AppAccessibilityCapability {
  /** Accessibility Service is always optional and strictly user-controlled. */
  optional: true;
  status: AppCapabilitySupport;
  minAppVersionCode?: number | null;
  notes: string;
}

export interface AppVersionCompatibility {
  minAndroidSdk: number;
  maxAndroidSdk: number | null;
  notes: string;
}

export interface AppCapabilityEntry {
  id: string;
  schemaVersion: typeof NMAI_SCHEMA_VERSION;
  displayName: string;
  aliases: string[];
  packageName: string;
  category:
    | 'media'
    | 'messaging'
    | 'social'
    | 'browser'
    | 'maps'
    | 'email'
    | 'store'
    | 'shopping'
    | 'gaming'
    | 'system'
    | 'other';
  riskLevel: AppRiskLevel;
  launchIntent: 'ACTION_MAIN_LAUNCHER';
  capabilities: Record<AppCapabilityId, AppCapabilitySupport>;
  deepLinks: AppDeepLinkTemplate[];
  accessibilitySupport: AppAccessibilityCapability;
  versionCompatibility: AppVersionCompatibility;
  source: 'built_in_registry' | 'discovered_installed' | 'unknown';
  /** Populated only when installed-app discovery actually ran on device. */
  installed: boolean | 'unknown';
  discoveredLabel?: string;
}

// ---------------------------------------------------------------------------
// 3. Device Capability Profile Types
// ---------------------------------------------------------------------------

export type AutomationModeId =
  | 'intents_only'
  | 'hardware_controls'
  | 'intent_plus_accessibility'
  | 'notification_assisted'
  | 'offline_local_ai'
  | 'cloud_ai_assisted';

export interface AutomationModeAvailability {
  id: AutomationModeId;
  available: boolean;
  reason: string;
}

export interface DeviceCapabilityProfile {
  schemaVersion: typeof NMAI_SCHEMA_VERSION;
  capturedAt: string;
  platform: 'android-apk' | 'web-pwa';
  androidVersion: string | null;
  sdkInt: number | null;
  manufacturer: string | null;
  model: string | null;
  oemFamily: string | null;
  screen: {
    widthPx: number | null;
    heightPx: number | null;
    densityDpi: number | null;
    status: 'available' | 'partial' | 'unknown';
  };
  hardware: {
    supportedAbis: string[] | null;
    totalRamMb: number | null;
    availableRamMb: number | null;
    availableStorageBytes: number | null;
    status: 'available' | 'partial' | 'unknown';
  };
  installedApps: {
    permitted: boolean | 'unknown';
    count: number | null;
    apps: InstalledAndroidApp[];
    status: 'available' | 'unavailable' | 'unknown';
  };
  permissions: Array<{
    name: string;
    status: NativePermissionStatus;
    source: 'android-native' | 'web-api' | 'unavailable';
  }>;
  optionalServices: {
    accessibilityEnabled: boolean | 'unknown';
    notificationListenerEnabled: boolean | 'unknown';
    overlayGranted: boolean | 'unknown';
    writeSettingsGranted: boolean | 'unknown';
    ignoringBatteryOptimizations: boolean | 'unknown';
  };
  localGemma: {
    supported: boolean;
    installed: boolean;
    loaded: boolean;
    state: LocalGemmaRuntimeState;
    backend: LocalGemmaBackend;
    contextWindowTokens: number | null;
  };
  supportedAutomationModes: AutomationModeAvailability[];
  applicableKnowledge: AndroidKnowledgeEntry[];
  /** Explicit list of fields that could not be confirmed from real OS/bridge telemetry. */
  unavailableFields: string[];
}

// ---------------------------------------------------------------------------
// 4. Workflow Library Types (Declarative Only — No Execution in Stage 1)
// ---------------------------------------------------------------------------

export type WorkflowCategory =
  | 'app_launch'
  | 'deep_link'
  | 'hardware_control'
  | 'communication_draft'
  | 'accessibility_ui'
  | 'notification_triage';

export type WorkflowAccessibilityMode = 'none' | 'optional' | 'required';

export interface WorkflowPrecondition {
  id: string;
  description: string;
  kind:
    | 'native_apk'
    | 'app_installed'
    | 'deep_link_supported'
    | 'permission_granted'
    | 'accessibility_enabled'
    | 'notification_listener_enabled'
    | 'user_confirmation'
    | 'hardware_supported';
  target?: string;
}

export interface WorkflowStepTemplate {
  id: string;
  order: number;
  label: string;
  /** Reuses existing typed native command layer — never bypasses it. */
  nativeCommand: NativeCommandName;
  requiredToolId?: TaskToolId;
  requiredParams: string[];
  optionalParams?: string[];
  requiresUserApproval: boolean;
  selectorFallbackOrder?: Array<'viewId' | 'contentDescription' | 'text'>;
  notes?: string;
}

export interface WorkflowVerificationRequirement {
  id: string;
  predicate:
    | 'foreground_package_matches'
    | 'intent_handler_resolved'
    | 'torch_state_readback'
    | 'volume_range_readback'
    | 'brightness_range_readback'
    | 'draft_composer_opened'
    | 'screen_state_changed'
    | 'node_text_or_id_present'
    | 'redacted_summary_non_empty';
  description: string;
  requiredForSuccess: boolean;
}

export interface WorkflowFailureCondition {
  code: string;
  description: string;
  stopWithoutRetry: boolean;
}

export interface WorkflowTemplate {
  id: string;
  schemaVersion: typeof NMAI_SCHEMA_VERSION;
  version: string;
  name: string;
  description: string;
  category: WorkflowCategory;
  riskLevel: AppRiskLevel;
  offlineSupported: boolean;
  requiresUserApproval: boolean;
  accessibilityMode: WorkflowAccessibilityMode;
  minAndroidSdk: number;
  maxAndroidSdk: number | null;
  preconditions: WorkflowPrecondition[];
  requiredCapabilities: string[];
  requiredPermissions: string[];
  steps: WorkflowStepTemplate[];
  expectedResult: string;
  verificationRequirements: WorkflowVerificationRequirement[];
  failureConditions: WorkflowFailureCondition[];
  knownLimitations: string[];
}

export interface WorkflowPreconditionReport {
  workflowId: string;
  workflowVersion: string;
  satisfied: boolean;
  unmetPreconditions: Array<{
    precondition: WorkflowPrecondition;
    status: 'unmet' | 'unknown';
    reason: string;
  }>;
  requiresUserConfirmation: boolean;
}
