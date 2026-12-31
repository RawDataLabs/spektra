// Spektra 1.2.2: no false all-clears. "Fixed" only when the same check is judged now and within
// target; checks that weren't judged are named, never shown as OK; mono counts tracks with a sub.
// Each test fails on 1.2.1. Run against another build with SPEKTRA_DIST=<dir>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kick, bass, F1 } from './lib/lab.mjs';
import { makeWorld } from './lib/world.mjs';

const pad = (tb, ph, pos) => 0.3 * Math.sin(2 * Math.PI * 44 * pos * 60 / 145);
async function world({ kickFn, bassFn, extra = pad, warm = 6 } = {}) {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kickFn || ((tb) => 0.6 * kick(F1, 0.008, 0.12)(tb)));
  W.spektra('202', { name: 'Bass', index: 1 }, bassFn || ((tb, ph, pos) => 0.5 * bass(() => 0, 1.2)(tb, ph, Math.floor(pos))));
  if (extra) W.spektra('303', { name: 'Pad', index: 2 }, extra);
  const v = W.groupView({ name: 'Kick', index: 0 }), strip = W.groupView({ name: 'Bass', index: 1 }, 1, [344, 161]);
  strip.c.selfid('202');
  await W.run(warm);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' });
  await W.run(1.5);
  return { W, v, strip };
}
const texts = async (W, sec = 0.3) => { const f = (await W.run(sec)).at(-1); return { win: f.view0.texts.join(' '), strip: f.view1.texts.join(' ') }; };

test('switching to another pair after a capture never shows the captured problem as fixed', async () => {
  const { W, v } = await world();
  assert.ok(v.c.A.fix.some((p) => p.kind === 'overlap'), 'overlap at capture');
  v.c.toggleCapture();
  v.c.choose({ lead: 'Bass', compare: 'Pad', band: 'sub' });
  const { win } = await texts(W, 1);
  assert.doesNotMatch(win, /\u2713 Overlap Kick \u2192 Bass[^(]*\(fixed\)/);
  assert.match(win, /Overlap Kick \u2192 Bass: \d+ ms \u2192 not checked now \(select Kick \u2192 Bass\)/);
});

test('a track going silent after a capture is "not checked now", not fixed', async () => {
  let mute = false;
  const { W, v } = await world({ bassFn: (tb, ph, pos) => (mute ? 0 : 0.5 * bass(() => 0, 1.2)(tb, ph, Math.floor(pos))) });
  v.c.toggleCapture();
  mute = true;
  await W.run(40);                                              // the beat average decays below the active threshold
  const { win } = await texts(W);
  assert.doesNotMatch(win, /\u2713 Overlap Kick \u2192 Bass/);
  assert.match(win, /Overlap Kick \u2192 Bass: \d+ ms \u2192 not checked now \(Bass is silent\)/);
});

test('a real fix still shows \u2713 fixed with before \u2192 now (guard: 1.2.1 showed this too)', async () => {
  let long = true;
  const { W, v } = await world({ kickFn: (tb) => 0.6 * kick(F1, 0.008, long ? 0.12 : 0.02)(tb), extra: null });
  v.c.toggleCapture();
  long = false;
  await W.run(25);                                              // the beat average follows the shorter decay
  const { win } = await texts(W);
  assert.match(win, /\u2713 Overlap Kick \u2192 Bass: \d+ ms \u2192 \d+ ms \(fixed\)/);
});

const varying = (tb, ph, pos) => 0.4 * bass(() => 0, 1.2)(tb, ph, Math.floor(pos)) * Math.sin(Math.floor(pos) * 2.3 + 0.4);
test('a waveform that varies beat to beat: skipped checks are named, and neither view shows a green all-clear', async () => {
  const { W, v, strip } = await world({ kickFn: (tb) => 0.4 * kick(F1, 0.008, 0.02)(tb), bassFn: varying, extra: null, warm: 8 });
  assert.equal(v.c.A.fix.length, 0, 'no problem listed');
  const cv = v.c.A.coverage;
  assert.ok(cv && !cv.allJudged, 'not all judged');
  assert.deepEqual(Array.from(cv.skipped, (k) => k.kind).sort(), ['phase', 'tuning', 'wave']);
  const { win, strip: st } = await texts(W);
  assert.match(win, /NOTHING FOUND IN WHAT WAS CHECKED/);
  assert.match(win, /not judged: tuning, phase, layers \(Bass varies beat to beat\)/);
  assert.doesNotMatch(win, /Nothing to fix for Kick \u2192 Bass/);
  assert.doesNotMatch(win, /Checked Kick \u2192 Bass[^\u00b7]*tuning/);
  assert.match(st, /NOTHING FOUND, PARTLY CHECKED/);
  assert.doesNotMatch(st, /NOTHING TO FIX|tuning, phase, layers OK/);
  assert.notEqual(strip.c.A.coverage.allJudged, true);
});

test('a silent compare: every pair check is named as not judged, no all-clear; mono counts only tracks with a sub', async () => {
  const hats = (tb, ph) => Math.sin(2 * Math.PI * 3000 * tb) * 0.05 * Math.exp(-((ph * 4) % 1) * 8);
  const { W, v } = await world({ bassFn: () => 0, extra: hats });
  const cv = v.c.A.coverage;
  assert.ok(cv.skipped.length >= 4 && cv.skipped.every((k) => k.reason === 'Bass is silent'), JSON.stringify(cv.skipped));
  assert.equal(cv.monoTracks, 1, 'Kick only: Bass is silent and Hats have no sub');
  const { win, strip } = await texts(W);
  assert.doesNotMatch(win, /NOTHING FOUND FOR THIS PAIR|Nothing to fix for/);
  assert.match(win, /mono sub on 1 track with sub/);
  assert.doesNotMatch(strip, /NOTHING TO FIX/);
});

test('the mono row shows the value and its before value in the same format', async () => {
  const { v } = await world();
  assert.equal(v.c.fmtVal('mono', { value: 2.2, unit: 'dB' }), '+2 dB S/M');
  assert.equal(v.c.fmtVal('mono', { value: -12.4, unit: 'dB' }), '\u221212 dB S/M');
  const G = v.c.SpektraGroup, A = v.c.A;
  const m = { mono: { hasSub: true, sideToMid: 2.2, verdict: 'bad' }, active: true, id: 'x', name: 'Wide' };
  const out = G.whatToFix({ members: [m], pair: null, lead: null, compare: null, matrix: [] }, {});
  assert.equal(out.find((p) => p.kind === 'mono').value, '+2 dB S/M');
  assert.ok(A);
});
