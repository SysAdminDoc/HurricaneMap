// One page per county that a storm came ashore in or passed near: the
// landfalls inside it and every storm that passed near its center of
// population. Puerto Rico's municipios and the Virgin Islands districts all get
// one. Built alongside the city pages, with the same pass and return-period
// functions.

import path from 'node:path';

import { CITY_RADIUS_KM, computeCityReturnPeriods, kmToMi } from '../src/metrics.js';
import { RETURN_PERIOD_NOTE, cityPasses, formatWind, mapLink, passTable, returnPeriodTable } from './build-city-pages.mjs';
import {
  PAGE_CSS,
  SITE,
  categoryLabel,
  displayName,
  escapeHtml,
  escapeJsonLd,
  formatUtc,
  reportErrorLine,
  stormSlug,
} from './build-storm-pages.mjs';

// Older HURDAT2 positions are rounded to a tenth of a degree (about 7 miles)
// and the boundary is simplified, so a landfall up to this far off the coast
// still belongs to the nearest county.
const COAST_SNAP_KM = 30;
const KM_PER_DEGREE = 111.32;
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Every municipio and district gets a page, whatever passed near it.
const ALWAYS_LISTED = new Set(['Puerto Rico', 'U.S. Virgin Islands']);
// The East Pacific record starts in 1949, and most storms that reach these
// states come from it, so their counts start there for both basins, as the
// Hawaii and California city pages do.
const PACIFIC_RECORD_STATES = new Set([
  'Alaska', 'Arizona', 'California', 'Colorado', 'Hawaii', 'Idaho', 'Montana', 'Nevada', 'New Mexico',
  'Oregon', 'Utah', 'Washington', 'Wyoming',
]);
export const PACIFIC_RECORD_START = 1949;
// The landfall and pass lists cover the whole record, whatever year the counts start.
const RECORD_START = 1851;

export function countySlug(county) {
  return county.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// A storm can only pass within CITY_RADIUS_KM of a place if one of its fixes
// lies within that radius plus half its longest segment, so a county skips the
// exact test for every storm with no fix that close: over 2,000 counties the
// exact test alone took a minute. The flat-earth distance and the margin keep
// the check loose, never tight.
const REACH_MARGIN = 1.2;
const REACH_SLACK_KM = 20;

function flatKm(latA, lonA, latB, lonB) {
  const dx = (lonB - lonA) * Math.cos(((latA + latB) * Math.PI) / 360);
  return Math.hypot(dx, latB - latA) * KM_PER_DEGREE;
}

function stormReach(storms) {
  return storms.map(storm => {
    const fixes = [...(storm.track || []), ...(storm.us_landfalls || [])].filter(point => Number.isFinite(point?.lat) && Number.isFinite(point?.lon));
    if (!fixes.length) return null;
    let longest = 0;
    const track = storm.track || [];
    for (let i = 1; i < track.length; i++) {
      const [a, b] = [track[i - 1], track[i]];
      if ([a?.lat, a?.lon, b?.lat, b?.lon].every(Number.isFinite)) longest = Math.max(longest, flatKm(a.lat, a.lon, b.lat, b.lon));
    }
    const km = (CITY_RADIUS_KM + longest / 2) * REACH_MARGIN + REACH_SLACK_KM;
    const lats = fixes.map(fix => fix.lat);
    const lons = fixes.map(fix => fix.lon);
    const pad = km / KM_PER_DEGREE;
    const south = Math.min(...lats) - pad;
    const north = Math.max(...lats) + pad;
    const widen = pad / Math.max(0.05, Math.cos((Math.min(89, Math.max(Math.abs(south), Math.abs(north))) * Math.PI) / 180));
    return { fixes, km, south, north, west: Math.min(...lons) - widen, east: Math.max(...lons) + widen };
  });
}

function stormsNear(place, storms, reach) {
  return storms.filter((storm, index) => {
    const entry = reach[index];
    if (!entry) return true;
    if (place.lat < entry.south || place.lat > entry.north || place.lon < entry.west || place.lon > entry.east) return false;
    return entry.fixes.some(fix => flatKm(place.lat, place.lon, fix.lat, fix.lon) <= entry.km);
  });
}

function rings(county, scale) {
  return [...county.rings, ...(county.landfall_rings || [])].map(ring => {
    const points = [];
    for (let i = 0; i < ring.length; i += 2) points.push([ring[i] / scale, ring[i + 1] / scale]);
    return points;
  });
}

/** Even-odd test over every ring, so islands count and holes don't. */
function inside(lat, lon, shape) {
  let hit = false;
  for (const ring of shape) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ay, ax] = ring[i];
      const [by, bx] = ring[j];
      if ((ay > lat) !== (by > lat) && lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax) hit = !hit;
    }
  }
  return hit;
}

function distanceKm(lat, lon, shape) {
  const scaleX = Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (const ring of shape) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = (ring[j][1] - lon) * scaleX; const ay = ring[j][0] - lat;
      const bx = (ring[i][1] - lon) * scaleX; const by = ring[i][0] - lat;
      const dx = bx - ax; const dy = by - ay;
      const along = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
      best = Math.min(best, Math.hypot(ax + along * dx, ay + along * dy) * KM_PER_DEGREE);
    }
  }
  return best;
}

/** The county each landfall came ashore in, or nothing for an inland county. */
export function assignLandfalls(counties, landfalls, scale) {
  const shapes = counties.map(county => rings(county, scale));
  const byCounty = new Map(counties.map(county => [county.geoid, []]));
  for (const landfall of landfalls) {
    const candidates = counties.map((county, index) => ({ county, index })).filter(({ county }) => county.state === landfall.state);
    if (!candidates.length) continue;
    let match = candidates.find(({ index }) => inside(landfall.lat, landfall.lon, shapes[index]));
    if (!match) {
      const nearest = candidates
        .map(entry => ({ ...entry, km: distanceKm(landfall.lat, landfall.lon, shapes[entry.index]) }))
        .sort((a, b) => a.km - b.km)[0];
      if (nearest.km <= COAST_SNAP_KM) match = nearest;
    }
    if (match) byCounty.get(match.county.geoid).push(landfall);
  }
  return byCounty;
}

/**
 * The counties that get a page, with what goes on it. A landfall that finds no
 * county stops the build: its county has no outline in coastal-counties.json,
 * which build_coastal_counties.py fixes once it sees the new landfall.
 */
export function countyPageList({ countyData, storms, landfalls, lastYear }) {
  const sorted = [...landfalls].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  const byCounty = assignLandfalls(countyData.counties, sorted, countyData.coordinate_scale);
  const placed = new Set([...byCounty.values()].flat());
  const covered = new Set(countyData.counties.map(county => county.state));
  const lost = sorted.filter(landfall => covered.has(landfall.state) && !placed.has(landfall));
  if (lost.length) {
    throw new Error(`${lost.length} landfall(s) found no county, first ${lost[0].storm_id} at ${lost[0].lat}, ${lost[0].lon} in ${lost[0].state}; rerun scripts/build_coastal_counties.py`);
  }
  const reach = stormReach(storms);
  const pages = [];
  for (const county of countyData.counties) {
    const nearby = stormsNear(county, storms, reach);
    const passes = cityPasses(county, nearby);
    const rows = byCounty.get(county.geoid);
    if (!rows.length && !passes.length && !ALWAYS_LISTED.has(county.state)) continue;
    const place = PACIFIC_RECORD_STATES.has(county.state) ? { ...county, recordStart: PACIFIC_RECORD_START } : county;
    // Only the storms that passed can count, so the second pass test runs on those alone.
    const passed = new Set(passes.map(pass => pass.id));
    const periods = computeCityReturnPeriods(place, nearby.filter(storm => passed.has(storm.id)), lastYear);
    pages.push({ county, landfalls: rows, passes, periods, slug: countySlug(county) });
  }
  return pages;
}

const RADIUS_MI = Math.round(kmToMi(CITY_RADIUS_KM));

function fullName(county) {
  return county.name.replace(/, [A-Z]{2}$/, `, ${county.state}`);
}

function centerName(county) {
  return county.center === 'geographic' ? 'geographic center' : 'center of population';
}

function summary(county, landfalls, passes, periods) {
  const name = fullName(county);
  const hurricanes = landfalls.filter(row => row.category >= 1).length;
  const ashore = landfalls.length
    ? `${landfalls.length === 1 ? '1 storm' : `${landfalls.length} storms`} came ashore in ${name} from ${RECORD_START} to ${periods.to}, ${hurricanes === landfalls.length ? (landfalls.length === 1 ? 'a hurricane' : 'all of them hurricanes') : `${hurricanes || 'none'} of them at hurricane strength`}.`
    : `No storm on record came ashore in ${name} from ${RECORD_START} to ${periods.to}.`;
  return `${ashore} ${passes.length} passed within ${RADIUS_MI} miles of its ${centerName(county)}.`;
}

function landfallTable(county, landfalls, stormsById) {
  if (!landfalls.length) return '    <p>No landfall on record.</p>';
  const rows = landfalls.map(row => {
    const storm = stormsById.get(row.storm_id);
    const label = storm ? displayName(storm) : `${row.name} (${row.year})`;
    return `      <tr>
        <td>${escapeHtml(formatUtc(row.t))}</td>
        <td>${storm ? `<a href="../../storms/${escapeHtml(stormSlug(storm))}/">${escapeHtml(label)}</a>` : escapeHtml(label)}</td>
        <td>${escapeHtml(categoryLabel(row.category))}${row.inferred ? ' (inferred)' : ''}</td>
        <td>${escapeHtml(formatWind(row.wind))}</td>
      </tr>`;
  }).join('\n');
  return `    <table>
      <caption>Landfalls in ${escapeHtml(fullName(county))}, oldest first</caption>
      <thead>
        <tr><th scope="col">Landfall (UTC)</th><th scope="col">Storm</th><th scope="col">Category at landfall</th><th scope="col">Wind at landfall</th></tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>`;
}

function renderCountyPage(county, landfalls, passes, periods, context, stormsById) {
  const { revisionDate, appVersion } = context;
  const url = `${SITE}counties/${countySlug(county)}/`;
  const name = fullName(county);
  const title = `Hurricanes in ${name}`;
  const description = summary(county, landfalls, passes, periods);
  const link = mapLink(county, passes, county.state);
  const latest = landfalls.at(-1);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: `Hurricane landfalls and passes for ${name}`,
    description,
    url,
    spatialCoverage: {
      '@type': 'Place',
      name,
      geo: { '@type': 'GeoCoordinates', latitude: county.lat, longitude: county.lon },
    },
    creator: { '@type': 'Organization', name: 'NOAA National Hurricane Center' },
    isBasedOn: 'https://www.nhc.noaa.gov/data/#hurdat',
    license: 'https://github.com/SysAdminDoc/HurricaneMap/blob/main/LICENSE.md',
    version: appVersion,
  };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(title)} | HurricaneMap</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(url)}">
<meta property="og:type" content="article">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(url)}">
<script type="application/ld+json">${escapeJsonLd(jsonLd)}</script>
<style>${PAGE_CSS}</style>
</head>
<body>
<header><a href="../../">HurricaneMap</a> <span aria-hidden="true">·</span> <a href="../">All counties</a> <span aria-hidden="true">·</span> <a href="../../cities/">By city</a></header>
<main>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(description)}</p>
  <dl class="facts">
    <div><dt>Landfalls in the county</dt><dd>${escapeHtml(landfalls.length)}</dd></div>
    <div><dt>Most recent landfall</dt><dd>${latest ? escapeHtml(`${latest.name === 'UNNAMED' ? 'Unnamed' : latest.name[0] + latest.name.slice(1).toLowerCase()} (${latest.year})`) : 'None recorded'}</dd></div>
    <div><dt>Storms within ${RADIUS_MI} miles</dt><dd>${escapeHtml(passes.length)}</dd></div>
    <div><dt>Hurricane-strength passes</dt><dd>${escapeHtml(passes.filter(pass => pass.category >= 1).length)}</dd></div>
    <div><dt>${county.center === 'geographic' ? 'Geographic center' : 'Center of population (2020)'}</dt><dd>${escapeHtml(`${county.lat.toFixed(4)}, ${county.lon.toFixed(4)}`)}</dd></div>${county.population_2020 == null ? '' : `
    <div><dt>Population (2020)</dt><dd>${escapeHtml(county.population_2020.toLocaleString('en-US'))}</dd></div>`}
  </dl>

  <h2>Landfalls</h2>
  <p>A landfall counts here when the storm's center crossed the coast inside the county's boundary. Wind is the estimate at that moment.</p>
  <div class="table-scroll">
${landfallTable(county, landfalls, stormsById)}
  </div>

  <h2>How often a hurricane passes nearby</h2>
  <p>${county.center === 'geographic'
    ? 'Measured from the middle of its outline, because the Census Bureau publishes no 2020 center of population for it'
    : 'Measured from the county\'s 2020 center of population'}, so a storm that stayed offshore or came ashore next door still counts.${periods.from > RECORD_START
    ? ` Counts start in ${periods.from}, when the East Pacific record begins, so a storm listed below from before then is not counted.`
    : ''}</p>
  <div class="table-scroll">
${returnPeriodTable(county, periods)}
  </div>
  <p>${RETURN_PERIOD_NOTE}</p>

  <h2>Every storm within ${RADIUS_MI} miles</h2>
  <div class="table-scroll">
${passTable(county, passes)}
  </div>

  <p><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></p>
</main>
<footer>
  <p>Source: NOAA HURDAT2 best track, revision ${escapeHtml(revisionDate)}. County boundaries and centers of population from the U.S. Census Bureau. Generated for HurricaneMap ${escapeHtml(appVersion)}.</p>
  <p>Distances are measured to the nearest point on the interpolated best track, which is itself an estimate. <a href="../../methods/">Why numbers differ from other sources</a>.</p>
${reportErrorLine({ url, subject: county.name, revisionDate, appVersion })}</footer>
</body>
</html>
`;
}

// Thirty-nine states, the District of Columbia, Puerto Rico and the U.S. Virgin Islands.
const NOT_STATES = [['District of Columbia', 'the District of Columbia'], ['Puerto Rico', 'Puerto Rico'], ['U.S. Virgin Islands', 'the U.S. Virgin Islands']];

function whereListed(states) {
  const others = NOT_STATES.filter(([name]) => states.includes(name)).map(([, phrase]) => phrase);
  const count = states.length - others.length;
  const parts = [`${count} ${count === 1 ? 'state' : 'states'}`, ...others];
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

function renderCountyIndex(entries, context) {
  const { revisionDate, appVersion } = context;
  const url = `${SITE}counties/`;
  const states = [...new Set(entries.map(entry => entry.state))].sort(byCodeUnit);
  const description = `Hurricane landfalls and nearby passes for ${entries.length.toLocaleString('en-US')} counties, parishes, municipios and districts in ${whereListed(states)}.`;
  const sections = states.map(state => `  <h2>${escapeHtml(state)}</h2>
  <ul class="storm-index">
${entries.filter(entry => entry.state === state).sort((a, b) => byCodeUnit(a.name, b.name)).map(entry => `    <li><a href="${escapeHtml(entry.slug)}/">${escapeHtml(entry.name)}</a> <span>${escapeHtml(entry.landfalls === 1 ? '1 landfall' : `${entry.landfalls} landfalls`)}</span></li>`).join('\n')}
  </ul>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Hurricane history by county | HurricaneMap</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(url)}">
<meta property="og:type" content="website">
<meta property="og:title" content="Hurricane history by county | HurricaneMap">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(url)}">
<style>${PAGE_CSS}</style>
</head>
<body>
<header><a href="../">HurricaneMap</a> <span aria-hidden="true">·</span> <a href="../cities/">By city</a> <span aria-hidden="true">·</span> <a href="../storms/">All storms</a></header>
<main>
  <h1>Hurricane history by county</h1>
  <p>${escapeHtml(description)} A county is listed when a storm came ashore in it or passed within ${RADIUS_MI} miles of its center. Every municipio in Puerto Rico and every district in the U.S. Virgin Islands is listed.</p>
${sections}
</main>
<footer><p>Source: NOAA HURDAT2 best track, revision ${escapeHtml(revisionDate)}. County data from the U.S. Census Bureau. Generated for HurricaneMap ${escapeHtml(appVersion)}.</p></footer>
</body>
</html>
`;
}

/** The county pages and their index, as files for the city page build to write. */
export function buildCountyFiles({ countyData, storms, landfalls, lastYear, context }) {
  const stormsById = new Map(storms.map(storm => [storm.id, storm]));
  const files = [];
  const entries = [];
  const seen = new Map();
  for (const { county, landfalls: rows, passes, periods, slug } of countyPageList({ countyData, storms, landfalls, lastYear })) {
    if (seen.has(slug)) throw new Error(`county slug collision: ${slug} is claimed by ${seen.get(slug)} and ${county.name}`);
    seen.set(slug, county.name);
    entries.push({ slug, name: county.name.replace(/, [A-Z]{2}$/, ''), state: county.state, landfalls: rows.length });
    files.push({ path: path.join('counties', slug, 'index.html'), body: renderCountyPage(county, rows, passes, periods, context, stormsById) });
  }
  files.push({ path: path.join('counties', 'index.html'), body: renderCountyIndex(entries, context) });
  return { files, entries };
}
