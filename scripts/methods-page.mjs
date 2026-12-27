// The page on why this atlas and other sources give different numbers.

import { AOML_STATE_CODES, PAGE_CSS, SITE, categoryLabel, displayName, escapeHtml, formatUtc, stormSlug } from './build-storm-pages.mjs';
import { LANDFALL_WIND_UNCERTAINTY } from '../src/data.js';
import { presentReturnPeriod } from '../src/metric-presenters.js';
import { CITY_RADIUS_KM, computeReturnPeriod, ENSO_FIRST_SEASON, kmToMi } from '../src/metrics.js';
import { RECORD_ERAS } from '../src/timeline.js';

const EXAMPLE = presentReturnPeriod(computeReturnPeriod(8, 175));
const ZERO = presentReturnPeriod(computeReturnPeriod(0, 175));

// How the city and county pages get their averages, ranges and chances.
const RETURN_PERIOD_SECTION = `  <h2 id="return-periods">How often is a count, not a forecast</h2>
  <p>City and county pages, and the storm panel on the map, count the hurricanes whose center passed within ${Math.round(kmToMi(CITY_RADIUS_KM))} miles (${CITY_RADIUS_KM} km), then divide the years on record by that count. Eight hurricanes in 175 years is one about every ${EXAMPLE.average} years. Most storms that reach Hawaii and the western states come from the East Pacific, whose record starts in 1949, so places there count from 1949.</p>
  <p>That average is only as good as the number of storms behind it. The 90% range shows how far off it could be if hurricanes arrive at random at a steady rate. For k storms in T years it runs from 2T/χ²(0.95, 2k + 2) to 2T/χ²(0.05, 2k) years, where χ²(p, n) is the chi-square value with n degrees of freedom that a share p of outcomes fall below. For eight storms in 175 years that is ${EXAMPLE.low} to ${EXAMPLE.high} years. One storm can't give an average, so its row leaves that out. No storms can't either, but the range still has an end: with none in 175 years, a storm that strong comes at most about once in ${ZERO.low} years, a 90% bound worked out as 2T/χ²(0.95, 2).</p>
  <p>The chance of at least one in 30 years, about the length of a mortgage, is 1 − e<sup>−30k/T</sup>. For the same eight storms it is ${EXAMPLE.chance}%, and with none it is at most about ${ZERO.chanceMax}%. It doesn't account for a changing climate or for storms the early record missed.</p>
  <p>The National Hurricane Center publishes its own return periods, and they won't match these. They come from a 1987 computer model called HURISK, use storms through 2010 and count passes within 50 nautical miles (58 miles). See <a href="https://www.nhc.noaa.gov/climo/">NHC's climatology page</a>.</p>
`;

// The statistics panel's comparison of landfalls by El Niño phase.
const ENSO_SECTION = `  <h2 id="enso">Landfalls and El Niño</h2>
  <p>The statistics panel counts the storms that made a U.S. landfall in each season from ${ENSO_FIRST_SEASON}, when NOAA's Oceanic Niño Index begins, to the last season HURDAT2 covers, and averages them over the seasons in each phase. A storm counts once in its season however many landfalls it made. A season's phase comes from the index for August to October, the peak of the Atlantic season: El Niño at +0.5 °C or above, La Niña at −0.5 °C or below, and neutral between. The range is the same 90% range as the return periods above.</p>
  <p>The counts show an association, not a cause. Atlantic water temperatures, wind shear and the record itself also change from season to season, and a few dozen seasons in each phase can't separate them.</p>
`;

// The same years the timeline and the trend chart shade.
const RECORD_ERAS_SECTION = `  <h2 id="record-eras">Which years are incomplete</h2>
  <p>The timeline and the trend chart shade two spans of years whose landfall counts are likely short. Before ${RECORD_ERAS.tracked} nobody kept a systematic record; that year the U.S. Signal Corps began cataloging Atlantic hurricanes. From ${RECORD_ERAS.tracked} to ${RECORD_ERAS.coast - 1}, parts of the coast still had too few people to report every hurricane that hit them. Counts are likely complete from ${RECORD_ERAS.coast}. These dates come from <a href="https://www.nature.com/articles/s41467-021-24268-5">Vecchi and others (2021), "Changes in Atlantic major hurricane frequency since the late-19th century"</a>. That paper covers hurricanes on the U.S. mainland, not tropical storms or landfalls in Hawaii, Puerto Rico and the U.S. Virgin Islands.</p>
  <p>Strengths took longer to pin down. Many recorded winds are too low from before ${RECORD_ERAS.aircraft}, when aircraft weren't yet flying into storms in the western Atlantic, and from before ${RECORD_ERAS.satellites}, when satellites didn't yet cover the whole ocean. Storms that stayed at sea were missed in those years too. See <a href="https://www.nhc.noaa.gov/pdf/landsea-franklin-mwr2013.pdf">Landsea and Franklin (2013), "Atlantic Hurricane Database Uncertainty and Presentation of a New Database Format"</a>.</p>
`;

// "BFL2" is Category 2 in southwest Florida. A leading I marks an inland county.
function affectedStates(codes) {
  return codes.map(code => {
    const [, state, category] = /([A-Z]{2})(\d)$/.exec(code);
    return `${AOML_STATE_CODES.get(state) || state} (Category ${category})`;
  }).join(', ');
}

export function renderMethodsPage({ aoml, storms, revisionDate, appVersion }) {
  const url = `${SITE}methods/`;
  const title = 'Why numbers differ from other sources';
  const description = 'How HurricaneMap counts U.S. landfalls, and every hurricane where it disagrees with NOAA\'s own landfall list.';
  const {
    ground_truth: truth, detected, missed_reference_rows: missed, inferred,
    corrected_reference_rows: corrected = [], before_landfall_rows: beforeLandfall = [],
  } = aoml.validation;
  const byId = new Map(storms.map(storm => [storm.id, storm]));
  const name = row => {
    const storm = byId.get(row.storm_id);
    const label = escapeHtml(row.name && row.name !== 'UNNAMED' ? row.name : `Unnamed storm ${row.storm_id}`);
    return storm ? `<a href="../storms/${escapeHtml(stormSlug(storm))}/">${escapeHtml(displayName(storm))}</a>` : label;
  };
  const missedRows = missed.map(row => `      <tr>
        <td>${escapeHtml(row.year)}</td>
        <td>${name(row)}</td>
        <td>${escapeHtml(formatUtc(row.t))}</td>
        <td>${escapeHtml(affectedStates(row.states_affected))}</td>
      </tr>`).join('\n');
  const longDate = iso => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric',
  });
  // What AOML printed beside what HURDAT2 has, for a row the build paired by
  // position and hour. The storm link is HURDAT2's storm, so a wrong number
  // never names the wrong storm here.
  const correctedRows = corrected.map(row => {
    const numbered = row.field === 'storm_number';
    return `      <tr>
        <td>${escapeHtml(row.year)}</td>
        <td>${name(row)}</td>
        <td>${numbered ? 'Storm number' : 'Date'}</td>
        <td>${escapeHtml(numbered ? `Storm ${row.aoml} of ${row.year}` : longDate(row.aoml))}</td>
        <td>${escapeHtml(numbered ? `Storm ${row.hurdat2} of ${row.year}` : longDate(row.hurdat2))}</td>
      </tr>`;
  }).join('\n');
  const disagreements = missed.length
    ? `  <p>AOML's detailed table has ${truth.record_count} hurricane landfalls with a position. The atlas matches ${detected.matched_count} of them by storm, time and place. These ${missed.length} have no match here.</p>
  <div class="table-scroll">
    <table>
      <caption>AOML landfalls with no match in the atlas</caption>
      <thead>
        <tr><th scope="col">Year</th><th scope="col">Storm</th><th scope="col">AOML time (UTC)</th><th scope="col">AOML rating</th></tr>
      </thead>
      <tbody>
${missedRows}
      </tbody>
    </table>
  </div>`
    : `  <p>AOML's detailed table has ${truth.record_count} hurricane landfalls with a position. The atlas matches all ${detected.matched_count} by storm, time and place.</p>`;
  const corrections = corrected.length
    ? `
  <h2 id="aoml-corrections">Rows in AOML's table read with HURDAT2's number or date</h2>
  <p>${corrected.length} rows of AOML's table carry a storm number or a date that HURDAT2 does not. Each sits at the exact position, hour and minute of a landfall HURDAT2 marks, so the atlas reads the row as that landfall. They are not counted as disagreements.</p>
  <div class="table-scroll">
    <table>
      <caption>AOML rows paired with a HURDAT2 landfall at the same position and hour</caption>
      <thead>
        <tr><th scope="col">Year</th><th scope="col">Storm</th><th scope="col">What differs</th><th scope="col">AOML has</th><th scope="col">HURDAT2 has</th></tr>
      </thead>
      <tbody>
${correctedRows}
      </tbody>
    </table>
  </div>`
    : '';
  const twice = beforeLandfall.length
    ? `
  <p>AOML gives ${beforeLandfall.map(name).join(', ')} two rows for one landfall: the landfall itself, and the hour its strongest winds reached the coast shortly before. The atlas counts one landfall.</p>`
    : '';
  const stateRows = inferred.unmatched_state_ratings.map(row => {
    const storm = storms.find(item => item.year === row.year && item.name === row.name);
    return `      <tr>
        <td>${escapeHtml(row.year)}</td>
        <td><a href="../storms/${escapeHtml(stormSlug(storm))}/">${escapeHtml(displayName(storm))}</a></td>
        <td>${escapeHtml(row.state)}</td>
        <td>${escapeHtml(categoryLabel(row.category))}</td>
      </tr>`;
  }).join('\n');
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
<style>${PAGE_CSS}</style>
</head>
<body>
<header><a href="../">HurricaneMap</a> <span aria-hidden="true">·</span> <a href="../storms/">All storms</a> <span aria-hidden="true">·</span> <a href="../cities/">By city</a></header>
<main>
  <h1>${escapeHtml(title)}</h1>
  <p>Two honest counts of U.S. hurricanes can disagree. Most of the time it's because they count different things. Here is what this atlas counts and where it parts ways with NOAA's list.</p>

  <h2 id="counting">What counts as a landfall</h2>
  <p>A landfall is the moment the center of a storm crosses the U.S. coast. A storm that comes ashore twice adds two landfalls, so there are more landfalls here than storms. Each landfall takes the wind at that moment, not the strongest wind the storm ever had.</p>
  <p>NOAA's Atlantic Oceanographic and Meteorological Laboratory (AOML) keeps a list of hurricanes that <em>affected</em> each state. A storm can stay offshore and be on that list. It can also be listed for a state it reached over land, which has no separate landfall here.</p>
  <p>Landfalls in the Florida Keys and on the Dry Tortugas count for Florida. The state outlines the atlas uses leave those islands out, so it places them with the Census outline of Monroe County instead. Only the landfalls NHC itself marks there are counted, because the Dry Tortugas outline is mostly open water.</p>

  <h2 id="islands">Islands and territories</h2>
  <p>Hawaii, Puerto Rico and the U.S. Virgin Islands are counted along with the states, using today's borders for every year. The hurricane that crossed St. Thomas in 1867, when the islands were Danish, is listed under the U.S. Virgin Islands.</p>
  <p>A landfall that HURDAT2 marks goes to the nearest U.S. coast. In the Virgin Islands the nearest coast is sometimes British, so landfalls on Tortola and Virgin Gorda are left out: Jose in 1999, Debby in 2000 and Irma on September 6, 2017.</p>
  <p>Lenny in 1999 is left out too. HURDAT2 marks a landfall at 135 knots about 20 miles south of St. Croix, over open water. The National Hurricane Center <a href="https://www.nhc.noaa.gov/data/tcr/AL161999_Lenny.pdf">revised its report on Lenny</a> in May 2026 to remove a St. Croix landfall: the center stayed offshore and the strongest winds did not reach land.</p>

  <h2 id="unmarked-years">1976 to 1982 is worked out from the track</h2>
  <p>HURDAT2, the National Hurricane Center's record, marks no continental U.S. landfalls for these seven years. The atlas finds the point where each track crosses the coast and estimates the wind there from the positions on either side. Hurricanes are held to AOML's category for the state where AOML gives one. Pages for these storms say the landfall was inferred.</p>

  <h2 id="early-years">Early years miss storms</h2>
  <p>Before satellites, a storm was known only if a ship, an island or a coastal town met it. Routine satellite coverage began in the 1960s. Some early storms were never recorded, and others were rated weaker than they were because nobody measured the worst of the wind. A quiet decade in the 1800s may not have been quiet, so be careful reading a trend into it.</p>

${RECORD_ERAS_SECTION}
${RETURN_PERIOD_SECTION}
${ENSO_SECTION}
  <h2 id="rounding">Winds are rounded to 5 knots</h2>
  <p>HURDAT2 gives wind in steps of 5 knots (about 6 mph), and the real uncertainty is larger than that. A storm listed at 95 knots is a Category 2, and one at 100 knots is a Category 3. The two may have been equally strong.</p>
  <p>In 2010 the hurricane specialists at the National Hurricane Center were asked how far off the winds they record are. For storms coming ashore in the United States, their answers averaged ${LANDFALL_WIND_UNCERTAINTY.tropicalStorm} knots for tropical storms, ${LANDFALL_WIND_UNCERTAINTY.category1And2} knots for Category 1 and 2 hurricanes and ${LANDFALL_WIND_UNCERTAINTY.major} knots for major hurricanes. The figures are in Table 2 of <a href="https://www.nhc.noaa.gov/pdf/landsea-franklin-mwr2013.pdf">Landsea and Franklin (2013)</a>, who call them ballpark estimates. Eleven people answered.</p>
  <p>When a landfall's wind is that close to a category limit, its storm page and the storm panel on the map say the category could be one step higher or lower. The survey didn't ask about tropical depressions, so they carry no note.</p>
  <p>Those figures describe recent Atlantic storms, and the atlas uses them for every year and both oceans. Older winds are less certain. A similar survey in 1999 gave 8.2, 9.9 and 13.4 knots, and the paper says the uncertainty in the late 1800s and early 1900s was about twice today's. An old landfall with no note can still be in the wrong category.</p>

  <h2 id="aoml">Where this atlas and AOML disagree</h2>
${disagreements}${corrections}${twice}

  <h2 id="aoml-states">States AOML rates for 1976 to 1982</h2>
  <p>For 1976 to 1982, AOML rates these states too. The atlas has no landfall there because each storm reached them over land or without its center crossing the coast at that strength.</p>
  <div class="table-scroll">
    <table>
      <caption>AOML state ratings with no matching landfall, 1976 to 1982</caption>
      <thead>
        <tr><th scope="col">Year</th><th scope="col">Storm</th><th scope="col">State</th><th scope="col">AOML rating</th></tr>
      </thead>
      <tbody>
${stateRows}
      </tbody>
    </table>
  </div>
  <p><a href="${escapeHtml(aoml.source.url)}">AOML's detailed table</a> <span aria-hidden="true">·</span> <a href="${escapeHtml(aoml.state_reference.source.url)}">AOML's list by state</a> <span aria-hidden="true">·</span> <a href="https://www.nhc.noaa.gov/data/#hurdat">HURDAT2</a></p>
</main>
<footer><p>Source: NOAA HURDAT2 best track, revision ${escapeHtml(revisionDate)}. Generated for HurricaneMap ${escapeHtml(appVersion)}.</p></footer>
</body>
</html>
`;
}
