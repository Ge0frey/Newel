import type { Fan, Km, Paths, PromiseState, Round, RoundBuoy } from '../../shared/types';
import { lerpAt, type Series } from '../dye/plume';
import { span } from './format';

/** One promise about one buoy, ready to draw: its possible paths, its line and where it really went. */
export interface Drift {
  round: string;
  archived: boolean;
  buoy: string;
  lat: number;
  lon: number;
  start: number;
  km: Km;
  state: PromiseState;
  promised: number | null;
  crossed: number | null;
  /** Minutes between the promised time and the crossing. Negative when the buoy came early. */
  spare: number | null;
  paths: Series[];
  weights: number[];
  step: number;
  track: Series | null;
}

export const STEP = 3;
const HOURS = 72;
const growth = (h: number) => (h / 24) ** 0.8;

function fromFan(f: Fan): Series[] {
  const n = f.offsets[0].length;
  return Array.from({ length: 2 * n }, (_, k) => {
    const sign = k < n ? 1 : -1;
    const at = (axis: 0 | 1) =>
      Array.from(
        { length: HOURS / STEP + 1 },
        (_, i) => lerpAt(f.middle[axis], 24, i * STEP) + sign * f.offsets[axis][k % n]! * f.spread * growth(i * STEP),
      );
    return [at(0), at(1)];
  });
}

/** All paths with their shares, spread out around their own middle by `widen`. */
export function expand(source: { fans?: Fan[]; paths?: Paths }, widen = 1): Pick<Drift, 'paths' | 'weights' | 'step'> {
  let paths: Series[] = [];
  let weights: number[] = [];
  let step = STEP;
  if (source.fans) {
    for (const f of source.fans) {
      const set = fromFan(f);
      paths.push(...set);
      weights.push(...set.map(() => f.weight / set.length));
    }
  } else if (source.paths) {
    step = source.paths.step;
    paths = source.paths.along.map((a, k) => [a, source.paths!.across[k]!]);
    weights = source.paths.weights ?? paths.map(() => 1);
  }
  const total = weights.reduce((a, w) => a + w, 0) || 1;
  weights = weights.map((w) => w / total);
  if (widen !== 1 && paths.length) {
    const middle = ([0, 1] as const).map((axis) =>
      paths[0]![axis].map((_, i) => paths.reduce((a, q, k) => a + q[axis][i]! * weights[k]!, 0)),
    );
    paths = paths.map((q) => {
      const wide = (axis: 0 | 1) => q[axis].map((v, i) => middle[axis]![i]! + widen * (v - middle[axis]![i]!));
      return [wide(0), wide(1)];
    });
  }
  return { paths, weights, step };
}

const cache = new WeakMap<RoundBuoy, Map<Km, Drift>>();

export function driftOf(round: Round, buoy: RoundBuoy, km: Km): Drift {
  let kept = cache.get(buoy);
  if (!kept) cache.set(buoy, (kept = new Map()));
  let drift = kept.get(km);
  if (!drift) {
    const p = buoy.promises[km]!;
    drift = {
      round: round.id,
      archived: round.state === 'archived',
      buoy: buoy.id,
      lat: buoy.lat,
      lon: buoy.lon,
      start: Date.parse(round.start),
      km,
      state: p.state,
      promised: p.promised,
      crossed: p.crossed,
      spare: p.promised !== null && p.crossed !== null ? Math.round((p.crossed - p.promised) * 60) : null,
      ...expand(buoy, p.widen),
      track: buoy.track,
    };
    kept.set(km, drift);
  }
  return drift;
}

export const crossed = (d: Drift) => d.crossed !== null && d.state !== 'silent';

/** What happened, in a few words. The pieces don't break across lines. */
export function caption(d: Drift): string[] {
  if (d.state === 'broken') return [`${span(d.spare!)} early`];
  if (d.state === 'kept') return [span(d.spare!), 'to spare'];
  if (d.state === 'never') return [`${Math.max(1, Math.round(d.km - (d.track ? d.track[0].at(-1)! : 0)))} km short`];
  if (d.state === 'waiting') return ['Still drifting'];
  if (d.state === 'ungraded') return ['Not graded'];
  return ['No promise'];
}

export const replayPath = (d: Pick<Drift, 'round' | 'buoy' | 'km'>, by = '') =>
  `/record/${d.round}/${d.buoy}/${d.km}${by ? `?by=${by}` : ''}`;

/** Broken: earliest first. Kept: closest calls first. */
export const bySpare = (a: Drift, b: Drift) => (a.spare ?? 0) - (b.spare ?? 0) || a.start - b.start || a.buoy.localeCompare(b.buoy);
