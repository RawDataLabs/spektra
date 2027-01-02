var SPEKTRA_VERSION = "1.6.1";
/*
 * Spektra: redraw scheduling shared by the device's v8ui views (1.1.2).
 *
 * Up to 1.1.1 every view requested a redraw from its 33 ms Task whether or not it was shown,
 * open or changing (~120 requests/s per Spektra). Now a view requests one only when
 *   - it is active: strip views get "active 0/1" from the View switch, windows must be open;
 *   - something it shows changed (the view says so), or it was marked dirty (input, messages,
 *     theme);
 *   - Max is painting it: requests that get no paint for PROBE_AFTER_MS (e.g. the device is not
 *     shown in Live) drop to one every PROBE_MS until a paint comes back.
 * A view stays quiet until it knows its role ("active" from the View switch, or "bigview 1" for a
 * window, sent by a loadbang in the window's subpatcher): a never-opened window never draws. With
 * no role message after ROLE_WAIT_MS it draws (fails towards drawing, never towards frozen).
 *
 * Motion: an animated skin calls setMotion(ms) with its frame cap (33 ms = ~30 fps in a
 * window, 66 ms = ~15 fps in the strip). While motion is on, the view requests one redraw per cap interval
 * whether or not anything changed, and never more often, input and data included, but still only while
 * active, open and painted by Max (the probe rule above applies unchanged). setMotion(0) (Classic, or
 * Calm) goes back to change-only redraws, exactly as without motion.
 *
 * Stats ("stats" message, or alt-click a view): one console line per view with paints/s,
 * redraw requests/s and paint times since the last stats line (or load).
 */
var PROBE_AFTER_MS = 1500, PROBE_MS = 500, ROLE_WAIT_MS = 1000;
function RenderGate(role) {
    var now = Date.now();
    this.role = role; this.active = 1; this.dirty = true; this.hiddenAt = 0; this.born = now; this.roleKnown = false;
    this.lastReq = 0; this.pendingSince = 0; this.lastPaint = 0; this.motionMs = 0;
    this.st = { t0: now, req: 0, paints: 0, ms: 0, slow: 0, errors: 0, unasked: 0 };
}
RenderGate.prototype.request = function (now) {
    this.lastReq = now; this.st.req++;
    if (!this.pendingSince) this.pendingSince = now;
    mgraphics.redraw();
};
// Called by the view's Task. shown: false = window closed (skip), true/undefined = may be shown.
// changed: the view has something new to show. Returns true when a redraw was requested.
RenderGate.prototype.tick = function (now, shown, changed) {
    if (!this.active || shown === false) return false;
    if (!this.roleKnown && now - this.born < ROLE_WAIT_MS) return false;
    if (this.motionMs > 0) {                             // animated skin: one frame per cap interval (4 ms Task jitter allowed)
        if (now - this.lastReq < this.motionMs - 4) return false;
    } else if (!(this.dirty || changed)) return false;
    if (this.pendingSince && now - this.pendingSince > PROBE_AFTER_MS && now - this.lastReq < PROBE_MS) return false;
    this.request(now);
    return true;
};
// Animated skins: frame cap in ms (0 = off: Classic, or Calm). Returns true when it changed.
RenderGate.prototype.setMotion = function (ms) {
    ms = ms > 0 ? Math.max(16, +ms) : 0;
    if (ms === this.motionMs) return false;
    this.motionMs = ms; this.dirty = true;
    return true;
};
// Max is drawing this view (paint called recently): the view may do its per-frame work.
RenderGate.prototype.painting = function (now) { return !this.pendingSince || now - this.pendingSince <= PROBE_AFTER_MS; };
RenderGate.prototype.painted = function (now, ms, failed) {
    if (!this.pendingSince) this.st.unasked++;           // Max repainted it without a request from here
    this.dirty = false; this.pendingSince = 0; this.lastPaint = now;
    this.st.paints++; this.st.ms += ms; if (ms > this.st.slow) this.st.slow = ms; if (failed) this.st.errors++;
};
// "active 0/1" (View switch, window open/close). Returns the time it was hidden for (ms) when it
// becomes active again, so the view can drop stale state; requests a redraw at once.
RenderGate.prototype.setActive = function (v, now) {
    v = +v ? 1 : 0;
    this.roleKnown = true;
    if (v === this.active) return 0;
    this.active = v;
    if (!v) { this.hiddenAt = now; this.pendingSince = 0; return 0; }
    var away = this.hiddenAt ? now - this.hiddenAt : 0;
    this.dirty = true; this.pendingSince = 0; this.request(now);
    return away;
};
RenderGate.prototype.report = function (now, label, extra) {
    var s = this.st, sec = Math.max(0.001, (now - s.t0) / 1000);
    var line = label + ": " + (s.paints / sec).toFixed(1) + " paints/s, " + (s.req / sec).toFixed(1) + " redraw requests/s, paint avg " +
        (s.paints ? (s.ms / s.paints).toFixed(1) : "0.0") + " ms, slowest " + s.slow.toFixed(0) + " ms, " + s.unasked + " paints without a request" +
        (s.errors ? ", " + s.errors + " paint errors" : "") + (extra ? ", " + extra : "") +
        (this.motionMs ? ", motion cap " + this.motionMs + " ms" : "") + " over " + sec.toFixed(0) + " s (" + (this.active ? (this.painting(now) ? "shown" : "not painted by Max") : "hidden") + ")";
    this.st = { t0: now, req: 0, paints: 0, ms: 0, slow: 0, errors: 0, unasked: 0 };
    try { post(line + "\n"); } catch (e) { }
    return line;
};
// Theme colour or null (never a made-up colour: a failed read keeps the last good palette).
function readColor(name) {
    try {
        var c = max.getcolor(name);
        if (c && c.length >= 3 && isFinite(c[0]) && isFinite(c[1]) && isFinite(c[2])) return [+c[0], +c[1], +c[2], c.length > 3 && isFinite(c[3]) ? +c[3] : 1];
    } catch (e) { }
    return null;
}
function sameColor(a, b) { return !!a && !!b && Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4 && Math.abs(a[2] - b[2]) < 1e-4; }

// Floating window: follow its size without rewriting box.rect on every tick of a drag. The new
// size is applied once it has been steady for FIT_SETTLE_MS, or at most every FIT_MAX_MS during
// a long drag, and always ends at the exact final size. Returns true when it wrote box.rect.
var FIT_SETTLE_MS = 120, FIT_MAX_MS = 400;
function WindowFit(minW, minH) { this.minW = minW; this.minH = minH; this.w = 0; this.h = 0; this.since = 0; this.applied = 0; this.writes = 0; this.wasShown = false; this.closedAt = 0; }
WindowFit.prototype.step = function (jsthis, now) {
    var w, sz, r;
    try { w = jsthis.patcher.wind; if (!w || !w.visible) return false; sz = w.size; r = jsthis.box.rect; } catch (e) { return false; }
    var bw = Math.round(sz[0]), bh = Math.round(sz[1]);
    if (bw <= this.minW || bh <= this.minH) return false;
    if (bw !== this.w || bh !== this.h) { this.w = bw; this.h = bh; this.since = now; if (now - this.applied < FIT_MAX_MS) return false; }
    else if (now - this.since < FIT_SETTLE_MS && now - this.applied < FIT_MAX_MS) return false;
    if (Math.abs(r[2] - r[0] - bw) <= 1 && Math.abs(r[3] - r[1] - bh) <= 1 && r[0] === 0 && r[1] === 0) return false;
    try { jsthis.box.rect = [0, 0, bw, bh]; } catch (e2) { return false; }
    // windows open in presentation: keep the presentation rect equal to the patching rect (v8ui needs both the same)
    try { jsthis.box.setboxattr("presentation_rect", [0, 0, bw, bh]); } catch (e3) { }
    this.applied = now; this.writes++;
    return true;
};
// open/closed transitions of a window: returns ms it was closed for when it opens (0 otherwise)
WindowFit.prototype.shown = function (shown, now) {
    if (shown === true && !this.wasShown) { this.wasShown = true; return this.closedAt ? now - this.closedAt : 1e9; }
    if (shown === false && this.wasShown) { this.wasShown = false; this.closedAt = now; }
    return 0;
};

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

/*
 * Spektra XenoPineal: pattern library.
 * Kick + bass: the 11 patterns of the guide's GenreMIDI.patterns (site/guide/genres.html), data unchanged.
 * Acid: the guide's acid lines ACID_A / ACID_B (section 6) as one bar each, plus ACID_STYLE (psy / goa).
 * Lead, hats, stab: original patterns written for this device (no transcriptions).
 *
 * Step format used everywhere in the device: null (rest) or { v: velocity 1-127, n: semitones from the key
 * root (drum lanes: 0 = closed hat / kick, 1 = open hat), l: length in steps, a: accent, s: slide }.
 */
var PedalsLib = (function () {
  "use strict";
  // ------------------------------------------------ guide data (genres.html, GenreMIDI.patterns)
  // bass step: [step, semitones from root, velocity, length in 16ths, flags]  flags: "a" accent, "s" slide into next
  function roll(vels, len, skip) { var o = []; for (var b = 0; b < 4; b++) for (var q = 1; q <= 3; q++) { var s = b * 4 + q; if (skip && skip.indexOf(s) >= 0) continue; o.push([s, 0, vels[q - 1], len, ""]); } return o; }
  var K4 = [[0, 110], [4, 110], [8, 110], [12, 110]];
  var GUIDE = [
    { id: "prog-roll", bpm: 138, root: 30, kick: K4, bass: roll([96, 84, 90], 0.75, [15]) },
    { id: "prog-gallop", bpm: 136, root: 30, kick: K4, bass: (function () { var o = []; for (var b = 0; b < 4; b++) { o.push([b * 4 + 2, 0, 92, 0.75, ""]); o.push([b * 4 + 3, 0, 86, 0.75, ""]); } return o; })() },
    { id: "fullon-roll", bpm: 145, root: 29, kick: K4, bass: roll([100, 88, 94], 0.7) },
    { id: "psytech-roll", bpm: 141, root: 33, kick: [[0, 120], [4, 120], [8, 120], [12, 120]], bass: (function () { var o = roll([88, 80, 104], 0.55); o[o.length - 1][4] = "a"; o[o.length - 1][2] = 112; return o; })() },
    { id: "psytech-offbeat", bpm: 140, root: 33, kick: [[0, 120], [4, 120], [8, 120], [12, 120]], bass: [[2, 0, 100, 1.5, ""], [6, 0, 96, 1.5, ""], [10, 0, 100, 1.5, ""], [14, 12, 104, 1.5, ""]] },
    { id: "dark-roll", bpm: 152, root: 28, kick: K4, bass: (function () { var o = roll([100, 86, 92], 0.6); o[10][1] = 1; return o; })() },
    { id: "hitech-roll", bpm: 180, root: 31, kick: K4, bass: roll([104, 90, 96], 0.5) },
    { id: "tekno-kick", bpm: 172, root: 29, kick: [[0, 127], [4, 127], [8, 127], [12, 127]], bass: [] },
    { id: "tekno-offbeat", bpm: 175, root: 29, kick: [[0, 124], [4, 124], [8, 124], [12, 124]], bass: [[2, 0, 104, 1.4, ""], [6, 0, 98, 1.4, ""], [10, 0, 104, 1.4, ""], [14, 0, 98, 1, ""], [15, 12, 110, 0.6, "a"]] },
    { id: "tekno-acid", bpm: 175, root: 29, kick: [[0, 124], [4, 124], [8, 124], [12, 124]],
      bass: [[1, 0, 84, 1, ""], [2, 12, 116, 1, "as"], [3, 0, 84, 1, ""], [6, 3, 84, 1, "s"], [7, 0, 112, 1, "a"], [9, 0, 84, 1, ""], [10, 12, 84, 1, "s"], [11, 7, 116, 1, "a"], [14, 0, 84, 1, ""], [15, 12, 84, 0.8, ""]] },
    { id: "acid-303", bpm: 138, root: 33, kick: K4,
      bass: [[0, 0, 116, 1, "a"], [2, 12, 84, 1, "s"], [3, 0, 84, 1, ""], [5, 0, 112, 1, "a"], [6, 3, 84, 1, "s"], [7, 0, 84, 1, ""], [8, 12, 116, 1, "a"], [10, 0, 84, 1, ""], [11, 7, 84, 1, "s"], [12, 12, 84, 1, ""], [14, 0, 112, 1, "a"], [15, 0, 84, 1, ""]] }
  ];
  // acid lines (genres.html section 6): [semitones, accent, slide], null = rest; notes are 41 + semitones there (F2)
  var ACID_A = [null, [0], [12, 1], [3, 0, 1], null, [0], [7, 1], [10, 0, 1], null, [0], [1, 1], [0, 0, 1], null, [3], [12, 1, 1], [7]];
  var ACID_B = [null, [0], [5, 1], [7, 0, 1], [8], [7], [3, 1], null, [12, 1], [10, 0, 1], [7], [3], [1, 1, 1], [0], null, [10, 0, 1]];
  var ACID_STYLE = {
    psy: { base: 260, sweep: 2.2, envOct: 3.6, accOct: 1.4, dec: 0.085, q: 5.5, drive: 3.2, phPer: 4, phFb: 0.55, phMix: 0.5, pulse: 0.65, pulseDiv: 4, pulseShape: 'gate', dl: 0.75, dlFb: 0.3, dlMix: 0.18, len: 0.5, glide: 0.045 },
    goa: { base: 330, sweep: 2.8, envOct: 3.0, accOct: 1.2, dec: 0.24, q: 8, drive: 2.0, phPer: 16, phFb: 0.7, phMix: 0.55, pulse: 0.3, pulseDiv: 2, pulseShape: 'sine', dl: 0.75, dlFb: 0.55, dlMix: 0.32, len: 0.75, glide: 0.08 }
  };
  var ACID_STAGES = ['dry', 'filter', 'drive', 'phaser', 'pulse', 'delay'];

  // ------------------------------------------------ original lanes (this device)
  // [step, semitones, velocity, length, flags]; hats: semitones 0 = closed, 1 = open
  function every(steps, n, v, l, f) { return steps.map(function (s, i) { return [s, typeof n === "function" ? n(i) : n, typeof v === "function" ? v(i, s) : v, l, f || ""]; }); }
  var OFF = [2, 6, 10, 14], GHOST = [3, 7, 11, 15], NOTK = [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15], ALL = [];
  for (var i = 0; i < 16; i++) ALL.push(i);
  var HATS = {
    prog: [every(OFF, 0, 100, 0.5).concat(every(GHOST, 0, 56, 0.5)), every(OFF, 0, 100, 0.5).concat(every(GHOST, 0, 56, 0.5)).concat([[14, 1, 92, 1, ""]]).filter(function (x, k, a) { return !(x[0] === 14 && x[1] === 0); })],
    fullon: [every(NOTK, 0, function (k, s) { return [0, 64, 104, 72][s % 4]; }, 0.5), every(OFF, 1, 104, 1).concat(every([1, 3, 5, 7, 9, 11, 13, 15], 0, 62, 0.5))],
    psytech: [every(NOTK, 0, function (k, s) { return [0, 58, 96, 66][s % 4]; }, 0.5).filter(function (x) { return x[0] !== 10; }).concat([[10, 1, 100, 1, ""]]), every(OFF, 1, 108, 1)],
    dark: [every(ALL, 0, function (k, s) { return [90, 58, 80, 62][s % 4]; }, 0.5), every(ALL, 0, function (k, s) { return [84, 56, 70, 56][s % 4]; }, 0.5).filter(function (x) { return x[0] !== 6 && x[0] !== 14; }).concat([[6, 1, 96, 1, ""], [14, 1, 96, 1, ""]])],
    hitech: [every(ALL, 0, function (k, s) { return [70, 55, 96, 55][s % 4]; }, 0.4), every(OFF, 1, 100, 0.8).concat(every([1, 3, 5, 7, 9, 11, 13, 15], 0, 70, 0.4))],
    tekno: [every(OFF, 1, 112, 1), every(ALL, 0, function (k, s) { return s % 4 === 2 ? 112 : 64; }, 0.4)],
    acid: [every(OFF, 1, 104, 1).concat(every([1, 3, 5, 7, 9, 11, 13, 15], 0, 58, 0.5)), every(ALL, 0, function (k, s) { return s % 2 ? 60 : (s % 4 === 2 ? 108 : 80); }, 0.5)]
  };
  var LEAD = {
    call: [[2, 12, 100, 1, ""], [3, 15, 80, 0.5, ""], [6, 19, 104, 1.5, "a"], [10, 17, 90, 1, ""], [11, 15, 80, 0.5, ""], [14, 12, 96, 2, ""]],
    arp: every(NOTK, function (k) { return [0, 7, 12, 15, 12, 7][k % 6] + 12; }, 84, 0.5),
    rise: [[2, 24, 110, 0.5, "a"], [6, 22, 90, 0.5, ""], [10, 24, 110, 0.5, "a"], [13, 19, 90, 0.5, ""], [14, 17, 90, 1, ""]],
    dark: [[1, 13, 96, 0.5, ""], [3, 12, 80, 0.5, ""], [5, 13, 96, 0.5, ""], [9, 12, 100, 1, "s"], [10, 13, 90, 1, ""], [14, 7, 90, 1, ""]]
  };
  var STAB = {
    off: [[2, 0, 100, 0.5, ""], [10, 0, 100, 0.5, ""]],
    push: [[3, 0, 96, 0.5, ""], [11, 0, 96, 0.5, ""], [14, 5, 90, 0.5, ""]],
    prog: [[6, 0, 90, 1.5, ""], [14, 3, 86, 1.5, ""]],
    tekno: [[2, 0, 112, 0.4, "a"], [5, 0, 100, 0.4, ""], [10, 0, 112, 0.4, "a"], [13, -2, 100, 0.4, ""]]
  };
  var FAMILY = {
    prog: { hats: "prog", lead: ["arp", "call"], stab: ["prog", "off"] },
    fullon: { hats: "fullon", lead: ["call", "arp"], stab: ["push", "off"] },
    psytech: { hats: "psytech", lead: ["call", "rise"], stab: ["off", "push"] },
    dark: { hats: "dark", lead: ["dark", "arp"], stab: ["push", "off"] },
    hitech: { hats: "hitech", lead: ["arp", "dark"], stab: ["push", "tekno"] },
    tekno: { hats: "tekno", lead: ["rise", "call"], stab: ["tekno", "off"] },
    acid: { hats: "acid", lead: ["call", "rise"], stab: ["off", "tekno"] }
  };
  // short labels, families, tempo ranges from the guide's tempo map
  var META = {
    "prog-roll": ["Prog · roll", "prog", [132, 138]], "prog-gallop": ["Prog · gallop", "prog", [132, 138]],
    "fullon-roll": ["Full-on · roll", "fullon", [138, 148]], "psytech-roll": ["Psytech · roll", "psytech", [138, 147]],
    "psytech-offbeat": ["Psytech · off-beat", "psytech", [138, 147]], "dark-roll": ["Dark · roll", "dark", [145, 170]],
    "hitech-roll": ["Hi-tech · roll", "hitech", [155, 200]], "tekno-kick": ["Tekno · kick bass", "tekno", [150, 185]],
    "tekno-offbeat": ["Tekno · off-beat", "tekno", [150, 185]], "tekno-acid": ["Tekno · acid", "tekno", [150, 185]],
    "acid-303": ["Acid techno · 303", "acid", [130, 150]]
  };
  // bass B: a sibling groove from the same family where the guide has one
  var BASS_B = { "prog-roll": "prog-gallop", "prog-gallop": "prog-roll", "psytech-roll": "psytech-offbeat", "psytech-offbeat": "psytech-roll", "tekno-offbeat": "tekno-acid", "tekno-acid": "tekno-offbeat", "tekno-kick": "tekno-offbeat" };

  // ------------------------------------------------ conversion to device steps
  function steps(list, len) {
    var o = []; for (var k = 0; k < (len || 16); k++) o.push(null);
    list.forEach(function (e) { o[e[0]] = { v: e[2], n: e[1], l: e[3], a: e[4].indexOf("a") >= 0, s: e[4].indexOf("s") >= 0 }; });
    return o;
  }
  function kickSteps(k) { return steps(k.map(function (x) { return [x[0], 0, x[1], 0.5, ""]; })); }
  function acidSteps(line) { return line.map(function (st) { return st ? { v: st[1] ? 120 : 88, n: st[0], l: st[2] ? 1.05 : 0.55, a: !!st[1], s: !!st[2] } : null; }); }
  var BY = {}; GUIDE.forEach(function (g) { BY[g.id] = g; });
  var LANES = ["kick", "bass", "acid", "lead", "hats", "stab"];
  // A and B for every lane of a genre (C and D are grown from A by the engine on load)
  function genre(id) {
    var g = BY[id] || GUIDE[3], m = META[g.id], F = FAMILY[m[1]], bB = BY[BASS_B[g.id]] || g;
    return {
      id: g.id, name: m[0], family: m[1], bpm: g.bpm, root: g.root, range: m[2],
      lanes: {
        kick: [kickSteps(g.kick), kickSteps(g.kick)],
        bass: [steps(g.bass), steps(bB.bass)],
        acid: [acidSteps(ACID_A), acidSteps(ACID_B)],
        lead: [steps(LEAD[F.lead[0]]), steps(LEAD[F.lead[1]])],
        hats: [steps(HATS[F.hats][0]), steps(HATS[F.hats][1])],
        stab: [steps(STAB[F.stab[0]]), steps(STAB[F.stab[1]])]
      }
    };
  }
  return { ids: GUIDE.map(function (g) { return g.id; }), genre: genre, lanes: LANES, meta: META,
           ACID_A: ACID_A, ACID_B: ACID_B, ACID_STYLE: ACID_STYLE, ACID_STAGES: ACID_STAGES,
           // the JSON-like library as one object (for the Library panel / save files)
           library: function () { var o = {}; GUIDE.forEach(function (g) { o[g.id] = genre(g.id); }); return o; } };
})();

/*
 * Spektra XenoPineal: the pattern engine. Pure functions over a plain state object (no DOM, no audio),
 * so the same code can run in a v8ui / js object in Live later.
 *
 * A lane plays its own step grid (length 1-32, tempo multiplier ½× 1× 2× or triplets). Every cycle of a
 * lane (one pass over its length) is rendered by running the lane's source pattern through the pedal
 * chain, left to right, in the order the chain is in. Seeds are stable, so a pattern repeats until a knob,
 * a seed or the bar position (Chance, Fill, Arc, Phase drift) changes it.
 */
var PedalsEngine = (function () {
  "use strict";
  var L = PedalsLib;
  var LANES = L.lanes, LANE_LABEL = { kick: "Kick", bass: "Bass", acid: "Acid", lead: "Lead", hats: "Hats", stab: "Stab" };
  var PITCHED = { bass: 1, acid: 1, lead: 1, stab: 1 };
  // steps per 16th: ½× = 8ths, 1× = 16ths, 2× = 32nds, 3t = 16th triplets
  var MULTS = [{ id: "half", f: 0.5, label: "½×" }, { id: "one", f: 1, label: "1×" }, { id: "two", f: 2, label: "2×" }, { id: "trip", f: 1.5, label: "3t" }];
  var MODES = [{ id: "minor", label: "Minor", deg: [0, 2, 3, 5, 7, 8, 10] }, { id: "phrygian", label: "Phrygian", deg: [0, 1, 3, 5, 7, 8, 10] },
               { id: "harmonic", label: "Harm. minor", deg: [0, 2, 3, 5, 7, 8, 11] }, { id: "phrydom", label: "Phryg. dom.", deg: [0, 1, 4, 5, 7, 8, 10] }];
  var NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  var GENRES = L.ids;
  var VARS = ["A", "B", "C", "D"];
  var MAXLEN = 32;

  // ------------------------------------------------ pedals: knobs, trip amounts, one-line labels
  function opt(id, label, options, def) { return { id: id, label: label, options: options, def: def || 0 }; }
  function cont(id, label, def, trip, fmt) { return { id: id, label: label, min: 0, max: 1, def: def, trip: trip || 0, fmt: fmt || "pct" }; }
  var PEDALS = [
    { id: "seed", label: "Seed", what: "morph toward a genre", knobs: [opt("genre", "Genre", GENRES.map(function (g) { return L.meta[g][0]; }), 3), opt("focus", "Lane", ["All"].concat(LANES.map(function (l) { return LANE_LABEL[l]; }))), cont("morph", "Morph", 0, 0.6)] },
    { id: "roll", label: "Roll", what: "reshape the bass roll", knobs: [opt("style", "Style", ["K-B-B-B", "Gallop", "Off-beat", "K-B-B-·"]), cont("amount", "Amount", 1, 0), cont("ratchet", "Ratchet", 0, 0.7)] },
    { id: "acid", label: "Acid", what: "accents, slides, octaves", knobs: [cont("accent", "Accent", 0.35, 0.4), cont("slide", "Slide", 0.3, 0.35), cont("octave", "Octave", 0.15, 0.45), cont("density", "Density", 0.5, 0.25)] },
    { id: "scale", label: "Scale", what: "lock notes to a mode", knobs: [opt("key", "Key", NOTE, 9), opt("mode", "Mode", MODES.map(function (m) { return m.label; }), 1), { id: "shift", label: "Shift", min: -7, max: 7, def: 0, int: true, fmt: "int" }] },
    { id: "phase", label: "Phase", what: "polymeter drift", knobs: [opt("ratio", "Ratio", ["3:4", "5:4", "7:8", "15:16"]), opt("target", "Target", ["Acid", "Lead", "Stab", "Hats", "Bass", "Acid+Lead"]), cont("drift", "Drift", 0.25, 0.6)] },
    { id: "mutate", label: "Mutate", what: "seeded variation", knobs: [cont("amount", "Amount", 0.3, 0.5), opt("slot", "Slot", ["A", "B"])] },
    { id: "fill", label: "Fill", what: "tap for a fill", knobs: [opt("type", "Type", ["Roll", "Stutter", "Gap", "Rise"]), opt("length", "Length", ["1 beat", "2 beats", "1 bar"], 1), opt("auto", "Auto", ["Off", "4", "8", "16", "32"])] },
    { id: "chance", label: "Chance", what: "probability per step", knobs: [cont("prob", "Prob", 0.85, -0.35), opt("cond", "Cond", ["Always", "Off-beats", "1:2", "4th bar", "Ghosts"], 1), cont("vary", "Vary", 0.15, 0.3)] },
    { id: "arc", label: "Arc", what: "energy over bars", knobs: [opt("length", "Bars", ["8", "16", "32", "64"], 1), opt("shape", "Shape", ["Build", "Wave", "Peak", "Drop"], 3), cont("depth", "Depth", 0.8, 0)] }
  ];
  var PBY = {}; PEDALS.forEach(function (p) { PBY[p.id] = p; });
  var CHAIN = PEDALS.map(function (p) { return p.id; });
  var ENTER = { kick: 0.06, bass: 0.18, hats: 0.28, acid: 0.42, stab: 0.58, lead: 0.72 };

  // ------------------------------------------------ helpers
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  // deterministic hash of integers -> [0, 1)
  function h() {
    var x = 0x811c9dc5;
    for (var i = 0; i < arguments.length; i++) {
      x = Math.imul(x ^ ((arguments[i] * 2654435761) | 0), 0x01000193);
      x ^= x >>> 13; x = Math.imul(x, 0x5bd1e995); x ^= x >>> 15;
    }
    return (x >>> 0) / 4294967296;
  }
  function cp(s) { return s ? { v: s.v, n: s.n, l: s.l, a: !!s.a, s: !!s.s, r: s.r || 1, o: s.o || 0, ch: s.ch ? s.ch.slice() : null, fill: !!s.fill } : null; }
  function hex(n) { return ("0000" + ((n >>> 0) & 0xffff).toString(16).toUpperCase()).slice(-4); }
  function newSeed(a, b) { return 1 + Math.floor(h(a | 0, b | 0, 0x5eed) * 65534); }
  // stored steps keep one shape ({v, n, l, a, s}) so save files round-trip exactly
  function sc(s) { return s ? { v: s.v, n: s.n, l: s.l, a: !!s.a, s: !!s.s } : null; }
  function pad32(p) { var o = []; for (var i = 0; i < MAXLEN; i++) o.push(sc(p[i % p.length])); return o; }
  function rootFromKey(pc) { return 28 + ((pc - 4 + 12) % 12); }        // bass root E1 .. D#2

  // ------------------------------------------------ state
  function defaultState() {
    var S = {
      v: 1, genre: "psytech-roll", bpm: 141, root: 33, seed: 0x4F2A, trip: 0, acidStyle: "psy", chain: CHAIN.slice(), kit: "", curve: "", curveOn: false,
      pedals: {}, lanes: [], master: 0.7,
      midi: { out: "", clockOut: false, follow: "internal", channels: [1, 2, 3, 4, 5, 6] },
      writer: { tracks: [true, true, true, true, true, true], sections: [{ id: "intro", bars: 16, on: true }, { id: "build", bars: 8, on: true }, { id: "drop", bars: 16, on: true }, { id: "break", bars: 8, on: true }], bars: 16 }
    };
    PEDALS.forEach(function (p) { var k = {}; p.knobs.forEach(function (kn) { k[kn.id] = kn.def; }); S.pedals[p.id] = { on: true, k: k }; });
    S.pedals.roll.on = false; S.pedals.phase.on = false; S.pedals.mutate.on = false; S.pedals.arc.on = false;
    S.pedals.mutate.locks = { r: false, p: false, a: false };
    S.pedals.mutate.seeds = { A: 0x91C3, B: 0x2D7E };
    S.pedals.mutate.tree = [{ id: 0, seed: 0, parent: -1 }, { id: 1, seed: 0x91C3, parent: 0 }, { id: 2, seed: 0x2D7E, parent: 0 }];
    S.pedals.mutate.node = 1;
    LANES.forEach(function (id, i) {
      S.lanes.push({ id: id, mult: 1, swing: 0, len: 16, var: 0, mute: id === "lead", solo: false, vol: 0.8, enter: ENTER[id], vars: [] });
    });
    loadGenre(S, S.genre, true);
    return S;
  }
  // Seed "load": write a genre into every lane (or one lane). A, B from the library; C, D grown from A.
  function loadGenre(S, gid, setTempo, laneOnly) {
    var G = L.genre(gid);
    S.genre = G.id;
    if (setTempo) { S.bpm = G.bpm; S.root = G.root; S.pedals.scale.k.key = G.root % 12; }
    S.pedals.seed.k.genre = Math.max(0, GENRES.indexOf(G.id));
    S.lanes.forEach(function (ln, li) {
      if (laneOnly !== undefined && laneOnly !== li) return;
      var a = G.lanes[ln.id][0], b = G.lanes[ln.id][1];
      ln.vars = [pad32(a), pad32(b), pad32(grow(a, ln.id, li, 0xC0 + li, 0.22)), pad32(grow(a, ln.id, li, 0xD0 + li, 0.4))];
      ln.len = 16;
    });
    return S;
  }
  // a seeded variation of a 16-step pattern (used for C / D on load)
  function grow(p, id, li, seed, amt) {
    var o = p.map(cp), last = 0;
    for (var i = 0; i < o.length; i++) {
      if (o[i]) last = o[i].n;
      if (id === "kick") { if (i % 4 === 3 && h(seed, i, 1) < amt * 0.5) o[i] = { v: 84, n: 0, l: 0.5 }; continue; }
      if (h(seed, i, 2) < amt * 0.6) o[i] = o[i] ? (i % 4 === 0 && id === "bass" ? o[i] : null) : { v: 90, n: last, l: 0.6, a: false, s: false };
      if (o[i] && PITCHED[id] && h(seed, i, 3) < amt) o[i].n = last + [0, 12, 7, 3, -2, 5][Math.floor(h(seed, i, 4) * 6)];
      if (o[i] && id === "hats" && h(seed, i, 5) < amt * 0.4) o[i].n = o[i].n ? 0 : 1;
    }
    return o;
  }

  // ------------------------------------------------ knob values (Trip included)
  function knobDef(pid, kid) { var P = PBY[pid]; for (var i = 0; i < P.knobs.length; i++) if (P.knobs[i].id === kid) return P.knobs[i]; return null; }
  function raw(S, pid, kid) { return S.pedals[pid].k[kid]; }
  function eff(S, pid, kid) {
    var d = knobDef(pid, kid), v = raw(S, pid, kid);
    if (d && d.trip) v = clamp(v + S.trip * d.trip, d.min, d.max);
    return v;
  }
  function fmtKnob(pid, kid, v) {
    var d = knobDef(pid, kid);
    if (!d) return String(v);
    if (d.options) return d.options[clamp(Math.round(v), 0, d.options.length - 1)];
    if (d.fmt === "int") return (v > 0 ? "+" : "") + Math.round(v);
    return Math.round(v * 100) + "%";
  }

  // ------------------------------------------------ Arc energy
  function arcShape(shape, u) {
    if (shape === 0) return u;                                                      // Build
    if (shape === 1) return 0.5 - 0.5 * Math.cos(2 * Math.PI * u);                // Wave
    if (shape === 2) return u < 0.75 ? u / 0.75 : 1 - (u - 0.75) / 0.25 * 0.85;    // Peak
    if (u < 0.25) return 0.3; if (u < 0.5) return 0.3 + (u - 0.25) / 0.25 * 0.6;   // Drop: intro, build,
    if (u < 0.85) return 1; return 0.15;                                            // drop, break
  }
  function arcBars(S) { return [8, 16, 32, 64][raw(S, "arc", "length")]; }
  function energy(S, bar) {
    if (!S.pedals.arc.on) return 1;
    var N = arcBars(S), b = ((Math.floor(bar) % N) + N) % N, e = arcShape(raw(S, "arc", "shape"), N > 1 ? b / (N - 1) : 1);
    return 1 - eff(S, "arc", "depth") * (1 - e);
  }
  // scenes (clip writer / export): energy per bar inside the section, lanes gate on it like the Arc
  var SCENES = {
    intro: function (u) { return 0.3 + 0.12 * u; }, build: function (u) { return 0.45 + 0.5 * u; },
    drop: function () { return 1; }, "break": function () { return 0.16; }
  };

  // ------------------------------------------------ the chain
  function scaleQuant(S, n) {
    var M = MODES[raw(S, "scale", "mode")].deg, oct = Math.floor(n / 12), pc = ((n % 12) + 12) % 12, best = 0, bd = 99;
    for (var i = 0; i < 7; i++) { var d = Math.abs(M[i] - pc); if (d < bd) { bd = d; best = i; } }
    if (Math.abs(12 - pc) < bd) { best = 0; oct += 1; }
    var deg = best + Math.round(raw(S, "scale", "shift")), o2 = oct + Math.floor(deg / 7);
    deg = ((deg % 7) + 7) % 7;
    return { n: o2 * 12 + M[deg], deg: deg, oct: o2, M: M };
  }
  function prevN(P, i) { for (var k = i - 1; k >= 0; k--) if (P[k]) return P[k].n; for (k = P.length - 1; k > i; k--) if (P[k]) return P[k].n; return 0; }
  function spb(ln) { return 4 * MULTS[ln.mult].f; }
  function inFill(S, ctx, i) {
    var pos = ctx.beat(i), bar = Math.floor(pos / 4), inBar = pos - bar * 4, len = [1, 2, 4][raw(S, "fill", "length")];
    if (inBar < 4 - len - 1e-9) return false;
    var auto = [0, 4, 8, 16, 32][raw(S, "fill", "auto")];
    return !!(ctx.fills && ctx.fills[bar]) || (auto > 0 && bar % auto === auto - 1);
  }
  var T = {
    seed: function (S, P, c) {
      var f = raw(S, "seed", "focus"), m = eff(S, "seed", "morph");
      if (m <= 0 || (f > 0 && f - 1 !== c.li)) return P;
      var gi = raw(S, "seed", "genre"), G = L.genre(GENRES[gi]).lanes[c.id][0];
      return P.map(function (s, i) { return h(S.seed, c.li, i, gi, 11) < m ? cp(G[i % G.length]) : s; });
    },
    roll: function (S, P, c) {
      if (c.id !== "bass") return P;
      var st = raw(S, "roll", "style"), am = eff(S, "roll", "amount"), ra = eff(S, "roll", "ratchet"), n = spb(c.ln);
      var mask = [[0, 1, 1, 1], [0, 0, 1, 1], [0, 0, 1, 0], [0, 1, 1, 0]][st], vel = [0, 96, 84, 92], len = st === 2 ? 1.5 : 0.7;
      return P.map(function (s, i) {
        var q = Math.floor((i % n) * 4 / n);
        if (h(S.seed, i, 21) >= am) return s;
        if (!mask[q]) return null;
        var o = s ? cp(s) : { v: vel[q], n: prevN(P, i), l: len, a: false, s: false, r: 1, o: 0 };
        o.l = Math.min(o.l || len, len);
        if (h(S.seed, i, 22) < (q === 3 ? ra : ra * 0.3)) o.r = 2;
        return o;
      });
    },
    acid: function (S, P, c) {
      if (c.id !== "acid") return P;
      var ac = eff(S, "acid", "accent"), sl = eff(S, "acid", "slide"), oc = eff(S, "acid", "octave"), de = eff(S, "acid", "density"), sd = S.seed;
      return P.map(function (s, i) {
        var o = cp(s);
        if (!o && de > 0.5 && h(sd, i, 31) < (de - 0.5) * 2) o = { v: 88, n: [0, 0, 12, 3, 7, 10, 0][Math.floor(h(sd, i, 32) * 7)], l: 0.55, a: false, s: false, r: 1, o: 0 };
        else if (o && de < 0.5 && i % 4 !== 1 && h(sd, i, 33) < (0.5 - de) * 2) return null;
        if (!o) return null;
        o.a = (o.a && h(sd, i, 34) < 0.5 + ac) || h(sd, i, 35) < ac * 0.5;
        o.s = (o.s && h(sd, i, 36) < 0.5 + sl) || h(sd, i, 37) < sl * 0.5;
        if (h(sd, i, 38) < oc * 0.6) o.n += o.n >= 12 ? -12 : 12;
        o.v = o.a ? 120 : 88; o.l = o.s ? 1.05 : 0.55;
        return o;
      });
    },
    scale: function (S, P, c) {
      if (!PITCHED[c.id]) return P;
      return P.map(function (s) {
        if (!s) return s;
        var o = cp(s), q = scaleQuant(S, o.n); o.n = q.n;
        if (c.id === "stab") { var M = q.M, d = q.deg; o.ch = [0, 2, 4].map(function (k) { var dd = d + k; return M[dd % 7] + 12 * Math.floor(dd / 7) - M[d]; }); }
        return o;
      });
    },
    phase: function (S, P, c) {
      var tg = raw(S, "phase", "target"), hit = [["acid"], ["lead"], ["stab"], ["hats"], ["bass"], ["acid", "lead"]][tg];
      if (hit.indexOf(c.id) < 0) return P;
      var r = [[3, 4], [5, 4], [7, 8], [15, 16]][raw(S, "phase", "ratio")], n = Math.max(2, Math.min(MAXLEN, Math.round(P.length * r[0] / r[1])));
      var sh = c.cycle * eff(S, "phase", "drift") * 0.25, rot = Math.floor(sh), fr = sh - rot, o = [];
      for (var i = 0; i < n; i++) { var s = cp(P[(((i - rot) % P.length) + P.length) % P.length]); if (s) s.o = (s.o || 0) + fr; o.push(s); }
      return o;
    },
    mutate: function (S, P, c) {
      var M = S.pedals.mutate, seed = M.seeds[raw(S, "mutate", "slot") ? "B" : "A"], a = eff(S, "mutate", "amount"), lk = M.locks, n = spb(c.ln);
      return P.map(function (s, i) {
        var o = cp(s), downbeat = i % n === 0;
        if (!lk.r && h(seed, c.li, i, 41) < a * 0.45 && !(c.id === "kick" && downbeat)) o = o ? null : { v: 90, n: prevN(P, i), l: 0.6, a: false, s: false, r: 1, o: 0 };
        if (!o) return null;
        if (!lk.p && h(seed, c.li, i, 42) < a) {
          if (PITCHED[c.id]) o.n += [-5, -2, 2, 3, 5, 7, 12, -12][Math.floor(h(seed, c.li, i, 43) * 8)];
          else if (c.id === "hats") o.n = o.n ? 0 : 1;
        }
        if (!lk.a && h(seed, c.li, i, 44) < a * 0.5) { o.a = !o.a; o.v = clamp(o.v + (o.a ? 24 : -20), 30, 127); }
        return o;
      });
    },
    fill: function (S, P, c) {
      var ty = raw(S, "fill", "type"), n = spb(c.ln), src = P.map(cp), rs = -1;
      return P.map(function (s, i) {
        if (!inFill(S, c, i)) return s;
        if (rs < 0) rs = i;
        var o = cp(s), k = i - rs, rk = 0.6 + 0.4 * (k + 1) / Math.max(1, P.length - rs);
        if (ty === 0) {                                              // Roll: kick 16ths ramping up, hats ratchet, bass out
          if (c.id === "kick") return { v: Math.round(clamp(70 + 57 * rk, 1, 127)), n: 0, l: 0.5, r: 1, o: 0, fill: true };
          if (c.id === "hats") return { v: Math.round(80 * rk + 30), n: 0, l: 0.4, r: 2, o: 0, fill: true };
          if (c.id === "bass") return null;
          return o;
        }
        if (ty === 1) {                                              // Stutter: repeat the beat before the fill
          var j = rs - n + (k % n); o = cp(src[((j % P.length) + P.length) % P.length]);
          if (o) { o.fill = true; if (k >= n) o.r = 2; }
          return o;
        }
        if (ty === 2) {                                              // Gap: kick and bass drop out
          if (c.id === "kick" || c.id === "bass") return null;
          if (o && c.id === "acid") { o.n += 12; o.fill = true; }
          return o;
        }
        if (c.id === "hats") return { v: Math.round(50 + 70 * rk), n: 0, l: 0.3, r: k % 2 ? 2 : 1, o: 0, fill: true };   // Rise
        if (o && (c.id === "acid" || c.id === "lead")) { o.n += 12; o.v = Math.round(o.v * rk); o.fill = true; }
        return o;
      });
    },
    chance: function (S, P, c) {
      var p = eff(S, "chance", "prob"), cond = raw(S, "chance", "cond"), vy = eff(S, "chance", "vary"), n = spb(c.ln);
      return P.map(function (s, i) {
        if (!s) return s;
        var bar = Math.floor(c.beat(i) / 4), k = c.k0 + i, hit = [true, i % n !== 0, bar % 2 === 1, bar % 4 === 3, s.v < 96][cond];
        if (hit && h(S.seed, c.li, k, 51) >= p) return null;
        var o = cp(s); o.v = Math.round(clamp(o.v + (h(S.seed, c.li, k, 52) - 0.5) * 2 * vy * 30, 1, 127));
        return o;
      });
    },
    arc: function (S, P, c) { return gate(P, c, function (bar) { return energy(S, bar); }); }
  };
  function gate(P, c, en) {
    return P.map(function (s, i) {
      if (!s) return s;
      var e = en(Math.floor(c.beat(i) / 4));
      if (e < c.ln.enter) return null;
      if (s.v < 72 && e < c.ln.enter + 0.15) return null;
      var o = cp(s); o.v = Math.round(clamp(o.v * (0.72 + 0.28 * e), 1, 127));
      return o;
    });
  }
  // Render one cycle of lane li. k0 = the lane's global step index at the cycle start.
  // opts: { fills: {bar: true}, scene: fn(bar) -> energy }
  function renderCycle(S, li, cycle, k0, opts) {
    opts = opts || {};
    var ln = S.lanes[li], n = spb(ln);
    var ctx = { li: li, id: ln.id, ln: ln, cycle: cycle, k0: k0, fills: opts.fills, beat: function (i) { return (k0 + i) / n; } };
    var P = ln.vars[ln.var].slice(0, ln.len).map(cp);
    for (var c = 0; c < S.chain.length; c++) {
      var id = S.chain[c], pd = S.pedals[id];
      if (!pd.on) continue;
      P = T[id](S, P, ctx);
    }
    if (opts.scene) P = gate(P, ctx, opts.scene);
    return P;
  }
  // MIDI pitch(es) of a rendered step on lane id
  function pitches(S, id, s) {
    if (id === "kick") return [36];
    if (id === "hats") return [s.n ? 46 : 42];
    var base = S.root + ({ bass: 0, acid: 12, lead: 36, stab: 24 })[id] + s.n;
    if (id === "stab") return (s.ch || [0, 3, 7]).map(function (d) { return clamp(base + d, 0, 127); });
    return [clamp(base, 0, 127)];
  }
  function audible(S, li) { var any = S.lanes.some(function (l) { return l.solo; }), ln = S.lanes[li]; return any ? ln.solo : !ln.mute; }

  // ------------------------------------------------ offline render (export, previews)
  // Returns per lane a list of notes { b: start beat, d: length in beats, p: pitch, v: velocity }.
  function renderBars(S, bars, opts) {
    opts = opts || {};
    var out = [], endBeat = bars * 4, fills = opts.fills || {};
    S.lanes.forEach(function (ln, li) {
      var notes = []; out.push(notes);
      if (opts.respectMute !== false && !audible(S, li)) return;
      var n = spb(ln), k = 0, cycle = 0, guard = 0;
      var sceneFn = opts.energy || (opts.scene ? function (bar) { return SCENES[opts.scene](bars > 1 ? bar / (bars - 1) : 1); } : null);
      while (k / n < endBeat && guard++ < 4096) {
        var P = renderCycle(S, li, cycle, k, { fills: fills, scene: sceneFn });
        for (var i = 0; i < P.length && (k + i) / n < endBeat; i++) {
          var s = P[i]; if (!s) continue;
          var sw = ((k + i) % 2 === 1 ? ln.swing * 0.5 : 0) + (s.o || 0), st = (k + i + sw) / n, r = s.r || 1;
          var len = (s.l || 0.5) / n;
          if (s.s) { for (var j = 1; j <= P.length; j++) { if (P[(i + j) % P.length]) { len = j / n + 0.0625; break; } } }
          for (var q = 0; q < r; q++) {
            var b = st + q / (n * r), d = Math.min(len / r, 1 / (n * r)) * (r > 1 ? 0.9 : 1);
            if (r === 1) d = len;
            if (b >= endBeat) break;
            pitches(S, ln.id, s).forEach(function (p) { notes.push({ b: b, d: Math.max(1 / 64, Math.min(d, endBeat - b)), p: p, v: clamp(Math.round(s.v * (s.a ? 1 : 0.92)), 1, 127), li: li }); });
          }
        }
        k += P.length; cycle++;
      }
    });
    return out;
  }

  // ------------------------------------------------ one lane over a window of beats (the device's bar table)
  // Same notes as renderBars for those beats: cycles are counted from beat 0 so a window is a slice of the song.
  function renderWindow(S, li, fromBeat, toBeat, opts) {
    opts = opts || {};
    var ln = S.lanes[li], n = spb(ln), P0 = renderCycle(S, li, 0, 0, opts), L0 = Math.max(1, P0.length), out = [];
    var c = Math.max(0, Math.floor(fromBeat * n / L0) - 1), k = c * L0, guard = 0;
    while (k / n < toBeat && guard++ < 512) {
      var P = renderCycle(S, li, c, k, opts);
      for (var i = 0; i < P.length; i++) {
        var s = P[i]; if (!s) continue;
        var sw = ((k + i) % 2 === 1 ? ln.swing * 0.5 : 0) + (s.o || 0), st = (k + i + sw) / n, r = s.r || 1, len = (s.l || 0.5) / n;
        if (s.s) { for (var j = 1; j <= P.length; j++) { if (P[(i + j) % P.length]) { len = j / n + 0.0625; break; } } }
        for (var q = 0; q < r; q++) {
          var b = st + q / (n * r), d = r > 1 ? Math.min(len / r, 1 / (n * r)) * 0.9 : len;
          if (b < fromBeat - 1e-9 || b >= toBeat - 1e-9) continue;
          pitches(S, ln.id, s).forEach(function (p) { out.push({ b: b, d: Math.max(1 / 64, d), p: p, v: clamp(Math.round(s.v * (s.a ? 1 : 0.92)), 1, 127), a: !!s.a, n: s.n }); });
        }
      }
      k += P.length; c++;
    }
    out.sort(function (a, b) { return a.b - b.b || a.p - b.p; });
    return out;
  }

  // ------------------------------------------------ Transform: the pedal chain over notes already in a clip
  // notes: Live note dicts ({ note_id, pitch, start_time, duration, velocity, mute, probability, velocity_deviation }).
  // Returns { mods: changed note dicts (same note_id), adds: new notes (Fill) }. Only pedals that are on act:
  // Scale (pitch into the mode), Acid (accent, slide, octave), Chance (Live's note probability + velocity range),
  // Mutate (seeded pitch / accent, rhythm as mute), Phase (drift later per cycle), Fill (notes added at fill bars).
  // opts: { pitched: bool, root: bass root MIDI note, lenBeats, fills: { bar: true } }
  function transformNotes(S, notes, opts) {
    opts = opts || {};
    var on = function (id) { return S.pedals[id] && S.pedals[id].on; }, sd = S.seed, pitched = opts.pitched !== false;
    var list = notes.slice().sort(function (a, b) { return a.start_time - b.start_time || a.pitch - b.pitch; });
    var mods = [], adds = [], M = S.pedals.mutate, mseed = M.seeds[raw(S, "mutate", "slot") ? "B" : "A"], root = opts.root === undefined ? S.root : opts.root;
    list.forEach(function (nt, i) {
      var o = { note_id: nt.note_id, pitch: nt.pitch, start_time: nt.start_time, duration: nt.duration, velocity: nt.velocity,
                mute: nt.mute ? 1 : 0, probability: nt.probability === undefined ? 1 : nt.probability, velocity_deviation: nt.velocity_deviation || 0 };
      var step = Math.round(nt.start_time * 4), key = nt.note_id === undefined ? i : nt.note_id;
      if (on("scale") && pitched) { var rel = o.pitch - root, oct = Math.floor(rel / 12) * 12; o.pitch = clamp(root + oct + scaleQuant(S, rel - oct).n, 0, 127); }
      if (on("acid") && pitched) {
        var ac = eff(S, "acid", "accent"), sl = eff(S, "acid", "slide"), oc = eff(S, "acid", "octave");
        var acc = h(sd, step, 35) < ac * 0.6;
        o.velocity = acc ? Math.max(o.velocity, 118) : Math.min(o.velocity, 96);
        if (h(sd, step, 38) < oc * 0.5) o.pitch = clamp(o.pitch + (o.pitch - root >= 24 ? -12 : 12), 0, 127);
        var nx = list[i + 1];
        if (nx && h(sd, step, 37) < sl * 0.5 && nx.start_time > o.start_time) o.duration = nx.start_time - o.start_time + 1 / 64;
      }
      if (on("mutate")) {
        var a = eff(S, "mutate", "amount"), lk = M.locks;
        if (!lk.p && pitched && h(mseed, step, 42) < a) o.pitch = clamp(o.pitch + [-5, -2, 2, 3, 5, 7, 12, -12][Math.floor(h(mseed, step, 43) * 8)], 0, 127);
        if (!lk.a && h(mseed, step, 44) < a * 0.5) o.velocity = clamp(o.velocity + (o.velocity < 100 ? 24 : -20), 1, 127);
        if (!lk.r && h(mseed, step, 41) < a * 0.3 && step % 4 !== 0) o.mute = o.mute ? 0 : 1;
      }
      if (on("chance")) {
        var p = eff(S, "chance", "prob"), cond = raw(S, "chance", "cond"), bar = Math.floor(o.start_time / 4);
        var hit = [true, step % 4 !== 0, bar % 2 === 1, bar % 4 === 3, o.velocity < 96][cond];
        if (hit) o.probability = Math.round(p * 100) / 100;
        o.velocity_deviation = -Math.round(eff(S, "chance", "vary") * 40);
      }
      if (on("phase")) {
        var cyc = [12, 20, 14, 15][raw(S, "phase", "ratio")] / 4, drift = eff(S, "phase", "drift") * 0.25 * 0.25;
        o.start_time = Math.max(0, o.start_time + Math.floor(o.start_time / cyc) % 4 * drift);
      }
      o.velocity = clamp(Math.round(o.velocity), 1, 127);
      if (o.pitch !== nt.pitch || o.start_time !== nt.start_time || o.duration !== nt.duration || o.velocity !== nt.velocity ||
          o.mute !== (nt.mute ? 1 : 0) || o.probability !== (nt.probability === undefined ? 1 : nt.probability) || o.velocity_deviation !== (nt.velocity_deviation || 0)) mods.push(o);
    });
    if (on("fill") && list.length) {
      var len = opts.lenBeats || 16, bars = Math.max(1, Math.round(len / 4)), auto = [0, 4, 8, 16, 32][raw(S, "fill", "auto")], fl = [1, 2, 4][raw(S, "fill", "length")];
      var ty = raw(S, "fill", "type"), fills = opts.fills || {};
      if (!auto && !Object.keys(fills).length) fills[bars - 1] = true;
      for (var b = 0; b < bars; b++) {
        if (!(fills[b] || (auto && b % auto === auto - 1))) continue;
        var t0 = b * 4 + 4 - fl, src = list.filter(function (x) { return x.start_time >= t0 - 1 && x.start_time < t0; }), base = list[list.length - 1];
        for (var k2 = 0; k2 < fl * 4; k2++) {
          var t = t0 + k2 / 4, ramp = (k2 + 1) / (fl * 4);
          if (ty === 0 || ty === 3) adds.push({ pitch: (src[0] || base).pitch + (ty === 3 && pitched ? Math.floor(ramp * 3) * 12 : 0), start_time: t, duration: 0.2, velocity: Math.round(60 + 60 * ramp) });
          else if (ty === 1 && src.length) { var sn = src[k2 % src.length]; adds.push({ pitch: sn.pitch, start_time: t, duration: Math.min(0.25, sn.duration), velocity: sn.velocity }); }
        }
      }
      adds = adds.filter(function (a) { return a.start_time < len && !list.some(function (x) { return Math.abs(x.start_time - a.start_time) < 1e-6 && x.pitch === a.pitch; }); });
    }
    return { mods: mods, adds: adds };
  }

  // ------------------------------------------------ Standard MIDI Files (after the guide's toMidi)
  var PPQ = 96;
  function vlq(n) { var b = [n & 0x7f]; n >>= 7; while (n) { b.unshift((n & 0x7f) | 0x80); n >>= 7; } return b; }
  function str(s) { var o = []; for (var i = 0; i < s.length; i++) o.push(s.charCodeAt(i) & 0x7f); return o; }
  function chunk(tag, data) { var Ln = data.length; return str(tag).concat([(Ln >>> 24) & 255, (Ln >> 16) & 255, (Ln >> 8) & 255, Ln & 255], data); }
  function metaHead(name, bpm) {
    var us = Math.round(60000000 / bpm);
    return [0, 0xff, 0x03].concat(vlq(str(name).length), str(name), [0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255], [0, 0xff, 0x58, 4, 4, 2, 24, 8]);
  }
  function noteTrack(notes, ch, endTick, head) {
    var ev = [];
    notes.forEach(function (n) {
      var t = Math.round(n.b * PPQ), e = Math.max(t + 1, Math.round((n.b + n.d) * PPQ));
      ev.push([t, 0x90 | ch, n.p, n.v]); ev.push([Math.min(e, endTick), 0x80 | ch, n.p, 0]);
    });
    ev.sort(function (a, b) { return a[0] - b[0] || ((a[1] & 0xf0) === 0x80 ? -1 : 1); });   // note-offs first at equal times
    var tr = head ? head.slice() : [], last = 0;
    ev.forEach(function (e) { tr = tr.concat(vlq(e[0] - last), [e[1], e[2], e[3]]); last = e[0]; });
    return tr.concat(vlq(Math.max(0, endTick - last)), [0xff, 0x2f, 0]);
  }
  // one lane, format 0
  function laneMidi(S, li, bars, lanes, name) {
    var end = bars * 4 * PPQ, ln = S.lanes[li], ch = (S.midi.channels[li] || li + 1) - 1;
    var tr = noteTrack(lanes[li], ch, end, metaHead(name || ("Spektra XenoPineal - " + LANE_LABEL[ln.id]), S.bpm));
    return new Uint8Array(chunk("MThd", [0, 0, 0, 1, (PPQ >> 8) & 255, PPQ & 255]).concat(chunk("MTrk", tr)));
  }
  // all lanes, format 1: tempo track + one track per lane
  function multiMidi(S, bars, lanes, name, which) {
    var end = bars * 4 * PPQ, tracks = [chunk("MTrk", metaHead(name || "Spektra XenoPineal", S.bpm).concat(vlq(end), [0xff, 0x2f, 0]))];
    S.lanes.forEach(function (ln, li) {
      if (which && !which[li]) return;
      var ch = (S.midi.channels[li] || li + 1) - 1, nm = LANE_LABEL[ln.id];
      tracks.push(chunk("MTrk", noteTrack(lanes[li], ch, end, [0, 0xff, 0x03].concat(vlq(nm.length), str(nm)))));
    });
    var out = chunk("MThd", [0, 1, 0, tracks.length, (PPQ >> 8) & 255, PPQ & 255]);
    tracks.forEach(function (t) { out = out.concat(t); });
    return new Uint8Array(out);
  }
  // small SMF reader (self-check of exports)
  function readMidi(bytes) {
    var p = 0, u8 = bytes;
    function u32() { var v = (u8[p] << 24 | u8[p + 1] << 16 | u8[p + 2] << 8 | u8[p + 3]) >>> 0; p += 4; return v; }
    function u16() { var v = u8[p] << 8 | u8[p + 1]; p += 2; return v; }
    function tag() { var s = String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]); p += 4; return s; }
    function rv() { var v = 0, b; do { b = u8[p++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; }
    if (tag() !== "MThd") throw new Error("no MThd");
    var hl = u32(), fmt = u16(), ntr = u16(), div = u16(); p += hl - 6;
    var res = { format: fmt, tracks: [], ppq: div, tempo: 0 };
    for (var t = 0; t < ntr; t++) {
      if (tag() !== "MTrk") throw new Error("no MTrk " + t);
      var len = u32(), end = p + len, tick = 0, run = 0, tr = { name: "", notes: 0, on: {}, end: 0, ch: -1, maxTick: 0 }, ended = false;
      while (p < end) {
        tick += rv();
        var st = u8[p];
        if (st & 0x80) { p++; run = st; } else st = run;
        if (st === 0xff) { var ty = u8[p++], ml = rv(), d = u8.subarray(p, p + ml); p += ml;
          if (ty === 0x03) tr.name = String.fromCharCode.apply(null, d); if (ty === 0x51) res.tempo = Math.round(60000000 / (d[0] << 16 | d[1] << 8 | d[2]) * 100) / 100; if (ty === 0x2f) { ended = true; tr.end = tick; } }
        else if (st === 0xf0 || st === 0xf7) { p += rv(); }
        else { var hi = st & 0xf0, a = u8[p++], b = (hi === 0xc0 || hi === 0xd0) ? 0 : u8[p++];
          if (hi === 0x90 && b > 0) { tr.notes++; tr.on[a] = (tr.on[a] || 0) + 1; tr.ch = st & 15; }
          else if (hi === 0x80 || (hi === 0x90 && b === 0)) { if (!tr.on[a]) throw new Error("note-off without note-on, track " + t); tr.on[a]--; }
          tr.maxTick = tick; }
      }
      if (p !== end) throw new Error("track length mismatch " + t);
      if (!ended) throw new Error("no end of track " + t);
      var hanging = Object.keys(tr.on).filter(function (k) { return tr.on[k]; });
      if (hanging.length) throw new Error("hanging notes in track " + t + ": " + hanging.join(","));
      delete tr.on; res.tracks.push(tr);
    }
    return res;
  }

  // ------------------------------------------------ save files
  function serialize(S) { return JSON.stringify({ app: "spektra-pedals", v: 1, state: S }, null, 1); }
  function parse(txt) {
    var o = JSON.parse(txt), s = o && o.state ? o.state : o, D = defaultState();
    if (!s || !Array.isArray(s.lanes) || s.lanes.length !== 6 || !s.pedals) throw new Error("not a Spektra XenoPineal patch");
    // fill anything missing from defaults (older / hand-edited patches)
    Object.keys(D).forEach(function (k) { if (s[k] === undefined) s[k] = D[k]; });
    PEDALS.forEach(function (p) { if (!s.pedals[p.id]) s.pedals[p.id] = D.pedals[p.id]; Object.keys(D.pedals[p.id].k).forEach(function (k) { if (s.pedals[p.id].k[k] === undefined) s.pedals[p.id].k[k] = D.pedals[p.id].k[k]; }); });
    if (s.arr !== undefined && (typeof s.arr !== "object" || !Array.isArray(s.arr.rows))) s.arr = null;
    ["locks", "seeds", "tree", "node"].forEach(function (k) { if (s.pedals.mutate[k] === undefined) s.pedals.mutate[k] = D.pedals.mutate[k]; });
    if (!Array.isArray(s.chain) || s.chain.length !== CHAIN.length || CHAIN.some(function (id) { return s.chain.indexOf(id) < 0; })) s.chain = CHAIN.slice();
    s.lanes.forEach(function (ln, i) { ln.id = LANES[i]; ln.vars = (ln.vars || []).slice(0, 4); while (ln.vars.length < 4) ln.vars.push(pad32([null])); ln.vars = ln.vars.map(function (v) { return pad32(v.length ? v : [null]); }); ln.len = clamp(ln.len | 0, 1, MAXLEN); });
    return s;
  }

  return {
    LANES: LANES, LANE_LABEL: LANE_LABEL, MULTS: MULTS, MODES: MODES, NOTE: NOTE, GENRES: GENRES, VARS: VARS, MAXLEN: MAXLEN,
    PEDALS: PEDALS, PBY: PBY, CHAIN: CHAIN, SCENES: SCENES, PPQ: PPQ,
    h: h, hex: hex, newSeed: newSeed, clamp: clamp, cp: cp, rootFromKey: rootFromKey,
    defaultState: defaultState, loadGenre: loadGenre, knobDef: knobDef, raw: raw, eff: eff, fmtKnob: fmtKnob,
    energy: energy, arcShape: arcShape, arcBars: arcBars, spb: spb, renderCycle: renderCycle, pitches: pitches, audible: audible,
    renderBars: renderBars, renderWindow: renderWindow, transformNotes: transformNotes, scaleQuant: scaleQuant, quant: function (S, n) { return scaleQuant(S, n).n; }, vlq: vlq, str: str, chunk: chunk, metaHead: metaHead, noteTrack: noteTrack, laneMidi: laneMidi, multiMidi: multiMidi, readMidi: readMidi, serialize: serialize, parse: parse, inFill: inFill
  };
})();

/*
 * Spektra pack 1 (kits, patterns, automation curves) and its loader, from the Spektra Synth work.
 * Data: SPEKTRA_PACK_DATA; loader: SpektraPack.load().toPedals(S, kitId), .applyPedals(S, curveId, bar), .pedalsLane(...).
 */
var SPEKTRA_PACK_DATA = {
 "format": "spektra-pack",
 "version": 1,
 "name": "Spektra pack 1",
 "stepsPerBar": 16,
 "stepFormat": "null = rest, or { v: velocity 1-127, n: semitones from root (drum lanes: 0 closed hat / kick, 1 open hat), l: length in 16ths, a: accent, s: slide into the next note }",
 "lanes": [
  "kick",
  "bass",
  "acid",
  "lead",
  "lead2",
  "stab",
  "hats"
 ],
 "acid": {
  "styles": {
   "psy": {
    "base": 260,
    "sweep": 2.2,
    "envOct": 3.6,
    "accOct": 1.4,
    "dec": 0.085,
    "q": 5.5,
    "drive": 3.2,
    "phPer": 4,
    "phFb": 0.55,
    "phMix": 0.5,
    "pulse": 0.65,
    "pulseDiv": 4,
    "pulseShape": "gate",
    "dl": 0.75,
    "dlFb": 0.3,
    "dlMix": 0.18,
    "len": 0.5,
    "glide": 0.045
   },
   "goa": {
    "base": 330,
    "sweep": 2.8,
    "envOct": 3,
    "accOct": 1.2,
    "dec": 0.24,
    "q": 8,
    "drive": 2,
    "phPer": 16,
    "phFb": 0.7,
    "phMix": 0.55,
    "pulse": 0.3,
    "pulseDiv": 2,
    "pulseShape": "sine",
    "dl": 0.75,
    "dlFb": 0.55,
    "dlMix": 0.32,
    "len": 0.75,
    "glide": 0.08
   }
  },
  "stages": [
   "dry",
   "filter",
   "drive",
   "phaser",
   "pulse",
   "delay"
  ],
  "source": "Public guide, genres.html ACID_STYLE / ACID_STAGES (same as groove.js)."
 },
 "patterns": [
  {
   "id": "groove-kick",
   "lane": "kick",
   "name": "Four on the floor, F1 kick",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 4,
   "steps": [
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Private groove page, MIDI/Kick.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Convention",
   "note": "Kick on every beat.",
   "rootName": "C1"
  },
  {
   "id": "groove-bass",
   "lane": "bass",
   "name": "Rolling K-B-B-B on F0",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 29,
   "bars": 4,
   "steps": [
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    }
   ],
   "source": "Private groove page, MIDI/Bass.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Convention",
   "note": "Three 16ths after each kick, velocities 96 / 118 / 104 so the middle note pushes.",
   "rootName": "F0"
  },
  {
   "id": "groove-lead",
   "lane": "lead",
   "name": "3-against-4 cell lead",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 65,
   "bars": 4,
   "steps": [
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 12,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 15,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 19,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 12,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 15,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 20,
     "l": 0.917,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 12,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 15,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null
   ],
   "source": "Private groove page, MIDI/Lead.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Own",
   "note": "A 3-note cell (F C Ab) over 16ths, so it lands differently on each beat; bars 3-4 lift the middle note to Db; a breath at the end of each bar.",
   "rootName": "F3"
  },
  {
   "id": "groove-lead2",
   "lane": "lead2",
   "name": "Answering off-beat stabs",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 65,
   "bars": 4,
   "steps": [
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    {
     "v": 110,
     "n": 12,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 10,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 15,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    {
     "v": 110,
     "n": 12,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 14,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 19,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 15,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null
   ],
   "source": "Private groove page, MIDI/Lead2.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Own",
   "note": "Seven stabs on off-beats of bars 2 and 4, answering the lead.",
   "rootName": "F3"
  },
  {
   "id": "groove-acid",
   "lane": "acid",
   "name": "Acid A-A-A-B (F2)",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 4,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 1.042,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 1.042,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 1.042,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 5,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 1.042,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 8,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 3,
     "l": 0.542,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 12,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.042,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 1.042,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 10,
     "l": 1,
     "a": false,
     "s": false
    }
   ],
   "source": "Private groove page, MIDI/Acid.mid (144 BPM, F minor, 4 bars); same notes as groove.js. Same phrases as the guide's ACID_A / ACID_B.",
   "kind": "Own",
   "note": "Bars 1-3 phrase A, bar 4 turnaround B; accents velocity 120, slides written as overlaps. (4 bars: 16 accents, 6 slides, 9 held notes before rests, 15 rests.)",
   "counts": {
    "acc": 16,
    "sl": 6,
    "rest": 15,
    "long": 9
   },
   "rootName": "F1"
  },
  {
   "id": "groove-hats",
   "lane": "hats",
   "name": "Off-beat hats with quiet 16ths",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 42,
   "bars": 4,
   "steps": [
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    }
   ],
   "source": "Private groove page, MIDI/Hats.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Convention",
   "note": "Loud on the off-beat 8th, quiet on the other 16ths, nothing on the beat.",
   "rootName": "F#1"
  },
  {
   "id": "guide-prog-roll-kick",
   "lane": "kick",
   "name": "Progressive psy kick",
   "bpm": 138,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"prog-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-prog-roll-bass",
   "lane": "bass",
   "name": "Progressive psy · rolling K-B-B-B",
   "bpm": 138,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "root": 30,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"prog-roll\".",
   "kind": "Convention (velocities are ours)",
   "note": "Bass on the three 16ths after each kick; the last 16th of the bar is left out so the ear leans into bar 1.",
   "rootName": "F#0"
  },
  {
   "id": "guide-prog-gallop-kick",
   "lane": "kick",
   "name": "Progressive psy kick",
   "bpm": 136,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"prog-gallop\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-prog-gallop-bass",
   "lane": "bass",
   "name": "Progressive psy · gallop K-·-B-B",
   "bpm": 136,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "root": 30,
   "bars": 1,
   "steps": [
    null,
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"prog-gallop\".",
   "kind": "Own (a variant of the roll)",
   "note": "Two bass notes per beat, the 16th after the kick left empty so a longer kick tail has room.",
   "rootName": "F#0"
  },
  {
   "id": "guide-fullon-roll-kick",
   "lane": "kick",
   "name": "Full-on kick",
   "bpm": 145,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"fullon-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-fullon-roll-bass",
   "lane": "bass",
   "name": "Full-on · rolling K-B-B-B",
   "bpm": 145,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 29,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 94,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 94,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 94,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 94,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"fullon-roll\".",
   "kind": "Convention (velocities are ours)",
   "note": "All twelve bass 16ths on the root, short with no sustain; change the root every few bars, not inside the bar.",
   "rootName": "F0"
  },
  {
   "id": "guide-psytech-roll-kick",
   "lane": "kick",
   "name": "Psytech kick",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"psytech-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-psytech-roll-bass",
   "lane": "bass",
   "name": "Psytech · rolling 16ths in the gaps",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 33,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 80,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 80,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 80,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 80,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 0,
     "l": 0.55,
     "a": true,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"psytech-roll\".",
   "kind": "Own (built from a described convention)",
   "note": "Three 16ths after each harder kick, short notes, a push before each kick and an accent into the next bar.",
   "rootName": "A0"
  },
  {
   "id": "guide-psytech-offbeat-kick",
   "lane": "kick",
   "name": "Psytech kick",
   "bpm": 140,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"psytech-offbeat\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-psytech-offbeat-bass",
   "lane": "bass",
   "name": "Psytech · off-beat 8th bass",
   "bpm": 140,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 33,
   "bars": 1,
   "steps": [
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 96,
     "n": 0,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 104,
     "n": 12,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"psytech-offbeat\".",
   "kind": "Own (built from a described convention)",
   "note": "One bass note on each off-beat 8th; the last one jumps an octave.",
   "rootName": "A0"
  },
  {
   "id": "guide-dark-roll-kick",
   "lane": "kick",
   "name": "Dark psy / forest kick",
   "bpm": 152,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"dark-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-dark-roll-bass",
   "lane": "bass",
   "name": "Dark psy / forest · rolling, one colour note",
   "bpm": 152,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "root": 28,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 1,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"dark-roll\".",
   "kind": "Convention (the colour note is ours)",
   "note": "The roll with shorter notes for 150+ BPM and one minor-second colour note in the last beat.",
   "rootName": "E0"
  },
  {
   "id": "guide-hitech-roll-kick",
   "lane": "kick",
   "name": "Hi-tech kick",
   "bpm": 180,
   "key": {
    "root": "G",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"hitech-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-hitech-roll-bass",
   "lane": "bass",
   "name": "Hi-tech · rolling at 180",
   "bpm": 180,
   "key": {
    "root": "G",
    "mode": "minor"
   },
   "root": 31,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 104,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 96,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 104,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 96,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 104,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 96,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 104,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 96,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"hitech-roll\".",
   "kind": "Convention",
   "note": "The roll with half-16th notes: a 16th is only 83 ms at 180 BPM.",
   "rootName": "G0"
  },
  {
   "id": "guide-tekno-kick-kick",
   "lane": "kick",
   "name": "Tekno kick",
   "bpm": 172,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 127,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 127,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 127,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 127,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-kick\" kick.",
   "kind": "Convention",
   "note": "Four on the floor, tuned: the kick is the bass (no bass clip).",
   "rootName": "C1"
  },
  {
   "id": "guide-tekno-offbeat-kick",
   "lane": "kick",
   "name": "Tekno kick",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-offbeat\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-tekno-offbeat-bass",
   "lane": "bass",
   "name": "Tekno · short kick + off-beat bass",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 29,
   "bars": 1,
   "steps": [
    null,
    null,
    {
     "v": 104,
     "n": 0,
     "l": 1.4,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 98,
     "n": 0,
     "l": 1.4,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 104,
     "n": 0,
     "l": 1.4,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 98,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 12,
     "l": 0.6,
     "a": true,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-offbeat\".",
   "kind": "Own",
   "note": "Off-beat 8ths under a short kick, with an octave pickup on the last 16th.",
   "rootName": "F0"
  },
  {
   "id": "guide-tekno-acid-kick",
   "lane": "kick",
   "name": "Tekno kick",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-acid\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-tekno-acid-acid",
   "lane": "acid",
   "name": "Tekno · acid line between kicks",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 116,
     "n": 12,
     "l": 1.25,
     "a": true,
     "s": true
    },
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    {
     "v": 84,
     "n": 3,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 112,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 12,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 116,
     "n": 7,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 12,
     "l": 0.8,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-acid\", on the acid lane an octave up.",
   "kind": "Own",
   "note": "A 303-style line that avoids the kick steps, at tekno tempo. (3 accents, 3 slides, 6 rests.)",
   "counts": {
    "acc": 3,
    "sl": 3,
    "rest": 6,
    "long": 0
   },
   "rootName": "F1"
  },
  {
   "id": "guide-acid-303-kick",
   "lane": "kick",
   "name": "Acid techno kick",
   "bpm": 138,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"acid-303\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-acid-303-acid",
   "lane": "acid",
   "name": "Acid techno · 303 line",
   "bpm": 138,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 45,
   "bars": 1,
   "steps": [
    {
     "v": 116,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 84,
     "n": 12,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 112,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 84,
     "n": 3,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 116,
     "n": 12,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 7,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 84,
     "n": 12,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 112,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"acid-303\", on the acid lane an octave up.",
   "kind": "Own (built from described 303 rules)",
   "note": "One bar of 16ths around one root: octave jumps, rests, accents, slides and two colour notes (minor 3rd, 5th). (4 accents, 3 slides, 4 rests.)",
   "counts": {
    "acc": 4,
    "sl": 3,
    "rest": 4,
    "long": 0
   },
   "rootName": "A1"
  },
  {
   "id": "guide-acid-a",
   "lane": "acid",
   "name": "Acid phrase A",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 1.05,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.05,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.05,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html ACID_A.",
   "kind": "Own",
   "note": "Octave jumps, a minor-second rub and held notes before the rests. (4 accents, 1 slide, 3 held notes before rests, 4 rests.)",
   "counts": {
    "acc": 4,
    "sl": 1,
    "rest": 4,
    "long": 3
   },
   "rootName": "F1"
  },
  {
   "id": "guide-acid-b",
   "lane": "acid",
   "name": "Acid phrase B (turnaround)",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 5,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 8,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 3,
     "l": 0.55,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 10,
     "l": 1.05,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html ACID_B.",
   "kind": "Own",
   "note": "Climbs through the 4th, 5th and minor 6th, then resolves into bar 1. (4 accents, 3 slides, 1 held note before rests, 3 rests.)",
   "counts": {
    "acc": 4,
    "sl": 3,
    "rest": 3,
    "long": 1
   },
   "rootName": "F1"
  },
  {
   "id": "mockup-psy-roll",
   "lane": "bass",
   "name": "Roll with a minor-third pickup (E)",
   "bpm": 140,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "root": 40,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    }
   ],
   "source": "Spektra Synth mockup, page.html PATTERNS[\"Psy roll bass\"].",
   "kind": "Convention",
   "note": "K-B-B-B with a G (minor 3rd) on the 15th step leading back to the root.",
   "rootName": "E1"
  },
  {
   "id": "mockup-arp",
   "lane": "lead",
   "name": "Minor arpeggio, up and back (F)",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 53,
   "bars": 1,
   "steps": [
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 12,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 10,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 15,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 12,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 10,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    }
   ],
   "source": "Spektra Synth mockup, page.html PATTERNS.default (A minor), transposed down 4 semitones to F minor.",
   "kind": "Own",
   "note": "Root, 5th, minor 3rd, octave, then back down; rests on steps 2 and 10.",
   "rootName": "F2"
  },
  {
   "id": "pack-hats-open",
   "lane": "hats",
   "name": "Open hat on the off-beat",
   "bpm": 0,
   "key": null,
   "root": 42,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 1,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 1,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 1,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 1,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    }
   ],
   "source": "Original (this pack).",
   "kind": "Convention",
   "note": "Open hat on every off-beat 8th, closed ghost 16ths around it; the beat stays empty for the kick.",
   "rootName": "F#1"
  },
  {
   "id": "pack-hats-tek",
   "lane": "hats",
   "name": "Driving 16ths, accent ramp",
   "bpm": 0,
   "key": null,
   "root": 42,
   "bars": 1,
   "steps": [
    {
     "v": 70,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 60,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 70,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 60,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 70,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 60,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 66,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 1,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 74,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    }
   ],
   "source": "Original (this pack).",
   "kind": "Own",
   "note": "Every 16th, off-beats loudest; the last beat is lifted and opened to push into the next bar.",
   "rootName": "F#1"
  },
  {
   "id": "pack-stab-offbeat",
   "lane": "stab",
   "name": "Off-beat stab, moving top note (A)",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 57,
   "bars": 2,
   "steps": [
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 7,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 118,
     "n": 3,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 7,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 12,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 118,
     "n": 10,
     "l": 1,
     "a": true,
     "s": false
    },
    null
   ],
   "source": "Original (this pack).",
   "kind": "Own",
   "note": "A short stab on every off-beat 8th; the note moves each beat and lifts at the end of bar 2.",
   "rootName": "A2"
  },
  {
   "id": "pack-acid-tek",
   "lane": "acid",
   "name": "Tek acid, two-bar call and answer (F)",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 2,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 12,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 10,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.55,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 12,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 3,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 5,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 15,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 12,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 8,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 5,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    }
   ],
   "source": "Original (this pack).",
   "kind": "Own",
   "note": "Bar 1 asks with the minor 3rd, bar 2 answers higher (4th, minor 10th) and falls back by step. (2 bars: 8 accents, 6 slides, 6 rests.)",
   "counts": {
    "acc": 8,
    "sl": 6,
    "rest": 6,
    "long": 0
   },
   "rootName": "F1"
  },
  {
   "id": "pack-rumble",
   "lane": "bass",
   "name": "Tek rumble: long off-beat root",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 29,
   "bars": 1,
   "steps": [
    null,
    null,
    {
     "v": 96,
     "n": 0,
     "l": 1.8,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 96,
     "n": 0,
     "l": 1.8,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 96,
     "n": 0,
     "l": 1.8,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 112,
     "n": 0,
     "l": 1.8,
     "a": true,
     "s": false
    },
    null
   ],
   "source": "Original (this pack).",
   "kind": "Own",
   "note": "Long off-beat notes under a short kick; drive and a filter wobble do the moving.",
   "rootName": "F0"
  }
 ],
 "kits": [
  {
   "id": "prog-roll-f-144",
   "name": "Prog roll · F minor 144",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "bars": 4,
   "lanes": {
    "kick": "groove-kick",
    "bass": "groove-bass",
    "lead": "groove-lead",
    "lead2": "groove-lead2",
    "acid": "groove-acid",
    "hats": "groove-hats"
   },
   "presets": {
    "bass": "Psy roll bass",
    "lead": "Phasing lead",
    "lead2": "Off-beat stab",
    "acid": "Acid 303",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "The groove page's 4-bar loop: kick, rolling bass, a 3-against-4 lead, answering stabs, acid and hats."
  },
  {
   "id": "acid-tek-175",
   "name": "Acid tek 175",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "bars": 2,
   "lanes": {
    "kick": "guide-tekno-acid-kick",
    "acid": "pack-acid-tek",
    "bass": "pack-rumble",
    "hats": "pack-hats-tek"
   },
   "presets": {
    "acid": "Acid 303",
    "bass": "Tek rumble",
    "hats": "Hat noise"
   },
   "play": "acid",
   "note": "Hard kick, a two-bar acid call and answer, off-beat rumble, driving 16th hats."
  },
  {
   "id": "psytech-offbeat-141",
   "name": "Psytech off-beat 141",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "bars": 2,
   "lanes": {
    "kick": "guide-psytech-offbeat-kick",
    "bass": "guide-psytech-offbeat-bass",
    "stab": "pack-stab-offbeat",
    "hats": "pack-hats-open"
   },
   "presets": {
    "bass": "Rolling sub",
    "stab": "Off-beat stab",
    "hats": "Hat noise"
   },
   "play": "stab",
   "note": "The guide's off-beat 8th bass with an octave jump, off-beat stabs and open hats."
  },
  {
   "id": "psytech-roll-141",
   "name": "Psytech roll 141",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-psytech-roll-kick",
    "bass": "guide-psytech-roll-bass",
    "hats": "pack-hats-tek"
   },
   "presets": {
    "bass": "Psy roll bass",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "Rolling 16ths in the gaps with an accent into the next bar."
  },
  {
   "id": "fullon-145",
   "name": "Full-on roll · F 145",
   "bpm": 145,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-fullon-roll-kick",
    "bass": "guide-fullon-roll-bass",
    "lead": "mockup-arp",
    "hats": "pack-hats-open"
   },
   "presets": {
    "bass": "Rolling sub",
    "lead": "Formant pluck",
    "hats": "Hat noise"
   },
   "play": "lead",
   "note": "Full-on roll under the mockup's arpeggio, in F."
  },
  {
   "id": "acid-techno-138",
   "name": "Acid techno 138",
   "bpm": 138,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-acid-303-kick",
    "acid": "guide-acid-303-acid",
    "hats": "pack-hats-open"
   },
   "presets": {
    "acid": "Acid 303",
    "hats": "Hat noise"
   },
   "play": "acid",
   "note": "The guide's one-bar 303 line over a four-on-the-floor kick."
  },
  {
   "id": "goa-acid-144",
   "name": "Goa acid · F 144",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "bars": 2,
   "lanes": {
    "kick": "groove-kick",
    "bass": "groove-bass",
    "acid": "guide-acid-a",
    "hats": "groove-hats"
   },
   "presets": {
    "bass": "Psy roll bass",
    "acid": "Acid 303",
    "hats": "Hat noise"
   },
   "play": "acid",
   "acidStyle": "goa",
   "note": "Phrase A with the goa acid style: longer notes, slower phaser, more echo."
  },
  {
   "id": "dark-roll-152",
   "name": "Dark roll 152",
   "bpm": 152,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-dark-roll-kick",
    "bass": "guide-dark-roll-bass",
    "hats": "pack-hats-tek"
   },
   "presets": {
    "bass": "Psy roll bass",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "A short roll with one minor-second colour note."
  },
  {
   "id": "prog-gallop-136",
   "name": "Prog gallop 136",
   "bpm": 136,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-prog-gallop-kick",
    "bass": "guide-prog-gallop-bass",
    "hats": "pack-hats-open"
   },
   "presets": {
    "bass": "Rolling sub",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "Two bass notes per beat, the 16th after the kick left empty."
  },
  {
   "id": "psy-roll-e-140",
   "name": "Psy roll · E 140",
   "bpm": 140,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-psytech-roll-kick",
    "bass": "mockup-psy-roll",
    "hats": "pack-hats-open"
   },
   "presets": {
    "bass": "Psy roll bass",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "The Synth mockup's own demo roll."
  }
 ],
 "automation": [
  {
   "id": "filter-open-16",
   "name": "Filter opening",
   "bars": 16,
   "curve": "smooth",
   "shape": [
    [
     0,
     0
    ],
    [
     0.75,
     0.7
    ],
    [
     1,
     1
    ]
   ],
   "synth": [
    [
     "cut",
     300,
     6000
    ],
    [
     "fenv",
     0.15,
     0.45
    ]
   ],
   "pedals": [
    [
     "arc.depth",
     0.9,
     0.2
    ]
   ],
   "what": "Opens the low-pass over 16 bars, slowly at first, with a little more envelope as it opens.",
   "kind": "Convention"
  },
  {
   "id": "table-sweep-8",
   "name": "Table-position sweep",
   "bars": 8,
   "curve": "smooth",
   "shape": [
    [
     0,
     0
    ],
    [
     0.5,
     1
    ],
    [
     1,
     0
    ]
   ],
   "synth": [
    [
     "pos1",
     0,
     1
    ],
    [
     "pos2",
     1,
     0
    ]
   ],
   "pedals": [
    [
     "phase.drift",
     0.1,
     0.5
    ]
   ],
   "what": "Scans osc 1 through its table and back over 8 bars while osc 2 goes the other way: the tone moves, the notes don't.",
   "kind": "Convention"
  },
  {
   "id": "acid-build-32",
   "name": "Acid density build",
   "bars": 32,
   "curve": "step",
   "shape": [
    [
     0,
     0.1
    ],
    [
     0.25,
     0.35
    ],
    [
     0.5,
     0.6
    ],
    [
     0.75,
     0.85
    ],
    [
     1,
     0.85
    ]
   ],
   "synth": [
    [
     "fenv",
     0.2,
     0.7
    ],
    [
     "res",
     0.35,
     0.75
    ],
    [
     "lvl1",
     0.5,
     0.85
    ]
   ],
   "pedals": [
    [
     "acid.density",
     0.2,
     0.9
    ],
    [
     "acid.accent",
     0.25,
     0.6
    ]
   ],
   "what": "Adds notes, accents and squelch in four 8-bar steps, so each phrase is busier than the last.",
   "kind": "Own"
  },
  {
   "id": "phaser-rate-16",
   "name": "Phaser rate",
   "bars": 16,
   "curve": "linear",
   "shape": [
    [
     0,
     0
    ],
    [
     0.9,
     1
    ],
    [
     1,
     0.2
    ]
   ],
   "synth": [
    [
     "lfo1r",
     0.15,
     3
    ],
    [
     "spr1",
     0.4,
     0.9
    ]
   ],
   "pedals": [
    [
     "phase.drift",
     0.1,
     0.75
    ]
   ],
   "what": "Speeds the sweep up from one cycle per 2 bars to several per beat, then drops back at the turn.",
   "kind": "Own"
  },
  {
   "id": "res-rise-8",
   "name": "Resonance rise before a drop",
   "bars": 8,
   "curve": "exp",
   "shape": [
    [
     0,
     0
    ],
    [
     1,
     1
    ]
   ],
   "synth": [
    [
     "res",
     0.1,
     0.85
    ],
    [
     "cut",
     700,
     2600
    ]
   ],
   "pedals": [
    [
     "acid.accent",
     0.3,
     0.85
    ]
   ],
   "what": "Resonance and cutoff climb slowly, then fast, over the 8 bars before a drop; the curve restarts (snaps back) on the downbeat of the drop.",
   "kind": "Convention"
  },
  {
   "id": "trip-arc-64",
   "name": "Trip macro arc",
   "bars": 64,
   "curve": "linear",
   "shape": [
    [
     0,
     0.1
    ],
    [
     0.25,
     0.2
    ],
    [
     0.375,
     0.6
    ],
    [
     0.49,
     0.85
    ],
    [
     0.5,
     1
    ],
    [
     0.75,
     1
    ],
    [
     0.76,
     0.25
    ],
    [
     1,
     0.15
    ]
   ],
   "sections": [
    [
     "intro",
     0,
     16
    ],
    [
     "build",
     16,
     32
    ],
    [
     "drop",
     32,
     48
    ],
    [
     "break",
     48,
     64
    ]
   ],
   "synth": [
    [
     "m1",
     0,
     1
    ],
    [
     "m2",
     0,
     0.8
    ],
    [
     "cut",
     900,
     5000
    ]
   ],
   "pedals": [
    [
     "trip",
     0,
     1
    ],
    [
     "arc.depth",
     0.2,
     0.9
    ]
   ],
   "what": "One macro across a 64-bar section: low in the intro, rising through the build, full in the drop, pulled back in the break.",
   "kind": "Own"
  },
  {
   "id": "sub-duck-8",
   "name": "Sub-level duck (Pump-style)",
   "bars": 8,
   "curve": "linear",
   "shape": [
    [
     0,
     0.3
    ],
    [
     1,
     1
    ]
   ],
   "beat": [
    [
     0,
     1
    ],
    [
     0.04,
     1
    ],
    [
     0.22,
     0.12
    ],
    [
     0.25,
     0
    ]
   ],
   "synth": [
    [
     "sub",
     0.9,
     0.25
    ]
   ],
   "pedals": [],
   "pump": {
    "preset": "Psy roll",
    "band": "Sub",
    "depth": [
     2,
     6
    ]
   },
   "what": "Ducks the sub on every beat with Spektra Pump's \"Psy roll\" curve; the duck gets deeper over 8 bars.",
   "kind": "Convention"
  },
  {
   "id": "break-close-8",
   "name": "Filter close into a break",
   "bars": 8,
   "curve": "smooth",
   "shape": [
    [
     0,
     1
    ],
    [
     1,
     0
    ]
   ],
   "synth": [
    [
     "cut",
     300,
     5200
    ],
    [
     "ad",
     90,
     400
    ]
   ],
   "pedals": [
    [
     "chance.prob",
     0.55,
     0.9
    ]
   ],
   "what": "Closes the filter and lengthens the decay over 8 bars, so the break sounds further away and thinner.",
   "kind": "Convention"
  }
 ],
 "synthPresets": {
  "Psy roll bass": {
   "lane": "bass",
   "source": "Spektra Synth mockup, synth-ui.js PRESETS.",
   "v": {
    "mode": 1,
    "retrig": 1,
    "sub": 0.7,
    "ftype": 1,
    "cut": 600,
    "res": 0.15,
    "fenv": 0.45,
    "fa": 0,
    "fd": 80,
    "fs": 0,
    "fr": 40,
    "aa": 0.5,
    "ad": 90,
    "as": 0,
    "ar": 30,
    "velf": 0.3,
    "lvl1": 0.75
   },
   "routes": [
    {
     "src": "vel",
     "dst": "cut",
     "depth": 0.25,
     "on": 1
    }
   ]
  },
  "Formant pluck": {
   "lane": "lead",
   "source": "Spektra Synth mockup, synth-ui.js PRESETS.",
   "v": {
    "tbl1": 4,
    "pos1": 0.35,
    "on2": 1,
    "tbl2": 3,
    "pos2": 0.5,
    "lvl2": 0.45,
    "semi2": 12,
    "uni1": 3,
    "det1": 0.2,
    "spr1": 0.7,
    "cut": 3800,
    "res": 0.25,
    "fenv": 0.35,
    "fd": 260,
    "fs": 0.1,
    "ad": 420,
    "as": 0.2,
    "ar": 240,
    "bend1": 0.2
   },
   "routes": [
    {
     "src": "lfo1",
     "dst": "pos1",
     "depth": 0.3,
     "on": 1
    },
    {
     "src": "env2",
     "dst": "cut",
     "depth": 0.25,
     "on": 1
    },
    {
     "src": "m1",
     "dst": "pos2",
     "depth": 0.5,
     "on": 1
    }
   ]
  },
  "Tek stab": {
   "lane": "stab",
   "source": "Spektra Synth mockup, synth-ui.js PRESETS.",
   "v": {
    "tbl1": 5,
    "pos1": 0.55,
    "on2": 1,
    "tbl2": 6,
    "pos2": 0.3,
    "lvl2": 0.6,
    "semi2": -12,
    "cut": 1800,
    "res": 0.45,
    "drive": 8,
    "fenv": 0.5,
    "fd": 140,
    "fs": 0,
    "ad": 180,
    "as": 0,
    "ar": 80,
    "sqz1": 0.25
   },
   "routes": [
    {
     "src": "env2",
     "dst": "pos1",
     "depth": 0.4,
     "on": 1
    },
    {
     "src": "lfo2",
     "dst": "res",
     "depth": 0.2,
     "on": 1
    },
    {
     "src": "m2",
     "dst": "sqz1",
     "depth": 0.6,
     "on": 1
    }
   ]
  },
  "Glass pad": {
   "lane": "pad",
   "source": "Spektra Synth mockup, synth-ui.js PRESETS.",
   "v": {
    "tbl1": 3,
    "pos1": 0.2,
    "on2": 1,
    "tbl2": 2,
    "semi2": 19,
    "lvl2": 0.35,
    "uni1": 5,
    "det1": 0.3,
    "spr1": 0.9,
    "ftype": 0,
    "cut": 5200,
    "res": 0.05,
    "aa": 600,
    "ad": 1200,
    "as": 0.7,
    "ar": 1800,
    "fa": 900,
    "fd": 2000,
    "fs": 0.5,
    "fenv": 0.2,
    "lfo1r": 0.15
   },
   "routes": [
    {
     "src": "lfo1",
     "dst": "pos1",
     "depth": 0.45,
     "on": 1
    },
    {
     "src": "lfo2",
     "dst": "pan2",
     "depth": 0.3,
     "on": 1
    },
    {
     "src": "rnd",
     "dst": "pos2",
     "depth": 0.2,
     "on": 1
    }
   ]
  },
  "Acid 303": {
   "lane": "acid",
   "source": "Original (this pack).",
   "what": "Mono legato saw through a squelchy 24 dB low-pass; velocity (accent) opens it, slides glide.",
   "v": {
    "mode": 2,
    "retrig": 0,
    "glide": 60,
    "tbl1": 0,
    "lvl1": 0.8,
    "ftype": 1,
    "cut": 380,
    "res": 0.72,
    "drive": 9,
    "fenv": 0.55,
    "velf": 0.45,
    "fa": 0,
    "fd": 180,
    "fs": 0,
    "fr": 60,
    "aa": 0.5,
    "ad": 260,
    "as": 0.6,
    "ar": 40
   },
   "routes": [
    {
     "src": "vel",
     "dst": "cut",
     "depth": 0.2,
     "on": 1
    },
    {
     "src": "m1",
     "dst": "res",
     "depth": 0.3,
     "on": 1
    },
    {
     "src": "lfo1",
     "dst": "cut",
     "depth": 0.12,
     "on": 1
    }
   ]
  },
  "Phasing lead": {
   "lane": "lead",
   "source": "Original (this pack).",
   "what": "Wide detuned saw pluck; LFO 1 sweeps osc 2's pulse width and pan: a slow phasing movement.",
   "v": {
    "tbl1": 0,
    "uni1": 3,
    "det1": 0.12,
    "spr1": 0.8,
    "on2": 1,
    "tbl2": 3,
    "pos2": 0.3,
    "lvl2": 0.5,
    "cent2": 7,
    "ftype": 1,
    "cut": 3200,
    "res": 0.2,
    "fenv": 0.3,
    "fd": 160,
    "fs": 0.2,
    "aa": 1,
    "ad": 180,
    "as": 0.3,
    "ar": 160,
    "lfo1r": 0.3
   },
   "routes": [
    {
     "src": "lfo1",
     "dst": "pos2",
     "depth": 0.4,
     "on": 1
    },
    {
     "src": "lfo1",
     "dst": "pan2",
     "depth": 0.35,
     "on": 1
    },
    {
     "src": "lfo2",
     "dst": "bend1",
     "depth": 0.15,
     "on": 1
    }
   ]
  },
  "Rolling sub": {
   "lane": "bass",
   "source": "Original (this pack).",
   "what": "A clean sine roll for the lowest octave: short, no sustain, restarted at phase 0.",
   "v": {
    "mode": 1,
    "retrig": 1,
    "tbl1": 2,
    "lvl1": 0.9,
    "sub": 0,
    "ftype": 0,
    "cut": 420,
    "res": 0,
    "fenv": 0.2,
    "fd": 60,
    "fs": 0,
    "aa": 0.5,
    "ad": 75,
    "as": 0,
    "ar": 20,
    "velf": 0.2
   },
   "routes": [
    {
     "src": "vel",
     "dst": "lvl1",
     "depth": 0.15,
     "on": 1
    }
   ]
  },
  "Hat noise": {
   "lane": "hats",
   "source": "Original (this pack).",
   "what": "Noise through a high-pass with a very short decay; Random nudges the cutoff on each hit.",
   "v": {
    "on1": 0,
    "noise": 0.85,
    "ftype": 3,
    "cut": 7200,
    "res": 0.2,
    "aa": 0.2,
    "ah": 0,
    "ad": 32,
    "as": 0,
    "ar": 18,
    "mode": 0
   },
   "routes": [
    {
     "src": "rnd",
     "dst": "cut",
     "depth": 0.08,
     "on": 1
    },
    {
     "src": "vel",
     "dst": "ad",
     "depth": 0.25,
     "on": 1
    }
   ]
  },
  "Tek rumble": {
   "lane": "bass",
   "source": "Original (this pack).",
   "what": "The Tek table driven low in the octave, LFO 2 wobbling the cutoff about once per 16th.",
   "v": {
    "mode": 1,
    "tbl1": 5,
    "pos1": 0.2,
    "lvl1": 0.8,
    "ftype": 1,
    "cut": 220,
    "res": 0.35,
    "drive": 14,
    "fenv": 0.3,
    "fd": 200,
    "fs": 0.2,
    "aa": 2,
    "ad": 400,
    "as": 0.5,
    "ar": 300,
    "lfo2r": 2.9
   },
   "routes": [
    {
     "src": "lfo2",
     "dst": "cut",
     "depth": 0.25,
     "on": 1
    },
    {
     "src": "env2",
     "dst": "pos1",
     "depth": 0.3,
     "on": 1
    }
   ]
  },
  "Off-beat stab": {
   "lane": "stab",
   "source": "Original (this pack).",
   "what": "A short, wide PWM + Acid-table stab; velocity opens the filter, Macro 1 scans the table.",
   "v": {
    "tbl1": 3,
    "pos1": 0.35,
    "uni1": 4,
    "det1": 0.25,
    "spr1": 0.9,
    "on2": 1,
    "tbl2": 6,
    "pos2": 0.4,
    "semi2": 7,
    "lvl2": 0.5,
    "ftype": 1,
    "cut": 2400,
    "res": 0.25,
    "fenv": 0.4,
    "fd": 120,
    "fs": 0,
    "aa": 1,
    "ad": 220,
    "as": 0,
    "ar": 120
   },
   "routes": [
    {
     "src": "vel",
     "dst": "cut",
     "depth": 0.25,
     "on": 1
    },
    {
     "src": "m1",
     "dst": "pos1",
     "depth": 0.5,
     "on": 1
    }
   ]
  }
 }
};

/*
 * Spektra pack loader: shared by the Synth and Pedals mockups (browser), Node and Max v8 (plain ES5, no DOM).
 *
 *   var pack = SpektraPack.load(data)      data = the parsed spektra-pack.json (default: SPEKTRA_PACK_DATA from spektra-pack.data.js)
 *   pack.kits / pack.patterns / pack.automation / pack.synthPresets      the raw lists
 *   pack.kit(id) / pattern(id) / curve(id) / preset(name)                 lookups (kits also by name)
 *   pack.events(patternId, bars)           [{ step, note, vel, len, accent, slide }] in 16ths, repeated to fill `bars`
 *   pack.kitEvents(kitId)                  { lane: events } over the kit's length
 *   pack.value(curveId, bar)               the curve's 0-1 value at a bar position (float, loops over the curve's bars;
 *                                          beat-shaped curves such as the Pump duck multiply in the per-beat shape)
 *   pack.synthValues(curveId, bar, toU, fromU)   { param: value } for the Synth; toU/fromU map a value to the knob's 0-1 scale
 *                                          and back (the Synth UI's uOf / vOf), so Hz and ms move like the knob does
 *   pack.pedalsValues(curveId, bar)        { "acid.density": v, "trip": v, ... } for Pedals
 *   pack.applyPedals(state, curveId, bar)  writes those into a PedalsEngine state (S.pedals[p].k[k], S.trip)
 *   pack.pedalsLane(patternId, maxLen)     the pattern as a Pedals lane: { steps (padded to maxLen, default 32), root, len }
 *   pack.section(curveId, bar)             the named section at that bar (Trip arc: intro / build / drop / break), or null
 *   pack.toMidi(patternId, bpm)            a one-track Standard MIDI File (Uint8Array), 96 PPQ, slides as overlaps
 *   pack.toPedals(state, kitId)            loads a kit into a PedalsEngine state: tempo, key, mode and every lane it has
 *                                          (notes re-based to Pedals' lane octaves; 4-bar lanes become variations A = bars 1-2,
 *                                          B = bars 3-4; Lead 2 goes to the Stab lane when the kit has no stab; missing lanes mute)
 */
var SpektraPack = (function () {
    "use strict";
    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
    function load(data) {
        if (!data && typeof SPEKTRA_PACK_DATA !== "undefined") data = SPEKTRA_PACK_DATA;
        if (!data || data.format !== "spektra-pack") throw new Error("not a Spektra pack");
        var P = {}, K = {}, A = {}, i;
        for (i = 0; i < data.patterns.length; i++) P[data.patterns[i].id] = data.patterns[i];
        for (i = 0; i < data.kits.length; i++) { K[data.kits[i].id] = data.kits[i]; K[data.kits[i].name] = data.kits[i]; }
        for (i = 0; i < data.automation.length; i++) { A[data.automation[i].id] = data.automation[i]; A[data.automation[i].name] = data.automation[i]; }

        function events(id, bars) {
            var p = P[id]; if (!p) return [];
            var n = (bars || p.bars) * 16, out = [];
            for (var s = 0; s < n; s++) {
                var st = p.steps[s % p.steps.length]; if (!st) continue;
                out.push({ step: s, note: p.root + st.n, vel: st.v, len: st.l, accent: !!st.a, slide: !!st.s });
            }
            return out;
        }
        function kitEvents(id) {
            var k = K[id], o = {}; if (!k) return o;
            for (var lane in k.lanes) o[lane] = events(k.lanes[lane], k.bars);
            return o;
        }
        // shape interpolation: linear, smooth (cosine), exp (slow start, fast end), step (hold until the next point)
        function shapeAt(pts, curve, u) {
            if (u <= pts[0][0]) return pts[0][1];
            for (var j = 1; j < pts.length; j++) {
                if (u > pts[j][0]) continue;
                var a = pts[j - 1], b = pts[j], t = b[0] > a[0] ? (u - a[0]) / (b[0] - a[0]) : 1;
                if (curve === "step") return a[1];
                if (curve === "smooth") t = 0.5 - 0.5 * Math.cos(Math.PI * t);
                else if (curve === "exp") t = (Math.exp(3 * t) - 1) / (Math.exp(3) - 1);
                return a[1] + (b[1] - a[1]) * t;
            }
            return pts[pts.length - 1][1];
        }
        function value(id, bar) {
            var c = A[id]; if (!c) return 0;
            var b = ((bar % c.bars) + c.bars) % c.bars, v = shapeAt(c.shape, c.curve, b / c.bars);
            if (c.beat) v *= shapeAt(c.beat, "linear", (bar * 4) % 1);
            return clamp(v, 0, 1);
        }
        function synthValues(id, bar, toU, fromU) {
            var c = A[id], o = {}; if (!c) return o;
            var v = value(id, bar);
            for (var j = 0; j < c.synth.length; j++) {
                var t = c.synth[j], pid = t[0];
                if (toU && fromU) { var u0 = toU(pid, t[1]), u1 = toU(pid, t[2]); o[pid] = fromU(pid, u0 + (u1 - u0) * v); }
                else o[pid] = t[1] + (t[2] - t[1]) * v;
            }
            return o;
        }
        function pedalsValues(id, bar) {
            var c = A[id], o = {}; if (!c) return o;
            var v = value(id, bar);
            for (var j = 0; j < c.pedals.length; j++) { var t = c.pedals[j]; o[t[0]] = t[1] + (t[2] - t[1]) * v; }
            return o;
        }
        function applyPedals(S, id, bar) {
            var o = pedalsValues(id, bar);
            for (var path in o) {
                if (path === "trip") { S.trip = o[path]; continue; }
                var d = path.split("."), ped = S.pedals && S.pedals[d[0]];
                if (ped && ped.k && d[1] in ped.k) ped.k[d[1]] = o[path];
            }
            return o;
        }
        function pedalsLane(id, maxLen) {
            var p = P[id]; if (!p) return null;
            maxLen = maxLen || 32;
            var steps = [];
            for (var s = 0; s < maxLen; s++) { var st = p.steps[s % p.steps.length]; steps.push(st ? { v: st.v, n: st.n, l: st.l, a: !!st.a, s: !!st.s } : null); }
            return { steps: steps, root: p.root, len: Math.min(maxLen, p.steps.length) };
        }
        function section(id, bar) {
            var c = A[id]; if (!c || !c.sections) return null;
            var b = ((bar % c.bars) + c.bars) % c.bars;
            for (var j = 0; j < c.sections.length; j++) if (b >= c.sections[j][1] && b < c.sections[j][2]) return c.sections[j][0];
            return null;
        }
        function toMidi(id, bpm) {
            var p = P[id]; if (!p) return null;
            var PPQ = 96, T16 = 24, end = p.bars * 16 * T16, ev = [], ch = p.lane === "kick" || p.lane === "hats" ? 9 : 0;
            var list = events(id);
            for (var j = 0; j < list.length; j++) {
                var e = list[j], t = e.step * T16, nx = list[j + 1], len = Math.max(1, Math.round(e.len * T16));
                if (e.slide && nx) len = Math.max(len, (nx.step - e.step) * T16 + T16 / 4);      // slides overlap the next note
                else if (nx && t + len > nx.step * T16) len = nx.step * T16 - t;
                if (t + len > end) len = end - t;
                var note = p.lane === "hats" ? (p.steps[e.step % p.steps.length].n ? 46 : 42) : e.note;   // GM closed / open hat
                ev.push([t, 0x90 | ch, note, e.vel], [t + len, 0x80 | ch, note, 0]);
            }
            ev.sort(function (a, b) { return a[0] - b[0] || ((a[1] & 0xf0) === 0x80 ? -1 : 1); });
            function vlq(n) { var b = [n & 0x7f]; n >>= 7; while (n) { b.unshift((n & 0x7f) | 0x80); n >>= 7; } return b; }
            var us = Math.round(60000000 / (bpm || p.bpm || 140)), tr = [0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255, 0, 0xff, 0x58, 4, 4, 2, 24, 8], nm = p.name, last = 0;
            tr.push(0, 0xff, 0x03); tr = tr.concat(vlq(nm.length)); for (j = 0; j < nm.length; j++) tr.push(nm.charCodeAt(j) & 0x7f);
            for (j = 0; j < ev.length; j++) { tr = tr.concat(vlq(ev[j][0] - last), [ev[j][1], ev[j][2], ev[j][3]]); last = ev[j][0]; }
            tr = tr.concat(vlq(end - last), [0xff, 0x2f, 0]);
            var L = tr.length, out = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, PPQ, 0x4d, 0x54, 0x72, 0x6b, (L >>> 24) & 255, (L >> 16) & 255, (L >> 8) & 255, L & 255].concat(tr);
            return new Uint8Array(out);
        }
        // Pedals plays S.root + lane octave + n (engine.js: bass 0, acid 12, stab 24, lead 36; drums as they are)
        var PEDAL_OCT = { bass: 0, acid: 12, stab: 24, lead: 36 }, NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
        var MODES = { minor: 0, phrygian: 1, harmonic: 2, phrydom: 3 };
        function toPedals(S, kitId) {
            var k = K[kitId]; if (!k || !S || !S.lanes) return null;
            var pc = k.key ? NOTES.indexOf(k.key.root) : 9, R = 28 + ((pc - 4 + 12) % 12);                     // bass root E1 .. D#2
            S.bpm = k.bpm; S.root = R;
            if (S.pedals && S.pedals.scale) { S.pedals.scale.k.key = pc; if (k.key && MODES[k.key.mode] !== undefined) S.pedals.scale.k.mode = MODES[k.key.mode]; }
            if (k.acidStyle) S.acidStyle = k.acidStyle;
            var map = {}; for (var ln in k.lanes) map[ln] = k.lanes[ln];
            if (!map.stab && map.lead2) map.stab = map.lead2;
            for (var i = 0; i < S.lanes.length; i++) {
                var L = S.lanes[i], pid = map[L.id], p = P[pid];
                if (!p) { L.mute = true; continue; }
                var shift = L.id in PEDAL_OCT ? p.root - (R + PEDAL_OCT[L.id]) : 0, vars = [];
                var reb = function (st) { return st ? { v: st.v, n: st.n + shift, l: st.l, a: !!st.a, s: !!st.s } : null; };
                for (var b = 0; b < 2; b++) {                                                                     // variations A and B: 32 steps each
                    var seg = []; for (var q = 0; q < 32; q++) seg.push(reb(p.steps[(b * 32 + q) % p.steps.length]));
                    vars.push(seg);
                }
                L.vars = [vars[0], vars[1], vars[0].slice(), vars[1].slice()];
                L.len = Math.min(32, p.steps.length); L["var"] = 0; L.mute = false;
            }
            return S;
        }
        return {
            toPedals: toPedals,
            data: data, name: data.name, lanes: data.lanes, kits: data.kits, patterns: data.patterns, automation: data.automation, synthPresets: data.synthPresets, acid: data.acid,
            kit: function (id) { return K[id] || null; }, pattern: function (id) { return P[id] || null; }, curve: function (id) { return A[id] || null; },
            preset: function (name) { return data.synthPresets[name] || null; },
            events: events, kitEvents: kitEvents, value: value, synthValues: synthValues, pedalsValues: pedalsValues, applyPedals: applyPedals,
            pedalsLane: pedalsLane, section: section, toMidi: toMidi
        };
    }
    return { load: load, version: 1 };
})();

/*
 * Spektra XenoPineal: the device core (runs in the strip v8ui; Node tests run it with a mocked LiveAPI).
 *
 * JS computes patterns only. It never schedules notes: it fills a table of the next bar (48 slots per beat,
 * 2 bars in a ring) that the patch plays from a transport-synced metro through makenote. The patch tells it
 * which bar is playing ("bar n"); it answers by writing bar n+1 into the other half of the ring.
 *
 * In:  k <name> <value>          a parameter (pedal knobs, footswitches, Trip, Lane, Kit, Automation, Play, Write options)
 *      bar <n>                   bar n (0-based, from the song start) has started
 *      transport <0|1>           Live's transport stopped / started
 *      write clip | write arrangement | transform | revert     (LOM actions: the patch sends them through [deferlow];
 *                                the Live API can't be used in Max's high-priority thread)
 *      act <json>                an edit from the big window (same actions as the strip's canvas)
 *      pad <index>               pad override menu (0 = auto)
 *      scan                      look at the track's instrument again
 * Out: tbl remove <i> / tbl store <i> <pitch vel ms>...   the note table (coll)
 *      param <name> <value>      set a Live parameter (kit load moves Key / Mode; canvas drags)
 *      info <line> <text>        the strip's status lines (line 3: what the last action did, or its error)
 *      padmenu clear / padmenu append <text>                  the pad override menu
 *      flush                     all notes off (transport stop, Play off)
 *      sync                      the window views re-read the state Dict
 */
var PedalsCore = (function () {
    "use strict";
    var E = PedalsEngine, PACK = null;
    try { PACK = SpektraPack.load(); } catch (e) { PACK = null; }
    var LANES = ["kick", "bass", "acid", "lead", "lead2", "hats", "stab"];
    var LANE_LABEL = { kick: "Kick", bass: "Bass", acid: "Acid", lead: "Lead", lead2: "Lead 2", hats: "Hats", stab: "Stab" };
    var ENGINE_LANE = { kick: 0, bass: 1, acid: 2, lead: 3, lead2: 3, hats: 4, stab: 5 };
    var PITCHED = { bass: 1, acid: 1, lead: 1, lead2: 1 };
    var SLOTS = 192, RING = 384, PPB = 48;          // slots per bar (48 per beat, 4/4), ring of 2 bars
    var LEN_MENU = [1, 2, 4, 8, 16, 32, 64];
    var SECTIONS = [["intro", "Intro", 1, 0.3, 0.45], ["build", "Build", 1, 0.45, 0.92], ["drop", "Drop", 2, 1, 1], ["break", "Break", 1, 0.18, 0.3], ["drop2", "Drop 2", 2, 1, 1], ["outro", "Outro", 1, 0.6, 0.2]];
    // parameter name <-> state path. Continuous knobs are 0-100 % in Live, 0-1 in the engine.
    var KNOBS = [];
    E.PEDALS.forEach(function (P) {
        P.knobs.forEach(function (kd) { KNOBS.push({ name: P.label + " " + kd.label, pid: P.id, kid: kd.id, pct: !kd.options && !kd.int, def: kd }); });
    });
    var KBY = {}; KNOBS.forEach(function (k) { KBY[k.name] = k; });

    function create(io) {
        // io: { out(list...), LiveAPI, Dict, post, now() }
        var S = E.defaultState(), st = { play: 0, lane: 0, kit: 0, curve: 0, len: 4, target: 0, place: 0, thru: 1, bar: -1, playing: 0, pad: 0, tempo: 0, status: null };
        var dictDirty = false, lastDict = -1e9;
        var inst = { kind: "none", name: "", pads: [], map: {} }, trackName = "", ver = 1, dictName = "", fills = {}, lastWrite = null, rendered = {}, info = ["", "", ""];
        var out = function () { io.out.apply(null, Array.prototype.slice.call(arguments)); };
        var pset = function (name, v) { out("param", String(name).replace(/ /g, "_"), v); };   // to the Live parameter (route names have no spaces)
        S.pedals.arc.on = false;

        // ---------------------------------------------- lane + kit
        function laneId() {
            if (st.lane > 0) return LANES[st.lane - 1];
            var n = trackName.toLowerCase();
            if (/kick|\bbd\b|bassdrum/.test(n)) return "kick";
            if (/lead ?2|lead2|answer|echo/.test(n)) return "lead2";
            if (/acid|303/.test(n)) return "acid";
            if (/lead|pluck|arp|melod|synth/.test(n)) return "lead";
            if (/hat|\bhh\b|perc|top|shaker|ride/.test(n)) return "hats";
            if (/stab|chord|pad|clap|snare/.test(n)) return "stab";
            return "bass";
        }
        function li() { return ENGINE_LANE[laneId()]; }
        function loadKit(index, moveParams) {
            if (!PACK || !PACK.kits[index]) return;
            var k = PACK.kits[index];
            PACK.toPedals(S, k.id); S.kit = k.id; S.arc = S.arc || null;
            S.pedals.arc.on = false;
            // Lead 2: the kit's own pattern on the lead lane (else the lead, a fifth up, a dotted 8th later)
            var L3 = S.lanes[3];
            S.lead2 = null;
            if (k.lanes.lead2) { var pl = PACK.pedalsLane(k.lanes.lead2, 32), pat = PACK.pattern(k.lanes.lead2), sh = pat.root - (S.root + 36); S.lead2 = { steps: pl.steps.map(function (x) { return x ? { v: x.v, n: x.n + sh, l: x.l, a: x.a, s: x.s } : null; }), len: pl.len }; }
            else if (!L3.mute) { var src = L3.vars[0], o = []; for (var i = 0; i < 32; i++) { var x = src[(i + 29) % 32]; o.push(x ? { v: Math.round(x.v * 0.8), n: x.n + 7, l: x.l, a: false, s: false } : null); } S.lead2 = { steps: o, len: L3.len }; }
            if (moveParams) { pset("Scale Key", S.pedals.scale.k.key); pset("Scale Mode", S.pedals.scale.k.mode); }
            changed();
        }
        // the state the engine renders for this device's lane (Lead 2 swaps its pattern into the lead lane)
        function laneState() {
            var id = laneId();
            if (id !== "lead2" || !S.lead2) return S;
            var T = JSON.parse(JSON.stringify(S)); T.lanes[3].vars[T.lanes[3].var] = T.lead2.steps.slice(); T.lanes[3].len = T.lead2.len; T.lanes[3].mute = false;
            return T;
        }

        // ---------------------------------------------- instrument: Drum Rack pads or pitched
        // ---------------------------------------------- Live API, read the way v8 returns it
        // get() gives a number, or a list ("id 3 id 4" style lists as arrays, a name as a one-element list); ids can
        // come as numbers or strings. These readers accept every form.
        function api(path) { return new io.LiveAPI(null, path); }
        function flat(v) { if (v == null) return []; if (typeof v === "string") return v.split(/\s+/).filter(function (x) { return x !== ""; }); if (typeof v === "object" && v.length !== undefined) return Array.prototype.slice.call(v); return [v]; }
        function ids(list) { var a = flat(list), o = []; for (var i = 0; i + 1 < a.length; i++) if (String(a[i]) === "id") { if (+a[i + 1] > 0) o.push(+a[i + 1]); i++; } return o; }
        function num(v) { var a = flat(v); return a.length ? +a[0] : 0; }
        function text(o, prop) { var a = flat(o.get(prop)); return a.join(" ").replace(/^"(.*)"$/, "$1"); }
        function idOf(o) { return o ? +o.id || 0 : 0; }
        function parentOf(o) { var p = ids(o.get("canonical_parent")); return p.length ? api("id " + p[0]) : null; }
        // the track this device is on (also from inside a rack: up through the chains)
        function thisTrack() { var o = api("this_device"); for (var k = 0; o && idOf(o) > 0 && k < 8; k++) { o = parentOf(o); if (o && String(o.type) === "Track") return o; } return null; }
        function onTrack(o, tr) { for (var k = 0; o && idOf(o) > 0 && k < 4; k++) { if (idOf(o) === idOf(tr)) return true; o = parentOf(o); } return false; }
        function later(fn) { if (io.defer) io.defer(fn); else fn(); }
        function scan() {
            inst = { kind: "none", name: "", pads: [], map: {} };
            try {
                var tr = thisTrack();
                if (!tr) throw new Error("no track");
                trackName = text(tr, "name");
                var devs = ids(tr.get("devices"));
                for (var i = 0; i < devs.length; i++) {
                    var d = api("id " + devs[i]);
                    if (num(d.get("type")) !== 1) continue;
                    inst.name = text(d, "name"); inst.cls = text(d, "class_name");
                    if (num(d.get("can_have_drum_pads"))) {
                        inst.kind = "drums";
                        var pads = ids(d.get("drum_pads"));
                        for (var j = 0; j < pads.length; j++) {
                            var pd = api("id " + pads[j]);
                            if (!ids(pd.get("chains")).length) continue;
                            inst.pads.push({ name: text(pd, "name"), note: num(pd.get("note")) });
                        }
                    } else inst.kind = "pitched";
                    break;
                }
            } catch (e) { io.post("Spektra XenoPineal: instrument scan failed: " + e + "\n"); }
            mapPads(); padMenu(); status(); changed();
        }
        function findPad(res) { for (var r = 0; r < res.length; r++) for (var i = 0; i < inst.pads.length; i++) if (res[r].test(inst.pads[i].name.toLowerCase())) return inst.pads[i]; return null; }
        function mapPads() {
            inst.map = {};
            if (inst.kind !== "drums") return;
            var kick = findPad([/kick/, /\bbd\b/, /bass ?drum/]), ch = findPad([/closed/, /\bch\b/, /\bhh\b/, /hi.?hat/, /hat/]), oh = findPad([/open/, /\boh\b/]);
            var stab = findPad([/stab/, /perc/, /clap/, /snare/, /\bsd\b/]);
            if (kick) inst.map.kick = kick; if (ch) inst.map.hats = ch; if (oh) inst.map.hatsOpen = oh; if (stab) inst.map.stab = stab;
            var id = laneId();
            if (st.pad > 0 && inst.pads[st.pad - 1]) inst.map[id === "hats" ? "hats" : id] = inst.pads[st.pad - 1];
        }
        function padMenu() {
            out("padmenu", "clear"); out("padmenu", "append", inst.kind === "drums" ? "Pad: auto" : "Pad: —");
            inst.pads.forEach(function (p) { out("padmenu", "append", p.note + " " + p.name); });
        }
        // MIDI pitch(es) for a generated note on this track's instrument
        function playPitch(n) {
            var id = laneId();
            if (inst.kind === "drums") {
                if (id === "kick" && inst.map.kick) return inst.map.kick.note;
                if (id === "hats") { if (n.p === 46 && inst.map.hatsOpen) return inst.map.hatsOpen.note; if (inst.map.hats) return inst.map.hats.note; }
                if (id === "stab" && inst.map.stab) return inst.map.stab.note;
                return n.p;
            }
            if (inst.kind === "pitched" && (id === "kick" || id === "hats")) return n.p === 46 ? 62 : 60;   // one-shots in Simpler play at their own pitch (C3)
            return n.p;
        }
        function status() {
            var id = laneId(), k = PACK && S.kit ? PACK.kit(S.kit) : null;
            var i1 = (inst.kind === "drums" ? "Drum Rack \"" + inst.name + "\" · " + inst.pads.length + " pads" : inst.kind === "pitched" ? inst.name + " · pitched, in " + E.NOTE[S.root % 12] + " " + E.MODES[S.pedals.scale.k.mode].label : "no instrument after XenoPineal");
            var m = inst.kind === "drums" ? (inst.map[id === "hats" ? "hats" : id] ? LANE_LABEL[id] + " → " + inst.map[id === "hats" ? "hats" : id].note + " " + inst.map[id === "hats" ? "hats" : id].name + (id === "hats" && inst.map.hatsOpen ? " / open " + inst.map.hatsOpen.note : "") : LANE_LABEL[id] + " → no matching pad: pick one") : LANE_LABEL[id] + (st.lane ? "" : " (from the track name)");
            info[0] = i1; info[1] = m; info[2] = info[2] || (k ? "kit " + k.name : "");
            out("info", 1, info[0]); out("info", 2, info[1]); out("info", 3, info[2]);
        }
        // the last action's result: status line 3, and a banner in the strip and the window for a few seconds
        function say(s, err) { info[2] = (err ? "⚠ " : "") + s; st.status = { text: s, err: !!err, t: Date.now() }; out("info", 3, info[2]); ver++; dictDirty = true; }
        // every Live API action: errors go to the Max console and the status line, never silently
        function lom(label, fn) {
            try { return fn(); }
            catch (e) { var m = String(e && e.message || e); io.post("Spektra XenoPineal: " + label + " failed: " + m + "\n"); say(label + " failed: " + m, true); return -1; }
        }

        // ---------------------------------------------- the bar table
        function barNotes(bar) {
            var T = laneState(), i = li(), opts = { fills: fills };
            if (PACK && S.curve && S.curveOn) { T = T === S ? JSON.parse(JSON.stringify(S)) : T; PACK.applyPedals(T, S.curve, bar); }
            T.lanes[i].mute = false;
            return E.renderWindow(T, i, bar * 4, bar * 4 + 4, opts);
        }
        function writeBar(bar) {
            if (bar < 0) return;
            var half = bar % 2, base = half * SLOTS, slots = {}, bpm = st.tempo || S.bpm, msPerBeat = 60000 / bpm;
            if (st.play) barNotes(bar).forEach(function (n) {
                var s = Math.max(0, Math.min(SLOTS - 1, Math.round((n.b - bar * 4) * PPB)));
                (slots[s] = slots[s] || []).push(playPitch(n), n.v, Math.max(5, Math.round(n.d * msPerBeat)));
            });
            var prev = rendered[half] || {};
            Object.keys(prev).forEach(function (s) { if (!slots[s]) out("tbl", "remove", base + (+s)); });
            Object.keys(slots).forEach(function (s) { out.apply(null, ["tbl", "store", base + (+s)].concat(slots[s])); });
            rendered[half] = slots;
        }
        function refreshTable() { if (st.bar >= 0) { writeBar(st.bar); writeBar(st.bar + 1); } else { writeBar(0); writeBar(1); } }
        function changed(noTable) {
            ver++;
            if (!noTable) refreshTable();
            dictDirty = true;
        }
        // The window views read the state from a Dict. Each write makes one long Max symbol, so it is written only
        // while a window has said hello, and at most every 200 ms (device-ui.js calls this from a Task).
        function syncDict(now) {
            if (!dictDirty || !st.win || !dictName || !io.Dict || now - lastDict < 200) return false;
            try { var d = new io.Dict(dictName); d.set("state", JSON.stringify(S)); d.set("dev", JSON.stringify({ lane: laneId(), li: li(), inst: inst, info: info, status: st.status })); } catch (e) { return false; }
            dictDirty = false; lastDict = now; out("sync"); return true;
        }

        // ---------------------------------------------- parameters
        function setParam(name, v) {
            if (v === "bang") v = 1;            // live.text in Button mode outputs a bang
            v = +v;
            if (KBY[name]) { var K = KBY[name], val = K.pct ? v / 100 : v; if (S.pedals[K.pid].k[K.kid] === val) return; S.pedals[K.pid].k[K.kid] = val; if (K.pid === "scale" && K.kid === "key") S.root = E.rootFromKey(val); changed(); return; }
            var ped = /^(\w+) On$/.exec(name);
            if (ped) { var pid = E.PEDALS.filter(function (P) { return P.label === ped[1]; })[0]; if (pid && S.pedals[pid.id].on !== !!v) { S.pedals[pid.id].on = !!v; changed(); } return; }
            switch (name) {
                case "Trip": if (S.trip !== v / 100) { S.trip = v / 100; changed(); } break;
                case "Play": st.play = v ? 1 : 0; if (!st.play) out("flush"); changed(); break;
                case "Lane": st.lane = v | 0; mapPads(); status(); changed(); break;
                case "Kit": if (PACK && PACK.kits[v | 0] && PACK.kits[v | 0].id === S.kit) { st.kit = v | 0; break; } st.kit = v | 0; loadKit(st.kit, true); status(); break;
                case "Automation": st.curve = v | 0; S.curve = st.curve > 0 && PACK ? PACK.automation[st.curve - 1].id : ""; S.curveOn = !!S.curve; changed(); break;
                case "Write Length": st.len = v | 0; break;
                case "Write Target": st.target = v | 0; break;
                case "Arrange At": st.place = v | 0; break;
                case "Fill": if (v) fill(); break;
                case "Mutate": if (v) mutate(); break;
            }
        }
        function fill() {
            S.pedals.fill.on = true;
            var bar = st.bar >= 0 ? st.bar + 1 : 0;
            Object.keys(fills).forEach(function (b) { if (+b < bar - 2) delete fills[b]; });
            fills[bar] = true; say("fill at the end of bar " + (bar + 1)); changed();
        }
        function mutate() {
            var M = S.pedals.mutate, slot = M.k.slot ? "B" : "A", id = 1 + M.tree.reduce(function (a, n) { return Math.max(a, n.id); }, 0);
            var seed = E.newSeed((M.seeds[slot] || 1) ^ 0x3c5a, M.tree.length);
            M.tree.push({ id: id, seed: seed, parent: M.node }); M.node = id; M.seeds[slot] = seed;
            if (!M.on) { M.on = true; pset("Mutate On", 1); }
            say("mutation " + E.hex(seed) + " in slot " + slot); changed();
        }

        // ---------------------------------------------- LOM writes
        function notesFor(T, i, fromBeat, lenBeats, energy) {
            var U = JSON.parse(JSON.stringify(T)); U.lanes[i].mute = false;
            if (energy) U.pedals.arc.on = false;
            var list = [];
            if (energy) { var sec = E.renderBars(U, lenBeats / 4, { energy: energy, respectMute: false })[i]; list = sec; }
            else list = E.renderBars(U, Math.ceil((fromBeat + lenBeats) / 4), { respectMute: false })[i].filter(function (n) { return n.b >= fromBeat; }).map(function (n) { return { b: n.b - fromBeat, d: n.d, p: n.p, v: n.v }; });
            return list.filter(function (n) { return n.b < lenBeats - 1e-6; }).map(function (n) {
                return { pitch: playPitch(n), start_time: +n.b.toFixed(6), duration: +Math.max(1 / 64, Math.min(n.d, lenBeats - n.b)).toFixed(6), velocity: n.v };
            });
        }
        // get_all_notes_extended returns a dictionary: a JSON string, or an object (Dict in v8)
        function clipNotes(clip) {
            var r = clip.call("get_all_notes_extended"), o = r;
            if (r && typeof r === "object" && typeof r.stringify === "function") o = JSON.parse(r.stringify());
            else if (typeof r === "string") o = JSON.parse(r);
            else if (r && typeof r === "object" && r.length !== undefined) o = JSON.parse(flat(r).join(" "));
            return (o && o.notes) || [];
        }
        function strip(n) { return { pitch: n.pitch, start_time: n.start_time, duration: n.duration, velocity: n.velocity, mute: n.mute ? 1 : 0, probability: n.probability === undefined ? 1 : n.probability, velocity_deviation: n.velocity_deviation || 0 }; }
        function clipName() { var k = PACK && S.kit ? PACK.kit(S.kit) : null; return "XenoPineal " + LANE_LABEL[laneId()] + (k ? " · " + k.name : ""); }
        function plural(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }
        // Write clip, in this order: the clip selected on this track (Replace / Merge); the highlighted empty slot on
        // this track; in the Arrangement, a new clip at the loop (loop on) or at the insert marker; in the Session,
        // a new clip in the first empty slot of this track (a new scene at the end when every slot is full).
        function writeClip() {
            var T = laneState(), i = li(), tr = thisTrack();
            if (!tr) { say("can't find this device's track", true); return -1; }
            if (!num(tr.get("has_midi_input"))) { say("Write clip needs a MIDI track", true); return -1; }
            var clip = api("live_set view detail_clip");
            if (idOf(clip) > 0 && onTrack(clip, tr) && num(clip.get("is_midi_clip"))) {
                var lo = num(clip.get("loop_start")), len = num(clip.get("loop_end")) - lo, prev = clipNotes(clip).map(strip);
                var notes = notesFor(T, i, 0, len).map(function (n) { n.start_time = +(n.start_time + lo).toFixed(6); return n; });
                if (st.target === 0) clip.call("remove_notes_extended", 0, 128, lo, len);
                else notes = notes.filter(function (n) { return !prev.some(function (p) { return p.pitch === n.pitch && Math.abs(p.start_time - n.start_time) < 1e-4; }); });
                if (notes.length) clip.call("add_new_notes", { notes: notes });
                lastWrite = { kind: "clip", id: idOf(clip), prev: prev };
                say((st.target ? "merged " : "wrote ") + plural(notes.length, "note") + " into \"" + text(clip, "name") + "\" (selected clip)");
                return notes.length;
            }
            var view = "";
            try { view = text(api("live_app view"), "focused_document_view"); } catch (e) { view = ""; }
            var slots = ids(tr.get("clip_slots")), slot = api("live_set view highlighted_clip_slot");
            if (view !== "Arranger" && idOf(slot) > 0 && onTrack(slot, tr) && !num(slot.get("has_clip"))) return newSlotClip(T, i, slot, slots.indexOf(idOf(slot)), false);
            if (view === "Arranger") return newArrangementClip(T, i, tr);
            for (var k = 0; k < slots.length; k++) { var sl = api("id " + slots[k]); if (!num(sl.get("has_clip"))) return newSlotClip(T, i, sl, k, false); }
            api("live_set").call("create_scene", -1);                  // Song.create_scene(-1): a new scene at the end
            slots = ids(tr.get("clip_slots"));
            if (!slots.length) { say("no clip slot on this track", true); return -1; }
            return newSlotClip(T, i, api("id " + slots[slots.length - 1]), slots.length - 1, true);
        }
        function newSlotClip(T, i, slot, index, newScene) {
            var beats = LEN_MENU[st.len] * 4;
            slot.call("create_clip", beats);
            var cid = ids(slot.get("clip"))[0], c = cid ? api("id " + cid) : null;
            if (!c || idOf(c) <= 0) { say("Live made no clip in slot " + (index + 1), true); return -1; }
            var nn = notesFor(T, i, 0, beats);
            if (nn.length) c.call("add_new_notes", { notes: nn });
            c.set("name", clipName());
            lastWrite = { kind: "slot", id: idOf(slot) };
            say("wrote " + plural(nn.length, "note") + " into new clip \"" + clipName() + "\" (slot " + (index + 1) + (newScene ? ", new scene" : "") + ", " + plural(LEN_MENU[st.len], "bar") + ")");
            return nn.length;
        }
        function arrangementClipAt(tr, start) {
            var clips = ids(tr.get("arrangement_clips"));
            for (var c = clips.length - 1; c >= 0; c--) { var a = api("id " + clips[c]); if (Math.abs(num(a.get("start_time")) - start) < 1e-3) return a; }
            return null;
        }
        // Arrangement view: at the loop when the Arrangement loop is on, else a Write Length clip at the insert marker
        function newArrangementClip(T, i, tr) {
            var song = api("live_set"), loop = num(song.get("loop")), start, beats;
            if (loop) { start = num(song.get("loop_start")); beats = Math.min(256, num(song.get("loop_length"))); }
            else { start = num(song.get("start_time")); beats = LEN_MENU[st.len] * 4; }
            if (!(beats > 0)) beats = LEN_MENU[st.len] * 4;
            tr.call("create_midi_clip", start, beats);
            var clip = arrangementClipAt(tr, start);
            if (!clip) { say("Live made no arrangement clip at beat " + start, true); return -1; }
            var nn = notesFor(T, i, 0, beats);
            if (nn.length) clip.call("add_new_notes", { notes: nn });
            clip.set("name", clipName());
            lastWrite = { kind: "arrangement", ids: [idOf(clip)] };
            say("wrote " + plural(nn.length, "note") + " into new arrangement clip \"" + clipName() + "\" at bar " + (Math.floor(start / 4) + 1) + (loop ? " (the loop)" : " (insert marker)") + ", " + plural(beats / 4, "bar"));
            return nn.length;
        }
        function sectionsFromCues() {
            var song = api("live_set"), cues = ids(song.get("cue_points")).map(function (id) { var c = api("id " + id); return { time: num(c.get("time")), name: text(c, "name") }; });
            cues.sort(function (a, b) { return a.time - b.time; });
            return cues.map(function (c, k) {
                var end = k + 1 < cues.length ? cues[k + 1].time : c.time + 64, nm = c.name.toLowerCase(), def = SECTIONS[k % SECTIONS.length];
                var m = /intro/.test(nm) ? SECTIONS[0] : /build|rise|up/.test(nm) ? SECTIONS[1] : /drop ?2/.test(nm) ? SECTIONS[4] : /drop|main/.test(nm) ? SECTIONS[2] : /break|down/.test(nm) ? SECTIONS[3] : /outro|end/.test(nm) ? SECTIONS[5] : def;
                return { start: c.time, beats: Math.max(4, end - c.time), label: c.name || m[1], e0: m[3], e1: m[4] };
            });
        }
        function writeArrangement() {
            var T = laneState(), i = li(), tr = thisTrack();
            if (!tr) { say("can't find this device's track", true); return -1; }
            if (!num(tr.get("has_midi_input"))) { say("Write arrangement needs a MIDI track", true); return -1; }
            var secs;
            if (st.place === 1) { secs = sectionsFromCues(); if (!secs.length) { say("no locators in the Arrangement: set Arrange At to Sections", true); return -1; } }
            else { var b = 0, u = 16; secs = SECTIONS.map(function (s) { var o = { start: b * 4, beats: u * s[2] * 4, label: s[1], e0: s[3], e1: s[4] }; b += u * s[2]; return o; }); }
            var made = [], total = 0;
            secs.forEach(function (sec) {
                var bars = sec.beats / 4, en = function (bar) { return sec.e0 + (sec.e1 - sec.e0) * (bars > 1 ? bar / (bars - 1) : 1); };
                tr.call("create_midi_clip", sec.start, sec.beats);      // no documented return value: find it by its start
                var clip = arrangementClipAt(tr, sec.start);
                if (!clip) return;
                var nn = notesFor(T, i, 0, sec.beats, en);
                if (nn.length) clip.call("add_new_notes", { notes: nn });
                clip.set("name", LANE_LABEL[laneId()] + " · " + sec.label);
                made.push(idOf(clip)); total += nn.length;
            });
            lastWrite = { kind: "arrangement", ids: made };
            if (!made.length) { say("Live made no arrangement clips on this track", true); return -1; }
            say("wrote " + plural(made.length, "arrangement clip") + " (" + plural(total, "note") + ") from bar " + (Math.floor(secs[0].start / 4) + 1) + (st.place ? " at the locators" : " at the sections"));
            return made.length;
        }
        function transform() {
            var clip = api("live_set view detail_clip"), tr = thisTrack();
            if (!tr || !(idOf(clip) > 0) || !onTrack(clip, tr) || !num(clip.get("is_midi_clip"))) { say("Transform: select a MIDI clip on this track first", true); return -1; }
            var notes = clipNotes(clip), len = num(clip.get("length")), id = laneId();
            var r = E.transformNotes(S, notes, { pitched: !!PITCHED[id] && inst.kind !== "drums", root: S.root, lenBeats: len, fills: fills });
            lastWrite = { kind: "clip", id: idOf(clip), prev: notes.map(strip) };
            if (r.mods.length) clip.call("apply_note_modifications", { notes: r.mods });
            if (r.adds.length) clip.call("add_new_notes", { notes: r.adds });
            say("transformed " + plural(r.mods.length, "note") + (r.adds.length ? ", added " + r.adds.length + " (Fill)" : "") + " in \"" + text(clip, "name") + "\"");
            return r.mods.length + r.adds.length;
        }
        function revert() {
            var w = lastWrite; if (!w) { say("nothing to revert"); return -1; }
            if (w.kind === "clip") { var c = api("id " + w.id); if (idOf(c) > 0) { var now = clipNotes(c).map(function (n) { return n.note_id; }); if (now.length) c.call.apply(c, ["remove_notes_by_id"].concat(now)); if (w.prev.length) c.call("add_new_notes", { notes: w.prev }); } }
            if (w.kind === "slot") { var s = api("id " + w.id); if (idOf(s) > 0 && num(s.get("has_clip"))) s.call("delete_clip"); }
            if (w.kind === "arrangement") { var tr = thisTrack(); if (tr) w.ids.forEach(function (id) { tr.call("delete_clip", "id", id); }); }
            lastWrite = null; say("reverted the last write (" + (w.kind === "arrangement" ? "deleted " + plural(w.ids.length, "arrangement clip") : w.kind === "slot" ? "deleted the new clip" : "notes put back") + ")"); return 1;
        }

        // ---------------------------------------------- window edits (same actions as the canvas)
        function act(a) {
            var H = host, f = H[a[0]]; if (typeof f === "function") f.apply(H, a.slice(1));
        }
        var host = {
            S: function () { return S; }, ver: function () { return ver; }, playing: function () { return !!st.playing; }, beat: function () { return st.beat || 0; },
            err: function (m) { io.post(m + "\n"); }, begin: function () { }, fillPending: function () { var b = st.bar; for (var k in fills) if (+k > b) return true; return false; },
            toggle: function (pid, force) { if (pid === "fill" && !force) return fill(); pset(E.PBY[pid].label + " On", S.pedals[pid].on ? 0 : 1); },
            knob: function (pid, kid, v) { var K = KNOBS.filter(function (k) { return k.pid === pid && k.kid === kid; })[0]; if (K) pset(K.name, K.pct ? Math.round(v * 1000) / 10 : v); },
            trip: function (v) { pset("Trip", Math.round(v * 1000) / 10); }, fill: fill, mutate: mutate,
            keep: function () { }, lock: function (k) { S.pedals.mutate.locks[k] = !S.pedals.mutate.locks[k]; changed(); },
            loadSeed: function () { var f = S.pedals.seed.k.focus; E.loadGenre(S, E.GENRES[S.pedals.seed.k.genre], false, f ? f - 1 : undefined); changed(); },
            reorder: function (from, to) { var id = S.chain.splice(from, 1)[0]; S.chain.splice(to, 0, id); changed(); },
            laneSet: function (i, key, v) { var ln = S.lanes[i]; if (key === "len") v = Math.max(1, Math.min(32, Math.round(v))); ln[key] = v; changed(); },
            stepSet: function (i, k, o) { var ln = S.lanes[i], arr = ln.vars[ln.var]; if (o === null) arr[k] = null; else if (arr[k]) Object.keys(o).forEach(function (x) { arr[k][x] = o[x]; }); else arr[k] = Object.assign({ v: 100, n: 0, l: 0.6, a: false, s: false }, o); changed(); },
            rotate: function (i, d) { var ln = S.lanes[i], arr = ln.vars[ln.var], n = ln.len, part = arr.slice(0, n); for (var k = 0; k < n; k++) arr[k] = part[(((k - d) % n) + n) % n]; changed(); },
            selectNode: function (id) { var M = S.pedals.mutate, nd = M.tree.filter(function (x) { return x.id === id; })[0]; if (!nd) return; M.node = id; if (nd.seed) M.seeds[M.k.slot ? "B" : "A"] = nd.seed; changed(); },
            sprout: function (seed) { var M = S.pedals.mutate, id = 1 + M.tree.reduce(function (a, n) { return Math.max(a, n.id); }, 0); M.tree.push({ id: id, seed: seed, parent: M.node }); M.node = id; M.seeds[M.k.slot ? "B" : "A"] = seed; changed(); },
            autoTargets: function () { var c = PACK && S.curve ? PACK.curve(S.curve) : null, o = {}; if (c) c.pedals.forEach(function (t) { o[t[0]] = true; }); return o; },
            autoInfo: function () { var c = PACK && S.curve ? PACK.curve(S.curve) : null, k = PACK && S.kit ? PACK.kit(S.kit) : null; return (k ? "kit " + k.name : "") + (c ? " · auto " + c.name : "") + " · " + LANE_LABEL[laneId()] + " lane"; },
            lane: function () { return li(); },
            status: function () { return st.status; },
            hello: function () { st.win = 1; dictDirty = true; }
        };

        // ---------------------------------------------- messages
        function msg(a) {
            var m = a[0];
            if (m === "k") setParam(a.slice(1, a.length - 1).join(" "), a[a.length - 1]);
            else if (m === "bar") { st.bar = +a[1]; writeBar(st.bar + 1); }
            else if (m === "transport") { st.playing = +a[1]; if (!st.playing) { out("flush"); st.bar = -1; rendered = {}; refreshTable(); } }
            else if (m === "beat") st.beat = +a[1];
            else if (m === "write") return a[1] === "arrangement" ? lom("Write arrangement", writeArrangement) : lom("Write clip", writeClip);
            else if (m === "transform") return lom("Transform", transform);
            else if (m === "revert") return lom("Revert", revert);
            else if (m === "act") act(JSON.parse(a.slice(1).join(" ")));
            else if (m === "pad") { st.pad = +a[1] | 0; mapPads(); status(); changed(); }
            else if (m === "scan") later(scan);
            else if (m === "dictname") { dictName = String(a[1]); changed(true); }
            return 0;
        }
        function save() { return JSON.stringify({ v: 1, S: S, pad: st.pad }); }
        function restore(txt) { try { var o = JSON.parse(txt); if (o && o.S && o.S.lanes) { S = E.parse(JSON.stringify(o.S)); S.kit = o.S.kit; S.lead2 = o.S.lead2 || null; st.pad = o.pad | 0; st.restored = 1; changed(); } } catch (e) { io.post("Spektra XenoPineal: stored state ignored: " + e + "\n"); } }
        function init() {
            if (!S.kit) loadKit(st.kit, false);
            scan();
            // the instrument can change: look again after the track's devices change (deferred: not inside Live's notification)
            try { var tr = thisTrack(); if (io.LiveAPI && tr && !st.obs) { st.obs = new io.LiveAPI(function (a) { if (a && a[0] === "devices" && st.inited) later(scan); }, "id " + idOf(tr)); st.obs.property = "devices"; } } catch (e) { }
            // the tempo for note lengths, kept here so the bar table never calls the Live API (it runs on Max's scheduler)
            try { st.tempo = num(api("live_set").get("tempo")) || 0; if (io.LiveAPI && !st.tobs) { st.tobs = new io.LiveAPI(function (a) { if (a && a[0] === "tempo" && +a[1] > 0) st.tempo = +a[1]; }, "live_set"); st.tobs.property = "tempo"; } } catch (e) { }
            st.inited = 1;
        }
        return { msg: msg, host: host, init: init, save: save, syncDict: syncDict, restore: restore, scan: scan, state: function () { return S; }, st: st, inst: function () { return inst; },
                 laneId: laneId, writeBar: writeBar, playPitch: playPitch, KNOBS: KNOBS, LANES: LANES, info: function () { return info; } };
    }
    return { create: create, LANES: LANES, LANE_LABEL: LANE_LABEL, KNOBS: KNOBS, SLOTS: SLOTS, RING: RING, PPB: PPB, LEN_MENU: LEN_MENU, SECTIONS: SECTIONS,
             pack: function () { return PACK; } };
})();

/*
 * Spektra XenoPineal views: shared drawing helpers (pasted ahead of pedals-ui.js / lanes-ui.js / link-ui.js,
 * like render-gate.js, kit.js and skin-theme.js are pasted ahead of Spektra's own views).
 * Globals from the host: host (the device bridge). mgraphics, Task, max come from v8ui (or the shim).
 */
var VIEW = { skin: "classic", calm: 0, big: 0, P: null, bg: null, hover: null, drag: null, hits: [], tFrozen: 0, lastVer: -1, lastHover: "" };
var FONT = "Ableton Sans Medium", FONT_BOLD = "Ableton Sans Bold";
var LANE_RGB = {
    dark: { kick: [1.0, 0.45, 0.33], bass: [0.33, 0.66, 1.0], acid: [0.75, 1.0, 0.35], lead: [1.0, 0.84, 0.32], hats: [0.40, 0.88, 0.63], stab: [1.0, 0.50, 0.80] },
    light: { kick: [0.86, 0.30, 0.18], bass: [0.12, 0.42, 0.85], acid: [0.33, 0.52, 0.02], lead: [0.72, 0.48, 0.0], hats: [0.05, 0.52, 0.32], stab: [0.74, 0.18, 0.52] }
};
var PEDAL_RGB = { seed: [0.30, 0.86, 0.95], roll: [1.0, 0.55, 0.30], acid: [0.75, 1.0, 0.35], scale: [0.45, 0.62, 1.0], phase: [0.72, 0.52, 1.0],
    mutate: [1.0, 0.45, 0.75], fill: [1.0, 0.38, 0.33], chance: [0.40, 0.90, 0.75], arc: [1.0, 0.78, 0.30] };

function now() { return Date.now(); }
function T() { return VIEW.calm ? VIEW.tFrozen : Date.now() / 1000; }
function mixc(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }
// the Pedals skin menu: Spektra's six, then the four Pedals-only skins (pedal-skins.js)
function skinIds() { return SpektraSkins.ids.concat(typeof PedalSkins !== "undefined" ? PedalSkins.ids : []); }
function skinLabel() { return PS() ? PedalSkins.labels[VIEW.skin] : SpektraSkins.get(VIEW.skin).label; }
function PS() { return typeof PedalSkins !== "undefined" && PedalSkins.has(VIEW.skin); }
function env() { var s = host.S(); return { t: T(), beat: VIEW.calm ? 0 : (host.beat() || 0), trip: s ? s.trip : 0, calm: VIEW.calm, big: VIEW.big, sc: VIEW.sc || 1 }; }
function palette() {
    var bg = readColor("live_lcd_bg");
    if (VIEW.P && sameColor(bg, VIEW.bg) && VIEW.P.skin2 === VIEW.skin) return VIEW.P;
    var p = SpektraSkins.palette("analyzer", PS() ? "classic" : VIEW.skin, bg, VIEW.P);
    if (PS()) p = PedalSkins.palette(VIEW.skin, p);
    VIEW.bg = bg; p.skin2 = VIEW.skin;
    p.ref = p.ref || mixc(p.bgTop, p.bgBot, 0.5);
    var alien = VIEW.skin !== "classic" && !PS(), fam = p.dark ? LANE_RGB.dark : LANE_RGB.light, k;
    p.lane = {};
    for (k in fam) { var c = fam[k].concat([1]); if (alien) c = mixc(c, p.accent, 0.22); p.lane[k] = SpektraSkins.fix(c, p.ref, p.dark, p.dark ? 3.0 : 2.6); }
    p.ped = {};
    for (k in PEDAL_RGB) { var c2 = PEDAL_RGB[k].concat([1]); if (!p.dark) c2 = mixc(c2, [0, 0, 0, 1], 0.35); if (alien) c2 = mixc(c2, p.accent, 0.35); p.ped[k] = SpektraSkins.fix(c2, p.ref, p.dark, p.dark ? 3.0 : 2.6); }
    p.ink = p.text;
    p.ctl = p.dark ? [0, 0, 0, 0.32] : [1, 1, 1, 0.55];
    p.ctlb = [p.text[0], p.text[1], p.text[2], p.dark ? 0.22 : 0.3];
    p.body = p.dark ? mixc(p.bgTop, [1, 1, 1, 1], 0.05) : mixc(p.bgTop, [1, 1, 1, 1], 0.35);
    p.body2 = p.dark ? mixc(p.bgBot, [0, 0, 0, 1], 0.2) : mixc(p.bgBot, [0.75, 0.77, 0.82, 1], 0.3);
    p.edge = p.decor ? p.decor.edge : p.accent;
    p.alien = p.decor ? p.decor.alien : p.accent;
    p.panelTip = p.dark ? [0.02, 0.03, 0.04, 0.92] : [1, 1, 1, 0.94];
    VIEW.P = p;
    return p;
}
function rgba(c, a) { mgraphics.set_source_rgba(c[0], c[1], c[2], a === undefined ? (c[3] === undefined ? 1 : c[3]) : a); }
function font(size, bold) { mgraphics.select_font_face(bold ? FONT_BOLD : FONT); mgraphics.set_font_size(size); }
function tw(s) { return mgraphics.text_measure(String(s))[0]; }
function txt(s, x, y, size, bold, c, a, align) {
    font(size, bold); s = String(s);
    if (align === "c") x -= tw(s) / 2; else if (align === "r") x -= tw(s);
    rgba(c, a); mgraphics.move_to(x, y); mgraphics.show_text(s); mgraphics.new_path();   // show_text leaves a current point: a later arc would connect to it
}
function fit(s, w, size, bold) { font(size, bold); s = String(s); if (tw(s) <= w) return s; while (s.length > 1 && tw(s + "…") > w) s = s.slice(0, -1); return s + "…"; }
function rr(x, y, w, h, r) { mgraphics.rectangle_rounded(x, y, w, h, r * 2, r * 2); }
function bgPanel(W, H) {
    if (PS()) { rgba(VIEW.P.corner); mgraphics.rectangle(0, 0, W, H); mgraphics.fill(); PedalSkins.background(VIEW.P, W, H, env()); return; }
    var P = VIEW.P, gr = mgraphics.pattern_create_linear(0, 0, 0, H);
    gr.add_color_stop_rgba(0, P.bgTop[0], P.bgTop[1], P.bgTop[2], 1); gr.add_color_stop_rgba(1, P.bgBot[0], P.bgBot[1], P.bgBot[2], 1);
    rgba(P.corner); mgraphics.rectangle(0, 0, W, H); mgraphics.fill();
    mgraphics.set_source(gr); rr(0, 0, W, H, 4); mgraphics.fill();
}
// hit regions, rebuilt every paint
function hit(x, y, w, h, o) { o.x = x; o.y = y; o.w = w; o.h = h; VIEW.hits.push(o); return o; }
function find(x, y) { for (var i = VIEW.hits.length - 1; i >= 0; i--) { var o = VIEW.hits[i]; if (x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h) return o; } return null; }
// live.dial-style knob: 270° arc, value arc in colour, Trip ghost arc, needle
function knob(cx, cy, r, u, ue, col, on) {
    if (PS()) return PedalSkins.knob(VIEW.P, cx, cy, r, u, ue, col, on, env());
    var P = VIEW.P, a0 = 0.75 * Math.PI, a1 = 2.25 * Math.PI, a = a0 + (a1 - a0) * u, ae = a0 + (a1 - a0) * ue, g = mgraphics;
    g.new_path();
    g.set_line_width(Math.max(1.6, r * 0.2)); g.set_line_cap("round");
    rgba(P.ctlb); g.arc(cx, cy, r, a0, a1); g.stroke();
    rgba(col, on ? 1 : 0.45); g.arc(cx, cy, r, a0, Math.max(a0 + 0.001, a)); g.stroke();
    if (Math.abs(ue - u) > 0.004) { g.set_line_width(Math.max(1, r * 0.1)); rgba(P.ghost, 0.9); g.arc(cx, cy, r + Math.max(2, r * 0.22), Math.min(a, ae), Math.max(a, ae)); g.stroke(); }
    g.set_line_width(Math.max(1.3, r * 0.14));
    rgba(P.ink, on ? 0.95 : 0.55); g.move_to(cx + Math.cos(a) * r * 0.2, cy + Math.sin(a) * r * 0.2); g.line_to(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.86); g.stroke();
    g.set_line_cap("butt"); g.set_line_width(1);
}
// small live.text / live.tab style button
function button(x, y, w, h, label, on, col, size, dim) {
    var P = VIEW.P;
    rgba(on ? (col || P.accent) : P.ctl); rr(x, y, w, h, 2); mgraphics.fill();
    rgba(P.ctlb); mgraphics.set_line_width(1); rr(x + 0.5, y + 0.5, w - 1, h - 1, 2); mgraphics.stroke();
    var c = on ? (P.dark || VIEW.skin === "signal" ? [0.05, 0.05, 0.06, 1] : [1, 1, 1, 1]) : P.ink;
    txt(fit(label, w - 2, size || 8), x + w / 2, y + h / 2 + (size || 8) * 0.36, size || 8, false, c, dim ? 0.5 : 1, "c");
}
function led(x, y, r, col, on, blink, idx) {
    if (PS()) return PedalSkins.led(VIEW.P, x, y, r, col, on, blink, env(), idx || 0);
    var P = VIEW.P, g = mgraphics;
    if (on) { rgba(col, 0.25); g.arc(x, y, r * 2.2, 0, Math.PI * 2); g.fill(); }
    rgba(on ? col : P.ctlb, on ? (blink ? 0.5 + 0.5 * Math.sin(T() * 14) : 1) : 0.8); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
}
// hover readout: chamfered box, alien-script echo on the alien skins, Latin text always readable
function tip(x, y, s, W, H) {
    var P = VIEW.P, big = VIEW.big, fs = big ? 11 : 9, alien = VIEW.skin !== "classic" && typeof AlienKit !== "undefined";
    font(fs); var w = tw(s) + 12, h = fs + (alien ? 16 : 9), bx = Math.min(W - w - 3, Math.max(3, x + 12)), by = y - h - 8;
    if (by < 3) by = y + 14; if (by + h > H - 2) by = H - h - 2;
    rgba(P.panelTip); AlienKit.chamfer(mgraphics, bx, by, w, h, 4); mgraphics.fill();
    rgba(P.edge, 0.8); AlienKit.chamfer(mgraphics, bx + 0.5, by + 0.5, w - 1, h - 1, 4); mgraphics.stroke();
    if (alien) { rgba(P.alien, 0.75); mgraphics.set_line_width(0.8); AlienKit.alienText(mgraphics, s.replace(/[^A-Za-z0-9 ]/g, "").slice(0, 14), bx + 6, by + 9, 5); mgraphics.stroke(); mgraphics.set_line_width(1); }
    txt(s, bx + 6, by + h - 5, fs, false, P.ink);
}
function noteName(m) { return PedalsEngine.NOTE[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 2); }   // Live's octave numbering (C3 = 60)
function stepInfo(S, li, s) {
    var id = S.lanes[li].id, E = PedalsEngine;
    if (!s) return "rest";
    if (id === "kick") return "v " + s.v;
    if (id === "hats") return (s.n ? "open" : "closed") + " · v " + s.v;
    return noteName(E.pitches(S, id, s)[0]) + " · v " + s.v + (s.a ? " · acc" : "") + (s.s ? " · slide" : "");
}
// render gate + Task, shared by the views
var gate = new RenderGate("pedals");
var lastVer = -1, lastPos = "";
function viewTick() {
    var n = now(), v = host.ver(), pos = host.playing() ? String(Math.floor(host.beat() * 8)) : "", changed = v !== lastVer || pos !== lastPos || VIEW.dirty || (host.anim && host.anim());
    lastVer = v; lastPos = pos; VIEW.dirty = false;
    gate.tick(n, true, changed);
}
var viewTask = new Task(viewTick, this); viewTask.interval = 33; viewTask.repeat();
function setMotion() { gate.setMotion(VIEW.calm || VIEW.skin === "classic" ? 0 : (VIEW.big ? 33 : 66)); gate.dirty = true; }
function skin(v) {
    if (typeof v === "number" || /^\d+$/.test(String(v))) VIEW.skin = skinIds()[+v | 0] || "classic";
    else VIEW.skin = skinIds().indexOf(String(v)) >= 0 ? String(v) : "classic";
    VIEW.P = null; setMotion();
}
// the layer over a whole view: Spektra's skin decoration, or a Pedals skin's strobe / neon edges
function postFx(W, H) { SpektraSkins.post(mgraphics, VIEW.P, W, H, T()); if (PS()) PedalSkins.post(VIEW.P, W, H, env()); }
function calm(v) { VIEW.calm = +v ? 1 : 0; VIEW.tFrozen = Date.now() / 1000; setMotion(); }
function active(v) { gate.setActive(v, now()); }
function bigview(v) { VIEW.big = +v ? 1 : 0; gate.roleKnown = true; setMotion(); }
function stats() { return gate.report(now(), "pedals view"); }
function frameDecor(x, y, w, h, r) { SpektraSkins.frame(mgraphics, VIEW.P, x, y, w, h, r); }
function paintWrap(draw) {
    var t0 = now(), failed = false;
    VIEW.hits = [];
    try { palette(); draw(mgraphics.size[0], mgraphics.size[1]); } catch (e) { failed = true; host.err("paint error: " + e + "\n" + (e.stack || "")); }
    gate.painted(now(), now() - t0, failed);
}
// hit regions as JSON (automation / tests)
function hits() { return JSON.stringify(VIEW.hits.map(function (o) { return { kind: o.kind, x: o.x, y: o.y, w: o.w, h: o.h, li: o.li, i: o.i, idx: o.idx, pid: o.pid, kid: o.kid, seed: o.seed, id: o.id, r: o.r, si: o.si }; })); }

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

/*
 * Spektra XenoPineal: the lane stack (Kick, Bass, Acid, Lead, Hats, Stab). Left: per-lane controls (mute, solo,
 * variation A-D, tempo multiplier, swing, length, level, Arc entry). Right: the play view, one per skin:
 *   Classic  step grid: click = step on/off, drag = velocity, alt-drag = note, shift-click = accent, cmd-click = slide
 *   Dome     lanes as concentric step rings: drag around a ring = rotate (shift), pull a step out/in = velocity
 *   Terrain  lanes as ridges over the Arc's bars: drag a ridge up/down = where it enters, drag sideways = scrub
 *   Signal   scope-style groove: phosphor afterimages of the last bars show swing and phase drift; drag = swing
 *   Glyph    the chain as glyph tiles (drag to reorder, click = bypass) over glyph lanes
 *   Bloom    mutations grow as branches: click a bud to grow it, click a branch to select, double-click to keep
 * Messages: skin, calm, active, bigview, stats. Needs common.js (+ render-gate, kit, skin-theme).
 */
var E = PedalsEngine;
var HOVER = null, SCRUB = -1;

function layout(W, H) {
    var big = H >= 220, head = big ? 28 : 3, ctlW = big ? 262 : 172, chainH = VIEW.skin === "glyph" ? (big ? 74 : 34) : 0, rh = (H - head - chainH - 4) / 6;
    return { big: big, head: head, chainH: chainH, top: head + chainH, ctlW: ctlW, rh: rh, R: { x: ctlW + 6, y: head, w: W - ctlW - 10, h: H - head - 4 } };
}
function paint() { paintWrap(drawLanes); }
function drawLanes(W, H) {
    var P = VIEW.P, S = host.S(), Lo = layout(W, H), g = mgraphics;
    VIEW.big = Lo.big ? 1 : VIEW.big;
    bgPanel(W, H);
    if (Lo.big) drawHeader(W, S);
    for (var li = 0; li < 6; li++) drawLaneCtl(Lo, S, li, Lo.top + li * Lo.rh);
    if (Lo.chainH) txt(Lo.big ? "the chain: drag a glyph to move it, click = bypass" : "chain", 10, Lo.head + Lo.chainH / 2 + 3, Lo.big ? 9 : 7.5, false, P.ink, 0.5);
    var R = Lo.R;
    rgba(P.ctl); rr(R.x, R.y, R.w, R.h, 3); g.fill();
    frameDecor(R.x, R.y, R.w, R.h, 3);
    var sk = VIEW.skin;
    if (sk === "dome") drawDome(Lo, S); else if (sk === "terrain") drawTerrain(Lo, S); else if (sk === "signal") drawSignal(Lo, S);
    else if (sk === "glyph") drawGlyph(Lo, S); else if (sk === "bloom") drawBloom(Lo, S); else drawGrid(Lo, S, R, 0);
    postFx(W, H);
    if (HOVER && HOVER.tip) tip(HOVER.mx, HOVER.my, HOVER.tip, W, H);
}
function drawHeader(W, S) {
    var P = VIEW.P, g = mgraphics, G = PedalsLib.meta[S.genre] || ["", "", [0, 0]], b = host.beat(), KN = host.kitName ? host.kitName() : "";
    if (KN) G = [KN, "", [0, 0]];
    txt("SPEKTRA XENOPINEAL", 10, 18, 13, true, P.edge);
    font(13, true); var x = 10 + tw("SPEKTRA XENOPINEAL") + 10;
    if (VIEW.skin !== "classic") x += SpektraSkins.mark(g, P, x, 17, 9) + 8;
    txt(skinLabel() + " · lanes", x, 18, 11, false, P.ink, 0.85);
    var bar = Math.floor(b / 4) + 1, beat = Math.floor(b % 4) + 1;
    var info = G[0] + (G[2][1] ? "  " + G[2][0] + "–" + G[2][1] + " BPM" : "") + "   ·   " + S.bpm.toFixed(1) + " BPM   ·   " + E.NOTE[S.root % 12] + " " + E.MODES[S.pedals.scale.k.mode].label +
        "   ·   " + bar + "." + beat + "   ·   seed " + E.hex(S.seed);
    txt(info, W - 10, 18, 10, false, P.ink, 0.6, "r");
    var lo = G[2][0], hi = G[2][1];                        // genre tempo range bar with the current tempo
    if (hi > lo) { var rx = W - 10 - (font(10), tw(info)) - 78, ry = 12; rgba(P.ctlb); g.rectangle(rx, ry, 60, 4); g.fill(); var u = Math.max(0, Math.min(1, (S.bpm - lo) / (hi - lo))); rgba(S.bpm >= lo && S.bpm <= hi ? P.accent : P.warn); g.rectangle(rx + u * 58, ry - 2, 2.5, 8); g.fill(); }
}

// ------------------------------------------------ lane controls
function numbox(x, y, w, h, label, val, key, li, lo, hi, px, fs, tipS) {
    var P = VIEW.P;
    rgba(P.ctl); rr(x, y, w, h, 2); mgraphics.fill(); rgba(P.ctlb); rr(x + 0.5, y + 0.5, w - 1, h - 1, 2); mgraphics.stroke();
    txt(fit(label + " " + val, w - 3, fs), x + w / 2, y + h / 2 + fs * 0.36, fs, false, P.ink, 0.9, "c");
    hit(x, y, w, h, { kind: "num", li: li, key: key, lo: lo, hi: hi, px: px, tip: tipS });
}
function drawLaneCtl(Lo, S, li, y) {
    var P = VIEW.P, g = mgraphics, ln = S.lanes[li], col = P.lane[ln.id], rh = Lo.rh, x0 = 6, big = Lo.big, aud = E.audible(S, li);
    var pos = host.pos(li), flash = pos && pos.pat[pos.i] && host.playing();
    rgba(col, aud ? (flash ? 1 : 0.8) : 0.25); g.rectangle(x0, y + 3, 4, rh - 6); g.fill();
    if (host.devLane && host.devLane() === li) { rgba(P.accent, 0.12); rr(x0 - 4, y + 1, Lo.ctlW - 2, rh - 2, 3); g.fill(); rgba(P.accent, 0.9); rr(x0 - 3.5, y + 1.5, Lo.ctlW - 3, rh - 3, 3); g.stroke(); if (big) txt("this device", Lo.ctlW - 4, y + rh - 6, 8, true, P.accent, 1, "r"); }
    var fs = big ? 9 : 7.5, bh = big ? 15 : 13, nm = E.LANE_LABEL[ln.id];
    if (big) {
        var y1 = y + 4, y2 = y + 24, y3 = y + 44;
        txt(nm, x0 + 10, y1 + 11, 11, true, aud ? P.ink : mixc(P.ink, P.ref, 0.5));
        button(x0 + 58, y1, 18, bh, "M", ln.mute, P.warn, fs); hit(x0 + 58, y1, 18, bh, { kind: "mute", li: li, tip: nm + (ln.mute ? " muted" : " mute") });
        button(x0 + 78, y1, 18, bh, "S", ln.solo, P.accent, fs); hit(x0 + 78, y1, 18, bh, { kind: "solo", li: li, tip: nm + (ln.solo ? " solo on" : " solo") });
        for (var k = 0; k < 4; k++) { button(x0 + 104 + k * 19, y1, 18, bh, E.VARS[k], ln.var === k, col, fs); hit(x0 + 104 + k * 19, y1, 18, bh, { kind: "var", li: li, v: k, tip: nm + " variation " + E.VARS[k] }); }
        txt("ch " + S.midi.channels[li], Lo.ctlW - 4, y1 + 11, fs, false, P.ink, 0.45, "r");
        for (k = 0; k < 4; k++) { button(x0 + 10 + k * 23, y2, 22, bh, E.MULTS[k].label, ln.mult === k, col, fs); hit(x0 + 10 + k * 23, y2, 22, bh, { kind: "mult", li: li, v: k, tip: nm + " tempo " + E.MULTS[k].label }); }
        numbox(x0 + 104, y2, 64, bh, "Swing", Math.round(ln.swing * 100) + "%", "swing", li, 0, 0.75, 200, fs, nm + " swing " + Math.round(ln.swing * 100) + "% · drag");
        numbox(x0 + 172, y2, 52, bh, "Len", ln.len, "len", li, 1, 32, 6, fs, nm + " length " + ln.len + " steps · drag");
        if (rh >= 62) {
            numbox(x0 + 10, y3, 90, bh, "Level", Math.round(ln.vol * 100) + "%", "vol", li, 0, 1, 150, fs, nm + " level " + Math.round(ln.vol * 100) + "%");
            numbox(x0 + 104, y3, 120, bh, "Enters at", Math.round(ln.enter * 100) + "%", "enter", li, 0, 1, 150, fs, nm + " enters when the Arc's energy reaches " + Math.round(ln.enter * 100) + "%");
        }
    } else {
        var yy = y + (rh - bh) / 2;
        txt(fit(nm, 30, 8.5, true), x0 + 8, yy + 10, 8.5, true, aud ? P.ink : mixc(P.ink, P.ref, 0.5));
        button(x0 + 40, yy, 13, bh, "M", ln.mute, P.warn, 7.5); hit(x0 + 40, yy, 13, bh, { kind: "mute", li: li, tip: nm + " mute" });
        button(x0 + 54, yy, 13, bh, "S", ln.solo, P.accent, 7.5); hit(x0 + 54, yy, 13, bh, { kind: "solo", li: li, tip: nm + " solo" });
        button(x0 + 69, yy, 16, bh, E.VARS[ln.var], true, col, 7.5); hit(x0 + 69, yy, 16, bh, { kind: "varcycle", li: li, tip: nm + " variation " + E.VARS[ln.var] + " · click: next" });
        button(x0 + 87, yy, 21, bh, E.MULTS[ln.mult].label, false, col, 7.5); hit(x0 + 87, yy, 21, bh, { kind: "multcycle", li: li, tip: nm + " tempo " + E.MULTS[ln.mult].label + " · click: next" });
        numbox(x0 + 110, yy, 30, bh, "Sw", Math.round(ln.swing * 100), "swing", li, 0, 0.75, 200, 7.5, nm + " swing " + Math.round(ln.swing * 100) + "%");
        numbox(x0 + 142, yy, 24, bh, "L", ln.len, "len", li, 1, 32, 6, 7.5, nm + " length " + ln.len);
    }
}

// ------------------------------------------------ Classic: step grid
function gridCols(S) { var m = 16; S.lanes.forEach(function (ln, li) { m = Math.max(m, ln.len, host.pattern(li).length); }); return Math.min(32, m); }
function drawGrid(Lo, S, R, glyphs) {
    var P = VIEW.P, g = mgraphics, cols = gridCols(S), cw = (R.w - 4) / cols, big = Lo.big;
    for (var li = 0; li < 6; li++) {
        var ln = S.lanes[li], col = P.lane[ln.id], y = R.y + li * Lo.rh + 2, h = Lo.rh - 4, src = ln.vars[ln.var], O = host.pattern(li), pos = host.pos(li), n = E.spb(ln), aud = E.audible(S, li);
        for (var i = 0; i < Math.max(ln.len, O.length) && i < cols; i++) {
            var x = R.x + 2 + i * cw, s = i < ln.len ? src[i] : null, o = O[i];
            if (i < ln.len) { rgba(P.ink, (Math.floor(i / n) % 2) ? 0.05 : 0.09); g.rectangle(x + 1, y, cw - 2, h); g.fill(); }
            else { rgba(P.ink, 0.04); g.rectangle(x + 1, y + h * 0.35, cw - 2, h * 0.3); g.fill(); }
            if (s && !glyphs) {
                var vh = (h - 4) * s.v / 127;
                rgba(col, aud ? (s.a ? 1 : 0.7) : 0.3); g.rectangle(x + 2, y + h - 2 - vh, cw - 4, vh); g.fill();
                if (s.s) { rgba(P.ink, 0.8); g.set_line_width(1.5); g.move_to(x + cw * 0.5, y + h - 2 - vh + 2); g.line_to(x + cw + 2, y + h - 2 - vh + 5); g.stroke(); g.set_line_width(1); }
                if (big && cw > 22 && E.LANES[li] !== "kick") txt(ln.id === "hats" ? (s.n ? "o" : "x") : noteName(E.pitches(S, ln.id, s)[0]), x + cw / 2, y + 10, 8, false, P.ink, 0.75, "c");
            }
            if (s && glyphs) {
                var gs = Math.min(cw * 0.6, h * 0.75) * (0.5 + 0.5 * s.v / 127);
                rgba(col, aud ? (s.a ? 1 : 0.75) : 0.3); g.set_line_width(s.a ? 1.8 : 1.2);
                AlienKit.glyph(g, Math.floor(AlienKit.hash(s.n + 40, Math.round(s.v / 16), li) * 64), x + cw / 2 - gs * 0.3, y + (h - gs) / 2, gs * 0.6, gs); g.stroke(); g.set_line_width(1);
            }
            // what the pedals made of it
            if (o) { rgba(o.fill ? P.ghost : P.ink, 0.95); var dr = Math.max(1.6, Math.min(3, cw * 0.12)); g.arc(x + cw / 2, y + h + 0.5, dr, 0, Math.PI * 2); if (s) g.fill(); else { g.set_line_width(1); g.stroke(); } if (o.r > 1) { g.arc(x + cw / 2 + dr * 2.4, y + h + 0.5, dr * 0.7, 0, Math.PI * 2); g.fill(); } }
            else if (s && i < O.length) { rgba(P.warn, 0.8); g.move_to(x + cw / 2 - 2, y + h - 1.5); g.line_to(x + cw / 2 + 2, y + h + 2.5); g.stroke(); }
            if (i < ln.len) hit(x, y, cw, h, { kind: "cell", li: li, i: i, tip: E.LANE_LABEL[ln.id] + " · step " + (i + 1) + " · " + stepInfo(S, li, s) + (o && !s ? " · added by a pedal" : (s && !o && i < O.length ? " · removed by a pedal" : "")) });
        }
        if (pos) { var px = R.x + 2 + (pos.i % cols) * cw; rgba(P.accent, 0.95); g.set_line_width(1.5); g.rectangle(px + 0.5, y - 0.5, cw - 1, h + 1); g.stroke(); g.set_line_width(1); }
    }
}

// ------------------------------------------------ Dome: concentric step rings
function domeGeo(Lo) { var R = Lo.R, rmax = Math.min(R.w, R.h) / 2 - (Lo.big ? 16 : 6), r0 = rmax * 0.2, band = (rmax - r0) / 6; return { cx: R.x + R.w / 2, cy: R.y + R.h / 2, rmax: rmax, r0: r0, band: band }; }
function drawDome(Lo, S) {
    var P = VIEW.P, g = mgraphics, D = domeGeo(Lo), t = T(), PI = Math.PI;
    var gg = g.pattern_create_radial(D.cx, D.cy, D.r0, D.cx, D.cy, D.rmax * 1.1);
    gg.add_color_stop_rgba(0, P.accent[0], P.accent[1], P.accent[2], P.dark ? 0.1 : 0.07); gg.add_color_stop_rgba(1, P.accent[0], P.accent[1], P.accent[2], 0);
    g.set_source(gg); g.arc(D.cx, D.cy, D.rmax * 1.1, 0, 2 * PI); g.fill();
    if (!VIEW.calm) {                                      // sweep beam, one turn per bar
        var sa = -PI / 2 + 2 * PI * ((host.playing() ? host.beat() : t * 0.5) % 4) / 4;
        for (var w = 0; w < 6; w++) { rgba(P.accent, 0.05 * (6 - w) / 6); g.move_to(D.cx, D.cy); g.arc(D.cx, D.cy, D.rmax, sa - (w + 1) * 0.08, sa - w * 0.08); g.close_path(); g.fill(); }
    }
    for (var li = 0; li < 6; li++) {
        var ln = S.lanes[li], col = P.lane[ln.id], src = ln.vars[ln.var], O = host.pattern(li), r1 = D.r0 + li * D.band + 1.5, bw = D.band - 3, n = ln.len, aud = E.audible(S, li), pos = host.pos(li);
        rgba(P.ink, 0.08); g.set_line_width(1); g.arc(D.cx, D.cy, r1, 0, 2 * PI); g.stroke();
        for (var i = 0; i < n; i++) {
            var a0 = -PI / 2 + 2 * PI * i / n + 0.02, a1 = -PI / 2 + 2 * PI * (i + 1) / n - 0.02, s = src[i];
            if (s) {
                var rv = r1 + bw * (0.25 + 0.75 * s.v / 127);
                rgba(col, aud ? (s.a ? 1 : 0.7) : 0.3); g.move_to(D.cx + Math.cos(a0) * r1, D.cy + Math.sin(a0) * r1); g.arc(D.cx, D.cy, rv, a0, a1); g.arc_negative(D.cx, D.cy, r1, a1, a0); g.close_path(); g.fill();
            } else { rgba(P.ink, 0.12); g.arc(D.cx, D.cy, r1 + 1, a0, a1); g.stroke(); }
            var o = O[i % O.length];
            if (o && i < O.length) { var am = (a0 + a1) / 2; rgba(o.fill ? P.ghost : P.ink, 0.85); g.arc(D.cx + Math.cos(am) * (r1 + bw + 0.5), D.cy + Math.sin(am) * (r1 + bw + 0.5), 1.4, 0, 2 * PI); g.fill(); }
        }
        if (pos) { var ap = -PI / 2 + 2 * PI * ((pos.i % n) + 0.5) / n; rgba(P.accent, 1); g.set_line_width(2); g.move_to(D.cx + Math.cos(ap) * r1, D.cy + Math.sin(ap) * r1); g.line_to(D.cx + Math.cos(ap) * (r1 + bw), D.cy + Math.sin(ap) * (r1 + bw)); g.stroke(); g.set_line_width(1); }
        if (Lo.big) txt(E.LANE_LABEL[ln.id], D.cx + 3, D.cy - r1 - bw * 0.3, 7.5, false, col, 0.9);
    }
    // centre eye: bar.beat
    var b = host.beat();
    rgba(P.panelTip); g.arc(D.cx, D.cy, D.r0 - 3, 0, 2 * PI); g.fill();
    txt((Math.floor(b / 4) + 1) + "." + (Math.floor(b % 4) + 1), D.cx, D.cy + (Lo.big ? 4 : 3), Lo.big ? 12 : 8, true, P.accent, 1, "c");
    hit(Lo.R.x, Lo.R.y, Lo.R.w, Lo.R.h, { kind: "dome" });
    if (Lo.big) txt("drag around a ring = rotate · pull a step = velocity · click = on/off", Lo.R.x + 8, Lo.R.y + Lo.R.h - 8, 8.5, false, P.ink, 0.45);
}
function domePick(Lo, x, y) {
    var D = domeGeo(Lo), dx = x - D.cx, dy = y - D.cy, r = Math.sqrt(dx * dx + dy * dy), li = Math.floor((r - D.r0) / D.band);
    if (li < 0 || li > 5) return null;
    var S = host.S(), n = S.lanes[li].len, a = Math.atan2(dy, dx) + Math.PI / 2; if (a < 0) a += 2 * Math.PI;
    return { li: li, i: Math.floor(a / (2 * Math.PI) * n) % n, a: a, r: r, D: D };
}

// ------------------------------------------------ Terrain: lanes as ridges over bars, the Arc on the horizon
function drawTerrain(Lo, S) {
    var P = VIEW.P, g = mgraphics, R = Lo.R, TD = host.terrain(), N = TD.N, big = Lo.big, t = T();
    var top = R.y + (big ? 56 : 30), bot = R.y + R.h - (big ? 18 : 6), rowH = (bot - top) / 6;
    // the Arc: energy horizon
    var hx = function (b) { return R.x + 10 + (R.w - 20) * b / Math.max(1, N - 1); };
    var ey = function (e) { return R.y + (big ? 48 : 26) - e * (big ? 36 : 20); };
    for (var k = 0; k < 3; k++) { rgba(P.ghost, [0.08, 0.18, 0.8][k]); g.set_line_width([6, 3, 1.3][k]); for (var b = 0; b < N; b++) { if (!b) g.move_to(hx(b), ey(TD.energy[b])); else g.line_to(hx(b), ey(TD.energy[b])); } g.stroke(); }
    g.set_line_width(1);
    var cb = host.playing() ? Math.floor(host.beat() / 4) % N : -1;
    if (cb >= 0) { rgba(P.accent, 0.9); g.arc(hx(cb), ey(TD.energy[cb]), 3, 0, 2 * Math.PI); g.fill(); }
    if (big) txt(S.pedals.arc.on ? "Arc · " + N + " bars · " + ["Build", "Wave", "Peak", "Drop"][S.pedals.arc.k.shape] : "Arc off: flat energy (switch the Arc pedal on)", R.x + 10, R.y + 12, 9, false, P.ink, 0.6);
    // ridges, back (Stab, top) to front (Kick, bottom); each ridge hides the ones behind it
    for (var li = 5; li >= 0; li--) {
        var ln = S.lanes[li], col = P.lane[ln.id], row = 5 - li, base = top + (row + 1) * rowH, depth = li / 6, x0 = R.x + 10 + depth * 22, x1 = R.x + R.w - 10 - depth * 22, amp = rowH * 1.35, aud = E.audible(S, li);
        var X = function (b) { return x0 + (x1 - x0) * b / Math.max(1, N - 1); };
        var wob = VIEW.calm ? 0 : Math.sin(t * 1.3 + li) * 0.6;
        var pts = []; for (b = 0; b < N; b++) pts.push([X(b), base - TD.act[li][b] * amp * (0.35 + 0.65 * TD.energy[b]) + wob]);
        var path = function () { g.move_to(pts[0][0], pts[0][1]); for (var j = 1; j < pts.length; j++) { var p0 = pts[j - 1], p1 = pts[j], mx = (p0[0] + p1[0]) / 2; g.curve_to(mx, p0[1], mx, p1[1], p1[0], p1[1]); } };
        path(); g.line_to(x1, base); g.line_to(x0, base); g.close_path();
        rgba(P.bgBot, 1); g.fill_preserve();
        var gr = g.pattern_create_linear(0, base - amp, 0, base);
        gr.add_color_stop_rgba(0, col[0], col[1], col[2], aud ? 0.38 : 0.12); gr.add_color_stop_rgba(1, col[0], col[1], col[2], 0.02);
        g.set_source(gr); g.fill();
        for (k = 0; k < 2; k++) { rgba(col, (aud ? 1 : 0.35) * [0.2, 0.95][k]); g.set_line_width([4, 1.4][k]); path(); g.stroke(); }
        g.set_line_width(1);
        var first = -1; for (b = 0; b < N; b++) if (TD.act[li][b] > 0) { first = b; break; }
        if (first > 0) { rgba(col, 0.95); g.move_to(X(first), base - 1); g.line_to(X(first) - 4, base + 6); g.line_to(X(first) + 4, base + 6); g.close_path(); g.fill(); }
        txt(E.LANE_LABEL[ln.id] + (big ? " · in at " + Math.round(ln.enter * 100) + "%" : ""), x0 + 2, base - 3, big ? 8.5 : 7, false, col, 0.95);
        hit(R.x, base - rowH, R.w, rowH, { kind: "ridge", li: li });
    }
    if (cb >= 0 || SCRUB >= 0) { var sb = SCRUB >= 0 ? SCRUB : cb; rgba(P.ink, 0.5); g.set_dash([2, 3]); g.move_to(hx(sb), R.y + 4); g.line_to(hx(sb), bot); g.stroke(); g.set_dash([]); }
    for (b = 0; b < N; b += (N > 16 ? 8 : 4)) txt(String(b + 1), hx(b), R.y + R.h - 4, big ? 8 : 6.5, false, P.ink, 0.4, "c");
}

// ------------------------------------------------ Signal: phosphor groove scope
function drawSignal(Lo, S) {
    var P = VIEW.P, g = mgraphics, R = Lo.R, big = Lo.big, t = T(), scopeH = big ? Math.round(R.h * 0.18) : 0;
    if (scopeH) {
        var buf = VIEW.buf || (VIEW.buf = new Float32Array(1024)), live = host.scope(buf), sy = R.y + scopeH / 2 + 4;
        rgba(P.accent, 0.15); g.move_to(R.x + 4, sy); g.line_to(R.x + R.w - 4, sy); g.stroke();
        if (live) { for (var k = 0; k < 2; k++) { rgba(P.accent, [0.2, 0.9][k]); g.set_line_width([3, 1.1][k]); for (var i = 0; i < 512; i++) { var x = R.x + 4 + (R.w - 8) * i / 511, y = sy - buf[i * 2] * scopeH * 0.9; if (!i) g.move_to(x, y); else g.line_to(x, y); } g.stroke(); } g.set_line_width(1); }
        txt(live ? "output" : "output · press Play", R.x + 8, R.y + 12, 8.5, false, P.ink, 0.5);
    }
    var WD = host.window(), y0 = R.y + scopeH + 4, bh = (R.h - scopeH - 8) / 6, X = function (beat) { return R.x + 6 + (R.w - 12) * beat / 4; };
    rgba(P.accent, 0.1); for (var s = 0; s <= 16; s++) { var gx = X(s / 4); g.move_to(gx, y0); g.line_to(gx, y0 + bh * 6); } g.stroke();
    rgba(P.accent, 0.25); for (s = 0; s <= 4; s++) { gx = X(s); g.move_to(gx, y0); g.line_to(gx, y0 + bh * 6); } g.stroke();
    for (var li = 0; li < 6; li++) {
        var ln = S.lanes[li], col = P.lane[ln.id], by = y0 + li * bh, base = by + bh * 0.82, amp = bh * 0.7, n = E.spb(ln);
        rgba(col, 0.2); g.move_to(X(0), base); g.line_to(X(4), base); g.stroke();
        // swung grid ticks for this lane
        rgba(col, 0.5); for (s = 1; s < 4 * n; s += 2) { gx = X((s + ln.swing * 0.5) / n); g.move_to(gx, base); g.line_to(gx, base + 3); } g.stroke();
        for (var age = 3; age >= 0; age--) {                        // afterimages: older bars fainter and lower
            var notes = WD.bars[age] ? WD.bars[age][li] : [], al = [1, 0.42, 0.22, 0.1][age], dy = age * 2.2;
            if (!notes.length) continue;
            g.set_line_width(age ? 1 : 1.4);
            notes.forEach(function (nt) {
                var x0 = X(nt.b), x1 = Math.min(X(4), X(nt.b + Math.max(nt.d, 0.12))), hgt = amp * nt.v / 127;
                g.move_to(x0, base + dy); g.line_to(x0, base + dy - hgt); g.curve_to(x0 + (x1 - x0) * 0.2, base + dy - hgt * 0.3, x0 + (x1 - x0) * 0.5, base + dy, x1, base + dy);
            });
            rgba(col, al * (E.audible(S, li) ? 1 : 0.35)); g.stroke();
        }
        g.set_line_width(1);
        txt(E.LANE_LABEL[ln.id] + (ln.swing ? " · sw " + Math.round(ln.swing * 100) + "%" : ""), R.x + R.w - 8, by + (big ? 11 : 8), big ? 8.5 : 7, false, col, 0.85, "r");
        hit(R.x, by, R.w, bh, { kind: "sig", li: li });
    }
    if (WD.cur >= 0) { var pb = host.beat() % 4; rgba(P.accent, 0.9); g.move_to(X(pb), y0); g.line_to(X(pb), y0 + bh * 6); g.stroke(); }
    if (big) txt("bar " + (WD.bar + 1) + " bright, the 3 before it as afterimages · drag sideways = swing, up/down = level", R.x + 8, R.y + R.h - 4, 8.5, false, P.ink, 0.45);
}

// ------------------------------------------------ Glyph: the chain as glyph tiles over glyph lanes
function drawGlyph(Lo, S) {
    var P = VIEW.P, g = mgraphics, R = Lo.R, big = Lo.big, th = Lo.chainH, tw2 = (R.w - 8) / 9;
    for (var i = 0; i < 9; i++) {
        if (VIEW.drag && VIEW.drag.kind === "gtile" && VIEW.drag.moved && VIEW.drag.from === i) continue;
        drawTile(S, S.chain[i], i, R.x + 4 + i * tw2, R.y + 4, tw2 - 4, th - 6, 1);
    }
    var d = VIEW.drag;
    if (d && d.kind === "gtile" && d.moved) {
        var to = Math.max(0, Math.min(8, Math.floor((d.x - R.x - 4) / tw2)));
        rgba(P.accent, 0.9); g.set_line_width(2); var lx = R.x + 4 + (to > d.from ? to + 1 : to) * tw2 - 2; g.move_to(lx, R.y + 2); g.line_to(lx, R.y + th); g.stroke(); g.set_line_width(1);
        drawTile(S, S.chain[d.from], d.from, d.x - tw2 / 2, R.y + 8, tw2 - 4, th - 6, 0.85);
    }
    drawGrid(Lo, S, { x: R.x, y: Lo.top, w: R.w, h: R.h - Lo.chainH }, 1);
}
function drawTile(S, pid, i, x, y, w, h, alpha) {
    var P = VIEW.P, g = mgraphics, on = S.pedals[pid].on, col = P.ped[pid], big = VIEW.big;
    rgba(on ? col : P.ink, on ? 0.12 * alpha : 0.05); AlienKit.chamfer(g, x, y, w, h, 5); g.fill();
    rgba(col, (on ? 0.9 : 0.3) * alpha); g.set_line_width(1); AlienKit.chamfer(g, x + 0.5, y + 0.5, w - 1, h - 1, 5); g.stroke();
    var gh = h - (big ? 24 : 6), gw = gh * 0.55;
    g.set_line_width(big ? 2.2 : 1.4); rgba(col, (on ? 1 : 0.35) * alpha);
    AlienKit.glyph(g, AlienKit.charGlyph(pid.charCodeAt(0) * 7 + pid.length), x + (big ? w / 2 - gw / 2 : 4), y + 4, gw, gh); g.stroke(); g.set_line_width(1);
    if (big) txt(fit(E.PBY[pid].label, w - 4, 8.5), x + w / 2, y + h - 6, 8.5, false, P.ink, on ? 0.9 : 0.4, "c");
    else txt(fit(E.PBY[pid].label, w - gw - 8, 7), x + gw + 7, y + h / 2 + 3, 7, false, P.ink, on ? 0.9 : 0.4);
    txt(String(i + 1), x + w - 4, y + 9, 7, false, P.ink, 0.4, "r");
    hit(x, y, w, h, { kind: "gtile", idx: i, pid: pid, tip: (i + 1) + " " + E.PBY[pid].label + (on ? " on" : " bypassed") + " · click = bypass, drag = move in the chain" });
}

// ------------------------------------------------ Bloom: mutation tree
function bloomLayout(Lo, S) {
    var R = Lo.R, M = S.pedals.mutate, tree = M.tree, kids = {}, depth = {}, maxD = 0, leaves = 0, ypos = {};
    tree.forEach(function (n) { (kids[n.parent] = kids[n.parent] || []).push(n); });
    (function walk(n, d) { depth[n.id] = d; maxD = Math.max(maxD, d); var ch = kids[n.id] || []; if (!ch.length) { ypos[n.id] = leaves++; return ypos[n.id]; } var s = 0; ch.forEach(function (c) { s += walk(c, d + 1); }); ypos[n.id] = s / ch.length; return ypos[n.id]; })(tree[0], 0);
    var cols = Math.max(3, maxD + 2), X = function (d) { return R.x + 28 + (R.w - 90) * d / (cols - 1); }, Y = function (p) { return R.y + 22 + (R.h - 44) * (leaves > 1 ? p / (leaves - 1) : 0.5); };
    var pos = {}; tree.forEach(function (n) { pos[n.id] = { x: X(depth[n.id]), y: Y(ypos[n.id]), d: depth[n.id] }; });
    var act = tree.filter(function (n) { return n.id === M.node; })[0] || tree[0], ap = pos[act.id], buds = [];
    for (var k = 0; k < 3; k++) buds.push({ seed: E.newSeed(act.seed + 17, tree.length * 3 + k), x: Math.min(R.x + R.w - 50, X(depth[act.id] + 1) + (R.w > 500 ? 30 : 10)), y: Math.max(R.y + 14, Math.min(R.y + R.h - 14, ap.y + (k - 1) * Math.min(48, (R.h - 40) / 4))) });
    return { pos: pos, act: act, buds: buds, tree: tree };
}
function drawBloom(Lo, S) {
    var P = VIEW.P, g = mgraphics, B = bloomLayout(Lo, S), t = T(), big = Lo.big, M = S.pedals.mutate, nr = big ? 9 : 5.5;
    var sway = function (i) { return VIEW.calm ? 0 : Math.sin(t * 1.4 + i * 1.7) * 3; };
    B.tree.forEach(function (n, i) {
        if (n.parent < 0) return;
        var a = B.pos[n.parent], b = B.pos[n.id], on = isAncestor(B.tree, n.id, M.node);
        g.move_to(a.x, a.y); g.curve_to(a.x + (b.x - a.x) * 0.5, a.y + sway(i), a.x + (b.x - a.x) * 0.5, b.y + sway(i + 3), b.x, b.y);
        rgba(P.accent, on ? 0.2 : 0.08); g.set_line_width(on ? 5 : 3); g.stroke_preserve();
        rgba(P.accent, on ? 0.9 : 0.4); g.set_line_width(on ? 1.6 : 1); g.stroke();
    });
    g.set_line_width(1);
    B.buds.forEach(function (bd, k) {
        var a = B.pos[B.act.id];
        g.set_dash([2, 3]); g.move_to(a.x, a.y); g.curve_to((a.x + bd.x) / 2, a.y, (a.x + bd.x) / 2, bd.y + sway(k + 9), bd.x, bd.y); rgba(P.ghost, 0.55); g.stroke(); g.set_dash([]);
        var pulse = VIEW.calm ? 0 : 0.5 + 0.5 * Math.sin(t * 3 + k);
        rgba(P.ghost, 0.15 + 0.15 * pulse); g.arc(bd.x, bd.y, nr * 1.5, 0, 2 * Math.PI); g.fill();
        rgba(P.ghost, 0.9); g.arc(bd.x, bd.y, nr * 0.75, 0, 2 * Math.PI); g.fill();
        txt("+", bd.x, bd.y + (big ? 3.5 : 2.5), big ? 10 : 7, true, P.panelTip, 1, "c");
        if (big) txt(E.hex(bd.seed), bd.x + nr + 4, bd.y + 3, 8, false, P.ghost, 0.8);
        hit(bd.x - nr * 1.5, bd.y - nr * 1.5, nr * 3, nr * 3, { kind: "bud", seed: bd.seed, tip: "bud " + E.hex(bd.seed) + " · " + host.preview(bd.seed).diff + " steps differ · click to grow it" });
    });
    B.tree.forEach(function (n) {
        var p = B.pos[n.id], act = n.id === M.node, pv = host.preview(n.seed);
        if (act) { rgba(P.accent, 0.25); g.arc(p.x, p.y, nr * 2, 0, 2 * Math.PI); g.fill(); }
        rgba(act ? P.accent : P.panelTip); g.arc(p.x, p.y, nr, 0, 2 * Math.PI); g.fill();
        rgba(P.accent, 0.9); g.arc(p.x, p.y, nr, 0, 2 * Math.PI); g.stroke();
        if (big) {
            txt(n.seed ? E.hex(n.seed) : "source", p.x, p.y - nr - 4, 8, false, P.ink, 0.8, "c");
            for (var i = 0; i < 16; i++) { rgba(P.lane.acid, pv.acid[i] ? 0.9 : 0.15); g.rectangle(p.x - 16 + i * 2, p.y + nr + 4, 1.6, 4); g.fill(); rgba(P.lane.bass, pv.bass[i] ? 0.9 : 0.15); g.rectangle(p.x - 16 + i * 2, p.y + nr + 9, 1.6, 4); g.fill(); }
        }
        hit(p.x - nr - 3, p.y - nr - 3, nr * 2 + 6, nr * 2 + 6, { kind: "node", id: n.id, tip: (n.seed ? "seed " + E.hex(n.seed) : "the source") + " · " + pv.diff + " steps differ · click = select, double-click = keep" });
    });
    if (big) txt("Mutate " + (M.on ? "on" : "off") + " · slot " + (M.k.slot ? "B" : "A") + " · amount " + Math.round(E.eff(S, "mutate", "amount") * 100) + "% · locks " + (["r", "p", "a"].filter(function (k) { return M.locks[k]; }).join("").toUpperCase() || "none"), Lo.R.x + 8, Lo.R.y + Lo.R.h - 6, 8.5, false, P.ink, 0.5);
}
function isAncestor(tree, a, b) { var by = {}; tree.forEach(function (n) { by[n.id] = n; }); while (b !== undefined && b >= 0) { if (b === a) return true; b = by[b] ? by[b].parent : -1; } return false; }

// ------------------------------------------------ mouse
function onidle(x, y, but, cmd, shift, caps, opt) {
    var o = find(x, y), s = o && o.tip ? o.tip : "", Lo = layout(mgraphics.size[0], mgraphics.size[1]), S = host.S();
    if (o && o.kind === "dome") { var d = domePick(Lo, x, y); if (d) { var ln = S.lanes[d.li]; s = E.LANE_LABEL[ln.id] + " · step " + (d.i + 1) + " · " + stepInfo(S, d.li, ln.vars[ln.var][d.i]); } }
    if (o && o.kind === "ridge") { var TD = host.terrain(), b = terrainBar(Lo, TD.N, x); s = E.LANE_LABEL[S.lanes[o.li].id] + " · bar " + (b + 1) + " · energy " + Math.round(TD.energy[b] * 100) + "% · " + (TD.act[o.li][b] ? "playing" : "out") + " · enters at " + Math.round(S.lanes[o.li].enter * 100) + "%"; }
    if (o && o.kind === "sig") { var L2 = S.lanes[o.li]; s = E.LANE_LABEL[L2.id] + " · swing " + Math.round(L2.swing * 100) + "% · level " + Math.round(L2.vol * 100) + "%" + (S.pedals.phase.on ? " · phase drift " + Math.round(E.eff(S, "phase", "drift") * 100) + "%" : ""); }
    HOVER = s ? { tip: s, mx: x, my: y } : null;
    if (s !== VIEW.lastHover) { VIEW.lastHover = s; VIEW.dirty = true; }
}
function onidleout() { HOVER = null; VIEW.lastHover = ""; SCRUB = -1; VIEW.dirty = true; }
function terrainBar(Lo, N, x) { return Math.max(0, Math.min(N - 1, Math.round((x - Lo.R.x - 10) / Math.max(1, Lo.R.w - 20) * (N - 1)))); }
function onclick(x, y, but, cmd, shift, caps, opt, ctrl) {
    var o = find(x, y), S = host.S(), Lo = layout(mgraphics.size[0], mgraphics.size[1]);
    VIEW.drag = null;
    if (!o) return;
    var ln = o.li !== undefined ? S.lanes[o.li] : null;
    if (o.kind === "mute") host.laneSet(o.li, "mute", !ln.mute);
    else if (o.kind === "solo") host.laneSet(o.li, "solo", !ln.solo);
    else if (o.kind === "var") host.laneSet(o.li, "var", o.v);
    else if (o.kind === "varcycle") host.laneSet(o.li, "var", (ln.var + (shift ? 3 : 1)) % 4);
    else if (o.kind === "mult") host.laneSet(o.li, "mult", o.v);
    else if (o.kind === "multcycle") host.laneSet(o.li, "mult", (ln.mult + (shift ? 3 : 1)) % 4);
    else if (o.kind === "num") { host.begin(); VIEW.drag = { kind: "num", o: o, y0: y, v0: ln[o.key] }; }
    else if (o.kind === "cell") cellDown(S, o.li, o.i, x, y, shift, cmd || ctrl, opt);
    else if (o.kind === "dome") {
        var d = domePick(Lo, x, y); if (!d) return;
        var s = S.lanes[d.li].vars[S.lanes[d.li].var][d.i];
        host.begin(); VIEW.drag = { kind: "dome", d: d, x0: x, y0: y, mode: "", rot: 0, had: !!s, v0: s ? s.v : 100 };
    }
    else if (o.kind === "ridge") { host.begin(); VIEW.drag = { kind: "ridge", li: o.li, x0: x, y0: y, v0: ln.enter, mode: "" }; }
    else if (o.kind === "sig") { host.begin(); VIEW.drag = { kind: "sig", li: o.li, x0: x, y0: y, sw0: ln.swing, vol0: ln.vol, mode: "" }; }
    else if (o.kind === "gtile") VIEW.drag = { kind: "gtile", from: o.idx, pid: o.pid, x0: x, x: x, moved: false };
    else if (o.kind === "node") host.selectNode(o.id);
    else if (o.kind === "bud") host.sprout(o.seed);
    VIEW.dirty = true;
}
function cellDown(S, li, i, x, y, shift, cmd, alt) {
    var ln = S.lanes[li], s = ln.vars[ln.var][i];
    host.begin();
    if (shift && s) { host.stepSet(li, i, { a: !s.a, v: s.a ? 96 : 120 }); return; }
    if (cmd && s) { host.stepSet(li, i, { s: !s.s }); return; }
    var wasOn = !!s;
    if (!s) { var prev = 0; for (var k = i - 1; k >= 0; k--) if (ln.vars[ln.var][k]) { prev = ln.vars[ln.var][k].n; break; } host.stepSet(li, i, { v: 100, n: prev, l: ln.id === "bass" ? 0.7 : 0.55, a: false, s: false }); }
    s = host.S().lanes[li].vars[host.S().lanes[li].var][i];
    VIEW.drag = { kind: "cell", li: li, i: i, y0: y, v0: s.v, n0: s.n, note: !!alt, moved: false, wasOn: wasOn };
}
function ondrag(x, y, but, cmd, shift, caps, opt) {
    var d = VIEW.drag, S = host.S(), Lo = layout(mgraphics.size[0], mgraphics.size[1]);
    if (!but) { dragEnd(d, x, y, Lo, S); VIEW.drag = null; VIEW.dirty = true; return; }
    if (!d) { if (VIEW.skin === "terrain") { SCRUB = terrainBar(Lo, host.terrain().N, x); } return; }
    var tipS = "";
    if (d.kind === "num") {
        var o = d.o, v = d.v0 + (d.y0 - y) / o.px * (o.key === "len" ? 1 : (o.hi - o.lo));
        if (o.key === "len") v = Math.round(v);
        host.laneSet(o.li, o.key, Math.max(o.lo, Math.min(o.hi, v)));
        var val = S.lanes[o.li][o.key]; tipS = E.LANE_LABEL[S.lanes[o.li].id] + " " + o.key + " " + (o.key === "len" ? val : Math.round(val * 100) + "%");
    } else if (d.kind === "cell") {
        if (Math.abs(y - d.y0) > 2) d.moved = true;
        var ln = S.lanes[d.li];
        if (d.note) { var nn = Math.round(d.n0 + (d.y0 - y) / 8); host.stepSet(d.li, d.i, { n: Math.max(-24, Math.min(36, nn)) }); tipS = E.LANE_LABEL[ln.id] + " · " + stepInfo(S, d.li, ln.vars[ln.var][d.i]); }
        else { var vv = Math.round(Math.max(1, Math.min(127, d.v0 + (d.y0 - y) * 1.2))); host.stepSet(d.li, d.i, { v: vv }); tipS = E.LANE_LABEL[ln.id] + " · step " + (d.i + 1) + " · v " + vv; }
    } else if (d.kind === "dome") {
        var D = d.d.D, dx = x - D.cx, dy = y - D.cy, r = Math.sqrt(dx * dx + dy * dy), a = Math.atan2(dy, dx) + Math.PI / 2; if (a < 0) a += 2 * Math.PI;
        var da = a - d.d.a; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
        if (!d.mode && (Math.abs(r - d.d.r) > 4 || Math.abs(da * r) > 4)) d.mode = Math.abs(r - d.d.r) > Math.abs(da * r) ? "vel" : "rot";
        var L3 = S.lanes[d.d.li];
        if (d.mode === "rot") { var steps = Math.round(da / (2 * Math.PI) * L3.len); if (steps !== d.rot) { host.rotate(d.d.li, steps - d.rot); d.rot = steps; } tipS = E.LANE_LABEL[L3.id] + " · shift " + (d.rot > 0 ? "+" : "") + d.rot; }
        if (d.mode === "vel") {
            if (!d.had) { host.stepSet(d.d.li, d.d.i, { v: 100, n: 0, l: 0.6, a: false, s: false }); d.had = true; }
            var v2 = Math.round(Math.max(1, Math.min(127, d.v0 + (r - d.d.r) * 2.5))); host.stepSet(d.d.li, d.d.i, { v: v2 }); tipS = E.LANE_LABEL[L3.id] + " · step " + (d.d.i + 1) + " · v " + v2;
        }
    } else if (d.kind === "ridge") {
        if (!d.mode && (Math.abs(x - d.x0) > 4 || Math.abs(y - d.y0) > 4)) d.mode = Math.abs(y - d.y0) > Math.abs(x - d.x0) ? "enter" : "scrub";
        var TD = host.terrain(), b = terrainBar(Lo, TD.N, x);
        if (d.mode === "enter") { host.laneSet(d.li, "enter", Math.max(0, Math.min(1, d.v0 + (y - d.y0) / 150))); tipS = E.LANE_LABEL[S.lanes[d.li].id] + " enters at " + Math.round(S.lanes[d.li].enter * 100) + "% energy"; }
        else { SCRUB = b; var ins = S.lanes.filter(function (l, i) { return TD.act[i][b] > 0; }).map(function (l) { return E.LANE_LABEL[l.id]; }); tipS = "bar " + (b + 1) + " · energy " + Math.round(TD.energy[b] * 100) + "% · " + (ins.join(" ") || "silence"); }
    } else if (d.kind === "sig") {
        if (!d.mode && (Math.abs(x - d.x0) > 4 || Math.abs(y - d.y0) > 4)) d.mode = Math.abs(x - d.x0) >= Math.abs(y - d.y0) ? "swing" : "vol";
        var L4 = S.lanes[d.li];
        if (d.mode === "swing") { host.laneSet(d.li, "swing", Math.max(0, Math.min(0.75, d.sw0 + (x - d.x0) / 300))); tipS = E.LANE_LABEL[L4.id] + " swing " + Math.round(L4.swing * 100) + "%"; }
        if (d.mode === "vol") { host.laneSet(d.li, "vol", Math.max(0, Math.min(1, d.vol0 + (d.y0 - y) / 150))); tipS = E.LANE_LABEL[L4.id] + " level " + Math.round(L4.vol * 100) + "%"; }
    } else if (d.kind === "gtile") { d.x = x; if (Math.abs(x - d.x0) > 4) d.moved = true; tipS = d.moved ? "move " + E.PBY[d.pid].label : ""; }
    HOVER = tipS ? { tip: tipS, mx: x, my: y } : HOVER;
    VIEW.dirty = true;
}
function dragEnd(d, x, y, Lo, S) {
    if (!d) return;
    if (d.kind === "cell" && !d.moved && d.wasOn) host.stepSet(d.li, d.i, null);          // click on a step that was on: off
    if (d.kind === "dome" && !d.mode) { var ln = S.lanes[d.d.li]; host.stepSet(d.d.li, d.d.i, d.had ? null : { v: 100, n: 0, l: 0.6, a: false, s: false }); }
    if (d.kind === "gtile") {
        if (!d.moved) host.toggle(d.pid, true);
        else { var tw3 = (Lo.R.w - 8) / 9, to = Math.max(0, Math.min(8, Math.floor((x - Lo.R.x - 4) / tw3))); if (to !== d.from) host.reorder(d.from, to); }
    }
}
function ondblclick(x, y) {
    var o = find(x, y);
    if (o && o.kind === "node") { host.selectNode(o.id); host.keep(); }
    if (o && o.kind === "num") { host.begin(); var dv = { swing: 0, len: 16, vol: 0.8, enter: 0.3 }; host.laneSet(o.li, o.key, dv[o.key]); }
    VIEW.dirty = true;
}

/*
 * Spektra XenoPineal: the v8ui glue. One script, two roles:
 *   strip (default)   owns the device core (PedalsCore): parameters in, note table + LOM writes out
 *   window ("bigview 1", sent by the floating window's loadbang)   draws from the state Dict the strip writes,
 *                     sends its edits back as "act <json>" (the window's outlet goes to the strip)
 * The drawing code (common.js, pedals-ui.js / lanes-ui.js) is the same as the browser mockup's; here `host` is
 * built over the device state instead of the page.
 */
inlets = 1;
outlets = 1;
// mgraphics drawing (pixel coordinates, nothing filled unless asked): without init() v8ui never calls paint()
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;
var BANNER_MS = 8000;
var ROLE = "strip", CORE = null, FALLBACK = null, REMOTE = { S: null, dev: null, ver: 0 }, DICT = "", BEAT = { b: 0, playing: 0 };
function coreIO() {
    return { out: function () { outlet(0, Array.prototype.slice.call(arguments)); }, LiveAPI: typeof LiveAPI !== "undefined" ? LiveAPI : null,
             Dict: typeof Dict !== "undefined" ? Dict : null, post: function (s) { post(s); },
             // run later in Max's low-priority queue (Live API observer callbacks can't change the Set or start more work)
             defer: function (fn) { var t = new Task(function () { try { fn(); } catch (e) { post("Spektra XenoPineal: " + e + "\n"); } }, this); t.schedule(0); } };
}
function core() { if (!CORE) CORE = PedalsCore.create(coreIO()); return CORE; }

// ------------------------------------------------ the view host (strip: the core; window: the Dict)
var VH = (function () {
    var E = PedalsEngine, cache = { v: -1, pat: {}, ter: null, win: null, prev: {} };
    function S() { return ROLE === "strip" ? core().state() : (REMOTE.S || FALLBACK || (FALLBACK = PedalsEngine.defaultState())); }
    function ver() { return ROLE === "strip" ? core().host.ver() : REMOTE.ver; }
    function dev() { return ROLE === "strip" ? { li: core().host.lane(), lane: core().laneId() } : (REMOTE.dev || { li: 1, lane: "bass" }); }
    function send(name, args) { if (ROLE === "strip") { var f = core().host[name]; if (f) f.apply(null, args); } else outlet(0, "act", JSON.stringify([name].concat(args))); }
    function fresh() { if (cache.v !== ver()) cache = { v: ver(), pat: {}, ter: null, win: null, prev: {} }; }
    function beat() { return BEAT.b; }
    function cycleAt(li) { var s = S(), ln = s.lanes[li], n = E.spb(ln), k = Math.floor(Math.max(0, beat()) * n), len = ln.len, c = Math.floor(k / len); return { c: c, k0: c * len, i: k - c * len }; }
    var h = {
        S: S, ver: ver, playing: function () { return !!BEAT.playing; }, beat: beat, err: function (m) { post(m + "\n"); }, begin: function () { },
        pattern: function (li) { fresh(); if (!cache.pat[li]) { var c = cycleAt(li); cache.pat[li] = E.renderCycle(S(), li, c.c, c.k0, {}); } return cache.pat[li]; },
        pos: function (li) { if (!BEAT.playing) return null; var c = cycleAt(li), p = h.pattern(li); return { i: c.i % Math.max(1, p.length), pat: p }; },
        terrain: function () {
            fresh(); if (cache.ter) return cache.ter;
            var s = S(), N = s.pedals.arc.on ? E.arcBars(s) : 16, notes = E.renderBars(s, N, { respectMute: false }), act = [], en = [];
            for (var b = 0; b < N; b++) en.push(E.energy(s, b));
            notes.forEach(function (ln) { var a = []; for (var b2 = 0; b2 < N; b2++) a.push(0); ln.forEach(function (n) { var bb = Math.floor(n.b / 4); if (bb < N) a[bb] += n.v; }); var mx = Math.max.apply(null, a) || 1; act.push(a.map(function (v) { return v ? Math.max(0.1, v / mx) : 0; })); });
            return (cache.ter = { N: N, act: act, energy: en });
        },
        window: function () {
            fresh(); var cb = Math.min(63, Math.floor(beat() / 4) % 64); if (cache.win && cache.win.bar === cb) return cache.win;
            var all = E.renderBars(S(), cb + 1, { respectMute: false }), bars = [];
            for (var age = 0; age < 4; age++) { var bb = cb - age; bars.push(bb < 0 ? null : all.map(function (ln) { return ln.filter(function (n) { return Math.floor(n.b / 4) === bb; }).map(function (n) { return { b: n.b - bb * 4, d: n.d, v: n.v }; }); })); }
            return (cache.win = { bars: bars, bar: cb, cur: BEAT.playing ? cb : -1 });
        },
        preview: function (seed) {
            fresh(); if (cache.prev[seed]) return cache.prev[seed];
            var A = JSON.parse(JSON.stringify(S())), B = JSON.parse(JSON.stringify(S())), r = { acid: [], bass: [], diff: 0 };
            A.pedals.mutate.on = !!seed; A.pedals.mutate.seeds[A.pedals.mutate.k.slot ? "B" : "A"] = seed; B.pedals.mutate.on = false;
            for (var li = 0; li < 6; li++) { var PA = E.renderCycle(A, li, 0, 0), PB = E.renderCycle(B, li, 0, 0); for (var i = 0; i < Math.max(PA.length, PB.length); i++) { var a = PA[i], b = PB[i]; if (!!a !== !!b || (a && b && (a.n !== b.n || a.a !== b.a))) r.diff++; } if (li === 1) r.bass = PA.slice(0, 16).map(Boolean); if (li === 2) r.acid = PA.slice(0, 16).map(Boolean); }
            return (cache.prev[seed] = r);
        },
        scope: function () { return false; },
        devLane: function () { return dev().li; },
        kitName: function () { var P = PedalsCore.pack(), s = S(), k = P && s.kit ? P.kit(s.kit) : null; return k ? k.name : ""; },
        autoTargets: function () { if (ROLE === "strip") return core().host.autoTargets(); var P = PedalsCore.pack(), s = S(), c = P && s.curve ? P.curve(s.curve) : null, o = {}; if (c) c.pedals.forEach(function (t) { o[t[0]] = true; }); return o; },
        autoInfo: function () { if (ROLE === "strip") return core().host.autoInfo(); var d = dev(), P = PedalsCore.pack(), s = S(), k = P && s.kit ? P.kit(s.kit) : null; return (k ? "kit " + k.name + " · " : "") + PedalsCore.LANE_LABEL[d.lane] + " lane"; },
        fillPending: function () { return ROLE === "strip" ? core().host.fillPending() : false; },
        // the last action's result (Write / Transform / Revert / Fill / Mutate), shown as a banner for BANNER_MS
        status: function () { return ROLE === "strip" ? core().host.status() : (REMOTE.dev && REMOTE.dev.status) || null; },
        anim: function () { var st = h.status(); return !!st && Date.now() - st.t < BANNER_MS + 500; }
    };
    ["toggle", "knob", "trip", "fill", "mutate", "keep", "lock", "loadSeed", "reorder", "laneSet", "stepSet", "rotate", "selectNode", "sprout"].forEach(function (name) {
        h[name] = function () { send(name, Array.prototype.slice.call(arguments)); };
    });
    return h;
})();
var host = VH;

// ------------------------------------------------ messages
function anything() {
    var a = [messagename].concat(arrayfromargs(arguments));
    if (messagename === "sync") { readDict(); return; }
    if (messagename === "beat") { BEAT.b = +a[1]; if (ROLE === "strip") core().msg(["beat", a[1]]); VIEW.dirty = true; return; }
    if (messagename === "transport") BEAT.playing = +a[1];
    if (ROLE !== "strip") { if (messagename === "dictname") { DICT = String(a[1]); readDict(); outlet(0, "act", JSON.stringify(["hello"])); } return; }
    var r = core().msg(a);
    VIEW.dirty = true;
    return r;
}
// the strip's "sync" arrives as a bang: [route ... sync] strips the selector before [s ---pedals_sync]
function bang() { if (ROLE !== "strip") readDict(); }
function readDict() {
    if (!DICT || typeof Dict === "undefined") return;
    try { var d = new Dict(DICT), s = d.get("state"), dv = d.get("dev"); if (s) { REMOTE.S = JSON.parse(String(s)); REMOTE.dev = dv ? JSON.parse(String(dv)) : null; REMOTE.ver++; VIEW.dirty = true; } } catch (e) { }
}
function bigview(v) { VIEW.big = +v ? 1 : 0; gate.roleKnown = true; setMotion(); if (+v) { ROLE = "window"; outlet(0, "act", JSON.stringify(["hello"])); } }
var dictTask = new Task(function () { if (ROLE === "strip" && CORE) CORE.syncDict(Date.now()); }, this); dictTask.interval = 100; dictTask.repeat();   // replaces common.js bigview: the window role
function init() { if (ROLE === "strip") core().init(); }
// the blob parameter "XenoPineal State": patterns, lanes, mutation tree, kit, pad override (strip only)
function getvalueof() { return ROLE === "strip" ? core().save() : "{}"; }
function setvalueof(v) { if (ROLE === "strip" && v) core().restore(String(v)); }
