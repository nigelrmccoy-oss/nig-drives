// Overpass/Nominatim geocoding helpers for nig-drives.
// - geocode: typeahead-safe Overpass-only search (local first, then mirrors).
// - reverseGeocode: reverse lookup using is_in + nearby place nodes.
// - nominatimSearch: one-shot lookup for Enter/planRoute (rate-limited, never for autocomplete).
// Cache keys: geo:v1:<stable-hash-of-query>.

// import type { LatLon } from '../map/geo';

export interface GeoHit {
  label: string;
  lat: number;
  lon: number;
  kind: 'city' | 'town' | 'village' | 'suburb' | 'street' | 'address' | 'poi' | 'fuel' | 'charge';
  source: 'overpass' | 'nominatim' | 'photon' | 'tomtom';
}

type OverpassHit = {
  lat: number;
  lon: number;
  display_name?: string;
  class?: string;
  type?: string;
  tags?: Record<string, string>;
};

type NominatimHit = {
  lat: number;
  lon: number;
  display_name: string;
  class?: string;
  type?: string;
  address?: Record<string, string>;
};

const ONTARIO_BBOX: [number, number, number, number] = [41.68, -95.15, 56.46, -74.37]; // SW, NE
const OVERPASS_MIRRORS = [
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
] as const;

let lastNominatimRequest = 0;
const MIRROR_COOLDOWN_MS = 5 * 60_000;
const mirrorCoolUntil = new Map<string, number>();

function cacheKey(query: string): string {
  // Simple stable hash: length + first 16 chars + last 16 chars.
  const prefix = query.slice(0, 16);
  const suffix = query.slice(-16);
  return `geo:v1:${query.length}:${prefix}:${suffix}`;
}

function cacheGet(key: string): GeoHit[] | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function cachePut(key: string, hits: GeoHit[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(hits));
  } catch {
    // Ignore storage errors.
  }
}

function kindFromTags(tags: Record<string, string>): GeoHit['kind'] {
  if (tags.amenity === 'fuel') return 'fuel';
  if (tags.amenity === 'charging_station') return 'charge';
  if (tags.highway) return 'street';
  if (tags['addr:housenumber'] || tags['addr:street']) return 'address';
  if (tags['tourism'] || tags['leisure'] || tags['natural'] || tags['historic']) return 'poi';
  if (tags.place === 'city' || tags.place === 'town') return 'city';
  if (tags.place === 'village' || tags.place === 'hamlet') return 'village';
  if (tags.place === 'suburb' || tags.place === 'quarter') return 'suburb';
  return 'poi';
}

// function dedupe(hits: GeoHit[]): GeoHit[] {
//   const seen = new Map<string, GeoHit>();
//   for (const h of hits) {
//     const key = `${Math.round(h.lat * 1e5)}/${Math.round(h.lon * 1e5)}/${h.label.toLowerCase()}`;
//     if (!seen.has(key)) seen.set(key, h);
//   }
//   return Array.from(seen.values());
// }

async function fetchOverpass(query: string, near?: { lat: number; lon: number }): Promise<GeoHit[]> {
  const bbox = near ? `around:${near.lat},${near.lon},80000` : `bbox:${ONTARIO_BBOX.join(',')}`;
  const q = `[out:json][timeout:3];${bbox};(node${query};way${query};relation${query};);out center;`;
  const body = new URLSearchParams({ data: q });

  // Try local first.
  try {
    const res = await fetch('http://127.0.0.1:12346/api/interpreter', {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const json: { elements: OverpassHit[] } = await res.json();
      return json.elements
        .map((el) => ({
          label: el.display_name || '',
          lat: el.lat || 0,
          lon: el.lon || 0,
          kind: kindFromTags(el.tags || {}),
          source: 'overpass' as const,
        }))
        .filter((h) => h.label);
    }
  } catch {
    // Fall through to mirrors.
  }

  // Try mirrors. v1.9.1: a mirror that answers 429/5xx (or fails) cools down for
  // 5 minutes so repeated searches skip it and fall through quietly to Nominatim.
  for (const url of OVERPASS_MIRRORS) {
    if ((mirrorCoolUntil.get(url) ?? 0) > Date.now()) continue;
    try {
      const res = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (!res.ok && (res.status === 429 || res.status >= 500)) mirrorCoolUntil.set(url, Date.now() + MIRROR_COOLDOWN_MS);
      if (res.ok) {
        const json: { elements: OverpassHit[] } = await res.json();
        return json.elements
          .map((el) => ({
            label: el.display_name || '',
            lat: el.lat || 0,
            lon: el.lon || 0,
            kind: kindFromTags(el.tags || {}),
            source: 'overpass' as const,
          }))
          .filter((h) => h.label);
      }
    } catch {
      mirrorCoolUntil.set(url, Date.now() + MIRROR_COOLDOWN_MS);
      continue;
    }
  }

  return [];
}

async function fetchNominatim(query: string): Promise<GeoHit[]> {
  const now = Date.now();
  const sinceLast = now - lastNominatimRequest;
  if (sinceLast < 1000) await new Promise((r) => setTimeout(r, 1000 - sinceLast));
  lastNominatimRequest = now;

  // Check for custom endpoint.
  const customUrl = localStorage.getItem('nig-drives.geocodeUrl') || new URLSearchParams(window.location.search).get('geocode');
  if (customUrl && customUrl !== 'public') {
    try {
      const res = await fetch(`${customUrl}?format=jsonv2&limit=5&q=${encodeURIComponent(query)}`, {
        headers: { 'User-Agent': 'nig-drives/1.7', Referer: 'http://127.0.0.1:5173/' },
      });
      if (res.ok) {
        const json: NominatimHit[] = await res.json();
        return json.map((h) => ({
          label: h.display_name,
          lat: h.lat,
          lon: h.lon,
          kind: h.class === 'highway' ? 'street' : h.class === 'place' ? ('city' as const) : 'poi',
          source: 'photon' as const,
        }));
      }
    } catch {
      // Fall through to public Nominatim.
    }
  }

  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': 'nig-drives/1.7', Referer: 'http://127.0.0.1:5173/' },
    });
    if (res.ok) {
      const json: NominatimHit[] = await res.json();
      return json.map((h) => ({
        label: h.display_name,
        lat: h.lat,
        lon: h.lon,
        kind: h.class === 'highway' ? 'street' : h.class === 'place' ? ('city' as const) : 'poi',
        source: 'nominatim' as const,
      }));
    }
  } catch {
    // Fall through to empty array.
  }
  return [];
}

export async function geocode(query: string, near?: { lat: number; lon: number }): Promise<GeoHit[]> {
  const key = cacheKey(query);
  const cached = cacheGet(key);
  if (cached) return cached;

  // Overpass query for place, highway, addr, fuel, charging_station.
  const q = `(nwr[place~'city|town|village|hamlet|suburb|quarter']${query};nwr[highway]${query};nwr[addr:housenumber]${query};nwr[amenity~'fuel|charging_station']${query};);`;
  const hits = await fetchOverpass(q, near);
  if (hits.length) {
    // Rank by name match then distance.
    const ranked = [...hits]
      .sort((a, b) => {
        const aExact = a.label === query;
        const bExact = b.label === query;
        if (aExact !== bExact) return aExact ? -1 : 1;
        const aPrefix = a.label.startsWith(query);
        const bPrefix = b.label.startsWith(query);
        if (aPrefix !== bPrefix) return aPrefix ? -1 : 1;
        const aContains = a.label.includes(query);
        const bContains = b.label.includes(query);
        if (aContains !== bContains) return aContains ? -1 : 1;
        if (!near) return 0;
        const distA = Math.hypot(a.lat - near.lat, a.lon - near.lon);
        const distB = Math.hypot(b.lat - near.lat, b.lon - near.lon);
        return distA - distB;
      })
      .slice(0, 5);
    cachePut(key, ranked);
    return ranked;
  }
  return [];
}

export async function reverseGeocode(lat: number, lon: number): Promise<GeoHit | null> {
  // Overpass query for is_in plus nearby places.
  const q = `[out:json][timeout:3];(node(around:${lat},${lon},5000)[place~'city|town|village|hamlet|suburb|quarter'];);out;`;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const body = new URLSearchParams({ data: q });
  try {
    const res = await fetch('http://127.0.0.1:12346/api/interpreter', {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const json: { elements: OverpassHit[] } = await res.json();
      const hits = json.elements
        .map((el) => ({
          label: el.display_name || '',
          lat: el.lat || 0,
          lon: el.lon || 0,
          kind: kindFromTags(el.tags || {}),
          source: 'overpass' as const,
        }))
        .filter((h) => h.label);
      if (hits.length) {
        // Pick the nearest place.
        const nearest = hits.reduce((best, h) => {
          const dist = Math.hypot(h.lat - lat, h.lon - lon);
          return dist < (best ? Math.hypot(best.lat - lat, best.lon - lon) : Infinity) ? h : best;
        }, null as GeoHit | null);
        return nearest;
      }
    }
  } catch {
    // Fallback to Nominatim if local Overpass fails.
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=10`, {
        headers: { 'User-Agent': 'nig-drives/1.7', Referer: 'http://127.0.0.1:5173/' },
      });
      if (res.ok) {
        const json: NominatimHit = await res.json();
        return {
          label: json.display_name,
          lat: json.lat,
          lon: json.lon,
          kind: json.class === 'place' ? 'city' : 'poi',
          source: 'nominatim' as const,
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function nominatimSearch(query: string): Promise<GeoHit[]> {
  return fetchNominatim(query);
}
