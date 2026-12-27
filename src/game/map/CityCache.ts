/**
 * v1.9.0: per-city view of the persistent map cache, for the Start Menu
 * cache-status badge and the Options "Clear city cache" button.
 *
 * Cache keys are rebuilt from the same tile maths the preloader and the
 * streaming loaders use, so this works for IndexedDB (browser) and the
 * Electron disk cache (which stores hashed file names and cannot be listed).
 * A city's area is a box of CITY_RADIUS_M around its spawn point.
 */
import { cacheGet, cacheDeleteMany } from './OverpassCache';
import { latLonToTile, tileKey } from './geo';
import { lonLatToTileFrac } from './ElevationSampler';
import { OIWMS } from './SatelliteImagery';
import type { CitySpawn } from '../cities';

export const CITY_RADIUS_M = 6000;
const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const ROAD_PREFIXES = ['v190:', 'v170:', 'v160:', 'v150:'];

export interface CityCacheStatus {
  roads: number;
  terrain: number;
  imagery: number;
  total: number;
}

function box(lat: number, lon: number, radiusM: number) {
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { south: lat - dLat, north: lat + dLat, west: lon - dLon, east: lon + dLon };
}

function xyzInBox(lat: number, lon: number, z: number, radiusM: number): Array<[number, number, number]> {
  const b = box(lat, lon, radiusM);
  const a = lonLatToTileFrac(b.west, b.north, z);
  const c = lonLatToTileFrac(b.east, b.south, z);
  const out: Array<[number, number, number]> = [];
  for (let x = Math.floor(a.x); x <= Math.floor(c.x); x++) for (let y = Math.floor(a.y); y <= Math.floor(c.y); y++) out.push([z, x, y]);
  return out;
}

/** Every cache key that belongs to this city's area, grouped by kind. */
export function cityCacheKeys(city: CitySpawn): { roads: string[]; terrain: string[]; imagery: string[] } {
  const b = box(city.lat, city.lon, CITY_RADIUS_M);
  const sw = latLonToTile(b.south, b.west);
  const ne = latLonToTile(b.north, b.east);
  const roads: string[] = [];
  for (let tx = sw.tx; tx <= ne.tx; tx++) {
    for (let ty = sw.ty; ty <= ne.ty; ty++) {
      for (const p of ROAD_PREFIXES) roads.push(p + 'tile:' + tileKey(tx, ty));
    }
  }
  const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? './';
  const terrain: string[] = [];
  for (const [z, x, y] of [...xyzInBox(city.lat, city.lon, 12, CITY_RADIUS_M), ...xyzInBox(city.lat, city.lon, 14, CITY_RADIUS_M)]) {
    terrain.push('dem:' + TERRARIUM.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y)));
  }
  for (const [z, x, y] of xyzInBox(city.lat, city.lon, 16, CITY_RADIUS_M)) {
    terrain.push('dem:' + base + 'dem/' + z + '/' + x + '/' + y + '.png');
  }
  const imagery: string[] = [];
  const inOntario = city.lat >= 41.7 && city.lat <= 56.9 && city.lon >= -95.16 && city.lon <= -74.3;
  if (inOntario) {
    for (const [, x, y] of xyzInBox(city.lat, city.lon, 17, CITY_RADIUS_M)) imagery.push('img:' + OIWMS + '/MapServer/tile/17/' + y + '/' + x);
  }
  return { roads, terrain, imagery };
}

async function countPresent(keys: string[]): Promise<number> {
  let n = 0;
  const chunk = 64;
  for (let i = 0; i < keys.length; i += chunk) {
    const hits = await Promise.all(keys.slice(i, i + chunk).map((k) => cacheGet<unknown>(k).catch(() => null)));
    for (const h of hits) if (h) n++;
  }
  return n;
}

export async function cityCacheStatus(city: CitySpawn): Promise<CityCacheStatus> {
  const k = cityCacheKeys(city);
  const [roads, terrain, imagery] = await Promise.all([countPresent(k.roads), countPresent(k.terrain), countPresent(k.imagery)]);
  return { roads, terrain, imagery, total: roads + terrain + imagery };
}

/** Remove this city's cached roads, terrain and Ontario imagery only. Returns rows removed. */
export async function clearCityCache(city: CitySpawn): Promise<number> {
  const k = cityCacheKeys(city);
  return cacheDeleteMany([...k.roads, ...k.terrain, ...k.imagery]);
}

export function formatCityCache(city: CitySpawn, s: CityCacheStatus): string {
  if (s.total === 0) return city.name + ' cache: nothing cached yet';
  return city.name + ' cache: ' + s.roads + ' road · ' + s.terrain + ' terrain · ' + s.imagery + ' imagery tiles';
}

