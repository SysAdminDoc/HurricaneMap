import {
  categoryLabel,
  ensureStormsLoaded,
  getLandfalls,
  getStorm,
  searchStorms,
} from './data.js';
import { fuzzyAugment } from './fuzzy.js';
import { escapeHtml, formatStormName } from './html-utils.js';
import { t } from './i18n.js';
import { clearSearchHighlights, highlightSearchMatches } from './search-highlight.js';
import { clearHistory, getHistory } from './search-history.js';
import { buildSparkline } from './sparkline.js';
import { findPlaces, loadPlaces } from './place-lookup.js';

const MAX_PLACE_ROWS = 3;
const ZIP_PATTERN = /^\d{5}(?:-\d{4})?$/;

export function initSearchController({ input, results, historyActions, onSelect, onPlace }) {
  if (!input || !results || typeof onSelect !== 'function') return () => {};
  let activeIndex = -1;
  // ZIP codes and towns typed here go to nearby search. The place list is
  // 1.5 MB, so it loads only once a query has no storm match or is a ZIP.
  let places = [];
  let lookup = 0;

  // The control that clears the recents lives outside the listbox on purpose:
  // a listbox owns options, and a button among them is neither an option a
  // reader can choose nor a child the role allows.
  const clearButton = historyActions?.querySelector('button') || null;
  const showHistoryActions = (visible) => {
    if (historyActions) historyActions.hidden = !visible;
  };

  const setOpen = (open) => {
    results.hidden = !open;
    if (!open) showHistoryActions(false);
    input.setAttribute('aria-expanded', String(open));
    if (!open) {
      clearSearchHighlights();
      activeIndex = -1;
      results.classList.remove('search-results--empty');
      input.removeAttribute('aria-activedescendant');
      results.querySelectorAll('[aria-selected="true"]')
        .forEach(element => element.setAttribute('aria-selected', 'false'));
    }
  };

  const getOptions = () => [...results.querySelectorAll('li[data-storm-id], li[data-place]')];

  const updateActiveOption = (nextIndex) => {
    const options = getOptions();
    if (!options.length) return;
    activeIndex = (nextIndex + options.length) % options.length;
    options.forEach((option, index) => {
      const active = index === activeIndex;
      option.classList.toggle('is-active', active);
      option.setAttribute('aria-selected', String(active));
      if (!option.id) option.id = `search-option-${option.dataset.stormId || 'place'}-${index}`;
      if (active) {
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const backfillSparklines = () => {
    ensureStormsLoaded().then(() => {
      for (const host of results.querySelectorAll('.search-result-spark-host')) {
        const storm = getStorm(host.dataset.stormId);
        if (storm?.track) {
          host.innerHTML = buildSparkline(storm.track, {
            title: `${storm.name || 'Storm'} ${storm.year || ''} wind profile`,
          });
        }
      }
    }).catch(() => { /* search remains usable without optional sparklines */ });
  };

  const wireResultClicks = () => {
    for (const option of getOptions()) {
      option.addEventListener('click', () => {
        if (option.hasAttribute('data-place')) {
          onPlace?.(places[Number(option.dataset.place)]);
          setOpen(false);
          input.value = '';
          return;
        }
        const landfalls = getLandfalls();
        const landfall = landfalls.find(item =>
          item.storm_id === option.dataset.stormId &&
          item.t === option.dataset.t &&
          String(item.lat) === option.dataset.lat
        ) || landfalls.find(item => item.storm_id === option.dataset.stormId);
        if (landfall) onSelect(landfall);
        setOpen(false);
        input.value = '';
      });
    }
  };

  const renderRow = (landfall) => {
    const stormId = escapeHtml(landfall.storm_id);
    return `<li data-storm-id="${stormId}" data-t="${escapeHtml(landfall.t)}" data-lat="${escapeHtml(landfall.lat)}" data-lon="${escapeHtml(landfall.lon)}" role="option" tabindex="-1">
      <span class="search-result-spark-host" data-storm-id="${stormId}" aria-hidden="true"></span>
      <span class="search-result-text"><strong>${escapeHtml(landfall.year)}</strong> ${escapeHtml(formatStormName(landfall.name))} <span class="search-result-meta">· ${escapeHtml(categoryLabel(landfall.category))} ${escapeHtml(landfall.state || '')}</span></span>
    </li>`;
  };

  const renderPlaceRow = (place, index) => `<li data-place="${index}" role="option" tabindex="-1">
      <span class="search-result-spark-host" aria-hidden="true">📍</span>
      <span class="search-result-text"><strong>${escapeHtml(t('search.nearPlace', place.label))}</strong> <span class="search-result-meta">· ${escapeHtml(t(ZIP_PATTERN.test(place.label) ? 'search.nearZipNote' : 'search.nearTownNote'))}</span></span>
    </li>`;

  const showMatches = (query, exact, fuzzy) => {
    results.classList.remove('search-results--empty');
    setOpen(true);
    showHistoryActions(false);
    results.innerHTML = exact.map(renderRow).join('') +
      places.map(renderPlaceRow).join('') +
      (fuzzy.length
        ? `<li class="search-section-label" aria-hidden="true">${t('search.suggest')}</li>${fuzzy.map(renderRow).join('')}`
        : '');
    highlightSearchMatches(results, query);
    updateActiveOption(0);
    backfillSparklines();
    wireResultClicks();
  };

  const showHistory = () => {
    const history = getHistory();
    if (!history.length) return false;
    results.classList.remove('search-results--empty');
    results.innerHTML = `<li class="search-section-label" aria-hidden="true">${t('search.recent')}</li>${history.map(renderRow).join('')}`;
    showHistoryActions(true);
    // Recents are not a match for anything the reader typed, so nothing is
    // highlighted; the previous query's ranges point at nodes that are gone.
    clearSearchHighlights();
    setOpen(true);
    backfillSparklines();
    wireResultClicks();
    return true;
  };

  const showEmpty = (query) => {
    showHistoryActions(false);
    results.classList.add('search-results--empty');
    results.innerHTML = `
      <li class="search-empty" role="status">
        <strong>${t('search.noMatch', escapeHtml(query.trim()))}</strong>
        <span>${t('search.help')}</span>
      </li>`;
    clearSearchHighlights();
    setOpen(true);
  };

  input.addEventListener('focus', () => { ensureStormsLoaded(); }, { once: true });
  input.addEventListener('focus', () => {
    if (!input.value.trim()) showHistory();
  });
  input.addEventListener('keydown', event => {
    if (results.hidden) return;
    const options = getOptions();
    if (!options.length) {
      if (event.key === 'Escape') setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      updateActiveOption(activeIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      updateActiveOption(activeIndex - 1);
    } else if (event.key === 'Enter' && activeIndex >= 0) {
      event.preventDefault();
      options[activeIndex].click();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
    }
  });
  input.addEventListener('input', () => {
    const query = input.value;
    const generation = ++lookup;
    places = [];
    if (!query.trim()) {
      if (!showHistory()) {
        setOpen(false);
        results.innerHTML = '';
      }
      return;
    }
    const exact = searchStorms(query, getLandfalls());
    const fuzzy = exact.length < 5
      ? fuzzyAugment(query, getLandfalls(), exact, { limit: 5 })
      : [];
    const wantsPlaces = typeof onPlace === 'function' && (!exact.length || ZIP_PATTERN.test(query.trim()));
    if (exact.length || fuzzy.length) showMatches(query, exact, fuzzy);
    else if (!wantsPlaces) showEmpty(query);
    else {
      // Closed rather than left showing the last query's rows while the list loads.
      setOpen(false);
      results.innerHTML = '';
    }
    if (!wantsPlaces) return;
    loadPlaces()
      .then(index => findPlaces(query, index).slice(0, MAX_PLACE_ROWS))
      .catch(() => [])
      .then(found => {
        if (generation !== lookup) return;
        places = found;
        if (places.length) showMatches(query, exact, fuzzy);
        else if (!exact.length && !fuzzy.length) showEmpty(query);
      });
  });
  clearButton?.addEventListener('mousedown', event => {
    // Without this the input blurs first, and the pointer sequence races the
    // 180 ms close below for the click that has not landed yet.
    event.preventDefault();
  });
  clearButton?.addEventListener('click', () => {
    clearHistory();
    showHistoryActions(false);
    // Said in the list rather than in the bar that just disappeared, so the
    // confirmation is still on screen and still in the accessibility tree.
    results.classList.add('search-results--empty');
    results.innerHTML = `<li class="search-empty" role="status">${t('search.recentCleared')}</li>`;
    clearSearchHighlights();
    setOpen(true);
    input.focus();
  });

  input.addEventListener('blur', () => {
    setTimeout(() => {
      // Tabbing to the clear button blurs the input. Closing then would take
      // the button out from under the focus that had just reached it.
      if (historyActions?.contains(document.activeElement)) return;
      setOpen(false);
    }, 180);
  });

  return () => setOpen(false);
}
