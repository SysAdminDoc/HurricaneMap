// The season HURDAT2 doesn't hold yet: what NHC has published about it so far,
// and the rules that keep it out of the record.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyGateResult, GATE_SCRIPTS } from './run-gates.mjs';

globalThis.window = {};
globalThis.document = { documentElement: { lang: 'en' }, dispatchEvent() {}, addEventListener() {} };
const { isProvisional, provisionalEvents } = await import('../src/provisional.js');
const {
  eventMismatch, parseBestTrack, parseReportIndex, parseReportTrack, unusedReports,
} = await import('./build-provisional-season.mjs');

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

// NHC's report pages as they stood on 2026-12-24, cut down to the list and the
// storm table, and the points from the track files beside Arthur's and Bertha's reports.
const saved = fileURLToPath(new URL('../tests/fixtures/nhc-reports/', import.meta.url));
const page = name => readFile(path.join(saved, `tcr-${name}.html`), 'utf8');
const [atlantic, eastPacific, centralPacific] = await Promise.all(['atl', 'epac', 'cpac'].map(page));
const readIndex = atl => new Map([
  ...parseReportIndex(atl, 'AL', 2026), ...parseReportIndex(eastPacific, 'EP', 2026), ...parseReportIndex(centralPacific, 'CP', 2026),
]);
const index = readIndex(atlantic);
const NHC = 'https://www.nhc.noaa.gov';
const posted = [...index].filter(([, { report }]) => report).map(([id]) => id);
assert.deepEqual(['AL', 'EP', 'CP'].map(basin => [
  posted.filter(id => id.startsWith(basin)).length, [...index.keys()].filter(id => id.startsWith(basin)).length,
]), [[6, 10], [16, 22], [1, 4]]);
assert.deepEqual(index.get('AL022026'), {
  report: `${NHC}/data/tcr/AL022026_Bertha.pdf`, track: `${NHC}/gis/best_track/al022026_best_track.zip`,
});
assert.deepEqual(index.get('AL092026'), { report: null, track: null });
assert.throws(() => parseReportIndex(atlantic, 'AL', 2027), /not for 2027/, 'last season\'s page must not answer for this one');

// Every value says where it came from, and a posted report is where it has to be.
for (const { name, source, landfalls: events, impact } of data.storms) {
  for (const event of [...events, impact].filter(Boolean)) assert.equal(event.values_from, source.kind, `${name} ${event.t}`);
}
assert.deepEqual(unusedReports(data.storms, index), []);
assert.deepEqual(data.storms.filter(({ source }) => source.kind === 'report').map(({ name }) => name), ['Arthur', 'Bertha']);
for (const storm of data.storms.filter(({ source }) => source.kind === 'report')) {
  const track = parseReportTrack(await readFile(path.join(saved, `${storm.id.toLowerCase()}_best_track.zip`)), storm.id);
  assert.deepEqual(storm.track, track, `${storm.name}'s track is not its report's`);
  assert.deepEqual([...storm.landfalls, storm.impact].filter(Boolean).map(event => eventMismatch(event, track)).filter(Boolean), [], storm.name);
}

// The advisory values Arthur carried under a link to its report.
const arthur = data.storms.find(({ name }) => name === 'Arthur');
const fromAdvisory = { ...arthur.impact, lat: 28.8, lon: -96.1, wind: 40 };
assert.equal(eventMismatch(fromAdvisory, arthur.track), '2026-06-17T18:00:00Z is 28.7, -95.5 at 50 kt and 1000 mb in the report');
// Bertha's second landfall is in the report's table and not in its track file.
const bertha = data.storms.find(({ name }) => name === 'Bertha');
const { report_row: berthaRow, ...unread } = bertha.landfalls[1];
assert.equal(berthaRow, 'Table 1, page 11, 23/1045');
assert.equal(eventMismatch(unread, bertha.track), "2026-07-23T10:45:00Z does not name row 23/1045 of the report's table");
const withArthur = change => data.storms.map(storm => (storm === arthur ? { ...storm, ...change } : storm));
assert.match(unusedReports(withArthur({ impact: { ...fromAdvisory, values_from: 'advisory' } }), index).join(), /^Arthur: .*AL012026_Arthur\.pdf is posted/);
assert.match(unusedReports(withArthur({ track_source: { kind: 'preliminary', url: data.tracks } }), index).join(), /^Arthur: .*preliminary track/);
assert.match(unusedReports(withArthur({ source: { kind: 'report', url: `${NHC}/data/tcr/moved.pdf` } }), index).join(), /^Arthur: /);
assert.throws(() => unusedReports([{ ...arthur, id: 'AL992026' }], index), /does not list AL992026/, 'a page that lost a storm is not a storm without a report');

// The day NHC posts Edouard's report, written the way it wrote Bertha's.
const berthaItem = atlantic.split('\n').find(line => line.includes('al022026_best_track.zip'));
const asEdouard = text => text.replaceAll('022026', '052026').replaceAll('Bertha', 'Edouard');
const reportCell = /<td>(<a href='[^']*AL022026_Bertha\.pdf'.*?)<\/td>/.exec(atlantic)[1];
const later = atlantic
  .replace(berthaItem, () => `${berthaItem}\n${asEdouard(berthaItem)}`)
  .replace(/(<td>Edouard<\/td>.*?)<td><\/td><\/tr>/, (_, row) => `${row}<td>${asEdouard(reportCell)}</td></tr>`);
const edouard = `Edouard: ${NHC}/data/tcr/AL052026_Edouard.pdf is posted, and the layer does not use it yet.`;
assert.deepEqual(unusedReports(data.storms, readIndex(later)), [edouard]);

// The gate as the release runner runs it, against saved pages and a stand-in for NHC.
assert.ok(GATE_SCRIPTS.includes('check:provisional-reports'), 'a report check nothing runs would never name a storm');
const builder = fileURLToPath(new URL('./build-provisional-season.mjs', import.meta.url));
const run = (...args) => new Promise(resolve => {
  execFile(process.execPath, [builder, ...args], (error, stdout, stderr) => {
    const result = { status: error ? error.code : 0, stdout, stderr };
    resolve({ ...result, outcome: classifyGateResult(result) });
  });
});
const sandbox = await mkdtemp(path.join(tmpdir(), 'provisional-reports-'));
let status = 200;
const nhc = createServer(async (request, response) => {
  response.statusCode = status;
  response.end(await page(new URL(request.url, NHC).searchParams.get('basin')));
});
await new Promise(resolve => nhc.listen(0, '127.0.0.1', resolve));
const standIn = `http://127.0.0.1:${nhc.address().port}`;
try {
  for (const place of [saved, standIn]) {
    const current = await run('--check', '--reports', place);
    assert.equal(current.outcome, 'passed', current.stderr);
    assert.match(current.stdout, /used: Arthur, Bertha; not posted yet: Edouard, Isaias, Lala, Lowell, Nolo/);
  }
  status = 404;
  const moved = await run('--check', '--reports', standIn);
  assert.equal(moved.outcome, 'failed', 'a page that is gone needs a person, not a skip');
  assert.match(moved.stderr, /HTTP 404/);
  status = 503;
  const down = await run('--check', '--reports', standIn);
  assert.equal(down.outcome, 'skipped', `NHC being down must not fail the gates: ${down.stderr}`);
  assert.match(down.stdout, /skipped: NHC did not answer.*HTTP 503/);

  // A posted report fails the check by name, and stops a rebuild before it writes.
  await cp(saved, sandbox, { recursive: true });
  await writeFile(path.join(sandbox, 'tcr-atl.html'), later);
  const before = await readFile(new URL('../data/provisional-season.json', import.meta.url), 'utf8');
  for (const args of [['--check'], ['--btk', sandbox]]) {
    const behind = await run(...args, '--reports', sandbox);
    assert.equal(behind.outcome, 'failed', 'a report the layer does not use must fail');
    assert.ok(behind.stderr.includes(edouard), behind.stderr);
  }
  assert.equal(await readFile(new URL('../data/provisional-season.json', import.meta.url), 'utf8'), before);
} finally {
  await new Promise(resolve => nhc.close(resolve));
  await rm(sandbox, { recursive: true, force: true });
}
const offline = await run('--check', '--reports', standIn);
assert.equal(offline.outcome, 'skipped', `a machine with no network must not fail the gates: ${offline.stderr}`);
assert.match(offline.stdout, /skipped: NHC did not answer/);

console.log(`provisional season ok (${data.season}, ${data.storms.length} storms)`);
