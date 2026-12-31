var SPEKTRA_VERSION = "1.2.3";
/*
 * Spektra Groups: analysis core (portable: v8ui, Node, browser).
 *
 * No assumptions about the Set: a group is any set of tracks ("members"), each
 * running a Publisher on its own audio. Publishers fold their audio by MUSICAL
 * time (beat phase from plugphasor~), not arrival time, so members on different
 * tracks/threads line up without sharing a sample clock.
 *
 * Per member (Publisher):
 *   ms.sub / ms.side / ms.low / ms.full   mean-square per beat slot (SLOTS per beat)
 *                                         sub = mono < 120 Hz, side = side < 120 Hz, low = mono < 250 Hz
 *   waves.sub / waves.low / waves.full    coherent beat-synchronous average waveform (WN points per beat)
 *   bars                                  per-bar, per-16th energy (sub/low/full)
 *
 * analyse(members, {lead, compare, band, key}) compares any two members (pair)
 * and every pair (matrix). Nothing assumes a kick or a bass.
 */
var SpektraGroup = (function () {
    var SLOTS = 96;
    var WN = 4096;
    var BAR_HIST = 32;
    var NOTE_HIST = 16;                  // beats of per-16th note readings kept by each publisher
    var PEAK_HIST = 16;                  // beats of sample peaks kept (4 bars)
    var FINE = 1024;                     // fine level envelope per beat (~0.4 ms at 145 BPM): attack and click
    var CLICK_LO = 2000, CLICK_HI = 8000;
    var SUB_HZ = 120, LOW_HZ = 250;
    var BANDS = ["sub", "low", "full"];
    var BAND_LABEL = { sub: "Sub < 120 Hz", low: "Low < 250 Hz", full: "Full band" };
    var PITCH_RANGE = { sub: [25, 160], low: [25, 300], full: [40, 1000] };
    var NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

    // ------------------------------------------------------------ filters
    function lowpass(fc, sr) {           // RBJ biquad, Butterworth Q
        var w = 2 * Math.PI * fc / sr, c = Math.cos(w), al = Math.sin(w) / (2 * Math.SQRT1_2), a0 = 1 + al;
        return { b0: (1 - c) / 2 / a0, b1: (1 - c) / a0, b2: (1 - c) / 2 / a0, a1: -2 * c / a0, a2: (1 - al) / a0, z1: 0, z2: 0 };
    }
    function bq(f, x) {                  // transposed direct form II
        var y = f.b0 * x + f.z1;
        f.z1 = f.b1 * x - f.a1 * y + f.z2;
        f.z2 = f.b2 * x - f.a2 * y;
        return y;
    }
    function lp8(fc, sr) { return [lowpass(fc, sr), lowpass(fc, sr), lowpass(fc, sr), lowpass(fc, sr)]; }
    function highpass(fc, sr) {          // RBJ biquad, Butterworth Q
        var w = 2 * Math.PI * fc / sr, c = Math.cos(w), al = Math.sin(w) / (2 * Math.SQRT1_2), a0 = 1 + al;
        return { b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: -2 * c / a0, a2: (1 - al) / a0, z1: 0, z2: 0 };
    }
    function run8(f, x) { return bq(f[3], bq(f[2], bq(f[1], bq(f[0], x)))); }
    function db(p) { return 10 * Math.log(p > 1e-20 ? p : 1e-20) / Math.LN10; }

    // ------------------------------------------------------------ publisher
    function Publisher(name, sr) {
        this.name = name;
        this.reset(sr);
    }
    Publisher.prototype.reset = function (sr) {
        this.sr = sr || this.sr;
        // 8th-order splits: a sharp 120 Hz edge for the mono check, 250 Hz for "low"
        this.fSub = lp8(SUB_HZ, this.sr); this.fSide = lp8(SUB_HZ, this.sr); this.fLow = lp8(LOW_HZ, this.sr);
        var mk = function () { return { sub: new Float64Array(SLOTS), side: new Float64Array(SLOTS), low: new Float64Array(SLOTS), full: new Float64Array(SLOTS) }; };
        this.ms = mk(); this.acc = mk();
        this.cnt = new Float64Array(SLOTS);
        this.waves = { sub: new Float64Array(WN), low: new Float64Array(WN), full: new Float64Array(WN) };
        this.wAcc = { sub: new Float64Array(WN), low: new Float64Array(WN), full: new Float64Array(WN) };
        this.wCnt = new Float64Array(WN);
        this.bars = [];                  // [{bar, sub:[4], low:[4], full:[4]}], newest last
        this.barAcc = { sub: new Float64Array(4), low: new Float64Array(4), full: new Float64Array(4), n: new Float64Array(4) };
        this.curBar = -1;
        this.lastPhase = 2;
        this.beats = 0;
        this.beatSec = 0.5;
        this.alpha = 0.2;                // beat-to-beat averaging (~5 beats)
        this.notes = [];                 // per beat: {f:[4], c:[4], l:[4], on:[4]} (pitch, clarity, level dB, onset), newest last
        // fine envelopes (FINE per beat): full-band and 2-8 kHz ("click") mean square, beat-averaged like ms
        this.fHp = highpass(CLICK_LO, this.sr); this.fLp = lowpass(Math.min(CLICK_HI, 0.45 * this.sr), this.sr);
        this.fine = { full: new Float64Array(FINE), click: new Float64Array(FINE) };
        this.peaks = []; this.pkAcc = 0;                 // sample peak (max |L|,|R|) per beat, last PEAK_HIST beats
        this.fAcc = { full: new Float64Array(FINE), click: new Float64Array(FINE) }; this.fCnt = new Float64Array(FINE);
    };
    // L, R: sample arrays; phase: beat phase 0..1 per sample; beat: absolute beat count per sample; spb: samples per beat
    Publisher.prototype.process = function (L, R, phase, beat, n, spb) {
        var acc = this.acc, cnt = this.cnt, wa = this.wAcc, wCnt = this.wCnt, ba = this.barAcc;
        if (spb > 0) this.beatSec = spb / this.sr;
        for (var i = 0; i < n; i++) {
            var l = L[i], r = R[i], m = 0.5 * (l + r), s = 0.5 * (l - r);
            var sm = run8(this.fSub, m), ss = run8(this.fSide, s), lm = run8(this.fLow, m);
            var ph = phase[i];
            if (ph < this.lastPhase - 0.5) this.endBeat();
            this.lastPhase = ph;
            var bar = Math.floor(beat[i] / 4);
            if (bar !== this.curBar) { this.endBar(); this.curBar = bar; }
            var k = (ph * SLOTS) | 0; if (k >= SLOTS) k = SLOTS - 1;
            var full = 0.5 * (l * l + r * r);
            var ck = bq(this.fLp, bq(this.fHp, m)), fk = (ph * FINE) | 0; if (fk >= FINE) fk = FINE - 1;
            this.fAcc.full[fk] += full; this.fAcc.click[fk] += ck * ck; this.fCnt[fk]++;
            var al = l < 0 ? -l : l, ar = r < 0 ? -r : r; if (al > this.pkAcc) this.pkAcc = al; if (ar > this.pkAcc) this.pkAcc = ar;
            acc.sub[k] += sm * sm; acc.side[k] += ss * ss; acc.low[k] += lm * lm; acc.full[k] += full; cnt[k]++;
            var w = (ph * WN) | 0; if (w >= WN) w = WN - 1;
            wa.sub[w] += sm; wa.low[w] += lm; wa.full[w] += m; wCnt[w]++;
            var q = (ph * 4) | 0; if (q > 3) q = 3;
            ba.sub[q] += sm * sm; ba.low[q] += lm * lm; ba.full[q] += full; ba.n[q]++;
        }
    };
    // Discard the unfinished beat (transport stopped): it would otherwise be folded in on the next Play.
    Publisher.prototype.dropPartial = function () {
        var k, j, keys = ["sub", "side", "low", "full"];
        for (j = 0; j < keys.length; j++) for (k = 0; k < SLOTS; k++) this.acc[keys[j]][k] = 0;
        for (j = 0; j < BANDS.length; j++) for (k = 0; k < WN; k++) this.wAcc[BANDS[j]][k] = 0;
        for (k = 0; k < WN; k++) this.wCnt[k] = 0;
        for (k = 0; k < SLOTS; k++) this.cnt[k] = 0;
        for (k = 0; k < FINE; k++) { this.fAcc.full[k] = 0; this.fAcc.click[k] = 0; this.fCnt[k] = 0; }
        this.pkAcc = 0;
        var ba = this.barAcc;
        for (k = 0; k < 4; k++) { ba.sub[k] = 0; ba.low[k] = 0; ba.full[k] = 0; ba.n[k] = 0; }
        this.curBar = -1;
        this.lastPhase = 2;
    };
    Publisher.prototype.endBeat = function () {
        var a = this.beats === 0 ? 1 : this.alpha, k, j, keys = ["sub", "side", "low", "full"], filled = 0;
        for (k = 0; k < SLOTS; k++) if (this.cnt[k]) filled++;
        if (!filled) return;                              // nothing heard since the last beat (start, or after a stop)
        if (this.beats === 0 && filled < SLOTS / 2) { this.dropPartial(); return; }   // first beat must be mostly complete
        for (j = 0; j < keys.length; j++) {
            var ms = this.ms[keys[j]], ac = this.acc[keys[j]];
            for (k = 0; k < SLOTS; k++) {
                var v = this.cnt[k] ? ac[k] / this.cnt[k] : ms[k];
                ms[k] += (v - ms[k]) * a;
                ac[k] = 0;
            }
        }
        this.notesOfBeat();
        this.peaks.push(this.pkAcc); this.pkAcc = 0;
        if (this.peaks.length > PEAK_HIST) this.peaks.shift();
        var fa = this.fAcc, fc = this.fCnt;
        for (k = 0; k < FINE; k++) {
            if (fc[k]) { this.fine.full[k] += (fa.full[k] / fc[k] - this.fine.full[k]) * a; this.fine.click[k] += (fa.click[k] / fc[k] - this.fine.click[k]) * a; }
            fa.full[k] = 0; fa.click[k] = 0; fc[k] = 0;
        }
        for (j = 0; j < BANDS.length; j++) {
            var wv = this.waves[BANDS[j]], wa = this.wAcc[BANDS[j]];
            for (k = 0; k < WN; k++) {                    // a point this beat didn't reach keeps its average
                if (this.wCnt[k]) wv[k] += (wa[k] / this.wCnt[k] - wv[k]) * a;
                wa[k] = 0;
            }
        }
        for (k = 0; k < WN; k++) this.wCnt[k] = 0;
        for (k = 0; k < SLOTS; k++) this.cnt[k] = 0;
        this.beats++;
    };
    // Pitch of each 16th of THIS beat (before averaging), from the low band decimated 4x, only for
    // 16ths that start with an onset (a new note or hit). Lets readers see notes that change within
    // the beat or from beat to beat, which the averaged waveform blends into one.
    var ND = 4, NQ = WN / ND / 4;
    Publisher.prototype.notesOfBeat = function () {
        var wa = this.wAcc.low, wc = this.wCnt, x = this.nx || (this.nx = new Float64Array(WN / ND)), k, q, i;
        for (k = 0; k < WN / ND; k++) {
            var s = 0, n = 0;
            for (i = 0; i < ND; i++) { var c = wc[k * ND + i]; if (c) { s += wa[k * ND + i] / c; n++; } }
            x[k] = n ? s / n : 0;
        }
        var sr = WN / ND / this.beatSec, skip = Math.round(0.010 * sr), e = { f: [0, 0, 0, 0], c: [0, 0, 0, 0], l: [-200, -200, -200, -200], on: [0, 0, 0, 0] };
        var rms = function (a, b) { var m = 0; a = ((a % x.length) + x.length) % x.length; for (var j = 0; j < b; j++) { var v = x[(a + j) % x.length]; m += v * v; } return m / b; };
        var w = Math.max(4, Math.round(0.006 * sr));
        for (q = 0; q < 4; q++) {
            var a0 = q * NQ;
            e.l[q] = db(rms(a0 + skip, NQ - skip));
            e.on[q] = rms(a0, w) > 4 * rms(a0 - w, w) || rms(a0 + w, w) > 4 * rms(a0 - w, w) ? 1 : 0;   // > +6 dB rise at the 16th
            var p = pitch(x, sr, a0 + skip, a0 + NQ, 25, 250);
            if (p) { e.f[q] = p.f; e.c[q] = p.clarity; }
        }
        this.notes.push(e);
        if (this.notes.length > NOTE_HIST) this.notes.shift();
    };
    Publisher.prototype.endBar = function () {
        var ba = this.barAcc;
        if (this.curBar >= 0 && ba.n[0] + ba.n[1] + ba.n[2] + ba.n[3] > 0) {
            var e = { bar: this.curBar, sub: [0, 0, 0, 0], low: [0, 0, 0, 0], full: [0, 0, 0, 0] };
            for (var q = 0; q < 4; q++) {
                var nn = ba.n[q] || 1;
                e.sub[q] = ba.sub[q] / nn; e.low[q] = ba.low[q] / nn; e.full[q] = ba.full[q] / nn;
            }
            this.bars.push(e);
            if (this.bars.length > BAR_HIST) this.bars.shift();
        }
        for (var i = 0; i < 4; i++) { ba.sub[i] = 0; ba.low[i] = 0; ba.full[i] = 0; ba.n[i] = 0; }
    };

    // ------------------------------------------------------------ helpers
    function envDb(arr) { var o = new Float64Array(arr.length); for (var i = 0; i < arr.length; i++) o[i] = db(arr[i]); return o; }
    function maxIdx(a) { var m = 0; for (var i = 1; i < a.length; i++) if (a[i] > a[m]) m = i; return m; }
    function wrapPi(x) { while (x > Math.PI) x -= 2 * Math.PI; while (x <= -Math.PI) x += 2 * Math.PI; return x; }
    function mod(a, n) { return ((a % n) + n) % n; }
    function rotate(a, shift) { var n = a.length, o = new Float64Array(n); for (var i = 0; i < n; i++) o[i] = a[mod(i + shift, n)]; return o; }
    function smoothCirc(a, half) {
        var n = a.length, o = new Float64Array(n);
        for (var i = 0; i < n; i++) { var sum = 0; for (var k = -half; k <= half; k++) sum += a[mod(i + k, n)]; o[i] = sum / (2 * half + 1); }
        return o;
    }
    function percentile(a, p) { var s = Array.prototype.slice.call(a).sort(function (x, y) { return x - y; }); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; }

    function noteOf(f) {
        var midi = 69 + 12 * Math.log(f / 440) / Math.LN2, n = Math.round(midi);
        return { midi: midi, pc: mod(n, 12), name: NOTE_NAMES[mod(n, 12)] + (Math.floor(n / 12) - 1), cents: Math.round((midi - n) * 100) };
    }

    // Normalised square-difference autocorrelation pitch (McLeod NSDF) on x[a..b), refined on the DTFT peak
    function pitch(x, sr, a, b, fmin, fmax) {
        a = Math.max(0, Math.floor(a)); b = Math.min(x.length, Math.floor(b));
        var n = b - a, lagMin = Math.max(2, Math.floor(sr / fmax)), lagMax = Math.min(Math.ceil(sr / fmin), Math.floor(n * 0.66));
        if (lagMax <= lagMin + 2) return null;
        var r = new Float64Array(lagMax + 2), best = -1, bestL = 0, L;
        for (L = lagMin - 1; L <= lagMax + 1; L++) {
            var num = 0, den = 0;
            for (var i = a; i < b - L; i++) { num += x[i] * x[i + L]; den += x[i] * x[i] + x[i + L] * x[i + L]; }
            r[L] = den > 0 ? 2 * num / den : 0;
        }
        for (L = lagMin; L <= lagMax; L++) if (r[L] > r[L - 1] && r[L] >= r[L + 1] && r[L] > best) { best = r[L]; bestL = L; }
        if (bestL === 0 || best < 0.5) return null;
        for (L = lagMin; L < bestL * 0.75; L++) if (r[L] > r[L - 1] && r[L] >= r[L + 1] && r[L] > best * 0.92) { bestL = L; best = r[L]; break; }
        var y0 = r[bestL - 1], y1 = r[bestL], y2 = r[bestL + 1], d = y0 - 2 * y1 + y2;
        var off = d !== 0 ? 0.5 * (y0 - y2) / d : 0;
        var f = refine(x, sr, a, b, sr / (bestL + off));
        if (!(f >= fmin * 0.97 && f <= fmax * 1.03)) return null;     // outside the band's pitch range: no reading
        return { f: f, clarity: best };
    }
    function refine(x, sr, a, b, f0) {
        var n = b - a, w = new Float64Array(n), i;
        for (i = 0; i < n; i++) w[i] = (0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / n)) * x[a + i];
        var mag = function (f) {                         // single-bin DFT; the twiddle is a rotation (no cos/sin per sample)
            var re = 0, im = 0, k = 2 * Math.PI * f / sr, cr = Math.cos(k), ci = -Math.sin(k), pr = 1, pi = 0, t;
            for (var j = 0; j < n; j++) { re += w[j] * pr; im += w[j] * pi; t = pr * cr - pi * ci; pi = pr * ci + pi * cr; pr = t; }
            return re * re + im * im;
        };
        var lo = f0 * 0.96, hi = f0 * 1.04, steps = 48, bestF = f0, bestM = -1, bestI = -1, h = (hi - lo) / steps;
        for (var tries = 0; tries < 4; tries++) {        // maximum at the edge: re-centre the search there (a sweeping kick)
            bestM = -1; bestI = -1;
            for (i = 0; i <= steps; i++) { var m = mag(lo + i * h); if (m > bestM) { bestM = m; bestF = lo + i * h; bestI = i; } }
            if (bestI > 0 && bestI < steps) break;
            lo = bestF - (hi - lo) / 2; hi = lo + steps * h;
        }
        if (bestI <= 0 || bestI >= steps) return null;  // still at the edge: no clear peak
        var m0 = mag(bestF - h), m2 = mag(bestF + h), dd = m0 - 2 * bestM + m2;
        var off = dd < 0 ? 0.5 * (m0 - m2) / dd : 0;     // parabolic vertex, in steps: at most half a step
        return bestF + h * Math.max(-0.5, Math.min(0.5, off));
    }

    // Phase phi of x ≈ A·sin(2πf(t - t0) + phi) over x[a..b) (Hann-weighted)
    function phaseAt(x, sr, f, a, b, t0) {
        a = Math.max(0, Math.floor(a)); b = Math.min(x.length, Math.floor(b));
        var si = 0, co = 0, n = b - a;
        for (var i = a; i < b; i++) {
            var w = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i - a + 0.5) / n), ang = 2 * Math.PI * f * (i - t0) / sr;
            si += w * x[i] * Math.sin(ang); co += w * x[i] * Math.cos(ang);
        }
        return Math.atan2(co, si);
    }

    function fft(re, im) {
        var n = re.length, i, j = 0, t;
        for (i = 1; i < n; i++) {
            var bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) { t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
        }
        for (var len = 2; len <= n; len <<= 1) {
            var ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
            for (i = 0; i < n; i += len) {
                var cr = 1, ci = 0;
                for (j = 0; j < len / 2; j++) {
                    var a = i + j, b = a + len / 2;
                    var xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
                    re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
                    t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
                }
            }
        }
    }
    // Amplitude spectrum in dB (0 dB = full-scale sine) of x weighted by mask (or Hann over [a,b))
    function spectrum(x, a, b, nfft, mask) {
        a = Math.max(0, Math.floor(a)); b = Math.min(x.length, Math.floor(b));
        var re = new Float64Array(nfft), im = new Float64Array(nfft), n = Math.min(b - a, nfft), ws = 0;
        for (var i = 0; i < n; i++) {
            var w = mask ? mask[a + i] : 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / n);
            re[i] = x[a + i] * w; ws += w;
        }
        fft(re, im);
        var out = new Float64Array(nfft / 2);
        for (i = 0; i < nfft / 2; i++) out[i] = 20 * Math.log(Math.max(1e-9, 2 * Math.sqrt(re[i] * re[i] + im[i] * im[i]) / (ws || 1))) / Math.LN10;
        return out;
    }
    function smoothSpec(d, hz, frac) {
        var n = d.length, P = new Float64Array(n + 1), o = new Float64Array(n), i;
        for (i = 0; i < n; i++) P[i + 1] = P[i] + Math.pow(10, d[i] / 10);
        var r = Math.pow(2, frac / 2);
        for (i = 1; i < n; i++) {
            var lo = Math.max(0, Math.floor(i / r)), hi = Math.min(n - 1, Math.ceil(i * r));
            o[i] = db((P[hi + 1] - P[lo]) / (hi - lo + 1));
        }
        o[0] = o[1];
        return o;
    }
    function pearson(a, b) {
        var n = a.length, ma = 0, mb = 0, i;
        for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
        ma /= n; mb /= n;
        var sab = 0, saa = 0, sbb = 0;
        for (i = 0; i < n; i++) { var da = a[i] - ma, dbb = b[i] - mb; sab += da * dbb; saa += da * da; sbb += dbb * dbb; }
        return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
    }
    // Circular normalised cross-correlation r(lag) = Σ a[i]·b[i+lag] / sqrt(Σa²·Σb²), lags in samples
    function xcorr(a, b, maxLag) {
        var n = a.length, ea = 0, eb = 0, i;
        for (i = 0; i < n; i++) { ea += a[i] * a[i]; eb += b[i] * b[i]; }
        var den = Math.sqrt(ea * eb), out = new Float64Array(2 * maxLag + 1);
        if (!(den > 0)) return { r: out, den: 0 };
        for (var L = -maxLag; L <= maxLag; L++) {
            var s = 0;
            for (i = 0; i < n; i++) s += a[i] * b[mod(i + L, n)];
            out[L + maxLag] = s / den;
        }
        return { r: out, den: den };
    }

    function verdict(v, ok, warn) { return v <= ok ? "ok" : (v <= warn ? "warn" : "bad"); }
    var ORDER = { ok: 0, warn: 1, bad: 2 };
    function worst(a, b) { return ORDER[a] >= ORDER[b] ? a : b; }

    // per-member band envelope, display (smoothed) + timing (raw)
    // level (amplitude) over the beat, lightly smoothed: the "envelope r" of the Pair card and the matrix
    function envAmp(pub, band) {
        var sm = smoothCirc(pub.ms[band], 1), o = new Float64Array(SLOTS);
        for (var s = 0; s < SLOTS; s++) o[s] = Math.sqrt(sm[s]);
        return o;
    }
    function memberEnv(pub, band) {
        var raw = pub.ms[band], half = band === "full" ? 1 : 2;
        var e = envDb(smoothCirc(raw, half)), et = envDb(raw);
        return { raw: raw, env: e, envT: et, max: et[maxIdx(et)] };
    }

    // first rising edge (raw env) after slot `from`, circular; returns distance in slots or -1
    function onsetAfter(et, mx, from) {
        for (var d = 2; d < SLOTS; d++) {
            var s = mod(from + d, SLOTS);
            if (et[s] > mx - 12 && et[mod(s - 2, SLOTS)] < et[s] - 6) return d;
        }
        return -1;
    }

    // Beat-to-beat repeatability of a member's waveform in a band, in dB: energy of the coherent
    // (averaged) waveform vs the mean-square energy. 0 dB = every beat identical; a free-running
    // oscillator or changing notes lower it. Full band: null (ms.full includes the side signal).
    var REPEAT_WARN_DB = -3, PHASE_MAX_CENTS = 35;
    function repeatability(pub, band) {
        if (band === "full") return null;
        var ms = pub.ms[band], wv = pub.waves[band], E = 0, C = 0, i;
        for (i = 0; i < ms.length; i++) E += ms[i];
        for (i = 0; i < wv.length; i++) C += wv[i] * wv[i];
        E /= ms.length; C /= wv.length;
        if (!(E > 1e-9)) return null;                          // silent in this band (< -90 dB)
        return Math.min(0, db(C / E));
    }
    // Level of A + B relative to the sum of their powers (no interaction) over waveform points
    // [from, to) of the rotated waves: energies from the mean squares, interaction from the averaged waves.
    function sumChange(pa, pb, band, wa, wb, wShift, from, to) {
        var ma = pa.ms[band], mb = pb.ms[band], Ea = 0, Eb = 0, X = 0, n = WN;
        from = Math.floor(from); to = Math.min(from + n, Math.floor(to));          // circular window
        for (var i = from; i < to; i++) {
            var ii = mod(i, n), k = Math.floor(mod(ii + wShift, n) * SLOTS / n);
            Ea += ma[k]; Eb += mb[k]; X += wa[ii] * wb[ii];
        }
        var E = Ea + Eb;
        if (!(E > 1e-12)) return null;
        return db(Math.max(1e-6 * E, E + 2 * X) / E);
    }

    // Notes a member actually plays, from its per-16th readings (1.0.6+ publishers): readings at
    // onsets with a clear pitch, within 18 dB of its loudest, grouped by semitone. A note needs >= 2
    // readings (one stray reading is not a note). null: no readings (a pre-1.0.6 member).
    var NOTE_MIN_CLARITY = 0.8, NOTE_MAIN_SHARE = 0.75, H2_MIN_DB = -24;
    function noteInfo(pub) {
        if (!pub || !pub.notes) return null;
        var lmax = -200, vals = [], i, q;
        pub.notes.forEach(function (r) { for (q = 0; q < 4; q++) if (r.on[q] && r.f[q] > 0) lmax = Math.max(lmax, r.l[q]); });
        pub.notes.forEach(function (r, bi) {
            for (q = 0; q < 4; q++) if (r.on[q] && r.f[q] > 0 && r.c[q] >= NOTE_MIN_CLARITY && r.l[q] > lmax - 18)
                vals.push({ m: 69 + 12 * Math.log(r.f[q] / 440) / Math.LN2, f: r.f[q], b: bi, q: q });
        });
        var res = { count: vals.length, notes: [], changes: false, within: false, across: false, main: null, mainShare: 1 };
        if (vals.length < 3) return res;
        var sorted = vals.slice().sort(function (x, y) { return x.m - y.m; }), cl = [], cur = null;
        for (i = 0; i < sorted.length; i++) {
            if (!cur || sorted[i].m - cur[cur.length - 1].m > 0.6) { cur = []; cl.push(cur); }
            cur.push(sorted[i]);
        }
        var total = 0;
        cl.forEach(function (c, ci) {
            if (c.length < 2) return;
            var fs = c.map(function (v) { return v.f; }).sort(function (x, y) { return x - y; }), f = fs[fs.length >> 1];
            var nt = noteOf(f);
            res.notes.push({ name: nt.name, cents: nt.cents, f: f, count: c.length });
            c.forEach(function (v) { v.cl = res.notes.length - 1; });
            total += c.length;
        });
        res.notes.sort(function (x, y) { return y.count - x.count; });
        if (!res.notes.length) return res;
        res.main = res.notes[0]; res.mainShare = res.main.count / total;
        res.changes = res.notes.length > 1;
        if (res.changes) {
            var byBeat = {}, byQ = {};
            vals.forEach(function (v) {
                if (v.cl === undefined) return;
                (byBeat[v.b] = byBeat[v.b] || {})[v.cl] = 1; (byQ[v.q] = byQ[v.q] || {})[v.cl] = 1;
            });
            var many = function (o) { for (var k in o) if (Object.keys(o[k]).length > 1) return true; return false; };
            res.within = many(byBeat); res.across = many(byQ);
        }
        return res;
    }
    // Pitch over time on x[s0..s1): one reading per cycle (zero crossing to the next one in the same
    // direction, both directions, so ~2 readings per cycle), from where the level first comes within
    // 24 dB of its peak until it falls CURVE_DB below it. The tail note is the longest run at the end
    // whose readings stay within ±TAIL_CENTS (at least TAIL_CYCLES cycles); a pitch that never settles
    // gives no tail note ("still falling" when the last readings still drop).
    var CURVE_DB = 48, TAIL_CENTS = 8, TAIL_CYCLES = 2, SETTLE_CENTS = 20;
    function pitchCurve(x, sr, s0, s1, fmin, fmax) {
        s0 = Math.max(1, Math.floor(s0)); s1 = Math.min(x.length - 1, Math.floor(s1));
        var cr = [], i, k, pk = 0;
        for (i = s0; i < s1; i++) pk = Math.max(pk, Math.abs(x[i]));
        if (!(pk > 1e-9) || s1 - s0 < 8) return null;
        for (i = s0 + 1; i <= s1; i++) { var u = x[i - 1], v = x[i]; if ((u < 0) !== (v < 0)) cr.push(i - 1 + u / (u - v)); }
        var floor = pk * Math.pow(10, -CURVE_DB / 20), up = pk * Math.pow(10, -24 / 20), started = false, pts = [];
        for (i = 0; i + 2 < cr.length; i++) {
            var amp = 0;
            for (k = Math.floor(cr[i]); k <= Math.ceil(cr[i + 2]) && k < x.length; k++) amp = Math.max(amp, Math.abs(x[k]));
            if (!started) { if (amp < up) continue; started = true; }
            if (amp < floor) break;
            var f = sr / (cr[i + 2] - cr[i]);
            if (f < fmin * 0.8 || f > fmax * 1.25) continue;
            pts.push({ ms: ((cr[i] + cr[i + 2]) / 2 - s0) / sr * 1000, f: f, db: db(amp * amp / (pk * pk)) });
        }
        while (pts.length > 2 && pts[0].f < 0.8 * pts[1].f) pts.shift();      // a first "cycle" straddling the onset
        var res = { pts: pts, start: pts.length ? pts[0].f : 0, tail: null, settleMs: null, falling: false,
                    endMs: pts.length ? pts[pts.length - 1].ms : 0 };
        var n = pts.length, ct = pts.map(function (p) { return 1200 * Math.log(p.f / 440) / Math.LN2; }), best = null;
        for (var e = n; e >= Math.max(2, n - 3); e--) {          // the last readings may sit in the noise or the next onset
            var j = e - 1, lo = ct[j], hi = ct[j];
            while (j > 0 && Math.max(hi, ct[j - 1]) - Math.min(lo, ct[j - 1]) <= 2 * TAIL_CENTS) { j--; lo = Math.min(lo, ct[j]); hi = Math.max(hi, ct[j]); }
            var fs = pts.slice(j, e).map(function (p) { return p.f; }).sort(function (a, b) { return a - b; }), fm = fs[fs.length >> 1];
            var cyc = (pts[e - 1].ms - pts[j].ms) / 1000 * fm + 1;
            if (cyc >= TAIL_CYCLES && (!best || cyc > best.cycles)) best = { j: j, e: e, f: fm, cycles: cyc };
        }
        if (best) {
            res.tail = { f: best.f, fromMs: pts[best.j].ms, toMs: pts[best.e - 1].ms, cycles: best.cycles };
            var cT = 1200 * Math.log(best.f / 440) / Math.LN2, st = best.j;
            while (st > 0 && Math.abs(ct[st - 1] - cT) <= SETTLE_CENTS) st--;
            res.settleMs = pts[st].ms;
        } else if (n >= 3) res.falling = ct[n - 1] < ct[Math.max(0, n - 4)] - 2 * TAIL_CENTS;
        return res;
    }
    function byNotes(p, n) {
        if (!n || !n.changes) return p;
        return n.mainShare >= NOTE_MAIN_SHARE ? { f: n.main.f, clarity: 1, main: true } : null;
    }
    // Weighted least-squares fit of x ≈ A1·sin(2πf(t-t0)+p1) + A2·sin(2π·2f(t-t0)+p2) + c over x[a..b)
    // (Hann weights). Separates the fundamental and 2nd harmonic even over a short window.
    function fit2(x, sr, f, a, b, t0) {
        a = Math.max(0, Math.floor(a)); b = Math.min(x.length, Math.floor(b));
        var n = b - a, M = [], v = [0, 0, 0, 0, 0], i, j, k;
        if (n < 16 || !(f > 0)) return null;
        for (j = 0; j < 5; j++) M.push([0, 0, 0, 0, 0]);
        for (i = a; i < b; i++) {
            var w = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i - a + 0.5) / n), ang = 2 * Math.PI * f * (i - t0) / sr;
            var bs = [Math.sin(ang), Math.cos(ang), Math.sin(2 * ang), Math.cos(2 * ang), 1];
            for (j = 0; j < 5; j++) { v[j] += w * bs[j] * x[i]; for (k = j; k < 5; k++) M[j][k] += w * bs[j] * bs[k]; }
        }
        for (j = 0; j < 5; j++) for (k = 0; k < j; k++) M[j][k] = M[k][j];
        for (j = 0; j < 5; j++) {                       // Gaussian elimination with partial pivoting
            var piv = j; for (k = j + 1; k < 5; k++) if (Math.abs(M[k][j]) > Math.abs(M[piv][j])) piv = k;
            if (Math.abs(M[piv][j]) < 1e-12) return null;
            var tm = M[j]; M[j] = M[piv]; M[piv] = tm; var tv = v[j]; v[j] = v[piv]; v[piv] = tv;
            for (k = j + 1; k < 5; k++) { var fct = M[k][j] / M[j][j]; for (i = j; i < 5; i++) M[k][i] -= fct * M[j][i]; v[k] -= fct * v[j]; }
        }
        var sol = [0, 0, 0, 0, 0];
        for (j = 4; j >= 0; j--) { var sm = v[j]; for (k = j + 1; k < 5; k++) sm -= M[j][k] * sol[k]; sol[j] = sm / M[j][j]; }
        var a1 = Math.sqrt(sol[0] * sol[0] + sol[1] * sol[1]), a2 = Math.sqrt(sol[2] * sol[2] + sol[3] * sol[3]);
        if (!(a1 > 1e-9)) return null;
        return { a1: a1, p1: Math.atan2(sol[1], sol[0]), a2: Math.max(a2, 1e-12), p2: Math.atan2(sol[3], sol[2]) };
    }
    // Onsets in a member's beat envelope: rises of > 6 dB over the previous 4 slots to within 12 dB of its peak;
    // rises closer than 8 slots (~1/12 beat) are one hit.
    function maxOf(a) { var m = -1e9; for (var i = 0; i < a.length; i++) if (a[i] > m) m = a[i]; return m; }
    // et: a smoothed level envelope (a Sub-band slot is shorter than half a period, so raw levels ripple)
    function onsetsOf(et, mx) {
        var c = [], out = [], s;
        for (s = 0; s < SLOTS; s++) {
            if (et[s] <= mx - 12) continue;
            var lo = Math.min(et[mod(s - 1, SLOTS)], et[mod(s - 2, SLOTS)], et[mod(s - 3, SLOTS)], et[mod(s - 4, SLOTS)]);
            if (et[s] - lo > 6) c.push(s);
        }
        for (s = 0; s < c.length; s++) if (!out.length || c[s] - out[out.length - 1] >= 8) out.push(c[s]);
        if (out.length > 1 && out[0] + SLOTS - out[out.length - 1] < 8) out.shift();
        return out;
    }
    // Every transition in the beat between two consecutive onsets (lead or compare): the previous
    // sound's overlap / level at the new onset, the sum vs parts and (same note) the phase there.
    function transitions(A, B, ea, eb, band, wa, wb, wShift, waveSR, slotMs, pa, pb, noPhase) {
        var ev = [], i, d;
        // found on the smoothed level, timed on the raw one with the handover's rule (so both agree)
        var exact = function (e, s) {
            for (var k = -2; k <= 4; k++) { var z = mod(s + k, SLOTS); if (e.envT[z] > e.max - 12 && e.envT[mod(z - 2, SLOTS)] < e.envT[z] - 6) return z; }
            return s;
        };
        onsetsOf(ea.env, maxOf(ea.env)).forEach(function (s) { ev.push({ t: "a", s: exact(ea, s) }); });
        onsetsOf(eb.env, maxOf(eb.env)).forEach(function (s) { ev.push({ t: "b", s: exact(eb, s) }); });
        var res = { list: [], worst: null };
        if (ev.length < 2) return res;
        ev.sort(function (x, y) { return x.s - y.s; });
        var idx = function (s) { return mod(s * WN / SLOTS - wShift, WN); }, half = 0.03 * waveSR;
        var same = pa && pb && !noPhase ? Math.abs(1200 * Math.log(pb.f / pa.f) / Math.LN2) <= PHASE_MAX_CENTS : false;
        for (i = 0; i < ev.length; i++) {
            var e = ev[i], p = ev[(i - 1 + ev.length) % ev.length], de = mod(e.s - p.s, SLOTS);
            if (!de) continue;
            var E = e.t === "a" ? ea : eb, Pv = p.t === "a" ? ea : eb;
            // levels from the raw per-slot power, averaged (the smoothed envelope spills the onset backwards)
            var pw = function (raw, from, n) { var m = 0; for (var z = 0; z < n; z++) m += raw[mod(from + z, SLOTS)]; return db(m / n); };
            var after = pw(E.raw, e.s + 1, 4), before = pw(Pv.raw, e.s - 4, 3);
            var T = { from: p.t === "a" ? A.name : B.name, to: e.t === "a" ? A.name : B.name, fromT: p.t, toT: e.t, slot: e.s,
                      ms: e.s * slotMs,
                      levelDb: before - after, kind: p.t === e.t ? "same" : "cross", verdict: "ok" };
            if (T.kind === "same") T.verdict = T.levelDb > -6 ? "warn" : "ok";
            else {
                var pkv = -200, pkAt = 0;
                for (d = 0; d <= Math.min(de, 24); d++) { var lv = Pv.env[mod(p.s + d, SLOTS)]; if (lv > pkv) { pkv = lv; pkAt = d; } }
                var dt = SLOTS;
                var rawPk = -200; for (d = 0; d <= Math.min(de, 24); d++) rawPk = Math.max(rawPk, Pv.envT[mod(p.s + d, SLOTS)]);
                for (d = pkAt + 1; d < SLOTS; d++) if (Pv.envT[mod(p.s + d, SLOTS)] < rawPk - 24) { dt = d; break; }   // raw, like the handover
                T.overlapMs = Math.max(0, dt - de) * slotMs;
                T.verdict = verdict(T.overlapMs, 5, 15);
                var c0 = idx(e.s);
                T.sumDb = sumChange(A.pub, B.pub, band, wa, wb, wShift, c0 - half, c0 + half);
                if (T.sumDb !== null && T.sumDb <= -3) T.verdict = worst(T.verdict, "warn");
                if (same && c0 - half >= 0 && c0 + half <= WN) {
                    var wp = p.t === "a" ? wa : wb, wn = e.t === "a" ? wa : wb, fp = p.t === "a" ? pa.f : pb.f, fn = e.t === "a" ? pa.f : pb.f;
                    T.phaseDeg = wrapPi(phaseAt(wn, waveSR, fn, c0, c0 + half, c0) - phaseAt(wp, waveSR, fp, c0 - half, c0, c0)) * 180 / Math.PI;
                }
            }
            res.list.push(T);
        }
        var score = function (T) { return ORDER[T.verdict] * 1000 + (T.overlapMs || 0) + Math.max(0, -(T.sumDb || 0)) * 10 + (T.kind === "same" ? Math.max(0, T.levelDb + 12) : 0); };
        res.list.forEach(function (T) { if (!res.worst || score(T) > score(res.worst)) res.worst = T; });
        return res;
    }

    // Attack and click from the fine envelopes (1.1.0+ publishers). The level is a max-hold of the
    // amplitude over HOLD_MS (a low note's power dips at every zero crossing within a 0.4 ms slot).
    // Attack: 10 % -> 90 % of the rise into the beat's loudest hit (from the level just before it);
    // click: 2-8 kHz energy in the first 10 ms vs the full band there. Sustained sounds have no onset.
    var HOLD_MS = 12, CLICK_MS = 10;
    function attackOf(pub) {
        if (!pub || !pub.fine) return null;
        var F = pub.fine.full, C = pub.fine.click, n = F.length, dt = pub.beatSec * 1000 / n, i, k;
        var hold = Math.max(1, Math.round(HOLD_MS / dt)), am = new Float64Array(n), env = new Float64Array(n);
        for (i = 0; i < n; i++) am[i] = Math.sqrt(Math.max(0, F[i]));
        for (i = 0; i < n; i++) { var m = 0; for (k = 0; k < hold; k++) m = Math.max(m, am[mod(i - k, n)]); env[i] = m; }
        var pk = 0; for (i = 1; i < n; i++) if (env[i] > env[pk]) pk = i;
        var ap = env[pk];
        if (!(ap > 1e-6)) return null;
        // start of the rise: walk back from the peak while the level keeps falling (a previous note's tail
        // can stay well above 10 %); attack = 10 % -> 90 % of the rise from there
        var on = pk, back = Math.round(0.25 * n);
        for (i = 1; i <= back; i++) { var pv = env[mod(pk - i, n)]; if (pv > env[on] * 1.0001) break; on = mod(pk - i, n); }
        var floor = env[on];
        if (ap < 2 * floor) return { attackMs: null, clickDb: null, sustained: true };
        var t10 = -1, t90 = pk, span = mod(pk - on, n);
        for (i = 0; i <= span; i++) {
            var ev = env[mod(on + i, n)];
            if (t10 < 0 && ev >= floor + 0.1 * (ap - floor)) t10 = mod(on + i, n);
            if (ev >= floor + 0.9 * (ap - floor)) { t90 = mod(on + i, n); break; }
        }
        if (t10 < 0) t10 = on;
        var w = Math.max(1, Math.round(CLICK_MS / dt)), ec = 0, ef = 0;
        for (i = 0; i < w; i++) { ec += C[mod(t10 + i, n)]; ef += F[mod(t10 + i, n)]; }
        return { attackMs: Math.max(dt, mod(t90 - t10, n) * dt), clickDb: ef > 0 ? db(ec / ef) : null, onsetMs: t10 * dt, resMs: dt, riseDb: db(ap * ap / Math.max(1e-30, floor * floor)) };
    }

    // Time-frequency picture of one beat of a Low-band wave (circular): constant-Q (TF_CYC cycles per
    // bin, Hann) on the wave decimated 8x (~1.2 kHz), TF_BINS log-spaced bins from 25 to 250 Hz, one
    // frame every hopMs. Levels in dB re the loudest cell. Only computed when the view is shown.
    var TF_LO = 25, TF_HI = 250, TF_BINS = 40, TF_CYC = 4;
    function timeFreq(x, sr, hopMs) {
        var D = 8, n = Math.floor(x.length / D), y = new Float64Array(n), i, j, b, fr;
        for (i = 0; i < n; i++) { var sm = 0; for (j = 0; j < D; j++) sm += x[i * D + j]; y[i] = sm / D; }
        var dsr = sr / D, hop = Math.max(1, Math.round((hopMs || 2.5) / 1000 * dsr)), frames = Math.floor(n / hop);
        var freqs = [], ker = [];
        for (b = 0; b < TF_BINS; b++) {
            var f = TF_LO * Math.pow(TF_HI / TF_LO, b / (TF_BINS - 1)), L = Math.min(n, Math.max(8, Math.round(TF_CYC / f * dsr))), half = L >> 1;
            var c = new Float64Array(L), s = new Float64Array(L), ws = 0;
            for (j = 0; j < L; j++) { var w = 0.5 - 0.5 * Math.cos(2 * Math.PI * (j + 0.5) / L), a = 2 * Math.PI * f * (j - half) / dsr; c[j] = w * Math.cos(a); s[j] = w * Math.sin(a); ws += w; }
            freqs.push(f); ker.push({ c: c, s: s, half: half, norm: 4 / (ws * ws) });
        }
        var data = new Float32Array(frames * TF_BINS), mx = 1e-30;
        for (fr = 0; fr < frames; fr++) {
            var ctr = fr * hop;
            for (b = 0; b < TF_BINS; b++) {
                var K = ker[b], re = 0, im = 0, L2 = K.c.length;
                for (j = 0; j < L2; j++) { var v = y[mod(ctr + j - K.half, n)]; re += v * K.c[j]; im += v * K.s[j]; }
                var pw = (re * re + im * im) * K.norm;
                data[fr * TF_BINS + b] = pw; if (pw > mx) mx = pw;
            }
        }
        for (i = 0; i < data.length; i++) data[i] = db(data[i] / mx);
        return { frames: frames, bins: TF_BINS, freqs: freqs, hopMs: hop / dsr * 1000, data: data, peak: mx };
    }

    // ------------------------------------------------------------ pair analysis
    function analysePair(A, B, band, key, slotMs, waveSR, lite) {
        var P = { lead: A.id, compare: B.id, band: band };
        var ea = memberEnv(A.pub, band), eb = memberEnv(B.pub, band);
        if (ea.max < -70 || eb.max < -70) { P.silent = true; return P; }
        var pk = maxIdx(ea.envT);
        P.peakSlot = pk;
        // tail of the lead after its peak (-24 dB), compare's first onset after the lead's peak
        var tail = SLOTS - 1;
        for (var d = 1; d < SLOTS; d++) if (ea.envT[mod(pk + d, SLOTS)] < ea.max - 24) { tail = d; break; }
        var on = onsetAfter(eb.envT, eb.max, pk);
        P.tailMs = tail * slotMs; P.onsetMs = on >= 0 ? on * slotMs : null;           // relative to the lead's peak
        P.peakMs = pk * slotMs;
        if (on >= 0) {
            var ov = Math.max(0, (tail - on) * slotMs), os = mod(pk + on, SLOTS);
            P.handover = { overlapMs: ov, leadVsCompareDb: ea.envT[os] - eb.envT[mod(os + 2, SLOTS)], verdict: verdict(ov, 5, 15) };
        }
        // envelope relationship: take turns (r < 0) vs move together (r > 0)
        var amA = envAmp(A.pub, band), amB = envAmp(B.pub, band), co = 0;
        for (var s = 0; s < SLOTS; s++) if (ea.envT[s] > ea.max - 12 && eb.envT[s] > eb.max - 12) co++;
        P.envR = pearson(amA, amB);
        P.coOccMs = co * slotMs;
        P.relation = P.envR < -0.3 ? "take turns" : (P.envR > 0.3 ? "move together" : "independent");
        // compare's dip under the lead and its recovery one 16th later
        var base = percentile(B.pub.ms[band], 0.85), dip = Infinity;
        for (d = 0; d < SLOTS / 4; d++) dip = Math.min(dip, B.pub.ms[band][mod(pk + d, SLOTS)]);
        P.duckDb = Math.min(40, db(base) - db(dip));
        P.recovery = Math.min(1.5, Math.sqrt(B.pub.ms[band][mod(pk + SLOTS / 4 - 1, SLOTS)] / base));

        // waves rotated so the lead's peak sits at 10% of the beat (no wrap in the windows below)
        var wShift = Math.round(pk / SLOTS * WN - 0.1 * WN);
        var wa = rotate(A.pub.waves[band], wShift), wb = rotate(B.pub.waves[band], wShift);
        P.waves = { a: wa, b: wb, shift: wShift };
        var toS = function (ms) { return ms / 1000 * waveSR; };
        var peakS = 0.1 * WN, pr = PITCH_RANGE[band];
        // tuning (only if both are tonal). A track whose notes change (1.0.6+ per-16th readings) is read
        // as its main note if it plays it >= 75 % of the time, else it gets no note: the averaged
        // waveform's pitch would be a blend of notes it never plays.
        P.notes = { a: noteInfo(A.pub), b: noteInfo(B.pub) };
        // pitch over time on the Low band (Sub would cut the start of a kick's sweep), from each track's
        // onset to its next one; the settled tail is its note. Full band keeps the one-window reading.
        var la = rotate(A.pub.waves.low, wShift), lb = rotate(B.pub.waves.low, wShift);
        var pa = null, pb = null;
        // the lead's onset (its hit): its Sub/Low peak can come well after it (a kick's sweep reaches the Sub
        // band late). The PITCH, TIME-FREQ and WAVE views count time from here.
        var eLowA = memberEnv(A.pub, "low"), osA = onsetsOf(eLowA.env, eLowA.max), dOn = null;
        for (var z0 = 0; z0 < osA.length; z0++) { var dz = mod(osA[z0] - pk + SLOTS / 2, SLOTS) - SLOTS / 2; if (dz <= 0 && dz >= -23 && (dOn === null || dz > dOn)) dOn = dz; }
        dOn = dOn === null ? 0 : dOn;
        P.leadOnsetMs = dOn * slotMs;                   // relative to the lead's peak (<= 0)
        if (band !== "full") {
            var lra = PITCH_RANGE.low, nextOn = function (pub, fromSlot, minD) {
                var e = memberEnv(pub, "low"), os = onsetsOf(e.env, e.max), best = SLOTS;
                for (var z = 0; z < os.length; z++) { var dd = mod(os[z] - fromSlot, SLOTS); if (dd >= minD && dd < best) best = dd; }
                return best;
            };
            var endA = Math.min(nextOn(A.pub, pk, 4) - 1, Math.round(0.85 * SLOTS));
            var sA = peakS + dOn / SLOTS * WN - toS(3), ext = sA < 1 ? Math.ceil(1 - sA) : 0;
            // an onset before the rotated window's start: read it from a copy rotated further (the beat is circular)
            P.curveA = pitchCurve(ext ? rotate(A.pub.waves.low, wShift - ext) : la, waveSR, sA + ext, peakS + ext + endA / SLOTS * WN, lra[0], lra[1]);
            if (P.onsetMs !== null) {
                var onB = mod(pk + on, SLOTS), endB = Math.min(on + nextOn(B.pub, onB, 4) - 1, Math.round(0.85 * SLOTS) + on);
                P.curveB = pitchCurve(lb, waveSR, peakS + toS(P.onsetMs) - toS(4), peakS + endB / SLOTS * WN, lra[0], lra[1]);
                if (P.curveB) P.curveB.offsetMs = P.onsetMs - 4;
            }
            if (P.curveA) P.curveA.offsetMs = (sA - peakS) / waveSR * 1000;
            var fromCurve = function (c) { return c && c.tail ? { f: c.tail.f, clarity: 1, curve: true } : null; };
            pa = fromCurve(P.curveA); pb = fromCurve(P.curveB);
            if (!pa && !(P.curveA && P.curveA.pts.length >= 3)) pa = pitch(wa, waveSR, peakS + toS(55), peakS + toS(145), pr[0], pr[1]);
            if (!pb && !(P.curveB && P.curveB.pts.length >= 3)) {
                var pbS = P.onsetMs !== null ? peakS + toS(P.onsetMs + 8) : peakS + toS(55);
                pb = pitch(wb, waveSR, pbS, pbS + toS(70), pr[0], pr[1]);
            }
        } else {
            pa = pitch(wa, waveSR, peakS + toS(55), peakS + toS(145), pr[0], pr[1]);
            var pbStart = P.onsetMs !== null ? peakS + toS(P.onsetMs + 8) : peakS + toS(55);
            pb = pitch(wb, waveSR, pbStart, pbStart + toS(70), pr[0], pr[1]);
            if (!pb && P.onsetMs !== null) pb = pitch(wb, waveSR, peakS + toS(55), peakS + toS(145), pr[0], pr[1]);
        }
        // the PITCH and TIME-FREQ views: one beat of each Low-band wave, starting just before the lead's
        // onset (a kick's Sub peak can come 50+ ms after it) or at -10 % of the beat, whichever is earlier
        var vStart = Math.min(-0.1 * slotMs * SLOTS, P.leadOnsetMs - 11), vx = Math.round(vStart / 1000 * waveSR + 0.1 * WN);
        P.view = { startMs: vStart, a: rotate(A.pub.waves.low, wShift + vx), b: rotate(B.pub.waves.low, wShift + vx) };
        P.attack = { a: attackOf(A.pub), b: attackOf(B.pub) };
        if (!pa && P.curveA && P.curveA.falling) P.fallingA = true;
        if (!pb && P.curveB && P.curveB.falling) P.fallingB = true;
        pa = byNotes(pa, P.notes.a); pb = byNotes(pb, P.notes.b);
        if (pa) { P.pitchA = pa.f; P.noteA = noteOf(pa.f); P.noteA.main = !!pa.main; }
        if (pb) { P.pitchB = pb.f; P.noteB = noteOf(pb.f); P.noteB.main = !!pb.main; }
        if (pa && pb) {
            var c = 1200 * Math.log(pa.f / pb.f) / Math.LN2;
            c -= 1200 * Math.round(c / 1200);
            var keyOff = 0;
            if (key >= 0) [P.noteA, P.noteB].forEach(function (nt) { var o = mod(nt.midi - key, 12); o = o > 6 ? o - 12 : o; keyOff = Math.max(keyOff, Math.abs(o * 100)); });
            P.tuning = { centsApart: c, keyOffCents: keyOff, verdict: verdict(Math.max(Math.abs(c), keyOff > 50 ? 100 : 0), 15, 35) };
        }
        // does each waveform repeat from beat to beat? (averaged pitch / phase are only meaningful if so)
        var repA = repeatability(A.pub, band), repB = repeatability(B.pub, band);
        P.repeat = { a: repA, b: repB };
        var varies = [];
        if (repA !== null && repA < REPEAT_WARN_DB) varies.push(A.name);
        if (repB !== null && repB < REPEAT_WARN_DB) varies.push(B.name);
        if (varies.length) P.varies = varies;
        var changing = [];
        if (P.notes.a && P.notes.a.changes && !(pa && pa.main)) changing.push(A.name);
        if (P.notes.b && P.notes.b.changes && !(pb && pb.main)) changing.push(B.name);
        // sum vs parts, at the real levels: (Ea + Eb + 2·Σab) / (Ea + Eb) over the beat and around the handover
        P.sum = { beatDb: sumChange(A.pub, B.pub, band, wa, wb, wShift, 0, WN) };
        if (P.handover) { var tc = peakS + toS(P.onsetMs); P.sum.handoverDb = sumChange(A.pub, B.pub, band, wa, wb, wShift, tc - toS(30), tc + toS(30)); }
        // phase at the handover. One delay lines up one frequency: same note -> the fundamentals (and a
        // check of what that shift does to the 2nd harmonics); an octave apart -> the shared frequency
        // (the lower track's 2nd harmonic vs the higher track's fundamental), if it has the energy.
        if (P.handover && (pa || pb || changing.length)) {
            var t0 = peakS + toS(P.onsetMs), win = toS(30), hw = toS(40);
            var quiet = P.handover.leadVsCompareDb < -20;
            P.phase = { t0: t0, quiet: quiet, track: B.name, deg: null };
            var cRaw = pa && pb ? 1200 * Math.log(pb.f / pa.f) / Math.LN2 : 0, oct = Math.round(cRaw / 1200), cFold = cRaw - 1200 * oct;
            if (changing.length) { P.phase.withheld = changing.join(" + ") + " changes notes"; P.phase.fix = "no phase advice: notes change"; }
            else if (!pa || !pb) {
                var nm = !pa ? A.name : B.name, fall = !pa ? P.fallingA : P.fallingB;
                P.phase.withheld = fall ? nm + "'s pitch is still falling" : "no pitch for " + nm;
                P.phase.fix = fall ? "no phase advice: no settled note" : "no phase advice";
            }
            else if (Math.abs(cFold) > PHASE_MAX_CENTS) {
                P.phase.withheld = "notes " + Math.round(Math.abs(cFold)) + " c apart";
                P.phase.fix = Math.abs(cFold) > 100 ? "no phase advice: different notes" : "no phase advice: tune first";
            } else if (Math.abs(oct) >= 2) {
                P.phase.withheld = Math.abs(oct) + " octaves apart";
                P.phase.fix = "no phase advice: " + Math.abs(oct) + " octaves apart, they barely interact";
            } else if (varies.length) {
                P.phase.withheld = varies.join(" + ") + " varies beat to beat";
                P.phase.fix = "no phase advice: waveform varies";
            }
            if (P.phase.withheld) P.phase.verdict = quiet ? "ok" : "warn";
            else if (oct === 0) {
                var phA = phaseAt(wa, waveSR, pa.f, t0 - win, t0, t0), phB = phaseAt(wb, waveSR, pb.f, t0, t0 + win, t0);
                var dphi = wrapPi(phB - phA), deg = dphi * 180 / Math.PI, ad = Math.abs(deg);
                var shiftMs = dphi / (2 * Math.PI * pb.f) * 1000;    // > 0: delay the compare; < 0: move it earlier
                P.phase.deg = deg; P.phase.shiftMs = shiftMs; P.phase.delayMs = shiftMs; P.phase.freq = pb.f;
                var act = ad <= 60 ? "none" : (ad >= 135 ? "flip" : "shift");
                P.phase.fix = act === "none" ? "in phase" : (act === "flip" ? "flip polarity of " + B.name :
                    (shiftMs > 0 ? "delay " + B.name + " " + shiftMs.toFixed(1) + " ms" : "move " + B.name + " " + (-shiftMs).toFixed(1) + " ms earlier"));
                P.phase.verdict = quiet ? "ok" : verdict(ad, 60, 120);
                // the same move at the 2nd harmonics (Low band)
                var fA = fit2(la, waveSR, pa.f, t0 - hw, t0, t0), fB = fit2(lb, waveSR, pb.f, t0, t0 + hw, t0);
                if (fA && fB) {
                    var rA = db(fA.a2 * fA.a2 / (fA.a1 * fA.a1)), rB = db(fB.a2 * fB.a2 / (fB.a1 * fB.a1));
                    if (rA < H2_MIN_DB || rB < H2_MIN_DB) P.phase.h2 = { weak: rA < rB ? A.name : B.name, weakDb: Math.min(rA, rB) };
                    else {
                        var d2 = wrapPi(fB.p2 - fA.p2), after = act === "flip" ? wrapPi(d2 + Math.PI) : (act === "shift" ? wrapPi(d2 - 2 * Math.PI * 2 * pb.f * shiftMs / 1000) : d2);
                        var b2 = Math.abs(d2) * 180 / Math.PI, a2 = Math.abs(after) * 180 / Math.PI;
                        P.phase.h2 = { deg: d2 * 180 / Math.PI, afterDeg: after * 180 / Math.PI, freq: 2 * pb.f,
                                       effect: act === "none" ? "same" : (a2 < b2 - 15 ? "helps" : (a2 > b2 + 15 && a2 > 90 ? "hurts" : "neutral")) };
                    }
                }
            } else {
                // an octave apart: phase at the shared frequency
                var lowIsA = pa.f < pb.f, fl = lowIsA ? pa.f : pb.f, fh = lowIsA ? pb.f : pa.f;
                var gA = fit2(la, waveSR, lowIsA ? fl : fh, t0 - hw, t0, t0), gB = fit2(lb, waveSR, lowIsA ? fh : fl, t0, t0 + hw, t0);
                var lowFit = lowIsA ? gA : gB, lowName = lowIsA ? A.name : B.name;
                P.phase.octave = { low: lowName, freq: fh };
                if (!gA || !gB) { P.phase.withheld = "octave apart, no clear reading"; P.phase.fix = "no phase advice"; P.phase.verdict = "ok"; }
                else {
                    var hr = db(lowFit.a2 * lowFit.a2 / (lowFit.a1 * lowFit.a1));
                    P.phase.octave.h2Db = hr;
                    if (hr < H2_MIN_DB) {
                        P.phase.withheld = "an octave apart";
                        P.phase.fix = "no phase advice: " + lowName + " has little energy at " + Math.round(fh) + " Hz (" + Math.round(hr) + " dB), they barely interact";
                        P.phase.verdict = "ok";
                    } else {
                        var pA2 = lowIsA ? gA.p2 : gA.p1, pB2 = lowIsA ? gB.p1 : gB.p2;
                        var dO = wrapPi(pB2 - pA2), dg = dO * 180 / Math.PI, sh = dO / (2 * Math.PI * fh) * 1000;
                        P.phase.deg = dg; P.phase.shiftMs = sh; P.phase.delayMs = sh; P.phase.freq = fh;
                        var adO = Math.abs(dg);
                        P.phase.fix = (adO <= 60 ? "in phase" : (adO >= 135 ? "flip polarity of " + B.name : (sh > 0 ? "delay " + B.name + " " + sh.toFixed(1) + " ms" : "move " + B.name + " " + (-sh).toFixed(1) + " ms earlier"))) +
                                      " (at " + Math.round(fh) + " Hz, " + lowName + "'s 2nd harmonic)";
                        P.phase.verdict = quiet ? "ok" : verdict(adO, 60, 120);
                    }
                }
            }
        }
        // every transition in the beat (both tracks' onsets): overlap, level, sum and phase; the worst one
        P.transitions = transitions(A, B, ea, eb, band, wa, wb, wShift, waveSR, slotMs, pa, pb, varies.length || changing.length);
        // waveform cross-correlation over the beat (layering, alignment, polarity)
        var maxLag = Math.round(toS(10)), X = xcorr(wa, wb, maxLag);
        if (X.den > 0) {
            var bi = 0; for (var i = 1; i < X.r.length; i++) if (Math.abs(X.r[i]) > Math.abs(X.r[bi])) bi = i;
            var rb = X.r[bi], r0 = X.r[maxLag], lagMs = (bi - maxLag) / waveSR * 1000;
            var W = { r: rb, r0: r0, lagMs: lagMs, curve: X.r, maxLag: maxLag };
            // one rule for the card, the header pill and What to fix: only layers of one sound
            // (|wave r| >= LAYER_R) get polarity / delay advice; below it nothing is suggested
            W.layer = Math.abs(rb) >= LAYER_R;
            if (Math.abs(rb) < 0.2) { W.fix = "no shared waveform"; W.verdict = "ok"; }
            else if (!W.layer) { W.fix = "not a layer of the same sound: no polarity or delay advice"; W.verdict = "ok"; }
            else {
                var parts = [];
                if (rb < 0) parts.push("flip polarity");
                if (Math.abs(lagMs) > 0.25) parts.push("delay " + (lagMs > 0 ? "lead " : "compare ") + Math.abs(lagMs).toFixed(1) + " ms");
                W.fix = parts.length ? parts.join(" + ") : "aligned";
                W.verdict = r0 > 0 && r0 >= 0.8 * Math.abs(rb) ? "ok" : (rb < 0 && r0 < 0 ? "bad" : "warn");
            }
            if (varies.length && W.layer) { W.fix = "no advice: " + varies.join(" + ") + " varies beat to beat"; W.verdict = "warn"; }
            P.wave = W;
        }
        // spectral clash: each member while it sounds, and both while both sound (skipped when lite:
        // the compact device strip never draws it and it is the costliest part of the analysis)
        if (!lite) {
            var NF = 16384, hz = waveSR / NF;
            var maskFor = function (et, mx, other, omx) {
                var m = new Float64Array(WN);
                for (var k = 0; k < WN; k++) {
                    var sl = mod(Math.floor((k + wShift) / WN * SLOTS), SLOTS);
                    m[k] = et[sl] > mx - 24 && (!other || other[sl] > omx - 24) ? 1 : 0;
                }
                return m;
            };
            var kS = smoothSpec(spectrum(wa, 0, WN, NF, maskFor(ea.envT, ea.max)), hz, 1 / 3);
            var bS = smoothSpec(spectrum(wb, 0, WN, NF, maskFor(eb.envT, eb.max)), hz, 1 / 3);
            var both = maskFor(ea.envT, ea.max, eb.envT, eb.max), nb = 0;
            for (i = 0; i < WN; i++) nb += both[i];
            var gated = null;
            if (nb > toS(1.5)) {
                var gk = smoothSpec(spectrum(wa, 0, WN, NF, both), hz, 1 / 3), gb = smoothSpec(spectrum(wb, 0, WN, NF, both), hz, 1 / 3);
                gated = new Float64Array(NF / 2);
                for (i = 0; i < NF / 2; i++) gated[i] = Math.min(gk[i], gb[i]);
            }
            // Full: up to just under the beat wave's Nyquist (~4.7 kHz at 145 BPM); the click above is in P.attack
            var range = band === "full" ? [30, Math.max(1000, Math.floor(0.95 * waveSR / 2))] : (band === "low" ? [20, 600] : [20, 400]);
            var bestF = 0, bestV = -999;
            for (var bin = Math.ceil(range[0] / hz); bin < Math.min(range[1], 400) / hz; bin++) {
                var mm = Math.min(kS[bin], bS[bin]); if (mm > bestV) { bestV = mm; bestF = bin * hz; }
            }
            if (pa && band !== "full") bestF = pa.f;           // notch the compare at the lead's fundamental
            var kAt = kS[Math.round(bestF / hz)], bAt = bS[Math.round(bestF / hz)];
            var overlapping = (P.handover && P.handover.overlapMs > 1) || P.coOccMs > 10;
            P.clash = { a: kS, b: bS, gated: gated, hz: hz, range: range, notchHz: bestF, notchQ: 4.5,
                        notchDb: overlapping ? Math.max(1.5, Math.min(6, Math.round((bAt - (kAt - 6)) * 2) / 2)) : 0,
                        verdict: P.handover ? P.handover.verdict : (P.coOccMs > 40 ? "warn" : "ok") };
        }
        P.verdict = ["handover", "tuning", "phase", "wave"].reduce(function (v, k) { return P[k] ? worst(v, P[k].verdict) : v; }, "ok");
        return P;
    }

    // coarse 1/3-octave band energies of the full-band wave (for the matrix)
    function bandProfile(pub) {
        var wv = pub.waves.full, NF = 4096, re = new Float64Array(NF), im = new Float64Array(NF), i;
        for (i = 0; i < NF; i++) re[i] = wv[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / NF));
        fft(re, im);
        var sr = WN / pub.beatSec, prof = [];
        for (var f = 25; f < 4000; f *= Math.pow(2, 1 / 3)) {
            var lo = Math.floor(f / Math.pow(2, 1 / 6) / sr * NF), hi = Math.ceil(f * Math.pow(2, 1 / 6) / sr * NF), e = 0;
            for (i = lo; i <= hi && i < NF / 2; i++) e += re[i] * re[i] + im[i] * im[i];
            prof.push(e);
        }
        // add the sub/low energy from the mean-square folds (the coherent wave can miss non-repeating content)
        var tot = 0; for (i = 0; i < prof.length; i++) tot += prof[i];
        for (i = 0; i < prof.length; i++) prof[i] = tot > 0 ? prof[i] / tot : 0;
        return prof;
    }

    // ------------------------------------------------------------ headroom and "what to fix"
    // Headroom: what Spektra can measure (1.2.0). Each track's own sample peak (max |L|,|R| over the
    // last 16 beats, before its fader: Spektra sits in the device chain); and an ESTIMATE of these
    // tracks' summed peak from their beat-averaged mono waveforms (4096 points per beat, so content
    // above ~4.9 kHz and anything that doesn't repeat is missing): a low estimate, real peaks are
    // higher. boundDb: the peak if every track's peak met (an upper bound), when all peaks are known.
    var HEADROOM_TARGET_DB = -6, LAYER_R = 0.5, CLASH_CONFLICT = 0.12;
    function headroomOf(live) {
        var sum = new Float64Array(WN), peaks = [], missing = [], varies = [], ests = [], lin = 0, i;
        live.forEach(function (m) {
            var w = m.pub.waves.full, e = 0;
            for (i = 0; i < WN; i++) { sum[i] += w[i]; if (Math.abs(w[i]) > e) e = Math.abs(w[i]); }
            var p = m.pub.peak !== undefined ? m.pub.peak : (m.pub.peaks && m.pub.peaks.length ? Math.max.apply(null, m.pub.peaks) : 0);
            if (p > 0) { peaks.push({ id: m.id, name: m.name, peakDb: db(p * p), estDb: db(e * e) }); lin += p; }
            else { missing.push(m.name); ests.push({ id: m.id, name: m.name, estDb: db(e * e) }); }
            var rep = repeatability(m.pub, "full");
            if (rep !== null && rep < REPEAT_WARN_DB) varies.push(m.name);
        });
        var pk = 0, at = 0;
        for (i = 0; i < WN; i++) if (Math.abs(sum[i]) > pk) { pk = Math.abs(sum[i]); at = i; }
        peaks.sort(function (a, b) { return b.peakDb - a.peakDb; });
        var H = { estDb: db(pk * pk), estAtMs: at / WN * live[0].pub.beatSec * 1000, peaks: peaks, missing: missing, varies: varies,
                  boundDb: missing.length || !peaks.length ? null : db(lin * lin), loudest: peaks.length ? peaks[0] : null };
        if (!H.loudest && ests.length) { ests.sort(function (a, b) { return b.estDb - a.estDb; }); H.loudest = ests[0]; }
        // A reading, never a problem: it is pre-fader and stops at Spektra, so it can't say what the master
        // does. Level advice keeps the balance: lowering every track by the same N dB lowers the sum by N.
        H.lowerAllDb = Math.max(0, Math.ceil(H.estDb - HEADROOM_TARGET_DB));
        return H;
    }
    // how much the lead + compare overlap adds to their own peak, from the beat waveforms (dB, >= 0)
    function sdbInt(x) { return (x >= 0 ? "+" : "\u2212") + Math.abs(Math.round(x)); }
    function overlapPeakGain(A, B) {
        var wa = A.pub.waves.full, wb = B.pub.waves.full, pa = 0, pb = 0, ps = 0;
        for (var i = 0; i < WN; i++) { pa = Math.max(pa, Math.abs(wa[i])); pb = Math.max(pb, Math.abs(wb[i])); ps = Math.max(ps, Math.abs(wa[i] + wb[i])); }
        var m = Math.max(pa, pb);
        return m > 0 ? Math.max(0, 20 * Math.log(ps / m) / Math.LN10) : 0;
    }
    // The readings "What to fix" compares before/after, keyed so a capture can be matched later.
    function fixValues(res) {
        var v = {}, P = res.pair, nm = function (id) { for (var i = 0; i < res.members.length; i++) if (res.members[i].id === id) return res.members[i].name; return id; };
        var pairKey = nm(res.lead) + " \u2192 " + nm(res.compare);
        if (P && !P.silent) {
            if (P.handover) v["overlap|" + pairKey] = { value: P.handover.overlapMs, unit: "ms" };
            if (P.tuning) v["tuning|" + pairKey] = { value: Math.abs(P.tuning.centsApart), unit: "c" };
            if (P.phase && P.phase.deg !== null && !P.phase.withheld) v["phase|" + pairKey] = { value: Math.abs(P.phase.deg), unit: "\u00b0" };
            if (P.wave) v["wave|" + pairKey] = { value: P.wave.r, unit: "" };
            if (P.clash) v["clash|" + pairKey] = { value: P.clash.notchDb, unit: "dB" };
        }
        res.members.forEach(function (R) { if (R.mono && R.mono.hasSub) v["mono|" + R.name] = { value: R.mono.sideToMid, unit: "dB" }; });
        if (res.headroom) v["headroom|group"] = { value: res.headroom.estDb, unit: "dBFS" };
        return v;
    }
    // Problems in the group, worst first: each with the measured value, the target and one fix with a
    // stock Live device and a setting (site/guide/kick-bass.html section 9). Nothing is listed when the
    // reading isn't reliable: a silent track, a waveform that varies from beat to beat, advice withheld.
    function whatToFix(res, byId) {
        var out = [], P = res.pair, A = byId[res.lead], B = res.compare ? byId[res.compare] : null;
        var an = A ? A.m.name : "", bn = B ? B.m.name : "", pairKey = an + " \u2192 " + bn, i;
        var add = function (kind, key, sev, score, title, value, target, fix, note, short) {
            out.push({ kind: kind, key: kind + "|" + key, severity: sev, score: score, title: title, value: value, target: target, fix: fix, note: note || null, short: short || fix,
                   tracks: kind === "mono" ? [key] : (kind === "headroom" ? [] : [an, bn]) });
        };
        var f1 = function (x) { return (Math.round(x * 10) / 10).toFixed(1); };
        // Every check says whether it was judged now (and if not, why); na = doesn't apply here. "Fixed" and
        // "OK" may only be claimed for checks judged now (1.2.2).
        var checks = [], lite = !(res.matrix && res.matrix.length);
        var chk = function (kind, key, judged, ok, reason, na) { checks.push({ kind: kind, key: kind + "|" + key, judged: !!judged, ok: judged ? !!ok : null, reason: judged ? null : reason, na: !!na }); };
        var PAIR_KINDS = lite ? ["overlap", "tuning", "phase", "wave"] : ["overlap", "tuning", "phase", "wave", "clash"];
        if (!(P && !P.silent && A && B && A.R.active && B.R.active)) {
            var why = !A || !B ? "no second track to compare" : ((!B.R.active || (P && P.silent && B.R.max <= A.R.max)) ? bn : an) + " is silent";
            if (A && B) PAIR_KINDS.forEach(function (k) { chk(k, pairKey, false, null, why); });
        }
        if (P && !P.silent && A && B && A.R.active && B.R.active) {
            var varies = P.varies && P.varies.length, vWhy = varies ? P.varies.join(" + ") + " varies beat to beat" : null;
            // layers of one sound (shared waveform): overlap, handover phase and clash don't apply, only alignment
            var layers = P.wave && P.wave.layer && !varies;
            if (layers) chk("overlap", pairKey, false, null, "layers of one sound", true);
            else if (!P.handover) chk("overlap", pairKey, false, null, "no handover found (" + bn + " doesn't start after " + an + "'s hit)");
            else chk("overlap", pairKey, true, P.handover.verdict === "ok");
            if (varies) chk("tuning", pairKey, false, null, vWhy);
            else if (P.tuning) chk("tuning", pairKey, true, P.tuning.verdict === "ok");
            else {
                var nA = P.notes && P.notes.a, nB = P.notes && P.notes.b;
                chk("tuning", pairKey, false, null, nA && nA.changes && !(P.noteA && P.noteA.main) ? an + " changes notes" : (nB && nB.changes && !(P.noteB && P.noteB.main) ? bn + " changes notes" :
                    (P.fallingA ? an + "'s pitch is still falling" : (P.fallingB ? bn + "'s pitch is still falling" : "no clear pitch for " + (P.noteA ? bn : an)))));
            }
            var ph0 = P.phase;
            if (varies) chk("phase", pairKey, false, null, vWhy);
            else if (layers) chk("phase", pairKey, false, null, "layers of one sound", true);
            else if (!ph0) chk("phase", pairKey, false, null, P.handover ? "no pitch for " + (P.noteA ? bn : an) : "no handover found");
            else if (ph0.withheld || ph0.deg === null) chk("phase", pairKey, false, null, ph0.withheld || "no reading");
            else chk("phase", pairKey, true, ph0.quiet || ph0.verdict === "ok");
            if (varies) chk("wave", pairKey, false, null, vWhy);
            else if (!P.wave) chk("wave", pairKey, false, null, "no waveform reading");
            else chk("wave", pairKey, true, !layers || P.wave.verdict === "ok");
            if (P.handover && P.handover.verdict !== "ok" && !layers) {
                var g = overlapPeakGain(A.m, B.m);
                add("overlap", pairKey, P.handover.verdict, P.handover.overlapMs / 5, "Overlap " + pairKey, Math.round(P.handover.overlapMs) + " ms", "\u2264 5 ms",
                    "Shorten " + an + "'s decay (DS Kick Decay, Operator amp Decay), or Spektra Pump on " + bn + ": Follow \u2192 " + an + ", Psy roll",
                    g > 0.5 ? "The overlap also adds about " + f1(g) + " dB of peak: a shorter tail gives that back." : "The overlap adds no peak here (" + an + "'s own hit is the loudest moment): fixing it is for clarity, not headroom.",
                    "Shorten " + an + "'s decay, or Pump on " + bn + " (Psy roll)");
            }
            if (P.tuning && P.tuning.verdict !== "ok" && !varies) {
                var c = Math.abs(P.tuning.centsApart), fB = P.pitchB;
                add("tuning", pairKey, P.tuning.verdict, c / 15, "Tuning " + pairKey, Math.round(c) + " c apart", "\u2264 15 c",
                    "Retune " + an + " to " + bn + "'s note" + (fB ? " (DS Kick Pitch " + fB.toFixed(1) + " Hz, or Simpler Transpose/Detune)" : "") + ", or transpose " + bn + "'s MIDI", null,
                    "Retune " + an + (fB ? " to " + fB.toFixed(1) + " Hz" : "") + " or transpose " + bn);
            }
            var ph = P.phase;
            if (ph && ph.deg !== null && !ph.withheld && !ph.quiet && ph.verdict !== "ok" && !varies && !layers) {
                var ad = Math.abs(ph.deg), flip = /^flip/.test(ph.fix);
                add("phase", pairKey, ph.verdict, ad / 60, "Handover phase " + pairKey, Math.round(ad) + "\u00b0", "\u2264 60\u00b0",
                    flip ? "Utility on " + bn + ": Phase \u00d8 L and \u00d8 R on" :
                        "Track Delay on " + bn + ": " + (ph.shiftMs < 0 ? "\u2212" : "+") + Math.abs(ph.shiftMs).toFixed(1) + " ms (" + (ph.shiftMs < 0 ? "earlier" : "later") + "), or the synth's oscillator Phase with retrigger on",
                    P.sum && P.sum.handoverDb !== undefined && P.sum.handoverDb !== null ? "Sum vs parts at the handover: " + (P.sum.handoverDb >= 0 ? "+" : "\u2212") + f1(Math.abs(P.sum.handoverDb)) + " dB." : null,
                    flip ? "Utility on " + bn + ": Phase \u00d8 L+R" : "Track Delay on " + bn + " " + (ph.shiftMs < 0 ? "\u2212" : "+") + Math.abs(ph.shiftMs).toFixed(1) + " ms (" + (ph.shiftMs < 0 ? "earlier" : "later") + ")");
            }
            var W = P.wave;
            if (W && layers && W.verdict !== "ok") {                  // only layers of one sound share a waveform
                var flipW = W.r < 0, m = /delay (lead|compare) ([\d.]+) ms/.exec(W.fix || "");
                add("wave", pairKey, W.verdict, Math.abs(W.r), "Layers " + pairKey + (flipW ? ": opposite polarity" : ": out of time"), "wave r " + W.r.toFixed(2) + (m ? ", " + m[2] + " ms apart" : ""), "near +1, lag 0",
                    (flipW ? "Utility on " + bn + ": Phase \u00d8 L and \u00d8 R on" : "") + (flipW && m ? "; then " : "") + (m ? "Track Delay on " + (m[1] === "lead" ? an : bn) + ": +" + m[2] + " ms (or Align Delay in Samples)" : ""),
                    flipW ? "Flipping brings back the sub they cancel; turn the layers back down to the old loudness before reading the peak." :
                        "Aligning is for the sound; turn the layers back down and read the peak, aligned transients can peak higher.",
                    flipW ? "Utility on " + bn + ": Phase \u00d8 L+R" : (m ? "Track Delay on " + (m[1] === "lead" ? an : bn) + " +" + m[2] + " ms" : "align the layers"));
            }
            var C = P.clash;
            var hasOverlap = out.some(function (x) { return x.kind === "overlap"; });   // the overlap card covers its clash
            var ia = -1, ib = -1;
            for (i = 0; i < res.members.length; i++) { if (res.members[i].id === res.lead) ia = i; if (res.members[i].id === res.compare) ib = i; }
            var cell = !lite && ia >= 0 && ib >= 0 && res.matrix[ia] ? res.matrix[ia][ib] : null;
            if (!lite) {
                if (layers) chk("clash", pairKey, false, null, "layers of one sound", true);
                else if (hasOverlap) chk("clash", pairKey, false, null, "part of the overlap above", true);
                else if (!C || !cell) chk("clash", pairKey, false, null, "no spectra");
                else chk("clash", pairKey, true, !(C.notchDb > 0 && cell.conflict > CLASH_CONFLICT));
            }
            if (C && C.notchDb > 0 && !lite && !layers && !hasOverlap) {
                if (cell && cell.conflict > CLASH_CONFLICT)
                    add("clash", pairKey, cell.conflict > 0.25 ? "bad" : "warn", cell.conflict / CLASH_CONFLICT, "Clash " + pairKey + " around " + Math.round(C.notchHz) + " Hz",
                        "loud together " + Math.round(cell.coOcc * 100) + "% of the beat", "not both at once",
                        "EQ Eight on " + bn + ": \u2212" + C.notchDb.toFixed(1) + " dB at " + Math.round(C.notchHz) + " Hz, Q 4.5" + (P.handover && P.handover.overlapMs > 1 ? ", or shorten " + an + "'s tail" : ""), null,
                        "EQ Eight on " + bn + ": \u2212" + C.notchDb.toFixed(1) + " dB @ " + Math.round(C.notchHz) + " Hz");
            }
        }
        res.members.forEach(function (R) {
            var mo = R.mono;
            if (!R.active) chk("mono", R.name, false, null, R.name + " is silent");
            else if (!mo || !mo.hasSub) chk("mono", R.name, false, null, R.name + " has no sub", true);
            else chk("mono", R.name, true, mo.verdict === "ok");
            if (!R.active || !mo || !mo.hasSub || mo.verdict === "ok") return;
            add("mono", R.name, mo.verdict, (mo.sideToMid + 30) / 10, "Sub not mono: " + R.name, sdbInt(mo.sideToMid) + " dB S/M", "\u2264 \u221220 dB",
                "Utility on " + R.name + ": Bass Mono on, 120 Hz", null, "Utility on " + R.name + ": Bass Mono 120 Hz");
        });
        var ord = { bad: 2, warn: 1 };
        out.sort(function (a, b) { return (ord[b.severity] - ord[a.severity]) || (b.score - a.score); });
        // what was checked: the pair checks cover the selected pair only; mono covers every track.
        // Other pairs loud together in the same range (the clash limit, matrix cells) are named, without a fix.
        var others = [];
        if (res.matrix) for (i = 0; i < res.matrix.length; i++) for (var j = i + 1; j < res.matrix.length; j++) {
            var a = res.members[i], b = res.members[j], cl = res.matrix[i][j];
            if (!cl || cl.conflict <= CLASH_CONFLICT) continue;
            if ((a.id === res.lead && b.id === res.compare) || (b.id === res.lead && a.id === res.compare)) continue;
            others.push({ a: a.name, b: b.name, conflict: cl.conflict });
        }
        others.sort(function (x, y) { return y.conflict - x.conflict; });
        var pairC = checks.filter(function (c) { return c.kind !== "mono"; }), monoC = checks.filter(function (c) { return c.kind === "mono"; });
        out.coverage = { pair: A && B ? pairKey : null, otherLoudPairs: others, checks: checks,
            judged: pairC.filter(function (c) { return c.judged; }).map(function (c) { return c.kind; }),
            skipped: pairC.filter(function (c) { return !c.judged && !c.na; }).map(function (c) { return { kind: c.kind, reason: c.reason }; }),
            monoTracks: monoC.filter(function (c) { return c.judged; }).length,
            monoSkipped: monoC.filter(function (c) { return !c.judged && !c.na; }).map(function (c) { return c.reason; }) };
        out.coverage.allJudged = !!(A && B) && out.coverage.skipped.length === 0 && pairC.length > 0;
        return out;
    }

    // ------------------------------------------------------------ group analysis
    // members: [{id, name, color?, pub}], opts: {lead, compare, band: "sub"|"low"|"full", key: 0..11 | -1}
    function analyse(members, opts) {
        opts = opts || {};
        var band = BANDS.indexOf(opts.band) >= 0 ? opts.band : "sub";
        var live = members.filter(function (m) { return m.pub && m.pub.beats > 0; });
        var res = { band: band, key: opts.key === undefined ? -1 : opts.key, members: [], slots: SLOTS };
        if (!live.length) return res;
        res.beatMs = live[0].pub.beatSec * 1000;
        var slotMs = res.beatMs / SLOTS, waveSR = WN / (res.beatMs / 1000);
        res.waveSR = waveSR; res.slotMs = slotMs;
        var byId = {};
        live.forEach(function (m) {
            var e = memberEnv(m.pub, band), M = 0, S = 0;
            for (var j = 0; j < SLOTS; j++) { M += m.pub.ms.sub[j]; S += m.pub.ms.side[j]; }
            var subDb = db((M + S) / SLOTS);
            var mono = subDb < -60 ? { hasSub: false, verdict: "ok" } :
                { hasSub: true, subDb: subDb, sideToMid: db(S) - db(M), corr: (M - S) / (M + S) };
            if (mono.hasSub) mono.verdict = verdict(mono.sideToMid, -20, -10);
            // active with hysteresis (opts.wasActive from the previous analysis): a quiet track hovering at the
            // threshold, e.g. a loop with silent bars, must not flip in and out of the matrix
            var on = opts.wasActive && opts.wasActive[m.id] ? e.max > -76 : e.max > -70;
            var R = { id: m.id, name: m.name, color: m.color, env: e.env, envT: e.envT, max: e.max, active: on, mono: mono, repeatDb: repeatability(m.pub, band), minor: m.pub.minor };
            res.members.push(R); byId[m.id] = { m: m, R: R };
        });
        // pair: default lead = the loudest member in the band, compare = next loudest
        var sorted = res.members.slice().sort(function (a, b) { return b.max - a.max; });
        var lead = byId[opts.lead] ? opts.lead : sorted[0].id;
        var compare = byId[opts.compare] && opts.compare !== lead ? opts.compare : (sorted.filter(function (x) { return x.id !== lead; })[0] || {}).id;
        res.lead = lead; res.compare = compare;
        if (compare) res.pair = analysePair(byId[lead].m, byId[compare].m, band, res.key, slotMs, waveSR, opts.lite);
        // every member relative to the lead (dip + recovery one 16th after the lead's peak)
        var pk = maxIdx(byId[lead].R.envT);
        res.members.forEach(function (R) {
            if (R.id === lead || !R.active) return;
            var raw = byId[R.id].m.pub.ms[band], base = percentile(raw, 0.85), dip = Infinity, decay = 0;
            for (var d = 0; d < SLOTS / 4; d++) dip = Math.min(dip, raw[mod(pk + d, SLOTS)]);
            for (var q = 1; q < 4; q++) decay += R.envT[mod(pk + q * SLOTS / 4 + 2, SLOTS)] - R.envT[mod(pk + (q + 1) * SLOTS / 4 - 2, SLOTS)];
            R.sustained = db(percentile(raw, 0.15)) - db(base) > -15 && decay / 3 < 6;
            R.duckDb = Math.min(40, db(base) - db(dip));
            R.recovery = Math.min(1.5, Math.sqrt(raw[mod(pk + SLOTS / 4 - 1, SLOTS)] / base));
            R.duckVerdict = !R.sustained ? "ok" : (R.recovery >= 0.75 && R.recovery <= 1.05 ? "ok" : "warn");
        });
        // matrix: every pair; conflict = both sounding at once x shared spectrum (not in lite mode)
        var profs = {}, N = opts.lite ? 0 : res.members.length;
        var amps = {};
        res.members.forEach(function (R) { if (N) { profs[R.id] = bandProfile(byId[R.id].m.pub); amps[R.id] = envAmp(byId[R.id].m.pub, band); } });
        res.matrix = [];
        for (var i = 0; i < N; i++) {
            var row = [];
            for (var j = 0; j < N; j++) {
                if (i === j) { row.push(null); continue; }
                var a = res.members[i], b = res.members[j], co = 0;
                var amA = amps[a.id], amB = amps[b.id];
                for (var s = 0; s < SLOTS; s++) if (a.envT[s] > a.max - 12 && b.envT[s] > b.max - 12) co++;
                var pa = profs[a.id], pb = profs[b.id], ov = 0;
                for (var k = 0; k < pa.length; k++) ov += Math.min(pa[k], pb[k]);
                var active = a.active && b.active;
                row.push({ r: active ? pearson(amA, amB) : 0, coOcc: active ? co / SLOTS : 0, specOverlap: ov,
                           conflict: active ? (co / SLOTS) * ov : 0 });
            }
            res.matrix.push(row);
        }
        // sections: per bar, per member level in the band (not in lite mode)
        var bars = {};
        if (!opts.lite) live.forEach(function (m) {
            m.pub.bars.forEach(function (e) {
                var r = bars[e.bar] || (bars[e.bar] = { bar: e.bar, lv: {} });
                var v = e[band];
                r.lv[m.id] = db((v[0] + v[1] + v[2] + v[3]) / 4);
                if (m.id === compare) r.cmp = v;
                if (m.id === lead) r.led = v;
            });
        });
        res.bars = Object.keys(bars).map(Number).sort(function (a, b) { return a - b; }).map(function (k) {
            var r = bars[k];
            if (r.cmp && r.led) {                               // compare's dip in the lead's strongest 16th
                var q = 0; for (var z = 1; z < 4; z++) if (r.led[z] > r.led[q]) q = z;
                var others = 0; for (z = 0; z < 4; z++) if (z !== q) others += r.cmp[z] / 3;
                r.clear = Math.min(30, db(others) - db(r.cmp[q]));
            }
            return r;
        }).slice(-BAR_HIST);
        var mv = "ok", mrole = null;
        res.members.forEach(function (R) { if (ORDER[R.mono.verdict] > ORDER[mv]) { mv = R.mono.verdict; mrole = R.name; } });
        res.mono = { verdict: mv, name: mrole };
        res.headroom = headroomOf(live);
        res.fix = whatToFix(res, byId);
        res.coverage = res.fix.coverage;
        return res;
    }

    return { SLOTS: SLOTS, WN: WN, BAR_HIST: BAR_HIST, NOTE_HIST: NOTE_HIST, FINE: FINE, PEAK_HIST: PEAK_HIST, headroomOf: headroomOf, whatToFix: whatToFix, fixValues: fixValues, LAYER_R: LAYER_R, CLASH_CONFLICT: CLASH_CONFLICT, BANDS: BANDS, BAND_LABEL: BAND_LABEL, SUB_HZ: SUB_HZ, LOW_HZ: LOW_HZ,
             Publisher: Publisher, analyse: analyse, analysePair: analysePair, pitch: pitch, pitchCurve: pitchCurve, attackOf: attackOf, timeFreq: timeFreq, refine: refine, phaseAt: phaseAt, noteOf: noteOf,
             repeatability: repeatability, sumChange: sumChange, REPEAT_WARN_DB: REPEAT_WARN_DB, noteInfo: noteInfo, fit2: fit2, onsetsOf: onsetsOf,
             spectrum: spectrum, xcorr: xcorr, pearson: pearson, lowpass: lowpass, bq: bq, db: db };
})();

if (typeof module !== "undefined" && module.exports) module.exports = SpektraGroup;

/*
 * Spektra Groups: group store (portable).
 *
 * Each Spektra instance owns a device-local buffer~ (---spektra_pub, so the
 * name is unique per device but still a global Max symbol). It writes its
 * Publisher summary there in the flat layout below, and announces itself in
 * the shared Dict "spektra_groups" (any device in the Set can read both):
 *
 *   key <id>      -> {"id","group","name","color","buf","t","state","beats"}   (heartbeat ~1 s)
 *                    {"id","group","left":1,"t"}                (tombstone: left the group or deleted)
 *   key sel_<G>   -> {"lead","compare","band"}                  (shared pair selection, by track name)
 *
 * The dictionary must outlive Max's JS garbage collection: a JS Dict's native peer is freed at
 * GC, and a named dictionary nobody references is freed with it. Each script keeps one Dict
 * (REG below) and both device patches hold a [dict spektra_groups] object.
 *
 * Flat layout (float32, 1 channel):
 *   [0] magic 7331  [1] layout version  [2] beats  [3] beatSec  [4] sr  [6] bars
 *   [16 ...]        ms.sub | ms.side | ms.low | ms.full         (4 x SLOTS)
 *   [...]           waves.sub | waves.low | waves.full          (3 x WN)
 *   [...]           bars: BAR_HIST x [bar, sub x4, low x4, full x4]
 *   --- additive extensions (header [9] = layout minor; readers of an older minor ignore them) ---
 *   minor >= 2 (1.0.6)  notes: [count, 0, 0, 0] + NOTE_HIST x 4 x [f, clarity, level dB, onset]
 *   minor >= 3 (1.1.0)  fine envelopes: full (FINE) | click 2-8 kHz (FINE), mean square per 1/FINE beat
 *   minor >= 4 (1.2.0)  peak: [sample peak (linear, max |L|,|R| over the last PEAK_HIST beats), beats in it, 0, 0]
 * A reader keeps working with a member of an older minor and shows "update Spektra on <track>"
 * for the readings that need the newer data.
 */
var SpektraStore = (function (G) {
    var MAGIC = 7331, VERSION = 1, H = 16;
    var MS_KEYS = ["sub", "side", "low", "full"], WAVE_KEYS = ["sub", "low", "full"], BAR_STRIDE = 13;
    var OFF_MS = H, OFF_W = OFF_MS + MS_KEYS.length * G.SLOTS, OFF_BARS = OFF_W + WAVE_KEYS.length * G.WN;
    var FRAMES_V1 = OFF_BARS + G.BAR_HIST * BAR_STRIDE;
    var MINOR = 4, OFF_NOTES = FRAMES_V1, NOTE_STRIDE = 16;
    var FRAMES_V2 = OFF_NOTES + 4 + G.NOTE_HIST * NOTE_STRIDE, OFF_FINE = FRAMES_V2;
    var FRAMES_V3 = OFF_FINE + 2 * G.FINE, OFF_PEAK = FRAMES_V3;
    var FRAMES = OFF_PEAK + 4;
    var FRAMES_OF = { 1: FRAMES_V1, 2: FRAMES_V2, 3: FRAMES_V3, 4: FRAMES };
    var DICT = "spektra_groups", GROUPS = ["Off", "A", "B", "C", "D"];

    function serialize(pub, out) {
        out = out || new Float32Array(FRAMES);
        out[0] = MAGIC; out[1] = VERSION; out[2] = pub.beats; out[3] = pub.beatSec; out[4] = pub.sr;
        out[6] = pub.bars.length; out[7] = G.SLOTS; out[8] = G.WN; out[9] = MINOR;
        var i, k;
        for (k = 0; k < MS_KEYS.length; k++) for (i = 0; i < G.SLOTS; i++) out[OFF_MS + k * G.SLOTS + i] = pub.ms[MS_KEYS[k]][i];
        for (k = 0; k < WAVE_KEYS.length; k++) for (i = 0; i < G.WN; i++) out[OFF_W + k * G.WN + i] = pub.waves[WAVE_KEYS[k]][i];
        for (i = 0; i < pub.bars.length; i++) {
            var e = pub.bars[i], o = OFF_BARS + i * BAR_STRIDE;
            out[o] = e.bar;
            for (var q = 0; q < 4; q++) { out[o + 1 + q] = e.sub[q]; out[o + 5 + q] = e.low[q]; out[o + 9 + q] = e.full[q]; }
        }
        var nb = pub.notes ? pub.notes.length : 0;
        out[OFF_NOTES] = nb;
        for (i = 0; i < nb; i++) {
            var ne = pub.notes[i], no = OFF_NOTES + 4 + i * NOTE_STRIDE;
            for (var qq = 0; qq < 4; qq++) { out[no + qq * 4] = ne.f[qq]; out[no + qq * 4 + 1] = ne.c[qq]; out[no + qq * 4 + 2] = ne.l[qq]; out[no + qq * 4 + 3] = ne.on[qq]; }
        }
        for (i = 0; i < G.FINE; i++) { out[OFF_FINE + i] = pub.fine ? pub.fine.full[i] : 0; out[OFF_FINE + G.FINE + i] = pub.fine ? pub.fine.click[i] : 0; }
        var pk = 0, np = pub.peaks ? pub.peaks.length : 0;
        for (i = 0; i < np; i++) if (pub.peaks[i] > pk) pk = pub.peaks[i];
        out[OFF_PEAK] = pk; out[OFF_PEAK + 1] = np; out[OFF_PEAK + 2] = 0; out[OFF_PEAK + 3] = 0;
        return out;
    }

    function minorOf(a) { var m = Math.round(a[9]); return m >= 2 ? m : 1; }
    function deserialize(a) {
        if (!a || a.length < FRAMES_V1 || Math.round(a[0]) !== MAGIC || Math.round(a[1]) !== VERSION) return null;
        var minor = minorOf(a);
        while (minor > 1 && a.length < FRAMES_OF[Math.min(minor, MINOR)]) minor--;
        var p = { beats: Math.round(a[2]), beatSec: a[3], sr: a[4], ms: {}, waves: {}, bars: [], minor: minor, notes: null }, i, k;
        if (!(p.beatSec > 0.05 && p.beatSec < 5)) return null;
        for (k = 0; k < MS_KEYS.length; k++) {
            var m = new Float64Array(G.SLOTS);
            for (i = 0; i < G.SLOTS; i++) m[i] = a[OFF_MS + k * G.SLOTS + i];
            p.ms[MS_KEYS[k]] = m;
        }
        for (k = 0; k < WAVE_KEYS.length; k++) {
            var w = new Float64Array(G.WN);
            for (i = 0; i < G.WN; i++) w[i] = a[OFF_W + k * G.WN + i];
            p.waves[WAVE_KEYS[k]] = w;
        }
        var nb = Math.min(G.BAR_HIST, Math.round(a[6]));
        for (i = 0; i < nb; i++) {
            var o = OFF_BARS + i * BAR_STRIDE, e = { bar: Math.round(a[o]), sub: [], low: [], full: [] };
            for (var q = 0; q < 4; q++) { e.sub.push(a[o + 1 + q]); e.low.push(a[o + 5 + q]); e.full.push(a[o + 9 + q]); }
            p.bars.push(e);
        }
        if (minor >= 2) {
            var cnt = Math.min(G.NOTE_HIST, Math.max(0, Math.round(a[OFF_NOTES])));
            p.notes = [];
            for (i = 0; i < cnt; i++) {
                var no = OFF_NOTES + 4 + i * NOTE_STRIDE, ne = { f: [], c: [], l: [], on: [] };
                for (var qq = 0; qq < 4; qq++) { ne.f.push(a[no + qq * 4]); ne.c.push(a[no + qq * 4 + 1]); ne.l.push(a[no + qq * 4 + 2]); ne.on.push(a[no + qq * 4 + 3]); }
                p.notes.push(ne);
            }
        }
        if (minor >= 3) {
            p.fine = { full: new Float64Array(G.FINE), click: new Float64Array(G.FINE) };
            for (i = 0; i < G.FINE; i++) { p.fine.full[i] = a[OFF_FINE + i]; p.fine.click[i] = a[OFF_FINE + G.FINE + i]; }
        }
        if (minor >= 4 && a[OFF_PEAK + 1] > 0 && isFinite(a[OFF_PEAK])) p.peak = a[OFF_PEAK];
        return p;
    }

    // ------------------------------------------------------------ Max-only helpers (Dict / Buffer)
    // A member is listed while its heartbeat (~1 s) is younger than TTL_MS. A busy Max main
    // thread can delay heartbeats for seconds, so TTL is generous; STALE_MS only marks it.
    // Leaving a group or deleting the device writes a tombstone, so views drop it at once and can
    // tell that apart from an entry that is merely missing (registry lost or rewritten): those are
    // held, with their last data, until TTL_MS after their last heartbeat.
    var TTL_MS = 10000, STALE_MS = 3000, PURGE_MS = 30000;
    var REG = null;                                   // retained: keeps the named dictionary alive across GC
    function dict() { if (!REG) REG = new Dict(DICT); return REG; }
    function keysOf(d) { var k = d.getkeys(); if (!k) return []; return typeof k === "string" ? [k] : k; }
    function announce(info) {
        info.t = Date.now();
        try { dict().set(String(info.id), JSON.stringify(info)); } catch (e) { REG = null; }
    }
    function retire(id, group) {
        try { dict().set(String(id), JSON.stringify({ id: String(id), group: group || null, left: 1, t: Date.now() })); } catch (e) { REG = null; }
    }
    // events for the console: {group, id, name, kind: join|back|missing|left|moved|expired}
    var events = [], known = {};
    function note(group, info, kind, extra) { if (events.length < 50) events.push({ group: group, id: info.id, name: info.name, kind: kind, extra: extra }); }
    function drainEvents() { var e = events; events = []; return e; }
    // Roster of a group as this view sees it: registry entries plus members held while missing.
    function list(group, maxAge) {
        var ttl = maxAge || TTL_MS, now = Date.now(), d, keys, entries = {}, readOk = true;
        try { d = dict(); keys = keysOf(d); } catch (e) { REG = null; keys = []; readOk = false; }
        keys.forEach(function (k) {                    // one unreadable entry must not hide the others
            if (k.indexOf("sel_") === 0) return;
            var info; try { info = JSON.parse(d.get(k)); } catch (e) { return; }
            if (!info) return;
            if (info.left && now - info.t > PURGE_MS) { try { d.remove(k); } catch (e2) { } return; }
            if (!info.left && now - info.t > PURGE_MS) { try { d.remove(k); } catch (e3) { } }   // crashed device, long gone
            entries[String(info.id)] = info;
        });
        var K = known[group] || (known[group] = {}), out = [], id;
        for (id in entries) {
            var info = entries[id], had = K[id];
            if (info.left || info.group !== group) {
                if (had) { note(group, had.info, info.left ? "left" : "moved", info.group); delete K[id]; }
                continue;
            }
            if (now - info.t >= ttl) { if (had) { note(group, had.info, "expired"); delete K[id]; } continue; }
            if (!had) note(group, info, "join"); else if (had.missing) note(group, info, "back");
            K[id] = { info: info, missing: false };
        }
        for (id in K) {
            if (entries[id]) continue;
            if (now - K[id].info.t >= ttl) { note(group, K[id].info, "expired", "registry entry missing"); delete K[id]; continue; }
            if (!K[id].missing && readOk) note(group, K[id].info, "missing");
            K[id].missing = true;
        }
        for (id in K) {
            var c = {}, src = K[id].info;
            for (var p in src) c[p] = src[p];
            c.stale = now - c.t > STALE_MS; c.missing = K[id].missing;
            out.push(c);
        }
        out.sort(function (a, b) { return (a.order || 0) - (b.order || 0) || String(a.name).localeCompare(String(b.name)); });
        return out;
    }
    // Members with an analysed summary. Each member's buffer is re-read only when the beat count
    // in its header changes; a failed or invalid read keeps the last good summary.
    var cache = {};
    function readMembers(group) {
        var seen = {}, out = list(group).map(function (info) {
            var c = cache[info.id] || (cache[info.id] = { beats: -1, pub: null });
            seen[info.id] = 1;
            try {
                if (!c.buf || c.bufName !== info.buf) { c.buf = new Buffer(info.buf); c.bufName = info.buf; c.beats = -1; }
                var h = c.buf.peek(1, 0, H);
                var beats = h && h.length ? Math.round(h[2]) : -1;
                if (h && h.length && Math.round(h[0]) === MAGIC && Math.round(h[1]) === VERSION && beats > 0 && beats !== c.beats) {
                    var p = deserialize(c.buf.peek(1, 0, FRAMES_OF[Math.min(MINOR, minorOf(h))]));   // an older member's buffer is shorter
                    if (p) { c.pub = p; c.beats = beats; }
                }
            } catch (e) { }
            return { id: info.id, name: info.name, color: info.color, pub: c.pub, stale: !!info.stale, missing: !!info.missing, age: Date.now() - info.t };
        }).filter(function (m) { return m.pub && m.pub.beats > 0; });
        for (var id in cache) if (!seen[id]) delete cache[id];
        return out;
    }
    function getSel(group) {
        try { var d = dict(); if (d.contains("sel_" + group)) return JSON.parse(d.get("sel_" + group)); } catch (e) { }
        return null;
    }
    function setSel(group, sel) { try { dict().set("sel_" + group, JSON.stringify(sel)); } catch (e) { REG = null; } }

    return { FRAMES: FRAMES, FRAMES_V1: FRAMES_V1, MINOR: MINOR, GROUPS: GROUPS, TTL_MS: TTL_MS, serialize: serialize, deserialize: deserialize,
             announce: announce, retire: retire, list: list, readMembers: readMembers, getSel: getSel, setSel: setSel, drainEvents: drainEvents };
})(SpektraGroup);

if (typeof module !== "undefined" && module.exports) module.exports = SpektraStore;

/*
 * Spektra: redraw scheduling shared by the device's v8ui views (1.1.2).
 *
 * Up to 1.1.1 every view requested a redraw from its 33 ms Task whether or not it was shown,
 * open or changing (~120 requests/s per Spektra). Now a view requests one only when
 *   - it is active: strip views get "active 0/1" from the View switch, windows must be open;
 *   - something it shows changed (the view says so), or it was marked dirty (input, messages,
 *     theme);
 *   - Max is painting it: requests that get no paint for PROBE_AFTER_MS (e.g. the device is not
 *     shown in Live) drop to one every PROBE_MS until a paint comes back.
 * A view stays quiet until it knows its role ("active" from the View switch, or "bigview 1" for a
 * window, sent by a loadbang in the window's subpatcher): a never-opened window never draws. With
 * no role message after ROLE_WAIT_MS it draws (fails towards drawing, never towards frozen).
 *
 * Stats ("stats" message, or alt-click a view): one console line per view with paints/s,
 * redraw requests/s and paint times since the last stats line (or load).
 */
var PROBE_AFTER_MS = 1500, PROBE_MS = 500, ROLE_WAIT_MS = 1000;
function RenderGate(role) {
    var now = Date.now();
    this.role = role; this.active = 1; this.dirty = true; this.hiddenAt = 0; this.born = now; this.roleKnown = false;
    this.lastReq = 0; this.pendingSince = 0; this.lastPaint = 0;
    this.st = { t0: now, req: 0, paints: 0, ms: 0, slow: 0, errors: 0, unasked: 0 };
}
RenderGate.prototype.request = function (now) {
    this.lastReq = now; this.st.req++;
    if (!this.pendingSince) this.pendingSince = now;
    mgraphics.redraw();
};
// Called by the view's Task. shown: false = window closed (skip), true/undefined = may be shown.
// changed: the view has something new to show. Returns true when a redraw was requested.
RenderGate.prototype.tick = function (now, shown, changed) {
    if (!this.active || shown === false) return false;
    if (!this.roleKnown && now - this.born < ROLE_WAIT_MS) return false;
    if (!(this.dirty || changed)) return false;
    if (this.pendingSince && now - this.pendingSince > PROBE_AFTER_MS && now - this.lastReq < PROBE_MS) return false;
    this.request(now);
    return true;
};
// Max is drawing this view (paint called recently): the view may do its per-frame work.
RenderGate.prototype.painting = function (now) { return !this.pendingSince || now - this.pendingSince <= PROBE_AFTER_MS; };
RenderGate.prototype.painted = function (now, ms, failed) {
    if (!this.pendingSince) this.st.unasked++;           // Max repainted it without a request from here
    this.dirty = false; this.pendingSince = 0; this.lastPaint = now;
    this.st.paints++; this.st.ms += ms; if (ms > this.st.slow) this.st.slow = ms; if (failed) this.st.errors++;
};
// "active 0/1" (View switch, window open/close). Returns the time it was hidden for (ms) when it
// becomes active again, so the view can drop stale state; requests a redraw at once.
RenderGate.prototype.setActive = function (v, now) {
    v = +v ? 1 : 0;
    this.roleKnown = true;
    if (v === this.active) return 0;
    this.active = v;
    if (!v) { this.hiddenAt = now; this.pendingSince = 0; return 0; }
    var away = this.hiddenAt ? now - this.hiddenAt : 0;
    this.dirty = true; this.pendingSince = 0; this.request(now);
    return away;
};
RenderGate.prototype.report = function (now, label, extra) {
    var s = this.st, sec = Math.max(0.001, (now - s.t0) / 1000);
    var line = label + ": " + (s.paints / sec).toFixed(1) + " paints/s, " + (s.req / sec).toFixed(1) + " redraw requests/s, paint avg " +
        (s.paints ? (s.ms / s.paints).toFixed(1) : "0.0") + " ms, slowest " + s.slow.toFixed(0) + " ms, " + s.unasked + " paints without a request" +
        (s.errors ? ", " + s.errors + " paint errors" : "") + (extra ? ", " + extra : "") +
        " over " + sec.toFixed(0) + " s (" + (this.active ? (this.painting(now) ? "shown" : "not painted by Max") : "hidden") + ")";
    this.st = { t0: now, req: 0, paints: 0, ms: 0, slow: 0, errors: 0, unasked: 0 };
    try { post(line + "\n"); } catch (e) { }
    return line;
};
// Theme colour or null (never a made-up colour: a failed read keeps the last good palette).
function readColor(name) {
    try {
        var c = max.getcolor(name);
        if (c && c.length >= 3 && isFinite(c[0]) && isFinite(c[1]) && isFinite(c[2])) return [+c[0], +c[1], +c[2], c.length > 3 && isFinite(c[3]) ? +c[3] : 1];
    } catch (e) { }
    return null;
}
function sameColor(a, b) { return !!a && !!b && Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4 && Math.abs(a[2] - b[2]) < 1e-4; }

// Floating window: follow its size without rewriting box.rect on every tick of a drag. The new
// size is applied once it has been steady for FIT_SETTLE_MS, or at most every FIT_MAX_MS during
// a long drag, and always ends at the exact final size. Returns true when it wrote box.rect.
var FIT_SETTLE_MS = 120, FIT_MAX_MS = 400;
function WindowFit(minW, minH) { this.minW = minW; this.minH = minH; this.w = 0; this.h = 0; this.since = 0; this.applied = 0; this.writes = 0; this.wasShown = false; this.closedAt = 0; }
WindowFit.prototype.step = function (jsthis, now) {
    var w, sz, r;
    try { w = jsthis.patcher.wind; if (!w || !w.visible) return false; sz = w.size; r = jsthis.box.rect; } catch (e) { return false; }
    var bw = Math.round(sz[0]), bh = Math.round(sz[1]);
    if (bw <= this.minW || bh <= this.minH) return false;
    if (bw !== this.w || bh !== this.h) { this.w = bw; this.h = bh; this.since = now; if (now - this.applied < FIT_MAX_MS) return false; }
    else if (now - this.since < FIT_SETTLE_MS && now - this.applied < FIT_MAX_MS) return false;
    if (Math.abs(r[2] - r[0] - bw) <= 1 && Math.abs(r[3] - r[1] - bh) <= 1 && r[0] === 0 && r[1] === 0) return false;
    try { jsthis.box.rect = [0, 0, bw, bh]; } catch (e2) { return false; }
    this.applied = now; this.writes++;
    return true;
};
// open/closed transitions of a window: returns ms it was closed for when it opens (0 otherwise)
WindowFit.prototype.shown = function (shown, now) {
    if (shown === true && !this.wasShown) { this.wasShown = true; return this.closedAt ? now - this.closedAt : 1e9; }
    if (shown === false && this.wasShown) { this.wasShown = false; this.closedAt = now; }
    return 0;
};

/*
 * Spektra Groups: device glue for group-ui.js and pump-ui.js (Max only).
 * Provides groupSource() from the shared store (Dict "spektra_groups" + each
 * member's buffer~), cached for 250 ms so drawing at 30 fps stays cheap.
 *
 * In: group <0-4 Off/A-D> | key <0-12, 0 = off> | selfid <member id> | trackname (look up this track's name)
 */
var glue = { group: 0, key: -1, self: null, selfName: null, cache: null, at: 0, tag: "Spektra Groups", logT: 0, logQ: [] };
// Console (Max window): one line when this view's member set changes, with the reason, at most one
// line per LOG_MS (extra events are counted into the next line). Silent while nothing changes.
var LOG_MS = 3000, LOG_TEXT = { join: "joined", back: "back in the registry", missing: "registry entry missing, holding its last data",
    left: "left the group", moved: "moved to group", expired: "dropped: no heartbeat for 10 s" };
function glueLog(now, line) {
    if (line) glue.logQ.push(line);
    if (!glue.logQ.length || now - glue.logT < LOG_MS) return;
    var first = glue.logQ[0], more = glue.logQ.length - 1;
    glue.logQ = []; glue.logT = now;
    try { post(glue.tag + (glue.selfName ? " (" + glue.selfName + ")" : "") + ": " + first + (more > 0 ? " (+" + more + " more)" : "") + "\n"); } catch (e) { }
}
function logEvents(now) {
    if (!glue.versionPosted) {                                     // which build Live actually loaded
        glue.versionPosted = true;
        try { if (typeof SPEKTRA_VERSION !== "undefined") post(glue.tag + " " + SPEKTRA_VERSION + " loaded\n"); } catch (e) { }
    }
    SpektraStore.drainEvents().forEach(function (e) {
        if (e.kind === "join" && !glue.loggedOnce) return;          // the initial roster is not news
        glueLog(now, "Group " + e.group + " \u00b7 " + e.name + " " + LOG_TEXT[e.kind] + (e.kind === "moved" ? " " + (e.extra || "\u2013") : (e.extra && e.kind !== "expired" ? " (" + e.extra + ")" : "")));
    });
    glue.loggedOnce = true;
    glueLog(now, null);
}
function group(i) { var g = Math.max(0, Math.min(4, Math.round(+i || 0))); if (g !== glue.group) glue.loggedOnce = false; glue.group = g; glue.cache = null; }
function key(i) { glue.key = Math.round(+i || 0) - 1; glue.cache = null; }
function selfid(id) { glue.self = String(id); glue.cache = null; }
function trackname() {
    try {
        var api = new LiveAPI(function () { }, "this_device canonical_parent"), n = api.get("name");
        glue.selfName = String(n && n.join ? n.join(" ") : n).replace(/^"|"$/g, "");
    } catch (e) { }
}
function groupSource() {
    if (!glue.group) return { members: [], roster: [], group: "Off", selfName: glue.selfName };
    var now = Date.now();
    if (!glue.cache || now - glue.at > 250) {
        var g = SpektraStore.GROUPS[glue.group], ms = SpektraStore.readMembers(g), selfId = glue.self;
        if (!selfId && glue.selfName) ms.forEach(function (m) { if (m.name === glue.selfName) selfId = m.id; });
        // roster: every device announcing this group, analysable or not (state live/stopped/silent, beats)
        // sig changes only when a member joins/leaves or publishes a new beat: views re-analyse on that
        var sig = g + "|" + ms.map(function (m) { return m.id + ":" + m.pub.beats; }).join(",");
        glue.cache = { members: ms, roster: SpektraStore.list(g), group: g, key: glue.key, self: selfId, selfName: glue.selfName, sig: sig, sel: SpektraStore.getSel(g),
                       setSel: function (s) { SpektraStore.setSel(g, s); glue.cache = null; } };
        glue.at = now;
        logEvents(now);
    }
    return glue.cache;
}

/*
 * Spektra Groups: Group view (v8ui + mgraphics). No fixed roles.
 *
 * Big layout (floating window):
 *   header      LEAD ‹name›  COMPARE ‹name›  BAND Sub|Low|Full  ⇄   (click to change)
 *   left        Groove Lens (lead + compare overlaid, every other member as a lane)
 *               Clash (lead vs compare spectra, both-sounding overlap, EQ suggestion)
 *               Waveforms (coherent beat waveforms, cross-correlation lag/polarity)
 *   right       Pair card · Correlation matrix (click a cell to pick a pair) · Mono < 120 Hz
 *   bottom      Sections (last 32 bars per member)
 * Compact layout (device strip): this track vs the group's lead (or vs compare when
 * this track is the lead), plus verdict chips.
 *
 * Data: groupSource() -> { members:[{id,name,color,pub}], group, key, self, sel:{lead,compare,band}, setSel(sel) }
 * (device: SpektraStore + Dict/Buffer; mockup: injected). Pair selection is by track name.
 * Parameter (blob): getvalueof/setvalueof store the selection with the Set.
 */
autowatch = 0;
var gself = this;
inlets = 1;
outlets = 1;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

var FONT = "Ableton Sans Medium", FONT_BOLD = "Ableton Sans Bold";
var KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
var BANDS = ["sub", "low", "full"], BAND_SHORT = { sub: "Sub", low: "Low", full: "Full" };
var A = null, aTime = 0, aKey = "", pal = null, palTime = 0, src = null, hits = [], selLocal = null, dirty = true;

var big = 0;
function bigview(v) { big = +v ? 1 : 0; if (gate) gate.roleKnown = true; }
// floating window: follow the window size, coalesced during a drag (WindowFit, render-gate.js)
var wfit = new WindowFit(300, 200);
function fitToWindow() { return wfit.step(gself, Date.now()); }
// Redraws go through a RenderGate (render-gate.js): only while this view is active (strip: View
// switch; window: open), painted by Max, and showing something new. The state it shows is
// refreshed here every 250 ms (not in paint) and compared with what was last drawn.
var gate = new RenderGate("group"), shownSig = "", lastCheck = 0, refreshedT = 0, aSerial = 0, winTrusted = true;
var task = new Task(function () {
    var now = Date.now();
    if (big && fitToWindow()) gate.dirty = true;
    checkTheme(now);
    var shown = winShown();
    if (big && wfit.shown(shown, now)) { gate.dirty = true; refreshedT = 0; lastCheck = 0; if (typeof glue !== "undefined") glue.cache = null; }
    if (!gate.active || shown === false) return;
    var changed = false;
    if (gate.painting(now) && now - lastCheck >= 250) {
        lastCheck = now;
        try { refresh(now); } catch (e) { }
        var sig = viewSig();
        if (sig !== shownSig) { shownSig = sig; changed = true; }
    }
    gate.tick(now, shown, changed);
}, this);
task.interval = 33;
task.repeat();
function notifydeleted() { task.cancel(); }
function bang() { wake(); }
function wake() { gate.dirty = true; gate.tick(Date.now(), winShown(), true); }
function winShown() {
    if (!big || !winTrusted) return undefined;
    try { var w = gself.patcher.wind; return w ? !!w.visible : undefined; } catch (e) { return undefined; }
}
function active(v) {
    var away = gate.setActive(v, Date.now());
    if (gate.active) { if (typeof glue !== "undefined") glue.cache = null; refreshedT = 0; lastCheck = 0; }
    return away;
}
function stats() {
    gate.report(Date.now(), "Spektra Groups" + (typeof glue !== "undefined" && glue.selfName ? " (" + glue.selfName + ")" : "") + (big ? " Group window" : " strip Grp"),
        big ? "window " + (winShown() === false ? "closed" : "open") + ", " + wfit.writes + " resize writes" : null);
    wfit.writes = 0;
}
// what the view shows, as a string: a change means a redraw
function viewSig() {
    var r = (src && src.roster) || [], parts = [aSerial, src ? src.group : "-", waitingCount(), staleCount(), allStopped() ? 1 : 0, view.waves, view.clash, view.pair,
        fixSnap ? Math.floor((Date.now() - fixSnap.t) / 1000) : -1];
    for (var i = 0; i < r.length; i++) parts.push(r[i].id + ":" + r[i].state + ":" + (r[i].beats > 0 ? 1 : 0) + ":" + (r[i].stale ? 1 : 0));
    return parts.join("|");
}
function checkTheme(now) {
    if (now - palTime < 500) return;
    palTime = now;
    var bg = readColor("live_lcd_bg");
    if (bg && (!pal || !sameColor(bg, pal.bg))) { pal = computePalette(bg); gate.dirty = true; }
}

// ------------------------------------------------------------ parameter (blob) persistence
function getvalueof() { var s = selLocal || {}; return [s.lead || "-", s.compare || "-", s.band || "sub"]; }
function setvalueof() {
    var a = Array.prototype.slice.call(arguments);
    selLocal = { lead: a[0] === "-" ? null : String(a[0]), compare: a[1] === "-" ? null : String(a[1]), band: BANDS.indexOf(String(a[2])) >= 0 ? String(a[2]) : "sub" };
    dirty = true;
}
function choose(sel) {
    selLocal = sel; selSeen = sel; dirty = true; aTime = 0; refreshedT = 0; lastCheck = 0; wake();
    if (src && src.setSel) src.setSel(sel);
    try { notifyclients(); } catch (e) { }
}

// ------------------------------------------------------------ palette
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }
var FALLBACK = [[1.0, 0.45, 0.33], [0.33, 0.66, 1.0], [1.0, 0.84, 0.32], [0.72, 0.52, 1.0], [0.40, 0.88, 0.63], [1.0, 0.55, 0.8], [0.5, 0.9, 0.95], [0.9, 0.9, 0.5]];
// a failed colour read keeps the last good palette (checkTheme); the first one falls back to dark
function computePalette(bg) {
    bg = bg || readColor("live_lcd_bg") || (pal ? pal.bg : [0.08, 0.085, 0.095, 1]);
    var L = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2], p = { bg: bg, dark: L < 0.6 };
    if (L < 0.25) { p.accent = [0.30, 0.86, 0.95, 1]; p.text = [0.86, 0.9, 0.94, 1]; p.bgTop = mix(bg, [0.10, 0.16, 0.22, 1], 0.55); p.bgBot = mix(bg, [0, 0, 0, 1], 0.35); }
    else if (L < 0.6) { p.accent = [1.0, 0.72, 0.28, 1]; p.text = [0.95, 0.94, 0.9, 1]; p.bgTop = mix(bg, [0.30, 0.28, 0.25, 1], 0.35); p.bgBot = mix(bg, [0.08, 0.08, 0.09, 1], 0.45); }
    else { p.accent = [0.22, 0.30, 0.86, 1]; p.text = [0.16, 0.17, 0.22, 1]; p.bgTop = mix(bg, [1, 1, 1, 1], 0.55); p.bgBot = mix(bg, [0.80, 0.82, 0.88, 1], 0.35); }
    var d = p.dark;
    p.v = { ok: d ? [0.40, 0.88, 0.55, 1] : [0.10, 0.55, 0.28, 1], warn: [1.0, 0.70, 0.25, 1], bad: [1.0, 0.36, 0.33, 1] };
    p.panel = [p.text[0], p.text[1], p.text[2], d ? 0.045 : 0.06];
    p.grid = [p.text[0], p.text[1], p.text[2], d ? 0.08 : 0.12];
    p.gridMajor = [p.text[0], p.text[1], p.text[2], d ? 0.18 : 0.24];
    p.label = [p.text[0], p.text[1], p.text[2], 0.58];
    p.v.na = mix(p.text, bg, 0.45);                    // advice withheld: neutral, not a pass
    p.v.part = p.v.na;                                 // some checks not judged: not an all-clear
    p.corner = readColor("live_surface_bg") || (pal && pal.corner) || p.bgBot;
    return p;
}
// member colour: Live track colour if known, legible on the theme
function colorOf(m, i) {
    var c = m && m.color && m.color.length >= 3 ? [m.color[0], m.color[1], m.color[2], 1] : FALLBACK[(((i | 0) % FALLBACK.length) + FALLBACK.length) % FALLBACK.length].concat([1]);
    var l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    if (pal.dark && l < 0.35) c = mix(c, [1, 1, 1, 1], 0.35);
    if (!pal.dark && l > 0.6) c = mix(c, [0, 0, 0, 1], 0.35);
    return c;
}

// ------------------------------------------------------------ helpers
function rgba(c, a) { mgraphics.set_source_rgba(c[0], c[1], c[2], a === undefined ? c[3] : a); }
function text(s, x, y) { mgraphics.move_to(x, y); mgraphics.show_text(s); }
function textW(s) { return mgraphics.text_measure(s)[0]; }
function font(bold, size) { mgraphics.select_font_face(bold ? FONT_BOLD : FONT); mgraphics.set_font_size(size); }
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function hline(x0, x1, y) { mgraphics.move_to(x0, y); mgraphics.line_to(x1, y); mgraphics.stroke(); }
function vline(x, y0, y1) { mgraphics.move_to(x, y0); mgraphics.line_to(x, y1); mgraphics.stroke(); }
function fmtDb(d) { return d === null || d === undefined ? "\u2014" : (d >= 0 ? "+" : "\u2212") + Math.abs(d).toFixed(1) + " dB"; }
function fmtC(c) { return (c >= 0 ? "+" : "\u2212") + Math.abs(Math.round(c)) + "c"; }
function vlabel(v) { return v === "ok" ? "OK" : (v === "warn" ? "CHECK" : (v === "na" ? "N/A" : (v === "part" ? "PARTIAL" : "FIX"))); }
// phase advice withheld (notes apart or changing, no settled note, too little shared energy...): neutral
function phaseV(ph) { return ph.withheld ? "na" : ph.verdict; }
// wave r: advice and a verdict colour only for layers of one sound (the core's LAYER_R rule); neutral otherwise
function isLayer(W) { return !!W && (W.layer !== undefined ? W.layer : Math.abs(W.r) >= 0.5); }
function waveV(W) { return isLayer(W) ? W.verdict : "na"; }
// tuning: the verdict only when What to fix judged it (same rule everywhere); otherwise neutral
function tuneJudged() { var c = A && A.coverage ? A.coverage.checks.filter(function (x) { return x.kind === "tuning"; })[0] : null; return !c || c.judged; }
function tuneV(P) { return P && P.tuning ? (tuneJudged() ? P.tuning.verdict : "na") : null; }
function clip(s, w) { if (textW(s) <= w) return s; while (s.length > 1 && textW(s + "\u2026") > w) s = s.slice(0, -1); return s + "\u2026"; }
// word-wrap to at most maxLines lines of width w (the last one clipped)
function wrapLines(s, w, maxLines) {
    var words = String(s).split(" "), lines = [], cur = "";
    for (var i = 0; i < words.length; i++) {
        var t = cur ? cur + " " + words[i] : words[i];
        if (!cur || textW(t) <= w) cur = t;
        else { lines.push(cur); cur = words[i]; if (lines.length === maxLines - 1) { cur = words.slice(i).join(" "); break; } }
    }
    if (cur) lines.push(lines.length === maxLines - 1 ? clip(cur, w) : cur);
    return lines;
}
function textLines(s, x, y, w, maxLines, lh) { var ls = wrapLines(s, w, maxLines); for (var i = 0; i < ls.length; i++) text(ls[i], x, y + i * lh); return ls.length; }
// first candidate that fits, else the last one clipped
function fitFirst(cands, w) { for (var i = 0; i < cands.length; i++) if (textW(cands[i]) <= w) return cands[i]; return clip(cands[cands.length - 1], w); }
// Card tabs (not stored with the Set): Waveforms WAVE | PITCH, Clash SPECTRA | TIME-FREQ.
var view = { waves: "wave", clash: "spectra", pair: "fix" };
function tab(key, v) { if (view[key] !== undefined) { view[key] = String(v); wake(); } }   // message: tab waves pitch
function tabs(r0, key, list, rightPad) {
    font(true, 8.5);
    var x = r0.x + r0.w - rightPad, i;
    for (i = list.length - 1; i >= 0; i--) {
        var lb = list[i][1], w = textW(lb), on = view[key] === list[i][0];
        x -= w + 10;
        rgba(on ? pal.accent : pal.label, on ? 1 : 0.85); text(lb, x + 5, r0.y + 15);
        if (on) { mgraphics.rectangle(x + 5, r0.y + 18, w, 1.5); mgraphics.fill(); }
        (function (v) { hit(x, r0.y + 2, w + 10, 18, function () { view[key] = v; }); })(list[i][0]);
        if (i) { rgba(pal.grid); vline(Math.round(x) + 0.5, r0.y + 6, r0.y + 17); }
    }
}
function hit(x, y, w, h, fn) { hits.push({ x: x, y: y, w: w, h: h, fn: fn }); }
// hover tips: one line of explanation for a label (drawn last, above everything)
var tips = [], hoverAt = null;
var TIP = {
    env: "envelope r: do two tracks' loudness over the beat move together? \u22121 take turns, +1 together",
    wave: "wave r: cross-correlation of the two tracks' averaged waveforms, at the best lag (layers, polarity, delay)",
    mono: "S/M: side vs mid energy below 120 Hz; under \u221220 dB counts as mono",
    stereo: "stereo corr (the meter on each Spektra): L vs R waveform correlation, \u22121 to +1",
    pitch: "Pitch is the settled tail of each track's pitch curve (Waveforms card \u203a PITCH): the last stretch of at least 2 cycles within \u00b18 c. A kick that never settles reads \"still falling\".",
    attack: "Attack: 10 % to 90 % of the rise into the track's loudest hit (0.4 ms steps). Click: 2\u20138 kHz energy in the first 10 ms of that hit vs the whole band there; under \u221240 dB = none.",
    fullRange: "The Groups' spectra come from a beat-long averaged waveform of 4096 points, so they stop just under its Nyquist frequency (about 4.9 kHz at 145 BPM). The click (2\u20138 kHz) is measured from the full-rate audio: Pair card \u203a Attack / click.",
    tf: "Constant-Q time\u2013frequency picture of each track's averaged Low-band beat (4 cycles per band, so a low note is smeared over ~90 ms and ~4 semitones). Lines: the measured pitch curves."
};
function tip(x, y, w, h, s) { if (s) tips.push({ x: x, y: y, w: w, h: h, s: s }); }
function onidle(x, y) { if (!hoverAt || hoverAt.x !== x || hoverAt.y !== y) { var had = tipAt(hoverAt), now = tipAt({ x: x, y: y }); hoverAt = { x: x, y: y }; if (had || now) wake(); } }
function onidleout() { if (hoverAt) { var had = tipAt(hoverAt); hoverAt = null; if (had) wake(); } }
function tipAt(p) { if (!p) return null; for (var i = tips.length - 1; i >= 0; i--) { var t = tips[i]; if (p.x >= t.x && p.x <= t.x + t.w && p.y >= t.y && p.y <= t.y + t.h) return t; } return null; }
function drawTip(W, H) {
    if (!hoverAt) return;
    for (var i = tips.length - 1; i >= 0; i--) {
        var t = tips[i];
        if (hoverAt.x < t.x || hoverAt.x > t.x + t.w || hoverAt.y < t.y || hoverAt.y > t.y + t.h) continue;
        font(false, 10); var lines = [], w = 0, j, maxW = Math.min(420, W - 30);
        String(t.s).split("\n").forEach(function (para) {               // word-wrap to maxW
            var line = "";
            para.split(" ").forEach(function (word) { var tr = line ? line + " " + word : word; if (line && textW(tr) > maxW) { lines.push(line); line = word; } else line = tr; });
            lines.push(line);
        });
        for (j = 0; j < lines.length; j++) w = Math.max(w, textW(lines[j]));
        w = Math.min(w + 14, W - 8); var h = lines.length * 14 + 8;
        var x = clamp(hoverAt.x + 12, 4, W - w - 4), y = clamp(hoverAt.y + 14, 4, H - h - 4);
        rgba(pal.bgBot, 0.96); mgraphics.rectangle_rounded(x, y, w, h, 6, 6); mgraphics.fill();
        rgba(pal.accent, 0.7); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 0.5, y + 0.5, w - 1, h - 1, 6, 6); mgraphics.stroke();
        rgba(pal.text); for (j = 0; j < lines.length; j++) text(clip(lines[j], w - 14), x + 7, y + 16 + j * 14);
        return;
    }
}
function backing(x, y, w, h) { rgba(pal.bgBot, 0.8); mgraphics.rectangle_rounded(x, y, w, h, 4, 4); mgraphics.fill(); }
function chip(x, y, s, v, size, alignRight) {
    font(true, size);
    var w = textW(s) + size * 1.1, h = size + 6;
    if (alignRight) x -= w;
    rgba(pal.v[v], 0.18); mgraphics.rectangle_rounded(x, y, w, h, 5, 5); mgraphics.fill();
    rgba(pal.v[v], 1); text(s, x + size * 0.55, y + h - 4);
    return w;
}
function panel(r, title, v) {
    rgba(pal.panel); mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 8, 8); mgraphics.fill();
    font(true, 10); rgba(pal.label); text(title, r.x + 9, r.y + 15);
    if (v) chip(r.x + r.w - 8, r.y + 4, vlabel(v), v, 8.5, true);
    return { x: r.x + 9, y: r.y + 24, w: r.w - 18, h: r.h - 32 };
}

// ------------------------------------------------------------ data
function idByName(name) { if (!src || !name) return null; for (var i = 0; i < src.members.length; i++) if (src.members[i].name === name) return src.members[i].id; return null; }
function member(id) { for (var i = 0; i < A.members.length; i++) if (A.members[i].id === id) return A.members[i]; return null; }
function memberIndex(id) { for (var i = 0; i < A.members.length; i++) if (A.members[i].id === id) return i; return -1; }
// Pair selection: the shared registry entry, else the last one this view saw (the entry can be lost
// with the registry), else this window's saved choice. A missing entry is written back (healed).
var selSeen = null;
function currentSel() {
    var s = (src && src.sel) || selSeen || selLocal || {};
    return { lead: s.lead || null, compare: s.compare || null, band: BANDS.indexOf(s.band) >= 0 ? s.band : "sub" };
}
// Analysis scheduling: re-run immediately when the selection changes, otherwise only when the
// members' data changed (glue sig), at most once per ANALYSE_MS and never more than ~10% of the
// time (interval >= 10 x the last analysis' duration): analyse() runs on Max's main thread, which
// the publishers' heartbeats share. If members briefly vanish (busy thread, failed read), keep
// drawing the last analysis for HOLD_MS instead of blanking.
var ANALYSE_MS = 1000, HOLD_MS = 6000, aOpts = "", aGroup = null, heldT = 0, warned = 0, aEvery = ANALYSE_MS;
var STALE_ON_MS = 4000, STALE_OFF_MS = 2000, staleIds = {}, MATRIX_EMA = 0.5;
function refresh(now) {
    src = typeof groupSource === "function" ? groupSource() : null;
    var g = src ? src.group : null;
    refreshedT = now;
    if (g !== aGroup) { if (A && aGroup !== null) logFallback(now, "group changed to " + (g || "\u2013")); A = null; aSerial++; aKey = ""; aOpts = ""; aGroup = g; staleIds = {}; selSeen = null; }
    if (!src || !src.members.length) {
        if (A && now - heldT >= HOLD_MS) {
            var ro = (src && src.roster) || [];
            logFallback(now, ro.length ? ro.length + " listed, none with analysed data" : "no Spektra listed in the registry");
            A = null; aSerial++;
        }
        return;
    }
    heldT = now;
    updateStale();
    if (src.sel) selSeen = src.sel;
    else if ((selSeen || selLocal) && src.setSel && (dirty || selSeen)) src.setSel(selSeen || selLocal);
    dirty = false;
    var s = currentSel(), compact = mgraphics.size[1] < 320;
    var opts = { lead: idByName(s.lead), compare: idByName(s.compare), band: s.band, key: src.key, lite: compact };
    if (compact && src.self) {                        // device strip: always about this track
        if (opts.lead === src.self) { if (!opts.compare || opts.compare === src.self) opts.compare = null; }
        else { opts.compare = src.self; if (!opts.lead) opts.lead = null; }
    }
    var o = JSON.stringify(opts), k = o + "|" + (src.sig !== undefined ? src.sig : Math.floor(now / ANALYSE_MS));   // no sig (mockup): once a second
    if (!A || o !== aOpts || (k !== aKey && now - aTime >= aEvery)) {
        var prev = A && A.band === opts.band ? A : null, was = null;
        if (prev) { was = {}; prev.members.forEach(function (R) { was[R.id] = R.active; }); }
        opts.wasActive = was;
        var t0 = Date.now();
        A = SpektraGroup.analyse(src.members, opts);
        aEvery = Math.max(ANALYSE_MS, 10 * (Date.now() - t0));
        if (prev && o === aOpts) smoothMatrix(prev, A);
        syncPairR(A);
        aTime = now; aKey = k; aOpts = o; aSerial++;
    }
}
// Matrix cells: EMA across consecutive analyses of the same tracks, so loops of different lengths
// phasing against each other don't make the numbers jump (a real change still shows within ~2 s).
function smoothMatrix(prev, cur) {
    if (!prev.matrix || !cur.matrix || prev.members.length !== cur.members.length) return;
    for (var i = 0; i < cur.members.length; i++) if (prev.members[i].id !== cur.members[i].id) return;
    for (i = 0; i < cur.matrix.length; i++) for (var j = 0; j < cur.matrix[i].length; j++) {
        var a = prev.matrix[i][j], b = cur.matrix[i][j];
        if (!a || !b) continue;
        b.r = a.r + (b.r - a.r) * MATRIX_EMA; b.coOcc = a.coOcc + (b.coOcc - a.coOcc) * MATRIX_EMA; b.conflict = a.conflict + (b.conflict - a.conflict) * MATRIX_EMA;
    }
}
// The Pair card shows the same (smoothed) envelope r as the matrix cell of its pair.
function syncPairR(cur) {
    if (!cur.pair || cur.pair.silent || !cur.matrix || !cur.matrix.length) return;
    var i = memberIndexIn(cur, cur.lead), j = memberIndexIn(cur, cur.compare), c = i >= 0 && j >= 0 && cur.matrix[i] ? cur.matrix[i][j] : null;
    if (c) { cur.pair.envR = c.r; cur.pair.relation = c.r < -0.3 ? "take turns" : (c.r > 0.3 ? "move together" : "independent"); }
}
function memberIndexIn(a, id) { for (var i = 0; i < a.members.length; i++) if (a.members[i].id === id) return i; return -1; }
// "not updating" with hysteresis: on after STALE_ON_MS without a heartbeat, off again under STALE_OFF_MS
function updateStale() {
    var seen = {};
    src.members.forEach(function (m) {
        var age = m.age === undefined ? (m.stale ? STALE_ON_MS + 1 : 0) : m.age;
        seen[m.id] = 1;
        if (age > STALE_ON_MS) staleIds[m.id] = 1; else if (age < STALE_OFF_MS) delete staleIds[m.id];
    });
    for (var id in staleIds) if (!seen[id]) delete staleIds[id];
}
function logFallback(now, why) { if (typeof glueLog === "function") glueLog(now, "showing the waiting screen: " + why); }
function allStopped() { var r = (src && src.roster) || []; if (!r.length) return false; for (var i = 0; i < r.length; i++) if (r[i].state !== "stopped") return false; return true; }
function staleCount() { var n = 0; for (var id in staleIds) n++; return n; }
// Tracks in the group that are really waiting: not in the analysis shown and never analysed a beat.
// Tracks with data (playing or stopped) join at the next analysis and are not "waiting".
function waitingCount() {
    if (!src || !src.roster || !A) return 0;
    var inA = {}, n = 0;
    A.members.forEach(function (R) { inA[R.id] = 1; });
    src.roster.forEach(function (e) { if (!inA[e.id] && !(e.beats > 0)) n++; });   // never analysed a beat
    return n;
}

// ------------------------------------------------------------ paint
// Each card is drawn on its own: an exception drops only that card for this frame (posted at
// most every 5 s), never leaves a cleared or half-drawn view.
var paintOk = true;
function guard(fn, a, b) {
    try { fn(a, b); }
    catch (e) {
        paintOk = false;
        try { mgraphics.new_path(); } catch (e2) { }
        var now = Date.now();
        if (now - warned > 5000) { warned = now; try { post("Spektra Groups draw error (" + (fn.name || "card") + "): " + e + "\n"); } catch (e3) { } }
    }
}
function paint() {
    var now = Date.now();
    paintOk = true;
    if (big && winShown() === false) winTrusted = false;
    if (!pal) pal = computePalette();
    hits = []; tips = [];
    if (now - refreshedT > 250) guard(refresh, now);
    var sz = mgraphics.size, W = sz[0], H = sz[1];
    guard(drawBackground, W, H);
    if (!A || !A.members.length) guard(drawWaiting, W, H);
    else if (W >= 600 && H >= 320) guard(drawBig, W, H);
    else guard(drawCompact, W, H);
    guard(drawTip, W, H);
    shownSig = viewSig();
    gate.painted(now, Date.now() - now, !paintOk);
}
// opaque over the whole rectangle (corners too): nothing under the view can show through
function drawBackground(W, H) {
    rgba(pal.corner); mgraphics.rectangle(0, 0, W, H); mgraphics.fill();
    var g = mgraphics.pattern_create_linear(0, 0, 0, H);
    g.add_color_stop_rgba(0, pal.bgTop[0], pal.bgTop[1], pal.bgTop[2], 1);
    g.add_color_stop_rgba(1, pal.bgBot[0], pal.bgBot[1], pal.bgBot[2], 1);
    mgraphics.set_source(g); mgraphics.rectangle_rounded(0, 0, W, H, 6, 6); mgraphics.fill();
}

// Shown until at least one track in the group has analysed a beat: who is in the group,
// what each one is waiting for, and the three setup steps.
var STATE_TEXT = { live: "listening\u2026 (needs one beat)", stopped: "waiting for Play", silent: "no audio (track or device off?)" };
function drawWaiting(W, H) {
    var on = src && src.group && src.group !== "Off", roster = (src && src.roster) || [], big = W >= 600 && H >= 320;
    var fs = big ? 12 : 8.5, lh = big ? 20 : 12, x = big ? 16 : 8, y = big ? 28 : 13, i;
    font(true, big ? 14 : 9.5); rgba(pal.accent);
    text(on ? "Group " + src.group + (roster.length ? ": " + roster.length + (roster.length === 1 ? " track" : " tracks") + " found, not analysing yet"
                                                    : ": no tracks yet") : "This device is not in a group", x, y);
    y += lh + (big ? 6 : 2);
    var shown = big ? 8 : 2;
    for (i = 0; i < Math.min(roster.length, shown); i++) {
        var m = roster[i], st = m.state && STATE_TEXT[m.state] ? m.state : "stopped";
        rgba(colorOf(m, i)); mgraphics.arc(x + 4, y - fs * 0.35, big ? 4 : 3, 0, Math.PI * 2); mgraphics.fill();
        font(true, fs); rgba(pal.text); text(clip(m.name, big ? 260 : 110), x + 12, y);
        font(false, fs); rgba(st === "live" ? pal.v.ok : pal.v.warn); text(STATE_TEXT[st], x + (big ? 280 : 122), y);
        y += lh;
    }
    if (roster.length > shown) { font(false, fs); rgba(pal.label); text("+" + (roster.length - shown) + " more", x + 12, y); y += lh; }
    var g = on ? src.group : "A\u2013D";
    var steps = big ? [
        "1.  Put a Spektra on every track you want to compare (e.g. Kick, Bass). Groups A\u2013D are Spektra's own labels:",
        "     a Spektra on a Live group track only hears the summed bus, it does not add the tracks inside the group.",
        "2.  Set the same Group (" + g + ") on each of those Spektras. The track names and colours come from Live.",
        "3.  Press Play in Live. Analysis starts after one beat and fills in over a few bars; it holds when you stop."
    ] : (on ? [
        "1 Spektra per track \u00b7 same Group " + g + " \u00b7 press Play",
        "A Live group track only hears its summed bus"
    ] : [
        "Set Group A\u2013D on this Spektra, the same on",
        "the other tracks' Spektras, then press Play"
    ]);
    y = Math.max(y + (big ? 10 : 2), big ? 0 : H - 2 * lh - 4);
    font(false, fs); rgba(pal.label);
    for (i = 0; i < steps.length; i++) { text(clip(steps[i], W - 2 * x), x, y); y += lh; }
}

function drawBig(W, H) {
    var pad = 8, head = 56;
    guard(drawHeader, W);
    var y0 = head + 2, avail = H - y0 - pad;
    var hs = Math.max(90, Math.round(avail * 0.2)), ht = avail - hs - pad;
    var wl = Math.round((W - 3 * pad) * 0.6), wr = W - 3 * pad - wl, xr = pad * 2 + wl;
    var hg = Math.round(ht * 0.48), hc = Math.round(ht * 0.27);
    guard(drawGroove, { x: pad, y: y0, w: wl, h: hg }, true);
    guard(drawClash, { x: pad, y: y0 + hg + pad, w: wl, h: hc - pad });
    guard(drawWaves, { x: pad, y: y0 + hg + hc + pad, w: wl, h: ht - hg - hc - pad });
    var h1 = Math.round(ht * 0.38), h2 = Math.round(ht * 0.31);
    guard(drawPair, { x: xr, y: y0, w: wr, h: h1 });
    guard(drawMatrix, { x: xr, y: y0 + h1 + pad, w: wr, h: h2 });
    guard(drawMono, { x: xr, y: y0 + h1 + h2 + 2 * pad, w: wr, h: ht - h1 - h2 - 2 * pad });
    guard(drawSections, { x: pad, y: y0 + ht + pad, w: W - 2 * pad, h: hs });
}

function drawHeader(W) {
    font(true, 13); rgba(pal.accent); text("SPEKTRA GROUPS", 10, 20);
    var x = 10 + textW("SPEKTRA GROUPS") + 10;
    font(true, 11); rgba(pal.text); text(src.group || "", x, 20); x += textW(src.group || "") + 14;
    font(false, 11); rgba(pal.label);
    var bars = A.bars.length ? A.bars[A.bars.length - 1].bar + 1 : 0;
    var pending = waitingCount(), stale = staleCount();
    text((60000 / A.beatMs).toFixed(1) + " BPM  \u00b7  Key " + (A.key >= 0 ? KEY_NAMES[A.key] : "\u2014") + "  \u00b7  16th " +
        (A.beatMs / 4).toFixed(0) + " ms  \u00b7  " + A.members.length + (A.members.length === 1 ? " track (add another to compare)" : " tracks") +
        (pending > 0 ? "  \u00b7  " + pending + " waiting" : "") + (stale > 0 ? "  \u00b7  " + stale + " not updating" : "") + "  \u00b7  song bar " + bars + (allStopped() ? "  \u00b7  stopped: holding the last analysis" : ""), x, 20);
    // verdict chips
    var P = A.pair, cx = W - 10, items = [];
    if (A.mono) items.push(["MONO " + (A.mono.name ? clipName(A.mono.name, 10).toUpperCase() : "OK"), A.mono.verdict]);
    if (P && isLayer(P.wave)) items.push(["WAVE r " + P.wave.r.toFixed(2), P.wave.verdict]);
    if (P && P.phase) items.push(["PHASE " + (P.phase.deg === null ? "n/a" : Math.round(Math.abs(P.phase.deg)) + "\u00b0"), phaseV(P.phase)]);
    if (P && P.tuning) items.push([tuneJudged() ? "TUNE" : "TUNE n/a", tuneV(P)]);
    if (P && P.handover) items.push(["OVERLAP " + P.handover.overlapMs.toFixed(0) + " ms", P.handover.verdict]);
    for (var i = 0; i < items.length; i++) cx -= chip(cx, 7, items[i][0], items[i][1], 9, true) + 6;
    // selectors
    var y = 30, s = currentSel(), names = A.members.map(function (m) { return m.name; });
    var lead = member(A.lead), cmp = member(A.compare);
    x = 10;
    x += pill(x, y, "LEAD", lead ? lead.name : "\u2014", colorOf(lead, memberIndex(A.lead)), function (dir) { cycle("lead", dir, names, s); }) + 8;
    x += pill(x, y, "COMPARE", cmp ? cmp.name : "\u2014", colorOf(cmp, memberIndex(A.compare)), function (dir) { cycle("compare", dir, names, s); }) + 8;
    // swap
    font(true, 10); var sw = textW("\u21c4 swap") + 12;
    rgba(pal.text, 0.08); mgraphics.rectangle_rounded(x, y, sw, 20, 5, 5); mgraphics.fill();
    rgba(pal.text, 0.8); text("\u21c4 swap", x + 6, y + 14);
    hit(x, y, sw, 20, function () { choose({ lead: cmp ? cmp.name : null, compare: lead ? lead.name : null, band: A.band }); });
    x += sw + 14;
    font(true, 9); rgba(pal.label); text("BAND", x, y + 14); x += textW("BAND") + 6;
    for (var b = 0; b < BANDS.length; b++) {
        (function (band) {
            font(true, 10);
            var w = textW(BAND_SHORT[band]) + 14, on = A.band === band;
            rgba(on ? pal.accent : pal.text, on ? 0.9 : 0.08); mgraphics.rectangle_rounded(x, y, w, 20, 5, 5); mgraphics.fill();
            rgba(on ? pal.bgBot : pal.text, on ? 1 : 0.8); text(BAND_SHORT[band], x + 7, y + 14);
            hit(x, y, w, 20, function () { var t = currentSel(); choose({ lead: t.lead || nameOf(A.lead), compare: t.compare || nameOf(A.compare), band: band }); });
            x += w + 4;
        })(BANDS[b]);
    }
    font(false, 9); rgba(pal.label);
    text("click a name to step through tracks (shift = back) \u00b7 click a matrix cell to pick any pair", x + 10, y + 14);
}
function nameOf(id) { var m = member(id); return m ? m.name : null; }
function clipName(s, n) { return s.length > n ? s.slice(0, n - 1) + "\u2026" : s; }
function cycle(which, dir, names, s) {
    var cur = which === "lead" ? nameOf(A.lead) : nameOf(A.compare), other = which === "lead" ? nameOf(A.compare) : nameOf(A.lead);
    var i = names.indexOf(cur);
    for (var k = 0; k < names.length; k++) { i = (i + dir + names.length) % names.length; if (names[i] !== other) break; }
    var sel = { lead: nameOf(A.lead), compare: nameOf(A.compare), band: A.band };
    sel[which] = names[i];
    choose(sel);
}
function pill(x, y, label, name, col, onStep) {
    font(true, 9); var lw = textW(label) + 6;
    font(true, 11); var nw = Math.min(150, textW(name)) + 30, w = lw + nw + 10;
    rgba(pal.text, 0.08); mgraphics.rectangle_rounded(x, y, w, 20, 5, 5); mgraphics.fill();
    font(true, 9); rgba(pal.label); text(label, x + 7, y + 14);
    rgba(col); mgraphics.arc(x + lw + 12, y + 10, 4, 0, Math.PI * 2); mgraphics.fill();
    font(true, 11); rgba(pal.text); text(clip(name, 150), x + lw + 20, y + 14.5);
    hit(x, y, w, 20, function (shift) { onStep(shift ? -1 : 1); });
    return w;
}

// ---- Groove Lens: one beat; lead + compare overlaid, every other member as a lane
function laneFill(env, mx, r, col, alphaFill) {
    var S = env.length, range = 36;
    var y = function (d) { return r.y + r.h * clamp((mx - d) / range, 0, 1); };
    mgraphics.move_to(r.x, r.y + r.h);
    for (var s = 0; s < S; s++) { var yy = y(env[s]); mgraphics.line_to(r.x + r.w * s / S, yy); mgraphics.line_to(r.x + r.w * (s + 1) / S, yy); }
    mgraphics.line_to(r.x + r.w, r.y + r.h); mgraphics.close_path();
    rgba(col, alphaFill); mgraphics.fill();
    for (s = 0; s < S; s++) {
        var ya = y(env[s]);
        if (s === 0) mgraphics.move_to(r.x, ya); else mgraphics.line_to(r.x + r.w * s / S, ya);
        mgraphics.line_to(r.x + r.w * (s + 1) / S, ya);
    }
    rgba(col, 0.95); mgraphics.set_line_width(1.3); mgraphics.stroke(); mgraphics.set_line_width(1);
}
function drawGroove(r0, big) {
    var P = A.pair, r = big ? panel(r0, "GROOVE LENS \u00b7 ONE BEAT \u00b7 " + SpektraGroup.BAND_LABEL[A.band].toUpperCase(), P && P.handover ? P.handover.verdict : null) : r0;
    var la = member(A.lead), cm = member(A.compare);
    var others = big ? A.members.filter(function (m) { return m.id !== A.lead && m.id !== A.compare; }) : [];
    var lowH = Math.round(r.h * (big ? (others.length ? 0.5 : 0.92) : 1)), gap = 4, axis = big ? 12 : 0;
    var each = others.length ? (r.h - lowH - axis - gap * others.length) / others.length : 0;
    mgraphics.set_line_width(1);
    for (var q = 0; q <= 16; q++) { var x = Math.round(r.x + r.w * q / 16) + 0.5; rgba(q % 4 === 0 ? pal.gridMajor : pal.grid); vline(x, r.y, r.y + r.h - axis); }
    var low = { x: r.x, y: r.y, w: r.w, h: lowH };
    var mx = Math.max(la && la.active ? la.max : -99, cm && cm.active ? cm.max : -99);
    var cLead = colorOf(la, memberIndex(A.lead)), cCmp = colorOf(cm, memberIndex(A.compare));
    if (cm && cm.active) laneFill(cm.env, mx, low, cCmp, 0.30);
    if (la && la.active) laneFill(la.env, mx, low, cLead, 0.30);
    font(true, big ? 9.5 : 8);
    var n1 = la ? clip(la.name, 90) : "", n2 = cm ? clip(cm.name, 90) : "", w1 = textW(n1) + 8, w2 = textW(n2) + 8;
    backing(low.x + 2, low.y + 2, w1 + w2 + 6, big ? 13 : 11);
    rgba(cLead); text(n1, low.x + 5, low.y + 11);
    rgba(cCmp); text(n2, low.x + 5 + w1, low.y + 11);
    // handover markers (relative to the lead's peak)
    if (P && P.handover && P.onsetMs !== null) {
        var ms = A.beatMs, xp = function (t) { return r.x + r.w * (((P.peakMs + t) % ms) / ms); };
        var xt = xp(P.tailMs), xo = xp(P.onsetMs), v = P.handover.verdict;
        if (P.handover.overlapMs > 0.5 && xt > xo) { rgba(pal.v.bad, 0.22); mgraphics.rectangle(xo, low.y, xt - xo, low.h); mgraphics.fill(); }
        mgraphics.set_dash([3, 3]);
        rgba(cLead, 0.9); vline(Math.round(xt) + 0.5, low.y, low.y + low.h);
        rgba(cCmp, 0.9); vline(Math.round(xo) + 0.5, low.y, low.y + low.h);
        mgraphics.set_dash([]);
        font(true, big ? 10 : 8);
        var s = P.handover.overlapMs > 0.5 ? "overlap " + P.handover.overlapMs.toFixed(0) + " ms" : "clean handover";
        var s2 = (la ? la.name : "") + " tail \u221224 dB at +" + P.tailMs.toFixed(0) + " ms \u00b7 " + (cm ? cm.name : "") + " in at +" + P.onsetMs.toFixed(0) + " ms";
        var tw = textW(s), ly = low.y + low.h * 0.42;
        if (big) { font(false, 9); tw = Math.max(tw, textW(s2)); font(true, 10); }
        var lx = clamp(Math.max(xt, xo) + 6, r.x, r.x + r.w - tw - 4);
        backing(lx - 4, ly - 12, tw + 8, big ? 30 : 16);
        rgba(pal.v[v]); text(s, lx, ly);
        if (big) { font(false, 9); rgba(pal.label); text(s2, lx, ly + 13); }
    }
    // every transition in the beat: a marker on the lane, colour = verdict, hover for details
    if (big && P && P.transitions) P.transitions.list.forEach(function (T) {
        var tx = r.x + r.w * T.slot / SpektraGroup.SLOTS;
        rgba(pal.v[T.verdict], 0.95);
        mgraphics.move_to(tx - 4, low.y + low.h - 1); mgraphics.line_to(tx + 4, low.y + low.h - 1); mgraphics.line_to(tx, low.y + low.h - 8); mgraphics.close_path(); mgraphics.fill();
        tip(tx - 6, low.y + low.h - 12, 12, 14, trText(T) + (T === P.transitions.worst ? "  (worst in the beat)" : ""));
    });
    var y = r.y + lowH + gap;
    for (var i = 0; i < others.length; i++) {
        var R = others[i], lr = { x: r.x, y: y, w: r.w, h: each }, col = colorOf(R, memberIndex(R.id));
        rgba(pal.grid); mgraphics.rectangle(lr.x, lr.y, lr.w, lr.h); mgraphics.fill();
        if (R.active) laneFill(R.env, R.max, lr, col, 0.28);
        font(true, 9); var nm = clip(R.name, 120); backing(lr.x + 2, lr.y + 2, textW(nm) + 6, 12); rgba(col); text(nm, lr.x + 5, lr.y + 11);
        if (each >= 14) {
            var m = !R.active ? "silent in this band" : (R.sustained ? "dips " + R.duckDb.toFixed(1) + " dB under " + (la ? la.name : "lead") + " \u00b7 " + Math.round(R.recovery * 100) + "% back a 16th later" : "percussive");
            font(false, 9); backing(lr.x + lr.w - textW(m) - 9, lr.y + 2, textW(m) + 8, 13);
            rgba(R.active && R.sustained ? pal.v[R.duckVerdict] : pal.label); text(m, lr.x + lr.w - textW(m) - 5, lr.y + 11);
        }
        y += each + gap;
    }
    if (big) { font(false, 8.5); rgba(pal.label); for (q = 0; q < 4; q++) text(Math.round(A.beatMs * q / 4) + " ms", r.x + r.w * q / 4 + 2, r.y + r.h - 1); }
}

// ---- clash
function drawClash(r0) {
    var P = A.pair, c = P && P.clash;
    if (view.clash === "tf") { var rt = panel(r0, "TIME\u2013FREQUENCY \u00b7 LOW \u00b7 ONE BEAT FROM THE LEAD'S HIT", null); tabs(r0, "clash", [["spectra", "SPECTRA"], ["tf", "TIME-FREQ"]], 12); drawTF(rt); return; }
    var r = panel(r0, "CLASH \u00b7 SPECTRA WHILE EACH SOUNDS", c ? c.verdict : null);
    tabs(r0, "clash", [["spectra", "SPECTRA"], ["tf", "TIME-FREQ"]], c ? 62 : 12);
    if (!c) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing", r.x, r.y + 16); return; }
    var f0 = c.range[0], f1 = c.range[1];
    var fx = function (f) { return r.x + r.w * Math.log(f / f0) / Math.log(f1 / f0); };
    var top = -99, k;
    for (k = Math.ceil(f0 / c.hz); k < f1 / c.hz && k < c.a.length; k++) top = Math.max(top, c.a[k], c.b[k]);
    top += 3;
    var fy = function (d) { return r.y + (r.h - 12) * clamp((top - d) / 48, 0, 1); };
    var gf = [20, 30, 50, 100, 200, 300, 500, 1000, 2000, 4000, 5000].filter(function (f) { return f >= f0 && f <= f1; });
    font(false, 8.5);
    for (var i = 0; i < gf.length; i++) {
        var x = Math.round(fx(gf[i])) + 0.5;
        rgba(gf[i] === 100 || gf[i] === 1000 ? pal.gridMajor : pal.grid); vline(x, r.y, r.y + r.h - 12);
        var lb = gf[i] >= 1000 ? gf[i] / 1000 + "k" : String(gf[i]);
        rgba(pal.label); text(lb, x - textW(lb) / 2, r.y + r.h);
    }
    var curve = function (arr, col, fillA) {
        var k0 = Math.ceil(f0 / c.hz), k1 = Math.min(arr.length - 1, Math.floor(f1 / c.hz)), step = Math.max(1, Math.floor((k1 - k0) / 400));
        mgraphics.move_to(fx(k0 * c.hz), r.y + r.h - 12);
        for (var b = k0; b <= k1; b += step) mgraphics.line_to(fx(b * c.hz), fy(arr[b]));
        mgraphics.line_to(fx(k1 * c.hz), r.y + r.h - 12); mgraphics.close_path();
        rgba(col, fillA); mgraphics.fill();
        for (b = k0; b <= k1; b += step) { if (b === k0) mgraphics.move_to(fx(b * c.hz), fy(arr[b])); else mgraphics.line_to(fx(b * c.hz), fy(arr[b])); }
        rgba(col, 0.95); mgraphics.set_line_width(1.4); mgraphics.stroke(); mgraphics.set_line_width(1);
    };
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    curve(c.a, cl, 0.14); curve(c.b, cc, 0.14);
    if (c.gated) curve(c.gated, pal.v.bad, 0.22);
    font(true, 10);
    if (c.notchDb > 0) {
        var nx = Math.round(fx(c.notchHz)) + 0.5;
        rgba(pal.v.bad, 0.9); mgraphics.set_dash([2, 2]); vline(nx, r.y, r.y + r.h - 12); mgraphics.set_dash([]);
        var s1 = (cm ? cm.name : "Compare") + " EQ: \u2212" + c.notchDb.toFixed(1) + " dB @ " + c.notchHz.toFixed(0) + " Hz, Q " + c.notchQ.toFixed(1);
        var s2 = P.handover && P.handover.overlapMs > 1 ? "or shorten " + (la ? la.name : "the lead") + "'s tail by " + P.handover.overlapMs.toFixed(0) + " ms" : "or duck it while " + (la ? la.name : "the lead") + " plays";
        font(false, 9); var w2 = textW(s2); font(true, 10);
        var tx = clamp(nx + 6, r.x, r.x + r.w - Math.max(textW(s1), w2) - 6);
        backing(tx - 4, r.y, Math.max(textW(s1), w2) + 8, 30);
        rgba(pal.text); text(s1, tx, r.y + 12);
        font(false, 9); rgba(pal.label); text(s2, tx, r.y + 25);
    } else { rgba(pal.v.ok); text("They don't sound at the same time: no EQ cut needed", r.x + r.w * 0.3, r.y + 12); }
    font(false, 8.5);
    var lx = r.x + 2, items = [[la ? la.name : "lead", cl], [cm ? cm.name : "compare", cc]];
    if (c.gated) items.push(["both sounding at once", pal.v.bad]);
    for (i = 0; i < items.length; i++) { rgba(items[i][1]); text(items[i][0], lx, r.y + r.h - 16); lx += textW(items[i][0]) + 12; }
    if (A.band === "full") {
        var lim = "stops at " + (f1 / 1000).toFixed(1) + " kHz (beat-wave limit) \u00b7 click: Pair card";
        if (lx + textW(lim) < r.x + r.w) { rgba(pal.label); text(lim, r.x + r.w - textW(lim), r.y + r.h - 16); }
        tip(r.x, r.y, r.w, r.h - 12, TIP.fullRange);
    }
}

// ---- waveforms + cross-correlation
function drawWaves(r0) {
    var P = A.pair, W = P && P.wave, pv = P && P.phase ? phaseV(P.phase) : null, wv = isLayer(W) ? W.verdict : null;
    var v = P ? (pv && pv !== "na" ? pv : (wv || pv || (W ? "na" : null))) : null;
    if (pv && pv !== "na" && wv) v = ["ok", "warn", "bad"][Math.max(["ok", "warn", "bad"].indexOf(pv), ["ok", "warn", "bad"].indexOf(wv))];
    if (view.waves === "pitch") { var rp = panel(r0, "PITCH OVER TIME \u00b7 LOW \u00b7 FROM THE LEAD'S HIT", tuneV(P)); tabs(r0, "waves", [["wave", "WAVE"], ["pitch", "PITCH"]], P && P.tuning ? 62 : 12); drawPitchView(rp); return; }
    var r = panel(r0, "WAVEFORMS \u00b7 " + SpektraGroup.BAND_LABEL[A.band].toUpperCase() + " \u00b7 ONE BEAT FROM THE LEAD'S HIT", v);
    tabs(r0, "waves", [["wave", "WAVE"], ["pitch", "PITCH"]], v ? 62 : 12);
    if (!P || !P.waves) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing", r.x, r.y + 16); return; }
    var wa = P.waves.a, wb = P.waves.b, n = wa.length;
    var plot = { x: r.x, y: r.y, w: Math.round(r.w * 0.62), h: r.h - 10 };
    // same window as PITCH / TIME-FREQ: one beat from just before the lead's hit (P.waves start at -10 % of the beat)
    var vs = P.view ? P.view.startMs : -0.1 * A.beatMs, sh = Math.round((vs + 0.1 * A.beatMs) / A.beatMs * n);
    var wx = function (ms) { return plot.x + plot.w * (ms - vs) / A.beatMs; };
    hitTicks(P, vs, vs + A.beatMs, wx, plot.y, plot.y + plot.h, r.y + r.h);
    var norm = function (a) { var m = 1e-9; for (var i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i])); return m; };
    var la = member(A.lead), cm = member(A.compare);
    rgba(pal.grid); hline(plot.x, plot.x + plot.w, Math.round(plot.y + plot.h / 2) + 0.5);
    var draw = function (a, col) {
        var m = norm(a), step = Math.max(1, Math.floor(n / plot.w));
        for (var i = 0; i < n; i += step) {
            var x = plot.x + plot.w * i / n, y = plot.y + plot.h / 2 - a[((i + sh) % n + n) % n] / m * plot.h * 0.46;
            if (i === 0) mgraphics.move_to(x, y); else mgraphics.line_to(x, y);
        }
        rgba(col, 0.9); mgraphics.set_line_width(1.3); mgraphics.stroke(); mgraphics.set_line_width(1);
    };
    draw(wb, colorOf(cm, memberIndex(A.compare)));
    draw(wa, colorOf(la, memberIndex(A.lead)));
    if (P.phase) { var tx = plot.x + plot.w * (((P.phase.t0 - sh) % n + n) % n) / n; rgba(pal.gridMajor); vline(Math.round(tx) + 0.5, plot.y, plot.y + plot.h); }
    // text column: lines stack by their wrapped height and stop at the card's edge
    var x = plot.x + plot.w + 12, y = r.y + 10, cw = r.x + r.w - x, yMax = r.y + r.h + 4;
    var put = function (s, bold, size, col, maxLines, lh) {
        if (y > yMax) return;
        font(bold, size); rgba(col);
        var ls = wrapLines(s, cw, Math.max(1, Math.min(maxLines, Math.floor((yMax - y) / lh) + 1)));
        for (var i = 0; i < ls.length; i++) text(ls[i], x, y + i * lh);
        y += ls.length * lh;
    };
    if (W) {
        tip(x, y - 11, cw, 14, TIP.wave);
        put("wave r " + W.r.toFixed(2), true, 10.5, isLayer(W) ? pal.v[W.verdict] : pal.label, 1, 13);
        put("at " + (W.lagMs >= 0 ? "+" : "") + W.lagMs.toFixed(1) + " ms (r at 0 ms: " + W.r0.toFixed(2) + ")", false, 9, pal.label, 1, 12);
        put("\u2192 " + W.fix, true, 9.5, pal.text, 2, 12);
        y += 7;
    }
    var hs = P.sum ? P.sum.handoverDb : null, sumTxt = null, warnSum = hs !== undefined && hs !== null && hs <= -3;
    if (P.sum && P.sum.beatDb !== null) sumTxt = "sum vs parts " + (hs !== undefined && hs !== null ? fmtDb(hs) + " here \u00b7 " : "") + fmtDb(P.sum.beatDb) + " over the beat";
    if (P.phase) {
        var ph = P.phase, fix = ph.fix, at = /^(.*) \((at [^)]*)\)$/.exec(fix);
        if (at) fix = at[1];                          // "(at 87 Hz, Kick's 2nd harmonic)" goes on the detail line
        var detail = [at ? at[2] : null, ph.withheld || (ph.quiet ? "lead's tail is quiet there: phase barely matters" : null), sumTxt].filter(Boolean).join(" \u00b7 ");
        put("Handover \u0394\u03c6 " + (ph.deg === null ? "\u2014" : Math.round(ph.deg) + "\u00b0"), true, 10.5, pal.v[phaseV(ph)], 1, 13);
        put("\u2192 " + fix, true, 9.5, pal.text, 2, 12);
        if (detail) put(detail, false, 9, warnSum ? pal.v.warn : pal.label, 2, 11);
    } else if (sumTxt) {
        put("Sum vs parts", true, 10.5, warnSum ? pal.v.warn : pal.text, 1, 13);
        put(sumTxt.replace("sum vs parts ", ""), false, 9, pal.label, 2, 11);
    }
}

// ---- pitch over time (Waveforms card › PITCH): each track's pitch curve from its onset, the
// settled tail note, sweep start and settle time
var PV_LO = 25, PV_HI = 280;
// Time ticks for the PITCH, TIME-FREQ and WAVE views: 0 ms = the lead's hit (onset), then every 16th.
// fx maps ms relative to the lead's peak (the analysis' time base) to x.
function hitMs(P) { return P.leadOnsetMs !== undefined ? P.leadOnsetMs : 0; }
function hitTicks(P, t0, t1, fx, yTop, yBot, yLabel) {
    font(false, 8);
    for (var q = -1; q <= 4; q++) {
        var t = hitMs(P) + q * A.beatMs / 4; if (t < t0 || t > t1) continue;
        var x = Math.round(fx(t)) + 0.5;
        rgba(q === 0 ? pal.gridMajor : pal.grid); vline(x, yTop, yBot);
        if (q >= 0 && q <= 3) { rgba(pal.label); text(q === 0 ? "0 ms = " + (member(A.lead) ? member(A.lead).name : "lead") + " hit" : Math.round(q * A.beatMs / 4) + " ms", x + 2, yLabel); }
    }
}
function pvAxes(r, P) {
    var t0 = P.view ? P.view.startMs : -0.1 * A.beatMs, t1 = t0 + A.beatMs;
    return { t0: t0, t1: t1, fx: function (t) { return r.x + r.w * (t - t0) / (t1 - t0); },
             fy: function (f) { return r.y + r.h - 10 - (r.h - 10) * clamp(Math.log(f / PV_LO) / Math.log(PV_HI / PV_LO), 0, 1); } };
}
function pvGrid(r, ax, P) {
    var q, k;
    hitTicks(P, ax.t0, ax.t1, ax.fx, r.y, r.y + r.h - 10, r.y + r.h);
    font(false, 8);
    var root = A.key >= 0 ? A.key : 0;                 // octaves of the key (C without a key)
    for (k = 0; k < 6; k++) {
        var f = 440 * Math.pow(2, (12 * (k + 1) + root - 69) / 12); if (f < PV_LO || f > PV_HI) continue;
        var y = Math.round(ax.fy(f)) + 0.5; rgba(pal.grid); hline(r.x, r.x + r.w, y);
        var nm = KEY_NAMES[root] + k; rgba(pal.label); text(nm, r.x + 2, y - 2);
    }
    [50, 100, 200].forEach(function (f) { rgba(pal.label, 0.7); var lb = f + " Hz"; text(lb, r.x + r.w - textW(lb) - 2, ax.fy(f) - 2); });
}
function pvCurve(c, ax, col, dots) {
    if (!c || !c.pts.length) return;
    var i, p, started = false;
    for (i = 0; i < c.pts.length; i++) {
        p = c.pts[i]; var tt = c.offsetMs + p.ms; if (tt < ax.t0 || tt > ax.t1) continue;
        var x = ax.fx(tt), y = ax.fy(p.f);
        if (!started) { mgraphics.move_to(x, y); started = true; } else mgraphics.line_to(x, y);
    }
    rgba(col, 0.95); mgraphics.set_line_width(1.6); mgraphics.stroke(); mgraphics.set_line_width(1);
    if (dots) for (i = 0; i < c.pts.length; i++) { p = c.pts[i]; if (c.offsetMs + p.ms < ax.t0 || c.offsetMs + p.ms > ax.t1) continue; rgba(col, p.db > -30 ? 0.9 : 0.4); mgraphics.arc(ax.fx(c.offsetMs + p.ms), ax.fy(p.f), 1.6, 0, Math.PI * 2); mgraphics.fill(); }
    if (c.tail) {                                     // settled tail: thick band
        var yT = ax.fy(c.tail.f);
        rgba(col, 0.35); mgraphics.set_line_width(5);
        mgraphics.move_to(ax.fx(c.offsetMs + c.tail.fromMs), yT); mgraphics.line_to(ax.fx(c.offsetMs + c.tail.toMs), yT); mgraphics.stroke(); mgraphics.set_line_width(1);
        if (c.settleMs !== null) { rgba(col, 0.9); vline(Math.round(ax.fx(c.offsetMs + c.settleMs)) + 0.5, yT - 6, yT + 6); }
    }
}
// Times: the lead's from its hit (= 0 ms on the axis); the compare's settle time from its own onset,
// with that onset's place on the axis.
function curveText(c, falling, P, isLead) {
    if (!c || !c.pts.length) return ["no pitch curve (no clear cycles)", null];
    var hit = hitMs(P), own = isLead ? hit : P.onsetMs, at = function (ms) { return Math.round(c.offsetMs + ms - hit); };
    var start = (isLead ? "" : "onset at " + Math.round(own - hit) + " ms, ") + "from ~" + Math.round(c.start) + " Hz";
    if (c.tail) {
        var n = SpektraGroup.noteOf(c.tail.f), st = Math.round(c.offsetMs + c.settleMs - own);
        return ["tail " + n.name + " " + fmtC(n.cents) + " (" + c.tail.f.toFixed(1) + " Hz, " + Math.floor(c.tail.cycles) + " cycles)",
                start + (isLead ? ", within 20 c at " + st + " ms" : "; within 20 c " + st + " ms later")];
    }
    var last = c.pts[c.pts.length - 1];
    return [falling ? "still falling: " + Math.round(last.f) + " Hz at " + at(last.ms) + " ms, no tail note" : "no steady tail (" + c.pts.length + " readings)", start];
}
function drawPitchView(r) {
    var P = A.pair;
    if (!P || P.silent) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing", r.x, r.y + 16); return; }
    if (!P.curveA && !P.curveB) { font(false, 10); rgba(pal.label); text("Pitch over time uses the Sub or Low band (BAND above)", r.x, r.y + 16); return; }
    var plot = { x: r.x, y: r.y, w: Math.round(r.w * 0.62), h: r.h }, ax = pvAxes(plot, P);
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    pvGrid(plot, ax, P);
    pvCurve(P.curveB, ax, cc, true); pvCurve(P.curveA, ax, cl, true);
    tip(plot.x, plot.y, plot.w, plot.h, TIP.pitch);
    var x = plot.x + plot.w + 12, y = r.y + 10, w = r.x + r.w - x;
    [[la, P.curveA, P.fallingA, cl, true], [cm, P.curveB, P.fallingB, cc, false]].forEach(function (e) {
        if (!e[0]) return;
        var t = curveText(e[1], e[2], P, e[4]);
        font(true, 10.5); rgba(e[3]); text(clip(e[0].name, w), x, y);
        font(true, 9.5); rgba(e[1] && e[1].tail ? pal.text : pal.v.warn); var n1 = textLines(t[0], x, y + 13, w, 2, 11);
        var room = Math.max(1, Math.min(2, Math.floor((r.y + r.h + 4 - (y + 13 + n1 * 11)) / 11) + 1));
        font(false, 9); rgba(pal.label); var n2 = t[1] ? textLines(t[1], x, y + 13 + n1 * 11, w, room, 11) : 0;
        y += 13 + (n1 + n2) * 11 + 8;
    });
    if (P.tuning && y + 4 < r.y + r.h) { font(false, 9); rgba(pal.v[tuneV(P)]); textLines(tuneJudged() ? "tuning and phase use these tail notes: " + Math.abs(P.tuning.centsApart).toFixed(0) + " c apart" : "tuning not judged: " + (P.varies || []).join(" + ") + " varies beat to beat", x, y, w, 2, 11); }
}

// ---- time-frequency (Clash card › TIME-FREQ): computed only while shown, once per analysis
var TF_LEVELS = [-30, -24, -18, -12, -6];
function tfFor(P) {
    if (P.tf || !P.view) return P.tf;
    P.tf = { a: SpektraGroup.timeFreq(P.view.a, A.waveSR, 2.5), b: SpektraGroup.timeFreq(P.view.b, A.waveSR, 2.5) };
    var mx = Math.max(P.tf.a.peak, P.tf.b.peak);       // one scale for both tracks
    [P.tf.a, P.tf.b].forEach(function (T) { var off = 10 * Math.log(T.peak / mx) / Math.LN10; for (var i = 0; i < T.data.length; i++) T.data[i] += off; });
    return P.tf;
}
function tfLayer(T, ax, r, col) {
    var bh = (r.h - 10) / T.bins, fw = r.w / T.frames, L, b, fr;
    for (L = 0; L < TF_LEVELS.length; L++) {          // one path per level: runs of frames at or above it
        var lv = TF_LEVELS[L], any = false;
        for (b = 0; b < T.bins; b++) {
            var y = r.y + r.h - 10 - (b + 1) * bh, run = -1;
            for (fr = 0; fr <= T.frames; fr++) {
                var on = fr < T.frames && T.data[fr * T.bins + b] >= lv;
                if (on && run < 0) run = fr;
                if (!on && run >= 0) { mgraphics.rectangle(r.x + run * fw, y, (fr - run) * fw, bh + 0.5); any = true; run = -1; }
            }
        }
        if (any) { rgba(col, 0.16); mgraphics.fill(); }
    }
}
function drawTF(r) {
    var P = A.pair;
    if (!P || P.silent || !P.view) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing", r.x, r.y + 16); return; }
    var T = tfFor(P), la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    var plot = { x: r.x + 22, y: r.y, w: r.w - 22, h: r.h - 12 };
    var ax = { t0: P.view.startMs, t1: P.view.startMs + A.beatMs };
    ax.fx = function (t) { return plot.x + plot.w * (t - ax.t0) / (ax.t1 - ax.t0); };
    ax.fy = function (f) { return plot.y + plot.h - 10 - (plot.h - 10) * clamp(Math.log(f / T.a.freqs[0]) / Math.log(T.a.freqs[T.a.bins - 1] / T.a.freqs[0]), 0, 1); };
    tfLayer(T.b, ax, plot, cc); tfLayer(T.a, ax, plot, cl);
    hitTicks(P, ax.t0, ax.t1, ax.fx, plot.y, plot.y + plot.h - 10, plot.y + plot.h);
    font(false, 8);
    [30, 50, 100, 200].forEach(function (f) { var y = Math.round(ax.fy(f)) + 0.5; rgba(pal.grid); hline(plot.x, plot.x + plot.w, y); rgba(pal.label); text(String(f), r.x, y + 3); });
    // measured pitch curves on top, so the picture and the numbers can be compared
    [[P.curveB, cc], [P.curveA, cl]].forEach(function (e) {
        var c = e[0]; if (!c || !c.pts.length) return;
        var st = false;
        for (var i = 0; i < c.pts.length; i++) {
            var tt = c.offsetMs + c.pts[i].ms; if (tt < ax.t0 || tt > ax.t1) continue;
            var x = ax.fx(tt), y = ax.fy(c.pts[i].f); if (!st) { mgraphics.move_to(x, y); st = true; } else mgraphics.line_to(x, y);
        }
        rgba(pal.text, 0.85); mgraphics.set_line_width(1.2); mgraphics.stroke(); mgraphics.set_line_width(1);
    });
    font(false, 8.5); var lx = plot.x + 2, items = [[la ? la.name : "lead", cl], [cm ? cm.name : "compare", cc], ["line = measured pitch", pal.text]];
    for (var i = 0; i < items.length; i++) { rgba(items[i][1]); text(items[i][0], lx, r.y + r.h); lx += textW(items[i][0]) + 12; }
    var nt = "Hz \u00b7 " + TF_LEVELS[0] + " to 0 dB"; rgba(pal.label); text(nt, r.x + r.w - textW(nt), r.y + r.h);
    tip(plot.x, plot.y, plot.w, plot.h, TIP.tf);
}

// ---- what to fix (1.2.0): the group's problems worst first, each with value, target and one fix;
// "capture" stores the readings so each row shows before -> now and fixed problems stay listed.
var fixSnap = null;
function fmtVal(kind, v) {
    if (v === undefined || v === null) return "\u2014";
    var x = v.value;
    if (kind === "wave") return x.toFixed(2);
    if (kind === "headroom") return (x >= 0 ? "+" : "\u2212") + Math.abs(x).toFixed(1) + " dBFS";
    if (kind === "clash") return x.toFixed(1) + " dB";
    if (kind === "mono") return (x >= 0 ? "+" : "\u2212") + Math.abs(Math.round(x)) + " dB S/M";
    return Math.round(x) + (v.unit === "ms" ? " ms" : (v.unit === "c" ? " c" : v.unit));
}
// Headroom is a reading, never a problem (1.2.1): it assumes faders at 0 dB and nothing after Spektra.
function sdb(x) { return (x >= 0 ? "+" : "\u2212") + Math.abs(x).toFixed(1); }
function headroomText(H, was) {
    if (!H) return "Headroom: no data yet";
    var s = "Headroom (faders at 0 dB, nothing after Spektra): together \u2248 " + sdb(H.estDb) + " dBFS, a low estimate" + (was !== undefined ? " (before " + sdb(was.value) + ")" : "");
    if (H.peaks.length) s += " \u00b7 track peaks " + H.peaks.slice(0, 3).map(function (p) { return p.name + " " + sdb(p.peakDb); }).join(", ");
    if (H.boundDb !== null) s += " \u00b7 if every peak met " + sdb(H.boundDb);
    if (H.missing.length) s += " \u00b7 update Spektra on " + H.missing.join(" + ") + " (1.2.0+) for its peak";
    return s + ". Check the master's peak meter: \u22126 to \u22123 dBFS while mixing (rule of thumb)." + (H.lowerAllDb > 0 ? " If it reads higher, lower every track by the same amount (\u2248 \u2212" + H.lowerAllDb + " dB here), not just one." : "");
}
var HEADROOM_TIP = "Spektra can't see the master. Track peaks are measured before each track's fader; the 'together' estimate adds the tracks' beat-averaged mono waveforms (it misses content above ~4.9 kHz and anything that doesn't repeat). Faders, devices after Spektra, sends and other tracks all change what the master gets, so this is never listed as a problem. If the master's meter peaks too high, lower every track by the same amount (select them and move one fader, or the same Utility Gain on each): the sum falls by exactly that much and the balance stays.";
var CHECK_LABEL = { overlap: "overlap", tuning: "tuning", phase: "phase", wave: "layers", clash: "clash" };
// skipped checks grouped by reason: "tuning, phase, layers (Bass varies beat to beat)"
function skippedText(cv) {
    var by = {}, order = [];
    cv.skipped.forEach(function (k) { if (!by[k.reason]) { by[k.reason] = []; order.push(k.reason); } by[k.reason].push(CHECK_LABEL[k.kind]); });
    return order.map(function (r) { return by[r].join(", ") + " (" + r + ")"; }).join("; ");
}
function judgedText(cv) { return cv.judged.map(function (k) { return CHECK_LABEL[k]; }).join(", "); }
function coverageText(cv) {
    if (!cv) return "";
    var s = cv.pair ? (cv.judged.length ? "Checked " + cv.pair + ": " + judgedText(cv) : "Nothing checked for " + cv.pair) : "No pair to check";
    if (cv.skipped.length) s += " \u00b7 not judged: " + skippedText(cv);
    s += " \u00b7 mono sub on " + cv.monoTracks + (cv.monoTracks === 1 ? " track" : " tracks") + " with sub";
    if (cv.monoSkipped.length) s += " (" + cv.monoSkipped.join(", ") + ")";
    return s + " \u00b7 other pairs: correlation matrix";
}
function checkOf(cv, key) { if (!cv) return null; for (var i = 0; i < cv.checks.length; i++) if (cv.checks[i].key === key) return cv.checks[i]; return null; }
function othersText(cv) {
    if (!cv || !cv.otherLoudPairs.length) return null;
    return "Also loud together in the same range (matrix): " + cv.otherLoudPairs.slice(0, 3).map(function (o) { return o.a + " / " + o.b; }).join(", ") + (cv.otherLoudPairs.length > 3 ? " +" + (cv.otherLoudPairs.length - 3) : "") + ". Select a pair to check it.";
}
// pair checks depend on the band; mono (below 120 Hz) and headroom don't
var PAIR_KIND = { overlap: 1, tuning: 1, phase: 1, wave: 1, clash: 1 };
function snapComparable(kind) { return !fixSnap || !PAIR_KIND[kind] || fixSnap.band === A.band; }
function toggleCapture() {
    if (fixSnap) { fixSnap = null; return; }
    fixSnap = { t: Date.now(), band: A.band, values: SpektraGroup.fixValues(A), problems: (A.fix || []).map(function (p) { return { key: p.key, kind: p.kind, title: p.title, value: p.value }; }) };
}
function drawFix(r0) {
    var F = A.fix || [], H = A.headroom, now = Date.now();
    var cv = A.coverage;
    var all = cv && cv.allJudged;
    var r = panel(r0, "WHAT TO FIX \u00b7 " + (F.length ? F.length + (F.length === 1 ? " PROBLEM" : " PROBLEMS") + ", WORST FIRST" : (all ? "NOTHING FOUND FOR THIS PAIR" : "NOTHING FOUND IN WHAT WAS CHECKED")), F.length ? F[0].severity : (all ? "ok" : "part"));
    tabs(r0, "pair", [["fix", "WHAT TO FIX"], ["pair", "PAIR"]], 62);
    var y = r.y + 9, cur = SpektraGroup.fixValues(A), lh = 11, n;
    font(false, 8.5); rgba(pal.label);
    y += lh * textLines(coverageText(cv), r.x, y, r.w, 2, lh);
    var ot = othersText(cv);
    if (ot) { font(true, 8.5); rgba(pal.text); y += lh * textLines(ot, r.x, y, r.w, 2, lh); }
    y += 5;
    var hl = headroomText(H, fixSnap ? fixSnap.values["headroom|group"] : undefined);
    var bottom = r.y + r.h - 4 - 4 * lh, rowH = 27, shown = 0, keys = {};
    F.forEach(function (p) { keys[p.key] = 1; });
    // captured problems not listed now each need a line: if everything doesn't fit, problem rows drop
    // their fix line (it stays on hover) so no row is hidden
    var stale = fixSnap ? fixSnap.problems.filter(function (q) { return !keys[q.key]; }).length : 0;
    if (F.length * rowH + stale * 13 > bottom + 4 - y) rowH = 15;
    for (var i = 0; i < F.length && y + rowH <= bottom + 4; i++, shown++) {
        var p = F[i], col = pal.v[p.severity], was = fixSnap && snapComparable(p.kind) ? fixSnap.values[p.key] : undefined;
        rgba(col); mgraphics.arc(r.x + 4, y - 3.5, 3.5, 0, Math.PI * 2); mgraphics.fill();
        var val = p.value + (was !== undefined ? "  (before " + fmtVal(p.kind, was) + ")" : "");
        font(true, 10); var vw = Math.min(textW(val), r.w * 0.5);
        rgba(col); text(clip(val, r.w * 0.5), r.x + r.w - vw, y);
        rgba(pal.text); text(clip(p.title, r.w - vw - 24), r.x + 12, y);
        if (rowH > 15) { font(false, 9); rgba(pal.label); text(clip("target " + p.target + "  \u2192  " + p.short, r.w - 12), r.x + 12, y + 12); }
        tip(r.x, y - 10, r.w, rowH - 2, p.title + ": " + p.value + " (target " + p.target + ")\nFix: " + p.fix + (p.note ? "\n" + p.note : ""));
        y += rowH;
    }
    if (F.length > shown) { font(false, 9); rgba(pal.label); text("+" + (F.length - shown) + " more: make the window taller", r.x + 12, y - 8); y += 6; }
    if (fixSnap) {                                       // problems at capture that aren't listed now
        fixSnap.problems.forEach(function (q) {
            if (keys[q.key] || y + 13 > bottom + 4) return;
            var c = checkOf(cv, q.key), before = fmtVal(q.kind, fixSnap.values[q.key]), same = snapComparable(q.kind);
            if (same && c && c.judged && c.ok) {                 // fixed: the same check, judged now, within target
                font(true, 9.5); rgba(pal.v.ok);
                text(clip("\u2713 " + q.title + ": " + before + " \u2192 " + fmtVal(q.kind, cur[q.key]) + " (fixed)", r.w - 12), r.x + 12, y);
            } else {
                var why = !same ? "switch to " + BAND_SHORT[fixSnap.band] : (c ? c.reason : (q.kind === "mono" ? q.key.split("|")[1] + " is not in the group now" : "select " + q.key.split("|")[1]));
                font(false, 9.5); rgba(pal.v.na);
                text(clip("\u00b7 " + q.title + ": " + before + " \u2192 not checked now (" + why + ")", r.w - 12), r.x + 12, y);
            }
            y += 13;
        });
    }
    if (!F.length && !fixSnap) {
        if (all) { font(true, 10.5); rgba(pal.v.ok); text("Nothing to fix for " + cv.pair + " or the mono sub", r.x, y + 2); }
        else {
            font(true, 10); rgba(pal.text);
            textLines("No problem in the checks that ran" + (cv && cv.skipped.length ? "; not judged: " + skippedText(cv) : "") + ".", r.x, y + 2, r.w, 3, 12);
        }
    }
    // headroom: a neutral reading at the bottom (never a problem, never fixed)
    font(false, 8.5); rgba(pal.label);
    var hy = r.y + r.h - 8 - 4 * lh;
    n = textLines(hl, r.x, hy, r.w - 4, 4, lh);
    tip(r.x, hy - 9, r.w, n * lh + 2, HEADROOM_TIP);
    // capture button (bottom right)
    font(true, 8.5);
    var lab = fixSnap ? "BEFORE (" + BAND_SHORT[fixSnap.band] + "): " + Math.round((now - fixSnap.t) / 1000) + " s ago \u00b7 CLEAR" : "\u25c9 CAPTURE BEFORE", bw = textW(lab) + 12, bx = r.x + r.w - bw, by = r.y + r.h - 6;
    rgba(pal.accent, 0.16); mgraphics.rectangle_rounded(bx, by, bw, 15, 4, 4); mgraphics.fill();
    rgba(pal.accent); text(lab, bx + 6, by + 11);
    hit(bx, by, bw, 15, toggleCapture);
    tip(bx, by, bw, 15, "Capture the current readings, change one thing, then read each row's before value. Problems that are gone are listed as fixed.");
}

// ---- pair card
function drawPair(r0) {
    if (view.pair === "fix" && A.fix) { drawFix(r0); return; }
    var P = A.pair, la = member(A.lead), cm = member(A.compare);
    var r = panel(r0, "PAIR \u00b7 " + (la ? la.name.toUpperCase() : "\u2014") + "  \u2192  " + (cm ? cm.name.toUpperCase() : "\u2014"), P ? P.verdict : null);
    if (A.fix) tabs(r0, "pair", [["fix", "WHAT TO FIX"], ["pair", "PAIR"]], P ? 62 : 12);
    if (!P || P.silent) { font(false, 10); rgba(pal.label); text("One of the two is silent in this band", r.x, r.y + 16); return; }
    var rows = [], nA = P.notes && P.notes.a, nB = P.notes && P.notes.b;
    rows.push(["Envelopes", "envelope r " + P.envR.toFixed(2) + " \u00b7 " + P.relation + " \u00b7 both loud " + P.coOccMs.toFixed(0) + " ms/beat", null, TIP.env]);
    if (P.handover) rows.push(["Handover", P.handover.overlapMs > 0.5 ? P.handover.overlapMs.toFixed(0) + " ms overlap" : "clean", P.handover.verdict]);
    rows.push(["Under the lead", P.duckDb.toFixed(1) + " dB dip \u00b7 " + Math.round(P.recovery * 100) + "% back a 16th later", null]);
    var pitchOf = function (note, n, name) {
        if (n && n.changes && !(note && note.main)) return n.notes.slice(0, 3).map(function (x) { return x.name; }).join(" / ") + " (changes)";
        if (!note) return name && ((name === (la && la.name) && P.fallingA) || (name === (cm && cm.name) && P.fallingB)) ? "still falling" : "\u2014";
        return (note.main ? "mostly " : "") + note.name + " " + fmtC(note.cents);
    };
    if (P.noteA || P.noteB || P.fallingA || P.fallingB || (nA && nA.changes) || (nB && nB.changes)) {
        var pv = P.tuning ? tuneV(P) : ((nA && nA.changes && !(P.noteA && P.noteA.main)) || (nB && nB.changes && !(P.noteB && P.noteB.main)) ? "warn" : null);
        rows.push(["Pitch", pitchOf(P.noteA, nA, la ? la.name : "") + "  /  " + pitchOf(P.noteB, nB, cm ? cm.name : "") + (P.tuning ? "  \u00b7  " + Math.abs(P.tuning.centsApart).toFixed(0) + " c apart" : ""), pv,
            noteTip(la, nA, P.noteA) + "\n" + noteTip(cm, nB, P.noteB) + "\n" + TIP.pitch]);
    }
    var old = [la, cm].filter(function (m) { return m && m.minor !== undefined && m.minor < 2; });
    if (old.length) rows.push(["Notes", "update Spektra on " + old.map(function (m) { return m.name; }).join(" + ") + " (1.0.6+) to check note changes", null]);
    if (P.phase) rows.push(["Handover phase", (P.phase.deg === null ? P.phase.withheld : Math.round(P.phase.deg) + "\u00b0") + " \u2192 " + P.phase.fix, phaseV(P.phase)]);
    if (P.phase && P.phase.h2) {
        var h2 = P.phase.h2;
        rows.push(["2nd harmonic", h2.weak ? h2.weak + " has little 2nd harmonic (" + Math.round(h2.weakDb) + " dB): fundamental only" :
            Math.round(h2.deg) + "\u00b0 now" + (h2.effect === "same" ? ", no move suggested" : " \u2192 " + Math.round(h2.afterDeg) + "\u00b0 after the move: " + (h2.effect === "helps" ? "helps there too" : (h2.effect === "hurts" ? "worse there, a trade-off" : "about the same"))) + " (" + Math.round(h2.freq) + " Hz)",
            h2.effect === "hurts" ? "warn" : null]);
    }
    if (P.sum && P.sum.beatDb !== null) rows.push(["Sum vs parts", "beat " + fmtDb(P.sum.beatDb) + (P.sum.handoverDb !== undefined && P.sum.handoverDb !== null ? " \u00b7 handover " + fmtDb(P.sum.handoverDb) : ""),
        P.sum.handoverDb !== undefined && P.sum.handoverDb !== null && P.sum.handoverDb <= -3 ? "warn" : null]);
    var TR = P.transitions;
    if (TR && TR.list.length) rows.push(["Transitions", TR.list.length + " in the beat \u00b7 worst " + trText(TR.worst), TR.worst.verdict,
        TR.list.map(trText).join("\n")]);
    var ak = P.attack, old3 = [la, cm].filter(function (m) { return m && m.minor !== undefined && m.minor < 3; });
    if (old3.length) rows.push(["Attack / click", "update Spektra on " + old3.map(function (m) { return m.name; }).join(" + ") + " (1.1.0+) to see attack and click", null, TIP.attack]);
    else if (ak && (ak.a || ak.b)) rows.push(["Attack / click", akText(la, ak.a) + "  /  " + akText(cm, ak.b), null, TIP.attack]);
    if (P.varies) rows.push(["Repeats?", P.varies.join(" + ") + " varies beat to beat: readings are averages", "warn"]);
    if (P.wave) rows.push(["Waveform", "wave r " + P.wave.r.toFixed(2) + (isLayer(P.wave) ? " \u2192 " : ": ") + P.wave.fix, isLayer(P.wave) ? P.wave.verdict : null, TIP.wave]);
    var rh = Math.min(19, r.h / rows.length);
    for (var i = 0; i < rows.length; i++) {
        var y = r.y + i * rh + rh * 0.7;
        font(false, 9.5); rgba(pal.label); text(rows[i][0], r.x, y);
        font(true, 10); rgba(rows[i][2] ? pal.v[rows[i][2]] : pal.text); text(clip(rows[i][1], r.w - 100), r.x + 96, y);
        tip(r.x, y - rh * 0.7, r.w, rh, rows[i][3] || (textW(rows[i][1]) > r.w - 100 ? rows[i][0] + ": " + rows[i][1] : ""));
    }
}

function akText(m, a) {
    if (!a) return "\u2014";
    if (a.attackMs === null) return "no clear hit";
    return (a.attackMs < 1 ? "<1" : a.attackMs.toFixed(a.attackMs < 10 ? 1 : 0)) + " ms" + (a.clickDb !== null ? ", click " + (a.clickDb < -40 ? "none" : fmtDb(a.clickDb).replace(" dB", "") + " dB") : "");
}
function trText(T) {
    if (!T) return "\u2014";
    var s = T.from + " \u2192 " + T.to + ": ";
    if (T.kind === "same") return s + "previous note " + Math.round(T.levelDb) + " dB at the next";
    return s + (T.overlapMs > 0.5 ? T.overlapMs.toFixed(0) + " ms overlap" : "clean") + (T.sumDb !== null && T.sumDb !== undefined ? ", sum " + fmtDb(T.sumDb) : "") +
        (T.phaseDeg !== undefined ? ", \u0394\u03c6 " + Math.round(T.phaseDeg) + "\u00b0" : "");
}
function noteTip(m, n, note) {
    var nm = m ? m.name : "";
    if (m && m.minor !== undefined && m.minor < 2) return nm + ": update Spektra on " + nm + " to 1.0.6+ to check note changes";
    if (!n) return nm + ": no note readings yet";
    if (!n.notes.length) return nm + ": no clear notes at its onsets";
    var list = n.notes.map(function (x) { return x.name + " \u00d7" + x.count; }).join(", ");
    if (!n.changes) return nm + ": plays " + n.notes[0].name + " at every onset (" + n.notes[0].count + " readings)";
    return nm + ": plays " + list + (n.within ? " (changes within the beat)" : "") + (n.across ? " (changes from beat to beat)" : "") +
        (note && note.main ? ": pitch shown for the main note" : ": no single pitch (a reading would be a blend)");
}

// ---- correlation matrix (click a cell to pick the pair)
function drawMatrix(r0) {
    var r = panel(r0, "CORRELATION MATRIX \u00b7 " + BAND_SHORT[A.band].toUpperCase() + " \u00b7 CLICK TO COMPARE", null);
    var N = A.members.length;
    if (N < 2) { font(false, 10); rgba(pal.label); text("Add another track to this group", r.x, r.y + 16); return; }
    font(false, 9); var lw = 0; A.members.forEach(function (m) { lw = Math.max(lw, textW(clipName(m.name, 12))); }); lw += 10;
    var cs = Math.min((r.w - lw) / N, (r.h - 14) / N), x0 = r.x + lw, y0 = r.y + 12;
    for (var i = 0; i < N; i++) {
        var m = A.members[i], col = colorOf(m, i);
        font(false, 9); rgba(col); text(clipName(m.name, 12), r.x, y0 + i * cs + cs / 2 + 3);
        var ab = clipName(m.name, Math.max(2, Math.floor(cs / 6))); rgba(col); text(ab, x0 + i * cs + cs / 2 - textW(ab) / 2, r.y + 6);
        for (var j = 0; j < N; j++) {
            var cx = x0 + j * cs, cy = y0 + i * cs, cell = A.matrix[i][j];
            if (!cell) { rgba(pal.grid); mgraphics.rectangle_rounded(cx + 1, cy + 1, cs - 2, cs - 2, 3, 3); mgraphics.fill(); continue; }
            var t = clamp(cell.conflict / 0.35, 0, 1);
            rgba(t > 0.05 ? mix(pal.v.warn, pal.v.bad, t) : pal.text, t > 0.05 ? 0.15 + 0.6 * t : 0.06);
            mgraphics.rectangle_rounded(cx + 1, cy + 1, cs - 2, cs - 2, 3, 3); mgraphics.fill();
            var sel = (m.id === A.lead && A.members[j].id === A.compare);
            if (sel) { rgba(pal.accent); mgraphics.set_line_width(2); mgraphics.rectangle_rounded(cx + 1.5, cy + 1.5, cs - 3, cs - 3, 3, 3); mgraphics.stroke(); mgraphics.set_line_width(1); }
            if (cs >= 22) { font(true, Math.min(10, cs * 0.3)); var s = (cell.r >= 0 ? "+" : "\u2212") + Math.abs(cell.r).toFixed(cs >= 34 ? 2 : 1); rgba(pal.text, 0.9); text(s, cx + cs / 2 - textW(s) / 2, cy + cs / 2 + 3.5); }
            (function (a, b) { hit(cx, cy, cs, cs, function () { choose({ lead: a, compare: b, band: A.band }); }); })(m.name, A.members[j].name);
        }
    }
    font(false, 8.5); rgba(pal.label);
    var lx = x0 + N * cs + 10;
    if (lx < r.x + r.w - 90) {
        text("number = envelope r", lx, y0 + 10);
        text("\u2212 take turns, + together", lx, y0 + 22);
        rgba(pal.v.bad); text("red = loud together", lx, y0 + 38);
        rgba(pal.label); text("in the same range", lx, y0 + 50);
    }
}

// ---- mono below 120 Hz
function drawMono(r0) {
    var r = panel(r0, "MONO BELOW 120 Hz", A.mono.verdict), N = A.members.length, rh = Math.min(18, r.h / Math.max(1, N));
    var bx = r.x + 96, bw = r.w - 96 - 104;
    for (var i = 0; i < N; i++) {
        var R = A.members[i], y = r.y + i * rh + rh / 2, col = colorOf(R, i);
        rgba(col); mgraphics.arc(r.x + 4, y, 3.5, 0, Math.PI * 2); mgraphics.fill();
        font(false, 9.5); rgba(pal.text); text(clip(R.name, 80), r.x + 12, y + 3.5);
        rgba(pal.grid); mgraphics.rectangle_rounded(bx, y - 3, bw, 6, 3, 3); mgraphics.fill();
        rgba(pal.gridMajor); vline(Math.round(bx + bw * (20 / 46)) + 0.5, y - 6, y + 6);
        var s;
        if (!R.mono.hasSub) s = "no sub";
        else {
            var fr = clamp((R.mono.sideToMid + 40) / 46, 0, 1);
            rgba(pal.v[R.mono.verdict], 0.85); mgraphics.rectangle_rounded(bx, y - 3, Math.max(3, bw * fr), 6, 3, 3); mgraphics.fill();
            s = R.mono.sideToMid > -60 ? Math.round(R.mono.sideToMid) + " dB S/M" : "mono (S/M < \u221260 dB)";
        }
        font(false, 9); rgba(R.mono.hasSub ? pal.v[R.mono.verdict] : pal.label); text(s, bx + bw + 8, y + 3.5);
        tip(r.x, y - rh / 2, r.w, rh, TIP.mono);
    }
}

// ---- sections: last 32 bars per member + compare's clearance under the lead
function drawSections(r0) {
    var cm = member(A.compare), la = member(A.lead);
    var r = panel(r0, "SECTIONS \u00b7 LAST 32 BARS \u00b7 LINE = " + (cm ? cm.name.toUpperCase() : "COMPARE") + " CLEARANCE UNDER " + (la ? la.name.toUpperCase() : "LEAD"), null), bars = A.bars;
    if (!bars.length) return;
    var N = A.members.length, n = 32, lw = 80, cw = (r.w - lw) / n, rowH = (r.h - 14) / (N + 1), first = bars[bars.length - 1].bar - n + 1;
    for (var i = 0; i < N; i++) {
        var m = A.members[i], y = r.y + i * rowH, col = colorOf(m, i);
        font(false, 8.5); rgba(col); text(clip(m.name, lw - 8), r.x, y + rowH / 2 + 3);
        for (var j = 0; j < bars.length; j++) {
            var c = bars[j].bar - first, lv = bars[j].lv[m.id];
            if (lv === undefined || c < 0) continue;
            var t = clamp((lv + 55) / 40, 0, 1);
            if (t <= 0) continue;
            rgba(col, 0.12 + 0.8 * t); mgraphics.rectangle(r.x + lw + c * cw + 1, y + 1, cw - 2, rowH - 2); mgraphics.fill();
        }
    }
    var ly = r.y + N * rowH, lh = rowH;
    rgba(pal.grid); mgraphics.rectangle(r.x + lw, ly, r.w - lw, lh); mgraphics.fill();
    var started = false;
    for (j = 0; j < bars.length; j++) {
        var c2 = bars[j].bar - first, pv = bars[j].clear;
        if (c2 < 0 || pv === undefined) { started = false; continue; }
        var px = r.x + lw + (c2 + 0.5) * cw, py = ly + lh - lh * clamp(pv / 30, 0, 1);
        if (!started) { mgraphics.move_to(px, py); started = true; } else mgraphics.line_to(px, py);
    }
    rgba(colorOf(cm, memberIndex(A.compare))); mgraphics.set_line_width(1.5); mgraphics.stroke(); mgraphics.set_line_width(1);
    font(false, 8.5); rgba(pal.label); text("clearance", r.x, ly + lh / 2 + 3);
    for (j = 0; j < n; j += 4) { if (first + j + 1 < 1) continue; text(String(first + j + 1), r.x + lw + j * cw + 2, r.y + r.h); }
    rgba(pal.accent); mgraphics.rectangle(r.x + lw + (n - 1) * cw, r.y, 2, r.h - 14); mgraphics.fill();
}

// ---- compact (device strip): this track vs the lead
function drawCompact(W, H) {
    if (A.fix) { drawCompactFix(W, H); return; }
    var gw = Math.round(W * 0.64), P = A.pair;
    drawGroove({ x: 4, y: 16, w: gw - 8, h: H - 20 }, false);
    var la = member(A.lead), cm = member(A.compare);
    font(true, 8.5); rgba(pal.label);
    text(clip((la ? la.name : "\u2014") + " \u2192 " + (cm ? cm.name : "\u2014") + " \u00b7 " + BAND_SHORT[A.band], gw - 10), 6, 11);
    var x = gw + 2, y = 4, items = [];
    if (P && !P.silent) {
        if (P.handover) items.push(["OVERLAP", P.handover.overlapMs.toFixed(0) + " ms", P.handover.verdict]);
        items.push(["ENVELOPE r", P.envR.toFixed(2) + " " + P.relation, "ok"]);
        if (P.tuning) items.push(["PITCH", Math.abs(P.tuning.centsApart).toFixed(0) + " c apart" + (tuneJudged() ? "" : " (not judged)"), tuneV(P)]);
        if (P.phase) items.push(["PHASE", P.phase.deg === null ? [P.phase.fix.replace("no phase advice: ", "n/a: ")] : (P.phase.verdict === "ok" ? [Math.round(P.phase.deg) + "\u00b0 in phase"] : phaseShort(P.phase)), phaseV(P.phase)]);
        else if (isLayer(P.wave)) items.push(["WAVE r", P.wave.r.toFixed(2) + " " + P.wave.fix, P.wave.verdict]);
    }
    var me = src.self ? member(src.self) : null;
    if (me) items.push(["MONO SUB", me.mono.hasSub ? (me.mono.verdict === "ok" ? "mono" : Math.round(me.mono.sideToMid) + " dB S/M") : "no sub", me.mono.verdict]);
    items = items.slice(0, 4);
    var h = (H - 8) / Math.max(1, items.length);
    for (var i = 0; i < items.length; i++) {
        var it = items[i], yy = y + i * h;
        rgba(pal.v[it[2]], 0.14); mgraphics.rectangle_rounded(x, yy, W - x - 4, h - 4, 5, 5); mgraphics.fill();
        font(true, 7.5); rgba(pal.v[it[2]]); text(it[0], x + 5, yy + 11);
        font(false, 8.5); rgba(pal.text); text(typeof it[1] === "string" ? clip(it[1], W - x - 14) : fitFirst(it[1], W - x - 14), x + 5, yy + h - 9);
    }
}

// 1.2.0 strip: the groove on the left, the top problem on the right (one about this track first)
function drawCompactFix(W, H) {
    var gw = Math.round(W * 0.55);
    drawGroove({ x: 4, y: 16, w: gw - 8, h: H - 20 }, false);
    var la = member(A.lead), cm = member(A.compare), me = src.self ? member(src.self) : null, F = A.fix || [];
    font(true, 8.5); rgba(pal.label);
    text(clip((la ? la.name : "\u2014") + " \u2192 " + (cm ? cm.name : "\u2014") + " \u00b7 " + BAND_SHORT[A.band], gw - 10), 6, 11);
    var top = null, i;
    for (i = 0; i < F.length && !top; i++) if (me && F[i].tracks.indexOf(me.name) >= 0) top = F[i];
    var mine = !!top;
    if (!top && F.length) top = F[0];
    var cv = A.coverage, all = !top && cv && cv.allJudged;
    var x = gw + 2, w = W - x - 4, y = 4, h = H - 8, v = top ? top.severity : (all ? "ok" : "part");
    rgba(pal.v[v], 0.13); mgraphics.rectangle_rounded(x, y, w, h, 6, 6); mgraphics.fill();
    var tx = x + 7, tw = w - 14, yy = y + 13;
    font(true, 7.5); rgba(pal.v[v]);
    text(top ? (mine ? "TOP PROBLEM" : "TOP PROBLEM IN GROUP " + (src.group || "")) : (all ? "NOTHING TO FIX" : "NOTHING FOUND, PARTLY CHECKED"), tx, yy);
    if (!top) {
        var yb = y + h - 4, ly = yy + 15, put = function (str, bold, size, col, maxL, lh) {
            if (ly > yb) return;
            font(bold, size); rgba(col);
            ly += lh * textLines(str, tx, ly, tw, Math.max(1, Math.min(maxL, Math.floor((yb - ly) / lh) + 1)), lh) + 3;
        };
        if (!cv || !cv.pair) put("No pair selected", true, 8.5, pal.text, 1, 11);
        else {
            put(cv.pair + ": " + (cv.judged.length ? judgedText(cv) + " OK" : "nothing judged"), true, 8.5, pal.text, 2, 11);
            if (cv.skipped.length) put("Not judged: " + skippedText(cv), false, 8.5, pal.text, 3, 11);
        }
        put("Mono sub OK on " + (cv ? cv.monoTracks : 0) + " with sub", false, 8, pal.label, 1, 10);
        put(cv && cv.otherLoudPairs.length ? cv.otherLoudPairs[0].a + " / " + cv.otherLoudPairs[0].b + " loud together: see the matrix in \u2922 Group" : "Other pairs: correlation matrix in \u2922 Group", false, 8, pal.label, 2, 10);
        return;
    }
    font(true, 9.5); rgba(pal.text); yy += 14;
    yy += 12 * textLines(top.title, tx, yy, tw, 2, 12);
    font(true, 9); rgba(pal.v[v]); text(clip(top.value, tw), tx, yy + 1);
    font(false, 8); rgba(pal.label); text(clip("target " + top.target, tw), tx, yy + 12); yy += 11;
    font(false, 8.5); rgba(pal.text); yy += 14;
    var rest = Math.max(1, Math.floor((y + h - 14 - yy) / 11) + 1);
    textLines("\u2192 " + top.short, tx, yy, tw, rest, 11);
    if (F.length > 1) { font(false, 7.5); rgba(pal.label); text("+" + (F.length - 1) + " more in \u2922 Group", tx, y + h - 5); }
    tip(x, y, w, h, top.title + ": " + top.value + " (target " + top.target + ")\nFix: " + top.fix + (top.note ? "\n" + top.note : ""));
}

// phase advice, longest first; every form keeps the direction (earlier / later / flip)
function phaseShort(ph) {
    var d = Math.round(ph.deg) + "\u00b0 ", f = ph.fix.replace(/ \(at .*\)$/, ""), nm = ph.track, sh = ph.shiftMs;
    var s = /^flip/.test(f) ? "flip " + nm : (sh > 0 ? nm + " " + sh.toFixed(1) + " ms later" : nm + " " + (-sh).toFixed(1) + " ms earlier");
    var t = /^flip/.test(f) ? "flip" : (sh > 0 ? "+" : "\u2212") + Math.abs(sh).toFixed(1) + " ms " + (sh > 0 ? "later" : "earlier");
    return [d + ph.fix, d + f, d + s, s, t, /^flip/.test(f) ? "flip" : (sh > 0 ? "later" : "earlier")];
}

// ------------------------------------------------------------ mouse
// alt-click: stats line(s) for this device's views
function onclick(x, y, but, cmd, shift, capslock, option) {
    if (option) { if (big) stats(); else outlet(0, "stats"); return; }   // strip: every view of this device, via the buses
    for (var i = hits.length - 1; i >= 0; i--) {
        var h = hits[i];
        if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) { h.fn(shift ? 1 : 0); refreshedT = 0; wake(); return; }
    }
}
