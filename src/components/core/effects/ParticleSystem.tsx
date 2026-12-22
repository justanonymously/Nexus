import * as THREE from 'three';

export interface ParticleSystemHandle {
  group: THREE.Group;
  dispose: () => void;
  update: (params: {
    dt: number;
    elapsed: number;
    particleSpeed: number;
    voiceEnergy: number;
    energyIntensity: number;
    primaryColor: THREE.Color;
    secondaryColor: THREE.Color;
  }) => void;
}

function createSoftGlowSprite(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.28, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.62, 'rgba(255, 255, 255, 0.22)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function seededRand(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function createParticleSystem(options: {
  particleCount: number;
  ambientSparkCount: number;
}): ParticleSystemHandle {
  const { particleCount, ambientSparkCount } = options;
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const spriteTex = createSoftGlowSprite();
  disposables.push(spriteTex);

  // Layer 1: Inner swirling orbital energy dust inside the glass chamber
  const innerPos = new Float32Array(particleCount * 3);
  for (let i = 0; i < particleCount; i++) {
    const u = seededRand(i * 3 + 1);
    const v = seededRand(i * 3 + 2);
    const w = seededRand(i * 3 + 3);
    const theta = u * Math.PI * 2;
    const phi = Math.acos(2 * v - 1);
    const radius = 0.44 + w * 0.56;
    innerPos[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
    innerPos[i * 3 + 1] = radius * Math.cos(phi);
    innerPos[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
  }

  const innerGeo = new THREE.BufferGeometry();
  innerGeo.setAttribute('position', new THREE.BufferAttribute(innerPos, 3));
  const innerMat = new THREE.PointsMaterial({
    size: 0.055,
    map: spriteTex,
    color: 0x2dd4bf,
    transparent: true,
    opacity: 0.78,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const innerPoints = new THREE.Points(innerGeo, innerMat);
  innerPoints.renderOrder = 3;
  group.add(innerPoints);
  disposables.push(innerGeo, innerMat);

  // Layer 2: Outer ambient floating field particles orbiting above the holographic platform
  const outerPos = new Float32Array(ambientSparkCount * 3);
  for (let i = 0; i < ambientSparkCount; i++) {
    const u = seededRand(i * 5 + 101);
    const v = seededRand(i * 5 + 202);
    const w = seededRand(i * 5 + 303);
    const theta = u * Math.PI * 2;
    const radius = 1.18 + v * 1.18;
    const height = (w - 0.5) * 2.4;
    outerPos[i * 3] = Math.cos(theta) * radius;
    outerPos[i * 3 + 1] = height;
    outerPos[i * 3 + 2] = Math.sin(theta) * radius;
  }

  const outerGeo = new THREE.BufferGeometry();
  outerGeo.setAttribute('position', new THREE.BufferAttribute(outerPos, 3));
  const outerMat = new THREE.PointsMaterial({
    size: 0.048,
    map: spriteTex,
    color: 0x93c5fd,
    transparent: true,
    opacity: 0.52,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const outerPoints = new THREE.Points(outerGeo, outerMat);
  outerPoints.renderOrder = 2;
  group.add(outerPoints);
  disposables.push(outerGeo, outerMat);

  return {
    group,
    update: ({ dt, elapsed, particleSpeed, voiceEnergy, energyIntensity, primaryColor, secondaryColor }) => {
      innerPoints.rotation.y += dt * 0.42 * particleSpeed;
      innerPoints.rotation.x += dt * 0.12 * particleSpeed;
      const breathScale = 1 + Math.sin(elapsed * 1.6) * 0.03 + voiceEnergy * 0.14;
      innerPoints.scale.setScalar(breathScale);

      outerPoints.rotation.y -= dt * 0.18 * particleSpeed;
      outerPoints.position.y = Math.sin(elapsed * 0.85) * 0.06;

      innerMat.color.copy(primaryColor);
      innerMat.opacity = Math.min(0.95, 0.36 + energyIntensity * 0.34 + voiceEnergy * 0.25);
      innerMat.size = 0.048 + voiceEnergy * 0.022;

      outerMat.color.copy(secondaryColor);
      outerMat.opacity = Math.min(0.75, 0.22 + energyIntensity * 0.22 + voiceEnergy * 0.15);
    },
    dispose: () => {
      for (const item of disposables) {
        item.dispose();
      }
    },
  };
}
