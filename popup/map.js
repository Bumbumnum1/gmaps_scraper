/**
 * map.js — Leaflet Mini-Map Controller (v1.4)
 * ─────────────────────────────────────────────────────────────────────────────
 * Initializes the local Leaflet map inside the right-hand panel.
 * Uses CartoDB Dark Matter tiles (100% free, no API key, Mapbox-like aesthetic).
 * Provides methods for popup.js to plot coordinates and polylines.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

const MapController = (() => {
  let map      = null;
  let polyline = null;
  let marker   = null;

  // Track if map has been initialized
  let isReady = false;

  const DEFAULT_ZOOM = 16;
  
  // Custom marker icon (cyan dot)
  const pulseIcon = L.divIcon({
    className: 'map-pulse-marker',
    html: '<div class="pulse-dot"></div>',
    iconSize: [20, 20],
    iconAnchor: [10, 10]
  });

  function init() {
    if (map) return;
    
    // Check if the container exists and is visible
    const container = document.getElementById('map-container');
    if (!container || container.clientWidth === 0) return;

    // Default to a null island initially
    map = L.map('map-container', {
      zoomControl: false,
      attributionControl: false
    }).setView([0, 0], DEFAULT_ZOOM);

    // Free dark theme tiles (CartoDB Dark Matter)
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      maxZoom: 19,
      subdomains: 'abcd',
    }).addTo(map);

    isReady = true;
  }

  /**
   * Redraws the entire history line and pans to the latest location.
   * @param {Array<{lat: number|string, lng: number|string}>} history 
   */
  function plotHistory(history) {
    if (!isReady) init();
    if (!isReady || history.length === 0) return;

    // Convert history to Leaflet latLng array. 
    // Note: Our history array is chronological (index 0 is oldest, or if it's prepended, index 0 is newest).
    // popup.js prepends to history, so history[0] is the LATEST location.
    const latlngs = history.map(entry => [parseFloat(entry.lat), parseFloat(entry.lng)]);
    
    // The polyline array needs to be chronological for proper drawing, but since it's just a line, 
    // reverse order or normal order doesn't change the shape.

    // 1. Draw/Update the line
    if (polyline) {
      polyline.setLatLngs(latlngs);
    } else {
      polyline = L.polyline(latlngs, {
        color: '#00d4ff', // Cyan
        weight: 3,
        opacity: 0.8,
        dashArray: '5, 5' // Dashed line
      }).addTo(map);
    }

    // 2. Draw/Update the live marker at the LATEST position (history[0])
    const latest = latlngs[0];
    if (marker) {
      marker.setLatLng(latest);
    } else {
      marker = L.marker(latest, { icon: pulseIcon }).addTo(map);
    }

    // 3. Pan and zoom
    if (latlngs.length > 1) {
      // Fit bounds to show the whole route if there's history
      map.fitBounds(polyline.getBounds(), { padding: [20, 20], maxZoom: 17 });
    } else {
      // Just center on the single point
      map.setView(latest, DEFAULT_ZOOM);
    }
  }

  /**
   * Called when the layout resizes so Leaflet recalculates tiles.
   */
  function resize() {
    if (map) map.invalidateSize();
  }

  return { init, plotHistory, resize };
})();
