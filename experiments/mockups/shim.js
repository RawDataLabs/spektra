// mgraphics / Max JS shim for the browser mockup.
// Runs the unmodified device script (spektra.js) on an HTML canvas so the
// mockup shows exactly what the v8ui renderer draws.

const SR = 48000;
const RING = 65536;
const BUFFERS = {};
let THEME = {};

function css(r, g, b, a) {
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a === undefined ? 1 : a})`;
}

class MGraphicsShim {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.size = [canvas.clientWidth, canvas.clientHeight];
    this.relative_coords = 0;
    this.autofill = 0;
    this._font = 'Ableton Sans Medium';
    this._fs = 10;
    this._cur = [0, 0];
    this._pending = false;
    this.onpaint = null;
  }
  init() {}
  redraw() {
    if (this._pending) return;
    this._pending = true;
    requestAnimationFrame(() => { this._pending = false; this.onpaint && this.onpaint(); });
  }
  begin() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    }
    this.size = [w, h];
    const c = this.ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.beginPath();
    c.setLineDash([]);
  }
  // colour / source
  set_source_rgba(r, g, b, a) {
    if (Array.isArray(r)) [r, g, b, a] = r;
    this.ctx.fillStyle = this.ctx.strokeStyle = css(r, g, b, a);
  }
  set_source_rgb(r, g, b) { this.set_source_rgba(r, g, b, 1); }
  pattern_create_linear(x1, y1, x2, y2) {
    const grad = this.ctx.createLinearGradient(x1, y1, x2, y2);
    return { _g: grad, add_color_stop_rgba: (o, r, g, b, a) => grad.addColorStop(Math.min(1, Math.max(0, o)), css(r, g, b, a)) };
  }
  pattern_create_radial(x1, y1, r1, x2, y2, r2) {
    const grad = this.ctx.createRadialGradient(x1, y1, r1, x2, y2, r2);
    return { _g: grad, add_color_stop_rgba: (o, r, g, b, a) => grad.addColorStop(o, css(r, g, b, a)) };
  }
  set_source(p) { this.ctx.fillStyle = this.ctx.strokeStyle = p._g; }
  // paths
  new_path() { this.ctx.beginPath(); }
  move_to(x, y) { this.ctx.moveTo(x, y); this._cur = [x, y]; }
  line_to(x, y) { this.ctx.lineTo(x, y); this._cur = [x, y]; }
  curve_to(a, b, c, d, e, f) { this.ctx.bezierCurveTo(a, b, c, d, e, f); this._cur = [e, f]; }
  close_path() { this.ctx.closePath(); }
  rectangle(x, y, w, h) { this.ctx.rect(x, y, w, h); }
  rectangle_rounded(x, y, w, h, ow, oh) { this.ctx.roundRect(x, y, w, h, Math.min(ow, oh) / 2); }
  arc(x, y, r, a1, a2) { this.ctx.arc(x, y, r, a1, a2); }
  arc_negative(x, y, r, a1, a2) { this.ctx.arc(x, y, Math.max(0, r), a1, a2, true); }
  ellipse(x, y, w, h) { this.ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); }
  fill() { this.ctx.fill(); this.ctx.beginPath(); }
  fill_preserve() { this.ctx.fill(); }
  stroke() { this.ctx.stroke(); this.ctx.beginPath(); }
  stroke_preserve() { this.ctx.stroke(); }
  set_line_width(w) { this.ctx.lineWidth = w; }
  set_dash(d) { this.ctx.setLineDash(d || []); }
  set_line_cap(c) { this.ctx.lineCap = c; }
  set_line_join(j) { this.ctx.lineJoin = j; }
  save() { this.ctx.save(); }
  restore() { this.ctx.restore(); }
  translate(x, y) { this.ctx.translate(x, y); }
  scale(x, y) { this.ctx.scale(x, y); }
  // text
  _applyFont() {
    const weight = /Bold/.test(this._font) ? 700 : (/Medium/.test(this._font) ? 500 : 400);
    this.ctx.font = `${weight} ${this._fs}px "Ableton Sans", "Ableton Sans Medium", -apple-system, "Helvetica Neue", Arial, sans-serif`;
  }
  select_font_face(name) { this._font = name; this._applyFont(); }
  set_font_size(s) { this._fs = s; this._applyFont(); }
  show_text(s) { this.ctx.fillText(s, this._cur[0], this._cur[1]); }
  text_measure(s) { return [this.ctx.measureText(s).width, this._fs * 1.2]; }
}

class TaskShim {
  constructor(fn, obj) { this.fn = fn; this.obj = obj; this.interval = 33; this._id = null; }
  repeat() { this.cancel(); this._id = setInterval(() => this.fn.call(this.obj), this.interval); }
  cancel() { if (this._id) clearInterval(this._id); this._id = null; }
}

class BufferShim {
  constructor(name) { this.b = BUFFERS[name]; if (!this.b) throw new Error('no buffer ' + name); }
  framecount() { return this.b.frames; }
  channelcount() { return this.b.ch.length; }
  peek(ch, frame, count) { return this.b.ch[ch - 1].subarray(frame, frame + count); }
  send() {}
}

const maxShim = { getcolor: (name) => THEME[name] || [0, 0, 0, 1] };

const SPEKTRA_EXPORTS = ['paint', 'onidle', 'onidleout', 'onclick', 'ondrag', 'ring', 'meta', 'sr', 'fft', 'avg',
  'smooth', 'slope', 'chan', 'range', 'freeze', 'resetpeak', 'bigview', 'latency', 'lat', 'notifydeleted', 'skin', 'calm', 'stats', 'active'];

// Instantiate a device script on a canvas — the equivalent of one v8ui box.
// exportsList: script functions to expose; globals: extra names injected (e.g. groupSource).
function createV8ui(canvas, src, onOutlet, exportsList = SPEKTRA_EXPORTS, globals = {}) {
  const mg = new MGraphicsShim(canvas);
  const host = { patcher: { wind: null }, box: { rect: [0, 0, canvas.clientWidth, canvas.clientHeight] } };
  const gNames = Object.keys(globals);
  const factory = new Function('mgraphics', 'Task', 'Buffer', 'max', 'post', 'outlet', 'module', ...gNames,
    src + '\n;return {' + exportsList.map((n) => `${n}: typeof ${n} === "undefined" ? undefined : ${n}`).join(',') + '};');
  const api = factory.call(host, mg, TaskShim, BufferShim, maxShim, (...a) => console.log(...a),
    (i, ...a) => onOutlet && onOutlet(a.flat()), undefined, ...gNames.map((n) => globals[n]));
  mg.onpaint = () => { mg.begin(); api.paint(); };
  api.paintNow = () => { mg.begin(); api.paint(); };   // tests / timing: one synchronous paint
  const pos = (ev) => { const r = canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  // Max's modifier list: x, y, button, cmd, shift, capslock, option, ctrl (Spektra XenoPineal uses option and ctrl)
  const mods = (e) => [e.metaKey ? 1 : 0, e.shiftKey ? 1 : 0, 0, e.altKey ? 1 : 0, e.ctrlKey ? 1 : 0];
  let down = false;
  canvas.addEventListener('mousemove', (ev) => { if (!down) api.onidle && api.onidle(...pos(ev), 0, ...mods(ev)); });
  canvas.addEventListener('mouseleave', () => api.onidleout && api.onidleout());
  canvas.addEventListener('dblclick', (ev) => api.ondblclick && api.ondblclick(...pos(ev), 1, ...mods(ev)));
  canvas.addEventListener('mousedown', (ev) => {
    down = true; api.onclick && api.onclick(...pos(ev), 1, ...mods(ev));
    const mv = (e) => api.ondrag && api.ondrag(...pos(e), 1, ...mods(e));
    const up = (e) => { down = false; api.ondrag && api.ondrag(...pos(e), 0, ...mods(e)); removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });
  return api;
}

// ---------------------------------------------------------------- fake audio
// Simulates plugin~ → gen~ counter → poke~ into ---spektra_ring / ---spektra_meta.
function createFakeAudio() {
  const ring = { frames: RING, ch: [new Float32Array(RING), new Float32Array(RING)] };
  const meta = { frames: 64, ch: [new Float32Array(64)] };
  BUFFERS['---spektra_ring'] = ring;
  BUFFERS['---spektra_meta'] = meta;
  let idx = 0, t = 0, last = performance.now();
  const s = { pinkL: [0, 0, 0, 0, 0, 0, 0], pinkR: [0, 0, 0, 0, 0, 0, 0], hhPrev: 0, hhPrev2: 0, bassPh: 0, kickPh: 0, padPh: new Float64Array(16) };
  const bassNotes = [55, 55, 65.41, 55, 43.65, 43.65, 49, 49];
  const pad = [220, 277.18, 329.63, 440];
  function pink(st) {
    const w = Math.random() * 2 - 1;
    st[0] = 0.99886 * st[0] + w * 0.0555179; st[1] = 0.99332 * st[1] + w * 0.0750759;
    st[2] = 0.96900 * st[2] + w * 0.1538520; st[3] = 0.86650 * st[3] + w * 0.3104856;
    st[4] = 0.55000 * st[4] + w * 0.5329522; st[5] = -0.7616 * st[5] - w * 0.0168980;
    const o = st[0] + st[1] + st[2] + st[3] + st[4] + st[5] + st[6] + w * 0.5362; st[6] = w * 0.115926;
    return o * 0.11;
  }
  function sample() {
    const beat = 0.5, tb = t % beat, bar = t % (beat * 4), beatIdx = Math.floor(bar / beat);
    // kick: pitch-swept sine, ~55 Hz body
    const kf = 55 + 95 * Math.exp(-tb / 0.03);
    s.kickPh += 2 * Math.PI * kf / SR;
    const kick = Math.sin(s.kickPh) * Math.exp(-tb / 0.22) * 0.55;
    // bass: eighth notes, band-limited saw
    const e8 = t % 0.25, note = bassNotes[Math.floor(t / 0.25) % bassNotes.length];
    s.bassPh += 2 * Math.PI * note / SR;
    let bass = 0; for (let h = 1; h <= 8; h++) bass += Math.sin(s.bassPh * h) / (h * h * 0.6 + 0.4);
    bass *= 0.16 * Math.exp(-e8 / 0.18) * (0.6 + 0.4 * Math.min(1, e8 / 0.004));
    // pad: harmonics, slightly detuned L/R → side content
    let padL = 0, padR = 0;
    for (let i = 0; i < pad.length; i++) {
      s.padPh[i] += 2 * Math.PI * pad[i] / SR; s.padPh[i + 4] += 2 * Math.PI * pad[i] * 1.004 / SR;
      for (let h = 1; h <= 4; h++) { padL += Math.sin(s.padPh[i] * h) / (h * 2.2); padR += Math.sin(s.padPh[i + 4] * h) / (h * 2.2); }
    }
    const padEnv = 0.022 * (0.75 + 0.25 * Math.sin(2 * Math.PI * t * 0.25));
    padL *= padEnv; padR *= padEnv;
    // snare on 2 & 4
    let snare = 0;
    if (beatIdx === 1 || beatIdx === 3) { const n = Math.random() * 2 - 1; snare = (n * 0.22 + Math.sin(2 * Math.PI * 185 * tb) * 0.18) * Math.exp(-tb / 0.07); }
    // hats on 16ths, high-passed noise, panned right
    const t16 = t % 0.125, n = Math.random() * 2 - 1;
    const hp = n - s.hhPrev; const hp2 = hp - s.hhPrev2; s.hhPrev = n; s.hhPrev2 = hp;
    const hat = hp2 * 0.09 * Math.exp(-t16 / (Math.floor(t / 0.125) % 2 ? 0.015 : 0.03));
    // decorrelated pink noise floor
    const nl = pink(s.pinkL) * 0.012, nr = pink(s.pinkR) * 0.012;
    const mono = kick + bass + snare;
    return [(mono + padL + hat * 0.7 + nl) * 0.55, (mono + padR + hat * 1.0 + nr) * 0.55];
  }
  function pump() {
    const now = performance.now();
    let n = Math.min(Math.round((now - last) / 1000 * SR), SR / 2);
    last = now;
    while (n-- > 0) {
      const [l, r] = sample();
      ring.ch[0][idx] = l; ring.ch[1][idx] = r;
      meta.ch[0][0] = idx;
      idx = (idx + 1) % RING; t += 1 / SR;
    }
  }
  setInterval(pump, 10);
}

window.SpektraShim = { createV8ui, createFakeAudio, setTheme: (t) => { THEME = t; }, SR,
  registerBuffer: (name, b) => { BUFFERS[name] = b; } };
