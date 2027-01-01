// Finds a device source by file name in src/shared, src/spektra, src/pump or src/alien (+ skins).
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function srcPath(file) {
  for (const dir of ['shared', 'spektra', 'pump', 'alien', 'alien/skins']) {
    const p = fileURLToPath(new URL(`../../src/${dir}/${file}`, import.meta.url));
    if (existsSync(p)) return p;
  }
  throw new Error(`no source named ${file} in src/`);
}
export const readSrc = (file) => readFileSync(srcPath(file), 'utf8');
// The patcher inside a built .amxd (devices/ by default).
export function readPatch(name, dir = fileURLToPath(new URL('../../devices', import.meta.url))) {
  const raw = readFileSync(`${dir}/${name}.amxd`);
  return JSON.parse(raw.subarray(raw.indexOf('{')).toString('utf8').replace(/\0+$/, ''));
}
