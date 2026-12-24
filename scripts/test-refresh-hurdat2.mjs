import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyGateResult, GATE_SCRIPTS } from './run-gates.mjs';
import {
  extractHurdatLinks,
  buildSourceManifest,
  describeReissues,
  normalizeHurdatText,
  parseHurdatFilename,
  refreshHurdat2Files,
  revisionDateFromKey,
  selectLatestHurdatFiles,
} from './refresh-hurdat2.mjs';

const fixture = `
<a href="hurdat2-1851-2024-040225.txt">old atl</a>
<a href="hurdat2-1851-2025-02272026.txt">new atl</a>
<a href="hurdat2-atl-02052024.txt">legacy atl no coverage year</a>
<a href="hurdat2-nepac-1949-2024-031725.txt">old nepac</a>
<a href="hurdat2-nepac-1949-2025-02272026.txt">new nepac</a>
<a href="tracks_atl_readme.txt">not hurdat2</a>
`;

const links = extractHurdatLinks(fixture);
assert.deepEqual(links, [
  'hurdat2-1851-2024-040225.txt',
  'hurdat2-1851-2025-02272026.txt',
  'hurdat2-atl-02052024.txt',
  'hurdat2-nepac-1949-2024-031725.txt',
  'hurdat2-nepac-1949-2025-02272026.txt',
], 'directory parser should only keep HURDAT2 text links');

assert.deepEqual(parseHurdatFilename('hurdat2-1851-2025-02272026.txt'), {
  basin: 'atlantic',
  file: 'hurdat2-1851-2025-02272026.txt',
  endYear: 2025,
  revisionKey: '20260227',
}, 'Atlantic filename parser should read coverage year and revision date');

assert.deepEqual(parseHurdatFilename('hurdat2-nepac-1949-2024-031725.txt'), {
  basin: 'nepac',
  file: 'hurdat2-nepac-1949-2024-031725.txt',
  endYear: 2024,
  revisionKey: '20250317',
}, 'NEPAC filename parser should normalize six-digit revision dates');

assert.equal(parseHurdatFilename('hurdat2-atl-02052024.txt'), null, 'legacy Atlantic snapshot without coverage year should not be selected');
assert.equal(revisionDateFromKey('20260227'), '2026-02-27', 'revision key should expose an absolute source date');
assert.equal(revisionDateFromKey('20250317suffix'), '2025-03-17', 'revision date should ignore a filename suffix');
assert.throws(() => revisionDateFromKey('not-a-date'), /Invalid HURDAT2 revision key/);

const latest = selectLatestHurdatFiles(fixture);
assert.equal(latest.atlantic.file, 'hurdat2-1851-2025-02272026.txt', 'latest Atlantic file should prefer newest coverage year');
assert.equal(latest.nepac.file, 'hurdat2-nepac-1949-2025-02272026.txt', 'latest NEPAC file should prefer newest coverage year');

assert.deepEqual(buildSourceManifest([
  {
    key: 'atlantic',
    localPath: 'data/hurdat2-atlantic.txt',
    file: latest.atlantic.file,
    url: `https://www.nhc.noaa.gov/data/hurdat/${latest.atlantic.file}`,
    sourceDate: '2026-02-27',
    bytes: 123,
    newSha256: 'a'.repeat(64),
  },
  {
    key: 'nepac',
    localPath: 'data/hurdat2-nepac.txt',
    file: latest.nepac.file,
    url: `https://www.nhc.noaa.gov/data/hurdat/${latest.nepac.file}`,
    sourceDate: '2026-02-27',
    bytes: 456,
    newSha256: 'b'.repeat(64),
  },
]), {
  schema_version: 1,
  sources: [
    {
      id: 'atlantic',
      basin: 'AL',
      local_path: 'data/hurdat2-atlantic.txt',
      source_file: latest.atlantic.file,
      source_url: `https://www.nhc.noaa.gov/data/hurdat/${latest.atlantic.file}`,
      source_date: '2026-02-27',
      bytes: 123,
      sha256: 'a'.repeat(64),
    },
    {
      id: 'nepac',
      basin: 'EP',
      local_path: 'data/hurdat2-nepac.txt',
      source_file: latest.nepac.file,
      source_url: `https://www.nhc.noaa.gov/data/hurdat/${latest.nepac.file}`,
      source_date: '2026-02-27',
      bytes: 456,
      sha256: 'b'.repeat(64),
    },
  ],
}, 'source manifest should be a stable, revision-addressable lock');

const sameYearFixture = `
<a href="hurdat2-1851-2024-040225.txt">older same year</a>
<a href="hurdat2-1851-2024-040425.txt">newer same year</a>
<a href="hurdat2-nepac-1949-2025-02262026.txt">older same year</a>
<a href="hurdat2-nepac-1949-2025-02272026.txt">newer same year</a>
`;
const sameYear = selectLatestHurdatFiles(sameYearFixture);
assert.equal(sameYear.atlantic.file, 'hurdat2-1851-2024-040425.txt', 'same-year Atlantic selection should prefer latest revision');
assert.equal(sameYear.nepac.file, 'hurdat2-nepac-1949-2025-02272026.txt', 'same-year NEPAC selection should prefer latest revision');

assert.equal(normalizeHurdatText('a\r\nb\rc\n'), 'a\nb\nc\n', 'normalization should collapse CRLF/CR line endings');
assert.throws(() => selectLatestHurdatFiles('<a href="hurdat2-1851-2025-02272026.txt">atl only</a>'), /both current HURDAT2 files/, 'missing basin should fail loudly');

// The write itself. Selection and parsing were all this file covered, and
// --apply failed on every run because it joined the repository path twice.
const sandbox = await mkdtemp(path.join(tmpdir(), 'hurdat2-refresh-'));
const files = {
  'hurdat2-1851-2025-092326.txt': 'AL011851,            UNNAMED,      1,\n18510625, 0000,  , HU, 28.0N,  94.8W,  80, -999,\n',
  'hurdat2-nepac-1949-2025-092926.txt': 'EP011949,            UNNAMED,      1,\n19490611, 0000,  , TS, 20.2N, 106.3W,  45, -999,\n',
};
const server = createServer((request, response) => {
  const name = path.basename(request.url);
  response.end(files[name] || Object.keys(files).map(file => `<a href="${file}">${file}</a>`).join('\n'));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  await mkdir(path.join(sandbox, 'data'));
  await writeFile(path.join(sandbox, 'data/hurdat2-atlantic.txt'), 'old atlantic\n');
  await writeFile(path.join(sandbox, 'data/hurdat2-nepac.txt'), files['hurdat2-nepac-1949-2025-092926.txt']);
  const applied = await refreshHurdat2Files({
    root: sandbox,
    sourceUrl: `http://127.0.0.1:${server.address().port}/`,
    apply: true,
    minBytes: 10,
  });
  assert.deepEqual(applied.results.map(result => result.changed), [true, false], 'only the Atlantic file differs');
  assert.equal(await readFile(path.join(sandbox, 'data/hurdat2-atlantic.txt'), 'utf8'), files['hurdat2-1851-2025-092326.txt']);
  const lock = JSON.parse(await readFile(path.join(sandbox, 'data/hurdat2-sources.json'), 'utf8'));
  assert.deepEqual(lock.sources.map(source => source.source_date), ['2026-09-23', '2026-09-29']);

  // The reissue check: quiet on the files it holds, and it names one that is newer.
  assert.deepEqual(describeReissues(applied.results, lock), []);
  const [atlantic, nepac] = applied.results;
  assert.deepEqual(
    describeReissues([{ ...atlantic, file: 'hurdat2-1851-2026-031527.txt' }, nepac], lock),
    ['Atlantic: NHC lists hurdat2-1851-2026-031527.txt; this repository holds hurdat2-1851-2025-092326.txt.'],
  );
  assert.deepEqual(
    describeReissues([atlantic, { ...nepac, newSha256: 'f'.repeat(64) }], lock),
    ['Northeast/Central Pacific: NHC changed hurdat2-nepac-1949-2025-092926.txt without renaming it.'],
  );
} finally {
  server.close();
  await rm(sandbox, { recursive: true, force: true });
}

// The gate itself, run as the release runner runs it, against a stand-in for
// NHC's data page that serves the files this repository holds.
assert.ok(GATE_SCRIPTS.includes('check:hurdat2'), 'a reissue check nothing runs is how the last one went quiet');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const held = JSON.parse(await readFile(path.join(root, 'data/hurdat2-sources.json'), 'utf8')).sources;
const served = new Map(await Promise.all(held.map(async source => [
  source.source_file,
  await readFile(path.join(root, source.local_path)),
])));
let status = 200;
// The check used to download both files, about 11 MB, on every gate run. NHC
// answers a conditional request with 304 and no body, so only the first run
// should pay for the files, and a renamed file needs no download at all.
let downloads = 0;
const nhc = createServer((request, response) => {
  const name = path.basename(request.url);
  response.statusCode = status;
  const file = served.get(name);
  if (file && status === 200) {
    const etag = `"${createHash('sha1').update(file).digest('hex')}"`;
    response.setHeader('ETag', etag);
    if (request.headers['if-none-match'] === etag) {
      response.statusCode = 304;
      response.end();
      return;
    }
    downloads += 1;
  }
  response.end(file || [...served.keys()].map(entry => `<a href="${entry}">${entry}</a>`).join('\n'));
});
await new Promise(resolve => nhc.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${nhc.address().port}/`;
const cacheDir = await mkdtemp(path.join(tmpdir(), 'hurdat2-check-'));
const runCheck = () => new Promise(resolve => {
  const env = { ...process.env, HURDAT2_CHECK_CACHE: path.join(cacheDir, 'validators.json') };
  execFile(process.execPath, [path.join(root, 'scripts/refresh-hurdat2.mjs'), '--check', '--url', url], { env }, (error, stdout, stderr) => {
    const result = { status: error ? error.code : 0, stdout, stderr };
    resolve({ ...result, outcome: classifyGateResult(result) });
  });
});
try {
  const current = await runCheck();
  assert.equal(current.outcome, 'passed', current.stderr);
  for (const { source_file: file } of held) assert.ok(current.stdout.includes(file), `the pass must name ${file}`);
  assert.equal(downloads, held.length, 'the first check downloads each file once');

  const again = await runCheck();
  assert.equal(again.outcome, 'passed', again.stderr);
  assert.equal(downloads, held.length, `a second check downloaded a file NHC had not changed: ${again.stdout}`);
  assert.match(again.stdout, /not modified/);

  // The page answers but is not where it was. That needs a person, not a skip.
  status = 404;
  const moved = await runCheck();
  assert.equal(moved.outcome, 'failed');
  assert.match(moved.stderr, /HTTP 404/);

  status = 503;
  const down = await runCheck();
  assert.equal(down.outcome, 'skipped', `NHC being down must not fail the gates: ${down.stderr}`);
  assert.match(down.stdout, /skipped: NHC did not answer.*HTTP 503/);
  status = 200;

  const newer = 'hurdat2-1851-2099-03012100.txt';
  served.set(newer, served.get(held.find(source => source.id === 'atlantic').source_file));
  const before = downloads;
  const reissued = await runCheck();
  assert.equal(reissued.outcome, 'failed', 'a newer file on the data page must fail the gates');
  assert.ok(reissued.stderr.includes(newer), `the failure must name the file: ${reissued.stderr}`);
  assert.equal(downloads, before, 'a file the listing has renamed needs no download to be reported');
} finally {
  await new Promise(resolve => nhc.close(resolve));
}
const offline = await runCheck();
assert.equal(offline.outcome, 'skipped', `a machine with no network must not fail the gates: ${offline.stderr}`);
assert.match(offline.stdout, /skipped: NHC did not answer/);
await rm(cacheDir, { recursive: true, force: true });

console.log('hurdat2 refresh ok (reissue check passes, fails by file name, and skips when NHC does not answer)');
