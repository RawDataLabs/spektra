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
