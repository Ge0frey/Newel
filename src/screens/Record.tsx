import { useMemo, useState } from 'react';
import { DISTANCES, type Km, type PromiseState, type Round, type RoundHead } from '../../shared/types';
import { api } from '../lib/api';
import { bySpare, type Drift, driftOf, driftOfRow, dueOf } from '../lib/drift';
import { fullDay, listed, moment, plural } from '../lib/format';
import { useLoad } from '../lib/hooks';
import { Bar } from '../parts/Bar';
import { Broken, PromiseCard } from '../parts/Pictures';

const GROUPS: { state: PromiseState; name: string; note: string }[] = [
  { state: 'broken', name: 'Broken', note: 'the bigger the picture, the earlier the buoy arrived' },
  { state: 'kept', name: 'Kept', note: 'closest calls first' },
  { state: 'never', name: 'Never arrived', note: 'still short of the line after 72 hours' },
  { state: 'silent', name: 'Silent', note: 'the paths spread too far apart, so Newel gave no promise' },
  { state: 'waiting', name: 'Waiting', note: 'still drifting' },
  { state: 'ungraded', name: 'Not graded', note: 'the buoy stopped reporting, or the sea there has no current data' },
];

/** The two sets are never counted together: only live rounds were locked before the buoys had drifted. */
const LIVE = 'live';
const OLD = 'archive';

const dayOf = (r: Pick<Round, 'start'>) => {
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

const NO_ROUNDS: RoundHead[] = [];

export function Record() {
  const [heads, againHeads] = useLoad(api.rounds, []);
  const live = useMemo(() => heads.value?.filter((r) => r.state === 'drifting' || r.state === 'graded') ?? NO_ROUNDS, [heads.value]);
  const graded = live.filter((r) => r.state === 'graded').length;
  const drifting = live.filter((r) => r.state === 'drifting');
  const settled = heads.state !== 'loading';

  const [only, setOnly] = useState<PromiseState | 'all'>('all');
  const [wanted, setKm] = useState<Km>(25);
  const [chosen, setDay] = useState<string | null>(null);
  const [open, setOpen] = useState<string[]>([]);
  const day = chosen ?? (graded ? LIVE : OLD);
  const old = settled && day !== LIVE && !live.some((r) => r.id === day);

  const [archive, againArchive] = useLoad(() => (old ? api.archive() : Promise.resolve(null)), [old]);
  const [promises, againPromises] = useLoad(
    () => (settled && !old ? api.promises(wanted) : Promise.resolve(null)),
    [settled, old, wanted],
  );
  const days = archive.value?.rounds ?? [];
  const km = old ? wanted : (promises.value?.km ?? wanted); // the numbers on the screen, until the new ones are there
  const list = useMemo(() => {
    if (old) return (archive.value?.rounds ?? []).filter((r) => day === OLD || r.id === day).flatMap((r) => r.buoys.map((b) => driftOf(r, b, km)));
    const starts = new Map(live.map((r) => [r.id, Date.parse(r.start)]));
    return (promises.value?.rows ?? [])
      .filter((r) => starts.has(r.round) && (day === LIVE || r.round === day))
      .map((r) => driftOfRow(r, starts.get(r.round)!));
  }, [old, archive.value, promises.value, live, day, km]);
  const by = useMemo(() => {
    const groups: Partial<Record<PromiseState, Drift[]>> = {};
    for (const d of list) (groups[d.state] ??= []).push(d);
    for (const g of Object.values(groups)) g.sort(bySpare);
    return groups;
  }, [list]);

  const n = (s: PromiseState) => by[s]?.length ?? 0;
  const came = n('kept') + n('broken');
  const first = drifting.at(-1);
  const due = first && fullDay(dueOf(first));
  const chips = GROUPS.filter((g) => g.state !== 'ungraded' || n('ungraded'));
  const shown = old ? archive : promises;
  const failed = heads.state === 'error' || shown.state === 'error';
  const single = day !== LIVE && day !== OLD;
  const again = () => {
    if (heads.state === 'error') againHeads();
    if (shown.state === 'error') (old ? againArchive : againPromises)();
  };

  return (
    <div className="app on-paper on-record">
      <Bar />
      <main className="scr record paper">
        <h2 className="vh">Every promise</h2>
        {old && settled && !graded && due && (
          <p className="soon">
            <b>First live results on {due}.</b> {plural(drifting.length, 'round')} on the Bittensor test network {drifting.length === 1 ? 'is' : 'are'} still
            drifting.{' '}
            <button type="button" className="link" onClick={() => setDay(LIVE)}>
              See its promises
            </button>
          </p>
        )}
        {list.length > 0 && (
          <>
            {came || old ? (
              <p className="disp total">
                {n('kept')} of {came}
              </p>
            ) : (
              <p className="disp big">{due ? `First results on ${due}` : 'No buoy has reached its line'}</p>
            )}
            <p className="total-say">
              {(came > 0 || old) && 'real arrivals came after the promised time.'}
              {old ? (
                <small>
                  {list.length} real buoys on {single ? 'one archived test day' : `${days.length} archived test days`}, each {km} km from its line:{' '}
                  {came} arrived, {n('never')} never arrived in 72 hours, and {n('silent')} got no promise. Nothing here was sealed: these days
                  were over before Newel existed.
                </small>
              ) : (
                <small>
                  {list.length} real buoys in {single ? 'one live round' : plural(live.length, 'live round')}, each {km} km from its line:{' '}
                  {listed(
                    [
                      came && `${came} arrived`,
                      n('never') && `${n('never')} never arrived in 72 hours`,
                      n('waiting') && `${n('waiting')} still drifting`,
                      n('ungraded') && `${n('ungraded')} couldn’t be graded`,
                      `${n('silent')} got no promise`,
                    ].filter((x) => typeof x === 'string'),
                  )}
                  . Every forecast was locked before its round closed, with its fingerprint on the chain.
                </small>
              )}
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
                <select value={wanted} onChange={(e) => setKm(Number(e.currentTarget.value) as Km)}>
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
                  {live.length > 0 && (
                    <optgroup label="Live on testnet">
                      <option value={LIVE}>All {live.length} live</option>
                      {live.map((r) => (
                        <option key={r.id} value={r.id}>
                          {dayOf(r)}
                          {r.state === 'drifting' ? ', drifting' : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="Archived test days">
                    <option value={OLD}>All archived</option>
                    {days.map((r) => (
                      <option key={r.id} value={r.id}>
                        {dayOf(r)}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </label>
              <div className="dl">
                <span>{single ? 'Paths, tracks and scores, as JSON.' : 'Pick one round to download it.'}</span>
                <button type="button" className="btn quiet" disabled={!single} onClick={() => void api.find(day).then(download, () => {})}>
                  Download this round
                </button>
              </div>
            </div>
          </>
        )}
        <div className="note" role="status">
          {!list.length && !failed && <p className="disp big">The buoys are loading.</p>}
          {failed && (
            <p>
              {list.length === 0
                ? 'The results didn’t load.'
                : old
                  ? 'The live record is unavailable. These are the archived test days.'
                  : `The results for ${wanted} km didn’t load. These are the ones loaded before${km === wanted ? '' : `, for ${km} km`}.`}{' '}
              <button type="button" className="link" onClick={again}>
                Try again
              </button>
            </p>
          )}
        </div>
        {list.length > 0 &&
          GROUPS.filter((g) => (only === 'all' ? n(g.state) > 0 : only === g.state)).map((g) => {
            const drifts = by[g.state] ?? [];
            const whole = only === g.state || open.includes(g.state) || g.state === 'broken';
            const some = whole ? drifts : drifts.slice(0, innerWidth > 960 ? 30 : 12);
            return (
              <section className="grp" key={g.state}>
                <h3 className="d3">
                  {g.name} {drifts.length > 0 && <span>{`${drifts.length}, ${g.note}`}</span>}
                </h3>
                {!drifts.length ? (
                  <p className="none">
                    {g.state === 'waiting' ? 'No buoy is waiting: every round here has finished its 72 hours.' : 'None in this round at this distance.'}
                  </p>
                ) : g.state === 'broken' ? (
                  <Broken list={drifts} />
                ) : (
                  <ol className="tiles">
                    {some.map((d) => (
                      <li key={d.round + d.buoy}>
                        <PromiseCard drift={d} />
                      </li>
                    ))}
                  </ol>
                )}
                {some.length < drifts.length && (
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
