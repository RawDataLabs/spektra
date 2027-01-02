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
