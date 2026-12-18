import React, { useEffect, useRef } from 'react';
import type { AssistantState, NexusSettings } from '../core/types';
import { getCurrentVoiceEnergy } from '../modules/voice/voiceService';

interface NexusCoreOrbProps {
  state: AssistantState;
  density: NexusSettings['coreDensity'];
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
  }
> = {
  idle: {
    label: 'Standby',
    description: 'Ambient neural core calm and ready for voice or touch commands',
    speed: 0.42,
    dispAmp: 0.11,
    rgb: [226, 236, 245],
    secondaryRgb: [34, 227, 212],
  },
  listening: {
    label: 'Listening',
    description: 'Microphone stream open and capturing your spoken command',
    speed: 0.88,
    dispAmp: 0.15,
    rgb: [34, 227, 212],
    secondaryRgb: [226, 250, 248],
  },
  thinking: {
    label: 'Thinking',
    description: 'Neural waves processing reasoning & context stream',
    speed: 1.55,
    dispAmp: 0.18,
    rgb: [245, 166, 35],
    secondaryRgb: [34, 227, 212],
  },
  speaking: {
    label: 'Speaking',
    description: 'Core Brain reactive pulse synchronized with NEXUS voice output',
    speed: 1.25,
    dispAmp: 0.21,
    rgb: [34, 227, 212],
    secondaryRgb: [245, 166, 35],
  },
  error: {
    label: 'Alert',
    description: 'Attention needed · Check alert banner or Developer Console',
    speed: 0.55,
    dispAmp: 0.19,
    rgb: [248, 113, 113],
    secondaryRgb: [254, 202, 202],
  },
};

const ALL_STATES: AssistantState[] = ['idle', 'listening', 'thinking', 'speaking', 'error'];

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
  const shellCount = density === 'minimal' ? 1350 : density === 'detailed' ? 2750 : 2050;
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

    // Slight organic jitter so lattice moire disappears while preserving dense ridges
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
      dotSize: isCorona ? 0.65 + frac * 0.8 : 0.72 + frac * 0.95,
      seed: frac * Math.PI * 2,
      isCorona,
    });
  }

  return particles;
}

export const NexusCoreOrb: React.FC<NexusCoreOrbProps> = ({
  state,
  density,
  batteryLevel = null,
  batteryCharging = null,
  isOnline = true,
  onCycleState,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<AssistantState>(state);
  stateRef.current = state;

  const meta = STATE_META[state];
  const isError = state === 'error';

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
      const target = STATE_META[activeState];
      const lerp = reduced ? 1 : Math.min(1, dt * 6);

      curSpeed += (target.speed - curSpeed) * lerp;
      curDisp += (target.dispAmp - curDisp) * lerp;
      for (let c = 0; c < 3; c++) {
        curRgb[c] += (target.rgb[c] - curRgb[c]) * lerp;
        curSecRgb[c] += (target.secondaryRgb[c] - curSecRgb[c]) * lerp;
      }

      // Live voice energy from WebAudio / SpeechSynthesis / Native TTS + preview cadence when 'speaking' selected
      const liveVoice = getCurrentVoiceEnergy();
      const previewVoice =
        activeState === 'speaking' && !reduced
          ? Math.max(
              0.24,
              0.46 +
                0.28 * Math.sin(now * 0.0105) +
                0.18 * Math.sin(now * 0.0195 + 1.1) +
                0.08 * Math.cos(now * 0.031)
            )
          : activeState === 'listening' && !reduced
            ? 0.22 + 0.1 * Math.sin(now * 0.0055)
            : 0;
      const targetVoice = Math.max(liveVoice, previewVoice);
      curVoice += (targetVoice - curVoice) * (reduced ? 1 : Math.min(1, dt * 14));

      if (!reduced) {
        simTime += dt * (curSpeed + curVoice * 1.15);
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
      const R = minDim * 0.345 * (1 + curVoice * 0.068);
      const fov = minDim * 1.38;

      const rMain = Math.round(curRgb[0]);
      const gMain = Math.round(curRgb[1]);
      const bMain = Math.round(curRgb[2]);
      const rSec = Math.round(curSecRgb[0]);
      const gSec = Math.round(curSecRgb[1]);
      const bSec = Math.round(curSecRgb[2]);

      ctx.clearRect(0, 0, w, h);

      // Deep dark circular core backdrop matching photo 2 contrast inside glass container
      const voidGrad = ctx.createRadialGradient(cx, cy, R * 0.15, cx, cy, minDim * 0.49);
      voidGrad.addColorStop(0, 'rgba(6, 9, 14, 0.96)');
      voidGrad.addColorStop(0.76, 'rgba(5, 7, 12, 0.92)');
      voidGrad.addColorStop(1, 'rgba(5, 7, 12, 0)');
      ctx.fillStyle = voidGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, minDim * 0.49, 0, Math.PI * 2);
      ctx.fill();

      // Subtle voice-reactive outer glow behind the particle shell
      const glowAlpha = activeState === 'idle' ? 0.09 + curVoice * 0.25 : 0.16 + curVoice * 0.32;
      const auraGrad = ctx.createRadialGradient(cx, cy, R * 0.72, cx, cy, R * (1.38 + curVoice * 0.22));
      auraGrad.addColorStop(0, `rgba(${rSec}, ${gSec}, ${bSec}, ${(glowAlpha * 0.45).toFixed(3)})`);
      auraGrad.addColorStop(0.55, `rgba(${rMain}, ${gMain}, ${bMain}, ${(glowAlpha * 0.28).toFixed(3)})`);
      auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.6, 0, Math.PI * 2);
      ctx.fill();

      // 3D rotation angles
      const rotY = simTime * 0.26;
      const rotX = 0.24 * Math.sin(simTime * 0.18) + 0.18;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);

      const waveAmp = curDisp + curVoice * 0.22;
      const phaseA = simTime * 1.15;
      const phaseB = simTime * 0.88;
      const phaseC = simTime * 1.65;
      const scaleNorm = minDim / 320;

      // Blend factor toward vibrant accent colors when speaking/listening/thinking
      const accentWeight =
        activeState === 'idle'
          ? Math.min(0.8, curVoice * 0.9)
          : activeState === 'speaking'
            ? 0.45 + curVoice * 0.45
            : 0.58;

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        // Multi-octave 3D harmonic wave displacement forming organic folds/ridges
        const w1 = Math.sin(p.nx * 4.5 + phaseA) * Math.cos(p.ny * 4.2 - phaseB);
        const w2 =
          Math.sin((p.nx + p.nz) * 6.8 - phaseC) *
          Math.cos((p.ny - p.nx) * 6.1 + phaseA * 0.7);
        const w3 = Math.sin(p.nz * 10.5 + phaseB * 1.5) * Math.cos(p.nx * 9.2 - phaseC);
        const organicWave = w1 * 0.55 + w2 * 0.31 + w3 * 0.14;

        // Voice-synchronized outward harmonic ripples
        const speechSpike =
          curVoice > 0.01
            ? Math.sin(p.ny * 8.5 + p.nx * 6.2 - now * 0.019 + p.seed * 0.3) *
              curVoice *
              0.12
            : 0;

        const rLocal =
          R *
          (p.radiusScale +
            organicWave * waveAmp +
            speechSpike +
            (p.isCorona ? curVoice * 0.08 : 0));

        // Rotate around Y then X
        const x1 = p.nx * cosY - p.nz * sinY;
        const z1 = p.nx * sinY + p.nz * cosY;
        const y2 = p.ny * cosX - z1 * sinX;
        const z2 = p.ny * sinX + z1 * cosX;

        const px = x1 * rLocal;
        const py = y2 * rLocal;
        const pz = z2 * rLocal;

        const persp = fov / (fov - pz);
        const sx = cx + px * persp;
        const sy = cy + py * persp;

        // Grazing edge & ridge highlights create photo 2's luminous silver shell
        const frontFactor = (z2 + 1) * 0.5; // 0 = far back, 1 = front center
        const rimFactor = Math.pow(1 - Math.abs(z2), 1.65); // high along silhouette rim
        const ridgeCrest = Math.max(0, organicWave + 0.25);

        let alpha =
          (0.11 + frontFactor * 0.36 + rimFactor * 0.62 + ridgeCrest * 0.24) *
          (p.isCorona ? 0.62 + curVoice * 0.35 : 0.94);
        if (curVoice > 0.04) {
          alpha *= 0.88 + curVoice * 0.36;
        }
        alpha = Math.min(0.98, Math.max(0.06, alpha));

        const dotRadius =
          p.dotSize *
          scaleNorm *
          persp *
          (0.75 + rimFactor * 0.38 + curVoice * 0.28);

        // Silver-white core with crisp accent shimmer on wave crests & speech swells
        const shimmer = Math.min(1, accentWeight * (0.35 + rimFactor * 0.65 + ridgeCrest * 0.45));
        const useSec = p.isCorona || organicWave > 0.32;
        const tR = useSec ? rSec : rMain;
        const tG = useSec ? gSec : gMain;
        const tB = useSec ? bSec : bMain;

        const cr = Math.round(244 + (tR - 244) * shimmer);
        const cg = Math.round(248 + (tG - 248) * shimmer);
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

    rafId = requestAnimationFrame(drawFrame);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [density]);

  return (
    <section
      aria-label="NEXUS Core Visualizer"
      className="nexus-panel relative flex h-full flex-col justify-between overflow-hidden rounded-3xl px-5 py-5 sm:px-6 sm:py-6"
    >
      {/* Clean unboxed top metadata */}
      <div className="flex items-center justify-between gap-3 text-xs font-mono-tabular text-slate-400">
        <span className="whitespace-nowrap">
          Power{' '}
          <span className="text-slate-100 font-medium">
            {batteryLevel !== null ? `${batteryLevel}%` : 'AC'}
            {batteryCharging ? ' +' : ''}
          </span>
        </span>
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span className={isOnline ? 'text-teal-300' : 'text-amber-300'}>
            {isOnline ? 'Link Ready' : 'Offline'}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className={isError ? 'text-red-300' : 'text-amber-300 font-medium'}>
            {meta.label}
          </span>
        </span>
      </div>

      {/* Organic 3D Particle Brain Stage */}
      <div className="relative my-3 flex w-full items-center justify-center">
        <div className="relative w-full max-w-[300px] aspect-square flex items-center justify-center rounded-full border border-white/[0.06] bg-[#070A0F]/70 shadow-[inset_0_0_40px_rgba(0,0,0,0.85)]">
          <canvas
            ref={canvasRef}
            className="h-full w-full rounded-full"
            role="img"
            aria-label={`NEXUS Particle Brain in ${meta.label} state`}
          />
        </div>
      </div>

      <div className="hud-horizon-bar w-full" aria-hidden="true" />

      <div className="mt-3 text-center">
        <p
          className={`font-display text-lg font-semibold tracking-tight ${
            isError ? 'text-red-300' : 'text-slate-50'
          }`}
        >
          NEXUS Brain · {meta.label}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">
          {meta.description}
        </p>
      </div>

      {/* Smooth Glass Segmented Mode Selector */}
      <div
        className="mt-4 grid grid-cols-5 gap-1 rounded-2xl border border-white/10 bg-black/30 p-1"
        role="group"
        aria-label="Preview Core Visual States"
      >
        {ALL_STATES.map((item) => {
          const active = state === item;
          return (
            <button
              key={item}
              type="button"
              onClick={() => onCycleState(item)}
              className={`min-h-[38px] rounded-xl px-1.5 text-[11px] font-medium capitalize transition-all whitespace-nowrap truncate ${
                active
                  ? item === 'error'
                    ? 'bg-red-500/25 text-red-100 border border-red-400/40 shadow-sm'
                    : item === 'thinking'
                      ? 'bg-amber-400/20 text-amber-100 border border-amber-400/45 shadow-sm'
                      : 'bg-teal-400/20 text-teal-100 border border-teal-300/45 shadow-sm'
                  : 'text-slate-400 hover:text-slate-100 border border-transparent'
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
