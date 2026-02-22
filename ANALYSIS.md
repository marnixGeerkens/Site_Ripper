# ANALYSIS.md — Site Ripper Reconnaissance Report

## Executive Summary

Site Ripper is a single-file Node.js web application (~932 lines) that allows users to
download entire websites as ZIP archives. It has a solid foundation — clean dark UI,
working SSE real-time updates, a custom ZIP builder — but has significant architectural
issues, missing features, and critical bugs that need addressing before the rebuild.

---

## Current Tech Stack

| Layer         | Technology                                      |
|---------------|-------------------------------------------------|
| Runtime       | Node.js (built-in modules only)                 |
| HTTP Server   | Node.js `http` module (no Express/Fastify)      |
| Frontend      | Vanilla HTML/CSS/JS (embedded in template literal) |
| Fonts         | JetBrains Mono, Space Grotesk, DM Sans (Google) |
| Compression   | Node.js built-in `zlib` (deflateRawSync)        |
| ZIP Format    | Custom implementation using raw Buffer ops      |
| Real-time     | Server-Sent Events (SSE) via EventSource        |
| Dependencies  | **Zero** — 100% Node.js built-ins               |
| Build System  | None — run directly with `node server.js`       |

---

## Current Features

### Working Features
1. **URL Input** — Basic input with URL validation (`new URL()`)
2. **Crawl Depth** — Dropdown: 1, 2, 3, or 5 levels
3. **Request Delay** — Configurable ms delay between requests (0–5000ms)
4. **Page Crawling** — Recursive depth-based HTML crawling
5. **Asset Extraction** — Finds `src`, `href`, `data-src`, `poster`, `content` attrs via regex
6. **CSS Parsing** — Extracts `url()` references from stylesheets
7. **srcset Parsing** — Handles responsive image srcset attributes
8. **Domain Filtering** — Only crawls internal pages (same domain + subdomains)
9. **Redirect Following** — Follows 301/302/303/307/308 (up to 5 hops)
10. **ZIP Creation** — Custom ZIP builder, no external deps
11. **Real-time Console** — SSE stream shows pages/assets/errors live
12. **Stats Panel** — Pages, Assets, Errors, Size counters
13. **Download Button** — Appears when complete, triggers ZIP download
14. **Enter Key** — Submit with Enter
15. **Browser Auto-launch** — Opens browser on startup
16. **Responsive Design** — Basic mobile breakpoint at 600px

### Asset Types Supported
Images: jpg, jpeg, png, gif, svg, webp, ico, avif
Stylesheets: css (with recursive asset extraction)
Scripts: js
Fonts: woff, woff2, ttf, eot, otf
Media: mp4, webm, mp3, ogg
Documents: pdf

---

## Current Architecture

```
server.js (932 lines, single file)
│
├── const HTML = `...` (lines 10–549)
│   ├── <style> — 350 lines of embedded CSS
│   ├── <body> — UI markup
│   └── <script> — Client-side JS (SSE listener, stats, log)
│
├── Crawler Engine (lines 551–874)
│   ├── fetchUrlRaw()    — HTTP/HTTPS client with redirect following
│   ├── sanitize()       — URL → safe file path conversion
│   ├── resolveUrl()     — Relative → absolute URL resolution
│   ├── extractFromHtml()— Regex-based HTML asset/page extraction
│   ├── extractFromCss() — CSS url() pattern extraction
│   ├── createZip()      — Custom ZIP builder (Buffer manipulation)
│   ├── crc32()          — CRC32 checksum for ZIP integrity
│   ├── handleRip()      — SSE endpoint handler (orchestrates crawl)
│   │   ├── downloadAsset() — Fetches + saves individual assets
│   │   └── crawl()         — Recursive page crawler
│   └── sleep()          — Promise-based delay
│
└── HTTP Server (lines 877–931)
    ├── GET /            → Serves embedded HTML
    ├── GET /api/rip     → SSE crawl stream
    └── GET /download/:id → Serves completed ZIP file
```

**Request Flow:**
```
Browser → GET /api/rip?url=...&depth=...&delay=...
       ← SSE stream: {type:'page'} {type:'asset'} {type:'error'} {type:'done'}
Browser → GET /download/:jobId
       ← ZIP file download
```

---

## UI/UX Assessment

### What's Good
- Dark cyberpunk aesthetic is on-brand and visually appealing
- JetBrains Mono font is appropriate for a developer tool
- Console output panel feels authentic and informative
- Color-coded log lines (green=success, red=error, blue=asset, dim=info) work well
- macOS-style window dots are a nice touch
- Grid background with noise overlay adds depth without being distracting
- Fade-up animations on load are smooth and subtle
- Glow effect on the accent button is satisfying

### What's Bad
- **Single column, 720px max-width** — wastes screen space on desktop
- **No progress percentage** — indeterminate bar gives no sense of completion
- **No ETA** — user has no idea how long it'll take
- **No pause/stop button** — can't cancel a running rip
- **No file type filters** — can't exclude videos or other large files
- **Empty state after reset** — console shows nothing useful on re-run start
- **Stats panel is minimal** — just 4 numbers, no breakdown by type
- **Download button only after completion** — no partial download option
- **No onboarding** — new users don't know what settings to use
- **Options are sparse** — only depth + delay, no other config
- **No URL history** — have to retype URLs every time

---

## Code Quality Assessment

### Positives
- Zero dependencies is impressive and a genuine feature
- Clean variable names and function names
- Good use of modern JS (async/await, Set, Map, URL API)
- SSE implementation is clean
- CRC32 implementation is correct
- Redirect following is properly implemented

### Problems

#### CRITICAL BUGS

1. **Global State Race Condition (lines 553–555)**
   ```js
   const visited = new Set();      // GLOBAL — shared across all requests!
   const downloadedFiles = new Map(); // GLOBAL — never used, always empty
   let outputDir = "";             // GLOBAL — clobbered by concurrent requests!
   ```
   If two users hit the server simultaneously, `outputDir` gets overwritten and
   files from one job end up mixed into another. The `visited` and `downloadedFiles`
   globals are never even used (the handler uses local `localVisited` and `localFiles`
   instead), suggesting they were leftover from a refactor.

2. **Windows Path Bug (line 780)**
   ```js
   outputDir = path.join("/tmp", "siterip_" + jobId);
   ```
   `/tmp` doesn't exist on Windows. The app says it runs on Windows but writes
   to a Unix path. This will fail silently or crash on Windows.

3. **No Link Rewriting**
   Downloaded HTML still contains absolute URLs. The "downloaded site" won't
   work offline — all links point back to the live internet.

#### Medium Issues

4. **Memory Bomb for Large Sites**
   All file buffers are stored in `localFiles` array in RAM, then passed to
   `createZip()` which concatenates them all into one giant Buffer. A 500MB
   site will require ~1GB+ of RAM to ZIP.

5. **Sequential Crawling**
   Assets and pages are downloaded one at a time with `await`. For a site with
   500 assets, this means 500 sequential requests. With 200ms delay, that's 100
   seconds minimum just for the delay, plus actual download time.

6. **No ZIP Cleanup**
   ZIP files in `/tmp` are never deleted. Each rip job leaves a ZIP file on disk
   that grows forever.

7. **No Concurrency Control**
   If a user runs multiple rips, each one spawns its own async chain. No limit
   on concurrent requests to the target server.

8. **Silent Error Swallowing**
   Many catch blocks just `send({ type: 'error' })` without any retry or recovery.

9. **No Timeout on Entire Job**
   A large site crawl could run forever. No global job timeout.

#### Minor Issues

10. CSS extraction runs `extractFromCss` on EVERY asset that has `contentType.includes("css")`
    or `localPath.endsWith(".css")` — but the CSS assets themselves may not have been
    rewritten, so relative URLs in CSS may resolve incorrectly.

11. The `extractFromHtml` function uses a single regex for all `src/href/data-src/poster/content`
    attributes. The `content` attribute on `<meta>` tags can contain non-URL values that
    will cause spurious "error" events.

12. No handling of `<base>` tags in HTML, which can change relative URL resolution.

13. User-Agent is hardcoded as Chrome 120, can't be customized.

---

## Performance Bottlenecks

1. **Sequential I/O** — Single file downloaded at a time (no parallelism)
2. **Disk write + read** — Files written to disk, then read back into RAM for ZIP
3. **In-memory ZIP** — Entire ZIP built in RAM before writing
4. **Synchronous ZIP build** — `zlib.deflateRawSync()` is synchronous, blocks event loop
5. **No streaming** — Can't send partial ZIP; must complete entire crawl first
6. **Regex on full HTML** — Runs multiple regexes over full HTML on every page

---

## Missing Features (vs. Requirements)

### Core Missing
- [ ] Link rewriting for offline browsing
- [ ] Percentage progress bar (not just indeterminate)
- [ ] Download speed display
- [ ] ETA display
- [ ] File type filter toggles (include/exclude images, CSS, JS, fonts, video)
- [ ] Pause/Resume functionality
- [ ] Stop button

### Advanced Missing
- [ ] Site map visualization (tree/graph)
- [ ] Size estimation before download
- [ ] Download queue (batch multiple sites)
- [ ] Preview mode (iframe preview before saving)
- [ ] Selective download (file tree with checkboxes)
- [ ] Duplicate file detection and reporting
- [ ] Custom user agent string
- [ ] Authentication support (basic auth, cookies)
- [ ] Download history (localStorage)
- [ ] Export/import settings profiles
- [ ] Keyboard shortcuts
- [ ] Dark/light mode toggle
- [ ] CORS proxy configuration
- [ ] robots.txt and sitemap.xml fetching

### UX Missing
- [ ] Drag & drop URL
- [ ] Paste detection / auto-start
- [ ] Toast notifications
- [ ] Sound effects (toggleable)
- [ ] Confetti on completion
- [ ] Empty states
- [ ] Onboarding tooltips
- [ ] Download dashboard with charts

---

## Security Concerns

1. **Server-Side Request Forgery (SSRF)** — The `/api/rip` endpoint will fetch any URL
   including internal network addresses (192.168.x.x, 10.x.x.x, localhost). Should
   block private IP ranges.

2. **No Rate Limiting** — Endpoint has no rate limiting; easily abused if exposed.

3. **Path Traversal Risk** — `sanitize()` replaces `<>:"|?*` but may not handle all
   path traversal sequences (e.g., `../`) on all platforms.

4. **No Input Validation** — `depth` and `delay` params taken directly without bounds
   checking beyond `parseInt()`. A depth of 999 could run indefinitely.

5. **ZIP Slip Risk** — Filenames inside the ZIP aren't fully sanitized for path
   traversal when extracted by end-users (depends on their ZIP tool).

---

## Architecture Decision: Server vs. Pure Frontend

The current Node.js server approach is the **correct choice** despite the requirements
mentioning "pure frontend." Here's why:

- **CORS** blocks browsers from fetching arbitrary websites cross-origin
- A pure browser app can ONLY download sites that send `Access-Control-Allow-Origin: *`
- That's maybe 5% of the web (mostly CDNs and public APIs)
- CORS proxy services (allorigins.win, corsproxy.io) work for HTML but often can't
  relay binary assets (images, fonts, files) and are unreliable
- The Node.js server completely bypasses CORS and downloads 100% of any site

**Recommendation:** Keep the server-side approach but dramatically improve:
- The frontend (full redesign)
- The backend engine (parallel downloads, link rewriting, streaming)
- Add CORS proxy as a fallback option for users who can't run the server

---

## Proposed Architecture for Rebuild

```
Site Ripper v2
│
├── server.js              — HTTP server (cleaned up, modular)
├── public/
│   ├── index.html         — Main app shell
│   ├── css/
│   │   └── styles.css     — Extracted CSS (not embedded)
│   └── js/
│       ├── app.js         — Main app controller
│       ├── crawler.js     — SSE client + state management
│       ├── ui.js          — UI components and rendering
│       ├── history.js     — localStorage history management
│       └── charts.js      — Stats visualization
└── lib/
    ├── crawler.js         — Server-side crawl engine
    ├── zip.js             — ZIP builder (streaming)
    ├── sanitize.js        — URL/path sanitization
    └── rewrite.js         — Link rewriting engine
```

---

## Summary Scores

| Category         | Current | Target |
|------------------|---------|--------|
| Features         | 3/10    | 9/10   |
| Code Quality     | 5/10    | 9/10   |
| Performance      | 3/10    | 7/10   |
| UI/UX Design     | 6/10    | 9/10   |
| Reliability      | 4/10    | 8/10   |
| Security         | 3/10    | 7/10   |

**Overall: Promising foundation, needs a complete rethink of architecture and a massive
feature expansion. The zero-dependency approach is a strength worth preserving.**
