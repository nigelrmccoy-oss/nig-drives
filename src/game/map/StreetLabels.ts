import * as THREE from 'three';
import type { RoadCenterline } from './RoadBuilder';

/**
 * Highways that get world name/ref sprites when tagged. v1.3.4 owner rule:
 * street labels stay cleared, so only major roads (as in 1.3.1e) are named;
 * residential / living_street / service / unclassified names never show.
 */
const LABELABLE = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
]);
/** Never labelled, even if a future edit widens LABELABLE. */
const NEVER_LABEL = new Set(['residential', 'living_street', 'service', 'unclassified', 'track']);

export function isLabelableHighway(highway: string | undefined): boolean {
  if (!highway || NEVER_LABEL.has(highway)) return false;
  return LABELABLE.has(highway);
}

const MAX_LABELS = 18;
const SPACING_M = 140;
/** Prefer first sample sooner so short OSM fragments still get a pin. */
const FIRST_FRAC = 0.28;
const MIN_WAY_M = 10;
const SHORT_WAY_M = 95;

/**
 * Compact street-name sprites from OSM name/ref.
 * Smaller scale, curb-height anchors, distance + view-cone fade so they
 * do not dominate / occlude the windshield — but still readable online
 * (OSM ways are often short intersection-to-intersection fragments).
 */
export class StreetLabels {
  readonly group = new THREE.Group();
  private sprites: THREE.Sprite[] = [];
  private pool: THREE.Sprite[] = [];
  private live = new Map<string, THREE.Sprite>();
  private refreshAcc = 0;
  /** Sign-post height above road (m) — near curb, not floaty billboards. */
  private readonly labelClearance = 1.35;

  constructor() {
    this.group.name = 'street-labels';
  }

  update(
    dt: number,
    lines: RoadCenterline[],
    px: number,
    pz: number,
    py: number,
    cam?: { x: number; y: number; z: number; fx: number; fz: number },
  ): void {
    this.refreshAcc += dt;
    // Soft per-frame fade even between rebuilds
    for (const s of this.sprites) {
      const mat = s.material as THREE.SpriteMaterial;
      const target = (s.userData.fadeTarget as number | undefined) ?? mat.opacity;
      mat.opacity += (target - mat.opacity) * Math.min(1, dt * 5);
      // Remove faded-out sprites
      if (mat.opacity < 0.02 && !this.live.has(s.userData.key as string)) {
        this.group.remove(s);
        s.userData.placed = false;
        this.pool.push(s);
        this.sprites = Array.from(this.live.values());
      }
    }
    if (this.refreshAcc < 0.5) return;
    this.refreshAcc = 0;

    type Cand = { x: number; y: number; z: number; text: string; d: number };
    const cands: Cand[] = [];

    for (const line of lines) {
      if (!isLabelableHighway(line.highway)) continue;
      const text = (line.name || line.ref || '').trim();
      if (!text || text.length > 36) continue;
      const pts = line.points;
      if (pts.length < 2) continue;

      let totalLen = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const seg = Math.hypot(b.x - a.x, b.z - a.z);
        if (Number.isFinite(seg) && seg >= 0.5) totalLen += seg;
      }
      if (totalLen < MIN_WAY_M) continue;

      // Short OSM fragments: one mid-way pin. Longer ways: spaced samples.
      const targets: number[] = [];
      if (totalLen < SHORT_WAY_M) {
        targets.push(totalLen * 0.5);
      } else {
        let nextAt = Math.min(SPACING_M * FIRST_FRAC, totalLen * 0.35);
        nextAt = Math.max(12, nextAt);
        while (nextAt <= totalLen) {
          targets.push(nextAt);
          nextAt += SPACING_M;
        }
      }

      for (const sampleAt of targets) {
        let distAlong = 0;
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1];
          const b = pts[i];
          const seg = Math.hypot(b.x - a.x, b.z - a.z);
          if (!Number.isFinite(seg) || seg < 0.5) continue;
          if (distAlong + seg < sampleAt) {
            distAlong += seg;
            continue;
          }
          const t = (sampleAt - distAlong) / seg;
          const x = a.x + (b.x - a.x) * t;
          const z = a.z + (b.z - a.z) * t;
          const y = a.y + (b.y - a.y) * t + this.labelClearance;
          const d = (x - px) ** 2 + (z - pz) ** 2;
          // Mid-range band: skip windshield-close and far horizon
          if (d > 12 * 12 && d < 150 * 150) cands.push({ x, y, z, text, d });
          break;
        }
      }
    }

    cands.sort((a, b) => a.d - b.d);
    // Dedupe near-identical labels
    const picked: Cand[] = [];
    for (const c of cands) {
      if (picked.length >= MAX_LABELS) break;
      if (
        picked.some(
          (p) =>
            p.text === c.text && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 48 * 48,
        )
      ) {
        continue;
      }
      picked.push(c);
    }

    // Build stable keys and update live map
    for (const c of picked) {
      const key = c.text + '|' + Math.round(c.x / 20) + '|' + Math.round(c.z / 20);
      const existing = this.live.get(key);
      if (existing) {
        // Keep existing sprite in place; only update fade target
        const dist = Math.sqrt(c.d);
        let fade = distFade(dist);
        if (cam && fade > 0) {
          const dx = c.x - cam.x;
          const dz = c.z - cam.z;
          const len = Math.hypot(dx, dz) || 1;
          const nx = dx / len;
          const nz = dz / len;
          const fl = Math.hypot(cam.fx, cam.fz) || 1;
          const fxx = cam.fx / fl;
          const fzz = cam.fz / fl;
          const facing = nx * fxx + nz * fzz;
          if (facing > 0.85 && dist < 38) {
            const cone = (facing - 0.85) / 0.15;
            const near = 1 - Math.min(1, Math.max(0, (dist - 12) / 26));
            fade *= 1 - cone * near * 0.55;
          }
        }
        existing.userData.fadeTarget = Math.max(0, Math.min(0.82, 0.18 + fade * 0.62));
      } else {
        // New label: create sprite, position it, set text and fade in
        const s = this.pool.pop() ?? makeLabelSprite(' ');
        s.userData.key = key;
        s.userData.placed = true;
        s.userData.labelText = c.text;
        s.position.set(c.x, c.y, c.z);
        updateSpriteText(s, c.text);
        this.group.add(s);
        this.live.set(key, s);
        const dist = Math.sqrt(c.d);
        let fade = distFade(dist);
        if (cam && fade > 0) {
          const dx = c.x - cam.x;
          const dz = c.z - cam.z;
          const len = Math.hypot(dx, dz) || 1;
          const nx = dx / len;
          const nz = dz / len;
          const fl = Math.hypot(cam.fx, cam.fz) || 1;
          const fxx = cam.fx / fl;
          const fzz = cam.fz / fl;
          const facing = nx * fxx + nz * fzz;
          if (facing > 0.85 && dist < 38) {
            const cone = (facing - 0.85) / 0.15;
            const near = 1 - Math.min(1, Math.max(0, (dist - 12) / 26));
            fade *= 1 - cone * near * 0.55;
          }
        }
        s.userData.fadeTarget = Math.max(0, Math.min(0.82, 0.18 + fade * 0.62));
        const sc = 3.15 + Math.min(3.6, c.text.length * 0.13);
        s.scale.set(sc, sc * 0.27, 1);
      }
    }

    // Mark removed labels for fade-out
    for (const [key, s] of this.live) {
      if (!picked.some((c) => c.text + '|' + Math.round(c.x / 20) + '|' + Math.round(c.z / 20) === key)) {
        s.userData.fadeTarget = 0;
      }
    }

    // Update sprites array from live map
    this.sprites = Array.from(this.live.values());
    void py;
  }

  dispose(): void {
    for (const s of [...this.sprites, ...this.pool]) {
      const mat = s.material as THREE.SpriteMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    this.sprites = [];
    this.pool = [];
    this.live.clear();
    this.group.clear();
  }
}

/** Soft bell: invisible too close / too far, readable mid-range. */
function distFade(d: number): number {
  if (d < 12) return 0;
  if (d < 24) return (d - 12) / 12;
  if (d < 95) return 1;
  if (d > 145) return 0;
  return 1 - (d - 95) / 50;
}

function makeLabelSprite(text: string): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: makeTextTexture(text),
    transparent: true,
    depthWrite: false,
    depthTest: true,
    fog: true,
  });
  const s = new THREE.Sprite(mat);
  s.center.set(0.5, 0.5);
  s.renderOrder = 2;
  return s;
}

function updateSpriteText(s: THREE.Sprite, text: string): void {
  const mat = s.material as THREE.SpriteMaterial;
  mat.map?.dispose();
  mat.map = makeTextTexture(text);
  mat.needsUpdate = true;
}

function makeTextTexture(text: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 384;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);
  // Compact sign plate
  ctx.fillStyle = 'rgba(18, 22, 30, 0.68)';
  roundRect(ctx, 12, 22, 360, 52, 7);
  ctx.fill();
  ctx.strokeStyle = 'rgba(201, 163, 106, 0.75)';
  ctx.lineWidth = 2;
  roundRect(ctx, 12, 22, 360, 52, 7);
  ctx.stroke();
  ctx.fillStyle = '#f0ebe3';
  ctx.font = 'bold 26px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 192, 48, 340);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
