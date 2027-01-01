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
