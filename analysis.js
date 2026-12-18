// Finger-tapping analysis: pure functions, no DOM. Works in the browser and in Node (for tests).
//
// Input: an array of per-frame samples
//   { t: seconds, ok: hand found?, r3: thumb–index distance / hand size (3D world landmarks),
//     r2: same in 2D image coords, cm: thumb–index distance in cm (3D world estimate),
//     hs: hand size in the image (wrist→middle knuckle, fraction of the frame's longer side),
//     edge: hand touching the frame edge?, lum: mean brightness 0–255 (optional, some frames) }
// Output: { quality, metrics, series, cycles }

const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
const sd = a => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)) : NaN; };
const pct = (a, p) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };

// Least-squares line through (x, y); returns { slope, intercept }.
function linfit(x, y) {
  const mx = mean(x), my = mean(y);
  let num = 0, den = 0;
  for (let i = 0; i < x.length; i++) { num += (x[i] - mx) * (y[i] - my); den += (x[i] - mx) ** 2; }
  const slope = den ? num / den : 0;
  return { slope, intercept: my - slope * mx };
}

// Fit a line to values over their index and return the change from the first to the last tap, in %.
// Negative = getting smaller/slower (a "decrement").
export function fadePercent(values) {
  if (values.length < 4) return NaN;
  const idx = values.map((_, i) => i);
  const { slope, intercept } = linfit(idx, values);
  const start = intercept, end = intercept + slope * (values.length - 1);
  return start > 0 ? (end - start) / start * 100 : NaN;
}

// Resample valid samples onto a uniform time grid by linear interpolation.
// Grid points inside a gap longer than maxGap are flagged so cycles crossing them can be excluded.
function resample(times, values, dt, maxGap) {
  const t0 = times[0], t1 = times[times.length - 1];
  const n = Math.floor((t1 - t0) / dt) + 1;
  const t = new Array(n), v = new Array(n), gap = new Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const ti = t0 + i * dt;
    while (j < times.length - 2 && times[j + 1] < ti) j++;
    const ta = times[j], tb = times[j + 1] ?? ta;
    const f = tb > ta ? Math.min(1, Math.max(0, (ti - ta) / (tb - ta))) : 0;
    t[i] = ti; v[i] = values[j] + (values[j + 1] ?? values[j]) * f - values[j] * f;
    gap[i] = tb - ta > maxGap && ti > ta && ti < tb;
  }
  return { t, v, gap };
}

// Light smoothing: one pass of a [1,2,1]/4 kernel, gentle enough for 5 taps/s at 30 fps.
function smooth(v) {
  let a = v;
  for (let k = 0; k < 1; k++) a = a.map((x, i) => (a[Math.max(0, i - 1)] + 2 * x + a[Math.min(a.length - 1, i + 1)]) / 4);
  return a;
}

// Zig-zag extremum detection: a turning point counts only when the signal then moves
// back by at least `th`. Robust to tracking jitter, and follows taps that fade over time.
export function zigzag(s, th) {
  const ext = [];
  let dir = 0, hi = 0, lo = 0, cand = 0;
  for (let i = 1; i < s.length; i++) {
    if (dir === 0) {
      if (s[i] > s[hi]) hi = i;
      if (s[i] < s[lo]) lo = i;
      if (s[i] - s[lo] >= th) { ext.push({ i: lo, type: 'min' }); dir = 1; cand = i; }
      else if (s[hi] - s[i] >= th) { ext.push({ i: hi, type: 'max' }); dir = -1; cand = i; }
    } else if (dir === 1) {
      if (s[i] > s[cand]) cand = i;
      else if (s[cand] - s[i] >= th) { ext.push({ i: cand, type: 'max' }); dir = -1; cand = i; }
    } else {
      if (s[i] < s[cand]) cand = i;
      else if (s[i] - s[cand] >= th) { ext.push({ i: cand, type: 'min' }); dir = 1; cand = i; }
    }
  }
  if (dir === -1) ext.push({ i: cand, type: 'min' }); // the last closure, if the video ends after it
  return ext;
}

export const SCORED_TAPS = 10;

function metricsFor(taps) {
  // Tap-to-tap intervals, peak to peak (robust to a still period before the first tap).
  const durs = [];
  for (let k = 1; k < taps.length; k++) if (!taps[k].crossesGap && !taps[k - 1].crossesGap) durs.push(taps[k].tPeak - taps[k - 1].tPeak);
  const medDur = median(durs);
  const span = taps[taps.length - 1].tPeak - taps[0].tPeak;
  const amps = taps.map(c => c.amp), speeds = taps.map(c => c.openSpeed);
  const first = amps.slice(0, 3), last = amps.slice(-3);
  return {
    taps: taps.length,
    tapSeconds: span,
    rate: (taps.length - 1) / span,                            // taps per second
    ampMean: mean(amps),                                       // × hand size
    ampCm: mean(taps.map(c => c.ampCm).filter(Number.isFinite)),
    ampCV: sd(amps) / mean(amps) * 100,                        // % variability of tap size
    ampFade: fadePercent(amps),                                // % change first→last tap (line fit)
    firstLastRatio: mean(last) / mean(first),
    speedMean: mean(speeds),                                   // hand sizes per second, opening
    speedFade: fadePercent(speeds),
    rhythmCV: durs.length > 2 ? sd(durs) / mean(durs) * 100 : NaN, // % variability of tap timing
    hesitations: durs.filter(d => d > 1.8 * medDur && d <= 3 * medDur).length,
    halts: durs.filter(d => d > 3 * medDur).length,
  };
}

export function analyze(frames, opts = {}) {
  const issues = [];
  const add = (level, msg, fix) => issues.push({ level, msg, fix });
  const all = frames.filter(f => Number.isFinite(f.t));
  const duration = all.length ? all[all.length - 1].t - all[0].t : 0;
  const valid = all.filter(f => f.ok && Number.isFinite(f.r3));
  const detRate = all.length ? valid.length / all.length : 0;
  const sampleHz = duration > 0 ? (all.length - 1) / duration : 0;
  const lums = all.map(f => f.lum).filter(Number.isFinite);
  const lum = lums.length ? median(lums) : NaN;
  const hs = median(valid.map(f => f.hs));
  const edgeFrac = valid.length ? valid.filter(f => f.edge).length / valid.length : 0;

  const stats = { duration, frames: all.length, detRate, sampleHz, nativeFps: opts.nativeFps ?? NaN, lum, handSize: hs, edgeFrac };
  const empty = { quality: { grade: 'retake', issues, stats }, metrics: null, series: null, cycles: [] };

  // ---- Quality checks that make analysis impossible ----
  if (duration < 4) add('retake', 'The video is too short (' + duration.toFixed(1) + ' s).', 'Record about 15 seconds: 2 seconds still, then 15 taps.');
  if (detRate < 0.5) add('retake', 'The hand was found in only ' + Math.round(detRate * 100) + '% of frames.', 'Keep the whole hand inside the frame, use brighter light, and keep the other hand out of view.');
  if (Number.isFinite(lum) && lum < 35) add('retake', 'The video is very dark.', 'Face a window or a lamp. Avoid having the light behind your hand.');
  if (issues.some(i => i.level === 'retake') && (duration < 4 || valid.length < 20)) return empty;

  // ---- Signal ----
  const dt = 1 / Math.min(120, Math.max(15, Math.round(sampleHz) || 30));
  const vt = valid.map(f => f.t);
  const R = resample(vt, valid.map(f => f.r3), dt, 0.25);
  const R2 = resample(vt, valid.map(f => Number.isFinite(f.r2) ? f.r2 : f.r3), dt, 0.25);
  const C = resample(vt, valid.map(f => Number.isFinite(f.cm) ? f.cm : NaN), dt, 0.25);
  const s = smooth(R.v), s2 = smooth(R2.v), sc = smooth(C.v);
  const t = R.t;
  const vel = s.map((_, i) => (s[Math.min(s.length - 1, i + 1)] - s[Math.max(0, i - 1)]) / (dt * (i === 0 || i === s.length - 1 ? 1 : 2)));

  const range = pct(s, 0.95) - pct(s, 0.05);
  const th = Math.max(0.04, 0.12 * range);
  const ext = zigzag(s, th);

  // ---- Cycles: closure → opening → closure ----
  const cycles = [];
  for (let k = 1; k < ext.length - 1; k++) {
    if (ext[k].type !== 'max' || ext[k - 1].type !== 'min' || ext[k + 1].type !== 'min') continue;
    const a = ext[k - 1].i, m = ext[k].i, b = ext[k + 1].i;
    let crossesGap = false;
    for (let i = a; i <= b; i++) if (R.gap[i]) { crossesGap = true; break; }
    let open = 0, close = 0;
    for (let i = a; i <= m; i++) open = Math.max(open, vel[i]);
    for (let i = m; i <= b; i++) close = Math.max(close, -vel[i]);
    const base = (s[a] + s[b]) / 2, base2 = (s2[a] + s2[b]) / 2, basec = (sc[a] + sc[b]) / 2;
    cycles.push({
      tStart: t[a], tPeak: t[m], tEnd: t[b],
      amp: s[m] - base, amp2: s2[m] - base2, ampCm: Number.isFinite(sc[m]) ? sc[m] - basec : NaN,
      dur: t[b] - t[a], openSpeed: open, closeSpeed: close, crossesGap,
    });
  }
  // Drop tiny wiggles that are clearly not taps (under 15% of the typical tap).
  const medAmp0 = median(cycles.map(c => c.amp));
  const taps = cycles.filter(c => c.amp >= 0.15 * medAmp0);

  if (taps.length < 5) {
    add('retake', 'Could not find at least 5 clear taps (found ' + taps.length + ').', 'Tap as wide as you can, and make sure the camera can see the gap between thumb and index finger open and close.');
  }

  // ---- More quality checks (warnings) ----
  if (detRate >= 0.5 && detRate < 0.85) add('warn', 'The hand was lost in ' + Math.round((1 - detRate) * 100) + '% of frames.', 'Better light and a plain background help. Keep the hand fully in view.');
  if (Number.isFinite(lum) && lum >= 35 && lum < 60) add('warn', 'The video is a bit dark.', 'More light in front of the hand improves tracking.');
  if (Number.isFinite(hs) && hs < 0.05) add('retake', 'The hand is very small in the picture.', 'Move the phone closer: the hand should fill about a third of the frame.');
  else if (Number.isFinite(hs) && hs < 0.08) add('warn', 'The hand is small in the picture.', 'Move the phone a little closer.');
  if (edgeFrac > 0.1) add('warn', 'The hand touched the edge of the frame in ' + Math.round(edgeFrac * 100) + '% of frames.', 'Center the hand with space around it.');
  const fpsFix = opts.live
    ? 'Your phone could not track faster live. Record with the normal camera app and upload the video instead: then every frame is analyzed.'
    : 'Record at 30 or 60 fps. If your phone is slow, close other apps and try again.';
  if (sampleHz > 0 && sampleHz < 15) add('retake', 'Only ' + sampleHz.toFixed(0) + ' frames per second could be analyzed: too few to follow fast taps.', fpsFix);
  else if (sampleHz > 0 && sampleHz < 24) add('warn', 'Only ' + sampleHz.toFixed(0) + ' frames per second were analyzed. Fast taps may be missed.', opts.live ? fpsFix : 'Record at 60 fps if your phone allows it.');
  const ampMed3 = median(taps.map(c => c.amp)), ampMed2 = median(taps.map(c => c.amp2));
  if (taps.length >= 5 && ampMed2 / ampMed3 < 0.45) add('warn', 'The camera sees the thumb–index gap at a poor angle, so part of the opening is hidden.', 'Turn your palm toward the camera a little more, so the opening is seen from the front.');
  const gapTaps = taps.filter(c => c.crossesGap).length;
  if (gapTaps > 2) add('warn', gapTaps + ' taps happened while the hand was briefly lost; they are left out of rhythm measures.', 'Better light usually fixes this.');

  let grade = issues.some(i => i.level === 'retake') ? 'retake' : issues.length ? 'warn' : 'good';

  // ---- Metrics ----
  // Scored on the first 10 taps, as in the MDS-UPDRS finger-tapping item (3.4).
  // The whole recording is also measured, for longer-run fatigue.
  const metrics = taps.length >= 5 ? { ...metricsFor(taps.slice(0, SCORED_TAPS)), all: metricsFor(taps) } : null;

  return {
    quality: { grade, issues, stats },
    metrics,
    series: { t, s, th },
    cycles: taps,
  };
}

// Plain-language reading of the numbers. Not a diagnosis.
export function describe(m) {
  if (!m) return [];
  const out = [];
  const f = Math.round(m.ampFade);
  if (f <= -25) out.push('Tap size fell clearly over the recording (' + f + '%). Fading is one of the signs a neurologist looks for.');
  else if (f <= -10) out.push('Tap size fell a little over the recording (' + f + '%). Mild fading is common with fatigue.');
  else out.push('Tap size stayed fairly steady (' + (f > 0 ? '+' : '') + f + '%).');
  if (m.rhythmCV >= 25) out.push('Rhythm was irregular (timing varied ' + Math.round(m.rhythmCV) + '%).');
  if (m.rate >= 3 && m.ampMean < 0.35) out.push('The taps were very small and very fast. This pattern can come from tremor rather than real tapping: the tremor check can tell them apart.');
  if (m.hesitations + m.halts > 0) out.push((m.hesitations + m.halts) + ' pause' + (m.hesitations + m.halts > 1 ? 's' : '') + ' or hesitation' + (m.hesitations + m.halts > 1 ? 's' : '') + ' found.');
  return out;
}
