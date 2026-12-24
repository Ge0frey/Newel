import { useMemo, useRef, useState } from 'react';
import { FIRST_LIVE, type Km, type MinerCard, type Round } from '../../shared/types';
import { ApiError, api } from '../lib/api';
import { behind, bySpare, type Drift, driftOf, driftOfRow, dueOf, replayPath } from '../lib/drift';
import { blockUrl, fullDay, listed, moment, plural, position, span, stamp } from '../lib/format';
import { useLoad } from '../lib/hooks';
import { Link } from '../lib/router';
import { Bar } from '../parts/Bar';
import { minedDrift } from '../parts/Samples';
import { Stage } from '../parts/Stage';
import { Lost } from './Lost';

function Command({ text }: { text: string }) {
  const [said, setSaid] = useState('Copy');
  const code = useRef<HTMLElement>(null);
  const copy = async () => {
    const never = new Promise((_, no) => setTimeout(no, 500));
    try {
      await Promise.race([navigator.clipboard.writeText(text), never]);
      setSaid('Copied');
    } catch {
      getSelection()?.selectAllChildren(code.current!); // without clipboard access: ready for the keyboard
      setSaid('Selected');
    }
    setTimeout(() => setSaid('Copy'), 2_000);
  };
  return (
    <div className="cmd">
      <code ref={code}>{text}</code>
      <button type="button" className="btn" onClick={copy}>
        {said}
      </button>
    </div>
  );
}

const FREE = 'The free ocean model';

/** Every file of a live round, with the moment it came in and the fingerprint that its owner put on the chain. */
function Sealed({ round, by }: { round: Round; by: string | null }) {
  const used = by ? [by] : behind(round).map((b) => b.miner.hotkey);
  const files = [
    ...(round.free ? [{ ...round.free, name: FREE, hotkey: round.validator ?? '', used: used.length === 0 }] : []),
    ...round.miners.map((m) => ({ ...m, used: used.includes(m.hotkey) })),
  ].filter((f) => f.fingerprint);
  const show = (list: typeof files) => (
    <ul className="files">
      {list.map((f) => (
        <li key={f.hotkey}>
          {f.name}, {f.received ? `handed in ${moment(Date.parse(f.received)).hm} UTC` : 'handed in on time'}
          <br />
          <span className="fp">{f.fingerprint}</span>
        </li>
      ))}
    </ul>
  );
  const closed = round.closes ? Date.parse(round.closes) : null;
  const rest = files.filter((f) => !f.used);
  return (
    <section>
      <h3>When it was sealed</h3>
      <p>
        Before {closed ? `${moment(closed).hm} UTC on ${fullDay(closed)}` : 'the round closed'}. The file was locked until then, so nobody could
        read it or change it unseen. Its SHA-256 fingerprint is on the Bittensor test network
        {round.block ? (
          <>
            , readable at <a href={blockUrl(round.block)}>block {round.block}</a>
          </>
        ) : null}
        .
      </p>
      {show(files.filter((f) => f.used))}
      {rest.length > 0 && (
        <details>
          <summary>{plural(rest.length, 'other file')} in this round</summary>
          {show(rest)}
        </details>
      )}
    </section>
  );
}

/** Broken promises in the same set as this one: archived days, or live rounds. */
async function brokenOnes(live: boolean, km: Km): Promise<Drift[]> {
  if (!live) {
    const { rounds } = await api.archive();
    return rounds.flatMap((r) => r.buoys.map((b) => driftOf(r, b, km))).filter((d) => d.state === 'broken');
  }
  const [heads, { rows }] = await Promise.all([api.rounds(), api.promises(km)]);
  const starts = new Map(heads.map((r) => [r.id, Date.parse(r.start)]));
  return rows.filter((r) => r.state === 'broken' && starts.has(r.round)).map((r) => driftOfRow(r, starts.get(r.round)!));
}

/** One miner's own forecast. Only the buoy on the miners' page has one per miner. */
async function minedBy(name: string, live: boolean, id: string, buoy: string) {
  if (!name) return null;
  const card = (from: { miners: MinerCard[] }) => from.miners.find((m) => m.name.toLowerCase() === name && m.sample) ?? null;
  if (!live) {
    const archive = await api.archive();
    return archive.shown.round === id && archive.shown.buoy === buoy ? card(archive) : null;
  }
  const latest = await api.miners();
  return latest.shown?.round.id === id && latest.shown.round.buoys[0]?.id === buoy ? card(latest) : null;
}

export function Replay({ round: id, buoy: which, km, by }: { round: string; buoy: string; km: Km; by: string }) {
  const live = id >= FIRST_LIVE;
  const [loaded, again] = useLoad(() => api.find(id), [id]);
  const [mined] = useLoad(() => minedBy(by, live, id, which), [by, live, id, which]);
  const [others] = useLoad(() => brokenOnes(live, km), [live, km]);

  const round = loaded.value;
  const buoy = round?.buoys.find((b) => b.id === which);
  const card = mined.value ?? null;
  const drift = useMemo(() => {
    if (!round || !buoy || mined.state === 'loading') return null;
    const whole = driftOf(round, buoy, km);
    return (card && minedDrift(whole, card)) || whole;
  }, [round, buoy, km, mined.state, card]);
  const broken = useMemo(() => [...(others.value ?? [])].sort(bySpare), [others.value]);
  const unknown = loaded.state === 'error' && loaded.error instanceof ApiError && loaded.error.status === 404;
  if (unknown || (round && !buoy)) return <Lost what="No such buoy">Check the link, or</Lost>;

  const place = broken.findIndex((d) => d.round === id && d.buoy === which);
  const next = broken.length > (place < 0 ? 0 : 1) ? broken[(place + 1) % broken.length] : undefined;
  const drifting = round?.state === 'drifting';
  const due = round && dueOf(round);
  const at = (h: number | null) => (h === null || !drift ? '' : `${stamp(drift.start, h, true)} UTC`);
  const ground = !drift ? 'deep' : { kept: 'spare', broken: 'dense', silent: 'deep', waiting: 'deep', never: 'paper', ungraded: 'paper' }[drift.state];
  const count = drift?.paths.length ?? 0;
  const mix = round ? behind(round) : [];
  const who = card
    ? card.cheat
      ? `The ${card.name}, a cheat`
      : `The ${card.name} miner`
    : !live
      ? 'Good and Simple, mixed by weight'
      : mix.length > 1
        ? `${listed(mix.map((m) => `${m.miner.name} (${Math.round(100 * m.share)}%)`))}, mixed by weight`
        : mix.length
          ? `The ${mix[0]!.miner.name} miner`
          : `${FREE}. No miner had earned a share of the weights yet`;

  return (
    <div className="app on-desk on-replay">
      <Bar />
      <main className="scr desk">
        {drift ? (
          <Stage
            kind="replay"
            drift={drift}
            hours={72}
            crossing
            legend={`Its ${count} possible paths`}
            text={`${count} possible paths drawn as dye${drift.track ? ', with the buoy’s real track on top' : ''}.`}
          />
        ) : (
          <div className="stage water" />
        )}
        <div className="dock paper">
          <div className={`verdict ${ground}`} aria-live="polite">
            <h2 className="vh">Buoy replay</h2>
            {!drift ? (
              loaded.state === 'error' ? (
                <>
                  <p className="disp say words">It didn’t load</p>
                  <p className="by">
                    <button type="button" className="link" onClick={again}>
                      Try again
                    </button>
                  </p>
                </>
              ) : (
                <>
                  <p className="disp say words">One buoy, {km} km from its line</p>
                  <p className="by">
                    <small>The paths and the track are loading.</small>
                  </p>
                </>
              )
            ) : drift.state === 'kept' ? (
              <>
                <p className="disp say">KEPT</p>
                <p className="by">{span(drift.spare!)} to spare</p>
              </>
            ) : drift.state === 'broken' ? (
              <>
                <p className="disp say broken">BROKEN</p>
                <p className="by">
                  {span(drift.spare!)} early<small>The buoy arrived before the promised time.</small>
                </p>
              </>
            ) : drift.state === 'never' ? (
              <>
                <p className="disp say words">Never arrived</p>
                <p className="by">
                  <small>It stayed short of the line for all 72 hours, so this promise is not counted as kept or broken.</small>
                </p>
              </>
            ) : drift.state === 'waiting' ? (
              <>
                <p className="disp say words">Still drifting</p>
                <p className="by">
                  Result due {fullDay(due!)}, {moment(due!).hm} UTC
                  <small>The forecast is open now that the round has closed. Nobody knows yet whether the promise holds.</small>
                </p>
              </>
            ) : drift.state === 'ungraded' ? (
              <>
                <p className="disp say words">Not graded</p>
                <p className="by">
                  <small>
                    {drifting || drift.track
                      ? 'The free ocean model has no currents for this part of the sea, so there is nothing to grade against.'
                      : 'The buoy stopped reporting before its 72 hours were over, so nobody knows when it would have crossed.'}
                  </small>
                </p>
              </>
            ) : (
              <>
                <p className="disp say words">No promise</p>
                <p className="by">
                  <small>The forecasts ended too far apart to give a time. Newel would have said “Can’t promise. Act now.”</small>
                </p>
              </>
            )}
          </div>
          {drift && (
            <div className="rest paper">
              <dl className="pairs">
                <dt>Promised</dt>
                <dd>{drift.promised === null ? 'No promise' : drift.promised >= 72 ? 'Not within 72 hours' : at(drift.promised)}</dd>
                <dt>Crossed</dt>
                <dd>{drift.crossed !== null ? at(drift.crossed) : drift.track ? 'Not in 72 hours' : drifting ? 'Not known yet' : 'Not known'}</dd>
                <dt>Line</dt>
                <dd>{km} km out, square to the drift</dd>
                <dt>Started</dt>
                <dd>
                  {position(drift.lat, drift.lon)}, {at(0)}
                </dd>
                <dt>Forecast by</dt>
                <dd>{who}</dd>
              </dl>
              {live ? (
                <Sealed round={round!} by={card?.hotkey ?? null} />
              ) : (
                <section>
                  <h3>When it was sealed</h3>
                  <p>
                    This is an archived test day, so nothing was sealed or put on the chain. A live round shows the time and each file’s
                    fingerprint here.
                  </p>
                </section>
              )}
              <section>
                <h3>Check it on your own computer</h3>
                {drifting && <p>This works once the round is graded, from {fullDay(due!)}.</p>}
                <Command text={`newel rescore ${id}`} />
              </section>
              <div className="acts">
                {next && (
                  <Link className="btn" to={replayPath(next)}>
                    {place < 0 ? 'See a broken promise' : 'Next broken promise'}
                  </Link>
                )}
                <Link to="/record">Every promise</Link>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
