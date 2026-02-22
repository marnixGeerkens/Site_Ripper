/**
 * Site Ripper v2 — Frontend Application
 * Pure vanilla ES modules, no bundler required
 */

// ─── DOM HELPERS ──────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const $$ = sel => document.querySelectorAll(sel);

// ─── CONSTANTS ────────────────────────────────────────────────────────────
const DEPTH_HINTS = {
  1: 'Single page only',
  2: 'Page + linked pages',
  3: 'Deep crawl (3 levels)',
  4: 'Extended crawl (4 levels)',
  5: 'Full site crawl',
  6: 'Very deep (6 levels)',
  7: 'Deep site (7 levels)',
  8: 'Aggressive (8 levels)',
  9: 'Maximum depth (9)',
  10: 'Complete crawl (10 levels)',
};

const FILE_TYPE_COLORS = {
  html:     '#00ffaa',
  css:      '#6699ff',
  js:       '#ffcc00',
  image:    '#ff8844',
  font:     '#cc88ff',
  media:    '#ff4466',
  document: '#44bbff',
  other:    '#6a6a88',
};

const SPEED_WINDOW_MS = 5000; // rolling window for speed calculation

// ─── APPLICATION STATE ─────────────────────────────────────────────────────
let state = {
  status: 'idle',   // idle | crawling | paused | done | cancelled
  jobId: null,
  evtSource: null,
  downloadUrl: null,
  stats: {
    pages: 0,
    assets: 0,
    errors: 0,
    bytes: 0,
    discovered: 0,
    downloaded: 0,
  },
  speed: {
    samples: [],  // [{time: ms, bytes: n}]
    lastTotal: 0,
  },
  errors: [],
  byType: {},
};

// ─── SETTINGS (localStorage persistence) ──────────────────────────────────
const Settings = {
  KEY: 'siterip_settings',
  defaults: {
    depth: 2,
    delay: 200,
    domain: true,
    rewrite: true,
    maxPages: 500,
    userAgent: 'chrome',
    types: ['html', 'css', 'js', 'images', 'fonts', 'documents'],
    theme: 'dark',
  },

  data: {},

  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(this.KEY) || '{}');
      this.data = { ...this.defaults, ...saved };
    } catch {
      this.data = { ...this.defaults };
    }
    this.applyToUI();
  },

  save() {
    try {
      localStorage.setItem(this.KEY, JSON.stringify(this.data));
    } catch { /* Storage full or disabled */ }
  },

  get(key) { return this.data[key] ?? this.defaults[key]; },

  set(key, val) {
    this.data[key] = val;
    this.save();
  },

  applyToUI() {
    $('optDepth').value = this.get('depth');
    updateDepthLabel(this.get('depth'));
    $('optDelay').value = this.get('delay');
    $('delayValue').textContent = this.get('delay');
    $('optDomain').checked = this.get('domain');
    $('optRewrite').checked = this.get('rewrite');
    $('optMaxPages').value = this.get('maxPages');
    $('optUserAgent').value = this.get('userAgent');

    const types = this.get('types');
    $$('.type-chip').forEach(chip => {
      const type = chip.dataset.type;
      const cb = chip.querySelector('input');
      const active = types.includes(type);
      cb.checked = active;
      chip.classList.toggle('active', active);
    });
  },
};

// ─── HISTORY (localStorage persistence) ───────────────────────────────────
const History = {
  KEY: 'siterip_history',
  MAX: 20,

  load() {
    try {
      return JSON.parse(localStorage.getItem(this.KEY) || '[]');
    } catch { return []; }
  },

  save(items) {
    try { localStorage.setItem(this.KEY, JSON.stringify(items)); } catch {}
  },

  add(entry) {
    const items = this.load();
    items.unshift({
      url: entry.url,
      domain: new URL(entry.url).hostname,
      files: entry.files || 0,
      bytes: entry.bytes || 0,
      ts: Date.now(),
    });
    this.save(items.slice(0, this.MAX));
    this.render();
  },

  clear() {
    this.save([]);
    this.render();
  },

  render() {
    const items = this.load();
    const list = $('historyList');
    if (items.length === 0) {
      list.innerHTML = '<div class="empty-state">No downloads yet</div>';
      return;
    }
    list.innerHTML = items.slice(0, 8).map(item => `
      <div class="history-item" data-url="${escapeAttr(item.url)}" role="listitem" tabindex="0" title="${escapeAttr(item.url)}">
        <span class="history-item-domain">${escapeHtml(item.domain)}</span>
        <span class="history-item-meta">${formatBytes(item.bytes)}</span>
      </div>
    `).join('');

    list.querySelectorAll('.history-item').forEach(el => {
      const handler = () => {
        $('urlInput').value = el.dataset.url;
        $('urlInput').focus();
        toast(`Loaded: ${new URL(el.dataset.url).hostname}`, 'info');
      };
      el.addEventListener('click', handler);
      el.addEventListener('keydown', e => { if (e.key === 'Enter') handler(); });
    });
  },
};

// ─── UTILITY FUNCTIONS ─────────────────────────────────────────────────────
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(str) {
  return String(str).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatSpeed(bytesPerSec) {
  if (bytesPerSec < 1024) return bytesPerSec.toFixed(0) + ' B/s';
  if (bytesPerSec < 1024 * 1024) return (bytesPerSec / 1024).toFixed(1) + ' KB/s';
  return (bytesPerSec / (1024 * 1024)).toFixed(1) + ' MB/s';
}

function formatEta(seconds) {
  if (!seconds || seconds < 1) return null;
  if (seconds < 60) return Math.round(seconds) + 's';
  if (seconds < 3600) return Math.round(seconds / 60) + 'm ' + Math.round(seconds % 60) + 's';
  return Math.floor(seconds / 3600) + 'h ' + Math.round((seconds % 3600) / 60) + 'm';
}

function timeAgo(ts) {
  const sec = Math.floor((Date.now() - ts) / 1000);
  if (sec < 60) return sec + 's ago';
  if (sec < 3600) return Math.floor(sec / 60) + 'm ago';
  if (sec < 86400) return Math.floor(sec / 3600) + 'h ago';
  return Math.floor(sec / 86400) + 'd ago';
}

// ─── CONSOLE LOGGER ────────────────────────────────────────────────────────
const consoleEl = $('console');
const MAX_LOG_LINES = 2000;

// Label shown in the fixed-width tag column
const LOG_LABELS = {
  page:    'PAGE ',
  asset:   'ASSET',
  error:   'ERROR',
  warn:    'WARN ',
  success: ' OK  ',
  info:    'INFO ',
  dim:     '     ',
};

function log(text, type = 'info', extra = '') {
  while (consoleEl.children.length >= MAX_LOG_LINES) {
    consoleEl.removeChild(consoleEl.firstChild);
  }

  const line = document.createElement('div');
  line.className = `log-line log-${type}`;

  // Fixed-width label badge (PAGE, ASSET, ERROR…)
  const badge = document.createElement('span');
  badge.className = 'log-badge';
  badge.textContent = LOG_LABELS[type] || '     ';

  const textNode = document.createTextNode(text);

  line.appendChild(badge);
  line.appendChild(textNode);

  if (extra) {
    const sizeEl = document.createElement('span');
    sizeEl.className = 'log-size';
    sizeEl.textContent = extra;
    line.appendChild(sizeEl);
  }

  consoleEl.appendChild(line);
  consoleEl.scrollTop = consoleEl.scrollHeight;
}

function clearConsole() {
  consoleEl.innerHTML = '<div class="log-line log-dim"><span class="log-badge">     </span> Ready.</div>';
}

// ─── SPEED & ETA TRACKER ───────────────────────────────────────────────────
function trackBytesReceived(newBytes) {
  const now = Date.now();
  state.speed.samples.push({ time: now, bytes: newBytes });

  // Prune samples older than the window
  const cutoff = now - SPEED_WINDOW_MS;
  state.speed.samples = state.speed.samples.filter(s => s.time >= cutoff);
}

function getSpeedBytesPerSec() {
  const samples = state.speed.samples;
  if (samples.length < 2) return 0;

  const totalBytes = samples.reduce((sum, s) => sum + s.bytes, 0);
  const windowSec = (samples[samples.length - 1].time - samples[0].time) / 1000;
  if (windowSec <= 0) return 0;

  return totalBytes / windowSec;
}

function getEtaSeconds() {
  const { discovered, downloaded, bytes } = state.stats;
  const remaining = discovered - downloaded;
  if (remaining <= 0 || downloaded === 0) return null;

  const avgSize = bytes / downloaded;
  const estimatedRemainingBytes = remaining * avgSize;
  const speed = getSpeedBytesPerSec();
  if (speed <= 0) return null;

  return estimatedRemainingBytes / speed;
}

// ─── STATS & PROGRESS UPDATE ───────────────────────────────────────────────
function updateStats() {
  const { pages, assets, errors, bytes, discovered, downloaded } = state.stats;
  $('statPages').textContent  = pages;
  $('statAssets').textContent = assets;
  $('statErrors').textContent = errors;
  $('statSize').textContent   = formatBytes(bytes);

  const speed = getSpeedBytesPerSec();
  $('statSpeed').textContent = speed > 0 ? formatSpeed(speed) : '—';

  // Progress percentage
  let pct = 0;
  if (state.status === 'done') {
    pct = 100;
  } else if (discovered > 0) {
    pct = Math.min(99, Math.floor((downloaded / discovered) * 100));
  }

  $('progressFill').style.width = pct + '%';
  $('progressBar').setAttribute('aria-valuenow', pct);
  $('progressPct').textContent = state.status === 'idle' ? '—' : pct + '%';

  // Progress meta line
  const metaParts = [];
  if (discovered > 0) {
    metaParts.push(`<span class="meta-item">${downloaded} / ${discovered} files</span>`);
  }
  if (speed > 0) {
    metaParts.push(`<span class="meta-item">${formatSpeed(speed)}</span>`);
  }
  const eta = getEtaSeconds();
  if (eta) {
    metaParts.push(`<span class="meta-item">ETA ${formatEta(eta)}</span>`);
  }
  $('progressMeta').innerHTML = metaParts.join('');
}

function setProgressIndeterminate(on) {
  $('progressBar').classList.toggle('indeterminate', on);
  if (on) {
    $('progressFill').style.width = '';
    $('progressPct').textContent = '…';
  }
}

// ─── DEPTH & DELAY LABEL ───────────────────────────────────────────────────
function updateDepthLabel(val) {
  $('depthValue').textContent = val;
  $('depthHint').textContent = DEPTH_HINTS[val] || `${val} levels deep`;
}

// ─── TOAST NOTIFICATIONS ───────────────────────────────────────────────────
function toast(message, type = 'success', duration = 3500) {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);

  setTimeout(() => {
    el.classList.add('toast-out');
    setTimeout(() => el.remove(), 350);
  }, duration);
}

// ─── CONFETTI ─────────────────────────────────────────────────────────────
function launchConfetti() {
  const canvas = $('confettiCanvas');
  const ctx = canvas.getContext('2d');
  canvas.width  = window.innerWidth;
  canvas.height = window.innerHeight;
  canvas.style.display = 'block';

  const colors = ['#00ffaa', '#00ddff', '#ff4466', '#ffcc00', '#ff8844', '#6699ff'];
  const particles = Array.from({ length: 120 }, () => ({
    x:        Math.random() * canvas.width,
    y:        -Math.random() * 100 - 10,
    vx:       (Math.random() - 0.5) * 5,
    vy:       Math.random() * 4 + 2,
    gravity:  0.12,
    color:    colors[Math.floor(Math.random() * colors.length)],
    w:        Math.random() * 10 + 5,
    h:        Math.random() * 5 + 3,
    rot:      Math.random() * Math.PI * 2,
    rotSpeed: (Math.random() - 0.5) * 0.15,
    opacity:  1,
  }));

  let frame = 0;
  const MAX_FRAMES = 260;

  function animate() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    let alive = false;
    for (const p of particles) {
      p.x  += p.vx;
      p.y  += p.vy;
      p.vy += p.gravity;
      p.rot += p.rotSpeed;
      if (frame > 180) p.opacity = Math.max(0, p.opacity - 0.02);

      if (p.y < canvas.height && p.opacity > 0) alive = true;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = p.opacity;
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }

    frame++;
    if (alive && frame < MAX_FRAMES) {
      requestAnimationFrame(animate);
    } else {
      canvas.style.display = 'none';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  requestAnimationFrame(animate);
}

// ─── DASHBOARD RENDERING ───────────────────────────────────────────────────
let chartInstance = null;

function showDashboard(data) {
  const { byType = {}, totalFiles = 0, totalBytes = 0 } = data;

  // Switch to dashboard tab
  const dashTab = $('tabDashboard');
  dashTab.disabled = false;
  $('tabBadge').classList.remove('hidden');
  switchTab('dashboard');

  // Build dashboard HTML
  const typeEntries = Object.entries(byType).sort((a, b) => b[1].bytes - a[1].bytes);

  const statRows = typeEntries.map(([type, info]) => `
    <div class="dash-stat-row">
      <span class="dash-stat-dot" style="background:${FILE_TYPE_COLORS[type] || FILE_TYPE_COLORS.other}"></span>
      <span class="dash-stat-name">${type}</span>
      <span class="dash-stat-count">${info.count}</span>
      <span class="dash-stat-size">${formatBytes(info.bytes)}</span>
    </div>
  `).join('');

  const errorItems = state.errors.slice(0, 50).map(e => `
    <div class="dash-error-item">
      <span>${escapeHtml(shortenUrl(e.url))}</span>
      <span class="dash-error-msg">${escapeHtml(e.message || '')}</span>
    </div>
  `).join('');

  $('dashboardBody').innerHTML = `
    <div class="dash-grid">
      <div class="dash-card">
        <div class="dash-card-title">File Types</div>
        <div class="chart-wrap">
          <canvas id="typeChart" width="160" height="160"></canvas>
        </div>
      </div>
      <div class="dash-card">
        <div class="dash-card-title">Breakdown</div>
        <div class="dash-stat-rows">${statRows || '<div class="dash-empty">No data</div>'}</div>
      </div>
      <div class="dash-card dash-card-wide">
        <div class="dash-card-title">Failed Downloads (${state.errors.length})</div>
        <div class="dash-error-list">
          ${state.errors.length > 0 ? errorItems : '<div class="dash-no-errors">✓ No errors!</div>'}
        </div>
      </div>
    </div>
    <div class="dash-actions">
      <button class="btn-download-zip" id="btnDownload">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1v9M5 7l3 3 3-3M2 13h12" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>
        Download ZIP  ·  ${formatBytes(totalBytes)}
      </button>
      <button class="btn-new-rip" id="btnNewRip">New Rip</button>
    </div>
  `;

  // Wire up buttons
  $('btnDownload').addEventListener('click', () => {
    if (state.downloadUrl) window.location.href = state.downloadUrl;
  });

  $('btnNewRip').addEventListener('click', resetRip);

  // Render Chart.js donut
  renderTypeChart(byType);
}

function renderTypeChart(byType) {
  if (typeof Chart === 'undefined') return;

  const canvas = $('typeChart');
  if (!canvas) return;

  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }

  const entries = Object.entries(byType).filter(([, v]) => v.count > 0);
  if (entries.length === 0) return;

  const isDark = document.documentElement.dataset.theme !== 'light';

  chartInstance = new Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: entries.map(([k]) => k),
      datasets: [{
        data: entries.map(([, v]) => v.count),
        backgroundColor: entries.map(([k]) => FILE_TYPE_COLORS[k] || FILE_TYPE_COLORS.other),
        borderColor: isDark ? '#12121c' : '#ffffff',
        borderWidth: 2,
        hoverOffset: 6,
      }],
    },
    options: {
      responsive: false,
      cutout: '68%',
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: ctx => ` ${ctx.label}: ${ctx.raw} files`,
          },
          backgroundColor: isDark ? '#1e1e30' : '#ffffff',
          titleColor: isDark ? '#e2e2f0' : '#1a1a2e',
          bodyColor: isDark ? '#6a6a88' : '#5a5a78',
          borderColor: isDark ? '#252538' : '#d8d8ec',
          borderWidth: 1,
        },
      },
    },
  });
}

function shortenUrl(url) {
  try {
    const u = new URL(url);
    return u.hostname + u.pathname.slice(0, 40);
  } catch { return String(url).slice(0, 50); }
}

// ─── TAB SWITCHER ──────────────────────────────────────────────────────────
function switchTab(name) {
  $$('.tab-btn').forEach(btn => {
    const active = btn.dataset.tab === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active);
  });
  $$('.tab-panel').forEach(panel => {
    panel.classList.toggle('hidden', panel.id !== name + 'Panel');
  });
}

// ─── MAIN RIP FLOW ─────────────────────────────────────────────────────────
function getConfig() {
  const types = [...$$('.type-chip')]
    .filter(c => c.querySelector('input').checked)
    .map(c => c.dataset.type);

  return {
    url:       $('urlInput').value.trim(),
    depth:     $('optDepth').value,
    delay:     $('optDelay').value,
    types:     types.join(',') || 'html',
    domain:    $('optDomain').checked ? '1' : '0',
    rewrite:   $('optRewrite').checked ? '1' : '0',
    maxPages:  $('optMaxPages').value,
    userAgent: $('optUserAgent').value,
  };
}

function validateUrl(raw) {
  if (!raw) return { ok: false, error: 'Please enter a URL.' };

  let url = raw;
  if (!/^https?:\/\//i.test(url)) {
    url = 'https://' + url;
    $('urlInput').value = url;
  }

  try {
    new URL(url);
    return { ok: true, url };
  } catch {
    return { ok: false, error: 'Invalid URL — please check the format.' };
  }
}

async function startRip() {
  if (state.status === 'crawling') return;

  const cfg = getConfig();
  const { ok, url, error } = validateUrl(cfg.url);
  if (!ok) {
    toast(error, 'error');
    log(error, 'error');
    return;
  }
  cfg.url = url;

  // Reset state
  state = {
    status: 'crawling',
    jobId: null,
    evtSource: null,
    downloadUrl: null,
    stats: { pages: 0, assets: 0, errors: 0, bytes: 0, discovered: 0, downloaded: 0 },
    speed: { samples: [], lastTotal: 0 },
    errors: [],
    byType: {},
  };

  // Save settings
  Settings.set('depth', cfg.depth);
  Settings.set('delay', cfg.delay);
  Settings.set('types', cfg.types.split(','));
  Settings.set('domain', cfg.domain === '1');
  Settings.set('rewrite', cfg.rewrite === '1');
  Settings.set('maxPages', cfg.maxPages);
  Settings.set('userAgent', cfg.userAgent);

  // UI reset
  clearConsole();
  updateStats();
  setProgressIndeterminate(true);
  $('btnRip').disabled = true;
  $('btnRip').querySelector('.btn-text').textContent = 'RIPPING…';
  $('btnRip').classList.add('pulsing');
  $('actionRow').style.display = '';

  // Reset dashboard tab
  $('tabDashboard').disabled = true;
  $('tabBadge').classList.add('hidden');
  switchTab('console');
  $('dashboardBody').innerHTML = '<div class="dash-empty">Download in progress…</div>';

  log(`Starting: ${url}`, 'info');
  log(`Depth: ${cfg.depth}  ·  Delay: ${cfg.delay}ms  ·  Types: ${cfg.types}`, 'dim');
  log('─'.repeat(48), 'dim');

  const params = new URLSearchParams({
    url:       cfg.url,
    depth:     cfg.depth,
    delay:     cfg.delay,
    types:     cfg.types,
    domain:    cfg.domain,
    rewrite:   cfg.rewrite,
    maxPages:  cfg.maxPages,
    userAgent: cfg.userAgent,
  });

  const evtSource = new EventSource('/api/rip?' + params.toString());
  state.evtSource = evtSource;

  evtSource.onmessage = e => {
    let data;
    try { data = JSON.parse(e.data); } catch { return; }
    handleEvent(data);
  };

  evtSource.onerror = () => {
    if (state.status === 'crawling' || state.status === 'paused') {
      log('Connection lost. Check if the download completed above.', 'warn');
      toast('Connection lost', 'warn');
    }
    evtSource.close();
    setIdleUI();
  };
}

function handleEvent(data) {
  switch (data.type) {
    case 'jobId':
      state.jobId = data.jobId;
      break;

    case 'page':
      state.stats.pages++;
      state.stats.bytes += data.size || 0;
      state.stats.downloaded++;
      trackBytesReceived(data.size || 0);
      log(data.url, 'page', formatBytes(data.size || 0));
      break;

    case 'asset':
      state.stats.assets++;
      state.stats.bytes += data.size || 0;
      state.stats.downloaded++;
      trackBytesReceived(data.size || 0);
      log(data.url, 'asset', formatBytes(data.size || 0));
      break;

    case 'discovered':
      state.stats.discovered += (data.assets || 0) + (data.pages || 0);
      break;

    case 'error':
      state.stats.errors++;
      state.errors.push({ url: data.url, message: data.message });
      log(`${data.url}  —  ${data.message}`, 'error');
      break;

    case 'info':
      log(data.message, 'info');
      break;

    case 'done':
      handleDone(data);
      break;
  }

  updateStats();
}

function handleDone(data) {
  state.status = 'done';
  state.downloadUrl = data.zipUrl;
  state.byType = data.byType || {};

  const { pages, assets, errors } = state.stats;
  log('─'.repeat(48), 'dim');
  log(`Complete! ${pages} pages, ${assets} assets, ${errors} errors.`, 'success');
  log(`ZIP ready: ${formatBytes(data.totalBytes || 0)}`, 'success');

  setProgressIndeterminate(false);
  $('progressFill').style.width = '100%';
  $('progressPct').textContent = '100%';

  setIdleUI();

  // Show dashboard
  showDashboard(data);

  // Save to history
  History.add({
    url: $('urlInput').value,
    files: data.totalFiles || (pages + assets),
    bytes: data.totalBytes || 0,
  });

  // Close SSE
  if (state.evtSource) {
    state.evtSource.close();
    state.evtSource = null;
  }

  // Celebrate!
  toast(`Download complete! ${formatBytes(data.totalBytes || 0)}`, 'success', 5000);
  launchConfetti();
}

function setIdleUI() {
  $('btnRip').disabled = false;
  $('btnRip').querySelector('.btn-text').textContent = 'RIP IT';
  $('btnRip').classList.remove('pulsing');
  $('actionRow').style.display = 'none';
  $('btnPause').textContent = '⏸ Pause';
  $('btnPause').classList.remove('active');
}

async function pauseRip() {
  if (!state.jobId) return;

  if (state.status === 'paused') {
    // Resume
    state.status = 'crawling';
    $('btnPause').classList.remove('active');
    $('btnPause').innerHTML = `
      <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
        <rect x="2" y="2" width="4" height="10" rx="1"/>
        <rect x="8" y="2" width="4" height="10" rx="1"/>
      </svg> Pause`;
    try { await fetch(`/api/resume/${state.jobId}`); } catch {}
    toast('Resumed', 'info');
  } else if (state.status === 'crawling') {
    // Pause
    state.status = 'paused';
    $('btnPause').classList.add('active');
    $('btnPause').innerHTML = `
      <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
        <path d="M4 2l8 5-8 5z"/>
      </svg> Resume`;
    try { await fetch(`/api/pause/${state.jobId}`); } catch {}
    toast('Paused', 'warn');
  }
}

async function stopRip() {
  if (!state.jobId) return;
  if (!confirm('Stop the current download?')) return;

  state.status = 'cancelled';
  try { await fetch(`/api/stop/${state.jobId}`); } catch {}

  if (state.evtSource) {
    state.evtSource.close();
    state.evtSource = null;
  }

  setProgressIndeterminate(false);
  setIdleUI();
  log('Download stopped.', 'warn');
  toast('Download stopped', 'warn');
}

function resetRip() {
  clearConsole();
  state.stats = { pages: 0, assets: 0, errors: 0, bytes: 0, discovered: 0, downloaded: 0 };
  state.downloadUrl = null;
  state.byType = {};
  state.errors = [];
  updateStats();
  setProgressIndeterminate(false);
  $('progressFill').style.width = '0%';
  $('progressPct').textContent = '—';
  $('progressMeta').innerHTML = '';
  $('tabDashboard').disabled = true;
  $('tabBadge').classList.add('hidden');
  switchTab('console');
  $('dashboardBody').innerHTML = '<div class="dash-empty">Complete a download to see stats</div>';
  $('urlInput').focus();
}

// ─── THEME ────────────────────────────────────────────────────────────────
function initTheme() {
  const saved = Settings.get('theme');
  applyTheme(saved);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  Settings.set('theme', theme);

  // Update icon
  const btn = $('btnTheme');
  const isLight = theme === 'light';
  btn.setAttribute('title', isLight ? 'Dark mode (T)' : 'Light mode (T)');
  btn.querySelector('svg path').setAttribute(
    'd',
    isLight
      ? 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zm0 1v10a5 5 0 0 1 0-10z'  // half-filled (dark icon)
      : 'M8 11a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm0-8V1M8 15v-2M1 8H3M13 8h2M3.05 3.05L4.46 4.46M11.54 11.54L12.95 12.95M3.05 12.95L4.46 11.54M11.54 4.46L12.95 3.05'  // sun
  );
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme;
  applyTheme(current === 'dark' ? 'light' : 'dark');

  // Re-render chart if it exists (needs color update)
  if (chartInstance && Object.keys(state.byType).length > 0) {
    renderTypeChart(state.byType);
  }
}

// ─── KEYBOARD SHORTCUTS ───────────────────────────────────────────────────
function initKeyboard() {
  document.addEventListener('keydown', e => {
    // Don't intercept when typing in an input
    const tag = document.activeElement?.tagName;
    const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);

    if (e.key === 'Enter' && !inInput) {
      e.preventDefault();
      if (state.status === 'idle' || state.status === 'done' || state.status === 'cancelled') {
        startRip();
      }
      return;
    }

    if (inInput) return; // Don't intercept other keys while in input

    switch (e.key) {
      case ' ':
        e.preventDefault();
        if (state.status === 'crawling' || state.status === 'paused') pauseRip();
        break;
      case 'Escape':
        if (state.status === 'crawling' || state.status === 'paused') stopRip();
        closeKeyHelp();
        break;
      case 't': case 'T':
        toggleTheme();
        break;
      case 'l': case 'L':
        clearConsole();
        break;
      case '?':
        toggleKeyHelp();
        break;
      case '1':
        switchTab('console');
        break;
      case '2':
        if (!$('tabDashboard').disabled) switchTab('dashboard');
        break;
    }

    if ((e.ctrlKey || e.metaKey) && e.key === 'u') {
      e.preventDefault();
      $('urlInput').focus();
      $('urlInput').select();
    }
  });

  // Enter in URL input triggers rip
  $('urlInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') startRip();
  });
}

// ─── KEYBOARD HELP MODAL ──────────────────────────────────────────────────
function toggleKeyHelp() {
  const backdrop = $('keyHelpBackdrop');
  const isVisible = backdrop.style.display !== 'none';
  backdrop.style.display = isVisible ? 'none' : 'grid';
}

function closeKeyHelp() {
  $('keyHelpBackdrop').style.display = 'none';
}

// ─── DRAG & DROP ──────────────────────────────────────────────────────────
function initDragDrop() {
  const zone = $('dropZone');
  const input = $('urlInput');

  // App-wide drag detection
  document.addEventListener('dragover', e => {
    e.preventDefault();
    zone.classList.add('drag-over');
  });

  document.addEventListener('dragleave', e => {
    if (!document.elementFromPoint(e.clientX, e.clientY)) {
      zone.classList.remove('drag-over');
    }
  });

  document.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('drag-over');

    // Try to extract a URL from the dropped data
    const text = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list');
    if (text) {
      const url = text.split('\n')[0].trim().replace(/^#.*/, '');
      if (url) {
        input.value = url;
        input.focus();
        toast('URL loaded — press Enter to start!', 'info');
      }
    }
  });

  // Paste detection: auto-populate if paste contains a URL
  document.addEventListener('paste', e => {
    if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    const text = (e.clipboardData || window.clipboardData)?.getData('text');
    if (text && /^https?:\/\//i.test(text.trim())) {
      input.value = text.trim();
      input.focus();
      toast('URL pasted!', 'info');
    }
  });
}

// ─── CONTROL WIRING ───────────────────────────────────────────────────────
function initControls() {
  // Main RIP button
  $('btnRip').addEventListener('click', startRip);

  // Pause / Stop
  $('btnPause').addEventListener('click', pauseRip);
  $('btnStop').addEventListener('click', stopRip);

  // Clear console
  $('btnClearConsole').addEventListener('click', clearConsole);

  // Depth slider
  $('optDepth').addEventListener('input', e => {
    const val = parseInt(e.target.value, 10);
    updateDepthLabel(val);
    Settings.set('depth', val);
  });

  // Delay slider
  $('optDelay').addEventListener('input', e => {
    $('delayValue').textContent = e.target.value;
    Settings.set('delay', parseInt(e.target.value, 10));
  });

  // Type chip checkboxes
  $$('.type-chip').forEach(chip => {
    chip.addEventListener('change', () => {
      const checked = chip.querySelector('input').checked;
      chip.classList.toggle('active', checked);
      const types = [...$$('.type-chip input:checked')].map(i => i.closest('.type-chip').dataset.type);
      Settings.set('types', types);
    });

    // Initialize active class from checkbox state
    const cb = chip.querySelector('input');
    chip.classList.toggle('active', cb.checked);
  });

  // Select all types
  $('btnSelectAll').addEventListener('click', () => {
    $$('.type-chip input').forEach(cb => {
      cb.checked = true;
      cb.closest('.type-chip').classList.add('active');
    });
    Settings.set('types', [...$$('.type-chip')].map(c => c.dataset.type));
  });

  // Domain toggle
  $('optDomain').addEventListener('change', e => Settings.set('domain', e.target.checked));

  // Rewrite toggle
  $('optRewrite').addEventListener('change', e => Settings.set('rewrite', e.target.checked));

  // Max pages / UA settings
  $('optMaxPages').addEventListener('change', e => Settings.set('maxPages', parseInt(e.target.value, 10)));
  $('optUserAgent').addEventListener('change', e => Settings.set('userAgent', e.target.value));

  // Tab buttons
  $$('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!btn.disabled) switchTab(btn.dataset.tab);
    });
  });

  // Theme toggle
  $('btnTheme').addEventListener('click', toggleTheme);

  // Keyboard help
  $('btnKeyHelp').addEventListener('click', toggleKeyHelp);
  $('btnCloseKeyHelp').addEventListener('click', closeKeyHelp);
  $('keyHelpBackdrop').addEventListener('click', e => {
    if (e.target === $('keyHelpBackdrop')) closeKeyHelp();
  });

  // History
  $('btnClearHistory').addEventListener('click', () => {
    if (confirm('Clear download history?')) {
      History.clear();
      toast('History cleared', 'info');
    }
  });
}

// ─── INIT ─────────────────────────────────────────────────────────────────
function init() {
  Settings.load();
  History.render();
  initTheme();
  initControls();
  initKeyboard();
  initDragDrop();

  // Animate entrance
  document.querySelectorAll('.panel-left, .panel-right').forEach((el, i) => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    requestAnimationFrame(() => {
      el.style.transition = `opacity 0.4s ease ${i * 0.1}s, transform 0.4s ease ${i * 0.1}s`;
      el.style.opacity = '1';
      el.style.transform = '';
    });
  });

  // Focus URL input on load
  setTimeout(() => $('urlInput').focus(), 300);
}

document.addEventListener('DOMContentLoaded', init);
