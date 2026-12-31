/*
 * Spektra Groups: Issue board (1.4.0). Pure bookkeeping, no drawing: the Group window feeds it one
 * snapshot per analysis and draws what it keeps (group-ui.js, ISSUES view).
 *
 * Time is counted in bars of the music, from the members' beat counters (4 beats = 1 bar). A loop or
 * a jump in the song doesn't move the counter back; the song bar is kept only to label things.
 * Readings taken during one bar are summed up when the next bar starts:
 *   over  most of the judged readings were problems (severity: the worst of them)
 *   ok    most were within target
 *   na    nothing judged (silent, not selected, not in the group, advice withheld): never clean
 * Rules
 *   enter     over in 2 of the last 4 bars
 *   fixed     4 judged bars in a row within target (na bars neither count nor break the run)
 *   reopen    a fixed issue that is over in 2 of the last 4 bars again: the same entry, reopened
 *   order     the order issues entered; nothing re-sorts
 *   dismiss   removes an entry; an open one stays hidden until it has been fixed once
 * An issue is one problem kind on one pair of tracks in one band ("overlap|Kick → Bass" + Sub), or on
 * one track for the mono check (any band). Readings never move from one pair or band to another.
 * Bounded: 16 bars of history per issue, at most MAX_ISSUES entries and MAX_TRACKED keys.
 */
var IssueBoard = (function () {
    var HIST = 16, ENTER_N = 2, ENTER_OF = 4, FIXED_RUN = 4, MAX_ISSUES = 24, MAX_TRACKED = 48, MAX_GAP = 16;
    var SEV = { warn: 1, bad: 2 };
    var BAND_SHORT = { sub: "Sub", low: "Low", full: "Full" };

    function median(a) {
        a = a.filter(function (x) { return x !== null && x !== undefined; });
        if (!a.length) return null;
        var s = a.slice().sort(function (x, y) { return x - y; }), m = s.length >> 1;
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }
    // how bad a value is, per kind: larger is worse (used for "worst")
    function score(kind, v) {
        if (v === null || v === undefined) return -Infinity;
        if (kind === "wave") return 1 - v;
        if (kind === "tuning" || kind === "phase") return Math.abs(v);
        return v;
    }
    function scopeOf(kind, key, band) {
        var tail = key.slice(key.indexOf("|") + 1);
        if (kind === "mono") return { track: tail, band: null, pair: null, text: tail + " \u00b7 below 120 Hz, any band" };
        var p = tail.split(" \u2192 ");
        return { pair: tail, lead: p[0], compare: p[1], band: band, text: tail + " \u00b7 " + (BAND_SHORT[band] || band) };
    }

    function Board() { this.reset(); }
    Board.prototype.reset = function () {
        this.bar = 0;              // bars counted so far (this board's own counter)
        this.lastBeats = null;
        this.songBar = null;
        this.cur = {};             // id -> readings in the current bar
        this.curSel = null;        // the selection of the last snapshot (for "not checked now")
        this.curTracks = null;
        this.rec = {};             // id -> record (history + entry state)
        this.issues = [];          // entered ids, in entry order
        this.muted = {};
        this.seq = 0;
        this.rev = 0;              // changes when anything shown changes
    };
    // id of an issue: kind|scope, plus the band for pair kinds
    function idOf(kind, key, band) { return kind === "mono" ? key : key + "|" + band; }

    // snap: { beats, songBar, playing, sel: {lead, compare, band}, tracks: [names],
    //         readings: [{ kind, key, band, state: "over"|"ok"|"na", sev, value, reason, okWhy, extra, info, pic }] }
    // Returns true when the board changed.
    Board.prototype.ingest = function (snap) {
        if (!snap || !snap.playing || !(snap.beats >= 0)) return false;   // stopped: the board holds as it is
        var b = Math.floor(snap.beats / 4), changed = false;
        if (this.lastBeats === null) { this.lastBeats = snap.beats; this.baseBar = b; }
        if (snap.beats <= this.lastBeats) { if (snap.beats < this.lastBeats) { this.lastBeats = snap.beats; this.baseBar = b; } return false; }
        var adv = b - this.baseBar;
        this.lastBeats = snap.beats;
        if (adv > 0) {                                   // a bar (or more) ended: sum it up first
            this.closeBar(Math.min(adv, MAX_GAP));
            this.baseBar = b;
            changed = true;
        }
        if (snap.songBar !== undefined && snap.songBar !== null) this.songBar = snap.songBar;
        this.curSel = snap.sel || null;
        this.curTracks = snap.tracks || null;
        var self = this;
        (snap.readings || []).forEach(function (r) {
            var id = idOf(r.kind, r.key, r.band);
            var c = self.cur[id] || (self.cur[id] = { kind: r.kind, key: r.key, band: r.kind === "mono" ? null : r.band, over: [], ok: [], na: [], sevs: [] });
            if (r.state === "over") { c.over.push(r.value); c.sevs.push(r.sev); if (!c.worst || score(r.kind, r.value) >= score(r.kind, c.worst.value)) c.worst = r; c.info = r.info || c.info; c.extra = r.extra; }
            else if (r.state === "ok") { c.ok.push(r.value); c.okWhy = r.okWhy || c.okWhy; }
            else c.na.push(r.reason || "no reading");
        });
        return changed;
    };

    // why an id had no reading this bar
    Board.prototype.missingWhy = function (R) {
        if (R.kind === "mono") return this.curTracks && this.curTracks.indexOf(R.scope.track) < 0 ? R.scope.track + " is not in the group now" : "no reading";
        var s = this.curSel;
        if (!s || s.lead !== R.scope.lead || s.compare !== R.scope.compare || s.band !== R.scope.band) return "select " + R.scope.pair + ", " + (BAND_SHORT[R.scope.band] || R.scope.band);
        return "no reading";
    };

    Board.prototype.closeBar = function (n) {
        var self = this, song = this.songBar;
        // records for problems seen this bar
        Object.keys(this.cur).forEach(function (id) {
            var c = self.cur[id];
            if (!self.rec[id] && c.over.length) {
                self.rec[id] = { id: id, kind: c.kind, key: c.key, scope: scopeOf(c.kind, c.key, c.band), hist: [], entered: false };
            }
        });
        for (var step = 0; step < n; step++) {
            Object.keys(this.rec).forEach(function (id) {
                var R = self.rec[id], c = step === 0 ? self.cur[id] : null, s;
                if (c && (c.over.length || c.ok.length)) {
                    var over = c.over.length >= c.ok.length && c.over.length > 0;
                    if (over) {
                        var sv = 0; c.sevs.forEach(function (x) { sv = Math.max(sv, SEV[x] || 1); });
                        s = { st: sv === 2 ? "bad" : "warn", v: median(c.over), song: song };
                        R.info = c.info || R.info; R.extra = c.extra;
                        if (!R.worst || score(R.kind, c.worst.value) > score(R.kind, R.worst.v)) R.worst = { v: c.worst.value, song: song, st: s.st, pic: c.worst.pic || null };
                    } else s = { st: "ok", v: median(c.ok), song: song, okWhy: c.okWhy || null };
                } else s = { st: "na", song: song, reason: step > 0 ? "no analysis in this bar" : (c && c.na.length ? c.na[0] : self.missingWhy(R)) };
                R.hist.push(s);
                if (R.hist.length > HIST) R.hist.shift();
            });
            this.bar++;
        }
        this.cur = {};
        this.applyRules();
        this.rev++;
    };

    function lastN(R, n) { return R.hist.slice(-n); }
    function overIn(R, n) { return lastN(R, n).filter(function (s) { return s.st === "bad" || s.st === "warn"; }).length; }
    function okRun(R) { var k = 0; for (var i = R.hist.length - 1; i >= 0; i--) { var s = R.hist[i]; if (s.st === "na") continue; if (s.st === "ok") k++; else break; } return k; }
    // bars of the current within-target run that passed only for a stated reason (okWhy: e.g. the lead's tail is quiet)
    function whyRun(R) { var k = 0; for (var i = R.hist.length - 1; i >= 0; i--) { var s = R.hist[i]; if (s.st === "na") continue; if (s.st !== "ok") break; if (s.okWhy) k++; } return k; }

    Board.prototype.applyRules = function () {
        var self = this;
        Object.keys(this.rec).forEach(function (id) {
            var R = self.rec[id], run = okRun(R);
            if (self.muted[id] && run >= FIXED_RUN) delete self.muted[id];          // dismissed, then fixed: may come back as new
            if (!R.entered) {
                if (overIn(R, ENTER_OF) >= ENTER_N && !self.muted[id]) {
                    R.entered = true; R.seq = ++self.seq; R.status = "open"; R.since = R.hist[R.hist.length - 1].song; R.reopened = 0;
                    self.issues.push(id);
                }
                return;
            }
            if (R.status === "fixed") {
                if (overIn(R, ENTER_OF) >= ENTER_N) { R.status = "open"; R.reopened++; R.cameBack = R.hist[R.hist.length - 1].song; }
                return;
            }
            if (run >= FIXED_RUN) { R.status = "fixed"; R.fixedAt = R.hist[R.hist.length - 1].song; return; }
            var judged = R.hist.filter(function (s) { return s.st !== "na"; }), l2 = judged.slice(-2);
            if (run >= 1) R.status = "improving";
            else if (R.worst && R.worst.st === "bad" && l2.length === 2 && l2[0].st === "warn" && l2[1].st === "warn") R.status = "improving";
            else R.status = "open";
        });
        // forget candidates that stopped showing; keep memory bounded
        Object.keys(this.rec).forEach(function (id) { var R = self.rec[id]; if (!R.entered && !overIn(R, ENTER_OF)) delete self.rec[id]; });
        while (this.issues.length > MAX_ISSUES) {
            var drop = -1;
            for (var i = 0; i < this.issues.length && drop < 0; i++) if (this.rec[this.issues[i]].status === "fixed") drop = i;
            if (drop < 0) drop = 0;
            delete this.rec[this.issues[drop]]; this.issues.splice(drop, 1);
        }
        var ids = Object.keys(this.rec);
        if (ids.length > MAX_TRACKED) ids.filter(function (id) { return !self.rec[id].entered; }).slice(0, ids.length - MAX_TRACKED).forEach(function (id) { delete self.rec[id]; });
    };

    // what the view draws, in entry order
    Board.prototype.list = function () {
        var self = this;
        return this.issues.map(function (id) {
            var R = self.rec[id], over = R.hist.filter(function (s) { return s.st === "bad" || s.st === "warn"; });
            var judged = R.hist.filter(function (s) { return s.st !== "na"; }), na = R.hist.filter(function (s) { return s.st === "na"; });
            var lastJ = judged.length ? judged[judged.length - 1] : null, lastOver = over.length ? over[over.length - 1] : null;
            var last = R.hist[R.hist.length - 1], c = self.cur[id];
            var nowSt = c && (c.over.length || c.ok.length) ? (c.over.length >= c.ok.length ? "over" : "ok") : null;   // the bar still running
            var nowWhy = nowSt === "ok" ? c.okWhy || null : null;
            return { id: id, kind: R.kind, key: R.key, scope: R.scope, status: R.status, seq: R.seq, since: R.since, reopened: R.reopened, cameBack: R.cameBack || null,
                     fixedAt: R.fixedAt || null, hist: R.hist.slice(), typical: median(over.map(function (s) { return s.v; })), typicalSt: lastOver ? lastOver.st : null,
                     worst: R.worst || null, lastJudged: lastJ, okRun: okRun(R), seen: over.length, judged: judged.length, notJudged: na.length,
                     nowNA: last && last.st === "na" ? last.reason : null, nowSt: nowSt, nowWhy: nowWhy, whyRun: whyRun(R), info: R.info || null, extra: R.extra || null };
        });
    };
    Board.prototype.counts = function () {
        var o = { open: 0, improving: 0, fixed: 0 }, self = this;
        this.issues.forEach(function (id) { o[self.rec[id].status]++; });
        return o;
    };
    Board.prototype.dismiss = function (id) {
        var i = this.issues.indexOf(id); if (i < 0) return false;
        var R = this.rec[id];
        if (R.status !== "fixed") this.muted[id] = 1;
        delete this.rec[id]; this.issues.splice(i, 1); this.rev++;
        return true;
    };
    Board.prototype.clearFixed = function () {
        var self = this, n = 0;
        this.issues.slice().forEach(function (id) { if (self.rec[id].status === "fixed") { self.dismiss(id); n++; } });
        return n;
    };

    return { Board: Board, HIST: HIST, ENTER_N: ENTER_N, ENTER_OF: ENTER_OF, FIXED_RUN: FIXED_RUN, MAX_ISSUES: MAX_ISSUES, MAX_TRACKED: MAX_TRACKED, idOf: idOf, score: score };
})();

if (typeof module !== "undefined" && module.exports) module.exports = IssueBoard;
