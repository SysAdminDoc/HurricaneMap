// The season HURDAT2 doesn't hold yet: what NHC has published about it so far,
// and the rules that keep it out of the record.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

globalThis.window = {};
globalThis.document = { documentElement: { lang: 'en' }, dispatchEvent() {}, addEventListener() {} };
const { isProvisional, provisionalEvents } = await import('../src/provisional.js');
const { parseBestTrack } = await import('./build-provisional-season.mjs');

const readJson = async path => JSON.parse(await readFile(new URL(`../${path}`, import.meta.url), 'utf8'));
const [data, storms, landfalls, stats] = await Promise.all(
  ['data/provisional-season.json', 'data/storms.json', 'data/landfalls.json', 'data/stats.json'].map(readJson),
);
const lastYear = stats.year_range[1];
const everything = {
  yearMin: stats.year_range[0], yearMax: lastYear, state: '', retiredOnly: false, categories: new Set(['ts', '1', '2', '3', '4', '5']),
};
const show = (filters = {}) => provisionalEvents(data, { ...everything, ...filters }, lastYear)
  .map(event => `${event.name} ${event.state} ${event.storm.landfalls.length ? 'landfall' : event.kind}`);

// Nothing provisional may also be in the record.
const recorded = new Set([...storms.map(storm => storm.id), ...landfalls.map(landfall => landfall.storm_id)]);
assert.deepEqual(data.storms.filter(storm => recorded.has(storm.id)), []);
for (const storm of data.storms) {
  assert.match(storm.source.url, /^https:\/\/www\.nhc\.noaa\.gov\//, `${storm.name} source`);
}

assert.deepEqual(show(), [
  'Arthur Texas straddled',
  'Bertha Louisiana landfall',
  'Bertha Louisiana landfall',
  'Edouard Louisiana landfall',
  'Isaias Florida landfall',
  'Lala Hawaii passed',
  'Lowell Hawaii passed',
  'Nolo Hawaii passed',
]);
// The reader's filters apply, and a range that stops short of the newest season leaves it out.
assert.deepEqual(show({ state: 'Florida' }), ['Isaias Florida landfall']);
assert.deepEqual(show({ categories: new Set(['1']) }), ['Lala Hawaii passed']);
assert.deepEqual(show({ retiredOnly: true }), []);
assert.deepEqual(show({ yearMax: lastYear - 1 }), []);

// The day HURDAT2 covers the season, there is nothing provisional about it.
assert.equal(isProvisional(data, data.season - 1), true);
assert.equal(isProvisional(data, data.season), false);
assert.equal(isProvisional(null, lastYear), false);

// A fix repeats once per wind radius, and a depression has no radii at all.
assert.deepEqual(parseBestTrack([
  'AL, 09, 2026101000,   , BEST,   0, 298N,  868W,  90,  969, HU,  34, NEQ,',
  'AL, 09, 2026101000,   , BEST,   0, 298N,  868W,  90,  969, HU,  50, NEQ,',
  'AL, 09, 2026101006,   , BEST,   0, 311N,  862W,  60,    0, TS,',
].join('\r\n')), [['2026-10-10T00:00Z', 29.8, -86.8, 90, 969], ['2026-10-10T06:00Z', 31.1, -86.2, 60, null]]);

console.log(`provisional season ok (${data.season}, ${data.storms.length} storms)`);
