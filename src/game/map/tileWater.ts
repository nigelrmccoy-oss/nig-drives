import type { ShoreMask } from './ShoreMask';
import type { AreaSample, WaterMap } from './WaterMap';
import type { WaterInfo } from './TileManager';

/**
 * Great Lakes: Terrarium stores them as flat surfaces at their mean level, so
 * a lake-level water plane + sinking that flat surface draws them as water
 * (OSM's Lake Ontario multipolygon is far too big to fetch per tile).
 */
export const LAKE_FLAT_M = 0.35;
export const LAKE_NOISE_M = 1.4;
const LAKE_PROBE_R = [45, 110];
/** v1.3.4: OSM-dry shore cells the DEM had sunk are lifted to at least this far above the lake. */
const SHORE_LAND_M = 0.3;
/** Car wheel contact sits this far under the lake / sea surface when it drives in. */
const WATER_WADE_M = 0.55;

export interface TileWaterHost {
  lakeMode: boolean;
  seaRel: number;
  waterMap: WaterMap;
  areaTmp: AreaSample;
  provisionalSamples: number;
  shore: ShoreMask;
  onGroundRoad(x: number, z: number): boolean;
  demHeightLocal(x: number, z: number): number;
  planeShown(): boolean;
  drawnAt(x: number, z: number): number;
  groundHeight(x: number, z: number): number;
  visibleGround(x: number, z: number, g: number): number;
}

/** Bathymetry → just under the sea-level water plane (SF Bay is water, not a bowl). */
export function clampSea(
  host: TileWaterHost,
  y: number,
  lat: number,
  lon: number,
  src: { sampleRelative(lat: number, lon: number): number | null },
): number {
  if (!host.lakeMode) return y < host.seaRel - 1.5 ? host.seaRel - 1.5 : y;
  // Great Lakes are flat in Terrarium at their surface level: sink that
  // surface just under the lake-level water plane so it reads as water.
  const d = y - host.seaRel;
  if (d < LAKE_FLAT_M) return host.seaRel - 1.5;
  if (d > LAKE_NOISE_M) return y;
  // DEM noise in the lake (0.4–1.3 m bumps) used to poke through as green
  // patches: a near-level sample that is mostly surrounded by lake is lake.
  const mLat = 1 / 111_320;
  const mLon = mLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  let wet = 0;
  let n = 0;
  for (const r of LAKE_PROBE_R) {
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + r * 0.01;
      const v = src.sampleRelative(lat + Math.sin(a) * r * mLat, lon + Math.cos(a) * r * mLon);
      if (v === null) continue;
      n++;
      if (v - host.seaRel < LAKE_FLAT_M) wet++;
    }
  }
  return n > 0 && wet / n >= 0.6 ? host.seaRel - 1.5 : y;
}

/** Is this point under the sea / Great-Lake plane or inside an OSM water polygon? */
export function isWaterLocal(host: TileWaterHost, x: number, z: number): boolean {
  // v1.3.6 P2-4: roads and their bridges / ramps are dry, whatever the mask says
  if (host.onGroundRoad(x, z)) return false;
  if (host.waterMap.size && host.waterMap.sample(x, z, host.areaTmp).water > 0.5) return true;
  if (host.seaRel < -1e5) return false;
  const before = host.provisionalSamples;
  const y = shoreAdjust(host, x, z, host.demHeightLocal(x, z));
  host.provisionalSamples = before;
  return y <= host.seaRel - 1;
}

/**
 * v1.3.4: inside the near-camera shore mask the lake / land split follows
 * OSM (and the 2.5 m raster), not the 7 m DEM: water cells are sunk under
 * the plane, dry cells the DEM had sunk are lifted just above it.
 */
export function shoreAdjust(host: TileWaterHost, x: number, z: number, dem: number): number {
  // v1.3.5: a DEM-only mask (no OSM / bundled outline) is no better than
  // the raw DEM and was 2–3× further off in QA — keep the 1.3.3 shore then.
  if (!host.lakeMode || !host.shore.ready || !host.shore.osm) return dem;
  const w = host.shore.sample(x, z);
  if (Number.isNaN(w)) return dem;
  const sunk = host.seaRel - 1.5;
  const landY = dem < host.seaRel + SHORE_LAND_M ? host.seaRel + SHORE_LAND_M : dem;
  if (w <= 0.3) return landY;
  if (w >= 0.7) return sunk;
  const t = (w - 0.3) / 0.4;
  return landY + (sunk - landY) * t * t * (3 - 2 * t);
}

/** Lake / sea / OSM water under (x, z) → wading height, else null. */
export function waterInfo(host: TileWaterHost, x: number, z: number, groundY?: number): WaterInfo | null {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  if (host.onGroundRoad(x, z)) return null;
  if (host.waterMap.size) {
    const s = host.waterMap.sample(x, z, host.areaTmp);
    if (s.water > 0.5) {
      const g = groundY ?? host.groundHeight(x, z);
      let surf = Number.isFinite(s.level) ? s.level : g + 0.6;
      // v1.3.6 P2-3: a river mouth sunk to the lake reads as the lake — and
      // only where the drawn ground really is under the plane (the 4.7 m
      // near-ring mesh rounds the sunk bank up: Humber +58 cm drawn land)
      if (host.planeShown() && g < host.seaRel) {
        const d = host.drawnAt(x, z);
        if (!Number.isFinite(s.level) && Number.isFinite(d) && d >= host.seaRel - 0.05) return null;
        surf = Math.max(surf, host.seaRel);
      }
      return { y: Math.max(g, surf - WATER_WADE_M), surface: surf };
    }
  }
  if (host.seaRel < -1e5) return null;
  // v1.3.6 P2-1: inside the near ring the lake is wherever the drawn ground
  // is under the drawn plane — physics and pixels can no longer disagree
  // (1.3.5 QA: ~800 cells/site looked wet but were dry, and the reverse).
  if (host.planeShown()) {
    const drawn = host.drawnAt(x, z);
    const g = groundY ?? host.groundHeight(x, z);
    if (Number.isFinite(drawn)) {
      if (drawn >= host.seaRel - 0.05) return null;
      return { y: Math.max(host.seaRel - WATER_WADE_M, Math.max(drawn, Math.min(g, host.seaRel))), surface: host.seaRel };
    }
    // beyond the near ring: what the near ring will draw there ≈ the ground
    if (g >= host.seaRel - 0.05) return null;
    return { y: Math.max(host.seaRel - WATER_WADE_M, g), surface: host.seaRel };
  }
  if (!isWaterLocal(host, x, z)) return null;
  // v1.3.5 P2-1: the 2.5 m mask / DEM can call a cell wet where the 6.25 m
  // mesh is still visibly land (shore band) — the car then sat ~0.8 m into
  // the drawn ground. Ride on what is drawn: visibly dry → not water.
  const vis = host.visibleGround(x, z, groundY ?? host.groundHeight(x, z));
  if (vis >= host.seaRel - 0.05) return null;
  return { y: Math.max(host.seaRel - WATER_WADE_M, vis), surface: host.seaRel };
}
