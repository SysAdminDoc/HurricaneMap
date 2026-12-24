// When a new season loads, every place that states the archive's years has to
// follow data/metadata.json. This builds the pages for a record one season
// longer and looks for anything still showing the old end.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { CATALOG_TEXT_FILES, catalogFacts, stampCatalogText } from './stamp-catalog-text.mjs';
import { BASE_YEAR } from '../src/inflation.js';
import { CATALOG_YEAR_RANGE } from '../src/export-provenance.js';
import { YEAR_FALLBACK_MAX, YEAR_FALLBACK_MIN } from '../src/url-state.js';
import { getCoverageYearRange, getSeasonCount } from '../src/data.js';

const read = file => readFile(fileURLToPath(new URL(`../${file}`, import.meta.url)), 'utf8');
const metadata = JSON.parse(await read('data/metadata.json'));
const [first, last] = metadata.coverage.year_range;

assert.deepEqual([...CATALOG_YEAR_RANGE], [first, last]);
assert.deepEqual([YEAR_FALLBACK_MIN, YEAR_FALLBACK_MAX], [first, last]);
assert.deepEqual(getCoverageYearRange(null), [first, last], 'the range before metadata.json has loaded');
assert.equal(getSeasonCount(), last - first + 1, 'both ends count as seasons');

const next = structuredClone(metadata);
next.coverage.year_range = [first, last + 1];
next.coverage.storm_count += 4;
for (const source of next.sources) {
  source.source_url = source.source_url.replace(`-${last}-`, `-${last + 1}-`);
  source.source_date = `${last + 2}-04-05`;
  source.storm_year_range[1] = last + 1;
}
const { seasons, storms } = catalogFacts(next);

for (const file of CATALOG_TEXT_FILES) {
  const text = await read(file);
  assert.equal(stampCatalogText(file, text, metadata), text, `${file} already states the current archive`);
  assert.notEqual(stampCatalogText(file, text, next), text, `${file} follows the next season`);
}

const page = stampCatalogText('index.html', await read('index.html'), next);
// Adjusted damage is in the dollars of the CPI base year. That is a price
// level and not a season, so it stays put when the archive gains a year.
const dollarYear = `${BASE_YEAR} USD`;
assert.match(page, new RegExp(`>${dollarYear}<`), 'the adjusted-damage setting names the CPI base year');
const seasonText = page.replaceAll(dollarYear, '');
for (const old of [last, last - first + 1, metadata.coverage.storm_count]) {
  assert.doesNotMatch(seasonText, new RegExp(`\\b${old}\\b`), `index.html still says ${old}`);
}
assert.match(page, new RegExp(`<title>HurricaneMap: ${seasons} Years of`));
assert.match(page, new RegExp(`id="year-min" min="${first}" max="${last + 1}" value="${first}"`));
assert.match(page, new RegExp(`id="year-max" min="${first}" max="${last + 1}" value="${last + 1}"`));
assert.match(page, new RegExp(`${storms} landfalling\\s+storms and `));
assert.match(page, new RegExp(`revision of April 5, ${last + 2}`));
assert.throws(() => stampCatalogText('index.html', page.replaceAll('Years of U.S. Hurricane', 'Seasons of'), next), /no longer has/);

console.log(`season range ok (${first}-${last} now, ${first}-${last + 1} in a test build)`);
