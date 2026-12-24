// The nearby search box finds a ZIP code or town in the bundled Census list.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findPlaces, indexPlaces } from '../src/place-lookup.js';

const index = indexPlaces(JSON.parse(await readFile(new URL('../data/places.json', import.meta.url), 'utf8')));

// Miami Beach's ZIP code sits at its Census internal point, 25.78 N 80.15 W.
assert.deepEqual(findPlaces('33139', index), [{ label: '33139', lat: 25.78, lon: -80.15 }]);
assert.deepEqual(findPlaces('00601', index).map(place => place.label), ['00601'], 'ZIP codes keep their leading zero');
assert.deepEqual(findPlaces('99999', index), []);

// A state narrows the match, and a name in several states puts landfall states first.
assert.deepEqual(findPlaces('Galveston, TX', index).map(place => place.label), ['Galveston, TX']);
assert.equal(findPlaces('miami', index)[0].label, 'Miami, FL');
assert.equal(findPlaces('St. Augustine fl', index)[0].label, 'St. Augustine, FL');
assert.ok(findPlaces('Lake Charles', index).some(place => place.label === 'Lake Charles, LA'));
assert.deepEqual(findPlaces('zzqx', index), []);

console.log(`place lookup ok (${index.zips.size} ZIP codes, ${index.places.length} places)`);
