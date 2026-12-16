# Mobile and offline testing guide

> **Note (3.1):** written for 3.0 and only partly refreshed. Where it disagrees with `FEATURE_COMPLETION_MATRIX_3.1.md`, `KNOWN_LIMITATIONS_3.1.md` or `docs/BILLING.md`, those win.

## What exists
* Responsive shell: bottom navigation under 860 px, large touch targets, no horizontal scroll (checked at 390 px in Chromium).
* **Field view** (Jobs → "Field"): assigned jobs, checklist tasks, per-job timer, notes, offline queue indicator, conflict list with explicit resolution, photo upload (**online only**).
* PWA: `manifest.webmanifest`, service worker `sw.js` (app shell cache), IndexedDB store `sitebid-offline` (`ops` queue, `kv` cache).

## Offline test matrix (what was actually run)
| # | Step | Result |
|---|---|---|
| 1 | Open field view online → jobs and tasks cached | pass (e2e) |
| 2 | Go offline (browser offline mode) → banner shown | pass (e2e) |
| 3 | Tick a task offline → shown as pending/queued | pass (e2e) |
| 4 | Another user edits the same task meanwhile | simulated by a direct API edit in e2e |
| 5 | Reconnect → queue replays through `/sync/push` | pass (e2e + API test: idempotent replays, same client op id is applied once) |
| 6 | Stale edit → **visible conflict**, not overwritten | pass (e2e + API) |
| 7 | User chooses "Apply my change" | pass (e2e); API also offers `keep_server` and `merged`; those paths have no dedicated test |
| 8 | Service worker registered | pass (e2e) |
Not tested: cold start while offline for non-cached screens, long offline periods, multiple tabs, storage quota exhaustion, iOS Safari/Android Chrome, background sync, photos offline (not implemented), schema migration of the IndexedDB store across versions. Therefore "full offline support" is **not** claimed.

## Manual test on a real phone (recommended before pilot)
1. Serve the app over HTTPS (service workers and camera need a secure context; `localhost` is exempt on the same machine only).
2. Sign in as a user with the Field Technician role; open Jobs → Field; allow camera when prompted for photos.
3. Switch the phone to airplane mode; tick tasks, run a timer; confirm the pending counter.
4. Edit the same task from a desktop; reconnect the phone; confirm the conflict appears and resolve it.
5. Record device, OS, browser, and any failures; do not rely on the Chromium results above for other browsers.
