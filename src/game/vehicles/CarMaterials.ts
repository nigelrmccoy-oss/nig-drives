import * as THREE from 'three';

export function paintMaterial(color: number): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    metalness: 0.45,
    roughness: 0.32,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.2,
  });
}

export function glassMaterial(): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color: 0x1b2630,
    metalness: 0,
    roughness: 0.04,
    transparent: true,
    opacity: 0.38,
    envMapIntensity: 1.6,
    depthWrite: false,
  });
}

export function chromeMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0xdfe3e8,
    metalness: 1,
    roughness: 0.12,
    envMapIntensity: 1.4,
  });
}

export function trimMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0x15161a,
    metalness: 0.2,
    roughness: 0.6,
  });
}

export function tyreMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0x111113,
    metalness: 0,
    roughness: 0.92,
  });
}

export function rimMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: 0xc5c8ce,
    metalness: 0.85,
    roughness: 0.22,
    envMapIntensity: 1.3,
  });
}

export function upgradeModelMaterials(root: THREE.Object3D): void {
  const done = new Map<THREE.Material, THREE.Material>();
  const upgrade = (mat: THREE.Material, meshName: string): THREE.Material => {
    const key = (mat.name + ' ' + meshName).toLowerCase();
    if (done.has(mat)) return done.get(mat)!;
    if (/glass|window|windshield|windscreen/.test(key)) {
      const r = glassMaterial();
      done.set(mat, r);
      return r;
    }
    if (/tyre|tire|rubber/.test(key)) {
      const r = tyreMaterial();
      done.set(mat, r);
      return r;
    }
    if (mat instanceof THREE.MeshStandardMaterial) {
      if (/paint|body|shell/.test(key)) {
        const p = paintMaterial(mat.color.getHex());
        p.map = mat.map;
        p.normalMap = mat.normalMap;
        p.metalness = mat.metalness;
        p.roughness = Math.min(mat.roughness, 0.45);
        done.set(mat, p);
        return p;
      }
      mat.envMapIntensity = Math.max(mat.envMapIntensity ?? 0, 1.1);
      done.set(mat, mat);
      return mat;
    }
    done.set(mat, mat);
    return mat;
  };
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((m) => upgrade(m, obj.name));
      } else {
        obj.material = upgrade(obj.material, obj.name);
      }
    }
  });
}
