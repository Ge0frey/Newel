import type { Boat } from '../../shared/types';

/** Invented boats around the example incident. They are labelled as samples wherever they appear. */
export const SAMPLE_BOATS: Boat[] = [
  { id: 'pelican', name: 'Pelican', base: 'Bridgetown', lat: 13.1, lon: -59.63, knots: 24, ready: 1, sample: true },
  { id: 'tropicbird', name: 'Tropicbird', base: 'Kingstown', lat: 13.15, lon: -61.23, knots: 18, ready: 2, sample: true },
  { id: 'noddy', name: 'Noddy', base: 'Castries', lat: 14.02, lon: -61.0, knots: 28, ready: 1, sample: true },
  { id: 'sandpiper', name: 'Sandpiper tug', base: 'Scarborough', lat: 11.18, lon: -60.74, knots: 10.5, ready: 3, sample: true },
];

const KEY = 'newel.boats';

/** Boats that the officer added stay in this browser, for the next incident. */
export function ownBoats(): Boat[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}
export function saveBoats(list: Boat[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // private windows can refuse storage: the boats then last until the page closes
  }
}
