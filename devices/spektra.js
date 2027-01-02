var SPEKTRA_VERSION = "1.6.1";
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
 * Skin: XENOTECH DOME — the spectrum as a polar radar dome. Angle = log frequency
 * (20 Hz on the left horizon → 20 kHz on the right), radius = level. A ping-pong
 * sweep beam lights up spectral peaks as blips tagged with invented-script codes;
 * the central eye dilates with the sub/kick band. Peak hold = dotted contour,
 * Freeze = dashed ghost contour. Rim labels give the Hz reference, arcs the dB rings.
 *
 * Cost/frame (big): ~45 paths: 6 sweep wedges, 1 radial-gradient fill + 3 glow strokes
 * over a 200-point polar contour, rings/spokes in 3 batched strokes, ≤8 blips, 5 gradients.
 * Inline uses 130 points. Theme: dark = green-cyan scope; light = blueprint ink on paper.
 */
AlienSkins.radar = function () {
    var K = AlienKit, vals = null, pks = null, fzs = null;
    function pal(th) {
        var P;
        if (th.dark) P = {
            top: K.mix(th.bg, [0.01, 0.06, 0.06], 0.85), bot: K.mix(th.bg, [0.0, 0.01, 0.015], 0.9),
            scope: [0.25, 1.0, 0.75], scope2: [0.10, 0.55, 1.0], beam: [0.55, 1.0, 0.85], blip: [1.0, 0.95, 0.45],
            ring: [0.35, 1.0, 0.80], ghost: [1.0, 0.55, 0.30], ink: [0.78, 1.0, 0.92], alien: [0.45, 1.0, 0.75],
            panel: [0.0, 0.04, 0.04, 0.88], edge: [0.35, 1.0, 0.80], warn: [1.0, 0.35, 0.35], meter: [0.25, 1.0, 0.75], meter2: [1.0, 0.95, 0.45], eye: [0.85, 1.0, 0.95]
        };
        else P = {
            top: K.mix(th.bg, [0.90, 0.94, 0.98], 0.8), bot: K.mix(th.bg, [0.78, 0.85, 0.93], 0.8),
            scope: [0.05, 0.30, 0.75], scope2: [0.0, 0.55, 0.65], beam: [0.10, 0.40, 0.85], blip: [0.85, 0.25, 0.10],
            ring: [0.10, 0.30, 0.70], ghost: [0.85, 0.40, 0.05], ink: [0.08, 0.14, 0.30], alien: [0.10, 0.30, 0.70],
            panel: [1, 1, 1, 0.9], edge: [0.10, 0.30, 0.75], warn: [0.85, 0.15, 0.15], meter: [0.05, 0.35, 0.80], meter2: [0.85, 0.25, 0.10], eye: [0.05, 0.15, 0.40]
        };
        P.dark = th.dark;
        return P;
    }
    function draw(g, w, h, spec, peak, freeze, meters, t, theme, ui) {
        var Lo = K.layout(w, h), r = Lo.plot, big = Lo.big, P = pal(theme), PI = Math.PI;
        K.panel(g, w, h, P.top, P.bot);
        var NP = big ? 200 : 130, i, k;
        var cx = r.x + r.w / 2, base = r.y + r.h - (big ? 8 : 4);
        var R = Math.min(r.w / 2 - (big ? 44 : 26), base - r.y - (big ? 22 : 12)), R0 = R * 0.17;
        function th(u) { return PI + PI * u; }
        function rad(n) { return R0 + (R - R0) * n; }
        // ambient glow
        var gg = g.pattern_create_radial(cx, base, R0, cx, base, R * 1.1);
        gg.add_color_stop_rgba(0, P.scope[0], P.scope[1], P.scope[2], P.dark ? 0.10 : 0.08);
        gg.add_color_stop_rgba(1, P.scope[0], P.scope[1], P.scope[2], 0);
        g.set_source(gg); g.move_to(cx + R * 1.1, base); g.arc_negative(cx, base, R * 1.1, 0, -PI); g.close_path(); g.fill();
        // dB rings
        g.set_line_width(1);
        K.rgba(g, P.ring, P.dark ? 0.10 : 0.16);
        for (var db = 0; db >= spec.floor; db -= 20) { var rr = rad(K.norm(db, spec)); g.move_to(cx - rr, base); g.arc(cx, base, rr, PI, 2 * PI); }
        g.stroke();
        // spokes + rim ticks
        var GF = [20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000];
        K.rgba(g, P.ring, 0.35);
        for (i = 0; i < GF.length; i++) {
            var a = th(K.f2u(GF[i])), major = GF[i] === 100 || GF[i] === 1000 || GF[i] === 10000, tl = major ? 7 : 3.5;
            g.move_to(cx + Math.cos(a) * R, base + Math.sin(a) * R); g.line_to(cx + Math.cos(a) * (R + tl), base + Math.sin(a) * (R + tl));
        }
        g.stroke();
        K.rgba(g, P.ring, P.dark ? 0.12 : 0.18); g.set_dash([2, 4]);
        [100, 1000, 10000].forEach(function (f) { var a2 = th(K.f2u(f)); g.move_to(cx + Math.cos(a2) * R0, base + Math.sin(a2) * R0); g.line_to(cx + Math.cos(a2) * R, base + Math.sin(a2) * R); });
        g.stroke(); g.set_dash([]);
        // dome rim + horizon
        K.rgba(g, P.ring, 0.55); g.set_line_width(big ? 1.5 : 1);
        g.move_to(cx - R, base); g.arc(cx, base, R, PI, 2 * PI); g.stroke();
        K.rgba(g, P.ring, 0.3); g.set_line_width(1);
        g.move_to(cx - R - 6, Math.round(base) + 0.5); g.line_to(cx + R + 6, Math.round(base) + 0.5); g.stroke();
        // rim labels
        var lf = big ? [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000] : [20, 100, 1000, 10000, 20000];
        g.select_font_face(K.FONT); g.set_font_size(big ? 10 : 7.5);
        K.rgba(g, P.ink, 0.6);
        for (i = 0; i < lf.length; i++) {
            var la = th(K.f2u(lf[i])), ls = K.shortHz(lf[i]), lw = K.textW(g, ls), lr = R + (big ? 16 : 11);
            var ca = Math.cos(la), sa = Math.sin(la);
            K.text(g, ls, cx + ca * lr - lw / 2 + ca * lw * 0.5, base + sa * lr + (sa > -0.25 ? -2 : 3));
        }
        // dB labels along the left horizon
        K.rgba(g, P.ink, 0.35); g.set_font_size(big ? 9 : 6.5);
        for (db = 0; db > spec.floor + 4; db -= (big ? 20 : 40)) { var dr = rad(K.norm(db, spec)); K.text(g, String(db), cx - dr + 2, base - 2); }
        // sweep beam (ping-pong), 6 trailing wedges
        var ph = t * 0.9, u = 0.5 - 0.5 * Math.cos(ph), dir = Math.sin(ph) >= 0 ? 1 : -1, phi = th(u);
        for (k = 0; k < 6; k++) {
            var a0 = K.clamp(phi - dir * k * 0.05, PI, 2 * PI), a1 = K.clamp(phi - dir * (k + 1) * 0.05, PI, 2 * PI);
            if (Math.abs(a1 - a0) < 1e-4) continue;
            K.rgba(g, P.beam, (P.dark ? 0.14 : 0.10) * (1 - k / 6));
            g.move_to(cx, base); g.arc(cx, base, R, Math.min(a0, a1), Math.max(a0, a1)); g.close_path(); g.fill();
        }
        K.rgba(g, P.beam, 0.85); g.set_line_width(big ? 1.6 : 1.1);
        g.move_to(cx + Math.cos(phi) * R0, base + Math.sin(phi) * R0); g.line_to(cx + Math.cos(phi) * R, base + Math.sin(phi) * R); g.stroke();
        var lowN = 0;
        if (spec.ok) {
            vals = K.bands(spec.db, NP, vals);
            lowN = K.norm(K.sampleDb(spec.db, 55), spec);
            var poly = function (arr) {
                for (var j = 0; j < NP; j++) {
                    var aa = th((j + 0.5) / NP), rr2 = rad(K.norm(arr[j], spec));
                    if (j === 0) g.move_to(cx + Math.cos(aa) * rr2, base + Math.sin(aa) * rr2); else g.line_to(cx + Math.cos(aa) * rr2, base + Math.sin(aa) * rr2);
                }
            };
            // contour fill between the eye and the spectrum
            var fg = g.pattern_create_radial(cx, base, R0, cx, base, R);
            fg.add_color_stop_rgba(0, P.scope2[0], P.scope2[1], P.scope2[2], 0.05);
            fg.add_color_stop_rgba(1, P.scope[0], P.scope[1], P.scope[2], P.dark ? 0.42 : 0.30);
            g.move_to(cx - R0, base); poly(vals); g.line_to(cx + R0, base); g.arc_negative(cx, base, R0, 0, -PI); g.close_path();
            g.set_source(fg); g.fill();
            K.glow(g, function () { poly(vals); }, P.scope, big ? [7, 3.5, 1.5] : [5, 2.5, 1.1], P.dark ? [0.08, 0.22, 1] : [0.06, 0.18, 0.95]);
            if (peak) {
                pks = K.bands(peak, NP, pks);
                K.rgba(g, P.ink, 0.55); g.set_line_width(1); g.set_dash([1, 3]); poly(pks); g.stroke(); g.set_dash([]);
            }
            if (freeze) {
                fzs = K.bands(freeze, NP, fzs);
                K.rgba(g, P.ghost, 0.9); g.set_line_width(big ? 1.6 : 1.2); g.set_dash([4, 3]); poly(fzs); g.stroke(); g.set_dash([]);
            }
            // blips: strongest local maxima, lit by the passing sweep
            var bl = [];
            for (i = 6; i < NP - 6; i++) {
                var v = vals[i], isMax = K.norm(v, spec) > 0.25;
                for (var nb = 1; nb <= 6 && isMax; nb++) if (vals[i - nb] >= v || vals[i + nb] > v) isMax = false;   // ties: leftmost wins
                if (isMax && (v - Math.min(vals[i - 6], vals[i + 6])) > 0.8) bl.push(i);
            }
            bl.sort(function (p, q) { return vals[q] - vals[p]; });
            bl = bl.slice(0, big ? 8 : 5);
            g.set_line_width(1);
            for (k = 0; k < bl.length; k++) {
                var j = bl[k], ba = th((j + 0.5) / NP), br = rad(K.norm(vals[j], spec));
                var bx = cx + Math.cos(ba) * br, by = base + Math.sin(ba) * br;
                var lum = 0.3 + 0.7 * Math.exp(-Math.abs(ba - phi) * 5);
                var bs = (2.5 + 4 * lum) * (big ? 1.4 : 1);
                K.rgba(g, P.blip, 0.25 * lum); g.move_to(bx + bs * 1.8, by); g.arc(bx, by, bs * 1.8, 0, K.TAU); g.fill();
                K.rgba(g, P.blip, 0.4 + 0.6 * lum);
                g.move_to(bx + bs, by); g.arc(bx, by, bs, 0, K.TAU);
                g.move_to(bx - bs - 3, by); g.line_to(bx - bs + 1, by); g.move_to(bx + bs - 1, by); g.line_to(bx + bs + 3, by);
                g.stroke();
                var code = String(Math.round(K.bandFreq(j, NP)));
                g.set_line_width(big ? 1.1 : 0.8);
                var cs = big ? 7 : 5;
                K.alienText(g, code, bx + bs + 4, by - 3, cs); g.stroke();
                if (big && k < 4) { g.select_font_face(K.FONT); g.set_font_size(9); K.text(g, K.fmtHz(K.bandFreq(j, NP)), bx + bs + 4, by + 9); }
                g.set_line_width(1);
            }
            // cryptic corner readout: dominant band
            var dom = 0; for (i = 1; i < NP && K.bandFreq(i, NP) < 10000; i++) if (vals[i] > vals[dom]) dom = i;   // musical range: slope lifts the top band
            var df = K.bandFreq(dom, NP);
            K.rgba(g, P.alien, 0.85); g.set_line_width(big ? 1.2 : 0.9);
            K.alienText(g, "dom " + Math.round(df), r.x + 6, r.y + (big ? 16 : 10), big ? 9 : 6); g.stroke();
            g.select_font_face(K.FONT); g.set_font_size(big ? 10 : 7);
            K.rgba(g, P.ink, 0.6); K.text(g, "DOM " + K.fmtHz(df), r.x + 6, r.y + (big ? 30 : 19));
        }
        // eye: pupil dilates with the kick/sub band
        var eg = g.pattern_create_radial(cx, base, 0, cx, base, R0);
        eg.add_color_stop_rgba(0, P.eye[0], P.eye[1], P.eye[2], 0.9);
        eg.add_color_stop_rgba(1, P.scope[0], P.scope[1], P.scope[2], 0.15);
        g.set_source(eg); g.move_to(cx + R0, base); g.arc_negative(cx, base, R0, 0, -PI); g.close_path(); g.fill();
        var pr = R0 * (0.25 + 0.6 * lowN);
        K.rgba(g, P.dark ? [0, 0, 0] : [1, 1, 1], 0.85);
        g.move_to(cx - pr * 0.35, base); g.curve_to(cx - pr * 0.35, base - pr * 0.9, cx + pr * 0.35, base - pr * 0.9, cx + pr * 0.35, base); g.close_path(); g.fill();
        K.rgba(g, P.ring, 0.7); g.set_line_width(1); g.move_to(cx + R0, base); g.arc_negative(cx, base, R0, 0, -PI); g.stroke();
        // hover: angle → frequency
        if (spec.ok && K.inPlot(ui.hover, r)) {
            var dx = ui.hover.x - cx, dy = ui.hover.y - base, dist = Math.sqrt(dx * dx + dy * dy);
            if (dy < 0 && dist > R0 * 0.6 && dist < R + 18) {
                var ha = Math.atan2(dy, dx) + 2 * PI, hu = (ha - PI) / PI, f = K.u2f(hu), dbh = K.sampleDb(spec.db, f);
                var hr = rad(K.norm(dbh, spec)), mx = cx + Math.cos(ha) * hr, my = base + Math.sin(ha) * hr;
                K.rgba(g, P.ink, 0.4); g.set_line_width(1);
                g.move_to(cx + Math.cos(ha) * R0, base + Math.sin(ha) * R0); g.line_to(cx + Math.cos(ha) * R, base + Math.sin(ha) * R); g.stroke();
                K.rgba(g, P.edge, 1); g.move_to(mx + 3, my); g.arc(mx, my, 3, 0, K.TAU); g.fill();
                K.readout(g, mx, my, f, dbh, P, big, r, t);
            }
        }
        K.badges(g, r, ui, P, big);
        if (big) K.header(g, Lo, P, self, ui.info);
        K.meters(g, Lo.meter, meters, P, big);
    }
    var self = { id: "radar", label: "Xenotech Dome", alien: "xenotech dome",
        blurb: "Polar radar dome: angle = frequency, radius = level; a sweep beam lights peak blips tagged in alien code.",
        cost: "big ≈ 45 paths, 200-pt polar contour (fill + 3 glow), 6 wedges, 5 gradients", draw: draw };
    return self;
};

/*
 * Skin: XENO TERRAIN — the spectrum history as an alien landscape flowing toward you.
 * Every ~70 ms the current spectrum becomes a new ridge at the front; older ridges
 * recede in perspective to the horizon under a two-moon sky. The live front ridge
 * glows; the big moon's halo pulses with the sub band. Peak hold = dotted ridge,
 * Freeze = dashed ghost ridge. Hz reference = converging ground lines + front labels.
 *
 * Cost/frame (big): 28 ridges × (occluding fill + gradient stroke) = 56 paths × 96 pts
 * (~5.4k segments) + sky/moons/stars ≈ 75 paths, 32 gradients. Inline: 16 ridges × 64 pts.
 * Painter's algorithm (back→front fills) does the hidden-line removal; no clipping needed.
 * Theme: dark = violet night; light = pale ochre day with ink ridges.
 */
AlienSkins.terrain = function () {
    var K = AlienKit, hist = null, head = 0, count = 0, lastPush = -1, cols = 0, depth = 0;
    var cur = null, pks = null, fzs = null, PUSH = 0.07;
    function pal(th) {
        var P;
        if (th.dark) P = {
            skyTop: K.mix(th.bg, [0.03, 0.0, 0.08], 0.9), skyHor: [0.45, 0.10, 0.40], ground: [0.02, 0.0, 0.05], fog: [0.20, 0.05, 0.25],
            ridgeLo: [0.35, 0.20, 0.90], ridgeHi: [1.0, 0.45, 0.65], front: [1.0, 0.85, 0.55], moon: [1.0, 0.80, 0.60], moon2: [0.55, 0.95, 1.0],
            star: [1, 1, 1], grid: [0.75, 0.35, 1.0], ghost: [0.40, 1.0, 0.85], ink: [0.95, 0.88, 0.98], alien: [1.0, 0.65, 0.80],
            panel: [0.04, 0.0, 0.08, 0.88], edge: [1.0, 0.55, 0.70], warn: [1.0, 0.33, 0.30], meter: [0.55, 0.40, 1.0], meter2: [1.0, 0.55, 0.65]
        };
        else P = {
            skyTop: K.mix(th.bg, [0.98, 0.93, 0.80], 0.8), skyHor: [1.0, 0.80, 0.62], ground: [0.94, 0.86, 0.72], fog: [0.98, 0.88, 0.72],
            ridgeLo: [0.55, 0.40, 0.30], ridgeHi: [0.55, 0.10, 0.30], front: [0.25, 0.05, 0.20], moon: [1.0, 0.60, 0.35], moon2: [0.35, 0.60, 0.75],
            star: [1, 1, 1], grid: [0.55, 0.35, 0.25], ghost: [0.0, 0.45, 0.50], ink: [0.20, 0.10, 0.10], alien: [0.55, 0.15, 0.35],
            panel: [1, 0.97, 0.92, 0.9], edge: [0.55, 0.10, 0.30], warn: [0.85, 0.15, 0.15], meter: [0.40, 0.25, 0.60], meter2: [0.70, 0.20, 0.35]
        };
        P.dark = th.dark;
        return P;
    }
    function draw(g, w, h, spec, peak, freeze, meters, t, theme, ui) {
        var Lo = K.layout(w, h), r = Lo.plot, big = Lo.big, P = pal(theme), i, k;
        var C = big ? 96 : 64, M = big ? 28 : 16;
        if (C !== cols || M !== depth || !hist) {
            cols = C; depth = M; hist = []; for (k = 0; k < M; k++) hist.push(new Float32Array(C)); head = 0; count = 0; lastPush = -1;
        }
        var hy = r.y + r.h * (big ? 0.30 : 0.27), fy = r.y + r.h - (big ? 22 : 12), cx = r.x + r.w / 2;
        var Hmax = (fy - r.y) * 0.62;
        // sky
        var sg = g.pattern_create_linear(0, r.y, 0, hy);
        sg.add_color_stop_rgba(0, P.skyTop[0], P.skyTop[1], P.skyTop[2], 1);
        sg.add_color_stop_rgba(1, P.skyHor[0], P.skyHor[1], P.skyHor[2], 1);
        g.set_source(sg); g.rectangle_rounded(0, 0, w, h, 6, 6); g.fill();
        // stars
        if (P.dark) {
            K.rgba(g, P.star, 0.7);
            for (k = 0; k < (big ? 70 : 30); k++) {
                if (K.hash(k, Math.floor(t * 3 + k), 9) < 0.15) continue;
                var sx = r.x + K.hash(k, 1, 9) * r.w, sy = r.y + K.hash(k, 2, 9) * (hy - r.y) * 0.95, ss = K.hash(k, 3, 9) < 0.15 ? 1.5 : 0.8;
                g.rectangle(sx, sy, ss, ss);
            }
            g.fill();
        }
        // moons
        var lowN = spec.ok ? K.norm(K.sampleDb(spec.db, 55), spec) : 0;
        var mx = r.x + r.w * 0.76, my = hy - (hy - r.y) * 0.38, mr = (hy - r.y) * 0.30;
        var mg = g.pattern_create_radial(mx - mr * 0.3, my - mr * 0.3, mr * 0.1, mx, my, mr);
        mg.add_color_stop_rgba(0, 1, 1, 1, 0.95); mg.add_color_stop_rgba(1, P.moon[0], P.moon[1], P.moon[2], 0.9);
        g.set_source(mg); g.move_to(mx + mr, my); g.arc(mx, my, mr, 0, K.TAU); g.fill();
        var halo = mr * (1.25 + 0.5 * lowN);
        K.rgba(g, P.moon, 0.10 + 0.25 * lowN); g.set_line_width(big ? 3 : 2); g.move_to(mx + halo, my); g.arc(mx, my, halo, 0, K.TAU); g.stroke();
        K.rgba(g, P.moon, 0.06 + 0.12 * lowN); g.set_line_width(1); g.move_to(mx + halo * 1.35, my); g.arc(mx, my, halo * 1.35, 0, K.TAU); g.stroke();
        var m2x = r.x + r.w * 0.22 + 10 * Math.sin(t * 0.05), m2y = r.y + (hy - r.y) * 0.32, m2r = mr * 0.32;
        K.rgba(g, P.moon2, 0.85); g.move_to(m2x + m2r, m2y); g.arc(m2x, m2y, m2r, 0, K.TAU); g.fill();
        K.rgba(g, P.skyTop, 0.9); g.move_to(m2x + m2r * 1.3, m2y - m2r * 0.2); g.arc(m2x + m2r * 0.45, m2y - m2r * 0.2, m2r * 0.85, 0, K.TAU); g.fill();
        // ground
        var gg = g.pattern_create_linear(0, hy, 0, r.y + r.h);
        gg.add_color_stop_rgba(0, P.fog[0], P.fog[1], P.fog[2], 1);
        gg.add_color_stop_rgba(1, P.ground[0], P.ground[1], P.ground[2], 1);
        g.set_source(gg); g.rectangle(r.x, hy, r.w, r.y + r.h - hy); g.fill();
        // projection helpers: age a (0 = front) → q (1 front … 0 horizon)
        var pM = 1 / (1 + 3.2);
        function q(a) { var p = 1 / (1 + 3.2 * a / M); return (p - pM) / (1 - pM); }
        function X(u, qq) { return cx + (u - 0.5) * r.w * (0.30 + 0.70 * qq); }
        function Y(qq) { return hy + (fy - hy) * qq; }
        // converging frequency guides (100 / 1k / 10k) + horizontal ground lines
        K.rgba(g, P.grid, P.dark ? 0.22 : 0.3); g.set_line_width(1);
        [100, 1000, 10000].forEach(function (f) { var u = K.f2u(f); g.move_to(X(u, 1), fy); g.line_to(X(u, 0), hy); });
        g.stroke();
        // push history
        if (spec.ok) {
            cur = K.bands(spec.db, C, cur);
            if (lastPush < 0 || t - lastPush >= PUSH || t < lastPush) {
                var row = hist[head];
                for (i = 0; i < C; i++) row[i] = K.norm(cur[i], spec);
                head = (head + 1) % M; count = Math.min(M, count + 1); lastPush = t;
            }
        }
        var frac = K.clamp((t - lastPush) / PUSH, 0, 1);
        function ridge(vals, a, isNorm) {
            var qq = q(a), yb = Y(qq), amp = Hmax * (0.25 + 0.75 * qq);
            for (var j = 0; j < C; j++) {
                var v = isNorm ? vals[j] : K.norm(vals[j], spec);
                v = Math.pow(v, 1.25);
                if (isNorm) v *= Math.min(1, (j + 0.5) / 4, (C - j - 0.5) / 4);   // taper history edges (no side walls)
                var x = X((j + 0.5) / C, qq), y = yb - v * amp;
                if (j === 0) g.move_to(X(0, qq), yb), g.line_to(x, y); else g.line_to(x, y);
            }
            g.line_to(X(1, qq), yb);
            return yb;
        }
        // back → front
        for (k = count - 1; k >= 0; k--) {
            var a = k + frac + 0.35;
            if (a > M) continue;
            var hrow = hist[(head - 1 - k + M * 2) % M], qq = q(a);
            var yb = ridge(hrow, a, true);
            g.line_to(X(1, qq), yb + 2); g.line_to(X(0, qq), yb + 2); g.close_path();
            var fogc = K.mix(P.ground, P.fog, 1 - qq);
            K.rgba(g, fogc, 1); g.fill();
            ridge(hrow, a, true);
            var rg = g.pattern_create_linear(0, yb, 0, yb - Hmax * (0.25 + 0.75 * qq));
            var lo = K.mix(P.fog, P.ridgeLo, 0.3 + 0.7 * qq), hi = K.mix(P.fog, P.ridgeHi, 0.3 + 0.7 * qq);
            rg.add_color_stop_rgba(0, lo[0], lo[1], lo[2], 0.35 + 0.6 * qq);
            rg.add_color_stop_rgba(1, hi[0], hi[1], hi[2], 0.5 + 0.5 * qq);
            g.set_source(rg); g.set_line_width(0.8 + 0.9 * qq * (big ? 1.3 : 1)); g.stroke();
        }
        // live front ridge
        if (spec.ok) {
            var yb0 = ridge(cur, 0, false);
            g.line_to(X(1, 1), r.y + r.h); g.line_to(X(0, 1), r.y + r.h); g.close_path();
            K.rgba(g, P.ground, 1); g.fill();
            K.glow(g, function () { ridge(cur, 0, false); }, P.front, big ? [7, 3.5, 1.6] : [5, 2.5, 1.2], P.dark ? [0.08, 0.22, 1] : [0.06, 0.15, 0.9]);
            if (peak) { pks = K.bands(peak, C, pks); K.rgba(g, P.ink, 0.55); g.set_line_width(1); g.set_dash([1, 3]); ridge(pks, 0, false); g.stroke(); g.set_dash([]); }
            if (freeze) { fzs = K.bands(freeze, C, fzs); K.rgba(g, P.ghost, 0.95); g.set_line_width(big ? 1.6 : 1.2); g.set_dash([4, 3]); ridge(fzs, 0, false); g.stroke(); g.set_dash([]); }
        }
        // front labels
        var lf = big ? [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000] : [50, 100, 200, 500, 1000, 2000, 5000, 10000];
        g.select_font_face(K.FONT); g.set_font_size(big ? 10 : 7.5);
        K.rgba(g, P.ink, 0.65);
        for (i = 0; i < lf.length; i++) {
            var lx = X(K.f2u(lf[i]), 1), ls = K.shortHz(lf[i]), lw = K.textW(g, ls);
            K.text(g, ls, K.clamp(lx - lw / 2, r.x + 2, r.x + r.w - lw - 2), r.y + r.h - (big ? 4 : 1.5));
        }
        // cryptic horizon inscription (time code in invented script)
        K.rgba(g, P.alien, 0.7); g.set_line_width(big ? 1.1 : 0.8);
        K.alienText(g, "sector " + Math.floor(t * 4) % 1000, r.x + 6, r.y + (big ? 16 : 10), big ? 9 : 6); g.stroke();
        // hover on the front ridge
        if (spec.ok && K.inPlot(ui.hover, r)) {
            var u = (ui.hover.x - cx) / r.w + 0.5;
            if (u >= 0 && u <= 1) {
                var f = K.u2f(u), dbh = K.sampleDb(spec.db, f), v = Math.pow(K.norm(dbh, spec), 1.25);
                var hx = ui.hover.x, hyy = fy - v * Hmax;
                K.rgba(g, P.ink, 0.35); g.set_line_width(1); g.move_to(Math.round(hx) + 0.5, hyy); g.line_to(Math.round(hx) + 0.5, fy); g.stroke();
                K.rgba(g, P.edge, 1); g.move_to(hx + 3, hyy); g.arc(hx, hyy, 3, 0, K.TAU); g.fill();
                K.readout(g, hx, hyy, f, dbh, P, big, r, t);
            }
        }
        K.badges(g, r, ui, P, big);
        if (big) {
            K.rgba(g, P.skyTop, 1); g.rectangle_rounded(0, 0, w, r.y, 6, 6); g.fill();
            K.header(g, Lo, P, self, ui.info);
        }
        K.rgba(g, P.dark ? K.mix(P.ground, P.skyTop, 0.5) : P.fog, 1); g.rectangle(Lo.meter.x - 2, Lo.meter.y, Lo.meter.w + 1, Lo.meter.h); g.fill();
        K.meters(g, Lo.meter, meters, P, big);
    }
    var self = { id: "terrain", label: "Xeno Terrain", alien: "xeno terrain",
        blurb: "Spectrum history as an alien landscape rolling toward you under two moons; the front ridge is live.",
        cost: "big ≈ 75 paths: 28 ridges × (fill + gradient stroke) × 96 pts ≈ 5.4k segments", draw: draw };
    return self;
};

/*
 * Skin: DEEP SPACE SIGNAL — an intercepted transmission on a phosphor CRT. The
 * spectrum is a vector beam with long-persistence afterimages (last 6 traces), a
 * raster of beam lines below it, rolling refresh bar, occasional horizontal tear,
 * static snow and scanlines. A stereo vectorscope "sigil" and invented-script
 * telemetry decode the signal; hover decodes to Latin Hz/dB/note.
 * Peak hold = dim phosphor dots, Freeze = amber dashed trace.
 *
 * Cost/frame (big): ~40 paths: 6 persistence strokes + 3 glow strokes (240 pts),
 * 1 raster stroke (120 vertical lines), scanlines as ONE fill of ~160 rects, snow as
 * one fill, vignette + roll bar gradients (3). Inline: 150 pts, 56 scanlines.
 * Theme: the tube is always dark (it's a CRT); bezel, labels and meters follow Live's theme.
 * v8ui optimisation: scanlines + vignette can be cached in an image surface (MGraphics)
 * and blitted with image_surface_draw, removing ~160 rects/frame.
 */
AlienSkins.crt = function () {
    var K = AlienKit, trails = [], tHead = 0, lastTrail = -1, NPc = 0, cur = null, pks = null, fzs = null;
    var NT = 6;
    function pal(th) {
        var P = {
            tube: [0.01, 0.035, 0.02], tube2: [0.0, 0.01, 0.005], ph: [0.35, 1.0, 0.50], phHot: [0.85, 1.0, 0.85],
            ghost: [1.0, 0.70, 0.25], alien: [0.45, 1.0, 0.55], scan: [0, 0, 0],
            warn: [1.0, 0.33, 0.30], meter: [0.35, 1.0, 0.5], meter2: [0.85, 1.0, 0.45]
        };
        P.bezelTop = K.mix(th.bg, th.dark ? [0.18, 0.19, 0.17] : [0.92, 0.92, 0.88], 0.5);
        P.bezelBot = K.mix(th.bg, th.dark ? [0.05, 0.05, 0.05] : [0.75, 0.75, 0.72], 0.5);
        P.dark = th.dark;
        // UI outside the tube follows Live; inside readouts use phosphor colours
        P.ink = [0.80, 1.0, 0.82]; P.panel = [0.0, 0.06, 0.02, 0.92]; P.edge = P.ph;
        P.uiInk = th.ink;
        return P;
    }
    function draw(g, w, h, spec, peak, freeze, meters, t, theme, ui) {
        var Lo = K.layout(w, h), r0 = Lo.plot, big = Lo.big, P = pal(theme), i, k;
        var NP = big ? 240 : 150;
        K.panel(g, w, h, P.bezelTop, P.bezelBot);
        var ins = big ? 4 : 2, r = { x: r0.x + ins, y: r0.y + ins, w: r0.w - ins * 2, h: r0.h - ins * 2 };
        var rad = big ? 16 : 9;
        // tube
        var tg = g.pattern_create_radial(r.x + r.w / 2, r.y + r.h / 2, 0, r.x + r.w / 2, r.y + r.h / 2, r.w * 0.6);
        tg.add_color_stop_rgba(0, P.tube[0] + 0.02, P.tube[1] + 0.05, P.tube[2] + 0.03, 1);
        tg.add_color_stop_rgba(1, P.tube2[0], P.tube2[1], P.tube2[2], 1);
        g.set_source(tg); g.rectangle_rounded(r.x, r.y, r.w, r.h, rad, rad); g.fill();
        var pr = { x: r.x + (big ? 34 : 20), y: r.y + (big ? 10 : 6), w: r.w - (big ? 44 : 26), h: r.h - (big ? 30 : 17) };
        function Xf(f) { return K.fx(f, pr); }
        function Yd(db) { return pr.y + pr.h * (1 - K.norm(db, spec)); }
        // graticule (dotted)
        K.rgba(g, P.ph, 0.16); g.set_line_width(1); g.set_dash([1, 3]);
        [100, 1000, 10000].forEach(function (f) { var x = Math.round(Xf(f)) + 0.5; g.move_to(x, pr.y); g.line_to(x, pr.y + pr.h); });
        for (var db = 0; db >= spec.floor; db -= 20) { var y = Math.round(Yd(db)) + 0.5; g.move_to(pr.x, y); g.line_to(pr.x + pr.w, y); }
        g.stroke(); g.set_dash([]);
        K.rgba(g, P.ph, 0.3);
        [20, 30, 40, 50, 60, 70, 80, 90, 200, 300, 400, 500, 600, 700, 800, 900, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 20000].forEach(function (f) {
            var x = Math.round(Xf(f)) + 0.5; g.move_to(x, pr.y + pr.h); g.line_to(x, pr.y + pr.h - 3);
        });
        g.stroke();
        g.select_font_face(K.FONT); g.set_font_size(big ? 10 : 7);
        K.rgba(g, P.ph, 0.55);
        var lf = big ? [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000] : [50, 100, 200, 500, 1000, 2000, 5000, 10000];
        for (i = 0; i < lf.length; i++) { var ls = K.shortHz(lf[i]), lw = K.textW(g, ls); K.text(g, ls, K.clamp(Xf(lf[i]) - lw / 2, pr.x, pr.x + pr.w - lw), pr.y + pr.h + (big ? 14 : 9)); }
        for (db = 0; db > spec.floor + 4; db -= (big ? 20 : 40)) { var ds = String(db); K.text(g, ds, pr.x - K.textW(g, ds) - 4, Yd(db) + 3); }
        if (spec.ok) {
            cur = K.bands(spec.db, NP, cur);
            if (NPc !== NP) { trails = []; for (k = 0; k < NT; k++) trails.push(null); NPc = NP; tHead = 0; }
            if (lastTrail < 0 || t - lastTrail > 0.06 || t < lastTrail) {
                var tr = trails[tHead] || new Float32Array(NP);
                for (i = 0; i < NP; i++) tr[i] = cur[i];
                trails[tHead] = tr; tHead = (tHead + 1) % NT; lastTrail = t;
            }
            // horizontal tear: an occasional band of the trace is displaced sideways
            var tearOn = K.hash(Math.floor(t * 5), 4, 4) > 0.82;
            var tearY0 = pr.y + K.hash(Math.floor(t * 5), 5, 4) * pr.h * 0.8, tearY1 = tearY0 + pr.h * 0.12;
            var tearDx = (K.hash(Math.floor(t * 5), 6, 4) - 0.5) * (big ? 30 : 16);
            var trace = function (arr) {
                for (var j = 0; j < NP; j++) {
                    var x = pr.x + pr.w * (j + 0.5) / NP, y = K.clamp(Yd(arr[j]), pr.y - 2, pr.y + pr.h);
                    if (tearOn && y > tearY0 && y < tearY1) x += tearDx;
                    if (j === 0) g.move_to(x, y); else g.line_to(x, y);
                }
            };
            // persistence (oldest → newest)
            g.set_line_width(1);
            for (k = 1; k <= NT; k++) {
                var tt = trails[(tHead + k - 1) % NT];
                if (!tt) continue;
                trace(tt); K.rgba(g, P.ph, 0.035 * k); g.stroke();
            }
            // raster beam lines below the trace
            K.rgba(g, P.ph, 0.07); g.set_line_width(big ? 1.5 : 1);
            for (i = 0; i < NP; i += 2) { var rx = pr.x + pr.w * (i + 0.5) / NP; g.move_to(rx, K.clamp(Yd(cur[i]), pr.y, pr.y + pr.h)); g.line_to(rx, pr.y + pr.h); }
            g.stroke();
            if (freeze) { fzs = K.bands(freeze, NP, fzs); K.rgba(g, P.ghost, 0.85); g.set_line_width(big ? 1.5 : 1.1); g.set_dash([4, 3]); trace(fzs); g.stroke(); g.set_dash([]); }
            K.glow(g, function () { trace(cur); }, P.ph, big ? [8, 4, 1.8] : [5, 2.6, 1.2], [0.07, 0.22, 1]);
            trace(cur); K.rgba(g, P.phHot, 0.7); g.set_line_width(0.6); g.stroke();
            // beam intensity dots
            K.rgba(g, P.phHot, 0.85);
            for (i = 0; i < NP; i += 5) { var bx = pr.x + pr.w * (i + 0.5) / NP, by = K.clamp(Yd(cur[i]), pr.y, pr.y + pr.h); g.rectangle(bx - 0.75, by - 0.75, 1.5, 1.5); }
            g.fill();
            if (peak) {
                pks = K.bands(peak, NP, pks); K.rgba(g, P.ph, 0.45);
                for (i = 0; i < NP; i += 2) { var px = pr.x + pr.w * (i + 0.5) / NP, py = Yd(pks[i]); if (py > pr.y - 2 && py < pr.y + pr.h) g.rectangle(px - 0.6, py - 0.6, 1.2, 1.2); }
                g.fill();
            }
            // telemetry in invented script (+ dim Latin underneath)
            var dom = 0; for (i = 1; i < NP && K.bandFreq(i, NP) < 10000; i++) if (cur[i] > cur[dom]) dom = i;   // musical range: slope lifts the top band
            var df = K.bandFreq(dom, NP), cen = 0, sum = 0;
            for (i = 0; i < NP; i++) { var e = Math.pow(10, cur[i] / 20); cen += e * Math.log(K.bandFreq(i, NP)); sum += e; }
            var cf = Math.exp(cen / Math.max(sum, 1e-9));
            var ax = pr.x + 6, ay = pr.y + (big ? 16 : 10), asz = big ? 9 : 6;
            K.rgba(g, P.alien, 0.8); g.set_line_width(big ? 1.2 : 0.9);
            K.alienText(g, "src " + Math.round(df), ax, ay, asz);
            if (big) { K.alienText(g, "cen " + Math.round(cf), ax, ay + 26, asz); K.alienText(g, "t " + Math.floor(t * 10) % 10000, ax, ay + 52, asz); }
            g.stroke();
            g.select_font_face(K.FONT); g.set_font_size(big ? 9.5 : 6.5);
            K.rgba(g, P.ph, 0.5);
            K.text(g, "SRC " + K.fmtHz(df), ax, ay + (big ? 11 : 8));
            if (big) K.text(g, "CENTROID " + K.fmtHz(cf), ax, ay + 37);
        }
        // vectorscope sigil (stereo M/S Lissajous)
        if (meters && meters.scope) {
            var ss = big ? 92 : 40, sx0 = pr.x + pr.w - ss - 4, sy0 = pr.y + 4, scx = sx0 + ss / 2, scy = sy0 + ss / 2;
            K.rgba(g, P.ph, 0.18); g.set_line_width(1);
            g.move_to(scx + ss / 2, scy); g.arc(scx, scy, ss / 2, 0, K.TAU);
            g.move_to(scx, sy0); g.line_to(scx, sy0 + ss); g.move_to(sx0, scy); g.line_to(sx0 + ss, scy); g.stroke();
            var sc = meters.scope, kk = ss * 1.1;
            for (i = 0; i < sc.n; i++) {
                var mxv = K.clamp((sc.L[i] - sc.R[i]) * kk, -ss / 2, ss / 2), myv = K.clamp(-(sc.L[i] + sc.R[i]) * kk * 0.7, -ss / 2, ss / 2);
                if (i === 0) g.move_to(scx + mxv, scy + myv); else g.line_to(scx + mxv, scy + myv);
            }
            K.rgba(g, P.ph, 0.6); g.set_line_width(big ? 1 : 0.7); g.stroke();
        }
        // static snow
        K.rgba(g, P.phHot, 0.35);
        var fr = Math.floor(t * 30);
        for (k = 0; k < (big ? 110 : 40); k++) g.rectangle(r.x + K.hash(k, fr, 1) * r.w, r.y + K.hash(k, fr, 2) * r.h, 1, 1);
        g.fill();
        // rolling refresh bar
        var ry = r.y + ((t * 0.22) % 1.3 - 0.15) * r.h, rh = r.h * 0.2;
        var rg = g.pattern_create_linear(0, ry, 0, ry + rh);
        rg.add_color_stop_rgba(0, P.ph[0], P.ph[1], P.ph[2], 0);
        rg.add_color_stop_rgba(0.5, P.ph[0], P.ph[1], P.ph[2], 0.06);
        rg.add_color_stop_rgba(1, P.ph[0], P.ph[1], P.ph[2], 0);
        g.set_source(rg);
        var ya = Math.max(ry, r.y), yz = Math.min(ry + rh, r.y + r.h);
        if (yz > ya) { g.rectangle(r.x, ya, r.w, yz - ya); g.fill(); }
        // scanlines (one fill)
        K.rgba(g, P.scan, 0.22);
        for (var sy = r.y + 1; sy < r.y + r.h; sy += 3) g.rectangle(r.x, sy, r.w, 1);
        g.fill();
        // vignette
        var vg = g.pattern_create_radial(r.x + r.w / 2, r.y + r.h / 2, Math.min(r.w, r.h) * 0.35, r.x + r.w / 2, r.y + r.h / 2, r.w * 0.62);
        vg.add_color_stop_rgba(0, 0, 0, 0, 0); vg.add_color_stop_rgba(1, 0, 0, 0, 0.55);
        g.set_source(vg); g.rectangle_rounded(r.x, r.y, r.w, r.h, rad, rad); g.fill();
        // tube rim
        K.rgba(g, [0, 0, 0], 0.6); g.set_line_width(2); g.rectangle_rounded(r.x, r.y, r.w, r.h, rad, rad); g.stroke();
        // hover decode
        if (spec.ok && K.inPlot(ui.hover, pr)) {
            var f = K.xf(ui.hover.x, pr), dbh = K.sampleDb(spec.db, f), hy = K.clamp(Yd(dbh), pr.y, pr.y + pr.h);
            K.rgba(g, P.ph, 0.35); g.set_line_width(1); g.move_to(Math.round(ui.hover.x) + 0.5, pr.y); g.line_to(Math.round(ui.hover.x) + 0.5, pr.y + pr.h); g.stroke();
            K.rgba(g, P.phHot, 1); g.move_to(ui.hover.x + 3, hy); g.arc(ui.hover.x, hy, 3, 0, K.TAU); g.fill();
            K.readout(g, ui.hover.x, hy, f, dbh, P, big, pr, t);
        }
        K.badges(g, pr, ui, P, big);
        var UI = { ink: P.uiInk, edge: P.dark ? P.ph : [0.1, 0.45, 0.2], alien: P.dark ? P.alien : [0.1, 0.45, 0.2], panel: P.dark ? [0, 0, 0, 0.6] : [1, 1, 1, 0.8],
                   warn: P.warn, meter: P.dark ? P.meter : [0.1, 0.55, 0.25], meter2: P.dark ? P.meter2 : [0.45, 0.6, 0.1], dark: P.dark };
        if (big) K.header(g, Lo, UI, self, ui.info);
        K.meters(g, Lo.meter, meters, UI, big);
    }
    var self = { id: "crt", label: "Deep Space Signal", alien: "deep space signal",
        blurb: "Intercepted transmission on a phosphor CRT: persistence trails, tears, snow, a stereo sigil and alien telemetry.",
        cost: "big ≈ 40 paths: 6 trails + 3 glow (240 pts), 1 raster stroke, scanlines in 1 fill", draw: draw };
    return self;
};

/*
 * Skin: XENOGLYPH MONOLITH — 30 third-octave columns carved with an invented script.
 * Glyphs light up from the base to the band level; the topmost lit glyph "speaks"
 * (mutates ~9×/s with a glow), the rest slowly rewrite themselves. Peak hold = a
 * bracket cap, Freeze = dashed ghost lintels. Hz labels under the columns.
 *
 * Cost/frame (big): 30 cols × ~26 rows ≈ 780 glyphs × ~4 segments ≈ 3k line segments,
 * batched into 7 strokes (dim, 3 tiers, 2 glow layers, veins) + caps/freeze/labels ≈ 25 paths.
 * Inline: 30 × 15 ≈ 450 glyphs. Theme: dark = obsidian/acid; light = sandstone/ink.
 */
AlienSkins.glyphs = function () {
    var K = AlienKit, NB = 30, vals = null, pks = null, fzs = null;
    function pal(th) {
        var P;
        if (th.dark) P = {
            top: K.mix(th.bg, [0.04, 0.03, 0.07], 0.85), bot: K.mix(th.bg, [0.0, 0.0, 0.01], 0.9),
            slab: [0.55, 0.45, 1.0], dim: [0.70, 0.65, 1.0], t1: [0.45, 0.30, 0.95], t2: [0.20, 0.85, 0.75], t3: [0.75, 1.0, 0.30],
            hot: [0.95, 1.0, 0.85], ghost: [1.0, 0.62, 0.25], ink: [0.86, 0.88, 0.96], alien: [0.75, 1.0, 0.35],
            panel: [0.02, 0.0, 0.05, 0.88], edge: [0.75, 1.0, 0.35], warn: [1.0, 0.33, 0.35], meter: [0.30, 0.90, 0.75], meter2: [0.75, 1.0, 0.30]
        };
        else P = {
            top: K.mix(th.bg, [0.93, 0.88, 0.78], 0.8), bot: K.mix(th.bg, [0.80, 0.72, 0.60], 0.8),
            slab: [0.45, 0.32, 0.18], dim: [0.35, 0.25, 0.15], t1: [0.45, 0.25, 0.10], t2: [0.10, 0.35, 0.45], t3: [0.55, 0.10, 0.45],
            hot: [0.10, 0.05, 0.15], ghost: [0.85, 0.30, 0.05], ink: [0.15, 0.10, 0.08], alien: [0.45, 0.10, 0.40],
            panel: [1, 0.97, 0.90, 0.9], edge: [0.45, 0.10, 0.40], warn: [0.85, 0.15, 0.15], meter: [0.10, 0.40, 0.50], meter2: [0.55, 0.10, 0.45]
        };
        P.dark = th.dark;
        return P;
    }
    function draw(g, w, h, spec, peak, freeze, meters, t, theme, ui) {
        var Lo = K.layout(w, h), r = Lo.plot, big = Lo.big, P = pal(theme);
        K.panel(g, w, h, P.top, P.bot);
        var lab = big ? 16 : 10, y0 = r.y + 3, y1 = r.y + r.h - lab;
        var cellH = big ? 17 : 10.2, rows = Math.floor((y1 - y0) / cellH), colW = r.w / NB;
        var gw = Math.min(colW * 0.55, cellH * 0.55), gh = cellH * 0.66;
        var c, row, i;
        // column slabs
        K.rgba(g, P.slab, P.dark ? 0.045 : 0.08);
        for (c = 0; c < NB; c++) g.rectangle(r.x + c * colW + 1.5, y0 - 1, colW - 3, y1 - y0 + 2);
        g.fill();
        var lit = [], pr = [], fr = [];
        if (spec.ok) {
            vals = K.bands(spec.db, NB, vals);
            if (peak) pks = K.bands(peak, NB, pks);
            if (freeze) fzs = K.bands(freeze, NB, fzs);
            for (c = 0; c < NB; c++) {
                lit[c] = Math.round(K.norm(vals[c], spec) * rows);
                pr[c] = peak ? Math.round(K.norm(pks[c], spec) * rows) : 0;
                fr[c] = freeze ? Math.round(K.norm(fzs[c], spec) * rows) : -1;
            }
        } else for (c = 0; c < NB; c++) { lit[c] = 0; pr[c] = 0; fr[c] = -1; }
        function cell(c, row) { return [r.x + c * colW + (colW - gw) / 2, y1 - (row + 1) * cellH + (cellH - gh) / 2]; }
        function gid(c, row, fast) {
            var ep = fast ? Math.floor(t * 9 + K.hash(c, row, 3) * 9) : Math.floor(t * 0.3 + K.hash(c, row, 1) * 40);
            return Math.floor(K.hash(c, row, ep) * K.NG);
        }
        // pass 1: dim (unlit) glyphs
        g.set_line_width(big ? 1.1 : 0.8);
        for (c = 0; c < NB; c++) for (row = lit[c]; row < rows; row++) { var p = cell(c, row); K.glyph(g, gid(c, row, false), p[0], p[1], gw, gh); }
        K.rgba(g, P.dim, P.dark ? 0.08 : 0.13); g.stroke();
        // energy veins
        K.rgba(g, P.t2, P.dark ? 0.18 : 0.22); g.set_line_width(1);
        for (c = 0; c < NB; c++) if (lit[c] > 1) { var vx = Math.round(r.x + (c + 0.5) * colW) + 0.5; g.move_to(vx, y1); g.line_to(vx, y1 - (lit[c] - 1) * cellH); }
        g.stroke();
        // pass 2: lit glyphs in 3 tiers by height
        var tiers = [P.t1, P.t2, P.t3];
        g.set_line_width(big ? 1.6 : 1.05);
        for (var tr = 0; tr < 3; tr++) {
            for (c = 0; c < NB; c++) {
                var a = Math.floor(rows * tr / 3), b = Math.min(lit[c] - 1, Math.floor(rows * (tr + 1) / 3));
                for (row = a; row < b; row++) { var q = cell(c, row); K.glyph(g, gid(c, row, false), q[0], q[1], gw, gh); }
            }
            K.rgba(g, tiers[tr], 0.92); g.stroke();
        }
        // pass 3: speaking glyphs (top of each column) with stacked glow
        var gws = big ? [6, 3.2, 1.7] : [4, 2.2, 1.2], gas = P.dark ? [0.12, 0.3, 1] : [0.08, 0.2, 1];
        for (var k = 0; k < 3; k++) {
            for (c = 0; c < NB; c++) if (lit[c] > 0) { var s = cell(c, lit[c] - 1); K.glyph(g, gid(c, lit[c] - 1, true), s[0], s[1], gw, gh); }
            K.rgba(g, k < 2 ? P.t3 : P.hot, gas[k]); g.set_line_width(gws[k]); g.stroke();
        }
        // peak caps
        if (peak) {
            K.rgba(g, P.hot, 0.75); g.set_line_width(big ? 1.4 : 1);
            for (c = 0; c < NB; c++) {
                if (pr[c] <= lit[c] || pr[c] < 1) continue;
                var cx0 = r.x + c * colW + 2.5, cx1 = r.x + (c + 1) * colW - 2.5, py = Math.round(y1 - pr[c] * cellH) + 0.5;
                g.move_to(cx0, py + 3); g.line_to(cx0, py); g.line_to(cx1, py); g.line_to(cx1, py + 3);
            }
            g.stroke();
        }
        // freeze lintels
        if (freeze) {
            K.rgba(g, P.ghost, 0.95); g.set_line_width(big ? 2 : 1.4); g.set_dash([3, 2]);
            for (c = 0; c < NB; c++) { var fy = Math.round(y1 - fr[c] * cellH) + 0.5; g.move_to(r.x + c * colW + 1.5, fy); g.line_to(r.x + (c + 1) * colW - 1.5, fy); }
            g.stroke(); g.set_dash([]);
        }
        // frequency labels under the columns
        var lf = big ? [25, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000] : [50, 100, 200, 500, 1000, 2000, 5000, 10000];
        g.select_font_face(K.FONT); g.set_font_size(big ? 10 : 7.5);
        K.rgba(g, P.ink, 0.6);
        for (i = 0; i < lf.length; i++) {
            var lx = K.fx(lf[i], r), ls = K.shortHz(lf[i]), lw = K.textW(g, ls);
            K.text(g, ls, K.clamp(lx - lw / 2, r.x + 2, r.x + r.w - lw - 2), r.y + r.h - (big ? 3 : 1.5));
        }
        K.rgba(g, P.ink, 0.25); g.set_line_width(1);
        for (i = 0; i < lf.length; i++) { var tx = Math.round(K.fx(lf[i], r)) + 0.5; g.move_to(tx, y1 + 1); g.line_to(tx, y1 + (big ? 4 : 2.5)); }
        g.stroke();
        // hover
        if (spec.ok && K.inPlot(ui.hover, r)) {
            var hc = K.clamp(Math.floor((ui.hover.x - r.x) / colW), 0, NB - 1);
            var f = K.xf(ui.hover.x, r), dbh = K.sampleDb(spec.db, f);
            K.rgba(g, P.edge, 0.8); g.set_line_width(1);
            K.chamfer(g, r.x + hc * colW + 0.5, y0 - 1, colW - 1, y1 - y0 + 2, 3); g.stroke();
            var hy = y1 - Math.max(1, lit[hc]) * cellH + cellH / 2;
            K.readout(g, r.x + (hc + 0.5) * colW, hy, f, dbh, P, big, r, t);
        }
        K.badges(g, r, ui, P, big);
        if (big) K.header(g, Lo, P, self, ui.info);
        K.meters(g, Lo.meter, meters, P, big);
    }
    var self = { id: "glyphs", label: "Xenoglyph Monolith", alien: "xenoglyph",
        blurb: "Third-octave columns carved in an invented script; glyphs light to the band level and the top one keeps mutating.",
        cost: "big ≈ 25 paths, ~3k line segments in 7 batched strokes", draw: draw };
    return self;
};

/*
 * Skin: ABYSSAL BLOOM — a bioluminescent sea organism. Each log-frequency band is a
 * tendril growing from a living membrane; its height is the band level, it sways and
 * curls with time, and its tip is a photophore that swells with energy. Peak hold =
 * drifting spores, Freeze = a dashed ghost membrane through the frozen tips.
 * Frequency reference = ruler etched into the membrane; dB = faint depth markers.
 *
 * Cost/frame (big): ~30 fills/strokes, ~84 tendrils × 6 bezier strokes batched into
 * 6 paths (2 width groups × 3 glow layers), 3 tip paths, 4 gradients (+meters ≈ 12).
 * Inline uses 44 tendrils. Theme: dark/mid = abyss; light = shallow lagoon (ink on sand).
 */
AlienSkins.bloom = function () {
    var K = AlienKit, vals = null, pks = null, fzs = null;
    var tx = null, ty = null, tv = null;
    function pal(th) {
        var P;
        if (th.dark) P = {
            top: K.mix(th.bg, [0.0, 0.06, 0.10], 0.85), bot: K.mix(th.bg, [0.0, 0.0, 0.02], 0.9),
            ray: [0.4, 0.95, 1.0], body: [0.22, 0.05, 0.30], bodyHi: [0.75, 0.25, 0.85],
            c1: [1.0, 0.22, 0.70], c2: [0.62, 0.40, 1.0], c3: [0.20, 1.0, 0.88], tip: [0.88, 1.0, 0.96],
            spore: [0.95, 1.0, 1.0], ghost: [1.0, 0.76, 0.32], ink: [0.80, 0.96, 0.96], alien: [0.45, 1.0, 0.85],
            panel: [0.0, 0.03, 0.05, 0.86], edge: [0.30, 1.0, 0.88], warn: [1.0, 0.35, 0.40], meter: [0.25, 1.0, 0.85], meter2: [0.75, 0.40, 1.0],
            snow: [0.7, 1.0, 0.95], add: 1
        };
        else P = {
            top: K.mix(th.bg, [0.88, 0.97, 0.96], 0.8), bot: K.mix(th.bg, [0.70, 0.86, 0.86], 0.8),
            ray: [1, 1, 1], body: [0.55, 0.40, 0.55], bodyHi: [0.85, 0.60, 0.80],
            c1: [0.80, 0.05, 0.45], c2: [0.40, 0.18, 0.80], c3: [0.0, 0.50, 0.52], tip: [0.10, 0.12, 0.25],
            spore: [0.15, 0.20, 0.35], ghost: [0.85, 0.35, 0.10], ink: [0.10, 0.14, 0.22], alien: [0.0, 0.45, 0.45],
            panel: [1, 1, 1, 0.88], edge: [0.0, 0.50, 0.52], warn: [0.90, 0.20, 0.25], meter: [0.0, 0.55, 0.55], meter2: [0.45, 0.2, 0.8],
            snow: [1, 1, 1], add: 0
        };
        P.dark = th.dark;
        return P;
    }
    function hgrad(g, r, P, a) {
        var gr = g.pattern_create_linear(r.x, 0, r.x + r.w, 0);
        gr.add_color_stop_rgba(0, P.c1[0], P.c1[1], P.c1[2], a);
        gr.add_color_stop_rgba(0.45, P.c2[0], P.c2[1], P.c2[2], a);
        gr.add_color_stop_rgba(1, P.c3[0], P.c3[1], P.c3[2], a);
        return gr;
    }
    function draw(g, w, h, spec, peak, freeze, meters, t, theme, ui) {
        var Lo = K.layout(w, h), r = Lo.plot, big = Lo.big, P = pal(theme), s = big ? 1.6 : 1;
        var N = big ? 84 : 44, i, k;
        K.panel(g, w, h, P.top, P.bot);
        // caustic light shafts (3 gradient trapezoids)
        for (k = 0; k < 3; k++) {
            var cx = r.x + r.w * (0.18 + 0.32 * k + 0.06 * Math.sin(t * 0.13 + k * 2.1));
            var gr = g.pattern_create_linear(0, r.y, 0, r.y + r.h);
            gr.add_color_stop_rgba(0, P.ray[0], P.ray[1], P.ray[2], P.add ? 0.07 : 0.35);
            gr.add_color_stop_rgba(1, P.ray[0], P.ray[1], P.ray[2], 0);
            g.set_source(gr);
            var tw = 14 * s, bw = 70 * s, sk = 40 * s * Math.sin(t * 0.09 + k);
            g.move_to(cx - tw, r.y); g.line_to(cx + tw, r.y); g.line_to(cx + bw + sk, r.y + r.h); g.line_to(cx - bw + sk, r.y + r.h); g.close_path();
            g.fill();
        }
        var bodyH = big ? 18 : 10, base = r.y + r.h - bodyH;
        // depth markers (dB)
        g.set_line_width(1); g.set_dash([2, 5]);
        K.rgba(g, P.ink, 0.10);
        for (var db = 0; db > spec.floor + 4; db -= 20) {
            var y = base - (base - r.y - 4) * K.norm(db, spec);
            g.move_to(r.x + 20, Math.round(y) + 0.5); g.line_to(r.x + r.w, Math.round(y) + 0.5);
        }
        g.stroke(); g.set_dash([]);
        g.select_font_face(K.FONT); g.set_font_size(big ? 9.5 : 7);
        K.rgba(g, P.ink, 0.4);
        for (db = 0; db > spec.floor + 4; db -= (big ? 20 : 40)) {
            y = base - (base - r.y - 4) * K.norm(db, spec);
            if (y > r.y + 8) K.text(g, String(db), r.x + 3, y + 3);
        }
        // marine snow (stateless particles drifting up)
        K.rgba(g, P.snow, P.add ? 0.28 : 0.6);
        var np = big ? 60 : 28;
        for (k = 0; k < np; k++) {
            var px = r.x + ((K.hash(k, 1, 0) + t * 0.004 * (K.hash(k, 2, 0) - 0.5)) % 1 + 1) % 1 * r.w;
            var py = r.y + r.h - ((K.hash(k, 3, 0) + t * 0.02 * (0.3 + K.hash(k, 4, 0))) % 1) * r.h;
            var ps = (0.6 + K.hash(k, 5, 0)) * s;
            g.rectangle(px, py, ps, ps);
        }
        g.fill();
        if (!spec.ok) return finish();
        vals = K.bands(spec.db, N, vals);
        if (!tx || tx.length !== N) { tx = new Float64Array(N); ty = new Float64Array(N); tv = new Float64Array(N); }
        var reach = base - r.y - 6;
        // tendrils: two width groups × three glow layers, each batched into one path with a horizontal gradient source
        var widths = big ? [7, 3.2, 1.4] : [4.5, 2.2, 1.0], alphas = P.add ? [0.10, 0.28, 0.95] : [0.10, 0.25, 0.9];
        var grads = [hgrad(g, r, P, alphas[0]), hgrad(g, r, P, alphas[1]), hgrad(g, r, P, alphas[2])];
        var split = Math.round(N * 0.28);
        for (i = 0; i < N; i++) {
            var v = K.norm(vals[i], spec);
            tv[i] = v;
            var len = v * reach, x0 = r.x + r.w * (i + 0.5) / N;
            var sw = Math.sin(t * (0.9 + 0.5 * K.hash(i, 7, 0)) + i * 0.55) * (0.14 + 0.16 * K.hash(i, 8, 0));
            tx[i] = x0 + sw * len * 0.28; ty[i] = base - len;
        }
        for (var grp = 0; grp < 2; grp++) {
            for (k = 0; k < 3; k++) {
                for (i = grp ? split : 0; i < (grp ? N : split); i++) {
                    var L = base - ty[i]; if (L < 1.5) continue;
                    var bx = r.x + r.w * (i + 0.5) / N, d = tx[i] - bx;
                    g.move_to(bx, base + 2);
                    g.curve_to(bx - d * 0.6, base - L * 0.35, tx[i] + d * 0.9, base - L * 0.7, tx[i], ty[i]);
                }
                g.set_source(grads[k]);
                g.set_line_width(widths[k] * (grp ? 1 : 1.7));
                g.set_line_cap("round");
                g.stroke();
            }
        }
        g.set_line_cap("butt");
        // photophores: halo (gradient) + core
        g.set_source(hgrad(g, r, P, P.add ? 0.22 : 0.18));
        for (i = 0; i < N; i++) if (tv[i] > 0.08) { var hr = (2 + tv[i] * tv[i] * 9) * s; g.move_to(tx[i] + hr, ty[i]); g.arc(tx[i], ty[i], hr, 0, K.TAU); }
        g.fill();
        K.rgba(g, P.tip, 0.95);
        for (i = 0; i < N; i++) if (tv[i] > 0.08) { var cr = (0.7 + tv[i] * 2.2) * s; g.move_to(tx[i] + cr, ty[i]); g.arc(tx[i], ty[i], cr, 0, K.TAU); }
        g.fill();
        // spores = peak hold
        if (peak) {
            pks = K.bands(peak, N, pks);
            K.rgba(g, P.spore, 0.6); g.set_line_width(big ? 1.1 : 0.8);
            for (i = 0; i < N; i++) {
                var pv = K.norm(pks[i], spec);
                if (pv < tv[i] + 0.03 || pv < 0.05) continue;
                var sx = r.x + r.w * (i + 0.5) / N + Math.sin(t * 0.8 + i) * 2 * s, sy = base - pv * reach;
                var sr = (1 + 0.4 * Math.sin(t * 3 + i)) * 1.3 * s;
                g.move_to(sx + sr, sy); g.arc(sx, sy, sr, 0, K.TAU);
            }
            g.stroke();
        }
        // ghost membrane = freeze
        if (freeze) {
            fzs = K.bands(freeze, N, fzs);
            K.rgba(g, P.ghost, 0.9); g.set_line_width(big ? 1.6 : 1.2); g.set_dash([4, 3]);
            for (i = 0; i < N; i++) {
                var fy = base - K.norm(fzs[i], spec) * reach, fxp = r.x + r.w * (i + 0.5) / N;
                if (i === 0) g.move_to(fxp, fy); else g.line_to(fxp, fy);
            }
            g.stroke(); g.set_dash([]);
        }
        return finish();

        function finish() {
            // living membrane (body) with an etched frequency ruler
            var bgr = g.pattern_create_linear(0, base - 3, 0, r.y + r.h);
            bgr.add_color_stop_rgba(0, P.bodyHi[0], P.bodyHi[1], P.bodyHi[2], 0.95);
            bgr.add_color_stop_rgba(1, P.body[0], P.body[1], P.body[2], 1);
            g.set_source(bgr);
            g.move_to(r.x, r.y + r.h);
            for (var xx = 0; xx <= 48; xx++) {
                var X = r.x + r.w * xx / 48;
                g.line_to(X, base + Math.sin(xx * 0.9 + t * 1.7) * 1.2 * s - 1);
            }
            g.line_to(r.x + r.w, r.y + r.h); g.close_path(); g.fill();
            var lf = big ? [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000] : [50, 100, 200, 500, 1000, 2000, 5000, 10000];
            g.select_font_face(K.FONT); g.set_font_size(big ? 10 : 7.5);
            K.rgba(g, P.dark ? [1, 1, 1] : [0.1, 0.05, 0.12], 0.7);
            for (var j = 0; j < lf.length; j++) {
                var lx = K.fx(lf[j], r), ls = K.shortHz(lf[j]), lw = K.textW(g, ls);
                K.text(g, ls, K.clamp(lx - lw / 2, r.x + 2, r.x + r.w - lw - 2), r.y + r.h - (big ? 4 : 2));
            }
            if (spec.ok && K.inPlot(ui.hover, r)) {
                var f = K.xf(ui.hover.x, r), dbh = K.sampleDb(spec.db, f);
                var bi = K.clamp(Math.floor((ui.hover.x - r.x) / r.w * N), 0, N - 1);
                K.rgba(g, P.ink, 0.3); g.set_line_width(1);
                g.move_to(Math.round(ui.hover.x) + 0.5, r.y); g.line_to(Math.round(ui.hover.x) + 0.5, base); g.stroke();
                if (tx) { K.rgba(g, P.edge, 0.9); g.set_line_width(1.2); g.move_to(tx[bi] + 6 * s, ty[bi]); g.arc(tx[bi], ty[bi], 6 * s, 0, K.TAU); g.stroke(); }
                K.readout(g, tx ? tx[bi] : ui.hover.x, tx ? ty[bi] : ui.hover.y, f, dbh, P, big, r, t);
            }
            K.badges(g, r, ui, P, big);
            if (big) K.header(g, Lo, P, self, ui.info);
            K.meters(g, Lo.meter, meters, P, big);
        }
    }
    var self = { id: "bloom", label: "Abyssal Bloom", alien: "abyssal bloom",
        blurb: "Bioluminescent organism: every band is a swaying tendril with a photophore tip; peaks drift as spores.",
        cost: "big ≈ 30 paths, 84 tendrils → 6 batched bezier strokes, 4 gradients", draw: draw };
    return self;
};

/*
 * Spektra — spectrum analyzer display for Max for Live (Max 9, v8ui)
 *
 * One script, two roles: analyzer (reads a device-local ring buffer~ written
 * by poke~, runs a Hann-windowed radix-2 FFT, averaging, fractional-octave
 * smoothing, slope tilt, peak hold, meters) and renderer (mgraphics).
 * Analysis runs only inside paint(), so it pauses when the view is hidden. Redraws are requested
 * through a RenderGate (render-gate.js): only while active/open, painted by Max, and changing.
 *
 * Messages (from live.* parameters via [s ---spektra_cfg]):
 *   ring <buffer>  meta <buffer>  sr <hz>  fft <0-3>  avg <0-3>  smooth <0-3>
 *   slope <dB/oct>  chan <0-4>  range <floor dB>  freeze <0/1>  resetpeak
 *   bigview <0/1>  active <0/1> (strip: View switch; 0 = hidden, no analysis, no redraws)  stats (console line)
 *   skin <0-5 | id>  (classic, dome, terrain, signal, glyph, bloom; src/shared/skin-theme.js)
 *   calm <0/1>       (animated skins: 1 = no animation, redraw only when something changes)
 * Group publishing (inline instance only, sent directly, needs group-core.js + group-store.js):
 *   pub <buffer>   this device's ---spektra_pub buffer~ (its name prefix is the member id)
 *   group <0-4>    Off / A-D     songbeat <beats>  (plugsync~, for bar numbers)     init (after live.thisdevice)
 *   out: selfid <id> | resetpeak | latency
 *   latency <ms before> <ms after> [<device and ms>...]   strip -> every view of this device (see "latency around Spektra")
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
            chan: 0, floor: -90, freeze: 0, big: 0, skin: "classic", calm: 0 };

var ringBuf = null, metaBuf = null;
var eng = null;              // analyzer state, rebuilt on fft/sr change
var hover = null;            // {x, y} while mouse is over the plot
var lastPaint = 0;
var pal = null, palTime = 0;

// ------------------------------------------------------------------ messages
function ring(name) {
    try {
        ringBuf = new Buffer(String(name));
        if (ringBuf.framecount() < RING) ringBuf.send("sizeinsamps", RING, 3);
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
function bigview(v) { cfg.big = (+v) ? 1 : 0; if (gate) { gate.roleKnown = true; applyMotion(); } }
// ------------------------------------------------------------------ skins
// Classic draws below; the other skins draw through AlienSkins (src/alien), fed from this engine. Animated
// skins redraw at a frame cap (~30 fps window, ~15 fps strip) only while shown; Calm stops the animation
// (the skin's clock stops) and goes back to redrawing only when something changes.
var SKIN_CAP_BIG = 33, SKIN_CAP_STRIP = 66, SCOPE_N = 256;
var skinInst = null, skinT0 = Date.now(), skinCalmT = 0;
var skinSpec = { db: new Float64Array(NPTS), f: null, n: NPTS, floor: -90, top: DB_TOP, ok: false };
var skinPeak = new Float64Array(NPTS), skinFreeze = new Float64Array(NPTS);
function skinInfo() { return typeof SpektraSkins !== "undefined" ? SpektraSkins.get(cfg.skin) : { id: "classic", motion: false, analyzer: null }; }
function skinDrawable() { var S = skinInfo(); return !!(S.analyzer && typeof AlienSkins !== "undefined" && AlienSkins[S.analyzer] && typeof AlienKit !== "undefined"); }
function applyMotion() { if (gate) gate.setMotion(skinInfo().motion && !cfg.calm && skinDrawable() ? (cfg.big ? SKIN_CAP_BIG : SKIN_CAP_STRIP) : 0); }
function skin(v) {
    var id = typeof SpektraSkins !== "undefined" ? SpektraSkins.index(v) : "classic";
    if (id === cfg.skin) return;                          // unchanged (e.g. the Skin menu at load): nothing to redraw
    cfg.skin = id; skinInst = null; pal = computePalette(pal ? pal.bg : null);
    applyMotion(); redraw();
}
function calm(v) {
    var c = (+v) ? 1 : 0;
    if (c === cfg.calm) return;
    cfg.calm = c; if (c) skinCalmT = Date.now() - skinT0; else skinT0 = Date.now() - skinCalmT;
    applyMotion(); redraw();
}
function skinTime(now) { return (cfg.calm ? skinCalmT : now - skinT0) / 1000; }
function drawSkin(W, H, now) {
    var S = skinInfo();
    if (!skinInst || skinInst.id !== S.analyzer) skinInst = AlienSkins[S.analyzer]();
    var e = eng, ok = !!(e && e.hasData), i;
    skinSpec.ok = ok; skinSpec.floor = cfg.floor;
    if (e) {
        skinSpec.f = e.gridF;
        for (i = 0; i < NPTS; i++) {
            var sl = slopeDb(e.gridF[i], cfg.slope);
            skinSpec.db[i] = e.dbRaw[i] + sl;
            skinPeak[i] = e.peakRaw[i] + sl;
            if (e.frozen) skinFreeze[i] = e.frozen[i] + sl;
        }
    }
    var badges = [];                                      // the same badges as Classic, drawn by the skin
    if (cfg.chan !== 0) badges.push([CHAN_LABELS[cfg.chan].toUpperCase(), "accent"]);
    if (cfg.freeze) badges.push(["FROZEN", "ghost"]);
    if (AVG_TAUS[cfg.avgIndex] < 0) badges.push(["\u221e AVG", "label"]);
    var info = "FFT " + FFT_SIZES[cfg.fftIndex] + "  \u00b7  Avg " + AVG_LABELS[cfg.avgIndex] + "  \u00b7  " +
               SMOOTH_LABELS[cfg.smoothIndex] + "  \u00b7  Slope " + cfg.slope.toFixed(1) + " dB/oct  \u00b7  " +
               CHAN_LABELS[cfg.chan] + "  \u00b7  " + (cfg.sr / 1000).toFixed(1) + " kHz" + (cfg.calm ? "  \u00b7  calm" : "");
    skinInst.draw(mgraphics, W, H, skinSpec, ok ? skinPeak : null, ok && e.frozen ? skinFreeze : null,
                  e ? e.meters : null, skinTime(now), AlienKit.theme(pal.bg), { hover: hover && !overLatency() ? hover : null, badges: badges, info: info });
}

// ------------------------------------------------------------------ group publishing
// Ring channel 3 carries plugphasor~'s beat phase, written sample-aligned with L/R by poke~.
var grp = { group: 0, pubName: null, pubBuf: null, id: null, name: "Track", color: null, order: 0, pub: null,
            lastIdx: -1, lastWrite: 0, lastAnnounce: 0, lastBeats: -1, beat: 0, beatBase: 0, lastPh: 2,
            L: null, R: null, P: null, B: null, flat: null };
function pub(name) {
    grp.pubName = String(name);
    grp.id = grp.pubName.replace(/spektra_pub$/, "") || grp.pubName;
    try { grp.pubBuf = new Buffer(grp.pubName); } catch (e) { grp.pubBuf = null; }
    outlet(0, "selfid", grp.id);
}
function group(i) {
    var g = clampInt(i, 0, 4);
    if (g === grp.group) return;
    if (grp.group && !g && grp.id !== null) SpektraStore.retire(grp.id, SpektraStore.GROUPS[grp.group]);
    grp.group = g; grp.lastAnnounce = 0; grp.lastIdx = -1;
    if (g && !grp.pub) grp.pub = new SpektraGroup.Publisher(grp.name, cfg.sr);
}
function songbeat(b) {
    var want = Math.floor(+b) - grp.beat;               // align local beat count to Live's song position
    if (Math.abs(want - grp.beatBase) > 1) grp.beatBase = want;
}
function init() { trackInfo(); lat.ready = true; lat.dirty = true; }
function trackInfo() {
    try {
        var api = new LiveAPI(function () { }, "this_device canonical_parent");
        var n = api.get("name");
        grp.name = String(n && n.join ? n.join(" ") : n).replace(/^"|"$/g, "") || "Track";
        var c = api.get("color"); c = +(c && c.length !== undefined ? c[0] : c);
        if (c >= 0) grp.color = [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
        var m = /\btracks (\d+)/.exec(String(api.path)); grp.order = m ? +m[1] : (/return_tracks (\d+)/.test(String(api.path)) ? 1000 : 2000);
    } catch (e) { /* not in Live */ }
}
function publishStep(now) {
    if (!grp.group || !grp.pubBuf || grp.id === null) return;
    var st = publishAudio(now);
    if (st === "live") grp.playT = now;
    if (st !== "silent") grp.audioT = now;
    // Heartbeat even while stopped or silent, so the Group window can list this track and say what it waits for.
    if (now - grp.lastAnnounce > 1000) {
        if (now - (grp.infoT || 0) > 5000) { trackInfo(); grp.infoT = now; }   // follow track renames / colour changes
        if (grp.pub) grp.pub.name = grp.name;
        var state = now - (grp.playT || 0) < 1500 ? "live" : (now - (grp.audioT || 0) < 1500 ? "stopped" : "silent");
        SpektraStore.announce({ id: grp.id, group: SpektraStore.GROUPS[grp.group], name: grp.name, color: grp.color,
                                order: grp.order, buf: grp.pubName, state: state, beats: grp.pub ? grp.pub.beats : 0,
                                lat: lat.cur ? { b: lat.cur.beforeMs, a: lat.cur.afterMs, d: lat.cur.devices } : undefined });
        grp.lastAnnounce = now;
    }
}
// Reads the new ring samples and feeds the publisher. Returns "live" (transport running),
// "stopped" (audio but the beat phase is not moving) or "silent" (no new samples: DSP off).
function publishAudio(now) {
    if (!ringBuf || !metaBuf) return "silent";
    var idx;
    try { idx = readIndex(); } catch (e) { return "silent"; }
    if (grp.lastIdx < 0) { grp.lastIdx = idx; return "silent"; }
    var n = (idx - grp.lastIdx + RING) % RING;
    grp.lastIdx = idx;
    if (n === 0) return "silent";
    if (n > 24000) return "stopped";                     // stalled: skip the gap
    if (!grp.L) { grp.L = new Float32Array(24000); grp.R = new Float32Array(24000); grp.P = new Float32Array(24000); grp.B = new Float64Array(24000); }
    var end = (idx + 1 - SAFETY + RING) % RING;
    try { readRing(1, end, n, grp.L); readRing(2, end, n, grp.R); readRing(3, end, n, grp.P); } catch (e) { return "silent"; }
    var P = grp.P, wraps = 0, i;
    // Transport stops inside this block: plugphasor~ jumps to 0 (or holds) and stays. Use only the
    // samples before the hold, so neither the jump nor the stopped samples become part of a beat.
    var k = n;
    while (k > 1 && P[k - 1] === P[k - 2]) k--;
    if (n - k < HOLD_MIN) k = n; else k--;               // k = first sample of the trailing hold
    if (k <= 1) { stopPublisher(now); return "stopped"; }
    if (grp.lastPh > 1) grp.lastPh = P[0];               // first block after load or a stop: no wrap to count yet
    for (i = 0; i < k; i++) {
        if (P[i] < grp.lastPh - 0.5) { grp.beat++; wraps++; }
        grp.lastPh = P[i];
        grp.B[i] = grp.beat + grp.beatBase;
    }
    var dph = P[k - 1] - P[0] + wraps;
    if (!(dph > 1e-6)) { stopPublisher(now); return "stopped"; }
    if (!grp.pub) grp.pub = new SpektraGroup.Publisher(grp.name, cfg.sr);
    if (grp.pub.sr !== cfg.sr) grp.pub.reset(cfg.sr);
    grp.pub.process(grp.L, grp.R, P, grp.B, k, (k - 1) / dph);
    grp.stopped = false;
    writeSummary(now, false);
    if (k < n) { stopPublisher(now); return "stopped"; }
    return "live";
}
var HOLD_MIN = 32;                                       // samples of unchanged phase that mean "stopped"
// Stopped: drop the unfinished beat (it would otherwise be folded in on the next Play), start the
// next beat from scratch, and make sure the last finished beat is in the buffer. Once per stop.
function stopPublisher(now) {
    if (grp.stopped) return;
    grp.stopped = true;
    grp.lastPh = 2;
    if (grp.pub) { grp.pub.dropPartial(); writeSummary(now, true); }
}
function writeSummary(now, force) {
    if (grp.pub.beats !== grp.lastBeats && (force || now - grp.lastWrite > 200)) {
        grp.pub.latency = lat.cur;
        grp.flat = SpektraStore.serialize(grp.pub, grp.flat);
        try { grp.pubBuf.poke(1, 0, Array.prototype.slice.call(grp.flat)); } catch (e2) { }
        grp.lastBeats = grp.pub.beats; grp.lastWrite = now;
    }
}
function bang() { redraw(); }

// ------------------------------------------------------------------ latency around Spektra
// Live's delay compensation lines up the audio of tracks, but not beat-time information after a device with
// latency. Spektra writes the beat phase next to the audio, so the two can be off by up to that latency.
// The strip instance sums the latency of the devices before Spektra and only reports it: no reading is shifted.
// Switched-off devices count: Live keeps their latency. Inside a Rack the walk continues at the Rack's own
// place in its chain; the latency an enclosing Rack reports is left out, as it covers the chain Spektra is in.
var LAT_RESCAN_MS = 5000, LAT_MIN_GAP_MS = 250, LAT_LEVELS = 12;
var lat = { ready: false, dirty: true, t: 0, cur: null, key: "", api: {}, obs: {}, shown: { before: 0, after: 0, names: [] }, box: null };

// levels: [{ self: index, devices: [{ name, ms, on }] }], innermost chain first
function sumLatency(levels) {
    var out = { beforeMs: 0, afterMs: 0, devices: [] };
    for (var l = levels.length - 1; l >= 0; l--) {
        levels[l].devices.forEach(function (d, i) {
            if (i === levels[l].self || !(d.ms > 0) || !isFinite(d.ms)) return;
            if (i > levels[l].self) { out.afterMs += d.ms; return; }
            out.beforeMs += d.ms;
            out.devices.push([d.name, Math.round(d.ms * 100) / 100, d.on ? 1 : 0]);
        });
    }
    out.beforeMs = Math.round(out.beforeMs * 100) / 100; out.afterMs = Math.round(out.afterMs * 100) / 100;
    return out;
}
function latIds(v) {                                     // ["id", 5, "id", 6] -> [5, 6]
    var out = [];
    if (v && v.length !== undefined && typeof v !== "string") for (var i = 0; i + 1 < v.length; i++) if (String(v[i]) === "id" && +v[i + 1] > 0) { out.push(+v[i + 1]); i++; }
    return out;
}
function latNum(v) { return v === null || v === undefined || v === "" ? NaN : +(v.length !== undefined && typeof v !== "string" ? v[0] : v); }
function latApi(id) { return lat.api[id] || (lat.api[id] = new LiveAPI(function () { }, "id " + id)); }
// one observer per object and property; a notification only asks for a new scan (never made from a callback)
function latWatch(id, prop, keep) {
    var k = id + ":" + prop;
    keep[k] = true;
    if (lat.obs[k]) return;
    var o = new LiveAPI(function () { lat.dirty = true; }, "id " + id);
    lat.obs[k] = o; o.property = prop;
}
function latDrop(keep, used) {
    var k;
    for (k in lat.obs) if (!keep[k]) { try { lat.obs[k].property = ""; } catch (e) { } delete lat.obs[k]; }
    for (k in lat.api) if (!used[k]) delete lat.api[k];
}
// The chain as Live reports it, or null when it can't be read.
function scanLatency() {
    var levels = [], keep = {}, used = {}, me = lat.me || (lat.me = new LiveAPI(function () { }, "this_device")), cur = +me.id, up = latIds(me.get("canonical_parent"))[0];
    for (var n = 0; n < LAT_LEVELS; n++) {
        if (!(cur > 0) || !up) return null;
        var parent = latApi(up), ids = latIds(parent.get("devices")), at = ids.indexOf(cur);
        used[up] = true;
        if (at < 0) return null;
        latWatch(up, "devices", keep);
        levels.push({ self: at, devices: ids.map(function (id, i) {
            if (i === at) return null;
            var d = latApi(id), ms = latNum(d.get("latency_in_ms")), smp = latNum(d.get("latency_in_samples")), nm = d.get("name");
            used[id] = true;
            latWatch(id, "latency_in_samples", keep); latWatch(id, "is_active", keep);
            return { name: String(nm && nm.join ? nm.join(" ") : nm).replace(/^"|"$/g, ""), ms: isFinite(ms) ? ms : smp * 1000 / cfg.sr, on: latNum(d.get("is_active")) !== 0 };
        }) });
        if (!/Chain/.test(String(parent.type))) { latDrop(keep, used); return sumLatency(levels); }
        cur = latIds(parent.get("canonical_parent"))[0]; up = cur ? latIds(latApi(cur).get("canonical_parent"))[0] : 0;
        if (cur) used[cur] = true;
    }
    return null;
}
// Strip instance, from the publishing Task: after a notification (at most 4 times per second), else every 5 s.
function latStep(now) {
    if (!lat.ready || now - lat.t < (lat.dirty ? LAT_MIN_GAP_MS : LAT_RESCAN_MS)) return;
    lat.t = now; lat.dirty = false;
    var r = null;
    try { r = scanLatency(); } catch (e) { /* not in Live, or a device went away during the scan: next time */ }
    var key = JSON.stringify(r);
    if (key !== lat.key) { lat.key = key; lat.cur = r; grp.lastAnnounce = 0; }   // tell the group on the next step
    var msg = r ? [r.beforeMs, r.afterMs].concat(r.devices.map(function (d) { return d[0] + " " + fmtMs(d[1]) + (d[2] ? "" : " (off)"); })) : [0, 0];
    latency.apply(null, msg);
    outlet.apply(null, [0, "latency"].concat(msg));      // the Big View; repeated on every scan: it may load after this one
}
function latency(before, after) {
    var s = { before: Math.max(0, +before || 0), after: Math.max(0, +after || 0), names: Array.prototype.slice.call(arguments, 2).map(String) };
    if (JSON.stringify(s) === JSON.stringify(lat.shown)) return;
    lat.shown = s;
    redraw();
}
function fmtMs(v) { return (v < 0.1 ? v.toFixed(2) : v.toFixed(1)) + " ms"; }

// Something shown changed (message, click): draw soon, if this view is shown at all. Hover goes through the tick.
function redraw() { if (!gate) return; gate.dirty = true; gate.tick(Date.now(), viewShown(), true); }

// ------------------------------------------------------------------ animation
// Publishing has its own Task (strip instance): it runs whether or not anything is drawn and is
// not tied to the paint tick. The draw Task keeps the theme current and requests a redraw only
// when the gate allows it (see render-gate.js) and the picture can change.
var pubTask = new Task(function () { if (!cfg.big) { var t0 = Date.now(); latStep(t0); publishStep(t0); pubMs += Date.now() - t0; } }, this);
pubTask.interval = 33;
pubTask.repeat();
var gate = new RenderGate("spectrum"), wfit = new WindowFit(200, 120), pubMs = 0;
var tick = new Task(function () {
    var now = Date.now();
    if (cfg.big) { if (wfit.step(self, now)) gate.dirty = true; }
    checkTheme(now);
    var shown = viewShown();
    if (cfg.big && wfit.shown(shown, now)) { gate.dirty = true; if (eng) eng.stale = true; }   // opened: start from the current audio
    if (gate.active && shown !== false) gate.tick(now, shown, gate.dirty || !idleNow());
}, this);
tick.interval = 33;
tick.repeat();

function active(v) {
    var away = gate.setActive(v, Date.now());
    if (away > 1000 && eng) eng.stale = true;            // hidden for a while: show the current audio, not the old average
}
function stats() {
    var extra = cfg.big ? "window " + (viewShown() === false ? "closed" : "open") + ", " + wfit.writes + " resize writes" :
        "publishing " + pubMs + " ms" + (grp.group ? "" : " (Group \u2013: not publishing)");
    pubMs = 0; wfit.writes = 0;
    gate.report(Date.now(), "Spektra" + (grp.name ? " (" + grp.name + ")" : "") + (cfg.big ? " Big View" : " strip Spec"), extra);
}
// window instance: closed window = not shown. If Max paints while the window reads as closed,
// the reading is wrong here: stop trusting it (fail towards drawing).
var winTrusted = true;
function viewShown() {
    if (!cfg.big || !winTrusted) return undefined;
    try { var w = self.patcher.wind; return w ? !!w.visible : undefined; } catch (e) { return undefined; }
}
// Idle: the last frames were identical and the input is still silent (or DSP is off).
var idle = { frames: 0, sig: 0, idx: -1, L: new Float32Array(2048), R: new Float32Array(2048) };
var SILENT = 1e-6;                                       // -120 dBFS
function idleNow() {
    if (idle.frames < 2) return false;
    if (!ringBuf || !metaBuf) return true;
    var idx; try { idx = readIndex(); } catch (e) { return false; }
    var n = idle.idx < 0 ? 2048 : (idx - idle.idx + RING) % RING;
    idle.idx = idx;
    if (n === 0) return true;                            // DSP off
    n = Math.min(n, 2048);
    try { readRing(1, (idx + 1 - SAFETY + RING) % RING, n, idle.L); readRing(2, (idx + 1 - SAFETY + RING) % RING, n, idle.R); } catch (e2) { return false; }
    for (var i = 0; i < n; i++) if (idle.L[i] > SILENT || idle.L[i] < -SILENT || idle.R[i] > SILENT || idle.R[i] < -SILENT) { idle.frames = 0; return false; }
    return true;
}
// Theme: re-read every 500 ms outside paint; a failed read keeps the last good palette.
function checkTheme(now) {
    if (now - palTime < 500) return;
    palTime = now;
    var bg = readColor("live_lcd_bg");
    if (!bg) return;
    if (!pal || !sameColor(bg, pal.bg)) { pal = computePalette(bg); gate.dirty = true; }
}

function notifydeleted() {
    tick.cancel(); pubTask.cancel();
    lat.ready = false; latDrop({}, {});
    if (grp.group && grp.id !== null && typeof SpektraStore !== "undefined") SpektraStore.retire(grp.id, SpektraStore.GROUPS[grp.group]);
}

function fitToWindow() { return wfit.step(self, Date.now()); }   // see WindowFit (render-gate.js)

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
    e.meters = { pk: [0, 0], hold: [0, 0], holdT: [0, 0], ms: [0, 0], eLR: 0, eLL: 0, eRR: 0, corr: 0, clip: [0, 0] };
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

// Local copy of the most recent audio: each frame peeks only the samples that arrived since the
// last one (not the whole FFT window), then assembles the window from the copy. Fewer and smaller
// peeks: less garbage on Max's main thread, which every Spektra shares.
var HIST = 32768;
function readHistory(e, end, len, newCount) {
    if (!e.hL) { e.hL = new Float32Array(HIST); e.hR = new Float32Array(HIST); e.hw = 0; e.histFill = 0; e.tmp = new Float32Array(24000); }
    var read = e.histFill < len ? len : newCount;
    if (read > 0) {
        readRing(1, end, read, e.tmp); histPut(e, e.hL, e.tmp, read, false);
        readRing(2, end, read, e.tmp); histPut(e, e.hR, e.tmp, read, true);
        e.histFill = Math.min(HIST, e.histFill + read);
    }
    var start = (e.hw - len + HIST) % HIST, a = Math.min(len, HIST - start);
    e.L.set(e.hL.subarray(start, start + a), 0); e.R.set(e.hR.subarray(start, start + a), 0);
    if (a < len) { e.L.set(e.hL.subarray(0, len - a), a); e.R.set(e.hR.subarray(0, len - a), a); }
}
function histPut(e, h, src, n, advance) {
    var w = e.hw, a = Math.min(n, HIST - w);
    h.set(src.subarray(0, a), w);
    if (a < n) h.set(src.subarray(a, n), 0);
    if (advance) e.hw = (w + n) % HIST;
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
    if (e.stale) {                                       // shown again after a while: start from the current audio
        e.stale = false; e.histFill = 0;
        if (AVG_TAUS[cfg.avgIndex] >= 0) resetAverage(e);
        resetPeak(e);
    }
    if (newCount > 24000) newCount = 24000;
    var len = Math.max(e.n, newCount);
    var end = (idx + 1 - SAFETY + RING) % RING;
    try { readHistory(e, end, len, newCount); } catch (err2) { return; }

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
    if (cfg.skin !== "classic") {                        // newest SCOPE_N sample pairs (decimated x2) for the Signal skin's sigil
        var sc = m.scope || (m.scope = { L: new Float32Array(SCOPE_N), R: new Float32Array(SCOPE_N), n: SCOPE_N }), end = off + count;
        for (i = 0; i < SCOPE_N; i++) { var j = end - (SCOPE_N - i) * 2; if (j < 0) j = 0; sc.L[i] = L[j]; sc.R[i] = R[j]; }
    }
}

// ------------------------------------------------------------------ palette
// Background derived from Live's theme (live_lcd_bg); accent picked per theme
// family by background luminance: dark → Ice, mid → Amber, light → Indigo.
function luma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }

var DEFAULT_BG = [0.08, 0.085, 0.095, 1];
function computePalette(bg) { return SpektraSkins.palette("analyzer", cfg.skin, bg, pal); }   // src/shared/skin-theme.js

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

// Every layer is drawn on its own: an exception in one (bad data, a Max API error) drops only that
// layer for this frame, never leaves a cleared or half-drawn view. The first error is posted.
var paintErr = { n: 0, t: 0 };
function layer(fn, a, b) {
    try { fn(a, b); return true; }
    catch (e) {
        try { mgraphics.new_path(); } catch (e2) { }
        paintErr.n++;
        if (Date.now() - paintErr.t > 10000) { paintErr.t = Date.now(); try { post("Spektra paint error (" + (fn.name || "layer") + "): " + e + "\n"); } catch (e3) { } }
        return false;
    }
}
function paint() {
    var now = Date.now(), ok = true;
    if (cfg.big && now - lastPaint > 1000 && eng) eng.stale = true;   // window just opened: no old average
    lastPaint = now;
    if (cfg.big && viewShown() === false) winTrusted = false;
    if (!pal) pal = computePalette();
    ok = layer(update, now) && ok;

    var sz = mgraphics.size, W = sz[0], H = sz[1];
    var Lo = layout(W, H);
    if (cfg.skin !== "classic" && skinDrawable()) {      // alien skin: it draws background, plot, badges, meters and readout
        ok = layer(function drawSkinLayer() { drawSkin(W, H, now); }) && ok;
        ok = layer(drawLatency, Lo, AlienKit.last) && ok;  // over the skin, where its badges and header end
        var sg = frameSig(Lo);
        idle.frames = sg === idle.sig ? idle.frames + 1 : 0; idle.sig = sg;
        if (idle.frames === 0) idle.idx = -1;
        gate.painted(now, Date.now() - now, !ok);
        return;
    }
    ok = layer(drawBackground, Lo) && ok;
    ok = layer(drawGrid, Lo.plot, Lo) && ok;
    if (eng && eng.hasData) {
        if (eng.frozen) ok = layer(drawFreeze, Lo.plot) && ok;
        ok = layer(drawCurve, Lo.plot) && ok;
        ok = layer(drawPeak, Lo.plot) && ok;
    }
    ok = layer(drawBadges, Lo) && ok;
    if (Lo.big) ok = layer(drawHeader, Lo) && ok;
    ok = layer(drawMeters, Lo.meter, Lo) && ok;
    ok = layer(drawLatency, Lo, ends) && ok;
    if (hover && !overLatency()) ok = layer(drawReadout, Lo.plot, Lo) && ok;
    var sig = frameSig(Lo);
    idle.frames = sig === idle.sig ? idle.frames + 1 : 0; idle.sig = sig;
    if (idle.frames === 0) idle.idx = -1;
    gate.painted(now, Date.now() - now, !ok);
}
// What the frame shows, quantised to half pixels / 0.1 dB: identical signatures = identical frames.
function frameSig(Lo) {
    var h = 7, i, r = Lo.plot;
    var add = function (v) { h = (h * 31 + (isFinite(v) ? Math.round(v * 2) : 99991)) | 0; };
    var lo = cfg.floor - 40;                             // below anything the slope can lift into view
    if (eng && eng.hasData) for (i = 0; i < NPTS; i++) { add(Math.max(lo, eng.dbRaw[i]) * 2); add(Math.max(lo, eng.peakRaw[i]) * 2); }
    if (eng) { var m = eng.meters; for (i = 0; i < 2; i++) { add(Math.max(METER_MIN_DB, amp2db(m.pk[i])) * 5); add(Math.max(METER_MIN_DB, amp2db(m.hold[i])) * 5); add(Math.max(METER_MIN_DB, lin2db(m.ms[i])) * 5); add(m.clip[i]); } add(m.corr * 100); add(eng.frozen ? 1 : 0); }
    add(hover ? hover.x * 2 : -7); add(hover ? hover.y * 2 : -7);
    add(lat.shown.before * 50); add(lat.shown.after * 50); add(lat.shown.names.join().length);
    add(W0(Lo)); add(cfg.floor); add(cfg.slope * 10); add(cfg.chan); add(cfg.fftIndex); add(cfg.avgIndex); add(cfg.smoothIndex);
    return h;
}
function W0(Lo) { return Lo.W * 10000 + Lo.H; }

// Opaque over the whole rectangle, corners included: nothing under the view can show through.
function drawBackground(Lo) {
    rgba(pal.corner); mgraphics.rectangle(0, 0, Lo.W, Lo.H); mgraphics.fill();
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
    ends.x = x; ends.y = y;
}
var ends = { x: 0, y: 0, head: 0 };                      // left end of the badges, right end of the header text
// The latency chip, last, on a solid fill so it reads over any skin: right-aligned in Big View's header, or
// next to the badges in the strip and when the header has no room. Longest wording that fits; tooltip on hover.
function drawLatency(Lo, at) {
    lat.box = null;
    if (!(lat.shown.before > 0)) return;
    var big = Lo.big, ms = fmtMs(lat.shown.before), c = ["Latency before Spektra " + ms, "Latency " + ms, "+" + ms], i = 0;
    mgraphics.select_font_face(FONT_BOLD);
    mgraphics.set_font_size(big ? 10 : 7.5);
    var pad = big ? 6 : 3.5, h = big ? 16 : 11, x0 = Lo.plot.x + 22, x1 = at.x, y = at.y;
    if (big && Lo.W - 8 - at.head - 12 >= textW(c[1]) + pad * 2) { x0 = at.head + 12; x1 = Lo.W - 8; y = 5; }
    while (i < c.length - 1 && x1 - x0 < textW(c[i]) + pad * 2) i++;
    var w = textW(c[i]) + pad * 2, x = x1 - w;
    rgba(mix(pal.bgBot, pal.caution, 0.14), 1); mgraphics.rectangle_rounded(x, y, w, h, 4, 4); mgraphics.fill();
    rgba(pal.caution, 1); text(c[i], x + pad, y + h - (big ? 4.5 : 3));
    lat.box = { x: x, y: y, w: w, h: h };
    if (hover && overLatency()) drawLatencyTip(Lo);
}
function overLatency() { var b = lat.box; return !!b && hover.x >= b.x && hover.x <= b.x + b.w && hover.y >= b.y && hover.y <= b.y + b.h; }
function drawLatencyTip(Lo) {
    var s = lat.shown, big = Lo.big, lh = big ? 15 : 10.5, pad = big ? 8 : 5, b = lat.box, w = 0, i;
    var lines = s.names.slice(0, 5);
    if (s.names.length > 5) lines.push("+ " + (s.names.length - 5) + " more");
    lines.push("Group timing readings for this track can be", "off by up to this much. Spectrum and meters", "are not affected. Move " + (s.names.length > 1 ? "these devices" : "this device") + " after Spektra.");
    if (s.after > 0) lines.push("Latency after Spektra " + fmtMs(s.after) + ": no effect here.");
    mgraphics.select_font_face(FONT); mgraphics.set_font_size(big ? 11 : 8);
    for (i = 0; i < lines.length; i++) w = Math.max(w, textW(lines[i]));
    w = Math.min(w + pad * 2, Lo.W - 4);
    var h = lines.length * lh + pad * 1.6, x = clamp(b.x + b.w - w, 2, Lo.W - w - 2), y = b.y + b.h + 3;
    rgba(pal.bgBot, 0.97); mgraphics.rectangle_rounded(x, y, w, h, 4, 4); mgraphics.fill();
    rgba(pal.caution, 0.6); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 0.5, y + 0.5, w - 1, h - 1, 4, 4); mgraphics.stroke();
    for (i = 0; i < lines.length; i++) { rgba(pal.text, i < Math.min(s.names.length, 6) ? 1 : 0.75); text(lines[i], x + pad, y + pad * 0.6 + lh * (i + 0.8)); }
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
    ends.head = 10 + tw + 14 + textW(s);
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
    // "stereo corr": L vs R waveform correlation (not the Group window's envelope r / wave r)
    var label = big ? "stereo corr" : s;
    text(label, r.x + r.w / 2 - textW(label) / 2, r.y - 3);
    if (big) {
        rgba(pal.label);
        text("\u22121", r.x, r.y + r.h + 10);
        text("+1", r.x + r.w - textW("+1"), r.y + r.h + 10);
        rgba(on ? pal.text : pal.label, on ? 0.9 : 0.5);
        text(s, r.x + r.w / 2 - textW(s) / 2, r.y + r.h + 10);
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
// Mouse movement only marks the view dirty: the draw Task's next tick (<= 33 ms) asks for the redraw.
// (1.1.2 to 1.2.3 asked Max for one on every mouse event; 1.0.x to 1.1.1 drew hover on the tick, as now.)
function onidle(x, y) { if (!hover || hover.x !== x || hover.y !== y) { hover = { x: x, y: y }; if (gate) gate.dirty = true; } }
function onidleout() { if (hover) { hover = null; if (gate) gate.dirty = true; } }
// alt-click: one stats line per view of this device (Spec, Grp, windows), for checking redraw load
function onclick(x, y, but, cmd, shift, capslock, option) {
    if (option) { outlet(0, "stats"); return; }           // the device's buses bring it back to every view, this one included
    resetpeak();
    outlet(0, "resetpeak");
}
function ondrag(x, y) { hover = { x: x, y: y }; if (gate) gate.dirty = true; }

// Exposed for Node unit tests (module is undefined inside Max).
if (typeof module !== "undefined" && module.exports) {
    module.exports = { makeEngine: makeEngine, computePower: computePower, applyAverage: applyAverage,
        smoothToGrid: smoothToGrid, buildGrid: buildGrid, slopeDb: slopeDb, noteName: noteName,
        resetAverage: resetAverage, cfg: cfg, NPTS: NPTS, FFT_SIZES: FFT_SIZES,
        ring: ring, meta: meta, sr: sr, pub: pub, group: group, songbeat: songbeat, init: init,
        publishStep: publishStep, notifydeleted: notifydeleted, grp: grp, active: active, stats: stats,
        lat: lat, latStep: latStep, latency: latency, sumLatency: sumLatency };
}
