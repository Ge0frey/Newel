import {
  type Archive,
  FIRST_LIVE,
  type Incident,
  type Km,
  type Miners,
  type Plan,
  type PlanBoat,
  type Place,
  type PromiseRow,
  type Round,
  type RoundHead,
  type Sighting,
  type Status,
} from '../../shared/types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Every call ends: after 12 seconds it counts as failed, and the screen offers to try again. */
async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    signal: AbortSignal.timeout(12_000),
    ...(body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const value = (await res.json().catch(() => null)) as T & { error?: string };
  if (!res.ok || value === null) throw new ApiError(res.status, value?.error ?? res.statusText);
  return value;
}

export interface NewIncident {
  example: boolean;
  zone: string;
  sightings: Sighting[];
  place: Place;
}

const PAGE = 500; // rows of the record per request

let archive: Promise<Archive> | undefined;
const rounds = new Map<string, Promise<Round>>();
export const api = {
  status: () => call<Status>('/api/status'),
  miners: () => call<Miners>('/api/miners'),
  incident: (id: string) => call<Incident>(`/api/incidents/${id}`),
  create: (value: NewIncident) => call<{ id: string }>('/api/incidents', value),
  replay: (zone: string) => call<{ id: string }>('/api/incidents', { replay: true, zone }),
  addSighting: (id: string, value: Sighting) => call<Incident>(`/api/incidents/${id}/sightings`, value),
  approve: (id: string, value: { role: string; answer: number; boats: PlanBoat[] }) =>
    call<Plan>(`/api/incidents/${id}/plan`, value),
  rounds: () => call<RoundHead[]>('/api/rounds'),
  /** A live round with all its paths, fetched once per visit. */
  round: (id: string) => {
    if (!rounds.has(id)) {
      const asked = call<Round>(`/api/rounds/${id}`);
      asked.catch(() => rounds.delete(id));
      rounds.set(id, asked);
    }
    return rounds.get(id)!;
  },
  /** Every promise of the live rounds at one distance, without pictures. */
  promises: async (km: Km) => {
    const rows: PromiseRow[] = [];
    for (let more = true; more; ) {
      const page = await call<{ rows: PromiseRow[] }>(`/api/promises?km=${km}&offset=${rows.length}`);
      rows.push(...page.rows);
      more = page.rows.length === PAGE;
    }
    return { km, rows };
  },
  /** Any round, live or archived. */
  find: async (id: string): Promise<Round> => {
    const old = id < FIRST_LIVE && (await api.archive()).rounds.find((r) => r.id === id);
    return old || api.round(id);
  },
  /** The eight archived days ship with the site, so they are there even when nothing else is. */
  archive: () =>
    (archive ??= call<Archive>('/archive.json').catch((e) => {
      archive = undefined;
      throw e;
    })),
};
