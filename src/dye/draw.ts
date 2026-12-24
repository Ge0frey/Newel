import { crossed, type Drift } from '../lib/drift';
import { type Box, css, lerpAt, plume, type Series, tones } from './plume';

/** A whole promise in one small picture. */
export function drawTile(canvas: HTMLCanvasElement, d: Drift, ground: '' | 'deep' | 'tile', cell: number, trackW: number) {
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (!W || !H) return;
  const scale = (Math.min(W, H * 1.2) * 0.62) / d.km;
  const last = d.track ? d.track[0].length - 1 : 72;
  const end = crossed(d) ? Math.min(d.crossed!, 72) : last;
  const middle = d.track ? Math.max(-9, Math.min(9, lerpAt(d.track[1], 1, end) / 2)) * scale : 0;
  plume(canvas, {
    paths: d.paths,
    weights: d.weights,
    step: d.step,
    t: d.promised === null || d.state === 'never' ? 72 : Math.min(72, Math.max(d.promised, 12)),
    trail: 72,
    dt: 1.5,
    r0: 1.5,
    r1: 0.13,
    gain: 0.27,
    soft: 0.14,
    decay: 0.9,
    cell,
    scale,
    x0: (W - d.km * scale) * 0.42,
    y0: H * 0.5 - middle,
    line: d.km,
    lineW: trackW > 2 ? 2 : 1,
    ink: css(ground === 'deep' ? '--color-on-deep' : ground === 'tile' ? '--color-on-surface' : '--color-text'),
    tones: tones(ground),
    track: d.track,
    trackEnd: end,
    trackT: end,
    trackW,
    trackInk: css('--track'),
    trackCase: css('--track-case'),
  });
}

/** One moment of one promise, for the four pictures that explain it and for the miners' samples. */
export function drawStill(canvas: HTMLCanvasElement, d: Drift, hour: number, light = false) {
  const W = canvas.clientWidth;
  plume(canvas, {
    paths: d.paths,
    weights: d.weights,
    step: d.step,
    t: hour,
    trail: 46,
    dt: 1.25,
    r0: 1.1,
    r1: light ? 0.1 : 0.13,
    gain: light ? 0.3 : 0.36,
    soft: 0.36,
    decay: 0.9,
    cell: 4,
    scale: (W * 0.6) / d.km,
    x0: W * 0.16,
    y0: canvas.clientHeight * 0.34,
    line: d.km,
    ink: css('--color-text'),
    tones: tones(),
    track: d.track,
    trackEnd: d.crossed ?? 72,
    trackW: 3,
    trackInk: css('--track'),
    trackCase: css('--track-case'),
  });
}

/** Forecasts that ran too far apart to give a time. */
export function drawApart(canvas: HTMLCanvasElement, d: Drift, clear: Box[]) {
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const xs = d.paths.flatMap((q) => q[0]);
  const ys = d.paths.flatMap((q) => q[1]);
  const low = Math.min(...xs);
  const scale = (W * 0.86) / (Math.max(...xs) - low);
  plume(canvas, {
    paths: d.paths,
    weights: d.weights,
    step: d.step,
    t: 72,
    trail: 200,
    dt: 0.5,
    r0: 14 / scale,
    r1: 1.15 / scale,
    gain: 0.055 * Math.min(1, W / 1300),
    soft: 0.027 * scale,
    decay: 0.2,
    cell: W < 760 ? 4 : 6,
    scale,
    x0: W * 0.07 - low * scale,
    y0: H * 0.4 - ((Math.min(...ys) + Math.max(...ys)) / 2) * scale,
    ink: css('--color-on-deep'),
    tones: tones('deep'),
    clear,
  });
}

/** Where words sit on a canvas, so the dye can thin out around them. */
export function clearings(canvas: HTMLElement, words: Iterable<Element>): Box[] {
  const box = canvas.getBoundingClientRect();
  return [...words]
    .filter((e) => e.getClientRects().length)
    .map((e) => {
      const r = e.getBoundingClientRect();
      return {
        l: r.left - box.left,
        r: r.right - box.left - (innerWidth <= 960 ? 6 : 40),
        t: r.top - box.top < 8 ? -99 : r.top - box.top + 24,
        b: r.bottom - box.top,
      };
    })
    .filter((c) => c.b > 0 && c.t < box.height);
}

export interface StageOptions {
  kind: 'tile' | 'replay';
  /** Hours after which the track ends, for a buoy that is still drifting or stopped reporting. */
  stop?: number;
  /** Only the line and the words, while the rest is loading. */
  bare?: boolean;
}

/** The whole sea for one buoy, at any hour. The view is turned so that the drift runs across the screen. */
export function stage(host: HTMLElement, d: Drift, o: StageOptions): ((hour: number) => void) | null {
  const canvas = host.querySelector('canvas')!;
  const stamp = host.querySelector<HTMLElement>('.stamp');
  const label = host.querySelector<HTMLElement>('.linelabel');
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (!W || !H) return null;
  const last = d.track ? d.track[0].length - 1 : 72;
  const until = crossed(d) ? d.crossed! : last;
  const ahead = crossed(d) ? d.km : Math.max(d.km * 0.5, d.track ? lerpAt(d.track[0], 1, until) : d.km);
  const turn = d.track ? Math.max(-0.75, Math.min(0.75, Math.atan2(lerpAt(d.track[1], 1, until), ahead))) : 0;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const rotate = ([x, y]: Series): Series => [x.map((v, i) => v * cos + y[i]! * sin), x.map((v, i) => y[i]! * cos - v * sin)];
  const paths = d.paths.map(rotate);
  const track = d.track && rotate(d.track);
  const wide = d.state === 'silent' ? Math.max(...d.paths.map((q) => Math.abs(q[0].at(-1)!))) : 0;
  const far = d.km / cos;
  const narrow = W < 760;
  const phone = innerWidth <= 960;
  const tile = o.kind === 'tile';
  const scale = Math.min(W * (narrow ? 0.64 : 0.6), H * 1.25) / Math.max(far, wide * 0.95);
  const x0 = narrow ? W * 0.14 : wide ? W * 0.16 : (W - far * scale) * 0.5;
  const y0 = H * (phone ? 0.42 : 0.46);
  let lineTop = tile || phone ? 0 : 66;
  if (label) {
    const put = (y: number) => {
      const x = x0 + far * scale + (y - y0) * Math.tan(turn);
      const right = x + (phone ? 14 : 24);
      const left = Math.min(x, x + label.offsetHeight * Math.tan(turn)) - label.offsetWidth - 10; // for a line at the edge
      const beside = right + label.offsetWidth <= W - 10 ? right : left;
      label.style.left = `${Math.max(phone ? 12 : 40, tile && !phone && W < 620 ? left : beside)}px`;
      label.style.top = `${y}px`;
    };
    put(tile || phone ? 12 : 74);
    const key = host.querySelector('.key')?.getBoundingClientRect();
    const own = label.getBoundingClientRect();
    if (key) {
      const box = host.getBoundingClientRect();
      const lineAt = [key.top, key.bottom].map((y) => box.left + x0 + far * scale + (y - box.top - y0) * Math.tan(turn));
      if (Math.min(...lineAt) < key.right + 8 && Math.max(...lineAt) > key.left - 8) lineTop = key.bottom - box.top + 8; // not through its words
    }
    if (key && own.left < key.right + 8 && own.right > key.left - 8 && own.top < key.bottom && own.bottom > key.top)
      put(key.bottom - host.getBoundingClientRect().top + 8); // under the legend
  }
  const colors = { ink: css('--color-text'), tones: tones(), trackInk: css('--track'), trackCase: css('--track-case') };
  const words = [...host.querySelectorAll('[data-clear]'), ...(tile ? [] : document.querySelectorAll('.bar'))];
  return (hour) => {
    const at = plume(canvas, {
      ...colors,
      paths: o.bare ? [] : paths,
      weights: d.weights,
      step: d.step,
      t: hour,
      trail: wide ? 72 : 46,
      dt: wide ? 0.6 : 1.25,
      r0: wide ? 9 / scale : 1.1,
      r1: wide ? 0.5 / scale : 0.13,
      gain: wide ? 0.16 : 0.36,
      soft: wide ? 0.027 * scale : 0.75,
      decay: 0.9,
      cell: narrow ? 4 : W > 2000 ? 8 : 6,
      scale,
      x0,
      y0,
      line: d.km,
      turn,
      lineTop,
      lineEnd: tile ? 62 : phone ? 66 : 92,
      clear: clearings(canvas, words),
      track: o.bare ? null : track,
      trackEnd: o.stop ?? until,
      trackW: W > 2000 ? 6 : 4,
    });
    if (stamp && at) {
      const room = at.x + 18 + stamp.offsetWidth < W - 16;
      stamp.style.left = `${room ? at.x + 18 : Math.max(16, at.x - stamp.offsetWidth + 6)}px`;
      stamp.style.top = `${room ? at.y - 44 : at.y + 24}px`;
    }
  };
}
