// Max scheduling model for redraw tests (1.1.2): runs each device's views (strip SpecView and
// GroupView, Big View window, Group window) with their real Tasks on a fake clock, and paints a
// view only the way Max would: when it asked for a redraw (or is exposed) and is actually on
// screen. Counts redraw requests, paints, box.rect writes and the JS time they take.
// SPEKTRA_DIST=<folder> (or opts.dist) runs an older build.
import { readFileSync } from 'node:fs';
import { srcPath } from './src.mjs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

export const SR = 48000, BPM = 145, SPB = SR * 60 / BPM, RING = 65536, TICK = 33;

// alien branch: AlienKit + the analyzer skins, when the tree has them
function alien(read) { try { return ['kit.js', 'radar.js', 'terrain.js', 'crt.js', 'glyphs.js', 'bloom.js'].map(read).join('\n') + '\n'; } catch (e) { return ''; } }
function bundles(dist) {
  const read = (f) => readFileSync(dist ? `${dist}/${f}` : srcPath(f), 'utf8');
  const gate = (() => { try { return read('render-gate.js') + '\n' + read('skin-theme.js'); } catch (e) { try { return read('render-gate.js'); } catch (e2) { return ''; } } })();
  return dist ? { spektra: read('spektra.js'), groups: read('spektra-groups.js') } : {
    spektra: ['group-core.js', 'group-store.js'].map(read).join('\n') + '\n' + gate + '\n' + alien(read) + read('spektra.js'),
    groups: ['group-core.js', 'group-store.js'].map(read).join('\n') + '\n' + gate + '\n' + ['group-glue.js', 'group-ui.js', 'issue-board.js', 'issue-view.js'].map(read).join('\n'),
  };
}

export function makeSim(opts = {}) {
  const B = bundles(opts.dist || process.env.SPEKTRA_DIST);
  const clock = { t: 1e12 }, buffers = new Map(), dicts = new Map(), posts = [], stats = { peeked: 0 };
  const FakeDate = { now: () => clock.t };
  const theme = { fail: false, bg: [0.12, 0.13, 0.14, 1] };
  class Dict {
    constructor(n) { this.n = String(n); if (!dicts.has(this.n)) dicts.set(this.n, new Map()); this.m = dicts.get(this.n); }
    set(k, v) { this.m.set(k, v); } get(k) { return this.m.get(k); } contains(k) { return this.m.has(k) ? 1 : 0; } remove(k) { this.m.delete(k); }
    getkeys() { const k = [...this.m.keys()]; return k.length === 0 ? null : (k.length === 1 ? k[0] : k); }
  }
  class Buffer {
    constructor(n) { this.n = String(n); if (!buffers.has(this.n)) buffers.set(this.n, [new Float32Array(16)]); }
    get ch() { return buffers.get(this.n); }
    framecount() { return this.ch[0].length; }
    peek(c, f, n) { stats.peeked += n; return Array.from(this.ch[c - 1].subarray(f, f + n)); }
    poke(c, f, v) { const a = this.ch[c - 1]; [].concat(v).forEach((x, i) => { if (f + i < a.length) a[f + i] = x; }); }
    send() {}
  }
  const views = [], devices = [];
  // one v8ui: its own JS context, Tasks, mgraphics and (for windows) a patcher window
  function view(kind, src, size, track, win) {
    const v = { kind, track, size: size.slice(), req: 0, paints: 0, paintMs: 0, taskMs: 0, pending: false, shown: true, win, rectWrites: 0, ops: null, tasks: [], err: null };
    const rect = [0, 0, size[0], size[1]];
    const mg = new Proxy({}, { get(t, k) {
      if (k === 'size') return v.size;
      if (k === 'redraw') return () => { v.req++; v.pending = true; };
      if (k === 'text_measure') return (s) => [String(s).length * 6, 10];
      if (k === 'pattern_create_linear' || k === 'pattern_create_radial') return () => ({ add_color_stop_rgba() {} });
      return (...a) => { if (v.ops) v.ops.push([k, ...a]); };
    } });
    const c = vm.createContext({ module: { exports: {} }, Math, Date: FakeDate, JSON, Array, Object, String, Number, Float32Array, Float64Array, Uint32Array, isNaN, isFinite,
      Buffer, Dict, post: (s) => posts.push(String(s)), outlet: () => {}, notifyclients() {}, mgraphics: mg,
      max: { getcolor: () => { if (theme.fail === 'throw') throw new Error('getcolor'); if (theme.fail) return null; return theme.bg.slice(); } },
      Task: class { constructor(fn, obj) { this.fn = fn; this.obj = obj; this.interval = 33; this.last = clock.t; v.tasks.push(this); } repeat() { this.on = true; } cancel() { this.on = false; } },
      LiveAPI: class { constructor() { this.path = `"live_set tracks ${track.index}"`; } get(p) { return p === 'name' ? [track.name] : [0]; } } });
    c.patcher = { wind: win || undefined };
    c.box = { get rect() { return rect.slice(); }, set rect(r) { v.rectWrites++; rect.splice(0, 4, ...r); v.size = [r[2] - r[0], r[3] - r[1]]; } };
    vm.runInContext(src, c);
    v.c = c;
    views.push(v);
    return v;
  }
  // a Spektra device on a track: the patch's init order (window loadbangs first, then live.thisdevice)
  function spektra(id, track, fn, o = {}) {
    const pre = `${id}spektra_`;
    buffers.set(pre + 'ring', [0, 1, 2].map(() => new Float32Array(RING))); buffers.set(pre + 'meta', [new Float32Array(64)]); buffers.set(pre + 'pub', [new Float32Array(20000)]);
    const bigWin = { visible: false, size: [900, 500] }, gWin = { visible: false, size: [1180, 690] };
    const spec = view('spec', B.spektra, [344, 161], track), grpv = view('grpv', B.groups, [344, 161], track);
    const big = view('big', B.spektra, [900, 500], track, bigWin), gwin = view('gwin', B.groups, [1180, 690], track, gWin);
    for (const w of [big, gwin]) w.c.bigview(1);                     // window loadbang (1.1.2) / init (1.1.1)
    for (const s of [spec, big]) { s.c.ring(pre + 'ring'); s.c.meta(pre + 'meta'); s.c.sr(SR); }
    spec.c.pub(pre + 'pub'); spec.c.init(); spec.c.group(o.group === undefined ? 1 : o.group);
    for (const g of [grpv, gwin]) { g.c.group(1); g.c.trackname(); }
    grpv.c.selfid(id);
    const d = { id, track, fn, spec, grpv, big, gwin, bigWin, gWin, ring: buffers.get(pre + 'ring'), meta: buffers.get(pre + 'meta'), pubName: pre + 'pub', idx: 0, displayed: true, view: null };
    devices.push(d);
    setView(d, o.view || 'spec');
    return d;
  }
  // the View switch as the patch does it: hide/show (+ "active" where the build has it), then Max exposes the shown view
  function setView(d, which) {
    d.view = which;
    const on = which === 'spec' ? d.spec : d.grpv, off = which === 'spec' ? d.grpv : d.spec;
    if (typeof off.c.active === 'function') off.c.active(0);
    off.shown = false; on.shown = true;
    if (typeof on.c.active === 'function') on.c.active(1);
    expose(on);
  }
  function onScreen(v) {
    const d = devices.find((x) => [x.spec, x.grpv, x.big, x.gwin].includes(v));
    if (v.win) return v.win.visible;
    return v.shown && d.displayed;
  }
  function paint(v) {
    const t0 = performance.now();
    try { v.c.paint(); } catch (e) { v.err = e; }
    v.paintMs += performance.now() - t0; v.paints++; v.pending = false;
  }
  function expose(v) { if (onScreen(v)) paint(v); }
  function openWindow(d, which) { const w = which === 'big' ? d.bigWin : d.gWin; w.visible = true; expose(which === 'big' ? d.big : d.gwin); }
  function closeWindow(d, which) { (which === 'big' ? d.bigWin : d.gWin).visible = false; }
  const transport = { playing: true };
  let t = 0;
  function tick() {
    clock.t += TICK;
    for (const d of devices) {
      for (let i = 0; i < 1600; i++) {
        let x = 0, ph = 0;
        if (transport.playing) { const pos = (t + i) / SPB; ph = pos - Math.floor(pos); x = d.fn(ph * SPB / SR, ph, pos, (t + i) / SR); }
        else if (d.stoppedFn) x = d.stoppedFn((t + i) / SR);
        d.ring[0][d.idx] = x; d.ring[1][d.idx] = x; d.ring[2][d.idx] = ph; d.meta[0][0] = d.idx; d.idx = (d.idx + 1) % RING;
      }
    }
    if (transport.playing) t += 1600;
    for (const v of views) for (const k of v.tasks) {
      if (!k.on || clock.t - k.last < k.interval) continue;
      k.last = clock.t;
      const t0 = performance.now();
      try { k.fn.call(k.obj); } catch (e) { v.err = e; }
      v.taskMs += performance.now() - t0;
    }
    for (const v of views) if (v.pending && onScreen(v)) paint(v);   // Max paints what asked and is visible
  }
  function run(sec) { for (let i = 0; i < Math.round(sec * 1000 / TICK); i++) tick(); }
  function counters() { return views.map((v) => ({ kind: v.kind, track: v.track.name, req: v.req, paints: v.paints, paintMs: v.paintMs, taskMs: v.taskMs, rectWrites: v.rectWrites })); }
  function reset() { stats.peeked = 0; for (const v of views) { v.req = 0; v.paints = 0; v.paintMs = 0; v.taskMs = 0; v.rectWrites = 0; } }
  return { stats, spektra, setView, openWindow, closeWindow, run, tick, counters, reset, views, devices, transport, theme, posts, clock, buffers, dicts };
}
// signals
export const kick = (tb) => Math.sin(2 * Math.PI * 50 * tb) * Math.exp(-tb / 0.06) * 0.7;
export const sine = (f, a = 0.3) => (tb, ph, pos, t) => a * Math.sin(2 * Math.PI * f * t);
