import { categoryLabel, ensureStormsLoaded, formatTime, getAllStorms, getLandfalls, loadNearbyPasses } from './data.js';
import { bearingDeg, compassText, passThroughCircle } from './metrics.js';
import { getMap } from './map.js';
import { escapeHtml, formatStormName } from './html-utils.js';
import { showPanel, hidePanel } from './panels.js';
import { t } from './i18n.js';
import { formatDistance, formatWindWithKnots, getSetting } from './settings.js';
import { cancelWindContext, renderWindContextForPoint } from './wind-context.js';
import { clearUserPoint, loadUserPoint, saveUserPoint } from './user-point.js';
import { findPlaces, loadPlaces } from './place-lookup.js';

function getSavedUserPoint() {
  return loadUserPoint();
}

const L = window.L;

// 50, 100 and 200 miles, or the round number of kilometers next to each.
const RADIUS_OPTIONS = [80.5, 160.9, 321.9];
const radiusLabel = km => formatDistance(getSetting('windUnit') === 'kmh' ? Math.round(km / 10) * 10 : km);

let circle = null;
let panelEl = null;
let active = false;
let searchGeneration = 0;
let windContextController = null;
let currentRadius = RADIUS_OPTIONS[1];
let onSelectStorm = null;
// The ZIP code or town the circle was placed from, shown in the heading.
let placeLabel = null;

export function initSpatialSearch(onSelect) {
  onSelectStorm = onSelect;
  const map = getMap();
  map.on('contextmenu', async (e) => {
    if (!active) return;
    e.originalEvent.preventDefault();
    await performSearch(e.latlng.lat, e.latlng.lng, { label: null });
  });
  document.addEventListener('hm-settings:change', ({ detail }) => {
    if (detail.key !== 'windUnit' || !circle) return;
    const { lat, lng } = circle.getLatLng();
    performSearch(lat, lng, { show: false });
  });
}

export function toggleSpatialMode() {
  active = !active;
  const map = getMap();
  map.getContainer().style.cursor = active ? 'crosshair' : '';
  if (active) renderPrompt();
  if (!active) clearSearch();
  // Keep the header toggle in sync even when mode is exited from the results
  // panel's close button rather than the toolbar.
  document.dispatchEvent(new CustomEvent('spatial-mode:change', { detail: { active } }));
  return active;
}

export function isSpatialActive() { return active; }

function clearSearch() {
  searchGeneration++;
  windContextController?.abort();
  windContextController = null;
  // A retry runs with no caller signal, so aborting the controller above does
  // not reach it. Closing the panel has to stop it too, or five NHC GIS
  // requests keep running against a host nobody can see.
  cancelWindContext();
  if (circle) { getMap().removeLayer(circle); circle = null; }
  if (panelEl && !panelEl.hidden) hidePanel('spatial-results');
}

async function performSearch(lat, lon, { show = true, label = placeLabel } = {}) {
  placeLabel = label;
  const generation = ++searchGeneration;
  windContextController?.abort();
  windContextController = new AbortController();
  const map = getMap();
  if (circle) map.removeLayer(circle);
  circle = L.circle([lat, lon], {
    radius: currentRadius * 1000,
    color: '#cba6f7',
    weight: 2,
    opacity: 0.7,
    fillColor: '#cba6f7',
    fillOpacity: 0.08,
    interactive: false,
  }).addTo(map);

  const [, nearby] = await Promise.all([ensureStormsLoaded(), loadNearbyPasses().catch(() => null)]);
  if (!active || generation !== searchGeneration) return;
  const landfallStorms = getAllStorms();
  const results = [];
  for (const storm of [...landfallStorms, ...(nearby ?? [])]) {
    const pass = passThroughCircle(storm, lat, lon, currentRadius);
    if (!pass) continue;
    results.push({
      // Only a storm with a U.S. landfall has a page to open.
      storm_id: storm.us_landfalls ? storm.id : null,
      name: storm.name,
      year: storm.year,
      how: describePass(storm, pass),
      category: pass.category,
      distance_km: pass.distance_km,
      // Under half a mile reads as 0 mi, where a direction means nothing.
      bearing: pass.distance_km < 0.8 ? '' : compassText(bearingDeg(lat, lon, pass.track_point.lat, pass.track_point.lon)),
      peak_wind: pass.peak_wind,
      when: pass.track_point.t,
    });
  }
  results.sort((a, b) => a.distance_km - b.distance_km);
  // Results claim the one side lane every panel shares. A redraw leaves a
  // panel the reader minimized where it is.
  ensurePanel();
  if (show) showPanel('spatial-results');
  const windHost = renderResults(results, lat, lon, { complete: Boolean(nearby && landfallStorms.length) });
  renderWindContextForPoint(windHost, lat, lon, { signal: windContextController.signal }).then(() => {
    if (!active || generation !== searchGeneration) windHost.replaceChildren();
  });
}

function describePass(storm, pass) {
  if (storm.us_landfalls) {
    const states = [...new Set(storm.us_landfalls.map(landfall => landfall.state))];
    return t('spatial.landfallIn', states.join(', '));
  }
  return t(pass.over_land ? 'spatial.passedOverLand' : 'spatial.passedOffshore');
}

function ensurePanel() {
  if (!panelEl) {
    panelEl = document.createElement('div');
    panelEl.id = 'spatial-results';
    panelEl.className = 'spatial-results glass';
    panelEl.hidden = true;
    panelEl.setAttribute('role', 'region');
    panelEl.setAttribute('aria-label', t('spatial.title'));
    // Results render into a child body so the panel manager's injected chrome
    // (minimize button / restore tab) on the root survives re-renders.
    const bodyEl = document.createElement('div');
    bodyEl.className = 'sp-body';
    panelEl.appendChild(bodyEl);
    document.body.appendChild(panelEl);
  }
  return panelEl.querySelector('.sp-body');
}

function wireLocateButton(spBody) {
  spBody.querySelector('.sp-locate-btn')?.addEventListener('click', event => {
    const status = spBody.querySelector('.sp-location-status');
    if (!navigator.geolocation) {
      status.textContent = t('spatial.errorUnavailable');
      event.target.disabled = true;
      return;
    }
    event.target.disabled = true;
    event.target.textContent = t('spatial.locating');
    status.textContent = '';
    navigator.geolocation.getCurrentPosition(
      position => {
        if (!active) return;
        const { latitude, longitude } = position.coords;
        const remember = !!spBody.querySelector('.sp-remember-location')?.checked;
        saveUserPoint(latitude, longitude, { remember });
        getMap().setView([latitude, longitude], Math.max(getMap().getZoom(), 6));
        performSearch(latitude, longitude, { label: null });
      },
      error => {
        if (!active) return;
        event.target.disabled = false;
        event.target.textContent = `📍 ${t('spatial.useMyLocation')}`;
        const key = error?.code === 1
          ? 'spatial.errorPermission'
          : error?.code === 3
            ? 'spatial.errorTimeout'
            : 'spatial.errorUnavailable';
        status.textContent = t(key);
      },
      { maximumAge: 300_000, timeout: 15_000 },
    );
  });
  spBody.querySelector('.sp-clear-location')?.addEventListener('click', event => {
    clearUserPoint();
    const remember = spBody.querySelector('.sp-remember-location');
    if (remember) remember.checked = false;
    event.currentTarget.disabled = true;
    spBody.querySelector('.sp-location-status').textContent = t('spatial.locationCleared');
  });
}

function locationPrivacyControls() {
  const point = getSavedUserPoint();
  const remembered = point?.retention === 'device';
  const status = point
    ? t(remembered ? 'spatial.locationDevice' : 'spatial.locationSession')
    : '';
  return `
    <div class="sp-location-privacy">
      <p>${escapeHtml(t('spatial.locationPrivacy'))}</p>
      <label>
        <input class="sp-remember-location" type="checkbox"${remembered ? ' checked' : ''}>
        <span><strong>${escapeHtml(t('spatial.rememberLocation'))}</strong><small>${escapeHtml(t('spatial.rememberHelp'))}</small></span>
      </label>
      <div class="sp-location-actions">
        <button class="text-btn sp-clear-location" type="button"${point ? '' : ' disabled'}>${escapeHtml(t('spatial.clearLocation'))}</button>
        <span class="sp-location-status" role="status" aria-live="polite">${escapeHtml(status)}</span>
      </div>
    </div>`;
}

function placeForm() {
  return `
    <form class="sp-place-form" role="search">
      <label for="sp-place-input">${escapeHtml(t('spatial.placeLabel'))}</label>
      <div class="sp-place-row">
        <input id="sp-place-input" class="sp-place-input" type="search" autocomplete="off" spellcheck="false"
          placeholder="${escapeHtml(t('spatial.placePlaceholder'))}" aria-describedby="sp-place-help">
        <button class="text-btn sp-place-go" type="submit">${escapeHtml(t('spatial.placeGo'))}</button>
      </div>
      <small id="sp-place-help">${escapeHtml(t('spatial.placePrivacy'))}</small>
      <div class="sp-place-matches" role="status" aria-live="polite"></div>
    </form>`;
}

function goToPlace(place) {
  getMap().setView([place.lat, place.lon], Math.max(getMap().getZoom(), 7));
  performSearch(place.lat, place.lon, { label: place.label });
}

function wirePlaceForm(spBody) {
  const form = spBody.querySelector('.sp-place-form');
  form?.addEventListener('submit', async event => {
    event.preventDefault();
    const query = form.querySelector('.sp-place-input').value;
    const out = form.querySelector('.sp-place-matches');
    if (!query.trim()) return;
    let matches;
    try {
      matches = findPlaces(query, await loadPlaces());
    } catch {
      out.textContent = t('spatial.placeFailed');
      return;
    }
    if (!active) return;
    if (matches.length === 1) {
      goToPlace(matches[0]);
      return;
    }
    if (!matches.length) {
      out.textContent = t('spatial.placeNone', query.trim());
      return;
    }
    out.innerHTML = `<span>${escapeHtml(t('spatial.placeChoose'))}</span>
      ${matches.map((place, index) => `<button class="text-btn sp-place-match" type="button" data-place="${index}">${escapeHtml(place.label)}</button>`).join('')}`;
    out.querySelectorAll('[data-place]').forEach(button => button.addEventListener('click', () => {
      goToPlace(matches[Number(button.dataset.place)]);
    }));
  });
}

/** Nearby search centred on a ZIP code or town chosen in the main search box. */
export function searchNearPlace(place) {
  if (!place) return;
  if (!active) toggleSpatialMode();
  goToPlace(place);
}

/** Empty-state prompt shown when spatial mode is armed but nothing searched. */
function renderPrompt() {
  const spBody = ensurePanel();
  showPanel('spatial-results');
  spBody.innerHTML = `
    <div class="sp-header">
      <h2>${t('spatial.title')}</h2>
      <button class="close-btn" aria-label="${escapeHtml(t('spatial.close'))}">×</button>
    </div>
    <p class="sp-hint">${t('spatial.hint')}</p>
    ${placeForm()}
    <button class="text-btn sp-locate-btn" type="button">📍 ${t('spatial.useMyLocation')}</button>
    ${locationPrivacyControls()}
  `;
  spBody.querySelector('.close-btn').addEventListener('click', () => {
    clearSearch();
    if (active) toggleSpatialMode();
  });
  wireLocateButton(spBody);
  wirePlaceForm(spBody);
  // Start loading the list now so the first search doesn't wait on it.
  loadPlaces().catch(() => {});
}

function renderResults(results, lat, lon, { complete }) {
  const spBody = ensurePanel();
  const held = spBody.contains(document.activeElement) ? document.activeElement : null;
  const countLabel = results.length === 1
    ? t('spatial.countOne', radiusLabel(currentRadius))
    : t('spatial.countMany', results.length, radiusLabel(currentRadius));

  const radiusBtns = RADIUS_OPTIONS.map(r =>
    `<button class="sp-radius-btn${r === currentRadius ? ' active' : ''}" data-km="${r}">${radiusLabel(r)}</button>`
  ).join('');

  spBody.innerHTML = `
    <div class="sp-header">
      <h2>${escapeHtml(placeLabel ? t('spatial.nearPlace', placeLabel) : t('spatial.near', lat.toFixed(2), lon.toFixed(2)))}</h2>
      <button class="close-btn" aria-label="${escapeHtml(t('spatial.close'))}">×</button>
    </div>
    <div class="sp-controls">${radiusBtns}<button class="text-btn sp-locate-btn" type="button">📍 ${t('spatial.useMyLocation')}</button></div>
    ${placeForm()}
    ${locationPrivacyControls()}
    ${complete ? '' : `<p class="sp-incomplete" role="alert">${escapeHtml(t('spatial.incomplete'))}
      <button class="text-btn sp-retry" type="button">${escapeHtml(t('feeds.retry'))}</button></p>`}
    <div class="sp-count">${escapeHtml(countLabel)}</div>
    <p class="sp-hint">${escapeHtml(t('spatial.resultsHint'))}</p>
    <ul class="sp-list">
      ${results.map(r => `
        <li${r.storm_id ? ` data-sid="${escapeHtml(r.storm_id)}" tabindex="0"` : ''}>
          <span class="sp-name">${escapeHtml(formatStormName(r.name))} ${escapeHtml(r.year)}</span>
          <span class="sp-meta">${escapeHtml(categoryLabel(r.category))} · ${escapeHtml(formatDistance(r.distance_km))}${r.bearing ? ` ${escapeHtml(r.bearing)}` : ''} · ${escapeHtml(formatWindWithKnots(r.peak_wind))}</span>
          <span class="sp-pass">${escapeHtml(r.how)} · ${escapeHtml(t('spatial.closestAt', formatTime(r.when)))}</span>
        </li>
      `).join('')}
    </ul>
    <div class="wind-context-host"></div>
  `;

  spBody.querySelector('.close-btn').addEventListener('click', () => {
    clearSearch();
    if (active) toggleSpatialMode();
  });

  spBody.querySelector('.sp-retry')?.addEventListener('click', () => performSearch(lat, lon));

  spBody.querySelectorAll('.sp-radius-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentRadius = Number(btn.dataset.km);
      performSearch(lat, lon);
    });
  });
  wireLocateButton(spBody);
  wirePlaceForm(spBody);
  if (held?.dataset.km) spBody.querySelector(`[data-km="${held.dataset.km}"]`).focus({ preventScroll: true });
  else if (held?.classList.contains('sp-retry')) spBody.querySelector('.sp-retry')?.focus({ preventScroll: true });

  if (onSelectStorm) {
    spBody.querySelectorAll('li[data-sid]').forEach(li => {
      const handler = () => {
        const lf = getLandfalls().find(x => x.storm_id === li.dataset.sid);
        if (lf) onSelectStorm(lf);
      };
      li.addEventListener('click', handler);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') handler(); });
    });
  }
  return spBody.querySelector('.wind-context-host');
}
