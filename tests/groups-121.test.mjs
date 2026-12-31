// Spektra 1.2.1: corrections to 1.2.0's "What to fix". Headroom is a neutral reading, never a
// problem; level advice lowers every track by the same amount; one wave-r rule for every card;
// coverage names the pair the pair checks cover. Each test fails on 1.2.0.
// Run against another build with SPEKTRA_DIST=<dir>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, member, kick, bass, F1 } from './lib/lab.mjs';
import { makeWorld } from './lib/world.mjs';

const DIST = process.env.SPEKTRA_DIST;
const G = loadCore(DIST ? `${DIST}/spektra-groups.js` : new URL('../src/shared/group-core.js', import.meta.url).pathname);
const kinds = (A) => Array.from(A.fix, (p) => p.kind);
const scaled = (fn, g) => (...a) => g * fn(...a);
const clicky = (k, lvl) => (tb, ...r) => k(tb, ...r) + (tb < 0.006 ? lvl * Math.sin(2 * Math.PI * 4000 * tb) * Math.exp(-tb / 0.002) : 0);
const padFn = (tb, ph, b, t) => 0.3 * Math.sin(2 * Math.PI * 44 * (t === undefined ? b * 60 / 145 + tb : t));   // sustained, same range as the bass

test('headroom is a reading, never a ranked problem or a verdict colour, even for a hot group', () => {
  const A = G.analyse([member(G, 'k', 'Kick', scaled(kick(F1, 0.008, 0.05), 1.5)), member(G, 'b', 'Bass', scaled(bass(() => 0, 1.2), 1.6))], { lead: 'k', compare: 'b' });
  assert.ok(A.headroom.estDb > -3, `hot: ${A.headroom.estDb.toFixed(2)} dBFS`);
  assert.ok(!kinds(A).includes('headroom'), 'not a problem');
  assert.ok(A.headroom.verdict === undefined || A.headroom.verdict === 'na', `verdict ${A.headroom.verdict}`);
});

test('level advice lowers every track by the same N dB: applying it lowers the estimate by N and keeps the balance', () => {
  const k = kick(F1, 0.008, 0.05), b = bass(() => 0, 1.2);
  const an = (g) => G.analyse([member(G, 'k', 'Kick', scaled(k, 1.5 * g)), member(G, 'b', 'Bass', scaled(b, 1.6 * g))], { lead: 'k', compare: 'b' });
  const A = an(1), N = A.headroom.lowerAllDb;
  assert.ok(N > 0, 'advice given for a hot group');
  const B = an(Math.pow(10, -N / 20));
  assert.ok(Math.abs(A.headroom.estDb - N - B.headroom.estDb) < 0.05, `${A.headroom.estDb.toFixed(2)} - ${N} -> ${B.headroom.estDb.toFixed(2)}`);
  assert.ok(B.headroom.estDb <= -6 + 0.05, 'reaches the -6 dBFS end of the rule of thumb');
  assert.equal(B.headroom.lowerAllDb, 0, 'no further advice after applying it');
  const pk = (X) => Object.fromEntries(Array.from(X.headroom.peaks, (p) => [p.name, p.peakDb]));
  assert.ok(Math.abs((pk(A).Kick - pk(A).Bass) - (pk(B).Kick - pk(B).Bass)) < 0.05, 'balance kept');
});

test('one wave-r rule: below |r| 0.5 no polarity or delay advice anywhere, and no verdict colour', () => {
  const A = G.analyse([member(G, 'k', 'Kick', clicky(kick(F1, 0.008, 0.12), 0.25)), member(G, 'b', 'Bass', scaled(bass(() => 0, 1.6), 1.4))], { lead: 'k', compare: 'b' });
  const W = A.pair.wave;
  assert.ok(Math.abs(W.r) >= 0.2 && Math.abs(W.r) < 0.5, `the 1.2.0 case: r ${W.r.toFixed(2)}`);
  assert.doesNotMatch(W.fix, /flip polarity|delay (lead|compare)/);
  assert.match(W.fix, /not a layer of the same sound/);
  assert.notEqual(W.verdict, 'warn'); assert.notEqual(W.verdict, 'bad');
  assert.ok(!kinds(A).includes('wave'));
  const L = G.analyse([member(G, 'k', 'Kick', kick()), member(G, 'b', 'Layer', scaled(kick(), -0.7))], { lead: 'k', compare: 'b', band: 'low' });
  assert.match(L.pair.wave.fix, /flip polarity/, 'a real layer still gets advice');
});

test('coverage: names the pair the pair checks cover, mono on all tracks, and other pairs loud together', () => {
  const A = G.analyse([member(G, 'k', 'Kick', kick(F1, 0.008, 0.02)), member(G, 'b', 'Bass', bass(() => 0, 1.2)), member(G, 'p', 'Pad', padFn)], { lead: 'k', compare: 'b' });
  const cv = A.coverage;
  assert.ok(cv, 'coverage reported');
  assert.equal(cv.pair, 'Kick \u2192 Bass'); assert.equal(cv.monoTracks, 3);
  const others = Array.from(cv.otherLoudPairs, (o) => [o.a, o.b].sort().join('/'));
  assert.ok(others.includes('Bass/Pad'), others.join(', '));
  assert.ok(!others.includes('Bass/Kick'), 'the selected pair is not repeated');
});

async function world(fnK, fnB, extra) {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, fnK);
  W.spektra('202', { name: 'Bass', index: 1 }, fnB);
  if (extra) W.spektra('303', { name: 'Pad', index: 2 }, extra);
  const v = W.groupView({ name: 'Kick', index: 0 }), strip = W.groupView({ name: 'Bass', index: 1 }, 1, [344, 161]);
  strip.c.selfid('202');
  await W.run(6);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' });
  await W.run(1.5);
  return { W, v, strip };
}
const wK = (g) => (tb) => g * kick(F1, 0.008, 0.05)(tb), wB = (g) => (tb, ph, pos) => g * bass(() => 0, 1.2)(tb, ph, Math.floor(pos));

test('Group window and strip: headroom is neutral text with the master-meter check, never "fixed" or the top problem', async () => {
  const { W, v, strip } = await world(wK(1.5), wB(1.6));
  const all = (await W.run(0.3)).at(-1).view0.texts.join(' ');
  assert.match(all, /faders at 0 dB, nothing after Spektra/);
  assert.match(all, /Check the master's peak meter: \u22126 to \u22123 dBFS while mixing \(rule of thumb\)/);
  assert.match(all, /lower every track by the same amount/);
  assert.doesNotMatch(all, /Utility on (Kick|Bass) \(the loudest source\)/);
  v.c.toggleCapture();
  assert.ok(!v.c.fixSnap.problems.some((p) => p.kind === 'headroom'), 'a capture never holds headroom as a problem');
  const top = strip.c.A.fix[0];
  assert.ok(!top || top.kind !== 'headroom');
});

test('Group window: the 1.2.0 wave r -0.21 case shows no WAVE pill and no flip advice', async () => {
  const { W } = await world(clicky(kick(F1, 0.008, 0.12), 0.25), wB(1.4 * 1), null);
  const f = (await W.run(0.3)).at(-1).view0;
  assert.ok(!f.texts.some((s) => /^WAVE r /.test(s)) || Math.abs(W.views[0].c.A.pair.wave.r) >= 0.5, 'no WAVE pill below the layer rule');
  assert.ok(!f.texts.some((s) => /flip polarity \+ delay/.test(s)));
});

test('Group window and strip name what was checked; other loud pairs are pointed to without a fix', async () => {
  const { W, strip } = await world(wK(0.4), wB(0.4), (tb, ph, pos) => 0.3 * Math.sin(2 * Math.PI * 44 * pos * 60 / 145));
  const f = (await W.run(0.3)).at(-1), all = f.view0.texts.join(' '), st = f.view1.texts.join(' ');
  assert.match(all, /Checked Kick \u2192 Bass: [a-z, ]+/);                              // 1.2.2: only the checks judged now
  assert.match(all, /mono sub on \d tracks? with sub/);
  assert.match(all, /Also loud together in the same range \(matrix\): [^.]*Pad/);
  assert.doesNotMatch(all, /WHAT TO FIX \u00b7 NOTHING FOUND(?! FOR)/);
  assert.doesNotMatch(st, /tracks checked: overlap, tuning, phase, layers, mono sub, headroom/);
  if (!strip.c.A.fix.length) assert.match(st, /Kick \u2192 Bass: [a-z, ]+ OK|NOTHING FOUND, PARTLY CHECKED/);
});
