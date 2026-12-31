// Preview driver: one signal + one analyzer shared by every view (like the device's
// ---spektra_cfg bus), one skin instance per canvas (= one v8ui box), ~30 fps.
(function () {
    var Q = new URLSearchParams(location.search);
    var IDS = ["bloom", "glyphs", "radar", "terrain", "crt"];
    var THEMES = { dark: [0.08, 0.085, 0.095, 1], mid: [0.40, 0.40, 0.40, 1], light: [0.85, 0.85, 0.85, 1] };
    var sig = SpektraSignal.create(48000);
    var an = SpektraAnalyzer.create();
    var themeName = Q.get("theme") || "dark";
    var theme = AlienKit.theme(THEMES[themeName]);
    var selected = IDS.indexOf(Q.get("skin")) >= 0 ? Q.get("skin") : "radar";
    var views = [];
    var t0 = performance.now();

    function makeView(canvas, id, big) {
        var v = { canvas: canvas, mg: new MGShim.MG(canvas), skin: AlienSkins[id](), id: id, big: big, hover: null, ms: 0, stats: null };
        canvas.addEventListener("mousemove", function (e) { var b = canvas.getBoundingClientRect(); v.hover = { x: e.clientX - b.left, y: e.clientY - b.top }; });
        canvas.addEventListener("mouseleave", function () { v.hover = null; });
        canvas.addEventListener("mousedown", function (e) { if (!big) return; an.resetpeak(); });
        views.push(v);
        return v;
    }
    // cards
    var cardsEl = document.getElementById("cards");
    IDS.forEach(function (id) {
        var info = AlienSkins[id]();
        var card = document.createElement("div");
        card.className = "card" + (id === selected ? " sel" : "");
        card.dataset.id = id;
        card.innerHTML = '<div class="t"><b>' + info.label + '</b><span class="perf"></span></div><canvas class="inline" id="inline-' + id + '"></canvas><p>' + info.blurb + "</p>";
        cardsEl.appendChild(card);
        var v = makeView(card.querySelector("canvas"), id, false);
        v.perfEl = card.querySelector(".perf");
        card.addEventListener("click", function () { select(id); });
    });
    var bigCanvas = document.getElementById("big");
    var bigView = makeView(bigCanvas, selected, true);
    bigView.perfEl = document.getElementById("bigperf");
    function select(id) {
        selected = id;
        bigView.skin = AlienSkins[id](); bigView.id = id; bigView.ms = 0;
        document.getElementById("bigtitle").textContent = "Big view — " + bigView.skin.label + " (900 × 500)";
        Array.prototype.forEach.call(cardsEl.children, function (c) { c.classList.toggle("sel", c.dataset.id === id); });
    }
    select(selected);
    if (Q.get("solo") === "big") document.body.classList.add("solo");

    // controls
    function seg(el, fn) {
        el.addEventListener("click", function (e) {
            var b = e.target.closest("button"); if (!b) return;
            Array.prototype.forEach.call(el.children, function (c) { c.classList.toggle("on", c === b); });
            fn(b.dataset.v);
        });
    }
    seg(document.getElementById("chan"), function (v) { an.chan(+v); });
    seg(document.getElementById("theme"), function (v) { setTheme(v); });
    function setTheme(v) {
        themeName = v; theme = AlienKit.theme(THEMES[v]);
        document.body.classList.toggle("light", v === "light"); document.body.classList.toggle("mid", v === "mid");
        Array.prototype.forEach.call(document.getElementById("theme").children, function (c) { c.classList.toggle("on", c.dataset.v === v); });
    }
    setTheme(themeName);
    document.getElementById("avg").onchange = function (e) { an.avg(+e.target.value); };
    document.getElementById("smooth").onchange = function (e) { an.smooth(+e.target.value); };
    document.getElementById("range").onchange = function (e) { an.range(+e.target.value); };
    document.getElementById("slope").oninput = function (e) { an.slope(+e.target.value); document.getElementById("slopev").textContent = (+e.target.value).toFixed(1); };
    var fzBtn = document.getElementById("freeze");
    function setFreeze(on) { an.freeze(on ? 1 : 0); fzBtn.classList.toggle("on", !!on); }
    fzBtn.onclick = function () { setFreeze(!an.cfg.freeze); };
    document.getElementById("reset").onclick = function () { an.resetpeak(); };
    if (Q.get("avg")) document.getElementById("avg").value = Q.get("avg");
    an.avg(+document.getElementById("avg").value);

    // demo hooks for screenshots: hover=fx,fy (fractions of the big view), freezeAt=seconds
    var demoHover = Q.get("hover") ? Q.get("hover").split(",").map(Number) : null;
    var freezeAt = Q.get("freezeAt") ? +Q.get("freezeAt") : -1;

    function drawView(v, data, now, tsec) {
        var w = v.canvas.clientWidth, h = v.canvas.clientHeight;
        if (!w || !h) return;
        v.mg.begin(w, h);
        var hover = v.hover;
        if (!hover && v.big && demoHover) hover = { x: demoHover[0] * w, y: demoHover[1] * h };
        var ui = { hover: hover, badges: an.badges(), info: an.info() };
        var a = performance.now();
        v.skin.draw(v.mg, w, h, data, data.ok ? data.peak : null, data.freeze, an.meters(), tsec, theme, ui);
        var dt = performance.now() - a;
        v.ms = v.ms ? v.ms * 0.9 + dt * 0.1 : dt;
        v.stats = v.mg.stats;
    }
    var last = 0, frames = 0;
    function loop(now) {
        requestAnimationFrame(loop);
        if (now - last < 31) return;
        last = now;
        var tsec = (now - t0) / 1000;
        if (freezeAt >= 0 && tsec > freezeAt) { setFreeze(true); freezeAt = -1; }
        sig.pump(now);
        var data = an.step(now, sig);
        for (var i = 0; i < views.length; i++) drawView(views[i], data, now, tsec);
        if (++frames % 15 === 0) views.forEach(function (v) {
            var s = v.stats; if (!s || !v.perfEl) return;
            v.perfEl.textContent = v.ms.toFixed(2) + " ms · " + s.paths + " paths · " + s.segs + " segs · " + s.grads + " grads";
        });
    }
    requestAnimationFrame(loop);

    // Headless benchmark: draw `frames` frames of skin `id` at w×h (dpr 1) on a fresh
    // signal/analyzer, forcing raster each frame (getImageData) so ms includes rasterisation.
    window.__bench = function (id, frames, w, h, themeKey) {
        frames = frames || 120; w = w || 900; h = h || 500;
        var c = document.createElement("canvas");
        var mg = new MGShim.MG(c), skin = AlienSkins[id]();
        var s2 = SpektraSignal.create(48000), a2 = SpektraAnalyzer.create(), th = AlienKit.theme(THEMES[themeKey || "dark"]);
        var now = 1000, times = [], st = null, ctx = c.getContext("2d");
        for (var f = 0; f < frames + 20; f++) {
            s2.render(1600); now += 33.333;
            var d = a2.step(now, s2);
            mg.begin(w, h, 1);
            var ui = { hover: { x: w * 0.3, y: h * 0.45 }, badges: [], info: a2.info() };
            var t1 = performance.now();
            skin.draw(mg, w, h, d, d.peak, d.freeze, a2.meters(), now / 1000, th, ui);
            ctx.getImageData(0, 0, 1, 1);
            var t2 = performance.now();
            if (f >= 20) times.push(t2 - t1);
            st = mg.stats;
        }
        times.sort(function (p, q) { return p - q; });
        var mean = times.reduce(function (p, q) { return p + q; }, 0) / times.length;
        return { id: id, w: w, h: h, frames: frames, meanMs: +mean.toFixed(3), p50Ms: +times[Math.floor(times.length / 2)].toFixed(3),
                 p95Ms: +times[Math.floor(times.length * 0.95)].toFixed(3), paths: st.paths, segs: st.segs, grads: st.grads, texts: st.texts };
    };
    window.__ids = IDS;
    window.__select = select;
    window.__setTheme = setTheme;
})();
