// User-preference store. Single source of truth for unit toggle, palette,
// onboarding state. Backed by localStorage with graceful fallback.
//
// Other modules read via getSetting() and react to the
// "hm-settings:change" custom event when a value flips.

import {
  SETTINGS_SCHEMA_VERSION,
  createVersionedRecord,
  migrateVersionedRecord,
} from './schema-contract.js';
import {
  presentDistance, presentWind, presentWindWithKnots, WIND_LABELS,
} from './metric-presenters.js';

const STORAGE_KEY = 'hm-settings-v1';

const DEFAULTS = {
  windUnit: 'kt',          // 'kt' | 'mph' | 'kmh'
  theme: 'dark',           // 'dark' | 'light' | 'system'
  palette: 'default',      // 'default' (Catppuccin) | 'colorblind' (ColorBrewer YlOrRd)
  trackColorBy: 'category', // What a track segment's colour encodes
  damageMode: 'real',      // 'nominal' | 'real' (CPI-adjusted to 2025 USD)
  nhcForecastCone: true,   // Show official NHC forecast cone/track for active storms
  nhcOutlook: true,        // Show NHC Graphical Tropical Weather Outlook disturbance points
  provisionalSeason: true, // Show the season HURDAT2 does not hold yet
  marineWarnings: false,  // Opt in to broad marine wind-warning polygons
  marineHorizon: '00to24', // Which NHC forecast band the marine layer draws
  goesRealtime: false,     // Show live NOAA/NESDIS/STAR GOES satellite backdrop
  surgeInundation: false,  // Show NHC's Potential Storm Surge Flooding footprint
  continuousTrackColor: false, // Colour wind and pressure continuously rather than in bins
  locale: 'en',            // 'en' | 'es' | 'ht'
  highContrast: false,     // WCAG AAA 7:1+ contrast, or whatever the OS asks for
  reducedMotion: false,    // In-app override: reduce animations independent of OS setting
  onboarded: false,
};

const VALID_VALUES = {
  windUnit: new Set(['kt', 'mph', 'kmh']),
  theme: new Set(['dark', 'light', 'system']),
  palette: new Set(['default', 'colorblind']),
  trackColorBy: new Set(['category', 'wind', 'pressure', 'month']),
  damageMode: new Set(['nominal', 'real']),
  locale: new Set(['en', 'es', 'ht']),
  marineHorizon: new Set(['00to24', '24to48']),
};

const BOOLEAN_KEYS = new Set([
  'nhcForecastCone',
  'nhcOutlook',
  'provisionalSeason',
  'marineWarnings',
  'goesRealtime',
  'surgeInundation',
  'continuousTrackColor',
  'highContrast',
  'reducedMotion',
  'onboarded',
]);

let _state = null;
let themeMediaQuery = null;
let themeMediaListenerAttached = false;
let contrastMediaQuery = null;
let contrastMediaListenerAttached = false;

export function prefersMoreContrast() {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-contrast: more)').matches;
}

// highContrast is the one setting the OS gets a say in. Reading the default
// through `||` rather than overwriting it keeps the declared value live: written
// as a plain override, DEFAULTS.highContrast was dead text that every read
// replaced, so changing it changed nothing and no test could tell. The key has
// to stay in DEFAULTS regardless, because setSetting uses that object as its
// allowlist and would otherwise ignore the setting entirely.
function createDefaultSettings() {
  return { ...DEFAULTS, highContrast: DEFAULTS.highContrast || prefersMoreContrast() };
}

function load() {
  if (_state) return _state;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      _state = createDefaultSettings();
      return _state;
    }
    const migration = migrateSettingsRecord(JSON.parse(raw));
    _state = migration.value;
    if (migration.shouldPersist) save();
  } catch {
    _state = createDefaultSettings();
  }
  return _state;
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(
      createVersionedRecord(SETTINGS_SCHEMA_VERSION, 'settings', _state),
    ));
  }
  catch { /* private mode / quota — non-fatal */ }
}

export function getSetting(key) {
  return load()[key];
}

/** True only when the user has explicitly persisted this key (vs. the
 *  built-in default). Lets boot code distinguish "user chose English" from
 *  "nothing chosen yet" so browser-language detection can apply. */
export function hasStoredSetting(key) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const source = parsed?.schema_version === SETTINGS_SCHEMA_VERSION
      ? parsed.settings
      : !Object.prototype.hasOwnProperty.call(parsed || {}, 'schema_version')
        ? parsed
        : null;
    return source && typeof source === 'object' && Object.prototype.hasOwnProperty.call(source, key);
  } catch {
    return false;
  }
}

export function setSetting(key, value) {
  load();
  if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) return;
  const nextState = normalizeSettings({ ..._state, [key]: value });
  const nextValue = nextState[key];
  if (_state[key] === nextValue) return;
  _state = nextState;
  save();
  document.dispatchEvent(new CustomEvent('hm-settings:change', { detail: { key, value: nextValue } }));
}

function prefersLightTheme() {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches;
}

function getEffectiveTheme() {
  const theme = getSetting('theme');
  if (theme === 'system') return prefersLightTheme() ? 'light' : 'dark';
  return theme === 'light' ? 'light' : 'dark';
}

function attachSystemThemeListener() {
  if (themeMediaListenerAttached ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function') {
    return;
  }
  themeMediaQuery = window.matchMedia('(prefers-color-scheme: light)');
  const onSystemThemeChange = () => {
    if (getSetting('theme') !== 'system') return;
    applyThemeToRoot();
    // The stored setting has not changed, but the theme on screen has, and
    // anything that reads a theme token when it renders has to hear about it.
    // The comparison panel's pin colours were left on the previous theme's
    // values, which is the 2.00:1 mauve-on-white this was meant to end.
    document.dispatchEvent(new CustomEvent('hm-settings:change', {
      detail: { key: 'theme', value: 'system' },
    }));
  };
  if (typeof themeMediaQuery.addEventListener === 'function') {
    themeMediaQuery.addEventListener('change', onSystemThemeChange);
  } else if (typeof themeMediaQuery.addListener === 'function') {
    themeMediaQuery.addListener(onSystemThemeChange);
  }
  themeMediaListenerAttached = true;
}

function attachSystemContrastListener() {
  if (contrastMediaListenerAttached ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function') {
    return;
  }
  contrastMediaQuery = window.matchMedia('(prefers-contrast: more)');
  const onSystemContrastChange = () => {
    // An explicit setting always wins over the operating system default.
    if (hasStoredSetting('highContrast')) return;
    const nextValue = prefersMoreContrast();
    const state = load();
    if (state.highContrast === nextValue) return;
    _state = { ...state, highContrast: nextValue };
    document.dispatchEvent(new CustomEvent('hm-settings:change', {
      detail: { key: 'highContrast', value: nextValue },
    }));
  };
  if (typeof contrastMediaQuery.addEventListener === 'function') {
    contrastMediaQuery.addEventListener('change', onSystemContrastChange);
  } else if (typeof contrastMediaQuery.addListener === 'function') {
    contrastMediaQuery.addListener(onSystemContrastChange);
  }
  contrastMediaListenerAttached = true;
}

// --- Wind-unit conversion ----------------------------------------------------
// HURDAT2 stores sustained wind in knots. Convert per current setting.
export const windUnitLabel = () => WIND_LABELS[getSetting('windUnit')];

export function formatWind(kt, opts = {}) {
  return presentWind(kt, {
    unit: getSetting('windUnit'),
    decimals: opts.decimals ?? 0,
    suffix: opts.suffix !== false,
  });
}

export const formatWindWithKnots = kt => presentWindWithKnots(kt, { unit: getSetting('windUnit') });

export const formatDistance = km => presentDistance(km, { unit: getSetting('windUnit') });

// --- Saffir-Simpson palette --------------------------------------------------
// Default = Catppuccin Mocha hues (matches CSS vars in :root).
// Colorblind-safe = ColorBrewer YlOrRd 7-class sequential — distinguishable
// under deuteranopia/protanopia/tritanopia, AND ordered by intensity so the
// color story still reads correctly without distinguishing red from green.

const PALETTES = {
  default: {
    '-1': '#74c7ec', 0: '#74c7ec',
    1: '#a6e3a1', 2: '#f9e2af', 3: '#fab387',
    4: '#f38ba8', 5: '#cba6f7',
  },
  colorblind: {
    '-1': '#ffeda0', 0: '#ffeda0',
    1: '#fed976', 2: '#feb24c', 3: '#fd8d3c',
    4: '#f03b20', 5: '#bd0026',
  },
};

// Marker colors resolve from the live --cat-* CSS variables so the map always
// matches the legend across dark/light/high-contrast themes AND the colorblind
// palette (all of which override those tokens in CSS). The raw PALETTES table
// remains the fallback for non-DOM contexts (tests) and pre-boot calls.
let cssPaletteCache = null;

export function invalidatePaletteCache() {
  cssPaletteCache = null;
}

function resolveCssPalette() {
  if (typeof document === 'undefined' || !document.body) return null;
  const cs = getComputedStyle(document.body);
  const read = (name) => (cs.getPropertyValue(name) || '').trim();
  const ts = read('--cat-ts');
  if (!ts) return null;
  return {
    '-1': ts,
    0: ts,
    1: read('--cat-1') || ts,
    2: read('--cat-2') || ts,
    3: read('--cat-3') || ts,
    4: read('--cat-4') || ts,
    5: read('--cat-5') || ts,
  };
}

export function getPaletteColor(cat) {
  if (!cssPaletteCache) cssPaletteCache = resolveCssPalette();
  if (cssPaletteCache) return cssPaletteCache[cat] ?? cssPaletteCache['-1'];
  const pal = PALETTES[getSetting('palette')] || PALETTES.default;
  return pal[cat] || pal['-1'];
}

// Apply the active palette to <body> as a class so CSS rules can also pick it up.
export function applyPaletteToBody() {
  const pal = getSetting('palette');
  document.body.classList.toggle('palette-colorblind', pal === 'colorblind');
  invalidatePaletteCache();
}

// Apply theme to html element root
export function applyThemeToRoot() {
  attachSystemThemeListener();
  attachSystemContrastListener();
  const theme = getSetting('theme');
  const effectiveTheme = getEffectiveTheme();
  document.documentElement.classList.toggle('light-theme', effectiveTheme === 'light');
  document.documentElement.dataset.theme = effectiveTheme;
  document.documentElement.dataset.themeSetting = theme;
  invalidatePaletteCache();
  syncThemeColorMeta(effectiveTheme);
}

// Keep the browser-chrome color in step with the active theme; the static
// #11111b meta otherwise leaves dark chrome over the light UI on mobile.
function syncThemeColorMeta(effectiveTheme) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', effectiveTheme === 'light' ? '#eff1f5' : '#11111b');
}

export function prefersReducedMotion() {
  if (getSetting('reducedMotion')) return true;
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const next = createDefaultSettings();
  for (const [key, allowed] of Object.entries(VALID_VALUES)) {
    if (allowed.has(source[key])) next[key] = source[key];
  }
  for (const key of BOOLEAN_KEYS) {
    if (typeof source[key] === 'boolean') next[key] = source[key];
  }
  return next;
}

export function migrateSettingsRecord(record) {
  return migrateVersionedRecord(record, {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    payloadKey: 'settings',
    normalize: normalizeSettings,
  });
}
