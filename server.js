"use strict";

/**
 * Site Ripper v2 — Server
 *
 * Node.js HTTP server with zero external dependencies.
 * Serves the frontend from /public/ and handles the crawl engine.
 *
 * Start: node server.js
 */

const http       = require("http");
const https      = require("https");
const fs         = require("fs");
const path       = require("path");
const os         = require("os");
const zlib       = require("zlib");
const { URL }    = require("url");
const { exec }   = require("child_process");

const PORT       = process.env.PORT || 3847;
const PUBLIC_DIR = path.join(__dirname, "public");
const TMP_DIR    = os.tmpdir();

// Active jobs map: jobId → { cancelled, paused, resumeResolvers }
const JOBS = new Map();

// ─── MIME TYPES ─────────────────────────────────────────────────────────────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".ico":  "image/x-icon",
  ".png":  "image/png",
  ".svg":  "image/svg+xml",
};

// User agents for spoofing
const USER_AGENTS = {
  chrome:     "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
  firefox:    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0",
  safari:     "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_1) AppleWebKit/605.1.15 Safari/605.1.15",
  googlebot:  "Googlebot/2.1 (+http://www.google.com/bot.html)",
};

// ─── UTILITIES ──────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

/** Block SSRF attempts against private/internal addresses */
function isPrivateIp(hostname) {
  return /^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1|0\.0\.0\.0|169\.254\.)/.test(hostname);
}

/** HTTP/HTTPS fetch with redirect following and browser spoofing */
function fetchUrlRaw(urlStr, userAgent, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    if (maxRedirects <= 0) return reject(new Error("Too many redirects"));

    let u;
    try { u = new URL(urlStr); } catch { return reject(new Error("Invalid URL")); }
    if (isPrivateIp(u.hostname)) return reject(new Error("Private/local addresses blocked"));

    const client = u.protocol === "https:" ? https : http;
    const req = client.get(urlStr, {
      headers: {
        "User-Agent":      userAgent || USER_AGENTS.chrome,
        "Accept":          "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
        "Accept-Encoding": "identity",
        "Connection":      "keep-alive",
      },
      timeout: 30000,
      rejectUnauthorized: false,  // allow self-signed certs on local sites
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        const loc = res.headers.location;
        if (!loc) { res.resume(); return reject(new Error("Redirect without Location header")); }
        try {
          const redir = new URL(loc, urlStr).href;
          res.resume();
          return fetchUrlRaw(redir, userAgent, maxRedirects - 1).then(resolve, reject);
        } catch { res.resume(); return reject(new Error("Malformed redirect URL")); }
      }

      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error("HTTP " + res.statusCode));
      }

      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end",  () => resolve({
        buffer:      Buffer.concat(chunks),
        contentType: res.headers["content-type"] || "",
        finalUrl:    urlStr,
      }));
      res.on("error", reject);
    });

    req.on("error",   reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("Request timed out")); });
  });
}

/**
 * Convert a URL into a safe, consistent file path inside outputDir.
 * Handles query strings, missing extensions, path traversal attempts.
 */
function sanitizePath(urlStr, outputDir) {
  try {
    const u = new URL(urlStr);
    let p = u.hostname + u.pathname;

    // Ensure trailing slash → index.html
    if (p.endsWith("/")) p += "index.html";

    // No extension or absurdly long extension → add index.html
    const ext = path.extname(p);
    if (!ext || ext.length > 10) p += "/index.html";

    // Encode query string into filename (truncated)
    if (u.search) {
      const dir  = path.dirname(p);
      const base = path.basename(p, path.extname(p));
      const q    = u.search.slice(1).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
      p = path.join(dir, `${base}_${q}${path.extname(p)}`);
    }

    // Normalize separators, remove path traversal, strip illegal chars
    p = p.replace(/\\/g, "/")
         .split("/")
         .map(seg => seg.replace(/^\.+$/, "_").replace(/[<>:"|?*]/g, "_"))
         .filter(Boolean)
         .join("/");

    return path.join(outputDir, p);
  } catch {
    return path.join(outputDir, "asset_" + Date.now());
  }
}

function resolveUrl(base, rel) {
  try { return new URL(rel, base).href.split("#")[0]; } catch { return null; }
}

const SKIP_PROTOCOLS = /^(data:|javascript:|mailto:|tel:|vbscript:|blob:|about:)/i;

/** Regex-based HTML extraction: finds all asset URLs and page links */
function extractFromHtml(html, baseUrl) {
  const assets = new Set();
  const pages  = new Set();

  // src=, href=, data-src=, poster=, action= attributes
  const attrPat = /(?:src|href|data-src|data-lazy|poster|action)\s*=\s*["']([^"']+?)["']/gi;
  let m;
  while ((m = attrPat.exec(html)) !== null) {
    const val = m[1].trim();
    if (SKIP_PROTOCOLS.test(val)) continue;
    const url = resolveUrl(baseUrl, val);
    if (!url) continue;
    if (/\.(jpg|jpeg|png|gif|svg|webp|ico|avif|css|js|woff2?|ttf|eot|otf|mp4|webm|mp3|ogg|wav|pdf|doc|docx|xls|xlsx)(\?|$)/i.test(url)) {
      assets.add(url);
    } else if (/^https?:\/\//i.test(url) && !/[<>\s]/.test(url)) {
      pages.add(url);
    }
  }

  // CSS url() inside <style> blocks
  const cssUrlPat = /url\(\s*['"]?([^'"\s)]+?)['"]?\s*\)/gi;
  while ((m = cssUrlPat.exec(html)) !== null) {
    if (!m[1] || SKIP_PROTOCOLS.test(m[1])) continue;
    const url = resolveUrl(baseUrl, m[1]);
    if (url) assets.add(url);
  }

  // srcset="img.jpg 1x, img@2x.jpg 2x"
  const srcsetPat = /srcset\s*=\s*["']([^"']+?)["']/gi;
  while ((m = srcsetPat.exec(html)) !== null) {
    m[1].split(",").forEach(entry => {
      const src = entry.trim().split(/\s+/)[0];
      if (src) {
        const url = resolveUrl(baseUrl, src);
        if (url) assets.add(url);
      }
    });
  }

  return { assets, pages };
}

/** Extract url() references from a CSS string */
function extractFromCss(css, baseUrl) {
  const assets = new Set();
  const pat = /url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/gi;
  let m;
  while ((m = pat.exec(css)) !== null) {
    if (!m[1] || SKIP_PROTOCOLS.test(m[1])) continue;
    const url = resolveUrl(baseUrl, m[1]);
    if (url) assets.add(url);
  }
  return assets;
}

// ─── LINK REWRITING ──────────────────────────────────────────────────────────
/**
 * Rewrite src=/href= attributes and url() values in an HTML string
 * to relative paths pointing to the locally downloaded files.
 */
function rewriteHtml(html, fileLocalPath, urlToLocal, baseUrl) {
  const fileDir = path.dirname(fileLocalPath);

  function toRel(rawUrl) {
    if (SKIP_PROTOCOLS.test(rawUrl)) return null;
    try {
      const abs      = new URL(rawUrl, baseUrl).href.split("#")[0];
      const localPath = urlToLocal.get(abs);
      if (!localPath) return null;
      return path.relative(fileDir, localPath).replace(/\\/g, "/");
    } catch { return null; }
  }

  // Rewrite attribute values: src="...", href="...", etc.
  html = html.replace(
    /((?:src|href|data-src|poster|action)\s*=\s*)(["'])([^"']+)\2/gi,
    (match, attrEq, quote, rawUrl) => {
      const rel = toRel(rawUrl);
      return rel !== null ? `${attrEq}${quote}${rel}${quote}` : match;
    }
  );

  // Rewrite url() in inline styles
  html = html.replace(
    /url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/gi,
    (match, rawUrl) => {
      const rel = toRel(rawUrl);
      return rel !== null ? `url('${rel}')` : match;
    }
  );

  return html;
}

/** Rewrite url() references in a CSS string */
function rewriteCss(css, fileLocalPath, urlToLocal, baseUrl) {
  const fileDir = path.dirname(fileLocalPath);

  return css.replace(
    /url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/gi,
    (match, rawUrl) => {
      if (SKIP_PROTOCOLS.test(rawUrl)) return match;
      try {
        const abs       = new URL(rawUrl, baseUrl).href.split("#")[0];
        const localPath  = urlToLocal.get(abs);
        if (!localPath) return match;
        const rel = path.relative(fileDir, localPath).replace(/\\/g, "/");
        return `url('${rel}')`;
      } catch { return match; }
    }
  );
}

// ─── CONCURRENCY LIMITER ─────────────────────────────────────────────────────
/** Simple semaphore for limiting concurrent async operations */
class Semaphore {
  constructor(n) { this.n = n; this.queue = []; }

  acquire() {
    if (this.n > 0) { this.n--; return Promise.resolve(); }
    return new Promise(r => this.queue.push(r));
  }

  release() {
    this.n++;
    if (this.queue.length > 0) this.queue.shift()();
  }
}

// ─── ZIP BUILDER ─────────────────────────────────────────────────────────────
function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** Build a ZIP archive from an array of { name: string, data: Buffer } */
function createZip(files) {
  const entries = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf     = Buffer.from(file.name, "utf-8");
    const compressed  = zlib.deflateRawSync(file.data, { level: 6 });
    const checksum    = crc32(file.data);

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);  // local file header sig
    localHdr.writeUInt16LE(20, 4);           // version needed: 2.0
    localHdr.writeUInt16LE(0, 6);            // flags
    localHdr.writeUInt16LE(8, 8);            // compression: deflate
    localHdr.writeUInt16LE(0, 10);           // mod time
    localHdr.writeUInt16LE(0, 12);           // mod date
    localHdr.writeUInt32LE(checksum, 14);    // CRC-32
    localHdr.writeUInt32LE(compressed.length, 18); // compressed size
    localHdr.writeUInt32LE(file.data.length, 22);  // uncompressed size
    localHdr.writeUInt16LE(nameBuf.length, 26);    // filename length
    localHdr.writeUInt16LE(0, 28);           // extra field length

    entries.push({
      localHdr, nameBuf, compressed,
      checksum, uncompressedSize: file.data.length,
      offset,
    });
    offset += localHdr.length + nameBuf.length + compressed.length;
  }

  // Central directory records
  const cdParts = [];
  for (const e of entries) {
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);  // central dir signature
    cd.writeUInt16LE(20, 4);           // version made by
    cd.writeUInt16LE(20, 6);           // version needed
    cd.writeUInt16LE(0, 8);            // flags
    cd.writeUInt16LE(8, 10);           // compression
    cd.writeUInt16LE(0, 12);           // mod time
    cd.writeUInt16LE(0, 14);           // mod date
    cd.writeUInt32LE(e.checksum, 16);
    cd.writeUInt32LE(e.compressed.length, 20);
    cd.writeUInt32LE(e.uncompressedSize, 24);
    cd.writeUInt16LE(e.nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);  // extra
    cd.writeUInt16LE(0, 32);  // comment
    cd.writeUInt16LE(0, 34);  // disk start
    cd.writeUInt16LE(0, 36);  // internal attr
    cd.writeUInt32LE(0, 38);  // external attr
    cd.writeUInt32LE(e.offset, 42);  // local header offset
    cdParts.push(cd, e.nameBuf);
  }

  const cdBuf = Buffer.concat(cdParts);

  // End-of-central-directory record
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const parts = [];
  for (const e of entries) parts.push(e.localHdr, e.nameBuf, e.compressed);
  parts.push(cdBuf, eocd);

  return Buffer.concat(parts);
}

// ─── FILE TYPE CLASSIFIER ─────────────────────────────────────────────────────
// Known file extensions — anything not in these lists gets treated as html/other
const IMAGE_EXTS    = new Set(["jpg","jpeg","png","gif","svg","webp","ico","avif","bmp","tiff"]);
const FONT_EXTS     = new Set(["woff","woff2","ttf","eot","otf"]);
const MEDIA_EXTS    = new Set(["mp4","webm","mp3","ogg","wav","flac","avi","mov"]);
const DOCUMENT_EXTS = new Set(["pdf","doc","docx","xls","xlsx","ppt","pptx","txt","csv"]);

function getFileType(url) {
  // Only inspect the pathname — avoid matching TLDs (.com, .org) as extensions
  let pathname = url;
  try { pathname = new URL(url).pathname; } catch {}

  const ext = (pathname.match(/\.([a-z0-9]+)(?:\?|$)/i) || [])[1]?.toLowerCase();
  if (!ext) return "html";
  if (IMAGE_EXTS.has(ext))    return "image";
  if (ext === "css")          return "css";
  if (ext === "js")           return "js";
  if (FONT_EXTS.has(ext))     return "font";
  if (MEDIA_EXTS.has(ext))    return "media";
  if (DOCUMENT_EXTS.has(ext)) return "document";
  if (ext === "html" || ext === "htm" || ext === "php" || ext === "asp" || ext === "aspx") return "html";
  return "other";
}

// ─── SHOULD-INCLUDE CHECKER ─────────────────────────────────────────────────
function shouldInclude(url, typeFilters) {
  if (typeFilters.has("all")) return true;
  const type = getFileType(url);
  // Always include HTML (pages)
  if (type === "html") return true;
  if (type === "image") return typeFilters.has("images");
  if (type === "css")   return typeFilters.has("css");
  if (type === "js")    return typeFilters.has("js");
  if (type === "font")  return typeFilters.has("fonts");
  if (type === "media") return typeFilters.has("video");
  if (type === "document") return typeFilters.has("documents");
  return true;
}

// ─── MAIN CRAWL HANDLER ──────────────────────────────────────────────────────
async function handleRip(req, res) {
  const urlParams  = new URL(req.url, "http://localhost");
  const targetUrl  = urlParams.searchParams.get("url");
  const maxDepth   = Math.min(10, Math.max(1, parseInt(urlParams.searchParams.get("depth")    || "2", 10)));
  const delay      = Math.min(5000, Math.max(0, parseInt(urlParams.searchParams.get("delay")  || "200", 10)));
  const maxPages   = Math.min(50000, Math.max(1, parseInt(urlParams.searchParams.get("maxPages") || "500", 10)));
  const filterStr  = urlParams.searchParams.get("types") || "html,css,js,images,fonts,documents";
  const domainOnly = urlParams.searchParams.get("domain") !== "0";
  const doRewrite  = urlParams.searchParams.get("rewrite") !== "0";
  const uaKey      = urlParams.searchParams.get("userAgent") || "chrome";
  const userAgent  = USER_AGENTS[uaKey] || USER_AGENTS.chrome;

  if (!targetUrl) {
    res.writeHead(400); res.end("Missing url param"); return;
  }

  let baseDomain;
  try { baseDomain = new URL(targetUrl).hostname; } catch {
    res.writeHead(400); res.end("Invalid URL"); return;
  }

  // ── SSE setup ──────────────────────────────────────────────────────────────
  res.writeHead(200, {
    "Content-Type":  "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection":    "keep-alive",
    "X-Accel-Buffering": "no",  // disable nginx buffering
  });
  res.flushHeaders?.();

  const jobId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const job   = { cancelled: false, paused: false, resumeResolvers: [] };
  JOBS.set(jobId, job);

  // Notify client of their job ID immediately
  res.write(`data: ${JSON.stringify({ type: "jobId", jobId })}\n\n`);

  function send(data) {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    }
  }

  // ── Per-job state (no globals) ─────────────────────────────────────────────
  const outputDir   = path.join(TMP_DIR, "siterip_" + jobId);
  const localVisited = new Set();
  const urlToLocal  = new Map();   // absolute URL → absolute local path
  const localFiles  = [];          // { name: relPath, data: Buffer, url, contentType }
  const typeFilters = new Set(filterStr.split(",").map(s => s.trim()));
  const dlSem       = new Semaphore(8); // max 8 concurrent asset downloads

  fs.mkdirSync(outputDir, { recursive: true });

  function isInternal(u) {
    try {
      const h = new URL(u).hostname;
      return h === baseDomain || h.endsWith("." + baseDomain);
    } catch { return false; }
  }

  async function checkPauseCancel() {
    if (job.cancelled) throw Object.assign(new Error("CANCELLED"), { isCancelled: true });
    if (job.paused) {
      await new Promise(resolve => job.resumeResolvers.push(resolve));
    }
    if (job.cancelled) throw Object.assign(new Error("CANCELLED"), { isCancelled: true });
  }

  async function downloadAsset(assetUrl) {
    if (localVisited.has(assetUrl)) return;
    localVisited.add(assetUrl);
    if (!shouldInclude(assetUrl, typeFilters)) return;
    if (localFiles.length >= maxPages * 20) return; // safety cap on assets

    await checkPauseCancel();
    await dlSem.acquire();

    // Capture CSS content here so we can recurse AFTER releasing the semaphore.
    // If we kept the semaphore during recursion, 8 concurrent CSS downloads each
    // waiting for sub-assets would deadlock the pool.
    let cssText = null;
    let cssBase = null;

    try {
      if (delay > 0) await sleep(delay);
      const { buffer, contentType } = await fetchUrlRaw(assetUrl, userAgent);
      const localPath = sanitizePath(assetUrl, outputDir);
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      fs.writeFileSync(localPath, buffer);

      const relPath = path.relative(outputDir, localPath).replace(/\\/g, "/");
      localFiles.push({ name: relPath, data: buffer, url: assetUrl, contentType });
      urlToLocal.set(assetUrl, localPath);
      send({ type: "asset", url: assetUrl, size: buffer.length, fileType: getFileType(assetUrl) });

      if (contentType.includes("css") || localPath.endsWith(".css")) {
        cssText = buffer.toString("utf-8");
        cssBase = assetUrl;
      }
    } catch (err) {
      if (err.isCancelled) { dlSem.release(); throw err; }
      send({ type: "error", url: assetUrl, message: err.message });
    } finally {
      dlSem.release(); // Always release before any recursive work
    }

    // Recurse into CSS sub-assets outside the semaphore scope
    if (cssText) {
      const cssAssets = extractFromCss(cssText, cssBase);
      const toFetch   = [...cssAssets].filter(u => !localVisited.has(u));
      await Promise.all(toFetch.map(u => downloadAsset(u)));
    }
  }

  async function crawl(pageUrl, depth) {
    if (localVisited.has(pageUrl) || depth > maxDepth) return;
    if (localFiles.filter(f => f.contentType?.includes("html")).length >= maxPages) return;
    localVisited.add(pageUrl);

    await checkPauseCancel();
    if (delay > 0) await sleep(delay);

    try {
      const { buffer, contentType, finalUrl } = await fetchUrlRaw(pageUrl, userAgent);
      const localPath = sanitizePath(pageUrl, outputDir);
      fs.mkdirSync(path.dirname(localPath), { recursive: true });
      fs.writeFileSync(localPath, buffer);

      const relPath = path.relative(outputDir, localPath).replace(/\\/g, "/");

      if (!contentType.includes("html")) {
        // Non-HTML resource encountered during page crawl
        localFiles.push({ name: relPath, data: buffer, url: pageUrl, contentType });
        urlToLocal.set(pageUrl, localPath);
        send({ type: "asset", url: pageUrl, size: buffer.length, fileType: getFileType(pageUrl) });
        return;
      }

      localFiles.push({ name: relPath, data: buffer, url: pageUrl, contentType: "text/html" });
      urlToLocal.set(pageUrl, localPath);
      send({ type: "page", url: pageUrl, size: buffer.length });

      const html = buffer.toString("utf-8");
      const { assets, pages } = extractFromHtml(html, finalUrl);

      // Only add pages within the allowed domain
      const validPages = [...pages].filter(p => !domainOnly || isInternal(p));
      send({ type: "discovered", assets: assets.size, pages: validPages.length });

      // Download all assets for this page concurrently (semaphore-limited)
      await Promise.all([...assets].filter(u => !localVisited.has(u)).map(u => downloadAsset(u)));

      // Recurse into linked pages sequentially (preserves correct depth accounting)
      if (depth < maxDepth) {
        for (const p of validPages) {
          await checkPauseCancel();
          if (!localVisited.has(p)) await crawl(p, depth + 1);
        }
      }
    } catch (err) {
      if (err.isCancelled) throw err;
      send({ type: "error", url: pageUrl, message: err.message });
    }
  }

  // ── Run the crawl ──────────────────────────────────────────────────────────
  try {
    // Prefetch robots.txt, sitemap.xml, favicon.ico as bonuses
    const baseOrigin = new URL(targetUrl).origin;
    for (const extra of ["/robots.txt", "/sitemap.xml", "/favicon.ico"]) {
      if (job.cancelled) break;
      const extraUrl = baseOrigin + extra;
      if (localVisited.has(extraUrl)) continue;
      try {
        const { buffer, contentType } = await fetchUrlRaw(extraUrl, userAgent);
        const localPath = sanitizePath(extraUrl, outputDir);
        fs.mkdirSync(path.dirname(localPath), { recursive: true });
        fs.writeFileSync(localPath, buffer);
        const relPath = path.relative(outputDir, localPath).replace(/\\/g, "/");
        localFiles.push({ name: relPath, data: buffer, url: extraUrl, contentType });
        urlToLocal.set(extraUrl, localPath);
        localVisited.add(extraUrl);
      } catch { /* robots.txt / favicon may 404 — not a problem */ }
    }

    send({ type: "info", message: "Starting crawl: " + targetUrl });
    await crawl(targetUrl, 0);

    // ── Link rewriting ────────────────────────────────────────────────────────
    if (doRewrite && !job.cancelled) {
      send({ type: "info", message: "Rewriting links for offline browsing…" });

      for (let i = 0; i < localFiles.length; i++) {
        const file     = localFiles[i];
        const localPath = urlToLocal.get(file.url);
        if (!localPath) continue;

        if (file.contentType.includes("html") || file.name.endsWith(".html")) {
          const rewritten = rewriteHtml(file.data.toString("utf-8"), localPath, urlToLocal, file.url);
          localFiles[i] = { ...file, data: Buffer.from(rewritten, "utf-8") };
        } else if (file.contentType.includes("css") || file.name.endsWith(".css")) {
          const rewritten = rewriteCss(file.data.toString("utf-8"), localPath, urlToLocal, file.url);
          localFiles[i] = { ...file, data: Buffer.from(rewritten, "utf-8") };
        }
      }
    }

    if (job.cancelled) {
      send({ type: "info", message: "Download cancelled." });
      res.end();
      return;
    }

    // ── Build ZIP ─────────────────────────────────────────────────────────────
    send({ type: "info", message: `Packaging ${localFiles.length} files into ZIP…` });
    const zipBuffer = createZip(localFiles);
    const zipPath   = path.join(TMP_DIR, "siterip_" + jobId + ".zip");
    fs.writeFileSync(zipPath, zipBuffer);

    // Compile per-type stats for the dashboard
    const byType = {};
    for (const f of localFiles) {
      const t = getFileType(f.url);
      if (!byType[t]) byType[t] = { count: 0, bytes: 0 };
      byType[t].count++;
      byType[t].bytes += f.data.length;
    }

    send({
      type:        "done",
      zipUrl:      "/download/" + jobId,
      totalFiles:  localFiles.length,
      totalBytes:  zipBuffer.length,
      byType,
    });

  } catch (err) {
    if (!err.isCancelled) {
      send({ type: "error", url: targetUrl, message: "Fatal error: " + err.message });
    }
  } finally {
    JOBS.delete(jobId);
    // Clean up temp working directory (ZIP file is kept until download)
    try { fs.rmSync(outputDir, { recursive: true, force: true }); } catch {}
    res.end();
  }
}

// ─── STATIC FILE SERVER ──────────────────────────────────────────────────────
function serveStatic(res, filePath) {
  try {
    const data = fs.readFileSync(filePath);
    const ext  = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type":  MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache, no-store",
    });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  }
}

// ─── HTTP SERVER ─────────────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const p   = url.pathname;

  // CORS header (for local development / iframe use)
  res.setHeader("Access-Control-Allow-Origin", "*");

  // ── Frontend assets ──────────────────────────────────────────────────────
  if (p === "/" || p === "/index.html") {
    return serveStatic(res, path.join(PUBLIC_DIR, "index.html"));
  }
  if (p === "/app.css") {
    return serveStatic(res, path.join(PUBLIC_DIR, "app.css"));
  }
  if (p === "/app.js") {
    return serveStatic(res, path.join(PUBLIC_DIR, "app.js"));
  }

  // ── Crawl API ────────────────────────────────────────────────────────────
  if (p === "/api/rip") {
    return handleRip(req, res);
  }

  // ── Job control ──────────────────────────────────────────────────────────
  if (p.startsWith("/api/stop/")) {
    const jobId = p.split("/")[3];
    const job   = JOBS.get(jobId);
    if (job) {
      job.cancelled = true;
      job.resumeResolvers.forEach(r => r()); // unblock any paused await
      job.resumeResolvers = [];
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (p.startsWith("/api/pause/")) {
    const jobId = p.split("/")[3];
    const job   = JOBS.get(jobId);
    if (job) job.paused = true;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (p.startsWith("/api/resume/")) {
    const jobId = p.split("/")[3];
    const job   = JOBS.get(jobId);
    if (job) {
      job.paused = false;
      job.resumeResolvers.forEach(r => r());
      job.resumeResolvers = [];
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // ── ZIP download ─────────────────────────────────────────────────────────
  if (p.startsWith("/download/")) {
    const jobId   = p.split("/")[2];
    const zipPath = path.join(TMP_DIR, "siterip_" + jobId + ".zip");

    if (fs.existsSync(zipPath)) {
      const stat = fs.statSync(zipPath);
      res.writeHead(200, {
        "Content-Type":        "application/zip",
        "Content-Length":      stat.size,
        "Content-Disposition": `attachment; filename="site-ripper-${jobId}.zip"`,
      });

      const stream = fs.createReadStream(zipPath);
      stream.pipe(res);

      // Delete the ZIP file after it's been fully delivered
      stream.on("close", () => {
        try { fs.unlinkSync(zipPath); } catch {}
      });
    } else {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("ZIP not found — it may have already been downloaded or expired.");
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
});

// ─── START ───────────────────────────────────────────────────────────────────
server.listen(PORT, "0.0.0.0", () => {
  const url = `http://localhost:${PORT}`;

  console.log("");
  console.log("  ╔══════════════════════════════════════════╗");
  console.log("  ║       SITE RIPPER v2 — READY!            ║");
  console.log("  ╠══════════════════════════════════════════╣");
  console.log("  ║                                          ║");
  console.log(`  ║   →  ${url.padEnd(36)}║`);
  console.log("  ║                                          ║");
  console.log("  ║   Press Ctrl+C to stop                   ║");
  console.log("  ╚══════════════════════════════════════════╝");
  console.log("");

  // Auto-open in default browser
  const cmd = process.platform === "darwin" ? "open"
            : process.platform === "win32"  ? "start"
            :                                 "xdg-open";
  exec(`${cmd} ${url}`, err => {
    if (err) console.log(`  Open manually: ${url}`);
  });
});

server.on("error", err => {
  if (err.code === "EADDRINUSE") {
    console.error(`\n  ✗ Port ${PORT} is already in use.`);
    console.error(`  Try: kill $(lsof -ti:${PORT}) or restart the app.\n`);
  } else {
    console.error("\n  Server error:", err.message);
  }
  process.exit(1);
});
