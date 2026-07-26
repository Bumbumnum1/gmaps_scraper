/**
 * popup.js — Popup Dashboard Controller
 * ─────────────────────────────────────────────────────────────────────────────
 * Manages all live data rendering, event handling, and preference persistence
 * for the Location Harvester popup.
 *
 * Module responsibilities:
 *   StateManager     — Loads initial state from background, subscribes to live updates.
 *   CoordRenderer    — Animates the current-position card with fresh coordinates.
 *   HistoryRenderer  — Builds and prepends route history entries to the feed.
 *   RouteStats       — Computes and displays stop count, total distance, and session start.
 *   ControlsPanel    — Toggle and clear button event handlers + preference sync.
 *   FooterUpdater    — "Xs ago" relative time ticker + status string.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════════════════
// DOM References
// ═══════════════════════════════════════════════════════════════════════════════

const $ = (id) => document.getElementById(id);

const dom = {
  // Header
  statusDot:       $('status-dot'),
  statusLabel:     $('status-label'),

  // Current position card
  positionCard:    $('current-position-card'),
  emptyState:      $('empty-state'),
  coordsDisplay:   $('coords-display'),
  coordLat:        $('coord-lat'),
  coordLatDir:     $('coord-lat-dir'),
  coordLng:        $('coord-lng'),
  coordLngDir:     $('coord-lng-dir'),
  coordTime:       $('coord-time'),
  btnOpenMaps:     $('btn-open-maps'),

  // Route stats
  routeStats:      $('route-stats'),
  statStops:       $('stat-stops'),
  statDistance:    $('stat-distance'),
  statDuration:    $('stat-duration'),

  // History
  historyFeed:     $('history-feed'),
  historyCount:    $('history-count'),
  historyEmptyMsg: $('history-empty-msg'),

  // Controls
  voiceCheckbox:   $('voice-checkbox'),
  notifCheckbox:   $('notif-checkbox'),
  btnClear:        $('btn-clear'),

  // Footer
  footerStatus:    $('footer-status'),
  footerLastUpdate:$('footer-last-update'),
};

// ═══════════════════════════════════════════════════════════════════════════════
// Application State
// ═══════════════════════════════════════════════════════════════════════════════

const appState = {
  history:         [],     // RouteEntry[] — full day route
  lastUpdateTime:  null,   // Date | null
  isLive:          false,  // whether a Maps tab is active
};

// ═══════════════════════════════════════════════════════════════════════════════
// Utility helpers
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Formats a lat or lng number into its display value and direction character.
 * @param {number} val
 * @param {'lat'|'lng'} axis
 * @returns {{ value: string, dir: string }}
 */
function formatAxis(val, axis) {
  const posDir = axis === 'lat' ? 'N' : 'E';
  const negDir = axis === 'lat' ? 'S' : 'W';
  return {
    value: Math.abs(val).toFixed(6),
    dir:   val >= 0 ? posDir : negDir,
  };
}

/**
 * Formats a compact coordinate pair for the history feed.
 * @param {string} lat
 * @param {string} lng
 * @returns {string}
 */
function compactCoords(lat, lng) {
  const latN = parseFloat(lat);
  const lngN = parseFloat(lng);
  const latDir = latN >= 0 ? 'N' : 'S';
  const lngDir = lngN >= 0 ? 'E' : 'W';
  return `${Math.abs(latN).toFixed(4)}°${latDir}  ${Math.abs(lngN).toFixed(4)}°${lngDir}`;
}

/**
 * Formats a Unix timestamp as a locale time string (HH:MM:SS).
 * @param {number} ts
 * @returns {string}
 */
function formatTime(ts) {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour:   '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Returns a human-readable relative time string ("2s ago", "5m ago").
 * @param {Date|null} date
 * @returns {string}
 */
function relativeTime(date) {
  if (!date) return '—';
  const sec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (sec < 60)   return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

/**
 * Formats a distance in metres into a readable string.
 * @param {number} metres
 * @returns {string}
 */
function formatDistance(metres) {
  if (metres < 1000) return `${metres.toFixed(0)} m`;
  return `${(metres / 1000).toFixed(2)} km`;
}

/**
 * Sums the total distance across the route history.
 * @param {RouteEntry[]} history
 * @returns {number} Total metres.
 */
function totalDistance(history) {
  return history.reduce((acc, e) => acc + (e.distanceFromPrev ?? 0), 0);
}

// ═══════════════════════════════════════════════════════════════════════════════
// CoordRenderer — updates the live position card
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Updates the current position card with new coordinates.
 * Triggers a CSS re-animation by removing and re-adding the element.
 *
 * @param {string} lat
 * @param {string} lng
 * @param {number} timestamp
 */
function renderCurrentPosition(lat, lng, timestamp) {
  const latN = parseFloat(lat);
  const lngN = parseFloat(lng);
  const latF = formatAxis(latN, 'lat');
  const lngF = formatAxis(lngN, 'lng');

  // Swap empty state → coordinate display
  dom.emptyState.classList.add('hidden');
  dom.coordsDisplay.classList.remove('hidden');
  dom.btnOpenMaps.classList.remove('hidden');

  // Trigger re-animation
  dom.coordsDisplay.style.animation = 'none';
  void dom.coordsDisplay.offsetWidth; // reflow
  dom.coordsDisplay.style.animation = '';

  dom.coordLat.textContent    = latF.value + '°';
  dom.coordLatDir.textContent = latF.dir;
  dom.coordLng.textContent    = lngF.value + '°';
  dom.coordLngDir.textContent = lngF.dir;
  dom.coordTime.textContent   = formatTime(timestamp);

  // Update Maps deep-link
  dom.btnOpenMaps.href = `https://www.google.com/maps/@${lat},${lng},15z`;

  // Highlight the card
  dom.positionCard.classList.add('active');

  // Update live status
  setLiveStatus(true);

  // Track last update time for footer
  appState.lastUpdateTime = new Date(timestamp);
}

// ═══════════════════════════════════════════════════════════════════════════════
// HistoryRenderer — builds the route timeline feed
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Renders the complete history array into the feed (used on initial load).
 * @param {RouteEntry[]} history
 */
function renderFullHistory(history) {
  dom.historyFeed.innerHTML = '';
  appState.history = history;

  if (history.length === 0) {
    dom.historyFeed.appendChild(createEmptyMsg());
    updateHistoryCount(0);
    return;
  }

  // Render newest-first
  const reversed = [...history].reverse();
  reversed.forEach((entry, index) => {
    dom.historyFeed.appendChild(buildHistoryEntry(entry, index === 0));
  });

  updateHistoryCount(history.length);
}

/**
 * Prepends a single new entry to the feed (used on live updates).
 * Demotes the previous "latest" entry.
 * @param {RouteEntry} entry
 */
function prependHistoryEntry(entry) {
  // Remove empty-state message if present
  const emptyMsg = dom.historyFeed.querySelector('.history-empty');
  if (emptyMsg) emptyMsg.remove();

  // Demote previous latest
  const prevLatest = dom.historyFeed.querySelector('.history-entry--latest');
  if (prevLatest) prevLatest.classList.remove('history-entry--latest');

  // Prepend new entry
  const li = buildHistoryEntry(entry, true);
  dom.historyFeed.insertBefore(li, dom.historyFeed.firstChild);

  appState.history.push(entry);
  updateHistoryCount(appState.history.length);
}

/**
 * Builds a single history list item element.
 * @param {RouteEntry} entry
 * @param {boolean}    isLatest
 * @returns {HTMLLIElement}
 */
function buildHistoryEntry(entry, isLatest) {
  const li = document.createElement('li');
  li.className = 'history-entry' + (isLatest ? ' history-entry--latest' : '');
  li.dataset.lat = entry.lat;
  li.dataset.lng = entry.lng;

  const distText = entry.distanceFromPrev > 0
    ? `+${formatDistance(entry.distanceFromPrev)}`
    : 'Start';

  li.innerHTML = `
    <span class="history-entry__dot" aria-hidden="true"></span>
    <span class="history-entry__coords">${compactCoords(entry.lat, entry.lng)}</span>
    <div class="history-entry__meta">
      <span class="history-entry__time">${formatTime(entry.timestamp)}</span>
      <span class="history-entry__dist">${distText}</span>
    </div>
  `;

  // Click → open Maps at this past position
  li.title = 'Click to open this position in Google Maps';
  li.style.cursor = 'pointer';
  li.addEventListener('click', () => {
    chrome.tabs.create({
      url: `https://www.google.com/maps/@${entry.lat},${entry.lng},15z`,
    });
  });

  return li;
}

/** Creates the "no movement" placeholder list item. */
function createEmptyMsg() {
  const li = document.createElement('li');
  li.className = 'history-empty';
  li.textContent = 'No movement recorded yet.';
  return li;
}

/**
 * Updates the history count badge.
 * @param {number} count
 */
function updateHistoryCount(count) {
  dom.historyCount.textContent = `${count} ${count === 1 ? 'entry' : 'entries'}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// RouteStats — computes and renders the stats bar
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Recomputes and updates all route statistics from the current history array.
 * @param {RouteEntry[]} history
 */
function renderRouteStats(history) {
  if (history.length === 0) {
    dom.routeStats.classList.add('hidden');
    return;
  }

  dom.routeStats.classList.remove('hidden');

  const stops    = history.length;
  const distM    = totalDistance(history);
  const firstTs  = history[0]?.timestamp;
  const sinceStr = firstTs
    ? new Date(firstTs).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    : '—';

  dom.statStops.textContent    = stops;
  dom.statDistance.textContent = formatDistance(distM);
  dom.statDuration.textContent = sinceStr;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Status helpers
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Sets the header live/idle status indicator.
 * @param {boolean} live
 */
function setLiveStatus(live) {
  appState.isLive = live;
  dom.statusDot.classList.toggle('live', live);
  dom.statusLabel.textContent = live ? 'Live' : 'Idle';
}

// ═══════════════════════════════════════════════════════════════════════════════
// ControlsPanel — toggles + clear
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Initialises toggle switch states from stored preferences.
 * @param {{ enabled: boolean }} voicePref
 * @param {{ enabled: boolean }} notifPref
 */
function initControls(voicePref, notifPref) {
  dom.voiceCheckbox.checked = voicePref?.enabled ?? true;
  dom.notifCheckbox.checked = notifPref?.enabled ?? true;
}

/** Syncs the voice toggle state to background.js. */
dom.voiceCheckbox.addEventListener('change', () => {
  chrome.runtime.sendMessage({
    type:    'SET_VOICE_PREF',
    enabled: dom.voiceCheckbox.checked,
  }).catch(() => {});
});

/** Syncs the notification toggle state to background.js. */
dom.notifCheckbox.addEventListener('change', () => {
  chrome.runtime.sendMessage({
    type:    'SET_NOTIF_PREF',
    enabled: dom.notifCheckbox.checked,
  }).catch(() => {});
});

/** Clears history in storage, resets the feed, and updates stats. */
dom.btnClear.addEventListener('click', () => {
  const confirmed = window.confirm(
    'Clear today\'s entire route history?\nThis cannot be undone.'
  );
  if (!confirmed) return;

  chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' }, () => {
    appState.history = [];
    renderFullHistory([]);
    renderRouteStats([]);
    // Reset the live card to empty state
    dom.emptyState.classList.remove('hidden');
    dom.coordsDisplay.classList.add('hidden');
    dom.btnOpenMaps.classList.add('hidden');
    dom.positionCard.classList.remove('active');
    setLiveStatus(false);
    dom.footerLastUpdate.textContent = '—';
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// FooterUpdater — relative time ticker
// ═══════════════════════════════════════════════════════════════════════════════

/** Updates the footer "Xs ago" string every second. */
setInterval(() => {
  dom.footerLastUpdate.textContent = appState.lastUpdateTime
    ? relativeTime(appState.lastUpdateTime)
    : '—';
}, 1_000);

// ═══════════════════════════════════════════════════════════════════════════════
// StateManager — boot + live message subscription
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Loads the full application state from background.js on popup open.
 * This call re-hydrates all UI components from persisted chrome.storage data.
 */
async function loadInitialState() {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_STATE' });

    if (!response || response.status !== 'OK') {
      console.warn('[Popup] GET_STATE returned unexpected response:', response);
      return;
    }

    const { history, voicePref, notifPref } = response;

    // Restore preferences
    initControls(voicePref, notifPref);

    // Restore route history
    renderFullHistory(history);
    renderRouteStats(history);

    // Restore current position if history is non-empty
    if (history.length > 0) {
      const latest = history[history.length - 1];
      renderCurrentPosition(latest.lat, latest.lng, latest.timestamp);
    }

    dom.footerStatus.textContent = 'Monitoring Google Maps tabs…';

  } catch (err) {
    console.error('[Popup] Failed to load initial state:', err);
    dom.footerStatus.textContent = 'Error — reload the extension.';
  }
}

/**
 * Listens for live HISTORY_UPDATE messages pushed by background.js whenever
 * a new coordinate is recorded while the popup is open.
 */
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'HISTORY_UPDATE') return;

  const { entry } = message;
  if (!entry) return;

  // Update current position card
  renderCurrentPosition(entry.lat, entry.lng, entry.timestamp);

  // Prepend to history feed
  prependHistoryEntry(entry);

  // Update route stats
  renderRouteStats(appState.history);
});

// ── Boot ──────────────────────────────────────────────────────────────────────
loadInitialState();
