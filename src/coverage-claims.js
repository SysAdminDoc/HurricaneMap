// What the archive actually covers, in two tiers.
//
// One line giving the full range of years implies every layer reaches back that
// far. The best track does; the radar loop starts in 1995, advisory replay covers a
// couple of dozen recent storms, and the surveyed high-water marks fewer
// still. data/coverage.json has held that truth per dataset for a while, and
// the headline copy did not use it.
//
// Both the About dialog and the gate that keeps README honest read these, so
// the two cannot drift apart.

// The layers whose depth is materially shallower than the best track. Anything
// derived from the best track itself covers the same years and is not listed.
export const SHALLOW_LAYERS = Object.freeze(['radar-archive', 'advisory-replay', 'hwm']);

export function bestTrackDepth(coverage) {
  const catalog = coverage?.catalog;
  if (!Array.isArray(catalog?.year_range) || catalog.year_range.length !== 2) return null;
  const [from, to] = catalog.year_range;
  return {
    from,
    to,
    years: to - from + 1,
    storms: catalog.storm_count,
    landfalls: catalog.landfall_event_count,
  };
}

export function layerDepths(coverage, ids = SHALLOW_LAYERS) {
  return ids
    .map(id => (coverage?.datasets || []).find(dataset => dataset.id === id))
    .filter(dataset => Array.isArray(dataset?.year_range) && dataset.year_range.length === 2)
    .map(dataset => ({
      id: dataset.id,
      label: dataset.label || dataset.id,
      from: dataset.year_range[0],
      to: dataset.year_range[1],
      storms: dataset.availability?.storms ?? null,
    }));
}

/**
 * When the last HURDAT2 revision came out and when the next season is due.
 *
 * NHC adds a season early in the following year, and corrects older ones
 * whenever a reanalysis is finished (September in 2026), so only the new season
 * can be given a date. Naming it is the difference between a reader knowing the
 * data is current and assuming it has been abandoned.
 */
export function nextRevisionExpectation(metadata) {
  const dates = (metadata?.sources || [])
    .map(source => source.source_date)
    .filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date || ''))
    .sort();
  const latest = dates.at(-1);
  const lastSeason = metadata?.coverage?.year_range?.[1];
  if (!latest || !Number.isInteger(lastSeason)) return null;
  return { revised: latest, nextSeason: lastSeason + 1, expectedYear: lastSeason + 2 };
}
