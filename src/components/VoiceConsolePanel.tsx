import React, { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  History,
  Mic,
  MicOff,
  Pause,
  Play,
  Radio,
  Send,
  Settings2,
  ShieldCheck,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import type { NexusSettings, VoiceLanguageMode } from '../core/types';
import type { VoicePlaybackSnapshot } from '../modules/voice/voiceService';
import type { VoiceSessionSnapshot } from '../modules/voice/voiceSessionManager';

interface VoiceConsolePanelProps {
  isListening: boolean;
  isSpeaking: boolean;
  voiceLevel: number;
  interimTranscript: string;
  playback: VoicePlaybackSnapshot;
  voiceSession: VoiceSessionSnapshot;
  settings: NexusSettings;
  sizePad?: string;
  commandText: string;
  onChangeCommandText: (value: string) => void;
  onSubmitCommand: (e: React.FormEvent) => void;
  onToggleMic: () => void;
  onToggleAutoMode: () => void;
  onPauseSpeech: () => void;
  onResumeSpeech: () => void;
  onStopSpeech: () => void;
  onAcceptConsent: () => void;
  onOpenMicPermission: () => void;
  onClearVoiceHistory: () => void;
  onUpdateSettings: (patch: Partial<NexusSettings>) => void;
}

const LANGUAGE_MODES: Array<{ id: VoiceLanguageMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'en-US', label: 'English' },
  { id: 'en-IN', label: 'Hinglish' },
  { id: 'hi-IN', label: 'Hindi' },
];

export const VoiceConsolePanel: React.FC<VoiceConsolePanelProps> = ({
  isListening,
  isSpeaking,
  voiceLevel,
  interimTranscript,
  playback,
  voiceSession,
  settings,
  sizePad = 'p-4',
  commandText,
  onChangeCommandText,
  onSubmitCommand,
  onToggleMic,
  onToggleAutoMode,
  onPauseSpeech,
  onResumeSpeech,
  onStopSpeech,
  onAcceptConsent,
  onOpenMicPermission,
  onClearVoiceHistory,
  onUpdateSettings,
}) => {
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  const [showVoiceHistory, setShowVoiceHistory] = useState(false);

  const isPaused = playback.status === 'paused';
  const isAudioActive = playback.status === 'speaking' || playback.status === 'paused' || playback.status === 'loading' || isSpeaking;
  const caps = voiceSession.capabilities;

  const backendLabel =
    caps.asrBackend === 'native-android'
      ? 'Android SpeechRecognizer'
      : caps.asrBackend === 'web-speech'
        ? 'Browser Web Speech'
        : 'ASR Unavailable (Text Fallback)';

  const barMultipliers = [0.42, 0.72, 1.0, 0.85, 0.56];
  const activeEnergy = isListening || isSpeaking ? Math.max(0.18, voiceLevel) : 0;

  return (
    <div className={`nexus-panel flex flex-col gap-3 rounded-[24px] ${sizePad}`}>
      {/* Header Row: Indicator + Mic & Auto Controls */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition-colors ${
              voiceSession.lastError?.isPermissionError
                ? 'border-rose-500/50 bg-rose-500/15 text-rose-300'
                : isListening
                  ? 'border-[#19E6D4]/60 bg-[#19E6D4]/20 text-[#19E6D4]'
                  : isPaused
                    ? 'border-[#FF9F1C]/50 bg-[#FF9F1C]/15 text-[#FF9F1C]'
                    : isAudioActive
                      ? 'border-[#FF9F1C]/60 bg-[#FF9F1C]/20 text-[#FF9F1C]'
                      : 'border-white/10 bg-white/5 text-[#8995A3]'
            }`}
          >
            {isAudioActive ? (
              <Volume2 className="h-5 w-5" />
            ) : (
              <Radio className={`h-5 w-5 ${isListening && !settings.reducedMotion ? 'animate-pulse' : ''}`} />
            )}
          </span>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-sm font-semibold text-white">
                {isListening
                  ? 'Listening…'
                  : isPaused
                    ? 'Speech Paused'
                    : playback.status === 'loading'
                      ? 'Synthesizing Voice…'
                      : isAudioActive
                        ? 'Speaking Response…'
                        : settings.continuousVoiceMode
                          ? 'Auto Voice Armed'
                          : 'Voice Intelligence Ready'}
              </p>
              {/* Animated 5-bar Energy Meter */}
              {(isListening || isAudioActive) && !settings.reducedMotion && (
                <span className="flex h-4 items-end gap-0.5" aria-hidden="true">
                  {barMultipliers.map((mult, idx) => {
                    const heightPct = Math.round(Math.min(100, Math.max(22, activeEnergy * mult * 100)));
                    return (
                      <span
                        key={idx}
                        className={`w-0.5 rounded-full transition-all duration-100 ${
                          isListening ? 'bg-[#19E6D4]' : 'bg-[#FF9F1C]'
                        }`}
                        style={{ height: `${heightPct}%` }}
                      />
                    );
                  })}
                </span>
              )}
            </div>

            <p className="truncate font-mono text-[11px] text-[#8995A3]">
              <span>{backendLabel}</span>
              <span aria-hidden="true"> · </span>
              <span>Detected: {voiceSession.detectedLanguage}</span>
              <span aria-hidden="true"> · </span>
              <span>{settings.voiceSilenceMs ?? 1500}ms silence</span>
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleAutoMode}
            title="Toggle manual vs automatic voice turn mode"
            className={`min-h-[40px] rounded-2xl border px-3 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#19E6D4] ${
              settings.continuousVoiceMode
                ? 'border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4]'
                : 'border-white/10 bg-white/5 text-[#8995A3] hover:text-white'
            }`}
          >
            {settings.continuousVoiceMode ? 'Auto' : 'Manual'}
          </button>

          <button
            type="button"
            onClick={onToggleMic}
            aria-label={isListening ? 'Stop listening' : 'Start voice command'}
            className={`flex h-12 w-12 items-center justify-center rounded-full border transition-all active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#19E6D4] ${
              isListening
                ? 'border-[#19E6D4] bg-[#19E6D4] text-[#0B0F14] shadow-[0_0_24px_rgba(25,230,212,0.55)]'
                : 'border-[#19E6D4]/50 bg-[#19E6D4]/15 text-[#19E6D4] hover:bg-[#19E6D4]/25'
            }`}
          >
            {isListening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Explicit Consent Notice when not yet accepted */}
      {!settings.voiceConsentAccepted && (
        <div className="flex flex-col gap-2 rounded-2xl border border-[#19E6D4]/30 bg-[#19E6D4]/10 p-3 text-xs sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5 text-slate-200">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#19E6D4]" />
            <p className="leading-relaxed">
              Microphone is strictly user-activated. Tap Allow to consent to push-to-talk or explicit hands-free voice sessions; no covert listening runs in the background.
            </p>
          </div>
          <button
            type="button"
            onClick={onAcceptConsent}
            className="min-h-[40px] shrink-0 rounded-xl bg-[#19E6D4] px-3.5 text-xs font-bold text-[#0B0F14] transition-opacity hover:opacity-90"
          >
            Allow Voice Access
          </button>
        </div>
      )}

      {/* Clear Error / Unavailable Speech State */}
      {voiceSession.lastError && (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#FF9F1C]/40 bg-[#FF9F1C]/10 px-3 py-2 text-xs text-[#FFD294]">
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#FF9F1C]" />
            <p className="truncate">{voiceSession.lastError.message}</p>
          </div>
          {voiceSession.lastError.isPermissionError && (
            <button
              type="button"
              onClick={onOpenMicPermission}
              className="shrink-0 rounded-xl border border-[#FF9F1C]/50 bg-[#FF9F1C]/20 px-2.5 py-1.5 text-[11px] font-semibold text-[#FF9F1C]"
            >
              Mic Settings
            </button>
          )}
        </div>
      )}

      {/* Live Partial Transcription + Synchronized Spoken Output */}
      {(interimTranscript || (isAudioActive && playback.activeText)) && (
        <div className="rounded-2xl border border-white/10 bg-[#0B0F14]/85 px-3.5 py-2.5 text-xs">
          {interimTranscript ? (
            <div className="space-y-0.5">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#19E6D4]">
                Live Transcript
              </p>
              <p className="text-slate-100">“{interimTranscript}”</p>
            </div>
          ) : (
            <div className="space-y-1">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#FF9F1C]">
                {isPaused ? 'Paused Output' : 'Synchronized Voice Output'}
              </p>
              <p className="line-clamp-2 text-slate-300">
                <span className="text-white">
                  {playback.activeText.slice(0, playback.charIndex)}
                </span>
                <span className="text-[#8995A3]">
                  {playback.activeText.slice(playback.charIndex)}
                </span>
              </p>
            </div>
          )}
        </div>
      )}

      {/* Interruptible Playback & Language Quick Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Language Segmented Selector */}
        <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-[#0B0F14] p-0.5">
          {LANGUAGE_MODES.map((lang) => (
            <button
              key={lang.id}
              type="button"
              onClick={() =>
                onUpdateSettings({
                  voiceLanguageMode: lang.id,
                  speechLanguage: lang.id === 'auto' ? 'en-IN' : lang.id,
                })
              }
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                (settings.voiceLanguageMode ?? 'auto') === lang.id
                  ? 'bg-[#19E6D4]/20 text-[#19E6D4]'
                  : 'text-[#8995A3] hover:text-white'
              }`}
            >
              {lang.label}
            </button>
          ))}
        </div>

        {/* Audio Transport + Settings + History Toggles */}
        <div className="flex items-center gap-1.5">
          {isAudioActive && !isPaused && (
            <button
              type="button"
              onClick={onPauseSpeech}
              title="Pause spoken response"
              className="flex min-h-[36px] items-center gap-1 rounded-xl border border-[#FF9F1C]/40 bg-[#FF9F1C]/15 px-2.5 text-[11px] font-semibold text-[#FF9F1C]"
            >
              <Pause className="h-3.5 w-3.5" />
              Pause
            </button>
          )}
          {isPaused && (
            <button
              type="button"
              onClick={onResumeSpeech}
              title="Resume spoken response"
              className="flex min-h-[36px] items-center gap-1 rounded-xl border border-[#19E6D4]/40 bg-[#19E6D4]/15 px-2.5 text-[11px] font-semibold text-[#19E6D4]"
            >
              <Play className="h-3.5 w-3.5" />
              Resume
            </button>
          )}
          {isAudioActive && (
            <button
              type="button"
              onClick={onStopSpeech}
              title="Stop spoken response"
              className="flex min-h-[36px] items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-500/15 px-2.5 text-[11px] font-semibold text-rose-300"
            >
              <Square className="h-3 w-3 fill-current" />
              Stop
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowVoiceHistory((v) => !v)}
            className={`flex min-h-[36px] items-center gap-1 rounded-xl border px-2.5 text-[11px] ${
              showVoiceHistory
                ? 'border-[#19E6D4]/40 bg-[#19E6D4]/15 text-[#19E6D4]'
                : 'border-white/10 bg-white/5 text-[#8995A3] hover:text-white'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>{voiceSession.history.length}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowVoiceSettings((v) => !v)}
            className={`flex min-h-[36px] items-center gap-1 rounded-xl border px-2.5 text-[11px] ${
              showVoiceSettings
                ? 'border-[#19E6D4]/40 bg-[#19E6D4]/15 text-[#19E6D4]'
                : 'border-white/10 bg-white/5 text-[#8995A3] hover:text-white'
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" />
            <span>Voice</span>
            {showVoiceSettings ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {/* Expandable Inline Voice Tuning Drawer */}
      {showVoiceSettings && (
        <div className="space-y-3 rounded-2xl border border-white/10 bg-[#0B0F14]/80 p-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="flex justify-between font-mono text-[10px] text-[#8995A3]">
                <span>Speed</span>
                <span>{settings.ttsRate.toFixed(2)}x</span>
              </span>
              <input
                type="range"
                min="0.65"
                max="1.5"
                step="0.05"
                value={settings.ttsRate}
                onChange={(e) => onUpdateSettings({ ttsRate: Number(e.target.value) })}
                className="w-full accent-[#19E6D4]"
              />
            </label>

            <label className="space-y-1">
              <span className="flex justify-between font-mono text-[10px] text-[#8995A3]">
                <span>Pitch</span>
                <span>{settings.ttsPitch.toFixed(2)}</span>
              </span>
              <input
                type="range"
                min="0.5"
                max="1.4"
                step="0.04"
                value={settings.ttsPitch}
                onChange={(e) => onUpdateSettings({ ttsPitch: Number(e.target.value) })}
                className="w-full accent-[#19E6D4]"
              />
            </label>

            <label className="space-y-1">
              <span className="flex justify-between font-mono text-[10px] text-[#8995A3]">
                <span>Volume</span>
                <span>{Math.round((settings.ttsVolume ?? 1) * 100)}%</span>
              </span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={settings.ttsVolume ?? 1}
                onChange={(e) => onUpdateSettings({ ttsVolume: Number(e.target.value) })}
                className="w-full accent-[#19E6D4]"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="flex justify-between font-mono text-[10px] text-[#8995A3]">
                <span>Silence Timeout</span>
                <span>{settings.voiceSilenceMs ?? 1500} ms</span>
              </span>
              <input
                type="range"
                min="700"
                max="4000"
                step="100"
                value={settings.voiceSilenceMs ?? 1500}
                onChange={(e) => onUpdateSettings({ voiceSilenceMs: Number(e.target.value) })}
                className="w-full accent-[#19E6D4]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
              <span className="text-[11px] text-slate-200">
                Foreground Voice Notification (APK)
              </span>
              <input
                type="checkbox"
                checked={Boolean(settings.foregroundVoiceSessionEnabled)}
                onChange={(e) =>
                  onUpdateSettings({ foregroundVoiceSessionEnabled: e.target.checked })
                }
                className="h-4 w-4 accent-[#19E6D4]"
              />
            </label>
          </div>
        </div>
      )}

      {/* Expandable Voice Conversation History */}
      {showVoiceHistory && (
        <div className="space-y-2 rounded-2xl border border-white/10 bg-[#0B0F14]/85 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#8995A3]">
              Recent Voice Turns
            </span>
            {voiceSession.history.length > 0 && (
              <button
                type="button"
                onClick={onClearVoiceHistory}
                className="flex items-center gap-1 text-[11px] text-[#8995A3] hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
          {voiceSession.history.length === 0 ? (
            <p className="text-[11px] text-[#8995A3]">No voice turns in this session yet.</p>
          ) : (
            <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
              {voiceSession.history.slice(-12).map((item) => (
                <div key={item.id} className="border-b border-white/[0.05] pb-1.5 last:border-b-0 last:pb-0">
                  <div className="flex items-center justify-between font-mono text-[10px] text-[#8995A3]">
                    <span className={item.role === 'user' ? 'text-[#19E6D4]' : 'text-[#FF9F1C]'}>
                      {item.role === 'user' ? 'You' : item.role === 'assistant' ? 'NEXUS' : 'System'}
                    </span>
                    <span>
                      {item.language ? `${item.language} · ` : ''}
                      {item.intentKind ?? item.backend ?? 'turn'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-200">{item.text}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Always-Available Text Input Fallback */}
      <form onSubmit={onSubmitCommand} className="flex items-center gap-2">
        <input
          type="text"
          value={commandText}
          onChange={(e) => onChangeCommandText(e.target.value)}
          placeholder='Speak or type: "play lo-fi on YouTube", "torch chalu karo", or ask anything'
          className="h-11 flex-1 rounded-2xl border border-white/10 bg-[#0B0F14]/80 px-3.5 text-xs text-white placeholder-[#8995A3]/70 focus:border-[#19E6D4]/50 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!commandText.trim()}
          aria-label="Send command"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#19E6D4] text-[#0B0F14] transition-opacity disabled:opacity-40"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
};
