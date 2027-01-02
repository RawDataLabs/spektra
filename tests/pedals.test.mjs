// Spektra XenoPineal: engine generator rules, the Spektra pack, the device core (bar table, instrument mapping) and
// a dry run of every Live Object Model write against a mocked Live Set that records the calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import vm from 'node:vm';
import { liveSet, loadDevice, table, deviceModel } from './lib/pedals-sim.mjs';
import { readPatch } from './lib/src.mjs';

const src = (f) => readFileSync(new URL(`../src/pedals/${f}`, import.meta.url), 'utf8');
function engine() {
  const c = vm.createContext({ Math, JSON, Object, Array, String, Number });
  vm.runInContext(['patterns.js', 'engine.js', 'pack.js'].map(src).join('\n') + '\nthis.E = PedalsEngine; this.P = SpektraPack.load();', c);
  return { E: c.E, P: c.P };
}
const { E, P } = engine();
const j = (x) => JSON.stringify(x);

// ---------------------------------------------------------------- engine rules
test('every pedal changes the pattern when it is switched on (or off, for the ones on by default)', () => {
  const base = E.defaultState();
  for (const id of E.CHAIN) {
    const A = E.defaultState(); A.pedals[id].on = true;
    if (id === 'seed') { A.pedals.seed.k.morph = 0.7; A.pedals.seed.k.genre = 9; }
    if (id === 'roll') { A.pedals.roll.k.style = 2; A.pedals.roll.k.ratchet = 0.8; }
    if (id === 'scale') A.pedals.scale.k.mode = 3;
    if (id === 'fill') A.pedals.fill.k.auto = 1;
    if (id === 'arc') A.pedals.arc.k.length = 0;
    const B = JSON.parse(j(A)); B.pedals[id].on = false;
    assert.notEqual(j(E.renderBars(A, 8, { respectMute: false })), j(E.renderBars(B, 8, { respectMute: false })), id);
  }
  assert.ok(base.pedals.acid.on && base.pedals.scale.on);
});

test('Scale puts every pitched note in the mode; Phase changes the cycle length; seeds make it repeatable', () => {
  const S = E.defaultState(); S.pedals.scale.on = true; S.pedals.scale.k.mode = 1;
  const deg = E.MODES[1].deg, all = E.renderBars(S, 4, { respectMute: false });
  for (const li of [1, 2, 3]) for (const n of all[li]) assert.ok(deg.includes(((n.p - S.root) % 12 + 12) % 12), `lane ${li} pitch ${n.p}`);
  const T = E.defaultState(); T.pedals.phase.on = true; T.pedals.phase.k.ratio = 0; T.pedals.phase.k.target = 0;
  assert.equal(E.renderCycle(T, 2, 0, 0).length, 12);
  T.pedals.phase.k.ratio = 1; assert.equal(E.renderCycle(T, 2, 0, 0).length, 20);
  assert.equal(j(E.renderBars(S, 8)), j(E.renderBars(JSON.parse(j(S)), 8)));
});

test('a bar window is exactly that slice of the song (what the device plays = what it writes)', () => {
  const S = E.defaultState(); Object.values(S.pedals).forEach((p) => { p.on = true; }); S.pedals.fill.k.auto = 1; S.trip = 0.5;
  S.lanes[5].mult = 3; S.lanes[2].swing = 0.2;
  const all = E.renderBars(S, 8, { respectMute: false });
  for (const li of [0, 1, 2, 4, 5]) {
    const w = []; for (let b = 0; b < 8; b++) w.push(...E.renderWindow(S, li, b * 4, b * 4 + 4));
    const key = (n) => n.b.toFixed(5) + ':' + n.p + ':' + n.v;
    assert.equal(j(w.map(key).sort()), j(all[li].map(key).sort()), `lane ${li}`);
  }
});

test('Fill lands on the fill bars; Arc gates lanes by energy; Chance is seeded per step', () => {
  const S = E.defaultState(); S.pedals.fill.on = true; S.pedals.fill.k.auto = 1; S.pedals.fill.k.type = 0; S.pedals.fill.k.length = 0;
  const k = E.renderBars(S, 8, { respectMute: false })[0], fillNotes = k.filter((n) => n.b % 16 >= 15);
  assert.ok(fillNotes.length >= 4, 'kick roll in the last beat of every 4th bar');
  assert.ok(!k.some((n) => n.b >= 3 && n.b < 4 && n.b % 1 !== 0), 'no roll in bar 1');
  const A = E.defaultState(); A.pedals.arc.on = true; A.pedals.arc.k.shape = 0; A.pedals.arc.k.depth = 1; A.pedals.arc.k.length = 1;
  const r = E.renderBars(A, 16, { respectMute: false }), first = (li) => Math.min(...r[li].map((n) => Math.floor(n.b / 4)));
  assert.ok(first(0) < first(2) && first(2) < first(5), `kick ${first(0)} < acid ${first(2)} < stab ${first(5)}`);
});

test('Transform: Scale, Chance (Live note probability), Mutate locks, Fill adds', () => {
  const S = E.defaultState(); S.pedals.chance.k.cond = 0;
  const notes = Array.from({ length: 16 }, (_, i) => ({ note_id: i + 1, pitch: 33 + [0, 1, 2, 4, 6, 8, 9, 11][i % 8], start_time: i / 4, duration: 0.2, velocity: 100, mute: 0, probability: 1, velocity_deviation: 0 }));
  const r = E.transformNotes(S, notes, { root: 33, lenBeats: 4 });
  const byId = Object.fromEntries(notes.map((n) => [n.note_id, { ...n }])); r.mods.forEach((m) => Object.assign(byId[m.note_id], m));
  const deg = E.MODES[S.pedals.scale.k.mode].deg;
  Object.values(byId).forEach((n) => { assert.ok(deg.includes(((n.pitch - 33) % 12 + 12) % 12), 'in mode'); assert.equal(n.probability, 0.85); });
  assert.equal(r.adds.length > 0, true, 'Fill adds notes in the last bar');
  const M = E.defaultState(); Object.keys(M.pedals).forEach((k) => { M.pedals[k].on = k === 'mutate'; }); M.pedals.mutate.k.amount = 1; M.pedals.mutate.locks.p = true;
  assert.ok(E.transformNotes(M, notes, {}).mods.every((m) => m.pitch === notes[m.note_id - 1].pitch), 'pitch lock holds');
});

// ---------------------------------------------------------------- pack
test('Spektra pack: 10 kits load into a state, 8 curves stay in 0-1 and move their pedals', () => {
  assert.equal(P.kits.length, 10); assert.equal(P.automation.length, 8);
  for (const k of P.kits) {
    const S = E.defaultState(); P.toPedals(S, k.id);
    assert.equal(S.bpm, k.bpm, k.id); assert.ok(S.lanes.some((l) => !l.mute), k.id);
    for (const l of S.lanes) if (!l.mute) assert.ok(l.vars[0].some(Boolean), `${k.id} ${l.id}`);
  }
  for (const c of P.automation) {
    for (let b = 0; b < c.bars * 2; b += 0.25) { const v = P.value(c.id, b); assert.ok(v >= 0 && v <= 1, `${c.id} ${b}`); }
    if (!c.pedals.length) continue;
    const S = E.defaultState(), vals = [0, c.bars * 0.9].map((b) => { P.applyPedals(S, c.id, b); return j([S.trip, S.pedals]); });
    assert.notEqual(vals[0], vals[1], c.id);
  }
});

// ---------------------------------------------------------------- the device
function boot(set, o = {}) {
  const dev = loadDevice(set, o), patch = readPatch('Spektra XenoPineal').patcher;
  dev.send('dictname', '---pedals_state');
  const params = [];
  (function walk(p) { p.boxes.forEach(({ box }) => { const v = box.saved_attribute_attributes && box.saved_attribute_attributes.valueof; if (box.parameter_enable && v && v.parameter_initial && box.maxclass !== 'v8ui') params.push([v.parameter_longname, v.parameter_initial[0]]); if (box.patcher) walk(box.patcher); }); })(patch);
  params.filter(([n]) => !['Skin', 'Calm', 'Thru'].includes(n)).forEach(([n, v]) => dev.send('k', ...n.split(' '), v));
  dev.send('init'); dev.send('active', 1);
  return dev;
}
const paramOut = (outs) => outs.filter((o) => o[0] === 'param');
const info = (outs) => outs.filter((o) => o[0] === 'info').map((o) => o.slice(1).join(' '));

test('defaults: Kit "Prog roll", F minor, Lane auto (Bass from the track name), Play off = empty table', () => {
  const set = liveSet({ trackName: 'Bass', instrument: 'simpler' }), dev = boot(set);
  const S = dev.ctx.PedalsEngine && dev.ctx.CORE.state();
  assert.equal(S.kit, 'prog-roll-f-144'); assert.equal(S.root % 12, 5); assert.equal(S.pedals.scale.k.mode, 0);
  assert.equal(dev.ctx.CORE.laneId(), 'bass');
  assert.equal(table(dev.outs).size, 0, 'nothing plays before Play');
  dev.send('k', 'Play', 1);
  const t = table(dev.outs);
  assert.ok(t.size > 8, `table has ${t.size} slots`);
  for (const [i, v] of t) { assert.ok(i >= 0 && i < 384); for (let q = 0; q < v.length; q += 3) { assert.ok(v[q] >= 0 && v[q] <= 127 && v[q + 1] > 0 && v[q + 2] >= 5, `slot ${i}: ${v}`); } }
  // bar 5 starts: the other half of the ring gets bar 6, the half playing bar 5 is left alone
  dev.take(); dev.send('bar', 5);
  const w = dev.outs.filter((o) => o[0] === 'tbl').map((o) => o[2]);
  assert.ok(w.length && w.every((i) => i < 192), 'bar 6 goes to slots 0-191');
  dev.send('k', 'Play', 0); assert.ok(dev.outs.some((o) => o[0] === 'flush'));
});

test('Play: footswitches, Fill and Mutate change the next bar at once', () => {
  const set = liveSet({ trackName: 'Acid 303' }), dev = boot(set);
  dev.send('k', 'Play', 1); dev.send('bar', 0);
  const t0 = JSON.stringify([...table(dev.outs)]);
  dev.send('k', 'Acid', 'On', 0);
  const t1 = JSON.stringify([...table(dev.outs)]);
  assert.notEqual(t0, t1, 'Acid footswitch off changes the table');
  dev.send('k', 'Mutate', 1);
  assert.notEqual(JSON.stringify([...table(dev.outs)]), t1, 'Mutate changes the table');
  assert.ok(paramOut(dev.outs).some((o) => o[1] === 'Mutate_On' && o[2] === 1), 'Mutate switches its pedal on (as a Live parameter)');
  dev.send('k', 'Fill', 1);
  assert.ok(info(dev.outs).some((s) => /fill at the end of bar 2/.test(s)));
});

test('instrument: Drum Rack pads map by name, with a pad override; Simpler plays one-shots at C3', () => {
  const drums = liveSet({ trackName: 'Kick', instrument: 'drums' }), d = boot(drums);
  assert.equal(d.ctx.CORE.inst().kind, 'drums'); assert.equal(d.ctx.CORE.inst().pads.length, 6);
  d.send('k', 'Play', 1);
  const kicks = [...table(d.outs).values()].flatMap((v) => v.filter((x, i) => i % 3 === 0));
  assert.ok(kicks.length && kicks.every((p) => p === 36), 'kick lane plays the "Kick 808" pad');
  assert.ok(info(d.outs).some((s) => /Drum Rack "Psy Kit" · 6 pads/.test(s)) && info(d.outs).some((s) => /Kick → 36 Kick 808/.test(s)));
  assert.ok(d.outs.some((o) => o[0] === 'padmenu' && o[2] === '39 Clap'), 'pad menu lists the pads');
  d.send('k', 'Lane', 6);    // Hats
  const hats = new Set([...table(d.outs).values()].flatMap((v) => v.filter((x, i) => i % 3 === 0)));
  assert.ok([...hats].every((p) => p === 42 || p === 46), `hats on the hat pads: ${[...hats]}`);
  d.send('k', 'Lane', 7); d.send('pad', 6);    // Stab -> override to "Perc Tom" (47)
  assert.ok([...table(d.outs).values()].every((v) => v.filter((x, i) => i % 3 === 0).every((p) => p === 47)), 'override pad');
  const simp = liveSet({ trackName: 'Kick', instrument: 'simpler' }), s = boot(simp); s.send('k', 'Play', 1);
  assert.ok([...table(s.outs).values()].every((v) => v[0] === 60), 'one-shot kick at C3 on Simpler');
});

// ---------------------------------------------------------------- LOM dry run (the calls are recorded for docs/reference.md)
const REPORT = {};
const record = (mode, set) => { REPORT[mode] = set.log.filter((l) => l.op !== 'observe').map((l) => `${l.op === 'set' ? 'set ' : ''}${l.path.replace(/\d+/g, 'N')} ${l.fn}`).filter((v, i, a) => a.indexOf(v) === i); };

test('Write clip (Replace): one remove_notes_extended + one add_new_notes on the selected clip; Revert restores', () => {
  const set = liveSet({ trackName: 'Bass' }), dev = boot(set), before = j(set.full.notes.notes.map((n) => [n.pitch, n.start_time]));
  set.log.length = 0;
  dev.send('write', 'clip');
  const calls = set.log.filter((l) => l.op === 'call').map((l) => l.fn);
  assert.deepEqual(calls, ['get_all_notes_extended', 'remove_notes_extended', 'add_new_notes']);
  assert.ok(set.full.notes.notes.length > 11 && set.full.notes.notes.every((n) => n.pitch >= 17 && n.pitch <= 60));
  record('Write clip (selected clip)', set);
  set.log.length = 0; dev.send('revert');
  assert.equal(j(set.full.notes.notes.map((n) => [n.pitch, n.start_time])), before, 'Revert puts the old notes back');
  record('Revert (clip)', set);
});

test('Write clip (Merge) keeps the old notes; Write clip into an empty slot creates a clip of Write Length', () => {
  const set = liveSet({ trackName: 'Bass' }), dev = boot(set);
  dev.send('k', 'Write', 'Target', 1); dev.send('write', 'clip');
  const old = [0, 1, 2, 3, 4.5, 6, 7.25, 9, 10.5, 12, 14];
  assert.ok(old.every((t) => set.full.notes.notes.some((n) => n.start_time === t && n.velocity === 96)) && set.full.notes.notes.length > 11, 'old notes kept, new ones added');
  const s2 = liveSet({ trackName: 'Bass', detail: 'none' }), d2 = boot(s2);
  d2.send('k', 'Write', 'Length', 2); s2.log.length = 0; d2.send('write', 'clip');
  const c = s2.slots[1].clip;
  assert.ok(c && c.props.length === 16 && c.notes.notes.length > 0, '4-bar clip with notes');
  assert.ok(c.notes.notes.every((n) => n.start_time < 16));
  assert.deepEqual(s2.log.filter((l) => l.op === 'call').map((l) => l.fn), ['create_clip', 'add_new_notes']);
  record('Write clip (new clip in the empty slot)', s2);
  s2.log.length = 0; d2.send('revert'); assert.equal(s2.slots[1].props.has_clip, 0, 'Revert deletes the clip it made');
  record('Revert (new clip)', s2);
  // a slot highlighted on another track (1.6.2): not that one, the first empty slot of this track
  const s3 = liveSet({ detail: 'none', highlight: 'other' }), d3 = boot(s3); s3.log.length = 0;
  assert.ok(d3.send('write', 'clip') > 0);
  assert.equal(s3.other.clipSlots[0].props.has_clip, 0, 'the other track is left alone');
  assert.ok(s3.slots[1].clip && s3.slots[1].clip.notes.notes.length > 0, 'written into slot 2 of this track');
});

test('Write arrangement: six section clips (or one per locator) with energy by section; Revert deletes them', () => {
  const set = liveSet({ trackName: 'Acid' }), dev = boot(set); set.log.length = 0;
  dev.send('write', 'arrangement');
  const arr = set.track.arr;
  assert.deepEqual(arr.map((c) => [c.props.start_time, c.props.length]), [[0, 64], [64, 64], [128, 128], [256, 64], [320, 128], [448, 64]]);
  assert.deepEqual(arr.map((c) => c.props.name), ['Acid · Intro', 'Acid · Build', 'Acid · Drop', 'Acid · Break', 'Acid · Drop 2', 'Acid · Outro']);
  const dens = arr.map((c) => c.notes.notes.length / c.props.length);
  assert.ok(dens[2] > dens[0] && dens[3] < dens[2], 'drop busier than intro and break');
  record('Write arrangement (sections)', set);
  set.log.length = 0; dev.send('revert'); assert.equal(set.track.arr.length, 0); record('Revert (arrangement)', set);
  const cues = liveSet({ trackName: 'Bass', cues: [[32, 'Drop'], [0, 'Intro'], [96, 'Break']] }), d2 = boot(cues);
  d2.send('k', 'Arrange', 'At', 1); cues.log.length = 0; d2.send('write', 'arrangement');
  assert.deepEqual(cues.track.arr.map((c) => [c.props.start_time, c.props.length, c.props.name]), [[0, 32, 'Bass · Intro'], [32, 64, 'Bass · Drop'], [96, 64, 'Bass · Break']]);
  record('Write arrangement (locators)', cues);
  const none = liveSet(), d3 = boot(none); d3.send('k', 'Arrange', 'At', 1);
  assert.equal(d3.send('write', 'arrangement'), -1, 'no locators: refused with a message');
});

test('Transform: one apply_note_modifications (+ add_new_notes only for Fill); Revert restores', () => {
  const set = liveSet({ trackName: 'Acid' }), dev = boot(set), before = j(set.full.notes.notes);
  dev.send('k', 'Fill', 'On', 0); set.log.length = 0;
  dev.send('transform');
  assert.deepEqual(set.log.filter((l) => l.op === 'call').map((l) => l.fn), ['get_all_notes_extended', 'apply_note_modifications']);
  assert.ok(set.full.notes.notes.every((n) => n.probability === 0.85 || Math.round(n.start_time * 4) % 4 === 0), 'Chance: note probability on off-beats');
  record('Transform clip', set);
  dev.send('revert'); assert.equal(j(set.full.notes.notes.map((n) => [n.pitch, n.start_time, n.velocity])), j(JSON.parse(before).map((n) => [n.pitch, n.start_time, n.velocity])));
  dev.send('k', 'Fill', 'On', 1); set.log.length = 0; dev.send('transform');
  assert.deepEqual(set.log.filter((l) => l.op === 'call').map((l) => l.fn), ['get_all_notes_extended', 'apply_note_modifications', 'add_new_notes']);
  record('Transform clip (Fill on)', set);
  const s2 = liveSet({ detail: 'none' }), d2 = boot(s2); assert.equal(d2.send('transform'), -1);
});

test('instrument scan + lane from the track name use only reads (get) and one observer', () => {
  const set = liveSet({ trackName: 'Lead 2 answer', instrument: 'drums' }), dev = boot(set);
  assert.equal(dev.ctx.CORE.laneId(), 'lead2');
  assert.ok(!set.log.some((l) => l.op !== 'observe'), 'no set/call while scanning');
  assert.deepEqual(set.log.filter((l) => l.op === 'observe').map((l) => l.fn), ['devices', 'tempo']);
  // a device change is reported inside Live's notification: the rescan runs later (Task), not in the callback
  set.notify(set.track, 'devices'); assert.equal(dev.posts.filter((p) => /failed/.test(p)).length, 0);
  dev.runLater(); assert.equal(dev.ctx.CORE.inst().kind, 'drums');
  REPORT['Instrument scan (reads only)'] = ['get this_device canonical_parent (up to the Track: type)', 'get id N (Track) name, devices', 'get id N type, name, class_name, can_have_drum_pads', 'get id N drum_pads', 'get id N (DrumPad) chains, name, note', 'observe id N (Track) devices', 'get + observe live_set tempo'];
  mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
  writeFileSync(new URL('./out/pedals-lom-calls.json', import.meta.url), JSON.stringify(REPORT, null, 1));
});

test('the window role draws from the Dict and sends edits back as act messages', () => {
  const set = liveSet(), strip = boot(set), win = loadDevice(null, { size: [1180, 262] });
  win.send('bigview', 1); win.send('dictname', '---pedals_state');
  assert.deepEqual(win.outs.map((o) => o[0]), ['act', 'act'], 'the window says hello');
  assert.equal(strip.dicts.get('---pedals_state'), undefined, 'no Dict writes before a window is open');
  strip.send('act', win.outs[0][1]); strip.ctx.CORE.syncDict(Date.now() + 1000);
  assert.ok(strip.outs.some((o) => o[0] === 'sync'));
  const d = strip.dicts.get('---pedals_state'); win.dicts.set('---pedals_state', d); win.outs.length = 0;
  win.send('sync');
  assert.equal(win.ctx.host.S().kit, 'prog-roll-f-144');
  win.ctx.host.toggle('acid'); win.ctx.host.stepSet(1, 3, null);
  const acts = win.outs.filter((o) => o[0] === 'act').map((o) => JSON.parse(o[1]));
  assert.deepEqual(acts.map((a) => a[0]), ['toggle', 'stepSet']);
  strip.take(); acts.forEach((a) => strip.send('act', JSON.stringify(a)));
  assert.ok(paramOut(strip.outs).some((o) => o[1] === 'Acid_On' && o[2] === 0), 'footswitch from the window -> Live parameter');
  assert.equal(strip.ctx.CORE.state().lanes[1].vars[strip.ctx.CORE.state().lanes[1].var][3], null, 'step edit from the window');
  for (const sk of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) for (const calm of [0, 1]) { win.send('skin', sk); win.send('calm', calm); win.paint(); strip.send('skin', sk); strip.send('calm', calm); strip.paint(); }
  assert.deepEqual(strip.posts.filter((p) => /error/i.test(p)), []); assert.deepEqual(win.posts.filter((p) => /error/i.test(p)), []);
});

test('the state survives save and reload (the XenoPineal State blob)', () => {
  const set = liveSet(), a = boot(set);
  a.ctx.host.reorder(0, 8); a.send('act', JSON.stringify(['stepSet', 2, 5, { v: 77, n: 7 }]));
  const blob = a.ctx.getvalueof();
  const b = loadDevice(liveSet()); b.ctx.setvalueof(blob); b.send('dictname', 'x'); b.send('k', 'Kit', 0); b.send('init');
  assert.equal(b.ctx.CORE.state().chain[8], 'seed'); assert.equal(b.ctx.CORE.state().lanes[2].vars[0][5].v, 77);
});

test('Pedals-only skins: text and values keep their contrast in every Live theme; default skin is Psychedelic', () => {
  const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  const c = vm.createContext({ Math, JSON, Object, Array, String, Number, max: { getcolor: () => null } });
  vm.runInContext([read('shared/render-gate.js'), read('shared/skin-theme.js'), read('alien/kit.js'), read('pedals/pedal-skins.js')].join('\n') + '\nthis.SS = SpektraSkins; this.PS = PedalSkins;', c);
  const { SS, PS } = c;
  assert.deepEqual([...PS.ids], ['psychedelic', 'tek', 'rave', 'newage']);
  for (const id of PS.ids) for (const bg of [[0.075, 0.08, 0.09, 1], [0.36, 0.37, 0.39, 1], [0.93, 0.94, 0.95, 1]]) {
    const P = PS.palette(id, SS.palette('analyzer', 'classic', bg, null)), ref = SS.mix(P.bgTop, P.bgBot, 0.5);
    assert.ok(SS.contrast(P.text, ref) >= 4.5, `${id} text ${SS.contrast(P.text, ref).toFixed(2)}`);
    assert.ok(SS.contrast(P.accent, ref) >= 3 && SS.contrast(P.ghost, ref) >= 3, `${id} accent/ghost`);
  }
  const patch = readPatch('Spektra XenoPineal').patcher, skin = patch.boxes.find(({ box }) => box.varname === 'Skin').box.saved_attribute_attributes.valueof;
  assert.equal(skin.parameter_enum[skin.parameter_initial[0]], 'Psychedelic');
  for (const name of ['Spektra', 'Spektra Pump']) { const sk = readPatch(name).patcher.boxes.find(({ box }) => box.varname === 'Skin').box.saved_attribute_attributes.valueof; assert.equal(sk.parameter_initial[0], 0, name + ' stays Classic'); assert.equal(sk.parameter_enum.length, 6); }
});

// ---------------------------------------------------------------- Big View (1.6.1): the window as Max opens it
// The strip and the window's two views run the scripts embedded in the built .amxd, wired as the patch wires them
// (tests/lib/pedals-sim.mjs deviceModel). maxPaint() draws only what Max would: nothing unless mgraphics.init() ran
// and coordinates are in pixels (1.6.0's scripts never called init, so the window stayed empty).
const XP = () => readPatch('Spektra XenoPineal');
const PEDAL_LABELS = ['Seed', 'Roll', 'Acid', 'Scale', 'Phase', 'Mutate', 'Fill', 'Chance', 'Arc', 'Trip'];
const LANE_LABELS = ['Kick', 'Bass', 'Acid', 'Lead', 'Hats', 'Stab'];
function shown(view) {
  const ops = view.maxPaint();
  assert.ok(ops, 'Max paints the view (mgraphics initialised, pixel coordinates)');
  return { ops, text: ops.filter((o) => o[0] === 'show_text').map((o) => o[1]) };
}
function fullBoard(m, msg) {
  const top = shown(m.top), lanes = shown(m.lanes);
  PEDAL_LABELS.forEach((l) => assert.ok(top.text.includes(l), `${msg}: the window shows the ${l} pedal`));
  LANE_LABELS.forEach((l) => assert.ok(lanes.text.includes(l), `${msg}: the window shows the ${l} lane`));
  assert.ok(top.ops.length > 500 && lanes.ops.length > 1000, `${msg}: a full drawing (${top.ops.length} + ${lanes.ops.length} calls)`);
  return { top: top.text.join('|'), lanes: lanes.text.join('|') };
}
const kitIndex = (name) => loadDevice(null).ctx.PedalsCore.pack().kits.findIndex((k) => k.name.startsWith(name));

test('Big View: the patch wires the window as the model assumes, and every view script initialises mgraphics', () => {
  const m = deviceModel(liveSet(), XP());
  assert.deepEqual(JSON.parse(JSON.stringify(m.wiring)), { bigTargets: 2, toSync: ['sync'], winViews: 2 });
  for (const v of [m.strip, m.top, m.lanes]) assert.deepEqual(JSON.parse(JSON.stringify({ i: v.gfx.inited, r: v.gfx.props.relative_coords, f: v.gfx.props.autofill })), { i: true, r: 0, f: 0 });
  // every v8ui in every device: the same three lines the Spektra views have always had
  for (const name of ['Spektra', 'Spektra Pump', 'Spektra XenoPineal']) {
    const all = []; const walk = (bx) => bx.forEach(({ box }) => { if (box.maxclass === 'v8ui') all.push(box); if (box.patcher && box.patcher.boxes) walk(box.patcher.boxes); });
    walk(readPatch(name).patcher.boxes);
    assert.ok(all.length > 0);
    all.forEach((b) => assert.match(b.textfile.text, /mgraphics\.init\(\);\s*mgraphics\.relative_coords = 0;\s*mgraphics\.autofill = 0;/, `${name}: ${b.filename} initialises mgraphics`));
  }
});

test('Big View: a fresh device shows the full board and lanes at once, then its own state from the strip', () => {
  const m = deviceModel(liveSet({ trackName: 'Bass' }), XP());
  fullBoard(m, 'before the first sync');                       // the window's default state, no other action
  m.tick();                                                     // the strip writes the Dict; "sync" reaches the window as a bang
  assert.equal(JSON.stringify(m.top.ctx.REMOTE.S), JSON.stringify(m.strip.ctx.core().state()), 'the window shows the strip\'s state');
  assert.equal(JSON.stringify(m.lanes.ctx.REMOTE.S), JSON.stringify(m.strip.ctx.core().state()));
  const b = fullBoard(m, 'after the sync');
  assert.match(b.top, /kit Prog roll/);
  assert.equal(m.lanes.ctx.REMOTE.dev.lane, 'bass');
});

test('Big View follows a Kit change, opened before and after it', () => {
  const k = kitIndex('Full-on');
  assert.ok(k > 0);
  const before = deviceModel(liveSet(), XP()); before.tick(); fullBoard(before, 'opened before');
  before.strip.send('k', 'Kit', k); before.tick();
  const name = before.strip.ctx.PedalsCore.pack().kits[k].name;
  assert.match(fullBoard(before, 'after the change').top, new RegExp('kit ' + name.split(' ')[0]));
  const after = deviceModel(liveSet(), XP()); after.strip.send('k', 'Kit', k); after.tick();
  assert.match(fullBoard(after, 'opened after').top, new RegExp('kit ' + name.split(' ')[0]));
  // an edit in the window goes to the strip and comes back
  before.top.send('act', JSON.stringify(['toggle', 'acid'])); before.pump(); before.tick();
  assert.equal(before.top.ctx.REMOTE.S.pedals.acid.on, before.strip.ctx.core().state().pedals.acid.on);
});

test('Big View after reopening the Set, and with two devices on two tracks (each window shows its own device)', () => {
  const a = deviceModel(liveSet({ trackName: 'Acid' }), XP()); a.strip.send('k', 'Kit', 3); a.tick();
  const saved = a.strip.ctx.getvalueof();
  const re = deviceModel(liveSet({ trackName: 'Acid' }), XP()); re.strip.ctx.setvalueof(saved); re.tick();
  assert.equal(JSON.stringify(re.top.ctx.REMOTE.S), JSON.stringify(a.strip.ctx.core().state()), 'the reopened window shows the saved state');
  fullBoard(re, 'reopened');
  const dicts = new Map();
  const d1 = deviceModel(liveSet({ trackName: 'Kick' }), XP(), { id: '2001', dicts }), d2 = deviceModel(liveSet({ trackName: 'Acid' }), XP(), { id: '2002', dicts });
  d1.strip.send('k', 'Kit', 3); d1.tick(); d2.tick();
  assert.notEqual(d1.dictName, d2.dictName);
  assert.equal(d1.lanes.ctx.REMOTE.dev.lane, 'kick'); assert.equal(d2.lanes.ctx.REMOTE.dev.lane, 'acid');
  assert.equal(d1.top.ctx.REMOTE.S.kit, d1.strip.ctx.core().state().kit);
  assert.equal(d2.top.ctx.REMOTE.S.kit, d2.strip.ctx.core().state().kit);
  assert.notEqual(d1.top.ctx.REMOTE.S.kit, d2.top.ctx.REMOTE.S.kit, 'a Kit change on one device stays in its own window');
  fullBoard(d1, 'device 1'); fullBoard(d2, 'device 2');
});

test('Big View window opens in presentation: only its two views show, helpers and cords hidden, no resize', () => {
  const P = XP().patcher, sub = P.boxes.find(({ box }) => box.varname === 'SpektraXenoPineal').box.patcher;
  assert.equal(sub.openinpresentation, 1);
  const shownBoxes = sub.boxes.map(({ box }) => box).filter((b) => b.presentation);
  assert.deepEqual(shownBoxes.map((b) => b.maxclass), ['v8ui', 'v8ui']);
  shownBoxes.forEach((b) => assert.deepEqual(b.presentation_rect, b.patching_rect));
  sub.boxes.map(({ box }) => box).filter((b) => !b.presentation).forEach((b) => assert.equal(b.hidden, 1, `${b.text || b.maxclass} hidden`));
  sub.lines.forEach(({ patchline }) => assert.equal(patchline.hidden, 1));
  const win = P.boxes.find(({ box }) => box.maxclass === 'message' && /^window flags float/.test(box.text) && /Spektra XenoPineal$/.test(box.text)).box;
  assert.match(win.text, /window flags nogrow/);
});

// ---------------------------------------------------------------- the buttons, through the patch (1.6.2)
// press() sends what Max sends for a Button-mode live.text (a bang), along the patch's own cords; 'high' is a press
// from automation or Push (Max's scheduler thread), where the Live API throws unless something defers it.
const ON_SCHEDULER = 'high';
const banner = (m) => { const ops = m.strip.maxPaint(); return ops.filter((o) => o[0] === 'show_text').map((o) => o[1]).find((t) => /^[✓⚠] /.test(t)) || ''; };

test('load: parameters report their values (outputvalue), so Play stays off, Thru on and the footswitches as set', () => {
  const set = liveSet({ trackName: 'Bass' }), m = deviceModel(set, XP()), st = m.strip.ctx.CORE.st, S = m.strip.ctx.CORE.state();
  assert.equal(st.play, 0, 'Play off after load');
  const gate = [...m.runner.B.values()].find((b) => b.text === 'gate 1 1');
  assert.equal(m.runner.state.get(gate.id).open, 1, 'Thru on: the gate is open');
  const onNames = m.strip.ctx.PedalsEngine.PEDALS.map((P) => P.label + ' On');
  onNames.forEach((n) => { const b = m.runner.byVar(n), v = b.saved_attribute_attributes.valueof.parameter_initial[0], pid = m.strip.ctx.PedalsEngine.PEDALS.find((P) => P.label + ' On' === n).id; assert.equal(S.pedals[pid].on, !!v, `${n} as its initial value`); });
  assert.ok(!m.runner.log.some(([cls, inlet, msg]) => cls === 'live.text' && msg === 'bang'), 'no live.text gets a bang at load');
});

for (const thread of ['main', ON_SCHEDULER]) {
  test(`Write clip button (${thread === 'main' ? 'mouse' : 'automation / Push'}): the selected clip on this track`, () => {
    const set = liveSet({ trackName: 'Bass' }), m = deviceModel(set, XP());
    set.log.length = 0; m.press('Write Clip', thread);
    assert.deepEqual(set.log.filter((l) => l.op === 'call').map((l) => l.fn), ['get_all_notes_extended', 'remove_notes_extended', 'add_new_notes']);
    assert.ok(set.full.notes.notes.length > 11);
    assert.match(m.status(), /^wrote \d+ notes into "Old clip" \(selected clip\)$/);
    assert.match(banner(m), /^✓ wrote \d+ notes into "Old clip"/, 'the banner on the strip says it');
  });
}

test('Write clip: the highlighted empty slot; no selection in the Session; every slot full (new scene); Arrangement view', () => {
  const a = liveSet({ trackName: 'Acid', detail: 'none' }), ma = deviceModel(a, XP());
  ma.press('Write Clip');
  assert.ok(a.slots[1].clip && a.slots[1].clip.notes.notes.length > 0);
  assert.match(ma.status(), /^wrote \d+ notes into new clip "XenoPineal Acid · Prog roll[^"]*" \(slot 2, 16 bars\)$/);
  const b = liveSet({ trackName: 'Acid', detail: 'other', highlight: 'other' }), mb = deviceModel(b, XP());
  mb.press('Write Clip');
  assert.ok(b.slots[1].clip && b.slots[1].clip.notes.notes.length > 0, 'nothing selected on this track: its first empty slot');
  assert.equal(b.other.clipSlots[0].props.has_clip, 0, 'nothing on the other track');
  const c = liveSet({ trackName: 'Acid', detail: 'none', highlight: 'other', slotsFull: true }), mc = deviceModel(c, XP());
  c.log.length = 0; mc.press('Write Clip');
  assert.ok(c.log.some((l) => l.op === 'call' && l.fn === 'create_scene' && l.args[0] === -1), 'Song.create_scene(-1)');
  assert.ok(c.track.clipSlots[3].clip && c.track.clipSlots[3].clip.notes.notes.length > 0);
  assert.match(mc.status(), /\(slot 4, new scene, 16 bars\)$/);
  const d = liveSet({ trackName: 'Acid', detail: 'none', view: 'Arranger', start: 32 }), md = deviceModel(d, XP());
  md.press('Write Clip');
  assert.deepEqual(d.track.arr.map((x) => [x.props.start_time, x.props.length]), [[32, 64]]);
  assert.match(md.status(), /^wrote \d+ notes into new arrangement clip "XenoPineal Acid[^"]*" at bar 9 \(insert marker\), 16 bars$/);
  md.press('Revert'); assert.equal(d.track.arr.length, 0); assert.match(md.status(), /deleted 1 arrangement clip/);
  const e = liveSet({ trackName: 'Acid', detail: 'none', view: 'Arranger', loop: [64, 32] }), me = deviceModel(e, XP());
  me.press('Write Clip');
  assert.deepEqual(e.track.arr.map((x) => [x.props.start_time, x.props.length]), [[64, 32]]);
  assert.match(me.status(), /at bar 17 \(the loop\), 8 bars$/);
});

test('Write arrangement, Transform and Revert buttons, also from automation / Push', () => {
  const set = liveSet({ trackName: 'Acid' }), m = deviceModel(set, XP());
  m.press('Write Arrangement', ON_SCHEDULER);
  assert.equal(set.track.arr.length, 6);
  assert.match(m.status(), /^wrote 6 arrangement clips \(\d+ notes\) from bar 1 at the sections$/);
  m.press('Revert', ON_SCHEDULER); assert.equal(set.track.arr.length, 0);
  const before = JSON.stringify(set.full.notes.notes.map((n) => [n.pitch, n.start_time, n.velocity]));
  set.log.length = 0; m.press('Transform', ON_SCHEDULER);
  assert.ok(set.log.some((l) => l.fn === 'apply_note_modifications'));
  assert.match(m.status(), /^transformed \d+ notes.* in "Old clip"$/);
  m.press('Revert');
  assert.equal(JSON.stringify(set.full.notes.notes.map((n) => [n.pitch, n.start_time, n.velocity])), before);
  const none = liveSet({ detail: 'none' }), mn = deviceModel(none, XP());
  mn.press('Transform'); assert.match(mn.status(), /^⚠ Transform: select a MIDI clip on this track first$/);
});

test('Fill and Mutate buttons work (a Button-mode live.text sends a bang), also from automation', () => {
  const set = liveSet({ trackName: 'Acid' }), m = deviceModel(set, XP());
  m.press('Fill', ON_SCHEDULER); assert.match(m.status(), /^fill at the end of bar 1$/);
  const n0 = m.strip.ctx.CORE.state().pedals.mutate.tree.length;
  m.press('Mutate'); assert.equal(m.strip.ctx.CORE.state().pedals.mutate.tree.length, n0 + 1);
  assert.equal(m.runner.state.get(m.runner.byVar('Mutate On').id).v, 1, 'the Mutate pedal switches on (its Live parameter)');
});

test('errors are shown, not swallowed: the status line, the banner and the Max console', () => {
  const set = liveSet({ trackName: 'Bass', detail: 'none' }), m = deviceModel(set, XP());
  const call = set.LiveAPI.prototype.call;
  set.LiveAPI.prototype.call = function (fn, ...a) { if (fn === 'create_clip') throw new Error('slot is frozen'); return call.call(this, fn, ...a); };
  m.press('Write Clip');
  assert.equal(m.status(), '⚠ Write clip failed: slot is frozen');
  assert.match(banner(m), /^⚠ Write clip failed: slot is frozen/);
  assert.ok(m.strip.posts.some((p) => /^Spektra XenoPineal: Write clip failed: slot is frozen/.test(p)));
  // the same write sent straight to the script on the scheduler (no [deferlow]): the Live API refuses it
  set.LiveAPI.prototype.call = call; set.thread = 'high'; m.strip.send('write', 'clip'); set.thread = 'main';
  assert.match(m.strip.ctx.CORE.host.status().text, /high-priority thread/);
});

test('Play: the note table plays out of [midiout]; Thru passes incoming MIDI only when on', () => {
  const set = liveSet({ trackName: 'Kick', instrument: 'drums' }), m = deviceModel(set, XP());
  m.playSlots(0, 192); assert.equal(m.midi.length, 0, 'Play off: no notes');
  m.param('Play', 1);
  m.playSlots(0, 192 * 2);
  const ons = []; for (let k = 0; k + 2 < m.midi.length; k += 3) if (m.midi[k] === 0x90 && m.midi[k + 2] > 0) ons.push(m.midi[k + 1]);
  assert.ok(ons.length >= 8, `${ons.length} note-ons in 2 bars`); assert.ok(ons.every((p) => p === 36), 'the kick pad');
  const mi = m.runner.byText('midiin'); m.midi.length = 0;
  m.runner.emit(mi.id, 0, [0x90]); assert.deepEqual(m.midi, [0x90], 'Thru on: incoming MIDI passes');
  m.param('Thru', 0); m.midi.length = 0; m.runner.emit(mi.id, 0, [0x90]); assert.deepEqual(m.midi, [], 'Thru off: blocked');
});
