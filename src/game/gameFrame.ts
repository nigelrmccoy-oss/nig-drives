import type { Input } from './input/Input';
import type { HUD } from './ui/HUD';
import type { DrivePanel } from './ui/DrivePanel';
import { nav, routeProgress, clearRoute } from './nav/route';
import { Vehicle } from './vehicles/Vehicle';
import type { TileManager, SurfaceSample } from './map/TileManager';
import { AP_PROFILES, type AutoDriver } from './nav/autopilot';
import { COMPOUNDS } from './tuning/compounds';
import { loadSettings } from './save/settings';
import { Environment } from './weather/Environment';

export interface GameFrameHost {
  input: Input;
  hud: HUD;
  drivePanel: DrivePanel;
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
  toggleAutopilot(): void;
  cycleAutopilotProfile(): void;
}

export function handlePanelKeys(g: GameFrameHost): void {
  if (g.input.consumePanelToggle()) g.drivePanel.toggle();
  if (g.input.consumeAutopilotToggle()) {
    g.toggleAutopilot();
    if (!g.autopilotOn) g.simSpeed = Math.min(g.simSpeed, 16);
  }
  if (g.input.consumeAutopilotProfile()) g.cycleAutopilotProfile();
}

export function handleSimSpeedKeys(g: GameFrameHost): void {
  if (g.input.consumeSimFaster()) {
    g.simSpeed = Math.min(g.simSpeed * 2, g.autopilotOn && nav.active ? 64 : 16);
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
        v.setPose(hit.x, hit.z, Vehicle.compassToYaw(b));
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
  }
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
