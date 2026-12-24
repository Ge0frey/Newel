import { useMemo, useRef, useState } from 'react';
import type { Km } from '../../shared/types';
import { api } from '../lib/api';
import { bySpare, driftOf, replayPath } from '../lib/drift';
import { position, span, stamp } from '../lib/format';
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

export function Replay({ round: id, buoy: which, km, by }: { round: string; buoy: string; km: Km; by: string }) {
  const [archive, again] = useLoad(api.archive, []);
  const round = archive.value?.rounds.find((r) => r.id === id);
  const buoy = round?.buoys.find((b) => b.id === which);
  const card = archive.value?.miners.find((m) => m.name.toLowerCase() === by);
  const isShown = archive.value?.shown.round === id && archive.value.shown.buoy === which;
  const drift = useMemo(() => {
    if (!round || !buoy) return null;
    const whole = driftOf(round, buoy, km);
    return card && isShown ? minedDrift(whole, card) : whole;
  }, [round, buoy, km, card, isShown]);
  const broken = useMemo(
    () => archive.value?.rounds.flatMap((r) => r.buoys.map((b) => driftOf(r, b, km))).filter((d) => d.state === 'broken').sort(bySpare) ?? [],
    [archive.value, km],
  );
  if (archive.value && !drift) return <Lost what="No such buoy">Check the link, or</Lost>;

  const place = broken.findIndex((d) => d.round === id && d.buoy === which);
  const next = broken[(place + 1) % Math.max(1, broken.length)];
  const at = (h: number | null) => (h === null || !drift ? '' : `${stamp(drift.start, h, true)} UTC`);
  const ground = !drift ? 'deep' : { kept: 'spare', broken: 'dense', silent: 'deep', waiting: 'deep', never: 'paper', ungraded: 'paper' }[drift.state];
  const count = drift?.paths.length ?? 0;
  const who = card ? (card.cheat ? `The ${card.name}, a cheat` : `The ${card.name} miner`) : 'Good and Simple, mixed by weight';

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
            text={`${count} possible paths drawn as dye, with the buoy’s real track on top.`}
          />
        ) : (
          <div className="stage water" />
        )}
        <div className="dock paper">
          <div className={`verdict ${ground}`} aria-live="polite">
            <h2 className="vh">Buoy replay</h2>
            {!drift ? (
              archive.state === 'error' ? (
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
                <dd>{drift.crossed === null ? 'Not in 72 hours' : at(drift.crossed)}</dd>
                <dt>Line</dt>
                <dd>{km} km out, square to the drift</dd>
                <dt>Started</dt>
                <dd>
                  {position(drift.lat, drift.lon)}, {at(0)}
                </dd>
                <dt>Forecast by</dt>
                <dd>{who}</dd>
              </dl>
              <section>
                <h3>When it was sealed</h3>
                <p>
                  This is an archived test day, so nothing was sealed or put on the chain. A live round shows the time and each file’s fingerprint
                  here.
                </p>
              </section>
              <section>
                <h3>Check it on your own computer</h3>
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
