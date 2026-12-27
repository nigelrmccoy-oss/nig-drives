import * as THREE from 'three';
import type { OsmWay } from './OverpassClient';
import {
  defaultAsphaltProfile,
  resolveSurfaceProfile,
  weatherRoughness,
  weatherTintColor,
  type SurfaceKind,
  type SurfaceProfile,
} from './RoadSurface';
import type { WeatherPreset } from '../weather/Environment';
import { profileWays, type ProfileEnv, type ProfiledWay, type RoadStructure } from './RoadProfile';
import { makeEdgeLineTexture, makeLaneTexture, makeRoadMaps, type SurfaceMaps } from '../visuals/Textures';
import type { RoadSetName, TextureLibrary } from '../visuals/TextureLibrary';
import { NIG_NOISE_GLSL } from '../visuals/ShaderChunks';
import { KERB_RAMP, resolveRoadSpec, type RoadSpec } from './RoadSpec';
import { buildStrip, type RoadGap } from './RoadStrips';

/** Photo texture set + tint + metres-per-repeat for each OSM surface kind. */
const PHOTO_BY_KIND: Partial<Record<SurfaceKind, { set: RoadSetName; tint: number }>> = {
  asphalt: { set: 'asphalt', tint: 0xffffff },
  unknown: { set: 'asphalt', tint: 0xffffff },
  concrete: { set: 'concrete', tint: 0xf2f2f2 },
  paving_stones: { set: 'paving', tint: 0xffffff },
  cobblestone: { set: 'paving', tint: 0xd8ccc0 },
  gravel: { set: 'gravel', tint: 0xffffff },
  compacted: { set: 'gravel', tint: 0xcfc2ac },
  dirt: { set: 'dirt', tint: 0xffffff },
  sand: { set: 'dirt', tint: 0xffe2b8 },
  grass: { set: 'dirt', tint: 0xa8c08a },
};
const TILE_M_BY_SET: Record<RoadSetName, number> = {
  asphalt: 3.5,
  concrete: 3.0,
  paving: 2.4,
  gravel: 3.0,
  dirt: 3.0,
  sidewalk: 2.6,
};

/** Lift asphalt slightly above DEM / terrain to avoid Z-fighting and sinking. */
export const ROAD_Y_BIAS = 0.2;

/** Max miter length as a multiple of half-width (clamps exploding sharp corners). */
const MAX_MITER_FACTOR = 1.22;

/** Skip ways with more than this many cleaned vertices (perf / freeze guard). */
const MAX_WAY_VERTS = 400;

/** Yield to event loop every N ways when building large tiles. */
const YIELD_EVERY = 24;

interface BatchCtx {
  specs: Map<OsmWay, RoadSpec>;
  gapsByWay: Map<OsmWay, RoadGap[]>;
  /** v1.7: bare-earth height (relative, same frame as road heights) for bridge piers. */
  groundAt: (x: number, z: number) => number;
}

export interface RoadCenterPoint {
  x: number;
  y: number;
  z: number;
}

export interface RoadCenterline {
  points: RoadCenterPoint[];
  surface: SurfaceProfile;
  highway: string;
  /** OSM name / ref for signs & minimap. */
  name?: string;
  ref?: string;
  /** Total paved width (m) used for scale-aware sampling. */
  width: number;
  /** v1.3.2: OSM bridge / tunnel runs are level-interpolated and not carved into terrain. */
  structure: RoadStructure;
  layer: number;
  /** v1.5.0a: real cross-section (width from lanes/width tags, kerb, shoulder, sidewalk). */
  spec: RoadSpec;
  /** v1.5.0a: junction mouths where kerbs / sidewalks are interrupted (local metres). */
  gaps?: RoadGap[];
}

function finiteY(y: number): number {
  return Number.isFinite(y) ? y : 0;
}

function horizDir(from: THREE.Vector3, to: THREE.Vector3, fallback: THREE.Vector3): THREE.Vector3 {
  const d = new THREE.Vector3().subVectors(to, from);
  d.y = 0;
  if (d.lengthSq() < 1e-8) return fallback.clone().normalize();
  return d.normalize();
}

/**
 * Ribbon with clamped miters — prevents width blow-ups at sharp OSM angles/junctions.
 * Winding is CCW when viewed from +Y so normals face up.
 */
function buildRibbonGeometry(
  points: THREE.Vector3[],
  width: number,
  yBias: number = ROAD_Y_BIAS,
  metricUv = false,
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  // Allow thin curb / lane-mark ribbons (~0.1–0.3 m); asphalt carriageways are wider.
  if (!Number.isFinite(width) || width < 0.06 || width > 40) return null;

  const half = width / 2;
  const left: THREE.Vector3[] = [];
  const right: THREE.Vector3[] = [];
  const defaultDir = new THREE.Vector3(1, 0, 0);

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
      return null;
    }
    let dirIn: THREE.Vector3;
    let dirOut: THREE.Vector3;

    if (i === 0) {
      dirOut = horizDir(points[0], points[1], defaultDir);
      dirIn = dirOut.clone();
    } else if (i === points.length - 1) {
      dirIn = horizDir(points[i - 1], points[i], defaultDir);
      dirOut = dirIn.clone();
    } else {
      dirIn = horizDir(points[i - 1], points[i], defaultDir);
      dirOut = horizDir(points[i], points[i + 1], dirIn);
      if (dirIn.lengthSq() < 1e-8) dirIn = dirOut.clone();
      if (dirOut.lengthSq() < 1e-8) dirOut = dirIn.clone();
    }

    const nIn = new THREE.Vector3(-dirIn.z, 0, dirIn.x);
    const nOut = new THREE.Vector3(-dirOut.z, 0, dirOut.x);

    let miter = new THREE.Vector3().addVectors(nIn, nOut);
    if (miter.lengthSq() < 1e-6) {
      miter.copy(nOut);
    } else {
      miter.normalize();
    }

    let miterLen = half;
    const denom = miter.dot(nOut);
    if (Math.abs(denom) > 1e-4) {
      miterLen = half / denom;
    }

    const maxLen = half * MAX_MITER_FACTOR;
    if (!Number.isFinite(miterLen)) miterLen = half;
    if (miterLen > maxLen) miterLen = maxLen;
    if (miterLen < -maxLen) miterLen = -maxLen;

    const turnDot = THREE.MathUtils.clamp(dirIn.dot(dirOut), -1, 1);
    if (turnDot < 0.35) {
      const bevel = half * (turnDot < 0 ? 1.02 : 1.12);
      miterLen = Math.sign(miterLen || 1) * Math.min(Math.abs(miterLen), bevel);
    }

    const y = finiteY(p.y) + yBias;
    left.push(new THREE.Vector3(p.x + miter.x * miterLen, y, p.z + miter.z * miterLen));
    right.push(new THREE.Vector3(p.x - miter.x * miterLen, y, p.z - miter.z * miterLen));
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  let dist = 0;
  for (let i = 0; i < points.length; i++) {
    if (i > 0) dist += points[i].distanceTo(points[i - 1]);
    positions.push(left[i].x, left[i].y, left[i].z);
    positions.push(right[i].x, right[i].y, right[i].z);
    if (metricUv) {
      // v1.3.2: metres (lateral, along) — textures repeat in world units
      uvs.push(-half, dist, half, dist);
    } else {
      const u = dist * 0.12;
      uvs.push(0, u, 1, u);
    }
  }

  for (let i = 0; i < points.length - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, c, b, b, c, d);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}




/** Thin ribbon offset left (−) / right (+) of centerline for curbs / edge paint. */
function buildOffsetRibbonGeometry(
  points: THREE.Vector3[],
  offset: number,
  width: number,
  yBias: number = ROAD_Y_BIAS,
  yRaise = 0,
  metricUv = false,
): THREE.BufferGeometry | null {
  if (points.length < 2 || !Number.isFinite(width) || width < 0.08) return null;
  const shifted: THREE.Vector3[] = [];
  const defaultDir = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    let dir: THREE.Vector3;
    if (i === 0) dir = horizDir(points[0], points[1], defaultDir);
    else if (i === points.length - 1) dir = horizDir(points[i - 1], points[i], defaultDir);
    else {
      const a = horizDir(points[i - 1], points[i], defaultDir);
      const b = horizDir(points[i], points[i + 1], a);
      dir = new THREE.Vector3().addVectors(a, b);
      if (dir.lengthSq() < 1e-8) dir.copy(a);
      else dir.normalize();
    }
    const n = new THREE.Vector3(-dir.z, 0, dir.x);
    shifted.push(
      new THREE.Vector3(p.x + n.x * offset, finiteY(p.y) + yRaise, p.z + n.z * offset),
    );
  }
  return buildRibbonGeometry(shifted, width, yBias, metricUv);
}

/** v1.7: concrete piers under a bridge deck every ~28 m (one per 7 m of width), from the ground to the deck underside. Skips spans less than 2.5 m above the ground. */
function buildBridgePiers(
  points: THREE.Vector3[],
  width: number,
  depth: number,
  groundAt: (x: number, z: number) => number,
): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  if (points.length < 2) return out;
  let total = 0;
  for (let i = 1; i < points.length; i++) total += points[i].distanceTo(points[i - 1]);
  if (total < 30) return out;
  const cols = Math.max(1, Math.round(width / 7));
  const defaultDir = new THREE.Vector3(1, 0, 0);
  let d = 0;
  let next = 14;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const seg = b.distanceTo(a);
    while (seg > 0 && next <= d + seg && next <= total - 14) {
      const t = (next - d) / seg;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      const top = a.y + (b.y - a.y) * t - depth;
      const g = groundAt(x, z);
      const h = top - g;
      if (Number.isFinite(h) && h > 2.5 && h < 60) {
        const dir = horizDir(a, b, defaultDir);
        const nx = -dir.z;
        const nz = dir.x;
        for (let c = 0; c < cols; c++) {
          const off = cols === 1 ? 0 : (c / (cols - 1) - 0.5) * (width - 2);
          const box = new THREE.BoxGeometry(1.2, h + 0.5, 1.2);
          box.translate(x + nx * off, g - 0.5 + (h + 0.5) / 2, z + nz * off);
          out.push(box);
        }
      }
      next += 28;
    }
    d += seg;
  }
  return out;
}

/** Vertical side walls + underside for bridge decks so they aren't paper-thin. */
function buildBridgeSides(points: THREE.Vector3[], width: number, depth: number): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  if (points.length < 2) return out;
  const half = width / 2 + 0.3;
  const defaultDir = new THREE.Vector3(1, 0, 0);
  const L: THREE.Vector3[] = [];
  const R: THREE.Vector3[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    let dir: THREE.Vector3;
    if (i === 0) dir = horizDir(points[0], points[1], defaultDir);
    else if (i === points.length - 1) dir = horizDir(points[i - 1], points[i], defaultDir);
    else dir = horizDir(points[i - 1], points[i + 1], defaultDir);
    const n = new THREE.Vector3(-dir.z, 0, dir.x);
    L.push(new THREE.Vector3(p.x + n.x * half, p.y + ROAD_Y_BIAS + 0.05, p.z + n.z * half));
    R.push(new THREE.Vector3(p.x - n.x * half, p.y + ROAD_Y_BIAS + 0.05, p.z - n.z * half));
  }
  const wall = (edge: THREE.Vector3[], flip: boolean): THREE.BufferGeometry => {
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let d = 0;
    for (let i = 0; i < edge.length; i++) {
      if (i > 0) d += edge[i].distanceTo(edge[i - 1]);
      const e = edge[i];
      pos.push(e.x, e.y, e.z, e.x, e.y - depth, e.z);
      uv.push(d, depth, d, 0);
    }
    for (let i = 0; i < edge.length - 1; i++) {
      const a = i * 2;
      if (flip) idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      else idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };
  out.push(wall(L, false), wall(R, true));
  // Underside (faces down)
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i < L.length; i++) {
    pos.push(L[i].x, L[i].y - depth, L[i].z, R[i].x, R[i].y - depth, R[i].z);
    uv.push(0, i * 4, width, i * 4);
  }
  for (let i = 0; i < L.length - 1; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  out.push(g);
  return out;
}

function yieldFrame(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

export class RoadBuilder {
  private matsByKind = new Map<SurfaceKind, THREE.MeshStandardMaterial>();
  private profilesByKind = new Map<SurfaceKind, SurfaceProfile>();
  private mapsByKind = new Map<SurfaceKind, SurfaceMaps>();
  private laneMat: THREE.MeshStandardMaterial;
  private edgeMat: THREE.MeshStandardMaterial;
  private curbMat: THREE.MeshStandardMaterial;
  private sidewalkMat: THREE.MeshStandardMaterial;
  private sharedLaneTex: THREE.CanvasTexture;
  private sharedEdgeTex: THREE.CanvasTexture;
  private weather: WeatherPreset = 'clear';
  private disposed = false;
  private textures: TextureLibrary | null;
  private photoKinds = new Set<SurfaceKind>();
  private unsubTextures: (() => void) | null = null;
  /** Shared wetness uniform for all photo road materials (puddles / gloss). */
  private wetUniform = { value: 0 };

  constructor(textures: TextureLibrary | null = null) {
    this.textures = textures;
    this.sharedLaneTex = makeLaneTexture();
    this.sharedEdgeTex = makeEdgeLineTexture();
    this.laneMat = new THREE.MeshStandardMaterial({
      map: this.sharedLaneTex,
      transparent: true,
      roughness: 0.55,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
      depthWrite: false,
    });
    this.edgeMat = new THREE.MeshStandardMaterial({
      map: this.sharedEdgeTex,
      color: 0xf0ece0,
      roughness: 0.5,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    });
    this.curbMat = new THREE.MeshStandardMaterial({
      color: 0x9a9690,
      name: 'curb',
      roughness: 0.78,
      metalness: 0.06,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.sidewalkMat = new THREE.MeshStandardMaterial({
      color: 0x9a9690,
      name: 'sidewalk',
      roughness: 0.78,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    // Pre-create common materials. v1.3.5: only asphalt up front; the rest are
    // generated one per task (or on first use) so start-up doesn't freeze.
    this.ensureMat('asphalt');
    const later: SurfaceKind[] = ['concrete', 'gravel', 'dirt', 'grass', 'cobblestone', 'paving_stones', 'compacted'];
    const step = () => {
      const kind = later.shift();
      if (!kind || this.disposed) return;
      this.ensureMat(kind);
      setTimeout(step, 30);
    };
    setTimeout(step, 30);
    if (textures) this.unsubTextures = textures.onReady(() => this.applyPhotoTextures());
  }

  /** Swap procedural canvas maps for the CC0 photo sets (world-space metric UVs). */
  private applyPhotoTextures(): void {
    if (this.disposed || !this.textures) return;
    for (const [kind, mat] of this.matsByKind) this.applyPhoto(kind, mat);
    const concrete = this.textures.getRoadSet('concrete');
    if (concrete) {
      this.curbMat.map = concrete.albedo;
      this.curbMat.normalMap = concrete.normal;
      this.curbMat.roughnessMap = concrete.arm;
      this.curbMat.color.setHex(0xd8d6d2);
      this.curbMat.roughness = 1;
      this.curbMat.needsUpdate = true;
    }
    // Step 301: use dedicated sidewalk PBR set when loaded, else fall back to concrete.
    const sidewalk = this.textures.getRoadSet('sidewalk') ?? concrete;
    if (sidewalk) {
      const tile = TILE_M_BY_SET.sidewalk;
      if (sidewalk === this.textures.getRoadSet('sidewalk')) {
        for (const t of [sidewalk.albedo, sidewalk.normal, sidewalk.arm]) t.repeat.set(1 / tile, 1 / tile);
      }
      this.sidewalkMat.map = sidewalk.albedo;
      this.sidewalkMat.normalMap = sidewalk.normal;
      this.sidewalkMat.normalScale.set(0.75, 0.75);
      this.sidewalkMat.roughnessMap = sidewalk.arm;
      this.sidewalkMat.aoMap = sidewalk.arm;
      this.sidewalkMat.aoMapIntensity = 0.55;
      this.sidewalkMat.color.setHex(0xe2e0dc);
      this.sidewalkMat.roughness = 1;
      this.sidewalkMat.metalness = 0;
      this.sidewalkMat.needsUpdate = true;
    }
  }

  private applyPhoto(kind: SurfaceKind, mat: THREE.MeshStandardMaterial): void {
    const pick = PHOTO_BY_KIND[kind];
    const set = pick && this.textures?.getRoadSet(pick.set);
    if (!pick || !set) return;
    const tile = TILE_M_BY_SET[pick.set];
    for (const t of [set.albedo, set.normal, set.arm]) t.repeat.set(1 / tile, 1 / tile);
    mat.map = set.albedo;
    mat.normalMap = set.normal;
    mat.normalScale.set(0.8, 0.8);
    mat.roughnessMap = set.arm;
    mat.aoMap = set.arm;
    mat.aoMapIntensity = 0.55;
    mat.metalness = 0;
    mat.userData.photoTint = pick.tint;
    this.photoKinds.add(kind);
    this.installRoadShader(mat);
    this.tintFor(kind, mat);
    mat.needsUpdate = true;
  }

  /**
   * Anti-tiling (second rotated large-scale sample), macro wear variation and
   * rain puddles, all in world space so neighbouring ways line up.
   */
  private installRoadShader(mat: THREE.MeshStandardMaterial): void {
    const wet = this.wetUniform;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWet = wet;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vNigRoadXZ;')
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvNigRoadXZ = (modelMatrix * vec4(transformed, 1.0)).xz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uWet;
varying vec2 vNigRoadXZ;
${NIG_NOISE_GLSL}`,
        )
        .replace(
          '#include <map_fragment>',
          `#ifdef USE_MAP
  vec4 nigS1 = texture2D(map, vMapUv);
  vec2 nigUv2 = vec2(vMapUv.x * 0.8 - vMapUv.y * 0.6, vMapUv.x * 0.6 + vMapUv.y * 0.8) * 0.27 + vec2(0.37, 0.61);
  vec4 nigS2 = texture2D(map, nigUv2);
  float nigMv = nigNoise(vNigRoadXZ / 19.0);
  diffuseColor *= mix(nigS1, nigS2, 0.25 + 0.3 * nigMv);
  float nigWear = nigNoise(vNigRoadXZ / 43.0 + 3.7) * 0.6 + nigNoise(vNigRoadXZ / 7.0) * 0.4;
  diffuseColor.rgb *= mix(0.84, 1.12, nigWear);
#endif
float nigPuddle = uWet * (0.35 + 0.65 * smoothstep(0.55, 0.75, nigNoise(vNigRoadXZ / 5.5 + 11.0)));
diffuseColor.rgb *= mix(1.0, 0.7, nigPuddle);`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
// Step 302 (ESTIMATE): wet asphalt lowers roughness broadly and turns puddles mirror-smooth.
roughnessFactor *= mix(1.0, 0.55, uWet);
roughnessFactor = mix(roughnessFactor, 0.04, nigPuddle);`,
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
// Step 302 (ESTIMATE): boost IBL/sky specular reflection in wet puddles (no SSR).
reflectedLight.indirectSpecular *= mix(1.0, 1.85, nigPuddle);`,
        );
    };
    mat.customProgramCacheKey = () => 'nig-road-photo-v1';
  }

  private tintFor(kind: SurfaceKind, mat: THREE.MeshStandardMaterial): void {
    const p = this.profilesByKind.get(kind) ?? defaultAsphaltProfile();
    if (this.photoKinds.has(kind)) {
      const tint = (mat.userData.photoTint as number | undefined) ?? 0xffffff;
      mat.color.setHex(this.weather === 'snow' ? weatherTintColor(tint, 'snow') : tint);
      // ARM green channel carries roughness; this scales it
      mat.roughness = this.weather === 'rain' ? 0.62 : 1.0;
    } else {
      mat.color.setHex(weatherTintColor(p.color, this.weather));
      mat.roughness = weatherRoughness(p.roughness, this.weather);
      mat.metalness = this.weather === 'rain' ? Math.min(0.35, p.metalness + 0.2) : p.metalness;
    }
  }

  private ensureMat(kind: SurfaceKind): THREE.MeshStandardMaterial {
    let mat = this.matsByKind.get(kind);
    if (mat) return mat;
    const profile =
      kind === 'asphalt' ? defaultAsphaltProfile() : resolveSurfaceProfile({ surface: kind });
    // resolve with surface tag alone
    const p =
      kind === 'unknown'
        ? defaultAsphaltProfile()
        : { ...profile, kind, label: profile.label };
    this.profilesByKind.set(kind, p);
    const maps = makeRoadMaps(kind);
    this.mapsByKind.set(kind, maps);
    mat = new THREE.MeshStandardMaterial({
      color: weatherTintColor(p.color, this.weather),
      map: maps.map,
      roughnessMap: maps.roughnessMap,
      normalMap: maps.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: weatherRoughness(p.roughness, this.weather),
      metalness: this.weather === 'rain' ? Math.min(0.35, p.metalness + 0.2) : p.metalness,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    mat.name = `road-${kind}`;
    this.matsByKind.set(kind, mat);
    if (this.textures?.ready) this.applyPhoto(kind, mat);
    return mat;
  }

  setWeatherSurface(weather: WeatherPreset): void {
    this.weather = weather;
    for (const [kind, mat] of this.matsByKind) {
      this.tintFor(kind, mat);
      mat.needsUpdate = true;
    }
    // Wet look follows the same weather state that sets grip (rain → puddles + gloss)
    this.wetUniform.value = weather === 'rain' ? 1 : weather === 'snow' ? 0.25 : 0;
    // Step 302 (ESTIMATE): raise envMapIntensity in rain so wet asphalt reflects the sky/IBL.
    const envBoost = 1.0 + this.wetUniform.value * 1.15;
    for (const mat of this.matsByKind.values()) {
      mat.envMapIntensity = envBoost;
    }
    if (weather === 'rain') {
      this.laneMat.roughness = 0.4;
    } else if (weather === 'snow') {
      this.laneMat.roughness = 0.8;
    } else {
      this.laneMat.roughness = 0.85;
    }
    this.laneMat.needsUpdate = true;
  }

  /**
   * Build road meshes grouped by surface kind (shared materials).
   * v1.3.2: heights come from the RoadProfile pass (smoothed, grade-capped,
   * junction-pinned, bridges/tunnels level). Yields periodically so large
   * tiles don't freeze the main thread.
   */
  async buildWaysAsync(
    ways: OsmWay[],
    env: ProfileEnv,
  ): Promise<{ group: THREE.Group; centerlines: RoadCenterline[] }> {
    const profiled = profileWays(ways, env);
    const ctx = this.prepare(ways, env);
    const acc = this.newAccumulator();
    let processed = 0;
    for (const pw of profiled) {
      if (this.disposed) break;
      this.addWay(pw, acc, ctx);
      processed++;
      if (processed % YIELD_EVERY === 0) await yieldFrame();
    }
    return this.finish(acc);
  }

  /** Sync path for small fallback grids. */
  buildWays(ways: OsmWay[], env: ProfileEnv): { group: THREE.Group; centerlines: RoadCenterline[] } {
    const fixed = ways.map((w) =>
      w.tags.surface ? w : { ...w, tags: { ...w.tags, surface: 'asphalt' } },
    );
    const profiled = profileWays(fixed, env);
    const ctx = this.prepare(fixed, env);
    const acc = this.newAccumulator();
    for (const pw of profiled) this.addWay(pw, acc, ctx);
    return this.finish(acc);
  }

  /** v1.5.0a: per-way cross-section specs + junction gaps for this batch. */
  private prepare(ways: OsmWay[], env: ProfileEnv): BatchCtx {
    const specs = new Map<OsmWay, RoadSpec>();
    const gapsByWay = new Map<OsmWay, RoadGap[]>();
    const inc = new Map<string, { n: number; r: number }>();
    const ownKeys = new Map<OsmWay, string[]>();
    for (const w of ways) {
      const sp = resolveRoadSpec(w.tags);
      specs.set(w, sp);
      if (w.tags.highway === undefined) continue;
      const r = sp.width * 0.5 + Math.max(sp.extent[0], sp.extent[1]) + 1.0;
      const keys: string[] = [];
      const g = w.geometry;
      const seen = new Set<string>();
      for (let i = 0; i < g.length; i++) {
        const k = `${Math.round(g[i].lat * 1e6)},${Math.round(g[i].lon * 1e6)}`;
        if (seen.has(k)) continue;
        seen.add(k);
        // an interior node is passed through (counts 2), an end counts 1
        const add = i === 0 || i === g.length - 1 ? 1 : 2;
        const e = inc.get(k);
        if (e) {
          e.n += add;
          e.r = Math.max(e.r, r);
        } else inc.set(k, { n: add, r });
        keys.push(k);
      }
      ownKeys.set(w, keys);
    }
    for (const w of ways) {
      const keys = ownKeys.get(w);
      if (!keys) continue;
      const sp = specs.get(w)!;
      if (!sp.kerb) continue;
      const list: RoadGap[] = [];
      const g = w.geometry;
      for (let i = 0; i < g.length; i++) {
        const k = `${Math.round(g[i].lat * 1e6)},${Math.round(g[i].lon * 1e6)}`;
        const e = inc.get(k);
        if (!e || e.n < 3) continue;
        const p = env.origin.toLocal(g[i].lat, g[i].lon);
        list.push({ x: p.x, z: p.z, r2: e.r * e.r });
      }
      if (list.length) gapsByWay.set(w, list);
    }
    const groundAt = (x: number, z: number): number => {
      const ll = env.origin.toLatLon(x, z);
      return env.heightAt(ll.lat, ll.lon);
    };
    return { specs, gapsByWay, groundAt };
  }

  private newAccumulator(): RoadAccumulator {
    return {
      geosByKind: new Map(),
      laneGeos: [],
      edgeGeos: [],
      curbGeos: [],
      sidewalkGeos: [],
      bridgeGeos: [],
      centerlines: [],
    };
  }

  private addWay(pw: ProfiledWay, acc: RoadAccumulator, ctx: BatchCtx): void {
    const way = pw.way;
    const highway = way.tags.highway ?? 'residential';
    const profile = resolveSurfaceProfile(way.tags);
    if (!way.tags.surface && !way.tags.highway) Object.assign(profile, defaultAsphaltProfile());
    this.ensureMat(profile.kind);

    const spec = ctx.specs.get(way) ?? resolveRoadSpec(way.tags);
    const width = spec.width;
    const gaps = ctx.gapsByWay.get(way);
    const pts: THREE.Vector3[] = [];
    const clPoints: RoadCenterPoint[] = [];
    for (const p of pw.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
      const y = finiteY(p.y);
      pts.push(new THREE.Vector3(p.x, y, p.z));
      clPoints.push({ x: p.x, y: y + ROAD_Y_BIAS, z: p.z });
    }
    if (clPoints.length >= 2) {
      acc.centerlines.push({
        points: clPoints,
        surface: profile,
        highway,
        name: way.tags.name,
        ref: way.tags.ref,
        width,
        structure: pw.structure,
        layer: pw.layer,
        spec,
        gaps,
      });
    }
    // Tunnels: keep the centreline for driving/minimap, but no ribbon over the hill
    if (pw.structure === 'tunnel') return;

    const cleaned: THREE.Vector3[] = [];
    for (const p of pts) {
      if (cleaned.length === 0 || cleaned[cleaned.length - 1].distanceToSquared(p) > 0.36) {
        cleaned.push(p);
      }
    }
    if (cleaned.length < 2) return;
    if (cleaned.length > MAX_WAY_VERTS) {
      const step = Math.ceil(cleaned.length / MAX_WAY_VERTS);
      const dec: THREE.Vector3[] = [];
      for (let i = 0; i < cleaned.length; i += step) dec.push(cleaned[i]);
      if (dec[dec.length - 1] !== cleaned[cleaned.length - 1]) dec.push(cleaned[cleaned.length - 1]);
      cleaned.length = 0;
      cleaned.push(...dec);
    }

    const paved = profile.kind === 'asphalt' || profile.kind === 'concrete' || profile.kind === 'unknown';
    // v1.5.0a cross-section: flush shoulders (rural) or raised kerb + sidewalk (urban),
    // on ground roads only; the same numbers drive the terrain carve and the wheels.
    if (pw.structure === 'ground') {
      const half = width / 2;
      for (const side of [0, 1] as const) {
        if (spec.kerb) {
          const face = buildStrip(cleaned, side, half, half + KERB_RAMP, 0, spec.kerbH, ROAD_Y_BIAS, gaps);
          if (face) acc.curbGeos.push(face);
          const top = buildStrip(cleaned, side, half + KERB_RAMP, half + spec.extent[side], spec.kerbH, spec.kerbH, ROAD_Y_BIAS, gaps);
          if (top) acc.sidewalkGeos.push(top);
        } else if (spec.shoulder[side] > 0.1) {
          const sh = buildStrip(cleaned, side, half, half + spec.shoulder[side], 0, 0, ROAD_Y_BIAS, undefined);
          if (sh) {
            const k: SurfaceKind = spec.shoulderKind === 'gravel' ? 'gravel' : spec.shoulderKind === 'grass' ? 'grass' : profile.kind;
            this.ensureMat(k);
            let l = acc.geosByKind.get(k);
            if (!l) {
              l = [];
              acc.geosByKind.set(k, l);
            }
            l.push(sh);
          }
        }
      }
    }

    const asphalt = buildRibbonGeometry(cleaned, width, ROAD_Y_BIAS, true);
    if (asphalt) {
      let list = acc.geosByKind.get(profile.kind);
      if (!list) {
        list = [];
        acc.geosByKind.set(profile.kind, list);
      }
      list.push(asphalt);
    }

    if (pw.structure === 'bridge') acc.bridgeGeos.push(...buildBridgeSides(cleaned, width, 1.3));
    if (pw.structure === 'bridge') acc.bridgeGeos.push(...buildBridgePiers(cleaned, width, 1.3, ctx.groundAt));
    /* v1.7: 0.9 m concrete parapets along both deck edges (the side walls raised above the deck) */
    if (pw.structure === 'bridge') acc.bridgeGeos.push(...buildBridgeSides(cleaned.map((p) => new THREE.Vector3(p.x, p.y + 0.9, p.z)), width, 0.9));

    // Center dashed lane + edge paint for paved 2-lane+ roads (incl. fallback residential)
    if (paved && width >= 5.2) {
      const lane = buildRibbonGeometry(cleaned, Math.min(0.2, Math.max(0.12, width * 0.028)), ROAD_Y_BIAS + 0.025);
      if (lane) acc.laneGeos.push(lane);
      const half = width / 2;
      const edgeW = 0.12;
      // v1.5.0a: edge paint follows the 1.5 m shoulder (same as terrain carve)
      const shoulder = Math.max(0.1, spec.shoulder[0], spec.shoulder[1]);
      const leftE = buildOffsetRibbonGeometry(cleaned, -(half + shoulder - edgeW * 0.6), edgeW, ROAD_Y_BIAS + 0.02);
      const rightE = buildOffsetRibbonGeometry(cleaned, half + shoulder - edgeW * 0.6, edgeW, ROAD_Y_BIAS + 0.02);
      if (leftE) acc.edgeGeos.push(leftE);
      if (rightE) acc.edgeGeos.push(rightE);
    }
  }

  private finish(acc: RoadAccumulator): { group: THREE.Group; centerlines: RoadCenterline[] } {
    const group = new THREE.Group();
    group.name = 'roads';
    const add = (geos: THREE.BufferGeometry[], mat: THREE.Material, name: string, shadow: boolean) => {
      if (!geos.length) return;
      const merged = mergeGeometries(geos);
      if (merged) {
        const mesh = new THREE.Mesh(merged, mat);
        mesh.receiveShadow = shadow;
        mesh.name = name;
        group.add(mesh);
      }
      for (const g of geos) g.dispose();
    };
    for (const [kind, geos] of acc.geosByKind) add(geos, this.ensureMat(kind), `surface-${kind}`, true);
    add(acc.curbGeos, this.curbMat, 'curbs', true);
    add(acc.sidewalkGeos, this.sidewalkMat, 'sidewalks', true);
    add(acc.bridgeGeos, this.curbMat, 'bridge-sides', true);
    add(acc.laneGeos, this.laneMat, 'lanes', false);
    add(acc.edgeGeos, this.edgeMat, 'edges', false);
    return { group, centerlines: acc.centerlines };
  }

  dispose(): void {
    this.disposed = true;
    this.unsubTextures?.();
    this.unsubTextures = null;
    for (const mat of this.matsByKind.values()) mat.dispose();
    this.matsByKind.clear();
    for (const maps of this.mapsByKind.values()) {
      maps.map.dispose();
      maps.roughnessMap.dispose();
      maps.normalMap.dispose();
    }
    this.mapsByKind.clear();
    this.laneMat.dispose();
    this.edgeMat.dispose();
    this.curbMat.dispose();
    this.sidewalkMat.dispose();
    this.sharedLaneTex.dispose();
    this.sharedEdgeTex.dispose();
  }
}

interface RoadAccumulator {
  geosByKind: Map<SurfaceKind, THREE.BufferGeometry[]>;
  laneGeos: THREE.BufferGeometry[];
  edgeGeos: THREE.BufferGeometry[];
  curbGeos: THREE.BufferGeometry[];
  sidewalkGeos: THREE.BufferGeometry[];
  bridgeGeos: THREE.BufferGeometry[];
  centerlines: RoadCenterline[];
}

function mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geos.length === 0) return null;
  let vertCount = 0;
  let indexCount = 0;
  for (const g of geos) {
    vertCount += g.getAttribute('position').count;
    indexCount += g.getIndex()?.count ?? g.getAttribute('position').count;
  }
  // Hard cap to avoid OOM / freeze on pathological tiles
  if (vertCount > 250_000) {
    console.warn('Road merge truncated: too many verts', vertCount);
    // Keep first geos until under cap
    let kept = 0;
    let vc = 0;
    const trimmed: THREE.BufferGeometry[] = [];
    for (const g of geos) {
      const c = g.getAttribute('position').count;
      if (vc + c > 200_000) break;
      trimmed.push(g);
      vc += c;
      kept++;
    }
    if (kept === 0) return null;
    return mergeGeometries(trimmed);
  }

  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  let vOffset = 0;
  let iWrite = 0;
  for (const g of geos) {
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const nor = g.getAttribute('normal') as THREE.BufferAttribute | null;
    const uv = g.getAttribute('uv') as THREE.BufferAttribute | null;
    const idx = g.getIndex();

    for (let i = 0; i < pos.count; i++) {
      positions[(vOffset + i) * 3] = pos.getX(i);
      positions[(vOffset + i) * 3 + 1] = pos.getY(i);
      positions[(vOffset + i) * 3 + 2] = pos.getZ(i);
      if (nor) {
        normals[(vOffset + i) * 3] = nor.getX(i);
        normals[(vOffset + i) * 3 + 1] = nor.getY(i);
        normals[(vOffset + i) * 3 + 2] = nor.getZ(i);
      } else {
        normals[(vOffset + i) * 3 + 1] = 1;
      }
      if (uv) {
        uvs[(vOffset + i) * 2] = uv.getX(i);
        uvs[(vOffset + i) * 2 + 1] = uv.getY(i);
      }
    }

    if (idx) {
      for (let i = 0; i < idx.count; i++) {
        indices[iWrite++] = idx.getX(i) + vOffset;
      }
    } else {
      for (let i = 0; i < pos.count; i++) {
        indices[iWrite++] = i + vOffset;
      }
    }
    vOffset += pos.count;
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.setIndex(indices);
  return out;
}
