import { cacheGet, cachePut } from '../map/OverpassCache';

/**
 * Step 280: live weather from Environment Canada MSC GeoMet (Open Government Licence – Canada;
 * https://eccc-msc.github.io/open-data/msc-geomet/readme_en/) and api.weather.gov
 * (https://www.weather.gov/documentation/services-web-api, no key).
 */

export interface LiveConditions {
  /** Cloud cover fraction 0..1. */
  cloud: number;
  precip: 'none' | 'rain' | 'snow';
  visibilityM: number;
  source: string;
  fetchedAt: number;
}

const KEY_PREFIX = 'v170:weather:v1:';
const STALE_MS = 20 * 60 * 1000;
const TIMEOUT_MS = 12000;
const NWS_UA = 'nig-drives/1.7 (nigel)';
const CLEAR_VIS_M = 20000;

/** ESTIMATE bounding box for Canada: 41.7–83 N, 141–52 W. */
function inCanada(lat: number, lon: number): boolean {
  return lat >= 41.7 && lat <= 83 && lon >= -141 && lon <= -52;
}

function cacheKey(lat: number, lon: number): string {
  return KEY_PREFIX + (Math.round(lat * 10) / 10).toFixed(1) + ',' + (Math.round(lon * 10) / 10).toFixed(1);
}

async function getJson(url: string, headers?: Record<string, string>): Promise<unknown> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetch(url, { headers, signal: ctl?.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** ESTIMATE bounding box for the US incl. Alaska/Hawaii (api.weather.gov coverage). */
function inUsBbox(lat: number, lon: number): boolean {
  return lat >= 18 && lat <= 72 && lon >= -180 && lon <= -64;
}

// ---------- Canada ----------

interface EcFeature {
  geometry?: { coordinates?: number[] };
  properties?: { identifier?: string; currentConditions?: Record<string, unknown> };
}

/** Condition text → precip / cloud / visibility (ESTIMATE mapping; citypage has no cloud % or visibility). */
function mapEcCondition(text: string): { precip: LiveConditions['precip']; cloud: number; visibilityM: number } {
  const t = text.toLowerCase();
  let precip: LiveConditions['precip'] = 'none';
  if (/snow|flurr|blizzard|ice pellet|freezing rain|freezing drizzle|sleet/.test(t)) precip = 'snow';
  else if (/rain|drizzle|shower|thunder/.test(t)) precip = 'rain';
  let cloud = 0.5;
  if (/mainly clear|mainly sunny|few clouds/.test(t)) cloud = 0.2;
  else if (/partly cloudy|partly sunny|a mix of sun and cloud/.test(t)) cloud = 0.45;
  else if (/mostly cloudy|mainly cloudy/.test(t)) cloud = 0.75;
  else if (/overcast/.test(t)) cloud = 1;
  else if (/cloudy/.test(t)) cloud = 0.9;
  else if (/clear|sunny/.test(t)) cloud = 0.05;
  if (precip !== 'none') cloud = Math.max(cloud, 0.9);
  let visibilityM = CLEAR_VIS_M;
  if (/fog/.test(t)) visibilityM = 800;
  else if (/mist|haze|smoke/.test(t)) visibilityM = 4000;
  else if (/heavy (rain|snow)|blizzard/.test(t)) visibilityM = 2000;
  else if (precip !== 'none') visibilityM = 8000;
  return { precip, cloud, visibilityM };
}

async function fetchCanada(lat: number, lon: number): Promise<LiveConditions | null> {
  const d = 0.6;
  const url =
    'https://api.weather.gc.ca/collections/citypageweather-realtime/items?f=json&limit=20&bbox=' +
    [lon - d, lat - d, lon + d, lat + d].map((v) => v.toFixed(3)).join(',');
  const data = (await getJson(url)) as { features?: EcFeature[] };
  const feats = (data.features ?? []).filter((f) => f.properties?.currentConditions && f.geometry?.coordinates);
  if (!feats.length) return null;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best = feats[0];
  let bestD = Infinity;
  for (const f of feats) {
    const c = f.geometry!.coordinates!;
    const dd = (c[0] - lon) ** 2 * cosLat * cosLat + (c[1] - lat) ** 2;
    if (dd < bestD) {
      bestD = dd;
      best = f;
    }
  }
  const cc = best.properties!.currentConditions!;
  const cond = (cc.condition as { en?: string } | undefined)?.en ?? '';
  const mapped = mapEcCondition(cond);
  return {
    ...mapped,
    source: 'Environment Canada MSC GeoMet citypageweather-realtime ' + (best.properties!.identifier ?? ''),
    fetchedAt: Date.now(),
  };
}

// ---------- US ----------

const CLOUD_AMOUNT: Record<string, number> = { CLR: 0, SKC: 0, FEW: 0.2, SCT: 0.45, BKN: 0.75, OVC: 1, VV: 1 };

async function fetchUs(lat: number, lon: number): Promise<LiveConditions | null> {
  const headers = { 'User-Agent': NWS_UA, Accept: 'application/geo+json' };
  const pt = (await getJson('https://api.weather.gov/points/' + lat.toFixed(4) + ',' + lon.toFixed(4), headers)) as {
    properties?: { observationStations?: string };
  };
  const stationsUrl = pt.properties?.observationStations;
  if (!stationsUrl) return null; // outside NWS coverage
  const st = (await getJson(stationsUrl, headers)) as { features?: { properties?: { stationIdentifier?: string } }[] };
  const ids = (st.features ?? []).map((f) => f.properties?.stationIdentifier).filter((s): s is string => !!s).slice(0, 3);
  for (const id of ids) {
    try {
      const obs = (await getJson('https://api.weather.gov/stations/' + id + '/observations/latest', headers)) as {
        properties?: {
          textDescription?: string;
          visibility?: { value?: number | null };
          cloudLayers?: { amount?: string }[];
          presentWeather?: { weather?: string }[];
        };
      };
      const p = obs.properties;
      if (!p) continue;
      const text = ((p.textDescription ?? '') + ' ' + (p.presentWeather ?? []).map((w) => w.weather ?? '').join(' ')).toLowerCase();
      let precip: LiveConditions['precip'] = 'none';
      if (/snow|sleet|ice pellet|freezing|blizzard|flurr/.test(text)) precip = 'snow';
      else if (/rain|drizzle|shower|thunder/.test(text)) precip = 'rain';
      let cloud = 0;
      let sawLayer = false;
      for (const l of p.cloudLayers ?? []) {
        const a = CLOUD_AMOUNT[(l.amount ?? '').toUpperCase()];
        if (a !== undefined) {
          sawLayer = true;
          cloud = Math.max(cloud, a);
        }
      }
      if (!sawLayer) cloud = /overcast/.test(text) ? 1 : /mostly cloudy/.test(text) ? 0.75 : /partly cloudy/.test(text) ? 0.45 : /cloudy/.test(text) ? 0.9 : 0.1;
      const vis = num(p.visibility?.value) ?? CLEAR_VIS_M;
      return { cloud, precip, visibilityM: vis, source: 'api.weather.gov ' + id, fetchedAt: Date.now() };
    } catch {
      /* try next station */
    }
  }
  return null;
}

/**
 * Cached live conditions for a point in Canada or the US; null on failure or elsewhere
 * (the game then keeps its manual weather preset).
 */
export async function fetchLiveWeather(lat: number, lon: number): Promise<LiveConditions | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const key = cacheKey(lat, lon);
  try {
    const hit = await cacheGet<LiveConditions>(key);
    if (hit && hit.ageMs < STALE_MS && hit.data && typeof hit.data.cloud === 'number') return hit.data;
  } catch {
    /* cache unavailable */
  }
  let out: LiveConditions | null = null;
  try {
    if (inCanada(lat, lon)) out = await fetchCanada(lat, lon);
    // The ESTIMATE Canada bbox also covers the northern US (e.g. Boston, Detroit);
    // if GeoMet has no nearby Canadian city, fall through to api.weather.gov.
    if (!out && inUsBbox(lat, lon)) out = await fetchUs(lat, lon);
  } catch {
    out = null;
  }
  if (out) {
    try {
      await cachePut(key, out);
    } catch {
      /* ignore */
    }
  }
  return out;
}
