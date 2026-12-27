import * as THREE from 'three';
import { ChaseCamera } from './camera/ChaseCamera';
import { getCityById, nearestPlace } from './cities';
import { Input } from './input/Input';
import { TileManager, type TileSwapInfo } from './map/TileManager';
import { HUD } from './ui/HUD';
import { Minimap } from './ui/Minimap';
import { TelemetryPlus } from './ui/TelemetryPlus';
import { loadAssistPrefs, saveAssistPrefs, type AssistPrefs } from './ui/assistPrefs';
import { createVehicle } from './vehicles/VehicleFactory';
import { EngineSound } from './vehicles/EngineSound';
import { Vehicle } from './vehicles/Vehicle';
import type { VehicleId } from './vehicles/Vehicle';
import type { DriverInput } from './input/Input';
import type { TransmissionMode } from './vehicles/Transmission';
import type { CarBuild } from './tuning/CarBuild';
import { stockBuild } from './tuning/CarBuild';
import { piBadge, ratePi } from './tuning/piRating';
import { loadSettings, saveSettings } from './save/settings';
import { Environment, WEATHER_LABELS } from './weather/Environment';
import { fetchLiveWeather } from './weather/LiveWeather';
import { PostFX } from './visuals/PostFX';
import { FpsLog } from './visuals/FpsLog';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { QUALITY, loadQualityLevel, saveQualityLevel, type QualityLevel, type QualitySettings } from './visuals/Quality';
import { TextureLibrary } from './visuals/TextureLibrary';
import { Splash } from './visuals/Splash';
import { routeProgress, clearRoute, nav, setRoute } from './nav/route';
import { handleToggleKeys, handlePanelKeys, handleSimSpeedKeys, handleSlewKeys, updateNavHud, updateDrivePanel, updateHints, updateTelemetryAndMinimap } from './gameFrame';
import { DrivePanel } from './ui/DrivePanel';
import { NavScreen } from './ui/NavScreen';
import { AutoDriver, AP_PROFILES, limitKmh } from './nav/autopilot';
import { planRoute, toggleAutopilot, cycleAutopilotProfile, saveLastDrive, placeNameAt } from './gameNav';
import { updateEnergy, energyIsEmpty, emptyStopInput } from './gameEnergy';
import { signalState } from './map/TrafficControls';
import { EventRun } from './career/events';
import { finishEvent } from './career/career';

/** v1.3.4: seconds in water before the car is put back on the last dry road point. */
const WATER_RESET_S = 2.2;
/** Car "radius" for building push-out (m). */
const CAR_COLLIDE_R = 1.3;
/** v1.7 floating origin: when the car is stopped this far (m) from the map origin, the world is rebuilt around it. */
const RECENTRE_M = 5000;

/** v1.7: shown once, on the HUD status line, during the first drive. */
const FIRST_DRIVE_HINTS: { at: number; text: string }[] = [
  { at: 3, text: 'Hint: W/S throttle and brake, A/D steer, Space handbrake' },
  { at: 12, text: 'Hint: C changes camera, F2 opens Telemetry+ (press again for page 2)' },
  { at: 22, text: 'Hint: M opens the map, I turns aerial imagery on or off' },
  { at: 32, text: 'Hint: R weather, T time of day, Esc pause and Options' },
  { at: 42, text: 'Hint: Tab opens the Drive panel: set a destination there, then O for autopilot' }
];

export interface GameStartOptions {
  vehicle: VehicleId;
  cityId: string;
  transmission?: TransmissionMode;
  quality?: QualityLevel;
  /** v1.4.0: ABS / TCS / stability switches (defaults: last saved, else all on). */
  assists?: AssistPrefs;
  /** v1.5.0b: tyre/parts/setup build for the active driver garage car. */
  build?: CarBuild;
  /** v1.6.0: start mode (city = normal spawn, home = spawn at last saved home, slew = start in slew mode). */
  startMode?: 'city' | 'home' | 'slew';
  /** v1.7: start here instead of the city centre (Continue, world recentre); wins over ?spawn=. */
  at?: { lat: number; lon: number; headingDeg?: number };
  /** v1.7: destination typed on the start menu; routed once the map is up. */
  destQuery?: string;
  /** v1.7: career event id; the run is timed and paid out. */
  careerEvent?: string;
}

export class Game {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  chase: ChaseCamera;
  input = new Input();
  hud: HUD;
  minimap: Minimap;
  telemetryPlus: TelemetryPlus;
  drivePanel: DrivePanel;
  navScreen: NavScreen;
  panelAcc = 0;
  env: Environment;
  private loadingEl: HTMLElement;
  private vehicle: Vehicle | null = null;
  private tiles: TileManager | null = null;
  private engineSound = new EngineSound();
  private running = false;
  private paused = false;
  private lastT = 0;
  private cityName = '';
  private region = '';
  private raf = 0;
  private post: PostFX;
  private pmrem: THREE.PMREMGenerator;
  lastGroundY = 0;
  private hintT = -1;
  private eventRun: EventRun | null = null;
  aerialAutoDone = false;
  /** v1.3.4 water stop: time in water, last dry on-road pose, splash. */
  private waterTime = 0;
  private lastDry: { x: number; z: number; y: number; heading: number } | null = null;
  private lastDryAcc = 0;
  /** v1.4.1 P2-11: last finite pose (every frame) and the spawn point, for NaN recovery. */
  private lastGood: { x: number; z: number; y: number; heading: number } | null = null;
  private spawnPose: { x: number; z: number; y: number; heading: number } | null = null;
  private splash = new Splash();
  private quality: QualitySettings;
  readonly textures: TextureLibrary;
  private fpsFrames = 0;
  private fpsAcc = 0;
  private fps = 0;
  private fpsLog = new FpsLog(20);
  offRouteFor = 0;
  lastRerouteAt = 0;
  signStreet = '';
  candStreet = '';
  candFor = 0;
  hintAcc = 0;
  autopilotOn = false;
  slewOn = false;
  slewRateIdx = 2;
  simSpeed = 1;
  lastDriveAcc = 0;
  private lastOpts: GameStartOptions | null = null;
  private recentring = false;
  // Steps 279 + 305: Options clock / live weather state
  private clockMode: string | null = null;
  private clockSetMinutes = -1;
  private clockRealAcc = 0;
  private liveAcc = 0;
  private liveFetching = false;
  private liveGen = 0;
  private stopDoneId = -1;
  private stopWaitS = 0;
  autoDriver = new AutoDriver();
  constructor(parent: HTMLElement) {
    this.slewRateIdx = Math.min(Math.max(0, this.slewRateIdx), SLEW_RATES.length - 1);
    this.quality = QUALITY[loadQualityLevel()];
    // SMAA in PostFX does the anti-aliasing (the composer renders off-screen)
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.quality.pixelRatioCap));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.classList.add('game-canvas');
    parent.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x87b5e5);
    this.scene.fog = new THREE.Fog(0x87b5e5, 450, 8200);

    // v1.3.2: far plane covers the ±8 km far terrain ring (near 0.4 keeps depth precision OK)
    this.camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.4, 12000);
    this.chase = new ChaseCamera(this.camera);

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.scene.environment = this.pmrem.fromScene(room, 0.04).texture;
    this.scene.environmentIntensity = 0.48;
    room.dispose();
    this.loadSkyHdri();

    this.env = new Environment(this.scene, this.renderer, this.camera);
    this.post = new PostFX(this.renderer, this.scene, this.camera);
    this.textures = new TextureLibrary(this.quality);
    // Start fetching the CC0 photo textures while the menu is up
    void this.textures.load();
    this.applyQuality(this.quality);

    this.hud = new HUD(parent);
    this.minimap = new Minimap(parent);
    this.minimap.setVisible(false);
    // Step 268: expanded-map click -> city/town name (Overpass reverse lookup, gazetteer fallback)
    this.minimap.onPick = (x, z) => {
      const tiles = this.tiles;
      if (!tiles) return;
      const ll = tiles.origin.toLatLon(x, z);
      void placeNameAt(ll.lat, ll.lon).then((name) => {
        this.hud.setStatus(name ? 'Map: ' + name : 'Map: ' + ll.lat.toFixed(3) + ', ' + ll.lon.toFixed(3));
      });
    };
    this.hud.setEnvHandlers(
      () => this.cycleWeather(),
      () => this.cycleTime(),
    );
    this.hud.setAssistHandler((a) => this.applyAssists(a));
    this.hud.onOpenPanel = () => this.drivePanel.toggle();
    this.telemetryPlus = new TelemetryPlus(parent);
    this.drivePanel = new DrivePanel(parent, {
      planRoute: (q) => void this.planRoute(q),
      clearRoute: () => {
        clearRoute();
        this.hud.clearGuidance();
        this.autopilotOn = false;
        this.hud.setStatus('Route cleared');
      },
      toggleAutopilot: () => this.toggleAutopilot(),
      cycleProfile: () => this.cycleAutopilotProfile(),
      setMinimapSize: (px) => this.minimap.setSize(px),
      simSpeed: (dir) => {
        this.simSpeed = dir > 0 ? Math.min(this.simSpeed * 2, 16) : Math.max(this.simSpeed / 2, 1);
        this.hud.setStatus('Sim speed ' + this.simSpeed + '×');
      },
    }, this.minimap.getSize());

    this.navScreen = new NavScreen(parent, {
      onCrossingChange: () => {
        if (nav.active && this.lastOpts?.destQuery) {
          void this.planRoute(this.lastOpts.destQuery);
        }
      },
    });
    this.loadingEl = document.createElement('div');
    this.loadingEl.id = 'loading-overlay';
    this.loadingEl.innerHTML = `<div class="spinner"></div><div id="loading-text">Loading OpenStreetMap roads…</div>`;
    parent.appendChild(this.loadingEl);

    window.addEventListener('resize', this.onResize);
  }

  /** Cheap Poly Haven sky (CC0) as image-based lighting; RoomEnvironment until it arrives. */
  private loadSkyHdri(): void {
    const base = (import.meta.env?.BASE_URL as string | undefined) ?? './';
    new HDRLoader().load(
      `${base.endsWith('/') ? base : base + '/'}hdri/sky_512.hdr`,
      (tex) => {
        tex.mapping = THREE.EquirectangularReflectionMapping;
        const env = this.pmrem.fromEquirectangular(tex).texture;
        const old = this.scene.environment;
        this.scene.environment = env;
        old?.dispose();
        tex.dispose();
      },
      undefined,
      (err) => console.warn('Sky HDRI unavailable — keeping RoomEnvironment', err),
    );
  }

  /** v1.4.0 M9: assist switches from the start menu or the HUD panel (F1); remembered. */
  applyAssists(a: AssistPrefs): void {
    saveAssistPrefs(a);
    this.vehicle?.setAssistsEnabled(a);
    this.hud.setAssistSwitches(a);
  }

  getQuality(): QualitySettings {
    return this.quality;
  }

  /** Pixel ratio, shadow map, bloom and texture sizes; near-ring resolution applies on next start. */
  applyQuality(q: QualitySettings): void {
    this.quality = q;
    const pr = Math.min(window.devicePixelRatio, q.pixelRatioCap);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.post.setSize(window.innerWidth, window.innerHeight, pr);
    this.post.setBloomEnabled(q.bloom);
    // Step 295: enable SSAO and cascaded shadows from the quality preset.
    this.post.setSSAOEnabled(q.ssao);
    this.env.setShadowMapSize(q.shadowMapSize);
    this.env.setCascades(q.csmCascades);
    this.env.setDrawDistance(q.drawDistance);
    // Step 296: AgX tone mapping on High/Ultra when available; keep ACES on Low/Medium (sRGB unchanged).
    const useAgX = (q.level === 'high' || q.level === 'ultra') && 'AgXToneMapping' in THREE;
    this.renderer.toneMapping = useAgX ? THREE.AgXToneMapping : THREE.ACESFilmicToneMapping;
    // ESTIMATE: slight exposure trim for AgX so midday highlights keep contrast.
    this.renderer.toneMappingExposure = useAgX ? 1.04 : 1.08;
    this.textures?.setQuality(q);
  }

  async start(opts: GameStartOptions): Promise<void> {
    this.lastOpts = opts;
    this.stopLoop();
    this.clearWorld();
    clearRoute();
    if (opts.quality && opts.quality !== this.quality.level) {
      saveQualityLevel(opts.quality);
      this.applyQuality(QUALITY[opts.quality]);
    }
    const trans: TransmissionMode = opts.transmission ?? 'auto';
    this.engineSound.start(opts.vehicle);

    const city = { ...getCityById(opts.cityId) };
    // QA: ?spawn=lat,lon[,headingDeg] overrides the city spawn point (play-tests, hill checks)
    const spawn = wantsSpawnOverride();
    if (spawn) {
      city.lat = spawn.lat;
      city.lon = spawn.lon;
      if (spawn.heading !== undefined) city.headingDeg = spawn.heading;
      // v1.3.6: HUD names the nearest place (gazetteer of municipalities,
      // several anchors per big one) — 1.3.5 said "Toronto" at Hamilton
      const near = nearestPlace(spawn.lat, spawn.lon);
      if (near) {
        city.name = near.name;
        city.region = near.region;
      } else {
        city.name = 'Custom spawn';
        city.region = `${spawn.lat.toFixed(3)}, ${spawn.lon.toFixed(3)}`;
      }
    }
    const at: { lat: number; lon: number; headingDeg?: number } | undefined = opts.at ?? (opts.startMode === 'home' ? loadSettings().home : undefined);
    if (at && Number.isFinite(at.lat) && Number.isFinite(at.lon)) {
      city.lat = at.lat;
      city.lon = at.lon;
      if (at.headingDeg !== undefined && Number.isFinite(at.headingDeg)) city.headingDeg = at.headingDeg;
      const near = nearestPlace(at.lat, at.lon);
      city.name = near ? near.name : 'Home';
      city.region = near ? near.region : at.lat.toFixed(3) + ', ' + at.lon.toFixed(3);
    }
    this.cityName = city.name;
    this.region = city.region;

    this.loadingEl.classList.add('visible');
    const loadingText = this.loadingEl.querySelector('#loading-text')!;
    loadingText.textContent = `Loading ${city.name}: OSM roads + Terrarium elevation…`;

    this.tiles = new TileManager(this.scene, city.lat, city.lon, this.textures, this.quality);
    this.eventRun = opts.careerEvent ? new EventRun(opts.careerEvent) : null;
    this.aerialAutoDone = false;
    this.hintT = loadSettings().firstDriveHintsDone ? -1 : 0;
    this.tiles.setWeatherSurface(this.env.weather);
    // Steps 279 + 305: observer at the map origin (re-run on recentre/restart), clock + live weather from settings
    this.env.setObserver(city.lat, city.lon);
    this.applyClockSettings(0, true);
    this.liveAcc = 0;
    this.liveGen++;
    this.liveFetching = false;
    this.pollLiveWeather(0, true);
    if (wantsForcedFallback()) {
      this.tiles.setForceOffline(true);
      loadingText.textContent = 'Forced offline roads (?fallback=1)…';
    }
    this.tiles.setStatusListener((info) => {
      loadingText.textContent = info.message;
      this.hud.setStatus(info.message);
    });
    this.chase.setGroundSampler((x, z) => this.tiles!.getHeight(x, z));
    this.chase.setBlocker((x, z) => this.tiles?.insideBuilding(x, z) ?? false);
    this.chase.reset();
    this.tiles.setTileSwapListener((info) => this.onTileSwap(info));

    this.vehicle = createVehicle(opts.vehicle, trans, opts.build ?? stockBuild());
    this.scene.add(this.vehicle.mesh);
    this.engineSound.setVehicle(opts.vehicle);
    this.applyAssists(opts.assists ?? loadAssistPrefs());

    try {
      await this.tiles.warmStart();
    } catch (err) {
      console.error(err);
      this.hud.setStatus('Map load issue — offline / partial tiles');
    }

    // cities.ts headings are compass bearings (0 = north, clockwise)
    const heading0 = Vehicle.compassToYaw((city.headingDeg * Math.PI) / 180);
    // City starts pick a clean lane spot aligned with the road, away from
    // junction poles and buildings. Continue / Home / ?spawn= keep the exact spot.
    const cleanStart = !spawn && !(at && Number.isFinite(at.lat) && Number.isFinite(at.lon));
    let snap: { x: number; z: number; y: number } | null;
    let heading = heading0;
    if (cleanStart) {
      const clean = this.tiles.findCleanSpawn(0, 0, heading0);
      snap = clean;
      if (clean) heading = clean.heading;
    } else {
      snap = this.tiles.findNearestRoadPoint(0, 0);
    }
    if (snap && Number.isFinite(snap.x) && Number.isFinite(snap.z) && Number.isFinite(snap.y)) {
      this.vehicle.setPose(snap.x, snap.z, heading);
      this.vehicle.position.y = snap.y;
      this.vehicle.mesh.position.y = snap.y;
      this.lastGroundY = snap.y;
      this.lastDry = { x: snap.x, z: snap.z, y: snap.y, heading };
      this.spawnPose = { ...this.lastDry };
    } else {
      let y = this.tiles.getHeight(0, 0);
      if (!Number.isFinite(y)) y = 0;
      this.vehicle.setPose(0, 0, heading);
      this.vehicle.position.y = y;
      this.vehicle.mesh.position.y = y;
      this.lastGroundY = y;
    }

    this.hud.setVehicleName(this.vehicle.spec.name);
    this.hud.setPiBadge(piBadge(ratePi(this.vehicle.phys)));
    this.hud.setPlace(this.cityName, this.region);
    this.hud.setCameraMode('chase');
    this.hud.setWeather(this.env.weather);
    this.hud.setTime(this.env.getTimeLabel(), this.env.timePaused, this.env.getDayLengthMinutes());
    this.hud.setAutopilot(false, AP_PROFILES[this.autoDriver.profile].label);
    // v1.7: route the start-menu destination once the map is up
    if (opts.destQuery) void this.planRoute(opts.destQuery);
    // v1.3.5 P2-3: compile the world's shaders behind the loading screen
    // (parallel where KHR_parallel_shader_compile exists) instead of in the
    // first frames — that was a ~0.4 s hitch right after spawn.
    try {
      // compile for the composer's off-screen target (no in-shader tone
      // mapping) — the variant the game actually renders with
      const prevRT = this.renderer.getRenderTarget();
      this.renderer.setRenderTarget(this.post.composer.renderTarget1);
      const compiling = this.renderer.compileAsync(this.scene, this.camera);
      this.renderer.setRenderTarget(prevRT);
      await Promise.race([compiling, new Promise<void>((r) => setTimeout(r, 3_000))]);
    } catch {
      /* first frame will compile instead */
    }

    this.hud.show();
    this.minimap.setVisible(true);
    this.navScreen.setVisible(true);
    this.loadingEl.classList.remove('visible');

    this.waterTime = 0;
    this.running = true;
    this.fpsLog.start();
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.frame);

    // v1.6.0: start in slew mode if requested
    if (opts.startMode === 'slew') {
      this.slewOn = true;
      this.hud.setStatus('SLEW — move to your start spot, press Y to drop onto the road');
    }
  }

  /** v1.7 playtest: geocode near the car, route with TomTom, show it on the HUD and minimap. */
  private async planRoute(query: string): Promise<void> {
    return planRoute({
      vehicle: this.vehicle,
      tiles: this.tiles,
      hud: this.hud,
      minimap: this.minimap,
      drivePanel: this.drivePanel,
      autoDriver: this.autoDriver,
      autopilotOn: this.autopilotOn,
      slewOn: this.slewOn,
      planRoute: (q) => this.planRoute(q),
      toggleAutopilot: () => this.toggleAutopilot(),
      cycleAutopilotProfile: () => this.cycleAutopilotProfile(),
      saveLastDrive: () => this.saveLastDrive(),
    }, query);
  }

  /**
   * v1.3.4 P1: water stops the car. In water: near-zero grip (TileManager),
   * strong drag, a splash on entry, then after WATER_RESET_S it is put back on
   * the last dry road point it drove over (or the nearest road).
   */
  private updateWater(dt: number, surfaceKind: string, roadFactor: number): void {
    const v = this.vehicle!;
    const tiles = this.tiles!;
    if (this.splash.points.parent !== this.scene) this.scene.add(this.splash.points);
    this.splash.update(dt);
    if (surfaceKind === 'water') {
      if (this.waterTime === 0) {
        const sea = tiles.getSeaLevel();
        const y = sea > -1e5 && Math.abs(sea - v.position.y) < 3 ? sea : v.position.y + 0.4;
        this.splash.trigger(v.position.x, y, v.position.z, v.speed, Math.sin(v.heading), Math.cos(v.heading));
        this.hud.setStatus('Water! The car will be reset to the road…');
      }
      this.waterTime += dt;
      v.applyWaterDrag(dt);
      if (this.waterTime >= WATER_RESET_S) this.resetToDry();
      return;
    }
    this.waterTime = 0;
    this.lastDryAcc += dt;
    if (roadFactor > 0.5 && this.lastDryAcc > 0.4) {
      this.lastDryAcc = 0;
      // only real ground roads (not decks/tunnels) that are not themselves wet
      const p = tiles.findNearestRoadPoint(v.position.x, v.position.z);
      if (p && Math.hypot(p.x - v.position.x, p.z - v.position.z) < 4 && !tiles.waterInfo(p.x, p.z)) {
        this.lastDry = { x: p.x, z: p.z, y: p.y, heading: v.heading };
      }
    }
  }

  /**
   * v1.3.6 P1: a tile's offline roads were just replaced by OSM. The car must
   * not end up under the new surface, in water or inside a new building: lift
   * it onto the surface, or (stopped / wet / boxed in) put it on the nearest
   * road. The last dry point may have been on a removed grid road.
   */
  private onTileSwap(info: TileSwapInfo): void {
    const v = this.vehicle;
    const tiles = this.tiles;
    if (!v || !tiles) return;
    const m = 40;
    const { x, z } = v.position;
    if (x < info.minX - m || x > info.maxX + m || z < info.minZ - m || z > info.maxZ + m) return;
    this.lastDry = null;
    const s = tiles.sampleSurface(x, z, v.position.y);
    const boxed = tiles.pushOutOfBuildings(x, z, CAR_COLLIDE_R, s.roadFactor > 0.5, v.position.y);
    const p = tiles.findNearestRoadPoint(x, z);
    const slow = Math.abs(v.speed) < 4;
    if (p && (s.kind === 'water' || boxed || (slow && s.roadFactor <= 0.5))) {
      v.setPose(p.x, p.z, v.heading);
      v.position.y = p.y;
      v.vy = 0;
      v.mesh.position.y = p.y;
      this.lastGroundY = p.y;
      this.lastDry = { x: p.x, z: p.z, y: p.y, heading: v.heading };
      this.waterTime = 0;
      this.chase.reset();
      this.hud.setStatus('OSM roads streamed in — car placed on the nearest road');
      return;
    }
    if (!(v.position.y >= s.height - 0.02)) {
      v.position.y = s.height;
      v.vy = 0;
      v.mesh.position.y = s.height;
    }
    this.lastGroundY = s.height;
    this.hud.setStatus('OSM roads streamed in');
  }

  /**
   * v1.4.1 P2-11: the pose went non-finite. Put the car back where it was — the last dry road point,
   * else the road nearest the last finite position, else that position, else the spawn — never the
   * map origin (which may be far away, in water or inside a building).
   */
  private recoverInvalidState(): void {
    const v = this.vehicle!;
    const tiles = this.tiles!;
    let d = this.lastDry;
    if (!d && this.lastGood) {
      const p = tiles.findNearestRoadPoint(this.lastGood.x, this.lastGood.z);
      d = p ? { x: p.x, z: p.z, y: p.y, heading: this.lastGood.heading } : this.lastGood;
    }
    if (!d) d = this.spawnPose;
    if (!d) {
      const p = tiles.findNearestRoadPoint(0, 0);
      d = p ? { x: p.x, z: p.z, y: p.y, heading: 0 } : { x: 0, z: 0, y: tiles.getHeight(0, 0) || 0, heading: 0 };
    }
    const heading = Number.isFinite(d.heading) ? d.heading : 0;
    v.setPose(d.x, d.z, heading);
    v.position.y = d.y;
    v.vy = 0;
    v.mesh.position.set(d.x, d.y, d.z);
    this.lastGroundY = d.y;
    this.chase.reset();
    this.hud.setStatus('Recovered from invalid vehicle state — back on the road');
  }

  private resetToDry(): void {
    const v = this.vehicle!;
    const tiles = this.tiles!;
    let d = this.lastDry;
    if (!d) {
      const p = tiles.findNearestRoadPoint(v.position.x, v.position.z);
      if (p) d = { x: p.x, z: p.z, y: p.y, heading: v.heading };
    }
    if (!d) return;
    v.setPose(d.x, d.z, d.heading);
    v.position.y = d.y;
    v.vy = 0;
    v.mesh.position.y = d.y;
    this.lastGroundY = d.y;
    this.waterTime = 0;
    this.chase.reset();
    this.hud.setStatus('Reset to the last dry road point');
  }

  /** v1.7: O key and the Drive panel. */
  toggleAutopilot(): void {
    toggleAutopilot({
      vehicle: this.vehicle,
      tiles: this.tiles,
      hud: this.hud,
      minimap: this.minimap,
      drivePanel: this.drivePanel,
      autoDriver: this.autoDriver,
      autopilotOn: this.autopilotOn,
      slewOn: this.slewOn,
      planRoute: (q) => this.planRoute(q),
      toggleAutopilot: () => this.toggleAutopilot(),
      cycleAutopilotProfile: () => this.cycleAutopilotProfile(),
      saveLastDrive: () => this.saveLastDrive(),
    });
  }
  /** v1.7: K key and the Drive panel. */
  cycleAutopilotProfile(): void {
    cycleAutopilotProfile({
      vehicle: this.vehicle,
      tiles: this.tiles,
      hud: this.hud,
      minimap: this.minimap,
      drivePanel: this.drivePanel,
      autoDriver: this.autoDriver,
      autopilotOn: this.autopilotOn,
      slewOn: this.slewOn,
      planRoute: (q) => this.planRoute(q),
      toggleAutopilot: () => this.toggleAutopilot(),
      cycleAutopilotProfile: () => this.cycleAutopilotProfile(),
      saveLastDrive: () => this.saveLastDrive(),
    });
  }

  /** v1.7 floating origin: restart the world centred on the stopped car (same car, pose and route), so float precision stays good on long drives. */
  private async recentreWorld(): Promise<void> {
    const v = this.vehicle;
    const tiles = this.tiles;
    const opts = this.lastOpts;
    if (!v || !tiles || !opts || this.recentring) return;
    this.recentring = true;
    try {
      const here = tiles.origin.toLatLon(v.position.x, v.position.z);
      const headingDeg = (v.getCompassHeading() * 180) / Math.PI;
      const from = nav.lastIndex;
      const route = nav.active ? { pts: nav.points.slice(from).map((p) => tiles.origin.toLatLon(p.x, p.z)), ins: nav.instructions.filter((i) => i.pointIndex >= from).map((i) => ({ pointIndex: i.pointIndex - from, message: i.message })), label: nav.destLabel, } : null;
      this.hud.setStatus('Recentring the map…');
      await this.start({ ...opts, startMode: 'city', destQuery: undefined, at: { lat: here.lat, lon: here.lon, headingDeg } });
      const t2 = this.tiles;
      if (route && t2) {
        setRoute(
          route.pts.map((p) => {
            const l = t2.origin.toLocal(p.lat, p.lon);
            return { x: l.x, z: l.z };
          }),
          route.ins,
          route.label,
        );
      }
      this.hud.setStatus('Map recentred');
    } finally {
      this.recentring = false;
    }
  }

  /** v1.7: remember where the car is, for Continue on the start menu. */
  saveLastDrive(): void {
    saveLastDrive({
      vehicle: this.vehicle,
      tiles: this.tiles,
      hud: this.hud,
      minimap: this.minimap,
      drivePanel: this.drivePanel,
      autoDriver: this.autoDriver,
      autopilotOn: this.autopilotOn,
      slewOn: this.slewOn,
      planRoute: (q) => this.planRoute(q),
      toggleAutopilot: () => this.toggleAutopilot(),
      cycleAutopilotProfile: () => this.cycleAutopilotProfile(),
      saveLastDrive: () => this.saveLastDrive(),
    });
  }

  cycleWeather(): void {
    const w = this.env.cycleWeather();
    this.tiles?.setWeatherSurface(w);
    this.hud.setWeather(w);
    this.hud.setStatus(
      `Weather: ${WEATHER_LABELS[w]} — base grip ${Math.round(this.env.getGripMultiplier() * 100)}% (surface modulates)`,
    );
  }

  cycleTime(): void {
    this.env.cycleTimePreset();
    this.hud.setTime(this.env.getTimeLabel(), this.env.timePaused, this.env.getDayLengthMinutes());
  }

  private clearWorld(): void {
    this.chase.setGroundSampler(null);
    this.chase.setBlocker(null);
    this.minimap.setVisible(false);
    if (this.vehicle) {
      this.scene.remove(this.vehicle.mesh);
      this.vehicle = null;
    }
    if (this.tiles) {
      const keep = new Set<THREE.Object3D>(this.env.getOwnedObjects());
      this.tiles.dispose();
      this.tiles = null;
      for (const child of [...this.scene.children]) {
        if (!keep.has(child)) {
          this.scene.remove(child);
          child.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
              obj.geometry.dispose();
            }
            if (obj instanceof THREE.Points) {
              obj.geometry.dispose();
            }
          });
        }
      }
    }
  }

  private frame = (t: number): void => {
    if (!this.running || !this.vehicle || !this.tiles) return;
    const rawDt = Math.max(0, (t - this.lastT) / 1000);
    // v1.4.1 P2-6: a slow frame (down to 4 fps) still advances real time; physics stays at fixed
    // 120 Hz substeps inside Vehicle.update. Longer stalls (tab switch, GC) are dropped.
    const dt = Math.min(0.25, rawDt);
    this.lastT = t;
    this.fpsFrames++;
    this.fpsAcc += rawDt;
    if (this.fpsAcc >= 0.5) {
      this.fps = this.fpsFrames / this.fpsAcc;
      this.fpsFrames = 0;
      this.fpsAcc = 0;
      this.hud.setFps(this.fps, this.quality.label);
    }
    this.fpsLog.record(
      rawDt,
      this.fps,
      this.quality,
      window.innerWidth,
      window.innerHeight,
      this.renderer.getPixelRatio(),
    );

    this.input.poll(); // v1.4.0: gamepad (analog steer / pedals) once per frame
    if (this.input.consumePause()) {
      this.onPauseRequest?.();
    }
    if (this.paused) {
      this.raf = requestAnimationFrame(this.frame);
      return;
    }
    handleToggleKeys(this, this.tiles);
    if (this.hintT >= 0) {
      const prev = this.hintT;
      this.hintT += dt;
      const h = FIRST_DRIVE_HINTS.find((x) => x.at > prev && x.at <= this.hintT);
      if (h) this.hud.setStatus(h.text);
      if (this.hintT > 55) {
        this.hintT = -1;
        saveSettings({ firstDriveHintsDone: true });
      }
    }
    handlePanelKeys(this);
    this.tiles.controls.update(performance.now() / 1000);
    handleSimSpeedKeys(this);
    handleSlewKeys(this, this.vehicle, this.tiles);

    // Cap sim speed when many tiles are still loading
    if (this.simSpeed > 2 && this.tiles.pendingTiles() > 6) {
      this.simSpeed = 2;
      this.hud.setStatus('Sim speed capped at 2× — map still loading');
    }

    const v = this.vehicle;
    const ctl = this.tiles.controls.nextOnRoute(nav.points, nav.lastIndex, v.position.x, v.position.z, 80);
    this.autoDriver.stopDistM = Infinity;
    this.autoDriver.capKmh = Infinity;
    if (ctl) {
      if (ctl.c.kind === 'signals') {
        const st = signalState(ctl.c.x, ctl.c.z, v.getCompassHeading(), performance.now() / 1000);
        if (st === 'red' || (st === 'amber' && ctl.distM > 15)) this.autoDriver.stopDistM = ctl.distM;
      } else if (ctl.c.kind === 'stop' && ctl.c.id !== this.stopDoneId) {
        this.autoDriver.stopDistM = ctl.distM;
        if (ctl.distM < 10 && v.speed < 0.3) {
          this.stopWaitS += dt;
          if (this.stopWaitS > 2) {
            this.stopDoneId = ctl.c.id;
            this.stopWaitS = 0;
          }
        }
      } else if (ctl.c.kind === 'give_way' && ctl.distM < 40) {
        this.autoDriver.capKmh = 20;
      }
    }
    const surface = this.tiles.sampleSurface(v.position.x, v.position.z, v.position.y);
    // v1.3.2: ground under the four wheels → body pitch/roll + gravity along the grade
    const contact = this.sampleWheelContacts(v, surface.height, dt);
    let h = contact.bodyY;
    if (!Number.isFinite(h)) h = 0;
    if (this.autopilotOn) {
      const i = this.input;
      if (i.forward || i.back || i.left || i.right || i.brake || Math.abs(i.steer) > 0.15 || i.throttle > 0.1 || i.brakeAxis > 0.1) {
        this.autopilotOn = false;
        this.hud.setStatus('Driver takeover: autopilot off');
      } else if (nav.active) {
        const hit = this.tiles.roadIndex.nearest(v.position.x, v.position.z, 12);
        const limit = hit ? limitKmh(hit.line.highway, hit.line.spec?.maxKmh) : 50;
        const remaining = nav.cum[nav.cum.length - 1] - nav.cum[nav.lastIndex];
        this.autoDriver.drive(v.position.x, v.position.z, v.getCompassHeading(), v.speed, nav.points, nav.lastIndex, limit, remaining);
      } else {
        this.autopilotOn = false;
        this.hud.setStatus('Route ended: autopilot off');
      }
    }
    if (!this.slewOn) {
      if (this.simSpeed <= 16) {
        for (let s = 0; s < this.simSpeed; s++) {
          const driver: DriverInput = this.autopilotOn ? this.autoDriver : this.input;
          this.vehicle.update(
            dt,
            energyIsEmpty(this.vehicle) ? emptyStopInput(driver) : driver,
            {
              weather: this.env.weather,
              gripMul: this.env.getGripMultiplier(),
              accelBrakeMul: this.env.getAccelBrakeMultiplier(),
            },
            {
              roadFactor: surface.roadFactor,
              grip: surface.grip,
              noise: surface.noise,
            },
          );
        }
        h = this.applyVertical(v, h, dt);
        this.vehicle.mesh.position.y = h;
        if (this.eventRun) {
          const r = this.eventRun.update(dt, v.speed);
          if (r.done) {
            const ev = this.eventRun.ev;
            const res = finishEvent(ev, r.timeS);
            this.hud.setStatus(`${ev.name}: ${r.timeS.toFixed(2)} s · ${res.medal ?? 'no medal'} · +${res.credits.toLocaleString()} cr${res.unlockedNow ? ' · Class ' + res.unlockedNow + ' unlocked' : ''}`);
            this.eventRun = null;
          } else {
            this.hud.setStatus(r.text);
          }
        }
        this.updateWater(dt, surface.kind, surface.roadFactor);
        // v1.3.4 P2: push the car out of building walls
        const push = this.tiles.pushOutOfBuildings(v.position.x, v.position.z, CAR_COLLIDE_R, surface.roadFactor > 0.5, v.position.y);
        if (push) {
          v.position.x += push.dx;
          v.position.z += push.dz;
          v.blockAlong(push.nx, push.nz);
          v.mesh.position.x = v.position.x;
          v.mesh.position.z = v.position.z;
        }
      } else if (this.autopilotOn && nav.active) {
        const hit = this.tiles.roadIndex.nearest(v.position.x, v.position.z, 12);
        const limit = hit ? limitKmh(hit.line.highway, hit.line.spec?.maxKmh) : 50;
        const targetSpeed = limit / 3.6;
        const prog = routeProgress(v.position.x, v.position.z);
        if (prog) {
          const along = prog.index === nav.cum.length - 1 ? nav.cum[nav.cum.length - 1] : nav.cum[prog.index] + (prog.index < nav.cum.length - 1 ? (prog.index + 1 - prog.index) * (prog.remainingM / (nav.cum[nav.cum.length - 1] - nav.cum[prog.index])) : 0);
          const newAlong = Math.min(nav.cum[nav.cum.length - 1], along + targetSpeed * dt * this.simSpeed);
          let i = 0;
          while (i < nav.cum.length - 1 && nav.cum[i + 1] < newAlong) i++;
          const t = (newAlong - nav.cum[i]) / (nav.cum[i + 1] - nav.cum[i]);
          const x = nav.points[i].x + t * (nav.points[i + 1].x - nav.points[i].x);
          const z = nav.points[i].z + t * (nav.points[i + 1].z - nav.points[i].z);
          const dx = nav.points[i + 1].x - nav.points[i].x;
          const dz = nav.points[i + 1].z - nav.points[i].z;
          const bearing = Math.atan2(dx, -dz);
          v.setPose(x, z, Vehicle.compassToYaw(bearing));
          const y = this.tiles.sampleSurface(x, z, v.position.y).height;
          v.position.y = Number.isFinite(y) ? y : h;
          v.mesh.position.y = v.position.y;
        }
      } else {
        this.simSpeed = 16;
      }
    } else {
      const r = SLEW_RATES[this.slewRateIdx];
      const c = v.getCompassHeading();
      const forwardX = Math.sin(c);
      const forwardZ = -Math.cos(c);
      if (this.input.isHeld('steer_left')) v.heading -= 1.2 * dt;
      if (this.input.isHeld('steer_right')) v.heading += 1.2 * dt;
      if (this.input.isHeld('throttle')) {
        v.position.x += forwardX * r * dt;
        v.position.z += forwardZ * r * dt;
      }
      if (this.input.isHeld('brake')) {
        v.position.x -= forwardX * r * dt;
        v.position.z -= forwardZ * r * dt;
      }
      if (this.input.isHeld('slew_up')) v.position.y += r * 0.5 * dt;
      if (this.input.isHeld('slew_down')) v.position.y -= r * 0.5 * dt;
      v.setPose(v.position.x, v.position.z, v.heading);
      v.mesh.position.y = v.position.y;
      if (this.input.forward || this.input.back || this.input.left || this.input.right || this.input.brake || Math.abs(this.input.steer) > 0.15 || this.input.throttle > 0.1 || this.input.brakeAxis > 0.1) {
        this.simSpeed = 1;
      }
    }

    if (
      !Number.isFinite(this.vehicle.position.x) ||
      !Number.isFinite(this.vehicle.position.z) ||
      !Number.isFinite(this.vehicle.heading)
    ) {
      this.recoverInvalidState();
    } else {
      const p = this.vehicle.position;
      if (Number.isFinite(p.y)) this.lastGood = { x: p.x, z: p.z, y: p.y, heading: this.vehicle.heading };
    }

    this.tiles.update(this.vehicle.position.x, this.vehicle.position.z);
    const lines = this.tiles.getCenterlines();
    const camFwdX = Math.sin(this.vehicle.heading);
    const camFwdZ = Math.cos(this.vehicle.heading);
    this.tiles.streetLabels.update(
      dt,
      lines,
      this.vehicle.position.x,
      this.vehicle.position.z,
      h,
      {
        x: this.camera.position.x,
        y: this.camera.position.y,
        z: this.camera.position.z,
        fx: camFwdX,
        fz: camFwdZ,
      },
    );
    this.applyClockSettings(dt, false);
    this.pollLiveWeather(dt, false);
    this.env.update(dt, this.vehicle.position.x, this.vehicle.position.z, h);
    const night = this.env.getNightFactor();
    this.vehicle.updateVisuals(dt, night);
    this.scene.environmentIntensity = this.env.getEnvIntensity();
    this.post.setNight(night);
    this.tiles.setNightGlow(night);
    this.chase.update(dt, this.vehicle);
    this.engineSound.update(this.vehicle);

    this.hud.setSpeed(this.vehicle.getSpeedKmh());
    updateEnergy(this.vehicle, this.tiles, this.hud, dt, this.input.brake || this.input.brakeAxis > 0.1 || energyIsEmpty(this.vehicle));
    updateNavHud(this, this.vehicle, this.tiles, dt);
    updateDrivePanel(this, dt, v, this.tiles, surface);
    this.lastDriveAcc += dt;
    if (this.lastDriveAcc >= 10) {
      this.lastDriveAcc = 0;
      this.saveLastDrive();
    }
    this.hintAcc += dt;
    if (this.hintAcc >= 0.25) {
      this.hintAcc = 0;
      updateHints(this, dt, v, this.tiles);
    }
    updateTelemetryAndMinimap(this, dt, v, this.tiles, lines);

    if (!this.recentring && !this.autopilotOn && !this.slewOn && Math.abs(this.vehicle.speed) < 0.5 && this.tiles.pendingTiles() === 0 && Math.hypot(this.vehicle.position.x, this.vehicle.position.z) > RECENTRE_M) {
      window.setTimeout(() => void this.recentreWorld(), 0);
    }
    this.post.render();
    this.raf = requestAnimationFrame(this.frame);
  };

  /** Heights under the 4 wheel contacts (road-aware), feeding pitch/roll/grade. */
  private sampleWheelContacts(v: Vehicle, centerY: number, dt: number): { bodyY: number } {
    const tiles = this.tiles!;
    const yaw = v.heading;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const lx = Math.cos(yaw); // model +X (left side) in world
    const lz = -Math.sin(yaw);
    const hb = v.spec.wheelbase * 0.5;
    const ht = v.spec.track * 0.5;
    const px = v.position.x;
    const pz = v.position.z;
    const prefer = v.position.y;
    const h = (ox: number, oz: number) => {
      const y = tiles.sampleSurface(px + ox, pz + oz, prefer).height;
      return Number.isFinite(y) ? y : centerY;
    };
    const hF = h(fx * hb, fz * hb);
    const hR = h(-fx * hb, -fz * hb);
    const hL = h(lx * ht, lz * ht);
    const hRt = h(-lx * ht, -lz * ht);
    const dy = hF - hR;
    const pitch = -Math.atan2(dy, hb * 2);
    const roll = Math.atan2(hL - hRt, ht * 2);
    const gradeSin = dy / Math.hypot(hb * 2, dy);
    v.setGroundContact(pitch, roll, gradeSin, dt);
    const body = centerY * 0.5 + (hF + hR + hL + hRt) * 0.125;
    return { bodyY: Number.isFinite(body) ? body : centerY };
  }

  /** Light vertical model: stick to the ground going up, fly briefly off crests. */
  private applyVertical(v: Vehicle, target: number, dt: number): number {
    let y = v.position.y;
    if (!Number.isFinite(y) || Math.abs(y - target) > 6) {
      v.vy = 0;
      v.position.y = target;
      return target;
    }
    const groundVel = (target - this.lastGroundY) / Math.max(dt, 1e-3);
    this.lastGroundY = target;
    if (y <= target + 0.002) {
      y = target;
      v.vy = THREE.MathUtils.clamp(groundVel, -8, 5);
    } else {
      v.vy -= 9.81 * dt;
      y += v.vy * dt;
      if (y <= target) {
        y = target;
        v.vy = THREE.MathUtils.clamp(groundVel, -8, 5);
      }
    }
    v.position.y = y;
    return y;
  }


  /** Step 279: follow the Options clock (cycle = existing day-length cycle, real = wall clock, set = fixed time that keeps running). */
  private applyClockSettings(dt: number, force: boolean): void {
    const s = loadSettings();
    const mode = s.timeMode === 'real' || s.timeMode === 'set' ? s.timeMode : 'cycle';
    const mins = Number.isFinite(s.setTimeMinutes) ? Math.max(0, Math.min(1439, Math.floor(s.setTimeMinutes!))) : 720;
    if (mode === 'real') {
      this.clockRealAcc += dt;
      if (force || this.clockMode !== 'real' || this.clockRealAcc >= 1) {
        this.clockRealAcc = 0;
        this.env.setClock(new Date());
      }
    } else if (mode === 'set') {
      if (force || this.clockMode !== 'set' || this.clockSetMinutes !== mins) {
        const d = new Date();
        d.setHours(0, 0, 0, 0);
        d.setMinutes(mins);
        this.env.setClock(d);
        this.clockSetMinutes = mins;
      }
    } else if (force || this.clockMode !== 'cycle') {
      this.env.setClock(null);
    }
    this.clockMode = mode;
  }

  /** Step 305: when Live weather is on, fetch about every 20 minutes (and at start / recentre) and apply; otherwise clear. */
  private pollLiveWeather(dt: number, force: boolean): void {
    const on = !!loadSettings().useLiveWeather;
    if (!on) {
      if (this.liveAcc >= 0) {
        this.liveGen++;
        this.liveFetching = false;
        this.liveAcc = -1;
        this.env.setLiveConditions(null);
      }
      return;
    }
    if (this.liveAcc < 0) {
      this.liveAcc = 0;
      force = true;
    }
    this.liveAcc += dt;
    const tiles = this.tiles;
    if (!tiles || this.liveFetching || (!force && this.liveAcc < 20 * 60)) return;
    this.liveAcc = 0;
    this.liveFetching = true;
    const gen = ++this.liveGen;
    const v = this.vehicle;
    const ll = v ? tiles.origin.toLatLon(v.position.x, v.position.z) : tiles.origin.toLatLon(0, 0);
    void fetchLiveWeather(ll.lat, ll.lon)
      .then((c) => {
        if (gen !== this.liveGen) return;
        this.liveFetching = false;
        this.env.setLiveConditions(c && loadSettings().useLiveWeather ? c : null);
      })
      .catch(() => {
        if (gen !== this.liveGen) return;
        this.liveFetching = false;
        this.env.setLiveConditions(null);
      });
  }
  private stopLoop(): void {
    this.running = false;
    this.fpsLog.stop();
    cancelAnimationFrame(this.raf);
  }

  private onResize = (): void => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.post.setSize(window.innerWidth, window.innerHeight, this.renderer.getPixelRatio());
  };

  onPauseRequest: (() => void) | null = null;

  reloadInputBindings(): void {
    this.input.reloadBindings();
    this.hud.refreshControlHints();
  }

  setPaused(p: boolean): void {
    this.paused = p;
    this.hud.setPaused(p);
  }

  isPaused(): boolean {
    return this.paused;
  }

  /**
   * Leave free roam and tear down the world so the start menu can show again.
   * Keeps the renderer / audio context alive.
   */
  returnToMenu(): void {
    this.saveLastDrive();
    this.paused = false;
    this.stopLoop();
    this.hud.hide();
    this.minimap.setVisible(false);
    this.telemetryPlus.setVisible(false);
    this.drivePanel.setVisible(false);
    this.navScreen.setVisible(false);
    this.clearWorld();
  }

  dispose(): void {
    this.stopLoop();
    this.splash.dispose();
    this.engineSound.dispose();
    this.minimap.dispose();
    this.drivePanel.dispose();
    this.navScreen.dispose();
    this.input.dispose();
    this.env.dispose();
    window.removeEventListener('resize', this.onResize);
    this.textures.dispose();
    this.renderer.dispose();
  }

  /** Last measured frame rate (QA). */
  getFps(): number {
    return this.fps;
  }
}

import { SLEW_RATES } from './gameFrame';

/** QA / offline: ?fallback=1 or ?offline=1 forces synthetic road grids (no Overpass). */
function wantsForcedFallback(): boolean {
  try {
    const q = new URLSearchParams(window.location.search);
    const v = (q.get('fallback') ?? q.get('offline') ?? '').toLowerCase();
    return v === '1' || v === 'true' || v === 'yes';
  } catch {
    return false;
  }
}

/** QA: ?spawn=lat,lon[,headingDeg] */
function wantsSpawnOverride(): { lat: number; lon: number; heading?: number } | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('spawn');
    if (!raw) return null;
    const [lat, lon, h] = raw.split(',').map((v) => parseFloat(v));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85 || Math.abs(lon) > 180) return null;
    return { lat, lon, heading: Number.isFinite(h) ? h : undefined };
  } catch {
    return null;
  }
}
