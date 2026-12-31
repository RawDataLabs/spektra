// Headless test of the script embedded in dist/Spektra Alien.amxd: extracts it from the
// device (both v8ui boxes must match dist/spektra-alien.js), renders every Skin index in
// the inline (344×161) and big (900×500) views, and fails on any console error.
// usage: node experiments/alien-skins/build/test-device.mjs [outdir]
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(process.argv[2] || join(here, 'out', 'shots'));
mkdirSync(outDir, { recursive: true });

const amxd = readFileSync(join(here, '..', 'dist', 'Spektra Alien.amxd'));
const device = JSON.parse(amxd.subarray(amxd.indexOf('{')).toString('utf8').replace(/\0+$/, ''));
const v8 = [];
(function walk(p) { for (const { box } of p.boxes) { if (box.maxclass === 'v8ui') v8.push(box); if (box.patcher) walk(box.patcher); } })(device.patcher);
const built = readFileSync(join(here, '..', 'dist', 'spektra-alien.js'), 'utf8');
if (v8.length !== 2 || v8.some((b) => b.textfile.text !== built || b.filename !== 'spektra-alien.js')) throw new Error('embedded v8ui scripts do not match dist/spektra-alien.js');
writeFileSync(join(here, 'out', 'embedded.js'), 'window.EMBEDDED = ' + JSON.stringify(v8[0].textfile.text) + ';\n');

const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync);
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${join(tmpdir(), 'alien-dev-' + process.pid)}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map(); const errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 940, height: 700, deviceScaleFactor: 2, mobile: false });
const page = pathToFileURL(join(here, 'test-device.html')).href;
const NAMES = ['classic', 'dome', 'terrain', 'signal', 'glyph', 'bloom'];
const shots = [];
for (const theme of ['dark', 'light']) {
  for (let s = 0; s < NAMES.length; s++) {
    await send('Page.navigate', { url: `${page}?skin=${s}&theme=${theme}&avg=0&hover=0.3,0.5&freezeAt=2` });
    await sleep(3500);
    for (const [view, clip] of [['inline', { x: 10, y: 10, width: 344, height: 161 }], ['big', { x: 10, y: 181, width: 900, height: 500 }]]) {
      const res = await send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 2 } });
      const f = join(outDir, `device-${s}-${NAMES[s]}-${view}-${theme}.png`);
      writeFileSync(f, Buffer.from(res.result.data, 'base64')); shots.push(f);
    }
  }
}
ws.close(); chrome.kill();
console.log(JSON.stringify({ embeddedChars: built.length, v8uiBoxes: v8.length, shots: shots.length, outDir, errors }, null, 2));
if (errors.length) process.exit(1);
