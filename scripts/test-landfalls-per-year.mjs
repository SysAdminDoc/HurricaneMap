import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

globalThis.window = {};
const { buildLandfallsPerYearCSV } = await import('../src/export.js');
const read = async name => JSON.parse(await readFile(new URL(`../data/${name}.json`, import.meta.url), 'utf8'));
const [landfallsFile, stats, metadata] = await Promise.all(['landfalls', 'stats', 'metadata'].map(read));
const landfalls = Array.isArray(landfallsFile) ? landfallsFile : landfallsFile.landfalls;

const csv = buildLandfallsPerYearCSV(landfalls, { years: stats.year_range, sources: metadata.sources });
const lines = csv.trim().split('\n');
assert.ok(lines[0].includes(metadata.sources[0].source_file), 'the first line names the data revision');
const rows = lines.filter(line => /^\d/.test(line)).map(line => line.split(',').map(Number));
assert.equal(rows.length, stats.year_range[1] - stats.year_range[0] + 1, 'every year has a row, quiet ones included');
const sum = column => rows.reduce((total, row) => total + row[column], 0);
const { ts_or_below, cat1, cat2, cat3, cat4, cat5 } = stats.by_category;
assert.deepEqual([1, 2, 3, 4, 5, 6].map(sum), [ts_or_below, cat1, cat2, cat3, cat4, cat5], 'totals match the statistics panel');
assert.equal(sum(7), stats.total_landfall_events);
console.log(`landfalls per year ok (${rows.length} years, ${sum(7)} landfalls)`);
