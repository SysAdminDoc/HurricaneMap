// The season NHC's track file does not hold yet, drawn apart from the record.
//
// Every total, chart and export counts HURDAT2, and these positions come from
// NHC's advisories, or its final report where there is one. So nothing here
// reaches getLandfalls() or getStorm(): the layer reads its own file and draws
// its own markers, tracks and list. It shows only while the year filter reaches
// the end of the record, and once HURDAT2 covers the season it turns itself and
// its setting off.

import {
  categoryClass, categoryLabel, filterLandfalls, formatTime, getCoverageYearRange, windToCategory,
} from './data.js';
import { escapeHtml, safeExternalUrl } from './html-utils.js';
import { t } from './i18n.js';
import { announceToLiveRegion, segmentColor } from './map.js';
import { MILES_PER_KM, presentPressure } from './metric-presenters.js';
import { fetchWithTimeout, REQUEST_TIMEOUT_MS } from './network.js';
import { ensureMapLegend } from './optional-feed-ui.js';
import { formatDistance, formatWindWithKnots, getSetting } from './settings.js';

const DATA_URL = new URL('../data/provisional-season.json', import.meta.url);
const WARNINGS = { hurricane: 'provisional.hurricaneWarning', 'tropical-storm': 'provisional.stormWarning' };

/** A season HURDAT2 already covers has nothing provisional left in it. */
export function isProvisional(data, lastYear) {
  return Number.isInteger(data?.season) && data.season > lastYear;
}

/** The landfalls, or the one near miss, that pass the reader's filters. */
export function provisionalEvents(data, filters, lastYear) {
  if (filters.yearMax < lastYear) return [];
  const events = data.storms.flatMap(storm => (storm.landfalls.length ? storm.landfalls : [storm.impact])
    .map(event => ({ ...event, storm, name: storm.name, year: data.season, category: windToCategory(event.wind) })));
  return filterLandfalls(events, { ...filters, yearMax: data.season });
}

function describe(event) {
  const { storm } = event;
  if (storm.landfalls.length) return t('provisional.landfall', event.place, event.state);
  if (event.kind === 'straddled') return t('provisional.straddled', event.state);
  return t('provisional.passed', formatDistance(event.miles / MILES_PER_KM), event.place, event.state);
}

function popupContent(event) {
  const { storm } = event;
  const node = document.createElement('div');
  node.className = 'provisional-popup';
  node.innerHTML = `
    <h3 tabindex="-1">${escapeHtml(storm.name)} ${event.year} <span class="provisional-badge">${escapeHtml(t('provisional.badge'))}</span></h3>
    <p><strong>${escapeHtml(describe(event))}</strong></p>
    <p>${escapeHtml(formatTime(event.t))}<br>${escapeHtml([
      categoryLabel(event.category), formatWindWithKnots(event.wind), event.pres && presentPressure(event.pres),
    ].filter(Boolean).join(' · '))}${event.warning ? `<br>${escapeHtml(t(WARNINGS[event.warning], event.area))}` : ''}</p>
    <p class="provisional-note">${escapeHtml(t('provisional.popupNote', event.year))}</p>
    <a href="${safeExternalUrl(storm.source.url)}" target="_blank" rel="noopener">${escapeHtml(t(`provisional.source.${storm.source.kind}`))}</a>`;
  return node;
}

/** Popup options that keep it between whatever is over the map. */
function popupRoom(map) {
  const size = map.getSize();
  const area = document.querySelector('.map-live-area')?.getBoundingClientRect();
  if (!area?.width) return { autoPanPaddingTopLeft: [12, 72], autoPanPaddingBottomRight: [12, 72] };
  const legend = document.getElementById('provisional-legend').getBoundingClientRect();
  const beside = legend.width && legend.right < size.x / 2 ? legend.right : 0;
  return {
    autoPanPaddingTopLeft: [beside + 12, area.top + 8],
    autoPanPaddingBottomRight: [size.x - area.right + 8, size.y - area.bottom + 8],
    maxHeight: Math.max(100, area.height - 60),
  };
}

export function createProvisionalLayer({ map, filters }) {
  const markers = L.layerGroup().addTo(map);
  const tracks = L.layerGroup().addTo(map);
  const legend = ensureMapLegend('provisional-legend');
  const settingRow = document.getElementById('toggle-provisional-season')?.closest('.settings-row');
  let data = null;
  let loading = null;
  let failed = false;
  let visible = [];
  let popup = null;

  function drawTracks() {
    tracks.clearLayers();
    const storms = new Set(filters.showTracks ? visible.map(event => event.storm) : []);
    if (popup) storms.add(popup.event.storm);
    for (const storm of storms) {
      const points = storm.track.map(([time, lat, lon, wind, pres]) => ({ t: time, lat, lon, wind, pres }));
      points.slice(1).forEach((point, index) => {
        L.polyline([[points[index].lat, points[index].lon], [point.lat, point.lon]], {
          color: segmentColor({ cat: windToCategory(point.wind), point }),
          weight: 2.75,
          opacity: 0.88,
          dashArray: '5 6',
          interactive: false,
          className: 'provisional-track',
        }).addTo(tracks);
      });
    }
  }

  function open(event, opener) {
    const node = popupContent(event);
    const next = L.popup({ maxWidth: 280, minWidth: 200, ...popupRoom(map) })
      .setLatLng([event.lat, event.lon])
      .setContent(node);
    next.event = event;
    next.on('remove', () => {
      if (popup !== next) return;
      popup = null;
      drawTracks();
      if (!next.getElement()?.contains(document.activeElement)) return;
      // A phone's list has closed over the button that opened this.
      (opener.checkVisibility() ? opener : legend.querySelector('summary'))?.focus({ preventScroll: true });
    });
    node.addEventListener('keydown', keyEvent => {
      if (keyEvent.key !== 'Escape') return;
      keyEvent.stopPropagation();
      map.closePopup(next);
    });
    popup = next;
    next.openOn(map);
    drawTracks();
    node.querySelector('h3').focus({ preventScroll: true });
    announceToLiveRegion(`${event.name} ${event.year}, ${t('provisional.badge')}. ${describe(event)}`);
  }

  function drawMarkers() {
    markers.clearLayers();
    for (const event of visible.filter(item => item.storm.landfalls.length)) {
      const shape = document.createElement('span');
      shape.className = categoryClass(event.category);
      const label = `${event.year} ${event.name} (${t('provisional.badge')}): ${categoryLabel(event.category)}, ${event.place}, ${event.state}`;
      const marker = L.marker([event.lat, event.lon], {
        icon: L.divIcon({ className: 'provisional-marker', html: shape, iconSize: [24, 24] }),
        alt: label,
        title: label,
      });
      marker.on('click', () => open(event, marker.getElement()));
      marker.addTo(markers);
    }
  }

  function drawLegend() {
    legend.hidden = !failed && !visible.length;
    if (failed) {
      legend.innerHTML = `<p>${escapeHtml(t('provisional.failed'))}</p><button type="button">${escapeHtml(t('feeds.retry'))}</button>`;
      legend.querySelector('button').addEventListener('click', draw);
      return;
    }
    if (legend.hidden) return;
    const storms = [...new Set(visible.map(event => event.storm))];
    if (!legend.querySelector('details')) legend.innerHTML = '<details><summary></summary><p></p><ul></ul></details>';
    legend.querySelector('summary').textContent = t('provisional.title', data.season, storms.length);
    legend.querySelector('p').textContent = t('provisional.note', data.season);
    legend.querySelector('ul').replaceChildren(...storms.map(storm => {
      const event = visible.find(item => item.storm === storm);
      const states = [...new Set(visible.filter(item => item.storm === storm).map(item => item.state))].join(', ');
      const item = document.createElement('li');
      item.innerHTML = `<button type="button"><i class="provisional-key ${categoryClass(event.category)}"></i><span><strong>${escapeHtml(storm.name)}</strong> ${
        escapeHtml(storm.landfalls.length ? states : t('provisional.noLandfall', states))}</span></button>`;
      item.firstElementChild.addEventListener('click', clickEvent => {
        // On a phone the list fills the space the popup needs.
        if (legend.getBoundingClientRect().width > map.getSize().x / 2) legend.querySelector('details').open = false;
        map.setView([event.lat, event.lon], Math.max(map.getZoom(), 6), { animate: false });
        open(event, clickEvent.currentTarget);
      });
      return item;
    }));
  }

  async function draw() {
    if (getSetting('provisionalSeason') && !data) {
      loading ??= fetchWithTimeout(DATA_URL, {}, REQUEST_TIMEOUT_MS.data).then(response => {
        if (!response.ok) throw new Error(`Provisional season returned ${response.status}`);
        return response.json();
      });
      try {
        data = await loading;
        failed = false;
      } catch (error) {
        console.warn(error);
        failed = true;
      }
      loading = null;
    }
    const lastYear = getCoverageYearRange()[1];
    const covered = data && !isProvisional(data, lastYear);
    if (settingRow) settingRow.hidden = Boolean(covered);
    const enabled = getSetting('provisionalSeason') && !covered;
    failed &&= enabled;
    visible = enabled && data ? provisionalEvents(data, filters, lastYear) : [];
    if (popup && !visible.some(event => event.storm === popup.event.storm)) map.closePopup(popup);
    drawMarkers();
    drawTracks();
    drawLegend();
  }

  document.addEventListener('hm-settings:change', ({ detail }) => {
    if (detail.key === 'provisionalSeason') draw();
    if (detail.key === 'windUnit' && popup) popup.setContent(popupContent(popup.event));
  });
  return draw;
}
