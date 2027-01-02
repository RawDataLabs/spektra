// Latency before Spektra: the sum along the chain, the scan through the Live API, how members share it,
// and the note next to the time advice in the Group window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld } from './lib/world.mjs';
import { loadGroups } from './load-groups.mjs';
import { makeSim, kick as kickAudio } from './lib/maxsim.mjs';

const plain = (x) => JSON.parse(JSON.stringify(x));
const dev = (name, ms, on = true) => ({ name, ms, on });

// A Live set as LiveAPI shows it: nodes by id, with property observers
function liveSet() {
  const nodes = new Map(), watchers = []; let next = 1;
  const add = (type, props = {}) => { const n = { id: next++, type, parent: null, devices: [], ...props }; nodes.set(n.id, n); return n; };
  const put = (parent, ...kids) => { kids.forEach((k) => { k.parent = parent; }); parent.devices = kids; notify(parent, 'devices'); };
  const notify = (n, prop) => watchers.filter((w) => w.node === n && w.prop === prop).forEach((w) => w.cb([prop]));
  const device = (name, ms = 0, on = 1) => add('Device', { name, ms, on });
  const api = (self) => class {
    constructor(cb, path) { this.cb = cb; this.node = path === 'this_device' ? self : nodes.get(+String(path).replace('id ', '')); }
    get id() { return String(this.node.id); }
    get type() { return this.node.type; }
    get path() { return '"live_set tracks 0"'; }
    set property(p) { const i = watchers.findIndex((w) => w.api === this); if (i >= 0) watchers.splice(i, 1); if (p) watchers.push({ api: this, node: this.node, prop: p, cb: this.cb }); }
    get(p) {
      const n = this.node;
      if (p === 'canonical_parent') return n.parent ? ['id', n.parent.id] : [0];
      if (p === 'devices') return n.devices.flatMap((d) => ['id', d.id]);
      if (p === 'name') return [n.name];
      if (p === 'latency_in_ms') return [n.ms];
      if (p === 'latency_in_samples') return [n.ms * 48];
      if (p === 'is_active') return [n.on];
      return [0];
    }
  };
  return { add, put, notify, device, api, watchers };
}
function inLive(self, L) {
  const W = makeWorld(), d = W.spektra('101', { name: 'Kick', index: 0 }, () => 0);
  d.c.LiveAPI = L.api(self);
  const sent = []; d.c.outlet = (i, ...a) => sent.push(a.flat());
  let now = W.clock.t;
  const step = (ms) => { now += ms; d.c.latStep(now); return d.c.lat.cur && plain(d.c.lat.cur); };
  return { step, sent, c: d.c };
}

test('the sum counts what is before Spektra, switched-off devices too, and keeps what is after it apart', () => {
  const { c } = inLive(liveSet().device('Spektra'), liveSet());
  const sum = (...levels) => plain(c.sumLatency(levels));
  assert.deepEqual(sum({ self: 2, devices: [dev('Limiter', 6), dev('EQ', 0), null, dev('Lookahead', 1.5)] }), { beforeMs: 6, afterMs: 1.5, devices: [['Limiter', 6, 1]] });
  assert.deepEqual(sum({ self: 1, devices: [dev('Limiter', 6, false), null] }), { beforeMs: 6, afterMs: 0, devices: [['Limiter', 6, 0]] });
  assert.deepEqual(sum({ self: 0, devices: [null, dev('Limiter', 6)] }), { beforeMs: 0, afterMs: 6, devices: [] });
  // inside a Rack: both chains count, devices named in signal order; an unreadable latency counts as none
  assert.deepEqual(sum({ self: 1, devices: [dev('Inner', 2), null] }, { self: 1, devices: [dev('Outer', 3), null, dev('Last', 1)] }),
    { beforeMs: 5, afterMs: 1, devices: [['Outer', 3, 1], ['Inner', 2, 1]] });
  assert.deepEqual(sum({ self: 1, devices: [dev('Odd', NaN), null] }), { beforeMs: 0, afterMs: 0, devices: [] });
});

test('the scan follows the chain: latency changes, on/off, moving and removing devices', () => {
  const L = liveSet(), track = L.add('Track'), lim = L.device('Limiter', 6), me = L.device('Spektra');
  L.put(track, lim, me);
  const S = inLive(me, L);
  assert.equal(S.step(300).beforeMs, 6);
  assert.deepEqual(S.sent.at(-1), ['latency', 6, 0, 'Limiter 6.0 ms']);

  lim.ms = 3; L.notify(lim, 'latency_in_samples');
  assert.equal(S.step(100).beforeMs, 6, 'not more than 4 scans per second');
  assert.equal(S.step(200).beforeMs, 3);

  lim.on = 0; L.notify(lim, 'is_active'); S.step(300);
  assert.deepEqual(S.sent.at(-1), ['latency', 3, 0, 'Limiter 3.0 ms (off)']);

  L.put(track, me, lim);
  assert.deepEqual(S.step(300), { beforeMs: 0, afterMs: 3, devices: [] });

  L.put(track, me);
  assert.deepEqual(S.step(300), { beforeMs: 0, afterMs: 0, devices: [] });
  assert.deepEqual(L.watchers.map((w) => w.prop), ['devices'], 'a removed device is no longer observed');

  const n = S.sent.length; S.step(1000);
  assert.equal(S.sent.length, n, 'no scan without a change');
  S.c.notifydeleted();
  assert.equal(L.watchers.length, 0);
});

test('inside a Rack: devices before the Rack count, the Rack\'s own latency does not count twice', () => {
  const L = liveSet(), track = L.add('Track'), before = L.device('Limiter', 6), sub = L.add('RackDevice', { name: 'Before Rack', ms: 1, on: 1 });
  const rack = L.add('RackDevice', { name: 'My Rack', ms: 2, on: 1 }), chain = L.add('Chain'), inner = L.device('Inner', 2), me = L.device('Spektra');
  L.put(track, before, sub, rack); chain.parent = rack; L.put(chain, inner, me);
  assert.deepEqual(inLive(me, L).step(300), { beforeMs: 9, afterMs: 0, devices: [['Limiter', 6, 1], ['Before Rack', 1, 1], ['Inner', 2, 1]] });
});

test('a chain that can\'t be read: no figure and no chip', () => {
  const L = liveSet(), lost = L.device('Spektra'), S = inLive(lost, L);
  assert.equal(S.step(300), null);
  assert.deepEqual(S.sent.at(-1), ['latency', 0, 0]);
});

const { G, S: St, F } = loadGroups();
test('summary layout minor 5: the latency round-trips, an older member reads as unknown', () => {
  const m = new F.Mix(48000);
  while (m.bar() < 2) m.render(1024);
  const pub = m.members[0].pub; pub.latency = { beforeMs: 6, afterMs: 1.5, devices: [] };
  const a = Float32Array.from(St.serialize(pub));
  assert.deepEqual(plain(St.deserialize(a).latency), { beforeMs: 6, afterMs: 1.5, devices: [] });
  const old = a.slice(0, St.FRAMES - 4); old[9] = 4;
  const d = St.deserialize(old);
  assert.ok(d && !d.latency && d.beats > 0);
});

test('the note names the track with more latency, only above 0.1 ms, and leaves the advice as it is', () => {
  const at = (a, b) => G.pairLatency({ name: 'Kick', latency: a === null ? null : { beforeMs: a } }, { name: 'Bass', latency: b === null ? null : { beforeMs: b } });
  const end = ': timing readings can be off by up to that much. Move latency-inducing devices after Spektra.';
  assert.equal(at(6, 0).note, 'Kick has 6.0 ms latency before Spektra' + end);
  assert.equal(at(0, 6).note, 'Bass has 6.0 ms latency before Spektra' + end);
  assert.equal(at(6, 2).note, 'Kick has 4.0 ms more latency before Spektra than Bass' + end);
  assert.equal(at(6, null).note, at(6, 0).note);
  assert.equal(at(0.1, 0), null);
  assert.equal(at(6, 6), null);
  assert.equal(at(null, null), null);

  const m = new F.Mix(48000);
  while (m.bar() < 9) m.render(1024);
  const run = (ms) => { m.members[0].latency = { beforeMs: ms, afterMs: 0, devices: [] };
    return G.analyse(m.members, { lead: 'Kick', compare: 'Bass', band: 'sub', key: 5 }); };
  const without = run(0), A = run(6), timed = A.fix.filter((p) => /overlap|phase|wave/.test(p.kind));
  assert.ok(timed.length >= 1);
  A.fix.forEach((p) => assert.equal(p.latency, timed.includes(p) ? 'Kicks has 6.0 ms latency before Spektra' + end : null, p.title));
  const bare = (X) => plain(X.fix.map(({ latency, ...p }) => p));
  assert.deepEqual(bare(A), bare(without));
});

const kick = (tb) => Math.sin(2 * Math.PI * 50 * tb) * Math.exp(-tb / 0.06) * 0.7;
const bass = (tb, ph) => { const q = Math.floor(ph * 4), tn = tb - q * 60 / 145 / 4; return q ? Math.sin(2 * Math.PI * 50 * tn) * 0.4 : 0; };
for (const size of [[1180, 690], [900, 560], [620, 340], [344, 161]])
  test(`Group window ${size.join(' x ')}: the track has a chip, the advice has the note, both go when the latency goes`, async () => {
    const W = makeWorld(), k = W.spektra('101', { name: 'Kick', index: 0 }, kick); W.spektra('202', { name: 'Bass', index: 1 }, bass);
    const v = W.groupView({ name: 'Kick', index: 0 }, 1, size);
    const set = (b, d) => { k.c.lat.cur = { beforeMs: b, afterMs: 0, devices: d }; k.c.grp.lastAnnounce = 0; };
    set(6, [['Limiter', 6, 0]]);
    await W.run(8);
    const i = v.c.inspect();
    assert.match(i.latencyNote, /^Kick has 6\.0 ms latency before Spektra: timing readings can be off/);
    assert.ok(i.fixList.some((f) => /^(overlap|phase)/.test(f)), i.fixList.join());
    if (size[0] > 400) {
      assert.ok(i.latency.includes('Kick:6.0 ms'));
      assert.match(v.c.tips.map((t) => t.s).join('\n'), /Limiter 6\.0 ms \(off\)/);
    }
    assert.match((await W.run(0.1)).at(-1)[v.key].texts.join(' '), size[0] > 400 ? /has 6\.0 ms latency before Spektra/ : /Kick: \+6\.0 ms latency/);
    set(0, []);
    await W.run(3);
    assert.equal(v.c.inspect().latencyNote, null);
    assert.equal(v.c.inspect().latency.length, 0);
  });

const SKINS = ['classic', 'dome', 'terrain', 'signal', 'glyph', 'bloom'];
const THEMES = { dark: [0.075, 0.08, 0.09, 1], mid: [0.36, 0.37, 0.39, 1], light: [0.93, 0.94, 0.95, 1] };
for (const theme of Object.keys(THEMES))
  test(`analyzer, ${theme} Live theme: every skin shows the chip and its tooltip, clear of badges and header text`, () => {
    const S = makeSim(); S.theme.bg = THEMES[theme];
    const d = S.spektra('101', { name: 'Kick', index: 0 }, kickAudio);
    S.run(1); S.openWindow(d, 'big');
    const frame = (v) => { v.ops = []; v.c.paint(); const o = v.ops; v.ops = null; return o; };
    const texts = (ops) => { const out = []; let at = null, col = null; for (const [k, ...a] of ops) { if (k === 'move_to') at = a; if (k === 'set_source_rgba') col = a; if (k === 'show_text') out.push({ s: a[0], x: at[0], y: at[1], w: String(a[0]).length * 6, col }); } return out; };
    for (const v of [d.spec, d.big]) {
      v.c.chan(3); v.c.freeze(1);
      for (const id of SKINS) {
        const at = `${id} ${v.kind}`, lat = v.c.lat;
        v.c.skin(id);
        v.c.latency(0, 0);
        assert.ok(!texts(frame(v)).some((t) => /atency/.test(t.s)), at + ': no chip without latency');
        v.c.latency(6, 0, 'Limiter 6.0 ms (off)');
        const ops = frame(v), T = texts(ops), chip = T.at(-1), b = lat.box;
        assert.match(chip.s, /^(Latency (before Spektra )?|\+)6\.0 ms$/, at);
        if (v === d.spec) assert.equal(chip.s, 'Latency before Spektra 6.0 ms', at);
        const fill = ops.filter((o) => o[0] === 'set_source_rgba').at(-2).slice(1);
        assert.equal(fill[3], 1, at + ': solid fill');
        assert.ok(v.c.SpektraSkins.contrast(chip.col, fill) >= 3, `${at}: contrast ${v.c.SpektraSkins.contrast(chip.col, fill).toFixed(2)}`);
        assert.ok(b.x >= 0 && b.x + b.w <= v.size[0] - (b.y < 20 && v === d.big ? 0 : 40), at + ': inside the view');
        const hit = T.slice(0, -1).filter((t) => (/^(SIDE|FROZEN|FFT|SPEKTRA)/.test(t.s)) && t.y > b.y && t.y < b.y + b.h + 2 && t.x < b.x + b.w && t.x + t.w > b.x);
        assert.deepEqual(hit.map((t) => t.s), [], at);
        v.c.onidle(b.x + 5, b.y + 5);
        const tip = texts(frame(v)).map((t) => t.s);
        assert.ok(tip.includes('Limiter 6.0 ms (off)'), at + ': tooltip');
        assert.ok(!tip.some((t) => /Hz/.test(t) && /dB/.test(t) && !/FFT/.test(t)), at + ': no readout under the tooltip');
        v.c.onidleout();
      }
      assert.equal(v.err, null);
    }
    assert.deepEqual(S.posts.filter((p) => /paint error/.test(p)), []);
  });

test('Group window: the chip and note colour stays readable on every skin and Live theme', () => {
  const { SpektraSkins: P } = makeSim().spektra('101', { name: 'Kick', index: 0 }, kickAudio).spec.c;
  for (const id of SKINS) for (const f of Object.keys(THEMES)) {
    const p = P.palette('group', id, THEMES[f], null), ref = P.mix(p.bgTop, p.bgBot, 0.5);
    assert.ok(P.contrast(p.v.caution, ref) >= 3.9, `${id} ${f}: ${P.contrast(p.v.caution, ref).toFixed(2)}`);
    assert.ok(P.contrast(p.v.caution, P.mix(ref, p.v.caution, 0.18)) >= 3, `${id} ${f}: on the chip`);
  }
});
