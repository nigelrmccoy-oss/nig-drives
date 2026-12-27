/**
 * "Download & cache scenery before driving": fetch the selected area's OSM
 * roads, Terrarium / HRDEM elevation and Ontario aerial imagery into the same
 * persistent map cache the game reads (IndexedDB, or the Electron disk cache),
 * before the 3D drive opens. Every step fails soft; the caller can skip.
 */
import { OverpassClient } from './OverpassClient';
import { cachedDem, cachedImagery, cacheGet } from './OverpassCache';
import { latLonToTile, tileBounds, tileKey } from './geo';
import { lonLatToTileFrac } from './ElevationSampler';
import { OIWMS } from './SatelliteImagery';

export interface PreloadProgress {
  stage: 'roads' | 'terrain' | 'scenery' | 'ready';
  message: string;
  done: number;
  total: number;
}

export interface PreloadResult {
  roadsOk: number;
  roadsFailed: number;
  terrainOk: number;
  terrainFailed: number;
  imageryOk: number;
  imageryFailed: number;
  aborted: boolean;
}

const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

function demTiles(lat: number, lon: number, z: number, radiusM: number): Array<[number, number, number]> {
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  const a = lonLatToTileFrac(lon - dLon, lat + dLat, z);
  const b = lonLatToTileFrac(lon + dLon, lat - dLat, z);
  const out: Array<[number, number, number]> = [];
  for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) out.push([z, x, y]);
  return out;
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<boolean>, onEach: () => void, signal: AbortSignal): Promise<[number, number]> {
  let ok = 0;
  let bad = 0;
  let i = 0;
  const worker = async () => {
    while (i < items.length && !signal.aborted) {
      const item = items[i++];
      let good = false;
      try {
        good = await fn(item);
      } catch {
        good = false;
      }
      if (good) ok++;
      else bad++;
      onEach();
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return [ok, bad];
}

export async function preloadScenery(
  lat: number,
  lon: number,
  onProgress: (p: PreloadProgress) => void,
  signal: AbortSignal,
): Promise<PreloadResult> {
  const res: PreloadResult = { roadsOk: 0, roadsFailed: 0, terrainOk: 0, terrainFailed: 0, imageryOk: 0, imageryFailed: 0, aborted: false };

  // Roads: the spawn tile plus its 8 neighbours (~3.3 km square).
  const { tx, ty } = latLonToTile(lat, lon);
  const roadTiles: Array<{ key: string; b: ReturnType<typeof tileBounds> }> = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) roadTiles.push({ key: tileKey(tx + dx, ty + dy), b: tileBounds(tx + dx, ty + dy) });
  // spawn tile first
  roadTiles.sort((p, q) => (p.key === tileKey(tx, ty) ? -1 : q.key === tileKey(tx, ty) ? 1 : 0));
  const client = new OverpassClient();
  let roadsDone = 0;
  onProgress({ stage: 'roads', message: 'Fetching roads… 0 / ' + roadTiles.length, done: 0, total: roadTiles.length });
  for (const t of roadTiles) {
    if (signal.aborted) break;
    try {
      const r = await client.fetchTile(t.key, t.b.south, t.b.west, t.b.north, t.b.east, undefined, 90_000, t.key === tileKey(tx, ty), () => !signal.aborted);
      if (r.partial) res.roadsFailed++;
      else res.roadsOk++;
    } catch {
      res.roadsFailed++;
    }
    roadsDone++;
    onProgress({ stage: 'roads', message: `Fetching roads… ${roadsDone} / ${roadTiles.length}`, done: roadsDone, total: roadTiles.length });
  }

  // Terrain: Terrarium z12 + z14 around the spawn, plus baked Ontario HRDEM z16 where the pack has it.
  if (!signal.aborted) {
    const dem: Array<{ url: string }> = [];
    for (const [z, x, y] of [...demTiles(lat, lon, 12, 6000), ...demTiles(lat, lon, 14, 2500)]) {
      dem.push({ url: TERRARIUM.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)) });
    }
    try {
      const idx = (await (await fetch(`${import.meta.env.BASE_URL}dem/index.json`)).json()) as { zoom?: number; rows?: Record<string, Array<[number, number]>> };
      const z = idx.zoom ?? 16;
      for (const [zz, x, y] of demTiles(lat, lon, z, 1500)) {
        const row = idx.rows?.[String(y)];
        if (zz === z && row && row.some(([a, b]) => x >= a && x <= b)) dem.push({ url: `${import.meta.env.BASE_URL}dem/${zz}/${x}/${y}.png` });
      }
    } catch {
      /* no baked pack */
    }
    let done = 0;
    onProgress({ stage: 'terrain', message: `Caching terrain… 0 / ${dem.length}`, done: 0, total: dem.length });
    const [ok, bad] = await pool(
      dem,
      4,
      async (d) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 30_000);
        const onAbort = () => ctrl.abort();
        signal.addEventListener('abort', onAbort, { once: true });
        try {
          await cachedDem(d.url, ctrl.signal);
          return true;
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
        }
      },
      () => {
        done++;
        onProgress({ stage: 'terrain', message: `Caching terrain… ${done} / ${dem.length}`, done, total: dem.length });
      },
      signal,
    );
    res.terrainOk = ok;
    res.terrainFailed = bad;
  }

  // Scenery: Ontario aerial imagery (z17) — only Ontario tiles are kept on disk (licence).
  const inOntario = lat >= 41.7 && lat <= 56.9 && lon >= -95.16 && lon <= -74.3;
  if (!signal.aborted && inOntario) {
    const img = demTiles(lat, lon, 17, 900).map(([, x, y]) => `${OIWMS}/MapServer/tile/17/${y}/${x}`);
    let done = 0;
    onProgress({ stage: 'scenery', message: `Caching scenery… 0 / ${img.length}`, done: 0, total: img.length });
    const [ok, bad] = await pool(
      img,
      4,
      async (url) => {
        await cachedImagery(url);
        return true;
      },
      () => {
        done++;
        onProgress({ stage: 'scenery', message: `Caching scenery… ${done} / ${img.length}`, done, total: img.length });
      },
      signal,
    );
    res.imageryOk = ok;
    res.imageryFailed = bad;
  }

  res.aborted = signal.aborted;
  // Confirm the spawn tile is actually persisted.
  const { tx: sx, ty: sy } = latLonToTile(lat, lon);
  const stored = (await cacheGet<unknown>('v190:tile:' + tileKey(sx, sy))) ?? (await cacheGet<unknown>('v170:tile:' + tileKey(sx, sy)));
  const ready = !res.aborted && res.roadsFailed === 0;
  onProgress({
    stage: 'ready',
    message: res.aborted
      ? 'Skipped — driving with scenery streaming in'
      : ready
        ? `Ready — roads ${res.roadsOk}, terrain ${res.terrainOk}, scenery ${res.imageryOk} cached`
        : `Roads partly cached (${res.roadsOk} ok, ${res.roadsFailed} unavailable${stored ? ', spawn tile saved' : ''}) — you can drive now`,
    done: 1,
    total: 1,
  });
  return res;
}
