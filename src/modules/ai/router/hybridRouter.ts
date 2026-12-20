/**
 * NEXUS Phase 5.3 — Intelligent Local/Cloud Hybrid Model Router
 *
 * Pure, deterministic routing engine that decides between:
 *   - Local Gemma 4 E2B (`local-gemma`, on-device LiteRT-LM)
 *   - Cloud Gemini (`gemini`, server-side SSE endpoint)
 *
 * Guarantees:
 *   - Reuses `classifyRoutingRequest()` from Phase 4.4 (`./requestClassifier.ts`).
 *   - Keeps routing decisions strictly separate from provider execution.
 *   - Enforces zero silent provider fallback (`fallbackAllowed: false`).
 *   - Enforces strict privacy: private conversations stay local by default,
 *     local conversation history is never auto-uploaded to Gemini, and
 *     memories are never sent to Gemini without explicit permission.
 *   - Never logs prompt text or makes network requests.
 */

import {
  LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS,
  LOCAL_GEMMA_MODEL_ID,
  type LocalGemmaStatus,
} from '../providers/localGemmaTypes.ts';
import { classifyRoutingRequest, type ClassifierInput } from './requestClassifier.ts';
import type { RoutingCategory, RoutingClassification } from './routingTypes.ts';

export type HybridRoutingMode = 'local-only' | 'cloud-only' | 'intelligent' | 'manual';

export type HybridProviderId = 'local-gemma' | 'gemini';

export type HybridRoutingAction =
  | 'execute_local'
  | 'execute_cloud'
  | 'request_consent'
  | 'manual_choice'
  | 'blocked';

export interface HybridAvailabilitySnapshot {
  local: LocalGemmaStatus;
  internetOnline: boolean;
  cloudConfigured: boolean;
  /** Optional explicit override when caller probed server health. Defaults to internetOnline && cloudConfigured. */
  cloudReachable?: boolean;
}

export interface HybridPrivacyContext {
  isPrivateConversation: boolean;
  shareMemoryWithAI: boolean;
  allowCloudHistoryUpload: boolean;
  requireCloudConsentOnFallback: boolean;
  /** Explicit per-request approval to send THIS prompt to Gemini. Never persisted globally. */
  userApprovedCloudForRequest?: boolean;
  /** Explicit per-request approval to include local conversation history with Gemini for THIS prompt. */
  userApprovedLocalHistoryUpload?: boolean;
  /** Explicit per-request approval to include retrieved memories with Gemini for THIS prompt. */
  userApprovedMemoryUpload?: boolean;
}

export interface HybridRoutingInput {
  message: string;
  historyTextLength?: number;
  hasImage?: boolean;
  hasDocument?: boolean;
  isVoiceTranscription?: boolean;
  requiresJson?: boolean;
  requiresStreaming?: boolean;
  extraContextTokens?: number;
  categoryHint?: RoutingCategory;
  mode: HybridRoutingMode;
  preferredModel: string;
  lastSessionProvider?: HybridProviderId | null;
  availability: HybridAvailabilitySnapshot;
  privacy: HybridPrivacyContext;
  manualChoice?: HybridProviderId | null;
  /** Optional override for credential/secret detection. */
  containsSensitiveContent?: boolean;
}

export interface HybridManualOption {
  provider: HybridProviderId;
  label: string;
  available: boolean;
  requiresConsent: boolean;
  reason: string;
}

export type LocalResourceStatus = 'ok' | 'low_memory' | 'unknown';

export const LOCAL_LOW_RAM_THRESHOLD_MB = 1024;

export interface HybridRoutingDecision {
  decisionId: string;
  mode: HybridRoutingMode;
  action: HybridRoutingAction;
  provider: HybridProviderId | null;
  targetModelId: string | null;
  recommendedProvider: HybridProviderId | null;
  classification: RoutingClassification;
  /** Always false: NEXUS never silently switches providers on failure or limitation. */
  fallbackAllowed: false;
  requiresInternet: boolean;
  contextExceedsLocal: boolean;
  localContextLimitTokens: number;
  localAvailable: boolean;
  localUnavailableReason: string | null;
  localResourceStatus: LocalResourceStatus;
  localAvailableRamMb: number | null;
  localGpuFallbackUsed: boolean;
  cloudAvailable: boolean;
  cloudUnavailableReason: string | null;
  privateGuardActive: boolean;
  sensitiveContentDetected: boolean;
  /** When true, caller MUST NOT include local conversation history in the Gemini request. */
  stripHistoryForCloud: boolean;
  /** When true, caller MUST NOT include retrieved Memory Vault entries in the Gemini request. */
  stripMemoriesForCloud: boolean;
  /** Plain-language explanation of the routing decision shown in UI. */
  reason: string;
  /** Specific Local Gemma limitation note when escalating or blocking. */
  limitationNote: string | null;
  /** Structured factors evaluated for observability (never contains prompt text or secrets). */
  routingFactors: string[];
  /** Options shown to the user when action is `request_consent` or `manual_choice`. */
  options: HybridManualOption[];
  timestamp: string;
}

const VALID_HYBRID_MODES = new Set<HybridRoutingMode>([
  'local-only',
  'cloud-only',
  'intelligent',
  'manual',
]);

let decisionSeq = 0;

/**
 * Safely normalizes persisted or external routing mode strings without throwing.
 */
export function normalizeHybridRoutingMode(raw: unknown): HybridRoutingMode {
  if (typeof raw === 'string' && VALID_HYBRID_MODES.has(raw as HybridRoutingMode)) {
    return raw as HybridRoutingMode;
  }
  return 'intelligent';
}

function resolveLocalResourceStatus(status: LocalGemmaStatus): {
  resourceStatus: LocalResourceStatus;
  availableRamMb: number | null;
  warningNote: string | null;
} {
  const ram =
    typeof status.availableRamMb === 'number' &&
    Number.isFinite(status.availableRamMb) &&
    status.availableRamMb > 0
      ? status.availableRamMb
      : null;
  if (ram === null) {
    return { resourceStatus: 'unknown', availableRamMb: null, warningNote: null };
  }
  if (ram < LOCAL_LOW_RAM_THRESHOLD_MB) {
    return {
      resourceStatus: 'low_memory',
      availableRamMb: ram,
      warningNote: `Low free RAM reported (${Math.round(ram)} MB < ${LOCAL_LOW_RAM_THRESHOLD_MB} MB threshold); local inference may slow down or be killed by Android.`,
    };
  }
  return { resourceStatus: 'ok', availableRamMb: ram, warningNote: null };
}

const INTERNET_REQUIRED_RE =
  /\b(latest|current(?:ly)?|today(?:'s)?|tonight|yesterday|right\s+now|live\s+score|stock\s+price|exchange\s+rate|weather\s+(?:in|today|forecast)|news\s+(?:about|today|headlines)|breaking\s+news|search\s+(?:the\s+)?web|look\s+up\s+online|browse|url|https?:\/\/|verify\s+online|up[- ]to[- ]date|release\s+date\s+of|who\s+won|score\s+of|traffic\s+to)\b/i;

const SENSITIVE_CONTENT_PATTERNS: RegExp[] = [
  /\bAIza[0-9A-Za-z\-_]{20,}\b/,
  /\bgsk_[A-Za-z0-9]{16,}\b/,
  /\b(?:sk|pk|rk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9\-_]{16,}\b/,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/i,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\b(?:password|passphrase|passwd|api[_\s-]?key|client[_\s-]?secret|access[_\s-]?token|refresh[_\s-]?token|pin|otp|cvv)\s*[:=]\s*\S+/i,
  /\bmy\s+(?:password|pin|passcode|otp|cvv|api\s*key|secret\s*key)\s+is\s+\S+/i,
];

const LOCAL_CONTEXT_HEADROOM_RATIO = 0.85;

/**
 * Deterministic check for queries that require live/current internet information.
 */
export function detectRequiresInternet(message: string): boolean {
  const text = (message ?? '').trim();
  if (!text) return false;
  return INTERNET_REQUIRED_RE.test(text);
}

/**
 * Lightweight secret/credential detector (never returns or logs matched values).
 */
export function detectSensitivePromptContent(message: string): boolean {
  const text = (message ?? '').trim();
  if (!text) return false;
  return SENSITIVE_CONTENT_PATTERNS.some((rx) => rx.test(text));
}

function resolveLocalAvailability(status: LocalGemmaStatus): {
  available: boolean;
  reason: string | null;
} {
  if (!status.supported) {
    return {
      available: false,
      reason:
        status.lastError?.trim() ||
        'Local Gemma 4 E2B requires the native Android APK (arm64-v8a).',
    };
  }
  if (!status.installed) {
    return {
      available: false,
      reason: 'Local Gemma 4 E2B model file is not installed on this device.',
    };
  }
  if (status.state === 'downloading' || status.state === 'importing') {
    return {
      available: false,
      reason: 'Local Gemma 4 E2B is currently downloading or importing.',
    };
  }
  if (status.state === 'loading') {
    return {
      available: false,
      reason: 'Local Gemma 4 E2B is currently loading into memory.',
    };
  }
  if (status.state === 'generating' || status.generating) {
    return {
      available: false,
      reason: 'Local Gemma 4 E2B is busy generating another response.',
    };
  }
  if (status.state === 'error') {
    return {
      available: false,
      reason: status.lastError?.trim() || 'Local Gemma 4 E2B is in an error state.',
    };
  }
  if (!status.loaded) {
    return {
      available: false,
      reason: 'Local Gemma 4 E2B is installed but not loaded into RAM yet.',
    };
  }
  return { available: true, reason: null };
}

function resolveCloudAvailability(availability: HybridAvailabilitySnapshot): {
  available: boolean;
  reason: string | null;
} {
  if (!availability.internetOnline) {
    return {
      available: false,
      reason: 'Device appears to be offline. Cloud Gemini requires an internet connection.',
    };
  }
  if (!availability.cloudConfigured) {
    return {
      available: false,
      reason: 'Cloud Gemini is not configured or unavailable on the backend.',
    };
  }
  if (availability.cloudReachable === false) {
    return {
      available: false,
      reason: 'Cloud Gemini backend is currently unreachable.',
    };
  }
  return { available: true, reason: null };
}

function buildOptions(params: {
  localAvailable: boolean;
  localUnavailableReason: string | null;
  localLimitedReason: string | null;
  cloudAvailable: boolean;
  cloudUnavailableReason: string | null;
  privateGuardActive: boolean;
  mode: HybridRoutingMode;
}): HybridManualOption[] {
  const localOption: HybridManualOption = {
    provider: 'local-gemma',
    label: 'Local Gemma 4 E2B',
    available: params.localAvailable,
    requiresConsent: false,
    reason: params.localAvailable
      ? params.localLimitedReason ?? 'Private on-device inference (no data leaves device).'
      : params.localUnavailableReason ?? 'Local model unavailable.',
  };

  const cloudAllowedByMode = params.mode !== 'local-only';
  const cloudOption: HybridManualOption = {
    provider: 'gemini',
    label: 'Cloud Gemini',
    available: cloudAllowedByMode && params.cloudAvailable,
    requiresConsent: params.privateGuardActive || params.mode === 'manual',
    reason: !cloudAllowedByMode
      ? 'Disabled in Local Only mode.'
      : !params.cloudAvailable
        ? params.cloudUnavailableReason ?? 'Cloud Gemini unavailable.'
        : params.privateGuardActive
          ? 'Requires explicit permission because this conversation contains private/sensitive context.'
          : 'Cloud model with higher capacity, multimodal vision/document support, and live reasoning.',
  };

  return [localOption, cloudOption];
}

function resolveGeminiTargetModel(preferredModel: string): string {
  if (preferredModel === 'gemini-4-hydrogen' || preferredModel === 'gemini-3.5-flash-lite') {
    return preferredModel;
  }
  return 'gemini-3.5-flash-lite';
}

/**
 * Evaluates which provider should handle the incoming request without
 * executing any inference or mutating global state.
 */
export function evaluateHybridRoute(input: HybridRoutingInput): HybridRoutingDecision {
  const classifierInput: ClassifierInput = {
    message: input.message,
    historyTextLength: input.historyTextLength,
    hasImage: input.hasImage,
    hasDocument: input.hasDocument,
    isVoiceTranscription: input.isVoiceTranscription,
    requiresJson: input.requiresJson,
    requiresStreaming: input.requiresStreaming,
    extraContextTokens: input.extraContextTokens,
    categoryHint: input.categoryHint,
  };
  const classification = classifyRoutingRequest(classifierInput);

  const localContextLimitTokens =
    Number.isFinite(input.availability.local.contextWindowTokens) &&
    input.availability.local.contextWindowTokens > 0
      ? input.availability.local.contextWindowTokens
      : LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS;
  const effectiveLocalContextBudget = Math.floor(
    localContextLimitTokens * LOCAL_CONTEXT_HEADROOM_RATIO
  );

  const requiresInternet = detectRequiresInternet(input.message);
  const contextExceedsLocal = classification.contextEstimateTokens > effectiveLocalContextBudget;
  const sensitiveContentDetected =
    input.containsSensitiveContent ?? detectSensitivePromptContent(input.message);
  const privateGuardActive = input.privacy.isPrivateConversation || sensitiveContentDetected;

  const effectiveMode = normalizeHybridRoutingMode(input.mode);
  const localState = resolveLocalAvailability(input.availability.local);
  const localResources = resolveLocalResourceStatus(input.availability.local);
  const cloudState = resolveCloudAvailability(input.availability);

  const geminiModelId = resolveGeminiTargetModel(input.preferredModel);
  const prefersLocalModel = input.preferredModel === LOCAL_GEMMA_MODEL_ID;
  const sessionUsedLocal = input.lastSessionProvider === 'local-gemma';

  // Strict privacy gating for cloud payloads:
  // - Local conversation history is NEVER auto-uploaded unless allowed globally OR explicitly approved for this turn.
  // - Memories are NEVER sent to Gemini without explicit permission (and never automatically in private conversations).
  const stripHistoryForCloud =
    !input.privacy.allowCloudHistoryUpload && !input.privacy.userApprovedLocalHistoryUpload;
  const stripMemoriesForCloud = privateGuardActive
    ? !input.privacy.userApprovedMemoryUpload
    : !input.privacy.shareMemoryWithAI && !input.privacy.userApprovedMemoryUpload;

  // Hard Gemma 4 E2B capability limitations
  const hardLimitations: string[] = [];
  if (input.hasImage) {
    hardLimitations.push('Image attachments require vision capability not enabled on Local Gemma 4 E2B.');
  }
  if (input.hasDocument) {
    hardLimitations.push('Document/PDF attachments require cloud document parsing.');
  }
  if (requiresInternet) {
    hardLimitations.push('Query asks for live/current information that requires internet access.');
  }
  if (contextExceedsLocal) {
    hardLimitations.push(
      `Estimated context (~${classification.contextEstimateTokens} tokens) exceeds Local Gemma 4 E2B safe budget (~${effectiveLocalContextBudget}/${localContextLimitTokens} tokens).`
    );
  }
  const hasHardLocalLimitation = hardLimitations.length > 0;
  const softComplexLimitation =
    !hasHardLocalLimitation && classification.complexity >= 4
      ? `Task complexity (${classification.complexity}/5 · ${classification.category}) benefits from Cloud Gemini.`
      : null;
  const limitationNote =
    hardLimitations.length > 0
      ? [hardLimitations.join(' '), localResources.warningNote].filter(Boolean).join(' ')
      : [softComplexLimitation, localResources.warningNote].filter(Boolean).join(' ') || null;

  const routingFactors: string[] = [
    `mode:${effectiveMode}`,
    `complexity:${classification.complexity}`,
    `category:${classification.category}`,
    `context:${contextExceedsLocal ? 'exceeds_local' : 'fits_local'}`,
    `local:${localState.available ? 'available' : 'unavailable'}`,
    `local_ram:${localResources.resourceStatus}`,
    `cloud:${cloudState.available ? 'available' : 'unavailable'}`,
    `internet:${requiresInternet ? 'required' : 'not_required'}`,
    `privacy:${privateGuardActive ? 'guarded' : 'standard'}`,
  ];
  if (effectiveMode !== input.mode) {
    routingFactors.push('mode_sanitized_from_invalid');
  }
  if (input.availability.local.gpuFallbackUsed) {
    routingFactors.push('local_gpu_fallback_cpu');
  }

  const options = buildOptions({
    localAvailable: localState.available,
    localUnavailableReason: localState.reason,
    localLimitedReason: hasHardLocalLimitation ? hardLimitations.join(' ') : localResources.warningNote,
    cloudAvailable: cloudState.available,
    cloudUnavailableReason: cloudState.reason,
    privateGuardActive,
    mode: effectiveMode,
  });

  const makeDecision = (partial: {
    action: HybridRoutingAction;
    provider: HybridProviderId | null;
    recommendedProvider: HybridProviderId | null;
    reason: string;
    limitationNote?: string | null;
    stripHistoryOverride?: boolean;
    stripMemoriesOverride?: boolean;
  }): HybridRoutingDecision => {
    decisionSeq += 1;
    const nowIso = new Date().toISOString();
    return {
      decisionId: `hrd-${Date.now()}-${decisionSeq}`,
      mode: effectiveMode,
      action: partial.action,
      provider: partial.provider,
      targetModelId:
        partial.provider === 'local-gemma'
          ? LOCAL_GEMMA_MODEL_ID
          : partial.provider === 'gemini'
            ? geminiModelId
            : null,
      recommendedProvider: partial.recommendedProvider,
      classification,
      fallbackAllowed: false,
      requiresInternet,
      contextExceedsLocal,
      localContextLimitTokens,
      localAvailable: localState.available,
      localUnavailableReason: localState.reason,
      localResourceStatus: localResources.resourceStatus,
      localAvailableRamMb: localResources.availableRamMb,
      localGpuFallbackUsed: Boolean(input.availability.local.gpuFallbackUsed),
      cloudAvailable: cloudState.available,
      cloudUnavailableReason: cloudState.reason,
      privateGuardActive,
      sensitiveContentDetected,
      stripHistoryForCloud: partial.stripHistoryOverride ?? stripHistoryForCloud,
      stripMemoriesForCloud: partial.stripMemoriesOverride ?? stripMemoriesForCloud,
      reason: partial.reason,
      limitationNote: partial.limitationNote !== undefined ? partial.limitationNote : limitationNote,
      routingFactors: [...routingFactors],
      options,
      timestamp: nowIso,
    };
  };

  // -------------------------------------------------------------------------
  // MODE 1: LOCAL ONLY — NEVER use cloud, NEVER prompt for cloud escalation.
  // -------------------------------------------------------------------------
  if (effectiveMode === 'local-only') {
    if (!localState.available) {
      return makeDecision({
        action: 'blocked',
        provider: null,
        recommendedProvider: 'local-gemma',
        reason: `Local Only mode blocked: ${localState.reason}`,
        limitationNote:
          'Cloud Gemini is strictly disabled in Local Only mode. No silent fallback will occur.',
      });
    }
    if (input.hasImage || input.hasDocument) {
      return makeDecision({
        action: 'blocked',
        provider: null,
        recommendedProvider: 'local-gemma',
        reason:
          'Local Only mode cannot process image or document attachments with Local Gemma 4 E2B.',
        limitationNote: hardLimitations.join(' '),
      });
    }
    const localNote = hasHardLocalLimitation
      ? `Running locally in Local Only mode with known limitation: ${hardLimitations.join(' ')}`
      : localResources.warningNote
        ? `Local Only mode: running on-device with low-RAM caution (${Math.round(localResources.availableRamMb ?? 0)} MB free).`
        : 'Local Only mode: running privately on-device with Local Gemma 4 E2B.';
    return makeDecision({
      action: 'execute_local',
      provider: 'local-gemma',
      recommendedProvider: 'local-gemma',
      reason: localNote,
      limitationNote:
        hasHardLocalLimitation || localResources.warningNote
          ? [hardLimitations.join(' '), localResources.warningNote].filter(Boolean).join(' ')
          : null,
    });
  }

  // -------------------------------------------------------------------------
  // MODE 2: CLOUD ONLY — Use Gemini, but guard private/sensitive prompts.
  // -------------------------------------------------------------------------
  if (effectiveMode === 'cloud-only') {
    if (privateGuardActive && !input.privacy.userApprovedCloudForRequest) {
      return makeDecision({
        action: 'request_consent',
        provider: null,
        recommendedProvider: localState.available ? 'local-gemma' : 'gemini',
        reason: sensitiveContentDetected
          ? 'Possible credential or sensitive value detected. Explicit permission is required before sending to Cloud Gemini.'
          : 'Private conversation protection is active. Explicit permission is required before sending to Cloud Gemini.',
        limitationNote:
          'Local history and memories remain stripped unless you explicitly allow sharing.',
      });
    }
    if (!cloudState.available) {
      return makeDecision({
        action: 'blocked',
        provider: null,
        recommendedProvider: 'gemini',
        reason: `Cloud Only mode blocked: ${cloudState.reason}`,
        limitationNote:
          'Local Gemma fallback is disabled in Cloud Only mode. Switch to Intelligent or Local Only to run offline.',
      });
    }
    return makeDecision({
      action: 'execute_cloud',
      provider: 'gemini',
      recommendedProvider: 'gemini',
      reason: input.privacy.userApprovedCloudForRequest
        ? 'Cloud Only mode: user explicitly approved sending this request to Gemini.'
        : 'Cloud Only mode: routing request to Cloud Gemini.',
    });
  }

  // -------------------------------------------------------------------------
  // MODE 3: MANUAL — Always ask the user to choose unless manualChoice given.
  // -------------------------------------------------------------------------
  if (effectiveMode === 'manual') {
    if (input.manualChoice === 'local-gemma') {
      if (!localState.available) {
        return makeDecision({
          action: 'blocked',
          provider: null,
          recommendedProvider: 'local-gemma',
          reason: `Selected Local Gemma 4 E2B is unavailable: ${localState.reason}`,
        });
      }
      if (input.hasImage || input.hasDocument) {
        return makeDecision({
          action: 'blocked',
          provider: null,
          recommendedProvider: 'gemini',
          reason: 'Local Gemma 4 E2B cannot process image or document attachments.',
          limitationNote: hardLimitations.join(' '),
        });
      }
      return makeDecision({
        action: 'execute_local',
        provider: 'local-gemma',
        recommendedProvider: 'local-gemma',
        reason: 'Manual selection: executing on Local Gemma 4 E2B.',
      });
    }

    if (input.manualChoice === 'gemini') {
      if (privateGuardActive && !input.privacy.userApprovedCloudForRequest) {
        return makeDecision({
          action: 'request_consent',
          provider: null,
          recommendedProvider: localState.available ? 'local-gemma' : 'gemini',
          reason: sensitiveContentDetected
            ? 'Possible credential detected. Confirm before sending this prompt to Cloud Gemini.'
            : 'Private conversation protection requires explicit confirmation before sending to Cloud Gemini.',
        });
      }
      if (!cloudState.available) {
        return makeDecision({
          action: 'blocked',
          provider: null,
          recommendedProvider: 'gemini',
          reason: `Selected Cloud Gemini is unavailable: ${cloudState.reason}`,
        });
      }
      return makeDecision({
        action: 'execute_cloud',
        provider: 'gemini',
        recommendedProvider: 'gemini',
        reason: 'Manual selection: executing on Cloud Gemini.',
      });
    }

    const recommended: HybridProviderId | null =
      privateGuardActive && localState.available
        ? 'local-gemma'
        : hasHardLocalLimitation || classification.complexity >= 4
          ? cloudState.available
            ? 'gemini'
            : localState.available
              ? 'local-gemma'
              : null
          : localState.available
            ? 'local-gemma'
            : cloudState.available
              ? 'gemini'
              : null;

    return makeDecision({
      action: 'manual_choice',
      provider: null,
      recommendedProvider: recommended,
      reason: 'Manual mode: choose Local Gemma 4 E2B or Cloud Gemini for this request.',
    });
  }

  // -------------------------------------------------------------------------
  // MODE 4: INTELLIGENT — Privacy-first, capability-aware, zero silent switch.
  // -------------------------------------------------------------------------

  // Explicit one-time user approval for Gemini (for this request only)
  if (input.privacy.userApprovedCloudForRequest) {
    if (!cloudState.available) {
      return makeDecision({
        action: 'blocked',
        provider: null,
        recommendedProvider: localState.available ? 'local-gemma' : null,
        reason: `Approved Cloud Gemini request cannot run: ${cloudState.reason}`,
      });
    }
    return makeDecision({
      action: 'execute_cloud',
      provider: 'gemini',
      recommendedProvider: 'gemini',
      reason: 'User explicitly approved sending this request to Cloud Gemini.',
    });
  }

  // Privacy guard: private conversations & sensitive content stay local by default
  if (privateGuardActive) {
    if (localState.available && !input.hasImage && !input.hasDocument) {
      return makeDecision({
        action: 'execute_local',
        provider: 'local-gemma',
        recommendedProvider: 'local-gemma',
        reason: sensitiveContentDetected
          ? 'Sensitive credential/content detected — kept on-device with Local Gemma 4 E2B.'
          : 'Private conversation kept on-device with Local Gemma 4 E2B.',
        limitationNote:
          hasHardLocalLimitation || localResources.warningNote
            ? [hardLimitations.join(' '), localResources.warningNote].filter(Boolean).join(' ')
            : null,
      });
    }
    if (cloudState.available) {
      return makeDecision({
        action: 'request_consent',
        provider: null,
        recommendedProvider: 'local-gemma',
        reason: sensitiveContentDetected
          ? 'Sensitive content detected and Local Gemma cannot handle this request. Ask before using Cloud Gemini.'
          : 'Private conversation requires explicit consent before using Cloud Gemini.',
        limitationNote:
          localState.reason ?? hardLimitations.join(' ') ?? 'Local processing is unavailable.',
      });
    }
    return makeDecision({
      action: 'blocked',
      provider: null,
      recommendedProvider: 'local-gemma',
      reason: `Private request blocked offline: ${localState.reason ?? hardLimitations.join(' ')}`,
    });
  }

  // Cloud-demanding tasks (vision, docs, live internet, context overflow, high complexity)
  if (hasHardLocalLimitation || classification.complexity >= 4) {
    if (!cloudState.available) {
      // Never lie about vision/document support when offline
      if (input.hasImage || input.hasDocument || !localState.available) {
        return makeDecision({
          action: 'blocked',
          provider: null,
          recommendedProvider: 'gemini',
          reason: `${limitationNote ?? 'Cloud Gemini required.'} Offline: ${cloudState.reason}`,
        });
      }
      return makeDecision({
        action: 'execute_local',
        provider: 'local-gemma',
        recommendedProvider: 'local-gemma',
        reason: `Offline: running on Local Gemma 4 E2B because Cloud Gemini is unavailable (${cloudState.reason}).`,
        limitationNote: limitationNote,
      });
    }

    const mustRequestConsent =
      prefersLocalModel ||
      sessionUsedLocal ||
      input.privacy.requireCloudConsentOnFallback;

    if (mustRequestConsent) {
      return makeDecision({
        action: 'request_consent',
        provider: null,
        recommendedProvider: 'gemini',
        reason:
          limitationNote ??
          'This task exceeds Local Gemma 4 E2B capabilities. Permission required to use Cloud Gemini.',
      });
    }

    return makeDecision({
      action: 'execute_cloud',
      provider: 'gemini',
      recommendedProvider: 'gemini',
      reason:
        limitationNote ??
        `Intelligent routing selected Cloud Gemini (${classification.category}, complexity ${classification.complexity}/5).`,
    });
  }

  // Standard / lightweight tasks (complexity 1–3, fits local context, no vision/doc/internet)
  if (
    localState.available &&
    localResources.resourceStatus !== 'low_memory' &&
    (classification.complexity <= 2 || prefersLocalModel)
  ) {
    return makeDecision({
      action: 'execute_local',
      provider: 'local-gemma',
      recommendedProvider: 'local-gemma',
      reason: `Intelligent routing kept ${classification.category} (complexity ${classification.complexity}/5) on-device with Local Gemma 4 E2B.`,
      limitationNote: null,
    });
  }

  if (localState.available && localResources.resourceStatus === 'low_memory') {
    if (!cloudState.available) {
      return makeDecision({
        action: 'execute_local',
        provider: 'local-gemma',
        recommendedProvider: 'local-gemma',
        reason: `Offline with low device memory (${Math.round(localResources.availableRamMb ?? 0)} MB free); running on Local Gemma 4 E2B with caution.`,
        limitationNote: localResources.warningNote,
      });
    }
    if (prefersLocalModel || sessionUsedLocal || input.privacy.requireCloudConsentOnFallback) {
      return makeDecision({
        action: 'request_consent',
        provider: null,
        recommendedProvider: 'gemini',
        reason: `${localResources.warningNote} Permission required to switch from Local Gemma to Cloud Gemini.`,
        limitationNote: localResources.warningNote,
      });
    }
    return makeDecision({
      action: 'execute_cloud',
      provider: 'gemini',
      recommendedProvider: 'gemini',
      reason: `Intelligent routing selected Cloud Gemini due to low free device RAM (${Math.round(localResources.availableRamMb ?? 0)} MB).`,
      limitationNote: localResources.warningNote,
    });
  }

  if (cloudState.available) {
    if (prefersLocalModel || sessionUsedLocal) {
      return makeDecision({
        action: 'request_consent',
        provider: null,
        recommendedProvider: 'gemini',
        reason: localState.available
          ? `Task complexity (${classification.complexity}/5 · ${classification.category}) benefits from Cloud Gemini. Permission required to switch from Local Gemma.`
          : `Local Gemma 4 E2B is unavailable (${localState.reason}). Permission required before using Cloud Gemini.`,
      });
    }
    return makeDecision({
      action: 'execute_cloud',
      provider: 'gemini',
      recommendedProvider: 'gemini',
      reason: localState.available
        ? `Intelligent routing selected Cloud Gemini for ${classification.category} (complexity ${classification.complexity}/5).`
        : `Local Gemma 4 E2B unavailable (${localState.reason}); routing to Cloud Gemini.`,
      limitationNote: localState.available ? null : localState.reason,
    });
  }

  if (localState.available) {
    return makeDecision({
      action: 'execute_local',
      provider: 'local-gemma',
      recommendedProvider: 'local-gemma',
      reason: `Cloud Gemini unavailable (${cloudState.reason}); executing on Local Gemma 4 E2B.`,
      limitationNote: null,
    });
  }

  return makeDecision({
    action: 'blocked',
    provider: null,
    recommendedProvider: null,
    reason: `No model available. Local: ${localState.reason} Cloud: ${cloudState.reason}`,
  });
}

export interface HybridRoutingValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validates safety and structural invariants of any HybridRoutingDecision
 * before execution so malformed or unauthorized decisions are always caught.
 */
export function validateHybridRoutingDecision(
  decision: HybridRoutingDecision,
  input: Pick<HybridRoutingInput, 'mode' | 'privacy'>
): HybridRoutingValidationResult {
  const errors: string[] = [];

  if (!VALID_HYBRID_MODES.has(decision.mode)) {
    errors.push(`Invalid routing mode: "${String(decision.mode)}".`);
  }
  if (decision.fallbackAllowed !== false) {
    errors.push('fallbackAllowed must always be false (no silent provider fallback).');
  }
  if (decision.mode === 'local-only' && (decision.action === 'execute_cloud' || decision.action === 'request_consent')) {
    errors.push('Local Only mode must never route or escalate to Cloud Gemini.');
  }
  if (decision.action === 'execute_local') {
    if (decision.provider !== 'local-gemma') {
      errors.push('execute_local action must specify provider="local-gemma".');
    }
    if (!decision.targetModelId) {
      errors.push('execute_local action requires a non-null targetModelId.');
    }
  } else if (decision.action === 'execute_cloud') {
    if (decision.provider !== 'gemini') {
      errors.push('execute_cloud action must specify provider="gemini".');
    }
    if (!decision.targetModelId) {
      errors.push('execute_cloud action requires a non-null targetModelId.');
    }
    if (decision.privateGuardActive && !input.privacy.userApprovedCloudForRequest) {
      errors.push('Private/sensitive request cannot execute on Cloud Gemini without explicit user approval.');
    }
  } else if (
    decision.action === 'request_consent' ||
    decision.action === 'manual_choice' ||
    decision.action === 'blocked'
  ) {
    if (decision.provider !== null || decision.targetModelId !== null) {
      errors.push(`Non-executing action "${decision.action}" must have null provider and targetModelId.`);
    }
  } else {
    errors.push(`Unknown routing action: "${String(decision.action)}".`);
  }

  if (
    !input.privacy.allowCloudHistoryUpload &&
    !input.privacy.userApprovedLocalHistoryUpload &&
    decision.stripHistoryForCloud !== true
  ) {
    errors.push('Local history must remain stripped for cloud requests unless explicitly allowed.');
  }

  if (
    decision.privateGuardActive &&
    !input.privacy.userApprovedMemoryUpload &&
    decision.stripMemoriesForCloud !== true
  ) {
    errors.push('Memories must remain stripped for private cloud requests without explicit approval.');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Concise single-line label summarizing a routing decision for UI badges.
 */
export function formatHybridDecisionSummary(decision: HybridRoutingDecision): string {
  const providerLabel =
    decision.provider === 'local-gemma'
      ? 'Local Gemma 4 E2B'
      : decision.provider === 'gemini'
        ? decision.targetModelId === 'gemini-4-hydrogen'
          ? 'Gemini 4 Hydrogen'
          : 'Gemini 3.5 Flash Lite'
        : decision.action === 'request_consent'
          ? 'Awaiting Permission'
          : decision.action === 'manual_choice'
            ? 'Manual Selection Required'
            : 'Blocked';
  return `${providerLabel} · ${decision.reason}`;
}
