// Headless render of the built devices (devices/*.amxd), every skin, in Chrome. The v8ui scripts are taken from
// the .amxd files themselves (and must match devices/*.js), then run through the mockup's mgraphics shim:
//   strip-<device>-<skin>.png   the device strip, laid out from the patch's presentation rects (live.* controls are
//                               labelled stand-ins; the v8ui display is the real script with test audio)
//   groups-<skin>.png           the Groups mockup (Spektra strip, Group window, Pump) running the embedded scripts
//   pedals-<skin>-<theme>.png   Spektra XenoPineal: the strip and the big window (pedalboard + lane stack), both v8ui scripts
//                               from Spektra XenoPineal.amxd talking through a page-level Dict, as in the device
// Fails on any console error or exception.
// usage: node tools/render-devices.mjs [outdir] [--devices <dir>] [--skins classic,dome,...] [--pages-only]
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { closeChrome } from './close-chrome.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), opt = { devices: join(root, 'devices'), skins: 'classic,dome,terrain,signal,glyph,bloom' }, pos = [];
for (let i = 0; i < args.length; i++) { if (args[i] === '--pages-only') opt.pagesOnly = true; else if (args[i].startsWith('--')) opt[args[i].slice(2)] = args[++i]; else pos.push(args[i]); }
const out = resolve(pos[0] || join(root, 'build', 'render'));
mkdirSync(out, { recursive: true });
const SKINS = opt.skins.split(','), SKIN_MENU = ['classic', 'dome', 'terrain', 'signal', 'glyph', 'bloom'];
const PEDALS_SKIN_IDS = ['classic', 'dome', 'terrain', 'signal', 'glyph', 'bloom', 'psychedelic', 'tek', 'rave', 'newage'];
const PEDALS_SKIN_MENU = ['Classic', 'Dome', 'Terrain', 'Signal', 'Glyph', 'Bloom', 'Psychedelic', 'Tek Industrial', 'Rave Metal', 'New Age'];
const PEDALS_SKINS = opt.skins === 'classic,dome,terrain,signal,glyph,bloom' ? PEDALS_SKIN_IDS : SKINS;

// ---------------------------------------------------------------- scripts and layouts from the .amxd files
function patcher(name) { const b = readFileSync(join(opt.devices, `${name}.amxd`)); return JSON.parse(b.subarray(b.indexOf('{')).toString('utf8').replace(/\0+$/, '')).patcher; }
const scripts = {};
function collect(p) { for (const { box } of p.boxes) { if (box.maxclass === 'v8ui') { const t = box.textfile.text; if (scripts[box.filename] && scripts[box.filename] !== t) throw new Error(`two different ${box.filename} in the devices`); scripts[box.filename] = t; } if (box.patcher) collect(box.patcher); } }
const DEV = { 'Spektra': patcher('Spektra'), 'Spektra Pump': patcher('Spektra Pump'), 'Spektra XenoPineal': patcher('Spektra XenoPineal') };
Object.values(DEV).forEach(collect);
for (const [f, t] of Object.entries(scripts)) {
  if (t.includes('</script')) throw new Error(`${f} contains </script`);
  const loose = join(opt.devices, f);
  if (existsSync(loose) && readFileSync(loose, 'utf8') !== t) throw new Error(`${f} embedded in the device differs from ${loose}`);
}
const shim = readFileSync(join(root, 'experiments/mockups/shim.js'), 'utf8');

function stripPage(name, P, extra) {
  const W = P.devicewidth || 540, items = [];
  for (const { box: b } of P.boxes) {
    if (!b.presentation || !b.presentation_rect) continue;
    const [x, y, w, h] = b.presentation_rect, v = (b.saved_attribute_attributes || {}).valueof || {}, st = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    const en = v.parameter_enum || [], init = v.parameter_initial ? v.parameter_initial[0] : 0, long = v.parameter_longname || '';
    if (b.maxclass === 'v8ui') items.push(`<canvas id="v-${b.filename.replace(/\W/g, '_')}" data-script="${b.filename}" style="${st}"></canvas>`);
    else if (b.maxclass === 'live.comment') items.push(`<div class="lbl" style="${st}">${b.text}</div>`);
    else if (b.maxclass === 'live.tab') items.push(`<div class="tab" data-long="${long}" style="${st}">${en.map((e, i) => `<span class="${i === init ? 'on' : ''}">${e}</span>`).join('')}</div>`);
    else if (b.maxclass === 'live.menu') items.push(`<div class="menu" data-long="${long}" style="${st}">${en[init] !== undefined && v.parameter_initial_enable ? en[init] : (en[0] || '')}<i>▾</i></div>`);
    else if (b.maxclass === 'live.text') items.push(`<div class="txt${b.mode === 1 && init ? ' on' : ''}" data-long="${long}" style="${st}">${(b.mode === 1 && init ? b.texton : b.text) || long}</div>`);
    else if (b.maxclass === 'live.dial') items.push(`<div class="dial" style="${st}"><b>${v.parameter_shortname || long}</b><span class="knob"></span><em>${init}</em></div>`);
    else if (b.maxclass === 'comment') items.push(`<div class="cmt" style="${st}"></div>`);
    else if (b.maxclass === 'umenu') items.push(`<div class="menu umenu" style="${st}">${(b.items || []).join(' ')}<i>▾</i></div>`);
  }
  return `<!doctype html><meta charset="utf-8"><title>${name}</title>
<style>body{margin:0;padding:12px;background:#2a2a2a;font:9px -apple-system,Arial;color:#ddd}.dev{position:relative;width:${W}px;height:169px;background:#4b4b4b;border-radius:3px}
.dev>*{position:absolute;box-sizing:border-box}canvas{display:block}.lbl{color:#cfcfcf;font-size:9px;line-height:16px}
.tab{display:flex;border:1px solid #777;border-radius:2px;overflow:hidden}.tab span{flex:1;text-align:center;line-height:14px;background:#3a3a3a;border-right:1px solid #666}.tab span.on{background:#ffb532;color:#111}
.menu{background:#3a3a3a;border:1px solid #777;border-radius:2px;padding:0 4px;line-height:13px;white-space:nowrap;overflow:hidden}.menu i{float:right;font-style:normal;color:#aaa}
.txt{background:#3a3a3a;border:1px solid #777;border-radius:2px;text-align:center;line-height:14px;white-space:nowrap;overflow:hidden}.txt.on{background:#ffb532;color:#111}
.cmt{color:#d9d9d9;font-size:9px;line-height:11px;overflow:hidden}.dial{text-align:center}.dial b{display:block;font-weight:normal;color:#cfcfcf}.dial .knob{display:block;margin:2px auto;width:22px;height:22px;border-radius:50%;border:2px solid #ffb532}.dial em{font-style:normal;font-size:8px;color:#bbb}
h1{font:12px -apple-system,Arial;margin:0 0 6px;color:#aaa}</style>
<h1>${name} (from ${name}.amxd)</h1><div class="dev">${items.join('\n')}</div>${extra ? extra.html : ''}
${Object.entries(scripts).map(([f, t]) => `<script id="${f}" type="text/plain">${t}</script>`).join('\n')}
<script>${shim}</script>
${extra ? `<script>${extra.js}</script>` : ''}
<script type="${extra ? 'text/plain' : 'text/javascript'}">
(() => {
  const q = new URLSearchParams(location.search), skin = q.get('skin') || 'classic', idx = ${JSON.stringify(SKIN_MENU)}.indexOf(skin);
  const THEMES = { dark: [0.075, 0.08, 0.09, 1], mid: [0.36, 0.37, 0.39, 1], light: [0.93, 0.94, 0.95, 1] };
  SpektraShim.setTheme({ live_lcd_bg: THEMES[q.get('theme') || 'dark'] });
  SpektraShim.createFakeAudio();
  document.querySelectorAll('.menu[data-long="Skin"]').forEach((m) => { m.firstChild.textContent = ${JSON.stringify(SKIN_MENU.map((s) => s[0].toUpperCase() + s.slice(1)))}[idx]; });
  const EX = ['paint', 'onidle', 'onclick', 'ring', 'meta', 'sr', 'skin', 'calm', 'bigview', 'active', 'mode', 'group', 'stats'];
  document.querySelectorAll('canvas[data-script]').forEach((c) => {
    const v = SpektraShim.createV8ui(c, document.getElementById(c.dataset.script).textContent, null, EX);
    if (v.ring) { v.ring('---spektra_ring'); v.meta('---spektra_meta'); v.sr(SpektraShim.SR); }
    if (v.active) v.active(1);
    if (v.skin) v.skin(idx);
    if (c.dataset.script === 'spektra.js') setTimeout(() => v.onidle(120, 70), 1500);
  });
})();
</script>`;
}
function groupsPage() {
  let html = readFileSync(join(root, 'site/guide/mockup/groups.html'), 'utf8');
  for (const [id, f] of [['spektra-src', 'spektra.js'], ['group-src', 'spektra-groups.js'], ['pump-src', 'spektra-pump.js']]) {
    const a = html.indexOf(`<script id="${id}" type="text/plain">`), b = html.indexOf('</script>', a);
    if (a < 0 || b < 0) throw new Error(`groups page: no ${id}`);
    html = html.slice(0, a) + `<script id="${id}" type="text/plain">` + scripts[f] + html.slice(b);
  }
  return html;
}
function pedalsExtra(P) {
  const inits = [];
  (function walk(p) { p.boxes.forEach(({ box }) => { const v = box.saved_attribute_attributes && box.saved_attribute_attributes.valueof; if (box.parameter_enable && v && v.parameter_initial && box.maxclass !== 'v8ui') inits.push([v.parameter_longname, v.parameter_initial[0]]); if (box.patcher) walk(box.patcher); }); })(P);
  const win = P.boxes.find(({ box }) => box.varname === 'SpektraXenoPineal').box.patcher, [ww, wh] = [win.rect[2], win.rect[3]];
  return {
    html: `<h1 style="margin-top:14px">Big View (the window patcher's two v8ui)</h1><div class="dev" style="width:${ww}px;height:${wh}px"><canvas id="wtop" style="left:0;top:0;width:${ww}px;height:262px"></canvas><canvas id="wlanes" style="left:0;top:262px;width:${ww}px;height:${wh - 262}px"></canvas></div>`,
    js: `(() => {
  const q = new URLSearchParams(location.search), skin = q.get('skin') || 'psychedelic', idx = ${JSON.stringify(PEDALS_SKIN_IDS)}.indexOf(skin);
  const THEMES = { dark: [0.075, 0.08, 0.09, 1], mid: [0.36, 0.37, 0.39, 1], light: [0.93, 0.94, 0.95, 1] };
  SpektraShim.setTheme({ live_lcd_bg: THEMES[q.get('theme') || 'dark'], live_surface_bg: { dark: [0.17, 0.17, 0.17, 1], mid: [0.5, 0.5, 0.5, 1], light: [0.89, 0.89, 0.89, 1] }[q.get('theme') || 'dark'] });
  document.querySelectorAll('.menu[data-long="Skin"]').forEach((m) => { m.firstChild.textContent = ${JSON.stringify(PEDALS_SKIN_MENU)}[idx]; });
  window.arrayfromargs = (a) => Array.prototype.slice.call(a);
  const store = new Map();
  window.Dict = class { constructor(n) { this.n = String(n); if (!store.has(this.n)) store.set(this.n, new Map()); this.m = store.get(this.n); } set(k, v) { this.m.set(k, v); } get(k) { return this.m.get(k); } };
  const EX = ['paint', 'onidle', 'onidleout', 'onclick', 'ondrag', 'ondblclick', 'anything', 'init', 'skin', 'calm', 'bigview', 'active', 'getvalueof', 'setvalueof'];
  const msg = (v, name, ...a) => { window.messagename = name; return v.anything(...a); };
  const src = (f) => document.getElementById(f).textContent, views = [];
  const cmts = document.querySelectorAll('.cmt');
  const strip = SpektraShim.createV8ui(document.querySelector('canvas[data-script="spektra-xenopineal.js"]'), src('spektra-xenopineal.js'), (a) => {
    if (a[0] === 'sync') views.forEach((w) => msg(w, 'sync'));
    if (a[0] === 'info' && cmts[a[1] - 1]) cmts[a[1] - 1].textContent = a.slice(2).join(' ');
  }, EX);
  msg(strip, 'dictname', '---pedals_state');
  ${JSON.stringify(inits)}.filter(([n]) => !['Skin', 'Calm', 'Thru'].includes(n)).forEach(([n, v]) => msg(strip, 'k', ...n.split(' '), v));
  strip.init(); strip.active(1); strip.skin(idx);
  const mk = (id, f) => { const v = SpektraShim.createV8ui(document.getElementById(id), src(f), (a) => { if (a[0] === 'act') msg(strip, 'act', a[1]); }, EX); v.bigview(1); msg(v, 'dictname', '---pedals_state'); v.skin(idx); views.push(v); return v; };
  mk('wtop', 'spektra-xenopineal.js'); mk('wlanes', 'spektra-xenopineal-lanes.js');
  msg(strip, 'k', 'Play', 1); [strip, ...views].forEach((v) => { msg(v, 'transport', 1); msg(v, 'beat', 37.5); });
  views.forEach((w) => msg(w, 'sync'));
  window.__pedals = { strip, views };   // paint-time measurement (tools that time paintNow per skin)
  setTimeout(() => strip.onidle(300, 60), 1200);
})();` };
}
const pages = { 'strip-spektra': stripPage('Spektra', DEV.Spektra), 'strip-pump': stripPage('Spektra Pump', DEV['Spektra Pump']), groups: groupsPage(),
  'pedals': stripPage('Spektra XenoPineal', DEV['Spektra XenoPineal'], pedalsExtra(DEV['Spektra XenoPineal'])) };
for (const [n, h] of Object.entries(pages)) writeFileSync(join(out, `${n}.html`), h);
if (opt.pagesOnly) { console.log('wrote pages to', out); process.exit(0); }

// ---------------------------------------------------------------- render
const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
if (!CHROME) throw new Error('No Chrome/Chromium found');
const port = 9300 + Math.floor(Math.random() * 500), profile = join(tmpdir(), 'spektra-render-' + process.pid);
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--allow-file-access-from-files',
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = [], errors = [];
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
  if (!target) throw new Error('Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0, page = ''; const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(page + ': ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || /paint error|draw error/.test(m.params.args.map((a) => a.value).join(' '))))
      errors.push(page + ': ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Runtime.enable'); await send('Page.enable');
  const jobs = [];
  for (const s of SKINS) for (const t of ['dark', 'light']) {
    jobs.push([`strip-spektra-${s}-${t}`, 'strip-spektra', `skin=${s}&theme=${t}`, 580, 210]);
    jobs.push([`strip-pump-${s}-${t}`, 'strip-pump', `skin=${s}&theme=${t}`, 510, 210]);
  }
  for (const s of SKINS) jobs.push([`groups-${s}`, 'groups', `variant=dark&shot=1&skin=${s}`, 1460, 1120]);
  for (const s of PEDALS_SKINS) for (const t of ['dark', 'mid', 'light']) jobs.push([`pedals-${s}-${t}`, 'pedals', `skin=${s}&theme=${t}`, 1210, 1020]);
  for (const [name, pg, q, w, h] of jobs) {
    page = name;
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false });
    await send('Page.navigate', { url: pathToFileURL(join(out, `${pg}.html`)).href + '?' + q });
    await sleep(pg === 'groups' ? 3500 : (pg === 'pedals' ? 3000 : 2500));
    const res = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(out, `${name}.png`);
    writeFileSync(file, Buffer.from(res.result.data, 'base64'));
    shots.push(file);
  }
  ws.close();
} finally {
  await closeChrome(chrome, profile);
}
console.log(JSON.stringify({ shots: shots.length, out, errors }, null, 2));
if (errors.length) process.exit(1);
