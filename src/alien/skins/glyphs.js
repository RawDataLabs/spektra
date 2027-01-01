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
