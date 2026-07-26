/**
 * popup.js — Popup Dashboard Controller  (v1.3)
 * ─────────────────────────────────────────────────────────────────────────────
 * v1.3 changes:
 *   • All fields render immediately with "—" placeholders (no hidden idle state).
 *   • MetaRenderer — updates name, battery, lastUpdate, address independently
 *     of coordinate changes via META_REFRESHED messages.
 *   • renderCurrentPosition() now accepts & renders full meta payload.
 *   • loadInitialState() restores latestMeta from GET_STATE response.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Module map:
 *   StateManager   — boot + live message subscriptions
 *   CoordRenderer  — updates the coords + calls MetaRenderer
 *   MetaRenderer   — updates name / battery / address / lastUpdate chips
 *   HistoryRenderer— builds the route timeline feed
 *   RouteStats     — computes stop count, total km, session start
 *   ControlsPanel  — toggle handlers, clear button, preference sync
 *   FooterUpdater  — "Xs ago" ticker
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════════════════
// DOM References
// ═══════════════════════════════════════════════════════════════════════════════

const $ = (id) => document.getElementById(id);

const dom = {
  // Header
  statusDot:          $('status-dot'),
  statusLabel:        $('status-label'),

  // Position card — name
  targetName:         $('target-name'),

  // Coordinates
  positionCard:       $('current-position-card'),
  coordsDisplay:      $('coords-display'),
  coordLat:           $('coord-lat'),
  coordLatDir:        $('coord-lat-dir'),
  coordLng:           $('coord-lng'),
  coordLngDir:        $('coord-lng-dir'),
  coordTime:          $('coord-time'),
  btnOpenMaps:        $('btn-open-maps'),

  // Metadata chips
  metaLastUpdateText: $('meta-last-update-text'),
  metaBattery:        $('meta-battery'),
  metaBatteryText:    $('meta-battery-text'),
  batteryIcon:        $('battery-icon'),

  // Address
  addressRow:         $('address-row'),
  addressText:        $('address-text'),

  // Route stats
  routeStats:         $('route-stats'),
  statStops:          $('stat-stops'),
  statDistance:       $('stat-distance'),
  statDuration:       $('stat-duration'),

  // History
  historyFeed:        $('history-feed'),
  historyCount:       $('history-count'),

  // Controls
  voiceCheckbox:      $('voice-checkbox'),
  notifCheckbox:      $('notif-checkbox'),
  btnClear:           $('btn-clear'),

  // Footer
  footerStatus:       $('footer-status'),
  footerLastUpdate:   $('footer-last-update'),
};

// ═══════════════════════════════════════════════════════════════════════════════
// Application State
// ═══════════════════════════════════════════════════════════════════════════════

const appState = {
  history:        [],
  lastUpdateTime: null,
  isLive:         false,
};

// ═══════════════════════════════════════════════════════════════════════════════
// Utility helpers
// ═══════════════════════════════════════════════════════════════════════════════

function formatAxis(val, axis) {
  return {
    value: Math.abs(val).toFixed(6),
    dir:   val >= 0 ? (axis === 'lat' ? 'N' : 'E') : (axis === 'lat' ? 'S' : 'W'),
  };
}

function compactCoords(lat, lng) {
  const latN = parseFloat(lat), lngN = parseFloat(lng);
  return `${Math.abs(latN).toFixed(4)}°${latN >= 0 ? 'N' : 'S'}  ${Math.abs(lngN).toFixed(4)}°${lngN >= 0 ? 'E' : 'W'}`;
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

function relativeTime(date) {
  if (!date) return '—';
  const sec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (sec < 60)   return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

function formatDistance(metres) {
  return metres < 1000 ? `${metres.toFixed(0)} m` : `${(metres / 1000).toFixed(2)} km`;
}

function totalDistance(history) {
  return history.reduce((acc, e) => acc + (e.distanceFromPrev ?? 0), 0);
}

// ═══════════════════════════════════════════════════════════════════════════════
// MetaRenderer — name, battery, lastUpdate, address
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Renders all metadata fields into the position card.
 * All fields gracefully fall back to "—" when null.
 *
 * @param {{ name?: string|null, battery?: number|null, lastUpdate?: string|null, address?: string|null }} meta
 * @param {boolean} connected - Whether a Maps tab is currently active.
 */
function renderMeta(meta = {}, connected = true) {
  // ── Person name ────────────────────────────────────────────────────────────
  if (meta.name) {
    dom.targetName.textContent = meta.name;
    dom.targetName.classList.remove('idle');
  } else if (!connected) {
    dom.targetName.textContent = 'Waiting for Maps tab…';
    dom.targetName.classList.add('idle');
  } else {
    dom.targetName.textContent = 'Unknown';
    dom.targetName.classList.remove('idle');
  }

  // ── Last update chip ───────────────────────────────────────────────────────
  dom.metaLastUpdateText.textContent = meta.lastUpdate ?? '—';

  // ── Battery chip ───────────────────────────────────────────────────────────
  if (meta.battery != null) {
    dom.metaBattery.classList.remove('hidden');
    dom.metaBatteryText.textContent = `${meta.battery}%`;

    dom.metaBattery.classList.remove('bat-high', 'bat-mid', 'bat-low');
    if      (meta.battery > 50) dom.metaBattery.classList.add('bat-high');
    else if (meta.battery > 20) dom.metaBattery.classList.add('bat-mid');
    else                        dom.metaBattery.classList.add('bat-low');

    dom.batteryIcon.textContent = meta.battery <= 10 ? '🪫' : '🔋';
  } else {
    dom.metaBattery.classList.add('hidden');
  }

  // ── Address row ────────────────────────────────────────────────────────────
  if (meta.address) {
    dom.addressRow.classList.remove('hidden');
    dom.addressText.textContent = meta.address;
  } else {
    dom.addressRow.classList.add('hidden');
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// CoordRenderer — updates coordinate values in the position card
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Updates the coordinate display and associated metadata.
 *
 * @param {string} lat
 * @param {string} lng
 * @param {number} timestamp
 * @param {object} [meta]
 */
function renderCurrentPosition(lat, lng, timestamp, meta = {}) {
  const latF = formatAxis(parseFloat(lat), 'lat');
  const lngF = formatAxis(parseFloat(lng), 'lng');

  // Trigger CSS re-animation
  dom.coordsDisplay.style.animation = 'none';
  void dom.coordsDisplay.offsetWidth;
  dom.coordsDisplay.style.animation = '';

  // Remove placeholder dim once real data arrives
  dom.coordLat.classList.remove('placeholder');
  dom.coordLng.classList.remove('placeholder');

  dom.coordLat.textContent    = latF.value + '°';
  dom.coordLatDir.textContent = latF.dir;
  dom.coordLng.textContent    = lngF.value + '°';
  dom.coordLngDir.textContent = lngF.dir;
  dom.coordTime.textContent   = formatTime(timestamp);

  // Update Maps deep-link and show button
  dom.btnOpenMaps.href = `https://www.google.com/maps/@${lat},${lng},15z`;
  dom.btnOpenMaps.classList.remove('hidden');

  // Render metadata
  renderMeta(meta, true);

  // Card glow + status
  dom.positionCard.classList.add('active');
  setLiveStatus(true);
  appState.lastUpdateTime = new Date(timestamp);
}

// ═══════════════════════════════════════════════════════════════════════════════
// HistoryRenderer
// ═══════════════════════════════════════════════════════════════════════════════

function renderFullHistory(history) {
  dom.historyFeed.innerHTML = '';
  appState.history = history;

  if (history.length === 0) {
    dom.historyFeed.appendChild(createEmptyMsg());
    updateHistoryCount(0);
    if (typeof MapController !== 'undefined') MapController.plotHistory([]);
    return;
  }

  [...history].reverse().forEach((entry, i) => {
    dom.historyFeed.appendChild(buildHistoryEntry(entry, i === 0));
  });
  updateHistoryCount(history.length);
  if (typeof MapController !== 'undefined') MapController.plotHistory(history);
}

function prependHistoryEntry(entry) {
  const emptyMsg = dom.historyFeed.querySelector('.history-empty');
  if (emptyMsg) emptyMsg.remove();

  const prevLatest = dom.historyFeed.querySelector('.history-entry--latest');
  if (prevLatest) prevLatest.classList.remove('history-entry--latest');

  dom.historyFeed.insertBefore(buildHistoryEntry(entry, true), dom.historyFeed.firstChild);

  appState.history.unshift(entry); // Ensure it's prepended to state
  updateHistoryCount(appState.history.length);
  if (typeof MapController !== 'undefined') MapController.plotHistory(appState.history);
}

function buildHistoryEntry(entry, isLatest) {
  const li = document.createElement('li');
  li.className = 'history-entry' + (isLatest ? ' history-entry--latest' : '');

  const distText = entry.distanceFromPrev > 0
    ? `+${formatDistance(entry.distanceFromPrev)}`
    : 'Start';

  // Show battery in history row if captured
  const batteryBadge = entry.battery != null
    ? `<span class="history-entry__battery">${entry.battery <= 10 ? '🪫' : '🔋'}${entry.battery}%</span>`
    : '';

  li.innerHTML = `
    <span class="history-entry__dot" aria-hidden="true"></span>
    <div class="history-entry__body">
      <span class="history-entry__coords">${compactCoords(entry.lat, entry.lng)}</span>
      ${entry.address ? `<span class="history-entry__addr">${entry.address}</span>` : ''}
    </div>
    <div class="history-entry__meta">
      <span class="history-entry__time">${formatTime(entry.timestamp)}</span>
      <div class="history-entry__badges">
        <span class="history-entry__dist">${distText}</span>
        ${batteryBadge}
      </div>
    </div>
  `;

  li.title  = 'Click to open in Google Maps';
  li.style.cursor = 'pointer';
  li.addEventListener('click', () => {
    chrome.tabs.create({ url: `https://www.google.com/maps/@${entry.lat},${entry.lng},15z` });
  });

  return li;
}

function createEmptyMsg() {
  const li = document.createElement('li');
  li.className = 'history-empty';
  li.textContent = 'No movement recorded yet.';
  return li;
}

function updateHistoryCount(count) {
  dom.historyCount.textContent = `${count} ${count === 1 ? 'entry' : 'entries'}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// RouteStats
// ═══════════════════════════════════════════════════════════════════════════════

function renderRouteStats(history) {
  if (history.length === 0) {
    dom.routeStats.classList.add('hidden');
    return;
  }
  dom.routeStats.classList.remove('hidden');

  dom.statStops.textContent    = history.length;
  dom.statDistance.textContent = formatDistance(totalDistance(history));
  dom.statDuration.textContent = history[0]?.timestamp
    ? new Date(history[0].timestamp).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    : '—';
}

// ═══════════════════════════════════════════════════════════════════════════════
// Status helpers
// ═══════════════════════════════════════════════════════════════════════════════

function setLiveStatus(live) {
  appState.isLive = live;
  dom.statusDot.classList.toggle('live', live);
  dom.statusLabel.textContent = live ? 'Live' : 'Idle';
}

// ═══════════════════════════════════════════════════════════════════════════════
// ControlsPanel
// ═══════════════════════════════════════════════════════════════════════════════

function initControls(voicePref, notifPref) {
  dom.voiceCheckbox.checked = voicePref?.enabled ?? true;
  dom.notifCheckbox.checked = notifPref?.enabled ?? true;
}

dom.voiceCheckbox.addEventListener('change', () => {
  chrome.runtime.sendMessage({ type: 'SET_VOICE_PREF', enabled: dom.voiceCheckbox.checked }).catch(() => {});
});

dom.notifCheckbox.addEventListener('change', () => {
  chrome.runtime.sendMessage({ type: 'SET_NOTIF_PREF', enabled: dom.notifCheckbox.checked }).catch(() => {});
});

dom.btnClear.addEventListener('click', () => {
  if (!window.confirm("Clear today's entire route history?\nThis cannot be undone.")) return;

  chrome.runtime.sendMessage({ type: 'CLEAR_HISTORY' }, () => {
    appState.history = [];
    renderFullHistory([]);
    renderRouteStats([]);
    // Reset coords to placeholder state
    dom.coordLat.textContent    = '—';
    dom.coordLng.textContent    = '—';
    dom.coordLatDir.textContent = '';
    dom.coordLngDir.textContent = '';
    dom.coordTime.textContent   = '—';
    dom.coordLat.classList.add('placeholder');
    dom.coordLng.classList.add('placeholder');
    dom.btnOpenMaps.classList.add('hidden');
    dom.addressRow.classList.add('hidden');
    dom.metaBattery.classList.add('hidden');
    dom.metaLastUpdateText.textContent = '—';
    dom.positionCard.classList.remove('active');
    setLiveStatus(false);
    renderMeta({}, false);
    dom.footerLastUpdate.textContent = '—';
    appState.lastUpdateTime = null;
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// FooterUpdater
// ═══════════════════════════════════════════════════════════════════════════════

setInterval(() => {
  dom.footerLastUpdate.textContent = appState.lastUpdateTime
    ? relativeTime(appState.lastUpdateTime)
    : '—';
}, 1_000);

// ═══════════════════════════════════════════════════════════════════════════════
// StateManager — boot + subscriptions
// ═══════════════════════════════════════════════════════════════════════════════

async function loadInitialState() {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    if (!response || response.status !== 'OK') return;

    const { history, voicePref, notifPref, latestMeta } = response;

    if (typeof MapController !== 'undefined') MapController.init();

    initControls(voicePref, notifPref);
    renderFullHistory(history);
    renderRouteStats(history);

    if (history.length > 0) {
      const latest = history[history.length - 1];
      // Prefer latestMeta (more recent) but fall back to the entry's stored meta.
      const meta = latestMeta ?? {
        name:       null,
        battery:    latest.battery,
        lastUpdate: latest.lastUpdate,
        address:    latest.address,
      };
      renderCurrentPosition(latest.lat, latest.lng, latest.timestamp, meta);
    } else if (latestMeta) {
      // Maps tab is open but target hasn't moved — still show metadata.
      renderMeta(latestMeta, true);
    } else {
      renderMeta({}, false);
    }

    dom.footerStatus.textContent = 'Monitoring Google Maps tabs…';
  } catch (err) {
    console.error('[Popup] Failed to load initial state:', err);
    dom.footerStatus.textContent = 'Error — reload the extension.';
  }
}

// ── Live message subscriptions ────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message) => {
  if (!message?.type) return;

  switch (message.type) {

    // New coordinate logged
    case 'HISTORY_UPDATE': {
      const { entry } = message;
      if (!entry) return;
      renderCurrentPosition(entry.lat, entry.lng, entry.timestamp, {
        name:       entry.name,
        battery:    entry.battery,
        lastUpdate: entry.lastUpdate,
        address:    entry.address,
      });
      prependHistoryEntry(entry);
      renderRouteStats(appState.history);
      break;
    }

    // Metadata refreshed without coordinate change
    case 'META_REFRESHED': {
      const { meta } = message;
      if (!meta) return;
      renderMeta(meta, true);
      // If we have coords but status was idle, flip to live
      if (!appState.isLive && (meta.name || meta.lastUpdate)) {
        setLiveStatus(true);
        dom.footerStatus.textContent = 'Monitoring Google Maps tabs…';
      }
      break;
    }
  }
});

// Handle window resizing for the map layout
window.addEventListener('resize', () => {
  if (typeof MapController !== 'undefined') MapController.resize();
});

// ── Boot ──────────────────────────────────────────────────────────────────────
loadInitialState();
