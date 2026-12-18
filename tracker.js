// Hand tracking shared by the app and the batch validation runner (tools/batch.html):
// creating the MediaPipe hand landmarker, per-frame measurements, and frame-by-frame video tracking.

export const FINGERS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

export async function createLandmarker(modelBytes) {
  const { FilesetResolver, HandLandmarker } = await import(new URL('lib/vision_bundle.mjs', import.meta.url).href);
  const fileset = await FilesetResolver.forVisionTasks(new URL('wasm', import.meta.url).href);
  const make = delegate => HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: modelBytes, delegate }, runningMode: 'VIDEO', numHands: 1,
    minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try { return await make('GPU'); } catch { return await make('CPU'); }
}

// MediaPipe needs ever-increasing timestamps across everything it is given.
let tsBase = 0;
export const nextTs = ms => (tsBase = Math.max(tsBase + 1, Math.round(ms)));

// One frame's measurements from a hand-landmarker result.
export function sample(res, t, W, H) {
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
    s3: size3 * 100,                      // the same length in rough centimetres (3D estimate), for tremor amplitude
    pts: [0, 4, 8, 12].flatMap(i => [lm[i].x * W / L, lm[i].y * H / L]), // wrist, thumb, index, middle tips (for tremor)
    edge: lm.some(p => p.x < 0.01 || p.x > 0.99 || p.y < 0.01 || p.y > 0.99),
  };
}

const lumCanvas = document.createElement('canvas'); lumCanvas.width = lumCanvas.height = 24;
const lumCtx = lumCanvas.getContext('2d', { willReadFrequently: true });
export function brightness(v) {
  try {
    lumCtx.drawImage(v, 0, 0, 24, 24);
    const d = lumCtx.getImageData(0, 0, 24, 24).data; let s = 0;
    for (let i = 0; i < d.length; i += 4) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return s / (d.length / 4);
  } catch { return NaN; }
}

// Resolves with the media time of the next frame shown after a seek (null if the browser can't say).
const shown = v => new Promise(res => {
  let done = false;
  const finish = t => { if (!done) { done = true; res(t); } };
  if (v.requestVideoFrameCallback) v.requestVideoFrameCallback((n, m) => finish(m.mediaTime));
  v.addEventListener('seeked', () => setTimeout(() => finish(null), v.requestVideoFrameCallback ? 250 : 0), { once: true });
});

// Step through a loaded video frame by frame: seek, wait for the frame, detect.
// Deterministic on any device: no frame is skipped, however slow it is.
export async function trackVideo(v, landmarker, { onStep, onProgress } = {}) {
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
    const res = landmarker.detectForVideo(v, nextTs(base + key));
    const f = sample(res, ft, W, H);
    if (n % 8 === 0) f.lum = brightness(v);
    onStep?.(res, n);
    frames.push(f); n++;
    onProgress?.(Math.min(1, t / dur));
  }
  frames.sort((a, b) => a.t - b.t);
  const dts = frames.slice(1).map((f, i) => f.t - frames[i].t).sort((a, b) => a - b);
  const nativeFps = dts.length > 5 ? 1 / dts[dts.length >> 1] : NaN;
  return { frames, nativeFps };
}
