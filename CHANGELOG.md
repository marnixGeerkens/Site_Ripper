# Changelog

## v2.0.0 — The Big Rebuild

### Bug Fixes
- **CRITICAL:** Fixed global `outputDir` / `visited` state causing data corruption on concurrent jobs
- **CRITICAL:** Fixed hardcoded `/tmp/` path — now uses `os.tmpdir()` for cross-platform compatibility (Windows, macOS, Linux)
- Fixed redirect handling not consuming the response body before following
- Fixed path traversal sequences (`../`) not being sanitized from downloaded filenames
- Fixed ZIP files never being cleaned up after download — now deleted after delivery

### New Features
- **Two-panel dashboard layout** — controls on the left, live output on the right
- **Progress bar with percentage** — estimated based on discovered vs downloaded files
- **Download speed display** — rolling 5-second average in KB/s or MB/s
- **ETA calculation** — estimated time remaining based on speed and file count
- **File type filters** — toggle HTML, CSS, JS, images, fonts, video, documents
- **Parallel asset downloads** — 8 concurrent downloads per job via Semaphore (vs sequential before)
- **Link rewriting** — rewrites all HTML and CSS URLs to relative paths for offline browsing
- **Pause / Resume** — pause a crawl and resume it seamlessly
- **Stop / Cancel** — immediately terminate a running crawl
- **Post-download dashboard** — file type donut chart (Chart.js), stat breakdown, error list
- **Download history** — last 20 downloads stored in localStorage, click to reload URL
- **Settings persistence** — depth, delay, type filters, theme saved in localStorage
- **Dark / Light mode toggle** — smooth transition, preference saved
- **Keyboard shortcuts** — full keyboard control (press `?` for help modal)
- **Drag & drop URL** — drop any URL onto the window to load it
- **Paste detection** — auto-populates input when a URL is pasted outside input focus
- **Toast notifications** — non-intrusive status messages
- **Confetti animation** — celebrates successful downloads
- **Auto-fetch extras** — robots.txt, sitemap.xml, favicon.ico fetched for every site
- **SSRF protection** — blocks downloads from private/internal IP addresses
- **Configurable max pages** — prevents runaway crawls on enormous sites
- **Configurable User Agent** — Chrome, Firefox, Safari, or Googlebot
- **Depth slider** — range input (1–10) replaces the old dropdown
- **Delay slider** — range input (0–2000ms)

### Architecture Changes
- Split from single 932-line `server.js` into `server.js` + `public/` (3 files)
- All per-job state is now scoped inside `handleRip()` — no more global mutation
- Active jobs tracked in `JOBS` Map for pause/stop control
- Modular backend: separate functions for fetch, sanitize, extract, rewrite, zip
- Frontend uses ES Modules (`type="module"`)
- Settings and history abstracted into `Settings` and `History` modules

---

## v1.0.0 — Initial Release

- Single `server.js` file (932 lines)
- Basic URL crawling with configurable depth (1/2/3/5)
- Real-time SSE console output
- Custom ZIP builder (no external dependencies)
- Redirect following (5-hop limit)
- CSS asset extraction
- srcset parsing
- Domain-only crawling
- Dark cyberpunk UI with JetBrains Mono
- Auto-browser launch on startup
