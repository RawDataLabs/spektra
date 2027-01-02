// Spektra 1.2.0: "What to fix" (ranked problems with value, target and a stock-device fix), the
// headroom reading (measured track peaks + a labelled estimate of their sum), before/after capture,
// and the Grp strip's top problem. Fails on 1.1.2. Run against another build with SPEKTRA_DIST=<dir>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { srcPath, readSrc } from './lib/src.mjs';
import vm from 'node:vm';
import { loadCore, member, kick, bass, F1, SR, SPB } from './lib/lab.mjs';
import { makeWorld, kick as wKick, bass as wBass } from './lib/world.mjs';

const DIST = process.env.SPEKTRA_DIST;
const G = loadCore(DIST ? `${DIST}/spektra-groups.js` : srcPath('group-core.js'));
const K = (tD = 0.12, g = 1) => member(G, 'k', 'Kick', (tb) => g * kick(F1, 0.008, tD)(tb));
const Bs = (g = 1, ph = 1.2, id = 'b', name = 'Bass') => member(G, id, name, (tb, p, b) => g * bass(() => 0, ph)(tb, p, b));
const an = (ms, o = {}) => G.analyse(ms, Object.assign({ lead: 'k', compare: 'b', band: 'sub' }, o));
const kinds = (A) => Array.from(A.fix, (p) => p.kind);   // arrays from the vm realm: copy before deepEqual
function stereoPad(name, id) {
  const P = new G.Publisher(name, SR), n = 1600, L = new Float32Array(n), R = new Float32Array(n), PH = new Float32Array(n), BB = new Float64Array(n);
  for (let s = 0; s < SPB * 24; s += n) { for (let i = 0; i < n; i++) { const pos = (s + i) / SPB, b = Math.floor(pos); PH[i] = pos - b; BB[i] = b; const t = (s + i) / SR; L[i] = 0.1 * Math.sin(2 * Math.PI * 55 * t); R[i] = 0.1 * Math.sin(2 * Math.PI * 55 * t + 2); } P.process(L, R, PH, BB, n, SPB); }
  return { id, name, pub: P };
}

test('a clean, quiet pair has nothing to fix; a long kick tail is the top problem with value, target and a stock fix', () => {
  assert.deepEqual(kinds(an([K(0.02, 0.4), Bs(0.4)])), [], 'clean');
  const A = an([K(0.12), Bs()]), p = A.fix[0];
  assert.equal(p.kind, 'overlap'); assert.equal(p.severity, 'bad');
  assert.match(p.value, /^\d+ ms$/); assert.equal(p.target, '\u2264 5 ms');
  // 1.3.0: the bass starts at 25 % of the beat, where Pump's curves are back to 0 dB: shape the kick, no Pump advice
  assert.match(p.fix, /Shorten Kick's decay .*DS Kick Decay.*Gate on Kick/);
  assert.doesNotMatch(p.fix, /Pump/);
  for (const q of A.fix) for (const f of ['title', 'value', 'target', 'fix', 'short']) assert.ok(q[f], `${q.kind}.${f}`);
});

test('a shorter tail is said to give headroom back only when the overlap adds peak', () => {
  const loud = an([K(0.12), Bs(1.4)]).fix.find((p) => p.kind === 'overlap'), quiet = an([K(0.12), Bs(0.3)]).fix.find((p) => p.kind === 'overlap');
  assert.match(loud.note, /also adds about [\d.]+ dB of peak/);
  assert.match(quiet.note, /adds no peak here .*clarity, not headroom/);
});

test('unreliable readings are never listed: a varying bass, a silent track, layers of one sound', () => {
  const free = member(G, 'b', 'Bass', (tb, ph, b, t) => { const q = Math.floor(ph * 4), tq = tb - q * SPB / 4 / SR; return q ? Math.sin(2 * Math.PI * 44.4 * t) * Math.min(1, tq / 0.002) * Math.exp(-tq / 0.08) * 0.5 : 0; });
  const V = an([K(0.12), free]);
  assert.ok(V.pair.varies && V.pair.varies.length);
  for (const k of ['phase', 'tuning', 'wave']) assert.ok(!kinds(V).includes(k), `${k} listed for a varying bass`);
  assert.deepEqual(kinds(an([K(0.12), member(G, 'b', 'Bass', () => 0)])).filter((k) => k !== 'headroom'), [], 'silent compare');
  const k1 = kick(F1, 0.008, 0.12), L = an([K(0.12), member(G, 'b', 'Layer', (tb) => -0.7 * k1(tb))], { band: 'low' });
  assert.deepEqual(kinds(L).filter((k) => k !== 'headroom'), ['wave'], 'layers: only the alignment problem');
  assert.match(L.fix.find((p) => p.kind === 'wave').fix, /Utility on Layer: Phase \u00d8 L and \u00d8 R on/);
});

test('a stereo sub is listed with Utility Bass Mono; no fix suggests a device Live 12 does not have', () => {
  const A = an([K(0.02, 0.4), Bs(0.4), stereoPad('Pad', 'p')]);
  const m = A.fix.find((p) => p.kind === 'mono');
  assert.ok(m && /Pad/.test(m.title) && m.fix === 'Utility on Pad: Bass Mono on, 120 Hz' && m.target === '\u2264 \u221220 dB');
  const all = [an([K(0.12), Bs(1.4)]), A, an([K(0.12, 1.5), Bs(1.6)])].flatMap((x) => x.fix).map((p) => p.fix + ' ' + (p.note || '')).join(' ');
  assert.doesNotMatch(all, /Transient Shaper/);
});

test('headroom: measured track peaks (published) and a labelled estimate of their sum (1.2.1: a reading, never a problem)', () => {
  const k = K(0.12), b = Bs(1.4), A = an([k, b]), H = A.headroom;
  // the estimate is the peak of the summed beat waveforms
  let pk = 0; for (let i = 0; i < k.pub.waves.full.length; i++) pk = Math.max(pk, Math.abs(k.pub.waves.full[i] + b.pub.waves.full[i]));
  assert.ok(Math.abs(H.estDb - 20 * Math.log10(pk)) < 0.01);
  assert.ok(H.peaks.length === 2 && H.boundDb > H.estDb, 'bound if every peak met is above the estimate');
  // the published sample peak round-trips through the shared buffer (layout minor 4)
  const c = vm.createContext({ Math, JSON, Array, Object, String, Number, Float32Array, Float64Array, Date, isFinite, module: { exports: {} } });
  vm.runInContext(readFileSync(DIST ? `${DIST}/spektra-groups.js` : srcPath('group-core.js'), 'utf8') + (DIST ? '' : readSrc('group-store.js')), c);
  const St = c.SpektraStore, M = member(c.SpektraGroup, 'k', 'Kick', kick()), d = St.deserialize(St.serialize(M.pub));
  assert.ok(d.minor >= 4);
  const truth = Math.max(...Array.from(M.pub.peaks));
  assert.ok(Math.abs(d.peak - truth) < 1e-6, `published ${d.peak} vs ${truth}`);
  // an older member (minor 3: no peak) still counts in the estimate, but the bound needs every peak
  const old = St.serialize(M.pub).slice(0, St.FRAMES - (St.MINOR >= 5 ? 8 : 4)); old[9] = 3;
  const o = St.deserialize(old), Ho = c.SpektraGroup.analyse([{ id: 'k', name: 'Kick', pub: o }, { id: 'b', name: 'Bass', pub: member(c.SpektraGroup, 'b', 'Bass', bass()).pub }], { lead: 'k', compare: 'b' }).headroom;
  assert.deepEqual(Array.from(Ho.missing), ['Kick']); assert.equal(Ho.boundDb, null);
  // 1.2.1: never a problem (it is pre-fader); level advice is "every track by the same amount" (groups-121)
  assert.ok(!kinds(an([K(0.12, 1.5), Bs(1.6)])).includes('headroom'));
});

async function groupWorld() {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, (tb) => wKick(tb) * 1.3);
  W.spektra('202', { name: 'Bass', index: 1 }, wBass);
  const v = W.groupView({ name: 'Kick', index: 0 }), strip = W.groupView({ name: 'Bass', index: 1 }, 1, [344, 161]);
  strip.c.selfid('202');
  await W.run(6);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' });
  await W.run(1.5);
  return { W, v, strip };
}

test('Group window: "What to fix" is the first tab; capture shows before values and lists fixed problems', async () => {
  const { W, v } = await groupWorld();
  let f = (await W.run(0.3)).at(-1).view0, all = f.texts.join('\n');
  assert.match(all, /^WHAT TO FIX$/m);                                           // the tab (1.3.0: the title no longer repeats it)
  assert.match(all, /^(\d+ PROBLEMS?, WORST FIRST|NOTHING FOUND .*)$/m);
  assert.match(f.texts.join(' '), /Headroom \(faders at 0 dB, nothing after Spektra\): together \u2248 [\u2212+][\d.]+ dBFS, a low estimate/);
  const A = v.c.A;
  assert.ok(A.fix.length >= 1, 'something to fix in this world');
  v.c.toggleCapture();
  const key = A.fix[0].key;
  v.c.fixSnap.values[key] = { value: 999, unit: A.fix[0].kind === 'overlap' ? 'ms' : '' };      // as if it was worse at capture
  v.c.fixSnap.problems.push({ key: 'overlap|Old \u2192 Gone', kind: 'overlap', title: 'Overlap Old \u2192 Gone', value: '50 ms' });
  v.c.fixSnap.values['overlap|Old \u2192 Gone'] = { value: 50, unit: 'ms' };
  f = (await W.run(0.5)).at(-1).view0; all = f.texts.join('\n');
  assert.match(all, /\(before [^)]+\)/);
  // 1.2.2: a captured problem whose check isn't judged now is "not checked now", never "fixed"
  assert.match(all, /Overlap Old \u2192 Gone: 50 ms \u2192 not checked now \(select Old \u2192 Gone\)/);
  assert.doesNotMatch(all, /\u2713 Overlap Old/);
  assert.match(all, /BEFORE( \(\w+\))?: \d+ s ago \u00b7 CLEAR/);   // 1.2.3: the capture names its band
});

test('Grp strip shows only the top problem (one about this track first), readable at 344x161', async () => {
  const { W, strip } = await groupWorld();
  const f = (await W.run(0.5)).at(-1).view1, A = strip.c.A;
  const titles = A.fix.map((p) => p.title), shown = titles.filter((t) => f.texts.some((s) => s.includes(t.slice(0, 18))));
  assert.ok(f.texts.some((s) => /^TOP PROBLEM|^NOTHING TO FIX/.test(s)), f.texts.join(' | '));
  assert.ok(shown.length <= 1, 'one problem only: ' + shown.join(', '));
  if (A.fix.length) {
    const mine = A.fix.find((p) => p.tracks.includes('Bass'));
    if (mine) assert.ok(f.texts.some((s) => s.includes(mine.title.slice(0, 18))), 'a problem about this track first');
    for (const s of f.texts) assert.ok(s.length * 6 <= 344, `fits the strip: "${s}"`);
  }
});
