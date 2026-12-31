// Spektra 1.2.3: captures are tied to their band; tuning verdicts follow What to fix everywhere; the
// strip's partly-checked panel is neutral. Each test fails on 1.2.2. SPEKTRA_DIST=<dir> runs another build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kick, bass, F1 } from './lib/lab.mjs';
import { makeWorld } from './lib/world.mjs';

async function world(kickFn, bassFn, warm = 6) {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kickFn);
  W.spektra('202', { name: 'Bass', index: 1 }, bassFn || ((tb, ph, pos) => 0.5 * bass(() => 0, 1.2)(tb, ph, Math.floor(pos))));
  const v = W.groupView({ name: 'Kick', index: 0 }), strip = W.groupView({ name: 'Bass', index: 1 }, 1, [344, 161]);
  strip.c.selfid('202');
  await W.run(warm);
  return { W, v, strip };
}
// colour of every fill/stroke source and string drawn in one paint
function paintLog(v) {
  const log = [], rgba0 = v.c.rgba, text0 = v.c.text;
  let cur = null;
  v.c.rgba = (c, a) => { cur = { c: Array.from(c).slice(0, 3), a }; log.push({ rgba: cur }); return rgba0(c, a); };
  v.c.text = (s, x, y) => { log.push({ s: String(s), c: cur && cur.c }); return text0(s, x, y); };
  try { v.c.paint(); } finally { v.c.rgba = rgba0; v.c.text = text0; }
  return log;
}
const same = (a, b) => a && b && a.every((x, i) => Math.abs(x - b[i]) < 1e-6);

test('a capture is tied to its band: after switching band, pair checks show no \u2713 fixed and no before value', async () => {
  const stab = (tb) => 0.6 * kick(F1, 0.008, 0.05)(tb) + 0.3 * Math.sin(2 * Math.PI * 180 * tb) * Math.exp(-tb / 0.15);
  const { W, v } = await world(stab);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' }); await W.run(1.2);
  assert.ok(v.c.A.fix.some((p) => p.kind === 'tuning'), 'tuning problem in Sub');
  v.c.toggleCapture();
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'full' }); await W.run(1);
  const all = (await W.run(0.3)).at(-1).view0.texts.join(' ');
  assert.doesNotMatch(all, /\u2713 (Tuning|Overlap|Handover|Layers|Clash)/);
  assert.match(all, /Tuning Kick \u2192 Bass: \d+ c \u2192 not checked now \(switch to Sub\)/);
  for (const p of v.c.A.fix.filter((x) => x.kind !== 'mono')) assert.ok(!all.includes(p.value + '  (before'), `${p.kind} shows a before value from another band`);
  assert.match(all, /BEFORE \(Sub\)/);
});

const varying = (tb, ph, pos) => 0.4 * bass(() => 0, 1.2)(tb, ph, Math.floor(pos)) * Math.sin(Math.floor(pos) * 2.3 + 0.4);
test('when tuning is not judged, the header pill, Pair card and PITCH tab are neutral too', async () => {
  const { W, v } = await world((tb) => 0.4 * kick(F1, 0.008, 0.02)(tb), varying, 8);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' }); await W.run(1.5);
  const cv = v.c.A.coverage, t = cv.checks.find((c) => c.kind === 'tuning');
  assert.ok(t && !t.judged, 'tuning not judged here');
  assert.ok(v.c.A.pair.tuning, 'a tuning reading exists (the case that was coloured)');
  const pal = v.c.pal, verdict = [pal.v.ok, pal.v.warn, pal.v.bad];
  let log = paintLog(v);
  const pill = log.find((e) => /^TUNE/.test(e.s || ''));
  assert.ok(pill && pill.s === 'TUNE n/a', pill && pill.s);
  assert.ok(!verdict.some((c) => same(pill.c, c)), 'pill colour neutral');
  v.c.tab('pair', 'pair'); log = paintLog(v);
  const row = log.find((e) => /c apart/.test(e.s || '') && /F1|G|—/.test(e.s || ''));
  assert.ok(row && !verdict.some((c) => same(row.c, c)), 'Pair card pitch row neutral: ' + (row && row.s));
  v.c.tab('waves', 'pitch'); log = paintLog(v);
  const ti = log.findIndex((e) => /^PITCH OVER TIME/.test(e.s || '')), chip = log.slice(ti + 1).find((e) => /^(OK|CHECK|FIX|N\/A)$/.test(e.s || ''));
  assert.ok(chip && chip.s === 'N/A', 'PITCH card chip: ' + (chip && chip.s));
  assert.ok(!log.some((e) => /tuning and phase use these tail notes/.test(e.s || '')));
});

test('the strip\'s "partly checked" panel is filled once, in the neutral colour', async () => {
  const { W, strip } = await world((tb) => 0.4 * kick(F1, 0.008, 0.02)(tb), varying, 8);
  strip.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' }); await W.run(1.5);
  const log = paintLog(strip), pal = strip.c.pal;
  assert.ok(log.some((e) => e.s === 'NOTHING FOUND, PARTLY CHECKED'), 'partly checked state');
  const fills = log.filter((e) => e.rgba && Math.abs(e.rgba.a - 0.13) < 1e-9);
  assert.equal(fills.length, 1, 'one panel fill');
  assert.ok(same(fills[0].rgba.c, pal.v.part) && !same(fills[0].rgba.c, pal.v.ok), 'neutral, not green');
});
