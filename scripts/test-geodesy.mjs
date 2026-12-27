import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  destinationPointNmi,
  haversineKm,
  initialBearingDeg,
  pointToSegmentDistanceKm,
  segmentWithinCircle,
} from '../src/geodesy.js';
import { readFile as readSource } from 'node:fs/promises';
import {
  COASTAL_CITIES,
  closestApproach,
  computeCityReturnPeriods,
  computeEnsoLandfallRates,
  computeReturnPeriod,
  passThroughCircle,
} from '../src/metrics.js';
import { presentReturnPeriod } from '../src/metric-presenters.js';
import { decodeNearbyPasses } from '../src/data.js';

const vectors = JSON.parse(await readFile(
  new URL('../tests/fixtures/geodesy-reference.json', import.meta.url),
  'utf8',
));
const toleranceKm = 1e-6;
for (const vector of vectors.distance_vectors) {
  const actual = haversineKm(...vector.from, ...vector.to);
  assert(Math.abs(actual - vector.expected_km) <= toleranceKm, `${vector.name}: ${actual} km`);
}

// Long range is its own error class: an implementation can be exact across a
// basin and still run short across an ocean, which is what Tropycal disclosed
// at roughly 4.5% over 4000 km. These references were computed independently of
// this code, so they catch that rather than recording it.
const longBaselines = vectors.distance_vectors.filter(vector => vector.long_baseline);
assert(longBaselines.length >= 2, 'the reference set must keep at least two long-baseline vectors');
for (const vector of longBaselines) {
  const actual = haversineKm(...vector.from, ...vector.to);
  assert(
    vector.expected_km >= vectors.long_baseline_min_km,
    `${vector.name}: a long-baseline vector must span at least ${vectors.long_baseline_min_km} km, not ${vector.expected_km}`,
  );
  assert(
    Math.abs(actual - vector.expected_km) <= toleranceKm,
    `${vector.name}: ${actual} km against an independent ${vector.expected_km} km`,
  );
}
for (const vector of vectors.segment_vectors) {
  const actual = pointToSegmentDistanceKm(
    ...vector.point,
    [vector.start[1], vector.start[0]],
    [vector.end[1], vector.end[0]],
  );
  assert(Math.abs(actual - vector.expected_km) <= toleranceKm, `${vector.name}: ${actual} km`);
}
for (const vector of vectors.closest_approach_vectors) {
  const approach = closestApproach(vector.track, ...vector.target);
  assert(approach, `${vector.name}: expected a closest approach`);
  assert(Math.abs(approach.distance_km - vector.expected_km) <= toleranceKm, `${vector.name}: ${approach.distance_km} km`);
  assert.equal(approach.segment?.start_idx, 0, `${vector.name}: segment start`);
  assert.equal(approach.segment?.end_idx, 1, `${vector.name}: segment end`);
  assert(Math.abs(approach.segment.fraction - vector.expected_fraction) <= 1e-9, `${vector.name}: fraction`);
  assert(Math.abs(approach.track_point.lat - vector.expected_lat) <= 1e-9, `${vector.name}: projected latitude`);
  assert(Math.abs(approach.track_point.lon - vector.expected_lon) <= 1e-9, `${vector.name}: projected longitude`);
  assert(Math.abs(approach.track_point.wind - vector.expected_wind) <= 1e-9, `${vector.name}: interpolated wind`);
  assert.equal(approach.track_point.t, vector.expected_time, `${vector.name}: interpolated timestamp`);
  const nearestFixKm = Math.min(
    haversineKm(vector.track[0].lat, vector.track[0].lon, ...vector.target),
    haversineKm(vector.track[1].lat, vector.track[1].lon, ...vector.target),
  );
  assert(nearestFixKm > approach.distance_km + 10, `${vector.name}: nearest-fix regression guard`);
}
assert(Math.abs(initialBearingDeg(0, 0, 10, 0)) < 1e-9, 'north bearing');
assert(Math.abs(initialBearingDeg(0, 179.9, 0, -179.9) - 90) < 1e-9, 'antimeridian bearing');
const north = destinationPointNmi(20, -80, 0, 60);
assert(Math.abs(north[0] - 20.9993) < 0.01 && Math.abs(north[1] + 80) < 1e-9, 'nautical-mile destination');

const storms = JSON.parse(await readFile(new URL('../data/storms.json', import.meta.url), 'utf8'));
const catalogueChecks = [
  ['Miami, FL', 53],
  ['Cape Hatteras, NC', 81],
  ['New York, NY', 34],
];
for (const [cityName, expectedCount] of catalogueChecks) {
  const city = COASTAL_CITIES.find(candidate => candidate.name === cityName);
  assert(city, `${cityName}: city fixture`);
  const count = storms.filter(storm => {
    const approach = closestApproach(storm.track, city.lat, city.lon);
    return approach && approach.distance_mi <= 50;
  }).length;
  assert.equal(count, expectedCount, `${cityName}: true track count`);
}

const segmentOnlyStorms = [2000, 2005].map(year => ({
  year,
  track: [
    { t: `${year}-08-01T00:00:00Z`, lat: 0, lon: 0, wind: 120 },
    { t: `${year}-08-01T06:00:00Z`, lat: 0, lon: 1, wind: 120 },
  ],
}));
// What a count can and cannot say. The ranges came from scipy.stats.chi2.ppf and,
// separately, from bisecting the incomplete gamma series, which agree to six
// places: 2T/chi2(0.95, 2k + 2) to 2T/chi2(0.05, 2k) for k storms in T years.
for (const [count, low, high, chance30, shown] of [
  [1, 36.889755, 3411.752006, 0.15754, ['175', '37', '3,412', '16']],
  [3, 22.569996, 214.017158, 0.402072, ['58', '23', '214', '40']],
  [8, 12.123606, 43.960761, 0.746256, ['22', '12', '44', '75']],
  [21, 5.786952, 12.436021, 0.972676, ['8.3', '6', '12', '97']],
]) {
  const period = computeReturnPeriod(count, 175);
  assert.equal(period.years, 175 / count, `${count} storms: average`);
  assert(Math.abs(period.low - low) < 1e-5 && Math.abs(period.high - high) < 1e-4,
    `${count} storms in 175 years: ${period.low} to ${period.high}, not ${low} to ${high}`);
  assert(Math.abs(period.chance30 - chance30) < 1e-6, `${count} storms: chance in 30 years ${period.chance30}`);
  const { average, low: from, high: to, chance } = presentReturnPeriod(period);
  assert.deepEqual([average, from, to, chance], shown, `${count} storms as a reader sees them`);
}
// No storm gives no average, and 0% would be a claim the record can't make,
// but none in 175 years still bounds them at 90%: at most once in 58 years, at
// most 40% in 30.
const none = computeReturnPeriod(0, 175);
assert.deepEqual([none.count, none.years, none.high, none.chance30], [0, null, null, null]);
assert(Math.abs(none.low - 175 / 2.995732) < 1e-4 && Math.abs(none.chance30Max - 0.401638) < 1e-5, JSON.stringify(none));
assert.deepEqual([presentReturnPeriod(none).low, presentReturnPeriod(none).chanceMax], ['58', '40']);
// Landfalls by ENSO phase: a storm counts once in its season however many
// landfalls it made, a season with no phase is left out, and the range is the
// return periods' 90% range turned into a rate.
const ensoRates = computeEnsoLandfallRates(
  [{ year: 2000, storm_id: 'A' }, { year: 2000, storm_id: 'A' }, { year: 2000, storm_id: 'B' }, { year: 2001, storm_id: 'C' }, { year: 2003, storm_id: 'D' }, { year: 1999, storm_id: 'E' }],
  year => ({ 2000: 'El Nino', 2001: 'La Nina', 2002: 'La Nina' })[year] ?? null,
  2000,
  2003,
);
assert.deepEqual(ensoRates.map(row => [row.phase, row.seasons, row.storms, row.perSeason]), [['El Nino', 1, 2, 2], ['La Nina', 2, 1, 0.5]]);
const asPeriod = computeReturnPeriod(1, 2);
assert(Math.abs(ensoRates[1].low - 1 / asPeriod.high) < 1e-9 && Math.abs(ensoRates[1].high - 1 / asPeriod.low) < 1e-9, JSON.stringify(ensoRates[1]));
// A chance that rounds to certain is not certain.
assert.equal(presentReturnPeriod(computeReturnPeriod(40, 175)).chance, '>99');
assert.equal(presentReturnPeriod(computeReturnPeriod(40, 175)).high, '5.8');

const segmentOnlyReturnPeriods = computeCityReturnPeriods(
  { name: 'fixture', lat: 0.3, lon: 0.5 },
  segmentOnlyStorms,
  2025,
);
// Two hits five years apart are two hits in 175 years. Averaging the gap
// between them said one every five.
assert.deepEqual(segmentOnlyReturnPeriods, {
  from: 1851,
  to: 2025,
  recordYears: 175,
  cat1: computeReturnPeriod(2, 175),
  cat3: computeReturnPeriod(2, 175),
  cat5: computeReturnPeriod(0, 175),
}, 'a return period is the record length divided by the storm count');
assert.equal(segmentOnlyReturnPeriods.cat1.years, 87.5);
const pacificReturnPeriods = computeCityReturnPeriods({ lat: 0.3, lon: 0.5, recordStart: 1949 }, segmentOnlyStorms, 2002);
assert.deepEqual(
  [pacificReturnPeriods.from, pacificReturnPeriods.recordYears, pacificReturnPeriods.cat3],
  [1949, 54, computeReturnPeriod(1, 54)],
  'a Pacific city starts in 1949, and a storm after the last season is not counted',
);
for (const city of COASTAL_CITIES) {
  assert.equal(city.recordStart, /, (HI|CA)$/.test(city.name) ? 1949 : undefined, `${city.name}: first year of its record`);
}
const corpusChristi = COASTAL_CITIES.find(city => city.name === 'Corpus Christi, TX');
// 1875, 1945 and Celia in 1970. A storm counts at the strongest it was inside
// the circle, so the 1945 one is no longer read at its weaker nearest point.
assert.equal(computeCityReturnPeriods(corpusChristi, storms, 2025).cat3.count, 3);

// The part of a segment inside a circle, against stepping along it.
for (const [lat, lon, radius, start, end] of [
  [25, -80, 50, { lat: 25.2, lon: -81 }, { lat: 25.1, lon: -79 }],
  [25, -80, 50, { lat: 25, lon: -80.1 }, { lat: 27, lon: -80 }],
  [25, -80, 50, { lat: 25.6, lon: -81 }, { lat: 25.6, lon: -79 }],
  [25, -80, 50, { lat: 24, lon: -82 }, { lat: 24.9, lon: -80.8 }],
  [44, -68, 80, { lat: 41, lon: -71 }, { lat: 47, lon: -64 }],
  [25, -80, 300, { lat: 25.2, lon: -81 }, { lat: 25.1, lon: -79 }],
]) {
  const steps = 20_000;
  const length = haversineKm(start.lat, start.lon, end.lat, end.lon);
  const bearing = initialBearingDeg(start.lat, start.lon, end.lat, end.lon);
  const inside = [];
  for (let step = 0; step <= steps; step += 1) {
    const [pointLat, pointLon] = destinationPointNmi(start.lat, start.lon, bearing, (length * step) / steps / 1.852);
    if (haversineKm(lat, lon, pointLat, pointLon) <= radius) inside.push(step / steps);
  }
  const actual = segmentWithinCircle(lat, lon, radius, start, end);
  if (!inside.length) {
    assert.equal(actual, null);
    continue;
  }
  assert(Math.abs(actual[0] - inside[0]) < 5e-4 && Math.abs(actual[1] - inside.at(-1)) < 5e-4, `${actual} against ${inside[0]}, ${inside.at(-1)}`);
}

// The strongest wind inside the circle is not the wind at the nearest point,
// and one just outside the circle does not count.
const hour = (n, lat, lon, wind, extra = {}) => ({ t: new Date(Date.UTC(1990, 8, 1, n)).toISOString(), lat, lon, wind, ...extra });
const weakening = [hour(0, 24, -80, 140), hour(6, 24.7, -80, 100), hour(12, 25.02, -80, 60), hour(18, 26, -80, 30)];
const pass = passThroughCircle({ track: weakening }, 25, -80, 50);
// It enters at 24.55N, 79% of the way from 140 kt to 100 kt.
assert.deepEqual([pass.peak_wind, pass.category, pass.over_land], [109, 3, false]);
assert(pass.distance_km < 0.1 && Math.abs(pass.track_point.wind - 62.5) < 0.1);
assert.equal(passThroughCircle({ track: weakening }, 25, -82, 50), null);
// A landfall NHC never marked sits between two fixes and can be stronger than both.
const unmarked = { track: [weakening[1], weakening[3]], us_landfalls: [hour(9, 24.9, -80, 115, { inferred: true })] };
assert.equal(passThroughCircle(unmarked, 25, -80, 50).peak_wind, 115);
assert.equal(passThroughCircle({ track: unmarked.track }, 25, -80, 50).peak_wind, 100);
// Land only matters where the storm was inside the circle.
const ashore = [hour(0, 22, -80, 60, { land: 0b1000000001 }), hour(6, 23, -80, 60), hour(12, 26, -80, 60)];
assert.equal(passThroughCircle({ track: ashore }, 25, -80, 50).over_land, false);
assert.equal(passThroughCircle({ track: ashore }, 22, -80, 50).over_land, true);
assert.equal(passThroughCircle({ track: ashore }, 22.5, -80, 30).over_land, false, 'land at both ends of the segment, none of it inside');
// A gap in a track is not a fix at 0N 0E.
assert.equal(closestApproach([{ lat: null, lon: null }], 0, 0), null);
const unknownWind = passThroughCircle({ track: [hour(0, 25, -80, null)] }, 25, -80, 50);
assert.deepEqual([unknownWind.peak_wind, unknownWind.category], [null, null]);

// The nearby storms, unpacked, are HURDAT2's own fixes.
const nearby = decodeNearbyPasses(JSON.parse(await readFile(new URL('../data/nearby-passes.json', import.meta.url), 'utf8')));
const landfallIds = new Set(storms.map(storm => storm.id));
assert.deepEqual(nearby.filter(storm => landfallIds.has(storm.id)), [], 'a storm is in the landfall archive or the nearby list, never both');
const best = new Map();
for (const file of ['hurdat2-atlantic.txt', 'hurdat2-nepac.txt']) {
  let id = '';
  for (const line of (await readFile(new URL(`../data/${file}`, import.meta.url), 'utf8')).split(/\r?\n/)) {
    const cells = line.split(',').map(cell => cell.trim());
    if (/^[A-Z]{2}\d{6}$/.test(cells[0])) [id] = cells;
    else if (cells.length > 6) {
      const signed = cell => Number.parseFloat(cell) * (/[SW]$/.test(cell) ? -1 : 1);
      const wind = Number(cells[6]);
      best.set(`${id} ${cells[0]}${cells[1]}`, [signed(cells[4]), signed(cells[5]), wind < 0 ? null : wind].join());
    }
  }
}
for (const storm of nearby) {
  for (const fix of storm.track.filter(point => point.t)) {
    const stamp = fix.t.replace(/[-:T]/g, '').slice(0, 12);
    assert.equal([fix.lat, fix.lon, fix.wind].join(), best.get(`${storm.id} ${stamp}`), `${storm.id} at ${fix.t}`);
  }
}
assert(nearby.some(storm => storm.track.some(fix => !fix.t)), 'some storm left and came back');
assert.deepEqual(nearby.filter(storm => passThroughCircle(storm, 0, 0, 1000)).map(storm => storm.id), [], 'nothing near the United States was near 0N 0E');
const passed = (id, lat, lon) => passThroughCircle(nearby.find(storm => storm.id === id), lat, lon, 160.9).over_land;
assert.equal(passed('AL152001', 23, -81.5), true, 'Michelle crossed Cuba');
assert.equal(passed('AL051993', 35.2, -75.5), false, 'Emily stayed off Cape Hatteras');
const everyStorm = [...storms, ...nearby];
// Brownsville's four are 1880, 1933, Beulah in 1967 and Allen in 1980.
for (const [name, cat1, cat3] of [['Cape Hatteras, NC', 23, 6], ['Brownsville, TX', 10, 4]]) {
  const periods = computeCityReturnPeriods(COASTAL_CITIES.find(city => city.name === name), everyStorm, 2025);
  assert.deepEqual([periods.cat1.count, periods.cat3.count], [cat1, cat3], `${name}: hurricanes that passed offshore count`);
}

// Every consumer of this arithmetic, not just the module that owns it. The
// independent ground-truth check and the AOML builder each carried a private
// haversine with the Earth radius written out again, and nothing held either to
// these vectors: the whole point of recomputing the delta in a second language
// is lost if the second language quietly uses different maths.
//
// This is a source check, and it says so, because the two consumers cannot be
// driven the same way. build_aoml_landfalls.py IS driven by these vectors, in
// test-geodesy-python.py. validate-data.mjs is 997 lines of top-level script,
// so importing it runs a full validation; rather than keep an exported wrapper
// nothing could reach, the wrapper is gone and the call site uses the shared
// implementation directly. What remains to catch is somebody writing a fresh
// copy, and the first version of this check could not: it looked for
// `Math.asin`, which the equally standard `atan2` spelling of the haversine
// walks straight past. A private copy needs an Earth radius and it needs
// inverse trigonometry, so both are refused, in either language.
// Refusing either half on its own was wrong, and noisily so: Math.atan2 is
// how you compute a compass bearing, and 6350 is a plausible row cap. A
// distance formula needs the inverse trigonometry AND the radius, so both
// have to be present before this says anything. The radius pattern also
// refuses a match inside a longer number, or 1.6371 reads as an Earth radius.
const INVERSE_TRIG = /\b(?:Math\.)?(asin|atan2)\s*\(/;
const EARTH_RADIUS = /(?<![\d.])63[0-9]{2}(?:\.[0-9]+)?(?![\d])/;
for (const [relative, importPattern] of [
  ['./validate-data.mjs', /from '\.\.\/src\/geodesy\.js'/],
  ['./build_aoml_landfalls.py', /from preprocess_hurdat2 import haversine_km/],
]) {
  const source = await readSource(new URL(relative, import.meta.url), 'utf8');
  assert(importPattern.test(source), `${relative} no longer takes its distance arithmetic from the shared implementation`);
  const withoutTheImport = source.replace(/haversine/gi, '');
  const trig = INVERSE_TRIG.exec(withoutTheImport);
  const radius = EARTH_RADIUS.exec(withoutTheImport);
  assert(
    !(trig && radius),
    `${relative} contains ${trig?.[1]}() and the constant ${radius?.[0]}, which together are a private haversine; `
    + 'the reference vectors do not cover it, so take the distance from src/geodesy.js',
  );
}

console.log(`geodesy ok (${vectors.distance_vectors.length} distances, ${vectors.segment_vectors.length} segments, ${catalogueChecks.length} track counts)`);
