/*
 * Spektra XenoPineal: the pedalboard (device strip at 169 px, and the top of the big window).
 * Nine pedals in chain order + the Trip expression pedal. Each pedal: LED (bypass), name, knobs,
 * a one-line label, a footswitch. Drag a pedal's name bar (Glyph skin: anywhere on its face) to reorder.
 * Messages: skin, calm, active, bigview, stats. Needs common.js (+ render-gate, kit, skin-theme).
 */
var E = PedalsEngine;
var HOVER = null;

function layout(W, H) {
    var big = H >= 200, top = big ? 28 : 4, pad = big ? 8 : 4, gap = big ? 8 : 4, tripW = big ? 104 : 60;
    var n = 9, pw = (W - pad * 2 - tripW - gap * n) / n, ph = H - top - pad;
    return { big: big, top: top, pad: pad, gap: gap, pw: pw, ph: ph, sc: Math.max(1, Math.min(1.5, ph / 161)), trip: { x: W - pad - tripW, y: top, w: tripW, h: ph } };
}
function pedalRect(Lo, i) { return { x: Lo.pad + i * (Lo.pw + Lo.gap), y: Lo.top, w: Lo.pw, h: Lo.ph }; }

function paint() { paintWrap(drawBoard); }
function drawBoard(W, H) {
    var P = VIEW.P, S = host.S(), Lo = layout(W, H), g = mgraphics, t = T();
    AUTO = host.autoTargets ? host.autoTargets() : {};
    VIEW.big = Lo.big ? 1 : VIEW.big; VIEW.sc = Lo.sc;
    bgPanel(W, H);
    if (Lo.big) {
        txt("SPEKTRA XENOPINEAL", 10, 18, 13, true, P.edge);
        var x = 10 + (font(13, true), tw("SPEKTRA XENOPINEAL")) + 10;
        if (VIEW.skin !== "classic") x += SpektraSkins.mark(g, P, x, 17, 9) + 8;
        txt(skinLabel(), x, 18, 11, false, P.ink, 0.85);
        font(11); x += tw(skinLabel()) + 18;
        var ai = host.autoInfo ? host.autoInfo() : "", info = (ai ? ai + "   ·   " : "") + "chain: " + S.chain.map(function (id, i) { return (i + 1) + " " + E.PBY[id].label; }).join(" › ");
        txt(fit(info, W - x - 20, 10), x, 18, 10, false, P.ink, 0.5);
    }
    // cables between pedals, with a pulse travelling down the chain while playing
    var cy = Lo.top + 9 * Lo.sc;
    for (var i = 0; i < 9; i++) {
        var r = pedalRect(Lo, i), x2 = i < 8 ? r.x + Lo.pw + Lo.gap : Lo.trip.x;
        rgba(P.ink, 0.25); g.set_line_width(2); g.move_to(r.x + Lo.pw - 2, cy); g.line_to(x2 + 2, cy); g.stroke(); g.set_line_width(1);
    }
    if (host.playing() && !VIEW.calm) {
        var u = (host.beat() % 4) / 4, px = Lo.pad + u * (Lo.trip.x - Lo.pad);
        rgba(P.accent, 0.9); g.arc(px, cy, 2.2 * Lo.sc, 0, Math.PI * 2); g.fill();
    }
    var dragIdx = VIEW.drag && VIEW.drag.kind === "move" ? VIEW.drag.from : -1;
    for (i = 0; i < 9; i++) if (i !== dragIdx) drawPedal(Lo, S, S.chain[i], i, pedalRect(Lo, i), 1);
    if (dragIdx >= 0) {
        var rd = pedalRect(Lo, dragIdx), dx = VIEW.drag.x - VIEW.drag.x0, to = dropIndex(Lo, VIEW.drag.x);
        var rt2 = pedalRect(Lo, to);
        rgba(P.accent, 0.8); g.set_line_width(2); g.move_to(to > dragIdx ? rt2.x + rt2.w + Lo.gap / 2 : rt2.x - Lo.gap / 2, Lo.top); g.line_to(to > dragIdx ? rt2.x + rt2.w + Lo.gap / 2 : rt2.x - Lo.gap / 2, Lo.top + Lo.ph); g.stroke(); g.set_line_width(1);
        drawPedal(Lo, S, S.chain[dragIdx], dragIdx, { x: rd.x + dx, y: rd.y - 3, w: rd.w, h: rd.h }, 0.85);
    }
    drawTrip(Lo, S);
    postFx(W, H);
    drawStatus(W, H, Lo);
    if (HOVER && HOVER.tip) tip(HOVER.mx, HOVER.my, HOVER.tip, W, H);
}
// the last action's result (Write clip, Write arrangement, Transform, Revert, Fill, Mutate) over the bottom of the board
// for a few seconds: what was written and where, or the error
function drawStatus(W, H, Lo) {
    var st = host.status ? host.status() : null, age = st ? Date.now() - st.t : 1e9, ms = typeof BANNER_MS === "number" ? BANNER_MS : 8000;
    if (!st || age > ms) return;
    var P = VIEW.P, fs = Lo.big ? 12 : 10, h = fs + 10, y = H - h - 4, x = 6, w = W - 12, a = age > ms - 600 ? (ms - age) / 600 : 1, col = st.err ? P.warn : P.accent;
    rgba(P.panelTip, 0.94 * a); rr(x, y, w, h, 4); mgraphics.fill();
    rgba(col, 0.95 * a); mgraphics.set_line_width(1.5); rr(x + 0.5, y + 0.5, w - 1, h - 1, 4); mgraphics.stroke(); mgraphics.set_line_width(1);
    rgba(col, a); mgraphics.rectangle(x + 1, y + 1, 4, h - 2); mgraphics.fill();
    txt(fit((st.err ? "⚠ " : "✓ ") + st.text, w - 20, fs, true), x + 12, y + h / 2 + fs * 0.36, fs, true, P.ink, a);
}
function dropIndex(Lo, x) { return Math.max(0, Math.min(8, Math.floor((x - Lo.pad + Lo.gap / 2) / (Lo.pw + Lo.gap)))); }

var AUTO = {};
function drawPedal(Lo, S, pid, idx, r, alpha) {
    var P = VIEW.P, g = mgraphics, D = E.PBY[pid], st = S.pedals[pid], col = P.ped[pid], sc = Lo.sc, on = st.on, big = Lo.big;
    var glyphSkin = VIEW.skin === "glyph";
    // body
    var ps = PS();
    if (ps) PedalSkins.body(P, r, pid, idx, on, alpha, env(), col);
    else {
        var gr = g.pattern_create_linear(0, r.y, 0, r.y + r.h);
        gr.add_color_stop_rgba(0, P.body[0], P.body[1], P.body[2], alpha); gr.add_color_stop_rgba(1, P.body2[0], P.body2[1], P.body2[2], alpha);
        g.set_source(gr);
        if (glyphSkin) { AlienKit.chamfer(g, r.x, r.y, r.w, r.h, 8 * sc); g.fill(); } else { rr(r.x, r.y, r.w, r.h, 4); g.fill(); }
        rgba(col, on ? 0.9 : 0.3); g.rectangle(r.x + (glyphSkin ? 8 * sc : 3), r.y, r.w - (glyphSkin ? 16 * sc : 6), 2.5 * sc); g.fill();
        frameDecor(r.x, r.y, r.w, r.h, 4);
    }
    if (glyphSkin) {                                     // the pedal as a glyph: big face behind the controls
        rgba(col, on ? 0.22 : 0.08); g.set_line_width(3 * sc);
        AlienKit.glyph(g, AlienKit.charGlyph(pid.charCodeAt(0) * 7 + pid.length), r.x + r.w * 0.28, r.y + r.h * 0.2, r.w * 0.44, r.h * 0.56); g.stroke(); g.set_line_width(1);
    }
    // header: LED, name, key number
    var hy = r.y + 9 * sc, fillPend = pid === "fill" && host.fillPending();
    led(r.x + 8 * sc, hy, 3 * sc, fillPend ? P.ghost : col, on || fillPend, fillPend, idx);
    hit(r.x + 2, r.y + 2, 13 * sc, 14 * sc, { kind: "led", pid: pid, tip: D.label + (on ? " on" : " bypassed") + " · click to " + (on ? "bypass" : "switch on") });
    if (ps) { var nm = fit(D.label, r.w - 30 * sc, 10 * sc, true); font(10 * sc, true); PedalSkins.plate(P, r.x + 13 * sc, hy - 5.5 * sc, tw(nm) + 5 * sc, 12 * sc); PedalSkins.label(P, nm, r.x + 15 * sc, hy + 3.5 * sc, 10 * sc, P.ink, on ? 1 : 0.6, env()); }
    else txt(fit(D.label, r.w - 30 * sc, 10 * sc, true), r.x + 15 * sc, hy + 3.5 * sc, 10 * sc, true, P.ink, on ? 1 : 0.55);
    txt(String(idx + 1), r.x + r.w - 5 * sc, hy + 3.5 * sc, 8 * sc, false, P.ink, 0.4, "r");
    if (glyphSkin) { rgba(P.alien, 0.6); g.set_line_width(0.8); AlienKit.alienText(g, D.label.toLowerCase(), r.x + r.w - 14 * sc - AlienKit.alienWidth(D.label, 5 * sc), hy + 3 * sc, 5 * sc); g.stroke(); g.set_line_width(1); }
    hit(r.x + 15 * sc, r.y, r.w - 15 * sc, 16 * sc, { kind: "move", pid: pid, idx: idx, tip: "drag to move " + D.label + " in the chain" });
    if (glyphSkin) hit(r.x, r.y + 16 * sc, r.w, r.h - 50 * sc, { kind: "move", pid: pid, idx: idx, tip: "drag the glyph to move " + D.label });
    // knobs
    var ks = D.knobs, n = ks.length, grid = Math.min(2, n), rows = Math.ceil(n / grid), kr = Math.min(r.w / grid * 0.27, (big ? 12 : 10.5) * sc);
    var rowH = kr * 2 + (big ? 20 : 11) * sc, ky0 = r.y + 20 * sc + kr;
    for (var k = 0; k < n; k++) {
        var kd = ks[k], col2 = k % grid, row = Math.floor(k / grid), cx = (k === n - 1 && n % grid === 1 && grid > 1) ? r.x + r.w / 2 : r.x + r.w * (col2 + 0.5) / grid, cy = ky0 + row * rowH;
        var v = E.raw(S, pid, kd.id), ve = E.eff(S, pid, kd.id), lo = kd.options ? 0 : kd.min, hi = kd.options ? kd.options.length - 1 : kd.max;
        var u = hi > lo ? (v - lo) / (hi - lo) : 0, ue = hi > lo ? (ve - lo) / (hi - lo) : 0;
        knob(cx, cy, kr, u, ue, col, on);
        if (AUTO[pid + "." + kd.id]) { rgba(P.ghost, 1); g.arc(cx + kr * 0.95, cy - kr * 0.95, Math.max(2.2, 2.6 * sc), 0, Math.PI * 2); g.fill(); txt("A", cx + kr * 0.95, cy - kr * 0.95 + 2.5 * sc, 6 * sc, true, P.panelTip, 1, "c"); }
        var kl = fit(kd.label, r.w / grid - 2, 7.5 * sc), kv = big ? fit(E.fmtKnob(pid, kd.id, v), r.w / grid - 2, 8 * sc) : "";
        if (ps) { font(7.5 * sc); var kw = Math.max(tw(kl), (font(8 * sc), tw(kv))); PedalSkins.plate(P, cx - kw / 2 - 2, cy + kr + 1.5 * sc, kw + 4, (big ? 19 : 9) * sc); }
        txt(kl, cx, cy + kr + 8 * sc, 7.5 * sc, false, P.ink, ps ? 0.9 : 0.7, "c");
        if (big && ps && P.pedalSkin === "tek") { font(8 * sc, true); var vw = tw(kv) + 6; rgba([0.05, 0.03, 0.02, 1]); g.rectangle(cx - vw / 2, cy + kr + 10.5 * sc, vw, 9 * sc); g.fill(); txt(kv, cx, cy + kr + 17 * sc, 8 * sc, true, [1, 0.6, 0.12, 1], on ? 1 : 0.5, "c"); }
        else if (big) txt(kv, cx, cy + kr + 17 * sc, 8 * sc, false, ps ? P.ink : col, on ? 1 : 0.5, "c");
        var tipS = kd.label + " " + E.fmtKnob(pid, kd.id, v) + (Math.abs(ve - v) > 0.004 ? " → " + E.fmtKnob(pid, kd.id, ve) + " with Trip" : "");
        hit(cx - r.w / grid / 2, cy - kr - 3, r.w / grid, kr * 2 + 12 * sc, { kind: "knob", pid: pid, kid: kd.id, lo: lo, hi: hi, opt: !!kd.options || kd.int, tip: tipS });
    }
    var y = ky0 + (rows - 1) * rowH + kr + (big ? 24 : 13) * sc;
    // pedal-specific pads
    var ph = 12 * sc, fs = 7.5 * sc;
    if (pid === "seed") { button(r.x + 5, y, r.w - 10, ph, "Load " + (S.pedals.seed.k.focus ? E.LANE_LABEL[E.LANES[S.pedals.seed.k.focus - 1]] : "all"), false, col, fs); hit(r.x + 5, y, r.w - 10, ph, { kind: "load", tip: "load the genre into the lane(s), tempo and key" }); }
    if (pid === "mutate") {
        var M = S.pedals.mutate, bw = (r.w - 10 - 4) / 5;
        ["r", "p", "a"].forEach(function (lk, j) { var lab = lk.toUpperCase(); button(r.x + 5 + j * (bw + 1), y, bw, ph, lab, M.locks[lk], col, fs); hit(r.x + 5 + j * (bw + 1), y, bw, ph, { kind: "lock", lk: lk, tip: ["Rhythm", "Pitch", "Accent"][j] + " lock " + (M.locks[lk] ? "on" : "off") }); });
        button(r.x + 5 + 3 * (bw + 1) + 2, y, bw, ph, "M", false, col, fs); hit(r.x + 5 + 3 * (bw + 1) + 2, y, bw, ph, { kind: "mutate", tip: "new mutation (M)" });
        button(r.x + 5 + 4 * (bw + 1) + 2, y, bw, ph, "⤓", false, col, fs); hit(r.x + 5 + 4 * (bw + 1) + 2, y, bw, ph, { kind: "keep", tip: "keep: write the mutation into the lanes" });
    }
    if (pid === "fill") { button(r.x + 5, y, r.w - 10, ph, fillPend ? "Fill armed" : "Tap fill · F", fillPend, P.ghost, fs); hit(r.x + 5, y, r.w - 10, ph, { kind: "fill", tip: "fill on the next bar end (F)" }); }
    if (pid === "arc" && on) {                           // mini energy curve + where we are
        var N = E.arcBars(S), aw = r.w - 10, ah = ph, ax = r.x + 5;
        rgba(P.ctl); g.rectangle(ax, y, aw, ah); g.fill();
        rgba(col, 0.9); for (var b = 0; b <= 32; b++) { var e = E.energy(S, b / 32 * (N - 1)), px = ax + aw * b / 32, py = y + ah - e * ah; if (!b) g.move_to(px, py); else g.line_to(px, py); } g.stroke();
        var cb = Math.floor(host.beat() / 4) % N; rgba(P.ink, 0.8); g.rectangle(ax + aw * cb / Math.max(1, N - 1) - 0.5, y, 1.5, ah); g.fill();
        hit(ax, y, aw, ah, { kind: "none", tip: "bar " + (cb + 1) + " of " + N + " · energy " + Math.round(E.energy(S, cb) * 100) + "%" });
    }
    if (pid === "scale") txt(E.NOTE[S.root % 12] + " " + E.MODES[S.pedals.scale.k.mode].label, r.x + r.w / 2, y + ph * 0.8, fs, false, P.ink, on ? 0.8 : 0.4, "c");
    if (pid === "phase" && on) { var PR = [[3, 4], [5, 4], [7, 8], [15, 16]][S.pedals.phase.k.ratio]; txt(Math.round(16 * PR[0] / PR[1]) + " against 16", r.x + r.w / 2, y + ph * 0.8, fs, false, P.ink, 0.8, "c"); }
    if (pid === "chance" || pid === "roll" || (pid === "phase" && !on) || (pid === "arc" && !on)) txt(pid === "chance" ? "seed " + E.hex(S.seed) : "", r.x + r.w / 2, y + ph * 0.8, fs, false, P.ink, 0.5, "c");
    // one-line label
    var wy = r.y + r.h - 29 * sc, wt = fit(D.what, r.w - 6, 7 * sc);
    if (ps) { font(7 * sc); PedalSkins.plate(P, r.x + r.w / 2 - tw(wt) / 2 - 2, wy - 6.5 * sc, tw(wt) + 4, 8.5 * sc); }
    txt(wt, r.x + r.w / 2, wy, 7 * sc, false, P.ink, ps ? 0.85 : 0.5, "c");
    // footswitch
    var fx = r.x + r.w / 2, fy = r.y + r.h - 13 * sc, fr = 8 * sc, pressed = VIEW.press === pid;
    if (ps) { PedalSkins.foot(P, fx, fy, fr, pid === "fill" ? P.ghost : col, on, pressed, env()); hit(fx - fr - 6, fy - fr - 4, fr * 2 + 12, fr * 2 + 8, { kind: "foot", pid: pid, tip: pid === "fill" ? "footswitch: fill on the next bar end · key " + (idx + 1) + " or F" : "footswitch: " + (on ? "bypass " : "switch on ") + D.label + " · key " + (idx + 1) }); return; }
    var fg = g.pattern_create_radial(fx - fr * 0.3, fy - fr * 0.3, 1, fx, fy, fr);
    var m1 = P.dark ? [0.75, 0.77, 0.8] : [0.98, 0.98, 1], m2 = P.dark ? [0.25, 0.26, 0.29] : [0.62, 0.64, 0.7];
    fg.add_color_stop_rgba(0, m1[0], m1[1], m1[2], alpha); fg.add_color_stop_rgba(1, m2[0], m2[1], m2[2], alpha);
    rgba(P.ctlb, 1); g.arc(fx, fy, fr + 2 * sc, 0, Math.PI * 2); g.fill();
    g.set_source(fg); g.arc(fx, fy, fr * (pressed ? 0.88 : 1), 0, Math.PI * 2); g.fill();
    rgba(pid === "fill" ? P.ghost : col, on ? 0.9 : 0.35); g.set_line_width(1.2); g.arc(fx, fy, fr + 2 * sc, 0, Math.PI * 2); g.stroke(); g.set_line_width(1);
    hit(fx - fr - 6, fy - fr - 4, fr * 2 + 12, fr * 2 + 8, { kind: "foot", pid: pid, tip: pid === "fill" ? "footswitch: fill on the next bar end · key " + (idx + 1) + " or F" : "footswitch: " + (on ? "bypass " : "switch on ") + D.label + " · key " + (idx + 1) });
}

function drawTrip(Lo, S) {
    var P = VIEW.P, g = mgraphics, r = Lo.trip, sc = Lo.sc, v = S.trip;
    if (PS()) {
        PedalSkins.trip(P, r, v, env());
        font(10 * sc, true); PedalSkins.plate(P, r.x + r.w / 2 - 24 * sc, r.y + 3 * sc, 48 * sc, 26 * sc);
        PedalSkins.label(P, "Trip", r.x + r.w / 2 - (font(10 * sc, true), tw(P.pedalSkin === "tek" || P.pedalSkin === "rave" ? "TRIP" : "Trip")) / 2, r.y + 13 * sc, 10 * sc, P.ghost, 1, env());
        txt(Math.round(v * 100) + "%", r.x + r.w / 2, r.y + 25 * sc, 9 * sc, true, P.ink, 0.95, "c");
        if (AUTO.trip) { rgba(P.ghost, 1); g.arc(r.x + r.w - 10 * sc, r.y + 10 * sc, 4 * sc, 0, Math.PI * 2); g.fill(); txt("A", r.x + r.w - 10 * sc, r.y + 12.5 * sc, 6 * sc, true, P.panelTip, 1, "c"); }
        font(7 * sc); PedalSkins.plate(P, r.x + r.w / 2 - tw("sweeps all") / 2 - 2, r.y + r.h - 20.5 * sc, tw("sweeps all") + 4, 8.5 * sc);
        txt("sweeps all", r.x + r.w / 2, r.y + r.h - 14 * sc, 7 * sc, false, P.ink, 0.85, "c");
        hit(r.x, r.y, r.w, r.h, { kind: "trip", tip: "Trip " + Math.round(v * 100) + "% · drag up/down · double-click = 0" });
        return;
    }
    var gr = g.pattern_create_linear(0, r.y, 0, r.y + r.h);
    gr.add_color_stop_rgba(0, P.body[0], P.body[1], P.body[2], 1); gr.add_color_stop_rgba(1, P.body2[0], P.body2[1], P.body2[2], 1);
    g.set_source(gr); rr(r.x, r.y, r.w, r.h, 4); g.fill(); frameDecor(r.x, r.y, r.w, r.h, 4);
    txt("Trip", r.x + r.w / 2, r.y + 13 * sc, 10 * sc, true, P.ghost, 1, "c");
    if (AUTO.trip) { rgba(P.ghost, 1); g.arc(r.x + r.w - 10 * sc, r.y + 10 * sc, 4 * sc, 0, Math.PI * 2); g.fill(); txt("A", r.x + r.w - 10 * sc, r.y + 12.5 * sc, 6 * sc, true, P.panelTip, 1, "c"); }
    txt(Math.round(v * 100) + "%", r.x + r.w / 2, r.y + 25 * sc, 9 * sc, false, P.ink, 0.8, "c");
    // expression pedal: rocker plate tilting with the value, over its base
    var bx = r.x + r.w * 0.18, bw = r.w * 0.64, by = r.y + 32 * sc, bh = r.h - 60 * sc, tilt = (0.5 - v) * bh * 0.22;
    rgba(P.ctl); rr(bx - 2, by, bw + 4, bh, 3); g.fill();
    var pg = g.pattern_create_linear(0, by, 0, by + bh);
    pg.add_color_stop_rgba(0, P.ghost[0], P.ghost[1], P.ghost[2], 0.25 + 0.6 * v); pg.add_color_stop_rgba(1, P.ghost[0], P.ghost[1], P.ghost[2], 0.08);
    g.set_source(pg);
    g.move_to(bx, by + 6 + tilt); g.line_to(bx + bw, by + 6 + tilt); g.line_to(bx + bw + 2, by + bh - 4); g.line_to(bx - 2, by + bh - 4); g.close_path(); g.fill();
    rgba(P.ink, 0.35); for (var k = 1; k < 7; k++) { var yy = by + 6 + tilt + (bh - 10 - tilt) * k / 7; g.move_to(bx + 4, yy); g.line_to(bx + bw - 4, yy); } g.stroke();
    rgba(P.ghost, 1); g.set_line_width(2); g.move_to(bx, by + 6 + tilt); g.line_to(bx + bw, by + 6 + tilt); g.stroke(); g.set_line_width(1);
    // fill level on the side
    rgba(P.ghost, 0.9); g.rectangle(r.x + r.w - 6 * sc, by + bh * (1 - v), 2.5 * sc, bh * v); g.fill();
    txt("sweeps all", r.x + r.w / 2, r.y + r.h - 14 * sc, 7 * sc, false, P.ink, 0.5, "c");
    hit(r.x, r.y, r.w, r.h, { kind: "trip", tip: "Trip " + Math.round(v * 100) + "% · drag up/down · double-click = 0" });
}

// ------------------------------------------------ mouse
function onidle(x, y) {
    var o = find(x, y), s = o && o.tip ? o.tip : "";
    HOVER = o ? { tip: s, mx: x, my: y } : null;
    if (s !== VIEW.lastHover) { VIEW.lastHover = s; VIEW.dirty = true; }
}
function onidleout() { HOVER = null; VIEW.lastHover = ""; VIEW.dirty = true; }
function onclick(x, y, but, cmd, shift, caps, opt, ctrl) {
    var o = find(x, y), S = host.S();
    VIEW.drag = null;
    if (!o) return;
    if (o.kind === "knob") { host.begin(); VIEW.drag = { kind: "knob", o: o, y0: y, v0: E.raw(S, o.pid, o.kid), fine: shift }; }
    else if (o.kind === "trip") { VIEW.drag = { kind: "trip", y0: y, v0: S.trip }; }
    else if (o.kind === "move") { VIEW.drag = { kind: "move", from: o.idx, x0: x, x: x, moved: false }; }
    else if (o.kind === "led") host.toggle(o.pid, true);
    else if (o.kind === "foot") { VIEW.press = o.pid; host.toggle(o.pid); }
    else if (o.kind === "fill") host.fill();
    else if (o.kind === "lock") host.lock(o.lk);
    else if (o.kind === "mutate") host.mutate();
    else if (o.kind === "keep") host.keep();
    else if (o.kind === "load") host.loadSeed();
    VIEW.dirty = true;
}
function ondrag(x, y, but, cmd, shift) {
    var d = VIEW.drag, S = host.S();
    if (!but) {
        if (d && d.kind === "move" && d.moved) { var Lo = layout(mgraphics.size[0], mgraphics.size[1]), to = dropIndex(Lo, x); if (to !== d.from) host.reorder(d.from, to); }
        VIEW.drag = null; VIEW.press = null; VIEW.dirty = true; return;
    }
    if (!d) return;
    if (d.kind === "knob") {
        var o = d.o, span = o.hi - o.lo, px = shift ? 600 : (o.opt ? 90 : 150), v = d.v0 + (d.y0 - y) / px * span;
        if (o.opt) v = Math.round(v);
        host.knob(o.pid, o.kid, Math.max(o.lo, Math.min(o.hi, v)));
        var kd = E.knobDef(o.pid, o.kid);
        HOVER = { tip: kd.label + " " + E.fmtKnob(o.pid, o.kid, E.raw(S, o.pid, o.kid)), mx: x, my: y };
    } else if (d.kind === "trip") {
        host.trip(Math.max(0, Math.min(1, d.v0 + (d.y0 - y) / 120)));
        HOVER = { tip: "Trip " + Math.round(S.trip * 100) + "%", mx: x, my: y };
    } else if (d.kind === "move") { d.x = x; if (Math.abs(x - d.x0) > 4) d.moved = true; }
    VIEW.dirty = true;
}
function ondblclick(x, y) {
    var o = find(x, y);
    if (!o) return;
    if (o.kind === "knob") { host.begin(); host.knob(o.pid, o.kid, E.knobDef(o.pid, o.kid).def); }
    if (o.kind === "trip") host.trip(0);
    VIEW.dirty = true;
}
