// Synthetic cases from site/guide/kick-bass.html section 10, run through a group-core build.
// usage: node tests/lib/lab.mjs [path to group-core.js or a spektra-groups.js bundle]  -> JSON
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export const SR = 48000, BPM = 145, SPB = SR * 60 / BPM, F1 = 43.65, NB = 24;
export function loadCore(path) {
  const c = vm.createContext({ Math, JSON, Array, Object, String, Number, Float32Array, Float64Array, Date, isFinite, module: { exports: {} }, post() {}, outlet() {},
    mgraphics: new Proxy({ size: [10, 10] }, { get: (t, k) => (k in t ? t[k] : () => ({ add_color_stop_rgba() {} })) }),
    Task: class { repeat() {} cancel() {} }, max: { getcolor: () => [0, 0, 0, 1] }, Dict: class { getkeys() { return null; } }, Buffer: class {} });
  vm.runInContext(readFileSync(path, 'utf8'), c);
  return c.SpektraGroup;
}
const semi = (n) => F1 * Math.pow(2, n / 12);
// a published member: fn(tb, ph, beat, t) per sample over NB beats
export function member(G, id, name, fn, beats = NB) {
  const p = new G.Publisher(name, SR), n = 1600, L = new Float32Array(n), P = new Float32Array(n), B = new Float64Array(n);
  for (let s = 0; s < SPB * beats; s += n) {
    for (let i = 0; i < n; i++) { const pos = (s + i) / SPB, b = Math.floor(pos), ph = pos - b; P[i] = ph; B[i] = b; L[i] = fn(ph * SPB / SR, ph, b, (s + i) / SR); }
    p.process(L, L, P, B, n, SPB);
  }
  return { id, name, pub: p };
}
// kick: sweep 250 Hz -> tail f with time constant tauS (s), decay tauD (s), optional 2nd harmonic (dB)
export const kick = (f = F1, tauS = 0.008, tauD = 0.12, h2Db = null) => (tb) => {
  const ph = 2 * Math.PI * (f * tb + (250 - f) * tauS * (1 - Math.exp(-tb / tauS)));
  const h = h2Db === null ? 0 : Math.pow(10, h2Db / 20) * Math.sin(2 * ph);
  return (Math.sin(ph) + h) * Math.exp(-tb / tauD) * 0.6;
};
// rolling bass on 16ths 2-4; noteOf(beat, q16) -> semitones from F1; retriggered at phase phi; optional h2
export const bass = (noteOf = () => 0, phi = 0, h2Db = null, delayMs = 0, sign = 1) => (tb, ph, b) => {
  const q16 = SPB / 4 / SR, tt = tb - delayMs / 1000, q = Math.floor(tt / q16);
  if (q < 1 || q > 3) return 0;
  const tn = tt - q * q16, f = semi(noteOf(b, q)), a = 2 * Math.PI * f * tn + phi;
  const h = h2Db === null ? 0 : Math.pow(10, h2Db / 20) * Math.sin(2 * a);
  return sign * (Math.sin(a) + h) * Math.min(1, tn / 0.002) * Math.exp(-tn / 0.08) * 0.5;
};
export function pair(G, a, b, band = 'sub') { return G.analyse([a, b], { lead: a.id, compare: b.id, band, key: -1 }).pair; }

function run(path) {
  const G = loadCore(path), K = member(G, 'k', 'Kick', kick());
  const note = (P, w) => (P && P[w] ? P[w].name + ' ' + (P[w].cents >= 0 ? '+' : '') + P[w].cents + 'c' : '—');
  const rd = (P) => ({ kick: note(P, 'noteA'), bass: note(P, 'noteB'), tuning: P.tuning ? P.tuning.verdict + ' ' + Math.round(Math.abs(P.tuning.centsApart)) + 'c' : '—',
    repeatDb: P.repeat ? +(P.repeat.b === null ? NaN : P.repeat.b).toFixed(1) : null, warn: (P.varies || []).join('+') || null,
    notes: P.notes && P.notes.b ? (P.notes.b.changes ? P.notes.b.notes.map((n) => n.name + '×' + n.count).join(' ') : 'steady') : 'n/a',
    phase: P.phase ? P.phase.fix : '—', h2: P.phase && P.phase.h2 ? (P.phase.h2.weak ? 'weak ' + P.phase.h2.weak : Math.round(P.phase.h2.deg) + '°→' + Math.round(P.phase.h2.afterDeg) + '° ' + P.phase.h2.effect) : null,
    transitions: P.transitions ? P.transitions.list.length + ' checked, worst ' + (P.transitions.worst ? P.transitions.worst.from + '→' + P.transitions.worst.to + ' ' + (P.transitions.worst.kind === 'same' ? Math.round(P.transitions.worst.levelDb) + ' dB tail' : Math.round(P.transitions.worst.overlapMs) + ' ms ovl, sum ' + (P.transitions.worst.sumDb === null ? '—' : P.transitions.worst.sumDb.toFixed(1))) : '—') : 'n/a' });
  const out = {};
  const kn = (c) => (c && c.tail ? G.noteOf(c.tail.f) : null);
  const kc = (P) => ({ kick: note(P, 'noteA'), curve: P.curveA ? (P.curveA.tail ? kn(P.curveA).name + ' ' + (kn(P.curveA).cents >= 0 ? '+' : '') + kn(P.curveA).cents + 'c from ' + Math.round(P.curveA.start) + ' Hz, settles ' + Math.round(P.curveA.settleMs) + ' ms, ' + P.curveA.tail.cycles.toFixed(1) + ' cyc' : (P.curveA.falling ? 'still falling' : 'no tail') + ' (' + P.curveA.pts.length + ' pts)') : 'n/a',
    tuning: P.tuning ? P.tuning.verdict + ' ' + Math.round(Math.abs(P.tuning.centsApart)) + 'c' : '—', phase: P.phase ? P.phase.fix : '—' });
  for (const [tS, tD] of [[0.008, 0.12], [0.008, 0.06], [0.025, 0.12], [0.025, 0.08], [0.025, 0.06], [0.025, 0.02], [0.008, 0.015], [0.008, 0.012], [0.008, 0.019], [0.004, 0.015]])
    out[`kick sweep ${tS * 1000} ms, decay ${tD * 1000} ms`] = kc(pair(G, member(G, 'k', 'Kick', kick(F1, tS, tD)), member(G, 'b', 'Bass', bass())));
  out['kick sweep 25 ms to G#1 tail, decay 120'] = kc(pair(G, member(G, 'k', 'Kick', kick(semi(3), 0.025, 0.12)), member(G, 'b', 'Bass', bass(() => 3))));
  out['steady retriggered F1'] = rd(pair(G, K, member(G, 'b', 'Bass', bass())));
  out['F1/G#1 alternating per 16th'] = rd(pair(G, K, member(G, 'b', 'Bass', bass((b, q) => (q % 2 ? 0 : 3)))));
  out['F1/G#1 alternating per beat'] = rd(pair(G, K, member(G, 'b', 'Bass', bass((b) => (b % 2 ? 3 : 0)))));
  out['one colour note per bar (G#1)'] = rd(pair(G, K, member(G, 'b', 'Bass', bass((b, q) => (b % 4 === 3 && q === 3 ? 3 : 0)))));
  out['free-running bass 44.4 Hz'] = rd(pair(G, K, member(G, 'b', 'Bass', (tb, ph, b, t) => { const q = Math.floor(ph * 4), tq = tb - q * SPB / 4 / SR; return q ? Math.sin(2 * Math.PI * 44.4 * t) * Math.min(1, tq / 0.002) * Math.exp(-tq / 0.08) * 0.5 : 0; })));
  out['bass an octave up, kick H2 -12 dB (Low)'] = rd(pair(G, member(G, 'k', 'Kick', kick(F1, 0.008, 0.12, -12)), member(G, 'b', 'Bass', bass(() => 12, 0.7)), 'low'));
  out['bass an octave up, kick no H2 (Low)'] = rd(pair(G, K, member(G, 'b', 'Bass', bass(() => 12, 0.7)), 'low'));
  out['same note, both H2 -10 dB, phi 1.2 (Low)'] = rd(pair(G, member(G, 'k', 'Kick', kick(F1, 0.008, 0.12, -10)), member(G, 'b', 'Bass', bass(() => 0, 1.2, -10)), 'low'));
  return out;
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) console.log(JSON.stringify(run(process.argv[2] || new URL('../../src/shared/group-core.js', import.meta.url).pathname), null, 1));
