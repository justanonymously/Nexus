/**
 * NEXUS Phase 4.9 — Advanced Voice Intelligence Test Suite
 *
 * Covers:
 *  1. Web Speech API real-time partial transcription, VAD/silence timeout & final result
 *  2. Native Android SpeechRecognizer bridge events (voice_rms, voice_partial, voice_final)
 *  3. Multilingual detection & locale resolution (English, Hindi Devanagari, Hinglish, Auto)
 *  4. Voice command intent classification, corrections, voice-controls & approval gates
 *  5. TTS playback controls (speak, pause, resume, stop/interrupt, charIndex sync, dedup)
 *  6. Conversational context continuity (Hindi/Hinglish/English short replies across voice & text)
 *  7. Permission denial handling & auto-rearm disarm
 *  8. Lifecycle cleanup (handleLifecyclePause & dispose)
 *  9. Duplicate listening session prevention
 * 10. PWA honest ASR unavailable fallback & explicit consent + bounded voice history
 */

import assert from 'node:assert/strict';
import {
  classifyMultilingualShortReply,
  detectSpokenLanguage,
  resolveResponseVoiceLocale,
  resolveSpeechLocale,
} from '../src/modules/voice/voiceLanguage';
import { analyzeVoiceTurn } from '../src/modules/voice/voiceCommandEngine';
import {
  getActiveListeningSessionId,
  getVoiceEngineCapabilities,
  getVoicePlaybackState,
  interruptSpeech,
  isSpeechRecognitionSupported,
  mapSpeechError,
  pauseSpeaking,
  resetSpokenDeduplication,
  resumeSpeaking,
  speakText,
  startPushToTalk,
  stopActiveListeningSession,
  stopSpeaking,
  subscribeVoicePlaybackState,
  type VoicePlaybackSnapshot,
} from '../src/modules/voice/voiceService';
import { voiceSessionManager } from '../src/modules/voice/voiceSessionManager';
import { resolveContextualReply } from '../src/modules/conversation/contextResolver';
import type { ConversationMessage } from '../src/modules/conversation/conversationTypes';

interface TestCase {
  name: string;
  run: () => Promise<void> | void;
}

const tests: TestCase[] = [];
function test(name: string, run: () => Promise<void> | void) {
  tests.push({ name, run });
}

interface MockSpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  startCount: number;
  stopCount: number;
  abortCount: number;
  onstart: ((ev: unknown) => void) | null;
  onresult: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onend: ((ev: unknown) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
  emitInterim: (transcript: string) => void;
  emitFinal: (transcript: string, confidence?: number) => void;
  emitError: (error: string) => void;
}

function installVoiceEnvironment(options?: {
  withWebSpeech?: boolean;
  withSpeechSynthesis?: boolean;
  nexusNative?: Record<string, unknown>;
}) {
  const store = new Map<string, string>();
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const createdRecognizers: MockSpeechRecognitionInstance[] = [];
  const spokenUtterances: Array<{
    text: string;
    lang: string;
    rate: number;
    pitch: number;
    volume: number;
    onstart?: () => void;
    onboundary?: (ev: { charIndex: number }) => void;
    onend?: () => void;
    onerror?: (ev: { error: string }) => void;
  }> = [];
  let synthPaused = false;
  let synthCancelledCount = 0;

  class MockCustomEvent<T = unknown> {
    type: string;
    detail: T;
    constructor(type: string, init?: { detail?: T }) {
      this.type = type;
      this.detail = init?.detail as T;
    }
  }

  class MockSpeechRecognition implements MockSpeechRecognitionInstance {
    lang = 'en-US';
    continuous = false;
    interimResults = true;
    maxAlternatives = 1;
    startCount = 0;
    stopCount = 0;
    abortCount = 0;
    onstart: ((ev: unknown) => void) | null = null;
    onresult: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    onend: ((ev: unknown) => void) | null = null;

    constructor() {
      createdRecognizers.push(this);
    }

    start() {
      this.startCount++;
      this.onstart?.({});
    }
    stop() {
      this.stopCount++;
      this.onend?.({});
    }
    abort() {
      this.abortCount++;
      this.onend?.({});
    }
    emitInterim(transcript: string) {
      this.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: {
            isFinal: false,
            length: 1,
            0: { transcript, confidence: 0.7 },
          },
        },
      });
    }
    emitFinal(transcript: string, confidence = 0.92) {
      this.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: {
            isFinal: true,
            length: 1,
            0: { transcript, confidence },
          },
        },
      });
    }
    emitError(error: string) {
      this.onerror?.({ error });
    }
  }

  class MockUtterance {
    text: string;
    lang = 'en-US';
    rate = 1;
    pitch = 1;
    volume = 1;
    voice: unknown = null;
    onstart?: () => void;
    onboundary?: (ev: { charIndex: number }) => void;
    onend?: () => void;
    onerror?: (ev: { error: string }) => void;
    constructor(text: string) {
      this.text = text;
    }
  }

  const winObj: Record<string, unknown> = {
    localStorage: {
      clear: () => store.clear(),
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
    },
    location: { hostname: options?.nexusNative ? 'appassets.androidplatform.net' : 'localhost' },
    NexusNative: options?.nexusNative,
    setTimeout,
    clearTimeout,
    addEventListener: (type: string, cb: (ev: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener: (type: string, cb: (ev: unknown) => void) => {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent: (ev: { type: string }) => {
      const set = listeners.get(ev.type);
      if (set) {
        for (const cb of [...set]) cb(ev);
      }
      return true;
    },
  };

  if (options?.withWebSpeech) {
    winObj.SpeechRecognition = MockSpeechRecognition;
  }

  if (options?.withSpeechSynthesis) {
    winObj.SpeechSynthesisUtterance = MockUtterance;
    winObj.speechSynthesis = {
      getVoices: () => [
        { name: 'Google US English Male', voiceURI: 'male-en-us', lang: 'en-US' },
        { name: 'Google हिन्दी', voiceURI: 'hi-in', lang: 'hi-IN' },
      ],
      speak: (utt: MockUtterance) => {
        spokenUtterances.push(utt);
        utt.onstart?.();
      },
      pause: () => {
        synthPaused = true;
      },
      resume: () => {
        synthPaused = false;
      },
      cancel: () => {
        synthCancelledCount++;
      },
    };
  }

  (globalThis as unknown as { CustomEvent?: unknown }).CustomEvent = MockCustomEvent;
  (globalThis as unknown as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance =
    options?.withSpeechSynthesis ? MockUtterance : undefined;
  (globalThis as unknown as { window?: unknown }).window = winObj;

  return {
    createdRecognizers,
    spokenUtterances,
    getSynthState: () => ({ synthPaused, synthCancelledCount }),
    emitNativeEvent: (eventType: string, data: Record<string, unknown>) => {
      const ev = new MockCustomEvent('nexus-native-event', {
        detail: { type: eventType, data },
      });
      (winObj.dispatchEvent as (e: unknown) => boolean)(ev);
    },
  };
}

function resetVoiceState() {
  stopActiveListeningSession();
  stopSpeaking();
  resetSpokenDeduplication();
  voiceSessionManager.clearHistory();
  voiceSessionManager.setConsentGranted(false);
  voiceSessionManager.setAutoRearmArmed(false);
  voiceSessionManager.setForegroundSessionActive(false);
  voiceSessionManager.setError(null);
}

test('1. Real-time speech transcription handles partial transcripts & silence stop cleanly', async () => {
  resetVoiceState();
  const env = installVoiceEnvironment({ withWebSpeech: true });
  const interims: string[] = [];
  let finalText = '';
  let ended = false;

  const session = startPushToTalk({
    language: 'en-IN',
    silenceMs: 650,
    onInterim: (t) => interims.push(t),
    onFinal: (t) => {
      finalText = t;
    },
    onEnd: () => {
      ended = true;
    },
  });

  assert.ok(session);
  assert.equal(session.backend, 'web-speech');
  const rec = env.createdRecognizers[0];
  rec.emitInterim('turn on');
  rec.emitInterim('turn on flashlight');
  assert.deepEqual(interims, ['turn on', 'turn on flashlight']);

  await new Promise((r) => setTimeout(r, 760));
  assert.equal(rec.stopCount, 1);
  assert.equal(finalText, 'turn on flashlight');
  assert.equal(ended, true);
  assert.equal(getActiveListeningSessionId(), null);
});

test('2. Native Android SpeechRecognizer bridge routes live events by sessionId and cleans up', () => {
  resetVoiceState();
  let stoppedNative = false;
  const env = installVoiceEnvironment({
    nexusNative: {
      getVoiceCapabilities: () =>
        JSON.stringify({
          speechRecognitionAvailable: true,
          microphoneGranted: true,
          nativeTtsAvailable: true,
          foregroundVoiceRunning: false,
          audioFocusSupported: true,
        }),
      startVoiceListening: (cfgJson: string) => {
        const cfg = JSON.parse(cfgJson) as { sessionId: string };
        return JSON.stringify({ ok: true, sessionId: cfg.sessionId });
      },
      stopVoiceListening: () => {
        stoppedNative = true;
        return true;
      },
      cancelVoiceListening: () => true,
      stopForegroundVoiceSession: () => true,
      isNativeTtsAvailable: () => true,
      speakNativeWithOptions: () => true,
      stopNativeSpeech: () => {},
    },
  });

  assert.equal(isSpeechRecognitionSupported(), true);
  assert.equal(getVoiceEngineCapabilities().asrBackend, 'native-android');

  const levels: number[] = [];
  const partials: string[] = [];
  let finalResult = '';
  let detectedLang = '';

  const session = startPushToTalk({
    language: 'en-IN',
    silenceMs: 1200,
    onVoiceLevel: (lvl) => levels.push(lvl),
    onInterim: (t) => partials.push(t),
    onFinal: (t, meta) => {
      finalResult = t;
      detectedLang = meta?.detectedLanguage ?? '';
    },
  });

  assert.ok(session);
  assert.equal(session.backend, 'native-android');

  // Foreign sessionId event must be ignored
  env.emitNativeEvent('voice_partial', {
    sessionId: 'other-session',
    transcript: 'should ignore',
  });
  assert.equal(partials.length, 0);

  env.emitNativeEvent('voice_rms', { sessionId: session.sessionId, level: 0.72 });
  env.emitNativeEvent('voice_partial', {
    sessionId: session.sessionId,
    transcript: 'torch chalu',
  });
  env.emitNativeEvent('voice_final', {
    sessionId: session.sessionId,
    transcript: 'torch chalu karo',
    confidence: 0.94,
  });

  assert.equal(levels[0], 0.72);
  assert.deepEqual(partials, ['torch chalu']);
  assert.equal(finalResult, 'torch chalu karo');
  assert.equal(detectedLang, 'hinglish');
  assert.equal(getActiveListeningSessionId(), null);
  assert.equal(stoppedNative, false);
});

test('3. Multilingual language detection & locale mapping support English, Hindi, Hinglish and Auto', () => {
  const hindi = detectSpokenLanguage('मेरी अगली मीटिंग कब है');
  assert.equal(hindi.detected, 'hindi');
  assert.equal(hindi.bcp47, 'hi-IN');

  const hinglish = detectSpokenLanguage('aaj ka weather kya hai');
  assert.equal(hinglish.detected, 'hinglish');
  assert.equal(hinglish.bcp47, 'en-IN');

  const english = detectSpokenLanguage('Schedule a project sync at 4 PM tomorrow');
  assert.equal(english.detected, 'english');
  assert.equal(english.bcp47, 'en-US');

  assert.equal(resolveSpeechLocale('auto'), 'en-IN');
  assert.equal(resolveSpeechLocale('hi-IN'), 'hi-IN');
  assert.equal(resolveResponseVoiceLocale('auto', 'ठीक है', 'hindi'), 'hi-IN');
  assert.equal(resolveResponseVoiceLocale('auto', 'Done, flashlight enabled.', 'hinglish'), 'en-IN');
  assert.equal(resolveResponseVoiceLocale('en-US', 'नमस्ते', 'hindi'), 'en-US');
});

test('4. Voice command intent classification distinguishes commands, questions, controls, corrections & approval gates', () => {
  const cmd = analyzeVoiceTurn('torch chalu karo');
  assert.equal(cmd.kind, 'command');
  assert.equal(cmd.normalizedCommandText, 'turn on flashlight');
  assert.equal(cmd.requiresPlannerApprovalCheck, false);

  const vol = analyzeVoiceTurn('aawaaz badhao');
  assert.equal(vol.kind, 'command');
  assert.equal(vol.normalizedCommandText, 'volume up');

  const sensitiveCmd = analyzeVoiceTurn('send whatsapp message to Rahul');
  assert.equal(sensitiveCmd.kind, 'command');
  assert.equal(sensitiveCmd.requiresPlannerApprovalCheck, true);

  const q = analyzeVoiceTurn('What is my battery percentage?');
  assert.equal(q.kind, 'question');

  const ctrlStop = analyzeVoiceTurn('chup ho jao');
  assert.equal(ctrlStop.kind, 'voice-control');
  assert.equal(ctrlStop.voiceControlAction, 'stop-speaking');

  const ctrlSwitch = analyzeVoiceTurn('switch voice language to hindi');
  assert.equal(ctrlSwitch.kind, 'voice-control');
  assert.equal(ctrlSwitch.voiceControlAction, 'switch-language');
  assert.equal(ctrlSwitch.targetLanguageMode, 'hi-IN');

  const correction = analyzeVoiceTurn('nahi mera matlab volume up karo');
  assert.equal(correction.kind, 'correction');
  assert.equal(correction.correctionTarget, 'volume up');

  const shortAffirm = analyzeVoiceTurn('haan ji');
  assert.equal(shortAffirm.kind, 'short-reply');
  assert.equal(shortAffirm.shortReplyIntent, 'affirm');
});

test('5. TTS playback supports pause, resume, interrupt/stop, charIndex transcript sync & duplicate suppression', () => {
  resetVoiceState();
  const env = installVoiceEnvironment({ withSpeechSynthesis: true });
  const snapshots: VoicePlaybackSnapshot[] = [];
  const unsub = subscribeVoicePlaybackState((s) => snapshots.push({ ...s }));

  const started = speakText({
    text: 'NEXUS voice intelligence is active and ready.',
    language: 'en-US',
    rate: 1.05,
    pitch: 0.8,
    volume: 0.75,
    ttsEngine: 'device-tts',
  });
  assert.equal(started, true);
  assert.equal(env.spokenUtterances.length, 1);
  assert.equal(env.spokenUtterances[0].volume, 0.75);
  assert.equal(getVoicePlaybackState().status, 'speaking');

  // Boundary sync updates charIndex
  env.spokenUtterances[0].onboundary?.({ charIndex: 12 });
  assert.equal(getVoicePlaybackState().charIndex, 12);

  // Duplicate response suppressed within 2.5s window unless allowDuplicate=true
  const dupBlocked = speakText({
    text: 'NEXUS voice intelligence is active and ready.',
    language: 'en-US',
    rate: 1.05,
    pitch: 0.8,
    volume: 0.75,
    ttsEngine: 'device-tts',
  });
  assert.equal(dupBlocked, false);

  const dupAllowed = speakText({
    text: 'NEXUS voice intelligence is active and ready.',
    language: 'en-US',
    rate: 1.05,
    pitch: 0.8,
    volume: 0.75,
    ttsEngine: 'device-tts',
    allowDuplicate: true,
  });
  assert.equal(dupAllowed, true);

  assert.equal(pauseSpeaking(), true);
  assert.equal(getVoicePlaybackState().status, 'paused');
  assert.equal(env.getSynthState().synthPaused, true);

  assert.equal(resumeSpeaking(), true);
  assert.equal(getVoicePlaybackState().status, 'speaking');
  assert.equal(env.getSynthState().synthPaused, false);

  interruptSpeech();
  assert.equal(getVoicePlaybackState().status, 'idle');
  assert.ok(snapshots.some((s) => s.status === 'paused'));
  unsub();
});

test('6. Conversational context continuity supports Hindi/Hinglish short replies across pending approvals', () => {
  assert.equal(classifyMultilingualShortReply('haan'), 'affirm');
  assert.equal(classifyMultilingualShortReply('nahi'), 'deny');
  assert.equal(classifyMultilingualShortReply('ruko'), 'cancel');
  assert.equal(classifyMultilingualShortReply('aage badho'), 'continue');

  const messages: ConversationMessage[] = [
    {
      id: 'm1',
      conversationId: 'c1',
      role: 'user',
      kind: 'voice',
      text: 'open settings',
      status: 'complete',
      timestamp: new Date().toISOString(),
      source: 'voice',
      redacted: false,
    },
  ];

  const approveRes = resolveContextualReply({
    rawInput: 'haan ji',
    messages,
    pendingState: null,
    pendingExecutionApproval: {
      runId: 'run-1',
      stepId: 'step-2',
      objective: 'Tap system notification',
    },
    pendingSafetyAction: null,
  });
  assert.equal(approveRes.handled, true);
  assert.equal(approveRes.action, 'approve_execution_step');

  const denySafety = resolveContextualReply({
    rawInput: 'mat karo',
    messages,
    pendingState: null,
    pendingExecutionApproval: null,
    pendingSafetyAction: { id: 's1', title: 'Send SMS' },
  });
  assert.equal(denySafety.handled, true);
  assert.equal(denySafety.action, 'cancel_safety');
});

test('7. Permission denial disarms auto-rearm and foreground voice cleanly', () => {
  resetVoiceState();
  const env = installVoiceEnvironment({ withWebSpeech: true });
  voiceSessionManager.setConsentGranted(true);
  voiceSessionManager.setAutoRearmArmed(true);
  voiceSessionManager.setForegroundSessionActive(true);

  let receivedErr: { code: string; isPermissionError: boolean } | undefined;
  const session = startPushToTalk({
    language: 'en-US',
    onError: (err) => {
      receivedErr = err;
      voiceSessionManager.setError(err);
    },
  });
  assert.ok(session);
  env.createdRecognizers[0].emitError('not-allowed');

  assert.equal((receivedErr as { isPermissionError?: boolean } | undefined)?.isPermissionError, true);
  assert.equal(voiceSessionManager.canAutoRearmAfterSpeech(), false);
  assert.equal(voiceSessionManager.getSnapshot().foregroundSessionActive, false);
  assert.equal(mapSpeechError('PERMISSION_DENIED').isPermissionError, true);
});

test('8. Lifecycle pause & dispose stop non-foreground mic sessions and clean up TTS', () => {
  resetVoiceState();
  installVoiceEnvironment({ withWebSpeech: true, withSpeechSynthesis: true });
  voiceSessionManager.setConsentGranted(true);
  voiceSessionManager.setAutoRearmArmed(true);

  const session1 = startPushToTalk({ language: 'en-US' });
  assert.ok(session1);
  assert.ok(getActiveListeningSessionId());

  // Non-foreground session must stop when app backgrounds
  voiceSessionManager.setForegroundSessionActive(false);
  voiceSessionManager.handleLifecyclePause();
  assert.equal(getActiveListeningSessionId(), null);

  // Foreground-consented session stays armed on pause, but stops completely on dispose()
  voiceSessionManager.setForegroundSessionActive(true);
  const session2 = startPushToTalk({ language: 'en-US', foregroundSession: true });
  assert.ok(session2);
  voiceSessionManager.handleLifecyclePause();
  assert.equal(getActiveListeningSessionId(), session2.sessionId);

  speakText({
    text: 'Speaking before dispose',
    language: 'en-US',
    rate: 1,
    pitch: 1,
    ttsEngine: 'device-tts',
  });
  voiceSessionManager.dispose();
  assert.equal(getActiveListeningSessionId(), null);
  assert.equal(getVoicePlaybackState().status, 'idle');
});

test('9. Duplicate listening session prevention blocks concurrent mic start without leaking active session', () => {
  resetVoiceState();
  installVoiceEnvironment({ withWebSpeech: true });
  const errors: string[] = [];

  const first = startPushToTalk({ language: 'en-US' });
  assert.ok(first);

  const second = startPushToTalk({
    language: 'en-US',
    preventDuplicate: true,
    onError: (e) => errors.push(e.code),
  });

  assert.equal(second, null);
  assert.deepEqual(errors, ['SESSION_ALREADY_ACTIVE']);
  assert.equal(getActiveListeningSessionId(), first.sessionId);
  stopActiveListeningSession();
});

test('10. PWA honest fallback & bounded voice history (40 turns max)', () => {
  resetVoiceState();
  installVoiceEnvironment({ withWebSpeech: false, withSpeechSynthesis: true });

  const caps = getVoiceEngineCapabilities();
  assert.equal(caps.asrBackend, 'unavailable');
  assert.equal(caps.speechRecognitionAvailable, false);
  assert.equal(isSpeechRecognitionSupported(), false);

  let fallbackErr = '';
  const failed = startPushToTalk({
    language: 'en-US',
    onError: (e) => {
      fallbackErr = e.code;
    },
  });
  assert.equal(failed, null);
  assert.equal(fallbackErr, 'unsupported');
  assert.equal(voiceSessionManager.canAutoRearmAfterSpeech(), false);

  for (let i = 0; i < 45; i++) {
    voiceSessionManager.recordTurn({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `Turn ${i}`,
      language: 'english',
    });
  }
  const snap = voiceSessionManager.getSnapshot();
  assert.equal(snap.history.length, 40);
  assert.equal(snap.history[0].text, 'Turn 5');
  assert.equal(snap.history[39].text, 'Turn 44');
});

async function run() {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.run();
      passed++;
      console.log(`PASS  ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL  ${t.name}`);
      console.error(`      ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    }
  }
  console.log(`\nVoice Intelligence Suite: ${passed} passed, ${failed} failed (total ${tests.length}).`);
  if (failed > 0) process.exit(1);
}

void run();
