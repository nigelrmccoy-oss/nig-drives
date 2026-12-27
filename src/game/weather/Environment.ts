import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { moonPhase, moonPose, sunPose } from './astro';
import { Stars } from './Stars';
import type { LiveConditions } from './LiveWeather';
import { CascadedShadows } from '../visuals/CascadedShadows';

export type WeatherPreset = 'clear' | 'rain' | 'snow';

export const WEATHER_LABELS: Record<WeatherPreset, string> = {
  clear: 'Clear / dry',
  rain: 'Rain',
  snow: 'Snow',
};

const WEATHER_ORDER: WeatherPreset[] = ['clear', 'rain', 'snow'];

/**
 * Full day cycle length in real seconds.
 * Default ~30 min (was 3 min — too fast). Configurable via Environment.dayLengthSec.
 */
export const DEFAULT_DAY_LENGTH_SEC = 30 * 60; // 30 minutes
export const DAY_LENGTH_OPTIONS_SEC = [20 * 60, 30 * 60, 40 * 60, 60 * 60] as const;

const PARTICLE_COUNT = 900;

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAG = /* glsl */ `
uniform vec3 topColor;
uniform vec3 horizonColor;
uniform vec3 bottomColor;
varying vec3 vDir;
void main() {
  float h = vDir.y;
  vec3 col = mix(horizonColor, topColor, smoothstep(0.02, 0.62, h));
  col = mix(bottomColor, col, smoothstep(-0.22, 0.06, h));
  gl_FragColor = vec4(col, 1.0);
}
`;

export class Environment {
  weather: WeatherPreset = 'clear';
  /** v1.5.0b: fog-distance scale from the quality preset. */
  private drawDistance = 1;
  /** 0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset */
  timeOfDay = 0.35;
  timePaused = false;
  /** Real seconds for a full day/night cycle (default 30 min). */
  dayLengthSec = DEFAULT_DAY_LENGTH_SEC;

  private scene: THREE.Scene;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private ambient: THREE.AmbientLight;
  private fill: THREE.DirectionalLight;
  private rain: THREE.Points;
  private snow: THREE.Points;
  private rainVel: Float32Array;
  private snowVel: Float32Array;
  private tmpColor = new THREE.Color();
  private sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private onWeatherChange?: (w: WeatherPreset) => void;
  private _night = 0;

  // Step 275: astronomical clock. null = existing 0–1 timeOfDay cycle.
  private observerLat = 43.45;
  private observerLon = -80.49;
  private clock: Date | null = null;
  private moon: THREE.DirectionalLight;
  private sunDir = new THREE.Vector3(0, 1, 0);
  private moonDir = new THREE.Vector3(0, -1, 0);
  private sunElevationRad = Math.PI / 4;
  // Step 276: Preetham Sky as the visible background.
  private pbrSky: Sky;
  private skyFade: { value: number } = { value: 1 };
  // Step 277
  private stars: Stars;
  // Step 281
  private live: { cloud: number; precip: 'none' | 'rain' | 'snow'; visibilityM: number } | null = null;
  // Step 293: Cascaded shadow maps (active when csmCascades > 0).
  private renderer: THREE.WebGLRenderer | null = null;
  private camera: THREE.Camera | null = null;
  private csm: CascadedShadows | null = null;
  private csmTargetCascades = 0;
  private shadowMapSize = 1536;
  private followPos = new THREE.Vector3();
  // Step 298: Dynamic PMREM IBL generated from the Preetham Sky on noticeable sun/weather changes.
  private iblPmrem: THREE.PMREMGenerator | null = null;
  private iblScene: THREE.Scene | null = null;
  private iblSky: Sky | null = null;
  private iblSkyFade: { value: number } = { value: 1 };
  private iblTarget: THREE.WebGLRenderTarget | null = null;
  private lastIblKey = '';
  private lastIblElev = Number.NaN;

  constructor(scene: THREE.Scene, renderer?: THREE.WebGLRenderer, camera?: THREE.Camera) {
    this.scene = scene;
    this.renderer = renderer ?? null;
    this.camera = camera ?? null;

    this.hemi = new THREE.HemisphereLight(0xb8d4ff, 0x3a4a32, 0.9);
    scene.add(this.hemi);

    this.ambient = new THREE.AmbientLight(0x4a5a6a, 0.18);
    scene.add(this.ambient);

    this.sun = new THREE.DirectionalLight(0xfff3d8, 1.25);
    this.sun.position.set(60, 120, 40);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1536, 1536);
    this.sun.shadow.camera.near = 8;
    this.sun.shadow.camera.far = 380;
    this.sun.shadow.camera.left = -70;
    this.sun.shadow.camera.right = 70;
    this.sun.shadow.camera.top = 70;
    this.sun.shadow.camera.bottom = -70;
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.035;
    scene.add(this.sun);
    scene.add(this.sun.target);

    this.fill = new THREE.DirectionalLight(0xa8c4e8, 0.18);
    this.fill.position.set(-40, 30, -20);
    scene.add(this.fill);

    // Step 275: dim moon light, off in daylight.
    this.moon = new THREE.DirectionalLight(0xaebfe8, 0);
    this.moon.position.set(-60, 100, -40);
    scene.add(this.moon);
    scene.add(this.moon.target);

    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        topColor: { value: new THREE.Color(0x4a90d9) },
        horizonColor: { value: new THREE.Color(0xd4e4f2) },
        bottomColor: { value: new THREE.Color(0x6a7a58) },
      },
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    // v1.3.2: far terrain ring reaches ±8 km, so the dome must sit beyond it
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(10500, 32, 18), this.skyMat);
    this.sky.name = 'sky-dome';
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    const rainGeo = new THREE.BufferGeometry();
    const rainPos = new Float32Array(PARTICLE_COUNT * 3);
    this.rainVel = new Float32Array(PARTICLE_COUNT);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      rainPos[i * 3] = (Math.random() - 0.5) * 60;
      rainPos[i * 3 + 1] = Math.random() * 40;
      rainPos[i * 3 + 2] = (Math.random() - 0.5) * 60;
      this.rainVel[i] = 28 + Math.random() * 18;
    }
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
    this.rain = new THREE.Points(
      rainGeo,
      new THREE.PointsMaterial({
        color: 0xa8c8e8,
        size: 0.08,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    );
    this.rain.visible = false;
    scene.add(this.rain);

    const snowGeo = new THREE.BufferGeometry();
    const snowPos = new Float32Array(PARTICLE_COUNT * 3);
    this.snowVel = new Float32Array(PARTICLE_COUNT);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      snowPos[i * 3] = (Math.random() - 0.5) * 70;
      snowPos[i * 3 + 1] = Math.random() * 35;
      snowPos[i * 3 + 2] = (Math.random() - 0.5) * 70;
      this.snowVel[i] = 4 + Math.random() * 5;
    }
    snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
    this.snow = new THREE.Points(
      snowGeo,
      new THREE.PointsMaterial({
        color: 0xffffff,
        size: 0.22,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    );
    this.snow.visible = false;
    scene.add(this.snow);

    // Step 276: physically based (Preetham) sky. Swap the unit box for a sphere that
    // fits inside the 12 km camera far plane yet sits beyond the 8 km terrain ring.
    this.pbrSky = new Sky();
    this.pbrSky.geometry.dispose();
    this.pbrSky.geometry = new THREE.SphereGeometry(10800, 32, 18) as unknown as THREE.BoxGeometry;
    this.pbrSky.scale.setScalar(1);
    this.pbrSky.name = 'pbr-sky';
    this.pbrSky.frustumCulled = false;
    this.pbrSky.renderOrder = -1;
    const skyMat = this.pbrSky.material as THREE.ShaderMaterial;
    skyMat.depthWrite = false;
    skyMat.fog = false;
    // Night fade: multiply the Sky output by uSkyFade (no exposure uniform exists in Sky).
    skyMat.uniforms.uSkyFade = this.skyFade;
    skyMat.fragmentShader = skyMat.fragmentShader
      .replace('uniform float mieDirectionalG;', 'uniform float mieDirectionalG;\nuniform float uSkyFade;')
      .replace('gl_FragColor = vec4( retColor, 1.0 );', 'gl_FragColor = vec4( retColor * uSkyFade, 1.0 );');
    skyMat.needsUpdate = true;
    scene.add(this.pbrSky);
    // The old gradient dome is kept (owned) but hidden behind the Sky.
    this.sky.visible = false;

    // Step 277
    this.stars = new Stars();
    scene.add(this.stars.points);

    this.applyVisuals();
  }

  /** Step 275: observer position for the astronomical clock (default Kitchener). */
  setObserver(latDeg: number, lonDeg: number): void {
    if (Number.isFinite(latDeg)) this.observerLat = latDeg;
    if (Number.isFinite(lonDeg)) this.observerLon = lonDeg;
    this.applyVisuals();
  }

  /**
   * Step 275: drive the sun/moon from a real Date via astro.ts.
   * null returns to the existing 0–1 timeOfDay cycle. The clock advances with dt
   * (unless timePaused) so a set time keeps running.
   */
  setClock(when: Date | null): void {
    this.clock = when ? new Date(when.getTime()) : null;
    this.applyVisuals();
  }

  getClock(): Date | null {
    return this.clock ? new Date(this.clock.getTime()) : null;
  }

  /** Step 281: apply live conditions; null leaves the manual/cycled weather alone. */
  setLiveConditions(c: Pick<LiveConditions, 'cloud' | 'precip' | 'visibilityM'> | null): void {
    this.live = c
      ? {
          cloud: THREE.MathUtils.clamp(Number.isFinite(c.cloud) ? c.cloud : 0, 0, 1),
          precip: c.precip === 'rain' || c.precip === 'snow' ? c.precip : 'none',
          visibilityM: Number.isFinite(c.visibilityM) && c.visibilityM > 0 ? c.visibilityM : 20000,
        }
      : null;
    this.applyVisuals();
  }

  /** Weather actually shown: live precip when live conditions are set, else the manual preset. */
  getEffectiveWeather(): WeatherPreset {
    if (!this.live) return this.weather;
    return this.live.precip === 'rain' ? 'rain' : this.live.precip === 'snow' ? 'snow' : 'clear';
  }

  setWeatherChangeListener(fn: (w: WeatherPreset) => void): void {
    this.onWeatherChange = fn;
  }

  cycleWeather(): WeatherPreset {
    const i = WEATHER_ORDER.indexOf(this.weather);
    this.weather = WEATHER_ORDER[(i + 1) % WEATHER_ORDER.length];
    this.applyVisuals();
    this.onWeatherChange?.(this.weather);
    return this.weather;
  }

  setWeather(w: WeatherPreset): void {
    this.weather = w;
    this.applyVisuals();
    this.onWeatherChange?.(this.weather);
  }

  /**
   * Jump time: dawn → day → dusk → night → dawn…
   * v1.3.5: always forward to the next preset whose label differs, so the
   * first click from the 0.38 "Day" start goes to Dusk (it used to land on
   * 0.5 — still "Day", a barely visible change).
   */
  cycleTimePreset(): void {
    const presets = [0.28, 0.5, 0.72, 0.92];
    const label = this.getTimeLabel();
    const now = this.timeOfDay;
    let first = -1;
    for (let k = 0; k < presets.length * 2; k++) {
      // presets after `now`, wrapping round midnight
      const i = k % presets.length;
      const ahead = k < presets.length ? presets[i] > now + 0.005 : true;
      if (!ahead) continue;
      if (first < 0) first = i;
      this.timeOfDay = presets[i];
      if (this.getTimeLabel() !== label) {
        this.applyVisuals();
        return;
      }
    }
    this.timeOfDay = presets[first < 0 ? 0 : first];
    this.applyVisuals();
  }

  toggleTimePause(): void {
    this.timePaused = !this.timePaused;
  }

  setDayLengthSec(sec: number): void {
    this.dayLengthSec = Math.max(60, sec);
  }

  cycleDayLength(): number {
    const opts = DAY_LENGTH_OPTIONS_SEC;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < opts.length; i++) {
      const d = Math.abs(this.dayLengthSec - opts[i]);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    this.dayLengthSec = opts[(best + 1) % opts.length];
    return this.dayLengthSec;
  }

  getDayLengthMinutes(): number {
    return Math.round(this.dayLengthSec / 60);
  }

  getGripMultiplier(): number {
    switch (this.getEffectiveWeather()) {
      case 'clear':
        return 1.0;
      case 'rain':
        return 0.62;
      case 'snow':
        return 0.38;
    }
  }

  getAccelBrakeMultiplier(): number {
    switch (this.getEffectiveWeather()) {
      case 'clear':
        return 1.0;
      case 'rain':
        return 0.85;
      case 'snow':
        return 0.65;
    }
  }

  getTimeLabel(): string {
    if (this.timeOfDay < 0.2 || this.timeOfDay >= 0.85) return 'Night';
    if (this.timeOfDay < 0.35) return 'Dawn';
    if (this.timeOfDay < 0.65) return 'Day';
    if (this.timeOfDay < 0.8) return 'Dusk';
    return 'Night';
  }

  /** 0 at noon, 1 at night — for headlights / bloom / window glow. */
  getNightFactor(): number {
    return this._night;
  }

  getEnvIntensity(): number {
    return 0.15 + (1 - this._night) * 0.4;
  }

  /** v1.5.0b: draw distance scale (fog near/far) from the quality preset. */
  setDrawDistance(s: number): void {
    this.drawDistance = Math.max(0.3, Math.min(1.5, s));
  }

  /** Step 293: store camera (and optionally renderer) when not passed to constructor. */
  setCamera(camera: THREE.Camera, renderer?: THREE.WebGLRenderer): void {
    this.camera = camera;
    if (renderer) this.renderer = renderer;
    if (this.csmTargetCascades > 0 && !this.csm) {
      this.setCascades(this.csmTargetCascades);
    }
  }

  /** Step 293: enable CSM with n splits when n > 0, or dispose and keep the single shadow map when n === 0. */
  setCascades(n: number): void {
    const count = n > 0 ? Math.max(3, Math.min(4, Math.round(n))) : 0;
    this.csmTargetCascades = count;
    if (count === 0) {
      if (this.csm) {
        this.csm.dispose();
        this.csm = null;
      }
      this.sun.visible = true;
      this.sun.castShadow = this.dayFactor() > 0.12;
      this.setShadowMapSize(this.shadowMapSize);
      return;
    }
    if (this.csm && this.csm.cascades === count) return;
    if (this.csm) {
      this.csm.dispose();
      this.csm = null;
    }
    if (!this.renderer || !this.camera) return;
    this.csm = new CascadedShadows(this.renderer, this.scene, this.camera, this.sun, {
      cascades: count,
      shadowMapSize: this.shadowMapSize,
    });
  }

  /** v1.3.2 quality presets. */
  setShadowMapSize(size: number): void {
    this.shadowMapSize = size;
    if (this.csm) {
      // Rebuild cascades at the new shadow map size if needed.
      const count = this.csm.cascades;
      this.csm.dispose();
      this.csm = null;
      this.setCascades(count);
      return;
    }
    if (this.sun.shadow.mapSize.x === size) return;
    this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
  }

  /** Azimuth (north, clockwise) + elevation → world direction. North = −Z, east = +X. */
  private static dirFromPose(azimuthRad: number, elevationRad: number, out: THREE.Vector3): THREE.Vector3 {
    const c = Math.cos(elevationRad);
    return out.set(Math.sin(azimuthRad) * c, Math.sin(elevationRad), -Math.cos(azimuthRad) * c);
  }

  update(dt: number, followX: number, followZ: number, followY = 0): void {
    if (!this.timePaused) {
      if (this.clock) {
        this.clock = new Date(this.clock.getTime() + dt * 1000);
      } else {
        const len = Math.max(60, this.dayLengthSec);
        this.timeOfDay = (this.timeOfDay + dt / len) % 1;
      }
    }
    this.applyVisuals();

    if (this.clock) {
      // Step 275: place the sun on the unit sphere around the follow point from astro.ts.
      const sp = sunPose(this.clock, this.observerLat, this.observerLon);
      const mp = moonPose(this.clock, this.observerLat, this.observerLon);
      Environment.dirFromPose(sp.azimuthRad, sp.elevationRad, this.sunDir);
      Environment.dirFromPose(mp.azimuthRad, mp.elevationRad, this.moonDir);
      this.sunElevationRad = sp.elevationRad;
      const sunDist = 140;
      // Keep the light above the ground so shadows stay valid; intensity handles night.
      const sy = Math.max(this.sunDir.y, 0.06);
      this.sun.position.set(followX + this.sunDir.x * sunDist, followY + sy * sunDist, followZ + this.sunDir.z * sunDist);
      const my = Math.max(this.moonDir.y, 0.06);
      this.moon.position.set(followX + this.moonDir.x * sunDist, followY + my * sunDist, followZ + this.moonDir.z * sunDist);
    } else {
    const angle = this.timeOfDay * Math.PI * 2 - Math.PI / 2;
    const sunHeight = Math.sin(angle);
    const sunDist = 140;
    this.sun.position.set(
      followX + Math.cos(angle) * sunDist,
      Math.max(followY + 8, sunHeight * 120 + 20),
      followZ + Math.sin(angle) * 40,
    );
    }
    this.sun.target.position.set(followX, followY, followZ);
    this.sun.target.updateMatrixWorld();
    if (this.csm) {
      this.followPos.set(followX, followY, followZ);
      this.csm.update(this.followPos);
    }
    this.moon.target.position.set(followX, followY, followZ);
    this.moon.target.updateMatrixWorld();
    this.fill.position.set(followX - 50, followY + 28, followZ - 30);

    this.sky.position.set(followX, followY, followZ);
    this.pbrSky.position.set(followX, followY, followZ);

    // Step 277: stars fade in below the horizon, dimmed by cloud / precip.
    const w = this.getEffectiveWeather();
    const cloud = this.live ? this.live.cloud : 0;
    const starDim = (w === 'clear' ? 1 : 0.25) * (1 - 0.85 * cloud);
    this.stars.update(this.sunElevationRad, followX, followY, followZ, starDim);

    this.updateParticles(dt, followX, followZ, followY);
  }

  private applyVisuals(): void {
    const dayFactor = this.dayFactor();
    this._night = THREE.MathUtils.clamp(1 - dayFactor * 1.2, 0, 1);
    const night = this._night;
    const weather = this.getEffectiveWeather();
    const cloud = this.live ? this.live.cloud : 0;

    const top = this.tmpColor.setRGB(
      0.06 + 0.22 * dayFactor,
      0.1 + 0.42 * dayFactor,
      0.18 + 0.62 * dayFactor,
    );
    if (weather === 'rain') top.multiplyScalar(0.7);
    if (weather === 'snow') top.lerp(new THREE.Color(0xb8c6d6), 0.35);
    if (night > 0.45) top.lerp(new THREE.Color(0x050814), (night - 0.45) * 1.6);

    const horizon = new THREE.Color().copy(top);
    if (dayFactor > 0.15 && dayFactor < 0.45) {
      // dawn / dusk warmth
      horizon.lerp(new THREE.Color(0xff8a4a), 0.35 * (1 - Math.abs(dayFactor - 0.3) * 4));
    } else {
      horizon.lerp(new THREE.Color(0xdce8f4), 0.45 * dayFactor);
    }
    if (weather === 'rain') horizon.multiplyScalar(0.75);
    if (weather === 'snow') horizon.lerp(new THREE.Color(0xd0dae6), 0.4);
    if (night > 0.5) horizon.lerp(new THREE.Color(0x101828), night);

    const bottom = new THREE.Color(weather === 'snow' ? 0xb8c4b8 : 0x4a5a3a);
    bottom.multiplyScalar(0.35 + 0.65 * dayFactor);

    (this.skyMat.uniforms.topColor.value as THREE.Color).copy(top);
    (this.skyMat.uniforms.horizonColor.value as THREE.Color).copy(horizon);
    (this.skyMat.uniforms.bottomColor.value as THREE.Color).copy(bottom);

    // Step 276: the Sky mesh is the visible background (scene.environment still comes from the HDRI).
    this.scene.background = null;
    this.updateSky();
    // Step 297: aerial perspective / distance haze blended to match the Preetham Sky horizon colour.
    // Coefficients are ESTIMATE tuned so distant terrain dissolves into the visible sky.
    const hazeColor = new THREE.Color().copy(horizon);
    const elDegForHaze = (this.sunElevationRad * 180) / Math.PI;
    if (elDegForHaze > -4 && elDegForHaze < 14 && weather === 'clear') {
      // Warm Rayleigh/Mie scattering near the horizon at dawn & dusk (ESTIMATE).
      const warmK = 1 - Math.abs(elDegForHaze - 4) / 10;
      if (warmK > 0) hazeColor.lerp(new THREE.Color(0xf4b684), 0.32 * warmK * (1 - 0.6 * cloud));
    } else if (elDegForHaze >= 14 && weather === 'clear') {
      // Subtle cool aerial scattering toward the Preetham horizon in midday clear air (ESTIMATE).
      hazeColor.lerp(new THREE.Color(0xc8dcf0), 0.28 * (1 - 0.5 * cloud));
    }
    if (cloud > 0) {
      hazeColor.lerp(new THREE.Color(0x9aa6b4), 0.35 * cloud * (0.25 + 0.75 * dayFactor));
    }
    // Scale haze luminance down with twilight skyFade so night terrain fades into the dark sky.
    hazeColor.multiplyScalar(0.18 + 0.82 * this.skyFade.value);

    if (!this.scene.fog) {
      this.scene.fog = new THREE.Fog(hazeColor.getHex(), 160, 900);
    } else if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(hazeColor);
      // v1.3.2: pushed out so the next hill and the distant skyline read (was 180→980 m)
      // v1.5.0b: clear air reaches the far ring edge (8 km) so crests and skyline read at full distance;
      // the preset's draw distance only scales clear weather (rain / snow stay short for mood).
      // Step 297: aerial haze starts a touch closer on hazy/cloudy days while still scaling with drawDistance.
      const dd = weather === 'clear' ? this.drawDistance : 1;
      const cloudTighten = 1 - 0.25 * cloud; // ESTIMATE
      let near = weather === 'snow' ? 90 : weather === 'rain' ? 150 : 380 * dd * cloudTighten;
      let far = weather === 'snow' ? 900 : weather === 'rain' ? 1600 : 8200 * dd * cloudTighten;
      if (this.live) {
        // Step 281 (ESTIMATE mapping): live visibilityM still wins for near/far;
        // never pushed beyond the preset's own distances.
        const visFar = THREE.MathUtils.clamp(this.live.visibilityM, 150, 8200) * (1 - 0.35 * cloud);
        far = Math.min(far, visFar);
        near = Math.min(near, far * 0.2);
      }
      this.scene.fog.near = near;
      this.scene.fog.far = far;
    }

    // v1.3.2: lower ambient so photo textures keep their contrast; sun carries the scene
    this.hemi.intensity = 0.15 + 0.5 * dayFactor;
    this.hemi.color.set(dayFactor > 0.28 ? 0xb8d4ff : 0x1a2448);
    this.hemi.groundColor.set(dayFactor > 0.28 ? 0x3a4a32 : 0x0a100c);

    this.sun.intensity = Math.max(0.04, dayFactor * (weather === 'clear' ? 1.52 : 0.8));
    this.sun.color.set(dayFactor > 0.38 ? 0xfff3d8 : dayFactor > 0.18 ? 0xffb070 : 0x8899cc);
    this.sun.castShadow = !this.csm && dayFactor > 0.12;
    if (this.live) {
      // Cloud cover dims direct sun (ESTIMATE).
      this.sun.intensity *= 1 - 0.6 * cloud;
    }

    // Step 275: dim moon light, scaled by illuminated fraction, off in daylight / below horizon.
    if (this.clock) {
      const frac = moonPhase(this.clock).fraction;
      const moonUp = THREE.MathUtils.clamp(this.moonDir.y * 4, 0, 1);
      this.moon.intensity = 0.28 * frac * moonUp * night * (weather === 'clear' ? 1 : 0.4);
    } else {
      this.moon.intensity = 0;
    }
    this.ambient.intensity = 0.08 + night * 0.22 + (weather !== 'clear' ? 0.04 : 0);
    this.fill.intensity = 0.08 + 0.16 * dayFactor;

    this.rain.visible = weather === 'rain';
    this.snow.visible = weather === 'snow';
  }

  private dayFactor(): number {
    if (this.clock) {
      const sp = sunPose(this.clock, this.observerLat, this.observerLon);
      this.sunElevationRad = sp.elevationRad;
      // Same curve as the cycle: 0.5 at the horizon, 1 well up, 0 well down (≈ ±12°).
      return THREE.MathUtils.clamp(Math.sin(sp.elevationRad) * 2.4 + 0.5, 0, 1);
    }
    const t = this.timeOfDay;
    const elev = Math.sin((t - 0.25) * Math.PI * 2);
    // Cycle sun elevation estimate for star fade / sky (sunrise 0.25, noon 0.5).
    this.sunElevationRad = Math.asin(THREE.MathUtils.clamp(elev, -1, 1));
    this.sunDir.set(Math.cos((t - 0.25) * Math.PI * 2), elev, 0).normalize();
    return THREE.MathUtils.clamp(elev * 0.5 + 0.5, 0, 1);
  }

  /**
   * Step 276: drive the Preetham Sky from sun elevation so dawn / dusk / twilight / night read.
   * Coefficients are an ESTIMATE tuned for three's Sky (Preetham model,
   * "A Practical Analytic Model for Daylight", Preetham, Shirley, Smits 1999).
   */
  private updateSky(): void {
    const u = (this.pbrSky.material as THREE.ShaderMaterial).uniforms;
    const elDeg = (this.sunElevationRad * 180) / Math.PI;
    const weather = this.getEffectiveWeather();
    const cloud = this.live ? this.live.cloud : 0;
    let turbidity = 4;
    let rayleigh = 2;
    let mie = 0.005;
    if (elDeg < 8) {
      // Low sun: more haze and forward scattering → warm horizon at dawn / dusk.
      const k = THREE.MathUtils.clamp((8 - elDeg) / 10, 0, 1);
      turbidity = 4 + 6 * k;
      rayleigh = 2 + 1.2 * k;
      mie = 0.005 + 0.004 * k;
    }
    if (weather === 'rain') {
      turbidity += 6;
      mie += 0.01;
    } else if (weather === 'snow') {
      turbidity += 8;
      rayleigh *= 0.7;
      mie += 0.012;
    }
    turbidity += 8 * cloud;
    mie += 0.01 * cloud;
    u.turbidity.value = turbidity;
    u.rayleigh.value = rayleigh;
    u.mieCoefficient.value = mie;
    (u.sunPosition.value as THREE.Vector3).copy(this.sunDir);
    // Fade exposure down through twilight: full above −2°, ~0.03 by astronomical night (−18°).
    const day = THREE.MathUtils.clamp((elDeg + 18) / 16, 0, 1);
    let fade = 0.03 + 0.97 * day * day * (3 - 2 * day);
    fade *= 1 - 0.35 * cloud;
    if (weather !== 'clear') fade *= 0.8;
    this.skyFade.value = fade;
    this.maybeUpdateIbl(weather, cloud);
  }

  /**
   * Step 298: Generate a PMREM environment map from the Preetham Sky when sun elevation
   * changes by a noticeable amount (~4.5° ESTIMATE, a few updates per day-cycle or on clock jumps)
   * or weather/cloud shifts. Leaves the existing Poly Haven HDRI in place if PMREM fails.
   */
  private maybeUpdateIbl(weather: WeatherPreset, cloud: number): void {
    if (!this.renderer) return;
    const cloudBucket = Math.round(cloud * 4);
    const key = weather + ':' + cloudBucket;
    const elevDelta = Math.abs(this.sunElevationRad - this.lastIblElev);
    // ESTIMATE: ~0.08 rad (~4.6 deg) gives ~10-15 updates across a day cycle without per-frame cost.
    if (Number.isFinite(this.lastIblElev) && elevDelta < 0.08 && key === this.lastIblKey) return;

    try {
      if (!this.iblPmrem) {
        this.iblPmrem = new THREE.PMREMGenerator(this.renderer);
        this.iblPmrem.compileCubemapShader();
      }
      if (!this.iblScene || !this.iblSky) {
        this.iblScene = new THREE.Scene();
        this.iblSky = new Sky();
        this.iblSky.scale.setScalar(100);
        const mat = this.iblSky.material as THREE.ShaderMaterial;
        mat.uniforms.uSkyFade = this.iblSkyFade;
        mat.fragmentShader = mat.fragmentShader
          .replace('uniform float mieDirectionalG;', 'uniform float mieDirectionalG;\nuniform float uSkyFade;')
          .replace('gl_FragColor = vec4( retColor, 1.0 );', 'gl_FragColor = vec4( retColor * uSkyFade, 1.0 );');
        mat.needsUpdate = true;
        this.iblScene.add(this.iblSky);
      }
      const srcU = (this.pbrSky.material as THREE.ShaderMaterial).uniforms;
      const dstU = (this.iblSky.material as THREE.ShaderMaterial).uniforms;
      dstU.turbidity.value = srcU.turbidity.value;
      dstU.rayleigh.value = srcU.rayleigh.value;
      dstU.mieCoefficient.value = srcU.mieCoefficient.value;
      dstU.mieDirectionalG.value = srcU.mieDirectionalG.value;
      (dstU.sunPosition.value as THREE.Vector3).copy(srcU.sunPosition.value as THREE.Vector3);
      // Night dims IBL while keeping a small floor (0.14 ESTIMATE) so car paint still has something to reflect.
      this.iblSkyFade.value = Math.max(0.14, this.skyFade.value);

      const nextTarget = this.iblPmrem.fromScene(this.iblScene, 0.04);
      this.scene.environment = nextTarget.texture;
      this.iblTarget?.dispose();
      this.iblTarget = nextTarget;
      this.lastIblElev = this.sunElevationRad;
      this.lastIblKey = key;
    } catch {
      // Leave the existing HDRI in place if PMREM fails.
    }
  }

  private updateParticles(dt: number, x: number, z: number, groundY: number): void {
    if (this.rain.visible) {
      const pos = this.rain.geometry.getAttribute('position') as THREE.BufferAttribute;
      this.rain.position.set(x, groundY, z);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        let y = pos.getY(i) - this.rainVel[i] * dt;
        if (y < 0) {
          y = 25 + Math.random() * 20;
          pos.setX(i, (Math.random() - 0.5) * 60);
          pos.setZ(i, (Math.random() - 0.5) * 60);
        }
        pos.setY(i, y);
        pos.setX(i, pos.getX(i) + dt * 2);
      }
      pos.needsUpdate = true;
    }

    if (this.snow.visible) {
      const pos = this.snow.geometry.getAttribute('position') as THREE.BufferAttribute;
      this.snow.position.set(x, groundY, z);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        let y = pos.getY(i) - this.snowVel[i] * dt;
        const wobble = Math.sin(y * 0.4 + i) * 3 * dt;
        if (y < 0) {
          y = 20 + Math.random() * 18;
          pos.setX(i, (Math.random() - 0.5) * 70);
          pos.setZ(i, (Math.random() - 0.5) * 70);
        }
        pos.setY(i, y);
        pos.setX(i, pos.getX(i) + wobble);
      }
      pos.needsUpdate = true;
    }
  }

  getOwnedObjects(): THREE.Object3D[] {
    return [
      this.hemi,
      this.sun,
      this.sun.target,
      this.moon,
      this.moon.target,
      this.ambient,
      this.fill,
      this.sky,
      this.pbrSky,
      this.stars.points,
      this.rain,
      this.snow,
      ...(this.csm ? this.csm.getOwnedObjects() : []),
    ];
  }

  dispose(): void {
    this.rain.geometry.dispose();
    (this.rain.material as THREE.Material).dispose();
    this.snow.geometry.dispose();
    (this.snow.material as THREE.Material).dispose();
    this.sky.geometry.dispose();
    this.skyMat.dispose();
    this.pbrSky.geometry.dispose();
    (this.pbrSky.material as THREE.Material).dispose();
    this.stars.dispose();
    this.csm?.dispose();
    this.csm = null;
    this.iblTarget?.dispose();
    this.iblTarget = null;
    if (this.iblSky) {
      this.iblSky.geometry.dispose();
      (this.iblSky.material as THREE.Material).dispose();
      this.iblSky = null;
    }
    this.iblPmrem?.dispose();
    this.iblPmrem = null;
  }
}
