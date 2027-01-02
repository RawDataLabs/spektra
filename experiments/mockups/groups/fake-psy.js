/*
 * Mockup-only: a fake 145 BPM psytrance multitrack (key F) that feeds the
 * Spektra Groups publishers, plus the Spektra Pump DSP model (would be gen~
 * in the device). Pure JS (no DOM) so Node tests can drive it too.
 *
 * Arrangement (32-bar loop): 0-3 intro (kick, highs, atmos) · 4-15 main ·
 * 16-23 breakdown (atmos, other) · 24-27 build (highs, atmos, other) · 28-31 drop.
 */
var FakePsy = (function (G) {
    var F1 = 43.6535;   // F1

    function Mix(sr) {
        this.sr = sr || 48000;
        this.p = { bpm: 145, kickTailMs: 125, kickTune: 4, bassTune: -2, bassPhase: 0, atmosStereoSub: true };
        this.pump = { on: true, band: 0, depth: 4, points: [[0, 1], [0.04, 1], [0.22, 0.12], [0.25, 0]] };
        this.pumpGain = 1;
        this.t = 0;               // song time in samples
        // five tracks, no roles: the analysis only ever sees names
        this.roles = ["Kick", "Bass", "Highs", "Atmos", "Other"];
        this.names = { Kick: "Kicks", Bass: "Bass", Highs: "Highs", Atmos: "Atmospherics", Other: "Other" };
        this.pubs = {};
        var self = this;
        this.roles.forEach(function (r) { self.pubs[r] = new G.Publisher(self.names[r], self.sr); });
        this.members = this.roles.map(function (r) { return { id: r, name: self.names[r], pub: self.pubs[r] }; });
        this.k = { ph: 0, lastPh: 2 }; this.b = { ph: 0, prevNote: -1 }; this.a = { ph: new Float64Array(12) }; this.o = { ph: 0, f: 0, seed: 7 };
        this.h = { x1: 0, x2: 0, y: 0 };
        this.pumpF = [G.lowpass(120, this.sr), G.lowpass(120, this.sr)];
        this.pumpBand = 0;
        this.rng = 12345;
        this.blk = {}; this.delays = {}; this.tails = {};
        this.lastBpm = this.p.bpm;
    }
    Mix.prototype.rand = function () { this.rng = (this.rng * 1664525 + 1013904223) >>> 0; return this.rng / 4294967296 * 2 - 1; };
    Mix.prototype.section = function (bar) {
        var b = bar % 32;
        if (b < 4) return { kick: 1, bass: 0, highs: 1, atmos: 0.8, other: 0 };
        if (b < 16) return { kick: 1, bass: 1, highs: 1, atmos: 1, other: 1 };
        if (b < 24) return { kick: 0, bass: 0, highs: 0, atmos: 1.6, other: 0.7 };
        if (b < 28) return { kick: 0, bass: 0, highs: 1, atmos: 1.2, other: 1 };
        return { kick: 1, bass: 1, highs: 1, atmos: 1, other: 1 };
    };
    // Pump gain (linear) at beat phase x for the current curve; y=1 means full depth.
    Mix.prototype.pumpCurve = function (x) {
        var pts = this.pump.points, y = 0;
        if (x <= pts[0][0]) y = pts[0][1];
        else if (x >= pts[pts.length - 1][0]) y = pts[pts.length - 1][1];
        else for (var i = 1; i < pts.length; i++) if (x <= pts[i][0]) {
            var t = (x - pts[i - 1][0]) / (pts[i][0] - pts[i - 1][0] || 1);
            y = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t; break;
        }
        return Math.pow(10, -y * this.pump.depth / 20);
    };
    Mix.prototype.ensure = function (n) {
        if (this.blk.n === n) return this.blk;
        var B = { n: n, phase: new Float64Array(n), beat: new Float64Array(n) };
        this.roles.forEach(function (r) { B[r] = [new Float32Array(n), new Float32Array(n)]; });
        B.bassPre = new Float32Array(n);
        this.blk = B; return B;
    };
    // Render n samples, feed the publishers; returns the block (per-role L/R arrays).
    Mix.prototype.render = function (n) {
        var p = this.p, sr = this.sr, B = this.ensure(n), spb = sr * 60 / p.bpm;
        if (p.bpm !== this.lastBpm) { this.lastBpm = p.bpm; var s = this; this.roles.forEach(function (r) { s.pubs[r].reset(sr); }); }
        if (this.pumpBand !== this.pump.band) {
            this.pumpBand = this.pump.band;
            var fc = [120, 250, 0][this.pump.band] || 120;
            this.pumpF = [G.lowpass(fc, sr), G.lowpass(fc, sr)];
        }
        var fK = F1 * Math.pow(2, p.kickTune / 1200), fB = F1 * Math.pow(2, p.bassTune / 1200);
        var tauK = p.kickTailMs / 1000 / Math.log(1 / 0.063);
        for (var i = 0; i < n; i++) {
            var beatPos = (this.t + i) / spb, beat = Math.floor(beatPos), ph = beatPos - beat, tb = ph * spb / sr;
            var bar = Math.floor(beat / 4), sec = this.section(bar);
            B.phase[i] = ph; B.beat[i] = beat;
            // ---- kick: pitch sweep to the tuned tail + click
            var kick = 0;
            if (sec.kick) {
                if (ph < this.k.lastPh) this.k.ph = 0;
                this.k.lastPh = ph;
                var fk = fK + (230 - fK) * Math.exp(-tb / 0.011);
                this.k.ph += 2 * Math.PI * fk / sr;
                kick = Math.sin(this.k.ph) * Math.exp(-tb / tauK) * 0.7;
                if (tb < 0.002) kick += this.rand() * 0.25 * (1 - tb / 0.002);
            }
            // ---- bass: K-B-B-B, retriggered phase, filtered saw on F1
            var bass = 0, q = Math.floor(ph * 4);
            if (sec.bass && q > 0) {
                var tn = (ph * 4 - q) * spb / 4 / sr;
                var env = (tn < 0.0015 ? tn / 0.0015 : 1) * Math.exp(-tn / 0.06) * (tn < 0.085 ? 1 : Math.max(0, 1 - (tn - 0.085) / 0.006));
                var phb = 2 * Math.PI * fB * tn + p.bassPhase * Math.PI / 180, fenv = Math.exp(-tn / 0.025);
                bass = Math.sin(phb);
                for (var h = 2; h <= 7; h++) bass += Math.sin(phb * h) / h * (0.35 + 0.65 * fenv) * (h > 4 ? fenv : 1);
                bass *= 0.32 * env;
            }
            B.bassPre[i] = bass;
            // ---- Spektra Pump on the bass (band split: low part ducked, rest untouched)
            var g = this.pump.on ? this.pumpCurve(((ph - (this.pump.offset || 0)) % 1 + 1) % 1) : 1, bassOut;
            if (this.pump.band === 2) bassOut = bass * g;
            else { var lo = G.bq(this.pumpF[1], G.bq(this.pumpF[0], bass)); bassOut = (bass - lo) + lo * g; }
            this.pumpGain = g;
            // ---- highs: 16th closed hats + offbeat open hat, stereo
            var hl = 0, hr = 0;
            if (sec.highs) {
                var t16 = (ph * 4 - q) * spb / 4 / sr, w = this.rand();
                var hp = w - 2 * this.h.x1 + this.h.x2; this.h.x2 = this.h.x1; this.h.x1 = w;
                var open = q === 2, amp = (open ? 0.09 : (q % 2 ? 0.05 : 0.03)) * Math.exp(-t16 / (open ? 0.07 : 0.012));
                var pan = q % 2 ? 0.3 : -0.3;
                hl = hp * amp * (1 - pan); hr = hp * amp * (1 + pan);
            }
            // ---- atmos: F minor pad, detuned stereo, ducked by its own sidechain; optional stereo sub
            var al = 0, ar = 0;
            if (sec.atmos) {
                var notes = [87.31, 103.83, 130.81, 155.56, 174.61];
                for (var j = 0; j < notes.length; j++) {
                    var monoLow = !p.atmosStereoSub && notes[j] < 140;   // like Utility "Bass Mono" (crossover slope reaches past 120 Hz)
                    this.a.ph[j] += 2 * Math.PI * notes[j] * 1.003 / sr;
                    this.a.ph[j + 6] = monoLow ? this.a.ph[j] : this.a.ph[j + 6] + 2 * Math.PI * notes[j] * 0.997 / sr;
                    al += Math.sin(this.a.ph[j]) + 0.3 * Math.sin(2 * this.a.ph[j]); ar += Math.sin(this.a.ph[j + 6]) + 0.3 * Math.sin(2 * this.a.ph[j + 6]);
                }
                if (p.atmosStereoSub) {
                    this.a.ph[5] += 2 * Math.PI * F1 / sr; this.a.ph[11] += 2 * Math.PI * F1 * 1.01 / sr;
                    al += 1.6 * Math.sin(this.a.ph[5]); ar += 1.6 * Math.sin(this.a.ph[11]);
                }
                var duck = sec.kick ? 1 - 0.45 * Math.exp(-tb / 0.07) : 1;
                var lvl = 0.018 * sec.atmos * duck;
                al *= lvl; ar *= lvl;
            }
            // ---- other: acid-ish blips on some 16ths
            var ot = 0;
            if (sec.other) {
                var step = beat * 4 + q, on = ((step * 2654435761) >>> 0) % 5 < 2;
                if (on) {
                    var t2 = (ph * 4 - q) * spb / 4 / sr, fo = 349.23 * (1 + (step % 3) * 0.5);
                    this.o.ph += 2 * Math.PI * fo / sr;
                    ot = (Math.sin(this.o.ph) > 0 ? 1 : -1) * 0.035 * Math.exp(-t2 / 0.05) * sec.other;
                }
            }
            B.Kick[0][i] = B.Kick[1][i] = kick;
            B.Bass[0][i] = B.Bass[1][i] = bassOut;
            B.Highs[0][i] = hl; B.Highs[1][i] = hr;
            B.Atmos[0][i] = al; B.Atmos[1][i] = ar;
            B.Other[0][i] = B.Other[1][i] = ot;
        }
        this.t += n;
        var self = this;
        this.roles.forEach(function (r) { var d = self.delayed(r, B[r], n); self.pubs[r].process(d[0], d[1], B.phase, B.beat, n, spb); });
        return B;
    };
    // Latency before Spektra, modelled as a delay of the track's audio against the beat phase.
    Mix.prototype.setLatency = function (role, ms, device) {
        var m = this.members.filter(function (x) { return x.id === role; })[0];
        m.latency = { beforeMs: ms, afterMs: 0, devices: ms > 0 ? [[device || "Limiter", ms, 1]] : [] };
        m.pub.latency = m.latency;
        this.delays[role] = Math.round(ms * this.sr / 1000);
    };
    Mix.prototype.delayed = function (role, ch, n) {
        var d = this.delays[role] || 0;
        if (!d) { delete this.tails[role]; return ch; }
        var old = this.tails[role], tails = [];
        var out = ch.map(function (x, c) {
            var all = new Float32Array(d + n), o = old && old[c];
            if (o) all.set(o.subarray(Math.max(0, o.length - d)), Math.max(0, d - o.length));
            all.set(x, d); tails.push(all.slice(n));
            return all.subarray(0, n);
        });
        this.tails[role] = tails;
        return out;
    };
    Mix.prototype.bar = function () { return Math.floor(this.t / (this.sr * 60 / this.p.bpm) / 4); };

    var PRESETS = {
        "Psy roll": { band: 0, depth: 4, points: [[0, 1], [0.04, 1], [0.22, 0.12], [0.25, 0]] },
        "Psy tight": { band: 0, depth: 8, points: [[0, 1], [0.08, 1], [0.2, 0.1], [0.24, 0]] },
        "Techno pump": { band: 2, depth: 6, points: [[0, 1], [0.02, 1], [0.2, 0.45], [0.45, 0.08], [0.55, 0]] },
        "Rumble swell": { band: 1, depth: 9, points: [[0, 1], [0.05, 1], [0.3, 0.5], [0.6, 0.1], [0.75, 0]] },
        "Hat breathe": { band: 2, depth: 3, points: [[0, 1], [0.02, 1], [0.15, 0.2], [0.22, 0]] },
        "Atmos duck": { band: 2, depth: 5, points: [[0, 1], [0.03, 1], [0.3, 0.3], [0.48, 0]] },
    };
    return { Mix: Mix, PRESETS: PRESETS, F1: F1 };
})(SpektraGroup);

if (typeof module !== "undefined" && module.exports) module.exports = FakePsy;
