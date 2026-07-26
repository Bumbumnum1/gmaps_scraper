/**
 * background.js — Service Worker  (v1.1)
 * ─────────────────────────────────────────────────────────────────────────────
 * Central controller for the Location Harvester extension.
 *
 * v1.1 responsibilities:
 *   1. Receive COORDINATE_CHANGE / COORD_SEED from harvester.js.
 *   2. Apply Haversine distance filter — reject moves < 10 metres (GPS jitter).
 *   3. Append validated entries to chrome.storage.local route history (500 cap).
 *   4. Auto-reset history when the calendar date changes (daily sessions).
 *   5. Create and manage an Offscreen Document for always-on SpeechSynthesis.
 *   6. Fire chrome.notifications desktop alerts.
 *   7. Serve popup state requests (GET_STATE, CLEAR_HISTORY, SET_VOICE_PREF,
 *      SET_NOTIF_PREF).
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════════════════
// Constants
// ═══════════════════════════════════════════════════════════════════════════════

const NOTIFICATION_ID_PREFIX  = 'gmaps-harvester-';
const DEFAULT_ZOOM            = 15;
const NOTIFICATION_ICON_URL   = 'icons/icon128.png';
const OFFSCREEN_HTML_PATH     = 'offscreen/offscreen.html';

/** Maximum number of route entries kept per daily session. */
const MAX_HISTORY_ENTRIES     = 500;

/** Minimum movement distance (metres) required to log a new entry. */
const MIN_DISTANCE_METRES     = 10;

/** chrome.storage.local key names. */
const STORAGE_KEY_HISTORY     = 'routeHistory';
const STORAGE_KEY_SESSION_DATE = 'sessionDate';
const STORAGE_KEY_VOICE_PREF  = 'voicePref';   // { enabled: bool, voiceName: string }
const STORAGE_KEY_NOTIF_PREF  = 'notifPref';   // { enabled: bool }

// ═══════════════════════════════════════════════════════════════════════════════
// In-memory runtime state
// (survives within a single SW activation; rebuilt from storage on wake)
// ═══════════════════════════════════════════════════════════════════════════════

/** Most recently stored coordinate string "<lat>,<lng>". */
let lastStoredCoords = null;

/** Notification ID → Maps URL map for click handling. */
const activeNotifications = new Map();

// ═══════════════════════════════════════════════════════════════════════════════
// Utility: Haversine distance (metres)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Calculates the great-circle distance between two coordinates in metres.
 *
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number} Distance in metres.
 */
function haversineMetres(lat1, lng1, lat2, lng2) {
  const R   = 6_371_000; // Earth radius in metres
  const φ1  = (lat1 * Math.PI) / 180;
  const φ2  = (lat2 * Math.PI) / 180;
  const Δφ  = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ  = ((lng2 - lng1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);

  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ═══════════════════════════════════════════════════════════════════════════════
// Utility: Formatting helpers
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Returns today's date string in "YYYY-MM-DD" format (local timezone).
 * @returns {string}
 */
function todayDateString() {
  return new Date().toLocaleDateString('en-CA'); // en-CA = YYYY-MM-DD
}

/**
 * Formats lat/lng into a human-readable compass string.
 * @param {string} lat
 * @param {string} lng
 * @returns {string} e.g. "14.599500° N, 120.984200° E"
 */
function formatCoords(lat, lng) {
  const latNum = parseFloat(lat);
  const lngNum = parseFloat(lng);
  return (
    `${Math.abs(latNum).toFixed(6)}° ${latNum >= 0 ? 'N' : 'S'}, ` +
    `${Math.abs(lngNum).toFixed(6)}° ${lngNum >= 0 ? 'E' : 'W'}`
  );
}

/**
 * Builds a Google Maps deep-link URL for the given coordinates.
 * @param {string} lat
 * @param {string} lng
 * @returns {string}
 */
function buildMapsURL(lat, lng) {
  return `https://www.google.com/maps/@${lat},${lng},${DEFAULT_ZOOM}z`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Storage helpers
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Reads the full route history and session date from chrome.storage.local.
 * @returns {Promise<{ history: RouteEntry[], sessionDate: string }>}
 */
async function loadStorage() {
  const data = await chrome.storage.local.get([
    STORAGE_KEY_HISTORY,
    STORAGE_KEY_SESSION_DATE,
  ]);
  return {
    history:     data[STORAGE_KEY_HISTORY]      ?? [],
    sessionDate: data[STORAGE_KEY_SESSION_DATE] ?? todayDateString(),
  };
}

/**
 * Persists the route history array and current session date.
 * @param {RouteEntry[]} history
 * @returns {Promise<void>}
 */
async function saveHistory(history) {
  await chrome.storage.local.set({
    [STORAGE_KEY_HISTORY]:      history,
    [STORAGE_KEY_SESSION_DATE]: todayDateString(),
  });
}

/**
 * Clears the route history and resets the session date.
 * @returns {Promise<void>}
 */
async function clearHistory() {
  lastStoredCoords = null;
  await chrome.storage.local.set({
    [STORAGE_KEY_HISTORY]:      [],
    [STORAGE_KEY_SESSION_DATE]: todayDateString(),
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// Daily session management
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Checks whether the stored session date differs from today.
 * If so, clears history to begin a fresh daily session.
 * @returns {Promise<void>}
 */
async function checkDailyReset() {
  const { sessionDate } = await loadStorage();
  if (sessionDate !== todayDateString()) {
    console.log('[Background] New day detected — resetting route history for fresh session.');
    await clearHistory();
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// Route entry management
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Validates, deduplicates (Haversine filter), and appends a new coordinate
 * entry to the persistent route history.
 *
 * @param {string}  lat
 * @param {string}  lng
 * @param {number}  timestamp
 * @param {boolean} isSeed  - If true, skips the distance filter (first entry).
 * @param {object}  [meta]  - Optional metadata from the DOM: { battery, lastUpdate, address }.
 * @returns {Promise<RouteEntry|null>} The appended entry, or null if filtered out.
 */
async function appendRouteEntry(lat, lng, timestamp, isSeed = false, meta = {}) {
  const latNum = parseFloat(lat);
  const lngNum = parseFloat(lng);

  const { history } = await loadStorage();

  // ── Haversine filter (skip for seed entry) ─────────────────────────────────
  let distanceFromPrev = 0;

  if (!isSeed && history.length > 0) {
    const prev = history[history.length - 1];
    distanceFromPrev = haversineMetres(
      parseFloat(prev.lat), parseFloat(prev.lng),
      latNum, lngNum
    );

    if (distanceFromPrev < MIN_DISTANCE_METRES) {
      console.debug(
        `[Background] Movement of ${distanceFromPrev.toFixed(1)}m is below ${MIN_DISTANCE_METRES}m threshold — skipped.`
      );
      return null;
    }
  }

  /** @type {RouteEntry} */
  const entry = {
    lat:              lat,
    lng:              lng,
    timestamp:        timestamp,
    distanceFromPrev: parseFloat(distanceFromPrev.toFixed(1)),
    sessionDate:      todayDateString(),
    // Metadata scraped from the Maps DOM by harvester.js
    battery:          meta.battery    ?? null,   // integer 0–100 or null
    lastUpdate:       meta.lastUpdate ?? null,   // "X min ago" string or null
    address:          meta.address    ?? null,   // road/place string or null
  };

  // ── Cap history at MAX_HISTORY_ENTRIES ────────────────────────────────────
  const updatedHistory = [...history, entry].slice(-MAX_HISTORY_ENTRIES);

  await saveHistory(updatedHistory);
  lastStoredCoords = `${lat},${lng}`;

  console.log(
    `[Background] Route entry #${updatedHistory.length} stored:`,
    `${formatCoords(lat, lng)} (+${distanceFromPrev.toFixed(0)}m)`,
    entry.address ?? '(no address)',
    entry.battery != null ? `🔋${entry.battery}%` : ''
  );

  return entry;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Offscreen Document (SpeechSynthesis host)
// ═══════════════════════════════════════════════════════════════════════════════

/** Whether the offscreen document is currently alive. */
let offscreenDocumentCreated = false;

/**
 * Ensures the offscreen document exists. Creates it if not.
 * Chrome only allows one offscreen document per extension at a time.
 *
 * @returns {Promise<void>}
 */
async function ensureOffscreenDocument() {
  if (offscreenDocumentCreated) return;

  // Check if it already exists (e.g., SW was suspended and reactivated).
  const existing = await chrome.offscreen.hasDocument();
  if (existing) {
    offscreenDocumentCreated = true;
    return;
  }

  await chrome.offscreen.createDocument({
    url:      chrome.runtime.getURL(OFFSCREEN_HTML_PATH),
    reasons:  [chrome.offscreen.Reason.AUDIO_PLAYBACK],
    justification: 'SpeechSynthesis for coordinate voice alerts',
  });

  offscreenDocumentCreated = true;
  console.log('[Background] Offscreen document created for voice synthesis.');
}

/**
 * Sends a SPEAK_COORDS message to the offscreen document, but only if
 * the user's voice preference is enabled.
 *
 * @param {string} lat
 * @param {string} lng
 * @returns {Promise<void>}
 */
async function triggerVoiceAlert(lat, lng) {
  const { [STORAGE_KEY_VOICE_PREF]: voicePref } =
    await chrome.storage.local.get(STORAGE_KEY_VOICE_PREF);

  // Default: voice is ON unless explicitly disabled.
  if (voicePref?.enabled === false) return;

  await ensureOffscreenDocument();

  chrome.runtime.sendMessage({
    type:      'SPEAK_COORDS',
    lat,
    lng,
    voiceName: voicePref?.voiceName ?? null,
  }).catch((err) => {
    // Offscreen doc may still be loading — non-fatal.
    console.warn('[Background] SPEAK_COORDS delivery failed:', err.message);
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
// Desktop Notifications
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Creates and displays a native desktop notification for a new coordinate.
 *
 * @param {string} lat
 * @param {string} lng
 * @param {number} timestamp
 * @param {object} [meta] - { battery, lastUpdate, address } from harvester.
 * @returns {Promise<void>}
 */
async function dispatchNotification(lat, lng, timestamp, meta = {}) {
  const { [STORAGE_KEY_NOTIF_PREF]: notifPref } =
    await chrome.storage.local.get(STORAGE_KEY_NOTIF_PREF);

  // Default: notifications are ON unless explicitly disabled.
  if (notifPref?.enabled === false) return;

  const notifId       = `${NOTIFICATION_ID_PREFIX}${Date.now()}`;
  const coordsDisplay = formatCoords(lat, lng);
  const mapsURL       = buildMapsURL(lat, lng);
  const timeStr       = new Date(timestamp).toLocaleTimeString();

  // Build a rich context line from available metadata.
  const contextParts = [];
  if (meta.lastUpdate) contextParts.push(`Updated ${meta.lastUpdate}`);
  if (meta.battery != null) contextParts.push(`🔋 ${meta.battery}%`);
  const contextMessage = contextParts.length
    ? contextParts.join('  ·  ')
    : `Detected at ${timeStr}`;

  // Use address as the main message if available, otherwise fall back to coords.
  const mainMessage = meta.address
    ? `${coordsDisplay}\n${meta.address}`
    : coordsDisplay;

  activeNotifications.set(notifId, mapsURL);

  chrome.notifications.create(notifId, {
    type:            'basic',
    iconUrl:         NOTIFICATION_ICON_URL,
    title:           '📍 Location Update Detected',
    message:         mainMessage,
    contextMessage,
    priority:        2,
    requireInteraction: false,
  }, (createdId) => {
    if (chrome.runtime.lastError) {
      console.error('[Background] Notification error:', chrome.runtime.lastError.message);
    } else {
      console.debug('[Background] Notification dispatched:', createdId);
    }
  });
}

// Notification click → open Maps tab
chrome.notifications.onClicked.addListener((notifId) => {
  const url = activeNotifications.get(notifId);
  if (!url) return;
  chrome.tabs.create({ url });
  chrome.notifications.clear(notifId);
  activeNotifications.delete(notifId);
});

chrome.notifications.onClosed.addListener((notifId) => {
  activeNotifications.delete(notifId);
});

// ═══════════════════════════════════════════════════════════════════════════════
// Central Message Handler
// ═══════════════════════════════════════════════════════════════════════════════

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type) return false;

  // Route all async handling through a self-invoking async wrapper so we can
  // use await while still returning true to keep the channel open.
  (async () => {
    switch (message.type) {

      // ── From harvester.js: first-ever coordinate read ──────────────────────
      case 'COORD_SEED': {
        const { lat, lng, timestamp, meta = {} } = message;
        if (!lat || !lng) break;

        // Store the seed entry (skips distance filter), preserving meta.
        const entry = await appendRouteEntry(lat, lng, timestamp, true, meta);
        if (entry) {
          chrome.runtime.sendMessage({ type: 'HISTORY_UPDATE', entry }).catch(() => {});
        }
        sendResponse({ status: 'SEEDED' });
        break;
      }

      // ── From harvester.js: position changed ───────────────────────────────
      case 'COORDINATE_CHANGE': {
        const { lat, lng, timestamp, meta = {} } = message;
        if (!lat || !lng || isNaN(parseFloat(lat)) || isNaN(parseFloat(lng))) {
          sendResponse({ status: 'INVALID' });
          break;
        }

        // Append to route (applies Haversine filter), passing meta along.
        const entry = await appendRouteEntry(lat, lng, timestamp, false, meta);

        if (!entry) {
          sendResponse({ status: 'FILTERED' });
          break;
        }

        // Parallel: desktop notification + voice alert.
        await Promise.allSettled([
          dispatchNotification(lat, lng, timestamp, meta),
          triggerVoiceAlert(lat, lng),
        ]);

        // Notify popup if open — include full entry (with meta).
        chrome.runtime.sendMessage({
          type:  'HISTORY_UPDATE',
          entry,
        }).catch(() => {});

        sendResponse({ status: 'OK' });
        break;
      }

      // ── From popup.js: request current state ──────────────────────────────
      case 'GET_STATE': {
        const { history } = await loadStorage();
        const stored = await chrome.storage.local.get([
          STORAGE_KEY_VOICE_PREF,
          STORAGE_KEY_NOTIF_PREF,
          'latestMeta',
        ]);

        sendResponse({
          status:     'OK',
          history,
          voicePref:  stored[STORAGE_KEY_VOICE_PREF] ?? { enabled: true, voiceName: null },
          notifPref:  stored[STORAGE_KEY_NOTIF_PREF] ?? { enabled: true },
          latestMeta: stored['latestMeta']           ?? null,
        });
        break;
      }


      // ── From popup.js: clear all history ─────────────────────────────────
      case 'CLEAR_HISTORY': {
        await clearHistory();
        sendResponse({ status: 'CLEARED' });
        break;
      }

      // ── From popup.js: update voice preference ────────────────────────────
      case 'SET_VOICE_PREF': {
        await chrome.storage.local.set({
          [STORAGE_KEY_VOICE_PREF]: {
            enabled:   message.enabled   ?? true,
            voiceName: message.voiceName ?? null,
          },
        });
        sendResponse({ status: 'OK' });
        break;
      }

      // ── From popup.js: update notification preference ─────────────────────
      case 'SET_NOTIF_PREF': {
        await chrome.storage.local.set({
          [STORAGE_KEY_NOTIF_PREF]: { enabled: message.enabled ?? true },
        });
        sendResponse({ status: 'OK' });
        break;
      }

      // ── From harvester.js: metadata refreshed (no coord change) ──────────
      case 'META_UPDATE': {
        const { meta = {}, timestamp } = message;

        // Persist latest meta so popup can read it on next GET_STATE.
        await chrome.storage.local.set({ latestMeta: { ...meta, timestamp } });

        // Forward to popup if it's open — non-fatal if closed.
        chrome.runtime.sendMessage({
          type: 'META_REFRESHED',
          meta,
          timestamp,
        }).catch(() => {});

        sendResponse({ status: 'OK' });
        break;
      }

      default:
        console.warn('[Background] Unknown message type:', message.type);

    }
  })();

  return true; // Keep message channel open for async sendResponse.
});

// ═══════════════════════════════════════════════════════════════════════════════
// Service Worker Lifecycle
// ═══════════════════════════════════════════════════════════════════════════════

self.addEventListener('install', () => {
  console.log('[Background] Service Worker v1.1 installed.');
  self.skipWaiting();
});

self.addEventListener('activate', async () => {
  console.log('[Background] Service Worker v1.1 activated.');
  // Check for a new calendar day and reset history if needed.
  await checkDailyReset();
  // Pre-create the offscreen document so first voice alert is instant.
  await ensureOffscreenDocument();
});

// ═══════════════════════════════════════════════════════════════════════════════
// Action Button Click (Floating Window Mode)
// ═══════════════════════════════════════════════════════════════════════════════

let popupWindowId = null;

chrome.action.onClicked.addListener(async () => {
  // If the window is already open, just focus it
  if (popupWindowId !== null) {
    try {
      await chrome.windows.update(popupWindowId, { focused: true });
      return;
    } catch (e) {
      // Window was closed by user, proceed to recreate it
      popupWindowId = null;
    }
  }

  // Create a new floating mini-window
  const popupUrl = chrome.runtime.getURL('popup/popup.html');
  const win = await chrome.windows.create({
    url: popupUrl,
    type: 'popup',
    width: 800,
    height: 680,
    focused: true,
  });

  popupWindowId = win.id;
});

// Clear the tracked window ID if the user closes it
chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === popupWindowId) {
    popupWindowId = null;
  }
});

