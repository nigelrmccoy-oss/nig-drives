import { type Vehicle } from './vehicles/Vehicle';
import { type TileManager } from './map/TileManager';
import { type HUD } from './ui/HUD';
import { type Minimap } from './ui/Minimap';
import { type DrivePanel } from './ui/DrivePanel';
import { type AutoDriver, AP_PROFILES } from './nav/autopilot';
import { nav, setRoute } from './nav/route';
import { geocode, fetchRoute, hasTomTomKey } from './nav/tomtom';
import { nearestPlace } from './cities';
import { saveSettings } from './save/settings';

export interface GameNavHost {
  vehicle: Vehicle | null;
  tiles: TileManager | null;
  hud: HUD;
  minimap: Minimap;
  drivePanel: DrivePanel;
  autoDriver: AutoDriver;
  autopilotOn: boolean;
  slewOn: boolean;
  planRoute(query: string): Promise<void>;
  toggleAutopilot(): void;
  cycleAutopilotProfile(): void;
  saveLastDrive(): void;
}

/** v1.7 playtest: geocode near the car, route with TomTom, show it on the HUD and minimap. */
export async function planRoute(game: GameNavHost, query: string): Promise<void> {
  const v = game.vehicle;
  const tiles = game.tiles;
  if (!v || !tiles) return;
  if (!hasTomTomKey()) {
    game.hud.setStatus('Navigation needs VITE_TOMTOM_API_KEY in .env.local');
    return;
  }
  try {
    const here = tiles.origin.toLatLon(v.position.x, v.position.z);
    game.hud.setStatus('Finding ' + query + '…');
    const hits = await geocode(query, here);
    if (!hits.length) {
      game.hud.setStatus('No address found near you, try adding the city');
      return;
    }
    const dest = hits[0];
    const route = await fetchRoute(here, dest);
    if (!route || route.points.length < 2) {
      game.hud.setStatus('No route to ' + dest.label);
      return;
    }
    if (game.tiles !== tiles) return;
    setRoute(
      route.points.map((p) => {
        const l = tiles.origin.toLocal(p.lat, p.lon);
        return { x: l.x, z: l.z };
      }),
      route.instructions,
      dest.label,
    );
    tiles.prefetchRoute(nav.points);
    game.hud.setStatus('Route to ' + dest.label + ': ' + (route.lengthM / 1000).toFixed(1) + ' km · O for autopilot');
  } catch (err) {
    if (!hasTomTomKey()) {
      game.hud.setStatus('Navigation needs VITE_TOMTOM_API_KEY in .env.local');
    } else {
      game.hud.setStatus('Route unavailable (offline?)');
    }
  }
}

/** v1.7: O key and the Drive panel. */
export function toggleAutopilot(game: GameNavHost): void {
  if (!game.autopilotOn && !nav.active) {
    game.hud.setStatus('Autopilot needs a route: press Tab and set a destination');
    return;
  }
  game.autopilotOn = !game.autopilotOn;
  game.hud.setAutopilot(game.autopilotOn, AP_PROFILES[game.autoDriver.profile].label);
  game.hud.setStatus(game.autopilotOn ? 'Autopilot on (' + AP_PROFILES[game.autoDriver.profile].label + ')' : 'Autopilot off');
}

/** v1.7: K key and the Drive panel. */
export function cycleAutopilotProfile(game: GameNavHost): void {
  const order = Object.keys(AP_PROFILES) as Array<keyof typeof AP_PROFILES>;
  game.autoDriver.profile = order[(order.indexOf(game.autoDriver.profile) + 1) % order.length];
  game.hud.setAutopilot(game.autopilotOn, AP_PROFILES[game.autoDriver.profile].label);
  game.hud.setStatus('Autopilot profile: ' + AP_PROFILES[game.autoDriver.profile].label);
}

/** v1.7: remember where the car is, for Continue on the start menu. */
export function saveLastDrive(game: GameNavHost): void {
  const v = game.vehicle;
  const tiles = game.tiles;
  if (!v || !tiles || game.slewOn || !Number.isFinite(v.position.x) || !Number.isFinite(v.position.z)) return;
  const ll = tiles.origin.toLatLon(v.position.x, v.position.z);
  const near = nearestPlace(ll.lat, ll.lon);
  saveSettings({ lastDrive: { lat: ll.lat, lon: ll.lon, headingDeg: (v.getCompassHeading() * 180) / Math.PI, label: near ? near.name : ll.lat.toFixed(3) + ', ' + ll.lon.toFixed(3), savedAt: new Date().toISOString() } });
}
