// Spektra XenoPineal test harness: the built v8ui script (devices/spektra-xenopineal.js) in a VM with Max's globals, and a
// small mocked Live Set behind LiveAPI that records every call (path, function, arguments) and applies its effect.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const DEVICES = fileURLToPath(new URL('../../devices', import.meta.url));
export const script = (f = 'spektra-xenopineal.js', dir = process.env.SPEKTRA_DIST || DEVICES) => readFileSync(`${dir}/${f}`, 'utf8');

// ---------------------------------------------------------------- mocked Live Set
// opts.instrument: 'drums' | 'simpler' | 'none'; opts.trackName; opts.cues: [[beats, name]]; opts.detail: 'clip' | 'none'; opts.highlight: 'empty' | 'full' | 'other'
export function liveSet(opts = {}) {
  let nextId = 100;
  const objs = new Map(), log = [];
  const mk = (path, props, fns = {}) => { const o = { id: nextId++, path, props, fns }; objs.set(o.id, o); return o; };
  const noteStore = () => ({ notes: [], next: 1 });
  function clipObj(path, len, name) {
    const st = noteStore();
    const o = mk(path, { name, length: len, loop_start: 0, loop_end: len, is_midi_clip: 1, start_time: 0 }, {});
    o.notes = st;
    o.fns = {
      get_all_notes_extended: () => JSON.stringify({ notes: st.notes.map((n) => ({ ...n })) }),
      add_new_notes: (d) => { const ids = []; d.notes.forEach((n) => { const id = st.next++; st.notes.push({ note_id: id, mute: 0, probability: 1, velocity_deviation: 0, release_velocity: 64, velocity: 100, ...n }); ids.push(id); }); return ids; },
      remove_notes_extended: (fp, ps, ft, ts) => { st.notes = st.notes.filter((n) => !(n.pitch >= fp && n.pitch < fp + ps && n.start_time >= ft && n.start_time < ft + ts)); },
      remove_notes_by_id: (...ids) => { const s = new Set(ids.flat().map(Number)); st.notes = st.notes.filter((n) => !s.has(n.note_id)); },
      apply_note_modifications: (d) => { d.notes.forEach((m) => { const n = st.notes.find((x) => x.note_id === m.note_id); if (!n) throw new Error('apply_note_modifications: unknown note ' + m.note_id); Object.assign(n, m); }); },
    };
    return o;
  }
  const track = mk('live_set tracks 0', { name: opts.trackName || 'Bass', has_midi_input: 1 });
  const me = mk('live_set tracks 0 devices 0', { name: 'Spektra XenoPineal', type: 4, class_name: 'MxDeviceMidiEffect', can_have_drum_pads: 0 });
  const devs = [me];
  if (opts.instrument === 'drums') {
    const rack = mk('live_set tracks 0 devices 1', { name: 'Psy Kit', type: 1, class_name: 'DrumGroupDevice', can_have_drum_pads: 1 });
    const pads = [];
    for (let n = 0; n < 128; n++) {
      const name = { 36: 'Kick 808', 38: 'Snare', 39: 'Clap', 42: 'Closed Hat', 46: 'Open Hat', 47: 'Perc Tom' }[n];
      const pad = mk(`live_set tracks 0 devices 1 drum_pads ${n}`, { name: name || '', note: n });
      pad.chains = name ? [mk(`${pad.path} chains 0`, { name })] : [];
      pads.push(pad);
    }
    rack.drumPads = pads; devs.push(rack);
  } else if (opts.instrument !== 'none') devs.push(mk('live_set tracks 0 devices 1', { name: 'Simpler', type: 1, class_name: 'OriginalSimpler', can_have_drum_pads: 0 }));
  track.devices = devs;
  const slots = [0, 1, 2].map((i) => { const s = mk(`live_set tracks 0 clip_slots ${i}`, { has_clip: 0 }); s.clip = null; return s; });
  const full = clipObj('live_set tracks 0 clip_slots 0 clip', 16, 'Old clip'); slots[0].clip = full; slots[0].props.has_clip = 1;
  full.fns.add_new_notes({ notes: [0, 1, 2, 3, 4.5, 6, 7.25, 9, 10.5, 12, 14].map((t, i) => ({ pitch: 29 + [0, 12, 3, 7, 0, 10, 12, 0, 5, 7, 0][i], start_time: t, duration: 0.25, velocity: 96 })) });
  track.clipSlots = slots; track.arr = [];
  const otherSlot = mk('live_set tracks 1 clip_slots 0', { has_clip: 0 });
  const song = mk('live_set', { tempo: 141, is_playing: 0, signature_numerator: 4 });
  song.cues = (opts.cues || []).map(([t, n], i) => mk(`live_set cue_points ${i}`, { time: t, name: n }));
  const view = { detail: opts.detail === 'none' ? null : full, highlight: opts.highlight === 'full' ? slots[0] : opts.highlight === 'other' ? otherSlot : slots[1] };
  const idList = (a) => a.flatMap((o) => ['id', o.id]);
  function resolve(path) {
    path = String(path).replace(/"/g, '').trim();
    if (path.startsWith('id ')) return objs.get(+path.slice(3)) || null;
    if (path === 'this_device') return me;
    if (path === 'this_device canonical_parent') return track;
    if (path === 'live_set') return song;
    if (path === 'live_set view') return mk('live_set view', {});
    if (path === 'live_set view detail_clip') return view.detail;
    if (path === 'live_set view highlighted_clip_slot') return view.highlight;
    const m = /^live_set tracks 0 clip_slots (\d+)( clip)?$/.exec(path);
    if (m) { const s = slots[+m[1]]; return m[2] ? s.clip : s; }
    return [...objs.values()].find((o) => o.path === path) || null;
  }
  class LiveAPI {
    constructor(cb, path) { this.cb = cb; this._o = path ? resolve(path) : null; this._prop = ''; }
    get id() { return this._o ? this._o.id : 0; }
    get path() { return this._o ? `"${this._o.path}"` : ''; }
    get unquotedpath() { return this._o ? this._o.path : ''; }
    set property(p) { this._prop = p; log.push({ path: this.unquotedpath, op: 'observe', fn: p, args: [] }); }
    get(p) {
      const o = this._o; if (!o) return [0];
      if (p === 'devices') return idList(o.devices || []);
      if (p === 'drum_pads') return idList(o.drumPads || []);
      if (p === 'chains') return idList(o.chains || []);
      if (p === 'cue_points') return idList(song.cues);
      if (p === 'arrangement_clips') return idList(o.arr || []);
      if (p in o.props) return [o.props[p]];
      return [0];
    }
    set(p, v) { log.push({ path: this.unquotedpath, op: 'set', fn: p, args: [v] }); if (this._o) this._o.props[p] = v; }
    call(fn, ...args) {
      const o = this._o; log.push({ path: this.unquotedpath, op: 'call', fn, args: JSON.parse(JSON.stringify(args)) });
      if (!o) throw new Error('call on id 0: ' + fn);
      if (fn === 'create_clip') { if (o.props.has_clip) throw new Error('create_clip on a full slot'); o.clip = clipObj(o.path + ' clip', args[0], ''); o.props.has_clip = 1; return; }
      if (fn === 'delete_clip' && o.clip !== undefined) { objs.delete(o.clip && o.clip.id); o.clip = null; o.props.has_clip = 0; return; }
      if (fn === 'create_midi_clip') { const c = clipObj(`${o.path} arrangement_clips ${o.arr.length}`, args[1], ''); c.props.start_time = args[0]; c.props.end_time = args[0] + args[1]; o.arr.push(c); return; }
      if (fn === 'delete_clip') { const id = +args[args.length - 1]; o.arr = o.arr.filter((c) => c.id !== id); return; }
      if (o.fns[fn]) return o.fns[fn](...args);
      throw new Error('unmocked call ' + fn + ' on ' + o.path);
    }
  }
  return { LiveAPI, log, song, track, slots, view, full, objs };
}

// ---------------------------------------------------------------- the v8ui in a VM
export function loadDevice(set, opts = {}) {
  const outs = [], dicts = new Map(), posts = [], tasks = [];
  const mg = new Proxy({}, { get(t, k) {
    if (k === 'size') return opts.size || [700, 161];
    if (k === 'redraw') return () => {};
    if (k === 'text_measure') return (s) => [String(s).length * 5.5, 10];
    if (k === 'pattern_create_linear' || k === 'pattern_create_radial') return () => ({ add_color_stop_rgba() {} });
    return () => {};
  } });
  class Dict { constructor(n) { this.n = String(n); if (!dicts.has(this.n)) dicts.set(this.n, new Map()); this.m = dicts.get(this.n); } set(k, v) { this.m.set(k, v); } get(k) { return this.m.get(k); } }
  const ctx = vm.createContext({ Math, Date, JSON, Array, Object, String, Number, Float32Array, Float64Array, Uint8Array, isNaN, isFinite, Set, Map,
    mgraphics: mg, max: { getcolor: () => [0.08, 0.085, 0.095, 1] }, Dict, LiveAPI: set ? set.LiveAPI : undefined,
    post: (s) => posts.push(String(s)), outlet: (i, ...a) => outs.push(a.flat()), messagename: '',
    arrayfromargs: (a) => Array.prototype.slice.call(a),
    Task: class { constructor(fn, obj) { this.fn = fn; tasks.push(this); } repeat() {} cancel() {} } });
  vm.runInContext(script(opts.file), ctx, { filename: opts.file || 'spektra-xenopineal.js' });
  const send = (name, ...args) => { ctx.messagename = name; return typeof ctx[name] === 'function' && !['k', 'bar', 'write', 'transform', 'revert', 'act', 'pad', 'scan', 'dictname', 'transport', 'beat', 'sync'].includes(name) ? ctx[name](...args) : ctx.anything(...args); };
  return { ctx, outs, posts, dicts, send, paint: () => ctx.paint(), take: () => outs.splice(0, outs.length) };
}
// the coll as Max would hold it after the core's tbl messages
export function table(outs) {
  const t = new Map();
  outs.filter((o) => o[0] === 'tbl').forEach((o) => { if (o[1] === 'store') t.set(o[2], o.slice(3)); else if (o[1] === 'remove') t.delete(o[2]); });
  return t;
}
