import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export interface CoreLightingRig {
  group: THREE.Group;
  dispose: () => void;
  update: (params: {
    primaryColor: THREE.Color;
    secondaryColor: THREE.Color;
    energyIntensity: number;
    haloOpacity: number;
    elapsed: number;
  }) => void;
}

export function createCoreLightingRig(options: {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  showVolumetricHalo: boolean;
}): CoreLightingRig {
  const { scene, renderer, showVolumetricHalo } = options;
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // Procedural studio reflections via RoomEnvironment + PMREMGenerator
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const roomEnv = new RoomEnvironment();
  const envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
  scene.environment = envRenderTarget.texture;
  roomEnv.dispose();
  pmrem.dispose();
  disposables.push(envRenderTarget);

  // Subtle hemisphere fill (cool studio top, deep slate bounce below)
  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x0b1220, 0.72);
  group.add(hemiLight);

  // Warm-neutral key light for realistic specular separation on metallic rings & glass
  const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.15);
  keyLight.position.set(4.5, 5.2, 4.8);
  group.add(keyLight);

  // Cool rim light separating dark titanium core from background
  const rimLight = new THREE.DirectionalLight(0x7dd3fc, 1.45);
  rimLight.position.set(-4.2, 2.6, -4.4);
  group.add(rimLight);

  // Dynamic core-center point light casting real-time state hue onto rings & platform
  const corePointLight = new THREE.PointLight(0x2dd4bf, 3.6, 8.5, 1.8);
  corePointLight.position.set(0, 0, 0);
  group.add(corePointLight);

  // Lower bounce light illuminating the floating holographic platform underside
  const platformBounceLight = new THREE.PointLight(0x38bdf8, 1.4, 5.5, 2.0);
  platformBounceLight.position.set(0, -1.65, 0.45);
  group.add(platformBounceLight);

  // Volumetric Fresnel glow shell (soft additive atmospheric bloom around the glass orb)
  let haloMaterial: THREE.ShaderMaterial | null = null;
  let haloConeMaterial: THREE.ShaderMaterial | null = null;

  if (showVolumetricHalo) {
    const haloGeo = new THREE.SphereGeometry(2.05, 40, 40);
    haloMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColorPrimary: { value: new THREE.Color('#2DD4BF') },
        uColorSecondary: { value: new THREE.Color('#38BDF8') },
        uOpacity: { value: 0.22 },
        uTime: { value: 0 },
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
        uniform vec3 uColorPrimary;
        uniform vec3 uColorSecondary;
        uniform float uOpacity;
        uniform float uTime;
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vec3 viewDir = normalize(-vViewPos);
          float ndotv = abs(dot(viewDir, vNormal));
          float fresnel = pow(max(0.0, 1.0 - ndotv), 2.8);
          float shimmer = 0.88 + 0.12 * sin(uTime * 1.4 + vNormal.y * 3.0);
          vec3 col = mix(uColorSecondary, uColorPrimary, clamp(ndotv * 1.3, 0.0, 1.0));
          float alpha = fresnel * uOpacity * shimmer;
          gl_FragColor = vec4(col * 1.15, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
    });
    const haloMesh = new THREE.Mesh(haloGeo, haloMaterial);
    haloMesh.renderOrder = 1;
    group.add(haloMesh);
    disposables.push(haloGeo, haloMaterial);

    // Subtle upward volumetric projection cone from holographic platform
    const coneGeo = new THREE.CylinderGeometry(1.08, 1.56, 2.25, 48, 1, true);
    haloConeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color('#2DD4BF') },
        uOpacity: { value: 0.1 },
        uTime: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vNormal = normalize(normalMatrix * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewPos = mvPos.xyz;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uTime;
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vec3 viewDir = normalize(-vViewPos);
          float edge = pow(abs(dot(viewDir, vNormal)), 1.6);
          float verticalFade = smoothstep(0.0, 0.25, vUv.y) * (1.0 - smoothstep(0.45, 1.0, vUv.y));
          float scan = 0.85 + 0.15 * sin(vUv.y * 32.0 - uTime * 2.2);
          float alpha = edge * verticalFade * scan * uOpacity;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const coneMesh = new THREE.Mesh(coneGeo, haloConeMaterial);
    coneMesh.position.set(0, -0.55, 0);
    coneMesh.renderOrder = 0;
    group.add(coneMesh);
    disposables.push(coneGeo, haloConeMaterial);
  }

  scene.add(group);

  return {
    group,
    update: ({ primaryColor, secondaryColor, energyIntensity, haloOpacity, elapsed }) => {
      corePointLight.color.copy(primaryColor);
      corePointLight.intensity = 2.6 + energyIntensity * 1.9;
      platformBounceLight.color.copy(primaryColor);
      platformBounceLight.intensity = 0.7 + haloOpacity * 3.1;
      rimLight.color.lerp(secondaryColor, 0.08);

      if (haloMaterial) {
        haloMaterial.uniforms.uColorPrimary.value.copy(primaryColor);
        haloMaterial.uniforms.uColorSecondary.value.copy(secondaryColor);
        haloMaterial.uniforms.uOpacity.value = haloOpacity;
        haloMaterial.uniforms.uTime.value = elapsed;
      }
      if (haloConeMaterial) {
        haloConeMaterial.uniforms.uColor.value.copy(primaryColor);
        haloConeMaterial.uniforms.uOpacity.value = haloOpacity * 0.42;
        haloConeMaterial.uniforms.uTime.value = elapsed;
      }
    },
    dispose: () => {
      scene.remove(group);
      if (scene.environment === envRenderTarget.texture) {
        scene.environment = null;
      }
      for (const item of disposables) {
        item.dispose();
      }
    },
  };
}
