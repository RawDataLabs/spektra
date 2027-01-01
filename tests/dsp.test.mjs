// DSP unit tests for src/spektra/spektra.js (run: node --test tests/)
// Loads the unmodified device script in a sandbox with stub Max globals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../src/shared/render-gate.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../src/shared/skin-theme.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../src/spektra/spektra.js', import.meta.url), 'utf8');

function load() {
  const module = { exports: {} };
  const sandbox = {
    module, Math, Date, Float64Array, Float32Array, Uint32Array, Uint8Array, String, Array, isNaN,
    mgraphics: { init() {}, redraw() {}, size: [400, 160] },
    Task: class { constructor() { this.interval = 0; } repeat() {} cancel() {} },
    Buffer: class {}, max: { getcolor: () => [0, 0, 0, 1] }, outlet() {}, post() {},
  };
  vm.runInNewContext(SRC, sandbox, { filename: 'spektra.js' });
  return module.exports;
}

const SR = 48000;
function sine(n, f, amp = 1, phase = 0.3) {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = amp * Math.sin(2 * Math.PI * f * i / SR + phase);
  return a;
}
const db = (p) => 10 * Math.log10(Math.max(p, 1e-30));

test('FFT of a 1 kHz sine peaks at 1 kHz (±1 bin) and reads ~0 dBFS, every FFT size', () => {
  const S = load();
  for (const n of S.FFT_SIZES) {
    const e = S.makeEngine(n, SR);
    const x = sine(n, 1000);
    for (const mode of [0, 1, 3]) {             // stereo (two-for-one FFT), L, Mid
      S.computePower(e, x, x, 0, mode);
      let k = 0; for (let i = 1; i < e.bins; i++) if (e.pw[i] > e.pw[k]) k = i;
      const binHz = SR / n;
      assert.ok(Math.abs(k * binHz - 1000) <= binHz, `n=${n} mode=${mode} peak at ${k * binHz} Hz`);
      const lvl = db(e.pw[k]);
      assert.ok(lvl <= 0.05 && lvl > -1.5, `n=${n} mode=${mode} peak level ${lvl.toFixed(2)} dB`);
    }
  }
});

test('Stereo mode is the power average of L and R; Side of a mono signal is silent', () => {
  const S = load();
  const n = 4096, e = S.makeEngine(n, SR);
  const L = sine(n, 500), R = sine(n, 3000, 0.5);
  S.computePower(e, L, R, 0, 1); const pL = Float64Array.from(e.pw);
  S.computePower(e, L, R, 0, 2); const pR = Float64Array.from(e.pw);
  S.computePower(e, L, R, 0, 0);
  for (let k = 0; k < e.bins; k += 7) {
    const want = 0.5 * (pL[k] + pR[k]);
    assert.ok(Math.abs(e.pw[k] - want) <= 1e-9 + 1e-6 * want, `bin ${k}`);
  }
  S.computePower(e, L, L, 0, 4);
  assert.ok(Math.max(...e.pw) < 1e-20, 'side of mono is silent');
});

test('Slope tilt is 0 dB at the 1 kHz pivot and ±slope per octave', () => {
  const S = load();
  assert.ok(Math.abs(S.slopeDb(1000, 4.5)) < 1e-12);
  assert.ok(Math.abs(S.slopeDb(2000, 4.5) - 4.5) < 1e-12);
  assert.ok(Math.abs(S.slopeDb(500, 4.5) + 4.5) < 1e-12);
  assert.ok(Math.abs(S.slopeDb(20000, 3) - 3 * Math.log2(20)) < 1e-12);
  assert.ok(Math.abs(S.slopeDb(123, 0)) < 1e-12);
});

test('Note readout: 440 Hz → A4 +0c, cents and octaves are correct', () => {
  const S = load();
  assert.equal(S.noteName(440), 'A4 +0c');
  assert.equal(S.noteName(110 * Math.pow(2, 12 / 1200)), 'A2 +12c');
  assert.equal(S.noteName(261.6256), 'C4 +0c');
  assert.equal(S.noteName(440 * Math.pow(2, -30 / 1200)), 'A4 -30c');
  assert.equal(S.noteName(55 * Math.pow(2, 49 / 1200)), 'A1 +49c');
  assert.equal(S.noteName(27.5), 'A0 +0c');
});

function gridPeak(S, e) {
  let i = 0; for (let j = 1; j < S.NPTS; j++) if (e.dbRaw[j] > e.dbRaw[i]) i = j;
  // smoothing gives a flat-topped peak: report the log-centre of the top 0.5 dB plateau
  let a = i, b = i;
  while (a > 0 && e.dbRaw[a - 1] > e.dbRaw[i] - 0.5) a--;
  while (b < S.NPTS - 1 && e.dbRaw[b + 1] > e.dbRaw[i] - 0.5) b++;
  return { i, f: Math.sqrt(e.gridF[a] * e.gridF[b]), db: e.dbRaw[i] };
}

test('Fractional-octave smoothing: flat stays flat, a sine widens and stays centred', () => {
  const S = load();
  const n = 8192;
  const SMOOTH_HALF = [1 / 24, 1 / 24, 1 / 12, 1 / 6];   // allowed centre offset (octaves) per setting
  const widths = [];
  for (const s of [0, 1, 2, 3]) {
    S.cfg.smoothIndex = s;
    const e = S.makeEngine(n, SR);
    // flat spectrum stays flat (within float noise) at every smoothing setting
    e.avgP.fill(1e-6); S.smoothToGrid(e);
    for (let i = 0; i < S.NPTS; i++) assert.ok(Math.abs(e.dbRaw[i] + 60) < 1e-6, `flat s=${s} i=${i}`);
    // 1 kHz sine
    S.computePower(e, sine(n, 1000), sine(n, 1000), 0, 1);
    e.avgP.set(e.pw); S.smoothToGrid(e);
    const p = gridPeak(S, e);
    const i1k = Math.round((S.NPTS - 1) * Math.log(1000 / 20) / Math.log(1000));
    assert.ok(e.dbRaw[i1k] > p.db - 1.5, `s=${s} 1 kHz is ${(p.db - e.dbRaw[i1k]).toFixed(2)} dB below the peak`);
    assert.ok(Math.abs(Math.log2(p.f / 1000)) < SMOOTH_HALF[s], `s=${s} plateau centre ${p.f.toFixed(1)} Hz`);
    let w = 0; for (let i = 0; i < S.NPTS; i++) if (e.dbRaw[i] > p.db - 6) w++;
    widths.push(w);
    if (s === 0) assert.ok(p.db > -1.5, `unsmoothed sine peak ${p.db}`);
  }
  for (let s = 1; s < 4; s++) assert.ok(widths[s] > widths[s - 1], `width grows with smoothing: ${widths}`);
});

test('Averaging: exponential reaches ~63% after one time constant; Infinite is the running mean', () => {
  const S = load();
  const e = S.makeEngine(2048, SR);
  S.cfg.avgIndex = 1;                       // 300 ms
  S.resetAverage(e);
  e.pw.fill(0); S.applyAverage(e, 0.033);   // first frame seeds the average
  e.pw.fill(1);
  for (let t = 0; t < 0.3 - 1e-9; t += 0.03) S.applyAverage(e, 0.03);
  assert.ok(Math.abs(e.avgP[10] - (1 - Math.exp(-1))) < 0.01, `after tau: ${e.avgP[10]}`);
  S.cfg.avgIndex = 0;                       // Fast settles faster than Slow
  S.resetAverage(e); e.pw.fill(0); S.applyAverage(e, 0.03); e.pw.fill(1); S.applyAverage(e, 0.1);
  const fast = e.avgP[10];
  S.cfg.avgIndex = 2;
  S.resetAverage(e); e.pw.fill(0); S.applyAverage(e, 0.03); e.pw.fill(1); S.applyAverage(e, 0.1);
  assert.ok(fast > e.avgP[10], 'fast > slow');
  S.cfg.avgIndex = 3;                       // Infinite
  S.resetAverage(e);
  [1, 2, 3, 4, 10].forEach((v) => { e.pw.fill(v); S.applyAverage(e, 0.03); });
  assert.ok(Math.abs(e.avgP[5] - 4) < 1e-12, `running mean ${e.avgP[5]}`);
  S.cfg.avgIndex = 1;
});
