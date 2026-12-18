import { recordTimelineEvent } from '../timeline/timelineStore';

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


