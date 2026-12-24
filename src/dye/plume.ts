/** The drawing: every path is a drop of dye; the field is their sum, printed as a graded dot screen. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export type Series = [number[], number[]];
export interface Box {
  l: number;
  r: number;
  t: number;
  b: number;
}

export interface PlumeOptions {
  paths: Series[];
  /** Shares that add up to 1. Without them every path counts the same. */
  weights?: number[];
  step: number;
  /** The hour shown, and for how many hours older drops stay visible. */
  t: number;
  trail: number;
  dt?: number;
  /** A drop's radius in km at the start, and how much it grows per hour. */
  r0: number;
  r1: number;
  /** Strength for a set of 20 paths. Strength is per kilometer, so a color means the same on every screen. */
  gain: number;
  soft?: number;
  decay?: number;
  /** Size of a printed square in pixels. */
  cell: number;
  /** Pixels per kilometer, and where the start lies. */
  scale: number;
  x0: number;
  y0: number;
  ink: string;
  tones: string[];
  line?: number;
  lineW?: number;
  lineTop?: number;
  lineEnd?: number;
  turn?: number;
  /** Words that sit on the water: the dye thins out around them. */
  clear?: Box[];
  track?: Series | null;
  trackStep?: number;
  trackEnd?: number;
  trackT?: number;
  trackW?: number;
  trackInk?: string;
  trackCase?: string;
  /** Drawn on the water before the dye: the coast. */
  under?: (g: CanvasRenderingContext2D) => void;
}

export const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const tones = (ground: '' | 'deep' | 'tile' = '') =>
  ['--dye-thin', '--dye-spread', '--dye-dense'].map((n) => css(ground ? `${n}-${ground}` : n));

export function lerpAt(values: number[], step: number, hour: number): number {
  const i = hour / step;
  const a = Math.floor(i);
  if (a >= values.length - 1) return values[values.length - 1]!;
  return values[a]! + (values[a + 1]! - values[a]!) * (i - a);
}

export function plume(canvas: HTMLCanvasElement, o: PlumeOptions): { x: number; y: number } | null {
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  const g = canvas.getContext('2d');
  if (!W || !H || !g) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  o.under?.(g);

  const c = o.cell;
  const gw = Math.ceil(W / c);
  const gh = Math.ceil(H / c);
  const field = new Float32Array(gw * gh);
  const S = o.scale;
  const each = 20 / Math.max(1, o.paths.length);
  o.paths.forEach((q, n) => {
    const part = o.gain * (o.weights ? o.weights[n]! * 20 : each);
    if (part <= 0) return;
    for (let u = Math.max(0, o.t - o.trail); u <= o.t; u += o.dt ?? 1) {
      const x = (o.x0 + lerpAt(q[0], o.step, u) * S) / c;
      const y = (o.y0 + lerpAt(q[1], o.step, u) * S) / c;
      const rk = o.r0 + o.r1 * u;
      const r = Math.max(1.6, (rk * S) / c);
      const w = ((1 - (o.t - u) / (o.trail + 1)) ** (o.decay ?? 1.6) * part) / (1 + rk * (o.soft ?? 0.75));
      const xa = Math.max(0, Math.floor(x - r));
      const xb = Math.min(gw - 1, Math.ceil(x + r));
      const ya = Math.max(0, Math.floor(y - r));
      const yb = Math.min(gh - 1, Math.ceil(y + r));
      for (let j = ya; j <= yb; j++)
        for (let i = xa; i <= xb; i++) {
          const dd = ((i - x) * (i - x) + (j - y) * (j - y)) / (r * r);
          if (dd < 1) field[j * gw + i]! += w * (1 - dd) * (1 - dd);
        }
    }
  });

  const layers = [new Path2D(), new Path2D(), new Path2D()];
  const hush = W < 760 ? 26 : 90; // how far from words the dye thins out
  for (let j = 0; j < gh; j++)
    for (let i = 0; i < gw; i++) {
      let v = field[j * gw + i]!;
      if (v < 0.02) continue;
      v = 1 - Math.exp(-v);
      for (const b of o.clear ?? []) {
        const ex = Math.max(b.l - i * c, i * c - b.r, 0);
        const ey = Math.max(b.t - j * c, j * c - b.b, 0);
        const e = Math.sqrt(ex * ex + ey * ey);
        if (e < hush) v *= (e / hush) ** 1.5;
      }
      const threshold = (BAYER[(j % 4) * 4 + (i % 4)]! + 0.5) / 16;
      if (v * 1.12 < threshold * 0.92) continue;
      const z = c * (0.5 + 0.5 * Math.min(1, v * 1.15));
      layers[v > 0.74 ? 2 : v > 0.42 ? 1 : 0]!.rect(i * c + (c - z) / 2, j * c + (c - z) / 2, z, z);
    }
  layers.forEach((p, n) => {
    g.fillStyle = o.tones[n]!;
    g.fill(p);
  });

  if (o.line) {
    // the line to cross: square to the drift, turned with the view
    const turn = o.turn ?? 0;
    const at = (y: number) => o.x0 + (o.line! * S) / Math.cos(turn) + (y - o.y0) * Math.tan(turn);
    const [top, end] = [o.lineTop ?? 0, H - (o.lineEnd ?? 0)];
    g.strokeStyle = o.ink;
    g.lineWidth = o.lineW ?? 2;
    g.beginPath();
    g.moveTo(at(top), top);
    g.lineTo(at(end), end);
    g.stroke();
  }
  if (!o.track) return null;

  const [xs, ys] = o.track;
  const step = o.trackStep ?? 1;
  const end = Math.min(o.trackT ?? o.t, o.trackEnd ?? 72, (xs.length - 1) * step);
  const at = (h: number): [number, number] => [o.x0 + lerpAt(xs, step, h) * S, o.y0 + lerpAt(ys, step, h) * S];
  g.lineJoin = g.lineCap = 'round';
  g.beginPath();
  g.moveTo(...at(0));
  for (let s = step; s <= end; s += step) g.lineTo(...at(s));
  const [x, y] = at(end);
  g.lineTo(x, y);
  const width = o.trackW ?? 3;
  if (o.trackCase) {
    g.strokeStyle = o.trackCase; // readable on the dye and on the water
    g.lineWidth = width + 5;
    g.stroke();
  }
  g.strokeStyle = o.trackInk ?? o.ink;
  g.lineWidth = width;
  g.stroke();
  g.beginPath();
  g.arc(x, y, width * 2.2, 0, 7);
  if (o.trackCase) {
    g.strokeStyle = o.trackCase;
    g.lineWidth = 5;
    g.stroke();
  }
  g.fillStyle = o.trackInk ?? o.ink;
  g.fill();
  return { x, y };
}
