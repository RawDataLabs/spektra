# Developing Spektra

## Layout

```
devices/                 latest built devices + fallback scripts (generated, committed)
src/spektra/
  spektra.js             v8ui analyzer + renderer + group publisher
  group-ui.js            Group window + compact group view (mgraphics)
  counter.genexpr        gen~ write-head counter
src/pump/
  pump-ui.js             Spektra Pump curve editor (mgraphics)
  pump.genexpr           gen~ ducker (curve + LR4 crossover)
src/pedals/              Spektra XenoPineal (MIDI effect)
  patterns.js            genre patterns (from the guide) + the original lead / hats / stab lanes
  engine.js              the pedal chain, Arc, bar windows, Transform, MIDI files
  pack.js                the Spektra pack (kits, patterns, automation curves) and its loader
  core.js                the device core: parameters, the bar table, instrument scan, Live API writes
  common.js, pedals-ui.js, lanes-ui.js   drawing (shared with the browser mockup)
  pedal-skins.js         XenoPineal's four stompbox skins (Psychedelic, Tek Industrial, Rave Metal, New Age)
  device-ui.js           the v8ui glue: strip (owns the core) and window roles
src/shared/              used by the devices
  group-core.js          group analysis (publisher, pair, matrix, pitch, phase, xcorr, clash)
  group-store.js         group store: flat buffer layout + Dict registry
  group-glue.js          groupSource() for the views (Max only)
  render-gate.js         one redraw scheduler for every view (with the frame cap for animated skins)
  skin-theme.js          skin registry: the Classic palettes and the skins' colours, frames and Pump layers
src/alien/               AlienKit and the five analyzer skins (also used by the Spektra Alien preview and build)
tools/
  build-device.mjs       builds build/*.maxpat, devices/*.amxd and devices/*.js
  build-pages.mjs        builds the interactive pages in site/guide/mockup/ and site/alien/
  freeze-guide.mjs       copies site/guide/ to site/v<version>/guide/ at a release
  package-release.mjs    makes a release zip in release/
  check-site.mjs         checks every link and page of site/ under /spektra/
  shot.mjs               headless Chrome screenshots of the mockups
  render-devices.mjs     headless render of every skin through the scripts in devices/*.amxd
  setup-validator.sh     fetches Ableton's maxdevtools at a pinned commit
  validate_device.py     round-trip + structure validation of the three devices
tests/                   DSP, group analysis, publisher, Group window stability, Pump gen~ and UI, XenoPineal (engine, pack, core, mocked Live API)
experiments/alien-skins/ Spektra Alien: its own version line, base device and build
experiments/mockups/     sources of the interactive pages
site/                    the website (GitHub Pages)
build/                   generated patchers, readable JSON (not committed)
```

## Build and check

Node 22 or later. There are no npm dependencies.

```sh
npm run build            # devices/, build/ and the interactive pages
npm test                 # 185 tests; 2 mixed-version tests are skipped unless
                         # SPEKTRA_OLD=<folder with an older build's spektra.js> is set
npm run setup:validator  # once: fetches Ableton's maxdevtools (MIT) into maxdevtools/
npm run validate         # needs Python 3.12 or later
npm run check:site       # every link and page under /spektra/; needs Google Chrome
node tools/render-devices.mjs   # every skin through the built devices; needs Google Chrome
```

`SPEKTRA_DIST=<folder>` runs most tests against a built folder instead of the sources, e.g. `SPEKTRA_DIST="$PWD/devices" npm test`.

After changing anything in `src/`, run `npm run build` and commit `devices/` with it. The test workflow fails if they don't match.

## Make a release

1. Set `VERSION` in `tools/build-device.mjs`, then build, test and validate.
2. Add the version to `CHANGELOG.md`, `site/releases/index.html` and `.github/release-notes/v<version>.md`.
3. Update the version in the bar at the top of the guide pages, then run `node tools/freeze-guide.mjs <version>`. It refuses to overwrite an existing copy.
4. Commit, then push the tag `v<version>`. The release workflow checks that the tag matches the built devices, makes the zip and publishes it. The highest version is marked as latest. A tag `alien-v<version>` publishes Spektra Alien as a pre-release.

## Compatibility rules

- Parameter Long Names are how Live finds saved values: never rename them.
- The group buffer layout is additive. Append new data and raise the layout minor (header slot 9); never move existing fields. Devices with different versions share a Set through it.
- Version text appears in the device description, a comment in the patch and the *loaded* line in the Max Console.

## What the checks cover

The tests and the validator cover:

- **FFT:** a 1 kHz sine at 48 kHz peaks at 1 kHz (±1 bin) at ~0 dBFS for 2048 / 4096 / 8192 / 16384 points, in Stereo, L and Mid modes.
- **Channel modes:** Stereo equals the L/R power average, and Side of a mono signal is silent.
- **Slope** is 0 dB at 1 kHz and ±slope per octave.
- **Note names:** 440 Hz → `A4 +0c`, and cents/octaves are correct.
- **Smoothing** keeps a flat spectrum flat and widens a sine as the setting increases.
- **Averaging:** exponential averaging reaches 63% after one time constant, and Infinite is the running mean.
- **`.amxd` structure:** the file parses with Ableton's `maxdevtools` (`amxd_textconv`) as an *Audio Effect Device*, and its JSON matches the `.maxpat`.
- **Patch contents:**
  - every object class exists in Max
  - every patchline uses valid inlet/outlet indices
  - inlet/outlet counts match maxdevtools' object list
  - parameter long names are unique, with visibility and info text set
  - presentation rects are whole pixels inside the device area (540×169 for Spektra, 470×169 for Pump).
- **Renderer:** the exact device script renders both views with no console errors in headless Chrome through an mgraphics shim (see `site/guide/images/`).
- **Groups:**
  - pitch within 2 cents on a decaying sub sine
  - a long kick tail flagged as overlap, and a short one clean
  - a detuned bass flagged
  - handover phase following the bass start phase (180° shift measured)
  - a layered copy found as inverted and 2 ms late
  - a stereo pad sub flagged by track name
  - any pair, with a symmetric matrix and no roles
  - the suggested fixes turning every verdict OK
- **Publisher, end to end:** two simulated devices on two tracks publish through shared buffers and the Dict, with names, colours and order from a stub Live API. A third device discovers both, analyses them as *take turns*, and shares the pair selection. The publisher pauses while the transport is stopped.
- **Pump:** the `pump.genexpr` code is translated to JS and run:
  - Off is bit-exact
  - zero depth is magnitude-flat in every band
  - Sub ducks 40 Hz by the depth and leaves 2 kHz untouched; Low ducks 100 Hz and leaves 1 kHz untouched
  - Full band and Mix scale correctly
  - the curve follows the beat phase and the Follow offset

  The UI's breakpoint messages match the gen~ Params, and presets and saved state round-trip.
- **Both devices** pass the validator, including:
  - the parameter table with nested subpatcher keys
  - every `script show/hide` target existing
  - every send having a receive

What can only be checked in Live is in [live-checklist.md](live-checklist.md).
