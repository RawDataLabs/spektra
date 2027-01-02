// When PHASE and PITCH have no picture, every card gives the same specific reason per track.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, member, kick, bass, F1, SPB, SR } from './lib/lab.mjs';
import { makeWorld } from './lib/world.mjs';

const DIST = process.env.SPEKTRA_DIST;
const G = loadCore(DIST ? `${DIST}/spektra-groups.js` : new URL('../src/shared/group-core.js', import.meta.url).pathname);
const an = (k, b, band) => G.analyse([member(G, 'k', 'Kick', k), member(G, 'b', 'Bass', b)], { lead: 'k', compare: 'b', band, key: -1 });
const reason = (r, kind) => r.coverage.checks.find((c) => c.kind === kind).reason;
// bass on 16ths 2-4; each note glides to F1 from `from` semitones away (30 ms time constant)
const glideBass = (from, tau = 0.03) => (tb) => {
  const q16 = SPB / 4 / SR, q = Math.floor(tb / q16); if (q < 1 || q > 3) return 0;
  const tn = tb - q * q16, f0 = F1 * Math.pow(2, from / 12);
  return 0.5 * Math.sin(2 * Math.PI * (F1 * tn + (f0 - F1) * tau * (1 - Math.exp(-tn / tau)))) * Math.min(1, tn / 0.002) * Math.exp(-tn / 0.08);
};
const slowKick = kick(F1, 0.09, 0.06);
// high-passed noise following each hit's level (distortion, click or hats layered on the track)
const layered = (f, level, seed) => {
  let x1 = 0, x2 = 0;
  return (tb, ph, b, t) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const x = seed / 4294967296 * 2 - 1, hp = x - 2 * x1 + x2; x2 = x1; x1 = x;
    return f(tb, ph, b, t) + hp * level * Math.exp(-((ph * 4) % 1) * SPB / 4 / SR / 0.08);
  };
};
async function cards(kickFn, bassFn, band) {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kickFn);
  W.spektra('202', { name: 'Bass', index: 1 }, bassFn);
  const v = W.groupView({ name: 'Kick', index: 0 }), texts = async () => (await W.run(0.1)).at(-1).view0.texts.join(' ');
  await W.run(7);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band });
  await W.run(1.2);
  v.c.tab('waves', 'phase'); const phase = await texts();
  v.c.tab('waves', 'pitch'); const pitch = await texts();
  v.c.tab('pair', 'pair'); const pair = await texts();
  return { P: v.c.A.pair, phase, pitch, pair };
}

test('slow kick sweep + gliding bass: both tracks get their own reason, the same one on every check', () => {
  const down = an(slowKick, glideBass(7), 'sub');
  assert.equal(down.pair.phase.withheld, "Kick's pitch is still falling; Bass's pitch is still falling");
  const up = an(slowKick, glideBass(-5), 'sub'), want = "Kick's pitch is still falling; Bass has no steady note (glide or pitch envelope?)";
  assert.equal(up.pair.phase.withheld, want);
  assert.equal(reason(up, 'phase'), want);
  assert.equal(reason(up, 'tuning'), want);
  assert.equal(up.pair.phase.deg, null);
  assert.equal(up.pair.phase.fix, 'no phase advice: no settled note');
  assert.ok(!up.fix.some((f) => /^(phase|tuning)/.test(f.key)), 'nothing to fix is claimed without a reading');
});

test('Full band drowned by noise: "set BAND to Sub", and Sub then has the reading', () => {
  const k = () => layered(kick(), 10, 1), b = () => layered(bass(), 10, 99), full = an(k(), b(), 'full');
  assert.equal(full.pair.phase.withheld, 'no clear cycles in Kick + Bass');
  assert.equal(full.pair.phase.fix, 'no phase advice: set BAND to Sub');
  assert.match(reason(full, 'phase'), /set BAND to Sub$/);
  const sub = an(k(), b(), 'sub').pair;
  assert.equal(sub.noNote, null);
  assert.notEqual(sub.phase.deg, null);
});

test('BAND is not suggested where it cannot help: a falling or gliding note reads the same in Sub and Low', () => {
  for (const band of ['sub', 'low']) assert.equal(an(slowKick, glideBass(-5), band).pair.noNote.hint, null);
});

test('no note in either track is no problem by itself: the pair verdict stays what the other checks say', () => {
  const P = an(slowKick, glideBass(7), 'sub').pair;
  assert.equal(P.handover.verdict, 'ok');
  assert.equal(P.verdict, 'ok');
});

test('PHASE, PITCH and PAIR show the reason, with a row per track in PITCH on every band', async () => {
  const c = await cards(slowKick, glideBass(-5), 'sub');
  assert.match(c.phase, /NO PHASE PICTURE/);
  assert.match(c.phase, /Kick's pitch is still falling; Bass has no steady note/);
  assert.match(c.phase, /open PITCH/);
  assert.doesNotMatch(c.phase, /No clear note for/);
  assert.match(c.pitch, /still falling: \d+ Hz/);
  assert.match(c.pitch, /no steady tail \(\d+ readings\)/);
  assert.match(c.pair, /still falling {2}\/ {2}no steady note/);
  const f = await cards(layered(kick(), 10, 1), layered(bass(), 10, 99), 'full');
  assert.match(f.phase, /Set BAND to Sub/);
  assert.match(f.pitch, /Pitch over time needs BAND Sub or Low/);
  assert.equal(f.pitch.match(/no clear cycles set BAND to Sub/g)?.length, 2, 'one reason row per track');
  assert.match(f.pair, /no clear cycles {2}\/ {2}no clear cycles/);
});
