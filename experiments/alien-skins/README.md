# Spektra Alien 1.1.0 (experimental)

Spektra's analyzer with five animated displays (Dome, Terrain, Signal, Glyph and Bloom) next to the classic one. [Try them in the browser](https://rawdatalabs.github.io/spektra/alien/).

It has its own version line and is **not** a newer Spektra. It's built on the 0.9 prototype with the 0.9.1 stereo fix, so it has:

- no Groups, no *What to fix* and no Spektra Pump support;
- none of the fixes made since;
- only offline checks. It hasn't been confirmed in Ableton Live by us.

It needs Live 12 Suite with Max 9. Download it from the [alien-v1.1.0 pre-release](https://github.com/RawDataLabs/spektra/releases/tag/alien-v1.1.0) and keep `Spektra Alien.amxd` and `spektra-alien.js` in the same folder.

## Build

```sh
npm run build:alien                                              # dist/ and build/out/ (not committed)
npm run setup:validator                                          # once
python3 experiments/alien-skins/build/validate_alien.py          # Python 3.12 or later
node experiments/alien-skins/build/test-device.mjs               # needs Google Chrome
```

`index.html` is the browser preview; `skins/`, `kit.js` and `analyzer.js` are its parts. `build/base/` holds the 0.9.0 device that the build starts from.
