/**
 * v1.3.2 graphics presets (extended for v1.9.0 Ultra).
 * Medium stays the default (budgeted for a Ryzen 7 7730U-class iGPU in Chrome, target ≥ 50 FPS).
 * High and Ultra are budgeted for a Radeon RX 580 8 GB at 1080p
 * (ESTIMATE >= 50 FPS High, >= 40 FPS Ultra).
 */
export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

export interface QualitySettings {
  level: QualityLevel;
  label: string;
  /** Max devicePixelRatio used by the renderer. */
  pixelRatioCap: number;
  shadowMapSize: number;
  /** Near terrain ring grid resolution (1.2 km square). */
  nearRingRes: number;
  /** Texture-array layer size for the terrain splat (px). */
  splatSize: number;
  /** Terrain/road normal maps. */
  normals: boolean;
  /** Triplanar rock on steep slopes. */
  triplanar: boolean;
  /** ARM (AO/roughness) maps on terrain. */
  arm: boolean;
  /** Second, rotated, larger-scale sample per layer (anti-tiling). */
  antiTile: boolean;
  anisotropy: number;
  /** v1.5.0b: scales how far the fog lets you see (1 = full 8 km far ring). */
  drawDistance: number;
  /** Bloom pass (headlight/window glow). SMAA stays on at every level. */
  bloom: boolean;
  /** Screen-space ambient occlusion contact shadows (High/Ultra). */
  ssao: boolean;
  /** Cascaded shadow map splits: 0 = single shadow map, 3 = High, 4 = Ultra. */
  csmCascades: number;
}

export const QUALITY: Record<QualityLevel, QualitySettings> = {
  low: {
    level: 'low',
    label: 'Low',
    pixelRatioCap: 1.0,
    shadowMapSize: 1024,
    nearRingRes: 128,
    splatSize: 512,
    normals: false,
    triplanar: false,
    arm: false,
    antiTile: false,
    anisotropy: 2,
    drawDistance: 0.55,
    bloom: false,
    ssao: false,
    csmCascades: 0,
  },
  medium: {
    level: 'medium',
    label: 'Medium',
    pixelRatioCap: 1.25,
    shadowMapSize: 1536,
    nearRingRes: 192,
    splatSize: 512,
    normals: true,
    triplanar: true,
    arm: false,
    antiTile: true,
    anisotropy: 4,
    drawDistance: 0.8,
    bloom: true,
    ssao: false,
    csmCascades: 0,
  },
  high: {
    level: 'high',
    label: 'High',
    pixelRatioCap: 1.5,
    shadowMapSize: 2048,
    nearRingRes: 256,
    splatSize: 1024,
    normals: true,
    triplanar: true,
    arm: true,
    antiTile: true,
    anisotropy: 8,
    drawDistance: 1,
    bloom: true,
    ssao: true,
    csmCascades: 3,
  },
  ultra: {
    level: 'ultra',
    label: 'Ultra',
    pixelRatioCap: 2.0,
    shadowMapSize: 2048,
    nearRingRes: 256,
    splatSize: 1024,
    normals: true,
    triplanar: true,
    arm: true,
    antiTile: true,
    anisotropy: 16,
    drawDistance: 1.15,
    bloom: true,
    ssao: true,
    csmCascades: 4,
  },
};

const KEY = 'nigdrives.quality';

function isLevel(v: unknown): v is QualityLevel {
  return v === 'low' || v === 'medium' || v === 'high' || v === 'ultra';
}

/** ?quality=low|medium|high|ultra overrides the saved choice (QA). */
export function loadQualityLevel(): QualityLevel {
  try {
    const q = new URLSearchParams(window.location.search).get('quality');
    if (isLevel(q)) return q;
    const s = window.localStorage.getItem(KEY);
    if (isLevel(s)) return s;
  } catch {
    /* storage blocked */
  }
  return 'medium';
}

export function saveQualityLevel(level: QualityLevel): void {
  try {
    window.localStorage.setItem(KEY, level);
  } catch {
    /* ignore */
  }
}
