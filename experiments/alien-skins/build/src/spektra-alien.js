/*
 * Spektra Alien 1.1.0 — spectrum analyzer display for Max for Live (Max 9, v8ui)
 * Based on Spektra 0.9.1 (stereo + meter-label fixes) plus selectable alien skins.
 * Built by experiments/alien-skins/build/build-alien.mjs: AlienKit + skins are prepended to this file.
 *
 * One script, two roles: analyzer (reads a device-local ring buffer~ written
 * by poke~, runs a Hann-windowed radix-2 FFT, averaging, fractional-octave
 * smoothing, slope tilt, peak hold, meters) and renderer (mgraphics).
 * Analysis runs only inside paint(), so it pauses when the view is hidden.
 *
 * Messages (from live.* parameters via [s ---spektra_cfg]):
 *   ring <buffer>  meta <buffer>  sr <hz>  fft <0-3>  avg <0-3>  smooth <0-3>
 *   slope <dB/oct>  chan <0-4>  range <floor dB>  freeze <0/1>  resetpeak
 *   bigview <0/1>  skin <0-5>  (0 Classic, 1 Dome, 2 Terrain, 3 Signal, 4 Glyph, 5 Bloom)
 *
 * mgraphics → HTML canvas shim mapping (experiments/mockups/shim.js):
 *   set_source_rgba        → ctx.fillStyle / ctx.strokeStyle
 *   pattern_create_linear  → ctx.createLinearGradient (+ add_color_stop_rgba)
 *   move_to/line_to/close_path/rectangle/rectangle_rounded/arc → path ops
 *   fill/stroke (+_preserve) → ctx.fill/ctx.stroke (+ beginPath unless preserve)
 *   set_line_width/set_dash → ctx.lineWidth / ctx.setLineDash
 *   select_font_face/set_font_size/show_text/text_measure → ctx.font/fillText/measureText
 *   save/restore/translate → same
 * Glow is stacked wider semi-transparent strokes (no blur filters).
 */

autowatch = 0;
inlets = 1;
outlets = 1;

mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

var self = this;

// ------------------------------------------------------------------ constants
var RING = 65536;            // ring buffer~ length in samples (gen~ counter wraps here)
var SAFETY = 512;            // samples kept away from the write head
var F_MIN = 20, F_MAX = 20000, DB_TOP = 6;
var NPTS = 640;              // log-spaced display grid points
var FFT_SIZES = [2048, 4096, 8192, 16384];
var AVG_TAUS = [0.08, 0.3, 1.0, -1];           // seconds, -1 = infinite
var AVG_LABELS = ["Fast", "300 ms", "Slow", "Infinite"];
var SMOOTH_OCT = [0, 1 / 12, 1 / 6, 1 / 3];
var SMOOTH_LABELS = ["No smoothing", "1/12 oct", "1/6 oct", "1/3 oct"];
var CHAN_LABELS = ["Stereo", "Left", "Right", "Mid", "Side"];
var PEAK_DECAY_DB_S = 10;
var METER_FALL_DB_S = 20;
var METER_MIN_DB = -60;
var NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
var FONT = "Ableton Sans Medium";
var FONT_BOLD = "Ableton Sans Bold";

// ------------------------------------------------------------------ state
var cfg = { sr: 48000, fftIndex: 1, avgIndex: 1, smoothIndex: 2, slope: 4.5,
            chan: 0, floor: -90, freeze: 0, big: 0, skin: 0 };

var ringBuf = null, metaBuf = null;
var eng = null;              // analyzer state, rebuilt on fft/sr change
var hover = null;            // {x, y} while mouse is over the plot
var lastPaint = 0;

// ------------------------------------------------------------------ alien skins (Alien 1.1.0)
// Skin index → AlienSkins factory id (kit + skins are prepended by the build). 0 = Classic renderer below.
var SKIN_IDS = [null, "radar", "terrain", "crt", "glyphs", "bloom"];
var SCOPE_N = 256;
var skinInst = null, skinT0 = Date.now();
var skinSpec = { db: new Float64Array(NPTS), f: null, n: NPTS, floor: -90, top: DB_TOP, ok: false };
var skinPeak = new Float64Array(NPTS), skinFreeze = new Float64Array(NPTS);

function drawAlien(W, H, now) {
    var id = SKIN_IDS[cfg.skin];
    if (!skinInst || skinInst.id !== id) skinInst = AlienSkins[id]();
    var e = eng, ok = !!(e && e.hasData), i;
    skinSpec.ok = ok; skinSpec.floor = cfg.floor;
    if (e) {
        skinSpec.f = e.gridF;
        for (i = 0; i < NPTS; i++) {
            var s = slopeDb(e.gridF[i], cfg.slope);
            skinSpec.db[i] = e.dbRaw[i] + s;
            skinPeak[i] = e.peakRaw[i] + s;
            if (e.frozen) skinFreeze[i] = e.frozen[i] + s;
        }
    }
    var badges = [];
    if (cfg.chan !== 0) badges.push([CHAN_LABELS[cfg.chan].toUpperCase(), "accent"]);
    if (cfg.freeze) badges.push(["FROZEN", "ghost"]);
    if (AVG_TAUS[cfg.avgIndex] < 0) badges.push(["\u221e AVG", "label"]);
    var info = "FFT " + FFT_SIZES[cfg.fftIndex] + "  \u00b7  Avg " + AVG_LABELS[cfg.avgIndex] + "  \u00b7  " +
               SMOOTH_LABELS[cfg.smoothIndex] + "  \u00b7  Slope " + cfg.slope.toFixed(1) + " dB/oct  \u00b7  " +
               CHAN_LABELS[cfg.chan] + "  \u00b7  " + (cfg.sr / 1000).toFixed(1) + " kHz";
    skinInst.draw(mgraphics, W, H, skinSpec, ok ? skinPeak : null, ok && e.frozen ? skinFreeze : null,
                  e ? e.meters : null, (now - skinT0) / 1000, AlienKit.theme(pal.bg),
                  { hover: hover, badges: badges, info: info });
}
var pal = null, palTime = 0;

// ------------------------------------------------------------------ messages
function ring(name) {
    try {
        ringBuf = new Buffer(String(name));
        if (ringBuf.framecount() < RING) ringBuf.send("sizeinsamps", RING);
    } catch (e) { ringBuf = null; }
}
function meta(name) {
    try { metaBuf = new Buffer(String(name)); } catch (e) { metaBuf = null; }
}
function sr(v) { v = +v; if (v > 1000 && v !== cfg.sr) { cfg.sr = v; eng = null; } }
function fft(i) { i = clampInt(i, 0, 3); if (i !== cfg.fftIndex) { cfg.fftIndex = i; eng = null; } redraw(); }
function avg(i) { i = clampInt(i, 0, 3); if (i !== cfg.avgIndex) { cfg.avgIndex = i; if (eng) resetAverage(eng); } redraw(); }
function smooth(i) { i = clampInt(i, 0, 3); if (i !== cfg.smoothIndex) { cfg.smoothIndex = i; if (eng) buildGrid(eng); } redraw(); }
function slope(v) { cfg.slope = clamp(+v || 0, 0, 6); redraw(); }
function chan(i) { i = clampInt(i, 0, 4); if (i !== cfg.chan) { cfg.chan = i; if (eng) { resetAverage(eng); resetPeak(eng); } } redraw(); }
function range(v) { cfg.floor = clamp(+v || -90, -120, -30); redraw(); }
function freeze(v) {
    cfg.freeze = (+v) ? 1 : 0;
    if (eng) eng.frozen = cfg.freeze && eng.hasData ? copyArr(eng.dbRaw) : null;
    redraw();
}
function resetpeak() { if (eng) { resetPeak(eng); if (AVG_TAUS[cfg.avgIndex] < 0) resetAverage(eng); eng.meters.clip = [0, 0]; } redraw(); }
function bigview(v) { cfg.big = (+v) ? 1 : 0; }
function skin(i) { i = clampInt(i, 0, SKIN_IDS.length - 1); if (i !== cfg.skin) { cfg.skin = i; skinInst = null; } redraw(); }
function bang() { redraw(); }

function redraw() { mgraphics.redraw(); }

// ------------------------------------------------------------------ animation
var tick = new Task(function () {
    if (cfg.big) fitToWindow();
    mgraphics.redraw();
}, this);
tick.interval = 33;
tick.repeat();

function notifydeleted() { tick.cancel(); }

function fitToWindow() {
    try {
        var w = self.patcher.wind;
        if (!w || !w.visible) return;
        var sz = w.size, r = self.box.rect;
        var bw = Math.round(sz[0]), bh = Math.round(sz[1]);
        if (bw > 200 && bh > 120 && (Math.abs(r[2] - r[0] - bw) > 1 || Math.abs(r[3] - r[1] - bh) > 1 || r[0] !== 0 || r[1] !== 0))
            self.box.rect = [0, 0, bw, bh];
    } catch (e) { /* window API unavailable: keep fixed size */ }
}

// ------------------------------------------------------------------ math utils
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function clampInt(v, lo, hi) { return clamp(Math.round(+v || 0), lo, hi); }
function copyArr(a) { var b = new Float64Array(a.length); b.set(a); return b; }
function lin2db(p) { return 10 * Math.log(p > 1e-30 ? p : 1e-30) / Math.LN10; }  // power → dB
function amp2db(a) { return 20 * Math.log(a > 1e-15 ? a : 1e-15) / Math.LN10; }
function log2(x) { return Math.log(x) / Math.LN2; }

// Slope tilt in dB at frequency f, pivoting at 1 kHz.
function slopeDb(f, dbPerOct) { return dbPerOct * log2(f / 1000); }

// Note name with cents, e.g. 440 → "A4 +0c"
function noteName(f) {
    if (!(f > 0)) return "";
    var midi = 69 + 12 * log2(f / 440);
    var n = Math.round(midi);
    var cents = Math.round((midi - n) * 100);
    var name = NOTE_NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
    return name + " " + (cents >= 0 ? "+" : "") + cents + "c";
}

function fmtHz(f) {
    if (f < 100) return f.toFixed(1) + " Hz";
    if (f < 1000) return f.toFixed(0) + " Hz";
    return (f / 1000).toFixed(f < 10000 ? 2 : 1) + " kHz";
}
function fmtDb(d) { return (d > 0 ? "+" : (d < 0 ? "\u2212" : "")) + Math.abs(d).toFixed(1) + " dB"; }

// ------------------------------------------------------------------ FFT
function makeEngine(n, rate) {
    var e = { n: n, sr: rate, bins: n / 2 + 1 };
    e.win = new Float64Array(n);
    for (var i = 0; i < n; i++) e.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    e.re = new Float64Array(n); e.im = new Float64Array(n);
    e.rev = new Uint32Array(n);
    var bits = Math.round(log2(n));
    for (i = 0; i < n; i++) {
        var r = 0, x = i;
        for (var b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
        e.rev[i] = r;
    }
    e.cosT = new Float64Array(n / 2); e.sinT = new Float64Array(n / 2);
    for (i = 0; i < n / 2; i++) { e.cosT[i] = Math.cos(2 * Math.PI * i / n); e.sinT[i] = Math.sin(2 * Math.PI * i / n); }
    e.pw = new Float64Array(e.bins);       // instantaneous power
    e.avgP = new Float64Array(e.bins);     // averaged power
    e.prefix = new Float64Array(e.bins + 1);
    e.L = new Float32Array(24000); e.R = new Float32Array(24000);
    e.gridF = new Float64Array(NPTS); e.kl = new Float64Array(NPTS); e.kh = new Float64Array(NPTS); e.kc = new Float64Array(NPTS);
    e.dbRaw = new Float64Array(NPTS);       // smoothed dB, before slope
    e.peakRaw = new Float64Array(NPTS);
    e.frozen = null;
    e.hasData = false;
    e.lastIdx = -1; e.lastT = 0;
    e.meters = { pk: [0, 0], hold: [0, 0], holdT: [0, 0], ms: [0, 0], eLR: 0, eLL: 0, eRR: 0, corr: 0, clip: [0, 0],
                 scope: { L: new Float32Array(SCOPE_N), R: new Float32Array(SCOPE_N), n: SCOPE_N } };
    for (i = 0; i < NPTS; i++) e.gridF[i] = F_MIN * Math.pow(F_MAX / F_MIN, i / (NPTS - 1));
    resetAverage(e); resetPeak(e); buildGrid(e);
    return e;
}

// In-place iterative radix-2 complex FFT (forward, e^{-i2πkn/N}).
function fftRun(e, re, im) {
    var n = e.n, rev = e.rev, i, j, t;
    for (i = 0; i < n; i++) {
        j = rev[i];
        if (j > i) { t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (var size = 2; size <= n; size <<= 1) {
        var half = size >> 1, step = n / size;
        for (i = 0; i < n; i += size) {
            for (j = 0, t = 0; j < half; j++, t += step) {
                var a = i + j, b = a + half;
                var c = e.cosT[t], s = e.sinT[t];
                var tr = re[b] * c + im[b] * s;
                var ti = im[b] * c - re[b] * s;
                re[b] = re[a] - tr; im[b] = im[a] - ti;
                re[a] += tr; im[a] += ti;
            }
        }
    }
}

// Fill e.pw with single-sided power, scaled so a full-scale sine reads 0 dB.
// mode: 0 stereo (power average of L and R, one complex FFT), 1 L, 2 R, 3 mid, 4 side.
function computePower(e, L, R, off, mode) {
    var n = e.n, re = e.re, im = e.im, w = e.win, i, k;
    var scale = 16 / (n * n);                 // (4/N)^2: Hann coherent gain 0.5, single-sided x2
    if (mode === 0) {
        for (i = 0; i < n; i++) { re[i] = L[off + i] * w[i]; im[i] = R[off + i] * w[i]; }
        fftRun(e, re, im);
        for (k = 0; k < e.bins; k++) {
            var m = (n - k) & (n - 1);
            var xr = 0.5 * (re[k] + re[m]), xi = 0.5 * (im[k] - im[m]);
            var yr = 0.5 * (im[k] + im[m]), yi = -0.5 * (re[k] - re[m]);
            e.pw[k] = 0.5 * (xr * xr + xi * xi + yr * yr + yi * yi) * scale;
        }
    } else {
        for (i = 0; i < n; i++) {
            var l = L[off + i], r = R[off + i], v;
            if (mode === 1) v = l; else if (mode === 2) v = r; else if (mode === 3) v = 0.5 * (l + r); else v = 0.5 * (l - r);
            re[i] = v * w[i]; im[i] = 0;
        }
        fftRun(e, re, im);
        for (k = 0; k < e.bins; k++) e.pw[k] = (re[k] * re[k] + im[k] * im[k]) * scale;
    }
}

function resetAverage(e) { e.avgCount = 0; for (var k = 0; k < e.bins; k++) e.avgP[k] = 0; }
function resetPeak(e) { for (var i = 0; i < NPTS; i++) e.peakRaw[i] = -300; }

// Exponential (or cumulative, for Infinite) power averaging per bin.
function applyAverage(e, dt) {
    var tau = AVG_TAUS[cfg.avgIndex], k;
    if (tau < 0) {
        e.avgCount++;
        var inv = 1 / e.avgCount;
        for (k = 0; k < e.bins; k++) e.avgP[k] += (e.pw[k] - e.avgP[k]) * inv;
    } else {
        var a = e.avgCount === 0 ? 1 : 1 - Math.exp(-dt / tau);
        e.avgCount++;
        for (k = 0; k < e.bins; k++) e.avgP[k] += (e.pw[k] - e.avgP[k]) * a;
    }
}

// Display grid: per log-frequency point, the bin interval it integrates over.
function buildGrid(e) {
    var b = SMOOTH_OCT[cfg.smoothIndex], perBin = e.n / e.sr, maxK = e.bins - 1;
    var halfStep = Math.pow(F_MAX / F_MIN, 0.5 / (NPTS - 1));
    for (var i = 0; i < NPTS; i++) {
        var f = e.gridF[i], lo, hi;
        if (b > 0) { lo = f * Math.pow(2, -b / 2); hi = f * Math.pow(2, b / 2); }
        else { lo = f / halfStep; hi = f * halfStep; }
        e.kc[i] = clamp(f * perBin, 0, maxK);
        e.kl[i] = clamp(lo * perBin, 0, maxK);
        e.kh[i] = clamp(hi * perBin, 0, maxK);
    }
}

// Fractional-octave smoothing: mean power over [kl, kh] (bins treated as
// unit-width cells), linear interpolation when the band is under one bin.
// With smoothing off, the max bin within the pixel band is used.
function smoothToGrid(e) {
    var P = e.avgP, S = e.prefix, k, i, maxK = e.bins - 1;
    S[0] = 0;
    for (k = 0; k < e.bins; k++) S[k + 1] = S[k] + P[k];
    var off = cfg.smoothIndex === 0;
    for (i = 0; i < NPTS; i++) {
        var kl = e.kl[i], kh = e.kh[i], p;
        if (kh - kl <= 1) {
            var j = Math.floor(e.kc[i]), t = e.kc[i] - j;
            p = j >= maxK ? P[maxK] : P[j] * (1 - t) + P[j + 1] * t;
        } else if (off) {
            p = 0;
            for (k = Math.ceil(kl); k <= Math.floor(kh); k++) if (P[k] > p) p = P[k];
        } else {
            p = (cumAt(S, P, kh, maxK) - cumAt(S, P, kl, maxK)) / (kh - kl);
        }
        e.dbRaw[i] = lin2db(p);
    }
}
function cumAt(S, P, x, maxK) {
    var u = x + 0.5, j = Math.floor(u);
    if (j > maxK) return S[maxK + 1];
    return S[j] + (u - j) * P[j];
}

// ------------------------------------------------------------------ source
function peekInto(ch, start, count, out, at) {
    var a = ringBuf.peek(ch, start, count);
    if (typeof a === "number") { out[at] = a; return; }
    for (var i = 0; i < count; i++) out[at + i] = a[i];
}
function readRing(ch, end, len, out) {
    var start = end - len;
    while (start < 0) start += RING;
    if (start + len <= RING) peekInto(ch, start, len, out, 0);
    else { var a = RING - start; peekInto(ch, start, a, out, 0); peekInto(ch, 0, len - a, out, a); }
}
function readIndex() {
    var v = metaBuf.peek(1, 0, 1);
    if (typeof v !== "number") v = v[0];
    return Math.floor(v) % RING;
}

// ------------------------------------------------------------------ analysis step
function update(now) {
    if (!eng || eng.n !== FFT_SIZES[cfg.fftIndex] || eng.sr !== cfg.sr) {
        var frozen = eng ? eng.frozen : null;
        eng = makeEngine(FFT_SIZES[cfg.fftIndex], cfg.sr);
        eng.frozen = frozen;
    }
    var e = eng;
    var dt = e.lastT ? (now - e.lastT) / 1000 : 0.033;
    if (dt < 0.012) return;
    if (dt > 0.5) dt = 0.5;
    e.lastT = now;
    if (!ringBuf || !metaBuf) return;

    var idx;
    try { idx = readIndex(); } catch (err) { return; }
    var newCount = e.lastIdx < 0 ? 0 : (idx - e.lastIdx + RING) % RING;
    e.lastIdx = idx;
    if (newCount > 24000) newCount = 24000;
    var len = Math.max(e.n, newCount);
    var end = (idx + 1 - SAFETY + RING) % RING;
    try { readRing(1, end, len, e.L); readRing(2, end, len, e.R); } catch (err2) { return; }

    updateMeters(e, e.L, e.R, len - newCount, newCount, dt, now);
    if (newCount === 0 && e.hasData) return;   // DSP off: keep last spectrum

    computePower(e, e.L, e.R, len - e.n, cfg.chan);
    applyAverage(e, dt);
    smoothToGrid(e);
    var dec = PEAK_DECAY_DB_S * dt;
    for (var i = 0; i < NPTS; i++) {
        var p = e.peakRaw[i] - dec;
        e.peakRaw[i] = e.dbRaw[i] > p ? e.dbRaw[i] : p;
    }
    e.hasData = true;
    if (cfg.freeze && !e.frozen) e.frozen = copyArr(e.dbRaw);
}

function updateMeters(e, L, R, off, count, dt, now) {
    var m = e.meters, pk = [0, 0], sLL = 0, sRR = 0, sLR = 0, i;
    for (i = off; i < off + count; i++) {
        var l = L[i], r = R[i], al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
        if (al > pk[0]) pk[0] = al;
        if (ar > pk[1]) pk[1] = ar;
        sLL += l * l; sRR += r * r; sLR += l * r;
    }
    var fall = Math.pow(10, -METER_FALL_DB_S * dt / 20);
    var aRms = 1 - Math.exp(-dt / 0.3), aCor = 1 - Math.exp(-dt / 0.5);
    var ms = count > 0 ? [sLL / count, sRR / count] : [0, 0];
    for (var c = 0; c < 2; c++) {
        m.pk[c] = Math.max(pk[c], m.pk[c] * fall);
        if (pk[c] >= m.hold[c]) { m.hold[c] = pk[c]; m.holdT[c] = now; }
        else if (now - m.holdT[c] > 1500) m.hold[c] *= fall;
        if (pk[c] >= 1) m.clip[c] = 1;
        m.ms[c] += (ms[c] - m.ms[c]) * aRms;
    }
    var n = count > 0 ? count : 1;
    m.eLR += (sLR / n - m.eLR) * aCor;
    m.eLL += (sLL / n - m.eLL) * aCor;
    m.eRR += (sRR / n - m.eRR) * aCor;
    var den = Math.sqrt(m.eLL * m.eRR);
    m.corr = den > 1e-10 ? clamp(m.eLR / den, -1, 1) : 0;
    m.active = den > 1e-10;
    // newest SCOPE_N sample pairs (decimated ×2) for the Signal skin's stereo sigil
    var end = off + count, sc = m.scope;
    for (i = 0; i < SCOPE_N; i++) { var j = end - (SCOPE_N - i) * 2; if (j < 0) j = 0; sc.L[i] = L[j]; sc.R[i] = R[j]; }
}

// ------------------------------------------------------------------ palette
// Background derived from Live's theme (live_lcd_bg); accent picked per theme
// family by background luminance: dark → Ice, mid → Amber, light → Indigo.
function themeColor(name, fb) {
    try {
        var c = max.getcolor(name);
        if (c && c.length >= 3 && c[0] === +c[0]) return [c[0], c[1], c[2], c.length > 3 ? c[3] : 1];
    } catch (e) { /* not in Live/Max 9 */ }
    return fb;
}
function luma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }

function computePalette() {
    var bg = themeColor("live_lcd_bg", [0.08, 0.085, 0.095, 1]);
    var L = luma(bg), p = { bg: bg };
    if (L < 0.25) {
        p.family = "dark";
        p.accent = [0.30, 0.86, 0.95, 1]; p.accent2 = [0.55, 0.45, 1.0, 1];
        p.text = [0.86, 0.9, 0.94, 1]; p.ghost = [1.0, 0.72, 0.35, 1];
        p.bgTop = mix(bg, [0.10, 0.16, 0.22, 1], 0.55); p.bgBot = mix(bg, [0, 0, 0, 1], 0.35);
    } else if (L < 0.6) {
        p.family = "mid";
        p.accent = [1.0, 0.72, 0.28, 1]; p.accent2 = [1.0, 0.42, 0.25, 1];
        p.text = [0.95, 0.94, 0.9, 1]; p.ghost = [0.45, 0.85, 1.0, 1];
        p.bgTop = mix(bg, [0.30, 0.28, 0.25, 1], 0.35); p.bgBot = mix(bg, [0.08, 0.08, 0.09, 1], 0.45);
    } else {
        p.family = "light";
        p.accent = [0.22, 0.30, 0.86, 1]; p.accent2 = [0.62, 0.25, 0.85, 1];
        p.text = [0.16, 0.17, 0.22, 1]; p.ghost = [0.90, 0.35, 0.20, 1];
        p.bgTop = mix(bg, [1, 1, 1, 1], 0.55); p.bgBot = mix(bg, [0.80, 0.82, 0.88, 1], 0.35);
    }
    p.dark = L < 0.6;
    p.grid = [p.text[0], p.text[1], p.text[2], p.dark ? 0.07 : 0.10];
    p.gridMajor = [p.text[0], p.text[1], p.text[2], p.dark ? 0.15 : 0.20];
    p.label = [p.text[0], p.text[1], p.text[2], 0.55];
    p.peak = p.dark ? [1, 1, 1, 0.55] : [0.1, 0.1, 0.2, 0.5];
    p.panel = p.dark ? [0, 0, 0, 0.62] : [1, 1, 1, 0.85];
    p.warn = [1.0, 0.33, 0.30, 1];
    p.meterRms = p.accent; p.meterPk = mix(p.accent, [1, 1, 1, 1], 0.5);
    return p;
}

// ------------------------------------------------------------------ geometry
function freqToX(f, r) { return r.x + r.w * Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN); }
function xToFreq(x, r) { return F_MIN * Math.pow(F_MAX / F_MIN, (x - r.x) / r.w); }
function dbToY(db, r) { return r.y + r.h * (DB_TOP - db) / (DB_TOP - cfg.floor); }

function layout(W, H) {
    var big = H >= 220;
    var L = { big: big, W: W, H: H };
    var mw = big ? 86 : 42, head = big ? 26 : 0;
    L.plot = { x: 1, y: 1 + head, w: W - mw - 3, h: H - 2 - head };
    L.meter = { x: W - mw, y: 1 + head, w: mw - 1, h: H - 2 - head };
    L.fs = big ? 11 : 8.5;
    return L;
}

// ------------------------------------------------------------------ drawing
function rgba(c, a) { mgraphics.set_source_rgba(c[0], c[1], c[2], a === undefined ? c[3] : a); }
function text(s, x, y) { mgraphics.move_to(x, y); mgraphics.show_text(s); }
function textW(s) { var m = mgraphics.text_measure(s); return m[0]; }

function paint() {
    var now = Date.now();
    lastPaint = now;
    if (!pal || now - palTime > 500) { pal = computePalette(); palTime = now; }
    update(now);

    var sz = mgraphics.size, W = sz[0], H = sz[1];
    if (cfg.skin > 0) { drawAlien(W, H, now); return; }
    var Lo = layout(W, H);
    drawBackground(Lo);
    drawGrid(Lo.plot, Lo);
    if (eng && eng.hasData) {
        if (eng.frozen) drawFreeze(Lo.plot);
        drawCurve(Lo.plot);
        drawPeak(Lo.plot);
    }
    drawBadges(Lo);
    if (Lo.big) drawHeader(Lo);
    drawMeters(Lo.meter, Lo);
    if (hover) drawReadout(Lo.plot, Lo);
}

function drawBackground(Lo) {
    var g = mgraphics.pattern_create_linear(0, 0, 0, Lo.H);
    g.add_color_stop_rgba(0, pal.bgTop[0], pal.bgTop[1], pal.bgTop[2], 1);
    g.add_color_stop_rgba(1, pal.bgBot[0], pal.bgBot[1], pal.bgBot[2], 1);
    mgraphics.set_source(g);
    mgraphics.rectangle_rounded(0, 0, Lo.W, Lo.H, 6, 6);
    mgraphics.fill();
    // separators
    rgba(pal.gridMajor);
    mgraphics.set_line_width(1);
    mgraphics.move_to(Lo.meter.x - 1.5, Lo.meter.y + 3); mgraphics.line_to(Lo.meter.x - 1.5, Lo.meter.y + Lo.meter.h - 3);
    mgraphics.stroke();
}

var GRID_F = [20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900,
              1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000];
var LABEL_F_BIG = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
var LABEL_F_SMALL = [50, 100, 200, 500, 1000, 2000, 5000, 10000];

function drawGrid(r, Lo) {
    var i, x, y, db;
    mgraphics.set_line_width(1);
    for (i = 0; i < GRID_F.length; i++) {
        var f = GRID_F[i], major = (f === 100 || f === 1000 || f === 10000);
        x = Math.round(freqToX(f, r)) + 0.5;
        rgba(major ? pal.gridMajor : pal.grid);
        mgraphics.move_to(x, r.y); mgraphics.line_to(x, r.y + r.h); mgraphics.stroke();
    }
    var step = 10;
    for (db = 0; db >= cfg.floor; db -= step) {
        y = Math.round(dbToY(db, r)) + 0.5;
        rgba(db === 0 ? pal.gridMajor : pal.grid);
        mgraphics.move_to(r.x, y); mgraphics.line_to(r.x + r.w, y); mgraphics.stroke();
    }
    // labels
    mgraphics.select_font_face(FONT);
    mgraphics.set_font_size(Lo.fs);
    rgba(pal.label);
    var lf = Lo.big ? LABEL_F_BIG : LABEL_F_SMALL;
    for (i = 0; i < lf.length; i++) {
        var s = lf[i] >= 1000 ? (lf[i] / 1000) + "k" : String(lf[i]);
        x = freqToX(lf[i], r);
        var tw = textW(s);
        text(s, clamp(x - tw / 2, r.x + 2, r.x + r.w - tw - 2), r.y + r.h - 3);
    }
    var lstep = Lo.big ? 10 : 20;
    for (db = 0; db > cfg.floor + 4; db -= lstep) {
        y = dbToY(db, r);
        if (y < r.y + Lo.fs) continue;
        text(String(db), r.x + 3, y - 2);
    }
}

function curveY(raw, i, r) { return dbToY(raw[i] + slopeDb(eng.gridF[i], cfg.slope), r); }

function tracePath(raw, r) {
    var top = r.y - 2, bot = r.y + r.h + 2;
    for (var i = 0; i < NPTS; i++) {
        var x = freqToX(eng.gridF[i], r), y = clamp(curveY(raw, i, r), top, bot);
        if (i === 0) mgraphics.move_to(x, y); else mgraphics.line_to(x, y);
    }
}

function drawCurve(r) {
    mgraphics.save();
    var g = mgraphics.pattern_create_linear(0, r.y, 0, r.y + r.h);
    var a = pal.accent, a2 = pal.accent2;
    g.add_color_stop_rgba(0, a[0], a[1], a[2], pal.dark ? 0.50 : 0.42);
    g.add_color_stop_rgba(0.55, a2[0], a2[1], a2[2], pal.dark ? 0.16 : 0.14);
    g.add_color_stop_rgba(1, a2[0], a2[1], a2[2], 0.02);
    mgraphics.new_path();
    tracePathClosed(eng.dbRaw, r);
    mgraphics.set_source(g);
    mgraphics.fill();
    // glow: stacked strokes
    var widths = [7, 4, 2.2, 1.2], alphas = pal.dark ? [0.06, 0.12, 0.35, 1] : [0.05, 0.10, 0.3, 1];
    for (var k = 0; k < widths.length; k++) {
        tracePath(eng.dbRaw, r);
        var c = k === 3 ? mix(a, pal.dark ? [1, 1, 1, 1] : [0, 0, 0, 1], 0.25) : a;
        rgba(c, alphas[k]);
        mgraphics.set_line_width(widths[k]);
        mgraphics.stroke();
    }
    mgraphics.restore();
}
function tracePathClosed(raw, r) {
    tracePath(raw, r);
    mgraphics.line_to(r.x + r.w, r.y + r.h + 2);
    mgraphics.line_to(r.x, r.y + r.h + 2);
    mgraphics.close_path();
}

function drawPeak(r) {
    tracePath(eng.peakRaw, r);
    rgba(pal.peak);
    mgraphics.set_line_width(1);
    mgraphics.stroke();
}

function drawFreeze(r) {
    tracePath(eng.frozen, r);
    rgba(pal.ghost, 0.9);
    mgraphics.set_line_width(1.3);
    mgraphics.set_dash([4, 3]);
    mgraphics.stroke();
    mgraphics.set_dash([]);
}

function drawBadges(Lo) {
    var r = Lo.plot, items = [];
    if (cfg.chan !== 0) items.push([CHAN_LABELS[cfg.chan].toUpperCase(), pal.accent]);
    if (cfg.freeze) items.push(["FROZEN", pal.ghost]);
    if (AVG_TAUS[cfg.avgIndex] < 0) items.push(["\u221e AVG", pal.label]);
    mgraphics.select_font_face(FONT_BOLD);
    mgraphics.set_font_size(Lo.big ? 10 : 7.5);
    var x = r.x + r.w - 4, y = r.y + 4, h = Lo.big ? 16 : 11;
    for (var i = 0; i < items.length; i++) {
        var s = items[i][0], w = textW(s) + (Lo.big ? 10 : 7);
        x -= w;
        rgba(items[i][1], 0.18);
        mgraphics.rectangle_rounded(x, y, w, h, 4, 4); mgraphics.fill();
        rgba(items[i][1], 0.95);
        text(s, x + (Lo.big ? 5 : 3.5), y + h - (Lo.big ? 4.5 : 3));
        x -= 4;
    }
}

function drawHeader(Lo) {
    mgraphics.select_font_face(FONT_BOLD);
    mgraphics.set_font_size(13);
    rgba(pal.accent);
    text("SPEKTRA", 10, 18);
    var tw = textW("SPEKTRA");
    mgraphics.select_font_face(FONT);
    mgraphics.set_font_size(11);
    rgba(pal.label);
    var s = "FFT " + FFT_SIZES[cfg.fftIndex] + "  \u00b7  Avg " + AVG_LABELS[cfg.avgIndex] +
            "  \u00b7  " + SMOOTH_LABELS[cfg.smoothIndex] + "  \u00b7  Slope " + cfg.slope.toFixed(1) +
            " dB/oct  \u00b7  " + CHAN_LABELS[cfg.chan] + "  \u00b7  " + (cfg.sr / 1000).toFixed(1) + " kHz";
    text(s, 10 + tw + 14, 18);
}

function meterY(db, top, h) { return top + h * (DB_TOP - clamp(db, METER_MIN_DB, DB_TOP)) / (DB_TOP - METER_MIN_DB); }

function drawMeters(r, Lo) {
    var m = eng ? eng.meters : null;
    var big = Lo.big, fs = big ? 9.5 : 7.5;
    mgraphics.select_font_face(FONT);
    mgraphics.set_font_size(fs);
    var corrH = big ? 50 : 20, headH = big ? 14 : 10;
    var top = r.y + headH, h = r.h - headH - corrH - 4;
    var bw = big ? 14 : 9, gap = big ? 6 : 3;
    var x0 = r.x + (big ? 10 : 4);
    var labels = ["L", "R"];
    for (var c = 0; c < 2; c++) {
        var x = x0 + c * (bw + gap);
        rgba(pal.text, pal.dark ? 0.06 : 0.08);
        mgraphics.rectangle_rounded(x, top, bw, h, 2, 2); mgraphics.fill();
        rgba(pal.label);
        text(labels[c], x + bw / 2 - textW(labels[c]) / 2, r.y + headH - 3);
        if (!m) continue;
        // RMS body with gradient
        var yr = meterY(amp2db(Math.sqrt(m.ms[c])), top, h);
        if (yr < top + h) {
            var g = mgraphics.pattern_create_linear(0, top, 0, top + h);
            g.add_color_stop_rgba(0, pal.warn[0], pal.warn[1], pal.warn[2], 0.95);
            g.add_color_stop_rgba((DB_TOP + 6) / (DB_TOP - METER_MIN_DB), pal.accent2[0], pal.accent2[1], pal.accent2[2], 0.9);
            g.add_color_stop_rgba(1, pal.accent[0], pal.accent[1], pal.accent[2], 0.75);
            mgraphics.set_source(g);
            mgraphics.rectangle(x + 1, yr, bw - 2, top + h - yr); mgraphics.fill();
        }
        // sample peak line + hold tick
        var yp = meterY(amp2db(m.pk[c]), top, h);
        rgba(pal.meterPk, 0.9);
        mgraphics.rectangle(x + 1, yp, bw - 2, 1.5); mgraphics.fill();
        var yh = meterY(amp2db(m.hold[c]), top, h);
        rgba(m.hold[c] >= 1 ? pal.warn : pal.text, 0.85);
        mgraphics.rectangle(x, yh - 0.5, bw, 1.5); mgraphics.fill();
        if (m.clip[c]) { rgba(pal.warn); mgraphics.rectangle_rounded(x, top - 3, bw, 3, 1, 1); mgraphics.fill(); }
    }
    // scale ticks
    var sx = x0 + 2 * (bw + gap) - gap + 3;
    var ticks = big ? [0, -6, -12, -18, -24, -36, -48] : [0, -12, -24, -48];
    rgba(pal.label);
    for (var t = 0; t < ticks.length; t++) {
        var ty = meterY(ticks[t], top, h);
        mgraphics.rectangle(sx, Math.round(ty), 3, 1); mgraphics.fill();
        if (big || r.w > 40) text(String(Math.abs(ticks[t])), sx + 5, ty + fs * 0.35);
    }
    if (big && m) {
        rgba(pal.text, 0.85);
        var pkdb = Math.max(amp2db(m.hold[0]), amp2db(m.hold[1]));
        text("Pk " + (pkdb < -99 ? "-inf" : pkdb.toFixed(1)), r.x + 6, top + h + 13);
    }
    drawCorrelation({ x: r.x + 4, y: r.y + r.h - corrH + (big ? 30 : 8), w: r.w - 8, h: big ? 8 : 6 }, m, big, fs);
}

function drawCorrelation(r, m, big, fs) {
    rgba(pal.text, pal.dark ? 0.08 : 0.10);
    mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 3, 3); mgraphics.fill();
    var cx = r.x + r.w / 2;
    rgba(pal.gridMajor);
    mgraphics.rectangle(Math.round(cx), r.y - 1, 1, r.h + 2); mgraphics.fill();
    var v = m ? m.corr : 0, on = m && m.active;
    var col = v < 0 ? pal.warn : pal.accent;
    var vx = cx + v * (r.w / 2 - 2);
    if (on) {
        rgba(col, 0.45);
        mgraphics.rectangle(Math.min(cx, vx), r.y + 1, Math.abs(vx - cx), r.h - 2); mgraphics.fill();
        rgba(col, 1);
        mgraphics.rectangle_rounded(vx - 1.5, r.y - 1, 3, r.h + 2, 1.5, 1.5); mgraphics.fill();
    }
    mgraphics.set_font_size(fs);
    rgba(on ? pal.text : pal.label, on ? 0.9 : 0.5);
    var s = (on ? (v >= 0 ? "+" : "\u2212") + Math.abs(v).toFixed(2) : "\u2014");
    var label = big ? "Corr " + s : s;
    text(label, r.x + r.w / 2 - textW(label) / 2, r.y - 3);
    if (big) {
        rgba(pal.label);
        text("\u22121", r.x, r.y + r.h + 10);
        text("+1", r.x + r.w - textW("+1"), r.y + r.h + 10);
    }
}

function drawReadout(r, Lo) {
    if (hover.x < r.x || hover.x > r.x + r.w || hover.y < r.y || hover.y > r.y + r.h) return;
    var f = xToFreq(hover.x, r);
    var db = null;
    if (eng && eng.hasData) {
        var pos = (NPTS - 1) * Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN);
        var i = clamp(Math.floor(pos), 0, NPTS - 2), t = pos - i;
        db = eng.dbRaw[i] * (1 - t) + eng.dbRaw[i + 1] * t + slopeDb(f, cfg.slope);
    }
    var x = Math.round(hover.x) + 0.5;
    rgba(pal.text, 0.35);
    mgraphics.set_line_width(1);
    mgraphics.move_to(x, r.y); mgraphics.line_to(x, r.y + r.h); mgraphics.stroke();
    if (db !== null) {
        var y = clamp(dbToY(db, r), r.y, r.y + r.h);
        rgba(pal.accent, 0.3); mgraphics.arc(x, y, 5, 0, Math.PI * 2); mgraphics.fill();
        rgba(pal.text, 1); mgraphics.arc(x, y, 2.2, 0, Math.PI * 2); mgraphics.fill();
    }
    var s = fmtHz(f) + "   " + (db === null ? "" : fmtDb(db) + "   ") + noteName(f);
    mgraphics.select_font_face(FONT);
    mgraphics.set_font_size(Lo.big ? 11.5 : 8.5);
    var pad = Lo.big ? 7 : 4, w = textW(s) + pad * 2, h = Lo.big ? 20 : 13;
    var bx = hover.x + 10; if (bx + w > r.x + r.w - 2) bx = hover.x - 10 - w;
    var by = clamp(hover.y - h - 8, r.y + 2, r.y + r.h - h - 2);
    rgba(pal.panel);
    mgraphics.rectangle_rounded(bx, by, w, h, 4, 4); mgraphics.fill();
    rgba(pal.accent, 0.6);
    mgraphics.set_line_width(1);
    mgraphics.rectangle_rounded(bx + 0.5, by + 0.5, w - 1, h - 1, 4, 4); mgraphics.stroke();
    rgba(pal.text);
    text(s, bx + pad, by + h - (Lo.big ? 6 : 3.5));
}

// ------------------------------------------------------------------ mouse
function onidle(x, y) { hover = { x: x, y: y }; }
function onidleout() { hover = null; }
function onclick(x, y) {
    resetpeak();
    outlet(0, "resetpeak");
}
function ondrag(x, y) { hover = { x: x, y: y }; }

// Exposed for Node unit tests (module is undefined inside Max).
if (typeof module !== "undefined" && module.exports) {
    module.exports = { makeEngine: makeEngine, computePower: computePower, applyAverage: applyAverage,
        smoothToGrid: smoothToGrid, buildGrid: buildGrid, slopeDb: slopeDb, noteName: noteName,
        resetAverage: resetAverage, cfg: cfg, NPTS: NPTS, FFT_SIZES: FFT_SIZES };
}
