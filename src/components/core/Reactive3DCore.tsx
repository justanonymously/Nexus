import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { AssistantState } from '../../core/types';
import { getCurrentVoiceEnergy } from '../../modules/voice/voiceService';
import {
  resolveQualityProfile,
  type CoreRenderQuality,
} from './coreAppearanceSettings';
import {
  ALL_CORE_STATES,
  computeDynamicCoreParams,
  getCoreStateVisual,
} from './coreStateAdapter';
import type { CoreComponentProps } from './DefaultCore';
import { probeWebGLSupport } from './CoreRenderer';
import { createCoreLightingRig } from './effects/CoreLighting';
import { createOrbitalRings } from './effects/OrbitalRings';
import { createEnergyEffects } from './effects/EnergyEffects';
import { createParticleSystem } from './effects/ParticleSystem';

export interface Reactive3DCoreProps extends CoreComponentProps {
  quality?: CoreRenderQuality;
  onRenderError?: (reason: string) => void;
}

function detectSoftwareGlFromContext(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      const rendererName = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
      if (/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererName)) {
        return true;
      }
    }
    const baseName = String(gl.getParameter(gl.RENDERER) ?? '');
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(baseName);
  } catch {
    return false;
  }
}

function createHolographicPlatformTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;
    ctx.clearRect(0, 0, size, size);

    // Subtle radial energy gradient
    const bg = ctx.createRadialGradient(cx, cy, 12, cx, cy, size * 0.49);
    bg.addColorStop(0, 'rgba(255, 255, 255, 0.24)');
    bg.addColorStop(0.42, 'rgba(255, 255, 255, 0.08)');
    bg.addColorStop(0.78, 'rgba(255, 255, 255, 0.03)');
    bg.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);

    // Concentric precision radar circles
    const radii = [56, 108, 158, 202, 238];
    for (let i = 0; i < radii.length; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, radii[i], 0, Math.PI * 2);
      ctx.strokeStyle = i === 4 ? 'rgba(255, 255, 255, 0.58)' : 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = i === 4 ? 2.5 : i === 2 ? 1.5 : 1;
      if (i === 1 || i === 3) {
        ctx.setLineDash([8, 10]);
      } else {
        ctx.setLineDash([]);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Radial compass ticks
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const major = i % 6 === 0;
      const r0 = major ? 176 : 212;
      const r1 = 236;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.strokeStyle = major ? 'rgba(255, 255, 255, 0.65)' : 'rgba(255, 255, 255, 0.26)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.stroke();
    }

    // Subtle hexagonal center seal
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 - Math.PI / 6;
      const x = cx + Math.cos(a) * 68;
      const y = cy + Math.sin(a) * 68;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.58)');
    grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.2)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export const Reactive3DCore: React.FC<Reactive3DCoreProps> = ({
  state,
  density,
  orbShape = 'sphere',
  quality = 'auto',
  speedScale = 1,
  primaryColor: _primaryColor,
  assistantName = 'NEXUS',
  voiceLevel = 0,
  batteryLevel = null,
  batteryCharging = null,
  isOnline = true,
  reducedMotion = false,
  onRenderError,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<AssistantState>(state);
  const orbShapeRef = useRef<NonNullable<Reactive3DCoreProps['orbShape']>>(orbShape);
  const voiceRef = useRef<number>(voiceLevel);
  const speedRef = useRef<number>(speedScale);
  const reducedPropRef = useRef<boolean>(reducedMotion);
  const onErrorRef = useRef(onRenderError);

  stateRef.current = state;
  orbShapeRef.current = orbShape;
  voiceRef.current = voiceLevel;
  speedRef.current = speedScale;
  reducedPropRef.current = reducedMotion;
  onErrorRef.current = onRenderError;

  const [qualityLabel, setQualityLabel] = useState<'low' | 'balanced' | 'high'>('balanced');
  const visual = getCoreStateVisual(state);
  const isError = state === 'error';

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    let disposed = false;
    let rafId = 0;
    let fenceTimerId = 0;
    let contextLostTimerId = 0;
    let restoreAttempts = 0;
    let isVisible = true;
    let isDocVisible = !document.hidden;
    let contextLost = false;

    const disposables: Array<{ dispose: () => void }> = [];

    try {
      // Reuse cached single self-releasing probe instead of leaking a second live context
      const support = probeWebGLSupport();
      if (!support.available) {
        onErrorRef.current?.('WebGL is unavailable on this device.');
        return;
      }

      const isMobileViewport = window.innerWidth < 768;
      const initialProfile = resolveQualityProfile({
        requested: quality,
        isSoftwareGl: support.isSoftwareGl,
        isMobileViewport,
        density,
      });

      // Single WebGL context owned exclusively by Three.js (safe powerPreference on mobile/iframe)
      renderer = new THREE.WebGLRenderer({
        antialias: initialProfile.antialias && !isMobileViewport,
        alpha: true,
        powerPreference: support.isSoftwareGl || isMobileViewport ? 'default' : 'high-performance',
        stencil: false,
      });
      const gl = renderer.getContext();
      const isSoftwareGl = support.isSoftwareGl || detectSoftwareGlFromContext(gl);
      const profile = resolveQualityProfile({
        requested: quality,
        isSoftwareGl,
        isMobileViewport,
        density,
      });
      // Disable multi-pass transmission FBO on mobile viewports to avoid GPU context eviction
      const useSafeGlassTransmission = profile.useTransmission && !isMobileViewport && !isSoftwareGl;
      setQualityLabel(profile.tier);

      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, profile.maxPixelRatio));
      renderer.setClearColor(0x000000, 0);

      const canvas = renderer.domElement;
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.touchAction = 'pan-y';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `NEXUS 3D Reactive Core in ${getCoreStateVisual(stateRef.current).label} state`);
      container.innerHTML = '';
      container.appendChild(canvas);

      const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1);

      const scene = new THREE.Scene();

      const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 40);
      camera.position.set(0, 0.35, 5.45);
      camera.lookAt(0, -0.08, 0);

      const resize = () => {
        if (!renderer || disposed || contextLost) return;
        const rect = container.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, profile.maxPixelRatio));
        renderer.setSize(w, h, false);
      };
      resize();
      const ro = new ResizeObserver(resize);
      ro.observe(container);

      // Build modular rigs
      const lightingRig = createCoreLightingRig({
        scene,
        renderer,
        showVolumetricHalo: profile.showVolumetricHalo,
      });

      const coreRoot = new THREE.Group();
      coreRoot.position.set(0, 0.12, 0);
      scene.add(coreRoot);

      const orbitalRings = createOrbitalRings({
        ringSegments: profile.ringSegments,
        tickStudCount: profile.tickStudCount,
        showSecondaryArcs: profile.showSecondaryArcs,
        maxAnisotropy,
      });
      coreRoot.add(orbitalRings.group);

      const energyEffects = createEnergyEffects({
        sphereSegments: profile.sphereSegments,
      });
      coreRoot.add(energyEffects.group);

      const particleSystem = createParticleSystem({
        particleCount: profile.particleCount,
        ambientSparkCount: profile.ambientSparkCount,
      });
      coreRoot.add(particleSystem.group);

      // Outer reflective glass sphere (physical clearcoat; transmission on capable hardware GPUs)
      const glassGeo = new THREE.SphereGeometry(1.04, profile.sphereSegments, profile.sphereSegments);
      const glassMat = new THREE.MeshPhysicalMaterial({
        color: 0xe2f1ff,
        metalness: 0.04,
        roughness: 0.055,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        reflectivity: 0.95,
        ior: 1.48,
        envMapIntensity: 1.75,
        transparent: true,
        opacity: useSafeGlassTransmission ? 0.3 : 0.24,
        depthWrite: false,
        side: THREE.FrontSide,
        ...(useSafeGlassTransmission
          ? {
              transmission: 0.52,
              thickness: 0.45,
              attenuationColor: new THREE.Color('#2DD4BF'),
              attenuationDistance: 2.6,
            }
          : {}),
      });
      const glassSphere = new THREE.Mesh(glassGeo, glassMat);
      glassSphere.renderOrder = 5;
      coreRoot.add(glassSphere);
      disposables.push(glassGeo, glassMat);

      // Subtle inner specular rim glass layer for added optical refraction depth
      const innerRimGeo = new THREE.SphereGeometry(0.96, Math.max(24, profile.sphereSegments - 16), Math.max(24, profile.sphereSegments - 16));
      const innerRimMat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color('#2DD4BF') },
          uOpacity: { value: 0.28 },
        },
        vertexShader: `
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            vNormal = normalize(normalMatrix * normal);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewPos = mvPos.xyz;
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uOpacity;
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            vec3 viewDir = normalize(-vViewPos);
            float rim = pow(max(0.0, 1.0 - abs(dot(viewDir, vNormal))), 3.4);
            gl_FragColor = vec4(mix(uColor, vec3(1.0), 0.35), rim * uOpacity);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const innerRimMesh = new THREE.Mesh(innerRimGeo, innerRimMat);
      innerRimMesh.renderOrder = 6;
      coreRoot.add(innerRimMesh);
      disposables.push(innerRimGeo, innerRimMat);

      // Optional orbShape frame meshes (zero extra WebGL contexts; instant toggle)
      // 1) Ring shape: bold outer gyro torus + inner equator ring
      const ringFrameGroup = new THREE.Group();
      const outerGyroGeo = new THREE.TorusGeometry(1.34, 0.058, 16, 64);
      const outerGyroMat = new THREE.MeshStandardMaterial({
        color: 0x19e6d4,
        emissive: 0x19e6d4,
        emissiveIntensity: 0.75,
        metalness: 0.7,
        roughness: 0.22,
      });
      const outerGyroMesh = new THREE.Mesh(outerGyroGeo, outerGyroMat);
      ringFrameGroup.add(outerGyroMesh);
      const crossGyroGeo = new THREE.TorusGeometry(1.18, 0.026, 12, 64);
      const crossGyroMat = new THREE.MeshStandardMaterial({
        color: 0xff9f1c,
        emissive: 0xff9f1c,
        emissiveIntensity: 0.65,
        metalness: 0.65,
        roughness: 0.28,
      });
      const crossGyroMesh = new THREE.Mesh(crossGyroGeo, crossGyroMat);
      crossGyroMesh.rotation.x = Math.PI * 0.42;
      ringFrameGroup.add(crossGyroMesh);
      ringFrameGroup.visible = orbShapeRef.current === 'ring';
      coreRoot.add(ringFrameGroup);
      disposables.push(outerGyroGeo, outerGyroMat, crossGyroGeo, crossGyroMat);

      // 2) Hex shape: glowing hexagonal prism frame & secondary counter-rotating bezel
      const hexFrameGroup = new THREE.Group();
      const hexRingGeo = new THREE.TorusGeometry(1.36, 0.048, 8, 6);
      const hexRingMat = new THREE.MeshStandardMaterial({
        color: 0x19e6d4,
        emissive: 0x19e6d4,
        emissiveIntensity: 0.85,
        metalness: 0.78,
        roughness: 0.2,
      });
      const hexOuterMesh = new THREE.Mesh(hexRingGeo, hexRingMat);
      hexFrameGroup.add(hexOuterMesh);
      const hexInnerGeo = new THREE.TorusGeometry(1.16, 0.026, 8, 6);
      const hexInnerMat = new THREE.MeshStandardMaterial({
        color: 0xff9f1c,
        emissive: 0xff9f1c,
        emissiveIntensity: 0.7,
        metalness: 0.72,
        roughness: 0.26,
      });
      const hexInnerMesh = new THREE.Mesh(hexInnerGeo, hexInnerMat);
      hexInnerMesh.rotation.z = Math.PI / 6;
      hexFrameGroup.add(hexInnerMesh);
      const hexWireGeo = new THREE.IcosahedronGeometry(1.26, 0);
      const hexWireEdges = new THREE.EdgesGeometry(hexWireGeo);
      const hexWireMat = new THREE.LineBasicMaterial({
        color: 0x2dd4bf,
        transparent: true,
        opacity: 0.45,
      });
      const hexWireLines = new THREE.LineSegments(hexWireEdges, hexWireMat);
      hexFrameGroup.add(hexWireLines);
      hexFrameGroup.visible = orbShapeRef.current === 'hex';
      coreRoot.add(hexFrameGroup);
      disposables.push(hexRingGeo, hexRingMat, hexInnerGeo, hexInnerMat, hexWireGeo, hexWireEdges, hexWireMat);

      // 3) Pulse shape: 3 expanding translucent wave rings radiating from the core
      const pulseFrameGroup = new THREE.Group();
      const pulseRings: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }[] = [];
      for (let i = 0; i < 3; i++) {
        const pGeo = new THREE.RingGeometry(0.96, 1.04, 64);
        const pMat = new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? 0x19e6d4 : 0xff9f1c,
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const pMesh = new THREE.Mesh(pGeo, pMat);
        pulseFrameGroup.add(pMesh);
        pulseRings.push({ mesh: pMesh, mat: pMat });
        disposables.push(pGeo, pMat);
      }
      pulseFrameGroup.visible = orbShapeRef.current === 'pulse';
      coreRoot.add(pulseFrameGroup);

      // Floating holographic platform beneath the sphere
      const platformGroup = new THREE.Group();
      platformGroup.position.set(0, -1.58, 0);
      scene.add(platformGroup);

      const holoTex = createHolographicPlatformTexture();
      holoTex.anisotropy = maxAnisotropy;
      const shadowTex = createContactShadowTexture();
      disposables.push(holoTex, shadowTex);

      const discGeo = new THREE.CircleGeometry(1.48, 64);
      const discMat = new THREE.MeshBasicMaterial({
        map: holoTex,
        color: 0x2dd4bf,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const discMesh = new THREE.Mesh(discGeo, discMat);
      discMesh.rotation.x = -Math.PI / 2;
      platformGroup.add(discMesh);
      disposables.push(discGeo, discMat);

      // Solid anodized metallic pedestal bevel rim grounding the holographic emitter
      const pedestalRingGeo = new THREE.TorusGeometry(1.36, 0.032, 14, 72);
      const pedestalRingMat = new THREE.MeshStandardMaterial({
        color: 0x252d3a,
        metalness: 0.92,
        roughness: 0.28,
        envMapIntensity: 1.4,
      });
      const pedestalRing = new THREE.Mesh(pedestalRingGeo, pedestalRingMat);
      pedestalRing.rotation.x = Math.PI / 2;
      pedestalRing.position.y = -0.04;
      platformGroup.add(pedestalRing);
      disposables.push(pedestalRingGeo, pedestalRingMat);

      const shadowGeo = new THREE.PlaneGeometry(3.2, 3.2);
      const shadowMat = new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      });
      const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
      shadowPlane.rotation.x = -Math.PI / 2;
      shadowPlane.position.y = -0.08;
      platformGroup.add(shadowPlane);
      disposables.push(shadowGeo, shadowMat);

      if (profile.showPlatformShimmer) {
        const ringPulseGeo = new THREE.RingGeometry(1.22, 1.32, 64);
        const ringPulseMat = new THREE.MeshBasicMaterial({
          color: 0x2dd4bf,
          transparent: true,
          opacity: 0.35,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const ringPulse = new THREE.Mesh(ringPulseGeo, ringPulseMat);
        ringPulse.rotation.x = -Math.PI / 2;
        ringPulse.position.y = 0.015;
        platformGroup.add(ringPulse);
        disposables.push(ringPulseGeo, ringPulseMat);
      }

      // Pointer parallax target (pre-allocated scalars; zero GC per frame)
      let targetTiltX = 0;
      let targetTiltY = 0;
      let curTiltX = 0;
      let curTiltY = 0;

      const onPointerMove = (e: PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
        targetTiltY = Math.max(-1, Math.min(1, nx)) * 0.28;
        targetTiltX = Math.max(-1, Math.min(1, ny)) * 0.16;
      };
      const onPointerLeave = () => {
        targetTiltX = 0;
        targetTiltY = 0;
      };
      canvas.addEventListener('pointermove', onPointerMove, { passive: true });
      canvas.addEventListener('pointerleave', onPointerLeave, { passive: true });

      // Visibility & IntersectionObserver pause to guarantee zero background GPU load
      const handleVisibilityChange = () => {
        isDocVisible = !document.hidden;
        if (isDocVisible && isVisible && !disposed && !contextLost) {
          lastTime = performance.now();
          scheduleNext();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);

      const io = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          isVisible = entry ? entry.isIntersecting : true;
          if (isVisible && isDocVisible && !disposed && !contextLost) {
            lastTime = performance.now();
            scheduleNext();
          }
        },
        { threshold: 0.05 }
      );
      io.observe(container);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
        contextLost = true;
        cancelAnimationFrame(rafId);
        window.clearTimeout(fenceTimerId);
        window.clearTimeout(contextLostTimerId);
        restoreAttempts += 1;
        // Allow transient mobile GPU resets to recover automatically before falling back
        if (restoreAttempts > 2) {
          onErrorRef.current?.('WebGL rendering context lost.');
          return;
        }
        contextLostTimerId = window.setTimeout(() => {
          if (!disposed && contextLost) {
            onErrorRef.current?.('WebGL rendering context lost.');
          }
        }, 1800);
      };
      const handleContextRestored = () => {
        if (disposed) return;
        window.clearTimeout(contextLostTimerId);
        contextLost = false;
        scheduled = false;
        lastTime = performance.now();
        resize();
        if (isVisible && isDocVisible) {
          renderFrame(performance.now());
        }
      };
      canvas.addEventListener('webglcontextlost', handleContextLost, false);
      canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

      // Pre-allocated Color objects to avoid GC allocations inside the render loop
      const curPrimary = new THREE.Color('#2DD4BF');
      const curSecondary = new THREE.Color('#94A3B8');
      const curAccent = new THREE.Color('#38BDF8');
      const tgtPrimary = new THREE.Color('#2DD4BF');
      const tgtSecondary = new THREE.Color('#94A3B8');
      const tgtAccent = new THREE.Color('#38BDF8');

      let lastTime = performance.now();
      let elapsed = 0;
      let curVoice = 0;
      let scheduled = false;

      // Software-GL pacing helper using WebGL2 fence sync + 80ms cap
      const afterDraw = (cb: () => void) => {
        const gl2 = gl as WebGL2RenderingContext;
        if (typeof gl2.fenceSync === 'function' && gl2.SYNC_GPU_COMMANDS_COMPLETE) {
          const sync = gl2.fenceSync(gl2.SYNC_GPU_COMMANDS_COMPLETE, 0);
          if (sync) {
            gl2.flush();
            const start = performance.now();
            const poll = () => {
              if (disposed || contextLost) {
                gl2.deleteSync(sync);
                return;
              }
              const status = gl2.clientWaitSync(sync, 0, 0);
              if (status === gl2.TIMEOUT_EXPIRED && performance.now() - start < 80) {
                fenceTimerId = window.setTimeout(poll, 8);
              } else {
                gl2.deleteSync(sync);
                cb();
              }
            };
            fenceTimerId = window.setTimeout(poll, 8);
            return;
          }
        }
        fenceTimerId = window.setTimeout(cb, 32);
      };

      const scheduleNext = () => {
        if (disposed || contextLost || scheduled || !isVisible || !isDocVisible) return;
        scheduled = true;
        if (isSoftwareGl) {
          afterDraw(() => {
            scheduled = false;
            if (!disposed && !contextLost && isVisible && isDocVisible) {
              rafId = requestAnimationFrame(renderFrame);
            }
          });
        } else {
          rafId = requestAnimationFrame((now) => {
            scheduled = false;
            renderFrame(now);
          });
        }
      };

      const renderFrame = (now: number) => {
        if (disposed || contextLost || !renderer) return;

        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;

        const reduced =
          reducedPropRef.current ||
          document.documentElement.classList.contains('reduced-motion') ||
          Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

        const activeState = stateRef.current;
        const targetVisual = getCoreStateVisual(activeState);

        // Reuse real NEXUS voice/speech energy signal (zero duplicate mic capture)
        const liveAudio = Math.max(getCurrentVoiceEnergy(), voiceRef.current);
        const subtleStateBreath =
          !reduced && activeState === 'speaking'
            ? Math.max(0.18, 0.35 + 0.2 * Math.sin(now * 0.011) + 0.12 * Math.sin(now * 0.02))
            : !reduced && activeState === 'listening'
              ? 0.16 + 0.1 * Math.sin(now * 0.0065)
              : 0;
        const targetVoice = Math.min(1, Math.max(liveAudio, subtleStateBreath));
        curVoice += (targetVoice - curVoice) * (reduced ? 1 : Math.min(1, dt * 12));

        const dyn = computeDynamicCoreParams(activeState, {
          voiceLevel: curVoice,
          reducedMotion: reduced,
          speedScale: speedRef.current,
          elapsedSeconds: elapsed,
        });

        elapsed += dt * (reduced ? 0.12 : 1);

        const lerpAlpha = reduced ? 1 : Math.min(1, dt * 5.2);
        tgtPrimary.set(targetVisual.primaryHex);
        tgtSecondary.set(targetVisual.secondaryHex);
        tgtAccent.set(targetVisual.accentHex);

        curPrimary.lerp(tgtPrimary, lerpAlpha);
        curSecondary.lerp(tgtSecondary, lerpAlpha);
        curAccent.lerp(tgtAccent, lerpAlpha);

        // Gentle floating levitation & pointer parallax
        curTiltX += (targetTiltX - curTiltX) * Math.min(1, dt * 6);
        curTiltY += (targetTiltY - curTiltY) * Math.min(1, dt * 6);

        coreRoot.position.y = 0.12 + (reduced ? 0 : Math.sin(elapsed * 1.15) * 0.055);
        coreRoot.rotation.x = curTiltX;
        coreRoot.rotation.y = curTiltY;
        coreRoot.scale.setScalar(dyn.scalePulse);

        // Update modular subsystems
        lightingRig.update({
          primaryColor: curPrimary,
          secondaryColor: curSecondary,
          energyIntensity: dyn.energyIntensity,
          haloOpacity: dyn.haloOpacity,
          elapsed,
        });

        orbitalRings.update({
          dt,
          elapsed,
          ringSpeed: dyn.ringSpeed,
          primaryColor: curPrimary,
          secondaryColor: curSecondary,
          accentColor: curAccent,
          progressArcOpacity: targetVisual.progressArcOpacity,
          energyIntensity: dyn.energyIntensity,
        });

        energyEffects.update({
          dt,
          elapsed,
          coreSpinSpeed: dyn.coreSpinSpeed,
          energyIntensity: dyn.energyIntensity,
          plasmaTurbulence: dyn.plasmaTurbulence,
          voiceEnergy: dyn.effectiveVoiceEnergy,
          primaryColor: curPrimary,
          secondaryColor: curSecondary,
        });

        particleSystem.update({
          dt,
          elapsed,
          particleSpeed: dyn.particleSpeed,
          voiceEnergy: dyn.effectiveVoiceEnergy,
          energyIntensity: dyn.energyIntensity,
          primaryColor: curPrimary,
          secondaryColor: curSecondary,
        });

        // Update optional orbShape frames dynamically with zero GPU reallocation
        const activeShape = orbShapeRef.current;
        ringFrameGroup.visible = activeShape === 'ring';
        hexFrameGroup.visible = activeShape === 'hex';
        pulseFrameGroup.visible = activeShape === 'pulse';

        if (activeShape === 'ring') {
          outerGyroMesh.rotation.z += dt * (reduced ? 0.05 : 0.72 * Math.max(0.35, speedRef.current));
          crossGyroMesh.rotation.y += dt * (reduced ? 0.05 : -0.95 * Math.max(0.35, speedRef.current));
          outerGyroMat.emissive.copy(curPrimary);
          outerGyroMat.color.copy(curPrimary);
          crossGyroMat.emissive.copy(curAccent);
          crossGyroMat.color.copy(curAccent);
          glassSphere.scale.set(1.06, 0.74, 1.06);
          innerRimMesh.scale.set(1.06, 0.74, 1.06);
        } else if (activeShape === 'hex') {
          hexOuterMesh.rotation.z += dt * (reduced ? 0.04 : 0.35 * Math.max(0.35, speedRef.current));
          hexInnerMesh.rotation.z += dt * (reduced ? 0.04 : -0.52 * Math.max(0.35, speedRef.current));
          hexWireLines.rotation.y += dt * (reduced ? 0.04 : 0.42 * Math.max(0.35, speedRef.current));
          hexWireLines.rotation.x += dt * (reduced ? 0.02 : 0.22 * Math.max(0.35, speedRef.current));
          hexRingMat.emissive.copy(curPrimary);
          hexRingMat.color.copy(curPrimary);
          hexInnerMat.emissive.copy(curAccent);
          hexInnerMat.color.copy(curAccent);
          hexWireMat.color.copy(curPrimary);
          glassSphere.scale.set(0.92, 0.92, 0.92);
          innerRimMesh.scale.set(0.92, 0.92, 0.92);
        } else if (activeShape === 'pulse') {
          for (let i = 0; i < pulseRings.length; i++) {
            const wavePhase = (elapsed * 0.55 * Math.max(0.4, speedRef.current) + i / pulseRings.length) % 1;
            const waveScale = 0.85 + wavePhase * (0.95 + dyn.effectiveVoiceEnergy * 0.25);
            pulseRings[i].mesh.scale.setScalar(waveScale);
            pulseRings[i].mat.color.copy(i % 2 === 0 ? curPrimary : curAccent);
            pulseRings[i].mat.opacity = Math.max(0, (1 - wavePhase) * (0.62 + dyn.effectiveVoiceEnergy * 0.3));
          }
          const beat = 1 + Math.sin(elapsed * 4.2 * Math.max(0.4, speedRef.current)) * (0.04 + dyn.effectiveVoiceEnergy * 0.06);
          glassSphere.scale.setScalar(beat);
          innerRimMesh.scale.setScalar(beat);
        } else {
          glassSphere.scale.setScalar(1);
          innerRimMesh.scale.setScalar(1);
        }

        // Subtle glass & inner rim tint synchronized with state
        innerRimMat.uniforms.uColor.value.copy(curPrimary);
        innerRimMat.uniforms.uOpacity.value = Math.min(0.5, 0.18 + dyn.energyIntensity * 0.18);
        if (useSafeGlassTransmission) {
          glassMat.attenuationColor.copy(curPrimary);
        }

        // Rotate holographic platform projection ring calmly
        discMesh.rotation.z += dt * (reduced ? 0.02 : 0.18 * Math.max(0.25, dyn.ringSpeed));
        discMat.color.copy(curPrimary);
        discMat.opacity = activeState === 'offline' ? 0.28 : 0.56 + dyn.haloOpacity * 0.48;

        renderer.render(scene, camera);
        scheduleNext();
      };

      // Draw initial frame synchronously, then start paced loop
      renderFrame(performance.now());

      return () => {
        disposed = true;
        cancelAnimationFrame(rafId);
        window.clearTimeout(fenceTimerId);
        window.clearTimeout(contextLostTimerId);
        ro.disconnect();
        io.disconnect();
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('webglcontextlost', handleContextLost);
        canvas.removeEventListener('webglcontextrestored', handleContextRestored);
        lightingRig.dispose();
        orbitalRings.dispose();
        energyEffects.dispose();
        particleSystem.dispose();
        for (const item of disposables) {
          item.dispose();
        }
        try {
          renderer?.dispose();
          renderer?.forceContextLoss();
        } catch {
          // Ignore teardown errors
        }
        renderer = null;
        container.innerHTML = '';
      };
    } catch (err) {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.clearTimeout(fenceTimerId);
      window.clearTimeout(contextLostTimerId);
      for (const item of disposables) {
        try {
          item.dispose();
        } catch {
          // Ignore disposal errors during failed initialization
        }
      }
      try {
        renderer?.dispose();
        renderer?.forceContextLoss();
      } catch {
        // Ignore teardown errors
      }
      container.innerHTML = '';
      onErrorRef.current?.(err instanceof Error ? err.message : 'Unable to initialize 3D Core.');
    }
  }, [density, quality]);

  return (
    <section
      aria-label="NEXUS Reactive 3D Core"
      className="relative flex w-full flex-col items-center overflow-hidden rounded-[24px] border border-white/[0.1] bg-[radial-gradient(circle_at_50%_42%,rgba(19,29,44,0.92)_0%,rgba(8,12,18,0.97)_68%,rgba(5,8,12,0.99)_100%)] px-4 py-5 shadow-[0_24px_60px_rgba(0,0,0,0.55)] sm:px-6 sm:py-6"
    >
      {/* Top read-only telemetry bar (NO backdrop-blur over WebGL) */}
      <div className="flex w-full items-center justify-between gap-3 font-mono text-[11px] text-[#8995A3]">
        <span className="whitespace-nowrap">
          PWR{' '}
          <span className="font-semibold text-white">
            {batteryLevel !== null ? `${batteryLevel}%` : 'AC'}
            {batteryCharging ? '+' : ''}
          </span>
        </span>
        <span className="flex items-center gap-2 whitespace-nowrap">
          <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-slate-300">
            3D · {qualityLabel}
            {orbShape !== 'sphere' ? ` · ${orbShape}` : ''}
          </span>
          <span className={isOnline ? 'text-[#19E6D4]' : 'text-[#FF9F1C]'}>
            {isOnline ? 'LINK OK' : 'LOCAL'}
          </span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className={`font-semibold uppercase tracking-wider ${visual.badgeClass}`}>
            {visual.label}
          </span>
        </span>
      </div>

      {/* Dedicated isolated WebGL canvas host */}
      <div
        ref={hostRef}
        className="relative my-2 aspect-square w-full max-w-[300px] sm:max-w-[340px]"
      />

      {/* State caption */}
      <div className="text-center">
        <p
          className={`font-display text-lg font-semibold tracking-tight ${
            isError ? 'text-rose-300' : 'text-white'
          }`}
        >
          {assistantName || 'NEXUS'} · {visual.label}
        </p>
        <p className="mt-0.5 max-w-xs text-xs leading-relaxed text-[#8995A3]">
          {visual.description}
        </p>
      </div>

      {/* Read-only 8-state live status indicator bar (exclusively driven by real core execution state) */}
      <div
        className="mt-4 grid w-full grid-cols-4 gap-1 rounded-2xl border border-white/[0.08] bg-black/35 p-1"
        role="status"
        aria-live="polite"
        aria-label={`Core live status: ${visual.label}`}
      >
        {ALL_CORE_STATES.map((item) => {
          const active = state === item;
          const itemVisual = getCoreStateVisual(item);
          return (
            <div
              key={item}
              aria-current={active ? 'true' : undefined}
              className={`flex min-h-[30px] items-center justify-center gap-1.5 rounded-xl px-1 text-[10px] font-medium capitalize transition-colors ${
                active
                  ? 'border border-white/20 bg-white/[0.08] text-white'
                  : 'border border-transparent text-[#6B7785]'
              }`}
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: active ? itemVisual.dotColor : 'rgba(148,163,184,0.28)',
                  boxShadow: active ? `0 0 8px ${itemVisual.dotColor}` : 'none',
                }}
              />
              <span>{item}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export default Reactive3DCore;
