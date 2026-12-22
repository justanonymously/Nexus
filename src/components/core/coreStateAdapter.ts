import type { AssistantState } from '../../core/types';

export interface CoreStateVisualConfig {
  state: AssistantState;
  label: string;
  description: string;
  primaryHex: string;
  secondaryHex: string;
  accentHex: string;
  emissiveHex: string;
  ringSpeed: number;
  coreSpinSpeed: number;
  energyIntensity: number;
  plasmaTurbulence: number;
  pulseFrequency: number;
  pulseAmplitude: number;
  particleSpeed: number;
  haloOpacity: number;
  saturation: number;
  progressArcOpacity: number;
  badgeClass: string;
  dotColor: string;
}

export const ALL_CORE_STATES: AssistantState[] = [
  'idle',
  'listening',
  'thinking',
  'executing',
  'speaking',
  'success',
  'error',
  'offline',
];

export const CORE_STATE_VISUALS: Record<AssistantState, CoreStateVisualConfig> = {
  idle: {
    state: 'idle',
    label: 'Idle',
    description: 'Core standing by for voice, wake phrase, or touch commands',
    primaryHex: '#2DD4BF',
    secondaryHex: '#94A3B8',
    accentHex: '#38BDF8',
    emissiveHex: '#19E6D4',
    ringSpeed: 0.42,
    coreSpinSpeed: 0.28,
    energyIntensity: 0.72,
    plasmaTurbulence: 0.35,
    pulseFrequency: 1.15,
    pulseAmplitude: 0.05,
    particleSpeed: 0.35,
    haloOpacity: 0.22,
    saturation: 0.9,
    progressArcOpacity: 0.14,
    badgeClass: 'text-[#19E6D4]',
    dotColor: '#19E6D4',
  },
  listening: {
    state: 'listening',
    label: 'Listening',
    description: 'Microphone active — audio-reactive capture in progress',
    primaryHex: '#FF3B47',
    secondaryHex: '#FF8A80',
    accentHex: '#FCA5A5',
    emissiveHex: '#EF4444',
    ringSpeed: 1.05,
    coreSpinSpeed: 0.62,
    energyIntensity: 1.18,
    plasmaTurbulence: 0.78,
    pulseFrequency: 2.8,
    pulseAmplitude: 0.11,
    particleSpeed: 0.85,
    haloOpacity: 0.36,
    saturation: 1.0,
    progressArcOpacity: 0.28,
    badgeClass: 'text-rose-400',
    dotColor: '#FF3B47',
  },
  thinking: {
    state: 'thinking',
    label: 'Thinking',
    description: 'Reasoning over your request and planning the next action',
    primaryHex: '#E0F2FE',
    secondaryHex: '#3B82F6',
    accentHex: '#93C5FD',
    emissiveHex: '#60A5FA',
    ringSpeed: 1.95,
    coreSpinSpeed: 1.25,
    energyIntensity: 1.32,
    plasmaTurbulence: 1.05,
    pulseFrequency: 3.6,
    pulseAmplitude: 0.09,
    particleSpeed: 1.35,
    haloOpacity: 0.4,
    saturation: 1.0,
    progressArcOpacity: 0.48,
    badgeClass: 'text-sky-300',
    dotColor: '#93C5FD',
  },
  executing: {
    state: 'executing',
    label: 'Executing',
    description: 'Autonomous screen agent running Observe → Think → Act',
    primaryHex: '#F59E0B',
    secondaryHex: '#FDE68A',
    accentHex: '#FB923C',
    emissiveHex: '#FF9F1C',
    ringSpeed: 1.65,
    coreSpinSpeed: 0.96,
    energyIntensity: 1.26,
    plasmaTurbulence: 0.88,
    pulseFrequency: 2.4,
    pulseAmplitude: 0.08,
    particleSpeed: 1.1,
    haloOpacity: 0.35,
    saturation: 1.0,
    progressArcOpacity: 0.95,
    badgeClass: 'text-amber-400',
    dotColor: '#F59E0B',
  },
  speaking: {
    state: 'speaking',
    label: 'Speaking',
    description: 'Voice output synchronized with neural core telemetry',
    primaryHex: '#A78BFA',
    secondaryHex: '#DDD6FE',
    accentHex: '#8B5CF6',
    emissiveHex: '#7C3AED',
    ringSpeed: 1.18,
    coreSpinSpeed: 0.72,
    energyIntensity: 1.24,
    plasmaTurbulence: 0.82,
    pulseFrequency: 3.1,
    pulseAmplitude: 0.13,
    particleSpeed: 0.92,
    haloOpacity: 0.38,
    saturation: 1.0,
    progressArcOpacity: 0.35,
    badgeClass: 'text-violet-300',
    dotColor: '#A78BFA',
  },
  success: {
    state: 'success',
    label: 'Success',
    description: 'Task completed and verified on device',
    primaryHex: '#10B981',
    secondaryHex: '#6EE7B7',
    accentHex: '#34D399',
    emissiveHex: '#059669',
    ringSpeed: 0.68,
    coreSpinSpeed: 0.44,
    energyIntensity: 1.05,
    plasmaTurbulence: 0.42,
    pulseFrequency: 1.45,
    pulseAmplitude: 0.06,
    particleSpeed: 0.52,
    haloOpacity: 0.3,
    saturation: 1.0,
    progressArcOpacity: 0.85,
    badgeClass: 'text-emerald-400',
    dotColor: '#10B981',
  },
  error: {
    state: 'error',
    label: 'Error',
    description: 'Action failed or requires permission — inspect activity log',
    primaryHex: '#EF4444',
    secondaryHex: '#FCA5A5',
    accentHex: '#DC2626',
    emissiveHex: '#B91C1C',
    ringSpeed: 0.52,
    coreSpinSpeed: 0.32,
    energyIntensity: 0.96,
    plasmaTurbulence: 0.58,
    pulseFrequency: 1.85,
    pulseAmplitude: 0.08,
    particleSpeed: 0.38,
    haloOpacity: 0.28,
    saturation: 0.95,
    progressArcOpacity: 0.6,
    badgeClass: 'text-rose-400',
    dotColor: '#EF4444',
  },
  offline: {
    state: 'offline',
    label: 'Offline',
    description: 'Server unreachable — local device skills remain available',
    primaryHex: '#64748B',
    secondaryHex: '#94A3B8',
    accentHex: '#475569',
    emissiveHex: '#475569',
    ringSpeed: 0.14,
    coreSpinSpeed: 0.1,
    energyIntensity: 0.32,
    plasmaTurbulence: 0.16,
    pulseFrequency: 0.55,
    pulseAmplitude: 0.025,
    particleSpeed: 0.12,
    haloOpacity: 0.09,
    saturation: 0.18,
    progressArcOpacity: 0.08,
    badgeClass: 'text-slate-400',
    dotColor: '#64748B',
  },
};

export function getCoreStateVisual(state: AssistantState): CoreStateVisualConfig {
  return CORE_STATE_VISUALS[state] ?? CORE_STATE_VISUALS.idle;
}

export interface DynamicCoreParams {
  ringSpeed: number;
  coreSpinSpeed: number;
  energyIntensity: number;
  plasmaTurbulence: number;
  particleSpeed: number;
  haloOpacity: number;
  scalePulse: number;
  effectiveVoiceEnergy: number;
  motionFactor: number;
}

export function computeDynamicCoreParams(
  state: AssistantState,
  options: {
    voiceLevel?: number;
    reducedMotion?: boolean;
    speedScale?: number;
    elapsedSeconds?: number;
  } = {}
): DynamicCoreParams {
  const base = getCoreStateVisual(state);
  const clampedVoice = Math.min(1, Math.max(0, Number.isFinite(options.voiceLevel) ? Number(options.voiceLevel) : 0));
  const clampedSpeed = Math.min(2, Math.max(0.25, Number.isFinite(options.speedScale) ? Number(options.speedScale) : 1));
  const reduced = Boolean(options.reducedMotion);
  const t = options.elapsedSeconds ?? 0;

  const motionFactor = reduced ? 0.08 : state === 'offline' ? 0.35 : 1;
  const audioBoost = state === 'listening' ? 1.15 : state === 'speaking' ? 1.25 : 0.45;
  const effectiveVoiceEnergy = reduced ? 0 : Math.min(1, clampedVoice * audioBoost);

  const wave = reduced ? 0 : Math.sin(t * base.pulseFrequency * Math.PI * 0.5);
  const scalePulse = 1 + wave * base.pulseAmplitude * motionFactor + effectiveVoiceEnergy * 0.09;

  return {
    ringSpeed: base.ringSpeed * clampedSpeed * motionFactor + effectiveVoiceEnergy * 0.55 * motionFactor,
    coreSpinSpeed: base.coreSpinSpeed * clampedSpeed * motionFactor + effectiveVoiceEnergy * 0.3 * motionFactor,
    energyIntensity: Math.min(2.2, base.energyIntensity + effectiveVoiceEnergy * 0.72),
    plasmaTurbulence: base.plasmaTurbulence + effectiveVoiceEnergy * 0.48,
    particleSpeed: base.particleSpeed * clampedSpeed * motionFactor + effectiveVoiceEnergy * 0.65 * motionFactor,
    haloOpacity: Math.min(0.65, base.haloOpacity + effectiveVoiceEnergy * 0.16),
    scalePulse,
    effectiveVoiceEnergy,
    motionFactor,
  };
}
