import { KM_PER_DEGREE, wrap } from '../../shared/geo';
import type { Answer, Place, Sighting } from '../../shared/types';
import type { Square } from '../lib/land';
import { textFont } from '../parts/Pictures';
import { clearings } from './draw';
import { css, plume, type Series, tones } from './plume';

const RAD = Math.PI / 180;

export interface Sea {
  seen: Sighting;
  seenLabel: string;
  place: Place;
  answer: Answer | null;
  coast: Square[];
}

/** The answer's paths as dye on the real map: north is up, land and towns are where they are. */
export function sea(host: HTMLElement, o: Sea): ((hour: number) => void) | null {
  const canvas = host.querySelector('canvas')!;
  const label = host.querySelector<HTMLElement>('.linelabel')!;
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (!W || !H) return null;
  const phone = innerWidth <= 960;
  const k = Math.cos(o.seen.lat * RAD) * KM_PER_DEGREE;
  // km east and south of the sighting: the canvas' own directions
  const at = (lat: number, lon: number) => [wrap(lon - o.seen.lon) * k, (o.seen.lat - lat) * KM_PER_DEGREE] as const;
  const [px, py] = at(o.place.lat, o.place.lon);
  const away = Math.hypot(px, py) || 1;
  const [ux, uy] = [px / away, py / away];
  const far = Math.min(away, 40); // beyond 40 km the line is the one 40 km out
  const reach = Math.max(far, 12);
  const scale =
    Math.min((W * (phone ? 0.52 : 0.5)) / Math.max(Math.abs(ux), 0.05), (H * 0.5) / Math.max(Math.abs(uy), 0.05), Math.min(W, H) * 1.05) / reach;
  const x0 = W / 2 - (ux * far * scale) / 2 + (phone ? 0 : W * 0.03);
  const y0 = H * 0.46 - (uy * far * scale) / 2;
  const [lx, ly] = [x0 + ux * far * scale, y0 + uy * far * scale];
  const [top, bottom] = phone ? [0, H - 78] : [66, H - 104];
  const spin = ([a, c]: Series): Series => [a.map((v, i) => v * ux - c[i]! * uy), a.map((v, i) => v * uy + c[i]! * ux)];
  const paths = (o.answer?.paths?.along ?? []).map((a, i) => spin([a, o.answer!.paths!.across[i]!]));
  const [ink, land, water] = [css('--color-text'), css('--color-land'), css('--color-bg')];

  // The name of the place sits where its line meets the top of the water, or the left side when the line lies flat. When
  // that spot is taken or out of the picture, it goes behind the place, before it, or along the line: wherever it is
  // clear of the line, the legend and both marks.
  const edge = phone ? 12 : 40;
  const [wide, high] = [label.offsetWidth, label.offsetHeight];
  const legend = host.querySelector<HTMLElement>('.key');
  legend?.classList.toggle('left', ux * uy < -0.1); // the object or the place is at the top right then
  const nameTop = phone ? 14 : 76;
  const spots = [
    Math.abs(ux) > 0.35 ? [lx + ((ly - nameTop) * uy) / ux + 12, nameTop] : [edge, ly + ((lx - edge) * ux) / uy - 30],
    ...[0, 1, -1, 2, -2].flatMap((along) =>
      [1, -1].map((side) => {
        const off = side * ((Math.abs(ux) * wide + Math.abs(uy) * high) / 2 + 12);
        const on = along * ((Math.abs(uy) * wide + Math.abs(ux) * high) / 2 + 16);
        return [lx + ux * off - uy * on - wide / 2, ly + uy * off + ux * on - high / 2];
      }),
    ),
  ] as [number, number][];
  const isFree = ([x, y]: [number, number]) => {
    const near = (mx: number, my: number, r: number) => mx > x - r && mx < x + wide + r && my > y - r && my < y + high + r;
    const sides = [x, x + wide].flatMap((cx) => [y, y + high].map((cy) => (cx - lx) * ux + (cy - ly) * uy > 0));
    const onLegend =
      legend && x + wide > legend.offsetLeft - 8 && x < legend.offsetLeft + legend.offsetWidth + 8 && y + high > legend.offsetTop && y < legend.offsetTop + legend.offsetHeight;
    const inside = x >= 12 && x + wide <= W - 12 && y >= top + 8 && y + high <= bottom - 8;
    return inside && !onLegend && new Set(sides).size === 1 && !near(x0 + px * scale, y0 + py * scale, 12) && !near(x0, y0, 16);
  };
  const [nameX, nameY] = spots.find(isFree) ?? spots[1]!;
  label.style.left = `${Math.max(12, Math.min(nameX, W - wide - 12))}px`;
  label.style.top = `${Math.max(top + 8, Math.min(nameY, bottom - high - 8))}px`;

  const words = [...host.querySelectorAll('[data-clear]'), ...document.querySelectorAll('.bar')];
  const say = (g: CanvasRenderingContext2D, text: string, x: number, y: number, weight = 400) => {
    g.font = textFont(0.875, weight);
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.strokeStyle = water;
    g.strokeText(text, x, y);
    g.fillStyle = ink;
    g.fillText(text, x, y);
  };
  const drawCoast = (g: CanvasRenderingContext2D) => {
    const trace = (line: number[]) => {
      for (let i = 0; i < line.length; i += 2) {
        const [x, y] = at(line[i + 1]! / 1000, line[i]! / 1000);
        g[i ? 'lineTo' : 'moveTo'](x0 + x * scale, y0 + y * scale);
      }
    };
    g.beginPath();
    for (const s of o.coast) for (const polygon of s.land) for (const ring of polygon) trace(ring);
    g.fillStyle = land;
    g.fill('evenodd');
    g.beginPath();
    for (const s of o.coast) for (const line of s.coast) trace(line);
    g.strokeStyle = ink;
    g.lineWidth = 1.5;
    g.stroke();
  };
  const drawTowns = (g: CanvasRenderingContext2D) => {
    const taken: number[][] = [];
    for (const [name, lat, lon] of o.coast.flatMap((s) => s.towns).sort((a, b) => a[3] - b[3])) {
      const [x, y] = at(lat, lon).map((v, i) => (i ? y0 : x0) + v * scale) as [number, number];
      const underName = x > nameX - 100 && x < nameX + wide + 10 && y > nameY - 12 && y < nameY + high + 12;
      if (underName || x < 10 || x > W - 90 || y < top + 20 || y > bottom - 10 || taken.some((q) => Math.hypot(q[0]! - x, q[1]! - y) < 60)) continue;
      taken.push([x, y]);
      g.beginPath();
      g.arc(x, y, 3.5, 0, 7);
      g.fillStyle = ink;
      g.fill();
      say(g, name, x + 9, y + 5);
    }
  };

  return (hour) => {
    plume(canvas, {
      paths,
      weights: o.answer?.paths?.weights,
      step: o.answer?.paths?.step ?? 3,
      t: hour,
      trail: 46,
      dt: 1.5,
      r0: 1,
      r1: 0.1,
      gain: 0.36,
      soft: 0.5,
      decay: 0.9,
      cell: phone ? 4 : W > 1500 ? 8 : 6,
      scale,
      x0,
      y0,
      ink,
      tones: tones(),
      clear: clearings(canvas, words),
      under: drawCoast,
    });
    const g = canvas.getContext('2d')!;
    drawTowns(g);
    g.save();
    g.beginPath();
    g.rect(0, top, W, bottom - top);
    g.clip();
    const long = W + H;
    g.strokeStyle = ink;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(lx - uy * long, ly + ux * long);
    g.lineTo(lx + uy * long, ly - ux * long);
    g.stroke();
    g.restore();
    // the place itself
    const [qx, qy] = [x0 + px * scale, y0 + py * scale];
    g.fillStyle = water;
    g.strokeStyle = ink;
    g.lineWidth = 3;
    g.beginPath();
    g.rect(qx - 6, qy - 6, 12, 12);
    g.fill();
    g.stroke();
    // where it was seen
    g.beginPath();
    g.arc(x0, y0, 9, 0, 7);
    g.fillStyle = css('--track');
    g.fill();
    g.strokeStyle = css('--track-case');
    g.lineWidth = 3;
    g.stroke();
    const [bx, by] = [phone ? 16 : 40, H - (phone ? 92 : 124)];
    const onBar = x0 - 34 < bx + Math.max(10 * scale, 40) + 8 && y0 + 36 > by - 28;
    say(g, o.seenLabel, Math.min(x0 - 34, W - 90), onBar ? y0 - 18 : y0 + 36, 600);
    if (paths.length) {
      g.strokeStyle = ink;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(bx, by);
      g.lineTo(bx + 10 * scale, by);
      g.stroke();
      say(g, '10 km', bx, by - 9);
    }
  };
}
