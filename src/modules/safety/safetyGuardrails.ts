import { recordTimelineEvent } from '../timeline/timelineStore';

export interface PendingCriticalAction {
  id: string;
  type:
    | 'send-message'
    | 'delete-file'
    | 'make-payment'
    | 'app-install'
    | 'direct-call'
    | 'modify-credentials'
    | 'device-action';
  title: string;
  description: string;
  target: string;
  payload?: Record<string, unknown>;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
}

export interface ActionAuditLogEntry {
  id: string;
  actionType: string;
  title: string;
  target: string;
  status: 'confirmed' | 'rejected' | 'auto-allowed' | 'executed' | 'failed';
  timestamp: string;
  executedBy: 'user' | 'agent' | 'routine';
}

const AUDIT_LOGS_KEY = 'nexus_action_audit_logs_v1';
const APP_LOCK_SETTINGS_KEY = 'nexus_app_lock_settings_v1';
const APP_LOCK_ATTEMPTS_KEY = 'nexus_app_lock_attempts_v1';
const APP_LOCK_PBKDF2_ITERATIONS = 150_000;
const APP_LOCK_SCHEMA_VERSION = 2;

export interface AppLockSettings {
  schemaVersion?: number;
  enabled: boolean;
  pinHash?: string;
  pinSalt?: string;
  kdf?: 'pbkdf2-sha256';
  iterations?: number;
  pinLength?: number;
  /** Legacy pre-Stage-4 field — read only for transparent migration, never persisted. */
  pin?: string;
  biometricEnabled: boolean;
  requireOnResume: boolean;
}

export interface AppLockAttemptState {
  failedAttempts: number;
  lockedUntilMs: number;
  lastFailedAtMs: number;
}

export interface AppLockVerificationResult {
  ok: boolean;
  lockedOut: boolean;
  retryAfterMs: number;
  failedAttempts: number;
  message?: string;
}

let activeLegacyMigration: Promise<{ migrated: boolean; settings: AppLockSettings }> | null = null;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || normA.length !== normB.length || normA.length % 2 !== 0) {
    return false;
  }
  const bytesA = hexToBytes(normA);
  const bytesB = hexToBytes(normB);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function getSubtleCrypto(): SubtleCrypto | null {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.crypto?.subtle ?? null;
}

function generateSaltHex(byteLength = 16): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!cryptoObj?.getRandomValues) {
    throw new Error('Secure random generator is unavailable for App Lock PIN hashing.');
  }
  const bytes = new Uint8Array(byteLength);
  cryptoObj.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function deriveAppLockPinHash(
  pin: string,
  saltHex: string,
  iterations = APP_LOCK_PBKDF2_ITERATIONS
): Promise<string> {
  const subtle = getSubtleCrypto();
  if (!subtle) {
    throw new Error('WebCrypto PBKDF2 is unavailable in this environment.');
  }
  const encodedPin = new TextEncoder().encode(pin);
  const saltBytes = hexToBytes(saltHex);
  const saltBuffer = saltBytes.buffer.slice(
    saltBytes.byteOffset,
    saltBytes.byteOffset + saltBytes.byteLength
  ) as ArrayBuffer;
  const keyMaterial = await subtle.importKey('raw', encodedPin, 'PBKDF2', false, ['deriveBits']);
  const derivedBits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBuffer,
      iterations,
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derivedBits));
}

export function isValidAppLockPinFormat(pin: string): boolean {
  return /^\d{4,8}$/.test(pin);
}

export function hasStoredAppLockPin(settings: AppLockSettings): boolean {
  const hasV2 =
    typeof settings.pinHash === 'string' &&
    settings.pinHash.length >= 64 &&
    typeof settings.pinSalt === 'string' &&
    settings.pinSalt.length >= 32;
  const hasLegacy = typeof settings.pin === 'string' && isValidAppLockPinFormat(settings.pin);
  return hasV2 || hasLegacy;
}

export function isAppLockConfigured(settings: AppLockSettings): boolean {
  return Boolean(settings.enabled && hasStoredAppLockPin(settings));
}

function sanitizePersistedAppLock(settings: AppLockSettings): AppLockSettings {
  const pinLength =
    typeof settings.pinLength === 'number' && settings.pinLength >= 4 && settings.pinLength <= 8
      ? settings.pinLength
      : undefined;
  const iterations =
    typeof settings.iterations === 'number' && settings.iterations >= 100_000
      ? settings.iterations
      : APP_LOCK_PBKDF2_ITERATIONS;

  return {
    schemaVersion: APP_LOCK_SCHEMA_VERSION,
    enabled: Boolean(settings.enabled),
    pinHash: typeof settings.pinHash === 'string' && settings.pinHash ? settings.pinHash : undefined,
    pinSalt: typeof settings.pinSalt === 'string' && settings.pinSalt ? settings.pinSalt : undefined,
    kdf: settings.pinHash && settings.pinSalt ? 'pbkdf2-sha256' : undefined,
    iterations: settings.pinHash && settings.pinSalt ? iterations : undefined,
    pinLength,
    // BiometricPrompt hardware integration is not present in the current APK build.
    biometricEnabled: false,
    requireOnResume: Boolean(settings.requireOnResume),
  };
}

export function loadAppLockSettings(): AppLockSettings {
  try {
    const raw = window.localStorage.getItem(APP_LOCK_SETTINGS_KEY);
    if (!raw) {
      return {
        schemaVersion: APP_LOCK_SCHEMA_VERSION,
        enabled: false,
        biometricEnabled: false,
        requireOnResume: false,
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppLockSettings>;
    const legacyPin = typeof parsed.pin === 'string' ? parsed.pin : undefined;
    const pinHash = typeof parsed.pinHash === 'string' ? parsed.pinHash : undefined;
    const pinSalt = typeof parsed.pinSalt === 'string' ? parsed.pinSalt : undefined;
    const pinLength =
      typeof parsed.pinLength === 'number' && parsed.pinLength >= 4 && parsed.pinLength <= 8
        ? parsed.pinLength
        : legacyPin && isValidAppLockPinFormat(legacyPin)
          ? legacyPin.length
          : 4;

    const candidate: AppLockSettings = {
      schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1,
      enabled: Boolean(parsed.enabled),
      pinHash,
      pinSalt,
      kdf: pinHash && pinSalt ? 'pbkdf2-sha256' : undefined,
      iterations:
        typeof parsed.iterations === 'number' && parsed.iterations >= 100_000
          ? parsed.iterations
          : APP_LOCK_PBKDF2_ITERATIONS,
      pinLength,
      pin: legacyPin,
      biometricEnabled: false,
      requireOnResume: Boolean(parsed.requireOnResume),
    };
    candidate.enabled = isAppLockConfigured(candidate);
    return candidate;
  } catch {
    return {
      schemaVersion: APP_LOCK_SCHEMA_VERSION,
      enabled: false,
      biometricEnabled: false,
      requireOnResume: false,
    };
  }
}

export function saveAppLockSettings(settings: AppLockSettings): void {
  try {
    const sanitized = sanitizePersistedAppLock(settings);
    sanitized.enabled = isAppLockConfigured(sanitized);
    window.localStorage.setItem(APP_LOCK_SETTINGS_KEY, JSON.stringify(sanitized));
    window.dispatchEvent(new CustomEvent('nexus-applock-updated', { detail: sanitized }));
  } catch {
    // Ignore storage errors
  }
}

export function getAppLockAttemptState(nowMs = Date.now()): AppLockAttemptState {
  try {
    const raw = window.localStorage.getItem(APP_LOCK_ATTEMPTS_KEY);
    if (!raw) return { failedAttempts: 0, lockedUntilMs: 0, lastFailedAtMs: 0 };
    const parsed = JSON.parse(raw) as Partial<AppLockAttemptState>;
    const failedAttempts = Math.max(0, Number(parsed.failedAttempts) || 0);
    const lockedUntilMs = Math.max(0, Number(parsed.lockedUntilMs) || 0);
    const lastFailedAtMs = Math.max(0, Number(parsed.lastFailedAtMs) || 0);
    // Automatically expire old lockout timestamps after cooldown finishes while retaining failure count for progressive backoff until success.
    if (lockedUntilMs > 0 && nowMs >= lockedUntilMs && nowMs - lastFailedAtMs > 15 * 60 * 1000) {
      return { failedAttempts: 0, lockedUntilMs: 0, lastFailedAtMs: 0 };
    }
    return { failedAttempts, lockedUntilMs, lastFailedAtMs };
  } catch {
    return { failedAttempts: 0, lockedUntilMs: 0, lastFailedAtMs: 0 };
  }
}

function saveAppLockAttemptState(state: AppLockAttemptState): void {
  try {
    if (state.failedAttempts === 0 && state.lockedUntilMs === 0) {
      window.localStorage.removeItem(APP_LOCK_ATTEMPTS_KEY);
    } else {
      window.localStorage.setItem(APP_LOCK_ATTEMPTS_KEY, JSON.stringify(state));
    }
  } catch {
    // Ignore storage errors
  }
}

export function resetAppLockAttempts(): void {
  saveAppLockAttemptState({ failedAttempts: 0, lockedUntilMs: 0, lastFailedAtMs: 0 });
}

export function computeAppLockCooldownMs(failedAttempts: number): number {
  if (failedAttempts < 5) return 0;
  if (failedAttempts === 5) return 30_000;
  if (failedAttempts === 6) return 60_000;
  if (failedAttempts === 7) return 120_000;
  return 300_000;
}

export function getAppLockCooldownRemainingMs(nowMs = Date.now()): number {
  const state = getAppLockAttemptState(nowMs);
  return Math.max(0, state.lockedUntilMs - nowMs);
}

export async function migrateLegacyAppLockIfNeeded(): Promise<{
  migrated: boolean;
  settings: AppLockSettings;
}> {
  if (activeLegacyMigration) return activeLegacyMigration;
  activeLegacyMigration = (async () => {
    const current = loadAppLockSettings();
    if (typeof current.pin !== 'string') {
      return { migrated: false, settings: current };
    }

    const legacyPin = current.pin.trim();
    if (current.pinHash && current.pinSalt) {
      const cleaned = sanitizePersistedAppLock(current);
      saveAppLockSettings(cleaned);
      return { migrated: true, settings: cleaned };
    }

    if (!isValidAppLockPinFormat(legacyPin)) {
      const disabled = sanitizePersistedAppLock({
        ...current,
        enabled: false,
        pinHash: undefined,
        pinSalt: undefined,
      });
      saveAppLockSettings(disabled);
      return { migrated: true, settings: disabled };
    }

    const salt = generateSaltHex(16);
    const hash = await deriveAppLockPinHash(legacyPin, salt, APP_LOCK_PBKDF2_ITERATIONS);
    const migrated: AppLockSettings = sanitizePersistedAppLock({
      ...current,
      schemaVersion: APP_LOCK_SCHEMA_VERSION,
      enabled: Boolean(current.enabled),
      pinHash: hash,
      pinSalt: salt,
      kdf: 'pbkdf2-sha256',
      iterations: APP_LOCK_PBKDF2_ITERATIONS,
      pinLength: legacyPin.length,
    });
    saveAppLockSettings(migrated);
    return { migrated: true, settings: migrated };
  })();

  try {
    return await activeLegacyMigration;
  } finally {
    activeLegacyMigration = null;
  }
}

export async function setAppLockPin(
  pin: string,
  options?: { enabled?: boolean; requireOnResume?: boolean }
): Promise<AppLockSettings> {
  const cleanPin = pin.trim();
  if (!isValidAppLockPinFormat(cleanPin)) {
    throw new Error('PIN must be 4 to 8 numeric digits.');
  }
  const current = loadAppLockSettings();
  const salt = generateSaltHex(16);
  const hash = await deriveAppLockPinHash(cleanPin, salt, APP_LOCK_PBKDF2_ITERATIONS);
  const next = sanitizePersistedAppLock({
    schemaVersion: APP_LOCK_SCHEMA_VERSION,
    enabled: options?.enabled ?? true,
    pinHash: hash,
    pinSalt: salt,
    kdf: 'pbkdf2-sha256',
    iterations: APP_LOCK_PBKDF2_ITERATIONS,
    pinLength: cleanPin.length,
    biometricEnabled: false,
    requireOnResume: options?.requireOnResume ?? current.requireOnResume,
  });
  saveAppLockSettings(next);
  resetAppLockAttempts();
  return next;
}

export async function verifyAppLockPin(
  candidatePin: string,
  nowMs = Date.now()
): Promise<AppLockVerificationResult> {
  const state = getAppLockAttemptState(nowMs);
  const remaining = Math.max(0, state.lockedUntilMs - nowMs);
  if (remaining > 0) {
    const secs = Math.ceil(remaining / 1000);
    return {
      ok: false,
      lockedOut: true,
      retryAfterMs: remaining,
      failedAttempts: state.failedAttempts,
      message: `Too many failed attempts. Try again in ${secs}s.`,
    };
  }

  let settings = loadAppLockSettings();
  if (typeof settings.pin === 'string' && (!settings.pinHash || !settings.pinSalt)) {
    try {
      const migrated = await migrateLegacyAppLockIfNeeded();
      settings = migrated.settings;
    } catch {
      // Fall through cleanly if WebCrypto migration cannot run yet
    }
  }

  const normalized = candidatePin.trim();
  let matched = false;
  if (settings.pinHash && settings.pinSalt) {
    const iterations =
      typeof settings.iterations === 'number' && settings.iterations >= 100_000
        ? settings.iterations
        : APP_LOCK_PBKDF2_ITERATIONS;
    const candidateHash = await deriveAppLockPinHash(normalized, settings.pinSalt, iterations);
    matched = timingSafeEqualHex(candidateHash, settings.pinHash);
  } else if (settings.pin && isValidAppLockPinFormat(settings.pin)) {
    // Only reached if WebCrypto could not migrate earlier
    matched = normalized === settings.pin;
  }

  if (matched) {
    resetAppLockAttempts();
    return { ok: true, lockedOut: false, retryAfterMs: 0, failedAttempts: 0 };
  }

  const failedAttempts = state.failedAttempts + 1;
  const cooldownMs = computeAppLockCooldownMs(failedAttempts);
  const lockedUntilMs = cooldownMs > 0 ? nowMs + cooldownMs : 0;
  saveAppLockAttemptState({
    failedAttempts,
    lockedUntilMs,
    lastFailedAtMs: nowMs,
  });

  if (cooldownMs > 0) {
    return {
      ok: false,
      lockedOut: true,
      retryAfterMs: cooldownMs,
      failedAttempts,
      message: `Too many failed attempts. Locked for ${Math.ceil(cooldownMs / 1000)}s.`,
    };
  }

  const attemptsUntilLock = Math.max(1, 5 - failedAttempts);
  return {
    ok: false,
    lockedOut: false,
    retryAfterMs: 0,
    failedAttempts,
    message: `Incorrect PIN (${attemptsUntilLock} ${attemptsUntilLock === 1 ? 'attempt' : 'attempts'} left before cooldown).`,
  };
}

export function loadAuditLogs(): ActionAuditLogEntry[] {
  try {
    const raw = window.localStorage.getItem(AUDIT_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ActionAuditLogEntry[];
    return Array.isArray(parsed) ? parsed.slice(0, 100) : [];
  } catch {
    return [];
  }
}

export function clearAuditLogs(): void {
  try {
    window.localStorage.removeItem(AUDIT_LOGS_KEY);
    window.dispatchEvent(new CustomEvent('nexus-audit-updated'));
  } catch {
    // Ignore storage errors
  }
}

export function recordAuditLog(entry: Omit<ActionAuditLogEntry, 'id' | 'timestamp'>): void {
  try {
    const existing = loadAuditLogs();
    const newEntry: ActionAuditLogEntry = {
      ...entry,
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }),
    };
    const updated = [newEntry, ...existing].slice(0, 100);
    window.localStorage.setItem(AUDIT_LOGS_KEY, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('nexus-audit-updated'));
    recordTimelineEvent({
      category: entry.status === 'rejected' || entry.status === 'failed' ? 'error' : 'device',
      status:
        entry.status === 'rejected'
          ? 'cancelled'
          : entry.status === 'failed'
            ? 'failure'
            : 'success',
      title: `Trust: ${entry.title}`,
      summary: `${entry.actionType} · status=${entry.status} · by=${entry.executedBy}`,
      source: 'SafetyGuardrails',
      metadata: {
        actionType: entry.actionType,
        trustStatus: entry.status,
        executedBy: entry.executedBy,
      },
    });
  } catch {
    // Ignore storage errors
  }
}

export function subscribeAuditLogs(onChange: (logs: ActionAuditLogEntry[]) => void): () => void {
  const handler = () => onChange(loadAuditLogs());
  window.addEventListener('nexus-audit-updated', handler);
  return () => window.removeEventListener('nexus-audit-updated', handler);
}

/**
 * Classify whether a natural language command or agent action touches a
 * sensitive guardrail category (messages, deletions, payments, app install/uninstall, credentials).
 */
export function detectSensitiveAction(text: string): {
  sensitive: boolean;
  type?: PendingCriticalAction['type'];
  label?: string;
} {
  const lower = text.toLowerCase();
  if (/\b(delete|remove|erase)\s+(file|folder|document|photo|video|data|note)\b/.test(lower)) {
    return { sensitive: true, type: 'delete-file', label: 'File Deletion' };
  }
  if (/\b(pay|send\s+money|transfer|buy|purchase|checkout|upi)\b/.test(lower)) {
    return { sensitive: true, type: 'make-payment', label: 'Payment / Purchase' };
  }
  if (/\b(install|uninstall|delete\s+app)\b/.test(lower)) {
    return { sensitive: true, type: 'app-install', label: 'App Install / Uninstall' };
  }
  if (/\b(change\s+password|reset\s+password|update\s+pin|modify\s+credential)\b/.test(lower)) {
    return { sensitive: true, type: 'modify-credentials', label: 'Security Credential Change' };
  }
  if (/\b(send\s+(whatsapp|sms|text|message|email))\b/.test(lower)) {
    return { sensitive: true, type: 'send-message', label: 'Outgoing Message' };
  }
  return { sensitive: false };
}

export type TrustLevel = 1 | 2 | 3; // 1: Preauthorized, 2: Conditional, 3: Explicit Approval

export interface TrustCapabilityRule {
  id: string;
  label: string;
  description: string;
  level: TrustLevel;
  defaultLevel: TrustLevel;
  reversible: boolean;
}

const TRUST_POLICY_KEY = 'nexus_smart_trust_policy_v1';

export const DEFAULT_TRUST_RULES: TrustCapabilityRule[] = [
  {
    id: 'open-apps',
    label: 'Open Apps & Deep Links',
    description: 'Launch apps, URLs, YouTube, Spotify, Roblox, and Maps.',
    level: 1,
    defaultLevel: 1,
    reversible: true,
  },
  {
    id: 'memory-update',
    label: 'Auto-Save Memories & Preferences',
    description: 'Learn durable user preferences, facts, and workflow corrections.',
    level: 1,
    defaultLevel: 1,
    reversible: true,
  },
  {
    id: 'macros-routines',
    label: 'Approved Macros & Routines',
    description: 'Run user-approved multi-step routines and device toggles.',
    level: 1,
    defaultLevel: 1,
    reversible: true,
  },
  {
    id: 'send-message',
    label: 'Send Messages (WhatsApp / SMS)',
    description: 'Compose and dispatch messages to contacts.',
    level: 2,
    defaultLevel: 2,
    reversible: false,
  },
  {
    id: 'system-settings',
    label: 'Modify Device Settings',
    description: 'Change volume, brightness, torch, or wireless settings.',
    level: 2,
    defaultLevel: 2,
    reversible: true,
  },
  {
    id: 'app-install',
    label: 'App Install / Uninstall',
    description: 'Trigger package installation or removal flows.',
    level: 3,
    defaultLevel: 3,
    reversible: false,
  },
  {
    id: 'delete-file',
    label: 'Delete Files or Data',
    description: 'Delete local documents, media, or saved backups.',
    level: 3,
    defaultLevel: 3,
    reversible: false,
  },
  {
    id: 'make-payment',
    label: 'Financial Transactions & Purchases',
    description: 'Payments, UPI transfers, or store purchases.',
    level: 3,
    defaultLevel: 3,
    reversible: false,
  },
  {
    id: 'modify-credentials',
    label: 'Security & Password Changes',
    description: 'Change PINs, credentials, or lock policies.',
    level: 3,
    defaultLevel: 3,
    reversible: false,
  },
];

export function loadTrustRules(): TrustCapabilityRule[] {
  try {
    const raw = window.localStorage.getItem(TRUST_POLICY_KEY);
    if (!raw) return DEFAULT_TRUST_RULES;
    const saved = JSON.parse(raw) as Record<string, TrustLevel>;
    return DEFAULT_TRUST_RULES.map((rule) => {
      const override = saved[rule.id];
      return override === 1 || override === 2 || override === 3
        ? { ...rule, level: override }
        : rule;
    });
  } catch {
    return DEFAULT_TRUST_RULES;
  }
}

export function saveTrustRuleLevel(ruleId: string, level: TrustLevel): TrustCapabilityRule[] {
  const current = loadTrustRules();
  const next = current.map((r) => (r.id === ruleId ? { ...r, level } : r));
  try {
    const map: Record<string, TrustLevel> = {};
    for (const r of next) map[r.id] = r.level;
    window.localStorage.setItem(TRUST_POLICY_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function resetTrustRules(): TrustCapabilityRule[] {
  try {
    window.localStorage.removeItem(TRUST_POLICY_KEY);
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_TRUST_RULES;
}

export interface TrustDecision {
  decision: 'allow' | 'confirm' | 'deny';
  level: TrustLevel;
  ruleId: string;
  reason: string;
}

export function mapActionTypeToTrustRuleId(type: PendingCriticalAction['type']): string {
  switch (type) {
    case 'send-message':
      return 'send-message';
    case 'delete-file':
      return 'delete-file';
    case 'make-payment':
      return 'make-payment';
    case 'app-install':
      return 'app-install';
    case 'modify-credentials':
      return 'modify-credentials';
    case 'direct-call':
      return 'send-message';
    case 'device-action':
      return 'device-action';
  }
}

export function shouldRequireApprovalForAction(
  type: PendingCriticalAction['type'],
  rulesOverride?: TrustCapabilityRule[]
): boolean {
  const rules = rulesOverride ?? loadTrustRules();
  const ruleId = mapActionTypeToTrustRuleId(type);
  const match = rules.find((r) => r.id === ruleId);
  if (!match) return true;
  return match.level === 2 || match.level === 3;
}

export function evaluateTrustDecision(params: {
  actionType: PendingCriticalAction['type'];
  osPermissionGranted?: boolean;
  conditionalApproved?: boolean;
  rulesOverride?: TrustCapabilityRule[];
}): TrustDecision {
  const rules = params.rulesOverride ?? loadTrustRules();
  const ruleId = mapActionTypeToTrustRuleId(params.actionType);
  const rule = rules.find((r) => r.id === ruleId);
  const level: TrustLevel = rule?.level ?? 3;

  // Android OS permission is strictly independent and never bypassed
  if (params.osPermissionGranted === false) {
    return {
      decision: 'deny',
      level,
      ruleId,
      reason: `Blocked: required Android OS permission for "${rule?.label ?? params.actionType}" is not granted.`,
    };
  }

  // L3 always requires explicit approval
  if (level === 3) {
    return {
      decision: 'confirm',
      level,
      ruleId,
      reason: `Trust Level 3 (${rule?.label ?? params.actionType}) requires explicit owner confirmation before execution.`,
    };
  }

  // L2 executes automatically only if conditional approval is active; otherwise prompts
  if (level === 2) {
    if (params.conditionalApproved) {
      return {
        decision: 'allow',
        level,
        ruleId,
        reason: `Trust Level 2 (${rule?.label ?? params.actionType}) allowed by preconfigured condition.`,
      };
    }
    return {
      decision: 'confirm',
      level,
      ruleId,
      reason: `Trust Level 2 (${rule?.label ?? params.actionType}) requires confirmation because no active pre-approval condition matched.`,
    };
  }

  // L1 preauthorized reversible operation
  return {
    decision: 'allow',
    level: 1,
    ruleId,
    reason: `Trust Level 1 (${rule?.label ?? params.actionType}) is preauthorized for automatic execution.`,
  };
}


