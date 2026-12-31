// Spektra 1.0.6 regressions (site/guide/kick-bass.html section 10, gaps 4-7): changing notes,
// octave and 2nd-harmonic phase, every transition in the beat, consistent labels, mixed versions.
// Run against an older build with SPEKTRA_DIST=<folder with spektra*.js and *.amxd>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCore, member, kick, bass, pair, F1 } from './lib/lab.mjs';
import { makeWorld, kick as wKick, bass as wBass } from './lib/world.mjs';

const DIST = process.env.SPEKTRA_DIST;
const G = loadCore(DIST ? `${DIST}/spektra-groups.js` : new URL('../src/shared/group-core.js', import.meta.url).pathname);
const K = member(G, 'k', 'Kick', kick());
const cents = (a, b) => 1200 * Math.log2(a / b);

// ------------------------------------------------------------------ gap 5: notes that change
test('gap 5: a bass alternating F1 / G#1 (per 16th or per beat) is not given a blended note', () => {
  for (const pat of [(b, q) => (q % 2 ? 0 : 3), (b) => (b % 2 ? 3 : 0)]) {
    const P = pair(G, K, member(G, 'b', 'Bass', bass(pat)));
    assert.ok(P.notes && P.notes.b && P.notes.b.changes, 'note change detected');
    assert.deepEqual(Array.from(P.notes.b.notes, (n) => n.name).sort(), ['F1', 'G#1']);
    assert.equal(P.noteB, undefined, 'no single bass note shown');
    assert.equal(P.tuning, undefined, 'no tuning verdict from a blend');
    assert.match(P.phase.fix, /notes change/);
  }
});

test('gap 5: one colour note per bar reads as the main note (not ~15 c flat); a steady bass is not flagged', () => {
  const P = pair(G, K, member(G, 'b', 'Bass', bass((b, q) => (b % 4 === 3 && q === 3 ? 3 : 0))));
  assert.ok(P.notes.b.changes);
  assert.equal(P.noteB.name, 'F1');
  assert.ok(P.noteB.main && Math.abs(cents(P.pitchB, F1)) < 5, `main note ${P.pitchB.toFixed(2)} Hz`);
  const S = pair(G, K, member(G, 'b', 'Bass', bass(() => 0, 0.6)));
  assert.equal(S.notes.b.changes, false);
  assert.ok(Math.abs(cents(S.pitchB, F1)) < 5);
  assert.ok(!S.notes.a.changes, 'the kick (one hit per beat) is not flagged');
});

// ------------------------------------------------------------------ gap 4: octave and 2nd harmonic
test('gap 4: a bass an octave above the kick is phase-checked at the shared frequency', () => {
  const Kh = member(G, 'k', 'Kick', kick(F1, 0.008, 0.12, -12));
  const P = pair(G, Kh, member(G, 'b', 'Bass', bass(() => 12, 0.7)), 'low');
  assert.equal(P.tuning.verdict, 'ok');
  assert.notEqual(P.phase.deg, null, P.phase.fix);
  assert.match(P.phase.fix, /2nd harmonic/);
  if (Math.abs(P.phase.deg) > 60 && Math.abs(P.phase.deg) < 135) {
    const P2 = pair(G, Kh, member(G, 'b', 'Bass', bass(() => 12, 0.7, null, P.phase.shiftMs)), 'low');
    assert.ok(Math.abs(P2.phase.deg) < 20, `after the move: ${P2.phase.deg.toFixed(1)} deg`);
  }
  const P3 = pair(G, K, member(G, 'b', 'Bass', bass(() => 12, 0.7)), 'low');      // kick with no 2nd harmonic
  assert.match(P3.phase.fix, /little energy at 87 Hz.*barely interact/);
});

test('gap 4: the 2nd harmonic is checked against the proposed move, and the prediction holds', () => {
  let checked = 0;
  const Kh = member(G, 'k', 'Kick', kick(F1, 0.008, 0.12, -10));
  for (const phi of [1.0, 1.6, 2.2, 4.0, 4.6]) {
    const P = pair(G, Kh, member(G, 'b', 'Bass', bass(() => 0, phi, -10)), 'low');
    if (!P.phase || P.phase.deg === null || !P.phase.h2 || P.phase.h2.weak) continue;
    assert.ok(['same', 'helps', 'hurts', 'neutral'].includes(P.phase.h2.effect));
    if (P.phase.shiftMs !== undefined && Math.abs(P.phase.deg) > 60 && Math.abs(P.phase.deg) < 135) {
      const P2 = pair(G, Kh, member(G, 'b', 'Bass', bass(() => 0, phi, -10, P.phase.shiftMs)), 'low');
      const d = Math.abs(((P2.phase.h2.deg - P.phase.h2.afterDeg + 540) % 360) - 180);
      assert.ok(d < 20, `predicted ${P.phase.h2.afterDeg.toFixed(0)}, measured ${P2.phase.h2.deg.toFixed(0)}`);
      checked++;
    }
  }
  assert.ok(checked >= 1);
  const W = pair(G, K, member(G, 'b', 'Bass', bass(() => 0, 1.6)), 'low');           // pure sines: nothing at 2f
  assert.ok(W.phase.h2 && W.phase.h2.weak);
});

// ------------------------------------------------------------------ gap 6: every transition
test('gap 6: every transition in the beat is checked, and agrees with the main handover', () => {
  for (const tauD of [0.04, 0.12]) {
    const P = pair(G, member(G, 'k', 'Kick', kick(F1, 0.008, tauD)), member(G, 'b', 'Bass', bass()));
    const L = Array.from(P.transitions.list), kinds = L.map((t) => t.from + '>' + t.to).sort();
    assert.deepEqual(kinds, ['Bass>Bass', 'Bass>Bass', 'Bass>Kick', 'Kick>Bass']);
    const main = L.find((t) => t.from === 'Kick' && t.to === 'Bass');
    assert.ok(Math.abs(main.overlapMs - P.handover.overlapMs) < 0.01);
    assert.ok(Math.abs(main.sumDb - P.sum.handoverDb) < 0.01);
    assert.ok(L.includes(P.transitions.worst));
    if (tauD === 0.12) assert.equal(P.transitions.worst, main, 'the long kick tail is the worst');
  }
  // the last bass note running into the next kick is found
  const late = pair(G, K, member(G, 'b', 'Bass', (tb, ph, beat) => {          // last note rings on past the next beat
    const q16 = (60 / 145) / 4, q = Math.floor(tb / q16);
    if (q < 1) { if (beat === 0) return 0; const tn = tb + q16; return Math.sin(2 * Math.PI * F1 * tn) * Math.exp(-tn / 0.5) * 0.5; }
    const tn = tb - q * q16; return Math.sin(2 * Math.PI * F1 * tn) * Math.exp(-tn / (q === 3 ? 0.5 : 0.06)) * 0.5;
  }));
  const bk = late.transitions.list.find((t) => t.from === 'Bass' && t.to === 'Kick');
  assert.ok(bk && bk.overlapMs > 15 && bk.verdict === 'bad', `Bass -> Kick ${bk && bk.overlapMs}`);
});

// ------------------------------------------------------------------ gap 7: labels + the UI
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

test('gap 7: the Group window labels the four measures distinctly, with hover explanations', async () => {
  const { W, v, f: f0 } = await groupWorld();
  if (v.c.view && v.c.view.pair) v.c.tab('pair', 'pair');      // 1.2.0: "What to fix" is the default tab
  const f = v.c.view && v.c.view.pair ? (await W.run(0.4)).at(-1).view0 : f0;
  const all = f.texts.join('\n');
  assert.match(all, /envelope r [−-]?\d/);
  assert.match(all, /wave r [−-]?\d/);
  assert.doesNotMatch(all, /· r \d\.\d\d/, 'mono check no longer prints an "r"');
  assert.match(all, /S\/M/);
  v.c.onidle(1000, 200);                                        // hover the Pair card's first row
  assert.ok(v.c.tips.some((t) => /envelope r: do two tracks/.test(t.s)));
  assert.ok(v.c.tips.some((t) => /wave r: cross-correlation/.test(t.s)));
  assert.ok(v.c.tips.some((t) => /S\/M: side vs mid/.test(t.s)));
  const meter = DIST ? readFileSync(`${DIST}/spektra.js`, 'utf8') : readFileSync(new URL('../src/spektra/spektra.js', import.meta.url), 'utf8');
  assert.match(meter, /"stereo corr"/);
});

test('mixed versions: a 1.0.5 Spektra in a 1.0.6 group is analysed, and asked to update for note checks', { skip: !process.env.SPEKTRA_OLD }, async () => {
  const { f } = await groupWorld(true);
  assert.equal(f.members, 2);
  assert.ok(!f.waitingScreen && !/waiting/.test(f.header));
  assert.ok(f.texts.some((s) => /update Spektra on Bass/.test(s)), f.texts.join(' | '));
});

test('the reference no longer gives the old "delay x ms" advice', () => {
  const md = readFileSync(new URL('../docs/reference.md', import.meta.url), 'utf8');
  assert.doesNotMatch(md, /suggests \*flip polarity\* or \*delay x ms\*/);
});
