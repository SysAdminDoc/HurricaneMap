// About-dialog provenance and archive coverage rendering.
// Data formatting belongs here so main.js can keep its boot/filter/map role.

import { getAomlValidation, getCoverage, getMetadata, getStats } from './data.js';
import { escapeHtml } from './html-utils.js';
import { getDateLocale, t } from './i18n.js';
import { layerDepths, nextRevisionExpectation } from './coverage-claims.js';
import { MISSING_METRIC } from './metric-presenters.js';
import { CONTACTED_HOSTS } from './contacted-hosts.js';

// About reports on the build itself, so an absent field here means the metadata
// did not load, not that the value was never recorded. That is a different
// statement from the dash the data surfaces use, and it is localized.
const notLoaded = () => t('metric.notLoaded');

function formatMetadataDate(value) {
  if (!value) return notLoaded();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(getDateLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatMetadataDateTime(value) {
  if (!value) return notLoaded();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.toLocaleString(getDateLocale(), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })} UTC`;
}

// Not presentNumber, which pins en-US grouping. This dialog has always grouped
// by the reader's own locale, and changing that is a separate decision from
// which word stands in for a value that did not load.
function formatNumber(value) {
  return Number.isFinite(value) ? value.toLocaleString(getDateLocale()) : notLoaded();
}

function formatValidationPercent(value) {
  return Number.isFinite(value) ? (value * 100).toFixed(1) : notLoaded();
}

function formatCoverageRange(range) {
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) {
    return t('about.archiveUnavailable');
  }
  return `${range[0]}-${range[1]}`;
}

function coverageCount(value, key) {
  return Number.isFinite(value) ? `${formatNumber(value)} ${t(key)}` : null;
}

/** The hosts table, scrollable and reachable by keyboard where it doesn't fit. */
export function contactedHostsMarkup() {
  const cell = key => escapeHtml(t(key));
  const rows = CONTACTED_HOSTS.map(({ id, hosts, operator, sent }) => `
          <tr>
            <th scope="row">${hosts.map(host => `<code>${escapeHtml(host)}</code>`).join(' ')}<small>${escapeHtml(operator)}</small></th>
            <td>${escapeHtml(t(`hosts.when.${id}`))}</td>
            <td>${escapeHtml(t(`hosts.sent.${sent}`))}</td>
          </tr>`).join('');
  return `
      <p class="archive-coverage-intro">${cell('about.hostsIntro')}</p>
      <p class="archive-coverage-intro">${cell('about.hostsSelf')}</p>
      <div class="archive-coverage-table-wrap" tabindex="0" role="region" aria-labelledby="contacted-hosts-title">
        <table class="archive-coverage-table contacted-hosts-table">
          <caption class="sr-only">${cell('about.hostsTitle')}</caption>
          <thead><tr>
            <th scope="col">${cell('about.hostsHost')}</th>
            <th scope="col">${cell('about.hostsWhen')}</th>
            <th scope="col">${cell('about.hostsSent')}</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
}

export function createAboutRenderer({
  aomlValidation,
  dataProvenanceBody,
  archiveCoverageBody,
  contactedHostsBody,
}) {
  function renderAomlValidation() {
    if (!aomlValidation) return;
    const validation = getAomlValidation();
    if (!validation?.detected || !validation.ground_truth || !validation.scope) {
      aomlValidation.innerHTML = t('about.aomlValidationUnavailable');
      return;
    }
    const detected = validation.detected;
    const truthCount = validation.ground_truth.record_count;
    // The weakest decade is the honest headline for a check that now runs over
    // the whole record: an average across every season hides the era that is
    // actually worst, and the era that is worst is the one worth stating.
    const scored = (validation.per_decade || []).filter(row => typeof row.recall === 'number');
    const weakest = scored.length
      ? scored.reduce((worst, row) => (row.recall < worst.recall ? row : worst))
      : null;
    aomlValidation.innerHTML = t(
      'about.aomlValidationHtml',
      escapeHtml(detected.matched_count),
      escapeHtml(truthCount),
      escapeHtml(validation.scope.start_year),
      escapeHtml(validation.scope.end_year),
      escapeHtml(formatValidationPercent(detected.precision)),
      escapeHtml(formatValidationPercent(detected.recall)),
      escapeHtml(truthCount - detected.matched_count),
      escapeHtml(weakest ? weakest.decade : MISSING_METRIC),
      escapeHtml(weakest ? formatValidationPercent(weakest.recall) : MISSING_METRIC),
    );
  }

  function renderDataProvenance() {
    if (!dataProvenanceBody) return;
    const metadata = getMetadata();
    const stats = getStats();
    if (!metadata) {
      dataProvenanceBody.innerHTML = `
        <p class="provenance-empty">${t('about.provenanceEmpty')}</p>`;
      return;
    }

    const coverage = metadata.coverage || {};
    const yearRange = coverage.year_range || stats?.year_range || [];
    const [yearMin, yearMax] = yearRange;
    const sourceRows = Array.isArray(metadata.sources)
      ? metadata.sources.map(source => {
        const range = Array.isArray(source.storm_year_range)
          ? `${escapeHtml(source.storm_year_range[0])}-${escapeHtml(source.storm_year_range[1])}`
          : notLoaded();
        return `
          <li>
            <strong>${escapeHtml(source.filename || source.id || 'Source file')}</strong>
            <span>${escapeHtml(source.basin || 'Basin')} · ${formatNumber(source.storm_count)} storms · ${range}</span>
            <span>${t('about.sourceModified', escapeHtml(formatMetadataDate(source.modified_utc)))}</span>
          </li>`;
      }).join('')
      : '';

    dataProvenanceBody.innerHTML = `
      <div class="provenance-grid">
        <div>
          <span class="provenance-label">${t('about.coverage')}</span>
          <strong>${escapeHtml(yearMin)}-${escapeHtml(yearMax)}</strong>
        </div>
        <div>
          <span class="provenance-label">${t('about.records')}</span>
          <strong>${formatNumber(coverage.storm_count)} storms · ${formatNumber(coverage.landfall_event_count)} landfalls</strong>
        </div>
        <div>
          <span class="provenance-label">${t('about.hurricaneLandfalls')}</span>
          <strong>${formatNumber(coverage.hurricane_landfall_count)}</strong>
        </div>
        <div>
          <span class="provenance-label">${t('about.generated')}</span>
          <strong>${escapeHtml(formatMetadataDateTime(metadata.generated_at_utc))}</strong>
        </div>
      </div>
      <div class="provenance-generator">
        Generated by <code>${escapeHtml(metadata.generator?.name || 'preprocessor')}</code>
        ${metadata.generator?.app_version ? escapeHtml(t('about.generatedFor', metadata.generator.app_version)) : ''}.
      </div>
      ${sourceRows ? `<ul class="provenance-sources">${sourceRows}</ul>` : ''}`;
  }

  function renderArchiveCoverage() {
    if (!archiveCoverageBody) return;
    const coverage = getCoverage();
    if (!coverage?.catalog || !Array.isArray(coverage.datasets)) {
      archiveCoverageBody.innerHTML = `<p class="provenance-empty">${escapeHtml(t('about.archiveCoverageUnavailable'))}</p>`;
      return;
    }

    const catalog = coverage.catalog;
    const summary = t(
      'about.archiveCoverageSummary',
      formatNumber(catalog.storm_count),
      formatNumber(catalog.landfall_event_count),
      formatCoverageRange(catalog.year_range),
    );
    const rows = coverage.datasets.map(dataset => {
      const sources = (dataset.sources || []).map(source => {
        const href = /^https:\/\//.test(source.url || '') ? source.url : null;
        const sourceName = escapeHtml(source.name || t('about.archiveUnavailable'));
        const sourceLink = href
          ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${sourceName}</a>`
          : sourceName;
        return `<span class="archive-coverage-source"><strong>${sourceLink}</strong><small>${escapeHtml(t('about.archiveRevision', formatMetadataDate(source.revision_date)))}</small></span>`;
      }).join('');
      const range = [
        `<span>${escapeHtml(t('about.archiveRange', formatCoverageRange(dataset.year_range)))}</span>`,
        dataset.basins?.length ? `<span>${escapeHtml(t('about.archiveBasins', dataset.basins.join(', ')))}</span>` : '',
        dataset.end_date ? `<span>${escapeHtml(t('about.archiveEndDate', formatMetadataDate(dataset.end_date)))}</span>` : '',
      ].filter(Boolean).join('');
      const availability = [
        coverageCount(dataset.availability?.records, 'about.archiveRecords'),
        coverageCount(dataset.availability?.storms, 'about.archiveStorms'),
        coverageCount(dataset.availability?.frames, 'about.archiveFrames'),
        coverageCount(dataset.availability?.advisories, 'about.archiveAdvisories'),
        coverageCount(dataset.availability?.marks, 'about.archiveMarks'),
        dataset.availability?.runnable === false ? t('about.archiveNotRunnable') : t('about.archiveRunnable'),
        dataset.distribution?.length ? t('about.archiveDistribution', dataset.distribution.join(', ')) : null,
      ].filter(Boolean).map(value => `<span>${escapeHtml(value)}</span>`).join('');
      const status = String(dataset.value_status || 'unavailable').replace(/[^a-z-]/g, '');
      const statusLabel = t(`about.archiveCoverageStatus.${status}`);
      const lifecycle = dataset.lifecycle_status && dataset.lifecycle_status !== dataset.value_status
        ? `<small>${escapeHtml(t('about.archiveLifecycle', t(`about.archiveCoverageStatus.${dataset.lifecycle_status}`)))}</small>`
        : '';
      return `
        <tr>
          <th scope="row"><strong>${escapeHtml(dataset.label || dataset.id)}</strong><small>${escapeHtml(dataset.id || '')}</small></th>
          <td>${sources || `<span>${escapeHtml(t('about.archiveUnavailable'))}</span>`}</td>
          <td>${range}</td>
          <td>${availability || `<span>${escapeHtml(t('about.archiveUnavailable'))}</span>`}</td>
          <td><span class="archive-coverage-status archive-coverage-status--${status}">${escapeHtml(statusLabel)}</span>${lifecycle}</td>
        </tr>`;
    }).join('');

    // Two tiers, because one range for everything overstates the shallow
    // layers: the best track reaches 1851, the radar loop starts in 1995.
    const layers = layerDepths(coverage)
      .map(layer => t(
        'about.archiveLayerDepth',
        layer.label,
        formatCoverageRange([layer.from, layer.to]),
        layer.storms == null ? '' : t('about.archiveLayerStorms', formatNumber(layer.storms)),
      ))
      .join(t('about.archiveLayerSeparator'));
    const depth = layers ? `<p class="archive-coverage-summary">${escapeHtml(t('about.archiveLayerIntro', layers))}</p>` : '';
    const revision = nextRevisionExpectation(getMetadata());
    const refresh = revision
      ? `<p class="archive-coverage-summary">${escapeHtml(t(
        'about.archiveNextRevision',
        formatMetadataDate(revision.revised),
        String(revision.nextSeason),
        String(revision.expectedYear),
      ))}</p>`
      : '';

    archiveCoverageBody.innerHTML = `
      <p class="archive-coverage-summary">${escapeHtml(summary)}</p>
      ${depth}
      ${refresh}
      <div class="archive-coverage-table-wrap">
        <table class="archive-coverage-table">
          <caption class="sr-only">${escapeHtml(t('about.archiveCoverageTitle'))}</caption>
          <thead><tr>
            <th scope="col">${escapeHtml(t('about.archiveDataset'))}</th>
            <th scope="col">${escapeHtml(t('about.archiveSource'))}</th>
            <th scope="col">${escapeHtml(t('about.archiveRangeHeading'))}</th>
            <th scope="col">${escapeHtml(t('about.archiveAvailability'))}</th>
            <th scope="col">${escapeHtml(t('about.archiveStatus'))}</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  function renderContactedHosts() {
    if (contactedHostsBody) contactedHostsBody.innerHTML = contactedHostsMarkup();
  }

  function renderAll() {
    renderAomlValidation();
    renderDataProvenance();
    renderArchiveCoverage();
    renderContactedHosts();
  }

  document.addEventListener('hm-locale:change', renderAll);
  return { renderAomlValidation, renderDataProvenance, renderArchiveCoverage, renderContactedHosts, renderAll };
}
