/**
 * Astronomical sun and moon position from date, time and lat/lon (Step 274).
 * Values are computed from standard low-precision formulas, not measured.
 *
 * Sun: NOAA Solar Calculator equations
 *   https://gml.noaa.gov/grad/solcalc/solareqns.PDF
 * Moon: Meeus, Astronomical Algorithms, low-precision lunar longitude/latitude
 *   (periodic terms as summarised at https://en.wikipedia.org/wiki/Position_of_the_Moon)
 */

export interface AstroPose {
  /** 0 = north, clockwise, radians. */
  azimuthRad: number;
  /** 0 = horizon, positive up, radians. */
  elevationRad: number;
}

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

function norm360(d: number): number {
  return ((d % 360) + 360) % 360;
}

/** Julian day from a JS Date (UTC). */
function julianDay(when: Date): number {
  return when.getTime() / 86400000 + 2440587.5;
}

interface Equatorial {
  raDeg: number;
  decDeg: number;
}

interface SolarState extends Equatorial {
  /** Apparent ecliptic longitude, degrees. */
  lambdaDeg: number;
  meanAnomalyDeg: number;
  obliquityDeg: number;
  eqTimeMin: number;
}

function solarState(jd: number): SolarState {
  const t = (jd - 2451545) / 36525;
  const l0 = norm360(280.46646 + t * (36000.76983 + t * 0.0003032));
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const c =
    Math.sin(m * DEG) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m * DEG) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m * DEG) * 0.000289;
  const trueLong = l0 + c;
  const omega = 125.04 - 1934.136 * t;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG);
  const seconds = 21.448 - t * (46.815 + t * (0.00059 - t * 0.001813));
  const eps0 = 23 + (26 + seconds / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * DEG);
  const ra = Math.atan2(Math.cos(eps * DEG) * Math.sin(lambda * DEG), Math.cos(lambda * DEG)) * RAD;
  const dec = Math.asin(Math.sin(eps * DEG) * Math.sin(lambda * DEG)) * RAD;
  const y = Math.tan((eps / 2) * DEG) ** 2;
  const eqTime =
    4 *
    RAD *
    (y * Math.sin(2 * l0 * DEG) -
      2 * e * Math.sin(m * DEG) +
      4 * e * y * Math.sin(m * DEG) * Math.cos(2 * l0 * DEG) -
      0.5 * y * y * Math.sin(4 * l0 * DEG) -
      1.25 * e * e * Math.sin(2 * m * DEG));
  return { raDeg: norm360(ra), decDeg: dec, lambdaDeg: lambda, meanAnomalyDeg: m, obliquityDeg: eps, eqTimeMin: eqTime };
}

/** Greenwich mean sidereal time in degrees. */
function gmstDeg(jd: number): number {
  const t = (jd - 2451545) / 36525;
  return norm360(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * t * t - (t * t * t) / 38710000);
}

/** Equatorial → horizontal. Azimuth north-based, clockwise. */
function toHorizontal(eq: Equatorial, jd: number, latDeg: number, lonDeg: number): AstroPose {
  const ha = norm360(gmstDeg(jd) + lonDeg - eq.raDeg) * DEG;
  const lat = latDeg * DEG;
  const dec = eq.decDeg * DEG;
  const sinEl = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha);
  const el = Math.asin(Math.max(-1, Math.min(1, sinEl)));
  // Azimuth measured from south, westward, then shifted to north-based clockwise.
  const azSouth = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(dec) * Math.cos(lat));
  const az = norm360(azSouth * RAD + 180);
  return { azimuthRad: az * DEG, elevationRad: el };
}

export function sunPose(when: Date, latDeg: number, lonDeg: number): AstroPose {
  const jd = julianDay(when);
  return toHorizontal(solarState(jd), jd, latDeg, lonDeg);
}

interface MoonState extends Equatorial {
  lambdaDeg: number;
}

function moonState(jd: number): MoonState {
  const d = jd - 2451545;
  const lp = 218.316 + 13.176396 * d;
  const mMoon = (134.963 + 13.064993 * d) * DEG;
  const f = (93.272 + 13.22935 * d) * DEG;
  const sun = solarState(jd);
  const mSun = sun.meanAnomalyDeg * DEG;
  // Mean elongation moon − sun.
  const dEl = (lp - sun.lambdaDeg) * DEG;
  const lambda =
    lp +
    6.289 * Math.sin(mMoon) +
    1.274 * Math.sin(2 * dEl - mMoon) +
    0.658 * Math.sin(2 * dEl) +
    0.214 * Math.sin(2 * mMoon) -
    0.186 * Math.sin(mSun) -
    0.114 * Math.sin(2 * f);
  const beta =
    5.128 * Math.sin(f) +
    0.281 * Math.sin(mMoon + f) +
    0.278 * Math.sin(mMoon - f) +
    0.173 * Math.sin(2 * dEl - f);
  const eps = sun.obliquityDeg * DEG;
  const l = lambda * DEG;
  const b = beta * DEG;
  const ra = Math.atan2(Math.sin(l) * Math.cos(eps) - Math.tan(b) * Math.sin(eps), Math.cos(l)) * RAD;
  const dec = Math.asin(Math.sin(b) * Math.cos(eps) + Math.cos(b) * Math.sin(eps) * Math.sin(l)) * RAD;
  return { raDeg: norm360(ra), decDeg: dec, lambdaDeg: norm360(lambda) };
}

export function moonPose(when: Date, latDeg: number, lonDeg: number): AstroPose {
  const jd = julianDay(when);
  return toHorizontal(moonState(jd), jd, latDeg, lonDeg);
}

const PHASE_NAMES = [
  'New',
  'Waxing crescent',
  'First quarter',
  'Waxing gibbous',
  'Full',
  'Waning gibbous',
  'Last quarter',
  'Waning crescent',
] as const;

/** fraction 0 new … 1 full … 0 (illuminated fraction of the disc); name one of the 8 phases. */
export function moonPhase(when: Date): { fraction: number; name: string } {
  const jd = julianDay(when);
  const moon = moonState(jd);
  const sun = solarState(jd);
  const elong = norm360(moon.lambdaDeg - sun.lambdaDeg);
  const fraction = (1 - Math.cos(elong * DEG)) / 2;
  const idx = Math.floor(norm360(elong + 22.5) / 45) % 8;
  return { fraction, name: PHASE_NAMES[idx] };
}
