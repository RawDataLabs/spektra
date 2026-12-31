// Headless Chrome: screenshots of every alien skin (inline + big, dark + light big),
// console-error check, and per-skin frame-time bench at big-view size.
// usage: node experiments/alien-skins/tools/shoot.mjs <outdir>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(process.argv[2] || join(here, 'screenshots'));
const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync);
if (!CHROME) throw new Error('No Chrome/Chromium found');
mkdirSync(outDir, { recursive: true });

const port = 9300 + Math.floor(Math.random() * 500);
const profile = join(tmpdir(), 'alien-shot-' + process.pid);
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {}
}
if (!target) { chrome.kill(); throw new Error('Chrome did not start'); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map(); const errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
const rect = (sel) => evalJs(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.left + scrollX, y: b.top + scrollY, width: b.width, height: b.height }; })()`);
const shot = async (file, clip) => {
  const res = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, ...(clip ? { clip: { ...clip, scale: 2 } } : {}) });
  writeFileSync(join(outDir, file), Buffer.from(res.result.data, 'base64'));
  return join(outDir, file);
};

await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1460, height: 1250, deviceScaleFactor: 2, mobile: false });
const page = pathToFileURL(join(here, 'index.html')).href;
const shots = [];
const skins = ['bloom', 'glyphs', 'radar', 'terrain', 'crt'];

// dark: gallery + per-skin inline/big (demo hover in big view, freeze ghost after 3 s)
await send('Page.navigate', { url: `${page}?theme=dark&hover=0.27,0.5&freezeAt=2.5&skin=radar` });
await sleep(5000);
shots.push(await shot('gallery-dark.png'));
for (const s of skins) {
  await evalJs(`__select(${JSON.stringify(s)})`);
  await sleep(1800);
  shots.push(await shot(`${s}-big-dark.png`, await rect('#big')));
  shots.push(await shot(`${s}-inline-dark.png`, await rect('#inline-' + s)));
}
// light theme big + inline
await evalJs(`__setTheme("light")`);
for (const s of skins) {
  await evalJs(`__select(${JSON.stringify(s)})`);
  await sleep(1200);
  shots.push(await shot(`${s}-big-light.png`, await rect('#big')));
  shots.push(await shot(`${s}-inline-light.png`, await rect('#inline-' + s)));
}
await evalJs(`__setTheme("mid")`); await sleep(1200);
shots.push(await shot('gallery-mid.png'));

// bench at big-view size (900×500, dpr 1) and inline size (452×169)
const bench = [];
for (const s of skins) {
  bench.push(await evalJs(`__bench(${JSON.stringify(s)}, 150, 900, 500)`));
  bench.push(await evalJs(`__bench(${JSON.stringify(s)}, 150, 452, 169)`));
}
ws.close(); chrome.kill();
writeFileSync(join(outDir, 'bench.json'), JSON.stringify(bench, null, 2));
console.log(JSON.stringify({ shots: shots.length, outDir, errors, bench }, null, 2));
if (errors.length) process.exit(1);
