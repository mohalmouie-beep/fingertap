#!/usr/bin/env node
// Runs the finger-tapping analysis on a folder of videos and, given clinician scores,
// measures how well each measurement agrees with them (Spearman rank correlation).
//
// Usage:
//   node tools/run-batch.cjs --videos <folder> [--labels labels.csv] [--out results] [--parallel 2]
//   node tools/run-batch.cjs --frames <folder of JSON from tools/extract_frames.py> [--labels labels.csv] [--out results]
//
// labels.csv columns (header required): video,score[,subject]
//   video   = file name (or path relative to --videos), score = clinician rating 0–4,
//   subject = patient id (optional; used to report how many people are included)
//
// Needs: scripts/fetch-vendor.sh run once, Node 18+, and Playwright with Chromium
// (npm i -D playwright && npx playwright install chromium).
// Keep restricted datasets on your own machine: this script sends nothing anywhere.

const fs = require('fs'), path = require('path'), http = require('http');
const { pathToFileURL } = require('url');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? a.push([x.slice(2), all[i + 1]]) : 0, a), []));
if (!args.videos && !args.frames) { console.error('Usage: node tools/run-batch.cjs --videos <folder> [--labels labels.csv] [--out results]'); process.exit(1); }
const root = path.resolve(__dirname, '..');
const outBase = path.resolve(args.out || 'results');
const VIDEO = /\.(mp4|mov|m4v|webm|avi|mkv)$/i;

// ---- tiny static server for the app files ----
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});

// ---- statistics ----
const ranks = a => { const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = new Array(a.length); for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2 + 1; i = j + 1; } return r; };
const pearson = (x, y) => { const n = x.length, mx = x.reduce((a, b) => a + b) / n, my = y.reduce((a, b) => a + b) / n; let sxy = 0, sx = 0, sy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; } return sxy / Math.sqrt(sx * sy); };
const spearman = (x, y) => pearson(ranks(x), ranks(y));
// Two-sided p-value for Spearman's rho via the t approximation.
const pValue = (rho, n) => { const t = Math.abs(rho) * Math.sqrt((n - 2) / Math.max(1e-12, 1 - rho * rho)); return 2 * (1 - studentT(t, n - 2)); };
function studentT(t, df) { const x = df / (df + t * t); return 1 - 0.5 * ibeta(x, df / 2, 0.5); }
function ibeta(x, a, b) { if (x <= 0) return 0; if (x >= 1) return 1; const lbeta = lgamma(a + b) - lgamma(a) - lgamma(b); const front = Math.exp(Math.log(x) * a + Math.log(1 - x) * b + lbeta); if (x < (a + 1) / (a + b + 2)) return front * cf(x, a, b) / a; return 1 - front * cf(1 - x, b, a) / b; }
function cf(x, a, b) { let c = 1, d = 1 - (a + b) * x / (a + 1); d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d); let h = d; for (let m = 1; m < 200; m++) { const m2 = 2 * m; let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2)); d = 1 + aa * d; d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d); c = 1 + aa / c; c = Math.abs(c) < 1e-30 ? 1e-30 : c; h *= d * c; aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1)); d = 1 + aa * d; d = 1 / (Math.abs(d) < 1e-30 ? 1e-30 : d); c = 1 + aa / c; c = Math.abs(c) < 1e-30 ? 1e-30 : c; const del = d * c; h *= del; if (Math.abs(del - 1) < 3e-12) break; } return h; }
function lgamma(z) { const g = 7, p = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]; if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z); z -= 1; let x = p[0]; for (let i = 1; i < g + 2; i++) x += p[i] / (z + i); const t = z + g + 0.5; return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x); }

function readCsv(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim());
  const split = l => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).slice(0, -1).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"').trim());
  const head = split(lines[0]).map(h => h.toLowerCase());
  return lines.slice(1).map(l => Object.fromEntries(split(l).map((v, i) => [head[i], v])));
}

const METRICS = [
  ['rate', 'Tapping speed (taps/s)', m => m.rate],
  ['size', 'Tap size (× hand size)', m => m.ampMean],
  ['sizeFade', 'Size fading (%)', m => m.ampFade],
  ['speed', 'Opening speed', m => m.speedMean],
  ['speedFade', 'Speed fading (%)', m => m.speedFade],
  ['rhythm', 'Rhythm irregularity (%)', m => m.rhythmCV],
  ['pauses', 'Pauses (count)', m => m.hesitations + m.halts],
];

const rowFrom = (rel, r) => {
  const m = r.metrics;
  return { video: rel, grade: r.quality.grade, issues: r.quality.issues.map(x => x.msg).join(' | '), ...(m ? Object.fromEntries(METRICS.map(([k, , f]) => [k, f(m)])) : {}), taps: m?.taps, allTaps: m?.all.taps, tapSizes: r.tapSizes.join(' ') };
};

// --frames: per-frame measurements already extracted (tools/extract_frames.py): run only the analysis.
async function fromFrames() {
  const { analyze } = await import(pathToFileURL(path.join(root, 'analysis.js')).href);
  const dir = path.resolve(args.frames);
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
  if (!files.length) { console.error('No JSON files in ' + dir); process.exit(1); }
  return files.map(f => {
    const { frames, nativeFps } = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const r = analyze(frames, { nativeFps });
    return rowFrom(f.replace(/\.json$/, '').replace(/__/g, '/'), { ...r, tapSizes: r.cycles.map(c => +c.amp.toFixed(3)) });
  });
}

async function fromVideos() {
  const { chromium } = require('playwright');
  const list = []; (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : VIDEO.test(f) && list.push(p); } })(path.resolve(args.videos));
  list.sort();
  if (!list.length) { console.error('No videos found in ' + args.videos); process.exit(1); }
  if (!fs.existsSync(path.join(root, 'models/hand_landmarker.task'))) { console.error('Run scripts/fetch-vendor.sh first.'); process.exit(1); }

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch();
  // Several pages in parallel, each with its own hand tracker; videos are handed out from one queue.
  const workers = Math.max(1, +args.parallel || 1);
  const rows = [];
  let next = 0, done = 0;
  async function worker() {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port + '/tools/batch.html');
    await page.waitForFunction(() => window.ready === true, null, { timeout: 180000 });
    while (next < list.length) {
      const file = list[next++];
      const rel = path.relative(path.resolve(args.videos), file);
      let line;
      try {
        await page.setInputFiles('#f', file);
        const r = await page.evaluate(() => window.runFile());
        const m = r.metrics;
        rows.push(rowFrom(rel, r));
        line = r.quality.grade + (m ? `, ${m.taps} taps, ${m.rate.toFixed(2)}/s, fade ${m.ampFade.toFixed(0)}%` : '');
      } catch (e) { rows.push({ video: rel, grade: 'error', issues: String(e.message || e) }); line = 'error: ' + (e.message || e); }
      console.log(`[${++done}/${list.length}] ${rel}: ${line}`);
    }
    await page.close();
  }
  await Promise.all(Array.from({ length: workers }, worker));
  await browser.close(); server.close();
  return rows;
}

(async () => {
  const rows = args.frames ? await fromFrames() : await fromVideos();
  rows.sort((a, b) => a.video.localeCompare(b.video));

  const cols = ['video', 'grade', 'issues', 'taps', 'allTaps', ...METRICS.map(m => m[0]), 'tapSizes'];
  const cell = v => v == null || (typeof v === 'number' && !Number.isFinite(v)) ? '' : typeof v === 'number' ? +v.toFixed(4) : '"' + String(v).replace(/"/g, '""') + '"';
  fs.writeFileSync(outBase + '.csv', [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n'));
  console.log('\nPer-video results: ' + outBase + '.csv');

  if (!args.labels) return;
  const labels = readCsv(args.labels), byName = new Map();
  for (const l of labels) { byName.set(l.video, l); byName.set(path.basename(l.video), l); }
  const joined = rows.filter(r => r.grade !== 'error' && r.rate != null).map(r => ({ ...r, label: byName.get(r.video) || byName.get(path.basename(r.video)) })).filter(r => r.label && r.label.score !== '' && Number.isFinite(+r.label.score));
  const usable = joined.filter(r => r.grade !== 'retake');
  const subjects = new Set(usable.map(r => r.label.subject).filter(Boolean));
  let md = `# Agreement with clinician scores\n\nVideos analysed: ${rows.length}. Matched to a score: ${joined.length}. Usable (not "record again"): ${usable.length}${subjects.size ? `, from ${subjects.size} people` : ''}.\n\n`;
  md += 'Spearman rank correlation between each measurement and the clinician score (0 = normal, 4 = severe). Expected direction with worse scores: speed, size and opening speed go down (negative rho); fading values become more negative (negative rho); irregularity and pauses go up (positive rho).\n\n| Measurement | rho | p | n |\n|---|---|---|---|\n';
  for (const [k, name] of METRICS) {
    const pts = usable.filter(r => Number.isFinite(r[k]));
    if (pts.length < 5) { md += `| ${name} | – | – | ${pts.length} |\n`; continue; }
    const rho = spearman(pts.map(r => r[k]), pts.map(r => +r.label.score));
    if (!Number.isFinite(rho)) { md += `| ${name} | – (no variation) | – | ${pts.length} |\n`; continue; }
    const pv = pValue(rho, pts.length);
    md += `| ${name} | ${rho.toFixed(2)} | ${pv < 0.001 ? '<0.001' : pv.toPrecision(2)} | ${pts.length} |\n`;
  }
  md += '\n## Average of each measurement by clinician score\n\n| Score | n | ' + METRICS.map(m => m[1]).join(' | ') + ' |\n|' + '---|'.repeat(METRICS.length + 2) + '\n';
  for (const s of [...new Set(usable.map(r => +r.label.score))].sort((a, b) => a - b)) {
    const g = usable.filter(r => +r.label.score === s);
    md += `| ${s} | ${g.length} | ` + METRICS.map(([k]) => { const v = g.map(r => r[k]).filter(Number.isFinite); return v.length ? (v.reduce((a, b) => a + b) / v.length).toFixed(2) : '–'; }).join(' | ') + ' |\n';
  }
  const grades = ['good', 'warn', 'retake'].map(g => `${g}: ${joined.filter(r => r.grade === g).length}`).join(', ');
  md += `\nRecording quality of matched videos: ${grades}.\n\nNote: these are correlations on one dataset, filmed in a clinic. They show whether the measurements follow clinical severity; they are not a validated score.\n`;
  fs.writeFileSync(outBase + '.md', md);
  console.log('Agreement summary: ' + outBase + '.md\n');
  console.log(md);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
