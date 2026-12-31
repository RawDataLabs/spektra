/*
 * Minimal, strict mgraphics → HTML canvas shim (adapted from experiments/mockups/shim.js).
 * Only methods that exist in Max's mgraphics (Cairo) API are exposed, so skin code
 * that runs here ports to v8ui unchanged. It also counts per-frame cost:
 *   paths = fill/stroke calls (Cairo rasterizations), segs = path segments, grads = patterns created.
 * Glow is never shadowBlur: skins stack wider low-alpha strokes.
 */
var MGShim = (function () {
    function css(r, g, b, a) {
        return "rgba(" + Math.round(r * 255) + "," + Math.round(g * 255) + "," + Math.round(b * 255) + "," + (a === undefined ? 1 : a) + ")";
    }
    function MG(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d");
        this.size = [canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height];
        this.relative_coords = 0;
        this.autofill = 0;
        this._font = "Ableton Sans Medium"; this._fs = 10; this._cur = [0, 0];
        this.stats = { paths: 0, segs: 0, grads: 0, texts: 0 };
        this.dpr = 0;
    }
    MG.prototype.begin = function (w, h, dpr) {
        dpr = dpr || window.devicePixelRatio || 1;
        w = w || this.canvas.clientWidth; h = h || this.canvas.clientHeight;
        var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
        if (this.canvas.width !== pw || this.canvas.height !== ph) { this.canvas.width = pw; this.canvas.height = ph; }
        this.size = [w, h];
        var c = this.ctx;
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        c.clearRect(0, 0, w, h);
        c.beginPath(); c.setLineDash([]); c.lineCap = "butt"; c.lineJoin = "miter"; c.lineWidth = 1;
        this.stats = { paths: 0, segs: 0, grads: 0, texts: 0 };
    };
    var P = MG.prototype;
    P.init = function () {};
    P.redraw = function () {};
    P.set_source_rgba = function (r, g, b, a) {
        if (r && r.length) { a = r[3]; b = r[2]; g = r[1]; r = r[0]; }
        this.ctx.fillStyle = this.ctx.strokeStyle = css(r, g, b, a);
    };
    P.set_source_rgb = function (r, g, b) { this.set_source_rgba(r, g, b, 1); };
    function pat(self, grad) {
        self.stats.grads++;
        return { _g: grad, add_color_stop_rgba: function (o, r, g, b, a) { grad.addColorStop(Math.min(1, Math.max(0, o)), css(r, g, b, a)); } };
    }
    P.pattern_create_linear = function (x1, y1, x2, y2) { return pat(this, this.ctx.createLinearGradient(x1, y1, x2, y2)); };
    P.pattern_create_radial = function (x1, y1, r1, x2, y2, r2) { return pat(this, this.ctx.createRadialGradient(x1, y1, Math.max(0, r1), x2, y2, Math.max(0, r2))); };
    P.set_source = function (p) { this.ctx.fillStyle = this.ctx.strokeStyle = p._g; };
    P.new_path = function () { this.ctx.beginPath(); };
    P.move_to = function (x, y) { this.ctx.moveTo(x, y); this._cur = [x, y]; };
    P.line_to = function (x, y) { this.ctx.lineTo(x, y); this._cur = [x, y]; this.stats.segs++; };
    P.rel_line_to = function (dx, dy) { this.line_to(this._cur[0] + dx, this._cur[1] + dy); };
    P.curve_to = function (a, b, c, d, e, f) { this.ctx.bezierCurveTo(a, b, c, d, e, f); this._cur = [e, f]; this.stats.segs++; };
    P.close_path = function () { this.ctx.closePath(); };
    P.rectangle = function (x, y, w, h) { this.ctx.rect(x, y, w, h); this.stats.segs += 4; };
    P.rectangle_rounded = function (x, y, w, h, ow, oh) { this.ctx.roundRect(x, y, w, h, Math.min(ow, oh) / 2); this.stats.segs += 8; };
    P.arc = function (x, y, r, a1, a2) { this.ctx.arc(x, y, Math.max(0, r), a1, a2); this.stats.segs += 4; };
    P.arc_negative = function (x, y, r, a1, a2) { this.ctx.arc(x, y, Math.max(0, r), a1, a2, true); this.stats.segs += 4; };
    P.ellipse = function (x, y, w, h) { this.ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2); this.stats.segs += 4; };
    P.fill = function () { this.ctx.fill(); this.ctx.beginPath(); this.stats.paths++; };
    P.fill_preserve = function () { this.ctx.fill(); this.stats.paths++; };
    P.stroke = function () { this.ctx.stroke(); this.ctx.beginPath(); this.stats.paths++; };
    P.stroke_preserve = function () { this.ctx.stroke(); this.stats.paths++; };
    P.set_line_width = function (w) { this.ctx.lineWidth = w; };
    P.set_dash = function (d) { this.ctx.setLineDash(d || []); };
    P.set_line_cap = function (c) { this.ctx.lineCap = c; };
    P.set_line_join = function (j) { this.ctx.lineJoin = j; };
    P.save = function () { this.ctx.save(); };
    P.restore = function () { this.ctx.restore(); };
    P.translate = function (x, y) { this.ctx.translate(x, y); };
    P.scale = function (x, y) { this.ctx.scale(x, y); };
    P.rotate = function (a) { this.ctx.rotate(a); };
    P._applyFont = function () {
        var weight = /Bold/.test(this._font) ? 700 : (/Medium/.test(this._font) ? 500 : 400);
        this.ctx.font = weight + " " + this._fs + 'px "Ableton Sans", -apple-system, "Helvetica Neue", Arial, sans-serif';
    };
    P.select_font_face = function (name) { this._font = name; this._applyFont(); };
    P.set_font_size = function (s) { this._fs = s; this._applyFont(); };
    P.show_text = function (s) { this.ctx.fillText(s, this._cur[0], this._cur[1]); this.stats.texts++; this.stats.paths++; };
    P.text_measure = function (s) { return [this.ctx.measureText(s).width, this._fs * 1.2]; };
    return { MG: MG };
})();
