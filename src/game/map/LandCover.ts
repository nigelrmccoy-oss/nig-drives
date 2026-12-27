import { cacheGet, cachePut } from './OverpassCache';

export type LandCoverClass = 'water' | 'trees' | 'grass' | 'crop' | 'urban' | 'bare' | 'snow';

/**
 * Step 287: Land-cover colour fallback from ESA WorldCover 2021 public WMS
 * (https://esa-worldcover.org/en, CC BY 4.0 — credit: ESA WorldCover).
 * Cached in the shared 16 GB IndexedDB/disk LRU under `v170:landcover:v1:`.
 */
const CACHE_KEY_PREFIX = 'v170:landcover:v1:';
const WMS_BASE = 'https://services.terrascope.be/wms/v2';
const CELL_DEG = 0.002; // ~220 m cell rounding for cache reuse
const FETCH_TIMEOUT_MS = 4_000;
const FAIL_COOLDOWN_MS = 60_000;

/** In-memory fast cache (including null for failed/offline cells). */
const memCache = new Map<string, LandCoverClass | null>();
const inflight = new Map<string, Promise<LandCoverClass | null>>();
let endpointFailedAt = 0;

/**
 * ESTIMATE: ESA WorldCover 2021 standard map palette (RGB) → LandCoverClass.
 * Reference: https://esa-worldcover.org/en (CC BY 4.0).
 */
const WORLDCOVER_PALETTE: Array<{ r: number; g: number; b: number; cls: LandCoverClass }> = [
  { r: 0, g: 100, b: 0, cls: 'trees' },     // 10 Tree cover
  { r: 255, g: 187, b: 34, cls: 'grass' },  // 20 Shrubland
  { r: 255, g: 255, b: 76, cls: 'grass' },  // 30 Grassland
  { r: 240, g: 150, b: 255, cls: 'crop' },  // 40 Cropland
  { r: 250, g: 0, b: 0, cls: 'urban' },     // 50 Built-up
  { r: 180, g: 180, b: 180, cls: 'bare' },  // 60 Bare / sparse vegetation
  { r: 240, g: 240, b: 240, cls: 'snow' },  // 70 Snow and ice
  { r: 0, g: 100, b: 200, cls: 'water' },   // 80 Permanent water bodies
  { r: 0, g: 150, b: 160, cls: 'water' },   // 90 Herbaceous wetland
  { r: 0, g: 207, b: 117, cls: 'trees' },   // 95 Mangroves
  { r: 250, g: 230, b: 160, cls: 'grass' }, // 100 Moss and lichen
];

/** ESTIMATE: map a LandCoverClass to a representative RGB hex tint. */
export const LAND_COVER_COLOURS: Record<LandCoverClass, number> = {
  water: 0x2b5d8f,
  trees: 0x2f5a2d,
  grass: 0x5d8242,
  crop: 0x9c8c4a,
  urban: 0x7d7d7a,
  bare: 0x9b8c78,
  snow: 0xe6edf2,
};

function cellKey(lat: number, lon: number): { key: string; cLat: number; cLon: number } {
  const cLat = Math.round(lat / CELL_DEG) * CELL_DEG;
  const cLon = Math.round(lon / CELL_DEG) * CELL_DEG;
  return {
    key: `${CACHE_KEY_PREFIX}${cLat.toFixed(3)},${cLon.toFixed(3)}`,
    cLat,
    cLon,
  };
}

function classifyRgb(r: number, g: number, b: number, a: number): LandCoverClass | null {
  if (a < 128) return null;
  let best: LandCoverClass | null = null;
  let bestDist = 85 * 85 * 3;
  for (const p of WORLDCOVER_PALETTE) {
    const dr = r - p.r;
    const dg = g - p.g;
    const db = b - p.b;
    const d2 = dr * dr + dg * dg + db * db;
    if (d2 < bestDist) {
      bestDist = d2;
      best = p.cls;
    }
  }
  return best;
}

/** Synchronous peek of the in-memory land-cover cache (returns undefined if not fetched yet). */
export function peekLandCover(lat: number, lon: number): LandCoverClass | null | undefined {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return memCache.get(cellKey(lat, lon).key);
}

/**
 * Sample ESA WorldCover class at (lat, lon).
 * Returns null if the public WMS endpoint is unreachable or has no class here.
 */
export async function sampleLandCover(lat: number, lon: number): Promise<LandCoverClass | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const { key, cLat, cLon } = cellKey(lat, lon);
  if (memCache.has(key)) return memCache.get(key) ?? null;

  const existing = inflight.get(key);
  if (existing) return existing;

  const job = (async (): Promise<LandCoverClass | null> => {
    try {
      const cached = await cacheGet<LandCoverClass | null>(key);
      if (cached && cached.data !== undefined) {
        memCache.set(key, cached.data);
        return cached.data;
      }
    } catch {
      // Cache read failed — fall through to network
    }

    if (endpointFailedAt && performance.now() - endpointFailedAt < FAIL_COOLDOWN_MS) {
      return null;
    }

    if (typeof fetch !== 'function' || typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
      return null;
    }

    const half = CELL_DEG * 0.5;
    const bbox = `${(cLon - half).toFixed(5)},${(cLat - half).toFixed(5)},${(cLon + half).toFixed(5)},${(cLat + half).toFixed(5)}`;
    const url =
      `${WMS_BASE}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=WORLDCOVER_2021_MAP` +
      `&STYLES=&FORMAT=image/png&SRS=EPSG:4326&BBOX=${bbox}&WIDTH=1&HEIGHT=1`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!resp.ok) {
        endpointFailedAt = performance.now();
        return null;
      }
      const blob = await resp.blob();
      const bmp = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        bmp.close();
        return null;
      }
      ctx.drawImage(bmp, 0, 0, 1, 1);
      bmp.close();
      const px = ctx.getImageData(0, 0, 1, 1).data;
      const cls = classifyRgb(px[0], px[1], px[2], px[3]);
      memCache.set(key, cls);
      void cachePut(key, cls).catch(() => undefined);
      return cls;
    } catch {
      endpointFailedAt = performance.now();
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();

  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }
}
