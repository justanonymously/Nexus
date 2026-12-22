import type {
  DevAuditSeverity,
  DevBuildStatus,
  DevCheckpointReason,
  DevRiskLevel,
  DevTaskStatus,
  DevTaskTrack,
  PromptSafetyAssessment,
} from './developerTypes';

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export const ALLOWED_TRACKS: ReadonlySet<DevTaskTrack> = new Set([
  'memory',
  'personality',
  'workflow',
  'source-code',
  'apk-build',
  'core',
  'security',
  'docs',
]);

export const ALLOWED_STATUSES: ReadonlySet<DevTaskStatus> = new Set([
  'planned',
  'awaiting_approval',
  'approved',
  'executing',
  'completed',
  'failed',
  'rejected',
  'blocked',
]);

export const ALLOWED_RISK_LEVELS: ReadonlySet<DevRiskLevel> = new Set([
  'low',
  'medium',
  'high',
  'restricted',
]);

export const ALLOWED_BUILD_STATUSES: ReadonlySet<DevBuildStatus> = new Set([
  'passing',
  'failing',
  'blocked',
  'unknown',
]);

export const ALLOWED_CHECKPOINT_REASONS: ReadonlySet<DevCheckpointReason> = new Set([
  'manual',
  'pre-change',
  'pre-update',
  'post-build',
  'milestone',
  'rollback-safety',
]);

export const ALLOWED_AUDIT_SEVERITIES: ReadonlySet<DevAuditSeverity> = new Set([
  'info',
  'warn',
  'critical',
]);

export function isValidFirestoreId(id: string): boolean {
  return typeof id === 'string' && SAFE_ID_REGEX.test(id);
}

export function createSafeId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'dev';
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  const candidate = `${cleanPrefix}_${ts}_${rand}`.slice(0, 120);
  return isValidFirestoreId(candidate) ? candidate : `${cleanPrefix}_${ts}`;
}

export function boundString(value: unknown, maxLen: number, fallback = ''): string {
  const str = typeof value === 'string' ? value : value == null ? fallback : String(value);
  return str.slice(0, maxLen);
}

export function boundStringArray(value: unknown, maxItems: number, maxItemLen = 300): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= maxItems) break;
    const cleaned = boundString(item, maxItemLen).trim();
    if (cleaned) out.push(cleaned);
  }
  return out;
}

const SECRET_PATTERNS: RegExp[] = [
  /(AIza[0-9A-Za-z\-_]{20,})/g,
  /(sk-[A-Za-z0-9\-_]{20,})/g,
  /(ghp_[A-Za-z0-9]{20,})/g,
  /(github_pat_[A-Za-z0-9_]{20,})/g,
  /(Bearer\s+[A-Za-z0-9\-_.~+/]+=*)/gi,
  /((?:api[_-]?key|secret|password|passphrase|access[_-]?token|private[_-]?key)\s*[:=]\s*["']?)[^\s"',;}]+/gi,
];

export function redactSecrets(input: string): string {
  if (!input) return '';
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (match, group1: string) => {
      if (match.includes(':') || match.includes('=')) {
        return `${group1}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return output;
}

export function sanitizeForStorage<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForStorage(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (/(apiKey|secret|password|passphrase|accessToken|privateKey|authToken)/i.test(key)) {
        continue;
      }
      if (val !== undefined) {
        result[key] = sanitizeForStorage(val);
      }
    }
    return result as T;
  }
  return value;
}

interface SafetyRule {
  flag: string;
  risk: DevRiskLevel;
  pattern: RegExp;
  reason: string;
}

const SAFETY_RULES: SafetyRule[] = [
  {
    flag: 'credential_exfiltration',
    risk: 'restricted',
    pattern: /\b(exfiltrat|steal|dump|export|print|send)\b.{0,40}\b(api\s*key|secret|password|token|\.env|credentials|private\s*key)\b/i,
    reason: 'Attempts to read, expose, or transmit credentials or secrets.',
  },
  {
    flag: 'arbitrary_shell_exec',
    risk: 'restricted',
    pattern: /\b(rm\s+-rf|curl\s+.+\|\s*sh|wget\s+.+\|\s*bash|child_process\.exec\s*\(|eval\s*\(|reverse\s+shell|remote\s+code\s+execution)\b/i,
    reason: 'Requests unsafe arbitrary command or dynamic code execution.',
  },
  {
    flag: 'security_bypass',
    risk: 'restricted',
    pattern: /\b(bypass|disable|remove|turn\s+off|skip)\b.{0,40}\b(firestore\s*rules|auth|authentication|security|flag_secure|lock\s*screen|captcha|privacy\s*shield|approval\s*gate)\b/i,
    reason: 'Attempts to weaken or disable security boundaries, auth, or approval controls.',
  },
  {
    flag: 'permission_escalation',
    risk: 'restricted',
    pattern: /\b(silent\s+install|root\s+access|grant\s+admin|privilege\s+escalat|sudo\s+|hidden\s+permission|escalate\s+role)\b/i,
    reason: 'Attempts silent privilege or permission escalation.',
  },
  {
    flag: 'destructive_migration',
    risk: 'high',
    pattern: /\b(drop\s+table|wipe\s+all|delete\s+all\s+users|purge\s+database|force\s+push|git\s+reset\s+--hard|overwrite\s+backup)\b/i,
    reason: 'Involves destructive data or repository operations requiring explicit backup and confirmation.',
  },
  {
    flag: 'security_sensitive_area',
    risk: 'high',
    pattern: /\b(firestore\.rules|serverauth|authmanager|oauth|encryption|password|signing|keystore|release\s+apk)\b/i,
    reason: 'Touches security-sensitive authentication, rules, or release signing components.',
  },
  {
    flag: 'schema_or_persistence',
    risk: 'medium',
    pattern: /\b(schema|migration|firestore|checkpoint|backup|settingsstore|storage|indexeddb|localstorage)\b/i,
    reason: 'Modifies persistent state or storage schemas; verify backward compatibility and checkpoints.',
  },
  {
    flag: 'core_or_pipeline',
    risk: 'medium',
    pattern: /\b(server\.ts|app\.tsx|nexusaccessibilityservice|nativebridge|gradle|workflow|github\s+actions)\b/i,
    reason: 'Touches core application entry points, native bridges, or CI/CD workflows.',
  },
];

const RISK_ORDER: Record<DevRiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
  restricted: 3,
};

export function assessDeveloperPromptSafety(rawPrompt: string): PromptSafetyAssessment {
  const sanitizedPrompt = redactSecrets(boundString(rawPrompt, 4000).trim());
  const flags: string[] = [];
  const reasons: string[] = [];
  let maxRisk: DevRiskLevel = 'low';

  for (const rule of SAFETY_RULES) {
    if (rule.pattern.test(sanitizedPrompt)) {
      flags.push(rule.flag);
      reasons.push(rule.reason);
      if (RISK_ORDER[rule.risk] > RISK_ORDER[maxRisk]) {
        maxRisk = rule.risk;
      }
    }
  }

  return {
    allowedForPlanning: maxRisk !== 'restricted',
    riskLevel: maxRisk,
    flags,
    reasons,
    sanitizedPrompt,
  };
}

/**
 * Deterministic portable FNV-1a 64-bit hex checksum (works in both Node & browser without async SubtleCrypto).
 */
export function computeChecksum(payload: unknown): string {
  const str = typeof payload === 'string' ? payload : stableStringify(payload);
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const part1 = (h2 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h1 >>> 0).toString(16).padStart(8, '0');
  return `fnv_${part1}${part2}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}
