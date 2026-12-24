/** Times and numbers in words. The record speaks UTC; an incident speaks the officer's time zone. */
const HOUR = 3600_000;

export interface Moment {
  day: string;
  long: string;
  date: string;
  mon: string;
  month: string;
  year: string;
  hm: string;
}

const formats = new Map<string, Intl.DateTimeFormat[]>();
export function moment(ms: number, zone = 'UTC'): Moment {
  if (!formats.has(zone))
    formats.set(zone, [
      new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
      new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'long', month: 'long', year: 'numeric', day: 'numeric' }),
    ]);
  const [short, long] = formats.get(zone)!.map((f) => Object.fromEntries(f.formatToParts(ms).map((p) => [p.type, p.value])));
  return {
    day: short!.weekday!,
    long: long!.weekday!,
    date: short!.day!,
    mon: short!.month!.slice(0, 3),
    month: long!.month!,
    year: long!.year!,
    hm: `${short!.hour}:${short!.minute}`,
  };
}

/** "GMT-4", or "AEST" where the browser knows the letters. */
export function zoneName(ms: number, zone: string): string {
  const parts = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'short' }).formatToParts(ms);
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? zone;
}

export const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** 2 h 49 min */
export function span(minutes: number): string {
  const total = Math.round(Math.abs(minutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return [h ? `${h} h` : '', m || !h ? `${m} min` : ''].filter(Boolean).join(' ');
}

export function position(lat: number, lon: number, digits = 1): string {
  return `${Math.abs(lat).toFixed(digits)}°${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(digits)}°${lon < 0 ? 'W' : 'E'}`;
}

export function percent(share: number): string {
  const v = 100 * share;
  return `${v > 0.05 ? '+' : v < -0.05 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;
}

/** "Sunday 27 December" */
export const fullDay = (ms: number) => {
  const t = moment(ms);
  return `${t.long} ${t.date} ${t.month}`;
};

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
export const inWords = (n: number) => WORDS[n] ?? String(n);

/** "a, b and c" */
export const listed = (items: string[]) => (items.length < 2 ? items.join() : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** Where a block of the test network can be read without trusting this site. */
export const blockUrl = (block: number) =>
  `https://polkadot.js.org/apps/?rpc=wss%3A%2F%2Ftest.finney.opentensor.ai%3A443#/explorer/query/${block}`;

/** "one live round", "3 live rounds" */
export const some = (n: number, one: string, many = `${one}s`) => (n === 1 ? `one ${one}` : `${n} ${many}`);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Thu 8 Oct 16:43", or without the date. For the record: UTC. */
export function stamp(start: number, hours: number, withDate = false): string {
  const t = moment(start + hours * HOUR);
  return withDate ? `${t.day} ${t.date} ${t.mon} ${t.hm}` : `${t.day} ${t.hm}`;
}

const two = (n: number) => String(n).padStart(2, '0');
const NUMBERS: Record<string, number> = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

/** The value of a datetime-local field, in a time zone. */
export function toLocal(ms: number, zone: string): string {
  const t = moment(ms, zone);
  return `${t.year}-${two(NUMBERS[t.mon]!)}-${two(Number(t.date))}T${t.hm}`;
}

/** The moment that a datetime-local field means in a time zone. */
export function fromLocal(value: string, zone: string): number | null {
  const wanted = Date.parse(`${value}Z`);
  if (Number.isNaN(wanted)) return null;
  const offset = (ms: number) => Date.parse(`${toLocal(ms, zone)}Z`) - ms;
  const first = wanted - offset(wanted);
  return wanted - offset(first); // a second look, for hours next to a clock change
}
