import { distance } from './geo';
import type { Place, Sighting } from './types';

/** The rules for an incident. The form shows them beside the field, and the API applies them again. */
export const MAX_LATITUDE = 70;
export const MAX_AGE_H = 24;
export const EARLIER_H = [6, 24] as const;
export const MAX_DRIFT_KMH = 12; // faster than any current
const GIVE_KM = 10; // sightings aren't exact

const HOUR = 3600_000;

export type Problem = 'range' | 'poles' | 'time' | 'future' | 'old';

export function sightingProblem(s: Sighting, now: number): Problem | null {
  const t = Date.parse(s.at);
  if (!(Math.abs(s.lat) <= 90 && Math.abs(s.lon) <= 180)) return 'range';
  if (Math.abs(s.lat) > MAX_LATITUDE) return 'poles';
  if (Number.isNaN(t)) return 'time';
  if (t > now + 60_000) return 'future';
  if (now - t > MAX_AGE_H * HOUR) return 'old';
  return null;
}

/** An earlier sighting must be 6 to 24 hours older than the newest. */
export function earlierIsUsable(newest: Sighting, earlier: Sighting): boolean {
  const gap = (Date.parse(newest.at) - Date.parse(earlier.at)) / HOUR;
  return gap >= EARLIER_H[0] && gap <= EARLIER_H[1];
}

/** Two sightings that can't be of the same drifting object. Usually a minus sign is missing. */
export function tooFarApart(a: Sighting, b: Sighting): boolean {
  const hours = Math.abs(Date.parse(a.at) - Date.parse(b.at)) / HOUR;
  return distance(a, b) > GIVE_KM + MAX_DRIFT_KMH * hours;
}

export function placeIsValid(p: Place): boolean {
  return Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 && p.label.length <= 60;
}

/** The two sightings an answer rests on: the newest, and the oldest one that is 6 to 24 hours older. */
export function basis(sightings: Sighting[]): { newest: Sighting; earlier: Sighting | null } {
  const byTime = [...sightings].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const newest = byTime[0]!;
  return { newest, earlier: byTime.slice(1).filter((s) => earlierIsUsable(newest, s)).at(-1) ?? null };
}
