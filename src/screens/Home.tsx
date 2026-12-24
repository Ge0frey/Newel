import { useMemo, useRef } from 'react';
import type { MinerCard, Round } from '../../shared/types';
import saved from '../data/shown.json';
import { drawApart, clearings, drawStill } from '../dye/draw';
import { api } from '../lib/api';
import { bySpare, type Drift, driftOf } from '../lib/drift';
import { inWords, moment, span, stamp } from '../lib/format';
import { useDrawing, useLoad } from '../lib/hooks';
import { Link } from '../lib/router';
import { Bar } from '../parts/Bar';
import { Broken, Square } from '../parts/Pictures';
import { Samples } from '../parts/Samples';
import { Stage } from '../parts/Stage';

/** The promise that opens the page comes with the page itself, so its words are there before anything loads. */
const SAVED = saved as unknown as { round: Round; miners: MinerCard[] };
const SHOWN = driftOf(SAVED.round, SAVED.round.buoys[0]!, 25);
const day = (d: Drift, hours: number) => moment(d.start + hours * 3600_000);

function Still({ drift, hour, title, children }: { drift: Drift; hour: number; title: string; children: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useDrawing(ref, () => drawStill(ref.current!, drift, hour), [drift, hour]);
  return (
    <li>
      <canvas ref={ref} aria-hidden="true" />
      <div>
        <h2>{title}</h2>
        <p>{children}</p>
      </div>
    </li>
  );
}

function CantPromise({ drift, silent, all }: { drift: Drift; silent: number; all: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const words = useRef<HTMLDivElement>(null);
  useDrawing(ref, () => drawApart(ref.current!, drift, clearings(ref.current!, words.current!.children)), [drift]);
  return (
    <section className="gap deep" aria-labelledby="h-gap">
      <canvas ref={ref} aria-hidden="true" />
      <div ref={words}>
        <h2 className="disp" id="h-gap">
          Can’t promise. Act&nbsp;now.
        </h2>
        <p>
          When the dye spreads too thin to read, Newel says so and gives no time. In testing, {silent} buoys in {all} got this answer. It
          also comes when the object is already under 15 km away.
        </p>
      </div>
    </section>
  );
}

export function Home() {
  const [status, again] = useLoad(api.status, []);
  const [archive] = useLoad(api.archive, []);
  const all = useMemo(() => archive.value?.rounds.flatMap((r) => r.buoys.map((b) => driftOf(r, b, 25))), [archive.value]);
  const wall = all?.filter((d) => d.round === SHOWN.round && d.buoy !== SHOWN.buoy);
  const count = (state: string) => all?.filter((d) => d.state === state).length ?? 0;
  const broken = all?.filter((d) => d.state === 'broken').sort(bySpare);
  const apart = all?.filter((d) => d.state === 'silent').sort((a, b) => reachOf(b) - reachOf(a))[0];
  const until = day(SHOWN, SHOWN.promised!);
  const came = day(SHOWN, SHOWN.crossed!);
  const next = status.value && moment(Date.parse(status.value.next_round));

  return (
    <div className="home">
      <Bar home>
        {archive.state === 'loading' ? (
          <p>The buoys are loading. This was the promise.</p>
        ) : status.state === 'error' || archive.state === 'error' ? (
          <p>
            Live record unavailable, so this is the saved example.{' '}
            <button type="button" className="link" onClick={again}>
              Try again
            </button>
          </p>
        ) : status.value?.online && status.value.latest_graded ? (
          <p>
            Testnet subnet live. Next round {next!.hm} UTC.
          </p>
        ) : (
          <p>No round graded yet. This replays an archived day.</p>
        )}
      </Bar>
      <section className="wall water" aria-label="A round of buoys">
        <ol className="grid">
          <li className="now">
            <Stage
              kind="tile"
              drift={SHOWN}
              hours={48}
              opens
              legend={`Its ${SHOWN.paths.length} possible paths`}
              text={`One buoy’s ${SHOWN.paths.length} possible paths as dye, with its real track crossing the line.`}
            />
          </li>
          {wall?.map((d) => (
            <Square key={d.buoy} drift={d} />
          ))}
        </ol>
        <div className="first">
          <p className="wallnote">
            Around it are other buoys from the same day, {moment(SHOWN.start).date} {moment(SHOWN.start).month} {moment(SHOWN.start).year}, an
            archived test day. The dark squares are broken promises.
          </p>
          <h1 className="disp hero">
            You have until {until.long} {until.hm}
          </h1>
          <p className="odds">9 in 10</p>
          <p>
            When something is adrift at sea, Newel tells the duty officer how long they have before it arrives, and real ocean buoys check
            every promise in public.
          </p>
          <Link className="btn" to="/adrift">
            Something is adrift
          </Link>
        </div>
        <ol className="stills paper">
          <Still drift={SHOWN} hour={1} title="Seen here, 25 km out">
            This was a real buoy in the South Atlantic. Miners get its last day of positions, and one hour to answer.
          </Still>
          <Still drift={SHOWN} hour={26} title="Forty places it could be">
            Two miners send 20 possible paths each. In a live round the files are locked, and nobody can open them until it closes.
          </Still>
          <Still drift={SHOWN} hour={SHOWN.promised!} title="One path in ten has arrived">
            {`That hour becomes the deadline: ${until.long} ${until.hm}. Nine paths in ten are still at sea.`}
          </Still>
          <Still drift={SHOWN} hour={SHOWN.crossed!} title="Kept">
            {`The buoy itself crossed on ${came.long} at ${came.hm}, with ${span(SHOWN.spare!)} to spare. Broken promises go on the same public record.`}
          </Still>
        </ol>
      </section>
      <main>
        {broken && (
          <section className="sheet paper" aria-labelledby="h-sheet">
            <header>
              <h2 className="disp" id="h-sheet">
                {count('kept')} of {count('kept') + broken.length} arrivals came after the promise
              </h2>
              <p>
                {broken.length === 1 ? 'This one' : `These ${inWords(broken.length).toLowerCase()}`} came early. The bigger the picture, the
                earlier the buoy arrived. All of them are archived test days. <Link to="/record">See every promise</Link>
              </p>
            </header>
            <Broken list={broken} />
          </section>
        )}
        {apart && <CantPromise drift={apart} silent={count('silent')} all={all!.length} />}
        <section className="pay water" aria-labelledby="h-pay">
          <header>
            <h2 className="disp" id="h-pay">
              Four miners forecast the same buoy
            </h2>
            <p>
              Each day a public random number draws 50 buoys. After 72 hours, every path is graded against where the buoys really went. A miner
              earns only by beating the free ocean model by at least 2%, on average over seven rounds. <Link to="/miners">Open the miners’ page</Link>
            </p>
          </header>
          <Samples cards={SAVED.miners} shown={SHOWN} archived />
        </section>
        <section className="check water" aria-labelledby="h-check">
          <h2 className="disp" id="h-check">
            Check a round on your own computer
          </h2>
          <pre className="term deep">
            <b>$ newel rescore {SHOWN.round}</b>
            {'\nGood      gain +15.65%\nSimple    gain +16.48%\nCopier    gain  +0.00%\nGambler   gain -14.30%\nbuoys     50 of 50 the same\n'}
            <span className="ok">matches the site</span>
          </pre>
        </section>
      </main>
      <footer className="foot water">
        <p>
          A prototype, not for real emergencies. It is tested on buoys, not containers, and no duty officer has been consulted yet. The four
          miners are run by the Newel team.
        </p>
        <p>
          Newel, for the 2026 Bittensor Global Hackathon. Buoys: NOAA OSMC. Currents:{' '}
          <a href="https://open-meteo.com/">Open-Meteo</a>, CC BY 4.0. Coast: Natural Earth. MIT license.
        </p>
      </footer>
      <span className="vh">{stamp(SHOWN.start, 0, true)} UTC</span>
    </div>
  );
}

const reachOf = (d: Drift) => Math.max(...d.paths.map((q) => Math.abs(q[0].at(-1)!)));
