/**
 * NEXUS — Optional 3D Reactive Core & Appearance Persistence Tests
 *
 * Run: ./node_modules/.bin/tsx tests/coreAppearance.test.ts
 */

import assert from 'node:assert/strict';

const memoryStorage: Record<string, string> = {};
if (typeof global !== 'undefined' && !(global as unknown as { window?: unknown }).window) {
  (global as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (key: string) => (key in memoryStorage ? memoryStorage[key] : null),
      setItem: (key: string, val: string) => {
        memoryStorage[key] = String(val);
      },
      removeItem: (key: string) => {
        delete memoryStorage[key];
      },
      clear: () => {
        for (const k of Object.keys(memoryStorage)) delete memoryStorage[k];
      },
    },
  };
}

import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../src/core/settingsStore.ts';
import {
  DEFAULT_CORE_APPEARANCE,
  DEFAULT_CORE_QUALITY,
  normalizeCoreAppearance,
  normalizeCoreQuality,
  resolveQualityProfile,
} from '../src/components/core/coreAppearanceSettings.ts';
import {
  ALL_CORE_STATES,
  computeDynamicCoreParams,
  getCoreStateVisual,
} from '../src/components/core/coreStateAdapter.ts';

function runTest(name: string, fn: () => void): void {
  fn();
  console.log(`  PASS  ${name}`);
}

console.log('Running coreAppearance tests...');

runTest('Default core appearance is "default" and quality is "auto"', () => {
  assert.equal(DEFAULT_CORE_APPEARANCE, 'default');
  assert.equal(DEFAULT_CORE_QUALITY, 'auto');
  assert.equal(DEFAULT_SETTINGS.coreAppearance, 'default');
  assert.equal(DEFAULT_SETTINGS.coreQuality, 'auto');
});

runTest('Normalizers safely fall back on invalid or unknown values', () => {
  assert.equal(normalizeCoreAppearance('reactive-3d'), 'reactive-3d');
  assert.equal(normalizeCoreAppearance('default'), 'default');
  assert.equal(normalizeCoreAppearance('unknown-core'), 'default');
  assert.equal(normalizeCoreAppearance(null), 'default');
  assert.equal(normalizeCoreAppearance(42), 'default');

  assert.equal(normalizeCoreQuality('low'), 'low');
  assert.equal(normalizeCoreQuality('balanced'), 'balanced');
  assert.equal(normalizeCoreQuality('high'), 'high');
  assert.equal(normalizeCoreQuality('auto'), 'auto');
  assert.equal(normalizeCoreQuality('ultra-999'), 'auto');
  assert.equal(normalizeCoreQuality(undefined), 'auto');
});

runTest('Persistence preserves 3D selection across unrelated setting updates', () => {
  window.localStorage.clear();
  const initial = loadSettings();
  assert.equal(initial.coreAppearance, 'default');

  saveSettings({
    ...initial,
    coreAppearance: 'reactive-3d',
    coreQuality: 'balanced',
    assistantName: 'NEXUS PRIME',
  });

  const reloaded = loadSettings();
  assert.equal(reloaded.coreAppearance, 'reactive-3d');
  assert.equal(reloaded.coreQuality, 'balanced');
  assert.equal(reloaded.assistantName, 'NEXUS PRIME');

  // Unrelated setting change does not reset coreAppearance
  saveSettings({ ...reloaded, panelOpacity: 0.72 });
  const afterUnrelated = loadSettings();
  assert.equal(afterUnrelated.coreAppearance, 'reactive-3d');
  assert.equal(afterUnrelated.coreQuality, 'balanced');
  assert.equal(afterUnrelated.panelOpacity, 0.72);
});

runTest('Corrupted stored coreAppearance falls back safely without losing other settings', () => {
  window.localStorage.clear();
  window.localStorage.setItem(
    'nexus_settings_v6',
    JSON.stringify({
      ...DEFAULT_SETTINGS,
      assistantName: 'ATLAS',
      coreAppearance: 'corrupted-design',
      coreQuality: 'invalid-tier',
    })
  );
  const loaded = loadSettings();
  assert.equal(loaded.coreAppearance, 'default');
  assert.equal(loaded.coreQuality, 'auto');
  assert.equal(loaded.assistantName, 'ATLAS');
});

runTest('coreStateAdapter maps all 8 AssistantState values distinctly', () => {
  assert.equal(ALL_CORE_STATES.length, 8);
  for (const state of ALL_CORE_STATES) {
    const v = getCoreStateVisual(state);
    assert.equal(v.state, state);
    assert.match(v.primaryHex, /^#[0-9A-Fa-f]{6}$/);
    assert.match(v.secondaryHex, /^#[0-9A-Fa-f]{6}$/);
    assert.match(v.accentHex, /^#[0-9A-Fa-f]{6}$/);
    assert.ok(v.label.length > 0);
    assert.ok(v.description.length > 0);
  }

  // Verify semantic visual signatures
  assert.ok(getCoreStateVisual('thinking').ringSpeed > getCoreStateVisual('idle').ringSpeed);
  assert.ok(getCoreStateVisual('executing').progressArcOpacity > 0.8);
  assert.ok(getCoreStateVisual('offline').saturation < 0.3);
  assert.ok(getCoreStateVisual('offline').ringSpeed < getCoreStateVisual('idle').ringSpeed);
  assert.equal(getCoreStateVisual('listening').primaryHex, '#FF3B47');
  assert.equal(getCoreStateVisual('success').primaryHex, '#10B981');
  assert.equal(getCoreStateVisual('speaking').primaryHex, '#A78BFA');
});

runTest('computeDynamicCoreParams respects reducedMotion and audio reactivity', () => {
  const activeListening = computeDynamicCoreParams('listening', {
    voiceLevel: 0.8,
    reducedMotion: false,
    speedScale: 1,
    elapsedSeconds: 1.2,
  });
  const quietListening = computeDynamicCoreParams('listening', {
    voiceLevel: 0,
    reducedMotion: false,
    speedScale: 1,
    elapsedSeconds: 1.2,
  });
  assert.ok(activeListening.energyIntensity > quietListening.energyIntensity);
  assert.ok(activeListening.effectiveVoiceEnergy > 0.5);

  const reduced = computeDynamicCoreParams('thinking', {
    voiceLevel: 0.9,
    reducedMotion: true,
    speedScale: 1.5,
    elapsedSeconds: 2.0,
  });
  assert.equal(reduced.effectiveVoiceEnergy, 0);
  assert.equal(reduced.scalePulse, 1);
  assert.ok(reduced.ringSpeed < 0.3);
});

runTest('resolveQualityProfile protects software GL and mobile viewports', () => {
  const software = resolveQualityProfile({
    requested: 'high',
    isSoftwareGl: true,
    isMobileViewport: false,
    density: 'standard',
  });
  assert.equal(software.antialias, false);
  assert.equal(software.useTransmission, false);
  assert.equal(software.maxPixelRatio, 1);

  const hardwareDesktop = resolveQualityProfile({
    requested: 'high',
    isSoftwareGl: false,
    isMobileViewport: false,
    density: 'detailed',
  });
  assert.equal(hardwareDesktop.antialias, true);
  assert.equal(hardwareDesktop.useTransmission, true);
  assert.equal(hardwareDesktop.maxPixelRatio, 2);

  const mobileAuto = resolveQualityProfile({
    requested: 'auto',
    isSoftwareGl: false,
    isMobileViewport: true,
    density: 'standard',
  });
  assert.equal(mobileAuto.tier, 'low');
  assert.ok(mobileAuto.particleCount < hardwareDesktop.particleCount);
});

console.log('All coreAppearance tests passed!');
