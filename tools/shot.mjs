// Headless screenshot + console-error check for site/guide/mockup/analyzer.html via the
// Chrome DevTools Protocol (no npm deps; Node 22 global WebSocket).
// usage: node tools/shot.mjs <outdir> [variant ...] [--page site/guide/mockup/groups.html --w 1460 --h 600 --query "big=1&demo=1" --prefix spektra-mockup --wait 4200]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { closeChrome } from './close-chrome.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), opt = { page: 'site/guide/mockup/analyzer.html', w: 1460, h: 600, query: 'big=1&demo=1', prefix: 'spektra-mockup', wait: 4200 };
const pos = [];
for (let i = 0; i < args.length; i++) { if (args[i].startsWith('--')) opt[args[i].slice(2)] = args[++i]; else pos.push(args[i]); }
const outDir = resolve(pos[0] || join(root, 'site/guide/images'));
const variants = pos.slice(1).length ? pos.slice(1) : ['dark', 'mid', 'light'];
const CHROME = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].find(existsSync);
if (!CHROME) throw new Error('No Chrome/Chromium found');
mkdirSync(outDir, { recursive: true });

const port = 9300 + Math.floor(Math.random() * 500);
const profile = join(tmpdir(), 'spektra-shot-' + process.pid);
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-device-scale-factor=2', 'about:blank'],
  { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const shots = [], errors = [];
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch {}
  }
  if (!target) throw new Error('Chrome did not start');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: +opt.w, height: +opt.h, deviceScaleFactor: 2, mobile: false });
  const page = pathToFileURL(join(root, opt.page)).href;
  for (const v of variants) {
    await send('Page.navigate', { url: `${page}?variant=${v}&${opt.query}` });
    await sleep(+opt.wait);
    const res = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(outDir, `${opt.prefix}-${v}.png`);
    writeFileSync(file, Buffer.from(res.result.data, 'base64'));
    shots.push(file);
  }
  ws.close();
} finally {
  await closeChrome(chrome, profile);
}
console.log(JSON.stringify({ shots, errors }, null, 2));
if (errors.length) process.exit(1);
