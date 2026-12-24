import example from '../shared/example.json';
import { basis, earlierIsUsable, MAX_AGE_H, placeIsValid, sightingProblem, tooFarApart } from '../shared/incident';
import type { Answer, Incident, Plan, PlanBoat, Sighting, Status } from '../shared/types';
import { caller, Refused, hex } from './auth';
import type { Env } from './env';

/** The drop box: takes signed files, serves the record, and passes incidents to the miners and answers back. */
const MAX_FILE = 1_000_000;
const MAX_FORECAST = 60_000;
const MAX_PER_DAY = 400; // sightings, because each new one is a new question to the ocean model
const MAX_PER_MINUTE = 5;
const MAX_SIGHTINGS = 8;
const OFFLINE_AFTER_MS = 60_000;
const ROUND_ID = /^\d{4}-\d{2}-\d{2}$/;

const iso = (ms: number) => new Date(ms).toISOString();
const minute = (ms: number) => `${iso(ms).slice(0, 16)}Z`;

const json = (value: unknown, status = 200, cache = 'no-store') => raw(JSON.stringify(value), status, cache);
const raw = (body: string, status = 200, cache = 'no-store') =>
  new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache } });

async function read(request: Request, limit: number): Promise<Uint8Array> {
  if (Number(request.headers.get('content-length') ?? 0) > limit) throw new Refused(413, `more than ${limit} bytes`);
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.length > limit) throw new Refused(413, `more than ${limit} bytes`);
  return body;
}

function parse<T>(body: Uint8Array): T {
  try {
    const value = JSON.parse(new TextDecoder().decode(body));
    if (value && typeof value === 'object') return value as T;
  } catch {
    // falls through
  }
  throw new Refused(400, 'the body has to be a JSON object');
}

async function kept(env: Env, name: string): Promise<string | null> {
  return (await env.DB.prepare('SELECT value FROM kept WHERE name = ?').bind(name).first<{ value: string }>())?.value ?? null;
}
const keep = (env: Env, name: string, value: string) =>
  env.DB.prepare('INSERT INTO kept VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET value = ?2').bind(name, value);

async function registered(env: Env, hotkey: string) {
  if (!(await env.DB.prepare('SELECT 1 AS yes FROM hotkeys WHERE hotkey = ?').bind(hotkey).first()))
    throw new Refused(401, 'this hotkey isn’t registered on the subnet');
}
function validatorOnly(env: Env, hotkey: string) {
  if (hotkey !== env.NEWEL_VALIDATOR_HOTKEY) throw new Refused(401, 'only the validator can do this');
}

// ---------- incidents ----------

interface IncidentRow {
  id: string;
  created: string;
  asked: string;
  open: number;
  example: number;
  zone: string;
  sightings: string;
  place: string;
  answers: string;
  plan: string | null;
  clock: string | null;
}

const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
const words = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const TOO_FAR = 'nothing drifts that far in that time';

function sighting(v: unknown): Sighting {
  const s = (v ?? {}) as Partial<Sighting>;
  const at = Date.parse(words(s.at, 30)); // saved in one form only: other programs read fewer of them than this one does
  return { lat: number(s.lat), lon: number(s.lon), at: Number.isNaN(at) ? '' : minute(at) };
}

function zoneOf(v: unknown): string {
  const zone = words(v, 60);
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function newId(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0, o, 1, i or l, which are easy to mix up
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => letters[b % letters.length]).join('');
}

/** A visitor is counted, not known: the address is hashed with a random value that is replaced every day. */
async function visitor(request: Request, env: Env, now: number): Promise<string> {
  const today = iso(now).slice(0, 10);
  let salt = await kept(env, 'salt');
  if (!salt?.startsWith(today)) {
    salt = `${today} ${crypto.randomUUID()}`;
    await keep(env, 'salt', salt).run();
  }
  const seed = new TextEncoder().encode(`${salt} ${request.headers.get('cf-connecting-ip') ?? 'local'}`);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', seed))).slice(0, 16);
}

async function createIncident(request: Request, env: Env, now: number) {
  const body = parse<Record<string, unknown>>(await read(request, 5_000));
  if (body.replay === true) return replayExample(request, env, zoneOf(body.zone), now);
  const given = (Array.isArray(body.sightings) ? body.sightings : []).slice(0, 2).map(sighting);
  const place = (body.place ?? {}) as Record<string, unknown>;
  const to = { lat: number(place.lat), lon: number(place.lon), label: words(place.label, 60) || 'The place' };
  if (!given.length) throw new Refused(400, 'where was it seen?');
  const { newest } = basis(given);
  const problem = sightingProblem(newest, now);
  if (problem) throw new Refused(400, `sighting: ${problem}`);
  const other = given.find((s) => s !== newest);
  if (other && (!earlierIsUsable(newest, other) || !(Math.abs(other.lat) <= 90 && Math.abs(other.lon) <= 180)))
    throw new Refused(400, 'sighting: the earlier one must be 6 to 24 hours older');
  if (other && tooFarApart(newest, other)) throw new Refused(400, `sighting: ${TOO_FAR}`);
  if (!placeIsValid(to)) throw new Refused(400, 'place: not a position');

  const who = await admit(request, env, now);
  const id = newId();
  await env.DB.prepare(
    `INSERT INTO incidents (id, created, asked, visitor, example, zone, sightings, place)
     VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7)`,
  )
    .bind(id, iso(now), who, body.example === true ? 1 : 0, zoneOf(body.zone), JSON.stringify(given), JSON.stringify(to))
    .run();
  return json({ id }, 201);
}

/** Open-Meteo's daily limit is shared by everyone, the daily rounds included, so questions are limited too. */
async function admitToday(env: Env, now: number) {
  const asked = await env.DB.prepare('SELECT sum(json_array_length(sightings)) AS day FROM incidents WHERE asked > ?')
    .bind(iso(now - 86_400_000))
    .first<{ day: number | null }>();
  if ((asked?.day ?? 0) >= MAX_PER_DAY) throw new Refused(429, 'too many questions today');
}

async function admit(request: Request, env: Env, now: number): Promise<string> {
  const who = await visitor(request, env, now);
  const made = await env.DB.prepare('SELECT count(*) AS recent FROM incidents WHERE created > ?1 AND visitor = ?2')
    .bind(iso(now - 60_000), who)
    .first<{ recent: number }>();
  if ((made?.recent ?? 0) >= MAX_PER_MINUTE) throw new Refused(429, 'too many incidents in a minute');
  await admitToday(env, now);
  return who;
}

/** The saved example as an incident of its own: it has its answer already, and its clock stands still. */
async function replayExample(request: Request, env: Env, zone: string, now: number) {
  const who = await admit(request, env, now);
  const id = newId();
  await env.DB.prepare(
    `INSERT INTO incidents (id, created, asked, open, visitor, example, zone, sightings, place, answers, clock)
     VALUES (?1, ?2, ?3, 0, ?4, 1, ?5, ?6, ?7, ?8, ?3)`,
  )
    .bind(
      id,
      iso(now),
      example.clock,
      who,
      zone,
      JSON.stringify(example.sightings),
      JSON.stringify(example.place),
      JSON.stringify(example.answers),
    )
    .run();
  return json({ id }, 201);
}

async function incidentRow(env: Env, id: string): Promise<IncidentRow> {
  const row = await env.DB.prepare('SELECT * FROM incidents WHERE id = ?').bind(id).first<IncidentRow>();
  if (!row) throw new Refused(404, 'no such incident');
  return row;
}

async function showIncident(env: Env, id: string, now: number) {
  const row = await incidentRow(env, id);
  const sightings = JSON.parse(row.sightings) as Sighting[];
  const counts = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM forecasts WHERE incident = ?1 AND question = ?2) AS answered,
            (SELECT count(*) FROM hotkeys WHERE hotkey <> ?3) AS miners,
            (SELECT value FROM kept WHERE name = 'seen') AS seen`,
  )
    .bind(id, sightings.length, env.NEWEL_VALIDATOR_HOTKEY)
    .first<{ answered: number; miners: number; seen: string | null }>();
  const incident: Incident = {
    id,
    example: row.example === 1,
    created: row.created,
    asked: row.asked,
    zone: row.zone,
    sightings,
    place: JSON.parse(row.place),
    answers: JSON.parse(row.answers),
    answered: counts?.answered ?? 0,
    miners: counts?.miners ?? 0,
    online: isOnline(counts?.seen ?? null, now),
    plan: row.plan ? JSON.parse(row.plan) : null,
    clock: row.clock,
  };
  return json(incident);
}

const isOnline = (seen: string | null, now: number) => seen !== null && now - Date.parse(seen) < OFFLINE_AFTER_MS;

async function addSighting(request: Request, env: Env, id: string, now: number) {
  const added = sighting(parse(await read(request, 2_000)));
  const row = await incidentRow(env, id);
  if (row.clock) throw new Refused(409, 'the saved example can’t be changed');
  const list = JSON.parse(row.sightings) as Sighting[];
  if (list.length >= MAX_SIGHTINGS) throw new Refused(409, 'this incident has enough sightings');
  if (list.some((s) => s.at === added.at)) throw new Refused(400, 'sighting: there is already one at that time');
  const { newest } = basis([...list, added]);
  if (newest === added) {
    const problem = sightingProblem(added, now);
    if (problem) throw new Refused(400, `sighting: ${problem}`);
  } else if (!earlierIsUsable(newest, added) || !(Math.abs(added.lat) <= 90 && Math.abs(added.lon) <= 180)) {
    throw new Refused(400, 'sighting: an earlier one must be 6 to 24 hours older');
  }
  if (list.some((s) => tooFarApart(s, added))) throw new Refused(400, `sighting: ${TOO_FAR}`);
  await admitToday(env, now);
  const done = await env.DB.prepare(
    'UPDATE incidents SET sightings = ?2, asked = ?3, open = 1 WHERE id = ?1 AND sightings = ?4',
  )
    .bind(id, JSON.stringify([...list, added]), iso(now), row.sightings)
    .run();
  if (!done.meta.changes) throw new Refused(409, 'someone else added a sighting just now');
  return showIncident(env, id, now);
}

async function approve(request: Request, env: Env, id: string, now: number) {
  const body = parse<Record<string, unknown>>(await read(request, 20_000));
  const row = await incidentRow(env, id);
  const answers = JSON.parse(row.answers) as Answer[];
  const role = words(body.role, 60);
  if (!role) throw new Refused(400, 'who approves it?');
  const sightings = (JSON.parse(row.sightings) as Sighting[]).length;
  const current = answers.findIndex((a) => a.sightings === sightings); // -1: the newest sighting has no answer yet
  if (answers.length && body.answer !== current) throw new Refused(409, 'there is a newer answer');
  const time = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? minute(Date.parse(v)) : null);
  const boats = (Array.isArray(body.boats) ? body.boats : []).slice(0, 12).map((b: Record<string, unknown>): PlanBoat => {
    const boat = {
      id: words(b.id, 40),
      name: words(b.name, 40),
      base: words(b.base, 60),
      lat: number(b.lat),
      lon: number(b.lon),
      knots: number(b.knots),
      ready: number(b.ready),
      sample: b.sample === true,
      order_by: time(b.order_by),
      reaches: time(b.reaches),
      crosses_land: b.crosses_land === true,
    };
    if (!boat.name || !(Math.abs(boat.lat) <= 90 && Math.abs(boat.lon) <= 180 && boat.knots > 0 && boat.ready >= 0))
      throw new Refused(400, 'a boat is missing something');
    return boat;
  });
  if (!boats.length) throw new Refused(400, 'pick at least one boat');
  const plan: Plan = { role, approved: row.clock ?? minute(now), answer: current, sightings, boats };
  await env.DB.prepare('UPDATE incidents SET plan = ?2 WHERE id = ?1').bind(id, JSON.stringify(plan)).run();
  return json(plan, 201);
}

/** What waits for an answer, the newest first, so that nobody waits behind a question that can't be answered. A miner
 * gets the questions, the validator also gets the miners' paths. */
async function work(request: Request, env: Env, now: number) {
  const by = await caller(request, new Uint8Array(), env.NEWEL_VALIDATOR_HOTKEY, now);
  const boss = by.hotkey === env.NEWEL_VALIDATOR_HOTKEY;
  if (!boss) await registered(env, by.hotkey);
  const open = await env.DB.prepare(
    'SELECT id, asked, sightings, place FROM incidents WHERE open = 1 AND asked > ? ORDER BY asked DESC LIMIT 20',
  )
    .bind(iso(now - MAX_AGE_H * 3600_000))
    .all<Pick<IncidentRow, 'id' | 'asked' | 'sightings' | 'place'>>();
  const incidents = open.results.map((r) => ({
    id: r.id,
    asked: r.asked,
    sightings: JSON.parse(r.sightings) as Sighting[],
    place: JSON.parse(r.place),
    forecasts: [] as { hotkey: string; paths: unknown }[],
  }));
  if (boss) {
    if (incidents.length) {
      const sent = await env.DB.prepare(
        'SELECT incident, question, hotkey, paths FROM forecasts WHERE incident IN (SELECT value FROM json_each(?))',
      )
        .bind(JSON.stringify(incidents.map((i) => i.id)))
        .all<{ incident: string; question: number; hotkey: string; paths: string }>();
      for (const f of sent.results) {
        const at = incidents.find((i) => i.id === f.incident);
        if (at?.sightings.length === f.question) at.forecasts.push({ hotkey: f.hotkey, paths: JSON.parse(f.paths) });
      }
    }
    const seen = await kept(env, 'seen');
    if (!seen || now - Date.parse(seen) > 20_000) await keep(env, 'seen', iso(now)).run();
  }
  return json({ now: iso(now), incidents });
}

async function takeForecast(request: Request, env: Env, id: string, now: number) {
  const body = await read(request, MAX_FORECAST);
  const by = await caller(request, body, env.NEWEL_VALIDATOR_HOTKEY, now);
  await registered(env, by.hotkey);
  const sent = parse<{ question?: unknown; north?: unknown; east?: unknown }>(body);
  const row = await incidentRow(env, id);
  const question = (JSON.parse(row.sightings) as Sighting[]).length;
  if (!row.open || sent.question !== question) throw new Refused(409, 'this question is closed');
  const paths = JSON.stringify({ north: sent.north, east: sent.east });
  await env.DB.prepare(
    `INSERT INTO forecasts VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (incident, question, hotkey) DO UPDATE SET received = ?4, paths = ?5`,
  )
    .bind(id, question, by.hotkey, iso(now), paths)
    .run();
  return json({ ok: true }, 201);
}

async function putAnswer(request: Request, env: Env, id: string, now: number) {
  const body = await read(request, 400_000);
  validatorOnly(env, (await caller(request, body, env.NEWEL_VALIDATOR_HOTKEY, now)).hotkey);
  const answer = parse<Answer>(body);
  const row = await incidentRow(env, id);
  const answers = JSON.parse(row.answers) as Answer[];
  const asked = (JSON.parse(row.sightings) as Sighting[]).length;
  if (answer.sightings !== asked) throw new Refused(409, 'a sighting was added in the meantime');
  const plan = row.plan ? (JSON.parse(row.plan) as Plan) : null;
  const others = answers.filter((a) => a.sightings !== asked);
  // only the newest answer keeps its paths, and the one that the plan rests on: the others are listed, not drawn
  const list = [...others.map((a, i) => (i === plan?.answer ? a : { ...a, paths: null })), answer];
  await env.DB.prepare('UPDATE incidents SET answers = ?2, open = 0 WHERE id = ?1 AND sightings = ?3')
    .bind(id, JSON.stringify(list), row.sightings)
    .run();
  return json({ ok: true });
}

// ---------- rounds ----------

async function takeFile(request: Request, env: Env, round: string, now: number) {
  const body = await read(request, MAX_FILE);
  const by = await caller(request, body, env.NEWEL_VALIDATOR_HOTKEY, now);
  await registered(env, by.hotkey);
  const row = await env.DB.prepare('SELECT opens, closes FROM rounds WHERE id = ?')
    .bind(round)
    .first<{ opens: string | null; closes: string | null }>();
  if (!row) throw new Refused(404, 'no such round');
  if (!row.opens || !row.closes || now < Date.parse(row.opens) || now >= Date.parse(row.closes))
    throw new Refused(409, 'this round is closed');
  const saved = await env.DB.prepare(
    `INSERT INTO files VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (round, hotkey) DO UPDATE SET nonce = ?3, received = ?4, fingerprint = ?5, signature = ?6, body = ?7
     WHERE excluded.nonce > files.nonce`,
  )
    .bind(round, by.hotkey, by.nonce, iso(now), by.digest, by.signature, body.toBase64())
    .run();
  if (!saved.meta.changes) {
    // an upload that was overtaken by a newer one doesn't count; the same one arriving twice does
    const have = await env.DB.prepare('SELECT nonce, received FROM files WHERE round = ? AND hotkey = ?')
      .bind(round, by.hotkey)
      .first<{ nonce: string; received: string }>();
    if (!have || have.nonce !== by.nonce) throw new Refused(409, 'a newer file is here already');
    return json({ round, fingerprint: by.digest, received: have.received }, 201);
  }
  return json({ round, fingerprint: by.digest, received: iso(now) }, 201);
}

async function giveFile(env: Env, round: string, hotkey: string) {
  const file = await env.DB.prepare('SELECT body, received, fingerprint FROM files WHERE round = ? AND hotkey = ?')
    .bind(round, hotkey)
    .first<{ body: string; received: string; fingerprint: string }>();
  if (!file) throw new Refused(404, 'no such file');
  return new Response(Uint8Array.fromBase64(file.body), {
    headers: {
      'content-type': 'application/octet-stream',
      'x-newel-received': file.received,
      'x-newel-fingerprint': file.fingerprint,
    },
  });
}

/** Two lines: a small summary with the rows for the record, then the whole round, which is stored without reading it. */
async function putRound(request: Request, env: Env, round: string, now: number) {
  const body = await read(request, 1_900_000);
  validatorOnly(env, (await caller(request, body, env.NEWEL_VALIDATOR_HOTKEY, now)).hotkey);
  const cut = body.indexOf(10);
  if (cut < 0) throw new Refused(400, 'two lines are needed: the summary, then the round');
  const { rows, ...summary } = parse<{ state: string; opens?: string; closes?: string; rows?: unknown[] }>(body.subarray(0, cut));
  const doc = new TextDecoder().decode(body.subarray(cut + 1));
  const list = [
    env.DB.prepare(
      `INSERT INTO rounds VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (id) DO UPDATE SET state = ?2, opens = ?3, closes = ?4, summary = ?5, doc = ?6, updated = ?7`,
    ).bind(round, summary.state, summary.opens ?? null, summary.closes ?? null, JSON.stringify(summary), doc, iso(now)),
  ];
  if (rows?.length)
    list.push(
      env.DB.prepare(
        `INSERT INTO promises
         SELECT ?1, value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, value ->> 6
         FROM json_each(?2) WHERE true
         ON CONFLICT (round, buoy, km) DO UPDATE SET state = excluded.state, promised = excluded.promised, crossed = excluded.crossed`,
      ).bind(round, JSON.stringify(rows)),
    );
  await env.DB.batch(list);
  return json({ ok: true });
}

async function listPromises(url: URL, env: Env) {
  const q = url.searchParams;
  const [state, km, round] = [q.get('state'), Number(q.get('km') ?? 25), q.get('round')];
  const offset = Number(q.get('offset') ?? 0);
  if (![15, 25, 40].includes(km)) throw new Refused(400, 'km has to be 15, 25 or 40');
  if (state && !/^(waiting|kept|broken|never|silent|ungraded)$/.test(state)) throw new Refused(400, 'unknown state');
  if (round && !ROUND_ID.test(round)) throw new Refused(400, 'unknown round');
  if (!Number.isInteger(offset) || offset < 0) throw new Refused(400, 'offset has to be a whole number');
  const where = 'km = ?1 AND (?2 IS NULL OR state = ?2) AND (?3 IS NULL OR round = ?3)';
  const [counts, rows] = await Promise.all([
    env.DB.prepare(`SELECT state, count(*) AS n FROM promises WHERE km = ?1 AND (?2 IS NULL OR round = ?2) GROUP BY state`)
      .bind(km, round)
      .all<{ state: string; n: number }>(),
    env.DB.prepare(
      `SELECT round, buoy, km, state, promised, crossed, lat, lon FROM promises WHERE ${where}
       ORDER BY state <> 'broken', crossed - promised, round DESC, buoy LIMIT 500 OFFSET ?4`,
    )
      .bind(km, state, round, offset)
      .all(),
  ]);
  return json({ counts: Object.fromEntries(counts.results.map((c) => [c.state, c.n])), rows: rows.results });
}

// ---------- everything else ----------

/** The next 08:00 UTC, when a round opens if the validator is awake. */
function nextRound(now: number): string {
  const today = Date.parse(`${iso(now).slice(0, 10)}T08:00:00Z`);
  return minute(now < today ? today : today + 86_400_000);
}

async function status(env: Env, now: number) {
  const [seen, saved, graded, first] = await Promise.all([
    kept(env, 'seen'),
    kept(env, 'status'),
    env.DB.prepare(`SELECT id FROM rounds WHERE state = 'graded' ORDER BY id DESC LIMIT 1`).first<{ id: string }>(),
    env.DB.prepare(`SELECT summary FROM rounds WHERE state IN ('open', 'sealed', 'drifting') ORDER BY id LIMIT 1`).first<{
      summary: string;
    }>(),
  ]);
  const more = saved ? (JSON.parse(saved) as Partial<Status>) : {};
  const start = first ? (JSON.parse(first.summary) as { start?: string }).start : undefined;
  const value: Status = {
    online: isOnline(seen, now),
    seen,
    next_round: more.next_round && Date.parse(more.next_round) > now ? more.next_round : nextRound(now),
    latest_graded: graded?.id ?? null,
    first_results: !graded && start ? minute(Date.parse(start) + 75 * 3600_000) : null,
    netuid: more.netuid ?? null,
  };
  return json(value);
}

async function putMiners(request: Request, env: Env, now: number) {
  const body = await read(request, 900_000);
  validatorOnly(env, (await caller(request, body, env.NEWEL_VALIDATOR_HOTKEY, now)).hotkey);
  const sent = parse<{ hotkeys?: Record<string, number>; ranking?: unknown; status?: unknown }>(body);
  const list = [];
  if (sent.hotkeys) {
    const known = Object.entries(sent.hotkeys);
    if (Array.isArray(sent.hotkeys) || known.some(([hotkey, uid]) => !/^5\w{47}$/.test(hotkey) || !Number.isInteger(uid)))
      throw new Refused(400, 'hotkeys has to map each hotkey to its uid');
    list.push(
      env.DB.prepare('DELETE FROM hotkeys WHERE hotkey NOT IN (SELECT key FROM json_each(?1))').bind(JSON.stringify(sent.hotkeys)),
      env.DB.prepare(
        'INSERT INTO hotkeys SELECT key, value FROM json_each(?1) WHERE true ON CONFLICT (hotkey) DO UPDATE SET uid = excluded.uid',
      ).bind(JSON.stringify(sent.hotkeys)),
    );
  }
  if (sent.ranking) list.push(keep(env, 'miners', JSON.stringify(sent.ranking)));
  if (sent.status) list.push(keep(env, 'status', JSON.stringify(sent.status)));
  if (list.length) await env.DB.batch(list);
  return json({ ok: true });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const now = Date.now();
  const [, , area, id, part, extra] = url.pathname.split('/');
  const call = `${request.method} ${area ?? ''}${id ? '/:id' : ''}${part ? `/${part}` : ''}${extra ? '/:key' : ''}`;
  if (area === 'rounds' && id && !ROUND_ID.test(id)) throw new Refused(404, 'no such round');
  switch (call) {
    case 'GET status':
      return status(env, now);
    case 'GET miners':
      return raw((await kept(env, 'miners')) ?? '{"updated":null,"rounds":[],"shown":null,"miners":[]}');
    case 'PUT miners':
      return putMiners(request, env, now);
    case 'GET promises':
      return listPromises(url, env);
    case 'GET rounds': {
      const list = await env.DB.prepare('SELECT summary FROM rounds ORDER BY id DESC LIMIT 60').all<{ summary: string }>();
      return raw(`[${list.results.map((r) => r.summary).join(',')}]`);
    }
    case 'GET rounds/:id': {
      const row = await env.DB.prepare('SELECT doc FROM rounds WHERE id = ?').bind(id).first<{ doc: string }>();
      if (!row) throw new Refused(404, 'no such round');
      return raw(row.doc, 200, 'public, max-age=30');
    }
    case 'PUT rounds/:id':
      return putRound(request, env, id!, now);
    case 'POST rounds/:id/files':
      return takeFile(request, env, id!, now);
    case 'GET rounds/:id/files/:key':
      return giveFile(env, id!, extra!);
    case 'GET work':
      return work(request, env, now);
    case 'POST incidents':
      return createIncident(request, env, now);
    case 'GET incidents/:id':
      return showIncident(env, id!, now);
    case 'POST incidents/:id/sightings':
      return addSighting(request, env, id!, now);
    case 'POST incidents/:id/plan':
      return approve(request, env, id!, now);
    case 'POST incidents/:id/forecasts':
      return takeForecast(request, env, id!, now);
    case 'PUT answers/:id':
      return putAnswer(request, env, id!, now);
    default:
      throw new Refused(404, 'no such address');
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (e) {
      if (e instanceof Refused) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'something went wrong here' }, 500);
    }
  },
};
