import { getApiAuthHeaders, handleBackendUnauthorized } from '../../core/apiAuth.ts';
import { apiUrl } from '../../core/nativeBridge.ts';
import type { GeminiModelId, ThinkingLevelPreset } from '../../core/types.ts';
import { filterSensitiveMemoryContent } from '../memory/memoryPrivacy.ts';
import { recordModelCall } from './modelManager.ts';
import { LocalGemmaProvider } from './providers/localGemmaProvider.ts';
import { isLocalGemmaModelId, LOCAL_GEMMA_MODEL_ID } from './providers/localGemmaTypes.ts';
import type { RoutedChatMeta, UserRoutingPreferences } from './router/routingTypes.ts';

export { isLocalGemmaModelId };

export interface AiTurnContext {
  role: 'user' | 'nexus';
  text: string;
}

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
  clientRequestId?: string;
  routingPreferences?: Partial<UserRoutingPreferences>;
  memorySignal?: { matchCount: number; estimatedTokens: number; projectMatched?: boolean };
  allowDuplicate?: boolean;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  onMeta?: (meta: { interactionId: string; model: string; provider?: string }) => void;
  onRouting?: (routing: RoutedChatMeta) => void;
}

export class AiServiceError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'AiServiceError';
  }
}

export interface ParsedSseFrame {
  eventType: string;
  rawData: string;
}

/**
 * Parse a single raw SSE frame block (lines separated by LF or CRLF).
 * Follows the EventSource specification: ignores comment lines starting with ':'
 * and strips at most one leading space after 'data:'.
 */
export function parseSseFrame(frame: string): ParsedSseFrame | null {
  if (!frame) return null;
  const lines = frame.split(/\r?\n/);
  let eventType = 'message';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      const value = line.slice(6);
      eventType = (value.startsWith(' ') ? value.slice(1) : value).trim() || 'message';
    } else if (line.startsWith('data:')) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }

  if (dataLines.length === 0) return null;
  return { eventType, rawData: dataLines.join('\n') };
}

/**
 * Incrementally parse an SSE byte stream into structured events.
 * Handles both LF (\n\n) and CRLF (\r\n\r\n) frame separators and flushes
 * any trailing buffered frame when the stream reaches EOF.
 */
export async function consumeSseStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  handlers: {
    onEvent: (eventType: string, payload: Record<string, unknown>) => void;
    onMalformedFrame?: (rawData: string, err: unknown) => void;
  }
): Promise<{ eventCount: number; malformedCount: number }> {
  const decoder = new TextDecoder();
  let buffer = '';
  let eventCount = 0;
  let malformedCount = 0;

  const processFrame = (rawFrame: string) => {
    const parsedFrame = parseSseFrame(rawFrame);
    if (!parsedFrame) return;

    let payload: Record<string, unknown>;
    try {
      const json = JSON.parse(parsedFrame.rawData) as unknown;
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        malformedCount++;
        handlers.onMalformedFrame?.(parsedFrame.rawData, new Error('SSE JSON payload must be an object.'));
        return;
      }
      payload = json as Record<string, unknown>;
    } catch (err) {
      malformedCount++;
      handlers.onMalformedFrame?.(parsedFrame.rawData, err);
      return;
    }

    eventCount++;
    handlers.onEvent(parsedFrame.eventType, payload);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      processFrame(frame);
    }
  }

  // Flush remaining decoded bytes and any final frame lacking a trailing blank line
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const frame of buffer.split(/\r?\n\r?\n/)) {
      processFrame(frame);
    }
  }

  return { eventCount, malformedCount };
}

export async function streamGeminiChat(params: StreamChatParams): Promise<{
  interactionId: string;
  fullText: string;
  provider?: string;
  model?: string;
  routing?: RoutedChatMeta;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new AiServiceError(
      'OFFLINE',
      'No internet connection. Reconnect to send prompts to NEXUS AI.'
    );
  }

  const sanitizedHistory = Array.isArray(params.recentHistory)
    ? params.recentHistory.map((turn) => ({
        role: turn.role,
        text: filterSensitiveMemoryContent(turn.text).text,
      }))
    : undefined;

  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(apiUrl('/api/ai/chat'), {
      method: 'POST',
      headers: getApiAuthHeaders({
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json;q=0.9',
      }),
      signal: params.signal,
      body: JSON.stringify({
        message: params.message,
        model: params.model,
        thinkingLevel: params.thinkingLevel,
        previousInteractionId: params.previousInteractionId,
        recentHistory: sanitizedHistory,
        memoryContext: params.memoryContext,
        personaContext: params.personaContext,
        assistantName: params.assistantName,
        personalityTone: params.personalityTone,
        responseVerbosity: params.responseVerbosity,
        customInstructions: params.customInstructions,
        clientRequestId: params.clientRequestId,
        routingPreferences: params.routingPreferences,
        memorySignal: params.memorySignal,
        allowDuplicate: params.allowDuplicate,
        stream: true,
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

  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();

  if (!response.ok) {
    let errCode = `HTTP_${response.status}`;
    let errMessage = `AI request failed with status ${response.status}.`;
    try {
      if (contentType.includes('application/json')) {
        const payload = (await response.json()) as {
          code?: string;
          message?: string;
        };
        if (payload.code) errCode = payload.code;
        if (payload.message) errMessage = payload.message;
      } else {
        const text = (await response.text()).trim();
        if (text) {
          errMessage = text.slice(0, 220);
        }
      }
    } catch {
      // Keep default HTTP status message
    }
    if (response.status === 401) {
      handleBackendUnauthorized(errCode, errMessage);
    }
    recordModelCall(params.model, Date.now() - startedAt, true);
    throw new AiServiceError(errCode, errMessage);
  }

  // Handle explicit JSON responses safely if the endpoint or proxy returned JSON
  if (contentType.includes('application/json')) {
    try {
      const payload = (await response.json()) as {
        text?: string;
        reply?: string;
        interactionId?: string;
        model?: string;
        provider?: string;
        routing?: RoutedChatMeta;
        code?: string;
        message?: string;
      };
      if (payload.code && !payload.text && !payload.reply) {
        recordModelCall(params.model, Date.now() - startedAt, true);
        throw new AiServiceError(payload.code, payload.message ?? 'AI request failed.');
      }
      const text = typeof payload.text === 'string'
        ? payload.text
        : typeof payload.reply === 'string'
          ? payload.reply
          : '';
      const interactionId =
        typeof payload.interactionId === 'string' && payload.interactionId
          ? payload.interactionId
          : (params.previousInteractionId ?? '');
      if (interactionId) {
        params.onMeta?.({
          interactionId,
          model: String(payload.model ?? params.model),
          provider: payload.provider,
        });
      }
      if (payload.routing) {
        params.onRouting?.(payload.routing);
      }
      if (text) {
        params.onDelta(text);
      }
      recordModelCall(params.model, Date.now() - startedAt, false);
      return {
        interactionId,
        fullText: text,
        provider: payload.provider,
        model: payload.model,
        routing: payload.routing,
      };
    } catch (err) {
      if (err instanceof AiServiceError) throw err;
      recordModelCall(params.model, Date.now() - startedAt, true);
      throw new AiServiceError('MALFORMED_JSON', 'Backend returned malformed JSON response.');
    }
  }

  // Reject clearly non-SSE bodies (e.g., HTML proxy/404 fallback pages)
  if (contentType && !contentType.includes('text/event-stream') && !contentType.includes('text/plain')) {
    const snippet = await response.text().catch(() => '');
    recordModelCall(params.model, Date.now() - startedAt, true);
    throw new AiServiceError(
      'INVALID_CONTENT_TYPE',
      `Expected SSE stream from /api/ai/chat but received "${contentType}"${snippet ? `: ${snippet.slice(0, 120)}` : '.'}`
    );
  }

  const reader = response.body?.getReader();
  if (!reader) {
    recordModelCall(params.model, Date.now() - startedAt, true);
    throw new AiServiceError('STREAM_UNSUPPORTED', 'Streaming response unavailable.');
  }

  let interactionId = params.previousInteractionId ?? '';
  let fullText = '';
  let resolvedProvider: string | undefined;
  let resolvedModel: string | undefined;
  let routingMeta: RoutedChatMeta | undefined;
  let streamError: AiServiceError | null = null;
  let sawDone = false;

  const { eventCount, malformedCount } = await consumeSseStream(reader, {
    onEvent: (eventType, parsed) => {
      if (eventType === 'meta' && typeof parsed.interactionId === 'string') {
        interactionId = parsed.interactionId;
        resolvedProvider = typeof parsed.provider === 'string' ? parsed.provider : resolvedProvider;
        resolvedModel = typeof parsed.model === 'string' ? parsed.model : resolvedModel;
        params.onMeta?.({
          interactionId,
          model: String(parsed.model ?? params.model),
          provider: resolvedProvider,
        });
      } else if (eventType === 'delta' && typeof parsed.text === 'string') {
        fullText += parsed.text;
        params.onDelta(parsed.text);
      } else if (eventType === 'done') {
        sawDone = true;
        resolvedProvider = typeof parsed.provider === 'string' ? parsed.provider : resolvedProvider;
        resolvedModel = typeof parsed.model === 'string' ? parsed.model : resolvedModel;
        if (typeof parsed.interactionId === 'string' && parsed.interactionId) {
          interactionId = parsed.interactionId;
        }
      } else if (eventType === 'routing') {
        routingMeta = parsed as unknown as RoutedChatMeta;
        resolvedProvider = routingMeta.provider ?? resolvedProvider;
        resolvedModel = routingMeta.modelId ?? resolvedModel;
        params.onRouting?.(routingMeta);
      } else if (eventType === 'error') {
        streamError = new AiServiceError(
          String(parsed.code ?? 'UPSTREAM_ERROR'),
          String(parsed.message ?? 'AI request failed.')
        );
      }
    },
  });

  if (streamError) {
    recordModelCall(params.model, Date.now() - startedAt, true);
    throw streamError;
  }

  if (malformedCount > 0 && eventCount === 0) {
    recordModelCall(params.model, Date.now() - startedAt, true);
    throw new AiServiceError(
      'MALFORMED_SSE',
      'Received malformed streaming data from /api/ai/chat.'
    );
  }

  if (!sawDone && !fullText && eventCount === 0) {
    recordModelCall(params.model, Date.now() - startedAt, true);
    throw new AiServiceError(
      'EMPTY_STREAM',
      'Streaming connection closed before returning any events.'
    );
  }

  recordModelCall(params.model, Date.now() - startedAt, false);
  return {
    interactionId,
    fullText,
    provider: resolvedProvider,
    model: resolvedModel,
    routing: routingMeta,
  };
}

export interface StreamLocalGemmaParams {
  message: string;
  recentHistory?: AiTurnContext[];
  memoryContext?: string[];
  personaContext?: string;
  assistantName?: string;
  personalityTone?: string;
  responseVerbosity?: string;
  customInstructions?: string;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  onMeta?: (meta: { interactionId: string; model: string; provider: string }) => void;
  provider?: LocalGemmaProvider;
}

/**
 * Strictly on-device offline inference using Android LiteRT-LM Gemma 4 E2B.
 * NEVER checks navigator.onLine, NEVER calls /api/ai/chat, and NEVER falls
 * back to Gemini or any cloud endpoint on failure.
 */
export async function streamLocalGemmaChat(params: StreamLocalGemmaParams): Promise<{
  interactionId: string;
  fullText: string;
  provider: string;
  model: string;
}> {
  const startedAt = Date.now();
  const provider = params.provider ?? new LocalGemmaProvider();

  const systemParts: string[] = [];
  if (params.assistantName?.trim()) {
    systemParts.push(`You are ${params.assistantName.trim()}, an on-device offline assistant.`);
  }
  if (params.personalityTone?.trim()) {
    systemParts.push(`Tone: ${params.personalityTone.trim()}.`);
  }
  if (params.responseVerbosity?.trim()) {
    systemParts.push(`Verbosity: ${params.responseVerbosity.trim()}.`);
  }
  if (params.personaContext?.trim()) {
    systemParts.push(params.personaContext.trim().slice(0, 600));
  }
  if (params.customInstructions?.trim()) {
    systemParts.push(params.customInstructions.trim().slice(0, 600));
  }
  if (Array.isArray(params.memoryContext) && params.memoryContext.length > 0) {
    systemParts.push(`Relevant local notes:\n${params.memoryContext.slice(0, 5).join('\n')}`);
  }

  const history = Array.isArray(params.recentHistory)
    ? params.recentHistory.slice(-6).map((turn) => ({
        role: (turn.role === 'nexus' ? 'assistant' : 'user') as 'user' | 'assistant',
        text: turn.text,
      }))
    : undefined;

  try {
    const result = await provider.streamChat(
      {
        modelId: LOCAL_GEMMA_MODEL_ID,
        message: params.message,
        systemInstruction: systemParts.join('\n') || undefined,
        history,
        signal: params.signal,
        stream: true,
      },
      (event) => {
        if (event.type === 'meta') {
          params.onMeta?.({
            interactionId: event.interactionId ?? '',
            model: event.modelId ?? LOCAL_GEMMA_MODEL_ID,
            provider: 'local-gemma',
          });
        } else if (event.type === 'delta' && event.text) {
          params.onDelta(event.text);
        }
      }
    );
    recordModelCall(LOCAL_GEMMA_MODEL_ID, Date.now() - startedAt, false);
    return {
      interactionId: result.interactionId,
      fullText: result.text,
      provider: 'local-gemma',
      model: result.modelId || LOCAL_GEMMA_MODEL_ID,
    };
  } catch (err) {
    const normalized = provider.normalizeError(err);
    if (normalized.code === 'CANCELLED') {
      throw new DOMException(normalized.message, 'AbortError');
    }
    recordModelCall(LOCAL_GEMMA_MODEL_ID, Date.now() - startedAt, true);
    throw new AiServiceError(normalized.code, normalized.message);
  }
}
