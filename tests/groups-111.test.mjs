// Spektra 1.1.1 display fixes: the PITCH, TIME-FREQ and WAVE views count time from the lead's hit
// (as their titles say), and withheld phase advice is shown in a neutral colour, not as a pass.
// Run against an older build with SPEKTRA_DIST=<folder with spektra*.js>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kick, bass, F1 } from './lib/lab.mjs';
import { makeWorld, kick as wKick, bass as wBass } from './lib/world.mjs';

async function world(kickFn = wKick, bassFn = wBass) {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kickFn);
  W.spektra('202', { name: 'Bass', index: 1 }, bassFn);
  const big = W.groupView({ name: 'Kick', index: 0 }), strip = W.groupView({ name: 'Bass', index: 1 }, 1, [344, 161]);
  strip.c.selfid('202');
  await W.run(6);
  big.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' });
  await W.run(1.5);
  return { W, big, strip };
}
// colour of every string drawn in one paint (rgba is looked up at call time, so it can be wrapped)
function paintColours(v) {
  const seen = [], rgba0 = v.c.rgba, text0 = v.c.text;
  let cur = null;
  v.c.rgba = (c, a) => { cur = Array.from(c).slice(0, 3); return rgba0(c, a); };
  v.c.text = (s, x, y) => { seen.push({ s: String(s), c: cur }); return text0(s, x, y); };
  try { v.c.paint(); } finally { v.c.rgba = rgba0; v.c.text = text0; }
  return seen;
}
const same = (a, b) => a && b && a.every((x, i) => Math.abs(x - b[i]) < 1e-6);

test('PITCH, TIME-FREQ and WAVE: 0 ms on the time axis is the lead\'s hit, and the lead\'s settle time is on that axis', async () => {
  const { W, big } = await world(kick(F1, 0.025, 0.12), bass(() => 0, 1.2));
  const P = big.c.A.pair;
  assert.ok(P.leadOnsetMs <= 0 && P.leadOnsetMs > -0.25 * big.c.A.beatMs, `onset ${P.leadOnsetMs} ms before the peak`);
  assert.ok(Math.abs(P.curveA.offsetMs + 3 - P.leadOnsetMs) < 1e-6, 'the pitch curve starts 3 ms before the hit');
  const wave = (await W.run(0.2)).at(-1).view0.texts;
  assert.ok(wave.includes('0 ms = Kick hit'), 'WAVE: ' + wave.filter((s) => / ms$/.test(s)).join(' | '));
  big.c.tab('waves', 'pitch'); big.c.tab('clash', 'tf');
  const tx = (await W.run(0.2)).at(-1).view0.texts;
  assert.equal(tx.filter((s) => s === '0 ms = Kick hit').length, 2, 'PITCH and TIME-FREQ both start their axis at the hit');
  const ticks = tx.filter((s) => /^-?\d+ ms$/.test(s)).map((s) => parseInt(s, 10));
  assert.ok(ticks.length && ticks.every((t) => t >= 0), 'no tick is negative (1.1.0 counted from the Sub peak): ' + ticks.join(', '));
  const m = tx.map((s) => /within 20 c at (\d+) ms/.exec(s)).find(Boolean);
  assert.ok(m, 'lead settle text: ' + tx.join(' | '));
  assert.equal(+m[1], Math.round(P.curveA.offsetMs + P.curveA.settleMs - P.leadOnsetMs));
  const all = tx.join(' ');
  assert.match(all, /onset at \d+ ms, from ~\d+ Hz; within 20 c \d+ ms later/, 'compare: settle time from its own onset');
});

test('withheld phase advice is neutral in the header pill, the Pair card and the Grp strip, not green', async () => {
  const { big, strip } = await world(kick(F1, 0.025, 0.02), bass(() => 0, 1.2));      // kick still falling
  const P = big.c.A.pair, pal = big.c.pal;
  assert.ok(P.phase.withheld, 'phase advice is withheld here');
  if (big.c.view && big.c.view.pair) big.c.tab('pair', 'pair');      // 1.2.0: the Pair card is the second tab
  const B = paintColours(big), S = paintColours(strip);
  const pill = B.find((t) => /^PHASE n\/a/.test(t.s)), row = B.find((t) => /no phase advice/.test(t.s) && /falling/.test(t.s)), tile = S.find((t) => t.s === 'PHASE');
  // 1.2.0: the strip shows its top problem instead of tiles; withheld phase advice is never a problem
  if (!tile && strip.c.A.fix) assert.ok(!strip.c.A.fix.some((p) => p.kind === 'phase'), 'withheld phase advice is not listed as a problem');
  for (const [name, t, p] of [['pill', pill, pal], ['Pair row', row, pal]].concat(tile || !strip.c.A.fix ? [['Grp tile', tile, strip.c.pal]] : [])) {
    assert.ok(t, name + ' drawn');
    assert.ok(!same(t.c, p.v.ok) && !same(t.c, p.v.warn) && !same(t.c, p.v.bad), `${name} drawn in a verdict colour: ${t.c}`);
  }
  // advice that is given keeps its verdict colour
  const { big: b2 } = await world(kick(F1, 0.008, 0.12), bass(() => 0, 1.2));
  const given = paintColours(b2).find((t) => /^PHASE \d+/.test(t.s));
  assert.ok(given && same(given.c, b2.c.pal.v[b2.c.A.pair.phase.verdict]));
});
