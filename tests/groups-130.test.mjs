// Spektra 1.3.0: Waveforms card (WAVE | PHASE | PITCH, enlarge, before ghost), the VIEWS card picker,
// the held corrections (overlap advice, Align Delay first, 2nd-harmonic residue), display fixes, and
// mouse hover drawn on the regular tick. Each test fails on 1.2.3. SPEKTRA_DIST=<dir> runs another build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, member, kick, bass, F1, SPB, SR } from './lib/lab.mjs';
import { makeWorld } from './lib/world.mjs';
import { makeSim, kick as simKick } from './lib/maxsim.mjs';

const DIST = process.env.SPEKTRA_DIST;
const CORE = DIST ? `${DIST}/spektra-groups.js` : new URL('../src/shared/group-core.js', import.meta.url).pathname;
const G = loadCore(CORE);
const an = (k, b, band = 'sub') => G.analyse([member(G, 'k', 'Kick', k), member(G, 'b', 'Bass', b)], { lead: 'k', compare: 'b', band, key: -1 });
// bass on 16ths 2-4 at a detune (cents) and start phase (rad)
const bassC = (cents, phi, lvl = 0.5) => (tb) => {
  const q16 = SPB / 4 / SR, q = Math.floor(tb / q16); if (q < 1 || q > 3) return 0;
  const tn = tb - q * q16; return lvl * Math.sin(2 * Math.PI * F1 * Math.pow(2, cents / 1200) * tn + phi) * Math.min(1, tn / 0.002) * Math.exp(-tn / 0.08);
};
async function world(kickFn, bassFn, warm = 7) {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kickFn);
  W.spektra('202', { name: 'Bass', index: 1 }, bassFn);
  const v = W.groupView({ name: 'Kick', index: 0 });
  await W.run(warm);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' });
  await W.run(1.2);
  return { W, v };
}
const textsOf = async (W) => (await W.run(0.1)).at(-1).view0.texts;

// ---------------------------------------------------------------- Waveforms card
test('WAVE: the drawn sum matches "sum vs parts" at the handover, in phase, at 90 degrees and out of phase', async () => {
  const seen = [];
  for (const phi of [1.5, 3.1, 4.6, 6.1]) {
    const { W, v } = await world(kick(F1, 0.008, 0.12), bassC(0, phi));
    await textsOf(W);
    const I = v.c.inspect(), P = v.c.A.pair;
    assert.ok(I.pic && I.pic.drawnDb !== null, 'a drawn picture');
    assert.ok(Math.abs(I.pic.drawnDb - P.sum.handoverDb) < 0.5, `phi ${phi}: drawn ${I.pic.drawnDb.toFixed(2)} vs reported ${P.sum.handoverDb.toFixed(2)} dB`);
    seen.push(Math.abs(P.phase.deg));
  }
  for (const target of [0, 90, 180]) assert.ok(seen.some((d) => Math.abs(d - target) < 35), `a case near ${target} degrees (${seen.map(Math.round)})`);
});

test('PHASE: sines at the shared note when advice is given, none when it is withheld, and no per-note sum', async () => {
  let { W, v } = await world(kick(F1, 0.008, 0.12), bassC(0, 3.6));
  v.c.tab('waves', 'phase');
  let all = (await textsOf(W)).join(' ');
  assert.match(all, /PHASE AT THE HANDOVER/);
  assert.match(all, /simplified: only the 44 Hz part/);
  assert.ok(v.c.A.pair.phase.fit && v.c.A.pair.phase.fit.a > 0 && v.c.A.pair.phase.fit.b > 0, 'fitted levels come from the analysis');
  assert.doesNotMatch(all, /this note only/);
  ({ W, v } = await world(kick(F1, 0.008, 0.12), bassC(60, 3.6)));
  v.c.tab('waves', 'phase');
  all = (await textsOf(W)).join(' ');
  assert.match(all, /NO PHASE PICTURE/);
  assert.match(all, /No phase advice: notes 60 c apart/);
  assert.match(all, /open PITCH/);
  assert.equal(v.c.inspect().phase.ok, false);
});

test('WAVE badge includes the overlap it draws; best shift shown only for layers of one sound', async () => {
  const { W, v } = await world(kick(F1, 0.008, 0.12), bassC(0, 1.2));
  const P = v.c.A.pair;
  assert.equal(P.phase.verdict, 'ok'); assert.equal(P.handover.verdict, 'bad');
  let tx = await textsOf(W);
  const i = tx.findIndex((s) => /^WAVEFORMS/.test(s)), chip = tx.slice(i + 1).find((s) => /^(OK|CHECK|FIX|N\/A)$/.test(s));
  assert.equal(chip, 'FIX', 'badge follows the red overlap label');
  v.c.tab('enlarge', 1);
  tx = await textsOf(W);
  assert.ok(Math.abs(P.wave.r) < 0.5, 'kick vs bass: not layers');
  assert.ok(!tx.some((s) => /^best r /.test(s)), 'no best shift below |r| 0.5');
  assert.ok(tx.some((s) => /no best shift/.test(s)));
});

test('CAPTURE BEFORE keeps a ghost only for the same pair and band', async () => {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kick(F1, 0.008, 0.12));
  W.spektra('202', { name: 'Bass', index: 1 }, bassC(0, 1.2));
  W.spektra('303', { name: 'Sub', index: 2 }, (tb) => 0.2 * Math.sin(2 * Math.PI * 55 * tb));
  const v = W.groupView({ name: 'Kick', index: 0 });
  await W.run(7); v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' }); await W.run(1.2);
  v.c.toggleCapture(); await W.run(0.1);
  const g = [v.c.inspect().ghost];
  v.c.choose({ lead: 'Kick', compare: 'Sub', band: 'sub' }); await W.run(1.2); g.push(v.c.inspect().ghost);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'low' }); await W.run(1.2); g.push(v.c.inspect().ghost);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' }); await W.run(1.2); g.push(v.c.inspect().ghost);
  const tx = (await W.run(0.1)).at(-1).view0.texts.join(' ');
  v.c.toggleCapture(); await W.run(0.1); g.push(v.c.inspect().ghost);
  assert.deepEqual(g, ['shown', 'hidden', 'hidden', 'shown', 'none']);
  assert.match(tx, /faint = before/);
});

// ---------------------------------------------------------------- VIEWS card picker
test('VIEWS: every non-empty card set tiles the window (no gap, no overlap), small and large, enlarged or not', async () => {
  const { v } = await world(kick(F1, 0.008, 0.12), bassC(0, 1.2), 4);
  const ids = ['groove', 'clash', 'waves', 'fix', 'matrix', 'mono', 'sections'];
  let n = 0;
  for (let mask = 1; mask < 128; mask++) for (const [Wd, Ht] of [[600, 320], [900, 560], [1180, 690], [1600, 1000]]) for (const enl of [0, 1]) {
    const on = {}; ids.forEach((id, i) => { on[id] = (mask >> i) & 1; });
    const L = v.c.layoutCards(Wd, Ht, on, enl), h = L.pad / 2;
    const R = L.order.map((id) => { const r = L.rects[id]; return [r.x - h, r.y - h, r.w + L.pad, r.h + L.pad]; });
    const area = (L.area.w + L.pad) * (L.area.h + L.pad), sum = R.reduce((a, r) => a + r[2] * r[3], 0);
    assert.ok(Math.abs(area - sum) < 0.5, `gap: mask ${mask} ${Wd}x${Ht} enl ${enl}`);
    for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) {
      const a = R[i], b = R[j], ow = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]), oh = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
      assert.ok(!(ow > 0.01 && oh > 0.01), `overlap: mask ${mask} ${Wd}x${Ht}`);
    }
    const want = ids.filter((id) => on[id] && !(L.enlarged && (id === 'groove' || id === 'clash'))).sort().join();
    assert.equal(L.order.slice().sort().join(), want);
    n++;
  }
  assert.equal(n, 127 * 8);
});

test('VIEWS: hidden cards are not drawn but still feed What to fix and the chips; the choice is saved; old sets load all cards', async () => {
  const { W, v } = await world(kick(F1, 0.008, 0.12), bassC(22, 3.6));
  await textsOf(W);
  const chips0 = v.c.inspect().chips.join('|'), fix0 = v.c.inspect().fixList.join('|');
  v.c.cards('sections');
  const tx = (await textsOf(W)).join(' ');
  assert.deepEqual(Array.from(v.c.inspect().drawn), ['sections']);
  assert.doesNotMatch(tx, /GROOVE LENS|CORRELATION MATRIX|PROBLEMS?, WORST FIRST/);
  assert.equal(v.c.inspect().chips.join('|'), chips0); assert.equal(v.c.inspect().fixList.join('|'), fix0);
  assert.equal(v.c.toggleCard('sections'), false, 'the last card stays on');
  v.c.cards('waves', 'fix');
  const saved = v.c.getvalueof();
  assert.equal(saved.length, 4); assert.equal(saved[3], 'hide:groove.clash.matrix.mono.sections');
  const W2 = makeWorld(); const v2 = W2.groupView({ name: 'Kick', index: 0 });
  v2.c.setvalueof(...saved); assert.equal(v2.c.getvalueof()[3], saved[3]);
  v2.c.setvalueof('Kick', 'Bass', 'sub'); assert.equal(v2.c.getvalueof()[3], 'hide:none', 'a 1.2.3 (three-value) state shows every card');
  v2.c.setvalueof('Kick', 'Bass', 'sub', 'hide:groove.clash.waves.fix.matrix.mono.sections'); assert.equal(v2.c.getvalueof()[3], 'hide:none');
  v2.c.setvalueof('Kick', 'Bass', 'sub', 'hide:clash.future_card'); assert.equal(v2.c.getvalueof()[3], 'hide:clash', 'unknown names are ignored');
});

// ---------------------------------------------------------------- held corrections
test('overlap advice: no Pump when the bass starts at a quarter of the beat; Pump only for bass notes under the hit', () => {
  const late = an(kick(F1, 0.008, 0.12), bass(() => 0, 1.2)).fix.find((p) => p.kind === 'overlap');
  assert.ok(late, 'overlap listed');
  assert.doesNotMatch(late.fix + late.short, /Pump/);
  assert.match(late.fix, /Gate on Kick/);
  assert.match(late.note, /Ducking Bass doesn't help here: it starts at \d+ % of the beat/);
  const b4 = (tb) => { const q16 = SPB / 4 / SR, q = Math.floor(tb / q16), tn = tb - q * q16; return 0.5 * Math.sin(2 * Math.PI * F1 * tn + 1.2) * Math.min(1, tn / 0.002) * Math.exp(-tn / 0.08); };
  const under = an(kick(F1, 0.008, 0.12), b4).fix.find((p) => p.kind === 'overlap');
  assert.match(under.fix, /Spektra Pump on Bass.*turns Bass's phase/);
});

test('phase advice names Align Delay (before Spektra) first, Track Delay second; it says Pump turns the phase', () => {
  const R = an(kick(F1, 0.008, 0.12), bassC(0, 3.6)), p = R.fix.find((x) => x.kind === 'phase');
  assert.ok(p, 'phase listed');
  if (/^flip/.test(R.pair.phase.fix)) assert.match(p.fix, /Utility/);
  const R2 = an(kick(F1, 0.008, 0.12), bassC(0, 2.6)), q = R2.fix.find((x) => x.kind === 'phase');
  assert.ok(q && !/^flip/.test(R2.pair.phase.fix), 'a shift case');
  assert.match(q.fix, /^Align Delay on (Bass|Kick), before Spektra: \+[\d.]+ ms.*Track Delay/);
  assert.match(q.short, /^Align Delay/);
  assert.match(q.note, /Align Delay before Spektra.*Spektra may not see Track Delay\./);
  assert.match(q.note, /Spektra Pump \(Band Sub or Low\).*turns the phase/);
});

test('2nd harmonic: a short pure-sine kick\'s decay residue is not taken as a harmonic; a real one still is', () => {
  for (const dec of [0.015, 0.025]) {
    const h2 = an(kick(F1, 0.008, dec), bass(() => 0, 2.6, -10), 'low').pair.phase.h2;
    assert.ok(h2 && h2.weak === 'Kick' && h2.residue, `decay ${dec * 1000} ms: ${JSON.stringify(h2)}`);
  }
  const real = an(kick(F1, 0.008, 0.12, -10), bass(() => 0, 2.6, -10), 'low').pair.phase.h2;
  assert.ok(real && !real.weak && real.effect, 'kick with a real 2nd harmonic keeps its prediction');
});

// ---------------------------------------------------------------- display fixes
test('What to fix: three problems keep their fix lines at the default window size; CAPTURE stays inside the card', async () => {
  const { W, v } = await world(kick(F1, 0.008, 0.12), bassC(22, 3.6));
  const tx = await textsOf(W);
  assert.equal(v.c.A.fix.length, 3, v.c.A.fix.map((p) => p.kind).join());
  assert.equal(tx.filter((s) => /^target /.test(s)).length, 3, 'a target / fix line per problem');
  const r = v.c.inspect().layout.rects.fix, cap = v.c.hits.find((h) => h.fn === v.c.toggleCapture);
  assert.ok(cap && cap.y + cap.h <= r.y + r.h - 2, `capture button bottom ${cap && cap.y + cap.h} inside card bottom ${r.y + r.h}`);
});

test('matrix: a value that rounds to zero has no sign', async () => {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kick(F1, 0.008, 0.12));
  W.spektra('202', { name: 'Bass', index: 1 }, bassC(0, 1.2));
  W.spektra('303', { name: 'Hats', index: 2 }, (tb, ph) => Math.sin(2 * Math.PI * 3000 * tb) * 0.05 * Math.exp(-((ph * 4) % 1) * 8));
  const v = W.groupView({ name: 'Kick', index: 0 });
  await W.run(8);
  const tx = (await W.run(0.1)).at(-1).view0.texts;
  assert.ok(tx.some((s) => /^0\.00?$/.test(s)), 'a zero cell: ' + tx.filter((s) => /^[+\u2212]?0\.\d+$/.test(s)).join(' '));
  assert.ok(!tx.some((s) => /^[+\u2212]0\.00?$/.test(s)), 'no +0.0 / \u22120.0');
});

// ---------------------------------------------------------------- mouse hover (flicker hygiene)
const reqOf = (S, kind) => S.counters().filter((c) => c.kind === kind).reduce((a, c) => a + c.req, 0);
test('mouse movement over the strip asks for no redraw by itself: the next tick draws it, at most once per tick', () => {
  const S = makeSim(); const d = S.spektra('101', { name: 'Kick', index: 0 }, simKick);
  S.run(3); S.reset();
  for (const [view, kind] of [[d.spec, 'spec'], [d.grpv, 'grpv']]) {
    if (kind === 'grpv') S.setView(d, 'grp');
    S.run(0.5); S.reset();
    const before = reqOf(S, kind);
    for (let k = 0; k < 20; k++) view.c.onidle(20 + k * 7, 40 + k);    // 20 mouse events between two ticks
    assert.equal(reqOf(S, kind) - before, 0, `${kind}: no request from mouse events`);
    S.reset();
    for (let i = 0; i < 30; i++) { for (let k = 0; k < 4; k++) view.c.onidle(20 + ((i * 4 + k) * 5) % 300, 60); S.tick(); }
    assert.ok(reqOf(S, kind) <= 31, `${kind}: ${reqOf(S, kind)} requests in 30 ticks with 4 mouse events each`);
  }
});

test('a mouse resting over the stopped spectrum lets it go idle', () => {
  const S = makeSim(); const d = S.spektra('101', { name: 'Kick', index: 0 }, simKick);
  S.run(4); S.transport.playing = false; S.run(20);
  d.spec.c.onidle(120, 60); S.run(1);                 // the readout appears
  S.reset(); S.run(5);
  assert.ok(reqOf(S, 'spec') <= 2, `resting mouse: ${reqOf(S, 'spec')} requests in 5 s`);
  d.spec.c.onidle(160, 60); S.tick(); S.tick();
  assert.ok(d.spec.paints > 0, 'moving it again repaints');
});
