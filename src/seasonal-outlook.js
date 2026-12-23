// Seasonal hurricane outlook: the bundled snapshot of NOAA's and CSU's figures,
// what NOAA's season labels mean, and a link to the official product.
//
// The CPC outlook page (cpc.ncep.noaa.gov) does not send CORS headers, so the
// browser cannot read it and data/outlook.json is refreshed by hand.

import { escapeHtml, safeExternalUrl } from './html-utils.js';
import { t } from './i18n.js';
import {
  beginOptionalFeed,
  completeOptionalFeed,
  failOptionalFeed,
} from './optional-feeds.js';
import { fetchWithTimeout, REQUEST_TIMEOUT_MS } from './network.js';
import { getSnapshotStatus, isAtlanticOffSeason, parseSnapshotDate } from './snapshot-freshness.js';

const CPC_URL = 'https://www.cpc.ncep.noaa.gov/products/outlooks/hurricane.shtml';
// The ACE limits in the seasonal.definition strings are quoted from this page.
const CPC_DEFINITIONS_URL = 'https://www.cpc.ncep.noaa.gov/products/outlooks/Background.html';

function hasValidSnapshotWindow(snapshot) {
  const issued = parseSnapshotDate(snapshot?.issued);
  const validUntil = parseSnapshotDate(snapshot?.valid_until);
  return Boolean(issued && validUntil && issued <= validUntil);
}

export async function fetchSeasonalOutlook({ now = new Date() } = {}) {
  const base = {
    category: 'see-official',
    confidence: null,
    source: 'NOAA Climate Prediction Center',
    url: CPC_URL,
  };
  // Static editorial snapshot of the current season's published outlooks
  // (data/outlook.json). Refresh it when NOAA/CSU issue updates; a stale or
  // missing file degrades to the link-only banner.
  const request = beginOptionalFeed('seasonal', { cacheOrigin: 'bundled' });
  try {
    const response = await fetchWithTimeout('data/outlook.json', {}, REQUEST_TIMEOUT_MS.data);
    if (response.ok) {
      const data = await response.json();
      if (
        data?.schema_version === 2
        && Number.isInteger(data.season)
        && Array.isArray(data.sources)
        && hasValidSnapshotWindow(data)
        && data.sources.every(source => hasValidSnapshotWindow(source))
      ) {
        base.current = data;
        completeOptionalFeed('seasonal', {
          itemCount: data.sources.length,
          expired: getSnapshotStatus(data, now).expired,
          cacheOrigin: 'bundled',
          requestId: request.requestId,
        });
        return base;
      }
    }
    failOptionalFeed('seasonal', { responseStatus: response.status, cacheOrigin: 'bundled', requestId: request.requestId });
  } catch (error) {
    failOptionalFeed('seasonal', { error, cacheOrigin: 'bundled', requestId: request.requestId });
  }
  return base;
}

function renderSeason(current, now) {
  const { expired, stale, daysOld } = getSnapshotStatus(current, now);
  const offSeason = expired && isAtlanticOffSeason(current.season, now);
  const forecast = t(`seasonal.headline.${current.outcome}`);
  const notice = expired && !offSeason
    ? t('seasonal.expired')
    : stale && !expired ? t('seasonal.stale', daysOld) : '';
  const rows = current.sources.map(source => {
    const agency = escapeHtml(source.agency);
    const sourceUrl = safeExternalUrl(source.url);
    const agencyHtml = sourceUrl
      ? `<a class="sob-agency" href="${sourceUrl}" target="_blank" rel="noopener">${agency}</a>`
      : `<span class="sob-agency">${agency}</span>`;
    const details = [
      source.outcome && t(`seasonal.chance.${source.outcome}`, source.probability),
      t('seasonal.issued', source.issued),
      !expired && t('seasonal.validUntil', source.valid_until),
    ].filter(Boolean).join(' · ');
    return `
    <div class="sob-row">
      ${agencyHtml}
      <span class="sob-numbers">${escapeHtml(t('seasonal.counts', source.named, source.hurricanes, source.majors))}</span>
      <span class="sob-issued">${escapeHtml(details)}</span>
    </div>`;
  }).join('');
  const heading = offSeason
    ? t('seasonal.lastOutlook', forecast)
    : `${current.season} ${t('seasonal.basinAtlantic')}: ${forecast}`;
  return `
    <div class="sob-current">
      ${offSeason ? `<div class="sob-headline"><strong>${escapeHtml(t('seasonal.offSeason', current.season))}</strong></div>
      <div class="sob-status">${escapeHtml(t('seasonal.nextOutlook', current.season + 1))}</div>` : ''}
      <div class="sob-headline">
        <strong>${escapeHtml(heading)}</strong>
        <span class="sob-enso">${escapeHtml(t(`seasonal.enso.${current.enso}`))}</span>
      </div>
      ${notice ? `<div class="sob-status sob-status--warning" role="status">${escapeHtml(notice)}</div>` : ''}
      ${rows}
    </div>`;
}

export function renderOutlookBanner(outlook, { now = new Date() } = {}) {
  if (!outlook) return '';

  return `
    <div class="seasonal-outlook-banner">
      <div class="sob-header">
        <span class="sob-icon">📊</span>
        <span class="sob-label">${escapeHtml(t('seasonal.label'))}</span>
        <span class="sob-source">NOAA CPC</span>
      </div>
      <div class="optional-feed-status-host" data-feed-status="seasonal"></div>
      ${outlook.current ? renderSeason(outlook.current, now) : ''}
      <div class="sob-meta">
        <a href="${CPC_URL}" target="_blank" rel="noopener">${escapeHtml(t('seasonal.currentLink'))}</a>
      </div>
      <details class="sob-details">
        <summary>${escapeHtml(t('seasonal.definitions'))}</summary>
        <p>${escapeHtml(t('seasonal.definition.intro'))} <a href="${CPC_DEFINITIONS_URL}" target="_blank" rel="noopener">${escapeHtml(t('seasonal.definition.link'))}</a></p>
        <p class="sob-definition"><strong>${escapeHtml(t('seasonal.aboveNormal'))}:</strong> ${escapeHtml(t('seasonal.definition.above'))}</p>
        <p class="sob-definition"><strong>${escapeHtml(t('seasonal.nearNormal'))}:</strong> ${escapeHtml(t('seasonal.definition.near'))}</p>
        <p class="sob-definition"><strong>${escapeHtml(t('seasonal.belowNormal'))}:</strong> ${escapeHtml(t('seasonal.definition.below'))}</p>
      </details>
    </div>
  `;
}
