import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { ADVISORY_REPOSITORIES, findAdvisoryMatches, validateSnapshot } from './check-python-advisories.mjs';

const snapshot = JSON.parse(await readFile(new URL('../security/python-advisories-snapshot.json', import.meta.url), 'utf8'));
assert.deepEqual(validateSnapshot(snapshot), [], 'the checked-in snapshot is current and covers every repository');
const advisories = ADVISORY_REPOSITORIES.flatMap(repository => snapshot.repositories[repository]);

// The floor the 2026-12-24 pass set is inside GHSA-qg25-9j46-q7p4; the next release is not.
const old = findAdvisoryMatches('tornado>=6.6.1\n', advisories).map(match => match.id);
assert.ok(old.includes('GHSA-qg25-9j46-q7p4'), `tornado>=6.6.1 must fail on GHSA-qg25-9j46-q7p4, got ${old.join(', ')}`);
assert.deepEqual(findAdvisoryMatches('tornado>=6.6.2\n', advisories), [], 'tornado>=6.6.2 allows no vulnerable release');

// A floor reaches pre-releases pip would not install; a range holding only those is not a match.
const preOnly = [{ ghsa_id: 'GHSA-test', severity: 'high', vulnerabilities: [{ name: 'JupyterLab', range: '>= 4.7.0a0, <= 4.7.0b3', patched: '4.7.0rc0' }] }];
assert.deepEqual(findAdvisoryMatches('jupyterlab>=4.6.7', preOnly), []);
assert.equal(findAdvisoryMatches('jupyter_lab>=4.6.7\njupyterlab==4.7.0', [{ ...preOnly[0], vulnerabilities: [{ name: 'jupyterlab', range: '<= 4.7.0', patched: '4.7.1' }] }]).length, 1,
  'names compare after PEP 503 normalisation and a pin inside the range matches');

assert.match(validateSnapshot({ ...snapshot, expires_at_utc: '2026-01-01T00:00:00Z' }).join('\n'), /expired/);
console.log(`python advisory check ok (${advisories.length} snapshot advisories; tornado>=6.6.1 fails, >=6.6.2 passes; pre-release-only ranges skipped)`);
