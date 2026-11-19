const apiKey = (): string | undefined => (import.meta.env?.VITE_TOMTOM_API_KEY as string | undefined)?.trim() || undefined;

export interface TomTomRoute {
  points: { lat: number; lon: number }[];
  instructions: { pointIndex: number; message: string }[];
  lengthM: number;
  timeS: number;
}

export interface GeoHit {
  label: string;
  lat: number;
  lon: number;
}

export function hasTomTomKey(): boolean {
  return !!apiKey();
}

export async function geocode(query: string, near?: { lat: number; lon: number }): Promise<GeoHit[]> {
  if (!apiKey() || !query.trim()) return [];

  const url = new URL('https://api.tomtom.com/search/2/search/.json');
  url.searchParams.set('key', apiKey()!);
  url.searchParams.set('limit', '5');
  url.searchParams.set('countrySet', 'CA');
  url.searchParams.set('typeahead', 'true');
  if (near) {
    url.searchParams.set('lat', near.lat.toString());
    url.searchParams.set('lon', near.lon.toString());
  }

  const res = await fetch(url.toString());
  if (!res.ok) throw new Error('TomTom search ' + res.status);

  const data = await res.json();
  return (data.results || []).map((r: any) => ({
    label: r.poi?.name ? `${r.poi.name}, ${r.address.freeformAddress}` : r.address.freeformAddress,
    lat: r.position.lat,
    lon: r.position.lon,
  }));
}

export async function fetchRoute(from: { lat: number; lon: number }, to: { lat: number; lon: number }): Promise<TomTomRoute | null> {
  if (!apiKey()) return null;

  const url = new URL(`https://api.tomtom.com/routing/1/calculateRoute/${from.lat},${from.lon}:${to.lat},${to.lon}/json`);
  url.searchParams.set('key', apiKey()!);
  url.searchParams.set('instructionsType', 'text');
  url.searchParams.set('language', 'en-GB');
  url.searchParams.set('routeRepresentation', 'polyline');
  url.searchParams.set('traffic', 'false');

  const res = await fetch(url.toString());
  if (!res.ok) throw new Error('TomTom route ' + res.status);

  const data = await res.json();
  const route = data.routes?.[0];
  if (!route) return null;

  const points: { lat: number; lon: number }[] = [];
  for (const leg of route.legs || []) {
    for (const point of leg.points || []) {
      points.push({ lat: point.latitude, lon: point.longitude });
    }
  }

  const instructions: { pointIndex: number; message: string }[] = [];
  for (const inst of route.guidance?.instructions || []) {
    if (inst.message) {
      instructions.push({ pointIndex: inst.pointIndex, message: inst.message });
    }
  }

  return {
    points,
    instructions,
    lengthM: route.summary.lengthInMeters,
    timeS: route.summary.travelTimeInSeconds,
  };
}
