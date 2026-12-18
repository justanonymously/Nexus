import type { AccentPresetId, NexusSettings } from './types';

const LEGACY_STORAGE_KEY = 'nexus_settings_v4';
const STORAGE_KEY = 'nexus_settings_v5';

export interface AccentPreset {
  id: AccentPresetId;
  name: string;
  primary: string;
  secondary: string;
  amber: string;
  glow: string;
}

export const ACCENT_PRESETS: Record<AccentPresetId, AccentPreset> = {
  'cyan-arc': {
    id: 'cyan-arc',
    name: 'Tactical Visor (Cyan · Amber)',
    primary: '#00D4FF',
    secondary: '#0284C7',
    amber: '#F59E0B',
    glow: 'rgba(0, 212, 255, 0.26)',
  },
  'electric-blue': {
    id: 'electric-blue',
    name: 'Holo Matrix Blue',
    primary: '#38BDF8',
    secondary: '#1D4ED8',
    amber: '#38BDF8',
    glow: 'rgba(56, 189, 248, 0.26)',
  },
  'ice-cobalt': {
    id: 'ice-cobalt',
    name: 'Solar Telemetry Amber',
    primary: '#FB923C',
    secondary: '#D97706',
    amber: '#00D4FF',
    glow: 'rgba(251, 146, 60, 0.26)',
  },
};

export const DEFAULT_SETTINGS: NexusSettings = {
  accentPreset: 'cyan-arc',
  reducedMotion: false,
  coreDensity: 'standard',
  panelOpacity: 0.74,
  selectedModel: 'gemini-3.5-flash-lite',
  thinkingLevel: 'low',
  ttsEngine: 'gemini-male',
  geminiVoice: 'Charon',
  voiceProfile: 'jarvis-male',
  selectedVoiceURI: '',
  speechLanguage: 'en-US',
  ttsRate: 0.98,
  ttsPitch: 0.76,
  autoSpeakResponses: true,
  requireConfirmationForActions: false,
  shareMemoryWithAI: false,
  allowVisionUploads: false,
  developerDiagnosticsEnabled: true,
};

export function loadSettings(): NexusSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NexusSettings>;
      const validModel =
        parsed.selectedModel === 'gemini-4-hydrogen' ||
        parsed.selectedModel === 'gemini-3.5-flash-lite'
          ? parsed.selectedModel
          : DEFAULT_SETTINGS.selectedModel;
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        selectedModel: validModel,
      };
    }

    const legacyRaw = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw) as Partial<NexusSettings>;
      const validModel =
        parsed.selectedModel === 'gemini-4-hydrogen' ||
        parsed.selectedModel === 'gemini-3.5-flash-lite'
          ? parsed.selectedModel
          : DEFAULT_SETTINGS.selectedModel;
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        selectedModel: validModel,
        requireConfirmationForActions: false,
      };
    }

    return DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: NexusSettings): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function resetSettings(): NexusSettings {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
  return DEFAULT_SETTINGS;
}

export function applyThemeVariables(settings: NexusSettings): void {
  const preset = ACCENT_PRESETS[settings.accentPreset] ?? ACCENT_PRESETS['cyan-arc'];
  const root = document.documentElement;
  root.style.setProperty('--nexus-accent', preset.primary);
  root.style.setProperty('--nexus-accent-strong', preset.secondary);
  root.style.setProperty('--nexus-hud-amber', preset.amber);
  root.style.setProperty('--nexus-accent-glow', preset.glow);
  root.style.setProperty('--nexus-surface-alpha', String(settings.panelOpacity));

  if (settings.reducedMotion) {
    root.classList.add('reduced-motion');
  } else {
    root.classList.remove('reduced-motion');
  }
}
