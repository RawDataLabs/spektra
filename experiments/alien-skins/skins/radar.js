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
