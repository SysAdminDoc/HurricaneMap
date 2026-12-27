# HurricaneMap

[![Live demo](https://img.shields.io/badge/live%20demo-sysadmindoc.github.io%2FHurricaneMap-cba6f7.svg)](https://sysadmindoc.github.io/HurricaneMap/)
[![Version](https://img.shields.io/badge/version-1.12.0-blue.svg)](https://github.com/SysAdminDoc/HurricaneMap/releases)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-web-lightgrey.svg)](#)
[![Data](https://img.shields.io/badge/data-NOAA%20HURDAT2-orange.svg)](https://www.nhc.noaa.gov/data/)

<p align="center">
  <a href="https://ko-fi.com/X8K126YVER">
    <img height="42" src="https://storage.ko-fi.com/cdn/kofi2.png?v=3" alt="Buy me a coffee on Ko-fi" />
  </a>
</p>

<p align="center">
  <sub><em>If this project helps you, a coffee helps me keep working on it.</em></sub>
</p>

> **175 years of U.S. hurricane landfalls**, every dot drawn directly from NOAA's HURDAT2 best-track database (1851-2025).
>
> **Live demo:** https://sysadmindoc.github.io/HurricaneMap/

<img width="1440" height="960" alt="HurricaneMap operational atlas with labeled navigation, dataset context, and historical timeline" src="example.png" />
<br>
<img width="1440" height="960" alt="HurricaneMap storm detail workspace with structured metrics and a map-preserving lane" src="examplemap.png" />


## What this is

A static, interactive web map that plots **every recorded hurricane and tropical-storm landfall on U.S. soil**, drawn straight from the National Hurricane Center's HURDAT2 best-track database, the same source the NHC uses for its post-season analyses.

Click any dot and you get the storm's full track, its peak intensity, every U.S. landfall it made (chronological), and one-click jumps to the Wikipedia article, YouTube footage search, NOAA Tropical Cyclone Report, and the NHC storm wallet.

## Quality plan

The accessibility conformance report is [`docs/VPAT.html`](docs/VPAT.html), against WCAG 2.2 Level AA. Every row names what checks it, and says "Manual" where nothing automated does: 13 of the 40 rows. `npm run check:vpat` counts that rather than trusting the sentence, checks every command the report names is a script that exists, and fails when the report is older than the newest commit touching `src/styles-accessibility.css` or `tests/aria-regression.spec.mjs`.

[`docs/QUALITY_IMPROVEMENT_PLAN.md`](docs/QUALITY_IMPROVEMENT_PLAN.md) records the quality programme that followed v1.3.9: regression automation, data contracts, URL state, data provenance, service-worker update UX, accessibility coverage, visual snapshots and maintainability. Every item in it has shipped, so it is a record of what was done rather than a list of what is next.

Outbound links rot quietly, so `npm run check:links` probes every `https://` URL the app renders against the live web, follows redirects, and fails on a 4xx, a 5xx, or a redirect that lands on a different host from the one in the code. It found the "Recon archive" button pointing at a site that had moved and was dropping both the path and the query on the way, sending every reader to an unrelated homepage. It needs the network, so it sits outside `npm run build`; `npm run check:links -- --write` records the run in [`security/link-probe-snapshot.json`](security/link-probe-snapshot.json), and `npm run build` fails when that snapshot is more than 60 days old. Hosts that answer an automated request with a challenge, and endpoints that need query parameters, are listed in the script with the reason each is skipped.

The app uses an offline-first service worker. Runtime historical lookup data is preinstalled into compressed IndexedDB with CacheStorage fallback, while large local radar PNGs and the raw HURDAT2/release-manifest source bundle are cached only after an explicit user action. Each launch verifies the shell/data release tuple and labels it intact, evicted, stale-but-valid, or invalid; diagnostics offers one-click repair, and storm panels report how many radar frames are cached. Settings reports browser usage/quota, protects the core shell/data scopes, and exposes a 13 MB cap for the optional source bundle alongside independent tile/radar cleanup; an opened radar timeline can save an explicit, bounded per-storm offline pack. When shell or offline-data assets change, bump `SW_VERSION` in `sw.js`; installed users will then see an in-app reload prompt instead of silently staying on stale UI. The worker registers as a module and retries as a classic script; that second attempt is the classic service worker for the Firefox ESR 140 line, which predates the release that brought module workers to Baseline. It costs an extra full offline run on every test, and `scripts/baseline-contract.mjs` carries a dated plan for removing it, not before 2027-01-01 and not before the pinned-enterprise tail has rolled. `npm run check:baseline` fails if that plan and the code disagree about whether the fallback is still here. On iPhone and iPad the storage panel adds what the documentation says about Safari's seven-day eviction window, and points at the Home Screen install as the way around it. That note is labelled as unconfirmed, because MDN describes the rule and Apple's own write-up does not, and nobody has yet watched it happen on a device.

Persisted browser state has an explicit compatibility contract: settings, search history, and preparedness data use schema-versioned envelopes; legacy unversioned records migrate in place, while unknown future versions remain untouched and load safe defaults. Shared URL hashes emit `v=1` plus the full release-manifest SHA-256 as `rel=...`, continue to accept legacy unversioned links, and ignore unsupported future versions. Advisory replay adds a bounded `replay=1.STORM_ID.ORDINAL.CONE_ERA` sub-state, so a copied link reopens the same issued forecast beside the final HURDAT2 track without storing user location or local state. Generated data must match the schema in `src/schema-contract.js`, and service-worker activation removes superseded caches and IndexedDB generations only after the replacement shell and offline data install.

The settings menu can save up to 20 named views on the current device. A view restores filters, map-layer choices, display units, and up to four comparison storms; it can be deleted or exported as versioned JSON. Saved views never include evacuation addresses, selected points, or other location coordinates.

The primary document denies form submissions with its CSP. The Cloudflare Worker and the bundled self-hosting server also emit the response CSP, including `frame-ancestors 'self'`; deployments using another CDN or static server must preserve that response header because `frame-ancestors` cannot be enforced from a meta tag.

Local verification:

```bash
npm ci
npx playwright install
npm test
```

`.npmrc` refuses install scripts and git dependencies on every install, and refuses anything published in the last three days when the lockfile is being rebuilt. That last one is a review gate on taking a new version: `npm install` and `npm update` consult it, `npm ci` does not, because `npm ci` installs exactly what `package-lock.json` already pins. Three npm campaigns in 2025 and 2026 delivered their payload as a brand-new patch version of something people already depended on, consumed within minutes: "Mini Shai-Hulud" pushed 637 versions across 317 packages in 22 minutes on 19 May 2026, and CHAINDROP trojanized keyv and cacheable on 4 August 2026. Nothing here needs a dependency the day it ships. Refusing install scripts is why the browser download is a separate step: `npx playwright install` is the one script this repository actually wants to run, so it runs it deliberately. `npm run check:security` verifies every installed tarball against the registry's signing key with `npm audit signatures` alongside the advisory scan, and fails on a missing or invalid signature.

Fast non-browser verification:

```bash
npm run build
```

The `git config core.hooksPath .githooks` line under [Quick start](#quick-start) makes git run [`.githooks/pre-push`](.githooks/pre-push) before every push from that clone. It runs `npm run build` and then `npm run test:aria`, and nothing is pushed if either fails. Both test the files on disk, so commit or stash your changes first. Git keeps the setting per clone, and `npm ci` can't set it because `.npmrc` turns install scripts off.

After changing anything under `data/`, re-stamp the derived artifacts:

```bash
npm run stamp:release
```

That regenerates archive coverage, the release manifest, the STAC catalog, the distribution descriptor, and the provenance mirror in `src/export-provenance.js`, in the one order that works: coverage reads the hand-maintained snapshots, the catalog reads its provenance from the manifest, and the manifest hashes the catalog back, so the manifest is written twice. It is idempotent, and it takes no identity flags: `data/metadata.json` owns `generated_at_utc` and `source_commit`, and only `scripts/preprocess_hurdat2.py` writes them, so the only way to move the release identity is to re-run the preprocessor.

`source_commit` names the preprocessor run that produced the derived data, not the commit carrying the bytes. `npm run check:release-manifest` enforces that: `data/landfalls.json`, `data/stats.json`, `data/storms.json`, and `data/storms.json.gz` must still be byte-identical to that commit, so hand-editing derived data and then re-stamping does not launder it: the stamp keeps the old commit id and the drift check trips. Hand-maintained snapshots such as `data/enso.json` and `data/outlook.json` are refreshed between preprocessor runs by design and are policed by `npm run validate:data` instead. Because they are refreshed in place, they ship under a `source_commit` that predates them, so the manifest states the two dates separately: `hand_maintained.refreshed_utc` is the newest publication date among those snapshots, and each one records the date and the digest it carried at that refresh. Regenerating the manifest fails if a snapshot's bytes changed while its issue date did not, so an edit cannot ship under the date of the product it replaced. The one exception is a new file format for the same product, which must raise the snapshot's `schema_version`.

That runs every release gate through `scripts/run-gates.mjs` and reports every one of them, so a single red gate can't hide the state of the rest. Each gate prints a pass or fail line with its duration, failures are repeated in full at the end, and the run exits non-zero if any failed. The runner also refuses to start if a `check:`, `validate:`, or `test:` script exists that neither the gate list nor the browser-lane exclusion list claims. A gate nothing runs is not a gate.

## Highlights

- **596 storms · 780 landfall events · 394 hurricane-strength landfalls** spanning 1851-2025.
- **Layer depth is not the same as best-track depth.** The best track reaches back to 1851. The archived radar loop covers 1995-2025 (138 storms), advisory replay 2008-2024 (51 storms), and surveyed high-water marks 2003-2024 (25 storms). The About dialog states both tiers from `data/coverage.json`, and `npm run test:coverage-claims` fails if this paragraph and that file disagree.
- HURDAT2 was last revised 2026-09-29. NHC can correct older years at any time, and `npm run build` looks for a new file each time it runs. The 2026 season is due early in 2027.
- **This year's storms, marked provisional**: until then, the 2026 landfalls and the storms that brushed Hawaii are drawn from NHC's bulletins and preliminary tracks, or from its final report once there is one, each with a link to the NHC page behind it. They sit in their own layer and never count in a total, chart, citation or export.
- Both **Atlantic** and **Eastern North Pacific** HURDAT2 basins ingested (so storms like Iniki '92 on Kauai are included).
- **Inferred-landfall detection** for storms whose 6-hourly track grazes U.S. land between synoptic times, which fixes Iniki and similar Pacific landfalls that don't carry an explicit `L` marker in HURDAT2.
- **Hotspot / cold-spot analysis**: ranks every coastal state, lists ones that have never recorded a hurricane-strength landfall (Delaware, Maryland, Virginia, New Hampshire, Pennsylvania, DC).
- **Multi-state tracking** for storms like Andrew (FL → FL → LA), Charley (FL → FL → SC → SC), Hugo (PR → PR → SC), Katrina (FL → LA → LA).
- Per-segment **intensity-coloured tracks**, so you can see exactly where a storm intensified, peaked, and weakened.
- **Track animation**: opt-in playback of a spinning hurricane glyph and translucent wind-field disk that travels the full path, both sized in real-time by Saffir-Simpson category at each track point. Starting playback collapses the storm panel to a restore tab and promotes radar sync, speed, restart, close, and scrubber controls into a compact map dock.
- **📡 Archived NEXRAD radar, full-storm timeline, offline-capable**: every storm from August 1995 onward ships with **every in-coverage 6-hourly track frame** baked into the repo. Click 📡 next to any landfall and the loop animates the entire U.S. passage of that storm from genesis-in-coverage to dissipation, with the map auto-panning to follow the eye. Katrina '05 plays back 22 frames over five days; Helene '24 shows the eyewall crossing the Big Bend. **No internet required after `git clone`.** Frames not in the local archive transparently fall back to live IEM URLs.
- **Live GOES satellite background**: when active storms exist, an opt-in setting overlays current NOAA/NESDIS/STAR GOES GeoColor sectors behind the official advisory track/cone. Atlantic, Eastern Pacific, and Central Pacific active storms automatically choose the closest live sector; see [`docs/GOES_REALTIME.md`](docs/GOES_REALTIME.md).
- **📈 Intensity time-series chart**: inline SVG in every storm panel showing wind (kt) + pressure (mb) over the storm's life, with category-colored dots, dashed pressure line (inverted so deeper storms read higher), Cat 1-5 reference bands, vertical landfall markers, and a hover crosshair tooltip.
- **🌀 Compare mode**: pin up to 4 storms, see their tracks color-coded on the map, side-by-side stat tables, mini intensity charts. Andrew '92 vs Katrina '05 vs Michael '18 in one view.
- **Potential storm surge flooding**: an opt-in layer draws NHC's inundation footprint from the tropical weather summary MapServer. The legend leads with what the number means, a 10 percent chance the water goes above the published level, because that is the part people read wrong and a shaded coast without it invites the wrong reading. It carries its own toggle rather than riding the forecast cone's, and out of season the service returns no features, which the layer reports as empty rather than as a failure.
- **Track colour encoding**: tracks are coloured by Saffir-Simpson category by default, and a setting switches them to sustained wind, minimum pressure, or month of the season, with a legend naming the variable and its bands. The choice travels in the URL fragment. All three share one ramp because only one part of the colour space has room: every theme here draws a light basemap, so a track has to be dark to clear the 3:1 WCAG asks of a graphical object, and greens, cyans and golds run out of lightness long before the blue-to-red corridor does. Storms with no recorded pressure, and storms outside June to November, get their own colour instead of being pushed into the nearest band. `npm run check:track-ramps` measures every stop against every basemap fill in every mode and checks the stops stay apart under simulated protanopia, deuteranopia and tritanopia.
- **🔥 Density heatmap**: toggle a Catppuccin-tinted heat layer weighted by Saffir-Simpson category to show landfall hotspots vs cold spots.
- **🗺️ State deep-dive**: click any state polygon (or pick from the filter), get a panel with that state's full landfall history: by-category histogram, by-decade trend, top-5 worst on record, every storm sortable.
- **🌊 SLOSH MOM storm surge zones**: overlay NHC's Cat 1-5 maximum-of-maximums inundation maps along the U.S. Gulf and East Coast, plus the dedicated Hawaii (Cat 1-4) and Puerto Rico/USVI regional grids. Powered by NOAA's pre-rendered ArcGIS tiles. Picking a category snaps the worst-case envelope into view.
- **🌬️ Wind-field swaths**: for storms 2004+, a checkbox in the storm panel renders the actual HURDAT2 wind-radii analysis (34/50/64 kt asymmetric quadrants per track point) as overlapping polygons along the path.
- **🛰️ ✈️ 🍝 🌪️ Quicklinks**: every storm panel links out to GOES satellite imagery (CIRA SLIDER, 2018+), the NOAA Storm Events search, with the storm's dates and states in the link tooltip because NCEI's app takes no filters from a URL, NHC's own Hurricane Hunters recon archive, one directory per year from 1989, Wikipedia, YouTube footage search, NOAA Tropical Cyclone Reports, and the NHC storm wallet.
- **⚠️ Impacts data**: raw Wikipedia infobox deaths/damage text plus normalized numeric fields, source title/URL, parse time, units, qualifiers, and confidence reasoning (242 storms covered so far; missing means unavailable, not zero; rerun `scripts/scrape_impacts.py` to fill in more).
- **📏 Observed high-water marks**: 25 modern storms (Katrina, Harvey, Sandy, Ian, Helene…) carry a toggleable layer of surveyed USGS peak-water elevations (10,700+ marks, elevation-colored, coastal vs riverine), the ground truth to compare against the modeled SLOSH surge zones. Preprocessed from the USGS Short-Term Network (`scripts/build_hwm.py`), works offline.
- **🌊 Tide-gauge water levels ("what the water did")**: for 1990+ storms, load NOAA CO-OPS observed hourly water levels vs the predicted astronomical tide at the 2-3 gauges nearest the strongest landfall, with the peak surge residual called out (Katrina: Grand Isle +3.8 ft, S.W. Pass +4.9 ft at the Aug 29 landfall hour). Fetched live on demand, never automatically.
- **💰 Billion-dollar disasters**: 65 landfalling storms joined to NOAA NCEI's U.S. Billion-Dollar Weather and Climate Disasters record (1980-2024, CPI-adjusted to 2025 USD, official death tolls). The NCEI product was retired in May 2025, so the dataset is frozen and ships with the repo (`scripts/build_billions.py`).
- **📊 Seasonal outlook freshness**: the bundled NOAA/CSU outlook and NOAA CPC ENSO snapshot carry explicit issue and validity dates; `npm run validate:data` warns when an in-season outlook exceeds 45 days and fails a release after the ENSO snapshot's `valid_until` date. An outlook expires with its season, so it only fails once the next season starts on June 1. The stats card shows when each outlook was issued and links to the current NOAA CPC product. From December to May it says the season is over and labels the figures as the last outlook.
- **🚨 Active storm tracking**: when NHC reports active storms, a pulsing badge appears with the official cone/track, Potential Tropical Cyclone support, advisory/discussion/name-pronunciation/rip-current links, an optional GOES backdrop, hourly feed checks, and retry/backoff status. No edge worker is needed. Where one is deployed the app reads `CurrentStorms.json` through it, and everywhere else it reads the same storms from NHC's CORS-open tropical weather summary MapServer, which carries everything except the advisory and discussion URLs.
- **📍 Point-specific NHC wind guidance**: right-click/long-press the map or use device location to see current official 34/50/64 kt cumulative probability bands and the nearest 34 kt earliest-reasonable/most-likely arrival contours. Device coordinates stay in the tab session by default; an explicit option can remember only latitude/longitude for up to 24 hours, with a clear control. Issue time, contour distance, source links, and an explicit impact-forecast caveat are always shown; stale or offline products fall back to links without displaying old values.
- **❎ NHC tropical outlook + marine warnings**: official formation disturbances render with the NHC's 2026 gray-X treatment for near-0% systems; an opt-in layer adds the offshore wind-warning zones for either of the two forecast bands NHC publishes, 0-24 hour or 24-48 hour, with the band named in the legend. The outlook falls back to the same summary MapServer when no relay is present, which costs the per-disturbance discussion paragraph and nothing else.
- **📐 Measured forecast-skill retrospective**: each historical storm shows its basin's official NHC 2021-2025 OFCL track and intensity errors by lead time, sample sizes, definitions, and source files. A separate control retains the clearly labeled illustrative 2015/2025/2026 cone-radius reconstruction.
- **〰️ Animated risk trajectories**: an opt-in education mode replaces the cone boundary with 20 deterministic plausible center paths, scaled to the selected error era and automatically rendered without motion when reduced motion is preferred.
- **🎒 Offline preparedness planner**: a device-local EN/ES/Kreyòl checklist and household calculator sizes water and food for a three-day evacuation kit or two-week stay-at-home kit, with progress available after a fully offline reload.
- **📍 Official evacuation-zone lookup**: enter a Florida address or choose a map point to query the state-published evacuation-zone layer, with a clear Esri address-transmission disclosure, a coordinate-only path, labelled outage fallback, and official sources for Florida, North Carolina, South Carolina, Georgia, Texas, Virginia, Maryland, and Massachusetts.
- **🖼️ Filtered track gallery**: render the current historical filter set as a stylized 1800×1200 all-tracks density poster, then export a PNG with NOAA/NHC HURDAT2 attribution embedded in the artwork.
- **Progressive anchored controls**: header hints use `popover="hint"` and CSS anchor positioning in current browsers without closing the settings flyout, with equivalent fixed-position behavior retained for older engines.
- **⚠️ 2026 cone standard: coastal + inland watches/warnings**: matching the NHC's 2026 operational cone graphic, active storms overlay tropical-storm/hurricane watch and warning zones (including inland zones, CONUS/HI/PR/USVI) from `api.weather.gov`, with the official pink/blue diagonal hatch where a Hurricane Watch overlaps a Tropical Storm Warning, and an on-map legend.
- **👥 Population density**: toggle the SEDAC GPWv4 1km gridded-population overlay to see how many people live in each storm's path / surge zone.
- **Pages you can link to**: every storm, season, decade and state has a static page, and so do 24 coastal cities and every county a storm came ashore in or passed within 31 miles of, plus all of Puerto Rico's municipios and the three Virgin Islands districts, each listing its landfalls, the storms that passed close and how often each category comes around. A [methods page](https://sysadmindoc.github.io/HurricaneMap/methods/) explains where the numbers come from and where they differ from NOAA's list.
- Search by name OR year. Filter by year range, Saffir-Simpson category, or state. Nearby search takes a ZIP code or town name and works offline, and typing one into the main search box offers it there too.

## What's new in v1.12.0 (2026-12-24)

- **NHC's September 2026 tracks.** The map now has 596 storms, 780 landfalls and 394 hurricane landfalls. Storm pages say what NHC's revision changed, and a [methods page](https://sysadmindoc.github.io/HurricaneMap/methods/) explains where the counts come from and where they part ways with NOAA's own list.
- **Fifteen Florida Keys landfalls now count**, among them Irma's Category 4 at Cudjoe Key and Ian over the Dry Tortugas. The map now matches all 358 hurricane landfalls on NOAA's list, and the U.S. Virgin Islands have a page, with Hugo on St. Croix.
- **Search by ZIP code or town.** Nearby search finds a place offline, and storms that brushed the coast without landing count there and on the city pages.
- **County pages** for Florida's 35 coastal counties. Playback can also jump straight to each landfall, and the wind unit you pick now applies everywhere.
- **The 3D storm globe draws again**, with tracks and wind cones over a Natural Earth map, and pressing play zooms out to show the whole track from start to finish.
- Dozens of layout fixes. The More actions menu opens again, About scrolls to the bottom, and the timeline years line up with their bars.

Earlier release history is maintained in the [CHANGELOG](CHANGELOG.md).

## Download

Every release carries two offline builds. Neither needs Node, npm or a clone, and neither talks to the network once unpacked.

| Profile | Download | Unpacked | Contains |
| --- | --- | --- | --- |
| `core` | [`hurricanemap-1.12.0-core.tar.gz`](https://github.com/SysAdminDoc/HurricaneMap/releases/download/v1.12.0/hurricanemap-1.12.0-core.tar.gz) (6.9 MB) | 27.6 MB | The whole historical atlas: 596 storms, 780 landfalls, every panel and export |
| `full` | [`hurricanemap-1.12.0-full.tar.gz`](https://github.com/SysAdminDoc/HurricaneMap/releases/download/v1.12.0/hurricanemap-1.12.0-full.tar.gz) (490.6 MB) | 528.3 MB | Everything in `core` plus the 1,697 archived NEXRAD radar frames |

Both archives are built reproducibly: entries sorted by name, timestamps and ownership pinned, so `npm run dist:package` on the same commit gives the same SHA-256. It needs GNU tar, and a tar built against a different zlib can still compress the same bytes differently, so treat a mismatch as a question rather than a verdict. The sums are published beside the archives in [`SHA256SUMS.txt`](https://github.com/SysAdminDoc/HurricaneMap/releases/download/v1.12.0/SHA256SUMS.txt), which is what to check a download against.

```bash
tar -xzf hurricanemap-1.12.0-core.tar.gz
sha256sum -c SHA256SUMS.txt      # optional, and worth the two seconds
cd hurricanemap-1.12.0-core
python serve.py --port 8765
# open http://127.0.0.1:8765/
```

[Older releases](https://github.com/SysAdminDoc/HurricaneMap/releases) carry their notes but not their archives, because the builds that produced them were never kept.

## Quick start

The map is **already published** on GitHub Pages. Open https://sysadmindoc.github.io/HurricaneMap/ and you're done.

To run locally (e.g. after refreshing the HURDAT2 data):

```bash
# Clone
git clone https://github.com/SysAdminDoc/HurricaneMap.git
cd HurricaneMap
npm ci
npx playwright install
git config core.hooksPath .githooks

# Check NOAA for newer HURDAT2 source files.
# Use --apply before preprocessing when a new revision is detected.
node scripts/refresh-hurdat2.mjs --dry-run

# Rebuild derived JSON after raw HURDAT2 data changes. --apply also updates
# data/hurdat2-sources.json with the exact upstream filenames and SHA-256 values.
# (Already pre-built JSON lives in data/ so you can skip this step entirely.)
python scripts/preprocess_hurdat2.py --generated-at 2026-08-02T00:00:00Z

# Serve locally with the app's CSP and cache headers — `fetch()` won't work
# over file:// in modern browsers. Plain `python -m http.server` is not an
# equivalent deployment server.
python serve.py --port 8765
# open http://127.0.0.1:8765/
```

These manual commands say `python` because that is the name on Windows. Use `python3` wherever that is the Python 3 interpreter. The npm gates do not need the distinction: they run through `scripts/python.mjs`, which tries `python3`, then `python`, then the `py -3` launcher. Anything reporting itself as Python 2 is skipped rather than handed a Python 3 script. If none of those names are on PATH it looks in the usual install locations (`%LOCALAPPDATA%\Programs\Python\Python3*`, `C:\Python3*`, `C:\Program Files\Python3*`, `C:\Windows\py.exe`, and the standard `/usr/bin` and Homebrew paths), newest version first, so a healthy install that nothing exported still runs the gates. When none of that finds one, it names every location it tried.

Set `HURRICANEMAP_PYTHON` to the full path of an interpreter to pin one. A pin is used or the run fails: it will not quietly fall back to a different interpreter.

Use `node scripts/refresh-hurdat2.mjs --dry-run` to check NOAA's HURDAT2 directory locally. `npm run build` runs the same script with `--check`, and fails with the file's name when NHC has posted a newer one. If NHC doesn't answer, that check is reported as skipped and the rest of the run carries on. After the first run it asks NHC whether each file has changed instead of downloading about 11 MB again. `npm run check:hurdat2` runs it alone. `npm run check:provisional-reports` works the same way for this year's storms: it fails with the name of each one whose final report NHC has posted and the map doesn't use yet. When source files change, rerun with `--apply`, rebuild derived JSON with an explicit timestamp such as `python scripts/preprocess_hurdat2.py --generated-at 2026-08-02T00:00:00Z`, then validate with `npm test`.

### Distribution profiles

Run `npm run dist:core` for the complete historical catalogue and offline application without bundled radar PNGs. Its deployable payload is about 23 MB because the three-file source bundle remains available for an explicit download, while the mandatory service-worker install is about 3 MB; `data/distribution.json` reports the exact payload and mandatory byte totals, the 13 MB source-pack cap, and radar counts. Run `npm run dist:full` for the approximately 526 MB deployment with all 1,700+ archived radar frames. Both commands require a clean tracked tree, stage deployable content under `dist/core` or `dist/full`, and write the same schema-versioned `data/distribution.json` contract, validated by `schemas/distribution-v1.schema.json`, with the profile-specific source commit and capability flags. Payload totals intentionally exclude the descriptor and release manifest themselves; those generated metadata files are still covered by `data/release-manifest.json`. The tracked source tree carries the full-profile descriptor; refresh it with `node scripts/build-distribution.mjs --write-source`, which also synchronizes its release-manifest hashes. The core build retains live IEM radar fallback when online and ships an empty local radar manifest so it never claims unavailable offline frames.

The PWA manifests use the stable relative identity and scope `./`, so installs remain tied to the deployed app root on GitHub Pages, a subpath, or self-hosting. `manifest.webmanifest`, `manifest.es.webmanifest`, and `manifest.ht.webmanifest` localize installed names, screenshots, and shortcuts for the three supported interface locales; the app switches the manifest link when the locale changes. `npm run check:manifests` and the distribution/browser checks verify that every icon, screenshot, and shortcut target resolves in both profiles.

Either staged directory can be served directly or used as the Docker build context with the included `Dockerfile`, for example `docker build -t hurricanemap-core dist/core`.

Optional edge deployment: [`docs/CLOUDFLARE_CDN.md`](docs/CLOUDFLARE_CDN.md) documents the Cloudflare Worker CDN wrapper, cache policy, image optimization hints, and curl checks for before/after latency validation.

Self-hosting: [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md) documents the Docker image, port mapping, healthcheck, and offline/intranet deployment notes.

Live satellite backdrop: [`docs/GOES_REALTIME.md`](docs/GOES_REALTIME.md) documents the opt-in NOAA/NESDIS/STAR GOES sector overlay, source URLs, refresh cadence, and static-app tradeoffs.

### Dependency security policy

Runtime mapping code is deliberately pinned: Leaflet 1.9.4 is vendored locally for offline use, while Cesium 1.148.1 is loaded only for the optional globe with exact script and stylesheet integrity hashes. The disputed Leaflet advisory record (with its `check:popup-sinks` compensating control) and Cesium release/SRI decision are recorded in [`security/dependency-security-policy.json`](security/dependency-security-policy.json). The Cesium bundle carries DOMPurify 3.5.1, which [GHSA-mqg5-6mgp-fw4h](https://github.com/advisories/GHSA-mqg5-6mgp-fw4h) names, but the flaw needs the `SAFE_FOR_TEMPLATES` option and nothing turns it on, so it doesn't reach the globe. The record says why and has to be checked again at each Cesium version change: `npm run check:security` fails if the version moves without that, if a recorded advisory has no reason, or if code under `src/` starts using an HTML sanitizer. Updating either requires checking its upstream license/release, changing the complete pinned asset pair, updating that decision record, and passing the desktop/mobile map and globe smokes.

Cesium also runs under least privilege. Because its bundled Knockout needs `unsafe-eval`, the globe is confined to a separate `globe.html` document embedded as `sandbox="allow-scripts"`, an opaque origin with no access to the application's DOM, storage, cookies, or service worker. The two documents exchange only a versioned `hm-globe-v1` message envelope, with both sides validating source, origin, message type, and payload shape. The application document itself runs `script-src 'self'` and grants no third-party script host at all; `npm run test:globe-protocol` fails the build if that boundary regresses.

Build and test dependencies use maintained npm release lines: esbuild 0.28.2 (MIT), Playwright and Playwright Test 1.66.1 (Apache-2.0), and axe-core Playwright 4.14.1 (MPL-2.0). `npm run check:security` runs the live `npm audit --json --audit-level=high` gate and falls back to the lockfile-bound, time-bounded snapshot in `security/npm-audit-snapshot.json` when the advisory service is unavailable; `npm run check:security:offline` exercises the deterministic snapshot path directly. The notebook environment has its own check: `npm run check:python-advisories` reads the security advisories that notebook, jupyterlab, jupyter-server, nbconvert and tornado publish on their GitHub repositories, one unauthenticated request each, and fails when `requirements-notebooks.txt` allows a release inside a vulnerable range. Those projects published their December 2026 advisories only there, so neither GitHub's global advisory database nor OSV listed them. When a request fails it uses the dated snapshot in `security/python-advisories-snapshot.json` and says so; `node scripts/check-python-advisories.mjs --update-snapshot` refreshes it. Both commands also verify the reviewed Leaflet/Cesium versions, hashes, SRI values, licenses, and decision expiry. Before merging an update, run `npm outdated`, `npm run check:security`, and `npm test`; the latter includes a lockfile/vendor security and license audit, bundle budget, browser accessibility/layout checks including locale-aware ARIA snapshots, the deterministic desktop/mobile visual matrix for shell, storm, statistics, comparison, settings, advisory replay, playback, light, dark, and high-contrast states, the local Chromium/Firefox/WebKit contract matrix, offline service-worker check, and Cesium globe smoke. `npm run test:browser-matrix` reports each engine's shell/manifest/search/panel and offline-cache result separately, explicitly naming unsupported capabilities. The visual fixture aborts external requests, stubs the map renderer, masks live chrome, and uses a 0.1% maximum pixel-diff ratio. Checked-in lossless WebP baselines are intentionally Windows/Chromium-specific; `npm run test:visual` and `npm run test:visual:update` run on Windows and emit a clear successful skip on Linux/macOS to avoid false cross-platform pixel failures. They also need Windows font smoothing ("Smooth edges of screen fonts", on by default): with it off, Chromium draws every glyph differently, so both commands stop and say so instead of failing on text or writing baselines no other machine matches. `package.json` requires Node.js 24 or newer. Node 22 leaves support on 2027-04-30. Vendored library and font notices, versions, sources, and font hashes are recorded in [`THIRD_PARTY_NOTICES.txt`](THIRD_PARTY_NOTICES.txt).

## Privacy

There is no account, advertising or analytics, and settings, saved views and checklists stay in the browser. The site and its bundled data come from the address you open. The public copy is on GitHub Pages, which logs visitors' IP addresses.

Some features load from other hosts. Each one sees your IP address, your browser type and the address of the site. This table lists every one of them, when it is contacted and what else it gets. About shows the same list in the app.

| Host | When | What else it gets |
| --- | --- | --- |
| `tile.openstreetmap.org`, `*.tile.openstreetmap.org` (OpenStreetMap) | Every visit, for the background map | The map area and zoom level you're looking at |
| `mapservices.weather.noaa.gov` (NOAA) | Every visit, for active storms and the tropical outlook. Also for surge forecasts while a storm is active, and when you search for storms near a place | The coordinates of the place you search near, including your own location if you use it. Otherwise nothing else |
| `services9.arcgis.com` (Esri) | While a storm is active and the NHC forecast cone is on, as it is by default | Nothing else |
| `api.weather.gov` (NOAA) | While a storm is active and the NHC forecast cone is on, for watches and warnings | Nothing else |
| `cdn.star.nesdis.noaa.gov` (NOAA) | While a storm is active and the GOES satellite backdrop is on | Nothing else |
| `www.nhc.noaa.gov` (NOAA) | While the marine wind-warning outlook is on | Nothing else |
| `www.fema.gov` (FEMA) | When you open a named storm, for its disaster declarations | The storm's name and dates |
| `api.tidesandcurrents.noaa.gov` (NOAA) | When you load water levels for a storm | The tide stations and the dates of the storm |
| `mesonet.agron.iastate.edu` (Iowa State University) | When you open a radar image that isn't saved with the site | The time of the image and the map area |
| `pae-paha.pacioos.hawaii.edu` (PacIOOS) | While sea surface temperature is on | The map area and zoom level you're looking at |
| `tiles.arcgis.com` (Esri) | While population density or storm surge is on | The map area and zoom level you're looking at |
| `geocode.arcgis.com` (Esri) | When you look up an address for its evacuation zone | The address you type |
| `services.arcgis.com` (Esri) | When you look up an address or a map point for its evacuation zone | The coordinates of the address or point |
| `cesium.com`, `*.cesium.com` (Cesium) | When you open the 3D storm globe | Nothing else |

Links to other sites contact them only when you open one. A copy served through the Cloudflare Worker reads NHC's storm list, outlook and marine warnings through its own address.

`src/contacted-hosts.js` is the list. `npm run check:contacted-hosts` fails when a Content Security Policy allows a host that isn't on it, or when this table and the app disagree.

## Browser support

Support here is written as Baseline dates rather than browser versions. Chrome moved to a two-week release cadence on 2026-09-08, so a milestone number written into a README goes stale within the fortnight. A Baseline date never moves once it has been assigned.

The floor is 2025-01-27. Two platform features have no fallback in this app, and that date is the later of the two:

- Cascade layers, Baseline Widely available as of 2024-09-14. `src/styles.css` declares its layer order on the first line, so a browser that skips the at-rule drops the whole stylesheet.
- Popover, Baseline Newly available as of 2025-01-27. The settings menu is a popover, and several modules test `:popover-open`, which throws as an unknown selector instead of returning false.

Four more are used where they exist and worked around where they don't:

- Compression streams, Baseline Widely available as of 2025-11-09. Track data comes from `data/storms.json.gz`, and without it the app fetches the uncompressed JSON.
- JavaScript modules in workers, Baseline Widely available as of 2025-12-06. Track parsing moves off the main thread, and any worker error puts it back.
- Custom highlights, Baseline Newly available as of 2026-03-24. Search matches are painted with `CSS.highlights` and `::highlight()`, which colours the text that is already on the page instead of wrapping part of a result in a `<mark>`. Wrapping would split an option's accessible name into pieces at boundaries the reader's own typing decides. Without the API the list renders unhighlighted.
- JavaScript modules in service workers, Baseline Newly available as of 2026-01-13. `sw.js` carries no imports and no `import.meta`, so it registers with the module type first and retries as a classic script. `npm run test:offline-smoke:classic` runs the whole offline suite with the module registration refused.

`scripts/baseline-contract.mjs` is the one place those dates live. `npm run check:baseline` fails if this section drifts from it, if a feature with no fallback is claimed at a Baseline tier it has not reached, or if a browser version number turns up here. `npm run test:browser-matrix` then detects every one of these features in the Chromium, Firefox, and WebKit builds Playwright ships, and fails when an engine is missing one the app cannot work around.

## Data Export & Research

**Export filtered data as publication-ready CSV:**

HurricaneMap includes a one-click CSV export button (📄 icon in the header) that downloads your filtered dataset with:

- **Full documentation:** data dictionary, methodology notes, NOAA citation, attribution requirements
- **All landfall fields:** storm ID, name, year, month, day, hour, latitude, longitude, wind speed (kt/mph), pressure, Saffir-Simpson category, state
- **Timestamped filename:** `HurricaneMap-Export-YYYY-MM-DD.csv`
- **Proper CSV escaping:** handles commas, quotes, and newlines

Perfect for:
- Academic research papers (includes full HURDAT2 citation)
- Climate & seasonal analysis
- Geographic & statistical software (ArcGIS, R, Python, QGIS)
- Spreadsheet analysis (Excel, Google Sheets)

Every storm also has a page of its own under `storms/`, generated by `npm run generate:storm-pages`: a readable six-hourly track table, its U.S. landfalls, the HURDAT2 revision behind them, a copyable APA and BibTeX citation, and a link into the map at that storm. They carry no JavaScript, so the content is there for a crawler, a reader without scripts, and a screen reader that should not have to drive a map to read a track. `storms/` indexes all of them and the sitemap lists them, alongside a page per season under `seasons/`, per decade under `decades/` and per state under `states/`, each listing its storms and linked back from every storm it lists. There is a matching page per coastal city under `cities/`, from `npm run generate:city-pages`: how often a hurricane has passed within 50 km, the full chronological record those intervals were measured from, and a link into the map scoped to that city's state and years. Each storm page carries a 1200x630 social card of its own track, under `social/`, from `npm run generate:social-images`; that one needs Chromium, because Open Graph and Twitter both reject SVG. The cards are not byte-reproducible, so `social/manifest.json` records the hash of each card and of the drawing it came from, and the gate fails on a card that is stale, swapped or edited. `npm run test:storm-pages` rebuilds the pages in memory and fails if the result differs from what is checked in, is not byte-reproducible, if two city pages describe themselves the same way, or if two storm pages point at the same social card.

See [LICENSE.md](LICENSE.md#how-to-cite-hurricanemap) for citation formats. [`CITATION.cff`](CITATION.cff) carries the same metadata in Citation File Format, which is what GitHub reads for its "Cite this repository" button and what reference managers import. `npm run test:citation` fails if its version, licence or URLs drift from `package.json` and the changelog.

Every analytical panel and the About surface includes a collapsed **Cite this release** control with copy-ready APA and BibTeX text. Both formats carry the HURDAT2 revision date, Atlantic and Eastern Pacific source SHA-256 values, HurricaneMap version, access date, and a release-pinned URL. The storm-panel Share view link carries the same `rel` pin alongside its filters, opened storm, comparison set, and advisory replay state.

Versioned JSON Schema 2020-12 contracts for build metadata, archive coverage, storms, landfalls, normalized impacts, saved-view exports, STAC documents, and the release checksum manifest are published under `schemas/`. `data/coverage.json` is generated by `npm run generate:coverage` from the canonical source artifacts, while `data/release-manifest.json` records every shipped data artifact’s byte count, SHA-256, source URL/date, generated timestamp, and schema version; it travels with the raw HURDAT2 files in the optional source bundle and is fetched transiently by the service worker only to verify the runtime subset. `npm run validate:schemas`, `npm run test:coverage`, and `npm run check:release-manifest` enforce these contracts; after an intentional data refresh, regenerate coverage and checksums with an explicit reproducible timestamp, for example:

```bash
npm run generate:coverage
node scripts/generate-release-manifest.mjs --generated-at 2026-08-08T00:00:00Z --source-commit "$(git rev-parse HEAD)"
```

QGIS GeoJSON export is checked against RFC 7946’s WGS 84 longitude/latitude order, geometry structure, coordinate bounds, and prohibition on alternate `crs` declarations.

The static [`data/stac/catalog.json`](data/stac/catalog.json) exposes HURDAT2 tracks/landfalls and archived NEXRAD frames as a standards-based [STAC 1.1.0](https://github.com/radiantearth/stac-spec) catalog. Its HURDAT2 and radar collection summaries repeat the canonical archive year, basin, count, and value-status facts from `data/coverage.json`. The application entry point advertises it with an `application/json` alternate link in `index.html`, and the same relative entry point is included in both the core and full releases. Collection and item links are relative apart from `self`, so the catalog works from a checked-out repository, a core release, or a full release without a server. Each asset records its source URL/date, public-domain license, release availability, byte count, and SHA-256; radar PNG assets are marked `full` while their spatially indexed metadata remains in `core`. Open it in [STAC Browser](https://browser.moregeo.it/external/sysadmindoc.github.io/HurricaneMap/data/stac/catalog.json) to read it without a client, which the About dialog links too. Every document's `self` link is its own published address, because that is what a viewer resolves the rest of the tree from; every other link stays relative, so the catalog still navigates from a checked-out repository or an unpacked release with no server. Run `npm run check:stac` to validate navigation, geometry, manifest coverage, and asset checksums; regenerate coverage with `npm run generate:coverage`, then regenerate the deterministic files with `npm run generate:stac` before regenerating the release manifest.

Every research export (publication CSV, statistical Markdown report, QGIS GeoJSON, SVG track, and storm CSV/GeoJSON/KML exports) carries a schema-versioned provenance block or citation metadata. It records the app version, export time, data-release timestamp, release-manifest SHA-256, source commit, the relevant artifact byte counts/hashes/source URLs/dates, the compact archive-coverage catalog and dataset status/count facts, and the export methodology, with copy-ready APA and BibTeX text. It contains no saved views, preparedness state, addresses, or local filesystem paths. Run `npm run check:export-provenance` to verify the embedded release identity and coverage summary against the checked-in manifest/data, `npm run test:export-provenance` for provenance, and `npm run test:citation` for citation parity.

### Notebook analysis

The starter notebook uses Python 3.12 or newer with a pinned pandas, NumPy, Matplotlib, Pillow, and Jupyter Notebook environment. NumPy 2.5.1 refuses to install below 3.12, so 3.11 cannot satisfy the pins. The server packages under Jupyter Notebook (`jupyter-server`, `jupyterlab`, `nbconvert` and `tornado`) have minimum versions instead, each set at the release that fixed its known security flaws. From the repository root, install everything with one command:

```bash
python -m pip install -r requirements-notebooks.txt
```

Then run `python -m notebook notebooks/analysis-starter.ipynb`. The setup cell emits the same APA and BibTeX release citation as the browser and exports. The release gate can execute the same notebook twice without network access, using disposable output directories, and verify the storm, landfall and hurricane-strength counts against `data/metadata.json`, along with the release provenance:

```bash
npm run test:notebook
```

Pillow is included because the repository's radar-transparency, placeholder-branding, and radar preprocessing tools import `PIL`; keeping it in the same pinned environment avoids a separate undocumented setup path. ipykernel is included because nbclient needs a registered `python3` kernelspec to execute anything.

If those packages are absent the gate fails and names them, because a check that did not run is not a check that passed. To record a deliberate skip instead, set `HURRICANEMAP_NOTEBOOK=skip`: the gate then says the notebook did not run, still verifies the data contract and provenance, and `npm run build` reports it as SKIPPED rather than counting it among the passes.

## Project layout

```
HurricaneMap/
├── index.html              # entry — map shell
├── manifest.webmanifest    # English PWA manifest (stable id/scope)
├── manifest.es.webmanifest # Spanish PWA labels/shortcuts
├── manifest.ht.webmanifest # Haitian Creole PWA labels/shortcuts
├── src/
│   ├── main.js             # app boot, canonical filters/hash, data/map orchestration
│   ├── filter-controller.js # filter-control DOM wiring and state-option population
│   ├── shell-ui.js         # injected top-level control and export wiring
│   ├── about-ui.js         # provenance, archive-coverage and contacted-host About rendering
│   ├── contacted-hosts.js  # every other host the app can contact, for About and the README
│   ├── compare-rows.js     # typed comparison metrics shared by panel and CSV
│   ├── data.js             # JSON loaders + index helpers
│   ├── citation.js         # release citation and data-pin authority
│   ├── citation-ui.js      # shared APA/BibTeX panel controls
│   ├── map.js              # Leaflet map, markers, tracks
│   ├── panel.js            # storm data composition + Wikipedia/YouTube/NOAA links
│   ├── panel-controls.js   # rendered storm controls, replay, and panel exports
│   ├── animation.js        # spinning hurricane glyph + wind-field disk along the track
│   ├── radar.js            # NEXRAD overlay — local manifest first, IEM fallback
│   ├── stats.js            # state hotspot / decade / category breakdowns
│   ├── styles.css          # explicit cascade-layer entry point
│   └── styles-*.css        # tokens, base, shell, components, themes, accessibility
├── data/
│   ├── hurdat2-atlantic.txt    # optional source bundle: raw NOAA Atlantic best-track
│   ├── hurdat2-nepac.txt       # optional source bundle: raw NOAA Eastern Pacific best-track
│   ├── us-states.geojson       # US state and territory polygons (point-in-polygon attribution)
│   ├── land-mask.json          # North American coastline and islands (was the storm over water?)
│   ├── landfalls.json          # flat list, one entry per US landfall event
│   ├── storms.json             # full track + metadata for every US-landfalling storm
│   ├── nearby-passes.json      # tracks near the US of storms that never made landfall there
│   ├── places.json             # ZIP code and town centers for the nearby search box (Census Gazetteer)
│   ├── coastal-counties.json   # county outlines near landfalls and every county's population center, for the county pages
│   ├── provisional-season.json # this season's storms from NHC's advisories and final reports, not in any total
│   ├── stats.json              # pre-computed stats: by state, decade, category, cold spots
│   ├── metadata.json           # generated source provenance, coverage, and output metadata
│   ├── coverage.json           # per-dataset archive ranges, counts, statuses, and distribution
│   ├── distribution.json       # canonical profile, payload, capability, and radar contract
│   ├── stac/                    # static STAC catalog, collections, and per-frame items
│   └── radar/                  # archived NEXRAD composites (~512 MB, 1700+ frames)
│       ├── manifest.json           # storm_id → {landfalls, frames}
│       ├── Katrina-2005/           # one folder per storm
│       │   ├── t_200508241800.png
│       │   ├── t_200508250000.png
│       │   └── ...
│       └── ...
├── schemas/                # published JSON Schema 2020-12 data contracts
├── .githooks/pre-push      # runs the gates and the accessibility snapshots before a push
├── scripts/
│   ├── refresh-hurdat2.mjs   # NOAA HURDAT2 detector/downloader for local refreshes
│   ├── preprocess_hurdat2.py   # HURDAT2 parser + landfall attribution + stats roll-up
│   ├── build_aoml_landfalls.py # AOML HTML ground-truth parser + landfall validation
│   ├── test_aoml_landfalls.py  # Offline parser, metric, and C-marker contract tests
│   ├── scrape_impacts.py       # Wikipedia impact scraper + normalized fatality/damage fields
│   ├── scrape_radar.py         # IEM NEXRAD scraper — populates data/radar/
│   ├── add_radar_transparency.py # adds a tRNS chunk to scraped radar PNGs
│   ├── build_rainfall.py       # WPC storm-total rainfall → data/rainfall.json
│   ├── build_storm_events.py   # NOAA NCEI Storm Events → data/storm-events.json
│   └── build_tide_stations.py  # NOAA CO-OPS tide gauges → data/tide-stations.json
└── examplemap.png          # design reference
```

### Module ownership

`main.js` is the only owner of canonical filters, shared-hash state, visible-landfall state, and map redraw orchestration. `filter-controller.js` owns filter-control DOM wiring and state-option population; `shell-ui.js` owns top-level DOM actions through injected loaders and callbacks; neither calculates metrics. `about-ui.js` owns provenance, archive-coverage and contacted-host rendering, while `compare-rows.js` owns the typed comparison metric contract consumed by both the panel and CSV serializer. `panel.js` owns storm markup/data composition, while `panel-controls.js` owns listeners for controls created by that markup, including replay, playback, and panel exports. `citation.js` owns the release citation and permalink identity; `citation-ui.js` mounts its shared controls. `export.js`, `report.js`, `qgis.js`, and `svg-export.js` remain the format-specific serialization owners. New work should extend the existing owner or add a focused boundary rather than duplicating filter state or metric calculations.

## How landfalls are detected

HURDAT2 marks a `L` record-identifier on track points where the cyclone center crosses a coastline. We use this **as the primary signal** for every landfall. The Census state outlines leave out the Florida Keys and the Dry Tortugas, so `L` records there are placed with Monroe County's outline from `data/coastal-counties.json`.

For storms without an `L` marker, most commonly EPac/CPac storms hitting Hawaii (the marker convention is "continental U.S. only") and the storms of 1976-1982 (which HURDAT2 leaves unmarked), we fall back to **inferred landfall detection**:

1. For each consecutive pair of 6-hourly track points, classify each as *inside-a-state* via point-in-polygon against the U.S. Census Bureau state boundaries.
2. Whenever the track transitions from offshore → onshore while at TS+ intensity, that's a landfall.
3. If both endpoints are offshore but the great-circle segment crosses land (which happens with small islands like Kauai), sample 10 mid-segment positions and place the inferred landfall at the first one inside a state polygon.
4. The place and time are interpolated along the segment. A storm that is weaker at the next fix keeps its last wind and pressure over water, because it lost that strength ashore. One that is stronger gets values interpolated to the crossing.
5. EPac-basin inferred landfalls are restricted to coastal Pacific states (HI, CA, OR, WA, AK). Otherwise EPac storms tracking up through Mexico produce spurious "landfalls" in landlocked Arizona / New Mexico.
6. HURDAT2 `C` records mean closest approach without a subsequent landfall; the record and its adjacent track segments are excluded from inferred promotion.

Inferred landfalls are flagged with an `inferred` tag in the storm panel so you can tell them apart from official `L`-marker landfalls.

The build also reads AOML's [detailed table of continental U.S. landfalls](https://web.archive.org/web/20261006170214/https://www.aoml.noaa.gov/hrd/hurdat/UShurrs_detailed.html) and scores the atlas against every hurricane in it that has a position, 1851 through 2024. The atlas matches all 358 reference landfalls, and 358 of its own 369 have a match there (97.0%). A match means the same storm, within 125 km and 12 hours. Three rows of the table carry a storm number or a date that HURDAT2 does not (Idalia 2023 is numbered as Harold, Nicholas 2021 is dated fifteen days late, and the 1947 Fort Lauderdale hurricane a day early). The build pairs each with the HURDAT2 landfall at the same position, hour and minute, and `data/aoml-landfalls.json` keeps what AOML printed. Erin 1995 has a second row for its strongest winds before landfall, which is not scored as a landfall of its own. Any reference row without a match is listed there by storm id, date and category. The scores are also kept per decade, since an average across 174 years hides the weak spots.

That table skips 1976-1982, the same seven years HURDAT2 leaves unmarked, so the inferred landfalls get their own check. AOML's [list of all U.S. hurricanes](https://web.archive.org/web/20261014113457/https://www.aoml.noaa.gov/hrd/hurdat/All_U.S._Hurricanes.html) gives a category for each state, and all seven hurricane landfalls the atlas infers for those years agree with it. It infers none for 1978, 1981 or 1982, and AOML lists none. Six agree from the track alone. The seventh is Frederic in 1979, where the last wind over water (115 kt) reads one category too high, so the landfall is held to AOML's Category 3. AOML also rates David in South Carolina and Frederic in Mississippi. Both storms reached those states overland, which leaves no landfall to find.

The AOML links go to the Internet Archive because the originals stopped loading in November 2026.

## Saffir-Simpson at landfall

| Category | Sustained wind | Color |
| -------- | -------------- | ----- |
| TS / sub-hurricane | 34-63 kt | sapphire |
| Cat 1 | 64-82 kt | green |
| Cat 2 | 83-95 kt | yellow |
| Cat 3 (major) | 96-112 kt | peach |
| Cat 4 | 113-136 kt | pink |
| Cat 5 | 137+ kt | mauve |

A storm's **headline landfall category** is the highest category recorded at *any* of its U.S. landfalls, so a storm that peaks offshore and lands as a TS shows up as TS, not as its peak intensity.

## Known data quirks

- **HURDAT2 marks no continental-U.S. landfalls for 1976-1982.** The atlas works them out from the track. The hurricanes among them are checked against AOML. The tropical storms have no such reference, so one that only brushed the coast between two fixes could be missing.
- **U.S. hurricane landfall counts are likely complete from 1900.** Nobody cataloged Atlantic hurricanes systematically before 1878, and until about 1900 parts of the coast had too few people to report every one, see Vecchi et al. 2021. The timeline and the trend chart shade both spans.
- **Pre-1944** (no aircraft reconnaissance) and **pre-1972** (no full satellite coverage) intensities can run low, and storms that stayed at sea were missed, see Landsea & Franklin 2013.
- **Wind radii** (34/50/64 kt) only present from 2004 onward in HURDAT2; modern storms use them for 2D swaths, 3D wind cones, and the screening exposure metric. **Radius of maximum wind** only begins in 2021 and remains too sparse for historical comparison.
- **Hawaii 1959 Hurricane Dot, 1992 Iniki** etc. are inferred landfalls because HURDAT2's `L` marker convention doesn't apply outside continental U.S. The category comes from the 6-hourly fixes on either side of the coast, as described above.

## Data Sources, Licensing & Attribution

### Data build provenance

Every preprocessing run writes `data/metadata.json` alongside the generated landfall, storm, and stats files. It records the exact HURDAT2 source filenames, URLs, revision dates, SHA-256 values, source storm-year ranges, output hashes, generator/runtime, source commit, coverage counts, and lifecycle status for every bundled dataset. A status entry is `active`, `closed`, or `deprecated`, and closed/deprecated entries carry an end date plus a retirement citation. `npm run generate:coverage` turns that source metadata plus each bundled archive manifest into the canonical per-dataset coverage view, including measured availability and final/inferred/operational/stale/closed/unavailable value status. The About dialog and offline diagnostics surface these facts alongside the measured AOML check so users can confirm exactly which data bundle they are viewing. `data/hurdat2-sources.json` is the checked-in source lock and remains in the mandatory runtime; the two raw best-track files are available from Settings as a bounded, user-initiated source bundle.

The NOAA NCEI Billion-Dollar Weather and Climate Disasters product is a closed series: NOAA retired it on 2025-05-08 with no updates beyond calendar year 2024. For a 2025-or-later storm, the impacts panel therefore says **“No data, series ended 2024”** and links to the retirement notice; if the bundled file itself cannot load, it says the data is unavailable instead. `npm run validate:data` rejects any future NCEI row beyond the recorded end date.

Hand-maintained seasonal snapshots are time-bounded rather than silently treated as current. `data/outlook.json` records issue/validity windows for each NOAA and CSU entry plus the latest snapshot window; `data/enso.json` stores the same contract in `_meta`. Refresh both files when NOAA CPC or CSU publishes a new product, then run `npm run validate:data` before release. The validator accepts a snapshot through its inclusive `valid_until` date (the outlook through May 31 after its season) and emits an in-season warning after 45 days without treating that warning as a data value.

### Open Data License Clarity

**HurricaneMap is built on entirely open and public data.** All datasets carry clear, permissive licenses:

| Dataset | Source | License | Citation |
| --- | --- | --- | --- |
| **HURDAT2 Best-Track** | [NOAA National Hurricane Center](https://www.nhc.noaa.gov/data/) | Public Domain (U.S. Govt) | Landsea, C. W. & Franklin, 2013 |
| **Detailed U.S. Landfalls** | [AOML Hurricane Research Division](https://web.archive.org/web/20261006170214/https://www.aoml.noaa.gov/hrd/hurdat/UShurrs_detailed.html) | Public Domain (U.S. Govt) | AOML detailed impact/landfall table |
| **NEXRAD Radar Archive** | [Iowa State IEM](https://mesonet.agron.iastate.edu/) | Public Domain | Acknowledgment required |
| **Population Density (GPWv4)** | [SEDAC via NASA Earthdata](https://www.earthdata.nasa.gov/data/catalog?portal=sedac) | CC BY 4.0 | [See attribution](LICENSE.md#population-density) |
| **State Boundaries** | [U.S. Census Bureau TIGER](https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html) | Public Domain | Acknowledgment required |
| **Storm Impacts** | [Wikipedia](https://en.wikipedia.org/) | CC BY-SA 3.0 | [See details](LICENSE.md#storm-impacts-data) |
| **Map Tiles** | [OpenStreetMap](https://www.openstreetmap.org/) | ODbL | © OSM contributors |

### For Research & Publications

**When using HurricaneMap data in research, reports, or presentations,** please:

1. **Acknowledge NOAA/NHC** as the original data source for all hurricane/landfall data:
   > "Historical hurricane landfall data sourced from NOAA's National Hurricane Center HURDAT2 database (https://www.nhc.noaa.gov/data/)"

2. **See [LICENSE.md](LICENSE.md) for:**
   - Per-dataset attribution requirements (SEDAC, Wikipedia, OpenStreetMap, etc.)
   - The dataset citation and a BibTeX entry for this repository
   - Data accuracy & pre-satellite-era caveats
   - Landfall detection methodology

3. **Link to HurricaneMap GitHub:** https://github.com/SysAdminDoc/HurricaneMap

### Data Accuracy Notes

- **Pre-1900**: U.S. hurricane landfalls are likely missing, most of all before 1878
- **Pre-1944** (no aircraft) and **pre-1972** (no full satellite coverage): less certain intensities, and storms missed at sea
- **1976-1982**: HURDAT2 marks no continental U.S. landfalls, so these come from the track
- **Historical uncertainty:** Pre-1900 tracks have ±100+ km uncertainty; modern (post-1960) ±10-20 km
- **More details:** [Data Accuracy & Disclaimers in LICENSE.md](LICENSE.md#data-accuracy--disclaimers)

---

## Data sources & credits (Detailed table)

| What | Where |
| ---- | ----- |
| Atlantic best-track (HURDAT2) | https://www.nhc.noaa.gov/data/ |
| Eastern Pacific best-track (HURDAT2) | https://www.nhc.noaa.gov/data/ |
| Official forecast skill (2021-2025 OFCL vs post-season best track) | [NHC verification database](https://www.nhc.noaa.gov/verification/verify7.shtml). Regenerate `data/forecast-skill.json` with `node scripts/build-forecast-skill.mjs` |
| Archived NHC advisories (2008-2024 U.S.-landfalling Atlantic storms) | From 2015, the [NHC product archive](https://www.nhc.noaa.gov/archive/), one forecast/advisory product per advisory. Before 2015, the [NHC GIS forecast archive](https://www.nhc.noaa.gov/gis/archive_forecast.php), which carries the cone polygon NHC published with each advisory. Regenerate `data/advisories.json` with `node scripts/build-advisories.mjs` |
| Who these storms kill, 1963-2024 (linked, not bundled) | [Muller et al., *Continental United States direct Atlantic tropical cyclone fatalities: 1963-2024*, npj Natural Hazards 2026](https://doi.org/10.1038/s44304-026-00178-8). CC BY-NC-ND 4.0, so the atlas links it and carries none of its figures |
| Format spec | [Landsea, C. W., *Atlantic hurricane database uncertainty*, MWR 2013](https://doi.org/10.1175/MWR-D-12-00254.1) |
| Archived radar (NEXRAD composites) | [Iowa State IEM NEXRAD mosaic archive](https://mesonet.agron.iastate.edu/docs/nexrad_mosaic/), fetched live (CORS-enabled), no preprocessing |
| ZIP codes and towns for nearby search | [Census Bureau Gazetteer Files](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html), 2025 ZCTAs and places. Rebuild `data/places.json` with `py -3.12 scripts/build_places.py`. Searched on the device, never sent anywhere |
| County pages | Census Bureau [cartographic boundary files](https://www.census.gov/geographies/mapping-files/time-series/geo/carto-boundary-file.html) (2024, 1:500,000) and [2020 centers of population](https://www.census.gov/geographies/reference-files/time-series/geo/centers-population.html). Rebuild `data/coastal-counties.json` with `py -3.12 scripts/build_coastal_counties.py` |
| State boundaries | [PublicaMundi MappingAPI](https://github.com/PublicaMundi/MappingAPI) (US Census Bureau TIGER). Vieques, Culebra and the U.S. Virgin Islands come from the Census Bureau's [2025 cartographic boundary file](https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html) at 1:5,000,000. Rebuild with `py -3.12 scripts/build_state_islands.py` |
| Map tiles | [OpenStreetMap standard tiles](https://www.openstreetmap.org/), darkened by CSS in the dark theme |
| Map library | [Leaflet 1.9](https://leafletjs.com/) |

Tiles come straight from openstreetmap.org, so the project runs under the [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/). That policy is written for exactly this kind of traffic: a single low-volume site, no bulk downloading, no tile scraping, attribution kept visible in the map corner. If this atlas ever draws enough traffic to matter, the tiles move to a paid host or to a self-served extract rather than staying on the volunteer infrastructure. The basemap used to be CARTO's keyless Dark Matter service, which now stamps "API KEY REQUIRED" across every tile it serves while still answering HTTP 200.

## Refreshing the radar archive

Radar PNGs in `data/radar/` come from the [Iowa State IEM NEXRAD archive](https://mesonet.agron.iastate.edu/docs/nexrad_mosaic/). They're committed to the repo so the tool works offline, but you can re-scrape them at any time.

> **Size budget:** GitHub Pages hard-caps published sites at **1 GB** and the tracked tree is already ~520 MB (radar ~500 MB). `npm run build` fails above a 900 MB guard (`scripts/check-pages-size.mjs`), if you densify the radar archive past that, serve the frames from the Cloudflare worker CDN ([docs/CLOUDFLARE_CDN.md](docs/CLOUDFLARE_CDN.md)) instead of committing them.

```bash
# Default — every covered landfall + every in-coverage TS+ track point
# at HURDAT2's native 6-hourly cadence. ~330 MB on first run.
python scripts/scrape_radar.py

# Subset to hurricane-strength only (~195 MB)
python scripts/scrape_radar.py --hurricane-only

# Major hurricanes only (~68 MB)
python scripts/scrape_radar.py --major-only

# Just the landfall frames, no full track (~35 MB)
python scripts/scrape_radar.py --landfalls-only

# Densify to hourly cadence between HURDAT2 records (multi-GB — needs LFS)
python scripts/scrape_radar.py --cadence 60

# Resume / refill — existing files are skipped automatically
python scripts/scrape_radar.py
```

Scraper flags:

| Flag | Default | Effect |
| ---- | ------- | ------ |
| `--cadence MIN` | 360 (= 6h) | Densify track-point fetches to N-min interpolation between HURDAT2 records |
| `--hurricane-only` | off | Skip storms that landed at TS strength only |
| `--major-only` | off | Skip everything below Cat 3 at landfall |
| `--landfalls-only` | off | Skip the full-track expansion, fetch only landfall frames |
| `--start YYYY` / `--end YYYY` | none | Year-range filter |
| `--force` | off | Re-download even if file exists locally |
| `--concurrency N` | 8 | Parallel HTTP fetches |
| `--dry-run` | off | Print task count + estimated MB without downloading |

IEM limits request bursts with HTTP 429. The scraper pauses every worker when one is limited, for as long as the `Retry-After` header asks and never less than two seconds, doubling the wait on each retry, and retries server errors and dropped connections the same way. Only a 404 counts as a missing frame. If the retries run out, it saves the manifest for the frames it did download and exits with status 1, naming the status it kept getting. Rerun it later, or with a lower `--concurrency`.

## Manual HURDAT2 Refresh

Check for NOAA HURDAT2 updates locally, then apply and rebuild when a newer source file is available:

```bash
# Check current NOAA filenames and whether local files differ.
node scripts/refresh-hurdat2.mjs --dry-run

# Apply detected updates when changes are available.
node scripts/refresh-hurdat2.mjs --apply

# Find the latest filenames at https://www.nhc.noaa.gov/data/hurdat/
# Manual fallback, with the files the atlas uses now:
curl -sSL -o data/hurdat2-atlantic.txt \
  "https://www.nhc.noaa.gov/data/hurdat/hurdat2-1851-2025-092326.txt"
curl -sSL -o data/hurdat2-nepac.txt \
  "https://www.nhc.noaa.gov/data/hurdat/hurdat2-nepac-1949-2025-092926.txt"

python scripts/preprocess_hurdat2.py --generated-at 2026-08-02T00:00:00Z
```

The preprocessor refreshes `data/landfalls.json`, `data/storms.json`, `data/stats.json`, and `data/metadata.json`. `data/enso.json` is derived, not typed: `python scripts/build_enso.py` takes each year's ONI anomaly for its ASO season, August through October, from the checked-in CPC table at `data/oni.ascii.txt`, and names the phase by NOAA's thresholds of +0.5 and -0.5. To refresh it, replace that table from `cpc.ncep.noaa.gov/data/indices/oni.ascii.txt` and re-run the script with `--issued` set to the retrieval date. `npm run check:enso` fails if the two ever disagree. AOML's two landfall tables refuse scripted downloads, so when AOML revises them, open [UShurrs_detailed.html](https://www.aoml.noaa.gov/hrd/hurdat/UShurrs_detailed.html) and [All_U.S._Hurricanes.html](https://www.aoml.noaa.gov/hrd/hurdat/All_U.S._Hurricanes.html) in a browser, save each as HTML only into one folder, and run `python scripts/build_aoml_landfalls.py --source-dir <folder> --generated-at <ISO>`. It knows each page by its title, stops with the page's name if one is missing or isn't the right page, copies both into `data/`, and records each file's SHA-256 and the day it was saved. Impact rows can be refreshed with `python scripts/scrape_impacts.py`; use `python scripts/scrape_impacts.py --normalize-existing` after source-format fixes that should be applied to the existing `data/impacts.json` without a network scrape. `data/provisional-season.json` holds the season HURDAT2 doesn't have yet. After a U.S. landfall, or when NHC posts a final report, add the storm to `scripts/build-provisional-season.mjs` with a link to the product it came from and run `node scripts/build-provisional-season.mjs`. Then run `npm test`, bump the version, update `CHANGELOG.md`, commit, and create a release.

## License & Attribution

- **Software:** MIT, see [LICENSE](LICENSE)
- **Data Sources:** See [LICENSE.md](LICENSE.md) for detailed attribution
- **Vendored code and fonts:** See [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)

This project aggregates data from multiple sources:
- **HURDAT2 Best-Track Database**: NOAA National Hurricane Center (public domain)
- **SLOSH Storm Surge Zones**: NOAA NHC (public domain)
- **NEXRAD Archived Radar**: NOAA / Iowa Environmental Mesonet (public domain)
- **Population Density**: SEDAC GPWv4, Columbia University (CC BY 4.0)
- **Storm Impacts**: Wikipedia (CC BY-SA 3.0)

**When using HurricaneMap in research or publications:** Cite NOAA/NHC as the original data source. See [LICENSE.md](LICENSE.md) for full citation formats and per-dataset attribution requirements.
