import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { closeChrome } from '../tools/close-chrome.mjs';

test('a Chrome profile that cannot be deleted does not hide the error before it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'spektra-close-')), profile = join(dir, 'profile');
  mkdirSync(profile); writeFileSync(join(profile, 'x'), '');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  t.after(() => { chmodSync(profile, 0o700); rmSync(dir, { recursive: true }); });
  t.mock.method(console, 'warn', () => {});
  chmodSync(profile, 0o500);
  await assert.rejects(async () => {
    try { throw new Error('dead link'); } finally { await closeChrome(child, profile, 2); }
  }, /dead link/);
  assert.equal(child.signalCode, 'SIGTERM');
  assert.ok(existsSync(profile));
  assert.equal(console.warn.mock.callCount(), 1);
});
