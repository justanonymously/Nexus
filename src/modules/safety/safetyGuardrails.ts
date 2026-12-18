export interface PendingCriticalAction {
  id: string;
  type:
    | 'send-message'
    | 'delete-file'
    | 'make-payment'
    | 'app-install'
    | 'direct-call'
    | 'modify-credentials';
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

export interface AppLockSettings {
  enabled: boolean;
  pin: string; // 4-6 digit string
  biometricEnabled: boolean;
  requireOnResume: boolean;
}

export function loadAppLockSettings(): AppLockSettings {
  try {
    const raw = window.localStorage.getItem(APP_LOCK_SETTINGS_KEY);
    if (!raw) {
      return { enabled: false, pin: '', biometricEnabled: false, requireOnResume: false };
    }
    const parsed = JSON.parse(raw) as Partial<AppLockSettings>;
    return {
      enabled: Boolean(parsed.enabled && parsed.pin && parsed.pin.length >= 4),
      pin: typeof parsed.pin === 'string' ? parsed.pin : '',
      biometricEnabled: Boolean(parsed.biometricEnabled),
      requireOnResume: Boolean(parsed.requireOnResume),
    };
  } catch {
    return { enabled: false, pin: '', biometricEnabled: false, requireOnResume: false };
  }
}

export function saveAppLockSettings(settings: AppLockSettings): void {
  try {
    window.localStorage.setItem(APP_LOCK_SETTINGS_KEY, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent('nexus-applock-updated', { detail: settings }));
  } catch {
    // Ignore storage errors
  }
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
