export type CoreAppearanceId = 'default' | 'reactive-3d';

export type CoreRenderQuality = 'auto' | 'low' | 'balanced' | 'high';

export interface CoreAppearanceOption {
  id: CoreAppearanceId;
  name: string;
  subtitle: string;
  badge: string;
  description: string;
  highlights: string[];
}

export interface CoreQualityOption {
  id: CoreRenderQuality;
  label: string;
  description: string;
}

export interface ResolvedCoreQualityProfile {
  tier: Exclude<CoreRenderQuality, 'auto'>;
  particleCount: number;
  ambientSparkCount: number;
  ringSegments: number;
  sphereSegments: number;
  maxPixelRatio: number;
  antialias: boolean;
  useTransmission: boolean;
  showSecondaryArcs: boolean;
  showPlatformShimmer: boolean;
  showVolumetricHalo: boolean;
  tickStudCount: number;
}

export const DEFAULT_CORE_APPEARANCE: CoreAppearanceId = 'default';
export const DEFAULT_CORE_QUALITY: CoreRenderQuality = 'auto';

export const CORE_APPEARANCE_OPTIONS: CoreAppearanceOption[] = [
  {
    id: 'default',
    name: 'Default Core',
    subtitle: 'Classic NEXUS Particle Orb',
    badge: 'Default',
    description:
      'Preserves the original ultra-lightweight 2D particle sphere with concentric telemetry HUD rings.',
    highlights: ['Instant startup', 'Zero WebGL cost', 'Original behavior'],
  },
  {
    id: 'reactive-3d',
    name: 'Reactive 3D Core',
    subtitle: 'Studio Glass & Gyroscopic Rings',
    badge: 'Optional · 3D',
    description:
      'Interactive physically-lit glass sphere housing a dark metallic lattice, NEXUS emblem, volumetric glow, and floating holographic platform.',
    highlights: ['Real-time reflections', 'Audio & state reactive', 'Adaptive fallback'],
  },
];

export const CORE_QUALITY_OPTIONS: CoreQualityOption[] = [
  { id: 'auto', label: 'Auto', description: 'Adapts automatically to GPU & device' },
  { id: 'low', label: 'Low', description: 'Best battery life & older devices' },
  { id: 'balanced', label: 'Balanced', description: 'Crisp glass with steady FPS' },
  { id: 'high', label: 'High', description: 'Maximum detail & particles' },
];

export function normalizeCoreAppearance(value: unknown): CoreAppearanceId {
  if (value === 'reactive-3d') return 'reactive-3d';
  return 'default';
}

export function normalizeCoreQuality(value: unknown): CoreRenderQuality {
  if (value === 'low' || value === 'balanced' || value === 'high' || value === 'auto') {
    return value;
  }
  return 'auto';
}

export function resolveQualityProfile(options: {
  requested?: CoreRenderQuality;
  isSoftwareGl: boolean;
  isMobileViewport: boolean;
  density?: 'minimal' | 'standard' | 'detailed';
}): ResolvedCoreQualityProfile {
  const { requested = 'auto', isSoftwareGl, isMobileViewport, density = 'standard' } = options;

  let tier: Exclude<CoreRenderQuality, 'auto'>;
  if (requested === 'auto') {
    if (isSoftwareGl) {
      tier = 'balanced';
    } else if (isMobileViewport) {
      tier = density === 'detailed' ? 'balanced' : 'low';
    } else {
      tier = density === 'minimal' ? 'balanced' : 'high';
    }
  } else {
    tier = requested;
  }

  const densityMultiplier = density === 'minimal' ? 0.72 : density === 'detailed' ? 1.18 : 1;

  if (tier === 'low') {
    return {
      tier,
      particleCount: Math.round(140 * densityMultiplier),
      ambientSparkCount: Math.round(48 * densityMultiplier),
      ringSegments: 64,
      sphereSegments: 36,
      maxPixelRatio: isSoftwareGl ? 1 : 1.25,
      antialias: !isSoftwareGl,
      useTransmission: false,
      showSecondaryArcs: false,
      showPlatformShimmer: false,
      showVolumetricHalo: true,
      tickStudCount: 16,
    };
  }

  if (tier === 'balanced') {
    return {
      tier,
      particleCount: Math.round(240 * densityMultiplier),
      ambientSparkCount: Math.round(90 * densityMultiplier),
      ringSegments: 96,
      sphereSegments: 48,
      maxPixelRatio: isSoftwareGl ? 1 : 1.5,
      antialias: !isSoftwareGl,
      useTransmission: false,
      showSecondaryArcs: true,
      showPlatformShimmer: true,
      showVolumetricHalo: true,
      tickStudCount: 24,
    };
  }

  return {
    tier: 'high',
    particleCount: Math.round(360 * densityMultiplier),
    ambientSparkCount: Math.round(140 * densityMultiplier),
    ringSegments: 128,
    sphereSegments: 64,
    maxPixelRatio: isSoftwareGl ? 1 : 2,
    antialias: !isSoftwareGl,
    useTransmission: !isSoftwareGl,
    showSecondaryArcs: true,
    showPlatformShimmer: true,
    showVolumetricHalo: true,
    tickStudCount: 32,
  };
}
