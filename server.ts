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
  assistantName?: string;
  personalityTone?: string;
  responseVerbosity?: string;
  customInstructions?: string;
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

    const assistantName =
      typeof body.assistantName === 'string' && body.assistantName.trim()
        ? body.assistantName.trim().slice(0, 32)
        : 'NEXUS';
    const toneGuide =
      body.personalityTone === 'analytical'
        ? 'Tone: crisp, analytical, structured, data-first.'
        : body.personalityTone === 'concise'
          ? 'Tone: ultra-concise, direct, zero filler.'
          : body.personalityTone === 'warm'
            ? 'Tone: calm, supportive, approachable, articulate.'
            : body.personalityTone === 'witty'
              ? 'Tone: calm, sharp, subtly witty JARVIS-like banter without wasting words.'
              : 'Tone: calm, refined, intelligent, subtly witty JARVIS-inspired personal AI assistant.';
    const lengthGuide =
      body.responseVerbosity === 'short'
        ? 'Length: keep responses to 1-2 crisp sentences unless asked for detail.'
        : body.responseVerbosity === 'detailed'
          ? 'Length: provide thorough, structured answers with clear steps.'
          : 'Length: concise and balanced (2-4 crisp sentences or short numbered lines).';
    const customInstr =
      typeof body.customInstructions === 'string' && body.customInstructions.trim()
        ? `Owner Custom Instructions:\n${body.customInstructions.trim().slice(0, 800)}`
        : '';

    const systemInstruction = [
      `You are ${assistantName}, a calm, ultra-responsive futuristic personal Android AI assistant.`,
      toneGuide,
      lengthGuide,
      'All NEXUS systems are active: AI Chat, Voice, Phone & App Control, Memory Vault, Vision, Schedules, Autonomous Screen Agent, Live Screen Monitor, Sensor Watchdog, Multi-Agent Orchestrator, and Phone Storage Manager.',
      'Always reply in crisp, natural plain text sentences (or short 1. 2. numbered lines). NEVER use Markdown asterisks like **bold** or *bullets* so your output reads cleanly on mobile and in spoken voice.',
      'Never claim to have toggled restricted system radios without confirmation unless using explicit Android Accessibility actions.',
      customInstr,
      personaNote ? `${assistantName} Evolving Identity & Operator Context:\n${personaNote}` : '',
      memoryNotes.length > 0
        ? `User-approved local memory context:\n- ${memoryNotes.join('\n- ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const acceptHeader = String(req.headers.accept ?? '').toLowerCase();
    const wantsJsonOnly =
      (body as { stream?: boolean }).stream === false ||
      (acceptHeader.includes('application/json') &&
        !acceptHeader.includes('text/event-stream') &&
        !acceptHeader.includes('*/*'));

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) {
        abortController.abort();
      }
    });

    const hydrogenThinking =
      body.thinkingLevel === 'medium' || body.thinkingLevel === 'high'
        ? body.thinkingLevel
        : 'low';

    const generationConfig =
      requestedModel === 'gemini-3.5-flash-lite'
        ? { thinking_level: 'minimal' as const }
        : { thinking_level: hydrogenThinking };

    if (wantsJsonOnly) {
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
        let text = '';
        for await (const event of stream) {
          if (abortController.signal.aborted) break;
          if (
            event.event_type === 'interaction.created' ||
            event.event_type === 'interaction.completed'
          ) {
            interactionId = event.interaction?.id ?? interactionId;
          } else if (
            event.event_type === 'step.delta' &&
            event.delta?.type === 'text' &&
            event.delta.text
          ) {
            text += event.delta.text;
          }
        }
        if (!res.writableEnded) {
          res.json({ text, reply: text, interactionId, model: requestedModel });
        }
      } catch (err) {
        if (!abortController.signal.aborted && !res.writableEnded) {
          const classified = classifyGeminiError(err);
          res.status(classified.status).json({
            code: classified.code,
            message: classified.message,
          });
        }
      }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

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
          enum: [
            'launch_app',
            'open_url',
            'click',
            'type',
            'scroll',
            'press_key',
            'clear_recents',
            'wait',
            'done',
            'fail',
          ],
        },
        appName: { type: 'string' },
        url: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        text: { type: 'string' },
        submit: { type: 'boolean' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        key: { type: 'string', enum: ['home', 'back', 'recents', 'notifications'] },
        summary: { type: 'string' },
      },
      required: ['thought', 'action', 'summary'],
    };

    const historyLines = Array.isArray(body.history)
      ? body.history.slice(-12).map((h, i) => `${i + 1}. ${String(h)}`)
      : [];

    const screenJson = JSON.stringify(body.screenState ?? {}).slice(0, 15500);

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
        system_instruction: [
          'You are the NEXUS Autonomous Multi-Step Android Screen Agent operating an Observe-Think-Act loop.',
          'Analyze the active packageName and Accessibility node tree (text, contentDescription, viewId, isClickable, isEditable, centerX, centerY) and return the single best next action.',
          'Available actions:',
          '- "launch_app" (set appName, e.g. "Brave", "YouTube", "Chrome", "WhatsApp", "Settings"): Use whenever the target app is not open yet (especially if packageName is still com.nexus.assistant).',
          '- "open_url" (set url, e.g. "https://m.youtube.com"): Opens a website directly or switches browser tab.',
          '- "click" (set x=centerX, y=centerY from a matching node, and optionally text=button label as fallback): Tap icons, search bars, video thumbnails, "Close all", etc.',
          '- "type" (set text, and submit=true to hit search/enter): Enters text into the active input/address/search bar. NOTE: If no editable field is visible on screen yet (like YouTube web before opening search), click the Search icon/bar first!',
          '- "scroll" (direction up/down/left/right): Scroll to reveal elements.',
          '- "press_key" (key: home/back/recents/notifications): System navigation.',
          '- "clear_recents": Opens Recent Apps and automatically taps Clear/Close all.',
          '- "wait": Only if a page/video is visibly loading.',
          '- "done": ONLY when ALL sub-steps of the goal are visibly completed on screen (e.g., video is playing or page opened AND searched). Never stop early after just opening step 1!',
          '- "fail": Only if genuinely impossible after retries.',
          'Example 4-step workflow ("Open brave and search youtube then search tutor song and play"):',
          '1) If not in com.brave.browser -> launch_app("Brave").',
          '2) In Brave -> click URL bar (viewId url_bar) or type("youtube.com", submit=true) into URL bar.',
          '3) Once on YouTube page -> click YouTube Search button/icon.',
          '4) When search box is open -> type("tutor song", submit=true).',
          '5) When search results load -> click the top video result card to play it, then mark "done" once the video player is open.',
        ].join('\n'),
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: agentSchema,
        },
        generation_config: { thinking_level: 'minimal' },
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

  // Live Screen Monitor & Autonomous Watch-Rule Evaluator
  app.post('/api/ai/monitor-step', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({
        code: 'MISSING_KEY',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      directive?: string;
      recentActions?: string[];
      screenState?: unknown;
    };

    const directive = typeof body.directive === 'string' ? body.directive.trim() : '';
    if (!directive) {
      res.status(400).json({ code: 'INVALID_REQUEST', message: 'Monitor directive is required.' });
      return;
    }

    const monitorSchema = {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['none', 'click', 'type', 'scroll', 'press_key', 'launch_app', 'open_url', 'speak'],
        },
        x: { type: 'number' },
        y: { type: 'number' },
        text: { type: 'string' },
        submit: { type: 'boolean' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        key: { type: 'string', enum: ['home', 'back', 'recents', 'notifications'] },
        appName: { type: 'string' },
        url: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['action', 'reason'],
    };

    const screenJson = JSON.stringify(body.screenState ?? {}).slice(0, 12000);
    const recentList = Array.isArray(body.recentActions)
      ? body.recentActions.slice(-5).join('\n')
      : 'None';

    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: [
          `Active Live Watch Directive: ${directive}`,
          `Recent Actions Already Taken:\n${recentList}`,
          `Current Foreground Screen Snapshot:\n${screenJson}`,
        ].join('\n\n'),
        system_instruction:
          'You are the NEXUS Live Screen Monitor. You observe live Android screen snapshots continuously and ONLY take action when the current screen clearly matches the user watch directive. If the screen does NOT require action right now (or an action was just performed on this exact state), return action="none". Be decisive and ultra-concise.',
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: monitorSchema,
        },
        generation_config: { thinking_level: 'minimal' },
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

  // NEXUS 2.0: Automatic Conversational Memory Extractor
  app.post('/api/ai/memory-extract', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({ code: 'MISSING_KEY', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    const body = (req.body ?? {}) as { userMessage?: string; assistantReply?: string; model?: string };
    const userMessage = typeof body.userMessage === 'string' ? body.userMessage.trim() : '';
    if (userMessage.length < 8) {
      res.json({ memories: [] });
      return;
    }
    const memorySchema = {
      type: 'object',
      properties: {
        memories: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              content: { type: 'string' },
              category: {
                type: 'string',
                enum: [
                  'fact',
                  'preference',
                  'behavioral',
                  'goal',
                  'project',
                  'skill',
                  'procedural',
                  'app-context',
                  'device-context',
                  'insight',
                  'correction',
                  'workflow',
                  'event',
                ],
              },
              importance: { type: 'integer' },
              confidence: { type: 'number' },
            },
            required: ['title', 'content', 'category'],
          },
        },
      },
      required: ['memories'],
    };
    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        input: `User said: "${userMessage.slice(0, 1200)}"\nAssistant replied: "${String(body.assistantReply ?? '').slice(0, 800)}"`,
        system_instruction:
          'Extract ONLY durable, useful facts, preferences, corrections, goals, projects, or recurring workflows worth saving long-term about the user. Ignore greetings, one-off commands, temporary chit-chat, and never invent facts. If nothing is worth remembering, return {"memories":[]}.',
        response_format: { type: 'text', mime_type: 'application/json', schema: memorySchema },
        generation_config: { thinking_level: 'minimal' },
        store: false,
      });
      const parsed = JSON.parse(interaction.output_text?.trim() || '{"memories":[]}') as { memories?: unknown[] };
      res.json({ memories: Array.isArray(parsed.memories) ? parsed.memories.slice(0, 4) : [] });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({ code: classified.code, message: classified.message });
    }
  });

  // NEXUS 2.0: Multi-Agent Goal Orchestrator
  app.post('/api/ai/orchestrate', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({ code: 'MISSING_KEY', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    const body = (req.body ?? {}) as { goal?: string; model?: string; contextHints?: string[] };
    const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
    if (!goal) {
      res.status(400).json({ code: 'INVALID_REQUEST', message: 'Goal is required.' });
      return;
    }
    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : 'gemini-3.5-flash-lite';
    const planSchema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              agent: {
                type: 'string',
                enum: [
                  'orchestrator',
                  'research',
                  'memory',
                  'phone',
                  'planning',
                  'vision',
                  'voice',
                  'coding',
                  'diagnostic',
                  'verification',
                ],
              },
              action: { type: 'string' },
              detail: { type: 'string' },
            },
            required: ['agent', 'action', 'detail'],
          },
        },
      },
      required: ['summary', 'steps'],
    };
    try {
      const ai = getGeminiClient();
      const hints = Array.isArray(body.contextHints) ? body.contextHints.slice(0, 6).join('\n- ') : '';
      const interaction = await ai.interactions.create({
        model: requestedModel,
        input: `Goal: ${goal.slice(0, 1200)}\n${hints ? `Context Hints:\n- ${hints}` : ''}`,
        system_instruction:
          'You are the NEXUS 2.0 Main Orchestrator. Decompose the user goal into 3 to 6 concrete sequential steps assigned to the right specialized agent (planning, memory, phone, research, vision, voice, coding, diagnostic, verification). End with a verification step.',
        response_format: { type: 'text', mime_type: 'application/json', schema: planSchema },
        generation_config: { thinking_level: requestedModel === 'gemini-3.5-flash-lite' ? 'minimal' : 'low' },
        store: false,
      });
      const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as { summary?: string; steps?: unknown[] };
      res.json({
        summary: parsed.summary || 'Multi-agent plan ready.',
        steps: Array.isArray(parsed.steps) ? parsed.steps : [],
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({ code: classified.code, message: classified.message });
    }
  });

  // NEXUS 2.1 Phase 4.1: Intelligent Task Planner (strictly plan-only JSON schema)
  app.post('/api/ai/plan', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({ code: 'MISSING_KEY', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    const body = (req.body ?? {}) as {
      request?: string;
      model?: string;
      isNativeAndroid?: boolean;
      isOnline?: boolean;
      memoryHints?: string[];
    };
    const userRequest = typeof body.request === 'string' ? body.request.trim() : '';
    if (!userRequest) {
      res.status(400).json({ code: 'INVALID_REQUEST', message: 'Task request is required.' });
      return;
    }
    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : 'gemini-3.5-flash-lite';

    const toolEnum = [
      'memory.search',
      'ai.chat',
      'ai.vision',
      'device.diagnostics',
      'device.torch',
      'device.volume',
      'device.brightness',
      'device.settings',
      'app.launch',
      'app.youtube',
      'app.spotify',
      'app.maps',
      'app.roblox',
      'screen.agent',
      'schedule.reminder',
      'evolution.proposal',
      'verify.outcome',
      'user.clarify',
    ];

    const intelligentPlanSchema = {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        objective: { type: 'string' },
        priority: { type: 'string', enum: ['critical', 'high', 'normal', 'low'] },
        priorityReason: { type: 'string' },
        deadlineText: { type: 'string' },
        requiredActions: { type: 'array', items: { type: 'string' } },
        constraints: { type: 'array', items: { type: 'string' } },
        clarificationsNeeded: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string' },
              reason: { type: 'string' },
              field: { type: 'string', enum: ['target', 'time', 'app', 'scope', 'confirmation', 'detail'] },
              required: { type: 'boolean' },
            },
            required: ['question', 'reason', 'field', 'required'],
          },
        },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              objective: { type: 'string' },
              agent: {
                type: 'string',
                enum: [
                  'orchestrator', 'research', 'memory', 'phone', 'planning',
                  'vision', 'voice', 'coding', 'diagnostic', 'verification',
                ],
              },
              requiredTool: { type: 'string', enum: toolEnum },
              dependencies: { type: 'array', items: { type: 'string' } },
              expectedResult: { type: 'string' },
              note: { type: 'string' },
            },
            required: ['id', 'objective', 'agent', 'requiredTool', 'dependencies', 'expectedResult'],
          },
        },
      },
      required: ['summary', 'objective', 'priority', 'priorityReason', 'requiredActions', 'constraints', 'clarificationsNeeded', 'steps'],
    };

    try {
      const ai = getGeminiClient();
      const hints = Array.isArray(body.memoryHints) ? body.memoryHints.slice(0, 6).join('\n- ') : '';
      const envNote = `Platform: ${body.isNativeAndroid ? 'Native Android APK (com.nexus.assistant)' : 'Web/PWA Browser (hardware tools require APK)'}`;
      const interaction = await ai.interactions.create({
        model: requestedModel,
        input: `User Request: ${userRequest.slice(0, 1500)}\n${envNote}\n${hints ? `Memory Context Hints:\n- ${hints}` : ''}`,
        system_instruction:
          'You are the NEXUS 2.1 Intelligent Task Planner (PLAN-ONLY — never claim anything was executed). Analyze the user objective, classify priority, extract any deadline/constraints, avoid unnecessary steps, and produce an ordered DAG of 2 to 8 concrete steps with unique IDs (s1, s2, ...), requiredTool strictly from the enum, accurate dependencies (only reference earlier IDs; leave [] for steps that can run independently in parallel), and verifiable expectedResult. Only include clarificationsNeeded when genuinely missing critical info or resolving contradictions. Always end actionable multi-step plans with a verify.outcome step.',
        response_format: { type: 'text', mime_type: 'application/json', schema: intelligentPlanSchema },
        generation_config: { thinking_level: requestedModel === 'gemini-3.5-flash-lite' ? 'minimal' : 'low' },
        store: false,
      });
      const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as Record<string, unknown>;
      res.json(parsed);
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({ code: classified.code, message: classified.message });
    }
  });

  // NEXUS 2.0: Self-Evolution Center Source-Level Proposal Analyzer (Repo-Aware)
  function getProjectFileTree(rootDir: string, maxFiles = 120): string[] {
    const ignoreDirs = new Set(['node_modules', 'dist', '.git', 'build', '.gradle', 'aistudio']);
    const results: string[] = [];
    const walk = (dir: string, relBase: string) => {
      if (results.length >= maxFiles) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (results.length >= maxFiles) break;
        if (ignoreDirs.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(full, rel);
        } else if (/\.(ts|tsx|css|html|json|kt|kts|xml|yml|yaml|md)$/i.test(entry.name)) {
          results.push(rel);
        }
      }
    };
    walk(rootDir, '');
    return results.sort();
  }

  app.post('/api/ai/evolution-plan', async (req, res) => {
    if (!hasValidServerKey()) {
      res.status(503).json({ code: 'MISSING_KEY', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    const body = (req.body ?? {}) as { prompt?: string; model?: string };
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ code: 'INVALID_REQUEST', message: 'Improvement prompt is required.' });
      return;
    }
    const requestedModel =
      typeof body.model === 'string' && ALLOWED_MODELS.has(body.model)
        ? body.model
        : 'gemini-3.5-flash-lite';
    const repoFiles = getProjectFileTree(__dirname, 120);
    const repoSet = new Set(repoFiles);

    const evoSchema = {
      type: 'object',
      properties: {
        track: { type: 'string', enum: ['memory', 'personality', 'workflow', 'source-code', 'apk-build'] },
        summary: { type: 'string' },
        affectedModules: { type: 'array', items: { type: 'string' } },
        risks: { type: 'array', items: { type: 'string' } },
        verificationSteps: { type: 'array', items: { type: 'string' } },
        patchPreview: { type: 'string' },
      },
      required: ['track', 'summary', 'affectedModules', 'risks', 'verificationSteps', 'patchPreview'],
    };
    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: requestedModel,
        input: [
          `Requested NEXUS improvement:\n${prompt.slice(0, 1500)}`,
          `ACTUAL EXISTING REPOSITORY FILES (choose real paths from this list whenever modifying existing code):\n${repoFiles.join('\n')}`,
        ].join('\n\n'),
        system_instruction:
          'You are the NEXUS 2.0 Self-Evolution Coding & Architecture Agent. Classify whether this request is a memory, personality, workflow, source-code, or apk-build update. Use EXACT existing file paths from the repository file list provided. Only invent a new path when creating a brand-new module is truly necessary. Output compatibility risks, verification steps, and a concise reviewable diff preview. Never claim code is already deployed or executed.',
        response_format: { type: 'text', mime_type: 'application/json', schema: evoSchema },
        generation_config: { thinking_level: requestedModel === 'gemini-3.5-flash-lite' ? 'minimal' : 'low' },
        store: false,
      });
      const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as {
        track?: string;
        summary?: string;
        affectedModules?: unknown[];
        risks?: unknown[];
        verificationSteps?: unknown[];
        patchPreview?: string;
      };
      const allPaths = Array.isArray(parsed.affectedModules)
        ? parsed.affectedModules.map((p) => String(p).replace(/^\.?\//, '').trim()).filter(Boolean)
        : [];
      const existingFiles = allPaths.filter((p) => repoSet.has(p));
      const proposedNewFiles = allPaths.filter((p) => !repoSet.has(p));

      res.json({
        track: parsed.track || 'source-code',
        summary: parsed.summary || 'Proposal generated for controlled review.',
        affectedModules: allPaths,
        existingFiles,
        proposedNewFiles,
        repoFilesScanned: repoFiles.length,
        risks: Array.isArray(parsed.risks) ? parsed.risks.map(String) : [],
        verificationSteps: Array.isArray(parsed.verificationSteps) ? parsed.verificationSteps.map(String) : [],
        patchPreview: typeof parsed.patchPreview === 'string' ? parsed.patchPreview : '',
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.status).json({ code: classified.code, message: classified.message });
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
