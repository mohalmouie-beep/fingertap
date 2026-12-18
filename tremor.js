// Tremor analysis: pure functions, no DOM. Works in the browser and in Node (for tests).
//
// Protocol (MDS-UPDRS 3.15 postural tremor, 3.17 rest tremor amplitude, 3.18 constancy):
//   phase "rest":    hand relaxed and supported, 10 s (counting backwards aloud brings rest tremor out)
//   phase "posture": arm held straight out in front, fingers apart, 15 s
// Re-emergent tremor: in Parkinson's a rest tremor often stops when the arm is raised, then comes
// back after a pause of a few seconds while the posture is held. Its latency is measured here.
//
// Input frames: { t, ok, pts: [x0,y0, x4,y4, x8,y8, x12,y12] (image positions, fraction of the
//   frame's longer side), hs: hand size in the image, s3: wrist→middle-knuckle length in cm (3D estimate),
//   edge, lum }
// phases: [{ name: 'rest'|'posture', start, end }] in seconds of the recording. If missing, the
//   recording is split where the hand moves most (for uploaded videos).

export const POINTS = ['wrist', 'thumb tip', 'index tip', 'middle tip'];
export const PRESENT_CM = 0.3;   // peak-to-peak amplitude needed to call tremor present (above tracking jitter)
const BAND = [3, 12];            // Hz: Parkinson's rest tremor 4–6, postural/essential 5–12
const HALF = 1.25;               // Hz: half-width of the band kept around the tremor frequency

const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;

// ---------- FFT (radix-2, in place) ----------
function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
const pow2 = n => 1 << Math.ceil(Math.log2(Math.max(2, n)));

function detrend(v) {
  const n = v.length, mx = (n - 1) / 2, my = mean(v);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (i - mx) * (v[i] - my); den += (i - mx) ** 2; }
  const b = den ? num / den : 0;
  return v.map((y, i) => y - my - b * (i - mx));
}

// Welch power spectrum (cm² per Hz), Hann windows of `win` seconds, 50% overlap.
export function welch(v, fs, win = 4) {
  const L = Math.min(v.length, Math.round(win * fs)), N = pow2(L * 4), hop = Math.max(1, L >> 1);
  const w = Array.from({ length: L }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (L - 1 || 1)));
  const U = w.reduce((a, x) => a + x * x, 0);
  const psd = new Float64Array(N / 2 + 1);
  let count = 0;
  for (let s = 0; s + L <= v.length; s += hop) {
    const seg = detrend(v.slice(s, s + L));
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < L; i++) re[i] = seg[i] * w[i];
    fft(re, im);
    for (let k = 0; k <= N / 2; k++) psd[k] += (re[k] ** 2 + im[k] ** 2) / (fs * U) * (k && k < N / 2 ? 2 : 1);
    count++;
  }
  for (let k = 0; k < psd.length; k++) psd[k] /= count || 1;
  return { f: Array.from(psd, (_, k) => k * fs / N), p: Array.from(psd), df: fs / N };
}

// Zero-phase band-pass by FFT, with soft (cosine) band edges. Ends are tapered first.
export function bandpass(v, fs, lo, hi) {
  const n = v.length, N = pow2(n * 2);
  const d = detrend(v), taper = Math.min(Math.round(0.25 * fs), n >> 2);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < n; i++) {
    const e = Math.min(i, n - 1 - i);
    re[i] = d[i] * (e < taper ? 0.5 - 0.5 * Math.cos(Math.PI * e / taper) : 1);
  }
  fft(re, im);
  const edge = 0.5;
  for (let k = 0; k < N; k++) {
    const f = Math.min(k, N - k) * fs / N;
    let g = 0;
    if (f >= lo && f <= hi) g = 1;
    else if (f > lo - edge && f < lo) g = 0.5 - 0.5 * Math.cos(Math.PI * (f - lo + edge) / edge);
    else if (f > hi && f < hi + edge) g = 0.5 + 0.5 * Math.cos(Math.PI * (f - hi) / edge);
    re[k] *= g; im[k] *= g;
  }
  fft(re, im, true);
  return Array.from(re.subarray(0, n));
}

// Resample one channel onto a uniform grid (linear interpolation, holding across short gaps).
function resample(times, values, t) {
  const out = new Array(t.length);
  let j = 0;
  for (let i = 0; i < t.length; i++) {
    while (j < times.length - 2 && times[j + 1] < t[i]) j++;
    const ta = times[j], tb = times[j + 1] ?? ta, f = tb > ta ? Math.min(1, Math.max(0, (t[i] - ta) / (tb - ta))) : 0;
    out[i] = values[j] + ((values[j + 1] ?? values[j]) - values[j]) * f;
  }
  return out;
}

// Analyze one phase: frequency, amplitude, constancy, and the tremor envelope over time.
function analyzePhase(seg, fs, fixedF0) {
  const n = seg.t.length;
  if (n < fs * 3) return null;
  // Spectrum summed over every point and axis, to find the tremor frequency.
  let total = null, f = null, df = 0;
  const spectra = seg.ch.map(v => { const w = welch(v, fs, Math.min(4, n / fs)); f = w.f; df = w.df; return w.p; });
  total = spectra[0].map((_, k) => spectra.reduce((a, p) => a + p[k], 0));
  const inBand = f.map(x => x >= BAND[0] && x <= Math.min(BAND[1], fs / 2 - 1));
  let kPeak = -1;
  for (let k = 0; k < f.length; k++) if (inBand[k] && (kPeak < 0 || total[k] > total[kPeak])) kPeak = k;
  if (kPeak < 0) return null;
  // Refine the peak (parabolic interpolation).
  const [a, b, c] = [total[kPeak - 1] ?? total[kPeak], total[kPeak], total[kPeak + 1] ?? total[kPeak]];
  const off = (a - 2 * b + c) ? 0.5 * (a - c) / (a - 2 * b + c) : 0;
  const peakF = f[kPeak] + Math.max(-0.5, Math.min(0.5, off)) * df;
  const ref = f.map((x, k) => x >= 1.5 && x <= Math.min(14, fs / 2 - 0.5) ? total[k] : NaN).filter(Number.isFinite);
  const prominence = total[kPeak] / (median(ref) || 1e-12);
  const f0 = fixedF0 ?? peakF;

  // Band-pass every channel around the tremor frequency; per point, displacement = hypot(x, y).
  const lo = Math.max(2.5, f0 - HALF), hi = Math.min(fs / 2 - 0.5, f0 + HALF);
  const bp = seg.ch.map(v => bandpass(v, fs, lo, hi));
  const wlen = Math.max(3, Math.round(fs * 1.0));           // 1-second sliding window
  const envOf = (bx, by) => {
    const sq = bx.map((x, i) => x * x + by[i] * by[i]), cum = [0];
    for (const q of sq) cum.push(cum[cum.length - 1] + q);
    return sq.map((_, i) => {
      const s = Math.max(0, i - (wlen >> 1)), e = Math.min(n, s + wlen);
      return 2 * Math.SQRT2 * Math.sqrt((cum[e] - cum[s]) / (e - s));  // peak-to-peak of a sinusoid with that RMS
    });
  };
  const envs = POINTS.map((_, p) => envOf(bp[2 * p], bp[2 * p + 1]));
  const best = envs.map(mean).reduce((bi, m, i, arr) => m > arr[bi] ? i : bi, 0);
  const env = envs[best];
  const presentNow = env.map(x => x >= PRESENT_CM);
  const constancy = presentNow.filter(Boolean).length / n * 100;
  const typical = median(env), maxAmp = Math.max(...env);
  const present = prominence >= 4 && maxAmp >= PRESENT_CM && constancy >= 10;
  return {
    freq: peakF, prominence, point: POINTS[best], ampTypical: typical, ampMax: maxAmp, constancy,
    present, env, t: seg.t,
    spectrum: { f: f.filter((x, k) => x <= 15), p: total.filter((_, k) => f[k] <= 15) },
  };
}

// MDS-UPDRS amplitude bands (3.15 / 3.17): 0 none, 1 < 1 cm, 2 1–3 cm, 3 3–10 cm, 4 ≥ 10 cm.
export const ampBand = cm => !(cm >= PRESENT_CM) ? 0 : cm < 1 ? 1 : cm < 3 ? 2 : cm < 10 ? 3 : 4;
// MDS-UPDRS 3.18 constancy: 1 ≤ 25%, 2 26–50%, 3 51–75%, 4 > 75% of the time.
export const constancyBand = pct => !(pct > 0) ? 0 : pct <= 25 ? 1 : pct <= 50 ? 2 : pct <= 75 ? 3 : 4;

export function analyzeTremor(frames, opts = {}) {
  const issues = [];
  const add = (level, msg, fix) => issues.push({ level, msg, fix });
  const all = frames.filter(f => Number.isFinite(f.t)).sort((a, b) => a.t - b.t);
  const ok = all.filter(f => f.ok && f.pts);
  const duration = all.length ? all[all.length - 1].t - all[0].t : 0;
  const detRate = all.length ? ok.length / all.length : 0;
  const dts = ok.slice(1).map((f, i) => f.t - ok[i].t).filter(d => d > 0);
  const sampleHz = dts.length ? 1 / median(dts) : 0;
  const lums = all.map(f => f.lum).filter(Number.isFinite);
  const stats = { duration, frames: all.length, detRate, sampleHz, nativeFps: opts.nativeFps, lum: median(lums), handSize: median(ok.map(f => f.hs)) };

  if (ok.length < 30 || duration < 8) {
    add('retake', 'The hand was not tracked long enough (' + duration.toFixed(0) + ' s, hand found in ' + Math.round(detRate * 100) + '% of frames).', 'Keep one whole hand in view for the full recording.');
    return { quality: { grade: 'retake', issues, stats }, phases: [], summary: null };
  }
  if (detRate < 0.8) add(detRate < 0.6 ? 'retake' : 'warn', 'The hand was lost in ' + Math.round((1 - detRate) * 100) + '% of frames.', 'Better light in front of the hand, plain background, and keep the hand in view in both positions.');
  if (stats.lum < 60) add('warn', 'The video is dark.', 'Face a window or a lamp.');
  if (stats.handSize < 0.06) add('warn', 'The hand is small in the picture, so small tremors may be missed.', 'Move the camera closer: about 40–60 cm.');
  if (sampleHz < 20) add('retake', 'Only ' + sampleHz.toFixed(0) + ' frames per second were tracked. Tremor (4–12 beats per second) needs at least 20.', opts.live ? 'Close other apps, or record with the camera app at 30 or 60 fps and upload the video.' : 'Record at 30 or 60 fps.');
  else if (sampleHz < 28) add('warn', 'Only ' + sampleHz.toFixed(0) + ' frames per second were tracked: fast tremors above ' + Math.floor(sampleHz / 2 - 1) + ' per second cannot be seen.', 'Record at 60 fps if possible.');
  const edgeShare = ok.filter(f => f.edge).length / ok.length;
  if (edgeShare > 0.1) add('warn', 'The hand touched the edge of the picture for part of the recording.', 'Leave space around the hand in both positions.');

  // Uniform grid, positions in centimetres. The scale (cm per image unit) is the median over the
  // recording of the 3D hand length divided by its 2D length in the picture.
  const fs = Math.min(60, Math.max(20, Math.round(sampleHz)));
  const scale = median(ok.map(f => f.s3 / f.hs).filter(Number.isFinite));
  const t0 = ok[0].t, n = Math.floor((ok[ok.length - 1].t - t0) * fs) + 1;
  const t = Array.from({ length: n }, (_, i) => t0 + i / fs);
  const times = ok.map(f => f.t);
  const ch = [];
  for (let k = 0; k < 8; k++) ch.push(resample(times, ok.map(f => f.pts[k] * scale), t));

  // Gross (voluntary) movement of the wrist: speed of its 2 Hz low-passed position, cm/s.
  const lp = v => { const r = Math.max(1, Math.round(fs * 0.25)), out = []; let s = 0; const q = [];
    for (let i = 0; i < v.length; i++) { q.push(v[i]); s += v[i]; if (q.length > 2 * r + 1) s -= q.shift(); out.push(s / q.length); } return out.map((_, i) => out[Math.min(v.length - 1, i + r)]); };
  const wx = lp(ch[0]), wy = lp(ch[1]);
  const gross = t.map((_, i) => i ? Math.hypot(wx[i] - wx[i - 1], wy[i] - wy[i - 1]) * fs : 0);

  // Phases: given (live recording) or found from the biggest movement (uploaded video).
  let phases = opts.phases;
  if (!phases) {
    const win = Math.round(fs), sm = gross.map((_, i) => mean(gross.slice(Math.max(0, i - win), i + win)));
    let iMax = Math.round(n * 0.2);
    for (let i = Math.round(n * 0.2); i < n * 0.8; i++) if (sm[i] > sm[iMax]) iMax = i;
    phases = sm[iMax] > 3 ? [{ name: 'rest', start: t[0], end: t[iMax] - 1 }, { name: 'posture', start: t[iMax] - 1, end: t[n - 1] }]
      : [{ name: 'rest', start: t[0], end: t[n - 1] }];
    if (phases.length === 1) add('warn', 'No change of position was found, so the whole video was measured as one resting position.', 'Follow the two positions: hand resting, then arm held out.');
  }

  const out = [];
  let restF0 = null;
  for (const ph of phases) {
    // Settle time: skip the movement into the position. For "posture", the position is
    // reached when the wrist slows below 3 cm/s for half a second.
    let start = ph.start + (ph.name === 'rest' ? 1 : 0);
    let reachedAt = null;
    if (ph.name === 'posture') {
      const need = Math.round(fs * 0.5);
      // Start after the fastest part of the arm-raising movement (in the first 4 s), then wait for stillness.
      let iPk = -1;
      for (let i = 0; i < n && t[i] <= ph.start + 4; i++) if (t[i] >= ph.start && (iPk < 0 || gross[i] > gross[iPk])) iPk = i;
      let run = 0;
      for (let i = Math.max(0, iPk); i < n; i++) {
        if (t[i] > ph.end) break;
        run = gross[i] < 3 ? run + 1 : 0;
        if (run >= need) { reachedAt = t[i - need + 1]; break; }
      }
      start = reachedAt ?? ph.start + 2;
    }
    const idx = t.map((x, i) => x >= start && x <= ph.end ? i : -1).filter(i => i >= 0);
    const seg = { t: idx.map(i => t[i]), ch: ch.map(v => idx.map(i => v[i])) };
    const res = analyzePhase(seg, fs);
    if (!res) { out.push({ name: ph.name, start, end: ph.end, missing: true }); continue; }
    res.name = ph.name; res.start = start; res.end = ph.end; res.reachedAt = reachedAt;
    if (ph.name === 'rest' && res.present) restF0 = res.freq;
    out.push(res);
  }

  // Re-emergent tremor: after the arm is held out, how long until tremor (near the rest-tremor
  // frequency if there is one) is present for at least one second?
  const post = out.find(p => p.name === 'posture' && !p.missing);
  if (post) {
    const tracked = restF0 ? analyzePhase({ t: post.t, ch: ch.map(v => post.t.map(x => v[Math.round((x - t0) * fs)])) }, fs, restF0) : post;
    // Onset = the envelope reaching half the tremor's later typical size (and at least the presence level).
    const env = tracked?.env || [], need = Math.round(fs);
    const on = env.filter(x => x >= PRESENT_CM), thr = Math.max(PRESENT_CM, 0.5 * (median(on) || 0));
    let run = 0, onset = null;
    for (let i = 0; i < env.length; i++) { run = env[i] >= thr ? run + 1 : 0; if (run >= need) { onset = post.t[i - need + 1]; break; } }
    post.latency = onset != null && (post.present || (tracked?.present)) ? Math.max(0, onset - post.start) : null;
    post.reemergent = restF0 != null && post.latency != null && post.latency >= 1.5 && Math.abs((tracked?.freq ?? post.freq) - restF0) <= 1.5;
  }

  const rest = out.find(p => p.name === 'rest' && !p.missing);
  const summary = {
    rest: rest ? { present: rest.present, freq: rest.freq, amp: rest.ampMax, ampTypical: rest.ampTypical, constancy: rest.constancy, band: rest.present ? ampBand(rest.ampMax) : 0, point: rest.point } : null,
    posture: post ? { present: post.present, freq: post.freq, amp: post.ampMax, ampTypical: post.ampTypical, constancy: post.constancy, band: post.present ? ampBand(post.ampMax) : 0, latency: post.latency, reemergent: post.reemergent, point: post.point } : null,
  };
  const timeAll = out.filter(p => !p.missing).reduce((a, p) => a + p.t.length, 0);
  const timeOn = out.filter(p => !p.missing && p.present).reduce((a, p) => a + p.env.filter(x => x >= PRESENT_CM).length, 0);
  summary.constancy = timeAll ? timeOn / timeAll * 100 : NaN;
  summary.constancyBand = constancyBand(summary.constancy);
  if (out.some(p => p.missing)) add('warn', 'One of the two positions was too short to measure.', 'Hold each position for the full time.');

  const grade = issues.some(i => i.level === 'retake') ? 'retake' : issues.length ? 'warn' : 'good';
  const series = { t, gross, x: ch[4], y: ch[5] };
  return { quality: { grade, issues, stats: { ...stats, fs, cmPerUnit: scale } }, phases: out, summary, series };
}

// Plain-language reading. Not a diagnosis.
export function describeTremor(s) {
  if (!s) return [];
  const out = [], hz = x => x.toFixed(1);
  const r = s.rest, p = s.posture;
  if (r?.present) out.push('Tremor at rest: about ' + hz(r.freq) + ' beats per second, up to ' + r.amp.toFixed(1) + ' cm. ' + (r.freq >= 3.5 && r.freq <= 7 ? 'A rest tremor at 4–6 per second is the type typical of Parkinson\'s.' : 'This frequency is outside the 4–6 per second typical of a Parkinson\'s rest tremor.'));
  else if (r) out.push('No tremor was found with the hand at rest.');
  if (p?.present) {
    out.push('Tremor with the arm held out: about ' + hz(p.freq) + ' beats per second, up to ' + p.amp.toFixed(1) + ' cm.');
    if (p.reemergent) out.push('It came back ' + p.latency.toFixed(1) + ' s after the arm was held out, at the same frequency as the rest tremor. This delayed return ("re-emergent tremor") is typical of Parkinson\'s.');
    else if (p.latency != null && p.latency < 1.5 && (!r?.present || p.amp > r.amp)) out.push('It started straight away when the arm was held out. A tremor that is stronger when holding a position than at rest is more typical of essential tremor or of a normal, enhanced shake (tiredness, coffee, anxiety).');
  } else if (p) out.push('No tremor was found with the arm held out.');
  if (r?.present || p?.present) out.push('Tremor was present ' + Math.round(s.constancy) + '% of the time measured.');
  return out;
}
