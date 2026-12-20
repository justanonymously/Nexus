/**
 * NEXUS Phase 5.2 — Local Gemma Native Bridge Wrapper
 *
 * Wraps the Android @JavascriptInterface methods exposed on window.NexusNative
 * and provides injectable bridge bindings for deterministic unit testing.
 * Never makes any network/cloud API calls.
 */

import { getRawNexusNativeBridge, subscribeNativeEvents } from '../../../core/nativeBridge.ts';
import {
  createUnsupportedLocalGemmaStatus,
  LOCAL_GEMMA_MODEL_ID,
  type LocalGemmaActionResult,
  type LocalGemmaDownloadProgressEvent,
  type LocalGemmaStatus,
  type LocalGemmaStreamEvent,
} from './localGemmaTypes.ts';

export interface LocalGemmaNativeBridgeLike {
  getLocalLlmStatus?: () => string;
  startLocalModelDownload?: (modelId: string, customUrlJson: string) => string;
  cancelLocalModelDownload?: () => string;
  pickLocalModelFile?: () => boolean;
  deleteLocalModel?: (modelId: string) => string;
  loadLocalModel?: (modelId: string, preferGpu: boolean) => string;
  unloadLocalModel?: () => string;
  startLocalInference?: (requestJson: string) => string;
  cancelLocalInference?: (requestId: string) => string;
}

export interface LocalGemmaEventSubscription {
  subscribe: (handler: (eventType: string, data: Record<string, unknown>) => void) => () => void;
}

export interface LocalGemmaBridgeAdapter {
  isAvailable(): boolean;
  getStatus(): LocalGemmaStatus;
  startDownload(modelId?: string, customUrl?: string): LocalGemmaActionResult;
  cancelDownload(): LocalGemmaActionResult;
  pickModelFile(): LocalGemmaActionResult;
  deleteModel(modelId?: string): LocalGemmaActionResult;
  loadModel(modelId?: string, preferGpu?: boolean): LocalGemmaActionResult;
  unloadModel(): LocalGemmaActionResult;
  startInference(request: {
    requestId: string;
    message: string;
    systemInstruction?: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    temperature?: number;
  }): LocalGemmaActionResult;
  cancelInference(requestId: string): LocalGemmaActionResult;
  subscribeState(handler: (status: LocalGemmaStatus) => void): () => void;
  subscribeDownloadProgress(handler: (event: LocalGemmaDownloadProgressEvent) => void): () => void;
  subscribeStream(handler: (event: LocalGemmaStreamEvent) => void): () => void;
}

function safeParseJson<T>(raw: string | undefined | null): T | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

export function validateHttpsDownloadUrl(rawUrl: string): { valid: boolean; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { valid: true };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return { valid: false, error: 'Only HTTPS URLs are permitted for model downloads.' };
    }
    if (parsed.username || parsed.password) {
      return { valid: false, error: 'Download URL must not contain embedded credentials.' };
    }
    if (!parsed.hostname) {
      return { valid: false, error: 'Download URL must include a valid hostname.' };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: 'Enter a valid HTTPS model URL.' };
  }
}

export function createLocalGemmaBridge(options?: {
  getBridge?: () => LocalGemmaNativeBridgeLike | null;
  events?: LocalGemmaEventSubscription;
}): LocalGemmaBridgeAdapter {
  const resolveBridge = options?.getBridge ?? (() => getRawNexusNativeBridge());
  const eventSub = options?.events ?? { subscribe: subscribeNativeEvents };

  const unsupportedResult = (action: string): LocalGemmaActionResult => ({
    ok: false,
    errorCode: 'UNSUPPORTED_PLATFORM',
    message: `Local Gemma action "${action}" requires the native Android APK.`,
  });

  return {
    isAvailable(): boolean {
      const b = resolveBridge();
      return Boolean(b && typeof b.getLocalLlmStatus === 'function');
    },

    getStatus(): LocalGemmaStatus {
      const b = resolveBridge();
      if (!b?.getLocalLlmStatus) {
        return createUnsupportedLocalGemmaStatus();
      }
      const parsed = safeParseJson<LocalGemmaStatus>(b.getLocalLlmStatus());
      if (!parsed) {
        return createUnsupportedLocalGemmaStatus('Failed to parse native LiteRT-LM status response.');
      }
      return {
        ...createUnsupportedLocalGemmaStatus(parsed.lastError),
        ...parsed,
      };
    },

    startDownload(modelId = LOCAL_GEMMA_MODEL_ID, customUrl = ''): LocalGemmaActionResult {
      const b = resolveBridge();
      if (!b?.startLocalModelDownload) return unsupportedResult('download');
      const checked = validateHttpsDownloadUrl(customUrl);
      if (!checked.valid) {
        return { ok: false, errorCode: 'INVALID_URL', message: checked.error };
      }
      const payload = customUrl.trim() ? JSON.stringify({ url: customUrl.trim() }) : '';
      return (
        safeParseJson<LocalGemmaActionResult>(b.startLocalModelDownload(modelId, payload)) ?? {
          ok: false,
          errorCode: 'MALFORMED_RESPONSE',
          message: 'Native download returned an unreadable response.',
        }
      );
    },

    cancelDownload(): LocalGemmaActionResult {
      const b = resolveBridge();
      if (!b?.cancelLocalModelDownload) return unsupportedResult('cancelDownload');
      return (
        safeParseJson<LocalGemmaActionResult>(b.cancelLocalModelDownload()) ?? {
          ok: false,
          errorCode: 'MALFORMED_RESPONSE',
          message: 'Native cancelDownload returned an unreadable response.',
        }
      );
    },

    pickModelFile(): LocalGemmaActionResult {
      const b = resolveBridge();
      if (!b?.pickLocalModelFile) return unsupportedResult('pickModelFile');
      try {
        const launched = Boolean(b.pickLocalModelFile());
        return launched
          ? { ok: true, message: 'Opened Android file picker for .litertlm import.' }
          : { ok: false, errorCode: 'LAUNCHER_FAILED', message: 'Could not open Android file picker.' };
      } catch (err) {
        return {
          ok: false,
          errorCode: 'LAUNCHER_FAILED',
          message: err instanceof Error ? err.message : 'Failed to open file picker.',
        };
      }
    },

    deleteModel(modelId = LOCAL_GEMMA_MODEL_ID): LocalGemmaActionResult {
      const b = resolveBridge();
      if (!b?.deleteLocalModel) return unsupportedResult('deleteModel');
      return (
        safeParseJson<LocalGemmaActionResult>(b.deleteLocalModel(modelId)) ?? {
          ok: false,
          errorCode: 'MALFORMED_RESPONSE',
          message: 'Native deleteModel returned an unreadable response.',
        }
      );
    },

    loadModel(modelId = LOCAL_GEMMA_MODEL_ID, preferGpu = false): LocalGemmaActionResult {
      const b = resolveBridge();
      if (!b?.loadLocalModel) return unsupportedResult('loadModel');
      return (
        safeParseJson<LocalGemmaActionResult>(b.loadLocalModel(modelId, preferGpu)) ?? {
          ok: false,
          errorCode: 'MALFORMED_RESPONSE',
          message: 'Native loadModel returned an unreadable response.',
        }
      );
    },

    unloadModel(): LocalGemmaActionResult {
      const b = resolveBridge();
      if (!b?.unloadLocalModel) return unsupportedResult('unloadModel');
      return (
        safeParseJson<LocalGemmaActionResult>(b.unloadLocalModel()) ?? {
          ok: false,
          errorCode: 'MALFORMED_RESPONSE',
          message: 'Native unloadModel returned an unreadable response.',
        }
      );
    },

    startInference(request): LocalGemmaActionResult {
      const b = resolveBridge();
      if (!b?.startLocalInference) return unsupportedResult('startInference');
      return (
        safeParseJson<LocalGemmaActionResult>(b.startLocalInference(JSON.stringify(request))) ?? {
          ok: false,
          errorCode: 'MALFORMED_RESPONSE',
          message: 'Native startInference returned an unreadable response.',
        }
      );
    },

    cancelInference(requestId: string): LocalGemmaActionResult {
      const b = resolveBridge();
      if (!b?.cancelLocalInference) return unsupportedResult('cancelInference');
      return (
        safeParseJson<LocalGemmaActionResult>(b.cancelLocalInference(requestId)) ?? {
          ok: false,
          errorCode: 'MALFORMED_RESPONSE',
          message: 'Native cancelInference returned an unreadable response.',
        }
      );
    },

    subscribeState(handler) {
      return eventSub.subscribe((eventType, data) => {
        if (eventType === 'local_llm_state') {
          handler({
            ...createUnsupportedLocalGemmaStatus((data as Partial<LocalGemmaStatus>).lastError),
            ...(data as Partial<LocalGemmaStatus>),
          });
        }
      });
    },

    subscribeDownloadProgress(handler) {
      return eventSub.subscribe((eventType, data) => {
        if (eventType === 'local_llm_download_progress') {
          handler(data as unknown as LocalGemmaDownloadProgressEvent);
        }
      });
    },

    subscribeStream(handler) {
      return eventSub.subscribe((eventType, data) => {
        if (eventType === 'local_llm_stream') {
          handler(data as unknown as LocalGemmaStreamEvent);
        }
      });
    },
  };
}

export const defaultLocalGemmaBridge = createLocalGemmaBridge();
