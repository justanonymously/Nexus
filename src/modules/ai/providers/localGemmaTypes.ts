/**
 * NEXUS Phase 5.2 — Local Gemma 4 E2B Types & Verified Model Constants
 *
 * Weights are NEVER bundled inside the APK. All download/import/verify/load
 * operations execute exclusively on the native Android LiteRT-LM runtime.
 */

export type LocalGemmaModelId = 'gemma-4-e2b-it';

export type LocalGemmaRuntimeState =
  | 'unsupported'
  | 'not_installed'
  | 'downloading'
  | 'importing'
  | 'ready'
  | 'loading'
  | 'loaded'
  | 'generating'
  | 'error';

export type LocalGemmaChecksumStatus =
  | 'not_installed'
  | 'verified_official'
  | 'custom_unverified'
  | 'unknown';

export type LocalGemmaBackend = 'none' | 'cpu' | 'gpu';

export const LOCAL_GEMMA_MODEL_ID: LocalGemmaModelId = 'gemma-4-e2b-it';
export const LOCAL_GEMMA_MODEL_FILE_NAME = 'gemma-4-E2B-it.litertlm';
export const LOCAL_GEMMA_EXPECTED_SIZE_BYTES = 2_588_147_712;
export const LOCAL_GEMMA_EXPECTED_SHA256 =
  '3bbd6af6e175fec302cf1a0ebbbf13a0dd15a446215e20abec980042d9f27415';
export const LOCAL_GEMMA_DEFAULT_DOWNLOAD_URL =
  'https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/c6a1202a829ddd234650c1adaebfa7215c935c8b/gemma-4-E2B-it.litertlm';
export const LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS = 4096;
export const LOCAL_GEMMA_RUNTIME_VERSION = '0.21.0';

export interface LocalGemmaStatus {
  supported: boolean;
  runtime: string;
  runtimeVersion: string;
  modelId: string;
  modelFileName: string;
  installed: boolean;
  installedPath: string;
  installedSizeBytes: number;
  expectedSizeBytes: number;
  expectedSha256: string;
  defaultDownloadUrl: string;
  sha256: string;
  checksumVerified: boolean;
  checksumStatus: LocalGemmaChecksumStatus;
  installSource: string;
  state: LocalGemmaRuntimeState;
  loaded: boolean;
  loadedModelId: string;
  generating: boolean;
  activeRequestId: string;
  backend: LocalGemmaBackend;
  gpuFallbackUsed: boolean;
  gpuFallbackReason?: string;
  contextWindowTokens: number;
  totalRamMb: number;
  availableRamMb: number;
  availableStorageBytes: number;
  requiredFreeSpaceBytes: number;
  supportedAbis: string[];
  lastError?: string;
}

export interface LocalGemmaActionResult {
  ok: boolean;
  message?: string;
  errorCode?: string;
  requestId?: string;
  modelId?: string;
  backend?: LocalGemmaBackend;
  cancelled?: boolean;
}

export interface LocalGemmaDownloadProgressEvent {
  modelId: string;
  phase: 'connecting' | 'downloading' | 'importing' | 'verifying' | 'completed' | 'cancelled' | 'error';
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  message: string;
  error?: string;
  timestamp: number;
}

export interface LocalGemmaStreamEvent {
  requestId: string;
  type: 'meta' | 'delta' | 'done' | 'error';
  provider: 'local-gemma';
  modelId: string;
  text?: string;
  errorCode?: string;
  errorMessage?: string;
  timestamp: number;
}

export function createUnsupportedLocalGemmaStatus(reason?: string): LocalGemmaStatus {
  return {
    supported: false,
    runtime: 'litertlm-android',
    runtimeVersion: LOCAL_GEMMA_RUNTIME_VERSION,
    modelId: LOCAL_GEMMA_MODEL_ID,
    modelFileName: LOCAL_GEMMA_MODEL_FILE_NAME,
    installed: false,
    installedPath: '',
    installedSizeBytes: 0,
    expectedSizeBytes: LOCAL_GEMMA_EXPECTED_SIZE_BYTES,
    expectedSha256: LOCAL_GEMMA_EXPECTED_SHA256,
    defaultDownloadUrl: LOCAL_GEMMA_DEFAULT_DOWNLOAD_URL,
    sha256: '',
    checksumVerified: false,
    checksumStatus: 'not_installed',
    installSource: '',
    state: 'unsupported',
    loaded: false,
    loadedModelId: '',
    generating: false,
    activeRequestId: '',
    backend: 'none',
    gpuFallbackUsed: false,
    contextWindowTokens: LOCAL_GEMMA_CONTEXT_WINDOW_TOKENS,
    totalRamMb: 0,
    availableRamMb: 0,
    availableStorageBytes: 0,
    requiredFreeSpaceBytes: LOCAL_GEMMA_EXPECTED_SIZE_BYTES + 512 * 1024 * 1024,
    supportedAbis: [],
    lastError: reason ?? 'On-device Gemma 4 E2B requires the native Android APK (arm64-v8a).',
  };
}

export function isLocalGemmaModelId(modelId: unknown): modelId is LocalGemmaModelId {
  return modelId === LOCAL_GEMMA_MODEL_ID;
}
