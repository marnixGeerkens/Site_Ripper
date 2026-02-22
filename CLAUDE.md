# CLAUDE.md — Site Ripper Ultimate

## Project Overview

Site Ripper is a Node.js web application that lets users download entire websites —
all HTML pages, CSS, JavaScript, images, fonts, videos, and documents — packaged
into a single ZIP archive. It runs as a local server (bypassing CORS entirely) with
a professional dark-themed web UI featuring real-time download progress.

**Run it:** `node server.js` — opens browser automatically at http://localhost:3847

---

## Tech Stack

### Current (v1)
- Node.js HTTP server (built-in modules only, zero npm deps)
- Vanilla HTML/CSS/JS embedded in server.js template literal
- Custom ZIP builder using zlib + raw Buffer manipulation
- Server-Sent Events (SSE) for real-time progress streaming

### Planned (v2)
- Node.js HTTP server (still zero npm deps — keep this superpower)
- Separated frontend files served statically from `/public/`
- Modular backend in `/lib/`
- CDN-loaded: JSZip (fallback client-side zipping), Chart.js (stats)
- Google Fonts: JetBrains Mono (monospace) + Space Grotesk (display)

---

## Architecture

```
HTTP Request Flow:
Browser → GET /            → Serves /public/index.html
Browser → GET /api/rip     → SSE stream (crawl + download events)
Browser → GET /download/:id → Serves completed .zip file

Crawl Engine Flow:
handleRip()
  ├── crawl(url, depth=0)
  │   ├── fetchUrlRaw(url)          ← HTTP/HTTPS with redirect following
  │   ├── extractFromHtml(html)     ← Regex: finds assets + linked pages
  │   ├── rewriteLinks(html)        ← NEW: rewrites absolute → relative
  │   ├── downloadAsset(assetUrl)   ← For each asset found
  │   │   └── extractFromCss(css)   ← Recursive CSS asset extraction
  │   └── crawl(linkedPage, depth+1) ← Recurse for linked pages
  └── createZip(files) → write to /tmp → serve via /download/:id
```

---

## File Structure

```
Site Ripper/
│
├── server.js              ← Main HTTP server + embedded frontend (v1)
│
├── ANALYSIS.md            ← Reconnaissance report (read this first)
├── CLAUDE.md              ← This file
├── README.md              ← User-facing documentation
├── CHANGELOG.md           ← Version history
├── CONTRIBUTING.md        ← Contributor guide
├── .gitignore             ← Git ignore rules
│
└── [PLANNED v2 structure]
    ├── public/
    │   ├── index.html     ← App shell
    │   ├── css/
    │   │   └── styles.css ← All CSS (extracted from server.js)
    │   └── js/
    │       ├── app.js     ← Boot, event wiring, global state
    │       ├── crawler.js ← SSE client, crawl state machine
    │       ├── ui.js      ← DOM manipulation, component renders
    │       ├── history.js ← localStorage history CRUD
    │       └── charts.js  ← Post-download stats visualization
    └── lib/
        ├── crawler.js     ← Server-side crawl orchestrator
        ├── fetcher.js     ← HTTP client (fetchUrlRaw + rate limiting)
        ├── extractor.js   ← HTML/CSS asset & link extraction
        ├── rewriter.js    ← Link rewriting (absolute → relative)
        ├── sanitize.js    ← URL → safe file path conversion
        └── zip.js         ← ZIP builder (streaming, chunked)
```

---

## Key Design Decisions

### 1. Server-Side Architecture (Not Pure Frontend)
CORS prevents browsers from fetching arbitrary websites. A server-side approach
downloads 100% of any site without restrictions. CORS proxies are unreliable for
binary assets. The Node.js server IS the right choice here.

### 2. Zero External Dependencies
No npm install required — just `node server.js`. This is a feature, not a
limitation. Preserving this for the core server. CDN libs OK for frontend.

### 3. Server-Sent Events over WebSockets
SSE is simpler (built on HTTP), auto-reconnects, and is sufficient for one-way
server→client streaming. WebSockets would add complexity for no benefit here.

### 4. Custom ZIP Builder
The custom ZIP builder avoids all npm dependencies. It works correctly for files
under 4GB. Keeping it. May add streaming variant for large sites.

### 5. Cross-Platform Temp Directory
Use `os.tmpdir()` instead of hardcoded `/tmp/` to support Windows, macOS, Linux.

---

## Development Guidelines

### Code Style
- **Language:** Modern ES6+ (async/await, destructuring, spread, optional chaining)
- **Comments:** Explain *why*, not *what*. Add section headers for major blocks.
- **Naming:** camelCase for variables/functions, UPPER_SNAKE for constants
- **Functions:** Single responsibility. If a function is > 50 lines, split it.
- **Error Handling:** Always catch + send SSE error event. Never let errors silently fail.

### CSS
- CSS custom properties (variables) for all colors, sizes, radii
- Dark mode by default. Light mode via `[data-theme="light"]` on `<html>`
- BEM-ish naming: `.block`, `.block__element`, `.block--modifier`
- No utility-class frameworks (Tailwind adds build complexity)
- All animations via CSS transitions/keyframes, not JS

### Architecture Rules
- Frontend JS is vanilla ES modules — no bundler required
- Backend modules use CommonJS (`require`) for Node.js compatibility
- No global mutable state in the server — all state is per-request (job-scoped)
- Each job gets a unique `jobId` and a scoped `outputDir` in OS temp

### Performance
- Parallel asset downloads (max 8 concurrent per job)
- Streaming ZIP creation for large sites
- Use `os.tmpdir()` for temp files
- Stream ZIP to client instead of reading entire file into RAM

### Accessibility
- Semantic HTML (proper heading hierarchy, landmark regions)
- All interactive elements keyboard-accessible
- ARIA labels on icon-only buttons
- Color not used as the only differentiator
- Focus indicators visible (custom styled, not removed)

---

## Commands

```bash
# Run the server
node server.js

# The app auto-opens at http://localhost:3847
# Press Ctrl+C to stop
```

---

## Known Issues & TODOs

### Critical Bugs (Fix First)
- [x] IDENTIFIED: Global `visited`, `downloadedFiles`, `outputDir` (race condition)
- [x] IDENTIFIED: Windows `/tmp` path doesn't exist
- [ ] FIX: Move all state into per-request scope
- [ ] FIX: Use `os.tmpdir()` for cross-platform temp paths
- [ ] FIX: Clean up old ZIP files (add cleanup job or TTL)

### Core Features To Add
- [ ] Link rewriting (absolute URLs → relative paths in downloaded HTML/CSS)
- [ ] Percentage progress bar (estimate based on pages found vs downloaded)
- [ ] Download speed (bytes/sec) display
- [ ] ETA calculation
- [ ] File type filter toggles (images, CSS, JS, fonts, video, documents)
- [ ] Pause/Resume (requires job state machine)
- [ ] Stop/Cancel button
- [ ] CORS proxy fallback option

### Advanced Features To Add
- [ ] Site map tree visualization
- [ ] Pre-crawl size estimation
- [ ] Download queue (multiple sites)
- [ ] Iframe preview of downloaded site
- [ ] File tree with selective download checkboxes
- [ ] Duplicate detection + dedup reporting
- [ ] Custom User-Agent input
- [ ] Basic auth support (user:pass in URL or dialog)
- [ ] Cookie-based auth (paste cookie header)
- [ ] Download history (localStorage, last 50 downloads)
- [ ] Settings profiles (save/load configurations)
- [ ] Keyboard shortcuts panel

### UX Enhancements
- [ ] Drag & drop URL onto window
- [ ] Auto-detect paste, focus input
- [ ] Toast notification system
- [ ] Optional sound effects (completion chime, error buzz)
- [ ] Confetti animation on successful completion
- [ ] Onboarding tooltip tour (first visit)
- [ ] Empty state illustrations

### Post-Download Dashboard
- [ ] File type breakdown (pie/donut chart)
- [ ] Size breakdown by type (bar chart)
- [ ] Site structure tree view (collapsible)
- [ ] Broken/failed links list
- [ ] External vs internal resources count
- [ ] Duplicate files report
- [ ] Asset inspector (click to preview images/code)
