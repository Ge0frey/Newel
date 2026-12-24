import { type CSSProperties, useEffect, useId, useRef, useState } from 'react';
import { type StageOptions, stage } from '../dye/draw';
import { crossed, type Drift } from '../lib/drift';
import { span, stamp } from '../lib/format';
import { runHours, still, useDrawing } from '../lib/hooks';
import { Legend } from './Pictures';

interface Props extends StageOptions {
  drift: Drift;
  legend: string;
  text: string;
  /** The last hour of the scrubber. */
  hours: number;
  /** Play once when the page opens. */
  opens?: boolean;
  /** Mark the crossing under the rail. */
  crossing?: boolean;
}

export const endOf = (d: Drift, stop?: number) => stop ?? (crossed(d) ? d.crossed! : d.track ? d.track[0].length - 1 : 72);

/** The whole sea for one buoy, with its hours. Scrubbing and playing are the same act: they change the hour. */
export function Stage({ drift, legend, text, hours, opens = false, crossing = false, kind, stop, bare }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLOutputElement>(null);
  const draw = useRef<((hour: number) => void) | null>(null);
  const hour = useRef(0);
  const halt = useRef(() => {});
  const [playing, setPlaying] = useState(false);
  const id = useId();
  const end = endOf(drift, stop);
  const kept = drift.state === 'kept' && !stop && !bare;

  const show = (h: number) => {
    hour.current = h;
    draw.current?.(h);
    host.current?.classList.toggle('is-kept', kept && h >= drift.crossed! - 0.01);
    if (output.current) output.current.textContent = `${stamp(drift.start, Math.min(h, 72))} UTC`;
    if (range.current && document.activeElement !== range.current) range.current.value = String(h);
  };
  const pause = () => {
    halt.current();
    setPlaying(false);
  };
  const play = () => {
    const from = hour.current >= end - 0.05 ? 0 : hour.current;
    halt.current();
    setPlaying(true);
    halt.current = runHours(from, end, Math.max(400, (3200 * (end - from)) / end), show, () => setPlaying(false));
  };

  useDrawing(
    host,
    () => {
      draw.current = stage(host.current!, drift, { kind, stop, bare });
      show(hour.current);
    },
    [drift, kind, stop, bare],
  );
  useEffect(() => {
    // a buoy without a track opens at the promised hour: later, its dye may have left the picture
    show(drift.track || drift.promised === null ? end : Math.min(drift.promised, 72));
    if (opens && !still() && scrollY < 40) play();
    return () => halt.current();
  }, [drift, stop, bare]);

  const at = (h: number) => ({ '--at': `${(h / hours) * 100}%` }) as CSSProperties;
  return (
    <div className="stage water" ref={host}>
      <canvas role="img" aria-label={text} />
      {drift.spare !== null && (
        <p className="stamp spare">
          <b>KEPT</b> {span(drift.spare)} to spare
        </p>
      )}
      <Legend title={legend} track={drift.track !== null} />
      <p className="linelabel" data-clear="">
        The line<span>, {drift.km} km out</span>
      </p>
      <div className="scrub" data-clear="">
        <button type="button" className="btn quiet play" onClick={playing ? pause : play}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <div className="range">
          <label className="vh" htmlFor={id}>
            Hours since the forecast was made
          </label>
          <input
            id={id}
            ref={range}
            type="range"
            min={0}
            max={hours}
            step="any"
            defaultValue={end}
            onInput={(e) => {
              pause();
              show(Number(e.currentTarget.value));
            }}
          />
          {drift.promised !== null && (
            <span className="tick over" style={at(drift.promised)}>
              <span>promised</span>
            </span>
          )}
          {crossing && crossed(drift) && !stop && !bare && (
            <span className={`tick under${drift.crossed! >= (drift.promised ?? 0) ? ' after' : ''}`} style={at(drift.crossed!)}>
              <span>crossed</span>
            </span>
          )}
        </div>
        <output ref={output} htmlFor={id} />
      </div>
    </div>
  );
}
