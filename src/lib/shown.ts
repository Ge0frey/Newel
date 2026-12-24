import type { MinerCard, Miners, Round } from '../../shared/types';
import saved from '../data/shown.json';
import { api } from './api';
import { type Drift, driftOf } from './drift';
import { type Loaded, useLoad } from './hooks';

/** One promise with what each miner had forecast for it. */
export interface Shown {
  live: boolean;
  round: Round;
  drift: Drift;
  cards: MinerCard[];
}

/** An archived example comes with the page itself, for the time before the first graded round and for a lost connection. */
const SAVED = saved as unknown as { round: Round; miners: MinerCard[] };
const EXAMPLE: Shown = { live: false, round: SAVED.round, drift: driftOf(SAVED.round, SAVED.round.buoys[0]!, 25), cards: SAVED.miners };

function latest(told: Miners | undefined): Shown | null {
  const round = told?.shown?.round;
  const buoy = round?.buoys[0];
  return told?.shown && round && buoy ? { live: true, round, drift: driftOf(round, buoy, told.shown.km), cards: told.miners } : null;
}

/** The latest live example, or the archived one. Null until it is known which, so the page never changes its mind. */
export function useShown(): { shown: Shown | null; told: Loaded<Miners>; again: () => void } {
  const [told, again] = useLoad(api.miners, []);
  const shown = told.state === 'loading' ? null : (latest(told.value) ?? EXAMPLE);
  return { shown, told, again };
}
