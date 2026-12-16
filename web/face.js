// Cannonball Mobile - face tracking control scheme.
//
// Uses the front camera and MediaPipe Face Landmarker (served from ./mediapipe/).
// Steering comes from either head tilt (roll) or head turn (yaw), mapped through a
// three-point calibration (centre, full left, full right). Optional: open mouth to brake.
'use strict';

const Face = {
  video: null, stream: null, landmarker: null, loading: null,
  running: false, lastTime: -1, raw: null, mouth: 0, seen: false, lostAt: 0, smooth: 0,
  onSample: null, // calibration screen listens here

  settings() {
    const s = Controls.settings;
    s.faceMode ??= 'tilt';        // 'tilt' (roll) or 'turn' (yaw)
    s.faceDead ??= 0.08;          // dead zone as a fraction of full lock
    s.faceSmooth ??= 0.5;         // 0 = raw, higher = smoother but slower
    s.faceMouthBrake ??= false;
    s.facePreview ??= true;
    s.faceGestureGears ??= true;  // thumbs up = high gear, thumbs down = low gear
    return s;
  },
  calKey() { return 'faceCal_' + this.settings().faceMode; },
  cal() { return this.settings()[this.calKey()]; },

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
    const v = this.video = document.createElement('video');
    v.setAttribute('playsinline', ''); v.muted = true; v.autoplay = true;
    v.srcObject = this.stream;
    await v.play().catch(() => {});
    return true;
  },

  stopCamera() {
    this.running = false;
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.video) this.video.remove();
    this.video = null;
  },

  load() {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const { FilesetResolver, FaceLandmarker } = await import('./mediapipe/vision_bundle.mjs');
      const fileset = await FilesetResolver.forVisionTasks('./mediapipe/wasm');
      const opts = (delegate) => ({
        baseOptions: { modelAssetPath: './mediapipe/face_landmarker.task', delegate },
        runningMode: 'VIDEO', numFaces: 1,
      });
      try { this.landmarker = await FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
      catch (e) { console.warn('GPU delegate failed, using CPU', e); this.landmarker = await FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
    })();
    this.loading.catch(() => { this.loading = null; });
    return this.loading;
  },

  // Hand gesture recognizer, loaded only when gesture gear shifting is on.
  loadGestures() {
    if (this.gLoading) return this.gLoading;
    this.gLoading = (async () => {
      const { FilesetResolver, GestureRecognizer } = await import('./mediapipe/vision_bundle.mjs');
      const fileset = await FilesetResolver.forVisionTasks('./mediapipe/wasm');
      const opts = (delegate) => ({
        baseOptions: { modelAssetPath: './mediapipe/gesture_recognizer.task', delegate },
        runningMode: 'VIDEO', numHands: 1,
        minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      });
      try { this.gestures = await GestureRecognizer.createFromOptions(fileset, opts('GPU')); }
      catch (e) { console.warn('GPU delegate failed for gestures, using CPU', e); this.gestures = await GestureRecognizer.createFromOptions(fileset, opts('CPU')); }
    })();
    this.gLoading.catch((e) => { console.warn('gestures', e); this.gLoading = null; });
    return this.gLoading;
  },

  // Thumbs up / down shift gear once the same gesture is held for a few frames.
  gFrame: 0, gLast: null, gCount: 0, gFired: false, onShift: null,
  checkGesture(v) {
    if (!this.settings().faceGestureGears) return;
    if (!this.gestures) { this.loadGestures(); return; }
    if (++this.gFrame % 3) return; // ~10 checks a second is plenty and keeps the phone cool
    let res;
    try { res = this.gestures.recognizeForVideo(v, performance.now()); } catch (e) { return; }
    const g = res.gestures && res.gestures[0] && res.gestures[0][0];
    const name = g && g.score > 0.6 ? g.categoryName : 'None';
    if (name === this.gLast) this.gCount++; else { this.gLast = name; this.gCount = 1; this.gFired = false; }
    if (this.gFired || this.gCount < 3) return;
    if (name === 'Thumb_Up' || name === 'Thumb_Down') {
      const high = name === 'Thumb_Up';
      if (window.CB && CB._cannonball_set_gear) CB._cannonball_set_gear(high ? 1 : 0);
      this.gFired = true;
      if (this.onShift) this.onShift(high);
    }
  },

  // Raw steering signal from landmarks for the current mode.
  measure(lm) {
    const w = this.video.videoWidth || 320, h = this.video.videoHeight || 240;
    const P = (i) => ({ x: lm[i].x * w, y: lm[i].y * h });
    if (this.settings().faceMode === 'turn') {
      // nose tip position between the sides of the face: about -1..1
      const l = P(234), r = P(454), n = P(1);
      const mid = (l.x + r.x) / 2, half = Math.max(1, Math.abs(r.x - l.x) / 2);
      return (n.x - mid) / half;
    }
    // roll: angle of the line between the outer eye corners, in degrees
    const a = P(33), b = P(263);
    return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  },

  start() {
    this.running = true;
    if (this.looping) return;
    this.looping = true;
    const step = () => { if (!this.running) { this.looping = false; return; } requestAnimationFrame(step); this.loop(); };
    requestAnimationFrame(step);
  },

  loop() {
    const v = this.video;
    if (!v || !this.landmarker || v.readyState < 2 || v.currentTime === this.lastTime) return;
    this.lastTime = v.currentTime;
    let res;
    try { res = this.landmarker.detectForVideo(v, performance.now()); } catch (e) { return; }
    const lm = res.faceLandmarks && res.faceLandmarks[0];
    this.checkGesture(v);
    if (!lm) {
      if (this.seen) this.lostAt = performance.now();
      this.seen = false; this.raw = null;
      if (this.onSample) this.onSample(null);
      return;
    }
    this.seen = true;
    this.raw = this.measure(lm);
    const fh = Math.hypot(lm[10].x - lm[152].x, lm[10].y - lm[152].y) || 1;
    this.mouth = Math.hypot(lm[13].x - lm[14].x, lm[13].y - lm[14].y) / fh;
    if (this.onSample) this.onSample(this.raw);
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
    const d = this.settings().faceDead;
    return Math.abs(v) < d ? 0 : Math.sign(v) * (Math.abs(v) - d) / (1 - d);
  },
};
window.Face = Face;

// ---------------------------------------------------------------------------------------------
// Calibration screen
// ---------------------------------------------------------------------------------------------
const FaceCal = {
  open(onDone) {
    const s = Face.settings();
    const root = document.getElementById('face-cal');
    if (root.classList.contains('hidden')) Controls.overlayPause();
    root.classList.remove('hidden');
    root.innerHTML = `
      <div class="fc-cam"><div class="fc-frame"></div><div class="fc-face" id="fc-face">No face</div></div>
      <div class="fc-side">
        <h2>Face steering setup</h2>
        <div class="fc-modes">
          <button data-mode="tilt">Tilt head</button>
          <button data-mode="turn">Turn head</button>
        </div>
        <div class="fc-step" id="fc-step">Loading face tracking…</div>
        <div class="fc-meter"><div class="fc-bar" id="fc-bar"></div><div class="fc-mid"></div></div>
        <div class="fc-actions">
          <button id="fc-redo" class="secondary">Recalibrate</button>
          <button id="fc-done">Done</button>
        </div>
      </div>`;
    const camBox = root.querySelector('.fc-cam');
    camBox.prepend(Face.video);
    Face.video.className = 'fc-video';
    const step = root.querySelector('#fc-step'), bar = root.querySelector('#fc-bar'), faceTag = root.querySelector('#fc-face');
    const modeBtns = root.querySelectorAll('.fc-modes button');
    const markMode = () => modeBtns.forEach((b) => b.classList.toggle('on', b.dataset.mode === s.faceMode));
    markMode();

    let samples = [], collecting = false, token = 0;
    Face.onSample = (raw) => {
      faceTag.textContent = raw == null ? 'No face' : 'Face found';
      faceTag.classList.toggle('ok', raw != null);
      if (raw != null && collecting) samples.push(raw);
      const v = Face.steerFrom(raw);
      bar.style.transform = `translateX(${v * 50}%)`;
    };

    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const capture = async (text, my) => {
      for (let n = 3; n > 0; n--) {
        if (my !== token) throw new Error('cancelled');
        step.innerHTML = `${text}<b>${n}</b>`;
        await wait(700);
      }
      samples = []; collecting = true;
      step.innerHTML = `${text}<b>hold…</b>`;
      await wait(600);
      collecting = false;
      if (my !== token) throw new Error('cancelled');
      if (samples.length < 3) { step.textContent = 'Couldn\'t see your face. Move into the light and try again.'; throw new Error('noface'); }
      samples.sort((a, b) => a - b);
      return samples[samples.length >> 1]; // median
    };

    const run = async () => {
      const my = ++token;
      try {
        await Face.load();
        const word = s.faceMode === 'turn' ? 'Turn' : 'Tilt';
        const centre = await capture('Look at the screen with your head straight.', my);
        const left = await capture(`${word} your head to the <u>left</u> as far as is comfortable.`, my);
        const right = await capture(`${word} your head to the <u>right</u> as far as is comfortable.`, my);
        if (Math.abs(left - centre) < 1e-3 || Math.abs(right - centre) < 1e-3 || Math.sign(left - centre) === Math.sign(right - centre)) {
          step.textContent = 'Left and right looked the same. Tap Recalibrate and move a bit further.';
          return;
        }
        s[Face.calKey()] = { centre, left, right };
        Controls.save();
        step.textContent = 'Done. The bar should follow your head. Tap Done to drive.';
      } catch (e) {
        if (e.message !== 'cancelled' && e.message !== 'noface') step.textContent = 'Face tracking failed to load: ' + e.message;
      }
    };

    modeBtns.forEach((b) => b.addEventListener('click', () => {
      s.faceMode = b.dataset.mode; Controls.save(); markMode(); run();
    }));
    root.querySelector('#fc-redo').addEventListener('click', run);
    root.querySelector('#fc-done').addEventListener('click', () => {
      token++;
      Face.onSample = null;
      root.classList.add('hidden');
      root.innerHTML = '';
      Controls.overlayResume();
      if (onDone) onDone();
    });
    Face.start();
    if (Face.cal()) { Face.load().then(() => { step.textContent = 'Already calibrated. The bar should follow your head. Tap Recalibrate to redo it.'; }); }
    else run();
  },
};
window.FaceCal = FaceCal;

// ---------------------------------------------------------------------------------------------
// The scheme
// ---------------------------------------------------------------------------------------------
Controls.register({
  id: 'face', name: 'Face tracking', analog: true,
  denied: 'Camera access was not allowed. Allow the camera for this site and try again.',
  async prepare() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
    return Face.startCamera();
  },
  attach(layer, ctl) {
    const s = Face.settings();
    const preview = el('div', 'face-preview' + (s.facePreview ? '' : ' hidden'), null, layer);
    const lost = el('div', 'face-lost hidden', 'Face lost: look at the screen', layer);
    holdButton(layer, 'small centre-btn', 'CALIBRATE', (d) => { if (d) openCal(); });
    const gearTag = el('div', 'gear-tag', 'LOW', layer);
    let flashT = 0;
    Face.onShift = (high) => {
      gearTag.textContent = (high ? '👍 HIGH' : '👎 LOW');
      gearTag.classList.add('flash');
      flashT = performance.now();
    };
    if (s.faceGestureGears) Face.loadGestures();
    pedals(layer, ctl, { cls: 'split' });

    const showPreview = () => { if (Face.video && s.facePreview) { Face.video.className = 'face-video'; preview.appendChild(Face.video); } };
    const openCal = () => FaceCal.open(() => { showPreview(); Face.start(); });

    this._tick = () => {
      if (Controls.active !== this) return;
      requestAnimationFrame(this._tick);
      const target = Face.seen ? Face.steerFrom(Face.raw) : 0;
      const k = Math.min(0.95, Face.settings().faceSmooth);
      Face.smooth = Face.smooth * k + target * (1 - k);
      ctl.state.steer = Face.smooth;
      ctl.state.brake = ctl.pedalBrake || (Face.settings().faceMouthBrake && Face.seen && Face.mouth > 0.08) ? 1 : 0;
      lost.classList.toggle('hidden', Face.seen || !Face.cal());
      if (performance.now() - flashT > 900) {
        gearTag.classList.remove('flash');
        if (window.CB && CB._cannonball_get_gear) gearTag.textContent = CB._cannonball_get_gear() ? 'HIGH' : 'LOW';
      }
    };
    requestAnimationFrame(this._tick);

    if (!Face.cal()) openCal();
    else { showPreview(); Face.load().then(() => { Face.start(); }); }
  },
  detach() { Face.stopCamera(); Face.onSample = null; Face.onShift = null; },
  options(p) {
    const b = el('button', 'secondary', 'Calibrate face steering', p);
    b.addEventListener('click', () => { toggleSettings(false); if (this._openCal) this._openCal(); });
    slider(p, 'Dead zone', 'faceDead', 0, 0.3, 0.01, (v) => Math.round(v * 100) + '%');
    slider(p, 'Smoothing', 'faceSmooth', 0, 0.9, 0.05, (v) => Math.round(v * 100) + '%');
    checkbox(p, 'Open mouth to brake', 'faceMouthBrake');
    checkbox(p, 'Show camera preview', 'facePreview');
    checkbox(p, 'Thumbs up / down to change gear', 'faceGestureGears');
    const note = el('small', null, 'Hold a thumbs up for HIGH gear, thumbs down for LOW, in view of the camera.', p);
  },
});
