// Finger tapping analyzer: UI, on-device hand tracking (MediaPipe), results and saved runs.
import { analyze, describe } from './analysis.js';
import { estimateScore, LABELS } from './score.js';
import { analyzeTremor, describeTremor, ampBand, constancyBand, PRESENT_CM } from './tremor.js';
import { FINGERS, createLandmarker, nextTs, sample, brightness, trackVideo } from './tracker.js';

{
const $ = id => document.getElementById(id);
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 1) => Number.isFinite(x) ? x.toFixed(d) : '–';
const signed = (x, d = 0) => Number.isFinite(x) ? (x > 0 ? '+' : '') + x.toFixed(d) : '–';

// ---------------- Tabs ----------------
function show(tab) {
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', b.dataset.tab === tab);
  for (const s of ['learn', 'run', 'cmp']) $(s).hidden = s !== tab;
  if (tab !== 'run' && camStream) stopCamera();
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
    engineMsg('Downloading the hand model…', 0.1);
    const model = await fetchBytes(new URL('models/hand_landmarker.task', import.meta.url).href, (g, t) =>
      // The server may send the file compressed: then the announced size is smaller than what arrives.
      engineMsg('Downloading the hand model… ' + (g / 1e6).toFixed(1) + ' MB', t && g <= t ? 0.1 + 0.85 * g / t : null));
    landmarker = await createLandmarker(model);
    engineMsg('Engine ready.', 1);
    updateGo();
  } catch (e) {
    console.error(e);
    engineMsg('The hand-tracking engine could not load.', 0);
    $('loaderr').innerHTML = '<div class="err">The engine failed to start: ' + esc(e.message || e) + '. Try reloading the page, or open it in Chrome or Safari. If it keeps failing, copy this message into the chat.</div>';
  }
}
loadEngine();

// Which test: finger tapping, or the tremor check. The recording types and button labels follow.
const KINDS = {
  tap: ['A · Normal', 'B · Slow on purpose', 'C · Fading', 'Other'],
  tremor: ['Real (as it is)', 'Steady on purpose', 'Acted rest tremor', 'Acted shake with arm out', 'Other'],
};
const testNow = () => $('test').value;
const recSeconds = () => testNow() === 'tremor' ? TREMOR.rest + TREMOR.posture : RECORD_SECONDS;
function syncTest() {
  const k = $('kind'), cur = k.value;
  k.innerHTML = KINDS[testNow()].map(x => '<option>' + esc(x) + '</option>').join('');
  if ([...k.options].some(o => o.value === cur)) k.value = cur;
  $('recbtn').textContent = 'Record ' + recSeconds() + ' seconds';
  $('testhelp').textContent = testNow() === 'tremor'
    ? '25 seconds: 10 s with the hand resting, then 15 s with the arm held straight out. The page tells you when to switch.'
    : '12 seconds of tapping the index finger on the thumb, fast and wide.';
}
$('test').addEventListener('change', () => { if (recording) return; syncTest(); $('out').innerHTML = ''; });

const updateGo = () => { $('go').disabled = !(landmarker && $('file').files.length) || busy; $('camon').disabled = !landmarker || busy || !!camStream; };
$('file').addEventListener('change', updateGo);

const prev = $('prev'), pctx = prev.getContext('2d');
function draw(v, lm, mirror = false) {
  if (mirror) { pctx.save(); pctx.translate(prev.width, 0); pctx.scale(-1, 1); }
  pctx.drawImage(v, 0, 0, prev.width, prev.height);
  if (mirror) pctx.restore();
  if (!lm) return;
  const P = p => [(mirror ? 1 - p.x : p.x) * prev.width, p.y * prev.height];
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
let busy = false;
$('go').addEventListener('click', async () => {
  if (busy || !landmarker) return;
  const file = $('file').files[0];
  if (!file) return;
  if (camStream) stopCamera();
  busy = true; $('go').disabled = true; $('out').innerHTML = '';
  const v = $('vid');
  const status = t => { $('pstat').textContent = t; };
  try {
    if (v.src) URL.revokeObjectURL(v.src);
    v.src = URL.createObjectURL(file);
    await once(v, 'loadedmetadata');
    if (!v.videoWidth) throw new Error('This video has no picture that the browser can read. Try recording with the normal camera app.');
    if (!Number.isFinite(v.duration) || v.duration > 120) throw new Error('Please use a video shorter than 2 minutes (about ' + recSeconds() + ' seconds is ideal).');
    prev.width = 640; prev.height = Math.round(640 * v.videoHeight / v.videoWidth);
    status('Tracking the hand frame by frame… this takes about 2–4 times the video length.');
    const run = await trackVideo(v, landmarker, {
      onStep: (res, n) => { if (n % 2 === 0) draw(v, res.landmarks?.[0]); },
      onProgress: p => { $('pbar').style.width = Math.round(p * 100) + '%'; },
    });
    status('Done. ' + run.frames.length + ' frames analyzed.');
    if (testNow() === 'tremor') {
      const result = analyzeTremor(run.frames, { nativeFps: run.nativeFps });
      renderTremor(result, saveTremor(result, file.name));
    } else {
      const result = analyze(run.frames, { nativeFps: run.nativeFps });
      renderResult(result, save(result, file.name));
    }
  } catch (e) {
    console.error(e);
    status('Stopped.');
    $('out').innerHTML = '<div class="panel"><div class="err">' + esc(e.message || e) + '</div></div>';
  } finally {
    v.pause(); busy = false; updateGo();
  }
});


// ---------------- Live filming ----------------
// The camera frames are tracked as they arrive. Before recording, a checklist shows whether
// the hand is found, big enough, fully in frame and well lit, so bad recordings are caught early.
let camStream = null, liveLoop = 0, recording = null, liveHist = [];
const cam = $('cam');
const RECORD_SECONDS = 12, COUNTDOWN = 3;
const TREMOR = { rest: 10, posture: 15 };   // seconds in each position

function stopCamera() {
  cancelAnimationFrame(liveLoop); if (liveLoop && cam.cancelVideoFrameCallback) cam.cancelVideoFrameCallback(liveLoop); liveLoop = 0;
  camStream?.getTracks().forEach(t => t.stop()); camStream = null;
  recording = null;
  $('checks').hidden = true; $('recbtn').disabled = true; $('camoff').hidden = true; $('test').disabled = false;
  updateGo();
}

const minHs = () => testNow() === 'tremor' ? 0.06 : 0.08;
function renderChecks() {
  const now = performance.now();
  liveHist = liveHist.filter(h => now - h.at < 1500);
  const found = liveHist.filter(h => h.ok);
  const rate = liveHist.length ? found.length / liveHist.length : 0;
  const hs = found.length ? found.reduce((a, h) => a + h.hs, 0) / found.length : 0;
  const edge = found.some(h => h.edge);
  const lums = liveHist.map(h => h.lum).filter(Number.isFinite);
  const lum = lums.length ? lums.reduce((a, b) => a + b, 0) / lums.length : NaN;
  const fps = liveHist.length / 1.5;
  const items = [
    [rate > 0.9, rate > 0.9 ? 'Hand found' : 'Show one hand'],
    [hs >= minHs(), hs >= minHs() ? 'Close enough' : 'Move closer'],
    [found.length > 0 && !edge, edge ? 'Hand touches the edge' : 'Fully in frame'],
    [!(lum < 60), lum < 60 ? 'Too dark' : 'Light OK'],
    [fps >= 20, fps >= 20 ? 'Tracking ' + Math.round(fps) + ' fps' : 'Slow tracking (' + Math.round(fps) + ' fps)'],
  ];
  $('checks').innerHTML = items.map(([y, t]) => '<li' + (y ? ' class="y"' : '') + '>' + (y ? '✓ ' : '✗ ') + esc(t) + '</li>').join('');
  return items.slice(0, 4).every(i => i[0]);
}

// Run once per new camera frame where the browser supports it (no repeated frames, steadier timing,
// which tremor frequency needs); otherwise once per screen refresh.
const nextFrame = () => { liveLoop = cam.requestVideoFrameCallback ? cam.requestVideoFrameCallback(liveFrame) : requestAnimationFrame(liveFrame); };
function liveFrame(cbNow, meta) {
  if (!camStream) return;
  if (cam.readyState >= 2) {
    const now = meta?.expectedDisplayTime ?? performance.now();
    const res = landmarker.detectForVideo(cam, nextTs(now));
    const W = cam.videoWidth, H = cam.videoHeight;
    if (prev.width !== 640 || prev.height !== Math.round(640 * H / W)) { prev.width = 640; prev.height = Math.round(640 * H / W); }
    const mirror = camMirror;
    draw(cam, res.landmarks?.[0], mirror);
    const lumNow = liveHist.length % 6 === 0 ? brightness(cam) : NaN;
    const smp = sample(res, 0, W, H);
    liveHist.push({ at: now, ok: smp.ok, hs: smp.hs, edge: smp.edge, lum: lumNow });
    const ready = renderChecks();
    if (!recording) $('recbtn').disabled = false;
    if (recording) {
      const el = (now - recording.start) / 1000;
      if (el < 0) {
        pctx.fillStyle = 'rgba(11,31,75,.55)'; pctx.fillRect(0, 0, prev.width, prev.height);
        pctx.fillStyle = '#fff'; pctx.font = '700 120px "Red Hat Display", sans-serif'; pctx.textAlign = 'center'; pctx.textBaseline = 'middle';
        pctx.fillText(String(Math.ceil(-el)), prev.width / 2, prev.height / 2);
        $('pstat').textContent = testNow() === 'tremor' ? 'Get ready: rest the hand, relaxed, where the camera sees it.' : 'Get ready: hold your hand still. Tap as fast and as wide as you can when the count ends.';
      } else {
        smp.t = el; if (Number.isFinite(lumNow)) smp.lum = lumNow;
        recording.frames.push(smp);
        pctx.fillStyle = '#e0115f'; pctx.beginPath(); pctx.arc(24, 24, 10, 0, 7); pctx.fill();
        const total = recSeconds();
        $('pbar').style.width = Math.min(100, el / total * 100) + '%';
        if (testNow() === 'tremor') {
          const rest = el < TREMOR.rest;
          if (!rest && !recording.switched) { recording.switched = true; beep(); }
          banner(rest ? 'REST · hand relaxed · count back from 100 aloud' : 'ARM OUT · straight in front · fingers apart', rest ? Math.ceil(TREMOR.rest - el) : Math.ceil(total - el));
          $('pstat').textContent = rest ? 'Position 1 of 2: let the hand rest, relaxed, and count backwards from 100 out loud. ' + Math.ceil(TREMOR.rest - el) + ' s.'
            : 'Position 2 of 2: hold the arm straight out in front, palm down, fingers apart. Keep still. ' + Math.ceil(total - el) + ' s left.';
        } else $('pstat').textContent = 'Recording… ' + Math.max(0, Math.ceil(total - el)) + ' s left. Tap fast and wide!';
        if (el >= total) { finishLive(); return; }
      }
    } else if (!ready) {
      $('pstat').textContent = 'Fix the red items, then press Record.';
    } else {
      $('pstat').textContent = 'All set. Press Record ' + recSeconds() + ' seconds.';
    }
  }
  nextFrame();
}

// Instruction banner across the top of the live picture.
function banner(text, secs) {
  pctx.fillStyle = 'rgba(11,31,75,.78)'; pctx.fillRect(0, 0, prev.width, 64);
  pctx.fillStyle = '#fff'; pctx.font = '700 22px "Red Hat Text", sans-serif'; pctx.textAlign = 'left'; pctx.textBaseline = 'middle';
  pctx.fillText(text, 48, 32);
  pctx.textAlign = 'right'; pctx.font = '700 30px "Red Hat Display", sans-serif'; pctx.fillText(String(secs), prev.width - 14, 32);
}
// A short tone, so the switch of position is noticed without looking at the screen.
let audio = null;
function beep() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880; g.gain.setValueAtTime(0.25, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.4);
  } catch {}
  navigator.vibrate?.(200);
}

// Camera choice: "f:user" / "f:environment" (phones), or "d:<deviceId>" (a specific camera, e.g. on a computer).
let camMirror = true;
async function openCamera(choice) {
  const [kind, val] = [choice.slice(0, 2), choice.slice(2)];
  const pick = kind === 'd:' ? { deviceId: { exact: val } } : { facingMode: val };
  const tries = [
    { ...pick, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
    pick,                                   // some webcams refuse the size/fps request
    true,                                   // any camera at all
  ];
  let last;
  for (const video of tries) {
    try { return await navigator.mediaDevices.getUserMedia({ audio: false, video }); }
    catch (e) { last = e; if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break; }
  }
  throw last;
}

// After permission, list the real cameras so computers with several can choose.
async function listCameras() {
  try {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && d.deviceId);
    const sel = $('facing'), cur = sel.value;
    for (const o of [...sel.options]) if (o.value.startsWith('d:')) o.remove();
    cams.forEach((c, i) => sel.add(new Option('Camera: ' + (c.label || 'camera ' + (i + 1)), 'd:' + c.deviceId)));
    sel.value = [...sel.options].some(o => o.value === cur) ? cur : sel.options[0].value;
  } catch {}
}

const CAM_ERRORS = {
  NotAllowedError: 'Camera permission was refused. Click the camera or lock icon in the address bar, allow the camera for this site, then press Start camera again.',
  SecurityError: 'The browser blocked the camera here. Open the page directly in Chrome, Edge or Safari (not inside another app), at https://mohalmouie-beep.github.io/fingertap/.',
  NotSupportedError: 'The browser did not allow the camera. Allow camera access for this site (camera or lock icon in the address bar), and open the page directly in Chrome, Edge or Safari, not inside another app.',
  NotFoundError: 'No camera was found. Connect a webcam, or upload a video instead.',
  NotReadableError: 'The camera is busy or blocked by the system. Close other apps using it (Zoom, Teams, FaceTime, the Camera app) and try again. On a Mac, also check System Settings → Privacy & Security → Camera for your browser.',
  AbortError: 'The camera could not start. Close other apps using it and try again.',
  OverconstrainedError: 'This camera could not be opened with the chosen settings. Pick another camera in the list and try again.',
};

$('camon').addEventListener('click', async () => {
  if (!landmarker || camStream) return;
  $('camerr').innerHTML = '';
  try {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(''), { name: 'SecurityError' });
    camStream = await openCamera($('facing').value);
    const settings = camStream.getVideoTracks()[0]?.getSettings?.() || {};
    camMirror = settings.facingMode !== 'environment' && $('facing').value !== 'f:environment';
    cam.srcObject = camStream;
    await cam.play();
    listCameras();
    $('out').innerHTML = ''; $('pbar').style.width = '0%';
    $('checks').hidden = false; $('camoff').hidden = false; updateGo();
    liveHist = [];
    nextFrame();
  } catch (e) {
    console.error(e);
    stopCamera();
    $('camerr').innerHTML = '<div class="err">' + esc(CAM_ERRORS[e?.name] || ('The camera could not start: ' + (e?.message || e?.name || e) + '. Try another browser, or upload a video instead.')) + '</div>';
  }
});
$('camoff').addEventListener('click', stopCamera);
$('facing').addEventListener('change', () => { if (camStream) { stopCamera(); $('camon').click(); } });

$('recbtn').addEventListener('click', () => {
  if (!camStream || recording) return;
  recording = { start: performance.now() + COUNTDOWN * 1000, frames: [] };
  $('recbtn').disabled = true; $('test').disabled = true;
  try { audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch {} // unlock sound on the tap
});

function finishLive() {
  const frames = recording.frames;
  const fps = camStream?.getVideoTracks()[0]?.getSettings?.().frameRate;
  stopCamera();
  $('pstat').textContent = 'Done. ' + frames.length + ' frames analyzed live.';
  if (testNow() === 'tremor') {
    const phases = [{ name: 'rest', start: 0, end: TREMOR.rest }, { name: 'posture', start: TREMOR.rest, end: TREMOR.rest + TREMOR.posture }];
    const result = analyzeTremor(frames, { nativeFps: fps, live: true, phases });
    renderTremor(result, saveTremor(result, 'live recording'));
  } else {
    const result = analyze(frames, { nativeFps: fps, live: true });
    renderResult(result, save(result, 'live recording'));
  }
}

// ---------------- Results ----------------
const GRADE = {
  good: ['good', 'Good recording', 'The video is clear enough to trust these measurements.'],
  warn: ['warn', 'Usable, read with care', 'The numbers below are usable, but fixing the points listed will make them more reliable.'],
  retake: ['retake', 'Please record again', 'This video cannot be measured reliably. Fix the points below and record again.'],
};

// Estimated clinical score, with the honest accuracy figures next to it.
function scorePanel(m, q) {
  const e = q.grade === 'retake' ? null : estimateScore(m);
  if (!e) return '';
  const pct = p => Math.round(p * 100) + '%';
  let h = '<div class="panel"><h2>Estimated finger-tapping score</h2>' +
    '<p><span class="score">' + esc(LABELS[e.best]) + '</span> <span class="note">on the clinical 0–4 scale (MDS-UPDRS item 3.4), average estimate ' + fmt(e.expected) + '</span></p>' +
    '<div class="probs" role="img" aria-label="Likelihood of each score: ' + e.classes.map((c, j) => LABELS[c] + ' ' + pct(e.probs[j])).join(', ') + '">' +
    e.classes.map((c, j) => '<div><span>' + esc(LABELS[c]) + '</span><b><i style="width:' + (e.probs[j] * 100).toFixed(1) + '%"></i></b><span>' + pct(e.probs[j]) + '</span></div>').join('') + '</div>' +
    '<p class="note">How far to trust it: on 234 clinic videos of 118 people (people with Parkinson\'s and healthy controls), this estimate matched the neurologist\'s exact score 60% of the time and was within 1 point 95% of the time, tested on people the model had never seen. Expert raters themselves often differ by a point. It was trained on clinic videos, not home ones, and never saw a score of 4.</p>';
  if (e.outside.length) h += '<p class="note">Some measurements were outside the range seen in the study, so the estimate is less certain.</p>';
  if (q.grade !== 'good') h += '<p class="note"><b>The recording quality was not ideal, so take the estimate with extra care.</b></p>';
  return h + '<p class="note">Research estimate, not a diagnosis. A score of 1 is common in healthy older adults and after fatigue.</p></div>';
}

function renderResult(r, rec) {
  const q = r.quality, m = r.metrics, [cls, title, sub] = GRADE[q.grade];
  let h = '<div class="panel"><h2>Result: ' + esc(rec.person || 'unnamed') + ', ' + esc(rec.hand) + ' hand, ' + esc(rec.kind) + '</h2>' +
    '<p><span class="tag ' + cls + '">' + title + '</span> ' + sub + '</p>';
  if (q.issues.length) h += '<ul class="issues">' + q.issues.map(i => '<li><b>' + esc(i.msg) + '</b><span>Fix: ' + esc(i.fix) + '</span></li>').join('') + '</ul>';
  h += '<p class="note" style="margin-top:10px">Video: ' + fmt(q.stats.duration) + ' s · hand found in ' + Math.round(q.stats.detRate * 100) + '% of frames · ' + fmt(q.stats.sampleHz, 0) + ' frames per second analyzed' + (Number.isFinite(q.stats.nativeFps) ? ' (video recorded at about ' + fmt(q.stats.nativeFps, 0) + ' fps)' : '') + '</p></div>';

  if (m) {
    // Order and reference values come from the validation on 234 clinician-scored videos (validation/README.md):
    // opening speed, tap size and rhythm track the clinician's score best; tapping rate alone does not.
    const ref = 'Healthy people in the validation study: ';
    const tiles = [
      ['Opening speed', fmt(m.speedMean) + ' hands/s', 'How fast the fingers open, in hand sizes per second. ' + ref + 'typically 6–11.', m.speedMean < 4, true],
      ['Tap size', Math.round(m.ampMean * 100) + '% of hand', 'Average opening between thumb and index, compared with your hand size' + (Number.isFinite(m.ampCm) ? ' (roughly ' + fmt(m.ampCm) + ' cm)' : '') + '. ' + ref + 'typically 80–125%.', m.ampMean < 0.5, true],
      ['Rhythm irregularity', fmt(m.rhythmCV, 0) + '%', 'How much the time between taps varies. Lower is steadier. ' + ref + 'usually under 25%.', m.rhythmCV >= 25, true],
      ['Tapping speed', fmt(m.rate) + ' taps/s', 'Over the first ' + m.taps + ' taps (' + fmt(m.tapSeconds) + ' s). ' + ref + 'typically 1.1–2.4. On its own it can mislead: very small, very fast taps can be tremor.', false, false],
      ['Size fading', signed(m.ampFade) + '%', 'Change in tap size from the first tap to the last. Strongly negative means the taps got smaller.', m.ampFade <= -25, false],
      ['Speed fading', signed(m.speedFade) + '%', 'Change in how fast the fingers open, first tap to last.', m.speedFade <= -25, false],
      ['Pauses', String(m.hesitations + m.halts), 'Gaps much longer than your usual tap (' + m.hesitations + ' hesitations, ' + m.halts + ' halts).', m.halts > 0, false],
    ];
    const A = m.all;
    h += scorePanel(m, q);
    h += '<div class="panel"><h2>Measurements</h2><p class="note">Scored on the first ' + m.taps + ' taps, like the clinical test. Whole recording: ' + A.taps + ' taps, ' + fmt(A.rate) + ' taps/s, size fading ' + signed(A.ampFade) + '%. Measures marked <span class="tag strong">strong signal</span> followed the clinicians\' scores most closely in the validation.</p>' + describe(m).map(s => '<p>' + esc(s) + '</p>').join('') +
      '<div class="tiles">' + tiles.map(([k, v, d, hi, strong]) => '<div class="tile' + (hi ? ' hi' : '') + '"><div class="k">' + k + (strong ? ' <span class="tag strong">strong signal</span>' : '') + '</div><div class="v">' + v + '</div><div class="d">' + d + '</div></div>').join('') + '</div></div>';
    const maxA = Math.max(...r.cycles.map(c => c.amp));
    h += '<div class="grid"><div class="panel"><h3>Finger opening over time</h3><p class="note">Each wave is one tap; pink dots are the widest point of each tap.</p><svg id="trace" role="img" aria-label="Line chart of the thumb–index opening over time"></svg></div>' +
      '<div class="panel"><h3>Size of each tap, in order</h3><p class="note">Bars shrinking from left to right means the taps faded. Dark bars are the 10 scored taps.</p><div class="bars" role="img" aria-label="Bar chart of tap sizes in order">' +
      r.cycles.map((c, i) => '<i style="height:' + Math.max(2, c.amp / maxA * 100).toFixed(1) + '%"' + (i >= 10 ? ' class="extra"' : '') + ' title="Tap ' + (i + 1) + ': ' + Math.round(c.amp * 100) + '%"></i>').join('') +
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

// ---------------- Tremor results ----------------
const BAND_WORDS = ['none', 'slight (under 1 cm)', 'mild (1–3 cm)', 'moderate (3–10 cm)', 'severe (10 cm or more)'];
const CONST_WORDS = ['none', 'under a quarter of the time', 'a quarter to half of the time', 'half to three quarters of the time', 'most of the time'];

function phaseCard(title, p, extra = '') {
  if (!p) return '<div class="tile"><div class="k">' + title + '</div><div class="v">–</div><div class="d">Not measured: this position was too short or missing.</div></div>';
  if (!p.present) return '<div class="tile"><div class="k">' + title + '</div><div class="v">No tremor</div><div class="d">Nothing above ' + PRESENT_CM + ' cm (the smallest shake the camera can reliably see).' + extra + '</div></div>';
  return '<div class="tile hi"><div class="k">' + title + '</div><div class="v">' + fmt(p.freq) + ' /s · ' + fmt(p.amp) + ' cm</div><div class="d">Frequency ' + fmt(p.freq) + ' beats per second. Largest shake about ' + fmt(p.amp) + ' cm (' + BAND_WORDS[ampBand(p.amp)] + '), typical ' + fmt(p.ampTypical) + ' cm, seen most at the ' + p.point + '. Present ' + Math.round(p.constancy) + '% of this position.' + extra + '</div></div>';
}

function renderTremor(r, rec) {
  const q = r.quality, s = r.summary, [cls, title, sub] = GRADE[q.grade];
  let h = '<div class="panel"><h2>Tremor check: ' + esc(rec.person || 'unnamed') + ', ' + esc(rec.hand) + ' hand, ' + esc(rec.kind) + '</h2>' +
    '<p><span class="tag ' + cls + '">' + title + '</span> ' + sub + '</p>';
  if (q.issues.length) h += '<ul class="issues">' + q.issues.map(i => '<li><b>' + esc(i.msg) + '</b><span>Fix: ' + esc(i.fix) + '</span></li>').join('') + '</ul>';
  h += '<p class="note" style="margin-top:10px">Video: ' + fmt(q.stats.duration) + ' s · hand found in ' + Math.round(q.stats.detRate * 100) + '% of frames · ' + fmt(q.stats.sampleHz, 0) + ' frames per second tracked</p></div>';
  if (s && q.grade !== 'retake') {
    const P = s.posture;
    const lat = P?.latency != null ? ' It started ' + fmt(P.latency) + ' s after the arm was held still' + (P.reemergent ? ', at the rest-tremor frequency (re-emergent tremor).' : '.') : '';
    h += '<div class="panel"><h2>Measurements</h2>' + describeTremor(s).map(x => '<p>' + esc(x) + '</p>').join('') +
      '<div class="tiles">' + phaseCard('At rest', s.rest) + phaseCard('Arm held out', P, lat) +
      '<div class="tile"><div class="k">Constancy</div><div class="v">' + (s.constancy >= 0 ? Math.round(s.constancy) + '%' : '–') + '</div><div class="d">Share of the whole recording with tremor: ' + CONST_WORDS[s.constancyBand] + '.</div></div></div>' +
      '<p class="note" style="margin-top:12px">Sizes are peak-to-peak movement in the camera\'s view, converted to centimetres from the size of the hand, so they are approximate (±30%). Shaking straight toward or away from the camera is not seen. The bands follow the clinical scale (MDS-UPDRS 3.15, 3.17, 3.18). This check has not yet been compared with neurologists.</p></div>';
    h += '<div class="grid"><div class="panel"><h3>Shake size over time</h3><p class="note">Pink: at rest. Blue: arm held out. Dashed line: the smallest shake counted as tremor.</p><svg id="tenv" role="img" aria-label="Line chart of tremor size in centimetres over the recording"></svg></div>' +
      '<div class="panel"><h3>Rhythm of the shake</h3><p class="note">A tall, narrow peak means a regular tremor; its position is the frequency. Flat means no regular shake.</p><svg id="tspec" role="img" aria-label="Spectrum of hand movement from 0 to 15 beats per second"></svg></div></div>';
  }
  h += '<div class="row"><button class="btn" id="again">Record or analyze another</button><button class="btn alt" data-go2="cmp">Compare results</button></div>';
  $('out').innerHTML = h;
  $('again').addEventListener('click', () => { $('file').value = ''; updateGo(); $('out').innerHTML = ''; window.scrollTo({ top: 0 }); });
  $('out').querySelector('[data-go2]').addEventListener('click', () => show('cmp'));
  if (s && q.grade !== 'retake') drawTremor(r);
  $('out').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

let tremRO = null;
function drawTremor(r) {
  const phs = r.phases.filter(p => !p.missing), col = { rest: '#e0115f', posture: '#3b6fd8' };
  const axis = (svg, W, H, pad, xt, unit, yMax) => '<line x1="' + pad + '" y1="' + (H - pad) + '" x2="' + W + '" y2="' + (H - pad) + '" stroke="currentColor" opacity=".3"/>' +
    xt.map(([x, lab]) => '<text x="' + x + '" y="' + (H - 10) + '" font-size="12" text-anchor="middle" fill="currentColor" opacity=".7">' + lab + '</text>').join('') +
    '<text x="4" y="14" font-size="12" fill="currentColor" opacity=".7">' + unit + ' (max ' + fmt(yMax) + ')</text>';
  const paint = () => {
    // Envelope over time
    let svg = $('tenv'); if (!svg) return;
    let W = svg.clientWidth || 600, H = 220, pad = 30;
    const t0 = Math.min(...phs.map(p => p.t[0])), t1 = Math.max(...phs.map(p => p.t[p.t.length - 1]));
    const yMax = Math.max(PRESENT_CM * 2, ...phs.map(p => p.ampMax));
    let X = x => pad + (x - t0) / (t1 - t0 || 1) * (W - pad - 8), Y = y => H - pad - y / yMax * (H - pad - 22);
    let body = '';
    for (const p of phs) {
      const st = Math.max(1, Math.floor(p.t.length / 500)); let d = '';
      for (let i = 0; i < p.t.length; i += st) d += (d ? 'L' : 'M') + X(p.t[i]).toFixed(1) + ' ' + Y(p.env[i]).toFixed(1);
      body += '<path d="' + d + '" fill="none" stroke="' + col[p.name] + '" stroke-width="2"/>';
    }
    const P = phs.find(p => p.name === 'posture');
    if (P?.latency != null) body += '<line x1="' + X(P.start + P.latency) + '" x2="' + X(P.start + P.latency) + '" y1="22" y2="' + (H - pad) + '" stroke="currentColor" opacity=".5"/><text x="' + (X(P.start + P.latency) + 4) + '" y="34" font-size="12" fill="currentColor">tremor starts</text>';
    const ticks = []; for (let x = Math.ceil(t0); x <= t1; x += 5) ticks.push([X(x), x + ' s']);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.innerHTML = axis(svg, W, H, pad, ticks, 'cm', yMax) + '<line x1="' + pad + '" x2="' + W + '" y1="' + Y(PRESENT_CM) + '" y2="' + Y(PRESENT_CM) + '" stroke="currentColor" stroke-dasharray="4 4" opacity=".6"/>' + body;
    // Spectrum
    svg = $('tspec'); W = svg.clientWidth || 600;
    const pMax = Math.max(...phs.flatMap(p => p.spectrum.p)) || 1;
    X = f => pad + f / 15 * (W - pad - 8); Y = y => H - pad - y / pMax * (H - pad - 22);
    body = '';
    for (const p of phs) body += '<path d="' + p.spectrum.f.map((f, i) => (i ? 'L' : 'M') + X(f).toFixed(1) + ' ' + Y(p.spectrum.p[i]).toFixed(1)).join('') + '" fill="none" stroke="' + col[p.name] + '" stroke-width="2"/>';
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.innerHTML = axis(svg, W, H, pad, [0, 3, 6, 9, 12].map(f => [X(f), f + '/s']), 'relative power', 1) + body;
  };
  tremRO?.disconnect();
  tremRO = new ResizeObserver(paint); tremRO.observe($('tenv'));
}

function saveTremor(r, fileName) {
  const q = r.quality, s = r.summary, R = s?.rest, P = s?.posture, n2 = x => Number.isFinite(x) ? +x.toFixed(2) : '';
  const rec = {
    id: Date.now(), test: 'tremor', when: new Date().toLocaleString(), person: $('person').value.trim(), hand: $('hand').value, kind: $('kind').value, file: fileName,
    grade: q.grade, issues: q.issues.map(i => i.msg).join(' | '), seconds: +fmt(q.stats.duration), detected: Math.round(q.stats.detRate * 100), fps: Math.round(q.stats.sampleHz),
    ...(s ? {
      restHz: R?.present ? n2(R.freq) : '', restCm: R ? (R.present ? n2(R.amp) : 0) : '', postHz: P?.present ? n2(P.freq) : '', postCm: P ? (P.present ? n2(P.amp) : 0) : '',
      latency: P?.latency != null ? n2(P.latency) : '', reemergent: P?.reemergent ? 'yes' : 'no', constancy: Math.round(s.constancy),
    } : {}),
  };
  memRuns.push(rec); store(memRuns);
  return rec;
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
      allTaps: m.all.taps, allSizeFade: Math.round(m.all.ampFade), taps: m.taps, rate: +fmt(m.rate, 2), size: Math.round(m.ampMean * 100), cm: +fmt(m.ampCm), sizeFade: Math.round(m.ampFade), speed: +fmt(m.speedMean, 2), speedFade: Math.round(m.speedFade),
      rhythm: Math.round(m.rhythmCV), pauses: m.hesitations + m.halts, estScore: estimateScore(m)?.best ?? '', estAvg: +fmt(estimateScore(m)?.expected, 2), tapSizes: r.cycles.map(c => Math.round(c.amp * 100)).join(' '),
    } : {}),
  };
  memRuns.push(rec); store(memRuns);
  return rec;
}

const COLS = [['person', 'Person'], ['hand', 'Hand'], ['kind', 'Type'], ['grade', 'Quality'], ['estScore', 'Est. score'], ['speed', 'Opening speed'], ['rate', 'Taps/s'], ['size', 'Size %'], ['sizeFade', 'Size fading %'], ['speedFade', 'Speed fading %'], ['rhythm', 'Rhythm %'], ['pauses', 'Pauses']];
const TCOLS = [['person', 'Person'], ['hand', 'Hand'], ['kind', 'Type'], ['grade', 'Quality'], ['restHz', 'Rest /s'], ['restCm', 'Rest cm'], ['postHz', 'Arm out /s'], ['postCm', 'Arm out cm'], ['latency', 'Starts after s'], ['reemergent', 'Re-emergent'], ['constancy', 'Constancy %']];
function table(title, cols, runs) {
  if (!runs.length) return '';
  return '<h3 style="margin-top:8px">' + title + '</h3><table class="stack"><thead><tr>' + cols.map(c => '<th>' + c[1] + '</th>').join('') + '<th></th></tr></thead><tbody>' +
    runs.map(r => '<tr>' + cols.map(([k]) => '<td>' + (k === 'grade' ? '<span class="tag ' + esc(r.grade) + '">' + esc(GRADE[r.grade]?.[1] || r.grade) + '</span>' : esc(r[k] === '' ? '–' : r[k] ?? '–')) + '</td>').join('') +
      '<td><button data-del="' + r.id + '">Delete</button></td></tr>').join('') + '</tbody></table>';
}
function renderTable() {
  if (!memRuns.length) { $('tbl').innerHTML = '<p>No results yet. Analyze a video first.</p>'; return; }
  $('tbl').innerHTML = table('Finger tapping', COLS, memRuns.filter(r => r.test !== 'tremor')) + table('Tremor check', TCOLS, memRuns.filter(r => r.test === 'tremor'));
  for (const b of $('tbl').querySelectorAll('[data-del]')) b.addEventListener('click', () => { memRuns = memRuns.filter(r => r.id !== +b.dataset.del); store(memRuns); renderTable(); });
}

const CSV_KEYS = ['test', 'when', 'person', 'hand', 'kind', 'file', 'grade', 'issues', 'seconds', 'detected', 'fps', 'taps', 'rate', 'size', 'cm', 'sizeFade', 'speed', 'speedFade', 'rhythm', 'pauses', 'estScore', 'estAvg', 'allTaps', 'allSizeFade', 'tapSizes', 'restHz', 'restCm', 'postHz', 'postCm', 'latency', 'reemergent', 'constancy'];
const csv = () => [CSV_KEYS.join(','), ...memRuns.map(r => CSV_KEYS.map(k => '"' + String((k === 'test' ? r.test || 'tapping' : r[k]) ?? '').replace(/"/g, '""') + '"').join(','))].join('\n');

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
syncTest();
}
