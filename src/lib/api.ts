import type { Archive, Incident, Miners, Plan, PlanBoat, Place, Round, Sighting, Status } from '../../shared/types';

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

let archive: Promise<Archive> | undefined;
export const api = {
  status: () => call<Status>('/api/status'),
  miners: () => call<Miners>('/api/miners'),
  incident: (id: string) => call<Incident>(`/api/incidents/${id}`),
  create: (value: NewIncident) => call<{ id: string }>('/api/incidents', value),
  replay: (zone: string) => call<{ id: string }>('/api/incidents', { replay: true, zone }),
  addSighting: (id: string, value: Sighting) => call<Incident>(`/api/incidents/${id}/sightings`, value),
  approve: (id: string, value: { role: string; answer: number; boats: PlanBoat[] }) =>
    call<Plan>(`/api/incidents/${id}/plan`, value),
  round: (id: string) => call<Round>(`/api/rounds/${id}`),
  /** The eight archived days ship with the site, so they are there even when nothing else is. */
  archive: () =>
    (archive ??= call<Archive>('/archive.json').catch((e) => {
      archive = undefined;
      throw e;
    })),
};
