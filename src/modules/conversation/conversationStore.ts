/**
 * NEXUS 2.1 — Phase 4.2.1: Persistent Conversation Storage Service
 *
 * Stores conversations and messages persistently in IndexedDB (with safe
 * localStorage fallback when IndexedDB is unavailable, and injectable in-memory
 * backend for deterministic Node unit testing).
 *
 * Guarantees:
 *   - Unique IDs for every session & message
 *   - Deduplication by message ID, clientRequestId, and rapid double-submit window
 *   - Strict chronological ordering
 *   - Automatic secret/API-key redaction before persistence
 *   - Interrupted-stream recovery (preserves partial text, marks 'interrupted')
 *   - Independent from Memory Vault, Timeline, Phase 4.1 Plans, and Phase 4.2 Runs
 */

import type { AiTurnContext } from '../ai/aiService';
import type {
  ConversationMessage,
  ConversationSession,
  ConversationStorageBackend,
  PendingInteractionState,
} from './conversationTypes';

const DB_NAME = 'nexus_conversations_db_v1';
const DB_VERSION = 1;
const SESSIONS_STORE = 'sessions';
const MESSAGES_STORE = 'messages';
const ACTIVE_SESSION_KEY = 'nexus_active_conversation_id_v1';
const FALLBACK_SESSIONS_KEY = 'nexus_conv_sessions_fallback_v1';
const FALLBACK_MESSAGES_KEY = 'nexus_conv_messages_fallback_v1';
const MAX_SESSIONS = 40;
const MAX_MESSAGES_PER_SESSION = 300;
const DUPLICATE_USER_WINDOW_MS = 2_000;

// ---------------------------------------------------------------------------
// Secret / credential redaction (never store API keys or tokens in transcripts)
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /sk-[A-Za-z0-9\-_]{16,}/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /(api[_-]?key|secret|token|password|pin)\s*[:=]\s*["']?[^\s"',;]{4,}["']?/gi,
];

export function redactSensitiveText(input: string): { text: string; redacted: boolean } {
  let out = input;
  let redacted = false;
  for (const regex of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    if (regex.test(out)) {
      redacted = true;
      regex.lastIndex = 0;
      out = out.replace(regex, (match) => {
        const eqIdx = match.search(/[:=]/);
        if (eqIdx > 0 && /^(api|secret|token|password|pin)/i.test(match)) {
          return `${match.slice(0, eqIdx + 1)}[REDACTED]`;
        }
        return '[REDACTED]';
      });
    }
  }
  return { text: out, redacted };
}

// ---------------------------------------------------------------------------
// Storage Driver Interface (IndexedDB default, localStorage/memory fallback)
// ---------------------------------------------------------------------------

export interface ConversationStorageDriver {
  readonly backend: ConversationStorageBackend;
  getAllSessions(): Promise<ConversationSession[]>;
  putSession(session: ConversationSession): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  getMessagesByConversation(conversationId: string): Promise<ConversationMessage[]>;
  putMessage(message: ConversationMessage): Promise<void>;
  clearAll(): Promise<void>;
  getActiveId(): string | null;
  setActiveId(id: string | null): void;
}

function openConversationDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window) || !window.indexedDB) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SESSIONS_STORE)) {
        const store = db.createObjectStore(SESSIONS_STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(MESSAGES_STORE)) {
        const store = db.createObjectStore(MESSAGES_STORE, { keyPath: 'id' });
        store.createIndex('conversationId', 'conversationId', { unique: false });
        store.createIndex('conv_time', ['conversationId', 'timestamp'], { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open conversation IndexedDB'));
  });
}

function createIndexedDbDriver(): ConversationStorageDriver {
  const withDb = async <T>(
    storeName: string,
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> => {
    const db = await openConversationDb();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      });
    } finally {
      db.close();
    }
  };

  return {
    backend: 'IndexedDB',
    async getAllSessions() {
      const all = await withDb<ConversationSession[]>(SESSIONS_STORE, 'readonly', (s) => s.getAll());
      return Array.isArray(all) ? all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [];
    },
    async putSession(session) {
      await withDb(SESSIONS_STORE, 'readwrite', (s) => s.put(session));
    },
    async deleteSession(sessionId) {
      await withDb(SESSIONS_STORE, 'readwrite', (s) => s.delete(sessionId));
      const db = await openConversationDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(MESSAGES_STORE, 'readwrite');
          const store = tx.objectStore(MESSAGES_STORE);
          const idx = store.index('conversationId');
          const req = idx.openCursor(IDBKeyRange.only(sessionId));
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              cursor.delete();
              cursor.continue();
            } else {
              resolve();
            }
          };
          req.onerror = () => reject(req.error ?? new Error('Failed deleting conversation messages'));
        });
      } finally {
        db.close();
      }
    },
    async getMessagesByConversation(conversationId) {
      const db = await openConversationDb();
      try {
        const rows = await new Promise<ConversationMessage[]>((resolve, reject) => {
          const tx = db.transaction(MESSAGES_STORE, 'readonly');
          const idx = tx.objectStore(MESSAGES_STORE).index('conversationId');
          const req = idx.getAll(IDBKeyRange.only(conversationId));
          req.onsuccess = () => resolve((req.result as ConversationMessage[]) ?? []);
          req.onerror = () => reject(req.error ?? new Error('Failed reading messages'));
        });
        return rows.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      } finally {
        db.close();
      }
    },
    async putMessage(message) {
      await withDb(MESSAGES_STORE, 'readwrite', (s) => s.put(message));
    },
    async clearAll() {
      await withDb(SESSIONS_STORE, 'readwrite', (s) => s.clear());
      await withDb(MESSAGES_STORE, 'readwrite', (s) => s.clear());
    },
    getActiveId() {
      try {
        return typeof window !== 'undefined' ? window.localStorage.getItem(ACTIVE_SESSION_KEY) : null;
      } catch {
        return null;
      }
    },
    setActiveId(id) {
      try {
        if (typeof window === 'undefined') return;
        if (id) window.localStorage.setItem(ACTIVE_SESSION_KEY, id);
        else window.localStorage.removeItem(ACTIVE_SESSION_KEY);
      } catch {
        // Ignore storage errors
      }
    },
  };
}

function createLocalStorageDriver(): ConversationStorageDriver {
  const readJson = <T>(key: string, fallback: T): T => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  };
  const writeJson = (key: string, val: unknown) => {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // Ignore quota errors
    }
  };

  return {
    backend: 'localStorage',
    async getAllSessions() {
      return readJson<ConversationSession[]>(FALLBACK_SESSIONS_KEY, []).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      );
    },
    async putSession(session) {
      const all = readJson<ConversationSession[]>(FALLBACK_SESSIONS_KEY, []).filter((s) => s.id !== session.id);
      writeJson(FALLBACK_SESSIONS_KEY, [session, ...all].slice(0, MAX_SESSIONS));
    },
    async deleteSession(sessionId) {
      writeJson(
        FALLBACK_SESSIONS_KEY,
        readJson<ConversationSession[]>(FALLBACK_SESSIONS_KEY, []).filter((s) => s.id !== sessionId)
      );
      writeJson(
        FALLBACK_MESSAGES_KEY,
        readJson<ConversationMessage[]>(FALLBACK_MESSAGES_KEY, []).filter((m) => m.conversationId !== sessionId)
      );
    },
    async getMessagesByConversation(conversationId) {
      return readJson<ConversationMessage[]>(FALLBACK_MESSAGES_KEY, [])
        .filter((m) => m.conversationId === conversationId)
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    },
    async putMessage(message) {
      const all = readJson<ConversationMessage[]>(FALLBACK_MESSAGES_KEY, []).filter((m) => m.id !== message.id);
      all.push(message);
      writeJson(FALLBACK_MESSAGES_KEY, all.slice(-MAX_SESSIONS * 40));
    },
    async clearAll() {
      if (typeof window === 'undefined') return;
      window.localStorage.removeItem(FALLBACK_SESSIONS_KEY);
      window.localStorage.removeItem(FALLBACK_MESSAGES_KEY);
    },
    getActiveId() {
      try {
        return typeof window !== 'undefined' ? window.localStorage.getItem(ACTIVE_SESSION_KEY) : null;
      } catch {
        return null;
      }
    },
    setActiveId(id) {
      try {
        if (typeof window === 'undefined') return;
        if (id) window.localStorage.setItem(ACTIVE_SESSION_KEY, id);
        else window.localStorage.removeItem(ACTIVE_SESSION_KEY);
      } catch {
        // Ignore
      }
    },
  };
}

export function createInMemoryConversationDriver(): ConversationStorageDriver {
  const sessions = new Map<string, ConversationSession>();
  const messages = new Map<string, ConversationMessage>();
  let activeId: string | null = null;
  return {
    backend: 'memory',
    async getAllSessions() {
      return Array.from(sessions.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async putSession(session) {
      sessions.set(session.id, { ...session });
    },
    async deleteSession(sessionId) {
      sessions.delete(sessionId);
      for (const [id, msg] of messages.entries()) {
        if (msg.conversationId === sessionId) messages.delete(id);
      }
    },
    async getMessagesByConversation(conversationId) {
      return Array.from(messages.values())
        .filter((m) => m.conversationId === conversationId)
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    },
    async putMessage(message) {
      messages.set(message.id, { ...message });
    },
    async clearAll() {
      sessions.clear();
      messages.clear();
      activeId = null;
    },
    getActiveId() {
      return activeId;
    },
    setActiveId(id) {
      activeId = id;
    },
  };
}

// ---------------------------------------------------------------------------
// Active Driver Selection & Store Controller
// ---------------------------------------------------------------------------

let activeDriver: ConversationStorageDriver | null = null;

export function setConversationStorageDriver(driver: ConversationStorageDriver | null): void {
  activeDriver = driver;
}

async function getDriver(): Promise<ConversationStorageDriver> {
  if (activeDriver) return activeDriver;
  if (typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB) {
    try {
      const db = await openConversationDb();
      db.close();
      activeDriver = createIndexedDbDriver();
      return activeDriver;
    } catch {
      // Fall through to localStorage
    }
  }
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    activeDriver = createLocalStorageDriver();
    return activeDriver;
  }
  activeDriver = createInMemoryConversationDriver();
  return activeDriver;
}

export async function getConversationStorageBackend(): Promise<ConversationStorageBackend> {
  return (await getDriver()).backend;
}

export function generateConversationId(prefix = 'conv'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function generateMessageId(prefix = 'msg'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeTitleFromText(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Conversation';
  return clean.length > 48 ? `${clean.slice(0, 45)}...` : clean;
}

export async function listConversationSessions(): Promise<ConversationSession[]> {
  const driver = await getDriver();
  return driver.getAllSessions();
}

export async function loadConversationMessages(conversationId: string): Promise<ConversationMessage[]> {
  const driver = await getDriver();
  const rows = await driver.getMessagesByConversation(conversationId);
  return rows.slice(-MAX_MESSAGES_PER_SESSION);
}

export async function createConversationSession(title = 'New Conversation'): Promise<ConversationSession> {
  const driver = await getDriver();
  const now = new Date().toISOString();
  const session: ConversationSession = {
    id: generateConversationId('conv'),
    schemaVersion: 1,
    title,
    createdAt: now,
    updatedAt: now,
    messageCount: 0,
    lastMessagePreview: '',
    pendingState: null,
  };
  await driver.putSession(session);
  driver.setActiveId(session.id);
  return session;
}

/**
 * Recover any messages stuck in 'streaming' or 'sending' after an app reload/crash.
 * Preserves all already-received partial text and marks status='interrupted'.
 */
export async function recoverInterruptedMessages(
  conversationId: string
): Promise<{ messages: ConversationMessage[]; recoveredCount: number }> {
  const driver = await getDriver();
  const messages = await driver.getMessagesByConversation(conversationId);
  let recoveredCount = 0;

  const updated = await Promise.all(
    messages.map(async (m) => {
      if (m.status === 'streaming' || m.status === 'sending') {
        recoveredCount++;
        const next: ConversationMessage = {
          ...m,
          status: 'interrupted',
          errorCode: m.errorCode ?? 'STREAM_INTERRUPTED',
          errorMessage:
            m.errorMessage ?? 'Stream was interrupted before finishing. Retry to continue.',
        };
        await driver.putMessage(next);
        return next;
      }
      return m;
    })
  );

  return { messages: updated, recoveredCount };
}

/**
 * Restore the latest active conversation session without accidentally creating
 * duplicates. Creates a fresh session ONLY when none exist at all.
 */
export async function getOrCreateActiveConversation(): Promise<{
  session: ConversationSession;
  messages: ConversationMessage[];
  backend: ConversationStorageBackend;
  recoveredCount: number;
}> {
  const driver = await getDriver();
  const sessions = await driver.getAllSessions();
  const preferredId = driver.getActiveId();
  let session =
    (preferredId ? sessions.find((s) => s.id === preferredId) : undefined) ??
    sessions[0];

  if (!session) {
    session = await createConversationSession('NEXUS Conversation');
  } else {
    driver.setActiveId(session.id);
  }

  const { messages, recoveredCount } = await recoverInterruptedMessages(session.id);
  return { session, messages, backend: driver.backend, recoveredCount };
}

export async function switchActiveConversation(conversationId: string): Promise<{
  session: ConversationSession;
  messages: ConversationMessage[];
} | null> {
  const driver = await getDriver();
  const sessions = await driver.getAllSessions();
  const session = sessions.find((s) => s.id === conversationId);
  if (!session) return null;
  driver.setActiveId(session.id);
  const { messages } = await recoverInterruptedMessages(session.id);
  return { session, messages };
}

export async function appendConversationMessage(
  input: Omit<ConversationMessage, 'id' | 'timestamp' | 'redacted'> & {
    id?: string;
    timestamp?: string;
  }
): Promise<{ message: ConversationMessage; duplicate: boolean }> {
  const driver = await getDriver();
  const existing = await driver.getMessagesByConversation(input.conversationId);

  // Deduplicate by explicit ID
  if (input.id && existing.some((m) => m.id === input.id)) {
    return { message: existing.find((m) => m.id === input.id)!, duplicate: true };
  }

  // Deduplicate by clientRequestId
  if (input.clientRequestId) {
    const match = existing.find((m) => m.clientRequestId === input.clientRequestId);
    if (match) return { message: match, duplicate: true };
  }

  const { text: safeText, redacted } = redactSensitiveText(input.text);
  const ts = input.timestamp ?? new Date().toISOString();

  // Suppress accidental duplicate user double-submission within 2s
  if (input.role === 'user' && safeText.trim().length > 0 && !input.clientRequestId) {
    const lastUser = [...existing].reverse().find((m) => m.role === 'user');
    if (lastUser && lastUser.text.trim() === safeText.trim()) {
      const deltaMs = Math.abs(new Date(ts).getTime() - new Date(lastUser.timestamp).getTime());
      if (deltaMs < DUPLICATE_USER_WINDOW_MS) {
        return { message: lastUser, duplicate: true };
      }
    }
  }

  const message: ConversationMessage = {
    ...input,
    id: input.id ?? generateMessageId(input.role === 'assistant' ? 'ai' : input.role === 'user' ? 'usr' : 'sys'),
    text: safeText,
    timestamp: ts,
    redacted: redacted || undefined,
  };

  await driver.putMessage(message);

  // Update session metadata
  const sessions = await driver.getAllSessions();
  const current = sessions.find((s) => s.id === input.conversationId);
  if (current) {
    const isDefaultTitle =
      current.title === 'New Conversation' || current.title === 'NEXUS Conversation';
    const nextTitle =
      isDefaultTitle && message.role === 'user' && message.text.trim()
        ? makeTitleFromText(message.text)
        : current.title;
    const updatedSession: ConversationSession = {
      ...current,
      title: nextTitle,
      updatedAt: message.timestamp,
      messageCount: existing.length + 1,
      lastMessagePreview: message.text.replace(/\s+/g, ' ').trim().slice(0, 100),
    };
    await driver.putSession(updatedSession);
  }

  return { message, duplicate: false };
}

export async function updateConversationMessage(
  conversationId: string,
  messageId: string,
  patch: Partial<Pick<ConversationMessage, 'text' | 'status' | 'model' | 'errorCode' | 'errorMessage' | 'metadata' | 'retryPrompt'>>
): Promise<ConversationMessage | null> {
  const driver = await getDriver();
  const messages = await driver.getMessagesByConversation(conversationId);
  const existing = messages.find((m) => m.id === messageId);
  if (!existing) return null;

  const nextText = patch.text !== undefined ? redactSensitiveText(patch.text) : null;
  const updated: ConversationMessage = {
    ...existing,
    ...patch,
    text: nextText ? nextText.text : existing.text,
    redacted: nextText?.redacted || existing.redacted || undefined,
  };
  await driver.putMessage(updated);

  if (updated.text.trim()) {
    const sessions = await driver.getAllSessions();
    const session = sessions.find((s) => s.id === conversationId);
    if (session) {
      await driver.putSession({
        ...session,
        updatedAt: new Date().toISOString(),
        lastMessagePreview: updated.text.replace(/\s+/g, ' ').trim().slice(0, 100),
      });
    }
  }
  return updated;
}

export async function updateSessionMeta(
  conversationId: string,
  patch: {
    title?: string;
    interactionId?: string;
    pendingState?: PendingInteractionState | null;
    isPrivate?: boolean;
  }
): Promise<ConversationSession | null> {
  const driver = await getDriver();
  const sessions = await driver.getAllSessions();
  const existing = sessions.find((s) => s.id === conversationId);
  if (!existing) return null;
  const updated: ConversationSession = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await driver.putSession(updated);
  return updated;
}

export async function deleteConversationSession(conversationId: string): Promise<void> {
  const driver = await getDriver();
  await driver.deleteSession(conversationId);
  if (driver.getActiveId() === conversationId) {
    const remaining = await driver.getAllSessions();
    driver.setActiveId(remaining[0]?.id ?? null);
  }
}

export async function clearAllConversations(): Promise<void> {
  const driver = await getDriver();
  await driver.clearAll();
  driver.setActiveId(null);
}

/**
 * Convert stored transcript messages into clean AI multi-turn context for
 * POST /api/ai/chat (`recentHistory`). Includes user turns, assistant turns,
 * and brief tool/approval outcome summaries so Gemini stays fully aware of
 * what happened during the conversation.
 */
export function buildModelHistory(
  messages: ConversationMessage[],
  maxTurns = 10
): AiTurnContext[] {
  const turns: AiTurnContext[] = [];
  for (const m of messages) {
    if (m.status === 'error' || m.status === 'cancelled') continue;
    const text = m.text.trim();
    if (!text) continue;
    if (m.kind === 'error') continue;

    if (m.role === 'user') {
      turns.push({ role: 'user', text: text.slice(0, 1200) });
    } else if (m.role === 'assistant') {
      turns.push({ role: 'nexus', text: text.slice(0, 1200) });
    } else if (m.kind === 'tool' || m.kind === 'approval' || m.kind === 'plan') {
      turns.push({ role: 'nexus', text: `[${m.kind.toUpperCase()}] ${text.slice(0, 320)}` });
    }
  }
  return turns.slice(-maxTurns);
}
