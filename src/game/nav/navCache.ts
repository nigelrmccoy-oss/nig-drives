import { cacheGet, cachePut } from '../map/OverpassCache';

export const GEO_CACHE_VER = 'v1';
export const ROUTE_CACHE_VER = 'v1';

export interface GeoHit {
  lat: number;
  lon: number;
  display_name: string;
  class?: string;
  type?: string;
  address?: Record<string, string>;
}

export interface RouteCacheEntry {
  fmt: 'route:v1';
  points: { lat: number; lon: number }[];
  instructions: { pointIndex: number; message: string }[];
  lengthM: number;
  timeS: number;
  destLabel: string;
}

export interface GeoCacheEntry {
  fmt: 'geo:v1';
  hits: GeoHit[];
}

function roundCoord(n: number, decimals = 5): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

function hashString(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    const char = s.charCodeAt(i);
    h = (h << 5) - h + char;
    h |= 0;
  }
  return h.toString(36);
}

export function geoKey(query: string, near?: { lat: number; lon: number }): string {
  const trimmed = query.trim();
  const nearPart = near
    ? `${roundCoord(near.lat)}/${roundCoord(near.lon)}`
    : 'none';
  const payload = `${trimmed}|${nearPart}`;
  return `geo:${GEO_CACHE_VER}:${hashString(payload)}`;
}

export function routeKey(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
  via?: { lat: number; lon: number }[],
): string {
  const fromR = `${roundCoord(from.lat)}/${roundCoord(from.lon)}`;
  const toR = `${roundCoord(to.lat)}/${roundCoord(to.lon)}`;
  const viaR = via
    ? via.map(p => `${roundCoord(p.lat)}/${roundCoord(p.lon)}`).join('|')
    : '';
  const payload = `${fromR}|${toR}|${viaR}`;
  return `route:${ROUTE_CACHE_VER}:${hashString(payload)}`;
}

export async function getCachedGeocode(key: string): Promise<GeoCacheEntry | null> {
  const raw = await cacheGet(key);
  return raw ? (raw.data as GeoCacheEntry) : null;
}

export async function putCachedGeocode(key: string, entry: GeoCacheEntry): Promise<void> {
  await cachePut(key, entry);
}

export async function getCachedRoute(key: string): Promise<RouteCacheEntry | null> {
  const raw = await cacheGet(key);
  return raw ? (raw.data as RouteCacheEntry) : null;
}

export async function putCachedRoute(key: string, entry: RouteCacheEntry): Promise<void> {
  await cachePut(key, entry);
}
