// Pure presentation rules shared by UI, reports, and machine-readable exports.
// No i18n here on purpose: exports and reports have to read the same whoever
// generated them.
//
// One marker for a value that was never recorded, and every surface uses it.
// The same absent value used to render as this dash in the stat grid, "N/A" in
// the impact rows and in reports, and "Unavailable" in About, so a reader could
// not tell those apart, or tell any of them from a real zero. A value that
// failed to LOAD is a different statement and gets a localized word from the
// caller, through t('metric.notLoaded'); a real zero is printed as a zero.
export const MISSING_METRIC = '—';

// The one place these live. Three other modules used to carry their own copy of
// 1.15078, and the CSV and QGIS exports print the number in their own header
// text, so a corrected factor could have been applied in one place and
// documented in another.
export const WIND_FACTORS = Object.freeze({
  kt: 1,
  mph: 1.15078,
  kmh: 1.852,
});

export const MILES_PER_KM = 0.621371;
export const KM_PER_NAUTICAL_MILE = 1.852;

export const WIND_LABELS = Object.freeze({
  kt: 'kt',
  mph: 'mph',
  kmh: 'km/h',
});

export function presentNumber(value, decimals = 0, { missing = MISSING_METRIC } = {}) {
  if (!Number.isFinite(value)) return missing;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/**
 * A return period's numbers as a reader sees them, for the panel and the city
 * and county pages. Whole years once they reach ten, and a chance that would
 * round to 100% stays short of it. With no storms, only `low` and `chanceMax`,
 * the bounds, have a value.
 */
export function presentReturnPeriod({ years, low, high, chance30, chance30Max }) {
  const decimals = (high ?? low) < 10 ? 1 : 0;
  return {
    average: presentNumber(years, years < 10 ? 1 : 0),
    low: presentNumber(low, decimals),
    high: presentNumber(high, decimals),
    chance: chance30 >= 0.995 ? '>99' : presentNumber(chance30 * 100),
    chanceMax: presentNumber(chance30Max * 100),
  };
}

export function roundMetric(value, decimals = 0) {
  if (!Number.isFinite(value)) return null;
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}

export function presentCategory(category, {
  style = 'display',
  missing = MISSING_METRIC,
} = {}) {
  if (category === 0) {
    if (style === 'long') return 'Tropical Depression';
    return 'TD';
  }
  if (category === -1) {
    if (style === 'long') return 'Tropical Storm';
    return 'TS';
  }
  if (!Number.isInteger(category) || category < 1 || category > 5) return missing;
  if (style === 'short') return String(category);
  if (style === 'long') return `Category ${category}`;
  return `Cat ${category}`;
}

export function convertWindKnots(knots, unit = 'kt') {
  if (!Number.isFinite(knots) || !Object.hasOwn(WIND_FACTORS, unit)) return null;
  return knots * WIND_FACTORS[unit];
}

export function presentWind(knots, {
  unit = 'kt',
  decimals = 0,
  suffix = true,
  missing = MISSING_METRIC,
} = {}) {
  const converted = convertWindKnots(knots, unit);
  if (!Number.isFinite(converted)) return missing;
  const value = decimals == null
    ? String(Math.round(converted))
    : converted.toFixed(decimals);
  return suffix ? `${value} ${WIND_LABELS[unit]}` : value;
}

/** A wind in the reader's unit, then in the knots NHC records: "173 mph (150 kt)". */
export function presentWindWithKnots(knots, { unit = 'kt', missing = MISSING_METRIC } = {}) {
  const wind = presentWind(knots, { unit, missing });
  return unit === 'kt' || !Number.isFinite(knots) ? wind : `${wind} (${presentWind(knots)})`;
}

/** A distance in the units that go with the wind unit: kilometers with km/h, miles otherwise. */
export function presentDistance(km, { unit = 'kt', missing = MISSING_METRIC } = {}) {
  if (!Number.isFinite(km)) return missing;
  return unit === 'kmh' ? `${presentNumber(km)} km` : `${presentNumber(km * MILES_PER_KM)} mi`;
}

export function presentPressure(pressureMb, { missing = MISSING_METRIC } = {}) {
  return Number.isFinite(pressureMb) ? `${presentNumber(pressureMb)} mb` : missing;
}

export function presentFatalities(value, { missing = MISSING_METRIC } = {}) {
  if (!Number.isFinite(value)) return missing;
  const count = value >= 10_000
    ? `${Math.round(value / 1_000)}k`
    : value.toLocaleString('en-US');
  return `${count} ${value === 1 ? 'fatality' : 'fatalities'}`;
}

export function presentDamageMillions(value, { missing = MISSING_METRIC } = {}) {
  if (!Number.isFinite(value)) return missing;
  if (value >= 1000) {
    const billions = value / 1000;
    return `$${billions.toLocaleString('en-US', {
      maximumFractionDigits: billions >= 10 ? 0 : 1,
    })}B`;
  }
  if (value >= 1) {
    return `$${value.toLocaleString('en-US', {
      maximumFractionDigits: value >= 10 ? 0 : 1,
    })}M`;
  }
  return `$${Math.round(value * 1000).toLocaleString('en-US')}K`;
}
