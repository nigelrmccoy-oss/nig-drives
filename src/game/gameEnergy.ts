import type { Vehicle } from './vehicles/Vehicle';
import type { TileManager } from './map/TileManager';
import type { HUD } from './ui/HUD';
import type { DriverInput } from './input/Input';
import { loadSettings } from './save/settings';
import { energySpecFor, type EnergySpec } from './energy/FuelSpec';
import { fetchStations, type Station } from './map/Stations';

/**
 * Step 266: realistic fuel/charge (Options toggle, off by default).
 * Petrol/diesel: own tank level consumed by distance x spec L/100 km.
 * EV: follows the existing Motor.ts SOC (no double counting).
 */
interface LocalStation { lat: number; lon: number; kind: 'fuel' | 'charge'; power: string | null }

const START_FRACTION = 0.8;
const STATION_RADIUS_M = 30;
const REFUEL_HOLD_S = 2;
const PUMP_L_PER_MIN = 30; // ESTIMATE
const DC_KW = 50; // ESTIMATE
const AC_KW = 7; // ESTIMATE

interface EnergyState {
  vehicle: Vehicle | null;
  spec: EnergySpec | null;
  capacity: number;
  level: number;
  lastX: number;
  lastZ: number;
  stations: LocalStation[];
  fetchAt: number;
  fetchX: number;
  fetchZ: number;
  fetching: boolean;
  holdS: number;
  emptySaid: boolean;
  wasOn: boolean;
}

const st: EnergyState = { vehicle: null, spec: null, capacity: 0, level: 0, lastX: 0, lastZ: 0, stations: [], fetchAt: -Infinity, fetchX: 0, fetchZ: 0, fetching: false, holdS: 0, emptySaid: false, wasOn: false };

function specFor(v: Vehicle): EnergySpec {
  const id = String(v.spec.id);
  if (v.ev) return energySpecFor('model3LrAwd');
  if (id.startsWith('bus')) return energySpecFor('transitBus');
  const s = energySpecFor('vwGolf');
  if (id.includes('tdi') || id.includes('diesel')) return { ...s, kind: 'diesel' };
  return s;
}

function capacityOf(spec: EnergySpec): number {
  if (spec.kind === 'electric') return spec.batteryKWh ?? 60;
  return spec.tankL ?? (spec.kind === 'diesel' ? 60 : 50);
}

function per100(spec: EnergySpec): number {
  if (spec.kind === 'electric') return spec.kWhPer100km ?? 18;
  return spec.litresPer100km ?? (spec.kind === 'diesel' ? 7 : 8);
}

function resetFor(v: Vehicle): void {
  st.vehicle = v;
  st.spec = specFor(v);
  st.capacity = capacityOf(st.spec);
  st.level = st.capacity * START_FRACTION;
  st.lastX = v.position.x;
  st.lastZ = v.position.z;
  st.holdS = 0;
  st.emptySaid = false;
}

function fraction(v: Vehicle): number {
  if (v.ev) return Math.max(0, Math.min(1, v.ev.soc));
  return st.capacity > 0 ? st.level / st.capacity : 0;
}

function refreshStations(v: Vehicle, tiles: TileManager): void {
  const now = performance.now();
  const moved = Math.hypot(v.position.x - st.fetchX, v.position.z - st.fetchZ);
  if (st.fetching || (now - st.fetchAt < 20_000 && moved < 1000)) return;
  st.fetching = true;
  st.fetchAt = now;
  st.fetchX = v.position.x;
  st.fetchZ = v.position.z;
  const ll = tiles.origin.toLatLon(v.position.x, v.position.z);
  fetchStations(ll, 3000)
    .then((list: Station[]) => {
      if (!list.length) return; // keep last list when Overpass is down
      st.stations = list.filter((s) => s.lat !== 0 || s.lon !== 0).map((s) => ({ lat: s.lat, lon: s.lon, kind: s.kind, power: s.power }));
    })
    .catch(() => undefined)
    .finally(() => {
      st.fetching = false;
    });
}

function parseKw(power: string | null): number | null {
  if (!power) return null;
  const m = /([0-9]+(?:\.[0-9]+)?)\s*(kw|w)?/i.exec(power);
  if (!m) return null;
  let kw = Number(m[1]);
  if (m[2] && m[2].toLowerCase() === 'w') kw /= 1000;
  return Number.isFinite(kw) && kw > 0 ? kw : null;
}

function chargeRate(power: string | null): { kw: number; label: string } {
  const kw = parseKw(power);
  if (kw !== null) return { kw, label: kw.toFixed(0) + ' kW' };
  if (power && /\bac\b|type\s*2|j1772/i.test(power)) return { kw: AC_KW, label: 'ESTIMATE ' + AC_KW + ' kW AC' };
  return { kw: DC_KW, label: 'ESTIMATE ' + DC_KW + ' kW DC' };
}

/** True when realistic fuel is on and the tank/battery is empty. */
export function energyIsEmpty(v: Vehicle): boolean {
  return !!loadSettings().realisticFuel && st.vehicle === v && fraction(v) <= 0.0005;
}

/** Driver input wrapper that ignores throttle (and reverse) and holds the brake when empty. */
export function emptyStopInput(src: DriverInput): DriverInput {
  return {
    get forward() { return false; },
    get back() { return false; },
    get left() { return src.left; },
    get right() { return src.right; },
    get brake() { return true; },
    get clutch() { return src.clutch; },
    get steer() { return src.steer; },
    get throttle() { return 0; },
    get brakeAxis() { return 1; },
    get analog() { return src.analog; },
    consumeGearUp: () => src.consumeGearUp(),
    consumeGearDown: () => src.consumeGearDown(),
    consumeAutoSelector: () => src.consumeAutoSelector(),
    consumeHGear: () => src.consumeHGear(),
  };
}

export function updateEnergy(v: Vehicle, tiles: TileManager, hud: HUD, dt: number, brakeHeld: boolean): void {
  if (!loadSettings().realisticFuel) {
    if (st.wasOn) {
      hud.setEnergy(null);
      st.wasOn = false;
    }
    st.vehicle = null;
    return;
  }
  st.wasOn = true;
  if (st.vehicle !== v) resetFor(v);
  const spec = st.spec!;
  refreshStations(v, tiles);

  // distance moved since last frame (ignore teleports / resets)
  const d = Math.hypot(v.position.x - st.lastX, v.position.z - st.lastZ);
  st.lastX = v.position.x;
  st.lastZ = v.position.z;
  if (!v.ev && d < 500) {
    st.level = Math.max(0, st.level - (d / 1000) * (per100(spec) / 100));
  }

  const wantKind = spec.kind === 'electric' ? 'charge' : 'fuel';
  let near: LocalStation | null = null;
  for (const s of st.stations) {
    if (s.kind !== wantKind) continue;
    const p = tiles.origin.toLocal(s.lat, s.lon);
    if (Math.hypot(p.x - v.position.x, p.z - v.position.z) <= STATION_RADIUS_M) { near = s; break; }
  }
  const stopped = Math.abs(v.speed) < 0.5;
  let refuelMsg = '';
  if (near && stopped && brakeHeld && fraction(v) < 0.999) {
    st.holdS += dt;
    if (st.holdS >= REFUEL_HOLD_S) {
      if (v.ev) {
        const r = chargeRate(near.power);
        v.ev.soc = Math.min(1, v.ev.soc + (r.kw * dt) / 3600 / st.capacity);
        refuelMsg = 'Charging at ' + r.label;
      } else {
        st.level = Math.min(st.capacity, st.level + (PUMP_L_PER_MIN / 60) * dt);
        refuelMsg = 'Refuelling at ESTIMATE ' + PUMP_L_PER_MIN + ' L/min';
      }
    } else {
      refuelMsg = 'Hold brake to ' + (v.ev ? 'charge' : 'refuel') + '…';
    }
  } else {
    st.holdS = 0;
  }

  const f = fraction(v);
  const unit = spec.kind === 'electric' ? 'Battery ' : spec.kind === 'diesel' ? 'Diesel ' : 'Fuel ';
  const amount = spec.kind === 'electric' ? Math.round(f * 100) + '%' : (f * st.capacity).toFixed(1) + ' L';
  hud.setEnergy(unit + amount + (spec.estimate ? ' ESTIMATE' : ''));

  if (refuelMsg) {
    hud.setStatus(refuelMsg);
    if (f > 0.0005) st.emptySaid = false;
  } else if (f <= 0.0005) {
    if (!st.emptySaid) hud.setStatus('Empty — reach a fuel or charge station');
    st.emptySaid = true;
  } else {
    st.emptySaid = false;
  }
}
