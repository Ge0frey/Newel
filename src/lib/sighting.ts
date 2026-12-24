import { EARLIER_H, sightingProblem } from '../../shared/incident';
import type { Point } from '../../shared/types';
import { moment } from './format';
import { inland } from './land';

const HOUR = 3600_000;
const value = (s: string) => (s.trim() === '' || Number.isNaN(Number(s)) ? null : Number(s));

export const point = (lat: string, lon: string): Point | null => {
  const [a, b] = [value(lat), value(lon)];
  return a === null || b === null ? null : { lat: a, lon: b };
};

export const minute = (ms: number) => `${new Date(ms).toISOString().slice(0, 16)}Z`;

/** Whether a position is in the water, give or take `tolerance` km. Without a coastline nothing is refused here: the
 * miners have no ocean data on land either. */
export const afloat = async (p: Point | null, tolerance: number) => !p || Math.abs(p.lat) > 90 || (await inland(p)) <= tolerance;

/** What to fix about the newest sighting, or nothing when it can be sent. */
export function newestFix(p: Point, at: number | null, now: number, zone: string, dry: boolean): string {
  const problem = sightingProblem({ ...p, at: minute(at ?? now) }, now);
  if (problem === 'range') return 'That is not a position. Latitude goes up to 90, longitude up to 180.';
  if (problem === 'poles') return 'Newel doesn’t cover positions beyond 70° north or south.';
  if (!dry) return 'That position is on land. Move it to the water.';
  if (problem === 'future') return `That time is in the future. It is now ${moment(now, zone).long} ${moment(now, zone).hm}.`;
  if (problem === 'old') return 'That was more than 24 hours ago. Enter a newer sighting.';
  return '';
}

export const earlyEnough = (newest: number, earlier: number) => {
  const gap = (newest - earlier) / HOUR;
  return gap >= EARLIER_H[0] && gap <= EARLIER_H[1];
};
