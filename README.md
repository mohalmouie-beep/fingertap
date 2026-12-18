# Finger tapping and tremor analyzer (prototype)

A web page that measures the MDS-UPDRS finger-tapping task (3.4) and hand tremor (rest, postural, re-emergent; 3.15, 3.17, 3.18) from a phone video, either filmed live in the page (with a live framing checklist) or uploaded. Hand tracking (MediaPipe Hand Landmarker) runs in the browser; the video never leaves the device. Research prototype, not a medical device.

## Files

- `index.html`: page, styles and the built-in recording tutorial.
- `app.js`: page logic: live filming with a framing checklist, video upload, tracking view, results, saved runs and CSV copy.
- `tracker.js`: hand tracking shared by the page and the batch runner: creates the MediaPipe hand landmarker, per-frame measurements, frame-by-frame video tracking.
- `analysis.js`: pure analysis (no DOM). Per-frame thumb–index distance normalised by hand size → tap detection (zig-zag with a reversal threshold) → speed, tap size, size/speed fading (line fit, first to last tap), rhythm variability, hesitations and halts, plus recording-quality checks.
- `score.js` + `score-model.js`: estimated MDS-UPDRS 3.4 score (0–3) from the tapping measurements, a logistic model trained on the HUBU-FIS videos (`tools/export_score.py` regenerates it; accuracy on unseen people is in `validation/`).
- `tremor.js`: pure tremor analysis (no DOM). Wrist and fingertip positions in cm (scaled by the hand's 3D length) → Welch spectrum for the tremor frequency (3–12 Hz) → band-pass around it → 1-second peak-to-peak envelope → amplitude (clinical bands), constancy, and re-emergence latency after the arm is held out. Positions are split into rest (10 s) and arm-out (15 s); uploaded videos are split at the largest movement.
- `tests/simulated-tremor.mjs`: checks the tremor analysis on simulated steady hands, Parkinson's-like re-emergent tremor, essential-like postural tremor and low frame rates.
- `tests/simulated-taps.mjs`: checks the analysis on simulated normal, slow, fading, paused and noisy tapping. Run with `node tests/simulated-taps.mjs`.
- `tools/run-batch.cjs` + `tools/batch.html`: runs the same analysis on a folder of videos in a headless browser and, given a `labels.csv` of clinician scores (`video,score,subject`), reports how each measurement correlates with them. Use it on restricted datasets on your own machine only.
- `scripts/fetch-vendor.sh`: downloads the third-party files the page needs into `lib/`, `wasm/` and `models/` (not stored in git).

## Run locally

```bash
bash scripts/fetch-vendor.sh
python3 -m http.server 8000   # then open http://localhost:8000
```

Every push to `main` publishes the page to GitHub Pages (`.github/workflows/pages.yml`), downloading the MediaPipe files during publishing.

## Validate against clinician scores (batch)

```bash
bash scripts/fetch-vendor.sh
npm i -D playwright && npx playwright install chromium   # once
node tools/run-batch.cjs --videos /path/to/finger_tapping_videos --labels labels.csv --out results
```

Writes `results.csv` (per-video measurements) and `results.md` (correlations with the scores, and averages by score).

Faster for large datasets: extract hand positions with native MediaPipe (same hand model), then run the same analysis:

```bash
pip install mediapipe opencv-python-headless
python tools/extract_frames.py /path/to/videos frames_out --workers 4
node tools/run-batch.cjs --frames frames_out --labels labels.csv --out results
```

On a 4-core machine this takes seconds per video instead of minutes; results match the browser path closely (same tap counts and speeds; fading within about 2 points).
