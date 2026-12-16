#!/usr/bin/env bash
# Download MediaPipe face tracking (library, wasm and model) into dist/mediapipe so the
# page serves everything itself. Cached in .cache/mediapipe between builds.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VER="1.4.0"
GESTURE_URL="https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task"
MODEL_URL="https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
CACHE="$ROOT/.cache/mediapipe/$VER"
OUT="$ROOT/dist/mediapipe"
if [ ! -f "$CACHE/face_landmarker.task" ] || [ ! -f "$CACHE/gesture_recognizer.task" ]; then
  rm -rf "$CACHE" && mkdir -p "$CACHE"
  ( cd "$CACHE" && npm pack "@mediapipe/tasks-vision@$VER" --silent >/dev/null && tar xzf ./*.tgz && rm ./*.tgz )
  curl -fsSL -o "$CACHE/face_landmarker.task" "$MODEL_URL"
  curl -fsSL -o "$CACHE/gesture_recognizer.task" "$GESTURE_URL"
fi
mkdir -p "$OUT/wasm"
cp "$CACHE/package/vision_bundle.mjs" "$CACHE/package/LICENSE" "$OUT/"
cp "$CACHE/package/wasm/vision_wasm_internal.js" "$CACHE/package/wasm/vision_wasm_internal.wasm" "$OUT/wasm/"
cp "$CACHE/face_landmarker.task" "$CACHE/gesture_recognizer.task" "$OUT/"
echo "MediaPipe $VER copied to $OUT"
