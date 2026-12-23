import * as THREE from 'three';
import type { DriverInput } from '../input/Input';
import type { WeatherPreset } from '../weather/Environment';
import { Transmission, type TransmissionMode } from './Transmission';
import { MAX_FRAME_DT, MAX_SUBSTEPS, PHYS_DT } from '../physics/FixedStep';
import type { PhysicsSpec } from '../physics/PhysicsSpec';
import { physicsSpecFor } from '../physics/deriveSpec';
import { compileBuild } from '../tuning/compileBuild';
import { stockBuild, type CarBuild } from '../tuning/CarBuild';
import { Assists, understeerGradient } from '../physics/Assists';
import { Powertrain } from '../physics/Powertrain';
import { EvDrive } from '../physics/Motor';
import { VehicleSim } from '../physics/VehicleSim';
import { CATALOG_CARS, CATALOG_SLUGS } from '../../data/cars';
import { vehicleSpecFromCatalog } from './catalogFromJson';

/** Selectable drivetrains / transit variants (v1.2). */
/** Stock drivetrains that ship with hand / derived arcade specs. */
export type StockVehicleId =
  | 'golf_18carb'
  | 'golf_20aba'
  | 'golf_19tdi'
  | 'golf_28vr6'
  | 'bus_diesel'
  | 'bus_hybrid'
  | 'model3_lr_awd';

/** Catalog slug from src/data/cars (e.g. dodge-viper-gts-1996). */
export type CatalogVehicleId = string;

export type VehicleId = StockVehicleId | CatalogVehicleId;

export type VehicleClass = 'golf' | 'bus' | 'ev' | 'pack';

export function vehicleClassOf(id: VehicleId): VehicleClass {
  if (id.startsWith('bus')) return 'bus';
  if (id.startsWith('model3')) return 'ev';
  if (
    id === 'golf_18carb' ||
    id === 'golf_20aba' ||
    id === 'golf_19tdi' ||
    id === 'golf_28vr6'
  ) {
    return 'golf';
  }
  return 'pack';
}

export interface VehicleSpec {
  id: VehicleId;
  name: string;
  class: VehicleClass;
  /** Short label for menus (engine / powertrain). */
  variantLabel: string;
  mass: number;
  /** Peak engine accel force / mass (m/s²) at full throttle on dry. */
  accel: number;
  /**
   * v1.4.1: rated engine power (kW, DIN) of the real car. When set, the physics uses it instead of
   * the legacy 7 W × mass × accel estimate (which under-rated the VR6 and the 1.8).
   */
  ratedPowerKw?: number;
  maxSpeed: number;
  brakeForce: number;
  wheelbase: number;
  track: number;
  gripMu: number;
  steerLock: number;
  steerSpeed: number;
  cgHeight: number;
  frontBias: number;
  cameraHeight: number;
  cameraDistance: number;
  length: number;
  width: number;
  height: number;
  /**
   * Speed fraction (0–1 of maxSpeed) where torque peaks.
   * Lower = stronger low-end (TDI); higher = top-end (VR6).
   */
  torquePeak: number;
  /** Extra force multiplier near torque peak / low-end band. */
  lowEndMul: number;
  /** Exponent for power fade toward redline (higher = falls off sooner). */
  powerFadeExp: number;
  /** Engine note base pitch (1 = ABA reference). */
  soundPitch: number;
  /** Hybrid regen: extra brake force multiplier when braking / lifting. */
  regenBrakeMul: number;
  /** Soft regen when coasting off-throttle (hybrid). */
  coastRegen: number;
}

/**
 * v1.4.2 P2-9: a held steering key asks for this share of the grip-limited lateral acceleration
 * (linear bicycle model with the car's understeer gradient), plus this share of the tyre's peak
 * slip angle scaled by the low-speed factor. Full key = a firm corner, not the rear's limit.
 */
const KB_LAT_SHARE = 0.8;
const KB_SLIP_ROOM = 0.2;
/** v1.4.2: share of the tyre's peak slip angle a full gamepad stick keeps at high speed. */
const PAD_SLIP_ROOM_FAST = 0.4;

/** Golf Mk4 (Typ 1J), the authored Golf body / golf_19tdi generation: https://en.wikipedia.org/wiki/Volkswagen_Golf_Mk4 */
const GOLF_BASE = {
  class: 'golf' as const,
  wheelbase: 2.512,
  track: 1.51,
  gripMu: 1.15,
  steerLock: 0.55,
  steerSpeed: 3.2,
  cgHeight: 0.52,
  frontBias: 0.58,
  cameraHeight: 3.2,
  cameraDistance: 8.5,
  length: 4.148,
  width: 1.735,
  height: 1.44,
  regenBrakeMul: 1,
  coastRegen: 0,
};

/** New Flyer Xcelsior 40 ft transit bus, the authored bus body: https://en.wikipedia.org/wiki/New_Flyer_Xcelsior (wheelbase 7.21 m) */
const BUS_BASE = {
  class: 'bus' as const,
  wheelbase: 7.21,
  track: 2.1,
  gripMu: 0.85,
  steerLock: 0.42,
  steerSpeed: 1.6,
  cgHeight: 1.15,
  frontBias: 0.48,
  cameraHeight: 6.5,
  cameraDistance: 16,
  length: 12.2,
  width: 2.55,
  height: 3.2,
};

export const VEHICLE_SPECS: Record<string, VehicleSpec> = {
  golf_18carb: {
    ...GOLF_BASE,
    id: 'golf_18carb',
    name: 'VW Golf 1.8 carb',
    variantLabel: '1.8 carb',
    mass: 1040, // v1.4.1: ~965 kg kerb + driver (was 1160)
    accel: 6.2,
    ratedPowerKw: 66, // 90 PS 1.8 8V (Golf II GU / RP class); legacy estimate was 50 kW
    maxSpeed: 41,
    brakeForce: 16,
    torquePeak: 0.35,
    lowEndMul: 1.05,
    powerFadeExp: 1.6,
    soundPitch: 0.88,
  },
  golf_20aba: {
    ...GOLF_BASE,
    id: 'golf_20aba',
    name: 'VW Golf 2.0 ABA',
    variantLabel: '2.0 ABA',
    mass: 1280,
    accel: 9.2,
    maxSpeed: 48,
    brakeForce: 18,
    torquePeak: 0.42,
    lowEndMul: 1.12,
    powerFadeExp: 1.4,
    soundPitch: 1.0,
  },
  golf_19tdi: {
    ...GOLF_BASE,
    id: 'golf_19tdi',
    name: 'VW Golf 1.9 TDI',
    variantLabel: '1.9 TDI',
    mass: 1340,
    accel: 7.8,
    maxSpeed: 44,
    brakeForce: 17.5,
    // Diesel: fat low/mid torque, soft top end
    torquePeak: 0.28,
    lowEndMul: 1.45,
    powerFadeExp: 2.1,
    soundPitch: 0.72,
  },
  golf_28vr6: {
    ...GOLF_BASE,
    id: 'golf_28vr6',
    name: 'VW Golf 2.8 VR6',
    variantLabel: '2.8 VR6',
    mass: 1335, // v1.4.1: 1233 kg kerb (Golf III VR6 automatic) + driver and fuel (was 1420)
    accel: 12.2,
    ratedPowerKw: 128, // 174 PS 2.8 VR6 (AAA); legacy estimate was 121 kW. Real auto: 0-100 9.0 s, 221 km/h
    maxSpeed: 56,
    brakeForce: 19,
    frontBias: 0.6,
    // Peakier top-end howl
    torquePeak: 0.55,
    lowEndMul: 1.08,
    powerFadeExp: 1.15,
    soundPitch: 1.18,
  },
  bus_diesel: {
    ...BUS_BASE,
    id: 'bus_diesel',
    name: 'Transit Bus · Diesel',
    variantLabel: 'Diesel',
    mass: 14500,
    accel: 2.55,
    maxSpeed: 22,
    brakeForce: 9.2,
    torquePeak: 0.3,
    lowEndMul: 1.35,
    powerFadeExp: 1.8,
    soundPitch: 0.55,
    regenBrakeMul: 1,
    coastRegen: 0,
  },
  bus_hybrid: {
    ...BUS_BASE,
    id: 'bus_hybrid',
    name: 'Transit Bus · Hybrid',
    variantLabel: 'Hybrid',
    mass: 13800,
    accel: 3.35,
    maxSpeed: 24,
    brakeForce: 11.5,
    torquePeak: 0.25,
    lowEndMul: 1.5,
    powerFadeExp: 1.5,
    soundPitch: 0.95,
    regenBrakeMul: 1.35,
    coastRegen: 1.8,
  },
  // v1.4.0 M7: battery-electric; driven by the hand spec (physics/specs/model3LrAwd.ts).
  // The arcade fields below only feed camera, sound and menu hints.
  model3_lr_awd: {
    class: 'ev',
    id: 'model3_lr_awd',
    name: 'Tesla Model 3 Long Range AWD',
    variantLabel: 'Dual Motor AWD',
    mass: 1905,
    accel: 9.5,
    maxSpeed: 55.8,
    brakeForce: 20,
    wheelbase: 2.875,
    track: 1.58,
    gripMu: 1.15,
    steerLock: 0.5,
    steerSpeed: 3.2,
    cgHeight: 0.46,
    frontBias: 0.47,
    cameraHeight: 3.1,
    cameraDistance: 8.8,
    length: 4.72,
    width: 1.85,
    height: 1.44,
    torquePeak: 0.1,
    lowEndMul: 1.6,
    powerFadeExp: 1.2,
    soundPitch: 1,
    regenBrakeMul: 1,
    coastRegen: 0,
  },
};

export const GOLF_ENGINE_IDS: VehicleId[] = [
  'golf_18carb',
  'golf_20aba',
  'golf_19tdi',
  'golf_28vr6',
];

export const BUS_VARIANT_IDS: VehicleId[] = ['bus_diesel', 'bus_hybrid'];

/** v1.4.0: battery-electric cars. */
export const EV_VARIANT_IDS: VehicleId[] = ['model3_lr_awd'];

/** v1.5.0b: 41-car checked pack (sorted make/year in the menu). */
export const PACK_VEHICLE_IDS: VehicleId[] = CATALOG_SLUGS;

for (const slug of CATALOG_SLUGS) {
  VEHICLE_SPECS[slug] = vehicleSpecFromCatalog(slug, CATALOG_CARS[slug]);
}


export interface SurfaceInfo {
  roadFactor: number;
  /** Absolute grip mul from OSM surface × weather retain (already includes roadFactor). */
  grip?: number;
  /** Surface bumpiness 0–1. */
  noise?: number;
}

export interface WeatherDriveInfo {
  weather: WeatherPreset;
  gripMul: number;
  accelBrakeMul: number;
}

/** One frame of driver controls, read once per rendered frame (v1.4.0 M1). */
export interface DriveControls {
  /** +1 = full left. */
  steer: number;
  throttle: number;
  brake: number;
  /** Gamepad / analog: skip the keyboard ramps. */
  analog: boolean;
  back: boolean;
  clutch: boolean;
  upshift: boolean;
  downshift: boolean;
  setGear: number | null;
  autoCycle: boolean;
}

/**
 * Sim-cade tire model (FM4 / GT5 inspired):
 * weight transfer, grip circle, ABS/TCS, weather & surface.
 * v1.2: engine torque curves + hybrid regen.
 */
export class Vehicle {
  readonly spec: VehicleSpec;
  /** v1.4.0: physical parameters (hand-written for the TDI, derived for the rest). */
  readonly phys: PhysicsSpec;
  readonly mesh: THREE.Group;
  position = new THREE.Vector3();
  /**
   * Physics yaw (radians) in Three.js terms: world forward = (sin yaw, 0, cos yaw),
   * positive = turning left. Not a compass bearing; use getCompassHeading() /
   * Vehicle.compassToYaw() to convert (world is X east, Z south since v1.3.2).
   */
  heading = 0;
  /** v1.4.0: the chassis / tyre simulation (owns the body velocities). */
  readonly sim: VehicleSim;
  /** v1.4.0 M4: engine, turbo and clutch. */
  readonly powertrain: Powertrain;
  /** v1.4.0 M7: battery-electric drive (null for engine cars). */
  readonly ev: EvDrive | null;
  private get vx(): number {
    return this.sim.v;
  }
  private set vx(x: number) {
    this.sim.v = x;
  }
  private get vz(): number {
    return this.sim.u;
  }
  private set vz(x: number) {
    this.sim.u = x;
  }
  private get yawRate(): number {
    return this.sim.r;
  }
  private set yawRate(x: number) {
    this.sim.r = x;
  }
  private steerAngle = 0;
  private analogInput = false;
  /** Real engine speed (rpm) behind the 0–1 engineRpm used by the sound. */
  private engineRpmActual = 850;
  /** Wheels that receive drive torque. */
  private readonly drivenIdx: number[];
  private readonly driveTorque = [0, 0, 0, 0];
  private readonly brakeTorque = [0, 0, 0, 0];
  private readonly assists: Assists;
  private readonly extraInertia = [0, 0, 0, 0];
  speed = 0;
  sliding = false;
  private absActive = false;
  private tcsActive = false;
  private escActive = false;
  /** 0–1 normalized load for engine sound. */
  throttleLoad = 0;
  /** Raw throttle / brake for telemetry (0–1). */
  throttleInput = 0;
  brakeInput = 0;
  /** Engine RPM normalized 0–1 (gear-aware). */
  engineRpm = 0.15;
  /** Fake turbo/boost 0–1 for TDI / VR6. */
  boost = 0;
  /** Simple coolant 0–1 (warms with load). */
  coolant = 0.35;
  transmission: Transmission;

  /** v1.3.2 ground contact: sin(grade) along the car (+ = nose up), body pitch/roll from the 4 wheels. */
  private gradeSin = 0;
  private groundPitch = 0;
  private groundRoll = 0;
  /** Vertical speed for the light suspension / airtime model (m/s). */
  vy = 0;
  /** Gravity along the grade on/off (Nigel's default: on). */
  gradeGravity = true;
  /** Handbrake-style hold after spawn/teleport until the driver touches a control. */
  private spawnHold = true;
  private wheelPivots: THREE.Group[] = [];
  private spinMeshes: THREE.Object3D[] = [];
  private headlightMats: THREE.MeshStandardMaterial[] = [];
  private headSpots: THREE.SpotLight[] = [];
  private wheelSpin = 0;
  /** v1.4.0 M0 fixed-step accumulator + pose of the previous step (render interpolation). */
  private stepAcc = 0;
  private prevStepX = 0;
  private prevStepZ = 0;
  private prevStepHeading = 0;
  /** v1.4.0 M1: driver inputs after keyboard ramps / pad smoothing. */
  private steerIn = 0;
  /** v1.4.2 countersteer helper state: last sideslip, its filtered rate, applied helper angle. */
  private csBeta = 0;
  private csBetaRate = 0;
  private csAmt = 0;
  /** Surface grip of the current step (for the EV regen friction-circle limit). */
  private gripNow = 1;
  private kUs = 0;
  private throttleIn = 0;
  private brakeIn = 0;
  /** Active tyre compound (front) for heat window + HUD. */
  readonly compoundId: string;
  readonly build: CarBuild;

  constructor(
    spec: VehicleSpec,
    mesh: THREE.Group,
    transmissionMode: TransmissionMode = 'auto',
    build: CarBuild = stockBuild(),
  ) {
    this.spec = spec;
    this.build = build;
    this.compoundId = build.tyres.front;
    this.phys = compileBuild(physicsSpecFor(spec), build);
    this.sim = new VehicleSim(this.phys);
    this.sim.setHeatCompound(this.compoundId);
    this.powertrain = new Powertrain(this.phys);
    this.ev = this.phys.ev ? new EvDrive(this.phys.ev) : null;
    // EVs have one fixed reduction: no clutch, no gears, always the auto selector (P R N D)
    if (this.ev) transmissionMode = 'auto';
    this.assists = new Assists(this.phys);
    this.kUs = understeerGradient(this.phys);
    this.drivenIdx = this.phys.drive === 'fwd' ? [0, 1] : this.phys.drive === 'rwd' ? [2, 3] : [0, 1, 2, 3];
    this.engineRpmActual = this.phys.engine.idleRpm;
    this.mesh = mesh;
    const gb = this.phys.gearbox;
    this.transmission = new Transmission({
      mode: transmissionMode,
      forwardGears: gb.ratios.length,
      ratios: gb.ratios,
      reverseRatio: gb.reverse,
      finalDrive: gb.finalDrive,
      upshiftRpm: gb.upshiftRpm,
      downshiftRpm: gb.downshiftRpm,
      shiftTimeS: gb.shiftTimeS,
    });
    this.collectVisuals();
  }

  private collectVisuals(): void {
    const mats = new Set<THREE.MeshStandardMaterial>();
    this.mesh.traverse((obj) => {
      if (obj instanceof THREE.Group && obj.userData.wheelPivot) {
        this.wheelPivots.push(obj);
      }
      if (obj.userData.spinMesh) this.spinMeshes.push(obj);
      if (obj instanceof THREE.Mesh && obj.userData.headlight) {
        const mat = obj.material;
        if (mat instanceof THREE.MeshStandardMaterial) mats.add(mat);
      }
      if (obj instanceof THREE.SpotLight && obj.userData.headSpot) {
        this.headSpots.push(obj);
      }
    });
    this.headlightMats = [...mats];
  }

  /** Night headlights + rolling wheels. Call after physics update. */
  updateVisuals(dt: number, night: number): void {
    const n = THREE.MathUtils.clamp(night, 0, 1);
    const glow = 0.28 + n * 2.4;
    for (const mat of this.headlightMats) {
      mat.emissiveIntensity = glow;
    }
    const spotI = n * (this.spec.class === 'bus' ? 7.5 : 5.5);
    for (const s of this.headSpots) {
      s.intensity = spotI;
    }

    // v1.4.0: the visible wheels turn at the front tyres' real spin (shows wheelspin and lock-ups)
    const fw = this.sim.wheels;
    this.wheelSpin += ((fw[0].omega + fw[1].omega) / 2) * dt;
    for (const m of this.spinMeshes) {
      m.rotation.x = this.wheelSpin;
    }
    for (const p of this.wheelPivots) {
      p.rotation.y = p.userData.frontSteer ? this.steerAngle : 0;
    }
  }

  /**
   * Feed the ground under the four wheels (called by Game each frame before update).
   * pitch/roll in radians for the body; gradeSin = sin(slope) along the heading.
   */
  setGroundContact(pitch: number, roll: number, gradeSin: number, dt: number): void {
    const k = 1 - Math.exp(-dt * 12);
    const p = THREE.MathUtils.clamp(Number.isFinite(pitch) ? pitch : 0, -0.55, 0.55);
    const r = THREE.MathUtils.clamp(Number.isFinite(roll) ? roll : 0, -0.45, 0.45);
    this.groundPitch += (p - this.groundPitch) * k;
    this.groundRoll += (r - this.groundRoll) * k;
    this.gradeSin = THREE.MathUtils.clamp(Number.isFinite(gradeSin) ? gradeSin : 0, -0.6, 0.6);
  }

  getGradeSin(): number {
    return this.gradeSin;
  }

  setPose(x: number, z: number, headingRad: number): void {
    this.spawnHold = true;
    this.vy = 0;
    this.gradeSin = 0;
    this.groundPitch = 0;
    this.groundRoll = 0;
    this.position.set(x, 0, z);
    this.heading = headingRad;
    this.sim.reset();
    this.powertrain.reset();
    this.ev?.reset();
    this.assists.reset();
    this.steerAngle = 0;
    this.csBeta = 0;
    this.csBetaRate = 0;
    this.csAmt = 0;
    this.speed = 0;
    this.throttleLoad = 0;
    this.stepAcc = 0;
    this.prevStepX = x;
    this.prevStepZ = z;
    this.prevStepHeading = headingRad;
    this.syncMesh();
  }

  /**
   * v1.4.0 M0: advance the physics by whole 1/120 s steps. The frame dt only feeds
   * the accumulator, so handling no longer depends on the frame rate.
   */
  update(dt: number, input: DriverInput, weather: WeatherDriveInfo, surface: SurfaceInfo): void {
    const frameDt = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), MAX_FRAME_DT) : 0;
    this.stepAcc += frameDt;
    let steps = 0;
    let ctl = Vehicle.readControls(input);
    while (this.stepAcc >= PHYS_DT && steps < MAX_SUBSTEPS) {
      this.prevStepX = this.position.x;
      this.prevStepZ = this.position.z;
      this.prevStepHeading = this.heading;
      this.step(PHYS_DT, ctl, weather, surface);
      // shift requests are one-shot: only the first step of the frame sees them
      if (steps === 0) ctl = { ...ctl, upshift: false, downshift: false, setGear: null, autoCycle: false };
      this.stepAcc -= PHYS_DT;
      steps++;
    }
    // Too far behind (tab was hidden, long hitch): drop the backlog instead of fast-forwarding.
    if (this.stepAcc >= PHYS_DT) this.stepAcc = 0;
    this.syncMesh();
  }

  /** Read the input device once per frame (shift requests are consumed here). */
  static readControls(input: DriverInput): DriveControls {
    const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
    return {
      steer: input.analog
        ? THREE.MathUtils.clamp(Number.isFinite(input.steer) ? input.steer : 0, -1, 1)
        : (input.left ? 1 : 0) - (input.right ? 1 : 0),
      throttle: input.analog ? clamp01(input.throttle) : input.forward ? 1 : 0,
      brake: input.analog ? clamp01(input.brakeAxis) : input.brake ? 1 : 0,
      analog: input.analog,
      back: input.back,
      clutch: input.clutch,
      upshift: input.consumeGearUp(),
      downshift: input.consumeGearDown(),
      setGear: input.consumeHGear(),
      autoCycle: input.consumeAutoSelector(),
    };
  }

  /**
   * v1.4.0 M1: keyboard keys ramp like a real pedal / wheel instead of snapping;
   * steering winds on more slowly at speed and returns to centre faster than it winds on.
   * A gamepad goes straight through with light smoothing.
   */
  private filterDriverInputs(c: DriveControls, dt: number): void {
    this.analogInput = c.analog;
    if (c.analog) {
      this.steerIn = approach(this.steerIn, c.steer, dt * 10);
      this.throttleIn = c.throttle;
      this.brakeIn = c.brake;
      return;
    }
    const speedK = 1 / (1 + Math.abs(this.vz) / this.phys.steering.halfLockSpeed);
    const returning = c.steer === 0 || Math.sign(c.steer) !== Math.sign(this.steerIn);
    // self-aligning: caster pulls the wheel back to centre harder the faster you go
    const rate = returning ? 4.5 + 3 * (1 - speedK) : 1.4 + 2.6 * speedK;
    this.steerIn = approach(this.steerIn, c.steer, rate * dt);
    this.throttleIn = approach(this.throttleIn, c.throttle, (c.throttle > this.throttleIn ? 6 : 12) * dt);
    this.brakeIn = approach(this.brakeIn, c.brake, (c.brake > this.brakeIn ? 7 : 14) * dt);
  }

  private step(dt: number, ctl: DriveControls, weather: WeatherDriveInfo, surface: SurfaceInfo): void {
    const p = this.phys;
    const g = 9.81;
    this.filterDriverInputs(ctl, dt);
    // Prefer surface-aware grip (OSM surface × weather); fall back to roadFactor × weather.
    const surfaceGrip =
      surface.grip !== undefined && Number.isFinite(surface.grip)
        ? THREE.MathUtils.clamp(surface.grip, 0.1, 1.2)
        : weather.gripMul * THREE.MathUtils.clamp(surface.roadFactor, 0.25, 1.0);
    const noise = THREE.MathUtils.clamp(surface.noise ?? 0, 0, 1);
    this.gripNow = surfaceGrip;

    // --- steering (road-wheel angle) ---
    this.steerAngle = approach(this.steerAngle, this.steeringTarget(surfaceGrip, dt), p.steering.maxAngle * 6 * dt);

    // --- transmission ---
    this.transmission.update(dt, this.vz, this.throttleIn, {
      upshift: ctl.upshift,
      downshift: ctl.downshift,
      setGear: ctl.setGear,
      clutch: ctl.clutch,
      autoCycle: ctl.autoCycle,
    }, this.sim.meanOmega(this.drivenIdx));
    const drive = this.transmission.getDriveRatio();

    let throttle = this.throttleIn;
    let brake = this.brakeIn;
    // S: brake when moving forward; only drive when already in reverse gear/selector
    if (ctl.back) {
      if (this.vz > 0.6 && !drive.reverse) brake = Math.max(brake, 0.7);
      else if (drive.reverse) throttle = Math.max(throttle, 0.85);
      else if (Math.abs(this.vz) <= 0.6) brake = Math.max(brake, 0.55);
    }
    if (this.transmission.mode === 'auto' && this.transmission.autoSelector === 0 && ctl.back) {
      // In R: W goes reverse, S brakes
      throttle = 0;
      brake = Math.max(brake, 0.7);
    }
    const parked = this.transmission.mode === 'auto' && this.transmission.autoSelector === -1;
    if (parked) throttle = 0;
    if (this.spawnHold && (throttle > 0 || brake > 0 || ctl.steer !== 0 || ctl.back)) {
      this.spawnHold = false;
    }
    this.throttleInput = throttle;
    this.brakeInput = brake;
    this.throttleLoad = throttle;

    // --- brakes (Park / spawn hold lock the wheels like a parking pawl + handbrake) ---
    const regenMul = p.regen?.brakeMul ?? 1;
    for (let i = 0; i < 4; i++) {
      const base = i < 2 ? p.brakes.frontNm : p.brakes.rearNm;
      this.brakeTorque[i] = brake * base * regenMul;
    }

    // --- ABS / TCS / stability (work on the brake torques in place, return the engine throttle) ---
    const aids = this.assists.update(dt, this.sim, this.steerAngle, throttle, this.brakeTorque, this.drivenIdx, surfaceGrip);
    this.absActive = aids.abs;
    this.tcsActive = aids.tcs;
    this.escActive = aids.esc;
    if (parked || this.spawnHold) {
      for (let i = 0; i < 4; i++) {
        const base = i < 2 ? p.brakes.frontNm : p.brakes.rearNm;
        this.brakeTorque[i] = Math.max(this.brakeTorque[i], base * 3);
      }
    }

    // --- engine → wheels ---
    if (this.ev) this.computeEvDrive(dt, aids.throttle, drive.engaged ? (drive.reverse ? -1 : 1) : 0);
    else this.computeDrive(dt, aids.throttle, drive.engaged ? drive.ratio : 0, drive.reverse);

    // --- chassis + tyres ---
    const gradeSin = this.gradeGravity ? this.gradeSin : 0;
    const hold =
      (brake > 0.2 || parked || this.spawnHold) &&
      Math.abs(this.vz) < 0.8 &&
      Math.abs(g * gradeSin) < p.tire.mu * surfaceGrip * g * 0.9;
    this.sim.step(dt, {
      steer: this.steerAngle,
      driveTorque: this.driveTorque,
      brakeTorque: this.brakeTorque,
      extraInertia: this.extraInertia,
      mu: surfaceGrip,
      noise,
      gradeSin,
      hold,
      ambientC: 22,
      compoundId: this.compoundId,
    });

    const c = Math.cos(this.heading);
    const sn = Math.sin(this.heading);
    const wx = sn * this.vz + c * this.vx;
    const wz = c * this.vz - sn * this.vx;
    this.position.x += wx * dt;
    this.position.z += wz * dt;
    this.heading += this.yawRate * dt;

    this.sliding = this.speed > 3 && this.sim.wheels.some((w) => w.slip > 1.25);
    this.coolant = approach(
      this.coolant,
      THREE.MathUtils.clamp(0.3 + this.engineRpm * 0.35 + throttle * 0.2, 0.3, 0.95),
      dt * 0.05,
    );

    // v1.4.1 P2-11: a blown-up step goes back to the pose before it (stopped), not to the map origin.
    if (!Number.isFinite(this.heading) || !Number.isFinite(this.position.x) || !Number.isFinite(this.position.z)) {
      const ok = Number.isFinite(this.prevStepX) && Number.isFinite(this.prevStepZ) && Number.isFinite(this.prevStepHeading);
      if (ok) {
        this.position.x = this.prevStepX;
        this.position.z = this.prevStepZ;
        this.heading = this.prevStepHeading;
      } else if (!Number.isFinite(this.heading)) this.heading = 0;
      this.sim.reset();
    }
    this.speed = Math.hypot(this.vx, this.vz);
  }

  /**
   * Road-wheel angle the driver is asking for. Keyboard and pad have no force feedback, so:
   *  - lock shrinks with speed to about what the front tyres can use (full stick = near the limit,
   *    not 3x past it), with extra room on a pad
   *  - v1.4.2: a held key asks for a firm corner (~0.8 g of the grip, linear-model steer with the
   *    car's own understeer gradient), not for the limit plus slip room: a 1 s key at 125 km/h no
   *    longer drags the rear past its peak, so nothing is left to "catch" on release
   *  - on the keyboard, a countersteer helper points the front wheels along a genuine slide (yaw
   *    faster than the driver's steer asks for, rear tyres past their peak and more saturated than
   *    the fronts, sideslip growing tail-out). It ramps in and out instead of stepping, and with no
   *    genuine oversteer the output is exactly the driver's request.
   */
  private steeringTarget(surfaceGrip: number, dt: number): number {
    const p = this.phys;
    const u = Math.abs(this.sim.u);
    const g = 9.81;
    const ayLimit = p.tire.mu * Math.max(0.3, surfaceGrip) * g;
    // v1.4.1 P2-10: a key is all-or-nothing, so its slip-angle allowance shrinks with speed.
    // v1.4.2: a full stick's allowance shrinks with speed too (full peak angle when parking, ~0.7 x
    // at 110 km/h): a full-stick pendulum flick no longer stacks the fronts' whole peak angle on top
    // of the geometric lock at speed.
    const speedK = 1 / (1 + u / p.steering.halfLockSpeed);
    const slipRoom = this.analogInput ? PAD_SLIP_ROOM_FAST + (1 - PAD_SLIP_ROOM_FAST) * speedK : 0.2 + 0.4 * speedK;
    const gripLock = (p.chassis.wheelbase * ayLimit) / Math.max(1, u * u) + p.tire.peakAngle * slipRoom;
    let maxNow = Math.min(p.steering.maxAngle, gripLock);
    if (!this.analogInput) {
      const kbLock =
        ((p.chassis.wheelbase + this.kUs * u * u) * KB_LAT_SHARE * ayLimit) / Math.max(1, u * u) + p.tire.peakAngle * KB_SLIP_ROOM * speedK;
      maxNow = Math.min(maxNow, kbLock);
    }
    const driver = this.steerIn * maxNow;

    // --- keyboard countersteer helper (v1.4.2 P2-9) ---
    const beta = u > 1 ? Math.atan2(this.sim.v, u) : 0;
    const rate = dt > 0 ? (beta - this.csBeta) / dt : 0;
    this.csBeta = beta;
    this.csBetaRate += (rate - this.csBetaRate) * Math.min(1, dt / 0.06);
    let want = 0;
    if (!this.analogInput && u > 4) {
      const w = this.sim.wheels;
      // axle slip weighted by load: a nearly unloaded inside wheel's big slip number says nothing
      const axleSlip = (i: number, j: number) => (w[i].slip * w[i].fz + w[j].slip * w[j].fz) / Math.max(1, w[i].fz + w[j].fz);
      const rearSlip = axleSlip(2, 3);
      const frontSlip = axleSlip(0, 1);
      const r = this.sim.r;
      const tailOut = beta * r < 0 ? Math.abs(beta) : 0;
      // yaw the driver's steer asks for (bicycle model, capped by grip) vs what the car is doing
      const rAsk = THREE.MathUtils.clamp((u * driver) / (p.chassis.wheelbase + this.kUs * u * u), -ayLimit / u, ayLimit / u);
      const yawExcess = r * rAsk >= 0 ? Math.abs(r) - Math.abs(rAsk) : Math.abs(r);
      // sideslip growing away from the yaw (tail swinging further out), rad/s
      const growing = -Math.sign(r) * this.csBetaRate;
      if (rearSlip > 1 && rearSlip > frontSlip && tailOut > 0.05 && yawExcess > 0.08 && growing > 0.1) {
        want = Math.sign(beta) * Math.min(p.steering.maxAngle, (tailOut - 0.03) * 1.6);
      } else if (this.csAmt !== 0 && tailOut > 0.03 && Math.sign(this.csAmt) === Math.sign(beta) && growing > -0.05) {
        // a slide being held: keep what is applied (don't snap back mid-catch)
        want = Math.sign(this.csAmt) * Math.min(Math.abs(this.csAmt), (tailOut - 0.03) * 1.6);
      }
    }
    // ramp: wind on at ~2.5 x lock/s, release at ~4 x lock/s (smooth, no step)
    const up = Math.abs(want) > Math.abs(this.csAmt) && Math.sign(want) === Math.sign(this.csAmt || want);
    this.csAmt = approach(this.csAmt, want, p.steering.maxAngle * (up ? 2.5 : 4) * dt);
    if (Math.abs(this.csAmt) < 1e-5) this.csAmt = 0;
    const target = driver + this.csAmt * (1 - 0.5 * Math.abs(this.steerIn));
    return THREE.MathUtils.clamp(target, -p.steering.maxAngle, p.steering.maxAngle);
  }

  /** Engine → clutch → gearbox → open differential (equal torque to each driven wheel). */
  private computeDrive(dt: number, throttle: number, ratio: number, reverse: boolean): void {
    const e = this.phys.engine;
    const n = this.drivenIdx.length;
    const out = this.powertrain.update(dt, {
      throttle,
      ratio,
      direction: reverse ? -1 : 1,
      wheelOmega: this.sim.meanOmega(this.drivenIdx),
      clutchPedal: this.transmission.clutchIn,
      shifting: this.transmission.shiftTimer > 0,
      converter: this.transmission.mode === 'auto',
    });
    this.driveTorque.fill(0);
    this.extraInertia.fill(0);
    for (const i of this.drivenIdx) {
      this.driveTorque[i] = out.wheelTorque / n;
      this.extraInertia[i] = out.wheelInertia / n;
    }
    // hybrid / regen: coast regen on the driven wheels with the throttle closed
    const regen = this.phys.regen;
    if (regen && throttle < 0.05 && this.vz > 2) {
      const fade = Math.min(1, (this.vz - 2) / 4);
      // v1.4.1: like the EV, the hybrid's drive controller backs regen off as the driven tyres near
      // their limit (a lift in a fast corner no longer drags the rear axle into a slide)
      let slipMax = 0;
      for (const i of this.drivenIdx) slipMax = Math.max(slipMax, this.sim.wheels[i].slip);
      const slipScale = THREE.MathUtils.clamp(1 - (slipMax - 0.5) / 0.4, 0, 1);
      const t = (regen.coastDecel * this.phys.chassis.mass * this.phys.tire.radius * fade * slipScale) / n;
      for (const i of this.drivenIdx) this.driveTorque[i] -= t;
    }
    const rpm = this.powertrain.rpm;
    this.engineRpmActual = rpm;
    this.engineRpm = THREE.MathUtils.clamp((rpm - e.idleRpm * 0.9) / (e.redlineRpm - e.idleRpm * 0.9), 0, 1);
    this.boost = this.powertrain.boost;
  }
  /**
   * v1.4.2 P2-10: braking force each axle can still take for regen [front, rear] (N): half of what
   * is left of its tyres' friction circle after the cornering force they carry, so lifting off in a
   * fast corner never pushes either axle (the rear in particular) past its grip.
   */
  private regenAxleCaps(): [number, number] {
    const w = this.sim.wheels;
    const mu = this.phys.tire.mu * Math.max(0.3, this.gripNow);
    const room = (i: number) => {
      const lim = mu * w[i].fz;
      return Math.sqrt(Math.max(0, lim * lim - w[i].fy * w[i].fy));
    };
    this.regenCaps[0] = 0.5 * (room(0) + room(1));
    this.regenCaps[1] = 0.5 * (room(2) + room(3));
    return this.regenCaps;
  }
  private readonly regenCaps: [number, number] = [0, 0];

  /** v1.4.0 M7: front and rear motors straight to their axles (open diffs, equal split). */
  private computeEvDrive(dt: number, throttle: number, direction: number): void {
    const ev = this.ev!;
    const out = ev.update(dt, {
      throttle,
      direction,
      frontOmega: this.sim.meanOmega([0, 1]),
      rearOmega: this.sim.meanOmega([2, 3]),
      speed: this.sim.u,
      mass: this.phys.chassis.mass,
      wheelRadius: this.phys.tire.radius,
      regenScale: THREE.MathUtils.clamp(1 - (Math.max(...this.sim.wheels.map((w) => w.slip)) - 0.5) / 0.4, 0, 1),
      regenAxleCapN: this.regenAxleCaps(),
    });
    this.driveTorque[0] = this.driveTorque[1] = out.front / 2;
    this.driveTorque[2] = this.driveTorque[3] = out.rear / 2;
    this.extraInertia[0] = this.extraInertia[1] = out.inertiaFront / 2;
    this.extraInertia[2] = this.extraInertia[3] = out.inertiaRear / 2;
    this.engineRpmActual = ev.motorRpm;
    this.engineRpm = THREE.MathUtils.clamp(ev.motorRpm / this.phys.ev!.maxMotorRpm, 0, 1);
    this.throttleLoad = THREE.MathUtils.clamp(Math.abs(ev.batteryPowerW) / this.phys.ev!.systemPowerW, 0, 1);
    this.boost = 0;
  }

  /** v1.4.0: battery-electric readout for the HUD (null for engine cars). */
  getEvTelemetry(): { powerKw: number; regenKw: number; soc: number } | null {
    if (!this.ev) return null;
    return { powerKw: this.ev.batteryPowerW / 1000, regenKw: this.ev.regenPowerW / 1000, soc: this.ev.soc };
  }

  /** Road-wheel angle as a share of full lock (+ = left), for Telemetry+. */
  getSteerNorm(): number {
    return this.steerAngle / this.phys.steering.maxAngle;
  }

  /** v1.4.0 M9: the driver's assist switches (start menu / F1). */
  setAssistsEnabled(a: { abs: boolean; tcs: boolean; stability: boolean }): void {
    this.assists.enabled.abs = a.abs;
    this.assists.enabled.tcs = a.tcs;
    this.assists.enabled.stability = a.stability;
  }

  getAssistsEnabled(): { abs: boolean; tcs: boolean; stability: boolean } {
    return { ...this.assists.enabled };
  }

  /** v1.3.4: water — heavy drag on every axis (no traction comes from the 0.1 grip). */
  applyWaterDrag(dt: number, k = 3.2): void {
    const f = Math.exp(-k * dt);
    this.vx *= f;
    this.vz *= f;
    this.yawRate *= f;
    this.speed = Math.hypot(this.vx, this.vz);
  }

  /** v1.3.4: wall contact — remove the velocity into the wall (world normal points out of it). */
  blockAlong(nx: number, nz: number): void {
    const c = Math.cos(this.heading);
    const sn = Math.sin(this.heading);
    let wx = sn * this.vz + c * this.vx;
    let wz = c * this.vz - sn * this.vx;
    const into = wx * nx + wz * nz;
    if (into < 0) {
      wx -= into * nx * 1.15;
      wz -= into * nz * 1.15;
      // scrub some speed along the wall too
      wx *= 0.9;
      wz *= 0.9;
      this.vz = sn * wx + c * wz;
      this.vx = c * wx - sn * wz;
      this.speed = Math.hypot(this.vx, this.vz);
    }
  }

  getSpeedKmh(): number {
    return this.speed * 3.6;
  }

  /** Compass bearing (0 = north, clockwise, radians) → physics yaw. */
  static compassToYaw(compassRad: number): number {
    return Math.PI - compassRad;
  }

  /** Physics yaw → compass bearing in [0, 2π). */
  static yawToCompass(yaw: number): number {
    const c = Math.PI - yaw;
    const twoPi = Math.PI * 2;
    return ((c % twoPi) + twoPi) % twoPi;
  }

  /** Current compass bearing (0 = north, clockwise, radians). */
  getCompassHeading(): number {
    return Vehicle.yawToCompass(this.heading);
  }

  getForward(): THREE.Vector3 {
    return new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading));
  }

  getAssistFlags(): { abs: boolean; tcs: boolean; esc: boolean; slide: boolean } {
    return { abs: this.absActive, tcs: this.tcsActive, esc: this.escActive, slide: this.sliding };
  }

  /** RPM-ish 0–1 for audio / HUD. */
  getEngineRpmNorm(): number {
    return THREE.MathUtils.clamp(this.engineRpm, 0, 1);
  }

  getGearLabel(): string {
    return this.transmission.mode === 'auto'
      ? this.transmission.getAutoSelectorLabel()
      : this.transmission.getLabel();
  }

  /** v1.4.0: the engine's real rpm. */
  getEngineRpmDisplay(): number {
    return Math.round(this.engineRpmActual);
  }

  private syncMesh(): void {
    // Draw between the last two physics steps so 60/144 Hz displays both look smooth.
    const a = Math.min(1, this.stepAcc / PHYS_DT);
    if (!Number.isFinite(this.prevStepX) || !Number.isFinite(this.prevStepZ) || !Number.isFinite(this.prevStepHeading)) {
      this.prevStepX = this.position.x;
      this.prevStepZ = this.position.z;
      this.prevStepHeading = this.heading;
    }
    this.mesh.position.copy(this.position);
    this.mesh.position.x = this.prevStepX + (this.position.x - this.prevStepX) * a;
    this.mesh.position.z = this.prevStepZ + (this.position.z - this.prevStepZ) * a;
    this.mesh.rotation.order = 'YXZ';
    this.mesh.rotation.y = this.prevStepHeading + (this.heading - this.prevStepHeading) * a;
    // v1.4.0: body roll / pitch from the sprung-mass response (same signal that moves the load)
    const roll = THREE.MathUtils.clamp(this.sim.bodyRoll(), -0.12, 0.12);
    const pitch = THREE.MathUtils.clamp(this.sim.bodyPitch(), -0.08, 0.08);
    // Ground pitch: rotation.x > 0 tips the nose (+Z) down, so nose-up = negative.
    this.mesh.rotation.z = roll + this.groundRoll;
    this.mesh.rotation.x = pitch + this.groundPitch;
  }
}

function approach(current: number, target: number, maxDelta: number): number {
  if (current < target) return Math.min(current + maxDelta, target);
  return Math.max(current - maxDelta, target);
}
