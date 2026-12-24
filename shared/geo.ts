import type { Point } from './types';

export const KM_PER_DEGREE = 111.2;
const RAD = Math.PI / 180;

/** A longitude, or a difference of longitudes, within -180 to 180. */
export const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** Kilometers north and east of a start, on a flat map around it. */
export function toKm(p: Point, start: Point): [number, number] {
  return [(p.lat - start.lat) * KM_PER_DEGREE, wrap(p.lon - start.lon) * KM_PER_DEGREE * Math.cos(start.lat * RAD)];
}

export function toDegrees(north: number, east: number, start: Point): Point {
  return {
    lat: start.lat + north / KM_PER_DEGREE,
    lon: wrap(start.lon + east / (KM_PER_DEGREE * Math.cos(start.lat * RAD))),
  };
}

/** Compass bearing in degrees of a displacement. */
export const bearing = (north: number, east: number) => (Math.atan2(east, north) / RAD + 360) % 360;

/** From km along and across a bearing (across is to the right) to km north and east. */
export function unturn(along: number, across: number, degrees: number): [number, number] {
  const c = Math.cos(degrees * RAD);
  const s = Math.sin(degrees * RAD);
  return [along * c - across * s, along * s + across * c];
}

/** Great-circle distance in km. Boats can come from far away, where the flat map would be wrong. */
export function distance(a: Point, b: Point): number {
  const h =
    Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin((wrap(b.lon - a.lon) * RAD) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(h))) * KM_PER_DEGREE) / RAD;
}
