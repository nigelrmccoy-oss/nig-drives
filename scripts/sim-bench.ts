/**
 * v1.4.0 headless physics bench (no browser, no dependencies).
 * Build + run:  npx esbuild scripts/sim-bench.ts --bundle --platform=node --format=esm --outfile=<log dir>/sim-bench.mjs
 *               node <log dir>/sim-bench.mjs [vehicleId ...]
 * Flat dry asphalt, no wind, auto gearbox, assists at their defaults.
 */
import * as THREE from 'three';
import type { Input } from '../src/game/input/Input';
import { Vehicle, VEHICLE_SPECS, type VehicleId } from '../src/game/vehicles/Vehicle';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';

const FRAME = 1 / 60; // render frame; the vehicle steps itself at 120 Hz inside update()
const KMH = 1 / 3.6;
const G = 9.81;

class BenchInput {
  forward = false;
  back = false;
  left = false;
  right = false;
  brake = false;
  clutch = false;
  /** Analog channels (used from v1.4.0 M1; ignored by older builds). */
  steer = 0;
  throttle = 0;
  brakeAxis = 0;
  analog = false;
  consumeGearUp(): boolean { return false; }
  consumeGearDown(): boolean { return false; }
  consumeAutoSelector(): boolean { return false; }
  consumeHGear(): number | null { return null; }
  consumeCameraToggle(): boolean { return false; }
  consumeWeatherCycle(): boolean { return false; }
  consumeTimeCycle(): boolean { return false; }
  consumeTimePause(): boolean { return false; }
  consumeAssistToggle(): string | null { return null; }
  poll(): void {}
  dispose(): void {}
  setThrottle(t: number): void { this.throttle = t; this.forward = t > 0.5; }
  setBrake(b: number): void { this.brakeAxis = b; this.brake = b > 0.5; }
  setSteer(s: number): void { this.steer = s; this.left = s > 0.25; this.right = s < -0.25; }
}

const WEATHER = { weather: 'clear' as const, gripMul: 1, accelBrakeMul: 1 };
const ASPHALT = { roadFactor: 1, grip: 1, noise: 0 };

function makeCar(id: VehicleId): { v: Vehicle; inp: BenchInput } {
  const v = new Vehicle(VEHICLE_SPECS[id], new THREE.Group(), 'auto');
  v.setPose(0, 0, 0);
  v.setGroundContact(0, 0, 0, FRAME);
  return { v, inp: new BenchInput() };
}

function tick(v: Vehicle, inp: BenchInput): void {
  v.update(FRAME, inp as unknown as Input, WEATHER, ASPHALT);
}

interface AccelResult { t50: number; t100: number; t160: number; quarter: number; top: number; topAt: number; gearAt100: string; }

function accelRun(id: VehicleId): AccelResult {
  const { v, inp } = makeCar(id);
  inp.setThrottle(1);
  let t = 0;
  let dist = 0;
  const r: AccelResult = { t50: NaN, t100: NaN, t160: NaN, quarter: NaN, top: 0, topAt: 0, gearAt100: '-' };
  let lastGainT = 0;
  while (t < 240) {
    tick(v, inp);
    t += FRAME;
    dist += v.speed * FRAME;
    const kmh = v.getSpeedKmh();
    if (Number.isNaN(r.t50) && kmh >= 50) r.t50 = t;
    if (Number.isNaN(r.t100) && kmh >= 100) { r.t100 = t; r.gearAt100 = v.getGearLabel(); }
    if (Number.isNaN(r.t160) && kmh >= 160) r.t160 = t;
    if (Number.isNaN(r.quarter) && dist >= 402.3) r.quarter = t;
    if (kmh > r.top + 0.05) { r.top = kmh; r.topAt = t; lastGainT = t; }
    if (t - lastGainT > 20) break; // no longer gaining: that is the top speed
  }
  return r;
}

function brakeRun(id: VehicleId): { dist: number; time: number } {
  const { v, inp } = makeCar(id);
  inp.setThrottle(1);
  let t = 0;
  while (v.getSpeedKmh() < 103 && t < 120) { tick(v, inp); t += FRAME; }
  if (v.getSpeedKmh() < 103) return { dist: NaN, time: NaN };
  inp.setThrottle(0);
  inp.setBrake(1);
  // start the tape at exactly 100 km/h
  let dist = 0;
  let time = 0;
  let measuring = false;
  for (let i = 0; i < 60 * 30; i++) {
    tick(v, inp);
    if (!measuring && v.getSpeedKmh() <= 100) measuring = true;
    if (measuring) { dist += v.speed * FRAME; time += FRAME; }
    if (measuring && v.speed < 0.3) break;
  }
  return { dist, time };
}

/**
 * Constant-radius skidpad (200 ft / 61 m diameter). A steering controller holds the
 * radius while the target speed creeps up; the result is the highest lateral
 * acceleration held for 2 s with the path still on the circle.
 */
function skidpad(id: VehicleId, radius = 30.5): { g: number; kmh: number } {
  const { v, inp } = makeCar(id);
  inp.analog = true; // a steady hand: analog steering / throttle like a pad
  let target = 15 * KMH;
  let prevH = v.heading;
  let best = { g: 0, kmh: 0 };
  const win: { ay: number; curv: number; kmh: number }[] = [];
  let steerI = 0;
  let lostFor = 0;
  for (let i = 0; i < 60 * 300; i++) {
    const err = target - v.speed;
    inp.setThrottle(THREE.MathUtils.clamp(err * 0.6 + 0.12, 0, 1));
    inp.setBrake(err < -2 ? 0.3 : 0);
    tick(v, inp);
    let dh = v.heading - prevH;
    if (dh > Math.PI) dh -= Math.PI * 2;
    if (dh < -Math.PI) dh += Math.PI * 2;
    prevH = v.heading;
    const yawRate = dh / FRAME;
    const curv = v.speed > 1 ? yawRate / v.speed : 0;
    const cErr = 1 / radius - curv;
    steerI = THREE.MathUtils.clamp(steerI + cErr * FRAME * 40, -1, 1);
    inp.setSteer(THREE.MathUtils.clamp(cErr * 25 + steerI, -1, 1));
    const ay = v.speed * yawRate;
    win.push({ ay, curv, kmh: v.getSpeedKmh() });
    if (win.length > 120) win.shift();
    // Judge the circle on the 2 s average so on/off keyboard steering (legacy model) also counts.
    const meanCurv = win.reduce((a, w) => a + w.curv, 0) / win.length;
    const ok = win.length === 120 && Math.abs(meanCurv - 1 / radius) < 0.1 / radius;
    if (ok) {
      const mean = win.reduce((a, w) => a + w.ay, 0) / win.length;
      if (mean / G > best.g) best = { g: mean / G, kmh: win[win.length - 1].kmh };
    }
    lostFor = ok ? 0 : lostFor + FRAME;
    target += 0.12 * FRAME; // creep +0.43 km/h per second
    if (lostFor > 6 && target > 30 * KMH && v.speed < target - 3) break;
  }
  return best;
}

const f1 = (x: number): string => (Number.isFinite(x) ? x.toFixed(1) : '--');
const f2 = (x: number): string => (Number.isFinite(x) ? x.toFixed(2) : '--');

/**
 * Lift-off double lane change at 100 km/h with a sharp analog sine of steering. Returns peak
 * sideslip (deg) and whether the car spun (|beta| > 30 deg), with stability control on or off.
 */
function laneChange(id: VehicleId, stability: boolean, amp = 0.45): { beta: number; spun: boolean; exitKmh: number } {
  const { v, inp } = makeCar(id);
  const internals = v as unknown as { sim: { u: number; v: number }; assists: { enabled: { stability: boolean } } };
  internals.assists.enabled.stability = stability;
  inp.setThrottle(1);
  let t = 0;
  while (v.getSpeedKmh() < 100 && t < 60) { tick(v, inp); t += FRAME; }
  inp.setThrottle(0);
  const keys = process.env.KEYS === '1';
  inp.analog = !keys;
  let peak = 0;
  for (let i = 0; i < 60 * 5; i++) {
    const ts = i * FRAME;
    const s = ts < 2.4 ? amp * Math.sin((ts / 2.4) * 2 * Math.PI) : 0;
    // keyboard: hold the key while the sine is past 30 % of its amplitude (a jab left, then right)
    inp.setSteer(keys ? (Math.abs(s) > amp * 0.3 ? Math.sign(s) : 0) : s);
    tick(v, inp);
    const b = Math.abs(Math.atan2(internals.sim.v, Math.max(0.1, Math.abs(internals.sim.u))));
    peak = Math.max(peak, b);
  }
  return { beta: (peak * 180) / Math.PI, spun: peak > 0.52, exitKmh: v.getSpeedKmh() };
}

if (process.argv[2] === 'lane') {
  const ids = (process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(VEHICLE_SPECS)) as VehicleId[];
  for (const id of ids) {
    for (const amp of (process.env.AMPS ?? '0.15,0.3,0.45').split(',').map(Number)) {
      const on = laneChange(id, true, amp);
      const off = laneChange(id, false, amp);
      console.log(`${id.padEnd(13)} steer ${amp}: ESC on beta ${on.beta.toFixed(1)} deg${on.spun ? ' SPUN' : ''} exit ${on.exitKmh.toFixed(0)} | off beta ${off.beta.toFixed(1)} deg${off.spun ? ' SPUN' : ''} exit ${off.exitKmh.toFixed(0)}`);
    }
  }
  process.exit(0);
}

function holdSpeed(id: VehicleId, targetKmh: number): { hud: number; actual: number } | null {
  const { v, inp } = makeCar(id);
  inp.setSteer(0);
  inp.analog = true;
  const target = targetKmh * KMH;
  let t = 0;
  let warm = 0;
  while (t < 90) {
    const err = target - v.speed;
    inp.setThrottle(Math.min(1, Math.max(0, err * 0.6)));
    inp.setBrake(v.speed > target + 0.5 ? 0.3 : 0);
    tick(v, inp);
    t += FRAME;
    if (Math.abs(v.speed - target) < 0.3) {
      warm += FRAME;
    } else {
      warm = 0;
    }
    if (warm >= 3) break;
  }
  if (warm < 3) return null;
  const startX = v.position.x;
  const startZ = v.position.z;
  let hudSum = 0;
  for (let i = 0; i < 600; i++) {
    tick(v, inp);
    hudSum += v.getSpeedKmh();
  }
  const hud = hudSum / 600;
  const actual = Math.hypot(v.position.x - startX, v.position.z - startZ) / 10 * 3.6;
  return { hud, actual };
}

if (process.argv[2] === 'speed') {
  const ids = (process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(VEHICLE_SPECS)) as VehicleId[];
  const path = homedir() + '/nig-drives-logs/v160/speed-check.tsv';
  mkdirSync(homedir() + '/nig-drives-logs/v160', { recursive: true });
  writeFileSync(path, 'car\ttarget\thud_kmh\tactual_kmh\tdiff_pct\n');
  for (const id of ids) {
    const top = accelRun(id).top;
    const targets = [50, 80, 140].filter(t => t <= top);
    if (!targets.includes(140)) targets.push(Math.floor(top) - 5);
    for (const target of targets) {
      const res = holdSpeed(id, target);
      const hud = res?.hud ?? NaN;
      const actual = res?.actual ?? NaN;
      const diff = Number.isFinite(actual) && Number.isFinite(hud) ? ((hud - actual) / actual * 100).toFixed(2) : 'nan';
      const line = `${id}\t${target}\t${hud.toFixed(1)}\t${actual.toFixed(1)}\t${diff}\n`;
      writeFileSync(path, line, { flag: 'a' });
      console.log(line.trim());
    }
  }
  process.exit(0);
}

/**
 * v1.4.1: steady-circle ESC check. Hold a 50 m radius at a set lateral acceleration (path-curvature
 * steering loop, analog inputs) and report how often stability control is active, plus the throttle
 * needed with assists on vs off. A healthy ESC stays out of the way in steady corners.
 */
function escCircle(id: VehicleId, on: boolean, radius: number, gTarget: number): { escPct: number; thr: number; kmh: number } {
  const { v, inp } = makeCar(id);
  const internals = v as unknown as { sim: { u: number }; assists: { enabled: { abs: boolean; tcs: boolean; stability: boolean } } };
  internals.assists.enabled.abs = internals.assists.enabled.tcs = internals.assists.enabled.stability = on;
  inp.analog = true;
  const vT = Math.sqrt(gTarget * G * radius);
  let t = 0;
  while (internals.sim.u < vT && t < 60) { inp.setThrottle(1); tick(v, inp); t += FRAME; }
  const hist: [number, number][] = [];
  let ie = 0, n = 0, esc = 0, thr = 0, kmh = 0;
  for (let i = 0; i < 60 * 30; i++) {
    hist.push([v.position.x, v.position.z]);
    if (hist.length > 16) hist.shift();
    let k = 0;
    if (hist.length >= 3) {
      const a = hist[0], m = hist[Math.floor(hist.length / 2)], b = hist[hist.length - 1];
      const c1 = Math.atan2(m[0] - a[0], m[1] - a[1]), c2 = Math.atan2(b[0] - m[0], b[1] - m[1]);
      let dc = c2 - c1; if (dc > Math.PI) dc -= 2 * Math.PI; if (dc < -Math.PI) dc += 2 * Math.PI;
      const L = (Math.hypot(m[0] - a[0], m[1] - a[1]) + Math.hypot(b[0] - m[0], b[1] - m[1])) / 2;
      k = L > 0.05 ? dc / L : 0;
    }
    const ce = 1 / radius - k;
    ie = THREE.MathUtils.clamp(ie + ce * FRAME * 6, -1, 1);
    inp.setSteer(THREE.MathUtils.clamp(ce * 8 + ie, -1, 1));
    const th = THREE.MathUtils.clamp((vT - internals.sim.u) * 0.8 + 0.3, 0, 1);
    inp.setThrottle(th);
    tick(v, inp);
    if (i > 60 * 15) { n++; thr += th; kmh += v.getSpeedKmh(); if (v.getAssistFlags().esc) esc++; }
  }
  return { escPct: (100 * esc) / n, thr: thr / n, kmh: kmh / n };
}

/** v1.4.1: full lock at low speed, throttle loop toward a target speed (the 1.4.0 "held to walking pace" case). */
function lowLock(id: VehicleId, on: boolean, kmhTarget: number): { kmh: number; thr: number } {
  const { v, inp } = makeCar(id);
  const internals = v as unknown as { sim: { u: number }; assists: { enabled: { abs: boolean; tcs: boolean; stability: boolean } } };
  internals.assists.enabled.abs = internals.assists.enabled.tcs = internals.assists.enabled.stability = on;
  inp.analog = true;
  let kmh = 0, thr = 0, n = 0;
  for (let i = 0; i < 60 * 25; i++) {
    const th = THREE.MathUtils.clamp((kmhTarget / 3.6 - internals.sim.u) * 0.8 + 0.25, 0, 1);
    inp.setThrottle(th);
    inp.setSteer(i > 180 ? 1 : 0);
    tick(v, inp);
    if (i > 60 * 15) { n++; kmh += v.getSpeedKmh(); thr += th; }
  }
  return { kmh: kmh / n, thr: thr / n };
}

if (process.argv[2] === 'esc') {
  const ids = (process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(VEHICLE_SPECS)) as VehicleId[];
  console.log('50 m circle: ESC active % with assists on (throttle on / off)');
  for (const id of ids) {
    const gs = id.startsWith('bus') ? [0.2, 0.35, 0.5] : [0.3, 0.5, 0.7, 0.8];
    const cells = gs.map((g) => {
      const a = escCircle(id, true, 50, g);
      const b = escCircle(id, false, 50, g);
      return `${g.toFixed(2)} g: ${a.escPct.toFixed(0).padStart(3)} % (${f2(a.thr)}/${f2(b.thr)})`;
    });
    console.log(`${id.padEnd(13)} ${cells.join('  ')}`);
  }
  console.log('full lock, target 30 / 40 km/h: km/h reached and mean throttle, assists on | off');
  for (const id of ids) {
    if (id.startsWith('bus')) continue;
    const cells = [30, 40].map((k) => {
      const a = lowLock(id, true, k);
      const b = lowLock(id, false, k);
      return `${k}: ${f1(a.kmh)} (${f2(a.thr)}) | ${f1(b.kmh)} (${f2(b.thr)})`;
    });
    console.log(`${id.padEnd(13)} ${cells.join('    ')}`);
  }
  process.exit(0);
}

if (process.argv[2] === 'trace') {
  // 0–100 trace for tuning: speed, gear, rpm, boost, clutch, front slip
  const id = (process.argv[3] ?? 'golf_19tdi') as VehicleId;
  const { v, inp } = makeCar(id);
  inp.setThrottle(1);
  for (let i = 0; i <= 60 * 20; i++) {
    tick(v, inp);
    if (i % 30 === 0) {
      const w = v.sim.wheels;
      console.log(
        `t=${(i * FRAME).toFixed(1)} kmh=${v.getSpeedKmh().toFixed(1)} gear=${v.getGearLabel()} rpm=${v.getEngineRpmDisplay()} ` +
          `boost=${v.boost.toFixed(2)} lock=${v.powertrain.clutchLocked ? 1 : 0} kF=${w[0].kappa.toFixed(3)} fzF=${w[0].fz.toFixed(0)} fxF=${w[0].fx.toFixed(0)}`,
      );
    }
  }
  process.exit(0);
}
const ids = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(VEHICLE_SPECS)) as VehicleId[];
console.log('vehicle        0-50   0-100  0-160  400m   top km/h (at s)  gear@100  100-0 m (s)   skidpad g (km/h)');
for (const id of ids) {
  const a = accelRun(id);
  const b = brakeRun(id);
  const s = skidpad(id);
  console.log(
    `${id.padEnd(13)} ${f1(a.t50).padStart(5)}  ${f1(a.t100).padStart(5)}  ${f1(a.t160).padStart(5)}  ${f1(a.quarter).padStart(5)}  ` +
      `${f1(a.top).padStart(6)} (${f1(a.topAt)})`.padEnd(17) + `  ${a.gearAt100.padEnd(8)}  ${f1(b.dist).padStart(5)} (${f1(b.time)})   ${f2(s.g)} (${f1(s.kmh)})`,
  );
}
