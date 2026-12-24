// The timeline ribbon's drag-to-filter selection.
//
// src/timeline.js turns a pointer position into a year range, and that
// arithmetic is the whole filter: get it wrong at either end and the atlas
// silently shows the wrong century. Nothing tested it directly, because the
// smoke suite drives the map rather than the axis.
//
// The DOM here is built by hand rather than parsed. The module sets innerHTML
// and then asks for elements by id, so querySelector hands back one stub per
// selector and keeps handing back the same one, which is all the module needs
// and all the test needs to drive it.
import assert from 'node:assert/strict';

class FakeNode {}

function makeElement(tag = 'div') {
  const listeners = new Map();
  const bySelector = new Map();
  const element = Object.assign(new FakeNode(), {
    tag,
    id: '',
    title: '',
    className: '',
    innerHTML: '',
    textContent: '',
    hidden: false,
    style: {},
    dataset: {},
    attributes: {},
    children: [],
    classList: {
      names: new Set(),
      add(name) { this.names.add(name); },
      remove(name) { this.names.delete(name); },
      toggle(name, force) { if (force === undefined) { this.names.has(name) ? this.names.delete(name) : this.names.add(name); } else if (force) this.names.add(name); else this.names.delete(name); },
      contains(name) { return this.names.has(name); },
    },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    removeAttribute(name) { delete this.attributes[name]; },
    appendChild(child) { this.children.push(child); return child; },
    append(...nodes) { this.children.push(...nodes); },
    remove() {},
    contains: () => true,
    closest: () => null,
    // One stub per selector, remembered, so the module and the test are
    // looking at the same element.
    querySelector(selector) {
      if (!bySelector.has(selector)) bySelector.set(selector, makeElement(selector));
      return bySelector.get(selector);
    },
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20 }),
    setPointerCapture() {},
    releasePointerCapture() {},
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    removeEventListener() {},
    focus() {},
    // Drive a handler the way a browser would.
    fire(type, event = {}) {
      const dispatched = {
        button: 0,
        isPrimary: true,
        pointerId: 1,
        target: element,
        preventDefault() {},
        ...event,
      };
      for (const handler of listeners.get(type) || []) handler(dispatched);
    },
    handlerCount(type) { return (listeners.get(type) || []).length; },
  });
  return element;
}

globalThis.Element = FakeNode;
globalThis.document = {
  documentElement: { lang: 'en' },
  body: Object.assign(makeElement('body'), { contains: () => true }),
  createElement: tag => makeElement(tag),
  getElementById: id => makeElement(id),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() { return true; },
};

const { mountTimeline, RECORD_ERAS, undercountBands } = await import('../src/timeline.js');
const { renderClimateTrendsChart } = await import('../src/stats.js');
const { setLocale } = await import('../src/i18n.js');

function mount({ yearMin = 1851, yearMax = 2025 } = {}) {
  const changes = [];
  mountTimeline([], { yearMin, yearMax, onYearRangeChange: range => changes.push(range) });
  const host = document.body.children.at(-1);
  return { changes, host, axis: host.querySelector('#timeline-axis') };
}

// A drag across the whole axis selects the whole range. The axis is 100 px
// wide here, so a pixel is not quite two years and every assertion below is
// about which year a position rounds to.
{
  const { changes, axis } = mount({ yearMin: 1900, yearMax: 2000 });
  axis.fire('pointerdown', { clientX: 0 });
  axis.fire('pointermove', { clientX: 100 });
  axis.fire('pointerup', { clientX: 100 });
  assert.deepEqual(
    changes.at(-1),
    { yearMin: 1900, yearMax: 2000 },
    'dragging the full width selects the full range',
  );
}

// Both ends, exactly. The left edge is the first year and the right edge is the
// last, with no off-by-one from the rounding in between.
{
  const { changes, axis } = mount({ yearMin: 1900, yearMax: 2000 });
  axis.fire('pointerdown', { clientX: 0 });
  axis.fire('pointermove', { clientX: 50 });
  axis.fire('pointerup', { clientX: 50 });
  assert.deepEqual(changes.at(-1), { yearMin: 1900, yearMax: 1950 }, 'half the axis is half the range');

  axis.fire('pointerdown', { clientX: 25 });
  axis.fire('pointermove', { clientX: 75 });
  axis.fire('pointerup', { clientX: 75 });
  assert.deepEqual(changes.at(-1), { yearMin: 1925, yearMax: 1975 }, 'a middle drag maps to the middle years');
}

// Dragging right to left is the same selection. The handler sorts the ends, and
// without that a backwards drag asks the atlas for a range with min above max.
{
  const { changes, axis } = mount({ yearMin: 1900, yearMax: 2000 });
  axis.fire('pointerdown', { clientX: 80 });
  axis.fire('pointermove', { clientX: 20 });
  axis.fire('pointerup', { clientX: 20 });
  assert.deepEqual(changes.at(-1), { yearMin: 1920, yearMax: 1980 }, 'a backwards drag still yields min then max');
}

// A pointer that never moved is a click on one year, not a drag of zero width.
// The 6 px threshold is what tells them apart.
{
  const { changes, axis } = mount({ yearMin: 1900, yearMax: 2000 });
  axis.fire('pointerdown', { clientX: 40 });
  axis.fire('pointermove', { clientX: 43 });
  axis.fire('pointerup', { clientX: 43 });
  // The year is the one under the pointer when it was released, not where it
  // went down. At the real axis width that is a fraction of a year apart.
  assert.deepEqual(changes.at(-1), { yearMin: 1943, yearMax: 1943 }, 'a jitter under the threshold is a single year');

  axis.fire('pointerdown', { clientX: 40 });
  axis.fire('pointerup', { clientX: 40 });
  assert.deepEqual(changes.at(-1), { yearMin: 1940, yearMax: 1940 }, 'and a click with no move at all is too');
}

// A position lands on the nearest year, not the one before it. Over the real
// 1851 to 2025 span a pixel is 1.74 years, so a pointer one pixel in is at
// 1852.74: the year it belongs to is 1853. Truncating would report 1852 and
// every selection would sit a year early.
{
  const { changes, axis } = mount({ yearMin: 1851, yearMax: 2025 });
  axis.fire('pointerdown', { clientX: 1 });
  axis.fire('pointermove', { clientX: 99 });
  axis.fire('pointerup', { clientX: 99 });
  assert.deepEqual(
    changes.at(-1),
    { yearMin: 1853, yearMax: 2023 },
    'a position between two years takes the nearer one',
  );
}

// Positions outside the axis clamp to its ends rather than running off into
// years the dataset does not have.
{
  const { changes, axis } = mount({ yearMin: 1900, yearMax: 2000 });
  axis.fire('pointerdown', { clientX: -400 });
  axis.fire('pointermove', { clientX: 900 });
  axis.fire('pointerup', { clientX: 900 });
  assert.deepEqual(changes.at(-1), { yearMin: 1900, yearMax: 2000 }, 'a drag past both edges clamps to the range');
}

// A secondary button, or a non-primary pointer, is not a selection. Without
// this the second finger of a pinch redraws the filter.
{
  const { changes, axis } = mount({ yearMin: 1900, yearMax: 2000 });
  axis.fire('pointerdown', { clientX: 10, button: 2 });
  axis.fire('pointerup', { clientX: 90 });
  assert.equal(changes.length, 0, 'a right-click must not select anything');

  axis.fire('pointerdown', { clientX: 10, isPrimary: false });
  axis.fire('pointerup', { clientX: 90 });
  assert.equal(changes.length, 0, 'a non-primary pointer must not select anything');
}

// The selection the module draws has to agree with the range it reports, or
// the ribbon shows one span and the map filters by another.
{
  const { changes, axis } = mount({ yearMin: 1900, yearMax: 2000 });
  axis.fire('pointerdown', { clientX: 20 });
  axis.fire('pointermove', { clientX: 60 });
  axis.fire('pointerup', { clientX: 60 });
  const { yearMin, yearMax } = changes.at(-1);
  assert.deepEqual({ yearMin, yearMax }, { yearMin: 1920, yearMax: 1960 });
  assert.equal(
    axis.getAttribute('aria-valuetext'),
    '1920 to 1960',
    'the slider must announce the same span it reported',
  );
  const selection = axis.querySelector('.tl-selection');
  // 101 years, 101 equal slots: the outline runs from the left edge of the first
  // bar to the right edge of the last one, so it holds 41 of them.
  assert.equal(Number.parseFloat(selection.style.left).toFixed(3), ((20 / 101) * 100).toFixed(3), 'the drawn selection starts where the range does');
  assert.equal(Number.parseFloat(selection.style.width).toFixed(3), ((41 / 101) * 100).toFixed(3), 'and holds every bar of the range');

  // The last year alone. Its outline used to start at 100%, out of sight.
  axis.fire('pointerdown', { clientX: 100 });
  axis.fire('pointerup', { clientX: 100 });
  assert.deepEqual(changes.at(-1), { yearMin: 2000, yearMax: 2000 });
  const right = Number.parseFloat(selection.style.left) + Number.parseFloat(selection.style.width);
  assert.ok(Number.parseFloat(selection.style.left) < 99.5 && Math.abs(right - 100) < 1e-6, 'the last year is outlined inside the axis');
}

// The shaded years. Each band has to cover whole bars, from the left edge of its
// first year to the right edge of its last, and the two have to meet at 1878.
assert.deepEqual(RECORD_ERAS, { tracked: 1878, coast: 1900, aircraft: 1944, satellites: 1972 });
{
  const { axis } = mount();
  const slots = 2025 - 1851 + 1;
  const bands = axis.children
    .filter(child => /\btl-era\b/.test(child.className))
    .map(child => [
      child.className,
      Number.parseFloat(child.style.left) / 100 * slots,
      (Number.parseFloat(child.style.left) + Number.parseFloat(child.style.width)) / 100 * slots,
    ].map(value => (typeof value === 'number' ? Math.round(value * 1e6) / 1e6 : value)));
  assert.deepEqual(bands, [
    ['tl-era tl-era-early', 0, 1878 - 1851],
    ['tl-era tl-era-late', 1878 - 1851, 1900 - 1851],
  ], 'the bands must end on the left edges of the 1878 and 1900 bars');
  assert.ok(axis.children.findIndex(child => child.className.includes('tl-bar')) > 1, 'the bands go behind the bars');

  // A range that starts inside a band shades what is left of it, and one that
  // starts later shades nothing.
  assert.deepEqual(undercountBands(1890, 2025).map(({ id, start, end }) => [id, start, end]), [['late', 1890, 1900]]);
  assert.deepEqual(undercountBands(1900, 2025), []);
}

// The trend chart shades the same years on its own scale: 1851 at x 50, 2025 at
// x 780.
{
  const rolling = Array.from({ length: 2025 - 1851 + 1 }, (_, index) => (
    { year: 1851 + index, rolling_avg_landfalls: 4, rolling_avg_ace: 50, rolling_avg_speed: 20 }));
  const host = makeElement();
  renderClimateTrendsChart(host, { rolling, trends: { landfalls_slope: 0, ace_slope: 0, speed_slope: 0 } });
  const yearAt = x => 1851 + (Number(x) - 50) / 730 * (2025 - 1851);
  const rects = [...host.innerHTML.matchAll(/<rect fill="url\(#ct-era-(early|late)\)" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)]
    .map(([, id, x, width]) => [id, Math.round(yearAt(x) * 1e6) / 1e6, Math.round(yearAt(Number(x) + Number(width)) * 1e6) / 1e6]);
  assert.deepEqual(rects, [['early', 1851, 1878], ['late', 1878, 1900]], 'the trend chart must shade the same years');
  // Lines at two spacings rather than two colors, and the name of each band.
  const spacing = id => Number(new RegExp(`<pattern id="ct-era-${id}" width="(\\d+)"`).exec(host.innerHTML)?.[1]);
  assert.ok(spacing('late') >= 2 * spacing('early'), 'the older band must be hatched visibly closer');
  for (const { label } of undercountBands(1851, 2025)) assert.ok(host.innerHTML.includes(`>${label}</text>`), `the chart must name "${label}"`);
}

// What a screen reader gets: when counts are complete, and when strengths are
// not, in every language. The About list says the same with its years typed in.
for (const locale of ['en', 'es', 'ht']) {
  await setLocale(locale);
  const { host } = mount();
  const why = /id="timeline-sparse-why">([^<]+)</.exec(host.innerHTML)[1];
  assert.match(host.innerHTML, /id="timeline-axis"[^>]*aria-describedby="timeline-sparse-why"/);
  const { default: strings } = await import(`../src/locales/${locale}.js`);
  for (const text of [why, strings['about.gapObservations']]) {
    for (const year of [RECORD_ERAS.coast, RECORD_ERAS.aircraft, RECORD_ERAS.satellites]) {
      assert.ok(text.includes(String(year)), `${locale}: "${text}" must name ${year}`);
    }
  }
  assert.doesNotMatch(why, /\{\d\}/, `${locale}: every year must be filled in`);
  for (const { id, label } of undercountBands(1851, 2025)) {
    assert.ok(host.innerHTML.includes(`<i class="tl-era-${id}"></i><span>${label}</span>`), `${locale}: the key must name "${label}"`);
  }
}
await setLocale('en');

console.log(
  'timeline selection ok (both ends map exactly, a backwards drag sorts itself, a jitter under the threshold '
  + 'is one year, out-of-bounds clamps, secondary pointers are ignored, and the drawn span matches the '
  + 'reported one); the undercounted years are shaded and named in en, es and ht',
);
