// Test world for Groups: real Spektra publishers (spektra.js), Group views (group-ui.js) and
// Pump displays (pump-ui.js) sharing a fake Max with
//   - buffer~ namespace (global by name),
//   - a Dict whose lifetime follows Max: a named dictionary lives while something references it.
//     Every `new Dict(name)` adds a reference; the reference is dropped when V8 garbage-collects
//     the wrapper (FinalizationRegistry), as Max frees a JS Dict's native peer at GC. A patch
//     [dict name] object pins the name. gc() runs a real V8 collection.
//   - a fake clock and transport (plugphasor~ outputs 0 while stopped).
// SPEKTRA_DIST=<dir> loads the built bundles (spektra.js, spektra-groups.js, spektra-pump.js)
// from that folder instead of src/, so the same tests can run against an older build.
import { readFileSync } from 'node:fs';
import { srcPath } from './src.mjs';
import vm from 'node:vm';
import v8 from 'node:v8';

v8.setFlagsFromString('--expose-gc');
const realGc = vm.runInNewContext('gc');

const DIST = process.env.SPEKTRA_DIST;
const read = (f) => readFileSync(DIST ? `${DIST}/${f}` : srcPath(f), 'utf8');
const bundles = DIST ? {
  spektra: () => read('spektra.js'),
  groups: () => read('spektra-groups.js'),
  pump: () => read('spektra-pump.js'),
} : {
  spektra: () => ['group-core.js', 'group-store.js', 'render-gate.js', 'skin-theme.js', 'spektra.js'].map(read).join('\n'),
  groups: () => ['group-core.js', 'group-store.js', 'render-gate.js', 'skin-theme.js', 'group-glue.js', 'group-ui.js', 'issue-board.js', 'issue-view.js'].map(read).join('\n'),
  pump: () => ['group-core.js', 'group-store.js', 'render-gate.js', 'skin-theme.js', 'group-glue.js', 'pump-ui.js'].map(read).join('\n'),
};
export const SR = 48000, BPM = 145, SPB = SR * 60 / BPM, RING = 65536, STEP = 1600, TICK = 33;

export function makeWorld() {
  const clock = { t: 1e12 }, buffers = new Map(), dicts = new Map(), log = [];
  const FakeDate = { now: () => clock.t };
  const finals = new FinalizationRegistry((name) => {
    const d = dicts.get(name);
    if (d && --d.refs <= 0 && !d.pins) dicts.delete(name);         // freed: contents gone
  });
  class Dict {
    constructor(name) {
      this.name = String(name);
      if (!dicts.has(this.name)) dicts.set(this.name, { m: new Map(), refs: 0, pins: 0 });
      this.d = dicts.get(this.name);
      this.d.refs++;
      finals.register(this, this.name);
    }
    set(k, v) { this.d.m.set(k, v); } get(k) { return this.d.m.get(k); } contains(k) { return this.d.m.has(k) ? 1 : 0; } remove(k) { this.d.m.delete(k); }
    getkeys() { const k = [...this.d.m.keys()]; return k.length === 0 ? null : (k.length === 1 ? k[0] : k); }
  }
  class Buffer {
    constructor(n) { this.name = String(n); if (!buffers.has(this.name)) buffers.set(this.name, { ch: [new Float32Array(16)] }); }
    get b() { return buffers.get(this.name); }
    framecount() { return this.b.ch[0].length; }
    peek(ch, f, c) { return Array.from(this.b.ch[ch - 1].subarray(f, f + c)); }
    poke(ch, f, v) { const a = this.b.ch[ch - 1]; [].concat(v).forEach((x, i) => { if (f + i < a.length) a[f + i] = x; }); }
    send() {}
  }
  const texts = new Map();
  const mg = (size, key) => new Proxy({ size }, { get(t, k) {
    if (k in t) return t[k];
    if (k === 'text_measure') return (s) => [String(s).length * 6, 10];
    if (k === 'pattern_create_linear' || k === 'pattern_create_radial') return () => ({ add_color_stop_rgba() {} });
    if (k === 'show_text') return (s) => texts.get(key).push(String(s));
    return () => {};
  } });
  const ctx = (track, key, size) => {
    texts.set(key, []);
    return vm.createContext({ module: { exports: {} }, Math, Date: FakeDate, JSON, Array, Object, String, Number, Float32Array, Float64Array, Uint32Array, isNaN, isFinite,
      Buffer, Dict, max: { getcolor: () => [0.1, 0.1, 0.1, 1] }, post: (...a) => log.push(a.join(' ').trim()), mgraphics: mg(size, key),
      Task: class { repeat() {} cancel() {} }, outlet() {}, notifyclients() {},
      LiveAPI: class { constructor() { this.path = `"live_set tracks ${track.index}"`; } get(p) { return p === 'name' ? [track.name] : [0]; } } });
  };
  const mk = (n, f, c) => buffers.set(n, { ch: Array.from({ length: c }, () => new Float32Array(f)) });
  const transport = { playing: true };
  const devs = [], views = [];
  let t = 0;
  function spektra(id, track, fn, group = 1, bundleDir = null) {
    const pre = `${id}spektra_`, c = ctx(track, 'pub' + id, [344, 161]);
    mk(pre + 'ring', RING, 3); mk(pre + 'meta', 64, 1); mk(pre + 'pub', 20000, 1);
    vm.runInContext(bundleDir ? readFileSync(`${bundleDir}/spektra.js`, 'utf8') : bundles.spektra(), c);
    c.ring(pre + 'ring'); c.meta(pre + 'meta'); c.sr(SR); c.pub(pre + 'pub'); c.init(); c.group(group);
    const d = { c, id, name: track.name, pub: pre + 'pub', ring: buffers.get(pre + 'ring'), meta: buffers.get(pre + 'meta'), idx: 0, fn, run: true,
      startAt: clock.t + (devs.length * 311) % 1000 };   // devices load at different moments: heartbeats are spread over the second
    devs.push(d);
    return d;
  }
  function groupView(track, group = 1, size = [1180, 690]) {
    const key = 'view' + views.length, c = ctx(track, key, size);
    vm.runInContext(bundles.groups(), c);
    c.group(group); c.trackname();
    const v = { c, key, kind: 'groups', name: track.name };
    views.push(v);
    return v;
  }
  function pumpView(track, group = 1) {
    const key = 'view' + views.length, c = ctx(track, key, [304, 161]);
    vm.runInContext(bundles.pump(), c);
    c.group(group); c.trackname(); c.mode(1);
    const v = { c, key, kind: 'pump', name: track.name };
    views.push(v);
    return v;
  }
  // one ~33 ms tick: audio (or silence + phase 0 when stopped) into every ring, heartbeats, view paints
  function tick() {
    clock.t += TICK;
    for (const d of devs) {
      for (let i = 0; i < STEP; i++) {
        let x = 0, ph = 0;
        if (transport.playing) {
          const pos = (t + i) / SPB; ph = pos - Math.floor(pos);
          x = d.fn(ph * SPB / SR, ph, pos);
        }
        const xl = Array.isArray(x) ? x[0] : x, xr = Array.isArray(x) ? x[1] : x;     // fn may return [L, R]
        d.ring.ch[0][d.idx] = xl; d.ring.ch[1][d.idx] = xr; d.ring.ch[2][d.idx] = ph; d.meta.ch[0][0] = d.idx; d.idx = (d.idx + 1) % RING;
      }
      if (d.run && clock.t >= d.startAt) d.c.publishStep(clock.t);
    }
    if (transport.playing) t += STEP;
    const frame = {};
    for (const v of views) {
      texts.set(v.key, []);
      v.c.paint();
      const tx = texts.get(v.key), A = v.c.A;
      frame[v.key] = v.kind === 'groups' ? {
        waitingScreen: tx.some((s) => /not analysing yet|no tracks yet|not in a group/.test(s)),
        members: A && A.members ? A.members.length : 0,
        header: tx.find((s) => /BPM/.test(s)) || '',
        lead: A ? A.lead : null, compare: A ? A.compare : null, texts: tx.slice(),
      } : { texts: tx.slice(), source: v.c.getvalueof()[0], offset: v.c.st ? v.c.st.offset : null };
    }
    return frame;
  }
  async function gc() {
    await new Promise((r) => setImmediate(r));
    realGc();
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
  }
  // run `sec` seconds; every `gcEvery` seconds a V8 collection (Max's JS GC) may free unreferenced Dicts
  async function run(sec, gcEvery = 0, fn) {
    const frames = [], n = Math.round(sec * 1000 / TICK), gcN = gcEvery ? Math.max(1, Math.round(gcEvery * 1000 / TICK)) : 0;
    for (let i = 0; i < n; i++) {
      if (gcN && i % gcN === gcN - 1) await gc();
      const f = tick(); frames.push(f); if (fn) fn(f, i);
    }
    return frames;
  }
  return { run, tick, gc, spektra, groupView, pumpView, devs, views, transport, dicts, buffers, log, clock,
    pin: (name) => { if (!dicts.has(name)) dicts.set(name, { m: new Map(), refs: 0, pins: 0 }); dicts.get(name).pins++; } };
}

// three tracks of a psy groove: kick on the beat, rolling bass on 16ths 2-4, hats
export const kick = (tb) => Math.sin(2 * Math.PI * 50 * tb) * Math.exp(-tb / 0.06) * 0.7;
export const bass = (tb, ph) => { const q = Math.floor(ph * 4), tn = tb - q * SPB / 4 / SR; return q ? Math.sin(2 * Math.PI * 44 * tn) * Math.exp(-tn / 0.04) * 0.4 : 0; };
export const hats = (tb, ph) => Math.sin(2 * Math.PI * 3000 * tb) * 0.05 * Math.exp(-((ph * 4) % 1) * 8);
export function threeTracks(W) {
  W.spektra('101', { name: 'Kick', index: 0 }, kick);
  W.spektra('202', { name: 'Bass', index: 1 }, bass);
  W.spektra('303', { name: 'Hats', index: 2 }, hats);
}
