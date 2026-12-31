// Spektra Groups analysis tests (run: node --test tests/group.test.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGroups } from './load-groups.mjs';

const { G, F, S } = loadGroups();

function mixed(params = {}, bars = 8) {
  const m = new F.Mix(48000);
  Object.assign(m.p, params);
  while (m.bar() < bars) m.render(1024);
  return m;
}
const run = (params, opts = {}) => G.analyse(mixed(params).members, Object.assign({ lead: 'Kick', compare: 'Bass', band: 'sub', key: 5 }, opts));
const cents = (a, b) => 1200 * Math.log2(a / b);

test('pitch(): decaying sub sine is measured within 2 cents', () => {
  const sr = 9900, f = F.F1 * Math.pow(2, 4 / 1200), x = new Float64Array(2048);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin(2 * Math.PI * f * i / sr + 0.7) * Math.exp(-i / sr / 0.045);
  const p = G.pitch(x, sr, 0, 900, 30, 160);
  assert.ok(Math.abs(cents(p.f, f)) < 2, `${cents(p.f, f).toFixed(2)} c`);
});

test('pair Kicks → Bass: both on F1 (±6 c), long tail flagged as overlap, they take turns', () => {
  const P = run().pair;
  assert.equal(P.noteA.name, 'F1'); assert.equal(P.noteB.name, 'F1');
  assert.ok(Math.abs(cents(P.pitchA, F.F1 * Math.pow(2, 4 / 1200))) < 6, `lead ${P.noteA.cents} c`);
  assert.ok(Math.abs(cents(P.pitchB, F.F1 * Math.pow(2, -2 / 1200))) < 6, `compare ${P.noteB.cents} c`);
  assert.equal(P.tuning.verdict, 'ok');
  assert.ok(P.handover.overlapMs > 15, `overlap ${P.handover.overlapMs}`);
  assert.equal(P.handover.verdict, 'bad');
  assert.ok(P.envR < -0.3, `env r ${P.envR}`);
  assert.equal(P.relation, 'take turns');
});

test('short lead tail clears the handover', () => {
  const P = run({ kickTailMs: 85 }).pair;
  assert.ok(P.handover.overlapMs <= 5, `overlap ${P.handover.overlapMs}`);
  assert.equal(P.handover.verdict, 'ok');
});

test('detuned compare is flagged', () => {
  const P = run({ bassTune: 45 }).pair;
  assert.ok(Math.abs(P.tuning.centsApart + 41) < 8, `apart ${P.tuning.centsApart}`);
  assert.notEqual(P.tuning.verdict, 'ok');
});

test('handover phase follows the compare start phase (180° apart)', () => {
  const a = run({ bassPhase: 0 }).pair.phase.deg, b = run({ bassPhase: 180 }).pair.phase.deg;
  let d = Math.abs(a - b) % 360; if (d > 180) d = 360 - d;
  assert.ok(Math.abs(d - 180) < 12, `a ${a.toFixed(1)} b ${b.toFixed(1)}`);
});

test('applying the suggested fixes turns every verdict OK', () => {
  const A = run({ kickTailMs: 85, bassPhase: 180, atmosStereoSub: false });
  const v = { handover: A.pair.handover.verdict, tuning: A.pair.tuning.verdict, phase: A.pair.phase.verdict, mono: A.mono.verdict };
  assert.deepEqual(v, { handover: 'ok', tuning: 'ok', phase: 'ok', mono: 'ok' }, JSON.stringify(v));
});

test('mono sub: stereo pad sub is flagged by name, mono tracks pass, hats have no sub', () => {
  const A = run();
  const by = Object.fromEntries(A.members.map((m) => [m.id, m]));
  assert.equal(by.Atmos.mono.verdict, 'bad');
  assert.equal(A.mono.name, 'Atmospherics');
  assert.equal(by.Kick.mono.verdict, 'ok');
  assert.equal(by.Highs.mono.hasSub, false);
  assert.equal(run({ atmosStereoSub: false }).mono.verdict, 'ok');
});

test('no fixed roles: any pair works, defaults pick the two loudest, matrix is symmetric', () => {
  const m = mixed();
  const rev = G.analyse(m.members, { lead: 'Bass', compare: 'Kick', band: 'sub' });
  assert.equal(rev.lead, 'Bass'); assert.equal(rev.compare, 'Kick');
  assert.ok(rev.pair && !rev.pair.silent);
  const auto = G.analyse(m.members, { band: 'full' });
  assert.ok(auto.lead && auto.compare && auto.lead !== auto.compare);
  const A = G.analyse(m.members, { band: 'sub' }), N = A.members.length, ix = Object.fromEntries(A.members.map((x, i) => [x.id, i]));
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (i !== j) assert.ok(Math.abs(A.matrix[i][j].r - A.matrix[j][i].r) < 1e-9);
  assert.ok(A.matrix[ix.Kick][ix.Bass].r < -0.3, 'kick/bass take turns in the matrix');
});

test('waveform cross-correlation finds a layered copy that is inverted and 2 ms late', () => {
  const sr = 48000, spb = sr * 60 / 145, n = Math.round(spb * 12), lag = Math.round(0.002 * sr);
  const a = new G.Publisher('Layer A', sr), b = new G.Publisher('Layer B', sr);
  const kick = (t) => (t < 0 ? 0 : Math.sin(2 * Math.PI * (55 * t + 2 * (1 - Math.exp(-t / 0.01)))) * Math.exp(-t / 0.08));
  const L1 = new Float32Array(n), L2 = new Float32Array(n), ph = new Float64Array(n), bt = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const pos = i / spb, beat = Math.floor(pos), t = (pos - beat) * spb / sr;
    ph[i] = pos - beat; bt[i] = beat;
    L1[i] = kick(t); L2[i] = -kick(t - lag / sr);
  }
  a.process(L1, L1, ph, bt, n, spb); b.process(L2, L2, ph, bt, n, spb);
  const W = G.analyse([{ id: 'a', name: 'A', pub: a }, { id: 'b', name: 'B', pub: b }], { lead: 'a', compare: 'b', band: 'low' }).pair.wave;
  assert.ok(W.r < -0.8, `r ${W.r}`);
  assert.ok(Math.abs(Math.abs(W.lagMs) - 2) < 0.3, `lag ${W.lagMs}`);
  assert.match(W.fix, /flip polarity/); assert.match(W.fix, /delay/);
  assert.notEqual(W.verdict, 'ok');
});

test('group store: a published member round-trips through the flat buffer layout', () => {
  const m = mixed({}, 6), pub = m.pubs.Bass;
  const flat = S.serialize(pub), back = S.deserialize(flat);
  assert.equal(flat.length, S.FRAMES);
  assert.equal(back.beats, pub.beats);
  assert.ok(Math.abs(back.beatSec - pub.beatSec) < 1e-6);
  for (const k of ['sub', 'side', 'low', 'full']) for (let i = 0; i < G.SLOTS; i += 7) assert.ok(Math.abs(back.ms[k][i] - pub.ms[k][i]) <= 1e-6 * Math.abs(pub.ms[k][i]) + 1e-30);
  for (const k of ['sub', 'low', 'full']) for (let i = 0; i < G.WN; i += 97) assert.ok(Math.abs(back.waves[k][i] - pub.waves[k][i]) < 1e-6);
  assert.equal(back.bars.length, pub.bars.length);
  assert.equal(back.bars.at(-1).bar, pub.bars.at(-1).bar);
  const A1 = G.analyse(m.members, { lead: 'Kick', compare: 'Bass' });
  const A2 = G.analyse(m.members.map((x) => ({ ...x, pub: S.deserialize(S.serialize(x.pub)) })), { lead: 'Kick', compare: 'Bass' });
  // float32 storage may move a threshold crossing by at most one beat slot
  assert.ok(Math.abs(A1.pair.handover.overlapMs - A2.pair.handover.overlapMs) <= A1.slotMs + 1e-6);
});
