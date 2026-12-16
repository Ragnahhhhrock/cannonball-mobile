// Cannonball Mobile - camera control schemes: face tracking and a hand-tracked virtual wheel.
//
// Uses the front camera and MediaPipe (served from ./mediapipe/).
//  - Face: steer by head tilt (roll) or head turn (yaw). Optional open-mouth brake.
//  - Hands: hold an invisible steering wheel with both hands; the angle between them steers.
//    Both palms open = brake.
// Both map a raw signal through a three-point calibration (centre, full left, full right),
// and both can shift gear with a thumbs up (high) / thumbs down (low).
'use strict';

const Face = {
  source: 'face',           // 'face', 'hands' or 'handsfree', set by the active scheme
  video: null, stream: null, landmarker: null, loading: null, gestures: null, gLoading: null,
  running: false, looping: false, lastTime: -1, frame: 0,
  raw: null, seen: false, mouth: 0, palms: false, hands: [], smooth: 0,
  handSize: null, faceSeen: false, pitch: null, pitchBase: null, nodArmed: true, nodT: 0,
  onSample: null, onShift: null,

  settings() {
    const s = Controls.settings;
    s.faceMode ??= 'tilt';        // 'tilt' (roll) or 'turn' (yaw)
    s.faceDead ??= 0.08;          // dead zone as a fraction of full lock
    s.faceSmooth ??= 0.5;         // 0 = raw, higher = smoother but slower
    s.faceMouthBrake ??= false;
    s.facePreview ??= true;
    s.faceGestureGears ??= true;  // thumbs up = high gear, thumbs down = low gear
    s.handDead ??= 0.06;
    s.handSmooth ??= 0.35;
    s.handPalmBrake ??= true;
    // hands-free
    s.hfGasDead ??= 0.1;          // ignore small pushes (fraction of full gas)
    s.hfMouth ??= 0.09;           // mouth opening (fraction of face height) that brakes
    s.hfNod ??= 0.05;             // how far a nod must move to shift gear
    s.hfNodGears ??= true;
    s.hfPedals ??= false;         // also show touch pedals
    return s;
  },
  usesHands() { return this.source === 'hands' || this.source === 'handsfree'; },
  calKey() { return this.usesHands() ? 'handCal' : 'faceCal_' + this.settings().faceMode; },
  calOk() { return !!this.cal() && (this.source !== 'handsfree' || !!this.settings().gasCal); },
  cal() { return this.settings()[this.calKey()]; },
  dead() { return this.usesHands() ? this.settings().handDead : this.settings().faceDead; },

  async startCamera() {
    if (this.stream) return true;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 30 } },
      });
    } catch (e) {
      console.warn('camera', e);
      return false;
    }
    // iOS Safari: the video must be muted + playsinline *before* it gets the stream, must be in
    // the page to deliver frames, and pauses whenever it is moved, so it is re-played on every move.
    const v = this.video = document.createElement('video');
    v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', '');
    v.setAttribute('muted', ''); v.setAttribute('autoplay', '');
    v.muted = true; v.autoplay = true; v.playsInline = true;
    v.srcObject = this.stream;
    this.attachVideo(document.getElementById('cam-park'), 'parked-video');
    return true;
  },

  attachVideo(parent, cls) {
    const v = this.video;
    if (!v || !parent) return;
    v.className = cls;
    if (v.parentNode !== parent) parent.prepend(v);
    const p = v.play();
    if (p && p.catch) p.catch((e) => { if (e.name !== 'AbortError') this.lastError = 'video: ' + e.message; });
  },

  status() {
    const v = this.video;
    const cam = !v ? 'off' : v.videoWidth ? `${v.videoWidth}×${v.videoHeight}${v.paused ? ' (paused)' : ''}` : `starting (${v.readyState})`;
    const model = this.usesHands() ? (this.gestures ? 'ready' : this.gLoading ? 'loading…' : 'not loaded')
                                          : (this.landmarker ? 'ready' : this.loading ? 'loading…' : 'not loaded');
    return `Camera: ${cam} · Tracking: ${model}${this.lastError ? ' · ' + this.lastError : ''}`;
  },

  stopCamera() {
    this.running = false;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.video) this.video.remove();
    this.video = null;
    this.seen = false; this.raw = null;
  },

  async createTask(Task, model, extra) {
    const { FilesetResolver } = await import('./mediapipe/vision_bundle.mjs');
    const fileset = await FilesetResolver.forVisionTasks('./mediapipe/wasm');
    const opts = (delegate) => Object.assign({ baseOptions: { modelAssetPath: './mediapipe/' + model, delegate }, runningMode: 'VIDEO' }, extra);
    // Try the GPU first; if it errors or hangs (seen on some iPhones), fall back to the CPU.
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('GPU start timed out')), 8000));
    try { return await Promise.race([Task.createFromOptions(fileset, opts('GPU')), timeout]); }
    catch (e) { console.warn('GPU delegate failed, using CPU', e); this.lastError = ''; return Task.createFromOptions(fileset, opts('CPU')); }
  },

  // Face landmarker
  load() {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const { FaceLandmarker } = await import('./mediapipe/vision_bundle.mjs');
      this.landmarker = await this.createTask(FaceLandmarker, 'face_landmarker.task', { numFaces: 1 });
    })();
    this.loading.catch((e) => { this.lastError = 'face: ' + (e && e.message || e); this.loading = null; });
    return this.loading;
  },

  // Hand tracking + gestures (one model gives both)
  loadGestures() {
    if (this.gLoading) return this.gLoading;
    this.gLoading = (async () => {
      const { GestureRecognizer } = await import('./mediapipe/vision_bundle.mjs');
      this.gestures = await this.createTask(GestureRecognizer, 'gesture_recognizer.task', {
        numHands: 2, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      });
    })();
    this.gLoading.catch((e) => { console.warn('gestures', e); this.lastError = 'hands: ' + (e && e.message || e); this.gLoading = null; });
    return this.gLoading;
  },
  ready() {
    if (this.source === 'hands') return this.loadGestures();
    if (this.source === 'handsfree') return Promise.all([this.loadGestures(), this.load()]);
    return this.load();
  },

  // ---- Gestures: thumbs up / down shift gear once held for a few checks ----
  gLast: null, gCount: 0, gFired: false,
  handleGestures(res) {
    const names = (res.gestures || []).map((g) => (g[0] && g[0].score > 0.6 ? g[0].categoryName : 'None'));
    this.palms = names.length === 2 && names.every((n) => n === 'Open_Palm');
    if (!this.settings().faceGestureGears) return;
    const name = names.find((n) => n === 'Thumb_Up' || n === 'Thumb_Down') || 'None';
    if (name === this.gLast) this.gCount++; else { this.gLast = name; this.gCount = 1; this.gFired = false; }
    if (this.gFired || this.gCount < 3 || name === 'None') return;
    const high = name === 'Thumb_Up';
    if (window.CB && CB._cannonball_set_gear) CB._cannonball_set_gear(high ? 1 : 0);
    this.gFired = true;
    if (this.onShift) this.onShift(high);
  },
  runGestures(v) {
    if (!this.gestures) { this.loadGestures(); return null; }
    let res;
    try { res = this.gestures.recognizeForVideo(v, performance.now()); } catch (e) { this.lastError = 'track: ' + e.message; return null; }
    this.handleGestures(res);
    return res;
  },
  // Kept for tests and older callers: one gesture check from the recognizer.
  checkGesture(v) { this.runGestures(v); },

  // ---- Raw steering signals ----
  measureFace(lm) {
    const w = this.video.videoWidth || 320, h = this.video.videoHeight || 240;
    const P = (i) => ({ x: lm[i].x * w, y: lm[i].y * h });
    if (this.settings().faceMode === 'turn') {
      const l = P(234), r = P(454), n = P(1);
      const mid = (l.x + r.x) / 2, half = Math.max(1, Math.abs(r.x - l.x) / 2);
      return (n.x - mid) / half;
    }
    const a = P(33), b = P(263);
    return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  },
  // Angle (degrees) of the line between the two hands, like the rim of a wheel.
  measureHands(hands) {
    const w = this.video.videoWidth || 320, h = this.video.videoHeight || 240;
    const pts = hands.map((lm) => ({ x: lm[9].x * w, y: lm[9].y * h })).sort((a, b) => a.x - b.x);
    return Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x) * 180 / Math.PI;
  },

  // Average hand size (wrist to middle knuckle) as a fraction of frame height: bigger = closer.
  measureHandSize(hands) {
    const w = this.video.videoWidth || 320, h = this.video.videoHeight || 240;
    let t = 0;
    // palm triangle: wrist, index knuckle, pinky knuckle. Steadier than one bone.
    const d = (lm, a, b) => Math.hypot((lm[a].x - lm[b].x) * w, (lm[a].y - lm[b].y) * h);
    for (const lm of hands) t += (d(lm, 0, 5) + d(lm, 0, 17) + d(lm, 5, 17)) / 3 / h;
    return t / hands.length;
  },

  // Head pitch proxy: nose tip height relative to the eyes, over face height. Nod down = bigger.
  measurePitch(lm) {
    const eyes = (lm[33].y + lm[263].y) / 2;
    const fh = Math.abs(lm[152].y - lm[10].y) || 1;
    return (lm[1].y - eyes) / fh;
  },

  // A quick nod away from the resting head position shifts gear once; it re-arms on return.
  checkNod(p) {
    const s = this.settings();
    if (this.pitchBase == null) this.pitchBase = p;
    const d = p - this.pitchBase, thr = s.hfNod;
    if (Math.abs(d) < thr * 0.5) {
      this.pitchBase += (p - this.pitchBase) * 0.03; // follow slow posture changes
      this.nodArmed = true;
      return;
    }
    if (!s.hfNodGears || !this.nodArmed || Math.abs(d) < thr || performance.now() - this.nodT < 600) return;
    this.nodArmed = false; this.nodT = performance.now();
    const high = d < 0; // nose moves up toward the eyes when you nod up
    if (window.CB && CB._cannonball_set_gear) CB._cannonball_set_gear(high ? 1 : 0);
    if (this.onShift) this.onShift(high, 'nod');
  },

  // Gas 0..1 from hand size through the rest/full calibration.
  gasFrom(size) {
    const c = this.settings().gasCal;
    if (!c || size == null) return 0;
    let v = (size - c.rest) / (c.full - c.rest);
    v = Math.max(0, Math.min(1, v));
    const d = this.settings().hfGasDead;
    return v < d ? 0 : (v - d) / (1 - d);
  },

  start() {
    this.running = true;
    if (this.looping) return;
    this.looping = true;
    const step = () => { if (!this.running) { this.looping = false; return; } requestAnimationFrame(step); this.loop(); };
    requestAnimationFrame(step);
  },

  setSample(raw) {
    this.seen = raw != null;
    this.raw = raw;
    if (this.onSample) this.onSample(raw);
  },

  loop() {
    const v = this.video;
    if (v && v.paused && v.srcObject) v.play().catch(() => {});
    if (!v || v.readyState < 2 || v.currentTime === this.lastTime) return;
    this.lastTime = v.currentTime;
    this.frame++;

    if (this.usesHands()) {
      // hands-free: face every other frame (mouth + nod) to keep the phone cool
      if (this.source === 'handsfree' && this.landmarker && this.frame % 2 === 0) {
        let fr = null;
        try { fr = this.landmarker.detectForVideo(v, performance.now()); } catch (e) { this.lastError = 'face: ' + e.message; }
        const lm = fr && fr.faceLandmarks && fr.faceLandmarks[0];
        this.faceSeen = !!lm;
        if (lm) {
          const fh = Math.hypot(lm[10].x - lm[152].x, lm[10].y - lm[152].y) || 1;
          this.mouth = Math.hypot(lm[13].x - lm[14].x, lm[13].y - lm[14].y) / fh;
          this.pitch = this.measurePitch(lm);
          this.checkNod(this.pitch);
        }
      }
      const res = this.runGestures(v);
      if (!res) return;
      this.hands = res.landmarks || [];
      const two = this.hands.length >= 2 ? this.hands.slice(0, 2) : null;
      this.handSize = two ? this.measureHandSize(two) : null;
      this.setSample(two ? this.measureHands(two) : null);
      return;
    }

    if (!this.landmarker) return;
    let res;
    try { res = this.landmarker.detectForVideo(v, performance.now()); } catch (e) { return; }
    // gestures only for gear shifting here: ~10 checks a second keeps the phone cool
    if (this.settings().faceGestureGears && this.frame % 3 === 0) this.runGestures(v);
    const lm = res.faceLandmarks && res.faceLandmarks[0];
    if (!lm) { this.setSample(null); return; }
    const fh = Math.hypot(lm[10].x - lm[152].x, lm[10].y - lm[152].y) || 1;
    this.mouth = Math.hypot(lm[13].x - lm[14].x, lm[13].y - lm[14].y) / fh;
    this.setSample(this.measureFace(lm));
  },

  // Map a raw value through calibration to -1..1
  steerFrom(raw) {
    const c = this.cal();
    if (!c || raw == null) return 0;
    let v = raw < c.centre === c.left < c.centre
      ? -(raw - c.centre) / (c.left - c.centre)
      : (raw - c.centre) / (c.right - c.centre);
    if (!isFinite(v)) v = 0;
    v = Math.max(-1, Math.min(1, v));
    const d = this.dead();
    return Math.abs(v) < d ? 0 : Math.sign(v) * (Math.abs(v) - d) / (1 - d);
  },
};
window.Face = Face;

// A simple steering wheel drawing, rotated to show the current steering.
const WHEEL_SVG = `<svg viewBox="-50 -50 100 100"><circle r="44" fill="none" stroke="currentColor" stroke-width="8"/>
  <circle r="9" fill="currentColor"/><path d="M-40 4 L-9 2 M40 4 L9 2 M0 9 L0 42" stroke="currentColor" stroke-width="7" stroke-linecap="round"/>
  <rect x="-4" y="-50" width="8" height="10" rx="2" fill="#ffcc33"/></svg>`;

// ---------------------------------------------------------------------------------------------
// Calibration screen (shared by face and hands)
// ---------------------------------------------------------------------------------------------
const FaceCal = {
  open(onDone) {
    const s = Face.settings();
    const hands = Face.usesHands();
    const hf = Face.source === 'handsfree';
    const root = document.getElementById('face-cal');
    if (root.classList.contains('hidden')) Controls.overlayPause();
    root.classList.remove('hidden');
    root.innerHTML = `
      <div class="fc-cam"><canvas class="fc-dots"></canvas>${hands ? '' : '<div class="fc-frame"></div>'}
        <div class="fc-face" id="fc-face">${hands ? 'No hands' : 'No face'}</div></div>
      <div class="fc-side">
        <h2>${hf ? 'Hands-free setup' : hands ? 'Hand wheel setup' : 'Face steering setup'}</h2>
        ${hands ? '<div class="fc-tip">Prop the phone up so the camera sees both hands, and hold them up as if gripping a wheel.</div>' : `
        <div class="fc-modes">
          <button data-mode="tilt">Tilt head</button>
          <button data-mode="turn">Turn head</button>
        </div>`}
        <div class="fc-step" id="fc-step">Loading ${hands ? 'hand' : 'face'} tracking…</div>
        ${hands ? `<div class="fc-wheel" id="fc-wheel">${WHEEL_SVG}</div>` : ''}
        <div class="fc-meter"><div class="fc-bar" id="fc-bar"></div><div class="fc-mid"></div></div>
        <div class="fc-actions">
          <button id="fc-redo" class="secondary">Recalibrate</button>
          <button id="fc-done">Done</button>
        </div>
      </div>`;
    const camBox = root.querySelector('.fc-cam');
    Face.attachVideo(camBox, 'fc-video');
    const info = el('div', 'fc-info', Face.status(), root.querySelector('.fc-side'));
    const gasInfo = hf ? el('div', 'fc-info', '', root.querySelector('.fc-side')) : null;
    const infoT = setInterval(() => { if (!root.contains(info)) clearInterval(infoT); else info.textContent = Face.status(); }, 500);
    const dots = root.querySelector('.fc-dots');
    const step = root.querySelector('#fc-step'), bar = root.querySelector('#fc-bar'), tag = root.querySelector('#fc-face');
    const wheel = root.querySelector('#fc-wheel');
    const modeBtns = root.querySelectorAll('.fc-modes button');
    const markMode = () => modeBtns.forEach((b) => b.classList.toggle('on', b.dataset.mode === s.faceMode));
    markMode();

    const drawHands = () => {
      if (!hands) return;
      const r = camBox.getBoundingClientRect();
      dots.width = r.width; dots.height = r.height;
      const g = dots.getContext('2d');
      g.clearRect(0, 0, r.width, r.height);
      const pts = (Face.hands || []).slice(0, 2).map((lm) => ({ x: (1 - lm[9].x) * r.width, y: lm[9].y * r.height }));
      g.fillStyle = '#ffcc33'; g.strokeStyle = '#ffcc33'; g.lineWidth = 4;
      if (pts.length === 2) { g.beginPath(); g.moveTo(pts[0].x, pts[0].y); g.lineTo(pts[1].x, pts[1].y); g.stroke(); }
      for (const p of pts) { g.beginPath(); g.arc(p.x, p.y, 10, 0, Math.PI * 2); g.fill(); }
    };

    let samples = [], collecting = null, token = 0;
    Face.onSample = (raw) => {
      const n = hands ? (Face.hands || []).length : (raw == null ? 0 : 1);
      tag.textContent = hands ? (n >= 2 ? 'Both hands found' : n === 1 ? 'One hand: show both' : 'No hands') : (raw == null ? 'No face' : 'Face found');
      tag.classList.toggle('ok', raw != null);
      if (raw != null && collecting) { const x = collecting(); if (x != null) samples.push(x); }
      const v = Face.steerFrom(raw);
      bar.style.transform = `translateX(${v * 50}%)`;
      if (hf && gasInfo) gasInfo.textContent = Face.handSize != null ? `Hand size ${Math.round(Face.handSize * 1000)}${s.gasCal ? ' · gas ' + Math.round(Face.gasFrom(Face.handSize) * 100) + '%' : ''}` : '';
      if (wheel) wheel.style.transform = `rotate(${v * 90}deg)`;
      drawHands();
    };

    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const capture = async (text, my, getter = () => Face.raw) => {
      for (let n = 3; n > 0; n--) {
        if (my !== token) throw new Error('cancelled');
        step.innerHTML = `${text}<b>${n}</b>`;
        await wait(700);
      }
      samples = []; collecting = getter;
      step.innerHTML = `${text}<b>hold…</b>`;
      await wait(600);
      collecting = null;
      if (my !== token) throw new Error('cancelled');
      if (samples.length < 3) {
        step.textContent = hands ? 'Couldn\'t see both hands. Move back a little, into the light, and try again.'
                                 : 'Couldn\'t see your face. Move into the light and try again.';
        throw new Error('nosample');
      }
      samples.sort((a, b) => a - b);
      return samples[samples.length >> 1]; // median
    };

    const run = async () => {
      const my = ++token;
      try {
        await Face.ready();
        let prompts;
        if (hands) {
          prompts = ['Hold both hands up level, like gripping the top of a wheel.',
                     'Turn your wheel <u>left</u> as far as is comfortable.',
                     'Turn your wheel <u>right</u> as far as is comfortable.'];
        } else {
          const word = s.faceMode === 'turn' ? 'Turn' : 'Tilt';
          prompts = ['Look at the screen with your head straight.',
                     `${word} your head to the <u>left</u> as far as is comfortable.`,
                     `${word} your head to the <u>right</u> as far as is comfortable.`];
        }
        let rest = null;
        if (hf) prompts[0] = 'Hold both hands up level at a relaxed distance, like gripping a wheel.';
        const total = hf ? 4 : 3;
        prompts = prompts.map((t, i) => `<i>Step ${i + 1} of ${total}</i> ` + t);
        // In hands-free, the resting hand size (= no gas) is measured during the level step.
        const sizes = [];
        const centre = await capture(prompts[0], my, () => { if (Face.handSize != null) sizes.push(Face.handSize); return Face.raw; });
        if (hf && sizes.length) { sizes.sort((a, b) => a - b); rest = sizes[sizes.length >> 1]; }
        const left = await capture(prompts[1], my);
        const right = await capture(prompts[2], my);
        if (Math.abs(left - centre) < 1e-3 || Math.abs(right - centre) < 1e-3 || Math.sign(left - centre) === Math.sign(right - centre)) {
          step.textContent = 'Left and right looked the same. Tap Recalibrate and turn a bit further.';
          return;
        }
        s[Face.calKey()] = { centre, left, right };
        Controls.save();
        if (hf) {
          const full = await capture('<i>Step 4 of 4</i> Keep the wheel level and push both hands toward the phone, like pressing the gas. That is <u>full gas</u>.', my, () => Face.handSize);
          const grow = rest ? (full - rest) / rest : 0;
          if (grow < 0.08) {
            step.textContent = `Steering is set, but your hands only looked ${Math.round(grow * 100)}% bigger. Tap Recalibrate and push them a bit closer to the phone (about a hand's length).`;
            return;
          }
          s.gasCal = { rest, full };
          Controls.save();
        }
        step.textContent = hf ? 'Done. Steer with your hands, push toward the camera for gas, open your mouth to brake, nod up or down to change gear.'
                         : hands ? 'Done. The wheel should follow your hands. Tap Done to drive.'
                                 : 'Done. The bar should follow your head. Tap Done to drive.';
      } catch (e) {
        if (e.message !== 'cancelled' && e.message !== 'nosample') step.textContent = 'Tracking failed to load: ' + e.message;
      }
    };

    modeBtns.forEach((b) => b.addEventListener('click', () => {
      s.faceMode = b.dataset.mode; Controls.save(); markMode(); run();
    }));
    root.querySelector('#fc-redo').addEventListener('click', run);
    root.querySelector('#fc-done').addEventListener('click', () => {
      token++;
      Face.onSample = null;
      Face.attachVideo(document.getElementById('cam-park'), 'parked-video');
      root.classList.add('hidden');
      root.innerHTML = '';
      Controls.overlayResume();
      if (onDone) onDone();
    });
    Face.start();
    if (Face.calOk()) {
      Face.ready().then(() => { step.textContent = `Already calibrated. The ${hands ? 'wheel' : 'bar'} should follow your ${hands ? 'hands' : 'head'}. Tap Recalibrate to redo it.`; });
    } else run();
  },
};
window.FaceCal = FaceCal;

// ---------------------------------------------------------------------------------------------
// Schemes
// ---------------------------------------------------------------------------------------------
function cameraScheme(def) {
  return Object.assign({
    analog: true,
    denied: 'Camera access was not allowed. Allow the camera for this site and try again.',
    async prepare() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
      return Face.startCamera();
    },
    attach(layer, ctl) {
      Face.source = def.source;
      Face.pitchBase = null;
      const s = Face.settings();
      const preview = el('div', 'face-preview' + (s.facePreview ? '' : ' hidden'), null, layer);
      const lost = el('div', 'face-lost hidden', def.lostText, layer);
      holdButton(layer, 'small centre-btn', 'CALIBRATE', (d) => { if (d) openCal(); });
      const gearTag = el('div', 'gear-tag', 'LOW', layer);
      const wheel = def.wheel ? el('div', 'hud-wheel', null, layer) : null;
      if (wheel) wheel.innerHTML = WHEEL_SVG;
      let flashT = 0;
      Face.onShift = (high, how) => {
        gearTag.textContent = how === 'nod' ? (high ? '⬆ HIGH' : '⬇ LOW') : (high ? '👍 HIGH' : '👎 LOW');
        gearTag.classList.add('flash');
        flashT = performance.now();
      };
      if (s.faceGestureGears || def.source !== 'face') Face.loadGestures();
      const hf = def.source === 'handsfree';
      if (!hf || s.hfPedals) pedals(layer, ctl, { cls: 'split' });
      let gasMeter = null, gasFill = null, brakeTag = null;
      if (hf) {
        gasMeter = el('div', 'hf-gas', null, layer);
        gasFill = el('div', 'hf-gas-fill', null, gasMeter);
        el('div', 'hf-gas-label', 'GAS', gasMeter);
        brakeTag = el('div', 'hf-brake hidden', 'BRAKE', layer);
      }

      const showPreview = () => { if (Face.video && s.facePreview) Face.attachVideo(preview, 'face-video'); };
      const openCal = this._openCal = () => FaceCal.open(() => { showPreview(); Face.start(); });

      this._tick = () => {
        if (Controls.active !== this) return;
        requestAnimationFrame(this._tick);
        const target = Face.seen ? Face.steerFrom(Face.raw) : 0;
        const k = Math.min(0.95, def.source !== 'face' ? s.handSmooth : s.faceSmooth);
        Face.smooth = Face.smooth * k + target * (1 - k);
        ctl.state.steer = Face.smooth;
        const gestureBrake = hf ? (Face.faceSeen && Face.mouth > s.hfMouth) || (s.handPalmBrake && Face.palms)
          : def.source === 'hands' ? s.handPalmBrake && Face.palms
          : s.faceMouthBrake && Face.seen && Face.mouth > 0.08;
        ctl.state.brake = ctl.pedalBrake || gestureBrake ? 1 : 0;
        if (hf) {
          const gas = gestureBrake ? 0 : Face.gasFrom(Face.handSize);
          ctl.state.accel = Math.max(gas, ctl.pedalGas ? 1 : 0);
          gasFill.style.height = Math.round(gas * 100) + '%';
          brakeTag.classList.toggle('hidden', !gestureBrake);
        }
        if (wheel) {
          wheel.style.transform = `translateX(-50%) rotate(${Face.smooth * 90}deg)`;
          wheel.classList.toggle('braking', !!gestureBrake);
        }
        lost.classList.toggle('hidden', Face.seen || !Face.calOk());
        if (performance.now() - flashT > 900) {
          gearTag.classList.remove('flash');
          if (window.CB && CB._cannonball_get_gear) gearTag.textContent = CB._cannonball_get_gear() ? 'HIGH' : 'LOW';
        }
      };
      requestAnimationFrame(this._tick);

      if (!Face.calOk()) openCal();
      else { showPreview(); Face.ready().then(() => Face.start()); }
    },
    camera: true,
    // Keep the camera running when switching straight to another camera scheme.
    detach(next) {
      Face.onSample = null; Face.onShift = null;
      if (next && next.camera) { Face.attachVideo(document.getElementById('cam-park'), 'parked-video'); return; }
      Face.stopCamera();
    },
  }, def.scheme);
}

Controls.register(cameraScheme({
  source: 'face', lostText: 'Face lost: look at the screen',
  scheme: {
    id: 'face', name: 'Face tracking',
    options(p) {
      const b = el('button', 'secondary', 'Calibrate face steering', p);
      b.addEventListener('click', () => { toggleSettings(false, true); if (this._openCal) this._openCal(); });
      slider(p, 'Dead zone', 'faceDead', 0, 0.3, 0.01, (v) => Math.round(v * 100) + '%');
      slider(p, 'Smoothing', 'faceSmooth', 0, 0.9, 0.05, (v) => Math.round(v * 100) + '%');
      checkbox(p, 'Open mouth to brake', 'faceMouthBrake');
      checkbox(p, 'Show camera preview', 'facePreview');
      checkbox(p, 'Thumbs up / down to change gear', 'faceGestureGears');
    },
  },
}));

Controls.register(cameraScheme({
  source: 'hands', wheel: true, lostText: 'Show both hands to the camera',
  scheme: {
    id: 'hands', name: 'Hand wheel',
    options(p) {
      const b = el('button', 'secondary', 'Calibrate hand wheel', p);
      b.addEventListener('click', () => { toggleSettings(false, true); if (this._openCal) this._openCal(); });
      slider(p, 'Dead zone', 'handDead', 0, 0.3, 0.01, (v) => Math.round(v * 100) + '%');
      slider(p, 'Smoothing', 'handSmooth', 0, 0.9, 0.05, (v) => Math.round(v * 100) + '%');
      checkbox(p, 'Both palms open to brake', 'handPalmBrake');
      checkbox(p, 'Show camera preview', 'facePreview');
      checkbox(p, 'Thumbs up / down to change gear', 'faceGestureGears');
      el('small', null, 'Tip: turn on Auto accelerate, since both hands are on the wheel.', p);
    },
  },
}));

Controls.register(cameraScheme({
  source: 'handsfree', wheel: true, lostText: 'Show both hands to the camera',
  scheme: {
    id: 'handsfree', name: 'Hands-free',
    options(p) {
      const b = el('button', 'secondary', 'Calibrate hands-free', p);
      b.addEventListener('click', () => { toggleSettings(false, true); if (this._openCal) this._openCal(); });
      slider(p, 'Steering dead zone', 'handDead', 0, 0.3, 0.01, (v) => Math.round(v * 100) + '%');
      slider(p, 'Steering smoothing', 'handSmooth', 0, 0.9, 0.05, (v) => Math.round(v * 100) + '%');
      slider(p, 'Gas dead zone', 'hfGasDead', 0, 0.4, 0.01, (v) => Math.round(v * 100) + '%');
      slider(p, 'Brake: mouth opening', 'hfMouth', 0.04, 0.2, 0.005, (v) => (v < 0.07 ? 'small ' : v > 0.12 ? 'wide ' : '') + Math.round(v * 100));
      slider(p, 'Gear: nod size', 'hfNod', 0.02, 0.12, 0.005, (v) => (v < 0.04 ? 'small ' : v > 0.08 ? 'big ' : '') + Math.round(v * 100));
      checkbox(p, 'Nod up / down to change gear', 'hfNodGears');
      checkbox(p, 'Both palms open also brakes', 'handPalmBrake');
      checkbox(p, 'Also show touch pedals', 'hfPedals');
      checkbox(p, 'Show camera preview', 'facePreview');
      el('small', null, 'Steer with your hands, push them toward the camera for gas, open your mouth to brake, nod up for HIGH and down for LOW.', p);
    },
  },
}));
