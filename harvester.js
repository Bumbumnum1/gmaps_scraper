/**
 * harvester.js — Content Script  (v1.3)
 * ─────────────────────────────────────────────────────────────────────────────
 * v1.3 additions:
 *   • Extracts the tracked person's NAME from the Maps info panel.
 *   • Sends a META_UPDATE message on every poll tick so battery / address /
 *     lastUpdate refresh in the popup even when coordinates don't change.
 *   • Wider regex coverage for international time strings.
 * ─────────────────────────────────────────────────────────────────────────────
 */

(() => {
  'use strict';

  // ── Constants ──────────────────────────────────────────────────────────────

  const POLL_INTERVAL_MS = 3_000;

  /**
   * Captures lat/lng from URL segments like /@14.5995,120.9842,15z or ...59m
   * Groups: [1] lat  [2] lng
   */
  const COORD_REGEX = /\/@(-?\d+\.\d+),(-?\d+\.\d+),\d+(?:\.\d+)?[a-zA-Z]/;

  // ── State ──────────────────────────────────────────────────────────────────

  let previousCoords    = null;
  let previousMetaStr   = null;   // JSON string of last sent meta, for diff detection

  // ── URL extraction ─────────────────────────────────────────────────────────

  function extractCoordsFromURL() {
    const match = window.location.href.match(COORD_REGEX);
    if (!match) return null;
    return { lat: match[1], lng: match[2] };
  }

  // ── DOM metadata extraction ────────────────────────────────────────────────

  /**
   * Walks all visible text nodes and extracts:
   *   • name       — The tracked person's display name (shown as page heading).
   *   • battery    — Integer 0–100, e.g. "30%" → 30.
   *   • lastUpdate — Relative time string, e.g. "48 min ago" / "just now".
   *   • address    — Road/place name, e.g. "Unnamed Road, Tanauan, Leyte, Philippines".
   *
   * All fields null when not found in the DOM.
   *
   * @returns {{ name: string|null, battery: number|null, lastUpdate: string|null, address: string|null }}
   */
  function extractPageMetadata() {
    const result = { name: null, battery: null, lastUpdate: null, address: null };

    // ── Collect all non-empty visible text nodes ──────────────────────────────
    const texts = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          const t   = node.textContent.trim();
          const tag = node.parentElement?.tagName?.toUpperCase();
          if (!t || tag === 'SCRIPT' || tag === 'STYLE') return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      }
    );

    let node;
    while ((node = walker.nextNode())) {
      texts.push({ text: node.textContent.trim(), el: node.parentElement });
    }

    // ── Person name ────────────────────────────────────────────────────────────
    // Strategy 1: Look for an h1 element (Maps page title = person's name).
    const h1 = document.querySelector('h1');
    if (h1) {
      const h1Text = h1.textContent.trim();
      // Exclude Maps UI headings that aren't person names.
      if (
        h1Text.length > 1 &&
        h1Text.length < 80 &&
        !/^(google maps|directions|search|explore)/i.test(h1Text)
      ) {
        result.name = h1Text;
      }
    }

    // Strategy 2: Look for an aria-label that reads like a name on the info panel.
    if (!result.name) {
      const headings = document.querySelectorAll('[role="heading"]');
      for (const el of headings) {
        const t = el.textContent.trim();
        if (t.length > 1 && t.length < 60 && !/^\d/.test(t)) {
          result.name = t;
          break;
        }
      }
    }

    // ── Battery: standalone "N%" text (1–3 digits + %) ─────────────────────────
    const batteryItem = texts.find((t) => /^\d{1,3}%$/.test(t.text));
    if (batteryItem) {
      result.battery = parseInt(batteryItem.text, 10);
    }

    // ── Last update: Maps relative-time strings ────────────────────────────────
    // Handles: "just now", "5 min ago", "2 hours ago", "48 minutes ago", "1 day ago"
    const timeItem = texts.find((t) =>
      /^(just now|\d+\s*(sec(ond)?|min(ute)?|hour|hr|day)s?\s*ago)$/i.test(t.text)
    );
    if (timeItem) {
      result.lastUpdate = timeItem.text;
    }

    // ── Address: road/place name ───────────────────────────────────────────────
    const addressItem = texts.find((t) => {
      if (t.text.length < 8) return false;
      if (!t.text.includes(',')) return false;
      if (/^(directions|nearby|hide|share|report|manage|send|open|copy)/i.test(t.text)) {
        return false;
      }
      const lower = t.text.toLowerCase();
      return (
        /\b(road|street|ave(nue)?|blvd|boulevard|lane|drive|highway|hwy|rd\.?|st\.?|barangay|brgy|purok|sitio|village|city|municipality|province|district)\b/i.test(lower) ||
        (t.text.match(/,/g)?.length ?? 0) >= 2
      );
    });
    if (addressItem) {
      result.address = addressItem.text;
    }

    return result;
  }

  // ── Message dispatch ───────────────────────────────────────────────────────

  /**
   * Sends a coordinate + metadata message to background.js.
   * @param {'COORDINATE_CHANGE'|'COORD_SEED'} type
   * @param {string} lat
   * @param {string} lng
   */
  function sendCoordMessage(type, lat, lng) {
    const meta = extractPageMetadata();
    previousMetaStr = JSON.stringify(meta);

    const payload = {
      type,
      lat,
      lng,
      timestamp: Date.now(),
      sourceURL: window.location.href,
      meta,
    };

    chrome.runtime.sendMessage(payload).catch((err) => {
      console.warn(`[Harvester] sendMessage(${type}) failed:`, err.message);
    });
  }

  /**
   * Sends a metadata-only update to background.js when the coordinates have
   * NOT changed but battery / address / lastUpdate may have refreshed.
   * This keeps the popup display current even when the target is stationary.
   */
  function sendMetaUpdateIfChanged() {
    const meta    = extractPageMetadata();
    const metaStr = JSON.stringify(meta);

    if (metaStr === previousMetaStr) return; // Nothing new — skip.
    previousMetaStr = metaStr;

    chrome.runtime.sendMessage({
      type:      'META_UPDATE',
      meta,
      timestamp: Date.now(),
    }).catch(() => {}); // Non-fatal.
  }

  // ── Core detection ─────────────────────────────────────────────────────────

  function checkForCoordinateChange() {
    const coords = extractCoordsFromURL();
    if (!coords) return;

    const coordString = `${coords.lat},${coords.lng}`;
    if (coordString === previousCoords) {
      // Coords unchanged — still check if metadata has updated.
      sendMetaUpdateIfChanged();
      return;
    }

    const isInitialReading = previousCoords === null;
    previousCoords = coordString;

    if (isInitialReading) {
      console.debug('[Harvester] Initial coordinates — sending COORD_SEED:', coordString);
      sendCoordMessage('COORD_SEED', coords.lat, coords.lng);
      return;
    }

    console.debug('[Harvester] Coordinate change detected →', coordString);
    sendCoordMessage('COORDINATE_CHANGE', coords.lat, coords.lng);
  }

  // ── Detection mechanisms ───────────────────────────────────────────────────

  const pollerHandle = setInterval(checkForCoordinateChange, POLL_INTERVAL_MS);

  const observer = new MutationObserver(checkForCoordinateChange);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: false,
    characterData: false,
  });

  checkForCoordinateChange();

  // ── Cleanup ────────────────────────────────────────────────────────────────

  window.addEventListener('beforeunload', () => {
    clearInterval(pollerHandle);
    observer.disconnect();
    console.debug('[Harvester] Cleaned up.');
  });

  console.debug('[Harvester] v1.3 loaded — polling every', POLL_INTERVAL_MS, 'ms.');
})();
