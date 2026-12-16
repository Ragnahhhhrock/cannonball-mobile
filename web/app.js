// Cannonball Mobile - browser front end.
// Handles ROM loading (zip or loose files), persistence in IndexedDB, and starting the engine.
'use strict';

const REQUIRED_ROM = 'epr-10381b.132';
const $ = (id) => document.getElementById(id);
const show = (id, on) => $(id).classList.toggle('hidden', !on);
const status = (msg) => { $('status').textContent = msg || ''; };

let started = false;

function syncFS(populate) {
  return new Promise((resolve) => CB.FS.syncfs(populate, (err) => {
    if (err) console.warn('syncfs', err);
    resolve();
  }));
}

function haveRoms() {
  try { CB.FS.stat('/roms/' + REQUIRED_ROM); return true; } catch (e) { return false; }
}

function showRomState() {
  show('loading', false);
  show('need-roms', !haveRoms());
  show('ready', haveRoms());
}

// ---- Minimal zip reader (stored + deflate), using the browser's DecompressionStream ----
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readZip(buf) {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  // Find End Of Central Directory record
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid zip file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = [];
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Bad zip directory');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = u8.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflateRaw(raw);
    else throw new Error('Unsupported zip compression in ' + name);
    files.push({ name: name.split('/').pop(), data });
  }
  return files;
}

async function importFiles(fileList) {
  status('Reading ROMs…');
  let count = 0;
  for (const f of fileList) {
    const buf = await f.arrayBuffer();
    const entries = f.name.toLowerCase().endsWith('.zip') ? await readZip(buf)
                                                          : [{ name: f.name, data: new Uint8Array(buf) }];
    for (const e of entries) {
      if (!e.name || e.name.startsWith('.')) continue;
      CB.FS.writeFile('/roms/' + e.name.toLowerCase(), e.data);
      count++;
    }
  }
  await syncFS(false);
  if (haveRoms()) status(count + ' ROM files saved on this device.');
  else status('Those files are missing ' + REQUIRED_ROM + '. Please choose the OutRun Rev B set (outrun.zip).');
  showRomState();
}

async function clearRoms() {
  for (const name of CB.FS.readdir('/roms')) {
    if (name !== '.' && name !== '..') CB.FS.unlink('/roms/' + name);
  }
  await syncFS(false);
  status('ROMs removed from this device.');
  showRomState();
}

// ---- Sound on iPhone ----
// Web Audio is silenced by the ring/silent switch unless the page asks for a "playback" session.
// The audio context is also created and resumed inside the start tap, which iOS requires.
function unlockAudio() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  CB.SDL2 = CB.SDL2 || {};
  if (!CB.SDL2.audioContext) CB.SDL2.audioContext = new AC({ latencyHint: 'interactive' });
  const ctx = CB.SDL2.audioContext;
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  // Older iOS: playing a (silent) media element switches the audio session to playback.
  if (!navigator.audioSession) {
    const a = new Audio('data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=');
    a.setAttribute('playsinline', '');
    a.play().catch(() => {});
  }
}
// Resume sound after interruptions (calls, Siri, switching apps) on the next touch.
['pointerdown', 'touchend', 'keydown'].forEach((t) => document.addEventListener(t, () => {
  const ctx = CB.SDL2 && CB.SDL2.audioContext;
  if (started && ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
}, true));

function startGame() {
  if (started) return;
  started = true;
  unlockAudio();
  $('overlay').classList.add('hidden');
  document.body.classList.add('playing');
  // Full screen where the browser allows it (Android, iPad). iPhone uses Add to Home Screen instead.
  const el = document.documentElement;
  const fs = el.requestFullscreen || el.webkitRequestFullscreen;
  if (fs) { try { const r = fs.call(el, { navigationUI: 'hide' }); if (r && r.catch) r.catch(() => {}); } catch (e) {} }
  if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {});
  status('');
  $('canvas').focus();
  // Keep settings in persistent storage so menu changes survive a reload.
  try { CB.FS.stat('/save/config.xml'); }
  catch (e) { CB.FS.writeFile('/save/config.xml', CB.FS.readFile('/config.xml')); }
  try {
    CB.callMain(['-cfgfile', '/save/config.xml']);
  } catch (e) {
    if (e !== 'unwind' && !(e && e.name === 'ExitStatus')) throw e;
  }
  // Controls start inside this tap so iOS motion/camera permission prompts are allowed.
  Controls.init();
  // Save hiscores/settings to IndexedDB regularly and when the page is hidden.
  setInterval(() => syncFS(false), 15000);
}

document.addEventListener('visibilitychange', () => {
  if (!started) return;
  if (document.hidden) {
    syncFS(false);
    // Pause the race when you switch apps; you come back to the pause screen.
    if (CB._cannonball_get_state() === 4) CB._cannonball_set_paused(1);
    else CB._cannonball_pause_audio(1);
  } else if (!CB._cannonball_get_paused()) {
    CB._cannonball_pause_audio(0);
  }
});

// ---- Stop iOS pinch/double-tap zoom and page bounce while playing ----
['gesturestart', 'gesturechange', 'gestureend'].forEach((t) =>
  document.addEventListener(t, (e) => e.preventDefault(), { passive: false }));
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', (e) => { if (started) e.preventDefault(); }, { passive: false });

// ---- Emscripten module setup (modularized, so other wasm libraries can't clobber it) ----
const CB = {
  canvas: document.getElementById('canvas'),
  print: (t) => console.log(t),
  printErr: (t) => console.warn(t),
  preRun: [function () {
    const FS = CB.FS;
    FS.mkdir('/roms');
    FS.mkdir('/save');
    FS.mount(CB.IDBFS, {}, '/roms');
    FS.mount(CB.IDBFS, {}, '/save');
    CB.addRunDependency('idbfs');
    FS.syncfs(true, (err) => {
      if (err) console.warn('syncfs', err);
      CB.removeRunDependency('idbfs');
    });
  }],
  onRuntimeInitialized: showRomState,
  setStatus: (t) => { if (!started) status(t && !t.startsWith('Running') ? t : ''); },
  onAbort: (what) => { status('Engine error: ' + what); $('overlay').classList.remove('hidden'); },
};
window.CB = CB;

$('rom-input').addEventListener('change', (e) => {
  importFiles(e.target.files).catch((err) => status('Could not read ROMs: ' + err.message));
  e.target.value = '';
});
$('start-btn').addEventListener('click', startGame);
$('clear-btn').addEventListener('click', () => clearRoms());

createCannonball(CB);
