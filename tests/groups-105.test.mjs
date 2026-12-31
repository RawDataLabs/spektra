// Spektra 1.0.5 regressions. Part A: the Group view must not flicker between the analysis and
// "waiting", playing or stopped, when Max's JS garbage collector frees the shared registry Dict,
// and explicit leave must still show at once. Part B: pitch bounds, sum at real levels, signed
// and gated phase advice, beat-to-beat repeatability.
// Run against an older build with SPEKTRA_DIST=<folder with spektra*.js and *.amxd>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readPatch } from './lib/src.mjs';
import vm from 'node:vm';
import { makeWorld, threeTracks, SR, SPB } from './lib/world.mjs';

const DIST = process.env.SPEKTRA_DIST;
const ok3 = (f) => !f.waitingScreen && f.members === 3 && !/waiting/.test(f.header);

async function warm(opts = {}) {
  const W = makeWorld();
  threeTracks(W);
  const win = W.groupView({ name: 'Kick', index: 0 });
  const other = W.groupView({ name: 'Hats', index: 2 });      // another device's window: never picked a pair itself
  await W.run(5);
  win.c.choose({ lead: 'Bass', compare: 'Hats', band: 'sub' });
  await W.run(2);
  if (opts.stop) { W.transport.playing = false; await W.run(3); }   // last beat lands; header gains "stopped" (once)
  return { W, win, other };
}

// ------------------------------------------------------------------ Part A
test('A2: garbage collection while playing never changes the member set or the shared pair', async () => {
  const { W } = await warm();
  const frames = await W.run(20, 2);
  assert.ok(W.dicts.has('spektra_groups'), 'registry survives GC');
  assert.ok(frames.every((f) => ok3(f.view0) && ok3(f.view1)), 'always 3 tracks, never waiting');
  assert.ok(frames.every((f) => f.view1.lead === '202' && f.view1.compare === '303'), 'pair chosen in another window holds');
});

test('A2: garbage collection while stopped: the analysis stays frozen, nothing is "waiting"', async () => {
  const { W } = await warm({ stop: true });
  const frames = await W.run(20, 2);
  assert.ok(frames.every((f) => ok3(f.view0) && ok3(f.view1)));
  assert.equal(new Set(frames.map((f) => f.view0.header)).size, 1, 'header never changes while stopped');
  assert.match(frames[0].view0.header, /stopped: holding the last analysis/);
});

test('long stop: 90 s stopped with GC keeps the same analysis, and Stop itself adds no beat', async () => {
  const { W, win } = await warm();
  const beats = () => W.devs.map((d) => d.c.grp.pub.beats);
  const before = beats();
  W.transport.playing = false;
  await W.run(2);                                             // the last finished beat lands in the buffer (one re-analysis)
  const A0 = win.c.A;
  assert.deepEqual(beats(), before, 'stopping counts no partial beat');
  const frames = await W.run(90, 4);
  assert.ok(frames.every((f) => ok3(f.view0)));
  assert.equal(win.c.A, A0, 'not even re-analysed');
  W.transport.playing = true;
  const back = await W.run(3);
  assert.ok(back.every((f) => ok3(f.view0)));
  assert.ok(beats().every((b, i) => b > before[i]), 'analysis resumes on Play');
});

test('A1: "waiting" counts only tracks that never analysed a beat, stopped or playing', async () => {
  const { W, win } = await warm({ stop: true });
  const real = win.c.groupSource, extra = [];
  win.c.groupSource = () => { const s = real(); return Object.assign({}, s, { roster: s.roster.concat(extra) }); };
  extra.push({ id: '404', name: 'Lead', group: 'A', state: 'stopped', beats: 12 });   // has data, stopped, not analysed here yet
  const f = await W.run(1);
  assert.ok(f.every((x) => !/waiting/.test(x.view0.header)), f.at(-1).view0.header);
  extra.push({ id: '505', name: 'Pad', group: 'A', state: 'stopped', beats: 0 });     // never played: really waiting
  assert.match((await W.run(0.1)).at(-1).view0.header, /1 waiting/);
});

test('explicit leave and device deletion while stopped are shown at once, despite GC', async () => {
  const { W } = await warm({ stop: true });
  W.devs[2].c.group(0);                                       // Hats: Group –
  W.devs[2].run = false;
  let f = await W.run(1, 0.5);
  assert.ok(f.slice(-10).every((x) => x.view0.members === 2 && !x.view0.waitingScreen && !/waiting/.test(x.view0.header)));
  W.devs[1].c.notifydeleted();                                // Bass device deleted
  W.devs[1].run = false;
  f = await W.run(1, 0.5);
  assert.equal(f.at(-1).view0.members, 1);
  assert.ok(W.log.some((l) => /Hats left the group/.test(l)), W.log.join('\n'));
});

test('a registry entry that goes missing is held until its TTL, then dropped, with console reasons', async () => {
  const { W } = await warm({ stop: true });
  const reg = () => W.dicts.get('spektra_groups').m;
  reg().clear();                                              // registry wiped without anyone leaving
  let f = await W.run(2);
  assert.ok(f.every((x) => ok3(x.view0)), 'held while the members re-announce');
  // Hats' device crashes: no tombstone, no heartbeat; its entry disappears too
  W.devs[2].run = false; reg().delete('303');
  f = await W.run(8);
  assert.ok(f.every((x) => x.view0.members === 3), 'held for the TTL');
  f = await W.run(4);
  assert.equal(f.at(-1).view0.members, 2, 'dropped after 10 s without a heartbeat');
  assert.ok(W.log.some((l) => /registry entry missing, holding its last data/.test(l)), W.log.join('\n'));   // rate-limited: names may be folded into "+N more"
  assert.ok(W.log.some((l) => /Hats dropped: no heartbeat/.test(l)), W.log.join('\n'));
});

test('a lost pair selection does not change the displayed pair; new choices still propagate', async () => {
  const { W, win, other } = await warm({ stop: true });
  W.dicts.get('spektra_groups').m.delete('sel_A');
  let f = await W.run(2);
  assert.ok(f.every((x) => x.view1.lead === '202' && x.view1.compare === '303'));
  assert.ok(W.dicts.get('spektra_groups').m.has('sel_A'), 'healed');
  other.c.choose({ lead: 'Kick', compare: 'Hats', band: 'sub' });
  f = await W.run(1);
  assert.equal(f.at(-1).view0.lead, '101'); assert.equal(f.at(-1).view0.compare, '303');
});

test('Pump: picker, followed track and its offset are stable through GC while stopped', async () => {
  const { W } = await warm();
  const pump = W.pumpView({ name: 'Bass', index: 1 });
  pump.c.source('Kick');
  await W.run(3);
  W.transport.playing = false;
  await W.run(1);
  const off = pump.c.st.offset;
  const frames = await W.run(20, 2);
  assert.ok(frames.every((f) => f.view2.source === 'Kick' && f.view2.offset === off));
  assert.ok(frames.every((f) => !f.view2.texts.some((s) => /not in Group|No Spektra/.test(s))));
  const names = pump.c.pickList(pump.c.groupSource());
  assert.deepEqual(Array.from(names), ['Kick', 'Hats']);
});

test('console: member-set changes are reported, at most one line per 3 s per view', async () => {
  const { W } = await warm({ stop: true });
  W.log.length = 0;
  const frames = [];
  for (let i = 0; i < 40; i++) {                              // churn: Hats leaves and rejoins every 0.5 s for 20 s
    W.devs[2].c.group(i % 2 ? 1 : 0);
    frames.push(...await W.run(0.5));
  }
  const lines = W.log.filter((l) => /Group A/.test(l));
  assert.ok(lines.length >= 4 && lines.length <= 2 * (20 / 3 + 1), `${lines.length} lines`);
  assert.ok(lines.some((l) => /more\)/.test(l)), 'extra events are counted, not printed');
});

test('both devices keep the registry alive with a [dict spektra_groups] object', () => {
  for (const name of ['Spektra', 'Spektra Pump']) {
    const json = readPatch(name, DIST);
    assert.ok(json.patcher.boxes.some((b) => b.box.text === 'dict spektra_groups'), name);
  }
});

// ------------------------------------------------------------------ Part B
function loadCore() {
  const src = DIST ? readFileSync(`${DIST}/spektra-groups.js`, 'utf8') : readFileSync(new URL('../src/shared/group-core.js', import.meta.url), 'utf8');
  const c = vm.createContext({ Math, JSON, Array, Object, String, Float32Array, Float64Array, Date, module: { exports: {} }, post() {}, outlet() {},
    mgraphics: new Proxy({ size: [10, 10] }, { get: (t, k) => (k in t ? t[k] : () => ({ add_color_stop_rgba() {} })) }),
    Task: class { repeat() {} cancel() {} }, max: { getcolor: () => [0, 0, 0, 1] }, Dict: class { getkeys() { return null; } }, Buffer: class {} });
  vm.runInContext(src, c);
  return c.SpektraGroup;
}
const G = loadCore();
const WN = 4096, F1 = 43.65, NB = 12;
// publish `fn(t, beatPhase, beatIndex)` for NB beats; returns a group member
function member(id, name, fn) {
  const p = new G.Publisher(name, SR), n = 1600, L = new Float32Array(n), P = new Float32Array(n), B = new Float64Array(n);
  for (let s = 0; s < SPB * NB; s += n) {
    for (let i = 0; i < n; i++) { const pos = (s + i) / SPB, b = Math.floor(pos), ph = pos - b; P[i] = ph; B[i] = b; L[i] = fn(ph * SPB / SR, ph, b, (s + i) / SR); }
    p.process(L, L, P, B, n, SPB);
  }
  return { id, name, pub: p };
}
const pairOf = (a, b, band = 'sub') => G.analyse([a, b], { lead: a.id, compare: b.id, band, key: -1 }).pair;
const kickTone = (f) => (tb) => Math.sin(2 * Math.PI * f * tb) * Math.exp(-tb / 0.12) * 0.6;
// bass on 16ths 2-4, retriggered at phase `phi`, optional delay in ms
const bassTone = (f, phi = 0, delayMs = 0, sign = 1) => (tb, ph) => {
  const q16 = SPB / 4 / SR, tt = tb - delayMs / 1000, q = Math.floor(tt / q16);
  if (q < 1 || q > 3) return 0;
  const tn = tt - q * q16;
  return sign * Math.sin(2 * Math.PI * f * tn + phi) * Math.min(1, tn / 0.002) * Math.exp(-tn / 0.08) * 0.5;
};

test('B1: pitch is never negative or outside the band range (bounded refinement)', () => {
  const beatSec = 60 / 145, waveSR = WN / beatSec, peakS = 0.1 * WN, toS = (ms) => ms / 1000 * waveSR;
  let bad = [];
  for (const f1 of [41.2, 43.65, 49]) for (let tauS = 0.004; tauS <= 0.04; tauS += 0.003) for (let tauD = 0.01; tauD <= 0.2; tauD += 0.01) {
    const w = new Float64Array(WN); let ph = 0;
    for (let i = Math.ceil(peakS); i < WN; i++) { const t = (i - peakS) / waveSR; ph += 2 * Math.PI * (f1 + (250 - f1) * Math.exp(-t / tauS)) / waveSR; w[i] = Math.sin(ph) * Math.exp(-t / tauD); }
    const p = G.pitch(w, waveSR, peakS + toS(55), peakS + toS(145), 25, 160);
    if (p && !(p.f >= 24 && p.f <= 165)) bad.push([f1, tauS.toFixed(3), tauD.toFixed(2), p.f.toFixed(1)]);
  }
  assert.deepEqual(bad, []);
});

test('B2: sum vs parts is measured at the real levels (matches the actual summed track)', () => {
  for (const sign of [1, -1]) {
    const K = member('k', 'Kick', kickTone(F1)), B = member('b', 'Bass', bassTone(F1, 0.4, 0, sign));
    const S = member('s', 'Sum', (tb, ph, b, t) => kickTone(F1)(tb) + bassTone(F1, 0.4, 0, sign)(tb, ph));
    const E = (m) => m.pub.ms.sub.reduce((a, x) => a + x, 0);
    const truth = 10 * Math.log10(E(S) / (E(K) + E(B)));
    const P = pairOf(K, B);
    assert.ok(P.sum && Math.abs(P.sum.beatDb - truth) < 0.15, `sign ${sign}: measured ${P.sum && P.sum.beatDb} vs real ${truth.toFixed(2)} dB`);
    assert.ok(typeof P.sum.handoverDb === 'number');
  }
});

test('B3: phase advice is the shortest signed shift on the right track, and applying it lines them up', () => {
  const T = 1000 / F1;
  let shifted = 0;
  for (let k = 0; k < 12; k++) {
    const phi = k * Math.PI / 6;
    const K = member('k', 'Kick', kickTone(F1)), P = pairOf(K, member('b', 'Bass', bassTone(F1, phi)));
    assert.ok(P.phase && P.phase.deg !== null, `phase measured (phi ${k})`);
    assert.ok(Math.abs(P.phase.shiftMs) <= T / 2 + 0.05, `|shift| ${P.phase.shiftMs} <= half a period`);
    const ad = Math.abs(P.phase.deg);
    if (ad > 60 && ad < 135) {
      assert.match(P.phase.fix, P.phase.shiftMs > 0 ? /^delay Bass \d/ : /^move Bass [\d.]+ ms earlier$/);
      const P2 = pairOf(K, member('b', 'Bass', bassTone(F1, phi, P.phase.shiftMs)));
      assert.ok(Math.abs(P2.phase.deg) < 15, `after the shift: ${P2.phase.deg.toFixed(1)} deg`);
      shifted++;
    }
  }
  assert.ok(shifted >= 3);
});

test('B3: no phase advice when the notes are too far apart for one delay', () => {
  const P = pairOf(member('k', 'Kick', kickTone(49)), member('b', 'Bass', bassTone(F1, 1)));
  assert.ok(P.phase, 'phase card present');
  assert.equal(P.phase.deg, null);
  assert.match(P.phase.fix, /no phase advice/);
  assert.equal(P.tuning.verdict, 'bad');
});

test('B4: a free-running bass is flagged as varying beat to beat; a retriggered one is not', () => {
  const K = member('k', 'Kick', kickTone(F1));
  const free = (tb, ph, b, t) => { const q = Math.floor(ph * 4), tq = tb - q * SPB / 4 / SR; return q ? Math.sin(2 * Math.PI * 44.4 * t) * Math.min(1, tq / 0.002) * Math.exp(-tq / 0.08) * 0.5 : 0; };
  const Pf = pairOf(K, member('b', 'Bass', free)), Pr = pairOf(K, member('b', 'Bass', bassTone(F1, 0.3)));
  assert.ok(Pf.repeat.b < -3, `free-running: ${Pf.repeat.b.toFixed(1)} dB`);
  assert.deepEqual(Array.from(Pf.varies), ['Bass']);
  assert.ok(!Pf.phase || Pf.phase.deg === null, 'no phase advice from an averaged waveform that does not exist');
  assert.ok(Pr.repeat.b > -1 && !Pr.varies, `retriggered: ${Pr.repeat.b.toFixed(1)} dB`);
  assert.ok(Pr.repeat.a > -1, 'the kick repeats');
});
