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

const POLE_MAT = new THREE.MeshStandardMaterial({ color: 0x8a8d91, roughness: 0.6, metalness: 0.4 });
const STOP_MAT = new THREE.MeshStandardMaterial({ color: 0xc8102e, roughness: 0.5, side: THREE.DoubleSide });
const YIELD_MAT = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.5, side: THREE.DoubleSide });
const POLE_GEO = new THREE.CylinderGeometry(0.05, 0.05, 2.4, 6);
const STOP_GEO = new THREE.CylinderGeometry(0.38, 0.38, 0.03, 8);
const YIELD_GEO = new THREE.CylinderGeometry(0.45, 0.45, 0.03, 3);
const HEAD_MAT = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.7 });
const HEAD_GEO = new THREE.BoxGeometry(0.35, 1.0, 0.3);
const LAMP_GEO = new THREE.CircleGeometry(0.11, 12);
const LAMP_OFF = new THREE.MeshBasicMaterial({ color: 0x222222 });
const LAMP_ON: Record<SignalState, THREE.MeshBasicMaterial> = { red: new THREE.MeshBasicMaterial({ color: 0xff2a1a }), amber: new THREE.MeshBasicMaterial({ color: 0xffb000 }), green: new THREE.MeshBasicMaterial({ color: 0x20e070 }) };
const LAMP_ORDER: SignalState[] = ['red', 'amber', 'green'];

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
  private signals: { key: string; c: PlacedControl; lamps: THREE.Mesh[] }[] = [];

  setTile(key: string, controls: OsmControl[], place: PlaceFn): void {
    this.removeTile(key);
    const list: PlacedControl[] = controls.map((c) => ({ id: c.id, kind: c.kind, ...place(c.lat, c.lon) }));
    const meshes: THREE.Object3D[] = [];
    for (const c of list) {
      if (c.kind === 'signals') {
        const g = new THREE.Group();
        g.position.set(c.x, c.y, c.z);
        g.rotation.y = Math.atan2(c.dirX, c.dirZ);
        const pole = new THREE.Mesh(POLE_GEO, POLE_MAT);
        pole.scale.y = 2.3;
        pole.position.set(c.halfW + 0.8, 2.76, 0);
        const head = new THREE.Mesh(HEAD_GEO, HEAD_MAT);
        head.position.y = 5.4;
        g.add(pole, head);
        const lamps: THREE.Mesh[] = [];
        for (const face of [1, -1]) for (let k = 0; k < 3; k++) {
          const lamp = new THREE.Mesh(LAMP_GEO, LAMP_OFF);
          lamp.position.set(0, 5.75 - k * 0.33, face * 0.16);
          lamp.rotation.y = face > 0 ? 0 : Math.PI;
          g.add(lamp);
          lamps.push(lamp);
        }
        this.group.add(g);
        meshes.push(g);
        this.signals.push({ key, c, lamps });
        continue;
      }
      for (const side of [1, -1]) {
        const g = new THREE.Group();
        const off = side * (c.halfW + 1.2);
        g.position.set(c.x - c.dirZ * off, c.y, c.z + c.dirX * off);
        g.rotation.y = Math.atan2(c.dirX, c.dirZ);
        const pole = new THREE.Mesh(POLE_GEO, POLE_MAT);
        pole.position.y = 1.2;
        const plate = new THREE.Mesh(c.kind === 'stop' ? STOP_GEO : YIELD_GEO, c.kind === 'stop' ? STOP_MAT : YIELD_MAT);
        plate.position.y = 2.3;
        plate.rotation.x = Math.PI / 2;
        g.add(pole, plate);
        this.group.add(g);
        meshes.push(g);
      }
    }
    this.byTile.set(key, { list, meshes });
  }

  /** Positions of placed stop / yield / signal controls (spawn clearance checks). */
  positions(): Array<{ x: number; z: number }> {
    const out: Array<{ x: number; z: number }> = [];
    for (const t of this.byTile.values()) for (const c of t.list) out.push({ x: c.x, z: c.z });
    return out;
  }

  removeTile(key: string): void {
    const t = this.byTile.get(key);
    if (!t) return;
    this.signals = this.signals.filter((s) => s.key !== key);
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

  update(timeS: number): void {
    for (const s of this.signals) {
      const st = signalState(s.c.x, s.c.z, Math.atan2(s.c.dirX, -s.c.dirZ), timeS);
      s.lamps.forEach((m, i) => {
        const want = LAMP_ORDER[i % 3];
        m.material = want === st ? LAMP_ON[want] : LAMP_OFF;
      });
    }
  }

  dispose(): void {
    for (const k of [...this.byTile.keys()]) this.removeTile(k);
  }
}
