// Minimal GenExpr -> JS translator for the subset Spektra uses (Param, History, assignments,
// ternaries, wrap/max/dbtoa/cos/sin, twopi, samplerate). Lints unknown identifiers so a typo
// in the .genexpr fails here instead of silently in Max.
const FUNCS = ['wrap', 'max', 'min', 'dbtoa', 'cos', 'sin', 'sqrt', 'abs', 'floor'];
const CONSTS = ['twopi', 'samplerate'];

export function compileGen(src) {
  const code = src.replace(/\/\/.*$/gm, '');
  const params = {}, hist = {}, body = [], locals = new Set(), ins = new Set(), outs = new Set();
  for (const stmt of code.split(';').map((s) => s.trim()).filter(Boolean)) {
    let m;
    if ((m = /^Param\s+(\w+)\s*\(\s*(-?[\d.]+)\s*(,\s*min\s*=\s*-?[\d.]+\s*,\s*max\s*=\s*-?[\d.]+\s*)?\)$/.exec(stmt))) { params[m[1]] = +m[2]; continue; }
    if ((m = /^History\s+(\w+)\s*\(\s*(-?[\d.]+)\s*\)$/.exec(stmt))) { hist[m[1]] = +m[2]; continue; }
    m = /^(\w+)\s*=(?!=)([\s\S]*)$/.exec(stmt);
    if (!m) throw new Error(`unsupported statement: ${stmt}`);
    const [, lhs, rhs] = m;
    if (params[lhs] !== undefined) throw new Error(`assignment to Param ${lhs}`);
    // lint identifiers on the right-hand side
    for (const id of rhs.match(/\b[A-Za-z_]\w*\b/g) || []) {
      if (/^in\d$/.test(id)) { ins.add(id); continue; }
      if (FUNCS.includes(id) || CONSTS.includes(id) || params[id] !== undefined || hist[id] !== undefined || locals.has(id)) continue;
      throw new Error(`unknown identifier '${id}' in: ${stmt}`);
    }
    if (/^out\d$/.test(lhs)) outs.add(lhs); else if (hist[lhs] === undefined) locals.add(lhs);
    body.push([lhs, rhs]);
  }
  const rw = (e) => e.replace(/\b([A-Za-z_]\w*)\b/g, (w) => (hist[w] !== undefined ? `H.${w}` : params[w] !== undefined ? `P.${w}` : w));
  const js = body.map(([l, r]) => `${hist[l] !== undefined ? `H.${l}` : (/^out\d$/.test(l) ? l : `var ${l}`)} = ${rw(r)};`).join('\n');
  const outList = [...outs].sort();
  const fn = new Function('in1', 'in2', 'in3', 'P', 'H', 'samplerate', 'twopi', 'wrap', 'max', 'min', 'dbtoa', 'cos', 'sin', 'sqrt', 'abs', 'floor',
    `var ${outList.join(', ')};\n${js}\nreturn [${outList.join(', ')}];`);
  const lib = [2 * Math.PI, (x, lo, hi) => lo + ((((x - lo) % (hi - lo)) + (hi - lo)) % (hi - lo)), Math.max, Math.min,
    (x) => Math.pow(10, x / 20), Math.cos, Math.sin, Math.sqrt, Math.abs, Math.floor];
  return {
    params, hist, ins: [...ins].sort(), outs: outList,
    instance(sr = 48000) {
      const P = { ...params }, H = { ...hist };
      return { P, step: (a, b, c) => fn(a, b, c, P, H, sr, ...lib) };
    },
  };
}
