import { useMemo, useRef } from 'react';
import type { MinerCard } from '../../shared/types';
import { drawStill } from '../dye/draw';
import { type Drift, expand, replayPath } from '../lib/drift';
import { percent, plural, span, stamp } from '../lib/format';
import { useDrawing } from '../lib/hooks';
import { Link } from '../lib/router';

/** What one miner's paths alone would have promised for the shown buoy. */
export function minedDrift(shown: Drift, card: MinerCard): Drift | null {
  if (!card.sample) return null;
  const { promised } = card.sample;
  const spare = promised !== null && shown.crossed !== null ? Math.round((shown.crossed - promised) * 60) : null;
  return {
    ...shown,
    ...expand(card.sample),
    promised,
    spare,
    state: spare === null ? shown.state : spare < 0 ? 'broken' : 'kept',
  };
}

function Gains({ gains, archived }: { gains: (number | null)[]; archived: boolean }) {
  const done = gains.filter((g) => g !== null);
  if (!done.length) return <p>No graded round yet</p>;
  const [low, high] = [Math.min(...done), Math.max(...done)];
  const wide = 240 / Math.max(8, gains.length);
  const name = archived ? 'archived rounds' : 'rounds';
  return (
    <>
      <svg viewBox="0 0 240 64" preserveAspectRatio="none" role="img" aria-label={`Gain over the free model in ${gains.length} ${name}: ${gains.map((g) => (g === null ? 'missed' : percent(g))).join(', ')}`}>
        {gains.map((g, i) => {
          const h = Math.min(31, Math.abs(g ?? 0) * 95);
          return (
            <rect key={i} className={(g ?? 0) < 0 ? 'down' : 'up'} x={i * wide + 2} y={(g ?? 0) < 0 ? 31 : 31 - h} width={wide - 8} height={Math.max(0.5, h)} />
          );
        })}
        <line className="zero" x1="0" x2="240" y1="31" y2="31" />
      </svg>
      <p>
        {low === high
          ? `${percent(low)} against the free model in ${plural(gains.length, 'round')}`
          : `${gains.length} rounds against the free model, ${percent(low)} to ${percent(high)}`}
      </p>
    </>
  );
}

function Sample({ card, shown, full, archived }: { card: MinerCard; shown: Drift; full: boolean; archived: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drift = useMemo(() => minedDrift(shown, card), [shown, card]);
  useDrawing(ref, () => drift && drawStill(ref.current!, drift, 46, true), [drift]);
  const paid = card.share > 0;
  const last = card.gains.slice(-7);
  const mean = last.reduce<number>((a, g) => a + (g ?? 0), 0) / 7;
  const why =
    Math.abs(mean) < 0.0005 ? 'no gain on' : mean > 0 ? `a ${(100 * mean).toFixed(1)}% gain on` : `doing ${(-100 * mean).toFixed(1)}% worse than`;
  return (
    <li>
      <canvas ref={ref} role="img" aria-label={drift ? `${card.name}’s twenty paths for this buoy, drawn as dye` : `${card.name} has no forecast for this buoy`} />
      <div className={`sample ${card.cheat ? 'deep' : 'paper'}`}>
        <h3>{card.name}</h3>
        <p className="disp share">{Math.round(100 * card.share)}%</p>
        <p className="why">
          of the weights, {card.gains.length ? `for ${why} the free model` : 'with no graded round yet'}
          {!paid && mean > 0.0005 && '. Under 2% pays nothing'}
          {paid && (card.crowd ?? 1) > 1 && `. Its paths nearly match ${plural(card.crowd! - 1, 'other miner')}, so they split one payment`}
        </p>
        <p>
          {card.strategy || 'Another team’s miner.'} {card.cheat && <b>A cheat that we run as a test.</b>}
        </p>
        {full && drift && drift.spare !== null && (
          <p>
            On this buoy:{' '}
            {drift.state === 'kept'
              ? `kept, ${span(drift.spare)} to spare.`
              : `promised ${stamp(drift.start, drift.promised!)}, ${span(drift.spare)} too late.`}
          </p>
        )}
        {full && (
          <div className="hist">
            <Gains gains={card.gains} archived={archived} />
            {drift ? (
              <p>
                <Link to={replayPath(shown, card.name.toLowerCase())}>Replay its forecast</Link>
              </p>
            ) : (
              <p>No forecast for this buoy</p>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function Samples(props: { cards: MinerCard[]; shown: Drift; full?: boolean; archived: boolean }) {
  return (
    <ol className="samples">
      {props.cards.map((c) => (
        <Sample key={c.hotkey ?? c.name} card={c} shown={props.shown} full={props.full ?? false} archived={props.archived} />
      ))}
    </ol>
  );
}
