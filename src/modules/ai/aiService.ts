import { apiUrl } from '../../core/nativeBridge';
import type { GeminiModelId, ThinkingLevelPreset } from '../../core/types';

export interface AiTurnContext {
  role: 'user' | 'nexus';
  text: string;
}

import { recordModelCall } from './modelManager';

export interface StreamChatParams {
  message: string;
  model: GeminiModelId;
  thinkingLevel?: ThinkingLevelPreset;
  previousInteractionId?: string;
  recentHistory?: AiTurnContext[];
  memoryContext?: string[];
  personaContext?: string;
  assistantName?: string;
  personalityTone?: string;
  responseVerbosity?: string;
  customInstructions?: string;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  onMeta?: (meta: { interactionId: string; model: string }) => void;
}

export class AiServiceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'AiServiceError';
  }
}

export async function streamGeminiChat(params: StreamChatParams): Promise<{
  interactionId: string;
  fullText: string;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new AiServiceError(
      'OFFLINE',
      'No internet connection. Reconnect to send prompts to Gemini.'
    );
  }

  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(apiUrl('/api/ai/chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: params.signal,
      body: JSON.stringify({
        message: params.message,
        model: params.model,
        thinkingLevel: params.thinkingLevel,
        previousInteractionId: params.previousInteractionId,
        recentHistory: params.recentHistory,
        memoryContext: params.memoryContext,
        personaContext: params.personaContext,
        assistantName: params.assistantName,
        personalityTone: params.personalityTone,
        responseVerbosity: params.responseVerbosity,
        customInstructions: params.customInstructions,
      }),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    recordModelCall(params.model, Date.now() - startedAt, true);
    throw new AiServiceError(
      'NETWORK_ERROR',
      'Could not reach NEXUS backend server. Check your network connection.'
    );
  }

  if (!response.ok) {
    let errCode = `HTTP_${response.status}`;
    let errMessage = `AI request failed with status ${response.status}.`;
    try {
      const payload = (await response.json()) as {
        code?: string;
        message?: string;
      };
      if (payload.code) errCode = payload.code;
      if (payload.message) errMessage = payload.message;
    } catch {
      // Keep default HTTP message
    }
    throw new AiServiceError(errCode, errMessage);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new AiServiceError('STREAM_UNSUPPORTED', 'Streaming response unavailable.');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let interactionId = params.previousInteractionId ?? '';
  let fullText = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      const lines = frame.split('\n');
      let eventType = 'message';
      const dataLines: string[] = [];

      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (dataLines.length === 0) continue;
      const rawData = dataLines.join('\n');

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (eventType === 'meta' && typeof parsed.interactionId === 'string') {
        interactionId = parsed.interactionId;
        params.onMeta?.({
          interactionId,
          model: String(parsed.model ?? params.model),
        });
      } else if (eventType === 'delta' && typeof parsed.text === 'string') {
        fullText += parsed.text;
        params.onDelta(parsed.text);
      } else if (eventType === 'done' && typeof parsed.interactionId === 'string') {
        if (parsed.interactionId) {
          interactionId = parsed.interactionId;
        }
      } else if (eventType === 'error') {
        throw new AiServiceError(
          String(parsed.code ?? 'UPSTREAM_ERROR'),
          String(parsed.message ?? 'Gemini request failed.')
        );
      }
    }
  }

  recordModelCall(params.model, Date.now() - startedAt, false);
  return { interactionId, fullText };
}
