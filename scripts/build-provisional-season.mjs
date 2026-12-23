#!/usr/bin/env node
/**
 * Builds data/provisional-season.json: the storms of the season HURDAT2 does not
 * hold yet, from NHC's preliminary best tracks.
 *
 *   node scripts/build-provisional-season.mjs [--retrieved-at YYYY-MM-DD] [--btk DIR]
 *
 * The landfalls below are transcribed from the NHC product each one links to.
 * The preliminary tracks carry six-hourly fixes and no landfall records, and the
 * operational bulletins are text. When a final report replaces a bulletin, update
 * the entry and its source. When NHC adds the season to HURDAT2 the map stops
 * showing this file, and SEASON and STORMS move on to the next one.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BTK = 'https://ftp.nhc.noaa.gov/atcf/btk/';
const ARCHIVE = 'https://www.nhc.noaa.gov/archive/2026/';
const REPORTS = 'https://www.nhc.noaa.gov/data/tcr/';
const SEASON = 2026;

const STORMS = [
  {
    id: 'AL012026',
    name: 'Arthur',
    source: { kind: 'report', url: `${REPORTS}AL012026_Arthur.pdf` },
    // "the best track does not include a landfall point as the center generally
    // straddled the Upper Texas coast."
    impact: { kind: 'straddled', state: 'Texas', t: '2026-06-17T18:00:00Z', lat: 28.8, lon: -96.1, wind: 40 },
  },
  {
    id: 'AL022026',
    name: 'Bertha',
    source: { kind: 'report', url: `${REPORTS}AL022026_Bertha.pdf` },
    landfalls: [
      { t: '2026-07-22T19:00:00Z', lat: 29.9, lon: -89.4, wind: 40, pres: 1000, state: 'Louisiana', place: 'St. Bernard Parish' },
      { t: '2026-07-23T10:45:00Z', lat: 29.6, lon: -92.2, wind: 40, pres: 1003, state: 'Louisiana', place: 'Vermilion Parish' },
    ],
  },
  {
    id: 'AL052026',
    name: 'Edouard',
    source: { kind: 'bulletin', url: `${ARCHIVE}al05/al052026.update.09011924.shtml` },
    landfalls: [
      { t: '2026-09-01T19:20:00Z', lat: 29.7, lon: -93.8, wind: 50, pres: 996, state: 'Louisiana', place: 'Johnson Bayou' },
    ],
  },
  {
    id: 'AL092026',
    name: 'Isaias',
    source: { kind: 'bulletin', url: `${ARCHIVE}al09/al092026.update.10100129.shtml` },
    landfalls: [
      { t: '2026-10-10T01:30:00Z', lat: 30.4, lon: -86.5, wind: 90, pres: 971, state: 'Florida', place: 'Destin' },
    ],
  },
  // Closest approach and warnings as NHC's advisory nearest the time gave them.
  {
    id: 'CP012026',
    name: 'Lala',
    source: { kind: 'advisory', url: `${ARCHIVE}cp01/cp012026.public.015.shtml` },
    impact: { kind: 'passed', state: 'Hawaii', t: '2026-08-16T03:00:00Z', lat: 18.7, lon: -156.0, wind: 70, miles: 30, place: 'South Point', warning: 'hurricane', area: 'Hawaii County' },
  },
  {
    id: 'EP122026',
    name: 'Lowell',
    source: { kind: 'advisory', url: `${ARCHIVE}ep12/ep122026.public.049.shtml` },
    impact: { kind: 'passed', state: 'Hawaii', t: '2026-09-08T09:00:00Z', lat: 21.9, lon: -160.8, wind: 95, miles: 90, place: 'Lihue', warning: 'hurricane', area: 'Kauai County' },
  },
  {
    id: 'EP152026',
    name: 'Nolo',
    source: { kind: 'advisory', url: `${ARCHIVE}ep15/ep152026.public.024.shtml` },
    impact: { kind: 'passed', state: 'Hawaii', t: '2026-09-26T15:00:00Z', lat: 16.9, lon: -155.5, wind: 90, miles: 145, place: 'South Point', warning: 'tropical-storm', area: 'Hawaii County' },
  },
];

const option = name => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? null : process.argv[index + 1];
};

async function readTrack(id) {
  const file = `b${id.toLowerCase()}.dat`;
  if (option('btk')) return readFile(path.join(option('btk'), file), 'latin1');
  const response = await fetch(BTK + file, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${file}: ${response.status}`);
  return response.text();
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

async function main() {
  const storms = [];
  for (const { id, name, source, landfalls = [], impact = null } of STORMS) {
    const track = parseBestTrack(await readTrack(id));
    const [first, last] = [track[0][0], track.at(-1)[0]].map(t => Date.parse(t));
    // A transcribed landfall that the storm's own track cannot reach is a typo.
    for (const event of [...landfalls, ...(impact?.t ? [impact] : [])]) {
      const time = Date.parse(event.t);
      const near = track.filter(([t]) => Math.abs(Date.parse(t) - time) <= 6 * 3_600_000);
      if (time < first || time > last || !near.some(([, lat, lon]) => Math.hypot(lat - event.lat, lon - event.lon) < 2.5)) {
        throw new Error(`${name}: ${event.t} is not on its track`);
      }
    }
    storms.push({ id, name, source, landfalls, impact, track });
  }
  const retrieved = option('retrieved-at') || new Date().toISOString().slice(0, 10);
  const head = { schema_version: 1, season: SEASON, retrieved_at: retrieved, tracks: BTK };
  const body = storms.map(({ track, ...storm }) =>
    `    ${JSON.stringify(storm).slice(0, -1)},"track":[\n${track.map(fix => `      ${JSON.stringify(fix)}`).join(',\n')}\n    ]}`);
  const json = `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "storms": [\n${body.join(',\n')}\n  ]\n}\n`;
  JSON.parse(json);
  await writeFile(path.join(root, 'data', 'provisional-season.json'), json);
  console.log(`provisional season ${SEASON}: ${storms.length} storms, ${storms.reduce((sum, storm) => sum + storm.landfalls.length, 0)} landfalls`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
