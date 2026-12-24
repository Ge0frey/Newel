import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { distance } from '../../shared/geo';
import type { Point, Sighting } from '../../shared/types';
import { api } from '../lib/api';
import { fromLocal, moment, ownZone, toLocal, zoneName } from '../lib/format';
import { navigate, useAddress } from '../lib/router';
import { afloat, apartFix, earlyEnough, fullText, minute, newestFix, point } from '../lib/sighting';
import { Bar } from '../parts/Bar';
import { EXAMPLE } from '../lib/example';

interface Fields {
  olat: string;
  olon: string;
  otime: string;
  pname: string;
  plat: string;
  plon: string;
  elat: string;
  elon: string;
  etime: string;
}
const NOTHING: Fields = { olat: '', olon: '', otime: '', pname: '', plat: '', plon: '', elat: '', elon: '', etime: '' };

const text = (n: number) => n.toFixed(2);

export interface Marks {
  object: Point | null;
  place: Point | null;
  early: Point | null;
  objectLabel: string;
  placeLabel: string;
}
interface MapHandle {
  show(marks: Marks): void;
  zoom(by: number): void;
  frame(points: Point[]): void;
  remove(): void;
}

/** The form's starting values: empty, the example, or an earlier incident that gets one more sighting. */
async function starting(search: string, zone: string): Promise<{ fields: Fields; example: boolean } | null> {
  const from = new URLSearchParams(search).get('from');
  if (!from) return null;
  const old = await api.incident(from);
  if (old.clock) return { fields: example(zone), example: true };
  const s = [...old.sightings].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]!;
  return {
    example: old.example,
    fields: {
      ...NOTHING,
      olat: String(s.lat),
      olon: String(s.lon),
      otime: toLocal(Date.parse(s.at), zone),
      pname: old.place.label,
      plat: String(old.place.lat),
      plon: String(old.place.lon),
    },
  };
}

function example(zone: string): Fields {
  const seen = Math.floor((Date.now() - 3600_000) / 600_000) * 600_000; // about an hour ago, on a round ten minutes
  return {
    ...NOTHING,
    olat: text(EXAMPLE.seen.lat),
    olon: text(EXAMPLE.seen.lon),
    otime: toLocal(seen, zone),
    pname: EXAMPLE.place.label,
    plat: text(EXAMPLE.place.lat),
    plon: text(EXAMPLE.place.lon),
  };
}

export function Mark() {
  const zone = useMemo(ownZone, []);
  const search = useAddress().split('?')[1] ?? '';
  const [f, setF] = useState<Fields>(NOTHING);
  const [isExample, setExample] = useState(false);
  const [older, setOlder] = useState(false);
  const [dry, setDry] = useState({ object: true, place: true });
  const [coast, setCoast] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [sending, setSending] = useState<'no' | 'yes' | 'failed'>('no');
  const [refused, setRefused] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MapHandle | null>(null);

  const object = point(f.olat, f.olon);
  const place = point(f.plat, f.plon);
  const early = point(f.elat, f.elon);
  const seenAt = fromLocal(f.otime, zone);
  const earlyAt = fromLocal(f.etime, zone);
  const now = Date.now();

  // ---------- what to fix, beside the field ----------
  const fix = { object: '', place: '', early: '' };
  if (object) fix.object = newestFix(object, seenAt, now, zone, dry.object);
  if (place && (Math.abs(place.lat) > 90 || Math.abs(place.lon) > 180)) fix.place = 'That is not a position. Latitude goes up to 90, longitude up to 180.';
  else if (place && !dry.place) fix.place = 'That position is on land. Use the water’s edge.';
  const wantsEarly = f.elat.trim() !== '' || f.elon.trim() !== '' || f.etime !== '';
  if (wantsEarly) {
    if (!early || earlyAt === null) fix.early = 'Give its position and its time.';
    else if (seenAt !== null && !earlyEnough(seenAt, earlyAt)) fix.early = 'It must be 6 to 24 hours older than the first.';
    else if (object && seenAt !== null && !fix.object) {
      const apart = apartFix({ ...object, at: minute(seenAt) }, { ...early, at: minute(earlyAt) });
      if (apart) fix.early = `${apart} Check both positions.`;
    }
  }
  const ready = object && place && seenAt !== null && !fix.object && !fix.place && !fix.early;

  // ---------- on land? ----------
  useEffect(() => {
    let current = true;
    Promise.all([afloat(object, 1), afloat(place, 3)]).then(
      ([o, p]) => current && setDry({ object: o, place: p }),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [f.olat, f.olon, f.plat, f.plon]);

  // ---------- the map ----------
  const change = useCallback((some: Partial<Fields>) => {
    setF((old) => ({ ...old, ...some }));
    setSending('no');
  }, []);
  const tap = useRef((_: Point) => {});
  tap.current = (p) => {
    const at = { lat: text(p.lat), lon: text(p.lon) };
    if (!object) change({ olat: at.lat, olon: at.lon });
    else change({ plat: at.lat, plon: at.lon });
  };
  useEffect(() => {
    let gone = false;
    import('../lib/map').then(
      async ({ openMap }) => {
        if (gone) return;
        const made = await openMap(box.current!, (p) => tap.current(p));
        if (gone) return made.remove();
        map.current = made;
        setCoast('ready');
      },
      () => !gone && setCoast('failed'),
    ).catch(() => !gone && setCoast('failed'));
    return () => {
      gone = true;
      map.current?.remove();
      map.current = null;
    };
  }, []);
  const seenText = seenAt === null ? 'Seen here' : `Seen ${moment(seenAt, zone).hm}`;
  useEffect(() => {
    map.current?.show({ object, place, early, objectLabel: seenText, placeLabel: f.pname || 'The place' });
  }, [coast, f, seenText]);

  const fill = useCallback(
    (fields: Fields, isIt: boolean) => {
      setF(fields);
      setExample(isIt);
      setSending('no');
      const points = [point(fields.olat, fields.olon), point(fields.plat, fields.plon)].filter((p) => p !== null);
      framed.current = points;
      map.current?.frame(points);
    },
    [],
  );
  const framed = useRef<Point[]>([]);
  useEffect(() => {
    if (coast === 'ready' && framed.current.length) map.current?.frame(framed.current);
  }, [coast]);
  useEffect(() => {
    starting(search, zone).then(
      (s) => {
        if (!s) return;
        fill(s.fields, s.example);
        setOlder(true);
      },
      () => {},
    );
  }, [search]);

  // ---------- sending ----------
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ready) return;
    setSending('yes');
    setRefused('');
    const sightings: Sighting[] = [{ ...object, at: minute(seenAt) }];
    if (wantsEarly) sightings.push({ ...early!, at: minute(earlyAt!) });
    try {
      const { id } = await api.create({ example: isExample, zone, sightings, place: { ...place, label: f.pname.trim() || 'The place' } });
      navigate(`/i/${id}`);
    } catch (problem) {
      console.error(problem);
      setRefused(fullText(problem));
      setSending('failed');
    }
  };

  const input = (name: keyof Fields, more: object) => ({
    name,
    value: f[name],
    onChange: (e: { currentTarget: HTMLInputElement }) => change({ [name]: e.currentTarget.value }),
    ...more,
  });
  const decimal = (name: keyof Fields, placeholder?: string) => input(name, { inputMode: 'decimal', placeholder });
  const local = `your time (${zoneName(now, zone)})`;
  const isStillExample = isExample && f.olat === text(EXAMPLE.seen.lat) && f.olon === text(EXAMPLE.seen.lon);

  return (
    <div className="app on-desk on-mark">
      <Bar />
      <main className="scr desk mark-page">
        <div className="water">
          <div className="mapbox" ref={box} role="application" aria-label="Map with the object, the place to protect and the line between them. Positions can also be typed." />
          <div className="zoom" role="group" aria-label="Map zoom">
            <button type="button" aria-label="Zoom in" onClick={() => map.current?.zoom(1)}>
              +
            </button>
            <button type="button" aria-label="Zoom out" onClick={() => map.current?.zoom(-1)}>
              −
            </button>
          </div>
          <p className="maphint">Coast: Natural Earth</p>
        </div>
        <div className="dock paper">
          <form className="mark" noValidate autoComplete="off" onSubmit={send}>
            <h2>Mark incident</h2>
            <div className="msg" role="status">
              {sending === 'yes' ? (
                <>
                  <p className="lead">Sent to the miners.</p>
                  <p>An answer comes within 90 seconds.</p>
                </>
              ) : sending === 'failed' ? (
                <>
                  <p className="lead">It didn’t send.</p>
                  <p>
                    {refused} Everything you typed is still here.{' '}
                    <button type="button" className="link" onClick={() => send()}>
                      Try again
                    </button>
                  </p>
                </>
              ) : object && place ? (
                <>
                  <p className="lead">{distance(object, place).toFixed(1)} km to the line it must not cross.</p>
                  {isStillExample && <p>Example incident. The object is invented, the ocean is real.</p>}
                </>
              ) : coast === 'loading' ? (
                <>
                  <p className="lead">Coastlines are loading.</p>
                  <p>
                    Typed positions already work.{' '}
                    <button type="button" className="link" onClick={() => fill(example(zone), true)}>
                      Use the example
                    </button>
                  </p>
                </>
              ) : (
                <>
                  <p className="lead">{object ? 'Mark the place to protect.' : 'Mark where it was seen.'}</p>
                  <p>
                    {coast === 'failed' ? 'The map didn’t load, but typed positions work. ' : 'Tap the map or type a position. '}
                    <button type="button" className="link" onClick={() => fill(example(zone), true)}>
                      Use the example
                    </button>
                  </p>
                </>
              )}
            </div>
            <div className="fields">
              <fieldset className={fix.object ? 'bad' : ''}>
                <legend>The object</legend>
                <label className="f">
                  Latitude
                  <input {...decimal('olat', '13.17')} />
                </label>
                <label className="f">
                  Longitude
                  <input {...decimal('olon', '-59.19')} />
                </label>
                <label className="f wide">
                  Time seen, {local}
                  <input {...input('otime', { type: 'datetime-local' })} />
                </label>
                <p className="fix" role="alert">
                  {fix.object}
                </p>
              </fieldset>
              <fieldset className={fix.place ? 'bad' : ''}>
                <legend>The place to protect</legend>
                <label className="f wide">
                  Name
                  <input {...input('pname', { placeholder: 'Name of the place', maxLength: 60 })} />
                </label>
                <label className="f">
                  Latitude
                  <input {...decimal('plat', '13.17')} />
                </label>
                <label className="f">
                  Longitude
                  <input {...decimal('plon', '-59.42')} />
                </label>
                <p className="fix" role="alert">
                  {fix.place}
                </p>
              </fieldset>
              <details open={older} onToggle={(e) => setOlder(e.currentTarget.open)}>
                <summary>
                  Add an earlier sighting <span>optional, 6 to 24 hours older</span>
                </summary>
                <fieldset className={fix.early ? 'bad' : ''}>
                  <legend className="vh">Earlier sighting</legend>
                  <label className="f">
                    Latitude
                    <input {...decimal('elat')} />
                  </label>
                  <label className="f">
                    Longitude
                    <input {...decimal('elon')} />
                  </label>
                  <label className="f wide">
                    Time seen, {local}
                    <input {...input('etime', { type: 'datetime-local' })} />
                  </label>
                  <p className="fix" role="alert">
                    {fix.early}
                  </p>
                </fieldset>
              </details>
            </div>
            <button type="submit" className="btn" disabled={!ready || sending === 'yes'}>
              Get the deadline
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
