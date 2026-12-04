import { loadCareer } from '../career/career';
import { VEHICLE_SPECS } from '../vehicles/Vehicle';
import { physicsSpecFor } from '../physics/deriveSpec';
import { ratePi, type PiResult } from '../tuning/piRating';

export class CareerMenu {
  private root: HTMLElement;
  private car = '';
  onDrive: ((vehicleId: string, eventId: string) => void) | null = null;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'overlay-menu hidden';
    parent.appendChild(this.root);
  }

  show(): void {
    const c = loadCareer();
    if (!c.owned.includes(this.car)) this.car = c.owned[0] ?? '';
    this.render();
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
  }

  private rate(id: string): PiResult {
    return ratePi(physicsSpecFor(VEHICLE_SPECS[id]));
  }

  private render(): void {
    const c = loadCareer();
    const owned = c.owned.filter((id) => VEHICLE_SPECS[id]).map((id) => {
      const r = this.rate(id);
      return `<button type="button" class="choice ${id === this.car ? 'selected' : ''}" data-owned="${id}"><strong>${VEHICLE_SPECS[id].name}</strong><span>${r.class} ${r.score}</span></button>`;
    }).join('');
    this.root.innerHTML = `<div class="menu-card"><h2>Career</h2><p class="hint-line">Credits: ${c.credits.toLocaleString()} · Classes open: ${c.unlocked.join(' ')}</p><div class="section-label">Your cars</div><div class="choice-row variants pack-list">${owned}</div><div id="career-events"></div><div id="career-dealer"></div><div class="choice-row"><button type="button" class="choice selected" id="career-close"><strong>Back</strong><span>Main menu</span></button></div></div>`;
    this.root.querySelectorAll('[data-owned]').forEach((b) => b.addEventListener('click', () => {
      this.car = (b as HTMLElement).dataset.owned ?? '';
      this.render();
    }));
    this.root.querySelector('#career-close')?.addEventListener('click', () => this.hide());
  }
}
