// One static page per coastal city.
//
// "How often does a hurricane hit my town" is the question a resident actually
// asks, and it is the one this project already answers in the storm panel and
// nowhere a search engine can reach. These pages are that answer at an address:
// the return periods the app computes, and the chronological record they were
// computed from, with no JavaScript involved.
//
// Output is deterministic for the same reason the storm pages are: nothing here
// reads the clock. The revision and access dates both come from
// data/metadata.json, so regenerating on a clean tree produces identical bytes.

import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { presentReturnPeriod, presentWindWithKnots } from '../src/metric-presenters.js';
import { CITY_RADIUS_KM, COASTAL_CITIES, computeCityReturnPeriods, kmToMi, passThroughCircle } from '../src/metrics.js';
import { decodeNearbyPasses, getCoverageYearRange } from '../src/data.js';
import {
  PAGE_CSS,
  SITE,
  categoryLabel,
  citySlug,
  displayName,
  escapeHtml,
  escapeJsonLd,
  formatUtc,
  labelScrollRegions,
  renderRedirectPage,
  reportErrorLine,
  stormSlug,
} from './build-storm-pages.mjs';
import { buildCountyFiles } from './county-pages.mjs';

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(root, 'cities');
const COUNTY_DIR = path.join(root, 'counties');

const RADIUS = `${Math.round(kmToMi(CITY_RADIUS_KM))} miles (${CITY_RADIUS_KM} km)`;

// Cities that had a page and lost it. Their old address sends the reader on.
const RETIRED_CITIES = Object.freeze([
  {
    slug: 'cabo-san-lucas-mx',
    name: 'Cabo San Lucas, MX',
    reason: 'HurricaneMap only covers storms that came near the United States, so it can\'t say how often Cabo San Lucas is hit.',
  },
]);

// The archive names states in full, and the city list abbreviates them. Only
// states that actually appear in data/landfalls.json can be linked, because the
// app's state filter rejects anything its own data does not know and would open
// an empty panel.
const STATE_NAMES = new Map([
  ['AL', 'Alabama'], ['CT', 'Connecticut'], ['FL', 'Florida'], ['GA', 'Georgia'],
  ['HI', 'Hawaii'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'],
  ['MA', 'Massachusetts'], ['MS', 'Mississippi'], ['NJ', 'New Jersey'],
  ['NY', 'New York'], ['NC', 'North Carolina'], ['PR', 'Puerto Rico'],
  ['RI', 'Rhode Island'], ['SC', 'South Carolina'], ['TX', 'Texas'],
  ['VA', 'Virginia'],
]);

function cityStateName(city, knownStates) {
  const abbreviation = String(city.name || '').split(',').pop().trim().toUpperCase();
  const full = STATE_NAMES.get(abbreviation);
  return full && knownStates.has(full) ? full : '';
}

function cityShortName(city) {
  return String(city.name || '').split(',')[0].trim();
}

// Count, average, 90% range and 30-year chance. One storm is a count and not an
// average. No storms at all gives no average either, only the bounds the 90%
// range sets.
function periodCells(period, recordYears) {
  const { average, low, high, chance, chanceMax } = presentReturnPeriod(period);
  if (!period.count) {
    return [`None in ${recordYears} years`, 'No average from no storms', `At most about once in ${low} years (90% bound)`, `At most about ${chanceMax}% (90% bound)`];
  }
  return [
    `${period.count} ${period.count === 1 ? 'storm' : 'storms'} in ${recordYears} years`,
    period.count === 1 ? 'No average from one storm' : `About every ${average} years`,
    `${low} to ${high} years`,
    `${chance}%`,
  ];
}

export function formatWind(value) {
  return presentWindWithKnots(value, { unit: 'mph', missing: 'Not recorded' });
}

function formatDistance(km) {
  return Number.isFinite(km) ? `${Math.round(kmToMi(km))} mi (${Math.round(km)} km)` : 'Not recorded';
}

/** Every storm whose track came within CITY_RADIUS_KM of the city, ashore or not. */
export function cityPasses(city, storms) {
  const passes = [];
  for (const storm of storms) {
    const pass = passThroughCircle(storm, city.lat, city.lon, CITY_RADIUS_KM);
    if (!pass) continue;
    const states = [...new Set((storm.us_landfalls || []).map(landfall => landfall.state))];
    passes.push({
      id: storm.id,
      // Only a storm with a U.S. landfall has a page.
      slug: states.length ? stormSlug(storm) : '',
      name: displayName(storm),
      year: storm.year,
      when: pass.track_point.t || '',
      distanceKm: pass.distance_km,
      wind: pass.peak_wind,
      category: pass.category,
      landfall: states.join(', ') || 'None',
    });
  }
  // Oldest first: the point of the list is reading a record forwards.
  // Code-unit order: localeCompare reads the host's collation, and these bytes
  // are compared against what is checked in.
  passes.sort((a, b) => a.year - b.year || byCodeUnit(String(a.when), String(b.when)));
  return passes;
}

function summarySentence(city, passes, periods) {
  const short = cityShortName(city);
  if (!passes.length) {
    return `No storm on record passed within ${RADIUS} of ${city.name} from ${periods.from} to ${periods.to}.`;
  }
  const first = passes[0].year;
  const last = passes[passes.length - 1].year;
  const hurricanes = passes.filter(pass => pass.category >= 1).length;
  const span = `the ${periods.recordYears} years from ${periods.from} to ${periods.to}`;
  const rate = periods.cat1.count > 1
    ? ` That is one hurricane about every ${presentReturnPeriod(periods.cat1).average} years over ${span}.`
    : '';
  const storms = passes.length === 1
    ? `1 storm passed within ${RADIUS} of ${short}, in ${first}, and ${hurricanes ? 'it was a hurricane' : 'it was below hurricane strength'} there.`
    : `${passes.length} storms passed within ${RADIUS} of ${short} between ${first} and ${last}, ${hurricanes || 'none'} of them at hurricane strength.`;
  return `${storms}${rate}`;
}

export function returnPeriodTable(city, periods) {
  const rows = [
    ['Category 1 or stronger', periods.cat1],
    ['Category 3 or stronger', periods.cat3],
    ['Category 5', periods.cat5],
  ].map(([label, tier]) => `      <tr>
        <td>${escapeHtml(label)}</td>
${periodCells(tier, periods.recordYears).map(cell => `        <td>${escapeHtml(cell)}</td>`).join('\n')}
      </tr>`).join('\n');
  return `    <table>
      <caption>Hurricanes that passed within ${RADIUS} of ${escapeHtml(city.name)}, ${periods.from} to ${periods.to} (${periods.recordYears} years)</caption>
      <thead>
        <tr><th scope="col">Strongest within the circle</th><th scope="col">Hurricanes</th><th scope="col">Average interval</th><th scope="col">90% range</th><th scope="col">Chance of at least one in 30 years</th></tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>`;
}

/** What the range means, for the paragraph under the table. */
export const RETURN_PERIOD_NOTE = 'A few storms can\'t pin down an average, so the 90% range shows how far off it could be. <a href="../../methods/#return-periods">How these are worked out</a>.';

export function passTable(city, passes) {
  if (!passes.length) {
    return '    <p>No storm on record came that close.</p>';
  }
  const rows = passes.map(pass => `      <tr>
        <td>${escapeHtml(pass.year)}</td>
        <td>${pass.slug ? `<a href="../../storms/${escapeHtml(pass.slug)}/">${escapeHtml(pass.name)}</a>` : escapeHtml(pass.name)}</td>
        <td>${escapeHtml(formatUtc(pass.when))}</td>
        <td>${escapeHtml(formatDistance(pass.distanceKm))}</td>
        <td>${escapeHtml(categoryLabel(pass.category))}</td>
        <td>${escapeHtml(formatWind(pass.wind))}</td>
        <td>${escapeHtml(pass.landfall)}</td>
      </tr>`).join('\n');
  return `    <table>
      <caption>Every storm that passed within ${RADIUS} of ${escapeHtml(city.name)}, oldest first</caption>
      <thead>
        <tr><th scope="col">Year</th><th scope="col">Storm</th><th scope="col">Closest approach (UTC)</th><th scope="col">Distance</th><th scope="col">Strongest within the circle</th><th scope="col">Wind</th><th scope="col">U.S. landfall</th></tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>`;
}

// The map cannot be filtered to a city: no hash key carries a location. What it
// can be filtered to is the city's state and the years of the storms it shows,
// so that is what the link does and what the link text says. The map only has
// storms with a U.S. landfall, and a range with none in it would open empty.
export function mapLink(city, cityStorms, stateName) {
  const passes = cityStorms.filter(pass => pass.slug);
  const parts = [];
  if (passes.length) parts.push(`y=${passes[0].year}-${passes[passes.length - 1].year}`);
  if (stateName) parts.push(`s=${encodeURIComponent(stateName)}`);
  if (!parts.length) return { href: '../../', label: 'Open the interactive map' };
  const years = passes.length ? `${passes[0].year} to ${passes[passes.length - 1].year}` : '';
  const scope = stateName
    ? `filtered to ${stateName}${years ? `, ${years}` : ''}`
    : `for ${years}`;
  return {
    href: `../../#v=1&${parts.join('&')}`,
    label: `Open the interactive map ${scope}`,
  };
}

function longestGap(passes) {
  const hurricaneYears = [...new Set(passes.filter(pass => pass.category >= 1).map(pass => pass.year))];
  if (hurricaneYears.length < 2) return null;
  let worst = 0;
  for (let index = 1; index < hurricaneYears.length; index += 1) {
    worst = Math.max(worst, hurricaneYears[index] - hurricaneYears[index - 1]);
  }
  return worst;
}

function renderCityPage(city, passes, periods, stateName, context) {
  const { revisionDate, appVersion } = context;
  const slug = citySlug(city);
  const url = `${SITE}cities/${slug}/`;
  const short = cityShortName(city);
  const title = `Hurricanes that have hit ${city.name}`;
  const summary = summarySentence(city, passes, periods);
  const link = mapLink(city, passes, stateName);
  const strongest = passes.reduce(
    (best, pass) => (best === null || (pass.wind ?? 0) > (best.wind ?? 0) ? pass : best),
    null,
  );
  const mostRecent = passes.length ? passes[passes.length - 1] : null;
  const gap = longestGap(passes);
  const intervals = periods.cat1.count
    ? `The average interval is the ${periods.recordYears} years of the record divided by the number of hurricanes. Two can still arrive in the same season. `
    : '';

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Dataset',
        name: `Storms passing within ${RADIUS} of ${city.name}`,
        description: summary,
        url,
        spatialCoverage: {
          '@type': 'Place',
          name: city.name,
          geo: { '@type': 'GeoCoordinates', latitude: city.lat, longitude: city.lon },
        },
        creator: { '@type': 'Organization', name: 'NOAA National Hurricane Center' },
        isBasedOn: 'https://www.nhc.noaa.gov/data/#hurdat',
        license: 'https://github.com/SysAdminDoc/HurricaneMap/blob/main/LICENSE.md',
        variableMeasured: ['Closest approach distance', 'Maximum sustained wind', 'Saffir-Simpson category'],
        version: appVersion,
      },
      {
        '@type': 'Article',
        headline: title,
        description: summary,
        url,
        datePublished: revisionDate,
        isPartOf: { '@type': 'WebSite', name: 'HurricaneMap', url: SITE },
      },
    ],
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(title)} | HurricaneMap</title>
<meta name="description" content="${escapeHtml(summary)}">
<link rel="canonical" href="${escapeHtml(url)}">
<meta property="og:type" content="article">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(summary)}">
<meta property="og:url" content="${escapeHtml(url)}">
<meta property="og:image" content="${escapeHtml(`${SITE}example.png`)}">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${escapeJsonLd(jsonLd)}</script>
<style>${PAGE_CSS}</style>
</head>
<body>
<header><a href="../../">HurricaneMap</a> <span aria-hidden="true">·</span> <a href="../">All cities</a> <span aria-hidden="true">·</span> <a href="../../storms/">All storms</a></header>
<main>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(summary)}</p>
  <dl class="facts">
    <div><dt>Storms within ${Math.round(kmToMi(CITY_RADIUS_KM))} miles</dt><dd>${escapeHtml(passes.length)}</dd></div>
    <div><dt>Hurricane-strength passes</dt><dd>${escapeHtml(passes.filter(pass => pass.category >= 1).length)}</dd></div>
    <div><dt>Most recent</dt><dd>${mostRecent ? escapeHtml(`${mostRecent.name} (${mostRecent.year})`) : 'None recorded'}</dd></div>
    <div><dt>Strongest within the circle</dt><dd>${strongest ? escapeHtml(`${strongest.name} (${strongest.year}), ${categoryLabel(strongest.category)}`) : 'None recorded'}</dd></div>
    <div><dt>Longest gap between hurricanes</dt><dd>${gap === null ? 'Not enough events' : escapeHtml(`${gap} years`)}</dd></div>
    <div><dt>Coordinates</dt><dd>${escapeHtml(`${city.lat.toFixed(4)}, ${city.lon.toFixed(4)}`)}</dd></div>
  </dl>

  <h2>How often ${escapeHtml(short)} is hit</h2>
  <div class="table-scroll">
${returnPeriodTable(city, periods)}
  </div>
${passes.length ? `  <p>${intervals}${periods.cat1.count ? `${RETURN_PERIOD_NOTE} ` : ''}Each storm counts at the strongest it was inside the circle, whether or not it came ashore.</p>
` : ''}
  <h2>Every storm on record</h2>
  <div class="table-scroll">
${passTable(city, passes)}
  </div>

  <p><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></p>
</main>
<footer>
  <p>Source: NOAA HURDAT2 best track, revision ${escapeHtml(revisionDate)}. Generated for HurricaneMap ${escapeHtml(appVersion)}.</p>
  <p>Distances are measured to the nearest point on the interpolated best track, which is itself an estimate. Positions before the aircraft and satellite eras are reanalysed and carry real uncertainty. <a href="../../methods/">Why numbers differ from other sources</a>.</p>
${reportErrorLine({ url, subject: city.name, revisionDate, appVersion })}</footer>
</body>
</html>
`;
}

function renderIndexPage(entries, context) {
  const { revisionDate, appVersion } = context;
  const url = `${SITE}cities/`;
  const description = `How often a hurricane passes within ${RADIUS} of ${entries.length} coastal cities, with every storm behind each number.`;
  const items = entries.map(entry => `    <li><a href="${escapeHtml(entry.slug)}/">${escapeHtml(entry.name)}</a></li>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Hurricane history by city | HurricaneMap</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(url)}">
<meta property="og:type" content="website">
<meta property="og:title" content="Hurricane history by city | HurricaneMap">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(url)}">
<style>${PAGE_CSS}</style>
</head>
<body>
<header><a href="../">HurricaneMap</a> <span aria-hidden="true">·</span> <a href="../storms/">All storms</a> <span aria-hidden="true">·</span> <a href="../counties/">By county</a></header>
<main>
  <h1>Hurricane history by city</h1>
  <p>${escapeHtml(description)}</p>
  <ul class="storm-index">
${items}
  </ul>
</main>
<footer><p>Source: NOAA HURDAT2 best track, revision ${escapeHtml(revisionDate)}. Generated for HurricaneMap ${escapeHtml(appVersion)}.</p></footer>
</body>
</html>
`;
}

export async function buildCityPages({ write = true } = {}) {
  const [stormsGz, nearbyRaw, landfallsRaw, metadataRaw, countiesRaw] = await Promise.all([
    readFile(path.join(root, 'data', 'storms.json.gz')),
    readFile(path.join(root, 'data', 'nearby-passes.json'), 'utf8'),
    readFile(path.join(root, 'data', 'landfalls.json'), 'utf8'),
    readFile(path.join(root, 'data', 'metadata.json'), 'utf8'),
    readFile(path.join(root, 'data', 'coastal-counties.json'), 'utf8'),
  ]);
  const storms = [
    ...JSON.parse(gunzipSync(stormsGz).toString('utf8')),
    ...decodeNearbyPasses(JSON.parse(nearbyRaw)),
  ];
  const metadata = JSON.parse(metadataRaw);
  const lastYear = getCoverageYearRange(metadata)[1];
  const landfalls = JSON.parse(landfallsRaw);
  const knownStates = new Set(landfalls.map(row => row.state).filter(Boolean));

  const revisionDate = (metadata.sources || [])
    .map(source => String(source.modified_utc || '').slice(0, 10))
    .filter(Boolean)
    .sort()
    .at(-1) || String(metadata.generated_at_utc || '').slice(0, 10);
  const appVersion = metadata.generator?.app_version || 'unversioned';
  const context = { revisionDate, appVersion };

  const seen = new Map();
  const files = [];
  const entries = [];
  for (const city of COASTAL_CITIES) {
    const slug = citySlug(city);
    if (seen.has(slug)) {
      throw new Error(`city slug collision: ${slug} is claimed by ${seen.get(slug)} and ${city.name}`);
    }
    seen.set(slug, city.name);
    const passes = cityPasses(city, storms);
    // Given the same storms, so the table and the list cannot disagree about
    // which events they counted.
    const periods = computeCityReturnPeriods(city, storms, lastYear);
    const stateName = cityStateName(city, knownStates);
    entries.push({ slug, name: city.name, passes: passes.length });
    files.push({
      path: path.join('cities', slug, 'index.html'),
      body: renderCityPage(city, passes, periods, stateName, context),
    });
  }

  for (const { slug, name, reason } of RETIRED_CITIES) {
    files.push({
      path: path.join('cities', slug, 'index.html'),
      body: renderRedirectPage({ title: name, reason, target: 'cities/', label: 'See the cities it covers' }),
    });
  }

  files.push({ path: path.join('cities', 'index.html'), body: renderIndexPage(entries, context) });

  const counties = buildCountyFiles({ countyData: JSON.parse(countiesRaw), storms, landfalls, lastYear, context });
  files.push(...counties.files);
  for (const file of files) {
    if (file.path.endsWith('.html')) file.body = labelScrollRegions(file.body);
  }

  if (write) {
    await rm(OUT_DIR, { recursive: true, force: true });
    await rm(COUNTY_DIR, { recursive: true, force: true });
    for (const file of files) {
      const target = path.join(root, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.body, 'utf8');
    }
  }

  const bytes = files.reduce((total, file) => total + Buffer.byteLength(file.body, 'utf8'), 0);
  const digest = createHash('sha256');
  for (const file of files.slice().sort((a, b) => byCodeUnit(a.path, b.path))) {
    digest.update(file.path.replace(/\\/g, '/'));
    digest.update(file.body);
  }
  return { files, entries, counties: counties.entries, bytes, revisionDate, checksum: digest.digest('hex') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await buildCityPages({ write: true });
  const kb = (result.bytes / 1024).toFixed(1);
  console.log(`city pages ok (${result.entries.length} cities, ${result.counties.length} counties, ${result.files.length} files, ${kb} KB, HURDAT2 revision ${result.revisionDate}, checksum ${result.checksum.slice(0, 12)})`);
}
