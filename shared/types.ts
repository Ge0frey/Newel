/** The shapes that the validator, the drop box and the pages agree on. The Python side writes the same JSON. */

/** UTC, to the minute: 2027-01-05T06:00Z */
export type Iso = string;

export interface Point {
  lat: number;
  lon: number;
}
export interface Sighting extends Point {
  at: Iso;
}
export interface Place extends Point {
  label: string;
}

export const DISTANCES = [15, 25, 40] as const;
export type Km = (typeof DISTANCES)[number];

// ---------- the record ----------

/** Kilometers along and across the direction of the line, one list per path, every `step` hours from the start. */
export interface Paths {
  step: number;
  along: number[][];
  across: number[][];
  /** The share of each path. Without it they all count the same. */
  weights?: number[];
}
/** An exact, short form for paths made as one middle line with random offsets and their mirror images. */
export interface Fan {
  who: string;
  weight: number;
  /** The middle line, once a day: along, across. */
  middle: [number[], number[]];
  /** Ten offsets, along then across. Path k and its mirror image are middle ± offset × spread × growth(hour). */
  offsets: [number[], number[]];
  spread: number;
}

export type PromiseState = 'waiting' | 'kept' | 'broken' | 'never' | 'silent' | 'ungraded';

export interface BuoyPromise {
  state: PromiseState;
  /** Hours after the round's start. Null when Newel stayed silent. */
  promised: number | null;
  crossed: number | null;
  /** How far the paths are spread out around their middle before the promise is read from them. */
  widen: number;
}

export interface RoundBuoy extends Point {
  id: string;
  /** The compass direction it drifted the day before. The line lies that way. */
  bearing: number;
  /** Where it really went: km along and across, hourly. It ends early if the buoy stopped reporting. */
  track: [number[], number[]] | null;
  /** The same as hourly latitudes and longitudes, for anyone who checks the scores. */
  positions?: [number, number][] | null;
  promises: Record<string, BuoyPromise>;
  paths?: Paths;
  fans?: Fan[];
}

export interface RoundMiner {
  hotkey: string;
  name: string;
  /** Shares of the free model's error removed: 0.17 is 17% better. Null for a missed round. */
  gain: number | null;
  path_gain: number | null;
  promise_gain: number | null;
  weight: number;
  fingerprint: string | null;
  received: Iso | null;
  uid?: number;
  /** The gains its pay rests on: the last seven rounds, oldest first, this one included. */
  gains?: (number | null)[];
  /** How many miners handed in nearly the same paths and split the payment for this round, itself included. */
  crowd?: number;
  /** The same for each of `gains`. */
  crowds?: number[];
  /** Why its file didn't count. */
  note?: string | null;
}

export type RoundState = 'open' | 'sealed' | 'drifting' | 'graded' | 'skipped' | 'archived';

export interface Round {
  id: string;
  state: RoundState;
  start: Iso;
  opens?: Iso;
  closes?: Iso;
  /** The public random number that drew the buoys. */
  beacon?: number;
  random?: string;
  margin_version: string;
  miners: RoundMiner[];
  buoys: RoundBuoy[];
  /** The block just after the cutoff, where the fingerprints can be read. */
  block?: number;
  weights_block?: number;
  /** The hotkey that ran the round. Its own locked file holds the free model's paths. */
  validator?: string;
  /** The free model's file. */
  free?: { fingerprint: string; received: Iso };
  /** Whose paths the promises rest on, by the weights in force when the round closed. Nobody's: the free model's. */
  shares?: Record<string, number>;
  /** What the miners were asked, exactly as it was published. */
  question?: { reporting: string[]; buoys: { id: string; past: [number, number][] }[] };
  note?: string;
}

/** A round in the list of rounds. */
export type RoundHead = Pick<Round, 'id' | 'state' | 'start' | 'opens' | 'closes' | 'margin_version' | 'note'>;

/** The first round on testnet. The site ships the days before it, as an archive. */
export const FIRST_LIVE = '2026-12-24';

/** One line of the record, without its paths. */
export interface PromiseRow extends Point {
  round: string;
  buoy: string;
  km: Km;
  state: PromiseState;
  promised: number | null;
  crossed: number | null;
}

export interface Archive {
  rounds: Round[];
  /** The buoy that opens the home page. */
  shown: { round: string; buoy: string; km: Km };
  /** The four strategies on that buoy. */
  miners: MinerCard[];
  /** Per distance: how many real arrivals came after the promise, and how many there were. By number of sightings. */
  held: Record<'one' | 'two', Record<string, [number, number]>>;
}

export interface MinerCard {
  name: string;
  hotkey: string | null;
  strategy: string;
  cheat: boolean;
  /** Share of the weights. */
  share: number;
  /** Gain over the free model per round, oldest first. Null for a missed round. */
  gains: (number | null)[];
  /** How many near-copies split the payment for its last round, itself included. */
  crowd?: number;
  sample: { fans?: Fan[]; paths?: Paths; promised: number | null } | null;
  uid?: number | null;
  /** Run by Newel's own team. */
  team?: boolean;
}

export interface Miners {
  updated: Iso | null;
  rounds: string[];
  /** The latest round with only the buoy that the site opens with. */
  shown: { round: Round; km: Km } | null;
  miners: MinerCard[];
  netuid?: number | null;
  block?: number | null;
}

// ---------- an incident ----------

export type AnswerKind = 'deadline' | 'act_now' | 'not_before' | 'no_data';

export interface Refusal {
  /** near: under 15 km. disagree: the forecasts end too far apart. fast: fast water, with one sighting or no paid miner. */
  reason: 'near' | 'disagree' | 'fast';
  km: number;
}

export interface Answer {
  kind: AnswerKind;
  /** The deadline; for not_before, the end of the forecast. */
  until: Iso | null;
  /** The place is beyond 40 km, so the time is that of a line 40 km out, which must be crossed first. */
  at_least: boolean;
  refusal: Refusal | null;
  basis: 'one sighting' | 'two sightings';
  /** How many of the incident's sightings had been given. */
  sightings: number;
  distance_km: number;
  bearing: number;
  miners: number;
  source: 'miners' | 'standard model only';
  margin_version: string;
  at: Iso;
  /** Where the object could be, in km from the newest sighting and in the direction of the line. */
  paths: Paths | null;
}

export interface Boat extends Point {
  id: string;
  name: string;
  base: string;
  knots: number;
  /** Hours to get ready. */
  ready: number;
  sample: boolean;
}

export interface PlanBoat extends Boat {
  order_by: Iso | null;
  reaches: Iso | null;
  crosses_land: boolean;
}

export interface Plan {
  role: string;
  approved: Iso;
  /** The answer it was approved on, by position in the incident's list. -1 when the newest question had none. */
  answer: number;
  /** How many sightings there were. Later ones are not part of the plan. */
  sightings?: number;
  boats: PlanBoat[];
}

export interface Incident {
  id: string;
  example: boolean;
  /** Set for the saved example: its clock stands still at this time, and no miner answers it again. */
  clock: Iso | null;
  created: Iso;
  /** When the last question was asked: the 90 seconds count from here. */
  asked: Iso;
  /** The officer's time zone, so that everyone with the link reads the same local time. */
  zone: string;
  sightings: Sighting[];
  place: Place;
  answers: Answer[];
  /** Miners that have answered the newest question, and miners that were asked. */
  answered: number;
  miners: number;
  /** False when the validator hasn't been seen for a minute. */
  online: boolean;
  plan: Plan | null;
}

export interface Status {
  online: boolean;
  seen: Iso | null;
  next_round: Iso;
  latest_graded: string | null;
  first_results: Iso | null;
  netuid: number | null;
}
