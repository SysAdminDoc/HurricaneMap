// Checks the notebook environment against the advisories its packages publish.
//
// The December 2026 advisories for notebook, jupyterlab, jupyter-server,
// nbconvert and tornado never reached GitHub's global advisory database or OSV:
// each project published them only as repository advisories. The hand-set
// floors in check-licenses.mjs could not notice them, so this reads where those
// projects publish, one unauthenticated request per repository, and fails when
// requirements-notebooks.txt allows a version inside a vulnerable range. When a
// request fails (offline, rate limited) it falls back to the dated snapshot in
// security/ and says so.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requirementsPath = path.join(root, 'requirements-notebooks.txt');
const snapshotPath = path.join(root, 'security/python-advisories-snapshot.json');
const SNAPSHOT_DAYS = 90;

// The repositories that publish advisories for the notebook server packages.
// jupyterlab's repository also carries the advisories for notebook 7.
export const ADVISORY_REPOSITORIES = Object.freeze([
  'jupyter/notebook',
  'jupyterlab/jupyterlab',
  'jupyter-server/jupyter_server',
  'jupyter/nbconvert',
  'tornadoweb/tornado',
]);

export function normalizeName(name) {
  return String(name).trim().toLowerCase().replace(/[-_.]+/g, '-');
}

const PRE_RANK = { a: 0, alpha: 0, b: 1, beta: 1, c: 2, rc: 2, pre: 2, preview: 2 };

// The part of PEP 440 these files use: a release, optionally a pre-release.
export function parseVersion(text) {
  const match = String(text).trim().replace(/^v/i, '')
    .match(/^(\d+(?:\.\d+)*)(?:[-_.]?(a|alpha|b|beta|c|rc|pre|preview)[-_.]?(\d*))?$/i);
  if (!match) return null;
  return {
    release: match[1].split('.').map(Number),
    pre: match[2] ? [PRE_RANK[match[2].toLowerCase()], Number(match[3] || 0)] : null,
  };
}

export function compareVersions(a, b) {
  const length = Math.max(a.release.length, b.release.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a.release[index] || 0) - (b.release[index] || 0);
    if (difference) return Math.sign(difference);
  }
  if (!a.pre || !b.pre) return a.pre ? -1 : b.pre ? 1 : 0;
  return Math.sign(a.pre[0] - b.pre[0]) || Math.sign(a.pre[1] - b.pre[1]);
}

// ">= 7.0.0, < 7.6.6" style ranges into { lower, upper }, each { version,
// inclusive } or null. Returns null when any part cannot be read.
export function parseRange(text) {
  let lower = null;
  let upper = null;
  for (const part of String(text || '').split(',')) {
    const match = part.trim().match(/^(>=|<=|==|=|>|<)?\s*(\S+)$/);
    const version = match && parseVersion(match[2]);
    if (!version) return null;
    const operator = match[1] || '=';
    const bound = { version, inclusive: !['<', '>'].includes(operator) };
    if (operator.startsWith('>') || operator.startsWith('=')) lower = tighter(lower, bound, 1);
    if (operator.startsWith('<') || operator.startsWith('=')) upper = tighter(upper, bound, -1);
  }
  return { lower, upper };
}

function tighter(current, bound, direction) {
  if (!current) return bound;
  const order = compareVersions(bound.version, current.version) * direction;
  if (order > 0) return bound;
  if (order < 0) return current;
  return { version: current.version, inclusive: current.inclusive && bound.inclusive };
}

// pip installs no pre-release unless asked, so a range that holds only
// pre-releases (jupyterlab ">= 4.7.0a0, <= 4.7.0b3") is not one a floor allows.
function holdsFinalRelease({ lower, upper }) {
  if (lower && !lower.version.pre && !lower.inclusive) {
    return !upper || compareVersions(upper.version, lower.version) > 0;
  }
  const first = lower ? { release: lower.version.release, pre: null } : { release: [0], pre: null };
  if (!upper) return true;
  const order = compareVersions(first, upper.version);
  return order < 0 || (order === 0 && upper.inclusive);
}

export function parseRequirements(text) {
  const requirements = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.replace(/#.*/, '').trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(==|>=)\s*(\S+)$/);
    const version = match && parseVersion(match[3]);
    if (!version) throw new Error(`cannot read requirement "${trimmed}"`);
    const bound = { version, inclusive: true };
    requirements.push({
      name: normalizeName(match[1]),
      text: trimmed,
      allowed: { lower: bound, upper: match[2] === '==' ? bound : null },
    });
  }
  return requirements;
}

// Every (requirement, advisory) pair where the requirement allows a release the
// advisory names as vulnerable. Withdrawn advisories are skipped.
export function findAdvisoryMatches(requirementsText, advisories) {
  const requirements = parseRequirements(requirementsText);
  const matches = [];
  for (const advisory of advisories) {
    if (advisory.withdrawn_at) continue;
    for (const vulnerability of advisory.vulnerabilities || []) {
      const requirement = requirements.find(candidate => candidate.name === normalizeName(vulnerability.name));
      if (!requirement) continue;
      const range = parseRange(vulnerability.range);
      let affected;
      if (range) {
        affected = holdsFinalRelease({
          lower: tighter(requirement.allowed.lower, range.lower || requirement.allowed.lower, 1),
          upper: requirement.allowed.upper && range.upper
            ? tighter(requirement.allowed.upper, range.upper, -1)
            : requirement.allowed.upper || range.upper,
        });
      } else {
        // An unreadable range ("all published version at the time the CVE was
        // received") is cleared only by a floor at or above every fix.
        const patched = String(vulnerability.patched || '').split(',').map(parseVersion).filter(Boolean);
        const newest = patched.sort(compareVersions).at(-1);
        affected = !newest || compareVersions(requirement.allowed.lower.version, newest) < 0;
      }
      if (affected) {
        matches.push({
          requirement: requirement.text,
          id: advisory.ghsa_id,
          severity: advisory.severity,
          range: vulnerability.range,
          patched: vulnerability.patched || 'none',
        });
      }
    }
  }
  return matches;
}

// Only the fields the check reads, so the snapshot stays reviewable.
export function reduceAdvisories(list) {
  return list.map(advisory => ({
    ghsa_id: advisory.ghsa_id,
    severity: advisory.severity,
    published_at: advisory.published_at,
    withdrawn_at: advisory.withdrawn_at || null,
    vulnerabilities: (advisory.vulnerabilities || [])
      .filter(vulnerability => vulnerability.package?.ecosystem === 'pip')
      .map(vulnerability => ({
        name: vulnerability.package.name,
        range: vulnerability.vulnerable_version_range,
        patched: vulnerability.patched_versions || null,
      })),
  })).filter(advisory => advisory.vulnerabilities.length);
}

async function fetchRepository(repository) {
  const response = await fetch(`https://api.github.com/repos/${repository}/security-advisories?per_page=100&state=published`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'HurricaneMap-advisory-check',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const limited = response.headers.get('x-ratelimit-remaining') === '0' ? ', rate limited' : '';
    throw new Error(`HTTP ${response.status}${limited}`);
  }
  if (/rel="next"/.test(response.headers.get('link') || '')) {
    console.warn(`python advisories: ${repository} has more than 100 advisories; only the newest 100 were read`);
  }
  return reduceAdvisories(await response.json());
}

export function validateSnapshot(snapshot, now = new Date()) {
  const errors = [];
  if (snapshot?.schema_version !== 1) errors.push('python advisory snapshot schema_version must be 1');
  if (Number.isNaN(Date.parse(snapshot?.generated_at_utc))) errors.push('python advisory snapshot generated_at_utc is invalid');
  if (Number.isNaN(Date.parse(snapshot?.expires_at_utc))) errors.push('python advisory snapshot expires_at_utc is invalid');
  else if (Date.parse(snapshot.expires_at_utc) <= now.getTime()) {
    errors.push(`python advisory snapshot expired at ${snapshot.expires_at_utc}; run node scripts/check-python-advisories.mjs --update-snapshot`);
  }
  for (const repository of ADVISORY_REPOSITORIES) {
    if (!Array.isArray(snapshot?.repositories?.[repository])) errors.push(`python advisory snapshot is missing ${repository}`);
  }
  return errors;
}

async function main() {
  const offline = process.argv.includes('--offline');
  const update = process.argv.includes('--update-snapshot');
  const requirementsText = await readFile(requirementsPath, 'utf8');
  const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8').catch(() => 'null'));
  const advisories = [];
  const fellBack = [];
  const live = {};
  for (const repository of ADVISORY_REPOSITORIES) {
    if (offline) {
      fellBack.push(`${repository} (offline)`);
      continue;
    }
    try {
      live[repository] = await fetchRepository(repository);
      advisories.push(...live[repository]);
    } catch (error) {
      if (update) throw new Error(`cannot update the snapshot: ${repository} answered ${error.message}`);
      fellBack.push(`${repository} (${error.message})`);
    }
  }

  if (update) {
    const generated = new Date();
    await writeFile(snapshotPath, `${JSON.stringify({
      schema_version: 1,
      generated_at_utc: generated.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      expires_at_utc: new Date(generated.getTime() + SNAPSHOT_DAYS * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      source: 'https://api.github.com/repos/<repository>/security-advisories?state=published',
      repositories: live,
    }, null, 2)}\n`);
    console.log(`python advisory snapshot written (${advisories.length} advisories from ${ADVISORY_REPOSITORIES.length} repositories)`);
  }

  const errors = [];
  if (fellBack.length) {
    errors.push(...validateSnapshot(snapshot));
    for (const entry of fellBack) {
      const repository = entry.split(' ')[0];
      advisories.push(...(snapshot?.repositories?.[repository] || []));
    }
    console.warn(`python advisories: using the snapshot of ${snapshot?.generated_at_utc || 'unknown date'} for ${fellBack.join(', ')}`);
  }
  for (const match of findAdvisoryMatches(requirementsText, advisories)) {
    errors.push(`${match.requirement} allows versions in ${match.id} (${match.severity}, vulnerable ${match.range}, fixed in ${match.patched})`);
  }
  if (errors.length) {
    for (const error of errors) console.error(`python advisories: ${error}`);
    process.exit(1);
  }
  const source = fellBack.length === ADVISORY_REPOSITORIES.length
    ? `snapshot of ${snapshot.generated_at_utc}`
    : fellBack.length ? `live, ${fellBack.length} from the snapshot` : 'live';
  console.log(`python advisories ok (${source}; ${advisories.length} advisories from ${ADVISORY_REPOSITORIES.length} repositories; requirements-notebooks.txt allows no vulnerable release)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(`python advisories: ${error.message || error}`);
    process.exit(1);
  });
}
