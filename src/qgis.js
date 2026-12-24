// P12.3 — QGIS layer export: Export filtered storms as GeoJSON ready for QGIS import.

import { ensureStormsLoaded, filterLandfalls, getAllStorms, getCoverageYearRange, getLandfalls } from './data.js';
import { buildExportProvenance } from './export-provenance.js';
import { buildCitation } from './citation.js';
import { RECORD_ERAS_SUMMARY } from './timeline.js';
import { convertWindKnots, presentCategory, roundMetric } from './metric-presenters.js';

export async function exportQGISGeoJSON(filters) {
  await ensureStormsLoaded();
  const geojson = buildQGISGeoJSON({
    landfalls: filterLandfalls(getLandfalls(), filters),
    storms: getAllStorms(),
    filters,
  });
  downloadGeoJSON(geojson);
}

export function buildQGISGeoJSON({
  landfalls = [],
  storms = [],
  filters = {},
  exportedAt = new Date().toISOString(),
  coverageYearRange = getCoverageYearRange(),
} = {}) {
  const filteredLandfalls = Array.isArray(landfalls)
    ? landfalls.filter(hasFiniteLatLon)
    : [];
  const citation = buildCitation({ accessDate: exportedAt });
  const stormsById = new Map(
    (Array.isArray(storms) ? storms : [])
      .filter(storm => storm?.id)
      .map(storm => [storm.id, storm]),
  );
  const landfallsByStorm = groupLandfallsByStorm(filteredLandfalls);
  const features = [];

  for (const [stormId, points] of landfallsByStorm) {
    const storm = stormsById.get(stormId);
    const trackPoints = sanitizeTrack(storm?.track);
    const fallbackPoints = sortByTime(points);
    const linePoints = trackPoints.length >= 2 ? trackPoints : fallbackPoints;
    const coordinates = linePoints.map(point => [roundNumber(point.lon, 4), roundNumber(point.lat, 4)]);
    if (coordinates.length < 2) continue;

    const categoryMax = firstFiniteNumber(storm?.landfall_max_category, maxFinite(points.map(p => p.category)));
    const windMax = firstFiniteNumber(storm?.landfall_max_wind_kt, storm?.peak_wind_kt, maxFinite(linePoints.map(p => p.wind)));
    const pressureMin = minFinite(linePoints.map(p => p.pres ?? p.pressure));
    const firstPoint = linePoints[0];
    const lastPoint = linePoints[linePoints.length - 1];

    features.push({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates,
      },
      properties: {
        storm_id: stormId,
        name: storm?.name || points[0]?.name || 'UNNAMED',
        year: firstFiniteNumber(storm?.year, points[0]?.year),
        category_max: categoryMax,
        category_label: presentCategory(categoryMax, { style: 'short', missing: '' }),
        start_date: dateOnly(firstPoint?.t) || dateFromParts(firstPoint),
        end_date: dateOnly(lastPoint?.t) || dateFromParts(lastPoint),
        duration_days: durationDays(linePoints),
        wind_max_kt: windMax,
        pressure_min_mb: pressureMin,
        track_points: trackPoints.length || null,
        num_landfalls: points.length,
        feature_type: 'track',
      },
    });
  }

  for (const lf of filteredLandfalls) {
    // Landfall records carry only the ISO timestamp `t`; derive calendar fields.
    const when = lf.t ? new Date(lf.t) : null;
    const validWhen = when && !Number.isNaN(when.getTime());
    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [roundNumber(lf.lon, 4), roundNumber(lf.lat, 4)],
      },
      properties: {
        storm_id: lf.storm_id,
        name: lf.name || 'UNNAMED',
        year: lf.year,
        time_utc: lf.t || null,
        month: validWhen ? when.getUTCMonth() + 1 : null,
        day: validWhen ? when.getUTCDate() : null,
        hour: validWhen ? when.getUTCHours() : null,
        latitude: roundNumber(lf.lat, 3),
        longitude: roundNumber(lf.lon, 3),
        wind_speed_kt: Number.isFinite(lf.wind) ? lf.wind : null,
        wind_speed_mph: Number.isFinite(lf.wind) ? Math.round(convertWindKnots(lf.wind, 'mph')) : null,
        pressure_mb: Number.isFinite(lf.pres) ? lf.pres : null,
        category: presentCategory(lf.category, { style: 'short', missing: '' }),
        state: lf.state || null,
        feature_type: 'landfall',
      },
    });
  }

  return {
    type: 'FeatureCollection',
    name: buildExportName(filters, coverageYearRange),
    features,
    metadata: {
      exported_at: exportedAt,
      source: 'HurricaneMap - NOAA NHC HURDAT2 Best-Track Database',
      license: 'Public Domain (NOAA/NHC)',
      attribution: 'Data from NOAA National Hurricane Center HURDAT2 best-track database, 1851-present',
      citation: {
        apa: citation.apa,
        bibtex: citation.bibtex,
        ris: citation.ris,
        url: citation.url,
      },
      filters: {
        years: formatYearRange(filters),
        categories: formatCategories(filters.categories),
        state: filters.state || 'All',
      },
      notes: [
        'LineString features represent complete storm tracks when storm data is available',
        'Point features represent landfall locations, one per landfall record',
        'Coordinates are WGS 84 longitude/latitude pairs as required by RFC 7946 GeoJSON',
        'Wind speeds are in knots (kt); convert to mph with kt x 1.15078',
        RECORD_ERAS_SUMMARY,
      ],
      provenance: buildExportProvenance({
        artifactPaths: [
          'data/landfalls.json',
          'data/storms.json',
          'data/metadata.json',
          'data/hurdat2-sources.json',
          'data/hurdat2-atlantic.txt',
          'data/hurdat2-nepac.txt',
        ],
        exportedAt,
        methodology: [
          'LineString features use the shipped best-track storm geometry when available.',
          'Point features represent the shipped landfall records selected by the supplied filters.',
          'Coordinates are rounded WGS 84 longitude/latitude pairs in RFC 7946 order.',
        ],
      }),
    },
  };
}

function groupLandfallsByStorm(landfalls) {
  const grouped = new Map();
  for (const lf of landfalls) {
    if (!lf.storm_id) continue;
    if (!grouped.has(lf.storm_id)) grouped.set(lf.storm_id, []);
    grouped.get(lf.storm_id).push(lf);
  }
  return grouped;
}

function sanitizeTrack(track) {
  return Array.isArray(track)
    ? track.filter(hasFiniteLatLon).slice().sort((a, b) => timeValue(a) - timeValue(b))
    : [];
}

function sortByTime(points) {
  return points.slice().sort((a, b) => timeValue(a) - timeValue(b));
}

function hasFiniteLatLon(point) {
  return Number.isFinite(point?.lat) && Number.isFinite(point?.lon);
}

function timeValue(point) {
  if (point?.t) {
    const parsed = Date.parse(point.t);
    if (Number.isFinite(parsed)) return parsed;
  }
  const year = Number.isFinite(point?.year) ? point.year : 0;
  const month = Number.isFinite(point?.month) ? point.month - 1 : 0;
  const day = Number.isFinite(point?.day) ? point.day : 1;
  const hour = Number.isFinite(point?.hour) ? point.hour : 0;
  return Date.UTC(year, month, day, hour);
}

function durationDays(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const start = timeValue(points[0]);
  const end = timeValue(points[points.length - 1]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return roundNumber((end - start) / 86_400_000, 2);
}

function dateOnly(value) {
  return typeof value === 'string' && value.includes('T') ? value.split('T')[0] : null;
}

function dateFromParts(point) {
  if (!Number.isFinite(point?.year) || !Number.isFinite(point?.month) || !Number.isFinite(point?.day)) return null;
  return `${point.year}-${String(point.month).padStart(2, '0')}-${String(point.day).padStart(2, '0')}`;
}

function firstFiniteNumber(...values) {
  return values.find(Number.isFinite) ?? null;
}

function maxFinite(values) {
  const finite = values.filter(Number.isFinite);
  return finite.length ? Math.max(...finite) : null;
}

function minFinite(values) {
  const finite = values.filter(Number.isFinite);
  return finite.length ? Math.min(...finite) : null;
}

function roundNumber(value, decimals) {
  return roundMetric(value, decimals);
}

function buildExportName(filters = {}, [yearMinDefault, yearMaxDefault] = getCoverageYearRange()) {
  const parts = [];
  if (Number.isFinite(filters.yearMin) && Number.isFinite(filters.yearMax)) {
    if (filters.yearMin === filters.yearMax) {
      parts.push(`${filters.yearMin}`);
    } else if (filters.yearMin !== yearMinDefault || filters.yearMax !== yearMaxDefault) {
      parts.push(`${filters.yearMin}-${filters.yearMax}`);
    }
  }
  if (filters.state) {
    parts.push(String(filters.state));
  }
  if (filters.categories instanceof Set && filters.categories.size < 6 && filters.categories.size > 0) {
    const cats = Array.from(filters.categories)
      .map(c => c === 'ts' ? 'TS' : c)
      .sort()
      .join('');
    parts.push(`Cat${cats}`);
  }
  return parts.length > 0 ? `HurricaneMap-${parts.join('-')}` : 'HurricaneMap-Export';
}

function formatYearRange(filters = {}) {
  if (!Number.isFinite(filters.yearMin) || !Number.isFinite(filters.yearMax)) return 'All';
  return `${filters.yearMin}-${filters.yearMax}`;
}

function formatCategories(categories) {
  if (!(categories instanceof Set) || categories.size === 0) return 'All';
  return Array.from(categories).sort().join(', ');
}

export function downloadGeoJSON(geojson) {
  const json = JSON.stringify(geojson, null, 2);
  const blob = new Blob([json], { type: 'application/geo+json;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);

  const timestamp = new Date().toISOString().split('T')[0];
  const filename = `${geojson.name || 'HurricaneMap'}-${timestamp}.geojson`;

  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  link.style.visibility = 'hidden';

  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
