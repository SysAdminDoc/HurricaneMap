#!/usr/bin/env node
/**
 * Builds data/provisional-season.json: the storms of the season HURDAT2 does not
 * hold yet, from provisional-storms.mjs and NHC's tracks.
 *
 *   node scripts/build-provisional-season.mjs [--retrieved-at YYYY-MM-DD] [--btk DIR] [--reports DIR]
 *   node scripts/build-provisional-season.mjs --check [--reports DIR]
 *
 * NHC replaces its advisories with a final report, storm by storm, for months
 * after a season. Its preliminary tracks stay as the advisories left them, so a
 * storm with a report takes its track from the file posted beside the report.
 *
 * --check asks NHC's report index which storms have a report, and fails with the
 * name of each one the layer does not use yet. --reports reads saved copies of
 * the index pages (tcr-atl.html, tcr-epac.html, tcr-cpac.html) and track files
 * instead, and --btk saved preliminary tracks.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { memberEndingWith, readDbf, readZip } from './gis-archive.mjs';
import { SEASON, STORMS } from './provisional-storms.mjs';
import { fetchSource, SourceUnreachableError } from './refresh-hurdat2.mjs';
import { GATE_SKIPPED_EXIT_CODE } from './run-gates.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAYER = path.join(root, 'data', 'provisional-season.json');
const BTK = 'https://ftp.nhc.noaa.gov/atcf/btk/';
const NHC = 'https://www.nhc.noaa.gov';
// NHC also has one XML index of every report, but it runs behind these pages: on
// 2026-12-24 it did not have Josephine's, which the Atlantic page did.
const INDEX_PAGES = { AL: 'atl', EP: 'epac', CP: 'cpac' };

const option = name => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? null : process.argv[index + 1];
};
const isUrl = text => /^https?:/.test(text);

/** A file from NHC, or the copy saved under `name` where --reports or --btk points. */
async function readNhc(place, url, name) {
  if (place && !isUrl(place)) return readFile(path.join(place, name));
  const { pathname, search } = new URL(url);
  return fetchSource(place ? new URL(pathname + search, place).href : url, async response => Buffer.from(await response.arrayBuffer()));
}

const degrees = text => {
  const match = /^(\d+)([NSEW])$/.exec(text);
  if (!match) throw new Error(`unreadable coordinate ${text}`);
  return (Number(match[1]) / 10) * ('SW'.includes(match[2]) ? -1 : 1);
};

/** One row per time: a fix repeats for each wind radius it reports. */
export function parseBestTrack(text) {
  const fixes = new Map();
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(',').map(cell => cell.trim());
    if (cells[4] !== 'BEST') continue;
    const [, y, m, d, h] = /^(\d{4})(\d{2})(\d{2})(\d{2})$/.exec(cells[2]);
    const t = `${y}-${m}-${d}T${h}:00Z`;
    if (!fixes.has(t)) fixes.set(t, [t, degrees(cells[6]), degrees(cells[7]), Number(cells[8]), Number(cells[9]) || null]);
  }
  if (fixes.size < 2) throw new Error('a best track needs at least two fixes');
  return [...fixes.values()];
}

/** The final report's own best track, from the shapefile NHC posts beside it. */
export function parseReportTrack(zip, id) {
  const { rows } = readDbf(memberEndingWith(readZip(zip), `${id.toLowerCase()}_pts.dbf`));
  if (rows.length < 2) throw new Error('a best track needs at least two fixes');
  return rows.map(row => {
    const [year, month, day] = [row.YEAR, row.MONTH, row.DAY].map(part => String(Number(part)).padStart(2, '0'));
    const t = `${year}-${month}-${day}T${row.HHMM.slice(0, 2)}:${row.HHMM.slice(2)}Z`;
    const fix = [t, ...[row.LAT, row.LON, row.INTENSITY].map(Number), Number(row.MSLP) || null];
    if (!Number.isFinite(Date.parse(t)) || !fix.slice(1, 4).every(Number.isFinite)) throw new Error(`${id}: unreadable fix ${JSON.stringify(row)}`);
    return fix;
  });
}

/** Every storm on one of NHC's season pages, with its report and track once posted. */
export function parseReportIndex(html, basin, season) {
  if (!html.includes(`<title>${season} `)) throw new Error(`NHC's ${INDEX_PAGES[basin]} report page is not for ${season}`);
  const links = [...html.matchAll(/href=["']([^"']+)["']/g)].map(([, href]) => new URL(href, NHC).href);
  const storms = new Map();
  for (const [, cell] of html.matchAll(/<tr>\s*<td>([\s\S]*?)<\/td>/g)) {
    // The Central Pacific page writes "(CP) 1", and repeats storms from the east as "(EP) 6".
    const match = /^(?:\((\w\w)\) )?(\d+)$/.exec(cell.replace(/<[^>]*>|\*/g, '').trim());
    if (!match || (match[1] && match[1] !== basin)) continue;
    const id = `${basin}${match[2].padStart(2, '0')}${season}`;
    storms.set(id, {
      report: links.find(link => link.startsWith(`${NHC}/data/tcr/${id}_`) && link.endsWith('.pdf')) || null,
      track: links.find(link => link === `${NHC}/gis/best_track/${id.toLowerCase()}_best_track.zip`) || null,
    });
  }
  return storms;
}

async function readReportIndex(storms, season) {
  const basins = [...new Set(storms.map(({ id }) => id.slice(0, 2)))];
  const pages = await Promise.all(basins.map(async basin => {
    const page = INDEX_PAGES[basin];
    const html = await readNhc(option('reports'), `${NHC}/data/tcr/index.php?season=${season}&basin=${page}`, `tcr-${page}.html`);
    return [...parseReportIndex(html.toString('utf8'), basin, season)];
  }));
  return new Map(pages.flat());
}

/** One line for each storm that does not show what its posted report says. */
export function unusedReports(storms, index) {
  return storms.flatMap(({ id, name, source, landfalls, impact, track_source: track }) => {
    const posted = index.get(id);
    if (!posted) throw new Error(`${name}: NHC's report index does not list ${id}, so the page may have changed`);
    if (!posted.report) return source.kind === 'report' ? [`${name}: the layer cites ${source.url}, which NHC's index does not list.`] : [];
    const events = [...landfalls, impact].filter(Boolean);
    if (source.url !== posted.report || events.some(event => event.values_from !== 'report')) {
      return [`${name}: ${posted.report} is posted, and the layer does not use it yet.`];
    }
    return posted.track && track.url !== posted.track ? [`${name}: ${posted.track} is posted, and the layer still shows the preliminary track.`] : [];
  });
}

/** Why an event cannot have come from the source it names, or null. */
export function eventMismatch(event, track) {
  const time = Date.parse(event.t);
  const fix = track.find(([t]) => Date.parse(t) === time);
  // NHC's track file leaves out rows that fall off the hour, so a landfall whose
  // values are still the advisory's can only be caught by the row it doesn't name.
  const row = `${event.t.slice(8, 10)}/${event.t.slice(11, 13)}${event.t.slice(14, 16)}`;
  if (event.values_from === 'report' && !event.report_row?.endsWith(` ${row}`)) return `${event.t} does not name row ${row} of the report's table`;
  // A report's table and its track file are the same analysis, so a shared time
  // has shared values. An advisory's are an estimate, and only have to be near.
  if (event.values_from === 'report' && fix) {
    const [, lat, lon, wind, pres] = fix;
    const same = event.lat === lat && event.lon === lon && event.wind === wind && (event.pres ?? pres) === pres;
    return same ? null : `${event.t} is ${lat}, ${lon} at ${wind} kt and ${pres} mb in the report`;
  }
  const [first, last] = [track[0][0], track.at(-1)[0]].map(t => Date.parse(t));
  const near = track.filter(([t]) => Math.abs(Date.parse(t) - time) <= 6 * 3_600_000);
  return time >= first && time <= last && near.some(([, lat, lon]) => Math.hypot(lat - event.lat, lon - event.lon) < 2.5)
    ? null
    : `${event.t} is not on its track`;
}

const UPDATE = 'Copy each report\'s values into scripts/provisional-storms.mjs, then run node scripts/build-provisional-season.mjs.';

async function build() {
  const index = await readReportIndex(STORMS, SEASON);
  const storms = STORMS.map(({ id, name, source, landfalls = [], impact = null }) => {
    const sourced = event => event && { ...event, values_from: source.kind };
    const reportTrack = source.kind === 'report' && index.get(id)?.track;
    return {
      id,
      name,
      source,
      landfalls: landfalls.map(sourced),
      impact: sourced(impact),
      track_source: reportTrack ? { kind: 'report', url: reportTrack } : { kind: 'preliminary', url: `${BTK}b${id.toLowerCase()}.dat` },
    };
  });
  const unused = unusedReports(storms, index);
  if (unused.length) throw new Error(`The layer was not written.\n${unused.join('\n')}\n${UPDATE}`);
  for (const storm of storms) {
    const { kind, url } = storm.track_source;
    const file = await readNhc(option(kind === 'report' ? 'reports' : 'btk'), url, path.posix.basename(url));
    storm.track = kind === 'report' ? parseReportTrack(file, storm.id) : parseBestTrack(file.toString('latin1'));
    // A transcribed value that the storm's own track cannot reach is a typo.
    for (const event of [...storm.landfalls, storm.impact].filter(Boolean)) {
      const mismatch = eventMismatch(event, storm.track);
      if (mismatch) throw new Error(`${storm.name}: ${mismatch}`);
    }
  }
  const retrieved = option('retrieved-at') || new Date().toISOString().slice(0, 10);
  const head = { schema_version: 1, season: SEASON, retrieved_at: retrieved, tracks: BTK, reports: `${NHC}/data/tcr/` };
  const body = storms.map(({ track, ...storm }) =>
    `    ${JSON.stringify(storm).slice(0, -1)},"track":[\n${track.map(fix => `      ${JSON.stringify(fix)}`).join(',\n')}\n    ]}`);
  const json = `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "storms": [\n${body.join(',\n')}\n  ]\n}\n`;
  JSON.parse(json);
  await writeFile(LAYER, json);
  console.log(`provisional season ${SEASON}: ${storms.length} storms, ${storms.reduce((sum, storm) => sum + storm.landfalls.length, 0)} landfalls, final reports used for ${
    storms.filter(storm => storm.source.kind === 'report').length} storms`);
}

async function check() {
  const { season, storms } = JSON.parse(await readFile(LAYER, 'utf8'));
  let index;
  try {
    index = await readReportIndex(storms, season);
  } catch (error) {
    if (!(error instanceof SourceUnreachableError)) throw error;
    console.log(`final report check skipped: NHC did not answer. ${error.message}`);
    process.exitCode = GATE_SKIPPED_EXIT_CODE;
    return;
  }
  const unused = unusedReports(storms, index);
  if (unused.length) throw new Error(`The provisional layer is behind NHC's final reports.\n${unused.join('\n')}\n${UPDATE}`);
  const names = posted => storms.filter(({ id }) => Boolean(index.get(id).report) === posted).map(({ name }) => name).join(', ') || 'none';
  console.log(`final report check ok (used: ${names(true)}; not posted yet: ${names(false)})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (process.argv.includes('--check') ? check() : build()).catch(error => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}
