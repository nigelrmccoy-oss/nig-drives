import * as THREE from 'three';
import { WATER_RIPPLE_GLSL } from '../visuals/ShaderChunks';
import { peekLandCover, sampleLandCover, type LandCoverClass } from './LandCover';

/**
 * v1.3.2 terrain: three nested heightfield rings that follow the player.
 *
 *  near  ~1.2 km square, ~6 m cells, carved to the road corridors (cut/fill)
 *  mid   ~4.8 km, ~30 m cells (z12 DEM)
 *  far   ~16 km (±8 km), ~125 m cells (z11 DEM) — distant hills and skyline
 *
 * Each outer ring is pushed down inside the next-inner ring's footprint in its
 * vertex shader (see TerrainMaterial: uInner), so the rings can recentre
 * independently without rebuilding each other. Grids snap to a multiple of
 * their cell size so recentring doesn't make the surface swim, and builds are
 * time-sliced across frames (a few ms per slice).
 */

export interface RingConfig {
  name: string;
  size: number;
  res: number;
  /** Recentre when the player is this far from the ring centre. */
  recenter: number;
  /** Skirt depth (m) to hide steps at the ring edge. */
  skirt: number;
  /** Uses the road corridor carve (near ring only). */
  carve: boolean;
}

export interface RingSample {
  y: number;
  /** 0..1 gravel/dirt verge factor next to roads. */
  verge: number;
  /** v1.3.3: 0..1 water coverage (0.5 = shoreline). */
  water?: number;
  /** v1.3.3 landuse weights 0..1. */
  park?: number;
  forest?: number;
  farm?: number;
  /** Optional geographic coordinate for land-cover fallback when OSM landuse is missing. */
  lat?: number;
  lon?: number;
}

/**
 * Step 288 (ESTIMATE blend): lean terrain splat weights toward the land-cover
 * fallback class ONLY where OSM park/forest/farm/water weights are all ~0.
 * Never overrides a tagged OSM area; null changes nothing.
 */
export function applyLandCoverFallback(
  s: { verge: number; water: number; park: number; forest: number; farm: number },
  cls: LandCoverClass | null | undefined,
): void {
  if (!cls) return;
  if (s.water + s.park + s.forest + s.farm >= 0.05) return;
  switch (cls) {
    case 'trees':
      s.forest = 0.65;
      break;
    case 'grass':
      s.park = 0.55;
      break;
    case 'crop':
      s.farm = 0.65;
      break;
    case 'bare':
      s.verge = Math.max(s.verge, 0.55);
      break;
    case 'urban':
      s.verge = Math.max(s.verge, 0.25);
      break;
    case 'water':
      s.water = 0.6;
      break;
    case 'snow':
      s.park = 0.15;
      break;
  }
}

export type RingHeightFn = (x: number, z: number) => RingSample;

export class TerrainRing {
  readonly cfg: RingConfig;
  readonly mesh: THREE.Mesh;
  centerX = Number.NaN;
  centerZ = Number.NaN;
  building = false;
  builtOnce = false;
  /** True if the last build used any non-final DEM heights. */
  provisional = false;
  /** RoadIndex version the last (near) build carved against. */
  roadVersion = -1;
  lastBuildAt = 0;
  private generation = 0;
  /** Optional local-to-latlon converter so terrain rings can query land-cover fallback. */
  toLatLon: ((x: number, z: number) => { lat: number; lon: number }) | null = null;
  /** v1.3.5: water-plane height the skirt must stay ≥ 17 cm away from (NaN = none). */
  avoidPlaneY = Number.NaN;
  /** v1.3.5: last published vertex heights (for sampleHeight). */
  private hData: Float32Array | null = null;
  private hN = 0;
  private hCell = 1;
  private hHalf = 0;

  constructor(cfg: RingConfig, material: THREE.Material) {
    this.cfg = cfg;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.name = `terrain-${cfg.name}`;
    this.mesh.receiveShadow = cfg.carve;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  get cell(): number {
    return this.cfg.size / this.cfg.res;
  }

  snapCenter(x: number, z: number): { x: number; z: number } {
    const snap = this.cell * 4;
    return { x: Math.round(x / snap) * snap, z: Math.round(z / snap) * snap };
  }

  needsRecentre(px: number, pz: number): boolean {
    if (!Number.isFinite(this.centerX)) return true;
    const dx = px - this.centerX;
    const dz = pz - this.centerZ;
    return dx * dx + dz * dz > this.cfg.recenter * this.cfg.recenter;
  }

  /**
   * v1.3.5: height of the rendered surface at world (x, z) — same triangle
   * split as the index buffer (a,c,b)/(b,c,d), so it matches what is drawn.
   * NaN outside the ring / before the first build.
   */
  sampleHeight(x: number, z: number): number {
    const h = this.hData;
    if (!h) return Number.NaN;
    const n = this.hN;
    const fx = (x - this.centerX + this.hHalf) / this.hCell;
    const fz = (z - this.centerZ + this.hHalf) / this.hCell;
    if (!(fx >= 0 && fz >= 0 && fx < n - 1 && fz < n - 1)) return Number.NaN;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const u = fx - i;
    const v = fz - j;
    const a = h[j * n + i];
    const b = h[j * n + i + 1];
    const c = h[(j + 1) * n + i];
    const d = h[(j + 1) * n + i + 1];
    if (u + v <= 1) return a + u * (b - a) + v * (c - a);
    return d + (1 - u) * (c - d) + (1 - v) * (b - d);
  }

  /**
   * Rebuild the heightfield around (cx, cz). `heightAt` returns world-relative
   * heights. Yields to the event loop whenever a slice exceeds `sliceMs`.
   * Returns false if superseded or cancelled.
   */
  async build(
    cx: number,
    cz: number,
    heightAt: RingHeightFn,
    isCancelled: () => boolean,
    sliceMs = 4,
  ): Promise<boolean> {
    const gen = ++this.generation;
    this.building = true;
    try {
      const { res, size, skirt } = this.cfg;
      const n = res + 1;
      const cell = size / res;
      const half = size / 2;
      const heights = new Float32Array(n * n);
      const verge = new Float32Array(n * n);
      const water = new Float32Array(n * n);
      const land = new Float32Array(n * n * 3);
      let t0 = performance.now();
      for (let j = 0; j < n; j++) {
        const z = cz - half + j * cell;
        for (let i = 0; i < n; i++) {
          const x = cx - half + i * cell;
          const s = heightAt(x, z);
          heights[j * n + i] = Number.isFinite(s.y) ? s.y : 0;
          const k0 = j * n + i;
          const splat = {
            verge: s.verge,
            water: s.water ?? 0,
            park: s.park ?? 0,
            forest: s.forest ?? 0,
            farm: s.farm ?? 0,
          };
          if (splat.water + splat.park + splat.forest + splat.farm < 0.05) {
            const ll =
              s.lat !== undefined && s.lon !== undefined
                ? { lat: s.lat, lon: s.lon }
                : this.toLatLon
                  ? this.toLatLon(x, z)
                  : null;
            if (ll) {
              const cached = peekLandCover(ll.lat, ll.lon);
              if (cached !== undefined) {
                applyLandCoverFallback(splat, cached);
              } else {
                void sampleLandCover(ll.lat, ll.lon);
              }
            }
          }
          verge[k0] = splat.verge;
          water[k0] = splat.water;
          land[k0 * 3] = splat.park;
          land[k0 * 3 + 1] = splat.forest;
          land[k0 * 3 + 2] = splat.farm;
        }
        if (performance.now() - t0 > sliceMs) {
          await nextSlice();
          if (gen !== this.generation || isCancelled()) return false;
          t0 = performance.now();
        }
      }

      // --- geometry: grid + inward-facing skirt ---------------------------------
      const gridVerts = n * n;
      const skirtVerts = res * 4;
      const total = gridVerts + skirtVerts;
      const pos = new Float32Array(total * 3);
      const nor = new Float32Array(total * 3);
      const col = new Float32Array(total * 3);
      const splat = new Float32Array(total * 4);
      const landAttr = new Float32Array(total * 2);

      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          const k = j * n + i;
          const y = heights[k];
          pos[k * 3] = -half + i * cell;
          pos[k * 3 + 1] = y;
          pos[k * 3 + 2] = -half + j * cell;
          // Central-difference normal from the heightfield (no pillow creases)
          const yl = heights[j * n + Math.max(0, i - 1)];
          const yr = heights[j * n + Math.min(res, i + 1)];
          const yd = heights[Math.max(0, j - 1) * n + i];
          const yu = heights[Math.min(res, j + 1) * n + i];
          const sx = (i > 0 && i < res ? 2 : 1) * cell;
          const sz = (j > 0 && j < res ? 2 : 1) * cell;
          let nx = -(yr - yl) / sx;
          let nz = -(yu - yd) / sz;
          let ny = 1;
          const inv = 1 / Math.hypot(nx, ny, nz);
          nx *= inv;
          ny *= inv;
          nz *= inv;
          nor[k * 3] = nx;
          nor[k * 3 + 1] = ny;
          nor[k * 3 + 2] = nz;
          // Curvature (convex crest > 0, hollow < 0), scaled to ~±1
          const lap = y - (yl + yr + yd + yu) * 0.25;
          const curv = Math.max(-1, Math.min(1, (lap / cell) * 6));
          splat[k * 4] = verge[k];
          splat[k * 4 + 1] = curv;
          splat[k * 4 + 2] = water[k];
          splat[k * 4 + 3] = land[k * 3 + 1];
          landAttr[k * 2] = land[k * 3];
          landAttr[k * 2 + 1] = land[k * 3 + 2];
          // Fallback vertex colour (used until/unless photo textures load):
          // slope → earth, hollows a touch darker (cheap AO), crests drier.
          const slope = 1 - ny;
          const wx = cx + pos[k * 3];
          const wz = cz + pos[k * 3 + 2];
          const nse =
            Math.sin(wx * 0.021 + wz * 0.017) * 0.5 + Math.sin(wx * 0.007 - wz * 0.011) * 0.5;
          const t = 0.5 + nse * 0.18;
          const ao = 1 + Math.min(0, curv) * 0.25;
          const rock = Math.min(1, Math.max(0, (slope - 0.18) * 4));
          const r = (0.3 + t * 0.16) * (1 - rock) + 0.42 * rock;
          const g = (0.38 + t * 0.15) * (1 - rock) + 0.38 * rock;
          const b = (0.2 + t * 0.07) * (1 - rock) + 0.33 * rock;
          const wt = Math.min(1, Math.max(0, (water[k] - 0.35) * 4));
          col[k * 3] = (r * ao) * (1 - wt) + 0.06 * wt;
          col[k * 3 + 1] = (g * ao) * (1 - wt) + 0.12 * wt;
          col[k * 3 + 2] = (b * ao) * (1 - wt) + 0.16 * wt;
        }
      }

      // Skirt ring: walk the border clockwise; each border vertex gets a twin below.
      const border: number[] = [];
      for (let i = 0; i < res; i++) border.push(i); // top row (j=0)
      for (let j = 0; j < res; j++) border.push(j * n + res); // right col
      for (let i = res; i > 0; i--) border.push(res * n + i); // bottom row
      for (let j = res; j > 0; j--) border.push(j * n); // left col
      for (let b = 0; b < border.length; b++) {
        const src = border[b];
        const k = gridVerts + b;
        pos[k * 3] = pos[src * 3];
        let sy = pos[src * 3 + 1] - skirt;
        // v1.3.5: skirt bottoms obey the ≥15 cm water-plane gap too
        const pd = sy - this.avoidPlaneY;
        if (pd > -0.17 && pd < 0.17) sy = this.avoidPlaneY - 0.17;
        pos[k * 3 + 1] = sy;
        pos[k * 3 + 2] = pos[src * 3 + 2];
        nor[k * 3 + 1] = 1;
        col[k * 3] = col[src * 3] * 0.8;
        col[k * 3 + 1] = col[src * 3 + 1] * 0.8;
        col[k * 3 + 2] = col[src * 3 + 2] * 0.8;
        for (let c = 0; c < 4; c++) splat[k * 4 + c] = splat[src * 4 + c];
        landAttr[k * 2] = landAttr[src * 2];
        landAttr[k * 2 + 1] = landAttr[src * 2 + 1];
      }

      const idxCount = res * res * 6 + border.length * 6;
      const index = total > 65535 ? new Uint32Array(idxCount) : new Uint16Array(idxCount);
      let w = 0;
      for (let j = 0; j < res; j++) {
        for (let i = 0; i < res; i++) {
          const a = j * n + i;
          const b = a + 1;
          const c = a + n;
          const d = c + 1;
          // CCW seen from +Y (X east, Z south)
          index[w++] = a;
          index[w++] = c;
          index[w++] = b;
          index[w++] = b;
          index[w++] = c;
          index[w++] = d;
        }
      }
      for (let b = 0; b < border.length; b++) {
        const top0 = border[b];
        const top1 = border[(b + 1) % border.length];
        const bot0 = gridVerts + b;
        const bot1 = gridVerts + ((b + 1) % border.length);
        // Face inward (towards the ring centre, where the camera always is)
        index[w++] = top0;
        index[w++] = bot0;
        index[w++] = top1;
        index[w++] = top1;
        index[w++] = bot0;
        index[w++] = bot1;
      }

      if (gen !== this.generation || isCancelled()) return false;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.setAttribute('aSplat', new THREE.BufferAttribute(splat, 4));
      geo.setAttribute('aLand', new THREE.BufferAttribute(landAttr, 2));
      geo.setIndex(new THREE.BufferAttribute(index, 1));
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), size);

      const old = this.mesh.geometry;
      this.mesh.geometry = geo;
      old.dispose();
      this.mesh.position.set(cx, 0, cz);
      this.mesh.visible = true;
      this.centerX = cx;
      this.centerZ = cz;
      this.hData = heights;
      this.hN = n;
      this.hCell = cell;
      this.hHalf = half;
      this.builtOnce = true;
      this.lastBuildAt = performance.now();
      return true;
    } finally {
      if (gen === this.generation) this.building = false;
    }
  }

  dispose(): void {
    this.generation++;
    this.mesh.geometry.dispose();
  }
}

function nextSlice(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

/**
 * Sea / Great-Lake level water plane (SF Bay, Lake Ontario…). Terrain under it
 * is clamped below. v1.3.3: animated ripple normals so it reflects the sky
 * like water instead of a flat sheet; fog comes from the standard material.
 */
export class WaterPlane {
  readonly mesh: THREE.Mesh;
  private mat: THREE.MeshStandardMaterial;
  private time = { value: 0 };

  constructor() {
    this.mat = new THREE.MeshStandardMaterial({
      color: 0x1d3c4c,
      roughness: 0.06,
      metalness: 0.0,
      envMapIntensity: 1.0,
      polygonOffset: true,
      polygonOffsetFactor: 4,
      polygonOffsetUnits: 4,
    });
    const time = this.time;
    this.mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = time;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWWorld;')
        .replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvWWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uTime;
varying vec3 vWWorld;
${WATER_RIPPLE_GLSL}`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
normal = normalize((viewMatrix * vec4(nigWaterNormal(vWWorld.xz, uTime, length(vViewPosition)), 0.0)).xyz);`,
        );
    };
    this.mat.customProgramCacheKey = () => 'nig-water-plane-v1';
    const geo = new THREE.PlaneGeometry(24000, 24000, 1, 1);
    geo.rotateX(-Math.PI / 2);
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.name = 'water-sea-level';
    this.mesh.receiveShadow = true;
    this.mesh.visible = false;
  }

  get material(): THREE.MeshStandardMaterial {
    return this.mat;
  }

  setTime(t: number): void {
    this.time.value = t;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
