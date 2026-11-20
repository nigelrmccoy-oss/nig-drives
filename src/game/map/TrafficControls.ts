import * as THREE from 'three';
import type { OsmControl } from './OverpassClient';

export type ControlKind = OsmControl['kind'];
export type SignalState = 'green' | 'amber' | 'red';

export interface PlacedControl {
  id: number;
  kind: ControlKind;
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  halfW: number;
}

export type PlaceFn = (lat: number, lon: number) => {
  x: number;
  y: number;
  z: number;
  dirX: number;
  dirZ: number;
  halfW: number;
};

/** 60 s cycle: green 27 s, amber 3 s, red 30 s. Roads running mostly north-south are half a cycle from east-west ones; signals in the same 120 m cell share an offset so one junction stays consistent. */
export function signalState(x: number, z: number, compass: number, timeS: number): SignalState {
  const ns = Math.abs(Math.cos(compass)) >= Math.SQRT1_2;
  const cell = (((Math.floor(x / 120) * 7 + Math.floor(z / 120) * 13) % 60) + 60) % 60;
  const t = (((timeS + cell + (ns ? 0 : 30)) % 60) + 60) % 60;
  return t < 27 ? 'green' : t < 30 ? 'amber' : 'red';
}

export class TrafficControls {
  readonly group = new THREE.Group();
  private byTile = new Map<string, { list: PlacedControl[]; meshes: THREE.Object3D[] }>();

  setTile(key: string, controls: OsmControl[], place: PlaceFn): void {
    this.removeTile(key);
    const list: PlacedControl[] = controls.map((c) => ({ id: c.id, kind: c.kind, ...place(c.lat, c.lon) }));
    this.byTile.set(key, { list, meshes: [] });
  }

  removeTile(key: string): void {
    const t = this.byTile.get(key);
    if (!t) return;
    for (const m of t.meshes) this.group.remove(m);
    this.byTile.delete(key);
  }

  /** First control within 8 m of the route ahead whose road runs along the route (|cos| > 0.7), up to maxM metres from the car. */
  nextOnRoute(
    points: { x: number; z: number }[],
    fromIndex: number,
    carX: number,
    carZ: number,
    maxM: number
  ): { c: PlacedControl; distM: number } | null {
    let best: { c: PlacedControl; distM: number } | null = null;
    let along = 0;
    let px = carX;
    let pz = carZ;
    for (let i = Math.max(0, fromIndex) + 1; i < points.length && along < maxM; i++) {
      const sx = points[i].x - px;
      const sz = points[i].z - pz;
      const len = Math.hypot(sx, sz) || 1e-6;
      for (const t of this.byTile.values()) for (const c of t.list) {
        if (Math.abs(c.dirX * sx + c.dirZ * sz) / len < 0.7) continue;
        const u = ((c.x - px) * sx + (c.z - pz) * sz) / (len * len);
        if (u < 0 || u > 1) continue;
        const ex = px + sx * u - c.x;
        const ez = pz + sz * u - c.z;
        if (ex * ex + ez * ez > 64) continue;
        const d = along + u * len;
        if (d <= maxM && (!best || d < best.distM)) best = { c, distM: d };
      }
      if (best) return best;
      along += len;
      px = points[i].x;
      pz = points[i].z;
    }
    return best;
  }

  dispose(): void {
    for (const k of [...this.byTile.keys()]) this.removeTile(k);
  }
}
