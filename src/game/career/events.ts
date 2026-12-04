import type { PiClass } from '../tuning/piRating';

export type EventKind = 'accel' | 'drag' | 'distance';
export type Medal = 'gold' | 'silver' | 'bronze';

/**
 * accel: from rest to target km/h.
 * drag: from rest over target metres.
 * distance: cover target metres on any roads.
 * gold/silver/bronze are times in seconds.
 */
export interface CareerEvent {
  id: string;
  name: string;
  cls: PiClass;
  kind: EventKind;
  target: number;
  gold: number;
  silver: number;
  bronze: number;
  payout: number;
}

export const EVENTS: CareerEvent[] = [
  { id: 'd-0100', name: '0–100 km/h', cls: 'D', kind: 'accel', target: 100, gold: 9.0, silver: 11.0, bronze: 13.0, payout: 4000 },
  { id: 'd-drag', name: '402 m drag', cls: 'D', kind: 'drag', target: 402, gold: 16.5, silver: 18.0, bronze: 20.0, payout: 5000 },
  { id: 'd-2k', name: '2 km run', cls: 'D', kind: 'distance', target: 2000, gold: 120, silver: 150, bronze: 180, payout: 6000 },
  { id: 'c-0100', name: '0–100 km/h', cls: 'C', kind: 'accel', target: 100, gold: 7.5, silver: 9.0, bronze: 10.5, payout: 6000 },
  { id: 'c-drag', name: '402 m drag', cls: 'C', kind: 'drag', target: 402, gold: 15.0, silver: 16.5, bronze: 18.0, payout: 7000 },
  { id: 'c-3k', name: '3 km run', cls: 'C', kind: 'distance', target: 3000, gold: 150, silver: 180, bronze: 220, payout: 8000 },
  { id: 'b-0100', name: '0–100 km/h', cls: 'B', kind: 'accel', target: 100, gold: 6.0, silver: 7.0, bronze: 8.0, payout: 9000 },
  { id: 'b-drag', name: '402 m drag', cls: 'B', kind: 'drag', target: 402, gold: 13.8, silver: 14.8, bronze: 16.0, payout: 10000 },
  { id: 'b-0160', name: '0–160 km/h', cls: 'B', kind: 'accel', target: 160, gold: 14.0, silver: 17.0, bronze: 20.0, payout: 12000 },
  { id: 'a-0100', name: '0–100 km/h', cls: 'A', kind: 'accel', target: 100, gold: 5.0, silver: 5.8, bronze: 6.6, payout: 14000 },
  { id: 'a-drag', name: '402 m drag', cls: 'A', kind: 'drag', target: 402, gold: 12.8, silver: 13.6, bronze: 14.6, payout: 16000 },
  { id: 'a-0200', name: '0–200 km/h', cls: 'A', kind: 'accel', target: 200, gold: 16.0, silver: 20.0, bronze: 24.0, payout: 20000 },
  { id: 's-0100', name: '0–100 km/h', cls: 'S', kind: 'accel', target: 100, gold: 4.2, silver: 4.8, bronze: 5.4, payout: 22000 },
  { id: 's-drag', name: '402 m drag', cls: 'S', kind: 'drag', target: 402, gold: 12.0, silver: 12.6, bronze: 13.4, payout: 25000 },
  { id: 's-0200', name: '0–200 km/h', cls: 'S', kind: 'accel', target: 200, gold: 12.0, silver: 14.0, bronze: 17.0, payout: 30000 },
  { id: 'r-drag', name: '402 m drag', cls: 'R', kind: 'drag', target: 402, gold: 10.8, silver: 11.5, bronze: 12.3, payout: 45000 },
  { id: 'r-0200', name: '0–200 km/h', cls: 'R', kind: 'accel', target: 200, gold: 9.0, silver: 11.0, bronze: 13.0, payout: 40000 },
  { id: 'd-0200', name: '0–200 km/h', cls: 'D', kind: 'accel', target: 200, gold: 10.0, silver: 12.0, bronze: 14.0, payout: 18000 },
  { id: 'c-0200', name: '0–200 km/h', cls: 'C', kind: 'accel', target: 200, gold: 8.0, silver: 9.5, bronze: 11.0, payout: 24000 },
  { id: 'b-0200', name: '0–200 km/h', cls: 'B', kind: 'accel', target: 200, gold: 7.0, silver: 8.0, bronze: 9.0, payout: 28000 },
  { id: 'a-0300', name: '0–300 km/h', cls: 'A', kind: 'accel', target: 300, gold: 6.0, silver: 7.0, bronze: 8.0, payout: 32000 },
  { id: 's-0300', name: '0–300 km/h', cls: 'S', kind: 'accel', target: 300, gold: 5.0, silver: 5.5, bronze: 6.0, payout: 36000 },
  { id: 'r-0300', name: '0–300 km/h', cls: 'R', kind: 'accel', target: 300, gold: 4.5, silver: 5.0, bronze: 5.5, payout: 40000 },
];

export function medalFor(ev: CareerEvent, timeS: number): Medal | null {
  return timeS <= ev.gold ? 'gold' : timeS <= ev.silver ? 'silver' : timeS <= ev.bronze ? 'bronze' : null;
}

export class EventRun {
  readonly ev: CareerEvent;
  private phase: 'stop' | 'ready' | 'run' | 'done' = 'stop';
  private t = 0;
  private dist = 0;

  constructor(id: string) {
    this.ev = EVENTS.find((e) => e.id === id) ?? EVENTS[0];
  }

  update(dt: number, speedMs: number): { done: boolean; timeS: number; text: string } {
    const v = Math.abs(speedMs);
    const e = this.ev;
    if (this.phase === 'stop') {
      if (v < 0.3) this.phase = 'ready';
      return { done: false, timeS: 0, text: `${e.name}: come to a stop` };
    }
    if (this.phase === 'ready') {
      if (v > 0.5) {
        this.phase = 'run';
        this.t = 0;
        this.dist = 0;
      }
      return { done: false, timeS: 0, text: `${e.name}: go when ready` };
    }
    if (this.phase === 'run') {
      this.t += dt;
      this.dist += v * dt;
      const reached = e.kind === 'accel' ? v * 3.6 >= e.target : this.dist >= e.target;
      if (reached) this.phase = 'done';
      const prog = e.kind === 'accel' ? `${(v * 3.6).toFixed(0)}/${e.target} km/h` : `${this.dist.toFixed(0)}/${e.target} m`;
      return { done: reached, timeS: this.t, text: `${e.name}: ${this.t.toFixed(1)} s · ${prog}` };
    }
    return { done: true, timeS: this.t, text: '' };
  }
}
