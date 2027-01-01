// Builds Spektra Alien 1.1.0 (Audio Effect) from the shipped 0.9.0 device, without touching
// the repo's main sources:
//   base/Spektra-0.9.0.amxd          shipped 0.9.0 device (from dist.zip)
//   src/spektra-alien.js             0.9.0 script + 0.9.1 meter fix + skin dispatch
//   src/alien/kit.js, src/alien/skins/*.js   alien skins (same code as the preview page and the alien branch's devices)
// Patch changes: 0.9.1 stereo fix (plain plugin~/plugout~), embedded script renamed to
// spektra-alien.js (inline + big view), new "Skin" live.menu (Stored Only, default Classic)
// next to a narrower Big View button, sent as "skin <i>" on ---spektra_cfg and re-sent at init.
// Output: ../dist/Spektra Alien.amxd, ../dist/spektra-alien.js, out/Spektra Alien.maxpat
// usage: node experiments/alien-skins/build/build-alien.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const exp = join(here, '..');
const read = (p) => readFileSync(p, 'utf8');
const NAME = 'Spektra Alien', SCRIPT = 'spektra-alien.js';
const SKINS = ['radar', 'terrain', 'crt', 'glyphs', 'bloom'];          // order == skin index 1..5
const SKIN_MENU = ['Classic', 'Dome', 'Terrain', 'Signal', 'Glyph', 'Bloom'];

// ---------------------------------------------------------------- script
const script = [
  '// ---- AlienKit + skins (experiments/alien-skins) ----',
  read(join(exp, '../../src/alien/kit.js')),
  ...SKINS.map((s) => read(join(exp, '../../src/alien/skins', s + '.js'))),
  '// ---- Spektra Alien 1.1.0 core ----',
  read(join(here, 'src', SCRIPT)),
].join('\n');
new Function('mgraphics', 'Task', 'Buffer', 'max', 'outlet', script);   // syntax check only (not executed)

// ---------------------------------------------------------------- patch
const base = readFileSync(join(here, 'base', 'Spektra-0.9.0.amxd'));
const device = JSON.parse(base.subarray(base.indexOf('{')).toString('utf8').replace(/\0+$/, ''));
const top = device.patcher;
const box = (p, id) => {
  const b = p.boxes.find((x) => x.box.id === id);
  if (!b) throw new Error('missing box ' + id);
  return b.box;
};
const expect = (cond, msg) => { if (!cond) throw new Error('base device changed: ' + msg); };

// 0.9.1: plain plugin~/plugout~ (Max 9 treats "plugin~ 2" as a single channel)
const pin = box(top, 'obj-2'), pout = box(top, 'obj-3');
expect(pin.text === 'plugin~ 2' && pout.text === 'plugout~ 2', 'plugin~/plugout~');
pin.text = 'plugin~'; pout.text = 'plugout~';

// embedded script (inline v8ui + big-view v8ui inside [p Spektra])
const big = box(top, 'obj-43');
for (const v of [box(top, 'obj-22'), box(big.patcher, 'big-obj-2')]) {
  expect(v.maxclass === 'v8ui' && v.embed === 1, 'v8ui ' + v.id);
  v.filename = SCRIPT;
  v.textfile = { ...v.textfile, text: script, filename: SCRIPT };
}

// Big View: half width, frees the bottom-right slot for the Skin menu
const bigBtn = box(top, 'obj-39');
expect(JSON.stringify(bigBtn.presentation_rect) === '[352,150,114,15]', 'Big View rect');
bigBtn.presentation_rect = [352, 150, 55, 15];
bigBtn.text = bigBtn.texton = '\u2922 Big';

// Skin menu, modelled on the Averaging live.menu
const avg = box(top, 'obj-25');
expect(avg.maxclass === 'live.menu', 'Averaging menu');
const skinMenu = JSON.parse(JSON.stringify(avg));
Object.assign(skinMenu, {
  id: 'obj-49', varname: 'Skin', patching_rect: [980, 335, 78, 15], presentation_rect: [411, 150, 55, 15],
  annotation: 'Display skin: Classic, or an alien skin (Dome = polar radar, Terrain = 3D history landscape, ' +
              'Signal = phosphor CRT, Glyph = alien-script columns, Bloom = bioluminescent tendrils). Display only; audio is untouched.',
  annotation_name: 'Skin',
});
Object.assign(skinMenu.saved_attribute_attributes.valueof, {
  parameter_longname: 'Skin', parameter_shortname: 'Skin', parameter_enum: SKIN_MENU,
  parameter_mmax: SKIN_MENU.length - 1, parameter_initial_enable: 1, parameter_initial: [0], parameter_invisible: 1,
});
const prependSkin = { id: 'obj-50', maxclass: 'newobj', text: 'prepend skin', numinlets: 1, numoutlets: 1, outlettype: [''],
  patching_rect: [980, 360, 80, 22] };
top.boxes.push({ box: skinMenu }, { box: prependSkin });
const line = (s, so, d, di) => top.lines.push({ patchline: { source: [s, so], destination: [d, di] } });
expect(box(top, 'obj-15').text === 't b b b b b' && box(top, 'obj-12').text === 's ---spektra_cfg', 'init trigger / cfg send');
line('obj-49', 0, 'obj-50', 0);
line('obj-50', 0, 'obj-12', 0);
line('obj-15', 1, 'obj-49', 0);                                         // re-send at init, like the other params
top.parameters['obj-49'] = ['Skin', 'Skin', 0];
top.description = 'Spektra Alien 1.1.0: real-time spectrum analyzer with peak hold, freeze, slope, smoothing, ' +
  'level/correlation meters and selectable alien display skins.';
const note = box(top, 'obj-1');
note.text = 'Spektra Alien 1.1.0 (based on 0.9.1). ' + note.text.replace(/^Spektra:\s*/, '');

// ---------------------------------------------------------------- write
function chunk(tag, body) { const h = Buffer.alloc(8); h.write(tag, 0, 'ascii'); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body]); }
function amxd(json) {
  const meta = Buffer.alloc(4); meta.writeUInt32LE(1, 0);
  return Buffer.concat([chunk('ampf', Buffer.from('aaaa', 'ascii')), chunk('meta', meta),
    chunk('ptch', Buffer.concat([Buffer.from(json, 'utf8'), Buffer.from([0])]))]);
}
const json = JSON.stringify(device, null, '\t') + '\n';
mkdirSync(join(exp, 'dist'), { recursive: true });
mkdirSync(join(here, 'out'), { recursive: true });
writeFileSync(join(exp, 'dist', NAME + '.amxd'), amxd(json));
writeFileSync(join(exp, 'dist', SCRIPT), script);
writeFileSync(join(here, 'out', NAME + '.maxpat'), json);
console.log(`wrote dist/${NAME}.amxd (${amxd(json).length} bytes) + dist/${SCRIPT} (${script.length} chars), skins: ${SKIN_MENU.join(', ')}`);
