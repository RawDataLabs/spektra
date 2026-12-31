import { rmSync } from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stops Chrome and deletes its temporary profile. Never throws, so it can't hide the caller's
// result or error: Chrome's child processes can outlive it and keep writing to the profile.
export async function closeChrome(chrome, profile, tries = 10) {
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const gone = new Promise((r) => chrome.once('exit', r));
    chrome.kill();
    await Promise.race([gone, sleep(5000)]);
  }
  for (let i = 1; ; i++) {
    try { return rmSync(profile, { recursive: true, force: true }); } catch (e) {
      if (i >= tries) return console.warn(`Left a temporary Chrome profile behind (${e.code}): ${profile}`);
    }
    await sleep(300);
  }
}
