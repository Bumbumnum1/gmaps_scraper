/**
 * harvester.js — Content Script  (v1.1)
 * ─────────────────────────────────────────────────────────────────────────────
 * Injected into every Google Maps tab matching the host pattern in manifest.json.
 *
 * v1.1 changes:
 *   • On the initial coordinate read, fires a COORD_SEED message in ADDITION
 *     to seeding the local previousCoords baseline. This allows background.js
 *     to store entry #1 in the route history and lets the popup display the
 *     current position immediately without requiring movement first.
 *
 * Strategy: URL Polling + MutationObserver
 *   Google Maps embeds the map centre in the URL as:
 *     /@<lat>,<lng>,<zoom>z
 *   This segment updates whenever the map re-centres on the tracked target.
 *
 * Memory-Leak Prevention:
 *   • Single setInterval handle — cleared on beforeunload.
 *   • MutationObserver disconnected on beforeunload.
 * ─────────────────────────────────────────────────────────────────────────────
 */

(() => {
  'use strict';

  // ── Constants ──────────────────────────────────────────────────────────────

  /** Polling cadence when no DOM mutation is detected. */
  const POLL_INTERVAL_MS = 3_000;

  /**
   * Captures lat/lng from Google Maps URL segments like:
   *   /@14.5995,120.9842,15z   or   /@-33.8688,151.2093,14.5z
   *
   * Groups:
   *   [1] latitude  — signed decimal
   *   [2] longitude — signed decimal
   */
  const COORD_REGEX = /\/@(-?\d+\.\d+),(-?\d+\.\d+),\d+(?:\.\d+)?z/;

  // ── State ──────────────────────────────────────────────────────────────────

  /** Last seen coordinate string "<lat>,<lng>". Null until first read. */
  let previousCoords = null;

  // ── Helpers ────────────────────────────────────────────────────────────────

  /**
   * Parses the current URL for Google Maps coordinates.
   *
   * @returns {{ lat: string, lng: string } | null}
   */
  function extractCoordsFromURL() {
    const match = window.location.href.match(COORD_REGEX);
    if (!match) return null;
    return { lat: match[1], lng: match[2] };
  }

  /**
   * Sends a typed message to background.js, swallowing non-fatal errors
   * that occur when the service worker is temporarily suspended.
   *
   * @param {'COORDINATE_CHANGE'|'COORD_SEED'} type
   * @param {string} lat
   * @param {string} lng
   */
  function sendCoordMessage(type, lat, lng) {
    /** @type {CoordinateMessage} */
    const payload = {
      type,
      lat,
      lng,
      timestamp: Date.now(),
      sourceURL: window.location.href,
    };

    chrome.runtime.sendMessage(payload).catch((err) => {
      // Non-fatal: service worker may have been suspended between polls.
      console.warn(`[Harvester] sendMessage(${type}) failed:`, err.message);
    });
  }

  // ── Core detection ─────────────────────────────────────────────────────────

  /**
   * Reads the current URL, compares to last known state, and forwards any
   * change (or first-ever reading) to background.js.
   */
  function checkForCoordinateChange() {
    const coords = extractCoordsFromURL();
    if (!coords) return; // URL doesn't have a coordinate segment yet.

    const coordString = `${coords.lat},${coords.lng}`;

    if (coordString === previousCoords) return; // No change.

    const isInitialReading = previousCoords === null;
    previousCoords = coordString;

    if (isInitialReading) {
      // v1.1: Emit COORD_SEED so background stores entry #1 and popup can
      //       show the current position before any movement happens.
      console.debug('[Harvester] Initial coordinates — sending COORD_SEED:', coordString);
      sendCoordMessage('COORD_SEED', coords.lat, coords.lng);
      return;
    }

    console.debug('[Harvester] Coordinate change detected →', coordString);
    sendCoordMessage('COORDINATE_CHANGE', coords.lat, coords.lng);
  }

  // ── Detection mechanisms ───────────────────────────────────────────────────

  /** Interval-based fallback — catches SPA navigations not paired with DOM mutations. */
  const pollerHandle = setInterval(checkForCoordinateChange, POLL_INTERVAL_MS);

  /**
   * MutationObserver — reacts faster than the interval by firing on any
   * DOM sub-tree change that accompanies a Maps URL pushState update.
   */
  const observer = new MutationObserver(checkForCoordinateChange);

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: false,
    characterData: false,
  });

  // Seed immediately so previousCoords is populated before any mutation fires.
  checkForCoordinateChange();

  // ── Cleanup ────────────────────────────────────────────────────────────────

  window.addEventListener('beforeunload', () => {
    clearInterval(pollerHandle);
    observer.disconnect();
    console.debug('[Harvester] Cleaned up — interval and observer stopped.');
  });

  console.debug('[Harvester] v1.1 loaded — polling every', POLL_INTERVAL_MS, 'ms.');
})();
