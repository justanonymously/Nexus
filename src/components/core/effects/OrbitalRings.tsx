import * as THREE from 'three';

export interface OrbitalRingsSystem {
  group: THREE.Group;
  dispose: () => void;
  update: (params: {
    dt: number;
    elapsed: number;
    ringSpeed: number;
    primaryColor: THREE.Color;
    secondaryColor: THREE.Color;
    accentColor: THREE.Color;
    progressArcOpacity: number;
    energyIntensity: number;
  }) => void;
}

function createBrushedMetalTexture(): { albedo: THREE.CanvasTexture; roughness: THREE.CanvasTexture } {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');

  if (cCtx && rCtx) {
    cCtx.fillStyle = '#252c38';
    cCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = '#606060';
    rCtx.fillRect(0, 0, size, size);

    for (let y = 0; y < size; y++) {
      const wave = Math.sin(y * 0.7) * 0.5 + Math.cos(y * 2.3) * 0.5;
      const shade = Math.round(34 + wave * 12);
      cCtx.fillStyle = `rgb(${shade}, ${shade + 7}, ${shade + 17})`;
      cCtx.fillRect(0, y, size, 1);

      const rShade = Math.round(74 + wave * 28);
      rCtx.fillStyle = `rgb(${rShade}, ${rShade}, ${rShade})`;
      rCtx.fillRect(0, y, size, 1);
    }

    // Precision seam ticks
    for (let x = 0; x < size; x += 32) {
      cCtx.fillStyle = 'rgba(15, 20, 28, 0.55)';
      cCtx.fillRect(x, 0, 2, size);
      rCtx.fillStyle = 'rgb(145, 145, 145)';
      rCtx.fillRect(x, 0, 2, size);
    }
  }

  const albedo = new THREE.CanvasTexture(colorCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.repeat.set(6, 1);

  const roughness = new THREE.CanvasTexture(roughCanvas);
  roughness.wrapS = THREE.RepeatWrapping;
  roughness.wrapT = THREE.RepeatWrapping;
  roughness.repeat.set(6, 1);

  return { albedo, roughness };
}

export function createOrbitalRings(options: {
  ringSegments: number;
  tickStudCount: number;
  showSecondaryArcs: boolean;
  maxAnisotropy: number;
}): OrbitalRingsSystem {
  const { ringSegments, tickStudCount, showSecondaryArcs, maxAnisotropy } = options;
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const metalMaps = createBrushedMetalTexture();
  metalMaps.albedo.anisotropy = maxAnisotropy;
  metalMaps.roughness.anisotropy = maxAnisotropy;
  disposables.push(metalMaps.albedo, metalMaps.roughness);

  // Dark brushed titanium for primary gimbal rings
  const titaniumMat = new THREE.MeshStandardMaterial({
    color: 0x3b4554,
    map: metalMaps.albedo,
    roughnessMap: metalMaps.roughness,
    metalness: 0.92,
    roughness: 0.34,
    envMapIntensity: 1.35,
  });
  disposables.push(titaniumMat);

  // Satin steel accent material for studs & chamfer collars
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xaab6c6,
    metalness: 0.96,
    roughness: 0.18,
    envMapIntensity: 1.5,
  });
  disposables.push(chromeMat);

  // Dynamic glowing conduit material
  const conduitPrimaryMat = new THREE.MeshStandardMaterial({
    color: 0x2dd4bf,
    emissive: 0x2dd4bf,
    emissiveIntensity: 1.25,
    metalness: 0.35,
    roughness: 0.2,
    transparent: true,
    opacity: 0.92,
  });
  const conduitSecondaryMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x38bdf8,
    emissiveIntensity: 0.95,
    metalness: 0.35,
    roughness: 0.25,
    transparent: true,
    opacity: 0.78,
  });
  const progressArcMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    transparent: true,
    opacity: 0.2,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  disposables.push(conduitPrimaryMat, conduitSecondaryMat, progressArcMat);

  // 1. Outer gimbal ring + InstancedMesh calibration studs
  const outerRingGroup = new THREE.Group();
  const outerGeo = new THREE.TorusGeometry(1.58, 0.024, 16, ringSegments);
  const outerMesh = new THREE.Mesh(outerGeo, titaniumMat);
  outerRingGroup.add(outerMesh);
  disposables.push(outerGeo);

  const studGeo = new THREE.BoxGeometry(0.022, 0.048, 0.068);
  const studs = new THREE.InstancedMesh(studGeo, chromeMat, tickStudCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < tickStudCount; i++) {
    const angle = (i / tickStudCount) * Math.PI * 2;
    dummy.position.set(Math.cos(angle) * 1.58, Math.sin(angle) * 1.58, 0);
    dummy.rotation.set(0, 0, angle + Math.PI / 2);
    const scaleY = i % 4 === 0 ? 1.55 : 0.85;
    dummy.scale.set(1, scaleY, 1);
    dummy.updateMatrix();
    studs.setMatrixAt(i, dummy.matrix);
  }
  studs.instanceMatrix.needsUpdate = true;
  outerRingGroup.add(studs);
  disposables.push(studGeo);

  // Two short glowing conduit arcs on outer ring
  const arcGeoA = new THREE.TorusGeometry(1.625, 0.0085, 10, Math.round(ringSegments * 0.4), Math.PI * 0.42);
  const arcMeshA = new THREE.Mesh(arcGeoA, conduitPrimaryMat);
  const arcMeshB = new THREE.Mesh(arcGeoA, conduitPrimaryMat);
  arcMeshB.rotation.z = Math.PI;
  outerRingGroup.add(arcMeshA, arcMeshB);
  disposables.push(arcGeoA);

  outerRingGroup.rotation.set(0.32, -0.2, 0);
  group.add(outerRingGroup);

  // 2. Mid tilted brushed-metal gyroscope ring
  const midRingGroup = new THREE.Group();
  const midGeo = new THREE.TorusGeometry(1.38, 0.028, 16, ringSegments);
  const midMesh = new THREE.Mesh(midGeo, titaniumMat);
  midRingGroup.add(midMesh);
  disposables.push(midGeo);

  if (showSecondaryArcs) {
    const midEdgeGeo = new THREE.TorusGeometry(1.345, 0.007, 8, ringSegments);
    const midEdge = new THREE.Mesh(midEdgeGeo, conduitSecondaryMat);
    midRingGroup.add(midEdge);
    disposables.push(midEdgeGeo);

    // 4 nodal counterweights around mid ring
    const nodeGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.09, 12);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const node = new THREE.Mesh(nodeGeo, chromeMat);
      node.position.set(Math.cos(a) * 1.38, Math.sin(a) * 1.38, 0);
      node.rotation.z = a;
      midRingGroup.add(node);
    }
    disposables.push(nodeGeo);
  }
  midRingGroup.rotation.set(1.18, 0.45, 0.15);
  group.add(midRingGroup);

  // 3. Inner fast counter-rotating gyroscope ring
  const innerRingGroup = new THREE.Group();
  const innerGeo = new THREE.TorusGeometry(1.2, 0.015, 12, ringSegments);
  const innerMesh = new THREE.Mesh(innerGeo, chromeMat);
  innerRingGroup.add(innerMesh);
  disposables.push(innerGeo);

  const innerConduitGeo = new THREE.TorusGeometry(1.22, 0.009, 10, Math.round(ringSegments * 0.5), Math.PI * 0.65);
  const innerConduit1 = new THREE.Mesh(innerConduitGeo, conduitPrimaryMat);
  const innerConduit2 = new THREE.Mesh(innerConduitGeo, conduitSecondaryMat);
  innerConduit2.rotation.z = Math.PI;
  innerRingGroup.add(innerConduit1, innerConduit2);
  disposables.push(innerConduitGeo);

  innerRingGroup.rotation.set(-0.78, 0.62, 0.4);
  group.add(innerRingGroup);

  // 4. Equatorial execution progress arc (accelerates & brightens during 'executing' / 'success')
  const progressGroup = new THREE.Group();
  const progressGeo = new THREE.TorusGeometry(1.78, 0.012, 10, ringSegments, Math.PI * 1.25);
  const progressMesh = new THREE.Mesh(progressGeo, progressArcMat);
  progressMesh.rotation.x = Math.PI / 2;
  progressGroup.add(progressMesh);
  disposables.push(progressGeo);

  // Hairline outer reference track
  const trackGeo = new THREE.TorusGeometry(1.82, 0.0035, 8, ringSegments);
  const trackMat = new THREE.MeshBasicMaterial({
    color: 0x94a3b8,
    transparent: true,
    opacity: 0.22,
  });
  const trackMesh = new THREE.Mesh(trackGeo, trackMat);
  trackMesh.rotation.x = Math.PI / 2;
  progressGroup.add(trackMesh);
  disposables.push(trackGeo, trackMat);

  progressGroup.rotation.z = 0.08;
  group.add(progressGroup);

  return {
    group,
    update: ({
      dt,
      elapsed,
      ringSpeed,
      primaryColor,
      secondaryColor,
      accentColor,
      progressArcOpacity,
      energyIntensity,
    }) => {
      outerRingGroup.rotation.z += dt * 0.26 * ringSpeed;
      outerRingGroup.rotation.x = 0.34 + Math.sin(elapsed * 0.45) * 0.14;

      midRingGroup.rotation.y -= dt * 0.48 * ringSpeed;
      midRingGroup.rotation.z += dt * 0.22 * ringSpeed;

      innerRingGroup.rotation.x += dt * 0.68 * ringSpeed;
      innerRingGroup.rotation.y += dt * 0.38 * ringSpeed;

      progressGroup.rotation.y += dt * 0.92 * ringSpeed;

      conduitPrimaryMat.color.copy(primaryColor);
      conduitPrimaryMat.emissive.copy(primaryColor);
      conduitPrimaryMat.emissiveIntensity = 0.65 + energyIntensity * 0.9;

      conduitSecondaryMat.color.copy(secondaryColor);
      conduitSecondaryMat.emissive.copy(secondaryColor);
      conduitSecondaryMat.emissiveIntensity = 0.45 + energyIntensity * 0.65;

      progressArcMat.color.copy(accentColor);
      progressArcMat.opacity += (progressArcOpacity - progressArcMat.opacity) * Math.min(1, dt * 6);
    },
    dispose: () => {
      for (const item of disposables) {
        item.dispose();
      }
    },
  };
}
