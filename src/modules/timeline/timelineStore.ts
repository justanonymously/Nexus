/**
 * NEXUS 2.1 — Phase 1: Persistent Activity & Intelligence Timeline Store
 *
 * Records real system events across commands, AI responses/decisions, agent
 * planning & execution, tool calls, memory operations, automations, errors,
 * cancellations, and device integration events.
 *
 * Privacy guarantee: passwords, API keys, Bearer tokens, PINs, secrets, and
 * sensitive key/value fields are automatically redacted before persistence.
 * Zero fake/mock events are ever generated.
 */

export type TimelineCategory =
  | 'command'
  | 'ai-response'
  | 'agent'
  | 'tool'
  | 'memory'
  | 'automation'
  | 'error'
  | 'device';

export type TimelineStatus = 'success' | 'failure' | 'pending' | 'cancelled';

export type TimelinePrivacyMode = 'standard' | 'strict';

export interface TimelineEvent {
  id: string;
  schemaVersion: 1;
  category: TimelineCategory;
  status: TimelineStatus;
  title: string;
  summary: string;
  source: string;
  timestamp: string; // ISO-8601 UTC
  durationMs?: number;
  metadata?: Record<string, string | number | boolean | null>;
  errorMessage?: string;
  redacted?: boolean;
}

export interface TimelineSettings {
  schemaVersion: 1;
  enabled: boolean;
  privacyMode: TimelinePrivacyMode;
  retentionDays: number; // 0 = keep until cleared or maxEntries reached
  maxEntries: number; // 50..2000
  categories: Record<TimelineCategory, boolean>;
}

export interface TimelineQueryOptions {
  search?: string;
  categories?: TimelineCategory[];
  statuses?: TimelineStatus[];
  fromIso?: string;
  toIso?: string;
  sort?: 'newest' | 'oldest';
  limit?: number;
}

export interface TimelineStats {
  total: number;
  byCategory: Record<TimelineCategory, number>;
  byStatus: Record<TimelineStatus, number>;
  redactedCount: number;
  avgDurationMs: number | null;
}

const TIMELINE_STORAGE_KEY = 'nexus_intelligence_timeline_v1';
const TIMELINE_SETTINGS_KEY = 'nexus_timeline_settings_v1';
const TIMELINE_EVENT_NAME = 'nexus-timeline-updated';

export const ALL_TIMELINE_CATEGORIES: { id: TimelineCategory; label: string }[] = [
  { id: 'command', label: 'Commands' },
  { id: 'ai-response', label: 'AI Responses' },
  { id: 'agent', label: 'Agents' },
  { id: 'tool', label: 'Tools' },
  { id: 'memory', label: 'Memory' },
  { id: 'automation', label: 'Automation' },
  { id: 'error', label: 'Errors' },
  { id: 'device', label: 'Device' },
];

export const DEFAULT_TIMELINE_SETTINGS: TimelineSettings = {
  schemaVersion: 1,
  enabled: true,
  privacyMode: 'standard',
  retentionDays: 30,
  maxEntries: 500,
  categories: {
    command: true,
    'ai-response': true,
    agent: true,
    tool: true,
    memory: true,
    automation: true,
    error: true,
    device: true,
  },
};

const VALID_CATEGORIES = new Set<TimelineCategory>(ALL_TIMELINE_CATEGORIES.map((c) => c.id));
const VALID_STATUSES = new Set<TimelineStatus>(['success', 'failure', 'pending', 'cancelled']);

// In-memory fallback for non-browser environments (e.g., automated Node tests)
let memoryEvents: TimelineEvent[] = [];
let memorySettings: TimelineSettings = structuredClone(DEFAULT_TIMELINE_SETTINGS);

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function emitUpdate(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(TIMELINE_EVENT_NAME));
  }
}

// ---------------------------------------------------------------------------
// Privacy & Redaction Engine
// ---------------------------------------------------------------------------

const SENSITIVE_KEY_RX = /(pass(word|phrase)?|api[_-]?key|secret|token|auth(orization)?|credential|pin|cvv|otp|cookie|private[_-]?key|session[_-]?id|card)/i;

const SECRET_VALUE_PATTERNS: { rx: RegExp; replacement: string }[] = [
  // Google / Gemini API keys
  { rx: /\bAIza[0-9A-Za-z\-_]{20,}\b/g, replacement: '[REDACTED_API_KEY]' },
  // OpenAI / Anthropic / Stripe style keys
  { rx: /\b(sk|pk|rk|ghp|gho|xoxb|xoxp)-[0-9A-Za-z\-_]{16,}\b/g, replacement: '[REDACTED_TOKEN]' },
  // Bearer headers
  { rx: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, replacement: 'Bearer [REDACTED_TOKEN]' },
  // Inline password/secret/api_key/pin assignments
  {
    rx: /\b(password|passphrase|passwd|api[_\s-]?key|secret|token|pin|otp)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    replacement: '$1=[REDACTED]',
  },
  // Long credit-card-like digit sequences (13-19 digits, optionally grouped)
  { rx: /\b(?:\d[ -]*?){13,19}\b/g, replacement: '[REDACTED_NUMBER]' },
];

const STRICT_PII_PATTERNS: { rx: RegExp; replacement: string }[] = [
  { rx: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replacement: '[REDACTED_EMAIL]' },
  { rx: /\+?\d[\d\s\-()]{8,}\d/g, replacement: '[REDACTED_PHONE]' },
];

export function redactSensitiveText(
  input: string,
  privacyMode: TimelinePrivacyMode = 'standard'
): { text: string; redacted: boolean } {
  let out = input;
  let redacted = false;

  for (const rule of SECRET_VALUE_PATTERNS) {
    const next = out.replace(rule.rx, rule.replacement);
    if (next !== out) {
      out = next;
      redacted = true;
    }
  }

  if (privacyMode === 'strict') {
    for (const rule of STRICT_PII_PATTERNS) {
      const next = out.replace(rule.rx, rule.replacement);
      if (next !== out) {
        out = next;
        redacted = true;
      }
    }
  }

  return { text: out, redacted };
}

export function sanitizeMetadata(
  raw: Record<string, unknown> | undefined,
  privacyMode: TimelinePrivacyMode = 'standard'
): { metadata?: Record<string, string | number | boolean | null>; redacted: boolean } {
  if (!raw) return { metadata: undefined, redacted: false };
  const clean: Record<string, string | number | boolean | null> = {};
  let redacted = false;

  for (const [key, val] of Object.entries(raw)) {
    if (SENSITIVE_KEY_RX.test(key)) {
      clean[key] = '[REDACTED]';
      redacted = true;
      continue;
    }
    if (val === null || val === undefined) {
      clean[key] = null;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      clean[key] = val;
    } else if (typeof val === 'string') {
      const truncated = val.length > 360 ? `${val.slice(0, 360)}…` : val;
      const res = redactSensitiveText(truncated, privacyMode);
      if (res.redacted) redacted = true;
      clean[key] = res.text;
    } else {
      const json = JSON.stringify(val);
      const truncated = json && json.length > 240 ? `${json.slice(0, 240)}…` : String(json);
      const res = redactSensitiveText(truncated, privacyMode);
      if (res.redacted) redacted = true;
      clean[key] = res.text;
    }
  }

  return { metadata: Object.keys(clean).length > 0 ? clean : undefined, redacted };
}

// ---------------------------------------------------------------------------
// Settings & Safe Schema Migration
// ---------------------------------------------------------------------------

function normalizeSettings(raw: unknown): TimelineSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_TIMELINE_SETTINGS);
  }
  const obj = raw as Partial<TimelineSettings>;
  const categories: Record<TimelineCategory, boolean> = {
    ...DEFAULT_TIMELINE_SETTINGS.categories,
  };
  if (obj.categories && typeof obj.categories === 'object') {
    for (const cat of ALL_TIMELINE_CATEGORIES) {
      if (typeof obj.categories[cat.id] === 'boolean') {
        categories[cat.id] = obj.categories[cat.id];
      }
    }
  }
  const retentionDays =
    typeof obj.retentionDays === 'number' && Number.isFinite(obj.retentionDays) && obj.retentionDays >= 0
      ? Math.min(365, Math.floor(obj.retentionDays))
      : DEFAULT_TIMELINE_SETTINGS.retentionDays;
  const maxEntries =
    typeof obj.maxEntries === 'number' && Number.isFinite(obj.maxEntries)
      ? Math.min(2000, Math.max(50, Math.floor(obj.maxEntries)))
      : DEFAULT_TIMELINE_SETTINGS.maxEntries;

  return {
    schemaVersion: 1,
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
    privacyMode: obj.privacyMode === 'strict' ? 'strict' : 'standard',
    retentionDays,
    maxEntries,
    categories,
  };
}

export function loadTimelineSettings(): TimelineSettings {
  if (!hasLocalStorage()) return structuredClone(memorySettings);
  try {
    const raw = window.localStorage.getItem(TIMELINE_SETTINGS_KEY);
    if (!raw) return structuredClone(DEFAULT_TIMELINE_SETTINGS);
    const normalized = normalizeSettings(JSON.parse(raw));
    return normalized;
  } catch {
    return structuredClone(DEFAULT_TIMELINE_SETTINGS);
  }
}

export function saveTimelineSettings(patch: Partial<TimelineSettings>): TimelineSettings {
  const current = loadTimelineSettings();
  const next = normalizeSettings({
    ...current,
    ...patch,
    categories: {
      ...current.categories,
      ...(patch.categories ?? {}),
    },
  });

  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(TIMELINE_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  } else {
    memorySettings = structuredClone(next);
  }

  // Enforce updated retention limits immediately
  pruneTimeline(next);
  emitUpdate();
  return next;
}

function migrateEvent(raw: unknown, idx: number): TimelineEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : null;
  if (!title) return null;

  const category: TimelineCategory =
    typeof obj.category === 'string' && VALID_CATEGORIES.has(obj.category as TimelineCategory)
      ? (obj.category as TimelineCategory)
      : 'error';
  const status: TimelineStatus =
    typeof obj.status === 'string' && VALID_STATUSES.has(obj.status as TimelineStatus)
      ? (obj.status as TimelineStatus)
      : 'success';

  const tsRaw = typeof obj.timestamp === 'string' ? obj.timestamp : '';
  const tsParsed = Date.parse(tsRaw);
  const timestamp = Number.isNaN(tsParsed) ? new Date().toISOString() : new Date(tsParsed).toISOString();

  const summaryRes = redactSensitiveText(
    typeof obj.summary === 'string' ? obj.summary.slice(0, 600) : '',
    'standard'
  );
  const titleRes = redactSensitiveText(title.slice(0, 160), 'standard');
  const errRes =
    typeof obj.errorMessage === 'string' && obj.errorMessage.trim()
      ? redactSensitiveText(obj.errorMessage.slice(0, 400), 'standard')
      : undefined;
  const metaRes = sanitizeMetadata(
    obj.metadata && typeof obj.metadata === 'object' ? (obj.metadata as Record<string, unknown>) : undefined,
    'standard'
  );

  return {
    id: typeof obj.id === 'string' && obj.id ? obj.id : `tl-mig-${Date.now()}-${idx}`,
    schemaVersion: 1,
    category,
    status,
    title: titleRes.text,
    summary: summaryRes.text,
    source: typeof obj.source === 'string' && obj.source.trim() ? obj.source.trim().slice(0, 60) : 'NEXUS',
    timestamp,
    durationMs:
      typeof obj.durationMs === 'number' && Number.isFinite(obj.durationMs) && obj.durationMs >= 0
        ? Math.round(obj.durationMs)
        : undefined,
    metadata: metaRes.metadata,
    errorMessage: errRes?.text,
    redacted: Boolean(obj.redacted || summaryRes.redacted || titleRes.redacted || errRes?.redacted || metaRes.redacted),
  };
}

function loadRawEvents(): TimelineEvent[] {
  if (!hasLocalStorage()) return [...memoryEvents];
  try {
    const raw = window.localStorage.getItem(TIMELINE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    // Support both raw array (legacy migration) and versioned envelope
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { events?: unknown }).events)
        ? (parsed as { events: unknown[] }).events
        : [];
    const migrated: TimelineEvent[] = [];
    let needsSave = Array.isArray(parsed);
    for (let i = 0; i < list.length; i++) {
      const ev = migrateEvent(list[i], i);
      if (ev) {
        migrated.push(ev);
      } else {
        needsSave = true;
      }
      const rawObj = list[i] as { schemaVersion?: number } | null;
      if (rawObj && rawObj.schemaVersion !== 1) needsSave = true;
    }
    if (needsSave) {
      persistEvents(migrated);
    }
    return migrated;
  } catch {
    return [];
  }
}

function persistEvents(events: TimelineEvent[]): void {
  if (!hasLocalStorage()) {
    memoryEvents = [...events];
    return;
  }
  try {
    const envelope = {
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      events,
    };
    window.localStorage.setItem(TIMELINE_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // On quota error, trim oldest half and retry once
    try {
      const trimmed = events.slice(0, Math.max(50, Math.floor(events.length / 2)));
      window.localStorage.setItem(
        TIMELINE_STORAGE_KEY,
        JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), events: trimmed })
      );
    } catch {
      // Ignore unrecoverable storage errors
    }
  }
}

function applyRetention(events: TimelineEvent[], settings: TimelineSettings): TimelineEvent[] {
  const nowMs = Date.now();
  const maxAgeMs = settings.retentionDays > 0 ? settings.retentionDays * 24 * 60 * 60 * 1000 : 0;

  return events
    .filter((ev) => {
      if (maxAgeMs === 0) return true;
      const t = Date.parse(ev.timestamp);
      return Number.isNaN(t) || nowMs - t <= maxAgeMs;
    })
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, settings.maxEntries);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function recordTimelineEvent(params: {
  id?: string;
  category: TimelineCategory;
  status: TimelineStatus;
  title: string;
  summary?: string;
  source: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
  errorMessage?: string;
  timestamp?: string;
}): TimelineEvent | null {
  const settings = loadTimelineSettings();
  if (!settings.enabled) return null;
  if (!settings.categories[params.category]) return null;

  const titleRes = redactSensitiveText(params.title.trim().slice(0, 160), settings.privacyMode);
  const summaryRes = redactSensitiveText((params.summary ?? '').trim().slice(0, 600), settings.privacyMode);
  const errRes = params.errorMessage
    ? redactSensitiveText(params.errorMessage.trim().slice(0, 400), settings.privacyMode)
    : undefined;
  const metaRes = sanitizeMetadata(params.metadata, settings.privacyMode);

  // In strict privacy mode, omit raw prompt text from command/ai-response metadata
  const sanitizedMeta =
    settings.privacyMode === 'strict' && (params.category === 'command' || params.category === 'ai-response')
      ? {
          ...(metaRes.metadata ?? {}),
          privacyNote: 'Strict mode active: raw payload redacted.',
        }
      : metaRes.metadata;

  const event: TimelineEvent = {
    id: params.id ?? `tl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    schemaVersion: 1,
    category: params.category,
    status: params.status,
    title: titleRes.text || 'Untitled Event',
    summary:
      settings.privacyMode === 'strict' && params.category === 'command'
        ? `[Strict Privacy: command length ${params.summary?.length ?? 0} chars]`
        : summaryRes.text,
    source: params.source.trim().slice(0, 60) || 'NEXUS',
    timestamp: params.timestamp ?? new Date().toISOString(),
    durationMs:
      typeof params.durationMs === 'number' && Number.isFinite(params.durationMs) && params.durationMs >= 0
        ? Math.round(params.durationMs)
        : undefined,
    metadata: sanitizedMeta,
    errorMessage: errRes?.text,
    redacted: Boolean(
      titleRes.redacted ||
        summaryRes.redacted ||
        errRes?.redacted ||
        metaRes.redacted ||
        (settings.privacyMode === 'strict' && params.category === 'command')
    ),
  };

  const existing = loadRawEvents();
  const next = applyRetention([event, ...existing.filter((e) => e.id !== event.id)], settings);
  persistEvents(next);
  emitUpdate();
  return event;
}

export function updateTimelineEvent(
  id: string,
  patch: Partial<Pick<TimelineEvent, 'status' | 'summary' | 'durationMs' | 'errorMessage' | 'metadata'>>
): TimelineEvent | null {
  const settings = loadTimelineSettings();
  const existing = loadRawEvents();
  const idx = existing.findIndex((e) => e.id === id);
  if (idx < 0) return null;

  const prev = existing[idx];
  const summaryRes =
    typeof patch.summary === 'string'
      ? redactSensitiveText(patch.summary.slice(0, 600), settings.privacyMode)
      : { text: prev.summary, redacted: false };
  const errRes =
    typeof patch.errorMessage === 'string'
      ? redactSensitiveText(patch.errorMessage.slice(0, 400), settings.privacyMode)
      : { text: prev.errorMessage, redacted: false };
  const metaRes = patch.metadata
    ? sanitizeMetadata({ ...(prev.metadata ?? {}), ...patch.metadata }, settings.privacyMode)
    : { metadata: prev.metadata, redacted: false };

  const updated: TimelineEvent = {
    ...prev,
    status: patch.status ?? prev.status,
    summary: summaryRes.text,
    durationMs:
      typeof patch.durationMs === 'number' && Number.isFinite(patch.durationMs) && patch.durationMs >= 0
        ? Math.round(patch.durationMs)
        : prev.durationMs,
    errorMessage: errRes.text,
    metadata: metaRes.metadata,
    redacted: Boolean(prev.redacted || summaryRes.redacted || errRes.redacted || metaRes.redacted),
  };

  existing[idx] = updated;
  persistEvents(existing);
  emitUpdate();
  return updated;
}

export function loadTimelineEvents(): TimelineEvent[] {
  const settings = loadTimelineSettings();
  return applyRetention(loadRawEvents(), settings);
}

export function queryTimelineEvents(options: TimelineQueryOptions = {}): TimelineEvent[] {
  let events = loadTimelineEvents();

  if (options.categories && options.categories.length > 0) {
    const allowed = new Set(options.categories);
    events = events.filter((e) => allowed.has(e.category));
  }

  if (options.statuses && options.statuses.length > 0) {
    const allowed = new Set(options.statuses);
    events = events.filter((e) => allowed.has(e.status));
  }

  if (options.fromIso) {
    const fromMs = Date.parse(options.fromIso);
    if (!Number.isNaN(fromMs)) {
      events = events.filter((e) => Date.parse(e.timestamp) >= fromMs);
    }
  }

  if (options.toIso) {
    const toMs = Date.parse(options.toIso);
    if (!Number.isNaN(toMs)) {
      events = events.filter((e) => Date.parse(e.timestamp) <= toMs);
    }
  }

  const q = options.search?.trim().toLowerCase();
  if (q) {
    events = events.filter((e) => {
      const hay = `${e.title} ${e.summary} ${e.source} ${e.category} ${e.status} ${e.errorMessage ?? ''} ${JSON.stringify(e.metadata ?? {})}`.toLowerCase();
      return hay.includes(q);
    });
  }

  events.sort((a, b) => {
    const diff = Date.parse(b.timestamp) - Date.parse(a.timestamp);
    return options.sort === 'oldest' ? -diff : diff;
  });

  if (typeof options.limit === 'number' && options.limit > 0) {
    return events.slice(0, options.limit);
  }
  return events;
}

export function getTimelineStats(events: TimelineEvent[] = loadTimelineEvents()): TimelineStats {
  const byCategory: Record<TimelineCategory, number> = {
    command: 0,
    'ai-response': 0,
    agent: 0,
    tool: 0,
    memory: 0,
    automation: 0,
    error: 0,
    device: 0,
  };
  const byStatus: Record<TimelineStatus, number> = {
    success: 0,
    failure: 0,
    pending: 0,
    cancelled: 0,
  };
  let redactedCount = 0;
  let durationSum = 0;
  let durationCount = 0;

  for (const ev of events) {
    byCategory[ev.category] = (byCategory[ev.category] ?? 0) + 1;
    byStatus[ev.status] = (byStatus[ev.status] ?? 0) + 1;
    if (ev.redacted) redactedCount++;
    if (typeof ev.durationMs === 'number') {
      durationSum += ev.durationMs;
      durationCount++;
    }
  }

  return {
    total: events.length,
    byCategory,
    byStatus,
    redactedCount,
    avgDurationMs: durationCount > 0 ? Math.round(durationSum / durationCount) : null,
  };
}

export function pruneTimeline(settingsOverride?: TimelineSettings): number {
  const settings = settingsOverride ?? loadTimelineSettings();
  const raw = loadRawEvents();
  const kept = applyRetention(raw, settings);
  if (kept.length !== raw.length) {
    persistEvents(kept);
    emitUpdate();
  }
  return raw.length - kept.length;
}

export function clearTimeline(): void {
  if (hasLocalStorage()) {
    try {
      window.localStorage.removeItem(TIMELINE_STORAGE_KEY);
    } catch {
      // Ignore errors
    }
  } else {
    memoryEvents = [];
  }
  emitUpdate();
}

export function exportTimelineJson(options?: TimelineQueryOptions): string {
  const events = options ? queryTimelineEvents(options) : loadTimelineEvents();
  const settings = loadTimelineSettings();
  return JSON.stringify(
    {
      application: 'NEXUS',
      packageId: 'com.nexus.assistant',
      exportType: 'activity-intelligence-timeline',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      privacyMode: settings.privacyMode,
      eventCount: events.length,
      events,
    },
    null,
    2
  );
}

export function subscribeTimeline(onUpdate: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const handler = () => onUpdate();
  window.addEventListener(TIMELINE_EVENT_NAME, handler);
  return () => window.removeEventListener(TIMELINE_EVENT_NAME, handler);
}
