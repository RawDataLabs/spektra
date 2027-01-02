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
