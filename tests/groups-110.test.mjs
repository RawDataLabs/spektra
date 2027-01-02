// Spektra 1.1.0 regressions (site/guide/kick-bass.html section 10, gaps 2, 8 and 9): kick pitch over
// time, attack and click, the time-frequency view, plus the 1.0.6 display fixes (matrix vs Pair card
// envelope r, phase advice that always keeps its direction).
// Run against an older build with SPEKTRA_DIST=<folder with spektra*.js>; the mixed-version test
// needs SPEKTRA_OLD=<folder with an older dist's spektra.js> and is skipped without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { srcPath, readSrc } from './lib/src.mjs';
import vm from 'node:vm';
import { loadCore, member, kick, bass, pair, F1 } from './lib/lab.mjs';
import { makeWorld, kick as wKick, bass as wBass } from './lib/world.mjs';

const DIST = process.env.SPEKTRA_DIST;
const G = loadCore(DIST ? `${DIST}/spektra-groups.js` : srcPath('group-core.js'));
const cents = (a, b) => 1200 * Math.log2(a / b);
const semi = (n) => F1 * Math.pow(2, n / 12);
const B = member(G, 'b', 'Bass', bass(() => 0, 1.2));
const kp = (tS, tD, f = F1, b = B) => pair(G, member(G, 'k', 'Kick', kick(f, tS, tD)), b);
const clicky = (lvl, fadeS = 0) => { const k = kick(); return (tb) => (fadeS ? Math.min(1, tb / fadeS) : 1) * k(tb) + (tb < 0.006 ? lvl * Math.sin(2 * Math.PI * 4000 * tb) * Math.exp(-tb / 0.002) : 0); };

// ------------------------------------------------------------------ gap 2: kick pitch over time
test('gap 2: a slow sweep (25 ms) reads its tail note, not +14 to +39 c', () => {
  for (const tD of [0.06, 0.08, 0.12]) {
    const P = kp(0.025, tD);
    assert.equal(P.noteA.name, 'F1');
    assert.ok(Math.abs(cents(P.pitchA, F1)) <= 5, `decay ${tD * 1000} ms: ${cents(P.pitchA, F1).toFixed(1)} c`);
    assert.equal(P.tuning.verdict, 'ok');
  }
  const Gs = kp(0.025, 0.12, semi(3), member(G, 'b', 'Bass', bass(() => 3)));
  assert.equal(Gs.noteA.name, 'G#1'); assert.ok(Math.abs(Gs.noteA.cents) <= 5);
});

test('gap 2: a kick whose pitch never settles reads "still falling", with no note and no phase advice', () => {
  const P = kp(0.025, 0.02);
  assert.equal(P.noteA, undefined, 'no note (1.0.5/1.0.6 said G#1 -23 c)');
  assert.equal(P.fallingA, true);
  assert.ok(P.curveA.pts.length >= 3 && !P.curveA.tail);
  assert.match(P.phase.withheld, /Kick's pitch is still falling/);
  assert.equal(P.tuning, undefined);
});

test('gap 2: short kicks get a note where 2+ settled cycles exist', () => {
  for (const [tS, tD] of [[0.008, 0.015], [0.004, 0.015], [0.008, 0.019]]) {
    const P = kp(tS, tD);
    assert.ok(P.noteA, `sweep ${tS * 1000} / decay ${tD * 1000} ms: no note`);
    assert.ok(Math.abs(cents(P.pitchA, F1)) <= 5, `${cents(P.pitchA, F1).toFixed(1)} c`);
  }
});

test('gap 2: the curve starts high, settles, and a slower sweep settles later', () => {
  const fast = kp(0.008, 0.12).curveA, slow = kp(0.025, 0.12).curveA;
  assert.ok(fast.start > 120 && slow.start > 120, `start ${fast.start.toFixed(0)} / ${slow.start.toFixed(0)} Hz`);
  assert.ok(fast.settleMs > 30 && fast.settleMs < 90, `fast settles ${fast.settleMs.toFixed(0)} ms`);
  assert.ok(slow.settleMs > fast.settleMs + 40, `slow settles ${slow.settleMs.toFixed(0)} ms`);
  assert.ok(fast.tail.cycles >= 2 && Math.abs(cents(fast.tail.f, F1)) <= 3);
  for (let i = 1; i < fast.pts.length; i++) assert.ok(fast.pts[i].ms > fast.pts[i - 1].ms);
});

// ------------------------------------------------------------------ gap 8: attack and click
test('gap 8: attack time and click level per track, from full-rate audio', () => {
  const at = (fn) => G.attackOf(member(G, 'x', 'X', fn).pub);
  const none = at(kick()), loud = at(clicky(0.3)), soft = at(clicky(0.05)), slow = at(clicky(0, 0.005));
  assert.ok(none.attackMs < 2 && loud.attackMs < 2, `attack ${none.attackMs} / ${loud.attackMs} ms`);
  assert.ok(slow.attackMs > 3.5 && slow.attackMs < 7, `5 ms fade-in: ${slow.attackMs.toFixed(1)} ms`);
  assert.ok(none.clickDb < -35, `no click: ${none.clickDb.toFixed(1)} dB`);
  assert.ok(Math.abs(loud.clickDb - soft.clickDb - 20 * Math.log10(0.3 / 0.05)) < 3, `${loud.clickDb.toFixed(1)} vs ${soft.clickDb.toFixed(1)} dB`);
  assert.equal(at((tb, ph, b, t) => 0.3 * Math.sin(2 * Math.PI * 55 * t)).sustained, true);
  const P = pair(G, member(G, 'k', 'Kick', clicky(0.3)), B, 'full');
  assert.ok(P.attack.a.clickDb > -20 && P.clash.range[1] > 4000, `Full range to ${P.clash.range[1]} Hz`);
});

test('layout: minor 3 adds the fine envelopes after the 1.0.6 data; a 1.0.6-sized buffer still reads', () => {
  const c = vm.createContext({ Math, JSON, Array, Object, String, Number, Float32Array, Float64Array, Date, isFinite, module: { exports: {} } });
  vm.runInContext(readFileSync(DIST ? `${DIST}/spektra-groups.js` : srcPath('group-core.js'), 'utf8') + (DIST ? '' : readSrc('group-store.js')), c);
  const St = c.SpektraStore, M = member(c.SpektraGroup, 'k', 'Kick', clicky(0.3));
  const a = St.serialize(M.pub), p = St.deserialize(a);
  assert.ok(p.minor >= 3 && p.minor === St.MINOR);
  assert.equal(a.length, St.FRAMES);
  assert.ok(p.fine && Math.abs(p.fine.click[100] - M.pub.fine.click[100]) <= 1e-6 * Math.max(1e-9, M.pub.fine.click[100]) + 1e-12);
  const old = a.slice(0, St.FRAMES - 2 * c.SpektraGroup.FINE - (St.MINOR >= 4 ? 4 : 0) - (St.MINOR >= 5 ? 4 : 0)); old[9] = 2;   // what a 1.0.6 device publishes
  const q = St.deserialize(old);
  assert.equal(q.minor, 2); assert.ok(q.notes && !q.fine);
});

// ------------------------------------------------------------------ gap 9: time-frequency
test('gap 9: the time-frequency picture shows the kick sweep falling onto its tail note', () => {
  const P = kp(0.008, 0.12), T = G.timeFreq(P.view.a, 4096 / (60 / 145), 2.5);
  assert.ok(T.frames > 150 && T.bins === 40);
  assert.ok(P.view.startMs < P.curveA.offsetMs, 'the view starts before the kick\'s onset');
  const peakF = (ms) => { const fr = Math.round((ms - P.view.startMs) / T.hopMs); let b = 0; for (let i = 1; i < T.bins; i++) if (T.data[fr * T.bins + i] > T.data[fr * T.bins + b]) b = i; return T.freqs[b]; };
  const on = P.curveA.offsetMs;
  assert.ok(peakF(on + 6) > 80, `early ${peakF(on + 6).toFixed(0)} Hz`);
  assert.ok(Math.abs(cents(peakF(on + 150), F1)) < 300, `late ${peakF(on + 150).toFixed(0)} Hz`);
});

async function groupWorld(oldBass = false) {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, wKick);
  W.spektra('202', { name: 'Bass', index: 1 }, wBass, 1, oldBass ? process.env.SPEKTRA_OLD : null);
  const v = W.groupView({ name: 'Kick', index: 0 });
  await W.run(6);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' });
  if (v.c.view && v.c.view.pair) v.c.tab('pair', 'pair');      // 1.2.0: the Pair card is the second tab ("What to fix" first)
  const f = await W.run(1.5);
  return { W, v, f: f.at(-1).view0 };
}

test('gap 9 + gap 2 views: PITCH and TIME-FREQ tabs draw, and the picture is computed only while shown', async () => {
  const { W, v } = await groupWorld();
  assert.equal(v.c.A.pair.tf, undefined, 'nothing computed while hidden');
  v.c.tab('waves', 'pitch'); v.c.tab('clash', 'tf');
  const f = (await W.run(0.5)).at(-1).view0, all = f.texts.join('\n');
  assert.ok(v.c.A.pair.tf && v.c.A.pair.tf.a.frames > 0);
  assert.match(all, /PITCH OVER TIME/); assert.match(all, /TIME.FREQUENCY/);
  assert.match(all, /tail [A-G]#?\d [+−-]\d+c|still falling|no steady tail/);
});

// ------------------------------------------------------------------ display fixes
test('matrix and Pair card show the same envelope r for the selected pair', async () => {
  const P = G.analyse([member(G, 'k', 'Kick', kick()), B, member(G, 'h', 'Hats', (tb) => Math.sin(2 * Math.PI * 3000 * tb) * 0.05 * Math.exp(-tb / 0.02))], { lead: 'k', compare: 'b', band: 'sub' });
  assert.ok(Math.abs(P.matrix[0][1].r - P.pair.envR) < 1e-9, `matrix ${P.matrix[0][1].r.toFixed(3)} vs pair ${P.pair.envR.toFixed(3)}`);
  const { v, f } = await groupWorld();
  const A = v.c.A, i = A.members.findIndex((m) => m.id === A.lead), j = A.members.findIndex((m) => m.id === A.compare);
  assert.ok(Math.abs(A.matrix[i][j].r - A.pair.envR) < 1e-9, 'after the UI smoothing too');
  assert.ok(f.texts.some((s) => s === (A.pair.envR >= 0 ? '+' : '−') + Math.abs(A.pair.envR).toFixed(2)) || f.texts.some((s) => s.includes(A.pair.envR.toFixed(1))));
});

test('phase advice keeps its direction at any width (no "move Bass 2.5 ms e…")', async () => {
  const { v } = await groupWorld();
  for (const ph of [{ deg: -78, fix: "move Bass 2.5 ms earlier (at 87 Hz, Kick's 2nd harmonic)", track: 'Bass', shiftMs: -2.5 },
                    { deg: 95, fix: 'delay Bass 4.1 ms', track: 'Bass', shiftMs: 4.1 }, { deg: 170, fix: 'flip polarity of Bass', track: 'Bass', shiftMs: 7 }]) {
    for (let w = 50; w <= 400; w += 10) {
      const s = v.c.fitFirst(v.c.phaseShort(ph), w);
      assert.match(s, ph.shiftMs < 0 && ph.deg > -135 ? /earlier/ : (/flip/.test(ph.fix) ? /flip/ : /later|delay/), `width ${w}: "${s}"`);
      assert.ok(!s.endsWith('…') || w < 60, `width ${w}: "${s}"`);
    }
  }
});

test('mixed versions: an older Spektra in a 1.1.0 group is analysed and asked to update for attack and click', { skip: !process.env.SPEKTRA_OLD }, async () => {
  const { f } = await groupWorld(true);
  assert.equal(f.members, 2);
  assert.ok(!f.waitingScreen && !/waiting/.test(f.header));
  assert.ok(f.texts.some((s) => /update Spektra on Bass \(2\.1\.0\+\) to see attack and click/.test(s)), f.texts.join(' | '));
});
