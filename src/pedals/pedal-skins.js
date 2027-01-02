/*
 * Spektra XenoPineal: the four Pedals-only skins. Each draws the pedals as stompbox enclosures with its own material,
 * knobs, LEDs, footswitches, lettering and Trip pedal, over its own background. Procedural mgraphics only.
 *
 *   psychedelic   liquid oil-light swirls, rainbow interference, a kaleidoscope behind the board; jewel LEDs;
 *                 the swirl breathes with Trip and the beat
 *   tek           brushed and rusted steel, rivets, hazard stripes, stencil labels, 7-segment readouts, toggle
 *                 footswitches; a short strobe on the beat
 *   rave          chrome and holographic foil, neon edges, spiked knobs, a laser grid; reflections shift with Trip
 *   newage        glass pedals with inner light, flower-of-life and Metatron lines, aurora gradients, chakra LEDs
 *
 * env = { t (seconds, frozen in Calm), beat (song beats, 0 in Calm), trip 0-1, calm, big, sc }.
 * Dark / mid / light variants follow Live's theme (the Classic palette's family). Labels and values keep the
 * palette's contrast-checked text colour and get a backing plate where the material is busy.
 */
var PedalSkins = (function () {
    var IDS = ["psychedelic", "tek", "rave", "newage"], LABELS = { psychedelic: "Psychedelic", tek: "Tek Industrial", rave: "Rave Metal", newage: "New Age" };
    var PI = Math.PI, TAU = Math.PI * 2;
    var g0 = function () { return mgraphics; };
    function has(id) { return IDS.indexOf(id) >= 0; }
    function hsv(h, s, v) {
        h = ((h % 1) + 1) % 1; var i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), u = v * (1 - (1 - f) * s);
        return [[v, u, p], [q, v, p], [p, v, u], [p, q, v], [u, p, v], [v, p, q]][i % 6].concat([1]);
    }
    function col(c, a) { mgraphics.set_source_rgba(c[0], c[1], c[2], a === undefined ? (c[3] === undefined ? 1 : c[3]) : a); }
    function lin(x0, y0, x1, y1, stops) { var gr = mgraphics.pattern_create_linear(x0, y0, x1, y1); stops.forEach(function (s) { gr.add_color_stop_rgba(s[0], s[1][0], s[1][1], s[1][2], s[2] === undefined ? 1 : s[2]); }); mgraphics.set_source(gr); }
    function rad(x, y, r0, r1, stops) { var gr = mgraphics.pattern_create_radial(x, y, r0, x, y, r1); stops.forEach(function (s) { gr.add_color_stop_rgba(s[0], s[1][0], s[1][1], s[1][2], s[2] === undefined ? 1 : s[2]); }); mgraphics.set_source(gr); }
    function rrect(x, y, w, h, r) { mgraphics.rectangle_rounded(x, y, w, h, r * 2, r * 2); }
    function hash(a, b) { return AlienKit.hash(a | 0, b | 0, 91); }
    var CHAKRA = [[0.95, 0.2, 0.25], [1.0, 0.55, 0.15], [1.0, 0.85, 0.2], [0.3, 0.9, 0.45], [0.25, 0.65, 1.0], [0.35, 0.35, 0.95], [0.7, 0.4, 1.0], [1.0, 0.45, 0.85], [0.95, 0.95, 1.0]];

    // ------------------------------------------------ palettes (the Classic palette's keys, new colours)
    var SCHEMES = {
        psychedelic: { dark: { top: [0.10, 0.02, 0.16], bot: [0.02, 0.0, 0.05], accent: [1.0, 0.45, 0.9], text: [0.98, 0.93, 1.0], ghost: [0.3, 1.0, 0.85] },
                       mid: { top: [0.30, 0.16, 0.38], bot: [0.14, 0.06, 0.2], accent: [1.0, 0.6, 0.25], text: [1.0, 0.97, 0.92], ghost: [0.45, 1.0, 0.9] },
                       light: { top: [1.0, 0.92, 0.98], bot: [0.93, 0.86, 1.0], accent: [0.6, 0.05, 0.55], text: [0.18, 0.05, 0.22], ghost: [0.0, 0.45, 0.5] } },
        tek: { dark: { top: [0.13, 0.135, 0.14], bot: [0.05, 0.05, 0.055], accent: [1.0, 0.6, 0.1], text: [0.9, 0.9, 0.88], ghost: [1.0, 0.85, 0.15] },
               mid: { top: [0.42, 0.42, 0.41], bot: [0.24, 0.24, 0.24], accent: [1.0, 0.62, 0.12], text: [0.97, 0.96, 0.93], ghost: [1.0, 0.88, 0.2] },
               light: { top: [0.86, 0.86, 0.84], bot: [0.72, 0.72, 0.7], accent: [0.75, 0.32, 0.0], text: [0.12, 0.12, 0.12], ghost: [0.55, 0.38, 0.0] } },
        rave: { dark: { top: [0.02, 0.0, 0.06], bot: [0.0, 0.0, 0.0], accent: [0.2, 1.0, 1.0], text: [0.95, 0.98, 1.0], ghost: [1.0, 0.2, 0.85] },
                mid: { top: [0.18, 0.12, 0.28], bot: [0.07, 0.05, 0.12], accent: [0.35, 1.0, 1.0], text: [1.0, 1.0, 1.0], ghost: [1.0, 0.35, 0.9] },
                light: { top: [0.92, 0.94, 0.98], bot: [0.8, 0.83, 0.9], accent: [0.0, 0.42, 0.62], text: [0.08, 0.08, 0.14], ghost: [0.7, 0.0, 0.55] } },
        newage: { dark: { top: [0.03, 0.07, 0.12], bot: [0.0, 0.02, 0.05], accent: [0.6, 0.95, 1.0], text: [0.92, 0.97, 1.0], ghost: [1.0, 0.8, 0.95] },
                  mid: { top: [0.24, 0.32, 0.42], bot: [0.12, 0.16, 0.24], accent: [0.7, 1.0, 1.0], text: [0.98, 1.0, 1.0], ghost: [1.0, 0.85, 0.95] },
                  light: { top: [0.95, 0.97, 1.0], bot: [0.85, 0.9, 0.98], accent: [0.15, 0.4, 0.65], text: [0.1, 0.15, 0.28], ghost: [0.55, 0.2, 0.5] } }
    };
    function palette(id, base) {
        var fam = base.family || (base.dark ? "dark" : "light"), C = SCHEMES[id][fam] || SCHEMES[id].dark, p = {}, k;
        for (k in base) p[k] = base[k];
        var m = function (c) { return [c[0], c[1], c[2], 1]; };
        p.bgTop = m(C.top); p.bgBot = m(C.bot); p.dark = fam !== "light";
        var ref = SpektraSkins.mix(p.bgTop, p.bgBot, 0.5);
        p.text = SpektraSkins.fix(m(C.text), ref, p.dark, 7);
        p.accent = SpektraSkins.fix(m(C.accent), ref, p.dark, 3.2); p.ghost = SpektraSkins.fix(m(C.ghost), ref, p.dark, 3.2);
        p.grid = [p.text[0], p.text[1], p.text[2], p.dark ? 0.08 : 0.12]; p.gridMajor = [p.text[0], p.text[1], p.text[2], p.dark ? 0.16 : 0.22];
        p.label = [p.text[0], p.text[1], p.text[2], 0.6];
        p.corner = SpektraSkins.mix(base.corner || p.bgBot, p.bgBot, 0.5); p.ref = ref; p.pedalSkin = id; p.family = fam;
        delete p.decor;
        return p;
    }

    // ------------------------------------------------ backgrounds (whole view)
    function background(P, W, H, env) {
        var g = g0(), id = P.pedalSkin, t = env.t, tr = env.trip, bp = env.calm ? 0 : (env.beat % 1);
        lin(0, 0, 0, H, [[0, P.bgTop], [1, P.bgBot]]); g.rectangle(0, 0, W, H); g.fill();
        var a = P.dark ? 1 : 0.55;
        if (id === "psychedelic") {
            var breath = 1 + 0.06 * Math.cos(bp * TAU) + tr * 0.25;
            for (var i = 0; i < 6; i++) {                           // oil-light blobs drifting and changing hue
                var u = t * (0.05 + tr * 0.1) + i * 0.17, x = W * (0.5 + 0.45 * Math.sin(u * 1.3 + i * 2.1)), y = H * (0.5 + 0.4 * Math.cos(u * 0.9 + i * 1.7)), r = Math.max(W, H) * (0.22 + 0.08 * Math.sin(u + i)) * breath;
                var c = hsv(i / 6 + t * 0.02, 0.8, 1);
                rad(x, y, 0, r, [[0, c, 0.28 * a], [0.6, c, 0.08 * a], [1, c, 0]]); g.arc(x, y, r, 0, TAU); g.fill();
            }
            var cx = W / 2, cy = H / 2, R = Math.max(W, H) * 0.55 * breath, n = 12, rot = t * 0.05 + tr * 0.6;   // kaleidoscope petals
            g.set_line_width(env.big ? 1.6 : 1.1);
            for (var k = 0; k < n; k++) {
                var th = rot + k * TAU / n, th2 = th + TAU / n * 0.5, c2 = hsv(k / n + t * 0.03, 0.7, 1);
                g.move_to(cx, cy); g.curve_to(cx + Math.cos(th) * R * 0.5, cy + Math.sin(th) * R * 0.5, cx + Math.cos(th2) * R * 0.9, cy + Math.sin(th2) * R * 0.9, cx + Math.cos(th + 0.3) * R, cy + Math.sin(th + 0.3) * R);
                col(c2, 0.12 * a); g.stroke();
            }
            for (var rr2 = 1; rr2 <= 5; rr2++) { var rc = R * rr2 / 5 * (0.8 + 0.2 * Math.sin(t * 0.3 + rr2)); col(hsv(rr2 / 5 + t * 0.05, 0.6, 1), 0.07 * a); g.arc(cx, cy, rc, 0, TAU); g.stroke(); }
            g.set_line_width(1);
        } else if (id === "tek") {
            col(P.dark ? [1, 1, 1] : [0, 0, 0], P.dark ? 0.035 : 0.05);                      // brushed steel
            for (var yy = 1; yy < H; yy += 2.3) { g.move_to(0, yy); g.line_to(W, yy + 0.4 * Math.sin(yy)); }
            g.set_line_width(0.6); g.stroke(); g.set_line_width(1);
            for (var rb = 0; rb < 7; rb++) { var hx = hash(rb, 3) * W, hy = hash(rb, 5) * H, hr = 30 + hash(rb, 7) * 80; rad(hx, hy, 0, hr, [[0, [0.45, 0.2, 0.06], 0.18 * a], [1, [0.45, 0.2, 0.06], 0]]); g.arc(hx, hy, hr, 0, TAU); g.fill(); }
            hazard(0, 0, W, env.big ? 6 : 3, P);
            hazard(0, H - (env.big ? 6 : 3), W, env.big ? 6 : 3, P);
        } else if (id === "rave") {
            var hz = H * 0.42, sp = (env.calm ? 0 : env.beat * 0.25) % 1;                     // laser grid to a horizon
            g.set_line_width(1);
            for (var li = 0; li < 14; li++) { var f = (li + sp) / 14, yl = hz + (H - hz) * f * f; g.move_to(0, yl); g.line_to(W, yl); }
            col(P.ghost, 0.16 * a); g.stroke();
            for (var vi = -12; vi <= 12; vi++) { g.move_to(W / 2 + vi * W / 24, hz); g.line_to(W / 2 + vi * W / 5, H); }
            col(P.accent, 0.13 * a); g.stroke();
            lin(0, hz - 30, 0, hz + 8, [[0, P.ghost, 0], [1, P.ghost, 0.18 * a]]); g.rectangle(0, hz - 30, W, 38); g.fill();
            var sx = ((t * 0.08 + tr * 0.7) % 1.4 - 0.2) * W;                                  // a chrome reflection sweeping
            lin(sx - 60, 0, sx + 60, 0, [[0, [1, 1, 1], 0], [0.5, [1, 1, 1], 0.07 * a], [1, [1, 1, 1], 0]]); g.rectangle(sx - 60, 0, 120, H); g.fill();
        } else if (id === "newage") {
            for (var bnd = 0; bnd < 3; bnd++) {                                                // aurora bands
                var c3 = [[0.3, 1.0, 0.8], [0.6, 0.45, 1.0], [1.0, 0.55, 0.8]][bnd], y0 = H * (0.25 + bnd * 0.22);
                g.move_to(0, y0);
                for (var xs = 0; xs <= 8; xs++) { var xx = W * xs / 8; g.line_to(xx, y0 + Math.sin(xs * 0.9 + t * 0.35 + bnd) * H * 0.08); }
                g.line_to(W, y0 + H * 0.3); g.line_to(0, y0 + H * 0.3); g.close_path();
                lin(0, y0 - H * 0.1, 0, y0 + H * 0.3, [[0, c3, 0], [0.4, c3, 0.13 * a], [1, c3, 0]]); g.fill();
            }
            var s = env.big ? 34 : 22, cxn = W / 2, cyn = H / 2;                                // flower of life + Metatron lines
            g.set_line_width(0.8);
            for (var q = -3; q <= 3; q++) for (var rr = -2; rr <= 2; rr++) { var px = cxn + (q + (rr % 2 ? 0.5 : 0)) * s, py = cyn + rr * s * 0.866; g.move_to(px + s, py); g.arc(px, py, s, 0, TAU); }
            col(P.accent, 0.07 * a); g.stroke();
            var pts = []; for (var m = 0; m < 6; m++) pts.push([cxn + Math.cos(m * PI / 3 + t * 0.02) * s * 2, cyn + Math.sin(m * PI / 3 + t * 0.02) * s * 2]);
            pts.forEach(function (p1) { pts.forEach(function (p2) { g.move_to(p1[0], p1[1]); g.line_to(p2[0], p2[1]); }); });
            col(P.ghost, 0.06 * a); g.stroke(); g.set_line_width(1);
        }
    }
    function hazard(x, y, w, h, P) {
        var g = g0(); col([0.95, 0.75, 0.05], 0.9); g.rectangle(x, y, w, h); g.fill();
        for (var k = -h; k < w; k += h * 2.2) { g.move_to(x + k, y + h); g.line_to(x + k + h, y); g.line_to(x + k + h * 2.1, y); g.line_to(x + k + h * 1.1, y + h); g.close_path(); }
        col([0.08, 0.08, 0.08], 0.95); g.fill();
    }
    // a short strobe on every beat (not in Calm), after everything
    function post(P, W, H, env) {
        var g = g0();
        if (P.pedalSkin === "tek" && !env.calm) { var f = env.beat % 1; if (f < 0.12) { col([1, 1, 1], (0.12 - f) * (P.dark ? 0.5 : 0.35)); g.rectangle(0, 0, W, H); g.fill(); } }
        if (P.pedalSkin === "rave") { col(P.accent, 0.5); g.rectangle(0, 0, W, 1); g.fill(); col(P.ghost, 0.5); g.rectangle(0, H - 1, W, 1); g.fill(); }
    }

    // ------------------------------------------------ enclosures
    function body(P, r, pid, idx, on, alpha, env, hue) {
        var g = g0(), id = P.pedalSkin, x = r.x, y = r.y, w = r.w, h = r.h, sc = env.sc, a = alpha;
        if (id === "psychedelic") {
            rrect(x, y, w, h, 6 * sc); lin(x, y, x, y + h, [[0, [0.08, 0.03, 0.12]], [1, [0.02, 0.0, 0.04]]]); if (!P.dark) lin(x, y, x, y + h, [[0, [1, 0.97, 1]], [1, [0.93, 0.88, 0.98]]]); g.fill();
            var ph = env.t * 0.05 + idx * 0.11;                                           // rainbow interference
            rrect(x, y, w, h, 6 * sc); lin(x, y, x + w, y + h, [[0, hsv(ph, 0.9, 1), 0.3 * a], [0.25, hsv(ph + 0.2, 0.9, 1), 0.15 * a], [0.5, hsv(ph + 0.4, 0.9, 1), 0.28 * a], [0.75, hsv(ph + 0.6, 0.9, 1), 0.15 * a], [1, hsv(ph + 0.8, 0.9, 1), 0.3 * a]]); g.fill();
            for (var k = 0; k < 4; k++) { col(hsv(ph + k * 0.25, 0.8, 1), 0.18 * a); g.set_line_width(1); g.arc(x + w / 2, y + h * 0.58, w * (0.2 + k * 0.12) * (1 + 0.04 * Math.sin(env.t + k)), 0, TAU); g.stroke(); }
            rrect(x + 2, y + 2, w - 4, h * 0.25, 5 * sc); lin(x, y, x, y + h * 0.25, [[0, [1, 1, 1], 0.2 * a], [1, [1, 1, 1], 0]]); g.fill();
            rrect(x + 0.5, y + 0.5, w - 1, h - 1, 6 * sc); col(hsv(ph + 0.5, 0.7, 1), (on ? 0.9 : 0.35) * a); g.set_line_width(1.5); g.stroke(); g.set_line_width(1);
        } else if (id === "tek") {
            var lo = P.dark ? [0.2, 0.205, 0.21] : [0.78, 0.78, 0.77], hi = P.dark ? [0.36, 0.365, 0.37] : [0.93, 0.93, 0.92];
            g.rectangle(x, y, w, h); lin(x, y, x + w, y + h, [[0, hi], [0.5, lo], [1, hi]]); g.fill();
            col(P.dark ? [1, 1, 1] : [0, 0, 0], 0.05); for (var yy = y + 1; yy < y + h; yy += 1.8) { g.move_to(x, yy); g.line_to(x + w, yy); } g.set_line_width(0.5); g.stroke(); g.set_line_width(1);
            for (var q = 0; q < 2; q++) { var rx = x + hash(idx, q) * w, ry = y + h * (0.3 + hash(idx, q + 7) * 0.6), rr = 8 + hash(idx, q + 3) * 18; rad(rx, ry, 0, rr, [[0, [0.5, 0.22, 0.05], 0.55 * a], [0.7, [0.35, 0.15, 0.05], 0.25 * a], [1, [0.35, 0.15, 0.05], 0]]); g.arc(rx, ry, rr, 0, TAU); g.fill(); }
            hazard(x, y + h - 4 * sc, w, 4 * sc, P);
            [[x + 4, y + 4], [x + w - 4, y + 4], [x + 4, y + h - 9 * sc], [x + w - 4, y + h - 9 * sc]].forEach(function (c) { rad(c[0] - 0.5, c[1] - 0.5, 0, 2.2 * sc, [[0, [0.95, 0.95, 0.95]], [1, [0.35, 0.35, 0.35]]]); g.arc(c[0], c[1], 2.2 * sc, 0, TAU); g.fill(); });
            g.rectangle(x + 0.5, y + 0.5, w - 1, h - 1); col([0, 0, 0], 0.55); g.stroke();
            col(hue, on ? 0.95 : 0.25); g.rectangle(x + 8, y + 1, w - 16, 2 * sc); g.fill();
        } else if (id === "rave") {
            rrect(x, y, w, h, 3 * sc);
            lin(x, y, x, y + h, P.dark ? [[0, [0.75, 0.78, 0.82]], [0.18, [0.25, 0.27, 0.3]], [0.5, [0.55, 0.58, 0.62]], [0.52, [0.12, 0.13, 0.15]], [1, [0.35, 0.37, 0.42]]]
                                       : [[0, [1, 1, 1]], [0.2, [0.7, 0.73, 0.78]], [0.5, [0.95, 0.96, 0.98]], [0.52, [0.62, 0.65, 0.7]], [1, [0.86, 0.88, 0.92]]]); g.fill();
            var sh = (env.t * 0.1 + env.trip * 1.5 + idx * 0.13) % 1;                         // holographic foil
            rrect(x, y, w, h, 3 * sc); lin(x, y, x + w, y + h * 0.6, [[0, hsv(sh, 0.7, 1), 0.0], [0.3, hsv(sh + 0.3, 0.8, 1), 0.22 * a], [0.6, hsv(sh + 0.6, 0.8, 1), 0.1 * a], [1, hsv(sh + 0.9, 0.7, 1), 0.2 * a]]); g.fill();
            col([1, 1, 1], 0.08); for (var d = -h; d < w; d += 5) { g.move_to(x + d, y + h); g.line_to(x + d + h * 0.5, y); } g.stroke();
            for (var gl = 0; gl < 2; gl++) { rrect(x + 0.5, y + 0.5, w - 1, h - 1, 3 * sc); col(hue, (on ? [0.25, 1][gl] : [0.08, 0.3][gl]) * a); g.set_line_width([4, 1.2][gl]); g.stroke(); }
            g.set_line_width(1);
        } else if (id === "newage") {
            rrect(x, y, w, h, 10 * sc); lin(x, y, x, y + h, [[0, P.dark ? [0.5, 0.7, 0.85] : [1, 1, 1], P.dark ? 0.16 : 0.6], [1, P.dark ? [0.2, 0.3, 0.5] : [0.85, 0.9, 1], P.dark ? 0.08 : 0.45]]); g.fill();
            var cx = x + w / 2, cy = y + h * 0.55;
            rad(cx, cy, 0, w * 0.7, [[0, hue, (on ? 0.35 : 0.1) * a], [1, hue, 0]]); rrect(x, y, w, h, 10 * sc); g.fill();   // inner light
            var s = w * 0.16; g.set_line_width(0.8);                                          // seed of life
            g.move_to(cx + s, cy); g.arc(cx, cy, s, 0, TAU);
            for (var m = 0; m < 6; m++) { var px = cx + Math.cos(m * PI / 3) * s, py = cy + Math.sin(m * PI / 3) * s; g.move_to(px + s, py); g.arc(px, py, s, 0, TAU); }
            col(hue, 0.22 * a); g.stroke(); g.set_line_width(1);
            rrect(x + 0.5, y + 0.5, w - 1, h - 1, 10 * sc); col(P.dark ? [0.85, 0.95, 1] : [0.3, 0.45, 0.7], (on ? 0.7 : 0.35) * a); g.stroke();
            rrect(x + 3, y + 3, w - 6, h * 0.18, 8 * sc); lin(x, y, x, y + h * 0.2, [[0, [1, 1, 1], 0.25 * a], [1, [1, 1, 1], 0]]); g.fill();
        }
    }
    // backing plate for text on busy materials
    function plate(P, x, y, w, h) {
        var g = g0(); if (P.pedalSkin === "tek") return;
        rrect(x, y, w, h, Math.min(4, h / 2)); col(P.dark ? [0, 0, 0] : [1, 1, 1], P.dark ? 0.5 : 0.6); g.fill();
    }
    // pedal name lettering
    function label(P, s, x, y, size, c, a, env) {
        var g = g0(), id = P.pedalSkin;
        if (id === "tek") {
            s = s.toUpperCase(); txt(s, x, y, size, true, P.dark ? [0.95, 0.93, 0.85] : [0.1, 0.1, 0.1], a);
            font(size, true); var w = tw(s); col(P.dark ? [0.28, 0.285, 0.29] : [0.86, 0.86, 0.85], a);   // stencil bridges
            for (var k = 1; k < s.length; k++) g.rectangle(x + w * k / s.length - 0.6, y - size * 0.75, 1.1, size * 0.8);
            g.fill();
        } else if (id === "rave") {
            s = s.toUpperCase(); for (var gl = 0; gl < 2; gl++) txt(s, x + (gl ? 0 : 0.8), y + (gl ? 0 : 0.8), size, true, gl ? P.text : P.ghost, gl ? a : 0.6 * a);
        } else if (id === "psychedelic") {
            txt(s, x - 0.9, y, size, true, [1, 0.2, 0.6], 0.55 * a); txt(s, x + 0.9, y, size, true, [0.2, 0.9, 1], 0.55 * a); txt(s, x, y, size, true, P.text, a);
        } else { txt(s, x, y + 0.5, size, true, P.accent, 0.35 * a); txt(s, x, y, size, true, P.text, a); }
    }
    // ------------------------------------------------ knobs, LEDs, footswitches
    function knob(P, cx, cy, r, u, ue, hue, on, env) {
        var g = g0(), id = P.pedalSkin, a0 = 0.75 * PI, a1 = 2.25 * PI, a = a0 + (a1 - a0) * u, ae = a0 + (a1 - a0) * ue;
        g.new_path();
        if (id === "psychedelic") {
            rad(cx - r * 0.3, cy - r * 0.3, 0, r, [[0, [1, 1, 1], 0.9], [0.35, hue, 0.95], [1, [0.1, 0.0, 0.15], 1]]); g.arc(cx, cy, r * 0.78, 0, TAU); g.fill();
            for (var k = 0; k < 6; k++) { var s = a0 + (a - a0) * k / 6, e = a0 + (a - a0) * (k + 1) / 6; col(hsv(k / 6 + env.t * 0.05, 0.9, 1), on ? 1 : 0.4); g.set_line_width(Math.max(1.6, r * 0.2)); g.arc(cx, cy, r, s, Math.max(s + 0.001, e)); g.stroke(); }
        } else if (id === "tek") {
            var n = 18; g.move_to(cx + r, cy);
            for (var i = 0; i <= n * 2; i++) { var th = i * PI / n, rr = i % 2 ? r * 0.82 : r * 0.95; g.line_to(cx + Math.cos(th) * rr, cy + Math.sin(th) * rr); }
            g.close_path(); rad(cx - r * 0.3, cy - r * 0.3, 0, r, [[0, [0.85, 0.85, 0.85]], [1, [0.22, 0.22, 0.23]]]); g.fill();
            col([0, 0, 0], 0.6); g.set_line_width(1.2); g.arc(cx, cy, r + 2.5, a0, a1); g.stroke();
            col(hue, on ? 1 : 0.4); g.set_line_width(Math.max(1.5, r * 0.18)); g.arc(cx, cy, r + 2.5, a0, Math.max(a0 + 0.001, a)); g.stroke();
        } else if (id === "rave") {
            var sp = 10; g.move_to(cx + r, cy);
            for (var j = 0; j <= sp * 2; j++) { var t2 = j * PI / sp + a, r2 = j % 2 ? r * 0.6 : r * 1.02; g.line_to(cx + Math.cos(t2) * r2, cy + Math.sin(t2) * r2); }
            g.close_path(); lin(cx, cy - r, cx, cy + r, [[0, [0.95, 0.97, 1]], [0.5, [0.3, 0.32, 0.36]], [1, [0.75, 0.78, 0.82]]]); g.fill();
            for (var gl = 0; gl < 2; gl++) { col(hue, (on ? [0.25, 1][gl] : [0.1, 0.4][gl])); g.set_line_width([Math.max(4, r * 0.45), Math.max(1.4, r * 0.16)][gl]); g.arc(cx, cy, r + 3, a0, Math.max(a0 + 0.001, a)); g.stroke(); }
        } else if (id === "newage") {
            g.move_to(cx + Math.cos(-PI / 2) * r, cy + Math.sin(-PI / 2) * r);
            for (var f = 1; f <= 6; f++) g.line_to(cx + Math.cos(-PI / 2 + f * PI / 3) * r, cy + Math.sin(-PI / 2 + f * PI / 3) * r);
            g.close_path(); lin(cx - r, cy - r, cx + r, cy + r, [[0, [1, 1, 1], P.dark ? 0.35 : 0.8], [1, hue, P.dark ? 0.35 : 0.45]]); g.fill();
            for (var f2 = 0; f2 < 6; f2++) { g.move_to(cx, cy); g.line_to(cx + Math.cos(-PI / 2 + f2 * PI / 3) * r, cy + Math.sin(-PI / 2 + f2 * PI / 3) * r); }
            col(P.dark ? [1, 1, 1] : [0.2, 0.3, 0.5], 0.25); g.set_line_width(0.7); g.stroke();
            col(hue, on ? 0.95 : 0.35); g.set_line_width(Math.max(1.5, r * 0.16)); g.arc(cx, cy, r + 2.5, a0, Math.max(a0 + 0.001, a)); g.stroke();
        }
        if (Math.abs(ue - u) > 0.004) { g.set_line_width(Math.max(1, r * 0.1)); col(P.ghost, 0.95); g.arc(cx, cy, r + Math.max(4.5, r * 0.4), Math.min(a, ae), Math.max(a, ae)); g.stroke(); }
        g.set_line_width(Math.max(1.4, r * 0.15)); g.set_line_cap("round");
        col(id === "tek" ? [1, 0.55, 0.1] : (P.dark || id === "rave" ? [1, 1, 1] : [0.1, 0.1, 0.15]), on ? 1 : 0.5);
        g.move_to(cx + Math.cos(a) * r * 0.2, cy + Math.sin(a) * r * 0.2); g.line_to(cx + Math.cos(a) * r * 0.8, cy + Math.sin(a) * r * 0.8); g.stroke();
        g.set_line_cap("butt"); g.set_line_width(1);
    }
    function led(P, x, y, r, hue, on, blink, env, idx) {
        var g = g0(), id = P.pedalSkin, c = id === "newage" ? CHAKRA[idx % CHAKRA.length].concat([1]) : hue, lv = on ? (blink ? 0.5 + 0.5 * Math.sin(env.t * 14) : 1) : 0;
        if (id === "tek") {
            g.rectangle(x - r, y - r, r * 2, r * 2); col([0.08, 0.08, 0.08]); g.fill();
            g.rectangle(x - r + 1, y - r + 1, r * 2 - 2, r * 2 - 2); col(on ? [1, 0.55, 0.1] : [0.3, 0.18, 0.08], on ? lv : 1); g.fill();
            if (on) { col([1, 0.55, 0.1], 0.25 * lv); g.rectangle(x - r * 2, y - r * 2, r * 4, r * 4); g.fill(); }
            return;
        }
        if (on) { rad(x, y, 0, r * 3.2, [[0, c, 0.6 * lv], [1, c, 0]]); g.arc(x, y, r * 3.2, 0, TAU); g.fill(); }
        rad(x - r * 0.35, y - r * 0.35, 0, r * 1.2, on ? [[0, [1, 1, 1], lv], [0.45, c, lv], [1, SpektraSkins.mix(c, [0, 0, 0, 1], 0.5), 1]] : [[0, [0.5, 0.5, 0.55]], [1, [0.12, 0.12, 0.15]]]);
        if (id === "newage") { g.move_to(x, y - r * 1.3); g.line_to(x + r, y); g.line_to(x, y + r * 1.3); g.line_to(x - r, y); g.close_path(); g.fill(); }
        else { g.arc(x, y, r, 0, TAU); g.fill(); }
        if (!on) { col([1, 1, 1], 0.35); g.set_line_width(0.8); g.arc(x, y, r, 0, TAU); g.stroke(); g.set_line_width(1); }
    }
    function foot(P, x, y, r, hue, on, pressed, env) {
        var g = g0(), id = P.pedalSkin, k = pressed ? 0.88 : 1;
        if (id === "tek") {                                                                 // toggle switch: plate, nut, bat lever
            rrect(x - r * 1.1, y - r * 0.9, r * 2.2, r * 1.8, 2); col([0.12, 0.12, 0.13]); g.fill();
            rad(x, y, 0, r * 0.55, [[0, [0.9, 0.9, 0.9]], [1, [0.35, 0.35, 0.36]]]); g.arc(x, y, r * 0.55, 0, TAU); g.fill();
            var ang = on ? -PI / 2 - 0.5 : -PI / 2 + 0.5, lx = x + Math.cos(ang) * r * 1.0, ly = y + Math.sin(ang) * r * 0.95;
            g.set_line_cap("round"); g.set_line_width(r * 0.36); col([0.75, 0.76, 0.78]); g.move_to(x, y); g.line_to(lx, ly); g.stroke(); g.set_line_cap("butt"); g.set_line_width(1);
            txt(on ? "ON" : "OFF", x + r * 1.1 + 2, y + 3, Math.max(6, r * 0.6), true, on ? [1, 0.55, 0.1] : [0.5, 0.5, 0.5], 1);
            return;
        }
        if (id === "rave") { var sp = 12; g.move_to(x + r * 1.35, y); for (var j = 0; j <= sp * 2; j++) { var th = j * PI / sp, rr = j % 2 ? r * 1.05 : r * 1.4; g.line_to(x + Math.cos(th) * rr, y + Math.sin(th) * rr); } g.close_path(); col(hue, on ? 0.9 : 0.3); g.fill(); }
        else { col(id === "newage" ? SpektraSkins.mix(hue, [1, 1, 1, 1], 0.5) : hsv(env.t * 0.08, 0.8, 1), on ? 0.9 : 0.35); g.arc(x, y, r + 2.5, 0, TAU); g.fill(); }
        if (id === "newage") { rad(x - r * 0.3, y - r * 0.3, 0, r, [[0, [1, 1, 1], 0.95], [0.5, hue, on ? 0.7 : 0.3], [1, [0.1, 0.15, 0.3], 0.6]]); }
        else rad(x - r * 0.3, y - r * 0.3, 1, r, [[0, [0.95, 0.96, 1]], [0.6, [0.55, 0.57, 0.62]], [1, [0.18, 0.19, 0.22]]]);
        g.arc(x, y, r * k, 0, TAU); g.fill();
    }
    // the Trip expression pedal art (over the common layout: value text is drawn after)
    function trip(P, r, v, env) {
        var g = g0(), id = P.pedalSkin, sc = env.sc, bx = r.x + r.w * 0.16, bw = r.w * 0.68, by = r.y + 32 * sc, bh = r.h - 60 * sc, tilt = (0.5 - v) * bh * 0.22;
        body(P, r, "trip", 9, true, 1, env, P.ghost);
        g.move_to(bx, by + 6 + tilt); g.line_to(bx + bw, by + 6 + tilt); g.line_to(bx + bw + 2, by + bh - 4); g.line_to(bx - 2, by + bh - 4); g.close_path();
        if (id === "psychedelic") {
            lin(bx, by, bx + bw, by + bh, [[0, hsv(env.t * 0.05, 0.9, 1), 0.8], [0.5, hsv(env.t * 0.05 + 0.33, 0.9, 1), 0.8], [1, hsv(env.t * 0.05 + 0.66, 0.9, 1), 0.8]]); g.fill();
            for (var k = 1; k <= 5; k++) { col(hsv(k / 5 + env.t * 0.1 + v, 0.6, 1), 0.5); g.arc(bx + bw / 2, by + bh / 2, bw * 0.1 * k * (1 + v * 0.4), env.t * (0.5 + v) + k, env.t * (0.5 + v) + k + PI * 1.2); g.stroke(); }
        } else if (id === "tek") {
            col([0.3, 0.31, 0.33]); g.fill();
            col([0.55, 0.56, 0.58], 0.9); for (var yy = by + 10 + tilt; yy < by + bh - 6; yy += 6) for (var xx = bx + 3; xx < bx + bw - 3; xx += 8) { g.move_to(xx, yy); g.line_to(xx + 4, yy - 2); } g.set_line_width(1.5); g.stroke(); g.set_line_width(1);
            hazard(bx - 2, by + bh - 8, bw + 4, 5, P);
        } else if (id === "rave") {
            lin(bx, by, bx, by + bh, [[0, [0.95, 0.96, 1]], [0.5, [0.25, 0.27, 0.3]], [1, [0.75, 0.78, 0.82]]]); g.fill();
            for (var l = 0; l < 6; l++) { var ly = by + 8 + (bh - 12) * ((l / 6 + v * 0.6 + env.t * 0.05) % 1); col(l % 2 ? P.accent : P.ghost, 0.8); g.rectangle(bx, ly, bw, 1); g.fill(); }
        } else {
            lin(bx, by + bh, bx, by, [[0, P.ghost, 0.55], [Math.max(0.01, v), P.accent, 0.5], [Math.min(1, v + 0.02), [1, 1, 1], 0.1], [1, [1, 1, 1], 0.05]]); g.fill();
            g.move_to(bx + bw / 2, by + 6 + tilt); g.line_to(bx + bw - 2, by + bh * 0.55); g.line_to(bx + bw / 2, by + bh - 6); g.line_to(bx + 2, by + bh * 0.55); g.close_path(); col([1, 1, 1], 0.35); g.stroke();
        }
        col(P.ghost, 1); g.set_line_width(2); g.move_to(bx, by + 6 + tilt); g.line_to(bx + bw, by + 6 + tilt); g.stroke(); g.set_line_width(1);
    }
    return { ids: IDS, labels: LABELS, has: has, palette: palette, background: background, post: post, body: body, plate: plate, label: label, knob: knob, led: led, foot: foot, trip: trip, hsv: hsv };
})();
