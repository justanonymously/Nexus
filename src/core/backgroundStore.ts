export interface SavedBackgroundPhoto {
  id: string;
  name: string;
  dataUrl: string;
  addedAt: string;
  width: number;
  height: number;
}

const DB_NAME = 'nexus_backgrounds_db_v1';
const STORE_NAME = 'backgrounds';
const FALLBACK_LS_KEY = 'nexus_backgrounds_fallback_v1';
const MAX_SAVED_BACKGROUNDS = 6;
const MAX_IMAGE_EDGE_PX = 1600;
const JPEG_QUALITY = 0.82;
const UPDATE_EVENT = 'nexus-backgrounds-updated';

function openBackgroundDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open background DB'));
  });
}

function notifyBackgroundsUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(UPDATE_EVENT));
  }
}

function readFallbackStorage(): SavedBackgroundPhoto[] {
  try {
    const raw = window.localStorage.getItem(FALLBACK_LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedBackgroundPhoto[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeFallbackStorage(items: SavedBackgroundPhoto[]): boolean {
  try {
    window.localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(items.slice(0, 2)));
    return true;
  } catch {
    return false;
  }
}

export async function loadSavedBackgrounds(): Promise<SavedBackgroundPhoto[]> {
  try {
    const db = await openBackgroundDb();
    return await new Promise<SavedBackgroundPhoto[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as SavedBackgroundPhoto[]) ?? [];
        items.sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
        resolve(items);
      };
      req.onerror = () => reject(req.error ?? new Error('Failed reading backgrounds'));
    });
  } catch {
    return readFallbackStorage();
  }
}

export async function compressGalleryImage(
  file: File
): Promise<SavedBackgroundPhoto> {
  if (!file.type.startsWith('image/')) {
    throw new Error(`"${file.name}" is not a valid image file.`);
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read image data.'));
    };
    reader.onerror = () => reject(new Error('Failed to read selected photo.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode selected photo.'));
    el.src = rawDataUrl;
  });

  const naturalW = img.naturalWidth || img.width || 1;
  const naturalH = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, MAX_IMAGE_EDGE_PX / Math.max(naturalW, naturalH));
  const targetW = Math.max(1, Math.round(naturalW * scale));
  const targetH = Math.max(1, Math.round(naturalH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image processing is unavailable on this browser.');
  }
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let compressedUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  // If an unusually dense photo still exceeds ~1.4MB encoded, compress once more
  if (compressedUrl.length > 1_900_000) {
    compressedUrl = canvas.toDataURL('image/jpeg', 0.68);
  }

  return {
    id: `bg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name.replace(/\.[^.]+$/, '').slice(0, 32) || 'Gallery Photo',
    dataUrl: compressedUrl,
    addedAt: new Date().toISOString(),
    width: targetW,
    height: targetH,
  };
}

export async function addBackgroundPhoto(
  file: File
): Promise<SavedBackgroundPhoto> {
  const entry = await compressGalleryImage(file);
  try {
    const db = await openBackgroundDb();
    const existing = await loadSavedBackgrounds();
    const toRemove = existing.slice(MAX_SAVED_BACKGROUNDS - 1);

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);
      for (const old of toRemove) {
        store.delete(old.id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed saving photo'));
    });
  } catch {
    const fallback = readFallbackStorage();
    const saved = writeFallbackStorage([entry, ...fallback]);
    if (!saved) {
      throw new Error('Device storage is full. Remove an older photo and try again.');
    }
  }
  notifyBackgroundsUpdated();
  return entry;
}

export async function deleteBackgroundPhoto(id: string): Promise<void> {
  try {
    const db = await openBackgroundDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed deleting photo'));
    });
  } catch {
    const fallback = readFallbackStorage().filter((item) => item.id !== id);
    writeFallbackStorage(fallback);
  }
  notifyBackgroundsUpdated();
}

export async function clearAllBackgroundPhotos(): Promise<void> {
  try {
    const db = await openBackgroundDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed clearing photos'));
    });
  } catch {
    try {
      window.localStorage.removeItem(FALLBACK_LS_KEY);
    } catch {
      // Ignore storage cleanup errors
    }
  }
  notifyBackgroundsUpdated();
}

export function subscribeBackgroundsUpdated(onUpdate: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = () => onUpdate();
  window.addEventListener(UPDATE_EVENT, handler);
  return () => window.removeEventListener(UPDATE_EVENT, handler);
}
