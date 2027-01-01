/*
 * Spektra Pump: curve editor display (v8ui + mgraphics). No fixed roles.
 * One beat left to right. The curve is the gain reduction per beat position:
 * top = no duck, bottom = full Depth. Mode Grid: x=0 is the beat. Mode Follow:
 * x=0 is the hit of the chosen source track (any group member), found from its
 * beat-folded level, so the duck lines up with that track wherever it plays.
 * Ghosts show the source and this track (group store) so you can draw to fit.
 * Pump never hears the followed track's audio: Follow lines the curve up with where that
 * track's hit sits in the beat, from its Spektra's analysis (a groove-synced ducker, not a
 * sidechain compressor). It needs a Spektra on the followed track, the same Group, and Play.
 *
 * In:  points x y ... | depth <dB> | band <0 Sub,1 Low,2 Full> | preset <name> | presetindex <i> | on <0/1>
 *      mode <0 Grid,1 Follow> | source <track name> | fit | wet <0..1> | play <phase> [gain]   (+ group/key/trackname via group-glue.js)
 *      play: beat phase from plugphasor~ (snapshot~); without a gain the display computes it from the curve like gen~ does.
 * Out: x0..x7 / y0..y7 <v>  (the curve as 8 breakpoints, gen~ Params; unused points sit at x=1)
 *      offset <0..1>        (Follow: beat phase of the source's hit, gen~ Param)
 *      setband <i> | setdepth <dB>   (a preset moves the Band / Depth parameters)
 *      points x y ...       (mockup)
 *      skin <0-5 | id>  calm <0/1>   (alien branch: src/shared/skin-theme.js; animated skins redraw ~15 fps while shown)
 * Parameter (blob): getvalueof/setvalueof store [source, x0, y0, x1, y1, ...] with the Set.
 * Mouse: drag a point; click empty space to add; shift-click deletes; click the source name to change it.
 */
autowatch = 0;
inlets = 1;
outlets = 1;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

var FONT = "Ableton Sans Medium", FONT_BOLD = "Ableton Sans Bold";
var BANDS = ["Sub < 120 Hz", "Low < 250 Hz", "Full band"];
var st = { pts: [[0, 1], [0.04, 1], [0.22, 0.12], [0.25, 0]], depth: 4, band: 0, preset: "Psy roll", on: 1, ph: 0, gain: 1,
           mode: 0, source: null, offset: 0, wet: 1, phT: 0 };
var drag = -1, pal = null, palTime = 0, lastR = null, hits = [], members = [], MAXPTS = 8;
var PRESETS = {
    "Psy roll": { band: 0, depth: 4, points: [[0, 1], [0.04, 1], [0.22, 0.12], [0.25, 0]] },
    "Psy tight": { band: 0, depth: 8, points: [[0, 1], [0.08, 1], [0.2, 0.1], [0.24, 0]] },
    "Techno pump": { band: 2, depth: 6, points: [[0, 1], [0.02, 1], [0.2, 0.45], [0.45, 0.08], [0.55, 0]] },
    "Rumble swell": { band: 1, depth: 9, points: [[0, 1], [0.05, 1], [0.3, 0.5], [0.6, 0.1], [0.75, 0]] },
    "Hat breathe": { band: 2, depth: 3, points: [[0, 1], [0.02, 1], [0.15, 0.2], [0.22, 0]] },
    "Pad duck": { band: 2, depth: 5, points: [[0, 1], [0.03, 1], [0.3, 0.3], [0.48, 0]] },
};
var PRESET_ORDER = ["Psy roll", "Psy tight", "Techno pump", "Rumble swell", "Hat breathe", "Pad duck"];
function presetindex(i) { var n = PRESET_ORDER[Math.round(+i)]; if (n) applyPreset(n); }
function applyPreset(name) {
    var P = PRESETS[name]; if (!P) return;
    st.preset = name; st.pts = P.points.map(function (p) { return p.slice(); });
    st.band = P.band; st.depth = P.depth;
    outlet(0, "setband", P.band); outlet(0, "setdepth", P.depth);
    emit();
}
var BAND_KEYS = ["sub", "low", "full"];
if (typeof glue !== "undefined") glue.tag = "Spektra Pump";

// The Task (not paint) keeps the Follow offset for gen~ current, so the duck follows its source
// whether or not Live is drawing this device. Redraws go through a RenderGate (render-gate.js):
// every frame while Live plays (playhead, GR meter), otherwise only when what it shows changed.
var gate = new RenderGate("pump");
gate.roleKnown = true;                                   // the Pump has only its strip view
var shownSig = "", lastCheck = 0, groupSig = "";
var task = new Task(function () {
    var now = Date.now();
    checkTheme(now);
    if (now - lastCheck >= 250) {
        lastCheck = now;
        var src = typeof groupSource === "function" ? groupSource() : null;
        followOffset(src);
        groupSig = src ? [src.sig, JSON.stringify(pumpStatus(src, isPlaying(now))), (src.roster || []).length].join("|") : "-";
    }
    var sig = stateSig(now);
    var changed = sig !== shownSig || isPlaying(now);
    gate.tick(now, undefined, changed);
}, this);
task.interval = 33;
task.repeat();
function notifydeleted() { task.cancel(); }
function stateSig(now) {
    return [groupSig, JSON.stringify(st.pts), st.depth, st.band, st.mode, st.source, st.on, st.wet, st.preset, st.offset.toFixed(4), drag, isPlaying(now) ? 1 : 0].join("|");
}
// Follow: line the curve up with the followed track's hit (gen~ Param), from its published level
function followOffset(src) {
    if (!st.mode || !src || !src.members) return;
    for (var i = 0; i < src.members.length; i++) {
        var m = src.members[i];
        if (m.name !== st.source || !m.pub) continue;
        var ms = m.pub.ms[BAND_KEYS[st.band]], pk = 0;
        for (var z = 1; z < ms.length; z++) if (ms[z] > ms[pk]) pk = z;
        sendOffset(pk / ms.length);
        return;
    }
}
function checkTheme(now) {
    if (now - palTime < 500) return;
    palTime = now;
    var bg = readColor("live_lcd_bg");
    if (bg && (!pal || !sameColor(bg, pal.bg))) { pal = palette(bg); gate.dirty = true; }
}
function stats() { gate.report(Date.now(), "Spektra Pump" + (typeof glue !== "undefined" && glue.selfName ? " (" + glue.selfName + ")" : "")); }
function active(v) { gate.setActive(v, Date.now()); }

function points() { var a = arrayfromargs(arguments), p = []; for (var i = 0; i + 1 < a.length; i += 2) p.push([+a[i], +a[i + 1]]); if (p.length >= 2) { st.pts = p; writeTable(); } }
function depth(v) { st.depth = +v; }
function band(i) { st.band = clamp(Math.round(+i), 0, 2); }
function mode(i) { st.mode = +i ? 1 : 0; if (!st.mode) sendOffset(0); }
function source(name) { st.source = String(name); try { notifyclients(); } catch (e) { } }
function getvalueof() { var o = [st.source || "-"]; st.pts.forEach(function (p) { o.push(p[0], p[1]); }); return o; }
function setvalueof() {
    var a = arrayfromargs(arguments);
    if (a.length) st.source = a[0] === "-" ? null : String(a[0]);
    var p = []; for (var i = 1; i + 1 < a.length; i += 2) p.push([+a[i], +a[i + 1]]);
    if (p.length >= 2) st.pts = p;
    writeTable();
}
// Fit: hold through the hit, then release so the level is ~85% back just before the next 16th.
function fit() {
    var y85 = Math.min(1, -20 * Math.log(0.85) / Math.LN10 / Math.max(0.5, st.depth));
    st.pts = [[0, 1], [0.04, 1], [0.235, y85], [0.25, 0]];
    st.preset = "Fitted";
    writeTable(); emit();
}
function curveAt(x) {
    var P = st.pts;
    if (x <= P[0][0]) return P[0][1];
    for (var i = 1; i < P.length; i++) if (x <= P[i][0]) { var t = (x - P[i - 1][0]) / (P[i][0] - P[i - 1][0] || 1); return P[i - 1][1] + (P[i][1] - P[i - 1][1]) * t; }
    return P[P.length - 1][1];
}
// The curve as gen~ Params: 8 breakpoints, unused ones parked at x = 1 with the last y.
function writeTable() {
    var P = st.pts.slice(0, MAXPTS), last = P[P.length - 1][1];
    for (var i = 0; i < MAXPTS; i++) {
        var p = i < P.length ? P[i] : [1, last];
        outlet(0, "x" + i, +(+p[0]).toFixed(5)); outlet(0, "y" + i, +(+p[1]).toFixed(5));
    }
}
function sendOffset(v) { if (Math.abs(v - st.offset) > 0.002 || v === 0) { st.offset = v; outlet(0, "offset", +v.toFixed(4)); } }
function preset(name) { name = String(name); if (PRESETS[name]) applyPreset(name); else st.preset = name; }
function on(v) { st.on = +v ? 1 : 0; }
function wet(v) { st.wet = clamp(+v, 0, 1); }
// Beat phase from plugphasor~ (device: snapshot~, ~30/s; mockup: also sends the gain).
function play(ph, g) {
    ph = +ph;
    if (Math.abs(ph - st.ph) > 1e-6) st.phT = Date.now();
    st.ph = ph;
    st.gain = g === undefined ? gainAt(ph) : +g;
}
function wrap1(x) { return ((x % 1) + 1) % 1; }
// Same law as pump.genexpr: gain = dbtoa(-curve * depth), scaled by wet; 1 when off.
function gainAt(ph) {
    if (!st.on) return 1;
    var t = Math.pow(10, -curveAt(wrap1(ph - (st.mode ? st.offset : 0))) * st.depth / 20);
    return 1 + (t - 1) * st.wet;
}
function isPlaying(now) { return now - st.phT < 500; }

// ------------------------------------------------------------ group: picker + guidance
var STATE_TEXT = { live: "listening\u2026 (needs one beat)", stopped: "waiting for Play", silent: "no audio (track or device off?)" };
// Tracks Follow can pick: every Spektra announcing in this group (any state), minus this track.
function rosterOf(src) {
    if (!src) return [];
    if (src.roster) return src.roster;
    return (src.members || []).map(function (m) { return { id: m.id, name: m.name, color: m.color, state: "live", beats: 1 }; });
}
function pickList(src) {
    var out = [];
    rosterOf(src).forEach(function (m) {
        if (src.selfName ? m.name === src.selfName : (src.self && m.id === src.self)) return;
        if (out.indexOf(m.name) < 0) out.push(m.name);
    });
    return out;
}
function analysed(src, name) {
    var ms = (src && src.members) || [];
    for (var i = 0; i < ms.length; i++) if (ms[i].name === name && ms[i].pub && ms[i].pub.beats > 0) return ms[i];
    return null;
}
// What the display should say. lines: main guidance (empty when all is fine); foot: one-line hint.
function pumpStatus(src, playing) {
    var g = src && src.group && src.group !== "Off" ? src.group : null, lines = [], foot = null, i;
    var ro = rosterOf(src), picks = pickList(src);
    if (st.mode) {
        if (!g) lines = ["Group is \u2013. Set the same Group (A\u2013D) as the", "Spektra on the track you want to follow."];
        else if (!picks.length) lines = ["No Spektra in Group " + g + " yet. Add Spektra to the", "track you want to follow, set its Group to " + g + "."];
        else if (!st.source) lines = ["Click \u201cfollows \u2014 pick\u201d to choose the track", "whose hit the duck should line up with."];
        else if (picks.indexOf(st.source) < 0) lines = [st.source + " is not in Group " + g + ".", "Click its name to pick another track."];
        else if (!analysed(src, st.source)) {
            var m = null; for (i = 0; i < ro.length; i++) if (ro[i].name === st.source) m = ro[i];
            var s = m && STATE_TEXT[m.state] ? m.state : "stopped";
            lines = [st.source + ": " + STATE_TEXT[s] + "."];
            if (s === "stopped") lines.push("Pump times the duck from " + st.source + "'s Spektra;", "it doesn't listen to its audio.");
        }
    }
    if (!lines.length && !playing) foot = "Stopped: the curve runs only while Live plays.";
    else if (g && src.selfName) {
        var here = false; for (i = 0; i < ro.length; i++) if (ro[i].name === src.selfName) here = true;
        if (!here) foot = "Add Spektra on this track to see its level here.";
    }
    return { lines: lines, foot: foot };
}

function arrayfromargs(args) { return Array.prototype.slice.call(args); }
function rgba(c, a) { mgraphics.set_source_rgba(c[0], c[1], c[2], a === undefined ? c[3] : a); }
function text(s, x, y) { mgraphics.move_to(x, y); mgraphics.show_text(s); }
function textW(s) { return mgraphics.text_measure(s)[0]; }
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

// a failed colour read keeps the last good palette (checkTheme); the first one falls back to dark
function palette(bg) { return SpektraSkins.palette("pump", skinId, bg, pal); }
// Skin (alien branch): colours + one animated treatment under the curve (SpektraSkins.pumpFx). The curve,
// grid, handles and labels are drawn exactly as on Classic, on top. Calm stops the animation.
var skinId = "classic", skinCalm = 0, skinT0 = Date.now(), skinCalmT = 0, SKIN_CAP = 66;
function skinMotion() { var S = typeof SpektraSkins !== "undefined" ? SpektraSkins.get(skinId) : null; gate.setMotion(S && S.motion && !skinCalm ? SKIN_CAP : 0); }
function skin(v) {
    var id = typeof SpektraSkins !== "undefined" ? SpektraSkins.index(v) : "classic";
    if (id === skinId) return;
    skinId = id; pal = palette(pal ? pal.bg : null);
    skinMotion(); gate.dirty = true;
}
function calm(v) {
    var c = (+v) ? 1 : 0;
    if (c === skinCalm) return;
    skinCalm = c; if (c) skinCalmT = Date.now() - skinT0; else skinT0 = Date.now() - skinCalmT;
    skinMotion(); gate.dirty = true;
}   // src/shared/skin-theme.js

function area(W, H) { return { x: 6, y: 20, w: W - 40, h: H - 34 }; }
function px(r, x) { return r.x + r.w * x; }
function py(r, y) { return r.y + r.h * y; }

function paint() {
    var now = Date.now(), ok = true;
    if (!pal) pal = palette();
    try { drawPump(now); } catch (e) {
        ok = false;
        try { mgraphics.new_path(); } catch (e2) { }
        if (now - (paint.warned || 0) > 5000) { paint.warned = now; try { post("Spektra Pump draw error: " + e + "\n"); } catch (e3) { } }
    }
    shownSig = stateSig(now);
    gate.painted(now, Date.now() - now, !ok);
}
function drawPump(now) {
    var sz = mgraphics.size, W = sz[0], H = sz[1], r = area(W, H);
    lastR = r;
    rgba(pal.corner); mgraphics.rectangle(0, 0, W, H); mgraphics.fill();
    var g = mgraphics.pattern_create_linear(0, 0, 0, H);
    g.add_color_stop_rgba(0, pal.top[0], pal.top[1], pal.top[2], 1);
    g.add_color_stop_rgba(1, pal.bot[0], pal.bot[1], pal.bot[2], 1);
    mgraphics.set_source(g); mgraphics.rectangle_rounded(0, 0, W, H, 6, 6); mgraphics.fill();
    mgraphics.set_line_width(1);
    // grid: 16ths (K B B B) and 64ths
    for (var q = 0; q <= 16; q++) {
        var x = Math.round(px(r, q / 16)) + 0.5;
        rgba(q % 4 === 0 ? pal.gridMajor : pal.grid);
        mgraphics.move_to(x, r.y); mgraphics.line_to(x, r.y + r.h); mgraphics.stroke();
    }
    mgraphics.select_font_face(FONT_BOLD); mgraphics.set_font_size(8.5);
    var steps = st.mode ? ["hit", "+1/16", "+2/16", "+3/16"] : ["1", "2", "3", "4"];
    for (q = 0; q < 4; q++) { rgba(q || !st.mode ? pal.label : pal.kick, 0.9); text(steps[q], px(r, q / 4) + 3, r.y + r.h + 11); }
    if (pal.decor) SpektraSkins.post(mgraphics, pal, W, H);            // skin glow / scanlines: under everything that follows
    // ghosts from the group store: the source (Follow) and this track
    var src = typeof groupSource === "function" ? groupSource() : null;
    members = src ? src.members : [];
    var srcM = null, selfM = null;
    for (var mi = 0; mi < members.length; mi++) {
        if (members[mi].name === st.source) srcM = members[mi];
        if (src && members[mi].id === src.self) selfM = members[mi];
    }
    if (st.mode && srcM && srcM.pub) followOffset(src);
    var rot = st.mode ? st.offset : 0;
    if (srcM) ghost(r, srcM.pub, pal.kick, rot);
    if (selfM && selfM !== srcM) ghost(r, selfM.pub, pal.bass, rot);
    // curve (gain reduction): filled from the top
    var P = st.pts;
    if (pal.decor) { SpektraSkins.pumpFx(mgraphics, pal, r, P, (skinCalm ? skinCalmT : now - skinT0) / 1000, st.on); mgraphics.set_line_width(1); }
    mgraphics.move_to(px(r, 0), r.y);
    for (var i = 0; i < P.length; i++) mgraphics.line_to(px(r, P[i][0]), py(r, P[i][1]));
    mgraphics.line_to(px(r, 1), py(r, P[P.length - 1][1]));
    mgraphics.line_to(px(r, 1), r.y); mgraphics.close_path();
    rgba(pal.accent, st.on ? 0.22 : 0.08); mgraphics.fill();
    for (i = 0; i < P.length; i++) { if (i === 0) mgraphics.move_to(px(r, P[i][0]), py(r, P[i][1])); else mgraphics.line_to(px(r, P[i][0]), py(r, P[i][1])); }
    mgraphics.line_to(px(r, 1), py(r, P[P.length - 1][1]));
    var w = [6, 3, 1.6], a = [0.08, 0.18, 1];
    for (var k = 0; k < 3; k++) { rgba(pal.accent, st.on ? a[k] : a[k] * 0.4); mgraphics.set_line_width(w[k]); if (k < 2) mgraphics.stroke_preserve(); else mgraphics.stroke(); }
    mgraphics.set_line_width(1);
    for (i = 0; i < P.length; i++) {
        rgba(pal.text, 0.95); mgraphics.arc(px(r, P[i][0]), py(r, P[i][1]), drag === i ? 4.5 : 3.2, 0, Math.PI * 2); mgraphics.fill();
    }
    // playhead (Follow: relative to the followed hit, like the curve)
    if (st.on) {
        var xh = Math.round(px(r, st.mode ? wrap1(st.ph - st.offset) : st.ph)) + 0.5;
        rgba(pal.text, 0.35); mgraphics.move_to(xh, r.y); mgraphics.line_to(xh, r.y + r.h); mgraphics.stroke();
    }
    drawStatus(r, pumpStatus(src, isPlaying(now)));
    // header: preset · band · depth · source (click to change)
    hits = [];
    mgraphics.select_font_face(FONT_BOLD); mgraphics.set_font_size(9.5); rgba(pal.accent); text(st.preset.toUpperCase(), 7, 13);
    var tw = textW(st.preset.toUpperCase());
    mgraphics.select_font_face(FONT); mgraphics.set_font_size(9); rgba(pal.label);
    var hd = BANDS[st.band] + "  \u00b7  " + st.depth.toFixed(1) + " dB" + (st.on ? "" : "  \u00b7  BYPASSED");
    text(hd, 7 + tw + 8, 13);
    var sx = 7 + tw + 8 + textW(hd) + 10;
    if (st.mode) {
        var sn = "follows " + (st.source || "\u2014 pick \u25be");
        mgraphics.select_font_face(FONT_BOLD); var sw = textW(sn) + 10;
        rgba(pal.kick, 0.2); mgraphics.rectangle_rounded(sx, 3, sw, 14, 4, 4); mgraphics.fill();
        rgba(pal.kick); text(sn, sx + 5, 13);
        hits.push({ x: sx, y: 3, w: sw, h: 14, fn: nextSource });
    } else { rgba(pal.label); text("grid", sx, 13); }
    mgraphics.set_font_size(8); text("0", r.x + r.w + 4, r.y + 6); text("\u2212" + Math.round(st.depth), r.x + r.w + 4, r.y + r.h);
    // gain-reduction meter
    var grDb = st.on ? -20 * Math.log(Math.max(1e-6, st.gain)) / Math.LN10 : 0;
    var mx = W - 12, mh = r.h * clamp(grDb / Math.max(1, st.depth), 0, 1);
    rgba(pal.grid); mgraphics.rectangle_rounded(mx, r.y, 6, r.h, 3, 3); mgraphics.fill();
    rgba(pal.accent); mgraphics.rectangle_rounded(mx, r.y, 6, Math.max(2, mh), 3, 3); mgraphics.fill();
    mgraphics.set_font_size(8); rgba(pal.text, 0.85);
    var gs = "GR " + grDb.toFixed(1); text(gs, W - textW(gs) - 4, 13);
}

function nextSource(dir) {
    var names = pickList(typeof groupSource === "function" ? groupSource() : null);
    if (!names.length) return;
    var i = names.indexOf(st.source);
    i = (i + (dir || 1) + names.length) % names.length;
    source(names[i]);
}
function drawStatus(r, s) {
    mgraphics.select_font_face(FONT); mgraphics.set_font_size(8.5);
    if (s.lines.length) {
        var lh = 11, w = 0, i;
        for (i = 0; i < s.lines.length; i++) w = Math.max(w, textW(s.lines[i]));
        w = Math.min(w + 12, r.w - 8);
        var h = s.lines.length * lh + 8, x = r.x + 4, y = r.y + r.h - h - 4;
        rgba(pal.bot, 0.9); mgraphics.rectangle_rounded(x, y, w, h, 5, 5); mgraphics.fill();
        rgba(pal.kick, 0.8); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 0.5, y + 0.5, w - 1, h - 1, 5, 5); mgraphics.stroke();
        for (i = 0; i < s.lines.length; i++) { rgba(i ? pal.label : pal.text); text(s.lines[i], x + 6, y + 13 + i * lh); }
    } else if (s.foot) {
        var fw = textW(s.foot) + 10, fx = r.x + 4, fy = r.y + r.h - 18;
        rgba(pal.bot, 0.85); mgraphics.rectangle_rounded(fx, fy, fw, 14, 4, 4); mgraphics.fill();
        rgba(pal.label); text(s.foot, fx + 5, fy + 10);
    }
}
function ghost(r, pub, col, rot) {
    if (!pub || !pub.beats) return;
    var raw0 = pub.ms[BAND_KEYS[st.band]], n = raw0.length, mx = 1e-20, ms = new Float64Array(n), sh = Math.round((rot || 0) * n);
    var raw = new Float64Array(n); for (var q = 0; q < n; q++) raw[q] = raw0[(q + sh) % n];
    for (var j = 0; j < n; j++) { var sm = 0; for (var k = -2; k <= 2; k++) sm += raw[(j + k + n) % n]; ms[j] = sm / 5; }
    for (var i = 0; i < n; i++) mx = Math.max(mx, ms[i]);
    if (mx < 1e-8) return;
    mgraphics.move_to(r.x, r.y + r.h);
    for (i = 0; i < n; i++) {
        var d = 10 * Math.log(Math.max(ms[i] / mx, 1e-6)) / Math.LN10, y = r.y + r.h * clamp(-d / 36, 0, 1);
        mgraphics.line_to(px(r, i / n), y); mgraphics.line_to(px(r, (i + 1) / n), y);
    }
    mgraphics.line_to(r.x + r.w, r.y + r.h); mgraphics.close_path();
    rgba(col, 0.13); mgraphics.fill();
}

// ------------------------------------------------------------ mouse editing
function hit(x, y) {
    if (!lastR) return -1;
    for (var i = 0; i < st.pts.length; i++) {
        var dx = px(lastR, st.pts[i][0]) - x, dy = py(lastR, st.pts[i][1]) - y;
        if (dx * dx + dy * dy < 49) return i;
    }
    return -1;
}
function emit() {
    var o = ["points"]; st.pts.forEach(function (p) { o.push(+p[0].toFixed(4), +p[1].toFixed(4)); });
    outlet(0, o); writeTable();
    try { notifyclients(); } catch (e) { }
}
function onclick(x, y, but, cmd, shift, capslock, option) {
    if (option) { stats(); return; }
    gate.dirty = true;
    for (var k = 0; k < hits.length; k++) { var h = hits[k]; if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) { h.fn(shift ? -1 : 1); drag = -1; return; } }
    var i = hit(x, y);
    if (i >= 0 && shift && i > 0 && i < st.pts.length - 1) { st.pts.splice(i, 1); drag = -1; emit(); return; }
    if (i < 0 && lastR && st.pts.length < MAXPTS) {
        var nx = clamp((x - lastR.x) / lastR.w, 0, 1), ny = clamp((y - lastR.y) / lastR.h, 0, 1);
        st.pts.push([nx, ny]); st.pts.sort(function (a, b) { return a[0] - b[0]; });
        i = st.pts.findIndex(function (p) { return p[0] === nx && p[1] === ny; });
        emit();
    }
    drag = i;
}
function ondrag(x, y, but) {
    if (!but) { drag = -1; return; }
    if (drag < 0 || !lastR) return;
    var P = st.pts, lo = drag > 0 ? P[drag - 1][0] : 0, hi = drag < P.length - 1 ? P[drag + 1][0] : 1;
    var nx = drag === 0 ? 0 : clamp((x - lastR.x) / lastR.w, lo, hi);
    var ny = clamp((y - lastR.y) / lastR.h, 0, 1);
    P[drag] = [nx, ny];
    emit();
}
