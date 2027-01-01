// Builds the Spektra Max for Live audio effects.
//   build/Spektra.maxpat        Spektra 1.0 (analyzer + Groups), JS + gen code embedded
//   build/Spektra Pump.maxpat   Spektra Pump (beat-synced band ducker)
//   devices/Spektra.amxd, devices/Spektra Pump.amxd   ready-to-load devices (ampf/meta/ptch container)
//   devices/*.js                          fallback copies of the embedded v8ui scripts
// usage: node tools/build-device.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
// Embedded scripts: the shared group code is concatenated in front of each UI script.
export const VERSION = '1.5.0';
const CORE = `var SPEKTRA_VERSION = "${VERSION}";\n` + read('src/shared/group-core.js') + '\n' + read('src/shared/group-store.js') + '\n';
const GLUE = read('src/shared/group-glue.js') + '\n';
const GATE = read('src/shared/render-gate.js') + '\n' + read('src/shared/skin-theme.js') + '\n';
// alien branch: AlienKit (script marks, skin helpers) in every bundle, the five analyzer skins in spektra.js
const KIT = read('src/alien/kit.js') + '\n';
export const ALIEN_SKINS = ['radar', 'terrain', 'crt', 'glyphs', 'bloom'];
const SKINS = ALIEN_SKINS.map((s) => read(`src/alien/skins/${s}.js`)).join('\n') + '\n';
export const SCRIPTS = {
  'spektra.js': CORE + GATE + KIT + SKINS + read('src/spektra/spektra.js'),
  'spektra-groups.js': CORE + GATE + KIT + GLUE + read('src/spektra/group-ui.js') + '\n' + read('src/spektra/issue-board.js') + '\n' + read('src/spektra/issue-view.js'),
  'spektra-pump.js': CORE + GATE + KIT + GLUE + read('src/pump/pump-ui.js'),
};
export const SKIN_MENU = ['Classic', 'Dome', 'Terrain', 'Signal', 'Glyph', 'Bloom'];   // order = SpektraSkins.ids
const GEN = read('src/spektra/counter.genexpr');
const PUMP_GEN = read('src/pump/pump.genexpr');
// size of each member's published summary (must match SpektraStore.FRAMES)
const FRAMES = (() => { const c = vm.createContext({ Math, Float64Array, Float32Array }); vm.runInContext(CORE.replace(/^var (SpektraGroup|SpektraStore) =/gm, 'globalThis.$1 ='), c); return c.SpektraStore.FRAMES; })();

const APPVERSION = { major: 9, minor: 1, revision: 4, architecture: 'x64', modernui: 1 };
const AUDIO_EFFECT = 'aaaa';

// ------------------------------------------------------------------ patch model
class Patch {
  constructor(prefix) { this.prefix = prefix; this.n = 0; this.boxes = []; this.lines = []; }
  add(props) {
    const id = `${this.prefix}obj-${++this.n}`;
    this.boxes.push({ box: { id, ...props } });
    return id;
  }
  obj(text, rect, nin, nout, outlettype = [], extra = {}) {
    return this.add({ maxclass: 'newobj', text, numinlets: nin, numoutlets: nout,
      ...(nout ? { outlettype } : {}), patching_rect: rect, ...extra });
  }
  msg(text, rect) {
    return this.add({ maxclass: 'message', text, numinlets: 2, numoutlets: 1, outlettype: [''], patching_rect: rect });
  }
  comment(text, rect) { return this.add({ maxclass: 'comment', text, numinlets: 1, numoutlets: 0, patching_rect: rect }); }
  wire(src, outlet, dst, inlet) { this.lines.push({ patchline: { source: [src, outlet], destination: [dst, inlet] } }); }
}

const S = (n) => Array(n).fill('signal');
const B = (n) => Array(n).fill('bang');

function liveParam(p, maxclass, nin, nout, outlettype, o) {
  const valueof = {
    parameter_longname: o.long,
    parameter_shortname: o.short,
    parameter_type: o.type,                     // 0 float, 1 int, 2 enum
    parameter_modmode: 0,
    parameter_invisible: o.invisible ?? 1,      // 1 = Stored Only, 2 = Hidden
  };
  if (o.enumv) { valueof.parameter_enum = o.enumv; valueof.parameter_mmax = o.enumv.length - 1; }
  if (o.min !== undefined) { valueof.parameter_mmin = o.min; valueof.parameter_mmax = o.max; }
  if (o.initial !== undefined) { valueof.parameter_initial_enable = 1; valueof.parameter_initial = [o.initial]; }
  if (o.unitstyle !== undefined) valueof.parameter_unitstyle = o.unitstyle;
  if (o.units) valueof.parameter_units = o.units;
  if (o.buttonMode) valueof.parameter_button_mode = o.buttonMode;
  return p.add({
    maxclass, numinlets: nin, numoutlets: nout, outlettype, parameter_enable: 1,
    patching_rect: o.rect, presentation: 1, presentation_rect: o.prect,
    annotation: o.annotation, annotation_name: o.long, varname: o.long,
    saved_attribute_attributes: { valueof }, ...(o.extra || {}),
  });
}


// ------------------------------------------------------------------ shared builders
function genPatcher(code, nin, nout) {
  const boxes = [{ box: { id: 'obj-1', maxclass: 'codebox', code, fontface: 0, fontname: '<Monospaced>', fontsize: 12.0,
    numinlets: nin, numoutlets: nout, outlettype: Array(nout).fill(''), patching_rect: [20, 60, 560, 420] } }];
  const lines = [];
  for (let i = 0; i < nin; i++) {
    boxes.push({ box: { id: `obj-in${i + 1}`, maxclass: 'newobj', text: `in ${i + 1}`, numinlets: 0, numoutlets: 1, outlettype: [''], patching_rect: [20 + i * 80, 20, 30, 22] } });
    lines.push({ patchline: { source: [`obj-in${i + 1}`, 0], destination: ['obj-1', i] } });
  }
  for (let i = 0; i < nout; i++) {
    boxes.push({ box: { id: `obj-out${i + 1}`, maxclass: 'newobj', text: `out ${i + 1}`, numinlets: 1, numoutlets: 0, patching_rect: [20 + i * 80, 500, 35, 22] } });
    lines.push({ patchline: { source: ['obj-1', i], destination: [`obj-out${i + 1}`, 0] } });
  }
  return { fileversion: 1, appversion: APPVERSION, classnamespace: 'dsp.gen', rect: [100, 100, 620, 560], boxes, lines };
}

// v8ui with embedded source; o.param = { long, short } makes it a Stored-Only blob parameter
function v8ui(p, file, rect, prect, annotation, o = {}) {
  const box = {
    maxclass: 'v8ui', numinlets: 1, numoutlets: 1, outlettype: [''], border: 0,
    filename: file, embed: 1, textfile: { text: SCRIPTS[file], filename: file, flags: 0, embed: 1, autowatch: 0 },
    patching_rect: rect, ...(prect ? { presentation: 1, presentation_rect: prect } : {}),
    annotation, annotation_name: o.param ? o.param.long : 'Display', ...(o.varname ? { varname: o.varname } : {}), ...(o.hidden ? { hidden: 1 } : {}),
    parameter_enable: o.param ? 1 : 0,
  };
  if (o.param) box.saved_attribute_attributes = { valueof: { parameter_longname: o.param.long, parameter_shortname: o.param.short,
    parameter_type: 3, parameter_modmode: 0, parameter_invisible: 1 } };
  return p.add(box);
}

function floatingWindow(title, w, h, file, annotation, recv, o = {}) {
  const p = new Patch(`${o.prefix}-`);
  p.add({ maxclass: 'inlet', numinlets: 0, numoutlets: 1, outlettype: [''], patching_rect: [w + 20, 10, 30, 30], comment: 'pcontrol' });
  const v = v8ui(p, file, [0, 0, w, h], null, annotation, o);
  // the window's view knows it is a window from load: it stays quiet until the window is opened
  const lb = p.obj('loadbang', [w + 160, 10, 60, 22], 1, 1, ['bang']), mb = p.msg('bigview 1', [w + 160, 40, 65, 22]);
  p.wire(lb, 0, mb, 0); p.wire(mb, 0, v, 0);
  for (const r of recv) { const id = p.obj(`r ${r}`, [w + 20, 60 + recv.indexOf(r) * 30, 120, 22], 1, 1, ['']); p.wire(id, 0, v, 0); }
  if (o.send) { const sid = p.obj(`s ${o.send}`, [w + 20, 200, 120, 22], 1, 0); p.wire(v, 0, sid, 0); }
  const rwin = p.obj(`r ${o.win}`, [w + 20, 240, 120, 22], 1, 1, ['']);
  const tp = p.obj('thispatcher', [w + 20, 270, 80, 22], 1, 2, ['', ''], { save: ['#N', 'thispatcher', ';', '#Q', 'end', ';'] });
  p.wire(rwin, 0, tp, 0);
  return { fileversion: 1, appversion: APPVERSION, classnamespace: 'box', rect: [120, 120, w, h], bglocked: 0, openinpresentation: 0,
    default_fontsize: 10.0, default_fontname: 'Arial Bold', gridsize: [8, 8], toolbarvisible: 0, enablehscroll: 0, enablevscroll: 0,
    boxanimatetime: 500, title, boxes: p.boxes, lines: p.lines };
}

// a button that opens a floating subpatcher window
function windowButton(p, btn, sub, x, y, title, winRecv, varname) {
  const t = p.obj('t b b', [x, y, 40, 22], 1, 2, B(2));
  const mOpen = p.msg('open', [x + 40, y + 30, 40, 22]);
  const pc = p.obj('pcontrol', [x + 40, y + 60, 60, 22], 1, 1, ['']);
  const sp = p.obj(`p ${varname}`, [x + 40, y + 90, 110, 22], 1, 0, [], { patcher: sub, varname });
  const mWin = p.msg(`window flags float, window exec, title ${title}`, [x - 200, y + 30, 230, 22]);
  const sWin = p.obj(`s ${winRecv}`, [x - 200, y + 60, 120, 22], 1, 0);
  p.wire(btn, 0, t, 0); p.wire(t, 1, mOpen, 0); p.wire(mOpen, 0, pc, 0); p.wire(pc, 0, sp, 0);
  p.wire(t, 0, mWin, 0); p.wire(mWin, 0, sWin, 0);
}

const label = (p, text, prect, rect) => p.add({ maxclass: 'live.comment', text, numinlets: 1, numoutlets: 0,
  patching_rect: rect, presentation: 1, presentation_rect: prect, textjustification: 0 });

function deviceTop(p, width, description) {
  const parameters = { inherited_shortname: 1 };
  const collect = (boxes, path) => boxes.forEach(({ box }) => {
    const v = box.saved_attribute_attributes?.valueof;
    if (box.parameter_enable && v) parameters[path + box.id] = [v.parameter_longname, v.parameter_shortname, 0];
    if (box.patcher && box.patcher.classnamespace === 'box') collect(box.patcher.boxes, `${path}${box.id}::`);
  });
  collect(p.boxes, '');
  return {
    fileversion: 1, appversion: APPVERSION, classnamespace: 'box', rect: [80, 80, 1300, 760],
    openrect: [0, 0, 0, 169], openrectmode: 0, openinpresentation: 1, devicewidth: width,
    default_fontsize: 10.0, default_fontname: 'Arial Bold', gridsize: [8, 8], boxanimatetime: 500, description,
    boxes: p.boxes, lines: p.lines, parameters,
    latency: 0, is_mpe: 0, external_mpe_tuning_enabled: 0, minimum_live_version: '', minimum_max_version: '', platform_compatibility: 0,
    project: { version: 1, creationdate: 3590052786, modificationdate: 3590052786, viewrect: [25, 106, 300, 500],
      autoorganize: 1, hideprojectwindow: 1, showdependencies: 1, autolocalize: 0, contents: { patchers: {}, data: {} },
      layout: {}, searchpath: {}, detailsvisible: 0, amxdtype: Buffer.from(AUDIO_EFFECT).readUInt32BE(0), readonly: 0,
      devpathtype: 0, devpath: '.', sortmode: 0, viewmode: 0, includepackages: 0 },
    autosave: 0, saved_attribute_attributes: { default_plcolor: { expression: '' } },
  };
}

const L3 = ['', '', 'float'];
const GROUP_ENUM = ['\u2013', 'A', 'B', 'C', 'D'];

// The Groups registry (Dict "spektra_groups") is shared by every Spektra and Pump in the Set. A JS
// Dict is freed when Max's JS garbage collector runs, and an unreferenced named dictionary goes
// with it, so each device also holds the name with a [dict] object while it is loaded.
function registryDict(p, rect) {
  p.obj('dict spektra_groups', [rect[0], rect[1], 130, 22], 2, 5, ['dictionary', '', '', '', '']);
  p.comment('keeps the shared Groups registry alive', [rect[0], rect[1] + 24, 240, 20]);
}

// ------------------------------------------------------------------ Spektra 1.0
function spektraPatcher() {
  const p = new Patch('');
  p.comment(`Spektra ${VERSION}: spectrum analyzer + Groups. Audio passes straight through; analysis is a side branch.`, [20, 0, 700, 20]);

  // audio pass-through; side branch writes L, R and the beat phase into the ring buffer
  const pin = p.obj('plugin~', [20, 30, 50, 22], 2, 2, S(2));
  const pout = p.obj('plugout~', [20, 400, 55, 22], 2, 2, S(2));
  p.wire(pin, 0, pout, 0); p.wire(pin, 1, pout, 1);
  const gen = p.obj('gen~', [180, 30, 40, 22], 1, 1, ['signal'], { patcher: genPatcher(GEN, 0, 1) });
  const pph = p.obj('plugphasor~', [260, 30, 75, 22], 1, 2, ['signal', 'list']);
  [[pin, 0, 1], [pin, 1, 2], [pph, 0, 3]].forEach(([src, out, ch], i) => {
    const id = p.obj(`poke~ ---spektra_ring ${ch}`, [100, 120 + i * 30, 140, 22], 3, 0);
    p.wire(src, out, id, 0); p.wire(gen, 0, id, 1);
  });
  const zero = p.obj('sig~ 0', [300, 90, 45, 22], 1, 1, ['signal']);
  const pokeM = p.obj('poke~ ---spektra_meta 1', [300, 150, 140, 22], 3, 0);
  p.wire(gen, 0, pokeM, 0); p.wire(zero, 0, pokeM, 1);
  const bufRing = p.obj('buffer~ ---spektra_ring 1500 3', [100, 240, 180, 22], 1, 2, ['float', 'bang']);
  p.obj('buffer~ ---spektra_meta 10 1', [300, 240, 170, 22], 1, 2, ['float', 'bang']);
  const bufPub = p.obj('buffer~ ---spektra_pub 300 1', [480, 240, 170, 22], 1, 2, ['float', 'bang']);
  registryDict(p, [680, 240]);
  p.comment('ring: 65536 frames x 3 ch (L, R, beat phase) · meta[0] = write index · pub: this track\'s group summary', [100, 270, 560, 20]);

  const scfg = p.obj('s ---spektra_cfg', [560, 470, 110, 22], 1, 0);
  const rcfg = p.obj('r ---spektra_cfg', [560, 500, 110, 22], 1, 1, ['']);
  const sgrp = p.obj('s ---spektra_grp', [760, 470, 110, 22], 1, 0);
  const rgrp = p.obj('r ---spektra_grp', [760, 500, 110, 22], 1, 1, ['']);

  // displays: spectrum (also the group publisher) and the compact group view, stacked
  const spec = v8ui(p, 'spektra.js', [4, 560, 344, 161], [4, 4, 344, 161],
    'Spectrum: hover for frequency, level and note name; click to reset peak hold, clip LEDs and Infinite averaging. Meters: L/R sample peak and RMS; stereo corr = correlation of the L and R waveforms (-1 to +1).', { varname: 'SpecView' });
  // GroupView is saved out of presentation: the two strip views never share screen area, on load
  // too (before the View parameter is restored). The View switch moves one in and the other out.
  const grpv = v8ui(p, 'spektra-groups.js', [360, 560, 344, 161], null,
    'Group summary: this track compared with the group\'s lead. Open the Group window for every pair.', { varname: 'GroupView', hidden: 1 });
  p.wire(rcfg, 0, spec, 0); p.wire(rgrp, 0, grpv, 0);
  const rsel = p.obj('route selfid stats', [4, 740, 110, 22], 3, 3, ['', '', '']);
  const pSelf = p.obj('prepend selfid', [4, 770, 90, 22], 1, 1, ['']);
  p.wire(spec, 0, rsel, 0); p.wire(rsel, 0, pSelf, 0); p.wire(pSelf, 0, sgrp, 0); p.wire(rsel, 2, scfg, 0);
  // alt-click on either strip view: a stats line from every view of this device (render-gate.js)
  const mStats = p.msg('stats', [120, 770, 40, 22]);
  const rgs = p.obj('route stats', [360, 740, 70, 22], 2, 2, ['', '']);
  p.wire(rsel, 1, mStats, 0); p.wire(grpv, 0, rgs, 0); p.wire(rgs, 0, mStats, 0); p.wire(mStats, 0, scfg, 0); p.wire(mStats, 0, sgrp, 0);

  // init: live.thisdevice -> trigger (right to left)
  const td = p.obj('live.thisdevice', [560, 30, 95, 22], 1, 3, ['bang', 'int', 'int']);
  const trig = p.obj('t b b b b b b b', [560, 60, 160, 22], 1, 7, B(7));
  p.wire(td, 0, trig, 0);
  const mSize = p.msg('sizeinsamps 65536 3', [760, 90, 120, 22]);
  const mPub = p.msg(`sizeinsamps ${FRAMES} 1`, [890, 90, 120, 22]);
  p.wire(trig, 6, mSize, 0); p.wire(mSize, 0, bufRing, 0); p.wire(trig, 6, mPub, 0); p.wire(mPub, 0, bufPub, 0);
  const dsp = p.obj('dspstate~', [740, 120, 65, 22], 1, 4, ['int', 'float', 'int', 'int']);
  const pSr = p.obj('prepend sr', [740, 150, 70, 22], 1, 1, ['']);
  p.wire(trig, 5, dsp, 0); p.wire(dsp, 1, pSr, 0); p.wire(pSr, 0, scfg, 0);
  const mBufs = p.msg('ring ---spektra_ring, meta ---spektra_meta', [680, 180, 230, 22]);
  p.wire(trig, 4, mBufs, 0); p.wire(mBufs, 0, scfg, 0);
  const mPubName = p.msg('pub ---spektra_pub, init', [660, 210, 140, 22]);
  p.wire(trig, 3, mPubName, 0); p.wire(mPubName, 0, spec, 0);
  const mBig = p.msg('bigview 1', [560, 240, 65, 22]);
  const sBig = p.obj('s ---spektra_big', [560, 270, 110, 22], 1, 0);
  const sGBig = p.obj('s ---spektra_gbig', [680, 270, 110, 22], 1, 0);
  p.wire(trig, 0, mBig, 0); p.wire(mBig, 0, sBig, 0); p.wire(mBig, 0, sGBig, 0);

  // song position for bar numbers
  const ps = p.obj('plugsync~', [400, 30, 70, 22], 1, 9, ['int', 'int', 'int', 'float', 'list', 'float', 'float', 'int', 'int']);
  const sl = p.obj('speedlim 500', [400, 60, 75, 22], 2, 1, ['']);
  const pSb = p.obj('prepend songbeat', [400, 90, 100, 22], 1, 1, ['']);
  p.wire(ps, 6, sl, 0); p.wire(sl, 0, pSb, 0); p.wire(pSb, 0, spec, 0);

  // spectrum parameters -> config bus (as 0.9)
  const params = [
    ['chan', liveParam(p, 'live.tab', 1, 3, L3, { long: 'Channel', short: 'Channel', type: 2, enumv: ['St', 'L', 'R', 'M', 'S'], initial: 0,
      rect: [960, 300, 114, 16], prect: [352, 4, 114, 16],
      annotation: 'Channel analysed. St: average of the L and R spectra. L / R: single channel. M: mid (L+R)/2. S: side (L-R)/2.',
      extra: { num_lines_patching: 1, num_lines_presentation: 1 } })],
    ['fft', liveParam(p, 'live.menu', 1, 3, L3, { long: 'FFT Size', short: 'FFT', type: 2, enumv: ['2048', '4096', '8192', '16384'], initial: 1,
      rect: [960, 330, 78, 15], prect: [388, 24, 78, 15], annotation: 'FFT size (Hann window). Larger sizes resolve low frequencies better but respond more slowly.' })],
    ['avg', liveParam(p, 'live.menu', 1, 3, L3, { long: 'Averaging', short: 'Avg', type: 2, enumv: ['Fast', '300 ms', 'Slow', 'Infinite'], initial: 1,
      rect: [960, 355, 78, 15], prect: [388, 42, 78, 15], annotation: 'Spectrum averaging: Fast (80 ms), 300 ms, Slow (1 s) or Infinite. Click the display to restart Infinite averaging.' })],
    ['smooth', liveParam(p, 'live.menu', 1, 3, L3, { long: 'Smoothing', short: 'Smooth', type: 2, enumv: ['Off', '1/12 oct', '1/6 oct', '1/3 oct'], initial: 2,
      rect: [960, 380, 78, 15], prect: [388, 60, 78, 15], annotation: 'Visual fractional-octave smoothing of the spectrum curve.' })],
    ['slope', liveParam(p, 'live.dial', 1, 2, ['', 'float'], { long: 'Slope', short: 'Slope', type: 0, min: 0, max: 6, initial: 4.5, unitstyle: 1,
      rect: [960, 405, 44, 48], prect: [354, 80, 44, 48], annotation: 'Display tilt in dB per octave around 1 kHz. 4.5 dB/oct makes a typical mix look flat. Does not affect the audio.' })],
    ['range', liveParam(p, 'live.dial', 1, 2, ['', 'float'], { long: 'Range', short: 'Range', type: 0, min: -120, max: -30, initial: -90, unitstyle: 4,
      rect: [1020, 405, 44, 48], prect: [414, 80, 44, 48], annotation: 'Bottom of the dB scale. The top of the scale is +6 dB.' })],
    ['freeze', liveParam(p, 'live.text', 1, 2, ['', ''], { long: 'Freeze', short: 'Freeze', type: 2, enumv: ['off', 'on'], initial: 0, invisible: 2,
      rect: [960, 465, 55, 16], prect: [352, 131, 55, 16], annotation: 'Freeze a snapshot of the current curve, shown dashed, to compare against the live spectrum.',
      extra: { mode: 1, text: 'Freeze', texton: 'Freeze' } })],
  ];
  params.forEach(([name, id], i) => {
    const pre = p.obj(`prepend ${name}`, [1090, 300 + i * 28, 100, 22], 1, 1, ['']);
    p.wire(id, 0, pre, 0); p.wire(pre, 0, scfg, 0);
    if (name !== 'freeze') p.wire(trig, 1, id, 0);
  });
  const reset = liveParam(p, 'live.text', 1, 2, ['', ''], { long: 'Reset Peak', short: 'Reset', type: 2, enumv: ['val1', 'val2'], invisible: 2,
    buttonMode: 'Momentary', rect: [960, 490, 55, 16], prect: [411, 131, 55, 16],
    annotation: 'Reset peak hold, clip LEDs and Infinite averaging. Clicking the display does the same.', extra: { mode: 0, text: 'Reset Pk', texton: 'Reset Pk' } });
  const mReset = p.msg('resetpeak', [960, 515, 65, 22]);
  p.wire(reset, 0, mReset, 0); p.wire(mReset, 0, scfg, 0);

  const bigBtn = liveParam(p, 'live.text', 1, 2, ['', ''], { long: 'Big View', short: 'Big View', type: 2, enumv: ['val1', 'val2'], invisible: 2,
    buttonMode: 'Momentary', rect: [760, 300, 114, 15], prect: [352, 150, 114, 15], annotation: 'Open the large, resizable floating analyzer window.',
    extra: { mode: 0, text: '\u2922 Big View', texton: '\u2922 Big View' } });
  windowButton(p, bigBtn, floatingWindow('Spektra', 900, 500, 'spektra.js', 'Spektra big view: hover for frequency, level and note; click to reset peak hold.',
    ['---spektra_cfg', '---spektra_big'], { prefix: 'big', send: '---spektra_cfg', win: '---spektra_win' }), 760, 330, 'Spektra', '---spektra_win', 'Spektra');

  // ---- Groups: view, group membership, key, group window
  const view = liveParam(p, 'live.tab', 1, 3, L3, { long: 'View', short: 'View', type: 2, enumv: ['Spec', 'Grp'], initial: 0,
    rect: [1220, 300, 64, 16], prect: [472, 4, 64, 16], annotation: 'Display: this track\'s spectrum, or how it sits with the rest of its group.',
    extra: { num_lines_patching: 1, num_lines_presentation: 1 } });
  const sel = p.obj('sel 0 1', [1220, 330, 60, 22], 2, 3, ['bang', 'bang', '']);
  // right to left: stop the view being hidden, swap the layout (the hidden one leaves presentation),
  // then start the shown one (it redraws at once with current data)
  const STRIP = '4 4 344 161';
  const tSpec = p.obj('t b b b', [1220, 360, 50, 22], 1, 3, B(3)), tGrpS = p.obj('t b b b', [1500, 360, 50, 22], 1, 3, B(3));
  const mSpec = p.msg(`script hide GroupView, script sendbox GroupView presentation 0, script sendbox SpecView presentation 1, script sendbox SpecView presentation_rect ${STRIP}, script show SpecView`, [1220, 390, 260, 22]);
  const mGrp = p.msg(`script hide SpecView, script sendbox SpecView presentation 0, script sendbox GroupView presentation 1, script sendbox GroupView presentation_rect ${STRIP}, script show GroupView`, [1500, 390, 260, 22]);
  const tp = p.obj('thispatcher', [1220, 450, 80, 22], 1, 2, ['', ''], { save: ['#N', 'thispatcher', ';', '#Q', 'end', ';'] });
  const on = p.msg('active 1', [1220, 420, 55, 22]), off = p.msg('active 0', [1290, 420, 55, 22]);
  const on2 = p.msg('active 1', [1500, 420, 55, 22]), off2 = p.msg('active 0', [1570, 420, 55, 22]);
  p.wire(view, 0, sel, 0); p.wire(sel, 0, tSpec, 0); p.wire(sel, 1, tGrpS, 0);
  p.wire(tSpec, 2, off, 0); p.wire(off, 0, grpv, 0); p.wire(tSpec, 1, mSpec, 0); p.wire(mSpec, 0, tp, 0); p.wire(tSpec, 0, on, 0); p.wire(on, 0, spec, 0);
  p.wire(tGrpS, 2, off2, 0); p.wire(off2, 0, spec, 0); p.wire(tGrpS, 1, mGrp, 0); p.wire(mGrp, 0, tp, 0); p.wire(tGrpS, 0, on2, 0); p.wire(on2, 0, grpv, 0);
  p.wire(trig, 1, view, 0);

  const grp = liveParam(p, 'live.tab', 1, 3, L3, { long: 'Group', short: 'Group', type: 2, enumv: GROUP_ENUM, initial: 1,
    rect: [1220, 460, 64, 16], prect: [472, 37, 64, 16],
    annotation: 'Group this track belongs to (\u2013 = none). Every track in the same group can be compared with every other one; the track name and colour come from Live.',
    extra: { num_lines_patching: 1, num_lines_presentation: 1 } });
  const pGrp = p.obj('prepend group', [1220, 490, 90, 22], 1, 1, ['']);
  const tGrp = p.obj('t l l', [1220, 520, 40, 22], 1, 2, ['', '']);
  p.wire(grp, 0, pGrp, 0); p.wire(pGrp, 0, tGrp, 0); p.wire(tGrp, 1, spec, 0); p.wire(tGrp, 0, sgrp, 0);
  p.wire(trig, 1, grp, 0);

  const key = liveParam(p, 'live.menu', 1, 3, L3, { long: 'Key', short: 'Key', type: 2,
    enumv: ['\u2013', 'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'], initial: 0,
    rect: [1320, 460, 64, 15], prect: [472, 105, 64, 15], annotation: 'Song key for the pitch check in the Group view (\u2013 = off).' });
  const pKey = p.obj('prepend key', [1320, 490, 80, 22], 1, 1, ['']);
  p.wire(key, 0, pKey, 0); p.wire(pKey, 0, sgrp, 0); p.wire(trig, 1, key, 0);

  const gBtn = liveParam(p, 'live.text', 1, 2, ['', ''], { long: 'Group Window', short: 'Groups', type: 2, enumv: ['val1', 'val2'], invisible: 2,
    buttonMode: 'Momentary', rect: [1320, 300, 64, 16], prect: [472, 131, 64, 16],
    annotation: 'Open the Group window: pick any two tracks (or click the matrix) to see overlap, correlation, pitch, phase and clash.',
    extra: { mode: 0, text: '\u2922 Group', texton: '\u2922 Group' } });
  windowButton(p, gBtn, floatingWindow('Spektra Groups', 1180, 690, 'spektra-groups.js',
    'Spektra Groups: click LEAD / COMPARE to step through tracks, or click a matrix cell to compare any pair.',
    ['---spektra_grp', '---spektra_gbig'], { prefix: 'grp', win: '---spektra_gwin', param: { long: 'Group Pair', short: 'Pair' } }),
  1320, 330, 'Spektra Groups', '---spektra_gwin', 'SpektraGroups');

  // skins (1.5.0): Skin menu (Stored Only, default Classic) to the spectrum views and the Group views; Calm toggle to the spectrum views
  const skin = liveParam(p, 'live.menu', 1, 3, L3, { long: 'Skin', short: 'Skin', type: 2, enumv: SKIN_MENU, initial: 0,
    rect: [1420, 460, 64, 15], prect: [472, 71, 64, 15],
    annotation: 'Look of the display: Classic, or an animated skin (Dome, Terrain, Signal, Glyph, Bloom). The Group window and the Grp view follow it. Readings are the same in every skin.' });
  const pSkin = p.obj('prepend skin', [1420, 490, 80, 22], 1, 1, ['']);
  p.wire(skin, 0, pSkin, 0); p.wire(pSkin, 0, scfg, 0); p.wire(pSkin, 0, sgrp, 0); p.wire(trig, 1, skin, 0);
  const calm = liveParam(p, 'live.text', 1, 2, ['', ''], { long: 'Calm', short: 'Calm', type: 2, enumv: ['off', 'on'], initial: 0,
    rect: [1520, 460, 64, 15], prect: [472, 150, 64, 15],
    annotation: 'Calm: animated skins stop moving and redraw only when the spectrum changes, like Classic. Saves CPU, most of all while the transport is stopped.',
    extra: { mode: 1, text: 'Calm', texton: 'Calm' } });
  const pCalm = p.obj('prepend calm', [1520, 490, 80, 22], 1, 1, ['']);
  p.wire(calm, 0, pCalm, 0); p.wire(pCalm, 0, scfg, 0); p.wire(trig, 1, calm, 0);
  label(p, 'Skin', [470, 55, 40, 16], [1380, 460, 40, 18]);

  label(p, 'FFT', [350, 22, 36, 18], [920, 330, 36, 18]);
  label(p, 'Avg', [350, 40, 36, 18], [920, 355, 36, 18]);
  label(p, 'Smooth', [350, 58, 40, 18], [920, 380, 40, 18]);
  label(p, 'Group', [470, 21, 50, 16], [1180, 460, 40, 18]);
  label(p, 'Key', [470, 89, 40, 16], [1280, 460, 40, 18]);

  return deviceTop(p, 540, `Spektra ${VERSION}: real-time spectrum analyzer with peak hold, freeze, slope, smoothing and level/correlation meters, plus Groups: compare any tracks for overlap, envelope and waveform correlation, pitch, phase, clash and mono sub.`);
}

// ------------------------------------------------------------------ Spektra Pump
function pumpPatcher() {
  const p = new Patch('');
  p.comment('Spektra Pump: beat-synced ducker. Grid (on the beat) or Follow (on any group track\'s hit); Sub/Low via an LR4 crossover, or Full band.', [20, 0, 760, 20]);
  registryDict(p, [800, 200]);
  const pin = p.obj('plugin~', [20, 30, 50, 22], 2, 2, S(2));
  const pph = p.obj('plugphasor~', [120, 30, 75, 22], 1, 2, ['signal', 'list']);
  const gen = p.obj('gen~', [20, 200, 120, 22], 3, 2, S(2), { patcher: genPatcher(PUMP_GEN, 3, 2) });
  const pout = p.obj('plugout~', [20, 260, 55, 22], 2, 2, S(2));
  p.wire(pin, 0, gen, 0); p.wire(pin, 1, gen, 1); p.wire(pph, 0, gen, 2); p.wire(gen, 0, pout, 0); p.wire(gen, 1, pout, 1);

  const view = v8ui(p, 'spektra-pump.js', [4, 320, 304, 161], [4, 4, 304, 161],
    'Pump curve over one beat: drag points, click to add, shift-click to delete. In Follow mode click "follows ..." to pick the track to follow ' +
    '(it needs a Spektra in the same Group). Pump does not listen to that track\'s audio: it lines the curve up with where its hit sits in the beat.',
    { param: { long: 'Pump Curve', short: 'Curve' } });
  const rt = p.obj('route setband setdepth points', [4, 500, 170, 22], 2, 4, ['', '', '', '']);
  p.wire(view, 0, rt, 0); p.wire(rt, 3, gen, 0);           // x0..y7 and offset go to gen~ Params
  // beat phase to the display (~30/s): playhead, GR meter and "transport stopped" detection
  const snap = p.obj('snapshot~ 33', [200, 60, 80, 22], 2, 1, ['float']);
  const pPlay = p.obj('prepend play', [200, 90, 80, 22], 1, 1, ['']);
  p.wire(pph, 0, snap, 0); p.wire(snap, 0, pPlay, 0); p.wire(pPlay, 0, view, 0);

  const fan = (src, name, targets, x, y) => {
    const pre = p.obj(`prepend ${name}`, [x, y, 100, 22], 1, 1, ['']);
    p.wire(src, 0, pre, 0);
    targets.forEach((t) => p.wire(pre, 0, t, 0));
  };
  const on = liveParam(p, 'live.text', 1, 2, ['', ''], { long: 'Pump', short: 'Pump', type: 2, enumv: ['off', 'on'], initial: 1,
    rect: [400, 30, 72, 16], prect: [314, 4, 72, 16], annotation: 'Pump on/off. Off is a bit-exact bypass.', extra: { mode: 1, text: 'Pump Off', texton: 'Pump On' } });
  fan(on, 'on', [gen, view], 400, 55);
  const mode = liveParam(p, 'live.tab', 1, 3, L3, { long: 'Mode', short: 'Mode', type: 2, enumv: ['Grid', 'Follow'], initial: 1,
    rect: [520, 30, 74, 16], prect: [392, 4, 74, 16], annotation: 'Grid: the curve starts on the beat. Follow: the curve starts on the hit of the track you pick in the display. ' +
      'That track needs a Spektra in the same Group, and the transport must play. Pump never hears its audio: it times the duck from where its hit sits in the beat (not a sidechain compressor).',
    extra: { num_lines_patching: 1, num_lines_presentation: 1 } });
  fan(mode, 'mode', [view], 520, 55);
  const preset = liveParam(p, 'live.menu', 1, 3, L3, { long: 'Preset', short: 'Preset', type: 2, invisible: 2,
    enumv: ['Psy roll', 'Psy tight', 'Techno pump', 'Rumble swell', 'Hat breathe', 'Pad duck'],
    rect: [400, 90, 114, 15], prect: [352, 24, 114, 15], annotation: 'Load a curve with matching Band and Depth. Edit it afterwards as you like.' });
  fan(preset, 'presetindex', [view], 400, 115);
  const band = liveParam(p, 'live.tab', 1, 3, L3, { long: 'Band', short: 'Band', type: 2, enumv: ['Sub', 'Low', 'Full'], initial: 0,
    rect: [520, 90, 114, 16], prect: [352, 44, 114, 16], annotation: 'Which part is ducked: Sub (< 120 Hz) or Low (< 250 Hz) through a Linkwitz-Riley crossover, or the Full band. The crossover turns the low part\'s phase even when nothing is ducked (about \u221260\u00b0 at 44 Hz for Sub, \u221230\u00b0 for Low): add Pump before you check or fix the handover phase in Spektra Groups.',
    extra: { num_lines_patching: 1, num_lines_presentation: 1 } });
  fan(band, 'band', [gen, view], 520, 115);
  const depth = liveParam(p, 'live.dial', 1, 2, ['', 'float'], { long: 'Depth', short: 'Depth', type: 0, min: 0, max: 18, initial: 4, unitstyle: 4,
    rect: [400, 150, 44, 48], prect: [318, 66, 44, 48], annotation: 'Gain reduction at the bottom of the curve.' });
  fan(depth, 'depth', [gen, view], 400, 205);
  const mixd = liveParam(p, 'live.dial', 1, 2, ['', 'float'], { long: 'Mix', short: 'Mix', type: 0, min: 0, max: 100, initial: 100, unitstyle: 5,
    rect: [460, 150, 44, 48], prect: [378, 66, 44, 48], annotation: 'Amount of the duck (100% = the full curve).' });
  const scale = p.obj('* 0.01', [460, 205, 45, 22], 2, 1, ['float']);
  p.wire(mixd, 0, scale, 0);
  fan(scale, 'wet', [gen, view], 460, 235);
  const grp = liveParam(p, 'live.tab', 1, 3, L3, { long: 'Group', short: 'Group', type: 2, enumv: GROUP_ENUM, initial: 1,
    rect: [640, 90, 114, 16], prect: [352, 117, 114, 16], annotation: 'Group to read tracks from: the same Group as the Spektra on the track to follow. A Spektra on this track too shows its level in the display.',
    extra: { num_lines_patching: 1, num_lines_presentation: 1 } });
  fan(grp, 'group', [view], 640, 115);
  const fit = liveParam(p, 'live.text', 1, 2, ['', ''], { long: 'Fit', short: 'Fit', type: 2, enumv: ['val1', 'val2'], invisible: 2, buttonMode: 'Momentary',
    rect: [640, 150, 152, 16], prect: [314, 140, 74, 16], annotation: 'Hold through the hit, then release so the level is about 85% back just before the next 16th.',
    extra: { mode: 0, text: 'Fit to groove', texton: 'Fit to groove' } });
  const mFit = p.msg('fit', [640, 175, 30, 22]);
  p.wire(fit, 0, mFit, 0); p.wire(mFit, 0, view, 0);
  p.wire(rt, 0, band, 0); p.wire(rt, 1, depth, 0);         // presets move Band and Depth
  // skins (1.5.0): the Pump has its own Skin menu and Calm toggle (Stored Only, default Classic / off)
  const skin = liveParam(p, 'live.menu', 1, 3, L3, { long: 'Skin', short: 'Skin', type: 2, enumv: SKIN_MENU, initial: 0,
    rect: [800, 150, 74, 15], prect: [392, 141, 74, 15],
    annotation: 'Look of the display: Classic, or an animated skin (Dome, Terrain, Signal, Glyph, Bloom). The curve, its points and the readings are the same in every skin.' });
  fan(skin, 'skin', [view], 800, 175);
  const calm = liveParam(p, 'live.text', 1, 2, ['', ''], { long: 'Calm', short: 'Calm', type: 2, enumv: ['off', 'on'], initial: 0,
    rect: [900, 150, 38, 16], prect: [428, 66, 38, 16],
    annotation: 'Calm: an animated skin stops moving and the display redraws only when something changes.',
    extra: { mode: 1, text: 'Calm', texton: 'Calm' } });
  fan(calm, 'calm', [view], 900, 175);

  const td = p.obj('live.thisdevice', [800, 30, 95, 22], 1, 3, ['bang', 'int', 'int']);
  const trig = p.obj('t b b', [800, 60, 40, 22], 1, 2, B(2));
  const mName = p.msg('trackname', [850, 90, 70, 22]);
  p.wire(td, 0, trig, 0); p.wire(trig, 1, mName, 0); p.wire(mName, 0, view, 0);
  [on, mode, band, depth, mixd, grp, skin, calm].forEach((id) => p.wire(trig, 0, id, 0));

  label(p, 'Preset', [312, 23, 40, 16], [360, 90, 40, 18]);
  label(p, 'Band', [312, 44, 40, 16], [480, 90, 40, 18]);
  label(p, 'Group', [312, 117, 40, 16], [600, 90, 40, 18]);
  return deviceTop(p, 470, `Spektra Pump ${VERSION}: beat-synced ducker with a drawable curve, Sub/Low/Full band, following the grid or any track in a Spektra group.`);
}

// ------------------------------------------------------------------ .amxd container + output
function chunk(tag, data) {
  const h = Buffer.alloc(8);
  h.write(tag, 0, 'ascii');
  h.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, data]);
}
export function amxd(patcherJsonText, type = AUDIO_EFFECT) {
  const meta = Buffer.alloc(4); meta.writeUInt32LE(1, 0);
  return Buffer.concat([chunk('ampf', Buffer.from(type, 'ascii')), chunk('meta', meta),
    chunk('ptch', Buffer.concat([Buffer.from(patcherJsonText, 'utf8'), Buffer.from([0])]))]);
}

mkdirSync(join(root, 'devices'), { recursive: true });
mkdirSync(join(root, 'build'), { recursive: true });
for (const [name, build] of [['Spektra', spektraPatcher], ['Spektra Pump', pumpPatcher]]) {
  const json = JSON.stringify({ patcher: build() }, null, '\t') + '\n';
  writeFileSync(join(root, `build/${name}.maxpat`), json);
  writeFileSync(join(root, `devices/${name}.amxd`), amxd(json));
}
for (const [file, text] of Object.entries(SCRIPTS)) writeFileSync(join(root, 'devices', file), text);
console.log(`wrote Spektra + Spektra Pump (.maxpat, .amxd) and ${Object.keys(SCRIPTS).join(', ')} · group summary ${FRAMES} frames`);
