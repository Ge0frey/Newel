import { type CSSProperties, Fragment, useRef } from 'react';
import { css } from '../dye/plume';
import { drawTile } from '../dye/draw';
import { caption, type Drift, replayPath } from '../lib/drift';
import { position, stamp } from '../lib/format';
import { useDrawing } from '../lib/hooks';
import { Link } from '../lib/router';

const SAID: Record<string, string> = { broken: 'Broken, ', kept: 'Kept, ', never: 'Never arrived, ' };
const date = (d: Drift) => stamp(d.start, 0, true).slice(0, -6);
const nameOf = (d: Drift) =>
  `${SAID[d.state] ?? ''}${caption(d).join(' ')}. Buoy at ${position(d.lat, d.lon)}, ${date(d)}`;

/** One square of the wall: a promise without words, which are in its link's name. */
export function Square({ drift }: { drift: Drift }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useDrawing(ref, () => drawTile(ref.current!, drift, drift.state === 'broken' ? 'deep' : '', 3, 2), [drift]);
  return (
    <li className={drift.state}>
      <Link to={replayPath(drift)} aria-label={nameOf(drift)}>
        <canvas ref={ref} aria-hidden="true" />
      </Link>
    </li>
  );
}

/** A promise in the record: a picture, what happened, where and when. */
export function PromiseCard({ drift }: { drift: Drift }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useDrawing(
    ref,
    () => {
      const w = ref.current!.clientWidth;
      drawTile(ref.current!, drift, drift.state === 'broken' ? 'deep' : 'tile', w > 320 ? 6 : w > 170 ? 4 : 3, w > 170 ? 3 : 2);
    },
    [drift],
  );
  return (
    <Link className={`promise ${drift.state}`} to={replayPath(drift)} aria-label={nameOf(drift)}>
      <canvas ref={ref} aria-hidden="true" />
      <span className="cap">
        {caption(drift).map((piece) => (
          <Fragment key={piece}>
            <i>{piece}</i>{' '}
          </Fragment>
        ))}
      </span>
      <small>
        {position(drift.lat, drift.lon)}
        <br />
        {date(drift)}
      </small>
    </Link>
  );
}

/** Broken promises, drawn as large as they were early: the area is in proportion, with a floor. */
export function Broken({ list }: { list: Drift[] }) {
  const most = Math.max(...list.map((d) => -d.spare!), 1);
  const sides = list.map((d) => Math.max(0.4, Math.sqrt(-d.spare! / most)));
  const total = sides.reduce((a, b) => a + b, 0);
  const fit = list.length < 11 ? { '--fit': `calc((100% - ${list.length * 10 - 8}px) / ${total.toFixed(3)})` } : {};
  return (
    <ol className="sizes" style={fit as CSSProperties}>
      {list.map((d, i) => (
        <li key={d.round + d.buoy} className={i === 0 && list.length > 1 ? 'big' : ''} style={{ '--f': sides[i]!.toFixed(3) } as CSSProperties}>
          <PromiseCard drift={d} />
        </li>
      ))}
    </ol>
  );
}

export function Legend({ title, track = false }: { title: string; track?: boolean }) {
  const key = (name: string) => ({ '--k': `var(${name})` }) as CSSProperties;
  return (
    <div className="key" data-clear="">
      <b>{title}</b>
      <span style={key('--dye-dense')}>many passed here</span>
      <span style={key('--dye-spread')}>some</span>
      <span style={key('--dye-thin')}>a few</span>
      {track && <span className="trk">the real buoy</span>}
    </div>
  );
}

export const remPixels = (n: number) => n * parseFloat(getComputedStyle(document.documentElement).fontSize);
export const textFont = (n: number, weight = 400) => `${weight} ${remPixels(n)}px ${css('--font-text')}`;
