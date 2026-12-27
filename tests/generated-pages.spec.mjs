// The storm, city, county, state, season, decade and methods pages are plain
// HTML written by the build. They share one small stylesheet with its own
// light and dark palette, so the app's accessibility suite never saw them.
// This opens one page of each kind in both schemes, at a phone width and a
// desktop width, and runs axe with the WCAG 2.2 AA rules.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// Playwright 1.66's setViewportSize returns before the page lays out at the new
// size: innerWidth already reads the new width while vw lengths and media
// queries still match the old one until the next frame. Measure only after it.
async function resize(page, size) {
  await page.setViewportSize(size);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mime = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.png', 'image/png'],
  ['.json', 'application/json; charset=utf-8'],
]);
const PAGES = [
  ['a storm page', 'storms/hugo-1989/'],
  ['the storm index', 'storms/'],
  ['a city page', 'cities/miami-fl/'],
  ['a county page', 'counties/monroe-county-fl/'],
  ['a Puerto Rico municipio page', 'counties/san-juan-municipio-pr/'],
  ['an inland county page', 'counties/eddy-county-nm/'],
  ['the county index', 'counties/'],
  ['a state page', 'states/florida/'],
  ['a season page', 'seasons/2017/'],
  ['the season index', 'seasons/'],
  ['a decade page', 'decades/2010s/'],
  ['the methods page', 'methods/'],
];
const SCHEMES = ['light', 'dark'];
const VIEWPORTS = [{ width: 390, height: 844 }, { width: 1366, height: 900 }];
let server;
let baseUrl;

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(requestUrl.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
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

for (const [label, route] of PAGES) {
  test(`${label} passes WCAG 2.2 AA in light and dark, at 390 and 1366 px`, async ({ page }) => {
    // The county index lists over 2,000 counties, and four axe passes over it
    // take most of the default 30 seconds on an idle machine.
    test.slow(route === 'counties/');
    for (const colorScheme of SCHEMES) {
      for (const viewport of VIEWPORTS) {
        await page.emulateMedia({ colorScheme });
        await resize(page, viewport);
        await page.goto(`${baseUrl}/${route}`);
        const results = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze();
        const failures = results.violations.map(violation => (
          `${violation.id} (${violation.nodes.length}): ${violation.nodes[0]?.target?.join(',') || 'unknown'}`
        ));
        expect(failures, `${route} in ${colorScheme} at ${viewport.width} px`).toEqual([]);
      }
    }
  });
}

test('a table that scrolls sideways on a phone can be reached and has a name', async ({ page }) => {
  await resize(page, VIEWPORTS[0]);
  await page.goto(`${baseUrl}/storms/hugo-1989/`);
  const regions = page.locator('.table-scroll');
  const count = await regions.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    const region = regions.nth(index);
    const caption = (await region.locator('caption').innerText()).replace(/\s+/g, ' ').trim();
    await expect(region).toHaveAttribute('tabindex', '0');
    await expect(region).toHaveAttribute('role', 'region');
    await expect(region).toHaveAttribute('aria-label', caption);
  }
  const track = regions.last();
  expect(await track.evaluate(node => node.scrollWidth > node.clientWidth), 'the track table overflows at 390 px').toBe(true);
  await track.focus();
  await expect(track).toBeFocused();
});
