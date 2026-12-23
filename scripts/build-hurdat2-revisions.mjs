// What a HURDAT2 revision changed about the storms that have a page.
//
// Usage: node scripts/build-hurdat2-revisions.mjs <directory with the old data files>
//
// Both sides have to come from the same preprocessor, or a change in this
// project's own code reads as a change NHC made. So run today's
// preprocess_hurdat2.py over the old HURDAT2 files first and point this at the
// data directory it wrote.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [before] = process.argv.slice(2);
if (!before) throw new Error('give the directory that holds the old data files');

const load = async directory => {
  const read = async name => JSON.parse(await readFile(path.join(directory, name), 'utf8'));
  const [storms, sources] = await Promise.all([read('storms.json'), read('hurdat2-sources.json')]);
  return { storms: Array.isArray(storms) ? storms : storms.storms, sources: sources.sources };
};
const summary = storm => ({
  peak_wind_kt: storm.peak_wind_kt,
  landfalls: storm.us_landfalls.map(({ state, category, wind }) => ({ state, category, wind })),
});

const [old, current] = await Promise.all([load(path.resolve(before)), load(path.join(root, 'data'))]);
const previous = new Map(old.storms.map(storm => [storm.id, storm]));
const storms = {};
for (const storm of current.storms) {
  const earlier = previous.has(storm.id) ? summary(previous.get(storm.id)) : null;
  if (JSON.stringify(earlier) !== JSON.stringify(summary(storm))) storms[storm.id] = earlier;
}
const files = ({ sources }) => sources.map(({ source_file, source_date }) => ({ source_file, source_date }));
await writeFile(path.join(root, 'data', 'hurdat2-revisions.json'), `${JSON.stringify({
  schema_version: 1,
  from: files(old),
  to: files(current),
  // The earlier values. null means the storm had no U.S. landfall in the earlier file.
  storms,
}, null, 1)}\n`);
console.log(`hurdat2 revisions ok (${Object.keys(storms).length} storms changed)`);
