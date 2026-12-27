import type { QualityLevel } from '../visuals/Quality';
/** Versioned save types for sandbox garage + driver profiles (career later). */

export type TransmissionModeSave = 'auto' | 'stick_seq' | 'stick_h';
export type PaintFinish = 'gloss' | 'metallic' | 'matte' | 'pearl';

/** Tyre compound ids — All-season is the baseline (existing tyre numbers). */
export type CompoundId =
  | 'eco'
  | 'comfort'
  | 'all_season'
  | 'sport'
  | 'sport_soft'
  | 'semi_slick'
  | 'slick_hard'
  | 'slick_soft'
  | 'winter'
  | 'rally';

export interface SetupSheet {
  // Fields unlock with parts; empty object = stock defaults from catalogue.
  rideHeightMm?: number;
  springRateFront?: number;
  springRateRear?: number;
  damperBumpFront?: number;
  damperBumpRear?: number;
  damperReboundFront?: number;
  damperReboundRear?: number;
  antiRollFront?: number;
  antiRollRear?: number;
  camberFrontDeg?: number;
  camberRearDeg?: number;
  toeFrontDeg?: number;
  toeRearDeg?: number;
  brakeBiasFrontPct?: number;
  finalDrive?: number;
  gearRatios?: number[];
  ballastKg?: number;
  ballastOffsetM?: number;
}

export type PartSlot =
  | 'intake'
  | 'exhaust'
  | 'ecu'
  | 'na_tune'
  | 'turbo'
  | 'intercooler'
  | 'flywheel'
  | 'clutch'
  | 'transmission'
  | 'diff'
  | 'driveshaft'
  | 'brakes'
  | 'suspension'
  | 'weight'
  | 'body_rigidity'
  | 'aero';

export interface GarageCar {
  id: string;
  modelId: string;
  modelRev: number;
  nickname: string;
  createdAt: string;
  updatedAt: string;
  paint: { body: string; accent?: string; finish: PaintFinish };
  tyres: { front: CompoundId; rear: CompoundId };
  parts: Partial<Record<PartSlot, { stage: number; variant?: string }>>;
  conversions?: { aspiration?: string; engine?: string; drivetrain?: string };
  setup: SetupSheet;
  assists: { abs: boolean; tcs: boolean; stability: boolean };
  transmission: TransmissionModeSave;
  odometerKm?: number;
  notes?: string;
  origin?: 'sandbox' | 'career';
}

export interface GarageDoc {
  schema: number;
  app: 'nig-drives';
  gameVersion: string;
  updatedAt: string;
  activeId: string | null;
  cars: GarageCar[];
}

export interface DriverProfile {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface DriversDoc {
  schema: number;
  app: 'nig-drives';
  gameVersion: string;
  updatedAt: string;
  activeId: string;
  drivers: DriverProfile[];
}

export interface GlobalSettings {
  schema: number;
  app: 'nig-drives';
  gameVersion: string;
  updatedAt: string;
  quality: QualityLevel;
  /** Defaults applied to newly added garage cars. */
  assistsDefault: { abs: boolean; tcs: boolean; stability: boolean };
  units: { speed: 'kmh' | 'mph'; temp: 'c' | 'f' };
  audio: { master: number; engine: number; ui: number };
  tutorialDone: boolean;
  lastCityId?: string;
  /** Download & cache scenery before a drive opens. */
  preloadScenery?: boolean;
  /** v1.6: nav home (start point option). */
  home?: { lat: number; lon: number; label: string };
  /** v1.7: where the last drive was (Continue on the start menu). */
  lastDrive?: { lat: number; lon: number; headingDeg: number; label: string; savedAt: string };
  /** Keyboard rebinds (action → primary KeyboardEvent.code). */
  bindings?: Record<string, string>;
  /** v1.5.0c: gamepad rebinds (PadAction → PadInput or null = unbound). Validated on read; see input/padBindings.ts. */
  padBindings?: Record<string, unknown>;
  /** v1.7: Gamepad.index to drive with; undefined or -1 = first connected pad. */
  padIndex?: number;
  /** v1.7: steering stick deadzone 0–0.3 (default 0.08). */
  steerDeadzone?: number;
  /** v1.7: steering response 0.5–2 (1 = linear, higher = quicker near centre). */
  steerSensitivity?: number;
  /** v1.7: Electron disk map cache cap in GB; 0 = unlimited (default 16). */
  mapCapGb?: number;
  /** v1.7: turn aerial imagery on when a drive starts. */
  aerialOnStart?: boolean;
  /** v1.7: first-drive hints already shown. */
  firstDriveHintsDone?: boolean;
  /** v1.7: when true, the driven car uses a fuel tank or battery and can run out; default false. */
  realisticFuel?: boolean;
  /** v1.8.1 Step 278: clock mode — 'cycle' (default, 0–1 day length), 'real' (device clock), 'set' (fixed clock time). */
  timeMode?: 'cycle' | 'real' | 'set';
  /** v1.8.1 Step 278: minutes from midnight used when timeMode is 'set'. */
  setTimeMinutes?: number;
  /** v1.8.1 Step 278: use live weather (Environment Canada GeoMet / api.weather.gov); default false. */
  useLiveWeather?: boolean;
}
