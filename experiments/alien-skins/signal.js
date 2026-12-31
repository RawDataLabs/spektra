/*
 * Synthetic psytrance-ish source for the preview: 145 BPM, kick on every beat,
 * rolling K-B-B-B bass (E1, plucky filter env), offbeat open hat + 16th closed
 * hats, ducked atmos pad, squelchy acid line, a down-zap every 2 bars, pink floor.
 * Writes stereo into a 65536-frame ring, like plugin~ → poke~ in the device.
 */
var SpektraSignal = (function () {
    var RING = 65536;
    function create(sr) {
        sr = sr || 48000;
        var ring = [new Float32Array(RING), new Float32Array(RING)];
        var src = { ring: ring, idx: 0, sr: sr };
        var t = 0, last = 0, seed = 12345;
        var bpm = 145, spb = 60 / bpm, s16 = spb / 4;
        var kickPh = 0, bassPh = 0, leadPh = 0, zapPh = 0;
        var padPh = new Float64Array(8);
        var pad = [164.81, 246.94, 369.99, 392.0];
        var pinkL = [0, 0, 0, 0, 0, 0, 0], pinkR = [0, 0, 0, 0, 0, 0, 0];
        var hpL = [0, 0], hpR = [0, 0];
        var leadNotes = [82.41, 87.31, 98.0, 82.41, 110.0, 82.41, 123.47, 130.81, 82.41, 98.0, 87.31, 164.81, 82.41, 146.83, 110.0, 87.31];
        function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; }
        function pink(st) {
            var w = rnd();
            st[0] = 0.99886 * st[0] + w * 0.0555179; st[1] = 0.99332 * st[1] + w * 0.0750759;
            st[2] = 0.96900 * st[2] + w * 0.1538520; st[3] = 0.86650 * st[3] + w * 0.3104856;
            st[4] = 0.55000 * st[4] + w * 0.5329522; st[5] = -0.7616 * st[5] - w * 0.0168980;
            var o = st[0] + st[1] + st[2] + st[3] + st[4] + st[5] + st[6] + w * 0.5362; st[6] = w * 0.115926;
            return o * 0.11;
        }
        // Band-limited saw through a 2-pole-ish lowpass with resonance bump, by harmonics (Chebyshev sin recursion).
        function sawLP(ph, f0, cutoff, res, nh) {
            var s1 = Math.sin(ph), c2 = 2 * Math.cos(ph), sPrev = 0, sCur = s1, acc = 0;
            for (var h = 1; h <= nh; h++) {
                var fh = f0 * h;
                if (fh > 16000) break;
                var x = fh / cutoff, g = 1 / (1 + x * x * x * x);
                g += res * Math.exp(-(x - 1) * (x - 1) * 18);
                acc += sCur * g / h;
                var sNext = c2 * sCur - sPrev; sPrev = sCur; sCur = sNext;
            }
            return acc;
        }
        function sample() {
            var beat = Math.floor(t / spb), tb = t - beat * spb;
            var q = Math.floor(tb / s16), tq = tb - q * s16;
            var bar = Math.floor(beat / 4), beatInBar = beat % 4;
            // kick
            var kf = 46 + 160 * Math.exp(-tb / 0.016) + 24 * Math.exp(-tb / 0.09);
            kickPh += 2 * Math.PI * kf / sr;
            var kick = Math.tanh(Math.sin(kickPh) * Math.exp(-tb / 0.17) * 1.6) * 0.62;
            kick += rnd() * 0.25 * Math.exp(-tb / 0.0015);
            // rolling bass K-B-B-B
            var bass = 0;
            if (q > 0) {
                var f0 = 41.2;
                if (bar % 4 === 3 && beatInBar === 3) f0 = q === 3 ? 61.74 : 49.0;
                if (q === 3 && beat % 2 === 1) f0 *= 2;
                bassPh += 2 * Math.PI * f0 / sr;
                var cut = 140 + 1500 * Math.exp(-tq / 0.03);
                var env = Math.min(1, tq / 0.002) * Math.exp(-tq / 0.065) * (tq < s16 * 0.92 ? 1 : 0.3);
                bass = Math.tanh(sawLP(bassPh, f0, cut, 0.5, 18) * env * 1.4) * 0.42;
            }
            // hats: offbeat open hat + 16th closed hats (2nd-difference highpassed noise)
            var nL = rnd(), nR = rnd();
            var hL = nL - 2 * hpL[0] + hpL[1]; hpL[1] = hpL[0]; hpL[0] = nL;
            var hR = nR - 2 * hpR[0] + hpR[1]; hpR[1] = hpR[0]; hpR[0] = nR;
            var open = q === 2 ? Math.exp(-tq / 0.055) * 0.11 : 0;
            var closed = Math.exp(-tq / 0.010) * (q % 2 ? 0.05 : 0.035);
            var hatL = hL * (open * 0.8 + closed * (q % 2 ? 0.5 : 1.1));
            var hatR = hR * (open * 1.1 + closed * (q % 2 ? 1.1 : 0.5));
            // atmos pad: detuned chord, ducked by kick, slow swell
            var duck = 1 - 0.85 * Math.exp(-tb / 0.12);
            var padL = 0, padR = 0;
            for (var i = 0; i < 4; i++) {
                padPh[i] += 2 * Math.PI * pad[i] / sr; padPh[i + 4] += 2 * Math.PI * pad[i] * 1.006 / sr;
                padL += Math.sin(padPh[i]) + 0.35 * Math.sin(2 * padPh[i]) + 0.15 * Math.sin(3 * padPh[i]);
                padR += Math.sin(padPh[i + 4]) + 0.35 * Math.sin(2 * padPh[i + 4]) + 0.15 * Math.sin(3 * padPh[i + 4]);
            }
            var swell = 0.02 * duck * (0.6 + 0.4 * Math.sin(2 * Math.PI * t / (spb * 16)));
            padL *= swell; padR *= swell;
            // acid line: 16ths, resonant cutoff sweep over 4 bars, ping-pong pan
            var n16 = beat * 4 + q;
            var lf = leadNotes[n16 % 16];
            leadPh += 2 * Math.PI * lf / sr;
            var sweep = 0.5 - 0.5 * Math.cos(2 * Math.PI * t / (spb * 16));
            var lcut = 300 + 3400 * sweep * (0.55 + 0.45 * Math.exp(-tq / 0.04));
            var lenv = Math.min(1, tq / 0.003) * Math.exp(-tq / 0.09) * (bar % 2 === 1 || q !== 0 ? 1 : 0.4);
            var lead = sawLP(leadPh, lf, lcut, 1.6, 40) * lenv * 0.07 * duck;
            var pan = 0.5 + 0.4 * Math.sin(n16 * 1.7);
            // zap down-sweep on the last beat of every 2nd bar
            var zap = 0;
            if (bar % 2 === 1 && beatInBar === 3) {
                var zf = 9000 * Math.exp(-tb / 0.08) + 250;
                zapPh += 2 * Math.PI * zf / sr;
                zap = Math.sin(zapPh) * 0.06 * Math.exp(-tb / 0.25);
            }
            var floorL = pink(pinkL) * 0.010, floorR = pink(pinkR) * 0.010;
            var mono = kick + bass;
            var L = (mono + padL + hatL + lead * (1 - pan) * 1.4 + zap + floorL) * 0.6;
            var R = (mono + padR + hatR + lead * pan * 1.4 - zap * 0.6 + floorR) * 0.6;
            t += 1 / sr;
            return [L, R];
        }
        // Generate audio for the wall-clock time elapsed since the last call (capped).
        src.pump = function (nowMs) {
            if (!last) last = nowMs - 120;
            var n = Math.min(Math.round((nowMs - last) / 1000 * sr), sr / 4);
            last = nowMs;
            src.render(n);
        };
        src.render = function (n) {
            while (n-- > 0) {
                var s = sample();
                ring[0][src.idx] = s[0]; ring[1][src.idx] = s[1];
                src.idx = (src.idx + 1) % RING;
            }
        };
        src.time = function () { return t; };
        return src;
    }
    return { create: create };
})();
