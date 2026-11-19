export type ApProfile = 'chill' | 'standard' | 'hurry';

export const AP_PROFILES: Record<ApProfile, { latG: number; accel: number; limitMul: number; label: string }> = {
  chill: { latG: 0.18, accel: 0.4, limitMul: 0.95, label: 'Chill' },
  standard: { latG: 0.25, accel: 0.7, limitMul: 1.0, label: 'Standard' },
  hurry: { latG: 0.35, accel: 1.0, limitMul: 1.1, label: 'Hurry' }
};

export const DEFAULT_LIMIT_KMH: Record<string, number> = {
  motorway: 100,
  trunk: 80,
  primary: 70,
  secondary: 60,
  tertiary: 50,
  unclassified: 50,
  residential: 40,
  living_street: 20,
  service: 20,
  motorway_link: 60,
  trunk_link: 60,
  primary_link: 50,
  secondary_link: 50,
  tertiary_link: 40
};

export function limitKmh(highway: string, maxKmh?: number): number {
  if (typeof maxKmh === 'number' && isFinite(maxKmh) && maxKmh > 0) {
    return maxKmh;
  }
  return DEFAULT_LIMIT_KMH[highway] ?? 50;
}
