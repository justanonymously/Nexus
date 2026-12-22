import * as THREE from 'three';

export interface EnergyEffectsSystem {
  group: THREE.Group;
  dispose: () => void;
  update: (params: {
    dt: number;
    elapsed: number;
    coreSpinSpeed: number;
    energyIntensity: number;
    plasmaTurbulence: number;
    voiceEnergy: number;
    primaryColor: THREE.Color;
    secondaryColor: THREE.Color;
  }) => void;
}

function buildNexusEmblemGroup(
  emblemMat: THREE.MeshStandardMaterial,
  edgeGlowMat: THREE.MeshBasicMaterial,
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const emblemGroup = new THREE.Group();

  // Outer hexagonal chassis frame
  const hexShape = new THREE.Shape();
  const rOuter = 0.34;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 6;
    const x = Math.cos(a) * rOuter;
    const y = Math.sin(a) * rOuter;
    if (i === 0) hexShape.moveTo(x, y);
    else hexShape.lineTo(x, y);
  }
  hexShape.closePath();

  const hole = new THREE.Path();
  const rInner = 0.285;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 6;
    const x = Math.cos(a) * rInner;
    const y = Math.sin(a) * rInner;
    if (i === 0) hole.moveTo(x, y);
    else hole.lineTo(x, y);
  }
  hole.closePath();
  hexShape.holes.push(hole);

  const hexGeo = new THREE.ExtrudeGeometry(hexShape, {
    depth: 0.036,
    bevelEnabled: true,
    bevelSegments: 2,
    bevelSize: 0.006,
    bevelThickness: 0.006,
  });
  hexGeo.center();
  const hexMesh = new THREE.Mesh(hexGeo, emblemMat);
  emblemGroup.add(hexMesh);
  disposables.push(hexGeo);

  // Stylized geometric "N" glyph inside the hex frame
  const nShape = new THREE.Shape();
  nShape.moveTo(-0.145, -0.155);
  nShape.lineTo(-0.08, -0.155);
  nShape.lineTo(-0.08, 0.045);
  nShape.lineTo(0.082, -0.155);
  nShape.lineTo(0.145, -0.155);
  nShape.lineTo(0.145, 0.155);
  nShape.lineTo(0.08, 0.155);
  nShape.lineTo(0.08, -0.045);
  nShape.lineTo(-0.082, 0.155);
  nShape.lineTo(-0.145, 0.155);
  nShape.closePath();

  const nGeo = new THREE.ExtrudeGeometry(nShape, {
    depth: 0.028,
    bevelEnabled: true,
    bevelSegments: 2,
    bevelSize: 0.004,
    bevelThickness: 0.004,
  });
  nGeo.center();
  const nMesh = new THREE.Mesh(nGeo, edgeGlowMat);
  emblemGroup.add(nMesh);
  disposables.push(nGeo);

  return emblemGroup;
}

export function createEnergyEffects(options: { sphereSegments: number }): EnergyEffectsSystem {
  const { sphereSegments } = options;
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // Dark metallic internal skeleton material
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x1e2530,
    metalness: 0.94,
    roughness: 0.28,
    envMapIntensity: 1.4,
  });
  const satinFrameMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    metalness: 0.92,
    roughness: 0.22,
    envMapIntensity: 1.6,
  });
  const emblemGlowMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.95,
  });
  disposables.push(darkMetalMat, satinFrameMat, emblemGlowMat);

  // 1. Dark metallic geodesic internal lattice cage
  const cageGroup = new THREE.Group();
  const icoBaseGeo = new THREE.IcosahedronGeometry(0.66, 1);
  const wireEdgesGeo = new THREE.EdgesGeometry(icoBaseGeo);
  const wireMat = new THREE.LineBasicMaterial({
    color: 0x94a3b8,
    transparent: true,
    opacity: 0.42,
  });
  const latticeLines = new THREE.LineSegments(wireEdgesGeo, wireMat);
  cageGroup.add(latticeLines);
  disposables.push(icoBaseGeo, wireEdgesGeo, wireMat);

  // Solid dark faceted core collar segments around the equator
  const collarGeo = new THREE.TorusGeometry(0.68, 0.036, 12, 6);
  const collarMesh = new THREE.Mesh(collarGeo, darkMetalMat);
  collarMesh.rotation.x = Math.PI / 2;
  cageGroup.add(collarMesh);
  disposables.push(collarGeo);

  // 6 armored structural fins flanking the internal core chamber
  const finGeo = new THREE.BoxGeometry(0.045, 0.42, 0.14);
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    const fin = new THREE.Mesh(finGeo, darkMetalMat);
    fin.position.set(Math.cos(angle) * 0.62, Math.sin(angle) * 0.12, Math.sin(angle) * 0.62);
    fin.rotation.y = -angle;
    fin.rotation.z = 0.24;
    cageGroup.add(fin);
  }
  disposables.push(finGeo);

  group.add(cageGroup);

  // 2. Internal rotating turbine ring (gives unmistakable mechanical depth inside glass)
  const turbineGroup = new THREE.Group();
  const bladeGeo = new THREE.BoxGeometry(0.18, 0.024, 0.08);
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const blade = new THREE.Mesh(bladeGeo, satinFrameMat);
    blade.position.set(Math.cos(angle) * 0.48, Math.sin(angle) * 0.48, 0);
    blade.rotation.z = angle + 0.55;
    blade.rotation.x = 0.45;
    turbineGroup.add(blade);
  }
  turbineGroup.rotation.x = Math.PI / 2.2;
  group.add(turbineGroup);
  disposables.push(bladeGeo);

  // 3. Organic internal plasma/energy shader sphere
  const plasmaGeo = new THREE.SphereGeometry(0.56, Math.max(28, sphereSegments - 8), Math.max(28, sphereSegments - 8));
  const plasmaMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0.9 },
      uTurbulence: { value: 0.4 },
      uVoice: { value: 0 },
      uColorPrimary: { value: new THREE.Color('#2DD4BF') },
      uColorSecondary: { value: new THREE.Color('#38BDF8') },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uTurbulence;
      uniform float uVoice;
      varying vec3 vNormal;
      varying vec3 vPos;
      varying vec3 vViewPos;

      void main() {
        vec3 p = position;
        float disp =
          sin(p.x * 6.0 + uTime * 2.1) *
          cos(p.y * 5.8 - uTime * 1.7) *
          sin(p.z * 6.2 + uTime * 1.4);
        float ripple = sin(length(p.xy) * 14.0 - uTime * 4.2) * uVoice * 0.04;
        p += normal * (disp * 0.028 * uTurbulence + ripple);

        vPos = p;
        vNormal = normalize(normalMatrix * normal);
        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        vViewPos = mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uIntensity;
      uniform float uTurbulence;
      uniform float uVoice;
      uniform vec3 uColorPrimary;
      uniform vec3 uColorSecondary;
      varying vec3 vNormal;
      varying vec3 vPos;
      varying vec3 vViewPos;

      void main() {
        vec3 viewDir = normalize(-vViewPos);
        float fresnel = pow(max(0.0, 1.0 - abs(dot(viewDir, vNormal))), 2.1);

        float v1 = sin(vPos.x * 7.5 + uTime * 1.8) * cos(vPos.y * 7.0 - uTime * 1.4);
        float v2 = sin((vPos.z + vPos.x) * 9.5 - uTime * 2.4);
        float veins = smoothstep(0.15, 0.92, abs(v1 * 0.65 + v2 * 0.35) * (0.85 + uTurbulence * 0.5));

        vec3 baseCol = mix(uColorSecondary * 0.45, uColorPrimary, veins * 0.78 + fresnel * 0.55);
        vec3 hotCol = mix(baseCol, vec3(0.96, 0.98, 1.0), pow(veins * fresnel, 1.4) * 0.65);
        float alpha = clamp(0.18 + veins * 0.34 + fresnel * 0.56 + uVoice * 0.22, 0.0, 0.92);

        gl_FragColor = vec4(hotCol * (0.72 + uIntensity * 0.55), alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
  const plasmaMesh = new THREE.Mesh(plasmaGeo, plasmaMat);
  plasmaMesh.renderOrder = 3;
  group.add(plasmaMesh);
  disposables.push(plasmaGeo, plasmaMat);

  // 4. Inner micro-singularity glow nucleus behind emblem
  const nucleusGeo = new THREE.SphereGeometry(0.18, 24, 24);
  const nucleusMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const nucleusMesh = new THREE.Mesh(nucleusGeo, nucleusMat);
  nucleusMesh.renderOrder = 2;
  group.add(nucleusMesh);
  disposables.push(nucleusGeo, nucleusMat);

  // 5. Integrated NEXUS Emblem (centered inside core chamber)
  const emblem = buildNexusEmblemGroup(satinFrameMat, emblemGlowMat, disposables);
  emblem.renderOrder = 4;
  group.add(emblem);

  return {
    group,
    update: ({
      dt,
      elapsed,
      coreSpinSpeed,
      energyIntensity,
      plasmaTurbulence,
      voiceEnergy,
      primaryColor,
      secondaryColor,
    }) => {
      cageGroup.rotation.y += dt * 0.38 * coreSpinSpeed;
      cageGroup.rotation.x += dt * 0.14 * coreSpinSpeed;

      turbineGroup.rotation.z -= dt * 1.1 * coreSpinSpeed;

      // Keep NEXUS emblem subtly floating & readable toward the front camera
      emblem.rotation.y = Math.sin(elapsed * 0.65) * 0.18;
      emblem.rotation.x = Math.cos(elapsed * 0.45) * 0.08;
      const emblemScale = 1 + voiceEnergy * 0.08;
      emblem.scale.setScalar(emblemScale);

      emblemGlowMat.color.copy(primaryColor).lerp(new THREE.Color(0xffffff), 0.55);

      plasmaMat.uniforms.uTime.value = elapsed;
      plasmaMat.uniforms.uIntensity.value = energyIntensity;
      plasmaMat.uniforms.uTurbulence.value = plasmaTurbulence;
      plasmaMat.uniforms.uVoice.value = voiceEnergy;
      plasmaMat.uniforms.uColorPrimary.value.copy(primaryColor);
      plasmaMat.uniforms.uColorSecondary.value.copy(secondaryColor);

      nucleusMat.color.copy(primaryColor).lerp(new THREE.Color(0xffffff), 0.45);
      nucleusMat.opacity = Math.min(0.75, 0.24 + energyIntensity * 0.18 + voiceEnergy * 0.25);

      wireMat.color.copy(secondaryColor);
      wireMat.opacity = Math.min(0.68, 0.26 + energyIntensity * 0.18);
    },
    dispose: () => {
      for (const item of disposables) {
        item.dispose();
      }
    },
  };
}
