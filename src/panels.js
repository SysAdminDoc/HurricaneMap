// Side-panel manager. Every analytical/details surface uses one lane so panels
// never stack or fight for viewport space. Each panel gets shared chrome: a
// minimize button that collapses it to a slim edge tab (keeping the map fully
// visible) and a restore bar to bring it back.
import { t } from './i18n.js';
import { renderCitationBlock } from './citation-ui.js';

const PANEL_IDS = ['storm-panel', 'stats-panel', 'compare-panel', 'state-panel', 'on-this-date-panel', 'table-view-panel', 'prep-panel', 'evac-panel', 'spatial-results'];
const PANEL_BUTTONS = {
  'stats-panel': 'toggle-stats',
  'compare-panel': 'toggle-compare',
  'on-this-date-panel': 'toggle-on-this-date',
  'prep-panel': 'toggle-prep',
  'evac-panel': 'toggle-evac',
};
const panelInvokers = new Map();

function getPanel(id) {
  return document.getElementById(id);
}

function panelTitle(el) {
  return el.getAttribute('aria-label') || 'Panel';
}

function normalizedInvoker(candidate) {
  if (!(candidate instanceof HTMLElement)) return null;
  if (candidate.closest('.mobile-actions-menu')) {
    return document.getElementById('toggle-mobile-actions') || candidate;
  }
  return candidate;
}

function isVisibleFocusTarget(element) {
  if (!(element instanceof HTMLElement) || !element.isConnected || element.closest('[hidden], [inert]')) return false;
  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return !element.matches(':disabled') && style.display !== 'none' && style.visibility !== 'hidden'
    && rect.width > 0 && rect.height > 0;
}

// Frames to wait for a panel's named heading. The storm panel renders its
// title after the data arrives, and falling back at once put focus on the
// minimize button, where the guard below then kept it.
const HEADING_WAIT_FRAMES = 30;

function focusPanelEntry(el, framesLeft = HEADING_WAIT_FRAMES) {
  requestAnimationFrame(() => {
    if (!el || el.hidden || el.classList.contains('minimized')) return;
    // A reader who has already moved on to something in the panel stays there.
    const active = document.activeElement;
    if (el.contains(active) && active.checkVisibility?.({ visibilityProperty: true })) return;
    const labelledBy = el.getAttribute('aria-labelledby');
    const heading = labelledBy ? document.getElementById(labelledBy) : el.querySelector('h1, h2, h3');
    if (labelledBy && !heading && framesLeft > 0) {
      focusPanelEntry(el, framesLeft - 1);
      return;
    }
    const target = heading || el.querySelector('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])');
    if (!(target instanceof HTMLElement)) return;
    if (heading === target && !target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  });
}

// A re-render replaces the panel's markup, so whatever the reader had focused
// inside it is gone and focus falls to <body>. Opening a similar-storms row is
// exactly that: the button that was activated is destroyed by the re-render it
// triggers, and a keyboard reader was left at the top of the document with no
// idea where they were. Only when focus was inside this panel to begin with:
// a reader driving the settings menu is not inside the panel, and moving them
// is the theft this guard exists to prevent.
function restoreFocusAfterRerender(el) {
  requestAnimationFrame(() => {
    if (!el || el.hidden || el.classList.contains('minimized')) return;
    const active = document.activeElement;
    const stillPlaced = active
      && active !== document.body
      && active !== document.documentElement
      && active.isConnected;
    if (stillPlaced) return;
    focusPanelEntry(el);
  });
}

function restorePanelInvoker(el) {
  const invoker = panelInvokers.get(el.id);
  panelInvokers.delete(el.id);
  if (!el.contains(document.activeElement)) return document.getElementById('map') || document.getElementById('main');
  return isVisibleFocusTarget(invoker)
    ? invoker
    : document.getElementById('map') || document.getElementById('main');
}

function focusPanelInvoker(target) {
  if (target instanceof HTMLElement) {
    requestAnimationFrame(() => target.focus({ preventScroll: true }));
  }
}

/** Inject shared chrome (minimize button + restore tab) once per panel.
 *  Runs lazily from showPanel so late-created panels (spatial results) are
 *  covered too. */
function ensurePanelChrome(el) {
  if (!el || el.dataset.panelChrome) return;
  el.dataset.panelChrome = '1';
  el.classList.add('side-panel');

  const minBtn = document.createElement('button');
  minBtn.type = 'button';
  minBtn.className = 'panel-min-btn';
  minBtn.title = t('panel.minimize');
  minBtn.setAttribute('aria-label', t('panel.minimizeNamed', panelTitle(el).toLowerCase()));
  minBtn.innerHTML = '<span aria-hidden="true">–</span>';
  minBtn.addEventListener('click', () => minimizePanel(el.id));

  const restoreBar = document.createElement('button');
  restoreBar.type = 'button';
  restoreBar.className = 'panel-restore-bar';
  restoreBar.title = t('panel.restore');
  restoreBar.setAttribute('aria-label', t('panel.restoreNamed', panelTitle(el).toLowerCase()));
  restoreBar.innerHTML = `<span class="panel-restore-icon" aria-hidden="true">❐</span><span class="panel-restore-label"></span>`;
  restoreBar.querySelector('.panel-restore-label').textContent = panelTitle(el);
  restoreBar.addEventListener('click', () => restorePanel(el.id));

  el.prepend(restoreBar);
  el.prepend(minBtn);
}

function ensurePanelCitation(el) {
  if (!el || el.dataset.panelCitation) return;
  el.dataset.panelCitation = '1';
  const host = document.createElement('div');
  host.className = 'panel-citation-host';
  host.innerHTML = renderCitationBlock();
  el.appendChild(host);
}

function setPanelState() {
  // A minimized panel intentionally does NOT count as open: the map lanes
  // (timeline width, zoom controls, season shelf) reclaim the full viewport.
  const anyOpen = PANEL_IDS.some(id => {
    const panel = getPanel(id);
    return panel && !panel.hidden && !panel.classList.contains('minimized');
  });
  document.body.classList.toggle('side-panel-open', anyOpen);
  syncPanelControls();
}

export function minimizePanel(id) {
  const el = getPanel(id);
  if (!el || el.hidden) return;
  el.classList.add('minimized');
  setPanelState();
  requestAnimationFrame(() => el.querySelector('.panel-restore-bar')?.focus({ preventScroll: true }));
}

export function restorePanel(id) {
  const el = getPanel(id);
  if (!el) return;
  el.classList.remove('minimized');
  setPanelState();
  focusPanelEntry(el);
}

/** Close every managed side panel except the named one. Pass null to close all. */
function closePanelsExcept(keepId = null) {
  let focusTarget = null;
  for (const id of PANEL_IDS) {
    if (id === keepId) continue;
    const el = getPanel(id);
    if (el && !el.hidden) {
      focusTarget = restorePanelInvoker(el) || focusTarget;
      el.hidden = true;
      el.classList.remove('minimized');
      document.dispatchEvent(new CustomEvent('hm-panel:hidden', { detail: { id } }));
    }
  }
  setPanelState();
  return focusTarget;
}

function withTransition(fn, after = null) {
  if (document.startViewTransition) {
    // Rapid open/close skips the previous transition; ALL THREE of its
    // promises (finished, ready, updateCallbackDone) then reject with
    // "Transition was skipped" — each must be caught or it surfaces as an
    // unhandled rejection (ready was the one still escaping).
    const transition = document.startViewTransition(fn);
    transition.finished.catch(() => {}).then(() => after?.());
    transition.ready.catch(() => {});
    transition.updateCallbackDone.catch(() => {});
  } else {
    fn();
    after?.();
  }
}

/** Show one side panel and hide all others. */
export function showPanel(id) {
  const invoker = normalizedInvoker(document.activeElement);
  const existingPanel = getPanel(id);
  const preserveInvoker = existingPanel && !existingPanel.hidden && panelInvokers.has(id);
  // A panel that is already on screen is being re-rendered, not opened. Moving
  // focus to its heading then is a theft: changing the wind unit from the open
  // settings menu re-renders the storm panel behind it, and focus jumped out of
  // the menu the reader was still using, mid-interaction.
  const alreadyOnScreen = Boolean(existingPanel)
    && existingPanel.hidden === false
    && !existingPanel.classList.contains('minimized');
  const focusWasInside = Boolean(existingPanel) && existingPanel.contains(document.activeElement);
  withTransition(() => {
    closePanelsExcept(id);
    const el = getPanel(id);
    if (el) {
      if (!preserveInvoker) panelInvokers.set(id, invoker);
      ensurePanelChrome(el);
      ensurePanelCitation(el);
      el.classList.remove('minimized');
      el.hidden = false;
      document.dispatchEvent(new CustomEvent('hm-panel:shown', { detail: { id } }));
      if (!alreadyOnScreen) focusPanelEntry(el);
      else if (focusWasInside) restoreFocusAfterRerender(el);
    }
    setPanelState();
  });
}

/**
 * Hide one side panel without reopening any previous surface.
 *
 * restoreFocus:false is for a close nobody asked for from the page: a link
 * whose view carries no panel closes one on arrival, and moving focus then
 * takes it away from wherever the reader actually is.
 */
export function hidePanel(id, { restoreFocus = true } = {}) {
  let focusTarget = null;
  withTransition(() => {
    const el = getPanel(id);
    if (el && !el.hidden) {
      focusTarget = restoreFocus ? restorePanelInvoker(el) : null;
      el.hidden = true;
      el.classList.remove('minimized');
      document.dispatchEvent(new CustomEvent('hm-panel:hidden', { detail: { id } }));
    }
    setPanelState();
  }, () => focusPanelInvoker(focusTarget));
}

/**
 * The id of the side panel currently on screen, or '' when none is.
 *
 * A minimized panel still counts: setPanelState treats it as closed so the map
 * lanes reclaim the viewport, but the reader has not dismissed it, and a link
 * that dropped it would not reproduce what they were looking at.
 */
export function openPanelId() {
  return PANEL_IDS.find(id => {
    const el = getPanel(id);
    return Boolean(el) && !el.hidden;
  }) || '';
}

export function closeAllPanels() {
  focusPanelInvoker(closePanelsExcept(null));
}

function syncPanelControls() {
  for (const [panelId, buttonId] of Object.entries(PANEL_BUTTONS)) {
    const panel = getPanel(panelId);
    const button = document.getElementById(buttonId);
    if (panel && button) button.setAttribute('aria-pressed', String(!panel.hidden));
  }
}
