import type { DriverInput } from '../input/Input';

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

function clamp<T>(value: T, min: T, max: T): T {
  return value < min ? min : value > max ? max : value;
}

export class AutoDriver implements DriverInput {
  forward = false;
  back = false;
  left = false;
  right = false;
  brake = false;
  clutch = false;
  steer = 0;
  throttle = 0;
  brakeAxis = 0;
  analog = true;
  profile: ApProfile = 'standard';
  stopDistM = Infinity;
  capKmh = Infinity;

  consumeGearUp(): boolean {
    return false;
  }

  consumeGearDown(): boolean {
    return false;
  }

  consumeAutoSelector(): boolean {
    return false;
  }

  consumeHGear(): number | null {
    return null;
  }

  drive(x: number, z: number, compass: number, speedMs: number, points: { x: number; z: number }[], fromIndex: number, roadLimitKmh: number, distToEndM: number): void {
    const p = AP_PROFILES[this.profile];
    const L = 60;
    let cum = 0;
    let i = fromIndex;
    let maxK = 0;
    while (i + 1 < points.length) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const dx = p1.x - p0.x;
      const dz = p1.z - p0.z;
      const segLen = Math.sqrt(dx * dx + dz * dz);
      if (cum + segLen >= L) break;
      const k = Math.abs(Math.atan2(dz, dx));
      if (k > maxK) maxK = k;
      cum += segLen;
      i++;
    }
    this.steer = pursuitSteer(x, z, compass, speedMs, points, fromIndex);
    const roadLimitMs = roadLimitKmh / 3.6 * p.limitMul;
    const curveLimit = Math.sqrt(p.latG * 9.81 / Math.max(maxK, 1e-4));
    const stopLimit = Math.sqrt(2 * 2.5 * Math.max(0, Math.min(distToEndM, this.stopDistM) - 5));
    let target = Math.min(roadLimitMs, curveLimit, stopLimit);
    target = Math.min(target, this.capKmh / 3.6);
    this.throttle = clamp((target - speedMs) * 0.3, 0, p.accel);
    this.brakeAxis = clamp((speedMs - target) * 0.25, 0, 1);
    this.forward = this.throttle > 0.5;
    this.brake = false;
  }
}

export function pursuitSteer(x: number, z: number, compass: number, speedMs: number, points: { x: number; z: number }[], fromIndex: number): number {
  const L = clamp(speedMs * 1.2, 6, 30);
  let cum = 0;
  let i = fromIndex;
  while (i + 1 < points.length) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const segLen = Math.sqrt(dx * dx + dz * dz);
    if (cum + segLen >= L) {
      const t = (L - cum) / segLen;
      const tx = p0.x + t * dx;
      const tz = p0.z + t * dz;
      const rightX = -dz;
      const rightZ = dx;
      const rightLen = Math.sqrt(rightX * rightX + rightZ * rightZ);
      const nx = rightX / rightLen;
      const nz = rightZ / rightLen;
      const targetX = tx + 1.8 * nx;
      const targetZ = tz + 1.8 * nz;
      const b = Math.atan2(targetX - x, -(targetZ - z));
      let alpha = b - compass;
      alpha = ((alpha + Math.PI) % (2 * Math.PI)) - Math.PI;
      const k = 2 * Math.sin(alpha) / L;
      return clamp(-k * 2.7 / 0.55, -1, 1);
    }
    cum += segLen;
    i++;
  }
  return 0;
}
