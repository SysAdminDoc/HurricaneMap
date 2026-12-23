// "On this date in history" sidebar — show storms that made US landfalls
// within ±7 days of today's date, or of a day the reader picks, across the
// entire historical record.

import { ensureStormsLoaded, getLandfalls, formatTime, categoryLabel, categoryClass } from './data.js';
import { showStorm } from './panel.js';
import { hidePanel, showPanel } from './panels.js';
import { formatWind } from './settings.js';
import { escapeHtml } from './html-utils.js';
import { formatRelativeTime, getDateLocale, t } from './i18n.js';
import { calendarDistanceDays, isWithinDaysOfToday, nextLandfallMonthDay } from './on-this-date-utils.js';

const panel = document.getElementById('on-this-date-panel');
const body = document.getElementById('on-this-date-body');
const closeBtn = document.getElementById('close-on-this-date');

closeBtn.addEventListener('click', () => {
  hidePanel('on-this-date-panel');
});

document.addEventListener('hm-locale:change', () => {
  if (!panel.hidden) showOnThisDate();
});

// The day on screen when the reader picked one, else null for today.
let chosenDay = null;

function formatMonthDay(monthDay) {
  const [month, day] = monthDay.split('-').map(Number);
  return new Intl.DateTimeFormat(getDateLocale(), { month: 'long', day: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2024, month - 1, day)));
}

function datePicker(monthDay) {
  const [month, day] = monthDay.split('-').map(Number);
  const monthName = new Intl.DateTimeFormat(getDateLocale(), { month: 'long', timeZone: 'UTC' });
  const months = Array.from({ length: 12 }, (_, index) => monthName.format(new Date(Date.UTC(2024, index, 1))));
  const days = new Date(Date.UTC(2024, month, 0)).getUTCDate();
  return `
    <div class="otd-picker">
      <select data-otd="month" aria-label="${escapeHtml(t('onthisdate.month'))}">${months.map((name, index) => `<option value="${index + 1}"${index + 1 === month ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select>
      <select data-otd="day" aria-label="${escapeHtml(t('onthisdate.day'))}">${Array.from({ length: days }, (_, index) => `<option${index + 1 === day ? ' selected' : ''}>${index + 1}</option>`).join('')}</select>
      ${chosenDay ? `<button class="text-btn" type="button" data-otd="today">${escapeHtml(t('onthisdate.today'))}</button>` : ''}
    </div>`;
}

function wirePicker() {
  const month = body.querySelector('[data-otd="month"]');
  const day = body.querySelector('[data-otd="day"]');
  const pick = (monthDay, focus) => {
    chosenDay = monthDay;
    showOnThisDate().then(() => body.querySelector(`[data-otd="${focus}"]`)?.focus());
  };
  const read = focus => {
    const last = new Date(Date.UTC(2024, Number(month.value), 0)).getUTCDate();
    const picked = Math.min(Number(day.value), last);
    pick(`${month.value.padStart(2, '0')}-${String(picked).padStart(2, '0')}`, focus);
  };
  month.addEventListener('change', () => read('month'));
  day.addEventListener('change', () => read('day'));
  body.querySelector('[data-otd="today"]')?.addEventListener('click', () => pick(null, 'month'));
  body.querySelector('[data-otd="next"]')?.addEventListener('click', event => pick(event.currentTarget.dataset.day, 'month'));
}

function formatCalendarOffset(days) {
  // 'auto' is what renders 0 as "today" and -1 as "yesterday", which is why
  // there is no longer a catalog key for either.
  return formatRelativeTime(days, 'day', { numeric: 'auto' });
}

export async function showOnThisDate() {
  showPanel('on-this-date-panel');
  if (!body.querySelector('.otd-content')) body.innerHTML = `<div class="state-loading">${t('onthisdate.loading')}</div>`;
  
  await ensureStormsLoaded();
  const landfalls = getLandfalls();
  const today = new Date();
  const shownDay = chosenDay ?? today.toISOString().slice(5, 10);

  const matchingLandfalls = landfalls.filter(lf => isWithinDaysOfToday(lf.t, shownDay, 7));
  
  // Sort by year (newest first, then by date)
  matchingLandfalls.sort((a, b) => {
    const aDiff = Math.abs(a.year - today.getFullYear());
    const bDiff = Math.abs(b.year - today.getFullYear());
    if (aDiff !== bDiff) return aDiff - bDiff; // Closer years first
    return new Date(b.t) - new Date(a.t);
  });
  
  if (matchingLandfalls.length === 0) {
    const next = nextLandfallMonthDay(landfalls.map(lf => lf.t), shownDay);
    body.innerHTML = `
      <div class="otd-content">
        <h2>${t('onthisdate.title')}</h2>
        ${datePicker(shownDay)}
        <div class="empty-state">
          <strong>${t('onthisdate.empty')}</strong>
          <span>${t('onthisdate.emptyDetail', formatMonthDay(shownDay))}</span>
          ${next ? `<button class="text-btn" type="button" data-otd="next" data-day="${next}">${escapeHtml(t('onthisdate.next', formatMonthDay(next)))}</button>` : ''}
        </div>
      </div>
    `;
    wirePicker();
    return;
  }
  
  const html = `
    <div class="otd-content">
      <h2>${t('onthisdate.title')}</h2>
      ${datePicker(shownDay)}
      <p class="otd-meta">${t('onthisdate.meta', formatMonthDay(shownDay))}</p>
      <ul class="otd-list">
        ${matchingLandfalls.map(lf => {
          const cat = categoryLabel(lf.category);
          const cls = categoryClass(lf.category);
          const wind = formatWind(lf.wind);
          const date = formatTime(lf.t);
          const stormName = lf.name && lf.name !== 'UNNAMED'
            ? lf.name
            : t('onthisdate.unnamedYear', lf.year);
          const daysFromToday = calendarDistanceDays(lf.t, shownDay);
          const state = escapeHtml(lf.state || t('state.unknown'));
          return `
            <li class="otd-item">
              <div class="otd-header">
                <span class="otd-year">${lf.year}</span>
                <button class="otd-link" data-storm-id="${lf.storm_id}" title="${escapeHtml(t('onthisdate.showDetails'))}">
                  <strong>${escapeHtml(stormName)}</strong> ${t('onthisdate.atState', state)}
                </button>
              </div>
              <div class="otd-details">
                <span class="cat-pill ${cls}">${cat}</span>
                <span class="otd-wind">${wind}</span>
                <span class="otd-date">${date}</span>
                ${chosenDay ? '' : `<span class="otd-days">${formatCalendarOffset(daysFromToday)}</span>`}
              </div>
            </li>
          `;
        }).join('')}
      </ul>
    </div>
  `;
  
  body.innerHTML = html;
  wirePicker();
  
  // Wire up storm-link clicks
  body.querySelectorAll('.otd-link').forEach(btn => {
    btn.addEventListener('click', () => {
      const stormId = btn.dataset.stormId;
      const lf = landfalls.find(x => x.storm_id === stormId);
      if (lf) showStorm(lf);
    });
  });
}
