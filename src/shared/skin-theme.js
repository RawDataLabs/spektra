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
