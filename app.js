// Finger tapping analyzer: UI, on-device hand tracking (MediaPipe), results and saved runs.
import { analyze, describe } from './analysis.js';

{
const $ = id => document.getElementById(id);
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 1) => Number.isFinite(x) ? x.toFixed(d) : '–';
const signed = (x, d = 0) => Number.isFinite(x) ? (x > 0 ? '+' : '') + x.toFixed(d) : '–';

// ---------------- Tabs ----------------
function show(tab) {
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', b.dataset.tab === tab);
  for (const s of ['learn', 'run', 'cmp']) $(s).hidden = s !== tab;
  if (tab === 'cmp') renderTable();
  window.scrollTo({ top: 0 });
}
for (const b of document.querySelectorAll('nav button')) b.addEventListener('click', () => show(b.dataset.tab));
for (const b of document.querySelectorAll('[data-go]')) b.addEventListener('click', () => show(b.dataset.go));

// ---------------- Hand-tracking engine ----------------
let landmarker = null;
const engineMsg = (txt, frac) => { $('engine').textContent = txt; if (frac != null) $('ebar').firstElementChild.style.width = Math.round(frac * 100) + '%'; };

async function fetchBytes(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Could not download ' + url + ' (' + r.status + ')');
  const total = +r.headers.get('content-length') || 0;
  if (!r.body) { const b = new Uint8Array(await r.arrayBuffer()); onProgress(b.length, b.length); return b; }
  const reader = r.body.getReader(), chunks = [];
  let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; onProgress(got, total); }
  const out = new Uint8Array(got); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

async function loadEngine() {
  try {
    engineMsg('Loading the hand-tracking engine (about 17 MB, first time only)…', 0.02);
    const { FilesetResolver, HandLandmarker } = await import('./lib/vision_bundle.mjs');
    const fileset = await FilesetResolver.forVisionTasks(new URL('wasm', import.meta.url).href);
    engineMsg('Downloading the hand model…', 0.1);
    const model = await fetchBytes(new URL('models/hand_landmarker.task', import.meta.url).href, (g, t) =>
      engineMsg('Downloading the hand model… ' + (g / 1e6).toFixed(1) + (t ? ' of ' + (t / 1e6).toFixed(1) : '') + ' MB', t ? 0.1 + 0.85 * g / t : null));
    const make = delegate => HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: model, delegate }, runningMode: 'VIDEO', numHands: 1,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    try { landmarker = await make('GPU'); } catch { landmarker = await make('CPU'); }
    engineMsg('Engine ready.', 1);
    updateGo();
  } catch (e) {
    console.error(e);
    engineMsg('The hand-tracking engine could not load.', 0);
    $('loaderr').innerHTML = '<div class="err">The engine failed to start: ' + esc(e.message || e) + '. Try reloading the page, or open it in Chrome or Safari. If it keeps failing, copy this message into the chat.</div>';
  }
}
loadEngine();

const updateGo = () => { $('go').disabled = !(landmarker && $('file').files.length); };
$('file').addEventListener('change', updateGo);

// ---------------- Per-frame measurements ----------------
const FINGERS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

function sample(res, t, W, H) {
  const lm = res.landmarks?.[0], wl = res.worldLandmarks?.[0];
  if (!lm || !wl) return { t, ok: false };
  const L = Math.max(W, H);
  const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const d2 = (a, b) => Math.hypot((a.x - b.x) * W / L, (a.y - b.y) * H / L);
  const size3 = d3(wl[0], wl[9]), size2 = d2(lm[0], lm[9]);
  return {
    t, ok: true,
    r3: d3(wl[4], wl[8]) / size3,         // thumb–index opening, in hand sizes (3D, angle-robust)
    r2: d2(lm[4], lm[8]) / size2,         // same, as the camera sees it (2D)
    cm: d3(wl[4], wl[8]) * 100,           // rough centimetres (model's 3D estimate)
    hs: size2,                            // how big the hand is in the picture
    edge: lm.some(p => p.x < 0.01 || p.x > 0.99 || p.y < 0.01 || p.y > 0.99),
  };
}

const lumCanvas = document.createElement('canvas'); lumCanvas.width = lumCanvas.height = 24;
const lumCtx = lumCanvas.getContext('2d', { willReadFrequently: true });
function brightness(v) {
  try {
    lumCtx.drawImage(v, 0, 0, 24, 24);
    const d = lumCtx.getImageData(0, 0, 24, 24).data; let s = 0;
    for (let i = 0; i < d.length; i += 4) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return s / (d.length / 4);
  } catch { return NaN; }
}

const prev = $('prev'), pctx = prev.getContext('2d');
function draw(v, lm) {
  pctx.drawImage(v, 0, 0, prev.width, prev.height);
  if (!lm) return;
  const P = p => [p.x * prev.width, p.y * prev.height];
  pctx.lineWidth = 3; pctx.strokeStyle = 'rgba(255,255,255,.8)';
  for (const [a, b] of FINGERS) { pctx.beginPath(); pctx.moveTo(...P(lm[a])); pctx.lineTo(...P(lm[b])); pctx.stroke(); }
  pctx.strokeStyle = '#e0115f'; pctx.lineWidth = 5;
  pctx.beginPath(); pctx.moveTo(...P(lm[4])); pctx.lineTo(...P(lm[8])); pctx.stroke();
  pctx.fillStyle = '#e0115f';
  for (const i of [4, 8]) { pctx.beginPath(); pctx.arc(...P(lm[i]), 8, 0, 7); pctx.fill(); }
}

// ---------------- Video processing ----------------
const once = (el, ev) => new Promise((res, rej) => {
  const ok = () => { el.removeEventListener('error', bad); res(); };
  const bad = () => { el.removeEventListener(ev, ok); rej(new Error('This video could not be opened. Try recording again with the normal camera app (MP4 or MOV).')); };
  el.addEventListener(ev, ok, { once: true }); el.addEventListener('error', bad, { once: true });
});
let tsBase = 0; // MediaPipe needs ever-increasing timestamps across all runs

// Step through the video frame by frame: seek, wait for the frame to be shown, detect.
// Deterministic on any phone: no frame is skipped, however slow the device.
const shown = v => new Promise(res => {
  let done = false;
  const finish = t => { if (!done) { done = true; res(t); } };
  if (v.requestVideoFrameCallback) v.requestVideoFrameCallback((n, m) => finish(m.mediaTime));
  v.addEventListener('seeked', () => setTimeout(() => finish(null), v.requestVideoFrameCallback ? 250 : 0), { once: true });
});

async function track(v, onProgress) {
  const W = v.videoWidth, H = v.videoHeight, dur = v.duration;
  const frames = [], seen = new Set();
  const base = tsBase + 1000;
  let step = 1 / 60, tries = 0, n = 0;
  for (let t = step / 2; t < dur; t += step) {
    const p = shown(v);
    v.currentTime = t;
    const mt = await p;
    tries++;
    const ft = mt ?? t;                            // the real time of the frame on screen
    const key = Math.round(ft * 1000);
    if (seen.has(key)) {                           // same frame as before: skip it
      // A 30 fps video stepped at 60 per second repeats every frame: switch to 30.
      if (tries === 40 && seen.size < 26) step = 1 / 30;
      continue;
    }
    seen.add(key);
    const ts = base + key;
    const res = landmarker.detectForVideo(v, ts);
    tsBase = Math.max(tsBase, ts);
    const f = sample(res, ft, W, H);
    if (n % 8 === 0) f.lum = brightness(v);
    if (n % 2 === 0) draw(v, res.landmarks?.[0]);
    frames.push(f); n++;
    onProgress(Math.min(1, t / dur));
  }
  frames.sort((a, b) => a.t - b.t);
  const dts = frames.slice(1).map((f, i) => f.t - frames[i].t).sort((a, b) => a - b);
  const nativeFps = dts.length > 5 ? 1 / dts[dts.length >> 1] : NaN;
  return { frames, nativeFps };
}

let busy = false;
$('go').addEventListener('click', async () => {
  if (busy || !landmarker) return;
  const file = $('file').files[0];
  if (!file) return;
  busy = true; $('go').disabled = true; $('out').innerHTML = '';
  const v = $('vid');
  const status = t => { $('pstat').textContent = t; };
  try {
    if (v.src) URL.revokeObjectURL(v.src);
    v.src = URL.createObjectURL(file);
    await once(v, 'loadedmetadata');
    if (!v.videoWidth) throw new Error('This video has no picture that the browser can read. Try recording with the normal camera app.');
    if (!Number.isFinite(v.duration) || v.duration > 120) throw new Error('Please use a video shorter than 2 minutes (about 15 seconds is ideal).');
    prev.width = 640; prev.height = Math.round(640 * v.videoHeight / v.videoWidth);
    status('Tracking the hand frame by frame… this takes about 2–4 times the video length.');
    const run = await track(v, p => { $('pbar').style.width = Math.round(p * 100) + '%'; });
    const result = analyze(run.frames, { nativeFps: run.nativeFps });
    status('Done. ' + run.frames.length + ' frames analyzed.');
    const rec = save(result, file.name);
    renderResult(result, rec);
  } catch (e) {
    console.error(e);
    status('Stopped.');
    $('out').innerHTML = '<div class="panel"><div class="err">' + esc(e.message || e) + '</div></div>';
  } finally {
    v.pause(); busy = false; updateGo();
  }
});

// ---------------- Results ----------------
const GRADE = {
  good: ['good', 'Good recording', 'The video is clear enough to trust these measurements.'],
  warn: ['warn', 'Usable, read with care', 'The numbers below are usable, but fixing the points listed will make them more reliable.'],
  retake: ['retake', 'Please record again', 'This video cannot be measured reliably. Fix the points below and record again.'],
};

function renderResult(r, rec) {
  const q = r.quality, m = r.metrics, [cls, title, sub] = GRADE[q.grade];
  let h = '<div class="panel"><h2>Result: ' + esc(rec.person || 'unnamed') + ', ' + esc(rec.hand) + ' hand, ' + esc(rec.kind) + '</h2>' +
    '<p><span class="tag ' + cls + '">' + title + '</span> ' + sub + '</p>';
  if (q.issues.length) h += '<ul class="issues">' + q.issues.map(i => '<li><b>' + esc(i.msg) + '</b><span>Fix: ' + esc(i.fix) + '</span></li>').join('') + '</ul>';
  h += '<p class="note" style="margin-top:10px">Video: ' + fmt(q.stats.duration) + ' s · hand found in ' + Math.round(q.stats.detRate * 100) + '% of frames · ' + fmt(q.stats.sampleHz, 0) + ' frames per second analyzed' + (Number.isFinite(q.stats.nativeFps) ? ' (video recorded at about ' + fmt(q.stats.nativeFps, 0) + ' fps)' : '') + '</p></div>';

  if (m) {
    const fadeHi = m.ampFade <= -25, rhythmHi = m.rhythmCV >= 25;
    const tiles = [
      ['Tapping speed', fmt(m.rate) + ' taps/s', m.taps + ' taps in ' + fmt(m.tapSeconds) + ' s. Slower tapping is one sign of bradykinesia.', false],
      ['Tap size', Math.round(m.ampMean * 100) + '% of hand', 'Average opening between thumb and index, compared with your hand size' + (Number.isFinite(m.ampCm) ? ' (roughly ' + fmt(m.ampCm) + ' cm)' : '') + '.', false],
      ['Size fading', signed(m.ampFade) + '%', 'Change in tap size from the first tap to the last. Strongly negative means the taps got smaller.', fadeHi],
      ['Speed fading', signed(m.speedFade) + '%', 'Change in how fast the fingers open, first tap to last.', m.speedFade <= -25],
      ['Rhythm irregularity', fmt(m.rhythmCV, 0) + '%', 'How much the time between taps varies. Lower is steadier.', rhythmHi],
      ['Pauses', String(m.hesitations + m.halts), 'Gaps much longer than your usual tap (' + m.hesitations + ' hesitations, ' + m.halts + ' halts).', m.halts > 0],
    ];
    h += '<div class="panel"><h2>Measurements</h2>' + describe(m).map(s => '<p>' + esc(s) + '</p>').join('') +
      '<div class="tiles">' + tiles.map(([k, v, d, hi]) => '<div class="tile' + (hi ? ' hi' : '') + '"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="d">' + d + '</div></div>').join('') + '</div></div>';
    const maxA = Math.max(...r.cycles.map(c => c.amp));
    h += '<div class="grid"><div class="panel"><h3>Finger opening over time</h3><p class="note">Each wave is one tap; pink dots are the widest point of each tap.</p><svg id="trace" role="img" aria-label="Line chart of the thumb–index opening over time"></svg></div>' +
      '<div class="panel"><h3>Size of each tap, in order</h3><p class="note">Bars shrinking from left to right means the taps faded.</p><div class="bars" role="img" aria-label="Bar chart of tap sizes in order">' +
      r.cycles.map((c, i) => '<i style="height:' + Math.max(2, c.amp / maxA * 100).toFixed(1) + '%"' + (i === r.cycles.length - 1 ? ' class="last"' : '') + ' title="Tap ' + (i + 1) + ': ' + Math.round(c.amp * 100) + '%"></i>').join('') +
      '</div><div class="row note" style="justify-content:space-between"><span>first tap</span><span>last tap</span></div></div></div>';
  }
  h += '<div class="row"><button class="btn" id="again">Analyze another video</button><button class="btn alt" data-go2="cmp">Compare results</button></div>';
  $('out').innerHTML = h;
  $('again').addEventListener('click', () => { $('file').value = ''; updateGo(); $('out').innerHTML = ''; window.scrollTo({ top: 0 }); });
  $('out').querySelector('[data-go2]').addEventListener('click', () => show('cmp'));
  if (m) drawTrace(r);
  $('out').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

let traceRO = null;
function drawTrace(r) {
  const svg = $('trace');
  const paint = () => {
    const W = svg.clientWidth || 600, H = 220, pad = 30;
    const { t, s } = r.series;
    const t0 = t[0], t1 = t[t.length - 1], lo = Math.min(...s), hi = Math.max(...s);
    const X = x => pad + (x - t0) / (t1 - t0 || 1) * (W - pad - 8), Y = y => H - pad - (y - lo) / (hi - lo || 1) * (H - pad - 10);
    const step = Math.max(1, Math.floor(s.length / 800));
    let d = '';
    for (let i = 0; i < s.length; i += step) d += (d ? 'L' : 'M') + X(t[i]).toFixed(1) + ' ' + Y(s[i]).toFixed(1);
    const ticks = [];
    for (let x = Math.ceil(t0); x <= t1; x += Math.max(1, Math.round((t1 - t0) / 6))) ticks.push(x);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.innerHTML = '<line x1="' + pad + '" y1="' + (H - pad) + '" x2="' + W + '" y2="' + (H - pad) + '" stroke="currentColor" opacity=".3"/>' +
      ticks.map(x => '<text x="' + X(x) + '" y="' + (H - 10) + '" font-size="12" text-anchor="middle" fill="currentColor" opacity=".7">' + x + ' s</text>').join('') +
      '<path d="' + d + '" fill="none" stroke="currentColor" stroke-width="1.6"/>' +
      r.cycles.map(c => { const i = Math.round((c.tPeak - t0) / (t[1] - t0)); return '<circle cx="' + X(c.tPeak) + '" cy="' + Y(s[Math.min(s.length - 1, i)]) + '" r="4" fill="#e0115f"/>'; }).join('');
  };
  traceRO?.disconnect();
  traceRO = new ResizeObserver(paint); traceRO.observe(svg);
}

// ---------------- Saved runs ----------------
const KEY = 'fingertap.runs.v1';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
const store = runs => { try { localStorage.setItem(KEY, JSON.stringify(runs)); } catch {} };
let memRuns = load();

function save(r, fileName) {
  const m = r.metrics, q = r.quality;
  const rec = {
    id: Date.now(), when: new Date().toLocaleString(), person: $('person').value.trim(), hand: $('hand').value, kind: $('kind').value, file: fileName,
    grade: q.grade, issues: q.issues.map(i => i.msg).join(' | '), seconds: +fmt(q.stats.duration), detected: Math.round(q.stats.detRate * 100), fps: Math.round(q.stats.sampleHz),
    ...(m ? {
      taps: m.taps, rate: +fmt(m.rate, 2), size: Math.round(m.ampMean * 100), cm: +fmt(m.ampCm), sizeFade: Math.round(m.ampFade), speed: +fmt(m.speedMean, 2), speedFade: Math.round(m.speedFade),
      rhythm: Math.round(m.rhythmCV), pauses: m.hesitations + m.halts, tapSizes: r.cycles.map(c => Math.round(c.amp * 100)).join(' '),
    } : {}),
  };
  memRuns.push(rec); store(memRuns);
  return rec;
}

const COLS = [['person', 'Person'], ['hand', 'Hand'], ['kind', 'Type'], ['grade', 'Quality'], ['rate', 'Taps/s'], ['size', 'Size %'], ['sizeFade', 'Size fading %'], ['speedFade', 'Speed fading %'], ['rhythm', 'Rhythm %'], ['pauses', 'Pauses']];
function renderTable() {
  if (!memRuns.length) { $('tbl').innerHTML = '<p>No results yet. Analyze a video first.</p>'; return; }
  $('tbl').innerHTML = '<table class="stack"><thead><tr>' + COLS.map(c => '<th>' + c[1] + '</th>').join('') + '<th></th></tr></thead><tbody>' +
    memRuns.map(r => '<tr>' + COLS.map(([k]) => '<td>' + (k === 'grade' ? '<span class="tag ' + esc(r.grade) + '">' + esc(GRADE[r.grade]?.[1] || r.grade) + '</span>' : esc(r[k] ?? '–')) + '</td>').join('') +
      '<td><button data-del="' + r.id + '">Delete</button></td></tr>').join('') + '</tbody></table>';
  for (const b of $('tbl').querySelectorAll('[data-del]')) b.addEventListener('click', () => { memRuns = memRuns.filter(r => r.id !== +b.dataset.del); store(memRuns); renderTable(); });
}

const CSV_KEYS = ['when', 'person', 'hand', 'kind', 'file', 'grade', 'issues', 'seconds', 'detected', 'fps', 'taps', 'rate', 'size', 'cm', 'sizeFade', 'speed', 'speedFade', 'rhythm', 'pauses', 'tapSizes'];
const csv = () => [CSV_KEYS.join(','), ...memRuns.map(r => CSV_KEYS.map(k => '"' + String(r[k] ?? '').replace(/"/g, '""') + '"').join(','))].join('\n');

$('copy').addEventListener('click', async () => {
  if (!memRuns.length) { $('copied').textContent = 'Nothing to copy yet.'; return; }
  const text = csv();
  try { await navigator.clipboard.writeText(text); $('copied').textContent = 'Copied. Paste it into the chat.'; $('copybox').innerHTML = ''; }
  catch {
    $('copied').textContent = 'Automatic copy is blocked here: select the text below and copy it.';
    $('copybox').innerHTML = '<textarea readonly aria-label="Results as CSV">' + esc(text) + '</textarea>';
    $('copybox').firstChild.select();
  }
});
$('clear').addEventListener('click', () => {
  const b = $('clear');
  if (b.dataset.armed) { memRuns = []; store(memRuns); renderTable(); b.textContent = 'Delete all'; delete b.dataset.armed; }
  else { b.dataset.armed = 1; b.textContent = 'Press again to delete all'; setTimeout(() => { b.textContent = 'Delete all'; delete b.dataset.armed; }, 4000); }
});
}
