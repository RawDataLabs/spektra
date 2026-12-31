// Serves site/ under /spektra/ (as GitHub Pages does) and opens every page in headless Chrome
// at desktop and phone width. Fails on console errors, failed requests, pages wider than the
// phone, and links, anchors, images or downloads that don't exist. Links to files in the
// repository on GitHub are checked against the working tree, or against the tag they name if it's
// an older version. Other sites are not contacted.
// usage: node tools/check-site.mjs [--shots <folder>]
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { closeChrome } from './close-chrome.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), site = join(root, 'site');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const git = (...args) => { try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 }); } catch { return null; } };
const shots = process.argv[2] === '--shots' ? process.argv[3] : null;
if (shots) mkdirSync(shots, { recursive: true });
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.mid': 'audio/midi', '.js': 'text/javascript' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const resolveFile = (path) => {   // URL path -> file in site/, or null
  if (!path.startsWith('/spektra/')) return null;
  const file = join(site, decodeURIComponent(path.slice('/spektra/'.length)));
  if (!file.startsWith(site) || !existsSync(file)) return null;
  if (!statSync(file).isDirectory()) return file;
  return existsSync(join(file, 'index.html')) ? join(file, 'index.html') : null;
};
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  const file = resolveFile(pathname);
  if (!file) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!CHROME) throw new Error('No Chrome/Chromium found');
const debugPort = 9800 + Math.floor(Math.random() * 500), profile = join(tmpdir(), `spektra-site-${process.pid}`);
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const problems = [], external = new Set();
let pages = 0, links = 0;
try {
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((t) => t.type === 'page'); } catch {}
  }
  if (!target) throw new Error('Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0, where = '', loaded = () => {};
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data), p = m.params;
    if (m.id) { pending.get(m.id)?.(m.result); pending.delete(m.id); }
    if (m.method === 'Page.loadEventFired') loaded();
    if (m.method === 'Runtime.exceptionThrown') problems.push(`${where}: ${p.exceptionDetails.exception?.description || p.exceptionDetails.text}`);
    if (m.method === 'Runtime.consoleAPICalled' && p.type === 'error') problems.push(`${where}: console error ${p.args.map((a) => a.value ?? a.description).join(' ')}`);
    if (m.method === 'Log.entryAdded' && p.entry.level === 'error') problems.push(`${where}: ${p.entry.text} ${p.entry.url || ''}`);
    if (m.method === 'Network.requestWillBeSent' && /^https?:/.test(p.request.url) && !p.request.url.startsWith(origin)) problems.push(`${where}: loads ${p.request.url} from another site`);
  });
  const send = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  for (const d of ['Runtime', 'Page', 'Log', 'Network']) await send(`${d}.enable`);

  const files = readdirSync(site, { recursive: true }).filter((f) => f.endsWith('.html')).sort();
  const ids = new Map(), found = [];
  for (const file of files) {
    const url = `${origin}/spektra/${file}`;
    for (const [name, width, height, mobile] of [['desktop', 1280, 900, false], ['phone', 390, 844, true]]) {
      where = `${file} (${name})`;
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
      await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
      const done = new Promise((r) => { loaded = r; });
      await send('Page.navigate', { url });
      if (await Promise.race([done.then(() => true), sleep(20000)]) !== true) problems.push(`${where}: did not load`);
      await sleep(1200);
      const r = await evaluate(`({
        width: document.documentElement.scrollWidth, layout: document.documentElement.clientWidth,
        ids: [...document.querySelectorAll('[id],a[name]')].map((e) => e.id || e.name),
        broken: [...document.images].filter((i) => i.complete && !i.naturalWidth).map((i) => i.src),
        links: [...document.querySelectorAll('a[href],link[href],[src]')].map((e) => e.href || e.src).filter((u) => typeof u === 'string'),
        title: document.title })`);
      pages++;
      ids.set(file, new Set(r.ids));
      if (!r.title) problems.push(`${where}: no title`);
      if (mobile && r.width > r.layout) problems.push(`${where}: ${r.width}px wide on a ${r.layout}px page`);
      for (const b of r.broken) problems.push(`${where}: broken image ${b}`);
      for (const l of r.links) found.push([where, l]);
      if (shots) writeFileSync(join(shots, `${file.replaceAll('/', '_').replace('.html', '')}-${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }
  }
  const slugs = (md) => new Set(md.split('\n').filter((l) => /^#+ /.test(l))
    .map((l) => l.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/ /g, '-')));
  for (const [from, link] of found) {
    if (/^(data|blob|javascript|mailto):/.test(link)) continue;
    links++;
    const u = new URL(link), anchor = decodeURIComponent(u.hash.slice(1));
    if (u.origin === origin) {
      const file = resolveFile(u.pathname);
      if (!file) problems.push(`${from}: dead link ${u.pathname}`);
      else if (anchor && file.endsWith('.html') && !ids.get(relative(site, file)).has(anchor)) problems.push(`${from}: no anchor ${u.pathname}#${anchor}`);
      continue;
    }
    const repo = /^\/RawDataLabs\/spektra\/(?:blob|tree)\/([^/]+)\/(.+)$/.exec(u.pathname);
    if (u.host === 'github.com' && repo) {
      // A frozen guide links to its own version's tag, where files can differ from today's. CI's shallow clone has no tags.
      const [, ref, path] = repo, old = /^v\d/.test(ref) && ref !== `v${version}`;
      if (old && git('rev-parse', '-q', '--verify', `refs/tags/${ref}`) === null) { external.add(link); continue; }
      const file = join(root, decodeURIComponent(path));
      const text = old ? git('show', `${ref}:${decodeURIComponent(path)}`) : !existsSync(file) ? null : anchor ? readFileSync(file, 'utf8') : '';
      if (text === null) problems.push(`${from}: not in the repository${old ? ` at ${ref}` : ''}: ${path}`);
      else if (anchor && !slugs(text).has(anchor)) problems.push(`${from}: no heading ${path}#${anchor}`);
    } else external.add(link);
  }
  ws.close();
} finally {
  server.close(); server.closeAllConnections();
  await closeChrome(chrome, profile);
}
console.log(`${pages} page views, ${links} links checked, ${external.size} links to other sites not checked`);
for (const p of new Set(problems)) console.log(`✗ ${p}`);
if (problems.length) process.exit(1);
console.log('OK: site works under /spektra/');
