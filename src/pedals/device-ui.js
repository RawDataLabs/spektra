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
