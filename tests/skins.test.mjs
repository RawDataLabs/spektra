// Alien branch: the skin registry (src/shared/skin-theme.js), the render gate's motion mode and the
// skins running in the offline Max model (tests/lib/maxsim.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readSrc } from './lib/src.mjs';
import { makeSim, kick } from './lib/maxsim.mjs';
import { readFileSync } from 'node:fs';

function load() {
  const redraws = { n: 0 };
  const c = vm.createContext({ Math, Date, max: { getcolor: () => null }, mgraphics: { redraw() { redraws.n++; } }, post() {} });
  vm.runInContext(readSrc('render-gate.js') + '\n' + readSrc('skin-theme.js') + '\n;globalThis.S = SpektraSkins; globalThis.G = RenderGate;', c);
  return { S: c.S, RenderGate: c.G, redraws };
}
const BG = { dark: [0.075, 0.08, 0.09, 1], mid: [0.36, 0.37, 0.39, 1], light: [0.93, 0.94, 0.95, 1] };
const FALLBACK = [[1.0, 0.45, 0.33], [0.33, 0.66, 1.0], [1.0, 0.84, 0.32], [0.72, 0.52, 1.0], [0.40, 0.88, 0.63], [1.0, 0.55, 0.8], [0.5, 0.9, 0.95], [0.9, 0.9, 0.5]];

test('registry: six skins in menu order; indexes and ids resolve, anything else is Classic', () => {
  const { S } = load();
  assert.deepEqual(Array.from(S.ids), ['classic', 'dome', 'terrain', 'signal', 'glyph', 'bloom']);
  assert.equal(S.index(1), 'dome'); assert.equal(S.index('5'), 'bloom'); assert.equal(S.index('glyph'), 'glyph');
  assert.equal(S.index(9), 'classic'); assert.equal(S.index('nope'), 'classic');
  for (const id of S.ids) { const k = S.get(id); assert.equal(k.motion, id !== 'classic'); assert.equal(!!k.analyzer, id !== 'classic'); }
});

test('Classic palettes carry no skin keys (so the UIs take the exact Classic paths)', () => {
  const { S } = load();
  for (const kind of ['analyzer', 'group', 'pump']) for (const f of Object.keys(BG)) {
    const p = S.palette(kind, 'classic', BG[f], null);
    assert.equal(p.decor, undefined); assert.equal(p.trackMin, undefined); assert.equal(p.skin, undefined);
  }
});

test('every skin keeps every palette key of Classic, in every Live theme family', () => {
  const { S } = load();
  for (const kind of ['analyzer', 'group', 'pump']) for (const f of Object.keys(BG)) {
    const keys = Object.keys(S.palette(kind, 'classic', BG[f], null)).sort();
    for (const id of S.ids.slice(1)) { const p = S.palette(kind, id, BG[f], null); for (const k of keys) assert.ok(p[k] !== undefined, `${id} ${kind} ${f}: ${k}`); }
  }
});

test('verdict and track colours stay readable and distinct on every skin (dark, mid, light)', () => {
  const { S } = load();
  const colorOf = (p, c0) => { let c = [...c0, 1]; const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    if (p.dark && l < 0.35) c = S.mix(c, [1, 1, 1, 1], 0.35); if (!p.dark && l > 0.6) c = S.mix(c, [0, 0, 0, 1], 0.35);
    if (p.trackMin) c = S.fix(c, p.ref, p.dark, p.trackMin); return c; };
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const minPair = (cs) => { let m = 9; for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) m = Math.min(m, dist(cs[i], cs[j])); return m; };
  for (const f of Object.keys(BG)) {
    const c0 = S.palette('group', 'classic', BG[f], null), ref0 = S.mix(c0.bgTop, c0.bgBot, 0.5);
    const classicTrack = Math.min(...FALLBACK.map((t) => S.contrast(colorOf(c0, t), ref0))), classicSpread = minPair(FALLBACK.map((t) => colorOf(c0, t)));
    for (const id of S.ids.slice(1)) {
      const p = S.palette('group', id, BG[f], null), ref = S.mix(p.bgTop, p.bgBot, 0.5), min = p.dark ? 3.0 : 2.6;
      for (const k of ['ok', 'warn', 'bad']) assert.ok(S.contrast(p.v[k], ref) >= min - 0.05, `${id} ${f} ${k}: ${S.contrast(p.v[k], ref).toFixed(2)}`);
      assert.ok(S.contrast(p.v.ok, p.v.bad) > 1.05 || dist(p.v.ok, p.v.bad) > 0.5, `${id} ${f}: ok vs bad`);
      assert.ok(dist(p.v.warn, p.v.bad) > 0.2 && dist(p.v.ok, p.v.warn) > 0.3, `${id} ${f}: verdicts apart`);
      const tracks = FALLBACK.map((t) => colorOf(p, t));
      const tmin = Math.min(...tracks.map((c) => S.contrast(c, ref)));
      assert.ok(tmin >= Math.min(classicTrack, p.dark ? 3.0 : 2.4) - 0.05, `${id} ${f}: track contrast ${tmin.toFixed(2)} (Classic ${classicTrack.toFixed(2)})`);
      assert.ok(minPair(tracks) >= 0.75 * classicSpread, `${id} ${f}: track colours too close (${minPair(tracks).toFixed(2)} vs Classic ${classicSpread.toFixed(2)})`);
      const q = S.palette('pump', id, BG[f], null), qref = S.mix(q.top, q.bot, 0.5);
      for (const k of ['kick', 'bass', 'warn']) assert.ok(S.contrast(q[k], qref) >= min - 0.05, `pump ${id} ${f} ${k}`);
    }
  }
});

// ---------------------------------------------------------------- render gate: motion mode
function gateRun(setup, ms = 1000, step = 33) {
  const { RenderGate, redraws } = load();
  const g = new RenderGate('t'); g.roleKnown = true;
  let now = 1e12; g.dirty = false;
  const o = setup(g) || {};
  redraws.n = 0;
  for (let t = 0; t < ms; t += step) { now += step; const req = g.tick(now, o.shown, !!(o.changed && o.changed(t))); if (req && !o.noPaint) g.painted(now, 1, false); }
  return redraws.n;
}
test('motion: Classic (motion off) requests nothing while nothing changes, and once per change', () => {
  assert.equal(gateRun(() => ({})), 0);
  assert.equal(gateRun(() => ({ changed: (t) => t % 330 === 0 })), 4);
});
test('motion: frame caps of ~30 fps (33 ms) and ~15 fps (66 ms), changes included, never faster', () => {
  const a = gateRun((g) => { g.setMotion(33); });
  const b = gateRun((g) => { g.setMotion(66); return { changed: () => true }; });
  assert.ok(a >= 28 && a <= 31, `33 ms cap: ${a}/s`);
  assert.ok(b >= 14 && b <= 16, `66 ms cap with data changing every tick: ${b}/s`);
});
test('motion: nothing while hidden or the window is closed; probes only when Max doesn\'t paint', () => {
  assert.equal(gateRun((g) => { g.setMotion(33); g.setActive(0, 1e12); }), 0);
  assert.equal(gateRun((g) => { g.setMotion(33); return { shown: false }; }), 0);
  const p = gateRun((g) => { g.setMotion(33); return { noPaint: true }; }, 5000);
  assert.ok(p <= 1500 / 33 + 1 + 3.5 * 2 + 1, `not painted by Max: ${p} requests in 5 s`);
});
test('motion: Calm (setMotion 0) goes back to change-only redraws', () => {
  assert.equal(gateRun((g) => { g.setMotion(33); g.setMotion(0); g.dirty = false; }), 0);
});

// ---------------------------------------------------------------- skins in the offline Max model
const reqOf = (S, kind, track) => S.counters().filter((c) => c.kind === kind && (!track || c.track === track)).reduce((a, c) => a + c.req, 0);
test('analyzer skins: every skin paints strip and Big View without errors', () => {
  const S = makeSim(); const d = S.spektra('101', { name: 'Kick', index: 0 }, kick);
  S.run(2); S.openWindow(d, 'big');
  for (const id of ['dome', 'terrain', 'signal', 'glyph', 'bloom', 'classic']) {
    d.spec.c.skin(id); d.big.c.skin(id); S.run(0.6);
    assert.equal(d.spec.err, null, `${id} strip: ${d.spec.err}`); assert.equal(d.big.err, null, `${id} Big View: ${d.big.err}`);
  }
  assert.deepEqual(S.posts.filter((p) => /paint error/.test(p)), []);
});
test('analyzer skins: ~15 fps in the strip and ~30 in Big View while shown, stopped too; none hidden or closed; Calm idles', () => {
  const S = makeSim(); const d = S.spektra('101', { name: 'Kick', index: 0 }, kick);
  S.run(2); d.spec.c.skin('terrain'); d.big.c.skin('terrain');
  S.transport.playing = false; S.run(20);              // stopped and settled: Classic would be idle here
  S.reset(); S.run(2);
  const strip = reqOf(S, 'spec') / 2;
  assert.ok(strip >= 13 && strip <= 16, `strip, animated skin, stopped: ${strip}/s`);
  assert.equal(reqOf(S, 'big'), 0, 'Big View closed');
  S.openWindow(d, 'big'); S.reset(); S.run(2);
  const big = reqOf(S, 'big') / 2;
  assert.ok(big >= 27 && big <= 31, `Big View open: ${big}/s`);
  S.closeWindow(d, 'big'); S.setView(d, 'grp'); S.reset(); S.run(2);
  assert.equal(reqOf(S, 'spec') + reqOf(S, 'big'), 0, 'strip hidden (View Grp) and window closed');
  S.setView(d, 'spec'); d.spec.c.calm(1); S.run(3); S.reset(); S.run(3);
  assert.ok(reqOf(S, 'spec') <= 1, `Calm, stopped: ${reqOf(S, 'spec')} requests in 3 s`);
  d.spec.c.skin('classic'); d.spec.c.calm(0); S.run(3); S.reset(); S.run(3);
  assert.ok(reqOf(S, 'spec') <= 1, `Classic, stopped: ${reqOf(S, 'spec')} requests in 3 s`);
});

test('the browser mockup shim implements every mgraphics call the skins make', () => {
  const shim = readFileSync(new URL('../experiments/mockups/shim.js', import.meta.url), 'utf8');
  const used = new Set();
  for (const f of ['kit.js', 'radar.js', 'terrain.js', 'crt.js', 'glyphs.js', 'bloom.js', 'skin-theme.js']) for (const m of readSrc(f).matchAll(/\bg\.([a-z_]+)\(/g)) used.add(m[1]);
  const missing = [...used].filter((m) => !new RegExp('^  ' + m + '\\(', 'm').test(shim));
  assert.deepEqual(missing, []);
});
