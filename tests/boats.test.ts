import { describe, expect, it } from 'vitest';
import { middlePath, sortBoats, timing } from '../shared/boats';
import { basis, earlierIsUsable, sightingProblem, tooFarApart } from '../shared/incident';
import { apartFix } from '../src/lib/sighting';
import type { Answer, Boat, Point } from '../shared/types';

// Along a meridian one degree is 111.2 km, and a knot is 1.852 km/h, so every case below can be done by hand.
const boat = (over: Partial<Boat>): Boat => ({ id: 'b', name: 'Boat', base: '', lat: 0, lon: 0, knots: 10, ready: 0, sample: false, ...over });
const still = (p: Point) => () => p;
const northward = (kmh: number) => (h: number) => ({ lat: (kmh * h) / 111.2, lon: 0 });

describe('F7: order-by times', () => {
  it('object at rest 55.6 km away, 10 knots, 1 h to get ready, deadline at 10 h', () => {
    // 55.6 / 18.52 = 3.002 h at sea. There an hour early: 10 - 1 - 3.002 - 1 = 4.998 h
    const t = timing(boat({ lat: 0.5, ready: 1 }), still({ lat: 0, lon: 0 }), 0, 10);
    expect(t.orderBy).toBeCloseTo(4.998, 3);
    expect(t.lateBy).toBe(0);
    expect(t.meets).toBeCloseTo(1 + 181 / 60, 5); // counted in whole minutes
  });

  it('the same boat, 6 h after the sighting: 60 minutes too late', () => {
    const t = timing(boat({ lat: 0.5, ready: 1 }), still({ lat: 0, lon: 0 }), 6, 10);
    expect(t.lateBy).toBeCloseTo(60.1, 1);
  });

  it('object drifting toward the boat at 1 km/h', () => {
    // At 20 h it is 20 km closer: (100.08 - 20) / 37.04 = 2.162 h at sea, 20 - 2.162 - 2 = 15.838 h
    const t = timing(boat({ lat: 0.9, knots: 20, ready: 2 }), northward(1), 0, 21);
    expect(t.orderBy).toBeCloseTo(15.838, 3);
  });

  it('object drifting away from the boat at 2 km/h', () => {
    // At 20 h it is 95.6 km away: 95.6 / 46.3 = 2.065 h, 20 - 2.065 - 0.5 = 17.435 h
    const t = timing(boat({ lat: 0.5, knots: 25, ready: 0.5 }), northward(-2), 0, 21);
    expect(t.orderBy).toBeCloseTo(17.435, 3);
    // Ordered now it needs 46.3 x = 55.6 + 2 (0.5 + x), so x = 1.278 h, or 77 whole minutes
    expect(t.meets).toBeCloseTo(0.5 + 77 / 60, 5);
  });

  it('a boat too slow to get there within the forecast', () => {
    const t = timing(boat({ lat: 4, knots: 3 }), still({ lat: 0, lon: 0 }), 0, 30);
    expect(t.meets).toBeNull();
    expect(t.lateBy / 60).toBeCloseTo(444.8 / 5.556 - 29, 2);
  });

  it('a route across the 180° line is one degree long, not 359', () => {
    const t = timing(boat({ lon: 179.5 }), still({ lat: 0, lon: -179.5 }), 0, null);
    expect(t.meets).toBeCloseTo(361 / 60, 5); // 111.2 / 18.52 = 6.004 h
    expect(t.orderBy).toBeNull();
  });

  it('lists boats that can make it first, soonest first', () => {
    const at = still({ lat: 0, lon: 0 });
    const list = [boat({ id: 'late', lat: 2 }), boat({ id: 'slow', lat: 0.6 }), boat({ id: 'fast', lat: 0.6, knots: 30 })];
    expect(sortBoats(list.map((b) => timing(b, at, 0, 8))).map((t) => t.boat.id)).toEqual(['fast', 'slow', 'late']);
  });
});

describe('the middle path', () => {
  const answer = { bearing: 90, paths: { step: 3, along: [[0, 3, 6], [0, 9, 18]], across: [[0, 0, 0], [0, 4, 8]], weights: [0.75, 0.25] } };
  it('weighs the paths and turns them from the line’s direction to the compass', () => {
    const p = middlePath(answer as unknown as Answer, { lat: 0, lon: 0, at: '2026-12-24T06:00Z' })(6);
    expect(p.lon * 111.2).toBeCloseTo(0.75 * 6 + 0.25 * 18, 6); // 9 km east, the way of the line
    expect(p.lat * 111.2).toBeCloseTo(-0.25 * 8, 6); // to the right of east is south
  });
  it('stays at the sighting without an answer', () => {
    expect(middlePath(null, { lat: 5, lon: 6, at: '' })(40)).toEqual({ lat: 5, lon: 6 });
  });
});

describe('sightings', () => {
  const now = Date.parse('2026-12-24T12:00Z');
  const seen = (at: string, lat = 13, lon = -59) => ({ at, lat, lon });
  it.each([
    ['2026-12-24T11:00Z', 13, null],
    ['2026-12-24T11:00Z', 95, 'range'],
    ['2026-12-24T11:00Z', 71, 'poles'],
    ['2026-12-24T12:10Z', 13, 'future'],
    ['2026-12-23T11:00Z', 13, 'old'],
    ['yesterday', 13, 'time'],
  ])('%s at latitude %s: %s', (at, lat, problem) => {
    expect(sightingProblem(seen(at, lat), now)).toBe(problem);
  });
  it('an earlier one has to be 6 to 24 hours older', () => {
    const gap = (h: number) => earlierIsUsable(seen('2026-12-24T12:00Z'), seen(new Date(now - h * 3600_000).toISOString()));
    expect([5, 6, 24, 25].map(gap)).toEqual([false, true, true, false]);
  });
  it.each([
    ['55 km in 6 hours, a strong current', 13.5, -59, false],
    ['a minus sign missing on the latitude', -13, -59, true],
    ['a minus sign missing on the longitude', 13, 59, true],
  ])('%s', (_, lat, lon, wrong) => {
    expect(tooFarApart(seen('2026-12-24T12:00Z'), seen('2026-12-24T06:00Z', lat, lon))).toBe(wrong);
  });
  it('two positions a few minutes apart may differ by what a rough position costs', () => {
    expect(tooFarApart(seen('2026-12-24T12:00Z'), seen('2026-12-24T11:50Z', 13.09))).toBe(false);
  });
  it('says what is wrong with an impossible pair', () => {
    expect(apartFix(seen('2026-12-24T12:00Z'), seen('2026-12-24T00:00Z', -13))).toBe('The two are 2,891 km apart in 12 h. Nothing drifts that fast.');
  });
  it('the answer rests on the newest and the oldest usable one, in whatever order they came', () => {
    const list = [seen('2026-12-24T00:00Z'), seen('2026-12-24T12:00Z'), seen('2026-12-23T18:00Z'), seen('2026-12-24T09:00Z')];
    expect(basis(list)).toEqual({ newest: list[1], earlier: list[2] });
  });
});
