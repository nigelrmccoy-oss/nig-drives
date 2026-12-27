import * as THREE from 'three';
import type { BuildingBuilder } from './BuildingBuilder';
import { GeoOrigin, latLonToTile, tileBounds } from './geo';
import type { OsmWay } from './OverpassClient';
import type { RoadBuilder, RoadCenterline } from './RoadBuilder';
import type { RoadIndex } from './RoadIndex';
import type { ProfileEnv } from './RoadProfile';
import { disposeGroup, type TileEntry } from './TileManager';

export interface TileFallbackHost {
  readonly origin: GeoOrigin;
  readonly roadIndex: RoadIndex;
  scene: THREE.Scene;
  builder: RoadBuilder;
  buildings: BuildingBuilder;
  tiles: Map<string, TileEntry>;
  centerlines: RoadCenterline[];
  provisionalSamples: number;
  fallbackBuilt: boolean;
  usedOfflineFallback: boolean;
  disposed: boolean;
  maskWaysAgainstWater(ways: OsmWay[]): OsmWay[];
  profileEnv(): ProfileEnv;
  groundAtFn(): (lat: number, lon: number) => number;
  collectFootprints(entry: TileEntry): void;
  rebuildCenterlineIndex(): void;
}

export async function applyTileFallback(
  host: TileFallbackHost,
  entry: TileEntry,
  heightAt: (lat: number, lon: number) => number,
): Promise<void> {
  if (entry.cancelled || host.disposed) return;
  entry.usedFallback = true;
  const ways = host.maskWaysAgainstWater(makeGridWaysForTile(entry.tx, entry.ty));
  entry.ways = ways;
  entry.buildings = [];
  entry.fillCount = 160;
  entry.fillSeed = entry.tx * 997 + entry.ty * 131 + 7;
  const before = host.provisionalSamples;
  void heightAt;
  // P3: yields between ways so a 5×5 offline grid doesn't stall the frame
  const fixed = ways.map((w) => (w.tags.surface ? w : { ...w, tags: { ...w.tags, surface: 'asphalt' } }));
  const { group, centerlines } = await host.builder.buildWaysAsync(fixed, host.profileEnv());
  if (entry.cancelled || host.disposed) {
    disposeGroup(group);
    return;
  }
  entry.centerlines = centerlines;
  host.roadIndex.add(centerlines);
  entry.group.add(group);
  const fill = host.buildings.buildFillers(centerlines, host.origin, host.groundAtFn(), {
    maxCount: entry.fillCount,
    seed: entry.fillSeed,
  });
  entry.group.add(fill);
  host.collectFootprints(entry);
  entry.provisional = host.provisionalSamples > before;
  host.scene.add(entry.group);
  host.rebuildCenterlineIndex();
}

export function makeGridWaysForTile(tx: number, ty: number): OsmWay[] {
  const b = tileBounds(tx, ty);
  const ways: OsmWay[] = [];
  let id = 900000 + ((tx % 2000) + 2000) * 100 + ((ty % 2000) + 2000);
  // Short city-block segments (~80–110 m) — never one mega-span across the tile.
  // Mix primary/secondary/residential so lane dashes + curbs are exercised.
  const blocks = 6;
  const lats: number[] = [];
  const lons: number[] = [];
  for (let i = 0; i <= blocks; i++) {
    const u = i / blocks;
    lats.push(b.south + (b.north - b.south) * u);
    lons.push(b.west + (b.east - b.west) * u);
  }
  const EW_NAMES = ['Fallback Ave', 'Grid Blvd', 'Offline St', 'Ribbon Rd', 'Curb Way', 'Lane Ct', 'Mark Dr'];
  const NS_NAMES = ['North Grid', 'Center Ave', 'South Park', 'West Line', 'East Row', 'Block St', 'Plaza Rd'];
  for (let i = 0; i <= blocks; i++) {
    // Every 3rd E–W is primary (wider, lanes+curbs); else secondary / residential
    const highwayEw =
      i === Math.floor(blocks / 2) ? 'primary' : i % 3 === 0 ? 'secondary' : 'residential';
    const nameEw = EW_NAMES[i % EW_NAMES.length];
    for (let j = 0; j < blocks; j++) {
      ways.push({
        id: id++,
        tags: { highway: highwayEw, surface: 'asphalt', name: nameEw },
        geometry: [
          { lat: lats[i], lon: lons[j] },
          { lat: lats[i], lon: lons[j + 1] },
        ],
      });
      const highwayNs =
        i === Math.floor(blocks / 2) ? 'secondary' : i % 2 === 0 ? 'residential' : 'tertiary';
      ways.push({
        id: id++,
        tags: {
          highway: highwayNs,
          surface: 'asphalt',
          name: NS_NAMES[i % NS_NAMES.length],
        },
        geometry: [
          { lat: lats[j], lon: lons[i] },
          { lat: lats[j + 1], lon: lons[i] },
        ],
      });
    }
  }
  return ways;
}

export function hasAnyRoads(host: TileFallbackHost): boolean {
  return host.centerlines.length > 0;
}

export function buildFallbackGrid(host: TileFallbackHost): void {
  if (host.fallbackBuilt || host.disposed) return;
  host.fallbackBuilt = true;
  host.usedOfflineFallback = true;
  const { tx, ty } = latLonToTile(host.origin.lat, host.origin.lon);
  const ways: OsmWay[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      ways.push(...host.maskWaysAgainstWater(makeGridWaysForTile(tx + dx, ty + dy)));
    }
  }
  const before = host.provisionalSamples;
  const { group: roads, centerlines } = host.builder.buildWays(ways, host.profileEnv());
  host.roadIndex.add(centerlines);
  const fill = host.buildings.buildFillers(centerlines, host.origin, host.groundAtFn(), {
    maxCount: 200,
    seed: tx * 17 + ty * 31,
  });
  const group = new THREE.Group();
  group.add(roads);
  group.add(fill);
  host.scene.add(group);
  const fbEntry: TileEntry = {
    key: 'fallback',
    tx,
    ty,
    group,
    loading: false,
    centerlines,
    wayIds: [],
    buildingIds: [],
    usedFallback: true,
    cancelled: false,
    ways,
    buildings: [],
    provisional: host.provisionalSamples > before,
    rebuilding: false,
    fillCount: 200,
    fillSeed: tx * 17 + ty * 31,
    reheights: 0,
  };
  host.collectFootprints(fbEntry);
  host.tiles.set('fallback', fbEntry);
  host.rebuildCenterlineIndex();
}
