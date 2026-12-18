// Synthetic checks for tremor.js: run with `node tests/simulated-tremor.mjs`.
import { analyzeTremor, describeTremor } from '../tremor.js';

const CM = 45;                       // cm per image unit in these fake videos (hand length 9 cm, hs 0.2)
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
// rest(t), post(t): tremor displacement in cm at time t (from the start of each phase)
function make({ fps = 30, rest = () => 0, post = () => 0, jitter = 0.08, dur = 25, sw = 10 }) {
  const frames = [];
  for (let i = 0; i < dur * fps; i++) {
    const t = i / fps;
    const move = Math.min(1, Math.max(0, t - sw));              // 1 s to lift the arm
    const base = [0.5, 0.6 - 0.2 * move];                       // the hand rises in the picture
    const d = t < sw ? rest(t) : post(t - sw - 1);
    const pts = [];
    for (let p = 0; p < 4; p++) {
      const gain = [0.4, 1, 1, 0.9][p];                         // fingertips move more than the wrist
      pts.push(base[0] + 0.05 * p + (d * gain * 0.8 + jitter * rnd() * 0.5) / CM, base[1] - 0.1 * (p > 0) + (d * gain * 0.6 + jitter * rnd() * 0.5) / CM);
    }
    frames.push({ t, ok: true, pts, hs: 0.2, s3: 9, edge: false, lum: 120 });
  }
  return frames;
}
const phases = [{ name: 'rest', start: 0, end: 10 }, { name: 'posture', start: 10, end: 25 }];
const sin = (f, ptp) => t => ptp / 2 * Math.sin(2 * Math.PI * f * t);
const cases = {
  'no tremor': make({}),
  "Parkinson's: rest 5 Hz 2 cm, re-emerges after 4 s": make({ rest: sin(5, 2), post: t => t < 4 ? 0 : sin(5, 1.2)(t) }),
  'essential: posture 8 Hz 1 cm at once': make({ post: sin(8, 1) }),
  'too slow (12 fps)': make({ fps: 12, rest: sin(5, 2) }),
};
let fail = 0;
const check = (ok, what) => { if (!ok) { fail++; console.log('  FAIL:', what); } };
for (const [name, frames] of Object.entries(cases)) {
  for (const auto of [false, true]) {
    if (auto && name !== "Parkinson's: rest 5 Hz 2 cm, re-emerges after 4 s") continue;
    const r = analyzeTremor(frames, auto ? {} : { phases });
    const s = r.summary, R = s?.rest, P = s?.posture;
    console.log(name + (auto ? ' [auto-split]' : ''), r.quality.grade, R && `rest ${R.present ? R.freq.toFixed(1) + 'Hz ' + R.amp.toFixed(2) + 'cm' : 'none'}`, P && `posture ${P.present ? P.freq.toFixed(1) + 'Hz ' + P.amp.toFixed(2) + 'cm lat ' + P.latency?.toFixed(1) + (P.reemergent ? ' re-emergent' : '') : 'none'}`, s && 'constancy ' + Math.round(s.constancy) + '%');
    if (name === 'no tremor') check(!R.present && !P.present, 'no tremor should be found');
    if (name.startsWith("Parkinson")) { check(R.present && Math.abs(R.freq - 5) < 0.3 && Math.abs(R.amp - 2) < 0.5, 'rest 5 Hz ~2 cm'); check(P.reemergent && Math.abs(P.latency - 4) < 1.2, 're-emergent ~4 s'); }
    if (name.startsWith('essential')) { check(!R.present && P.present && Math.abs(P.freq - 8) < 0.3 && P.latency < 1 && !P.reemergent, 'postural 8 Hz immediate'); }
    if (name.startsWith('too slow')) check(r.quality.grade === 'retake', 'low fps should be retake');
    if (s) for (const line of describeTremor(s)) console.log('   · ' + line);
  }
}
if (fail) { console.log(fail + ' check(s) failed'); process.exit(1); } else console.log('All tremor checks passed.');
