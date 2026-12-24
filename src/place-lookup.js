// ZIP code and town lookup for nearby search. The list is a bundled Census
// file searched on the device, so nothing typed is sent anywhere.

import { fetchWithTimeout } from './network.js';

// States with recorded U.S. hurricane landfalls list first when a town name
// exists in several states (Miami, Florida before Miami, Arizona).
const LANDFALL_STATES = new Set([
  'TX', 'LA', 'MS', 'AL', 'FL', 'GA', 'SC', 'NC', 'VA', 'MD', 'DE', 'PA', 'NJ', 'NY',
  'CT', 'RI', 'MA', 'NH', 'ME', 'HI', 'PR',
]);
const MAX_MATCHES = 8;

let loading = null;

/** Strip accents, case and punctuation so "St. Augustine" finds "st augustine". */
export function normalizePlaceName(text) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[.']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Turn the compact file into lookup tables. */
export function indexPlaces(data) {
  const scale = data.coordinate_scale;
  const zips = new Map();
  for (let i = 0; i < data.zips.length; i += 3) {
    zips.set(String(data.zips[i]).padStart(5, '0'), { lat: data.zips[i + 1] / scale, lon: data.zips[i + 2] / scale });
  }
  const places = data.places.map(([name, state, lat, lon]) => ({
    name, state: data.states[state], key: normalizePlaceName(name), lat: lat / scale, lon: lon / scale,
  }));
  return { zips, places, states: new Set(data.states) };
}

/** Load the place list once, when nearby search first opens. */
export function loadPlaces() {
  loading ||= fetchWithTimeout('data/places.json')
    .then(response => {
      if (!response.ok) throw new Error(`places.json ${response.status}`);
      return response.json();
    })
    .then(indexPlaces)
    .catch(error => {
      loading = null;
      throw error;
    });
  return loading;
}

/**
 * Places matching what was typed: a five-digit ZIP code, or a town name with
 * an optional state ("Galveston, TX" or "galveston tx"). Exact names first.
 */
export function findPlaces(query, index) {
  const text = String(query).trim();
  const zip = text.match(/^(\d{5})(?:-\d{4})?$/);
  if (zip) {
    const point = index.zips.get(zip[1]);
    return point ? [{ label: zip[1], ...point }] : [];
  }
  let words = normalizePlaceName(text).split(' ').filter(Boolean);
  let state = null;
  const last = words.at(-1)?.toUpperCase();
  if (words.length > 1 && index.states.has(last)) {
    state = last;
    words = words.slice(0, -1);
  }
  const key = words.join(' ');
  if (key.length < 2) return [];
  const rank = place => (place.key === key ? 0 : 2) + (LANDFALL_STATES.has(place.state) ? 0 : 1);
  return index.places
    .filter(place => (!state || place.state === state) && place.key.startsWith(key))
    .sort((a, b) => rank(a) - rank(b) || a.key.length - b.key.length || a.state.localeCompare(b.state))
    .slice(0, MAX_MATCHES)
    .map(place => ({ label: `${place.name}, ${place.state}`, lat: place.lat, lon: place.lon }));
}
