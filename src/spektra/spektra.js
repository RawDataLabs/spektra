/*
 * Spektra — spectrum analyzer display for Max for Live (Max 9, v8ui)
 *
 * One script, two roles: analyzer (reads a device-local ring buffer~ written
 * by poke~, runs a Hann-windowed radix-2 FFT, averaging, fractional-octave
 * smoothing, slope tilt, peak hold, meters) and renderer (mgraphics).
 * Analysis runs only inside paint(), so it pauses when the view is hidden. Redraws are requested
 * through a RenderGate (render-gate.js): only while active/open, painted by Max, and changing.
 *
 * Messages (from live.* parameters via [s ---spektra_cfg]):
 *   ring <buffer>  meta <buffer>  sr <hz>  fft <0-3>  avg <0-3>  smooth <0-3>
 *   slope <dB/oct>  chan <0-4>  range <floor dB>  freeze <0/1>  resetpeak
 *   bigview <0/1>  active <0/1> (strip: View switch; 0 = hidden, no analysis, no redraws)  stats (console line)
 *   skin <0-5 | id>  (classic, dome, terrain, signal, glyph, bloom; src/shared/skin-theme.js)
 *   calm <0/1>       (animated skins: 1 = no animation, redraw only when something changes)
 * Group publishing (inline instance only, sent directly, needs group-core.js + group-store.js):
 *   pub <buffer>   this device's ---spektra_pub buffer~ (its name prefix is the member id)
 *   group <0-4>    Off / A-D     songbeat <beats>  (plugsync~, for bar numbers)     init (after live.thisdevice)
 *   out: selfid <id> | resetpeak | latency
 *   latency <ms before> <ms after> [<device and ms>...]   strip -> every view of this device (see "latency around Spektra")
 *
 * mgraphics → HTML canvas shim mapping (experiments/mockups/shim.js):
 *   set_source_rgba        → ctx.fillStyle / ctx.strokeStyle
 *   pattern_create_linear  → ctx.createLinearGradient (+ add_color_stop_rgba)
 *   move_to/line_to/close_path/rectangle/rectangle_rounded/arc → path ops
 *   fill/stroke (+_preserve) → ctx.fill/ctx.stroke (+ beginPath unless preserve)
 *   set_line_width/set_dash → ctx.lineWidth / ctx.setLineDash
 *   select_font_face/set_font_size/show_text/text_measure → ctx.font/fillText/measureText
 *   save/restore/translate → same
 * Glow is stacked wider semi-transparent strokes (no blur filters).
 */

autowatch = 0;
inlets = 1;
outlets = 1;

mgraphics.init();
mgraphics.relative_coords = 0;
mgraphics.autofill = 0;

var self = this;

// ------------------------------------------------------------------ constants
var RING = 65536;            // ring buffer~ length in samples (gen~ counter wraps here)
var SAFETY = 512;            // samples kept away from the write head
var F_MIN = 20, F_MAX = 20000, DB_TOP = 6;
var NPTS = 640;              // log-spaced display grid points
var FFT_SIZES = [2048, 4096, 8192, 16384];
var AVG_TAUS = [0.08, 0.3, 1.0, -1];           // seconds, -1 = infinite
var AVG_LABELS = ["Fast", "300 ms", "Slow", "Infinite"];
var SMOOTH_OCT = [0, 1 / 12, 1 / 6, 1 / 3];
var SMOOTH_LABELS = ["No smoothing", "1/12 oct", "1/6 oct", "1/3 oct"];
var CHAN_LABELS = ["Stereo", "Left", "Right", "Mid", "Side"];
var PEAK_DECAY_DB_S = 10;
var METER_FALL_DB_S = 20;
var METER_MIN_DB = -60;
var NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
var FONT = "Ableton Sans Medium";
var FONT_BOLD = "Ableton Sans Bold";

// ------------------------------------------------------------------ state
var cfg = { sr: 48000, fftIndex: 1, avgIndex: 1, smoothIndex: 2, slope: 4.5,
            chan: 0, floor: -90, freeze: 0, big: 0, skin: "classic", calm: 0 };

var ringBuf = null, metaBuf = null;
var eng = null;              // analyzer state, rebuilt on fft/sr change
var hover = null;            // {x, y} while mouse is over the plot
var lastPaint = 0;
var pal = null, palTime = 0;

// ------------------------------------------------------------------ messages
function ring(name) {
    try {
        ringBuf = new Buffer(String(name));
        if (ringBuf.framecount() < RING) ringBuf.send("sizeinsamps", RING, 3);
    } catch (e) { ringBuf = null; }
}
function meta(name) {
    try { metaBuf = new Buffer(String(name)); } catch (e) { metaBuf = null; }
}
function sr(v) { v = +v; if (v > 1000 && v !== cfg.sr) { cfg.sr = v; eng = null; } }
function fft(i) { i = clampInt(i, 0, 3); if (i !== cfg.fftIndex) { cfg.fftIndex = i; eng = null; } redraw(); }
function avg(i) { i = clampInt(i, 0, 3); if (i !== cfg.avgIndex) { cfg.avgIndex = i; if (eng) resetAverage(eng); } redraw(); }
function smooth(i) { i = clampInt(i, 0, 3); if (i !== cfg.smoothIndex) { cfg.smoothIndex = i; if (eng) buildGrid(eng); } redraw(); }
function slope(v) { cfg.slope = clamp(+v || 0, 0, 6); redraw(); }
function chan(i) { i = clampInt(i, 0, 4); if (i !== cfg.chan) { cfg.chan = i; if (eng) { resetAverage(eng); resetPeak(eng); } } redraw(); }
function range(v) { cfg.floor = clamp(+v || -90, -120, -30); redraw(); }
function freeze(v) {
    cfg.freeze = (+v) ? 1 : 0;
    if (eng) eng.frozen = cfg.freeze && eng.hasData ? copyArr(eng.dbRaw) : null;
    redraw();
}
function resetpeak() { if (eng) { resetPeak(eng); if (AVG_TAUS[cfg.avgIndex] < 0) resetAverage(eng); eng.meters.clip = [0, 0]; } redraw(); }
function bigview(v) { cfg.big = (+v) ? 1 : 0; if (gate) { gate.roleKnown = true; applyMotion(); } }
// ------------------------------------------------------------------ skins
// Classic draws below; the other skins draw through AlienSkins (src/alien), fed from this engine. Animated
// skins redraw at a frame cap (~30 fps window, ~15 fps strip) only while shown; Calm stops the animation
// (the skin's clock stops) and goes back to redrawing only when something changes.
var SKIN_CAP_BIG = 33, SKIN_CAP_STRIP = 66, SCOPE_N = 256;
var skinInst = null, skinT0 = Date.now(), skinCalmT = 0;
var skinSpec = { db: new Float64Array(NPTS), f: null, n: NPTS, floor: -90, top: DB_TOP, ok: false };
var skinPeak = new Float64Array(NPTS), skinFreeze = new Float64Array(NPTS);
function skinInfo() { return typeof SpektraSkins !== "undefined" ? SpektraSkins.get(cfg.skin) : { id: "classic", motion: false, analyzer: null }; }
function skinDrawable() { var S = skinInfo(); return !!(S.analyzer && typeof AlienSkins !== "undefined" && AlienSkins[S.analyzer] && typeof AlienKit !== "undefined"); }
function applyMotion() { if (gate) gate.setMotion(skinInfo().motion && !cfg.calm && skinDrawable() ? (cfg.big ? SKIN_CAP_BIG : SKIN_CAP_STRIP) : 0); }
function skin(v) {
    var id = typeof SpektraSkins !== "undefined" ? SpektraSkins.index(v) : "classic";
    if (id === cfg.skin) return;                          // unchanged (e.g. the Skin menu at load): nothing to redraw
    cfg.skin = id; skinInst = null; pal = computePalette(pal ? pal.bg : null);
    applyMotion(); redraw();
}
function calm(v) {
    var c = (+v) ? 1 : 0;
    if (c === cfg.calm) return;
    cfg.calm = c; if (c) skinCalmT = Date.now() - skinT0; else skinT0 = Date.now() - skinCalmT;
    applyMotion(); redraw();
}
function skinTime(now) { return (cfg.calm ? skinCalmT : now - skinT0) / 1000; }
function drawSkin(W, H, now) {
    var S = skinInfo();
    if (!skinInst || skinInst.id !== S.analyzer) skinInst = AlienSkins[S.analyzer]();
    var e = eng, ok = !!(e && e.hasData), i;
    skinSpec.ok = ok; skinSpec.floor = cfg.floor;
    if (e) {
        skinSpec.f = e.gridF;
        for (i = 0; i < NPTS; i++) {
            var sl = slopeDb(e.gridF[i], cfg.slope);
            skinSpec.db[i] = e.dbRaw[i] + sl;
            skinPeak[i] = e.peakRaw[i] + sl;
            if (e.frozen) skinFreeze[i] = e.frozen[i] + sl;
        }
    }
    var badges = [];                                      // the same badges as Classic, drawn by the skin
    if (cfg.chan !== 0) badges.push([CHAN_LABELS[cfg.chan].toUpperCase(), "accent"]);
    if (cfg.freeze) badges.push(["FROZEN", "ghost"]);
    if (AVG_TAUS[cfg.avgIndex] < 0) badges.push(["\u221e AVG", "label"]);
    var info = "FFT " + FFT_SIZES[cfg.fftIndex] + "  \u00b7  Avg " + AVG_LABELS[cfg.avgIndex] + "  \u00b7  " +
               SMOOTH_LABELS[cfg.smoothIndex] + "  \u00b7  Slope " + cfg.slope.toFixed(1) + " dB/oct  \u00b7  " +
               CHAN_LABELS[cfg.chan] + "  \u00b7  " + (cfg.sr / 1000).toFixed(1) + " kHz" + (cfg.calm ? "  \u00b7  calm" : "");
    skinInst.draw(mgraphics, W, H, skinSpec, ok ? skinPeak : null, ok && e.frozen ? skinFreeze : null,
                  e ? e.meters : null, skinTime(now), AlienKit.theme(pal.bg), { hover: hover && !overLatency() ? hover : null, badges: badges, info: info });
}

// ------------------------------------------------------------------ group publishing
// Ring channel 3 carries plugphasor~'s beat phase, written sample-aligned with L/R by poke~.
var grp = { group: 0, pubName: null, pubBuf: null, id: null, name: "Track", color: null, order: 0, pub: null,
            lastIdx: -1, lastWrite: 0, lastAnnounce: 0, lastBeats: -1, beat: 0, beatBase: 0, lastPh: 2,
            L: null, R: null, P: null, B: null, flat: null };
function pub(name) {
    grp.pubName = String(name);
    grp.id = grp.pubName.replace(/spektra_pub$/, "") || grp.pubName;
    try { grp.pubBuf = new Buffer(grp.pubName); } catch (e) { grp.pubBuf = null; }
    outlet(0, "selfid", grp.id);
}
function group(i) {
    var g = clampInt(i, 0, 4);
    if (g === grp.group) return;
    if (grp.group && !g && grp.id !== null) SpektraStore.retire(grp.id, SpektraStore.GROUPS[grp.group]);
    grp.group = g; grp.lastAnnounce = 0; grp.lastIdx = -1;
    if (g && !grp.pub) grp.pub = new SpektraGroup.Publisher(grp.name, cfg.sr);
}
function songbeat(b) {
    var want = Math.floor(+b) - grp.beat;               // align local beat count to Live's song position
    if (Math.abs(want - grp.beatBase) > 1) grp.beatBase = want;
}
function init() { trackInfo(); lat.ready = true; lat.dirty = true; }
function trackInfo() {
    try {
        var api = new LiveAPI(function () { }, "this_device canonical_parent");
        var n = api.get("name");
        grp.name = String(n && n.join ? n.join(" ") : n).replace(/^"|"$/g, "") || "Track";
        var c = api.get("color"); c = +(c && c.length !== undefined ? c[0] : c);
        if (c >= 0) grp.color = [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
        var m = /\btracks (\d+)/.exec(String(api.path)); grp.order = m ? +m[1] : (/return_tracks (\d+)/.test(String(api.path)) ? 1000 : 2000);
    } catch (e) { /* not in Live */ }
}
function publishStep(now) {
    if (!grp.group || !grp.pubBuf || grp.id === null) return;
    var st = publishAudio(now);
    if (st === "live") grp.playT = now;
    if (st !== "silent") grp.audioT = now;
    // Heartbeat even while stopped or silent, so the Group window can list this track and say what it waits for.
    if (now - grp.lastAnnounce > 1000) {
        if (now - (grp.infoT || 0) > 5000) { trackInfo(); grp.infoT = now; }   // follow track renames / colour changes
        if (grp.pub) grp.pub.name = grp.name;
        var state = now - (grp.playT || 0) < 1500 ? "live" : (now - (grp.audioT || 0) < 1500 ? "stopped" : "silent");
        SpektraStore.announce({ id: grp.id, group: SpektraStore.GROUPS[grp.group], name: grp.name, color: grp.color,
                                order: grp.order, buf: grp.pubName, state: state, beats: grp.pub ? grp.pub.beats : 0,
                                lat: lat.cur ? { b: lat.cur.beforeMs, a: lat.cur.afterMs, d: lat.cur.devices } : undefined });
        grp.lastAnnounce = now;
    }
}
// Reads the new ring samples and feeds the publisher. Returns "live" (transport running),
// "stopped" (audio but the beat phase is not moving) or "silent" (no new samples: DSP off).
function publishAudio(now) {
    if (!ringBuf || !metaBuf) return "silent";
    var idx;
    try { idx = readIndex(); } catch (e) { return "silent"; }
    if (grp.lastIdx < 0) { grp.lastIdx = idx; return "silent"; }
    var n = (idx - grp.lastIdx + RING) % RING;
    grp.lastIdx = idx;
    if (n === 0) return "silent";
    if (n > 24000) return "stopped";                     // stalled: skip the gap
    if (!grp.L) { grp.L = new Float32Array(24000); grp.R = new Float32Array(24000); grp.P = new Float32Array(24000); grp.B = new Float64Array(24000); }
    var end = (idx + 1 - SAFETY + RING) % RING;
    try { readRing(1, end, n, grp.L); readRing(2, end, n, grp.R); readRing(3, end, n, grp.P); } catch (e) { return "silent"; }
    var P = grp.P, wraps = 0, i;
    // Transport stops inside this block: plugphasor~ jumps to 0 (or holds) and stays. Use only the
    // samples before the hold, so neither the jump nor the stopped samples become part of a beat.
    var k = n;
    while (k > 1 && P[k - 1] === P[k - 2]) k--;
    if (n - k < HOLD_MIN) k = n; else k--;               // k = first sample of the trailing hold
    if (k <= 1) { stopPublisher(now); return "stopped"; }
    if (grp.lastPh > 1) grp.lastPh = P[0];               // first block after load or a stop: no wrap to count yet
    for (i = 0; i < k; i++) {
        if (P[i] < grp.lastPh - 0.5) { grp.beat++; wraps++; }
        grp.lastPh = P[i];
        grp.B[i] = grp.beat + grp.beatBase;
    }
    var dph = P[k - 1] - P[0] + wraps;
    if (!(dph > 1e-6)) { stopPublisher(now); return "stopped"; }
    if (!grp.pub) grp.pub = new SpektraGroup.Publisher(grp.name, cfg.sr);
    if (grp.pub.sr !== cfg.sr) grp.pub.reset(cfg.sr);
    grp.pub.process(grp.L, grp.R, P, grp.B, k, (k - 1) / dph);
    grp.stopped = false;
    writeSummary(now, false);
    if (k < n) { stopPublisher(now); return "stopped"; }
    return "live";
}
var HOLD_MIN = 32;                                       // samples of unchanged phase that mean "stopped"
// Stopped: drop the unfinished beat (it would otherwise be folded in on the next Play), start the
// next beat from scratch, and make sure the last finished beat is in the buffer. Once per stop.
function stopPublisher(now) {
    if (grp.stopped) return;
    grp.stopped = true;
    grp.lastPh = 2;
    if (grp.pub) { grp.pub.dropPartial(); writeSummary(now, true); }
}
function writeSummary(now, force) {
    if (grp.pub.beats !== grp.lastBeats && (force || now - grp.lastWrite > 200)) {
        grp.pub.latency = lat.cur;
        grp.flat = SpektraStore.serialize(grp.pub, grp.flat);
        try { grp.pubBuf.poke(1, 0, Array.prototype.slice.call(grp.flat)); } catch (e2) { }
        grp.lastBeats = grp.pub.beats; grp.lastWrite = now;
    }
}
function bang() { redraw(); }

// ------------------------------------------------------------------ latency around Spektra
// Live's delay compensation lines up the audio of tracks, but not beat-time information after a device with
// latency. Spektra writes the beat phase next to the audio, so the two can be off by up to that latency.
// The strip instance sums the latency of the devices before Spektra and only reports it: no reading is shifted.
// Switched-off devices count: Live keeps their latency. Inside a Rack the walk continues at the Rack's own
// place in its chain; the latency an enclosing Rack reports is left out, as it covers the chain Spektra is in.
var LAT_RESCAN_MS = 5000, LAT_MIN_GAP_MS = 250, LAT_LEVELS = 12;
var lat = { ready: false, dirty: true, t: 0, cur: null, key: "", api: {}, obs: {}, shown: { before: 0, after: 0, names: [] }, box: null };

// levels: [{ self: index, devices: [{ name, ms, on }] }], innermost chain first
function sumLatency(levels) {
    var out = { beforeMs: 0, afterMs: 0, devices: [] };
    for (var l = levels.length - 1; l >= 0; l--) {
        levels[l].devices.forEach(function (d, i) {
            if (i === levels[l].self || !(d.ms > 0) || !isFinite(d.ms)) return;
            if (i > levels[l].self) { out.afterMs += d.ms; return; }
            out.beforeMs += d.ms;
            out.devices.push([d.name, Math.round(d.ms * 100) / 100, d.on ? 1 : 0]);
        });
    }
    out.beforeMs = Math.round(out.beforeMs * 100) / 100; out.afterMs = Math.round(out.afterMs * 100) / 100;
    return out;
}
function latIds(v) {                                     // ["id", 5, "id", 6] -> [5, 6]
    var out = [];
    if (v && v.length !== undefined && typeof v !== "string") for (var i = 0; i + 1 < v.length; i++) if (String(v[i]) === "id" && +v[i + 1] > 0) { out.push(+v[i + 1]); i++; }
    return out;
}
function latNum(v) { return v === null || v === undefined || v === "" ? NaN : +(v.length !== undefined && typeof v !== "string" ? v[0] : v); }
function latApi(id) { return lat.api[id] || (lat.api[id] = new LiveAPI(function () { }, "id " + id)); }
// one observer per object and property; a notification only asks for a new scan (never made from a callback)
function latWatch(id, prop, keep) {
    var k = id + ":" + prop;
    keep[k] = true;
    if (lat.obs[k]) return;
    var o = new LiveAPI(function () { lat.dirty = true; }, "id " + id);
    lat.obs[k] = o; o.property = prop;
}
function latDrop(keep, used) {
    var k;
    for (k in lat.obs) if (!keep[k]) { try { lat.obs[k].property = ""; } catch (e) { } delete lat.obs[k]; }
    for (k in lat.api) if (!used[k]) delete lat.api[k];
}
// The chain as Live reports it, or null when it can't be read.
function scanLatency() {
    var levels = [], keep = {}, used = {}, me = lat.me || (lat.me = new LiveAPI(function () { }, "this_device")), cur = +me.id, up = latIds(me.get("canonical_parent"))[0];
    for (var n = 0; n < LAT_LEVELS; n++) {
        if (!(cur > 0) || !up) return null;
        var parent = latApi(up), ids = latIds(parent.get("devices")), at = ids.indexOf(cur);
        used[up] = true;
        if (at < 0) return null;
        latWatch(up, "devices", keep);
        levels.push({ self: at, devices: ids.map(function (id, i) {
            if (i === at) return null;
            var d = latApi(id), ms = latNum(d.get("latency_in_ms")), smp = latNum(d.get("latency_in_samples")), nm = d.get("name");
            used[id] = true;
            latWatch(id, "latency_in_samples", keep); latWatch(id, "is_active", keep);
            return { name: String(nm && nm.join ? nm.join(" ") : nm).replace(/^"|"$/g, ""), ms: isFinite(ms) ? ms : smp * 1000 / cfg.sr, on: latNum(d.get("is_active")) !== 0 };
        }) });
        if (!/Chain/.test(String(parent.type))) { latDrop(keep, used); return sumLatency(levels); }
        cur = latIds(parent.get("canonical_parent"))[0]; up = cur ? latIds(latApi(cur).get("canonical_parent"))[0] : 0;
        if (cur) used[cur] = true;
    }
    return null;
}
// Strip instance, from the publishing Task: after a notification (at most 4 times per second), else every 5 s.
function latStep(now) {
    if (!lat.ready || now - lat.t < (lat.dirty ? LAT_MIN_GAP_MS : LAT_RESCAN_MS)) return;
    lat.t = now; lat.dirty = false;
    var r = null;
    try { r = scanLatency(); } catch (e) { /* not in Live, or a device went away during the scan: next time */ }
    var key = JSON.stringify(r);
    if (key !== lat.key) { lat.key = key; lat.cur = r; grp.lastAnnounce = 0; }   // tell the group on the next step
    var msg = r ? [r.beforeMs, r.afterMs].concat(r.devices.map(function (d) { return d[0] + " " + fmtMs(d[1]) + (d[2] ? "" : " (off)"); })) : [0, 0];
    latency.apply(null, msg);
    outlet.apply(null, [0, "latency"].concat(msg));      // the Big View; repeated on every scan: it may load after this one
}
function latency(before, after) {
    var s = { before: Math.max(0, +before || 0), after: Math.max(0, +after || 0), names: Array.prototype.slice.call(arguments, 2).map(String) };
    if (JSON.stringify(s) === JSON.stringify(lat.shown)) return;
    lat.shown = s;
    redraw();
}
function fmtMs(v) { return (v < 0.1 ? v.toFixed(2) : v.toFixed(1)) + " ms"; }

// Something shown changed (message, click): draw soon, if this view is shown at all. Hover goes through the tick.
function redraw() { if (!gate) return; gate.dirty = true; gate.tick(Date.now(), viewShown(), true); }

// ------------------------------------------------------------------ animation
// Publishing has its own Task (strip instance): it runs whether or not anything is drawn and is
// not tied to the paint tick. The draw Task keeps the theme current and requests a redraw only
// when the gate allows it (see render-gate.js) and the picture can change.
var pubTask = new Task(function () { if (!cfg.big) { var t0 = Date.now(); latStep(t0); publishStep(t0); pubMs += Date.now() - t0; } }, this);
pubTask.interval = 33;
pubTask.repeat();
var gate = new RenderGate("spectrum"), wfit = new WindowFit(200, 120), pubMs = 0;
var tick = new Task(function () {
    var now = Date.now();
    if (cfg.big) { if (wfit.step(self, now)) gate.dirty = true; }
    checkTheme(now);
    var shown = viewShown();
    if (cfg.big && wfit.shown(shown, now)) { gate.dirty = true; if (eng) eng.stale = true; }   // opened: start from the current audio
    if (gate.active && shown !== false) gate.tick(now, shown, gate.dirty || !idleNow());
}, this);
tick.interval = 33;
tick.repeat();

function active(v) {
    var away = gate.setActive(v, Date.now());
    if (away > 1000 && eng) eng.stale = true;            // hidden for a while: show the current audio, not the old average
}
function stats() {
    var extra = cfg.big ? "window " + (viewShown() === false ? "closed" : "open") + ", " + wfit.writes + " resize writes" :
        "publishing " + pubMs + " ms" + (grp.group ? "" : " (Group \u2013: not publishing)");
    pubMs = 0; wfit.writes = 0;
    gate.report(Date.now(), "Spektra" + (grp.name ? " (" + grp.name + ")" : "") + (cfg.big ? " Big View" : " strip Spec"), extra);
}
// window instance: closed window = not shown. If Max paints while the window reads as closed,
// the reading is wrong here: stop trusting it (fail towards drawing).
var winTrusted = true;
function viewShown() {
    if (!cfg.big || !winTrusted) return undefined;
    try { var w = self.patcher.wind; return w ? !!w.visible : undefined; } catch (e) { return undefined; }
}
// Idle: the last frames were identical and the input is still silent (or DSP is off).
var idle = { frames: 0, sig: 0, idx: -1, L: new Float32Array(2048), R: new Float32Array(2048) };
var SILENT = 1e-6;                                       // -120 dBFS
function idleNow() {
    if (idle.frames < 2) return false;
    if (!ringBuf || !metaBuf) return true;
    var idx; try { idx = readIndex(); } catch (e) { return false; }
    var n = idle.idx < 0 ? 2048 : (idx - idle.idx + RING) % RING;
    idle.idx = idx;
    if (n === 0) return true;                            // DSP off
    n = Math.min(n, 2048);
    try { readRing(1, (idx + 1 - SAFETY + RING) % RING, n, idle.L); readRing(2, (idx + 1 - SAFETY + RING) % RING, n, idle.R); } catch (e2) { return false; }
    for (var i = 0; i < n; i++) if (idle.L[i] > SILENT || idle.L[i] < -SILENT || idle.R[i] > SILENT || idle.R[i] < -SILENT) { idle.frames = 0; return false; }
    return true;
}
// Theme: re-read every 500 ms outside paint; a failed read keeps the last good palette.
function checkTheme(now) {
    if (now - palTime < 500) return;
    palTime = now;
    var bg = readColor("live_lcd_bg");
    if (!bg) return;
    if (!pal || !sameColor(bg, pal.bg)) { pal = computePalette(bg); gate.dirty = true; }
}

function notifydeleted() {
    tick.cancel(); pubTask.cancel();
    lat.ready = false; latDrop({}, {});
    if (grp.group && grp.id !== null && typeof SpektraStore !== "undefined") SpektraStore.retire(grp.id, SpektraStore.GROUPS[grp.group]);
}

function fitToWindow() { return wfit.step(self, Date.now()); }   // see WindowFit (render-gate.js)

// ------------------------------------------------------------------ math utils
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function clampInt(v, lo, hi) { return clamp(Math.round(+v || 0), lo, hi); }
function copyArr(a) { var b = new Float64Array(a.length); b.set(a); return b; }
function lin2db(p) { return 10 * Math.log(p > 1e-30 ? p : 1e-30) / Math.LN10; }  // power → dB
function amp2db(a) { return 20 * Math.log(a > 1e-15 ? a : 1e-15) / Math.LN10; }
function log2(x) { return Math.log(x) / Math.LN2; }

// Slope tilt in dB at frequency f, pivoting at 1 kHz.
function slopeDb(f, dbPerOct) { return dbPerOct * log2(f / 1000); }

// Note name with cents, e.g. 440 → "A4 +0c"
function noteName(f) {
    if (!(f > 0)) return "";
    var midi = 69 + 12 * log2(f / 440);
    var n = Math.round(midi);
    var cents = Math.round((midi - n) * 100);
    var name = NOTE_NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
    return name + " " + (cents >= 0 ? "+" : "") + cents + "c";
}

function fmtHz(f) {
    if (f < 100) return f.toFixed(1) + " Hz";
    if (f < 1000) return f.toFixed(0) + " Hz";
    return (f / 1000).toFixed(f < 10000 ? 2 : 1) + " kHz";
}
function fmtDb(d) { return (d > 0 ? "+" : (d < 0 ? "\u2212" : "")) + Math.abs(d).toFixed(1) + " dB"; }

// ------------------------------------------------------------------ FFT
function makeEngine(n, rate) {
    var e = { n: n, sr: rate, bins: n / 2 + 1 };
    e.win = new Float64Array(n);
    for (var i = 0; i < n; i++) e.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    e.re = new Float64Array(n); e.im = new Float64Array(n);
    e.rev = new Uint32Array(n);
    var bits = Math.round(log2(n));
    for (i = 0; i < n; i++) {
        var r = 0, x = i;
        for (var b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
        e.rev[i] = r;
    }
    e.cosT = new Float64Array(n / 2); e.sinT = new Float64Array(n / 2);
    for (i = 0; i < n / 2; i++) { e.cosT[i] = Math.cos(2 * Math.PI * i / n); e.sinT[i] = Math.sin(2 * Math.PI * i / n); }
    e.pw = new Float64Array(e.bins);       // instantaneous power
    e.avgP = new Float64Array(e.bins);     // averaged power
    e.prefix = new Float64Array(e.bins + 1);
    e.L = new Float32Array(24000); e.R = new Float32Array(24000);
    e.gridF = new Float64Array(NPTS); e.kl = new Float64Array(NPTS); e.kh = new Float64Array(NPTS); e.kc = new Float64Array(NPTS);
    e.dbRaw = new Float64Array(NPTS);       // smoothed dB, before slope
    e.peakRaw = new Float64Array(NPTS);
    e.frozen = null;
    e.hasData = false;
    e.lastIdx = -1; e.lastT = 0;
    e.meters = { pk: [0, 0], hold: [0, 0], holdT: [0, 0], ms: [0, 0], eLR: 0, eLL: 0, eRR: 0, corr: 0, clip: [0, 0] };
    for (i = 0; i < NPTS; i++) e.gridF[i] = F_MIN * Math.pow(F_MAX / F_MIN, i / (NPTS - 1));
    resetAverage(e); resetPeak(e); buildGrid(e);
    return e;
}

// In-place iterative radix-2 complex FFT (forward, e^{-i2πkn/N}).
function fftRun(e, re, im) {
    var n = e.n, rev = e.rev, i, j, t;
    for (i = 0; i < n; i++) {
        j = rev[i];
        if (j > i) { t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (var size = 2; size <= n; size <<= 1) {
        var half = size >> 1, step = n / size;
        for (i = 0; i < n; i += size) {
            for (j = 0, t = 0; j < half; j++, t += step) {
                var a = i + j, b = a + half;
                var c = e.cosT[t], s = e.sinT[t];
                var tr = re[b] * c + im[b] * s;
                var ti = im[b] * c - re[b] * s;
                re[b] = re[a] - tr; im[b] = im[a] - ti;
                re[a] += tr; im[a] += ti;
            }
        }
    }
}

// Fill e.pw with single-sided power, scaled so a full-scale sine reads 0 dB.
// mode: 0 stereo (power average of L and R, one complex FFT), 1 L, 2 R, 3 mid, 4 side.
function computePower(e, L, R, off, mode) {
    var n = e.n, re = e.re, im = e.im, w = e.win, i, k;
    var scale = 16 / (n * n);                 // (4/N)^2: Hann coherent gain 0.5, single-sided x2
    if (mode === 0) {
        for (i = 0; i < n; i++) { re[i] = L[off + i] * w[i]; im[i] = R[off + i] * w[i]; }
        fftRun(e, re, im);
        for (k = 0; k < e.bins; k++) {
            var m = (n - k) & (n - 1);
            var xr = 0.5 * (re[k] + re[m]), xi = 0.5 * (im[k] - im[m]);
            var yr = 0.5 * (im[k] + im[m]), yi = -0.5 * (re[k] - re[m]);
            e.pw[k] = 0.5 * (xr * xr + xi * xi + yr * yr + yi * yi) * scale;
        }
    } else {
        for (i = 0; i < n; i++) {
            var l = L[off + i], r = R[off + i], v;
            if (mode === 1) v = l; else if (mode === 2) v = r; else if (mode === 3) v = 0.5 * (l + r); else v = 0.5 * (l - r);
            re[i] = v * w[i]; im[i] = 0;
        }
        fftRun(e, re, im);
        for (k = 0; k < e.bins; k++) e.pw[k] = (re[k] * re[k] + im[k] * im[k]) * scale;
    }
}

function resetAverage(e) { e.avgCount = 0; for (var k = 0; k < e.bins; k++) e.avgP[k] = 0; }
function resetPeak(e) { for (var i = 0; i < NPTS; i++) e.peakRaw[i] = -300; }

// Exponential (or cumulative, for Infinite) power averaging per bin.
function applyAverage(e, dt) {
    var tau = AVG_TAUS[cfg.avgIndex], k;
    if (tau < 0) {
        e.avgCount++;
        var inv = 1 / e.avgCount;
        for (k = 0; k < e.bins; k++) e.avgP[k] += (e.pw[k] - e.avgP[k]) * inv;
    } else {
        var a = e.avgCount === 0 ? 1 : 1 - Math.exp(-dt / tau);
        e.avgCount++;
        for (k = 0; k < e.bins; k++) e.avgP[k] += (e.pw[k] - e.avgP[k]) * a;
    }
}

// Display grid: per log-frequency point, the bin interval it integrates over.
function buildGrid(e) {
    var b = SMOOTH_OCT[cfg.smoothIndex], perBin = e.n / e.sr, maxK = e.bins - 1;
    var halfStep = Math.pow(F_MAX / F_MIN, 0.5 / (NPTS - 1));
    for (var i = 0; i < NPTS; i++) {
        var f = e.gridF[i], lo, hi;
        if (b > 0) { lo = f * Math.pow(2, -b / 2); hi = f * Math.pow(2, b / 2); }
        else { lo = f / halfStep; hi = f * halfStep; }
        e.kc[i] = clamp(f * perBin, 0, maxK);
        e.kl[i] = clamp(lo * perBin, 0, maxK);
        e.kh[i] = clamp(hi * perBin, 0, maxK);
    }
}

// Fractional-octave smoothing: mean power over [kl, kh] (bins treated as
// unit-width cells), linear interpolation when the band is under one bin.
// With smoothing off, the max bin within the pixel band is used.
function smoothToGrid(e) {
    var P = e.avgP, S = e.prefix, k, i, maxK = e.bins - 1;
    S[0] = 0;
    for (k = 0; k < e.bins; k++) S[k + 1] = S[k] + P[k];
    var off = cfg.smoothIndex === 0;
    for (i = 0; i < NPTS; i++) {
        var kl = e.kl[i], kh = e.kh[i], p;
        if (kh - kl <= 1) {
            var j = Math.floor(e.kc[i]), t = e.kc[i] - j;
            p = j >= maxK ? P[maxK] : P[j] * (1 - t) + P[j + 1] * t;
        } else if (off) {
            p = 0;
            for (k = Math.ceil(kl); k <= Math.floor(kh); k++) if (P[k] > p) p = P[k];
        } else {
            p = (cumAt(S, P, kh, maxK) - cumAt(S, P, kl, maxK)) / (kh - kl);
        }
        e.dbRaw[i] = lin2db(p);
    }
}
function cumAt(S, P, x, maxK) {
    var u = x + 0.5, j = Math.floor(u);
    if (j > maxK) return S[maxK + 1];
    return S[j] + (u - j) * P[j];
}

// ------------------------------------------------------------------ source
function peekInto(ch, start, count, out, at) {
    var a = ringBuf.peek(ch, start, count);
    if (typeof a === "number") { out[at] = a; return; }
    for (var i = 0; i < count; i++) out[at + i] = a[i];
}
function readRing(ch, end, len, out) {
    var start = end - len;
    while (start < 0) start += RING;
    if (start + len <= RING) peekInto(ch, start, len, out, 0);
    else { var a = RING - start; peekInto(ch, start, a, out, 0); peekInto(ch, 0, len - a, out, a); }
}
function readIndex() {
    var v = metaBuf.peek(1, 0, 1);
    if (typeof v !== "number") v = v[0];
    return Math.floor(v) % RING;
}

// Local copy of the most recent audio: each frame peeks only the samples that arrived since the
// last one (not the whole FFT window), then assembles the window from the copy. Fewer and smaller
// peeks: less garbage on Max's main thread, which every Spektra shares.
var HIST = 32768;
function readHistory(e, end, len, newCount) {
    if (!e.hL) { e.hL = new Float32Array(HIST); e.hR = new Float32Array(HIST); e.hw = 0; e.histFill = 0; e.tmp = new Float32Array(24000); }
    var read = e.histFill < len ? len : newCount;
    if (read > 0) {
        readRing(1, end, read, e.tmp); histPut(e, e.hL, e.tmp, read, false);
        readRing(2, end, read, e.tmp); histPut(e, e.hR, e.tmp, read, true);
        e.histFill = Math.min(HIST, e.histFill + read);
    }
    var start = (e.hw - len + HIST) % HIST, a = Math.min(len, HIST - start);
    e.L.set(e.hL.subarray(start, start + a), 0); e.R.set(e.hR.subarray(start, start + a), 0);
    if (a < len) { e.L.set(e.hL.subarray(0, len - a), a); e.R.set(e.hR.subarray(0, len - a), a); }
}
function histPut(e, h, src, n, advance) {
    var w = e.hw, a = Math.min(n, HIST - w);
    h.set(src.subarray(0, a), w);
    if (a < n) h.set(src.subarray(a, n), 0);
    if (advance) e.hw = (w + n) % HIST;
}

// ------------------------------------------------------------------ analysis step
function update(now) {
    if (!eng || eng.n !== FFT_SIZES[cfg.fftIndex] || eng.sr !== cfg.sr) {
        var frozen = eng ? eng.frozen : null;
        eng = makeEngine(FFT_SIZES[cfg.fftIndex], cfg.sr);
        eng.frozen = frozen;
    }
    var e = eng;
    var dt = e.lastT ? (now - e.lastT) / 1000 : 0.033;
    if (dt < 0.012) return;
    if (dt > 0.5) dt = 0.5;
    e.lastT = now;
    if (!ringBuf || !metaBuf) return;

    var idx;
    try { idx = readIndex(); } catch (err) { return; }
    var newCount = e.lastIdx < 0 ? 0 : (idx - e.lastIdx + RING) % RING;
    e.lastIdx = idx;
    if (e.stale) {                                       // shown again after a while: start from the current audio
        e.stale = false; e.histFill = 0;
        if (AVG_TAUS[cfg.avgIndex] >= 0) resetAverage(e);
        resetPeak(e);
    }
    if (newCount > 24000) newCount = 24000;
    var len = Math.max(e.n, newCount);
    var end = (idx + 1 - SAFETY + RING) % RING;
    try { readHistory(e, end, len, newCount); } catch (err2) { return; }

    updateMeters(e, e.L, e.R, len - newCount, newCount, dt, now);
    if (newCount === 0 && e.hasData) return;   // DSP off: keep last spectrum

    computePower(e, e.L, e.R, len - e.n, cfg.chan);
    applyAverage(e, dt);
    smoothToGrid(e);
    var dec = PEAK_DECAY_DB_S * dt;
    for (var i = 0; i < NPTS; i++) {
        var p = e.peakRaw[i] - dec;
        e.peakRaw[i] = e.dbRaw[i] > p ? e.dbRaw[i] : p;
    }
    e.hasData = true;
    if (cfg.freeze && !e.frozen) e.frozen = copyArr(e.dbRaw);
}

function updateMeters(e, L, R, off, count, dt, now) {
    var m = e.meters, pk = [0, 0], sLL = 0, sRR = 0, sLR = 0, i;
    for (i = off; i < off + count; i++) {
        var l = L[i], r = R[i], al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
        if (al > pk[0]) pk[0] = al;
        if (ar > pk[1]) pk[1] = ar;
        sLL += l * l; sRR += r * r; sLR += l * r;
    }
    var fall = Math.pow(10, -METER_FALL_DB_S * dt / 20);
    var aRms = 1 - Math.exp(-dt / 0.3), aCor = 1 - Math.exp(-dt / 0.5);
    var ms = count > 0 ? [sLL / count, sRR / count] : [0, 0];
    for (var c = 0; c < 2; c++) {
        m.pk[c] = Math.max(pk[c], m.pk[c] * fall);
        if (pk[c] >= m.hold[c]) { m.hold[c] = pk[c]; m.holdT[c] = now; }
        else if (now - m.holdT[c] > 1500) m.hold[c] *= fall;
        if (pk[c] >= 1) m.clip[c] = 1;
        m.ms[c] += (ms[c] - m.ms[c]) * aRms;
    }
    var n = count > 0 ? count : 1;
    m.eLR += (sLR / n - m.eLR) * aCor;
    m.eLL += (sLL / n - m.eLL) * aCor;
    m.eRR += (sRR / n - m.eRR) * aCor;
    var den = Math.sqrt(m.eLL * m.eRR);
    m.corr = den > 1e-10 ? clamp(m.eLR / den, -1, 1) : 0;
    m.active = den > 1e-10;
    if (cfg.skin !== "classic") {                        // newest SCOPE_N sample pairs (decimated x2) for the Signal skin's sigil
        var sc = m.scope || (m.scope = { L: new Float32Array(SCOPE_N), R: new Float32Array(SCOPE_N), n: SCOPE_N }), end = off + count;
        for (i = 0; i < SCOPE_N; i++) { var j = end - (SCOPE_N - i) * 2; if (j < 0) j = 0; sc.L[i] = L[j]; sc.R[i] = R[j]; }
    }
}

// ------------------------------------------------------------------ palette
// Background derived from Live's theme (live_lcd_bg); accent picked per theme
// family by background luminance: dark → Ice, mid → Amber, light → Indigo.
function luma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1]; }

var DEFAULT_BG = [0.08, 0.085, 0.095, 1];
function computePalette(bg) { return SpektraSkins.palette("analyzer", cfg.skin, bg, pal); }   // src/shared/skin-theme.js

// ------------------------------------------------------------------ geometry
function freqToX(f, r) { return r.x + r.w * Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN); }
function xToFreq(x, r) { return F_MIN * Math.pow(F_MAX / F_MIN, (x - r.x) / r.w); }
function dbToY(db, r) { return r.y + r.h * (DB_TOP - db) / (DB_TOP - cfg.floor); }

function layout(W, H) {
    var big = H >= 220;
    var L = { big: big, W: W, H: H };
    var mw = big ? 86 : 42, head = big ? 26 : 0;
    L.plot = { x: 1, y: 1 + head, w: W - mw - 3, h: H - 2 - head };
    L.meter = { x: W - mw, y: 1 + head, w: mw - 1, h: H - 2 - head };
    L.fs = big ? 11 : 8.5;
    return L;
}

// ------------------------------------------------------------------ drawing
function rgba(c, a) { mgraphics.set_source_rgba(c[0], c[1], c[2], a === undefined ? c[3] : a); }
function text(s, x, y) { mgraphics.move_to(x, y); mgraphics.show_text(s); }
function textW(s) { var m = mgraphics.text_measure(s); return m[0]; }

// Every layer is drawn on its own: an exception in one (bad data, a Max API error) drops only that
// layer for this frame, never leaves a cleared or half-drawn view. The first error is posted.
var paintErr = { n: 0, t: 0 };
function layer(fn, a, b) {
    try { fn(a, b); return true; }
    catch (e) {
        try { mgraphics.new_path(); } catch (e2) { }
        paintErr.n++;
        if (Date.now() - paintErr.t > 10000) { paintErr.t = Date.now(); try { post("Spektra paint error (" + (fn.name || "layer") + "): " + e + "\n"); } catch (e3) { } }
        return false;
    }
}
function paint() {
    var now = Date.now(), ok = true;
    if (cfg.big && now - lastPaint > 1000 && eng) eng.stale = true;   // window just opened: no old average
    lastPaint = now;
    if (cfg.big && viewShown() === false) winTrusted = false;
    if (!pal) pal = computePalette();
    ok = layer(update, now) && ok;

    var sz = mgraphics.size, W = sz[0], H = sz[1];
    var Lo = layout(W, H);
    if (cfg.skin !== "classic" && skinDrawable()) {      // alien skin: it draws background, plot, badges, meters and readout
        ok = layer(function drawSkinLayer() { drawSkin(W, H, now); }) && ok;
        ok = layer(drawLatency, Lo, AlienKit.last) && ok;  // over the skin, where its badges and header end
        var sg = frameSig(Lo);
        idle.frames = sg === idle.sig ? idle.frames + 1 : 0; idle.sig = sg;
        if (idle.frames === 0) idle.idx = -1;
        gate.painted(now, Date.now() - now, !ok);
        return;
    }
    ok = layer(drawBackground, Lo) && ok;
    ok = layer(drawGrid, Lo.plot, Lo) && ok;
    if (eng && eng.hasData) {
        if (eng.frozen) ok = layer(drawFreeze, Lo.plot) && ok;
        ok = layer(drawCurve, Lo.plot) && ok;
        ok = layer(drawPeak, Lo.plot) && ok;
    }
    ok = layer(drawBadges, Lo) && ok;
    if (Lo.big) ok = layer(drawHeader, Lo) && ok;
    ok = layer(drawMeters, Lo.meter, Lo) && ok;
    ok = layer(drawLatency, Lo, ends) && ok;
    if (hover && !overLatency()) ok = layer(drawReadout, Lo.plot, Lo) && ok;
    var sig = frameSig(Lo);
    idle.frames = sig === idle.sig ? idle.frames + 1 : 0; idle.sig = sig;
    if (idle.frames === 0) idle.idx = -1;
    gate.painted(now, Date.now() - now, !ok);
}
// What the frame shows, quantised to half pixels / 0.1 dB: identical signatures = identical frames.
function frameSig(Lo) {
    var h = 7, i, r = Lo.plot;
    var add = function (v) { h = (h * 31 + (isFinite(v) ? Math.round(v * 2) : 99991)) | 0; };
    var lo = cfg.floor - 40;                             // below anything the slope can lift into view
    if (eng && eng.hasData) for (i = 0; i < NPTS; i++) { add(Math.max(lo, eng.dbRaw[i]) * 2); add(Math.max(lo, eng.peakRaw[i]) * 2); }
    if (eng) { var m = eng.meters; for (i = 0; i < 2; i++) { add(Math.max(METER_MIN_DB, amp2db(m.pk[i])) * 5); add(Math.max(METER_MIN_DB, amp2db(m.hold[i])) * 5); add(Math.max(METER_MIN_DB, lin2db(m.ms[i])) * 5); add(m.clip[i]); } add(m.corr * 100); add(eng.frozen ? 1 : 0); }
    add(hover ? hover.x * 2 : -7); add(hover ? hover.y * 2 : -7);
    add(lat.shown.before * 50); add(lat.shown.after * 50); add(lat.shown.names.join().length);
    add(W0(Lo)); add(cfg.floor); add(cfg.slope * 10); add(cfg.chan); add(cfg.fftIndex); add(cfg.avgIndex); add(cfg.smoothIndex);
    return h;
}
function W0(Lo) { return Lo.W * 10000 + Lo.H; }

// Opaque over the whole rectangle, corners included: nothing under the view can show through.
function drawBackground(Lo) {
    rgba(pal.corner); mgraphics.rectangle(0, 0, Lo.W, Lo.H); mgraphics.fill();
    var g = mgraphics.pattern_create_linear(0, 0, 0, Lo.H);
    g.add_color_stop_rgba(0, pal.bgTop[0], pal.bgTop[1], pal.bgTop[2], 1);
    g.add_color_stop_rgba(1, pal.bgBot[0], pal.bgBot[1], pal.bgBot[2], 1);
    mgraphics.set_source(g);
    mgraphics.rectangle_rounded(0, 0, Lo.W, Lo.H, 6, 6);
    mgraphics.fill();
    // separators
    rgba(pal.gridMajor);
    mgraphics.set_line_width(1);
    mgraphics.move_to(Lo.meter.x - 1.5, Lo.meter.y + 3); mgraphics.line_to(Lo.meter.x - 1.5, Lo.meter.y + Lo.meter.h - 3);
    mgraphics.stroke();
}

var GRID_F = [20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 400, 500, 600, 700, 800, 900,
              1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000];
var LABEL_F_BIG = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
var LABEL_F_SMALL = [50, 100, 200, 500, 1000, 2000, 5000, 10000];

function drawGrid(r, Lo) {
    var i, x, y, db;
    mgraphics.set_line_width(1);
    for (i = 0; i < GRID_F.length; i++) {
        var f = GRID_F[i], major = (f === 100 || f === 1000 || f === 10000);
        x = Math.round(freqToX(f, r)) + 0.5;
        rgba(major ? pal.gridMajor : pal.grid);
        mgraphics.move_to(x, r.y); mgraphics.line_to(x, r.y + r.h); mgraphics.stroke();
    }
    var step = 10;
    for (db = 0; db >= cfg.floor; db -= step) {
        y = Math.round(dbToY(db, r)) + 0.5;
        rgba(db === 0 ? pal.gridMajor : pal.grid);
        mgraphics.move_to(r.x, y); mgraphics.line_to(r.x + r.w, y); mgraphics.stroke();
    }
    // labels
    mgraphics.select_font_face(FONT);
    mgraphics.set_font_size(Lo.fs);
    rgba(pal.label);
    var lf = Lo.big ? LABEL_F_BIG : LABEL_F_SMALL;
    for (i = 0; i < lf.length; i++) {
        var s = lf[i] >= 1000 ? (lf[i] / 1000) + "k" : String(lf[i]);
        x = freqToX(lf[i], r);
        var tw = textW(s);
        text(s, clamp(x - tw / 2, r.x + 2, r.x + r.w - tw - 2), r.y + r.h - 3);
    }
    var lstep = Lo.big ? 10 : 20;
    for (db = 0; db > cfg.floor + 4; db -= lstep) {
        y = dbToY(db, r);
        if (y < r.y + Lo.fs) continue;
        text(String(db), r.x + 3, y - 2);
    }
}

function curveY(raw, i, r) { return dbToY(raw[i] + slopeDb(eng.gridF[i], cfg.slope), r); }

function tracePath(raw, r) {
    var top = r.y - 2, bot = r.y + r.h + 2;
    for (var i = 0; i < NPTS; i++) {
        var x = freqToX(eng.gridF[i], r), y = clamp(curveY(raw, i, r), top, bot);
        if (i === 0) mgraphics.move_to(x, y); else mgraphics.line_to(x, y);
    }
}

function drawCurve(r) {
    mgraphics.save();
    var g = mgraphics.pattern_create_linear(0, r.y, 0, r.y + r.h);
    var a = pal.accent, a2 = pal.accent2;
    g.add_color_stop_rgba(0, a[0], a[1], a[2], pal.dark ? 0.50 : 0.42);
    g.add_color_stop_rgba(0.55, a2[0], a2[1], a2[2], pal.dark ? 0.16 : 0.14);
    g.add_color_stop_rgba(1, a2[0], a2[1], a2[2], 0.02);
    mgraphics.new_path();
    tracePathClosed(eng.dbRaw, r);
    mgraphics.set_source(g);
    mgraphics.fill();
    // glow: stacked strokes
    var widths = [7, 4, 2.2, 1.2], alphas = pal.dark ? [0.06, 0.12, 0.35, 1] : [0.05, 0.10, 0.3, 1];
    for (var k = 0; k < widths.length; k++) {
        tracePath(eng.dbRaw, r);
        var c = k === 3 ? mix(a, pal.dark ? [1, 1, 1, 1] : [0, 0, 0, 1], 0.25) : a;
        rgba(c, alphas[k]);
        mgraphics.set_line_width(widths[k]);
        mgraphics.stroke();
    }
    mgraphics.restore();
}
function tracePathClosed(raw, r) {
    tracePath(raw, r);
    mgraphics.line_to(r.x + r.w, r.y + r.h + 2);
    mgraphics.line_to(r.x, r.y + r.h + 2);
    mgraphics.close_path();
}

function drawPeak(r) {
    tracePath(eng.peakRaw, r);
    rgba(pal.peak);
    mgraphics.set_line_width(1);
    mgraphics.stroke();
}

function drawFreeze(r) {
    tracePath(eng.frozen, r);
    rgba(pal.ghost, 0.9);
    mgraphics.set_line_width(1.3);
    mgraphics.set_dash([4, 3]);
    mgraphics.stroke();
    mgraphics.set_dash([]);
}

function drawBadges(Lo) {
    var r = Lo.plot, items = [];
    if (cfg.chan !== 0) items.push([CHAN_LABELS[cfg.chan].toUpperCase(), pal.accent]);
    if (cfg.freeze) items.push(["FROZEN", pal.ghost]);
    if (AVG_TAUS[cfg.avgIndex] < 0) items.push(["\u221e AVG", pal.label]);
    mgraphics.select_font_face(FONT_BOLD);
    mgraphics.set_font_size(Lo.big ? 10 : 7.5);
    var x = r.x + r.w - 4, y = r.y + 4, h = Lo.big ? 16 : 11;
    for (var i = 0; i < items.length; i++) {
        var s = items[i][0], w = textW(s) + (Lo.big ? 10 : 7);
        x -= w;
        rgba(items[i][1], 0.18);
        mgraphics.rectangle_rounded(x, y, w, h, 4, 4); mgraphics.fill();
        rgba(items[i][1], 0.95);
        text(s, x + (Lo.big ? 5 : 3.5), y + h - (Lo.big ? 4.5 : 3));
        x -= 4;
    }
    ends.x = x; ends.y = y;
}
var ends = { x: 0, y: 0, head: 0 };                      // left end of the badges, right end of the header text
// The latency chip, last, on a solid fill so it reads over any skin: right-aligned in Big View's header, or
// next to the badges in the strip and when the header has no room. Longest wording that fits; tooltip on hover.
function drawLatency(Lo, at) {
    lat.box = null;
    if (!(lat.shown.before > 0)) return;
    var big = Lo.big, ms = fmtMs(lat.shown.before), c = ["Latency before Spektra " + ms, "Latency " + ms, "+" + ms], i = 0;
    mgraphics.select_font_face(FONT_BOLD);
    mgraphics.set_font_size(big ? 10 : 7.5);
    var pad = big ? 6 : 3.5, h = big ? 16 : 11, x0 = Lo.plot.x + 22, x1 = at.x, y = at.y;
    if (big && Lo.W - 8 - at.head - 12 >= textW(c[1]) + pad * 2) { x0 = at.head + 12; x1 = Lo.W - 8; y = 5; }
    while (i < c.length - 1 && x1 - x0 < textW(c[i]) + pad * 2) i++;
    var w = textW(c[i]) + pad * 2, x = x1 - w;
    rgba(mix(pal.bgBot, pal.caution, 0.14), 1); mgraphics.rectangle_rounded(x, y, w, h, 4, 4); mgraphics.fill();
    rgba(pal.caution, 1); text(c[i], x + pad, y + h - (big ? 4.5 : 3));
    lat.box = { x: x, y: y, w: w, h: h };
    if (hover && overLatency()) drawLatencyTip(Lo);
}
function overLatency() { var b = lat.box; return !!b && hover.x >= b.x && hover.x <= b.x + b.w && hover.y >= b.y && hover.y <= b.y + b.h; }
function drawLatencyTip(Lo) {
    var s = lat.shown, big = Lo.big, lh = big ? 15 : 10.5, pad = big ? 8 : 5, b = lat.box, w = 0, i;
    var lines = s.names.slice(0, 5);
    if (s.names.length > 5) lines.push("+ " + (s.names.length - 5) + " more");
    lines.push("Group timing readings for this track can be", "off by up to this much. Spectrum and meters", "are not affected. Move " + (s.names.length > 1 ? "these devices" : "this device") + " after Spektra.");
    if (s.after > 0) lines.push("Latency after Spektra " + fmtMs(s.after) + ": no effect here.");
    mgraphics.select_font_face(FONT); mgraphics.set_font_size(big ? 11 : 8);
    for (i = 0; i < lines.length; i++) w = Math.max(w, textW(lines[i]));
    w = Math.min(w + pad * 2, Lo.W - 4);
    var h = lines.length * lh + pad * 1.6, x = clamp(b.x + b.w - w, 2, Lo.W - w - 2), y = b.y + b.h + 3;
    rgba(pal.bgBot, 0.97); mgraphics.rectangle_rounded(x, y, w, h, 4, 4); mgraphics.fill();
    rgba(pal.caution, 0.6); mgraphics.set_line_width(1); mgraphics.rectangle_rounded(x + 0.5, y + 0.5, w - 1, h - 1, 4, 4); mgraphics.stroke();
    for (i = 0; i < lines.length; i++) { rgba(pal.text, i < Math.min(s.names.length, 6) ? 1 : 0.75); text(lines[i], x + pad, y + pad * 0.6 + lh * (i + 0.8)); }
}

function drawHeader(Lo) {
    mgraphics.select_font_face(FONT_BOLD);
    mgraphics.set_font_size(13);
    rgba(pal.accent);
    text("SPEKTRA", 10, 18);
    var tw = textW("SPEKTRA");
    mgraphics.select_font_face(FONT);
    mgraphics.set_font_size(11);
    rgba(pal.label);
    var s = "FFT " + FFT_SIZES[cfg.fftIndex] + "  \u00b7  Avg " + AVG_LABELS[cfg.avgIndex] +
            "  \u00b7  " + SMOOTH_LABELS[cfg.smoothIndex] + "  \u00b7  Slope " + cfg.slope.toFixed(1) +
            " dB/oct  \u00b7  " + CHAN_LABELS[cfg.chan] + "  \u00b7  " + (cfg.sr / 1000).toFixed(1) + " kHz";
    text(s, 10 + tw + 14, 18);
    ends.head = 10 + tw + 14 + textW(s);
}

function meterY(db, top, h) { return top + h * (DB_TOP - clamp(db, METER_MIN_DB, DB_TOP)) / (DB_TOP - METER_MIN_DB); }

function drawMeters(r, Lo) {
    var m = eng ? eng.meters : null;
    var big = Lo.big, fs = big ? 9.5 : 7.5;
    mgraphics.select_font_face(FONT);
    mgraphics.set_font_size(fs);
    var corrH = big ? 50 : 20, headH = big ? 14 : 10;
    var top = r.y + headH, h = r.h - headH - corrH - 4;
    var bw = big ? 14 : 9, gap = big ? 6 : 3;
    var x0 = r.x + (big ? 10 : 4);
    var labels = ["L", "R"];
    for (var c = 0; c < 2; c++) {
        var x = x0 + c * (bw + gap);
        rgba(pal.text, pal.dark ? 0.06 : 0.08);
        mgraphics.rectangle_rounded(x, top, bw, h, 2, 2); mgraphics.fill();
        rgba(pal.label);
        text(labels[c], x + bw / 2 - textW(labels[c]) / 2, r.y + headH - 3);
        if (!m) continue;
        // RMS body with gradient
        var yr = meterY(amp2db(Math.sqrt(m.ms[c])), top, h);
        if (yr < top + h) {
            var g = mgraphics.pattern_create_linear(0, top, 0, top + h);
            g.add_color_stop_rgba(0, pal.warn[0], pal.warn[1], pal.warn[2], 0.95);
            g.add_color_stop_rgba((DB_TOP + 6) / (DB_TOP - METER_MIN_DB), pal.accent2[0], pal.accent2[1], pal.accent2[2], 0.9);
            g.add_color_stop_rgba(1, pal.accent[0], pal.accent[1], pal.accent[2], 0.75);
            mgraphics.set_source(g);
            mgraphics.rectangle(x + 1, yr, bw - 2, top + h - yr); mgraphics.fill();
        }
        // sample peak line + hold tick
        var yp = meterY(amp2db(m.pk[c]), top, h);
        rgba(pal.meterPk, 0.9);
        mgraphics.rectangle(x + 1, yp, bw - 2, 1.5); mgraphics.fill();
        var yh = meterY(amp2db(m.hold[c]), top, h);
        rgba(m.hold[c] >= 1 ? pal.warn : pal.text, 0.85);
        mgraphics.rectangle(x, yh - 0.5, bw, 1.5); mgraphics.fill();
        if (m.clip[c]) { rgba(pal.warn); mgraphics.rectangle_rounded(x, top - 3, bw, 3, 1, 1); mgraphics.fill(); }
    }
    // scale ticks
    var sx = x0 + 2 * (bw + gap) - gap + 3;
    var ticks = big ? [0, -6, -12, -18, -24, -36, -48] : [0, -12, -24, -48];
    rgba(pal.label);
    for (var t = 0; t < ticks.length; t++) {
        var ty = meterY(ticks[t], top, h);
        mgraphics.rectangle(sx, Math.round(ty), 3, 1); mgraphics.fill();
        if (big || r.w > 40) text(String(Math.abs(ticks[t])), sx + 5, ty + fs * 0.35);
    }
    if (big && m) {
        rgba(pal.text, 0.85);
        var pkdb = Math.max(amp2db(m.hold[0]), amp2db(m.hold[1]));
        text("Pk " + (pkdb < -99 ? "-inf" : pkdb.toFixed(1)), r.x + 6, top + h + 13);
    }
    drawCorrelation({ x: r.x + 4, y: r.y + r.h - corrH + (big ? 30 : 8), w: r.w - 8, h: big ? 8 : 6 }, m, big, fs);
}

function drawCorrelation(r, m, big, fs) {
    rgba(pal.text, pal.dark ? 0.08 : 0.10);
    mgraphics.rectangle_rounded(r.x, r.y, r.w, r.h, 3, 3); mgraphics.fill();
    var cx = r.x + r.w / 2;
    rgba(pal.gridMajor);
    mgraphics.rectangle(Math.round(cx), r.y - 1, 1, r.h + 2); mgraphics.fill();
    var v = m ? m.corr : 0, on = m && m.active;
    var col = v < 0 ? pal.warn : pal.accent;
    var vx = cx + v * (r.w / 2 - 2);
    if (on) {
        rgba(col, 0.45);
        mgraphics.rectangle(Math.min(cx, vx), r.y + 1, Math.abs(vx - cx), r.h - 2); mgraphics.fill();
        rgba(col, 1);
        mgraphics.rectangle_rounded(vx - 1.5, r.y - 1, 3, r.h + 2, 1.5, 1.5); mgraphics.fill();
    }
    mgraphics.set_font_size(fs);
    rgba(on ? pal.text : pal.label, on ? 0.9 : 0.5);
    var s = (on ? (v >= 0 ? "+" : "\u2212") + Math.abs(v).toFixed(2) : "\u2014");
    // "stereo corr": L vs R waveform correlation (not the Group window's envelope r / wave r)
    var label = big ? "stereo corr" : s;
    text(label, r.x + r.w / 2 - textW(label) / 2, r.y - 3);
    if (big) {
        rgba(pal.label);
        text("\u22121", r.x, r.y + r.h + 10);
        text("+1", r.x + r.w - textW("+1"), r.y + r.h + 10);
        rgba(on ? pal.text : pal.label, on ? 0.9 : 0.5);
        text(s, r.x + r.w / 2 - textW(s) / 2, r.y + r.h + 10);
    }
}

function drawReadout(r, Lo) {
    if (hover.x < r.x || hover.x > r.x + r.w || hover.y < r.y || hover.y > r.y + r.h) return;
    var f = xToFreq(hover.x, r);
    var db = null;
    if (eng && eng.hasData) {
        var pos = (NPTS - 1) * Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN);
        var i = clamp(Math.floor(pos), 0, NPTS - 2), t = pos - i;
        db = eng.dbRaw[i] * (1 - t) + eng.dbRaw[i + 1] * t + slopeDb(f, cfg.slope);
    }
    var x = Math.round(hover.x) + 0.5;
    rgba(pal.text, 0.35);
    mgraphics.set_line_width(1);
    mgraphics.move_to(x, r.y); mgraphics.line_to(x, r.y + r.h); mgraphics.stroke();
    if (db !== null) {
        var y = clamp(dbToY(db, r), r.y, r.y + r.h);
        rgba(pal.accent, 0.3); mgraphics.arc(x, y, 5, 0, Math.PI * 2); mgraphics.fill();
        rgba(pal.text, 1); mgraphics.arc(x, y, 2.2, 0, Math.PI * 2); mgraphics.fill();
    }
    var s = fmtHz(f) + "   " + (db === null ? "" : fmtDb(db) + "   ") + noteName(f);
    mgraphics.select_font_face(FONT);
    mgraphics.set_font_size(Lo.big ? 11.5 : 8.5);
    var pad = Lo.big ? 7 : 4, w = textW(s) + pad * 2, h = Lo.big ? 20 : 13;
    var bx = hover.x + 10; if (bx + w > r.x + r.w - 2) bx = hover.x - 10 - w;
    var by = clamp(hover.y - h - 8, r.y + 2, r.y + r.h - h - 2);
    rgba(pal.panel);
    mgraphics.rectangle_rounded(bx, by, w, h, 4, 4); mgraphics.fill();
    rgba(pal.accent, 0.6);
    mgraphics.set_line_width(1);
    mgraphics.rectangle_rounded(bx + 0.5, by + 0.5, w - 1, h - 1, 4, 4); mgraphics.stroke();
    rgba(pal.text);
    text(s, bx + pad, by + h - (Lo.big ? 6 : 3.5));
}

// ------------------------------------------------------------------ mouse
// Mouse movement only marks the view dirty: the draw Task's next tick (<= 33 ms) asks for the redraw.
// (1.1.2 to 1.2.3 asked Max for one on every mouse event; 1.0.x to 1.1.1 drew hover on the tick, as now.)
function onidle(x, y) { if (!hover || hover.x !== x || hover.y !== y) { hover = { x: x, y: y }; if (gate) gate.dirty = true; } }
function onidleout() { if (hover) { hover = null; if (gate) gate.dirty = true; } }
// alt-click: one stats line per view of this device (Spec, Grp, windows), for checking redraw load
function onclick(x, y, but, cmd, shift, capslock, option) {
    if (option) { outlet(0, "stats"); return; }           // the device's buses bring it back to every view, this one included
    resetpeak();
    outlet(0, "resetpeak");
}
function ondrag(x, y) { hover = { x: x, y: y }; if (gate) gate.dirty = true; }

// Exposed for Node unit tests (module is undefined inside Max).
if (typeof module !== "undefined" && module.exports) {
    module.exports = { makeEngine: makeEngine, computePower: computePower, applyAverage: applyAverage,
        smoothToGrid: smoothToGrid, buildGrid: buildGrid, slopeDb: slopeDb, noteName: noteName,
        resetAverage: resetAverage, cfg: cfg, NPTS: NPTS, FFT_SIZES: FFT_SIZES,
        ring: ring, meta: meta, sr: sr, pub: pub, group: group, songbeat: songbeat, init: init,
        publishStep: publishStep, notifydeleted: notifydeleted, grp: grp, active: active, stats: stats,
        lat: lat, latStep: latStep, latency: latency, sumLatency: sumLatency };
}
