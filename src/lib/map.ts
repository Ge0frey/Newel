import 'maplibre-gl/dist/maplibre-gl.css';
import type { Feature, FeatureCollection, Position } from 'geojson';
import { type GeoJSONSource, LngLatBounds, Map as Chart, Marker, setWorkerUrl } from 'maplibre-gl';
import worker from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { bearing, toDegrees, toKm } from '../../shared/geo';
import type { Point } from '../../shared/types';
import { css } from '../dye/plume';
import type { Marks } from '../screens/Mark';
import { squareAt } from './land';

setWorkerUrl(worker);

const DETAIL = 5; // from this zoom on, the fine coast replaces the coarse one
const HALF_LINE_KM = 34;
const collection = (features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });
const pairs = (flat: number[]): Position[] => Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i]! / 1000, flat[2 * i + 1]! / 1000]);
const closed = (flat: number[]) => [...pairs(flat), pairs(flat)[0]!];
const area = (rings: number[][]): Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings.map(closed) } });
const line = (points: Position[]): Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: points } });

function pin(kind: string, label = '', left = false): HTMLElement {
  const e = document.createElement('div');
  e.className = `pin ${kind}${left ? ' left' : ''}`;
  if (label) e.appendChild(document.createElement('span')).textContent = label;
  return e;
}

export async function openMap(container: HTMLElement, onTap: (p: Point) => void) {
  const world = (await (await fetch('/geo/world.json')).json()) as number[][][];
  const [land, ink] = [css('--color-land'), css('--color-text')];
  const none = collection([]);
  const chart = new Chart({
    container,
    center: [-59.3, 13.2],
    zoom: 5.6,
    minZoom: 1,
    maxZoom: 12,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: false,
    renderWorldCopies: true,
    style: {
      version: 8,
      sources: {
        world: { type: 'geojson', data: collection(world.map(area)) },
        land: { type: 'geojson', data: none },
        coast: { type: 'geojson', data: none },
        grid: { type: 'geojson', data: none },
        marks: { type: 'geojson', data: none },
      },
      layers: [
        { id: 'sea', type: 'background', paint: { 'background-color': css('--color-bg') } },
        { id: 'grid', type: 'line', source: 'grid', paint: { 'line-color': ink, 'line-opacity': 0.14, 'line-width': 1 } },
        { id: 'world', type: 'fill', source: 'world', maxzoom: DETAIL, paint: { 'fill-color': land, 'fill-outline-color': ink } },
        { id: 'land', type: 'fill', source: 'land', minzoom: DETAIL, paint: { 'fill-color': land, 'fill-antialias': false } },
        { id: 'coast', type: 'line', source: 'coast', minzoom: DETAIL, paint: { 'line-color': ink, 'line-width': 1.5 } },
        { id: 'way', type: 'line', source: 'marks', filter: ['==', 'kind', 'way'], layout: { 'line-cap': 'round' }, paint: { 'line-color': ink, 'line-width': 2, 'line-dasharray': [1, 3] } },
        { id: 'cross', type: 'line', source: 'marks', filter: ['==', 'kind', 'cross'], paint: { 'line-color': ink, 'line-width': 2.5 } },
      ],
    },
  });
  chart.touchZoomRotate.disableRotation();
  chart.on('click', (e) => onTap({ lat: e.lngLat.lat, lon: e.lngLat.wrap().lng }));

  const set = (name: string, features: Feature[]) => (chart.getSource(name) as GeoJSONSource | undefined)?.setData(collection(features));
  let towns: Marker[] = [];
  let shown = '';
  const refresh = async () => {
    const box = chart.getBounds();
    const [w, s, e, n] = [box.getWest(), Math.max(-89, box.getSouth()), box.getEast(), Math.min(89, box.getNorth())];
    const step = e - w > 60 ? 10 : e - w > 12 ? 5 : e - w > 3 ? 1 : 0.25;
    const grid: Feature[] = [];
    for (let x = Math.ceil(w / step) * step; x < e; x += step) grid.push(line([[x, s], [x, n]]));
    for (let y = Math.ceil(s / step) * step; y < n; y += step) grid.push(line([[w, y], [e, y]]));
    set('grid', grid);
    if (chart.getZoom() < DETAIL) return;
    const wanted: [number, number][] = [];
    for (let y = Math.floor(s / 10); y <= Math.floor(n / 10); y++) for (let x = Math.floor(w / 10); x <= Math.floor(e / 10); x++) wanted.push([y * 10 + 1, x * 10 + 1]);
    const key = wanted.join(' ');
    const squares = await Promise.all(wanted.slice(0, 16).map(([y, x]) => squareAt(y, x)));
    if (key !== shown) {
      shown = key;
      set('land', squares.flatMap((q) => q.land.map(area)));
      set('coast', squares.flatMap((q) => q.coast.map((c) => line(pairs(c)))));
    }
    towns.forEach((t) => t.remove());
    const at: { x: number; y: number }[] = [];
    towns = squares
      .flatMap((q) => q.towns)
      .sort((a, b) => a[3] - b[3])
      .filter(([, lat, lon]) => {
        const p = chart.project([lon, lat]);
        const fits = box.contains([lon, lat]) && at.length < 14 && !at.some((q) => Math.hypot((q.x - p.x) / 2, q.y - p.y) < 34);
        if (fits) at.push(p);
        return fits;
      })
      .map(([name, lat, lon]) => new Marker({ element: pin('town', name) }).setLngLat([lon, lat]).addTo(chart));
  };
  chart.on('moveend', () => void refresh().catch(console.error));

  let pins: Marker[] = [];
  const put = (p: Point, element: HTMLElement) => pins.push(new Marker({ element }).setLngLat([p.lon, p.lat]).addTo(chart));
  const show = ({ object, place, early, objectLabel, placeLabel }: Marks) => {
    pins.forEach((m) => m.remove());
    pins = [];
    const lines: Feature[] = [];
    const kind = (f: Feature, name: string) => ({ ...f, properties: { kind: name } });
    if (object && place) {
      const degrees = bearing(...toKm(place, object));
      const end = (side: number): Position => {
        const a = ((degrees + side) * Math.PI) / 180;
        const p = toDegrees(Math.cos(a) * HALF_LINE_KM, Math.sin(a) * HALF_LINE_KM, place);
        return [p.lon, p.lat];
      };
      lines.push(kind(line([[object.lon, object.lat], [place.lon, place.lat]]), 'way'), kind(line([end(-90), [place.lon, place.lat], end(90)]), 'cross'));
    }
    if (object && early) lines.push(kind(line([[early.lon, early.lat], [object.lon, object.lat]]), 'way'));
    set('marks', lines);
    const west = object && place && place.lon < object.lon;
    if (early) put(early, pin('early'));
    if (place) put(place, pin('place', placeLabel, west ?? false));
    if (object) put(object, pin('object', objectLabel, place ? !west : false));
  };

  await new Promise<void>((done, failed) => {
    chart.once('load', () => done());
    chart.once('error', (e) => failed(e.error));
  });
  await refresh();
  return {
    show,
    zoom: (by: number) => chart.zoomTo(chart.getZoom() + by),
    frame: (points: Point[]) => {
      if (!points.length) return;
      const box = new LngLatBounds();
      points.forEach((p) => box.extend([p.lon, p.lat]));
      const small = container.clientWidth < 600;
      chart.fitBounds(box, { padding: small ? 90 : Math.min(260, container.clientWidth / 4), maxZoom: 9.5, animate: false });
    },
    remove: () => chart.remove(),
  };
}
