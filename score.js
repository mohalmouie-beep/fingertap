// Estimated MDS-UPDRS 3.4 finger-tapping score (0–3) from the measurements, using a model
// trained on clinician-scored clinic videos (see validation/README.md). Pure function, no DOM.
import { MODEL } from './score-model.js';

export const LABELS = ['0 · normal', '1 · slight', '2 · mild', '3 · moderate'];

// m: the `metrics` object from analysis.js (first-10-taps measurements).
export function estimateScore(m) {
  if (!m || !(m.taps >= 4)) return null;
  const raw = { rate: m.rate, size: m.ampMean, sizeFade: m.ampFade, speed: m.speedMean, speedFade: m.speedFade, rhythm: m.rhythmCV, pauses: m.hesitations + m.halts };
  const outside = [];
  const x = MODEL.keys.map((k, i) => {
    let v = Number.isFinite(raw[k]) ? raw[k] : MODEL.mean[i];
    const [lo, hi] = MODEL.range[k];
    if (v < lo || v > hi) { outside.push(k); v = Math.min(hi, Math.max(lo, v)); } // never extrapolate past the training data
    return (v - MODEL.mean[i]) / MODEL.scale[i];
  });
  const z = MODEL.coef.map((c, j) => MODEL.intercept[j] + c.reduce((s, w, i) => s + w * x[i], 0));
  const mx = Math.max(...z), e = z.map(v => Math.exp(v - mx)), tot = e.reduce((a, b) => a + b, 0);
  const probs = e.map(v => v / tot);
  const best = MODEL.classes[probs.indexOf(Math.max(...probs))];
  const expected = probs.reduce((s, p, j) => s + p * MODEL.classes[j], 0);
  return { probs, best, expected, outside, classes: MODEL.classes };
}
