// One page per coastal county: the landfalls inside it and every storm that
// passed near its center of population. Built alongside the city pages, with
// the same pass and return-period functions.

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
  stormSlug,
} from './build-storm-pages.mjs';

// Older HURDAT2 positions are rounded to a tenth of a degree (about 7 miles)
// and the boundary is simplified, so a landfall up to this far off the coast
// still belongs to the nearest county.
const COAST_SNAP_KM = 30;
const KM_PER_DEGREE = 111.32;

export function countySlug(county) {
  return county.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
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

const RADIUS_MI = Math.round(kmToMi(CITY_RADIUS_KM));

function fullName(county) {
  return county.name.replace(/, [A-Z]{2}$/, `, ${county.state}`);
}

function summary(county, landfalls, passes, periods) {
  const name = fullName(county);
  const hurricanes = landfalls.filter(row => row.category >= 1).length;
  const ashore = landfalls.length
    ? `${landfalls.length === 1 ? '1 storm' : `${landfalls.length} storms`} came ashore in ${name} from ${periods.from} to ${periods.to}, ${hurricanes === landfalls.length ? (landfalls.length === 1 ? 'a hurricane' : 'all of them hurricanes') : `${hurricanes || 'none'} of them at hurricane strength`}.`
    : `No storm on record came ashore in ${name} from ${periods.from} to ${periods.to}.`;
  return `${ashore} ${passes.length} passed within ${RADIUS_MI} miles of its center of population.`;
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
    <div><dt>Center of population (2020)</dt><dd>${escapeHtml(`${county.lat.toFixed(4)}, ${county.lon.toFixed(4)}`)}</dd></div>
    <div><dt>Population (2020)</dt><dd>${escapeHtml(county.population_2020.toLocaleString('en-US'))}</dd></div>
  </dl>

  <h2>Landfalls</h2>
  <p>A landfall counts here when the storm's center crossed the coast inside the county's boundary. Wind is the estimate at that moment.</p>
  <div class="table-scroll">
${landfallTable(county, landfalls, stormsById)}
  </div>

  <h2>How often a hurricane passes nearby</h2>
  <p>Measured from the county's 2020 center of population, so a storm that stayed offshore or came ashore next door still counts.</p>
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
</footer>
</body>
</html>
`;
}

function renderCountyIndex(entries, context) {
  const { revisionDate, appVersion } = context;
  const url = `${SITE}counties/`;
  const states = [...new Set(entries.map(entry => entry.state))];
  const description = `Hurricane landfalls and nearby passes for ${entries.length} coastal counties in ${states.join(', ')}.`;
  const sections = states.map(state => `  <h2>${escapeHtml(state)}</h2>
  <ul class="storm-index">
${entries.filter(entry => entry.state === state).map(entry => `    <li><a href="${escapeHtml(entry.slug)}/">${escapeHtml(entry.name)}</a> <span>${escapeHtml(entry.landfalls === 1 ? '1 landfall' : `${entry.landfalls} landfalls`)}</span></li>`).join('\n')}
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
  <p>${escapeHtml(description)} Florida is the first state.</p>
${sections}
</main>
<footer><p>Source: NOAA HURDAT2 best track, revision ${escapeHtml(revisionDate)}. County data from the U.S. Census Bureau. Generated for HurricaneMap ${escapeHtml(appVersion)}.</p></footer>
</body>
</html>
`;
}

/** The county pages and their index, as files for the city page build to write. */
export function buildCountyFiles({ countyData, storms, landfalls, lastYear, context }) {
  const counties = countyData.counties;
  const stormsById = new Map(storms.map(storm => [storm.id, storm]));
  const sorted = [...landfalls].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  const byCounty = assignLandfalls(counties, sorted, countyData.coordinate_scale);
  const files = [];
  const entries = [];
  for (const county of counties) {
    const passes = cityPasses(county, storms);
    const periods = computeCityReturnPeriods(county, storms, lastYear);
    const rows = byCounty.get(county.geoid);
    const slug = countySlug(county);
    entries.push({ slug, name: county.name.replace(/, [A-Z]{2}$/, ''), state: county.state, landfalls: rows.length });
    files.push({ path: path.join('counties', slug, 'index.html'), body: renderCountyPage(county, rows, passes, periods, context, stormsById) });
  }
  files.push({ path: path.join('counties', 'index.html'), body: renderCountyIndex(entries, context) });
  return { files, entries };
}
