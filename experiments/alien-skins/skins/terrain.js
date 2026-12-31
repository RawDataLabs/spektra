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
