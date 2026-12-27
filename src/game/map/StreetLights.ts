import * as THREE from 'three';

/** Maximum instanced lamp posts drawn within LOD range. */
const MAX_LAMPS = 2500;
/** ESTIMATE: real punctual PointLights only for the nearest N lamps to protect FPS. */
const PUNCTUAL_LIGHT_COUNT = 10;
/** ESTIMATE: LOD draw distance for lamp post meshes (m). */
const DEFAULT_LOD_M = 280;
/** Minimum camera movement (m) before rebuilding LOD / reassigning punctual lights. */
const REBUILD_MOVE_M = 16;
/** Lamp height (m). */
const POLE_HEIGHT_M = 7.2;

interface LampRecord {
  x: number;
  y: number;
  z: number;
  tileKey: string;
}

/**
 * Instanced street lamps with night-only emissive heads and a small pool of
 * real PointLights reassigned to the nearest lamps around the player.
 */
export class StreetLights {
  readonly group = new THREE.Group();

  private poleGeo: THREE.CylinderGeometry;
  private headGeo: THREE.BoxGeometry;

  private poleMat: THREE.MeshStandardMaterial;
  private headMat: THREE.MeshStandardMaterial;

  private poleMesh: THREE.InstancedMesh;
  private headMesh: THREE.InstancedMesh;

  private lights: THREE.PointLight[] = [];
  private records: LampRecord[] = [];
  private nightOn = false;
  private lodDistSq: number;
  private lastX = Number.NaN;
  private lastZ = Number.NaN;
  private dirty = false;

  private readonly dummy = new THREE.Object3D();

  constructor(lodDistanceM = DEFAULT_LOD_M, maxPointLights = PUNCTUAL_LIGHT_COUNT) {
    this.group.name = 'InstancedStreetLights';
    const d = Math.max(100, Math.min(450, lodDistanceM));
    this.lodDistSq = d * d;

    this.poleGeo = new THREE.CylinderGeometry(0.08, 0.13, POLE_HEIGHT_M, 6);
    this.poleGeo.translate(0, POLE_HEIGHT_M * 0.5, 0);

    this.headGeo = new THREE.BoxGeometry(0.55, 0.16, 0.28);
    this.headGeo.translate(0.22, POLE_HEIGHT_M, 0);

    this.poleMat = new THREE.MeshStandardMaterial({
      color: 0x4b525c,
      roughness: 0.65,
      metalness: 0.55,
    });
    this.headMat = new THREE.MeshStandardMaterial({
      color: 0xd8dce2,
      emissive: new THREE.Color(0xffd28a),
      emissiveIntensity: 0,
      roughness: 0.35,
      metalness: 0.1,
    });

    this.poleMesh = new THREE.InstancedMesh(this.poleGeo, this.poleMat, MAX_LAMPS);
    this.headMesh = new THREE.InstancedMesh(this.headGeo, this.headMat, MAX_LAMPS);
    this.poleMesh.count = 0;
    this.headMesh.count = 0;
    this.poleMesh.frustumCulled = false;
    this.headMesh.frustumCulled = false;
    this.group.add(this.poleMesh, this.headMesh);

    const nLights = Math.max(0, Math.min(16, Math.floor(maxPointLights)));
    for (let i = 0; i < nLights; i++) {
      const l = new THREE.PointLight(0xffcf82, 0, 26, 1.8);
      l.visible = false;
      this.lights.push(l);
      this.group.add(l);
    }
  }

  get count(): number {
    return this.records.length;
  }

  addLamp(x: number, y: number, z: number, tileKey = ''): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    this.records.push({ x, y, z, tileKey });
    this.dirty = true;
  }

  removeTile(tileKey: string): void {
    if (!tileKey || !this.records.length) return;
    const before = this.records.length;
    this.records = this.records.filter((r) => r.tileKey !== tileKey);
    if (this.records.length !== before) this.dirty = true;
  }

  setNight(on: boolean): void {
    if (this.nightOn === on) return;
    this.nightOn = on;
    this.headMat.emissiveIntensity = on ? 3.0 : 0;
    if (!on) {
      for (const l of this.lights) {
        l.intensity = 0;
        l.visible = false;
      }
    } else if (Number.isFinite(this.lastX) && Number.isFinite(this.lastZ)) {
      this.updatePointLights(this.lastX, this.lastZ);
    }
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
    if (this.nightOn) this.updatePointLights(playerX, playerZ);
  }

  private rebuild(px: number, pz: number): void {
    let count = 0;
    for (let i = 0; i < this.records.length && count < MAX_LAMPS; i++) {
      const r = this.records[i];
      const dx = r.x - px;
      const dz = r.z - pz;
      if (dx * dx + dz * dz > this.lodDistSq) continue;

      this.dummy.position.set(r.x, r.y, r.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();

      this.poleMesh.setMatrixAt(count, this.dummy.matrix);
      this.headMesh.setMatrixAt(count, this.dummy.matrix);
      count++;
    }
    this.poleMesh.count = count;
    this.headMesh.count = count;
    this.poleMesh.instanceMatrix.needsUpdate = true;
    this.headMesh.instanceMatrix.needsUpdate = true;
  }

  private updatePointLights(px: number, pz: number): void {
    if (!this.lights.length) return;
    const maxDistSq = 95 * 95;
    const nearest: Array<{ r: LampRecord; d2: number }> = [];
    for (let i = 0; i < this.records.length; i++) {
      const r = this.records[i];
      const dx = r.x - px;
      const dz = r.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 > maxDistSq) continue;
      if (nearest.length < this.lights.length) {
        nearest.push({ r, d2 });
      } else {
        let worst = 0;
        for (let j = 1; j < nearest.length; j++) {
          if (nearest[j].d2 > nearest[worst].d2) worst = j;
        }
        if (d2 < nearest[worst].d2) nearest[worst] = { r, d2 };
      }
    }
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      const hit = nearest[i];
      if (hit) {
        l.position.set(hit.r.x, hit.r.y + POLE_HEIGHT_M - 0.25, hit.r.z);
        l.intensity = 18;
        l.visible = true;
      } else {
        l.intensity = 0;
        l.visible = false;
      }
    }
  }

  clear(): void {
    this.records = [];
    this.poleMesh.count = 0;
    this.headMesh.count = 0;
    this.poleMesh.instanceMatrix.needsUpdate = true;
    this.headMesh.instanceMatrix.needsUpdate = true;
    for (const l of this.lights) {
      l.intensity = 0;
      l.visible = false;
    }
    this.dirty = false;
  }

  dispose(): void {
    this.clear();
    this.poleGeo.dispose();
    this.headGeo.dispose();
    this.poleMat.dispose();
    this.headMat.dispose();
    for (const l of this.lights) {
      this.group.remove(l);
      l.dispose();
    }
    this.lights = [];
  }
}
