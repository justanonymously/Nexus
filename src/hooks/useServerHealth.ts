import { useCallback, useEffect, useRef, useState } from 'react';
import { refreshBackendAuthStatus } from '../core/apiAuth';
import { apiUrl, getApiBaseUrl, setApiBaseUrl } from '../core/nativeBridge';
import type { SystemStatusResponse } from '../core/types';

export type ServerConnectionStatus = 'online' | 'offline' | 'checking';

export interface ServerHealthState {
  status: ServerConnectionStatus;
  backendUrl: string;
  isCustomUrl: boolean;
  lastCheckedAt: number | null;
  errorReason: string | null;
  geminiReady: boolean;
  retryAttempt: number;
}

// Global cached state for fast synchronous queries from non-React modules
let _currentStatus: ServerConnectionStatus = 'checking';
let _lastCheckTime: number = 0;

export function isServerOnlineSync(): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  return _currentStatus === 'online';
}

export function getServerStatusSync(): ServerConnectionStatus {
  return _currentStatus;
}

const BACKOFF_DELAYS = [4000, 8000, 16000, 30000, 60000]; // ms
const NORMAL_POLL_INTERVAL = 30000; // 30s when online

export function useServerHealth() {
  const [health, setHealth] = useState<ServerHealthState>(() => ({
    status: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'checking',
    backendUrl: getApiBaseUrl(),
    isCustomUrl: Boolean(window.localStorage?.getItem('nexus_apk_server_url_v1')),
    lastCheckedAt: null,
    errorReason: null,
    geminiReady: false,
    retryAttempt: 0,
  }));

  const retryTimerRef = useRef<number | null>(null);
  const attemptRef = useRef(0);
  const isMountedRef = useRef(true);

  const checkHealth = useCallback(async (manual: boolean = false): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      _currentStatus = 'offline';
      setHealth((prev) => ({
        ...prev,
        status: 'offline',
        errorReason: 'Device is offline (no internet connection)',
        lastCheckedAt: Date.now(),
      }));
      return false;
    }

    if (manual) {
      setHealth((prev) => ({ ...prev, status: 'checking', errorReason: null }));
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6000);

    try {
      const endpoint = apiUrl('/api/system/status');
      const res = await fetch(endpoint, {
        signal: controller.signal,
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      window.clearTimeout(timeout);

      if (!res.ok) {
        throw new Error(`Server responded HTTP ${res.status}`);
      }

      const data = (await res.json()) as SystemStatusResponse;
      if (!isMountedRef.current) return true;

      _currentStatus = 'online';
      _lastCheckTime = Date.now();
      attemptRef.current = 0;

      setHealth((prev) => ({
        ...prev,
        status: 'online',
        lastCheckedAt: Date.now(),
        errorReason: null,
        geminiReady: Boolean(data.geminiKeyConfigured && data.serverOnline),
        retryAttempt: 0,
      }));
      void refreshBackendAuthStatus();
      return true;
    } catch (err) {
      window.clearTimeout(timeout);
      if (!isMountedRef.current) return false;

      const reason =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Connection timed out (backend taking too long to respond)'
          : err instanceof Error
            ? err.message
            : 'Server unreachable';

      _currentStatus = 'offline';
      _lastCheckTime = Date.now();
      const nextAttempt = attemptRef.current + 1;
      attemptRef.current = nextAttempt;

      setHealth((prev) => ({
        ...prev,
        status: 'offline',
        lastCheckedAt: Date.now(),
        errorReason: reason,
        geminiReady: false,
        retryAttempt: nextAttempt,
      }));
      return false;
    }
  }, []);

  const scheduleNextCheck = useCallback(() => {
    if (retryTimerRef.current) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (!isMountedRef.current) return;

    const isOffline = _currentStatus === 'offline';
    const delay = isOffline
      ? BACKOFF_DELAYS[Math.min(attemptRef.current, BACKOFF_DELAYS.length - 1)]
      : NORMAL_POLL_INTERVAL;

    retryTimerRef.current = window.setTimeout(async () => {
      if (!isMountedRef.current) return;
      await checkHealth(false);
      if (isMountedRef.current) {
        scheduleNextCheck();
      }
    }, delay);
  }, [checkHealth]);

  const retryNow = useCallback(async () => {
    attemptRef.current = 0;
    const ok = await checkHealth(true);
    if (isMountedRef.current) {
      scheduleNextCheck();
    }
    return ok;
  }, [checkHealth, scheduleNextCheck]);

  const updateBackendUrl = useCallback(
    (newUrl: string): { ok: boolean; error?: string } => {
      const saveResult = setApiBaseUrl(newUrl);
      if (!saveResult.ok) {
        return { ok: false, error: saveResult.error };
      }
      const updatedUrl = getApiBaseUrl();
      setHealth((prev) => ({
        ...prev,
        backendUrl: updatedUrl,
        isCustomUrl: Boolean(saveResult.normalized),
      }));
      attemptRef.current = 0;
      void checkHealth(true).then(() => {
        if (isMountedRef.current) scheduleNextCheck();
      });
      return { ok: true };
    },
    [checkHealth, scheduleNextCheck]
  );

  const resetToDefaultUrl = useCallback(() => {
    setApiBaseUrl('');
    const updatedUrl = getApiBaseUrl();
    setHealth((prev) => ({
      ...prev,
      backendUrl: updatedUrl,
      isCustomUrl: false,
    }));
    attemptRef.current = 0;
    void checkHealth(true).then(() => {
      if (isMountedRef.current) scheduleNextCheck();
    });
  }, [checkHealth, scheduleNextCheck]);

  useEffect(() => {
    isMountedRef.current = true;
    void checkHealth(true).then(() => {
      if (isMountedRef.current) scheduleNextCheck();
    });

    const handleOnline = () => {
      attemptRef.current = 0;
      void checkHealth(true).then(() => {
        if (isMountedRef.current) scheduleNextCheck();
      });
    };
    const handleOffline = () => {
      _currentStatus = 'offline';
      setHealth((prev) => ({
        ...prev,
        status: 'offline',
        errorReason: 'Device is offline',
        lastCheckedAt: Date.now(),
      }));
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      isMountedRef.current = false;
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [checkHealth, scheduleNextCheck]);

  return {
    ...health,
    retryNow,
    updateBackendUrl,
    resetToDefaultUrl,
  };
}
