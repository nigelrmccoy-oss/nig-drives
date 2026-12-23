import * as THREE from 'three';

/**
 * Step 277: faint procedural star dome, faded in at night.
 * Star positions are ESTIMATE (seeded random on the sphere, not a real catalogue).
 */
const STAR_RADIUS = 10200;
const MAX_STARS = 1800;

const VERT = /* glsl */ `
attribute float aSize;
attribute float aBright;
uniform float uOpacity;
uniform float uPixelRatio;
varying float vBright;
void main() {
  vBright = aBright;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uPixelRatio;
}
`;

const FRAG = /* glsl */ `
uniform float uOpacity;
varying float vBright;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.1, d) * vBright * uOpacity;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vec3(0.85, 0.9, 1.0) * a, a);
}
`;

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Stars {
  readonly points: THREE.Points;
  private mat: THREE.ShaderMaterial;

  constructor(count = MAX_STARS) {
    const n = Math.max(0, Math.min(MAX_STARS, Math.floor(count)));
    const rnd = mulberry32(20261223);
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const bright = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // Uniform on the sphere, keeping a little above the horizon band.
      const u = rnd() * 2 - 1;
      const th = rnd() * Math.PI * 2;
      const y = Math.max(-0.08, u);
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      pos[i * 3] = Math.cos(th) * r * STAR_RADIUS;
      pos[i * 3 + 1] = y * STAR_RADIUS;
      pos[i * 3 + 2] = Math.sin(th) * r * STAR_RADIUS;
      const b = rnd();
      size[i] = 1.2 + b * b * 2.2;
      bright[i] = 0.35 + b * 0.65;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aBright', new THREE.BufferAttribute(bright, 1));
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0 },
        uPixelRatio: { value: typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1 },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.name = 'stars';
    this.points.frustumCulled = false;
    // Draw after the sky dome / Sky box so the stars sit on top of the (dark) night sky.
    this.points.renderOrder = 2;
    this.points.visible = false;
  }

  /** Density cap for quality presets. */
  setDensity(fraction: number): void {
    const geo = this.points.geometry;
    const total = geo.getAttribute('position').count;
    geo.setDrawRange(0, Math.max(0, Math.floor(total * THREE.MathUtils.clamp(fraction, 0, 1))));
  }

  /**
   * sunElevationRad: sun elevation. Fade starts just below the horizon (civil twilight)
   * and is full by astronomical twilight (-18°).
   */
  update(sunElevationRad: number, x: number, y: number, z: number, weatherDim = 1): void {
    const elDeg = (sunElevationRad * 180) / Math.PI;
    const t = THREE.MathUtils.clamp((-elDeg - 1) / 17, 0, 1);
    const opacity = t * t * (3 - 2 * t) * THREE.MathUtils.clamp(weatherDim, 0, 1);
    this.mat.uniforms.uOpacity.value = opacity;
    this.points.visible = opacity > 0.005;
    this.points.position.set(x, y, z);
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.mat.dispose();
  }
}
