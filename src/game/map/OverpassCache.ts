/**
 * v1.3.5: persistent last-good Overpass responses (IndexedDB), keyed per tile
 * / shore window / relation batch. When every mirror is slow or down, a tile
 * falls back to its cached real OSM data before the synthetic offline grid.
 * All calls fail soft (private mode, no IndexedDB, quota) → behave as a miss.
 */
const DB_NAME = 'nig-drives-overpass';
const STORE = 'responses';
export let cacheNotice = '';
interface DiskCache {
  get(key: string): Promise<Row | null>;
  put(row: Row): Promise<void>;
  stats(): Promise<{ count: number; bytes: number }>;
  clear(): Promise<void>;
  delete?(key: string): Promise<void>;
  setCap?(bytes: number): Promise<number>;
}
declare global { interface Window { mapCache?: DiskCache } }
const disk = () => typeof window !== 'undefined' ? window.mapCache : undefined;
/** v1.7: did the browser grant persistent storage (no eviction under pressure)? null = not known yet. */
export let storagePersisted: boolean | null = null;
async function askPersist(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist || disk()) return;
    storagePersisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
    if (!storagePersisted) cacheNotice = 'Browser may clear the map cache (persistent storage not granted)';
  } catch {
    storagePersisted = false;
  }
}
void askPersist();
if (typeof window !== 'undefined') window.addEventListener('pointerdown', () => {
  if (!storagePersisted) void askPersist();
}, { once: true });

interface Row {
  key: string;
  t: number;
  data: unknown;
}

let dbP: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbP) return dbP;
  dbP = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' }).createIndex('t', 't');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbP;
}

export async function cacheGet<T>(key: string): Promise<{ data: T; ageMs: number } | null> {
  const native = disk();
  if (native) {
    try { const r = await native.get(key); return r ? { data: r.data as T, ageMs: Date.now() - r.t } : null; }
    catch { cacheNotice = 'Map disk unavailable'; return null; }
  }
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => {
        const row = req.result as Row | undefined;
        resolve(row ? { data: row.data as T, ageMs: Date.now() - row.t } : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

let putCount = 0;

export async function cachePut(key: string, data: unknown): Promise<void> {
  const row = { key, t: Date.now(), data } satisfies Row;
  try {
    const native = disk();
    if (native) { await native.put(row); return; }
    const db = await openDb();
    if (!db) { cacheNotice = 'Map storage unavailable'; return; }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(row);
      tx.oncomplete = () => {
        putCount++;
        if (putCount >= 50) {
          putCount = 0;
          void (async () => {
            try {
              const estimate = await navigator.storage?.estimate?.();
              if (estimate && estimate.quota && (estimate.usage ?? 0) > Math.min(16 * 1024 ** 3, 0.8 * estimate.quota)) {
                const tx2 = db.transaction(STORE, 'readwrite');
                const cursor = tx2.objectStore(STORE).index('t').openCursor(null, 'next');
                let deleted = 0;
                cursor.onsuccess = () => {
                  const c = cursor.result;
                  if (!c || deleted >= 500) {
                    tx2.oncomplete = () => { cacheNotice = 'Map storage trimmed (oldest tiles)'; };
                    return;
                  }
                  tx2.objectStore(STORE).delete(c.primaryKey);
                  deleted++;
                  c.continue();
                };
                cursor.onerror = () => { tx2.onabort = () => {}; };
              }
            } catch {}
          })();
        }
        resolve();
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch { cacheNotice = 'Map storage full or unavailable — existing tiles kept'; }
}

export async function cacheStats(): Promise<{ count: number; bytes: number; notice: string }> {
  const native = disk();
  if (native) return { ...await native.stats(), notice: cacheNotice };
  const db = await openDb();
  let count = 0, bytes = 0;
  if (db) await new Promise<void>((resolve) => {
    const req = db.transaction(STORE).objectStore(STORE).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) { resolve(); return; }
      count++; bytes += new Blob([JSON.stringify(c.value)]).size; c.continue();
    };
    req.onerror = () => resolve();
  });
  const estimate = await navigator.storage?.estimate?.();
  if (estimate?.quota && (estimate.usage ?? 0) / estimate.quota > 0.85) cacheNotice = 'Map storage near browser quota';
  return { count, bytes, notice: cacheNotice };
}

export async function clearMapCache(): Promise<void> {
  const native = disk();
  if (native) await native.clear();
  else {
    const db = await openDb();
    if (db) await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
  }
  cacheNotice = '';
}

/** v1.9.0: delete specific cache rows (used by "Clear city cache"). Returns how many existed. */
export async function cacheDeleteMany(keys: string[]): Promise<number> {
  let removed = 0;
  const native = disk();
  if (native) {
    if (!native.delete) return 0; // older Electron preload without per-key delete
    for (const key of keys) {
      try {
        if (await native.get(key)) { await native.delete(key); removed++; }
      } catch { /* fail soft */ }
    }
    return removed;
  }
  const db = await openDb();
  if (!db) return 0;
  for (const key of keys) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const g = store.getKey(key);
        g.onsuccess = () => { if (g.result !== undefined) { store.delete(key); removed++; } };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch { resolve(); }
    });
  }
  return removed;
}

const refreshing = new Set<string>();

function toB64(bytes: Uint8Array): string {
  let b64 = '';
  for (let i = 0; i < bytes.length; i += 32 * 1024) {
    const chunk = bytes.subarray(i, i + 32 * 1024);
    b64 += String.fromCharCode(...chunk);
  }
  return btoa(b64);
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/** v1.7: Ontario aerial imagery tiles (Open Government Licence – Ontario allows keeping copies) in the same map store and 16 GB budget as roads and DEM. Never use this for Bing / Cesium ion imagery: their terms allow browser HTTP caching only. */
export async function cachedImagery(url: string): Promise<Blob> {
  const key = 'img:' + url;
  const old = await cacheGet<unknown>(key);
  if (old && old.data && typeof old.data === 'object' && 'fmt' in old.data && old.data.fmt === 'img64' && 'b64' in old.data) {
    const type = 'type' in old.data && typeof old.data.type === 'string' ? old.data.type : 'image/jpeg';
    return new Blob([new Uint8Array(fromB64(old.data.b64 as string))], { type });
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error('imagery ' + res.status);
  const blob = await res.blob();
  await cachePut(key, { fmt: 'img64', type: blob.type || 'image/jpeg', b64: toB64(new Uint8Array(await blob.arrayBuffer())) });
  return blob;
}

export async function cachedDem(url: string, signal: AbortSignal): Promise<Blob> {
  const key = `dem:${url}`;
  const old = await cacheGet<unknown>(key);
  const download = async () => {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`DEM ${res.status}`);
    const blob = await res.blob();
    await cachePut(key, { fmt: 'png64', b64: toB64(new Uint8Array(await blob.arrayBuffer())) });
    return blob;
  };
  if (!old) return download();
  let bytes: Uint8Array;
  if (Array.isArray(old.data)) {
    bytes = new Uint8Array(old.data);
    void cachePut(key, { fmt: 'png64', b64: toB64(bytes) }).catch(() => undefined);
  } else if (old.data && typeof old.data === 'object' && 'fmt' in old.data && old.data.fmt === 'png64' && 'b64' in old.data) {
    bytes = fromB64(old.data.b64 as string);
  } else {
    return download();
  }
  if (old.ageMs > 30 * 86400_000 && navigator.onLine && !refreshing.has(key)) {
    refreshing.add(key);
    void download().catch(() => undefined).finally(() => refreshing.delete(key));
  }
  return new Blob([new Uint8Array(bytes)], { type: 'image/png' });
}

/** v1.7: true when running in the Electron build (tiles are stored on disk). */
export function hasDiskCache(): boolean { return !!disk(); }

/** v1.7: Electron only; 0 = unlimited. No-op in the browser. */
export async function setDiskCapGb(gb: number): Promise<void> {
  const native = disk();
  if (!native?.setCap) return;
  try {
    await native.setCap(gb === 0 ? 0 : Math.max(1, gb) * 1024 ** 3);
  } catch {
    /* fail soft */
  }
}
