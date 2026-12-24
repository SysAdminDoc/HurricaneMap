import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mime = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.geojson', 'application/geo+json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.woff2', 'font/woff2'],
]);

let server;
let baseUrl;

test.use({
  viewport: { width: 1440, height: 960 },
  serviceWorkers: 'block',
  reducedMotion: 'reduce',
});

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(requestUrl.pathname === '/' ? '/index.html' : requestUrl.pathname);
      const resolved = path.resolve(root, `.${pathname}`);
      if (!resolved.startsWith(root)) throw new Error('Forbidden');
      const info = await stat(resolved);
      if (!info.isFile()) throw new Error('Not found');
      response.writeHead(200, {
        'Content-Type': mime.get(path.extname(resolved).toLowerCase()) || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      createReadStream(resolved).pipe(response);
    } catch {
      response.writeHead(404);
      response.end('Not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
});

async function openDeterministicApp(page) {
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('hm-settings-v1', JSON.stringify({
      onboarded: true,
      theme: 'dark',
      palette: 'default',
      highContrast: false,
      reducedMotion: true,
      locale: 'en',
    }));
  });
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const loading = document.querySelector('#loading');
    return loading?.style.display === 'none' && /\d/.test(document.querySelector('#visible-count')?.textContent || '');
  }, null, { timeout: 20_000 });
  await page.waitForFunction(() => document.querySelector('.header-actions')?.dataset.scrollable !== undefined, null, { timeout: 5_000 });
  await page.addStyleTag({ content: `
    *, *::before, *::after {
      animation: none !important;
      caret-color: transparent !important;
      transition: none !important;
    }
    #map {
      background: #071426 !important;
    }
    #map > *,
    #active-storms-pill,
    #active-storm-badge,
    #active-feed-status,
    #nhc-outlook-status,
    #marine-warning-status,
    #glossary-feed-status,
    .optional-feed-status-host,
    .hm-toast,
    .header-tooltip {
      visibility: hidden !important;
    }
    .optional-feed-status-host {
      visibility: hidden !important;
      display: none !important;
    }
  ` });
  await page.evaluate(() => document.fonts.ready);
}

function deterministicMasks(page) {
  return [
    page.locator('.hm-toast'),
    page.locator('.header-tooltip'),
  ];
}

async function expectMatrixScreenshot(page, name) {
  await expect(page).toHaveScreenshot(name, {
    animations: 'disabled',
    mask: deterministicMasks(page),
    maskColor: '#071426',
    quality: 100,
    maxDiffPixelRatio: 0.001,
  });
}

async function setVisualTheme(page, theme, highContrast = false) {
  await page.evaluate(async ({ nextTheme, nextHighContrast }) => {
    const settings = await import('/src/settings.js');
    settings.setSetting('theme', nextTheme);
    settings.setSetting('highContrast', nextHighContrast);
  }, { nextTheme: theme, nextHighContrast: highContrast });
  await page.waitForFunction(({ nextTheme, nextHighContrast }) => (
    document.documentElement.dataset.theme === nextTheme &&
    document.documentElement.classList.contains('high-contrast') === nextHighContrast
  ), { nextTheme: theme, nextHighContrast: highContrast });
}

async function closeVisualPanels(page) {
  await page.evaluate(async () => {
    const panels = await import('/src/panels.js');
    panels.closeAllPanels();
    document.querySelector('#settings-menu')?.hidePopover();
  });
  await page.waitForFunction(() => (
    document.querySelector('#storm-panel')?.hidden !== false &&
    document.querySelector('#stats-panel')?.hidden !== false &&
    document.querySelector('#compare-panel')?.hidden !== false &&
    !document.querySelector('#settings-menu')?.matches(':popover-open')
  ));
}

async function openVisualStorm(page, stormId = 'AL122005') {
  await closeVisualPanels(page);
  await page.evaluate(async id => {
    const data = await import('/src/data.js');
    const panel = await import('/src/panel.js');
    await data.ensureStormsLoaded();
    const landfall = data.getLandfalls().find(item => item.storm_id === id);
    if (!landfall) throw new Error(`Visual storm ${id} not found`);
    await panel.showStorm(landfall);
  }, stormId);
  await page.waitForSelector('#storm-panel:not([hidden]) .storm-panel-layout', { timeout: 15_000 });
  await page.evaluate(() => {
    const panel = document.querySelector('#storm-panel');
    if (panel) panel.scrollTop = 0;
  });
}

async function openVisualStats(page) {
  await closeVisualPanels(page);
  await page.evaluate(async () => (await import('/src/stats.js')).toggleStats());
  await page.waitForSelector('#stats-panel:not([hidden]) .sob-current', { timeout: 15_000 });
}

async function openVisualCompare(page) {
  await closeVisualPanels(page);
  await page.evaluate(async () => {
    const data = await import('/src/data.js');
    const compare = await import('/src/compare.js');
    await data.ensureStormsLoaded();
    for (const id of ['AL122005', 'AL041992']) {
      const storm = data.getAllStorms().find(item => item.id === id);
      if (!storm) throw new Error(`Visual comparison storm ${id} not found`);
      if (!compare.isPinned(id)) await compare.togglePin(storm);
    }
    compare.openComparePanel();
  });
  await page.waitForSelector('#compare-panel:not([hidden]) .cp-card', { timeout: 15_000 });
}

/**
 * The map half of the comparison. These baselines cover the CONTROLS, not the
 * clip: openDeterministicApp hides `#map > *` so tile rendering cannot make a
 * baseline flap, which hides the panes with it. Where the divider landed is
 * measured in the smoke suite instead, against the map's own coordinate
 * conversion, which is a stronger check than a pixel diff for a number.
 */
async function setVisualCompareMode(page, mode, position = 40) {
  await page.check(`input[name="cp-map-mode"][value="${mode}"]`);
  await page.waitForSelector(`input[name="cp-map-mode"][value="${mode}"]:checked`, { timeout: 5_000 });
  // The slider is disabled while neither pane is clipped, which is the point:
  // a divider with nothing to divide should not be draggable.
  if (mode !== 'off') {
    await page.fill('#cp-divider', String(position));
    await page.dispatchEvent('#cp-divider', 'input');
  }
  await page.waitForFunction(expected => {
    const pane = [...document.querySelectorAll('.leaflet-pane')].find(node => node.className.includes('hm-compare-a'));
    if (!pane) return false;
    if (expected === 'off') return pane.style.clipPath === '' && pane.style.opacity === '';
    return expected === 'fade'
      ? pane.style.opacity !== '' && pane.style.clipPath === ''
      : pane.style.clipPath.includes('polygon');
  }, mode, { timeout: 5_000 });
  // The tracks are drawn into the panes, so the clip has to have been applied
  // before the shot rather than during it.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function openVisualSettings(page) {
  await closeVisualPanels(page);
  await page.evaluate(() => document.querySelector('#settings-menu')?.showPopover());
  await page.waitForSelector('#settings-menu:popover-open', { timeout: 5_000 });
}

async function openVisualReplay(page) {
  await openVisualStorm(page, 'AL142024');
  await page.check('#advisory-replay-enabled');
  await page.waitForSelector('#advisory-replay-meta', { state: 'visible', timeout: 15_000 });
  await page.waitForFunction(() => document.querySelector('path.advisory-forecast-line'), null, { timeout: 15_000 });
  await page.evaluate(() => {
    const panel = document.querySelector('#storm-panel');
    const header = document.querySelector('#panel-sticky-header');
    const target = document.querySelector('.advisory-replay-control');
    if (!panel || !header || !target) return;
    const targetTop = header.getBoundingClientRect().bottom + 8;
    panel.scrollTop += target.getBoundingClientRect().top - targetTop;
  });
}

async function openVisualPlayback(page) {
  await openVisualStorm(page);
  await page.click('#play-anim-btn');
  await page.waitForFunction(() => (
    document.body.classList.contains('track-playback-active') &&
    document.querySelector('.anim-controls:not([hidden])')
  ), null, { timeout: 10_000 });
  await page.locator('.anim-controls [data-act="toggle"]').click();
  await page.locator('.anim-controls .anim-scrubber').fill('420');
}

async function openVisualColorblindRadar(page) {
  await page.evaluate(async () => {
    const settings = await import('/src/settings.js');
    settings.setSetting('palette', 'colorblind');
  });
  await page.waitForFunction(() => document.body.classList.contains('palette-colorblind'));
  await closeVisualPanels(page);
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'hm-visual-radar-style';
    style.textContent = `
      #map .leaflet-overlay-pane,
      #map .leaflet-overlay-pane img.radar-overlay-img {
        visibility: visible !important;
      }
    `;
    document.head.append(style);
  });
  await page.evaluate(async () => {
    const data = await import('/src/data.js');
    const { getMap } = await import('/src/map.js');
    const { RadarOverlay } = await import('/src/radar.js');
    await data.ensureStormsLoaded();
    const storm = data.getAllStorms().find(item => item.id === 'AL122005');
    const overlay = new RadarOverlay(getMap());
    window.__hmVisualRadar = overlay;
    await overlay.show(storm, 0);
  });
  await page.waitForSelector('#radar-controls:not([hidden]) .radar-legend', { timeout: 15_000 });
  await page.waitForFunction(() => (
    document.querySelector('#radar-controls .radar-legend')?.dataset.palette === 'colorblind' &&
    window.__hmVisualRadar?.overlay?._url?.startsWith('data:image/png')
  ), null, { timeout: 30_000 });
}

async function closeVisualColorblindRadar(page) {
  await page.evaluate(async () => {
    window.__hmVisualRadar?.close();
    delete window.__hmVisualRadar;
    document.querySelector('#hm-visual-radar-style')?.remove();
    const settings = await import('/src/settings.js');
    settings.setSetting('palette', 'default');
  });
  await page.waitForFunction(() => !document.body.classList.contains('palette-colorblind'));
}

test('stable atlas shell and statistics panel match approved baselines', async ({ page }) => {
  await openDeterministicApp(page);
  await expect(page).toHaveScreenshot('desktop-shell.webp', {
    animations: 'disabled',
    quality: 100,
    maxDiffPixelRatio: 0.001,
  });

  await page.evaluate(async () => {
    const stats = await import('/src/stats.js');
    stats.toggleStats();
  });
  await page.waitForSelector('#stats-panel:not([hidden]) .sob-current', { timeout: 10_000 });
  await page.addStyleTag({ content: `
    #stats-panel {
      background: #08172a !important;
      backdrop-filter: none !important;
    }
  ` });
  await expect(page).toHaveScreenshot('desktop-statistics.webp', {
    animations: 'disabled',
    quality: 100,
    maxDiffPixelRatio: 0.001,
  });
});

test('critical desktop workflows remain pixel-stable across theme and panel states', async ({ page }) => {
  await openDeterministicApp(page);
  await expectMatrixScreenshot(page, 'matrix-desktop-shell-dark.webp');

  await openVisualStorm(page);
  await expectMatrixScreenshot(page, 'matrix-desktop-storm.webp');

  await openVisualColorblindRadar(page);
  await expectMatrixScreenshot(page, 'matrix-desktop-radar-colorblind.webp');
  await closeVisualColorblindRadar(page);

  await openVisualStats(page);
  await expectMatrixScreenshot(page, 'matrix-desktop-statistics.webp');

  await openVisualCompare(page);
  await expectMatrixScreenshot(page, 'matrix-desktop-compare.webp');

  await setVisualCompareMode(page, 'swipe', 40);
  await expectMatrixScreenshot(page, 'matrix-desktop-compare-split.webp');

  await setVisualCompareMode(page, 'fade', 65);
  await expectMatrixScreenshot(page, 'matrix-desktop-compare-crossfade.webp');

  await setVisualCompareMode(page, 'off');

  await openVisualSettings(page);
  await expectMatrixScreenshot(page, 'matrix-desktop-settings.webp');

  await openVisualReplay(page);
  await expectMatrixScreenshot(page, 'matrix-desktop-advisory-replay.webp');

  await openVisualPlayback(page);
  await expectMatrixScreenshot(page, 'matrix-desktop-track-playback.webp');

  await closeVisualPanels(page);
  await setVisualTheme(page, 'light');
  await expectMatrixScreenshot(page, 'matrix-desktop-shell-light.webp');

  await setVisualTheme(page, 'dark', true);
  await expectMatrixScreenshot(page, 'matrix-desktop-shell-high-contrast.webp');
});

test.describe('critical mobile workflows', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('remain pixel-stable in the compact shell', async ({ page }) => {
    await openDeterministicApp(page);
    await expectMatrixScreenshot(page, 'matrix-mobile-shell-dark.webp');

    await openVisualStorm(page);
    await expectMatrixScreenshot(page, 'matrix-mobile-storm.webp');

    await openVisualStats(page);
    await expectMatrixScreenshot(page, 'matrix-mobile-statistics.webp');

    await openVisualSettings(page);
    await expectMatrixScreenshot(page, 'matrix-mobile-settings.webp');

    // Below the shell's breakpoint the comparison splits top and bottom rather
    // than left and right: the same control over a map that is taller than it
    // is wide. This baseline covers the control at that width; the orientation
    // of the clip itself is measured in the smoke suite, because the harness
    // hides the map.
    await openVisualCompare(page);
    await setVisualCompareMode(page, 'swipe', 45);
    // check() scrolls the radio into view from wherever the panel happened to
    // be, so the shot landed at a different scroll from run to run. Pin the
    // control's fieldset to the top of the panel.
    await page.evaluate(() => new Promise(resolve => {
      document.querySelector('.cp-map-modes')?.closest('fieldset')?.scrollIntoView({ block: 'start' });
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    await expectMatrixScreenshot(page, 'matrix-mobile-compare-stacked.webp');
    await setVisualCompareMode(page, 'off');
  });

  // iOS 26 opens any Home Screen site as a web app, so this layout is reached
  // by people who never went through an install flow, and there is no browser
  // chrome behind the status bar or the home indicator. Nothing can give
  // env(safe-area-inset-*) a value from a test, which is why the stylesheets
  // read them through --safe-* variables; setting those is the same arithmetic
  // a notched phone performs. The numbers are an iPhone 15 Pro in portrait.
  test('hold their shape with the safe-area insets a notched phone applies', async ({ page }) => {
    await openDeterministicApp(page);
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--safe-top', '59px');
      document.documentElement.style.setProperty('--safe-bottom', '34px');
    });
    await expectMatrixScreenshot(page, 'matrix-mobile-standalone-insets.webp');
  });
});
