/*
 * Spektra analyzer — copied from src/spektra/spektra.js (0.9.1) for the
 * alien-skins experiment. Same FFT / averaging / smoothing / slope / peak-hold /
 * meters; only the source changed: it reads a JS ring (signal.js) instead of a
 * buffer~. Output is the display data every skin receives.
 */
var SpektraAnalyzer = (function () {
    var RING = 65536, SAFETY = 512;
    var F_MIN = 20, F_MAX = 20000, DB_TOP = 6;
    var NPTS = 640;
    var FFT_SIZES = [2048, 4096, 8192, 16384];
    var AVG_TAUS = [0.08, 0.3, 1.0, -1];
    var AVG_LABELS = ["Fast", "300 ms", "Slow", "Infinite"];
    var SMOOTH_OCT = [0, 1 / 12, 1 / 6, 1 / 3];
    var SMOOTH_LABELS = ["No smoothing", "1/12 oct", "1/6 oct", "1/3 oct"];
    var CHAN_LABELS = ["Stereo", "Left", "Right", "Mid", "Side"];
    var PEAK_DECAY_DB_S = 10, METER_FALL_DB_S = 20;
    var SCOPE_N = 256;

    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
    function clampInt(v, lo, hi) { return clamp(Math.round(+v || 0), lo, hi); }
    function copyArr(a) { var b = new Float64Array(a.length); b.set(a); return b; }
    function lin2db(p) { return 10 * Math.log(p > 1e-30 ? p : 1e-30) / Math.LN10; }
    function log2(x) { return Math.log(x) / Math.LN2; }
    function slopeDb(f, dbPerOct) { return dbPerOct * log2(f / 1000); }

    function create() {
        var cfg = { sr: 48000, fftIndex: 1, avgIndex: 1, smoothIndex: 2, slope: 4.5, chan: 0, floor: -90, freeze: 0 };
        var eng = null;
        var out = { db: new Float64Array(NPTS), peak: new Float64Array(NPTS), freeze: null,
                    f: new Float64Array(NPTS), n: NPTS, floor: cfg.floor, top: DB_TOP, ok: false };
        var frozenDisp = new Float64Array(NPTS);
        var scope = { L: new Float32Array(SCOPE_N), R: new Float32Array(SCOPE_N), n: SCOPE_N };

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
            e.pw = new Float64Array(e.bins); e.avgP = new Float64Array(e.bins); e.prefix = new Float64Array(e.bins + 1);
            e.L = new Float32Array(24000); e.R = new Float32Array(24000);
            e.gridF = new Float64Array(NPTS); e.kl = new Float64Array(NPTS); e.kh = new Float64Array(NPTS); e.kc = new Float64Array(NPTS);
            e.dbRaw = new Float64Array(NPTS); e.peakRaw = new Float64Array(NPTS);
            e.frozen = null; e.hasData = false; e.lastIdx = -1; e.lastT = 0;
            e.meters = { pk: [0, 0], hold: [0, 0], holdT: [0, 0], ms: [0, 0], eLR: 0, eLL: 0, eRR: 0, corr: 0, clip: [0, 0], active: false, scope: scope };
            for (i = 0; i < NPTS; i++) e.gridF[i] = F_MIN * Math.pow(F_MAX / F_MIN, i / (NPTS - 1));
            resetAverage(e); resetPeak(e); buildGrid(e);
            return e;
        }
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
        function computePower(e, L, R, off, mode) {
            var n = e.n, re = e.re, im = e.im, w = e.win, i, k;
            var scale = 16 / (n * n);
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
        function cumAt(S, P, x, maxK) {
            var u = x + 0.5, j = Math.floor(u);
            if (j > maxK) return S[maxK + 1];
            return S[j] + (u - j) * P[j];
        }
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
        function readRing(src, ch, end, len, outArr) {
            var buf = src.ring[ch], start = end - len;
            while (start < 0) start += RING;
            for (var i = 0; i < len; i++) outArr[i] = buf[(start + i) % RING];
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
            m.eLR += (sLR / n - m.eLR) * aCor; m.eLL += (sLL / n - m.eLL) * aCor; m.eRR += (sRR / n - m.eRR) * aCor;
            var den = Math.sqrt(m.eLL * m.eRR);
            m.corr = den > 1e-10 ? clamp(m.eLR / den, -1, 1) : 0;
            m.active = den > 1e-10;
            // Experiment addition: last SCOPE_N samples (decimated x2) for skins with a vectorscope.
            var end = off + count;
            for (i = 0; i < SCOPE_N; i++) { var j = end - (SCOPE_N - i) * 2; if (j < 0) j = 0; scope.L[i] = L[j]; scope.R[i] = R[j]; }
        }

        function step(now, src) {
            if (!eng || eng.n !== FFT_SIZES[cfg.fftIndex] || eng.sr !== cfg.sr) {
                var frozen = eng ? eng.frozen : null;
                eng = makeEngine(FFT_SIZES[cfg.fftIndex], cfg.sr);
                eng.frozen = frozen;
            }
            var e = eng;
            var dt = e.lastT ? (now - e.lastT) / 1000 : 0.033;
            if (dt < 0.012) return out;
            if (dt > 0.5) dt = 0.5;
            e.lastT = now;
            var idx = src.idx;
            var newCount = e.lastIdx < 0 ? 0 : (idx - e.lastIdx + RING) % RING;
            e.lastIdx = idx;
            if (newCount > 24000) newCount = 24000;
            var len = Math.max(e.n, newCount);
            var end = (idx + 1 - SAFETY + RING) % RING;
            readRing(src, 0, end, len, e.L); readRing(src, 1, end, len, e.R);
            updateMeters(e, e.L, e.R, len - newCount, newCount, dt, now);
            if (!(newCount === 0 && e.hasData)) {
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
            // display arrays (slope applied once, shared by every skin/view)
            for (var k = 0; k < NPTS; k++) {
                var s = slopeDb(e.gridF[k], cfg.slope);
                out.f[k] = e.gridF[k];
                out.db[k] = e.dbRaw[k] + s;
                out.peak[k] = e.peakRaw[k] + s;
                if (e.frozen) frozenDisp[k] = e.frozen[k] + s;
            }
            out.freeze = e.frozen ? frozenDisp : null;
            out.floor = cfg.floor;
            out.ok = e.hasData;
            return out;
        }

        var api = {
            cfg: cfg, step: step, out: out,
            meters: function () { return eng ? eng.meters : null; },
            fft: function (i) { i = clampInt(i, 0, 3); if (i !== cfg.fftIndex) { cfg.fftIndex = i; eng = null; } },
            avg: function (i) { i = clampInt(i, 0, 3); if (i !== cfg.avgIndex) { cfg.avgIndex = i; if (eng) resetAverage(eng); } },
            smooth: function (i) { i = clampInt(i, 0, 3); if (i !== cfg.smoothIndex) { cfg.smoothIndex = i; if (eng) buildGrid(eng); } },
            slope: function (v) { cfg.slope = clamp(+v || 0, 0, 6); },
            chan: function (i) { i = clampInt(i, 0, 4); if (i !== cfg.chan) { cfg.chan = i; if (eng) { resetAverage(eng); resetPeak(eng); } } },
            range: function (v) { cfg.floor = clamp(+v || -90, -120, -30); },
            freeze: function (v) { cfg.freeze = (+v) ? 1 : 0; if (eng) eng.frozen = cfg.freeze && eng.hasData ? copyArr(eng.dbRaw) : null; },
            resetpeak: function () { if (eng) { resetPeak(eng); if (AVG_TAUS[cfg.avgIndex] < 0) resetAverage(eng); eng.meters.clip = [0, 0]; } },
            badges: function () {
                var b = [];
                if (cfg.chan !== 0) b.push([CHAN_LABELS[cfg.chan].toUpperCase(), "accent"]);
                if (cfg.freeze) b.push(["FROZEN", "ghost"]);
                if (AVG_TAUS[cfg.avgIndex] < 0) b.push(["\u221e AVG", "label"]);
                return b;
            },
            info: function () {
                return "FFT " + FFT_SIZES[cfg.fftIndex] + "  \u00b7  Avg " + AVG_LABELS[cfg.avgIndex] + "  \u00b7  " +
                    SMOOTH_LABELS[cfg.smoothIndex] + "  \u00b7  Slope " + cfg.slope.toFixed(1) + " dB/oct  \u00b7  " + CHAN_LABELS[cfg.chan];
            }
        };
        return api;
    }
    return { create: create, NPTS: NPTS, RING: RING };
})();
