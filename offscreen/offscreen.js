/**
 * offscreen.js — Offscreen Document Script
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs inside the hidden offscreen.html page which Chrome creates with the
 * AUDIO_PLAYBACK reason. This gives us a real `window` object where the
 * Web Speech API (window.speechSynthesis) is fully operational.
 *
 * Responsibility:
 *   Listen for SPEAK_COORDS messages from background.js and synthesize speech
 *   announcing the new coordinates.
 *
 * Voice Selection:
 *   On first use, we wait for the voices list to populate (speechSynthesis.onvoiceschanged).
 *   We prefer an English voice matching the user's saved voiceName preference,
 *   falling back to the first en-US voice, then the first available voice.
 * ─────────────────────────────────────────────────────────────────────────────
 */

'use strict';

// ── Voice resolution ──────────────────────────────────────────────────────────

/**
 * Returns a Promise that resolves with the full list of available SpeechSynthesis
 * voices. Handles the async nature of voice loading across browser environments.
 *
 * @returns {Promise<SpeechSynthesisVoice[]>}
 */
function getVoices() {
  return new Promise((resolve) => {
    const voices = window.speechSynthesis.getVoices();
    if (voices.length > 0) {
      resolve(voices);
      return;
    }
    // Voices load asynchronously on first call.
    window.speechSynthesis.addEventListener('voiceschanged', () => {
      resolve(window.speechSynthesis.getVoices());
    }, { once: true });
  });
}

/**
 * Selects the best available voice for speech output.
 *
 * Priority:
 *   1. User-saved voiceName (exact match)
 *   2. First en-US voice
 *   3. First English voice (any locale)
 *   4. First available voice (fallback)
 *
 * @param {string | null} preferredName - User-saved voice name, or null.
 * @returns {Promise<SpeechSynthesisVoice | null>}
 */
async function resolveVoice(preferredName) {
  const voices = await getVoices();

  if (preferredName) {
    const exact = voices.find((v) => v.name === preferredName);
    if (exact) return exact;
  }

  return (
    voices.find((v) => v.lang === 'en-US') ??
    voices.find((v) => v.lang.startsWith('en')) ??
    voices[0] ??
    null
  );
}

// ── Speech synthesis ──────────────────────────────────────────────────────────

/**
 * Formats lat/lng into a natural spoken sentence.
 *
 * @param {string} lat
 * @param {string} lng
 * @returns {string}
 */
function buildSpeechText(lat, lng) {
  const latNum   = parseFloat(lat);
  const lngNum   = parseFloat(lng);
  const latDir   = latNum >= 0 ? 'North' : 'South';
  const lngDir   = lngNum >= 0 ? 'East'  : 'West';
  const latRound = Math.abs(latNum).toFixed(4);
  const lngRound = Math.abs(lngNum).toFixed(4);

  return `Location updated. Latitude ${latRound} ${latDir}. Longitude ${lngRound} ${lngDir}.`;
}

/**
 * Cancels any in-progress speech and speaks a new utterance.
 *
 * @param {string}      lat
 * @param {string}      lng
 * @param {string|null} voiceName - User's preferred voice name from storage.
 * @returns {Promise<void>}
 */
async function speak(lat, lng, voiceName) {
  // Cancel ongoing speech to avoid queue build-up.
  window.speechSynthesis.cancel();

  const voice = await resolveVoice(voiceName);
  const text  = buildSpeechText(lat, lng);

  const utterance    = new SpeechSynthesisUtterance(text);
  utterance.voice    = voice;
  utterance.rate     = 0.92;   // Slightly slower than default for clarity
  utterance.pitch    = 1.0;
  utterance.volume   = 1.0;

  utterance.onerror = (e) => {
    console.error('[Offscreen] SpeechSynthesis error:', e.error);
  };

  window.speechSynthesis.speak(utterance);
  console.debug('[Offscreen] Speaking:', text);
}

// ── Message listener ──────────────────────────────────────────────────────────

/**
 * Listens for SPEAK_COORDS messages forwarded by background.js.
 *
 * Expected message shape:
 * {
 *   type:      'SPEAK_COORDS',
 *   lat:       string,
 *   lng:       string,
 *   voiceName: string | null,
 * }
 */
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'SPEAK_COORDS') return;

  const { lat, lng, voiceName } = message;
  if (!lat || !lng) return;

  speak(lat, lng, voiceName ?? null);
});

console.debug('[Offscreen] Voice synthesis module ready.');
