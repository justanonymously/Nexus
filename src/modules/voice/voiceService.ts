import {
  apiUrl,
  cancelNativeVoiceListening,
  getNativeVoiceCapabilities,
  hasNativeRuntimePermission,
  isNativeAndroidApk,
  isNativeTtsAvailable,
  requestNativeRuntimePermission,
  speakNativeTtsWithOptions,
  stopNativeForegroundVoiceSession,
  stopNativeTts,
  stopNativeVoiceListening,
  startNativeVoiceListening,
  subscribeNativeEvents,
} from '../../core/nativeBridge';
import { getApiAuthHeaders, handleBackendUnauthorized } from '../../core/apiAuth';
import {
  detectSpokenLanguage,
  type DetectedSpokenLanguage,
} from './voiceLanguage';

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
  if (getSpeechRecognitionCtor() !== null) return true;
  if (isNativeAndroidApk()) {
    const caps = getNativeVoiceCapabilities();
    return Boolean(caps?.speechRecognitionAvailable);
  }
  return false;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    (typeof window !== 'undefined' && 'speechSynthesis' in window) ||
    isNativeTtsAvailable()
  );
}

export interface VoiceEngineCapabilities {
  isApk: boolean;
  asrBackend: 'native-android' | 'web-speech' | 'unavailable';
  ttsBackend: 'native-android-tts' | 'web-speech-synthesis' | 'unavailable';
  speechRecognitionAvailable: boolean;
  speechSynthesisAvailable: boolean;
  microphonePermission: 'granted' | 'denied' | 'prompt' | 'unknown';
  foregroundVoiceSupported: boolean;
  foregroundVoiceRunning: boolean;
  activeSessionId: string | null;
  supportedLanguages: string[];
}

export function getVoiceEngineCapabilities(): VoiceEngineCapabilities {
  const isApk = isNativeAndroidApk();
  const nativeCaps = isApk ? getNativeVoiceCapabilities() : null;
  const webSpeechAvail = getSpeechRecognitionCtor() !== null;
  const nativeSpeechAvail = Boolean(nativeCaps?.speechRecognitionAvailable);

  const asrBackend: VoiceEngineCapabilities['asrBackend'] = nativeSpeechAvail
    ? 'native-android'
    : webSpeechAvail
      ? 'web-speech'
      : 'unavailable';

  const ttsBackend: VoiceEngineCapabilities['ttsBackend'] = isNativeTtsAvailable()
    ? 'native-android-tts'
    : typeof window !== 'undefined' && 'speechSynthesis' in window
      ? 'web-speech-synthesis'
      : 'unavailable';

  const micPerm: VoiceEngineCapabilities['microphonePermission'] = nativeCaps
    ? nativeCaps.microphoneGranted
      ? 'granted'
      : 'denied'
    : webSpeechAvail
      ? 'prompt'
      : 'unknown';

  return {
    isApk,
    asrBackend,
    ttsBackend,
    speechRecognitionAvailable: nativeSpeechAvail || webSpeechAvail,
    speechSynthesisAvailable: isSpeechSynthesisSupported(),
    microphonePermission: micPerm,
    foregroundVoiceSupported: Boolean(isApk && nativeCaps?.speechRecognitionAvailable),
    foregroundVoiceRunning: Boolean(nativeCaps?.foregroundVoiceRunning),
    activeSessionId: activeSessionHandle?.sessionId ?? null,
    supportedLanguages: ['auto', 'en-US', 'en-IN', 'hi-IN'],
  };
}

export function mapSpeechError(errorCode: string): {
  code: string;
  message: string;
  isPermissionError: boolean;
} {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
    case 'PERMISSION_DENIED':
      return {
        code: errorCode,
        message:
          'Microphone permission was denied. Allow microphone access in Settings to use voice commands.',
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
          'Selected speech language is unavailable on this device. Try switching language in Voice Settings.',
        isPermissionError: false,
      };
    case 'SESSION_ALREADY_ACTIVE':
      return {
        code: errorCode,
        message: 'Another voice listening session is already active.',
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
  silenceMs?: number;
  vadSensitivity?: number;
  foregroundSession?: boolean;
  preventDuplicate?: boolean;
  onStart?: () => void;
  onInterim?: (transcript: string, meta?: { detectedLanguage?: DetectedSpokenLanguage }) => void;
  onFinal?: (transcript: string, meta?: { detectedLanguage?: DetectedSpokenLanguage; confidence?: number }) => void;
  onVoiceLevel?: (level: number) => void;
  onError?: (err: { code: string; message: string; isPermissionError: boolean }) => void;
  onEnd?: () => void;
}

export interface PushToTalkSession {
  sessionId: string;
  backend: 'native-android' | 'web-speech';
  stop: () => void;
  abort: () => void;
}

let activeSessionHandle: {
  sessionId: string;
  cleanup: (reason: 'stop' | 'abort') => void;
} | null = null;

let activeListeningEnergy = 0;

export function getActiveListeningSessionId(): string | null {
  return activeSessionHandle?.sessionId ?? null;
}

export function stopActiveListeningSession(): void {
  if (activeSessionHandle) {
    const h = activeSessionHandle;
    activeSessionHandle = null;
    h.cleanup('abort');
  }
}

export function startPushToTalk(
  callbacks: PushToTalkCallbacks
): PushToTalkSession | null {
  if (activeSessionHandle) {
    if (callbacks.preventDuplicate) {
      callbacks.onError?.(mapSpeechError('SESSION_ALREADY_ACTIVE'));
      return null;
    }
    stopActiveListeningSession();
  }

  const sessionId = `vsess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const caps = getVoiceEngineCapabilities();

  if (caps.asrBackend === 'native-android') {
    if (caps.microphonePermission !== 'granted' && !hasNativeRuntimePermission('microphone')) {
      const grantedNow = requestNativeRuntimePermission('microphone');
      if (!grantedNow) {
        callbacks.onError?.({
          code: 'PERMISSION_DENIED',
          message:
            'Microphone permission requested. Allow Microphone access in the Android prompt and tap the mic again.',
          isPermissionError: true,
        });
        return null;
      }
    }
    let settled = false;
    let unsubNative: (() => void) | null = null;
    let silenceTimer: ReturnType<typeof setTimeout> | null = null;
    let latestPartial = '';

    const cleanupNative = (invokeEnd: boolean) => {
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
      if (unsubNative) {
        unsubNative();
        unsubNative = null;
      }
      activeListeningEnergy = 0;
      if (activeSessionHandle?.sessionId === sessionId) {
        activeSessionHandle = null;
      }
      if (invokeEnd) callbacks.onEnd?.();
    };

    const resetSilenceTimer = () => {
      if (silenceTimer) clearTimeout(silenceTimer);
      const ms = Math.max(600, Math.min(5000, callbacks.silenceMs ?? 1500));
      silenceTimer = setTimeout(() => {
        if (!settled && latestPartial.trim()) {
          stopNativeVoiceListening();
        }
      }, ms);
    };

    unsubNative = subscribeNativeEvents((eventType, data) => {
      const eventSid = typeof data.sessionId === 'string' ? data.sessionId : '';
      if (eventSid && eventSid !== sessionId) return;

      if (eventType === 'voice_rms') {
        const lvl = Number(data.level ?? 0);
        if (Number.isFinite(lvl)) {
          activeListeningEnergy = Math.max(0, Math.min(1, lvl));
          callbacks.onVoiceLevel?.(activeListeningEnergy);
        }
        return;
      }

      if (eventType === 'voice_partial') {
        const text = String(data.transcript ?? '').trim();
        if (text) {
          latestPartial = text;
          const langDet = detectSpokenLanguage(text);
          callbacks.onInterim?.(text, { detectedLanguage: langDet.detected });
          resetSilenceTimer();
        }
        return;
      }

      if (eventType === 'voice_final') {
        if (settled) return;
        settled = true;
        const text = String(data.transcript ?? latestPartial).trim();
        const confidence = typeof data.confidence === 'number' ? data.confidence : 0.85;
        cleanupNative(false);
        if (text) {
          const langDet = detectSpokenLanguage(text);
          callbacks.onFinal?.(text, { detectedLanguage: langDet.detected, confidence });
        }
        callbacks.onEnd?.();
        return;
      }

      if (eventType === 'voice_error') {
        if (settled) return;
        settled = true;
        const errCode = String(data.code ?? 'speech-error');
        const mapped = mapSpeechError(errCode);
        const msg =
          typeof data.message === 'string' && data.message.trim()
            ? data.message
            : mapped.message;
        cleanupNative(false);
        callbacks.onError?.({ ...mapped, message: msg });
        callbacks.onEnd?.();
        return;
      }

      if (eventType === 'voice_state') {
        const st = String(data.state ?? '');
        if (st === 'listening') {
          callbacks.onStart?.();
        } else if (st === 'idle' && !settled && data.detail === 'user-stop') {
          settled = true;
          const text = latestPartial.trim();
          cleanupNative(false);
          if (text) {
            const langDet = detectSpokenLanguage(text);
            callbacks.onFinal?.(text, { detectedLanguage: langDet.detected });
          }
          callbacks.onEnd?.();
        }
      }
    });

    const started = startNativeVoiceListening({
      sessionId,
      language: callbacks.language || 'en-US',
      silenceMs: callbacks.silenceMs ?? 1500,
      foregroundSession: Boolean(callbacks.foregroundSession),
    });

    if (!started || !started.ok) {
      cleanupNative(false);
      const errCode = started?.errorCode ?? 'start-failed';
      const mapped = mapSpeechError(errCode);
      callbacks.onError?.({
        ...mapped,
        message: started?.errorMessage || mapped.message,
      });
      return null;
    }

    const session: PushToTalkSession = {
      sessionId,
      backend: 'native-android',
      stop: () => {
        stopNativeVoiceListening();
      },
      abort: () => {
        settled = true;
        cancelNativeVoiceListening();
        if (callbacks.foregroundSession) {
          stopNativeForegroundVoiceSession();
        }
        cleanupNative(true);
      },
    };

    activeSessionHandle = {
      sessionId,
      cleanup: (reason) => {
        if (reason === 'stop') session.stop();
        else session.abort();
      },
    };
    callbacks.onStart?.();
    return session;
  }

  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    callbacks.onError?.({
      code: 'unsupported',
      message: isNativeAndroidApk()
        ? 'Native Android speech recognizer unavailable on this device. Use text input below.'
        : 'Speech recognition is unavailable in this browser. Use Chrome or the text command bar.',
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
  let silenceTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (silenceTimer) {
      clearTimeout(silenceTimer);
      silenceTimer = null;
    }
  };

  const bumpSilenceWatchdog = () => {
    clearTimer();
    const silenceMs = Math.max(600, Math.min(5000, callbacks.silenceMs ?? 1500));
    silenceTimer = setTimeout(() => {
      if (!finalized && latestTranscript.trim()) {
        try {
          recognition.stop();
        } catch {
          // Ignore stop race
        }
      }
    }, silenceMs);
  };

  recognition.onstart = () => {
    activeListeningEnergy = 0.25;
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
      activeListeningEnergy = Math.min(1, 0.35 + (combined.length % 7) * 0.08);
      callbacks.onVoiceLevel?.(activeListeningEnergy);
      const det = detectSpokenLanguage(combined);
      callbacks.onInterim?.(combined, { detectedLanguage: det.detected });
      bumpSilenceWatchdog();
    }

    if (finalChunk.trim() && !finalized) {
      finalized = true;
      clearTimer();
      activeListeningEnergy = 0;
      const finalText = finalChunk.trim();
      const det = detectSpokenLanguage(finalText);
      const conf = event.results[event.resultIndex]?.[0]?.confidence;
      if (activeSessionHandle?.sessionId === sessionId) {
        activeSessionHandle = null;
      }
      callbacks.onFinal?.(finalText, {
        detectedLanguage: det.detected,
        confidence: typeof conf === 'number' && conf > 0 ? conf : 0.85,
      });
    }
  };

  recognition.onerror = (event) => {
    clearTimer();
    activeListeningEnergy = 0;
    if (activeSessionHandle?.sessionId === sessionId) {
      activeSessionHandle = null;
    }
    if (event.error === 'aborted' && finalized) return;
    callbacks.onError?.(mapSpeechError(event.error));
  };

  recognition.onend = () => {
    clearTimer();
    activeListeningEnergy = 0;
    if (activeSessionHandle?.sessionId === sessionId) {
      activeSessionHandle = null;
    }
    if (!finalized && latestTranscript.trim()) {
      finalized = true;
      const finalText = latestTranscript.trim();
      const det = detectSpokenLanguage(finalText);
      callbacks.onFinal?.(finalText, { detectedLanguage: det.detected });
    }
    callbacks.onEnd?.();
  };

  try {
    recognition.start();
  } catch (err) {
    clearTimer();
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

  const session: PushToTalkSession = {
    sessionId,
    backend: 'web-speech',
    stop: () => {
      clearTimer();
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors if already ended
      }
    },
    abort: () => {
      clearTimer();
      activeListeningEnergy = 0;
      if (activeSessionHandle?.sessionId === sessionId) {
        activeSessionHandle = null;
      }
      try {
        recognition.abort();
      } catch {
        // Ignore abort errors
      }
    },
  };

  activeSessionHandle = {
    sessionId,
    cleanup: (reason) => {
      if (reason === 'stop') session.stop();
      else session.abort();
    },
  };

  return session;
}

export function sanitizeForSpeech(raw: string): string {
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
  volume?: number;
  ttsEngine?: 'gemini-male' | 'device-tts';
  geminiVoice?: 'Charon' | 'Fenrir' | 'Puck';
  voiceProfile?: 'jarvis-male' | 'synthetic-robotic' | 'custom';
  selectedVoiceURI?: string;
  preferMale?: boolean;
  allowDuplicate?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

export type VoicePlaybackStatus = 'idle' | 'loading' | 'speaking' | 'paused';

export interface VoicePlaybackSnapshot {
  status: VoicePlaybackStatus;
  playbackId: string | null;
  activeText: string;
  charIndex: number;
  language: string;
  volume: number;
  rate: number;
}

let playbackSnapshot: VoicePlaybackSnapshot = {
  status: 'idle',
  playbackId: null,
  activeText: '',
  charIndex: 0,
  language: 'en-US',
  volume: 1.0,
  rate: 1.02,
};

const playbackListeners = new Set<(snap: VoicePlaybackSnapshot) => void>();

function updatePlaybackSnapshot(patch: Partial<VoicePlaybackSnapshot>): void {
  playbackSnapshot = { ...playbackSnapshot, ...patch };
  for (const cb of [...playbackListeners]) {
    try {
      cb(playbackSnapshot);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getVoicePlaybackState(): VoicePlaybackSnapshot {
  return { ...playbackSnapshot };
}

export function subscribeVoicePlaybackState(
  handler: (snap: VoicePlaybackSnapshot) => void
): () => void {
  playbackListeners.add(handler);
  handler(getVoicePlaybackState());
  return () => {
    playbackListeners.delete(handler);
  };
}

let lastSpokenKey = '';
let lastSpokenAt = 0;

export function resetSpokenDeduplication(): void {
  lastSpokenKey = '';
  lastSpokenAt = 0;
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
let activeCallbacks: { onEnd?: () => void; onError?: (msg: string) => void } = {};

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
  if (activeListeningEnergy > 0.05) {
    return activeListeningEnergy;
  }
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
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return;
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

export function pauseSpeaking(): boolean {
  if (playbackSnapshot.status !== 'speaking') return false;
  let paused = false;

  if (sharedAudioEl && !sharedAudioEl.paused && !sharedAudioEl.ended) {
    try {
      sharedAudioEl.pause();
      paused = true;
    } catch {
      // Ignore pause error
    }
  }
  if (!paused && hasBrowserSpeechSynthesis()) {
    try {
      window.speechSynthesis.pause?.();
      paused = true;
    } catch {
      // Ignore pause error
    }
  }
  if (paused) {
    isSpeakingActive = false;
    updatePlaybackSnapshot({ status: 'paused' });
  }
  return paused;
}

export function resumeSpeaking(): boolean {
  if (playbackSnapshot.status !== 'paused') return false;
  let resumed = false;

  if (sharedAudioEl && sharedAudioEl.paused && sharedAudioEl.src && !sharedAudioEl.ended) {
    try {
      void sharedAudioEl.play();
      resumed = true;
    } catch {
      // Ignore play error
    }
  }
  if (!resumed && hasBrowserSpeechSynthesis()) {
    try {
      window.speechSynthesis.resume?.();
      resumed = true;
    } catch {
      // Ignore resume error
    }
  }
  if (resumed) {
    isSpeakingActive = true;
    updatePlaybackSnapshot({ status: 'speaking' });
  }
  return resumed;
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
    try {
      URL.revokeObjectURL(activeAudioUrl);
    } catch {
      // Ignore revoke errors
    }
    activeAudioUrl = null;
  }
  if (hasBrowserSpeechSynthesis()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore cancel errors
    }
  }
  stopNativeTts();
  const prevEnd = activeCallbacks.onEnd;
  activeCallbacks = {};
  if (playbackSnapshot.status !== 'idle') {
    updatePlaybackSnapshot({
      status: 'idle',
      playbackId: null,
      charIndex: 0,
    });
    prevEnd?.();
  }
}

export function interruptSpeech(): void {
  stopSpeaking();
}

function speakWithDeviceTts(
  cleaned: string,
  options: SpeakOptions & { flush?: boolean; playbackId?: string }
): boolean {
  const flush = options.flush !== false;
  const vol = Math.min(1, Math.max(0, options.volume ?? 1.0));
  const rate = Math.min(1.6, Math.max(0.6, options.rate || 1.02));
  const pitch = Math.min(1.4, Math.max(0.45, options.pitch || 0.78));
  const playbackId = options.playbackId ?? `tts-${Date.now()}`;

  if (isNativeTtsAvailable()) {
    const started = speakNativeTtsWithOptions(
      cleaned,
      rate,
      pitch,
      vol,
      options.language || 'en-US',
      flush
    );
    if (started) {
      const durationMs = Math.min(14_000, Math.max(850, Math.round((cleaned.length * 58) / rate)));
      beginSpeechEnvelope(cleaned, rate);
      nativeSpeechEndAt = Date.now() + durationMs;
      updatePlaybackSnapshot({
        status: 'speaking',
        playbackId,
        activeText: cleaned,
        charIndex: 0,
        language: options.language || 'en-US',
        volume: vol,
        rate,
      });
      options.onStart?.();
      if (typeof window !== 'undefined') {
        window.setTimeout(() => {
          if (Date.now() >= nativeSpeechEndAt - 40) {
            endSpeechEnvelope();
            if (playbackSnapshot.playbackId === playbackId) {
              updatePlaybackSnapshot({
                status: 'idle',
                playbackId: null,
                charIndex: cleaned.length,
              });
            }
          }
          options.onEnd?.();
        }, durationMs);
      }
      return true;
    }
  }

  if (!hasBrowserSpeechSynthesis()) {
    updatePlaybackSnapshot({ status: 'idle', playbackId: null });
    options.onError?.('Text-to-speech is not supported on this device.');
    return false;
  }

  try {
    if (flush) {
      window.speechSynthesis.cancel();
    }
    const Ctor =
      typeof SpeechSynthesisUtterance !== 'undefined'
        ? SpeechSynthesisUtterance
        : ((window as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance })
            .SpeechSynthesisUtterance);
    if (!Ctor) {
      updatePlaybackSnapshot({ status: 'idle', playbackId: null });
      options.onError?.('SpeechSynthesisUtterance unavailable.');
      return false;
    }

    const utterance = new Ctor(cleaned);
    utterance.lang = options.language || 'en-US';
    utterance.rate = rate;
    utterance.pitch = pitch;
    utterance.volume = vol;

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
      updatePlaybackSnapshot({
        status: 'speaking',
        playbackId,
        activeText: cleaned,
        charIndex: 0,
        language: utterance.lang,
        volume: vol,
        rate,
      });
      options.onStart?.();
    };
    utterance.onboundary = (ev) => {
      syllableImpulse = 0.96;
      lastBoundaryAt = performance.now();
      if (typeof ev.charIndex === 'number' && playbackSnapshot.playbackId === playbackId) {
        updatePlaybackSnapshot({ charIndex: ev.charIndex });
      }
    };
    utterance.onend = () => {
      endSpeechEnvelope();
      if (playbackSnapshot.playbackId === playbackId) {
        updatePlaybackSnapshot({
          status: 'idle',
          playbackId: null,
          charIndex: cleaned.length,
        });
      }
      options.onEnd?.();
    };
    utterance.onerror = (ev) => {
      endSpeechEnvelope();
      if (playbackSnapshot.playbackId === playbackId) {
        updatePlaybackSnapshot({ status: 'idle', playbackId: null });
      }
      if (ev.error === 'interrupted' || ev.error === 'canceled') {
        options.onEnd?.();
        return;
      }
      options.onError?.(`Text-to-speech error (${ev.error}).`);
    };

    updatePlaybackSnapshot({
      status: 'speaking',
      playbackId,
      activeText: cleaned,
      charIndex: 0,
      language: utterance.lang,
      volume: vol,
      rate,
    });
    window.speechSynthesis.speak(utterance);
    return true;
  } catch (err) {
    endSpeechEnvelope();
    updatePlaybackSnapshot({ status: 'idle', playbackId: null });
    options.onError?.(
      err instanceof Error ? err.message : 'Unable to play spoken response.'
    );
    return false;
  }
}

async function speakWithGeminiMale(
  cleaned: string,
  options: SpeakOptions & { playbackId: string }
): Promise<void> {
  const controller = new AbortController();
  activeTtsAbort = controller;
  const vol = Math.min(1, Math.max(0, options.volume ?? 1.0));
  const rate = Math.min(1.4, Math.max(0.75, options.rate || 1.0));

  updatePlaybackSnapshot({
    status: 'loading',
    playbackId: options.playbackId,
    activeText: cleaned,
    charIndex: 0,
    language: options.language || 'en-US',
    volume: vol,
    rate,
  });

  const style =
    options.voiceProfile === 'synthetic-robotic'
      ? 'Deep, measured, calm synthetic robotic male AI assistant'
      : 'Calm, refined, slightly synthetic male AI assistant';

  try {
    const res = await fetch(apiUrl('/api/voice/tts'), {
      method: 'POST',
      headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
      signal: controller.signal,
      body: JSON.stringify({
        text: cleaned,
        voice: options.geminiVoice ?? 'Charon',
        language: options.language || 'en-US',
        style,
      }),
    });

    if (!res.ok) {
      if (res.status === 401) {
        handleBackendUnauthorized('AUTH_REQUIRED');
      }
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
    sharedAudioEl.playbackRate = rate;
    sharedAudioEl.volume = vol;

    sharedAudioEl.onplay = () => {
      beginSpeechEnvelope(cleaned, sharedAudioEl?.playbackRate ?? 1.0);
      updatePlaybackSnapshot({ status: 'speaking' });
      options.onStart?.();
    };
    sharedAudioEl.ontimeupdate = () => {
      if (
        sharedAudioEl &&
        Number.isFinite(sharedAudioEl.duration) &&
        sharedAudioEl.duration > 0 &&
        playbackSnapshot.playbackId === options.playbackId
      ) {
        const pct = sharedAudioEl.currentTime / sharedAudioEl.duration;
        updatePlaybackSnapshot({ charIndex: Math.round(cleaned.length * pct) });
      }
    };
    sharedAudioEl.onended = () => {
      endSpeechEnvelope();
      if (activeAudioUrl === url) {
        URL.revokeObjectURL(url);
        activeAudioUrl = null;
      }
      if (playbackSnapshot.playbackId === options.playbackId) {
        updatePlaybackSnapshot({
          status: 'idle',
          playbackId: null,
          charIndex: cleaned.length,
        });
      }
      options.onEnd?.();
    };
    sharedAudioEl.onerror = () => {
      endSpeechEnvelope();
      if (playbackSnapshot.playbackId === options.playbackId) {
        updatePlaybackSnapshot({ status: 'idle', playbackId: null });
      }
      options.onEnd?.();
    };

    beginSpeechEnvelope(cleaned, rate);
    updatePlaybackSnapshot({ status: 'speaking' });
    options.onStart?.();
    await sharedAudioEl.play();
  } catch (err) {
    endSpeechEnvelope();
    if (err instanceof DOMException && err.name === 'AbortError') {
      updatePlaybackSnapshot({ status: 'idle', playbackId: null });
      options.onEnd?.();
      return;
    }
    // Fallback cleanly to local device TTS if offline or Gemini TTS failed
    if (isSpeechSynthesisSupported()) {
      speakWithDeviceTts(cleaned, options);
    } else {
      updatePlaybackSnapshot({ status: 'idle', playbackId: null });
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

  // Prevent speaking duplicate identical response back-to-back
  const dedupKey = `${options.language || 'en-US'}::${cleaned.toLowerCase()}`;
  const now = Date.now();
  if (
    !options.allowDuplicate &&
    lastSpokenKey === dedupKey &&
    now - lastSpokenAt < 2500
  ) {
    options.onEnd?.();
    return false;
  }
  lastSpokenKey = dedupKey;
  lastSpokenAt = now;

  stopSpeaking();

  const playbackId = `tts-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  activeCallbacks = { onEnd: options.onEnd, onError: options.onError };

  const useGeminiMale =
    (options.ttsEngine ?? 'device-tts') === 'gemini-male' &&
    (typeof navigator === 'undefined' || navigator.onLine);

  if (useGeminiMale) {
    void speakWithGeminiMale(cleaned, { ...options, playbackId });
    return true;
  }

  return speakWithDeviceTts(cleaned, { ...options, flush: true, playbackId });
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
      if (typeof window !== 'undefined') {
        window.setTimeout(() => {
          if (!cancelled) {
            endSpeechEnvelope();
            baseOptions.onEnd?.();
          }
        }, 950);
      }
    },
    cancel: () => {
      cancelled = true;
      buffer = '';
      endSpeechEnvelope();
    },
  };
}
