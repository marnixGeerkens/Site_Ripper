"use strict";
const http = require("http");
const fs   = require("fs");
const os   = require("os");
const path = require("path");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    console.log("  ✓ " + label);
    passed++;
  } else {
    console.error("  ✗ FAIL: " + label);
    failed++;
  }
}

// Helper: GET a URL, return { status, body, headers }
function get(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error("Timeout")); });
  });
}

// Helper: stream SSE and collect all events until 'done'
function ripSse(params) {
  return new Promise((resolve, reject) => {
    const qs = new URLSearchParams(params).toString();
    const events = [];
    const req = http.get("http://localhost:3847/api/rip?" + qs, (res) => {
      let buf = "";
      res.on("data", chunk => {
        buf += chunk.toString();
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const ev = JSON.parse(line.slice(6));
            events.push(ev);
            if (ev.type === "done") { res.destroy(); resolve(events); }
          } catch {}
        }
      });
      res.on("end",  () => resolve(events));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(25000, () => { req.destroy(); reject(new Error("SSE timeout")); });
  });
}

// Verify ZIP magic bytes + structure
function verifyZip(buf) {
  if (buf[0] !== 0x50 || buf[1] !== 0x4B || buf[2] !== 0x03 || buf[3] !== 0x04) {
    return { valid: false, error: "Wrong magic bytes" };
  }
  // Find EOCD
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf[i] === 0x50 && buf[i+1] === 0x4B && buf[i+2] === 0x05 && buf[i+3] === 0x06) {
      return {
        valid:    true,
        numFiles: buf.readUInt16LE(i + 8),
        cdSize:   buf.readUInt32LE(i + 12),
      };
    }
  }
  return { valid: false, error: "No EOCD record found" };
}

async function runTests() {
  console.log("\n════════════════════════════════════════");
  console.log("  SITE RIPPER v2 — Test Suite");
  console.log("════════════════════════════════════════\n");

  // ── Test 1: Static file serving ────────────────────────────
  console.log("[ Static File Serving ]");
  {
    const r = await get("http://localhost:3847/");
    assert(r.status === 200, "GET / returns 200");
    assert(r.headers["content-type"].includes("text/html"), "GET / content-type is text/html");
    assert(r.body.toString().includes("Site Ripper"), "GET / body contains 'Site Ripper'");

    const css = await get("http://localhost:3847/app.css");
    assert(css.status === 200, "GET /app.css returns 200");
    assert(css.headers["content-type"].includes("text/css"), "GET /app.css content-type is text/css");

    const js = await get("http://localhost:3847/app.js");
    assert(js.status === 200, "GET /app.js returns 200");
    assert(js.headers["content-type"].includes("javascript"), "GET /app.js content-type is javascript");

    const miss = await get("http://localhost:3847/doesnotexist.xyz");
    assert(miss.status === 404, "GET /doesnotexist.xyz returns 404");
  }

  // ── Test 2: Input validation ────────────────────────────────
  console.log("\n[ Input Validation ]");
  {
    const noUrl = await get("http://localhost:3847/api/rip");
    assert(noUrl.status === 400, "Missing url param → 400");

    const badUrl = await get("http://localhost:3847/api/rip?url=not-a-url");
    assert(badUrl.status === 400, "Invalid URL → 400");
  }

  // ── Test 3: SSRF protection ─────────────────────────────────
  console.log("\n[ SSRF Protection ]");
  {
    const events127 = await ripSse({ url: "http://127.0.0.1", depth: 1, delay: 0 });
    const errs127 = events127.filter(e => e.type === "error");
    assert(errs127.length > 0, "127.0.0.1 blocked with error event");
    assert(errs127[0].message.includes("blocked"), "Error message says 'blocked'");

    const events192 = await ripSse({ url: "http://192.168.1.1", depth: 1, delay: 0 });
    const errs192 = events192.filter(e => e.type === "error");
    assert(errs192.length > 0, "192.168.1.1 blocked with error event");
  }

  // ── Test 4: Real crawl — example.com ───────────────────────
  console.log("\n[ Crawl: example.com (depth=1) ]");
  {
    const events = await ripSse({
      url: "https://example.com",
      depth: 1, delay: 0,
      types: "html,css,js,images,fonts",
      maxPages: 5,
    });

    const jobIdEv = events.find(e => e.type === "jobId");
    assert(jobIdEv && jobIdEv.jobId, "SSE emits jobId event");

    const pageEvs = events.filter(e => e.type === "page");
    assert(pageEvs.length >= 1, "At least 1 page downloaded");
    assert(pageEvs[0].url === "https://example.com" || pageEvs[0].url === "https://example.com/", "First page is the target URL");

    const doneEv = events.find(e => e.type === "done");
    assert(doneEv, "SSE emits done event");
    assert(doneEv.zipUrl && doneEv.zipUrl.startsWith("/download/"), "done.zipUrl is set");
    assert(doneEv.totalFiles >= 1, "At least 1 file in ZIP");
    assert(doneEv.byType && doneEv.byType.html, "byType.html is populated");
    assert(doneEv.byType.html.count >= 1, "byType.html.count >= 1 (not 'other')");

    // Test ZIP download
    console.log("\n[ ZIP Download ]");
    const zipResp = await get("http://localhost:3847" + doneEv.zipUrl);
    assert(zipResp.status === 200, "ZIP download returns 200");
    assert(zipResp.headers["content-type"] === "application/zip", "ZIP content-type is application/zip");
    assert(zipResp.headers["content-disposition"].includes("attachment"), "ZIP has Content-Disposition: attachment");

    const zipInfo = verifyZip(zipResp.body);
    assert(zipInfo.valid, "ZIP file has valid structure (magic bytes + EOCD)");
    assert(zipInfo.numFiles >= 1, `ZIP contains ${zipInfo.numFiles} file(s)`);

    // ZIP should be auto-deleted after download
    const zipAgain = await get("http://localhost:3847" + doneEv.zipUrl);
    assert(zipAgain.status === 404, "ZIP auto-deleted after download (second request → 404)");
  }

  // ── Test 5: Job control endpoints ──────────────────────────
  console.log("\n[ Job Control API ]");
  {
    const pauseResp = await get("http://localhost:3847/api/pause/nonexistent-job");
    assert(pauseResp.status === 200, "Pause unknown job → 200 (no crash)");

    const resumeResp = await get("http://localhost:3847/api/resume/nonexistent-job");
    assert(resumeResp.status === 200, "Resume unknown job → 200 (no crash)");

    const stopResp = await get("http://localhost:3847/api/stop/nonexistent-job");
    assert(stopResp.status === 200, "Stop unknown job → 200 (no crash)");
  }

  // ── Summary ────────────────────────────────────────────────
  console.log("\n════════════════════════════════════════");
  console.log(`  Results: ${passed} passed, ${failed} failed`);
  console.log("════════════════════════════════════════\n");

  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error("Test suite crashed:", err.message);
  process.exit(1);
});
