import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchSeasonalOutlook, renderOutlookBanner } from '../src/seasonal-outlook.js';
import { getOptionalFeedState } from '../src/optional-feeds.js';
import { setLocale, t } from '../src/i18n.js';
import {
  getSnapshotStatus,
  isAtlanticOffSeason,
  isInAtlanticHurricaneSeason,
  parseSnapshotDate,
  SNAPSHOT_MAX_AGE_DAYS,
} from '../src/snapshot-freshness.js';
import { parseForecastRange, validateOutlookHeadline, validateOutlookSource } from './outlook-contract.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outlook = JSON.parse(await readFile(path.join(root, 'data/outlook.json'), 'utf8'));
const enso = JSON.parse(await readFile(path.join(root, 'data/enso.json'), 'utf8'));

const DAY_MS = 24 * 60 * 60 * 1000;
const addDays = (date, days) => new Date(date.getTime() + days * DAY_MS);
const iso = date => date.toISOString().slice(0, 10);

// Pure date parsing, independent of the snapshots.
assert.ok(parseSnapshotDate('2026-02-28'));
assert.equal(parseSnapshotDate('2026-02-29'), null);

// Every hand-maintained window is read from the data, never pinned to a literal
// date: a test that hardcodes the expiry it is meant to police goes green on
// exactly the snapshot it should reject.
const windows = [
  { label: 'data/outlook.json', snapshot: outlook },
  ...outlook.sources.map((source, index) => ({ label: `data/outlook.json sources[${index}]`, snapshot: source })),
  { label: 'data/enso.json _meta', snapshot: enso._meta },
];
// Anchored to the real clock, not to the data. Deriving every probe from the
// snapshots proves the mechanism works but would pass just as happily on a
// snapshot that expired a year ago, which is the failure this test exists for.
// Deliberately the real clock, never HURRICANEMAP_VALIDATION_DATE: that
// variable steers the validator subprocesses below, and honouring it here would
// let `HURRICANEMAP_VALIDATION_DATE=2020-01-01 npm run build` switch off the one
// assertion that notices the snapshots have gone stale.
const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
for (const { label, snapshot } of windows) {
  const issued = parseSnapshotDate(snapshot.issued);
  const validUntil = parseSnapshotDate(snapshot.valid_until);
  assert.ok(issued, `${label}.issued must be an ISO date`);
  assert.ok(validUntil, `${label}.valid_until must be an ISO date`);
  assert.ok(validUntil > issued, `${label} must stay valid past its own issue date`);
  assert.ok(
    issued <= today,
    `${label}.issued is ${snapshot.issued}, in the future as of ${iso(today)}`,
  );
  // NOAA publishes nothing between the end of a season and the next May, so an
  // outlook that expired with its season has no newer one to be refreshed from.
  if (label.startsWith('data/outlook.json') && isAtlanticOffSeason(outlook.season, today)) continue;
  assert.ok(
    validUntil >= today,
    `${label} expired on ${snapshot.valid_until}; refresh it from ${snapshot.url || 'its published source'} rather than extending the window`,
  );
}

const outlookIssued = parseSnapshotDate(outlook.issued);
const outlookValidUntil = parseSnapshotDate(outlook.valid_until);
const earliestExpiry = windows
  .map(({ snapshot }) => parseSnapshotDate(snapshot.valid_until))
  .reduce((earliest, candidate) => candidate < earliest ? candidate : earliest);
// The snapshots are refreshed on their own schedules, so a probe date has to
// clear the most recently issued one or the validator rejects it as a future
// issue date rather than exercising the window it is aimed at.
const latestIssued = windows
  .map(({ snapshot }) => parseSnapshotDate(snapshot.issued))
  .reduce((latest, candidate) => candidate > latest ? candidate : latest);

// Probe dates derived from the snapshots themselves.
const freshDay = addDays(latestIssued, 1);
const outlookAgeLimit = addDays(outlookIssued, SNAPSHOT_MAX_AGE_DAYS + 1);
const staleDay = outlookAgeLimit > freshDay ? outlookAgeLimit : freshDay;
const expiredDay = addDays(earliestExpiry, 1);
const nextSeasonDay = new Date(Date.UTC(outlook.season + 1, 5, 1));

// The stale probe only proves the age gate if it is still inside every window
// and still inside the season; otherwise it would be testing expiry instead.
assert.ok(
  staleDay <= earliestExpiry,
  `the snapshot windows are too short to exercise the >${SNAPSHOT_MAX_AGE_DAYS}-day age gate; `
  + `extend valid_until past ${iso(staleDay)}`,
);
assert.equal(isInAtlanticHurricaneSeason(outlook.season, staleDay), true);
assert.equal(isInAtlanticHurricaneSeason(outlook.season, new Date(Date.UTC(outlook.season, 0, 15))), false);

const freshAgeDays = Math.round((freshDay.getTime() - outlookIssued.getTime()) / DAY_MS);
assert.ok(freshAgeDays <= SNAPSHOT_MAX_AGE_DAYS, 'the outlook is already stale on the day after the newest snapshot was issued');
assert.deepEqual(
  getSnapshotStatus(outlook, freshDay),
  {
    daysOld: freshAgeDays,
    expired: false,
    stale: false,
    issued: outlookIssued,
    validUntil: outlookValidUntil,
  },
);
assert.equal(getSnapshotStatus(outlook, staleDay).stale, true);
assert.equal(getSnapshotStatus(outlook, staleDay).expired, false);
assert.equal(getSnapshotStatus(outlook, expiredDay).expired, true);
assert.equal(getSnapshotStatus(enso._meta, freshDay).expired, false);
assert.equal(getSnapshotStatus(enso._meta, addDays(parseSnapshotDate(enso._meta.valid_until), 1)).expired, true);

const banner = renderOutlookBanner({ current: outlook }, { now: freshDay });
assert.ok(banner.includes(`valid through ${outlook.valid_until}`), 'the banner must publish the live outlook window');
assert.match(banner, /products\/outlooks\/hurricane\.shtml/);
const staleBanner = renderOutlookBanner({ current: outlook }, { now: staleDay });
assert.match(staleBanner, /days old; check the current NOAA CPC product/);

function validateAt(date) {
  return spawnSync(process.execPath, ['scripts/validate-data.mjs'], {
    cwd: root,
    env: { ...process.env, HURRICANEMAP_VALIDATION_DATE: iso(date) },
    encoding: 'utf8',
  });
}

const clean = validateAt(freshDay);
assert.equal(clean.status, 0, `${clean.stdout}\n${clean.stderr}`);

const stale = validateAt(staleDay);
assert.equal(stale.status, 0, `${stale.stdout}\n${stale.stderr}`);
assert.match(`${stale.stdout}\n${stale.stderr}`, /Data validation warnings/);
assert.match(`${stale.stdout}\n${stale.stderr}`, />45 days/);

// The outlook runs out with its season and is only overdue once the next one
// starts. The ENSO snapshot has no such pause.
const offSeason = validateAt(expiredDay);
assert.doesNotMatch(`${offSeason.stdout}\n${offSeason.stderr}`, /outlook\.json[^\n]*past valid_until/);
const expired = validateAt(nextSeasonDay);
assert.notEqual(expired.status, 0);
assert.match(`${expired.stdout}\n${expired.stderr}`, /data\/outlook\.json is past valid_until/);
assert.match(`${expired.stdout}\n${expired.stderr}`, /data\/enso\.json _meta is past valid_until/);

// Off-season runs from December 1 to May 31, and only for the snapshot's own season.
const at = (year, month, day) => new Date(Date.UTC(year, month - 1, day));
assert.equal(isAtlanticOffSeason(2026, at(2026, 11, 30)), false);
assert.equal(isAtlanticOffSeason(2026, at(2026, 12, 1)), true);
assert.equal(isAtlanticOffSeason(2026, at(2027, 5, 31)), true);
assert.equal(isAtlanticOffSeason(2026, at(2027, 6, 1)), false);
assert.equal(isAtlanticOffSeason(2026, at(2027, 12, 1)), false, 'an outlook two seasons old is overdue, not resting');

const fixture = {
  schema_version: 2,
  season: 2026,
  basin: 'Atlantic',
  enso: 'el-nino-strong',
  outcome: 'below-normal',
  issued: '2026-08-06',
  valid_until: '2026-11-30',
  sources: [
    { agency: 'NOAA', issued: '2026-08-06', valid_until: '2026-11-30', outcome: 'below-normal', probability: 75, named: '7–13', hurricanes: '2–6', majors: '0–2', url: 'https://www.noaa.gov/' },
  ],
};
globalThis.document = { documentElement: { lang: 'en' }, dispatchEvent() {} };
const realFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json(fixture);
try {
  for (const [now, state] of [[at(2026, 8, 20), 'success'], [at(2026, 12, 23), 'expired'], [at(2027, 6, 1), 'expired']]) {
    await fetchSeasonalOutlook({ now });
    assert.equal(getOptionalFeedState('seasonal').state, state, `the feed card on ${iso(now)}`);
  }
  // A copy cached before the forecast was stored as codes has nothing to translate.
  globalThis.fetch = async () => Response.json({ ...fixture, schema_version: undefined, outcome: undefined });
  assert.equal((await fetchSeasonalOutlook({ now: at(2026, 8, 20) })).current, undefined);
} finally {
  globalThis.fetch = realFetch;
}
const text = html => html.replace(/<[^>]*>/g, ' ').replaceAll('&#39;', "'").replace(/\s+/g, ' ');
for (const locale of ['en', 'es', 'ht']) {
  await setLocale(locale);
  const winter = text(renderOutlookBanner({ current: fixture }, { now: at(2026, 12, 23) }));
  const summer = text(renderOutlookBanner({ current: fixture }, { now: at(2026, 8, 20) }));
  const overdue = text(renderOutlookBanner({ current: fixture }, { now: at(2027, 6, 1) }));
  for (const key of ['seasonal.offSeason', 'seasonal.nextOutlook']) {
    const line = t(key, key === 'seasonal.offSeason' ? 2026 : 2027);
    assert.ok(winter.includes(line), `${locale}: the off-season panel must say "${line}"`);
    assert.ok(!summer.includes(line) && !overdue.includes(line), `${locale}: "${line}" belongs to the off-season only`);
  }
  assert.ok(winter.includes(t('seasonal.lastOutlook', t('seasonal.headline.below-normal'))), `${locale}: the off-season panel must name the last outlook`);
  assert.ok(!winter.includes(t('seasonal.expired')) && overdue.includes(t('seasonal.expired')), `${locale}: only an overdue outlook is reported as expired`);
  for (const panel of [winter, summer, overdue]) {
    assert.match(panel, /126\.1/);
    assert.match(panel, /73\.0/);
    assert.doesNotMatch(panel, /seasonal\./, `${locale}: a catalog key reached the reader`);
    if (locale !== 'en') {
      assert.doesNotMatch(panel, /\b(chance|season|expected|named|issued|through|update|strong)\b/i, `${locale}: an outlook row is still in English`);
    }
  }
}
await setLocale('en');

// The outlook source contract. Only the newest source was checked at all, so a
// superseded forecast could carry any figures and any date with every gate
// green. These pin the rules to the rules, not to whatever the live file says
// today, because the live file is refreshed every few weeks.
assert.deepEqual(parseForecastRange('7-13'), { min: 7, max: 13 }, 'a hyphen range');
assert.deepEqual(parseForecastRange('7–13'), { min: 7, max: 13 }, 'NOAA publishes an en dash');
assert.deepEqual(parseForecastRange('7—13'), { min: 7, max: 13 }, 'an em dash too');
assert.deepEqual(parseForecastRange('7 to 13'), { min: 7, max: 13 });
assert.deepEqual(parseForecastRange('9'), { min: 9, max: 9 }, 'CSU publishes a single figure');
assert.deepEqual(parseForecastRange(' 9 '), { min: 9, max: 9 });
assert.equal(parseForecastRange('13-7'), null, 'a range that runs backwards is not a range');
assert.equal(parseForecastRange('several'), null);
assert.equal(parseForecastRange('7-13-20'), null);
assert.equal(parseForecastRange('7.5'), null, 'storm counts are whole numbers');
assert.equal(parseForecastRange(''), null);
assert.equal(parseForecastRange(null), null);
assert.equal(parseForecastRange(undefined), null);
// Splitting on the dash and dropping empty parts accepted a great deal of
// nonsense: a leading minus read as the separator, so a negative count parsed
// as its absolute value and rendered on the card as written.
assert.equal(parseForecastRange('-9'), null, 'a storm count has no sign');
assert.equal(parseForecastRange(-9), null);
assert.equal(parseForecastRange('9to13'), null, 'a range needs space around its "to"');
assert.equal(parseForecastRange('004'), null, 'no leading zeros');
assert.equal(parseForecastRange('5-'), null, 'a range needs both ends');
assert.equal(parseForecastRange('to 9'), null);
assert.equal(parseForecastRange('9 to'), null);
assert.equal(parseForecastRange('9–'), null);
assert.equal(parseForecastRange('1e1'), null);
assert.equal(parseForecastRange('+9'), null);
assert.equal(parseForecastRange('٩'), null, 'and only ASCII digits');
assert.equal(parseForecastRange('９'), null);
assert.deepEqual(parseForecastRange('0-2'), { min: 0, max: 2 }, 'zero is a real end of a majors range');

const contractOutlook = { season: 2026, issued: '2026-08-06', valid_until: '2026-11-30' };
const complain = source => {
  const messages = [];
  validateOutlookSource(source, 0, contractOutlook, message => messages.push(message));
  return messages;
};
const headlineProblems = headline => {
  const messages = [];
  validateOutlookHeadline(headline, message => messages.push(message));
  return messages;
};
assert.deepEqual(headlineProblems(fixture), []);
assert.equal(headlineProblems({ basin: 'Pacific', outcome: 'quiet', enso: 'El Niño (strong)' }).length, 3);
const sound = { issued: '2026-08-05', named: '9', hurricanes: '4', majors: '1' };
assert.deepEqual(complain(sound), [], 'a sound source must raise nothing');
assert.deepEqual(complain({ ...sound, outcome: 'below-normal', probability: 75 }), []);
assert.match(complain({ ...sound, outcome: 'below-normal' })[0], /with a whole percentage/);
assert.match(complain({ ...sound, outcome: 'quiet', probability: 75 })[0], /needs an outcome/);
assert.deepEqual(complain({ ...sound, named: '7–13', hurricanes: '2–6', majors: '0–2' }), [],
  'the real NOAA ranges must pass, or the rules are just rejecting everything');
assert.match(complain({ ...sound, majors: '9' })[0], /majors 9 exceeds hurricanes 4/);
assert.match(complain({ ...sound, hurricanes: '20' })[0], /hurricanes 20 exceeds named 9/);
assert.match(complain({ ...sound, named: '99', hurricanes: '88', majors: '77' })[0], /not a real seasonal figure/);
assert.match(complain({ ...sound, named: 'lots' })[0], /must be a number or a range/);
// The cycle for a season opens in December of the prior year, because that is
// when the first looks are published, and closes when the outlook window does.
assert.match(complain({ ...sound, issued: '2025-08-05' }).join(' '), /predates the 2026 forecast cycle/,
  'a source a whole season behind the headline is not a superseded source, it is the wrong season');
assert.match(complain({ ...sound, issued: '2025-11-30' }).join(' '), /predates the 2026 forecast cycle/);
assert.deepEqual(complain({ ...sound, issued: '2025-12-05' }), [],
  'CSU issues its first look in December of the prior year, which is inside the cycle');
assert.deepEqual(complain({ ...sound, issued: '2026-01-02' }), [],
  'and an early-season update is inside it too, so the date rule must not reject one');
assert.match(complain({ ...sound, issued: '2026-12-15' }).join(' '), /after the 2026 outlook window closes/);
assert.match(complain({ ...sound, issued: '2026-09-30' }).join(' '), /newer than the headline/);
// A source that simply omits a count is not a violation: CSU publishes no
// probability, and an agency may not forecast every category.
assert.deepEqual(complain({ issued: '2026-08-05' }), []);
assert.deepEqual(complain({ issued: '2026-08-05', named: '9' }), []);
// A partial source is still bounded on its own, by the ceiling rather than by
// the ordering rule, which has nothing to compare an absent count against.
assert.match(complain({ issued: '2026-08-05', hurricanes: '99' })[0], /not a real seasonal figure/);
assert.match(complain({ issued: '2026-08-05', majors: '99' })[0], /not a real seasonal figure/);
assert.deepEqual(complain({ issued: '2026-08-05', hurricanes: '4' }), [], 'a plausible partial count is fine');
// The gap that remains, stated rather than papered over: with no named range
// present, "40 hurricanes" is under the ceiling and has nothing to sit inside.
assert.deepEqual(complain({ issued: '2026-08-05', hurricanes: '40' }), []);

// A whole season with no named storms at all is a placeholder, not a forecast:
// the quietest Atlantic season on record had one.
assert.match(complain({ ...sound, named: '0', hurricanes: '0', majors: '0' })[0], /not a real figure/);
assert.match(complain({ ...sound, named: '0-0', hurricanes: '0', majors: '0' })[0], /not a real figure/);
assert.deepEqual(complain({ ...sound, named: '9', hurricanes: '0', majors: '0' }), [],
  'but a forecast of no hurricanes is ordinary');

// A shape the rules cannot read has to be reported, not skipped.
assert.match(complain({ ...sound, issued: '2026-02-30' })[0], /not a date the forecast-cycle rules can read/);
assert.match(complain({ ...sound, issued: undefined })[0], /not a date the forecast-cycle rules can read/);
assert.match(complain(null)[0], /must be an object/);
assert.match(complain('a string')[0], /must be an object/);
assert.match(complain([])[0], /must be an object/);
{
  const messages = [];
  validateOutlookSource(sound, 0, { season: '2026', issued: '2026-08-06' }, message => messages.push(message));
  assert.match(messages[0], /season must be an integer/, 'a season that is not an integer disabled every date rule');
}

console.log(
  `snapshot freshness contracts ok (${windows.length} windows, earliest expiry ${iso(earliestExpiry)}, `
  + `age gate at ${iso(staleDay)}, validator expiry at ${iso(expiredDay)})`,
);
