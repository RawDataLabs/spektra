// Spektra 1.4.0: the Issue board. Part 1: the rules (issue-board.js, no drawing).
// Part 2 (below): the ISSUES view in the real Group window (group-ui.js) at every window size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { makeWorld } from './lib/world.mjs';
import { readSrc } from './lib/src.mjs';
import { kick, F1, SPB, SR } from './lib/lab.mjs';

const DIST = process.env.SPEKTRA_DIST;
const ctx = vm.createContext({ Math, Object, Array, JSON, String, isNaN });
// SPEKTRA_DIST=<dir>: the IssueBoard block out of the built bundle
const boardSrc = DIST ? (() => { const s = readFileSync(`${DIST}/spektra-groups.js`, 'utf8'), i = s.indexOf('var IssueBoard ='); return s.slice(i, s.indexOf('if (typeof module', i)); })()
  : readSrc('issue-board.js');
vm.runInContext(boardSrc.replace(/^var IssueBoard =/m, 'globalThis.IssueBoard ='), ctx);
const IB = ctx.IssueBoard;

const PAIR = 'Kick \u2192 Bass', SEL = { lead: 'Kick', compare: 'Bass', band: 'sub' };
const OV = (v, band = 'sub') => ({ kind: 'overlap', key: 'overlap|' + PAIR, band, state: v > 5 ? 'over' : 'ok', sev: v > 15 ? 'bad' : 'warn', value: v });
const NA = (reason, band = 'sub') => ({ kind: 'overlap', key: 'overlap|' + PAIR, band, state: 'na', reason });
// one analysis per call; `perBar` analyses per bar (beats advance 4/perBar each time)
// all analyses of one call fall inside one bar; that bar is summed up by the next call
function feeder(board) {
  let bar = 0, song = 1;
  return (readings, { perBar = 2, sel = SEL, playing = true, tracks = ['Kick', 'Bass'] } = {}) => {
    for (let i = 0; i < perBar; i++) {
      const beats = bar * 4 + (i + 1) * 4 / (perBar + 1);
      board.ingest({ beats, songBar: song, playing, sel, tracks, readings: typeof readings === 'function' ? readings() : readings });
    }
    if (playing) { bar++; song++; }
  };
}
const ids = (b) => [...b.list().map((x) => x.id + ':' + x.status)];

test('enter: over in 2 of the last 4 bars; one bar alone does not enter', () => {
  const b = new IB.Board(), bar = feeder(b);
  bar([OV(30)]); bar([OV(2)]); bar([OV(2)]); bar([OV(2)]); bar([]);
  assert.deepEqual(ids(b), [], 'a single bar over does not enter');
  bar([OV(30)]); bar([OV(2)]); bar([OV(31)]); bar([]);
  assert.deepEqual(ids(b), ['overlap|' + PAIR + '|sub:open']);
  const it = b.list()[0];
  assert.equal(it.scope.text, PAIR + ' \u00b7 Sub');
  assert.equal(it.typical, 30.5); assert.equal(it.worst.v, 31);
});

test('fixed after 4 judged bars within target; not-judged bars never count as clean', () => {
  const b = new IB.Board(), bar = feeder(b);
  for (let i = 0; i < 4; i++) bar([OV(30)]);
  bar([]);                                                     // close the last bar
  // 3 bars clean, then silence and a stopped transport: still not fixed
  bar([OV(2)]); bar([OV(2)]); bar([OV(2)]);
  for (let i = 0; i < 6; i++) bar([NA('Bass is silent')]);
  bar([OV(2)], { playing: false }); bar([OV(2)], { playing: false });
  bar([]);
  let it = b.list()[0];
  assert.equal(it.status, 'improving', 'within target for 3 judged bars: improving, not fixed');
  assert.equal(it.okRun, 3);
  assert.equal(it.nowNA, 'Bass is silent', 'the last bar had nothing judged');
  assert.ok(it.notJudged >= 6);
  bar([OV(3)]); bar([]);
  it = b.list()[0];
  assert.equal(it.status, 'fixed');
});

test('a fixed issue that comes back reopens the same entry; order never re-sorts', () => {
  const b = new IB.Board(), bar = feeder(b);
  const MONO = (v) => ({ kind: 'mono', key: 'mono|Pad', band: 'sub', state: v > -20 ? 'over' : 'ok', sev: v > -10 ? 'bad' : 'warn', value: v });
  for (let i = 0; i < 3; i++) bar([OV(8), MONO(-30)]);          // overlap enters first (amber)
  for (let i = 0; i < 3; i++) bar([OV(8), MONO(2)]);           // then a worse (red) mono problem
  bar([]);
  assert.deepEqual(ids(b).map((s) => s.split(':')[0].split('|')[0]), ['overlap', 'mono'], 'entry order, not worst first');
  for (let i = 0; i < 5; i++) bar([OV(2), MONO(2)]);
  bar([]);
  assert.equal(b.list()[0].status, 'fixed');
  for (let i = 0; i < 3; i++) bar([OV(25), MONO(2)]);
  bar([]);
  const L = b.list();
  assert.equal(L.length, 2, 'no duplicate entry');
  assert.equal(L[0].status, 'open'); assert.equal(L[0].reopened, 1); assert.ok(L[0].cameBack !== null);
  assert.equal(L[0].id.split('|')[0], 'overlap', 'still first');
});

test('pair and band: another selection never fixes, overwrites or mixes up an issue', () => {
  const b = new IB.Board(), bar = feeder(b);
  for (let i = 0; i < 3; i++) bar([OV(30)]);
  bar([]);
  // switch to Low: the Sub issue gets "not checked now", Low readings are a separate issue
  const LOW = { ...SEL, band: 'low' };
  for (let i = 0; i < 8; i++) bar([OV(2, 'low')], { sel: LOW });
  bar([], { sel: LOW });
  let L = b.list();
  assert.equal(L.length, 1, 'Low within target creates nothing');
  assert.equal(L[0].scope.band, 'sub'); assert.equal(L[0].status, 'open', 'Sub not fixed by Low readings');
  assert.match(L[0].nowNA, /select Kick \u2192 Bass, Sub/);
  // another pair with the same problem kind: its own entry
  const OTHER = { lead: 'Bass', compare: 'Kick', band: 'sub' };
  const OVo = (v) => ({ ...OV(v), key: 'overlap|Bass \u2192 Kick' });
  for (let i = 0; i < 3; i++) bar([OVo(40)], { sel: OTHER });
  bar([], { sel: OTHER });
  L = b.list();
  assert.deepEqual([...L.map((x) => x.scope.text)], [PAIR + ' \u00b7 Sub', 'Bass \u2192 Kick \u00b7 Sub']);
  assert.equal(L[0].worst.v, 30, 'the first issue keeps its own worst');
});

test('stopped: the board does not change; dismiss hides an open issue until it has been fixed', () => {
  const b = new IB.Board(), bar = feeder(b);
  for (let i = 0; i < 3; i++) bar([OV(30)]);
  bar([]);
  const rev = b.rev, before = JSON.stringify(b.list());
  for (let i = 0; i < 10; i++) bar([OV(2)], { playing: false });
  assert.equal(b.rev, rev); assert.equal(JSON.stringify(b.list()), before);
  b.dismiss(b.list()[0].id);
  for (let i = 0; i < 4; i++) bar([OV(30)]);
  assert.equal(b.list().length, 0, 'dismissed: stays hidden while still a problem');
  for (let i = 0; i < 5; i++) bar([OV(2)]);
  for (let i = 0; i < 3; i++) bar([OV(30)]);
  bar([]);
  assert.equal(b.list().length, 1, 'comes back as new after it was fixed once');
});

test('memory stays bounded: 16 bars per issue, at most 24 issues', () => {
  const b = new IB.Board(), bar = feeder(b);
  for (let k = 0; k < 40; k++) {
    const key = 'mono|T' + k, r = () => [{ kind: 'mono', key, band: 'sub', state: 'over', sev: 'bad', value: 3 }];
    for (let i = 0; i < 3; i++) bar(r);
  }
  for (let i = 0; i < 40; i++) bar([]);
  assert.ok(b.list().length <= IB.MAX_ISSUES);
  assert.ok(b.list().every((x) => x.hist.length <= IB.HIST));
  assert.ok(Object.keys(b.rec).length <= IB.MAX_TRACKED);
});

// ---------------------------------------------------------------- part 2: the ISSUES view
// kick with a long tail into a rolling bass on the kick's note, but out of phase: overlap + phase issues
const bassOut = (tb) => {
  const q16 = SPB / 4 / SR, q = Math.floor(tb / q16); if (q < 1 || q > 3) return 0;
  const tn = tb - q * q16; return 0.5 * Math.sin(2 * Math.PI * F1 * tn + 3.4) * Math.min(1, tn / 0.002) * Math.exp(-tn / 0.08);
};
const pad = (tb) => 0.15 * Math.sin(2 * Math.PI * 55 * tb);    // mono: L = R in the world, so no mono issue
async function boardWorld(size) {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kick(F1, 0.008, 0.2));
  W.spektra('202', { name: 'Bass', index: 1 }, bassOut);
  W.spektra('303', { name: 'Pad', index: 2 }, pad);
  const v = W.groupView({ name: 'Kick', index: 0 }, 1, size);
  await W.run(6);
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'sub' });
  await W.run(12);
  return { W, v };
}
const texts = async (W) => (await W.run(0.1)).at(-1).view0.texts;

test('the Group window keeps real issues, shows pair and band, and the strip and values on each', async () => {
  const { W, v } = await boardWorld([1180, 690]);
  const L = v.c.board.list();
  assert.ok(L.some((x) => x.kind === 'overlap' && x.status !== 'fixed'), 'overlap kept: ' + L.map((x) => x.id));
  v.c.issues(1);
  const tx = (await texts(W)).join('\n');
  assert.match(tx, /^ISSUES/m);
  assert.match(tx, /Kick \u2192 Bass \u00b7 Sub/);
  assert.match(tx, /typical .*worst .*target \u2264 5 ms/);
  assert.match(tx, /\u26d3 Kick: /, 'chain folded to one line');
  assert.doesNotMatch(tx, /DS Kick|Operator/, 'no instrument named as if Spektra had seen it');
  // switching band does not fix or move it
  const before = v.c.board.list().find((x) => x.kind === 'overlap');
  v.c.choose({ lead: 'Kick', compare: 'Bass', band: 'low' });
  await W.run(10);
  const after = v.c.board.list().find((x) => x.id === before.id);
  assert.ok(after && after.status !== 'fixed', 'Sub overlap still there, not fixed');
  assert.equal(after.seq, before.seq);
  assert.match((await texts(W)).join('\n'), /not checked now: select Kick \u2192 Bass, Sub/);
});

// fill the board with more issues than fit, then walk every page at a window size
function fill(c, n) {
  c.board.reset();
  let beats = 0;
  for (let bar = 0; bar < 4; bar++) for (let k = 0; k < 2; k++) {
    beats += 2;
    const rs = [];
    for (let i = 0; i < n; i++) {
      const kind = ['overlap', 'phase', 'tuning', 'mono', 'clash'][i % 5];
      const key = kind === 'mono' ? 'mono|Track ' + i : kind + '|Track ' + i + ' \u2192 Bass';
      rs.push({ kind, key, band: ['sub', 'low', 'full'][i % 3], state: 'over', sev: i % 2 ? 'bad' : 'warn', value: kind === 'mono' ? 4 : 40 + i,
                info: { title: kind + ' ' + i, target: '\u2264 5 ms', fix: 'fix it', short: 'fix it short', note: 'A long note about this fix that has to wrap over a few lines when the chain is open. '.repeat(3),
                        tracks: ['Track ' + i, 'Bass'] } });
    }
    c.board.ingest({ beats, songBar: bar + 1, playing: true, sel: SEL, tracks: ['Bass'], readings: rs });
  }
  c.board.ingest({ beats: beats + 4, songBar: 6, playing: true, sel: SEL, tracks: ['Bass'], readings: [] });
}
for (const size of [[600, 320], [1000, 600], [1180, 690]]) {
  test(`every issue and every open chain is reachable at ${size.join(' x ')}`, async () => {
    const W = makeWorld();
    W.spektra('101', { name: 'Kick', index: 0 }, kick(F1, 0.008, 0.2));
    W.spektra('202', { name: 'Bass', index: 1 }, bassOut);
    const v = W.groupView({ name: 'Kick', index: 0 }, 1, size);
    await W.run(6);
    fill(v.c, 13);
    v.c.issues(1);
    await W.run(0.1);
    const all = v.c.board.list().map((x) => x.id), seen = new Set();
    const I0 = v.c.inspect().issues;
    assert.ok(I0.pages > 1, 'more issues than fit: paged');
    for (let p = 0; p < I0.pages; p++) {
      v.c.issuePage(p); await W.run(0.05);
      const I = v.c.inspect().issues;
      assert.equal(I.page, p);
      I.tiles.forEach((t) => {
        seen.add(t.id);
        assert.ok(t.y >= I.area.y - 0.5 && t.y + t.h <= I.area.y + I.area.h + 0.5, `tile ${t.id} inside the board`);
      });
    }
    assert.deepEqual([...seen].sort(), [...all].sort(), 'every issue on some page');
    // open each chain: its page shows it whole, nothing cut
    for (const id of all) {
      v.c.issueOpen(id); await W.run(0.05);
      const I = v.c.inspect().issues, t = I.tiles.find((x) => x.id === id);
      assert.ok(t, `opening ${id} shows its page`);
      assert.ok(t.open && t.chainLines > 0 && !t.cut, `${id}: whole chain drawn (${t.chainLines} lines, cut ${t.cut})`);
      assert.ok(t.y + t.h <= I.area.y + I.area.h + 0.5);
    }
  });
}

test('the strip view and paint rate are unchanged: the board draws only in the Group window', async () => {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kick(F1, 0.008, 0.2));
  W.spektra('202', { name: 'Bass', index: 1 }, bassOut);
  const strip = W.groupView({ name: 'Kick', index: 0 }, 1, [344, 161]);
  await W.run(14);
  assert.equal(strip.c.board.list().length, 0, 'the strip view keeps no board');
  assert.ok(!(await texts(W)).some((s) => /^ISSUES/.test(s)));
});

test('numbers are classified unrounded and never shown contradicting their state', async () => {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kick(F1, 0.008, 0.2));
  const c = W.groupView({ name: 'Kick', index: 0 }, 1, [1180, 690]).c;
  assert.equal(c.fmtIssue('tuning', 15.3, 'warn'), '15.3 c', 'over 15 c: not "15 c"');
  assert.equal(c.fmtIssue('tuning', 15.004, 'bad'), '15.004 c');
  assert.equal(c.fmtIssue('tuning', 31, 'bad'), '31 c');
  assert.equal(c.fmtIssue('overlap', 5.4, 'ok'), '5 ms', 'within: 5 \u2264 5');
  assert.equal(c.fmtIssue('mono', -19.7, 'warn'), '\u221219.7 dB S/M', 'over \u221220 dB: not "\u221220"');
  assert.equal(c.fmtIssue('mono', -0.3, 'bad'), '0 dB S/M', 'no "\u22120"');
  assert.equal(c.fmtIssue('phase', 72, 'ok', 'tail quiet there'), '72\u00b0 (tail quiet there)', 'within target for a stated reason');
});

test('a phase that passes only because the lead\'s tail is quiet never reads "within target" or "in phase"', async () => {
  const W = makeWorld();
  W.spektra('101', { name: 'Kick', index: 0 }, kick(F1, 0.008, 0.2));
  W.spektra('202', { name: 'Bass', index: 1 }, bassOut);
  const v = W.groupView({ name: 'Kick', index: 0 }, 1, [1180, 690]), strip = W.groupView({ name: 'Bass', index: 1 }, 1, [344, 161]);
  await W.run(8);
  const bad = /within target|in phase/;
  // the board: a Sub phase issue at 160\u00b0, then bars that pass only because the kick's tail is quiet
  v.c.boardFeed = () => {};
  const b = v.c.board; b.reset();
  const PH = (st) => ({ kind: 'phase', key: 'phase|Kick \u2192 Bass', band: 'sub', state: st, sev: 'bad', value: 160, okWhy: st === 'ok' ? 'quiet' : undefined,
    info: { title: 'Handover phase Kick \u2192 Bass', target: '\u2264 60\u00b0', fix: 'Utility on Bass: Phase \u00d8 L and \u00d8 R on', short: 'Utility on Bass: Phase \u00d8 L+R' } });
  const OVL = { kind: 'overlap', key: 'overlap|Kick \u2192 Bass', band: 'sub', state: 'over', sev: 'bad', value: 40, info: { title: 'Overlap', target: '\u2264 5 ms', fix: 'Shorten', short: 'Shorten' } };
  let beats = 0;
  const bar = (rs) => { for (const k of [1, 2]) b.ingest({ beats: beats + k * 1.3, songBar: 1, playing: true, sel: SEL0, tracks: ['Kick', 'Bass'], readings: rs }); beats += 4; };
  const SEL0 = { lead: 'Kick', compare: 'Bass', band: 'sub' };
  for (let i = 0; i < 3; i++) bar([PH('over'), OVL]);
  for (let i = 0; i < 2; i++) bar([PH('ok'), OVL]);
  bar([PH('ok')]);                                   // closes the 2nd quiet bar; this bar passes quietly so far
  v.c.issues(1);
  let tx = (await texts(W)).join('\n');
  assert.equal(b.list().find((x) => x.kind === 'phase').status, 'improving');
  assert.match(tx, /TAIL QUIET 2\/4/);
  assert.match(tx, /phase doesn't matter now: Kick's tail is quiet there/);
  assert.doesNotMatch(tx, bad);
  v.c.issueOpen('phase|Kick \u2192 Bass|sub');
  tx = (await texts(W)).join('\n');
  assert.match(tx, /Fix the Overlap on Kick \u2192 Bass \u00b7 Sub first/, 'overlap open on the same pair and band: fix it first');
  for (let i = 0; i < 3; i++) bar([PH('ok')]);
  tx = (await texts(W)).join('\n');
  assert.equal(b.list().find((x) => x.kind === 'phase').status, 'fixed');
  assert.match(tx, /\u2713 TAIL QUIET/); assert.doesNotMatch(tx, /\u2713 FIXED bar/); assert.doesNotMatch(tx, bad);
  // the cards, the header chip and the strip view, with the analysis' phase reading quiet at 160\u00b0
  v.c.issues(0);
  const quiet = (c) => { c.A.pair.phase = { deg: 160, quiet: true, verdict: 'ok', fix: 'flip polarity of Bass', track: 'Bass', shiftMs: 10, t0: 0 }; c.refreshedT = 1e15; };
  quiet(v.c); quiet(strip.c);
  let f = (await W.run(0.05)).at(-1);
  const big = f[v.key].texts.join('\n');
  assert.match(big, /PHASE quiet/); assert.doesNotMatch(big, /PHASE 160/); assert.doesNotMatch(big, bad);
  assert.match(big, /phase doesn't matter now/, 'WAVE text column');
  v.c.tab('pair', 'pair'); quiet(v.c);
  f = (await W.run(0.05)).at(-1);
  assert.match(f[v.key].texts.join('\n'), /160\u00b0 \u2192 phase doesn't matter now/, 'Pair card');
  assert.doesNotMatch(f[v.key].texts.join('\n'), bad);
  // the strip's older layout (no What to fix list) printed "160\u00b0 in phase" for this
  strip.c.A.fix = null; quiet(strip.c);
  const st = (await W.run(0.05)).at(-1)[strip.key].texts.join('\n');
  assert.match(st, /tail quiet/, 'strip view'); assert.doesNotMatch(st, bad, 'strip view');
});
