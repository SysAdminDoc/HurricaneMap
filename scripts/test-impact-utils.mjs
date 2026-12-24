import assert from 'node:assert/strict';

import {
  formatFatalityCount,
  getDamageMillions,
  getFatalityCount,
  getNominalDamageUsd,
} from '../src/impact-utils.js';
import { formatBiographyImpacts } from '../src/metrics.js';
import { renderOutlookBanner } from '../src/seasonal-outlook.js';

assert.equal(getFatalityCount({ deaths: '506 direct, 7 indirect' }), 513);
assert.equal(getFatalityCount({ deaths: '592-1,192' }), 1192);
assert.equal(getFatalityCount({ deaths: 'None reported' }), 0);
assert.equal(getFatalityCount({ deaths_total: 1601, deaths: 'stale raw value' }), 1601);

assert.equal(getDamageMillions({ damages: '150000000' }), 150);
assert.equal(getDamageMillions({ damages: '75000' }), 0.075);
assert.equal(getDamageMillions({ damages: '1419800000+14000000' }), 1433.8);
assert.equal(getDamageMillions({ damages: '3.75' }), 3.75);
assert.equal(getDamageMillions({ damages: '$1.2 billion' }), 1200);
assert.equal(getDamageMillions({ damage_millions_usd: 125000, damages: 'legacy' }), 125000);
assert.equal(getNominalDamageUsd({ damage_millions_usd: 150 }), 150000000);

assert.equal(formatFatalityCount(1192), '1,192');
assert.equal(formatFatalityCount(12000), '12k');

assert.equal(formatBiographyImpacts(null), '');
assert.equal(formatBiographyImpacts({ deaths_total: 1 }), 'caused 1 fatality');
assert.equal(
  formatBiographyImpacts({ damage_millions_usd: 150 }),
  'caused $150.0M in damage',
);
assert.equal(
  formatBiographyImpacts({ deaths_total: 1833, damage_millions_usd: 125000 }),
  'caused 1,833 fatalities and $125B in damage',
);
assert.doesNotMatch(
  formatBiographyImpacts({ deaths_total: 1833, damage_millions_usd: 125000 }),
  /caused.+caused/i,
);

const hostileOutlook = renderOutlookBanner({
  current: {
    season: 2026,
    basin: '<img src=x onerror=1>',
    headline: '<script>alert(1)</script>',
    enso: '<b>unsafe</b>',
    sources: [{
      agency: '<img src=x>',
      url: 'javascript:alert(1)',
      named: '<svg>',
      hurricanes: 4,
      majors: 2,
      probability: '55%',
      issued: '<iframe>',
    }],
  },
});
assert(!hostileOutlook.includes('<script>') && !hostileOutlook.includes('<img') && !hostileOutlook.includes('javascript:'), 'outlook fields must be escaped');
// The headline is a translated string chosen by the outcome, so the feed's own
// headline text is never printed. What the banner does print from the feed
// (agency, counts, issue date) has to stay readable once escaped.
assert(!hostileOutlook.includes('alert(1)'), 'the feed headline is not printed');
assert(
  hostileOutlook.includes('&lt;img src=x&gt;') && hostileOutlook.includes('&lt;svg&gt;') && hostileOutlook.includes('&lt;iframe&gt;'),
  'escaped outlook text should remain visible',
);

console.log('impact utils ok');
