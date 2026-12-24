import saved from '../../shared/example.json';

/** The example incident. The object is invented; the sea and its currents are real. */
export const EXAMPLE = {
  seen: { lat: saved.sightings[0]!.lat, lon: saved.sightings[0]!.lon },
  place: saved.place,
};
