import React, { useEffect, useRef } from 'react';
import type { AssistantState, NexusSettings } from '../core/types';

interface NexusCoreOrbProps {
  state: AssistantState;
  density: NexusSettings['coreDensity'];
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
    label: 'Idle',
    description: 'Event horizon nominal · All 6 NEXUS stages active',
    speed: 0.45,
    turbulence: 0.35,
    pulseAmp: 0.04,
    rgb: [56, 189, 248],
    coreRgb: [190, 238, 255],
  },
  listening: {
    label: 'Listening',
    description: 'Microphone active · Capturing Push-to-Talk speech input',
    speed: 0.95,
    turbulence: 0.62,
    pulseAmp: 0.14,
    rgb: [34, 211, 238],
    coreRgb: [224, 251, 255],
  },
  thinking: {
    label: 'Thinking',
    description: 'Streaming response via server-proxied Google Gemini API',
    speed: 1.85,
    turbulence: 0.95,
    pulseAmp: 0.08,
    rgb: [96, 165, 250],
    coreRgb: [219, 234, 254],
  },
  speaking: {
    label: 'Speaking',
    description: 'Voice output active · Speaking response aloud via Gemini Male TTS',
    speed: 1.15,
    turbulence: 0.72,
    pulseAmp: 0.22,
    rgb: [56, 189, 248],
    coreRgb: [240, 249, 255],
  },
  error: {
    label: 'Error',
    description: 'Fault alert · Inspect error banner or Developer Console',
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
  xNorm: number; // -1 to 1 along disk width
  yOffset: number; // spread perpendicular to disk plane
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

    // Smoothly interpolated visual parameters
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
      const R = minDim * 0.215 * pulse; // Event horizon radius
      const tilt = -0.26; // ~ -15 degrees diagonal Gargantua accretion plane

      const rCol = Math.round(curRgb[0]);
      const gCol = Math.round(curRgb[1]);
      const bCol = Math.round(curRgb[2]);

      const rCore = Math.round(curCoreRgb[0]);
      const gCore = Math.round(curCoreRgb[1]);
      const bCore = Math.round(curCoreRgb[2]);

      // 1. Deep void clear
      ctx.clearRect(0, 0, w, h);
      const bgGrad = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, minDim * 0.68);
      bgGrad.addColorStop(0, `rgba(${rCol}, ${gCol}, ${bCol}, 0.20)`);
      bgGrad.addColorStop(0.5, `rgba(${Math.round(rCol * 0.35)}, ${Math.round(gCol * 0.45)}, ${Math.round(bCol * 0.7)}, 0.09)`);
      bgGrad.addColorStop(1, 'rgba(2, 4, 10, 0)');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // 2. Gravitational lensing halo base glow (outer soft aura)
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const haloAura = ctx.createRadialGradient(cx, cy, R * 0.96, cx, cy, R * 1.92);
      haloAura.addColorStop(0, `rgba(${rCore}, ${gCore}, ${bCore}, 0.42)`);
      haloAura.addColorStop(0.28, `rgba(${rCol}, ${gCol}, ${bCol}, 0.28)`);
      haloAura.addColorStop(0.68, `rgba(${Math.round(rCol * 0.45)}, ${Math.round(gCol * 0.65)}, ${bCol}, 0.08)`);
      haloAura.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = haloAura;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.92, 0, Math.PI * 2);
      ctx.fill();

      // 3. Swirling lensing filaments around top & bottom arcs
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

      // 4. Back/far side of accretion disk + lensing flare shoulders
      const diskSpan = w * 0.49;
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

      // 5. Event Horizon (pure black shadow sphere + razor-sharp photon ring)
      ctx.save();
      ctx.translate(cx, cy);
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      ctx.fillStyle = '#020409';
      ctx.fill();

      // Subtle inner rim glow (photon ring)
      ctx.strokeStyle = `rgba(${rCore}, ${gCore}, ${bCore}, 0.85)`;
      ctx.lineWidth = Math.max(1.2, minDim * 0.0042);
      ctx.shadowColor = `rgba(${rCol}, ${gCol}, ${bCol}, 0.9)`;
      ctx.shadowBlur = minDim * 0.032;
      ctx.beginPath();
      ctx.arc(0, 0, R * 1.005, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // 6. Front relativistic accretion disk slicing cleanly across the black hole!
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tilt);
      ctx.globalCompositeOperation = 'lighter';

      // Main luminous plasma band across the front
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

      // Razor bright white-cyan equatorial filament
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

      // Streaming plasma streaks moving from left to right along the front plane
      for (let i = 0; i < disk.length; i++) {
        const p = disk[i];
        // Continuous horizontal wrap -1 -> +1
        const rawPos = ((p.xNorm + 1 + simTime * p.speed) % 2) - 1;
        const edgeFade = Math.max(0, 1 - Math.abs(rawPos) * 1.04);
        if (edgeFade <= 0.01) continue;

        const px = rawPos * diskSpan;
        // Slight gravitational upward bend near the outer shoulders
        const bend = Math.abs(rawPos) > 0.36 ? Math.pow(Math.abs(rawPos) - 0.36, 2) * R * 0.14 : 0;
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
      className="nexus-panel relative flex h-full flex-col items-center justify-between overflow-hidden rounded-2xl bg-[#02040A]/95 px-4 py-6 sm:px-5 sm:py-7"
    >
      <div className="relative w-full max-w-[380px] aspect-[16/11] flex items-center justify-center">
        <canvas
          ref={canvasRef}
          className="h-full w-full"
          role="img"
          aria-label={`NEXUS Event Horizon Core in ${meta.label} state`}
        />
      </div>

      <div className="mt-2 text-center max-w-md">
        <p
          className={`font-display text-lg font-semibold tracking-wide ${
            isError ? 'text-red-300' : 'text-slate-100'
          }`}
        >
          Core State: {meta.label}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">
          {meta.description}
        </p>
      </div>

      <div
        className="mt-4 flex flex-wrap items-center justify-center gap-1.5 rounded-xl border border-slate-800/80 bg-[#050A14]/85 p-1"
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
              className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? item === 'error'
                    ? 'bg-red-500/20 text-red-200 border border-red-400/40'
                    : 'bg-sky-500/20 text-sky-100 border border-sky-400/40'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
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
