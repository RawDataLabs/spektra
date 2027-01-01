// Group window stability (1.0.3): real publishers (spektra.js) + the real Group window
// (group-ui.js) on a fake clock. The view must not drop back to the waiting screen or
// change its member set because of transient read failures, garbage reads, starved
// heartbeats or analysis cost, while explicit leave/rejoin still shows up promptly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSrc as src } from './lib/src.mjs';
import vm from 'node:vm';

const RING = 65536, SR = 48000, BPM = 145, SPB = SR * 60 / BPM, STEP = 1600, TICK = 33;

function world(opt = {}) {
  const clock = { t: 1e12 }, buffers = new Map(), dicts = new Map(), faults = { peek: null };
  const FakeDate = { now: () => clock.t };
  class Buffer {
    constructor(n) { this.name = String(n); if (!buffers.has(this.name)) buffers.set(this.name, { ch: [new Float32Array(16)] }); }
    get b() { return buffers.get(this.name); }
    framecount() { return this.b.ch[0].length; }
    peek(ch, f, c) { if (faults.peek && faults.peek(this.name)) throw new Error('peek failed'); return Array.from(this.b.ch[ch - 1].subarray(f, f + c)); }
    poke(ch, f, v) { const a = this.b.ch[ch - 1]; [].concat(v).forEach((x, i) => { if (f + i < a.length) a[f + i] = x; }); }
    send() {}
  }
  class Dict {
    constructor(n) { if (!dicts.has(n)) dicts.set(n, new Map()); this.m = dicts.get(n); }
    set(k, v) { this.m.set(k, v); } get(k) { return this.m.get(k); } contains(k) { return this.m.has(k); } remove(k) { this.m.delete(k); }
    getkeys() { const k = [...this.m.keys()]; return k.length === 0 ? null : (k.length === 1 ? k[0] : k); }
  }
  const texts = [];
  const mgraphics = new Proxy({ size: [1180, 690] }, { get(t, k) {
    if (k in t) return t[k];
    if (k === 'text_measure') return (s) => [String(s).length * 6, 10];
    if (k === 'pattern_create_linear' || k === 'pattern_create_radial') return () => ({ add_color_stop_rgba() {} });
    if (k === 'show_text') return (s) => texts.push(String(s));
    return () => {};
  } });
  const ctx = (track) => vm.createContext({ module: { exports: {} }, Math, Date: FakeDate, JSON, Array, Object, String, Float32Array, Float64Array, Uint32Array, isNaN,
    Buffer, Dict, max: { getcolor: () => [0.1, 0.1, 0.1, 1] }, post() {}, mgraphics, Task: class { repeat() {} cancel() {} }, outlet() {}, notifyclients() {},
    LiveAPI: class { constructor() { this.path = `"live_set tracks ${track.index}"`; } get(p) { return p === 'name' ? [track.name] : [0]; } } });
  const mk = (n, f, c) => buffers.set(n, { ch: Array.from({ length: c }, () => new Float32Array(f)) });
  const devs = [];
  function spektra(id, track, fn) {
    const pre = `${id}spektra_`, c = ctx(track);
    mk(pre + 'ring', RING, 3); mk(pre + 'meta', 64, 1);
    for (const f of ['group-core.js', 'group-store.js', 'render-gate.js', 'skin-theme.js', 'spektra.js']) vm.runInContext(src(f), c);
    mk(pre + 'pub', c.SpektraStore.FRAMES, 1);
    c.ring(pre + 'ring'); c.meta(pre + 'meta'); c.sr(SR); c.pub(pre + 'pub'); c.init(); c.group(1);
    const d = { c, id, pub: pre + 'pub', ring: buffers.get(pre + 'ring'), meta: buffers.get(pre + 'meta'), idx: 0, fn, run: true };
    devs.push(d);
    return d;
  }
  const kick0 = (tb) => Math.sin(2 * Math.PI * 50 * tb) * Math.exp(-tb / 0.06) * 0.7;
  const bass = (tb, ph) => { const q = Math.floor(ph * 4), tn = tb - q * SPB / 4 / SR; return q ? Math.sin(2 * Math.PI * 44 * tn) * Math.exp(-tn / 0.04) * 0.4 : 0; };
  const hats = (tb, ph) => Math.sin(2 * Math.PI * 3000 * tb) * 0.05 * Math.exp(-((ph * 4) % 1) * 8);
  // opt.poly: clips of different lengths looping together (2-, 3- and 4-bar loops with silent beats/bars)
  const loop = (fn, bars, mute) => (opt.poly ? (tb, ph, pos) => (mute(Math.floor(pos) % (bars * 4)) ? 0 : fn(tb, ph)) : fn);
  spektra('101', { name: 'Kick', index: 0 }, loop(kick0, 2, (b) => b === 7));
  spektra('202', { name: 'Bass', index: 1 }, loop(bass, 3, (b) => b >= 8));
  spektra('303', { name: 'Hats', index: 2 }, loop(hats, 4, (b) => b >= 8 && b % 2 === 1));
  const V = ctx({ name: 'Kick', index: 0 });
  vm.runInContext([src('group-core.js'), src('group-store.js'), src('render-gate.js'), src('skin-theme.js'), src('group-glue.js'), src('group-ui.js'), src('issue-board.js'), src('issue-view.js')].join('\n'), V);
  V.group(1); V.selfid('101');
  let analyses = 0;
  const analyse = V.SpektraGroup.analyse;
  V.SpektraGroup.analyse = (...a) => { analyses++; return analyse(...a); };
  let t = 0;
  // one ~33 ms tick: audio in, publishers (unless starved), then the Group window paints
  function tick() {
    clock.t += TICK;
    for (const d of devs) {
      for (let i = 0; i < STEP; i++) {
        const pos = (t + i) / SPB, ph = pos - Math.floor(pos), tb = ph * SPB / SR, x = d.fn(tb, ph, pos);
        d.ring.ch[0][d.idx] = x; d.ring.ch[1][d.idx] = x; d.ring.ch[2][d.idx] = ph; d.meta.ch[0][0] = d.idx; d.idx = (d.idx + 1) % RING;
      }
      if (d.run && (!d.every || clock.t >= (d.next || 0))) { d.c.publishStep(clock.t); if (d.every) d.next = clock.t + d.every(); }
    }
    t += STEP;
    texts.length = 0;
    V.paint();
    const waiting = texts.some((s) => /not analysing yet|no tracks yet|not in a group/.test(s));
    return { waiting, members: V.A ? V.A.members.length : 0, header: texts.find((s) => /BPM/.test(s)) || '' };
  }
  const run = (sec, fn) => { const out = []; for (let i = 0; i < sec * 1000 / TICK; i++) { const f = tick(); out.push(f); if (fn) fn(f, i); } return out; };
  return { run, devs, faults, buffers, V, spektra, get analyses() { return analyses; }, resetCount() { analyses = 0; } };
}
const stable = (frames) => frames.every((f) => !f.waiting && f.members === 3);

test('warm-up: three playing tracks reach a full analysis', () => {
  const W = world();
  W.run(4);
  assert.ok(stable(W.run(1)), 'all three tracks analysed');
});

test('transient read failures never blank the view or drop a member', () => {
  const W = world();
  W.run(4);
  let n = 0;
  W.faults.peek = () => (++n % 3 === 0);             // every third buffer read throws
  assert.ok(stable(W.run(8)));
  W.faults.peek = () => true;                         // every read fails for a while
  assert.ok(stable(W.run(5)), 'last good summaries are kept');
});

test('a garbage / half-written summary is ignored and the last good one kept', () => {
  const W = world();
  W.run(4);
  const bass = W.devs[1];
  bass.run = false;                                   // stop rewriting it so the corruption stays
  const b = W.buffers.get(bass.pub).ch[0];
  b[0] = 0; b[2] = 9999;                              // wrong magic, implausible beat count
  assert.ok(stable(W.run(2)));
  b.fill(NaN);
  assert.ok(stable(W.run(2)), 'NaN-filled buffer');
  bass.run = true;
  assert.ok(stable(W.run(3)), 'recovers when the publisher writes again');
});

test('starved heartbeats (busy Max main thread) keep the analysis, marked as not updating', () => {
  const W = world();
  W.run(4);
  W.devs.forEach((d) => { d.run = false; });          // no publishStep for 6 s
  const starved = W.run(6);
  assert.ok(stable(starved), 'no waiting screen and no member churn while starved');
  assert.match(starved.at(-1).header, /3 not updating/);
  W.devs.forEach((d) => { d.run = true; });
  const back = W.run(2);
  assert.ok(stable(back));
  assert.doesNotMatch(back.at(-1).header, /not updating/);
});

test('leaving the group shows up promptly, rejoining too', () => {
  const W = world();
  W.run(4);
  W.devs[2].c.group(0);                               // Hats: Group –
  const left = W.run(1);
  assert.equal(left.at(-1).members, 2);
  assert.ok(left.every((f) => !f.waiting));
  W.devs[2].c.group(1);
  assert.equal(W.run(2).at(-1).members, 3);
});

test('analysis runs on data changes at most once a second, and immediately on a new selection', () => {
  const W = world();
  W.run(4);
  W.resetCount();
  W.run(10);
  assert.ok(W.analyses <= 11 && W.analyses >= 5, `${W.analyses} analyses in 10 s (was ~67 at one per 150 ms)`);
  W.resetCount();
  W.V.choose({ lead: 'Bass', compare: 'Hats', band: 'low' });
  W.run(0.04);
  assert.equal(W.analyses, 1, 'a click re-analyses on the next frame');
  assert.equal(W.V.A.lead, '202');
});

// ---- 1.0.4: header consistency, stale hysteresis, polymetric loops
test('"waiting" only counts tracks that are really waiting, never ones about to join the analysis', () => {
  const W = world();
  W.run(4);
  const real = W.V.groupSource;
  const extra = [];
  W.V.groupSource = () => { const s = real(); return Object.assign({}, s, { roster: s.roster.concat(extra) }); };
  extra.push({ id: '404', name: 'Lead', group: 'A', state: 'live', beats: 6 });     // playing with data, not analysed yet
  const f = W.run(0.5);
  assert.ok(f.every((x) => !/waiting/.test(x.header)), f.at(-1).header);
  extra.push({ id: '505', name: 'Pad', group: 'A', state: 'stopped', beats: 0 });   // genuinely waiting
  assert.match(W.run(0.3).at(-1).header, /3 tracks {2}\u00b7 {2}1 waiting/);   // views refresh every 250 ms (1.1.2)
});

test('"not updating" has hysteresis: heartbeats 2.6-3.8 s apart (busy main thread) do not make it flicker', () => {
  const W = world();
  W.run(4);
  let k = 0;
  W.devs[2].every = () => (k++ % 2 ? 3800 : 2600);
  let flips = 0, last = null;
  W.run(30, (f) => { const s = /not updating/.test(f.header); if (last !== null && s !== last) flips++; last = s; });
  assert.equal(flips, 0, `${flips} flips`);
});

test('polymetric 2-, 3- and 4-bar loops: steady member set, no waiting, steady matrix, song bar label', () => {
  const W = world({ poly: true });
  W.run(6);
  const frames = [], r = [];
  let prev = null;
  W.run(40, (f) => {
    frames.push(f);
    const A = W.V.A;
    if (A !== prev && A.matrix && A.matrix.length === 3) { r.push(A.matrix[0][2].r); prev = A; }    // Kick vs Hats
  });
  assert.ok(stable(frames));
  assert.ok(frames.every((f) => !/waiting/.test(f.header)));
  assert.match(frames.at(-1).header, /song bar \d+/);
  const steps = r.slice(1).map((x, i) => Math.abs(x - r[i]));
  assert.ok(r.length > 20 && Math.max(...steps) < 0.05, `Kick/Hats r jumps up to ${Math.max(...steps).toFixed(3)}`);
});
