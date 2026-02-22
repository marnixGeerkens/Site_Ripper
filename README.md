# Site Ripper v2

A professional-grade website downloader that runs entirely locally. Paste a URL, configure your options, and download an entire website — every page, stylesheet, script, image, font, and asset — packaged as a clean ZIP file ready for offline browsing.

## Features

- **Full site crawl** — recursively downloads all pages up to a configurable depth
- **Parallel downloads** — 8 concurrent asset downloads per job for speed
- **Link rewriting** — rewrites all URLs to relative paths so the site works offline
- **File type filters** — choose which types to include: HTML, CSS, JS, images, fonts, video, docs
- **Real-time progress** — live console, progress bar with %, download speed, and ETA
- **Pause & Resume** — pause a crawl mid-flight and resume it
- **Stop / Cancel** — immediately cancel a running download
- **Post-download dashboard** — file type breakdown chart, error list, size stats
- **Download history** — last 20 downloads saved in localStorage
- **Dark / Light mode** — toggle with `T` or the header button
- **Keyboard shortcuts** — full keyboard control (press `?` to see all)
- **Drag & drop** — drop any URL onto the window to load it
- **robots.txt / sitemap.xml / favicon** — automatically fetched for every site

## Screenshots

> *(Two-panel layout: controls on the left, live console and post-download dashboard on the right)*

## Getting Started

### Requirements

- [Node.js](https://nodejs.org/) v16 or higher
- No other dependencies — zero npm install required

### Run

```bash
node server.js
```

The app opens automatically at **http://localhost:3847**. Press `Ctrl+C` to stop.

## Usage

1. Paste or type a URL into the input field
2. Set crawl depth (1 = single page, 2 = page + links, 3–10 for deeper crawls)
3. Choose which file types to include
4. Click **RIP IT** or press `Enter`
5. Watch the live console as files are downloaded
6. When complete, click **Download ZIP** on the Dashboard tab

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `Enter` | Start rip |
| `Space` | Pause / Resume |
| `Esc` | Stop download |
| `T` | Toggle dark/light mode |
| `L` | Clear console |
| `?` | Keyboard shortcut help |
| `1` | Switch to Console tab |
| `2` | Switch to Dashboard tab |
| `Ctrl+U` | Focus URL input |

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Node.js (built-ins only — zero dependencies) |
| Frontend | Vanilla HTML, CSS, ES Modules |
| Fonts | JetBrains Mono + Space Grotesk (Google Fonts CDN) |
| Charts | Chart.js 4.4 (CDN) |
| Real-time | Server-Sent Events (SSE) |
| ZIP | Custom builder using Node.js `zlib` |

## Why a Local Server?

Browsers block cross-origin requests (CORS), making a pure frontend website downloader impossible for most sites. Running a local Node.js server bypasses CORS entirely, downloading 100% of any website without restrictions.

## Architecture

```
server.js           — HTTP server + crawl engine (zero dependencies)
public/
  index.html        — App shell
  app.css           — All styles (dark/light, animations, layout)
  app.js            — Frontend logic (SSE client, UI, history, charts)
```

## Known Limitations

- **Very large sites** (1000+ pages): The ZIP is built in RAM, so very large sites require significant memory
- **JavaScript-rendered content**: Dynamic content loaded by JavaScript may not be captured (only static HTML is parsed)
- **Login-protected pages**: Authentication is not yet supported
- **Rate limiting**: Some servers may block or throttle requests even with the delay setting

## License

MIT
