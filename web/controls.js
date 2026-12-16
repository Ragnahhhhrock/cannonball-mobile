// Cannonball Mobile - control schemes.
//
// Each scheme draws its own on-screen parts and writes to Controls.state:
//   steer: -1 (full left) .. 1 (full right), accel: 0..1, brake: 0..1
// and presses buttons with Controls.tap()/Controls.hold().
// The active scheme is pushed into the engine once per animation frame.
// New schemes register with Controls.register({ id, name, needs, attach(layer, ctl), detach() }).
'use strict';

const BTN = { UP: 2, DOWN: 3, ACCEL: 4, GEAR: 6, START: 8, COIN: 9, VIEW: 10, MENU: 14 };
const STATE_MENU = 2, STATE_GAME = 4;
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

const Controls = {
  schemes: {},
  order: [],
  active: null,
  state: { steer: 0, accel: 0, brake: 0 },
  settings: Object.assign({
    scheme: isTouch ? 'touch-drag' : 'keyboard',
    dragWidth: 0.22,     // touch drag: fraction of screen width for full lock
    tiltAngle: 28,       // tilt: degrees of rotation for full lock
    tiltDead: 2,         // tilt: dead zone in degrees
    invert: false,       // flip steering direction
    autoAccel: false,    // hold the throttle down unless braking
  }, JSON.parse(localStorage.getItem('cb.controls') || '{}')),

  save() { localStorage.setItem('cb.controls', JSON.stringify(this.settings)); },

  register(s) { this.schemes[s.id] = s; this.order.push(s.id); },

  // Press a button briefly (for gear, start, menu items)
  tap(btn, ms = 90) {
    this.hold(btn, true);
    setTimeout(() => this.hold(btn, false), ms);
  },
  // ---- Pause ----
  isPaused() { return !!(window.CB && CB._cannonball_get_paused && CB._cannonball_get_paused()); },
  setPaused(p) { if (window.CB && CB._cannonball_set_paused) CB._cannonball_set_paused(p ? 1 : 0); },
  // Pause while an overlay (settings, calibration) is open; resume afterwards only if we paused it.
  overlayPause() { this._autoPaused = !this.isPaused(); if (this._autoPaused) this.setPaused(true); },
  overlayResume() { if (this._autoPaused) this.setPaused(false); this._autoPaused = false; },

  hold(btn, down) { if (window.CB && CB._cannonball_set_button) CB._cannonball_set_button(btn, down ? 1 : 0); },

  async use(id) {
    if (!this.schemes[id]) id = this.order[0];
    const s = this.schemes[id];
    if (s.prepare) {
      const ok = await s.prepare(this);   // e.g. ask for motion or camera permission
      if (!ok) return false;
    }
    if (this.active && this.active.detach) this.active.detach(s);
    this.layer.innerHTML = '';
    this.layer.className = 'scheme-' + id;
    this.state.steer = this.state.accel = this.state.brake = 0;
    this.active = s;
    this.settings.scheme = id;
    this.save();
    if (s.attach) s.attach(this.layer, this);
    renderSettings();
    return true;
  },

  init() {
    this.layer = document.getElementById('controls');
    buildCommon();
    this.use(this.settings.scheme).then((ok) => { if (!ok) this.use(isTouch ? 'touch-drag' : 'keyboard'); });
    const loop = () => {
      requestAnimationFrame(loop);
      if (!window.CB || !CB._cannonball_get_state) return;
      const gs = CB._cannonball_get_state();
      document.body.dataset.gs = gs === STATE_MENU ? 'menu' : gs === STATE_GAME ? 'game' : 'other';
      const settingsOpen = !document.getElementById('settings').classList.contains('hidden') ||
                           !document.getElementById('face-cal').classList.contains('hidden');
      document.getElementById('pause').classList.toggle('hidden', !this.isPaused() || settingsOpen);
      const s = this.state, analog = this.active && this.active.analog;
      let steer = s.steer * (this.settings.invert ? -1 : 1);
      let accel = s.accel;
      if (this.settings.autoAccel && s.brake < 0.1) accel = 1;
      // In the front-end menu, analog input would scroll the menu, so send neutral values.
      if (gs !== STATE_GAME) { steer = 0; accel = 0; }
      CB._cannonball_set_analog(analog ? 1 : 0, Math.round(steer * 1000), Math.round(accel * 1000), Math.round(s.brake * 1000));
    };
    requestAnimationFrame(loop);
  },
};
window.Controls = Controls;

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------
function el(tag, cls, text, parent) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

// A button that reports press/release from any finger.
function holdButton(parent, cls, label, onChange) {
  const b = el('div', 'cbtn ' + cls, label, parent);
  const ids = new Set();
  const update = () => { b.classList.toggle('down', ids.size > 0); onChange(ids.size > 0); };
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch (_) {} ids.add(e.pointerId); update(); });
  const up = (e) => { if (ids.delete(e.pointerId)) update(); };
  b.addEventListener('pointerup', up);
  b.addEventListener('pointercancel', up);
  b.addEventListener('lostpointercapture', up);
  return b;
}

function pedals(layer, ctl, opts = {}) {
  const wrap = el('div', 'pedals ' + (opts.cls || ''), null, layer);
  holdButton(wrap, 'brake', 'BRAKE', (d) => { ctl.pedalBrake = d; ctl.state.brake = d ? 1 : 0; });
  holdButton(wrap, 'gas', 'GAS', (d) => { ctl.pedalGas = d; ctl.state.accel = d ? 1 : 0; });
  holdButton(wrap, 'gear', 'GEAR', (d) => { if (d) ctl.tap(BTN.GEAR); });
  return wrap;
}

// ---------------------------------------------------------------------------------------------
// Buttons shown with every scheme: settings, start, and menu navigation
// ---------------------------------------------------------------------------------------------
function buildCommon() {
  const top = document.getElementById('topbar');
  const left = el('div', 'top-group', null, top);
  holdButton(left, 'small', '⚙', (d) => { if (d) toggleSettings(true); });
  holdButton(left, 'small pause-btn', '❚❚', (d) => { if (d) Controls.setPaused(!Controls.isPaused()); });
  holdButton(top, 'small start', 'START', (d) => Controls.hold(BTN.START, d));

  const nav = document.getElementById('menunav');
  holdButton(nav, 'nav', '▲', (d) => Controls.hold(BTN.UP, d));
  holdButton(nav, 'nav', '▼', (d) => Controls.hold(BTN.DOWN, d));
  holdButton(nav, 'nav ok', 'SELECT', (d) => Controls.hold(BTN.START, d));

  document.getElementById('settings-close').addEventListener('click', () => toggleSettings(false));
  const toMenu = () => { Controls._autoPaused = false; Controls.setPaused(false); Controls.tap(BTN.MENU, 150); };
  document.getElementById('settings-menu').addEventListener('click', () => { toggleSettings(false); toMenu(); });

  // Pause screen
  document.getElementById('pause-resume').addEventListener('click', () => Controls.setPaused(false));
  document.getElementById('pause-controls').addEventListener('click', () => { Controls._autoPaused = false; toggleSettings(true, true); });
  document.getElementById('pause-menu').addEventListener('click', toMenu);
  // Keyboard: P or Esc toggles pause
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'p' || e.key === 'P' || e.key === 'Escape') && !e.repeat) Controls.setPaused(!Controls.isPaused());
  });
}

function toggleSettings(on, keepPause) {
  const box = document.getElementById('settings');
  const wasOpen = !box.classList.contains('hidden');
  box.classList.toggle('hidden', !on);
  if (on && !wasOpen && !keepPause) Controls.overlayPause();
  if (!on && wasOpen) Controls.overlayResume();
  if (on) renderSettings();
}

function slider(parent, label, key, min, max, step, fmt) {
  const row = el('label', 'row', null, parent);
  el('span', null, label, row);
  const v = el('b', null, fmt(Controls.settings[key]), row);
  const inp = el('input', null, null, row);
  Object.assign(inp, { type: 'range', min, max, step, value: Controls.settings[key] });
  inp.addEventListener('input', () => { Controls.settings[key] = parseFloat(inp.value); v.textContent = fmt(Controls.settings[key]); Controls.save(); });
}

function checkbox(parent, label, key) {
  const row = el('label', 'row', null, parent);
  el('span', null, label, row);
  const inp = el('input', null, null, row);
  inp.type = 'checkbox';
  inp.checked = !!Controls.settings[key];
  inp.addEventListener('change', () => { Controls.settings[key] = inp.checked; Controls.save(); });
}

function renderSettings() {
  const list = document.getElementById('scheme-list');
  const opts = document.getElementById('scheme-options');
  if (!list) return;
  list.innerHTML = '';
  for (const id of Controls.order) {
    const s = Controls.schemes[id];
    const b = el('button', 'scheme' + (Controls.active === s ? ' on' : ''), s.name, list);
    b.addEventListener('click', async () => {
      const ok = await Controls.use(id);
      if (!ok) document.getElementById('settings-msg').textContent = s.denied || 'That control scheme could not start.';
      else document.getElementById('settings-msg').textContent = '';
    });
  }
  opts.innerHTML = '';
  const s = Controls.active;
  if (s && s.options) s.options(opts);
  checkbox(opts, 'Auto accelerate', 'autoAccel');
  checkbox(opts, 'Invert steering', 'invert');
}

// ---------------------------------------------------------------------------------------------
// Scheme: keyboard / gamepad only (desktop)
// ---------------------------------------------------------------------------------------------
Controls.register({
  id: 'keyboard', name: 'Keyboard / gamepad', analog: false,
  attach(layer) { el('div', 'hint', 'Arrows steer · Z gas · X brake · Space gear', layer); },
});

// ---------------------------------------------------------------------------------------------
// Scheme: touch drag. Put a thumb anywhere on the left half and slide it left or right.
// ---------------------------------------------------------------------------------------------
Controls.register({
  id: 'touch-drag', name: 'Touch: thumb drag', analog: true,
  attach(layer, ctl) {
    const zone = el('div', 'steer-zone', null, layer);
    const knob = el('div', 'knob', null, zone);
    el('div', 'zone-hint', 'slide to steer', zone);
    let id = null, x0 = 0;
    zone.addEventListener('pointerdown', (e) => {
      if (id !== null) return;
      e.preventDefault();
      id = e.pointerId; x0 = e.clientX;
      try { zone.setPointerCapture(id); } catch (_) {}
      knob.style.left = x0 - zone.getBoundingClientRect().left + 'px';
      knob.style.top = e.clientY - zone.getBoundingClientRect().top + 'px';
      zone.classList.add('active');
    });
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      const range = window.innerWidth * ctl.settings.dragWidth;
      const v = Math.max(-1, Math.min(1, (e.clientX - x0) / range));
      ctl.state.steer = v;
      knob.style.transform = `translate(calc(-50% + ${v * 40}px), -50%)`;
    });
    const end = (e) => {
      if (e.pointerId !== id) return;
      id = null; ctl.state.steer = 0;
      knob.style.transform = 'translate(-50%, -50%)';
      zone.classList.remove('active');
    };
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);
    pedals(layer, ctl);
  },
  options(p) { slider(p, 'Drag for full lock', 'dragWidth', 0.08, 0.4, 0.01, (v) => Math.round(v * 100) + '% of screen'); },
});

// ---------------------------------------------------------------------------------------------
// Scheme: tilt. Hold the phone like a steering wheel and rotate it.
// Uses the gravity direction in the plane of the screen, relative to a calibrated centre, so it
// works whichever way round the phone is held and however far it is tipped back.
// ---------------------------------------------------------------------------------------------
const Tilt = {
  g: null, g0: null, handler: null,
  angle() {
    if (!this.g || !this.g0) return 0;
    const [x, y] = this.g, [x0, y0] = this.g0;
    // signed angle from g0 to g (radians -> degrees). Negating both vectors gives the same result,
    // so the iOS/Android sign difference in accelerationIncludingGravity doesn't matter.
    return Math.atan2(x0 * y - y0 * x, x0 * x + y0 * y) * 180 / Math.PI;
  },
};

Controls.register({
  id: 'tilt', name: 'Tilt to steer', analog: true,
  denied: 'Motion access was not allowed. On iPhone it needs the page on https and a tap on Allow.',
  async prepare() {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      try { return (await DeviceMotionEvent.requestPermission()) === 'granted'; } catch (e) { return false; }
    }
    return typeof DeviceMotionEvent !== 'undefined';
  },
  attach(layer, ctl) {
    Tilt.g = Tilt.g0 = null;
    Tilt.handler = (e) => {
      const a = e.accelerationIncludingGravity;
      if (!a || a.x === null) return;
      // light smoothing
      const g = [a.x, a.y];
      Tilt.g = Tilt.g ? [Tilt.g[0] * 0.6 + g[0] * 0.4, Tilt.g[1] * 0.6 + g[1] * 0.4] : g;
      if (!Tilt.g0) Tilt.g0 = Tilt.g.slice();
      let ang = -Tilt.angle();
      const dead = ctl.settings.tiltDead;
      ang = Math.abs(ang) < dead ? 0 : ang - Math.sign(ang) * dead;
      ctl.state.steer = Math.max(-1, Math.min(1, ang / ctl.settings.tiltAngle));
      bar.style.transform = `translateX(${ctl.state.steer * 50}%)`;
    };
    window.addEventListener('devicemotion', Tilt.handler);
    const meter = el('div', 'tilt-meter', null, layer);
    const bar = el('div', 'tilt-bar', null, meter);
    holdButton(layer, 'small centre-btn', 'CENTRE', (d) => { if (d && Tilt.g) Tilt.g0 = Tilt.g.slice(); });
    pedals(layer, ctl, { cls: 'split' });
  },
  detach() { window.removeEventListener('devicemotion', Tilt.handler); },
  options(p) {
    slider(p, 'Tilt for full lock', 'tiltAngle', 10, 60, 1, (v) => v + '°');
    slider(p, 'Dead zone', 'tiltDead', 0, 10, 0.5, (v) => v + '°');
  },
});
