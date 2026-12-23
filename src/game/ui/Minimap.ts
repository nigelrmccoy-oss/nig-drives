import type { RoadCenterline } from '../map/RoadBuilder';
import { nearestPlace as nearestGazetteerPlace } from '../cities';

/**
 * Corner minimap — click to expand a semi-transparent corner panel (not a
 * full-screen takeover). Click again or press Escape to dismiss.
 */
export class Minimap {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private expanded = false;
  private size = Minimap.savedSize();
  /** Keep expanded map as a corner overlay so most of the 3D view stays visible. */
  private expandedSize = 220;
  private range = 160;
  private expandedRange = 1200;
  private panX = 0;
  private panZ = 0;
  private px = 0;
  private pz = 0;
  private dragFrom: { x: number; y: number } | null = null;
  private dragMoved = false;
  private onKey: (e: KeyboardEvent) => void;
  private cityLabel: HTMLElement | null = null;
  /** Step 267: called with the clicked world x/z on an expanded-map click. */
  onPick: ((x: number, z: number) => void) | null = null;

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
    for (const [label, delta] of [['−', -24], ['+', 24]] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.title = delta < 0 ? 'Smaller map' : 'Bigger map';
      b.style.cssText =
        'position:absolute;bottom:3px;right:' +
        (delta < 0 ? 28 : 4) +
        'px;width:22px;height:20px;padding:0;font-size:14px;line-height:1;z-index:2;cursor:pointer;background:rgba(10,12,16,0.7);color:#e8d5b0;border:1px solid rgba(201,163,106,0.55);border-radius:3px;';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!this.expanded) this.setSize(this.size + delta);
      });
      this.root.appendChild(b);
    }
    parent.appendChild(this.root);
    this.publishWidth();
    this.ctx = this.canvas.getContext('2d')!;

    this.root.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.dragMoved) {
        this.dragMoved = false;
        return;
      }
      if (this.expanded) {
        // Show city name at click point
        const rect = this.canvas.getBoundingClientRect();
        const clickX = e.clientX - rect.left;
        const clickY = e.clientY - rect.top;
        const picked = this.showCityAt(clickX, clickY);
        this.onPick?.(picked.x, picked.z);
      } else {
        this.toggle();
      }
    });

    this.canvas.addEventListener('wheel', (e) => {
      if (!this.expanded) return;
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.25 : 0.8;
      this.expandedRange = Math.max(200, Math.min(8000, this.expandedRange * factor));
    });

    let lastX = 0;
    let lastY = 0;
    this.canvas.addEventListener('mousedown', (e) => {
      this.dragFrom = { x: e.clientX, y: e.clientY };
      this.dragMoved = false;
      lastX = e.clientX;
      lastY = e.clientY;
    });

    this.canvas.addEventListener('mousemove', (e) => {
      if (!this.dragFrom || !this.expanded) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      const mpp = (this.expandedRange * 2) / this.canvas.width;
      this.panX -= dx * mpp;
      this.panZ -= dy * mpp;
      if (!this.dragMoved && (Math.abs(e.clientX - this.dragFrom.x) > 4 || Math.abs(e.clientY - this.dragFrom.y) > 4)) {
        this.dragMoved = true;
      }
      this.dragFrom = { x: e.clientX, y: e.clientY };
    });

    this.canvas.addEventListener('mouseup', () => {
      this.dragFrom = null;
    });

    this.canvas.addEventListener('mouseleave', () => {
      this.dragFrom = null;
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
      this.panX = 0;
      this.panZ = 0;
    }
    this.root.classList.toggle('expanded', this.expanded);
    const s = this.expanded ? this.expandedSize : this.size;
    this.canvas.width = s;
    this.canvas.height = s;
    const hint = this.root.querySelector('.minimap-hint');
    if (hint) hint.textContent = this.expanded ? 'MAP · Esc' : 'MAP';
    this.publishWidth();
  }

  /** v1.7 playtest: collapsed minimap size in px, kept in localStorage. */
  private static savedSize(): number {
    try {
      const v = parseInt(localStorage.getItem('nig-drives.minimapSize') ?? '', 10);
      return Number.isFinite(v) ? Math.max(96, Math.min(360, v)) : 132;
    } catch {
      return 132;
    }
  }
  getSize(): number {
    return this.size;
  }
  setSize(px: number): void {
    this.size = Math.max(96, Math.min(360, Math.round(px)));
    try {
      localStorage.setItem('nig-drives.minimapSize', String(this.size));
    } catch {
      /* private mode */
    }
    if (!this.expanded) {
      this.canvas.width = this.size;
      this.canvas.height = this.size;
    }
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
    route?: { x: number; z: number }[],
    /** v1.7: tiles still loading, shaded amber. */
    loading?: Array<{ minX: number; minZ: number; maxX: number; maxZ: number }>,
    stations?: { x: number; z: number; kind: 'fuel' | 'charge'; label: string }[],
  ): void {
    this.px = px;
    this.pz = pz;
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
    const mapCx = this.expanded ? this.px + this.panX : this.px;
    const mapCy = this.expanded ? this.pz + this.panZ : this.pz;
    const toSx = (x: number) => (x - mapCx) * scale + s / 2;
    // World is X east / Z south (v1.3.2), so north-up maps +Z straight down the canvas
    const toSy = (z: number) => (z - mapCy) * scale + s / 2;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (loading && loading.length) {
      ctx.fillStyle = 'rgba(255, 170, 40, 0.16)';
      ctx.strokeStyle = 'rgba(255, 170, 40, 0.45)';
      ctx.lineWidth = 1;
      for (const b of loading) {
        const x0 = toSx(b.minX);
        const y0 = toSy(b.minZ);
        const w = toSx(b.maxX) - x0;
        const h = toSy(b.maxZ) - y0;
        if (x0 > s || y0 > s || x0 + w < 0 || y0 + h < 0) continue;
        ctx.fillRect(x0, y0, w, h);
        ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
      }
    }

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

    if (route && route.length >= 2) {
      ctx.strokeStyle = 'rgba(90, 212, 255, 0.95)';
      ctx.lineWidth = this.expanded ? 4 : 3;
      ctx.beginPath();
      let started = false;
      for (const p of route) {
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

    const arrowCx = this.expanded ? toSx(px) : s / 2;
    const arrowCy = this.expanded ? toSy(pz) : s / 2;
    ctx.save();
    ctx.translate(arrowCx, arrowCy);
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

    if (stations && stations.length) {
      ctx.font = '10px system-ui, sans-serif';
      for (const st of stations) {
        const sx = toSx(st.x);
        const sy = toSy(st.z);
        if (sx < -20 || sy < -20 || sx > s + 20 || sy > s + 20) continue;
        ctx.fillStyle = st.kind === 'fuel' ? '#4CAF50' : '#2196F3';
        ctx.beginPath();
        if (st.kind === 'fuel') {
          // Pump icon
          ctx.arc(sx, sy, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fff';
          ctx.arc(sx, sy, 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Bolt icon
          ctx.moveTo(sx - 3, sy);
          ctx.lineTo(sx + 3, sy);
          ctx.moveTo(sx, sy - 3);
          ctx.lineTo(sx, sy + 3);
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        // Show label if close to view centre
        const dist = Math.hypot(sx - s / 2, sy - s / 2);
        if (dist < 20) {
          ctx.fillStyle = '#e8d5b0';
          ctx.fillText(st.label, sx + 6, sy + 3);
        }
      }
    }
  }

  private showCityAt(canvasX: number, canvasY: number): { x: number; z: number } {
    const s = this.canvas.width;
    const range = this.expandedRange;
    const scale = s / (range * 2);
    const mapCx = this.px + this.panX;
    const mapCy = this.pz + this.panZ;

    // Convert canvas coordinates to world coordinates
    const worldX = mapCx + (canvasX - s / 2) / scale;
    const worldZ = mapCy + (canvasY - s / 2) / scale;

    // Find nearest place and calculate distance
    const k = Math.cos((worldX * Math.PI) / 180);
    // Find nearest place and calculate distance
    // worldX/worldZ are local metres; Game refines the name from lat/lon via onPick (Step 268)
    void k;
    const place = nearestGazetteerPlace(worldX, worldZ);

    // Create label
    if (this.cityLabel) {
      this.cityLabel.remove();
    }

    this.cityLabel = document.createElement('div');
    this.cityLabel.className = 'minimap-city-label';
    this.cityLabel.textContent = place ? place.name : 'Unknown place';
    this.cityLabel.style.position = 'absolute';
    this.cityLabel.style.left = `${canvasX + 12}px`;
    this.cityLabel.style.top = `${canvasY + 4}px`;
    this.cityLabel.style.color = '#e8d5b0';
    this.cityLabel.style.background = 'rgba(10, 12, 16, 0.7)';
    this.cityLabel.style.padding = '4px 8px';
    this.cityLabel.style.borderRadius = '4px';
    this.cityLabel.style.fontSize = '12px';
    this.cityLabel.style.pointerEvents = 'none';
    this.cityLabel.style.zIndex = '10';
    this.cityLabel.style.opacity = '0';
    this.cityLabel.style.transition = 'opacity 0.2s';
    this.root.appendChild(this.cityLabel);

    // Fade in
    setTimeout(() => {
      if (this.cityLabel) {
        this.cityLabel.style.opacity = '1';
      }
    }, 10);

    // Fade out after 4 seconds
    setTimeout(() => {
      if (this.cityLabel) {
        this.cityLabel.style.opacity = '0';
        setTimeout(() => {
          if (this.cityLabel) {
            this.cityLabel.remove();
            this.cityLabel = null;
          }
        }, 200);
      }
    }, 4000);
    return { x: worldX, z: worldZ };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    this.root.remove();
  }
}
