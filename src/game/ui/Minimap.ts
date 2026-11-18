import type { RoadCenterline } from '../map/RoadBuilder';

/**
 * Corner minimap — click to expand a semi-transparent corner panel (not a
 * full-screen takeover). Click again or press Escape to dismiss.
 */
export class Minimap {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private expanded = false;
  private size = 132;
  /** Keep expanded map as a corner overlay so most of the 3D view stays visible. */
  private expandedSize = 220;
  private range = 160;
  private expandedRange = 1200;
  private onKey: (e: KeyboardEvent) => void;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'minimap';
    this.root.title = 'Click to expand / collapse map (Esc dismisses)';
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.size;
    this.canvas.height = this.size;
    this.root.appendChild(this.canvas);
    const hint = document.createElement('div');
    hint.className = 'minimap-hint';
    hint.textContent = 'MAP';
    this.root.appendChild(hint);
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'minimap-dismiss';
    dismiss.textContent = '✕';
    dismiss.title = 'Collapse map';
    dismiss.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.expanded) this.toggle();
    });
    this.root.appendChild(dismiss);
    parent.appendChild(this.root);
    this.publishWidth();
    this.ctx = this.canvas.getContext('2d')!;

    this.root.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggle();
    });

    this.onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && this.expanded) {
        e.preventDefault();
        this.toggle();
      }
    };
    window.addEventListener('keydown', this.onKey);
  }

  toggle(): void {
    this.expanded = !this.expanded;
    if (this.expanded) {
      this.expandedSize = Math.floor(Math.min(window.innerWidth, window.innerHeight) * 0.9);
      this.root.style.position = 'fixed';
      this.root.style.left = '50%';
      this.root.style.top = '50%';
      this.root.style.right = 'auto';
      this.root.style.bottom = 'auto';
      this.root.style.transform = 'translate(-50%, -50%)';
      this.root.style.zIndex = '50';
    } else {
      this.root.style.cssText = '';
    }
    this.root.classList.toggle('expanded', this.expanded);
    const s = this.expanded ? this.expandedSize : this.size;
    this.canvas.width = s;
    this.canvas.height = s;
    const hint = this.root.querySelector('.minimap-hint');
    if (hint) hint.textContent = this.expanded ? 'MAP · Esc' : 'MAP';
    this.publishWidth();
  }

  /**
   * v1.3.4: the HUD top row reserves the minimap's corner (CSS --minimap-w),
   * so the Weather / Time buttons are never underneath the map canvas,
   * collapsed or expanded.
   */
  private publishWidth(): void {
    const s = this.expanded ? this.expandedSize : this.size;
    document.documentElement.style.setProperty('--minimap-w', `${s}px`);
  }

  collapse(): void {
    if (this.expanded) this.toggle();
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? 'block' : 'none';
    if (!v) this.collapse();
  }

  draw(
    lines: RoadCenterline[],
    px: number,
    pz: number,
    /** Compass bearing in radians (0 = north, clockwise). */
    heading: number,
  ): void {
    const s = this.canvas.width;
    const range = this.expanded ? this.expandedRange : this.range;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, s, s);

    // Semi-transparent so the driving view remains readable behind the panel
    ctx.fillStyle = this.expanded ? 'rgba(10, 12, 16, 0.55)' : 'rgba(10, 12, 16, 0.78)';
    ctx.fillRect(0, 0, s, s);
    ctx.strokeStyle = 'rgba(201, 163, 106, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, s - 2, s - 2);

    const scale = s / (range * 2);
    const toSx = (x: number) => (x - px) * scale + s / 2;
    // World is X east / Z south (v1.3.2), so north-up maps +Z straight down the canvas
    const toSy = (z: number) => (z - pz) * scale + s / 2;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const line of lines) {
      const pts = line.points;
      if (pts.length < 2) continue;
      let near = false;
      for (const p of pts) {
        if (Math.abs(p.x - px) < range * 1.2 && Math.abs(p.z - pz) < range * 1.2) {
          near = true;
          break;
        }
      }
      if (!near) continue;

      const major =
        line.highway === 'motorway' ||
        line.highway === 'trunk' ||
        line.highway === 'primary';
      ctx.strokeStyle = major ? 'rgba(220, 200, 160, 0.85)' : 'rgba(140, 150, 165, 0.55)';
      ctx.lineWidth = major ? 2.2 : 1.2;
      ctx.beginPath();
      let started = false;
      for (const p of pts) {
        const sx = toSx(p.x);
        const sy = toSy(p.z);
        if (sx < -20 || sy < -20 || sx > s + 20 || sy > s + 20) {
          started = false;
          continue;
        }
        if (!started) {
          ctx.moveTo(sx, sy);
          started = true;
        } else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
    }

    if (this.expanded) {
      const drawn = new Set<string>();
      ctx.font = '11px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(235, 230, 215, 0.9)';
      let count = 0;
      for (const line of lines) {
        const name = line.name ?? line.ref;
        if (!name || drawn.has(name)) continue;
        const mid = line.points[Math.floor(line.points.length / 2)];
        const sx = toSx(mid.x);
        const sy = toSy(mid.z);
        if (sx < -20 || sy < -20 || sx > s + 20 || sy > s + 20) continue;
        ctx.fillText(name, sx + 3, sy - 3);
        drawn.add(name);
        if (++count >= 60) break;
      }
    }

    const cx = s / 2;
    const cy = s / 2;
    ctx.save();
    ctx.translate(cx, cy);
    // heading is a compass bearing; canvas rotation is clockwise-positive
    ctx.rotate(heading);
    ctx.fillStyle = '#5ad4ff';
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = 'rgba(201, 163, 106, 0.9)';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.fillText('N', s - 16, 14);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    this.root.remove();
  }
}
