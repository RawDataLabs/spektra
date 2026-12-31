// Spektra 1.1.2: the small device view's flicker (redraw load and the stacked strip views).
// Each test fails on 1.1.1 except "publishing continues while hidden", which guards behaviour
// 1.1.1 already had. Run against another build with SPEKTRA_DIST=<folder with its dist files>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPatch } from './lib/src.mjs';
import { makeSim, kick, sine } from './lib/maxsim.mjs';

const DIST = process.env.SPEKTRA_DIST;
const reqOf = (S, kind) => S.counters().filter((c) => kind === undefined || c.kind === kind).reduce((a, c) => a + c.req, 0);
function devices(S, n, fn = kick) {
  const out = [];
  for (let i = 0; i < n; i++) { const d = S.spektra(String(101 + i), { name: 'Track ' + (i + 1), index: i }, fn); d.displayed = i === 0; out.push(d); }
  return out;
}

test('hidden strip view and never-opened windows request no redraws, from load, with 1 and 8 devices', () => {
  for (const n of [1, 8]) {
    const S = makeSim();
    devices(S, n);
    S.run(5);                                                   // counted from load
    assert.equal(reqOf(S, 'grpv'), 0, `${n} devices: hidden GroupView requests`);
    assert.equal(reqOf(S, 'big') + reqOf(S, 'gwin'), 0, `${n} devices: closed windows request`);
    // a spectrum Live isn't displaying (other track selected): after 1.5 s without a paint it only probes, 2/s
    S.reset(); S.run(5);
    const notShown = S.counters().filter((c) => c.kind === 'spec' && c.track !== 'Track 1');
    for (const c of notShown) assert.ok(c.req <= 5 * 2 + 1, `${c.track} (not displayed by Live): ${c.req} requests in 5 s`);
  }
});

test('a window requests redraws only while open, and again none after closing', () => {
  const S = makeSim();
  const [d] = devices(S, 1);
  S.run(2); S.openWindow(d, 'big'); S.openWindow(d, 'group');
  S.reset(); S.run(2);
  assert.ok(reqOf(S, 'big') > 30, 'open Big View animates');
  S.closeWindow(d, 'big'); S.closeWindow(d, 'group'); S.run(0.1);
  S.reset(); S.run(3);
  assert.equal(reqOf(S, 'big') + reqOf(S, 'gwin'), 0);
});

test('stopped and silent: no redraws once the display has settled; hover and parameters still update at once', () => {
  const S = makeSim();
  const [d] = devices(S, 1);
  S.run(4); S.transport.playing = false; S.run(20);
  S.reset(); S.run(5);
  assert.equal(reqOf(S, 'spec'), 0, 'idle while stopped');
  const p0 = d.spec.paints;
  d.spec.c.onidle(100, 60); S.tick();
  assert.ok(d.spec.paints > p0, 'hover repaints on the next frame');
  const p1 = d.spec.paints;
  d.spec.c.slope(3); S.tick();
  assert.ok(d.spec.paints > p1, 'a parameter change repaints on the next frame');
  d.stoppedFn = (t) => 0.3 * Math.sin(2 * Math.PI * 440 * t);  // sound while stopped (a held synth): it moves again
  S.reset(); S.run(1);
  assert.ok(d.spec.paints > 20, `audio while stopped: ${d.spec.paints} paints/s`);
});

test('a failed theme colour read keeps the last good palette', () => {
  const S = makeSim();
  const [d] = devices(S, 1);
  S.theme.bg = [0.7, 0.7, 0.68, 1];                              // a light theme
  S.run(2);
  const good = Array.from(d.spec.c.pal.bg);
  for (const mode of [true, 'throw']) {
    S.theme.fail = mode; S.run(2);
    assert.deepEqual(Array.from(d.spec.c.pal.bg), good, `spectrum palette after a failed read (${mode})`);
  }
  S.theme.fail = false;
  S.theme.bg = [0.1, 0.1, 0.1, 1]; S.run(1);
  assert.deepEqual(Array.from(d.spec.c.pal.bg).map((x) => +x.toFixed(2)), [0.1, 0.1, 0.1, 1], 'a real theme change still applies');
});

test('publishing and heartbeats continue while the spectrum is hidden and not drawn (guard: 1.1.1 did this too)', () => {
  const S = makeSim();
  const [d] = devices(S, 1);
  S.setView(d, 'grp'); d.displayed = false;
  S.run(2);
  const beats = () => Math.round(S.buffers.get(d.pubName)[0][2]), hb = () => JSON.parse(S.dicts.get('spektra_groups').get('101')).t;
  const b0 = beats(), t0 = hb();
  S.run(4);
  assert.ok(beats() >= b0 + 8, `beats ${b0} -> ${beats()}`);
  assert.ok(hb() > t0, 'heartbeat');
});

test('switching to Spec (or opening Big View) shows the current audio at once, not the old average', () => {
  const S = makeSim();
  let f = 1000;
  const [d] = devices(S, 1, (tb, ph, pos, t) => 0.3 * Math.sin(2 * Math.PI * f * t));
  S.run(4);
  S.setView(d, 'grp'); f = 100; S.run(5);
  S.setView(d, 'spec');                                         // Max exposes it: one paint
  const level = (c, hz) => { const g = c.eng.gridF; let i = 0; while (g[i] < hz) i++; return c.eng.dbRaw[i]; };
  assert.ok(level(d.spec.c, 1000) < level(d.spec.c, 100) - 40, `strip: 1 kHz ${level(d.spec.c, 1000).toFixed(1)} dB vs 100 Hz ${level(d.spec.c, 100).toFixed(1)} dB`);
  S.openWindow(d, 'big'); S.run(1); S.closeWindow(d, 'big');
  f = 1000; S.run(5); S.openWindow(d, 'big');
  assert.ok(level(d.big.c, 100) < level(d.big.c, 1000) - 40, `Big View reopened: 100 Hz ${level(d.big.c, 100).toFixed(1)} dB vs 1 kHz ${level(d.big.c, 1000).toFixed(1)} dB`);
});

test('a Big View / Group window resize writes box.rect a bounded number of times and ends at the final size', () => {
  const S = makeSim();
  const [d] = devices(S, 1);
  S.openWindow(d, 'big'); S.openWindow(d, 'group'); S.run(0.5); S.reset();
  for (let i = 0; i < 60; i++) { d.bigWin.size = [900 + 3 * i, 500 + 2 * i]; d.gWin.size = [1180 + 3 * i, 690 + 2 * i]; S.tick(); }   // a 2 s drag
  S.run(1);
  for (const [v, w] of [[d.big, d.bigWin], [d.gwin, d.gWin]]) {
    assert.ok(v.rectWrites >= 1 && v.rectWrites <= 7, `${v.kind}: ${v.rectWrites} box.rect writes for a 60-step drag`);
    assert.deepEqual(v.size, w.size, `${v.kind} ends at the window's final size`);
  }
});

test('an exception while drawing leaves a complete frame (later layers still drawn) and the stats line counts it', () => {
  const S = makeSim();
  const [d] = devices(S, 1);
  S.run(2);
  const c = d.spec.c;
  let meters = 0;
  const drawMeters = c.drawMeters;
  c.drawMeters = (...a) => { meters++; return drawMeters(...a); };
  c.drawCurve = () => { throw new Error('injected'); };
  d.spec.err = null; c.onidle(50, 50); S.tick();
  assert.equal(d.spec.err, null, 'the exception did not escape paint()');
  assert.ok(meters >= 1, 'layers after the failing one were drawn');
  assert.equal(typeof c.stats, 'function');
  c.stats();
  const line = S.posts.find((s) => /strip Spec: .*paints\/s, .*redraw requests\/s.*paints without a request/.test(s));
  assert.ok(line, S.posts.join(''));
  assert.match(line, /paint errors/);
});

// ---- the built patch: the two strip views never share screen area
test('built patch: SpecView and GroupView never overlap in presentation, on load or in either View state', () => {
  const P = readPatch('Spektra', DIST).patcher, boxes = P.boxes.map((b) => b.box);
  const strip = {};
  for (const b of boxes) if (b.varname === 'SpecView' || b.varname === 'GroupView') strip[b.varname] = { presentation: b.presentation || 0, rect: b.presentation_rect || null, hidden: b.hidden || 0 };
  const msgFor = (name) => boxes.find((b) => b.maxclass === 'message' && b.text.includes(`script show ${name}`)).text;
  const apply = (text) => text.split(',').map((m) => m.trim().split(/\s+/)).forEach((w) => {
    if (w[0] !== 'script') return;
    const t = strip[w[2]]; if (!t) return;
    if (w[1] === 'hide') t.hidden = 1;
    if (w[1] === 'show') t.hidden = 0;
    if (w[1] === 'sendbox' && w[3] === 'presentation') t.presentation = +w[4];
    if (w[1] === 'sendbox' && w[3] === 'presentation_rect') t.rect = w.slice(4, 8).map(Number);
  });
  const overlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
  const check = (state, shown) => {
    const S = strip.SpecView, G = strip.GroupView;
    assert.ok(!(S.presentation && G.presentation && overlap(S.rect, G.rect)), `${state}: the strip views share screen area ${JSON.stringify(strip)}`);
    const vis = shown === 'spec' ? S : G;
    assert.ok(vis.presentation && !vis.hidden && vis.rect.join() === '4,4,344,161', `${state}: the ${shown} view is shown in the strip`);
  };
  check('on load', 'spec');
  apply(msgFor('GroupView')); check('View = Grp', 'grp');
  apply(msgFor('SpecView')); check('View = Spec', 'spec');
  apply(msgFor('GroupView')); check('View = Grp again', 'grp');
});
