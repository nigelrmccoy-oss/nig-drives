import type { ElevationSampler } from './ElevationSampler';
import type { GeoOrigin } from './geo';
import type { OsmNode, OverpassClient } from './OverpassClient';
import { SHORE_HALF_M, type ShoreClass, type ShoreLines, type ShoreMask } from './ShoreMask';
import { bundledCovers, bundledShoreLines, type BundledShore } from './BundledShore';

/** OSM shore lines are fetched for the mask window plus this margin. */
const SHORE_FETCH_PAD_M = 1200;

export interface TileShoreHost {
  readonly origin: GeoOrigin;
  readonly elevation: ElevationSampler;
  shore: ShoreMask;
  shoreLines: { minX: number; minZ: number; maxX: number; maxZ: number; lines: ShoreLines } | null;
  shoreFetching: boolean;
  bundled: BundledShore | null;
  bundledLines: ShoreLines | null;
  shoreSource: 'none' | 'bundled' | 'overpass' | 'dem';
  shoreFetchRetryAt: number;
  shoreStale: boolean;
  shoreProvisional: boolean;
  shoreClassProv: boolean;
  shoreClass: (x: number, z: number) => ShoreClass;
  lakeMode: boolean;
  forceOffline: boolean;
  disposed: boolean;
  fetchGen: number;
  client: OverpassClient;
  emitStatus(message: string): void;
}

/** v1.3.5: bundled OSM outline when the whole shore window is inside its coverage. */
export function bundledLinesFor(host: TileShoreHost, cx: number, cz: number): ShoreLines | null {
  const b = host.bundled;
  if (!b) return null;
  const a = host.origin.toLatLon(cx - SHORE_HALF_M, cz - SHORE_HALF_M);
  const c = host.origin.toLatLon(cx + SHORE_HALF_M, cz + SHORE_HALF_M);
  if (!bundledCovers(b, Math.min(a.lat, c.lat), Math.min(a.lon, c.lon), Math.max(a.lat, c.lat), Math.max(a.lon, c.lon))) {
    return null;
  }
  if (!host.bundledLines) host.bundledLines = bundledShoreLines(b, (lat, lon) => host.origin.toLocal(lat, lon));
  return host.bundledLines;
}

export function shoreLinesFor(host: TileShoreHost, cx: number, cz: number): ShoreLines | null {
  const c = host.shoreLines;
  if (!c) return null;
  if (cx - SHORE_HALF_M < c.minX || cx + SHORE_HALF_M > c.maxX || cz - SHORE_HALF_M < c.minZ || cz + SHORE_HALF_M > c.maxZ) {
    return null;
  }
  return c.lines;
}

/** (Re)build the near-camera shore mask around (px, pz); fetch OSM shore lines in the background. */
export async function refreshShore(host: TileShoreHost, px: number, pz: number): Promise<void> {
  if (!host.lakeMode || host.shore.building || host.disposed) return;
  host.shore.building = true;
  host.shoreStale = false;
  try {
    const cx = Math.round(px / 25) * 25;
    const cz = Math.round(pz / 25) * 25;
    const a = host.origin.toLatLon(cx - SHORE_HALF_M, cz - SHORE_HALF_M);
    const b = host.origin.toLatLon(cx + SHORE_HALF_M, cz + SHORE_HALF_M);
    await host.elevation.preloadArea(
      Math.min(a.lat, b.lat),
      Math.min(a.lon, b.lon),
      Math.max(a.lat, b.lat),
      Math.max(a.lon, b.lon),
      6_000,
    );
    if (host.disposed) return;
    const bundled = bundledLinesFor(host, cx, cz);
    const lines = bundled ?? shoreLinesFor(host, cx, cz);
    host.shoreClassProv = false;
    const built = await host.shore.build(cx, cz, host.shoreClass, lines, () => host.disposed);
    if (built) {
      host.shoreProvisional = bundled ? false : host.shoreClassProv;
      host.shoreSource = bundled ? 'bundled' : host.shore.osm ? 'overpass' : 'dem';
    }
    if (!lines && !host.forceOffline) void fetchShoreLines(host, cx, cz);
  } finally {
    host.shore.building = false;
  }
}

export async function fetchShoreLines(host: TileShoreHost, cx: number, cz: number): Promise<void> {
  if (host.shoreFetching || host.disposed || performance.now() < host.shoreFetchRetryAt) return;
  host.shoreFetching = true;
  const r = SHORE_HALF_M + SHORE_FETCH_PAD_M;
  const a = host.origin.toLatLon(cx - r, cz - r);
  const b = host.origin.toLatLon(cx + r, cz + r);
  const gen = host.fetchGen;
  try {
    const res = await host.client.fetchShore(
      Math.min(a.lat, b.lat),
      Math.min(a.lon, b.lon),
      Math.max(a.lat, b.lat),
      Math.max(a.lon, b.lon),
      gen,
    );
    if (host.disposed || gen !== host.fetchGen) return;
    const loc = (g: OsmNode[]) => g.map((n) => host.origin.toLocal(n.lat, n.lon));
    host.shoreLines = {
      minX: cx - r,
      minZ: cz - r,
      maxX: cx + r,
      maxZ: cz + r,
      lines: { barriers: res.barriers.map(loc), landAreas: res.landAreas.map(loc), landLines: res.landLines.map(loc) },
    };
    host.shoreStale = true;
    host.emitStatus(`OSM shoreline: ${res.barriers.length} water edges, ${res.landAreas.length + res.landLines.length} piers`);
  } catch {
    // Overpass down: keep the DEM mask, try again later
    host.shoreFetchRetryAt = performance.now() + 30_000;
  } finally {
    host.shoreFetching = false;
  }
}
