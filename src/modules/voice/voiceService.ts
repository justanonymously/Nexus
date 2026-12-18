import {
  apiUrl,
  isNativeTtsAvailable,
  speakNativeTts,
  stopNativeTts,
} from '../../core/nativeBridge';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstanceLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: ((ev: Event) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: ((ev: Event) => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    (typeof window !== 'undefined' && 'speechSynthesis' in window) ||
    isNativeTtsAvailable()
  );
}

export function mapSpeechError(errorCode: string): {
  code: string;
  message: string;
  isPermissionError: boolean;
} {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return {
        code: errorCode,
        message:
          'Microphone permission was denied. Allow microphone access in Android Chrome site settings to use voice commands.',
        isPermissionError: true,
      };
    case 'audio-capture':
      return {
        code: errorCode,
        message:
          'No microphone input was detected. Make sure no other app is locking the microphone.',
        isPermissionError: false,
      };
    case 'no-speech':
      return {
        code: errorCode,
        message: 'No speech detected. Tap the microphone and speak clearly.',
        isPermissionError: false,
      };
    case 'network':
      return {
        code: errorCode,
        message:
          'Speech recognition requires an active network connection on this device.',
        isPermissionError: false,
      };
    case 'language-not-supported':
      return {
        code: errorCode,
        message:
          'Selected speech language is unavailable on this device. Try switching language in Settings.',
        isPermissionError: false,
      };
    case 'aborted':
      return {
        code: errorCode,
        message: 'Voice capture stopped.',
        isPermissionError: false,
      };
    default:
      return {
        code: errorCode || 'speech-error',
        message: `Speech recognition error (${errorCode || 'unknown'}).`,
        isPermissionError: false,
      };
  }
}

export interface PushToTalkCallbacks {
  language: string;
  onStart?: () => void;
  onInterim?: (transcript: string) => void;
  onFinal?: (transcript: string) => void;
  onError?: (err: { code: string; message: string; isPermissionError: boolean }) => void;
  onEnd?: () => void;
}

export interface PushToTalkSession {
  stop: () => void;
  abort: () => void;
}

export function startPushToTalk(
  callbacks: PushToTalkCallbacks
): PushToTalkSession | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    callbacks.onError?.({
      code: 'unsupported',
      message:
        'Speech recognition is unavailable in this browser. Use Android Chrome or a future native Kotlin build.',
      isPermissionError: false,
    });
    return null;
  }

  const recognition = new Ctor();
  recognition.lang = callbacks.language || 'en-US';
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  let finalized = false;
  let latestTranscript = '';

  recognition.onstart = () => {
    callbacks.onStart?.();
  };

  recognition.onresult = (event) => {
    let interim = '';
    let finalChunk = '';

    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const text = result?.[0]?.transcript ?? '';
      if (result?.isFinal) {
        finalChunk += text;
      } else {
        interim += text;
      }
    }

    const combined = (finalChunk || interim).trim();
    if (combined) {
      latestTranscript = combined;
      callbacks.onInterim?.(combined);
    }

    if (finalChunk.trim() && !finalized) {
      finalized = true;
      callbacks.onFinal?.(finalChunk.trim());
    }
  };

  recognition.onerror = (event) => {
    if (event.error === 'aborted' && finalized) return;
    callbacks.onError?.(mapSpeechError(event.error));
  };

  recognition.onend = () => {
    if (!finalized && latestTranscript.trim()) {
      finalized = true;
      callbacks.onFinal?.(latestTranscript.trim());
    }
    callbacks.onEnd?.();
  };

  try {
    recognition.start();
  } catch (err) {
    callbacks.onError?.({
      code: 'start-failed',
      message:
        err instanceof Error
          ? err.message
          : 'Could not start speech recognition.',
      isPermissionError: false,
    });
    return null;
  }

  return {
    stop: () => {
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors if already ended
      }
    },
    abort: () => {
      try {
        recognition.abort();
      } catch {
        // Ignore abort errors
      }
    },
  };
}

function sanitizeForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface SpeakOptions {
  text: string;
  language: string;
  rate: number;
  pitch: number;
  ttsEngine?: 'gemini-male' | 'device-tts';
  geminiVoice?: 'Charon' | 'Fenrir' | 'Puck';
  voiceProfile?: 'jarvis-male' | 'synthetic-robotic' | 'custom';
  selectedVoiceURI?: string;
  preferMale?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

const MALE_VOICE_HINTS = [
  'male',
  'daniel',
  'david',
  'mark',
  'george',
  'arthur',
  'ryan',
  'alex',
  'guy',
  'andrew',
  'christopher',
  'eric',
  'liam',
  'oliver',
  'james',
  'tpd',
  'iom',
  'iol',
  'rjs',
  'enc',
  'end',
];

let sharedAudioEl: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let activeTtsAbort: AbortController | null = null;

// Live voice energy tracking for 60fps reactive Core Brain visualization
let audioCtx: AudioContext | null = null;
let analyserNode: AnalyserNode | null = null;
let analyserData: Uint8Array<ArrayBuffer> | null = null;
let audioSourceConnected = false;

let isSpeakingActive = false;
let nativeSpeechEndAt = 0;
let speechStartedAt = 0;
let speechRateFactor = 1.0;
let lastBoundaryAt = 0;
let syllableImpulse = 0;
let activeWordCount = 0;

function ensureAudioAnalyser(el: HTMLAudioElement): void {
  if (typeof window === 'undefined' || audioSourceConnected) return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtx) {
      audioCtx = new AudioCtx();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {
        // Ignore autoplay resume errors
      });
    }
    if (!analyserNode) {
      analyserNode = audioCtx.createAnalyser();
      analyserNode.fftSize = 64;
      analyserNode.smoothingTimeConstant = 0.72;
      analyserData = new Uint8Array(new ArrayBuffer(analyserNode.frequencyBinCount));
    }
    const source = audioCtx.createMediaElementSource(el);
    source.connect(analyserNode);
    analyserNode.connect(audioCtx.destination);
    audioSourceConnected = true;
  } catch {
    // Web Audio tap is optional; cadence envelope remains active as fallback
  }
}

function beginSpeechEnvelope(text: string, rate: number): void {
  isSpeakingActive = true;
  speechStartedAt = performance.now();
  speechRateFactor = Math.max(0.65, Math.min(1.5, rate || 1.0));
  activeWordCount = Math.max(1, text.split(/\s+/).filter(Boolean).length);
  syllableImpulse = 0.92;
  lastBoundaryAt = speechStartedAt;
}

function endSpeechEnvelope(): void {
  isSpeakingActive = false;
  nativeSpeechEndAt = 0;
  syllableImpulse = 0;
}

export function getCurrentVoiceEnergy(): number {
  const now = performance.now();

  if (
    sharedAudioEl &&
    !sharedAudioEl.paused &&
    !sharedAudioEl.ended &&
    sharedAudioEl.currentTime > 0 &&
    analyserNode &&
    analyserData
  ) {
    try {
      analyserNode.getByteFrequencyData(analyserData);
      let sum = 0;
      const bins = Math.min(16, analyserData.length);
      for (let i = 0; i < bins; i++) {
        sum += analyserData[i] ?? 0;
      }
      const avg = sum / Math.max(1, bins) / 255;
      const boosted = Math.min(1, avg * 1.95);
      if (boosted > 0.04) {
        return boosted;
      }
    } catch {
      // Fallback to cadence below
    }
  }

  const nativeActive = nativeSpeechEndAt > Date.now();
  if (!isSpeakingActive && !nativeActive) {
    return 0;
  }

  const elapsedSec = Math.max(0, (now - speechStartedAt) / 1000);
  const sinceBoundary = Math.max(0, (now - lastBoundaryAt) / 1000);
  const decayedImpulse = syllableImpulse * Math.exp(-sinceBoundary * 5.2);

  // Realistic multi-syllable speech cadence modulation
  const syllableRate = (3.4 + (activeWordCount % 3) * 0.45) * speechRateFactor;
  const phraseWave =
    0.5 +
    0.28 * Math.sin(elapsedSec * syllableRate * Math.PI) +
    0.16 * Math.sin(elapsedSec * (syllableRate * 1.73) * Math.PI + 0.9) +
    0.12 * Math.cos(elapsedSec * 2.1);

  return Math.min(1, Math.max(0.18, phraseWave * 0.72 + decayedImpulse * 0.48));
}

// Tiny 1-sample silent WAV so Android Chrome unlocks the Audio element on user tap
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

export function unlockAudioPlayback(): void {
  if (typeof window === 'undefined') return;
  try {
    if (!sharedAudioEl) {
      sharedAudioEl = new Audio();
    }
    if (sharedAudioEl.paused && !sharedAudioEl.src) {
      sharedAudioEl.src = SILENT_WAV_DATA_URI;
      void sharedAudioEl.play().catch(() => {
        // Ignore unlock rejection
      });
    }
  } catch {
    // Ignore audio unlock errors
  }
}

function hasBrowserSpeechSynthesis(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    Boolean(window.speechSynthesis)
  );
}

export function getAvailableVoices(): SpeechSynthesisVoice[] {
  if (!hasBrowserSpeechSynthesis()) return [];
  try {
    const list = window.speechSynthesis.getVoices();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function subscribeVoicesChanged(callback: () => void): () => void {
  if (!hasBrowserSpeechSynthesis()) return () => {};
  try {
    const synth = window.speechSynthesis;
    const handler = () => callback();
    synth.addEventListener?.('voiceschanged', handler);
    return () => {
      try {
        synth.removeEventListener?.('voiceschanged', handler);
      } catch {
        // Ignore listener removal errors
      }
    };
  } catch {
    return () => {};
  }
}

function isLikelyMaleVoice(voice: SpeechSynthesisVoice): boolean {
  const haystack = `${voice.name} ${voice.voiceURI}`.toLowerCase();
  return MALE_VOICE_HINTS.some((hint) => haystack.includes(hint));
}

export function pickPreferredVoice(
  voices: SpeechSynthesisVoice[],
  language: string,
  selectedVoiceURI?: string,
  preferMale = true
): SpeechSynthesisVoice | undefined {
  if (voices.length === 0) return undefined;

  if (selectedVoiceURI) {
    const manual = voices.find((v) => v.voiceURI === selectedVoiceURI);
    if (manual) return manual;
  }

  const targetLang = (language || 'en-US').toLowerCase();
  const langPrefix = targetLang.split('-')[0] ?? 'en';

  const exactLangVoices = voices.filter((v) => v.lang.toLowerCase() === targetLang);
  const prefixLangVoices = voices.filter((v) =>
    v.lang.toLowerCase().startsWith(langPrefix)
  );

  if (preferMale) {
    const exactMale = exactLangVoices.find(isLikelyMaleVoice);
    if (exactMale) return exactMale;

    const prefixMale = prefixLangVoices.find(isLikelyMaleVoice);
    if (prefixMale) return prefixMale;
  }

  return exactLangVoices[0] ?? prefixLangVoices[0] ?? voices[0];
}

export function stopSpeaking(): void {
  endSpeechEnvelope();
  if (activeTtsAbort) {
    activeTtsAbort.abort();
    activeTtsAbort = null;
  }
  if (sharedAudioEl) {
    try {
      sharedAudioEl.pause();
      sharedAudioEl.currentTime = 0;
    } catch {
      // Ignore pause errors
    }
  }
  if (activeAudioUrl) {
    URL.revokeObjectURL(activeAudioUrl);
    activeAudioUrl = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore cancel errors
    }
  }
  stopNativeTts();
}

function speakWithDeviceTts(
  cleaned: string,
  options: SpeakOptions & { flush?: boolean }
): boolean {
  const flush = options.flush !== false;
  if (isNativeTtsAvailable()) {
    const rate = Math.min(1.5, Math.max(0.6, options.rate || 1.02));
    const pitch = Math.min(1.4, Math.max(0.5, options.pitch || 0.78));
    const started = speakNativeTts(cleaned, rate, pitch, flush);
    if (started) {
      const durationMs = Math.min(12_000, Math.max(850, Math.round((cleaned.length * 58) / rate)));
      beginSpeechEnvelope(cleaned, rate);
      nativeSpeechEndAt = Date.now() + durationMs;
      options.onStart?.();
      window.setTimeout(() => {
        if (Date.now() >= nativeSpeechEndAt - 40) {
          endSpeechEnvelope();
        }
        options.onEnd?.();
      }, durationMs);
      return true;
    }
  }

  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    options.onError?.('Text-to-speech is not supported on this device.');
    return false;
  }

  try {
    if (flush) {
      window.speechSynthesis.cancel();
    }
    const utterance = new SpeechSynthesisUtterance(cleaned);
    utterance.lang = options.language || 'en-US';
    utterance.rate = Math.min(1.6, Math.max(0.6, options.rate || 1.02));
    utterance.pitch = Math.min(1.4, Math.max(0.45, options.pitch || 0.78));

    const voices = getAvailableVoices();
    const chosen = pickPreferredVoice(
      voices,
      utterance.lang,
      options.selectedVoiceURI,
      options.preferMale ?? true
    );
    if (chosen) {
      utterance.voice = chosen;
    }

    utterance.onstart = () => {
      beginSpeechEnvelope(cleaned, utterance.rate);
      options.onStart?.();
    };
    utterance.onboundary = () => {
      syllableImpulse = 0.96;
      lastBoundaryAt = performance.now();
    };
    utterance.onend = () => {
      endSpeechEnvelope();
      options.onEnd?.();
    };
    utterance.onerror = (ev) => {
      endSpeechEnvelope();
      if (ev.error === 'interrupted' || ev.error === 'canceled') {
        options.onEnd?.();
        return;
      }
      options.onError?.(`Text-to-speech error (${ev.error}).`);
    };

    window.speechSynthesis.speak(utterance);
    return true;
  } catch (err) {
    endSpeechEnvelope();
    options.onError?.(
      err instanceof Error ? err.message : 'Unable to play spoken response.'
    );
    return false;
  }
}

async function speakWithGeminiMale(
  cleaned: string,
  options: SpeakOptions
): Promise<void> {
  const controller = new AbortController();
  activeTtsAbort = controller;

  const style =
    options.voiceProfile === 'synthetic-robotic'
      ? 'Deep, measured, calm synthetic robotic male AI assistant'
      : 'Calm, refined, slightly synthetic male AI assistant';

  try {
    const res = await fetch(apiUrl('/api/voice/tts'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        text: cleaned,
        voice: options.geminiVoice ?? 'Charon',
        language: options.language || 'en-US',
        style,
      }),
    });

    if (!res.ok) {
      throw new Error(`TTS HTTP ${res.status}`);
    }

    const blob = await res.blob();
    if (controller.signal.aborted) return;

    if (!sharedAudioEl) {
      sharedAudioEl = new Audio();
    }
    ensureAudioAnalyser(sharedAudioEl);
    if (activeAudioUrl) {
      URL.revokeObjectURL(activeAudioUrl);
    }
    const url = URL.createObjectURL(blob);
    activeAudioUrl = url;

    sharedAudioEl.src = url;
    sharedAudioEl.playbackRate = Math.min(1.4, Math.max(0.75, options.rate || 1.0));

    sharedAudioEl.onplay = () => {
      beginSpeechEnvelope(cleaned, sharedAudioEl?.playbackRate ?? 1.0);
      options.onStart?.();
    };
    sharedAudioEl.onended = () => {
      endSpeechEnvelope();
      if (activeAudioUrl === url) {
        URL.revokeObjectURL(url);
        activeAudioUrl = null;
      }
      options.onEnd?.();
    };
    sharedAudioEl.onerror = () => {
      endSpeechEnvelope();
      options.onEnd?.();
    };

    beginSpeechEnvelope(cleaned, options.rate || 1.0);
    options.onStart?.();
    await sharedAudioEl.play();
  } catch (err) {
    endSpeechEnvelope();
    if (err instanceof DOMException && err.name === 'AbortError') {
      options.onEnd?.();
      return;
    }
    // Fallback cleanly to local device TTS if offline or Gemini TTS failed
    if (isSpeechSynthesisSupported()) {
      speakWithDeviceTts(cleaned, options);
    } else {
      options.onError?.(
        err instanceof Error ? err.message : 'Unable to synthesize male voice.'
      );
      options.onEnd?.();
    }
  } finally {
    if (activeTtsAbort === controller) {
      activeTtsAbort = null;
    }
  }
}

export function speakText(options: SpeakOptions): boolean {
  const cleaned = sanitizeForSpeech(options.text);
  if (!cleaned) {
    options.onEnd?.();
    return false;
  }

  stopSpeaking();

  const useGeminiMale =
    (options.ttsEngine ?? 'device-tts') === 'gemini-male' &&
    (typeof navigator === 'undefined' || navigator.onLine);

  if (useGeminiMale) {
    void speakWithGeminiMale(cleaned, options);
    return true;
  }

  return speakWithDeviceTts(cleaned, { ...options, flush: true });
}

export function createStreamingSpeechController(
  baseOptions: Omit<SpeakOptions, 'text'>
): {
  pushDelta: (delta: string) => void;
  finish: (fullText: string) => void;
  cancel: () => void;
} {
  let buffer = '';
  let sentFirstChunk = false;
  let cancelled = false;
  const isDeviceInstant = (baseOptions.ttsEngine ?? 'device-tts') !== 'gemini-male';

  const emitChunk = (rawChunk: string) => {
    if (cancelled) return;
    const cleaned = sanitizeForSpeech(rawChunk);
    if (!cleaned || cleaned.length < 3) return;
    const flush = !sentFirstChunk;
    sentFirstChunk = true;
    beginSpeechEnvelope(cleaned, baseOptions.rate || 1.02);
    if (flush) {
      baseOptions.onStart?.();
    }
    speakWithDeviceTts(cleaned, {
      ...baseOptions,
      text: cleaned,
      flush,
      onStart: flush ? baseOptions.onStart : undefined,
      onEnd: undefined,
    });
  };

  return {
    pushDelta: (delta: string) => {
      if (cancelled || !isDeviceInstant) return;
      buffer += delta;
      // Flush complete sentences immediately while Gemini keeps streaming
      let match: RegExpExecArray | null;
      while ((match = /^([\s\S]*?(?:[.!?]+|\n+))\s+([\s\S]*)$/.exec(buffer)) !== null) {
        const sentence = match[1];
        const rest = match[2];
        if (sentence.trim().length >= 8) {
          emitChunk(sentence);
          buffer = rest;
        } else {
          break;
        }
      }
    },
    finish: (fullText: string) => {
      if (cancelled) return;
      if (!isDeviceInstant) {
        speakText({ ...baseOptions, text: fullText });
        return;
      }
      if (buffer.trim()) {
        emitChunk(buffer);
        buffer = '';
      }
      if (!sentFirstChunk && fullText.trim()) {
        speakText({ ...baseOptions, text: fullText });
        return;
      }
      window.setTimeout(() => {
        if (!cancelled) {
          endSpeechEnvelope();
          baseOptions.onEnd?.();
        }
      }, 950);
    },
    cancel: () => {
      cancelled = true;
      buffer = '';
      endSpeechEnvelope();
    },
  };
}
