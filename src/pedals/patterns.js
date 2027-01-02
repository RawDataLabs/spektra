/*
 * Spektra XenoPineal: pattern library.
 * Kick + bass: the 11 patterns of the guide's GenreMIDI.patterns (site/guide/genres.html), data unchanged.
 * Acid: the guide's acid lines ACID_A / ACID_B (section 6) as one bar each, plus ACID_STYLE (psy / goa).
 * Lead, hats, stab: original patterns written for this device (no transcriptions).
 *
 * Step format used everywhere in the device: null (rest) or { v: velocity 1-127, n: semitones from the key
 * root (drum lanes: 0 = closed hat / kick, 1 = open hat), l: length in steps, a: accent, s: slide }.
 */
var PedalsLib = (function () {
  "use strict";
  // ------------------------------------------------ guide data (genres.html, GenreMIDI.patterns)
  // bass step: [step, semitones from root, velocity, length in 16ths, flags]  flags: "a" accent, "s" slide into next
  function roll(vels, len, skip) { var o = []; for (var b = 0; b < 4; b++) for (var q = 1; q <= 3; q++) { var s = b * 4 + q; if (skip && skip.indexOf(s) >= 0) continue; o.push([s, 0, vels[q - 1], len, ""]); } return o; }
  var K4 = [[0, 110], [4, 110], [8, 110], [12, 110]];
  var GUIDE = [
    { id: "prog-roll", bpm: 138, root: 30, kick: K4, bass: roll([96, 84, 90], 0.75, [15]) },
    { id: "prog-gallop", bpm: 136, root: 30, kick: K4, bass: (function () { var o = []; for (var b = 0; b < 4; b++) { o.push([b * 4 + 2, 0, 92, 0.75, ""]); o.push([b * 4 + 3, 0, 86, 0.75, ""]); } return o; })() },
    { id: "fullon-roll", bpm: 145, root: 29, kick: K4, bass: roll([100, 88, 94], 0.7) },
    { id: "psytech-roll", bpm: 141, root: 33, kick: [[0, 120], [4, 120], [8, 120], [12, 120]], bass: (function () { var o = roll([88, 80, 104], 0.55); o[o.length - 1][4] = "a"; o[o.length - 1][2] = 112; return o; })() },
    { id: "psytech-offbeat", bpm: 140, root: 33, kick: [[0, 120], [4, 120], [8, 120], [12, 120]], bass: [[2, 0, 100, 1.5, ""], [6, 0, 96, 1.5, ""], [10, 0, 100, 1.5, ""], [14, 12, 104, 1.5, ""]] },
    { id: "dark-roll", bpm: 152, root: 28, kick: K4, bass: (function () { var o = roll([100, 86, 92], 0.6); o[10][1] = 1; return o; })() },
    { id: "hitech-roll", bpm: 180, root: 31, kick: K4, bass: roll([104, 90, 96], 0.5) },
    { id: "tekno-kick", bpm: 172, root: 29, kick: [[0, 127], [4, 127], [8, 127], [12, 127]], bass: [] },
    { id: "tekno-offbeat", bpm: 175, root: 29, kick: [[0, 124], [4, 124], [8, 124], [12, 124]], bass: [[2, 0, 104, 1.4, ""], [6, 0, 98, 1.4, ""], [10, 0, 104, 1.4, ""], [14, 0, 98, 1, ""], [15, 12, 110, 0.6, "a"]] },
    { id: "tekno-acid", bpm: 175, root: 29, kick: [[0, 124], [4, 124], [8, 124], [12, 124]],
      bass: [[1, 0, 84, 1, ""], [2, 12, 116, 1, "as"], [3, 0, 84, 1, ""], [6, 3, 84, 1, "s"], [7, 0, 112, 1, "a"], [9, 0, 84, 1, ""], [10, 12, 84, 1, "s"], [11, 7, 116, 1, "a"], [14, 0, 84, 1, ""], [15, 12, 84, 0.8, ""]] },
    { id: "acid-303", bpm: 138, root: 33, kick: K4,
      bass: [[0, 0, 116, 1, "a"], [2, 12, 84, 1, "s"], [3, 0, 84, 1, ""], [5, 0, 112, 1, "a"], [6, 3, 84, 1, "s"], [7, 0, 84, 1, ""], [8, 12, 116, 1, "a"], [10, 0, 84, 1, ""], [11, 7, 84, 1, "s"], [12, 12, 84, 1, ""], [14, 0, 112, 1, "a"], [15, 0, 84, 1, ""]] }
  ];
  // acid lines (genres.html section 6): [semitones, accent, slide], null = rest; notes are 41 + semitones there (F2)
  var ACID_A = [null, [0], [12, 1], [3, 0, 1], null, [0], [7, 1], [10, 0, 1], null, [0], [1, 1], [0, 0, 1], null, [3], [12, 1, 1], [7]];
  var ACID_B = [null, [0], [5, 1], [7, 0, 1], [8], [7], [3, 1], null, [12, 1], [10, 0, 1], [7], [3], [1, 1, 1], [0], null, [10, 0, 1]];
  var ACID_STYLE = {
    psy: { base: 260, sweep: 2.2, envOct: 3.6, accOct: 1.4, dec: 0.085, q: 5.5, drive: 3.2, phPer: 4, phFb: 0.55, phMix: 0.5, pulse: 0.65, pulseDiv: 4, pulseShape: 'gate', dl: 0.75, dlFb: 0.3, dlMix: 0.18, len: 0.5, glide: 0.045 },
    goa: { base: 330, sweep: 2.8, envOct: 3.0, accOct: 1.2, dec: 0.24, q: 8, drive: 2.0, phPer: 16, phFb: 0.7, phMix: 0.55, pulse: 0.3, pulseDiv: 2, pulseShape: 'sine', dl: 0.75, dlFb: 0.55, dlMix: 0.32, len: 0.75, glide: 0.08 }
  };
  var ACID_STAGES = ['dry', 'filter', 'drive', 'phaser', 'pulse', 'delay'];

  // ------------------------------------------------ original lanes (this device)
  // [step, semitones, velocity, length, flags]; hats: semitones 0 = closed, 1 = open
  function every(steps, n, v, l, f) { return steps.map(function (s, i) { return [s, typeof n === "function" ? n(i) : n, typeof v === "function" ? v(i, s) : v, l, f || ""]; }); }
  var OFF = [2, 6, 10, 14], GHOST = [3, 7, 11, 15], NOTK = [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14, 15], ALL = [];
  for (var i = 0; i < 16; i++) ALL.push(i);
  var HATS = {
    prog: [every(OFF, 0, 100, 0.5).concat(every(GHOST, 0, 56, 0.5)), every(OFF, 0, 100, 0.5).concat(every(GHOST, 0, 56, 0.5)).concat([[14, 1, 92, 1, ""]]).filter(function (x, k, a) { return !(x[0] === 14 && x[1] === 0); })],
    fullon: [every(NOTK, 0, function (k, s) { return [0, 64, 104, 72][s % 4]; }, 0.5), every(OFF, 1, 104, 1).concat(every([1, 3, 5, 7, 9, 11, 13, 15], 0, 62, 0.5))],
    psytech: [every(NOTK, 0, function (k, s) { return [0, 58, 96, 66][s % 4]; }, 0.5).filter(function (x) { return x[0] !== 10; }).concat([[10, 1, 100, 1, ""]]), every(OFF, 1, 108, 1)],
    dark: [every(ALL, 0, function (k, s) { return [90, 58, 80, 62][s % 4]; }, 0.5), every(ALL, 0, function (k, s) { return [84, 56, 70, 56][s % 4]; }, 0.5).filter(function (x) { return x[0] !== 6 && x[0] !== 14; }).concat([[6, 1, 96, 1, ""], [14, 1, 96, 1, ""]])],
    hitech: [every(ALL, 0, function (k, s) { return [70, 55, 96, 55][s % 4]; }, 0.4), every(OFF, 1, 100, 0.8).concat(every([1, 3, 5, 7, 9, 11, 13, 15], 0, 70, 0.4))],
    tekno: [every(OFF, 1, 112, 1), every(ALL, 0, function (k, s) { return s % 4 === 2 ? 112 : 64; }, 0.4)],
    acid: [every(OFF, 1, 104, 1).concat(every([1, 3, 5, 7, 9, 11, 13, 15], 0, 58, 0.5)), every(ALL, 0, function (k, s) { return s % 2 ? 60 : (s % 4 === 2 ? 108 : 80); }, 0.5)]
  };
  var LEAD = {
    call: [[2, 12, 100, 1, ""], [3, 15, 80, 0.5, ""], [6, 19, 104, 1.5, "a"], [10, 17, 90, 1, ""], [11, 15, 80, 0.5, ""], [14, 12, 96, 2, ""]],
    arp: every(NOTK, function (k) { return [0, 7, 12, 15, 12, 7][k % 6] + 12; }, 84, 0.5),
    rise: [[2, 24, 110, 0.5, "a"], [6, 22, 90, 0.5, ""], [10, 24, 110, 0.5, "a"], [13, 19, 90, 0.5, ""], [14, 17, 90, 1, ""]],
    dark: [[1, 13, 96, 0.5, ""], [3, 12, 80, 0.5, ""], [5, 13, 96, 0.5, ""], [9, 12, 100, 1, "s"], [10, 13, 90, 1, ""], [14, 7, 90, 1, ""]]
  };
  var STAB = {
    off: [[2, 0, 100, 0.5, ""], [10, 0, 100, 0.5, ""]],
    push: [[3, 0, 96, 0.5, ""], [11, 0, 96, 0.5, ""], [14, 5, 90, 0.5, ""]],
    prog: [[6, 0, 90, 1.5, ""], [14, 3, 86, 1.5, ""]],
    tekno: [[2, 0, 112, 0.4, "a"], [5, 0, 100, 0.4, ""], [10, 0, 112, 0.4, "a"], [13, -2, 100, 0.4, ""]]
  };
  var FAMILY = {
    prog: { hats: "prog", lead: ["arp", "call"], stab: ["prog", "off"] },
    fullon: { hats: "fullon", lead: ["call", "arp"], stab: ["push", "off"] },
    psytech: { hats: "psytech", lead: ["call", "rise"], stab: ["off", "push"] },
    dark: { hats: "dark", lead: ["dark", "arp"], stab: ["push", "off"] },
    hitech: { hats: "hitech", lead: ["arp", "dark"], stab: ["push", "tekno"] },
    tekno: { hats: "tekno", lead: ["rise", "call"], stab: ["tekno", "off"] },
    acid: { hats: "acid", lead: ["call", "rise"], stab: ["off", "tekno"] }
  };
  // short labels, families, tempo ranges from the guide's tempo map
  var META = {
    "prog-roll": ["Prog · roll", "prog", [132, 138]], "prog-gallop": ["Prog · gallop", "prog", [132, 138]],
    "fullon-roll": ["Full-on · roll", "fullon", [138, 148]], "psytech-roll": ["Psytech · roll", "psytech", [138, 147]],
    "psytech-offbeat": ["Psytech · off-beat", "psytech", [138, 147]], "dark-roll": ["Dark · roll", "dark", [145, 170]],
    "hitech-roll": ["Hi-tech · roll", "hitech", [155, 200]], "tekno-kick": ["Tekno · kick bass", "tekno", [150, 185]],
    "tekno-offbeat": ["Tekno · off-beat", "tekno", [150, 185]], "tekno-acid": ["Tekno · acid", "tekno", [150, 185]],
    "acid-303": ["Acid techno · 303", "acid", [130, 150]]
  };
  // bass B: a sibling groove from the same family where the guide has one
  var BASS_B = { "prog-roll": "prog-gallop", "prog-gallop": "prog-roll", "psytech-roll": "psytech-offbeat", "psytech-offbeat": "psytech-roll", "tekno-offbeat": "tekno-acid", "tekno-acid": "tekno-offbeat", "tekno-kick": "tekno-offbeat" };

  // ------------------------------------------------ conversion to device steps
  function steps(list, len) {
    var o = []; for (var k = 0; k < (len || 16); k++) o.push(null);
    list.forEach(function (e) { o[e[0]] = { v: e[2], n: e[1], l: e[3], a: e[4].indexOf("a") >= 0, s: e[4].indexOf("s") >= 0 }; });
    return o;
  }
  function kickSteps(k) { return steps(k.map(function (x) { return [x[0], 0, x[1], 0.5, ""]; })); }
  function acidSteps(line) { return line.map(function (st) { return st ? { v: st[1] ? 120 : 88, n: st[0], l: st[2] ? 1.05 : 0.55, a: !!st[1], s: !!st[2] } : null; }); }
  var BY = {}; GUIDE.forEach(function (g) { BY[g.id] = g; });
  var LANES = ["kick", "bass", "acid", "lead", "hats", "stab"];
  // A and B for every lane of a genre (C and D are grown from A by the engine on load)
  function genre(id) {
    var g = BY[id] || GUIDE[3], m = META[g.id], F = FAMILY[m[1]], bB = BY[BASS_B[g.id]] || g;
    return {
      id: g.id, name: m[0], family: m[1], bpm: g.bpm, root: g.root, range: m[2],
      lanes: {
        kick: [kickSteps(g.kick), kickSteps(g.kick)],
        bass: [steps(g.bass), steps(bB.bass)],
        acid: [acidSteps(ACID_A), acidSteps(ACID_B)],
        lead: [steps(LEAD[F.lead[0]]), steps(LEAD[F.lead[1]])],
        hats: [steps(HATS[F.hats][0]), steps(HATS[F.hats][1])],
        stab: [steps(STAB[F.stab[0]]), steps(STAB[F.stab[1]])]
      }
    };
  }
  return { ids: GUIDE.map(function (g) { return g.id; }), genre: genre, lanes: LANES, meta: META,
           ACID_A: ACID_A, ACID_B: ACID_B, ACID_STYLE: ACID_STYLE, ACID_STAGES: ACID_STAGES,
           // the JSON-like library as one object (for the Library panel / save files)
           library: function () { var o = {}; GUIDE.forEach(function (g) { o[g.id] = genre(g.id); }); return o; } };
})();
