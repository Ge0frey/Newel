import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Status } from '../shared/types';
import { hex } from '../worker/auth';
import { key, MINER, OTHER, Site, STRANGER, VALIDATOR } from './site';

const NOON = Date.parse('2026-12-24T12:00:00Z');
const HOUR = 3600_000;
const ago = (hours: number) => `${new Date(NOON - hours * HOUR).toISOString().slice(0, 16)}Z`;
const sha256 = async (body: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))));

let site: Site;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  site = new Site();
  site.at(NOON);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('signed calls', () => {
  beforeEach(async () => {
    await site.register();
  });
  const send = (wrong = {}, who = MINER) => site.signed(who, 'GET', '/api/work', '', wrong);
  const upload = (wrong = {}) => site.signed(VALIDATOR, 'PUT', '/api/miners', '{}', wrong);

  it('takes a call that Bittensor’s own SDK signed', async () => {
    const validator = '5GbVPzNr7ANGAWbDPL9KxB6DVZ26TDCKz2vuCQ1MSMaBagvq';
    site.env.NEWEL_VALIDATOR_HOTKEY = validator;
    site.at(1798130172036);
    const headers = {
      'X-Bittensor-Hotkey': validator,
      'X-Bittensor-Nonce': '1798130172036446695',
      'X-Bittensor-Signature':
        '0x4a45aee9f43a2aa04f4dc96469a208702c782d4d848a63450f900c8e8450271bb5acb5d433220e1f9e304f5e1693e10784200fd0b4444200dd00c104ec89358c',
      'X-Bittensor-Receiver': validator,
    };
    const body = '{"hotkeys":{"5FqTy6Yp9XVRWogW4zuN6Api2YbBL7xddPUZaj8sUoYs7vke":3}}';
    expect((await site.call('PUT', '/api/miners?from=python', body, headers)).status).toBe(200);
    expect((await site.call('PUT', '/api/miners?from=python', body.replace(':3', ':4'), headers)).status).toBe(401);
  });

  it('refuses a call that isn’t signed, or was signed for another validator', async () => {
    expect((await site.call('GET', '/api/work')).status).toBe(401);
    expect((await send({ receiver: OTHER.address })).status).toBe(401);
    expect((await send()).status).toBe(200);
  });

  it('refuses a call that was changed after it was signed', async () => {
    expect(await upload({ body: '{"ranking":[]}' })).toMatchObject({ status: 401, value: { error: 'the signature is wrong' } });
    expect((await upload({ path: '/api/miners?more=1' })).status).toBe(401);
    expect((await upload()).status).toBe(200);
  });

  it.each([
    [61, 401],
    [59, 200],
    [-4, 200],
    [-6, 401],
  ])('a call signed %s seconds ago: %s', async (seconds, status) => {
    expect((await send({ nonce: `${NOON - seconds * 1000}000000` })).status).toBe(status);
  });

  it('knows only the hotkeys that are registered, and forgets the others', async () => {
    expect((await send({}, STRANGER)).status).toBe(401);
    await site.signed(VALIDATOR, 'PUT', '/api/miners', { hotkeys: { [STRANGER.address]: 5 } });
    expect((await send({}, STRANGER)).status).toBe(200);
    expect((await send({}, MINER)).status).toBe(401);
  });

  it('lets nobody but the validator write rounds, answers and the ranking', async () => {
    const { value } = await site.call('POST', '/api/incidents', { sightings: [{ lat: 13, lon: -59, at: ago(1) }], place: { lat: 13.1, lon: -59.4 } });
    for (const path of ['/api/rounds/2026-12-24', '/api/miners', `/api/answers/${value.id}`])
      expect(await site.signed(MINER, 'PUT', path, '{}\n{}')).toMatchObject({ status: 401, value: { error: 'only the validator can do this' } });
  });
});

describe('a round’s files', () => {
  const [OPENS, CLOSES] = ['2026-12-24T08:00:00Z', '2026-12-24T09:00:00Z'];
  const files = '/api/rounds/2026-12-24/files';
  beforeEach(async () => {
    site.at(OPENS);
    await site.register();
    await site.round('2026-12-24', { state: 'open', opens: OPENS, closes: CLOSES });
  });
  const upload = (body = 'locked', who = MINER) => site.signed(who, 'POST', files, body);

  it('are taken from the opening to the last millisecond before the cutoff, and not after', async () => {
    for (const [time, status] of [
      [Date.parse(OPENS) - 1, 409],
      [Date.parse(OPENS), 201],
      [Date.parse(CLOSES) - 1, 201],
      [Date.parse(CLOSES), 409],
      [Date.parse(CLOSES) + HOUR, 409],
    ] as const) {
      site.at(time);
      expect((await upload()).status, new Date(time).toISOString()).toBe(status);
    }
  });

  it('come back byte for byte, with their fingerprint and the time they arrived', async () => {
    site.at('2026-12-24T08:12:34.567Z');
    const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 256);
    const sent = await site.signed(MINER, 'POST', files, bytes);
    const back = await site.call('GET', `${files}/${MINER.address}`);
    expect(back.value).toEqual(bytes);
    expect(back.headers.get('x-newel-fingerprint')).toBe(sent.value.fingerprint);
    expect(back.headers.get('x-newel-received')).toBe('2026-12-24T08:12:34.567Z');
  });

  it('can be replaced by a newer one until the cutoff, but never by an older one that arrives late', async () => {
    const sent = (body: string, second: number) =>
      site.signed(MINER, 'POST', files, body, { nonce: `${Date.parse(OPENS) + second * 1000}000000` });
    site.at(Date.parse(OPENS) + 30_000);
    expect((await sent('first', 10)).status).toBe(201);
    expect((await sent('second', 20)).value.fingerprint).toBe(await sha256('second'));
    expect(await sent('late', 15)).toMatchObject({ status: 409, value: { error: 'a newer file is here already' } });
    expect((await sent('second', 20)).status).toBe(201); // the same upload, sent again after a lost connection
    expect(new TextDecoder().decode((await site.call('GET', `${files}/${MINER.address}`)).value)).toBe('second');
  });

  it('are kept apart per miner', async () => {
    await upload('mine', MINER);
    await upload('theirs', OTHER);
    expect(new TextDecoder().decode((await site.call('GET', `${files}/${MINER.address}`)).value)).toBe('mine');
    expect((await site.call('GET', `${files}/${STRANGER.address}`)).status).toBe(404);
  });

  it('have to fit: a megabyte, from a registered miner, for a round that exists', async () => {
    expect((await site.signed(MINER, 'POST', files, new Uint8Array(1_000_000))).status).toBe(201);
    expect((await site.signed(MINER, 'POST', files, new Uint8Array(1_000_001))).status).toBe(413);
    expect((await upload('x', STRANGER)).status).toBe(401);
    expect((await site.signed(MINER, 'POST', '/api/rounds/2026-12-23/files', 'x')).status).toBe(404);
  });
});

describe('the record', () => {
  // buoy, km, state, promised, crossed, lat, lon
  const rows = [
    ['a', 25, 'kept', 20, 30, 1, 1],
    ['b', 25, 'broken', 30, 25, 1, 1],
    ['c', 25, 'broken', 30, 10, 1, 1],
    ['d', 25, 'never', 40, null, 1, 1],
    ['d', 15, 'kept', 12, 14, 1, 1],
  ];
  const ids = (value: { rows: { buoy: string }[] }) => value.rows.map((r) => r.buoy);

  it('gives a round back exactly as the validator sent it', async () => {
    const doc = { id: '2026-12-23', buoys: [{ id: 'é', at: 1.5 }] };
    await site.round('2026-12-23', { state: 'graded', note: 'short' }, doc);
    await site.round('2026-12-24', { state: 'open' });
    expect((await site.call('GET', '/api/rounds/2026-12-23')).value).toEqual(doc);
    expect((await site.call('GET', '/api/rounds')).value).toEqual([
      { id: '2026-12-24', state: 'open' },
      { id: '2026-12-23', state: 'graded', note: 'short' },
    ]);
    expect((await site.call('GET', '/api/rounds/2026-12-22')).status).toBe(404);
  });

  it('lists broken promises first, the worst on top, and counts every kind', async () => {
    await site.round('2026-12-23', { state: 'graded', rows });
    const { value } = await site.call('GET', '/api/promises?km=25');
    expect(ids(value).slice(0, 2)).toEqual(['c', 'b']);
    expect(value.counts).toEqual({ kept: 1, broken: 2, never: 1 });
    expect(ids((await site.call('GET', '/api/promises?km=25&state=kept')).value)).toEqual(['a']);
    expect(ids((await site.call('GET', '/api/promises?km=15')).value)).toEqual(['d']);
  });

  it('updates a promise when its round is graded, instead of listing it twice', async () => {
    await site.round('2026-12-23', { state: 'drifting', rows: [['a', 25, 'waiting', 20, null, 1, 1]] });
    await site.round('2026-12-23', { state: 'graded', rows: [['a', 25, 'broken', 20, 11, 1, 1]] });
    const { value } = await site.call('GET', '/api/promises');
    expect(value.counts).toEqual({ broken: 1 });
    expect(value.rows).toMatchObject([{ state: 'broken', promised: 20, crossed: 11 }]);
  });

  it.each(['km=30', 'state=good', 'round=today', 'offset=-1', 'offset=x'])('refuses ?%s', async (query) => {
    expect((await site.call('GET', `/api/promises?${query}`)).status).toBe(400);
  });
});

describe('an incident', () => {
  const sighting = { lat: 13, lon: -59, at: ago(1) };
  const place = { lat: 13.1, lon: -59.4, label: 'Needham’s Point' };
  const create = (over: object = {}, headers = {}) => site.call('POST', '/api/incidents', { sightings: [sighting], place, zone: 'America/Barbados', ...over }, headers);
  const show = async (id: string) => (await site.call('GET', `/api/incidents/${id}`)).value;
  const work = async (who = MINER) => (await site.signed(who, 'GET', '/api/work')).value.incidents;
  const answer = (id: string, sightings = 1, over = {}) =>
    site.signed(VALIDATOR, 'PUT', `/api/answers/${id}`, { kind: 'deadline', until: ago(-20), sightings, paths: { step: 3 }, ...over });
  beforeEach(async () => {
    await site.register();
  });

  it('goes to the miners, their paths go to the validator, and the answer comes back', async () => {
    const { id } = (await create()).value;
    expect(await show(id)).toMatchObject({ sightings: [sighting], place, zone: 'America/Barbados', answers: [], answered: 0, miners: 2 });
    expect(await work()).toMatchObject([{ id, sightings: [sighting], place, forecasts: [] }]);
    const paths = { north: [[1, 2]], east: [[3, 4]] };
    expect((await site.signed(MINER, 'POST', `/api/incidents/${id}/forecasts`, { question: 1, ...paths })).status).toBe(201);
    expect(await work(OTHER)).toMatchObject([{ forecasts: [] }]); // no miner sees what another one sent
    expect(await work(VALIDATOR)).toMatchObject([{ forecasts: [{ hotkey: MINER.address, paths }] }]);
    expect((await show(id)).answered).toBe(1);
    expect((await answer(id)).status).toBe(200);
    expect(await show(id)).toMatchObject({ answers: [{ kind: 'deadline', until: ago(-20) }] });
    expect(await work()).toEqual([]);
    expect((await site.signed(OTHER, 'POST', `/api/incidents/${id}/forecasts`, { question: 1, ...paths })).status).toBe(409);
  });

  it.each([
    ['no sighting', { sightings: [] }],
    ['a sighting without a position', { sightings: [{ at: ago(1) }] }],
    ['a position as text', { sightings: [{ ...sighting, lat: '13' }] }],
    ['a position off the globe', { sightings: [{ ...sighting, lon: 181 }] }],
    ['a position near a pole', { sightings: [{ ...sighting, lat: 71 }] }],
    ['a sighting in the future', { sightings: [{ ...sighting, at: ago(-1) }] }],
    ['a sighting more than a day old', { sightings: [{ ...sighting, at: ago(25) }] }],
    ['two sightings 5 hours apart', { sightings: [sighting, { ...sighting, at: ago(6) }] }],
    ['two sightings 25 hours apart', { sightings: [sighting, { ...sighting, at: ago(26) }] }],
    ['a time nobody can read', { sightings: [{ ...sighting, at: 'yesterday noon' }] }],
    ['a minus sign missing, 12 hours apart', { sightings: [sighting, { ...sighting, lat: -13, at: ago(13) }] }],
    ['no place', { place: undefined }],
    ['a place off the globe', { place: { ...place, lat: 91 } }],
  ])('is refused with %s', async (_, over) => {
    expect((await create(over)).status).toBe(400);
    expect(await work()).toEqual([]);
  });

  it('keeps every time in one form, whatever form it came in', async () => {
    const { id } = (await create({ sightings: [{ ...sighting, at: '24 Dec 2026 10:59:30 UTC' }] })).value;
    expect((await show(id)).sightings).toEqual([{ ...sighting, at: '2026-12-24T10:59Z' }]);
  });

  it('hands out the newest questions first, so that stuck ones hold up nobody, and lets them go after a day', async () => {
    for (let i = 0; i < 25; i++) await create({}, { 'cf-connecting-ip': `10.0.0.${i}` });
    site.at(NOON + 1000);
    const { id } = (await create({}, { 'cf-connecting-ip': '10.0.1.1' })).value;
    const waiting = await work(VALIDATOR);
    expect(waiting.length).toBe(20);
    expect(waiting[0].id).toBe(id);
    site.at(NOON + 25 * HOUR);
    expect(await work()).toEqual([]);
  });

  it('refuses a new sighting that can’t be the same object', async () => {
    const { id } = (await create({ sightings: [{ ...sighting, at: ago(8) }] })).value;
    const add = (over: object) => site.call('POST', `/api/incidents/${id}/sightings`, { ...sighting, ...over });
    expect(await add({ lon: 59 })).toMatchObject({ status: 400, value: { error: 'sighting: nothing drifts that far in that time' } });
    expect((await add({ lat: 13.6 })).status).toBe(200); // 56 km in 7 hours: a strong current
  });

  it('F11: takes a second sighting later, asks the miners again and keeps the first answer listed', async () => {
    const { id } = (await create({ sightings: [{ ...sighting, at: ago(8) }] })).value;
    await site.signed(MINER, 'POST', `/api/incidents/${id}/forecasts`, { question: 1, north: [], east: [] });
    await answer(id);
    const add = (over: object) => site.call('POST', `/api/incidents/${id}/sightings`, { ...sighting, ...over });
    expect((await add({ at: ago(8) })).status).toBe(400); // there is one at that time
    expect((await add({ at: ago(-1) })).status).toBe(400);
    expect(await add({})).toMatchObject({ status: 200, value: { sightings: [{ at: ago(8) }, { at: ago(1) }] } });
    expect(await work(VALIDATOR)).toMatchObject([{ id, forecasts: [] }]); // paths for the old question are left out
    expect((await site.signed(MINER, 'POST', `/api/incidents/${id}/forecasts`, { question: 1 })).status).toBe(409);
    expect((await answer(id, 1)).status).toBe(409); // an answer to the old question comes too late
    expect((await answer(id, 2, { until: ago(-30) })).status).toBe(200);
    const { answers } = await show(id);
    expect(answers).toMatchObject([{ until: ago(-20), paths: null }, { until: ago(-30), paths: { step: 3 } }]);
  });

  it('keeps the plan that was approved, on the newest answer only', async () => {
    const { id } = (await create({ sightings: [{ ...sighting, at: ago(8) }] })).value;
    await answer(id);
    const boat = { id: 'b', name: 'Tug', base: 'Bridgetown', lat: 13.1, lon: -59.6, knots: 12, ready: 1, sample: true, order_by: ago(-3), reaches: ago(-6) };
    const approve = (over: object = {}) => site.call('POST', `/api/incidents/${id}/plan`, { role: 'Duty officer', answer: 0, boats: [boat], ...over });
    for (const over of [{ role: ' ' }, { boats: [] }, { boats: [{ ...boat, knots: 0 }] }, { boats: [{ ...boat, name: '' }] }])
      expect((await approve(over)).status, JSON.stringify(over).slice(0, 60)).toBe(400);
    expect((await show(id)).plan).toBeNull();
    expect((await approve()).status).toBe(201);
    expect((await show(id)).plan).toEqual({
      role: 'Duty officer',
      approved: '2026-12-24T12:00Z',
      answer: 0,
      sightings: 1,
      boats: [{ ...boat, order_by: '2026-12-24T15:00Z', reaches: '2026-12-24T18:00Z', crosses_land: false }],
    });
    await site.call('POST', `/api/incidents/${id}/sightings`, sighting);
    expect((await show(id)).plan).toMatchObject({ answer: 0, sightings: 1 }); // it still says what it rests on
    expect(await approve()).toMatchObject({ status: 409, value: { error: 'there is a newer answer' } }); // the old deadline is no basis for a new plan
    expect(await approve({ answer: -1 })).toMatchObject({ status: 201, value: { answer: -1, sightings: 2 } }); // "act now", while nobody answers
    await answer(id, 2);
    expect((await approve({ answer: -1 })).status).toBe(409);
    expect(await approve({ answer: 1 })).toMatchObject({ status: 201, value: { answer: 1, sightings: 2 } });
    await site.call('POST', `/api/incidents/${id}/sightings`, { ...sighting, at: ago(0) });
    await answer(id, 3);
    const drawn = (await show(id)).answers.map((a: { paths: unknown }) => a.paths !== null);
    expect(drawn).toEqual([false, true, true]); // the plan's page still draws the paths it was approved on
  });

  it('from the saved example has its answer at once, and never reaches the miners', async () => {
    const { id } = (await create({ replay: true })).value;
    const saved = await show(id);
    expect(saved).toMatchObject({ example: true });
    expect(saved.answers.length).toBeGreaterThan(0);
    expect(saved.clock).toBeTruthy();
    expect(await work()).toEqual([]);
    expect((await site.call('POST', `/api/incidents/${id}/sightings`, sighting)).status).toBe(409);
  });

  it('is limited to five a minute for one visitor and 400 sightings a day for all', async () => {
    const from = (n: number) => ({ 'cf-connecting-ip': `192.0.2.${n}` });
    const five = async (n: number) => {
      for (let i = 0; i < 5; i++) expect((await create({}, from(n))).status).toBe(201);
    };
    await five(1);
    expect((await create({}, from(1))).status).toBe(429);
    for (let n = 2; n <= 79; n++) await five(n);
    const { id } = (await create({ sightings: [{ ...sighting, at: ago(8) }] }, from(80))).value;
    const add = (hours: number) => site.call('POST', `/api/incidents/${id}/sightings`, { ...sighting, at: ago(hours) });
    for (const hours of [7, 6, 5, 4]) expect((await add(hours)).status).toBe(200);
    expect(await create({}, from(81))).toMatchObject({ status: 429, value: { error: 'too many questions today' } });
    expect((await add(3)).status).toBe(429); // a new sighting asks the ocean model as much as a new incident
    site.at(NOON + 24 * HOUR + 1000);
    expect((await create({ sightings: [{ ...sighting, at: ago(-24) }] }, from(1))).status).toBe(201);
    const kept = JSON.stringify(site.db.sql.prepare('SELECT * FROM incidents').all());
    expect(kept).not.toContain('192.0.2.'); // addresses are counted, never kept
  });
});

describe('the status', () => {
  const status = async (): Promise<Status> => (await site.call('GET', '/api/status')).value;
  beforeEach(async () => {
    await site.register();
  });

  it('is online for a minute after the validator last asked for work. Miners don’t count', async () => {
    await site.signed(MINER, 'GET', '/api/work');
    expect(await status()).toMatchObject({ online: false, seen: null });
    await site.signed(VALIDATOR, 'GET', '/api/work');
    site.at(NOON + 59_999);
    expect((await status()).online).toBe(true);
    site.at(NOON + 60_000);
    expect((await status()).online).toBe(false);
  });

  it('names the next round and when the first results are due', async () => {
    expect(await status()).toMatchObject({ next_round: '2026-12-25T08:00Z', latest_graded: null, first_results: null });
    await site.round('2026-12-24', { state: 'drifting', start: '2026-12-24T12:00Z' });
    expect((await status()).first_results).toBe('2026-12-27T15:00Z');
    await site.round('2026-12-24', { state: 'graded', start: '2026-12-24T12:00Z' });
    expect(await status()).toMatchObject({ latest_graded: '2026-12-24', first_results: null });
    site.at('2026-12-25T07:59:59Z');
    expect((await status()).next_round).toBe('2026-12-25T08:00Z');
  });
});

describe('everything else', () => {
  it('is refused in words, without details from the inside', async () => {
    expect((await site.call('GET', '/api/nothing')).status).toBe(404);
    expect((await site.call('GET', '/api/rounds/latest')).status).toBe(404);
    expect((await site.call('GET', '/api/incidents/unknown')).status).toBe(404);
    expect((await site.call('POST', '/api/incidents', '{"sightings":')).status).toBe(400);
    expect((await site.call('POST', '/api/incidents', 'x'.repeat(5_001))).status).toBe(413);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    site.db.sql.exec('DROP TABLE rounds');
    expect(await site.call('GET', '/api/rounds')).toMatchObject({ status: 500, value: { error: 'something went wrong here' } });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('an address with one wrong letter isn’t a hotkey', async () => {
    await site.register();
    const typo = { ...MINER, address: MINER.address.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')) };
    expect((await site.signed(typo, 'GET', '/api/work')).status).toBe(401);
    expect(key(2).address).toBe(MINER.address);
  });
});
