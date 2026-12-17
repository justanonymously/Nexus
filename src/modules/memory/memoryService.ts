import type { MemoryCategory, MemoryEntry } from '../../core/types';

const DB_NAME = 'nexus_memory_db_v1';
const STORE_NAME = 'memories';
const FALLBACK_KEY = 'nexus_memory_vault_v1';

function openMemoryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

function readLocalFallback(): MemoryEntry[] {
  try {
    const raw = window.localStorage.getItem(FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as MemoryEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalFallback(entries: MemoryEntry[]): void {
  try {
    window.localStorage.setItem(FALLBACK_KEY, JSON.stringify(entries));
  } catch {
    // Ignore quota errors
  }
}

export async function loadMemories(): Promise<{
  entries: MemoryEntry[];
  backend: 'IndexedDB' | 'localStorage';
}> {
  try {
    const db = await openMemoryDb();
    const entries = await new Promise<MemoryEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as MemoryEntry[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Read failed'));
    });
    db.close();

    if (entries.length === 0) {
      const local = readLocalFallback();
      if (local.length > 0) {
        return { entries: sortMemories(local), backend: 'localStorage' };
      }
    }
    const sorted = sortMemories(entries);
    writeLocalFallback(sorted);
    return { entries: sorted, backend: 'IndexedDB' };
  } catch {
    return { entries: sortMemories(readLocalFallback()), backend: 'localStorage' };
  }
}

export async function persistAllMemories(entries: MemoryEntry[]): Promise<void> {
  const sorted = sortMemories(entries);
  writeLocalFallback(sorted);

  try {
    const db = await openMemoryDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      for (const item of sorted) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Write failed'));
    });
    db.close();
  } catch {
    // Already mirrored in localStorage
  }
}

export function sortMemories(entries: MemoryEntry[]): MemoryEntry[] {
  return [...entries].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function createMemoryEntry(params: {
  title: string;
  content: string;
  category: MemoryCategory;
  pinned?: boolean;
}): MemoryEntry {
  const now = new Date().toISOString();
  return {
    id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: params.title.trim() || 'Untitled Note',
    content: params.content.trim(),
    category: params.category,
    pinned: Boolean(params.pinned),
    createdAt: now,
    updatedAt: now,
  };
}

export function buildMemoryContextForAI(entries: MemoryEntry[]): string[] {
  return sortMemories(entries)
    .slice(0, 8)
    .map((e) => `[${e.category}] ${e.title}: ${e.content}`);
}

export function parseImportedMemories(rawJson: string): MemoryEntry[] {
  const parsed = JSON.parse(rawJson) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries)
      ? (parsed as { entries: unknown[] }).entries
      : null;

  if (!list) {
    throw new Error('JSON file must contain an array of memory entries.');
  }

  const validCategories = new Set<MemoryCategory>(['preference', 'note', 'fact', 'vision']);
  const normalized: MemoryEntry[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<MemoryEntry>;
    if (typeof obj.content !== 'string' || !obj.content.trim()) continue;
    const now = new Date().toISOString();
    normalized.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id : `mem-${Date.now()}-${normalized.length}`,
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'Imported Note',
      content: obj.content.trim(),
      category:
        obj.category && validCategories.has(obj.category) ? obj.category : 'note',
      pinned: Boolean(obj.pinned),
      createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : now,
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : now,
    });
  }

  return normalized;
}

export function matchMemorySaveCommand(rawText: string): string | null {
  const trimmed = rawText.trim();
  const patterns = [
    /^remember(?:\s+that)?\s+(.+)$/i,
    /^save\s+(?:to\s+)?memory[:\s]+(.+)$/i,
    /^save\s+note[:\s]+(.+)$/i,
  ];
  for (const rx of patterns) {
    const m = rx.exec(trimmed);
    if (m && m[1]?.trim()) {
      return m[1].trim();
    }
  }
  return null;
}
