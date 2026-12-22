import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Cpu,
  Download,
  ExternalLink,
  Image as ImageIcon,
  ImagePlus,
  KeyRound,
  Lock,
  Mic,
  Palette,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  addBackgroundPhoto,
  clearAllBackgroundPhotos,
  deleteBackgroundPhoto,
  loadSavedBackgrounds,
  subscribeBackgroundsUpdated,
  type SavedBackgroundPhoto,
} from '../core/backgroundStore';
import { fetchServerStatus } from '../core/diagnostics';
import {
  clearRecentBridgeErrors,
  DEFAULT_HOSTED_SERVER_URL,
  getApiBaseUrl,
  getNativeBridgeStatus,
  getRecentBridgeErrors,
  isNativeAndroidApk,
  openNativeSystemSettings,
  setApiBaseUrl,
  subscribeBridgeErrors,
  type BridgeErrorEvent,
  type SystemSettingsScreen,
} from '../core/nativeBridge';
import { ACCENT_PRESETS } from '../core/settingsStore';
import type {
  AccentPresetId,
  AnimationIntensity,
  GeminiMaleVoice,
  HybridRoutingMode,
  NexusModelId,
  NexusSettings,
  PermissionSnapshot,
  SystemStatusResponse,
  VoiceProfilePreset,
} from '../core/types';
import { LocalGemmaPanel } from './LocalGemmaPanel';
import { CoreSelector } from './core/CoreSelector';
import {
  clearAuditLogs,
  hasStoredAppLockPin,
  loadAppLockSettings,
  loadAuditLogs,
  saveAppLockSettings,
  setAppLockPin,
  subscribeAuditLogs,
  type ActionAuditLogEntry,
  type AppLockSettings,
} from '../modules/safety/safetyGuardrails';
import {
  getBackendAuthSnapshot,
  logoutBackendSession,
  openBackendAuthPrompt,
  subscribeBackendAuth,
  type BackendAuthSnapshot,
} from '../core/apiAuth';
import {
  getAvailableVoices,
  speakText,
  stopSpeaking,
  subscribeVoicesChanged,
  unlockAudioPlayback,
} from '../modules/voice/voiceService';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface SettingsViewProps {
  settings: NexusSettings;
  permissions: PermissionSnapshot[];
  serverStatus: SystemStatusResponse | null;
  serverHealthState?: 'checking' | 'online' | 'offline';
  serverHealthError?: string | null;
  onUpdateSettings: (partial: Partial<NexusSettings>) => void;
  onResetSettings: () => void;
  onClearAllConversations?: () => Promise<void> | void;
  onNavigateToConsole: () => void;
  onOpenStudio?: () => void;
  onOpenControlHub?: () => void;
  onOpenDeveloperMode?: () => void;
  onRefreshServer?: () => void;
  onRefreshPermissions?: () => void;
}

const MODELS: { id: NexusModelId; label: string }[] = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite (Fast Cloud Default)' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Deep Cloud Reasoning)' },
  { id: 'gemma-4-e2b-it', label: 'Gemma 4 E2B Instruct (On-Device Offline · LiteRT-LM)' },
];

function mapPermissionToSettingsScreen(id: PermissionSnapshot['id']): SystemSettingsScreen {
  switch (id) {
    case 'accessibility':
      return 'accessibility';
    case 'notification_listener':
      return 'notification-listener';
    case 'overlay':
      return 'overlay';
    case 'usage_stats':
      return 'usage-access';
    case 'manage_storage':
      return 'storage-manage';
    case 'write_settings':
      return 'write-settings';
    default:
      return 'app-details';
  }
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  permissions,
  serverStatus,
  serverHealthState = 'checking',
  serverHealthError,
  onUpdateSettings,
  onResetSettings,
  onClearAllConversations,
  onNavigateToConsole,
  onOpenStudio,
  onOpenControlHub,
  onOpenDeveloperMode,
  onRefreshServer,
  onRefreshPermissions,
}) => {
  const { isInstallable, isInstalled, install } = usePWAInstall();
  const [backendUrl, setBackendUrl] = useState(
    () => getApiBaseUrl() || (isNativeAndroidApk() ? DEFAULT_HOSTED_SERVER_URL : '')
  );
  const [urlSaved, setUrlSaved] = useState(false);
  const [testingServer, setTestingServer] = useState(false);
  const [serverTestNote, setServerTestNote] = useState<string | null>(null);
  const [voiceTestNote, setVoiceTestNote] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => getAvailableVoices());
  const [backendAuth, setBackendAuth] = useState<BackendAuthSnapshot>(() => getBackendAuthSnapshot());
  const [privacyNote, setPrivacyNote] = useState<string | null>(null);

  // Custom gallery background photos
  const [backgrounds, setBackgrounds] = useState<SavedBackgroundPhoto[]>([]);
  const [uploadingBg, setUploadingBg] = useState(false);
  const [bgStatus, setBgStatus] = useState<string | null>(null);
  const bgInputRef = useRef<HTMLInputElement | null>(null);

  // App Lock state
  const [appLock, setAppLock] = useState<AppLockSettings>(() => loadAppLockSettings());
  const [pinInput, setPinInput] = useState('');
  const [lockMessage, setLockMessage] = useState<string | null>(null);
  const [savingPin, setSavingPin] = useState(false);

  // Diagnostics & Audit Logs
  const [bridgeErrors, setBridgeErrors] = useState<BridgeErrorEvent[]>(() => getRecentBridgeErrors());
  const [auditLogs, setAuditLogs] = useState<ActionAuditLogEntry[]>(() => loadAuditLogs());
  const bridgeStatus = getNativeBridgeStatus();

  useEffect(() => {
    setVoices(getAvailableVoices());
    void loadSavedBackgrounds().then(setBackgrounds);
    const unsubVoices = subscribeVoicesChanged(() => setVoices(getAvailableVoices()));
    const unsubErrors = subscribeBridgeErrors(() => setBridgeErrors(getRecentBridgeErrors()));
    const unsubAudit = subscribeAuditLogs(setAuditLogs);
    const unsubAuth = subscribeBackendAuth(setBackendAuth);
    const unsubLock = (() => {
      const handler = () => setAppLock(loadAppLockSettings());
      window.addEventListener('nexus-applock-updated', handler);
      return () => window.removeEventListener('nexus-applock-updated', handler);
    })();
    const unsubBg = subscribeBackgroundsUpdated(() => {
      void loadSavedBackgrounds().then(setBackgrounds);
    });
    return () => {
      unsubVoices();
      unsubErrors();
      unsubAudit();
      unsubAuth();
      unsubLock();
      unsubBg();
    };
  }, []);

  const handleGalleryUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    setUploadingBg(true);
    setBgStatus(null);
    let lastAdded: SavedBackgroundPhoto | null = null;
    try {
      for (const file of Array.from(files).slice(0, 6)) {
        lastAdded = await addBackgroundPhoto(file);
      }
      if (lastAdded) {
        onUpdateSettings({ backgroundEnabled: true, backgroundId: lastAdded.id });
        setBgStatus(
          files.length > 1
            ? `Added ${Math.min(files.length, 6)} gallery photos as backgrounds.`
            : `Set "${lastAdded.name}" as your background.`
        );
      }
    } catch (err) {
      setBgStatus(err instanceof Error ? err.message : 'Could not add photo from gallery.');
    } finally {
      setUploadingBg(false);
      if (bgInputRef.current) bgInputRef.current.value = '';
    }
  };

  const handleDeleteBackground = async (id: string) => {
    await deleteBackgroundPhoto(id);
    const remaining = await loadSavedBackgrounds();
    setBackgrounds(remaining);
    if (settings.backgroundId === id) {
      onUpdateSettings({ backgroundId: remaining[0]?.id ?? null });
    }
    setBgStatus('Removed background photo.');
  };

  const handleClearBackgrounds = async () => {
    await clearAllBackgroundPhotos();
    setBackgrounds([]);
    onUpdateSettings({ backgroundId: null });
    setBgStatus('Cleared all custom background photos.');
  };

  const handleSaveBackendUrl = () => {
    const result = setApiBaseUrl(backendUrl);
    if (!result.ok) {
      setUrlSaved(false);
      setServerTestNote(result.error ?? 'Invalid backend URL.');
      return;
    }
    setBackendUrl(result.normalized);
    setUrlSaved(true);
    setServerTestNote(result.normalized ? 'Saved validated backend URL.' : 'Using built-in same-origin server.');
    onRefreshServer?.();
  };

  const handleTestBackend = async () => {
    const result = setApiBaseUrl(backendUrl);
    if (!result.ok) {
      setUrlSaved(false);
      setServerTestNote(result.error ?? 'Invalid backend URL.');
      return;
    }
    setBackendUrl(result.normalized);
    setUrlSaved(true);
    setTestingServer(true);
    const { data, error } = await fetchServerStatus();
    setTestingServer(false);
    onRefreshServer?.();
    if (data?.serverOnline) {
      setServerTestNote(
        `Connected. ${data.geminiKeyConfigured ? 'Gemini API ready on server.' : 'Server online (GEMINI_API_KEY missing).'}`
      );
    } else {
      setServerTestNote(`Offline (${error ?? 'unreachable'}). Local device actions still work.`);
    }
  };

  const handleUpdatePin = async () => {
    if (pinInput.length < 4) {
      setLockMessage('PIN must be 4 to 8 digits.');
      return;
    }
    setSavingPin(true);
    try {
      const next = await setAppLockPin(pinInput, {
        enabled: true,
        requireOnResume: appLock.requireOnResume,
      });
      setAppLock(next);
      setPinInput('');
      setLockMessage('App Lock PIN hashed (PBKDF2-SHA256) and enabled.');
    } catch (err) {
      setLockMessage(err instanceof Error ? err.message : 'Unable to save App Lock PIN.');
    } finally {
      setSavingPin(false);
    }
  };

  const handleToggleLock = async (enabled: boolean) => {
    if (enabled && !hasStoredAppLockPin(appLock) && pinInput.length < 4) {
      setLockMessage('Set a 4–8 digit PIN first before enabling App Lock.');
      return;
    }
    if (enabled && pinInput.length >= 4) {
      await handleUpdatePin();
      return;
    }
    const next: AppLockSettings = {
      ...appLock,
      enabled,
      biometricEnabled: false,
    };
    saveAppLockSettings(next);
    setAppLock(next);
    setPinInput('');
    setLockMessage(enabled ? 'App Lock enabled.' : 'App Lock disabled.');
  };

  const handleSelectVoiceProfile = (profile: VoiceProfilePreset) => {
    if (profile === 'jarvis-male') {
      onUpdateSettings({ voiceProfile: profile, ttsPitch: 0.78, ttsRate: 0.98 });
    } else if (profile === 'synthetic-robotic') {
      onUpdateSettings({ voiceProfile: profile, ttsPitch: 0.62, ttsRate: 1.04 });
    } else {
      onUpdateSettings({ voiceProfile: profile });
    }
  };

  const badgeForPermission = (state: PermissionSnapshot['state']) => {
    if (state === 'granted') {
      return 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300';
    }
    if (state === 'native-only') {
      return 'border-white/10 bg-white/5 text-[#8995A3]';
    }
    return 'border-[#FF9F1C]/40 bg-[#FF9F1C]/15 text-[#FF9F1C]';
  };

  const labelForPermission = (state: PermissionSnapshot['state']) => {
    if (state === 'granted') return 'Granted';
    if (state === 'native-only') return 'APK Only';
    if (state === 'denied') return 'Denied';
    return 'Missing';
  };

  return (
    <section aria-label="Settings" className="mx-auto max-w-2xl space-y-5 pb-24 text-white">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-white">Settings & Diagnostics</h2>
          <p className="text-xs text-[#8995A3]">com.nexus.assistant · Private single-user build</p>
        </div>
        <button
          type="button"
          onClick={onResetSettings}
          className="flex items-center gap-1.5 rounded-2xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-slate-300 hover:border-[#FF9F1C]/40 hover:text-[#FF9F1C]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </button>
      </div>

      {/* NEXUS 2.0 LAUNCHERS */}
      {(onOpenStudio || onOpenControlHub || onOpenDeveloperMode) && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {onOpenStudio && (
            <button
              type="button"
              onClick={onOpenStudio}
              className="nexus-panel-interactive flex items-center justify-between gap-3 rounded-[24px] p-4 text-left"
            >
              <div>
                <p className="font-display text-sm font-bold text-white">Customization Studio</p>
                <p className="text-[11px] text-[#8995A3]">Themes, orb, widgets, persona & presets</p>
              </div>
              <Palette className="h-5 w-5 shrink-0 text-[#19E6D4]" />
            </button>
          )}
          {onOpenControlHub && (
            <button
              type="button"
              onClick={onOpenControlHub}
              className="nexus-panel-interactive flex items-center justify-between gap-3 rounded-[24px] p-4 text-left"
            >
              <div>
                <p className="font-display text-sm font-bold text-white">NEXUS 2.0 Control Center</p>
                <p className="text-[11px] text-[#8995A3]">Agents, Evolution, Trust & Models</p>
              </div>
              <Cpu className="h-5 w-5 shrink-0 text-[#FF9F1C]" />
            </button>
          )}
          {onOpenDeveloperMode && (
            <button
              type="button"
              onClick={onOpenDeveloperMode}
              className="nexus-panel-interactive flex items-center justify-between gap-3 rounded-[24px] p-4 text-left"
            >
              <div>
                <p className="font-display text-sm font-bold text-white">Developer Mode</p>
                <p className="text-[11px] text-[#8995A3]">Cloud continuity, checkpoints & planning</p>
              </div>
              <Terminal className="h-5 w-5 shrink-0 text-[#19E6D4]" />
            </button>
          )}
        </div>
      )}

      {/* 1. APPEARANCE */}
      <div className="nexus-panel space-y-4 rounded-[24px] p-5">
        <div className="flex items-center gap-2.5">
          <Palette className="h-4 w-4 text-[#19E6D4]" />
          <h3 className="font-display text-sm font-bold text-white">Appearance</h3>
        </div>

        {/* Customisation -> AI Core Appearance */}
        <div className="border-b border-white/10 pb-4">
          <CoreSelector
            selected={settings.coreAppearance}
            quality={settings.coreQuality}
            reducedMotion={settings.reducedMotion}
            onSelect={(id) => onUpdateSettings({ coreAppearance: id })}
            onSelectQuality={(q) => onUpdateSettings({ coreQuality: q })}
            onRestoreDefault={() =>
              onUpdateSettings({ coreAppearance: 'default', coreQuality: 'auto' })
            }
          />
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(Object.keys(ACCENT_PRESETS) as AccentPresetId[]).map((presetId) => {
            const preset = ACCENT_PRESETS[presetId];
            const active = settings.accentPreset === presetId;
            return (
              <button
                key={presetId}
                type="button"
                onClick={() => onUpdateSettings({ accentPreset: presetId })}
                className={`flex items-center gap-2.5 rounded-2xl border px-3 py-2.5 text-left text-xs font-medium ${
                  active
                    ? 'border-[#19E6D4]/45 bg-[#19E6D4]/15 text-white'
                    : 'border-white/10 bg-[#0B0F14] text-[#8995A3]'
                }`}
              >
                <span
                  className="h-4 w-4 shrink-0 rounded-full border border-white/25"
                  style={{
                    background:
                      presetId === 'grayscale'
                        ? 'linear-gradient(135deg, #ffffff 0%, #737373 52%, #000000 100%)'
                        : presetId === 'smoked-glass'
                          ? 'linear-gradient(135deg, #2AF5E4 0%, #334155 50%, #FFB347 100%)'
                          : `linear-gradient(135deg, ${preset.primary} 55%, ${preset.amber} 55%)`,
                  }}
                />
                <span className="truncate">{preset.name}</span>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <p className="mb-1.5 text-xs text-[#8995A3]">Animation Intensity</p>
            <div className="flex gap-1 rounded-2xl border border-white/10 bg-[#0B0F14] p-1">
              {(['low', 'balanced', 'high'] as AnimationIntensity[]).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => onUpdateSettings({ animationIntensity: lvl })}
                  className={`flex-1 rounded-xl py-1.5 text-[11px] font-medium capitalize ${
                    settings.animationIntensity === lvl
                      ? 'bg-[#19E6D4]/20 text-[#19E6D4]'
                      : 'text-[#8995A3]'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex justify-between text-xs">
              <span className="text-[#8995A3]">Glass Opacity</span>
              <span className="font-mono text-white">{Math.round(settings.panelOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min="0.55"
              max="0.92"
              step="0.02"
              value={settings.panelOpacity}
              onChange={(e) => onUpdateSettings({ panelOpacity: Number(e.target.value) })}
              className="w-full accent-[#19E6D4]"
            />
          </div>
        </div>

        <label className="flex cursor-pointer items-center justify-between border-t border-white/10 pt-3">
          <div>
            <p className="text-xs font-medium text-white">Reduced Motion</p>
            <p className="text-[11px] text-[#8995A3]">Minimize continuous ring & particle animations</p>
          </div>
          <input
            type="checkbox"
            checked={settings.reducedMotion}
            onChange={(e) => onUpdateSettings({ reducedMotion: e.target.checked })}
            className="h-5 w-5 accent-[#19E6D4]"
          />
        </label>

        {/* Custom Gallery Background Photo */}
        <div className="space-y-3 border-t border-white/10 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ImageIcon className="h-4 w-4 text-[#19E6D4]" />
              <div>
                <p className="text-xs font-semibold text-white">Custom Background Photo</p>
                <p className="text-[11px] text-[#8995A3]">
                  Pick photos from your gallery to display behind frosted glass
                </p>
              </div>
            </div>
            <label className="flex items-center gap-1.5 text-[11px] text-[#8995A3]">
              <span>Show</span>
              <input
                type="checkbox"
                checked={settings.backgroundEnabled}
                onChange={(e) => onUpdateSettings({ backgroundEnabled: e.target.checked })}
                className="h-4 w-4 accent-[#19E6D4]"
              />
            </label>
          </div>

          <input
            ref={bgInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => void handleGalleryUpload(e)}
            className="sr-only"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={uploadingBg}
              onClick={() => bgInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-2xl border border-[#19E6D4]/45 bg-[#19E6D4]/15 px-3.5 py-2 text-xs font-semibold text-[#19E6D4] transition-colors hover:bg-[#19E6D4]/25 disabled:opacity-50"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              {uploadingBg ? 'Adding...' : 'Add from Gallery'}
            </button>

            {settings.backgroundId && (
              <button
                type="button"
                onClick={() => onUpdateSettings({ backgroundId: null })}
                className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-slate-300 hover:border-white/25 hover:text-white"
              >
                Use Default Theme
              </button>
            )}

            {backgrounds.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearBackgrounds()}
                className="ml-auto flex items-center gap-1 rounded-2xl border border-white/10 px-3 py-2 text-[11px] text-[#8995A3] hover:border-rose-500/40 hover:text-rose-400"
              >
                <Trash2 className="h-3 w-3" />
                Clear All
              </button>
            )}
          </div>

          {backgrounds.length > 0 && (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {backgrounds.map((bg) => {
                const isSelected = settings.backgroundEnabled && settings.backgroundId === bg.id;
                return (
                  <div
                    key={bg.id}
                    className={`group relative aspect-[3/4] overflow-hidden rounded-2xl border transition-all ${
                      isSelected
                        ? 'border-[#19E6D4] ring-2 ring-[#19E6D4]/40'
                        : 'border-white/15 hover:border-white/40'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ backgroundEnabled: true, backgroundId: bg.id })
                      }
                      aria-label={`Use ${bg.name} as background`}
                      className="h-full w-full"
                    >
                      <img
                        src={bg.dataUrl}
                        alt={bg.name}
                        className="h-full w-full object-cover"
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteBackground(bg.id)}
                      aria-label={`Remove ${bg.name}`}
                      className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-white/85 hover:bg-rose-500 hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {backgrounds.length > 0 && (
            <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex justify-between text-[11px]">
                  <span className="text-[#8995A3]">Background Blur</span>
                  <span className="font-mono text-white">{settings.backgroundBlur}px</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="24"
                  step="1"
                  value={settings.backgroundBlur}
                  onChange={(e) => onUpdateSettings({ backgroundBlur: Number(e.target.value) })}
                  className="w-full accent-[#19E6D4]"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-[11px]">
                  <span className="text-[#8995A3]">Dark Tint Overlay</span>
                  <span className="font-mono text-white">{settings.backgroundDim}%</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="85"
                  step="2"
                  value={settings.backgroundDim}
                  onChange={(e) => onUpdateSettings({ backgroundDim: Number(e.target.value) })}
                  className="w-full accent-[#19E6D4]"
                />
              </div>

              <div className="sm:col-span-2">
                <p className="mb-1.5 text-[11px] text-[#8995A3]">Photo Framing</p>
                <div className="flex gap-1 rounded-2xl border border-white/10 bg-[#0B0F14] p-1">
                  {(['cover', 'contain'] as const).map((fit) => (
                    <button
                      key={fit}
                      type="button"
                      onClick={() => onUpdateSettings({ backgroundFit: fit })}
                      className={`flex-1 rounded-xl py-1.5 text-[11px] font-medium capitalize ${
                        settings.backgroundFit === fit
                          ? 'bg-[#19E6D4]/20 text-[#19E6D4]'
                          : 'text-[#8995A3]'
                      }`}
                    >
                      {fit === 'cover' ? 'Fill Screen (Cover)' : 'Fit Full Photo'}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {bgStatus && <p className="font-mono text-[11px] text-[#19E6D4]">{bgStatus}</p>}
        </div>
      </div>

      {/* 2. AI & BACKEND */}
      <div className="nexus-panel space-y-4 rounded-[24px] p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 text-[#19E6D4]" />
            <h3 className="font-display text-sm font-bold text-white">AI & Backend</h3>
          </div>
          <span
            className={`flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] ${
              serverHealthState === 'online'
                ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                : 'border-[#FF9F1C]/40 bg-[#FF9F1C]/15 text-[#FF9F1C]'
            }`}
          >
            {serverHealthState === 'online' ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {serverHealthState === 'online'
              ? 'Online'
              : serverHealthState === 'checking'
                ? 'Checking'
                : 'Offline'}
          </span>
        </div>

        <div>
          <label htmlFor="nexus-backend-url" className="mb-1.5 block text-xs text-[#8995A3]">
            Editable Backend Server URL
          </label>
          <input
            id="nexus-backend-url"
            type="url"
            value={backendUrl}
            onChange={(e) => {
              setBackendUrl(e.target.value);
              setUrlSaved(false);
              setServerTestNote(null);
            }}
            placeholder={
              isNativeAndroidApk()
                ? DEFAULT_HOSTED_SERVER_URL
                : 'Leave empty for built-in same-origin server'
            }
            className="w-full rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 font-mono text-xs text-white focus:border-[#19E6D4]/50 focus:outline-none"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleSaveBackendUrl}
              className="rounded-xl bg-[#19E6D4] px-4 py-2 text-xs font-bold text-[#0B0F14]"
            >
              {urlSaved ? 'Saved' : 'Save URL'}
            </button>
            <button
              type="button"
              disabled={testingServer}
              onClick={() => void handleTestBackend()}
              className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-xs font-medium text-white"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${testingServer ? 'animate-spin' : ''}`} />
              Health Check
            </button>
          </div>
          {(serverTestNote || serverHealthError) && (
            <p className="mt-2 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2 font-mono text-[11px] text-[#FF9F1C]">
              {serverTestNote || serverHealthError}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="nexus-model-select" className="mb-1.5 block text-xs text-[#8995A3]">
            Active AI Model
          </label>
          <select
            id="nexus-model-select"
            value={settings.selectedModel}
            onChange={(e) => onUpdateSettings({ selectedModel: e.target.value as NexusModelId })}
            className="w-full rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2.5 text-xs text-white"
          >
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>

        <LocalGemmaPanel />

        {/* Phase 5.3: Hybrid Local/Cloud Routing & Privacy Guards */}
        <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#0B0F14] p-3.5">
          <div>
            <label htmlFor="nexus-settings-routing-mode" className="mb-1.5 block text-xs font-medium text-white">
              Local / Cloud Routing Mode
            </label>
            <select
              id="nexus-settings-routing-mode"
              value={settings.routingMode}
              onChange={(e) => onUpdateSettings({ routingMode: e.target.value as HybridRoutingMode })}
              className="w-full rounded-xl border border-white/10 bg-[#05080D] px-3 py-2 text-xs text-white"
            >
              <option value="intelligent">Intelligent (Privacy-first, asks before escalating to cloud)</option>
              <option value="local-only">Local Only (Strictly on-device Gemma 4 E2B, never uses cloud)</option>
              <option value="cloud-only">Cloud Only (Always Gemini; still guards private chats)</option>
              <option value="manual">Manual (Ask me to pick Local or Cloud on every prompt)</option>
            </select>
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={settings.privateConversationMode}
              onChange={(e) => onUpdateSettings({ privateConversationMode: e.target.checked })}
              className="mt-0.5 rounded border-white/25 bg-black/50 accent-[#19E6D4]"
            />
            <span>
              <strong className="font-medium text-white">Private Conversations by Default</strong> — keeps prompts on Local Gemma unless you explicitly approve Cloud Gemini.
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={settings.allowCloudHistoryUpload}
              onChange={(e) => onUpdateSettings({ allowCloudHistoryUpload: e.target.checked })}
              className="mt-0.5 rounded border-white/25 bg-black/50 accent-[#19E6D4]"
            />
            <span>
              <strong className="font-medium text-white">Allow Uploading Local History to Gemini</strong> — off by default so prior local turns never auto-upload.
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={settings.requireCloudConsentOnFallback}
              onChange={(e) => onUpdateSettings({ requireCloudConsentOnFallback: e.target.checked })}
              className="mt-0.5 rounded border-white/25 bg-black/50 accent-[#19E6D4]"
            />
            <span>
              <strong className="font-medium text-white">Ask Before Using Cloud Gemini</strong> — never silently switch providers when a prompt exceeds Local Gemma limits.
            </span>
          </label>
        </div>

        <p className="rounded-2xl border border-white/[0.06] bg-[#0B0F14] p-3 text-[11px] leading-relaxed text-[#8995A3]">
          API keys stay strictly server-side ({serverStatus?.geminiKeyConfigured ? 'GEMINI_API_KEY configured' : 'awaiting GEMINI_API_KEY on backend'}). Cloud chat, multimodal analysis, and Gemini TTS send requests to the authenticated backend; Local Only mode runs strictly on-device with no silent cloud fallback.
        </p>

        {/* Backend API Session Protection */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#0B0F14] px-3.5 py-3">
          <div>
            <p className="text-xs font-semibold text-white">
              Backend API Session:{' '}
              <span className={backendAuth.authenticated ? 'text-emerald-300' : 'text-[#FF9F1C]'}>
                {backendAuth.authenticated
                  ? 'Authenticated (memory-only token)'
                  : backendAuth.needsClaim
                    ? 'Awaiting First-Run Owner Passphrase'
                    : 'Locked'}
              </span>
            </p>
            <p className="text-[11px] text-[#8995A3]">
              Protects all /api/ai/* and /api/voice/tts endpoints without storing credentials in localStorage.
            </p>
          </div>
          <div className="flex gap-2">
            {backendAuth.authenticated ? (
              <button
                type="button"
                onClick={() => void logoutBackendSession()}
                className="rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-rose-400/40 hover:text-rose-300"
              >
                Lock Session
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openBackendAuthPrompt()}
                className="rounded-xl bg-[#19E6D4] px-3.5 py-1.5 text-xs font-bold text-[#0B0F14]"
              >
                {backendAuth.needsClaim ? 'Claim Passphrase' : 'Unlock Backend'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 3. VOICE */}
      <div className="nexus-panel space-y-4 rounded-[24px] p-5">
        <div className="flex items-center gap-2.5">
          <Mic className="h-4 w-4 text-[#19E6D4]" />
          <h3 className="font-display text-sm font-bold text-white">Voice & Wake Word</h3>
        </div>

        <label className="flex cursor-pointer items-center justify-between">
          <div>
            <p className="text-xs font-medium text-white">Wake Word Activation</p>
            <p className="text-[11px] text-[#8995A3]">Listen for phrase when continuous mode is active</p>
          </div>
          <input
            type="checkbox"
            checked={settings.wakeWordEnabled}
            onChange={(e) => onUpdateSettings({ wakeWordEnabled: e.target.checked })}
            className="h-5 w-5 accent-[#19E6D4]"
          />
        </label>

        {settings.wakeWordEnabled && (
          <input
            type="text"
            value={settings.wakeWordPhrase}
            onChange={(e) => onUpdateSettings({ wakeWordPhrase: e.target.value })}
            placeholder="hey nexus"
            className="w-full rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2 font-mono text-xs text-white"
          />
        )}

        <label className="flex cursor-pointer items-center justify-between border-t border-white/10 pt-3">
          <div>
            <p className="text-xs font-medium text-white">Continuous Voice Mode</p>
            <p className="text-[11px] text-[#8995A3]">Re-arm microphone automatically after spoken responses</p>
          </div>
          <input
            type="checkbox"
            checked={settings.continuousVoiceMode}
            onChange={(e) => onUpdateSettings({ continuousVoiceMode: e.target.checked })}
            className="h-5 w-5 accent-[#19E6D4]"
          />
        </label>

        <label className="flex cursor-pointer items-center justify-between border-t border-white/10 pt-3">
          <div>
            <p className="text-xs font-medium text-white">Spoken Confirmations</p>
            <p className="text-[11px] text-[#8995A3]">Speak AI replies and action confirmations automatically</p>
          </div>
          <input
            type="checkbox"
            checked={settings.autoSpeakResponses}
            onChange={(e) => onUpdateSettings({ autoSpeakResponses: e.target.checked })}
            className="h-5 w-5 accent-[#19E6D4]"
          />
        </label>

        <div className="space-y-2 border-t border-white/10 pt-3">
          <p className="text-xs font-medium text-white">Voice Language (English · Hinglish · Hindi)</p>
          <div className="grid grid-cols-4 gap-1.5 rounded-2xl border border-white/10 bg-[#0B0F14] p-1">
            {(
              [
                { id: 'auto', label: 'Auto' },
                { id: 'en-US', label: 'English' },
                { id: 'en-IN', label: 'Hinglish' },
                { id: 'hi-IN', label: 'Hindi' },
              ] as const
            ).map((lang) => (
              <button
                key={lang.id}
                type="button"
                onClick={() =>
                  onUpdateSettings({
                    voiceLanguageMode: lang.id,
                    speechLanguage: lang.id === 'auto' ? 'en-IN' : lang.id,
                  })
                }
                className={`rounded-xl py-2 text-xs font-medium ${
                  (settings.voiceLanguageMode ?? 'auto') === lang.id
                    ? 'bg-[#19E6D4]/20 text-[#19E6D4]'
                    : 'text-[#8995A3]'
                }`}
              >
                {lang.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="flex justify-between font-mono text-[11px] text-[#8995A3]">
              <span>Voice Volume</span>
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

          <label className="space-y-1">
            <span className="flex justify-between font-mono text-[11px] text-[#8995A3]">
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
        </div>

        <label className="flex cursor-pointer items-center justify-between border-t border-white/10 pt-3">
          <div>
            <p className="text-xs font-medium text-white">Foreground Voice Notification (APK)</p>
            <p className="text-[11px] text-[#8995A3]">Display ongoing microphone notification when hands-free session runs</p>
          </div>
          <input
            type="checkbox"
            checked={Boolean(settings.foregroundVoiceSessionEnabled)}
            onChange={(e) => onUpdateSettings({ foregroundVoiceSessionEnabled: e.target.checked })}
            className="h-5 w-5 accent-[#19E6D4]"
          />
        </label>

        <div className="grid grid-cols-3 gap-1.5 rounded-2xl border border-white/10 bg-[#0B0F14] p-1">
          {(
            [
              { id: 'Charon', label: 'Charon' },
              { id: 'Fenrir', label: 'Fenrir' },
              { id: 'Puck', label: 'Puck' },
            ] as { id: GeminiMaleVoice; label: string }[]
          ).map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => onUpdateSettings({ geminiVoice: v.id })}
              className={`rounded-xl py-2 text-xs font-medium ${
                settings.geminiVoice === v.id ? 'bg-[#19E6D4]/20 text-[#19E6D4]' : 'text-[#8995A3]'
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              unlockAudioPlayback();
              const ok = speakText({
                text: 'NEXUS voice calibration online.',
                language: settings.speechLanguage,
                rate: settings.ttsRate,
                pitch: settings.ttsPitch,
                volume: settings.ttsVolume ?? 1.0,
                ttsEngine: settings.ttsEngine,
                geminiVoice: settings.geminiVoice,
                voiceProfile: settings.voiceProfile,
                selectedVoiceURI: settings.selectedVoiceURI,
                preferMale: settings.voiceProfile !== 'custom',
                allowDuplicate: true,
                onEnd: () => setVoiceTestNote('Calibration complete.'),
                onError: (msg) => setVoiceTestNote(msg),
              });
              if (!ok) setVoiceTestNote('Speech synthesis unavailable.');
            }}
            className="rounded-xl border border-[#19E6D4]/40 bg-[#19E6D4]/15 px-3.5 py-2 text-xs font-semibold text-[#19E6D4]"
          >
            Test Voice ({voices.length} device voices)
          </button>
          <button
            type="button"
            onClick={() => {
              stopSpeaking();
              setVoiceTestNote('Stopped.');
            }}
            className="rounded-xl border border-white/10 px-3 py-2 text-xs text-[#8995A3]"
          >
            Stop
          </button>
        </div>
        {voiceTestNote && <p className="font-mono text-[11px] text-[#19E6D4]">{voiceTestNote}</p>}
      </div>

      {/* 4. PERMISSIONS MATRIX */}
      <div className="nexus-panel space-y-4 rounded-[24px] p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4 w-4 text-[#19E6D4]" />
            <h3 className="font-display text-sm font-bold text-white">Permissions Diagnostics</h3>
          </div>
          {onRefreshPermissions && (
            <button
              type="button"
              onClick={onRefreshPermissions}
              className="flex items-center gap-1 font-mono text-[10px] text-[#19E6D4]"
            >
              <RefreshCw className="h-3 w-3" />
              Re-check
            </button>
          )}
        </div>

        <div className="space-y-2">
          {permissions.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between gap-3 rounded-2xl border border-white/[0.06] bg-[#0B0F14] px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-white">{p.label}</p>
                <p className="truncate font-mono text-[10px] text-[#8995A3]">{p.requiredFor}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${badgeForPermission(p.state)}`}>
                  {labelForPermission(p.state)}
                </span>
                <button
                  type="button"
                  onClick={() => openNativeSystemSettings(mapPermissionToSettingsScreen(p.id))}
                  title="Open Android Settings"
                  className="rounded-xl border border-white/10 bg-white/5 p-1.5 text-[#8995A3] hover:text-[#19E6D4]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 5. SECURITY & PRIVACY CONTROLS */}
      <div className="nexus-panel space-y-4 rounded-[24px] p-5">
        <div className="flex items-center gap-2.5">
          <Lock className="h-4 w-4 text-[#FF9F1C]" />
          <h3 className="font-display text-sm font-bold text-white">Security, App Lock & Privacy</h3>
        </div>

        <label className="flex cursor-pointer items-center justify-between">
          <div>
            <p className="text-xs font-medium text-white">Require PIN Lock on Open</p>
            <p className="text-[11px] text-[#8995A3]">
              Salted PBKDF2-SHA256 PIN verification with progressive brute-force cooldown
            </p>
          </div>
          <input
            type="checkbox"
            checked={appLock.enabled}
            onChange={(e) => void handleToggleLock(e.target.checked)}
            className="h-5 w-5 accent-[#FF9F1C]"
          />
        </label>

        <div className="flex gap-2">
          <input
            type="password"
            inputMode="numeric"
            maxLength={8}
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value.replace(/[^0-9]/g, ''))}
            placeholder="Set 4–8 digit PIN"
            className="flex-1 rounded-2xl border border-white/10 bg-[#0B0F14] px-3.5 py-2 font-mono text-xs text-white"
          />
          <button
            type="button"
            disabled={savingPin}
            onClick={() => void handleUpdatePin()}
            className="rounded-2xl bg-[#FF9F1C] px-4 py-2 text-xs font-bold text-[#0B0F14] disabled:opacity-50"
          >
            {savingPin ? 'Hashing...' : 'Save PIN'}
          </button>
        </div>

        <label className="flex cursor-pointer items-center justify-between border-t border-white/10 pt-3">
          <div>
            <p className="text-xs font-medium text-white">Require PIN on App Resume</p>
            <p className="text-[11px] text-[#8995A3]">
              Re-locks NEXUS automatically when returning from background or switching tabs
            </p>
          </div>
          <input
            type="checkbox"
            checked={Boolean(appLock.requireOnResume)}
            disabled={!appLock.enabled}
            onChange={(e) => {
              const next = { ...appLock, requireOnResume: e.target.checked, biometricEnabled: false };
              saveAppLockSettings(next);
              setAppLock(next);
              setLockMessage(
                e.target.checked ? 'Resume lock enabled.' : 'Resume lock disabled.'
              );
            }}
            className="h-5 w-5 accent-[#FF9F1C] disabled:opacity-40"
          />
        </label>

        <div className="flex items-center justify-between border-t border-white/10 pt-3 opacity-75">
          <div>
            <p className="text-xs font-medium text-white">Hardware Biometric Unlock</p>
            <p className="text-[11px] text-[#8995A3]">
              Unavailable in current build (native Android BiometricPrompt dependency not yet included)
            </p>
          </div>
          <span className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 font-mono text-[10px] text-[#8995A3]">
            Unavailable
          </span>
        </div>

        {lockMessage && <p className="font-mono text-[11px] text-[#FF9F1C]">{lockMessage}</p>}

        {/* Local-by-default Cloud & Data Privacy Controls */}
        <div className="space-y-3 border-t border-white/10 pt-4">
          <p className="font-mono text-[10px] uppercase tracking-wider text-[#19E6D4]">
            Local-By-Default Data & Cloud Privacy
          </p>

          <label className="flex cursor-pointer items-center justify-between">
            <div>
              <p className="text-xs font-medium text-white">Share Local Memory Context with Cloud AI</p>
              <p className="text-[11px] text-[#8995A3]">
                Default off. When enabled, non-secret relevant memories help inform Gemini responses.
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.shareMemoryWithAI}
              onChange={(e) => onUpdateSettings({ shareMemoryWithAI: e.target.checked })}
              className="h-5 w-5 accent-[#19E6D4]"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between">
            <div>
              <p className="text-xs font-medium text-white">Cloud Auto-Learn Memories from Chat</p>
              <p className="text-[11px] text-[#8995A3]">
                Default off. Sends chat summaries to /api/ai/memory-extract when enabled.
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.autoLearnMemories}
              onChange={(e) => onUpdateSettings({ autoLearnMemories: e.target.checked })}
              className="h-5 w-5 accent-[#19E6D4]"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between">
            <div>
              <p className="text-xs font-medium text-white">Auto-Approve Vision & Document Uploads</p>
              <p className="text-[11px] text-[#8995A3]">
                Default off. Prompts before sending images/documents to Gemini Multimodal.
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.allowVisionUploads}
              onChange={(e) => onUpdateSettings({ allowVisionUploads: e.target.checked })}
              className="h-5 w-5 accent-[#19E6D4]"
            />
          </label>

          {onClearAllConversations && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p className="text-[11px] text-[#8995A3]">
                Delete all locally stored conversation history on this device.
              </p>
              <button
                type="button"
                onClick={async () => {
                  await onClearAllConversations();
                  setPrivacyNote('All saved local conversations deleted.');
                }}
                className="flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Conversations
              </button>
            </div>
          )}

          {privacyNote && <p className="font-mono text-[11px] text-[#19E6D4]">{privacyNote}</p>}
        </div>
      </div>

      {/* 6. DIAGNOSTICS & ACTION AUDIT LOG */}
      <div className="nexus-panel space-y-4 rounded-[24px] p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Activity className="h-4 w-4 text-[#19E6D4]" />
            <h3 className="font-display text-sm font-bold text-white">Diagnostics & Audit Log</h3>
          </div>
          <button
            type="button"
            onClick={onNavigateToConsole}
            className="font-mono text-[10px] text-[#19E6D4]"
          >
            Open Console →
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
          <div className="rounded-2xl border border-white/[0.06] bg-[#0B0F14] p-3">
            <p className="text-[#8995A3]">Runtime</p>
            <p className="mt-0.5 text-white">{isNativeAndroidApk() ? 'Android APK' : 'PWA / Web'}</p>
          </div>
          <div className="rounded-2xl border border-white/[0.06] bg-[#0B0F14] p-3">
            <p className="text-[#8995A3]">Native Bridge</p>
            <p className="mt-0.5 text-[#19E6D4]">
              {bridgeStatus.available ? `${bridgeStatus.methodCount} methods` : 'Browser mode'}
            </p>
          </div>
        </div>

        {/* Recent Bridge Errors */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-[#8995A3]">
              <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
              Bridge Errors ({bridgeErrors.length})
            </span>
            {bridgeErrors.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearRecentBridgeErrors();
                  setBridgeErrors([]);
                }}
                className="font-mono text-[10px] text-rose-400"
              >
                Clear
              </button>
            )}
          </div>
          {bridgeErrors.length === 0 ? (
            <p className="rounded-xl border border-white/[0.06] bg-[#0B0F14] px-3 py-2 font-mono text-[10px] text-[#8995A3]">
              No native bridge errors recorded.
            </p>
          ) : (
            <div className="max-h-32 space-y-1.5 overflow-y-auto">
              {bridgeErrors.map((err, idx) => (
                <div
                  key={`${err.timestamp}-${err.action}-${idx}`}
                  className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 font-mono text-[10px] text-rose-200"
                >
                  <span className="font-bold">{err.action}</span>: {err.message}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Reviewable Action Audit Log */}
        <div className="space-y-2 border-t border-white/10 pt-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase text-[#8995A3]">
              <Shield className="h-3.5 w-3.5 text-[#19E6D4]" />
              Action Audit Log ({auditLogs.length})
            </span>
            {auditLogs.length > 0 && (
              <button
                type="button"
                onClick={clearAuditLogs}
                className="flex items-center gap-1 font-mono text-[10px] text-[#8995A3] hover:text-rose-400"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
          {auditLogs.length === 0 ? (
            <p className="rounded-xl border border-white/[0.06] bg-[#0B0F14] px-3 py-2 font-mono text-[10px] text-[#8995A3]">
              No audited actions yet.
            </p>
          ) : (
            <div className="max-h-48 space-y-1.5 overflow-y-auto">
              {auditLogs.slice(0, 30).map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#0B0F14] px-3 py-2 font-mono text-[10px]"
                >
                  <span className="truncate text-slate-200">{log.title}</span>
                  <span
                    className={
                      log.status === 'failed'
                        ? 'text-rose-400'
                        : log.status === 'rejected'
                          ? 'text-[#FF9F1C]'
                          : 'text-emerald-400'
                    }
                  >
                    {log.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {!isInstalled && isInstallable && (
          <button
            type="button"
            onClick={install}
            className="flex w-full items-center justify-center gap-2 rounded-2xl border border-[#19E6D4]/40 bg-[#19E6D4]/15 py-2.5 text-xs font-bold text-[#19E6D4]"
          >
            <Download className="h-4 w-4" />
            Install NEXUS PWA
          </button>
        )}
      </div>
    </section>
  );
};
