# Cannonball Mobile (browser build)

A WebAssembly build of [Cannonball](https://github.com/djyt/cannonball), aimed at mobile browsers (Chrome and Safari on iOS).
ROMs are **not** included. Players load their own OutRun Rev B set (`outrun.zip`) in the page; it is stored only on their device (IndexedDB).

## Build

```sh
source /path/to/emsdk/emsdk_env.sh
./web/build.sh          # output in dist/
cd dist && python3 -m http.server 8000
```

If the Emscripten SDL2 port can't be downloaded, clone SDL `release-2.32.10` and set
`EMCC_LOCAL_PORTS="sdl2=/path/to/SDL"` before building.

## What's different from the desktop build

- `cmake/emscripten.cmake`: build target (SDL2 + Boost from Emscripten ports, wasm exceptions, 2 MB stack).
- `src/main/main.cpp`: browser main loop on `requestAnimationFrame` with a fixed-step accumulator, so speed is correct on 60/120 Hz screens. Esc no longer quits.
- `src/main/sdl2/audio.cpp`: never blocks waiting for the audio callback (it runs on the same thread in the browser).
- `web/`: page shell, ROM loader (zip or loose files), persistent saves for hiscores and settings.

## Keyboard (desktop testing)

Arrows steer, Z accelerate, X brake, Space gear, 5 coin, 1 start, F5 menu.

## Controls (web/controls.js)

Control schemes plug into `Controls.register({ id, name, analog, prepare, attach, detach, options })`.
Each writes `Controls.state.steer` (-1..1), `accel` and `brake` (0..1); the page pushes these into the
engine every frame through `cannonball_set_analog`. Buttons go through `cannonball_set_button`.
Current schemes: keyboard/gamepad, touch thumb-drag, tilt. The ⚙ button switches schemes and tunes them;
choices are saved in localStorage.
