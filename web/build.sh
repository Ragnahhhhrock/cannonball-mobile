#!/usr/bin/env bash
# Build Cannonball for the browser. Requires an activated Emscripten SDK (source emsdk_env.sh).
# Output goes to dist/, which can be served by any static HTTPS host.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
emcmake cmake -S "$ROOT/cmake" -B "$ROOT/build-web" -DTARGET=emscripten.cmake -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5
cmake --build "$ROOT/build-web" -j"$(nproc 2>/dev/null || echo 4)"
mkdir -p "$ROOT/dist"
cp "$ROOT/build-web/cannonball.js" "$ROOT/build-web/cannonball.wasm" "$ROOT/build-web/cannonball.data" "$ROOT/dist/"
cp "$ROOT/web/index.html" "$ROOT/web/app.js" "$ROOT/web/controls.js" "$ROOT/web/face.js" "$ROOT/web/manifest.webmanifest" "$ROOT/web/_headers" "$ROOT/dist/"
cp "$ROOT/res/icon.png" "$ROOT/dist/icon.png"
"$ROOT/web/fetch-mediapipe.sh"
echo "Built to $ROOT/dist"
