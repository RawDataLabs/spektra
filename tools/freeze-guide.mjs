// Copies site/guide/ to site/v<version>/guide/, so a release keeps the guide it shipped with.
// usage: node tools/freeze-guide.mjs <version> [--force]
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [version, flag] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('usage: node tools/freeze-guide.mjs <x.y.z> [--force]');
const from = join(root, 'site/guide'), to = join(root, `site/v${version}/guide`);
if (existsSync(to) && flag !== '--force') throw new Error(`${to} exists; published guides stay as they are (--force to replace)`);
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });

for (const file of [...readdirSync(to), ...readdirSync(join(to, 'mockup')).map((f) => `mockup/${f}`)].filter((f) => f.endsWith('.html'))) {
  let html = readFileSync(join(to, file), 'utf8');
  if (!html.includes(`releases/index.html#v${version}`)) throw new Error(`${file}: the bar doesn't name release ${version}`);
  const up = file.startsWith('mockup/') ? '../../' : '../';   // links that leave the guide go one level higher
  html = html.replaceAll(`href="${up}`, `href="../${up}`)
    .replace('</nav>\n', `<span>Frozen copy · <a href="../${up}guide/${file}">current version</a></span>\n</nav>\n`)
    .replaceAll('/spektra/blob/main/', `/spektra/blob/v${version}/`);
  writeFileSync(join(to, file), html);
}
console.log(`froze site/guide as site/v${version}/guide`);
