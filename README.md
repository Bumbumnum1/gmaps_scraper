# 📍 Google Maps Location Harvester — Chrome Extension

A **Manifest V3** Chrome Extension that monitors any Google Maps shared-location tab and fires a native desktop notification the moment the target's coordinates change.

---

## Architecture

```
gmaps_scraper/
├── manifest.json     ← Extension config (MV3)
├── harvester.js      ← Content script — coordinate extractor
├── background.js     ← Service worker — notification dispatcher
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

### Data Flow

```
Google Maps Tab
     │
     │  URL changes (/@lat,lng,Xz)
     ▼
harvester.js  ──[chrome.runtime.sendMessage]──▶  background.js
  (content script)                                 (service worker)
                                                        │
                                                        ▼
                                             chrome.notifications.create()
                                                        │
                                                        ▼
                                              Desktop Notification
                                             (click → open Maps tab)
```

---

## How It Works

### `harvester.js` (Content Script)
- Uses a **regex** `/@(-?\d+\.\d+),(-?\d+\.\d+),\d+z/` to parse the lat/lng from the live Maps URL.
- Runs a **`MutationObserver`** on `document.body` so it reacts immediately to any DOM change (SPA navigation).
- Falls back to a **`setInterval`** every 3 seconds to catch URL changes not accompanied by DOM mutations.
- **Seeds a baseline** on first load — no false notification fires on page load.
- **Cleans up** both the interval and observer on `beforeunload` to prevent memory leaks.

### `background.js` (Service Worker)
- Wakes on incoming `COORDINATE_CHANGE` messages.
- **De-duplicates** — if the same coordinate string arrives twice (race condition between observer and poller), only one notification is raised.
- **Formats coordinates** into `14.599500° N, 120.984200° E` for human readability.
- Notification **click** opens a new Google Maps tab centred on the new position and auto-dismisses the alert.

---

## Installation

1. Open Chrome and navigate to `chrome://extensions/`
2. Enable **Developer Mode** (top-right toggle)
3. Click **"Load unpacked"**
4. Select the `gmaps_scraper/` folder
5. The extension icon appears in your toolbar ✅

---

## Usage

1. Open a Google Maps **shared live location** link in any Chrome tab.
2. The content script activates automatically.
3. When the target moves and Maps updates the URL coordinates, a **desktop notification** appears within ~3 seconds.
4. Click the notification to open a new Maps tab centred on the new position.

---

## Permissions Explained

| Permission | Why it's needed |
|---|---|
| `notifications` | Create native OS-level desktop alerts |
| `tabs` | Open a new tab when the user clicks a notification |
| `scripting` | (Reserved) Allows programmatic script injection if needed |
| `host_permissions: *://www.google.com/maps/*` | Allows the content script to run inside Maps tabs |

---

## Limitations & Notes

- **Shared location must be visible in the URL.** If Google Maps renders the location without updating the URL `/@lat,lng,z` segment (e.g., inside an embedded iframe), the extension will not detect it.
- The extension is **passive and local** — no data leaves your machine.
- The Service Worker may be suspended by Chrome when idle; it wakes automatically when a message arrives.
