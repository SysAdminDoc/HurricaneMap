import { URL_STATE_VERSION } from './schema-contract.js';
import { CATALOG_YEAR_RANGE, getDataReleasePin } from './export-provenance.js';

export const [YEAR_FALLBACK_MIN, YEAR_FALLBACK_MAX] = CATALOG_YEAR_RANGE;
export const CATEGORY_DEFAULTS = Object.freeze(['ts', '1', '2', '3', '4', '5']);

const VALID_CATEGORIES = new Set(CATEGORY_DEFAULTS);
// Panels the header launcher opens directly, named by the token shared by
// their button (`toggle-<id>`) and their element (`<id>-panel`). Spatial search
// is deliberately absent: its button enters a map-picking mode and the results
// panel only exists once a location has been picked, which a link cannot carry.
export const LAUNCHER_PANELS = Object.freeze([
  'stats', 'compare', 'on-this-date', 'table-view', 'prep', 'evac',
]);
const LAUNCHER_ACTIONS = new Set(LAUNCHER_PANELS);
const VALID_UNITS = new Set(['kt', 'mph', 'kmh']);
const VALID_DAMAGE_MODES = new Set(['nominal', 'real']);
const VALID_TRACK_COLORS = new Set(['category', 'wind', 'pressure', 'month']);
const STORM_ID_PATTERN = /^(?:AL|EP)\d{6}$/;
const ADVISORY_REPLAY_STATE_VERSION = '1';
// A record either names the radii era its cone was rebuilt from, or says the
// cone came from NHC. `published` is that second case, and it has to be a value
// the sub-state can carry: without it every pre-2015 replay link silently lost
// its replay, because `null` fell through to a fallback that is not an era.
export const ADVISORY_PUBLISHED_CONE = 'published';
// A shape check, not a list. This was a frozen 2015 to 2025 range while
// data/cone-radii.json already carried a 2026 era, so the first storm of the
// next era would have lost its replay link exactly as the 2008 ones did. What
// an era means is data/advisories.json's business; all this contract needs is
// that the token survives a round trip and cannot carry anything else.
// From 2015, which is where the radii eras start. 2014 and earlier name no era
// at all: those records carry the cone NHC published and use the sentinel.
const ADVISORY_CONE_ERA_PATTERN = /^20(?:1[5-9]|[2-9]\d)$/;
const isAdvisoryConeEra = value => value === ADVISORY_PUBLISHED_CONE || ADVISORY_CONE_ERA_PATTERN.test(value);
const MAX_ADVISORY_REPLAY_INDEX = 999;
const MAX_HASH_LENGTH = 2048;
const DATA_RELEASE_PATTERN = /^[a-f0-9]{64}$/;

/**
 * Which cone a record's replay is showing, in the one vocabulary this contract
 * and the renderer both understand.
 *
 * It lives here rather than beside the panel because it decides a token this
 * file accepts or rejects, and the two disagreed for nineteen storms without
 * anything catching it: a published-cone record has `coneEra: null`, the panel
 * fell through that to `archive.era.coneEra`, which is the string 'per-record',
 * and every one of those replay links lost its replay.
 */
export function replayConeEra(record, archive) {
  if (record?.publishedCone) return ADVISORY_PUBLISHED_CONE;
  return record?.coneEra || archive?.era?.coneEra || '2025';
}

export function normalizeLauncherPanel(value) {
  const raw = String(value || '').trim().toLowerCase();
  return LAUNCHER_ACTIONS.has(raw) ? raw : '';
}

// Two forms reach this. The bare token (`#stats`) is what the PWA manifest
// shortcuts use and what shipped first; it is the whole hash, so it cannot
// coexist with any filter. The `panel=` key rides inside the versioned view, so
// a filtered statistics view is shareable. An id this build does not know
// yields no panel rather than throwing.
export function launcherActionFromHash(hash) {
  const raw = String(hash || '').replace(/^#/, '').trim().toLowerCase();
  if (LAUNCHER_ACTIONS.has(raw)) return raw;
  const decoded = decodeHashState(hash);
  if (!decoded || (decoded.v !== undefined && decoded.v !== URL_STATE_VERSION)) return null;
  return normalizeLauncherPanel(decoded.panel) || null;
}

/**
 * What a hash says about panels: an id, '' for "none", or null for "nothing".
 *
 * A versioned hash is a complete view, so an omitted field means the contract
 * default rather than whatever this tab happens to be showing. That is already
 * how restoreFiltersFromHash treats the filters, and the panel has to follow it
 * or the reader does not get the view the link describes. Every other form,
 * including `#storm=AL122005` and the bare manifest shortcut, says nothing
 * about panels and must leave an open one alone.
 */
export function panelIntentFromHash(hash) {
  const action = launcherActionFromHash(hash);
  if (action) return action;
  const decoded = decodeHashState(hash);
  return decoded?.v === URL_STATE_VERSION ? '' : null;
}

function categoryHashDefault() {
  return [...CATEGORY_DEFAULTS].sort().join(',');
}

export function createDefaultFilters({ yearMin = YEAR_FALLBACK_MIN, yearMax = YEAR_FALLBACK_MAX } = {}) {
  return {
    yearMin,
    yearMax,
    categories: new Set(CATEGORY_DEFAULTS),
    state: '',
    showTracks: false,
    showHeatmap: false,
    retiredOnly: false,
  };
}

export function encodeHashState(filters, {
  openStormId = '',
  openPanel = '',
  comparisonIds = [],
  advisoryReplay = null,
  windUnit = 'kt',
  damageMode = 'real',
  trackColorBy = 'category',
  dataRevision = '',
  pinDataRevision = false,
  // A link shared with nothing but a unit applied that unit and then dropped it
  // from the address bar, so forwarding the link again lost it. Whatever arrived
  // in the fragment stays in it.
  keepQualifiers = false,
  yearMinDefault = YEAR_FALLBACK_MIN,
  yearMaxDefault = YEAR_FALLBACK_MAX,
} = {}) {
  const defaults = {
    y: `${yearMinDefault}-${yearMaxDefault}`,
    c: categoryHashDefault(),
    s: '',
    t: '0',
    h: '0',
    r: '0',
    storm: '',
    panel: '',
    p: '',
    u: 'kt',
    d: 'real',
    tc: 'category',
    rel: '',
  };
  const current = {
    y: `${filters.yearMin}-${filters.yearMax}`,
    c: [...filters.categories].sort().join(','),
    s: filters.state,
    t: filters.showTracks ? '1' : '0',
    h: filters.showHeatmap ? '1' : '0',
    r: filters.retiredOnly ? '1' : '0',
    storm: openStormId || '',
    panel: normalizeLauncherPanel(openPanel),
    p: normalizeComparisonIds(comparisonIds).join(','),
    u: VALID_UNITS.has(windUnit) ? windUnit : 'kt',
    d: VALID_DAMAGE_MODES.has(damageMode) ? damageMode : 'real',
    tc: VALID_TRACK_COLORS.has(trackColorBy) ? trackColorBy : 'category',
    rel: normalizeDataRevision(dataRevision),
    replay: encodeAdvisoryReplayState(advisoryReplay, { stormId: openStormId }),
  };
  // These qualify a view rather than being one. The release pin says which data
  // release a link cites; the unit and damage mode come from stored settings, so
  // they describe how the reader has the app set up rather than anything they
  // did to this URL. Emitting any of them alone turned a cold load into a
  // fragment for a page nobody shaped, so they ride along only when other state
  // is already going into the URL, or when a caller is deliberately capturing a
  // link (a saved view, a citation) and wants them recorded.
  const QUALIFIERS = new Set(['rel', 'u', 'd', 'tc']);
  const shaped = key => current[key] !== defaults[key] && (current[key] || key === 'c');
  const hasShapedState = Object.keys(current).some(key => !QUALIFIERS.has(key) && shaped(key));
  const emitQualifiers = pinDataRevision || hasShapedState || keepQualifiers;
  const parts = [];
  for (const key of Object.keys(current)) {
    if (QUALIFIERS.has(key) && !emitQualifiers) continue;
    if (shaped(key)) {
      parts.push(`${key}=${encodeURIComponent(current[key])}`);
    }
  }
  return parts.length ? `#v=${URL_STATE_VERSION}&${parts.join('&')}` : '';
}

// The replay payload is versioned independently from the broader v=1 view so
// saved-view imports remain compatible while this state gains its own contract.
// The ordinal is zero-based, matching the advisory replay scrubber.
export function encodeAdvisoryReplayState(state, { stormId = '' } = {}) {
  const normalized = normalizeAdvisoryReplayState(state);
  if (!normalized || (stormId && normalized.stormId !== normalizeStormId(stormId))) return '';
  return [
    ADVISORY_REPLAY_STATE_VERSION,
    normalized.stormId,
    normalized.index,
    normalized.coneEra,
  ].join('.');
}

export function decodeAdvisoryReplayState(value, { stormId = '' } = {}) {
  const parts = String(value || '').split('.');
  if (parts.length !== 4 || parts[0] !== ADVISORY_REPLAY_STATE_VERSION) return null;
  if (!/^\d{1,3}$/.test(parts[2])) return null;
  const normalized = normalizeAdvisoryReplayState({
    stormId: parts[1],
    index: parts[2],
    coneEra: parts[3],
  });
  if (!normalized || (stormId && normalized.stormId !== normalizeStormId(stormId))) return null;
  return normalized;
}

export function normalizeAdvisoryReplayState(state) {
  if (!state || typeof state !== 'object') return null;
  const stormId = normalizeStormId(state.stormId ?? state.storm_id);
  const index = Number(state.index);
  const coneEra = String(state.coneEra ?? state.cone_era ?? '');
  if (!stormId || !Number.isSafeInteger(index) || index < 0 || index > MAX_ADVISORY_REPLAY_INDEX) return null;
  if (!isAdvisoryConeEra(coneEra)) return null;
  return { stormId, index, coneEra };
}

export function decodeHashState(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  if (!raw || raw.length > MAX_HASH_LENGTH) return null;
  const decoded = {};
  for (const pair of raw.split('&')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const key = pair.slice(0, eq);
    let value;
    try {
      value = decodeURIComponent(pair.slice(eq + 1));
    } catch {
      continue;
    }
    decoded[key] = value;
  }
  return decoded;
}

export function viewOptionsFromDecoded(decoded) {
  if (!decoded || (decoded.v !== undefined && decoded.v !== URL_STATE_VERSION)) {
    return {
      versioned: false, comparisonIds: [], windUnit: null, damageMode: null,
      trackColorBy: null, advisoryReplay: null, dataRevision: null, openPanel: '',
    };
  }
  const versioned = decoded.v === URL_STATE_VERSION;
  return {
    // A versioned view is complete: whatever it leaves out takes its default,
    // and no pins is one of those defaults.
    versioned,
    comparisonIds: normalizeComparisonIds(String(decoded.p || '').split(',')),
    openPanel: normalizeLauncherPanel(decoded.panel),
    windUnit: VALID_UNITS.has(decoded.u) ? decoded.u : versioned ? 'kt' : null,
    damageMode: VALID_DAMAGE_MODES.has(decoded.d) ? decoded.d : versioned ? 'real' : null,
    trackColorBy: VALID_TRACK_COLORS.has(decoded.tc) ? decoded.tc : versioned ? 'category' : null,
    dataRevision: normalizeDataRevision(decoded.rel) || null,
    advisoryReplay: versioned
      ? decodeAdvisoryReplayState(decoded.replay, { stormId: decoded.storm })
      : null,
  };
}

function normalizeDataRevision(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return DATA_RELEASE_PATTERN.test(normalized) ? normalized : '';
}

export function currentDataRevision() {
  return getDataReleasePin();
}

function normalizeComparisonIds(ids) {
  return [...new Set((Array.isArray(ids) ? ids : [])
    .map(id => String(id || '').toUpperCase())
    .filter(id => STORM_ID_PATTERN.test(id)))].slice(0, 4);
}

export function restoreFiltersFromHash(hash, currentFilters, {
  yearMinDefault = YEAR_FALLBACK_MIN,
  yearMaxDefault = YEAR_FALLBACK_MAX,
  knownStates = null,
} = {}) {
  const decoded = decodeHashState(hash);
  if (!decoded) return { decoded: null, filters: cloneFilters(currentFilters) };

  if (decoded.v !== undefined && decoded.v !== URL_STATE_VERSION) {
    return { decoded, filters: cloneFilters(currentFilters) };
  }
  // A versioned hash is a complete saved/shareable view: omitted fields mean
  // contract defaults, not whatever happened to be active in this tab.
  const next = decoded.v === URL_STATE_VERSION
    ? createDefaultFilters({ yearMin: yearMinDefault, yearMax: yearMaxDefault })
    : cloneFilters(currentFilters);
  if (decoded.y && /^\d{4}-\d{4}$/.test(decoded.y)) {
    const [a, b] = decoded.y.split('-').map(Number);
    // Clamp each endpoint into bounds AFTER ordering — clamping lo with max()
    // and hi with min() inverts the range when both fall outside the bounds
    // on the same side (e.g. a stale #y=2100-2200 permalink → empty map).
    const clamp = (v) => Math.max(yearMinDefault, Math.min(yearMaxDefault, v));
    next.yearMin = clamp(Math.min(a, b));
    next.yearMax = clamp(Math.max(a, b));
  }
  if (decoded.c !== undefined) {
    const categories = decoded.c
      ? decoded.c.split(',').filter(category => VALID_CATEGORIES.has(category))
      : [];
    // Preserve an intentionally empty selection (`#c=`), but canonicalize a
    // non-empty value containing only unknown categories back to the default.
    next.categories = new Set(
      decoded.c && categories.length === 0 ? CATEGORY_DEFAULTS : categories,
    );
  }
  if (decoded.s !== undefined) {
    next.state = hasKnownState(knownStates, decoded.s) ? decoded.s : '';
  }
  if (decoded.t !== undefined) next.showTracks = decoded.t === '1';
  if (decoded.h !== undefined) next.showHeatmap = decoded.h === '1';
  if (decoded.r !== undefined) next.retiredOnly = decoded.r === '1';

  return { decoded, filters: next };
}

export function applyHashToFilters(filters, hash, options = {}) {
  const { decoded, filters: restored } = restoreFiltersFromHash(hash, filters, options);
  filters.yearMin = restored.yearMin;
  filters.yearMax = restored.yearMax;
  filters.categories = restored.categories;
  filters.state = restored.state;
  filters.showTracks = restored.showTracks;
  filters.showHeatmap = restored.showHeatmap;
  filters.retiredOnly = restored.retiredOnly;
  return decoded;
}

function cloneFilters(filters) {
  return {
    yearMin: filters.yearMin,
    yearMax: filters.yearMax,
    categories: new Set(filters.categories),
    state: filters.state || '',
    showTracks: Boolean(filters.showTracks),
    showHeatmap: Boolean(filters.showHeatmap),
    retiredOnly: Boolean(filters.retiredOnly),
  };
}

function hasKnownState(knownStates, state) {
  if (!state) return false;
  if (knownStates instanceof Set) return knownStates.has(state);
  if (Array.isArray(knownStates)) return knownStates.includes(state);
  if (knownStates && typeof knownStates === 'object') {
    return Object.prototype.hasOwnProperty.call(knownStates, state);
  }
  return false;
}

function normalizeStormId(value) {
  const normalized = String(value || '').trim().toUpperCase();
  return STORM_ID_PATTERN.test(normalized) ? normalized : '';
}
