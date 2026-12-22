import React, { useEffect, useRef } from 'react';
import type { AssistantState, NexusSettings } from '../core/types';
import { getCurrentVoiceEnergy } from '../modules/voice/voiceService';

interface NexusCoreOrbProps {
  state: AssistantState;
  density: NexusSettings['coreDensity'];
  orbShape?: NexusSettings['orbShape'];
  speedScale?: number;
  primaryColor?: string;
  amberColor?: string;
  assistantName?: string;
  voiceLevel?: number;
  batteryLevel?: number | null;
  batteryCharging?: boolean | null;
  isOnline?: boolean;
  onCycleState: (next: AssistantState) => void;
}

const STATE_META: Record<
  AssistantState,
  {
    label: string;
    description: string;
    speed: number;
    dispAmp: number;
    rgb: [number, number, number];
    secondaryRgb: [number, number, number];
    ringColor: string;
    accentRingColor: string;
    badgeClass: string;
  }
> = {
  idle: {
    label: 'Idle',
    description: 'Core standing by for voice, wake phrase, or touch commands',
    speed: 0.42,
    dispAmp: 0.1,
    rgb: [220, 236, 245],
    secondaryRgb: [25, 230, 212],
    ringColor: '#19E6D4',
    accentRingColor: '#FF9F1C',
    badgeClass: 'text-[#19E6D4]',
  },
  listening: {
    label: 'Listening',
    description: 'Microphone active — audio-reactive capture in progress',
    speed: 0.92,
    dispAmp: 0.15,
    rgb: [25, 230, 212],
    secondaryRgb: [224, 255, 251],
    ringColor: '#19E6D4',
    accentRingColor: '#19E6D4',
    badgeClass: 'text-[#19E6D4]',
  },
  thinking: {
    label: 'Thinking',
    description: 'Reasoning over your request and planning the next action',
    speed: 1.55,
    dispAmp: 0.18,
    rgb: [255, 159, 28],
    secondaryRgb: [25, 230, 212],
    ringColor: '#FF9F1C',
    accentRingColor: '#19E6D4',
    badgeClass: 'text-[#FF9F1C]',
  },
  executing: {
    label: 'Executing',
    description: 'Autonomous screen agent running Observe → Think → Act',
    speed: 1.85,
    dispAmp: 0.19,
    rgb: [25, 230, 212],
    secondaryRgb: [255, 159, 28],
    ringColor: '#19E6D4',
    accentRingColor: '#FF9F1C',
    badgeClass: 'text-[#19E6D4]',
  },
  speaking: {
    label: 'Speaking',
    description: 'Voice output synchronized with neural core telemetry',
    speed: 1.25,
    dispAmp: 0.21,
    rgb: [25, 230, 212],
    secondaryRgb: [255, 159, 28],
    ringColor: '#19E6D4',
    accentRingColor: '#FF9F1C',
    badgeClass: 'text-[#19E6D4]',
  },
  success: {
    label: 'Success',
    description: 'Task completed and verified on device',
    speed: 0.65,
    dispAmp: 0.11,
    rgb: [52, 211, 153],
    secondaryRgb: [25, 230, 212],
    ringColor: '#34D399',
    accentRingColor: '#19E6D4',
    badgeClass: 'text-emerald-400',
  },
  error: {
    label: 'Error',
    description: 'Action failed or requires permission — inspect activity log',
    speed: 0.58,
    dispAmp: 0.19,
    rgb: [248, 113, 113],
    secondaryRgb: [255, 159, 28],
    ringColor: '#F87171',
    accentRingColor: '#FF9F1C',
    badgeClass: 'text-rose-400',
  },
  offline: {
    label: 'Offline',
    description: 'Server unreachable — local device skills remain available',
    speed: 0.25,
    dispAmp: 0.06,
    rgb: [137, 149, 163],
    secondaryRgb: [255, 159, 28],
    ringColor: '#8995A3',
    accentRingColor: '#FF9F1C',
    badgeClass: 'text-[#FF9F1C]',
  },
};

const ALL_STATES: AssistantState[] = [
  'idle',
  'listening',
  'thinking',
  'executing',
  'speaking',
  'success',
  'error',
  'offline',
];

interface SphereParticle {
  nx: number;
  ny: number;
  nz: number;
  radiusScale: number;
  dotSize: number;
  seed: number;
  isCorona: boolean;
}

function buildParticleSphere(density: NexusSettings['coreDensity']): SphereParticle[] {
  const shellCount = density === 'minimal' ? 1200 : density === 'detailed' ? 2400 : 1800;
  const coronaCount = Math.round(shellCount * 0.22);
  const total = shellCount + coronaCount;
  const particles: SphereParticle[] = [];

  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < total; i++) {
    const isCorona = i >= shellCount;
    const idx = isCorona ? i - shellCount : i;
    const count = isCorona ? coronaCount : shellCount;

    const y = 1 - ((idx + 0.5) / count) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * idx + (isCorona ? 1.37 : 0);

    const jitter = isCorona ? 0.11 : 0.032;
    const jx = (Math.sin(i * 12.9898) * 43758.5453) % 1;
    const jy = (Math.sin(i * 78.233) * 19341.123) % 1;

    let nx = Math.cos(theta) * r + (jx - 0.5) * jitter;
    let ny = y + (jy - 0.5) * jitter;
    let nz = Math.sin(theta) * r;
    const invLen = 1 / Math.hypot(nx, ny, nz);
    nx *= invLen;
    ny *= invLen;
    nz *= invLen;

    const frac = Math.abs(Math.sin(i * 91.73)) % 1;
    particles.push({
      nx,
      ny,
      nz,
      radiusScale: isCorona ? 1.03 + frac * 0.16 : 0.96 + frac * 0.06,
      dotSize: isCorona ? 0.65 + frac * 0.78 : 0.7 + frac * 0.92,
      seed: frac * Math.PI * 2,
      isCorona,
    });
  }

  return particles;
}

export const NexusCoreOrb: React.FC<NexusCoreOrbProps> = ({
  state,
  density,
  orbShape = 'sphere',
  speedScale = 1,
  primaryColor,
  amberColor,
  assistantName = 'NEXUS',
  voiceLevel = 0,
  batteryLevel = null,
  batteryCharging = null,
  isOnline = true,
  onCycleState,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<AssistantState>(state);
  const orbShapeRef = useRef<NonNullable<NexusSettings['orbShape']>>(orbShape);
  const voicePropRef = useRef<number>(voiceLevel);
  const speedScaleRef = useRef<number>(speedScale);
  const redrawRef = useRef<(() => void) | null>(null);
  stateRef.current = state;
  orbShapeRef.current = orbShape;
  voicePropRef.current = voiceLevel;
  speedScaleRef.current = speedScale;

  const meta = STATE_META[state] ?? STATE_META.idle;
  const isError = state === 'error';
  const isActivePulse = state === 'listening' || state === 'speaking' || state === 'executing';
  const ringScale = 1 + Math.min(0.08, Math.max(0, voiceLevel) * 0.08);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const particles = buildParticleSphere(density);
    const rootEl = document.documentElement;

    let rafId = 0;
    let lastTime = performance.now();
    let simTime = 0;

    let curSpeed = STATE_META[stateRef.current].speed;
    let curDisp = STATE_META[stateRef.current].dispAmp;
    let curRgb = [...STATE_META[stateRef.current].rgb];
    let curSecRgb = [...STATE_META[stateRef.current].secondaryRgb];
    let curVoice = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const drawFrame = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      const reduced =
        rootEl.classList.contains('reduced-motion') ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const activeState = stateRef.current;
      const target = STATE_META[activeState] ?? STATE_META.idle;
      const lerp = reduced ? 1 : Math.min(1, dt * 6);

      curSpeed += (target.speed - curSpeed) * lerp;
      curDisp += (target.dispAmp - curDisp) * lerp;
      for (let c = 0; c < 3; c++) {
        curRgb[c] += (target.rgb[c] - curRgb[c]) * lerp;
        curSecRgb[c] += (target.secondaryRgb[c] - curSecRgb[c]) * lerp;
      }

      const liveVoice = Math.max(getCurrentVoiceEnergy(), voicePropRef.current);
      const previewVoice =
        activeState === 'speaking' && !reduced
          ? Math.max(
              0.24,
              0.44 + 0.26 * Math.sin(now * 0.0105) + 0.16 * Math.sin(now * 0.0195 + 1.1)
            )
          : activeState === 'listening' && !reduced
            ? 0.22 + 0.12 * Math.sin(now * 0.006)
            : activeState === 'executing' && !reduced
              ? 0.18 + 0.08 * Math.cos(now * 0.008)
              : 0;
      const targetVoice = Math.max(liveVoice, previewVoice);
      curVoice += (targetVoice - curVoice) * (reduced ? 1 : Math.min(1, dt * 14));

      if (!reduced) {
        simTime += dt * (curSpeed + curVoice * 1.15) * (speedScaleRef.current || 1);
      }

      const w = canvas.width;
      const h = canvas.height;
      if (w === 0 || h === 0) {
        if (!reduced) rafId = requestAnimationFrame(drawFrame);
        return;
      }

      const cx = w * 0.5;
      const cy = h * 0.5;
      const minDim = Math.min(w, h);
      const R = minDim * 0.34 * (1 + curVoice * 0.075);
      const fov = minDim * 1.38;

      const rMain = Math.round(curRgb[0]);
      const gMain = Math.round(curRgb[1]);
      const bMain = Math.round(curRgb[2]);
      const rSec = Math.round(curSecRgb[0]);
      const gSec = Math.round(curSecRgb[1]);
      const bSec = Math.round(curSecRgb[2]);

      ctx.clearRect(0, 0, w, h);

      // Deep slate inner vignette
      const voidGrad = ctx.createRadialGradient(cx, cy, R * 0.15, cx, cy, minDim * 0.49);
      voidGrad.addColorStop(0, 'rgba(11, 15, 20, 0.96)');
      voidGrad.addColorStop(0.76, 'rgba(8, 12, 17, 0.92)');
      voidGrad.addColorStop(1, 'rgba(8, 12, 17, 0)');
      ctx.fillStyle = voidGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, minDim * 0.49, 0, Math.PI * 2);
      ctx.fill();

      // Subtle atmospheric aura
      const glowAlpha = activeState === 'idle' ? 0.1 + curVoice * 0.25 : 0.17 + curVoice * 0.32;
      const auraGrad = ctx.createRadialGradient(cx, cy, R * 0.72, cx, cy, R * (1.42 + curVoice * 0.24));
      auraGrad.addColorStop(0, `rgba(${rSec}, ${gSec}, ${bSec}, ${(glowAlpha * 0.42).toFixed(3)})`);
      auraGrad.addColorStop(0.55, `rgba(${rMain}, ${gMain}, ${bMain}, ${(glowAlpha * 0.26).toFixed(3)})`);
      auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.65, 0, Math.PI * 2);
      ctx.fill();

      const rotY = simTime * 0.28;
      const rotX = 0.24 * Math.sin(simTime * 0.18) + 0.16;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);

      const waveAmp = curDisp + curVoice * 0.22;
      const phaseA = simTime * 1.15;
      const phaseB = simTime * 0.88;
      const phaseC = simTime * 1.65;
      const scaleNorm = minDim / 320;

      const accentWeight =
        activeState === 'idle'
          ? Math.min(0.8, curVoice * 0.9)
          : activeState === 'offline'
            ? 0.25
            : 0.56 + curVoice * 0.35;

      const activeShape = orbShapeRef.current;

      // Extra ambient pulse rings rendered on canvas for 'pulse' mode synced with dots
      const pulsePhaseBase = simTime * 0.42;
      if (activeShape === 'pulse') {
        for (let k = 0; k < 3; k++) {
          const wavePhase = (pulsePhaseBase + k / 3) % 1;
          const waveR = R * (0.24 + wavePhase * 1.12);
          const waveAlpha = (1 - wavePhase) * (0.34 + curVoice * 0.3);
          ctx.beginPath();
          ctx.arc(cx, cy, waveR, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${k % 2 === 0 ? rMain : rSec}, ${k % 2 === 0 ? gMain : gSec}, ${k % 2 === 0 ? bMain : bSec}, ${Math.max(0.02, waveAlpha).toFixed(3)})`;
          ctx.lineWidth = Math.max(1, (2.2 - wavePhase * 1.4) * scaleNorm);
          ctx.stroke();
        }
      }

      // Faint guiding hex wireframe inside canvas for crisp dot alignment in 'hex' mode
      const hexRot = simTime * 0.16;
      if (activeShape === 'hex') {
        const hexRadii = [R * 1.1, R * 0.72, R * 0.38];
        for (let s = 0; s < hexRadii.length; s++) {
          const hr = hexRadii[s];
          const rotOffset = s === 1 ? -hexRot : hexRot;
          ctx.beginPath();
          for (let v = 0; v < 6; v++) {
            const a = -Math.PI / 2 + (v / 6) * Math.PI * 2 + rotOffset;
            const hx = cx + Math.cos(a) * hr;
            const hy = cy + Math.sin(a) * hr;
            if (v === 0) ctx.moveTo(hx, hy);
            else ctx.lineTo(hx, hy);
          }
          ctx.closePath();
          ctx.strokeStyle = `rgba(${s % 2 === 0 ? rMain : rSec}, ${s % 2 === 0 ? gMain : gSec}, ${s % 2 === 0 ? bMain : bSec}, ${(0.18 + curVoice * 0.14).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.8, (1.4 - s * 0.25) * scaleNorm);
          ctx.stroke();
        }
      }

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      const totalCount = particles.length || 1;

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        const w1 = Math.sin(p.nx * 4.5 + phaseA) * Math.cos(p.ny * 4.2 - phaseB);
        const w2 =
          Math.sin((p.nx + p.nz) * 6.8 - phaseC) *
          Math.cos((p.ny - p.nx) * 6.1 + phaseA * 0.7);
        const w3 = Math.sin(p.nz * 10.5 + phaseB * 1.5) * Math.cos(p.nx * 9.2 - phaseC);
        const organicWave = w1 * 0.55 + w2 * 0.31 + w3 * 0.14;

        const speechSpike =
          curVoice > 0.01
            ? Math.sin(p.ny * 8.5 + p.nx * 6.2 - now * 0.019 + p.seed * 0.3) *
              curVoice *
              0.12
            : 0;

        let px = 0;
        let py = 0;
        let pz = 0;
        let z2 = 0;
        let shapeAlphaBoost = 1;
        let shapeUseSec = p.isCorona || organicWave > 0.32;

        if (activeShape === 'ring') {
          // Crisp XY-plane circular torus ring wrapping cleanly around the hollow center aperture
          const u = (i / totalCount) * Math.PI * 2;
          const layer = i % 3;
          const spin = simTime * (layer === 1 ? -0.58 : 0.42);
          const angle = u + spin;
          const radialSpread = ((p.seed * 0.6180339887) % 1) - 0.5;
          const ringBase = layer === 0 ? 0.98 : layer === 1 ? 0.76 : 1.15;
          const thickness = layer === 1 ? 0.1 : 0.14;
          const ripple = Math.sin(angle * 8 + phaseB * 1.4) * (0.03 + curVoice * 0.07);
          const rRing = R * (ringBase + radialSpread * thickness + ripple);
          px = Math.cos(angle) * rRing;
          py = Math.sin(angle) * rRing;
          pz = Math.sin(angle * 3 - simTime * 1.2 + p.seed) * R * 0.14;
          z2 = Math.max(-1, Math.min(1, pz / Math.max(1, R)));
          shapeAlphaBoost = layer === 1 ? 1.12 : 1.02;
          shapeUseSec = layer === 1 || Math.abs(Math.sin(angle * 4)) > 0.86;
        } else if (activeShape === 'hex') {
          // Snap dots precisely onto 3 nested rotating regular hexagon shells matching the SVG hex frame
          const shell = i % 3; // 0 = outer, 1 = mid, 2 = inner
          const edgeFloat = ((i / totalCount) * 6 + p.seed * 0.015) % 6;
          const edgeIdx = Math.floor(edgeFloat);
          const tEdge = edgeFloat - edgeIdx;
          const rotOffset = shell === 1 ? -hexRot : hexRot;
          const a0 = -Math.PI / 2 + (edgeIdx / 6) * Math.PI * 2 + rotOffset;
          const a1 = -Math.PI / 2 + (((edgeIdx + 1) % 6) / 6) * Math.PI * 2 + rotOffset;
          const shellR = shell === 0 ? 1.1 : shell === 1 ? 0.72 : 0.38;
          const jitter = (((p.seed * 1.37) % 1) - 0.5) * (shell === 0 ? 0.065 : 0.05);
          const ex = Math.cos(a0) * (1 - tEdge) + Math.cos(a1) * tEdge;
          const ey = Math.sin(a0) * (1 - tEdge) + Math.sin(a1) * tEdge;
          const pulseScale = 1 + Math.sin(phaseA + edgeIdx * 1.047) * (0.02 + curVoice * 0.06);
          const rHex = R * (shellR + jitter) * pulseScale;
          px = ex * rHex;
          py = ey * rHex;
          pz = Math.cos(edgeFloat * Math.PI + simTime + shell) * R * 0.1;
          z2 = Math.max(-1, Math.min(1, pz / Math.max(1, R)));
          shapeAlphaBoost = shell === 0 ? 1.18 : shell === 1 ? 0.96 : 0.88;
          shapeUseSec = shell === 1 || Math.min(tEdge, 1 - tEdge) < 0.07;
        } else if (activeShape === 'pulse') {
          // 3 distinct concentric expanding sonar rings + radial heartbeat spikes
          const ringIdx = i % 4;
          const u = (i / totalCount) * Math.PI * 2;
          if (ringIdx === 3) {
            // Compact breathing energy core dot cluster at center
            const coreR = R * (0.06 + (p.seed % 1) * 0.18) * (1 + Math.sin(phaseC * 2.1) * 0.12 + curVoice * 0.3);
            const ca = u + simTime * 0.9;
            px = Math.cos(ca) * coreR;
            py = Math.sin(ca) * coreR;
            pz = Math.sin(ca * 2 + phaseA) * R * 0.08;
            z2 = 0.6;
            shapeAlphaBoost = 1.25;
            shapeUseSec = false;
          } else {
            const wavePhase = (pulsePhaseBase + ringIdx / 3) % 1;
            const eqSpike =
              Math.sin(u * 12 + phaseC * 1.6) * (0.03 + curVoice * 0.11) +
              (((p.seed * 0.91) % 1) - 0.5) * 0.04;
            const rWave = R * (0.24 + wavePhase * 1.12 + eqSpike);
            const spinA = u + (ringIdx % 2 === 0 ? simTime * 0.2 : -simTime * 0.28);
            px = Math.cos(spinA) * rWave;
            py = Math.sin(spinA) * rWave;
            pz = (1 - wavePhase) * R * 0.12;
            z2 = 0.2 + (1 - wavePhase) * 0.5;
            // Fade dots cleanly in sync with expanding sonar wave ring
            shapeAlphaBoost = Math.max(0.18, (1 - wavePhase) * 1.45);
            shapeUseSec = ringIdx === 1;
          }
        } else {
          // Default 'sphere' mode — exact original 3D particle orb
          const rLocal =
            R *
            (p.radiusScale +
              organicWave * waveAmp +
              speechSpike +
              (p.isCorona ? curVoice * 0.09 : 0));

          const x1 = p.nx * cosY - p.nz * sinY;
          const z1 = p.nx * sinY + p.nz * cosY;
          const y2 = p.ny * cosX - z1 * sinX;
          z2 = p.ny * sinX + z1 * cosX;

          px = x1 * rLocal;
          py = y2 * rLocal;
          pz = z2 * rLocal;
        }

        const persp = fov / (fov - pz);
        const sx = cx + px * persp;
        const sy = cy + py * persp;

        const frontFactor = (z2 + 1) * 0.5;
        const rimFactor = Math.pow(Math.max(0, 1 - Math.abs(z2)), 1.65);
        const ridgeCrest = Math.max(0, organicWave + 0.25);

        let alpha =
          (0.11 + frontFactor * 0.35 + rimFactor * 0.62 + ridgeCrest * 0.24) *
          (p.isCorona ? 0.62 + curVoice * 0.35 : 0.94) *
          shapeAlphaBoost;
        if (curVoice > 0.04) alpha *= 0.88 + curVoice * 0.36;
        alpha = Math.min(0.98, Math.max(0.06, alpha));

        const dotRadius =
          p.dotSize *
          scaleNorm *
          persp *
          (0.75 + rimFactor * 0.36 + curVoice * 0.28);

        const shimmer = Math.min(1, accentWeight * (0.35 + rimFactor * 0.65 + ridgeCrest * 0.45));
        const tR = shapeUseSec ? rSec : rMain;
        const tG = shapeUseSec ? gSec : gMain;
        const tB = shapeUseSec ? bSec : bMain;

        const cr = Math.round(240 + (tR - 240) * shimmer);
        const cg = Math.round(246 + (tG - 246) * shimmer);
        const cb = Math.round(252 + (tB - 252) * shimmer);

        ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(0.55, dotRadius), 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();

      if (!reduced) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    redrawRef.current = () => {
      cancelAnimationFrame(rafId);
      drawFrame(performance.now());
    };

    rafId = requestAnimationFrame(drawFrame);

    return () => {
      redrawRef.current = null;
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [density]);

  // Ensure reduced-motion mode still updates canvas immediately when state or orbShape changes
  useEffect(() => {
    const reduced =
      document.documentElement.classList.contains('reduced-motion') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced && redrawRef.current) {
      redrawRef.current();
    }
  }, [state, orbShape]);

  return (
    <section
      aria-label="NEXUS AI Core"
      className="nexus-panel relative flex w-full flex-col items-center overflow-hidden rounded-[24px] px-4 py-5 sm:px-6 sm:py-6"
    >
      {/* Minimal top telemetry row */}
      <div className="flex w-full items-center justify-between gap-3 text-[11px] font-mono text-[#8995A3]">
        <span className="whitespace-nowrap">
          PWR{' '}
          <span className="font-semibold text-white">
            {batteryLevel !== null ? `${batteryLevel}%` : 'AC'}
            {batteryCharging ? '+' : ''}
          </span>
        </span>
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span className={isOnline ? 'text-[#19E6D4]' : 'text-[#FF9F1C]'}>
            {isOnline ? 'LINK OK' : 'LOCAL'}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className={`font-semibold uppercase tracking-wider ${meta.badgeClass}`}>
            {meta.label}
          </span>
        </span>
      </div>

      {/* Concentric animated Teal & Orange HUD Rings + 3D Particle Core */}
      <div className="relative my-4 flex w-full items-center justify-center">
        <div
          className="relative flex aspect-square w-full max-w-[272px] items-center justify-center transition-transform duration-150 sm:max-w-[296px]"
          style={{ transform: `scale(${ringScale})` }}
        >
          {/* SVG Animated Telemetry Frame (adapts to orbShape: sphere | ring | hex | pulse) */}
          <svg
            className="nexus-orb-rings pointer-events-none absolute inset-0 h-full w-full"
            viewBox="0 0 320 320"
            aria-hidden="true"
          >
            {orbShape === 'hex' && (
              <>
                <polygon
                  points="160,12 288,86 288,234 160,308 32,234 32,86"
                  fill="none"
                  stroke="rgba(255,255,255,0.09)"
                  strokeWidth="1.5"
                />
                <polygon
                  points="160,24 278,92 278,228 160,296 42,228 42,92"
                  fill="none"
                  stroke={meta.ringColor}
                  strokeWidth="2.5"
                  strokeOpacity="0.85"
                  strokeLinejoin="round"
                  strokeDasharray="64 14 28 14"
                  className="origin-center animate-[spin_28s_linear_infinite]"
                />
                <polygon
                  points="160,44 260,102 260,218 160,276 60,218 60,102"
                  fill="none"
                  stroke={meta.accentRingColor}
                  strokeWidth="1.75"
                  strokeOpacity="0.65"
                  strokeLinejoin="round"
                  className="origin-center animate-[spin_20s_linear_infinite_reverse]"
                />
                {[
                  [160, 24],
                  [278, 92],
                  [278, 228],
                  [160, 296],
                  [42, 228],
                  [42, 92],
                ].map(([vx, vy], idx) => (
                  <circle
                    key={idx}
                    cx={vx}
                    cy={vy}
                    r="3.5"
                    fill={idx % 2 === 0 ? meta.ringColor : meta.accentRingColor}
                    fillOpacity="0.9"
                  />
                ))}
              </>
            )}

            {orbShape === 'ring' && (
              <>
                <circle
                  cx="160"
                  cy="160"
                  r="148"
                  fill="none"
                  stroke={meta.ringColor}
                  strokeWidth="7"
                  strokeOpacity="0.22"
                />
                <circle
                  cx="160"
                  cy="160"
                  r="148"
                  fill="none"
                  stroke={meta.ringColor}
                  strokeWidth="5"
                  strokeOpacity="0.9"
                  strokeDasharray="110 38 64 38"
                  strokeLinecap="round"
                  className="origin-center animate-[spin_14s_linear_infinite]"
                />
                <circle
                  cx="160"
                  cy="160"
                  r="134"
                  fill="none"
                  stroke={meta.accentRingColor}
                  strokeWidth="2.5"
                  strokeOpacity="0.72"
                  strokeDasharray="64 28 24 28"
                  strokeLinecap="round"
                  className="origin-center animate-[spin_18s_linear_infinite_reverse]"
                />
                <circle
                  cx="160"
                  cy="160"
                  r="64"
                  fill="none"
                  stroke={meta.ringColor}
                  strokeWidth="1.5"
                  strokeOpacity="0.4"
                  strokeDasharray="6 6"
                />
              </>
            )}

            {orbShape === 'pulse' && (
              <>
                <circle
                  cx="160"
                  cy="160"
                  r="150"
                  fill="none"
                  stroke={meta.ringColor}
                  strokeWidth="2"
                  strokeOpacity="0.45"
                  className="origin-center animate-ping"
                  style={{ animationDuration: `${Math.max(1.2, 2.8 / (speedScale || 1))}s` }}
                />
                <circle
                  cx="160"
                  cy="160"
                  r="134"
                  fill="none"
                  stroke={meta.accentRingColor}
                  strokeWidth="2"
                  strokeOpacity="0.65"
                  strokeDasharray="6 10"
                  className="origin-center animate-[spin_12s_linear_infinite]"
                />
                <circle
                  cx="160"
                  cy="160"
                  r="118"
                  fill="none"
                  stroke={meta.ringColor}
                  strokeWidth="3"
                  strokeOpacity="0.75"
                  className="origin-center animate-pulse"
                />
                {/* Radial waveform ticks */}
                {Array.from({ length: 24 }).map((_, i) => {
                  const a = (i / 24) * Math.PI * 2;
                  const len = i % 3 === 0 ? 18 : 9;
                  const r0 = 138;
                  const r1 = r0 + len;
                  return (
                    <line
                      key={i}
                      x1={160 + Math.cos(a) * r0}
                      y1={160 + Math.sin(a) * r0}
                      x2={160 + Math.cos(a) * r1}
                      y2={160 + Math.sin(a) * r1}
                      stroke={i % 2 === 0 ? meta.ringColor : meta.accentRingColor}
                      strokeWidth={i % 3 === 0 ? '2.5' : '1.5'}
                      strokeLinecap="round"
                      strokeOpacity="0.75"
                    />
                  );
                })}
              </>
            )}

            {orbShape === 'sphere' && (
              <>
                {/* Outer subtle static ring */}
                <circle
                  cx="160"
                  cy="160"
                  r="152"
                  fill="none"
                  stroke="rgba(255,255,255,0.06)"
                  strokeWidth="1"
                />
                {/* Slow rotating dashed Teal ring */}
                <circle
                  cx="160"
                  cy="160"
                  r="142"
                  fill="none"
                  stroke={meta.ringColor}
                  strokeWidth="2"
                  strokeOpacity="0.65"
                  strokeDasharray="48 16 12 16"
                  strokeLinecap="round"
                  className="origin-center animate-[spin_22s_linear_infinite]"
                />
                {/* Counter-rotating Orange accent arc ring */}
                <circle
                  cx="160"
                  cy="160"
                  r="130"
                  fill="none"
                  stroke={meta.accentRingColor}
                  strokeWidth="1.5"
                  strokeOpacity="0.5"
                  strokeDasharray="24 44 64 52"
                  strokeLinecap="round"
                  className="origin-center animate-[spin_16s_linear_infinite_reverse]"
                />
                {/* Inner subtle tick ring */}
                <circle
                  cx="160"
                  cy="160"
                  r="118"
                  fill="none"
                  stroke={meta.ringColor}
                  strokeWidth="1"
                  strokeOpacity={isActivePulse ? '0.55' : '0.22'}
                  strokeDasharray="2 8"
                />
              </>
            )}
          </svg>

          {/* Subtle pulse glow ring behind canvas */}
          <div
            className={`pointer-events-none absolute inset-9 transition-all duration-500 ${
              orbShape === 'hex' ? 'rounded-none' : 'rounded-full'
            } ${
              isActivePulse || orbShape === 'pulse' ? 'animate-pulse opacity-100' : 'opacity-50'
            }`}
            style={{
              boxShadow: `inset 0 0 42px ${meta.ringColor}26, 0 0 36px ${meta.ringColor}1A`,
              clipPath:
                orbShape === 'hex'
                  ? 'polygon(50% 0%, 96% 25%, 96% 75%, 50% 100%, 4% 75%, 4% 25%)'
                  : undefined,
            }}
          />

          <div
            className={`relative flex h-[74%] w-[74%] items-center justify-center border bg-[#0B0F14]/80 shadow-[inset_0_0_32px_rgba(0,0,0,0.85)] transition-all duration-300 ${
              orbShape === 'hex'
                ? 'rounded-none border-[#19E6D4]/30'
                : orbShape === 'ring'
                  ? 'rounded-full border-2 border-[#19E6D4]/45'
                  : orbShape === 'pulse'
                    ? 'rounded-full border-2 border-[#FF9F1C]/40'
                    : 'rounded-full border-white/[0.08]'
            }`}
            style={{
              clipPath:
                orbShape === 'hex'
                  ? 'polygon(50% 0%, 96% 25%, 96% 75%, 50% 100%, 4% 75%, 4% 25%)'
                  : undefined,
            }}
          >
            <canvas
              ref={canvasRef}
              className={`h-full w-full ${orbShape === 'hex' ? '' : 'rounded-full'}`}
              role="img"
              aria-label={`NEXUS AI Core in ${meta.label} state (${orbShape} shape)`}
            />
            {orbShape === 'ring' && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute h-[34%] w-[34%] rounded-full border border-white/15 bg-[#070B12]/90 shadow-[inset_0_0_16px_rgba(0,0,0,0.95)]"
              />
            )}
          </div>
        </div>
      </div>

      <div className="text-center">
        <p
          className={`font-display text-lg font-semibold tracking-tight ${
            isError ? 'text-rose-300' : 'text-white'
          }`}
          style={
            !isError && primaryColor && state === 'idle'
              ? { color: primaryColor }
              : undefined
          }
        >
          {assistantName || 'NEXUS'} · {meta.label}
        </p>
        {orbShape !== 'sphere' && (
          <p className="font-mono text-[9px] uppercase tracking-widest opacity-65" style={amberColor ? { color: amberColor } : undefined}>
            {orbShape} mode
          </p>
        )}
        <p className="mt-0.5 max-w-xs text-xs leading-relaxed text-[#8995A3]">
          {meta.description}
        </p>
      </div>

      {/* 4x2 State Preview Switcher (8 states) */}
      <div
        className="mt-4 grid w-full grid-cols-4 gap-1 rounded-2xl border border-white/[0.08] bg-black/30 p-1"
        role="group"
        aria-label="Core Visual State Selector"
      >
        {ALL_STATES.map((item) => {
          const active = state === item;
          return (
            <button
              key={item}
              type="button"
              onClick={() => onCycleState(item)}
              className={`min-h-[32px] rounded-xl px-1 text-[10px] font-medium capitalize transition-all ${
                active
                  ? item === 'error'
                    ? 'border border-rose-400/45 bg-rose-500/20 text-rose-100'
                    : item === 'thinking' || item === 'offline'
                      ? 'border border-[#FF9F1C]/45 bg-[#FF9F1C]/15 text-[#FFD294]'
                      : item === 'success'
                        ? 'border border-emerald-400/45 bg-emerald-500/20 text-emerald-100'
                        : 'border border-[#19E6D4]/45 bg-[#19E6D4]/15 text-[#BFFAF4]'
                  : 'border border-transparent text-[#8995A3] hover:text-white'
              }`}
            >
              {item}
            </button>
          );
        })}
      </div>
    </section>
  );
};
