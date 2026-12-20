import { getApiAuthHeaders, handleBackendUnauthorized } from '../../core/apiAuth';
import { apiUrl, isNativeAndroid } from '../../core/nativeBridge';
import type { GeminiModelId, ThinkingLevelPreset } from '../../core/types';
import { AiServiceError, type AiTurnContext } from '../ai/aiService';
import { filterSensitiveMemoryContent } from '../memory/memoryPrivacy';
import type { RoutedChatMeta, UserRoutingPreferences } from '../ai/router/routingTypes';
import {
  ALLOWED_DOCUMENT_MIMES,
  ALLOWED_IMAGE_MIMES,
  BLOCKED_UNSAFE_MIMES,
  computeContentFingerprint,
  MAX_DOCUMENT_DECODED_BYTES,
  MAX_DOCUMENTS_PER_REQUEST,
  MAX_IMAGE_DECODED_BYTES,
  MAX_IMAGES_PER_REQUEST,
  normalizeMimeType,
  type MultimodalDocumentInput,
  type MultimodalImageInput,
  type OcrLanguagePreference,
  type StructuredMultimodalResult,
  type VisualAnalysisMode,
} from './multimodalValidation';

export interface EncodedVisionImage {
  id: string;
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  width: number;
  height: number;
  sizeKb: number;
  sourceLabel: string;
  sourceKind: 'gallery' | 'camera' | 'screenshot';
  fingerprint: string;
}

export interface PreparedVisionDocument {
  id: string;
  fileName: string;
  mimeType: 'application/pdf' | 'text/plain' | 'text/csv' | 'text/markdown';
  base64?: string;
  textContent?: string;
  sizeKb: number;
  fingerprint: string;
  previewSnippet: string;
}

export interface CameraHardwareCapabilities {
  getUserMediaSupported: boolean;
  videoInputCount: number;
  hasMultipleCameras: boolean;
  permissionState: 'granted' | 'denied' | 'prompt' | 'unknown';
  isNativeApk: boolean;
  torchSupportedInStream: boolean;
}

export interface MultimodalAnalysisResponse {
  text: string;
  model: string;
  provider?: string;
  interactionId?: string;
  routing?: RoutedChatMeta;
  structured: StructuredMultimodalResult | null;
  sensitiveDataRedacted: boolean;
  sensitiveWarnings: string[];
  untrustedInstructionNotice?: string;
  attachmentsSummary?: {
    imageCount: number;
    documentCount: number;
    totalBytes: number;
    fingerprints: string[];
  };
}

const MAX_DIMENSION = 1280;
const DEFAULT_MULTIMODAL_TIMEOUT_MS = 48_000;

function encodeCanvasToVisionImage(
  canvas: HTMLCanvasElement,
  sourceLabel: string,
  sourceKind: 'gallery' | 'camera' | 'screenshot'
): EncodedVisionImage {
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const sizeKb = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));
  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    dataUrl,
    base64,
    mimeType: 'image/jpeg',
    width: canvas.width,
    height: canvas.height,
    sizeKb,
    sourceLabel,
    sourceKind,
    fingerprint: computeContentFingerprint(base64),
  };
}

function inferImageSourceKind(fileName: string): 'gallery' | 'screenshot' {
  return /\b(?:screenshot|screen_capture|scr|capture)\b/i.test(fileName) ? 'screenshot' : 'gallery';
}

export async function prepareImageFileForVision(
  file: File,
  sourceKindOverride?: 'gallery' | 'screenshot'
): Promise<EncodedVisionImage> {
  const mime = normalizeMimeType(file.type, file.name);
  if (!mime || BLOCKED_UNSAFE_MIMES.has(mime) || !ALLOWED_IMAGE_MIMES.has(mime)) {
    throw new AiServiceError(
      'UNSUPPORTED_MIME_TYPE',
      `Unsupported or unsafe image format "${mime || file.type || 'unknown'}". Allowed: JPEG, PNG, WebP.`
    );
  }
  if (file.size > 18 * 1024 * 1024) {
    throw new AiServiceError(
      'PAYLOAD_TOO_LARGE',
      'Selected image exceeds 18 MB raw file limit. Please pick a smaller image.'
    );
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, MAX_DIMENSION / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable.');
    }
    ctx.drawImage(img, 0, 0, width, height);
    const kind = sourceKindOverride ?? inferImageSourceKind(file.name || '');
    const encoded = encodeCanvasToVisionImage(canvas, file.name || 'Gallery Photo', kind);
    if ((encoded.base64.length * 3) / 4 > MAX_IMAGE_DECODED_BYTES) {
      throw new AiServiceError(
        'PAYLOAD_TOO_LARGE',
        'Compressed image still exceeds 4 MB payload limit.'
      );
    }
    return encoded;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function encodeNativePickedImage(params: {
  base64: string;
  mimeType: string;
  fileName: string;
  width?: number;
  height?: number;
}): EncodedVisionImage {
  const mime = normalizeMimeType(params.mimeType, params.fileName);
  const safeMime: EncodedVisionImage['mimeType'] =
    mime === 'image/png' ? 'image/png' : mime === 'image/webp' ? 'image/webp' : 'image/jpeg';
  const cleanB64 = params.base64.replace(/\s+/g, '');
  const sizeKb = Math.max(1, Math.round((cleanB64.length * 3) / 4 / 1024));
  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    dataUrl: `data:${safeMime};base64,${cleanB64}`,
    base64: cleanB64,
    mimeType: safeMime,
    width: params.width || 0,
    height: params.height || 0,
    sizeKb,
    sourceLabel: params.fileName || 'Android Photo',
    sourceKind: inferImageSourceKind(params.fileName || ''),
    fingerprint: computeContentFingerprint(cleanB64),
  };
}

export async function prepareDocumentFileForVision(file: File): Promise<PreparedVisionDocument> {
  const mime = normalizeMimeType(file.type, file.name);
  if (!mime || BLOCKED_UNSAFE_MIMES.has(mime) || !ALLOWED_DOCUMENT_MIMES.has(mime)) {
    throw new AiServiceError(
      'UNSUPPORTED_MIME_TYPE',
      `Unsupported document format "${mime || file.type || 'unknown'}". Allowed: PDF, TXT, CSV, Markdown.`
    );
  }
  if (file.size === 0) {
    throw new AiServiceError('INVALID_REQUEST', 'Selected document is empty.');
  }
  if (file.size > MAX_DOCUMENT_DECODED_BYTES) {
    throw new AiServiceError(
      'PAYLOAD_TOO_LARGE',
      `Document "${file.name}" exceeds the 5 MB limit.`
    );
  }

  if (mime === 'application/pdf') {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (
      bytes.length < 5 ||
      bytes[0] !== 0x25 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x44 ||
      bytes[3] !== 0x46 ||
      bytes[4] !== 0x2d
    ) {
      throw new AiServiceError(
        'MAGIC_BYTE_MISMATCH',
        'File does not have a valid PDF (%PDF-) header.'
      );
    }

    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const base64 = btoa(binary);
    return {
      id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fileName: file.name || 'document.pdf',
      mimeType: 'application/pdf',
      base64,
      sizeKb: Math.max(1, Math.round(bytes.byteLength / 1024)),
      fingerprint: computeContentFingerprint(base64),
      previewSnippet: `PDF Document (${Math.max(1, Math.round(bytes.byteLength / 1024))} KB)`,
    };
  }

  const text = await file.text();
  if (!text.trim()) {
    throw new AiServiceError('INVALID_REQUEST', `Document "${file.name}" contains no readable text.`);
  }
  const clipped = text.slice(0, 60_000);
  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    fileName: file.name || 'document.txt',
    mimeType: mime as 'text/plain' | 'text/csv' | 'text/markdown',
    textContent: clipped,
    sizeKb: Math.max(1, Math.round(clipped.length / 1024)),
    fingerprint: computeContentFingerprint(clipped),
    previewSnippet: clipped.slice(0, 260),
  };
}

export function captureVideoFrameForVision(
  video: HTMLVideoElement
): EncodedVisionImage {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const scale = Math.min(1, MAX_DIMENSION / Math.max(vw, vh));
  const width = Math.max(1, Math.round(vw * scale));
  const height = Math.max(1, Math.round(vh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }
  ctx.drawImage(video, 0, 0, width, height);
  return encodeCanvasToVisionImage(canvas, 'Live Camera Snapshot', 'camera');
}

export function stopMediaStreamSafely(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // Ignore track teardown errors
      }
    });
  } catch {
    // Ignore stream teardown errors
  }
}

export function streamSupportsTorch(stream: MediaStream | null | undefined): boolean {
  if (!stream) return false;
  try {
    const track = stream.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== 'function') return false;
    const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
    return Boolean(caps?.torch);
  } catch {
    return false;
  }
}

export async function setStreamTorchEnabled(
  stream: MediaStream | null | undefined,
  enabled: boolean
): Promise<{ ok: boolean; supported: boolean; message?: string }> {
  if (!stream) {
    return { ok: false, supported: false, message: 'No active camera stream.' };
  }
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.applyConstraints !== 'function') {
    return { ok: false, supported: false, message: 'Camera constraints unsupported in this browser.' };
  }
  if (!streamSupportsTorch(stream)) {
    return {
      ok: false,
      supported: false,
      message: 'Browser video track does not expose flash/torch control on this camera.',
    };
  }
  try {
    await track.applyConstraints({
      advanced: [{ torch: enabled } as MediaTrackConstraintSet & { torch?: boolean }],
    });
    return { ok: true, supported: true };
  } catch (err) {
    return {
      ok: false,
      supported: true,
      message: err instanceof Error ? err.message : 'Unable to toggle camera flash.',
    };
  }
}

export async function getCameraHardwareCapabilities(
  activeStream?: MediaStream | null
): Promise<CameraHardwareCapabilities> {
  const getUserMediaSupported = Boolean(
    typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia
  );
  let videoInputCount = 0;
  if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      videoInputCount = devices.filter((d) => d.kind === 'videoinput').length;
    } catch {
      videoInputCount = getUserMediaSupported ? 1 : 0;
    }
  }

  let permissionState: CameraHardwareCapabilities['permissionState'] = 'unknown';
  if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
    try {
      const status = await navigator.permissions.query({
        name: 'camera' as PermissionName,
      });
      if (
        status.state === 'granted' ||
        status.state === 'denied' ||
        status.state === 'prompt'
      ) {
        permissionState = status.state;
      }
    } catch {
      permissionState = 'unknown';
    }
  }

  return {
    getUserMediaSupported,
    videoInputCount,
    hasMultipleCameras: videoInputCount > 1,
    permissionState,
    isNativeApk: isNativeAndroid(),
    torchSupportedInStream: streamSupportsTorch(activeStream),
  };
}

export async function analyzeMultimodalWithNexus(params: {
  images?: Array<Pick<EncodedVisionImage, 'base64' | 'mimeType' | 'sourceLabel' | 'width' | 'height' | 'fingerprint'> | MultimodalImageInput>;
  documents?: Array<Pick<PreparedVisionDocument, 'fileName' | 'mimeType' | 'base64' | 'textContent' | 'fingerprint'> | MultimodalDocumentInput>;
  prompt: string;
  mode?: VisualAnalysisMode;
  ocrLanguage?: OcrLanguagePreference;
  recentHistory?: AiTurnContext[];
  memoryContext?: string[];
  model?: GeminiModelId;
  thinkingLevel?: ThinkingLevelPreset;
  routingPreferences?: Partial<UserRoutingPreferences>;
  structured?: boolean;
  clientRequestId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<MultimodalAnalysisResponse> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new AiServiceError(
      'OFFLINE',
      'No internet connection. Reconnect to run multimodal vision/document analysis.'
    );
  }

  const images = params.images ?? [];
  const documents = params.documents ?? [];
  if (images.length === 0 && documents.length === 0) {
    throw new AiServiceError('INVALID_REQUEST', 'Select at least one image or document first.');
  }
  if (images.length > MAX_IMAGES_PER_REQUEST) {
    throw new AiServiceError('TOO_MANY_ATTACHMENTS', `Maximum ${MAX_IMAGES_PER_REQUEST} images per request.`);
  }
  if (documents.length > MAX_DOCUMENTS_PER_REQUEST) {
    throw new AiServiceError('TOO_MANY_ATTACHMENTS', `Maximum ${MAX_DOCUMENTS_PER_REQUEST} documents per request.`);
  }

  const timeoutController = new AbortController();
  const timeoutMs = Math.max(5_000, params.timeoutMs ?? DEFAULT_MULTIMODAL_TIMEOUT_MS);
  let timedOut = false;

  const onParentAbort = () => {
    timeoutController.abort(params.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };
  if (params.signal) {
    if (params.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    params.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, timeoutMs);

  const sanitizedHistory = Array.isArray(params.recentHistory)
    ? params.recentHistory.map((turn) => ({
        role: turn.role,
        text: filterSensitiveMemoryContent(turn.text).text,
      }))
    : undefined;

  let response: Response;
  try {
    response = await fetch(apiUrl('/api/ai/multimodal'), {
      method: 'POST',
      headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
      signal: timeoutController.signal,
      body: JSON.stringify({
        images: images.map((img, idx) => ({
          id: `img-${idx + 1}`,
          mimeType: img.mimeType,
          base64: img.base64,
          label: 'sourceLabel' in img ? img.sourceLabel : img.label ?? `Image ${idx + 1}`,
          width: img.width,
          height: img.height,
          fingerprint: img.fingerprint,
        })),
        documents: documents.map((doc, idx) => ({
          id: `doc-${idx + 1}`,
          mimeType: doc.mimeType,
          base64: doc.base64,
          textContent: doc.textContent,
          fileName: doc.fileName ?? `document-${idx + 1}`,
          fingerprint: doc.fingerprint,
        })),
        prompt: params.prompt,
        mode: params.mode,
        ocrLanguage: params.ocrLanguage,
        recentHistory: sanitizedHistory,
        memoryContext: params.memoryContext,
        model: params.model,
        thinkingLevel: params.thinkingLevel,
        routingPreferences: params.routingPreferences,
        structured: params.structured ?? true,
        clientRequestId: params.clientRequestId,
      }),
    });
  } catch (err) {
    if (timedOut) {
      throw new AiServiceError('TIMEOUT', 'Multimodal analysis timed out before completing.');
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new AiServiceError(
      'NETWORK_ERROR',
      'Could not reach NEXUS Multimodal server endpoint.'
    );
  } finally {
    clearTimeout(timer);
    if (params.signal) {
      params.signal.removeEventListener('abort', onParentAbort);
    }
  }

  const payload = (await response.json().catch(() => ({}))) as Partial<MultimodalAnalysisResponse> & {
    code?: string;
    message?: string;
  };

  if (!response.ok) {
    if (response.status === 401) {
      handleBackendUnauthorized(payload.code, payload.message);
    }
    throw new AiServiceError(
      payload.code ?? `HTTP_${response.status}`,
      payload.message ?? `Multimodal analysis failed with status ${response.status}.`
    );
  }

  return {
    text: payload.text ?? payload.structured?.summary ?? 'Analysis completed.',
    model: payload.model ?? params.model ?? 'gemini-3.5-flash-lite',
    provider: payload.provider,
    interactionId: payload.interactionId,
    routing: payload.routing,
    structured: payload.structured ?? null,
    sensitiveDataRedacted: Boolean(payload.sensitiveDataRedacted),
    sensitiveWarnings: Array.isArray(payload.sensitiveWarnings) ? payload.sensitiveWarnings : [],
    untrustedInstructionNotice: payload.untrustedInstructionNotice,
    attachmentsSummary: payload.attachmentsSummary,
  };
}

export async function analyzeImageWithGemini(params: {
  image: EncodedVisionImage;
  prompt: string;
  model: GeminiModelId;
  thinkingLevel: ThinkingLevelPreset;
  signal?: AbortSignal;
}): Promise<{ text: string; model: string }> {
  const res = await analyzeMultimodalWithNexus({
    images: [params.image],
    prompt: params.prompt,
    model: params.model,
    thinkingLevel: params.thinkingLevel,
    structured: false,
    signal: params.signal,
  });
  return {
    text: res.text,
    model: res.model,
  };
}
