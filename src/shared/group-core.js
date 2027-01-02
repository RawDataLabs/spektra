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
    // 1.4.1: a sub counts only when it is at least this close to the track's own level below 250 Hz. The
    // 120 Hz split lets content just above it through, ~20 dB down (a 150 Hz high-passed acid read
    // "not mono"); a real sub is within a few dB of the low band.
    var SUB_REL_DB = -12;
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
    // Why there is no tuning or phase reading: one reason per track without a note, in this order. Every
    // card shows this text, so they never disagree. null when both tracks have a note. Changing notes come
    // first: the averaged wave of several notes can look like a falling or varying pitch.
    // BAND is suggested only where it can help: Sub and Low read the same pitch curve, so a falling or
    // gliding note stays one in Sub; a reading drowned by other content may not.
    var NO_NOTE = ["changes", "falling", "varies", "unsteady", "none"];
    function noNoteWhy(tr, band) {
        if (tr[0].note && tr[1].note) return null;
        var by = {}, out = { a: null, b: null, hint: null }, parts = [], top = null;
        tr.forEach(function (t, i) {
            var n = t.curve ? t.curve.pts.length : 0;
            var c = t.changes ? "changes" : (t.falling ? "falling" : (t.varies ? "varies" : (n >= 3 ? "unsteady" : "none")));
            if (t.note) { if (!t.varies) return; c = "varies"; }
            else out[i ? "b" : "a"] = c;
            (by[c] = by[c] || []).push(t.name);
        });
        NO_NOTE.forEach(function (c) {
            var L = by[c]; if (!L) return;
            var nm = L.join(" + ");
            if (!top) top = c;
            if (c === "falling") L.forEach(function (x) { parts.push(x + "'s pitch is still falling"); });
            else parts.push(c === "varies" ? nm + " varies beat to beat" : (c === "changes" ? nm + " changes notes" :
                (c === "unsteady" ? nm + (L.length > 1 ? " have" : " has") + " no steady note (glide or pitch envelope?)" : "no clear cycles in " + nm)));
        });
        if (by.none && band !== "sub") out.hint = band === "full" ? "set BAND to Sub" : "try BAND Sub";
        out.code = top;
        out.text = parts.join("; ");
        out.reason = out.text + (out.hint ? ": " + out.hint : "");
        out.fix = "no phase advice" + (top === "changes" ? ": notes change" : (top === "falling" || top === "unsteady" ? ": no settled note" : (top === "varies" ? ": waveform varies" : (out.hint ? ": " + out.hint : ""))));
        return out;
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
    // 2nd-harmonic level (dB re the fundamental) that fit2 reports over [a, b) for a PURE sine with the
    // same decay as x there: over a 40 ms window (under 2 cycles of a sub note) the envelope leaks into
    // the 2f terms. A measured 2nd harmonic within H2_RESIDUE_DB of this is decay residue, not a harmonic.
    var H2_RESIDUE_DB = 6;
    function h2Residue(x, sr, f, a, b, t0, p1) {
        a = Math.max(0, Math.floor(a)); b = Math.min(x.length, Math.floor(b));
        var n = b - a, h = n >> 1, e1 = 0, e2 = 0, i;
        if (n < 16 || !(f > 0)) return -Infinity;
        for (i = a; i < a + h; i++) e1 += x[i] * x[i];
        for (i = a + h; i < a + 2 * h; i++) e2 += x[i] * x[i];
        var k = e1 > 0 && e2 > 0 ? Math.log(e1 / e2) / 2 / (h / sr) : 0;      // amplitude decay rate (1/s), < 0 rising
        var y = new Float64Array(b);
        for (i = a; i < b; i++) y[i] = Math.exp(-k * (i - a) / sr) * Math.sin(2 * Math.PI * f * (i - t0) / sr + p1);
        var g = fit2(y, sr, f, a, b, t0);
        return g ? db(g.a2 * g.a2 / (g.a1 * g.a1)) : -Infinity;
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
        P.compareUnderHitDb = eb.envT[pk] - eb.max;      // the compare's level at the lead's peak (1.3.0: is ducking it useful?)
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
        P.noNote = noNoteWhy([{ name: A.name, note: pa, curve: P.curveA, falling: P.fallingA, varies: varies.indexOf(A.name) >= 0, changes: changing.indexOf(A.name) >= 0 },
                              { name: B.name, note: pb, curve: P.curveB, falling: P.fallingB, varies: varies.indexOf(B.name) >= 0, changes: changing.indexOf(B.name) >= 0 }], band);
        // sum vs parts, at the real levels: (Ea + Eb + 2·Σab) / (Ea + Eb) over the beat and around the handover
        P.sum = { beatDb: sumChange(A.pub, B.pub, band, wa, wb, wShift, 0, WN) };
        if (P.handover) { var tc = peakS + toS(P.onsetMs); P.sum.handoverDb = sumChange(A.pub, B.pub, band, wa, wb, wShift, tc - toS(30), tc + toS(30)); }
        // phase at the handover. One delay lines up one frequency: same note -> the fundamentals (and a
        // check of what that shift does to the 2nd harmonics); an octave apart -> the shared frequency
        // (the lower track's 2nd harmonic vs the higher track's fundamental), if it has the energy.
        if (P.handover) {
            var t0 = peakS + toS(P.onsetMs), win = toS(30), hw = toS(40);
            var quiet = P.handover.leadVsCompareDb < -20;
            P.phase = { t0: t0, quiet: quiet, track: B.name, deg: null };
            var cRaw = pa && pb ? 1200 * Math.log(pb.f / pa.f) / Math.LN2 : 0, oct = Math.round(cRaw / 1200), cFold = cRaw - 1200 * oct;
            if (P.noNote) { P.phase.withheld = P.noNote.text; P.phase.fix = P.noNote.fix; }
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
            // no note in either track says nothing about the mix (two noisy tracks): it doesn't count as a problem
            if (P.phase.withheld) P.phase.verdict = quiet || (!pa && !pb && !changing.length) ? "ok" : "warn";
            else if (oct === 0) {
                var phA = phaseAt(wa, waveSR, pa.f, t0 - win, t0, t0), phB = phaseAt(wb, waveSR, pb.f, t0, t0 + win, t0);
                var dphi = wrapPi(phB - phA), deg = dphi * 180 / Math.PI, ad = Math.abs(deg);
                var shiftMs = dphi / (2 * Math.PI * pb.f) * 1000;    // > 0: delay the compare; < 0: move it earlier
                P.phase.deg = deg; P.phase.shiftMs = shiftMs; P.phase.delayMs = shiftMs; P.phase.freq = pb.f;
                var act = ad <= 60 ? "none" : (ad >= 135 ? "flip" : "shift");
                P.phase.fix = act === "none" ? "in phase" : (act === "flip" ? "flip polarity of " + B.name :
                    (shiftMs > 0 ? "delay " + B.name + " " + shiftMs.toFixed(1) + " ms" : "move " + B.name + " " + (-shiftMs).toFixed(1) + " ms earlier"));
                P.phase.verdict = quiet ? "ok" : verdict(ad, 60, 120);
                // levels for the PHASE picture (1.3.0): each track's own note, fitted over 40 ms either side of the handover
                var sa = fit2(wa, waveSR, pa.f, t0 - hw, t0, t0), sb = fit2(wb, waveSR, pb.f, t0, t0 + hw, t0);
                if (sa && sb) P.phase.fit = { a: sa.a1, b: sb.a1 };
                // the same move at the 2nd harmonics (Low band)
                var fA = fit2(la, waveSR, pa.f, t0 - hw, t0, t0), fB = fit2(lb, waveSR, pb.f, t0, t0 + hw, t0);
                if (fA && fB) {
                    var rA = db(fA.a2 * fA.a2 / (fA.a1 * fA.a1)), rB = db(fB.a2 * fB.a2 / (fB.a1 * fB.a1));
                    // a 2nd harmonic counts only above -24 dB and clearly above the decay residue (1.3.0)
                    var resA = h2Residue(la, waveSR, pa.f, t0 - hw, t0, t0, fA.p1), resB = h2Residue(lb, waveSR, pb.f, t0, t0 + hw, t0, fB.p1);
                    var mA = rA - Math.max(H2_MIN_DB, resA + H2_RESIDUE_DB), mB = rB - Math.max(H2_MIN_DB, resB + H2_RESIDUE_DB);
                    if (mA < 0 || mB < 0) {
                        var wA = mA < mB;
                        P.phase.h2 = { weak: wA ? A.name : B.name, weakDb: wA ? rA : rB, residue: (wA ? rA >= H2_MIN_DB : rB >= H2_MIN_DB) };
                    }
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
                        P.phase.fit = { a: lowIsA ? gA.a2 : gA.a1, b: lowIsA ? gB.a1 : gB.a2 };   // both at the shared frequency (Low band)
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
    // A time shift that lines up the compare with the lead (1.3.0): Align Delay (Max for Live) before Spektra
    // first. It only delays, so "earlier" delays the lead instead (guide 6.1); Track Delay can go either way.
    var SHIFT_NOTE = "Put Align Delay before Spektra so Spektra hears the shift; Spektra may not see Track Delay. One delay lines up one frequency.";
    var PUMP_PHASE_NOTE = "If Spektra Pump (Band Sub or Low) is on this track, its crossover already turns the phase, even at 0 dB ducking: measure with Pump in place.";
    function shiftFix(an, bn, ms, full) {
        var x = Math.abs(ms).toFixed(1);
        if (ms >= 0) return full ? "Align Delay on " + bn + ", before Spektra: +" + x + " ms (or " + bn + "'s Track Delay +" + x + " ms)" : "Align Delay on " + bn + " +" + x + " ms";
        return full ? "Align Delay on " + an + ", before Spektra: +" + x + " ms, so " + bn + " comes " + x + " ms earlier (or " + bn + "'s Track Delay \u2212" + x + " ms)" : "Align Delay on " + an + " +" + x + " ms (" + bn + " earlier)";
    }
    // Latency before Spektra can shift a track's timing readings (see spektra.js), so times between two tracks can
    // be off by up to the difference. This only says so: the readings and the advice stay as measured. A member that doesn't
    // report its latency (older Spektra) counts as 0. null below LATENCY_DIFF_MS.
    var LATENCY_DIFF_MS = 0.1;
    function beforeMs(m) { return m && m.latency && m.latency.beforeMs > 0 ? m.latency.beforeMs : 0; }
    function pairLatency(a, b) {
        var la = beforeMs(a), lb = beforeMs(b), d = la - lb, x = Math.abs(d);
        if (!(x > LATENCY_DIFF_MS + 1e-6)) return null;
        var who = d > 0 ? a.name : b.name, other = d > 0 ? b.name : a.name;
        var short = who + " has " + x.toFixed(1) + " ms " + (Math.min(la, lb) > 0 ? "more latency before Spektra than " + other : "latency before Spektra");
        return { diffMs: d, brief: who + ": +" + Math.max(la, lb).toFixed(1) + " ms latency", short: short, note: short + ": timing readings can be off by up to that much. Move latency-inducing devices after Spektra." };
    }
    // Problems in the group, worst first: each with the measured value, the target and one fix with a
    // stock Live device and a setting (site/guide/kick-bass.html section 9). Nothing is listed when the
    // reading isn't reliable: a silent track, a waveform that varies from beat to beat, advice withheld.
    function whatToFix(res, byId) {
        var out = [], P = res.pair, A = byId[res.lead], B = res.compare ? byId[res.compare] : null;
        var an = A ? A.m.name : "", bn = B ? B.m.name : "", pairKey = an + " \u2192 " + bn, i;
        var add = function (kind, key, sev, score, title, value, target, fix, note, short) {
            out.push({ kind: kind, key: kind + "|" + key, severity: sev, score: score, title: title, value: value, target: target, fix: fix, note: note || null, short: short || fix,
                   latency: P && P.latency && (kind === "overlap" || kind === "phase" || kind === "wave") ? P.latency.note : null,
                   tracks: kind === "mono" ? [key] : (kind === "headroom" ? [] : [an, bn]) });
        };
        var f1 = function (x) { return (Math.round(x * 10) / 10).toFixed(1); };
        var playing = function (R) { return R.playing === undefined ? R.active : R.playing; };   // any band (1.4.1)
        // Every check says whether it was judged now (and if not, why); na = doesn't apply here. "Fixed" and
        // "OK" may only be claimed for checks judged now (1.2.2).
        var checks = [], lite = !(res.matrix && res.matrix.length);
        var chk = function (kind, key, judged, ok, reason, na) { checks.push({ kind: kind, key: kind + "|" + key, judged: !!judged, ok: judged ? !!ok : null, reason: judged ? null : reason, na: !!na }); };
        var PAIR_KINDS = lite ? ["overlap", "tuning", "phase", "wave"] : ["overlap", "tuning", "phase", "wave", "clash"];
        if (!(P && !P.silent && A && B && A.R.active && B.R.active)) {
            var quietR = !A || !B ? null : ((!B.R.active || (P && P.silent && B.R.max <= A.R.max)) ? B.R : A.R);
            var why = !quietR ? "no second track to compare" : quietR.name + (playing(quietR) && res.band !== "full" ? " has nothing " + (res.band === "sub" ? "below 120 Hz" : "below 250 Hz") : " is silent");
            if (A && B) PAIR_KINDS.forEach(function (k) { chk(k, pairKey, false, null, why); });
        }
        if (P && !P.silent && A && B && A.R.active && B.R.active) {
            var varies = P.varies && P.varies.length, vWhy = varies ? P.varies.join(" + ") + " varies beat to beat" : null;
            // layers of one sound (shared waveform): overlap, handover phase and clash don't apply, only alignment
            var layers = P.wave && P.wave.layer && !varies;
            if (layers) chk("overlap", pairKey, false, null, "layers of one sound", true);
            else if (!P.handover) chk("overlap", pairKey, false, null, "no handover found (" + bn + " doesn't start after " + an + "'s hit)");
            else chk("overlap", pairKey, true, P.handover.verdict === "ok");
            var ph0 = P.phase, noNote = P.noNote ? P.noNote.reason : null;
            if (noNote || varies) chk("tuning", pairKey, false, null, noNote || vWhy);
            else chk("tuning", pairKey, true, P.tuning.verdict === "ok");
            if (layers) chk("phase", pairKey, false, null, "layers of one sound", true);
            else if (!ph0) chk("phase", pairKey, false, null, vWhy || "no handover found");
            else if (noNote || varies) chk("phase", pairKey, false, null, noNote || vWhy);
            else if (ph0.withheld || ph0.deg === null) chk("phase", pairKey, false, null, ph0.withheld || "no reading");
            else chk("phase", pairKey, true, ph0.quiet || ph0.verdict === "ok");
            if (varies) chk("wave", pairKey, false, null, vWhy);
            else if (!P.wave) chk("wave", pairKey, false, null, "no waveform reading");
            else chk("wave", pairKey, true, !layers || P.wave.verdict === "ok");
            if (P.handover && P.handover.verdict !== "ok" && !layers) {
                var g = overlapPeakGain(A.m, B.m);
                // Shape the lead, not the compare (guide 7.1). Ducking the compare only helps for notes that start under
                // the lead's hit: Pump's presets are back to 0 dB at 25 % of the beat, where a rolling bass starts (1.3.0).
                var startPct = P.onsetMs !== null && res.beatMs ? 100 * (P.onsetMs - (P.leadOnsetMs || 0)) / res.beatMs : 0, late = startPct >= 23 && !(P.compareUnderHitDb > -12);     // onsets read ~0-3 % late
                var peakNote = g > 0.5 ? "The overlap also adds about " + f1(g) + " dB of peak: a shorter tail gives that back." : "The overlap adds no peak here (" + an + "'s own hit is the loudest moment): fixing it is for clarity, not headroom.";
                add("overlap", pairKey, P.handover.verdict, P.handover.overlapMs / 5, "Overlap " + pairKey, Math.round(P.handover.overlapMs) + " ms", "\u2264 5 ms",
                    late ? "Shorten " + an + "'s decay (DS Kick Decay, Operator amp Decay), or a Gate on " + an + " (Threshold about 12 dB under its peak, Release ~10 ms), or Shaper \u2192 Utility Gain on " + an :
                        "Shorten " + an + "'s decay (DS Kick Decay, Operator amp Decay), or a Gate on " + an + "; for " + bn + "'s notes under the hit, Spektra Pump on " + bn + ": Follow \u2192 " + an + ", Psy roll (its Sub/Low crossover turns " + bn + "'s phase: recheck Handover phase)",
                    (late ? "Ducking " + bn + " doesn't help here: it starts at " + Math.round(startPct) + " % of the beat, where Pump's curves are back to 0 dB. " : "") + peakNote,
                    late ? "Shorten " + an + "'s decay, or Gate on " + an : "Shorten " + an + "'s decay, Gate on " + an + ", or Pump on " + bn);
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
                    flip ? "Utility on " + bn + ": Phase \u00d8 L and \u00d8 R on" : shiftFix(an, bn, ph.shiftMs, true) + ", or the synth's oscillator Phase with retrigger on",
                    [P.sum && P.sum.handoverDb !== undefined && P.sum.handoverDb !== null ? "Sum vs parts at the handover: " + (P.sum.handoverDb >= 0 ? "+" : "\u2212") + f1(Math.abs(P.sum.handoverDb)) + " dB." : null,
                     flip ? null : SHIFT_NOTE, PUMP_PHASE_NOTE].filter(Boolean).join(" "),
                    flip ? "Utility on " + bn + ": Phase \u00d8 L+R" : shiftFix(an, bn, ph.shiftMs, false));
            }
            var W = P.wave;
            if (W && layers && W.verdict !== "ok") {                  // only layers of one sound share a waveform
                var flipW = W.r < 0, m = /delay (lead|compare) ([\d.]+) ms/.exec(W.fix || "");
                add("wave", pairKey, W.verdict, Math.abs(W.r), "Layers " + pairKey + (flipW ? ": opposite polarity" : ": out of time"), "wave r " + W.r.toFixed(2) + (m ? ", " + m[2] + " ms apart" : ""), "near +1, lag 0",
                    (flipW ? "Utility on " + bn + ": Phase \u00d8 L and \u00d8 R on" : "") + (flipW && m ? "; then " : "") + (m ? "Align Delay on " + (m[1] === "lead" ? an : bn) + ", before Spektra: +" + m[2] + " ms (or its Track Delay +" + m[2] + " ms)" : ""),
                    flipW ? "Flipping brings back the sub they cancel; turn the layers back down to the old loudness before reading the peak." :
                        "Aligning is for the sound; turn the layers back down and read the peak, aligned transients can peak higher.",
                    flipW ? "Utility on " + bn + ": Phase \u00d8 L+R" : (m ? "Align Delay on " + (m[1] === "lead" ? an : bn) + " +" + m[2] + " ms" : "align the layers"));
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
            if (!playing(R)) chk("mono", R.name, false, null, R.name + " is silent");
            else if (!mo || !mo.hasSub) { chk("mono", R.name, false, null, R.name + " has no sub" + (mo && mo.edge ? " (its sound starts above 120 Hz)" : ""), true); checks[checks.length - 1].nosub = true; }
            else chk("mono", R.name, true, mo.verdict === "ok");
            if (!playing(R) || !mo || !mo.hasSub || mo.verdict === "ok") return;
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
            var Lw = 0; for (j = 0; j < SLOTS; j++) Lw += m.pub.ms.low[j];
            var subDb = db((M + S) / SLOTS), subRel = db(M + S) - db(Lw + S);
            var mono = subDb < -60 ? { hasSub: false, verdict: "ok" } : (subRel < SUB_REL_DB ? { hasSub: false, verdict: "ok", edge: true, subRel: subRel } :
                { hasSub: true, subDb: subDb, subRel: subRel, sideToMid: db(S) - db(M), corr: (M - S) / (M + S) });
            if (mono.hasSub) mono.verdict = verdict(mono.sideToMid, -20, -10);
            // active with hysteresis (opts.wasActive from the previous analysis): a quiet track hovering at the
            // threshold, e.g. a loop with silent bars, must not flip in and out of the matrix
            var on = opts.wasActive && opts.wasActive[m.id] ? e.max > -76 : e.max > -70;
            // playing at all (any band): a high-passed track is not "silent" in the Sub band, it has nothing there (1.4.1)
            var fmax = -200; for (j = 0; j < SLOTS; j++) fmax = Math.max(fmax, m.pub.ms.full[j]);
            var R = { id: m.id, name: m.name, color: m.color, env: e.env, envT: e.envT, max: e.max, active: on, playing: on || db(fmax) > -70, mono: mono, repeatDb: repeatability(m.pub, band), minor: m.pub.minor, latency: m.latency || null };
            res.members.push(R); byId[m.id] = { m: m, R: R };
        });
        // pair: default lead = the loudest member in the band, compare = next loudest
        var sorted = res.members.slice().sort(function (a, b) { return b.max - a.max; });
        var lead = byId[opts.lead] ? opts.lead : sorted[0].id;
        var compare = byId[opts.compare] && opts.compare !== lead ? opts.compare : (sorted.filter(function (x) { return x.id !== lead; })[0] || {}).id;
        res.lead = lead; res.compare = compare;
        if (compare) res.pair = analysePair(byId[lead].m, byId[compare].m, band, res.key, slotMs, waveSR, opts.lite);
        if (res.pair) res.pair.latency = pairLatency(byId[lead].m, byId[compare].m);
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

    return { SLOTS: SLOTS, WN: WN, BAR_HIST: BAR_HIST, NOTE_HIST: NOTE_HIST, FINE: FINE, PEAK_HIST: PEAK_HIST, headroomOf: headroomOf, pairLatency: pairLatency, whatToFix: whatToFix, fixValues: fixValues, LAYER_R: LAYER_R, CLASH_CONFLICT: CLASH_CONFLICT, BANDS: BANDS, BAND_LABEL: BAND_LABEL, SUB_HZ: SUB_HZ, LOW_HZ: LOW_HZ,
             Publisher: Publisher, analyse: analyse, analysePair: analysePair, pitch: pitch, pitchCurve: pitchCurve, attackOf: attackOf, timeFreq: timeFreq, refine: refine, phaseAt: phaseAt, noteOf: noteOf,
             repeatability: repeatability, sumChange: sumChange, REPEAT_WARN_DB: REPEAT_WARN_DB, noteInfo: noteInfo, fit2: fit2, onsetsOf: onsetsOf,
             spectrum: spectrum, xcorr: xcorr, pearson: pearson, lowpass: lowpass, bq: bq, db: db };
})();

if (typeof module !== "undefined" && module.exports) module.exports = SpektraGroup;
