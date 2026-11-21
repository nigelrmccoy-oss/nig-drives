import * as THREE from 'three';
import type { OsmExit, OsmWay } from './OverpassClient';
import type { PlaceFn } from './TrafficControls';

const POST_MAT = new THREE.MeshStandardMaterial({ color: 0x8a8d91, roughness: 0.6, metalness: 0.4 });
const POST_GEO = new THREE.BoxGeometry(0.22, 6.6, 0.22);
const BOARD_GEO = new THREE.PlaneGeometry(4.8, 2.4);

/** Sign text for an exit: 'EXIT 278' plus up to three destination lines (from the motorway_link that starts at the node, else the junction name). */
export function exitText(e: OsmExit, ways: OsmWay[]): { top: string; lines: string[] } {
  const link = ways.find((w) => {
    if (w.tags.highway !== 'motorway_link' || w.geometry.length < 2) return false;
    const g = w.geometry[0];
    return Math.abs(g.lat - e.lat) < 1e-6 && Math.abs(g.lon - e.lon) < 1e-6;
  });
  const lines: string[] = [];
  const dest = link?.tags.destination ?? '';
  for (const d of dest.split(';')) if (d.trim()) lines.push(d.trim());
  const dref = link?.tags['destination:ref'] ?? '';
  if (dref.trim()) lines.unshift(dref.split(';').join(' / '));
  if (!lines.length && e.name) lines.push(e.name);
  return { top: e.ref ? 'EXIT ' + e.ref : 'EXIT', lines: lines.slice(0, 3) };
}

function boardTexture(top: string, lines: string[]): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#0b6e3a';
  g.fillRect(0, 0, 512, 256);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 8;
  g.strokeRect(10, 10, 492, 236);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.font = 'bold 44px system-ui, sans-serif';
  g.fillText(top, 256, 66);
  g.font = 'bold 36px system-ui, sans-serif';
  lines.forEach((l, i) => g.fillText(l.length > 24 ? l.slice(0, 23) + '…' : l, 256, 122 + i * 46));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** v1.7: green exit signs at OSM motorway_junction nodes, placed on the right of the carriageway, facing traffic. */
export class ExitSigns {
  readonly group = new THREE.Group();
  private byTile = new Map<string, { meshes: THREE.Object3D[]; mats: THREE.MeshBasicMaterial[] }>();

  setTile(key: string, exits: OsmExit[], ways: OsmWay[], place: PlaceFn): void {
    this.removeTile(key);
    if (!exits.length) return;
    const meshes: THREE.Object3D[] = [];
    const mats: THREE.MeshBasicMaterial[] = [];
    for (const e of exits) {
      const p = place(e.lat, e.lon);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
      const t = exitText(e, ways);
      const side = p.halfW + 3.5;
      const g = new THREE.Group();
      g.position.set(p.x - p.dirZ * side, p.y, p.z + p.dirX * side);
      g.rotation.y = Math.atan2(-p.dirX, -p.dirZ);
      for (const ox of [-1.9, 1.9]) {
        const post = new THREE.Mesh(POST_GEO, POST_MAT);
        post.position.set(ox, 3.3, -0.05);
        g.add(post);
      }
      const mat = new THREE.MeshBasicMaterial({ map: boardTexture(t.top, t.lines), side: THREE.DoubleSide });
      const board = new THREE.Mesh(BOARD_GEO, mat);
      board.position.y = 5.4;
      g.add(board);
      this.group.add(g);
      meshes.push(g);
      mats.push(mat);
    }
    this.byTile.set(key, { meshes, mats });
  }

  removeTile(key: string): void {
    const t = this.byTile.get(key);
    if (!t) return;
    for (const m of t.meshes) this.group.remove(m);
    for (const m of t.mats) {
      m.map?.dispose();
      m.dispose();
    }
    this.byTile.delete(key);
  }

  dispose(): void {
    for (const key of [...this.byTile.keys()]) this.removeTile(key);
  }
}
