import { useMemo, useRef } from 'react';
import { drawApart, clearings, drawStill } from '../dye/draw';
import { api } from '../lib/api';
import { behind, bySpare, type Drift, driftOf, driftOfRow } from '../lib/drift';
import { fullDay, inWords, moment, percent, position, some, span } from '../lib/format';
import { useDrawing, useLoad } from '../lib/hooks';
import { Link } from '../lib/router';
import { type Shown, useShown } from '../lib/shown';
import { Bar } from '../parts/Bar';
import { Broken, Square } from '../parts/Pictures';
import { Samples } from '../parts/Samples';
import { Stage } from '../parts/Stage';

const TENS: Record<number, string> = { 20: 'Twenty', 40: 'Forty', 60: 'Sixty' };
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

function CantPromise({ drift, silent, all, live }: { drift: Drift; silent: number; all: number; live: boolean }) {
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
          When the dye spreads too thin to read, Newel says so and gives no time. {live ? 'So far' : 'In testing'}, {silent} buoys in {all} got this
          answer. It also comes when the object is already under 15 km away.
        </p>
      </div>
    </section>
  );
}

/** The other buoys of the shown round, and every graded promise so far. Live rounds and archived days are never mixed. */
async function record({ live, round }: Shown): Promise<{ wall: Drift[]; all: Drift[]; rounds: number }> {
  if (!live) {
    const { rounds } = await api.archive();
    const all = rounds.flatMap((r) => r.buoys.map((b) => driftOf(r, b, 25)));
    return { wall: all.filter((d) => d.round === round.id), all, rounds: rounds.length };
  }
  const [whole, heads, { rows }] = await Promise.all([api.round(round.id), api.rounds(), api.promises(25)]);
  const starts = new Map(heads.filter((r) => r.state === 'graded').map((r) => [r.id, Date.parse(r.start)]));
  return {
    wall: whole.buoys.map((b) => driftOf(whole, b, 25)),
    all: rows.filter((r) => starts.has(r.round)).map((r) => driftOfRow(r, starts.get(r.round)!)),
    rounds: starts.size,
  };
}

/** What the command prints for a round: the published gains, which it works out again. */
function Rescore({ shown: { live, round } }: { shown: Shown }) {
  const lines = round.miners.filter((m) => m.gain !== null).map((m) => `${m.name.padEnd(9)} gain ${percent(m.gain!).padStart(7)}`);
  return (
    <pre className="term deep">
      <b>$ newel rescore {round.id}</b>
      {`\n${lines.join('\n')}\n`}
      {live ? (
        <span className="ok">matches the chain, or names what differs</span>
      ) : (
        <>
          {'buoys     50 of 50 the same\n'}
          <span className="ok">matches the site</span>
        </>
      )}
    </pre>
  );
}

function Body({ shown }: { shown: Shown }) {
  const { live, drift, round, cards } = shown;
  const [loaded] = useLoad(() => record(shown), [shown]);
  const all = loaded.value?.all;
  const wall = loaded.value?.wall.filter((d) => d.buoy !== drift.buoy);
  const unbroken = loaded.value?.wall.every((d) => d.state !== 'broken');
  const count = (state: string) => all?.filter((d) => d.state === state).length ?? 0;
  const broken = useMemo(() => all?.filter((d) => d.state === 'broken').sort(bySpare), [all]);
  const apart = useMemo(
    () => (live ? loaded.value?.wall : all)?.filter((d) => d.state === 'silent').sort((a, b) => reachOf(b) - reachOf(a))[0],
    [live, loaded.value, all],
  );
  const until = day(drift, drift.promised!);
  const came = day(drift, drift.crossed!);
  const began = moment(drift.start);
  const paths = drift.paths.length;
  const senders = live ? behind(round).length : 2;

  return (
    <>
      <section className="wall water" aria-label="A round of buoys">
        <ol className="grid">
          <li className="now">
            <Stage
              kind="tile"
              drift={drift}
              hours={Math.max(48, Math.ceil(drift.crossed!) + 2)}
              opens
              legend={`Its ${paths} possible paths`}
              text={`One buoy’s ${paths} possible paths as dye, with its real track crossing the line.`}
            />
          </li>
          {wall?.map((d) => (
            <Square key={d.buoy} drift={d} />
          ))}
        </ol>
        <div className="first">
          <p className="wallnote">
            Around it are other buoys from the same day, {began.date} {began.month} {began.year},{' '}
            {live ? 'a live round on testnet' : 'an archived test day'}.{' '}
            {unbroken ? `None broke its promise at ${drift.km} km.` : 'The dark squares are broken promises.'}
            {loaded.state === 'error' && ' They didn’t load this time.'}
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
          <Still drift={drift} hour={1} title={`Seen here, ${drift.km} km out`}>
            {`This was a real buoy ${live ? `at ${position(drift.lat, drift.lon)}` : 'in the South Atlantic'}. Miners get its last day of positions, and one hour to answer.`}
          </Still>
          <Still drift={drift} hour={26} title={`${TENS[paths] ?? paths} places it could be`}>
            {!live
              ? 'Two miners send 20 possible paths each. In a live round the files are locked, and nobody can open them until it closes.'
              : senders
                ? `${senders === 1 ? 'One miner sent' : `${inWords(senders)} miners sent`} 20 possible paths${senders === 1 ? '' : ' each'}. The files were locked, and nobody could open them until the round closed.`
                : 'These come from the free ocean model, because no miner had earned a share of the weights yet. All files were locked until the round closed.'}
          </Still>
          <Still drift={drift} hour={drift.promised!} title="One path in ten has arrived">
            {`That hour becomes the deadline: ${until.long} ${until.hm}. Nine paths in ten are still at sea.`}
          </Still>
          <Still drift={drift} hour={drift.crossed!} title="Kept">
            {`The buoy itself crossed on ${came.long} at ${came.hm}, with ${span(drift.spare!)} to spare. Broken promises go on the same public record.`}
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
                {broken.length === 0
                  ? 'None came early. '
                  : `${broken.length === 1 ? 'This one' : `These ${inWords(broken.length).toLowerCase()}`} came early. The bigger the picture, the earlier the buoy arrived. `}
                {live
                  ? `The arrivals come from ${some(loaded.value!.rounds, 'live round')}, with every forecast locked before the buoys had drifted. `
                  : 'All of them are archived test days. '}
                <Link to="/record">See every promise</Link>
              </p>
            </header>
            {broken.length > 0 && <Broken list={broken} />}
          </section>
        )}
        {apart && <CantPromise drift={apart} silent={count('silent')} all={all!.length} live={live} />}
        <section className="pay water" aria-labelledby="h-pay">
          <header>
            <h2 className="disp" id="h-pay">
              {inWords(cards.length)} miners forecast the same buoy
            </h2>
            <p>
              Each day a public random number draws 50 buoys. After 72 hours, every path is graded against where the buoys really went. A miner
              earns only by beating the free ocean model by at least 2%, on average over seven rounds. <Link to="/miners">Open the miners’ page</Link>
            </p>
          </header>
          <Samples cards={cards.slice(0, 4)} shown={drift} archived={!live} />
        </section>
        <section className="check water" aria-labelledby="h-check">
          <h2 className="disp" id="h-check">
            Check a round on your own computer
          </h2>
          <Rescore shown={shown} />
        </section>
      </main>
    </>
  );
}

export function Home() {
  const { shown, told, again } = useShown();
  const [status] = useLoad(api.status, []);
  const now = status.value;
  const next = now && moment(Date.parse(now.next_round));

  return (
    <div className="home">
      <Bar home>
        {!shown ? (
          <p>The buoys are loading.</p>
        ) : told.state === 'error' ? (
          <p>
            Live record unavailable, so this is the saved example.{' '}
            <button type="button" className="link" onClick={again}>
              Try again
            </button>
          </p>
        ) : shown.live ? (
          <p>
            {now?.online
              ? `Testnet subnet live. Next round ${next!.day} ${next!.hm} UTC.`
              : `The last graded round on testnet. ${now ? 'The validator is offline right now.' : ''}`}
          </p>
        ) : now?.first_results ? (
          <p>First live results on {fullDay(Date.parse(now.first_results))}. This replays an archived day.</p>
        ) : (
          <p>No round graded yet. This replays an archived day.</p>
        )}
      </Bar>
      {shown ? <Body key={shown.round.id} shown={shown} /> : <main className="scr water" />}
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
    </div>
  );
}

const reachOf = (d: Drift) => Math.max(...d.paths.map((q) => Math.abs(q[0].at(-1)!)));
