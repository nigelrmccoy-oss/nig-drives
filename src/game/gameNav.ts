import { type Vehicle } from './vehicles/Vehicle';
import { type TileManager } from './map/TileManager';
import { type HUD } from './ui/HUD';
import { type Minimap } from './ui/Minimap';
import { type DrivePanel } from './ui/DrivePanel';
import { type AutoDriver, AP_PROFILES } from './nav/autopilot';
import { nav, setRoute } from './nav/route';
import { geoKey, routeKey, getCachedGeocode, putCachedGeocode, getCachedRoute, putCachedRoute, type RouteCacheEntry } from './nav/navCache';
import { geocode as overpassGeocode, nominatimSearch, reverseGeocode } from './nav/overpassSearch';
import { fetchOsmRoute } from './nav/osmRoute';
import { geocode as tomtomGeocode, fetchRoute, hasTomTomKey } from './nav/tomtom';
import { nearestPlace } from './cities';
import { loadSettings, saveSettings } from './save/settings';
import { CROSSINGS } from './nav/crossings';
import { loadCrossing } from './nav/crossings';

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

/** Plan a route: geocode (cache, Overpass, Nominatim, TomTom if keyed), route (cache, local router, TomTom if keyed), show it on the HUD and minimap. */
export async function planRoute(game: GameNavHost, query: string): Promise<void> {
  const v = game.vehicle;
  const tiles = game.tiles;
  if (!v || !tiles) return;
  try {
    const here = tiles.origin.toLatLon(v.position.x, v.position.z);
    game.hud.setStatus('Finding ' + query + '…');
    const gk = geoKey(query, here);
    const cachedGeo = await getCachedGeocode(gk);
    let dest: { lat: number; lon: number };
    let destLabel: string;
    if (cachedGeo && cachedGeo.hits.length > 0) {
      dest = { lat: cachedGeo.hits[0].lat, lon: cachedGeo.hits[0].lon };
      destLabel = cachedGeo.hits[0].display_name;
    } else {
      let hits: { lat: number; lon: number; label: string }[] = await overpassGeocode(query, here);
      if (!hits.length) hits = await nominatimSearch(query);
      if (!hits.length && hasTomTomKey()) hits = await tomtomGeocode(query, here);
      if (!hits.length) {
        game.hud.setStatus('No address found near you, try adding the city');
        return;
      }
      dest = { lat: hits[0].lat, lon: hits[0].lon };
      destLabel = hits[0].label;
      await putCachedGeocode(gk, { fmt: 'geo:v1', hits: hits.map((h) => ({ lat: h.lat, lon: h.lon, display_name: h.label })) });
    }
    let via: { lat: number; lon: number }[] | undefined;
    const crossing = loadCrossing();
    if (crossing) {
      via = [{ lat: CROSSINGS[crossing].lat, lon: CROSSINGS[crossing].lon }];
    }
    const rk = routeKey(here, { lat: dest.lat, lon: dest.lon }, via);
    let route: RouteCacheEntry | null = await getCachedRoute(rk);
    if (!route) {
      const live = (await fetchOsmRoute(here, { lat: dest.lat, lon: dest.lon }, via)) ?? (hasTomTomKey() ? await fetchRoute(here, { lat: dest.lat, lon: dest.lon }) : null);
      if (!live) {
        game.hud.setStatus('Router not up yet (local Valhalla)');
        return;
      }
      route = { ...live, fmt: 'route:v1', destLabel };
      await putCachedRoute(rk, route);
    }
    if (!route || route.points.length < 2) {
      const crossingName = crossing ? CROSSINGS[crossing].label : undefined;
      const status = crossingName ? `Route to ${route.destLabel} via ${crossingName}` : `Route to ${route.destLabel}`;
      game.hud.setStatus(status);
      return;
    }
    if (game.tiles !== tiles) return;
    setRoute(
      route.points.map((p) => {
        const l = tiles.origin.toLocal(p.lat, p.lon);
        return { x: l.x, z: l.z };
      }),
      route.instructions,
      route.destLabel,
    );
    tiles.prefetchRoute(nav.points);
    game.hud.setStatus('Route to ' + route.destLabel + ': ' + (route.lengthM / 1000).toFixed(1) + ' km · O for autopilot');
  } catch (err) {
    game.hud.setStatus('Route unavailable (offline?)');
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
  const raw = ll.lat.toFixed(3) + ', ' + ll.lon.toFixed(3);
  const headingDeg = (v.getCompassHeading() * 180) / Math.PI;
  saveSettings({ lastDrive: { lat: ll.lat, lon: ll.lon, headingDeg, label: near ? near.name : raw, savedAt: new Date().toISOString() } });
  // Step 268: when the gazetteer has nothing, name the spot via Overpass (gazetteer fallback inside placeNameAt)
  if (!near && lastNamedFor !== raw) {
    lastNamedFor = raw;
    void placeNameAt(ll.lat, ll.lon).then((name) => {
      if (!name) return;
      const cur = loadSettings().lastDrive;
      if (cur && Math.abs(cur.lat - ll.lat) < 0.01 && Math.abs(cur.lon - ll.lon) < 0.01) saveSettings({ lastDrive: { ...cur, label: name } });
    });
  }
}

/** Step 268: place name for a lat/lon — local Overpass reverse lookup, gazetteer fallback, null if neither knows. */
export async function placeNameAt(lat: number, lon: number): Promise<string | null> {
  try {
    const hit = await reverseGeocode(lat, lon);
    if (hit && hit.label) return hit.label.split(',')[0].trim() || hit.label;
  } catch {
    /* Overpass/Nominatim down: fall back to the gazetteer */
  }
  return nearestPlace(lat, lon)?.name ?? null;
}

let lastNamedFor = '';
