// Loads the portable Groups scripts (plain scripts, as v8ui would) into one sandbox.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export function loadGroups() {
  const ctx = vm.createContext({ Math, Float64Array, Float32Array, Array, Object, Infinity, isNaN, console });
  for (const f of ['src/shared/group-core.js', 'src/shared/group-store.js', 'experiments/mockups/groups/fake-psy.js']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
      .replace(/^var (SpektraGroup|SpektraStore|FakePsy) =/m, 'globalThis.$1 =');
    vm.runInContext(src, ctx, { filename: f });
  }
  return { G: ctx.SpektraGroup, S: ctx.SpektraStore, F: ctx.FakePsy };
}
