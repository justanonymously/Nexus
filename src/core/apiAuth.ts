import { apiUrl } from './nativeBridge.ts';

export interface BackendAuthSnapshot {
  authenticated: boolean;
  configured: boolean;
  needsClaim: boolean;
  mode: 'env-key' | 'claimed-passphrase' | 'unclaimed' | 'unknown';
  promptOpen: boolean;
  promptReason: string | null;
}

// Stored strictly in JS memory — NEVER persisted to localStorage, sessionStorage, or URLs.
let inMemoryToken: string | null = null;
let inMemoryExpiresAt = 0;

let snapshot: BackendAuthSnapshot = {
  authenticated: false,
  configured: false,
  needsClaim: false,
  mode: 'unknown',
  promptOpen: false,
  promptReason: null,
};

const listeners = new Set<(state: BackendAuthSnapshot) => void>();

function emitSnapshot(): void {
  const current = { ...snapshot };
  listeners.forEach((cb) => {
    try {
      cb(current);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function getBackendAccessToken(): string | null {
  if (!inMemoryToken) return null;
  if (inMemoryExpiresAt > 0 && Date.now() >= inMemoryExpiresAt) {
    inMemoryToken = null;
    inMemoryExpiresAt = 0;
    snapshot = { ...snapshot, authenticated: false };
    emitSnapshot();
    return null;
  }
  return inMemoryToken;
}

export function hasBackendAccessToken(): boolean {
  return Boolean(getBackendAccessToken());
}

export function setBackendAccessToken(token: string | null, expiresAt = 0): void {
  inMemoryToken = token && token.trim() ? token.trim() : null;
  inMemoryExpiresAt = inMemoryToken ? expiresAt : 0;
  snapshot = {
    ...snapshot,
    authenticated: Boolean(inMemoryToken),
    promptOpen: inMemoryToken ? false : snapshot.promptOpen,
    promptReason: inMemoryToken ? null : snapshot.promptReason,
  };
  emitSnapshot();
}

export function clearBackendAccessToken(): void {
  inMemoryToken = null;
  inMemoryExpiresAt = 0;
  snapshot = { ...snapshot, authenticated: false };
  emitSnapshot();
}

export function getApiAuthHeaders(extraHeaders?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  const token = getBackendAccessToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export function getBackendAuthSnapshot(): BackendAuthSnapshot {
  return { ...snapshot };
}

export function subscribeBackendAuth(listener: (state: BackendAuthSnapshot) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openBackendAuthPrompt(reason?: string): void {
  snapshot = {
    ...snapshot,
    promptOpen: true,
    promptReason: reason ?? snapshot.promptReason ?? 'Unlock backend API session to use Gemini AI and TTS.',
  };
  emitSnapshot();
}

export function closeBackendAuthPrompt(): void {
  snapshot = {
    ...snapshot,
    promptOpen: false,
    promptReason: null,
  };
  emitSnapshot();
}

export function handleBackendUnauthorized(code?: string, message?: string): void {
  inMemoryToken = null;
  inMemoryExpiresAt = 0;
  snapshot = {
    ...snapshot,
    authenticated: false,
    needsClaim: code === 'AUTH_NOT_CLAIMED' ? true : snapshot.needsClaim,
    configured: code === 'AUTH_NOT_CLAIMED' ? false : snapshot.configured,
    promptOpen: true,
    promptReason:
      message ||
      (code === 'AUTH_NOT_CLAIMED'
        ? 'Create your single-user backend passphrase to activate protected AI APIs.'
        : 'Enter your backend access key/passphrase to authorize AI & voice requests.'),
  };
  emitSnapshot();
}

export async function refreshBackendAuthStatus(): Promise<BackendAuthSnapshot> {
  try {
    const res = await fetch(apiUrl('/api/auth/status'), {
      cache: 'no-store',
      headers: getApiAuthHeaders({ Accept: 'application/json' }),
    });
    if (!res.ok) return getBackendAuthSnapshot();
    const data = (await res.json()) as {
      configured?: boolean;
      needsClaim?: boolean;
      mode?: 'env-key' | 'claimed-passphrase' | 'unclaimed';
      authenticated?: boolean;
    };
    const isAuthed = Boolean(data.authenticated && getBackendAccessToken());
    if (!isAuthed && inMemoryToken) {
      inMemoryToken = null;
      inMemoryExpiresAt = 0;
    }
    snapshot = {
      ...snapshot,
      configured: Boolean(data.configured),
      needsClaim: Boolean(data.needsClaim),
      mode: data.mode ?? snapshot.mode,
      authenticated: isAuthed,
    };
    emitSnapshot();
  } catch {
    // Keep existing snapshot when offline
  }
  return getBackendAuthSnapshot();
}

export async function claimBackendOwnerPassphrase(passphrase: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  try {
    const res = await fetch(apiUrl('/api/auth/claim'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      expiresAt?: number;
      mode?: 'env-key' | 'claimed-passphrase';
      message?: string;
    };
    if (!res.ok || !data.token) {
      return { ok: false, error: data.message || `Claim failed (HTTP ${res.status}).` };
    }
    inMemoryToken = data.token;
    inMemoryExpiresAt = Number(data.expiresAt) || 0;
    snapshot = {
      authenticated: true,
      configured: true,
      needsClaim: false,
      mode: data.mode ?? 'claimed-passphrase',
      promptOpen: false,
      promptReason: null,
    };
    emitSnapshot();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error claiming backend passphrase.',
    };
  }
}

export async function loginBackendSession(passphrase: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  try {
    const res = await fetch(apiUrl('/api/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      expiresAt?: number;
      mode?: 'env-key' | 'claimed-passphrase';
      code?: string;
      message?: string;
    };
    if (!res.ok || !data.token) {
      if (data.code === 'AUTH_NOT_CLAIMED') {
        snapshot = { ...snapshot, needsClaim: true, configured: false };
        emitSnapshot();
      }
      return { ok: false, error: data.message || `Sign-in failed (HTTP ${res.status}).` };
    }
    inMemoryToken = data.token;
    inMemoryExpiresAt = Number(data.expiresAt) || 0;
    snapshot = {
      authenticated: true,
      configured: true,
      needsClaim: false,
      mode: data.mode ?? snapshot.mode,
      promptOpen: false,
      promptReason: null,
    };
    emitSnapshot();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error signing into backend.',
    };
  }
}

export async function logoutBackendSession(): Promise<void> {
  const token = getBackendAccessToken();
  clearBackendAccessToken();
  if (!token) return;
  try {
    await fetch(apiUrl('/api/auth/logout'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Ignore network failures during logout
  }
}
