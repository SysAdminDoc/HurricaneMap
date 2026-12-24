// Interaction wiring for the rendered storm panel.
//
// panel.js owns storm data composition and markup. This module owns the
// controls that are created by that markup so a re-render has one explicit
// binding boundary and export actions cannot drift into the renderer.
import { formatTime, getCoverageYearRange, loadNearbyPasses } from './data.js';
import { getMap } from './map.js';
import { exportChartAsPng, exportChartAsSvg } from './chart-export.js';
import { togglePin } from './compare.js';
import { showWindField, hideWindField } from './windfield.js';
import {
  CITY_RADIUS_KM, closestApproach, COASTAL_CITIES, computeCityReturnPeriods,
  buildExports, downloadBlob,
} from './metrics.js';
import { formatDistance, formatWindWithKnots, getSetting } from './settings.js';
import {
  KM_PER_NAUTICAL_MILE, MISSING_METRIC, presentDistance, presentReturnPeriod,
} from './metric-presenters.js';
import { escapeHtml, safeExternalUrl } from './html-utils.js';
import { t, tHtml } from './i18n.js';
import { replayConeEra } from './url-state.js';
import {
  clearRetrospectiveCone,
  isEllipseMethodOfficial,
  renderRetrospectiveCone,
} from './cone-retro.js';
import {
  clearAdvisoryReplay,
  getAdvisoryReplayPosition,
  getStormAdvisories,
  loadAdvisories,
  renderAdvisory,
} from './advisory-replay.js';
import { clearRiskTrajectories, renderRiskTrajectories } from './art-mode.js';

export function formatClosest(approach) {
  if (!approach) return MISSING_METRIC;
  const point = approach.track_point;
  const wind = point.wind != null ? formatWindWithKnots(point.wind) : MISSING_METRIC;
  const date = formatTime(point.t);
  return '<strong>' + formatDistance(approach.distance_km) + '</strong> <span class="cp-meta-inline">('
    + presentDistance(approach.distance_km, { unit: getSetting('windUnit') === 'kmh' ? 'mph' : 'kmh' }) + ') · ' + wind + ' · ' + date + '</span>';
}

function formatReturnPeriods({ from, to, recordYears, cat1, cat3, cat5 }) {
  const items = [['Cat 1+', cat1], ['Cat 3+', cat3], ['Cat 5', cat5]].map(([label, period]) => {
    const { average, low, high, chance } = presentReturnPeriod(period);
    if (!period.count) return tHtml('panel.returnPeriodNone', label, recordYears);
    if (period.count === 1) return tHtml('panel.returnPeriodOnce', label, recordYears, chance);
    return tHtml('panel.returnPeriodMany', label, period.count, recordYears, average, low, high, chance);
  });
  return `<span class="return-periods-label">${tHtml('panel.returnPeriodLabel', formatDistance(CITY_RADIUS_KM), from, to)}</span>
    <ul class="return-periods-list">${items.map(item => `<li>${item}</li>`).join('')}</ul>
    <a href="methods/#return-periods">${tHtml('panel.returnPeriodHow')}</a>`;
}

// Exported so the panel can use the same toast rather than growing a second
// one: panel.js already imports this module for wirePanelControls.
export function showToast(message, tone = 'info') {
  let host = document.getElementById('hm-toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'hm-toast-host';
    host.className = 'hm-toast-host';
    document.body.appendChild(host);
  }
  const element = document.createElement('div');
  element.className = 'hm-toast hm-toast--' + tone;
  element.setAttribute('role', tone === 'warn' ? 'alert' : 'status');
  element.textContent = message;
  host.appendChild(element);
  requestAnimationFrame(() => element.classList.add('is-visible'));
  setTimeout(() => {
    element.classList.remove('is-visible');
    setTimeout(() => element.remove(), 240);
  }, 2200);
}

function wireVideoExport(storm) {
  const button = document.getElementById('video-export-btn');
  const status = document.getElementById('video-export-status');
  const unavailable = document.getElementById('video-export-unavailable');
  const fps = document.getElementById('video-export-fps');
  const duration = document.getElementById('video-export-duration');
  if (!button || !status || !unavailable || !fps || !duration) return;

  import('./video-export.js').then(video => {
    if (!button.isConnected) return;
    const support = video.getVideoExportSupport();
    if (!support.available) {
      unavailable.textContent = t('panel.videoExportUnavailable');
      unavailable.hidden = false;
      button.hidden = true;
      return;
    }
    button.hidden = false;
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      button.disabled = true;
      fps.disabled = true;
      duration.disabled = true;
      status.textContent = t('panel.videoExportPreparing');
      try {
        const result = await video.exportTrackVideo(storm, {
          fps: Number(fps.value),
          durationSeconds: Number(duration.value),
        }, {
          onProgress: percent => {
            if (status.isConnected) status.textContent = t('panel.videoExportProgress', String(percent));
          },
        });
        video.downloadVideo(result);
        status.textContent = t('panel.videoExportReady');
        showToast(t('toast.videoSaved'));
      } catch (error) {
        console.warn('Video export failed:', error);
        status.textContent = t('panel.videoExportFailed');
        showToast(t('toast.videoFailed'), 'warn');
      } finally {
        button.disabled = false;
        fps.disabled = false;
        duration.disabled = false;
      }
    });
  }).catch(error => {
    console.warn('Video export capability check failed:', error);
    if (unavailable.isConnected) {
      unavailable.textContent = t('panel.videoExportUnavailable');
      unavailable.hidden = false;
    }
    button.hidden = true;
  });
}

let advisoryReplaySequence = 0;

function wireAdvisoryReplay(storm, initialReplay = null) {
  const enabled = document.getElementById('advisory-replay-enabled');
  const steps = document.getElementById('advisory-replay-steps');
  const scrubber = document.getElementById('advisory-replay-scrubber');
  const previous = document.getElementById('advisory-replay-prev');
  const next = document.getElementById('advisory-replay-next');
  const meta = document.getElementById('advisory-replay-meta');
  const provenance = document.getElementById('advisory-replay-provenance');
  const discussion = document.getElementById('advisory-replay-discussion');
  const status = document.getElementById('advisory-replay-status');
  if (!enabled || !steps || !scrubber || !previous || !next || !meta || !provenance || !discussion || !status) return;

  const sequence = ++advisoryReplaySequence;
  let record = null;
  let coneEra = '2025';
  let hasFramedReplay = false;

  const notifyReplayState = detail => {
    document.dispatchEvent(new CustomEvent('advisory-replay:change', { detail }));
  };

  const show = async index => {
    const result = await renderAdvisory(storm, { map: getMap(), record, coneEra, index });
    if (sequence !== advisoryReplaySequence) return;
    if (result.status !== 'rendered') {
      // The previous advisory's line used to stay put while the map went blank
      // and the scrubber moved on, so the panel described one advisory and
      // pointed at another.
      if (result.status === 'error') {
        meta.textContent = '';
        discussion.textContent = '';
        discussion.removeAttribute('href');
        status.textContent = t('advisoryReplay.advisoryError', String(index + 1));
      } else {
        status.textContent = '';
      }
      return;
    }
    const { advisory, summary } = result;
    const map = getMap();
    if (result.bounds && map) {
      const mapBounds = map.getBounds();
      if (!hasFramedReplay || !mapBounds.intersects(result.bounds)) {
        map.fitBounds(result.bounds, { padding: [40, 40] });
      }
      hasFramedReplay = true;
    }
    const replayPosition = getAdvisoryReplayPosition(result.index, record.advisories.length);
    const positionText = t('advisoryReplay.position', String(replayPosition.number), String(replayPosition.count));
    const nhcNumberText = t('advisoryReplay.nhcNumber', String(advisory.n));
    scrubber.value = String(replayPosition.index);
    scrubber.setAttribute('aria-valuenow', String(replayPosition.index));
    scrubber.setAttribute('aria-valuetext', [positionText, nhcNumberText].join(' · '));
    previous.disabled = replayPosition.index <= 0;
    next.disabled = replayPosition.index >= replayPosition.count - 1;
    // `issued` is when NHC put the advisory out. `t` is the synoptic hour its
    // forecast was initialised on, which is up to seven hours earlier, and
    // showing that under the word "Issued" was wrong. Both are worth saying
    // where they differ: a special advisory issued off the six-hourly clock
    // repeats the cycle before it with a fresh position, so two advisories in a
    // row can carry one forecast, and only the second line shows that.
    meta.textContent = [
      positionText,
      nhcNumberText,
      advisory.issued ? t('advisoryReplay.issued', formatTime(advisory.issued)) : null,
      advisory.t && advisory.t !== advisory.issued ? t('advisoryReplay.initialised', formatTime(advisory.t)) : null,
    ].filter(Boolean).join(' · ');
    provenance.textContent = record.missingDiscussions > 0
      ? t('advisoryReplay.missingDiscussions', String(record.missingDiscussions))
      : '';
    status.textContent = summary.verifiedLeads
      ? [
        t('advisoryReplay.verified', String(summary.verifiedLeads), formatDistance(summary.meanTrackErrorNmi * KM_PER_NAUTICAL_MILE)),
        t('advisoryReplay.longest', String(summary.longestLeadHours), formatDistance(summary.longestLeadTrackErrorNmi * KM_PER_NAUTICAL_MILE)),
      ].join(' ')
      : t('advisoryReplay.unverified');
    discussion.innerHTML = advisory.discussion
      ? '<a href="' + escapeHtml(safeExternalUrl(advisory.discussion)) + '" target="_blank" rel="noopener noreferrer">'
        + escapeHtml(t('advisoryReplay.discussion')) + '</a>'
      : escapeHtml(t('advisoryReplay.noDiscussion'));
    notifyReplayState({
      active: true,
      stormId: storm.id,
      index: replayPosition.index,
      coneEra,
      advisoryNumber: advisory.n,
      issueTime: advisory.t,
    });
  };

  const sync = async () => {
    if (!enabled.checked) {
      clearAdvisoryReplay();
      hasFramedReplay = false;
      steps.hidden = true;
      provenance.textContent = '';
      status.textContent = '';
      notifyReplayState({ active: false, stormId: storm.id });
      return;
    }
    status.textContent = t('advisoryReplay.loading');
    let archive;
    try {
      archive = await loadAdvisories();
    } catch {
      if (sequence !== advisoryReplaySequence) return;
      status.textContent = t('advisoryReplay.error');
      return;
    }
    if (sequence !== advisoryReplaySequence) return;
    record = getStormAdvisories(archive, storm.id);
    if (!record?.advisories?.length) {
      steps.hidden = true;
      provenance.textContent = '';
      status.textContent = t('advisoryReplay.unavailable', archive?.era?.label || '');
      enabled.checked = false;
      notifyReplayState({ active: false, stormId: storm.id });
      return;
    }
    steps.hidden = false;
    // Said before the archive was loaded, so it could not know which era this
    // storm belongs to and claimed ATCF for all of them.
    const explainer = document.getElementById('advisory-replay-explainer');
    if (explainer) {
      explainer.textContent = t(record.publishedCone ? 'advisoryReplay.explainerPublished' : 'advisoryReplay.explainer');
    }
    scrubber.max = String(record.advisories.length - 1);
    // The record decides. A cone era arriving in the URL is only ever the same
    // value or a stale one, and the ternary that used to sit here returned
    // recordConeEra on both branches anyway.
    coneEra = replayConeEra(record, archive);
    scrubber.value = String(initialReplay?.index ?? 0);
    await show(Number(scrubber.value));
  };

  enabled.addEventListener('change', sync);
  scrubber.addEventListener('input', () => { if (record) show(Number(scrubber.value || 0)); });
  previous.addEventListener('click', () => { if (record) show(Number(scrubber.value || 0) - 1); });
  next.addEventListener('click', () => { if (record) show(Number(scrubber.value || 0) + 1); });
  if (initialReplay?.stormId === storm.id) {
    enabled.checked = true;
    sync();
  }
}

export function wirePanelControls({
  panel,
  storm,
  allStorms,
  advisoryReplay = null,
  getAnimator,
  getRadar,
  enterPlaybackMapMode,
  leavePlaybackMapMode,
}) {
  wireVideoExport(storm);
  const pngButton = document.getElementById('chart-export-png');
  const svgButton = document.getElementById('chart-export-svg');
  if (pngButton) pngButton.addEventListener('click', async () => {
    const svg = panel.querySelector('.intensity-svg');
    try {
      await exportChartAsPng(svg, storm.name);
      showToast(t('toast.chartSavedPNG'));
    } catch { showToast(t('toast.exportFailedPNG'), 'warn'); }
  });
  if (svgButton) svgButton.addEventListener('click', () => {
    const svg = panel.querySelector('.intensity-svg');
    if (exportChartAsSvg(svg, storm.name)) showToast(t('toast.chartSavedSVG'));
    else showToast(t('toast.exportFailedSVG'), 'warn');
  });

  const city = document.getElementById('closest-city');
  const closestValue = document.getElementById('closest-pass-value');
  const returnPeriods = document.getElementById('return-periods-row');
  if (city && closestValue) {
    const updateReturnPeriods = async () => {
      const nearby = await loadNearbyPasses().catch(() => null);
      // Read after the wait, so the last city chosen is the one shown.
      const selectedCity = COASTAL_CITIES.find(item => item.name === city.value);
      if (!returnPeriods?.isConnected || !selectedCity) return;
      returnPeriods.innerHTML = nearby
        ? formatReturnPeriods(computeCityReturnPeriods(selectedCity, [...allStorms, ...nearby], getCoverageYearRange()[1]))
        : escapeHtml(t('panel.returnPeriodUnavailable'));
    };
    const updateClosestPass = () => {
      const selectedCity = COASTAL_CITIES.find(item => item.name === city.value);
      if (!selectedCity) return;
      closestValue.innerHTML = formatClosest(closestApproach(storm.track, selectedCity.lat, selectedCity.lon));
      updateReturnPeriods();
    };
    updateClosestPass();
    city.addEventListener('change', updateClosestPass);
  }

  panel.querySelectorAll('.export-btn').forEach(button => {
    if (button.id === 'share-btn') return;
    button.addEventListener('click', async () => {
      const kind = button.dataset.export;
      if (kind === 'svg_map') {
        const { exportTrackSVG } = await import('./svg-export.js');
        await exportTrackSVG(storm.id);
        return;
      }
      const exports = buildExports(storm);
      if (exports[kind]) downloadBlob(exports[kind]);
    });
  });

  const shareButton = document.getElementById('share-btn');
  if (shareButton) {
    shareButton.addEventListener('click', async () => {
      const url = window.location.href;
      if (navigator.share) {
        try {
          await navigator.share({ title: 'HurricaneMap', url });
          return;
        } catch (error) {
          if (error.name === 'AbortError') return;
        }
      }
      try {
        await navigator.clipboard.writeText(url);
        showToast(t('toast.linkCopied'));
      } catch {
        const textarea = document.createElement('textarea');
        textarea.value = url;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        try { document.execCommand('copy'); showToast(t('toast.linkCopied')); }
        catch { showToast(t('toast.copyFailed'), 'warn'); }
        document.body.removeChild(textarea);
      }
    });
  }

  const playButton = document.getElementById('play-anim-btn');
  if (playButton) {
    const playLabel = playButton.querySelector('.play-label');
    const syncPlayButton = (state = {}) => {
      const isThisStorm = state.stormId === storm.id;
      const activeForThisStorm = isThisStorm && state.active;
      const playing = isThisStorm && state.playing;
      const paused = isThisStorm && (state.paused || state.ended);
      document.body.classList.toggle('track-playback-active', activeForThisStorm);
      if (!activeForThisStorm) leavePlaybackMapMode({ restore: true });
      playButton.classList.toggle('is-playing', playing);
      playButton.classList.toggle('is-paused', paused);
      playButton.setAttribute('aria-pressed', String(playing));
      playButton.title = playing ? t('panel.pauseTrack') : paused ? t('panel.resumeTrack') : t('panel.playTrack');
      if (playLabel) playLabel.textContent = playing ? t('panel.pauseTrack') : paused ? t('panel.resumeTrack') : t('panel.playTrack');
    };

    playButton.addEventListener('click', async () => {
      const animator = getAnimator();
      if (animator.isActiveFor(storm.id)) {
        animator.togglePause();
        syncPlayButton(animator.getPlaybackState());
        return;
      }
      playButton.disabled = true;
      if (playLabel) playLabel.textContent = t('panel.loadingPlayback');
      try {
        enterPlaybackMapMode();
        await animator.play(storm, {
          onStateChange: syncPlayButton,
          onEnd: () => syncPlayButton(animator.getPlaybackState()),
        });
      } catch (error) {
        console.error('Failed to start track animation:', error);
        showToast(t('toast.playbackFailed'), 'warn');
        syncPlayButton({ active: false });
      } finally {
        playButton.disabled = false;
        syncPlayButton(animator.getPlaybackState());
      }
    });
  }

  panel.querySelectorAll('.radar-quick-btn').forEach(button => {
    button.addEventListener('click', () => {
      const index = parseInt(button.dataset.lfIdx, 10);
      getRadar().show(storm, index);
    });
  });

  const pinButton = document.getElementById('pin-btn');
  if (pinButton) {
    pinButton.addEventListener('click', async () => {
      try {
        const nowPinned = await togglePin(storm);
        pinButton.classList.toggle('pinned', nowPinned);
        pinButton.querySelector('.pin-label').textContent = nowPinned ? t('compare.pinned') : t('compare.pin');
      } catch (error) {
        console.error('Failed to toggle pin:', error);
        showToast(t('toast.pinFailed'), 'warn');
      }
    });
  }

  const windFieldCheckbox = document.getElementById('wf-cb');
  if (windFieldCheckbox) {
    windFieldCheckbox.addEventListener('change', () => {
      if (windFieldCheckbox.checked) showWindField(storm);
      else hideWindField();
    });
  }

  wireAdvisoryReplay(storm, advisoryReplay);

  const coneEnabled = document.getElementById('cone-retro-enabled');
  const coneEra = document.getElementById('cone-retro-era');
  const coneEllipse = document.getElementById('cone-retro-ellipse');
  const coneStatus = document.getElementById('cone-retro-status');
  if (coneEnabled && coneEra && coneEllipse && coneStatus) {
    const syncCone = async () => {
      coneEra.disabled = !coneEnabled.checked;
      coneEllipse.disabled = !coneEnabled.checked;
      if (!coneEnabled.checked) {
        clearRetrospectiveCone();
        coneStatus.textContent = '';
        return;
      }
      coneStatus.textContent = t('coneRetro.loading');
      const result = await renderRetrospectiveCone(storm, {
        map: getMap(),
        era: coneEra.value,
        ellipse: coneEllipse.checked,
      });
      coneStatus.textContent = result.status === 'rendered'
        ? t('coneRetro.ready', result.sampleCount)
        : result.status === 'error' ? t('coneRetro.error') : '';
    };
    coneEnabled.addEventListener('change', syncCone);
    coneEra.addEventListener('change', syncCone);
    coneEllipse.addEventListener('change', syncCone);
    // The ellipse method is a reconstruction with scale factors this repository
    // chose, because NHC has published the experimental cone as a graphic and
    // not its 90th-percentile axes. Offering it beside the circle method asks a
    // reader to compare a published statistic against an invention.
    //
    // The control ships hidden and is revealed only once the data says the axes
    // are real, rather than rendered and then removed. Removing it after an
    // await left a window on the first panel open of a cold load, as long as
    // the fetch for data/cone-radii.json takes, in which the toggle was in the
    // page and in the accessibility tree: a reader could tick it, draw the
    // invented ellipse, and then have the control taken away with the ellipse
    // still on the map and nothing left to clear it.
    const ellipseToggle = document.getElementById('cone-retro-ellipse-toggle');
    isEllipseMethodOfficial().then(official => {
      if (official) {
        if (ellipseToggle) ellipseToggle.hidden = false;
        return;
      }
      coneEllipse.checked = false;
      (ellipseToggle || coneEllipse.closest('label'))?.remove();
    });
    syncCone();
  }

  const artEnabled = document.getElementById('art-mode-enabled');
  const artEra = document.getElementById('art-mode-era');
  const artStatus = document.getElementById('art-mode-status');
  if (artEnabled && artEra && artStatus) {
    const syncArt = async () => {
      artEra.disabled = !artEnabled.checked;
      if (!artEnabled.checked) {
        clearRiskTrajectories();
        artStatus.textContent = '';
        return;
      }
      artStatus.textContent = t('art.loading');
      const result = await renderRiskTrajectories(storm, { map: getMap(), era: artEra.value });
      artStatus.textContent = result.status === 'rendered'
        ? t(result.reduced ? 'art.readyStatic' : 'art.ready', result.pathCount)
        : result.status === 'error' ? t('art.error') : '';
    };
    artEnabled.addEventListener('change', syncArt);
    artEra.addEventListener('change', syncArt);
  }
}
