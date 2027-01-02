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
