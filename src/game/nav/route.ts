export interface RoutePoint {
  x: number;
  z: number;
}

export interface RouteInstruction {
  pointIndex: number;
  message: string;
}

export interface NavState {
  active: boolean;
  points: RoutePoint[];
  cum: number[];
  instructions: RouteInstruction[];
  destLabel: string;
  lastIndex: number;
}

export const nav: NavState = {
  active: false,
  points: [],
  cum: [],
  instructions: [],
  destLabel: '',
  lastIndex: 0,
};

export function setRoute(points: RoutePoint[], instructions: RouteInstruction[], destLabel: string): void {
  nav.points = points;
  nav.instructions = instructions;
  nav.destLabel = destLabel;
  nav.lastIndex = 0;
  nav.active = points.length >= 2;
  nav.cum = [0];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dz = points[i].z - points[i - 1].z;
    nav.cum[i] = nav.cum[i - 1] + Math.sqrt(dx * dx + dz * dz);
  }
}

export interface RouteProgress {
  index: number;
  offRouteM: number;
  nextText: string;
  distToNextM: number;
  remainingM: number;
}

export function clearRoute(): void {
  nav.active = false;
  nav.points = [];
  nav.cum = [];
  nav.instructions = [];
  nav.destLabel = '';
  nav.lastIndex = 0;
}

export function routeProgress(x: number, z: number): RouteProgress | null {
  if (!nav.active) return null;

  const searchStart = Math.max(0, nav.lastIndex - 5);
  const searchEnd = Math.min(nav.points.length - 2, nav.lastIndex + 60);

  let closestIndex = nav.lastIndex;
  let closestDist = Infinity;
  let closestT = 0;

  for (let i = searchStart; i < searchEnd; i++) {
    const p0 = nav.points[i];
    const p1 = nav.points[i + 1];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const lenSq = dx * dx + dz * dz;
    const len = Math.sqrt(lenSq);

    if (len === 0) continue;

    const t = ((x - p0.x) * dx + (z - p0.z) * dz) / lenSq;
    const clampedT = Math.max(0, Math.min(1, t));
    const projX = p0.x + clampedT * dx;
    const projZ = p0.z + clampedT * dz;
    const dist = Math.sqrt((x - projX) ** 2 + (z - projZ) ** 2);

    if (dist < closestDist) {
      closestDist = dist;
      closestIndex = i;
      closestT = clampedT;
    }
  }

  nav.lastIndex = closestIndex;
  const along = nav.cum[closestIndex] + closestT * (nav.cum[closestIndex + 1] - nav.cum[closestIndex]);

  let nextText = 'Arrive';
  let distToNextM = nav.cum[nav.cum.length - 1] - along;

  for (const inst of nav.instructions) {
    if (inst.pointIndex > closestIndex) {
      nextText = inst.message;
      distToNextM = nav.cum[inst.pointIndex] - along;
      break;
    }
  }

  const remainingM = nav.cum[nav.cum.length - 1] - along;

  return {
    index: closestIndex,
    offRouteM: closestDist,
    nextText,
    distToNextM,
    remainingM,
  };
}
