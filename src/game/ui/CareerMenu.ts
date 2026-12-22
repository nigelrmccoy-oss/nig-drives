import { loadCareer, CLASS_ORDER, carPrice, buyCar, type CareerDoc } from '../career/career';
import { EVENTS } from '../career/events';
import { VEHICLE_SPECS, PACK_VEHICLE_IDS, type VehicleId } from '../vehicles/Vehicle';
import { physicsSpecFor } from '../physics/deriveSpec';
import { ratePi, type PiResult } from '../tuning/piRating';

export class CareerMenu {
  private root: HTMLElement;
  private car = '';
  onDrive: ((vehicleId: VehicleId, eventId: string) => void) | null = null;
  onBack: (() => void) | null = null;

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
    this.root.innerHTML = `<div class="menu-card"><h2>Career</h2><p class="hint-line">Credits: ${c.credits.toLocaleString()} · Classes open: ${c.unlocked.join(' ')}</p><div class="section-label">Your cars</div><div class="choice-row variants pack-list">${owned}</div>${this.eventsHtml(c)}${this.dealerHtml(c)}<div class="choice-row"><button type="button" class="choice selected" id="career-close"><strong>Back</strong><span>Main menu</span></button></div></div>`;
    this.root.querySelectorAll('[data-owned]').forEach((b) => b.addEventListener('click', () => {
      this.car = (b as HTMLElement).dataset.owned ?? '';
      this.render();
    }));
    this.root.querySelectorAll('[data-event]').forEach((b) => b.addEventListener('click', () => {
      const id = (b as HTMLElement).dataset.event;
      if (id && this.car) this.onDrive?.(this.car, id);
    }));
    this.root.querySelectorAll('[data-buy]').forEach((b) => b.addEventListener('click', () => {
      const id = (b as HTMLElement).dataset.buy ?? '';
      const r = this.rate(id);
      const res = buyCar(id, carPrice(r.score), r.class);
      if (res.ok) this.car = id;
      else alert(res.error);
      this.render();
    }));
    this.root.querySelector('#career-close')?.addEventListener('click', () => {
      this.hide();
      this.onBack?.();
    });
  }

  private eventsHtml(c: CareerDoc): string {
    const r = this.car ? this.rate(this.car) : null;
    const rows = EVENTS.map((e) => {
      const open = c.unlocked.includes(e.cls);
      const fits = !!r && CLASS_ORDER.indexOf(r.class) <= CLASS_ORDER.indexOf(e.cls);
      const best = c.best[e.id] !== undefined ? `best ${c.best[e.id].toFixed(2)} s` : 'not run';
      const medal = c.medals[e.id] ?? '';
      const info = !open ? 'Locked' : !fits ? 'Car class too high' : `${best} ${medal} · gold ${e.gold} s · ${e.payout.toLocaleString()} cr`;
      return `<button type="button" class="choice" data-event="${e.id}" ${open && fits ? '' : 'disabled'}><strong>${e.cls} · ${e.name}</strong><span>${info}</span></button>`;
    }).join('');
    return `<div class="section-label">Events (pick a car above first)</div><div class="choice-row variants pack-list">${rows}</div>`;
  }

  private dealerHtml(c: CareerDoc): string {
    const rows = PACK_VEHICLE_IDS.filter((id) => !c.owned.includes(id)).map((id) => {
      const r = this.rate(id);
      const price = carPrice(r.score);
      const open = c.unlocked.includes(r.class);
      return `<button type="button" class="choice" data-buy="${id}" ${open && c.credits >= price ? '' : 'disabled'}><strong>${VEHICLE_SPECS[id].name}</strong><span>${r.class} ${r.score} · ${price.toLocaleString()} cr${open ? '' : ' · locked'}</span></button>`;
    }).join('');
    return `<div class="section-label">Dealer</div><div class="choice-row variants pack-list">${rows}</div>`;
  }
}
