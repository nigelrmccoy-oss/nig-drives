import type { Footprint } from './BuildingBuilder';
import { GeoOrigin, latLonToTile, tileBounds } from './geo';
import { MAX_REHEIGHTS, type TileEntry } from './TileManager';

export interface TileGroundHost {
  readonly origin: GeoOrigin;
  disposed: boolean;
  tiles: Map<string, TileEntry>;
  demDirty: boolean;
  groundHeight(x: number, z: number): number;
}

/**
 * Any loaded tile near `entry` whose wall bottoms now sit > 0.3 m above
 * the ground is queued for a re-height (same path as late DEM tiles).
 */
export function checkGroundDrift(host: TileGroundHost, entry: TileEntry): void {
  const tb = tileBounds(entry.tx, entry.ty);
  const a = host.origin.toLocal(tb.south, tb.west);
  const c = host.origin.toLocal(tb.north, tb.east);
  const M = 80; // roads leave their tile bbox a little
  const x0 = Math.min(a.x, c.x) - M, x1 = Math.max(a.x, c.x) + M;
  const z0 = Math.min(a.z, c.z) - M, z1 = Math.max(a.z, c.z) + M;
  driftBox(host, x0, x1, z0, z1, entry);
}

export function driftBox(
  host: TileGroundHost,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  skip: TileEntry | null,
): void {
  if (host.disposed) return;
  for (const t of host.tiles.values()) {
    if (t === skip || t.loading || t.rebuilding || t.cancelled || t.key === 'fallback') continue;
    let drift = false;
    t.group.traverse((o) => {
      if (drift) return;
      const pr = o.userData.probes as Float32Array | undefined;
      if (!pr) return;
      for (let i = 0; i < pr.length; i += 3) {
        if (pr[i] < x0 || pr[i] > x1 || pr[i + 1] < z0 || pr[i + 1] > z1) continue;
        if (pr[i + 2] - host.groundHeight(pr[i], pr[i + 1]) > 0.3) {
          drift = true;
          return;
        }
      }
    });
    if (drift && t.reheights < MAX_REHEIGHTS) {
      t.provisional = true;
      host.demDirty = true;
    }
  }
}

export function collectFootprints(entry: TileEntry): void {
  const fps: Footprint[] = [];
  entry.group.traverse((o) => {
    const f = o.userData.footprints as Footprint[] | undefined;
    if (f) fps.push(...f);
  });
  entry.footprints = fps;
}

/**
 * v1.3.4 P2: building push-out. Returns the displacement + outward normal
 * that moves a car of radius `r` at (x, z) out of the nearest solid
 * footprint, or null. OSM buildings only collide off-road (some OSM
 * footprints overlap carriageways); procedural fillers always do.
 */
export function pushOutOfBuildings(
  host: TileGroundHost,
  x: number,
  z: number,
  r: number,
  onRoad: boolean,
  carY?: number,
): { dx: number; dz: number; nx: number; nz: number } | null {
  const ll = host.origin.toLatLon(x, z);
  const { tx, ty } = latLonToTile(ll.lat, ll.lon);
  let best: { dx: number; dz: number; nx: number; nz: number; d: number } | null = null;
  for (const e of host.tiles.values()) {
    if (e.key !== 'fallback' && Math.max(Math.abs(e.tx - tx), Math.abs(e.ty - ty)) > 1) continue;
    if (!e.footprints) continue;
    for (const f of e.footprints) {
      if (x < f.minX - r || x > f.maxX + r || z < f.minZ - r || z > f.maxZ + r) continue;
      if (onRoad && !f.always) continue;
      if (f.y !== undefined && carY !== undefined && Math.abs(carY - f.y) > 2.2) continue;
      const pts = f.pts;
      let inside = false;
      let qd = Infinity;
      let qx = 0;
      let qz = 0;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[j];
        const b = pts[i];
        if ((b.z > z) !== (a.z > z) && x < ((a.x - b.x) * (z - b.z)) / (a.z - b.z) + b.x) inside = !inside;
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const l2 = abx * abx + abz * abz;
        let t = l2 > 1e-9 ? ((x - a.x) * abx + (z - a.z) * abz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = a.x + abx * t;
        const pz = a.z + abz * t;
        const d = (x - px) ** 2 + (z - pz) ** 2;
        if (d < qd) {
          qd = d;
          qx = px;
          qz = pz;
        }
      }
      const dist = Math.sqrt(qd);
      if (!inside && dist >= r) continue;
      let nx: number;
      let nz: number;
      if (dist < 1e-4) {
        nx = 1;
        nz = 0;
      } else if (inside) {
        nx = (qx - x) / dist;
        nz = (qz - z) / dist;
      } else {
        nx = (x - qx) / dist;
        nz = (z - qz) / dist;
      }
      const push = inside ? dist + r : r - dist;
      const cand = { dx: nx * push, dz: nz * push, nx, nz, d: push };
      if (!best || cand.d > best.d) best = cand;
    }
  }
  return best ? { dx: best.dx, dz: best.dz, nx: best.nx, nz: best.nz } : null;
}
