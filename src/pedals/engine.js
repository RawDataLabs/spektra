/*
 * Spektra XenoPineal: the pattern engine. Pure functions over a plain state object (no DOM, no audio),
 * so the same code can run in a v8ui / js object in Live later.
 *
 * A lane plays its own step grid (length 1-32, tempo multiplier ½× 1× 2× or triplets). Every cycle of a
 * lane (one pass over its length) is rendered by running the lane's source pattern through the pedal
 * chain, left to right, in the order the chain is in. Seeds are stable, so a pattern repeats until a knob,
 * a seed or the bar position (Chance, Fill, Arc, Phase drift) changes it.
 */
var PedalsEngine = (function () {
  "use strict";
  var L = PedalsLib;
  var LANES = L.lanes, LANE_LABEL = { kick: "Kick", bass: "Bass", acid: "Acid", lead: "Lead", hats: "Hats", stab: "Stab" };
  var PITCHED = { bass: 1, acid: 1, lead: 1, stab: 1 };
  // steps per 16th: ½× = 8ths, 1× = 16ths, 2× = 32nds, 3t = 16th triplets
  var MULTS = [{ id: "half", f: 0.5, label: "½×" }, { id: "one", f: 1, label: "1×" }, { id: "two", f: 2, label: "2×" }, { id: "trip", f: 1.5, label: "3t" }];
  var MODES = [{ id: "minor", label: "Minor", deg: [0, 2, 3, 5, 7, 8, 10] }, { id: "phrygian", label: "Phrygian", deg: [0, 1, 3, 5, 7, 8, 10] },
               { id: "harmonic", label: "Harm. minor", deg: [0, 2, 3, 5, 7, 8, 11] }, { id: "phrydom", label: "Phryg. dom.", deg: [0, 1, 4, 5, 7, 8, 10] }];
  var NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  var GENRES = L.ids;
  var VARS = ["A", "B", "C", "D"];
  var MAXLEN = 32;

  // ------------------------------------------------ pedals: knobs, trip amounts, one-line labels
  function opt(id, label, options, def) { return { id: id, label: label, options: options, def: def || 0 }; }
  function cont(id, label, def, trip, fmt) { return { id: id, label: label, min: 0, max: 1, def: def, trip: trip || 0, fmt: fmt || "pct" }; }
  var PEDALS = [
    { id: "seed", label: "Seed", what: "morph toward a genre", knobs: [opt("genre", "Genre", GENRES.map(function (g) { return L.meta[g][0]; }), 3), opt("focus", "Lane", ["All"].concat(LANES.map(function (l) { return LANE_LABEL[l]; }))), cont("morph", "Morph", 0, 0.6)] },
    { id: "roll", label: "Roll", what: "reshape the bass roll", knobs: [opt("style", "Style", ["K-B-B-B", "Gallop", "Off-beat", "K-B-B-·"]), cont("amount", "Amount", 1, 0), cont("ratchet", "Ratchet", 0, 0.7)] },
    { id: "acid", label: "Acid", what: "accents, slides, octaves", knobs: [cont("accent", "Accent", 0.35, 0.4), cont("slide", "Slide", 0.3, 0.35), cont("octave", "Octave", 0.15, 0.45), cont("density", "Density", 0.5, 0.25)] },
    { id: "scale", label: "Scale", what: "lock notes to a mode", knobs: [opt("key", "Key", NOTE, 9), opt("mode", "Mode", MODES.map(function (m) { return m.label; }), 1), { id: "shift", label: "Shift", min: -7, max: 7, def: 0, int: true, fmt: "int" }] },
    { id: "phase", label: "Phase", what: "polymeter drift", knobs: [opt("ratio", "Ratio", ["3:4", "5:4", "7:8", "15:16"]), opt("target", "Target", ["Acid", "Lead", "Stab", "Hats", "Bass", "Acid+Lead"]), cont("drift", "Drift", 0.25, 0.6)] },
    { id: "mutate", label: "Mutate", what: "seeded variation", knobs: [cont("amount", "Amount", 0.3, 0.5), opt("slot", "Slot", ["A", "B"])] },
    { id: "fill", label: "Fill", what: "tap for a fill", knobs: [opt("type", "Type", ["Roll", "Stutter", "Gap", "Rise"]), opt("length", "Length", ["1 beat", "2 beats", "1 bar"], 1), opt("auto", "Auto", ["Off", "4", "8", "16", "32"])] },
    { id: "chance", label: "Chance", what: "probability per step", knobs: [cont("prob", "Prob", 0.85, -0.35), opt("cond", "Cond", ["Always", "Off-beats", "1:2", "4th bar", "Ghosts"], 1), cont("vary", "Vary", 0.15, 0.3)] },
    { id: "arc", label: "Arc", what: "energy over bars", knobs: [opt("length", "Bars", ["8", "16", "32", "64"], 1), opt("shape", "Shape", ["Build", "Wave", "Peak", "Drop"], 3), cont("depth", "Depth", 0.8, 0)] }
  ];
  var PBY = {}; PEDALS.forEach(function (p) { PBY[p.id] = p; });
  var CHAIN = PEDALS.map(function (p) { return p.id; });
  var ENTER = { kick: 0.06, bass: 0.18, hats: 0.28, acid: 0.42, stab: 0.58, lead: 0.72 };

  // ------------------------------------------------ helpers
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  // deterministic hash of integers -> [0, 1)
  function h() {
    var x = 0x811c9dc5;
    for (var i = 0; i < arguments.length; i++) {
      x = Math.imul(x ^ ((arguments[i] * 2654435761) | 0), 0x01000193);
      x ^= x >>> 13; x = Math.imul(x, 0x5bd1e995); x ^= x >>> 15;
    }
    return (x >>> 0) / 4294967296;
  }
  function cp(s) { return s ? { v: s.v, n: s.n, l: s.l, a: !!s.a, s: !!s.s, r: s.r || 1, o: s.o || 0, ch: s.ch ? s.ch.slice() : null, fill: !!s.fill } : null; }
  function hex(n) { return ("0000" + ((n >>> 0) & 0xffff).toString(16).toUpperCase()).slice(-4); }
  function newSeed(a, b) { return 1 + Math.floor(h(a | 0, b | 0, 0x5eed) * 65534); }
  // stored steps keep one shape ({v, n, l, a, s}) so save files round-trip exactly
  function sc(s) { return s ? { v: s.v, n: s.n, l: s.l, a: !!s.a, s: !!s.s } : null; }
  function pad32(p) { var o = []; for (var i = 0; i < MAXLEN; i++) o.push(sc(p[i % p.length])); return o; }
  function rootFromKey(pc) { return 28 + ((pc - 4 + 12) % 12); }        // bass root E1 .. D#2

  // ------------------------------------------------ state
  function defaultState() {
    var S = {
      v: 1, genre: "psytech-roll", bpm: 141, root: 33, seed: 0x4F2A, trip: 0, acidStyle: "psy", chain: CHAIN.slice(), kit: "", curve: "", curveOn: false,
      pedals: {}, lanes: [], master: 0.7,
      midi: { out: "", clockOut: false, follow: "internal", channels: [1, 2, 3, 4, 5, 6] },
      writer: { tracks: [true, true, true, true, true, true], sections: [{ id: "intro", bars: 16, on: true }, { id: "build", bars: 8, on: true }, { id: "drop", bars: 16, on: true }, { id: "break", bars: 8, on: true }], bars: 16 }
    };
    PEDALS.forEach(function (p) { var k = {}; p.knobs.forEach(function (kn) { k[kn.id] = kn.def; }); S.pedals[p.id] = { on: true, k: k }; });
    S.pedals.roll.on = false; S.pedals.phase.on = false; S.pedals.mutate.on = false; S.pedals.arc.on = false;
    S.pedals.mutate.locks = { r: false, p: false, a: false };
    S.pedals.mutate.seeds = { A: 0x91C3, B: 0x2D7E };
    S.pedals.mutate.tree = [{ id: 0, seed: 0, parent: -1 }, { id: 1, seed: 0x91C3, parent: 0 }, { id: 2, seed: 0x2D7E, parent: 0 }];
    S.pedals.mutate.node = 1;
    LANES.forEach(function (id, i) {
      S.lanes.push({ id: id, mult: 1, swing: 0, len: 16, var: 0, mute: id === "lead", solo: false, vol: 0.8, enter: ENTER[id], vars: [] });
    });
    loadGenre(S, S.genre, true);
    return S;
  }
  // Seed "load": write a genre into every lane (or one lane). A, B from the library; C, D grown from A.
  function loadGenre(S, gid, setTempo, laneOnly) {
    var G = L.genre(gid);
    S.genre = G.id;
    if (setTempo) { S.bpm = G.bpm; S.root = G.root; S.pedals.scale.k.key = G.root % 12; }
    S.pedals.seed.k.genre = Math.max(0, GENRES.indexOf(G.id));
    S.lanes.forEach(function (ln, li) {
      if (laneOnly !== undefined && laneOnly !== li) return;
      var a = G.lanes[ln.id][0], b = G.lanes[ln.id][1];
      ln.vars = [pad32(a), pad32(b), pad32(grow(a, ln.id, li, 0xC0 + li, 0.22)), pad32(grow(a, ln.id, li, 0xD0 + li, 0.4))];
      ln.len = 16;
    });
    return S;
  }
  // a seeded variation of a 16-step pattern (used for C / D on load)
  function grow(p, id, li, seed, amt) {
    var o = p.map(cp), last = 0;
    for (var i = 0; i < o.length; i++) {
      if (o[i]) last = o[i].n;
      if (id === "kick") { if (i % 4 === 3 && h(seed, i, 1) < amt * 0.5) o[i] = { v: 84, n: 0, l: 0.5 }; continue; }
      if (h(seed, i, 2) < amt * 0.6) o[i] = o[i] ? (i % 4 === 0 && id === "bass" ? o[i] : null) : { v: 90, n: last, l: 0.6, a: false, s: false };
      if (o[i] && PITCHED[id] && h(seed, i, 3) < amt) o[i].n = last + [0, 12, 7, 3, -2, 5][Math.floor(h(seed, i, 4) * 6)];
      if (o[i] && id === "hats" && h(seed, i, 5) < amt * 0.4) o[i].n = o[i].n ? 0 : 1;
    }
    return o;
  }

  // ------------------------------------------------ knob values (Trip included)
  function knobDef(pid, kid) { var P = PBY[pid]; for (var i = 0; i < P.knobs.length; i++) if (P.knobs[i].id === kid) return P.knobs[i]; return null; }
  function raw(S, pid, kid) { return S.pedals[pid].k[kid]; }
  function eff(S, pid, kid) {
    var d = knobDef(pid, kid), v = raw(S, pid, kid);
    if (d && d.trip) v = clamp(v + S.trip * d.trip, d.min, d.max);
    return v;
  }
  function fmtKnob(pid, kid, v) {
    var d = knobDef(pid, kid);
    if (!d) return String(v);
    if (d.options) return d.options[clamp(Math.round(v), 0, d.options.length - 1)];
    if (d.fmt === "int") return (v > 0 ? "+" : "") + Math.round(v);
    return Math.round(v * 100) + "%";
  }

  // ------------------------------------------------ Arc energy
  function arcShape(shape, u) {
    if (shape === 0) return u;                                                      // Build
    if (shape === 1) return 0.5 - 0.5 * Math.cos(2 * Math.PI * u);                // Wave
    if (shape === 2) return u < 0.75 ? u / 0.75 : 1 - (u - 0.75) / 0.25 * 0.85;    // Peak
    if (u < 0.25) return 0.3; if (u < 0.5) return 0.3 + (u - 0.25) / 0.25 * 0.6;   // Drop: intro, build,
    if (u < 0.85) return 1; return 0.15;                                            // drop, break
  }
  function arcBars(S) { return [8, 16, 32, 64][raw(S, "arc", "length")]; }
  function energy(S, bar) {
    if (!S.pedals.arc.on) return 1;
    var N = arcBars(S), b = ((Math.floor(bar) % N) + N) % N, e = arcShape(raw(S, "arc", "shape"), N > 1 ? b / (N - 1) : 1);
    return 1 - eff(S, "arc", "depth") * (1 - e);
  }
  // scenes (clip writer / export): energy per bar inside the section, lanes gate on it like the Arc
  var SCENES = {
    intro: function (u) { return 0.3 + 0.12 * u; }, build: function (u) { return 0.45 + 0.5 * u; },
    drop: function () { return 1; }, "break": function () { return 0.16; }
  };

  // ------------------------------------------------ the chain
  function scaleQuant(S, n) {
    var M = MODES[raw(S, "scale", "mode")].deg, oct = Math.floor(n / 12), pc = ((n % 12) + 12) % 12, best = 0, bd = 99;
    for (var i = 0; i < 7; i++) { var d = Math.abs(M[i] - pc); if (d < bd) { bd = d; best = i; } }
    if (Math.abs(12 - pc) < bd) { best = 0; oct += 1; }
    var deg = best + Math.round(raw(S, "scale", "shift")), o2 = oct + Math.floor(deg / 7);
    deg = ((deg % 7) + 7) % 7;
    return { n: o2 * 12 + M[deg], deg: deg, oct: o2, M: M };
  }
  function prevN(P, i) { for (var k = i - 1; k >= 0; k--) if (P[k]) return P[k].n; for (k = P.length - 1; k > i; k--) if (P[k]) return P[k].n; return 0; }
  function spb(ln) { return 4 * MULTS[ln.mult].f; }
  function inFill(S, ctx, i) {
    var pos = ctx.beat(i), bar = Math.floor(pos / 4), inBar = pos - bar * 4, len = [1, 2, 4][raw(S, "fill", "length")];
    if (inBar < 4 - len - 1e-9) return false;
    var auto = [0, 4, 8, 16, 32][raw(S, "fill", "auto")];
    return !!(ctx.fills && ctx.fills[bar]) || (auto > 0 && bar % auto === auto - 1);
  }
  var T = {
    seed: function (S, P, c) {
      var f = raw(S, "seed", "focus"), m = eff(S, "seed", "morph");
      if (m <= 0 || (f > 0 && f - 1 !== c.li)) return P;
      var gi = raw(S, "seed", "genre"), G = L.genre(GENRES[gi]).lanes[c.id][0];
      return P.map(function (s, i) { return h(S.seed, c.li, i, gi, 11) < m ? cp(G[i % G.length]) : s; });
    },
    roll: function (S, P, c) {
      if (c.id !== "bass") return P;
      var st = raw(S, "roll", "style"), am = eff(S, "roll", "amount"), ra = eff(S, "roll", "ratchet"), n = spb(c.ln);
      var mask = [[0, 1, 1, 1], [0, 0, 1, 1], [0, 0, 1, 0], [0, 1, 1, 0]][st], vel = [0, 96, 84, 92], len = st === 2 ? 1.5 : 0.7;
      return P.map(function (s, i) {
        var q = Math.floor((i % n) * 4 / n);
        if (h(S.seed, i, 21) >= am) return s;
        if (!mask[q]) return null;
        var o = s ? cp(s) : { v: vel[q], n: prevN(P, i), l: len, a: false, s: false, r: 1, o: 0 };
        o.l = Math.min(o.l || len, len);
        if (h(S.seed, i, 22) < (q === 3 ? ra : ra * 0.3)) o.r = 2;
        return o;
      });
    },
    acid: function (S, P, c) {
      if (c.id !== "acid") return P;
      var ac = eff(S, "acid", "accent"), sl = eff(S, "acid", "slide"), oc = eff(S, "acid", "octave"), de = eff(S, "acid", "density"), sd = S.seed;
      return P.map(function (s, i) {
        var o = cp(s);
        if (!o && de > 0.5 && h(sd, i, 31) < (de - 0.5) * 2) o = { v: 88, n: [0, 0, 12, 3, 7, 10, 0][Math.floor(h(sd, i, 32) * 7)], l: 0.55, a: false, s: false, r: 1, o: 0 };
        else if (o && de < 0.5 && i % 4 !== 1 && h(sd, i, 33) < (0.5 - de) * 2) return null;
        if (!o) return null;
        o.a = (o.a && h(sd, i, 34) < 0.5 + ac) || h(sd, i, 35) < ac * 0.5;
        o.s = (o.s && h(sd, i, 36) < 0.5 + sl) || h(sd, i, 37) < sl * 0.5;
        if (h(sd, i, 38) < oc * 0.6) o.n += o.n >= 12 ? -12 : 12;
        o.v = o.a ? 120 : 88; o.l = o.s ? 1.05 : 0.55;
        return o;
      });
    },
    scale: function (S, P, c) {
      if (!PITCHED[c.id]) return P;
      return P.map(function (s) {
        if (!s) return s;
        var o = cp(s), q = scaleQuant(S, o.n); o.n = q.n;
        if (c.id === "stab") { var M = q.M, d = q.deg; o.ch = [0, 2, 4].map(function (k) { var dd = d + k; return M[dd % 7] + 12 * Math.floor(dd / 7) - M[d]; }); }
        return o;
      });
    },
    phase: function (S, P, c) {
      var tg = raw(S, "phase", "target"), hit = [["acid"], ["lead"], ["stab"], ["hats"], ["bass"], ["acid", "lead"]][tg];
      if (hit.indexOf(c.id) < 0) return P;
      var r = [[3, 4], [5, 4], [7, 8], [15, 16]][raw(S, "phase", "ratio")], n = Math.max(2, Math.min(MAXLEN, Math.round(P.length * r[0] / r[1])));
      var sh = c.cycle * eff(S, "phase", "drift") * 0.25, rot = Math.floor(sh), fr = sh - rot, o = [];
      for (var i = 0; i < n; i++) { var s = cp(P[(((i - rot) % P.length) + P.length) % P.length]); if (s) s.o = (s.o || 0) + fr; o.push(s); }
      return o;
    },
    mutate: function (S, P, c) {
      var M = S.pedals.mutate, seed = M.seeds[raw(S, "mutate", "slot") ? "B" : "A"], a = eff(S, "mutate", "amount"), lk = M.locks, n = spb(c.ln);
      return P.map(function (s, i) {
        var o = cp(s), downbeat = i % n === 0;
        if (!lk.r && h(seed, c.li, i, 41) < a * 0.45 && !(c.id === "kick" && downbeat)) o = o ? null : { v: 90, n: prevN(P, i), l: 0.6, a: false, s: false, r: 1, o: 0 };
        if (!o) return null;
        if (!lk.p && h(seed, c.li, i, 42) < a) {
          if (PITCHED[c.id]) o.n += [-5, -2, 2, 3, 5, 7, 12, -12][Math.floor(h(seed, c.li, i, 43) * 8)];
          else if (c.id === "hats") o.n = o.n ? 0 : 1;
        }
        if (!lk.a && h(seed, c.li, i, 44) < a * 0.5) { o.a = !o.a; o.v = clamp(o.v + (o.a ? 24 : -20), 30, 127); }
        return o;
      });
    },
    fill: function (S, P, c) {
      var ty = raw(S, "fill", "type"), n = spb(c.ln), src = P.map(cp), rs = -1;
      return P.map(function (s, i) {
        if (!inFill(S, c, i)) return s;
        if (rs < 0) rs = i;
        var o = cp(s), k = i - rs, rk = 0.6 + 0.4 * (k + 1) / Math.max(1, P.length - rs);
        if (ty === 0) {                                              // Roll: kick 16ths ramping up, hats ratchet, bass out
          if (c.id === "kick") return { v: Math.round(clamp(70 + 57 * rk, 1, 127)), n: 0, l: 0.5, r: 1, o: 0, fill: true };
          if (c.id === "hats") return { v: Math.round(80 * rk + 30), n: 0, l: 0.4, r: 2, o: 0, fill: true };
          if (c.id === "bass") return null;
          return o;
        }
        if (ty === 1) {                                              // Stutter: repeat the beat before the fill
          var j = rs - n + (k % n); o = cp(src[((j % P.length) + P.length) % P.length]);
          if (o) { o.fill = true; if (k >= n) o.r = 2; }
          return o;
        }
        if (ty === 2) {                                              // Gap: kick and bass drop out
          if (c.id === "kick" || c.id === "bass") return null;
          if (o && c.id === "acid") { o.n += 12; o.fill = true; }
          return o;
        }
        if (c.id === "hats") return { v: Math.round(50 + 70 * rk), n: 0, l: 0.3, r: k % 2 ? 2 : 1, o: 0, fill: true };   // Rise
        if (o && (c.id === "acid" || c.id === "lead")) { o.n += 12; o.v = Math.round(o.v * rk); o.fill = true; }
        return o;
      });
    },
    chance: function (S, P, c) {
      var p = eff(S, "chance", "prob"), cond = raw(S, "chance", "cond"), vy = eff(S, "chance", "vary"), n = spb(c.ln);
      return P.map(function (s, i) {
        if (!s) return s;
        var bar = Math.floor(c.beat(i) / 4), k = c.k0 + i, hit = [true, i % n !== 0, bar % 2 === 1, bar % 4 === 3, s.v < 96][cond];
        if (hit && h(S.seed, c.li, k, 51) >= p) return null;
        var o = cp(s); o.v = Math.round(clamp(o.v + (h(S.seed, c.li, k, 52) - 0.5) * 2 * vy * 30, 1, 127));
        return o;
      });
    },
    arc: function (S, P, c) { return gate(P, c, function (bar) { return energy(S, bar); }); }
  };
  function gate(P, c, en) {
    return P.map(function (s, i) {
      if (!s) return s;
      var e = en(Math.floor(c.beat(i) / 4));
      if (e < c.ln.enter) return null;
      if (s.v < 72 && e < c.ln.enter + 0.15) return null;
      var o = cp(s); o.v = Math.round(clamp(o.v * (0.72 + 0.28 * e), 1, 127));
      return o;
    });
  }
  // Render one cycle of lane li. k0 = the lane's global step index at the cycle start.
  // opts: { fills: {bar: true}, scene: fn(bar) -> energy }
  function renderCycle(S, li, cycle, k0, opts) {
    opts = opts || {};
    var ln = S.lanes[li], n = spb(ln);
    var ctx = { li: li, id: ln.id, ln: ln, cycle: cycle, k0: k0, fills: opts.fills, beat: function (i) { return (k0 + i) / n; } };
    var P = ln.vars[ln.var].slice(0, ln.len).map(cp);
    for (var c = 0; c < S.chain.length; c++) {
      var id = S.chain[c], pd = S.pedals[id];
      if (!pd.on) continue;
      P = T[id](S, P, ctx);
    }
    if (opts.scene) P = gate(P, ctx, opts.scene);
    return P;
  }
  // MIDI pitch(es) of a rendered step on lane id
  function pitches(S, id, s) {
    if (id === "kick") return [36];
    if (id === "hats") return [s.n ? 46 : 42];
    var base = S.root + ({ bass: 0, acid: 12, lead: 36, stab: 24 })[id] + s.n;
    if (id === "stab") return (s.ch || [0, 3, 7]).map(function (d) { return clamp(base + d, 0, 127); });
    return [clamp(base, 0, 127)];
  }
  function audible(S, li) { var any = S.lanes.some(function (l) { return l.solo; }), ln = S.lanes[li]; return any ? ln.solo : !ln.mute; }

  // ------------------------------------------------ offline render (export, previews)
  // Returns per lane a list of notes { b: start beat, d: length in beats, p: pitch, v: velocity }.
  function renderBars(S, bars, opts) {
    opts = opts || {};
    var out = [], endBeat = bars * 4, fills = opts.fills || {};
    S.lanes.forEach(function (ln, li) {
      var notes = []; out.push(notes);
      if (opts.respectMute !== false && !audible(S, li)) return;
      var n = spb(ln), k = 0, cycle = 0, guard = 0;
      var sceneFn = opts.energy || (opts.scene ? function (bar) { return SCENES[opts.scene](bars > 1 ? bar / (bars - 1) : 1); } : null);
      while (k / n < endBeat && guard++ < 4096) {
        var P = renderCycle(S, li, cycle, k, { fills: fills, scene: sceneFn });
        for (var i = 0; i < P.length && (k + i) / n < endBeat; i++) {
          var s = P[i]; if (!s) continue;
          var sw = ((k + i) % 2 === 1 ? ln.swing * 0.5 : 0) + (s.o || 0), st = (k + i + sw) / n, r = s.r || 1;
          var len = (s.l || 0.5) / n;
          if (s.s) { for (var j = 1; j <= P.length; j++) { if (P[(i + j) % P.length]) { len = j / n + 0.0625; break; } } }
          for (var q = 0; q < r; q++) {
            var b = st + q / (n * r), d = Math.min(len / r, 1 / (n * r)) * (r > 1 ? 0.9 : 1);
            if (r === 1) d = len;
            if (b >= endBeat) break;
            pitches(S, ln.id, s).forEach(function (p) { notes.push({ b: b, d: Math.max(1 / 64, Math.min(d, endBeat - b)), p: p, v: clamp(Math.round(s.v * (s.a ? 1 : 0.92)), 1, 127), li: li }); });
          }
        }
        k += P.length; cycle++;
      }
    });
    return out;
  }

  // ------------------------------------------------ one lane over a window of beats (the device's bar table)
  // Same notes as renderBars for those beats: cycles are counted from beat 0 so a window is a slice of the song.
  function renderWindow(S, li, fromBeat, toBeat, opts) {
    opts = opts || {};
    var ln = S.lanes[li], n = spb(ln), P0 = renderCycle(S, li, 0, 0, opts), L0 = Math.max(1, P0.length), out = [];
    var c = Math.max(0, Math.floor(fromBeat * n / L0) - 1), k = c * L0, guard = 0;
    while (k / n < toBeat && guard++ < 512) {
      var P = renderCycle(S, li, c, k, opts);
      for (var i = 0; i < P.length; i++) {
        var s = P[i]; if (!s) continue;
        var sw = ((k + i) % 2 === 1 ? ln.swing * 0.5 : 0) + (s.o || 0), st = (k + i + sw) / n, r = s.r || 1, len = (s.l || 0.5) / n;
        if (s.s) { for (var j = 1; j <= P.length; j++) { if (P[(i + j) % P.length]) { len = j / n + 0.0625; break; } } }
        for (var q = 0; q < r; q++) {
          var b = st + q / (n * r), d = r > 1 ? Math.min(len / r, 1 / (n * r)) * 0.9 : len;
          if (b < fromBeat - 1e-9 || b >= toBeat - 1e-9) continue;
          pitches(S, ln.id, s).forEach(function (p) { out.push({ b: b, d: Math.max(1 / 64, d), p: p, v: clamp(Math.round(s.v * (s.a ? 1 : 0.92)), 1, 127), a: !!s.a, n: s.n }); });
        }
      }
      k += P.length; c++;
    }
    out.sort(function (a, b) { return a.b - b.b || a.p - b.p; });
    return out;
  }

  // ------------------------------------------------ Transform: the pedal chain over notes already in a clip
  // notes: Live note dicts ({ note_id, pitch, start_time, duration, velocity, mute, probability, velocity_deviation }).
  // Returns { mods: changed note dicts (same note_id), adds: new notes (Fill) }. Only pedals that are on act:
  // Scale (pitch into the mode), Acid (accent, slide, octave), Chance (Live's note probability + velocity range),
  // Mutate (seeded pitch / accent, rhythm as mute), Phase (drift later per cycle), Fill (notes added at fill bars).
  // opts: { pitched: bool, root: bass root MIDI note, lenBeats, fills: { bar: true } }
  function transformNotes(S, notes, opts) {
    opts = opts || {};
    var on = function (id) { return S.pedals[id] && S.pedals[id].on; }, sd = S.seed, pitched = opts.pitched !== false;
    var list = notes.slice().sort(function (a, b) { return a.start_time - b.start_time || a.pitch - b.pitch; });
    var mods = [], adds = [], M = S.pedals.mutate, mseed = M.seeds[raw(S, "mutate", "slot") ? "B" : "A"], root = opts.root === undefined ? S.root : opts.root;
    list.forEach(function (nt, i) {
      var o = { note_id: nt.note_id, pitch: nt.pitch, start_time: nt.start_time, duration: nt.duration, velocity: nt.velocity,
                mute: nt.mute ? 1 : 0, probability: nt.probability === undefined ? 1 : nt.probability, velocity_deviation: nt.velocity_deviation || 0 };
      var step = Math.round(nt.start_time * 4), key = nt.note_id === undefined ? i : nt.note_id;
      if (on("scale") && pitched) { var rel = o.pitch - root, oct = Math.floor(rel / 12) * 12; o.pitch = clamp(root + oct + scaleQuant(S, rel - oct).n, 0, 127); }
      if (on("acid") && pitched) {
        var ac = eff(S, "acid", "accent"), sl = eff(S, "acid", "slide"), oc = eff(S, "acid", "octave");
        var acc = h(sd, step, 35) < ac * 0.6;
        o.velocity = acc ? Math.max(o.velocity, 118) : Math.min(o.velocity, 96);
        if (h(sd, step, 38) < oc * 0.5) o.pitch = clamp(o.pitch + (o.pitch - root >= 24 ? -12 : 12), 0, 127);
        var nx = list[i + 1];
        if (nx && h(sd, step, 37) < sl * 0.5 && nx.start_time > o.start_time) o.duration = nx.start_time - o.start_time + 1 / 64;
      }
      if (on("mutate")) {
        var a = eff(S, "mutate", "amount"), lk = M.locks;
        if (!lk.p && pitched && h(mseed, step, 42) < a) o.pitch = clamp(o.pitch + [-5, -2, 2, 3, 5, 7, 12, -12][Math.floor(h(mseed, step, 43) * 8)], 0, 127);
        if (!lk.a && h(mseed, step, 44) < a * 0.5) o.velocity = clamp(o.velocity + (o.velocity < 100 ? 24 : -20), 1, 127);
        if (!lk.r && h(mseed, step, 41) < a * 0.3 && step % 4 !== 0) o.mute = o.mute ? 0 : 1;
      }
      if (on("chance")) {
        var p = eff(S, "chance", "prob"), cond = raw(S, "chance", "cond"), bar = Math.floor(o.start_time / 4);
        var hit = [true, step % 4 !== 0, bar % 2 === 1, bar % 4 === 3, o.velocity < 96][cond];
        if (hit) o.probability = Math.round(p * 100) / 100;
        o.velocity_deviation = -Math.round(eff(S, "chance", "vary") * 40);
      }
      if (on("phase")) {
        var cyc = [12, 20, 14, 15][raw(S, "phase", "ratio")] / 4, drift = eff(S, "phase", "drift") * 0.25 * 0.25;
        o.start_time = Math.max(0, o.start_time + Math.floor(o.start_time / cyc) % 4 * drift);
      }
      o.velocity = clamp(Math.round(o.velocity), 1, 127);
      if (o.pitch !== nt.pitch || o.start_time !== nt.start_time || o.duration !== nt.duration || o.velocity !== nt.velocity ||
          o.mute !== (nt.mute ? 1 : 0) || o.probability !== (nt.probability === undefined ? 1 : nt.probability) || o.velocity_deviation !== (nt.velocity_deviation || 0)) mods.push(o);
    });
    if (on("fill") && list.length) {
      var len = opts.lenBeats || 16, bars = Math.max(1, Math.round(len / 4)), auto = [0, 4, 8, 16, 32][raw(S, "fill", "auto")], fl = [1, 2, 4][raw(S, "fill", "length")];
      var ty = raw(S, "fill", "type"), fills = opts.fills || {};
      if (!auto && !Object.keys(fills).length) fills[bars - 1] = true;
      for (var b = 0; b < bars; b++) {
        if (!(fills[b] || (auto && b % auto === auto - 1))) continue;
        var t0 = b * 4 + 4 - fl, src = list.filter(function (x) { return x.start_time >= t0 - 1 && x.start_time < t0; }), base = list[list.length - 1];
        for (var k2 = 0; k2 < fl * 4; k2++) {
          var t = t0 + k2 / 4, ramp = (k2 + 1) / (fl * 4);
          if (ty === 0 || ty === 3) adds.push({ pitch: (src[0] || base).pitch + (ty === 3 && pitched ? Math.floor(ramp * 3) * 12 : 0), start_time: t, duration: 0.2, velocity: Math.round(60 + 60 * ramp) });
          else if (ty === 1 && src.length) { var sn = src[k2 % src.length]; adds.push({ pitch: sn.pitch, start_time: t, duration: Math.min(0.25, sn.duration), velocity: sn.velocity }); }
        }
      }
      adds = adds.filter(function (a) { return a.start_time < len && !list.some(function (x) { return Math.abs(x.start_time - a.start_time) < 1e-6 && x.pitch === a.pitch; }); });
    }
    return { mods: mods, adds: adds };
  }

  // ------------------------------------------------ Standard MIDI Files (after the guide's toMidi)
  var PPQ = 96;
  function vlq(n) { var b = [n & 0x7f]; n >>= 7; while (n) { b.unshift((n & 0x7f) | 0x80); n >>= 7; } return b; }
  function str(s) { var o = []; for (var i = 0; i < s.length; i++) o.push(s.charCodeAt(i) & 0x7f); return o; }
  function chunk(tag, data) { var Ln = data.length; return str(tag).concat([(Ln >>> 24) & 255, (Ln >> 16) & 255, (Ln >> 8) & 255, Ln & 255], data); }
  function metaHead(name, bpm) {
    var us = Math.round(60000000 / bpm);
    return [0, 0xff, 0x03].concat(vlq(str(name).length), str(name), [0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255], [0, 0xff, 0x58, 4, 4, 2, 24, 8]);
  }
  function noteTrack(notes, ch, endTick, head) {
    var ev = [];
    notes.forEach(function (n) {
      var t = Math.round(n.b * PPQ), e = Math.max(t + 1, Math.round((n.b + n.d) * PPQ));
      ev.push([t, 0x90 | ch, n.p, n.v]); ev.push([Math.min(e, endTick), 0x80 | ch, n.p, 0]);
    });
    ev.sort(function (a, b) { return a[0] - b[0] || ((a[1] & 0xf0) === 0x80 ? -1 : 1); });   // note-offs first at equal times
    var tr = head ? head.slice() : [], last = 0;
    ev.forEach(function (e) { tr = tr.concat(vlq(e[0] - last), [e[1], e[2], e[3]]); last = e[0]; });
    return tr.concat(vlq(Math.max(0, endTick - last)), [0xff, 0x2f, 0]);
  }
  // one lane, format 0
  function laneMidi(S, li, bars, lanes, name) {
    var end = bars * 4 * PPQ, ln = S.lanes[li], ch = (S.midi.channels[li] || li + 1) - 1;
    var tr = noteTrack(lanes[li], ch, end, metaHead(name || ("Spektra XenoPineal - " + LANE_LABEL[ln.id]), S.bpm));
    return new Uint8Array(chunk("MThd", [0, 0, 0, 1, (PPQ >> 8) & 255, PPQ & 255]).concat(chunk("MTrk", tr)));
  }
  // all lanes, format 1: tempo track + one track per lane
  function multiMidi(S, bars, lanes, name, which) {
    var end = bars * 4 * PPQ, tracks = [chunk("MTrk", metaHead(name || "Spektra XenoPineal", S.bpm).concat(vlq(end), [0xff, 0x2f, 0]))];
    S.lanes.forEach(function (ln, li) {
      if (which && !which[li]) return;
      var ch = (S.midi.channels[li] || li + 1) - 1, nm = LANE_LABEL[ln.id];
      tracks.push(chunk("MTrk", noteTrack(lanes[li], ch, end, [0, 0xff, 0x03].concat(vlq(nm.length), str(nm)))));
    });
    var out = chunk("MThd", [0, 1, 0, tracks.length, (PPQ >> 8) & 255, PPQ & 255]);
    tracks.forEach(function (t) { out = out.concat(t); });
    return new Uint8Array(out);
  }
  // small SMF reader (self-check of exports)
  function readMidi(bytes) {
    var p = 0, u8 = bytes;
    function u32() { var v = (u8[p] << 24 | u8[p + 1] << 16 | u8[p + 2] << 8 | u8[p + 3]) >>> 0; p += 4; return v; }
    function u16() { var v = u8[p] << 8 | u8[p + 1]; p += 2; return v; }
    function tag() { var s = String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]); p += 4; return s; }
    function rv() { var v = 0, b; do { b = u8[p++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; }
    if (tag() !== "MThd") throw new Error("no MThd");
    var hl = u32(), fmt = u16(), ntr = u16(), div = u16(); p += hl - 6;
    var res = { format: fmt, tracks: [], ppq: div, tempo: 0 };
    for (var t = 0; t < ntr; t++) {
      if (tag() !== "MTrk") throw new Error("no MTrk " + t);
      var len = u32(), end = p + len, tick = 0, run = 0, tr = { name: "", notes: 0, on: {}, end: 0, ch: -1, maxTick: 0 }, ended = false;
      while (p < end) {
        tick += rv();
        var st = u8[p];
        if (st & 0x80) { p++; run = st; } else st = run;
        if (st === 0xff) { var ty = u8[p++], ml = rv(), d = u8.subarray(p, p + ml); p += ml;
          if (ty === 0x03) tr.name = String.fromCharCode.apply(null, d); if (ty === 0x51) res.tempo = Math.round(60000000 / (d[0] << 16 | d[1] << 8 | d[2]) * 100) / 100; if (ty === 0x2f) { ended = true; tr.end = tick; } }
        else if (st === 0xf0 || st === 0xf7) { p += rv(); }
        else { var hi = st & 0xf0, a = u8[p++], b = (hi === 0xc0 || hi === 0xd0) ? 0 : u8[p++];
          if (hi === 0x90 && b > 0) { tr.notes++; tr.on[a] = (tr.on[a] || 0) + 1; tr.ch = st & 15; }
          else if (hi === 0x80 || (hi === 0x90 && b === 0)) { if (!tr.on[a]) throw new Error("note-off without note-on, track " + t); tr.on[a]--; }
          tr.maxTick = tick; }
      }
      if (p !== end) throw new Error("track length mismatch " + t);
      if (!ended) throw new Error("no end of track " + t);
      var hanging = Object.keys(tr.on).filter(function (k) { return tr.on[k]; });
      if (hanging.length) throw new Error("hanging notes in track " + t + ": " + hanging.join(","));
      delete tr.on; res.tracks.push(tr);
    }
    return res;
  }

  // ------------------------------------------------ save files
  function serialize(S) { return JSON.stringify({ app: "spektra-pedals", v: 1, state: S }, null, 1); }
  function parse(txt) {
    var o = JSON.parse(txt), s = o && o.state ? o.state : o, D = defaultState();
    if (!s || !Array.isArray(s.lanes) || s.lanes.length !== 6 || !s.pedals) throw new Error("not a Spektra XenoPineal patch");
    // fill anything missing from defaults (older / hand-edited patches)
    Object.keys(D).forEach(function (k) { if (s[k] === undefined) s[k] = D[k]; });
    PEDALS.forEach(function (p) { if (!s.pedals[p.id]) s.pedals[p.id] = D.pedals[p.id]; Object.keys(D.pedals[p.id].k).forEach(function (k) { if (s.pedals[p.id].k[k] === undefined) s.pedals[p.id].k[k] = D.pedals[p.id].k[k]; }); });
    if (s.arr !== undefined && (typeof s.arr !== "object" || !Array.isArray(s.arr.rows))) s.arr = null;
    ["locks", "seeds", "tree", "node"].forEach(function (k) { if (s.pedals.mutate[k] === undefined) s.pedals.mutate[k] = D.pedals.mutate[k]; });
    if (!Array.isArray(s.chain) || s.chain.length !== CHAIN.length || CHAIN.some(function (id) { return s.chain.indexOf(id) < 0; })) s.chain = CHAIN.slice();
    s.lanes.forEach(function (ln, i) { ln.id = LANES[i]; ln.vars = (ln.vars || []).slice(0, 4); while (ln.vars.length < 4) ln.vars.push(pad32([null])); ln.vars = ln.vars.map(function (v) { return pad32(v.length ? v : [null]); }); ln.len = clamp(ln.len | 0, 1, MAXLEN); });
    return s;
  }

  return {
    LANES: LANES, LANE_LABEL: LANE_LABEL, MULTS: MULTS, MODES: MODES, NOTE: NOTE, GENRES: GENRES, VARS: VARS, MAXLEN: MAXLEN,
    PEDALS: PEDALS, PBY: PBY, CHAIN: CHAIN, SCENES: SCENES, PPQ: PPQ,
    h: h, hex: hex, newSeed: newSeed, clamp: clamp, cp: cp, rootFromKey: rootFromKey,
    defaultState: defaultState, loadGenre: loadGenre, knobDef: knobDef, raw: raw, eff: eff, fmtKnob: fmtKnob,
    energy: energy, arcShape: arcShape, arcBars: arcBars, spb: spb, renderCycle: renderCycle, pitches: pitches, audible: audible,
    renderBars: renderBars, renderWindow: renderWindow, transformNotes: transformNotes, scaleQuant: scaleQuant, quant: function (S, n) { return scaleQuant(S, n).n; }, vlq: vlq, str: str, chunk: chunk, metaHead: metaHead, noteTrack: noteTrack, laneMidi: laneMidi, multiMidi: multiMidi, readMidi: readMidi, serialize: serialize, parse: parse, inFill: inFill
  };
})();
