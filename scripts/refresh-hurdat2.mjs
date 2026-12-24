import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GATE_SKIPPED_EXIT_CODE } from './run-gates.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SOURCE_URL = 'https://www.nhc.noaa.gov/data/hurdat/';
const SOURCE_LOCK = 'data/hurdat2-sources.json';
const REQUEST_TIMEOUT_MS = 60_000;

const TARGETS = {
  atlantic: {
    label: 'Atlantic',
    localPath: 'data/hurdat2-atlantic.txt',
    firstLinePattern: /^AL\d{6}\s*,/,
  },
  nepac: {
    label: 'Northeast/Central Pacific',
    localPath: 'data/hurdat2-nepac.txt',
    firstLinePattern: /^(EP|CP)\d{6}\s*,/,
  },
};

export function extractHurdatLinks(html) {
  if (typeof html !== 'string') return [];
  const links = new Set();
  for (const match of html.matchAll(/href=["']([^"']+\.txt)["']/gi)) {
    const file = decodeURIComponent(match[1].split('/').pop() || '').trim();
    if (/^hurdat2-.+\.txt$/i.test(file)) links.add(file);
  }
  return [...links].sort();
}

export function parseHurdatFilename(file) {
  const name = String(file || '').trim();
  let match = name.match(/^hurdat2-1851-(\d{4})-(\d{6,8}[a-z]?)\.txt$/i);
  if (match) {
    return {
      basin: 'atlantic',
      file: name,
      endYear: Number(match[1]),
      revisionKey: revisionSortKey(match[2]),
    };
  }
  match = name.match(/^hurdat2-atl-1851-(\d{4})-(\d{6,8}[a-z]?)\.txt$/i);
  if (match) {
    return {
      basin: 'atlantic',
      file: name,
      endYear: Number(match[1]),
      revisionKey: revisionSortKey(match[2]),
    };
  }
  match = name.match(/^hurdat2-nepac-1949-(\d{4})-(\d{6,8}[a-z]?)\.txt$/i);
  if (match) {
    return {
      basin: 'nepac',
      file: name,
      endYear: Number(match[1]),
      revisionKey: revisionSortKey(match[2]),
    };
  }
  return null;
}

export function selectLatestHurdatFiles(html) {
  const candidates = extractHurdatLinks(html)
    .map(parseHurdatFilename)
    .filter(Boolean);
  const latest = {};
  for (const candidate of candidates) {
    const current = latest[candidate.basin];
    if (!current || compareHurdatCandidates(candidate, current) > 0) {
      latest[candidate.basin] = candidate;
    }
  }
  if (!latest.atlantic || !latest.nepac) {
    throw new Error(`Could not detect both current HURDAT2 files from NOAA directory listing. Found: ${Object.keys(latest).join(', ') || 'none'}`);
  }
  return latest;
}

export function normalizeHurdatText(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function revisionDateFromKey(revisionKey) {
  const normalized = String(revisionKey || '').slice(0, 8);
  if (!/^\d{8}$/.test(normalized)) {
    throw new Error(`Invalid HURDAT2 revision key: ${revisionKey}`);
  }
  return `${normalized.slice(0, 4)}-${normalized.slice(4, 6)}-${normalized.slice(6, 8)}`;
}

export function buildSourceManifest(results) {
  return {
    schema_version: 1,
    sources: results.map(result => ({
      id: result.key,
      basin: result.key === 'atlantic' ? 'AL' : 'EP',
      local_path: result.localPath,
      source_file: result.file,
      source_url: result.url,
      source_date: result.sourceDate,
      bytes: result.bytes,
      sha256: result.newSha256,
    })),
  };
}

export async function refreshHurdat2Files(options = {}) {
  const sourceUrl = options.sourceUrl || process.env.HURDAT2_SOURCE_URL || DEFAULT_SOURCE_URL;
  const apply = options.apply === true;
  const outputRoot = options.root || root;
  const minBytes = options.minBytes || 100_000;

  const directoryHtml = await fetchSource(sourceUrl);
  const latest = selectLatestHurdatFiles(directoryHtml);
  const results = [];
  const pendingWrites = [];

  for (const key of ['atlantic', 'nepac']) {
    const target = TARGETS[key];
    const candidate = latest[key];
    const url = new URL(candidate.file, sourceUrl).href;
    const downloaded = normalizeHurdatText(await fetchSource(url));
    validateHurdatText(downloaded, target, minBytes, candidate.file);

    const localPath = path.join(outputRoot, target.localPath);
    const current = normalizeHurdatText(await readFile(localPath, 'utf8'));
    const changed = current !== downloaded;
    pendingWrites.push({ localPath, downloaded, changed });
    results.push({
      key,
      label: target.label,
      file: candidate.file,
      url,
      localPath: target.localPath,
      changed,
      oldSha256: sha256(current),
      newSha256: sha256(downloaded),
      bytes: Buffer.byteLength(downloaded, 'utf8'),
      endYear: candidate.endYear,
      sourceDate: revisionDateFromKey(candidate.revisionKey),
    });
  }

  if (apply) {
    for (const pending of pendingWrites) {
      if (!pending.changed) continue;
      await writeFileAtomically(pending.localPath, pending.downloaded, 'utf8');
    }
    await writeFileAtomically(
      path.join(outputRoot, SOURCE_LOCK),
      `${JSON.stringify(buildSourceManifest(results), null, 2)}\n`,
      'utf8',
    );
  }

  return {
    sourceUrl,
    apply,
    changed: results.some(result => result.changed),
    results,
  };
}

/** What fetchSource returns when a conditional request finds the file unchanged. */
export const NOT_MODIFIED = Symbol('not modified');

function checkCachePath() {
  return process.env.HURDAT2_CHECK_CACHE || path.join(root, 'node_modules/.cache/hurricanemap/hurdat2-check.json');
}

/**
 * The reissue check without the 11 MB download on every run. A file the
 * listing names differently is a reissue on its name alone, so it is not
 * fetched. A file under the name the lock holds is fetched with the validators
 * NHC sent for it last time, which costs a 304 and no body while it is
 * unchanged. The validators are this clone's own, kept under node_modules.
 */
export async function checkHurdat2Reissue(options = {}) {
  const sourceUrl = options.sourceUrl || process.env.HURDAT2_SOURCE_URL || DEFAULT_SOURCE_URL;
  const minBytes = options.minBytes || 100_000;
  const cachePath = options.cachePath || checkCachePath();
  const latest = selectLatestHurdatFiles(await fetchSource(sourceUrl));
  const cache = await readFile(cachePath, 'utf8').then(JSON.parse, () => ({}));
  const results = [];
  for (const key of ['atlantic', 'nepac']) {
    const target = TARGETS[key];
    const candidate = latest[key];
    const url = new URL(candidate.file, sourceUrl).href;
    const result = { key, label: target.label, file: candidate.file, url, notModified: false };
    results.push(result);
    const held = options.lock.sources.find(source => source.id === key);
    if (held?.source_file !== candidate.file) continue;
    const cached = cache[url];
    const conditional = {};
    if (cached?.sha256 && cached.etag) conditional['if-none-match'] = cached.etag;
    if (cached?.sha256 && cached.lastModified) conditional['if-modified-since'] = cached.lastModified;
    let validators = {};
    const body = await fetchSource(url, response => {
      validators = { etag: response.headers.get('etag') || undefined, lastModified: response.headers.get('last-modified') || undefined };
      return response.text();
    }, conditional);
    if (body === NOT_MODIFIED) {
      result.newSha256 = cached.sha256;
      result.notModified = true;
      continue;
    }
    const text = normalizeHurdatText(body);
    validateHurdatText(text, target, minBytes, candidate.file);
    result.newSha256 = sha256(text);
    cache[url] = { ...validators, sha256: result.newSha256 };
  }
  try {
    await mkdir(path.dirname(cachePath), { recursive: true });
    await writeFileAtomically(cachePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
  } catch (error) {
    console.warn(`HURDAT2 check could not keep NHC's validators (${error.message}); the next check downloads the files again.`);
  }
  return results;
}

/** One line for each source file NHC has replaced since the lock was written. */
export function describeReissues(results, lock) {
  return results.flatMap(result => {
    const held = lock.sources.find(source => source.id === result.key);
    if (held?.source_file === result.file && held.sha256 === result.newSha256) return [];
    const change = held?.source_file === result.file
      ? `NHC changed ${result.file} without renaming it`
      : `NHC lists ${result.file}; this repository holds ${held?.source_file || 'no such file'}`;
    return [`${result.label}: ${change}.`];
  });
}

async function writeFileAtomically(filePath, contents, encoding) {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    await writeFile(temporaryPath, contents, encoding);
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

function compareHurdatCandidates(a, b) {
  if (a.endYear !== b.endYear) return a.endYear - b.endYear;
  return a.revisionKey.localeCompare(b.revisionKey);
}

function revisionSortKey(token) {
  const value = String(token || '').toLowerCase();
  const digits = value.match(/\d+/)?.[0] || '000000';
  const suffix = value.slice(digits.length);
  let dateKey = digits.padStart(8, '0');
  if (digits.length === 8) {
    const mm = digits.slice(0, 2);
    const dd = digits.slice(2, 4);
    const yyyy = digits.slice(4, 8);
    dateKey = `${yyyy}${mm}${dd}`;
  } else if (digits.length === 6) {
    const mm = digits.slice(0, 2);
    const dd = digits.slice(2, 4);
    const yy = Number(digits.slice(4, 6));
    const yyyy = yy >= 70 ? 1900 + yy : 2000 + yy;
    dateKey = `${yyyy}${mm}${dd}`;
  }
  return `${dateKey}${suffix}`;
}

/** NHC gave no usable answer, which says nothing about whether a file is new. */
export class SourceUnreachableError extends Error {}

export async function fetchSource(url, read = response => response.text(), conditional = {}) {
  let res;
  let body;
  try {
    res = await fetch(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (hurdat2 refresh)',
        ...conditional,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    body = res.status === 304 && Object.keys(conditional).length ? NOT_MODIFIED : await read(res);
  } catch (error) {
    throw new SourceUnreachableError(`Failed to fetch ${url}: ${error.cause?.code || error.message}`);
  }
  if (res.ok || body === NOT_MODIFIED) return body;
  // Any other refusal, a 404 above all, means the page moved and needs a person.
  const busy = res.status >= 500 || res.status === 429;
  throw new (busy ? SourceUnreachableError : Error)(`Failed to fetch ${url}: HTTP ${res.status}`);
}

function validateHurdatText(text, target, minBytes, file) {
  const byteLength = Buffer.byteLength(text, 'utf8');
  if (byteLength < minBytes) {
    throw new Error(`${file} looks too small for ${target.label} HURDAT2 (${byteLength} bytes).`);
  }
  const firstLine = text.split('\n').find(line => line.trim());
  if (!target.firstLinePattern.test(firstLine || '')) {
    throw new Error(`${file} does not look like ${target.label} HURDAT2; first line was: ${firstLine || '(empty)'}`);
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function parseArgs(argv) {
  const args = {
    apply: false,
    check: false,
    sourceUrl: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') args.apply = true;
    else if (arg === '--dry-run') args.apply = false;
    else if (arg === '--check') args.check = true;
    else if (arg === '--url') args.sourceUrl = argv[++i];
    else if (arg.startsWith('--url=')) args.sourceUrl = arg.slice('--url='.length);
    else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function printHelp() {
  console.log(`Usage: node scripts/refresh-hurdat2.mjs [--dry-run] [--check] [--apply] [--url URL]

Detects the latest NOAA HURDAT2 Atlantic and NE/NC Pacific text files,
downloads them, compares them with data/hurdat2-*.txt, and writes canonical
local files when --apply is supplied. --check exits 1 and names the file when
NOAA has a newer one than data/hurdat2-sources.json records, and exits
${GATE_SKIPPED_EXIT_CODE}, which the release gates count as skipped, when NOAA does not answer. It keeps
NOAA's validators under node_modules/.cache, so an unchanged file is not
downloaded twice.`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.check && args.apply) throw new Error('--check only looks; run --apply on its own.');
  if (args.check) {
    const lock = JSON.parse(await readFile(path.join(root, SOURCE_LOCK), 'utf8'));
    let results;
    try {
      results = await checkHurdat2Reissue({ sourceUrl: args.sourceUrl, lock });
    } catch (error) {
      if (!(error instanceof SourceUnreachableError)) throw error;
      console.log(`HURDAT2 reissue check skipped: NHC did not answer. ${error.message}`);
      process.exitCode = GATE_SKIPPED_EXIT_CODE;
      return;
    }
    const reissues = describeReissues(results, lock);
    if (reissues.length) throw new Error(`HURDAT2 has been reissued.\n${reissues.join('\n')}`);
    const fetched = results.filter(item => !item.notModified).length;
    console.log(`HURDAT2 reissue check ok (NHC still lists ${results.map(item => item.file).join(' and ')}; ${fetched ? `downloaded ${fetched} to compare` : 'not modified since the last check'})`);
    return;
  }
  const result = await refreshHurdat2Files(args);
  console.log(`HURDAT2 refresh ${result.apply ? 'apply' : 'dry-run'} complete (${result.changed ? 'changes detected' : 'no changes'}).`);
  for (const item of result.results) {
    const status = item.changed ? 'changed' : 'unchanged';
    console.log(`- ${item.label}: ${item.file} -> ${item.localPath} (${status}, ${item.bytes.toLocaleString()} bytes, ${item.newSha256.slice(0, 12)})`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
