import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { upgradeModelMaterials } from './CarMaterials';

const raw = (import.meta.env?.BASE_URL as string | undefined) ?? './';
const base = raw.endsWith('/') ? raw : raw + '/';

export interface CarCredit {
  id: string;
  title: string;
  author: string;
  url: string;
  licence: string;
  changes?: string;
}

export function carAssetUrl(path: string): string {
  return `${base}${path}`;
}

let creditsPromise: Promise<CarCredit[]> | null = null;

export function loadCarCredits(): Promise<CarCredit[]> {
  if (creditsPromise) return creditsPromise;
  creditsPromise = (async () => {
    try {
      const res = await fetch(carAssetUrl('models/cars/credits.json'));
      if (!res.ok) return [];
      const json = await res.json();
      if (!Array.isArray(json)) return [];
      return json.filter((e: unknown): e is CarCredit => {
        if (typeof e !== 'object' || e === null) return false;
        const o = e as Record<string, unknown>;
        return (
          'id' in o &&
          'title' in o &&
          'author' in o &&
          'url' in o &&
          'licence' in o &&
          typeof o.id === 'string' &&
          typeof o.title === 'string' &&
          typeof o.author === 'string' &&
          typeof o.url === 'string' &&
          typeof o.licence === 'string' &&
          (o.changes === undefined || typeof o.changes === 'string')
        );
      });
    } catch {
      return [];
    }
  })();
  return creditsPromise;
}

const modelCache = new Map<string, Promise<THREE.Group | null>>();

export function loadCarModel(id: string): Promise<THREE.Group | null> {
  if (modelCache.has(id)) return modelCache.get(id)!;
  const promise = (async () => {
    try {
      const credits = await loadCarCredits();
      const credit = credits.find((c) => c.id === id);
      if (!credit) return null;
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.loadAsync(carAssetUrl(`models/cars/${id}.glb`));
      upgradeModelMaterials(gltf.scene);
      return gltf.scene;
    } catch (err) {
      console.warn('[CarModels]', id, err);
      return null;
    }
  })();
  modelCache.set(id, promise);
  return promise;
}

export function fitCarModel(scene: THREE.Group, spec: { length: number; width: number }): THREE.Group {
  const model = new THREE.Group();
  model.add(scene.clone(true));
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  const s = spec.length / Math.max(size.z, 0.01);
  model.scale.setScalar(s);
  model.position.set(-c.x * s, -box.min.y * s, -c.z * s);
  if (Math.abs(size.x * s - spec.width) / spec.width > 0.15) {
    console.warn('[CarModels] width mismatch', spec, size.x * s, spec.width);
  }
  const fit = new THREE.Group();
  fit.name = 'car-model';
  fit.add(model);
  return fit;
}

export async function applyCarModel(root: THREE.Group, id: string, spec: { length: number; width: number }): Promise<boolean> {
  const scene = await loadCarModel(id);
  if (!scene) return false;
  const fit = fitCarModel(scene, spec);
  const pivots: THREE.Group[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Group && o.userData.wheelPivot) pivots.push(o);
  });
  for (const c of [...root.children]) {
    if (!c.userData.wheelPivot && !(c instanceof THREE.Light)) {
      c.visible = false;
    }
  }
  root.add(fit);
  root.updateMatrixWorld(true);
  const nodes = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'].map((n) => fit.getObjectByName(n));
  if (nodes.every((n): n is THREE.Object3D => !!n) && pivots.length === 4) {
    for (let i = 0; i < 4; i++) {
      const node = nodes[i];
      const ctr = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
      root.worldToLocal(ctr);
      const pivot = pivots.find((p) => Math.sign(p.position.x) === Math.sign(ctr.x) && Math.sign(p.position.z) === Math.sign(ctr.z));
      if (pivot) {
        pivot.rotation.set(0, 0, 0);
        pivot.position.copy(ctr);
        const spin = pivot.children.find((ch) => ch.userData.spinMesh);
        if (spin) {
          spin.rotation.set(0, 0, 0);
          for (const ch of spin.children) ch.visible = false;
          root.updateMatrixWorld(true);
          spin.attach(node);
        }
      }
    }
  }
  return true;
}
