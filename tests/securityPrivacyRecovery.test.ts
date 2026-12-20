/**
 * NEXUS Stage 4 — Security & Privacy Recovery Regression Tests
 *
 * Covers:
 *  1. Salted PBKDF2-SHA256 App Lock PIN hashing & constant-time verification
 *  2. Transparent non-lockout migration from legacy plaintext PINs (and broken lock recovery)
 *  3. Persistent brute-force exponential lockout across attempts
 *  4. Single-user backend auth (NEXUS_ACCESS_KEY, one-time owner claim fallback, token revocation, rate limiting)
 *  5. Strict CORS allowlisting (no arbitrary https://ais-* wildcard acceptance)
 *  6. Editable server URL validation (HTTPS required outside localhost/127.0.0.1/10.0.2.2)
 *  7. Memory-only client Bearer token storage (zero localStorage secret writes)
 *  8. Local-by-default privacy settings & outbound secret redaction
 *
 * Run: npx tsx tests/securityPrivacyRecovery.test.ts
 */

import assert from 'node:assert/strict';

const memoryStorage: Record<string, string> = {};
if (typeof global !== 'undefined') {
  const g = global as unknown as {
    window?: unknown;
    CustomEvent?: unknown;
  };
  if (!g.CustomEvent) {
    g.CustomEvent = class CustomEvent<T = unknown> {
      type: string;
      detail?: T;
      constructor(type: string, init?: { detail?: T }) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
  }
  if (!g.window) {
    g.window = {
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
      dispatchEvent: () => true,
    };
  }
}

import {
  clearBackendAccessToken,
  getApiAuthHeaders,
  setBackendAccessToken,
} from '../src/core/apiAuth';
import {
  getApiBaseUrl,
  setApiBaseUrl,
  validateServerBaseUrl,
} from '../src/core/nativeBridge';
import { DEFAULT_SETTINGS } from '../src/core/settingsStore';
import { filterSensitiveMemoryContent } from '../src/modules/memory/memoryPrivacy';
import {
  getAppLockAttemptState,
  isAppLockConfigured,
  loadAppLockSettings,
  migrateLegacyAppLockIfNeeded,
  resetAppLockAttempts,
  setAppLockPin,
  verifyAppLockPin,
} from '../src/modules/safety/safetyGuardrails';
import {
  createServerAuthManager,
  isAllowedCorsOrigin,
} from '../src/modules/security/serverAuth';

interface TestCase {
  name: string;
  run: () => Promise<void> | void;
}

const tests: TestCase[] = [];
function test(name: string, run: () => Promise<void> | void) {
  tests.push({ name, run });
}

function resetStorage() {
  for (const k of Object.keys(memoryStorage)) delete memoryStorage[k];
  resetAppLockAttempts();
  clearBackendAccessToken();
}

test('1. App Lock hashes PIN with salted PBKDF2-SHA256 and never saves plaintext pin', async () => {
  resetStorage();
  const saved = await setAppLockPin('4829', { enabled: true, requireOnResume: true });
  assert.equal(saved.enabled, true);
  assert.equal(saved.requireOnResume, true);
  assert.equal(saved.kdf, 'pbkdf2-sha256');
  assert.equal(saved.iterations, 150_000);
  assert.ok(saved.pinHash && saved.pinHash.length === 64);
  assert.ok(saved.pinSalt && saved.pinSalt.length === 32);

  const rawStored = memoryStorage['nexus_app_lock_settings_v1'];
  assert.ok(rawStored);
  assert.equal(rawStored.includes('4829'), false);
  assert.equal('pin' in JSON.parse(rawStored), false);

  const okRes = await verifyAppLockPin('4829');
  assert.equal(okRes.ok, true);

  const badRes = await verifyAppLockPin('0000');
  assert.equal(badRes.ok, false);
});

test('2. Legacy plaintext PIN migrates safely without locking out user', async () => {
  resetStorage();
  memoryStorage['nexus_app_lock_settings_v1'] = JSON.stringify({
    enabled: true,
    pin: '7391',
    biometricEnabled: true,
    requireOnResume: true,
  });

  const migration = await migrateLegacyAppLockIfNeeded();
  assert.equal(migration.migrated, true);
  assert.equal(migration.settings.enabled, true);
  assert.equal(migration.settings.requireOnResume, true);
  // Hardware biometric prompt is unavailable until native BiometricPrompt is added
  assert.equal(migration.settings.biometricEnabled, false);
  assert.ok(migration.settings.pinHash);
  assert.equal(memoryStorage['nexus_app_lock_settings_v1'].includes('7391'), false);

  const verifyOk = await verifyAppLockPin('7391');
  assert.equal(verifyOk.ok, true);

  // Corrupted empty enabled legacy PIN should safely disable lock rather than trapping user
  resetStorage();
  memoryStorage['nexus_app_lock_settings_v1'] = JSON.stringify({ enabled: true, pin: '' });
  const recovery = await migrateLegacyAppLockIfNeeded();
  assert.equal(isAppLockConfigured(recovery.settings), false);
  assert.equal(loadAppLockSettings().enabled, false);
});

test('3. Brute-force wrong PIN attempts trigger persistent exponential cooldown', async () => {
  resetStorage();
  await setAppLockPin('2580', { enabled: true });
  const t0 = 1_700_000_000_000;

  for (let i = 1; i <= 4; i++) {
    const res = await verifyAppLockPin('1111', t0 + i * 100);
    assert.equal(res.ok, false);
    assert.equal(res.lockedOut, false);
    assert.equal(res.failedAttempts, i);
  }

  // 5th failure triggers 30s lockout
  const fifth = await verifyAppLockPin('1111', t0 + 500);
  assert.equal(fifth.ok, false);
  assert.equal(fifth.lockedOut, true);
  assert.equal(fifth.retryAfterMs, 30_000);

  // Even the valid PIN cannot bypass active cooldown
  const duringCooldown = await verifyAppLockPin('2580', t0 + 5_000);
  assert.equal(duringCooldown.ok, false);
  assert.equal(duringCooldown.lockedOut, true);

  // After cooldown ends, valid PIN unlocks and resets attempts
  const afterCooldown = await verifyAppLockPin('2580', t0 + 31_000);
  assert.equal(afterCooldown.ok, true);
  assert.equal(getAppLockAttemptState().failedAttempts, 0);
});

test('4. Backend Auth: owner claim fallback, token verification, revocation & rate limit', () => {
  const auth = createServerAuthManager({});
  assert.equal(auth.getMode(), 'unclaimed');
  assert.equal(auth.getStatus().needsClaim, true);

  // Reject weak passphrase
  const weak = auth.claimOwnerPassphrase('short');
  assert.equal(weak.ok, false);

  // Accept strong one-time owner claim
  const claimed = auth.claimOwnerPassphrase('nexus-owner-pass-2026');
  assert.equal(claimed.ok, true);
  if (!claimed.ok) throw new Error('Expected claim success');

  // Block second claim attempt
  const secondClaim = auth.claimOwnerPassphrase('attacker-takeover-pass');
  assert.equal(secondClaim.ok, false);
  if (!secondClaim.ok) assert.equal(secondClaim.status, 409);

  // Verify issued Bearer token
  const tokenCheck = auth.verifyToken(claimed.session.token);
  assert.equal(tokenCheck.valid, true);
  assert.equal(auth.verifyToken(`${claimed.session.token}tampered`).valid, false);

  // Revocation on logout invalidates token immediately
  assert.equal(auth.revokeToken(claimed.session.token), true);
  const afterRevoke = auth.verifyToken(claimed.session.token);
  assert.equal(afterRevoke.valid, false);
  assert.equal(afterRevoke.code, 'TOKEN_REVOKED');

  // Rate limit repeated wrong login attempts
  const now = 1_700_000_000_000;
  for (let i = 0; i < 8; i++) {
    const attempt = auth.loginWithPassphrase('wrong-pass', '10.0.0.1', now + i);
    assert.equal(attempt.ok, false);
    if (!attempt.ok) assert.equal(attempt.status, 401);
  }
  const blocked = auth.loginWithPassphrase('nexus-owner-pass-2026', '10.0.0.1', now + 100);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.status, 429);
});

test('5. Backend Auth: NEXUS_ACCESS_KEY overrides claim mode and enforces auth middleware', () => {
  const auth = createServerAuthManager({ NEXUS_ACCESS_KEY: 'super-secret-env-key' });
  assert.equal(auth.getMode(), 'env-key');
  const claimAttempt = auth.claimOwnerPassphrase('attacker-passphrase-123');
  assert.equal(claimAttempt.ok, false);

  const loginOk = auth.loginWithPassphrase('super-secret-env-key', '127.0.0.1');
  assert.equal(loginOk.ok, true);

  let statusCalled = 0;
  let nextCalled = false;
  auth.requireBackendAuth(
    { headers: {} } as never,
    {
      status(code: number) {
        statusCalled = code;
        return { json: () => undefined };
      },
    } as never,
    () => {
      nextCalled = true;
    }
  );
  assert.equal(statusCalled, 401);
  assert.equal(nextCalled, false);

  if (loginOk.ok) {
    let authedNext = false;
    auth.requireBackendAuth(
      { headers: { authorization: `Bearer ${loginOk.session.token}` } } as never,
      {} as never,
      () => {
        authedNext = true;
      }
    );
    assert.equal(authedNext, true);
  }
});

test('6. CORS origin allowlist rejects arbitrary ais-* and untrusted external origins', () => {
  assert.equal(isAllowedCorsOrigin('https://appassets.androidplatform.net', { isProduction: true }), true);
  assert.equal(
    isAllowedCorsOrigin('https://my-nexus.run.app', {
      appUrl: 'https://my-nexus.run.app/chat',
      isProduction: true,
    }),
    true
  );
  assert.equal(isAllowedCorsOrigin('http://localhost:3000', { isProduction: false }), true);

  // Must NOT trust arbitrary preview prefixes or third-party sites
  assert.equal(isAllowedCorsOrigin('https://ais-untrusted-tenant.run.app', { isProduction: true }), false);
  assert.equal(isAllowedCorsOrigin('https://evil.example', { isProduction: true }), false);
  assert.equal(isAllowedCorsOrigin('capacitor://localhost', { isProduction: true }), false);
});

test('7. Editable Server URL validation enforces HTTPS for remote hosts and allows local-dev HTTP', () => {
  resetStorage();
  assert.equal(validateServerBaseUrl('').valid, true);
  assert.equal(validateServerBaseUrl('https://nexus.example.com/').normalized, 'https://nexus.example.com');
  assert.equal(validateServerBaseUrl('http://localhost:3000').valid, true);
  assert.equal(validateServerBaseUrl('http://127.0.0.1:3000').valid, true);
  assert.equal(validateServerBaseUrl('http://10.0.2.2:3000').valid, true);

  // Reject unsafe/non-HTTPS URLs
  assert.equal(validateServerBaseUrl('http://remote-server.example.com').valid, false);
  assert.equal(validateServerBaseUrl('javascript:alert(1)').valid, false);
  assert.equal(validateServerBaseUrl('file:///data/local/tmp').valid, false);
  assert.equal(validateServerBaseUrl('intent://open/#Intent;end').valid, false);
  assert.equal(validateServerBaseUrl('https://user:pass@nexus.example.com').valid, false);
  assert.equal(validateServerBaseUrl('https://nexus.example.com/?leak=1').valid, false);

  const validSave = setApiBaseUrl('https://valid.nexus.example/');
  assert.equal(validSave.ok, true);
  assert.equal(getApiBaseUrl(), 'https://valid.nexus.example');

  // Invalid save must not clobber existing valid URL
  const badSave = setApiBaseUrl('http://unencrypted.evil.example');
  assert.equal(badSave.ok, false);
  assert.equal(getApiBaseUrl(), 'https://valid.nexus.example');
});

test('8. Client auth token stays memory-only and privacy defaults block auto-sharing', () => {
  resetStorage();
  assert.equal(DEFAULT_SETTINGS.shareMemoryWithAI, false);
  assert.equal(DEFAULT_SETTINGS.autoLearnMemories, false);
  assert.equal(DEFAULT_SETTINGS.allowVisionUploads, false);

  setBackendAccessToken('payload.sig', Date.now() + 60_000);
  const headers = getApiAuthHeaders({ 'Content-Type': 'application/json' });
  assert.equal(headers.Authorization, 'Bearer payload.sig');
  // Must never write auth secrets into localStorage
  assert.equal(Object.keys(memoryStorage).length, 0);

  const redacted = filterSensitiveMemoryContent('Please keep my api_key=AIzaSyA12345678901234567890 safe');
  assert.equal(redacted.redacted, true);
  assert.equal(redacted.text.includes('AIzaSyA12345678901234567890'), false);
});

async function main() {
  let passed = 0;
  for (const tc of tests) {
    await tc.run();
    console.log(`PASS: ${tc.name}`);
    passed++;
  }
  console.log(`\nSecurity & Privacy Recovery: ${passed}/${tests.length} tests passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
