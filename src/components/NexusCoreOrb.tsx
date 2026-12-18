import React, { useEffect, useRef } from 'react';
import type { AssistantState, NexusSettings } from '../core/types';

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
    turbulence: number;
    pulseAmp: number;
    rgb: [number, number, number];
    coreRgb: [number, number, number];
  }
> = {
  idle: {
    label: 'Standby',
    description: 'Visor calibration nominal · Voice and phone telemetry ready',
    speed: 0.45,
    turbulence: 0.35,
    pulseAmp: 0.04,
    rgb: [0, 212, 255],
    coreRgb: [204, 246, 255],
  },
  listening: {
    label: 'Listening',
    description: 'Audio input open · Capturing Push-to-Talk speech command',
    speed: 0.95,
    turbulence: 0.62,
    pulseAmp: 0.14,
    rgb: [34, 211, 238],
    coreRgb: [224, 251, 255],
  },
  thinking: {
    label: 'Processing',
    description: 'Reasoning stream active via server-proxied Gemini engine',
    speed: 1.85,
    turbulence: 0.95,
    pulseAmp: 0.08,
    rgb: [245, 158, 11],
    coreRgb: [254, 243, 199],
  },
  speaking: {
    label: 'Speaking',
    description: 'Vocal response channel active via NEXUS voice synthesis',
    speed: 1.15,
    turbulence: 0.72,
    pulseAmp: 0.22,
    rgb: [0, 212, 255],
    coreRgb: [240, 249, 255],
  },
  error: {
    label: 'Alert',
    description: 'Attention required · Inspect alert banner or Console',
    speed: 0.3,
    turbulence: 0.85,
    pulseAmp: 0.12,
    rgb: [248, 113, 113],
    coreRgb: [254, 226, 226],
  },
};

const ALL_STATES: AssistantState[] = ['idle', 'listening', 'thinking', 'speaking', 'error'];

interface HaloStreak {
  radiusFactor: number;
  angle: number;
  arcSpan: number;
  speedFactor: number;
  alpha: number;
  width: number;
  isTop: boolean;
}

interface DiskParticle {
  xNorm: number;
  yOffset: number;
  speed: number;
  length: number;
  alpha: number;
  width: number;
  phase: number;
}

function buildParticles(density: NexusSettings['coreDensity']): {
  halo: HaloStreak[];
  disk: DiskParticle[];
} {
  const haloCount = density === 'minimal' ? 38 : density === 'detailed' ? 96 : 64;
  const diskCount = density === 'minimal' ? 55 : density === 'detailed' ? 140 : 92;

  const halo: HaloStreak[] = [];
  for (let i = 0; i < haloCount; i++) {
    const t = i / haloCount;
    const radiusFactor = 1.04 + Math.pow(Math.random(), 1.4) * 0.72;
    halo.push({
      radiusFactor,
      angle: Math.random() * Math.PI * 2,
      arcSpan: 0.35 + Math.random() * 1.15,
      speedFactor: (0.45 + (1.8 - radiusFactor) * 0.9) * (Math.random() * 0.3 + 0.85),
      alpha: (1 - (radiusFactor - 1.04) / 0.78) * (0.25 + Math.random() * 0.55),
      width: 0.8 + (1 - t) * 1.8,
      isTop: i % 2 === 0,
    });
  }

  const disk: DiskParticle[] = [];
  for (let i = 0; i < diskCount; i++) {
    disk.push({
      xNorm: Math.random() * 2 - 1,
      yOffset: (Math.random() - 0.5) * 2,
      speed: 0.14 + Math.random() * 0.28,
      length: 0.08 + Math.random() * 0.22,
      alpha: 0.18 + Math.random() * 0.68,
      width: 0.9 + Math.random() * 2.4,
      phase: Math.random() * Math.PI * 2,
    });
  }

  return { halo, disk };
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

    const { halo, disk } = buildParticles(density);
    const rootEl = document.documentElement;

    let rafId = 0;
    let lastTime = performance.now();
    let simTime = 0;

    let curSpeed = STATE_META[stateRef.current].speed;
    let curRgb = [...STATE_META[stateRef.current].rgb];
    let curCoreRgb = [...STATE_META[stateRef.current].coreRgb];
    let curPulseAmp = STATE_META[stateRef.current].pulseAmp;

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

      const target = STATE_META[stateRef.current];
      const lerp = reduced ? 1 : Math.min(1, dt * 5);

      curSpeed += (target.speed - curSpeed) * lerp;
      curPulseAmp += (target.pulseAmp - curPulseAmp) * lerp;
      for (let c = 0; c < 3; c++) {
        curRgb[c] += (target.rgb[c] - curRgb[c]) * lerp;
        curCoreRgb[c] += (target.coreRgb[c] - curCoreRgb[c]) * lerp;
      }

      if (!reduced) {
        simTime += dt * curSpeed;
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
      const pulse = reduced
        ? 1
        : 1 + Math.sin(now * 0.0065) * curPulseAmp * 0.35;
      const R = minDim * 0.21 * pulse;
      const tilt = -0.24;

      const rCol = Math.round(curRgb[0]);
      const gCol = Math.round(curRgb[1]);
      const bCol = Math.round(curRgb[2]);

      const rCore = Math.round(curCoreRgb[0]);
      const gCore = Math.round(curCoreRgb[1]);
      const bCore = Math.round(curCoreRgb[2]);

      ctx.clearRect(0, 0, w, h);
      const bgGrad = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, minDim * 0.72);
      bgGrad.addColorStop(0, `rgba(${rCol}, ${gCol}, ${bCol}, 0.22)`);
      bgGrad.addColorStop(
        0.5,
        `rgba(${Math.round(rCol * 0.35)}, ${Math.round(gCol * 0.45)}, ${Math.round(bCol * 0.7)}, 0.09)`
      );
      bgGrad.addColorStop(1, 'rgba(2, 4, 10, 0)');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const haloAura = ctx.createRadialGradient(cx, cy, R * 0.96, cx, cy, R * 1.9);
      haloAura.addColorStop(0, `rgba(${rCore}, ${gCore}, ${bCore}, 0.42)`);
      haloAura.addColorStop(0.28, `rgba(${rCol}, ${gCol}, ${bCol}, 0.28)`);
      haloAura.addColorStop(
        0.68,
        `rgba(${Math.round(rCol * 0.45)}, ${Math.round(gCol * 0.65)}, ${bCol}, 0.08)`
      );
      haloAura.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = haloAura;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.9, 0, Math.PI * 2);
      ctx.fill();

      ctx.translate(cx, cy);
      ctx.rotate(tilt);

      for (let i = 0; i < halo.length; i++) {
        const s = halo[i];
        const rad = R * s.radiusFactor;
        const a0 = s.angle + simTime * s.speedFactor;
        const a1 = a0 + s.arcSpan;

        ctx.strokeStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${s.alpha.toFixed(3)})`;
        ctx.lineWidth = s.width * (minDim / 340);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, rad, a0, a1);
        ctx.stroke();
      }

      const diskSpan = w * 0.47;
      const shoulderGrad = ctx.createLinearGradient(-diskSpan, 0, diskSpan, 0);
      shoulderGrad.addColorStop(0, 'rgba(0,0,0,0)');
      shoulderGrad.addColorStop(0.18, `rgba(${rCol}, ${gCol}, ${bCol}, 0.22)`);
      shoulderGrad.addColorStop(0.5, `rgba(${rCore}, ${gCore}, ${bCore}, 0.45)`);
      shoulderGrad.addColorStop(0.82, `rgba(${rCol}, ${gCol}, ${bCol}, 0.22)`);
      shoulderGrad.addColorStop(1, 'rgba(0,0,0,0)');

      ctx.fillStyle = shoulderGrad;
      ctx.beginPath();
      ctx.ellipse(0, 0, diskSpan, R * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      ctx.fillStyle = '#020409';
      ctx.fill();

      ctx.strokeStyle = `rgba(${rCore}, ${gCore}, ${bCore}, 0.85)`;
      ctx.lineWidth = Math.max(1.2, minDim * 0.0042);
      ctx.shadowColor = `rgba(${rCol}, ${gCol}, ${bCol}, 0.9)`;
      ctx.shadowBlur = minDim * 0.032;
      ctx.beginPath();
      ctx.arc(0, 0, R * 1.005, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tilt);
      ctx.globalCompositeOperation = 'lighter';

      const bandGrad = ctx.createLinearGradient(-diskSpan, 0, diskSpan, 0);
      bandGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      bandGrad.addColorStop(0.12, `rgba(${rCol}, ${gCol}, ${bCol}, 0.24)`);
      bandGrad.addColorStop(0.32, `rgba(${rCol}, ${gCol}, ${bCol}, 0.72)`);
      bandGrad.addColorStop(0.5, `rgba(${rCore}, ${gCore}, ${bCore}, 0.95)`);
      bandGrad.addColorStop(0.68, `rgba(${rCol}, ${gCol}, ${bCol}, 0.72)`);
      bandGrad.addColorStop(0.88, `rgba(${rCol}, ${gCol}, ${bCol}, 0.24)`);
      bandGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

      ctx.fillStyle = bandGrad;
      ctx.beginPath();
      ctx.ellipse(0, R * 0.04, diskSpan, R * 0.115, 0, 0, Math.PI * 2);
      ctx.fill();

      const filamentGrad = ctx.createLinearGradient(-diskSpan * 0.88, 0, diskSpan * 0.88, 0);
      filamentGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      filamentGrad.addColorStop(0.25, `rgba(${rCore}, ${gCore}, ${bCore}, 0.55)`);
      filamentGrad.addColorStop(0.5, 'rgba(245, 252, 255, 0.96)');
      filamentGrad.addColorStop(0.75, `rgba(${rCore}, ${gCore}, ${bCore}, 0.55)`);
      filamentGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

      ctx.fillStyle = filamentGrad;
      ctx.beginPath();
      ctx.ellipse(0, R * 0.035, diskSpan * 0.9, R * 0.032, 0, 0, Math.PI * 2);
      ctx.fill();

      for (let i = 0; i < disk.length; i++) {
        const p = disk[i];
        const rawPos = ((p.xNorm + 1 + simTime * p.speed) % 2) - 1;
        const edgeFade = Math.max(0, 1 - Math.abs(rawPos) * 1.04);
        if (edgeFade <= 0.01) continue;

        const px = rawPos * diskSpan;
        const bend =
          Math.abs(rawPos) > 0.36 ? Math.pow(Math.abs(rawPos) - 0.36, 2) * R * 0.14 : 0;
        const py = R * 0.035 + p.yOffset * R * 0.068 - bend;
        const streakLen = p.length * diskSpan * (0.65 + 0.5 * edgeFade);

        ctx.strokeStyle = `rgba(${rCore}, ${gCore}, ${bCore}, ${(
          p.alpha *
          edgeFade *
          0.78
        ).toFixed(3)})`;
        ctx.lineWidth = p.width * (minDim / 380);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(px - streakLen * 0.5, py);
        ctx.lineTo(px + streakLen * 0.5, py);
        ctx.stroke();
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
      className="nexus-panel relative flex h-full flex-col justify-between overflow-hidden rounded-xl px-4 py-5 sm:px-5 sm:py-6"
    >
      {/* Top visor telemetry bar */}
      <div className="flex items-center justify-between gap-3 text-[11px] font-mono-tabular text-slate-300">
        <span>
          <span className="text-slate-500">Power </span>
          <span className="text-cyan-300">
            {batteryLevel !== null ? `${batteryLevel}%` : 'AC'}
            {batteryCharging ? ' +' : ''}
          </span>
        </span>
        <span className="text-slate-500">·</span>
        <span className={isOnline ? 'text-cyan-300' : 'text-amber-300'}>
          {isOnline ? 'Link Ready' : 'Offline'}
        </span>
        <span className="text-slate-500">·</span>
        <span className={isError ? 'text-red-300' : 'text-amber-300'}>
          {meta.label}
        </span>
      </div>

      {/* Main Holographic Reticle & Visor Stage */}
      <div className="relative my-3 flex w-full items-center justify-center">
        {/* Outer Curved Cockpit Visor Frame & Concentric Calibration Rings */}
        <svg
          viewBox="0 0 400 240"
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-hidden="true"
        >
          {/* Left & Right Curved Visor Rails */}
          <path
            d="M 56 16 C 14 54 14 186 56 224"
            fill="none"
            stroke="var(--nexus-accent)"
            strokeOpacity="0.48"
            strokeWidth="1.4"
          />
          <path
            d="M 62 32 C 30 68 30 172 62 208"
            fill="none"
            stroke="var(--nexus-hud-amber)"
            strokeOpacity="0.55"
            strokeWidth="1"
            strokeDasharray="6 6"
          />
          <path
            d="M 344 16 C 386 54 386 186 344 224"
            fill="none"
            stroke="var(--nexus-accent)"
            strokeOpacity="0.48"
            strokeWidth="1.4"
          />
          <path
            d="M 338 32 C 370 68 370 172 338 208"
            fill="none"
            stroke="var(--nexus-hud-amber)"
            strokeOpacity="0.55"
            strokeWidth="1"
            strokeDasharray="6 6"
          />

          {/* Horizontal Calibration Crosshairs */}
          <line
            x1="44"
            y1="120"
            x2="114"
            y2="120"
            stroke="var(--nexus-accent)"
            strokeOpacity="0.28"
            strokeWidth="1"
          />
          <line
            x1="286"
            y1="120"
            x2="356"
            y2="120"
            stroke="var(--nexus-accent)"
            strokeOpacity="0.28"
            strokeWidth="1"
          />

          {/* Concentric Rotating Outer HUD Reticle */}
          <g transform="translate(200 120)">
            <g className="animate-nexus-ring-slow">
              <circle
                r="98"
                fill="none"
                stroke="var(--nexus-accent)"
                strokeOpacity="0.34"
                strokeWidth="1.2"
                strokeDasharray="18 8 4 8"
              />
              <circle
                r="90"
                fill="none"
                stroke="var(--nexus-hud-amber)"
                strokeOpacity="0.3"
                strokeWidth="1"
                strokeDasharray="3 12"
              />
            </g>
            <g className="animate-nexus-ring-reverse">
              <circle
                r="76"
                fill="none"
                stroke="var(--nexus-accent)"
                strokeOpacity="0.5"
                strokeWidth="1.5"
                strokeDasharray="34 14 10 14"
              />
            </g>
            {/* Cardinal Amber Reticle Locks */}
            <rect x="-2" y="-102" width="4" height="7" fill="var(--nexus-hud-amber)" opacity="0.85" />
            <rect x="-2" y="95" width="4" height="7" fill="var(--nexus-hud-amber)" opacity="0.85" />
            <rect x="-102" y="-2" width="7" height="4" fill="var(--nexus-hud-amber)" opacity="0.85" />
            <rect x="95" y="-2" width="7" height="4" fill="var(--nexus-hud-amber)" opacity="0.85" />
          </g>
        </svg>

        <div className="relative w-full max-w-[360px] aspect-[16/10] flex items-center justify-center">
          <canvas
            ref={canvasRef}
            className="h-full w-full"
            role="img"
            aria-label={`NEXUS Core in ${meta.label} state`}
          />
        </div>
      </div>

      {/* Signature Cockpit Horizon Beam */}
      <div className="hud-horizon-bar w-full rounded-sm" aria-hidden="true" />

      <div className="mt-3 text-center">
        <p
          className={`font-display text-lg font-semibold tracking-wide ${
            isError ? 'text-red-300' : 'text-slate-50'
          }`}
        >
          Core Mode: {meta.label}
        </p>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-300/85">
          {meta.description}
        </p>
      </div>

      {/* Segmented Mode Selector */}
      <div
        className="mt-4 grid grid-cols-5 gap-1 rounded-lg border border-cyan-400/25 bg-[#030712]/90 p-1"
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
              className={`min-h-[38px] rounded-md px-1.5 text-[11px] font-medium capitalize transition-colors whitespace-nowrap truncate ${
                active
                  ? item === 'error'
                    ? 'bg-red-500/25 text-red-200 border border-red-400/50'
                    : item === 'thinking'
                      ? 'bg-amber-500/25 text-amber-100 border border-amber-400/60'
                      : 'bg-cyan-500/20 text-cyan-100 border border-cyan-400/60'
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
