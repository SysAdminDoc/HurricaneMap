// HurricaneMap entry point.
import {
  loadInitial, ensureOptionalData, getLandfalls, getStats, getMetadata, filterLandfalls,
} from './data.js';
import { initMap, renderLandfalls, focusLandfall, showTrack, clearTracks, setHeatmap, announceToLiveRegion } from './map.js';
import { renderTrackColorLegend } from './track-ramps.js';
import { applyPaletteToBody, applyThemeToRoot, getSetting, hasStoredSetting, invalidatePaletteCache, setSetting } from './settings.js';
import { getDateLocale, getLocale, initLocale, initLocaleReady, setLocale, t, translateStaticElements } from './i18n.js';
import { mountTimeline, highlightYearRange, redraw as redrawTimeline } from './timeline.js';
import { refreshSeasonSummary } from './season.js';
import { recordView } from './search-history.js';
import { initPerformanceMonitoring } from './perf.js';
import { initServiceWorkerUpdates } from './sw-updates.js';
import { escapeHtml } from './html-utils.js';
import {
  YEAR_FALLBACK_MIN, YEAR_FALLBACK_MAX,
  applyHashToFilters, createDefaultFilters, encodeHashState, panelIntentFromHash,
  normalizeAdvisoryReplayState,
  viewOptionsFromDecoded, currentDataRevision,
} from './url-state.js';
import { applyLauncherPanel, openLauncherPanelId, wireLauncherPanelUrl } from './shell-navigation.js';
import { initCitationUI, mountCitationHost } from './citation-ui.js';
import { initGlobalErrorSurface } from './errors.js';
import { initHeaderTooltips } from './tooltips.js';
import { createFilterController, renderEmptyFilterState } from './filter-controller.js';
import { wireApplicationShell } from './shell-ui.js';
import { initSavedViewsUI } from './saved-views-ui.js';
import { purgeLegacyUserPoint } from './user-point.js';
import { initManifestLocale } from './manifest-locale.js';

initGlobalErrorSurface();
purgeLegacyUserPoint();

let YEAR_MIN_DEFAULT = YEAR_FALLBACK_MIN;
let YEAR_MAX_DEFAULT = YEAR_FALLBACK_MAX;

const filters = createDefaultFilters({ yearMin: YEAR_MIN_DEFAULT, yearMax: YEAR_MAX_DEFAULT });

// Track currently-opened storm so URL hash can encode it.
let openStormId = null;
let comparisonIds = [];
let advisoryReplayState = null;
let currentVisibleLandfalls = [];

function deferNonCritical(task) {
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(() => task(), { timeout: 2500 });
  } else {
    setTimeout(task, 300);
  }
}

function once(loader) {
  let promise = null;
  return () => {
    if (!promise) promise = loader();
    return promise;
  };
}

// The storm panel, the statistics panel and the text report are the surfaces
// that read the deferred datasets. Each fetches its module and that data at the
// same time, so opening one costs a single round trip rather than two.
const loadPanel = once(async () => (await Promise.all([import('./panel.js'), ensureOptionalData()]))[0]);
const loadStats = once(async () => (await Promise.all([import('./stats.js'), ensureOptionalData()]))[0]);
const loadOnThisDate = once(() => import('./on-this-date.js'));
const loadCompare = once(() => import('./compare.js'));
const loadState = once(() => import('./state.js'));
const loadActive = once(() => import('./active.js'));
const loadSurge = once(() => import('./surge.js'));
const loadPopulation = once(() => import('./population.js'));
const loadOnboarding = once(() => import('./onboarding.js'));
const loadGlossary = once(() => import('./glossary.js'));
const loadKeyboard = once(() => import('./keyboard.js'));
const loadGlobe3D = once(() => import('./globe3d.js'));
const loadExport = once(() => import('./export.js'));
const loadReport = once(async () => (await Promise.all([import('./report.js'), ensureOptionalData()]))[0]);
const loadQgis = once(() => import('./qgis.js'));
const loadTableView = once(() => import('./table-view.js'));
const loadSpatialSearch = once(() => import('./spatial-search.js'));
const loadPrep = once(() => import('./prep.js'));
const loadEvac = once(() => import('./evac.js'));
const loadPoster = once(() => import('./poster.js'));
const loadSST = once(() => import('./sst.js'));
const loadOptionalFeeds = once(() => import('./optional-feeds.js'));
const loadStorageManager = once(() => import('./storage-manager.js'));
const loadOfflineDiagnostics = once(() => import('./diagnostics.js'));

async function showStormLazy(landfall, options = {}) {
  const { showStorm } = await loadPanel();
  return showStorm(landfall, options);
}

async function openStateLazy(stateName) {
  const { openState } = await loadState();
  return openState(stateName);
}

async function setSurgeCategoryLazy(category) {
  const { setSurgeCategory } = await loadSurge();
  return setSurgeCategory(category);
}

async function setPopulationLazy(enabled) {
  const { setPopulation } = await loadPopulation();
  return setPopulation(enabled);
}

async function maybeStartOnboardingLazy(options) {
  const { maybeStartOnboarding } = await loadOnboarding();
  return maybeStartOnboarding(options);
}

async function openGlossaryLazy() {
  const glossary = await loadGlossary();
  await glossary.initGlossary();
  glossary.showGlossary();
}

async function lazyStartActiveStormPolling() {
  const { startActiveStormPolling } = await loadActive();
  return startActiveStormPolling();
}

// A fragment that arrived carrying a unit or a damage mode keeps carrying it,
// so forwarding a link somebody shared does not quietly drop what they shared.
// A cold load with nothing in the fragment still gets none.
let arrivedWithQualifiers = false;

function writeHash() {
  const newHash = encodeHashState(filters, {
    keepQualifiers: arrivedWithQualifiers,
    openStormId,
    openPanel: openLauncherPanelId(),
    comparisonIds,
    advisoryReplay: advisoryReplayState,
    windUnit: getSetting('windUnit'),
    damageMode: getSetting('damageMode'),
    trackColorBy: getSetting('trackColorBy'),
    yearMinDefault: YEAR_MIN_DEFAULT,
    yearMaxDefault: YEAR_MAX_DEFAULT,
    dataRevision: currentDataRevision(),
  });
  // Skip the no-op replaceState when nothing actually changed.
  const cur = location.hash || '';
  if (cur === newHash) return;
  history.replaceState(null, '', newHash || location.pathname + location.search);
}

const els = {
  headerActions: document.querySelector('.header-actions'),
  yearMin: document.getElementById('year-min'),
  yearMax: document.getElementById('year-max'),
  clearYearFilter: document.getElementById('clear-year-filter'),
  catBtns: document.querySelectorAll('.cat-btn'),
  stateFilter: document.getElementById('state-filter'),
  searchInput: document.getElementById('search-input'),
  searchResults: document.getElementById('search-results'),
  searchHistoryActions: document.getElementById('search-history-actions'),
  filtersPanel: document.getElementById('filters'),
  showTracks: document.getElementById('show-tracks'),
  showHeatmap: document.getElementById('show-heatmap'),
  showRetiredOnly: document.getElementById('show-retired-only'),
  surgeCategory: document.getElementById('surge-category'),
  showPopulation: document.getElementById('show-population'),
  showSST: document.getElementById('show-sst'),
  resetFilters: document.getElementById('reset-filters'),
  undoResetFilters: document.getElementById('undo-reset-filters'),
  visibleCount: document.getElementById('visible-count'),
  stormCount: document.getElementById('storm-count'),
  toggleFiltersBtn: document.getElementById('toggle-filters'),
  toggleStatsBtn: document.getElementById('toggle-stats'),
  toggleCompareBtn: document.getElementById('toggle-compare'),
  toggleOnThisDateBtn: document.getElementById('toggle-on-this-date'),
  toggleGlobeBtn: document.getElementById('toggle-globe3d'),
  toggleInfoBtn: document.getElementById('toggle-info'),
  glossaryBtn: document.getElementById('toggle-glossary'),
  toggleMobileActionsBtn: document.getElementById('toggle-mobile-actions'),
  mobileActionsMenu: document.getElementById('mobile-actions-menu'),
  exportBtn: document.getElementById('export-publication'),
  reportBtn: document.getElementById('generate-report'),
  qgisBtn: document.getElementById('export-qgis'),
  tableViewBtn: document.getElementById('toggle-table-view'),
  prepBtn: document.getElementById('toggle-prep'),
  evacBtn: document.getElementById('toggle-evac'),
  posterBtn: document.getElementById('toggle-poster'),
  infoModal: document.getElementById('info-modal'),
  closeInfo: document.getElementById('close-info'),
  aomlValidation: document.getElementById('aoml-validation'),
  dataProvenanceBody: document.getElementById('data-provenance-body'),
  archiveCoverageBody: document.getElementById('archive-coverage-body'),
  contactedHostsBody: document.getElementById('contacted-hosts-body'),
  loading: document.getElementById('loading'),
};

const loadAboutRenderer = once(async () => {
  const { createAboutRenderer } = await import('./about-ui.js');
  return createAboutRenderer({
    aomlValidation: els.aomlValidation,
    dataProvenanceBody: els.dataProvenanceBody,
    archiveCoverageBody: els.archiveCoverageBody,
    contactedHostsBody: els.contactedHostsBody,
  });
});

async function renderAbout() {
  const [aboutRenderer] = await Promise.all([loadAboutRenderer(), ensureOptionalData()]);
  aboutRenderer.renderAomlValidation();
  aboutRenderer.renderDataProvenance();
  aboutRenderer.renderArchiveCoverage();
  aboutRenderer.renderContactedHosts();
}

const filterController = createFilterController({
  filters,
  elements: els,
  yearDefaults,
  applyFilters,
  openState: openStateLazy,
  setSurgeCategory: setSurgeCategoryLazy,
  setPopulation: setPopulationLazy,
  loadSST,
  resetTrackCache: () => { lastTracksKey = ''; },
});

function syncYearBoundsFromData() {
  const range = getMetadata()?.coverage?.year_range || getStats()?.year_range;
  if (!Array.isArray(range) || range.length !== 2) return;
  const [minYear, maxYear] = range.map(Number);
  if (!Number.isInteger(minYear) || !Number.isInteger(maxYear) || minYear > maxYear) return;

  const wasAtFallback = filters.yearMin === YEAR_FALLBACK_MIN && filters.yearMax === YEAR_FALLBACK_MAX;
  YEAR_MIN_DEFAULT = minYear;
  YEAR_MAX_DEFAULT = maxYear;
  if (wasAtFallback) {
    filters.yearMin = YEAR_MIN_DEFAULT;
    filters.yearMax = YEAR_MAX_DEFAULT;
  }
  updateYearControlBounds();
}

function updateYearControlBounds() {
  if (els.yearMin) {
    els.yearMin.min = String(YEAR_MIN_DEFAULT);
    els.yearMin.max = String(YEAR_MAX_DEFAULT);
  }
  if (els.yearMax) {
    els.yearMax.min = String(YEAR_MIN_DEFAULT);
    els.yearMax.max = String(YEAR_MAX_DEFAULT);
  }
  if (els.clearYearFilter) {
    els.clearYearFilter.title = t('filters.clearYearTitle', YEAR_MIN_DEFAULT, YEAR_MAX_DEFAULT);
  }
}

async function boot() {
  // Initialize locale (before any rendering). Browser-language detection in
  // initLocale() only holds when the user hasn't explicitly picked a language
  // — the settings default ('en') is always truthy and previously reverted
  // first-time Spanish/Creole visitors to English unconditionally.
  initLocale();
  // Spanish and Creole catalogs load on demand, so wait for whichever this
  // reader needs before the first translation pass. Otherwise the shell paints
  // in English and flips a moment later. English resolves immediately, since
  // its catalog is imported with the module.
  await (hasStoredSetting('locale') ? setLocale(getSetting('locale')) : initLocaleReady());
  initManifestLocale(getLocale());
  translateStaticElements();
  initCitationUI();
  mountCitationHost(document.getElementById('about-citation-host'));

  // Start performance monitoring early
  initPerformanceMonitoring();
  // Persistence is requested when the user actually saves offline data, not
  // here: at boot there is nothing to protect, Chromium decides on engagement
  // it has not yet seen, and Firefox would prompt with no context.

  applyThemeToRoot();
  applyPaletteToBody();
  // Apply high-contrast mode if enabled
  if (getSetting('highContrast')) {
    document.documentElement.classList.add('high-contrast');
  }
  if (getSetting('reducedMotion')) {
    document.documentElement.classList.add('reduce-motion');
  }
  const map = initMap();
  const skipLink = document.querySelector('.skip-to-content');
  const mainTarget = document.getElementById('main');
  skipLink?.addEventListener('click', () => {
    requestAnimationFrame(() => mainTarget?.focus({ preventScroll: true }));
  });
  await loadInitial();
  syncYearBoundsFromData();
  filterController.populateStateFilter(getStats()?.by_state);
  // Capture PWA launcher tokens before applyFilters() canonicalizes the hash.
  const arrivalHash = location.hash;
  const startupLauncherAction = panelIntentFromHash(arrivalHash);
  // Restore filters from URL hash BEFORE first render so the user's
  // permalink reproduces what they shared.
  const restored = applyHashToFilters(filters, location.hash, {
    yearMinDefault: YEAR_MIN_DEFAULT,
    yearMaxDefault: YEAR_MAX_DEFAULT,
    knownStates: getStats()?.by_state || {},
  });
  restoreExtendedView(restored);
  syncFilterUiFromState();
  applyFilters();
  wireApplicationShell({
    elements: els,
    filters,
    filterController,
    load: {
      stats: loadStats,
      compare: loadCompare,
      onThisDate: loadOnThisDate,
      globe3d: loadGlobe3D,
      export: loadExport,
      report: loadReport,
      qgis: loadQgis,
      tableView: loadTableView,
      prep: loadPrep,
      evac: loadEvac,
      poster: loadPoster,
      spatialSearch: loadSpatialSearch,
    },
    onLandfallClick,
    onPlace: place => loadSpatialSearch().then(({ searchNearPlace }) => searchNearPlace(place)),
    getVisibleLandfalls: () => currentVisibleLandfalls,
    getOpenStormId: () => openStormId,
    openGlossary: openGlossaryLazy,
    onAboutOpen: renderAbout,
    refreshTimelineScope,
  });
  wireSettingsControls();
  // A stored non-category encoding has to bring its legend up with it, or the
  // map loads recoloured with nothing on screen saying by what.
  renderTrackColorLegend(getSetting('trackColorBy'), { continuous: getSetting('continuousTrackColor') });
  deferNonCritical(async () => {
    try {
      const [{ initOptionalFeedDiagnostics }, { initStorageManager }, { initOfflineDiagnostics }] = await Promise.all([
        loadOptionalFeeds(),
        loadStorageManager(),
        loadOfflineDiagnostics(),
      ]);
      initOptionalFeedDiagnostics();
      initStorageManager();
      initOfflineDiagnostics();
    } catch {
      // Offline diagnostics are non-critical; the map remains usable if their
      // optional module chunk cannot be loaded.
    }
  });
  initSavedViewsUI({
    host: document.getElementById('saved-views-manager'),
    getCurrentHash: () => encodeHashState(filters, {
      openStormId,
      openPanel: openLauncherPanelId(),
      comparisonIds,
      advisoryReplay: advisoryReplayState,
      windUnit: getSetting('windUnit'),
      damageMode: getSetting('damageMode'),
      trackColorBy: getSetting('trackColorBy'),
      yearMinDefault: YEAR_MIN_DEFAULT,
      yearMaxDefault: YEAR_MAX_DEFAULT,
      dataRevision: currentDataRevision(),
      // A saved view is an explicit capture, so it records its data release
      // even when the view itself is the default one.
      pinDataRevision: true,
    }) || '#v=1',
    restoreHash: hash => { location.hash = hash; },
  });
  initHeaderTooltips();
  // Timeline ribbon along the bottom edge.
  mountTimeline(getLandfalls(), {
    yearMin: YEAR_MIN_DEFAULT,
    yearMax: YEAR_MAX_DEFAULT,
    onYearRangeChange: ({ yearMin, yearMax }) => {
      filters.yearMin = yearMin;
      filters.yearMax = yearMax;
      syncFilterUiFromState();
      applyFilters();
    },
  });
  highlightYearRange(filters.yearMin, filters.yearMax);
  // State polygons (clickable for deep-dive). Lazy — fetches the geojson once.
  deferNonCritical(() => {
    loadState().then(({ enableStateClicks }) => enableStateClicks(map)).catch(() => { /* non-fatal */ });
  });
  deferNonCritical(() => {
    lazyStartActiveStormPolling();
  });
  deferNonCritical(async () => {
    const { createProvisionalLayer } = await import('./provisional.js');
    drawProvisional = createProvisionalLayer({ map, filters });
    drawProvisional();
  });
  deferNonCritical(async () => {
    const { initSpatialSearch } = await loadSpatialSearch();
    initSpatialSearch((lf) => onLandfallClick(lf, null));
  });
  els.stormCount.textContent = t(
    'status.stormCount',
    getStats().total_storms.toLocaleString(getDateLocale()),
    getStats().total_landfall_events.toLocaleString(getDateLocale()),
  );

  // Initialize keyboard shortcuts and navigation.
  deferNonCritical(() => {
    loadKeyboard().then(({ init }) => init({
      filters,
      onFilterChange: () => {
        syncFilterUiFromState();
        applyFilters();
      },
    })).catch(() => { /* non-fatal */ });
  });
  
  els.loading.classList.add('fade-out');
  setTimeout(() => { els.loading.style.display = 'none'; }, 420);

  // Re-open the storm encoded in the hash, if any. Done after first render
  // so the marker exists.
  if (restored && restored.storm) {
    const lf = getLandfalls().find(x => x.storm_id === restored.storm);
    if (lf) {
      // Defer slightly so map zoom/markers settle first.
      setTimeout(() => onLandfallClick(lf, null, { advisoryReplay: advisoryReplayState }), 60);
    }
  }
  // Only open the state panel for a state the hash validator actually
  // accepted — a crafted #s=Bogus otherwise opens an empty panel for a state
  // the filter engine just rejected.
  if (restored && restored.s && filters.state === restored.s) {
    setTimeout(() => openStateLazy(restored.s), 80);
  }
  // PWA launcher shortcuts use bare hash tokens (manifest.webmanifest).
  applyLauncherPanel(startupLauncherAction);
  // Live permalink navigation: pasting a new hash into this open tab (or
  // back/forward across hash entries) re-applies the shared view. Our own
  // hash writes use history.replaceState, which never fires hashchange, so
  // this only reacts to real navigation.
  window.addEventListener('hashchange', () => {
    const launcherAction = panelIntentFromHash(location.hash);
    const nav = applyHashToFilters(filters, location.hash, {
      yearMinDefault: YEAR_MIN_DEFAULT,
      yearMaxDefault: YEAR_MAX_DEFAULT,
      knownStates: getStats()?.by_state || {},
    });
    restoreExtendedView(nav);
    syncFilterUiFromState();
    applyFilters();
    highlightYearRange(filters.yearMin, filters.yearMax);
    if (nav?.storm) {
      const lf = getLandfalls().find(x => x.storm_id === nav.storm);
      if (lf) setTimeout(() => onLandfallClick(lf, null, { advisoryReplay: advisoryReplayState }), 60);
    }
    if (nav?.s && filters.state === nav.s) {
      setTimeout(() => openStateLazy(nav.s), 80);
    }
    applyLauncherPanel(launcherAction, 60);
  });

  // First-run tour is delayed until the map, filters, and timeline are stable.
  setTimeout(() => maybeStartOnboardingLazy({ arrivalHash }), 700);
}

function restoreExtendedView(decoded) {
  const options = viewOptionsFromDecoded(decoded);
  // Whatever qualifies the incoming view stays with it, including the release
  // pin: a saved view of the default view is exactly `#v=1&rel=<hash>`, and
  // stripping that on restore lost the citation the saved view existed to keep.
  // Reassigned rather than latched, so clearing the fragment clears the flag.
  arrivedWithQualifiers = decoded?.u !== undefined || decoded?.d !== undefined
    || decoded?.tc !== undefined || decoded?.rel !== undefined;
  if (options.windUnit) setSetting('windUnit', options.windUnit);
  if (options.damageMode) setSetting('damageMode', options.damageMode);
  if (options.trackColorBy) setSetting('trackColorBy', options.trackColorBy);
  advisoryReplayState = options.advisoryReplay;
  const hadPins = comparisonIds.length > 0;
  comparisonIds = options.comparisonIds;
  if (comparisonIds.length) {
    loadCompare()
      .then(({ setPinsByIds }) => setPinsByIds(comparisonIds))
      .catch(error => console.error('Failed to restore comparison set:', error));
  } else if (decoded?.p !== undefined || (options.versioned && hadPins)) {
    // A versioned view without pins means none, the same way it means knots
    // without a unit. Following a #v=1 link used to keep the last view's pins.
    // Only when there were pins, so a plain shared link doesn't load compare.
    loadCompare().then(({ setPinsByIds }) => setPinsByIds([])).catch(() => {});
  }
}

document.addEventListener('comparison-pins:change', event => {
  comparisonIds = Array.isArray(event.detail?.ids) ? event.detail.ids.slice(0, 4) : [];
  writeHash();
});

// Opening or closing a panel is a change to the view, so the address bar
// follows it the way it follows a filter.
wireLauncherPanelUrl(writeHash);

document.addEventListener('advisory-replay:change', event => {
  const detail = event.detail;
  advisoryReplayState = detail?.active && detail.stormId === openStormId
    ? normalizeAdvisoryReplayState(detail)
    : null;
  writeHash();
});

// Every checkbox in the settings menu that is exactly "write this setting".
// They were six copies of the same four lines in two places, which is also what
// left no room under the shell-boundaries cap to add a seventh.
const SETTING_TOGGLES = Object.freeze([
  ['#toggle-nhc-forecast-cone', 'nhcForecastCone'],
  ['#toggle-surge-inundation', 'surgeInundation'],
  ['#toggle-continuous-track-color', 'continuousTrackColor'],
  ['#toggle-nhc-outlook', 'nhcOutlook'],
  ['#toggle-provisional-season', 'provisionalSeason'],
  ['#toggle-marine-warnings', 'marineWarnings'],
  ['#toggle-goes-realtime', 'goesRealtime'],
  ['#toggle-high-contrast', 'highContrast'],
  ['#toggle-reduced-motion', 'reducedMotion'],
]);

// Settings menu — palette + wind unit toggles. Wires to the cog button in
// the header and re-renders dependent surfaces on change.
function wireSettingsControls() {
  const cog = document.getElementById('toggle-settings');
  const menu = document.getElementById('settings-menu');
  if (!cog || !menu) return;

  function syncRadioGroup(selector, setting, dataKey) {
    const buttons = [...menu.querySelectorAll(selector)];
    let selected = null;
    for (const btn of buttons) {
      const checked = btn.dataset[dataKey] === getSetting(setting);
      btn.classList.toggle('on', checked);
      btn.setAttribute('aria-checked', String(checked));
      btn.tabIndex = checked ? 0 : -1;
      if (checked) selected = btn;
    }
    if (!selected && buttons[0]) buttons[0].tabIndex = 0;
  }

  // Reflect current settings into the menu controls.
  function syncMenu() {
    syncRadioGroup('[data-set-unit]', 'windUnit', 'setUnit');
    syncRadioGroup('[data-set-theme]', 'theme', 'setTheme');
    syncRadioGroup('[data-set-palette]', 'palette', 'setPalette');
    syncRadioGroup('[data-set-track-color]', 'trackColorBy', 'setTrackColor');
    syncRadioGroup('[data-set-locale]', 'locale', 'setLocale');
    syncRadioGroup('[data-set-damage]', 'damageMode', 'setDamage');
    syncRadioGroup('[data-set-marine-horizon]', 'marineHorizon', 'setMarineHorizon');
    for (const [selector, key] of SETTING_TOGGLES) {
      const toggle = menu.querySelector(selector);
      if (toggle) toggle.checked = getSetting(key);
    }
  }
  syncMenu();

  menu.addEventListener('toggle', () => {
    const open = menu.matches(':popover-open');
    cog.setAttribute('aria-expanded', String(open));
    if (open) syncMenu();
  });

  menu.addEventListener('click', (e) => {
    const u = e.target.closest('[data-set-unit]');
    if (u) { setSetting('windUnit', u.dataset.setUnit); syncMenu(); return; }
    const t = e.target.closest('[data-set-theme]');
    if (t) { setSetting('theme', t.dataset.setTheme); syncMenu(); return; }
    const p = e.target.closest('[data-set-palette]');
    if (p) { setSetting('palette', p.dataset.setPalette); syncMenu(); return; }
    const tc = e.target.closest('[data-set-track-color]');
    if (tc) { setSetting('trackColorBy', tc.dataset.setTrackColor); syncMenu(); return; }
    const l = e.target.closest('[data-set-locale]');
    if (l) { setSetting('locale', l.dataset.setLocale); location.reload(); return; }
    const d = e.target.closest('[data-set-damage]');
    if (d) { setSetting('damageMode', d.dataset.setDamage); syncMenu(); return; }
    const h = e.target.closest('[data-set-marine-horizon]');
    if (h) { setSetting('marineHorizon', h.dataset.setMarineHorizon); syncMenu(); return; }
  });

  menu.addEventListener('keydown', (event) => {
    const radio = event.target.closest?.('.settings-pill[role="radio"]');
    if (!radio) return;
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const radios = [...radio.closest('[role="radiogroup"]')?.querySelectorAll('[role="radio"]') || []]
      .filter(candidate => !candidate.disabled);
    if (!radios.length) return;
    const current = Math.max(0, radios.indexOf(radio));
    let next = current;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = radios.length - 1;
    else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % radios.length;
    else next = (current - 1 + radios.length) % radios.length;
    event.preventDefault();
    radios[next].focus();
    radios[next].click();
  });

  for (const [selector, key] of SETTING_TOGGLES) {
    const toggle = menu.querySelector(selector);
    toggle?.addEventListener('change', () => {
      setSetting(key, toggle.checked);
      // The one toggle whose effect is not a setting somebody else reads.
      if (key === 'reducedMotion') {
        document.documentElement.classList.toggle('reduce-motion', toggle.checked);
      }
    });
  }

  const replayTour = menu.querySelector('#replay-tour');
  if (replayTour) {
    replayTour.addEventListener('click', () => {
      if (typeof menu.hidePopover === 'function') {
        try { menu.hidePopover(); } catch { /* already closed */ }
      }
      cog.setAttribute('aria-expanded', 'false');
      maybeStartOnboardingLazy({ force: true });
    });
  }

  // Live-react to theme and palette changes — re-stamp the classes.
  document.addEventListener('hm-settings:change', (e) => {
    if (e.detail.key === 'theme') {
      applyThemeToRoot();
      // Marker colors resolve from the theme's --cat-* tokens — repaint so
      // the map matches the re-themed legend.
      lastTracksKey = '';
      applyFilters();
    }
    if (e.detail.key === 'palette') {
      applyPaletteToBody();
      lastTracksKey = '';
      applyFilters();
      refreshOpenStormPanel();
    }
    if (e.detail.key === 'continuousTrackColor') {
      renderTrackColorLegend(getSetting('trackColorBy'), { continuous: getSetting('continuousTrackColor') });
      lastTracksKey = '';
      applyFilters();
    }
    if (e.detail.key === 'trackColorBy') {
      // Same reason the palette branch clears it: redrawTracks skips the work
      // when the set of storms has not changed, and here the storms are the
      // same and only their colour moved.
      renderTrackColorLegend(getSetting('trackColorBy'), { continuous: getSetting('continuousTrackColor') });
      lastTracksKey = '';
      applyFilters();
    }
    if (e.detail.key === 'windUnit') {
      renderTrackColorLegend(getSetting('trackColorBy'), { continuous: getSetting('continuousTrackColor') });
      refreshOpenStormPanel();
    }
    if (e.detail.key === 'damageMode') {
      refreshOpenStormPanel();
      refreshSeasonSummary({ yearMin: filters.yearMin, yearMax: filters.yearMax });
    }
    if (e.detail.key === 'highContrast') {
      document.documentElement.classList.toggle('high-contrast', getSetting('highContrast'));
      invalidatePaletteCache();
      lastTracksKey = '';
      applyFilters();
    }
    if (e.detail.key === 'reducedMotion') {
      document.documentElement.classList.toggle('reduce-motion', getSetting('reducedMotion'));
    }
  });
}

// Reflect the in-memory `filters` state back into the DOM controls. Used
// after restoring a permalink so the toggles match what was applied.
function syncFilterUiFromState() {
  filterController.sync();
}

// The bottom timeline scopes to the state filter (all years, one state) so
// bars stay meaningful while a state is selected — and restores to the full
// dataset when the state clears or its deep-dive panel closes.
let timelineScopeKey = null;

function refreshTimelineScope(force = false) {
  const key = filters.state || '';
  if (!force && key === timelineScopeKey) return;
  timelineScopeKey = key;
  const scoped = key ? getLandfalls().filter(lf => lf.state === key) : getLandfalls();
  redrawTimeline(scoped);
  highlightYearRange(filters.yearMin, filters.yearMax);
}

let drawProvisional = () => {};

function applyFilters() {
  const visible = filterLandfalls(getLandfalls(), filters);
  currentVisibleLandfalls = visible;
  renderLandfalls(visible, onLandfallClick);
  const totalLandfalls = getLandfalls().length;
  const countText = visible.length === totalLandfalls
    ? t('status.landfalls', visible.length.toLocaleString(getDateLocale()))
    : t('status.landfallsOf', visible.length.toLocaleString(getDateLocale()), totalLandfalls.toLocaleString(getDateLocale()));
  els.visibleCount.textContent = countText;
  renderEmptyFilterState(visible.length === 0, filters, yearDefaults());
  announceToLiveRegion(t('status.showing', countText));
  filterController.updateResetState();
  if (filters.showTracks) {
    redrawTracks(visible);
  } else {
    lastTracksKey = '';
    clearTracks();
  }
  // Both branches empty the one Leaflet layer the storm panel's own track
  // lives in, so a theme change, a high-contrast toggle or a timeline brush
  // left an open panel naming a storm with no track on the map and no way to
  // get it back. Every one of those paths funnels through here, which is why
  // the redraw belongs here rather than beside each caller: the palette branch
  // only escaped because it happened to call refreshOpenStormPanel() too.
  // redrawTracks is async but clears synchronously before its first await, so
  // this cannot be undone by the call above it.
  // Only while the panel is actually on screen. openStormId is cleared by the
  // close button's event and not by a hash change that drops the storm, so
  // redrawing on the id alone resurrected the track of a storm whose panel had
  // already gone: forty phantom paths that nothing owned and nothing cleared.
  const openPanel = document.getElementById('storm-panel');
  if (openStormId && openPanel && openPanel.hidden === false) showTrack(openStormId, { focus: true });
  setHeatmap(filters.showHeatmap, visible);
  drawProvisional();
  refreshTimelineScope();
  highlightYearRange(filters.yearMin, filters.yearMax);
  refreshSeasonSummary({ yearMin: filters.yearMin, yearMax: filters.yearMax });
  writeHash();
}

function yearDefaults() {
  return { yearMinDefault: YEAR_MIN_DEFAULT, yearMaxDefault: YEAR_MAX_DEFAULT };
}

let lastTracksKey = '';
async function redrawTracks(visible) {
  // Performance guard: only draw tracks for up to N storms when toggled on.
  const MAX_TRACKS = 100;
  const ids = [];
  const seen = new Set();
  for (const lf of visible) {
    if (!seen.has(lf.storm_id)) { seen.add(lf.storm_id); ids.push(lf.storm_id); }
    if (ids.length >= MAX_TRACKS) break;
  }
  const key = ids.join(',');
  if (key === lastTracksKey) return;
  lastTracksKey = key;
  clearTracks();
  for (const id of ids) {
    showTrack(id, { weight: 1.5 });
  }
}

// The bookkeeping that has to happen whichever way a storm panel was opened:
// the canonical id, the replay state that belongs to it, the view history and
// the URL. showStorm announces every open, so the entry points that bypass the
// map's click handler land here too.
function adoptOpenStorm(landfall, { advisoryReplay = undefined } = {}) {
  openStormId = landfall.storm_id;
  const requestedReplay = advisoryReplay === undefined
    ? advisoryReplayState
    : advisoryReplay;
  advisoryReplayState = requestedReplay?.stormId === openStormId
    ? normalizeAdvisoryReplayState(requestedReplay)
    : null;
  recordView(landfall);
  writeHash();
}

document.addEventListener('hm-storm:open', (event) => {
  const landfall = event.detail?.landfall;
  if (!landfall?.storm_id || landfall.storm_id === openStormId) return;
  adoptOpenStorm(landfall);
});

// Colour, unit and damage-mode changes re-render the storm panel by re-opening
// it, and opening a panel closes every other one and takes focus. Doing that
// while the reader is looking at the statistics panel throws them back to a
// storm they opened earlier, so it only happens while the storm panel is the
// one on screen. A hidden panel re-renders from current settings the next time
// it is opened.
function refreshOpenStormPanel() {
  const panel = document.getElementById('storm-panel');
  // Minimized is not hidden: panels.js only adds a class, so reading `hidden`
  // alone let a unit change pull a minimized panel back open over the map and
  // take focus with it.
  if (!openStormId || !panel || panel.hidden !== false || panel.classList.contains('minimized')) return;
  const landfall = getLandfalls().find(x => x.storm_id === openStormId);
  if (landfall) onLandfallClick(landfall);
}

function onLandfallClick(landfall, marker, { advisoryReplay = undefined } = {}) {
  focusLandfall(landfall);
  adoptOpenStorm(landfall, { advisoryReplay });
  showStormLazy(landfall, { advisoryReplay: advisoryReplayState }).catch((error) => {
    console.error('Failed to open storm panel:', error);
  });
}

document.addEventListener('storm-panel:close', () => {
  openStormId = null;
  advisoryReplayState = null;
  writeHash();
});


boot().catch(err => {
  console.error('[boot] Boot failed', err);
  const safeMsg = escapeHtml(err.message || 'Unknown error');
  els.loading.innerHTML = `
    <div class="boot-error-state" role="alert">
      <strong>${t('boot.errorTitle')}</strong>
      <span>${safeMsg}</span>
      <span>${t('boot.errorHint')}<code>python -m http.server 8765</code>.</span>
      <button class="text-btn boot-retry-btn" type="button">${t('boot.retry')}</button>
    </div>`;
  els.loading.querySelector('.boot-retry-btn')?.addEventListener('click', () => window.location.reload());
});

initServiceWorkerUpdates();

// Radar packs saved before they had a cache of their own still sit in the
// service worker's LRU, where browsing radar deletes them. Moving them is a
// one-shot repair on a lazily loaded module, so it costs nothing on a machine
// that has never saved one.
loadStorageManager()
  .then(({ migrateSavedRadarPacks }) => migrateSavedRadarPacks())
  .catch(() => { /* Best effort: an unmigrated pack is no worse than before. */ });
