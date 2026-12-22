import type {
  AccentPresetId,
  CustomizationPresetId,
  DashboardWidgetConfig,
  NexusCustomPreset,
  NexusSettings,
} from './types';

const LEGACY_STORAGE_KEY = 'nexus_settings_v4';
const V5_STORAGE_KEY = 'nexus_settings_v5';
const STORAGE_KEY = 'nexus_settings_v6';
const CUSTOM_PRESETS_KEY = 'nexus_custom_presets_v1';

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

export const DEFAULT_DASHBOARD_WIDGETS: DashboardWidgetConfig[] = [
  { id: 'orb', label: 'NEXUS Core Orb', visible: true, size: 'large' },
  { id: 'voice', label: 'Voice & Command Bar', visible: true, size: 'normal' },
  { id: 'quick-actions', label: 'Quick Actions Grid', visible: true, size: 'normal' },
  { id: 'status', label: 'System Status & Context', visible: true, size: 'compact' },
  { id: 'memory-peek', label: 'Active Memory Snapshot', visible: true, size: 'compact' },
  { id: 'tasks-peek', label: 'Active Tasks & Agents', visible: true, size: 'compact' },
];

export const DEFAULT_SETTINGS: NexusSettings = {
  schemaVersion: 6,
  accentPreset: 'cyan-arc',
  themeMode: 'dark',
  activeCustomPresetId: 'jarvis',
  customPrimaryColor: '#19E6D4',
  customSecondaryColor: '#0D9488',
  customAmberColor: '#FF9F1C',
  customBackgroundColor: '#0B0F14',
  glassBlurPx: 28,
  borderOpacity: 0.11,
  glowIntensity: 1.0,
  orbShape: 'sphere',
  coreAppearance: 'default',
  coreQuality: 'auto',
  orbSizeScale: 1.0,
  orbSpeedScale: 1.0,
  reducedMotion: false,
  animationIntensity: 'balanced',
  coreDensity: 'standard',
  panelOpacity: 0.65,
  backgroundEnabled: true,
  backgroundId: null,
  backgroundBlur: 2,
  backgroundDim: 42,
  backgroundFit: 'cover',
  assistantName: 'NEXUS',
  personalityTone: 'jarvis',
  responseVerbosity: 'balanced',
  customInstructions: '',
  proactiveEnabled: true,
  quietHoursStart: '23:00',
  quietHoursEnd: '07:00',
  dashboardWidgets: DEFAULT_DASHBOARD_WIDGETS,
  selectedModel: 'gemini-3.5-flash-lite',
  routingMode: 'intelligent',
  privateConversationMode: false,
  allowCloudHistoryUpload: false,
  requireCloudConsentOnFallback: true,
  thinkingLevel: 'low',
  ttsEngine: 'device-tts',
  geminiVoice: 'Charon',
  voiceProfile: 'jarvis-male',
  selectedVoiceURI: '',
  speechLanguage: 'en-US',
  voiceLanguageMode: 'auto',
  voiceListeningMode: 'manual',
  voiceSilenceMs: 1500,
  voiceVadSensitivity: 0.35,
  ttsRate: 1.02,
  ttsPitch: 0.78,
  ttsVolume: 1.0,
  autoSpeakResponses: true,
  wakeWordEnabled: false,
  wakeWordPhrase: 'hey nexus',
  continuousVoiceMode: false,
  foregroundVoiceSessionEnabled: false,
  voiceConsentAccepted: false,
  requireConfirmationForActions: true,
  shareMemoryWithAI: false,
  autoLearnMemories: false,
  allowVisionUploads: false,
  developerDiagnosticsEnabled: true,
};

export const BUILT_IN_CUSTOMIZATION_PRESETS: Record<
  Exclude<CustomizationPresetId, 'custom'>,
  { name: string; description: string; patch: Partial<NexusSettings> }
> = {
  jarvis: {
    name: 'JARVIS',
    description: 'Signature deep-navy HUD with aqua/amber telemetry & full glass.',
    patch: {
      activeCustomPresetId: 'jarvis',
      themeMode: 'dark',
      accentPreset: 'smoked-glass',
      customPrimaryColor: '#2AF5E4',
      customSecondaryColor: '#0EA5A0',
      customAmberColor: '#FFB347',
      customBackgroundColor: '#090D12',
      glassBlurPx: 28,
      borderOpacity: 0.14,
      glowIntensity: 1.15,
      panelOpacity: 0.62,
      orbShape: 'sphere',
      orbSizeScale: 1.0,
      orbSpeedScale: 1.0,
      coreDensity: 'detailed',
      personalityTone: 'jarvis',
      responseVerbosity: 'balanced',
    },
  },
  minimal: {
    name: 'Minimal',
    description: 'Ultra-clean monochrome glass with restrained motion & concise replies.',
    patch: {
      activeCustomPresetId: 'minimal',
      themeMode: 'dark',
      accentPreset: 'grayscale',
      customPrimaryColor: '#F5F5F5',
      customSecondaryColor: '#737373',
      customAmberColor: '#A3A3A3',
      customBackgroundColor: '#0A0A0A',
      glassBlurPx: 16,
      borderOpacity: 0.08,
      glowIntensity: 0.35,
      panelOpacity: 0.74,
      orbShape: 'ring',
      orbSizeScale: 0.9,
      orbSpeedScale: 0.75,
      coreDensity: 'minimal',
      personalityTone: 'concise',
      responseVerbosity: 'short',
    },
  },
  cyberpunk: {
    name: 'Cyberpunk',
    description: 'High-contrast electric blue & solar amber with kinetic orb pulses.',
    patch: {
      activeCustomPresetId: 'cyberpunk',
      themeMode: 'dark',
      accentPreset: 'electric-blue',
      customPrimaryColor: '#38BDF8',
      customSecondaryColor: '#2563EB',
      customAmberColor: '#F59E0B',
      customBackgroundColor: '#050814',
      glassBlurPx: 32,
      borderOpacity: 0.22,
      glowIntensity: 1.45,
      panelOpacity: 0.56,
      orbShape: 'hex',
      orbSizeScale: 1.08,
      orbSpeedScale: 1.35,
      coreDensity: 'detailed',
      personalityTone: 'witty',
      responseVerbosity: 'balanced',
    },
  },
  amoled: {
    name: 'AMOLED',
    description: 'True #000000 black surface to maximize OLED battery savings.',
    patch: {
      activeCustomPresetId: 'amoled',
      themeMode: 'amoled',
      accentPreset: 'cyan-arc',
      customPrimaryColor: '#19E6D4',
      customSecondaryColor: '#0D9488',
      customAmberColor: '#FF9F1C',
      customBackgroundColor: '#000000',
      glassBlurPx: 12,
      borderOpacity: 0.1,
      glowIntensity: 0.65,
      panelOpacity: 0.85,
      orbShape: 'pulse',
      orbSizeScale: 0.95,
      orbSpeedScale: 0.85,
      coreDensity: 'standard',
      personalityTone: 'analytical',
      responseVerbosity: 'short',
    },
  },
  professional: {
    name: 'Professional',
    description: 'Balanced arctic slate layout tuned for clarity & focus.',
    patch: {
      activeCustomPresetId: 'professional',
      themeMode: 'dark',
      accentPreset: 'electric-blue',
      customPrimaryColor: '#60A5FA',
      customSecondaryColor: '#1D4ED8',
      customAmberColor: '#FBBF24',
      customBackgroundColor: '#0F172A',
      glassBlurPx: 20,
      borderOpacity: 0.12,
      glowIntensity: 0.55,
      panelOpacity: 0.78,
      orbShape: 'sphere',
      orbSizeScale: 0.92,
      orbSpeedScale: 0.8,
      coreDensity: 'standard',
      personalityTone: 'analytical',
      responseVerbosity: 'detailed',
    },
  },
};

function mergeWidgets(incoming?: DashboardWidgetConfig[]): DashboardWidgetConfig[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return DEFAULT_DASHBOARD_WIDGETS;
  const knownIds = new Set(DEFAULT_DASHBOARD_WIDGETS.map((w) => w.id));
  const filtered = incoming.filter((w) => w && knownIds.has(w.id));
  const present = new Set(filtered.map((w) => w.id));
  const missing = DEFAULT_DASHBOARD_WIDGETS.filter((w) => !present.has(w.id));
  return [...filtered, ...missing];
}

export function loadSettings(): NexusSettings {
  try {
    const raw =
      window.localStorage.getItem(STORAGE_KEY) ??
      window.localStorage.getItem(V5_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<NexusSettings>;
    const validModel =
      parsed.selectedModel === 'gemini-4-hydrogen' ||
      parsed.selectedModel === 'gemini-3.5-flash-lite' ||
      parsed.selectedModel === 'gemma-4-e2b-it'
        ? parsed.selectedModel
        : DEFAULT_SETTINGS.selectedModel;
    const validRoutingMode =
      parsed.routingMode === 'local-only' ||
      parsed.routingMode === 'cloud-only' ||
      parsed.routingMode === 'intelligent' ||
      parsed.routingMode === 'manual'
        ? parsed.routingMode
        : DEFAULT_SETTINGS.routingMode;
    const validCoreAppearance =
      parsed.coreAppearance === 'reactive-3d' ? 'reactive-3d' : 'default';
    const validCoreQuality =
      parsed.coreQuality === 'low' ||
      parsed.coreQuality === 'balanced' ||
      parsed.coreQuality === 'high' ||
      parsed.coreQuality === 'auto'
        ? parsed.coreQuality
        : DEFAULT_SETTINGS.coreQuality;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      schemaVersion: 6,
      selectedModel: validModel,
      routingMode: validRoutingMode,
      coreAppearance: validCoreAppearance,
      coreQuality: validCoreQuality,
      privateConversationMode: Boolean(parsed.privateConversationMode ?? DEFAULT_SETTINGS.privateConversationMode),
      allowCloudHistoryUpload: Boolean(parsed.allowCloudHistoryUpload ?? DEFAULT_SETTINGS.allowCloudHistoryUpload),
      requireCloudConsentOnFallback:
        parsed.requireCloudConsentOnFallback === undefined
          ? DEFAULT_SETTINGS.requireCloudConsentOnFallback
          : Boolean(parsed.requireCloudConsentOnFallback),
      dashboardWidgets: mergeWidgets(parsed.dashboardWidgets),
      glassBlurPx: Number.isFinite(parsed.glassBlurPx) ? Math.min(40, Math.max(0, Number(parsed.glassBlurPx))) : DEFAULT_SETTINGS.glassBlurPx,
      borderOpacity: Number.isFinite(parsed.borderOpacity) ? Math.min(0.35, Math.max(0.04, Number(parsed.borderOpacity))) : DEFAULT_SETTINGS.borderOpacity,
      glowIntensity: Number.isFinite(parsed.glowIntensity) ? Math.min(1.6, Math.max(0, Number(parsed.glowIntensity))) : DEFAULT_SETTINGS.glowIntensity,
      orbSizeScale: Number.isFinite(parsed.orbSizeScale) ? Math.min(1.25, Math.max(0.75, Number(parsed.orbSizeScale))) : DEFAULT_SETTINGS.orbSizeScale,
      orbSpeedScale: Number.isFinite(parsed.orbSpeedScale) ? Math.min(1.8, Math.max(0.4, Number(parsed.orbSpeedScale))) : DEFAULT_SETTINGS.orbSpeedScale,
      panelOpacity: Number.isFinite(parsed.panelOpacity) ? Math.min(0.92, Math.max(0.35, Number(parsed.panelOpacity))) : DEFAULT_SETTINGS.panelOpacity,
      voiceSilenceMs: Number.isFinite(parsed.voiceSilenceMs) ? Math.min(5000, Math.max(600, Number(parsed.voiceSilenceMs))) : DEFAULT_SETTINGS.voiceSilenceMs,
      voiceVadSensitivity: Number.isFinite(parsed.voiceVadSensitivity) ? Math.min(0.9, Math.max(0.1, Number(parsed.voiceVadSensitivity))) : DEFAULT_SETTINGS.voiceVadSensitivity,
      ttsVolume: Number.isFinite(parsed.ttsVolume) ? Math.min(1, Math.max(0, Number(parsed.ttsVolume))) : DEFAULT_SETTINGS.ttsVolume,
      voiceListeningMode: parsed.continuousVoiceMode ? 'auto' : parsed.voiceListeningMode === 'auto' ? 'auto' : 'manual',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: NexusSettings): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...settings, schemaVersion: 6 }));
    return true;
  } catch {
    return false;
  }
}

export function resetSettings(): NexusSettings {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(V5_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
  return DEFAULT_SETTINGS;
}

export function loadCustomPresets(): NexusCustomPreset[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as NexusCustomPreset[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomPresets(presets: NexusCustomPreset[]): void {
  try {
    window.localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(presets));
  } catch {
    // Ignore storage errors
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(25, 230, 212, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return `rgba(25, 230, 212, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function applyThemeVariables(settings: NexusSettings): void {
  const preset = ACCENT_PRESETS[settings.accentPreset] ?? ACCENT_PRESETS['cyan-arc'];
  const root = document.documentElement;
  const primary = settings.customPrimaryColor || preset.primary;
  const secondary = settings.customSecondaryColor || preset.secondary;
  const amber = settings.customAmberColor || preset.amber;
  const resolvedMode =
    settings.themeMode === 'system'
      ? window.matchMedia?.('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : settings.themeMode || 'dark';
  const bg =
    resolvedMode === 'amoled'
      ? '#000000'
      : resolvedMode === 'light'
        ? '#f1f5f9'
        : settings.customBackgroundColor || '#0b0f14';

  root.style.setProperty('--nexus-bg', bg);
  root.style.setProperty('--nexus-accent', primary);
  root.style.setProperty('--nexus-accent-strong', secondary);
  root.style.setProperty('--nexus-hud-amber', amber);
  root.style.setProperty(
    '--nexus-accent-glow',
    hexToRgba(primary, Math.min(0.65, 0.24 * (settings.glowIntensity ?? 1)))
  );
  root.style.setProperty('--nexus-surface-alpha', String(settings.panelOpacity));
  root.style.setProperty('--nexus-glass-blur', `${settings.glassBlurPx ?? 28}px`);
  root.style.setProperty('--nexus-border-alpha', String(settings.borderOpacity ?? 0.11));
  root.style.setProperty('--nexus-glow-scale', String(settings.glowIntensity ?? 1));

  root.classList.toggle('theme-grayscale', settings.accentPreset === 'grayscale');
  root.classList.toggle('theme-smoked-glass', settings.accentPreset === 'smoked-glass');
  root.classList.toggle('theme-amoled', resolvedMode === 'amoled');
  root.classList.toggle('theme-light', resolvedMode === 'light');
  root.classList.toggle('reduced-motion', Boolean(settings.reducedMotion));
}

