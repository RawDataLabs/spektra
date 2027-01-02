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
