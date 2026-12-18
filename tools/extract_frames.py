#!/usr/bin/env python3
"""Fast batch hand tracking with native MediaPipe (same hand model as the web page).

Reads each video straight through (no seeking), computes the same per-frame measurements as
tracker.js `sample()`, and writes one JSON file per video:  {"frames": [...], "nativeFps": n}.
Then run the unchanged analysis on them:  node tools/run-batch.cjs --frames <out_dir> --labels labels.csv

Usage:  python tools/extract_frames.py <videos_dir> <out_dir> [--model models/hand_landmarker.task] [--workers 4]
Needs:  pip install mediapipe opencv-python-headless
"""
import argparse, json, math, os, sys
from concurrent.futures import ProcessPoolExecutor

VIDEO_EXT = ('.mp4', '.mov', '.m4v', '.webm', '.avi', '.mkv')


def sample(lm, wl, t, W, H):
    """Port of tracker.js sample(): one frame's measurements."""
    L = max(W, H)
    d3 = lambda a, b: math.dist((a.x, a.y, a.z), (b.x, b.y, b.z))
    d2 = lambda a, b: math.hypot((a.x - b.x) * W / L, (a.y - b.y) * H / L)
    size3, size2 = d3(wl[0], wl[9]), d2(lm[0], lm[9])
    return {
        't': t, 'ok': True,
        'r3': d3(wl[4], wl[8]) / size3,
        'r2': d2(lm[4], lm[8]) / size2,
        'cm': d3(wl[4], wl[8]) * 100,
        'hs': size2,
        's3': size3 * 100,
        'pts': [round(v, 5) for i in (0, 4, 8, 12) for v in (lm[i].x * W / L, lm[i].y * H / L)],
        'edge': any(p.x < 0.01 or p.x > 0.99 or p.y < 0.01 or p.y > 0.99 for p in lm),
    }


def process(job):
    path, out, model = job
    if os.path.exists(out):
        return out, 'skipped'
    import cv2, mediapipe as mp
    from mediapipe.tasks.python import vision, BaseOptions
    opts = vision.HandLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=model), running_mode=vision.RunningMode.VIDEO, num_hands=1,
        min_hand_detection_confidence=0.5, min_hand_presence_confidence=0.5, min_tracking_confidence=0.5)
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    frames, n, last_ms = [], 0, -1
    with vision.HandLandmarker.create_from_options(opts) as lmk:
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            t = n / fps                                   # constant-frame-rate timing
            ms = max(last_ms + 1, int(round(t * 1000))); last_ms = ms
            H, W = bgr.shape[:2]
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            res = lmk.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), ms)
            f = sample(res.hand_landmarks[0], res.hand_world_landmarks[0], t, W, H) if res.hand_landmarks else {'t': t, 'ok': False}
            if n % 8 == 0:
                small = cv2.resize(rgb, (24, 24), interpolation=cv2.INTER_AREA).reshape(-1, 3)
                f['lum'] = float((small @ [0.299, 0.587, 0.114]).mean())
            frames.append(f); n += 1
    cap.release()
    with open(out + '.part', 'w') as fh:
        json.dump({'frames': frames, 'nativeFps': fps}, fh)
    os.replace(out + '.part', out)
    return out, f'{n} frames'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('videos'); ap.add_argument('out')
    ap.add_argument('--model', default=os.path.join(os.path.dirname(__file__), '..', 'models', 'hand_landmarker.task'))
    ap.add_argument('--workers', type=int, default=os.cpu_count() or 2)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    jobs = []
    for root, _, files in os.walk(a.videos):
        for f in sorted(files):
            if f.lower().endswith(VIDEO_EXT) and '.orig.' not in f and '.part.' not in f:
                rel = os.path.relpath(os.path.join(root, f), a.videos)
                jobs.append((os.path.join(root, f), os.path.join(a.out, rel.replace(os.sep, '__') + '.json'), os.path.abspath(a.model)))
    with ProcessPoolExecutor(a.workers) as ex:
        for i, (out, msg) in enumerate(ex.map(process, jobs), 1):
            print(f'[{i}/{len(jobs)}] {os.path.basename(out)}: {msg}', flush=True)


if __name__ == '__main__':
    main()
