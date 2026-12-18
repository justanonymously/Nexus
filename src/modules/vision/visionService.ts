import { apiUrl } from '../../core/nativeBridge';
import type { GeminiModelId, ThinkingLevelPreset } from '../../core/types';
import { AiServiceError } from '../ai/aiService';

export interface EncodedVisionImage {
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  sizeKb: number;
  sourceLabel: string;
}

const MAX_DIMENSION = 1280;

function encodeCanvasToVisionImage(
  canvas: HTMLCanvasElement,
  sourceLabel: string
): EncodedVisionImage {
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const sizeKb = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));
  return {
    dataUrl,
    base64,
    mimeType: 'image/jpeg',
    width: canvas.width,
    height: canvas.height,
    sizeKb,
    sourceLabel,
  };
}

export async function prepareImageFileForVision(
  file: File
): Promise<EncodedVisionImage> {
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
    return encodeCanvasToVisionImage(canvas, file.name || 'Gallery Photo');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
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
  return encodeCanvasToVisionImage(canvas, 'Live Camera Snapshot');
}

export async function analyzeImageWithGemini(params: {
  image: EncodedVisionImage;
  prompt: string;
  model: GeminiModelId;
  thinkingLevel: ThinkingLevelPreset;
  signal?: AbortSignal;
}): Promise<{ text: string; model: string }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new AiServiceError(
      'OFFLINE',
      'No internet connection. Reconnect to analyze images with Gemini Vision.'
    );
  }

  let response: Response;
  try {
    response = await fetch(apiUrl('/api/ai/vision'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: params.signal,
      body: JSON.stringify({
        imageBase64: params.image.base64,
        mimeType: params.image.mimeType,
        prompt: params.prompt,
        model: params.model,
        thinkingLevel: params.thinkingLevel,
      }),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new AiServiceError(
      'NETWORK_ERROR',
      'Could not reach NEXUS Vision server endpoint.'
    );
  }

  const payload = (await response.json().catch(() => ({}))) as {
    text?: string;
    model?: string;
    code?: string;
    message?: string;
  };

  if (!response.ok) {
    throw new AiServiceError(
      payload.code ?? `HTTP_${response.status}`,
      payload.message ?? `Vision analysis failed with status ${response.status}.`
    );
  }

  return {
    text: payload.text ?? 'Vision completed without returning text.',
    model: payload.model ?? params.model,
  };
}
