import type { Input } from './input/Input';
import type { HUD } from './ui/HUD';
import type { DrivePanel } from './ui/DrivePanel';
import type { Vehicle } from './vehicles/Vehicle';
import type { TileManager } from './map/TileManager';
import { nav, routeProgress, clearRoute } from './nav/route';
import { type SurfaceSample } from './map/TileManager';
import { AP_PROFILES, limitKmh, type AutoDriver } from './nav/autopilot';
import { COMPOUNDS } from './tuning/compounds';
import { loadSettings } from './save/settings';
import { Environment } from './weather/Environment';
import type { TelemetryPlus } from './ui/TelemetryPlus';
import type { Minimap } from './ui/Minimap';
import type { ChaseCamera } from './camera/ChaseCamera';
import type { NavScreen } from './ui/NavScreen';
import { SatelliteImagery } from './map/SatelliteImagery';
import { loadAssistPrefs, type AssistPrefs } from './ui/assistPrefs';
import { fetchStations } from './map/Stations';
import { CROSSINGS, loadCrossing } from './nav/crossings';

export interface GameFrameHost {
  input: Input;
  hud: HUD;
  drivePanel: DrivePanel;
  telemetryPlus: TelemetryPlus;
  minimap: Minimap;
  autopilotOn: boolean;
  simSpeed: number;
  slewOn: boolean;
  slewRateIdx: number;
  lastGroundY: number;
  signStreet: string;
  candStreet: string;
  candFor: number;
  offRouteFor: number;
  lastRerouteAt: number;
  env: Environment;
  panelAcc: number;
  autoDriver: AutoDriver;
  lastDriveAcc: number;
  hintAcc: number;
  chase: ChaseCamera;
  navScreen: NavScreen;
  aerialAutoDone: boolean;
  cycleWeather(): void;
  cycleTime(): void;
  applyAssists(a: AssistPrefs): void;
  toggleAutopilot(): void;
  cycleAutopilotProfile(): void;
  saveLastDrive(): void;
}

let simSpeedCap = 16;

/** Steps 262a/262b: nearby fuel/charge stations for the minimap (lat/lon kept so a floating-origin recentre stays correct). */
type NearbyStation = { lat: number; lon: number; kind: 'fuel' | 'charge'; label: string };
let nearbyStations: NearbyStation[] = [];
let stationsFetchAt = -Infinity;
let stationsFetchX = 0;
let stationsFetchZ = 0;
let stationsFetching = false;

function refreshNearbyStations(v: Vehicle, tiles: TileManager): void {
  const now = performance.now();
  const moved = Math.hypot(v.position.x - stationsFetchX, v.position.z - stationsFetchZ);
  if (stationsFetching || (now - stationsFetchAt < 20_000 && moved < 1000)) return;
  stationsFetching = true;
  stationsFetchAt = now;
  stationsFetchX = v.position.x;
  stationsFetchZ = v.position.z;
  const ll = tiles.origin.toLatLon(v.position.x, v.position.z);
  fetchStations(ll, 3000)
    .then((list) => {
      if (!list.length) return; // Overpass down or nothing returned: keep the last list
      nearbyStations = list
        .filter((st) => st.lat !== 0 || st.lon !== 0)
        .map((st) => ({ lat: st.lat, lon: st.lon, kind: st.kind, label: st.name || st.brand || (st.kind === 'fuel' ? 'Fuel' : 'Charging') }));
    })
    .catch(() => undefined)
    .finally(() => {
      stationsFetching = false;
    });
}

function nearbyStationsLocal(tiles: TileManager): { x: number; z: number; kind: 'fuel' | 'charge'; label: string }[] {
  return nearbyStations.map((st) => {
    const p = tiles.origin.toLocal(st.lat, st.lon);
    return { x: p.x, z: p.z, kind: st.kind, label: st.label };
  });
}

/** Step 254b: pause autopilot once near the chosen border crossing. */
let borderPauseId: string | null = null;
let borderPauseArmed = true;

function pauseAutopilotAtBorder(g: GameFrameHost, v: Vehicle, tiles: TileManager): void {
  const id = loadCrossing();
  if (!id) return;
  const crossing = CROSSINGS[id];
  if (!crossing) return;
  if (borderPauseId !== id) {
    borderPauseId = id;
    borderPauseArmed = true;
  }
  const p = tiles.origin.toLocal(crossing.lat, crossing.lon);
  const dist = Math.hypot(v.position.x - p.x, v.position.z - p.z);
  if (dist > 2000) {
    borderPauseArmed = true;
    return;
  }
  if (!borderPauseArmed || dist > 400) return;
  if (!g.autopilotOn || !nav.active) return;
  g.autopilotOn = false;
  borderPauseArmed = false;
  g.hud.setStatus('Border crossing — press O to continue');
  g.hud.setAutopilot(false, AP_PROFILES[g.autoDriver.profile].label);
}

export function handlePanelKeys(g: GameFrameHost): void {
  if (g.input.consumePanelToggle()) g.drivePanel.toggle();
  if (g.input.consumeAutopilotToggle()) {
    g.toggleAutopilot();
    if (!g.autopilotOn) {
      simSpeedCap = 16;
      g.simSpeed = Math.min(g.simSpeed, simSpeedCap);
    }
  }
  if (g.input.consumeAutopilotProfile()) g.cycleAutopilotProfile();
}

export function handleSimSpeedKeys(g: GameFrameHost): void {
  if (g.input.consumeSimFaster()) {
    g.simSpeed = Math.min(g.simSpeed * 2, g.autopilotOn && nav.active ? simSpeedCap : 16);
    g.hud.setStatus(`Sim speed ${g.simSpeed}×`);
  }
  if (g.input.consumeSimSlower()) {
    g.simSpeed = Math.max(g.simSpeed / 2, 1);
    if (g.simSpeed > 16 && !g.autopilotOn && !nav.active) g.simSpeed = 16;
    g.hud.setStatus(`Sim speed ${g.simSpeed}×`);
  }
}

export const SLEW_RATES = [1, 3, 10, 30, 100, 300, 1000, 2000];

export function handleSlewKeys(g: GameFrameHost, v: Vehicle, tiles: TileManager): void {
  if (g.input.consumeSlewToggle()) {
    if (g.autopilotOn) {
      g.hud.setStatus('Turn autopilot off first');
    } else if (g.slewOn) {
      const hit = tiles.roadIndex.nearest(v.position.x, v.position.z, 60, (l) => l.structure === 'ground');
      if (!hit) {
        g.hud.setStatus('No road nearby (60 m)');
      } else {
        const p0 = hit.line.points[hit.i];
        const p1 = hit.line.points[hit.i + 1];
        const dx = p1.x - p0.x;
        const dz = p1.z - p0.z;
        let b = Math.atan2(dx, -dz);
        const cur = v.getCompassHeading();
        const diff = Math.abs(b - cur);
        if (diff > Math.PI / 2 || diff < -Math.PI / 2) {
          b += Math.PI;
        }
        v.setPose(hit.x, hit.z, (v as any).compassToYaw(b));
        v.position.y = hit.y;
        v.mesh.position.y = hit.y;
        g.lastGroundY = hit.y;
        g.slewOn = false;
        g.hud.setStatus('Slew off');
      }
    } else {
      g.slewOn = true;
      g.hud.setStatus(`SLEW ${SLEW_RATES[g.slewRateIdx]} m/s`);
    }
  }
  if (g.input.consumeSlewFaster()) {
    g.slewRateIdx = Math.min(g.slewRateIdx + 1, SLEW_RATES.length - 1);
    g.hud.setStatus(`SLEW ${SLEW_RATES[g.slewRateIdx]} m/s`);
  }
  if (g.input.consumeSlewSlower()) {
    g.slewRateIdx = Math.max(g.slewRateIdx - 1, 0);
    g.hud.setStatus(`SLEW ${SLEW_RATES[g.slewRateIdx]} m/s`);
  }
}

export function updateNavHud(g: GameFrameHost, v: Vehicle, tiles: TileManager, dt: number): void {
  const navHit = tiles.roadIndex.nearest(v.position.x, v.position.z, 12);
  const street = navHit ? (navHit.line.name ?? navHit.line.ref ?? '') : '';
  if (street && street !== g.signStreet) {
    if (street === g.candStreet) {
      g.candFor += dt;
    } else {
      g.candStreet = street;
      g.candFor = 0;
    }
    if (g.candFor >= 1 && g.signStreet) {
      g.hud.showTurnSign(street);
      g.signStreet = street;
    }
  } else if (street === g.signStreet) {
    g.candFor = 0;
  }
  g.hud.setNav(v.getCompassHeading(), street);
  // Step 273: posted OSM maxspeed of the road under the car (null when untagged)
  const postedKmh = navHit?.line.spec?.maxKmh;
  g.hud.setSpeedLimit(typeof postedKmh === 'number' && Number.isFinite(postedKmh) && postedKmh > 0 ? postedKmh : null);
  const prog = routeProgress(v.position.x, v.position.z);
  if (prog === null) {
    g.hud.clearGuidance();
  } else {
    g.hud.setGuidance(prog.nextText, prog.distToNextM, prog.remainingM, prog.remainingM / Math.max(5, v.speed));
    if (prog.offRouteM > 40) {
      g.offRouteFor += dt;
    } else {
      g.offRouteFor = 0;
    }
    if (g.offRouteFor > 5 && performance.now() - g.lastRerouteAt > 10_000) {
      g.lastRerouteAt = performance.now();
      g.offRouteFor = 0;
      g.hud.setStatus('Rerouting…');
      clearRoute();
    }
    if (prog.remainingM < 15) {
      clearRoute();
      g.hud.clearGuidance();
      g.hud.setStatus('Arrived');
      if (g.autopilotOn && v.speed < 1) {
        g.autopilotOn = false;
        g.hud.setStatus('Arrived — autopilot off');
      }
    }
    // Update sim speed cap based on remaining distance
    if (nav.active && nav.cum.length > 0) {
      const remainingM = nav.cum[nav.cum.length - 1] - nav.cum[nav.lastIndex];
      if (g.autopilotOn) {
        if (remainingM > 50000) {
          simSpeedCap = 256;
        } else if (remainingM < 20000) {
          simSpeedCap = 64;
          if (g.simSpeed > simSpeedCap) g.simSpeed = simSpeedCap;
        }
      } else {
        simSpeedCap = 16;
        if (g.simSpeed > simSpeedCap) g.simSpeed = simSpeedCap;
      }
    }
  }
  const prog2 = routeProgress(v.position.x, v.position.z);
  const limitHit = tiles.roadIndex.nearest(v.position.x, v.position.z, 12);
  g.navScreen.update({
    x: v.position.x,
    z: v.position.z,
    heading: v.getCompassHeading(),
    speedKmh: v.getSpeedKmh(),
    lines: [tiles.getCenterlines()],
    route: nav.active ? nav.points : null,
    fromIndex: nav.lastIndex,
    dest: nav.destLabel,
    next: prog2 ? prog2.nextText : '',
    nextM: prog2 ? prog2.distToNextM : 0,
    remainingM: prog2 ? prog2.remainingM : 0,
    etaS: prog2 ? prog2.remainingM / Math.max(5, v.speed) : 0,
    street,
    limitKmh: limitHit ? limitKmh(limitHit.line.highway, limitHit.line.spec?.maxKmh) : null,
    autopilot: g.autopilotOn ? 'Autopilot: ' + AP_PROFILES[g.autoDriver.profile].label : '',
  });
}

export function updateDrivePanel(g: GameFrameHost, dt: number, v: Vehicle, tiles: TileManager, surface: SurfaceSample): void {
  g.hud.setAssists(v.getAssistFlags());
  g.hud.setTyreTemps(v.sim.wheels.map((w) => w.tempC), COMPOUNDS[v.compoundId as keyof typeof COMPOUNDS]?.label ?? v.compoundId, loadSettings().units.temp);
  g.hud.setSurface(surface.label, surface.grip);
  g.hud.setTime(g.env.getTimeLabel(), g.env.timePaused, g.env.getDayLengthMinutes());
  g.panelAcc += dt;
  if (g.panelAcc >= 0.25 && g.drivePanel.isOpen()) {
    g.panelAcc = 0;
    const left = nav.active ? nav.cum[nav.cum.length - 1] - nav.cum[nav.lastIndex] : 0;
    g.drivePanel.update({
      stats: [
        Math.round(v.getSpeedKmh()) + ' km/h · gear ' + v.getGearLabel(),
        'Sim speed ' + g.simSpeed + '× · map tiles loading ' + tiles.pendingTiles(),
      ],
      navText: nav.active ? 'To ' + nav.destLabel + ': ' + (left / 1000).toFixed(1) + ' km left' : 'No route',
      autopilotOn: g.autopilotOn,
      profileLabel: AP_PROFILES[g.autoDriver.profile].label,
    });
  }
}

export function updateHints(g: GameFrameHost, dt: number, v: Vehicle, tiles: TileManager): void {
  g.lastDriveAcc += dt;
  if (g.lastDriveAcc >= 10) {
    g.lastDriveAcc = 0;
    g.saveLastDrive();
  }
  g.hintAcc += dt;
  if (g.hintAcc >= 0.25) {
    g.hintAcc = 0;
    const c = v.getCompassHeading();
    const forwardX = Math.sin(c);
    const forwardZ = Math.cos(c);
    const rightX = Math.cos(c);
    const rightZ = Math.sin(c);
    const aheadX = v.position.x + forwardX * 30;
    const aheadZ = v.position.z + forwardZ * 30;
    const leftX = aheadX + rightX * 15;
    const leftZ = aheadZ + rightZ * 15;
    const rightX2 = aheadX - rightX * 15;
    const rightZ2 = aheadZ - rightZ * 15;
    const leftHit = tiles.roadIndex.nearest(leftX, leftZ, 8);
    const rightHit = tiles.roadIndex.nearest(rightX2, rightZ2, 8);
    const leftName = leftHit ? (leftHit.line.name ?? leftHit.line.ref ?? '') : '';
    const rightName = rightHit ? (rightHit.line.name ?? rightHit.line.ref ?? '') : '';
    if (leftName !== g.signStreet && rightName !== g.signStreet) {
      g.hud.setSideHints(leftName, rightName);
    }
  }
}

export function updateTelemetryAndMinimap(g: GameFrameHost, dt: number, v: Vehicle, tiles: TileManager, lines: ReturnType<TileManager['getCenterlines']>): void {
  const showBoost =
    v.spec.id.includes('tdi') || v.spec.id.includes('vr6');
  g.hud.setTelemetry({
    rpm: v.getEngineRpmDisplay(),
    rpmNorm: v.getEngineRpmNorm(),
    gear: v.getGearLabel(),
    engineName: v.spec.variantLabel,
    throttle: v.throttleInput,
    brake: v.brakeInput,
    boost: v.boost,
    coolant: v.coolant,
    showBoost,
    ev: v.getEvTelemetry(),
  });
  g.telemetryPlus.update(dt, v);

  pauseAutopilotAtBorder(g, v, tiles);
  refreshNearbyStations(v, tiles);
  g.minimap.draw(lines, v.position.x, v.position.z, v.getCompassHeading(), nav.active ? nav.points : undefined, tiles.loadingBounds(), nearbyStationsLocal(tiles));
}

export function handleToggleKeys(g: GameFrameHost, tiles: TileManager): void {
  if (g.input.consumeCameraToggle()) {
    g.chase.toggle();
    g.hud.setCameraMode(g.chase.mode);
  }
  if (!g.aerialAutoDone && tiles.sat.available) {
    g.aerialAutoDone = true;
    if (loadSettings().aerialOnStart && !tiles.sat.enabled) {
      tiles.sat.setEnabled(true);
      g.hud.setImageryAttribution(tiles.sat.attribution);
    }
  }
  if (g.input.consumeImageryToggle()) {
    const sat = tiles.sat;
    if (!sat.available) {
      g.hud.setStatus(SatelliteImagery.token() ? 'Satellite imagery unavailable (offline or key rejected)' : 'Aerial imagery: no Ontario coverage here and no VITE_CESIUM_ION_TOKEN in .env.local');
    } else {
      sat.setEnabled(!sat.enabled);
      g.hud.setImageryAttribution(sat.enabled ? sat.attribution : '');
      g.hud.setStatus(sat.enabled ? 'Aerial ground on (no labels)' : 'Aerial ground off');
    }
  }
  if (g.input.consumeWeatherCycle()) g.cycleWeather();
  if (g.input.consumeTimeCycle()) g.cycleTime();
  if (g.input.consumeTimePause()) {
    g.env.toggleTimePause();
    g.hud.setTime(g.env.getTimeLabel(), g.env.timePaused, g.env.getDayLengthMinutes());
  }
  if (g.input.consumeAssistToggle()) {
    // v1.4.1: F1 = all assists off, or all back on if any is off; the panel stays on the HUD button.
    const cur = loadAssistPrefs();
    const anyOn = cur.abs || cur.tcs || cur.stability;
    g.applyAssists({ abs: !anyOn, tcs: !anyOn, stability: !anyOn });
  }
  if (g.input.consumeTelemetryPlus()) g.telemetryPlus.toggle();
  if (g.input.consumeMapToggle()) g.minimap.toggle();
}
