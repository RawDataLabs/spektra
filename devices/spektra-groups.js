var SPEKTRA_VERSION = "1.6.2";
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

/*
 * Spektra Groups: group store (portable).
 *
 * Each Spektra instance owns a device-local buffer~ (---spektra_pub, so the
 * name is unique per device but still a global Max symbol). It writes its
 * Publisher summary there in the flat layout below, and announces itself in
 * the shared Dict "spektra_groups" (any device in the Set can read both):
 *
 *   key <id>      -> {"id","group","name","color","buf","t","state","beats","lat"}   (heartbeat ~1 s)
 *                    lat: {"b": ms before Spektra, "a": ms after it, "d": [[device, ms, 1 on / 0 off], ...] before it}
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
 *   minor >= 5          latency of the devices around Spektra: [ms before it, ms after it, 1 = known, 0]
 * A reader keeps working with a member of an older minor and shows "update Spektra on <track>"
 * for the readings that need the newer data.
 */
var SpektraStore = (function (G) {
    var MAGIC = 7331, VERSION = 1, H = 16;
    var MS_KEYS = ["sub", "side", "low", "full"], WAVE_KEYS = ["sub", "low", "full"], BAR_STRIDE = 13;
    var OFF_MS = H, OFF_W = OFF_MS + MS_KEYS.length * G.SLOTS, OFF_BARS = OFF_W + WAVE_KEYS.length * G.WN;
    var FRAMES_V1 = OFF_BARS + G.BAR_HIST * BAR_STRIDE;
    var MINOR = 5, OFF_NOTES = FRAMES_V1, NOTE_STRIDE = 16;
    var FRAMES_V2 = OFF_NOTES + 4 + G.NOTE_HIST * NOTE_STRIDE, OFF_FINE = FRAMES_V2;
    var FRAMES_V3 = OFF_FINE + 2 * G.FINE, OFF_PEAK = FRAMES_V3;
    var FRAMES_V4 = OFF_PEAK + 4, OFF_LAT = FRAMES_V4;
    var FRAMES = OFF_LAT + 4;
    var FRAMES_OF = { 1: FRAMES_V1, 2: FRAMES_V2, 3: FRAMES_V3, 4: FRAMES_V4, 5: FRAMES };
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
        var lt = pub.latency;
        out[OFF_LAT] = lt ? lt.beforeMs : 0; out[OFF_LAT + 1] = lt ? lt.afterMs : 0; out[OFF_LAT + 2] = lt ? 1 : 0; out[OFF_LAT + 3] = 0;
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
        if (minor >= 5 && a[OFF_LAT + 2] === 1) p.latency = { beforeMs: a[OFF_LAT], afterMs: a[OFF_LAT + 1], devices: [] };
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
    // The registry entry follows a latency change within a tick and names the devices; the buffer has the
    // figures of the last written beat. null: not known (an older Spektra, or its chain can't be read).
    function latencyOf(info, p) {
        var l = info.lat;
        if (l && isFinite(l.b) && isFinite(l.a)) return { beforeMs: +l.b, afterMs: +l.a, devices: l.d && l.d.length ? l.d : [] };
        return (p && p.latency) || null;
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
            return { id: info.id, name: info.name, color: info.color, pub: c.pub, stale: !!info.stale, missing: !!info.missing, age: Date.now() - info.t, latency: latencyOf(info, c.pub) };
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
 * Motion: an animated skin calls setMotion(ms) with its frame cap (33 ms = ~30 fps in a
 * window, 66 ms = ~15 fps in the strip). While motion is on, the view requests one redraw per cap interval
 * whether or not anything changed, and never more often, input and data included, but still only while
 * active, open and painted by Max (the probe rule above applies unchanged). setMotion(0) (Classic, or
 * Calm) goes back to change-only redraws, exactly as without motion.
 *
 * Stats ("stats" message, or alt-click a view): one console line per view with paints/s,
 * redraw requests/s and paint times since the last stats line (or load).
 */
var PROBE_AFTER_MS = 1500, PROBE_MS = 500, ROLE_WAIT_MS = 1000;
function RenderGate(role) {
    var now = Date.now();
    this.role = role; this.active = 1; this.dirty = true; this.hiddenAt = 0; this.born = now; this.roleKnown = false;
    this.lastReq = 0; this.pendingSince = 0; this.lastPaint = 0; this.motionMs = 0;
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
    if (this.motionMs > 0) {                             // animated skin: one frame per cap interval (4 ms Task jitter allowed)
        if (now - this.lastReq < this.motionMs - 4) return false;
    } else if (!(this.dirty || changed)) return false;
    if (this.pendingSince && now - this.pendingSince > PROBE_AFTER_MS && now - this.lastReq < PROBE_MS) return false;
    this.request(now);
    return true;
};
// Animated skins: frame cap in ms (0 = off: Classic, or Calm). Returns true when it changed.
RenderGate.prototype.setMotion = function (ms) {
    ms = ms > 0 ? Math.max(16, +ms) : 0;
    if (ms === this.motionMs) return false;
    this.motionMs = ms; this.dirty = true;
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
        (this.motionMs ? ", motion cap " + this.motionMs + " ms" : "") + " over " + sec.toFixed(0) + " s (" + (this.active ? (this.painting(now) ? "shown" : "not painted by Max") : "hidden") + ")";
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
    // windows open in presentation: keep the presentation rect equal to the patching rect (v8ui needs both the same)
    try { jsthis.box.setboxattr("presentation_rect", [0, 0, bw, bh]); } catch (e3) { }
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
 * Spektra skins: one registry for the analyzer, the Group window and Spektra Pump.
 *
 *   SpektraSkins.ids                      ["classic", "dome", "terrain", "signal", "glyph", "bloom"]
 *   SpektraSkins.get(id)                  { id, label, alien, motion, analyzer (AlienSkins factory id or null), cost }
 *   SpektraSkins.index(v)                 skin id from an index (0-5, the menu order) or an id; unknown -> "classic"
 *   SpektraSkins.palette(kind, id, bg, prev)   kind "analyzer" | "group" | "pump"; prev = the last good palette
 *   SpektraSkins.frame(g, p, x, y, w, h, r)    card frame decoration (after the card's fill), no-op on Classic
 *   SpektraSkins.post(g, p, W, H, t)           post layer over a whole view (scanlines, glow), no-op on Classic
 *   SpektraSkins.mark(g, p, x, y, s)           header mark: the skin's name in the invented script (needs AlienKit)
 *   SpektraSkins.pumpFx(g, p, r, pts, t, on)   Pump's animated curve treatment, drawn UNDER the exact curve
 *
 * Classic is the palettes that lived in spektra.js (computePalette), group-ui.js (computePalette) and
 * pump-ui.js (palette) until 1.4.1, moved here unchanged: same arithmetic, same keys, so Classic renders
 * pixel-identical. The other skins start from Classic and replace background, accent and text colours
 * (palette keys stay the same, so no drawing code changes); verdict and track colours are only adjusted
 * where a skin's background would make them too faint (see contrastFix).
 * Needs readColor (render-gate.js). AlienKit (src/alien/kit.js) is optional: without it the script marks are skipped.
 */
var SpektraSkins = (function () {
    function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }
    function luma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }

    // ------------------------------------------------------------ Classic (moved unchanged)
    // spektra.js computePalette (analyzer strip + Big View); `prev` is the script's last palette (was `pal`)
    var DEFAULT_BG = [0.08, 0.085, 0.095, 1];
    function classicAnalyzer(bg, prev) {
        bg = bg || readColor("live_lcd_bg") || (prev ? prev.bg : DEFAULT_BG);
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
        p.caution = p.dark ? [1.0, 0.70, 0.25, 1] : [0.70, 0.38, 0.0, 1];   // latency before Spektra (1.5.1)
        p.meterRms = p.accent; p.meterPk = mix(p.accent, [1, 1, 1, 1], 0.5);
        p.corner = readColor("live_surface_bg") || (prev && prev.corner) || p.bgBot;
        return p;
    }
    // group-ui.js computePalette (Group window + Grp strip)
    function classicGroup(bg, prev) {
        bg = bg || readColor("live_lcd_bg") || (prev ? prev.bg : [0.08, 0.085, 0.095, 1]);
        var L = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2], p = { bg: bg, dark: L < 0.6 };
        if (L < 0.25) { p.accent = [0.30, 0.86, 0.95, 1]; p.text = [0.86, 0.9, 0.94, 1]; p.bgTop = mix(bg, [0.10, 0.16, 0.22, 1], 0.55); p.bgBot = mix(bg, [0, 0, 0, 1], 0.35); }
        else if (L < 0.6) { p.accent = [1.0, 0.72, 0.28, 1]; p.text = [0.95, 0.94, 0.9, 1]; p.bgTop = mix(bg, [0.30, 0.28, 0.25, 1], 0.35); p.bgBot = mix(bg, [0.08, 0.08, 0.09, 1], 0.45); }
        else { p.accent = [0.22, 0.30, 0.86, 1]; p.text = [0.16, 0.17, 0.22, 1]; p.bgTop = mix(bg, [1, 1, 1, 1], 0.55); p.bgBot = mix(bg, [0.80, 0.82, 0.88, 1], 0.35); }
        var d = p.dark;
        p.v = { ok: d ? [0.40, 0.88, 0.55, 1] : [0.10, 0.55, 0.28, 1], warn: [1.0, 0.70, 0.25, 1], bad: [1.0, 0.36, 0.33, 1],
                caution: d ? [1.0, 0.70, 0.25, 1] : [0.70, 0.38, 0.0, 1] };   // latency before Spektra: small text, darker on light
        p.panel = [p.text[0], p.text[1], p.text[2], d ? 0.045 : 0.06];
        p.grid = [p.text[0], p.text[1], p.text[2], d ? 0.08 : 0.12];
        p.gridMajor = [p.text[0], p.text[1], p.text[2], d ? 0.18 : 0.24];
        p.label = [p.text[0], p.text[1], p.text[2], 0.58];
        p.v.na = mix(p.text, bg, 0.45);                    // advice withheld: neutral, not a pass
        p.v.part = p.v.na;                                 // some checks not judged: not an all-clear
        p.corner = readColor("live_surface_bg") || (prev && prev.corner) || p.bgBot;
        return p;
    }
    // pump-ui.js palette
    function classicPump(bg, prev) {
        bg = bg || readColor("live_lcd_bg") || (prev ? prev.bg : [0.08, 0.085, 0.095, 1]);
        var L = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2], d = L < 0.6;
        var acc = L < 0.25 ? [0.30, 0.86, 0.95, 1] : (L < 0.6 ? [1.0, 0.72, 0.28, 1] : [0.22, 0.30, 0.86, 1]);
        var txt = L < 0.6 ? [0.9, 0.92, 0.94, 1] : [0.16, 0.17, 0.22, 1];
        var m = function (a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; };
        return { bg: bg, corner: readColor("live_surface_bg") || (prev && prev.corner) || m(bg, d ? [0, 0, 0, 1] : [0.82, 0.84, 0.9, 1], 0.35), dark: d, accent: acc, text: txt, top: m(bg, d ? [0.12, 0.15, 0.2, 1] : [1, 1, 1, 1], 0.45), bot: m(bg, d ? [0, 0, 0, 1] : [0.82, 0.84, 0.9, 1], 0.35),
                 grid: [txt[0], txt[1], txt[2], d ? 0.09 : 0.13], gridMajor: [txt[0], txt[1], txt[2], d ? 0.2 : 0.26], label: [txt[0], txt[1], txt[2], 0.58],
                 kick: d ? [1.0, 0.45, 0.33, 1] : [0.86, 0.30, 0.18, 1], bass: d ? [0.33, 0.66, 1.0, 1] : [0.12, 0.42, 0.85, 1], warn: [1.0, 0.36, 0.33, 1] };
    }
    var CLASSIC = { analyzer: classicAnalyzer, group: classicGroup, pump: classicPump };

    // ------------------------------------------------------------ alien skins
    // Each skin: the colours of its analyzer display (src/alien/skins/*.js) for a dark and a light Live theme
    // (mid uses dark, like the analyzer skins). top/bot = view background, accent, text, alien (script marks),
    // edge (frames), and decoration: frame style, scanlines, glow.
    var SKINS = [
        { id: "classic", label: "Classic", alien: "", motion: false, analyzer: null, cost: "as Spektra 1.4.1" },
        { id: "dome", label: "Dome", alien: "xenotech dome", motion: true, analyzer: "radar", cost: "big \u2248 45 paths, 200-pt polar contour, 6 sweep wedges, 5 gradients",
          dark: { top: [0.01, 0.06, 0.06], bot: [0.0, 0.01, 0.015], accent: [0.35, 1.0, 0.80], text: [0.78, 1.0, 0.92], alien: [0.45, 1.0, 0.75], ghost: [1.0, 0.55, 0.30] },
          light: { top: [0.90, 0.94, 0.98], bot: [0.78, 0.85, 0.93], accent: [0.10, 0.30, 0.75], text: [0.08, 0.14, 0.30], alien: [0.10, 0.30, 0.70], ghost: [0.85, 0.40, 0.05] },
          frame: "brackets", glow: 0.10, scan: 0 },
        { id: "terrain", label: "Terrain", alien: "xeno terrain", motion: true, analyzer: "terrain", cost: "big \u2248 75 paths, 28 ridges \u00d7 96 pts (\u2248 5.4k segments)",
          dark: { top: [0.06, 0.01, 0.12], bot: [0.02, 0.0, 0.05], accent: [1.0, 0.55, 0.70], text: [0.95, 0.88, 0.98], alien: [1.0, 0.65, 0.80], ghost: [0.40, 1.0, 0.85] },
          light: { top: [0.98, 0.93, 0.80], bot: [0.94, 0.86, 0.72], accent: [0.55, 0.10, 0.30], text: [0.20, 0.10, 0.10], alien: [0.55, 0.15, 0.35], ghost: [0.0, 0.45, 0.50] },
          frame: "horizon", glow: 0.08, scan: 0 },
        { id: "signal", label: "Signal", alien: "deep space signal", motion: true, analyzer: "crt", cost: "big \u2248 40 paths, 6 trails + 3 glow (240 pts), scanlines in 1 fill",
          // the tube is always dark (as the analyzer skin): the light family gets the same tube
          dark: { top: [0.01, 0.045, 0.02], bot: [0.0, 0.01, 0.0], accent: [0.45, 1.0, 0.55], text: [0.78, 1.0, 0.82], alien: [0.45, 1.0, 0.55], ghost: [1.0, 0.70, 0.25] },
          light: null, frame: "bezel", glow: 0.06, scan: 0.16 },
        { id: "glyph", label: "Glyph", alien: "xenoglyph", motion: true, analyzer: "glyphs", cost: "big \u2248 25 paths, ~3k glyph segments in 7 strokes",
          dark: { top: [0.04, 0.03, 0.07], bot: [0.0, 0.0, 0.01], accent: [0.75, 1.0, 0.35], text: [0.86, 0.88, 0.96], alien: [0.75, 1.0, 0.35], ghost: [1.0, 0.62, 0.25] },
          light: { top: [0.93, 0.88, 0.78], bot: [0.80, 0.72, 0.60], accent: [0.45, 0.10, 0.40], text: [0.15, 0.10, 0.08], alien: [0.45, 0.10, 0.40], ghost: [0.85, 0.30, 0.05] },
          frame: "chamfer", glow: 0.0, scan: 0 },
        { id: "bloom", label: "Bloom", alien: "abyssal bloom", motion: true, analyzer: "bloom", cost: "big \u2248 30 paths, 84 tendrils in 6 bezier strokes, 4 gradients",
          dark: { top: [0.0, 0.06, 0.10], bot: [0.0, 0.0, 0.02], accent: [0.30, 1.0, 0.88], text: [0.80, 0.96, 0.96], alien: [0.45, 1.0, 0.85], ghost: [1.0, 0.76, 0.32] },
          light: { top: [0.88, 0.97, 0.96], bot: [0.70, 0.86, 0.86], accent: [0.0, 0.45, 0.45], text: [0.10, 0.14, 0.22], alien: [0.0, 0.45, 0.45], ghost: [0.85, 0.35, 0.10] },
          frame: "round", glow: 0.14, scan: 0 }
    ];
    var BY = {}, IDS = [];
    for (var i = 0; i < SKINS.length; i++) { BY[SKINS[i].id] = SKINS[i]; IDS.push(SKINS[i].id); }
    function get(id) { return BY[id] || BY.classic; }
    function index(v) {
        if (typeof v === "number" || /^\d+$/.test(String(v))) { var k = +v | 0; return IDS[k] || "classic"; }
        return BY[String(v)] ? String(v) : "classic";
    }

    // WCAG relative luminance / contrast (colours 0-1); used to keep verdicts and track colours readable
    function lin(c) { return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
    function relLum(c) { return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]); }
    function contrast(a, b) { var x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
    // move c towards white (dark view) or black (light view) until it reaches `min` against bg (or 8 steps)
    function contrastFix(c, bg, dark, min) {
        var out = [c[0], c[1], c[2], c[3] === undefined ? 1 : c[3]];
        for (var k = 0; k < 8 && contrast(out, bg) < min; k++) { var m2 = mix(out, dark ? [1, 1, 1, 1] : [0, 0, 0, 1], 0.18); out = [m2[0], m2[1], m2[2], out[3]]; }
        return out;
    }
    function scheme(S, p) { return p.dark || !S.light ? S.dark : S.light; }
    function rgba4(c, a) { return [c[0], c[1], c[2], a === undefined ? 1 : a]; }
    // Replace background / accent / text of a Classic palette with the skin's; keep every key.
    function tint(kind, S, p, bg) {
        var forceDark = !S.light;                          // Signal: the tube stays dark in every Live theme
        if (forceDark && !p.dark) {                        // rebuild Classic as if on a dark Live theme, same keys
            var dbg = mix(bg, [0.05, 0.06, 0.06, 1], 0.9);
            p = CLASSIC[kind](dbg, null); p.bg = bg;
        }
        var C = scheme(S, p), d = p.dark, k = 0.86;
        var top = mix(p.bgTop || p.top || bg, rgba4(C.top), k), bot = mix(p.bgBot || p.bot || bg, rgba4(C.bot), k);
        var txt = rgba4(C.text), acc = rgba4(C.accent);
        p.skin = S.id; p.decor = { frame: S.frame, glow: S.glow, scan: S.scan, alien: rgba4(C.alien), edge: acc, name: S.alien };
        p.accent = acc; p.text = txt;
        if (kind === "pump") { p.top = top; p.bot = bot; } else { p.bgTop = top; p.bgBot = bot; }
        if (p.grid) p.grid = [txt[0], txt[1], txt[2], p.grid[3]];
        if (p.gridMajor) p.gridMajor = [txt[0], txt[1], txt[2], p.gridMajor[3]];
        if (p.label) p.label = [txt[0], txt[1], txt[2], p.label[3]];
        if (p.ghost) p.ghost = rgba4(C.ghost);
        if (kind === "analyzer") { p.accent2 = mix(acc, rgba4(C.ghost), 0.5); p.meterRms = acc; p.meterPk = mix(acc, [1, 1, 1, 1], 0.5); }
        // the surface around the view: a little of the skin too, so the rounded corners match
        p.corner = mix(p.corner, bot, 0.5);
        // readability on the skin's background (the mean of top and bottom): verdicts >= 3:1 for dark views,
        // >= 2.6:1 for light ones (Classic's amber "warn" is ~1.9:1 on its own light background)
        var ref = mix(top, bot, 0.5), min = d ? 3.0 : 2.6;
        // track colours (group-ui colorOf) are lifted to at least Classic's worst case on its own theme (2.3:1 light)
        p.ref = ref; p.trackMin = d ? 3.0 : 2.4;
        if (p.v) {
            p.v.ok = contrastFix(p.v.ok, ref, d, min); p.v.warn = contrastFix(p.v.warn, ref, d, min); p.v.bad = contrastFix(p.v.bad, ref, d, min);
            if (p.v.caution) p.v.caution = contrastFix(p.v.caution, ref, d, 4.0);
            if (kind === "group") { p.panel = [txt[0], txt[1], txt[2], p.panel[3]]; p.v.na = mix(txt, ref, 0.45); p.v.part = p.v.na; }
        }
        if (p.warn) p.warn = contrastFix(p.warn, ref, d, min);
        if (p.caution) p.caution = contrastFix(p.caution, ref, d, 4.6);
        if (p.kick) { p.kick = contrastFix(p.kick, ref, d, min); p.bass = contrastFix(p.bass, ref, d, min); }
        return p;
    }
    function palette(kind, id, bg, prev) {
        var p = CLASSIC[kind](bg, prev), S = get(id);
        if (S.id === "classic") return p;
        return tint(kind, S, p, p.bg);
    }

    // ------------------------------------------------------------ decoration (no-ops on Classic)
    function rgba(g, c, a) { g.set_source_rgba(c[0], c[1], c[2], a === undefined ? (c[3] === undefined ? 1 : c[3]) : a); }
    // Card frame, drawn after the card's own fill: same rectangle, no layout change.
    function frame(g, p, x, y, w, h, rad) {
        var D = p && p.decor; if (!D) return;
        var e = D.edge, c = Math.min(10, w / 6, h / 4), k;
        g.set_line_width(1);
        if (D.frame === "brackets") {                      // Dome: corner brackets
            rgba(g, e, p.dark ? 0.55 : 0.6);
            var L2 = Math.min(14, w / 5, h / 3);
            g.move_to(x + 0.5, y + L2); g.line_to(x + 0.5, y + 0.5); g.line_to(x + L2, y + 0.5);
            g.move_to(x + w - L2, y + 0.5); g.line_to(x + w - 0.5, y + 0.5); g.line_to(x + w - 0.5, y + L2);
            g.move_to(x + 0.5, y + h - L2); g.line_to(x + 0.5, y + h - 0.5); g.line_to(x + L2, y + h - 0.5);
            g.move_to(x + w - L2, y + h - 0.5); g.line_to(x + w - 0.5, y + h - 0.5); g.line_to(x + w - 0.5, y + h - L2);
            g.stroke();
        } else if (D.frame === "horizon") {                // Terrain: a glowing horizon line along the bottom edge
            for (k = 0; k < 3; k++) { rgba(g, e, [0.06, 0.14, 0.5][k]); g.set_line_width([5, 2.5, 1][k]); g.move_to(x + rad, y + h - 0.5); g.line_to(x + w - rad, y + h - 0.5); g.stroke(); }
            g.set_line_width(1);
        } else if (D.frame === "bezel") {                  // Signal: a CRT bezel line
            rgba(g, e, 0.28); g.rectangle_rounded(x + 0.5, y + 0.5, w - 1, h - 1, rad, rad); g.stroke();
        } else if (D.frame === "chamfer") {                // Glyph: cut corners + a glyph in the top-right cut
            rgba(g, e, p.dark ? 0.45 : 0.55);
            g.move_to(x + c, y + 0.5); g.line_to(x + w - c, y + 0.5); g.line_to(x + w - 0.5, y + c); g.line_to(x + w - 0.5, y + h - c);
            g.line_to(x + w - c, y + h - 0.5); g.line_to(x + c, y + h - 0.5); g.line_to(x + 0.5, y + h - c); g.line_to(x + 0.5, y + c); g.close_path(); g.stroke();
        } else if (D.frame === "round") {                  // Bloom: soft glowing rim
            for (k = 0; k < 2; k++) { rgba(g, e, [0.07, 0.3][k]); g.set_line_width([3, 1][k]); g.rectangle_rounded(x + 0.5, y + 0.5, w - 1, h - 1, rad, rad); g.stroke(); }
            g.set_line_width(1);
        }
    }
    // Post layer over the whole view: glow and scanlines, low alpha, nothing that hides text.
    function post(g, p, W, H) {
        var D = p && p.decor; if (!D) return;
        if (D.glow > 0) {                                  // a glow band behind the header only: cheap, and the cards keep their colours
            var e = D.edge, gh = Math.min(H * 0.35, 90), gr = g.pattern_create_linear(0, 0, 0, gh);
            gr.add_color_stop_rgba(0, e[0], e[1], e[2], D.glow * (p.dark ? 1 : 0.6));
            gr.add_color_stop_rgba(1, e[0], e[1], e[2], 0);
            g.set_source(gr); g.rectangle(0, 0, W, gh); g.fill();
        }
        if (D.scan > 0) {                                  // one fill of every other line pair
            for (var y = 1; y < H; y += 3) g.rectangle(0, y, W, 1);
            g.set_source_rgba(0, 0, 0, D.scan); g.fill();
        }
    }
    // The skin's name in the invented script, as a small header mark (baseline y, cap height s). Returns width.
    function mark(g, p, x, y, s) {
        var D = p && p.decor; if (!D || typeof AlienKit === "undefined") return 0;
        rgba(g, D.alien, 0.75); g.set_line_width(s > 6 ? 1.1 : 0.9);
        var w = AlienKit.alienText(g, D.name, x, y, s);
        g.stroke(); g.set_line_width(1);
        return w;
    }

    // ------------------------------------------------------------ Pump: animated curve treatment
    // Drawn under Pump's exact curve, grid and handles (they are drawn after, unchanged). pts = curve points
    // [[x 0-1, y 0-1]] (y down = more reduction), r = the plot rect, t = seconds, on = Pump on.
    function curveY(pts, x) {
        if (x <= pts[0][0]) return pts[0][1];
        for (var i = 1; i < pts.length; i++) if (x <= pts[i][0]) { var a = pts[i - 1], b = pts[i], u = b[0] > a[0] ? (x - a[0]) / (b[0] - a[0]) : 0; return a[1] + (b[1] - a[1]) * u; }
        return pts[pts.length - 1][1];
    }
    function pumpFx(g, p, r, pts, t, on) {
        var D = p && p.decor; if (!D || !pts || !pts.length) return;
        var e = D.edge, al = on ? 1 : 0.4, i, k, x, y, n = 48;
        // everything stays inside the plot rectangle: the header and labels around it are never covered
        var X = function (u) { return r.x + r.w * u; }, Y = function (v) { return r.y + r.h * Math.max(0, Math.min(1, v)); };
        var inY = function (y) { return Math.max(r.y, Math.min(r.y + r.h, y)); };
        if (p.skin === "dome") {                           // sweep beam: a bright band crossing the curve, blip where it meets it
            var u0 = (t / 2.2) % 1, gr = g.pattern_create_linear(X(u0) - 40, 0, X(u0), 0);
            gr.add_color_stop_rgba(0, e[0], e[1], e[2], 0); gr.add_color_stop_rgba(1, e[0], e[1], e[2], 0.22 * al);
            g.set_source(gr); g.rectangle(Math.max(r.x, X(u0) - 40), r.y, Math.min(40, X(u0) - r.x), r.h); g.fill();
            var by = Y(curveY(pts, u0));
            rgba(g, D.alien, 0.25 * al); g.arc(X(u0), by, 7, 0, Math.PI * 2); g.fill();
            rgba(g, D.alien, 0.9 * al); g.arc(X(u0), by, 2.5, 0, Math.PI * 2); g.fill();
        } else if (p.skin === "terrain") {                 // receding ridges of the curve, drifting to the horizon
            for (k = 6; k >= 1; k--) {
                var f = ((k - (t * 0.6) % 1) / 6), sc = 1 - f * 0.55, off = f * r.h * 0.42;
                for (i = 0; i <= n; i++) { x = i / n; y = inY(Y(0.5 + (curveY(pts, x) - 0.5) * sc) + off); if (!i) g.move_to(X(x), y); else g.line_to(X(x), y); }
                rgba(g, e, (0.32 - f * 0.26) * al); g.stroke();
            }
        } else if (p.skin === "signal") {                  // phosphor afterimages drifting down + a rolling refresh bar
            for (k = 1; k <= 4; k++) {
                var dy = ((t * 9 + k * 3.5) % 14);
                for (i = 0; i <= n; i++) { x = i / n; y = inY(Y(curveY(pts, x)) + dy); if (!i) g.move_to(X(x), y); else g.line_to(X(x), y); }
                rgba(g, e, (0.18 - k * 0.035) * al); g.set_line_width(1.2); g.stroke();
            }
            g.set_line_width(1);
            var ry = r.y + 12 + ((t * 40) % Math.max(1, r.h - 24)), gb = g.pattern_create_linear(0, ry - 12, 0, ry + 12);
            gb.add_color_stop_rgba(0, e[0], e[1], e[2], 0); gb.add_color_stop_rgba(0.5, e[0], e[1], e[2], 0.07 * al); gb.add_color_stop_rgba(1, e[0], e[1], e[2], 0);
            g.set_source(gb); g.rectangle(r.x, ry - 12, r.w, 24); g.fill();
        } else if (p.skin === "glyph") {                   // glyphs riding the curve, rewriting themselves
            if (typeof AlienKit === "undefined") return;
            var gw = 5, gh = 8, cnt = Math.floor(r.w / 14), tick = Math.floor(t * 3);
            rgba(g, D.alien, 0.5 * al); g.set_line_width(0.9);
            for (i = 0; i < cnt; i++) {
                x = (i + 0.5) / cnt; y = Math.min(r.y + r.h - gh - 1, Y(curveY(pts, x)) + 4);          // just under the curve
                AlienKit.glyph(g, Math.floor(AlienKit.hash(i, tick + (i % 5), 7) * 64), X(x) - gw / 2, y, gw, gh);
            }
            g.stroke(); g.set_line_width(1);
        } else if (p.skin === "bloom") {                   // tendrils hanging from the curve, swaying
            var tn = Math.floor(r.w / 10);
            for (i = 0; i < tn; i++) {
                x = (i + 0.5) / tn; var yy = Y(curveY(pts, x)), len = 10 + 16 * AlienKit_hash(i), sw = Math.sin(t * 1.7 + i * 0.9) * 5;
                g.move_to(X(x), yy); g.curve_to(X(x) + sw * 0.3, yy + len * 0.4, X(x) + sw, yy + len * 0.7, X(x) + sw * 0.6, Math.min(r.y + r.h, yy + len));
            }
            rgba(g, e, 0.10 * al); g.set_line_width(3); g.stroke_preserve();
            rgba(g, e, 0.35 * al); g.set_line_width(1); g.stroke();
        }
        g.set_line_width(1);
    }
    function AlienKit_hash(i) { var h = Math.sin(i * 12.9898) * 43758.5453; return h - Math.floor(h); }

    return { ids: IDS, skins: SKINS, get: get, index: index, palette: palette, classic: CLASSIC,
             frame: frame, post: post, mark: mark, pumpFx: pumpFx, contrast: contrast, relLum: relLum, mix: mix, fix: contrastFix };
})();

/*
 * AlienKit — helpers shared by every alien skin. Pure mgraphics calls on `g`
 * (pass `mgraphics` in v8ui), no DOM. In the device this file would be pasted
 * (or include()d) ahead of the skin functions in spektra.js.
 *
 * Skin interface (every skins/*.js file):
 *   AlienSkins.<id> = function () { return {
 *     id, label, alien, blurb, cost,
 *     draw(g, w, h, spectrum, peak, freeze, meters, time, theme, ui)
 *   }; }
 *   spectrum = { db: Float64Array(640) slope-applied dB on a 20 Hz–20 kHz log grid, f, n, floor, top }
 *   peak / freeze = Float64Array(640) or null (freeze only while Freeze is on)
 *   meters = analyzer meters { pk[2], hold[2], ms[2], corr, active, clip[2], scope{L,R,n} }
 *   time = seconds, theme = AlienKit.theme(live_lcd_bg), ui = { hover:{x,y}|null, badges:[[text,key]], info }
 * Skins keep their own small state (history rings) inside the closure → script globals in v8ui.
 */
var AlienSkins = AlienSkins || {};
var AlienKit = (function () {
    var F_MIN = 20, F_MAX = 20000, LR = Math.log(F_MAX / F_MIN);
    var FONT = "Ableton Sans Medium", FONT_BOLD = "Ableton Sans Bold";
    var NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    var TAU = Math.PI * 2;

    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
    function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }
    function rgba(g, c, a) { g.set_source_rgba(c[0], c[1], c[2], a === undefined ? (c[3] === undefined ? 1 : c[3]) : a); }
    function fx(f, r) { return r.x + r.w * Math.log(f / F_MIN) / LR; }
    function xf(x, r) { return F_MIN * Math.exp(LR * (x - r.x) / r.w); }
    function u2f(u) { return F_MIN * Math.exp(LR * u); }
    function f2u(f) { return Math.log(f / F_MIN) / LR; }
    function norm(db, spec) { return clamp((db - spec.floor) / (spec.top - spec.floor), 0, 1); }
    function sampleDb(arr, f) {
        var n = arr.length, p = clamp((n - 1) * f2u(f), 0, n - 1.0001), i = Math.floor(p), t = p - i;
        return arr[i] * (1 - t) + arr[i + 1] * t;
    }
    function luma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
    function theme(bg) {
        var L = luma(bg);
        return { bg: bg, luma: L, family: L < 0.25 ? "dark" : (L < 0.6 ? "mid" : "light"), dark: L < 0.6,
                 ink: L < 0.6 ? [0.88, 0.92, 0.95] : [0.12, 0.13, 0.18] };
    }
    // Deterministic hash → [0,1). Used for stateless particles, glyph choice, flicker.
    function hash(a, b, c) {
        var h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x632be5ab, 0xc2b2ae35) ^ Math.imul((c | 0) + 0x27d4eb2f, 0x165667b1);
        h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
        return (h >>> 0) / 4294967296;
    }
    // Log-spaced band reduction (max dB per band). Index ranges cached per (n, nb, fLo, fHi).
    var bandCache = {};
    function bandIndex(n, nb, fLo, fHi) {
        var key = n + ":" + nb + ":" + fLo + ":" + fHi, c = bandCache[key];
        if (c) return c;
        c = { i0: new Int32Array(nb), i1: new Int32Array(nb), fc: new Float64Array(nb) };
        var r = fHi / fLo;
        for (var b = 0; b < nb; b++) {
            var lo = fLo * Math.pow(r, b / nb), hi = fLo * Math.pow(r, (b + 1) / nb);
            var a = clamp(Math.floor((n - 1) * f2u(lo)), 0, n - 1), z = clamp(Math.ceil((n - 1) * f2u(hi)), 0, n - 1);
            c.i0[b] = a; c.i1[b] = Math.max(a, z); c.fc[b] = Math.sqrt(lo * hi);
        }
        bandCache[key] = c;
        return c;
    }
    function bands(arr, nb, out, fLo, fHi) {
        fLo = fLo || F_MIN; fHi = fHi || F_MAX;
        if (!out || out.length !== nb) out = new Float64Array(nb);
        var bi = bandIndex(arr.length, nb, fLo, fHi);
        for (var b = 0; b < nb; b++) {
            var m = -999;
            for (var i = bi.i0[b]; i <= bi.i1[b]; i++) if (arr[i] > m) m = arr[i];
            out[b] = m;
        }
        return out;
    }
    function bandFreq(b, nb, fLo, fHi) { fLo = fLo || F_MIN; fHi = fHi || F_MAX; return fLo * Math.pow(fHi / fLo, (b + 0.5) / nb); }

    function fmtHz(f) {
        if (f < 100) return f.toFixed(1) + " Hz";
        if (f < 1000) return f.toFixed(0) + " Hz";
        return (f / 1000).toFixed(f < 10000 ? 2 : 1) + " kHz";
    }
    function fmtDb(d) { return (d > 0 ? "+" : (d < 0 ? "\u2212" : "")) + Math.abs(d).toFixed(1) + " dB"; }
    function noteName(f) {
        if (!(f > 0)) return "";
        var midi = 69 + 12 * Math.log(f / 440) / Math.LN2, n = Math.round(midi), cents = Math.round((midi - n) * 100);
        return NOTE[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1) + " " + (cents >= 0 ? "+" : "") + cents + "c";
    }
    function shortHz(f) { return f >= 1000 ? (f / 1000) + "k" : String(f); }

    // ---------------------------------------------------------------- invented script
    // 64 glyphs on a 3×4 lattice: an optional vertical spine, 2–3 adjacent strokes, optional ring or dot.
    var NG = 64, GLYPHS = [];
    (function buildGlyphs() {
        var s = 7;
        function rnd() { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; }
        for (var k = 0; k < NG; k++) {
            var seg = [], spine = Math.floor(rnd() * 4);
            if (spine < 3) seg.push(spine / 2, 0, spine / 2, 1);
            var n = 2 + Math.floor(rnd() * 2);
            for (var j = 0; j < n; j++) {
                var c = Math.floor(rnd() * 3), r = Math.floor(rnd() * 4), d = Math.floor(rnd() * 4);
                var dc = [1, 0, 1, -1][d], dr = [0, 1, 1, 1][d];
                var c2 = c + dc, r2 = r + dr;
                if (c2 < 0 || c2 > 2 || r2 > 3) { c2 = c === 2 ? 1 : c + 1; r2 = r; }
                seg.push(c / 2, r / 3, c2 / 2, r2 / 3);
            }
            var ring = rnd() < 0.3 ? [Math.floor(rnd() * 3) / 2, Math.floor(rnd() * 4) / 3, 0.17] : null;
            var dot = rnd() < 0.3 ? [Math.floor(rnd() * 3) / 2, -0.25] : null;
            GLYPHS.push({ s: seg, ring: ring, dot: dot });
        }
    })();
    // Add glyph `id` to the current path inside box (x, y, w, h). Caller strokes.
    function glyph(g, id, x, y, w, h) {
        var G = GLYPHS[((id % NG) + NG) % NG], s = G.s;
        for (var i = 0; i < s.length; i += 4) {
            g.move_to(x + s[i] * w, y + s[i + 1] * h);
            g.line_to(x + s[i + 2] * w, y + s[i + 3] * h);
        }
        if (G.ring) {
            var rr = G.ring[2] * Math.min(w * 2, h), cx = x + G.ring[0] * w, cy = y + G.ring[1] * h;
            g.move_to(cx + rr, cy); g.arc(cx, cy, rr, 0, TAU);
        }
        if (G.dot) {
            var dx = x + G.dot[0] * w, dy = y + G.dot[1] * h * 0.5;
            g.move_to(dx, dy - 0.6); g.line_to(dx, dy + 0.6);
        }
    }
    function charGlyph(code) { return (code * 37 + 11) % NG; }
    // Invented script text. Baseline at y, cap height = size. Returns advance width. Caller strokes.
    function alienText(g, s, x, y, size) {
        var w = size * 0.5, adv = size * 0.78, x0 = x;
        for (var i = 0; i < s.length; i++) {
            var c = s.charCodeAt(i);
            if (c === 32) { x += adv * 0.6; continue; }
            glyph(g, charGlyph(c), x, y - size, w, size);
            x += adv;
        }
        return x - x0;
    }
    function alienWidth(s, size) {
        var w = 0;
        for (var i = 0; i < s.length; i++) w += s.charCodeAt(i) === 32 ? size * 0.78 * 0.6 : size * 0.78;
        return w;
    }

    // ---------------------------------------------------------------- shared UI
    function layout(W, H) {
        var big = H >= 220, mw = big ? 86 : 42, head = big ? 26 : 0;
        return { big: big, W: W, H: H, fs: big ? 11 : 8.5,
                 plot: { x: 1, y: 1 + head, w: W - mw - 3, h: H - 2 - head },
                 meter: { x: W - mw, y: 1 + head, w: mw - 1, h: H - 2 - head } };
    }
    function text(g, s, x, y) { g.move_to(x, y); g.show_text(s); }
    function textW(g, s) { return g.text_measure(s)[0]; }
    // Chamfered (cut-corner) panel path.
    function chamfer(g, x, y, w, h, c) {
        g.move_to(x + c, y); g.line_to(x + w - c, y); g.line_to(x + w, y + c); g.line_to(x + w, y + h - c);
        g.line_to(x + w - c, y + h); g.line_to(x + c, y + h); g.line_to(x, y + h - c); g.line_to(x, y + c); g.close_path();
    }
    // Hover readout: Latin Hz / dB / note (always readable) + an invented-script echo line.
    // P needs: panel, edge, ink, alien. (ax, ay) = anchor point; r = bounds.
    function readout(g, ax, ay, f, db, P, big, r, time) {
        var s = fmtHz(f) + "   " + (db === null || db === undefined ? "" : fmtDb(db) + "   ") + noteName(f);
        g.select_font_face(FONT);
        g.set_font_size(big ? 11.5 : 8.5);
        var pad = big ? 7 : 4, tw = textW(g, s), as = big ? 7 : 5;
        var w = tw + pad * 2, h = big ? 32 : 21;
        var bx = ax + 12; if (bx + w > r.x + r.w - 2) bx = ax - 12 - w;
        bx = clamp(bx, r.x + 2, r.x + r.w - w - 2);
        var by = clamp(ay - h - 10, r.y + 2, r.y + r.h - h - 2);
        rgba(g, P.panel);
        chamfer(g, bx, by, w, h, big ? 6 : 4); g.fill();
        rgba(g, P.edge, 0.75);
        g.set_line_width(1);
        chamfer(g, bx + 0.5, by + 0.5, w - 1, h - 1, big ? 6 : 4); g.stroke();
        // alien echo: glyphs "decode" left→right into the Latin line every ~2 s
        rgba(g, P.alien, 0.8);
        g.set_line_width(big ? 1.1 : 0.8);
        var code = String(Math.round(f)) + " " + (db === null || db === undefined ? "" : Math.round(db));
        alienText(g, code, bx + pad, by + pad + as - 1, as);
        g.stroke();
        rgba(g, P.ink);
        text(g, s, bx + pad, by + h - (big ? 7 : 4));
        // leader line
        rgba(g, P.edge, 0.5);
        g.move_to(ax, ay); g.line_to(bx < ax ? bx + w : bx, by + h / 2); g.stroke();
    }
    var BADGE_KEYS = { accent: "edge", ghost: "ghost", label: "ink" };
    // where the last badges and header text ended: room for what the host draws on top
    var last = { x: 0, y: 0, head: 0 };
    function badges(g, r, ui, P, big) {
        var items = ui.badges || [];
        last.x = r.x + r.w - 4; last.y = r.y + 4;
        if (!items.length) return;
        g.select_font_face(FONT_BOLD);
        g.set_font_size(big ? 10 : 7.5);
        var x = r.x + r.w - 4, y = r.y + 4, h = big ? 16 : 11;
        for (var i = 0; i < items.length; i++) {
            var s = items[i][0], c = P[BADGE_KEYS[items[i][1]]] || P.ink, w = textW(g, s) + (big ? 12 : 8);
            x -= w;
            rgba(g, P.panel); chamfer(g, x, y, w, h, 3); g.fill();
            rgba(g, c, 0.9); g.set_line_width(1); chamfer(g, x + 0.5, y + 0.5, w - 1, h - 1, 3); g.stroke();
            text(g, s, x + (big ? 6 : 4), y + h - (big ? 4.5 : 3));
            x -= 4;
        }
        last.x = x;
    }
    function header(g, Lo, P, skin, info) {
        g.select_font_face(FONT_BOLD);
        g.set_font_size(13);
        rgba(g, P.edge);
        text(g, "SPEKTRA", 10, 18);
        var x = 10 + textW(g, "SPEKTRA") + 10;
        rgba(g, P.alien, 0.9);
        g.set_line_width(1.2);
        x += alienText(g, skin.alien, x, 17, 10) + 8;
        g.stroke();
        g.select_font_face(FONT);
        g.set_font_size(11);
        rgba(g, P.ink, 0.85);
        text(g, skin.label, x, 18);
        x += textW(g, skin.label) + 14;
        rgba(g, P.ink, 0.5);
        if (info) text(g, info, x, 18);
        last.head = x + (info ? textW(g, info) : 0);
    }
    // Alien meters: segmented L/R pods (RMS cells, peak line, 1.5 s hold, clip),
    // correlation as an almond "eye" whose pupil drifts −1 … +1.
    var METER_MIN_DB = -60, DB_TOP = 6;
    function amp2db(a) { return 20 * Math.log(a > 1e-15 ? a : 1e-15) / Math.LN10; }
    function meterY(db, top, h) { return top + h * (DB_TOP - clamp(db, METER_MIN_DB, DB_TOP)) / (DB_TOP - METER_MIN_DB); }
    function meters(g, r, m, P, big) {
        var fs = big ? 9.5 : 7.5, eyeH = big ? 70 : 27, headH = big ? 14 : 10;
        var top = r.y + headH, h = r.h - headH - eyeH - 4;
        var bw = big ? 14 : 9, gap = big ? 6 : 3, x0 = r.x + (big ? 10 : 4);
        var cells = big ? 30 : 16, ch = h / cells;
        g.select_font_face(FONT); g.set_font_size(fs);
        // separator
        rgba(g, P.edge, 0.25); g.set_line_width(1);
        g.move_to(r.x - 1.5, r.y + 3); g.line_to(r.x - 1.5, r.y + r.h - 3); g.stroke();
        var c, k, x, lvl = [0, 0];
        for (c = 0; c < 2; c++) lvl[c] = m ? meterY(amp2db(Math.sqrt(m.ms[c])), top, h) : top + h;
        // unlit cells
        rgba(g, P.ink, P.dark ? 0.07 : 0.10);
        for (c = 0; c < 2; c++) {
            x = x0 + c * (bw + gap);
            for (k = 0; k < cells; k++) { var yy = top + k * ch; if (yy + ch <= lvl[c]) g.rectangle(x + 1, yy + 0.5, bw - 2, ch - 1); }
        }
        g.fill();
        // lit cells, gradient warn → accent2 → accent
        var gr = g.pattern_create_linear(0, top, 0, top + h);
        gr.add_color_stop_rgba(0, P.warn[0], P.warn[1], P.warn[2], 0.95);
        gr.add_color_stop_rgba(0.18, P.meter2[0], P.meter2[1], P.meter2[2], 0.95);
        gr.add_color_stop_rgba(1, P.meter[0], P.meter[1], P.meter[2], 0.85);
        g.set_source(gr);
        for (c = 0; c < 2; c++) {
            x = x0 + c * (bw + gap);
            for (k = 0; k < cells; k++) { var y2 = top + k * ch; if (y2 + ch > lvl[c]) g.rectangle(x + 1, y2 + 0.5, bw - 2, ch - 1); }
        }
        g.fill();
        rgba(g, P.ink, 0.6);
        text(g, "L", x0 + bw / 2 - textW(g, "L") / 2, r.y + headH - 3);
        text(g, "R", x0 + bw + gap + bw / 2 - textW(g, "R") / 2, r.y + headH - 3);
        if (m) {
            for (c = 0; c < 2; c++) {
                x = x0 + c * (bw + gap);
                var yp = meterY(amp2db(m.pk[c]), top, h);
                rgba(g, P.ink, 0.9); g.rectangle(x - 1, yp, bw + 2, 1.5); g.fill();
                var yh = meterY(amp2db(m.hold[c]), top, h);
                rgba(g, m.hold[c] >= 1 ? P.warn : P.edge, 0.9);
                g.move_to(x - 2, yh - 1.5); g.line_to(x, yh); g.line_to(x - 2, yh + 1.5); g.close_path(); g.fill();
                if (m.clip[c]) { rgba(g, P.warn); g.rectangle(x, top - 3, bw, 2.5); g.fill(); }
            }
        }
        var sx = x0 + 2 * (bw + gap) - gap + 3, ticks = big ? [0, -6, -12, -18, -24, -36, -48] : [0, -12, -24, -48];
        rgba(g, P.ink, 0.5);
        for (var t = 0; t < ticks.length; t++) {
            var ty = meterY(ticks[t], top, h);
            g.rectangle(sx, Math.round(ty), 3, 1); g.fill();
            if (big || r.w > 40) text(g, String(Math.abs(ticks[t])), sx + 5, ty + fs * 0.35);
        }
        if (big && m) {
            rgba(g, P.ink, 0.85);
            var pkdb = Math.max(amp2db(m.hold[0]), amp2db(m.hold[1]));
            text(g, "Pk " + (pkdb < -99 ? "-inf" : pkdb.toFixed(1)), r.x + 6, top + h + 13);
        }
        // correlation eye
        var ew = r.w - (big ? 12 : 8), eh = big ? 14 : 9, ex = r.x + (r.w - ew) / 2, ey = r.y + r.h - (big ? 22 : 12);
        var ecx = ex + ew / 2;
        g.move_to(ex, ey); g.curve_to(ex + ew * 0.3, ey - eh, ex + ew * 0.7, ey - eh, ex + ew, ey);
        g.curve_to(ex + ew * 0.7, ey + eh, ex + ew * 0.3, ey + eh, ex, ey); g.close_path();
        rgba(g, P.panel); g.fill_preserve();
        rgba(g, P.edge, 0.55); g.set_line_width(1); g.stroke();
        var v = m ? m.corr : 0, on = m && m.active, col = v < 0 ? P.warn : P.meter;
        var px = ecx + v * (ew / 2 - eh * 0.6), pr = eh * 0.55;
        if (on) {
            rgba(g, col, 0.25); g.move_to(px + pr * 1.6, ey); g.arc(px, ey, pr * 1.6, 0, TAU); g.fill();
            rgba(g, col, 1); g.move_to(px + pr, ey); g.arc(px, ey, pr, 0, TAU); g.fill();
            rgba(g, P.panel, 1); g.rectangle(px - 0.75, ey - pr * 0.7, 1.5, pr * 1.4); g.fill();
        }
        g.set_font_size(fs);
        rgba(g, on ? P.ink : P.ink, on ? 0.9 : 0.45);
        var sv = on ? (v >= 0 ? "+" : "\u2212") + Math.abs(v).toFixed(2) : "\u2014";
        var lab = big ? "Corr " + sv : sv;
        text(g, lab, ecx - textW(g, lab) / 2, ey - eh - 3);
        if (big) { rgba(g, P.ink, 0.45); text(g, "\u22121", ex, ey + eh + 9); text(g, "+1", ex + ew - textW(g, "+1"), ey + eh + 9); }
    }
    // Background panel (rounded, like spektra's drawBackground).
    function panel(g, W, H, top, bot) {
        var gr = g.pattern_create_linear(0, 0, 0, H);
        gr.add_color_stop_rgba(0, top[0], top[1], top[2], 1);
        gr.add_color_stop_rgba(1, bot[0], bot[1], bot[2], 1);
        g.set_source(gr);
        g.rectangle_rounded(0, 0, W, H, 6, 6); g.fill();
    }
    function inPlot(hv, r) { return hv && hv.x >= r.x && hv.x <= r.x + r.w && hv.y >= r.y && hv.y <= r.y + r.h; }
    // Glow polyline: build(g) adds the path; stacked widths/alphas instead of blur.
    function glow(g, build, col, widths, alphas) {
        for (var k = 0; k < widths.length; k++) {
            build(g);
            rgba(g, col, alphas[k]);
            g.set_line_width(widths[k]);
            g.stroke();
        }
    }

    return { F_MIN: F_MIN, F_MAX: F_MAX, LR: LR, TAU: TAU, FONT: FONT, FONT_BOLD: FONT_BOLD,
             clamp: clamp, mix: mix, rgba: rgba, fx: fx, xf: xf, u2f: u2f, f2u: f2u, norm: norm, sampleDb: sampleDb,
             theme: theme, hash: hash, bands: bands, bandFreq: bandFreq, fmtHz: fmtHz, fmtDb: fmtDb, noteName: noteName,
             shortHz: shortHz, NG: NG, glyph: glyph, charGlyph: charGlyph, alienText: alienText, alienWidth: alienWidth,
             layout: layout, text: text, textW: textW, chamfer: chamfer, readout: readout, badges: badges, header: header, last: last,
             meters: meters, panel: panel, inPlot: inPlot, glow: glow, amp2db: amp2db };
})();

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
        // sig changes only when a member joins/leaves, publishes a new beat or reports another latency: views re-analyse on that
        var sig = g + "|" + ms.map(function (m) { return m.id + ":" + m.pub.beats + (m.latency ? ":" + m.latency.beforeMs.toFixed(2) : ""); }).join(",");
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
 *               Waveforms: WAVE (pair + sum on one scale), PHASE (fitted sines), PITCH; enlarge (1.3.0)
 *   right       What to fix / Pair card · Correlation matrix (click a cell to pick a pair) · Mono < 120 Hz
 *   bottom      Sections (last 32 bars per member)
 *   VIEWS (1.3.0) switches cards on/off (layoutCards); saved as the 4th value of the stored selection.
 * Compact layout (device strip): this track vs the group's lead (or vs compare when
 * this track is the lead), plus verdict chips.
 *
 * Data: groupSource() -> { members:[{id,name,color,pub}], group, key, self, sel:{lead,compare,band}, setSel(sel) }
 * (device: SpektraStore + Dict/Buffer; mockup: injected). Pair selection is by track name.
 * Parameter (blob): getvalueof/setvalueof store the selection and the hidden cards with the Set.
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
        view.enlarge ? 1 : 0, hiddenCards().join("."), viewsOpen ? 1 : 0, issueSig(),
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
// [lead, compare, band, cards]; cards = "hide:clash.mono" or "hide:none" (1.3.0). A Set saved before
// 1.3.0 has three values and loads with every card on; a card added later is on unless listed.
function getvalueof() { var s = selLocal || {}, h = hiddenCards(); return [s.lead || "-", s.compare || "-", s.band || "sub", "hide:" + (h.length ? h.join(".") : "none")]; }
function setvalueof() {
    var a = Array.prototype.slice.call(arguments);
    selLocal = { lead: a[0] === "-" ? null : String(a[0]), compare: a[1] === "-" ? null : String(a[1]), band: BANDS.indexOf(String(a[2])) >= 0 ? String(a[2]) : "sub" };
    cardsOn = a.length > 3 ? parseCards(a[3]) : allCards();
    if (!cardsOn.waves) view.enlarge = 0;
    dirty = true;
}

// ------------------------------------------------------------ cards (1.3.0): which cards the Group window shows
// col: L left, R right, B bottom row. w: share of its column's height. min: below this height (px)
// the card can't be read and is folded to its title bar (COLLAPSE_ORDER says which folds first).
var CARDS = [
    { id: "groove", name: "Groove Lens", col: "L", w: 0.40, min: 90 },
    { id: "clash", name: "Clash", col: "L", w: 0.26, min: 80 },
    { id: "waves", name: "Waveforms", col: "L", w: 0.34, min: 110 },
    { id: "fix", name: "What to fix / Pair", col: "R", w: 0.48, min: 130 },
    { id: "matrix", name: "Correlation matrix", col: "R", w: 0.30, min: 80 },
    { id: "mono", name: "Mono below 120 Hz", col: "R", w: 0.22, min: 54 },
    { id: "sections", name: "Sections", col: "B", w: 1, min: 64 }];
var COLLAPSE_ORDER = ["sections", "mono", "clash", "matrix", "groove", "waves", "fix"];
var PRESETS = [["Kick + bass", ["groove", "waves", "fix"]], ["Mix check", ["clash", "matrix", "mono", "sections"]]];
function allCards() { var o = {}; CARDS.forEach(function (c) { o[c.id] = 1; }); return o; }
function cardById(id) { for (var i = 0; i < CARDS.length; i++) if (CARDS[i].id === id) return CARDS[i]; return null; }
var cardsOn = allCards(), viewsOpen = false;
function hiddenCards() { return CARDS.filter(function (c) { return !cardsOn[c.id]; }).map(function (c) { return c.id; }); }
function cardsCount(on) { var n = 0; CARDS.forEach(function (c) { if (on[c.id]) n++; }); return n; }
function parseCards(v) {
    var s = String(v), o = allCards();
    if (s.indexOf("hide:") !== 0) return o;
    s.slice(5).split(".").forEach(function (id) { if (o[id] !== undefined) o[id] = 0; });
    return cardsCount(o) ? o : allCards();
}
// the last card can't be switched off: returns false and changes nothing
function setCards(on) {
    if (!cardsCount(on)) return false;
    var o = {}; CARDS.forEach(function (c) { o[c.id] = on[c.id] ? 1 : 0; });
    cardsOn = o;
    if (!cardsOn.waves) view.enlarge = 0;
    wake();
    try { notifyclients(); } catch (e) { }
    return true;
}
function toggleCard(id) { var o = {}; CARDS.forEach(function (c) { o[c.id] = cardsOn[c.id]; }); o[id] = o[id] ? 0 : 1; return setCards(o); }
// message: "cards all" or "cards groove waves fix"
function cards() {
    var a = Array.prototype.slice.call(arguments), o = {};
    if (!a.length || a[0] === "all") return setCards(allCards());
    a.forEach(function (id) { o[String(id)] = 1; });
    return setCards(o);
}
function views(v) { viewsOpen = v === undefined ? !viewsOpen : !!+v; wake(); }   // message: views 0/1
function choose(sel) {
    selLocal = sel; selSeen = sel; dirty = true; aTime = 0; refreshedT = 0; lastCheck = 0; wake();
    if (src && src.setSel) src.setSel(sel);
    try { notifyclients(); } catch (e) { }
}

// ------------------------------------------------------------ palette
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }
var FALLBACK = [[1.0, 0.45, 0.33], [0.33, 0.66, 1.0], [1.0, 0.84, 0.32], [0.72, 0.52, 1.0], [0.40, 0.88, 0.63], [1.0, 0.55, 0.8], [0.5, 0.9, 0.95], [0.9, 0.9, 0.5]];
// a failed colour read keeps the last good palette (checkTheme); the first one falls back to dark
function computePalette(bg) { return SpektraSkins.palette("group", skinId, bg, pal); }
// Skin: colours, card frames, header mark and a post layer only; layout and readings are
// the same on every skin. The Group window follows its Spektra's skin ("skin <0-5 | id>"). No animation.
var skinId = "classic";
function skin(v) {
    var id = typeof SpektraSkins !== "undefined" ? SpektraSkins.index(v) : "classic";
    if (id === skinId) return;
    skinId = id; pal = computePalette(pal ? pal.bg : null); wake();
}
function skinFrame(x, y, w, h) { if (pal.decor) SpektraSkins.frame(mgraphics, pal, x, y, w, h, 8); }   // src/shared/skin-theme.js
// member colour: Live track colour if known, legible on the theme
function colorOf(m, i) {
    var c = m && m.color && m.color.length >= 3 ? [m.color[0], m.color[1], m.color[2], 1] : FALLBACK[(((i | 0) % FALLBACK.length) + FALLBACK.length) % FALLBACK.length].concat([1]);
    var l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    if (pal.dark && l < 0.35) c = mix(c, [1, 1, 1, 1], 0.35);
    if (!pal.dark && l > 0.6) c = mix(c, [0, 0, 0, 1], 0.35);
    if (pal.trackMin) c = SpektraSkins.fix(c, pal.ref, pal.dark, pal.trackMin);     // alien skins only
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
// 1.4.0: over 60\u00b0 but passed because the lead's tail is quiet at the handover: say so, never "in phase" or "within target"
function phaseQuiet(ph) { return !!ph && !!ph.quiet && !ph.withheld && ph.deg !== null && ph.deg !== undefined && Math.abs(ph.deg) > 60; }
function quietText(lead) { return "phase doesn't matter now: " + (lead || (A ? nameOf(A.lead) : null) || "the lead") + "'s tail is quiet there"; }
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
// Latency before Spektra on a member: a chip with the devices on hover; returns its width (0: none)
function latencyChip(x, y, R, size, alignRight, form) {
    var L = R && R.latency;
    if (!L || !(L.beforeMs > 0)) return 0;
    var ms = msOf(L.beforeMs), s = form === "mark" ? "!" : (form === "short" ? "+" + ms : "+" + ms + " latency"), w = chip(x, y, s, "caution", size, alignRight);
    latencyLog.push(R.name + ":" + ms);
    tip(alignRight ? x - w : x, y, w, size + 6, "Latency before Spektra on " + R.name + ": " + ms + ". Its timing readings here can be off by up to this much." +
        L.devices.slice(0, 8).map(function (d) { return "\n" + d[0] + " " + msOf(d[1]) + (d[2] ? "" : " (off)"); }).join("") +
        "\nMove " + (L.devices.length > 1 ? "these devices" : "this device") + " after Spektra." + (L.afterMs > 0 ? "\nLatency after Spektra " + msOf(L.afterMs) + ": no effect here." : ""));
    return w;
}
// The note on a compared pair in at most maxLines lines: in full, else only which track and how much.
function latencyText(T, w, maxLines) { return wrapLines(T.note, w, 9).length <= maxLines ? T.note : T.short + "."; }
var latencyLog = [];
function msOf(v) { return (v < 0.1 ? v.toFixed(2) : v.toFixed(1)) + " ms"; }
// Card tabs (not stored with the Set): Waveforms WAVE | PITCH, Clash SPECTRA | TIME-FREQ.
var view = { waves: "wave", clash: "spectra", pair: "fix", enlarge: 0 };
function tab(key, v) { if (view[key] !== undefined) { view[key] = key === "enlarge" ? (+v ? 1 : 0) : String(v); wake(); } }   // message: tab waves pitch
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
// Mouse movement only marks the view dirty; the Task's next tick (<= 33 ms) requests the redraw (1.3.0:
// 1.1.2 to 1.2.3 asked Max for a redraw on every mouse event)
function onidle(x, y) { if (!hoverAt || hoverAt.x !== x || hoverAt.y !== y) { var had = tipAt(hoverAt), now = tipAt({ x: x, y: y }); hoverAt = { x: x, y: y }; if (had || now) gate.dirty = true; } }
function onidleout() { if (hoverAt) { var had = tipAt(hoverAt); hoverAt = null; if (had) gate.dirty = true; } }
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
// reserve: width kept free at the right of the title row (tabs, buttons): the title is clipped to fit
function panel(r, title, v, reserve) {
    rgba(pal.panel); mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 8, 8); mgraphics.fill();
    skinFrame(r.x, r.y, r.w, r.h);
    font(true, 10); rgba(pal.label); text(reserve ? clip(title, r.w - 18 - reserve) : title, r.x + 9, r.y + 15);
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
    var serial0 = aSerial;
    if (!A || o !== aOpts || (k !== aKey && now - aTime >= aEvery)) {
        var prev = A && A.band === opts.band ? A : null, was = null;
        if (prev) { was = {}; prev.members.forEach(function (R) { was[R.id] = R.active; }); }
        opts.wasActive = was;
        var t0 = Date.now(), old = A;
        A = SpektraGroup.analyse(src.members, opts);
        var lp = srcPub(A.lead); A.leadBeats = lp ? lp.beats : 0;
        settleOf(old, A);
        aEvery = Math.max(ANALYSE_MS, 10 * (Date.now() - t0));
        if (prev && o === aOpts) smoothMatrix(prev, A);
        syncPairR(A);
        aTime = now; aKey = k; aOpts = o; aSerial++;
    }
    // Issue board (1.4.0): fed by the big window's analyses only (the strip's are lite, about this track)
    if (aSerial !== serial0 && !compact && mgraphics.size[0] >= 600) boardFeed();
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
    hits = []; tips = []; latencyLog = [];
    if (now - refreshedT > 250) guard(refresh, now);
    var sz = mgraphics.size, W = sz[0], H = sz[1];
    guard(drawBackground, W, H);
    if (!A || !A.members.length) guard(drawWaiting, W, H);
    else if (W >= 600 && H >= 320) guard(drawBig, W, H);
    else guard(drawCompact, W, H);
    if (pal.decor) guard(drawSkinPost, W, H);
    guard(drawTip, W, H);
    shownSig = viewSig();
    gate.painted(now, Date.now() - now, !paintOk);
}
function drawSkinPost(W, H) { SpektraSkins.post(mgraphics, pal, W, H); }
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

// Card layout (1.3.0): the cards that are on share the area below the header with no gaps: left
// column (Groove, Clash, Waveforms), right column (What to fix / Pair, matrix, Mono), Sections along
// the bottom. A column with nothing in it gives its width to the other; with Sections off the
// columns take the full height. Enlarged Waveforms takes the whole left column (Groove and Clash
// stay on, not drawn). Cards that would be too small to read fold to a title bar, in COLLAPSE_ORDER,
// until the rest fit; at least one card per column stays open. Pure: rects only, no drawing.
var PAD = 8, HEAD = 56, TB = 22;
function layoutCards(W, H, on, enl) {
    var pad = PAD, area = { x: pad, y: HEAD + 2, w: W - 2 * pad, h: H - HEAD - 2 - pad };
    var ids = CARDS.filter(function (c) { return on[c.id]; }).map(function (c) { return c.id; });
    if (!ids.length) ids = ["waves"];
    enl = !!+enl && ids.indexOf("waves") >= 0;
    var inCol = function (col) {
        return CARDS.filter(function (c) { return c.col === col && ids.indexOf(c.id) >= 0 && (!enl || col !== "L" || c.id === "waves"); }).map(function (c) { return c.id; });
    };
    var L = inCol("L"), R = inCol("R"), bottom = ids.indexOf("sections") >= 0, cols = [L, R].filter(function (c) { return c.length; });
    var folded = {}, rects = {}, order = [];
    var wl = cols.length === 2 ? Math.round((area.w - pad) * 0.6) : area.w;
    var place = function () {
        rects = {}; order = [];
        var hs = !bottom ? 0 : (!cols.length ? area.h : (folded.sections ? TB : Math.max(cardById("sections").min, Math.round(area.h * 0.2))));
        var ht = area.h - (bottom && cols.length ? hs + pad : 0), bad = [];
        cols.forEach(function (ids, ci) {
            var x = ci === 0 ? area.x : area.x + wl + pad, w = ci === 0 ? wl : area.w - wl - pad;
            var open = ids.filter(function (id) { return !folded[id]; }), sw = 0;
            open.forEach(function (id) { sw += cardById(id).w; });
            var space = ht - pad * (ids.length - 1) - TB * (ids.length - open.length), start = area.y;
            ids.forEach(function (id, k) {
                var h = folded[id] ? TB : space * cardById(id).w / sw;
                if (k === ids.length - 1) h = area.y + ht - start;            // the last card ends exactly at the column's bottom
                var y = Math.round(start), y1 = Math.round(start + h);
                rects[id] = { x: x, y: y, w: w, h: y1 - y, folded: !!folded[id] }; order.push(id);
                if (!folded[id] && h < cardById(id).min && open.length > 1) bad.push(id);
                start += h + pad;
            });
        });
        if (bottom) {
            rects.sections = { x: area.x, y: area.y + area.h - hs, w: area.w, h: hs, folded: !!folded.sections && cols.length > 0 }; order.push("sections");
            if (!cols.length && hs < cardById("sections").min) rects.sections.small = true;
        }
        return bad;
    };
    for (var guardN = 0; guardN < CARDS.length; guardN++) {
        var bad = place();
        if (!bad.length) break;
        // fold the first card in COLLAPSE_ORDER that is open and either Sections or in a column with a card too small
        var badCols = {}; bad.forEach(function (id) { badCols[cardById(id).col] = 1; });
        var pick = null;
        for (var i = 0; i < COLLAPSE_ORDER.length && !pick; i++) {
            var id = COLLAPSE_ORDER[i];
            if (!rects[id] || folded[id]) continue;
            if (id === "sections" && bottom && cols.length) pick = id;
            else if (badCols[cardById(id).col] && (cardById(id).col === "L" ? L : R).filter(function (x) { return !folded[x]; }).length > 1) pick = id;
        }
        if (!pick) break;
        folded[pick] = 1;
    }
    return { W: W, H: H, area: area, pad: pad, rects: rects, order: order, enlarged: enl };
}
var lastLayout = null, drawnCards = [], chipLog = [];
function drawBig(W, H) {
    guard(drawHeader, W);
    if (issuesOn) { drawnCards = ["issues"]; guard(drawIssues, issueBoardArea(W, H)); guard(drawViews, W, H); return; }
    var Lc = layoutCards(W, H, cardsOn, view.enlarge);
    lastLayout = Lc; drawnCards = [];
    var fns = { groove: function (r) { drawGroove(r, true); }, clash: drawClash, waves: drawWaves, fix: drawPair, matrix: drawMatrix, mono: drawMono, sections: drawSections };
    Lc.order.forEach(function (id) {
        var r = Lc.rects[id];
        drawnCards.push(id + (r.folded ? ":folded" : ""));
        if (r.folded) guard(drawFolded, r, id); else guard(fns[id], r);
    });
    guard(drawViews, W, H);
}
// a card too small to read at this window size: its title bar only
function drawFolded(r, id) {
    rgba(pal.panel); mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 8, 8); mgraphics.fill();
    skinFrame(r.x, r.y, r.w, r.h);
    font(true, 10); rgba(pal.label); var t = cardById(id).name.toUpperCase(), tw = textW(t);
    text(t, r.x + 9, r.y + 15);
    font(false, 9); rgba(pal.v.na);
    text(clip("too small at this window size: make the window bigger, or hide cards with VIEWS", r.w - tw - 30), r.x + 9 + tw + 12, r.y + 15);
    tip(r.x, r.y, r.w, r.h, cardById(id).name + " is folded because it would be too small to read. Make the window taller, or hide other cards (VIEWS, top right). Its checks still run: What to fix and the header chips include them.");
}
// VIEWS list: one row per card, presets, reset. Drawn over the cards; a click outside closes it.
function drawViews(W, H) {
    if (!viewsOpen) return;
    var pw = 292, rh = 19, x = W - 10 - pw, y = 54, n = CARDS.length, ph = 28 + n * rh + 10 + 22 + 10 + 26;
    hit(0, 0, W, H, function () { viewsOpen = false; });
    hit(x, y, pw, ph, function () { });
    rgba(pal.bgBot, 1); mgraphics.rectangle_rounded(x, y, pw, ph, 8, 8); mgraphics.fill();
    rgba(pal.accent, 0.7); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 0.5, y + 0.5, pw - 1, ph - 1, 8, 8); mgraphics.stroke();
    font(true, 10); rgba(pal.label); text("SHOW CARDS", x + 12, y + 18);
    font(false, 9); var sv = "saved with the Live Set"; text(sv, x + pw - 12 - textW(sv), y + 18);
    var nOn = cardsCount(cardsOn), yy = y + 28;
    CARDS.forEach(function (c) {
        var on = !!cardsOn[c.id], locked = on && nOn === 1, behind = view.enlarge && cardsOn.waves && (c.id === "groove" || c.id === "clash");
        rgba(pal.text, 0.5); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 12.5, yy + 3.5, 11, 11, 3, 3); mgraphics.stroke();
        if (on) { rgba(locked ? pal.v.na : pal.accent); mgraphics.rectangle_rounded(x + 14.5, yy + 5.5, 7, 7, 2, 2); mgraphics.fill(); }
        font(true, 10); rgba(on ? pal.text : pal.label); text(c.name, x + 32, yy + 13);
        var note = locked ? "last card: stays on" : (behind ? "behind enlarged Waveforms" : "");
        if (note) { font(false, 8.5); rgba(pal.v.na); text(note, x + pw - 12 - textW(note), yy + 13); }
        if (!locked) hit(x + 6, yy, pw - 12, rh, function () { toggleCard(c.id); });
        else tip(x + 6, yy, pw - 12, rh, "At least one card stays on. Switch another card on first.");
        yy += rh;
    });
    yy += 10;
    var bx = x + 12;
    PRESETS.concat([["Reset (all on)", null]]).forEach(function (p) {
        font(true, 9.5); var bw = textW(p[0]) + 14;
        rgba(pal.accent, 0.16); mgraphics.rectangle_rounded(bx, yy, bw, 20, 5, 5); mgraphics.fill();
        rgba(pal.accent); text(p[0], bx + 7, yy + 14);
        hit(bx, yy, bw, 20, function () { if (p[1]) cards.apply(null, p[1]); else cards("all"); });
        if (p[1]) tip(bx, yy, bw, 20, p[0] + ": " + p[1].map(function (id) { return cardById(id).name; }).join(", "));
        bx += bw + 6;
    });
    yy += 22 + 10;
    font(false, 8.5); rgba(pal.label);
    textLines("Hidden cards aren't drawn, but their checks still run: What to fix and the header chips report them.", x + 12, yy + 2, pw - 24, 2, 11);
}

function drawHeader(W) {
    font(true, 13); rgba(pal.accent); text("SPEKTRA GROUPS", 10, 20);
    var x = 10 + textW("SPEKTRA GROUPS") + 10;
    if (pal.decor) SpektraSkins.mark(mgraphics, pal, 10, 28, 4.5);      // the skin's name in the invented script, under the title
    font(true, 11); rgba(pal.text); text(src.group || "", x, 20); x += textW(src.group || "") + 14;
    // verdict chips
    var P = A.pair, cx = W - 10, items = [];
    if (A.mono) items.push(["MONO " + (A.mono.name ? clipName(A.mono.name, 10).toUpperCase() : "OK"), A.mono.verdict]);
    if (P && isLayer(P.wave)) items.push(["WAVE r " + P.wave.r.toFixed(2), P.wave.verdict]);
    if (P && P.phase) items.push(["PHASE " + (phaseQuiet(P.phase) ? "quiet" : (P.phase.deg === null ? "n/a" : Math.round(Math.abs(P.phase.deg)) + "\u00b0")), phaseV(P.phase)]);
    if (P && P.tuning) items.push([tuneJudged() ? "TUNE" : "TUNE n/a", tuneV(P)]);
    if (P && P.handover) items.push(["OVERLAP " + P.handover.overlapMs.toFixed(0) + " ms", P.handover.verdict]);
    chipLog = items.map(function (it) { return it[0] + ":" + it[1]; });
    for (var i = 0; i < items.length; i++) cx -= chip(cx, 7, items[i][0], items[i][1], 9, true) + 6;
    font(false, 11); rgba(pal.label);
    var bars = A.bars.length ? A.bars[A.bars.length - 1].bar + 1 : 0;
    var pending = waitingCount(), stale = staleCount();
    text(clip((60000 / A.beatMs).toFixed(1) + " BPM  \u00b7  Key " + (A.key >= 0 ? KEY_NAMES[A.key] : "\u2014") + "  \u00b7  16th " +
        (A.beatMs / 4).toFixed(0) + " ms  \u00b7  " + A.members.length + (A.members.length === 1 ? " track (add another to compare)" : " tracks") +
        (pending > 0 ? "  \u00b7  " + pending + " waiting" : "") + (stale > 0 ? "  \u00b7  " + stale + " not updating" : "") + "  \u00b7  song bar " + bars + (allStopped() ? "  \u00b7  stopped: holding the last analysis" : ""), cx - x - 12), x, 20);
    // selectors
    var y = 30, s = currentSel(), names = A.members.map(function (m) { return m.name; });
    var lead = member(A.lead), cmp = member(A.compare);
    x = 10;
    var form = W >= 960 ? "full" : (W >= 760 ? "short" : "mark"), lw;
    x += pill(x, y, "LEAD", lead ? lead.name : "\u2014", colorOf(lead, memberIndex(A.lead)), function (dir) { cycle("lead", dir, names, s); }) + 4;
    lw = latencyChip(x, y + 2.5, lead, 9, false, form); x += lw ? lw + 8 : 4;
    x += pill(x, y, "COMPARE", cmp ? cmp.name : "\u2014", colorOf(cmp, memberIndex(A.compare)), function (dir) { cycle("compare", dir, names, s); }) + 4;
    lw = latencyChip(x, y + 2.5, cmp, 9, false, form); x += lw ? lw + 8 : 4;
    // swap
    font(true, 10); var sw = textW("\u21c4 swap") + 12;
    rgba(pal.text, 0.08); mgraphics.rectangle_rounded(x, y, sw, 20, 5, 5); mgraphics.fill();
    rgba(pal.text, 0.8); text("\u21c4 swap", x + 6, y + 14);
    hit(x, y, sw, 20, function () { choose({ lead: cmp ? cmp.name : null, compare: lead ? lead.name : null, band: A.band }); });
    x += sw + 14;
    font(true, 9); rgba(pal.label); text("BAND", x, y + 14); x += textW("BAND") + 6;
    var bandsX = x;
    for (var b = 0; b < BANDS.length; b++) {
        (function (band) {
            font(true, 10);
            var w = textW(BAND_SHORT[band]) + 14, on = A.band === band;
            rgba(on ? pal.accent : pal.text, on ? 0.9 : 0.08); mgraphics.rectangle_rounded(x, y, w, 20, 5, 5); mgraphics.fill();
            rgba(on ? pal.bgBot : pal.text, on ? 1 : 0.8); text(BAND_SHORT[band], x + 7, y + 14);
            hit(x, y, w, 20, function () { var t = currentSel(); choose({ lead: t.lead || nameOf(A.lead), compare: t.compare || nameOf(A.compare), band: band }); });
            x += w + 4;
            bandsX = x;
        })(BANDS[b]);
    }
    // VIEWS: which cards are shown (right end of the selector row)
    // VIEWS and ISSUES (1.4.0) shorten their labels when the window is too narrow for both after BAND
    var nOn = cardsCount(cardsOn), ic = board.counts(), iopen = ic.open + ic.improving, vl, il, vw, vx, iw, ix;
    var LABELS = [["VIEWS " + nOn + "/" + CARDS.length + (viewsOpen ? " \u25b4" : " \u25be"), "ISSUES " + iopen + (issuesOn ? " \u25b4" : " \u25be")],
                  ["VIEWS " + nOn + "/" + CARDS.length, "ISSUES " + iopen], ["VIEWS", "ISSUES " + iopen]];
    font(true, 10);
    for (var li = 0; li < LABELS.length; li++) {
        vl = LABELS[li][0]; il = LABELS[li][1];
        vw = textW(vl) + 14; vx = W - 10 - vw; iw = textW(il) + 14; ix = vx - 6 - iw;
        if (ix >= bandsX + 4) break;
    }
    rgba(viewsOpen ? pal.accent : pal.text, viewsOpen ? 0.9 : 0.08); mgraphics.rectangle_rounded(vx, y, vw, 20, 5, 5); mgraphics.fill();
    rgba(viewsOpen ? pal.bgBot : pal.text, viewsOpen ? 1 : 0.85); text(vl, vx + 7, y + 14);
    hit(vx, y, vw, 20, function () { viewsOpen = !viewsOpen; if (viewsOpen) issuesOn = false; });
    tip(vx, y, vw, 20, "Choose which cards this window shows (saved with the Set). Hidden cards still feed What to fix and these chips.");
    // ISSUES (1.4.0): the Issue board in place of the cards
    font(true, 10);
    rgba(issuesOn ? pal.accent : (ic.open ? pal.v.warn : pal.text), issuesOn ? 0.9 : (ic.open ? 0.2 : 0.08)); mgraphics.rectangle_rounded(ix, y, iw, 20, 5, 5); mgraphics.fill();
    rgba(issuesOn ? pal.bgBot : (ic.open ? pal.v.warn : pal.text), issuesOn ? 1 : 0.9); text(il, ix + 7, y + 14);
    hit(ix, y, iw, 20, function () { issues(issuesOn ? 0 : 1); });
    tip(ix, y, iw, 20, "Issue board: problems kept while the song plays (2 of 4 bars), with the last 16 bars, typical and worst value and a device chain. Click again for the cards.");
    font(false, 9); rgba(pal.label);
    if (ix - x - 22 > 60) text(clip("click a name to step through tracks (shift = back) \u00b7 click a matrix cell to pick any pair", ix - x - 22), x + 10, y + 14);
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
        if (each >= 14) { var nw = textW(nm) + 12; latencyChip(lr.x + nw, lr.y + 1, R, 7.5, false, "full"); }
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

// ---- waveforms (1.3.0): WAVE | PHASE | PITCH, plus enlarge
//   WAVE   the pair's beat-averaged waveforms on ONE scale (real levels) and their sum; overlap shaded,
//          stretches where the sum is smaller than the parts tinted. Enlarged: tail zoom, wave r against
//          shift, one row per track.
//   PHASE  two clean sines at the shared note, at the level and phase fitted at the handover, and their
//          sum. Only when the analysis gives phase advice; otherwise the reason.
//   PITCH  each track's pitch over time (1.1.0).
// CAPTURE BEFORE also keeps the pair's picture: a faint ghost behind the live lines (same pair and band).
// Everything below is computed once per analysis (wavePic / phasePic, cached by aSerial), not per paint.
var WAVE_TABS = [["wave", "WAVE"], ["phase", "PHASE"], ["pitch", "PITCH"]];
var SETTLE_D = 0.02;          // relative change of the pair's waves per beat that counts as "settling"
function wavesVerdict(P) {
    var W = P && P.wave, pv = P && P.phase ? phaseV(P.phase) : null, wv = isLayer(W) ? W.verdict : null;
    var v = P ? (pv && pv !== "na" ? pv : (wv || pv || (W ? "na" : null))) : null;
    if (pv && pv !== "na" && wv) v = ["ok", "warn", "bad"][Math.max(["ok", "warn", "bad"].indexOf(pv), ["ok", "warn", "bad"].indexOf(wv))];
    return v;
}
var VORD = { na: -1, ok: 0, warn: 1, bad: 2 };
function overlapV(P) { return P && P.handover && P.handover.overlapMs > 0.5 && !isLayer(P.wave) ? P.handover.verdict : null; }
// WAVE tab: phase / layers as before, plus the overlap it draws (1.3.0: one colour for the badge and the label)
function waveTabVerdict(P) { var v = wavesVerdict(P), h = overlapV(P); return !h ? v : (!v || VORD[h] > VORD[v] ? h : v); }
function tabsWidth(list) { font(true, 8.5); var w = 0; list.forEach(function (t) { w += textW(t[1]) + 10; }); return w; }
function drawWaves(r0) {
    var P = A.pair, mode = view.waves === "phase" || view.waves === "pitch" ? view.waves : "wave", en = !!+view.enlarge;
    var v = mode === "pitch" ? tuneV(P) : (mode === "phase" ? (P && P.phase ? phaseV(P.phase) : null) : waveTabVerdict(P));
    var right = v ? 62 : 12, tw = tabsWidth(WAVE_TABS);
    var title = mode === "pitch" ? "PITCH OVER TIME \u00b7 LOW \u00b7 FROM THE LEAD'S HIT" :
        (mode === "phase" ? "PHASE AT THE HANDOVER \u00b7 SIMPLIFIED" : "WAVEFORMS \u00b7 " + SpektraGroup.BAND_LABEL[A.band].toUpperCase() + " \u00b7 ONE BEAT \u00b7 ONE SCALE");
    var r = panel(r0, title, v, right + 26 + tw);
    // enlarge / restore
    var ex = r0.x + r0.w - right - 20, ey = r0.y + 4;
    rgba(en ? pal.accent : pal.text, en ? 0.9 : 0.1); mgraphics.rectangle_rounded(ex, ey, 18, 16, 4, 4); mgraphics.fill();
    font(true, 10); rgba(en ? pal.bgBot : pal.text, 0.9); text(en ? "\u2921" : "\u2922", ex + 4, ey + 12);
    hit(ex, ey, 18, 16, function () { view.enlarge = en ? 0 : 1; });
    tip(ex, ey, 18, 16, en ? "Back to the normal layout (your chosen cards)" : "Enlarge: Waveforms takes the whole left column (Groove and Clash stay on, behind it)");
    tabs(r0, "waves", WAVE_TABS, right + 26);
    if (mode === "pitch") { drawPitchView(r); return; }
    if (!P || P.silent || !P.waves) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing in this band", r.x, r.y + 16); return; }
    if (mode === "phase") drawPhase(r, P, en); else drawWave(r, P, en);
}

// --- data for the pictures (once per analysis)
var picC = { serial: -1 }, phC = { serial: -1 };
function srcPub(id) { if (!src) return null; for (var i = 0; i < src.members.length; i++) if (src.members[i].id === id) return src.members[i].pub; return null; }
function msToS(ms) { return ms / 1000 * A.waveSR; }
function wavePic(P) {
    if (picC.serial === aSerial && picC.P === P) return picC;
    var n = P.waves.a.length, vs = P.view ? P.view.startMs : -0.1 * A.beatMs, sh = Math.round((vs + 0.1 * A.beatMs) / A.beatMs * n);
    var a = new Float64Array(n), b = new Float64Array(n), s = new Float64Array(n), m = 1e-9, j;
    for (j = 0; j < n; j++) {
        var k = ((j + sh) % n + n) % n;
        a[j] = P.waves.a[k]; b[j] = P.waves.b[k]; s[j] = a[j] + b[j];
        m = Math.max(m, Math.abs(a[j]), Math.abs(b[j]), Math.abs(s[j]));
    }
    // window index of a time in ms from the lead's peak (the analysis' time base)
    var jOf = function (ms) { return 0.1 * n + msToS(ms) - sh; };
    // cancelling: 10 ms blocks where the sum is at least 3 dB below the parts and the parts are within 30 dB of the loudest block
    var blk = Math.max(4, Math.round(msToS(10))), E = [], emax = 0, spans = [];
    for (j = 0; j + blk <= n; j += blk) {
        var ea = 0, eb = 0, es = 0;
        for (var i = j; i < j + blk; i++) { ea += a[i] * a[i]; eb += b[i] * b[i]; es += s[i] * s[i]; }
        E.push([j, ea + eb, es]); emax = Math.max(emax, ea + eb);
    }
    E.forEach(function (e) {
        if (e[1] > 1e-3 * emax && e[2] < 0.5 * e[1]) {
            var last = spans[spans.length - 1];
            if (last && last[1] === e[0]) last[1] = e[0] + blk; else spans.push([e[0], e[0] + blk]);
        }
    });
    // the drawn sum against the parts around the handover: the same +-30 ms as "sum vs parts" there
    var hc = P.onsetMs !== null && P.onsetMs !== undefined ? jOf(P.onsetMs) : null, drawnDb = null;
    if (hc !== null) {
        var f0 = Math.floor(hc - msToS(30)), f1 = Math.floor(hc + msToS(30)), Ep = 0, Es = 0;
        for (j = f0; j < f1; j++) { var q = ((j % n) + n) % n; Ep += a[q] * a[q] + b[q] * b[q]; Es += s[q] * s[q]; }
        drawnDb = Ep > 1e-12 ? 10 * Math.log(Math.max(1e-6 * Ep, Es) / Ep) / Math.LN10 : null;
    }
    // one row per track: the same window of each member's band wave, its own scale, peak level
    var rows = A.members.map(function (R, idx) {
        var pub = srcPub(R.id), w = pub && pub.waves ? pub.waves[A.band] : null, arr = new Float64Array(n), pk = 0;
        if (w) for (j = 0; j < n; j++) { arr[j] = w[(((j + sh + P.waves.shift) % n) + n) % n]; pk = Math.max(pk, Math.abs(arr[j])); }
        return { id: R.id, name: R.name, idx: idx, w: arr, peak: pk, db: pk > 1e-6 ? 20 * Math.log(pk) / Math.LN10 : null };
    });
    picC = { serial: aSerial, P: P, n: n, vs: vs, sh: sh, a: a, b: b, s: s, m: m, spans: spans, hc: hc, jOf: jOf, drawnDb: drawnDb, rows: rows };
    return picC;
}
// fitted sines at the handover. Same note: each track's own note fitted over 40 ms (the lead's last 40
// before the compare's onset, the compare's first 40), drawn at the compare's note with the measured
// angle. An octave apart: both at the shared frequency (the lower track's 2nd harmonic), as the advice.
function phasePic(P) {
    if (phC.serial === aSerial && phC.P === P) return phC;
    var out = { serial: aSerial, P: P, ok: false };
    var ph = P.phase, la = member(A.lead), cm = member(A.compare), ln = la ? la.name : "the lead", cn = cm ? cm.name : "the compare";
    if (!ph) {
        out.why = "No handover in this beat: " + cn + " doesn't start after " + ln + "'s hit.";
        out.help = "PHASE needs one track to hand over to the other (a kick and a bass that follows it).";
    } else if (P.noNote) {
        var nn = P.noNote, hint = nn.hint ? nn.hint.charAt(0).toUpperCase() + nn.hint.slice(1) : "";
        out.why = "No phase advice: " + nn.text + ".";
        out.pitch = true;
        out.help = { falling: "The pitch hasn't settled, so there is no note to line up. Shorten the sweep, or see PITCH.",
                     varies: "The waveform differs from beat to beat, so its average has no stable phase.",
                     changes: "The phase of one repeating note means something; the average of several notes doesn't.",
                     unsteady: "Phase needs a steady tail of at least 2 cycles. Shorten the glide or pitch envelope, or see PITCH.",
                     none: hint ? "" : "Phase needs two tonal tracks: set LEAD to the kick and COMPARE to the bass." }[nn.code];
        if (hint) out.help = hint + (nn.code === "none" ? ": other sounds in this band can hide the note." : ". " + out.help);
    } else if (ph.withheld || ph.deg === null) {
        var w = ph.withheld || "no reading";
        out.why = "No phase advice: " + w + ".";
        out.pitch = /c apart/.test(w);
        out.help = /c apart/.test(w) ? (/tune/.test(ph.fix) ? "Tune first: a delay lines the notes up only for a moment, then they drift apart." : "Different notes: they drift in and out of phase, so there is no single angle.") :
            (/varies/.test(w) ? "The waveform differs from beat to beat, so its average has no stable phase." :
            (/octave/.test(w) ? "They barely interact, so phase hardly changes the sum." : "No reliable reading."));
    } else {
        // levels fitted by the analysis (P.phase.fit, group-core): same note, each track's own note over 40 ms
        // either side of the handover; an octave apart, both at the shared frequency
        var fit = ph.fit, aA = fit ? fit.a : null, aB = fit ? fit.b : null, f = ph.freq;
        if (ph.octave) out.octave = "an octave apart: drawn at the shared " + Math.round(f) + " Hz (" + ph.octave.low + "'s 2nd harmonic)";
        if (!(aA > 0) || !(aB > 0)) { out.why = "No clear fit at the handover."; out.help = "Not enough of both tracks there to draw."; }
        else { out.ok = true; out.aA = aA; out.aB = aB; out.rad = ph.deg * Math.PI / 180; out.f = f; out.deg = ph.deg; out.shiftMs = ph.shiftMs; }
    }
    phC = out;
    return out;
}
// before picture from CAPTURE BEFORE: only for the same two tracks and band
function ghost() {
    if (!fixSnap || !fixSnap.pic) return null;
    var g = fixSnap.pic;
    if (g.lead !== nameOf(A.lead) || g.compare !== nameOf(A.compare) || g.band !== A.band)
        return { hidden: "before picture hidden: it was captured for " + g.lead + " \u2192 " + g.compare + ", " + BAND_SHORT[g.band] };
    return g;
}
function capturePic() {
    var P = A.pair; if (!P || P.silent || !P.waves) return null;
    var G = wavePic(P), S = phasePic(P);
    return { lead: nameOf(A.lead), compare: nameOf(A.compare), band: A.band, t: Date.now(),
             wave: { a: new Float64Array(G.a), b: new Float64Array(G.b), s: new Float64Array(G.s), m: G.m },
             sine: S.ok ? { aA: S.aA, aB: S.aB, rad: S.rad, f: S.f } : null };
}
// pair waves still moving between analyses (beat averaging: ~90 % of a change after 10 beats)
// Judged per beat, and only between analyses at most SETTLE_GAP beats apart (while playing they are
// ~2.4 beats apart); after a longer gap (window closed, stopped) no claim is made.
var SETTLE_GAP = 6;
function settleOf(prev, cur) {
    var p = prev && prev.pair, c = cur && cur.pair, gap = prev ? cur.leadBeats - prev.leadBeats : 0;
    cur.settling = false; cur.settleD = null;
    if (!p || !c || !p.waves || !c.waves || p.lead !== c.lead || p.compare !== c.compare || p.band !== c.band || p.waves.shift !== c.waves.shift) return;
    if (gap <= 0) { cur.settling = !!prev.settling; cur.settleD = prev.settleD; return; }    // re-analysis without new beats
    if (gap > SETTLE_GAP) return;
    var d = 0, e = 0;
    for (var i = 0; i < c.waves.a.length; i++) {
        var x = c.waves.a[i] - p.waves.a[i], y = c.waves.b[i] - p.waves.b[i];
        d += x * x + y * y; e += c.waves.a[i] * c.waves.a[i] + c.waves.b[i] * c.waves.b[i];
    }
    cur.settleD = e > 1e-12 ? Math.sqrt(d / e) / gap : 0;            // change per beat
    cur.settling = cur.settleD > SETTLE_D;
}

// --- drawing helpers
// min/max per pixel column (a beat of a full-band wave has thousands of points; this keeps <= 2 per column)
function waveLine(arr, j0, j1, x, w, yc, k) {
    var cols = Math.max(1, Math.round(w)), per = (j1 - j0) / cols, n = arr.length, first = true;
    for (var c = 0; c < cols; c++) {
        var s0 = Math.floor(j0 + c * per), s1 = Math.max(s0 + 1, Math.floor(j0 + (c + 1) * per)), lo = Infinity, hi = -Infinity, iLo = 0, iHi = 0;
        for (var j = s0; j < s1; j++) { var v = arr[((j % n) + n) % n]; if (v < lo) { lo = v; iLo = j; } if (v > hi) { hi = v; iHi = j; } }
        // each extreme at its own sample's x: a column that only rises or falls draws a slope, not a step
        var i1 = Math.min(iLo, iHi), i2 = Math.max(iLo, iHi), xa = x + (i1 - j0 + 0.5) / per, xb = x + (i2 - j0 + 0.5) / per;
        var ya = yc - (iLo <= iHi ? lo : hi) * k, yb = yc - (iLo <= iHi ? hi : lo) * k;
        if (first) { mgraphics.move_to(xa, ya); first = false; } else mgraphics.line_to(xa, ya);
        if (i2 > i1) mgraphics.line_to(xb, yb);
    }
}
function strokeLine(arr, j0, j1, rc, k, col, alpha, lw) { waveLine(arr, j0, j1, rc.x, rc.w, rc.y + rc.h / 2, k); rgba(col, alpha); mgraphics.set_line_width(lw); mgraphics.stroke(); mgraphics.set_line_width(1); }
function legend(items, x, y, maxX) {
    font(false, 8.5);
    for (var i = 0; i < items.length; i++) {
        var it = items[i], w = textW(it[0]) + (it[2] ? 16 : 0);
        if (x + w > maxX) break;
        if (it[2] === "line") { rgba(it[1], it[3] || 1); mgraphics.set_line_width(it[4] || 1.5); hline(x, x + 12, y - 3); mgraphics.set_line_width(1); x += 16; }
        else if (it[2] === "box") { rgba(it[1], it[3] || 0.3); mgraphics.rectangle(x, y - 8, 12, 9); mgraphics.fill(); x += 16; }
        rgba(it[2] ? pal.label : it[1]); text(it[0], x, y); x += textW(it[0]) + 12;
    }
}
function settleText() { return A.settling ? "settling: the beat average is still moving (\u2248 90 % of a change shows after 10 beats)" : null; }

// --- WAVE
function drawWave(r, P, en) {
    var G = wavePic(P), g = ghost(), gw = g && g.wave ? g.wave : null, n = G.n;
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    var colW = Math.max(150, Math.round(r.w * (en ? 0.26 : 0.34)));
    var main = { x: r.x, y: r.y, w: r.w - colW - 12, h: en ? Math.max(70, Math.round(r.h * 0.40)) : r.h - 22 };
    var m = Math.max(G.m, gw ? gw.m : 0), k = main.h * 0.46 / m;
    var xOfJ = function (j) { return main.x + main.w * j / n; }, wx = function (ms) { return xOfJ(G.jOf(ms)); };
    // shading: overlap (compare's onset to the lead's tail), cancelling stretches
    if (P.handover && P.handover.overlapMs > 0.5 && P.onsetMs !== null) {
        var xo = wx(P.onsetMs), xt = wx(P.tailMs);
        if (xt > xo) { rgba(pal.v.warn, 0.14); mgraphics.rectangle(xo, main.y, xt - xo, main.h); mgraphics.fill(); }
    }
    G.spans.forEach(function (sp) { rgba(pal.v.bad, 0.20); mgraphics.rectangle(xOfJ(sp[0]), main.y + main.h * 0.25, xOfJ(sp[1]) - xOfJ(sp[0]), main.h * 0.5); mgraphics.fill(); });
    rgba(pal.grid); hline(main.x, main.x + main.w, Math.round(main.y + main.h / 2) + 0.5);
    hitTicks(P, G.vs, G.vs + A.beatMs, function (ms) { return main.x + main.w * (ms - G.vs) / A.beatMs; }, main.y, main.y + main.h, main.y + main.h + 9);
    if (gw) { strokeLine(gw.b, 0, n, main, k, cc, 0.28, 1); strokeLine(gw.a, 0, n, main, k, cl, 0.28, 1); strokeLine(gw.s, 0, n, main, k, pal.text, 0.25, 1.4); }
    strokeLine(G.b, 0, n, main, k, cc, 0.75, 1);
    strokeLine(G.a, 0, n, main, k, cl, 0.75, 1);
    strokeLine(G.s, 0, n, main, k, pal.text, 1, 2);
    if (P.onsetMs !== null && P.handover) { var xh = Math.round(wx(P.onsetMs)) + 0.5; rgba(pal.gridMajor); mgraphics.set_dash([2, 3]); vline(xh, main.y, main.y + main.h); mgraphics.set_dash([]); }
    if (P.handover && P.handover.overlapMs > 0.5 && P.onsetMs !== null) {
        font(true, 9); var ol = "overlap " + P.handover.overlapMs.toFixed(0) + " ms", ox = clamp(wx(P.onsetMs) + 3, main.x, main.x + main.w - textW(ol) - 6);
        backing(ox - 3, main.y + 1, textW(ol) + 6, 13); rgba(pal.v[overlapV(P) || "na"]); text(ol, ox, main.y + 11);
    }
    tip(main.x, main.y, main.w, main.h, "One scale for both tracks, so their real levels show. The bright line is their sum: where it is smaller than the parts (red tint) they cancel. Amber: overlap, from " + (cm ? cm.name : "the compare") + "'s onset to the end of " + (la ? la.name : "the lead") + "'s tail (\u221224 dB).");
    var ly = main.y + main.h + 21;
    var items = [[la ? la.name : "lead", cl, "line", 0.85, 1.2], [cm ? cm.name : "compare", cc, "line", 0.85, 1.2], ["sum", pal.text, "line", 0.95, 1.8]];
    if (gw) items.push(["faint = before (" + Math.round((Date.now() - g.t) / 1000) + " s ago)", pal.text, "line", 0.3, 1]);
    items.push(["overlap", pal.v.warn, "box", 0.3], ["cancelling", pal.v.bad, "box", 0.35]);
    var st = settleText();
    if (st) { font(true, 8.5); rgba(pal.v.warn); var sw = textW("settling\u2026"); text("settling\u2026", main.x, ly); tip(main.x, ly - 10, sw, 12, st); legend(items, main.x + sw + 12, ly, main.x + main.w); }
    else legend(items, main.x, ly, main.x + main.w);
    // text column
    var x = main.x + main.w + 12, y = r.y + 10, cw = r.x + r.w - x, yMax = r.y + (en ? main.h + 26 : r.h + 4);
    var put = function (s, bold, size, col, maxLines, lh) {
        if (y > yMax) return;
        font(bold, size); rgba(col);
        var ls = wrapLines(s, cw, Math.max(1, Math.min(maxLines, Math.floor((yMax - y) / lh) + 1)));
        for (var i = 0; i < ls.length; i++) text(ls[i], x, y + i * lh);
        y += ls.length * lh;
    };
    var hs = P.sum ? P.sum.handoverDb : null, warnSum = hs !== undefined && hs !== null && hs <= -3;
    if (P.sum && P.sum.beatDb !== null) {
        put("Sum vs parts", true, 10.5, warnSum ? pal.v.warn : pal.text, 1, 13);
        put((hs !== undefined && hs !== null ? fmtDb(hs) + " at the handover \u00b7 " : "") + fmtDb(P.sum.beatDb) + " over the beat", false, 9, pal.label, 2, 11);
        y += 5;
    }
    if (P.phase) {
        var ph = P.phase, fix = ph.fix, at = /^(.*) \((at [^)]*)\)$/.exec(fix);
        if (at) fix = at[1];
        var pq = phaseQuiet(ph);
        put("Handover \u0394\u03c6 " + (ph.deg === null ? "\u2014" : Math.round(ph.deg) + "\u00b0") + (pq ? " \u00b7 tail quiet" : ""), true, 10.5, pq ? pal.v.na : pal.v[phaseV(ph)], 1, 13);
        put("\u2192 " + (pq ? quietText() : fix), true, 9.5, pal.text, 2, 12);
        var detail = [at && !pq ? at[2] : null, ph.withheld || (ph.quiet && !pq ? "lead's tail is quiet there: phase barely matters" : null), "PHASE tab: the sines"].filter(Boolean).join(" \u00b7 ");
        put(detail, false, 9, pal.label, 2, 11);
        if (P.latency) { font(false, 9); put(latencyText(P.latency, cw, 2), false, 9, pal.v.caution, 2, 11); }
        y += 5;
    }
    var W = P.wave;
    if (W) {
        tip(x, y - 11, cw, 14, TIP.wave);
        put("wave r " + W.r.toFixed(2) + (isLayer(W) ? "" : " (kick vs bass near 0 is normal)"), true, 9.5, isLayer(W) ? pal.v[W.verdict] : pal.label, 2, 12);
        if (isLayer(W)) put("\u2192 " + W.fix, true, 9, pal.text, 2, 11);
    }
    if (g && g.hidden && y < yMax) { y += 4; put(g.hidden, false, 8.5, pal.v.na, 2, 11); }
    if (!en) return;
    // enlarged: tail zoom + correlation curve, then one row per track
    var y2 = main.y + main.h + 32, h2 = Math.max(60, Math.round(r.h * 0.24)), half = Math.round((r.w - 16) / 2);
    drawTailZoom({ x: r.x, y: y2 + 14, w: half, h: h2 - 14 }, P, G, gw, cl, cc);
    drawXcorr({ x: r.x + half + 16, y: y2 + 14, w: r.w - half - 16, h: h2 - 14 }, P);
    drawRows({ x: r.x, y: y2 + h2 + 26, w: r.w, h: r.y + r.h - (y2 + h2 + 26) }, P, G);
}
function drawTailZoom(rc, P, G, gw, cl, cc) {
    var cm = member(A.compare);
    font(true, 9); rgba(pal.label);
    if (G.hc === null) { text("TAIL ZOOM: no handover in this beat", rc.x, rc.y - 4); return; }
    var j0 = G.hc - msToS(40), j1 = G.hc + msToS(40), mz = 1e-9, n = G.n, j, q;
    for (j = Math.floor(j0); j < j1; j++) { q = ((j % n) + n) % n; mz = Math.max(mz, Math.abs(G.a[q]), Math.abs(G.b[q]), Math.abs(G.s[q]), gw ? Math.abs(gw.s[q]) : 0, gw ? Math.abs(gw.a[q]) : 0, gw ? Math.abs(gw.b[q]) : 0); }
    var zoom = G.m / mz;
    text(clip("TAIL ZOOM \u00b7 \u00b140 ms AROUND " + (cm ? cm.name.toUpperCase() : "COMPARE") + "'S ONSET" + (zoom > 1.2 ? " \u00b7 \u00d7" + zoom.toFixed(1) + " HEIGHT" : ""), rc.w), rc.x, rc.y - 4);
    rgba(pal.grid); mgraphics.rectangle(rc.x, rc.y, rc.w, rc.h); mgraphics.fill();
    var xOf = function (jj) { return rc.x + rc.w * (jj - j0) / (j1 - j0); };
    if (P.handover && P.handover.overlapMs > 0.5) { var xo = Math.max(rc.x, xOf(G.jOf(P.onsetMs))), xt = Math.min(rc.x + rc.w, xOf(G.jOf(P.tailMs))); if (xt > xo) { rgba(pal.v.warn, 0.14); mgraphics.rectangle(xo, rc.y, xt - xo, rc.h); mgraphics.fill(); } }
    G.spans.forEach(function (sp) { var a = Math.max(rc.x, xOf(sp[0])), b = Math.min(rc.x + rc.w, xOf(sp[1])); if (b > a) { rgba(pal.v.bad, 0.2); mgraphics.rectangle(a, rc.y + rc.h * 0.25, b - a, rc.h * 0.5); mgraphics.fill(); } });
    rgba(pal.gridMajor); vline(Math.round(rc.x + rc.w / 2) + 0.5, rc.y, rc.y + rc.h);
    var k = rc.h * 0.46 / mz;
    if (gw) { strokeLine(gw.b, j0, j1, rc, k, cc, 0.28, 1); strokeLine(gw.a, j0, j1, rc, k, cl, 0.28, 1); strokeLine(gw.s, j0, j1, rc, k, pal.text, 0.25, 1.4); }
    strokeLine(G.b, j0, j1, rc, k, cc, 0.85, 1.2); strokeLine(G.a, j0, j1, rc, k, cl, 0.85, 1.2); strokeLine(G.s, j0, j1, rc, k, pal.text, 0.95, 1.8);
    font(false, 8); rgba(pal.label); text("\u221240 ms", rc.x + 2, rc.y + rc.h - 3); var e = "+40 ms"; text(e, rc.x + rc.w - textW(e) - 2, rc.y + rc.h - 3);
    if (G.drawnDb !== null) { var sd = "sum vs parts here " + fmtDb(P.sum && P.sum.handoverDb !== undefined && P.sum.handoverDb !== null ? P.sum.handoverDb : G.drawnDb); font(true, 8.5); backing(rc.x + 2, rc.y + 2, textW(sd) + 6, 12); rgba(pal.text); text(sd, rc.x + 5, rc.y + 11); }
}
function drawXcorr(rc, P) {
    var W = P.wave;
    font(true, 9); rgba(pal.label); text(clip("WAVE r AGAINST SHIFT \u00b7 \u221210 TO +10 ms", rc.w), rc.x, rc.y - 4);
    rgba(pal.grid); mgraphics.rectangle(rc.x, rc.y, rc.w, rc.h); mgraphics.fill();
    if (!W || !W.curve) { font(false, 9); rgba(pal.label); text("no waveform correlation", rc.x + 6, rc.y + 16); return; }
    var N = W.curve.length, ml = W.maxLag, yOf = function (v) { return rc.y + rc.h / 2 - v * rc.h * 0.45; }, xOf = function (i) { return rc.x + rc.w * i / (N - 1); };
    rgba(pal.gridMajor); hline(rc.x, rc.x + rc.w, Math.round(yOf(0)) + 0.5); vline(Math.round(xOf(ml)) + 0.5, rc.y, rc.y + rc.h);
    [0.5, -0.5].forEach(function (v) { rgba(pal.grid); mgraphics.set_dash([2, 3]); hline(rc.x, rc.x + rc.w, Math.round(yOf(v)) + 0.5); mgraphics.set_dash([]); });
    var step = Math.max(1, Math.floor(N / rc.w));
    for (var i = 0; i < N; i += step) { if (i === 0) mgraphics.move_to(xOf(i), yOf(W.curve[i])); else mgraphics.line_to(xOf(i), yOf(W.curve[i])); }
    rgba(pal.accent, 0.95); mgraphics.set_line_width(1.5); mgraphics.stroke(); mgraphics.set_line_width(1);
    // a best shift only for layers of one sound (|r| >= 0.5, the same rule as the advice); below it the
    // largest |r| is noise and its shift would read as advice
    var lb;
    if (isLayer(W)) {
        var bi = Math.round(ml + W.lagMs / 1000 * A.waveSR), bx = xOf(bi), by = yOf(W.r);
        rgba(pal.v[W.verdict]); mgraphics.arc(bx, by, 3.5, 0, Math.PI * 2); mgraphics.fill();
        lb = "best r " + W.r.toFixed(2) + " at " + (W.lagMs >= 0 ? "+" : "") + W.lagMs.toFixed(1) + " ms \u00b7 at 0 ms " + W.r0.toFixed(2);
    } else lb = "|r| stays under 0.5: no best shift (r at 0 ms " + W.r0.toFixed(2) + ")";
    font(false, 8.5); backing(rc.x + 2, rc.y + 2, textW(lb) + 6, 12); rgba(pal.text); text(clip(lb, rc.w - 8), rc.x + 5, rc.y + 11);
    var nt = isLayer(W) ? "|r| \u2265 0.5: layers of one sound" : "not layers of one sound: no flip or delay advice; kick vs bass near 0 is normal"; rgba(pal.label); text(clip(nt, rc.w - 8), rc.x + 5, rc.y + rc.h - 3);
    tip(rc.x, rc.y, rc.w, rc.h, "How alike the two waveforms are when one is shifted (\u221210 to +10 ms). Only near \u00b11 (layers of one sound) does a flip or delay make sense; a kick and a bass that take turns sit near 0, which is normal. For them, the useful picture is the phase at the handover (PHASE).");
}
function drawRows(rc, P, G) {
    font(true, 9); rgba(pal.label);
    text(clip("TRACKS \u00b7 SAME TIME AXIS \u00b7 EACH ROW SCALED TO ITSELF \u00b7 CLICK A ROW TO COMPARE IT", rc.w), rc.x, rc.y - 4);
    var N = G.rows.length, gap = 3, minH = 18, fit = Math.max(0, Math.floor((rc.h + gap) / (minH + gap))), shown = Math.min(N, fit);
    if (shown < N && shown > 0) shown = Math.max(0, Math.floor((rc.h - 12 + gap) / (minH + gap)));
    if (!shown) { font(false, 9); rgba(pal.label); text(N + " track rows don't fit: make the window taller", rc.x, rc.y + 10); return; }
    var rh = Math.min(34, (rc.h - (shown < N ? 12 : 0) + gap) / shown - gap), y = rc.y, n = G.n;
    for (var i = 0; i < shown; i++) {
        var R = G.rows[i], col = colorOf(member(R.id), R.idx), isLead = R.id === A.lead, isCmp = R.id === A.compare;
        var row = { x: rc.x + 96, y: y, w: rc.w - 96 - 70, h: rh };
        rgba(pal.grid); mgraphics.rectangle(row.x, row.y, row.w, row.h); mgraphics.fill();
        if (isCmp || isLead) { rgba(isCmp ? pal.accent : pal.text, isCmp ? 0.8 : 0.35); mgraphics.set_line_width(1); mgraphics.rectangle(row.x + 0.5, row.y + 0.5, row.w - 1, row.h - 1); mgraphics.stroke(); }
        if (R.peak > 1e-6) strokeLine(R.w, 0, n, row, row.h * 0.45 / R.peak, col, 0.9, 1);
        font(true, 9); rgba(col); text(clip(R.name, 70), rc.x, y + rh / 2 + 3);
        font(false, 8); rgba(pal.label); var tag = isLead ? "LEAD" : (isCmp ? "COMPARE" : ""); if (tag && rh >= 24) text(tag, rc.x, y + rh / 2 + 13);
        font(false, 9); rgba(R.db === null ? pal.label : pal.text);
        var lv = R.db === null ? "silent in " + BAND_SHORT[A.band] : "peak " + fmtDb(R.db); text(clip(lv, 66), row.x + row.w + 6, y + rh / 2 + 3);
        if (!isLead && !isCmp) (function (nm) { hit(rc.x, y, rc.w, rh, function () { choose({ lead: nameOf(A.lead), compare: nm, band: A.band }); }); })(R.name);
        y += rh + gap;
    }
    if (shown < N) { font(false, 9); rgba(pal.label); text("+" + (N - shown) + " more track" + (N - shown > 1 ? "s" : "") + ": make the window taller", rc.x, y + 8); }
}

// --- PHASE
function drawPhase(r, P, en) {
    var S = phasePic(P), g = ghost(), gs = g && g.sine ? g.sine : null;
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    var colW = Math.max(160, Math.round(r.w * (en ? 0.30 : 0.36)));
    var plot = { x: r.x, y: r.y, w: r.w - colW - 12, h: (en ? Math.round(r.h * 0.55) : r.h) - 34 };
    if (!S.ok) {
        // no sines: the reason, never a picture that contradicts What to fix
        if (!(g && g.hidden)) plot.w = r.w;
        rgba(pal.grid); mgraphics.rectangle(plot.x, plot.y, plot.w, plot.h); mgraphics.fill();
        var y = plot.y + 18;
        font(true, 11); rgba(pal.v.na); y += 13 * textLines("NO PHASE PICTURE", plot.x + 12, y, plot.w - 24, 1, 13);
        font(true, 10); rgba(pal.text); y += 13 * textLines(S.why, plot.x + 12, y + 4, plot.w - 24, 2, 13) + 4;
        font(false, 9.5); rgba(pal.label); y += 12 * textLines(S.help, plot.x + 12, y + 4, plot.w - 24, 3, 12) + 6;
        if (S.pitch) {
            font(true, 9.5); var pl = "open PITCH \u203a"; rgba(pal.accent); text(pl, plot.x + 12, y + 8);
            hit(plot.x + 8, y - 4, textW(pl) + 8, 16, function () { view.waves = "pitch"; });
        }
        font(false, 8.5); rgba(pal.label);
        textLines("Sines are drawn only when Spektra gives phase advice, so this picture never contradicts What to fix.", r.x, r.y + r.h - 2 - (en ? Math.round(r.h * 0.45) : 0), r.w, 2, 11);
        if (g && g.hidden) { font(false, 8.5); rgba(pal.v.na); text(clip(g.hidden, colW), plot.x + plot.w + 12, r.y + 10); }
        return;
    }
    var T = 1000 / S.f, t0 = -1.25 * T, t1 = 1.25 * T, amp = Math.max(S.aA + S.aB, gs ? gs.aA + gs.aB : 0);
    var xOf = function (ms) { return plot.x + plot.w * (ms - t0) / (t1 - t0); }, yc = plot.y + plot.h / 2, k = plot.h * 0.46 / amp;
    rgba(pal.grid); hline(plot.x, plot.x + plot.w, Math.round(yc) + 0.5);
    for (var q = -1; q <= 1; q++) { var xq = Math.round(xOf(q * T)) + 0.5; rgba(q === 0 ? pal.gridMajor : pal.grid); vline(xq, plot.y, plot.y + plot.h); }
    font(false, 8); rgba(pal.label); text("0 = " + (cm ? cm.name : "compare") + "'s onset", xOf(0) + 3, plot.y + plot.h + 9);
    text("\u2212" + T.toFixed(1) + " ms", xOf(-T) + 3, plot.y + plot.h + 9); text("+" + T.toFixed(1) + " ms", xOf(T) + 3, plot.y + plot.h + 9);
    var sine = function (aA, aB, rad, which, col, alpha, lw) {
        var steps = Math.max(40, Math.round(plot.w / 2)), w = 2 * Math.PI * S.f / 1000;
        for (var i = 0; i <= steps; i++) {
            var t = t0 + (t1 - t0) * i / steps, v = which === 0 ? aA * Math.sin(w * t) : (which === 1 ? aB * Math.sin(w * t + rad) : aA * Math.sin(w * t) + aB * Math.sin(w * t + rad));
            if (i === 0) mgraphics.move_to(xOf(t), yc - v * k); else mgraphics.line_to(xOf(t), yc - v * k);
        }
        rgba(col, alpha); mgraphics.set_line_width(lw); mgraphics.stroke(); mgraphics.set_line_width(1);
    };
    if (gs) { sine(gs.aA, gs.aB, gs.rad, 1, cc, 0.28, 1); sine(gs.aA, gs.aB, gs.rad, 0, cl, 0.28, 1); sine(gs.aA, gs.aB, gs.rad, 2, pal.text, 0.25, 1.4); }
    sine(S.aA, S.aB, S.rad, 1, cc, 0.9, 1.4);
    sine(S.aA, S.aB, S.rad, 0, cl, 0.9, 1.4);
    sine(S.aA, S.aB, S.rad, 2, pal.text, 0.95, 2);
    // matching peaks: the lead's first peak after 0 and the compare's nearest one; the gap is the shift
    var dt = S.rad / (2 * Math.PI) * T, tA = T / 4, tB = tA - dt, v = phaseQuiet(P.phase) ? "na" : phaseV(P.phase), ya = plot.y + 12;
    rgba(cl); mgraphics.arc(xOf(tA), yc - S.aA * k, 3, 0, Math.PI * 2); mgraphics.fill();
    rgba(cc); mgraphics.arc(xOf(tB), yc - S.aB * k, 3, 0, Math.PI * 2); mgraphics.fill();
    rgba(pal.v[v]); mgraphics.set_line_width(1.5);
    vline(xOf(tA), ya - 4, ya + 4); vline(xOf(tB), ya - 4, ya + 4); hline(Math.min(xOf(tA), xOf(tB)), Math.max(xOf(tA), xOf(tB)), ya); mgraphics.set_line_width(1);
    mgraphics.set_dash([2, 2]); rgba(pal.v[v], 0.6); vline(xOf(tA), ya, yc - S.aA * k); vline(xOf(tB), ya, yc - S.aB * k); mgraphics.set_dash([]);
    font(true, 9.5); var al = Math.round(Math.abs(S.deg)) + "\u00b0 = " + Math.abs(dt).toFixed(1) + " ms";
    var ax = clamp((xOf(tA) + xOf(tB)) / 2 - textW(al) / 2, plot.x, plot.x + plot.w - textW(al)); backing(ax - 3, ya - 15, textW(al) + 6, 12); rgba(pal.v[v]); text(al, ax, ya - 5);
    tip(plot.x, plot.y, plot.w, plot.h, "Simplified: only the " + Math.round(S.f) + " Hz part of each track, at the level and phase fitted at the handover (" + (la ? la.name : "lead") + "'s last 40 ms, " + (cm ? cm.name : "compare") + "'s first 40 ms). The bright line is their sum. One delay lines up one frequency only.");
    var items = [[la ? la.name : "lead", cl, "line", 0.9, 1.4], [cm ? cm.name : "compare", cc, "line", 0.9, 1.4], ["sum", pal.text, "line", 0.95, 2]];
    if (gs) items.push(["faint = before (" + Math.round((Date.now() - g.t) / 1000) + " s ago)", pal.text, "line", 0.3, 1]);
    var ly = plot.y + plot.h + 22, st = settleText();
    if (st) { font(true, 8.5); rgba(pal.v.warn); var sw = textW("settling\u2026"); text("settling\u2026", plot.x, ly); tip(plot.x, ly - 10, sw, 12, st); legend(items, plot.x + sw + 12, ly, plot.x + plot.w); }
    else legend(items, plot.x, ly, plot.x + plot.w);
    // text column: angle, zones, advice, sum
    var x = plot.x + plot.w + 12, y = r.y + 10, cw = r.x + r.w - x;
    font(true, 10.5); rgba(pal.v[v]); text("\u0394\u03c6 " + Math.round(S.deg) + "\u00b0 at " + Math.round(S.f) + " Hz", x, y); y += 10;
    var zw = Math.min(cw, 180), zx = x, zy = y, zf = function (d) { return zx + zw * d / 180; };
    [[0, 60, "ok"], [60, 120, "warn"], [120, 180, "bad"]].forEach(function (z) { rgba(pal.v[z[2]], 0.35); mgraphics.rectangle(zf(z[0]), zy, zf(z[1]) - zf(z[0]) - 1, 6); mgraphics.fill(); });
    rgba(pal.text); var mx = zf(Math.abs(S.deg)); mgraphics.move_to(mx - 4, zy - 4); mgraphics.line_to(mx + 4, zy - 4); mgraphics.line_to(mx, zy + 2); mgraphics.close_path(); mgraphics.fill();
    font(false, 8); rgba(pal.label); text("0\u00b0", zx, zy + 15); var l60 = "60\u00b0"; text(l60, zf(60) - textW(l60) / 2, zy + 15); var l120 = "120\u00b0"; text(l120, zf(120) - textW(l120) / 2, zy + 15); var l180 = "180\u00b0"; text(l180, zf(180) - textW(l180), zy + 15);
    y = zy + 30;
    var pq = phaseQuiet(P.phase), fix = pq ? quietText() : P.phase.fix.replace(/ \(at [^)]*\)$/, "");
    font(true, 9.5); rgba(pal.text); y += 12 * textLines("\u2192 " + fix, x, y, cw, 2, 12) + 3;
    font(false, 9); rgba(pal.label);
    if (P.latency) { rgba(pal.v.caution); y += 11 * textLines(latencyText(P.latency, cw, 2), x, y, cw, 2, 11) + 3; rgba(pal.label); }
    if (S.octave) { y += 11 * textLines(S.octave, x, y, cw, 2, 11) + 3; }
    if (P.phase.quiet && !pq) { rgba(pal.v.na); y += 11 * textLines(nameOf(A.lead) + "'s tail is quiet there: phase barely matters", x, y, cw, 2, 11) + 3; }
    rgba(pal.label); y += 11 * textLines("simplified: only the " + Math.round(S.f) + " Hz part", x, y, cw, 2, 11) + 3;
    if (g && g.hidden) { rgba(pal.v.na); textLines(g.hidden, x, y + 2, cw, 2, 11); }
    if (!en) return;
    // enlarged: the real waves around the handover under the sines, for comparison
    var G = wavePic(P), rc = { x: r.x, y: plot.y + plot.h + 44, w: r.w, h: r.y + r.h - (plot.y + plot.h + 44) };
    if (rc.h > 40) drawTailZoom(rc, P, G, g && g.wave ? g.wave : null, cl, cc);
}

// ---- pitch over time (Waveforms card › PITCH): each track's pitch curve from its onset, the
// settled tail note, sweep start and settle time
var PV_LO = 25, PV_HI = 280;
// Time ticks for the PITCH, TIME-FREQ and WAVE views: 0 ms = the lead's hit (onset), then every 16th.
// fx maps ms relative to the lead's peak (the analysis' time base) to x.
function hitMs(P) { return P.leadOnsetMs !== undefined ? P.leadOnsetMs : 0; }
function hitTicks(P, t0, t1, fx, yTop, yBot, yLabel) {
    font(false, 8);
    var end = -1e9;
    for (var q = -1; q <= 4; q++) {
        var t = hitMs(P) + q * A.beatMs / 4; if (t < t0 || t > t1) continue;
        var x = Math.round(fx(t)) + 0.5;
        rgba(q === 0 ? pal.gridMajor : pal.grid); vline(x, yTop, yBot);
        if (q >= 0 && q <= 3) {
            var lb = q === 0 ? "0 ms = " + (member(A.lead) ? member(A.lead).name : "lead") + " hit" : Math.round(q * A.beatMs / 4) + " ms";
            if (q === 0 && x + 2 + textW(lb) > fx(t + A.beatMs / 4) - 4) lb = "0 ms";       // narrow plot: short form
            if (x + 2 > end) { rgba(pal.label); text(lb, x + 2, yLabel); end = x + 2 + textW(lb) + 6; }
        }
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
    var why = P.noNote ? P.noNote[isLead ? "a" : "b"] : null, note = isLead ? P.noteA : P.noteB, notes = P.notes ? (isLead ? P.notes.a : P.notes.b) : null;
    if (why === "varies") return ["varies beat to beat: no steady note", null];
    if (why === "changes") return ["changes notes" + (notes ? ": " + notes.notes.slice(0, 3).map(function (x) { return x.name; }).join(" / ") : ""), "the average of several notes has no pitch of its own"];
    if (!c || c.pts.length < 3 && !c.tail) {
        var few = c && c.pts.length ? "only " + c.pts.length + (c.pts.length > 1 ? " cycles" : " cycle") + " to read" : (!isLead && P.onsetMs === null ? "doesn't start after " + nameOf(A.lead) + "'s hit" : null);
        if (note) return [(note.main ? "mostly " : "") + note.name + " " + fmtC(note.cents) + (note.main ? "" : " (one reading, no curve)"), few];
        return ["no clear cycles", P.noNote && P.noNote.hint ? P.noNote.hint : few];
    }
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
    var curves = !!(P.curveA || P.curveB), plot = { x: r.x, y: r.y, w: Math.round(r.w * 0.62), h: r.h }, ax = pvAxes(plot, P);
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    if (curves) { pvGrid(plot, ax, P); pvCurve(P.curveB, ax, cc, true); pvCurve(P.curveA, ax, cl, true); }
    else {
        rgba(pal.grid); mgraphics.rectangle(plot.x, plot.y, plot.w, plot.h); mgraphics.fill();
        font(true, 10); rgba(pal.v.na);
        textLines(A.band === "full" ? "Pitch over time needs BAND Sub or Low" : "No pitch over time: no clear cycles in either track", plot.x + 12, plot.y + 22, plot.w - 24, 2, 13);
    }
    tip(plot.x, plot.y, plot.w, plot.h, TIP.pitch);
    var x = plot.x + plot.w + 12, y = r.y + 10, w = r.x + r.w - x;
    [[la, P.curveA, P.fallingA, cl, true], [cm, P.curveB, P.fallingB, cc, false]].forEach(function (e) {
        if (!e[0]) return;
        var t = curveText(e[1], e[2], P, e[4]);
        font(true, 10.5); rgba(e[3]); text(clip(e[0].name, w), x, y);
        font(true, 9.5); rgba((e[4] ? P.noteA : P.noteB) ? pal.text : pal.v.warn); var n1 = textLines(t[0], x, y + 13, w, 2, 11);
        var room = Math.max(1, Math.min(2, Math.floor((r.y + r.h + 4 - (y + 13 + n1 * 11)) / 11) + 1));
        font(false, 9); rgba(pal.label); var n2 = t[1] ? textLines(t[1], x, y + 13 + n1 * 11, w, room, 11) : 0;
        y += 13 + (n1 + n2) * 11 + 8;
    });
    if (P.tuning && y + 4 < r.y + r.h) { font(false, 9); rgba(pal.v[tuneV(P)]); textLines(tuneJudged() ? (curves ? "tuning and phase use these tail notes: " : "tuning uses these notes: ") + Math.abs(P.tuning.centsApart).toFixed(0) + " c apart" : "tuning not judged: " + (P.varies || []).join(" + ") + " varies beat to beat", x, y, w, 2, 11); }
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
    fixSnap = { t: Date.now(), band: A.band, values: SpektraGroup.fixValues(A), problems: (A.fix || []).map(function (p) { return { key: p.key, kind: p.kind, title: p.title, value: p.value }; }), pic: capturePic() };
}
function drawFix(r0) {
    var F = A.fix || [], H = A.headroom, now = Date.now();
    var cv = A.coverage;
    var all = cv && cv.allJudged;
    // the tab already says WHAT TO FIX: the title is the result (1.3.0; the long form ran under the tabs)
    var r = panel(r0, (F.length ? F.length + (F.length === 1 ? " PROBLEM" : " PROBLEMS") + ", WORST FIRST" : (all ? "NOTHING FOUND FOR THIS PAIR" : "NOTHING FOUND IN WHAT WAS CHECKED")), F.length ? F[0].severity : (all ? "ok" : "part"), 62 + tabsWidth([["fix", "WHAT TO FIX"], ["pair", "PAIR"]]));
    tabs(r0, "pair", [["fix", "WHAT TO FIX"], ["pair", "PAIR"]], 62);
    var y = r.y + 9, cur = SpektraGroup.fixValues(A), lh = 11, n;
    font(false, 8.5); rgba(pal.label);
    y += lh * textLines(coverageText(cv), r.x, y, r.w, 2, lh);
    var ot = othersText(cv);
    if (ot) { font(true, 8.5); rgba(pal.text); y += lh * textLines(ot, r.x, y, r.w, 2, lh); }
    if (A.pair && A.pair.latency && !A.pair.silent) { font(true, 8.5); rgba(pal.v.caution); y += lh * textLines(latencyText(A.pair.latency, r.w, 2), r.x, y, r.w, 2, lh); }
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
        tip(r.x, y - 10, r.w, rowH - 2, p.title + ": " + p.value + " (target " + p.target + ")\nFix: " + p.fix + (p.note ? "\n" + p.note : "") + (p.latency ? "\n" + p.latency : ""));
        y += rowH;
    }
    if (F.length > shown) { font(false, 9); rgba(pal.label); text("+" + (F.length - shown) + " more: make the window taller", r.x + 12, y - 8); y += 6; }
    if (fixSnap) {                                       // problems at capture that aren't listed now
        fixSnap.problems.forEach(function (q) {
            if (keys[q.key] || y + 13 > bottom + 4) return;
            var c = checkOf(cv, q.key), before = fmtVal(q.kind, fixSnap.values[q.key]), same = snapComparable(q.kind);
            if (same && c && ((c.judged && c.ok) || c.nosub)) {  // fixed: the same check, judged now, within target (1.4.1: or no sub left)
                font(true, 9.5); rgba(pal.v.ok);
                text(clip("\u2713 " + q.title + ": " + before + " \u2192 " + (c.nosub ? "no sub left" : fmtVal(q.kind, cur[q.key])) + " (fixed)", r.w - 12), r.x + 12, y);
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
    var lab = fixSnap ? "BEFORE (" + BAND_SHORT[fixSnap.band] + "): " + Math.round((now - fixSnap.t) / 1000) + " s ago \u00b7 CLEAR" : "\u25c9 CAPTURE BEFORE", bw = textW(lab) + 12, bx = r.x + r.w - bw, by = r.y + r.h - 10;
    rgba(pal.accent, 0.16); mgraphics.rectangle_rounded(bx, by, bw, 15, 4, 4); mgraphics.fill();
    rgba(pal.accent); text(lab, bx + 6, by + 11);
    hit(bx, by, bw, 15, toggleCapture);
    tip(bx, by, bw, 15, "Capture the current readings, change one thing, then read each row's before value. Problems that are gone are listed as fixed.");
}

// ---- pair card
function drawPair(r0) {
    if (view.pair === "fix" && A.fix) { drawFix(r0); return; }
    var P = A.pair, la = member(A.lead), cm = member(A.compare);
    var r = panel(r0, "PAIR \u00b7 " + (la ? la.name.toUpperCase() : "\u2014") + "  \u2192  " + (cm ? cm.name.toUpperCase() : "\u2014"), P ? P.verdict : null, (P ? 62 : 12) + tabsWidth([["fix", "WHAT TO FIX"], ["pair", "PAIR"]]));
    if (A.fix) tabs(r0, "pair", [["fix", "WHAT TO FIX"], ["pair", "PAIR"]], P ? 62 : 12);
    if (!P || P.silent) {
        var q = [la, cm].filter(function (m) { return m && !m.active; })[0];
        font(false, 10); rgba(pal.label);
        text(!q ? "One of the two is silent in this band" : q.name + (q.playing && A.band !== "full" ? " has nothing " + (A.band === "sub" ? "below 120 Hz" : "below 250 Hz") + " (it is playing)" : " is silent"), r.x, r.y + 16);
        return;
    }
    var rows = [], nA = P.notes && P.notes.a, nB = P.notes && P.notes.b;
    rows.push(["Envelopes", "envelope r " + P.envR.toFixed(2) + " \u00b7 " + P.relation + " \u00b7 both loud " + P.coOccMs.toFixed(0) + " ms/beat", null, TIP.env]);
    if (P.handover) rows.push(["Handover", P.handover.overlapMs > 0.5 ? P.handover.overlapMs.toFixed(0) + " ms overlap" : "clean", P.handover.verdict]);
    rows.push(["Under the lead", P.duckDb.toFixed(1) + " dB dip \u00b7 " + Math.round(P.recovery * 100) + "% back a 16th later", null]);
    var NO_NOTE = { falling: "still falling", varies: "varies beat to beat", unsteady: "no steady note", none: "no clear cycles" };
    var pitchOf = function (note, n, why) {
        if (n && why === "changes") return n.notes.slice(0, 3).map(function (x) { return x.name; }).join(" / ") + " (changes)";
        if (!note) return NO_NOTE[why] || "\u2014";
        return (note.main ? "mostly " : "") + note.name + " " + fmtC(note.cents);
    };
    if (P.noteA || P.noteB || P.noNote) {
        var pv = P.tuning ? tuneV(P) : ((nA && nA.changes && !(P.noteA && P.noteA.main)) || (nB && nB.changes && !(P.noteB && P.noteB.main)) ? "warn" : null);
        rows.push(["Pitch", pitchOf(P.noteA, nA, P.noNote && P.noNote.a) + "  /  " + pitchOf(P.noteB, nB, P.noNote && P.noNote.b) + (P.tuning ? "  \u00b7  " + Math.abs(P.tuning.centsApart).toFixed(0) + " c apart" : ""), pv,
            noteTip(la, nA, P.noteA) + "\n" + noteTip(cm, nB, P.noteB) + "\n" + TIP.pitch]);
    }
    if (P.latency) rows.push(["Latency", P.latency.short, "caution", P.latency.note + "\nThis concerns Handover, phase and the delay advice."]);
    var old = [la, cm].filter(function (m) { return m && m.minor !== undefined && m.minor < 2; });
    if (old.length) rows.push(["Notes", "update Spektra on " + old.map(function (m) { return m.name; }).join(" + ") + " (1.0.6+) to check note changes", null]);
    if (P.phase) rows.push(["Handover phase", (P.phase.deg === null ? P.phase.withheld : Math.round(P.phase.deg) + "\u00b0") + " \u2192 " + (phaseQuiet(P.phase) ? quietText() : P.phase.fix), phaseV(P.phase)]);
    if (P.phase && P.phase.h2) {
        var h2 = P.phase.h2;
        rows.push(["2nd harmonic", h2.weak ? (h2.residue ? h2.weak + "'s 2nd harmonic (" + Math.round(h2.weakDb) + " dB) is mostly its short decay, not a real harmonic: fundamental only" : h2.weak + " has little 2nd harmonic (" + Math.round(h2.weakDb) + " dB): fundamental only") :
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

// "+0.42", "\u22120.4", and "0.0" (no sign) when it rounds to zero
function signedR(r, dec) { var k = Math.pow(10, dec), v = Math.round(r * k) / k; return v === 0 ? (0).toFixed(dec) : (v > 0 ? "+" : "\u2212") + Math.abs(v).toFixed(dec); }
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
            if (cs >= 22) { font(true, Math.min(10, cs * 0.3)); var s = signedR(cell.r, cs >= 34 ? 2 : 1); rgba(pal.text, 0.9); text(s, cx + cs / 2 - textW(s) / 2, cy + cs / 2 + 3.5); }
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
        // layers with no note: the waveform advice, not "phase n/a"
        if (P.phase && !(P.noNote && isLayer(P.wave))) items.push(["PHASE", P.phase.deg === null ? [P.phase.fix.replace("no phase advice: ", "n/a: ")] : (phaseQuiet(P.phase) ? [Math.round(P.phase.deg) + "\u00b0, tail quiet: doesn't matter now", Math.round(P.phase.deg) + "\u00b0, tail quiet", "tail quiet"] : (P.phase.verdict === "ok" ? [Math.round(P.phase.deg) + "\u00b0 in phase"] : phaseShort(P.phase))), phaseV(P.phase)]);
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
    var lt = top.latency && rest > 1 && A.pair.latency;
    textLines("\u2192 " + top.short, tx, yy, tw, lt ? rest - 1 : rest, 11);
    if (lt) { font(true, 7.5); rgba(pal.v.caution); text(clip(lt.brief, tw), tx, y + h - (F.length > 1 ? 15 : 5)); }
    if (F.length > 1) { font(false, 7.5); rgba(pal.label); text("+" + (F.length - 1) + " more in \u2922 Group", tx, y + h - 5); }
    tip(x, y, w, h, top.title + ": " + top.value + " (target " + top.target + ")\nFix: " + top.fix + (top.note ? "\n" + top.note : "") + (top.latency ? "\n" + top.latency : ""));
}

// phase advice, longest first; every form keeps the direction (earlier / later / flip)
function phaseShort(ph) {
    var d = Math.round(ph.deg) + "\u00b0 ", f = ph.fix.replace(/ \(at .*\)$/, ""), nm = ph.track, sh = ph.shiftMs;
    var s = /^flip/.test(f) ? "flip " + nm : (sh > 0 ? nm + " " + sh.toFixed(1) + " ms later" : nm + " " + (-sh).toFixed(1) + " ms earlier");
    var t = /^flip/.test(f) ? "flip" : (sh > 0 ? "+" : "\u2212") + Math.abs(sh).toFixed(1) + " ms " + (sh > 0 ? "later" : "earlier");
    return [d + ph.fix, d + f, d + s, s, t, /^flip/.test(f) ? "flip" : (sh > 0 ? "later" : "earlier")];
}

// mockup / tests: what the last paint used (layout, cards drawn, chips, picture data, redraw counts)
function inspect() {
    var P = A && A.pair;
    if (P && !P.silent && P.waves) { wavePic(P); phasePic(P); }
    return { layout: lastLayout, latency: latencyLog.slice(), latencyNote: P && P.latency ? P.latency.note : null, drawn: drawnCards.slice(), chips: chipLog.slice(), cards: getvalueof()[3], viewsOpen: viewsOpen, enlarge: +view.enlarge, waves: view.waves,
             gate: { req: gate.st.req, paints: gate.st.paints, unasked: gate.st.unasked, errors: gate.st.errors, active: gate.active }, settling: A ? !!A.settling : null, settleD: A ? A.settleD : null,
             pair: P && !P.silent ? { overlapMs: P.handover ? P.handover.overlapMs : null, onsetMs: P.onsetMs, tailMs: P.tailMs, sum: P.sum, deg: P.phase ? P.phase.deg : null, withheld: P.phase ? P.phase.withheld || null : "no phase",
             fix: P.phase ? P.phase.fix : null, cents: P.tuning ? P.tuning.centsApart : null, tune: P.tuning ? P.tuning.verdict : null } : null,
             pic: picC.serial >= 0 ? { drawnDb: picC.drawnDb, m: picC.m, spans: picC.spans.length, a: picC.a, b: picC.b, s: picC.s, hc: picC.hc, jOf: picC.jOf, rows: picC.rows.map(function (R) { return R.name + ":" + (R.db === null ? "silent" : R.db.toFixed(1)); }) } : null,
             phase: phC.serial >= 0 ? { ok: phC.ok, why: phC.why || null, aA: phC.aA, aB: phC.aB, deg: phC.deg } : null,
             issues: issueInspect(), fixList: A && A.fix ? A.fix.map(function (f) { return f.key + ":" + f.severity; }) : [], ghost: fixSnap && fixSnap.pic ? (ghost() && ghost().hidden ? "hidden" : "shown") : "none" };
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

/*
 * Spektra Groups: Issue board (1.4.0). Pure bookkeeping, no drawing: the Group window feeds it one
 * snapshot per analysis and draws what it keeps (group-ui.js, ISSUES view).
 *
 * Time is counted in bars of the music, from the members' beat counters (4 beats = 1 bar). A loop or
 * a jump in the song doesn't move the counter back; the song bar is kept only to label things.
 * Readings taken during one bar are summed up when the next bar starts:
 *   over  most of the judged readings were problems (severity: the worst of them)
 *   ok    most were within target
 *   na    nothing judged (silent, not selected, not in the group, advice withheld): never clean
 * Rules
 *   enter     over in 2 of the last 4 bars
 *   fixed     4 judged bars in a row within target (na bars neither count nor break the run)
 *   reopen    a fixed issue that is over in 2 of the last 4 bars again: the same entry, reopened
 *   order     the order issues entered; nothing re-sorts
 *   dismiss   removes an entry; an open one stays hidden until it has been fixed once
 * An issue is one problem kind on one pair of tracks in one band ("overlap|Kick → Bass" + Sub), or on
 * one track for the mono check (any band). Readings never move from one pair or band to another.
 * Bounded: 16 bars of history per issue, at most MAX_ISSUES entries and MAX_TRACKED keys.
 */
var IssueBoard = (function () {
    var HIST = 16, ENTER_N = 2, ENTER_OF = 4, FIXED_RUN = 4, MAX_ISSUES = 24, MAX_TRACKED = 48, MAX_GAP = 16;
    var SEV = { warn: 1, bad: 2 };
    var BAND_SHORT = { sub: "Sub", low: "Low", full: "Full" };

    function median(a) {
        a = a.filter(function (x) { return x !== null && x !== undefined; });
        if (!a.length) return null;
        var s = a.slice().sort(function (x, y) { return x - y; }), m = s.length >> 1;
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }
    // how bad a value is, per kind: larger is worse (used for "worst")
    function score(kind, v) {
        if (v === null || v === undefined) return -Infinity;
        if (kind === "wave") return 1 - v;
        if (kind === "tuning" || kind === "phase") return Math.abs(v);
        return v;
    }
    function scopeOf(kind, key, band) {
        var tail = key.slice(key.indexOf("|") + 1);
        if (kind === "mono") return { track: tail, band: null, pair: null, text: tail + " \u00b7 below 120 Hz, any band" };
        var p = tail.split(" \u2192 ");
        return { pair: tail, lead: p[0], compare: p[1], band: band, text: tail + " \u00b7 " + (BAND_SHORT[band] || band) };
    }

    function Board() { this.reset(); }
    Board.prototype.reset = function () {
        this.bar = 0;              // bars counted so far (this board's own counter)
        this.lastBeats = null;
        this.songBar = null;
        this.cur = {};             // id -> readings in the current bar
        this.curSel = null;        // the selection of the last snapshot (for "not checked now")
        this.curTracks = null;
        this.rec = {};             // id -> record (history + entry state)
        this.issues = [];          // entered ids, in entry order
        this.muted = {};
        this.seq = 0;
        this.rev = 0;              // changes when anything shown changes
    };
    // id of an issue: kind|scope, plus the band for pair kinds
    function idOf(kind, key, band) { return kind === "mono" ? key : key + "|" + band; }

    // snap: { beats, songBar, playing, sel: {lead, compare, band}, tracks: [names],
    //         readings: [{ kind, key, band, state: "over"|"ok"|"na", sev, value, reason, okWhy, extra, info, pic }] }
    // Returns true when the board changed.
    Board.prototype.ingest = function (snap) {
        if (!snap || !snap.playing || !(snap.beats >= 0)) return false;   // stopped: the board holds as it is
        var b = Math.floor(snap.beats / 4), changed = false;
        if (this.lastBeats === null) { this.lastBeats = snap.beats; this.baseBar = b; }
        if (snap.beats <= this.lastBeats) { if (snap.beats < this.lastBeats) { this.lastBeats = snap.beats; this.baseBar = b; } return false; }
        var adv = b - this.baseBar;
        this.lastBeats = snap.beats;
        if (adv > 0) {                                   // a bar (or more) ended: sum it up first
            this.closeBar(Math.min(adv, MAX_GAP));
            this.baseBar = b;
            changed = true;
        }
        if (snap.songBar !== undefined && snap.songBar !== null) this.songBar = snap.songBar;
        this.curSel = snap.sel || null;
        this.curTracks = snap.tracks || null;
        var self = this;
        (snap.readings || []).forEach(function (r) {
            var id = idOf(r.kind, r.key, r.band);
            var c = self.cur[id] || (self.cur[id] = { kind: r.kind, key: r.key, band: r.kind === "mono" ? null : r.band, over: [], ok: [], na: [], sevs: [] });
            if (r.state === "over") { c.over.push(r.value); c.sevs.push(r.sev); if (!c.worst || score(r.kind, r.value) >= score(r.kind, c.worst.value)) c.worst = r; c.info = r.info || c.info; c.extra = r.extra; }
            else if (r.state === "ok") { c.ok.push(r.value); c.okWhy = r.okWhy || c.okWhy; }
            else c.na.push(r.reason || "no reading");
        });
        return changed;
    };

    // why an id had no reading this bar
    Board.prototype.missingWhy = function (R) {
        if (R.kind === "mono") return this.curTracks && this.curTracks.indexOf(R.scope.track) < 0 ? R.scope.track + " is not in the group now" : "no reading";
        var s = this.curSel;
        if (!s || s.lead !== R.scope.lead || s.compare !== R.scope.compare || s.band !== R.scope.band) return "select " + R.scope.pair + ", " + (BAND_SHORT[R.scope.band] || R.scope.band);
        return "no reading";
    };

    Board.prototype.closeBar = function (n) {
        var self = this, song = this.songBar;
        // records for problems seen this bar
        Object.keys(this.cur).forEach(function (id) {
            var c = self.cur[id];
            if (!self.rec[id] && c.over.length) {
                self.rec[id] = { id: id, kind: c.kind, key: c.key, scope: scopeOf(c.kind, c.key, c.band), hist: [], entered: false };
            }
        });
        for (var step = 0; step < n; step++) {
            Object.keys(this.rec).forEach(function (id) {
                var R = self.rec[id], c = step === 0 ? self.cur[id] : null, s;
                if (c && (c.over.length || c.ok.length)) {
                    var over = c.over.length >= c.ok.length && c.over.length > 0;
                    if (over) {
                        var sv = 0; c.sevs.forEach(function (x) { sv = Math.max(sv, SEV[x] || 1); });
                        s = { st: sv === 2 ? "bad" : "warn", v: median(c.over), song: song };
                        R.info = c.info || R.info; R.extra = c.extra;
                        if (!R.worst || score(R.kind, c.worst.value) > score(R.kind, R.worst.v)) R.worst = { v: c.worst.value, song: song, st: s.st, pic: c.worst.pic || null };
                    } else s = { st: "ok", v: median(c.ok), song: song, okWhy: c.okWhy || null };
                } else s = { st: "na", song: song, reason: step > 0 ? "no analysis in this bar" : (c && c.na.length ? c.na[0] : self.missingWhy(R)) };
                R.hist.push(s);
                if (R.hist.length > HIST) R.hist.shift();
            });
            this.bar++;
        }
        this.cur = {};
        this.applyRules();
        this.rev++;
    };

    function lastN(R, n) { return R.hist.slice(-n); }
    function overIn(R, n) { return lastN(R, n).filter(function (s) { return s.st === "bad" || s.st === "warn"; }).length; }
    function okRun(R) { var k = 0; for (var i = R.hist.length - 1; i >= 0; i--) { var s = R.hist[i]; if (s.st === "na") continue; if (s.st === "ok") k++; else break; } return k; }
    // bars of the current within-target run that passed only for a stated reason (okWhy: e.g. the lead's tail is quiet)
    function whyRun(R) { var k = 0; for (var i = R.hist.length - 1; i >= 0; i--) { var s = R.hist[i]; if (s.st === "na") continue; if (s.st !== "ok") break; if (s.okWhy) k++; } return k; }

    Board.prototype.applyRules = function () {
        var self = this;
        Object.keys(this.rec).forEach(function (id) {
            var R = self.rec[id], run = okRun(R);
            if (self.muted[id] && run >= FIXED_RUN) delete self.muted[id];          // dismissed, then fixed: may come back as new
            if (!R.entered) {
                if (overIn(R, ENTER_OF) >= ENTER_N && !self.muted[id]) {
                    R.entered = true; R.seq = ++self.seq; R.status = "open"; R.since = R.hist[R.hist.length - 1].song; R.reopened = 0;
                    self.issues.push(id);
                }
                return;
            }
            if (R.status === "fixed") {
                if (overIn(R, ENTER_OF) >= ENTER_N) { R.status = "open"; R.reopened++; R.cameBack = R.hist[R.hist.length - 1].song; }
                return;
            }
            if (run >= FIXED_RUN) { R.status = "fixed"; R.fixedAt = R.hist[R.hist.length - 1].song; return; }
            var judged = R.hist.filter(function (s) { return s.st !== "na"; }), l2 = judged.slice(-2);
            if (run >= 1) R.status = "improving";
            else if (R.worst && R.worst.st === "bad" && l2.length === 2 && l2[0].st === "warn" && l2[1].st === "warn") R.status = "improving";
            else R.status = "open";
        });
        // forget candidates that stopped showing; keep memory bounded
        Object.keys(this.rec).forEach(function (id) { var R = self.rec[id]; if (!R.entered && !overIn(R, ENTER_OF)) delete self.rec[id]; });
        while (this.issues.length > MAX_ISSUES) {
            var drop = -1;
            for (var i = 0; i < this.issues.length && drop < 0; i++) if (this.rec[this.issues[i]].status === "fixed") drop = i;
            if (drop < 0) drop = 0;
            delete this.rec[this.issues[drop]]; this.issues.splice(drop, 1);
        }
        var ids = Object.keys(this.rec);
        if (ids.length > MAX_TRACKED) ids.filter(function (id) { return !self.rec[id].entered; }).slice(0, ids.length - MAX_TRACKED).forEach(function (id) { delete self.rec[id]; });
    };

    // what the view draws, in entry order
    Board.prototype.list = function () {
        var self = this;
        return this.issues.map(function (id) {
            var R = self.rec[id], over = R.hist.filter(function (s) { return s.st === "bad" || s.st === "warn"; });
            var judged = R.hist.filter(function (s) { return s.st !== "na"; }), na = R.hist.filter(function (s) { return s.st === "na"; });
            var lastJ = judged.length ? judged[judged.length - 1] : null, lastOver = over.length ? over[over.length - 1] : null;
            var last = R.hist[R.hist.length - 1], c = self.cur[id];
            var nowSt = c && (c.over.length || c.ok.length) ? (c.over.length >= c.ok.length ? "over" : "ok") : null;   // the bar still running
            var nowWhy = nowSt === "ok" ? c.okWhy || null : null;
            return { id: id, kind: R.kind, key: R.key, scope: R.scope, status: R.status, seq: R.seq, since: R.since, reopened: R.reopened, cameBack: R.cameBack || null,
                     fixedAt: R.fixedAt || null, hist: R.hist.slice(), typical: median(over.map(function (s) { return s.v; })), typicalSt: lastOver ? lastOver.st : null,
                     worst: R.worst || null, lastJudged: lastJ, okRun: okRun(R), seen: over.length, judged: judged.length, notJudged: na.length,
                     nowNA: last && last.st === "na" ? last.reason : null, nowSt: nowSt, nowWhy: nowWhy, whyRun: whyRun(R), info: R.info || null, extra: R.extra || null };
        });
    };
    Board.prototype.counts = function () {
        var o = { open: 0, improving: 0, fixed: 0 }, self = this;
        this.issues.forEach(function (id) { o[self.rec[id].status]++; });
        return o;
    };
    Board.prototype.dismiss = function (id) {
        var i = this.issues.indexOf(id); if (i < 0) return false;
        var R = this.rec[id];
        if (R.status !== "fixed") this.muted[id] = 1;
        delete this.rec[id]; this.issues.splice(i, 1); this.rev++;
        return true;
    };
    Board.prototype.clearFixed = function () {
        var self = this, n = 0;
        this.issues.slice().forEach(function (id) { if (self.rec[id].status === "fixed") { self.dismiss(id); n++; } });
        return n;
    };

    return { Board: Board, HIST: HIST, ENTER_N: ENTER_N, ENTER_OF: ENTER_OF, FIXED_RUN: FIXED_RUN, MAX_ISSUES: MAX_ISSUES, MAX_TRACKED: MAX_TRACKED, idOf: idOf, score: score };
})();

if (typeof module !== "undefined" && module.exports) module.exports = IssueBoard;

/*
 * Spektra Groups: ISSUES view (1.4.0), drawn in the big Group window in place of the cards.
 * Loaded after group-ui.js (same v8ui script); the rules live in issue-board.js.
 *
 * Feeding: after each new analysis in the big window (refresh -> boardFeed), one reading per check of
 * What to fix: over / ok / not judged (with the reason). The strip view never feeds the board, and
 * nothing here runs on the audio thread. The board only listens while the Group window is open and
 * is not saved with the Set.
 * Drawing: mgraphics can't scroll, so issues are paged: tiles in entry order, packed page by page;
 * one device chain open at a time, and opening one jumps to its page. Every tile, open or folded,
 * fits the board at the smallest big window (600 x 320): an open chain's notes are cut to fit
 * (whole text on hover), its device rows never are.
 */
var board = new IssueBoard.Board();
var issuesOn = false, issuePg = 0, issueOpenId = null, issueLast = null;
var KIND_TITLE = { overlap: "Overlap", tuning: "Tuning", phase: "Handover phase", wave: "Layers", clash: "Clash", mono: "Sub not mono" };
var LIMIT = { overlap: 5, tuning: 15, phase: 60, mono: -20 };

// ------------------------------------------------------------ messages
function issues(v) { issuesOn = v === undefined ? !issuesOn : !!+v; viewsOpen = false; wake(); }     // message: issues 0/1
function issuePage(p) { issuePg = Math.max(0, p | 0); wake(); }
function issueOpen(id) { id = String(id); if (issueOpenId === id) issueOpenId = null; else { issueOpenId = id; issuePg = -1; } wake(); }   // -1: the page of the open one
function issueDismiss(id) { if (issueOpenId === String(id)) issueOpenId = null; board.dismiss(String(id)); wake(); }
function issueClearFixed() { board.clearFixed(); wake(); }
function issueSig() { return [issuesOn ? 1 : 0, issuePg, issueOpenId || "-", board.rev].join(","); }

// ------------------------------------------------------------ feeding (after a new analysis, big window only)
function maxBeats() {
    var b = 0;
    if (src) src.members.forEach(function (m) { if (m.pub && m.pub.beats > b) b = m.pub.beats; });
    return b;
}
function pctOf(s) { var m = /(\d+)\s*%/.exec(s || ""); return m ? +m[1] : null; }
function boardFeed() {
    if (!A || !A.coverage || !A.members.length) return;
    var vals = SpektraGroup.fixValues(A), fixBy = {}, P = A.pair, rs = [];
    (A.fix || []).forEach(function (p) { fixBy[p.key] = p; });
    A.coverage.checks.forEach(function (c) {
        if (!KIND_TITLE[c.kind]) return;
        var r = { kind: c.kind, key: c.key, band: A.band }, v = vals[c.key], p = fixBy[c.key];
        // 1.4.1: a playing track with no sub left is a clean bar for its "Sub not mono" issue (said as such)
        if (!c.judged && c.kind === "mono" && c.nosub) { r.state = "ok"; r.okWhy = "nosub"; r.value = null; }
        else if (!c.judged) { r.state = "na"; r.reason = c.reason || "not judged"; }
        else if (p) {
            r.state = "over"; r.sev = p.severity;
            r.value = c.kind === "clash" ? pctOf(p.value) : (v ? v.value : null);
            r.info = { title: p.title, value: p.value, target: p.target, fix: p.fix, short: p.short, note: p.note, latency: p.latency, tracks: p.tracks };
            if (c.kind === "tuning" && P && P.tuning && P.tuning.keyOffCents > 50) r.extra = "off the key";
            r.pic = issuePic(c.kind, r.value);
        } else if (c.ok) {
            r.state = "ok"; r.value = c.kind === "clash" ? null : (v ? v.value : null);
            if (c.kind === "phase" && P && phaseQuiet(P.phase)) r.okWhy = "quiet";     // passes over 60\u00b0 only because the lead's tail is quiet
        } else { r.state = "na"; r.reason = "no advice now"; }
        rs.push(r);
    });
    var bars = A.bars && A.bars.length ? A.bars[A.bars.length - 1].bar + 1 : null;
    board.ingest({ beats: maxBeats(), songBar: bars, playing: !allStopped(), sel: { lead: nameOf(A.lead), compare: nameOf(A.compare), band: A.band },
                   tracks: A.members.map(function (m) { return m.name; }), readings: rs });     // viewSig carries board.rev
}
// a small copy of what the problem looked like (kept only for the worst bar of each issue)
function issuePic(kind, value) {
    var P = A.pair, i, out;
    if (kind === "mono") return { t: "sm", v: value };
    if (!P || P.silent) return null;
    if (kind === "tuning" && P.tuning) return { t: "cents", c: P.tuning.centsApart };
    if (kind === "overlap") {
        var la = member(A.lead), cm = member(A.compare);
        if (!la || !cm) return null;
        return { t: "env", a: Array.prototype.slice.call(la.envT), b: Array.prototype.slice.call(cm.envT), ma: la.max, mb: cm.max, ca: A.lead, cb: A.compare };
    }
    if ((kind === "phase" || kind === "wave") && P.waves) {
        var n = P.waves.a.length, c0 = 0.1 * n + (kind === "phase" && P.onsetMs !== null && P.onsetMs !== undefined ? msToS(P.onsetMs) : 0), sp = msToS(25);
        out = { t: "wave", a: [], b: [], ca: A.lead, cb: A.compare };
        for (i = 0; i < 96; i++) { var k = Math.round(c0 + (i / 95 * 2 - 1) * sp); k = ((k % n) + n) % n; out.a.push(P.waves.a[k]); out.b.push(P.waves.b[k]); }
        return out;
    }
    if (kind === "clash" && P.clash && P.clash.hz) {
        var hz = P.clash.hz, f0 = Math.max(25, hz[1] || 25), f1 = hz[hz.length - 1], j = 0;
        out = { t: "spec", a: [], b: [], ca: A.lead, cb: A.compare, notch: P.clash.notchHz, f0: f0, f1: f1 };
        for (i = 0; i < 48; i++) {
            var f = f0 * Math.pow(f1 / f0, i / 47);
            while (j < hz.length - 1 && hz[j + 1] <= f) j++;
            out.a.push(P.clash.a[j]); out.b.push(P.clash.b[j]);
        }
        return out;
    }
    return null;
}

// ------------------------------------------------------------ numbers: never shown contradicting the state
function unitStr(kind, x, dec) {
    if (kind === "overlap") return x.toFixed(dec) + " ms";
    if (kind === "tuning") return x.toFixed(dec) + " c";
    if (kind === "phase") return x.toFixed(dec) + "\u00b0";
    if (kind === "mono") { var t = Math.abs(x).toFixed(dec); return (+t === 0 ? "" : (x >= 0 ? "+" : "\u2212")) + t + " dB S/M"; }
    if (kind === "wave") return "r " + (x >= 0 ? "+" : "\u2212") + Math.abs(x).toFixed(Math.max(2, dec));
    if (kind === "clash") return Math.round(x) + " %";
    return String(x);
}
// over: the shown number must read over the target; ok: within it. Up to 3 decimals, else say so.
function fmtIssue(kind, v, st, why) {
    if (v === null || v === undefined) return "\u2014";
    var lim = LIMIT[kind], over = st === "bad" || st === "warn" || st === "over";
    if (why) return unitStr(kind, v, 0) + " (" + why + ")";
    if (lim === undefined || st === "na") return unitStr(kind, v, 0);
    for (var dec = 0; dec <= 3; dec++) {
        var n = +((kind === "mono" ? v : Math.abs(v)).toFixed(dec));
        if (over ? n > lim : n <= lim) return unitStr(kind, v, dec);
    }
    return (over ? "just over " : "just within ") + unitStr(kind, lim, 0);
}

// ------------------------------------------------------------ device chains (a suggestion to read; Spektra can't see the devices)
// steps: { track, devs: [[device, setting]], alt: bool }; warn: lines that say what not to expect
function chainOf(it) {
    var I = it.info || {}, an = it.scope.lead, bn = it.scope.compare, k = it.kind, steps = [], warn = [], note = null, m;
    var fix = I.fix || "", short = I.short || "";
    if (k === "overlap") {
        steps.push({ track: an, devs: [["instrument", "amp Decay shorter, until Handover reads clean"]] });
        steps.push({ track: an, alt: true, devs: [["Gate", "Threshold \u2248 12 dB under the peak, Release ~10 ms, Attack fast"]] });
        steps.push({ track: an, alt: true, devs: [["Shaper", "Sync, 1 cycle/beat, full to ~15 %, then down"], ["Utility", "Gain (mapped)"]] });
        var late = /doesn't help here: it starts at (\d+) %/.exec(I.note || "");
        if (late) {
            warn.push("\u2717 Not a duck on " + bn + ": it starts at " + late[1] + " % of the beat, where Pump's curves are back to 0 dB.");
            note = (I.note || "").replace(/Ducking .*? doesn't help here: it starts at \d+ % of the beat, where Pump's curves are back to 0 dB\. ?/, "") || null;
        } else if (/Spektra Pump/.test(fix)) {
            steps.push({ track: bn, alt: true, devs: [["Spektra Pump", "Follow \u2192 " + an + ", Psy roll"]] });
            warn.push("! Pump's Sub/Low crossover turns " + bn + "'s phase: read Handover phase again with Pump in place.");
        }
        if (!late) note = I.note;
    } else if (k === "tuning") {
        m = /([\d.]+) Hz/.exec(fix);
        steps.push({ track: an, devs: [["instrument", "Pitch to " + bn + "'s note" + (m ? " (" + m[1] + " Hz)" : "")]] });
        steps.push({ track: bn, alt: true, devs: [["MIDI clip", "transpose the notes"]] });
        if (it.extra) warn.push("! Also off the song's key: tune both to the key's root.");
        note = "After retuning, read Overlap and Handover phase again: the tail's note changes both.";
    } else if (k === "phase" || k === "wave") {
        var ov = k === "phase" && board.rec["overlap|" + it.scope.pair + "|" + it.scope.band];
        if (ov && ov.entered && ov.status !== "fixed") warn.push("! Fix the Overlap on " + it.scope.text + " first: a shorter " + an + " tail can settle the phase too. Then read the phase again.");
        var flip = /\u00d8/.test(short) || /^flip/i.test(short);
        m = /Align Delay on (.+?) \+([\d.]+) ms/.exec(short) || /Align Delay on (.+?), before Spektra: \+([\d.]+) ms/.exec(fix);
        var devs = [];
        if (flip) devs.push(["Utility", "Phase \u00d8 L and \u00d8 R on"]);
        if (m && !flip) steps.push({ track: m[1], devs: [["Align Delay", "Time, " + m[2] + " ms, Link L/R on"]] });
        else if (flip) steps.push({ track: bn, devs: m ? devs.concat([["Align Delay", m[2] + " ms"]]) : devs });
        else steps.push({ track: bn, devs: [["", short || fix || "see What to fix"]] });
        if (k === "phase" && !flip && m) {
            steps.push({ track: bn, alt: true, devs: [["synth", "oscillator Phase, retrigger on"]] });
            warn.push("! Track Delay also works, but Spektra may not see it: Align Delay before Spektra can be checked here.");
        }
        if (k === "phase") warn.push("! If Spektra Pump (Sub or Low) is on " + bn + ", its crossover already turns the phase: measure with Pump in place.");
        note = I.note;
    } else if (k === "clash") {
        m = /\u2212([\d.]+) dB @ (\d+) Hz/.exec(short) || /\u2212([\d.]+) dB at (\d+) Hz/.exec(fix);
        steps.push({ track: bn, devs: [["EQ Eight", m ? "\u2212" + m[1] + " dB at " + m[2] + " Hz, Q 4.5" : (short || "a narrow cut")]] });
        if (/shorten/.test(fix)) steps.push({ track: an, alt: true, devs: [["instrument", "shorter tail (see Overlap)"]] });
        note = I.note;
    } else if (k === "mono") {
        steps.push({ track: it.scope.track, devs: [["Utility", "Bass Mono on, 120 Hz"]] });
        warn.push("! Bass Mono splits the band: if this track is in a pair, read its Handover phase again afterwards.");
    }
    if (I.latency) warn.unshift("! " + I.latency);
    if (!steps.length) steps.push({ track: an || it.scope.track, devs: [["", short || fix || "see What to fix"]] });
    return { steps: steps, warn: warn, note: note };
}
function stepText(s) {
    return s.devs.map(function (d) { return d[0] ? d[0] + " (" + d[1] + ")" : d[1]; }).join(" \u2192 ") + " \u2192 Spektra";
}
function foldedChain(it) {
    var C = chainOf(it), s = C.steps[0], alts = C.steps.length - 1;
    return { head: "\u26d3 " + s.track + ": ", body: stepText(s), more: (alts ? "  \u00b7 " + alts + (alts === 1 ? " more way" : " more ways") : "") + (C.warn.length ? "  \u00b7 " + C.warn.length + (C.warn.length === 1 ? " caution" : " cautions") : "") + "  \u25b8" };
}

// ------------------------------------------------------------ layout (pure: heights and pages)
var TILE = 66, TGAP = 6, STEP_H = 20, LN = 11;
function chainLayout(it, w, maxH) {
    font(false, 9);
    var C = chainOf(it), warnL = [], noteL = [], fixed = 14 + C.steps.length * STEP_H + 13 + 8;
    C.warn.forEach(function (s) { warnL.push(wrapLines(s, w - 10, 2)); });
    var full = C.note ? wrapLines(C.note, w - 10, 8) : [];
    var nWarn = function () { var n = 0; warnL.forEach(function (l) { n += l.length; }); return n; };
    var h = function (nNote) { return TILE + fixed + (nWarn() + nNote) * LN; };
    var nNote = full.length;
    while (nNote > 0 && h(nNote) > maxH) nNote--;
    if (h(nNote) > maxH) warnL = warnL.map(function (l) { return [clip(l.join(" "), w - 10)]; });
    noteL = nNote ? wrapLines(C.note, w - 10, nNote) : [];
    return { C: C, warnL: warnL, noteL: noteL, noteCut: nNote < full.length, h: h(nNote), cut: h(nNote) > maxH, lines: C.steps.length + nWarn() + noteL.length };
}
function issueLayout(list, area, w) {
    var pages = [[]], y = 0, tiles = {};
    list.forEach(function (it) {
        var open = it.id === issueOpenId, cl = open ? chainLayout(it, w, area.h) : null, h = open ? Math.min(cl.h, area.h) : TILE;
        if (y > 0 && y + h > area.h) { pages.push([]); y = 0; }
        pages[pages.length - 1].push(it.id);
        tiles[it.id] = { y: y, h: h, cl: cl, page: pages.length - 1 };
        y += h + TGAP;
    });
    return { pages: pages, tiles: tiles };
}

// ------------------------------------------------------------ drawing
function stColor(st) { return st === "bad" ? pal.v.bad : (st === "warn" ? pal.v.warn : (st === "ok" ? pal.v.ok : pal.v.na)); }
function trackColor(nameOrId) {
    if (!A) return pal.text;
    for (var i = 0; i < A.members.length; i++) if (A.members[i].name === nameOrId || A.members[i].id === nameOrId) return colorOf(A.members[i], i);
    return pal.text;
}
function issueBoardArea(W, H) { return { x: PAD, y: HEAD + 2, w: W - 2 * PAD, h: H - HEAD - 2 - PAD }; }
function drawIssues(r0) {
    var L = board.list(), c = board.counts();
    L.forEach(function (it) { var q = passWhy(it); if (q && it.status !== "open") { c[it.status]--; c[q.count] = (c[q.count] || 0) + 1; } });
    rgba(pal.panel); mgraphics.rectangle_rounded(r0.x, r0.y, r0.w, r0.h, 8, 8); mgraphics.fill();
    if (typeof skinFrame === "function") skinFrame(r0.x, r0.y, r0.w, r0.h);
    var x = r0.x + 9, w = r0.w - 18, ty = r0.y + 16;
    var title = "ISSUES \u00b7 " + c.open + " open \u00b7 " + c.improving + " improving \u00b7 " + c.fixed + " fixed" + (c["tail quiet"] ? " \u00b7 " + c["tail quiet"] + " tail quiet" : "") + (c["no sub left"] ? " \u00b7 " + c["no sub left"] + " no sub left" : "");
    font(true, 10.5); rgba(pal.text); text(title, x, ty);
    var tx = x + textW(title) + 12;
    // right: pager, clear fixed
    var area = { x: x, y: r0.y + 26, w: w, h: r0.y + r0.h - 6 - (r0.y + 26) };
    var Lay = issueLayout(L, area, w), np = Lay.pages.length;
    if (issuePg < 0) issuePg = issueOpenId && Lay.tiles[issueOpenId] ? Lay.tiles[issueOpenId].page : 0;
    issuePg = clamp(issuePg, 0, np - 1);
    var rx = x + w;
    font(true, 9.5);
    if (np > 1) {
        var pl = (issuePg + 1) + " / " + np, pw = textW(pl);
        var nx = rx - 18; rgba(pal.text, issuePg < np - 1 ? 0.9 : 0.25); text("\u25b6", nx + 4, ty);
        if (issuePg < np - 1) hit(nx, ty - 12, 18, 16, function () { issuePg++; });
        rgba(pal.text); text(pl, nx - 6 - pw, ty);
        var px = nx - 6 - pw - 22; rgba(pal.text, issuePg > 0 ? 0.9 : 0.25); text("\u25c0", px + 4, ty);
        if (issuePg > 0) hit(px, ty - 12, 18, 16, function () { issuePg--; });
        rx = px - 12;
    }
    if (c.fixed) {
        var cf = "CLEAR FIXED", cw = textW(cf) + 12;
        rgba(pal.accent, 0.16); mgraphics.rectangle_rounded(rx - cw, ty - 12, cw, 16, 4, 4); mgraphics.fill();
        rgba(pal.accent); text(cf, rx - cw + 6, ty);
        hit(rx - cw, ty - 12, cw, 16, issueClearFixed);
        rx -= cw + 10;
    }
    var stopped = allStopped();
    font(false, 9); rgba(stopped ? pal.v.warn : pal.label);
    var st = stopped ? "stopped: held as it is" : "kept from 2 of 4 bars \u00b7 fixed after 4 judged bars \u00b7 listening while this window is open";
    text(clip(st, rx - tx - 4), tx, ty);
    tip(tx, ty - 11, Math.max(0, rx - tx), 14, "An issue is kept once it shows in 2 of the last 4 bars, stays in its place, and counts as fixed after 4 judged bars in a row within target. Bars where it couldn't be checked (silence, Stop, another pair or band selected, a track missing) don't count either way. The board listens only while this window is open, and starts empty with each Live session.");
    if (!L.length) {
        font(false, 10); rgba(pal.label);
        textLines("Nothing kept yet. Play the song with this window open: a problem shown under What to fix that lasts 2 of 4 bars is kept here, with where and when it showed and how to fix it.", x, area.y + 16, w, 3, 14);
        issueLast = { pages: 1, page: 0, area: area, tiles: [] };
        return;
    }
    var shown = [];
    Lay.pages[issuePg].forEach(function (id) {
        var it = null; for (var i = 0; i < L.length; i++) if (L[i].id === id) it = L[i];
        var T = Lay.tiles[id], y0 = area.y + T.y;
        guard(drawIssueTile, it, { x: area.x, y: y0, w: w, h: T.h, cl: T.cl });
        shown.push({ id: id, y: y0, h: T.h, open: !!T.cl, chainLines: T.cl ? T.cl.lines : 0, cut: T.cl ? T.cl.cut : false });
    });
    issueLast = { pages: np, page: issuePg, area: { y: area.y, h: area.h }, tiles: shown };
}
// a phase issue whose within-target run passes only because the lead's tail is quiet there
// a mono issue whose track has no sub left at all (high-passed): clean, but not "within target"
function passWhy(it) {
    if (!(it.whyRun > 0)) return null;
    if (it.kind === "phase") return { chip: "TAIL QUIET", count: "tail quiet", text: quietText(it.scope.lead),
        tip: quietText(it.scope.lead) + ": the angle is still over the target, but nothing of the lead is left to cancel against. It counts towards fixed; if the tail gets louder, it can come back." };
    if (it.kind === "mono") return { chip: "NO SUB LEFT", count: "no sub left", text: "no sub left: " + it.scope.track + " has nothing below 120 Hz now",
        tip: it.scope.track + " has no sub left (nothing below 120 Hz, e.g. after a high-pass), so there is nothing to make mono. It counts towards fixed; if a sub comes back, it is measured again." };
    return null;
}
function isQuiet(it) { return !!passWhy(it); }
function drawIssueTile(it, t) {
    var x = t.x, y0 = t.y, w = t.w, worst = it.worst || {}, sev = it.status === "open" ? (worst.st || "warn") : "ok";
    rgba(pal.text, 0.04); mgraphics.rectangle_rounded(x, y0, w, t.h, 6, 6); mgraphics.fill();
    rgba(stColor(it.status === "fixed" ? "ok" : (it.status === "improving" ? "warn" : sev)), 0.9); mgraphics.rectangle_rounded(x, y0, 3, t.h, 1.5, 1.5); mgraphics.fill();
    var picW = w >= 680 ? 150 : 0, tw = w - 14 - (picW ? picW + 12 : 0), xx = x + 10;
    // row 1: kind, when, status, dismiss
    font(true, 10.5); rgba(pal.text);
    var kt = KIND_TITLE[it.kind] || it.kind; text(kt, xx, y0 + 15);
    var kx = xx + textW(kt) + 8;
    var pw = passWhy(it), quiet = !!pw, qt = pw ? pw.text : "";
    var stLab = it.status === "fixed" ? (quiet ? "\u2713 " + pw.chip : "\u2713 FIXED") + (it.fixedAt ? " bar " + it.fixedAt : "") : (it.status === "improving" ? (quiet ? pw.chip + " " : "IMPROVING ") + it.okRun + "/" + IssueBoard.FIXED_RUN : "OPEN");
    if (quiet && it.status !== "open") tip(x, y0 + 3, w, 14, pw.tip);
    var dx = x + w - 18;
    font(true, 10); rgba(pal.label); text("\u2715", dx + 3, y0 + 15);
    hit(dx, y0 + 3, 16, 16, function () { issueDismiss(it.id); });
    tip(dx, y0 + 3, 16, 16, "Dismiss: remove this issue. An open one stays away until it has been fixed once.");
    var cw = chip(dx - 4, y0 + 4, stLab, it.status === "open" ? sev : (it.status === "improving" ? "warn" : "ok"), 8.5, true);
    font(false, 9); rgba(pal.label);
    var when = (it.since !== null && it.since !== undefined ? "since bar " + it.since : "") + (it.reopened ? " \u00b7 came back bar " + it.cameBack + (it.reopened > 1 ? " (" + it.reopened + "\u00d7)" : "") : "");
    var ww = dx - 10 - cw - kx - (picW ? picW + 12 : 0);
    if (when && ww > 30) text(clip(when, ww), kx, y0 + 15);
    // row 2: pair and band, values
    font(true, 9.5); rgba(pal.accent); var sc = it.scope.text; text(clip(sc, tw * 0.45), xx, y0 + 29);
    var vx = xx + Math.min(textW(sc), tw * 0.45) + 10;
    var target = it.info && it.info.target ? it.info.target : "\u2014";
    var vals = "typical " + fmtIssue(it.kind, it.typical, it.typicalSt, null) + " \u00b7 worst " + fmtIssue(it.kind, worst.v, worst.st, null) + (worst.song ? " (bar " + worst.song + ")" : "") + " \u00b7 target " + target;
    if (it.extra) vals += " \u00b7 " + it.extra;
    font(false, 9.5); rgba(pal.text); text(clip(vals, xx + tw - vx), vx, y0 + 29);
    // row 3: the last 16 bars, then where it stands
    var sx = xx, cell = 9, gap = 2, H16 = IssueBoard.HIST, pad0 = H16 - it.hist.length;
    for (var i = 0; i < H16; i++) {
        var s = i >= pad0 ? it.hist[i - pad0] : null, cx = sx + i * (cell + gap);
        if (!s) { rgba(pal.text, 0.12); mgraphics.set_line_width(1); mgraphics.rectangle(cx + 0.5, y0 + 36.5, cell - 1, 7); mgraphics.stroke(); continue; }
        if (s.st === "na") { rgba(pal.v.na, 0.35); mgraphics.rectangle(cx, y0 + 39, cell, 2); mgraphics.fill(); continue; }
        if (s.st === "ok" && s.okWhy) { rgba(pal.v.ok, 0.8); mgraphics.set_line_width(1.2); mgraphics.rectangle(cx + 0.6, y0 + 36.6, cell - 1.2, 6.8); mgraphics.stroke(); mgraphics.set_line_width(1); continue; }
        rgba(stColor(s.st), s.st === "ok" ? 0.75 : 0.95); mgraphics.rectangle(cx, y0 + 36, cell, 8); mgraphics.fill();
    }
    tip(sx, y0 + 33, H16 * (cell + gap), 14, "The last 16 bars, oldest left: red/amber = over target, green = within" + (it.kind === "phase" ? ", hollow green = over 60\u00b0 but the lead's tail is quiet there (doesn't matter)" : (it.kind === "mono" ? ", hollow green = no sub left (nothing to make mono)" : "")) + ", thin grey = not judged (" + (it.nowNA || "silence, Stop, another pair or band") + "), outline = not heard yet.");
    var ex = sx + H16 * (cell + gap) + 8;
    font(false, 9);
    if (it.nowNA) {
        var nt = "not checked now: " + it.nowNA, canSel = /^select /.test(it.nowNA) && it.scope.pair;
        rgba(pal.v.na); text(clip(nt, xx + tw - ex), ex, y0 + 44);
        if (canSel) {
            hit(ex, y0 + 34, Math.min(textW(nt), xx + tw - ex), 13, function () { choose({ lead: it.scope.lead, compare: it.scope.compare, band: it.scope.band }); });
            tip(ex, y0 + 34, Math.min(textW(nt), xx + tw - ex), 13, "Click to select " + it.scope.pair + ", " + BAND_SHORT[it.scope.band] + ".");
        }
    } else {
        rgba(pal.label);
        text(clip("over target in " + it.seen + " of " + it.judged + " judged bars" + (it.notJudged ? " \u00b7 " + it.notJudged + " not judged" : "") +
            (it.status !== "open" && quiet ? " \u00b7 " + qt + " (" + it.okRun + (it.okRun === 1 ? " bar)" : " bars)") : (it.status === "improving" ? " \u00b7 within target " + it.okRun + " in a row" : "")) +
            (it.nowSt === "ok" && it.status !== "fixed" ? (it.nowWhy ? (quiet && it.status !== "open" ? " \u00b7 this bar too" : " \u00b7 this bar: " + (it.kind === "mono" ? "no sub left" : quietText(it.scope.lead))) : " \u00b7 this bar: within target so far") : (it.nowSt === "over" && it.status === "fixed" ? " \u00b7 this bar: over again" : "")), xx + tw - ex), ex, y0 + 44);
    }
    // row 4: the chain, folded to one line (click: open / close)
    var F = foldedChain(it), open = !!t.cl;
    font(true, 9.5); rgba(pal.text); text(F.head, xx, y0 + 59);
    var bx = xx + textW(F.head);
    font(false, 9.5); var more = open ? "  \u25be close" : F.more, mw = textW(more);
    rgba(pal.text, 0.85); text(clip(F.body, xx + tw - bx - mw), bx, y0 + 59);
    rgba(pal.accent); text(more, xx + tw - mw, y0 + 59);
    hit(xx, y0 + 49, tw, 14, function () { issueOpen(it.id); });
    tip(xx, y0 + 49, tw, 14, open ? "Fold the device chain" : "Show the whole device chain for this issue (one open at a time)");
    if (picW) guard(drawIssuePic, it, { x: x + w - picW - 10, y: y0 + 20, w: picW, h: TILE - 24 });
    if (open) drawChain(it, t.cl, { x: xx, y: y0 + TILE, w: w - 20 });
}
function drawChain(it, cl, r) {
    var y = r.y + 10;
    rgba(pal.grid); hline(r.x, r.x + r.w, r.y + 1.5);
    font(true, 8.5); rgba(pal.label); text("HOW TO FIX \u00b7 on each track, left to right \u00b7 Spektra stays last \u00b7 a suggestion: nothing is inserted", r.x, y);
    y += 4;
    cl.C.steps.forEach(function (s, n) {
        var x = r.x;
        font(false, 9); rgba(pal.label); var pre = s.alt ? "or" : "";
        text(pre, x, y + 13); x += 16;
        font(true, 9.5); rgba(trackColor(s.track)); var tn = clip(s.track, 110); text(tn, x, y + 13); x += textW(tn) + 8;
        var boxes = s.devs.concat([["Spektra", ""]]);
        boxes.forEach(function (d, k) {
            var last = k === boxes.length - 1;
            font(true, 9); var nw = d[0] ? textW(d[0]) : 0;
            font(false, 9); var sw = d[1] ? textW(d[1]) : 0, room = r.x + r.w - x - (last ? 0 : 70) - nw - 16;
            var set = d[1] ? clip(d[1], Math.max(20, Math.min(sw, room))) : "", bw = nw + (set ? textW(set) + (d[0] ? 6 : 0) : 0) + 14;
            rgba(last ? pal.accent : pal.text, last ? 0.14 : 0.08); mgraphics.rectangle_rounded(x, y + 2, bw, 16, 4, 4); mgraphics.fill();
            font(true, 9); rgba(last ? pal.accent : pal.text); if (d[0]) text(d[0], x + 7, y + 13.5);
            font(false, 9); rgba(pal.text, 0.8); if (set) text(set, x + 7 + nw + (d[0] ? 6 : 0), y + 13.5);
            if (d[1] && set !== d[1]) tip(x, y + 2, bw, 16, d[0] + ": " + d[1]);
            x += bw;
            if (!last) { rgba(pal.label); font(false, 9); text("\u2192", x + 4, y + 13.5); x += 16; }
        });
        y += STEP_H;
    });
    y += 4;
    font(false, 9);
    cl.warnL.forEach(function (ls) {
        var bad = /^\u2717/.test(ls[0]);
        rgba(bad ? pal.v.bad : pal.v.warn);
        ls.forEach(function (l) { y += LN; text(l, r.x, y); });
    });
    if (cl.noteL.length) {
        rgba(pal.label); var y1 = y;
        cl.noteL.forEach(function (l) { y += LN; text(l, r.x, y); });
        if (cl.noteCut) tip(r.x, y1, r.w, y - y1 + 3, cl.C.note);
    }
    y += LN + 2;
    font(false, 8.5); rgba(pal.label);
    text(clip("Change one thing, then wait 2 bars and read this issue again.", r.w), r.x, y);
}
// the worst bar's picture, small
function drawIssuePic(it, r) {
    var p = it.worst && it.worst.pic, i, n;
    rgba(pal.bgBot, 0.6); mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 4, 4); mgraphics.fill();
    font(false, 8); rgba(pal.label); text("worst" + (it.worst && it.worst.song ? " \u00b7 bar " + it.worst.song : ""), r.x + 4, r.y + 9);
    if (!p) { rgba(pal.v.na); text("no picture", r.x + 4, r.y + r.h - 5); return; }
    var ix = r.x + 4, iw = r.w - 8, iy = r.y + 11, ih = r.h - 13;
    var line = function (arr, yOf, col, lw) {
        n = arr.length; mgraphics.new_path();
        for (i = 0; i < n; i++) { var xx = ix + iw * i / (n - 1), yy = yOf(arr[i]); if (i) mgraphics.line_to(xx, yy); else mgraphics.move_to(xx, yy); }
        rgba(col, 0.9); mgraphics.set_line_width(lw); mgraphics.stroke(); mgraphics.set_line_width(1);
    };
    if (p.t === "env") {
        var mx = Math.max(p.ma, p.mb), yE = function (d) { return iy + ih * clamp((mx - d) / 36, 0, 1); };
        line(p.a, yE, trackColor(p.ca), 1.2); line(p.b, yE, trackColor(p.cb), 1.2);
    } else if (p.t === "wave") {
        var m = 1e-9; for (i = 0; i < p.a.length; i++) m = Math.max(m, Math.abs(p.a[i]), Math.abs(p.b[i]));
        var yW = function (v) { return iy + ih / 2 - v / m * ih / 2 * 0.9; };
        rgba(pal.grid); hline(ix, ix + iw, iy + ih / 2);
        line(p.a, yW, trackColor(p.ca), 1.2); line(p.b, yW, trackColor(p.cb), 1.2);
    } else if (p.t === "spec") {
        var hi = -200; for (i = 0; i < p.a.length; i++) hi = Math.max(hi, p.a[i], p.b[i]);
        var yS = function (d) { return iy + ih * clamp((hi - d) / 48, 0, 1); };
        line(p.a, yS, trackColor(p.ca), 1.2); line(p.b, yS, trackColor(p.cb), 1.2);
        if (p.notch) { var nx = ix + iw * Math.log(p.notch / p.f0) / Math.log(p.f1 / p.f0); rgba(pal.v.bad, 0.6); vline(nx, iy, iy + ih); }
    } else if (p.t === "cents" || p.t === "sm") {
        var lo = p.t === "cents" ? -60 : -40, top = p.t === "cents" ? 60 : 10, v = p.t === "cents" ? p.c : p.v;
        var xOf = function (q) { return ix + iw * clamp((q - lo) / (top - lo), 0, 1); }, yc = iy + ih / 2;
        rgba(pal.v.ok, 0.18);
        if (p.t === "cents") mgraphics.rectangle(xOf(-15), yc - 6, xOf(15) - xOf(-15), 12); else mgraphics.rectangle(xOf(lo), yc - 6, xOf(-20) - xOf(lo), 12);
        mgraphics.fill();
        rgba(pal.grid); hline(ix, ix + iw, yc);
        rgba(pal.v.bad); mgraphics.rectangle(xOf(v) - 1.5, yc - 8, 3, 16); mgraphics.fill();
        font(false, 8); rgba(pal.label); var lab = p.t === "cents" ? "target \u00b115 c" : "target \u2264 \u221220 dB";
        text(lab, r.x + r.w - 4 - textW(lab), r.y + 9);
    }
}
function issueInspect() { return issueLast; }
