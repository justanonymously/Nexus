/**
 * NEXUS Phase 4.9 — Conversational Voice Session Orchestrator
 *
 * Coordinates:
 *  - Explicit user microphone consent checks
 *  - Single active listening session lock & duplicate-session prevention
 *  - Bounded voice conversation history ring buffer (syncs with persistent ConversationStore)
 *  - Interrupt-to-speak & auto-rearm lifecycle management
 *  - Clean disposal on page hide / unmount / permission denial
 */

import { recordTimelineEvent } from '../timeline/timelineStore';
import {
  getActiveListeningSessionId,
  getVoiceEngineCapabilities,
  stopActiveListeningSession,
  stopSpeaking,
  type VoiceEngineCapabilities,
} from './voiceService';
import type { DetectedSpokenLanguage } from './voiceLanguage';
import type { VoiceTurnKind } from './voiceCommandEngine';

export interface VoiceHistoryEntry {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  language?: DetectedSpokenLanguage;
  intentKind?: VoiceTurnKind;
  backend?: 'native-android' | 'web-speech' | 'text-fallback' | 'tts';
}

export interface VoiceSessionSnapshot {
  consentGranted: boolean;
  listening: boolean;
  activeSessionId: string | null;
  autoRearmArmed: boolean;
  foregroundSessionActive: boolean;
  lastError: { code: string; message: string; isPermissionError: boolean } | null;
  detectedLanguage: DetectedSpokenLanguage;
  partialTranscript: string;
  history: VoiceHistoryEntry[];
  capabilities: VoiceEngineCapabilities;
}

const MAX_VOICE_HISTORY = 40;

class VoiceSessionManager {
  private consentGranted = false;
  private autoRearmArmed = false;
  private foregroundSessionActive = false;
  private detectedLanguage: DetectedSpokenLanguage = 'english';
  private partialTranscript = '';
  private lastError: VoiceSessionSnapshot['lastError'] = null;
  private history: VoiceHistoryEntry[] = [];
  private listeners = new Set<(snap: VoiceSessionSnapshot) => void>();

  setConsentGranted(consented: boolean): void {
    this.consentGranted = consented;
    if (!consented) {
      this.autoRearmArmed = false;
      this.foregroundSessionActive = false;
      stopActiveListeningSession();
    }
    this.notify();
  }

  hasConsent(): boolean {
    return this.consentGranted;
  }

  setAutoRearmArmed(armed: boolean): void {
    this.autoRearmArmed = armed;
    this.notify();
  }

  setForegroundSessionActive(active: boolean): void {
    this.foregroundSessionActive = active;
    this.notify();
  }

  setDetectedLanguage(lang: DetectedSpokenLanguage): void {
    if (this.detectedLanguage !== lang) {
      this.detectedLanguage = lang;
      this.notify();
    }
  }

  setPartialTranscript(text: string): void {
    this.partialTranscript = text;
    this.notify();
  }

  setError(err: VoiceSessionSnapshot['lastError']): void {
    this.lastError = err;
    if (err?.isPermissionError) {
      this.autoRearmArmed = false;
      this.foregroundSessionActive = false;
    }
    this.notify();
  }

  recordTurn(entry: Omit<VoiceHistoryEntry, 'id' | 'timestamp'>): VoiceHistoryEntry {
    const full: VoiceHistoryEntry = {
      ...entry,
      id: `vturn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
    };
    this.history = [...this.history, full].slice(-MAX_VOICE_HISTORY);
    this.notify();
    return full;
  }

  clearHistory(): void {
    this.history = [];
    this.partialTranscript = '';
    this.lastError = null;
    this.notify();
  }

  canAutoRearmAfterSpeech(): boolean {
    if (!this.autoRearmArmed || !this.consentGranted) return false;
    if (this.lastError?.isPermissionError) return false;
    if (getActiveListeningSessionId()) return false;
    const caps = getVoiceEngineCapabilities();
    return caps.speechRecognitionAvailable;
  }

  handleLifecyclePause(): void {
    if (!this.foregroundSessionActive) {
      const hadSession = Boolean(getActiveListeningSessionId());
      stopActiveListeningSession();
      this.partialTranscript = '';
      if (hadSession) {
        recordTimelineEvent({
          category: 'device',
          status: 'cancelled',
          title: 'Voice capture paused on background',
          summary: 'Stopped active microphone session cleanly when NEXUS left foreground.',
          source: 'VoiceSessionManager',
        });
      }
      this.notify();
    }
  }

  dispose(): void {
    this.autoRearmArmed = false;
    this.foregroundSessionActive = false;
    this.partialTranscript = '';
    stopActiveListeningSession();
    stopSpeaking();
    this.notify();
  }

  getSnapshot(): VoiceSessionSnapshot {
    const activeId = getActiveListeningSessionId();
    return {
      consentGranted: this.consentGranted,
      listening: Boolean(activeId),
      activeSessionId: activeId,
      autoRearmArmed: this.autoRearmArmed,
      foregroundSessionActive: this.foregroundSessionActive,
      lastError: this.lastError,
      detectedLanguage: this.detectedLanguage,
      partialTranscript: this.partialTranscript,
      history: [...this.history],
      capabilities: getVoiceEngineCapabilities(),
    };
  }

  subscribe(listener: (snap: VoiceSessionSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const cb of [...this.listeners]) {
      try {
        cb(snap);
      } catch {
        // Ignore subscriber failures
      }
    }
  }
}

export const voiceSessionManager = new VoiceSessionManager();
