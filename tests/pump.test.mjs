// Spektra Pump tests: the gen~ ducker (translated from src/pump/pump.genexpr) and the curve UI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { compileGen } from './gen-js.mjs';

const GEN = compileGen(readFileSync(new URL('../src/pump/pump.genexpr', import.meta.url), 'utf8'));
const SR = 48000;
const rmsDb = (a) => 10 * Math.log10(a.reduce((s, x) => s + x * x, 0) / a.length);

// run n samples of a stereo sine through the ducker at a fixed beat phase
function run(setup, f, n = SR, phase = () => 0.1) {
  const g = GEN.instance(SR); Object.assign(g.P, setup);
  const out = [];
  for (let i = 0; i < n; i++) { const x = Math.sin(2 * Math.PI * f * i / SR) * 0.5; const [o] = g.step(x, x, phase(i)); out.push(o); }
  return out.slice(n / 2);
}
const FLAT_DUCK = { x0: 0, y0: 1, x1: 1, y1: 1, x2: 1, y2: 1, x3: 1, y3: 1, x4: 1, y4: 1, x5: 1, y5: 1, x6: 1, y6: 1, x7: 1, y7: 1 };

test('gen code uses only known identifiers and has the expected I/O', () => {
  assert.deepEqual(GEN.ins, ['in1', 'in2', 'in3']);
  assert.deepEqual(GEN.outs, ['out1', 'out2']);
  for (const p of ['on', 'depth', 'wet', 'band', 'offset']) assert.ok(p in GEN.params, p);
  for (let i = 0; i < 8; i++) assert.ok(`x${i}` in GEN.params && `y${i}` in GEN.params);
});

test('off is bit-exact pass-through in every band', () => {
  for (const band of [0, 1, 2]) for (const setup of [{ on: 0 }]) {
    const g = GEN.instance(SR); Object.assign(g.P, FLAT_DUCK, setup, { band });
    for (let i = 0; i < 4000; i++) {
      const l = Math.sin(i * 0.01) * 0.7 + (Math.random() - 0.5) * 0.1, r = Math.cos(i * 0.013) * 0.6;
      const [o1, o2] = g.step(l, r, (i / 9000) % 1);
      assert.equal(o1, l); assert.equal(o2, r);
    }
  }
});

test('Sub band ducks 40 Hz by the depth and leaves 2 kHz alone', () => {
  const dry40 = rmsDb(run({ on: 0 }, 40)), dry2k = rmsDb(run({ on: 0 }, 2000));
  const sub40 = rmsDb(run({ ...FLAT_DUCK, band: 0, depth: 12 }, 40)), sub2k = rmsDb(run({ ...FLAT_DUCK, band: 0, depth: 12 }, 2000));
  assert.ok(Math.abs(dry40 - sub40 - 12) < 1.5, `40 Hz ducked ${(dry40 - sub40).toFixed(2)} dB`);
  assert.ok(Math.abs(dry2k - sub2k) < 0.2, `2 kHz changed ${(dry2k - sub2k).toFixed(2)} dB`);
});

test('on with zero depth is magnitude-flat in every band (LR4 crossover sums all-pass)', () => {
  for (const band of [0, 1, 2]) for (const f of [30, 120, 250, 1000, 5000]) {
    const d = rmsDb(run({ on: 0 }, f)) - rmsDb(run({ ...FLAT_DUCK, band, depth: 0 }, f));
    assert.ok(Math.abs(d) < 0.05, `band ${band} ${f} Hz: ${d.toFixed(3)} dB`);
  }
});

test('Low band ducks 100 Hz but leaves 1 kHz alone', () => {
  const d100 = rmsDb(run({ on: 0 }, 100)) - rmsDb(run({ ...FLAT_DUCK, band: 1, depth: 12 }, 100));
  const d1k = rmsDb(run({ on: 0 }, 1000)) - rmsDb(run({ ...FLAT_DUCK, band: 1, depth: 12 }, 1000));
  assert.ok(d100 > 9, `100 Hz ducked ${d100.toFixed(2)} dB`);
  assert.ok(Math.abs(d1k) < 0.2, `1 kHz changed ${d1k.toFixed(2)} dB`);
});

test('Full band ducks everything by the depth; Wet scales it', () => {
  const dry = rmsDb(run({ on: 0 }, 2000));
  assert.ok(Math.abs(dry - rmsDb(run({ ...FLAT_DUCK, band: 2, depth: 6 }, 2000)) - 6) < 0.1);
  const half = rmsDb(run({ ...FLAT_DUCK, band: 2, depth: 12, wet: 0.5 }, 2000));
  const want = -20 * Math.log10(1 + (Math.pow(10, -12 / 20) - 1) * 0.5);
  assert.ok(Math.abs(dry - half - want) < 0.1, `wet 50%: ${(dry - half).toFixed(2)} vs ${want.toFixed(2)}`);
});

test('the curve follows the beat phase and the Follow offset', () => {
  const g = GEN.instance(SR);
  Object.assign(g.P, { band: 2, depth: 12, x0: 0, y0: 1, x1: 0.1, y1: 1, x2: 0.3, y2: 0, x3: 1, y3: 0, x4: 1, y4: 0, x5: 1, y5: 0, x6: 1, y6: 0, x7: 1, y7: 0 });
  const gainAt = (ph, offset = 0) => { g.P.offset = offset; let o; for (let i = 0; i < 3000; i++) [o] = g.step(1, 1, ph); return o; };
  assert.ok(Math.abs(20 * Math.log10(gainAt(0.05)) + 12) < 0.05, 'full depth during the hold');
  assert.ok(Math.abs(20 * Math.log10(gainAt(0.2)) + 6) < 0.05, 'half way through the release');
  assert.ok(Math.abs(gainAt(0.5) - 1) < 1e-6, 'recovered');
  assert.ok(Math.abs(20 * Math.log10(gainAt(0.55, 0.5)) + 12) < 0.05, 'offset moves the duck to the followed hit');
});

// ---- curve UI (pump-ui.js) messages
function loadPumpUi() {
  const out = [];
  const ctx = vm.createContext({
    Math, Date, Array, Object, String, JSON, Float64Array,
    mgraphics: { init() {}, redraw() {}, size: [304, 161] },
    Task: class { repeat() {} cancel() {} }, max: { getcolor: () => [0, 0, 0, 1] },
    outlet: (i, ...a) => out.push(a.flat()), notifyclients() {}, post() {},
  });
  vm.runInContext(readFileSync(new URL('../src/shared/render-gate.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../src/shared/skin-theme.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../src/pump/pump-ui.js', import.meta.url), 'utf8'), ctx);
  return { ctx, out };
}

test('pump UI sends the curve as 8 gen breakpoints, parking unused points at x = 1', () => {
  const { ctx, out } = loadPumpUi();
  out.length = 0;
  ctx.points(0, 1, 0.1, 1, 0.3, 0);
  const msg = Object.fromEntries(out.filter((m) => /^[xy]\d$/.test(m[0])).map((m) => [m[0], m[1]]));
  assert.deepEqual([msg.x0, msg.y0, msg.x1, msg.y1, msg.x2, msg.y2], [0, 1, 0.1, 1, 0.3, 0]);
  for (let i = 3; i < 8; i++) { assert.equal(msg[`x${i}`], 1); assert.equal(msg[`y${i}`], 0); }
  // every name the UI sends exists as a gen Param
  for (const k of Object.keys(msg)) assert.ok(k in GEN.params, k);
});

test('pump presets move Band and Depth; the blob state round-trips', () => {
  const { ctx, out } = loadPumpUi();
  out.length = 0;
  ctx.presetindex(2);                                  // Techno pump
  assert.deepEqual(JSON.parse(JSON.stringify(out.find((m) => m[0] === 'setband'))), ['setband', 2]);
  assert.deepEqual(JSON.parse(JSON.stringify(out.find((m) => m[0] === 'setdepth'))), ['setdepth', 6]);
  ctx.source('Kicks');
  const saved = ctx.getvalueof();
  const { ctx: ctx2 } = loadPumpUi();
  ctx2.setvalueof(...saved);
  assert.equal(JSON.stringify(ctx2.getvalueof()), JSON.stringify(saved));
  assert.equal(saved[0], 'Kicks');
});

// ---- Follow with Groups: picker, guidance and transport (1.0.2)
const roster = (...rows) => rows.map(([name, state, beats]) => ({ id: name, name, state, beats: beats || 0 }));
const analysedPub = { beats: 8, ms: { sub: new Float64Array(96), low: new Float64Array(96), full: new Float64Array(96) } };

test('Follow picker cycles every Spektra in the group (any state), skipping this track', () => {
  const { ctx } = loadPumpUi();
  ctx.mode(1);
  ctx.groupSource = () => ({ group: 'A', selfName: 'Bass', members: [],
    roster: roster(['Kick', 'stopped'], ['Bass', 'live', 4], ['Hats', 'silent']) });
  const picked = [];
  for (let i = 0; i < 3; i++) { ctx.nextSource(1); picked.push(ctx.getvalueof()[0]); }
  assert.deepEqual(picked, ['Kick', 'Hats', 'Kick']);
  ctx.nextSource(-1);
  assert.equal(ctx.getvalueof()[0], 'Hats', 'shift-click steps back');
});

test('Follow explains what is missing instead of showing an empty display', () => {
  const { ctx } = loadPumpUi();
  ctx.mode(1);
  const say = (src, playing = true) => { const s = ctx.pumpStatus(src, playing); return [s.lines.join(' '), s.foot]; };
  assert.match(say({ group: 'Off', members: [], roster: [] })[0], /Group is \u2013/);
  assert.match(say({ group: 'A', selfName: 'Bass', members: [], roster: roster(['Bass', 'live']) })[0], /No Spektra in Group A yet/);
  const src = { group: 'A', selfName: 'Bass', members: [], roster: roster(['Kick', 'stopped'], ['Bass', 'stopped']) };
  assert.match(say(src)[0], /follows \u2014 pick/);
  ctx.source('Kick');
  assert.match(say(src)[0], /Kick: waiting for Play.*doesn't listen to its audio/);
  ctx.source('Snare');
  assert.match(say(src)[0], /Snare is not in Group A/);
  // analysed source: no guidance; stopped transport and a missing own Spektra get a one-line hint
  ctx.source('Kick');
  const ok = { group: 'A', selfName: 'Bass', members: [{ id: 'Kick', name: 'Kick', pub: analysedPub }], roster: roster(['Kick', 'live', 8]) };
  assert.deepEqual(say(ok, true), ['', 'Add Spektra on this track to see its level here.']);
  assert.deepEqual(say(ok, false), ['', 'Stopped: the curve runs only while Live plays.']);
  // Grid mode needs no source
  ctx.mode(0);
  assert.equal(say({ group: 'Off', members: [], roster: [] })[0], '');
});

test('the display follows plugphasor~ alone: GR from the curve like gen~, stopped when the phase holds', () => {
  const { ctx } = loadPumpUi();
  ctx.points(0, 1, 0.5, 0); ctx.depth(6); ctx.wet(1);
  ctx.play(0.0);
  assert.ok(Math.abs(ctx.st.gain - Math.pow(10, -6 / 20)) < 1e-9, 'full depth at the hit');
  ctx.play(0.25);
  assert.ok(Math.abs(ctx.st.gain - Math.pow(10, -3 / 20)) < 1e-9, 'half way down the ramp');
  ctx.wet(0.5); ctx.play(0.0);
  assert.ok(Math.abs(ctx.st.gain - (1 + (Math.pow(10, -6 / 20) - 1) * 0.5)) < 1e-9, 'wet scales the duck');
  const t = ctx.st.phT;
  assert.equal(ctx.isPlaying(t + 100), true);
  assert.equal(ctx.isPlaying(t + 2000), false, 'phase not moving = transport stopped');
});
