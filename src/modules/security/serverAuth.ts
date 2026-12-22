import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export type BackendAuthMode = 'env-key' | 'claimed-passphrase' | 'unclaimed';

export interface ServerAuthStatus {
  authRequired: boolean;
  configured: boolean;
  needsClaim: boolean;
  mode: BackendAuthMode;
  authenticated: boolean;
}

export interface IssuedAuthToken {
  token: string;
  expiresAt: number;
  mode: BackendAuthMode;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

interface ClaimedPassphraseRecord {
  saltHex: string;
  hashHex: string;
}

const DEFAULT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_PASSPHRASE_LENGTH = 8;
const MAX_PASSPHRASE_LENGTH = 128;

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function fromBase64Url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function timingSafeCompareSecrets(candidate: string, expected: string, hmacKey: Buffer): boolean {
  // Hash both values with a keyed HMAC so comparison length is fixed and timing does not leak length.
  const a = crypto.createHmac('sha256', hmacKey).update(candidate, 'utf8').digest();
  const b = crypto.createHmac('sha256', hmacKey).update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  const match = trimmed.match(/^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i);
  return match ? match[1] : null;
}

export function isLocalDevOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:') return false;
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

export function isAllowedCorsOrigin(
  origin: string | undefined,
  options?: { appUrl?: string; isProduction?: boolean }
): boolean {
  if (!origin || typeof origin !== 'string') return false;
  const normalizedOrigin = origin.trim();
  if (!normalizedOrigin) return false;

  if (
    normalizedOrigin === 'https://appassets.androidplatform.net' ||
    normalizedOrigin === 'https://nexus-personal-assistant.ai.studio'
  ) {
    return true;
  }

  if (isLocalDevOrigin(normalizedOrigin)) {
    if (!options?.isProduction || process.env.ALLOW_LOCALHOST_CORS === 'true') {
      return true;
    }
  }

  if (!options?.isProduction && normalizedOrigin === 'capacitor://localhost') {
    return true;
  }

  const configuredAppUrl = options?.appUrl?.trim();
  if (configuredAppUrl) {
    try {
      const allowedAppOrigin = new URL(configuredAppUrl).origin;
      if (normalizedOrigin === allowedAppOrigin) {
        return true;
      }
    } catch {
      // Ignore invalid APP_URL env value
    }
  }

  return false;
}

export function getClientIpKey(req: Pick<Request, 'ip' | 'socket'>): string {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(ip).slice(0, 64);
}

export function createServerAuthManager(env: NodeJS.ProcessEnv = process.env) {
  const configuredEnvKey = (env.NEXUS_ACCESS_KEY ?? '').trim();
  const rawSessionSecret = (env.NEXUS_SESSION_SECRET ?? '').trim();
  const sessionSecret = rawSessionSecret
    ? crypto.createHash('sha256').update(rawSessionSecret, 'utf8').digest()
    : crypto.randomBytes(32);

  let claimedRecord: ClaimedPassphraseRecord | null = null;
  const revokedJtis = new Map<string, number>();
  const rateBuckets = new Map<string, RateBucket>();

  function getMode(): BackendAuthMode {
    if (configuredEnvKey.length > 0) return 'env-key';
    if (claimedRecord !== null) return 'claimed-passphrase';
    return 'unclaimed';
  }

  function isConfigured(): boolean {
    return getMode() !== 'unclaimed';
  }

  function pruneExpiredState(nowMs = Date.now()): void {
    for (const [jti, exp] of revokedJtis.entries()) {
      if (exp <= nowMs) revokedJtis.delete(jti);
    }
    for (const [key, bucket] of rateBuckets.entries()) {
      if (bucket.resetAt <= nowMs) rateBuckets.delete(key);
    }
  }

  function consumeRateLimit(
    bucketKey: string,
    maxRequests: number,
    windowMs: number,
    nowMs = Date.now()
  ): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
    pruneExpiredState(nowMs);
    const existing = rateBuckets.get(bucketKey);
    if (!existing || existing.resetAt <= nowMs) {
      rateBuckets.set(bucketKey, { count: 1, resetAt: nowMs + windowMs });
      return {
        allowed: true,
        retryAfterSeconds: Math.ceil(windowMs / 1000),
        remaining: Math.max(0, maxRequests - 1),
      };
    }

    if (existing.count >= maxRequests) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
        remaining: 0,
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
      remaining: Math.max(0, maxRequests - existing.count),
    };
  }

  function clearRateLimit(bucketKey: string): void {
    rateBuckets.delete(bucketKey);
  }

  function issueToken(nowMs = Date.now(), ttlMs = DEFAULT_TOKEN_TTL_MS): IssuedAuthToken {
    const expiresAt = nowMs + ttlMs;
    const payload = {
      sub: 'owner',
      jti: crypto.randomBytes(12).toString('hex'),
      iat: nowMs,
      exp: expiresAt,
      mode: getMode(),
    };
    const encodedPayload = toBase64Url(JSON.stringify(payload));
    const sig = crypto
      .createHmac('sha256', sessionSecret)
      .update(encodedPayload, 'utf8')
      .digest();
    return {
      token: `${encodedPayload}.${toBase64Url(sig)}`,
      expiresAt,
      mode: getMode(),
    };
  }

  function verifyToken(
    token: string | null | undefined,
    nowMs = Date.now()
  ): { valid: boolean; jti?: string; expiresAt?: number; code?: string; message?: string } {
    if (!token || typeof token !== 'string') {
      return { valid: false, code: 'AUTH_REQUIRED', message: 'Backend session authentication required.' };
    }
    const parts = token.split('.');
    if (parts.length !== 2) {
      return { valid: false, code: 'INVALID_TOKEN', message: 'Malformed authentication token.' };
    }
    const [encodedPayload, encodedSig] = parts;
    if (!encodedPayload || !encodedSig) {
      return { valid: false, code: 'INVALID_TOKEN', message: 'Malformed authentication token.' };
    }

    const expectedSig = crypto
      .createHmac('sha256', sessionSecret)
      .update(encodedPayload, 'utf8')
      .digest();
    let providedSig: Buffer;
    try {
      providedSig = fromBase64Url(encodedSig);
    } catch {
      return { valid: false, code: 'INVALID_TOKEN', message: 'Invalid token encoding.' };
    }
    if (
      providedSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(providedSig, expectedSig)
    ) {
      return { valid: false, code: 'INVALID_TOKEN', message: 'Invalid backend authentication token.' };
    }

    try {
      const parsed = JSON.parse(fromBase64Url(encodedPayload).toString('utf8')) as {
        sub?: string;
        jti?: string;
        exp?: number;
      };
      if (parsed.sub !== 'owner' || typeof parsed.jti !== 'string' || typeof parsed.exp !== 'number') {
        return { valid: false, code: 'INVALID_TOKEN', message: 'Invalid token payload.' };
      }
      if (parsed.exp <= nowMs) {
        return { valid: false, code: 'TOKEN_EXPIRED', message: 'Backend session expired. Sign in again.' };
      }
      const revokedExp = revokedJtis.get(parsed.jti);
      if (revokedExp && revokedExp > nowMs) {
        return { valid: false, code: 'TOKEN_REVOKED', message: 'Backend session was signed out.' };
      }
      return { valid: true, jti: parsed.jti, expiresAt: parsed.exp };
    } catch {
      return { valid: false, code: 'INVALID_TOKEN', message: 'Unreadable token payload.' };
    }
  }

  function revokeToken(token: string | null | undefined): boolean {
    const verified = verifyToken(token);
    if (!verified.valid || !verified.jti || !verified.expiresAt) {
      return false;
    }
    revokedJtis.set(verified.jti, verified.expiresAt);
    return true;
  }

  function verifyPassphrase(candidate: string): boolean {
    if (typeof candidate !== 'string' || !candidate) return false;
    const mode = getMode();
    if (mode === 'env-key') {
      return timingSafeCompareSecrets(candidate, configuredEnvKey, sessionSecret);
    }
    if (mode === 'claimed-passphrase' && claimedRecord) {
      const derived = crypto.scryptSync(
        candidate,
        Buffer.from(claimedRecord.saltHex, 'hex'),
        32
      );
      const stored = Buffer.from(claimedRecord.hashHex, 'hex');
      return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
    }
    return false;
  }

  function claimOwnerPassphrase(
    passphrase: string,
    nowMs = Date.now()
  ): { ok: true; session: IssuedAuthToken } | { ok: false; status: number; code: string; message: string } {
    if (getMode() !== 'unclaimed') {
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_CONFIGURED',
        message: 'Backend access passphrase is already configured. Sign in instead.',
      };
    }
    const clean = typeof passphrase === 'string' ? passphrase.trim() : '';
    if (clean.length < MIN_PASSPHRASE_LENGTH || clean.length > MAX_PASSPHRASE_LENGTH) {
      return {
        ok: false,
        status: 400,
        code: 'WEAK_PASSPHRASE',
        message: `Backend owner passphrase must be ${MIN_PASSPHRASE_LENGTH} to ${MAX_PASSPHRASE_LENGTH} characters.`,
      };
    }

    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(clean, salt, 32);
    claimedRecord = {
      saltHex: salt.toString('hex'),
      hashHex: hash.toString('hex'),
    };
    return { ok: true, session: issueToken(nowMs) };
  }

  function loginWithPassphrase(
    passphrase: string,
    clientKey: string,
    nowMs = Date.now()
  ): { ok: true; session: IssuedAuthToken } | { ok: false; status: number; code: string; message: string; retryAfterSeconds?: number } {
    if (getMode() === 'unclaimed') {
      return {
        ok: false,
        status: 403,
        code: 'AUTH_NOT_CLAIMED',
        message: 'Backend owner passphrase has not been claimed yet. Complete first-run setup.',
      };
    }
    const rate = consumeRateLimit(`auth-login:${clientKey}`, 8, 10 * 60 * 1000, nowMs);
    if (!rate.allowed) {
      return {
        ok: false,
        status: 429,
        code: 'AUTH_RATE_LIMITED',
        message: `Too many authentication attempts. Try again in ${rate.retryAfterSeconds}s.`,
        retryAfterSeconds: rate.retryAfterSeconds,
      };
    }

    if (!verifyPassphrase(typeof passphrase === 'string' ? passphrase.trim() : '')) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid backend access passphrase or key.',
      };
    }

    clearRateLimit(`auth-login:${clientKey}`);
    return { ok: true, session: issueToken(nowMs) };
  }

  function getStatus(req?: Pick<Request, 'headers'>): ServerAuthStatus {
    const token = extractBearerToken(req?.headers?.authorization);
    const verified = token ? verifyToken(token) : { valid: false };
    return {
      authRequired: true,
      configured: isConfigured(),
      needsClaim: getMode() === 'unclaimed',
      mode: getMode(),
      authenticated: Boolean(verified.valid),
    };
  }

  function requireBackendAuth(req: Request, res: Response, next: NextFunction): void {
    const mode = getMode();
    if (mode === 'unclaimed') {
      res.status(401).json({
        code: 'AUTH_NOT_CLAIMED',
        message: 'Backend owner passphrase must be claimed before calling protected AI APIs.',
      });
      return;
    }

    const token = extractBearerToken(req.headers.authorization);
    const verified = verifyToken(token);
    if (!verified.valid) {
      res.status(401).json({
        code: verified.code ?? 'AUTH_REQUIRED',
        message: verified.message ?? 'Valid Bearer token required.',
      });
      return;
    }

    next();
  }

  function apiRateLimiter(maxRequests = 60, windowMs = 60_000) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const clientKey = getClientIpKey(req);
      const token = extractBearerToken(req.headers.authorization);
      const identity = token ? `${clientKey}:${token.slice(-12)}` : clientKey;
      const result = consumeRateLimit(`api:${identity}`, maxRequests, windowMs);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        res.status(429).json({
          code: 'RATE_LIMITED',
          message: `Too many API requests. Retry in ${result.retryAfterSeconds}s.`,
        });
        return;
      }
      next();
    };
  }

  return {
    getMode,
    isConfigured,
    getStatus,
    claimOwnerPassphrase,
    loginWithPassphrase,
    issueToken,
    verifyToken,
    revokeToken,
    consumeRateLimit,
    requireBackendAuth,
    apiRateLimiter,
  };
}
