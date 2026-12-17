# Finger tapping analyzer (prototype)

A web page that measures the MDS-UPDRS finger-tapping task from a phone video, either filmed live in the page (with a live framing checklist) or uploaded. Hand tracking (MediaPipe Hand Landmarker) runs in the browser; the video never leaves the device. Research prototype, not a medical device.

## Files

- `index.html`: page, styles and the built-in recording tutorial.
- `app.js`: loads the hand tracker, steps through the video frame by frame, draws the tracking view, shows results, saves runs in the browser and copies them as CSV.
- `analysis.js`: pure analysis (no DOM). Per-frame thumb–index distance normalised by hand size → tap detection (zig-zag with a reversal threshold) → speed, tap size, size/speed fading (line fit, first to last tap), rhythm variability, hesitations and halts, plus recording-quality checks.
- `tests/simulated-taps.mjs`: checks the analysis on simulated normal, slow, fading, paused and noisy tapping. Run with `node tests/simulated-taps.mjs`.
- `scripts/fetch-vendor.sh`: downloads the third-party files the page needs into `lib/`, `wasm/` and `models/` (not stored in git).

## Run locally

```bash
bash scripts/fetch-vendor.sh
python3 -m http.server 8000   # then open http://localhost:8000
```

Every push to `main` publishes the page to GitHub Pages (`.github/workflows/pages.yml`), downloading the MediaPipe files during publishing.
