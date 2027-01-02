/*
 * Spektra Groups: Group view (v8ui + mgraphics). No fixed roles.
 *
 * Big layout (floating window):
 *   header      LEAD ‹name›  COMPARE ‹name›  BAND Sub|Low|Full  ⇄   (click to change)
 *   left        Groove Lens (lead + compare overlaid, every other member as a lane)
 *               Clash (lead vs compare spectra, both-sounding overlap, EQ suggestion)
 *               Waveforms: WAVE (pair + sum on one scale), PHASE (fitted sines), PITCH; enlarge (1.3.0)
 *   right       What to fix / Pair card · Correlation matrix (click a cell to pick a pair) · Mono < 120 Hz
 *   bottom      Sections (last 32 bars per member)
 *   VIEWS (1.3.0) switches cards on/off (layoutCards); saved as the 4th value of the stored selection.
 * Compact layout (device strip): this track vs the group's lead (or vs compare when
 * this track is the lead), plus verdict chips.
 *
 * Data: groupSource() -> { members:[{id,name,color,pub}], group, key, self, sel:{lead,compare,band}, setSel(sel) }
 * (device: SpektraStore + Dict/Buffer; mockup: injected). Pair selection is by track name.
 * Parameter (blob): getvalueof/setvalueof store the selection and the hidden cards with the Set.
 */
autowatch = 0;
var gself = this;
inlets = 1;
outlets = 1;
mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

var FONT = "Ableton Sans Medium", FONT_BOLD = "Ableton Sans Bold";
var KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
var BANDS = ["sub", "low", "full"], BAND_SHORT = { sub: "Sub", low: "Low", full: "Full" };
var A = null, aTime = 0, aKey = "", pal = null, palTime = 0, src = null, hits = [], selLocal = null, dirty = true;

var big = 0;
function bigview(v) { big = +v ? 1 : 0; if (gate) gate.roleKnown = true; }
// floating window: follow the window size, coalesced during a drag (WindowFit, render-gate.js)
var wfit = new WindowFit(300, 200);
function fitToWindow() { return wfit.step(gself, Date.now()); }
// Redraws go through a RenderGate (render-gate.js): only while this view is active (strip: View
// switch; window: open), painted by Max, and showing something new. The state it shows is
// refreshed here every 250 ms (not in paint) and compared with what was last drawn.
var gate = new RenderGate("group"), shownSig = "", lastCheck = 0, refreshedT = 0, aSerial = 0, winTrusted = true;
var task = new Task(function () {
    var now = Date.now();
    if (big && fitToWindow()) gate.dirty = true;
    checkTheme(now);
    var shown = winShown();
    if (big && wfit.shown(shown, now)) { gate.dirty = true; refreshedT = 0; lastCheck = 0; if (typeof glue !== "undefined") glue.cache = null; }
    if (!gate.active || shown === false) return;
    var changed = false;
    if (gate.painting(now) && now - lastCheck >= 250) {
        lastCheck = now;
        try { refresh(now); } catch (e) { }
        var sig = viewSig();
        if (sig !== shownSig) { shownSig = sig; changed = true; }
    }
    gate.tick(now, shown, changed);
}, this);
task.interval = 33;
task.repeat();
function notifydeleted() { task.cancel(); }
function bang() { wake(); }
function wake() { gate.dirty = true; gate.tick(Date.now(), winShown(), true); }
function winShown() {
    if (!big || !winTrusted) return undefined;
    try { var w = gself.patcher.wind; return w ? !!w.visible : undefined; } catch (e) { return undefined; }
}
function active(v) {
    var away = gate.setActive(v, Date.now());
    if (gate.active) { if (typeof glue !== "undefined") glue.cache = null; refreshedT = 0; lastCheck = 0; }
    return away;
}
function stats() {
    gate.report(Date.now(), "Spektra Groups" + (typeof glue !== "undefined" && glue.selfName ? " (" + glue.selfName + ")" : "") + (big ? " Group window" : " strip Grp"),
        big ? "window " + (winShown() === false ? "closed" : "open") + ", " + wfit.writes + " resize writes" : null);
    wfit.writes = 0;
}
// what the view shows, as a string: a change means a redraw
function viewSig() {
    var r = (src && src.roster) || [], parts = [aSerial, src ? src.group : "-", waitingCount(), staleCount(), allStopped() ? 1 : 0, view.waves, view.clash, view.pair,
        view.enlarge ? 1 : 0, hiddenCards().join("."), viewsOpen ? 1 : 0, issueSig(),
        fixSnap ? Math.floor((Date.now() - fixSnap.t) / 1000) : -1];
    for (var i = 0; i < r.length; i++) parts.push(r[i].id + ":" + r[i].state + ":" + (r[i].beats > 0 ? 1 : 0) + ":" + (r[i].stale ? 1 : 0));
    return parts.join("|");
}
function checkTheme(now) {
    if (now - palTime < 500) return;
    palTime = now;
    var bg = readColor("live_lcd_bg");
    if (bg && (!pal || !sameColor(bg, pal.bg))) { pal = computePalette(bg); gate.dirty = true; }
}

// ------------------------------------------------------------ parameter (blob) persistence
// [lead, compare, band, cards]; cards = "hide:clash.mono" or "hide:none" (1.3.0). A Set saved before
// 1.3.0 has three values and loads with every card on; a card added later is on unless listed.
function getvalueof() { var s = selLocal || {}, h = hiddenCards(); return [s.lead || "-", s.compare || "-", s.band || "sub", "hide:" + (h.length ? h.join(".") : "none")]; }
function setvalueof() {
    var a = Array.prototype.slice.call(arguments);
    selLocal = { lead: a[0] === "-" ? null : String(a[0]), compare: a[1] === "-" ? null : String(a[1]), band: BANDS.indexOf(String(a[2])) >= 0 ? String(a[2]) : "sub" };
    cardsOn = a.length > 3 ? parseCards(a[3]) : allCards();
    if (!cardsOn.waves) view.enlarge = 0;
    dirty = true;
}

// ------------------------------------------------------------ cards (1.3.0): which cards the Group window shows
// col: L left, R right, B bottom row. w: share of its column's height. min: below this height (px)
// the card can't be read and is folded to its title bar (COLLAPSE_ORDER says which folds first).
var CARDS = [
    { id: "groove", name: "Groove Lens", col: "L", w: 0.40, min: 90 },
    { id: "clash", name: "Clash", col: "L", w: 0.26, min: 80 },
    { id: "waves", name: "Waveforms", col: "L", w: 0.34, min: 110 },
    { id: "fix", name: "What to fix / Pair", col: "R", w: 0.48, min: 130 },
    { id: "matrix", name: "Correlation matrix", col: "R", w: 0.30, min: 80 },
    { id: "mono", name: "Mono below 120 Hz", col: "R", w: 0.22, min: 54 },
    { id: "sections", name: "Sections", col: "B", w: 1, min: 64 }];
var COLLAPSE_ORDER = ["sections", "mono", "clash", "matrix", "groove", "waves", "fix"];
var PRESETS = [["Kick + bass", ["groove", "waves", "fix"]], ["Mix check", ["clash", "matrix", "mono", "sections"]]];
function allCards() { var o = {}; CARDS.forEach(function (c) { o[c.id] = 1; }); return o; }
function cardById(id) { for (var i = 0; i < CARDS.length; i++) if (CARDS[i].id === id) return CARDS[i]; return null; }
var cardsOn = allCards(), viewsOpen = false;
function hiddenCards() { return CARDS.filter(function (c) { return !cardsOn[c.id]; }).map(function (c) { return c.id; }); }
function cardsCount(on) { var n = 0; CARDS.forEach(function (c) { if (on[c.id]) n++; }); return n; }
function parseCards(v) {
    var s = String(v), o = allCards();
    if (s.indexOf("hide:") !== 0) return o;
    s.slice(5).split(".").forEach(function (id) { if (o[id] !== undefined) o[id] = 0; });
    return cardsCount(o) ? o : allCards();
}
// the last card can't be switched off: returns false and changes nothing
function setCards(on) {
    if (!cardsCount(on)) return false;
    var o = {}; CARDS.forEach(function (c) { o[c.id] = on[c.id] ? 1 : 0; });
    cardsOn = o;
    if (!cardsOn.waves) view.enlarge = 0;
    wake();
    try { notifyclients(); } catch (e) { }
    return true;
}
function toggleCard(id) { var o = {}; CARDS.forEach(function (c) { o[c.id] = cardsOn[c.id]; }); o[id] = o[id] ? 0 : 1; return setCards(o); }
// message: "cards all" or "cards groove waves fix"
function cards() {
    var a = Array.prototype.slice.call(arguments), o = {};
    if (!a.length || a[0] === "all") return setCards(allCards());
    a.forEach(function (id) { o[String(id)] = 1; });
    return setCards(o);
}
function views(v) { viewsOpen = v === undefined ? !viewsOpen : !!+v; wake(); }   // message: views 0/1
function choose(sel) {
    selLocal = sel; selSeen = sel; dirty = true; aTime = 0; refreshedT = 0; lastCheck = 0; wake();
    if (src && src.setSel) src.setSel(sel);
    try { notifyclients(); } catch (e) { }
}

// ------------------------------------------------------------ palette
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }
var FALLBACK = [[1.0, 0.45, 0.33], [0.33, 0.66, 1.0], [1.0, 0.84, 0.32], [0.72, 0.52, 1.0], [0.40, 0.88, 0.63], [1.0, 0.55, 0.8], [0.5, 0.9, 0.95], [0.9, 0.9, 0.5]];
// a failed colour read keeps the last good palette (checkTheme); the first one falls back to dark
function computePalette(bg) { return SpektraSkins.palette("group", skinId, bg, pal); }
// Skin: colours, card frames, header mark and a post layer only; layout and readings are
// the same on every skin. The Group window follows its Spektra's skin ("skin <0-5 | id>"). No animation.
var skinId = "classic";
function skin(v) {
    var id = typeof SpektraSkins !== "undefined" ? SpektraSkins.index(v) : "classic";
    if (id === skinId) return;
    skinId = id; pal = computePalette(pal ? pal.bg : null); wake();
}
function skinFrame(x, y, w, h) { if (pal.decor) SpektraSkins.frame(mgraphics, pal, x, y, w, h, 8); }   // src/shared/skin-theme.js
// member colour: Live track colour if known, legible on the theme
function colorOf(m, i) {
    var c = m && m.color && m.color.length >= 3 ? [m.color[0], m.color[1], m.color[2], 1] : FALLBACK[(((i | 0) % FALLBACK.length) + FALLBACK.length) % FALLBACK.length].concat([1]);
    var l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    if (pal.dark && l < 0.35) c = mix(c, [1, 1, 1, 1], 0.35);
    if (!pal.dark && l > 0.6) c = mix(c, [0, 0, 0, 1], 0.35);
    if (pal.trackMin) c = SpektraSkins.fix(c, pal.ref, pal.dark, pal.trackMin);     // alien skins only
    return c;
}

// ------------------------------------------------------------ helpers
function rgba(c, a) { mgraphics.set_source_rgba(c[0], c[1], c[2], a === undefined ? c[3] : a); }
function text(s, x, y) { mgraphics.move_to(x, y); mgraphics.show_text(s); }
function textW(s) { return mgraphics.text_measure(s)[0]; }
function font(bold, size) { mgraphics.select_font_face(bold ? FONT_BOLD : FONT); mgraphics.set_font_size(size); }
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function hline(x0, x1, y) { mgraphics.move_to(x0, y); mgraphics.line_to(x1, y); mgraphics.stroke(); }
function vline(x, y0, y1) { mgraphics.move_to(x, y0); mgraphics.line_to(x, y1); mgraphics.stroke(); }
function fmtDb(d) { return d === null || d === undefined ? "\u2014" : (d >= 0 ? "+" : "\u2212") + Math.abs(d).toFixed(1) + " dB"; }
function fmtC(c) { return (c >= 0 ? "+" : "\u2212") + Math.abs(Math.round(c)) + "c"; }
function vlabel(v) { return v === "ok" ? "OK" : (v === "warn" ? "CHECK" : (v === "na" ? "N/A" : (v === "part" ? "PARTIAL" : "FIX"))); }
// phase advice withheld (notes apart or changing, no settled note, too little shared energy...): neutral
function phaseV(ph) { return ph.withheld ? "na" : ph.verdict; }
// 1.4.0: over 60\u00b0 but passed because the lead's tail is quiet at the handover: say so, never "in phase" or "within target"
function phaseQuiet(ph) { return !!ph && !!ph.quiet && !ph.withheld && ph.deg !== null && ph.deg !== undefined && Math.abs(ph.deg) > 60; }
function quietText(lead) { return "phase doesn't matter now: " + (lead || (A ? nameOf(A.lead) : null) || "the lead") + "'s tail is quiet there"; }
// wave r: advice and a verdict colour only for layers of one sound (the core's LAYER_R rule); neutral otherwise
function isLayer(W) { return !!W && (W.layer !== undefined ? W.layer : Math.abs(W.r) >= 0.5); }
function waveV(W) { return isLayer(W) ? W.verdict : "na"; }
// tuning: the verdict only when What to fix judged it (same rule everywhere); otherwise neutral
function tuneJudged() { var c = A && A.coverage ? A.coverage.checks.filter(function (x) { return x.kind === "tuning"; })[0] : null; return !c || c.judged; }
function tuneV(P) { return P && P.tuning ? (tuneJudged() ? P.tuning.verdict : "na") : null; }
function clip(s, w) { if (textW(s) <= w) return s; while (s.length > 1 && textW(s + "\u2026") > w) s = s.slice(0, -1); return s + "\u2026"; }
// word-wrap to at most maxLines lines of width w (the last one clipped)
function wrapLines(s, w, maxLines) {
    var words = String(s).split(" "), lines = [], cur = "";
    for (var i = 0; i < words.length; i++) {
        var t = cur ? cur + " " + words[i] : words[i];
        if (!cur || textW(t) <= w) cur = t;
        else { lines.push(cur); cur = words[i]; if (lines.length === maxLines - 1) { cur = words.slice(i).join(" "); break; } }
    }
    if (cur) lines.push(lines.length === maxLines - 1 ? clip(cur, w) : cur);
    return lines;
}
function textLines(s, x, y, w, maxLines, lh) { var ls = wrapLines(s, w, maxLines); for (var i = 0; i < ls.length; i++) text(ls[i], x, y + i * lh); return ls.length; }
// first candidate that fits, else the last one clipped
function fitFirst(cands, w) { for (var i = 0; i < cands.length; i++) if (textW(cands[i]) <= w) return cands[i]; return clip(cands[cands.length - 1], w); }
// Latency before Spektra on a member: a chip with the devices on hover; returns its width (0: none)
function latencyChip(x, y, R, size, alignRight, form) {
    var L = R && R.latency;
    if (!L || !(L.beforeMs > 0)) return 0;
    var ms = msOf(L.beforeMs), s = form === "mark" ? "!" : (form === "short" ? "+" + ms : "+" + ms + " latency"), w = chip(x, y, s, "caution", size, alignRight);
    latencyLog.push(R.name + ":" + ms);
    tip(alignRight ? x - w : x, y, w, size + 6, "Latency before Spektra on " + R.name + ": " + ms + ". Its timing readings here can be off by up to this much." +
        L.devices.slice(0, 8).map(function (d) { return "\n" + d[0] + " " + msOf(d[1]) + (d[2] ? "" : " (off)"); }).join("") +
        "\nMove " + (L.devices.length > 1 ? "these devices" : "this device") + " after Spektra." + (L.afterMs > 0 ? "\nLatency after Spektra " + msOf(L.afterMs) + ": no effect here." : ""));
    return w;
}
// The note on a compared pair in at most maxLines lines: in full, else only which track and how much.
function latencyText(T, w, maxLines) { return wrapLines(T.note, w, 9).length <= maxLines ? T.note : T.short + "."; }
var latencyLog = [];
function msOf(v) { return (v < 0.1 ? v.toFixed(2) : v.toFixed(1)) + " ms"; }
// Card tabs (not stored with the Set): Waveforms WAVE | PITCH, Clash SPECTRA | TIME-FREQ.
var view = { waves: "wave", clash: "spectra", pair: "fix", enlarge: 0 };
function tab(key, v) { if (view[key] !== undefined) { view[key] = key === "enlarge" ? (+v ? 1 : 0) : String(v); wake(); } }   // message: tab waves pitch
function tabs(r0, key, list, rightPad) {
    font(true, 8.5);
    var x = r0.x + r0.w - rightPad, i;
    for (i = list.length - 1; i >= 0; i--) {
        var lb = list[i][1], w = textW(lb), on = view[key] === list[i][0];
        x -= w + 10;
        rgba(on ? pal.accent : pal.label, on ? 1 : 0.85); text(lb, x + 5, r0.y + 15);
        if (on) { mgraphics.rectangle(x + 5, r0.y + 18, w, 1.5); mgraphics.fill(); }
        (function (v) { hit(x, r0.y + 2, w + 10, 18, function () { view[key] = v; }); })(list[i][0]);
        if (i) { rgba(pal.grid); vline(Math.round(x) + 0.5, r0.y + 6, r0.y + 17); }
    }
}
function hit(x, y, w, h, fn) { hits.push({ x: x, y: y, w: w, h: h, fn: fn }); }
// hover tips: one line of explanation for a label (drawn last, above everything)
var tips = [], hoverAt = null;
var TIP = {
    env: "envelope r: do two tracks' loudness over the beat move together? \u22121 take turns, +1 together",
    wave: "wave r: cross-correlation of the two tracks' averaged waveforms, at the best lag (layers, polarity, delay)",
    mono: "S/M: side vs mid energy below 120 Hz; under \u221220 dB counts as mono",
    stereo: "stereo corr (the meter on each Spektra): L vs R waveform correlation, \u22121 to +1",
    pitch: "Pitch is the settled tail of each track's pitch curve (Waveforms card \u203a PITCH): the last stretch of at least 2 cycles within \u00b18 c. A kick that never settles reads \"still falling\".",
    attack: "Attack: 10 % to 90 % of the rise into the track's loudest hit (0.4 ms steps). Click: 2\u20138 kHz energy in the first 10 ms of that hit vs the whole band there; under \u221240 dB = none.",
    fullRange: "The Groups' spectra come from a beat-long averaged waveform of 4096 points, so they stop just under its Nyquist frequency (about 4.9 kHz at 145 BPM). The click (2\u20138 kHz) is measured from the full-rate audio: Pair card \u203a Attack / click.",
    tf: "Constant-Q time\u2013frequency picture of each track's averaged Low-band beat (4 cycles per band, so a low note is smeared over ~90 ms and ~4 semitones). Lines: the measured pitch curves."
};
function tip(x, y, w, h, s) { if (s) tips.push({ x: x, y: y, w: w, h: h, s: s }); }
// Mouse movement only marks the view dirty; the Task's next tick (<= 33 ms) requests the redraw (1.3.0:
// 1.1.2 to 1.2.3 asked Max for a redraw on every mouse event)
function onidle(x, y) { if (!hoverAt || hoverAt.x !== x || hoverAt.y !== y) { var had = tipAt(hoverAt), now = tipAt({ x: x, y: y }); hoverAt = { x: x, y: y }; if (had || now) gate.dirty = true; } }
function onidleout() { if (hoverAt) { var had = tipAt(hoverAt); hoverAt = null; if (had) gate.dirty = true; } }
function tipAt(p) { if (!p) return null; for (var i = tips.length - 1; i >= 0; i--) { var t = tips[i]; if (p.x >= t.x && p.x <= t.x + t.w && p.y >= t.y && p.y <= t.y + t.h) return t; } return null; }
function drawTip(W, H) {
    if (!hoverAt) return;
    for (var i = tips.length - 1; i >= 0; i--) {
        var t = tips[i];
        if (hoverAt.x < t.x || hoverAt.x > t.x + t.w || hoverAt.y < t.y || hoverAt.y > t.y + t.h) continue;
        font(false, 10); var lines = [], w = 0, j, maxW = Math.min(420, W - 30);
        String(t.s).split("\n").forEach(function (para) {               // word-wrap to maxW
            var line = "";
            para.split(" ").forEach(function (word) { var tr = line ? line + " " + word : word; if (line && textW(tr) > maxW) { lines.push(line); line = word; } else line = tr; });
            lines.push(line);
        });
        for (j = 0; j < lines.length; j++) w = Math.max(w, textW(lines[j]));
        w = Math.min(w + 14, W - 8); var h = lines.length * 14 + 8;
        var x = clamp(hoverAt.x + 12, 4, W - w - 4), y = clamp(hoverAt.y + 14, 4, H - h - 4);
        rgba(pal.bgBot, 0.96); mgraphics.rectangle_rounded(x, y, w, h, 6, 6); mgraphics.fill();
        rgba(pal.accent, 0.7); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 0.5, y + 0.5, w - 1, h - 1, 6, 6); mgraphics.stroke();
        rgba(pal.text); for (j = 0; j < lines.length; j++) text(clip(lines[j], w - 14), x + 7, y + 16 + j * 14);
        return;
    }
}
function backing(x, y, w, h) { rgba(pal.bgBot, 0.8); mgraphics.rectangle_rounded(x, y, w, h, 4, 4); mgraphics.fill(); }
function chip(x, y, s, v, size, alignRight) {
    font(true, size);
    var w = textW(s) + size * 1.1, h = size + 6;
    if (alignRight) x -= w;
    rgba(pal.v[v], 0.18); mgraphics.rectangle_rounded(x, y, w, h, 5, 5); mgraphics.fill();
    rgba(pal.v[v], 1); text(s, x + size * 0.55, y + h - 4);
    return w;
}
// reserve: width kept free at the right of the title row (tabs, buttons): the title is clipped to fit
function panel(r, title, v, reserve) {
    rgba(pal.panel); mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 8, 8); mgraphics.fill();
    skinFrame(r.x, r.y, r.w, r.h);
    font(true, 10); rgba(pal.label); text(reserve ? clip(title, r.w - 18 - reserve) : title, r.x + 9, r.y + 15);
    if (v) chip(r.x + r.w - 8, r.y + 4, vlabel(v), v, 8.5, true);
    return { x: r.x + 9, y: r.y + 24, w: r.w - 18, h: r.h - 32 };
}

// ------------------------------------------------------------ data
function idByName(name) { if (!src || !name) return null; for (var i = 0; i < src.members.length; i++) if (src.members[i].name === name) return src.members[i].id; return null; }
function member(id) { for (var i = 0; i < A.members.length; i++) if (A.members[i].id === id) return A.members[i]; return null; }
function memberIndex(id) { for (var i = 0; i < A.members.length; i++) if (A.members[i].id === id) return i; return -1; }
// Pair selection: the shared registry entry, else the last one this view saw (the entry can be lost
// with the registry), else this window's saved choice. A missing entry is written back (healed).
var selSeen = null;
function currentSel() {
    var s = (src && src.sel) || selSeen || selLocal || {};
    return { lead: s.lead || null, compare: s.compare || null, band: BANDS.indexOf(s.band) >= 0 ? s.band : "sub" };
}
// Analysis scheduling: re-run immediately when the selection changes, otherwise only when the
// members' data changed (glue sig), at most once per ANALYSE_MS and never more than ~10% of the
// time (interval >= 10 x the last analysis' duration): analyse() runs on Max's main thread, which
// the publishers' heartbeats share. If members briefly vanish (busy thread, failed read), keep
// drawing the last analysis for HOLD_MS instead of blanking.
var ANALYSE_MS = 1000, HOLD_MS = 6000, aOpts = "", aGroup = null, heldT = 0, warned = 0, aEvery = ANALYSE_MS;
var STALE_ON_MS = 4000, STALE_OFF_MS = 2000, staleIds = {}, MATRIX_EMA = 0.5;
function refresh(now) {
    src = typeof groupSource === "function" ? groupSource() : null;
    var g = src ? src.group : null;
    refreshedT = now;
    if (g !== aGroup) { if (A && aGroup !== null) logFallback(now, "group changed to " + (g || "\u2013")); A = null; aSerial++; aKey = ""; aOpts = ""; aGroup = g; staleIds = {}; selSeen = null; }
    if (!src || !src.members.length) {
        if (A && now - heldT >= HOLD_MS) {
            var ro = (src && src.roster) || [];
            logFallback(now, ro.length ? ro.length + " listed, none with analysed data" : "no Spektra listed in the registry");
            A = null; aSerial++;
        }
        return;
    }
    heldT = now;
    updateStale();
    if (src.sel) selSeen = src.sel;
    else if ((selSeen || selLocal) && src.setSel && (dirty || selSeen)) src.setSel(selSeen || selLocal);
    dirty = false;
    var s = currentSel(), compact = mgraphics.size[1] < 320;
    var opts = { lead: idByName(s.lead), compare: idByName(s.compare), band: s.band, key: src.key, lite: compact };
    if (compact && src.self) {                        // device strip: always about this track
        if (opts.lead === src.self) { if (!opts.compare || opts.compare === src.self) opts.compare = null; }
        else { opts.compare = src.self; if (!opts.lead) opts.lead = null; }
    }
    var o = JSON.stringify(opts), k = o + "|" + (src.sig !== undefined ? src.sig : Math.floor(now / ANALYSE_MS));   // no sig (mockup): once a second
    var serial0 = aSerial;
    if (!A || o !== aOpts || (k !== aKey && now - aTime >= aEvery)) {
        var prev = A && A.band === opts.band ? A : null, was = null;
        if (prev) { was = {}; prev.members.forEach(function (R) { was[R.id] = R.active; }); }
        opts.wasActive = was;
        var t0 = Date.now(), old = A;
        A = SpektraGroup.analyse(src.members, opts);
        var lp = srcPub(A.lead); A.leadBeats = lp ? lp.beats : 0;
        settleOf(old, A);
        aEvery = Math.max(ANALYSE_MS, 10 * (Date.now() - t0));
        if (prev && o === aOpts) smoothMatrix(prev, A);
        syncPairR(A);
        aTime = now; aKey = k; aOpts = o; aSerial++;
    }
    // Issue board (1.4.0): fed by the big window's analyses only (the strip's are lite, about this track)
    if (aSerial !== serial0 && !compact && mgraphics.size[0] >= 600) boardFeed();
}
// Matrix cells: EMA across consecutive analyses of the same tracks, so loops of different lengths
// phasing against each other don't make the numbers jump (a real change still shows within ~2 s).
function smoothMatrix(prev, cur) {
    if (!prev.matrix || !cur.matrix || prev.members.length !== cur.members.length) return;
    for (var i = 0; i < cur.members.length; i++) if (prev.members[i].id !== cur.members[i].id) return;
    for (i = 0; i < cur.matrix.length; i++) for (var j = 0; j < cur.matrix[i].length; j++) {
        var a = prev.matrix[i][j], b = cur.matrix[i][j];
        if (!a || !b) continue;
        b.r = a.r + (b.r - a.r) * MATRIX_EMA; b.coOcc = a.coOcc + (b.coOcc - a.coOcc) * MATRIX_EMA; b.conflict = a.conflict + (b.conflict - a.conflict) * MATRIX_EMA;
    }
}
// The Pair card shows the same (smoothed) envelope r as the matrix cell of its pair.
function syncPairR(cur) {
    if (!cur.pair || cur.pair.silent || !cur.matrix || !cur.matrix.length) return;
    var i = memberIndexIn(cur, cur.lead), j = memberIndexIn(cur, cur.compare), c = i >= 0 && j >= 0 && cur.matrix[i] ? cur.matrix[i][j] : null;
    if (c) { cur.pair.envR = c.r; cur.pair.relation = c.r < -0.3 ? "take turns" : (c.r > 0.3 ? "move together" : "independent"); }
}
function memberIndexIn(a, id) { for (var i = 0; i < a.members.length; i++) if (a.members[i].id === id) return i; return -1; }
// "not updating" with hysteresis: on after STALE_ON_MS without a heartbeat, off again under STALE_OFF_MS
function updateStale() {
    var seen = {};
    src.members.forEach(function (m) {
        var age = m.age === undefined ? (m.stale ? STALE_ON_MS + 1 : 0) : m.age;
        seen[m.id] = 1;
        if (age > STALE_ON_MS) staleIds[m.id] = 1; else if (age < STALE_OFF_MS) delete staleIds[m.id];
    });
    for (var id in staleIds) if (!seen[id]) delete staleIds[id];
}
function logFallback(now, why) { if (typeof glueLog === "function") glueLog(now, "showing the waiting screen: " + why); }
function allStopped() { var r = (src && src.roster) || []; if (!r.length) return false; for (var i = 0; i < r.length; i++) if (r[i].state !== "stopped") return false; return true; }
function staleCount() { var n = 0; for (var id in staleIds) n++; return n; }
// Tracks in the group that are really waiting: not in the analysis shown and never analysed a beat.
// Tracks with data (playing or stopped) join at the next analysis and are not "waiting".
function waitingCount() {
    if (!src || !src.roster || !A) return 0;
    var inA = {}, n = 0;
    A.members.forEach(function (R) { inA[R.id] = 1; });
    src.roster.forEach(function (e) { if (!inA[e.id] && !(e.beats > 0)) n++; });   // never analysed a beat
    return n;
}

// ------------------------------------------------------------ paint
// Each card is drawn on its own: an exception drops only that card for this frame (posted at
// most every 5 s), never leaves a cleared or half-drawn view.
var paintOk = true;
function guard(fn, a, b) {
    try { fn(a, b); }
    catch (e) {
        paintOk = false;
        try { mgraphics.new_path(); } catch (e2) { }
        var now = Date.now();
        if (now - warned > 5000) { warned = now; try { post("Spektra Groups draw error (" + (fn.name || "card") + "): " + e + "\n"); } catch (e3) { } }
    }
}
function paint() {
    var now = Date.now();
    paintOk = true;
    if (big && winShown() === false) winTrusted = false;
    if (!pal) pal = computePalette();
    hits = []; tips = []; latencyLog = [];
    if (now - refreshedT > 250) guard(refresh, now);
    var sz = mgraphics.size, W = sz[0], H = sz[1];
    guard(drawBackground, W, H);
    if (!A || !A.members.length) guard(drawWaiting, W, H);
    else if (W >= 600 && H >= 320) guard(drawBig, W, H);
    else guard(drawCompact, W, H);
    if (pal.decor) guard(drawSkinPost, W, H);
    guard(drawTip, W, H);
    shownSig = viewSig();
    gate.painted(now, Date.now() - now, !paintOk);
}
function drawSkinPost(W, H) { SpektraSkins.post(mgraphics, pal, W, H); }
// opaque over the whole rectangle (corners too): nothing under the view can show through
function drawBackground(W, H) {
    rgba(pal.corner); mgraphics.rectangle(0, 0, W, H); mgraphics.fill();
    var g = mgraphics.pattern_create_linear(0, 0, 0, H);
    g.add_color_stop_rgba(0, pal.bgTop[0], pal.bgTop[1], pal.bgTop[2], 1);
    g.add_color_stop_rgba(1, pal.bgBot[0], pal.bgBot[1], pal.bgBot[2], 1);
    mgraphics.set_source(g); mgraphics.rectangle_rounded(0, 0, W, H, 6, 6); mgraphics.fill();
}

// Shown until at least one track in the group has analysed a beat: who is in the group,
// what each one is waiting for, and the three setup steps.
var STATE_TEXT = { live: "listening\u2026 (needs one beat)", stopped: "waiting for Play", silent: "no audio (track or device off?)" };
function drawWaiting(W, H) {
    var on = src && src.group && src.group !== "Off", roster = (src && src.roster) || [], big = W >= 600 && H >= 320;
    var fs = big ? 12 : 8.5, lh = big ? 20 : 12, x = big ? 16 : 8, y = big ? 28 : 13, i;
    font(true, big ? 14 : 9.5); rgba(pal.accent);
    text(on ? "Group " + src.group + (roster.length ? ": " + roster.length + (roster.length === 1 ? " track" : " tracks") + " found, not analysing yet"
                                                    : ": no tracks yet") : "This device is not in a group", x, y);
    y += lh + (big ? 6 : 2);
    var shown = big ? 8 : 2;
    for (i = 0; i < Math.min(roster.length, shown); i++) {
        var m = roster[i], st = m.state && STATE_TEXT[m.state] ? m.state : "stopped";
        rgba(colorOf(m, i)); mgraphics.arc(x + 4, y - fs * 0.35, big ? 4 : 3, 0, Math.PI * 2); mgraphics.fill();
        font(true, fs); rgba(pal.text); text(clip(m.name, big ? 260 : 110), x + 12, y);
        font(false, fs); rgba(st === "live" ? pal.v.ok : pal.v.warn); text(STATE_TEXT[st], x + (big ? 280 : 122), y);
        y += lh;
    }
    if (roster.length > shown) { font(false, fs); rgba(pal.label); text("+" + (roster.length - shown) + " more", x + 12, y); y += lh; }
    var g = on ? src.group : "A\u2013D";
    var steps = big ? [
        "1.  Put a Spektra on every track you want to compare (e.g. Kick, Bass). Groups A\u2013D are Spektra's own labels:",
        "     a Spektra on a Live group track only hears the summed bus, it does not add the tracks inside the group.",
        "2.  Set the same Group (" + g + ") on each of those Spektras. The track names and colours come from Live.",
        "3.  Press Play in Live. Analysis starts after one beat and fills in over a few bars; it holds when you stop."
    ] : (on ? [
        "1 Spektra per track \u00b7 same Group " + g + " \u00b7 press Play",
        "A Live group track only hears its summed bus"
    ] : [
        "Set Group A\u2013D on this Spektra, the same on",
        "the other tracks' Spektras, then press Play"
    ]);
    y = Math.max(y + (big ? 10 : 2), big ? 0 : H - 2 * lh - 4);
    font(false, fs); rgba(pal.label);
    for (i = 0; i < steps.length; i++) { text(clip(steps[i], W - 2 * x), x, y); y += lh; }
}

// Card layout (1.3.0): the cards that are on share the area below the header with no gaps: left
// column (Groove, Clash, Waveforms), right column (What to fix / Pair, matrix, Mono), Sections along
// the bottom. A column with nothing in it gives its width to the other; with Sections off the
// columns take the full height. Enlarged Waveforms takes the whole left column (Groove and Clash
// stay on, not drawn). Cards that would be too small to read fold to a title bar, in COLLAPSE_ORDER,
// until the rest fit; at least one card per column stays open. Pure: rects only, no drawing.
var PAD = 8, HEAD = 56, TB = 22;
function layoutCards(W, H, on, enl) {
    var pad = PAD, area = { x: pad, y: HEAD + 2, w: W - 2 * pad, h: H - HEAD - 2 - pad };
    var ids = CARDS.filter(function (c) { return on[c.id]; }).map(function (c) { return c.id; });
    if (!ids.length) ids = ["waves"];
    enl = !!+enl && ids.indexOf("waves") >= 0;
    var inCol = function (col) {
        return CARDS.filter(function (c) { return c.col === col && ids.indexOf(c.id) >= 0 && (!enl || col !== "L" || c.id === "waves"); }).map(function (c) { return c.id; });
    };
    var L = inCol("L"), R = inCol("R"), bottom = ids.indexOf("sections") >= 0, cols = [L, R].filter(function (c) { return c.length; });
    var folded = {}, rects = {}, order = [];
    var wl = cols.length === 2 ? Math.round((area.w - pad) * 0.6) : area.w;
    var place = function () {
        rects = {}; order = [];
        var hs = !bottom ? 0 : (!cols.length ? area.h : (folded.sections ? TB : Math.max(cardById("sections").min, Math.round(area.h * 0.2))));
        var ht = area.h - (bottom && cols.length ? hs + pad : 0), bad = [];
        cols.forEach(function (ids, ci) {
            var x = ci === 0 ? area.x : area.x + wl + pad, w = ci === 0 ? wl : area.w - wl - pad;
            var open = ids.filter(function (id) { return !folded[id]; }), sw = 0;
            open.forEach(function (id) { sw += cardById(id).w; });
            var space = ht - pad * (ids.length - 1) - TB * (ids.length - open.length), start = area.y;
            ids.forEach(function (id, k) {
                var h = folded[id] ? TB : space * cardById(id).w / sw;
                if (k === ids.length - 1) h = area.y + ht - start;            // the last card ends exactly at the column's bottom
                var y = Math.round(start), y1 = Math.round(start + h);
                rects[id] = { x: x, y: y, w: w, h: y1 - y, folded: !!folded[id] }; order.push(id);
                if (!folded[id] && h < cardById(id).min && open.length > 1) bad.push(id);
                start += h + pad;
            });
        });
        if (bottom) {
            rects.sections = { x: area.x, y: area.y + area.h - hs, w: area.w, h: hs, folded: !!folded.sections && cols.length > 0 }; order.push("sections");
            if (!cols.length && hs < cardById("sections").min) rects.sections.small = true;
        }
        return bad;
    };
    for (var guardN = 0; guardN < CARDS.length; guardN++) {
        var bad = place();
        if (!bad.length) break;
        // fold the first card in COLLAPSE_ORDER that is open and either Sections or in a column with a card too small
        var badCols = {}; bad.forEach(function (id) { badCols[cardById(id).col] = 1; });
        var pick = null;
        for (var i = 0; i < COLLAPSE_ORDER.length && !pick; i++) {
            var id = COLLAPSE_ORDER[i];
            if (!rects[id] || folded[id]) continue;
            if (id === "sections" && bottom && cols.length) pick = id;
            else if (badCols[cardById(id).col] && (cardById(id).col === "L" ? L : R).filter(function (x) { return !folded[x]; }).length > 1) pick = id;
        }
        if (!pick) break;
        folded[pick] = 1;
    }
    return { W: W, H: H, area: area, pad: pad, rects: rects, order: order, enlarged: enl };
}
var lastLayout = null, drawnCards = [], chipLog = [];
function drawBig(W, H) {
    guard(drawHeader, W);
    if (issuesOn) { drawnCards = ["issues"]; guard(drawIssues, issueBoardArea(W, H)); guard(drawViews, W, H); return; }
    var Lc = layoutCards(W, H, cardsOn, view.enlarge);
    lastLayout = Lc; drawnCards = [];
    var fns = { groove: function (r) { drawGroove(r, true); }, clash: drawClash, waves: drawWaves, fix: drawPair, matrix: drawMatrix, mono: drawMono, sections: drawSections };
    Lc.order.forEach(function (id) {
        var r = Lc.rects[id];
        drawnCards.push(id + (r.folded ? ":folded" : ""));
        if (r.folded) guard(drawFolded, r, id); else guard(fns[id], r);
    });
    guard(drawViews, W, H);
}
// a card too small to read at this window size: its title bar only
function drawFolded(r, id) {
    rgba(pal.panel); mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 8, 8); mgraphics.fill();
    skinFrame(r.x, r.y, r.w, r.h);
    font(true, 10); rgba(pal.label); var t = cardById(id).name.toUpperCase(), tw = textW(t);
    text(t, r.x + 9, r.y + 15);
    font(false, 9); rgba(pal.v.na);
    text(clip("too small at this window size: make the window bigger, or hide cards with VIEWS", r.w - tw - 30), r.x + 9 + tw + 12, r.y + 15);
    tip(r.x, r.y, r.w, r.h, cardById(id).name + " is folded because it would be too small to read. Make the window taller, or hide other cards (VIEWS, top right). Its checks still run: What to fix and the header chips include them.");
}
// VIEWS list: one row per card, presets, reset. Drawn over the cards; a click outside closes it.
function drawViews(W, H) {
    if (!viewsOpen) return;
    var pw = 292, rh = 19, x = W - 10 - pw, y = 54, n = CARDS.length, ph = 28 + n * rh + 10 + 22 + 10 + 26;
    hit(0, 0, W, H, function () { viewsOpen = false; });
    hit(x, y, pw, ph, function () { });
    rgba(pal.bgBot, 1); mgraphics.rectangle_rounded(x, y, pw, ph, 8, 8); mgraphics.fill();
    rgba(pal.accent, 0.7); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 0.5, y + 0.5, pw - 1, ph - 1, 8, 8); mgraphics.stroke();
    font(true, 10); rgba(pal.label); text("SHOW CARDS", x + 12, y + 18);
    font(false, 9); var sv = "saved with the Live Set"; text(sv, x + pw - 12 - textW(sv), y + 18);
    var nOn = cardsCount(cardsOn), yy = y + 28;
    CARDS.forEach(function (c) {
        var on = !!cardsOn[c.id], locked = on && nOn === 1, behind = view.enlarge && cardsOn.waves && (c.id === "groove" || c.id === "clash");
        rgba(pal.text, 0.5); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 12.5, yy + 3.5, 11, 11, 3, 3); mgraphics.stroke();
        if (on) { rgba(locked ? pal.v.na : pal.accent); mgraphics.rectangle_rounded(x + 14.5, yy + 5.5, 7, 7, 2, 2); mgraphics.fill(); }
        font(true, 10); rgba(on ? pal.text : pal.label); text(c.name, x + 32, yy + 13);
        var note = locked ? "last card: stays on" : (behind ? "behind enlarged Waveforms" : "");
        if (note) { font(false, 8.5); rgba(pal.v.na); text(note, x + pw - 12 - textW(note), yy + 13); }
        if (!locked) hit(x + 6, yy, pw - 12, rh, function () { toggleCard(c.id); });
        else tip(x + 6, yy, pw - 12, rh, "At least one card stays on. Switch another card on first.");
        yy += rh;
    });
    yy += 10;
    var bx = x + 12;
    PRESETS.concat([["Reset (all on)", null]]).forEach(function (p) {
        font(true, 9.5); var bw = textW(p[0]) + 14;
        rgba(pal.accent, 0.16); mgraphics.rectangle_rounded(bx, yy, bw, 20, 5, 5); mgraphics.fill();
        rgba(pal.accent); text(p[0], bx + 7, yy + 14);
        hit(bx, yy, bw, 20, function () { if (p[1]) cards.apply(null, p[1]); else cards("all"); });
        if (p[1]) tip(bx, yy, bw, 20, p[0] + ": " + p[1].map(function (id) { return cardById(id).name; }).join(", "));
        bx += bw + 6;
    });
    yy += 22 + 10;
    font(false, 8.5); rgba(pal.label);
    textLines("Hidden cards aren't drawn, but their checks still run: What to fix and the header chips report them.", x + 12, yy + 2, pw - 24, 2, 11);
}

function drawHeader(W) {
    font(true, 13); rgba(pal.accent); text("SPEKTRA GROUPS", 10, 20);
    var x = 10 + textW("SPEKTRA GROUPS") + 10;
    if (pal.decor) SpektraSkins.mark(mgraphics, pal, 10, 28, 4.5);      // the skin's name in the invented script, under the title
    font(true, 11); rgba(pal.text); text(src.group || "", x, 20); x += textW(src.group || "") + 14;
    // verdict chips
    var P = A.pair, cx = W - 10, items = [];
    if (A.mono) items.push(["MONO " + (A.mono.name ? clipName(A.mono.name, 10).toUpperCase() : "OK"), A.mono.verdict]);
    if (P && isLayer(P.wave)) items.push(["WAVE r " + P.wave.r.toFixed(2), P.wave.verdict]);
    if (P && P.phase) items.push(["PHASE " + (phaseQuiet(P.phase) ? "quiet" : (P.phase.deg === null ? "n/a" : Math.round(Math.abs(P.phase.deg)) + "\u00b0")), phaseV(P.phase)]);
    if (P && P.tuning) items.push([tuneJudged() ? "TUNE" : "TUNE n/a", tuneV(P)]);
    if (P && P.handover) items.push(["OVERLAP " + P.handover.overlapMs.toFixed(0) + " ms", P.handover.verdict]);
    chipLog = items.map(function (it) { return it[0] + ":" + it[1]; });
    for (var i = 0; i < items.length; i++) cx -= chip(cx, 7, items[i][0], items[i][1], 9, true) + 6;
    font(false, 11); rgba(pal.label);
    var bars = A.bars.length ? A.bars[A.bars.length - 1].bar + 1 : 0;
    var pending = waitingCount(), stale = staleCount();
    text(clip((60000 / A.beatMs).toFixed(1) + " BPM  \u00b7  Key " + (A.key >= 0 ? KEY_NAMES[A.key] : "\u2014") + "  \u00b7  16th " +
        (A.beatMs / 4).toFixed(0) + " ms  \u00b7  " + A.members.length + (A.members.length === 1 ? " track (add another to compare)" : " tracks") +
        (pending > 0 ? "  \u00b7  " + pending + " waiting" : "") + (stale > 0 ? "  \u00b7  " + stale + " not updating" : "") + "  \u00b7  song bar " + bars + (allStopped() ? "  \u00b7  stopped: holding the last analysis" : ""), cx - x - 12), x, 20);
    // selectors
    var y = 30, s = currentSel(), names = A.members.map(function (m) { return m.name; });
    var lead = member(A.lead), cmp = member(A.compare);
    x = 10;
    var form = W >= 960 ? "full" : (W >= 760 ? "short" : "mark"), lw;
    x += pill(x, y, "LEAD", lead ? lead.name : "\u2014", colorOf(lead, memberIndex(A.lead)), function (dir) { cycle("lead", dir, names, s); }) + 4;
    lw = latencyChip(x, y + 2.5, lead, 9, false, form); x += lw ? lw + 8 : 4;
    x += pill(x, y, "COMPARE", cmp ? cmp.name : "\u2014", colorOf(cmp, memberIndex(A.compare)), function (dir) { cycle("compare", dir, names, s); }) + 4;
    lw = latencyChip(x, y + 2.5, cmp, 9, false, form); x += lw ? lw + 8 : 4;
    // swap
    font(true, 10); var sw = textW("\u21c4 swap") + 12;
    rgba(pal.text, 0.08); mgraphics.rectangle_rounded(x, y, sw, 20, 5, 5); mgraphics.fill();
    rgba(pal.text, 0.8); text("\u21c4 swap", x + 6, y + 14);
    hit(x, y, sw, 20, function () { choose({ lead: cmp ? cmp.name : null, compare: lead ? lead.name : null, band: A.band }); });
    x += sw + 14;
    font(true, 9); rgba(pal.label); text("BAND", x, y + 14); x += textW("BAND") + 6;
    var bandsX = x;
    for (var b = 0; b < BANDS.length; b++) {
        (function (band) {
            font(true, 10);
            var w = textW(BAND_SHORT[band]) + 14, on = A.band === band;
            rgba(on ? pal.accent : pal.text, on ? 0.9 : 0.08); mgraphics.rectangle_rounded(x, y, w, 20, 5, 5); mgraphics.fill();
            rgba(on ? pal.bgBot : pal.text, on ? 1 : 0.8); text(BAND_SHORT[band], x + 7, y + 14);
            hit(x, y, w, 20, function () { var t = currentSel(); choose({ lead: t.lead || nameOf(A.lead), compare: t.compare || nameOf(A.compare), band: band }); });
            x += w + 4;
            bandsX = x;
        })(BANDS[b]);
    }
    // VIEWS: which cards are shown (right end of the selector row)
    // VIEWS and ISSUES (1.4.0) shorten their labels when the window is too narrow for both after BAND
    var nOn = cardsCount(cardsOn), ic = board.counts(), iopen = ic.open + ic.improving, vl, il, vw, vx, iw, ix;
    var LABELS = [["VIEWS " + nOn + "/" + CARDS.length + (viewsOpen ? " \u25b4" : " \u25be"), "ISSUES " + iopen + (issuesOn ? " \u25b4" : " \u25be")],
                  ["VIEWS " + nOn + "/" + CARDS.length, "ISSUES " + iopen], ["VIEWS", "ISSUES " + iopen]];
    font(true, 10);
    for (var li = 0; li < LABELS.length; li++) {
        vl = LABELS[li][0]; il = LABELS[li][1];
        vw = textW(vl) + 14; vx = W - 10 - vw; iw = textW(il) + 14; ix = vx - 6 - iw;
        if (ix >= bandsX + 4) break;
    }
    rgba(viewsOpen ? pal.accent : pal.text, viewsOpen ? 0.9 : 0.08); mgraphics.rectangle_rounded(vx, y, vw, 20, 5, 5); mgraphics.fill();
    rgba(viewsOpen ? pal.bgBot : pal.text, viewsOpen ? 1 : 0.85); text(vl, vx + 7, y + 14);
    hit(vx, y, vw, 20, function () { viewsOpen = !viewsOpen; if (viewsOpen) issuesOn = false; });
    tip(vx, y, vw, 20, "Choose which cards this window shows (saved with the Set). Hidden cards still feed What to fix and these chips.");
    // ISSUES (1.4.0): the Issue board in place of the cards
    font(true, 10);
    rgba(issuesOn ? pal.accent : (ic.open ? pal.v.warn : pal.text), issuesOn ? 0.9 : (ic.open ? 0.2 : 0.08)); mgraphics.rectangle_rounded(ix, y, iw, 20, 5, 5); mgraphics.fill();
    rgba(issuesOn ? pal.bgBot : (ic.open ? pal.v.warn : pal.text), issuesOn ? 1 : 0.9); text(il, ix + 7, y + 14);
    hit(ix, y, iw, 20, function () { issues(issuesOn ? 0 : 1); });
    tip(ix, y, iw, 20, "Issue board: problems kept while the song plays (2 of 4 bars), with the last 16 bars, typical and worst value and a device chain. Click again for the cards.");
    font(false, 9); rgba(pal.label);
    if (ix - x - 22 > 60) text(clip("click a name to step through tracks (shift = back) \u00b7 click a matrix cell to pick any pair", ix - x - 22), x + 10, y + 14);
}
function nameOf(id) { var m = member(id); return m ? m.name : null; }
function clipName(s, n) { return s.length > n ? s.slice(0, n - 1) + "\u2026" : s; }
function cycle(which, dir, names, s) {
    var cur = which === "lead" ? nameOf(A.lead) : nameOf(A.compare), other = which === "lead" ? nameOf(A.compare) : nameOf(A.lead);
    var i = names.indexOf(cur);
    for (var k = 0; k < names.length; k++) { i = (i + dir + names.length) % names.length; if (names[i] !== other) break; }
    var sel = { lead: nameOf(A.lead), compare: nameOf(A.compare), band: A.band };
    sel[which] = names[i];
    choose(sel);
}
function pill(x, y, label, name, col, onStep) {
    font(true, 9); var lw = textW(label) + 6;
    font(true, 11); var nw = Math.min(150, textW(name)) + 30, w = lw + nw + 10;
    rgba(pal.text, 0.08); mgraphics.rectangle_rounded(x, y, w, 20, 5, 5); mgraphics.fill();
    font(true, 9); rgba(pal.label); text(label, x + 7, y + 14);
    rgba(col); mgraphics.arc(x + lw + 12, y + 10, 4, 0, Math.PI * 2); mgraphics.fill();
    font(true, 11); rgba(pal.text); text(clip(name, 150), x + lw + 20, y + 14.5);
    hit(x, y, w, 20, function (shift) { onStep(shift ? -1 : 1); });
    return w;
}

// ---- Groove Lens: one beat; lead + compare overlaid, every other member as a lane
function laneFill(env, mx, r, col, alphaFill) {
    var S = env.length, range = 36;
    var y = function (d) { return r.y + r.h * clamp((mx - d) / range, 0, 1); };
    mgraphics.move_to(r.x, r.y + r.h);
    for (var s = 0; s < S; s++) { var yy = y(env[s]); mgraphics.line_to(r.x + r.w * s / S, yy); mgraphics.line_to(r.x + r.w * (s + 1) / S, yy); }
    mgraphics.line_to(r.x + r.w, r.y + r.h); mgraphics.close_path();
    rgba(col, alphaFill); mgraphics.fill();
    for (s = 0; s < S; s++) {
        var ya = y(env[s]);
        if (s === 0) mgraphics.move_to(r.x, ya); else mgraphics.line_to(r.x + r.w * s / S, ya);
        mgraphics.line_to(r.x + r.w * (s + 1) / S, ya);
    }
    rgba(col, 0.95); mgraphics.set_line_width(1.3); mgraphics.stroke(); mgraphics.set_line_width(1);
}
function drawGroove(r0, big) {
    var P = A.pair, r = big ? panel(r0, "GROOVE LENS \u00b7 ONE BEAT \u00b7 " + SpektraGroup.BAND_LABEL[A.band].toUpperCase(), P && P.handover ? P.handover.verdict : null) : r0;
    var la = member(A.lead), cm = member(A.compare);
    var others = big ? A.members.filter(function (m) { return m.id !== A.lead && m.id !== A.compare; }) : [];
    var lowH = Math.round(r.h * (big ? (others.length ? 0.5 : 0.92) : 1)), gap = 4, axis = big ? 12 : 0;
    var each = others.length ? (r.h - lowH - axis - gap * others.length) / others.length : 0;
    mgraphics.set_line_width(1);
    for (var q = 0; q <= 16; q++) { var x = Math.round(r.x + r.w * q / 16) + 0.5; rgba(q % 4 === 0 ? pal.gridMajor : pal.grid); vline(x, r.y, r.y + r.h - axis); }
    var low = { x: r.x, y: r.y, w: r.w, h: lowH };
    var mx = Math.max(la && la.active ? la.max : -99, cm && cm.active ? cm.max : -99);
    var cLead = colorOf(la, memberIndex(A.lead)), cCmp = colorOf(cm, memberIndex(A.compare));
    if (cm && cm.active) laneFill(cm.env, mx, low, cCmp, 0.30);
    if (la && la.active) laneFill(la.env, mx, low, cLead, 0.30);
    font(true, big ? 9.5 : 8);
    var n1 = la ? clip(la.name, 90) : "", n2 = cm ? clip(cm.name, 90) : "", w1 = textW(n1) + 8, w2 = textW(n2) + 8;
    backing(low.x + 2, low.y + 2, w1 + w2 + 6, big ? 13 : 11);
    rgba(cLead); text(n1, low.x + 5, low.y + 11);
    rgba(cCmp); text(n2, low.x + 5 + w1, low.y + 11);
    // handover markers (relative to the lead's peak)
    if (P && P.handover && P.onsetMs !== null) {
        var ms = A.beatMs, xp = function (t) { return r.x + r.w * (((P.peakMs + t) % ms) / ms); };
        var xt = xp(P.tailMs), xo = xp(P.onsetMs), v = P.handover.verdict;
        if (P.handover.overlapMs > 0.5 && xt > xo) { rgba(pal.v.bad, 0.22); mgraphics.rectangle(xo, low.y, xt - xo, low.h); mgraphics.fill(); }
        mgraphics.set_dash([3, 3]);
        rgba(cLead, 0.9); vline(Math.round(xt) + 0.5, low.y, low.y + low.h);
        rgba(cCmp, 0.9); vline(Math.round(xo) + 0.5, low.y, low.y + low.h);
        mgraphics.set_dash([]);
        font(true, big ? 10 : 8);
        var s = P.handover.overlapMs > 0.5 ? "overlap " + P.handover.overlapMs.toFixed(0) + " ms" : "clean handover";
        var s2 = (la ? la.name : "") + " tail \u221224 dB at +" + P.tailMs.toFixed(0) + " ms \u00b7 " + (cm ? cm.name : "") + " in at +" + P.onsetMs.toFixed(0) + " ms";
        var tw = textW(s), ly = low.y + low.h * 0.42;
        if (big) { font(false, 9); tw = Math.max(tw, textW(s2)); font(true, 10); }
        var lx = clamp(Math.max(xt, xo) + 6, r.x, r.x + r.w - tw - 4);
        backing(lx - 4, ly - 12, tw + 8, big ? 30 : 16);
        rgba(pal.v[v]); text(s, lx, ly);
        if (big) { font(false, 9); rgba(pal.label); text(s2, lx, ly + 13); }
    }
    // every transition in the beat: a marker on the lane, colour = verdict, hover for details
    if (big && P && P.transitions) P.transitions.list.forEach(function (T) {
        var tx = r.x + r.w * T.slot / SpektraGroup.SLOTS;
        rgba(pal.v[T.verdict], 0.95);
        mgraphics.move_to(tx - 4, low.y + low.h - 1); mgraphics.line_to(tx + 4, low.y + low.h - 1); mgraphics.line_to(tx, low.y + low.h - 8); mgraphics.close_path(); mgraphics.fill();
        tip(tx - 6, low.y + low.h - 12, 12, 14, trText(T) + (T === P.transitions.worst ? "  (worst in the beat)" : ""));
    });
    var y = r.y + lowH + gap;
    for (var i = 0; i < others.length; i++) {
        var R = others[i], lr = { x: r.x, y: y, w: r.w, h: each }, col = colorOf(R, memberIndex(R.id));
        rgba(pal.grid); mgraphics.rectangle(lr.x, lr.y, lr.w, lr.h); mgraphics.fill();
        if (R.active) laneFill(R.env, R.max, lr, col, 0.28);
        font(true, 9); var nm = clip(R.name, 120); backing(lr.x + 2, lr.y + 2, textW(nm) + 6, 12); rgba(col); text(nm, lr.x + 5, lr.y + 11);
        if (each >= 14) { var nw = textW(nm) + 12; latencyChip(lr.x + nw, lr.y + 1, R, 7.5, false, "full"); }
        if (each >= 14) {
            var m = !R.active ? "silent in this band" : (R.sustained ? "dips " + R.duckDb.toFixed(1) + " dB under " + (la ? la.name : "lead") + " \u00b7 " + Math.round(R.recovery * 100) + "% back a 16th later" : "percussive");
            font(false, 9); backing(lr.x + lr.w - textW(m) - 9, lr.y + 2, textW(m) + 8, 13);
            rgba(R.active && R.sustained ? pal.v[R.duckVerdict] : pal.label); text(m, lr.x + lr.w - textW(m) - 5, lr.y + 11);
        }
        y += each + gap;
    }
    if (big) { font(false, 8.5); rgba(pal.label); for (q = 0; q < 4; q++) text(Math.round(A.beatMs * q / 4) + " ms", r.x + r.w * q / 4 + 2, r.y + r.h - 1); }
}

// ---- clash
function drawClash(r0) {
    var P = A.pair, c = P && P.clash;
    if (view.clash === "tf") { var rt = panel(r0, "TIME\u2013FREQUENCY \u00b7 LOW \u00b7 ONE BEAT FROM THE LEAD'S HIT", null); tabs(r0, "clash", [["spectra", "SPECTRA"], ["tf", "TIME-FREQ"]], 12); drawTF(rt); return; }
    var r = panel(r0, "CLASH \u00b7 SPECTRA WHILE EACH SOUNDS", c ? c.verdict : null);
    tabs(r0, "clash", [["spectra", "SPECTRA"], ["tf", "TIME-FREQ"]], c ? 62 : 12);
    if (!c) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing", r.x, r.y + 16); return; }
    var f0 = c.range[0], f1 = c.range[1];
    var fx = function (f) { return r.x + r.w * Math.log(f / f0) / Math.log(f1 / f0); };
    var top = -99, k;
    for (k = Math.ceil(f0 / c.hz); k < f1 / c.hz && k < c.a.length; k++) top = Math.max(top, c.a[k], c.b[k]);
    top += 3;
    var fy = function (d) { return r.y + (r.h - 12) * clamp((top - d) / 48, 0, 1); };
    var gf = [20, 30, 50, 100, 200, 300, 500, 1000, 2000, 4000, 5000].filter(function (f) { return f >= f0 && f <= f1; });
    font(false, 8.5);
    for (var i = 0; i < gf.length; i++) {
        var x = Math.round(fx(gf[i])) + 0.5;
        rgba(gf[i] === 100 || gf[i] === 1000 ? pal.gridMajor : pal.grid); vline(x, r.y, r.y + r.h - 12);
        var lb = gf[i] >= 1000 ? gf[i] / 1000 + "k" : String(gf[i]);
        rgba(pal.label); text(lb, x - textW(lb) / 2, r.y + r.h);
    }
    var curve = function (arr, col, fillA) {
        var k0 = Math.ceil(f0 / c.hz), k1 = Math.min(arr.length - 1, Math.floor(f1 / c.hz)), step = Math.max(1, Math.floor((k1 - k0) / 400));
        mgraphics.move_to(fx(k0 * c.hz), r.y + r.h - 12);
        for (var b = k0; b <= k1; b += step) mgraphics.line_to(fx(b * c.hz), fy(arr[b]));
        mgraphics.line_to(fx(k1 * c.hz), r.y + r.h - 12); mgraphics.close_path();
        rgba(col, fillA); mgraphics.fill();
        for (b = k0; b <= k1; b += step) { if (b === k0) mgraphics.move_to(fx(b * c.hz), fy(arr[b])); else mgraphics.line_to(fx(b * c.hz), fy(arr[b])); }
        rgba(col, 0.95); mgraphics.set_line_width(1.4); mgraphics.stroke(); mgraphics.set_line_width(1);
    };
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    curve(c.a, cl, 0.14); curve(c.b, cc, 0.14);
    if (c.gated) curve(c.gated, pal.v.bad, 0.22);
    font(true, 10);
    if (c.notchDb > 0) {
        var nx = Math.round(fx(c.notchHz)) + 0.5;
        rgba(pal.v.bad, 0.9); mgraphics.set_dash([2, 2]); vline(nx, r.y, r.y + r.h - 12); mgraphics.set_dash([]);
        var s1 = (cm ? cm.name : "Compare") + " EQ: \u2212" + c.notchDb.toFixed(1) + " dB @ " + c.notchHz.toFixed(0) + " Hz, Q " + c.notchQ.toFixed(1);
        var s2 = P.handover && P.handover.overlapMs > 1 ? "or shorten " + (la ? la.name : "the lead") + "'s tail by " + P.handover.overlapMs.toFixed(0) + " ms" : "or duck it while " + (la ? la.name : "the lead") + " plays";
        font(false, 9); var w2 = textW(s2); font(true, 10);
        var tx = clamp(nx + 6, r.x, r.x + r.w - Math.max(textW(s1), w2) - 6);
        backing(tx - 4, r.y, Math.max(textW(s1), w2) + 8, 30);
        rgba(pal.text); text(s1, tx, r.y + 12);
        font(false, 9); rgba(pal.label); text(s2, tx, r.y + 25);
    } else { rgba(pal.v.ok); text("They don't sound at the same time: no EQ cut needed", r.x + r.w * 0.3, r.y + 12); }
    font(false, 8.5);
    var lx = r.x + 2, items = [[la ? la.name : "lead", cl], [cm ? cm.name : "compare", cc]];
    if (c.gated) items.push(["both sounding at once", pal.v.bad]);
    for (i = 0; i < items.length; i++) { rgba(items[i][1]); text(items[i][0], lx, r.y + r.h - 16); lx += textW(items[i][0]) + 12; }
    if (A.band === "full") {
        var lim = "stops at " + (f1 / 1000).toFixed(1) + " kHz (beat-wave limit) \u00b7 click: Pair card";
        if (lx + textW(lim) < r.x + r.w) { rgba(pal.label); text(lim, r.x + r.w - textW(lim), r.y + r.h - 16); }
        tip(r.x, r.y, r.w, r.h - 12, TIP.fullRange);
    }
}

// ---- waveforms (1.3.0): WAVE | PHASE | PITCH, plus enlarge
//   WAVE   the pair's beat-averaged waveforms on ONE scale (real levels) and their sum; overlap shaded,
//          stretches where the sum is smaller than the parts tinted. Enlarged: tail zoom, wave r against
//          shift, one row per track.
//   PHASE  two clean sines at the shared note, at the level and phase fitted at the handover, and their
//          sum. Only when the analysis gives phase advice; otherwise the reason.
//   PITCH  each track's pitch over time (1.1.0).
// CAPTURE BEFORE also keeps the pair's picture: a faint ghost behind the live lines (same pair and band).
// Everything below is computed once per analysis (wavePic / phasePic, cached by aSerial), not per paint.
var WAVE_TABS = [["wave", "WAVE"], ["phase", "PHASE"], ["pitch", "PITCH"]];
var SETTLE_D = 0.02;          // relative change of the pair's waves per beat that counts as "settling"
function wavesVerdict(P) {
    var W = P && P.wave, pv = P && P.phase ? phaseV(P.phase) : null, wv = isLayer(W) ? W.verdict : null;
    var v = P ? (pv && pv !== "na" ? pv : (wv || pv || (W ? "na" : null))) : null;
    if (pv && pv !== "na" && wv) v = ["ok", "warn", "bad"][Math.max(["ok", "warn", "bad"].indexOf(pv), ["ok", "warn", "bad"].indexOf(wv))];
    return v;
}
var VORD = { na: -1, ok: 0, warn: 1, bad: 2 };
function overlapV(P) { return P && P.handover && P.handover.overlapMs > 0.5 && !isLayer(P.wave) ? P.handover.verdict : null; }
// WAVE tab: phase / layers as before, plus the overlap it draws (1.3.0: one colour for the badge and the label)
function waveTabVerdict(P) { var v = wavesVerdict(P), h = overlapV(P); return !h ? v : (!v || VORD[h] > VORD[v] ? h : v); }
function tabsWidth(list) { font(true, 8.5); var w = 0; list.forEach(function (t) { w += textW(t[1]) + 10; }); return w; }
function drawWaves(r0) {
    var P = A.pair, mode = view.waves === "phase" || view.waves === "pitch" ? view.waves : "wave", en = !!+view.enlarge;
    var v = mode === "pitch" ? tuneV(P) : (mode === "phase" ? (P && P.phase ? phaseV(P.phase) : null) : waveTabVerdict(P));
    var right = v ? 62 : 12, tw = tabsWidth(WAVE_TABS);
    var title = mode === "pitch" ? "PITCH OVER TIME \u00b7 LOW \u00b7 FROM THE LEAD'S HIT" :
        (mode === "phase" ? "PHASE AT THE HANDOVER \u00b7 SIMPLIFIED" : "WAVEFORMS \u00b7 " + SpektraGroup.BAND_LABEL[A.band].toUpperCase() + " \u00b7 ONE BEAT \u00b7 ONE SCALE");
    var r = panel(r0, title, v, right + 26 + tw);
    // enlarge / restore
    var ex = r0.x + r0.w - right - 20, ey = r0.y + 4;
    rgba(en ? pal.accent : pal.text, en ? 0.9 : 0.1); mgraphics.rectangle_rounded(ex, ey, 18, 16, 4, 4); mgraphics.fill();
    font(true, 10); rgba(en ? pal.bgBot : pal.text, 0.9); text(en ? "\u2921" : "\u2922", ex + 4, ey + 12);
    hit(ex, ey, 18, 16, function () { view.enlarge = en ? 0 : 1; });
    tip(ex, ey, 18, 16, en ? "Back to the normal layout (your chosen cards)" : "Enlarge: Waveforms takes the whole left column (Groove and Clash stay on, behind it)");
    tabs(r0, "waves", WAVE_TABS, right + 26);
    if (mode === "pitch") { drawPitchView(r); return; }
    if (!P || P.silent || !P.waves) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing in this band", r.x, r.y + 16); return; }
    if (mode === "phase") drawPhase(r, P, en); else drawWave(r, P, en);
}

// --- data for the pictures (once per analysis)
var picC = { serial: -1 }, phC = { serial: -1 };
function srcPub(id) { if (!src) return null; for (var i = 0; i < src.members.length; i++) if (src.members[i].id === id) return src.members[i].pub; return null; }
function msToS(ms) { return ms / 1000 * A.waveSR; }
function wavePic(P) {
    if (picC.serial === aSerial && picC.P === P) return picC;
    var n = P.waves.a.length, vs = P.view ? P.view.startMs : -0.1 * A.beatMs, sh = Math.round((vs + 0.1 * A.beatMs) / A.beatMs * n);
    var a = new Float64Array(n), b = new Float64Array(n), s = new Float64Array(n), m = 1e-9, j;
    for (j = 0; j < n; j++) {
        var k = ((j + sh) % n + n) % n;
        a[j] = P.waves.a[k]; b[j] = P.waves.b[k]; s[j] = a[j] + b[j];
        m = Math.max(m, Math.abs(a[j]), Math.abs(b[j]), Math.abs(s[j]));
    }
    // window index of a time in ms from the lead's peak (the analysis' time base)
    var jOf = function (ms) { return 0.1 * n + msToS(ms) - sh; };
    // cancelling: 10 ms blocks where the sum is at least 3 dB below the parts and the parts are within 30 dB of the loudest block
    var blk = Math.max(4, Math.round(msToS(10))), E = [], emax = 0, spans = [];
    for (j = 0; j + blk <= n; j += blk) {
        var ea = 0, eb = 0, es = 0;
        for (var i = j; i < j + blk; i++) { ea += a[i] * a[i]; eb += b[i] * b[i]; es += s[i] * s[i]; }
        E.push([j, ea + eb, es]); emax = Math.max(emax, ea + eb);
    }
    E.forEach(function (e) {
        if (e[1] > 1e-3 * emax && e[2] < 0.5 * e[1]) {
            var last = spans[spans.length - 1];
            if (last && last[1] === e[0]) last[1] = e[0] + blk; else spans.push([e[0], e[0] + blk]);
        }
    });
    // the drawn sum against the parts around the handover: the same +-30 ms as "sum vs parts" there
    var hc = P.onsetMs !== null && P.onsetMs !== undefined ? jOf(P.onsetMs) : null, drawnDb = null;
    if (hc !== null) {
        var f0 = Math.floor(hc - msToS(30)), f1 = Math.floor(hc + msToS(30)), Ep = 0, Es = 0;
        for (j = f0; j < f1; j++) { var q = ((j % n) + n) % n; Ep += a[q] * a[q] + b[q] * b[q]; Es += s[q] * s[q]; }
        drawnDb = Ep > 1e-12 ? 10 * Math.log(Math.max(1e-6 * Ep, Es) / Ep) / Math.LN10 : null;
    }
    // one row per track: the same window of each member's band wave, its own scale, peak level
    var rows = A.members.map(function (R, idx) {
        var pub = srcPub(R.id), w = pub && pub.waves ? pub.waves[A.band] : null, arr = new Float64Array(n), pk = 0;
        if (w) for (j = 0; j < n; j++) { arr[j] = w[(((j + sh + P.waves.shift) % n) + n) % n]; pk = Math.max(pk, Math.abs(arr[j])); }
        return { id: R.id, name: R.name, idx: idx, w: arr, peak: pk, db: pk > 1e-6 ? 20 * Math.log(pk) / Math.LN10 : null };
    });
    picC = { serial: aSerial, P: P, n: n, vs: vs, sh: sh, a: a, b: b, s: s, m: m, spans: spans, hc: hc, jOf: jOf, drawnDb: drawnDb, rows: rows };
    return picC;
}
// fitted sines at the handover. Same note: each track's own note fitted over 40 ms (the lead's last 40
// before the compare's onset, the compare's first 40), drawn at the compare's note with the measured
// angle. An octave apart: both at the shared frequency (the lower track's 2nd harmonic), as the advice.
function phasePic(P) {
    if (phC.serial === aSerial && phC.P === P) return phC;
    var out = { serial: aSerial, P: P, ok: false };
    var ph = P.phase, la = member(A.lead), cm = member(A.compare), ln = la ? la.name : "the lead", cn = cm ? cm.name : "the compare";
    if (!ph) {
        out.why = "No handover in this beat: " + cn + " doesn't start after " + ln + "'s hit.";
        out.help = "PHASE needs one track to hand over to the other (a kick and a bass that follows it).";
    } else if (P.noNote) {
        var nn = P.noNote, hint = nn.hint ? nn.hint.charAt(0).toUpperCase() + nn.hint.slice(1) : "";
        out.why = "No phase advice: " + nn.text + ".";
        out.pitch = true;
        out.help = { falling: "The pitch hasn't settled, so there is no note to line up. Shorten the sweep, or see PITCH.",
                     varies: "The waveform differs from beat to beat, so its average has no stable phase.",
                     changes: "The phase of one repeating note means something; the average of several notes doesn't.",
                     unsteady: "Phase needs a steady tail of at least 2 cycles. Shorten the glide or pitch envelope, or see PITCH.",
                     none: hint ? "" : "Phase needs two tonal tracks: set LEAD to the kick and COMPARE to the bass." }[nn.code];
        if (hint) out.help = hint + (nn.code === "none" ? ": other sounds in this band can hide the note." : ". " + out.help);
    } else if (ph.withheld || ph.deg === null) {
        var w = ph.withheld || "no reading";
        out.why = "No phase advice: " + w + ".";
        out.pitch = /c apart/.test(w);
        out.help = /c apart/.test(w) ? (/tune/.test(ph.fix) ? "Tune first: a delay lines the notes up only for a moment, then they drift apart." : "Different notes: they drift in and out of phase, so there is no single angle.") :
            (/varies/.test(w) ? "The waveform differs from beat to beat, so its average has no stable phase." :
            (/octave/.test(w) ? "They barely interact, so phase hardly changes the sum." : "No reliable reading."));
    } else {
        // levels fitted by the analysis (P.phase.fit, group-core): same note, each track's own note over 40 ms
        // either side of the handover; an octave apart, both at the shared frequency
        var fit = ph.fit, aA = fit ? fit.a : null, aB = fit ? fit.b : null, f = ph.freq;
        if (ph.octave) out.octave = "an octave apart: drawn at the shared " + Math.round(f) + " Hz (" + ph.octave.low + "'s 2nd harmonic)";
        if (!(aA > 0) || !(aB > 0)) { out.why = "No clear fit at the handover."; out.help = "Not enough of both tracks there to draw."; }
        else { out.ok = true; out.aA = aA; out.aB = aB; out.rad = ph.deg * Math.PI / 180; out.f = f; out.deg = ph.deg; out.shiftMs = ph.shiftMs; }
    }
    phC = out;
    return out;
}
// before picture from CAPTURE BEFORE: only for the same two tracks and band
function ghost() {
    if (!fixSnap || !fixSnap.pic) return null;
    var g = fixSnap.pic;
    if (g.lead !== nameOf(A.lead) || g.compare !== nameOf(A.compare) || g.band !== A.band)
        return { hidden: "before picture hidden: it was captured for " + g.lead + " \u2192 " + g.compare + ", " + BAND_SHORT[g.band] };
    return g;
}
function capturePic() {
    var P = A.pair; if (!P || P.silent || !P.waves) return null;
    var G = wavePic(P), S = phasePic(P);
    return { lead: nameOf(A.lead), compare: nameOf(A.compare), band: A.band, t: Date.now(),
             wave: { a: new Float64Array(G.a), b: new Float64Array(G.b), s: new Float64Array(G.s), m: G.m },
             sine: S.ok ? { aA: S.aA, aB: S.aB, rad: S.rad, f: S.f } : null };
}
// pair waves still moving between analyses (beat averaging: ~90 % of a change after 10 beats)
// Judged per beat, and only between analyses at most SETTLE_GAP beats apart (while playing they are
// ~2.4 beats apart); after a longer gap (window closed, stopped) no claim is made.
var SETTLE_GAP = 6;
function settleOf(prev, cur) {
    var p = prev && prev.pair, c = cur && cur.pair, gap = prev ? cur.leadBeats - prev.leadBeats : 0;
    cur.settling = false; cur.settleD = null;
    if (!p || !c || !p.waves || !c.waves || p.lead !== c.lead || p.compare !== c.compare || p.band !== c.band || p.waves.shift !== c.waves.shift) return;
    if (gap <= 0) { cur.settling = !!prev.settling; cur.settleD = prev.settleD; return; }    // re-analysis without new beats
    if (gap > SETTLE_GAP) return;
    var d = 0, e = 0;
    for (var i = 0; i < c.waves.a.length; i++) {
        var x = c.waves.a[i] - p.waves.a[i], y = c.waves.b[i] - p.waves.b[i];
        d += x * x + y * y; e += c.waves.a[i] * c.waves.a[i] + c.waves.b[i] * c.waves.b[i];
    }
    cur.settleD = e > 1e-12 ? Math.sqrt(d / e) / gap : 0;            // change per beat
    cur.settling = cur.settleD > SETTLE_D;
}

// --- drawing helpers
// min/max per pixel column (a beat of a full-band wave has thousands of points; this keeps <= 2 per column)
function waveLine(arr, j0, j1, x, w, yc, k) {
    var cols = Math.max(1, Math.round(w)), per = (j1 - j0) / cols, n = arr.length, first = true;
    for (var c = 0; c < cols; c++) {
        var s0 = Math.floor(j0 + c * per), s1 = Math.max(s0 + 1, Math.floor(j0 + (c + 1) * per)), lo = Infinity, hi = -Infinity, iLo = 0, iHi = 0;
        for (var j = s0; j < s1; j++) { var v = arr[((j % n) + n) % n]; if (v < lo) { lo = v; iLo = j; } if (v > hi) { hi = v; iHi = j; } }
        // each extreme at its own sample's x: a column that only rises or falls draws a slope, not a step
        var i1 = Math.min(iLo, iHi), i2 = Math.max(iLo, iHi), xa = x + (i1 - j0 + 0.5) / per, xb = x + (i2 - j0 + 0.5) / per;
        var ya = yc - (iLo <= iHi ? lo : hi) * k, yb = yc - (iLo <= iHi ? hi : lo) * k;
        if (first) { mgraphics.move_to(xa, ya); first = false; } else mgraphics.line_to(xa, ya);
        if (i2 > i1) mgraphics.line_to(xb, yb);
    }
}
function strokeLine(arr, j0, j1, rc, k, col, alpha, lw) { waveLine(arr, j0, j1, rc.x, rc.w, rc.y + rc.h / 2, k); rgba(col, alpha); mgraphics.set_line_width(lw); mgraphics.stroke(); mgraphics.set_line_width(1); }
function legend(items, x, y, maxX) {
    font(false, 8.5);
    for (var i = 0; i < items.length; i++) {
        var it = items[i], w = textW(it[0]) + (it[2] ? 16 : 0);
        if (x + w > maxX) break;
        if (it[2] === "line") { rgba(it[1], it[3] || 1); mgraphics.set_line_width(it[4] || 1.5); hline(x, x + 12, y - 3); mgraphics.set_line_width(1); x += 16; }
        else if (it[2] === "box") { rgba(it[1], it[3] || 0.3); mgraphics.rectangle(x, y - 8, 12, 9); mgraphics.fill(); x += 16; }
        rgba(it[2] ? pal.label : it[1]); text(it[0], x, y); x += textW(it[0]) + 12;
    }
}
function settleText() { return A.settling ? "settling: the beat average is still moving (\u2248 90 % of a change shows after 10 beats)" : null; }

// --- WAVE
function drawWave(r, P, en) {
    var G = wavePic(P), g = ghost(), gw = g && g.wave ? g.wave : null, n = G.n;
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    var colW = Math.max(150, Math.round(r.w * (en ? 0.26 : 0.34)));
    var main = { x: r.x, y: r.y, w: r.w - colW - 12, h: en ? Math.max(70, Math.round(r.h * 0.40)) : r.h - 22 };
    var m = Math.max(G.m, gw ? gw.m : 0), k = main.h * 0.46 / m;
    var xOfJ = function (j) { return main.x + main.w * j / n; }, wx = function (ms) { return xOfJ(G.jOf(ms)); };
    // shading: overlap (compare's onset to the lead's tail), cancelling stretches
    if (P.handover && P.handover.overlapMs > 0.5 && P.onsetMs !== null) {
        var xo = wx(P.onsetMs), xt = wx(P.tailMs);
        if (xt > xo) { rgba(pal.v.warn, 0.14); mgraphics.rectangle(xo, main.y, xt - xo, main.h); mgraphics.fill(); }
    }
    G.spans.forEach(function (sp) { rgba(pal.v.bad, 0.20); mgraphics.rectangle(xOfJ(sp[0]), main.y + main.h * 0.25, xOfJ(sp[1]) - xOfJ(sp[0]), main.h * 0.5); mgraphics.fill(); });
    rgba(pal.grid); hline(main.x, main.x + main.w, Math.round(main.y + main.h / 2) + 0.5);
    hitTicks(P, G.vs, G.vs + A.beatMs, function (ms) { return main.x + main.w * (ms - G.vs) / A.beatMs; }, main.y, main.y + main.h, main.y + main.h + 9);
    if (gw) { strokeLine(gw.b, 0, n, main, k, cc, 0.28, 1); strokeLine(gw.a, 0, n, main, k, cl, 0.28, 1); strokeLine(gw.s, 0, n, main, k, pal.text, 0.25, 1.4); }
    strokeLine(G.b, 0, n, main, k, cc, 0.75, 1);
    strokeLine(G.a, 0, n, main, k, cl, 0.75, 1);
    strokeLine(G.s, 0, n, main, k, pal.text, 1, 2);
    if (P.onsetMs !== null && P.handover) { var xh = Math.round(wx(P.onsetMs)) + 0.5; rgba(pal.gridMajor); mgraphics.set_dash([2, 3]); vline(xh, main.y, main.y + main.h); mgraphics.set_dash([]); }
    if (P.handover && P.handover.overlapMs > 0.5 && P.onsetMs !== null) {
        font(true, 9); var ol = "overlap " + P.handover.overlapMs.toFixed(0) + " ms", ox = clamp(wx(P.onsetMs) + 3, main.x, main.x + main.w - textW(ol) - 6);
        backing(ox - 3, main.y + 1, textW(ol) + 6, 13); rgba(pal.v[overlapV(P) || "na"]); text(ol, ox, main.y + 11);
    }
    tip(main.x, main.y, main.w, main.h, "One scale for both tracks, so their real levels show. The bright line is their sum: where it is smaller than the parts (red tint) they cancel. Amber: overlap, from " + (cm ? cm.name : "the compare") + "'s onset to the end of " + (la ? la.name : "the lead") + "'s tail (\u221224 dB).");
    var ly = main.y + main.h + 21;
    var items = [[la ? la.name : "lead", cl, "line", 0.85, 1.2], [cm ? cm.name : "compare", cc, "line", 0.85, 1.2], ["sum", pal.text, "line", 0.95, 1.8]];
    if (gw) items.push(["faint = before (" + Math.round((Date.now() - g.t) / 1000) + " s ago)", pal.text, "line", 0.3, 1]);
    items.push(["overlap", pal.v.warn, "box", 0.3], ["cancelling", pal.v.bad, "box", 0.35]);
    var st = settleText();
    if (st) { font(true, 8.5); rgba(pal.v.warn); var sw = textW("settling\u2026"); text("settling\u2026", main.x, ly); tip(main.x, ly - 10, sw, 12, st); legend(items, main.x + sw + 12, ly, main.x + main.w); }
    else legend(items, main.x, ly, main.x + main.w);
    // text column
    var x = main.x + main.w + 12, y = r.y + 10, cw = r.x + r.w - x, yMax = r.y + (en ? main.h + 26 : r.h + 4);
    var put = function (s, bold, size, col, maxLines, lh) {
        if (y > yMax) return;
        font(bold, size); rgba(col);
        var ls = wrapLines(s, cw, Math.max(1, Math.min(maxLines, Math.floor((yMax - y) / lh) + 1)));
        for (var i = 0; i < ls.length; i++) text(ls[i], x, y + i * lh);
        y += ls.length * lh;
    };
    var hs = P.sum ? P.sum.handoverDb : null, warnSum = hs !== undefined && hs !== null && hs <= -3;
    if (P.sum && P.sum.beatDb !== null) {
        put("Sum vs parts", true, 10.5, warnSum ? pal.v.warn : pal.text, 1, 13);
        put((hs !== undefined && hs !== null ? fmtDb(hs) + " at the handover \u00b7 " : "") + fmtDb(P.sum.beatDb) + " over the beat", false, 9, pal.label, 2, 11);
        y += 5;
    }
    if (P.phase) {
        var ph = P.phase, fix = ph.fix, at = /^(.*) \((at [^)]*)\)$/.exec(fix);
        if (at) fix = at[1];
        var pq = phaseQuiet(ph);
        put("Handover \u0394\u03c6 " + (ph.deg === null ? "\u2014" : Math.round(ph.deg) + "\u00b0") + (pq ? " \u00b7 tail quiet" : ""), true, 10.5, pq ? pal.v.na : pal.v[phaseV(ph)], 1, 13);
        put("\u2192 " + (pq ? quietText() : fix), true, 9.5, pal.text, 2, 12);
        var detail = [at && !pq ? at[2] : null, ph.withheld || (ph.quiet && !pq ? "lead's tail is quiet there: phase barely matters" : null), "PHASE tab: the sines"].filter(Boolean).join(" \u00b7 ");
        put(detail, false, 9, pal.label, 2, 11);
        if (P.latency) { font(false, 9); put(latencyText(P.latency, cw, 2), false, 9, pal.v.caution, 2, 11); }
        y += 5;
    }
    var W = P.wave;
    if (W) {
        tip(x, y - 11, cw, 14, TIP.wave);
        put("wave r " + W.r.toFixed(2) + (isLayer(W) ? "" : " (kick vs bass near 0 is normal)"), true, 9.5, isLayer(W) ? pal.v[W.verdict] : pal.label, 2, 12);
        if (isLayer(W)) put("\u2192 " + W.fix, true, 9, pal.text, 2, 11);
    }
    if (g && g.hidden && y < yMax) { y += 4; put(g.hidden, false, 8.5, pal.v.na, 2, 11); }
    if (!en) return;
    // enlarged: tail zoom + correlation curve, then one row per track
    var y2 = main.y + main.h + 32, h2 = Math.max(60, Math.round(r.h * 0.24)), half = Math.round((r.w - 16) / 2);
    drawTailZoom({ x: r.x, y: y2 + 14, w: half, h: h2 - 14 }, P, G, gw, cl, cc);
    drawXcorr({ x: r.x + half + 16, y: y2 + 14, w: r.w - half - 16, h: h2 - 14 }, P);
    drawRows({ x: r.x, y: y2 + h2 + 26, w: r.w, h: r.y + r.h - (y2 + h2 + 26) }, P, G);
}
function drawTailZoom(rc, P, G, gw, cl, cc) {
    var cm = member(A.compare);
    font(true, 9); rgba(pal.label);
    if (G.hc === null) { text("TAIL ZOOM: no handover in this beat", rc.x, rc.y - 4); return; }
    var j0 = G.hc - msToS(40), j1 = G.hc + msToS(40), mz = 1e-9, n = G.n, j, q;
    for (j = Math.floor(j0); j < j1; j++) { q = ((j % n) + n) % n; mz = Math.max(mz, Math.abs(G.a[q]), Math.abs(G.b[q]), Math.abs(G.s[q]), gw ? Math.abs(gw.s[q]) : 0, gw ? Math.abs(gw.a[q]) : 0, gw ? Math.abs(gw.b[q]) : 0); }
    var zoom = G.m / mz;
    text(clip("TAIL ZOOM \u00b7 \u00b140 ms AROUND " + (cm ? cm.name.toUpperCase() : "COMPARE") + "'S ONSET" + (zoom > 1.2 ? " \u00b7 \u00d7" + zoom.toFixed(1) + " HEIGHT" : ""), rc.w), rc.x, rc.y - 4);
    rgba(pal.grid); mgraphics.rectangle(rc.x, rc.y, rc.w, rc.h); mgraphics.fill();
    var xOf = function (jj) { return rc.x + rc.w * (jj - j0) / (j1 - j0); };
    if (P.handover && P.handover.overlapMs > 0.5) { var xo = Math.max(rc.x, xOf(G.jOf(P.onsetMs))), xt = Math.min(rc.x + rc.w, xOf(G.jOf(P.tailMs))); if (xt > xo) { rgba(pal.v.warn, 0.14); mgraphics.rectangle(xo, rc.y, xt - xo, rc.h); mgraphics.fill(); } }
    G.spans.forEach(function (sp) { var a = Math.max(rc.x, xOf(sp[0])), b = Math.min(rc.x + rc.w, xOf(sp[1])); if (b > a) { rgba(pal.v.bad, 0.2); mgraphics.rectangle(a, rc.y + rc.h * 0.25, b - a, rc.h * 0.5); mgraphics.fill(); } });
    rgba(pal.gridMajor); vline(Math.round(rc.x + rc.w / 2) + 0.5, rc.y, rc.y + rc.h);
    var k = rc.h * 0.46 / mz;
    if (gw) { strokeLine(gw.b, j0, j1, rc, k, cc, 0.28, 1); strokeLine(gw.a, j0, j1, rc, k, cl, 0.28, 1); strokeLine(gw.s, j0, j1, rc, k, pal.text, 0.25, 1.4); }
    strokeLine(G.b, j0, j1, rc, k, cc, 0.85, 1.2); strokeLine(G.a, j0, j1, rc, k, cl, 0.85, 1.2); strokeLine(G.s, j0, j1, rc, k, pal.text, 0.95, 1.8);
    font(false, 8); rgba(pal.label); text("\u221240 ms", rc.x + 2, rc.y + rc.h - 3); var e = "+40 ms"; text(e, rc.x + rc.w - textW(e) - 2, rc.y + rc.h - 3);
    if (G.drawnDb !== null) { var sd = "sum vs parts here " + fmtDb(P.sum && P.sum.handoverDb !== undefined && P.sum.handoverDb !== null ? P.sum.handoverDb : G.drawnDb); font(true, 8.5); backing(rc.x + 2, rc.y + 2, textW(sd) + 6, 12); rgba(pal.text); text(sd, rc.x + 5, rc.y + 11); }
}
function drawXcorr(rc, P) {
    var W = P.wave;
    font(true, 9); rgba(pal.label); text(clip("WAVE r AGAINST SHIFT \u00b7 \u221210 TO +10 ms", rc.w), rc.x, rc.y - 4);
    rgba(pal.grid); mgraphics.rectangle(rc.x, rc.y, rc.w, rc.h); mgraphics.fill();
    if (!W || !W.curve) { font(false, 9); rgba(pal.label); text("no waveform correlation", rc.x + 6, rc.y + 16); return; }
    var N = W.curve.length, ml = W.maxLag, yOf = function (v) { return rc.y + rc.h / 2 - v * rc.h * 0.45; }, xOf = function (i) { return rc.x + rc.w * i / (N - 1); };
    rgba(pal.gridMajor); hline(rc.x, rc.x + rc.w, Math.round(yOf(0)) + 0.5); vline(Math.round(xOf(ml)) + 0.5, rc.y, rc.y + rc.h);
    [0.5, -0.5].forEach(function (v) { rgba(pal.grid); mgraphics.set_dash([2, 3]); hline(rc.x, rc.x + rc.w, Math.round(yOf(v)) + 0.5); mgraphics.set_dash([]); });
    var step = Math.max(1, Math.floor(N / rc.w));
    for (var i = 0; i < N; i += step) { if (i === 0) mgraphics.move_to(xOf(i), yOf(W.curve[i])); else mgraphics.line_to(xOf(i), yOf(W.curve[i])); }
    rgba(pal.accent, 0.95); mgraphics.set_line_width(1.5); mgraphics.stroke(); mgraphics.set_line_width(1);
    // a best shift only for layers of one sound (|r| >= 0.5, the same rule as the advice); below it the
    // largest |r| is noise and its shift would read as advice
    var lb;
    if (isLayer(W)) {
        var bi = Math.round(ml + W.lagMs / 1000 * A.waveSR), bx = xOf(bi), by = yOf(W.r);
        rgba(pal.v[W.verdict]); mgraphics.arc(bx, by, 3.5, 0, Math.PI * 2); mgraphics.fill();
        lb = "best r " + W.r.toFixed(2) + " at " + (W.lagMs >= 0 ? "+" : "") + W.lagMs.toFixed(1) + " ms \u00b7 at 0 ms " + W.r0.toFixed(2);
    } else lb = "|r| stays under 0.5: no best shift (r at 0 ms " + W.r0.toFixed(2) + ")";
    font(false, 8.5); backing(rc.x + 2, rc.y + 2, textW(lb) + 6, 12); rgba(pal.text); text(clip(lb, rc.w - 8), rc.x + 5, rc.y + 11);
    var nt = isLayer(W) ? "|r| \u2265 0.5: layers of one sound" : "not layers of one sound: no flip or delay advice; kick vs bass near 0 is normal"; rgba(pal.label); text(clip(nt, rc.w - 8), rc.x + 5, rc.y + rc.h - 3);
    tip(rc.x, rc.y, rc.w, rc.h, "How alike the two waveforms are when one is shifted (\u221210 to +10 ms). Only near \u00b11 (layers of one sound) does a flip or delay make sense; a kick and a bass that take turns sit near 0, which is normal. For them, the useful picture is the phase at the handover (PHASE).");
}
function drawRows(rc, P, G) {
    font(true, 9); rgba(pal.label);
    text(clip("TRACKS \u00b7 SAME TIME AXIS \u00b7 EACH ROW SCALED TO ITSELF \u00b7 CLICK A ROW TO COMPARE IT", rc.w), rc.x, rc.y - 4);
    var N = G.rows.length, gap = 3, minH = 18, fit = Math.max(0, Math.floor((rc.h + gap) / (minH + gap))), shown = Math.min(N, fit);
    if (shown < N && shown > 0) shown = Math.max(0, Math.floor((rc.h - 12 + gap) / (minH + gap)));
    if (!shown) { font(false, 9); rgba(pal.label); text(N + " track rows don't fit: make the window taller", rc.x, rc.y + 10); return; }
    var rh = Math.min(34, (rc.h - (shown < N ? 12 : 0) + gap) / shown - gap), y = rc.y, n = G.n;
    for (var i = 0; i < shown; i++) {
        var R = G.rows[i], col = colorOf(member(R.id), R.idx), isLead = R.id === A.lead, isCmp = R.id === A.compare;
        var row = { x: rc.x + 96, y: y, w: rc.w - 96 - 70, h: rh };
        rgba(pal.grid); mgraphics.rectangle(row.x, row.y, row.w, row.h); mgraphics.fill();
        if (isCmp || isLead) { rgba(isCmp ? pal.accent : pal.text, isCmp ? 0.8 : 0.35); mgraphics.set_line_width(1); mgraphics.rectangle(row.x + 0.5, row.y + 0.5, row.w - 1, row.h - 1); mgraphics.stroke(); }
        if (R.peak > 1e-6) strokeLine(R.w, 0, n, row, row.h * 0.45 / R.peak, col, 0.9, 1);
        font(true, 9); rgba(col); text(clip(R.name, 70), rc.x, y + rh / 2 + 3);
        font(false, 8); rgba(pal.label); var tag = isLead ? "LEAD" : (isCmp ? "COMPARE" : ""); if (tag && rh >= 24) text(tag, rc.x, y + rh / 2 + 13);
        font(false, 9); rgba(R.db === null ? pal.label : pal.text);
        var lv = R.db === null ? "silent in " + BAND_SHORT[A.band] : "peak " + fmtDb(R.db); text(clip(lv, 66), row.x + row.w + 6, y + rh / 2 + 3);
        if (!isLead && !isCmp) (function (nm) { hit(rc.x, y, rc.w, rh, function () { choose({ lead: nameOf(A.lead), compare: nm, band: A.band }); }); })(R.name);
        y += rh + gap;
    }
    if (shown < N) { font(false, 9); rgba(pal.label); text("+" + (N - shown) + " more track" + (N - shown > 1 ? "s" : "") + ": make the window taller", rc.x, y + 8); }
}

// --- PHASE
function drawPhase(r, P, en) {
    var S = phasePic(P), g = ghost(), gs = g && g.sine ? g.sine : null;
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    var colW = Math.max(160, Math.round(r.w * (en ? 0.30 : 0.36)));
    var plot = { x: r.x, y: r.y, w: r.w - colW - 12, h: (en ? Math.round(r.h * 0.55) : r.h) - 34 };
    if (!S.ok) {
        // no sines: the reason, never a picture that contradicts What to fix
        if (!(g && g.hidden)) plot.w = r.w;
        rgba(pal.grid); mgraphics.rectangle(plot.x, plot.y, plot.w, plot.h); mgraphics.fill();
        var y = plot.y + 18;
        font(true, 11); rgba(pal.v.na); y += 13 * textLines("NO PHASE PICTURE", plot.x + 12, y, plot.w - 24, 1, 13);
        font(true, 10); rgba(pal.text); y += 13 * textLines(S.why, plot.x + 12, y + 4, plot.w - 24, 2, 13) + 4;
        font(false, 9.5); rgba(pal.label); y += 12 * textLines(S.help, plot.x + 12, y + 4, plot.w - 24, 3, 12) + 6;
        if (S.pitch) {
            font(true, 9.5); var pl = "open PITCH \u203a"; rgba(pal.accent); text(pl, plot.x + 12, y + 8);
            hit(plot.x + 8, y - 4, textW(pl) + 8, 16, function () { view.waves = "pitch"; });
        }
        font(false, 8.5); rgba(pal.label);
        textLines("Sines are drawn only when Spektra gives phase advice, so this picture never contradicts What to fix.", r.x, r.y + r.h - 2 - (en ? Math.round(r.h * 0.45) : 0), r.w, 2, 11);
        if (g && g.hidden) { font(false, 8.5); rgba(pal.v.na); text(clip(g.hidden, colW), plot.x + plot.w + 12, r.y + 10); }
        return;
    }
    var T = 1000 / S.f, t0 = -1.25 * T, t1 = 1.25 * T, amp = Math.max(S.aA + S.aB, gs ? gs.aA + gs.aB : 0);
    var xOf = function (ms) { return plot.x + plot.w * (ms - t0) / (t1 - t0); }, yc = plot.y + plot.h / 2, k = plot.h * 0.46 / amp;
    rgba(pal.grid); hline(plot.x, plot.x + plot.w, Math.round(yc) + 0.5);
    for (var q = -1; q <= 1; q++) { var xq = Math.round(xOf(q * T)) + 0.5; rgba(q === 0 ? pal.gridMajor : pal.grid); vline(xq, plot.y, plot.y + plot.h); }
    font(false, 8); rgba(pal.label); text("0 = " + (cm ? cm.name : "compare") + "'s onset", xOf(0) + 3, plot.y + plot.h + 9);
    text("\u2212" + T.toFixed(1) + " ms", xOf(-T) + 3, plot.y + plot.h + 9); text("+" + T.toFixed(1) + " ms", xOf(T) + 3, plot.y + plot.h + 9);
    var sine = function (aA, aB, rad, which, col, alpha, lw) {
        var steps = Math.max(40, Math.round(plot.w / 2)), w = 2 * Math.PI * S.f / 1000;
        for (var i = 0; i <= steps; i++) {
            var t = t0 + (t1 - t0) * i / steps, v = which === 0 ? aA * Math.sin(w * t) : (which === 1 ? aB * Math.sin(w * t + rad) : aA * Math.sin(w * t) + aB * Math.sin(w * t + rad));
            if (i === 0) mgraphics.move_to(xOf(t), yc - v * k); else mgraphics.line_to(xOf(t), yc - v * k);
        }
        rgba(col, alpha); mgraphics.set_line_width(lw); mgraphics.stroke(); mgraphics.set_line_width(1);
    };
    if (gs) { sine(gs.aA, gs.aB, gs.rad, 1, cc, 0.28, 1); sine(gs.aA, gs.aB, gs.rad, 0, cl, 0.28, 1); sine(gs.aA, gs.aB, gs.rad, 2, pal.text, 0.25, 1.4); }
    sine(S.aA, S.aB, S.rad, 1, cc, 0.9, 1.4);
    sine(S.aA, S.aB, S.rad, 0, cl, 0.9, 1.4);
    sine(S.aA, S.aB, S.rad, 2, pal.text, 0.95, 2);
    // matching peaks: the lead's first peak after 0 and the compare's nearest one; the gap is the shift
    var dt = S.rad / (2 * Math.PI) * T, tA = T / 4, tB = tA - dt, v = phaseQuiet(P.phase) ? "na" : phaseV(P.phase), ya = plot.y + 12;
    rgba(cl); mgraphics.arc(xOf(tA), yc - S.aA * k, 3, 0, Math.PI * 2); mgraphics.fill();
    rgba(cc); mgraphics.arc(xOf(tB), yc - S.aB * k, 3, 0, Math.PI * 2); mgraphics.fill();
    rgba(pal.v[v]); mgraphics.set_line_width(1.5);
    vline(xOf(tA), ya - 4, ya + 4); vline(xOf(tB), ya - 4, ya + 4); hline(Math.min(xOf(tA), xOf(tB)), Math.max(xOf(tA), xOf(tB)), ya); mgraphics.set_line_width(1);
    mgraphics.set_dash([2, 2]); rgba(pal.v[v], 0.6); vline(xOf(tA), ya, yc - S.aA * k); vline(xOf(tB), ya, yc - S.aB * k); mgraphics.set_dash([]);
    font(true, 9.5); var al = Math.round(Math.abs(S.deg)) + "\u00b0 = " + Math.abs(dt).toFixed(1) + " ms";
    var ax = clamp((xOf(tA) + xOf(tB)) / 2 - textW(al) / 2, plot.x, plot.x + plot.w - textW(al)); backing(ax - 3, ya - 15, textW(al) + 6, 12); rgba(pal.v[v]); text(al, ax, ya - 5);
    tip(plot.x, plot.y, plot.w, plot.h, "Simplified: only the " + Math.round(S.f) + " Hz part of each track, at the level and phase fitted at the handover (" + (la ? la.name : "lead") + "'s last 40 ms, " + (cm ? cm.name : "compare") + "'s first 40 ms). The bright line is their sum. One delay lines up one frequency only.");
    var items = [[la ? la.name : "lead", cl, "line", 0.9, 1.4], [cm ? cm.name : "compare", cc, "line", 0.9, 1.4], ["sum", pal.text, "line", 0.95, 2]];
    if (gs) items.push(["faint = before (" + Math.round((Date.now() - g.t) / 1000) + " s ago)", pal.text, "line", 0.3, 1]);
    var ly = plot.y + plot.h + 22, st = settleText();
    if (st) { font(true, 8.5); rgba(pal.v.warn); var sw = textW("settling\u2026"); text("settling\u2026", plot.x, ly); tip(plot.x, ly - 10, sw, 12, st); legend(items, plot.x + sw + 12, ly, plot.x + plot.w); }
    else legend(items, plot.x, ly, plot.x + plot.w);
    // text column: angle, zones, advice, sum
    var x = plot.x + plot.w + 12, y = r.y + 10, cw = r.x + r.w - x;
    font(true, 10.5); rgba(pal.v[v]); text("\u0394\u03c6 " + Math.round(S.deg) + "\u00b0 at " + Math.round(S.f) + " Hz", x, y); y += 10;
    var zw = Math.min(cw, 180), zx = x, zy = y, zf = function (d) { return zx + zw * d / 180; };
    [[0, 60, "ok"], [60, 120, "warn"], [120, 180, "bad"]].forEach(function (z) { rgba(pal.v[z[2]], 0.35); mgraphics.rectangle(zf(z[0]), zy, zf(z[1]) - zf(z[0]) - 1, 6); mgraphics.fill(); });
    rgba(pal.text); var mx = zf(Math.abs(S.deg)); mgraphics.move_to(mx - 4, zy - 4); mgraphics.line_to(mx + 4, zy - 4); mgraphics.line_to(mx, zy + 2); mgraphics.close_path(); mgraphics.fill();
    font(false, 8); rgba(pal.label); text("0\u00b0", zx, zy + 15); var l60 = "60\u00b0"; text(l60, zf(60) - textW(l60) / 2, zy + 15); var l120 = "120\u00b0"; text(l120, zf(120) - textW(l120) / 2, zy + 15); var l180 = "180\u00b0"; text(l180, zf(180) - textW(l180), zy + 15);
    y = zy + 30;
    var pq = phaseQuiet(P.phase), fix = pq ? quietText() : P.phase.fix.replace(/ \(at [^)]*\)$/, "");
    font(true, 9.5); rgba(pal.text); y += 12 * textLines("\u2192 " + fix, x, y, cw, 2, 12) + 3;
    font(false, 9); rgba(pal.label);
    if (P.latency) { rgba(pal.v.caution); y += 11 * textLines(latencyText(P.latency, cw, 2), x, y, cw, 2, 11) + 3; rgba(pal.label); }
    if (S.octave) { y += 11 * textLines(S.octave, x, y, cw, 2, 11) + 3; }
    if (P.phase.quiet && !pq) { rgba(pal.v.na); y += 11 * textLines(nameOf(A.lead) + "'s tail is quiet there: phase barely matters", x, y, cw, 2, 11) + 3; }
    rgba(pal.label); y += 11 * textLines("simplified: only the " + Math.round(S.f) + " Hz part", x, y, cw, 2, 11) + 3;
    if (g && g.hidden) { rgba(pal.v.na); textLines(g.hidden, x, y + 2, cw, 2, 11); }
    if (!en) return;
    // enlarged: the real waves around the handover under the sines, for comparison
    var G = wavePic(P), rc = { x: r.x, y: plot.y + plot.h + 44, w: r.w, h: r.y + r.h - (plot.y + plot.h + 44) };
    if (rc.h > 40) drawTailZoom(rc, P, G, g && g.wave ? g.wave : null, cl, cc);
}

// ---- pitch over time (Waveforms card › PITCH): each track's pitch curve from its onset, the
// settled tail note, sweep start and settle time
var PV_LO = 25, PV_HI = 280;
// Time ticks for the PITCH, TIME-FREQ and WAVE views: 0 ms = the lead's hit (onset), then every 16th.
// fx maps ms relative to the lead's peak (the analysis' time base) to x.
function hitMs(P) { return P.leadOnsetMs !== undefined ? P.leadOnsetMs : 0; }
function hitTicks(P, t0, t1, fx, yTop, yBot, yLabel) {
    font(false, 8);
    var end = -1e9;
    for (var q = -1; q <= 4; q++) {
        var t = hitMs(P) + q * A.beatMs / 4; if (t < t0 || t > t1) continue;
        var x = Math.round(fx(t)) + 0.5;
        rgba(q === 0 ? pal.gridMajor : pal.grid); vline(x, yTop, yBot);
        if (q >= 0 && q <= 3) {
            var lb = q === 0 ? "0 ms = " + (member(A.lead) ? member(A.lead).name : "lead") + " hit" : Math.round(q * A.beatMs / 4) + " ms";
            if (q === 0 && x + 2 + textW(lb) > fx(t + A.beatMs / 4) - 4) lb = "0 ms";       // narrow plot: short form
            if (x + 2 > end) { rgba(pal.label); text(lb, x + 2, yLabel); end = x + 2 + textW(lb) + 6; }
        }
    }
}
function pvAxes(r, P) {
    var t0 = P.view ? P.view.startMs : -0.1 * A.beatMs, t1 = t0 + A.beatMs;
    return { t0: t0, t1: t1, fx: function (t) { return r.x + r.w * (t - t0) / (t1 - t0); },
             fy: function (f) { return r.y + r.h - 10 - (r.h - 10) * clamp(Math.log(f / PV_LO) / Math.log(PV_HI / PV_LO), 0, 1); } };
}
function pvGrid(r, ax, P) {
    var q, k;
    hitTicks(P, ax.t0, ax.t1, ax.fx, r.y, r.y + r.h - 10, r.y + r.h);
    font(false, 8);
    var root = A.key >= 0 ? A.key : 0;                 // octaves of the key (C without a key)
    for (k = 0; k < 6; k++) {
        var f = 440 * Math.pow(2, (12 * (k + 1) + root - 69) / 12); if (f < PV_LO || f > PV_HI) continue;
        var y = Math.round(ax.fy(f)) + 0.5; rgba(pal.grid); hline(r.x, r.x + r.w, y);
        var nm = KEY_NAMES[root] + k; rgba(pal.label); text(nm, r.x + 2, y - 2);
    }
    [50, 100, 200].forEach(function (f) { rgba(pal.label, 0.7); var lb = f + " Hz"; text(lb, r.x + r.w - textW(lb) - 2, ax.fy(f) - 2); });
}
function pvCurve(c, ax, col, dots) {
    if (!c || !c.pts.length) return;
    var i, p, started = false;
    for (i = 0; i < c.pts.length; i++) {
        p = c.pts[i]; var tt = c.offsetMs + p.ms; if (tt < ax.t0 || tt > ax.t1) continue;
        var x = ax.fx(tt), y = ax.fy(p.f);
        if (!started) { mgraphics.move_to(x, y); started = true; } else mgraphics.line_to(x, y);
    }
    rgba(col, 0.95); mgraphics.set_line_width(1.6); mgraphics.stroke(); mgraphics.set_line_width(1);
    if (dots) for (i = 0; i < c.pts.length; i++) { p = c.pts[i]; if (c.offsetMs + p.ms < ax.t0 || c.offsetMs + p.ms > ax.t1) continue; rgba(col, p.db > -30 ? 0.9 : 0.4); mgraphics.arc(ax.fx(c.offsetMs + p.ms), ax.fy(p.f), 1.6, 0, Math.PI * 2); mgraphics.fill(); }
    if (c.tail) {                                     // settled tail: thick band
        var yT = ax.fy(c.tail.f);
        rgba(col, 0.35); mgraphics.set_line_width(5);
        mgraphics.move_to(ax.fx(c.offsetMs + c.tail.fromMs), yT); mgraphics.line_to(ax.fx(c.offsetMs + c.tail.toMs), yT); mgraphics.stroke(); mgraphics.set_line_width(1);
        if (c.settleMs !== null) { rgba(col, 0.9); vline(Math.round(ax.fx(c.offsetMs + c.settleMs)) + 0.5, yT - 6, yT + 6); }
    }
}
// Times: the lead's from its hit (= 0 ms on the axis); the compare's settle time from its own onset,
// with that onset's place on the axis.
function curveText(c, falling, P, isLead) {
    var why = P.noNote ? P.noNote[isLead ? "a" : "b"] : null, note = isLead ? P.noteA : P.noteB, notes = P.notes ? (isLead ? P.notes.a : P.notes.b) : null;
    if (why === "varies") return ["varies beat to beat: no steady note", null];
    if (why === "changes") return ["changes notes" + (notes ? ": " + notes.notes.slice(0, 3).map(function (x) { return x.name; }).join(" / ") : ""), "the average of several notes has no pitch of its own"];
    if (!c || c.pts.length < 3 && !c.tail) {
        var few = c && c.pts.length ? "only " + c.pts.length + (c.pts.length > 1 ? " cycles" : " cycle") + " to read" : (!isLead && P.onsetMs === null ? "doesn't start after " + nameOf(A.lead) + "'s hit" : null);
        if (note) return [(note.main ? "mostly " : "") + note.name + " " + fmtC(note.cents) + (note.main ? "" : " (one reading, no curve)"), few];
        return ["no clear cycles", P.noNote && P.noNote.hint ? P.noNote.hint : few];
    }
    var hit = hitMs(P), own = isLead ? hit : P.onsetMs, at = function (ms) { return Math.round(c.offsetMs + ms - hit); };
    var start = (isLead ? "" : "onset at " + Math.round(own - hit) + " ms, ") + "from ~" + Math.round(c.start) + " Hz";
    if (c.tail) {
        var n = SpektraGroup.noteOf(c.tail.f), st = Math.round(c.offsetMs + c.settleMs - own);
        return ["tail " + n.name + " " + fmtC(n.cents) + " (" + c.tail.f.toFixed(1) + " Hz, " + Math.floor(c.tail.cycles) + " cycles)",
                start + (isLead ? ", within 20 c at " + st + " ms" : "; within 20 c " + st + " ms later")];
    }
    var last = c.pts[c.pts.length - 1];
    return [falling ? "still falling: " + Math.round(last.f) + " Hz at " + at(last.ms) + " ms, no tail note" : "no steady tail (" + c.pts.length + " readings)", start];
}
function drawPitchView(r) {
    var P = A.pair;
    if (!P || P.silent) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing", r.x, r.y + 16); return; }
    var curves = !!(P.curveA || P.curveB), plot = { x: r.x, y: r.y, w: Math.round(r.w * 0.62), h: r.h }, ax = pvAxes(plot, P);
    var la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    if (curves) { pvGrid(plot, ax, P); pvCurve(P.curveB, ax, cc, true); pvCurve(P.curveA, ax, cl, true); }
    else {
        rgba(pal.grid); mgraphics.rectangle(plot.x, plot.y, plot.w, plot.h); mgraphics.fill();
        font(true, 10); rgba(pal.v.na);
        textLines(A.band === "full" ? "Pitch over time needs BAND Sub or Low" : "No pitch over time: no clear cycles in either track", plot.x + 12, plot.y + 22, plot.w - 24, 2, 13);
    }
    tip(plot.x, plot.y, plot.w, plot.h, TIP.pitch);
    var x = plot.x + plot.w + 12, y = r.y + 10, w = r.x + r.w - x;
    [[la, P.curveA, P.fallingA, cl, true], [cm, P.curveB, P.fallingB, cc, false]].forEach(function (e) {
        if (!e[0]) return;
        var t = curveText(e[1], e[2], P, e[4]);
        font(true, 10.5); rgba(e[3]); text(clip(e[0].name, w), x, y);
        font(true, 9.5); rgba((e[4] ? P.noteA : P.noteB) ? pal.text : pal.v.warn); var n1 = textLines(t[0], x, y + 13, w, 2, 11);
        var room = Math.max(1, Math.min(2, Math.floor((r.y + r.h + 4 - (y + 13 + n1 * 11)) / 11) + 1));
        font(false, 9); rgba(pal.label); var n2 = t[1] ? textLines(t[1], x, y + 13 + n1 * 11, w, room, 11) : 0;
        y += 13 + (n1 + n2) * 11 + 8;
    });
    if (P.tuning && y + 4 < r.y + r.h) { font(false, 9); rgba(pal.v[tuneV(P)]); textLines(tuneJudged() ? (curves ? "tuning and phase use these tail notes: " : "tuning uses these notes: ") + Math.abs(P.tuning.centsApart).toFixed(0) + " c apart" : "tuning not judged: " + (P.varies || []).join(" + ") + " varies beat to beat", x, y, w, 2, 11); }
}

// ---- time-frequency (Clash card › TIME-FREQ): computed only while shown, once per analysis
var TF_LEVELS = [-30, -24, -18, -12, -6];
function tfFor(P) {
    if (P.tf || !P.view) return P.tf;
    P.tf = { a: SpektraGroup.timeFreq(P.view.a, A.waveSR, 2.5), b: SpektraGroup.timeFreq(P.view.b, A.waveSR, 2.5) };
    var mx = Math.max(P.tf.a.peak, P.tf.b.peak);       // one scale for both tracks
    [P.tf.a, P.tf.b].forEach(function (T) { var off = 10 * Math.log(T.peak / mx) / Math.LN10; for (var i = 0; i < T.data.length; i++) T.data[i] += off; });
    return P.tf;
}
function tfLayer(T, ax, r, col) {
    var bh = (r.h - 10) / T.bins, fw = r.w / T.frames, L, b, fr;
    for (L = 0; L < TF_LEVELS.length; L++) {          // one path per level: runs of frames at or above it
        var lv = TF_LEVELS[L], any = false;
        for (b = 0; b < T.bins; b++) {
            var y = r.y + r.h - 10 - (b + 1) * bh, run = -1;
            for (fr = 0; fr <= T.frames; fr++) {
                var on = fr < T.frames && T.data[fr * T.bins + b] >= lv;
                if (on && run < 0) run = fr;
                if (!on && run >= 0) { mgraphics.rectangle(r.x + run * fw, y, (fr - run) * fw, bh + 0.5); any = true; run = -1; }
            }
        }
        if (any) { rgba(col, 0.16); mgraphics.fill(); }
    }
}
function drawTF(r) {
    var P = A.pair;
    if (!P || P.silent || !P.view) { font(false, 10); rgba(pal.label); text("Pick two tracks that are playing", r.x, r.y + 16); return; }
    var T = tfFor(P), la = member(A.lead), cm = member(A.compare), cl = colorOf(la, memberIndex(A.lead)), cc = colorOf(cm, memberIndex(A.compare));
    var plot = { x: r.x + 22, y: r.y, w: r.w - 22, h: r.h - 12 };
    var ax = { t0: P.view.startMs, t1: P.view.startMs + A.beatMs };
    ax.fx = function (t) { return plot.x + plot.w * (t - ax.t0) / (ax.t1 - ax.t0); };
    ax.fy = function (f) { return plot.y + plot.h - 10 - (plot.h - 10) * clamp(Math.log(f / T.a.freqs[0]) / Math.log(T.a.freqs[T.a.bins - 1] / T.a.freqs[0]), 0, 1); };
    tfLayer(T.b, ax, plot, cc); tfLayer(T.a, ax, plot, cl);
    hitTicks(P, ax.t0, ax.t1, ax.fx, plot.y, plot.y + plot.h - 10, plot.y + plot.h);
    font(false, 8);
    [30, 50, 100, 200].forEach(function (f) { var y = Math.round(ax.fy(f)) + 0.5; rgba(pal.grid); hline(plot.x, plot.x + plot.w, y); rgba(pal.label); text(String(f), r.x, y + 3); });
    // measured pitch curves on top, so the picture and the numbers can be compared
    [[P.curveB, cc], [P.curveA, cl]].forEach(function (e) {
        var c = e[0]; if (!c || !c.pts.length) return;
        var st = false;
        for (var i = 0; i < c.pts.length; i++) {
            var tt = c.offsetMs + c.pts[i].ms; if (tt < ax.t0 || tt > ax.t1) continue;
            var x = ax.fx(tt), y = ax.fy(c.pts[i].f); if (!st) { mgraphics.move_to(x, y); st = true; } else mgraphics.line_to(x, y);
        }
        rgba(pal.text, 0.85); mgraphics.set_line_width(1.2); mgraphics.stroke(); mgraphics.set_line_width(1);
    });
    font(false, 8.5); var lx = plot.x + 2, items = [[la ? la.name : "lead", cl], [cm ? cm.name : "compare", cc], ["line = measured pitch", pal.text]];
    for (var i = 0; i < items.length; i++) { rgba(items[i][1]); text(items[i][0], lx, r.y + r.h); lx += textW(items[i][0]) + 12; }
    var nt = "Hz \u00b7 " + TF_LEVELS[0] + " to 0 dB"; rgba(pal.label); text(nt, r.x + r.w - textW(nt), r.y + r.h);
    tip(plot.x, plot.y, plot.w, plot.h, TIP.tf);
}

// ---- what to fix (1.2.0): the group's problems worst first, each with value, target and one fix;
// "capture" stores the readings so each row shows before -> now and fixed problems stay listed.
var fixSnap = null;
function fmtVal(kind, v) {
    if (v === undefined || v === null) return "\u2014";
    var x = v.value;
    if (kind === "wave") return x.toFixed(2);
    if (kind === "headroom") return (x >= 0 ? "+" : "\u2212") + Math.abs(x).toFixed(1) + " dBFS";
    if (kind === "clash") return x.toFixed(1) + " dB";
    if (kind === "mono") return (x >= 0 ? "+" : "\u2212") + Math.abs(Math.round(x)) + " dB S/M";
    return Math.round(x) + (v.unit === "ms" ? " ms" : (v.unit === "c" ? " c" : v.unit));
}
// Headroom is a reading, never a problem (1.2.1): it assumes faders at 0 dB and nothing after Spektra.
function sdb(x) { return (x >= 0 ? "+" : "\u2212") + Math.abs(x).toFixed(1); }
function headroomText(H, was) {
    if (!H) return "Headroom: no data yet";
    var s = "Headroom (faders at 0 dB, nothing after Spektra): together \u2248 " + sdb(H.estDb) + " dBFS, a low estimate" + (was !== undefined ? " (before " + sdb(was.value) + ")" : "");
    if (H.peaks.length) s += " \u00b7 track peaks " + H.peaks.slice(0, 3).map(function (p) { return p.name + " " + sdb(p.peakDb); }).join(", ");
    if (H.boundDb !== null) s += " \u00b7 if every peak met " + sdb(H.boundDb);
    if (H.missing.length) s += " \u00b7 update Spektra on " + H.missing.join(" + ") + " (1.2.0+) for its peak";
    return s + ". Check the master's peak meter: \u22126 to \u22123 dBFS while mixing (rule of thumb)." + (H.lowerAllDb > 0 ? " If it reads higher, lower every track by the same amount (\u2248 \u2212" + H.lowerAllDb + " dB here), not just one." : "");
}
var HEADROOM_TIP = "Spektra can't see the master. Track peaks are measured before each track's fader; the 'together' estimate adds the tracks' beat-averaged mono waveforms (it misses content above ~4.9 kHz and anything that doesn't repeat). Faders, devices after Spektra, sends and other tracks all change what the master gets, so this is never listed as a problem. If the master's meter peaks too high, lower every track by the same amount (select them and move one fader, or the same Utility Gain on each): the sum falls by exactly that much and the balance stays.";
var CHECK_LABEL = { overlap: "overlap", tuning: "tuning", phase: "phase", wave: "layers", clash: "clash" };
// skipped checks grouped by reason: "tuning, phase, layers (Bass varies beat to beat)"
function skippedText(cv) {
    var by = {}, order = [];
    cv.skipped.forEach(function (k) { if (!by[k.reason]) { by[k.reason] = []; order.push(k.reason); } by[k.reason].push(CHECK_LABEL[k.kind]); });
    return order.map(function (r) { return by[r].join(", ") + " (" + r + ")"; }).join("; ");
}
function judgedText(cv) { return cv.judged.map(function (k) { return CHECK_LABEL[k]; }).join(", "); }
function coverageText(cv) {
    if (!cv) return "";
    var s = cv.pair ? (cv.judged.length ? "Checked " + cv.pair + ": " + judgedText(cv) : "Nothing checked for " + cv.pair) : "No pair to check";
    if (cv.skipped.length) s += " \u00b7 not judged: " + skippedText(cv);
    s += " \u00b7 mono sub on " + cv.monoTracks + (cv.monoTracks === 1 ? " track" : " tracks") + " with sub";
    if (cv.monoSkipped.length) s += " (" + cv.monoSkipped.join(", ") + ")";
    return s + " \u00b7 other pairs: correlation matrix";
}
function checkOf(cv, key) { if (!cv) return null; for (var i = 0; i < cv.checks.length; i++) if (cv.checks[i].key === key) return cv.checks[i]; return null; }
function othersText(cv) {
    if (!cv || !cv.otherLoudPairs.length) return null;
    return "Also loud together in the same range (matrix): " + cv.otherLoudPairs.slice(0, 3).map(function (o) { return o.a + " / " + o.b; }).join(", ") + (cv.otherLoudPairs.length > 3 ? " +" + (cv.otherLoudPairs.length - 3) : "") + ". Select a pair to check it.";
}
// pair checks depend on the band; mono (below 120 Hz) and headroom don't
var PAIR_KIND = { overlap: 1, tuning: 1, phase: 1, wave: 1, clash: 1 };
function snapComparable(kind) { return !fixSnap || !PAIR_KIND[kind] || fixSnap.band === A.band; }
function toggleCapture() {
    if (fixSnap) { fixSnap = null; return; }
    fixSnap = { t: Date.now(), band: A.band, values: SpektraGroup.fixValues(A), problems: (A.fix || []).map(function (p) { return { key: p.key, kind: p.kind, title: p.title, value: p.value }; }), pic: capturePic() };
}
function drawFix(r0) {
    var F = A.fix || [], H = A.headroom, now = Date.now();
    var cv = A.coverage;
    var all = cv && cv.allJudged;
    // the tab already says WHAT TO FIX: the title is the result (1.3.0; the long form ran under the tabs)
    var r = panel(r0, (F.length ? F.length + (F.length === 1 ? " PROBLEM" : " PROBLEMS") + ", WORST FIRST" : (all ? "NOTHING FOUND FOR THIS PAIR" : "NOTHING FOUND IN WHAT WAS CHECKED")), F.length ? F[0].severity : (all ? "ok" : "part"), 62 + tabsWidth([["fix", "WHAT TO FIX"], ["pair", "PAIR"]]));
    tabs(r0, "pair", [["fix", "WHAT TO FIX"], ["pair", "PAIR"]], 62);
    var y = r.y + 9, cur = SpektraGroup.fixValues(A), lh = 11, n;
    font(false, 8.5); rgba(pal.label);
    y += lh * textLines(coverageText(cv), r.x, y, r.w, 2, lh);
    var ot = othersText(cv);
    if (ot) { font(true, 8.5); rgba(pal.text); y += lh * textLines(ot, r.x, y, r.w, 2, lh); }
    if (A.pair && A.pair.latency && !A.pair.silent) { font(true, 8.5); rgba(pal.v.caution); y += lh * textLines(latencyText(A.pair.latency, r.w, 2), r.x, y, r.w, 2, lh); }
    y += 5;
    var hl = headroomText(H, fixSnap ? fixSnap.values["headroom|group"] : undefined);
    var bottom = r.y + r.h - 4 - 4 * lh, rowH = 27, shown = 0, keys = {};
    F.forEach(function (p) { keys[p.key] = 1; });
    // captured problems not listed now each need a line: if everything doesn't fit, problem rows drop
    // their fix line (it stays on hover) so no row is hidden
    var stale = fixSnap ? fixSnap.problems.filter(function (q) { return !keys[q.key]; }).length : 0;
    if (F.length * rowH + stale * 13 > bottom + 4 - y) rowH = 15;
    for (var i = 0; i < F.length && y + rowH <= bottom + 4; i++, shown++) {
        var p = F[i], col = pal.v[p.severity], was = fixSnap && snapComparable(p.kind) ? fixSnap.values[p.key] : undefined;
        rgba(col); mgraphics.arc(r.x + 4, y - 3.5, 3.5, 0, Math.PI * 2); mgraphics.fill();
        var val = p.value + (was !== undefined ? "  (before " + fmtVal(p.kind, was) + ")" : "");
        font(true, 10); var vw = Math.min(textW(val), r.w * 0.5);
        rgba(col); text(clip(val, r.w * 0.5), r.x + r.w - vw, y);
        rgba(pal.text); text(clip(p.title, r.w - vw - 24), r.x + 12, y);
        if (rowH > 15) { font(false, 9); rgba(pal.label); text(clip("target " + p.target + "  \u2192  " + p.short, r.w - 12), r.x + 12, y + 12); }
        tip(r.x, y - 10, r.w, rowH - 2, p.title + ": " + p.value + " (target " + p.target + ")\nFix: " + p.fix + (p.note ? "\n" + p.note : "") + (p.latency ? "\n" + p.latency : ""));
        y += rowH;
    }
    if (F.length > shown) { font(false, 9); rgba(pal.label); text("+" + (F.length - shown) + " more: make the window taller", r.x + 12, y - 8); y += 6; }
    if (fixSnap) {                                       // problems at capture that aren't listed now
        fixSnap.problems.forEach(function (q) {
            if (keys[q.key] || y + 13 > bottom + 4) return;
            var c = checkOf(cv, q.key), before = fmtVal(q.kind, fixSnap.values[q.key]), same = snapComparable(q.kind);
            if (same && c && ((c.judged && c.ok) || c.nosub)) {  // fixed: the same check, judged now, within target (1.4.1: or no sub left)
                font(true, 9.5); rgba(pal.v.ok);
                text(clip("\u2713 " + q.title + ": " + before + " \u2192 " + (c.nosub ? "no sub left" : fmtVal(q.kind, cur[q.key])) + " (fixed)", r.w - 12), r.x + 12, y);
            } else {
                var why = !same ? "switch to " + BAND_SHORT[fixSnap.band] : (c ? c.reason : (q.kind === "mono" ? q.key.split("|")[1] + " is not in the group now" : "select " + q.key.split("|")[1]));
                font(false, 9.5); rgba(pal.v.na);
                text(clip("\u00b7 " + q.title + ": " + before + " \u2192 not checked now (" + why + ")", r.w - 12), r.x + 12, y);
            }
            y += 13;
        });
    }
    if (!F.length && !fixSnap) {
        if (all) { font(true, 10.5); rgba(pal.v.ok); text("Nothing to fix for " + cv.pair + " or the mono sub", r.x, y + 2); }
        else {
            font(true, 10); rgba(pal.text);
            textLines("No problem in the checks that ran" + (cv && cv.skipped.length ? "; not judged: " + skippedText(cv) : "") + ".", r.x, y + 2, r.w, 3, 12);
        }
    }
    // headroom: a neutral reading at the bottom (never a problem, never fixed)
    font(false, 8.5); rgba(pal.label);
    var hy = r.y + r.h - 8 - 4 * lh;
    n = textLines(hl, r.x, hy, r.w - 4, 4, lh);
    tip(r.x, hy - 9, r.w, n * lh + 2, HEADROOM_TIP);
    // capture button (bottom right)
    font(true, 8.5);
    var lab = fixSnap ? "BEFORE (" + BAND_SHORT[fixSnap.band] + "): " + Math.round((now - fixSnap.t) / 1000) + " s ago \u00b7 CLEAR" : "\u25c9 CAPTURE BEFORE", bw = textW(lab) + 12, bx = r.x + r.w - bw, by = r.y + r.h - 10;
    rgba(pal.accent, 0.16); mgraphics.rectangle_rounded(bx, by, bw, 15, 4, 4); mgraphics.fill();
    rgba(pal.accent); text(lab, bx + 6, by + 11);
    hit(bx, by, bw, 15, toggleCapture);
    tip(bx, by, bw, 15, "Capture the current readings, change one thing, then read each row's before value. Problems that are gone are listed as fixed.");
}

// ---- pair card
function drawPair(r0) {
    if (view.pair === "fix" && A.fix) { drawFix(r0); return; }
    var P = A.pair, la = member(A.lead), cm = member(A.compare);
    var r = panel(r0, "PAIR \u00b7 " + (la ? la.name.toUpperCase() : "\u2014") + "  \u2192  " + (cm ? cm.name.toUpperCase() : "\u2014"), P ? P.verdict : null, (P ? 62 : 12) + tabsWidth([["fix", "WHAT TO FIX"], ["pair", "PAIR"]]));
    if (A.fix) tabs(r0, "pair", [["fix", "WHAT TO FIX"], ["pair", "PAIR"]], P ? 62 : 12);
    if (!P || P.silent) {
        var q = [la, cm].filter(function (m) { return m && !m.active; })[0];
        font(false, 10); rgba(pal.label);
        text(!q ? "One of the two is silent in this band" : q.name + (q.playing && A.band !== "full" ? " has nothing " + (A.band === "sub" ? "below 120 Hz" : "below 250 Hz") + " (it is playing)" : " is silent"), r.x, r.y + 16);
        return;
    }
    var rows = [], nA = P.notes && P.notes.a, nB = P.notes && P.notes.b;
    rows.push(["Envelopes", "envelope r " + P.envR.toFixed(2) + " \u00b7 " + P.relation + " \u00b7 both loud " + P.coOccMs.toFixed(0) + " ms/beat", null, TIP.env]);
    if (P.handover) rows.push(["Handover", P.handover.overlapMs > 0.5 ? P.handover.overlapMs.toFixed(0) + " ms overlap" : "clean", P.handover.verdict]);
    rows.push(["Under the lead", P.duckDb.toFixed(1) + " dB dip \u00b7 " + Math.round(P.recovery * 100) + "% back a 16th later", null]);
    var NO_NOTE = { falling: "still falling", varies: "varies beat to beat", unsteady: "no steady note", none: "no clear cycles" };
    var pitchOf = function (note, n, why) {
        if (n && why === "changes") return n.notes.slice(0, 3).map(function (x) { return x.name; }).join(" / ") + " (changes)";
        if (!note) return NO_NOTE[why] || "\u2014";
        return (note.main ? "mostly " : "") + note.name + " " + fmtC(note.cents);
    };
    if (P.noteA || P.noteB || P.noNote) {
        var pv = P.tuning ? tuneV(P) : ((nA && nA.changes && !(P.noteA && P.noteA.main)) || (nB && nB.changes && !(P.noteB && P.noteB.main)) ? "warn" : null);
        rows.push(["Pitch", pitchOf(P.noteA, nA, P.noNote && P.noNote.a) + "  /  " + pitchOf(P.noteB, nB, P.noNote && P.noNote.b) + (P.tuning ? "  \u00b7  " + Math.abs(P.tuning.centsApart).toFixed(0) + " c apart" : ""), pv,
            noteTip(la, nA, P.noteA) + "\n" + noteTip(cm, nB, P.noteB) + "\n" + TIP.pitch]);
    }
    if (P.latency) rows.push(["Latency", P.latency.short, "caution", P.latency.note + "\nThis concerns Handover, phase and the delay advice."]);
    var old = [la, cm].filter(function (m) { return m && m.minor !== undefined && m.minor < 2; });
    if (old.length) rows.push(["Notes", "update Spektra on " + old.map(function (m) { return m.name; }).join(" + ") + " (1.0.6+) to check note changes", null]);
    if (P.phase) rows.push(["Handover phase", (P.phase.deg === null ? P.phase.withheld : Math.round(P.phase.deg) + "\u00b0") + " \u2192 " + (phaseQuiet(P.phase) ? quietText() : P.phase.fix), phaseV(P.phase)]);
    if (P.phase && P.phase.h2) {
        var h2 = P.phase.h2;
        rows.push(["2nd harmonic", h2.weak ? (h2.residue ? h2.weak + "'s 2nd harmonic (" + Math.round(h2.weakDb) + " dB) is mostly its short decay, not a real harmonic: fundamental only" : h2.weak + " has little 2nd harmonic (" + Math.round(h2.weakDb) + " dB): fundamental only") :
            Math.round(h2.deg) + "\u00b0 now" + (h2.effect === "same" ? ", no move suggested" : " \u2192 " + Math.round(h2.afterDeg) + "\u00b0 after the move: " + (h2.effect === "helps" ? "helps there too" : (h2.effect === "hurts" ? "worse there, a trade-off" : "about the same"))) + " (" + Math.round(h2.freq) + " Hz)",
            h2.effect === "hurts" ? "warn" : null]);
    }
    if (P.sum && P.sum.beatDb !== null) rows.push(["Sum vs parts", "beat " + fmtDb(P.sum.beatDb) + (P.sum.handoverDb !== undefined && P.sum.handoverDb !== null ? " \u00b7 handover " + fmtDb(P.sum.handoverDb) : ""),
        P.sum.handoverDb !== undefined && P.sum.handoverDb !== null && P.sum.handoverDb <= -3 ? "warn" : null]);
    var TR = P.transitions;
    if (TR && TR.list.length) rows.push(["Transitions", TR.list.length + " in the beat \u00b7 worst " + trText(TR.worst), TR.worst.verdict,
        TR.list.map(trText).join("\n")]);
    var ak = P.attack, old3 = [la, cm].filter(function (m) { return m && m.minor !== undefined && m.minor < 3; });
    if (old3.length) rows.push(["Attack / click", "update Spektra on " + old3.map(function (m) { return m.name; }).join(" + ") + " (1.1.0+) to see attack and click", null, TIP.attack]);
    else if (ak && (ak.a || ak.b)) rows.push(["Attack / click", akText(la, ak.a) + "  /  " + akText(cm, ak.b), null, TIP.attack]);
    if (P.varies) rows.push(["Repeats?", P.varies.join(" + ") + " varies beat to beat: readings are averages", "warn"]);
    if (P.wave) rows.push(["Waveform", "wave r " + P.wave.r.toFixed(2) + (isLayer(P.wave) ? " \u2192 " : ": ") + P.wave.fix, isLayer(P.wave) ? P.wave.verdict : null, TIP.wave]);
    var rh = Math.min(19, r.h / rows.length);
    for (var i = 0; i < rows.length; i++) {
        var y = r.y + i * rh + rh * 0.7;
        font(false, 9.5); rgba(pal.label); text(rows[i][0], r.x, y);
        font(true, 10); rgba(rows[i][2] ? pal.v[rows[i][2]] : pal.text); text(clip(rows[i][1], r.w - 100), r.x + 96, y);
        tip(r.x, y - rh * 0.7, r.w, rh, rows[i][3] || (textW(rows[i][1]) > r.w - 100 ? rows[i][0] + ": " + rows[i][1] : ""));
    }
}

function akText(m, a) {
    if (!a) return "\u2014";
    if (a.attackMs === null) return "no clear hit";
    return (a.attackMs < 1 ? "<1" : a.attackMs.toFixed(a.attackMs < 10 ? 1 : 0)) + " ms" + (a.clickDb !== null ? ", click " + (a.clickDb < -40 ? "none" : fmtDb(a.clickDb).replace(" dB", "") + " dB") : "");
}
function trText(T) {
    if (!T) return "\u2014";
    var s = T.from + " \u2192 " + T.to + ": ";
    if (T.kind === "same") return s + "previous note " + Math.round(T.levelDb) + " dB at the next";
    return s + (T.overlapMs > 0.5 ? T.overlapMs.toFixed(0) + " ms overlap" : "clean") + (T.sumDb !== null && T.sumDb !== undefined ? ", sum " + fmtDb(T.sumDb) : "") +
        (T.phaseDeg !== undefined ? ", \u0394\u03c6 " + Math.round(T.phaseDeg) + "\u00b0" : "");
}
function noteTip(m, n, note) {
    var nm = m ? m.name : "";
    if (m && m.minor !== undefined && m.minor < 2) return nm + ": update Spektra on " + nm + " to 1.0.6+ to check note changes";
    if (!n) return nm + ": no note readings yet";
    if (!n.notes.length) return nm + ": no clear notes at its onsets";
    var list = n.notes.map(function (x) { return x.name + " \u00d7" + x.count; }).join(", ");
    if (!n.changes) return nm + ": plays " + n.notes[0].name + " at every onset (" + n.notes[0].count + " readings)";
    return nm + ": plays " + list + (n.within ? " (changes within the beat)" : "") + (n.across ? " (changes from beat to beat)" : "") +
        (note && note.main ? ": pitch shown for the main note" : ": no single pitch (a reading would be a blend)");
}

// "+0.42", "\u22120.4", and "0.0" (no sign) when it rounds to zero
function signedR(r, dec) { var k = Math.pow(10, dec), v = Math.round(r * k) / k; return v === 0 ? (0).toFixed(dec) : (v > 0 ? "+" : "\u2212") + Math.abs(v).toFixed(dec); }
// ---- correlation matrix (click a cell to pick the pair)
function drawMatrix(r0) {
    var r = panel(r0, "CORRELATION MATRIX \u00b7 " + BAND_SHORT[A.band].toUpperCase() + " \u00b7 CLICK TO COMPARE", null);
    var N = A.members.length;
    if (N < 2) { font(false, 10); rgba(pal.label); text("Add another track to this group", r.x, r.y + 16); return; }
    font(false, 9); var lw = 0; A.members.forEach(function (m) { lw = Math.max(lw, textW(clipName(m.name, 12))); }); lw += 10;
    var cs = Math.min((r.w - lw) / N, (r.h - 14) / N), x0 = r.x + lw, y0 = r.y + 12;
    for (var i = 0; i < N; i++) {
        var m = A.members[i], col = colorOf(m, i);
        font(false, 9); rgba(col); text(clipName(m.name, 12), r.x, y0 + i * cs + cs / 2 + 3);
        var ab = clipName(m.name, Math.max(2, Math.floor(cs / 6))); rgba(col); text(ab, x0 + i * cs + cs / 2 - textW(ab) / 2, r.y + 6);
        for (var j = 0; j < N; j++) {
            var cx = x0 + j * cs, cy = y0 + i * cs, cell = A.matrix[i][j];
            if (!cell) { rgba(pal.grid); mgraphics.rectangle_rounded(cx + 1, cy + 1, cs - 2, cs - 2, 3, 3); mgraphics.fill(); continue; }
            var t = clamp(cell.conflict / 0.35, 0, 1);
            rgba(t > 0.05 ? mix(pal.v.warn, pal.v.bad, t) : pal.text, t > 0.05 ? 0.15 + 0.6 * t : 0.06);
            mgraphics.rectangle_rounded(cx + 1, cy + 1, cs - 2, cs - 2, 3, 3); mgraphics.fill();
            var sel = (m.id === A.lead && A.members[j].id === A.compare);
            if (sel) { rgba(pal.accent); mgraphics.set_line_width(2); mgraphics.rectangle_rounded(cx + 1.5, cy + 1.5, cs - 3, cs - 3, 3, 3); mgraphics.stroke(); mgraphics.set_line_width(1); }
            if (cs >= 22) { font(true, Math.min(10, cs * 0.3)); var s = signedR(cell.r, cs >= 34 ? 2 : 1); rgba(pal.text, 0.9); text(s, cx + cs / 2 - textW(s) / 2, cy + cs / 2 + 3.5); }
            (function (a, b) { hit(cx, cy, cs, cs, function () { choose({ lead: a, compare: b, band: A.band }); }); })(m.name, A.members[j].name);
        }
    }
    font(false, 8.5); rgba(pal.label);
    var lx = x0 + N * cs + 10;
    if (lx < r.x + r.w - 90) {
        text("number = envelope r", lx, y0 + 10);
        text("\u2212 take turns, + together", lx, y0 + 22);
        rgba(pal.v.bad); text("red = loud together", lx, y0 + 38);
        rgba(pal.label); text("in the same range", lx, y0 + 50);
    }
}

// ---- mono below 120 Hz
function drawMono(r0) {
    var r = panel(r0, "MONO BELOW 120 Hz", A.mono.verdict), N = A.members.length, rh = Math.min(18, r.h / Math.max(1, N));
    var bx = r.x + 96, bw = r.w - 96 - 104;
    for (var i = 0; i < N; i++) {
        var R = A.members[i], y = r.y + i * rh + rh / 2, col = colorOf(R, i);
        rgba(col); mgraphics.arc(r.x + 4, y, 3.5, 0, Math.PI * 2); mgraphics.fill();
        font(false, 9.5); rgba(pal.text); text(clip(R.name, 80), r.x + 12, y + 3.5);
        rgba(pal.grid); mgraphics.rectangle_rounded(bx, y - 3, bw, 6, 3, 3); mgraphics.fill();
        rgba(pal.gridMajor); vline(Math.round(bx + bw * (20 / 46)) + 0.5, y - 6, y + 6);
        var s;
        if (!R.mono.hasSub) s = "no sub";
        else {
            var fr = clamp((R.mono.sideToMid + 40) / 46, 0, 1);
            rgba(pal.v[R.mono.verdict], 0.85); mgraphics.rectangle_rounded(bx, y - 3, Math.max(3, bw * fr), 6, 3, 3); mgraphics.fill();
            s = R.mono.sideToMid > -60 ? Math.round(R.mono.sideToMid) + " dB S/M" : "mono (S/M < \u221260 dB)";
        }
        font(false, 9); rgba(R.mono.hasSub ? pal.v[R.mono.verdict] : pal.label); text(s, bx + bw + 8, y + 3.5);
        tip(r.x, y - rh / 2, r.w, rh, TIP.mono);
    }
}

// ---- sections: last 32 bars per member + compare's clearance under the lead
function drawSections(r0) {
    var cm = member(A.compare), la = member(A.lead);
    var r = panel(r0, "SECTIONS \u00b7 LAST 32 BARS \u00b7 LINE = " + (cm ? cm.name.toUpperCase() : "COMPARE") + " CLEARANCE UNDER " + (la ? la.name.toUpperCase() : "LEAD"), null), bars = A.bars;
    if (!bars.length) return;
    var N = A.members.length, n = 32, lw = 80, cw = (r.w - lw) / n, rowH = (r.h - 14) / (N + 1), first = bars[bars.length - 1].bar - n + 1;
    for (var i = 0; i < N; i++) {
        var m = A.members[i], y = r.y + i * rowH, col = colorOf(m, i);
        font(false, 8.5); rgba(col); text(clip(m.name, lw - 8), r.x, y + rowH / 2 + 3);
        for (var j = 0; j < bars.length; j++) {
            var c = bars[j].bar - first, lv = bars[j].lv[m.id];
            if (lv === undefined || c < 0) continue;
            var t = clamp((lv + 55) / 40, 0, 1);
            if (t <= 0) continue;
            rgba(col, 0.12 + 0.8 * t); mgraphics.rectangle(r.x + lw + c * cw + 1, y + 1, cw - 2, rowH - 2); mgraphics.fill();
        }
    }
    var ly = r.y + N * rowH, lh = rowH;
    rgba(pal.grid); mgraphics.rectangle(r.x + lw, ly, r.w - lw, lh); mgraphics.fill();
    var started = false;
    for (j = 0; j < bars.length; j++) {
        var c2 = bars[j].bar - first, pv = bars[j].clear;
        if (c2 < 0 || pv === undefined) { started = false; continue; }
        var px = r.x + lw + (c2 + 0.5) * cw, py = ly + lh - lh * clamp(pv / 30, 0, 1);
        if (!started) { mgraphics.move_to(px, py); started = true; } else mgraphics.line_to(px, py);
    }
    rgba(colorOf(cm, memberIndex(A.compare))); mgraphics.set_line_width(1.5); mgraphics.stroke(); mgraphics.set_line_width(1);
    font(false, 8.5); rgba(pal.label); text("clearance", r.x, ly + lh / 2 + 3);
    for (j = 0; j < n; j += 4) { if (first + j + 1 < 1) continue; text(String(first + j + 1), r.x + lw + j * cw + 2, r.y + r.h); }
    rgba(pal.accent); mgraphics.rectangle(r.x + lw + (n - 1) * cw, r.y, 2, r.h - 14); mgraphics.fill();
}

// ---- compact (device strip): this track vs the lead
function drawCompact(W, H) {
    if (A.fix) { drawCompactFix(W, H); return; }
    var gw = Math.round(W * 0.64), P = A.pair;
    drawGroove({ x: 4, y: 16, w: gw - 8, h: H - 20 }, false);
    var la = member(A.lead), cm = member(A.compare);
    font(true, 8.5); rgba(pal.label);
    text(clip((la ? la.name : "\u2014") + " \u2192 " + (cm ? cm.name : "\u2014") + " \u00b7 " + BAND_SHORT[A.band], gw - 10), 6, 11);
    var x = gw + 2, y = 4, items = [];
    if (P && !P.silent) {
        if (P.handover) items.push(["OVERLAP", P.handover.overlapMs.toFixed(0) + " ms", P.handover.verdict]);
        items.push(["ENVELOPE r", P.envR.toFixed(2) + " " + P.relation, "ok"]);
        if (P.tuning) items.push(["PITCH", Math.abs(P.tuning.centsApart).toFixed(0) + " c apart" + (tuneJudged() ? "" : " (not judged)"), tuneV(P)]);
        // layers with no note: the waveform advice, not "phase n/a"
        if (P.phase && !(P.noNote && isLayer(P.wave))) items.push(["PHASE", P.phase.deg === null ? [P.phase.fix.replace("no phase advice: ", "n/a: ")] : (phaseQuiet(P.phase) ? [Math.round(P.phase.deg) + "\u00b0, tail quiet: doesn't matter now", Math.round(P.phase.deg) + "\u00b0, tail quiet", "tail quiet"] : (P.phase.verdict === "ok" ? [Math.round(P.phase.deg) + "\u00b0 in phase"] : phaseShort(P.phase))), phaseV(P.phase)]);
        else if (isLayer(P.wave)) items.push(["WAVE r", P.wave.r.toFixed(2) + " " + P.wave.fix, P.wave.verdict]);
    }
    var me = src.self ? member(src.self) : null;
    if (me) items.push(["MONO SUB", me.mono.hasSub ? (me.mono.verdict === "ok" ? "mono" : Math.round(me.mono.sideToMid) + " dB S/M") : "no sub", me.mono.verdict]);
    items = items.slice(0, 4);
    var h = (H - 8) / Math.max(1, items.length);
    for (var i = 0; i < items.length; i++) {
        var it = items[i], yy = y + i * h;
        rgba(pal.v[it[2]], 0.14); mgraphics.rectangle_rounded(x, yy, W - x - 4, h - 4, 5, 5); mgraphics.fill();
        font(true, 7.5); rgba(pal.v[it[2]]); text(it[0], x + 5, yy + 11);
        font(false, 8.5); rgba(pal.text); text(typeof it[1] === "string" ? clip(it[1], W - x - 14) : fitFirst(it[1], W - x - 14), x + 5, yy + h - 9);
    }
}

// 1.2.0 strip: the groove on the left, the top problem on the right (one about this track first)
function drawCompactFix(W, H) {
    var gw = Math.round(W * 0.55);
    drawGroove({ x: 4, y: 16, w: gw - 8, h: H - 20 }, false);
    var la = member(A.lead), cm = member(A.compare), me = src.self ? member(src.self) : null, F = A.fix || [];
    font(true, 8.5); rgba(pal.label);
    text(clip((la ? la.name : "\u2014") + " \u2192 " + (cm ? cm.name : "\u2014") + " \u00b7 " + BAND_SHORT[A.band], gw - 10), 6, 11);
    var top = null, i;
    for (i = 0; i < F.length && !top; i++) if (me && F[i].tracks.indexOf(me.name) >= 0) top = F[i];
    var mine = !!top;
    if (!top && F.length) top = F[0];
    var cv = A.coverage, all = !top && cv && cv.allJudged;
    var x = gw + 2, w = W - x - 4, y = 4, h = H - 8, v = top ? top.severity : (all ? "ok" : "part");
    rgba(pal.v[v], 0.13); mgraphics.rectangle_rounded(x, y, w, h, 6, 6); mgraphics.fill();
    var tx = x + 7, tw = w - 14, yy = y + 13;
    font(true, 7.5); rgba(pal.v[v]);
    text(top ? (mine ? "TOP PROBLEM" : "TOP PROBLEM IN GROUP " + (src.group || "")) : (all ? "NOTHING TO FIX" : "NOTHING FOUND, PARTLY CHECKED"), tx, yy);
    if (!top) {
        var yb = y + h - 4, ly = yy + 15, put = function (str, bold, size, col, maxL, lh) {
            if (ly > yb) return;
            font(bold, size); rgba(col);
            ly += lh * textLines(str, tx, ly, tw, Math.max(1, Math.min(maxL, Math.floor((yb - ly) / lh) + 1)), lh) + 3;
        };
        if (!cv || !cv.pair) put("No pair selected", true, 8.5, pal.text, 1, 11);
        else {
            put(cv.pair + ": " + (cv.judged.length ? judgedText(cv) + " OK" : "nothing judged"), true, 8.5, pal.text, 2, 11);
            if (cv.skipped.length) put("Not judged: " + skippedText(cv), false, 8.5, pal.text, 3, 11);
        }
        put("Mono sub OK on " + (cv ? cv.monoTracks : 0) + " with sub", false, 8, pal.label, 1, 10);
        put(cv && cv.otherLoudPairs.length ? cv.otherLoudPairs[0].a + " / " + cv.otherLoudPairs[0].b + " loud together: see the matrix in \u2922 Group" : "Other pairs: correlation matrix in \u2922 Group", false, 8, pal.label, 2, 10);
        return;
    }
    font(true, 9.5); rgba(pal.text); yy += 14;
    yy += 12 * textLines(top.title, tx, yy, tw, 2, 12);
    font(true, 9); rgba(pal.v[v]); text(clip(top.value, tw), tx, yy + 1);
    font(false, 8); rgba(pal.label); text(clip("target " + top.target, tw), tx, yy + 12); yy += 11;
    font(false, 8.5); rgba(pal.text); yy += 14;
    var rest = Math.max(1, Math.floor((y + h - 14 - yy) / 11) + 1);
    var lt = top.latency && rest > 1 && A.pair.latency;
    textLines("\u2192 " + top.short, tx, yy, tw, lt ? rest - 1 : rest, 11);
    if (lt) { font(true, 7.5); rgba(pal.v.caution); text(clip(lt.brief, tw), tx, y + h - (F.length > 1 ? 15 : 5)); }
    if (F.length > 1) { font(false, 7.5); rgba(pal.label); text("+" + (F.length - 1) + " more in \u2922 Group", tx, y + h - 5); }
    tip(x, y, w, h, top.title + ": " + top.value + " (target " + top.target + ")\nFix: " + top.fix + (top.note ? "\n" + top.note : "") + (top.latency ? "\n" + top.latency : ""));
}

// phase advice, longest first; every form keeps the direction (earlier / later / flip)
function phaseShort(ph) {
    var d = Math.round(ph.deg) + "\u00b0 ", f = ph.fix.replace(/ \(at .*\)$/, ""), nm = ph.track, sh = ph.shiftMs;
    var s = /^flip/.test(f) ? "flip " + nm : (sh > 0 ? nm + " " + sh.toFixed(1) + " ms later" : nm + " " + (-sh).toFixed(1) + " ms earlier");
    var t = /^flip/.test(f) ? "flip" : (sh > 0 ? "+" : "\u2212") + Math.abs(sh).toFixed(1) + " ms " + (sh > 0 ? "later" : "earlier");
    return [d + ph.fix, d + f, d + s, s, t, /^flip/.test(f) ? "flip" : (sh > 0 ? "later" : "earlier")];
}

// mockup / tests: what the last paint used (layout, cards drawn, chips, picture data, redraw counts)
function inspect() {
    var P = A && A.pair;
    if (P && !P.silent && P.waves) { wavePic(P); phasePic(P); }
    return { layout: lastLayout, latency: latencyLog.slice(), latencyNote: P && P.latency ? P.latency.note : null, drawn: drawnCards.slice(), chips: chipLog.slice(), cards: getvalueof()[3], viewsOpen: viewsOpen, enlarge: +view.enlarge, waves: view.waves,
             gate: { req: gate.st.req, paints: gate.st.paints, unasked: gate.st.unasked, errors: gate.st.errors, active: gate.active }, settling: A ? !!A.settling : null, settleD: A ? A.settleD : null,
             pair: P && !P.silent ? { overlapMs: P.handover ? P.handover.overlapMs : null, onsetMs: P.onsetMs, tailMs: P.tailMs, sum: P.sum, deg: P.phase ? P.phase.deg : null, withheld: P.phase ? P.phase.withheld || null : "no phase",
             fix: P.phase ? P.phase.fix : null, cents: P.tuning ? P.tuning.centsApart : null, tune: P.tuning ? P.tuning.verdict : null } : null,
             pic: picC.serial >= 0 ? { drawnDb: picC.drawnDb, m: picC.m, spans: picC.spans.length, a: picC.a, b: picC.b, s: picC.s, hc: picC.hc, jOf: picC.jOf, rows: picC.rows.map(function (R) { return R.name + ":" + (R.db === null ? "silent" : R.db.toFixed(1)); }) } : null,
             phase: phC.serial >= 0 ? { ok: phC.ok, why: phC.why || null, aA: phC.aA, aB: phC.aB, deg: phC.deg } : null,
             issues: issueInspect(), fixList: A && A.fix ? A.fix.map(function (f) { return f.key + ":" + f.severity; }) : [], ghost: fixSnap && fixSnap.pic ? (ghost() && ghost().hidden ? "hidden" : "shown") : "none" };
}

// ------------------------------------------------------------ mouse
// alt-click: stats line(s) for this device's views
function onclick(x, y, but, cmd, shift, capslock, option) {
    if (option) { if (big) stats(); else outlet(0, "stats"); return; }   // strip: every view of this device, via the buses
    for (var i = hits.length - 1; i >= 0; i--) {
        var h = hits[i];
        if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) { h.fn(shift ? 1 : 0); refreshedT = 0; wake(); return; }
    }
}
