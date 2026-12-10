import type { RoadCenterline } from '../map/RoadBuilder';
import { CROSSINGS, loadCrossing, saveCrossing, type CrossingId } from '../nav/crossings';

export interface NavScreenData {
  x: number;
  z: number;
  heading: number;
  speedKmh: number;
  lines: RoadCenterline[][];
  route: { x: number; z: number }[] | null;
  fromIndex: number;
  dest: string;
  next: string;
  nextM: number;
  remainingM: number;
  etaS: number;
  street: string;
  limitKmh: number | null;
  autopilot: string;
}

export interface NavScreenOptions {
  onCrossingChange?: ((id: CrossingId) => void) | null;
}

const SIZES = [240, 300, 360, 440];
const SIZE_KEY = 'nig-drives.navScreenSize';
const MODE_KEY = 'nig-drives.navScreenHeadingUp';

function fmtDist(m: number): string {
  return m < 1000 ? Math.max(0, Math.round(m / 10) * 10) + ' m' : (m / 1000).toFixed(1) + ' km';
}

function turnGlyph(text: string): string {
  const t = text.toLowerCase();
  if (/u-?turn/.test(t)) return '⮌';
  if (/roundabout/.test(t)) return '⟳';
  if (/arriv|destination/.test(t)) return '⚑';
  if (/slight left|keep left|bear left/.test(t)) return '↖';
  if (/slight right|keep right|bear right|exit|ramp/.test(t)) return '↗';
  if (/left/.test(t)) return '←';
  if (/right/.test(t)) return '→';
  return '↑';
}

/** v1.7: always-on nav display in the bottom-right corner, styled like a car centre screen. */
export class NavScreen {
  private root: HTMLDivElement;
  private arrowEl: HTMLDivElement;
  private nextEl: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private destEl: HTMLDivElement;
  private tripEl: HTMLDivElement;
  private streetEl: HTMLDivElement;
  private limitEl: HTMLDivElement;
  private apEl: HTMLDivElement;
  private crossingEl: HTMLDivElement;
  private sizeIdx = 1;
  private headingUp = true;
  private lastAt = 0;
  private onCrossingChange: ((id: CrossingId) => void) | null = null;

  constructor(parent: HTMLElement, options: NavScreenOptions = {}) {
    this.onCrossingChange = options.onCrossingChange ?? null;
    try {
      const s = parseInt(localStorage.getItem(SIZE_KEY) ?? '', 10);
      if (s >= 0 && s < SIZES.length) this.sizeIdx = s;
      this.headingUp = localStorage.getItem(MODE_KEY) !== '0';
    } catch { /* defaults */ }

    const div = (css: string): HTMLDivElement => {
      const d = document.createElement('div');
      d.style.cssText = css;
      return d;
    };

    this.root = div('position:fixed;right:14px;bottom:44px;z-index:11;display:none;background:rgba(13,17,23,0.92);color:#e8edf2;border:1px solid #2a3340;border-radius:14px;box-shadow:0 6px 24px #000a;font:13px system-ui,sans-serif;overflow:hidden;pointer-events:auto');
    this.root.id = 'nav-screen';

    const head = div('display:flex;align-items:center;gap:10px;padding:8px 12px;background:#161c24');
    this.arrowEl = div('font-size:28px;line-height:1;min-width:30px;text-align:center;color:#3ea6ff');
    this.nextEl = div('flex:1;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
    head.append(this.arrowEl, this.nextEl);

    this.canvas = document.createElement('canvas');
    this.canvas.style.display = 'block';
    this.ctx = this.canvas.getContext('2d')!;

    const foot = div('padding:6px 12px 8px;display:grid;gap:3px');
    this.destEl = div('font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
    this.tripEl = div('color:#9fb0c3');

    const row = div('display:flex;align-items:center;gap:8px');
    this.streetEl = div('flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
    this.limitEl = div('min-width:30px;height:30px;border-radius:50%;background:#fff;color:#111;border:3px solid #d0021b;font-weight:700;display:flex;align-items:center;justify-content:center;box-sizing:border-box;font-size:12px');

    row.append(this.streetEl, this.limitEl);

    const bottom = div('display:flex;align-items:center;gap:6px');
    this.apEl = div('flex:1;color:#9fb0c3');

    this.crossingEl = div('display:flex;gap:4px');
    for (const id of Object.keys(CROSSINGS) as CrossingId[]) {
      const b = document.createElement('button');
      b.textContent = id;
      b.title = `Route via ${id}`;
      b.style.cssText = 'background:#232c38;color:#e8edf2;border:1px solid #3a4656;border-radius:6px;padding:1px 6px;cursor:pointer;font:11px system-ui,sans-serif';
      b.addEventListener('click', () => {
        saveCrossing(id);
        this.updateCrossingButtons(id);
        if (this.onCrossingChange) this.onCrossingChange(id);
      });
      this.crossingEl.appendChild(b);
    }
    const crossing = loadCrossing();
    this.updateCrossingButtons(crossing ?? (Object.keys(CROSSINGS)[0] as CrossingId));

    const btn = (label: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.style.cssText = 'background:#232c38;color:#e8edf2;border:1px solid #3a4656;border-radius:6px;padding:1px 7px;cursor:pointer;font:12px system-ui,sans-serif';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
      return b;
    };

    bottom.append(
      this.apEl,
      this.crossingEl,
      btn('−', 'Smaller', () => this.resize(-1)),
      btn('+', 'Larger', () => this.resize(1)),
      btn('N', 'North up / heading up', () => {
        this.headingUp = !this.headingUp;
        try { localStorage.setItem(MODE_KEY, this.headingUp ? '1' : '0'); } catch { /* ignore */ }
        this.lastAt = 0;
      }),
    );

    foot.append(this.destEl, this.tripEl, row, bottom);
    this.root.append(head, this.canvas, foot);

    this.root.addEventListener('mousedown', (e) => e.stopPropagation());
    parent.appendChild(this.root);
    this.applySize();
  }

  private applySize(): void {
    const w = SIZES[this.sizeIdx];
    this.root.style.width = w + 'px';
    this.canvas.width = w;
    this.canvas.height = Math.round(w * 0.62);
  }

  private resize(dir: number): void {
    this.sizeIdx = Math.min(SIZES.length - 1, Math.max(0, this.sizeIdx + dir));
    try { localStorage.setItem(SIZE_KEY, String(this.sizeIdx)); } catch { /* ignore */ }
    this.applySize();
    this.lastAt = 0;
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? 'block' : 'none';
  }

  /** Call every frame; redraws at about 5 Hz. */
  update(d: NavScreenData): void {
    const now = performance.now();
    if (now - this.lastAt < 200 || this.root.style.display === 'none') return;
    this.lastAt = now;

    const routed = !!d.route && d.route.length >= 2;
    if (routed) {
      this.arrowEl.textContent = turnGlyph(d.next);
      this.nextEl.textContent = fmtDist(d.nextM) + ' · ' + (d.next || 'Continue');
      this.destEl.textContent = 'To ' + (d.dest || 'destination');
      const arrive = new Date(Date.now() + d.etaS * 1000);
      this.tripEl.textContent = fmtDist(d.remainingM) + ' · ' + Math.max(1, Math.round(d.etaS / 60)) + ' min · arrive ' + arrive.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } else {
      this.arrowEl.textContent = '⌖';
      this.nextEl.textContent = 'No destination: Tab to set one';
      this.destEl.textContent = '';
      this.tripEl.textContent = Math.round(d.speedKmh) + ' km/h';
    }

    this.streetEl.textContent = d.street || '—';
    this.limitEl.textContent = d.limitKmh ? String(Math.round(d.limitKmh)) : '–';
    this.apEl.textContent = d.autopilot;

    this.draw(d, routed);
  }

  private updateCrossingButtons(selected: CrossingId): void {
    for (const child of this.crossingEl.children) {
      const b = child as HTMLButtonElement;
      b.style.fontWeight = b.textContent === selected ? 'bold' : 'normal';
    }
  }

  private draw(d: NavScreenData, routed: boolean): void {
    const c = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const range = 450;
    const scale = h / range;
    const cx = w / 2;
    const cy = this.headingUp ? h * 0.7 : h / 2;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#0b0f14';
    c.fillRect(0, 0, w, h);
    c.translate(cx, cy);
    if (this.headingUp) c.rotate(-d.heading);

    c.lineCap = 'round';
    c.lineJoin = 'round';

    const reach = range * 1.6;
    for (const lines of d.lines) {
      for (const line of lines) {
        const pts = line.points;
        if (pts.length < 2) continue;
        let near = false;
        for (const p of pts) {
          if (Math.abs(p.x - d.x) < reach && Math.abs(p.z - d.z) < reach) {
            near = true;
            break;
          }
        }
        if (!near) continue;
        const major = line.highway === 'motorway' || line.highway === 'trunk' || line.highway === 'primary';
        c.strokeStyle = major ? '#5b6676' : '#343d49';
        c.lineWidth = major ? 4 : 2;
        c.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const sx = (pts[i].x - d.x) * scale;
          const sy = (pts[i].z - d.z) * scale;
          if (i === 0) c.moveTo(sx, sy);
          else c.lineTo(sx, sy);
        }
        c.stroke();
      }
    }

    if (routed && d.route) {
      c.strokeStyle = '#3ea6ff';
      c.lineWidth = 5;
      c.beginPath();
      let started = false;
      for (let i = Math.max(0, d.fromIndex); i < d.route.length; i++) {
        const p = d.route[i];
        if (Math.abs(p.x - d.x) > reach * 3 || Math.abs(p.z - d.z) > reach * 3) {
          if (started) break;
          continue;
        }
        const sx = (p.x - d.x) * scale;
        const sy = (p.z - d.z) * scale;
        if (!started) c.moveTo(sx, sy);
        else c.lineTo(sx, sy);
        started = true;
      }
      c.stroke();
    }

    c.setTransform(1, 0, 0, 1, cx, cy);
    if (!this.headingUp) c.rotate(d.heading);

    c.fillStyle = '#ffffff';
    c.strokeStyle = '#3ea6ff';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(0, -11);
    c.lineTo(8, 9);
    c.lineTo(0, 4);
    c.lineTo(-8, 9);
    c.closePath();
    c.fill();
    c.stroke();

    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  dispose(): void {
    this.root.remove();
  }
}
