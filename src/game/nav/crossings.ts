export type CrossingId = 'gordie' | 'ambassador' | 'bluewater';

export const CROSSINGS: Record<CrossingId, { id: CrossingId; label: string; lat: number; lon: number }> = {
  gordie: {
    id: 'gordie',
    label: 'Gordie Howe International Bridge',
    lat: 42.2753,
    lon: -83.092,
  },
  ambassador: {
    id: 'ambassador',
    label: 'Ambassador Bridge',
    lat: 42.312,
    lon: -83.074,
  },
  bluewater: {
    id: 'bluewater',
    label: 'Blue Water Bridge',
    lat: 42.998,
    lon: -82.425,
  },
};

export const DEFAULT_CROSSING: CrossingId = 'gordie';

const STORAGE_KEY = 'nig-drives.crossing';

export function loadCrossing(): CrossingId | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw && (raw === 'gordie' || raw === 'ambassador' || raw === 'bluewater') ? raw : null;
}

export function saveCrossing(id: CrossingId): void {
  localStorage.setItem(STORAGE_KEY, id);
}
