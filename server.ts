import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const ALLOWED_MODELS = new Set(['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);

function hasValidServerKey(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim() ?? '';
  return key.length > 0 && key !== 'MY_GEMINI_API_KEY';
}

let cachedAiClient: GoogleGenAI | null = null;
let cachedAudioClient: GoogleGenAI | null = null;
let cachedApiKey = '';

function getGeminiClient(): GoogleGenAI {
  const currentKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!cachedAiClient || cachedApiKey !== currentKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey: currentKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedAudioClient = new GoogleGenAI({
      apiKey: currentKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedApiKey = currentKey;
  }
  return cachedAiClient;
}

function getAudioClient(): GoogleGenAI {
  getGeminiClient();
  return cachedAudioClient!;
}

function classifyGeminiError(err: unknown): {
  status: number;
  code: string;
  message: string;
} {
  const raw = err instanceof Error ? err.message : String(err);
  const upper = raw.toUpperCase();

  if (upper.includes('API_KEY_INVALID') || upper.includes('PERMISSION_DENIED') || upper.includes('403')) {
    return {
      status: 403,
      code: 'INVALID_KEY',
      message:
        'Gemini API key was rejected or invalid. Check GEMINI_API_KEY in AI Studio Settings > Secrets.',
    };
  }
  if (upper.includes('RESOURCE_EXHAUSTED') || upper.includes('429') || upper.includes('QUOTA')) {
    return {
      status: 429,
      code: 'QUOTA_EXCEEDED',
      message:
        'Gemini API rate limit or quota exceeded. Wait briefly or review your quota in AI Studio.',
    };
  }
  if (upper.includes('NOT_FOUND') || upper.includes('404')) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: 'Selected Gemini model is unavailable. Try switching to Gemini 3.5 Flash Lite in Settings.',
    };
  }
  return {
    status: 502,
    code: 'UPSTREAM_ERROR',
    message: `Gemini service error: ${raw}`,
  };
}

interface ChatHistoryTurn {
  role: 'user' | 'nexus';
  text: string;
}

interface ChatRequestBody {
  message?: string;
  model?: string;
  thinkingLevel?: 'low' | 'medium' | 'high';
  recentHistory?: ChatHistoryTurn[];
  memoryContext?: string[];
  personaContext?: string;
}

interface VisionRequestBody {
  imageBase64?: string;
  mimeType?: string;
  prompt?: string;
  model?: string;
  thinkingLevel?: 'low' | 'medium' | 'high';
}

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '8mb' }));

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (
      origin === 'https://appassets.androidplatform.net' ||
      origin === 'http://localhost' ||
      origin === 'capacitor://localhost' ||
      origin?.startsWith('https://ais-')
    ) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // System status & server-side Gemini readiness check.
  // Never exposes or logs the actual GEMINI_API_KEY value.
  app.get('/api/system/status', (_req, res) => {
    const geminiConfigured = hasValidServerKey();

    res.json({
      service: 'NEXUS Core Server',
      stage: 6,
      serverOnline: true,
      geminiKeyConfigured: geminiConfigured,
      aiEndpointReady: geminiConfigured,
      aiStageNote: geminiConfigured
        ? 'Stages 1–6 active: Gemini AI, Male Voice, Phone Control, Memory, Vision & Routines ready.'
        : 'Stages 1–6 ready, awaiting GEMINI_API_KEY in AI Studio Settings > Secrets.',
      timestamp: new Date().toISOString(),
    });
  });

  // Stage 2: Server-proxied streaming Gemini Interactions API endpoint
  app.post('/api/ai/chat', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({
        code: 'MISSING_KEY',
        message:
          'GEMINI_API_KEY is not configured on the server. Add it in AI Studio Settings > Secrets.',
      });
      return;
    }

    const body = (req.body ?? {}) as ChatRequestBody;
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      res.status(400).json({
        code: 'INVALID_REQUEST',
        message: 'Message text is required.',
      });
      return;
    }

    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : 'gemini-3.5-flash-lite';

    const historyTurns = Array.isArray(body.recentHistory)
      ? body.recentHistory
          .filter(
            (t) =>
              t &&
              (t.role === 'user' || t.role === 'nexus') &&
              typeof t.text === 'string' &&
              t.text.trim().length > 0
          )
          .slice(-8)
      : [];

    const inputSteps =
      historyTurns.length > 0
        ? [
            ...historyTurns.map((t) => ({
              type: t.role === 'user' ? ('user_input' as const) : ('model_output' as const),
              content: [{ type: 'text' as const, text: t.text }],
            })),
            {
              type: 'user_input' as const,
              content: [{ type: 'text' as const, text: message }],
            },
          ]
        : message;

    const memoryNotes = Array.isArray(body.memoryContext)
      ? body.memoryContext
          .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          .slice(0, 10)
          .map((m) => m.trim().slice(0, 240))
      : [];

    const personaNote =
      typeof body.personaContext === 'string' && body.personaContext.trim().length > 0
        ? body.personaContext.trim().slice(0, 1800)
        : '';

    const systemInstruction = [
      'You are NEXUS, a calm, concise, futuristic personal Android AI assistant.',
      'All NEXUS systems are active: AI Chat, Male Voice, Phone & App Control, Memory Vault, Vision, Schedules, Autonomous Screen Agent, Sensor Watchdog, and Phone Storage Manager.',
      'Never claim to have silently toggled Android Wi-Fi or Bluetooth without user confirmation unless using the explicit native screen automation.',
      'Keep replies crisp, structured, and mobile-friendly.',
      personaNote ? `NEXUS Evolving Identity & Operator Context:\n${personaNote}` : '',
      memoryNotes.length > 0
        ? `User-approved local memory context:\n- ${memoryNotes.join('\n- ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) {
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const hydrogenThinking =
      body.thinkingLevel === 'medium' || body.thinkingLevel === 'high'
        ? body.thinkingLevel
        : 'low';

    const generationConfig =
      requestedModel === 'gemini-3.5-flash-lite'
        ? { thinking_level: 'minimal' as const }
        : { thinking_level: hydrogenThinking };

    try {
      const ai = getGeminiClient();
      const stream = await ai.interactions.create(
        {
          model: requestedModel,
          input: inputSteps as Parameters<typeof ai.interactions.create>[0]['input'],
          system_instruction: systemInstruction,
          generation_config: generationConfig,
          store: false,
          stream: true,
        },
        { signal: abortController.signal }
      );

      let interactionId = '';
      for await (const event of stream) {
        if (abortController.signal.aborted) break;

        if (
          event.event_type === 'interaction.created' ||
          event.event_type === 'interaction.completed'
        ) {
          interactionId = event.interaction?.id ?? interactionId;
          if (interactionId) {
            writeEvent('meta', { interactionId, model: requestedModel });
          }
        } else if (
          event.event_type === 'step.delta' &&
          event.delta?.type === 'text' &&
          event.delta.text
        ) {
          writeEvent('delta', { text: event.delta.text });
        }
      }

      if (!abortController.signal.aborted) {
        writeEvent('done', { interactionId, model: requestedModel });
      }
      res.end();
    } catch (err) {
      if (abortController.signal.aborted) {
        res.end();
        return;
      }
      const classified = classifyGeminiError(err);
      writeEvent('error', {
        code: classified.code,
        message: classified.message,
      });
      res.end();
    }
  });

  // Stage 5: Server-proxied Gemini Multimodal Vision endpoint
  app.post('/api/ai/vision', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({
        code: 'MISSING_KEY',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const body = (req.body ?? {}) as VisionRequestBody;
    const rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
    const mimeType =
      typeof body.mimeType === 'string' && ALLOWED_IMAGE_MIMES.has(body.mimeType)
        ? body.mimeType
        : 'image/jpeg';
    const prompt =
      typeof body.prompt === 'string' && body.prompt.trim().length > 0
        ? body.prompt.trim().slice(0, 1000)
        : 'Describe what you see in this image clearly and read any important visible text.';

    if (!rawBase64) {
      res.status(400).json({
        code: 'INVALID_REQUEST',
        message: 'Image payload is required.',
      });
      return;
    }

    if (rawBase64.length > 6_500_000) {
      res.status(413).json({
        code: 'IMAGE_TOO_LARGE',
        message: 'Image payload is too large. Please pick a smaller image.',
      });
      return;
    }

    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : 'gemini-3.5-flash-lite';

    const hydrogenThinking =
      body.thinkingLevel === 'medium' || body.thinkingLevel === 'high'
        ? body.thinkingLevel
        : 'low';

    const generationConfig =
      requestedModel === 'gemini-3.5-flash-lite'
        ? { thinking_level: 'minimal' as const }
        : { thinking_level: hydrogenThinking };

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) {
        abortController.abort();
      }
    });

    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create(
        {
          model: requestedModel,
          input: [
            {
              type: 'image',
              mime_type: mimeType,
              data: rawBase64,
            },
            {
              type: 'text',
              text: prompt,
            },
          ],
          system_instruction:
            'You are NEXUS Vision. Be accurate, concise, and helpful on a mobile screen. Only state what is visibly present in the image; if text is unreadable, say so.',
          generation_config: generationConfig,
          store: false,
        },
        { signal: abortController.signal }
      );

      if (abortController.signal.aborted) return;

      const text = interaction.output_text?.trim() ?? '';
      res.json({
        text: text || 'Vision completed without returning text.',
        model: requestedModel,
      });
    } catch (err) {
      if (abortController.signal.aborted) return;
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({
        code: classified.code,
        message: classified.message,
      });
    }
  });

  // Stage 3: Server-proxied Gemini Male TTS endpoint (gemini-3.8-flash-lite-tts on v1beta)
  const ALLOWED_TTS_VOICES = new Set(['Charon', 'Fenrir', 'Puck']);
  app.post('/api/voice/tts', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({
        code: 'MISSING_KEY',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      text?: string;
      voice?: string;
      language?: string;
      style?: string;
    };

    const rawText = typeof body.text === 'string' ? body.text.trim() : '';
    if (!rawText) {
      res.status(400).json({ code: 'INVALID_REQUEST', message: 'Text is required.' });
      return;
    }

    const clippedText = rawText.slice(0, 1200);
    const voice =
      typeof body.voice === 'string' && ALLOWED_TTS_VOICES.has(body.voice)
        ? body.voice
        : 'Charon';
    const language =
      typeof body.language === 'string' && body.language.trim().length > 0
        ? body.language.trim()
        : 'en-US';
    const style =
      typeof body.style === 'string' && body.style.trim().length > 0
        ? body.style.trim()
        : 'Calm, refined, slightly synthetic male AI assistant';

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) {
        abortController.abort();
      }
    });

    try {
      const audioAi = getAudioClient();
      const interaction = await audioAi.interactions.create(
        {
          model: 'gemini-3.8-flash-lite-tts',
          input: [
            {
              type: 'text',
              text: clippedText,
              annotations: [
                {
                  type: 'speech_metadata',
                  style,
                },
              ],
            },
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [{ language, voice }],
          },
          store: false,
        },
        { signal: abortController.signal }
      );

      if (abortController.signal.aborted) {
        return;
      }

      const base64Audio = interaction.output_audio?.data;
      if (!base64Audio) {
        res.status(502).json({
          code: 'EMPTY_AUDIO',
          message: 'TTS model returned no audio payload.',
        });
        return;
      }

      const wavBuffer = Buffer.from(base64Audio, 'base64');
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Length', String(wavBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(wavBuffer);
    } catch (err) {
      if (abortController.signal.aborted) return;
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({
        code: classified.code,
        message: classified.message,
      });
    }
  });

  // Chaotic Brain Dump Multi-Task Decoupler endpoint
  app.post('/api/ai/decouple', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({
        code: 'MISSING_KEY',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const body = (req.body ?? {}) as { text?: string; model?: string };
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) {
      res.status(400).json({ code: 'INVALID_REQUEST', message: 'Brain dump text is required.' });
      return;
    }

    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : 'gemini-3.5-flash-lite';

    const decoupleSchema = {
      type: 'object',
      properties: {
        briefing: {
          type: 'string',
          description: 'A crisp 1-2 sentence NEXUS summary of the tasks identified.',
        },
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: [
                  'reminder',
                  'memory',
                  'whatsapp',
                  'sms',
                  'call',
                  'youtube',
                  'web_search',
                  'open_app',
                  'device',
                  'save_file',
                  'answer',
                ],
              },
              title: { type: 'string' },
              content: { type: 'string' },
              query: { type: 'string' },
              phoneNumber: { type: 'string' },
              minutesFromNow: { type: 'integer' },
              deviceAction: {
                type: 'string',
                enum: [
                  'torch_on',
                  'torch_off',
                  'air_gestures_on',
                  'air_gestures_off',
                  'sentry_on',
                  'sentry_off',
                  'volume_up',
                  'volume_down',
                  'mute',
                  'unmute',
                  'none',
                ],
              },
              value: { type: 'string' },
              folder: { type: 'string' },
              fileName: { type: 'string' },
              answer: { type: 'string' },
            },
            required: ['kind', 'title'],
          },
        },
      },
      required: ['briefing', 'tasks'],
    };

    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: requestedModel,
        input: text.slice(0, 4000),
        system_instruction:
          'You are the NEXUS Multi-Task Intent Decoupler. Parse messy, multi-part human speech or brain dumps into distinct, executable tasks. Always split independent items into separate tasks (e.g. a reminder, a memory note, a WhatsApp draft, a flashlight toggle, a YouTube song, a quick calculation/answer, or a file to save in Downloads/Documents). Leave unused optional fields empty.',
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: decoupleSchema,
        },
        generation_config:
          requestedModel === 'gemini-3.5-flash-lite'
            ? { thinking_level: 'minimal' }
            : { thinking_level: 'low' },
        store: false,
      });

      const raw = interaction.output_text?.trim() ?? '{}';
      const parsed = JSON.parse(raw) as { briefing?: string; tasks?: unknown[] };
      res.json({
        briefing: typeof parsed.briefing === 'string' ? parsed.briefing : 'Parsed tasks ready.',
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({
        code: classified.code,
        message: classified.message,
      });
    }
  });

  // Autonomous Screen Agent (Observe-Think-Act) Next-Step Planner
  app.post('/api/ai/agent-step', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({
        code: 'MISSING_KEY',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      goal?: string;
      stepIndex?: number;
      history?: string[];
      screenState?: unknown;
      model?: string;
    };

    const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
    if (!goal) {
      res.status(400).json({ code: 'INVALID_REQUEST', message: 'Agent goal is required.' });
      return;
    }

    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : 'gemini-3.5-flash-lite';

    const agentSchema = {
      type: 'object',
      properties: {
        thought: { type: 'string' },
        action: {
          type: 'string',
          enum: ['click', 'type', 'scroll', 'press_key', 'wait', 'done', 'fail'],
        },
        x: { type: 'number' },
        y: { type: 'number' },
        text: { type: 'string' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        key: { type: 'string', enum: ['home', 'back', 'recents', 'notifications'] },
        summary: { type: 'string' },
      },
      required: ['thought', 'action', 'summary'],
    };

    const historyLines = Array.isArray(body.history)
      ? body.history.slice(-10).map((h, i) => `${i + 1}. ${String(h)}`)
      : [];

    const screenJson = JSON.stringify(body.screenState ?? {}).slice(0, 14000);

    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: requestedModel,
        input: [
          `Goal: ${goal}`,
          `Step Index: ${Number(body.stepIndex ?? 0)}`,
          historyLines.length > 0 ? `Previous Steps:\n${historyLines.join('\n')}` : 'Previous Steps: None',
          `Live Accessibility Screen Nodes JSON:\n${screenJson}`,
        ].join('\n\n'),
        system_instruction:
          'You are the NEXUS Autonomous Android Screen Agent operating an Observe-Think-Act loop. Analyze the live Accessibility node tree (centerX, centerY, text, contentDescription, isClickable, isEditable) and pick the single safest next UI action to progress toward the user goal. Use "click" with centerX/centerY coordinates from a matching node, "type" to enter text into an editable field, "scroll" to scroll the list, "press_key" for home/back/recents, "wait" if the app is loading, "done" when the goal is visibly achieved, or "fail" if impossible.',
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: agentSchema,
        },
        generation_config:
          requestedModel === 'gemini-3.5-flash-lite'
            ? { thinking_level: 'minimal' }
            : { thinking_level: 'low' },
        store: false,
      });

      const raw = interaction.output_text?.trim() ?? '{}';
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      res.json(parsed);
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({
        code: classified.code,
        message: classified.message,
      });
    }
  });

  // NEXUS Self-Evolution Engine endpoint
  app.post('/api/ai/evolve', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({
        code: 'MISSING_KEY',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      currentProfile?: {
        coreIdentity?: string;
        operatorProfile?: string;
        agentProtocols?: string;
      };
      memories?: string[];
      recentHistory?: string[];
      model?: string;
    };

    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : 'gemini-3.5-flash-lite';

    const evolveSchema = {
      type: 'object',
      properties: {
        operatorProfile: { type: 'string' },
        agentProtocols: { type: 'string' },
        summary: { type: 'string' },
      },
      required: ['operatorProfile', 'agentProtocols', 'summary'],
    };

    const current = body.currentProfile ?? {};
    const memoriesList = Array.isArray(body.memories)
      ? body.memories.slice(0, 15).map((m) => `- ${String(m).slice(0, 220)}`)
      : [];
    const historyList = Array.isArray(body.recentHistory)
      ? body.recentHistory.slice(-12).map((h) => String(h).slice(0, 240))
      : [];

    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: requestedModel,
        input: [
          `Current Operator Profile:\n${String(current.operatorProfile ?? 'Standard NEXUS Operator')}`,
          `Current Agent Protocols:\n${String(current.agentProtocols ?? 'Be direct, concise, and action-first.')}`,
          memoriesList.length > 0 ? `Saved Memory Vault:\n${memoriesList.join('\n')}` : 'Saved Memory Vault: Empty',
          historyList.length > 0 ? `Recent Interactions:\n${historyList.join('\n')}` : 'Recent Interactions: None',
        ].join('\n\n'),
        system_instruction:
          'You are the NEXUS Self-Evolution Synthesizer. Distill durable user preferences, habits, preferred workflows, and communication rules from the operator memories and recent interactions into concise, structured updates to Operator Profile and Agent Protocols for NEXUS. Preserve existing verified facts, avoid hallucinating private data, and keep each field under 700 characters.',
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: evolveSchema,
        },
        generation_config:
          requestedModel === 'gemini-3.5-flash-lite'
            ? { thinking_level: 'minimal' }
            : { thinking_level: 'low' },
        store: false,
      });

      const raw = interaction.output_text?.trim() ?? '{}';
      const parsed = JSON.parse(raw) as {
        operatorProfile?: string;
        agentProtocols?: string;
        summary?: string;
      };
      res.json({
        operatorProfile: parsed.operatorProfile || current.operatorProfile || '',
        agentProtocols: parsed.agentProtocols || current.agentProtocols || '',
        summary: parsed.summary || 'Synthesized latest operator patterns into NEXUS profile.',
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({
        code: classified.code,
        message: classified.message,
      });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NEXUS server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start NEXUS server:', err);
  process.exit(1);
});
