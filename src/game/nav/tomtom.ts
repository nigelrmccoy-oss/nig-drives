const apiKey = (): string | undefined => (import.meta.env?.VITE_TOMTOM_API_KEY as string | undefined)?.trim() || undefined;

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
  if (near) {
    url.searchParams.set('lat', near.lat.toString());
    url.searchParams.set('lon', near.lon.toString());
  }

  const res = await fetch(url.toString());
  if (!res.ok) throw new Error('TomTom search ' + res.status);

  const data = await res.json();
  return (data.results || []).map((r: any) => ({
    label: r.address.freeformAddress,
    lat: r.position.lat,
    lon: r.position.lon,
  }));
}
