import { distance, toDegrees, unturn } from './geo';
import type { Answer, Boat, Point, Sighting } from './types';

/**
 * Rule 3. A boat gets ready, then steers in a straight line to meet the object on its middle path.
 * "Order by" is the latest moment to send it so that it still gets there an hour before the deadline.
 */
export const KMH_PER_KNOT = 1.852;
export const SPARE_H = 1;
export const HOURS = 72;

/** The middle of all paths, at any hour after the newest sighting. Without paths the object stays where it was seen. */
export function middlePath(answer: Answer | null, seen: Sighting): (hour: number) => Point {
  const p = answer?.paths;
  if (!p?.along.length) return () => ({ lat: seen.lat, lon: seen.lon });
  const last = p.along[0]!.length - 1;
  const share = p.weights ?? p.along.map(() => 1);
  const total = share.reduce((a, w) => a + w, 0);
  const mean = (lines: number[][], i: number) => lines.reduce((a, q, k) => a + q[i]! * share[k]!, 0) / total;
  const nodes = Array.from({ length: last + 1 }, (_, i) => {
    const [north, east] = unturn(mean(p.along, i), mean(p.across, i), answer!.bearing);
    return toDegrees(north, east, seen);
  });
  return (hour) => {
    const x = Math.min(last, Math.max(0, hour / p.step));
    const i = Math.min(last - 1, Math.floor(x));
    const a = nodes[i]!;
    const b = nodes[i + 1] ?? a;
    return { lat: a.lat + (b.lat - a.lat) * (x - i), lon: a.lon + (b.lon - a.lon) * (x - i) };
  };
}

export interface Timing {
  boat: Boat;
  /** Hours after the sighting at which it meets the object if ordered now. Null: not within 72 hours. */
  meets: number | null;
  /** Hours after the sighting. Null when there is no deadline. */
  orderBy: number | null;
  /** By how much the order time has passed, in minutes. 0 when there is still time. */
  lateBy: number;
  /** Where it would meet the object, for drawing and for checking the route against land. */
  at: Point;
}

/** All hours count from the newest sighting. `deadline` is null when no time was promised. */
export function timing(boat: Boat, where: (hour: number) => Point, now: number, deadline: number | null): Timing {
  const kmh = boat.knots * KMH_PER_KNOT;
  let meets: number | null = null;
  for (let m = 0; now + boat.ready + m / 60 <= HOURS; m++) {
    const h = now + boat.ready + m / 60;
    if (distance(boat, where(h)) <= (kmh * m) / 60) {
      meets = h;
      break;
    }
  }
  if (deadline === null) return { boat, meets, orderBy: null, lateBy: 0, at: where(meets ?? now) };
  const goal = deadline - SPARE_H;
  const orderBy = goal - distance(boat, where(goal)) / kmh - boat.ready;
  return { boat, meets, orderBy, lateBy: Math.max(0, (now - orderBy) * 60), at: where(orderBy >= now ? goal : (meets ?? goal)) };
}

/** Boats that can still make it first, then by who gets there first. */
export function sortBoats(list: Timing[]): Timing[] {
  return [...list].sort(
    (a, b) => Number(a.lateBy > 0) - Number(b.lateBy > 0) || (a.meets ?? Infinity) - (b.meets ?? Infinity),
  );
}
