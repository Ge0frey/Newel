import { distance, KM_PER_DEGREE, wrap } from '../../shared/geo';
import type { Point } from '../../shared/types';

/** Natural Earth's coast in squares of 10 degrees, loaded only where it is needed. Numbers are thousandths of a degree. */
export interface Square {
  land: number[][][];
  coast: number[][];
  towns: [string, number, number, number][];
}

const SIZE = 10;
const EMPTY: Square = { land: [], coast: [], towns: [] };
const loaded = new Map<string, Promise<Square>>();
let names: Promise<Set<string>> | undefined;

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json() as Promise<T>;
}

export function squareAt(lat: number, lon: number): Promise<Square> {
  const key = `${Math.floor(lat / SIZE) * SIZE}_${Math.floor(wrap(lon) / SIZE) * SIZE}`;
  let square = loaded.get(key);
  if (!square) {
    names ??= get<string[]>('/geo/squares.json').then((list) => new Set(list));
    square = names.then((all) => (all.has(key) ? get<Square>(`/geo/land/${key}.json`) : EMPTY));
    square.catch(() => {
      loaded.delete(key);
      names = undefined;
    });
    loaded.set(key, square);
  }
  return square;
}

/** Every square within some kilometers of a place. */
export function squaresNear(p: Point, km: number): Promise<Square[]> {
  const north = km / KM_PER_DEGREE;
  const east = north / Math.max(0.1, Math.cos((p.lat * Math.PI) / 180));
  const list = new Set<Promise<Square>>();
  for (let la = Math.floor((p.lat - north) / SIZE); la <= Math.floor((p.lat + north) / SIZE); la++)
    for (let lo = Math.floor((p.lon - east) / SIZE); lo <= Math.floor((p.lon + east) / SIZE); lo++)
      list.add(squareAt(la * SIZE + 1, lo * SIZE + 1));
  return Promise.all(list);
}

function inside(square: Square, p: Point): boolean {
  const [x, y] = [wrap(p.lon) * 1000, p.lat * 1000];
  let odd = false;
  for (const polygon of square.land)
    for (const r of polygon)
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        const [xi, yi, xj, yj] = [r[i]!, r[i + 1]!, r[j]!, r[j + 1]!];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
      }
  return odd;
}

/** Km from a point to the nearest coast of its square. */
function toShore(square: Square, p: Point): number {
  const k = Math.cos((p.lat * Math.PI) / 180);
  const at = (r: number[], i: number) => [((r[i]! / 1000 - wrap(p.lon)) * k) as number, r[i + 1]! / 1000 - p.lat] as const;
  let best = Infinity;
  for (const line of square.coast)
    for (let i = 0; i + 3 < line.length; i += 2) {
      const [ax, ay] = at(line, i);
      const [bx, by] = at(line, i + 2);
      const [dx, dy] = [bx - ax, by - ay];
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, (ax + t * dx) ** 2 + (ay + t * dy) ** 2);
    }
  return Math.sqrt(best) * KM_PER_DEGREE;
}

/** How far inland a point is: 0 at sea. */
export async function inland(p: Point): Promise<number> {
  const square = await squareAt(p.lat, p.lon);
  return inside(square, p) ? toShore(square, p) : 0;
}

const HARBOR_KM = 4;

/** Whether the straight route from a base to a meeting point runs over land. The first kilometers are the harbor. */
export async function crossesLand(base: Point, to: Point): Promise<boolean> {
  const km = distance(base, to);
  const east = wrap(to.lon - base.lon);
  const steps = Math.min(1500, Math.ceil(km / 1.5));
  for (let i = 1; i < steps; i++) {
    const f = i / steps;
    if (f * km < HARBOR_KM) continue;
    const p = { lat: base.lat + f * (to.lat - base.lat), lon: wrap(base.lon + f * east) };
    if (inside(await squareAt(p.lat, p.lon), p)) return true;
  }
  return false;
}
