/**
 * Fuel and charging stations from OpenStreetMap and Natural Resources Canada.
 * OSM data: © OpenStreetMap contributors (ODbL).
 * NRCAN data: © Government of Canada (Open Government Licence – Canada).
 * See https://open.canada.ca/data/en/dataset/56dd5325-4e5a-4231-939b-8042a8b753e5
 * and https://natural-resources.canada.ca/energy-efficiency/transportation-energy-efficiency/tutorial.
 */

export interface Station {
  id: string;
  lat: number;
  lon: number;
  kind: 'fuel' | 'charge';
  name: string;
  brand: string;
  fuels: string[];
  sockets: string[];
  power: string | null;
  source: 'osm' | 'nrcan';
}

async function overpassQuery(center: { lat: number; lon: number }, radiusM: number): Promise<string> {
  const lat = center.lat;
  const lon = center.lon;
  const radius = radiusM / 1000;
  const query = `
    [out:json];
    (
      node["amenity"="fuel"](around:${radius},${lat},${lon});
      way["amenity"="fuel"](around:${radius},${lat},${lon});
      node["amenity"="charging_station"](around:${radius},${lat},${lon});
      way["amenity"="charging_station"](around:${radius},${lat},${lon});
    );
    out center;
    >;
    out skel qt;
  `;
  const enc = encodeURIComponent(query);
  const urls = [
    `http://127.0.0.1:12346/api/interpreter?data=${enc}`,
    `https://overpass.kumi.systems/api/interpreter?data=${enc}`,
    `https://overpass.openstreetmap.fr/api/interpreter?data=${enc}`,
    `https://overpass.api.memomaps.de/api/interpreter?data=${enc}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' } });
      if (!res.ok) continue;
      return await res.text();
    } catch {
      continue;
    }
  }
  throw new Error('All Overpass endpoints failed');
}

function parseOsmFeatures(jsonText: string): Station[] {
  const data = JSON.parse(jsonText);
  const stations: Station[] = [];
  const seen = new Set<string>();
  for (const elem of data.elements) {
    if (!('tags' in elem)) continue;
    const tags = elem.tags;
    const kind = tags.amenity === 'charging_station' ? 'charge' : 'fuel';
    const name = tags.name || '';
    const brand = tags.brand || '';
    const fuels: string[] = [];
    const sockets: string[] = [];
    let power: string | null = null;
    if (kind === 'fuel') {
      for (const k of Object.keys(tags)) {
        if (k.startsWith('fuel:')) {
          const fuel = tags[k];
          if (typeof fuel === 'string' && fuel.trim() !== '') {
            fuels.push(fuel);
          }
        }
      }
    } else {
      for (const k of Object.keys(tags)) {
        if (k.startsWith('socket:')) {
          const socket = tags[k];
          if (typeof socket === 'string' && socket.trim() !== '') {
            sockets.push(socket);
          }
        }
      }
      if (tags['charging_station:output']) {
        power = String(tags['charging_station:output']);
      } else if (tags.maxpower) {
        power = String(tags.maxpower);
      }
    }
    const lat = elem.lat || elem.center?.lat || 0;
    const lon = elem.lon || elem.center?.lon || 0;
    const id = `${kind}-${Math.round(lat * 1e6)}-${Math.round(lon * 1e6)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    stations.push({
      id,
      lat,
      lon,
      kind,
      name,
      brand,
      fuels,
      sockets,
      power,
      source: 'osm',
    });
  }
  return stations;
}

export async function fetchStations(center: { lat: number; lon: number }, radiusM?: number): Promise<Station[]> {
  const radius = radiusM ?? 3000;
  try {
    const jsonText = await overpassQuery(center, radius);
    return parseOsmFeatures(jsonText);
  } catch {
    return [];
  }
}
