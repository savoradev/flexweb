/**
 * SavedMapsDB
 * -----------
 * Lightweight IndexedDB store (`FlexWebSavedMaps`) that persists imported `.glb` / `.gltf`
 * custom map mods (`ArrayBuffer` + metadata) across reloads without keeping inactive
 * map buffers in RAM (safe for 4 GB RAM tablets). Also discovers optional hosted mods
 * from `public/mods/maps/manifest.json` and `public/mods/cars/manifest.json`.
 */

const DB_NAME = 'FlexWebSavedMaps';
const DB_VERSION = 1;
const STORE_MAPS = 'maps';

/** Safe 4 GB RAM device size caps for imported mod files. */
export const MAX_CAR_MOD_BYTES = 45 * 1024 * 1024; // 45 MB
export const MAX_MAP_MOD_BYTES = 60 * 1024 * 1024; // 60 MB

export interface SavedMapMetadata {
  id: string;
  name: string;
  bytes?: number;
  createdAt: number;
  /** Optional hosted URL (when discovered from public/mods/maps/manifest.json). */
  url?: string;
  /** True when stored locally in IndexedDB. */
  savedInDB?: boolean;
}

export interface HostedCarModEntry {
  id: string;
  name: string;
  url: string;
  bytes?: number;
}

interface SavedMapRecord extends SavedMapMetadata {
  buffer: ArrayBuffer;
}

export function validateModFile(file: File, kind: 'car' | 'map'): string | null {
  const name = file.name || '';
  if (!/\.(glb|gltf)$/i.test(name)) {
    return `Unsupported file type. Please select a .glb or .gltf ${kind} mod file.`;
  }
  const maxBytes = kind === 'car' ? MAX_CAR_MOD_BYTES : MAX_MAP_MOD_BYTES;
  if (file.size <= 0) {
    return `The selected ${kind} mod file is empty.`;
  }
  if (file.size > maxBytes) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    const capMb = Math.round(maxBytes / (1024 * 1024));
    return `File is too large (${mb} MB). Maximum allowed size for ${kind} mods is ${capMb} MB for device stability.`;
  }
  return null;
}

function cleanMapName(fileName: string): string {
  return fileName
    .replace(/\.(glb|gltf)$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Custom Map';
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Browser storage (IndexedDB) is unavailable.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MAPS)) {
        db.createObjectStore(STORE_MAPS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open saved maps database.'));
  });
}

export async function saveUploadedMapGLB(file: File): Promise<{ meta: SavedMapMetadata; buffer: ArrayBuffer }> {
  const err = validateModFile(file, 'map');
  if (err) throw new Error(err);
  const rawBuffer = await file.arrayBuffer();
  const savedBuffer = rawBuffer.slice(0);
  const callerBuffer = rawBuffer.slice(0);
  const name = cleanMapName(file.name);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const id = `idb-map-${slug || Date.now()}`;
  const meta: SavedMapMetadata = {
    id,
    name,
    bytes: savedBuffer.byteLength,
    createdAt: Date.now(),
    savedInDB: true,
  };
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MAPS, 'readwrite');
    const store = tx.objectStore(STORE_MAPS);
    const record: SavedMapRecord = { ...meta, buffer: savedBuffer };
    store.put(record);
    tx.oncomplete = () => {
      db.close();
      resolve({ meta, buffer: callerBuffer });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to save map mod to browser storage.'));
    };
  });
}

export async function listSavedMapsMetadata(): Promise<SavedMapMetadata[]> {
  try {
    const db = await openDB();
    return await new Promise<SavedMapMetadata[]>((resolve, reject) => {
      const tx = db.transaction(STORE_MAPS, 'readonly');
      const store = tx.objectStore(STORE_MAPS);
      const out: SavedMapMetadata[] = [];
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const val = cursor.value as SavedMapRecord;
          out.push({
            id: val.id,
            name: val.name,
            bytes: val.bytes,
            createdAt: val.createdAt,
            savedInDB: true,
          });
          cursor.continue();
        } else {
          out.sort((a, b) => a.createdAt - b.createdAt);
          resolve(out);
        }
      };
      cursorReq.onerror = () => reject(cursorReq.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function loadSavedMapBuffer(id: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openDB();
    return await new Promise<ArrayBuffer | null>((resolve, reject) => {
      const tx = db.transaction(STORE_MAPS, 'readonly');
      const store = tx.objectStore(STORE_MAPS);
      const req = store.get(id);
      req.onsuccess = () => {
        const rec = req.result as SavedMapRecord | undefined;
        resolve(rec?.buffer ? rec.buffer.slice(0) : null);
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

export async function deleteSavedMapGLB(id: string): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MAPS, 'readwrite');
      const store = tx.objectStore(STORE_MAPS);
      store.delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch {
    // ignore if storage unavailable
  }
}

/** Optional discovery of hosted map mods from `public/mods/maps/manifest.json`. */
export async function fetchHostedMapMods(): Promise<SavedMapMetadata[]> {
  try {
    const res = await fetch('/mods/maps/manifest.json', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    const list = Array.isArray(data) ? data : (data && typeof data === 'object' && Array.isArray((data as { maps?: unknown[] }).maps) ? (data as { maps: unknown[] }).maps : []);
    const out: SavedMapMetadata[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { id?: string; name?: string; url?: string; file?: string; bytes?: number };
      const rawUrl = rec.url || (rec.file ? `/mods/maps/${rec.file.replace(/^\/+/, '')}` : '');
      if (!rawUrl) continue;
      const cleanName = rec.name || cleanMapName(rawUrl.split('/').pop() || 'Map Mod');
      out.push({
        id: rec.id || `hosted-map-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: cleanName,
        url: rawUrl.startsWith('/') || rawUrl.startsWith('http') ? rawUrl : `/mods/maps/${rawUrl}`,
        bytes: rec.bytes,
        createdAt: 0,
        savedInDB: false,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Optional discovery of hosted car mods from `public/mods/cars/manifest.json`. */
export async function fetchHostedCarMods(): Promise<HostedCarModEntry[]> {
  try {
    const res = await fetch('/mods/cars/manifest.json', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    const list = Array.isArray(data) ? data : (data && typeof data === 'object' && Array.isArray((data as { cars?: unknown[] }).cars) ? (data as { cars: unknown[] }).cars : []);
    const out: HostedCarModEntry[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { id?: string; name?: string; url?: string; file?: string; bytes?: number };
      const rawUrl = rec.url || (rec.file ? `/mods/cars/${rec.file.replace(/^\/+/, '')}` : '');
      if (!rawUrl) continue;
      const cleanName = rec.name || cleanMapName(rawUrl.split('/').pop() || 'Car Mod');
      out.push({
        id: rec.id || `hosted-car-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: cleanName,
        url: rawUrl.startsWith('/') || rawUrl.startsWith('http') ? rawUrl : `/mods/cars/${rawUrl}`,
        bytes: rec.bytes,
      });
    }
    return out;
  } catch {
    return [];
  }
}
