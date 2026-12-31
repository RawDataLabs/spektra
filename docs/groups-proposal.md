# Spektra 1.0: making kick, bass and highs work together (psy / techno pump)

Status (updated 30 Dec 2026): **built, as Spektra 1.0, now 1.1.1** (`devices/`). The rest of this document is the original proposal of 27 Dec 2026, kept as written. Checked against `src/shared/group-core.js`, `group-ui.js`, `group-store.js`, `pump-ui.js`, `pump.genexpr` and the changelog up to 1.1.1:

- **Built:**
  - Groups A–D.
  - Groove Lens (G1).
  - Clash card with an EQ-cut suggestion (G2), plus a TIME-FREQ view (1.1.0).
  - Pitch / tuning check with a **Key** control (G3). Since 1.1.0 the kick's note is the settled tail of a pitch curve (Waveforms › PITCH), or "still falling".
  - Handover phase and waveform cross-correlation (G4), plus a 2nd-harmonic row (1.0.6).
  - MONO BELOW 120 Hz (G5).
  - Sections, the last 32 bars per track with clearance under the lead (G6).
  - The beat-phase (`plugphasor~`) folding and shared registry.
  - **Spektra Pump**: Sub/Low/Full band, Depth, Mix, presets Psy roll, Psy tight, Techno pump, Rumble swell, Hat breathe, Pad duck, *Fit to groove*, Grid or Follow.
- **Changed from the proposal:**
  - No roles: you pick any LEAD and COMPARE pair, and a correlation matrix covers every pair.
  - G4 uses the beat-averaged waveforms instead of 50 ms snippets.
  - Members publish into their own `---spektra_pub` buffer and find each other through `Dict spektra_groups` (not one global buffer per role).
  - Pump's Follow uses the followed track's *average* hit position from its Spektra, not its audio.
  - 1.0.5 adds measured "Sum vs parts", the shortest signed phase shift (withheld when the notes differ or a waveform varies), a "Repeats?" check, and "—" for an unreliable pitch.
  - 1.0.6 adds a per-16th note reader ("F1 / G♯1 (changes)", "mostly F1"), octave-apart phase checks at the shared frequency, every transition in the beat ("Transitions"), and the labels *stereo corr*, *S/M*, *envelope r*, *wave r*.
  - 1.1.0 adds the kick's pitch over time, an "Attack / click" row from full-rate audio, and Clash › TIME-FREQ; the matrix and Pair card share one envelope r.
  - 1.1.1 changes the display only: PITCH, TIME-FREQ and WAVE count from the lead's hit, and withheld phase advice is grey "n/a" instead of green.
- **Not built:**
  - A Pump trigger from another track's audio (`live.routing`) and an optional lookahead.
  - Dual curves on one spectrum, and LUFS (see *Known limitations* in the [reference](reference.md#known-limitations)).
- **Not yet confirmed in Live:** the 1.0.5–1.1.1 changes were tested in Node, synthetic runs and renders only. The small-view flicker is confirmed in Live and still open in 1.2.3.
- **Analysis gaps:** gaps 1–9 found in 1.0.4 are fixed according to re-runs on the 1.1.1 code. What is left (short low bass notes get no pitch, short changing notes read "—", a +10 c bias on slow-settling kicks, and phase only at the note and its 2nd harmonic) is listed in `site/guide/kick-bass.html`, section 13.

## 1. What Spektra 0.9 does today

Spektra 0.9 is a **measuring instrument**. You put it on a track, and it shows what that track sounds like. It never changes the sound: audio passes straight through.

| You see | What it tells you |
|---|---|
| Filled curve | How loud each frequency is, from 20 Hz to 20 kHz. The 4.5 dB/oct slope makes a balanced mix look roughly flat, so humps and holes stand out. |
| Thin line above it (peak hold) | The loudest the track got recently at each frequency. It falls 10 dB per second; click to reset. |
| Dashed ghost (Freeze) | A snapshot to compare against, e.g. before and after an EQ move. |
| Hover readout | Frequency, level and **note name**, e.g. "F1 +5c". Useful for tuning a kick tail to the track's key. |
| St / L / R / M / S | Which part of the stereo image you look at. **S** (Side) should be near-empty below ~120 Hz on a club mix. |
| L/R meters | Sample peak and RMS loudness per channel. |
| Corr bar | Stereo correlation: +1 is mono, 0 is wide, below 0 means phase trouble (bass disappears on mono club systems). |

The limit of 0.9: each instance only sees its own track. The things that make psy and techno groove are **relationships between tracks**: kick vs bass in time, kick vs bass in frequency, and the pump the kick imposes on everything else. 0.9 can't show any of them.

## 2. What the research says (patterns worth building around)

### Psytrance: the rolling bass (K-B-B-B)
- The kick plays the first 16th of every beat, and the bass plays the other three. **They take turns: never two low-end hits at once** ([WTF Plugins](https://wtfplugins.com/en/learn/how-to-make-psytrance-bass/), [Myloops](https://www.myloops.net/how-to-make-a-psytrance-rolling-bassline)).
- At 145 BPM a 16th is ~103 ms. Each bass note must finish before the next starts, and **the kick's sub tail must have decayed before the first bass note**, or you get "phase soup". Overlapping the kick tail by even 20 ms collapses the groove.
- **The kick tail is tuned to the root of the track, and the bass plays the same root.** A different note produces a low-end clash on every beat.
- There are three ways to make them share the low end:
  - a short, light sidechain duck (2–4 dB, fully recovered before the next 16th)
  - **phase-aligning** the bass cycle with the kick tail so they add up instead of cancelling
  - a static notch on the bass at the kick's fundamental (often 50–80 Hz).

### Techno: the pump and the rumble
- **Pump:** fast attack (0.1–5 ms), with the release set by tempo (60 000 / BPM as a baseline). The level should be **75–90% recovered just before the next kick** ([Erik Ammann](https://erikammann.com/articles/sidechain-compression-dynamic-ducking-groove-clarity-mixing)).
- **Rumble:** send the kick to a 100%-wet reverb, distort it, then band-limit it to roughly 30–200 Hz. Sidechain it to the dry kick so it ducks on every hit and swells back in between. Often it *is* the bassline ([Sample Agency](https://sample.agency/blogs/news/how-to-make-a-rumble-kick), [Myloops](https://www.myloops.net/creating-techno-kick-rumbles)).
- **Multiband ducking:** duck only the sub band of the bass (<110–140 Hz) and leave its mids/character untouched. Modern shapers (Kickstart 2, VolumeShaper, Duck) work this way and show the kick and bass waveforms overlaid so you can draw the duck to fit ([Born Creative](https://borncreativeaudio.com/blog/best-sidechain-plugins), [Ringmod](https://ringmodsidechain.com/blog/sidechaining-complete-guide-2026)).
- **Highs and space:** sidechain reverb/delay **returns** separately (4–7 dB, 200–300 ms). Duck pads gently. Automate the pump depth to 0 in breakdowns and ramp it back 2 bars before the drop ([Myloops trance sidechain](https://www.myloops.net/sidechain-compression-techniques-for-trance)).

### Shared low-end hygiene
- Decide who owns the sub (one element owns roughly 50–80 Hz, the other sits just above), and keep everything **mono below ~120 Hz**.
- High-pass every non-bass track out of the low end, and check phase between kick and bass ([MusicProductionWiki](https://musicproductionwiki.com/articles/how-to-mix-kick-and-bass)).

**Takeaway:** every one of these rules is *measurable*. They are about timing within a 16th, energy in a frequency band, pitch, phase and stereo width.

## 3. Proposed 1.0: Spektra Groups

Each Spektra instance gets two new settings:

- **Group:** A / B / C / D.
- **Role:** Kick · Bass · Highs · Atmos · Other (this matches the Set layout: kicks, bass, highs, atmospherics and other tracks on separate tracks).

**Mockup:** `site/guide/mockup/groups.html`. It runs the real analysis code (`src/shared/group-core.js`, 7 tests in `tests/group.test.mjs`) on a synthetic 145 BPM psy mix in F. The renderers are the same mgraphics code that the device will use.

Every instance in a group publishes what it measures, and **any instance can switch its display to "Group view"**. You'd typically use the one on the Drum/Bass group track or the master.

### Analysis features (read-only; safe, fast to build)

| # | Feature | What you see | Rule it checks |
|---|---|---|---|
| **G1** | **Groove Lens** (beat-folded envelopes) | One beat (or bar) drawn left to right as 16 slots, with one coloured lane per role (Kick, Bass, Highs…). This is the level over time, averaged over the last N bars. K-B-B-B becomes visible as four bumps. | Overlap between the kick tail and the first bass note (ms and dB). Duck depth and **% recovered before the next 16th** (target 75–90%). |
| **G2** | **Low-end clash map** | Kick spectrum vs bass spectrum, *time-gated to the moment the kick hits*, with the overlap shaded. | Suggests a notch: "Bass: −3 dB @ 58 Hz, Q 5". |
| **G3** | **Tuning check** | Kick tail pitch and bass fundamental as note names, plus the track key you set. | "Kick F1 +4c · Bass F1 −2c ✓", or a warning with the cents difference. |
| **G4** | **Handover phase** | Kick-tail vs bass-head alignment in the sub band (cross-correlation). | "Bass lags 1.8 ms. Try polarity flip / +1.8 ms delay". |
| **G5** | **Mono sub check** | Side energy and correlation **below 120 Hz** per role. | Flags any role with stereo sub. |
| **G6** | **Section pump meter** | Pump depth per bar over the arrangement, shown as a strip. | Shows whether the breakdown really breathes and the drop pumps 1–2 dB harder. |

### Processing companion (optional, a separate device: **Spektra Pump**)
A tempo-synced, multiband volume shaper that lives on Bass / Rumble / Highs / returns:

- Ducks **only the band you choose** (e.g. <120 Hz on the bass, or the whole band on a reverb return), with a curve drawn per 16th.
- Presets: *Psy roll* (short 2–4 dB sub-only duck), *Techno pump*, *Rumble swell*, *Hat breathe*.
- Triggers either from **the grid** (perfect for four-to-the-floor) or from **the Kick instance's detected hits**, for off-grid kicks.
- A "fit" button reads Groove Lens and sets the release so recovery lands at ~85% before the next 16th.
- Zero latency in grid mode. No lookahead unless you enable it.

## 4. How it works inside Max for Live (and the traps)

```mermaid
flowchart LR
  K[Spektra · Kick track] --> PUB
  B[Spektra · Bass track] --> PUB
  H[Spektra · Highs track] --> PUB
  PUB[(Group store: global buffer~ per role)] --> V[Group view on any instance]
  PH[plugphasor~ / plugsync~ beat clock] --> K & B & H
  V --> PUMP[Spektra Pump · bass/rumble/returns]
```

- **Trap 1: tracks don't share a sample clock.** Live processes tracks on parallel threads. `send~`/`receive~` between devices "can introduce a delay of varying lengths" ([send~ reference](https://docs.cycling74.com/max8/refpages/send~)). Naively comparing the kick track's audio with the bass track's audio would show fake overlaps and fake phase offsets.
  **Fix:** each instance stamps its own analysis with **musical time**. `plugphasor~` gives a sample-accurate beat ramp, and `plugsync~` gives the bar/beat count. Each instance folds its measurements into "slot 0–63 of the bar" locally, and publishes only those small results to a **global** `buffer~` (names *without* `---` are shared by every device in the Set). The group view lines up kick and bass by bar position, not by arrival time, so thread order doesn't matter.
- **Trap 2: latency.** Live delay-compensates tracks, so beat positions line up at the output. A latency-inducing plug-in placed *after* Spektra on one track would shift it. Rule: put Spektra last on each track.
- **Trap 3: phase (G4)** needs a short **audio** snippet, not just envelopes. Each instance keeps a 50 ms sub-band snippet around each kick position, stamped with beat phase, and the group view cross-correlates snippets with matching stamps. This is the riskiest feature, so it should come last.
- **Sidechain alternative for Spektra Pump:** `live.routing` can pull audio from another track (one port per device, [reference](https://docs.cycling74.com/reference/live.routing)). That allows a true audio-triggered mode without our own message bus. Its timing in Live 12 needs testing.
- **Cost:** only the instance showing Group view draws. The others publish a few hundred numbers per bar, which is negligible next to the FFT already running.

## 5. Suggested build order

1. **Group/Role + Groove Lens (G1) + Tuning check (G3) + Mono sub (G5).** This proves the beat-stamped group store and gives the biggest "aha" for psy/techno.
2. **Clash map (G2) + section pump meter (G6).**
3. **Spektra Pump** (grid-triggered first, kick-triggered second).
4. **Handover phase (G4).**
