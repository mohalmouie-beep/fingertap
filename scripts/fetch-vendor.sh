#!/usr/bin/env bash
# Downloads the third-party files the page needs (not stored in git):
#   lib/vision_bundle.mjs, wasm/* (MediaPipe Tasks Vision 0.10.21, Apache-2.0)
#   models/hand_landmarker.task (MediaPipe hand landmark model, float16 v1)
set -euo pipefail
cd "$(dirname "$0")/.."
VER=0.10.21
tmp=$(mktemp -d)
(cd "$tmp" && npm pack "@mediapipe/tasks-vision@$VER" >/dev/null && tar xzf ./*.tgz)
mkdir -p lib wasm models
cp "$tmp/package/vision_bundle.mjs" lib/
cp "$tmp/package/wasm/"vision_wasm_*internal.{js,wasm} wasm/
curl -fsSL -o models/hand_landmarker.task \
  https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
rm -rf "$tmp"
echo "Vendor files ready."
