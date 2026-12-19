/**
 * NEXUS Phase 4.5 — Memory Privacy & Integrity Utilities
 *
 * Filters secrets/credentials before anything enters Memory Vault so private keys,
 * tokens, passwords, PINs, or payment numbers are never persisted or injected into prompts.
 * Also provides deterministic non-cryptographic FNV-1a checksums for vault integrity checks.
 */

import type { MemoryEntry } from '../../core/types';

export interface SensitiveFilterResult {
  text: string;
  redacted: boolean;
  blocked: boolean;
  reason?: string;
  matchedCategories: string[];
}

const SECRET_RULES: { label: string; rx: RegExp; replacement: string }[] = [
  { label: 'google-api-key', rx: /\bAIza[0-9A-Za-z\-_]{20,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { label: 'groq-api-key', rx: /\bgsk_[A-Za-z0-9]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  {
    label: 'provider-token',
    rx: /\b(?:sk|pk|rk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9\-_]{16,}\b/g,
    replacement: '[REDACTED_TOKEN]',
  },
  {
    label: 'bearer-token',
    rx: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: 'Bearer [REDACTED_TOKEN]',
  },
  {
    label: 'private-key-block',
    rx: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    label: 'credential-assignment',
    rx: /\b(password|passphrase|passwd|api[_\s-]?key|client[_\s-]?secret|secret|access[_\s-]?token|refresh[_\s-]?token|pin|otp|cvv)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    replacement: '$1=[REDACTED]',
  },
  {
    label: 'natural-language-secret',
    rx: /\b(my\s+(?:password|pin|passcode|otp|cvv|api\s*key|secret\s*key)\s+is)\s+([^\s.,;!?]{3,})/gi,
    replacement: '$1 [REDACTED]',
  },
  {
    label: 'card-number',
    rx: /\b(?:\d[ -]*?){13,19}\b/g,
    replacement: '[REDACTED_NUMBER]',
  },
];

const STANDALONE_SECRET_RE =
  /^(?:AIza[0-9A-Za-z\-_]{20,}|gsk_[A-Za-z0-9]{16,}|(?:sk|pk|rk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9\-_]{16,}|Bearer\s+[A-Za-z0-9\-._~+/]+=*)$/i;

const PURE_CREDENTIAL_STATEMENT_RE =
  /^(?:(?:my\s+)?(?:password|passcode|pin|otp|cvv|api[_\s-]?key|secret|token|client[_\s-]?secret)\s*(?:is|:|=)\s*\S+)[.!]?$/i;

export function filterSensitiveMemoryContent(raw: string): SensitiveFilterResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { text: '', redacted: false, blocked: false, matchedCategories: [] };
  }

  if (STANDALONE_SECRET_RE.test(trimmed)) {
    return {
      text: '[REDACTED]',
      redacted: true,
      blocked: true,
      reason: 'Raw credential/API key cannot be saved to Memory Vault.',
      matchedCategories: ['raw-secret'],
    };
  }

  if (PURE_CREDENTIAL_STATEMENT_RE.test(trimmed)) {
    return {
      text: '[REDACTED]',
      redacted: true,
      blocked: true,
      reason: 'Standalone password, PIN, OTP, or API key statement blocked for privacy.',
      matchedCategories: ['credential-statement'],
    };
  }

  let text = trimmed;
  let redacted = false;
  const matchedCategories: string[] = [];

  for (const rule of SECRET_RULES) {
    rule.rx.lastIndex = 0;
    const next = text.replace(rule.rx, rule.replacement);
    if (next !== text) {
      redacted = true;
      matchedCategories.push(rule.label);
      text = next;
    }
  }

  return {
    text,
    redacted,
    blocked: false,
    matchedCategories,
  };
}

/**
 * Deterministic 32-bit FNV-1a checksum encoded as 8-char hex string.
 * Fast, zero-dependency, works identically in browser & Node tests.
 */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function computeVaultChecksum(entries: MemoryEntry[]): string {
  const canonical = [...entries]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => `${e.id}|${e.category}|${e.version ?? 1}|${e.updatedAt}|${e.content.length}|${fnv1aHex(e.content)}`)
    .join('\n');
  return `v2-${fnv1aHex(canonical)}`;
}

export function estimateMemoryBytes(entries: MemoryEntry[]): number {
  try {
    return JSON.stringify(entries).length;
  } catch {
    return 0;
  }
}
