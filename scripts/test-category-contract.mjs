import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { categoryUncertainty, categoryUncertaintyNote, LANDFALL_WIND_UNCERTAINTY, windToCategory } from '../src/data.js';
import { setLocale } from '../src/i18n.js';

const glossary = JSON.parse(await readFile(new URL('../data/glossary.json', import.meta.url), 'utf8'));
const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');

const boundaryCases = [
  [0, 0],
  [33, 0],
  [34, -1],
  [63, -1],
  [64, 1],
  [82, 1],
  [83, 2],
  [95, 2],
  [96, 3],
  [112, 3],
  [113, 4],
  [136, 4],
  [137, 5],
  [200, 5],
];

for (const [windKt, expected] of boundaryCases) {
  assert.equal(
    windToCategory(windKt),
    expected,
    `${windKt} kt must map to category ${expected}`,
  );
}

const byTerm = new Map(glossary.map(entry => [entry.term, entry.definition]));
const scale = byTerm.get('Saffir-Simpson Scale');
const major = byTerm.get('Major Hurricane');
assert.ok(scale, 'glossary must define the Saffir-Simpson Scale');
assert.ok(major, 'glossary must define Major Hurricane');

for (const range of ['34-63 kt', '64-82 kt', '83-95 kt', '96-112 kt', '113-136 kt', '137+ kt']) {
  assert.ok(scale.includes(range), `Saffir-Simpson definition must include ${range}`);
}
assert.match(scale, /wind hazard only/i, 'Saffir-Simpson definition must describe a wind-only scale');
assert.match(major, /at least 96 kt \(111 mph\)/i, 'major-hurricane definition must start at 96 kt / 111 mph');

const definitions = glossary.map(entry => entry.definition).join('\n');
assert.doesNotMatch(definitions, /\b157\s*kt\b/i, 'glossary must not publish the obsolete 157 kt Category 5 threshold');
assert.doesNotMatch(definitions, /\b111\s*kt\b/i, 'glossary must not confuse the 111 mph major-hurricane threshold with knots');

// Hyphens, not en dashes: these expectations used to spell the README rows with
// en dashes while the glossary rows above spell the very same ranges with
// hyphens, so the README table was the odd one out and the repo's writing rule
// bans en dashes in prose. The numbers are unchanged.
for (const row of [
  '| TS / sub-hurricane | 34-63 kt |',
  '| Cat 1 | 64-82 kt |',
  '| Cat 2 | 83-95 kt |',
  '| Cat 3 (major) | 96-112 kt |',
  '| Cat 4 | 113-136 kt |',
  '| Cat 5 | 137+ kt |',
]) {
  assert.ok(readme.includes(row), `README category table must include ${row}`);
}

// How far off a landfall's wind can be, from Table 2 of Landsea and Franklin
// 2013, and which categories that puts in reach. [wind, one step down, one step
// up], where a dash is out of reach.
assert.deepEqual(LANDFALL_WIND_UNCERTAINTY, { tropicalStorm: 8.1, category1And2: 8.6, major: 9.8 });
const TD = 0;
const TS = -1;
for (const [windKt, uncertainty, lower, higher] of [
  // Tropical storms, 34 to 63 kt: a depression is one step down.
  [34, 8.1, TD, null], [42, 8.1, TD, null], [43, null], [50, null], [55, null], [56, 8.1, null, 1], [63, 8.1, null, 1],
  // Category 1 and 2. Exactly on a line is that category, one step from the last.
  [64, 8.6, TS, null], [72, 8.6, TS, null], [73, null], [74, null], [75, 8.6, null, 2], [82, 8.6, null, 2],
  [83, 8.6, 1, null], [87, 8.6, 1, null], [88, 8.6, 1, 3], [91, 8.6, 1, 3], [92, 8.6, null, 3], [95, 8.6, null, 3],
  // Major hurricanes use the wider figure.
  [96, 9.8, 2, null], [103, 9.8, 2, null], [104, 9.8, 2, 4], [105, 9.8, 2, 4], [106, 9.8, null, 4], [112, 9.8, null, 4],
  [113, 9.8, 3, null], [122, 9.8, 3, null], [123, null], [127, null], [128, 9.8, null, 5], [136, 9.8, null, 5],
  // Nothing is above Category 5.
  [137, 9.8, 4, null], [146, 9.8, 4, null], [147, null], [160, null],
  // The survey has no figure for depressions, and a missing wind has none either.
  [33, null], [30, null], [0, null], [null, null], [undefined, null], [NaN, null],
]) {
  assert.deepEqual(
    categoryUncertainty(windKt),
    uncertainty === null ? null : { uncertainty, lower, higher },
    `${windKt} kt has the wrong categories in reach`,
  );
}

globalThis.document = { documentElement: { lang: 'en' }, dispatchEvent() {} };
assert.equal(categoryUncertaintyNote(95), 'At 95 kt, give or take about 9 kt, the category could be one step higher (Cat 3).');
assert.equal(categoryUncertaintyNote(40), 'At 40 kt, give or take about 8 kt, the category could be one step lower (TD).');
assert.equal(categoryUncertaintyNote(105), 'At 105 kt, give or take about 10 kt, the category could be one step lower (Cat 2) or higher (Cat 4).');
assert.equal(categoryUncertaintyNote(125), '');
for (const [locale, either] of [
  ['es', 'Con 105 kt, y un margen de unos 10 kt, la categoría podría ser un nivel más baja (Cat 2) o más alta (Cat 4).'],
  ['ht', 'Ak 105 kt, anviwon 10 kt anplis oswa anmwens, kategori a ta ka yon nivo pi ba (Kat 2) oswa pi wo (Kat 4).'],
]) {
  await setLocale(locale);
  assert.equal(categoryUncertaintyNote(105), either);
}
await setLocale('en');

console.log(`Category contract validated across ${boundaryCases.length} wind boundaries and published glossary/README copy.`);
