import React, { useEffect, useState } from 'react';
import {
  Cpu,
  Download,
  Info,
  KeyRound,
  Mic,
  Palette,
  RotateCcw,
  Shield,
  Smartphone,
} from 'lucide-react';
import { fetchServerStatus } from '../core/diagnostics';
import {
  DEFAULT_HOSTED_SERVER_URL,
  getApiBaseUrl,
  isNativeAndroidApk,
  openNativeSystemSettings,
  setApiBaseUrl,
  type SystemSettingsScreen,
} from '../core/nativeBridge';
import { ACCENT_PRESETS } from '../core/settingsStore';
import type {
  AccentPresetId,
  GeminiMaleVoice,
  GeminiModelId,
  NexusSettings,
  PermissionSnapshot,
  SystemStatusResponse,
  ThinkingLevelPreset,
  TtsEngineMode,
  VoiceProfilePreset,
} from '../core/types';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  getAvailableVoices,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  pickPreferredVoice,
  speakText,
  stopSpeaking,
  subscribeVoicesChanged,
  unlockAudioPlayback,
} from '../modules/voice/voiceService';

interface SettingsViewProps {
  settings: NexusSettings;
  permissions: PermissionSnapshot[];
  serverStatus: SystemStatusResponse | null;
  onUpdateSettings: (partial: Partial<NexusSettings>) => void;
  onResetSettings: () => void;
  onNavigateToConsole: () => void;
  onRefreshServer?: () => void;
}

const MODELS: { id: GeminiModelId; label: string; note: string }[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite (Fast Default)',
    note: 'Lowest latency for responsive mobile chat and quick commands',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Deeper Reasoning)',
    note: 'Higher reasoning capability; noticeably slower response time',
  },
];

const LANGUAGES = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'hi-IN', label: 'Hindi (India)' },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  permissions,
  serverStatus,
  onUpdateSettings,
  onResetSettings,
  onNavigateToConsole,
  onRefreshServer,
}) => {
  const { isInstallable, isInstalled, install } = usePWAInstall();
  const [apkServerUrl, setApkServerUrl] = useState<string>(
    () => getApiBaseUrl() || DEFAULT_HOSTED_SERVER_URL
  );
  const [apkServerSaved, setApkServerSaved] = useState(false);
  const [serverTestNote, setServerTestNote] = useState<string | null>(null);
  const [testingServer, setTestingServer] = useState(false);
  const [voiceTestNote, setVoiceTestNote] = useState<string | null>(null);
  const [blueprintNote, setBlueprintNote] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() =>
    getAvailableVoices()
  );

  useEffect(() => {
    setVoices(getAvailableVoices());
    return subscribeVoicesChanged(() => {
      setVoices(getAvailableVoices());
    });
  }, []);

  const resolvedVoice = pickPreferredVoice(
    voices,
    settings.speechLanguage,
    settings.selectedVoiceURI,
    settings.voiceProfile !== 'custom'
  );

  const handleSelectVoiceProfile = (profile: VoiceProfilePreset) => {
    if (profile === 'jarvis-male') {
      onUpdateSettings({
        voiceProfile: profile,
        ttsPitch: 0.76,
        ttsRate: 0.98,
      });
    } else if (profile === 'synthetic-robotic') {
      onUpdateSettings({
        voiceProfile: profile,
        ttsPitch: 0.62,
        ttsRate: 1.04,
      });
    } else {
      onUpdateSettings({ voiceProfile: profile });
    }
  };

  return (
    <section aria-label="Settings" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-100">
            NEXUS Settings
          </h2>
          <p className="text-xs text-slate-400">
            Stored locally on your device · All 6 NEXUS stages configured
          </p>
        </div>

        <button
          type="button"
          onClick={onResetSettings}
          className="flex min-h-[44px] items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-4 py-2 text-xs font-medium text-slate-300 hover:border-amber-400/45 hover:text-amber-200 transition-colors"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Reset Defaults</span>
        </button>
      </div>

      {/* Theme Customization */}
      <div className="nexus-panel rounded-3xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Palette className="h-4 w-4 text-teal-300" aria-hidden="true" />
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Theme & Core Appearance
          </h3>
        </div>

        <div>
          <p className="text-xs text-slate-400 mb-2">Accent Spectrum</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(Object.keys(ACCENT_PRESETS) as AccentPresetId[]).map((presetId) => {
              const preset = ACCENT_PRESETS[presetId];
              const active = settings.accentPreset === presetId;
              return (
                <button
                  key={presetId}
                  type="button"
                  onClick={() => onUpdateSettings({ accentPreset: presetId })}
                  className={`flex min-h-[44px] items-center gap-3 rounded-2xl border px-3.5 py-2 text-left text-xs font-medium transition-colors ${
                    active
                      ? 'border-teal-300/45 bg-teal-400/15 text-slate-50'
                      : 'border-white/10 bg-black/25 text-slate-300 hover:border-white/20'
                  }`}
                >
                  <span
                    className="h-4 w-4 rounded-full shrink-0 border border-white/20"
                    style={{
                      background: `linear-gradient(135deg, ${preset.primary} 55%, ${preset.amber} 55%)`,
                    }}
                  />
                  <span>{preset.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <p className="text-xs text-slate-400 mb-2">Core Brain Particle Density</p>
            <div className="flex gap-1.5 rounded-2xl border border-white/10 bg-black/25 p-1">
              {(['minimal', 'standard', 'detailed'] as const).map((density) => (
                <button
                  key={density}
                  type="button"
                  onClick={() => onUpdateSettings({ coreDensity: density })}
                  className={`flex-1 min-h-[38px] rounded-xl text-xs font-medium capitalize transition-colors ${
                    settings.coreDensity === density
                      ? 'bg-teal-400/20 text-teal-100 border border-teal-300/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {density}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-slate-400">Glass Panel Opacity</span>
              <span className="font-mono-tabular text-slate-200">
                {Math.round(settings.panelOpacity * 100)}%
              </span>
            </div>
            <input
              type="range"
              min="0.55"
              max="0.92"
              step="0.02"
              value={settings.panelOpacity}
              onChange={(e) =>
                onUpdateSettings({ panelOpacity: Number(e.target.value) })
              }
              aria-label="Glass panel opacity"
              className="w-full accent-teal-400 h-10 cursor-pointer"
            />
          </div>
        </div>

        <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 border-t border-white/[0.08] pt-3">
          <div>
            <span className="text-sm font-medium text-slate-200">
              Reduced Motion
            </span>
            <p className="text-xs text-slate-400">
              Disables continuous rotation animations on the NEXUS core
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.reducedMotion}
            onChange={(e) =>
              onUpdateSettings({ reducedMotion: e.target.checked })
            }
            className="h-5 w-5 accent-teal-400"
          />
        </label>
      </div>

      {/* Gemini AI & API Security Architecture */}
      <div className="nexus-panel rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <KeyRound className="h-4 w-4 text-sky-400" aria-hidden="true" />
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Gemini AI Configuration & Key Security
          </h3>
        </div>

        <div>
          <label
            htmlFor="model-select"
            className="block text-xs text-slate-400 mb-1.5"
          >
            Active Gemini Model
          </label>
          <select
            id="model-select"
            value={settings.selectedModel}
            onChange={(e) =>
              onUpdateSettings({
                selectedModel: e.target.value as GeminiModelId,
              })
            }
            className="h-11 w-full rounded-xl border border-white/12 bg-[#141A22] px-3 text-sm text-slate-100 focus:border-teal-300/60 focus:outline-none"
          >
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} — {m.note}
              </option>
            ))}
          </select>
        </div>

        {settings.selectedModel === 'gemini-4-hydrogen' && (
          <div>
            <p className="text-xs text-slate-400 mb-2">
              Response Speed & Reasoning Depth
            </p>
            <div className="flex gap-1.5 rounded-xl border border-white/[0.08] bg-black/25 p-1">
              {(
                [
                  { id: 'low', label: 'Fast (Low)' },
                  { id: 'medium', label: 'Balanced' },
                  { id: 'high', label: 'Deep (High)' },
                ] as { id: ThinkingLevelPreset; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ thinkingLevel: opt.id })}
                  className={`flex-1 min-h-[38px] rounded-lg text-xs font-medium transition-colors ${
                    settings.thinkingLevel === opt.id
                      ? 'bg-teal-400/20 text-teal-100 border border-teal-300/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-xl border border-white/[0.08] bg-black/25 p-4 text-xs leading-relaxed text-slate-300 space-y-2">
          <p className="font-medium text-slate-100">
            Server Proxy Status:{' '}
            {serverStatus?.geminiKeyConfigured
              ? 'Connected (GEMINI_API_KEY active on server)'
              : 'Waiting for GEMINI_API_KEY in AI Studio Settings > Secrets'}
          </p>
          <p className="text-slate-400">
            API keys are never embedded in client source code, logs, or UI forms. Stage 2 routes Gemini requests through the Express backend proxy (/api/ai/chat). For a standalone native Android APK, use Android Keystore for session tokens and route Gemini traffic through a secure backend proxy, because any API key shipped inside a client APK can potentially be extracted.
          </p>
        </div>
      </div>

      {/* Voice & Speech */}
      <div className="nexus-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Mic className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Voice & Speech Settings (Stage 3 Active)
            </h3>
          </div>
          <span className="text-xs text-slate-400">
            STT: {isSpeechRecognitionSupported() ? 'Available' : 'Unavailable'} · TTS:{' '}
            {settings.ttsEngine === 'gemini-male' ? `Gemini (${settings.geminiVoice})` : 'Device TTS'}
          </span>
        </div>

        <div>
          <p className="text-xs text-slate-400 mb-2">Voice Synthesis Engine</p>
          <div className="flex gap-1.5 rounded-xl border border-white/[0.08] bg-black/25 p-1">
            {(
              [
                { id: 'device-tts', label: 'Instant Male Voice (Zero Delay)' },
                { id: 'gemini-male', label: 'Gemini Studio Voice (2–4s Cloud)' },
              ] as { id: TtsEngineMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onUpdateSettings({ ttsEngine: opt.id })}
                className={`flex-1 min-h-[38px] rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  settings.ttsEngine === opt.id
                    ? 'bg-teal-400/20 text-teal-100 border border-teal-300/40'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {settings.ttsEngine === 'gemini-male' && (
          <div>
            <p className="text-xs text-slate-400 mb-2">Male Voice Character</p>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-white/[0.08] bg-black/25 p-1">
              {(
                [
                  { id: 'Charon', label: 'Charon · Calm Male' },
                  { id: 'Fenrir', label: 'Fenrir · Deep Male' },
                  { id: 'Puck', label: 'Puck · Crisp Male' },
                ] as { id: GeminiMaleVoice; label: string }[]
              ).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onUpdateSettings({ geminiVoice: v.id })}
                  className={`min-h-[38px] rounded-lg px-2 text-xs font-medium transition-colors whitespace-nowrap truncate ${
                    settings.geminiVoice === v.id
                      ? 'bg-teal-400/20 text-teal-100 border border-teal-300/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <p className="text-xs text-slate-400 mb-2">Voice Tone Profile</p>
          <div className="flex flex-wrap gap-1.5 rounded-xl border border-white/[0.08] bg-black/25 p-1">
            {(
              [
                { id: 'jarvis-male', label: 'Male Assistant' },
                { id: 'synthetic-robotic', label: 'Robotic Precision' },
                { id: 'custom', label: 'Custom' },
              ] as { id: VoiceProfilePreset; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleSelectVoiceProfile(opt.id)}
                className={`flex-1 min-h-[38px] rounded-lg px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  settings.voiceProfile === opt.id
                    ? 'bg-teal-400/20 text-teal-100 border border-teal-300/40'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="speech-lang"
              className="block text-xs text-slate-400 mb-1.5"
            >
              Speech Language
            </label>
            <select
              id="speech-lang"
              value={settings.speechLanguage}
              onChange={(e) =>
                onUpdateSettings({ speechLanguage: e.target.value })
              }
              className="h-11 w-full rounded-xl border border-white/12 bg-[#141A22] px-3 text-sm text-slate-100 focus:border-teal-300/60 focus:outline-none"
            >
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="device-voice"
              className="block text-xs text-slate-400 mb-1.5"
            >
              Offline Fallback Voice ({voices.length} detected)
            </label>
            <select
              id="device-voice"
              value={settings.selectedVoiceURI}
              onChange={(e) =>
                onUpdateSettings({
                  selectedVoiceURI: e.target.value,
                  voiceProfile: e.target.value ? 'custom' : settings.voiceProfile,
                })
              }
              className="h-11 w-full rounded-xl border border-white/12 bg-[#141A22] px-3 text-sm text-slate-100 focus:border-teal-300/60 focus:outline-none"
            >
              <option value="">
                Auto Male Match
                {resolvedVoice ? ` (${resolvedVoice.name})` : ''}
              </option>
              {voices
                .filter(
                  (v, idx, arr) =>
                    arr.findIndex((other) => other.voiceURI === v.voiceURI) === idx
                )
                .map((v, idx) => (
                  <option key={`${v.voiceURI}-${v.lang}-${idx}`} value={v.voiceURI}>
                    {v.name} ({v.lang})
                  </option>
                ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="flex justify-between text-xs mb-1.5">
              <span className="text-slate-400">Playback Speed</span>
              <span className="font-mono-tabular text-slate-200">
                {settings.ttsRate.toFixed(2)}x
              </span>
            </div>
            <input
              type="range"
              min="0.75"
              max="1.4"
              step="0.02"
              value={settings.ttsRate}
              onChange={(e) =>
                onUpdateSettings({
                  ttsRate: Number(e.target.value),
                  voiceProfile: 'custom',
                })
              }
              aria-label="Text-to-speech rate"
              className="w-full accent-teal-400 h-11 cursor-pointer"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs mb-1.5">
              <span className="text-slate-400">Device TTS Pitch</span>
              <span className="font-mono-tabular text-slate-200">
                {settings.ttsPitch.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min="0.45"
              max="1.4"
              step="0.02"
              value={settings.ttsPitch}
              onChange={(e) =>
                onUpdateSettings({
                  ttsPitch: Number(e.target.value),
                  voiceProfile: 'custom',
                })
              }
              aria-label="Text-to-speech pitch"
              className="w-full accent-teal-400 h-11 cursor-pointer"
            />
          </div>
        </div>

        <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 border-t border-white/[0.08] pt-3">
          <div>
            <span className="text-sm font-medium text-slate-200">
              Speak AI Responses Automatically
            </span>
            <p className="text-xs text-slate-400">
              Reads NEXUS replies aloud using {settings.ttsEngine === 'gemini-male' ? `Gemini Male Voice (${settings.geminiVoice})` : 'device speech synthesis'}
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.autoSpeakResponses}
            onChange={(e) =>
              onUpdateSettings({ autoSpeakResponses: e.target.checked })
            }
            className="h-5 w-5 accent-teal-400"
          />
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              unlockAudioPlayback();
              setVoiceTestNote('Playing test voice...');
              const ok = speakText({
                text: 'NEXUS voice calibration online. All systems nominal.',
                language: settings.speechLanguage,
                rate: settings.ttsRate,
                pitch: settings.ttsPitch,
                ttsEngine: settings.ttsEngine,
                geminiVoice: settings.geminiVoice,
                voiceProfile: settings.voiceProfile,
                selectedVoiceURI: settings.selectedVoiceURI,
                preferMale: settings.voiceProfile !== 'custom',
                onStart: () => setVoiceTestNote('Speaking calibration line...'),
                onEnd: () => setVoiceTestNote('Voice test complete.'),
                onError: (msg) => setVoiceTestNote(msg),
              });
              if (!ok) {
                setVoiceTestNote('Voice engine unavailable on this device.');
              }
            }}
            className="min-h-[40px] rounded-xl border border-sky-400/35 bg-sky-500/15 px-3.5 py-2 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
          >
            Test Male Voice
          </button>
          <button
            type="button"
            onClick={() => {
              stopSpeaking();
              setVoiceTestNote('Stopped.');
            }}
            className="min-h-[40px] rounded-xl border border-white/12 px-3.5 py-2 text-xs font-medium text-slate-300 hover:border-slate-600"
          >
            Stop Test
          </button>
        </div>

        {voiceTestNote && (
          <p className="text-xs text-sky-200">{voiceTestNote}</p>
        )}

        <p className="text-xs leading-relaxed text-slate-400">
          Push-to-Talk is active. Gemini Male AI Voice renders natural male speech even when your phone only has a default female system TTS pack, with automatic offline fallback to device TTS.
        </p>
      </div>

      {/* Privacy & Consent Controls */}
      <div className="nexus-panel rounded-2xl p-5 space-y-3">
        <div className="flex items-center gap-2.5">
          <Shield className="h-4 w-4 text-sky-400" aria-hidden="true" />
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Privacy & Local-First Consent
          </h3>
        </div>

        <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 py-1">
          <div>
            <span className="text-sm font-medium text-slate-200">
              Ask Confirmation Before Opening Apps
            </span>
            <p className="text-xs text-slate-400">
              Off by default so YouTube, apps, torch, and web searches launch directly without extra prompts
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.requireConfirmationForActions}
            onChange={(e) =>
              onUpdateSettings({
                requireConfirmationForActions: e.target.checked,
              })
            }
            className="h-5 w-5 accent-teal-400"
          />
        </label>

        <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 border-t border-white/[0.08] pt-3">
          <div>
            <span className="text-sm font-medium text-slate-200">
              Allow Memory Context in AI Prompts
            </span>
            <p className="text-xs text-slate-400">
              Keep local memory strictly on-device unless you explicitly approve sharing relevant items
            </p>
          </div>
          <input
            type="checkbox"
            checked={settings.shareMemoryWithAI}
            onChange={(e) =>
              onUpdateSettings({ shareMemoryWithAI: e.target.checked })
            }
            className="h-5 w-5 accent-teal-400"
          />
        </label>

        <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-4 border-t border-white/[0.08] pt-3">
          <div>
            <span className="text-sm font-medium text-slate-200">
              Require Prompt Before Vision Image Upload
            </span>
            <p className="text-xs text-slate-400">
              Never capture camera frames silently or upload images without consent
            </p>
          </div>
          <input
            type="checkbox"
            checked={!settings.allowVisionUploads}
            onChange={(e) =>
              onUpdateSettings({ allowVisionUploads: !e.target.checked })
            }
            className="h-5 w-5 accent-teal-400"
          />
        </label>
      </div>

      {/* Permissions Summary + Device Info */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="nexus-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <h3 className="font-display text-sm font-semibold text-slate-100">
                Permission Overview
              </h3>
            </div>
            <button
              type="button"
              onClick={onNavigateToConsole}
              className="text-xs font-medium text-sky-300 hover:text-sky-200"
            >
              Manage in Console
            </button>
          </div>

          <div className="divide-y divide-white/[0.08] text-xs">
            {permissions.map((p) => (
              <div key={p.id} className="flex items-center justify-between py-2">
                <span className="text-slate-300">{p.label}</span>
                <span className="font-mono-tabular capitalize text-slate-400">
                  {p.state === 'native-only' ? 'Native APK' : p.state}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="nexus-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Android & App Information
            </h3>
          </div>

          <div className="space-y-1.5 text-xs text-slate-300">
            <p>
              <span className="text-slate-400">Application:</span> NEXUS Personal Assistant
            </p>
            <p>
              <span className="text-slate-400">Active Build Stage:</span> Stages 1–6 Complete (Ready for APK Packaging)
            </p>
            <p>
              <span className="text-slate-400">Target Device:</span> OPPO Reno 16C 5G · ColorOS 17
            </p>
            <p>
              <span className="text-slate-400">Installation Mode:</span>{' '}
              {isNativeAndroidApk()
                ? 'Native Android APK (Kotlin WebView)'
                : isInstalled
                  ? 'Standalone Android PWA'
                  : 'Web Browser Session'}
            </p>
          </div>

          {isNativeAndroidApk() && (
            <div className="pt-1 space-y-2">
              <p className="text-[11px] font-medium text-slate-300">
                Open OPPO / Android System Settings:
              </p>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: 'app-details', label: 'App Info & Permissions' },
                    { id: 'overlay', label: 'Display Over Apps' },
                    { id: 'accessibility', label: 'Accessibility' },
                    { id: 'write-settings', label: 'Modify Settings' },
                    { id: 'wifi', label: 'Wi-Fi' },
                    { id: 'bluetooth', label: 'Bluetooth' },
                    { id: 'sound', label: 'Sound' },
                    { id: 'settings', label: 'All Settings' },
                  ] as { id: SystemSettingsScreen; label: string }[]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openNativeSystemSettings(item.id)}
                    className="min-h-[36px] rounded-lg border border-sky-400/35 bg-sky-500/12 px-3 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={install}
              className="mt-2 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-500/20 border border-sky-400/40 text-xs font-medium text-sky-100 hover:bg-sky-500/30 transition-colors"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>Install NEXUS to OPPO Home Screen</span>
            </button>
          )}

          <div className="flex items-start gap-2 rounded-xl bg-black/25 p-3 text-[11px] leading-relaxed text-slate-400">
            <Info className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" aria-hidden="true" />
            <span>
              In Chrome on Android, tap the menu and choose &quot;Add to home screen&quot; → &quot;Install&quot; to run NEXUS full-screen. When running as the compiled APK, use the buttons above to open Android App Info, Overlay, or Accessibility settings directly.
            </span>
          </div>
        </div>
      </div>

      {/* APK Packaging Readiness Summary */}
      <div className="nexus-panel rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-100">
              Android Kotlin APK & Server Connection
            </h3>
            <p className="text-xs text-slate-400">
              {isNativeAndroidApk()
                ? 'Running inside native Kotlin APK. Set your published NEXUS server URL below for Gemini AI & Male Voice.'
                : 'Native Kotlin project (/android) + GitHub Actions APK builder included. Set your published server URL if packaging the APK.'}
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              const blueprint = {
                appName: 'NEXUS Personal Assistant',
                packageIdSuggestion: 'com.nexus.assistant',
                targetDevice: 'OPPO Reno 16C 5G (ColorOS 17)',
                pwaStartUrl: window.location.origin,
                stagesCompleted: [1, 2, 3, 4, 5, 6],
                backendRoutes: ['/api/system/status', '/api/ai/chat', '/api/ai/vision', '/api/voice/tts'],
                nativeAndroidPermissions: [
                  'android.permission.INTERNET',
                  'android.permission.RECORD_AUDIO',
                  'android.permission.CAMERA',
                  'android.permission.FLASHLIGHT',
                  'android.permission.POST_NOTIFICATIONS',
                  'android.permission.SCHEDULE_EXACT_ALARM',
                  'android.permission.QUERY_ALL_PACKAGES',
                  'android.permission.SYSTEM_ALERT_WINDOW',
                  'android.permission.BIND_ACCESSIBILITY_SERVICE',
                ],
                generatedAt: new Date().toISOString(),
              };
              const jsonText = JSON.stringify(blueprint, null, 2);
              if (isNativeAndroidApk()) {
                try {
                  if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(jsonText);
                    setBlueprintNote('Copied APK Blueprint JSON to clipboard.');
                    return;
                  }
                } catch {
                  // Fallback below
                }
              }
              const blob = new Blob([jsonText], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'nexus-apk-blueprint.json';
              a.click();
              URL.revokeObjectURL(url);
              setBlueprintNote('Exported nexus-apk-blueprint.json.');
            }}
            className="flex min-h-[40px] items-center gap-2 rounded-xl border border-sky-400/40 bg-sky-500/15 px-3.5 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Export APK Blueprint JSON</span>
          </button>
        </div>

        {blueprintNote && (
          <p className="text-xs text-sky-200">{blueprintNote}</p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center pt-1">
          <input
            type="url"
            value={apkServerUrl}
            onChange={(e) => {
              setApkServerUrl(e.target.value);
              setApkServerSaved(false);
              setServerTestNote(null);
            }}
            placeholder={DEFAULT_HOSTED_SERVER_URL}
            aria-label="APK Backend Server URL"
            className="h-11 flex-1 rounded-xl border border-white/12 bg-[#141A22] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-teal-300/60 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => {
              setApiBaseUrl(apkServerUrl);
              setApkServerSaved(true);
              setServerTestNote('Saved server URL.');
              onRefreshServer?.();
            }}
            className="min-h-[44px] rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 hover:bg-sky-400"
          >
            {apkServerSaved ? 'Saved URL' : 'Save Server URL'}
          </button>
          <button
            type="button"
            disabled={testingServer}
            onClick={async () => {
              setApiBaseUrl(apkServerUrl);
              setApkServerSaved(true);
              setTestingServer(true);
              const { data, error } = await fetchServerStatus();
              setTestingServer(false);
              onRefreshServer?.();
              if (data?.serverOnline) {
                setServerTestNote(
                  `Connected! ${data.geminiKeyConfigured ? 'Gemini AI Ready.' : 'Server reachable (awaiting GEMINI_API_KEY).'}`
                );
              } else {
                setServerTestNote(
                  `Failed (${error ?? 'unreachable'}). Note: private "ais-pre-..." URLs require AI Studio login — use your public Published Cloud Run URL.`
                );
              }
            }}
            className="min-h-[44px] rounded-xl border border-slate-700 bg-slate-900 px-4 text-xs font-medium text-slate-200 hover:border-sky-400/50"
          >
            {testingServer ? 'Testing...' : 'Test Connection'}
          </button>
        </div>

        {serverTestNote && (
          <p className="text-xs text-sky-200 bg-black/25 rounded-xl px-3 py-2 border border-white/[0.08]">
            {serverTestNote}
          </p>
        )}
      </div>
    </section>
  );
};
