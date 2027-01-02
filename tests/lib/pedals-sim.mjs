// Spektra XenoPineal test harness: the built v8ui script (devices/spektra-xenopineal.js) in a VM with Max's globals, and a
// small mocked Live Set behind LiveAPI that records every call (path, function, arguments) and applies its effect.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const DEVICES = fileURLToPath(new URL('../../devices', import.meta.url));
export const script = (f = 'spektra-xenopineal.js', dir = process.env.SPEKTRA_DIST || DEVICES) => readFileSync(`${dir}/${f}`, 'utf8');

// ---------------------------------------------------------------- mocked Live Set
// v8 LiveAPI semantics, as strict as the Max / Live references allow:
//   - ids come back as strings (LiveAPI.id, and the ids in get() lists); get() always returns an array
//     (numbers, or a name as a one-element list); every object has .type and a canonical_parent
//   - Live API use while set.thread === 'high' throws: "The LiveAPI object cannot be created or used in the
//     high-priority thread" (docs.cycling74.com/apiref/js/liveapi); the device model sets the thread per message
//   - observer callbacks run inside a notification: a set() or call() from there throws ("Changes cannot be
//     triggered by notifications", LOM overview)
// opts.instrument: 'drums' | 'simpler' | 'none'; opts.trackName; opts.cues: [[beats, name]]; opts.detail: 'clip' | 'none' | 'other';
// opts.highlight: 'empty' | 'full' | 'other'; opts.view: 'Session' | 'Arranger'; opts.slotsFull; opts.inRack; opts.loop: [start, length]
export function liveSet(opts = {}) {
  let nextId = 100;
  const objs = new Map(), log = [], observers = [];
  const set = { thread: 'main', inNotification: false };
  const mk = (path, type, parent, props, fns = {}) => { const o = { id: nextId++, path, type, parent, props, fns }; objs.set(o.id, o); return o; };
  const noteStore = () => ({ notes: [], next: 1 });
  function clipObj(path, parent, len, name) {
    const st = noteStore();
    const o = mk(path, 'Clip', parent, { name, length: len, loop_start: 0, loop_end: len, is_midi_clip: 1, start_time: 0 }, {});
    o.notes = st;
    o.fns = {
      get_all_notes_extended: () => JSON.stringify({ notes: st.notes.map((n) => ({ ...n })) }),
      add_new_notes: (d) => { if (!d || !Array.isArray(d.notes)) throw new Error('add_new_notes: expects a dictionary with "notes"'); const ids = []; d.notes.forEach((n) => { const id = st.next++; st.notes.push({ note_id: id, mute: 0, probability: 1, velocity_deviation: 0, release_velocity: 64, velocity: 100, ...n }); ids.push(id); }); return ids; },
      remove_notes_extended: (fp, ps, ft, ts) => { st.notes = st.notes.filter((n) => !(n.pitch >= fp && n.pitch < fp + ps && n.start_time >= ft && n.start_time < ft + ts)); },
      remove_notes_by_id: (...ids) => { const s = new Set(ids.flat().map(Number)); st.notes = st.notes.filter((n) => !s.has(n.note_id)); },
      apply_note_modifications: (d) => { d.notes.forEach((m) => { const n = st.notes.find((x) => x.note_id === m.note_id); if (!n) throw new Error('apply_note_modifications: unknown note ' + m.note_id); Object.assign(n, m); }); },
    };
    return o;
  }
  const song = mk('live_set', 'Song', null, { tempo: 141, is_playing: 0, signature_numerator: 4, loop: opts.loop ? 1 : 0, loop_start: opts.loop ? opts.loop[0] : 0, loop_length: opts.loop ? opts.loop[1] : 16, start_time: opts.start || 0 });
  const app = mk('live_app view', 'Application.View', null, { focused_document_view: opts.view || 'Session' });
  const track = mk('live_set tracks 0', 'Track', song, { name: opts.trackName || 'Bass', has_midi_input: 1 });
  const other = mk('live_set tracks 1', 'Track', song, { name: 'Other', has_midi_input: 1 });
  let holder = track;
  if (opts.inRack) { const rack = mk('live_set tracks 0 devices 0', 'RackDevice', track, { name: 'MIDI Rack', type: 4, class_name: 'MidiEffectGroupDevice', can_have_drum_pads: 0 }); holder = mk('live_set tracks 0 devices 0 chains 0', 'Chain', rack, { name: 'Chain' }); }
  const me = mk(opts.inRack ? 'live_set tracks 0 devices 0 chains 0 devices 0' : 'live_set tracks 0 devices 0', 'Device', holder, { name: 'Spektra XenoPineal', type: 4, class_name: 'MxDeviceMidiEffect', can_have_drum_pads: 0 });
  const devs = [opts.inRack ? objs.get(me.parent.parent.id) : me];
  if (opts.instrument === 'drums') {
    const rack = mk('live_set tracks 0 devices 1', 'RackDevice', track, { name: 'Psy Kit', type: 1, class_name: 'DrumGroupDevice', can_have_drum_pads: 1 });
    const pads = [];
    for (let n = 0; n < 128; n++) {
      const name = { 36: 'Kick 808', 38: 'Snare', 39: 'Clap', 42: 'Closed Hat', 46: 'Open Hat', 47: 'Perc Tom' }[n];
      const pad = mk(`live_set tracks 0 devices 1 drum_pads ${n}`, 'DrumPad', rack, { name: name || '', note: n });
      pad.chains = name ? [mk(`${pad.path} chains 0`, 'DrumChain', pad, { name })] : [];
      pads.push(pad);
    }
    rack.drumPads = pads; devs.push(rack);
  } else if (opts.instrument !== 'none') devs.push(mk('live_set tracks 0 devices 1', 'Device', track, { name: 'Simpler', type: 1, class_name: 'OriginalSimpler', can_have_drum_pads: 0 }));
  track.devices = devs;
  const slotFor = (t, i) => { const s = mk(`${t.path} clip_slots ${i}`, 'ClipSlot', t, { has_clip: 0 }); s.clip = null; return s; };
  const slots = [0, 1, 2].map((i) => slotFor(track, i));
  const full = clipObj('live_set tracks 0 clip_slots 0 clip', slots[0], 16, 'Old clip'); slots[0].clip = full; slots[0].props.has_clip = 1;
  full.fns.add_new_notes({ notes: [0, 1, 2, 3, 4.5, 6, 7.25, 9, 10.5, 12, 14].map((t, i) => ({ pitch: 29 + [0, 12, 3, 7, 0, 10, 12, 0, 5, 7, 0][i], start_time: t, duration: 0.25, velocity: 96 })) });
  if (opts.slotsFull) slots.slice(1).forEach((sl, i) => { sl.clip = clipObj(`${sl.path} clip`, sl, 4, 'Taken ' + i); sl.props.has_clip = 1; });
  track.clipSlots = slots; track.arr = [];
  const otherSlot = slotFor(other, 0); other.clipSlots = [otherSlot]; other.arr = [];
  const otherClip = clipObj('live_set tracks 1 clip_slots 1 clip', otherSlot, 8, 'Other clip');
  song.scenes = 3;
  song.cues = (opts.cues || []).map(([t, n], i) => mk(`live_set cue_points ${i}`, 'CuePoint', song, { time: t, name: n }));
  const view = { detail: opts.detail === 'none' ? null : opts.detail === 'other' ? otherClip : full, highlight: opts.highlight === 'full' ? slots[0] : opts.highlight === 'other' ? otherSlot : slots[1] };
  const idList = (a) => a.flatMap((o) => ['id', String(o.id)]);
  function resolve(path) {
    path = String(path).replace(/"/g, '').trim();
    if (path.startsWith('id ')) return objs.get(+path.slice(3)) || null;
    if (path === 'this_device') return me;
    if (path === 'this_device canonical_parent') return me.parent;
    if (path === 'live_set') return song;
    if (path === 'live_app view') return app;
    if (path === 'live_set view') return mk('live_set view', 'Song.View', song, {});
    if (path === 'live_set view detail_clip') return view.detail;
    if (path === 'live_set view highlighted_clip_slot') return view.highlight;
    return [...objs.values()].find((o) => o.path === path) || null;
  }
  const guard = (what) => { if (set.thread === 'high') throw new Error(`LiveAPI ${what}: the LiveAPI object cannot be created or used in the high-priority thread`); };
  class LiveAPI {
    constructor(cb, path) { guard('new'); this.cb = cb; this._o = path ? resolve(path) : null; this._prop = ''; }
    get id() { return String(this._o ? this._o.id : 0); }
    get type() { return this._o ? this._o.type : ''; }
    get path() { return this._o ? `"${this._o.path}"` : ''; }
    get unquotedpath() { return this._o ? this._o.path : ''; }
    set property(p) { this._prop = p; log.push({ path: this.unquotedpath, op: 'observe', fn: p, args: [] }); if (this.cb && this._o) observers.push({ o: this._o, p, cb: this.cb }); }
    get(p) {
      guard('get'); const o = this._o; if (!o) return [0];
      if (p === 'canonical_parent') return ['id', String(o.parent ? o.parent.id : 0)];
      if (p === 'devices') return idList(o.devices || []);
      if (p === 'drum_pads') return idList(o.drumPads || []);
      if (p === 'chains') return idList(o.chains || []);
      if (p === 'cue_points') return idList(song.cues);
      if (p === 'arrangement_clips') return idList(o.arr || []);
      if (p === 'clip_slots') return idList(o.clipSlots || []);
      if (p === 'clip') return ['id', String(o.clip ? o.clip.id : 0)];
      if (p in o.props) return [o.props[p]];
      throw new Error(`get: ${o.type} has no property ${p}`);
    }
    getstring(p) { return this.get(p).map(String); }
    set(p, v) {
      guard('set'); if (set.inNotification) throw new Error('Changes cannot be triggered by notifications');
      log.push({ path: this.unquotedpath, op: 'set', fn: p, args: [v] }); if (this._o) this._o.props[p] = v;
    }
    call(fn, ...args) {
      guard('call'); if (set.inNotification) throw new Error('Changes cannot be triggered by notifications');
      const o = this._o; log.push({ path: this.unquotedpath, op: 'call', fn, args: JSON.parse(JSON.stringify(args)) });
      if (!o) throw new Error('call on id 0: ' + fn);
      if (fn === 'create_clip') { if (o.props.has_clip) throw new Error('create_clip on a full slot'); o.clip = clipObj(o.path + ' clip', o, args[0], ''); o.props.has_clip = 1; return; }
      if (fn === 'delete_clip' && o.type === 'ClipSlot') { objs.delete(o.clip && o.clip.id); o.clip = null; o.props.has_clip = 0; return; }
      if (fn === 'create_midi_clip') {
        if (!o.props.has_midi_input) throw new Error('create_midi_clip: not a MIDI track');
        const c = clipObj(`${o.path} arrangement_clips ${o.arr.length}`, o, args[1], ''); c.props.start_time = args[0]; c.props.end_time = args[0] + args[1]; o.arr.push(c); return;   // no documented return value
      }
      if (fn === 'delete_clip') { const id = +args[args.length - 1]; o.arr = o.arr.filter((c) => c.id !== id); return; }
      if (fn === 'create_scene') { song.scenes++; [track, other].forEach((t) => t.clipSlots.push(slotFor(t, t.clipSlots.length))); return ['id', '999'];   }
      if (o.fns[fn]) return o.fns[fn](...args);
      throw new Error('unmocked call ' + fn + ' on ' + o.path);
    }
  }
  // Live changes a property: observers are called inside the notification
  function notify(o, p, value) {
    if (value !== undefined) o.props[p] = value;
    observers.filter((x) => x.o === o && x.p === p).forEach((x) => { set.inNotification = true; try { x.cb([p, value]); } finally { set.inNotification = false; } });
  }
  return Object.assign(set, { LiveAPI, log, song, track, other, slots, view, full, objs, app, me, notify, observers });
}

// ---------------------------------------------------------------- the v8ui in a VM
export function loadDevice(set, opts = {}) {
  const outs = [], dicts = opts.dicts || new Map(), posts = [], tasks = [], later = [];
  // mgraphics as Max treats it: init() switches a v8ui to mgraphics drawing (else Max never calls paint());
  // relative_coords / autofill are recorded; every drawing call lands in a list (ops) for the assertions
  const G = { inited: false, props: {}, ops: [] };
  const mg = new Proxy({}, {
    get(t, k) {
      if (k === 'size') return opts.size || [700, 161];
      if (k in G.props) return G.props[k];
      if (k === 'init') return () => { G.inited = true; };
      if (k === 'redraw') return () => {};
      if (k === 'text_measure') return (s) => [String(s).length * 5.5, 10];
      if (k === 'pattern_create_linear' || k === 'pattern_create_radial') return () => ({ add_color_stop_rgba() {} });
      return (...a) => { G.ops.push(k === 'show_text' ? ['show_text', String(a[0])] : [k]); };
    },
    set(t, k, v) { G.props[k] = v; return true; },
  });
  class Dict { constructor(n) { this.n = String(n); if (!dicts.has(this.n)) dicts.set(this.n, new Map()); this.m = dicts.get(this.n); } set(k, v) { this.m.set(k, v); } get(k) { return this.m.get(k); } }
  const ctx = vm.createContext({ Math, Date, JSON, Array, Object, String, Number, Float32Array, Float64Array, Uint8Array, isNaN, isFinite, Set, Map,
    mgraphics: mg, max: { getcolor: () => [0.08, 0.085, 0.095, 1] }, Dict, LiveAPI: set ? set.LiveAPI : undefined,
    post: (s) => posts.push(String(s)), outlet: (i, ...a) => outs.push(a.flat()), messagename: '',
    arrayfromargs: (a) => Array.prototype.slice.call(a),
    Task: class { constructor(fn, obj) { this.fn = fn; tasks.push(this); } repeat() {} cancel() {} schedule() { later.push(this.fn); } } });
  vm.runInContext(opts.src || script(opts.file), ctx, { filename: opts.file || 'spektra-xenopineal.js' });
  const send = (name, ...args) => { ctx.messagename = name; return typeof ctx[name] === 'function' && !['k', 'bar', 'write', 'transform', 'revert', 'act', 'pad', 'scan', 'dictname', 'transport', 'beat', 'sync'].includes(name) ? ctx[name](...args) : ctx.anything(...args); };
  // what Max would show: nothing unless mgraphics is initialised in pixel coordinates; else one paint's drawing calls
  const maxPaint = () => {
    if (!G.inited || G.props.relative_coords !== 0) return null;
    G.ops = []; ctx.paint(); return G.ops.slice();
  };
  // Task.schedule(): Max runs it later, from its low-priority queue (outside any notification, not high priority)
  const runLater = () => { const thread = set ? set.thread : 'main'; if (set) set.thread = 'main'; try { while (later.length) later.shift()(); } finally { if (set) set.thread = thread; } };
  return { ctx, outs, posts, dicts, send, tasks, runLater, gfx: G, maxPaint, paint: () => ctx.paint(), take: () => outs.splice(0, outs.length) };
}
// the coll as Max would hold it after the core's tbl messages
export function table(outs) {
  const t = new Map();
  outs.filter((o) => o[0] === 'tbl').forEach((o) => { if (o[1] === 'store') t.set(o[2], o.slice(3)); else if (o[1] === 'remove') t.delete(o[2]); });
  return t;
}

// ---------------------------------------------------------------- one device as Max runs it, from the built .amxd
// A small interpreter for the objects the patch uses, following its wiring (boxes and patch cords read from the
// .amxd, not assumed). Behaviour of each object as documented in the Max reference:
//   live.text   Button mode: a press sends a bang; Toggle mode: 0/1; "bang" in toggles it; "outputvalue" reports it
//   live.dial / live.menu / live.tab   a number in is output; "outputvalue" reports the value
//   route / sel / t / prepend / gate / deferlow / coll / zl.iter / unpack / makenote / flush / pack / midiformat / midiout
// Threads: a press from automation or Push arrives on the scheduler ('high'); [deferlow] moves what follows to the
// low-priority queue ('main'). The mocked Live API throws on 'high' (see liveSet).
function patchRunner(P, set, hooks) {
  const B = new Map(P.boxes.map(({ box }) => [box.id, box])), out = new Map();
  P.lines.forEach(({ patchline: l }) => { const k = l.source.join(':'); if (!out.has(k)) out.set(k, []); out.get(k).push(l.destination); });
  const words = (b) => String(b.text || '').split(' ').filter(Boolean);
  const val = (b) => { const v = b.saved_attribute_attributes && b.saved_attribute_attributes.valueof; return v && v.parameter_initial ? v.parameter_initial[0] : 0; };
  const state = new Map(), low = [], midi = [], offs = [], comments = new Map(), coll = new Map(), log = [];
  const st = (id, init) => { if (!state.has(id)) state.set(id, init()); return state.get(id); };
  const num = (x) => (typeof x === 'number' ? x : (/^-?\d+(\.\d+)?$/.test(String(x)) ? +x : x));
  function emit(id, outlet, msg) { (out.get(`${id}:${outlet}`) || []).forEach(([d, i]) => deliver(d, i, msg)); }
  function deliver(id, inlet, msg) {
    const b = B.get(id); if (!b) return; const w = words(b), cls = b.maxclass === 'newobj' ? w[0] : b.maxclass;
    log.push([cls, inlet, msg.join(' ')]);
    if (cls === 'message') { if (inlet === 0) emit(id, 0, String(b.text).split(' ').map(num)); return; }
    if (cls === 'live.text' || cls === 'live.dial' || cls === 'live.menu' || cls === 'live.tab' || cls === 'live.toggle') {
      const v = st(id, () => ({ v: val(b) }));
      if (msg[0] === 'outputvalue') return emit(id, 0, [v.v]);
      if (cls === 'live.text' && b.mode === 0) return emit(id, 0, ['bang']);           // a press (hooks.press) or anything: a bang
      if (msg[0] === 'bang') { if (cls === 'live.text') v.v = v.v ? 0 : 1; return emit(id, 0, [v.v]); }
      if (typeof msg[0] === 'number') { v.v = msg[0]; return emit(id, 0, [v.v]); }
      return;
    }
    if (cls === 'live.comment' || cls === 'comment') { if (msg[0] === 'set') comments.set(id, msg.slice(1).join(' ')); return; }
    if (cls === 'v8ui') return hooks.view(id, msg);
    if (cls === 'route') { const k = w.slice(1).findIndex((x) => String(x) === String(msg[0])); if (k >= 0) emit(id, k, msg.length > 1 ? msg.slice(1) : ['bang']); else emit(id, w.length - 1, msg); return; }
    if (cls === 'sel' || cls === 'select') { const k = w.slice(1).findIndex((x) => msg.length === 1 && typeof msg[0] === 'number' && +x === msg[0]); if (k >= 0) emit(id, k, ['bang']); else emit(id, w.length - 1, msg); return; }
    if (cls === 't' || cls === 'trigger') { for (let k = w.length - 2; k >= 0; k--) emit(id, k, w[k + 1] === 'b' ? ['bang'] : msg); return; }
    if (cls === 'prepend') return emit(id, 0, w.slice(1).map(num).concat(msg));
    if (cls === '%') return emit(id, 0, [((msg[0] % +w[1]) + +w[1]) % +w[1]]);
    if (cls === '/') return emit(id, 0, [Math.trunc(msg[0] / +w[1])]);
    if (cls === 'change') { const c = st(id, () => ({ v: undefined })); if (c.v !== msg[0]) { c.v = msg[0]; emit(id, 0, [msg[0]]); } return; }
    if (cls === 'deferlow' || cls === 'defer') { low.push(() => emit(id, 0, msg)); return; }
    if (cls === 'gate') { const g = st(id, () => ({ open: 0 })); if (inlet === 0) g.open = +msg[0]; else if (g.open) emit(id, g.open - 1, msg); return; }
    if (cls === 's' || cls === 'send') return hooks.send && hooks.send(w[1], msg);
    if (cls === 'coll') {
      if (msg[0] === 'store') coll.set(+msg[1], msg.slice(2)); else if (msg[0] === 'remove') coll.delete(+msg[1]);
      else if (typeof msg[0] === 'number' && coll.has(msg[0])) emit(id, 0, coll.get(msg[0]));
      return;
    }
    if (cls === 'zl.iter') { const n = +w[1] || 1; for (let k = 0; k < msg.length; k += n) emit(id, 0, msg.slice(k, k + n)); return; }
    if (cls === 'unpack') { for (let k = w.length - 2; k >= 0; k--) if (k < msg.length) emit(id, k, [msg[k]]); return; }
    if (cls === 'makenote') { const m = st(id, () => ({ v: +w[1] || 0, d: +w[2] || 0 })); if (inlet === 1) m.v = msg[0]; else if (inlet === 2) m.d = msg[0]; else { emit(id, 1, [m.v]); emit(id, 0, [msg[0]]); offs.push({ p: msg[0], ms: m.d }); } return; }
    if (cls === 'flush') { const f = st(id, () => ({ v: 0, held: new Set() })); if (inlet === 1) { f.v = msg[0]; return; } if (msg[0] === 'bang') { [...f.held].forEach((p) => { emit(id, 1, [0]); emit(id, 0, [p]); }); f.held.clear(); return; } if (f.v) f.held.add(msg[0]); else f.held.delete(msg[0]); emit(id, 1, [f.v]); emit(id, 0, [msg[0]]); return; }
    if (cls === 'pack') { const pk = st(id, () => w.slice(1).map(num)); if (inlet > 0) { pk[inlet] = msg[0]; return; } pk[0] = msg[0]; emit(id, 0, pk.slice()); return; }
    if (cls === 'midiformat') { if (inlet === 0 && msg.length >= 2) [0x90, msg[0], msg[1]].forEach((x) => emit(id, 0, [x])); return; }
    if (cls === 'midiout') { midi.push(msg[0]); return; }
  }
  const byVar = (name) => [...B.values()].find((b) => b.varname === name);
  const byText = (t) => [...B.values()].find((b) => b.text === t);
  const flushLow = () => { const th = set.thread; set.thread = 'main'; try { for (let g = 0; low.length && g < 1000; g++) low.shift()(); } finally { set.thread = th; } };
  // a press on a Button-mode live.text (the mouse: 'main'; automation or Push: 'high')
  function press(varname, thread = 'main') { const b = byVar(varname); set.thread = thread; try { emit(b.id, 0, ['bang']); } finally { set.thread = 'main'; } flushLow(); }
  // a parameter change (Toggle mode live.text, dial, menu, tab) from the mouse, automation or Push
  function param(varname, v, thread = 'main') { const b = byVar(varname); set.thread = thread; try { deliver(b.id, 0, [v]); } finally { set.thread = 'main'; } flushLow(); }
  return { B, emit, deliver, press, param, flushLow, byVar, byText, midi, offs, comments, coll, log, state };
}

// The strip view and the Big View window's two views, each with the script embedded in its box; the strip's
// patcher runs through patchRunner. `---` becomes `id_` (Live does that once per device), so two devices keep two Dicts.
export function deviceModel(set, patch, opts = {}) {
  const P = patch.patcher, id = opts.id || '1001';
  const sub = P.boxes.find(({ box }) => box.varname === 'SpektraXenoPineal').box.patcher;
  const v8 = (boxes) => boxes.filter(({ box }) => box.maxclass === 'v8ui').map(({ box }) => box);
  const stripBox = P.boxes.find(({ box }) => box.varname === 'PedalsView').box, [winTop, winLanes] = v8(sub.boxes);
  const byId = (boxes, i) => boxes.find(({ box }) => box.id === i).box, lines = (pp) => pp.lines.map(({ patchline: l }) => l);
  const text = (b) => String(b.text || '');
  const lb = sub.boxes.find(({ box }) => text(box) === 'loadbang').box;
  const bigview = lines(sub).filter((l) => l.source[0] === lb.id).map((l) => byId(sub.boxes, l.destination[0])).find((b) => b.maxclass === 'message' && text(b) === 'bigview 1');
  const bigTargets = bigview ? lines(sub).filter((l) => l.source[0] === bigview.id).map((l) => l.destination[0]) : [];
  const rt = P.boxes.find(({ box }) => /^route tbl/.test(text(box))).box, sels = text(rt).split(' ').slice(1);
  const toSync = lines(P).filter((l) => l.source[0] === rt.id && text(byId(P.boxes, l.destination[0])) === 's ---pedals_sync').map((l) => sels[l.source[1]]);
  const recv = (name) => sub.boxes.filter(({ box }) => text(box) === `r ${name}`).length > 0;
  const dicts = opts.dicts || new Map(), size = (b) => [b.patching_rect[2], b.patching_rect[3]];
  const strip = loadDevice(set, { src: stripBox.textfile.text, dicts, size: size(stripBox) });
  const win = [winTop, winLanes].map((b) => ({ box: b, v: loadDevice(set, { src: b.textfile.text, dicts, size: size(b), file: b.filename }) }));
  const toWindow = (msg) => win.forEach((w) => (msg.length === 1 && msg[0] === 'bang' ? w.v.send('bang') : w.v.send(...msg)));
  const R = patchRunner(P, set, {
    view: (boxId, msg) => { if (boxId === stripBox.id) { strip.send(...msg); pump(); } },
    send: (name, msg) => { if (name === '---pedals_sync' || name === '---pedals_cfg' || name === '---pedals_beat') toWindow(msg); },
  });
  let pumping = false;
  function pump() {   // deliver what the views sent: the strip's outlet into its [route], the window's "act" to the strip
    if (pumping) return; pumping = true;
    try {
      for (let guard = 0; guard < 50; guard++) {
        let moved = false;
        for (const w of win) for (const o of w.v.take()) { moved = true; if (o[0] === 'act' && recv('---pedals_sync')) strip.send('act', ...o.slice(1)); }
        for (const o of strip.take()) { moved = true; R.emit(stripBox.id, 0, o); }
        if (!moved) break;
      }
    } finally { pumping = false; }
  }
  const dictMsg = P.boxes.find(({ box }) => box.maxclass === 'message' && /^dictname /.test(text(box))).box;
  const dictName = text(dictMsg).split(' ')[1].replace(/^---/, id + '_');
  // device load, in Max's order: the window's loadbang; then live.thisdevice through the patch's own init trigger
  win.filter((w) => bigTargets.includes(w.box.id)).forEach((w) => w.v.send('bigview', 1)); pump();
  const td = P.boxes.find(({ box }) => text(box) === 'live.thisdevice').box;
  const realDictname = R.B.get(dictMsg.id).text; R.B.get(dictMsg.id).text = 'dictname ' + dictName;   // `---` as Live resolves it
  set.thread = 'main'; R.emit(td.id, 0, ['bang']); R.flushLow(); pump(); strip.runLater(); pump();
  R.B.get(dictMsg.id).text = realDictname;
  let clock = Date.now();
  const tick = (ms = 250) => { clock += ms; const real = Date.now; strip.ctx.Date.now = () => clock; try { strip.tasks.forEach((t) => t.fn()); } finally { strip.ctx.Date.now = real; } pump(); };
  const press = (name, thread) => { R.press(name, thread); pump(); strip.runLater(); pump(); };
  const param = (name, v, thread) => { R.param(name, v, thread); pump(); strip.runLater(); pump(); };
  // the transport: Max plays slot i of the ring (coll index) at its time; "bar n" goes to the strip at each bar start
  function playSlots(from, to) {
    const mtr = R.byText('% 384'), tI = R.byText('t i i');
    for (let i = from; i < to; i++) { set.thread = 'high'; try { R.emit(tI.id, 1, [i]); R.emit(tI.id, 0, [i]); } finally { set.thread = 'main'; } R.flushLow(); pump(); }
    return mtr;
  }
  const status = () => { const c = [...R.comments.entries()]; return c.length ? c[c.length - 1][1] : ''; };
  return { strip, top: win[0].v, lanes: win[1].v, dictName, dicts, tick, pump, press, param, playSlots, runner: R, midi: R.midi, comments: R.comments, status,
    wiring: { bigTargets: bigTargets.length, toSync, winViews: win.length } };
}
