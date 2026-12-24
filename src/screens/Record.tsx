import { useMemo, useState } from 'react';
import { DISTANCES, type Km, type PromiseState, type Round } from '../../shared/types';
import { api } from '../lib/api';
import { bySpare, type Drift, driftOf } from '../lib/drift';
import { moment, plural } from '../lib/format';
import { useLoad } from '../lib/hooks';
import { Bar } from '../parts/Bar';
import { Broken, PromiseCard } from '../parts/Pictures';

const GROUPS: { state: PromiseState; name: string; note: string }[] = [
  { state: 'broken', name: 'Broken', note: 'the bigger the picture, the earlier the buoy arrived' },
  { state: 'kept', name: 'Kept', note: 'closest calls first' },
  { state: 'never', name: 'Never arrived', note: 'still short of the line after 72 hours' },
  { state: 'silent', name: 'Silent', note: 'the paths spread too far apart, so Newel gave no promise' },
  { state: 'waiting', name: 'Waiting', note: 'still drifting' },
  { state: 'ungraded', name: 'Not graded', note: 'the buoy stopped reporting' },
];

const dayOf = (r: Round) => {
  const t = moment(Date.parse(r.start));
  return `${t.day} ${t.date} ${t.mon} ${t.year}`;
};

function download(round: Round) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(round)], { type: 'application/json' }));
  link.download = `newel-${round.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2_000);
}

export function Record() {
  const [archive, again] = useLoad(api.archive, []);
  const [only, setOnly] = useState<PromiseState | 'all'>('all');
  const [km, setKm] = useState<Km>(25);
  const [day, setDay] = useState('all');
  const [open, setOpen] = useState<string[]>([]);
  const rounds = archive.value?.rounds ?? [];
  const list = useMemo(
    () => rounds.filter((r) => day === 'all' || r.id === day).flatMap((r) => r.buoys.map((b) => driftOf(r, b, km))),
    [archive.value, day, km],
  );
  const by = useMemo(() => {
    const groups: Partial<Record<PromiseState, Drift[]>> = {};
    for (const d of list) (groups[d.state] ??= []).push(d);
    for (const g of Object.values(groups)) g.sort(bySpare);
    return groups;
  }, [list]);
  const n = (s: PromiseState) => by[s]?.length ?? 0;
  const came = n('kept') + n('broken');
  const chips = GROUPS.filter((g) => g.state !== 'ungraded' || n('ungraded'));
  const round = rounds.find((r) => r.id === day);

  return (
    <div className="app on-paper on-record">
      <Bar />
      <main className="scr record paper">
        <h2 className="vh">Every promise</h2>
        {list.length > 0 && (
          <>
            <p className="disp total">
              {n('kept')} of {came}
            </p>
            <p className="total-say">
              real arrivals came after the promised time.
              <small>
                {list.length} real buoys on {day === 'all' ? `${rounds.length} archived test days` : 'one archived test day'}, each {km} km from
                its line: {came} arrived, {n('never')} never arrived in 72 hours, and {n('silent')} got no promise. Nothing here was sealed: live
                rounds are listed here once they are graded.
              </small>
            </p>
            <div className="filters" role="group" aria-label="Filters">
              <div className="set">
                <span id="f-result">Result</span>
                <div className="chips" role="group" aria-labelledby="f-result">
                  <button type="button" aria-pressed={only === 'all'} onClick={() => setOnly('all')}>
                    All <b>{list.length}</b>
                  </button>
                  {chips.map((g) => (
                    <button key={g.state} type="button" aria-pressed={only === g.state} onClick={() => setOnly(g.state)}>
                      {g.name} <b>{n(g.state)}</b>
                    </button>
                  ))}
                </div>
              </div>
              <label className="f">
                Distance to the line
                <select value={km} onChange={(e) => setKm(Number(e.currentTarget.value) as Km)}>
                  {DISTANCES.map((d) => (
                    <option key={d} value={d}>
                      {d} km
                    </option>
                  ))}
                </select>
              </label>
              <label className="f">
                Round
                <select value={day} onChange={(e) => setDay(e.currentTarget.value)}>
                  <option value="all">All {rounds.length}</option>
                  {rounds.map((r) => (
                    <option key={r.id} value={r.id}>
                      {dayOf(r)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="dl">
                <span>{round ? 'Paths, tracks and scores, as JSON.' : 'Pick one round to download it.'}</span>
                <button type="button" className="btn quiet" disabled={!round} onClick={() => round && download(round)}>
                  Download this round
                </button>
              </div>
            </div>
          </>
        )}
        <div className="note" role="status">
          {archive.state === 'loading' && <p className="disp big">The buoys are loading.</p>}
          {archive.state === 'error' && (
            <p>
              The {archive.value ? 'latest results didn’t load. These are the ones loaded before.' : 'results didn’t load.'}{' '}
              <button type="button" className="link" onClick={again}>
                Try again
              </button>
            </p>
          )}
        </div>
        {GROUPS.filter((g) => (only === 'all' ? n(g.state) > 0 : only === g.state)).map((g) => {
          const drifts = by[g.state] ?? [];
          const whole = only === g.state || open.includes(g.state) || g.state === 'broken';
          const shown = whole ? drifts : drifts.slice(0, innerWidth > 960 ? 30 : 12);
          return (
            <section className="grp" key={g.state}>
              <h3 className="d3">
                {g.name} {drifts.length > 0 && <span>{`${drifts.length}, ${g.note}`}</span>}
              </h3>
              {!drifts.length ? (
                <p className="none">
                  {g.state === 'waiting'
                    ? 'No buoy is waiting. Every archived day has finished its 72 hours. In a live round, buoys stay here until they are graded.'
                    : 'None in this round at this distance.'}
                </p>
              ) : g.state === 'broken' ? (
                <Broken list={drifts} />
              ) : (
                <ol className="tiles">
                  {shown.map((d) => (
                    <li key={d.round + d.buoy}>
                      <PromiseCard drift={d} />
                    </li>
                  ))}
                </ol>
              )}
              {shown.length < drifts.length && (
                <button type="button" className="btn quiet more" onClick={() => setOpen([...open, g.state])}>
                  Show all {plural(drifts.length, 'buoy')}
                </button>
              )}
            </section>
          );
        })}
      </main>
    </div>
  );
}
