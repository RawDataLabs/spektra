// Makes the zip of a release in release/ (git-ignored) from built devices.
// usage: node tools/package-release.mjs v1.4.1 | alien-v1.1.0
// Fails when the tag's version is not the version written in the built devices.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tag = process.argv[2] || '';
const m = /^(alien-)?v(\d+\.\d+\.\d+)$/.exec(tag);
if (!m) throw new Error(`"${tag}" is not a release tag (v1.2.3 or alien-v1.1.0)`);
const [, alien, version] = m;
const { dir, devices, scripts, zip } = alien
  ? { dir: 'experiments/alien-skins/dist', devices: ['Spektra Alien'], scripts: ['spektra-alien.js'], zip: `Spektra-Alien-${version}.zip` }
  : { dir: 'devices', devices: ['Spektra', 'Spektra Pump', 'Spektra XenoPineal'], scripts: ['spektra.js', 'spektra-groups.js', 'spektra-pump.js', 'spektra-xenopineal.js', 'spektra-xenopineal-lanes.js'], zip: `Spektra-${version}.zip` };

for (const name of devices) {
  const raw = readFileSync(join(root, dir, `${name}.amxd`));
  const { description } = JSON.parse(raw.subarray(raw.indexOf('{')).toString('utf8').replace(/\0+$/, '')).patcher;
  if (!description.startsWith(`${name} ${version}:`)) throw new Error(`${name}.amxd says "${description.split(':')[0]}", the tag says ${version}`);
}
const out = join(root, 'release', zip);
mkdirSync(dirname(out), { recursive: true });
rmSync(out, { force: true });
const files = [...devices.map((d) => `${d}.amxd`), ...scripts].map((f) => join(root, dir, f));
execFileSync('zip', ['-X', '-j', '-q', out, ...files, join(root, 'LICENSE')]);
console.log(out);
