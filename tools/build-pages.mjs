// Builds the interactive pages of the site. First site/guide/mockup/analyzer.html: a single self-contained page that runs the
// device renderer (src/spektra/spektra.js) through the mgraphics shim.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

mkdirSync(join(root, 'site/guide/mockup'), { recursive: true });
const GATE = read('src/shared/render-gate.js') + '\n' + read('src/shared/skin-theme.js') + '\n';
const KIT = read('src/alien/kit.js') + '\n';
const SKINS = ['radar', 'terrain', 'crt', 'glyphs', 'bloom'].map((s) => read(`src/alien/skins/${s}.js`)).join('\n') + '\n';
const spektra = GATE + KIT + SKINS + read('src/spektra/spektra.js');
if (spektra.includes('</script')) throw new Error('spektra.js must not contain </script');

const html = read('experiments/mockups/analyzer/page.html')
  .replace('/*__SPEKTRA_JS__*/', () => spektra)
  .replace('/*__SHIM_JS__*/', () => read('experiments/mockups/shim.js'));

writeFileSync(join(root, 'site/guide/mockup/analyzer.html'), html);
console.log('wrote site/guide/mockup/analyzer.html', html.length, 'bytes');

// Spektra Groups mockup (group analysis core + Group view + Spektra Pump)
for (const f of ['src/shared/group-core.js', 'src/shared/group-store.js', 'experiments/mockups/groups/fake-psy.js', 'src/spektra/group-ui.js', 'src/spektra/issue-board.js', 'src/spektra/issue-view.js', 'src/pump/pump-ui.js']) {
  if (read(f).includes('</script')) throw new Error(`${f} must not contain </script`);
}
const groups = read('experiments/mockups/groups/page.html')
  .replace('/*__GROUP_CORE__*/', () => read('src/shared/group-core.js') + '\n' + read('src/shared/group-store.js'))
  .replace('/*__FAKE_PSY__*/', () => read('experiments/mockups/groups/fake-psy.js'))
  .replace('/*__SHIM_JS__*/', () => read('experiments/mockups/shim.js'))
  .replace('/*__SPEKTRA_JS__*/', () => spektra)
  .replace('/*__GROUP_VIEW__*/', () => GATE + KIT + read('src/spektra/group-ui.js') + '\n' + read('src/spektra/issue-board.js') + '\n' + read('src/spektra/issue-view.js'))
  .replace('/*__PUMP_UI__*/', () => GATE + KIT + read('src/pump/pump-ui.js'));
writeFileSync(join(root, 'site/guide/mockup/groups.html'), groups);
console.log('wrote site/guide/mockup/groups.html', groups.length, 'bytes');

// Spektra XenoPineal mockup: the device's two v8ui scripts (as built into Spektra XenoPineal.amxd) through the shim
const PED = ['patterns', 'engine', 'pack', 'core', 'common', 'pedal-skins'].map((f) => read(`src/pedals/${f}.js`)).join('\n') + '\n';
const VERSION = /export const VERSION = '([\d.]+)'/.exec(read('tools/build-device.mjs'))[1];
const pedBase = `var SPEKTRA_VERSION = "${VERSION}";\n` + GATE + KIT + PED;
const pedalsJs = pedBase + read('src/pedals/pedals-ui.js') + '\n' + read('src/pedals/device-ui.js');
const lanesJs = pedBase + read('src/pedals/lanes-ui.js') + '\n' + read('src/pedals/device-ui.js');
if (pedalsJs.includes('</script') || lanesJs.includes('</script')) throw new Error('XenoPineal scripts must not contain </script');
if (pedalsJs !== read('devices/spektra-xenopineal.js') || lanesJs !== read('devices/spektra-xenopineal-lanes.js')) throw new Error('run tools/build-device.mjs first: the XenoPineal mockup must run the built scripts');
const packNames = (() => { const c = { }; new Function('ctx', read('src/pedals/pack.js') + '\nctx.P = SpektraPack.load();')(c); return { kits: c.P.kits.map((k) => k.name), curves: c.P.automation.map((a) => a.name) }; })();
const pedals = read('experiments/mockups/pedals/page.html')
  .replace('/*__SHIM_JS__*/', () => read('experiments/mockups/shim.js'))
  .replace('/*__PEDALS_JS__*/', () => pedalsJs).replace('/*__LANES_JS__*/', () => lanesJs)
  .replace('/*__SKIN_IDS__*/', () => JSON.stringify(['classic', 'dome', 'terrain', 'signal', 'glyph', 'bloom', 'psychedelic', 'tek', 'rave', 'newage']))
  .replace('/*__SKIN_MENU__*/', () => JSON.stringify(['Classic', 'Dome', 'Terrain', 'Signal', 'Glyph', 'Bloom', 'Psychedelic', 'Tek Industrial', 'Rave Metal', 'New Age']))
  .replace('/*__KITS__*/', () => JSON.stringify(packNames.kits)).replace('/*__CURVES__*/', () => JSON.stringify(packNames.curves));
writeFileSync(join(root, 'site/guide/mockup/xenopineal.html'), pedals);
console.log('wrote site/guide/mockup/xenopineal.html', pedals.length, 'bytes');

// Spektra Alien preview: the skins page with its scripts inlined
const alien = 'experiments/alien-skins';
const preview = read(`${alien}/index.html`).replace(/<script src="([^"]+)"><\/script>/g, (_, f) => {
  const js = read(`${alien}/${f}`);
  if (js.includes('</script')) throw new Error(`${f} must not contain </script`);
  return `<script>\n${js}\n</script>`;
});
mkdirSync(join(root, 'site/alien'), { recursive: true });
writeFileSync(join(root, 'site/alien/index.html'), preview);
console.log('wrote site/alien/index.html', preview.length, 'bytes');
