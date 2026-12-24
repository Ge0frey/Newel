import { type CSSProperties, type FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { middlePath, sortBoats, type Timing, timing } from '../../shared/boats';
import { distance } from '../../shared/geo';
import { basis } from '../../shared/incident';
import type { Answer, Boat, Incident, PlanBoat, Point } from '../../shared/types';
import { sea } from '../dye/sea';
import { ApiError, api } from '../lib/api';
import { ownBoats, SAMPLE_BOATS, saveBoats } from '../lib/boats';
import { fromLocal, moment, ownZone, plural, position, span, zoneName } from '../lib/format';
import { runHours, useDrawing, useLoad } from '../lib/hooks';
import { crossesLand, type Square, squaresNear } from '../lib/land';
import { Link, navigate } from '../lib/router';
import { afloat, apartFix, earlyEnough, fullText, minute, newestFix, point } from '../lib/sighting';
import { Bar } from '../parts/Bar';
import { Legend } from '../parts/Pictures';
import { Lost } from './Lost';

const HOUR = 3600_000;
const PATIENCE_S = 90;
const MAX_SIGHTINGS = 8;

/** The answer to the newest question, if there is one yet. */
export const currentAnswer = (i: Incident): Answer | null => i.answers.find((a) => a.sightings === i.sightings.length) ?? null;

/** "Now" for an incident: the saved example's clock stands still. */
export const clockOf = (i: Incident) => (i.clock ? Date.parse(i.clock) : Date.now());

/** Loads an incident and asks again every few seconds while it waits for an answer. After that it looks once a minute:
 * someone else with the link may add a sighting. */
export function useIncident(id: string) {
  const [incident, setIncident] = useState<Incident | null>(null);
  const [failed, setFailed] = useState<'no' | 'missing' | 'offline'>('no');
  const [, tick] = useState(0);
  const waiting = !incident || !currentAnswer(incident);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const ask = async () => {
      let wait = 3_000;
      try {
        const got = await api.incident(id);
        if (!current) return;
        setIncident((old) => (old && currentAnswer(old) && got.sightings.length === old.sightings.length && got.plan?.approved === old.plan?.approved ? old : got));
        setFailed('no');
        if (currentAnswer(got)) {
          if (got.clock) return;
          wait = 60_000;
        }
      } catch (e) {
        if (!current) return;
        if (e instanceof ApiError && e.status === 404) return setFailed('missing');
        setFailed('offline');
        wait = 6_000;
      }
      timer = setTimeout(ask, wait);
    };
    if (waiting) void ask();
    else timer = setTimeout(ask, 60_000);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, waiting]);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), waiting ? 1_000 : 30_000); // minutes, never seconds
    return () => clearInterval(timer);
  }, [waiting]);
  return { incident, failed, setIncident };
}

export async function openReplay() {
  const { id } = await api.replay(ownZone());
  navigate(`/i/${id}`);
}

function Replay({ children }: { children: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <button type="button" className="link" onClick={() => openReplay().catch(() => setFailed(true))}>
      {failed ? 'The example didn’t load. Try again' : children}
    </button>
  );
}

const REASONS = {
  near: (km: number) => `The object is ${km < 10 ? km.toFixed(1) : Math.round(km)} km from the line. Under 15 km, a promise doesn’t hold.`,
  disagree: (km: number) => `The forecasts end ${km} km apart. When they differ this much, a promise doesn’t hold.`,
  fast: (km: number, basis: Answer['basis']) =>
    `The current here could carry it ${km} km in three days. In water this fast, ${basis === 'one sighting' ? 'one sighting' : 'the free ocean model alone'} isn’t enough for a promise.`,
};

type View = 'loading' | 'waiting' | 'offline' | 'success' | 'empty' | 'passed' | 'actnow' | 'notbefore' | 'nodata';
const GROUND: Record<View, string> = {
  loading: 'deep',
  waiting: 'deep',
  offline: 'dense',
  success: 'spare',
  empty: 'spare',
  passed: 'dense',
  actnow: 'dense',
  notbefore: 'paper',
  nodata: 'dense',
};

function Plate({ view, incident, list }: { view: View; incident: Incident | null; list: Timing[] }) {
  if (view === 'loading')
    return (
      <>
        <p className="disp say alone">Asking the miners</p>
        <p className="when">
          <b>{incident ? `${incident.answered} of ${incident.miners}` : 'None'}</b> {incident?.miners === 1 ? 'has' : 'have'} answered
        </p>
      </>
    );
  if (view === 'waiting')
    return (
      <>
        <p className="disp say alone">Still waiting</p>
        <p className="when">
          {PATIENCE_S} seconds have passed and {incident!.answered} of {plural(incident!.miners, 'miner')} {incident!.answered === 1 ? 'has' : 'have'}{' '}
          answered. Until there is an answer, treat it as arriving now. <Replay>See an example answer</Replay>
        </p>
      </>
    );
  if (view === 'offline')
    return (
      <>
        <p className="disp say">
          Newel can’t answer now. <span className="hour now">Treat it as arriving now.</span>
        </p>
        <p className="when">
          Its miners are offline. <Replay>See an earlier answered example</Replay>
        </p>
      </>
    );
  if (view === 'nodata')
    return (
      <>
        <p className="disp say alone">No ocean data there</p>
        <p className="when">Newel gives no time for this position. Treat it as arriving now.</p>
      </>
    );
  const answer = currentAnswer(incident!)!;
  if (view === 'actnow')
    return (
      <>
        <p className="disp say">
          Can’t promise. <span className="hour act">Act now.</span>
        </p>
        <p className="when">{REASONS[answer.refusal!.reason](answer.refusal!.km, answer.basis)}</p>
      </>
    );
  const until = Date.parse(answer.until!);
  const there = moment(until, incident!.zone);
  const utc = moment(until);
  const zone = there.long === utc.long && there.hm === utc.hm ? 'UTC' : `Your time (${zoneName(until, incident!.zone)}). ${utc.hm} UTC`;
  if (view === 'passed')
    return (
      <>
        <p className="disp say">
          {answer.kind === 'deadline' ? 'This deadline has passed.' : 'This answer has run out.'} <span className="hour act">Act now.</span>
        </p>
        <p className="when">
          It was {there.long} {there.hm}, {span((clockOf(incident!) - until) / 60_000)} ago. If the object has been seen since, add that sighting for a new answer.
          <small>{zone}</small>
        </p>
      </>
    );
  if (view === 'notbefore')
    return (
      <>
        <p className="disp say">
          Not expected before {there.long} <span className="hour">{there.hm}</span>
        </p>
        <p className="when">
          Fewer than one path in ten arrives within 72 hours. Check again tomorrow.<small>{zone}</small>
        </p>
      </>
    );
  const left = (until - clockOf(incident!)) / 60_000;
  const fastest = list.filter((t) => t.meets !== null).sort((a, b) => a.meets! - b.meets!)[0];
  return (
    <>
      <p className="disp say">
        You have {answer.at_least && 'at least '}until {there.long} <span className="hour">{there.hm}</span>
      </p>
      <p className="when">
        {view === 'empty' ? (
          <>
            <b>None of these boats arrives in time.</b>{' '}
            {fastest && `The fastest, ${fastest.boat.name}, gets there ${hourIn(incident!, fastest.meets!)}.`}
          </>
        ) : (
          <>
            <b className="odds">9 in 10</b> {span(left)} from now
          </>
        )}
        <small>{zone}</small>
      </p>
    </>
  );
}

const seenAt = (i: Incident) => Date.parse(basis(i.sightings).newest.at);
function hourIn(i: Incident, hours: number, withDay = true): string {
  const t = moment(seenAt(i) + hours * HOUR, i.zone);
  return withDay ? `${t.day} ${t.hm}` : t.hm;
}

// ---------- the sea and its clock ----------

function Sea({ incident, answer, list, view }: { incident: Incident; answer: Answer | null; list: Timing[]; view: View }) {
  const host = useRef<HTMLElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLOutputElement>(null);
  const draw = useRef<((h: number) => void) | null>(null);
  const halt = useRef(() => {});
  const [playing, setPlaying] = useState(false);
  const [coast, setCoast] = useState<Square[]>([]);
  const seen = basis(incident.sightings).newest;
  const beyond = (answer?.distance_km ?? distance(seen, incident.place)) > 40; // forecasts were tested up to 40 km: the line stays there
  const deadline = answer?.kind === 'deadline' ? (Date.parse(answer.until!) - seenAt(incident)) / HOUR : null;
  const hours = (deadline ?? 0) > 44 || deadline === null ? 72 : 48;
  const rest = deadline ?? (answer?.kind === 'act_now' ? 24 : 72); // without a promise, the first day is what matters
  const hour = useRef(rest);

  const show = (h: number) => {
    hour.current = h;
    draw.current?.(h);
    if (output.current) output.current.textContent = hourIn(incident, h);
    if (range.current && document.activeElement !== range.current) range.current.value = String(h);
  };
  const pause = () => {
    halt.current();
    setPlaying(false);
  };
  const play = () => {
    const from = hour.current >= rest - 0.05 ? 0 : hour.current;
    halt.current();
    setPlaying(true);
    halt.current = runHours(from, rest, 2800, show, () => setPlaying(false));
  };
  useEffect(() => {
    let current = true;
    squaresNear(seen, 250).then(
      (s) => current && setCoast(s),
      () => {}, // without the coast the paths are still right
    );
    return () => {
      current = false;
    };
  }, [seen.lat, seen.lon]);
  useDrawing(
    host,
    () => {
      draw.current = sea(host.current!, {
        seen,
        seenLabel: `Seen ${hourIn(incident, 0, false)}`,
        place: incident.place,
        answer,
        coast,
      });
      show(hour.current);
    },
    [incident.id, answer, coast],
  );
  useEffect(() => {
    show(rest);
    return () => halt.current();
  }, [answer]);

  // "order by" times sit on the same rail as the deadline; close ones share a label
  const groups: { h: number; names: string[] }[] = [];
  if (view === 'success')
    for (const t of list.filter((x) => x.orderBy !== null && x.lateBy === 0).sort((a, b) => a.orderBy! - b.orderBy!)) {
      const last = groups.at(-1);
      if (last && t.orderBy! - last.h < hours / 20) last.names.push(t.boat.name);
      else groups.push({ h: t.orderBy!, names: [t.boat.name] });
    }
  const at = (h: number) => ({ '--at': `${(h / hours) * 100}%` }) as CSSProperties;
  const count = answer?.paths?.along.length ?? 0;
  return (
    <figure className="stage water" ref={host}>
      <canvas role="img" aria-label={`${count ? `${count} possible paths drawn as dye on the sea, spreading from where the object was seen.` : 'The sea around the place where the object was seen.'} The line ${beyond ? 'is 40 km out, on the way to' : 'it must not cross runs through'} ${incident.place.label}.`} />
      <p className="linelabel" data-clear="">
        {beyond ? `40 km toward ${incident.place.label}` : incident.place.label}
      </p>
      {count > 0 && <Legend title={`${count} possible paths from ${answer!.source === 'miners' ? plural(answer!.miners, 'miner') : 'the free ocean model'}`} />}
      <div className="scrub" data-clear="" hidden={!count}>
        <button type="button" className="btn quiet play" onClick={playing ? pause : play}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <div className="range">
          <label className="vh" htmlFor="sea-hour">
            Hours since it was seen
          </label>
          <input
            id="sea-hour"
            ref={range}
            type="range"
            min={0}
            max={hours}
            step="any"
            defaultValue={rest}
            onInput={(e) => {
              pause();
              show(Number(e.currentTarget.value));
            }}
          />
          {deadline !== null && (
            <span className="tick over" style={at(deadline)}>
              <span>deadline</span>
            </span>
          )}
          <OrderTicks groups={groups.map((g) => ({ at: at(g.h), names: g.names, time: hourIn(incident, g.h, false) }))} />
        </div>
        <output ref={output} htmlFor="sea-hour" />
      </div>
    </figure>
  );
}

/** Labels shorten until they fit the rail: with names, then times only, then all the times in one label. */
function OrderTicks({ groups }: { groups: { at: CSSProperties; names: string[]; time: string }[] }) {
  const box = useRef<HTMLSpanElement>(null);
  const key = groups.map((g) => g.time + g.names.join()).join();
  const [fit, setFit] = useState({ key, level: 0 });
  const level = fit.key === key ? fit.level : 0;
  useLayoutEffect(() => {
    const check = () => {
      const rail = box.current!.parentElement!.getBoundingClientRect();
      const labels = [...box.current!.querySelectorAll('.tick span')].map((e) => e.getBoundingClientRect());
      const clash = labels.some((l, i) => l.left < rail.left - 1 || l.right > rail.right + 1 || (i > 0 && labels[i - 1]!.right + 8 > l.left));
      if (clash && level < 2) setFit({ key, level: level + 1 });
    };
    check();
    document.fonts?.ready.then(() => box.current && check());
  }, [key, level]);
  return (
    <span className="orderticks" ref={box}>
      {groups.map((g, i) => (
        <span key={g.time} className={`tick under${i || level === 2 ? ' after' : ''}`} style={g.at}>
          {level < 2 ? (
            <span>
              {level === 0 ? `Order ${g.names.join(', ')} by ` : i === 0 ? 'Order by ' : ''}
              {g.time}
            </span>
          ) : (
            i === 0 && <span>Order by {groups.map((x) => x.time).join(', ')}</span>
          )}
        </span>
      ))}
    </span>
  );
}

// ---------- boats ----------

const EMPTY_BOAT = { name: '', lat: '', lon: '', knots: '', ready: '' };

function AddBoat({ add }: { add: (b: Boat) => void }) {
  const [b, setB] = useState(EMPTY_BOAT);
  const [fix, setFix] = useState('');
  const field = (name: keyof typeof EMPTY_BOAT, placeholder: string, decimal = true) => ({
    value: b[name],
    placeholder,
    inputMode: decimal ? ('decimal' as const) : undefined,
    onChange: (e: { currentTarget: HTMLInputElement }) => setB({ ...b, [name]: e.currentTarget.value }),
  });
  const number = (s: string) => (s.trim() === '' ? NaN : Number(s));
  const submit = () => {
    const [lat, lon, knots, ready] = [number(b.lat), number(b.lon), number(b.knots), number(b.ready)];
    if (!b.name.trim()) return setFix('Give the boat a name.');
    if (!(Math.abs(lat) <= 90)) return setFix('Enter the base latitude, such as 13.10.');
    if (!(Math.abs(lon) <= 180)) return setFix('Enter the base longitude, such as -59.63.');
    if (!(knots >= 1 && knots <= 60)) return setFix('Enter a speed between 1 and 60 knots.');
    if (!(ready >= 0 && ready <= 48)) return setFix('Enter how many hours it needs to get ready, up to 48.');
    add({ id: `own-${crypto.randomUUID()}`, name: b.name.trim(), base: position(lat, lon, 2), lat, lon, knots, ready, sample: false });
    setB(EMPTY_BOAT);
    setFix('');
  };
  return (
    <div className="addrow">
      <label className="f">
        Name
        <input {...field('name', 'Boat name', false)} maxLength={40} />
      </label>
      <label className="f">
        Base latitude
        <input {...field('lat', '13.10')} />
      </label>
      <label className="f">
        Base longitude
        <input {...field('lon', '-59.63')} />
      </label>
      <label className="f">
        Speed, knots
        <input {...field('knots', '20')} />
      </label>
      <label className="f">
        Hours to get ready
        <input {...field('ready', '1')} />
      </label>
      <button type="button" className="btn quiet" onClick={submit}>
        Add it
      </button>
      <p className="fix" role="alert">
        {fix}
      </p>
    </div>
  );
}

function Boats({ incident, view, list, add, setIncident }: { incident: Incident; view: View; list: Timing[]; add: (b: Boat) => void; setIncident: (i: Incident) => void }) {
  const [picked, setPicked] = useState<string[]>(() => (incident.example ? ['pelican'] : []));
  const [role, setRole] = useState('');
  const [land, setLand] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState(!list.length);
  const [sending, setSending] = useState<'no' | 'yes' | 'failed' | 'newer'>('no');
  const answer = currentAnswer(incident);
  const timed = view === 'success' || view === 'empty';
  const calm = view === 'notbefore';

  useEffect(() => {
    let current = true;
    Promise.all(list.map(async (t) => [t.boat.id, await crossesLand(t.boat, t.at)] as const)).then(
      (r) => current && setLand(Object.fromEntries(r)),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [answer, list.map((t) => t.boat.id).join()]);

  const shown = view === 'empty' ? list.filter((t) => t.lateBy > 0) : list;
  const chosen = list.filter((t) => picked.includes(t.boat.id) && !(timed && t.lateBy > 0));
  const ready = chosen.length > 0 && role.trim() !== '';
  const need = ready
    ? `${plural(chosen.length, 'boat')} picked.`
    : !chosen.length && !role.trim()
      ? 'Pick a boat and enter your role.'
      : chosen.length
        ? 'Enter your role to approve.'
        : 'Pick at least one boat.';
  const iso = (h: number | null) => (h === null ? null : `${new Date(seenAt(incident) + h * HOUR).toISOString().slice(0, 16)}Z`);
  const approve = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setSending('yes');
    const boats = chosen.map((t): PlanBoat => ({ ...t.boat, order_by: iso(t.orderBy), reaches: iso(t.meets), crosses_land: land[t.boat.id] ?? false }));
    try {
      const plan = await api.approve(incident.id, { role: role.trim(), answer: answer ? incident.answers.indexOf(answer) : -1, boats });
      setIncident({ ...incident, plan });
      navigate(`/i/${incident.id}/plan`);
    } catch (problem) {
      console.error(problem);
      setSending('failed');
      if (problem instanceof ApiError && problem.status === 409)
        api.incident(incident.id).then((i) => {
          setIncident(i);
          setSending('newer');
        }, console.error);
    }
  };
  const samples = list.some((t) => t.boat.sample);
  const nowH = (clockOf(incident) - seenAt(incident)) / HOUR;

  return (
    <form className="boats" noValidate autoComplete="off" onSubmit={approve}>
      <header>
        <h3>Boats</h3>
        <p>
          {samples && 'Sample boats, invented. '}
          {list.length ? 'The soonest to arrive comes first.' : 'Add the boats that could go.'}
          {timed && ' Order times leave an hour to spare.'}
        </p>
      </header>
      <ol>
        {shown.map((t) => {
          const late = timed && t.lateBy > 0;
          const took = t.meets === null ? '' : span((t.meets - nowH) * 60);
          return (
            <li key={t.boat.id} className={`boat${late ? ' late' : ''}`}>
              <label className="pick">
                <input
                  type="checkbox"
                  checked={!late && picked.includes(t.boat.id)}
                  disabled={late}
                  onChange={(e) => setPicked(e.currentTarget.checked ? [...picked, t.boat.id] : picked.filter((p) => p !== t.boat.id))}
                />
                <b>{t.boat.name}</b>
              </label>
              <p className="order">
                {calm ? 'Reaches it in' : !timed ? 'Send' : late ? 'Too late by' : 'Order by'}{' '}
                <b>{calm ? took || 'over 72 h' : !timed ? 'now' : late ? span(Math.ceil(t.lateBy / 5) * 5) : hourIn(incident, t.orderBy!)}</b>
              </p>
              <p className="from muted">
                {t.boat.base}, {t.boat.knots} kn, ready in {t.boat.ready} h
              </p>
              <p className="reach">
                {t.meets === null
                  ? 'Can’t reach it within 72 hours.'
                  : !calm && `Ordered now, it reaches the ${answer?.paths ? 'object' : 'last position'} in ${took}.`}
                {land[t.boat.id] && <em>Its straight route crosses land, so allow more time.</em>}
              </p>
            </li>
          );
        })}
      </ol>
      <details className="add" open={adding} onToggle={(e) => setAdding(e.currentTarget.open)}>
        <summary>Add a boat</summary>
        {adding && (
          <AddBoat
            add={(b) => {
              add(b);
              setAdding(false);
            }}
          />
        )}
      </details>
      <div className="approve">
        <label className="f">
          Your role
          <input name="role" placeholder="Duty officer" maxLength={60} value={role} onChange={(e) => setRole(e.currentTarget.value)} />
        </label>
        <button type="submit" className="btn" disabled={!ready || sending === 'yes'}>
          Approve plan
        </button>
        <p className="need" role="status">
          {sending === 'newer'
            ? 'A sighting was added in the meantime. Check the new answer, then approve again.'
            : sending === 'failed'
              ? 'The plan didn’t save. Your choices are still here, so try again.'
              : need}
        </p>
      </div>
    </form>
  );
}

// ---------- the screen ----------

/** The answers from before the newest sighting. They stay listed, so that everyone can see what changed. */
function Earlier({ incident, answer }: { incident: Incident; answer: Answer | null }) {
  const before = incident.answers.map((a, index) => ({ a, index })).filter(({ a }) => a !== answer);
  if (!before.length) return null;
  const told = (a: Answer) => {
    const t = a.until ? moment(Date.parse(a.until), incident.zone) : null;
    if (a.kind === 'deadline') return `Until ${a.at_least ? 'at least ' : ''}${t!.long} ${t!.hm}`;
    if (a.kind === 'not_before') return `Not expected before ${t!.long} ${t!.hm}`;
    return a.kind === 'act_now' ? 'Can’t promise. Act now' : 'No ocean data there';
  };
  return (
    <div className="earlier">
      <h3>Earlier {before.length === 1 ? 'answer' : 'answers'}</h3>
      <ol>
        {before.reverse().map(({ a, index }) => {
          const seen = moment(Date.parse(basis(incident.sightings.slice(0, a.sightings)).newest.at), incident.zone);
          return (
            <li key={index}>
              <b>{told(a)}</b>, when it was last seen {seen.day} {seen.hm}.
              {incident.plan?.answer === index && (
                <>
                  <br />
                  <Link to={`/i/${incident.id}/plan`}>The approved plan rests on this one</Link>
                </>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const NO_SIGHTING = { lat: '', lon: '', time: '' };

/** A new position, or an earlier one: the miners are asked again, and the answer so far stays listed. */
function AddSighting({ incident, open, setOpen, setIncident }: { incident: Incident; open: boolean; setOpen: (open: boolean) => void; setIncident: (i: Incident) => void }) {
  const [f, setF] = useState(NO_SIGHTING);
  const [dry, setDry] = useState(true);
  const [sending, setSending] = useState<'no' | 'yes' | 'failed' | 'busy'>('no');
  const [full, setFull] = useState('');
  const first = useRef<HTMLInputElement>(null);
  const zone = incident.zone;
  const now = Date.now();
  const newest = seenAt(incident);
  const last = moment(newest, zone);
  const where: Point | null = point(f.lat, f.lon);
  const at = fromLocal(f.time, zone);
  useEffect(() => {
    if (open) first.current?.focus();
  }, [open]);
  useEffect(() => {
    let current = true;
    afloat(where, 1).then(
      (d) => current && setDry(d),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [f.lat, f.lon]);

  let fix = '';
  if (where) fix = newestFix(where, at !== null && at < newest ? null : at, now, zone, dry); // the age of an older one is checked below
  if (!fix && at !== null) {
    if (incident.sightings.some((s) => Date.parse(s.at) === at)) fix = 'There is already a sighting at that time.';
    else if (at < newest && !earlyEnough(newest, at)) fix = `An earlier one must be 6 to 24 hours older than the last, which was ${last.day} ${last.hm}.`;
    else if (where && !fix) {
      const apart = incident.sightings.map((s) => apartFix(s, { ...where, at: minute(at) })).find(Boolean);
      if (apart) fix = `${apart} Check this position. If the one before it is wrong, mark the incident again.`;
    }
  }
  const ready = where !== null && at !== null && !fix;
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setSending('yes');
    try {
      setIncident(await api.addSighting(incident.id, { ...where, at: minute(at) }));
      setOpen(false);
      document.querySelector('.dock .answer')?.scrollIntoView({ block: 'nearest' }); // on a phone the form lies far below it
    } catch (problem) {
      console.error(problem);
      setFull(fullText(problem));
      setSending(problem instanceof ApiError && problem.status === 409 ? 'busy' : 'failed');
    }
  };
  const input = (name: keyof typeof NO_SIGHTING) => ({
    name: `new-${name}`,
    value: f[name],
    onChange: (e: { currentTarget: HTMLInputElement }) => {
      setF({ ...f, [name]: e.currentTarget.value });
      setSending('no');
    },
  });
  return (
    <details className="resight" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Add a sighting</summary>
      {open && (
        <form className={fix ? 'bad' : ''} noValidate autoComplete="off" onSubmit={send}>
          <p>A newer position, or one from 6 to 24 hours before {last.day} {last.hm}. The miners answer again.</p>
          <label className="f">
            Latitude
            <input ref={first} {...input('lat')} inputMode="decimal" placeholder={basis(incident.sightings).newest.lat.toFixed(2)} />
          </label>
          <label className="f">
            Longitude
            <input {...input('lon')} inputMode="decimal" placeholder={basis(incident.sightings).newest.lon.toFixed(2)} />
          </label>
          <label className="f wide">
            Time seen, your time ({zoneName(now, zone)})
            <input {...input('time')} type="datetime-local" />
          </label>
          <p className="fix" role="alert">
            {fix ||
              (sending === 'failed'
                ? full || 'It didn’t send. What you typed is still here, so try again.'
                : sending === 'busy'
                  ? 'Someone else added a sighting just now. Reload the page to see it.'
                  : '')}
          </p>
          <button type="submit" className="btn quiet wide" disabled={!ready || sending === 'yes'}>
            Get a new deadline
          </button>
        </form>
      )}
    </details>
  );
}

function Evidence({ incident, answer, add }: { incident: Incident; answer: Answer | null; add: (() => void) | null }) {
  const [archive] = useLoad(api.archive, []);
  const near = answer && ([15, 25, 40] as const).reduce((a, b) => (Math.abs(b - answer.distance_km) < Math.abs(a - answer.distance_km) ? b : a));
  const held = near && archive.value?.held[answer!.basis === 'one sighting' ? 'one' : 'two'][near];
  const clock = incident.clock && moment(Date.parse(incident.clock), incident.zone);
  return (
    <div className="basis">
      <ul>
        {clock && (
          <li>
            <b>Replay of a saved example.</b> Its clock stands at {clock.hm} on {clock.date} {clock.month} {clock.year}.
          </li>
        )}
        <li>
          {incident.example && <b>Example incident. </b>}A prototype, not for real emergencies. Tested on buoys, not containers.
        </li>
        {answer && answer.kind !== 'no_data' && (
          <>
            {answer.source !== 'miners' && (
              <li>
                <b>Standard model only.</b> No paid miner answered in time, so this comes from the free ocean model.
              </li>
            )}
            <li>
              It rests on <b>{answer.basis}</b>.{' '}
              {answer.basis === 'one sighting' && answer.refusal?.reason !== 'near' && (
                <>
                  {add ? (
                    <button type="button" className="link" onClick={add}>
                      Add an earlier one
                    </button>
                  ) : (
                    <Link to={`/adrift?from=${incident.id}`}>Add an earlier one</Link>
                  )}
                  {answer.refusal ? ' and Newel may be able to promise a time.' : ' and the time is usually later.'}
                </>
              )}
            </li>
          </>
        )}
        {answer?.kind === 'deadline' && (
          <li>
            “9 in 10” means nine real arrivals in ten come later than this.{' '}
            {held && (
              <>
                On archived test days, with lines {near} km out, <b>{`${held[0]} of ${held[1]}`}</b> did.{' '}
              </>
            )}
            <Link to="/record">Every promise</Link>
          </li>
        )}
      </ul>
    </div>
  );
}

export function Deadline({ id }: { id: string }) {
  const { incident, failed, setIncident } = useIncident(id);
  const [own, setOwn] = useState<Boat[]>(ownBoats);
  const [adding, setAdding] = useState(false);
  const answer = incident && currentAnswer(incident);
  const fleet = useMemo(() => [...(incident?.example ? SAMPLE_BOATS : []), ...own], [incident?.example, own]);
  const now = incident ? Math.floor(clockOf(incident) / 60_000) * 60_000 : 0;
  const passed = Boolean(answer?.until && Date.parse(answer.until) <= now); // no time left: every boat goes at once
  const list = useMemo(() => {
    if (!incident) return [];
    const seen = basis(incident.sightings).newest;
    const deadline = answer?.kind === 'deadline' && !passed ? (Date.parse(answer.until!) - seenAt(incident)) / HOUR : null;
    const where = middlePath(answer, seen);
    return sortBoats(fleet.map((b) => timing(b, where, (now - seenAt(incident)) / HOUR, deadline)));
  }, [incident, answer, fleet, now]);

  if (failed === 'missing') return <Lost what="No such incident" />;
  const waited = incident ? (Date.now() - Date.parse(incident.asked)) / 1000 : 0;
  const view: View = !incident
    ? failed === 'offline'
      ? 'offline'
      : 'loading'
    : !answer
      ? !incident.online || failed === 'offline'
        ? 'offline'
        : waited > PATIENCE_S
          ? 'waiting'
          : 'loading'
      : answer.kind === 'act_now'
        ? 'actnow'
        : answer.kind === 'no_data'
          ? 'nodata'
          : passed
            ? 'passed'
            : answer.kind === 'not_before'
              ? 'notbefore'
              : list.length && list.every((t) => t.lateBy > 0)
                ? 'empty'
                : 'success';
  const settled = view !== 'loading' && view !== 'waiting';
  const canAdd = settled && Boolean(incident && !incident.clock && incident.sightings.length < MAX_SIGHTINGS); // the saved example never changes
  return (
    <div className="app on-desk on-deadline">
      <Bar />
      <main className="scr desk">
        {incident ? (
          <Sea incident={incident} answer={answer} list={list} view={view} />
        ) : (
          <div className="stage water" />
        )}
        <div className="dock paper">
          <div className="lead-col">
            <h2 className="vh">Deadline and boats</h2>
            <div className={`answer ${GROUND[view]}`} aria-live="polite">
              <Plate view={view} incident={incident} list={list} />
            </div>
            {incident && <Earlier incident={incident} answer={answer ?? null} />}
            {incident && <Evidence incident={incident} answer={answer ?? null} add={canAdd ? () => setAdding(true) : null} />}
            {incident && canAdd && <AddSighting key={incident.sightings.length} incident={incident} open={adding} setOpen={setAdding} setIncident={setIncident} />}
          </div>
          {incident && settled && <Boats key={incident.id} incident={incident} view={view} list={list} setIncident={setIncident} add={(b) => { const next = [...own, b]; setOwn(next); saveBoats(next); }} />}
        </div>
      </main>
    </div>
  );
}
