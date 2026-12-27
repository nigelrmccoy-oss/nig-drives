import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';

export interface CascadedShadowsOptions {
  /** Number of cascade splits (3 for High, 4 for Ultra). */
  cascades?: number;
  /** Shadow map resolution per cascade. */
  shadowMapSize?: number;
  /** Max shadow distance from camera (m). ESTIMATE. */
  maxFar?: number;
}

/**
 * Step 292: Cascaded shadow maps helper wrapping three/addons/csm/CSM.js.
 * Tighter splits near the car (ESTIMATE) with PCFSoftShadowMap filtering and cascade fade.
 * When quality.csmCascades === 0, callers do not construct this helper and keep the single shadow map.
 */
export class CascadedShadows {
  private csm: CSM;
  private sun: THREE.DirectionalLight;
  private tmpDir = new THREE.Vector3();
  private prevSunVisible: boolean;
  private prevSunCastShadow: boolean;
  readonly cascades: number;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    sun: THREE.DirectionalLight,
    opts: CascadedShadowsOptions = {},
  ) {
    this.sun = sun;
    this.cascades = Math.max(3, Math.min(4, Math.round(opts.cascades ?? 3)));
    const shadowMapSize = opts.shadowMapSize ?? 2048;
    // ESTIMATE: 320 m covers the car, intersection, and nearby skyline with tight near splits.
    const maxFar = opts.maxFar ?? 320;

    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.prevSunVisible = sun.visible;
    this.prevSunCastShadow = sun.castShadow;

    // Initial light direction points along light travel (sun -> target).
    this.tmpDir.copy(sun.target.position).sub(sun.position);
    if (this.tmpDir.lengthSq() < 1e-6) this.tmpDir.set(-0.4, -0.85, -0.3);
    this.tmpDir.normalize();

    this.csm = new CSM({
      camera,
      parent: scene,
      cascades: this.cascades,
      maxFar,
      mode: 'custom',
      // ESTIMATE: tighter splits near the car so close-up kerb/car shadows stay sharp.
      customSplitsCallback: (cascades, _near, _far, breaks) => {
        if (cascades === 4) {
          breaks.push(0.06, 0.2, 0.5, 1.0);
        } else {
          breaks.push(0.09, 0.34, 1.0);
        }
      },
      shadowMapSize,
      shadowBias: -0.00035,
      lightDirection: this.tmpDir.clone(),
      lightIntensity: sun.intensity,
      lightNear: 1,
      lightFar: 800,
      lightMargin: 120,
    });
    this.csm.fade = true;

    for (const light of this.csm.lights) {
      light.shadow.normalBias = 0.035;
    }

    // Do not run both shadow paths at once: CSM lights replace the single sun light while active.
    this.sun.castShadow = false;
    this.sun.visible = false;
    this.syncLights();
  }

  /** Sync CSM light direction, colour, and intensity with the Environment sun and update frustums. */
  update(follow: THREE.Vector3): void {
    // Direction from sun position toward the follow point (light travel direction).
    this.tmpDir.copy(follow).sub(this.sun.position);
    if (this.tmpDir.lengthSq() > 1e-6) {
      this.tmpDir.normalize();
      this.csm.lightDirection.copy(this.tmpDir);
    }
    this.syncLights();
    this.csm.update();
  }

  private syncLights(): void {
    const count = Math.max(1, this.csm.lights.length);
    const perLightIntensity = this.sun.intensity / count;
    const cast = this.sun.intensity > 0.15;
    for (const light of this.csm.lights) {
      light.color.copy(this.sun.color);
      light.intensity = perLightIntensity;
      light.castShadow = cast;
    }
  }

  /** Objects added to the scene by CSM so Environment.getOwnedObjects() keeps them across resets. */
  getOwnedObjects(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const light of this.csm.lights) {
      out.push(light, light.target);
    }
    return out;
  }

  dispose(): void {
    for (const light of this.csm.lights) {
      light.shadow.map?.dispose();
    }
    this.csm.remove();
    this.csm.dispose();
    this.sun.visible = this.prevSunVisible;
    this.sun.castShadow = this.prevSunCastShadow;
  }
}
