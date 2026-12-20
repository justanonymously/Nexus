/**
 * NEXUS Phase 5.6 — Dataset Privacy, Secret Rejection & PII Redaction
 *
 * Reuses `filterSensitiveMemoryContent` and `fnv1aHex` from Memory Vault
 * privacy utilities, and adds personal-data (PII) redaction so training and
 * evaluation datasets never persist API keys, credentials, emails, phone numbers,
 * SSN-like IDs, or private IP addresses.
 */

import { filterSensitiveMemoryContent, fnv1aHex } from '../memory/memoryPrivacy.ts';
import type { DatasetErrorCode, DatasetPrivacyScope } from './datasetTypes.ts';

const PII_RULES: Array<{ label: string; rx: RegExp; replacement: string }> = [
  {
    label: 'email',
    rx: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[REDACTED_EMAIL]',
  },
  {
    label: 'phone',
    rx: /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g,
    replacement: '[REDACTED_PHONE]',
  },
  {
    label: 'ssn',
    rx: /\b\d{3}-\d{2}-\d{4}\b/g,
    replacement: '[REDACTED_ID]',
  },
  {
    label: 'ipv4',
    rx: /\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b/g,
    replacement: '[REDACTED_IP]',
  },
];

export interface CleanedTextResult {
  ok: true;
  text: string;
  redacted: boolean;
  matchedCategories: string[];
}

export interface CleanedTextFailure {
  ok: false;
  errorCode: DatasetErrorCode;
  message: string;
}

/**
 * Validates length, rejects raw credentials/API keys outright, and redacts
 * inline secrets plus common personal data (PII).
 */
export function cleanAndValidateExampleText(
  raw: string | undefined,
  fieldName: string,
  maxLength: number
): CleanedTextResult | CleanedTextFailure {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      errorCode: 'MALFORMED_EXAMPLE',
      message: `${fieldName} must be a non-empty string.`,
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorCode: 'MALFORMED_EXAMPLE',
      message: `${fieldName} cannot be empty.`,
    };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      errorCode: 'TEXT_TOO_LONG',
      message: `${fieldName} exceeds max allowed length (${trimmed.length} > ${maxLength}).`,
    };
  }

  const secretCheck = filterSensitiveMemoryContent(trimmed);
  if (secretCheck.blocked) {
    return {
      ok: false,
      errorCode: 'SENSITIVE_CONTENT_BLOCKED',
      message: `${fieldName} rejected because it contains a raw credential or API key.`,
    };
  }

  let text = secretCheck.text;
  let redacted = secretCheck.redacted;
  const matchedCategories = [...secretCheck.matchedCategories];

  for (const rule of PII_RULES) {
    rule.rx.lastIndex = 0;
    const next = text.replace(rule.rx, rule.replacement);
    if (next !== text) {
      redacted = true;
      matchedCategories.push(rule.label);
      text = next;
    }
  }

  return {
    ok: true,
    text,
    redacted,
    matchedCategories,
  };
}

/**
 * Computes deterministic content hash for duplicate example detection.
 */
export function computeExampleHash(inputPrompt: string, targetOutput: string): string {
  const normInput = inputPrompt.toLowerCase().replace(/\s+/g, ' ').trim();
  const normTarget = targetOutput.toLowerCase().replace(/\s+/g, ' ').trim();
  return fnv1aHex(`${normInput}||${normTarget}`);
}

/**
 * Explicit cloud-export privacy gate: private datasets remain local unless the
 * user explicitly authorizes upload.
 */
export function evaluateDatasetCloudSharePolicy(params: {
  privacyScope: DatasetPrivacyScope;
  allowCloudUpload: boolean;
  userApprovedUpload?: boolean;
}): { allowed: boolean; requiresConsent: boolean; reason: string } {
  if (params.userApprovedUpload) {
    return {
      allowed: true,
      requiresConsent: false,
      reason: 'User explicitly authorized external export/upload for this dataset.',
    };
  }
  if (params.privacyScope === 'cloud-authorized' && params.allowCloudUpload) {
    return {
      allowed: true,
      requiresConsent: false,
      reason: 'Dataset is explicitly marked cloud-authorized by user.',
    };
  }
  return {
    allowed: false,
    requiresConsent: true,
    reason: 'Dataset is local-only by default. Explicit user authorization is required before any external upload.',
  };
}
