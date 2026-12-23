// Writes the archive's years, counts and source files into the pages that state
// them as plain text: the head tags, the no-JavaScript notice, the controls'
// starting values, and the README. They are read before any script runs, so the
// app cannot fill them in, and typed by hand they still said 174 years after
// the 175th season loaded.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const longDate = iso => new Date(`${iso}T00:00:00Z`)
  .toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' });

export function catalogFacts(metadata) {
  const { year_range: [first, last], storm_count, landfall_event_count, hurricane_landfall_count } = metadata.coverage;
  const bySource = basin => metadata.sources.find(source => source.basin === basin);
  return {
    first, last, seasons: last - first + 1,
    storms: storm_count, landfalls: landfall_event_count, hurricanes: hurricane_landfall_count,
    atlantic: bySource('AL'), pacific: bySource('EP'),
  };
}

const RULES = {
  'index.html': f => [
    [/\d+(?= Years of U\.S\. Hurricane Landfalls)/g, f.seasons],
    [/(?<=map of )\d+ storms and \d+ landfall events drawn from NOAA's HURDAT2 database \(\d+-\d+\)/, `${f.storms} storms and ${f.landfalls} landfall events drawn from NOAA's HURDAT2 database (${f.first}-${f.last})`],
    [/(?<=landfall \()\d+-\d+(?=\) from NOAA HURDAT2)/, `${f.first}-${f.last}`],
    [/(?<=cyclone landfalls, )\d+-\d+/, `${f.first}-${f.last}`],
    [/\d+ landfalling storms, \d+ landfall events, \d+ at hurricane strength/, `${f.storms} landfalling storms, ${f.landfalls} landfall events, ${f.hurricanes} at hurricane strength`],
    [/(?<="temporalCoverage": ")\d+\/\d+/, `${f.first}/${f.last}`],
    [/(?<="url": ")https:\/\/www\.nhc\.noaa\.gov\/data\/hurdat\/[^"]+/, f.atlantic.source_url],
    [/(?<="datePublished": ")[\d-]+/, f.atlantic.source_date],
    [/(?<=landfall from )\d+ to \d+(?=,)/, `${f.first} to ${f.last}`],
    [/(?<=\(revision of )[^)]+/, longDate(f.atlantic.source_date)],
    [/\d+ landfalling(\s+)storms and \d+ landfall events, \d+ of them/, `${f.storms} landfalling$1storms and ${f.landfalls} landfall events, ${f.hurricanes} of them`],
    [/(?<=data-i18n="header\.subtitle" data-i18n-arg=")\d+">\d+/, `${f.seasons}">${f.seasons}`],
    [/(?<=data-i18n="loading\.body" data-i18n-arg=")\d+">Charting \d+/, `${f.seasons}">Charting ${f.seasons}`],
    [/(?<=class="atlas-context-years">)\d+–\d+/, `${f.first}–${f.last}`],
    [/(?<=id="year-min" )min="\d+" max="\d+" value="\d+"/, `min="${f.first}" max="${f.last}" value="${f.first}"`],
    [/(?<=id="year-max" )min="\d+" max="\d+" value="\d+"/, `min="${f.first}" max="${f.last}" value="${f.last}"`],
  ],
  'README.md': f => [
    [/\d+(?= years of U\.S\. hurricane landfalls\*\*)/, f.seasons],
    [/(?<=best-track database \()\d+-\d+/, `${f.first}-${f.last}`],
    [/\*\*\d+ storms · \d+ landfall events · \d+ hurricane-strength landfalls\*\* spanning \d+-\d+/, `**${f.storms} storms · ${f.landfalls} landfall events · ${f.hurricanes} hurricane-strength landfalls** spanning ${f.first}-${f.last}`],
    [/(?<=HURDAT2 was last revised )[\d-]+/, [f.atlantic.source_date, f.pacific.source_date].sort().at(-1)],
    [/The \d+ season is due early in \d+/, `The ${f.last + 1} season is due early in ${f.last + 2}`],
    [/(?<=hurdat2-atlantic\.txt \\\n {2}")[^"]+/, f.atlantic.source_url],
    [/(?<=hurdat2-nepac\.txt \\\n {2}")[^"]+/, f.pacific.source_url],
  ],
  'notebooks/README.md': f => [
    [/\d+ storms, \d+ landfall events, \d+ hurricane-strength landfalls/, `${f.storms} storms, ${f.landfalls} landfall events, ${f.hurricanes} hurricane-strength landfalls`],
    [/\d+(?= landfall events \(flat list\))/, f.landfalls],
  ],
  'LICENSE.md': f => [
    [/Atlantic basin \(\d+-\d+\), Eastern Pacific basin \(\d+-\d+\)/, `Atlantic basin (${f.atlantic.storm_year_range.join('-')}), Eastern Pacific basin (${f.pacific.storm_year_range.join('-')})`],
  ],
  'docs/VPAT.html': f => [
    [/\d+(?= Years of U\.S\. Hurricane Landfalls)/g, f.seasons],
  ],
};

export const CATALOG_TEXT_FILES = Object.freeze(Object.keys(RULES));

export function stampCatalogText(file, text, metadata) {
  let next = text;
  for (const [pattern, replacement] of RULES[file](catalogFacts(metadata))) {
    // A reworded sentence would otherwise drop out of the stamp unnoticed and
    // keep last season's numbers.
    if (next.search(pattern) === -1) throw new Error(`${file} no longer has the text ${pattern} fills in`);
    next = next.replace(pattern, String(replacement));
  }
  return next;
}

export async function stampCatalogFiles(root) {
  const metadata = JSON.parse(await readFile(path.join(root, 'data/metadata.json'), 'utf8'));
  const changed = [];
  for (const file of CATALOG_TEXT_FILES) {
    const target = path.join(root, file);
    const before = await readFile(target, 'utf8');
    const after = stampCatalogText(file, before, metadata);
    if (after === before) continue;
    await writeFile(target, after, 'utf8');
    changed.push(file);
  }
  return changed;
}
