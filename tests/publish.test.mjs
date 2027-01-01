// Spektra Groups publisher, as it runs in Live: two Spektra instances on two tracks publish
// through the shared store; a third device (group view / pump glue) discovers and analyses them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSrc as src } from './lib/src.mjs';
import vm from 'node:vm';

const RING = 65536, SR = 48000, BPM = 145, SPB = SR * 60 / BPM;

// ---- fake Max: global buffer~ and dict namespaces shared by every device
function fakeMax() {
  const buffers = new Map(), dicts = new Map();
  class Buffer {
    constructor(name) { this.name = String(name); if (!buffers.has(this.name)) buffers.set(this.name, { ch: [new Float32Array(16)] }); }
    get b() { return buffers.get(this.name); }
    framecount() { return this.b.ch[0].length; }
    peek(ch, frame, count) { return Array.from(this.b.ch[ch - 1].subarray(frame, frame + count)); }
    poke(ch, frame, values) { const a = this.b.ch[ch - 1]; [].concat(values).forEach((v, i) => { if (frame + i < a.length) a[frame + i] = v; }); }
    send() {}
  }
  class Dict {
    constructor(name) { if (!dicts.has(name)) dicts.set(name, new Map()); this.m = dicts.get(name); }
    set(k, v) { this.m.set(k, v); } get(k) { return this.m.get(k); } contains(k) { return this.m.has(k); } remove(k) { this.m.delete(k); }
    getkeys() { const k = [...this.m.keys()]; return k.length === 0 ? null : (k.length === 1 ? k[0] : k); }   // Max returns a bare string for one key
  }
  const makeBuffer = (name, frames, chans) => buffers.set(name, { ch: Array.from({ length: chans }, () => new Float32Array(frames)) });
  return { Buffer, Dict, buffers, dicts, makeBuffer };
}

function device(M, files, track) {
  const module = { exports: {} };
  const ctx = vm.createContext({
    module, Math, Date, JSON, Array, Object, String, Float32Array, Float64Array, Uint32Array, isNaN,
    Buffer: M.Buffer, Dict: M.Dict, max: { getcolor: () => [0.1, 0.1, 0.1, 1] }, post() {},
    mgraphics: { init() {}, redraw() {}, size: [344, 161] }, Task: class { repeat() {} cancel() {} },
    outlet: (i, ...a) => (ctx.__out || (ctx.__out = [])).push(a.flat()),
    LiveAPI: class { constructor() { this.path = `"live_set tracks ${track.index}"`; } get(p) { return p === 'name' ? [track.name] : [track.color]; } },
  });
  for (const f of files) vm.runInContext(src(f), ctx, { filename: f });
  return { ctx, api: module.exports };
}

function spektra(M, id, track) {
  const pre = `${id}spektra_`;                       // what Live makes of ---spektra_
  M.makeBuffer(pre + 'ring', RING, 3); M.makeBuffer(pre + 'meta', 64, 1);
  const SpektraStore = device(M, ['group-core.js', 'group-store.js'], track).ctx.SpektraStore;
  M.makeBuffer(pre + 'pub', SpektraStore.FRAMES, 1);
  const d = device(M, ['group-core.js', 'group-store.js', 'render-gate.js', 'skin-theme.js', 'spektra.js'], track);
  d.api.ring(pre + 'ring'); d.api.meta(pre + 'meta'); d.api.sr(SR); d.api.pub(pre + 'pub'); d.api.init();
  d.ring = M.buffers.get(pre + 'ring'); d.meta = M.buffers.get(pre + 'meta'); d.idx = 0;
  return d;
}

// write n samples like poke~ (L, R, plugphasor~ phase) and advance the write index
function play(d, n, t0, fn, fixedPh) {
  for (let i = 0; i < n; i++) {
    const t = t0 + i, pos = t / SPB, ph = fixedPh ?? pos - Math.floor(pos), tb = ph * SPB / SR;
    const [l, r] = fn(tb, ph);
    d.ring.ch[0][d.idx] = l; d.ring.ch[1][d.idx] = r; d.ring.ch[2][d.idx] = ph; d.meta.ch[0][0] = d.idx;
    d.idx = (d.idx + 1) % RING;
  }
}
const kick = (tb) => { const x = Math.sin(2 * Math.PI * (44 * tb + 3 * (1 - Math.exp(-tb / 0.01)))) * Math.exp(-tb / 0.05) * 0.7; return [x, x]; };
const bass = (tb, ph) => { const q = Math.floor(ph * 4), tn = tb - q * SPB / 4 / SR; const x = q ? Math.sin(2 * Math.PI * 44 * tn) * Math.exp(-tn / 0.04) * 0.4 : 0; return [x, x]; };

test('two tracks publish into the shared store and a third device analyses them as a pair', () => {
  const M = fakeMax();
  const K = spektra(M, '101', { name: 'Kicks', color: 0xff5533, index: 0 });
  const B = spektra(M, '202', { name: 'Bass', color: 0x3399ff, index: 1 });
  const J = (x) => JSON.parse(JSON.stringify(x));     // arrays from another vm context
  assert.deepEqual(J(K.ctx.__out.at(-1)), ['selfid', '101']);
  K.api.group(1); B.api.group(1);
  let t = 0, now = 1e6;
  while (t < SPB * 4 * 8) {                          // 8 bars, published ~30 times per second
    play(K, 1600, t, kick); play(B, 1600, t, bass); t += 1600; now += 33;
    K.api.publishStep(now); B.api.publishStep(now);
  }
  // registry: names, colours and track order come from the Live API, ids from the ---prefix
  const reg = [...M.dicts.get('spektra_groups').entries()].map(([k, v]) => [k, JSON.parse(v)]);
  const kInfo = Object.fromEntries(reg)['101'];
  assert.equal(kInfo.group, 'A'); assert.equal(kInfo.name, 'Kicks'); assert.equal(kInfo.order, 0); assert.equal(kInfo.buf, '101spektra_pub');
  assert.deepEqual(J(kInfo.color.map((c) => Math.round(c * 255))), [255, 0x55, 0x33]);
  // a group view / pump on any track finds both members through the glue
  const V = device(M, ['group-core.js', 'group-store.js', 'render-gate.js', 'group-glue.js'], { name: 'Bass', color: 0, index: 1 });
  V.ctx.group(1); V.ctx.trackname();
  const gs = V.ctx.groupSource();
  assert.deepEqual(J(gs.members.map((m) => m.name)), ['Kicks', 'Bass']);
  assert.equal(gs.self, '202', 'pump/glue finds its own track by name');
  assert.ok(gs.members.every((m) => m.pub.beats >= 20), 'published at least 20 beats');
  const A = V.ctx.SpektraGroup.analyse(gs.members, { lead: '101', compare: '202', band: 'sub' });
  assert.equal(A.pair.relation, 'take turns');
  assert.ok(A.pair.onsetMs > 50 && A.pair.onsetMs < 120, `bass enters ${A.pair.onsetMs} ms after the kick`);
  // the shared pair selection is visible to every device in the group
  gs.setSel({ lead: 'Kicks', compare: 'Bass', band: 'low' });
  const W = device(M, ['group-core.js', 'group-store.js', 'render-gate.js', 'group-glue.js'], { name: 'Other', color: 0, index: 4 });
  W.ctx.group(1);
  assert.equal(W.ctx.groupSource().sel.band, 'low');
  // leaving the group writes a tombstone (so views drop it at once instead of holding it) and unlists it
  K.api.group(0);
  assert.equal(JSON.parse(M.dicts.get('spektra_groups').get('101')).left, 1);
  W.ctx.group(1);                                     // drop the glue's 250 ms cache
  assert.deepEqual(J(W.ctx.groupSource().roster.map((m) => m.name)), ['Bass']);
});

test('a stopped track is listed in its group with a reason, but not analysed until it plays', () => {
  const M = fakeMax();
  const K = spektra(M, '303', { name: 'Kicks', color: 0, index: 0 });
  K.ring.ch[2].fill(0.3);                            // transport stopped: plugphasor~ holds its phase
  K.api.group(2);
  let now = 1e6;
  for (let i = 0; i < 40; i++) { play(K, 1600, 0, () => [0.5, 0.5], 0.3); now += 33; K.api.publishStep(now); }   // t0 fixed: phase stays 0
  const info = JSON.parse(M.dicts.get('spektra_groups').get('303'));
  assert.equal(info.group, 'B'); assert.equal(info.state, 'stopped'); assert.equal(info.beats, 0);
  const V = device(M, ['group-core.js', 'group-store.js', 'render-gate.js', 'group-glue.js'], { name: 'Bus', color: 0, index: 5 });
  V.ctx.group(2);
  const gs = V.ctx.groupSource();
  assert.deepEqual(JSON.parse(JSON.stringify(gs.roster.map((m) => [m.name, m.state]))), [['Kicks', 'stopped']], 'roster shows the waiting track');
  assert.equal(gs.members.length, 0, 'nothing analysable yet');
});

test('members stay listed (and analysable) after the transport stops; DSP off reads as silent', () => {
  const M = fakeMax();
  const K = spektra(M, '404', { name: 'Kicks', color: 0, index: 0 });
  K.api.group(4);
  let t = 0, now = 1e6;
  while (t < SPB * 8) { play(K, 1600, t, kick); t += 1600; now += 33; K.api.publishStep(now); }
  assert.equal(JSON.parse(M.dicts.get('spektra_groups').get('404')).state, 'live');
  for (let i = 0; i < 300; i++) { play(K, 1600, 0, () => [0, 0], 0.7); now += 33; K.api.publishStep(now); }   // ~10 s stopped
  const V = device(M, ['group-core.js', 'group-store.js', 'render-gate.js', 'group-glue.js'], { name: 'Bus', color: 0, index: 5 });
  V.ctx.group(4);
  const gs = V.ctx.groupSource();
  assert.equal(gs.roster[0].state, 'stopped');
  assert.equal(gs.members.length, 1, 'the last summary is kept while stopped');
  for (let i = 0; i < 100; i++) { now += 33; K.api.publishStep(now); }          // no new samples: DSP off
  assert.equal(JSON.parse(M.dicts.get('spektra_groups').get('404')).state, 'silent');
});
