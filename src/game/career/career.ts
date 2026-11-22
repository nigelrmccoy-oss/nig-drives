import type { PiClass } from '../tuning/piRating';
import { readVersioned, writeVersioned, nowIso } from '../save/storage';
import { getActiveDriver } from '../save/drivers';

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
  medals: Record<string, Medal>;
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
