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
    name: 'NEXUS Neon Teal · Orange',
    primary: '#19E6D4',
    secondary: '#0D9488',
    amber: '#FF9F1C',
    glow: 'rgba(25, 230, 212, 0.24)',
  },
  'electric-blue': {
    id: 'electric-blue',
    name: 'Arctic Cyan · Amber',
    primary: '#38BDF8',
    secondary: '#0284C7',
    amber: '#FF9F1C',
    glow: 'rgba(56, 189, 248, 0.24)',
  },
  'ice-cobalt': {
    id: 'ice-cobalt',
    name: 'Solar Amber · Teal',
    primary: '#FF9F1C',
    secondary: '#D97706',
    amber: '#19E6D4',
    glow: 'rgba(255, 159, 28, 0.24)',
  },
  grayscale: {
    id: 'grayscale',
    name: 'Black · White · Grey',
    primary: '#F5F5F5',
    secondary: '#737373',
    amber: '#A3A3A3',
    glow: 'rgba(255, 255, 255, 0.18)',
  },
  'smoked-glass': {
    id: 'smoked-glass',
    name: 'Smoked Glass · Aqua & Gold',
    primary: '#2AF5E4',
    secondary: '#0EA5A0',
    amber: '#FFB347',
    glow: 'rgba(42, 245, 228, 0.28)',
  },
};

export const DEFAULT_SETTINGS: NexusSettings = {
  accentPreset: 'cyan-arc',
  reducedMotion: false,
  animationIntensity: 'balanced',
  coreDensity: 'standard',
  panelOpacity: 0.65,
  backgroundEnabled: true,
  backgroundId: null,
  backgroundBlur: 2,
  backgroundDim: 42,
  backgroundFit: 'cover',
  selectedModel: 'gemini-3.5-flash-lite',
  thinkingLevel: 'low',
  ttsEngine: 'device-tts',
  geminiVoice: 'Charon',
  voiceProfile: 'jarvis-male',
  selectedVoiceURI: '',
  speechLanguage: 'en-US',
  ttsRate: 1.02,
  ttsPitch: 0.78,
  autoSpeakResponses: true,
  wakeWordEnabled: false,
  wakeWordPhrase: 'hey nexus',
  continuousVoiceMode: false,
  requireConfirmationForActions: true,
  shareMemoryWithAI: true,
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

  if (settings.accentPreset === 'grayscale') {
    root.classList.add('theme-grayscale');
  } else {
    root.classList.remove('theme-grayscale');
  }

  if (settings.accentPreset === 'smoked-glass') {
    root.classList.add('theme-smoked-glass');
  } else {
    root.classList.remove('theme-smoked-glass');
  }

  if (settings.reducedMotion) {
    root.classList.add('reduced-motion');
  } else {
    root.classList.remove('reduced-motion');
  }
}
