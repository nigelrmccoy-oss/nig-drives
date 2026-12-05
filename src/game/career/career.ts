import type { PiClass } from '../tuning/piRating';
import { EVENTS, medalFor, type CareerEvent, type Medal as EventMedal } from './events';
import { readVersioned, writeVersioned, nowIso } from '../save/storage';
import { getActiveDriver } from '../save/drivers';
import { PACK_VEHICLE_IDS } from '../vehicles/Vehicle';

export const CAREER_SCHEMA = 1;

export type Medal = {
  id: string;
  earnedAt: string;
  metadata?: Record<string, unknown>;
};

export const CLASS_ORDER: PiClass[] = ['D', 'C', 'B', 'A', 'S', 'R'];

export interface CareerDoc {
  schema: number;
  app: 'nig-drives';
  updatedAt: string;
  credits: number;
  owned: string[];
  unlocked: PiClass[];
  best: Record<string, number>;
  medals: Record<string, EventMedal>;
}

function careerKey(): string {
  return `nigdrives.driver.${getActiveDriver().id}.career.v1`;
}

function careerBak(): string {
  return `nigdrives.driver.${getActiveDriver().id}.career.bak`;
}

function fresh(): CareerDoc {
  return {
    schema: CAREER_SCHEMA,
    app: 'nig-drives',
    updatedAt: nowIso(),
    credits: 20000,
    owned: ['golf_18carb'],
    unlocked: ['D'],
    best: {},
    medals: {},
  };
}

export function loadCareer(): CareerDoc {
  const r = readVersioned<CareerDoc>({
    key: careerKey(),
    backupKey: careerBak(),
    currentSchema: CAREER_SCHEMA,
    migrate: (raw) => ({ ...fresh(), ...(raw as Partial<CareerDoc>), schema: CAREER_SCHEMA }),
    validate: (d) => d,
    createDefault: fresh,
  });
  return r.value ?? fresh();
}

export function saveCareer(doc: CareerDoc): void {
  writeVersioned(careerKey(), careerBak(), { ...doc, updatedAt: nowIso() });
}

/** Credits from the D–R score: 200 → 4,800; 300 → 10,800; 600 → 43,200; 900 → 97,200. */
export function carPrice(score: number): number {
  return Math.round((score * score * 0.12) / 100) * 100;
}

/** Gold pays 100%, silver 60%, bronze 30% of the payout; repeats of an event already medalled pay a quarter. Medalling every event of a class unlocks the next class. */
export function finishEvent(ev: CareerEvent, timeS: number): { medal: EventMedal | null; credits: number; unlockedNow: PiClass | null } {
  const doc = loadCareer();
  const medal = medalFor(ev, timeS);
  const had = doc.medals[ev.id];
  let credits = 0;
  if (medal) {
    const share = medal === 'gold' ? 1 : medal === 'silver' ? 0.6 : 0.3;
    credits = Math.round(ev.payout * share * (had ? 0.25 : 1));
    const rank: Record<EventMedal, number> = { gold: 3, silver: 2, bronze: 1 };
    if (!had || rank[medal] > rank[had]) doc.medals[ev.id] = medal;
  }
  if (doc.best[ev.id] === undefined || timeS < doc.best[ev.id]) doc.best[ev.id] = timeS;
  doc.credits += credits;
  let unlockedNow: PiClass | null = null;
  const next = CLASS_ORDER[CLASS_ORDER.indexOf(ev.cls) + 1];
  if (next && !doc.unlocked.includes(next) && EVENTS.filter((e) => e.cls === ev.cls).every((e) => doc.medals[e.id])) {
    doc.unlocked.push(next);
    unlockedNow = next;
  }
  saveCareer(doc);
  return { medal, credits, unlockedNow };
}

export function buyCar(modelId: string, price: number, cls: PiClass): { ok: boolean; error?: string } {
  const doc = loadCareer();
  if (doc.owned.includes(modelId)) return { ok: false, error: 'Already in your garage' };
  if (!doc.unlocked.includes(cls)) return { ok: false, error: `Class ${cls} is locked` };
  if (doc.credits < price) return { ok: false, error: 'Not enough credits' };
  doc.credits -= price;
  doc.owned.push(modelId);
  saveCareer(doc);
  return { ok: true };
}

/** Returns the list of vehicles available for purchase (not already owned). */
export function availableCars(): string[] {
  const doc = loadCareer();
  return PACK_VEHICLE_IDS.filter((id) => !doc.owned.includes(id));
}
