/*
 * Spektra Groups: ISSUES view (1.4.0), drawn in the big Group window in place of the cards.
 * Loaded after group-ui.js (same v8ui script); the rules live in issue-board.js.
 *
 * Feeding: after each new analysis in the big window (refresh -> boardFeed), one reading per check of
 * What to fix: over / ok / not judged (with the reason). The strip view never feeds the board, and
 * nothing here runs on the audio thread. The board only listens while the Group window is open and
 * is not saved with the Set.
 * Drawing: mgraphics can't scroll, so issues are paged: tiles in entry order, packed page by page;
 * one device chain open at a time, and opening one jumps to its page. Every tile, open or folded,
 * fits the board at the smallest big window (600 x 320): an open chain's notes are cut to fit
 * (whole text on hover), its device rows never are.
 */
var board = new IssueBoard.Board();
var issuesOn = false, issuePg = 0, issueOpenId = null, issueLast = null;
var KIND_TITLE = { overlap: "Overlap", tuning: "Tuning", phase: "Handover phase", wave: "Layers", clash: "Clash", mono: "Sub not mono" };
var LIMIT = { overlap: 5, tuning: 15, phase: 60, mono: -20 };

// ------------------------------------------------------------ messages
function issues(v) { issuesOn = v === undefined ? !issuesOn : !!+v; viewsOpen = false; wake(); }     // message: issues 0/1
function issuePage(p) { issuePg = Math.max(0, p | 0); wake(); }
function issueOpen(id) { id = String(id); if (issueOpenId === id) issueOpenId = null; else { issueOpenId = id; issuePg = -1; } wake(); }   // -1: the page of the open one
function issueDismiss(id) { if (issueOpenId === String(id)) issueOpenId = null; board.dismiss(String(id)); wake(); }
function issueClearFixed() { board.clearFixed(); wake(); }
function issueSig() { return [issuesOn ? 1 : 0, issuePg, issueOpenId || "-", board.rev].join(","); }

// ------------------------------------------------------------ feeding (after a new analysis, big window only)
function maxBeats() {
    var b = 0;
    if (src) src.members.forEach(function (m) { if (m.pub && m.pub.beats > b) b = m.pub.beats; });
    return b;
}
function pctOf(s) { var m = /(\d+)\s*%/.exec(s || ""); return m ? +m[1] : null; }
function boardFeed() {
    if (!A || !A.coverage || !A.members.length) return;
    var vals = SpektraGroup.fixValues(A), fixBy = {}, P = A.pair, rs = [];
    (A.fix || []).forEach(function (p) { fixBy[p.key] = p; });
    A.coverage.checks.forEach(function (c) {
        if (!KIND_TITLE[c.kind]) return;
        var r = { kind: c.kind, key: c.key, band: A.band }, v = vals[c.key], p = fixBy[c.key];
        // 1.4.1: a playing track with no sub left is a clean bar for its "Sub not mono" issue (said as such)
        if (!c.judged && c.kind === "mono" && c.nosub) { r.state = "ok"; r.okWhy = "nosub"; r.value = null; }
        else if (!c.judged) { r.state = "na"; r.reason = c.reason || "not judged"; }
        else if (p) {
            r.state = "over"; r.sev = p.severity;
            r.value = c.kind === "clash" ? pctOf(p.value) : (v ? v.value : null);
            r.info = { title: p.title, value: p.value, target: p.target, fix: p.fix, short: p.short, note: p.note, latency: p.latency, tracks: p.tracks };
            if (c.kind === "tuning" && P && P.tuning && P.tuning.keyOffCents > 50) r.extra = "off the key";
            r.pic = issuePic(c.kind, r.value);
        } else if (c.ok) {
            r.state = "ok"; r.value = c.kind === "clash" ? null : (v ? v.value : null);
            if (c.kind === "phase" && P && phaseQuiet(P.phase)) r.okWhy = "quiet";     // passes over 60\u00b0 only because the lead's tail is quiet
        } else { r.state = "na"; r.reason = "no advice now"; }
        rs.push(r);
    });
    var bars = A.bars && A.bars.length ? A.bars[A.bars.length - 1].bar + 1 : null;
    board.ingest({ beats: maxBeats(), songBar: bars, playing: !allStopped(), sel: { lead: nameOf(A.lead), compare: nameOf(A.compare), band: A.band },
                   tracks: A.members.map(function (m) { return m.name; }), readings: rs });     // viewSig carries board.rev
}
// a small copy of what the problem looked like (kept only for the worst bar of each issue)
function issuePic(kind, value) {
    var P = A.pair, i, out;
    if (kind === "mono") return { t: "sm", v: value };
    if (!P || P.silent) return null;
    if (kind === "tuning" && P.tuning) return { t: "cents", c: P.tuning.centsApart };
    if (kind === "overlap") {
        var la = member(A.lead), cm = member(A.compare);
        if (!la || !cm) return null;
        return { t: "env", a: Array.prototype.slice.call(la.envT), b: Array.prototype.slice.call(cm.envT), ma: la.max, mb: cm.max, ca: A.lead, cb: A.compare };
    }
    if ((kind === "phase" || kind === "wave") && P.waves) {
        var n = P.waves.a.length, c0 = 0.1 * n + (kind === "phase" && P.onsetMs !== null && P.onsetMs !== undefined ? msToS(P.onsetMs) : 0), sp = msToS(25);
        out = { t: "wave", a: [], b: [], ca: A.lead, cb: A.compare };
        for (i = 0; i < 96; i++) { var k = Math.round(c0 + (i / 95 * 2 - 1) * sp); k = ((k % n) + n) % n; out.a.push(P.waves.a[k]); out.b.push(P.waves.b[k]); }
        return out;
    }
    if (kind === "clash" && P.clash && P.clash.hz) {
        var hz = P.clash.hz, f0 = Math.max(25, hz[1] || 25), f1 = hz[hz.length - 1], j = 0;
        out = { t: "spec", a: [], b: [], ca: A.lead, cb: A.compare, notch: P.clash.notchHz, f0: f0, f1: f1 };
        for (i = 0; i < 48; i++) {
            var f = f0 * Math.pow(f1 / f0, i / 47);
            while (j < hz.length - 1 && hz[j + 1] <= f) j++;
            out.a.push(P.clash.a[j]); out.b.push(P.clash.b[j]);
        }
        return out;
    }
    return null;
}

// ------------------------------------------------------------ numbers: never shown contradicting the state
function unitStr(kind, x, dec) {
    if (kind === "overlap") return x.toFixed(dec) + " ms";
    if (kind === "tuning") return x.toFixed(dec) + " c";
    if (kind === "phase") return x.toFixed(dec) + "\u00b0";
    if (kind === "mono") { var t = Math.abs(x).toFixed(dec); return (+t === 0 ? "" : (x >= 0 ? "+" : "\u2212")) + t + " dB S/M"; }
    if (kind === "wave") return "r " + (x >= 0 ? "+" : "\u2212") + Math.abs(x).toFixed(Math.max(2, dec));
    if (kind === "clash") return Math.round(x) + " %";
    return String(x);
}
// over: the shown number must read over the target; ok: within it. Up to 3 decimals, else say so.
function fmtIssue(kind, v, st, why) {
    if (v === null || v === undefined) return "\u2014";
    var lim = LIMIT[kind], over = st === "bad" || st === "warn" || st === "over";
    if (why) return unitStr(kind, v, 0) + " (" + why + ")";
    if (lim === undefined || st === "na") return unitStr(kind, v, 0);
    for (var dec = 0; dec <= 3; dec++) {
        var n = +((kind === "mono" ? v : Math.abs(v)).toFixed(dec));
        if (over ? n > lim : n <= lim) return unitStr(kind, v, dec);
    }
    return (over ? "just over " : "just within ") + unitStr(kind, lim, 0);
}

// ------------------------------------------------------------ device chains (a suggestion to read; Spektra can't see the devices)
// steps: { track, devs: [[device, setting]], alt: bool }; warn: lines that say what not to expect
function chainOf(it) {
    var I = it.info || {}, an = it.scope.lead, bn = it.scope.compare, k = it.kind, steps = [], warn = [], note = null, m;
    var fix = I.fix || "", short = I.short || "";
    if (k === "overlap") {
        steps.push({ track: an, devs: [["instrument", "amp Decay shorter, until Handover reads clean"]] });
        steps.push({ track: an, alt: true, devs: [["Gate", "Threshold \u2248 12 dB under the peak, Release ~10 ms, Attack fast"]] });
        steps.push({ track: an, alt: true, devs: [["Shaper", "Sync, 1 cycle/beat, full to ~15 %, then down"], ["Utility", "Gain (mapped)"]] });
        var late = /doesn't help here: it starts at (\d+) %/.exec(I.note || "");
        if (late) {
            warn.push("\u2717 Not a duck on " + bn + ": it starts at " + late[1] + " % of the beat, where Pump's curves are back to 0 dB.");
            note = (I.note || "").replace(/Ducking .*? doesn't help here: it starts at \d+ % of the beat, where Pump's curves are back to 0 dB\. ?/, "") || null;
        } else if (/Spektra Pump/.test(fix)) {
            steps.push({ track: bn, alt: true, devs: [["Spektra Pump", "Follow \u2192 " + an + ", Psy roll"]] });
            warn.push("! Pump's Sub/Low crossover turns " + bn + "'s phase: read Handover phase again with Pump in place.");
        }
        if (!late) note = I.note;
    } else if (k === "tuning") {
        m = /([\d.]+) Hz/.exec(fix);
        steps.push({ track: an, devs: [["instrument", "Pitch to " + bn + "'s note" + (m ? " (" + m[1] + " Hz)" : "")]] });
        steps.push({ track: bn, alt: true, devs: [["MIDI clip", "transpose the notes"]] });
        if (it.extra) warn.push("! Also off the song's key: tune both to the key's root.");
        note = "After retuning, read Overlap and Handover phase again: the tail's note changes both.";
    } else if (k === "phase" || k === "wave") {
        var ov = k === "phase" && board.rec["overlap|" + it.scope.pair + "|" + it.scope.band];
        if (ov && ov.entered && ov.status !== "fixed") warn.push("! Fix the Overlap on " + it.scope.text + " first: a shorter " + an + " tail can settle the phase too. Then read the phase again.");
        var flip = /\u00d8/.test(short) || /^flip/i.test(short);
        m = /Align Delay on (.+?) \+([\d.]+) ms/.exec(short) || /Align Delay on (.+?), before Spektra: \+([\d.]+) ms/.exec(fix);
        var devs = [];
        if (flip) devs.push(["Utility", "Phase \u00d8 L and \u00d8 R on"]);
        if (m && !flip) steps.push({ track: m[1], devs: [["Align Delay", "Time, " + m[2] + " ms, Link L/R on"]] });
        else if (flip) steps.push({ track: bn, devs: m ? devs.concat([["Align Delay", m[2] + " ms"]]) : devs });
        else steps.push({ track: bn, devs: [["", short || fix || "see What to fix"]] });
        if (k === "phase" && !flip && m) {
            steps.push({ track: bn, alt: true, devs: [["synth", "oscillator Phase, retrigger on"]] });
            warn.push("! Track Delay also works, but Spektra may not see it: Align Delay before Spektra can be checked here.");
        }
        if (k === "phase") warn.push("! If Spektra Pump (Sub or Low) is on " + bn + ", its crossover already turns the phase: measure with Pump in place.");
        note = I.note;
    } else if (k === "clash") {
        m = /\u2212([\d.]+) dB @ (\d+) Hz/.exec(short) || /\u2212([\d.]+) dB at (\d+) Hz/.exec(fix);
        steps.push({ track: bn, devs: [["EQ Eight", m ? "\u2212" + m[1] + " dB at " + m[2] + " Hz, Q 4.5" : (short || "a narrow cut")]] });
        if (/shorten/.test(fix)) steps.push({ track: an, alt: true, devs: [["instrument", "shorter tail (see Overlap)"]] });
        note = I.note;
    } else if (k === "mono") {
        steps.push({ track: it.scope.track, devs: [["Utility", "Bass Mono on, 120 Hz"]] });
        warn.push("! Bass Mono splits the band: if this track is in a pair, read its Handover phase again afterwards.");
    }
    if (I.latency) warn.unshift("! " + I.latency);
    if (!steps.length) steps.push({ track: an || it.scope.track, devs: [["", short || fix || "see What to fix"]] });
    return { steps: steps, warn: warn, note: note };
}
function stepText(s) {
    return s.devs.map(function (d) { return d[0] ? d[0] + " (" + d[1] + ")" : d[1]; }).join(" \u2192 ") + " \u2192 Spektra";
}
function foldedChain(it) {
    var C = chainOf(it), s = C.steps[0], alts = C.steps.length - 1;
    return { head: "\u26d3 " + s.track + ": ", body: stepText(s), more: (alts ? "  \u00b7 " + alts + (alts === 1 ? " more way" : " more ways") : "") + (C.warn.length ? "  \u00b7 " + C.warn.length + (C.warn.length === 1 ? " caution" : " cautions") : "") + "  \u25b8" };
}

// ------------------------------------------------------------ layout (pure: heights and pages)
var TILE = 66, TGAP = 6, STEP_H = 20, LN = 11;
function chainLayout(it, w, maxH) {
    font(false, 9);
    var C = chainOf(it), warnL = [], noteL = [], fixed = 14 + C.steps.length * STEP_H + 13 + 8;
    C.warn.forEach(function (s) { warnL.push(wrapLines(s, w - 10, 2)); });
    var full = C.note ? wrapLines(C.note, w - 10, 8) : [];
    var nWarn = function () { var n = 0; warnL.forEach(function (l) { n += l.length; }); return n; };
    var h = function (nNote) { return TILE + fixed + (nWarn() + nNote) * LN; };
    var nNote = full.length;
    while (nNote > 0 && h(nNote) > maxH) nNote--;
    if (h(nNote) > maxH) warnL = warnL.map(function (l) { return [clip(l.join(" "), w - 10)]; });
    noteL = nNote ? wrapLines(C.note, w - 10, nNote) : [];
    return { C: C, warnL: warnL, noteL: noteL, noteCut: nNote < full.length, h: h(nNote), cut: h(nNote) > maxH, lines: C.steps.length + nWarn() + noteL.length };
}
function issueLayout(list, area, w) {
    var pages = [[]], y = 0, tiles = {};
    list.forEach(function (it) {
        var open = it.id === issueOpenId, cl = open ? chainLayout(it, w, area.h) : null, h = open ? Math.min(cl.h, area.h) : TILE;
        if (y > 0 && y + h > area.h) { pages.push([]); y = 0; }
        pages[pages.length - 1].push(it.id);
        tiles[it.id] = { y: y, h: h, cl: cl, page: pages.length - 1 };
        y += h + TGAP;
    });
    return { pages: pages, tiles: tiles };
}

// ------------------------------------------------------------ drawing
function stColor(st) { return st === "bad" ? pal.v.bad : (st === "warn" ? pal.v.warn : (st === "ok" ? pal.v.ok : pal.v.na)); }
function trackColor(nameOrId) {
    if (!A) return pal.text;
    for (var i = 0; i < A.members.length; i++) if (A.members[i].name === nameOrId || A.members[i].id === nameOrId) return colorOf(A.members[i], i);
    return pal.text;
}
function issueBoardArea(W, H) { return { x: PAD, y: HEAD + 2, w: W - 2 * PAD, h: H - HEAD - 2 - PAD }; }
function drawIssues(r0) {
    var L = board.list(), c = board.counts();
    L.forEach(function (it) { var q = passWhy(it); if (q && it.status !== "open") { c[it.status]--; c[q.count] = (c[q.count] || 0) + 1; } });
    rgba(pal.panel); mgraphics.rectangle_rounded(r0.x, r0.y, r0.w, r0.h, 8, 8); mgraphics.fill();
    if (typeof skinFrame === "function") skinFrame(r0.x, r0.y, r0.w, r0.h);
    var x = r0.x + 9, w = r0.w - 18, ty = r0.y + 16;
    var title = "ISSUES \u00b7 " + c.open + " open \u00b7 " + c.improving + " improving \u00b7 " + c.fixed + " fixed" + (c["tail quiet"] ? " \u00b7 " + c["tail quiet"] + " tail quiet" : "") + (c["no sub left"] ? " \u00b7 " + c["no sub left"] + " no sub left" : "");
    font(true, 10.5); rgba(pal.text); text(title, x, ty);
    var tx = x + textW(title) + 12;
    // right: pager, clear fixed
    var area = { x: x, y: r0.y + 26, w: w, h: r0.y + r0.h - 6 - (r0.y + 26) };
    var Lay = issueLayout(L, area, w), np = Lay.pages.length;
    if (issuePg < 0) issuePg = issueOpenId && Lay.tiles[issueOpenId] ? Lay.tiles[issueOpenId].page : 0;
    issuePg = clamp(issuePg, 0, np - 1);
    var rx = x + w;
    font(true, 9.5);
    if (np > 1) {
        var pl = (issuePg + 1) + " / " + np, pw = textW(pl);
        var nx = rx - 18; rgba(pal.text, issuePg < np - 1 ? 0.9 : 0.25); text("\u25b6", nx + 4, ty);
        if (issuePg < np - 1) hit(nx, ty - 12, 18, 16, function () { issuePg++; });
        rgba(pal.text); text(pl, nx - 6 - pw, ty);
        var px = nx - 6 - pw - 22; rgba(pal.text, issuePg > 0 ? 0.9 : 0.25); text("\u25c0", px + 4, ty);
        if (issuePg > 0) hit(px, ty - 12, 18, 16, function () { issuePg--; });
        rx = px - 12;
    }
    if (c.fixed) {
        var cf = "CLEAR FIXED", cw = textW(cf) + 12;
        rgba(pal.accent, 0.16); mgraphics.rectangle_rounded(rx - cw, ty - 12, cw, 16, 4, 4); mgraphics.fill();
        rgba(pal.accent); text(cf, rx - cw + 6, ty);
        hit(rx - cw, ty - 12, cw, 16, issueClearFixed);
        rx -= cw + 10;
    }
    var stopped = allStopped();
    font(false, 9); rgba(stopped ? pal.v.warn : pal.label);
    var st = stopped ? "stopped: held as it is" : "kept from 2 of 4 bars \u00b7 fixed after 4 judged bars \u00b7 listening while this window is open";
    text(clip(st, rx - tx - 4), tx, ty);
    tip(tx, ty - 11, Math.max(0, rx - tx), 14, "An issue is kept once it shows in 2 of the last 4 bars, stays in its place, and counts as fixed after 4 judged bars in a row within target. Bars where it couldn't be checked (silence, Stop, another pair or band selected, a track missing) don't count either way. The board listens only while this window is open, and starts empty with each Live session.");
    if (!L.length) {
        font(false, 10); rgba(pal.label);
        textLines("Nothing kept yet. Play the song with this window open: a problem shown under What to fix that lasts 2 of 4 bars is kept here, with where and when it showed and how to fix it.", x, area.y + 16, w, 3, 14);
        issueLast = { pages: 1, page: 0, area: area, tiles: [] };
        return;
    }
    var shown = [];
    Lay.pages[issuePg].forEach(function (id) {
        var it = null; for (var i = 0; i < L.length; i++) if (L[i].id === id) it = L[i];
        var T = Lay.tiles[id], y0 = area.y + T.y;
        guard(drawIssueTile, it, { x: area.x, y: y0, w: w, h: T.h, cl: T.cl });
        shown.push({ id: id, y: y0, h: T.h, open: !!T.cl, chainLines: T.cl ? T.cl.lines : 0, cut: T.cl ? T.cl.cut : false });
    });
    issueLast = { pages: np, page: issuePg, area: { y: area.y, h: area.h }, tiles: shown };
}
// a phase issue whose within-target run passes only because the lead's tail is quiet there
// a mono issue whose track has no sub left at all (high-passed): clean, but not "within target"
function passWhy(it) {
    if (!(it.whyRun > 0)) return null;
    if (it.kind === "phase") return { chip: "TAIL QUIET", count: "tail quiet", text: quietText(it.scope.lead),
        tip: quietText(it.scope.lead) + ": the angle is still over the target, but nothing of the lead is left to cancel against. It counts towards fixed; if the tail gets louder, it can come back." };
    if (it.kind === "mono") return { chip: "NO SUB LEFT", count: "no sub left", text: "no sub left: " + it.scope.track + " has nothing below 120 Hz now",
        tip: it.scope.track + " has no sub left (nothing below 120 Hz, e.g. after a high-pass), so there is nothing to make mono. It counts towards fixed; if a sub comes back, it is measured again." };
    return null;
}
function isQuiet(it) { return !!passWhy(it); }
function drawIssueTile(it, t) {
    var x = t.x, y0 = t.y, w = t.w, worst = it.worst || {}, sev = it.status === "open" ? (worst.st || "warn") : "ok";
    rgba(pal.text, 0.04); mgraphics.rectangle_rounded(x, y0, w, t.h, 6, 6); mgraphics.fill();
    rgba(stColor(it.status === "fixed" ? "ok" : (it.status === "improving" ? "warn" : sev)), 0.9); mgraphics.rectangle_rounded(x, y0, 3, t.h, 1.5, 1.5); mgraphics.fill();
    var picW = w >= 680 ? 150 : 0, tw = w - 14 - (picW ? picW + 12 : 0), xx = x + 10;
    // row 1: kind, when, status, dismiss
    font(true, 10.5); rgba(pal.text);
    var kt = KIND_TITLE[it.kind] || it.kind; text(kt, xx, y0 + 15);
    var kx = xx + textW(kt) + 8;
    var pw = passWhy(it), quiet = !!pw, qt = pw ? pw.text : "";
    var stLab = it.status === "fixed" ? (quiet ? "\u2713 " + pw.chip : "\u2713 FIXED") + (it.fixedAt ? " bar " + it.fixedAt : "") : (it.status === "improving" ? (quiet ? pw.chip + " " : "IMPROVING ") + it.okRun + "/" + IssueBoard.FIXED_RUN : "OPEN");
    if (quiet && it.status !== "open") tip(x, y0 + 3, w, 14, pw.tip);
    var dx = x + w - 18;
    font(true, 10); rgba(pal.label); text("\u2715", dx + 3, y0 + 15);
    hit(dx, y0 + 3, 16, 16, function () { issueDismiss(it.id); });
    tip(dx, y0 + 3, 16, 16, "Dismiss: remove this issue. An open one stays away until it has been fixed once.");
    var cw = chip(dx - 4, y0 + 4, stLab, it.status === "open" ? sev : (it.status === "improving" ? "warn" : "ok"), 8.5, true);
    font(false, 9); rgba(pal.label);
    var when = (it.since !== null && it.since !== undefined ? "since bar " + it.since : "") + (it.reopened ? " \u00b7 came back bar " + it.cameBack + (it.reopened > 1 ? " (" + it.reopened + "\u00d7)" : "") : "");
    var ww = dx - 10 - cw - kx - (picW ? picW + 12 : 0);
    if (when && ww > 30) text(clip(when, ww), kx, y0 + 15);
    // row 2: pair and band, values
    font(true, 9.5); rgba(pal.accent); var sc = it.scope.text; text(clip(sc, tw * 0.45), xx, y0 + 29);
    var vx = xx + Math.min(textW(sc), tw * 0.45) + 10;
    var target = it.info && it.info.target ? it.info.target : "\u2014";
    var vals = "typical " + fmtIssue(it.kind, it.typical, it.typicalSt, null) + " \u00b7 worst " + fmtIssue(it.kind, worst.v, worst.st, null) + (worst.song ? " (bar " + worst.song + ")" : "") + " \u00b7 target " + target;
    if (it.extra) vals += " \u00b7 " + it.extra;
    font(false, 9.5); rgba(pal.text); text(clip(vals, xx + tw - vx), vx, y0 + 29);
    // row 3: the last 16 bars, then where it stands
    var sx = xx, cell = 9, gap = 2, H16 = IssueBoard.HIST, pad0 = H16 - it.hist.length;
    for (var i = 0; i < H16; i++) {
        var s = i >= pad0 ? it.hist[i - pad0] : null, cx = sx + i * (cell + gap);
        if (!s) { rgba(pal.text, 0.12); mgraphics.set_line_width(1); mgraphics.rectangle(cx + 0.5, y0 + 36.5, cell - 1, 7); mgraphics.stroke(); continue; }
        if (s.st === "na") { rgba(pal.v.na, 0.35); mgraphics.rectangle(cx, y0 + 39, cell, 2); mgraphics.fill(); continue; }
        if (s.st === "ok" && s.okWhy) { rgba(pal.v.ok, 0.8); mgraphics.set_line_width(1.2); mgraphics.rectangle(cx + 0.6, y0 + 36.6, cell - 1.2, 6.8); mgraphics.stroke(); mgraphics.set_line_width(1); continue; }
        rgba(stColor(s.st), s.st === "ok" ? 0.75 : 0.95); mgraphics.rectangle(cx, y0 + 36, cell, 8); mgraphics.fill();
    }
    tip(sx, y0 + 33, H16 * (cell + gap), 14, "The last 16 bars, oldest left: red/amber = over target, green = within" + (it.kind === "phase" ? ", hollow green = over 60\u00b0 but the lead's tail is quiet there (doesn't matter)" : (it.kind === "mono" ? ", hollow green = no sub left (nothing to make mono)" : "")) + ", thin grey = not judged (" + (it.nowNA || "silence, Stop, another pair or band") + "), outline = not heard yet.");
    var ex = sx + H16 * (cell + gap) + 8;
    font(false, 9);
    if (it.nowNA) {
        var nt = "not checked now: " + it.nowNA, canSel = /^select /.test(it.nowNA) && it.scope.pair;
        rgba(pal.v.na); text(clip(nt, xx + tw - ex), ex, y0 + 44);
        if (canSel) {
            hit(ex, y0 + 34, Math.min(textW(nt), xx + tw - ex), 13, function () { choose({ lead: it.scope.lead, compare: it.scope.compare, band: it.scope.band }); });
            tip(ex, y0 + 34, Math.min(textW(nt), xx + tw - ex), 13, "Click to select " + it.scope.pair + ", " + BAND_SHORT[it.scope.band] + ".");
        }
    } else {
        rgba(pal.label);
        text(clip("over target in " + it.seen + " of " + it.judged + " judged bars" + (it.notJudged ? " \u00b7 " + it.notJudged + " not judged" : "") +
            (it.status !== "open" && quiet ? " \u00b7 " + qt + " (" + it.okRun + (it.okRun === 1 ? " bar)" : " bars)") : (it.status === "improving" ? " \u00b7 within target " + it.okRun + " in a row" : "")) +
            (it.nowSt === "ok" && it.status !== "fixed" ? (it.nowWhy ? (quiet && it.status !== "open" ? " \u00b7 this bar too" : " \u00b7 this bar: " + (it.kind === "mono" ? "no sub left" : quietText(it.scope.lead))) : " \u00b7 this bar: within target so far") : (it.nowSt === "over" && it.status === "fixed" ? " \u00b7 this bar: over again" : "")), xx + tw - ex), ex, y0 + 44);
    }
    // row 4: the chain, folded to one line (click: open / close)
    var F = foldedChain(it), open = !!t.cl;
    font(true, 9.5); rgba(pal.text); text(F.head, xx, y0 + 59);
    var bx = xx + textW(F.head);
    font(false, 9.5); var more = open ? "  \u25be close" : F.more, mw = textW(more);
    rgba(pal.text, 0.85); text(clip(F.body, xx + tw - bx - mw), bx, y0 + 59);
    rgba(pal.accent); text(more, xx + tw - mw, y0 + 59);
    hit(xx, y0 + 49, tw, 14, function () { issueOpen(it.id); });
    tip(xx, y0 + 49, tw, 14, open ? "Fold the device chain" : "Show the whole device chain for this issue (one open at a time)");
    if (picW) guard(drawIssuePic, it, { x: x + w - picW - 10, y: y0 + 20, w: picW, h: TILE - 24 });
    if (open) drawChain(it, t.cl, { x: xx, y: y0 + TILE, w: w - 20 });
}
function drawChain(it, cl, r) {
    var y = r.y + 10;
    rgba(pal.grid); hline(r.x, r.x + r.w, r.y + 1.5);
    font(true, 8.5); rgba(pal.label); text("HOW TO FIX \u00b7 on each track, left to right \u00b7 Spektra stays last \u00b7 a suggestion: nothing is inserted", r.x, y);
    y += 4;
    cl.C.steps.forEach(function (s, n) {
        var x = r.x;
        font(false, 9); rgba(pal.label); var pre = s.alt ? "or" : "";
        text(pre, x, y + 13); x += 16;
        font(true, 9.5); rgba(trackColor(s.track)); var tn = clip(s.track, 110); text(tn, x, y + 13); x += textW(tn) + 8;
        var boxes = s.devs.concat([["Spektra", ""]]);
        boxes.forEach(function (d, k) {
            var last = k === boxes.length - 1;
            font(true, 9); var nw = d[0] ? textW(d[0]) : 0;
            font(false, 9); var sw = d[1] ? textW(d[1]) : 0, room = r.x + r.w - x - (last ? 0 : 70) - nw - 16;
            var set = d[1] ? clip(d[1], Math.max(20, Math.min(sw, room))) : "", bw = nw + (set ? textW(set) + (d[0] ? 6 : 0) : 0) + 14;
            rgba(last ? pal.accent : pal.text, last ? 0.14 : 0.08); mgraphics.rectangle_rounded(x, y + 2, bw, 16, 4, 4); mgraphics.fill();
            font(true, 9); rgba(last ? pal.accent : pal.text); if (d[0]) text(d[0], x + 7, y + 13.5);
            font(false, 9); rgba(pal.text, 0.8); if (set) text(set, x + 7 + nw + (d[0] ? 6 : 0), y + 13.5);
            if (d[1] && set !== d[1]) tip(x, y + 2, bw, 16, d[0] + ": " + d[1]);
            x += bw;
            if (!last) { rgba(pal.label); font(false, 9); text("\u2192", x + 4, y + 13.5); x += 16; }
        });
        y += STEP_H;
    });
    y += 4;
    font(false, 9);
    cl.warnL.forEach(function (ls) {
        var bad = /^\u2717/.test(ls[0]);
        rgba(bad ? pal.v.bad : pal.v.warn);
        ls.forEach(function (l) { y += LN; text(l, r.x, y); });
    });
    if (cl.noteL.length) {
        rgba(pal.label); var y1 = y;
        cl.noteL.forEach(function (l) { y += LN; text(l, r.x, y); });
        if (cl.noteCut) tip(r.x, y1, r.w, y - y1 + 3, cl.C.note);
    }
    y += LN + 2;
    font(false, 8.5); rgba(pal.label);
    text(clip("Change one thing, then wait 2 bars and read this issue again.", r.w), r.x, y);
}
// the worst bar's picture, small
function drawIssuePic(it, r) {
    var p = it.worst && it.worst.pic, i, n;
    rgba(pal.bgBot, 0.6); mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 4, 4); mgraphics.fill();
    font(false, 8); rgba(pal.label); text("worst" + (it.worst && it.worst.song ? " \u00b7 bar " + it.worst.song : ""), r.x + 4, r.y + 9);
    if (!p) { rgba(pal.v.na); text("no picture", r.x + 4, r.y + r.h - 5); return; }
    var ix = r.x + 4, iw = r.w - 8, iy = r.y + 11, ih = r.h - 13;
    var line = function (arr, yOf, col, lw) {
        n = arr.length; mgraphics.new_path();
        for (i = 0; i < n; i++) { var xx = ix + iw * i / (n - 1), yy = yOf(arr[i]); if (i) mgraphics.line_to(xx, yy); else mgraphics.move_to(xx, yy); }
        rgba(col, 0.9); mgraphics.set_line_width(lw); mgraphics.stroke(); mgraphics.set_line_width(1);
    };
    if (p.t === "env") {
        var mx = Math.max(p.ma, p.mb), yE = function (d) { return iy + ih * clamp((mx - d) / 36, 0, 1); };
        line(p.a, yE, trackColor(p.ca), 1.2); line(p.b, yE, trackColor(p.cb), 1.2);
    } else if (p.t === "wave") {
        var m = 1e-9; for (i = 0; i < p.a.length; i++) m = Math.max(m, Math.abs(p.a[i]), Math.abs(p.b[i]));
        var yW = function (v) { return iy + ih / 2 - v / m * ih / 2 * 0.9; };
        rgba(pal.grid); hline(ix, ix + iw, iy + ih / 2);
        line(p.a, yW, trackColor(p.ca), 1.2); line(p.b, yW, trackColor(p.cb), 1.2);
    } else if (p.t === "spec") {
        var hi = -200; for (i = 0; i < p.a.length; i++) hi = Math.max(hi, p.a[i], p.b[i]);
        var yS = function (d) { return iy + ih * clamp((hi - d) / 48, 0, 1); };
        line(p.a, yS, trackColor(p.ca), 1.2); line(p.b, yS, trackColor(p.cb), 1.2);
        if (p.notch) { var nx = ix + iw * Math.log(p.notch / p.f0) / Math.log(p.f1 / p.f0); rgba(pal.v.bad, 0.6); vline(nx, iy, iy + ih); }
    } else if (p.t === "cents" || p.t === "sm") {
        var lo = p.t === "cents" ? -60 : -40, top = p.t === "cents" ? 60 : 10, v = p.t === "cents" ? p.c : p.v;
        var xOf = function (q) { return ix + iw * clamp((q - lo) / (top - lo), 0, 1); }, yc = iy + ih / 2;
        rgba(pal.v.ok, 0.18);
        if (p.t === "cents") mgraphics.rectangle(xOf(-15), yc - 6, xOf(15) - xOf(-15), 12); else mgraphics.rectangle(xOf(lo), yc - 6, xOf(-20) - xOf(lo), 12);
        mgraphics.fill();
        rgba(pal.grid); hline(ix, ix + iw, yc);
        rgba(pal.v.bad); mgraphics.rectangle(xOf(v) - 1.5, yc - 8, 3, 16); mgraphics.fill();
        font(false, 8); rgba(pal.label); var lab = p.t === "cents" ? "target \u00b115 c" : "target \u2264 \u221220 dB";
        text(lab, r.x + r.w - 4 - textW(lab), r.y + 9);
    }
}
function issueInspect() { return issueLast; }
