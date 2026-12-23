// Storm comparison mode — pin up to 4 storms, view their tracks color-coded
// on the map and side-by-side intensity charts in a comparison panel.

import { getDateLocale, t } from './i18n.js';
import { ensureStormsLoaded, getStorm, getAllStorms, categoryClass } from './data.js';
import { getMap } from './map.js';
import { renderIntensityChart } from './chart.js';
import { hidePanel, showPanel } from './panels.js';
import { escapeHtml, formatStormName } from './html-utils.js';
import { getSetting } from './settings.js';
import {
  buildComparisonCSVText,
  formatComparisonValue,
  getComparisonRows,
} from './compare-rows.js';

export { buildComparisonCSVText } from './compare-rows.js';

// Leaflet is loaded from CDN as a UMD module, available as window.L
import {
  comparePaneName,
  ensureComparePanes,
  getComparePaneMode,
  getComparePanePosition,
  isComparePaneStacked,
  setComparePaneMode,
  setComparePanePosition,
  trackPointAtFraction,
} from './compare-panes.js';

const L = window.L;

// Each pin gets one slot in pin order, and the colour for that slot comes from
// the theme rather than from here. The four hexes that used to live in this
// file were the dark palette, and as table-header text on the light panel they
// measured between 1.46:1 and 2.00:1. The fallbacks are the dark values, which
// is what a caller with no document gets.
// The track colour is a second token per slot rather than the same one: the
// panel behind the chip flips with the theme, the basemap under the track does
// not, so a single value cannot read on both.
const PIN_SLOTS = Object.freeze([
  { token: '--pin-1', fallback: '#cba6f7', trackToken: '--pin-1-track', trackFallback: '#4d0b86' },
  { token: '--pin-2', fallback: '#74c7ec', trackToken: '--pin-2-track', trackFallback: '#08347f' },
  { token: '--pin-3', fallback: '#fab387', trackToken: '--pin-3-track', trackFallback: '#6e2600' },
  { token: '--pin-4', fallback: '#a6e3a1', trackToken: '--pin-4-track', trackFallback: '#0c4a10' },
]);

// One pin per slot, so the capacity is the palette. Keeping these two in step
// by hand is what let the "no free slot" branch below look reachable.
const MAX_PINS = PIN_SLOTS.length;

function resolveSlotColor(slot, token, fallback) {
  const entry = PIN_SLOTS[slot];
  if (!entry) return '';
  if (typeof document !== 'undefined' && document.documentElement && typeof getComputedStyle === 'function') {
    const value = getComputedStyle(document.documentElement).getPropertyValue(entry[token]).trim();
    if (value) return value;
  }
  return entry[fallback];
}

// The chip, card and column colour.
function pinSlotColor(slot) {
  return resolveSlotColor(slot, 'token', 'fallback');
}

// The map colour for the same slot. Same hue, deep enough for the basemap.
function pinSlotTrackColor(slot) {
  return resolveSlotColor(slot, 'trackToken', 'trackFallback');
}

const tray = ensureTray();
const comparePanel = document.getElementById('compare-panel');
const compareBody = document.getElementById('compare-body');
const compareCloseBtn = document.getElementById('close-compare');

const pinned = [];          // [{ id, name, year, storm, slot, trackLayer }]
// A fraction of each storm's own life, not a wall-clock time: two storms
// decades apart share no instant, and "both halfway through" is the comparison
// a shared axis is for.
let timeFraction = 0;
let timeMarkers = [];

function ensureTray() {
  let el = document.getElementById('compare-tray');
  if (!el) {
    el = document.createElement('div');
    el.id = 'compare-tray';
    el.className = 'compare-tray glass';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', t('compare.title'));
    el.hidden = true;
    el.innerHTML = `
      <span class="ct-title">${t('compare.trayTitle')}</span>
      <div class="ct-chips" id="ct-chips"></div>
      <button class="ct-btn primary" id="ct-open">${t('compare.view')}</button>
      <button class="ct-btn" id="ct-clear" title="${t('compare.removeAllTitle')}">${t('compare.clearAll')}</button>
    `;
    (document.querySelector('#main') || document.body).appendChild(el);
    el.querySelector('#ct-open').addEventListener('click', openComparePanel);
    el.querySelector('#ct-clear').addEventListener('click', clearAll);
  }
  return el;
}

if (compareCloseBtn) compareCloseBtn.addEventListener('click', () => {
  hidePanel('compare-panel');
});

export function isPinned(stormId) {
  return pinned.some(p => p.id === stormId);
}

export function getPins() { return pinned.slice(); }

export async function setPinsByIds(ids) {
  await ensureStormsLoaded();
  while (pinned.length) removePin(pinned[0].id);
  for (const id of [...new Set(ids || [])].slice(0, MAX_PINS)) {
    const storm = getStorm(id);
    if (storm) await togglePin(storm);
  }
  notifyPinsChanged();
  return pinned.map(pin => pin.id);
}

export async function togglePin(storm) {
  await ensureStormsLoaded();
  const fullStorm = getStorm(storm.id) || storm;
  const idx = pinned.findIndex(p => p.id === fullStorm.id);
  if (idx >= 0) {
    removePin(fullStorm.id);
    return false;
  }
  if (pinned.length >= MAX_PINS) {
    // Replace the oldest pin if at capacity.
    removePin(pinned[0].id);
  }
  // The slot is the identity that persists; the colour is read from the theme
  // each time it is drawn, so switching theme cannot leave a track and its
  // column disagreeing.
  const used = new Set(pinned.map(p => p.slot));
  const slot = PIN_SLOTS.findIndex((_, index) => !used.has(index));
  const paneIndex = pinned.length < 2 ? pinned.length : null;
  const trackLayer = drawTrack(fullStorm, slot, paneIndex);
  pinned.push({
    id: fullStorm.id,
    name: fullStorm.name,
    year: fullStorm.year,
    storm: fullStorm,
    slot,
    paneIndex,
    trackLayer,
  });
  repackPanes();
  // Without this the markers only appeared once the slider was touched, while
  // the readout beside it already named both dates.
  updateSharedTime(timeFraction);
  refreshTray();
  refreshComparePanelIfOpen();
  notifyPinsChanged();
  return true;
}

function removePin(stormId) {
  const idx = pinned.findIndex(p => p.id === stormId);
  if (idx < 0) return;
  const pin = pinned[idx];
  if (pin.trackLayer) getMap().removeLayer(pin.trackLayer);
  pinned.splice(idx, 1);
  repackPanes();
  // A comparison of one storm is not a comparison, so the map goes back to
  // showing both panes whole rather than leaving half the map clipped away
  // with nothing on the other side of the divider.
  if (pinned.length < 2) setComparePaneMode('off');
  updateSharedTime(timeFraction);
  refreshTray();
  refreshComparePanelIfOpen();
  notifyPinsChanged();
}

/**
 * Keep the panes holding the first two pinned storms, whichever they now are.
 *
 * A slot is a colour and is never reused; a pane is a side of the split and has
 * to follow the order. Unpinning the first of three left slots 1 and 2 holding
 * the panes, so one pane was empty and one storm drew unclipped over both
 * halves.
 */
function repackPanes() {
  for (const [index, pin] of pinned.entries()) {
    const paneIndex = index < 2 ? index : null;
    if (pin.paneIndex === paneIndex) continue;
    pin.paneIndex = paneIndex;
    if (pin.trackLayer) getMap().removeLayer(pin.trackLayer);
    pin.trackLayer = drawTrack(pin.storm, pin.slot, paneIndex);
  }
}

/**
 * Put one marker on each of the first two tracks at the same fraction of its
 * own life, in that track's own pane so the swipe and the crossfade carry it.
 */
function updateSharedTime(fraction) {
  timeFraction = Math.min(1, Math.max(0, Number(fraction) || 0));
  const map = getMap();
  for (const marker of timeMarkers) map.removeLayer(marker);
  timeMarkers = [];
  if (pinned.length < 2) return;
  for (const pin of pinned) {
    const pane = comparePaneName(pin.paneIndex);
    if (!pane) continue;
    const point = trackPointAtFraction(pin.storm.track, timeFraction);
    if (!point) continue;
    const color = pinSlotTrackColor(pin.slot);
    const marker = L.circleMarker([point.lat, point.lon], {
      radius: 7,
      color: 'var(--crust)',
      fillColor: color,
      weight: 2,
      fillOpacity: 1,
      className: 'compare-time-marker',
      pane,
    });
    marker.bindTooltip(
      escapeHtml(`${formatStormName(pin.name)} ${pin.year} · ${formatSharedTime(point)}`),
      { direction: 'top' },
    );
    marker.addTo(map);
    timeMarkers.push(marker);
  }
  refreshSharedTimeReadout();
}

function formatSharedTime(point) {
  const value = String(point?.t || '');
  return value ? value.replace('T', ' ').replace(':00Z', ' UTC').replace('Z', ' UTC') : '';
}

function refreshSharedTimeReadout() {
  const host = compareBody?.querySelector('#cp-time-readout');
  if (!host) return;
  host.textContent = pinned
    .filter(pin => comparePaneName(pin.paneIndex))
    .map(pin => {
      const point = trackPointAtFraction(pin.storm.track, timeFraction);
      return `${formatStormName(pin.name)} ${pin.year}: ${point ? formatSharedTime(point) : '-'}`;
    })
    .join('  ·  ');
}

function notifyPinsChanged() {
  document.dispatchEvent(new CustomEvent('comparison-pins:change', {
    detail: { ids: pinned.map(pin => pin.id) },
  }));
}

function clearAll() {
  while (pinned.length) removePin(pinned[0].id);
  hidePanel('compare-panel');
}

// Takes the slot rather than a colour so that no caller can hand it the chip
// colour by mistake, which is how the track ended up unreadable on the map.
function drawTrack(storm, slot, paneIndex) {
  const color = pinSlotTrackColor(slot);
  const map = getMap();
  ensureComparePanes(map);
  // The first two pins get a pane of their own, which is what the swipe and
  // the crossfade act on. A third and fourth pin stay on the map's own overlay
  // pane: comparing four things side by side is two questions, not one.
  const pane = comparePaneName(paneIndex);
  const group = L.layerGroup(pane ? { pane } : {});
  const track = storm.track || [];
  for (let i = 1; i < track.length; i++) {
    const a = track[i - 1];
    const b = track[i];
    L.polyline([[a.lat, a.lon], [b.lat, b.lon]], {
      color,
      weight: 3,
      opacity: 0.85,
      lineJoin: 'round',
      className: 'compare-track',
      ...(pane ? { pane } : {}),
    }).addTo(group);
  }
  // Genesis dot.
  if (track.length) {
    L.circleMarker([track[0].lat, track[0].lon], {
      radius: 3, color, fillColor: color, weight: 1, fillOpacity: 0.9,
      ...(pane ? { pane } : {}),
    }).bindTooltip(escapeHtml(`${formatStormName(storm.name)} ${storm.year}`), { direction: 'top' }).addTo(group);
  }
  group.addTo(map);
  return group;
}

function refreshTray() {
  if (!pinned.length) {
    tray.hidden = true;
    return;
  }
  tray.hidden = false;
  const chips = tray.querySelector('#ct-chips');
  chips.innerHTML = pinned.map(p => `
    <span class="ct-chip" style="--pin-color:${pinSlotColor(p.slot)}">
      <span class="ct-dot" style="background:${pinSlotColor(p.slot)}"></span>
      <span class="ct-name">${escapeHtml(formatStormName(p.name))} ${p.year}</span>
      <button class="ct-remove" data-id="${p.id}" title="${t('compare.unpin')}">×</button>
    </span>
  `).join('');
  chips.querySelectorAll('.ct-remove').forEach(b => {
    b.addEventListener('click', () => removePin(b.dataset.id));
  });
}

export function openComparePanel() {
  showPanel('compare-panel');
  if (!pinned.length) {
    // If user clicks Compare with no pins, show a hint instead of an empty panel.
    compareBody.innerHTML = `
      <div class="cp-empty">
        <h2>${t('compare.title')}</h2>
        <p>${t('compare.emptyHint')}</p>
        <p class="hint">${t('compare.hintHtml', t('compare.pin'))}</p>
      </div>
    `;
    return;
  }
  renderComparePanel();
}

// The pin colour is read from the theme when a track is drawn and when a header
// is written, so switching theme has to redraw both or the table keeps the
// previous theme's colours while the map moves on. Before these were tokens the
// hexes were theme-invariant and there was nothing to update, which is also why
// they were unreadable in the light theme.
document.addEventListener('hm-settings:change', event => {
  if (event.detail?.key === 'windUnit') refreshComparePanelIfOpen();
  if (!['theme', 'palette', 'highContrast'].includes(event.detail?.key)) return;
  const map = getMap();
  for (const pin of pinned) {
    if (pin.trackLayer) map.removeLayer(pin.trackLayer);
    pin.trackLayer = drawTrack(pin.storm, pin.slot);
  }
  refreshTray();
  refreshComparePanelIfOpen();
});

function refreshComparePanelIfOpen() {
  if (!comparePanel || comparePanel.hidden) return;
  // Removing the final pin from inside the panel must not leave the stale
  // card behind — fall back to the same hint state openComparePanel() shows.
  if (pinned.length) renderComparePanel();
  else openComparePanel();
}

function renderComparePanel() {
  const comparisonRows = getComparisonRows({
    allStorms: getAllStorms(),
    windUnit: getSetting('windUnit'),
    locale: getDateLocale(),
  });
  const rowsById = new Map(comparisonRows.map(row => [row.id, row]));
  const cardRows = {
    peakWind: rowsById.get('peak-wind'),
    peakCategory: rowsById.get('peak-category'),
    minPressure: rowsById.get('minimum-pressure'),
    landfallCategory: rowsById.get('landfall-category'),
    landfalls: rowsById.get('us-landfalls'),
    states: rowsById.get('states-hit'),
  };
  const cards = pinned.map(p => {
    const s = p.storm;
    const peakLabel = formatComparisonValue(cardRows.peakCategory, p);
    const peakWind = formatComparisonValue(cardRows.peakWind, p);
    const lfLabel = formatComparisonValue(cardRows.landfallCategory, p);
    const lfClass = categoryClass(s.landfall_max_category);
    const minPres = formatComparisonValue(cardRows.minPressure, p);
    const landfalls = formatComparisonValue(cardRows.landfalls, p);
    const states = formatComparisonValue(cardRows.states, p);
    return `
      <div class="cp-card" style="--pin-color:${pinSlotColor(p.slot)}">
        <div class="cp-card-head">
          <span class="cp-swatch" style="background:${pinSlotColor(p.slot)}"></span>
          <h3>${escapeHtml(formatStormName(s.name))} (${s.year})</h3>
          <button class="cp-remove" data-id="${s.id}" title="${t('compare.unpin')}">×</button>
        </div>
        <div class="cp-meta">
          <span class="cat-pill ${lfClass}">${escapeHtml(lfLabel)} ${escapeHtml(t('compare.card.atLandfall'))}</span>
          <span>${escapeHtml(cardRows.peakWind.label)}: <strong>${escapeHtml(peakLabel)} · ${escapeHtml(peakWind)}</strong></span>
          <span>${escapeHtml(cardRows.minPressure.label)}: <strong>${escapeHtml(minPres)}</strong></span>
          <span>${escapeHtml(cardRows.landfalls.label)}: <strong>${escapeHtml(landfalls)}</strong> · ${escapeHtml(states)}</span>
        </div>
        <div class="cp-chart" data-storm-id="${s.id}"></div>
      </div>
    `;
  }).join('');

  // Side-by-side stat table with diff highlighting.
  // Compute min/max for diff highlighting.
  const extrema = {};
  for (const row of comparisonRows) {
    const values = pinned.map(row.getValue).filter(Number.isFinite);
    if (row.kind === 'number' && values.length > 0) {
      extrema[row.id] = {
        max: Math.max(...values),
        min: Math.min(...values),
        direction: row.direction || 'higher',
      };
    }
  }

  const headerCols = pinned.map(p => `<th style="color:${pinSlotColor(p.slot)}"><span class="cp-header-swatch" style="background:${pinSlotColor(p.slot)}" aria-hidden="true"></span>${escapeHtml(formatStormName(p.name))} ${p.year}</th>`).join('');
  const tableBody = comparisonRows.map(row => {
    const cells = pinned.map(p => {
      const val = row.getValue(p);
      const displayVal = escapeHtml(formatComparisonValue(row, p));
      
      // Apply diff highlighting for numeric columns.
      let highlight = '';
      if (row.kind === 'number' && extrema[row.id] && Number.isFinite(val)) {
        const preferred = extrema[row.id].direction === 'lower' ? extrema[row.id].min : extrema[row.id].max;
        const trailing = extrema[row.id].direction === 'lower' ? extrema[row.id].max : extrema[row.id].min;
        if (val === preferred) {
          highlight = ' class="cp-cell-max"';
        } else if (val === trailing) {
          highlight = ' class="cp-cell-min"';
        }
      }
      
      return `<td${highlight}>${displayVal}</td>`;
    }).join('');
    return `<tr><th>${escapeHtml(row.label)}</th>${cells}</tr>`;
  }).join('');

  compareBody.innerHTML = `
    <h2 id="compare-panel-title">${t('compare.title')}</h2>
    <p class="cp-hint">${t('compare.trackHint')}</p>
    <div class="cp-actions">
      <button class="export-btn" id="cp-export-btn" title="${t('compare.exportCsvTitle')}">📥 ${t('btn.exportCSV')}</button>
    </div>
    <div class="cp-cards">${cards}</div>
${renderMapCompareControls()}
    <h3 class="panel-section-h3">Side-by-side</h3>
    <div class="cp-table-wrap">
      <table class="cp-table">
        <thead><tr><th scope="col"><span class="visually-hidden">${escapeHtml(t('table.column.name'))}</span></th>${headerCols}</tr></thead>
        <tbody>${tableBody}</tbody>
      </table>
    </div>
  `;

  wireMapCompareControls();

  // Wire up export button
  const exportBtn = compareBody.querySelector('#cp-export-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', () => exportComparisonCSV(pinned));
  }

  // Render mini intensity chart for each pinned storm.
  for (const p of pinned) {
    const host = compareBody.querySelector(`.cp-chart[data-storm-id="${p.id}"]`);
    if (host) renderIntensityChart(host, p.storm);
  }
  compareBody.querySelectorAll('.cp-remove').forEach(b => {
    b.addEventListener('click', () => removePin(b.dataset.id));
  });
}


/**
 * The map half of the comparison: one map, two clipped panes, and two range
 * inputs. Only offered once two storms are pinned, because a divider with
 * nothing on one side of it is a control that cannot do anything.
 */
function renderMapCompareControls() {
  if (pinned.length < 2) return '';
  const mode = getComparePaneMode();
  const modes = [
    ['off', t('compare.map.modeOff')],
    ['swipe', t('compare.map.modeSwipe')],
    ['fade', t('compare.map.modeFade')],
  ];
  const named = pinned.filter(pin => comparePaneName(pin.paneIndex));
  return `
    <fieldset class="cp-map-compare" id="cp-map-compare">
      <legend>${escapeHtml(t('compare.map.title'))}</legend>
      <p class="cp-hint">${escapeHtml(t(isComparePaneStacked() ? 'compare.map.hintStacked' : 'compare.map.hint'))}</p>
      <div class="cp-map-modes" role="radiogroup" aria-label="${escapeHtml(t('compare.map.title'))}">
        ${modes.map(([value, label]) => `
          <label class="cp-map-mode">
            <input type="radio" name="cp-map-mode" value="${value}"${value === mode ? ' checked' : ''}>
            <span>${escapeHtml(label)}</span>
          </label>`).join('')}
      </div>
      <div class="cp-map-slider">
        <label for="cp-divider">${escapeHtml(t(mode === 'fade' ? 'compare.map.mix' : 'compare.map.divider'))}</label>
        <input type="range" id="cp-divider" min="0" max="100" step="1" value="${getComparePanePosition()}"
          ${mode === 'off' ? 'disabled' : ''}
          aria-describedby="cp-divider-ends">
        <span id="cp-divider-ends" class="cp-hint">${escapeHtml(
    named.map(pin => `${formatStormName(pin.name)} ${pin.year}`).join(` ${t('compare.map.versus')} `),
  )}</span>
      </div>
      <div class="cp-map-slider">
        <label for="cp-time">${escapeHtml(t('compare.map.sharedTime'))}</label>
        <input type="range" id="cp-time" min="0" max="100" step="1" value="${Math.round(timeFraction * 100)}">
        <span id="cp-time-readout" class="cp-hint" role="status"></span>
      </div>
    </fieldset>`;
}

function wireMapCompareControls() {
  const fieldset = compareBody.querySelector('#cp-map-compare');
  if (!fieldset) return;
  const divider = fieldset.querySelector('#cp-divider');
  fieldset.querySelectorAll('input[name="cp-map-mode"]').forEach(radio => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      const mode = setComparePaneMode(radio.value);
      // Patched, not re-rendered. Re-rendering from inside the handler
      // destroyed the radio that fired it, so an arrow key moved the selection
      // once and then dropped focus onto the panel heading: the third option
      // could not be reached from the keyboard at all.
      const label = fieldset.querySelector('label[for="cp-divider"]');
      if (label) label.textContent = t(mode === 'fade' ? 'compare.map.mix' : 'compare.map.divider');
      if (divider) divider.disabled = mode === 'off';
    });
  });
  divider?.addEventListener('input', () => setComparePanePosition(divider.value));
  // The hint names the orientation, and the orientation follows the viewport.
  document.addEventListener('hm-compare-panes:orientation', () => {
    const hint = fieldset.querySelector('.cp-hint');
    if (hint) {
      hint.textContent = t(isComparePaneStacked() ? 'compare.map.hintStacked' : 'compare.map.hint');
    }
  });
  const time = fieldset.querySelector('#cp-time');
  time?.addEventListener('input', () => updateSharedTime(Number(time.value) / 100));
  refreshSharedTimeReadout();
}

// Closing the panel takes the controls away, so it takes the split away too:
// half a clipped map with nothing on screen to unclip it is a state the reader
// cannot get out of without finding the panel again.
document.addEventListener('hm-panel:hidden', event => {
  if (event.detail?.id === 'compare-panel') setComparePaneMode('off');
});

/** Export comparison table + narratives as CSV. */
function exportComparisonCSV(storms) {
  if (!storms || storms.length === 0) return;
  const csvContent = buildComparisonCSVText({
    storms,
    allStorms: getAllStorms(),
    translate: t,
    windUnit: getSetting('windUnit'),
    locale: getDateLocale(),
  });

  // Trigger download
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const objectUrl = URL.createObjectURL(blob);
  link.href = objectUrl;
  link.download = `HurricaneMap-comparison-${new Date().toISOString().split('T')[0]}.csv`;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
