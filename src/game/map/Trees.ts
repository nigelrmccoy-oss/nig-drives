import * as THREE from 'three';

/** Maximum instanced trees per variant mesh (protects GPU memory & draw time). */
const MAX_PER_VARIANT = 3000;
/** ESTIMATE: default LOD draw distance (m); reduced on low quality. */
const DEFAULT_LOD_M = 320;
/** ESTIMATE: default per-tile woods hard cap (1 tree per ~100 m²). */
const DEFAULT_TILE_CAP = 220;
/** Minimum camera movement (m) before recomputing distance-culled instance matrices. */
const REBUILD_MOVE_M = 24;

export interface TreePoint {
  x: number;
  y: number;
  z: number;
}

interface TreeRecord {
  x: number;
  y: number;
  z: number;
  scale: number;
  variant: 0 | 1;
  rotY: number;
  tileKey: string;
}

/**
 * Instanced trees (trunks + deciduous/conifer crowns) with distance LOD and density caps.
 * Uses 3 shared geometries (1 trunk + 2 crown variants) across all trees in the world.
 */
export class Trees {
  readonly group = new THREE.Group();

  private trunkGeo: THREE.CylinderGeometry;
  private broadleafGeo: THREE.IcosahedronGeometry;
  private coniferGeo: THREE.ConeGeometry;

  private trunkMat: THREE.MeshStandardMaterial;
  private broadleafMat: THREE.MeshStandardMaterial;
  private coniferMat: THREE.MeshStandardMaterial;

  private trunkMesh: THREE.InstancedMesh;
  private broadleafMesh: THREE.InstancedMesh;
  private coniferMesh: THREE.InstancedMesh;

  private records: TreeRecord[] = [];
  private lodDistSq: number;
  private lastX = Number.NaN;
  private lastZ = Number.NaN;
  private dirty = false;

  private readonly dummy = new THREE.Object3D();

  constructor(lodDistanceM = DEFAULT_LOD_M) {
    this.group.name = 'InstancedTrees';
    const d = Math.max(120, Math.min(500, lodDistanceM));
    this.lodDistSq = d * d;

    this.trunkGeo = new THREE.CylinderGeometry(0.14, 0.24, 3.0, 6);
    this.trunkGeo.translate(0, 1.5, 0);

    this.broadleafGeo = new THREE.IcosahedronGeometry(2.1, 1);
    this.broadleafGeo.scale(1.0, 1.15, 1.0);
    this.broadleafGeo.translate(0, 4.4, 0);

    this.coniferGeo = new THREE.ConeGeometry(1.75, 5.4, 7);
    this.coniferGeo.translate(0, 4.7, 0);

    this.trunkMat = new THREE.MeshStandardMaterial({
      color: 0x5c4033,
      roughness: 0.95,
      metalness: 0.0,
    });
    this.broadleafMat = new THREE.MeshStandardMaterial({
      color: 0x2f6b2e,
      roughness: 0.88,
      metalness: 0.0,
    });
    this.coniferMat = new THREE.MeshStandardMaterial({
      color: 0x204d28,
      roughness: 0.9,
      metalness: 0.0,
    });

    const maxTrunks = MAX_PER_VARIANT * 2;
    this.trunkMesh = new THREE.InstancedMesh(this.trunkGeo, this.trunkMat, maxTrunks);
    this.broadleafMesh = new THREE.InstancedMesh(this.broadleafGeo, this.broadleafMat, MAX_PER_VARIANT);
    this.coniferMesh = new THREE.InstancedMesh(this.coniferGeo, this.coniferMat, MAX_PER_VARIANT);

    this.trunkMesh.count = 0;
    this.broadleafMesh.count = 0;
    this.coniferMesh.count = 0;

    this.trunkMesh.frustumCulled = false;
    this.broadleafMesh.frustumCulled = false;
    this.coniferMesh.frustumCulled = false;

    this.group.add(this.trunkMesh, this.broadleafMesh, this.coniferMesh);
  }

  get count(): number {
    return this.records.length;
  }

  addTree(x: number, y: number, z: number, scale = 1, variant = 0, tileKey = ''): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const s = Math.max(0.5, Math.min(2.2, Number.isFinite(scale) ? scale : 1));
    const v: 0 | 1 = (Math.abs(Math.floor(variant)) & 1) === 1 ? 1 : 0;
    const h = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
    const rotY = (h - Math.floor(h)) * Math.PI * 2;
    this.records.push({ x, y, z, scale: s, variant: v, rotY, tileKey });
    this.dirty = true;
  }

  addWoods(points: TreePoint[], densityCap: number = DEFAULT_TILE_CAP, tileKey = ''): void {
    if (!points.length) return;
    const cap = Math.max(0, Math.min(DEFAULT_TILE_CAP * 2, Math.floor(densityCap)));
    if (cap === 0) return;
    const stride = points.length > cap ? points.length / cap : 1;
    let added = 0;
    for (let idx = 0; idx < points.length && added < cap; idx += stride) {
      const p = points[Math.floor(idx)];
      if (!p) continue;
      const hash = Math.abs(Math.sin(p.x * 0.137 + p.z * 0.293) * 10000);
      const scale = 0.8 + (hash % 1) * 0.55;
      const variant = Math.floor(hash) % 3 === 0 ? 1 : 0;
      this.addTree(p.x, p.y, p.z, scale, variant, tileKey);
      added++;
    }
  }

  removeTile(tileKey: string): void {
    if (!tileKey || !this.records.length) return;
    const before = this.records.length;
    this.records = this.records.filter((r) => r.tileKey !== tileKey);
    if (this.records.length !== before) this.dirty = true;
  }

  update(playerX: number, playerZ: number): void {
    if (!Number.isFinite(playerX) || !Number.isFinite(playerZ)) return;
    const moved =
      !Number.isFinite(this.lastX) ||
      (playerX - this.lastX) ** 2 + (playerZ - this.lastZ) ** 2 > REBUILD_MOVE_M * REBUILD_MOVE_M;
    if (!this.dirty && !moved) return;
    this.lastX = playerX;
    this.lastZ = playerZ;
    this.dirty = false;
    this.rebuild(playerX, playerZ);
  }

  private rebuild(px: number, pz: number): void {
    let tCount = 0;
    let bCount = 0;
    let cCount = 0;
    const maxTrunks = this.trunkMesh.instanceMatrix.count;

    for (let i = 0; i < this.records.length; i++) {
      const r = this.records[i];
      const dx = r.x - px;
      const dz = r.z - pz;
      if (dx * dx + dz * dz > this.lodDistSq) continue;

      if (r.variant === 0) {
        if (bCount >= MAX_PER_VARIANT) continue;
      } else {
        if (cCount >= MAX_PER_VARIANT) continue;
      }
      if (tCount >= maxTrunks) break;

      this.dummy.position.set(r.x, r.y, r.z);
      this.dummy.rotation.set(0, r.rotY, 0);
      this.dummy.scale.setScalar(r.scale);
      this.dummy.updateMatrix();

      this.trunkMesh.setMatrixAt(tCount++, this.dummy.matrix);
      if (r.variant === 0) {
        this.broadleafMesh.setMatrixAt(bCount++, this.dummy.matrix);
      } else {
        this.coniferMesh.setMatrixAt(cCount++, this.dummy.matrix);
      }
    }

    this.trunkMesh.count = tCount;
    this.broadleafMesh.count = bCount;
    this.coniferMesh.count = cCount;

    this.trunkMesh.instanceMatrix.needsUpdate = true;
    this.broadleafMesh.instanceMatrix.needsUpdate = true;
    this.coniferMesh.instanceMatrix.needsUpdate = true;
  }

  clear(): void {
    this.records = [];
    this.trunkMesh.count = 0;
    this.broadleafMesh.count = 0;
    this.coniferMesh.count = 0;
    this.trunkMesh.instanceMatrix.needsUpdate = true;
    this.broadleafMesh.instanceMatrix.needsUpdate = true;
    this.coniferMesh.instanceMatrix.needsUpdate = true;
    this.dirty = false;
  }

  dispose(): void {
    this.clear();
    this.trunkGeo.dispose();
    this.broadleafGeo.dispose();
    this.coniferGeo.dispose();
    this.trunkMat.dispose();
    this.broadleafMat.dispose();
    this.coniferMat.dispose();
  }
}
