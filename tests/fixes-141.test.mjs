// Spektra 1.4.1: two fixes to the mono-sub check.
//   1. "Sub not mono" only for a real sub: content just above the 120 Hz split no longer counts.
//   2. A playing track with no sub left is a clean bar for its "Sub not mono" issue ("no sub left").
// Tests 1, 3 and 4 fail on 1.4.0; 2 guards what must still be caught (a real wide sub).
// SPEKTRA_DIST=<dir> runs another build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, member, kick, F1, SPB, SR, NB } from './lib/lab.mjs';
import { makeWorld } from './lib/world.mjs';

const DIST = process.env.SPEKTRA_DIST;
const CORE = DIST ? `${DIST}/spektra-groups.js` : new URL('../src/shared/group-core.js', import.meta.url).pathname;
const G = loadCore(CORE);
const TAU = 2 * Math.PI, q16 = SPB / 4 / SR;
// a published member from fn(tb, ph, beat, t) -> [L, R]
function stereo(id, name, fn, beats = NB) {
  const p = new G.Publisher(name, SR), n = 1600, L = new Float32Array(n), R = new Float32Array(n), P = new Float32Array(n), B = new Float64Array(n);
  for (let s = 0; s < SPB * beats; s += n) {
    for (let i = 0; i < n; i++) { const pos = (s + i) / SPB, b = Math.floor(pos), ph = pos - b; P[i] = ph; B[i] = b; const x = fn(ph * SPB / SR, ph, b, (s + i) / SR); L[i] = x[0]; R[i] = x[1]; }
    p.process(L, R, P, B, n, SPB);
  }
  return { id, name, pub: p };
}
const check = (A, kind, key) => A.coverage.checks.find((c) => c.kind === kind && (!key || c.key === key));
// wide partials (L and R a quarter turn apart), per 16th note with a short decay
const wide = (hzs, lvl) => (tb, ph, b, t) => {
  const tn = tb % q16, env = Math.min(1, tn / 0.002) * Math.exp(-tn / 0.06) * lvl;
  let l = 0, r = 0; hzs.forEach((f, k) => { l += Math.sin(TAU * f * t + k); r += Math.sin(TAU * f * t + k + Math.PI / 2); });
  return [l * env, r * env];
};
const kickM = () => member(G, 'k', 'Kick', kick(F1, 0.008, 0.06));
const monoOf = (A, name) => A.members.find((m) => m.name === name).mono;

// ---------------------------------------------------------------- 1. a real sub only
test('mono: wide content just above 120 Hz (a high-passed acid) has no sub and raises no issue', () => {
  const acid = stereo('a', 'Acid', wide([150, 185, 220, 247], 0.25));
  const A = G.analyse([kickM(), acid], { band: 'sub', key: -1 });
  assert.equal(monoOf(A, 'Acid').hasSub, false, JSON.stringify(monoOf(A, 'Acid')));
  assert.ok(!A.fix.some((f) => f.kind === 'mono'), A.fix.map((f) => f.title).join());
  const c = check(A, 'mono', 'mono|Acid');
  assert.ok(!c.judged && c.na && c.nosub, JSON.stringify(c));
  assert.match(c.reason, /Acid has no sub \(its sound starts above 120 Hz\)/);
});

test('mono: a real wide sub is still caught, alone, under mids, and on a quiet track', () => {
  for (const [name, fn] of [
    ['wide sub', wide([55], 0.3)],
    ['wide sub under louder mids', (tb, ph, b, t) => { const s = wide([55], 0.12)(tb, ph, b, t), m = wide([160, 200, 240], 0.3)(tb, ph, b, t); return [s[0] + m[0], s[1] + m[1]]; }],
    ['quiet track with a wide sub (-40 dB)', wide([48, 96], 0.006)]]) {
    const A = G.analyse([kickM(), stereo('p', 'Pad', fn)], { band: 'sub', key: -1 }), mo = monoOf(A, 'Pad');
    assert.ok(mo.hasSub && mo.verdict !== 'ok', `${name}: ${JSON.stringify(mo)}`);
    assert.ok(A.fix.some((f) => f.kind === 'mono' && /Pad/.test(f.title)), `${name}: listed`);
  }
});

// ---------------------------------------------------------------- wording: playing, but nothing in the band
const hiss = (tb, ph, b, t) => [0.2 * Math.sin(TAU * 1000 * t), 0.2 * Math.cos(TAU * 1000 * t)];   // steady, no note clicks below 120 Hz
test('a playing track with nothing below 120 Hz is not called silent', () => {
  const A = G.analyse([kickM(), stereo('a', 'Acid', hiss)], { lead: 'k', compare: 'a', band: 'sub', key: -1 });
  const reasons = A.coverage.checks.filter((c) => c.kind !== 'mono').map((c) => c.reason);
  assert.ok(reasons.length && reasons.every((r) => r === 'Acid has nothing below 120 Hz'), reasons.join(' | '));
  assert.ok(!JSON.stringify(A.coverage).includes('Acid is silent'));
  const low = G.analyse([kickM(), stereo('a', 'Acid', hiss)], { lead: 'k', compare: 'a', band: 'low', key: -1 });
  assert.ok(!JSON.stringify(low.coverage).includes('is silent'));
});

// ---------------------------------------------------------------- 2. no sub left counts as clean on the board
const pad = (sub) => (tb, ph, pos) => {
  const t = pos * 60 / 145;
  const mid = 0.2 * Math.sin(TAU * 180 * t) * (1 + 0.5 * Math.sin(TAU * 2 * t)), w = sub === 'wide' ? 0.25 : 0;
  return [mid + w * Math.sin(TAU * 55 * t), mid - w * Math.sin(TAU * 55 * t)];
};
async function padWorld() {
  const W = makeWorld();
  let mode = 'wide';
  W.spektra('101', { name: 'Kick', index: 0 }, kick(F1, 0.008, 0.06));
  W.spektra('303', { name: 'Pad', index: 1 }, (tb, ph, pos) => (mode === 'off' ? 0 : pad(mode)(tb, ph, pos)));
  const v = W.groupView({ name: 'Kick', index: 0 }, 1, [1180, 690]);
  await W.run(14);
  return { W, v, set: (m) => { mode = m; } };
}
const bar = 4 * 60 / 145;
test('board: a playing track with no sub left fixes "Sub not mono", said as "no sub left"; silence does not', async () => {
  const { W, v, set } = await padWorld();
  const it = () => v.c.board.list().find((x) => x.kind === 'mono');
  assert.ok(it() && it().status === 'open', 'the wide sub is kept: ' + v.c.board.list().map((x) => x.id));
  set('none');                                   // high-passed: still playing, nothing below 120 Hz
  v.c.issues(1);
  let sawImproving = false, tx = '';
  for (let n = 0; n < 16 && it().status !== 'fixed'; n++) {
    await W.run(bar);
    tx = (await W.run(0.1)).at(-1).view0.texts.join('\n');
    assert.doesNotMatch(tx, /within target/, 'bar ' + n);
    if (it().status === 'improving') { sawImproving = true; assert.match(tx, /NO SUB LEFT \d\/4/); assert.match(tx, /no sub left: Pad has nothing below 120 Hz now/); }
  }
  assert.ok(sawImproving, 'improving on the way');
  assert.equal(it().status, 'fixed', JSON.stringify(it().hist.map((h) => h.st + (h.okWhy ? ':' + h.okWhy : ''))));
  tx = (await W.run(0.1)).at(-1).view0.texts.join('\n');
  assert.match(tx, /\u2713 NO SUB LEFT/); assert.doesNotMatch(tx, /within target|\u2713 FIXED bar/);
  // silence is not "no sub left": a new wide sub, then the track goes silent
  set('wide'); await W.run(8 * bar);
  assert.equal(it().status, 'open', 'came back');
  set('off'); await W.run(8 * bar);
  assert.equal(it().status, 'open', 'silence never counts as clean');
  assert.equal(it().okRun, 0);
});
