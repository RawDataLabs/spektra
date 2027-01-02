# Changelog

## About the version numbers

**These versions were renumbered for the public release.** Before 1.2.3, Spektra existed only as private builds with higher numbers. 1.2.3 is the private 2.2.3 with different version text and nothing else changed.

| Private number | Public number |
|---|---|
| 2.0.0 (written "2.0") | 1.0.0 |
| 2.*x*.*y* | 1.*x*.*y* (2.0.5 → 1.0.5, 2.2.3 → 1.2.3) |
| 1.0.1 (early prototype) | 0.9.1 |
| 1.0 (early prototype) | 0.9.0 |

- 1.2.3 is the first version published as a download. The versions before it are listed for reference.
- Everything below uses the public numbers, including texts written before the renumbering.
- Parameter names, saved state and the data devices share with each other are the same as in the private 2.2.3, so Live Sets made with it should open as before.
- [Spektra Alien](experiments/alien-skins/README.md) has its own version line. It wasn't renumbered.

## 1.6.2

XenoPineal's buttons write again. [Download](https://github.com/RawDataLabs/spektra/releases/tag/v1.6.2) · [guide for this version](https://rawdatalabs.github.io/spektra/v1.6.2/guide/) · [known issues](docs/reference.md#known-issues-in-162)

- **Write clip, Write arrangement, Transform clip, Revert last write, Fill and Mutate** work: in 1.6.0 and 1.6.1 the buttons never reached the device's script. They also work from automation, a MIDI mapping or Push.
- **Loading a device keeps its settings.** In 1.6.0 and 1.6.1 each load flipped XenoPineal's Play (on), Thru (off) and footswitches, Spektra's Calm and Pump's on/off switch. Now they load as saved (Play off, Thru on for a new device).
- **Write clip with nothing selected** on the track writes a new clip: in the Session view into the first empty slot of the track (a new scene when every slot is full), in the Arrangement view over the loop, or at the insert marker.
- **Every action says what it did**, in the status line and a banner on the pedalboard and the Big View: what was written and where, or the error (also in the Max Console). [Troubleshooting](docs/reference.md#troubleshooting-nothing-happens-when-i-press-write).
- The validator rejects the two wiring mistakes behind this, and the tests press every button through the device's own patch, with a Live API mock that refuses calls from Max's scheduler thread.
- Parameters and saved state are unchanged: Live Sets from 1.6.1 open as before.

## 1.6.1

XenoPineal's Big View fixed. [Download](https://github.com/RawDataLabs/spektra/releases/tag/v1.6.1) · [guide for this version](https://rawdatalabs.github.io/spektra/v1.6.1/guide/) · [known issues](https://rawdatalabs.github.io/spektra/releases/#v1.6.1-issues)

- **XenoPineal's Big View** opens with the pedalboard and the lane stack drawn, on a fresh device and after reopening a Set, and follows the strip (kit changes, edits in either view). In 1.6.0 its views never drew (the scripts didn't initialise mgraphics) and read the device's state only once, so the window showed its patch objects. XenoPineal doesn't need Spektra on any track.
- Every floating window (XenoPineal's Big View, Spektra's Big View and Group window) opens in presentation, with only its display in it. XenoPineal's window keeps its size.
- The validator checks every floating window. Tests run the Big View the way the patch wires it: a fresh device, a Kit change before and after opening, a reopened Set, two devices on two tracks.
- Parameters and saved state are unchanged: Live Sets from 1.6.0 open as before.

## 1.6.0

Spektra XenoPineal, a third device. [Download](https://github.com/RawDataLabs/spektra/releases/tag/v1.6.0) · [guide for this version](https://rawdatalabs.github.io/spektra/v1.6.0/guide/) · [known issues](https://rawdatalabs.github.io/spektra/releases/#v1.6.0-issues)

- **Spektra XenoPineal**, a new MIDI effect ([reference](docs/reference.md#spektra-xenopineal)): nine chained pedals (Seed, Roll, Acid, Scale, Phase, Mutate, Fill, Chance, Arc) and the Trip expression pedal generate psy and tek patterns from the Spektra pack (10 kits, 8 automation curves) for the track the device sits on.
  - **Play** generates in time with Live: the script fills a one-bar-ahead table, a transport-synced metro plays it through makenote.
  - **Write clip** (selected clip: Replace or Merge; empty slot: a new 1–64 bar clip), **Write arrangement** (at sections or locators) and **Transform clip** (Scale, Acid, Chance as note probability, Mutate, Phase, Fill) write through documented Live Object Model calls; **Revert last write** undoes a write in one press.
  - Drum Rack aware: lanes map to pads by name, with a pad override; pitched lanes play in the set key on Simpler or synths.
  - Pedal knobs, footswitches, Trip, Play, Fill and Mutate are automatable, in Push banks. Big View window with the pedalboard and the lane stack.
  - Ten skins: four of its own that draw the pedals as stompboxes (Psychedelic, the default; Tek Industrial; Rave Metal; New Age), Classic and the five Spektra skins. Calm freezes them. Spektra and Spektra Pump keep their six skins and Classic as the default.
  - Clip-envelope automation is not included: the Live 12 API reference has no call for it.
- Tests for the pattern engine, the pack and the device core, with a dry run of every Live API write against a mocked Live Set. The validator and the headless render cover the third device.
- Guides: writing the layers top-down (lane roles, a lead cell against the bar, call and response, stabs, arps, bass moves) and automation arcs with section density, each with a lab. The main guide has a section on Spektra XenoPineal and the site a browser mockup of its display.
- Spektra and Spektra Pump are unchanged apart from the version. Live Sets from 1.5.1 open as before.

## 1.5.1

Spektra shows the latency of the devices placed before it. [Download](https://github.com/RawDataLabs/spektra/releases/tag/v1.5.1) · [guide for this version](https://rawdatalabs.github.io/spektra/v1.5.1/guide/) · [known issues](https://rawdatalabs.github.io/spektra/releases/#v1.5.1-issues)

- **Latency before Spektra.** A device that adds latency before Spektra, such as a Limiter with lookahead, can shift that track's timing readings.
  - The small view and Big View show *Latency before Spektra 6.0 ms*, in every skin. Hover it for the devices. Switched-off ones count too and are marked *(off)*.
  - The Group window marks the track with *+6.0 ms latency*. When the two compared tracks differ by more than 0.1 ms, a line next to the overlap, phase and delay advice says which track has the latency.
  - Readings and advice aren't corrected. Move devices that add latency after Spektra.
- **PHASE and PITCH say why there is no picture,** for each track: the pitch is still falling, the notes change, the waveform varies from beat to beat, or there is no steady note. When the band hides the note, they suggest BAND Sub. What to fix and Pair give the same reason.
- Without latency before Spektra, the displays look as in 1.5.0. Parameter names and saved state are unchanged. The shared buffer has one new block at the end, so 1.5.0 and 1.5.1 devices work in one group; the latency of a 1.5.0 device isn't shown.

## 1.5.0

Skins for Spektra and Spektra Pump. [Download](https://github.com/RawDataLabs/spektra/releases/tag/v1.5.0) · [guide for this version](https://rawdatalabs.github.io/spektra/v1.5.0/guide/) · [known issues](https://rawdatalabs.github.io/spektra/releases/#v1.5.0-issues)

- **Skin** (Spektra and Spektra Pump): Classic, or one of five animated displays: Dome, Terrain, Signal, Glyph and Bloom.
  - On Spektra the skin draws the spectrum, meters, badges and hover readout in the strip and in Big View. The Group window and the Grp view follow it with their colours and card frames; their layout and readings don't change.
  - On Spektra Pump it adds a moving layer under the curve. The curve, its points and the readings are drawn as before, on top.
  - Classic is the default and looks exactly as in 1.4.1.
- **Calm** stops a skin's animation: the display redraws only when something changes, as Classic does.
- Animated skins redraw at up to about 15 frames per second in the device strip and 30 in Big View, only while the view is shown. They keep moving while the transport is stopped; Calm stops that.
- **Spektra Pump:** *Fit to groove* is narrower, to make room for Skin and Calm.
- Analysis, Groups results and Pump's audio are the same as in 1.4.1. Parameter names, saved state and the shared buffer layout are compatible: Live Sets from 1.4.1 open with Classic, and 1.4.1 and 1.5.0 devices work in one group.

## 1.4.1

The Issue board, and a mono-sub check that only reports a real sub. [Download](https://github.com/RawDataLabs/spektra/releases/tag/v1.4.1) · [guide for this version](https://rawdatalabs.github.io/spektra/v1.4.1/guide/) · [known issues](https://rawdatalabs.github.io/spektra/releases/#v1.4.1-issues)

1.4.0 was not published; its changes are listed here.

- **Issue board (ISSUES, next to VIEWS).** It keeps what *What to fix* finds while the song plays, in place of the cards:
  - An issue is kept once it shows in 2 of the last 4 bars, stays in the order it was found and names its pair and band, or its track for the mono sub.
  - Each issue shows its status (OPEN, IMPROVING n/4, FIXED), the last 16 bars, the typical and worst value with the target, and a picture from its worst bar.
  - It counts as fixed after 4 judged bars in a row within target. Silence, Stop, another pair or band, or a missing track never count as clean. A fixed issue that comes back reopens the same entry, and stopping playback freezes the board.
  - Each issue has a device chain, folded to one line: stock devices first, Spektra last, track names instead of guessed instruments, and what not to expect. Nothing is inserted.
  - Issues are paged and one chain opens at a time, so everything fits at the smallest window. The board isn't saved with the Set and listens while the Group window is open.
- **Sub not mono only for a real sub.** The part below 120 Hz now has to be within 12 dB of the track's own level below 250 Hz. A track high-passed around 150 Hz let a little through the 120 Hz split and could read about −10 dB S/M. It now reads *has no sub*. A quiet track with a real wide sub is still caught.
- **No sub left counts as fixed.** When a *Sub not mono* track still plays but has nothing below 120 Hz, each bar counts as clean and the issue says *no sub left*. Before, the issue stayed open.
- **Wording:** a playing track with nothing in the selected band reads *has nothing below 120 Hz* (or *below 250 Hz*), not *is silent*. A handover phase over 60° that passes only because the lead's tail is quiet reads *PHASE quiet* and *phase doesn't matter now*, not a green angle or *in phase*. Numbers get a decimal when rounding would put them on the target.
- **Small view flicker:** fixed in 1.3.0, and no longer listed as a known issue.
- Overlap, tuning, phase and clash results are the same as in 1.3.0. Parameter names, saved state and the shared buffer layout are compatible: Live Sets from 1.3.0 open as before, and 1.3.0 and 1.4.1 devices work in one group.

**Known issue:** Overlap is also measured for parts that play together (two leads, a bass and an acid line) and can read long there without being a fault.

## 1.3.0

Wave and phase pictures, a card picker and corrected advice. [Download](https://github.com/RawDataLabs/spektra/releases/tag/v1.3.0) · [guide for this version](https://rawdatalabs.github.io/spektra/v1.3.0/guide/)

**Small view flicker:** fixed in this version. The small view no longer flickers when the mouse moves over it while Big View is closed.

- **Waveforms: WAVE | PHASE | PITCH, plus enlarge.**
  - WAVE draws the pair and their sum on one scale, shades the overlap and tints the stretches where they cancel. Enlarged, it adds a zoom around the handover, wave r against shift and one row per track.
  - PHASE draws two clean sines at the shared note with their sum, the angle and the shift. When phase advice is withheld it says why instead.
  - *Capture before* keeps a faint before picture for the same pair and band. *settling…* shows while the beat average is still moving.
- **VIEWS** switches the seven cards on and off, with the presets *Kick + bass*, *Mix check* and *Reset*. The remaining cards fill the window, and the choice is saved with the Live Set. Hidden cards' checks still reach *What to fix* and the header. Cards too small to read fold to their title bar.
- **Overlap advice:** Spektra Pump is no longer suggested when the bass starts after the kick's hit, where ducking can't help. The fix shapes the kick instead: a shorter decay, a Gate, or Shaper → Utility Gain. Pump is still offered for bass notes under the hit.
- **Shifts name Align Delay first**, placed before Spektra, then Track Delay.
- **Pump's crossover:** Band Sub and Low turn the bass's phase even without ducking. The phase advice and Pump's Band info text now say so.
- **2nd harmonic:** a pure sine with a short decay no longer gets a 2nd-harmonic prediction. In 1.2.3 its decay was read as a harmonic and the prediction was 60–65° wrong. A harmonic now has to be at least 6 dB above what the decay alone gives.
- **Display:** the WAVE badge includes the overlap it draws. *What to fix* keeps its fix lines with three problems at the default size, *Capture before* sits inside the card, and the matrix shows *0.0* instead of *+0.0* or *−0.0*.
- **Redraws:** moving the mouse no longer asks for extra redraws, and a mouse resting on a stopped view no longer keeps it drawing.
- Parameter names, saved state and the shared buffer layout are compatible: Live Sets from 1.2.3 open with every card on, and 1.2.3 and 1.3.0 devices work in one group.

This version was called 2.3.0 before the public release.

## 1.2.3

First public release. [Download](https://github.com/RawDataLabs/spektra/releases/tag/v1.2.3) · [guide for this version](https://rawdatalabs.github.io/spektra/v1.2.3/guide/) · [known issues](https://rawdatalabs.github.io/spektra/releases/#v1.2.3-issues)

**Still open:** the small view can flicker when the mouse moves over it while Big View is closed, on the last Spektra in a chain.

Three leftovers of 1.2.2's no-false-all-clear fix.

- **Captures belong to their band.** Switching BAND after a capture could show *✓ Tuning … (fixed)* with unchanged audio, since pair readings differ between Sub, Low and Full. In another band the pair checks now show no before value and no *✓ fixed*; captured rows read *not checked now (switch to Sub)*. The mono sub and headroom keep their comparison. The capture button names its band.
- **Tuning colour follows What to fix.** When tuning isn't judged (a waveform that varies from beat to beat), the header pill reads *TUNE n/a* in the neutral colour instead of green or red, and the Pair card's pitch row and the PITCH tab are neutral too.
- The strip's *Nothing found, partly checked* panel was drawn green under the neutral colour; it is now filled once, neutral.

## 1.2.2

No false all-clears in *What to fix*.

- **"Fixed" means fixed.** 1.2.1 showed any captured problem that was no longer listed as *✓ fixed*, including after just selecting another pair, when a track went silent, or when a check stopped being judged (waveform varies, phase withheld, layer rule). A captured problem is now *fixed* only when the same check is judged now, for the same pair or track, and is within target; otherwise it stays grey as *not checked now* with the reason.
- **Skipped checks are named.** Each check now reports whether it was judged, and why not. *Checked …* and the strip's *… OK* list only judged checks. When any pair check wasn't judged (a waveform that varies beat to beat, a silent track), the headline is *Nothing found in what was checked* with a PARTIAL chip, and the strip says *Nothing found, partly checked*: no green all-clear. *Mono sub on N tracks* counts only tracks that are playing and have a sub.
- The mono row shows its value and its before value in the same format (*+2 dB S/M (before +2 dB S/M)*).

## 1.2.1

Corrections to 1.2.0's *What to fix* advice.

- **Headroom is a reading, not a problem.** 1.2.0 listed it when its pre-fader estimate was above −3 dBFS, which raised false alarms: tracks with hot device output and lowered faders were flagged while the master was fine. It is now neutral text at the bottom of the card. It says it assumes faders at 0 dB and nothing after Spektra, and asks you to check the master's peak meter.
- **Level advice keeps the balance.** 1.2.0's "Utility Gain −N dB on the loudest source" didn't reach its target (one test case went from −1.1 to −1.7 dBFS, then suggested lowering the bass) and changed the kick/bass balance. Now: if the master reads too high, lower every track by the same N dB; the sum falls by exactly N.
- **One rule for wave r.** Polarity and delay advice, its colour and the WAVE pill now need |wave r| ≥ 0.5 (layers of one sound), the same rule What to fix uses. 1.2.0's Waveforms card advised *flip polarity + delay lead 9.6 ms* at r −0.21 while the handover was in phase.
- **Coverage.** What to fix and the strip say which pair the pair checks cover, that the mono check covers every track, and name other pairs over the clash limit in the matrix. 1.2.0 said *Nothing found* and *N tracks checked* while only one pair was checked.

## 1.2.0

*What to fix*, built on 1.1.2.

- **What to fix:** a new first tab in the Group window lists the group's problems worst first: overlap, tuning, handover phase, layers, clash, mono sub, headroom (headroom became a reading in 1.2.1). Each has its measured value, its target, and one fix using a stock Live 12 device and a setting (Utility, Track Delay, EQ Eight, DS Kick, Spektra Pump). Thresholds are Spektra's existing limits, and the fixes follow the guide's section 9. Nothing is listed when a reading isn't reliable.
- **Before/after:** *Capture before* stores the readings, then each row shows its before value and fixed problems are listed with before → now.
- **Headroom:** each track's sample peak, an estimate of the tracks' summed peak (labelled as an estimate: beat-averaged, mono, before faders, lower than the real peak) and the worst case if every peak met. It was flagged when the low estimate was above −3 dBFS, with the fix to turn the loudest source down (both withdrawn in 1.2.1). The overlap row says whether shortening the tail would also give peak back.
- **Grp strip:** shows the single top problem, one about its own track first.
- **Data:** each Spektra now also publishes its sample peak. The layout stays additive (minor 4, four floats appended), so 1.0.5–1.1.2 devices in the same Set keep working and are asked to update only for their peak.

## 1.1.2

Reduces redraws, to stop flicker in the small Spec view on the device. **It did not cure the flicker:** the small view can still flicker when the mouse moves over it while Big View is closed, on the last Spektra in a chain. Display only: the analysis, the shared buffer layout and its version are unchanged, so 1.1.1 devices in the same Set work as before.

- **Suspected cause:** too many redraws. This was inferred, and it wasn't the whole cause. What was known at the time:
  - The flicker appears in the small view only after several tracks have Spektra.
  - It stops while Big View is open, except while Big View is being resized.
- **What 1.1.1 did:** every Spektra had four views (small Spec, small Grp hidden underneath it at the same position, Big View window, Group window). Each one asked Max for a redraw 30 times a second whether or not it was shown, the window open or anything changed: about 120 requests a second per Spektra, 970 with 8. Resizing Big View rewrote the window's box on every 33 ms tick.
- **What changed:**
  - A view asks for redraws only while it is shown and something changed.
  - The hidden small view is out of presentation.
  - Closed windows are silent from load on.
  - Window resizes are applied once settled (at most every 400 ms during a drag) and always end at the final size.
  - Publishing has its own timer.
  - The small view fills its whole rectangle, corners included.
  - A failed theme read keeps the last good palette.
  - A drawing error drops one layer, not the frame.
  - The spectrum reads only the new samples each frame (it used to re-read the whole FFT window).
- **Diagnostic:** alt-click any Spektra view (or send `stats`) for one console line per view of that device: paints/s, redraw requests/s, paints without a request, paint times, errors, publishing time, and window state with resize writes.

## 1.1.1

Display fixes only; the analysis is unchanged.

- **Time axis:** PITCH, TIME-FREQ and WAVE now count from the lead's hit (*0 ms = Kick hit*), as their titles say. 1.1.0 counted from the lead's Sub peak, which comes up to ~75 ms after a slow kick's hit, so the hit read −73 ms and the card's *within 20 c after 168 ms* (counted from the onset) couldn't be found on the axis. The lead's settle time is now a time on that axis (*within 20 c at 165 ms*); the compare's says where its onset is and counts from it (*onset at 116 ms, …; within 20 c 13 ms later*). The WAVE tab shows the same window, with the same ticks.
- **Withheld advice isn't a pass:** when phase advice is withheld for any reason (no settled note, notes apart or changing, waveform varies, too little shared energy), the PHASE pill, the Pair card row, the Waveforms chip (*N/A*) and the Grp strip tile are grey instead of green.

## 1.1.0

New views for the kick's pitch, the click and time–frequency, plus two display fixes. Layout is additive again (layout minor 3: two 1024-point envelopes appended), so 1.0.5 and 1.0.6 devices in the same Set keep working.

- **Kick pitch over time** (gap 2): the pitch is tracked cycle by cycle from each track's onset (Waveforms › PITCH), and the settled tail is its note. Tuning and phase advice use it. With my test kick (a sine sweeping from 250 Hz to F1, `tests/lib/lab.mjs`), a 25 ms sweep read F1 +14 to +22 c in 1.0.6 and now reads F1 +0 c; one with a 20 ms decay read G♯1 −23 c and now reads *still falling*, with no note and no phase advice; short kicks (15–19 ms decay, 4–8 ms sweep) that read "—" now read F1 0 to +3 c. The card shows the sweep's start and when it settles. Limits, from a different synthetic kick (250 Hz → F1, 145 BPM, 48 kHz) run on 1.1.1: with a 25 ms sweep, a 45 ms decay reads +2 c and a 30 ms decay +10 c (within the 15 c OK limit, but biased sharp); with a 25 ms sweep, decays of 15–20 ms read *still falling*. Short kicks get a note only with a fast sweep (8 ms sweep, 15 ms decay: +3 c).
- **Attack and click** (gap 8): a Pair-card row with each track's attack time and click level (2–8 kHz in the first 10 ms), from full-rate audio. The Full-band Clash spectra now reach just under the beat waveform's limit (~4.7 kHz at 145 BPM) instead of 4 kHz. An older Spektra shows *update Spektra on <track> (1.1.0+) to see attack and click*.
- **Time–frequency** (gap 9): Clash › TIME-FREQ shows one beat of the lead and compare in the Low band with the measured pitch curves on top. It costs nothing while hidden (about 10 ms per analysis while shown).
- **Envelope r:** the matrix and the Pair card now use the same calculation, and the Pair card shows the matrix's smoothed value. 1.0.6's matrix used unsmoothed Sub levels (which ripple at 43 Hz) and showed e.g. −0.6 where the Pair card said −0.69. Matrix cells show two decimals when they are wide enough.
- **Cut-off advice:** the Waveforms card wraps its text instead of cutting it (*+0.3 d…*, *Kick's 2nd ha…*), and the Grp strip shortens phase advice step by step, always keeping the direction (*Bass 2.5 ms earlier*, *flip Bass*).
- Cost (4 tracks): publisher 6.2 → 6.7 ms of main thread per audio second per track; full analysis 30 → 36 ms, the Grp strip's lite analysis 8.5 → 11.5 ms, both under the existing self-limiting interval.

## 1.0.6

Corrections to the Group window's readings (no new views). Layout is additive: header slot 9 carries a layout minor (2), and 1.0.5 devices in the same Set keep working (see *Mixed versions*).

- **Notes that change** (gap 5): each Spektra now reads the pitch of every 16th that starts with a new note, beat by beat (last 16 beats), and publishes it. A track whose notes change (e.g. F1/G♯1 alternating) gets no single pitch: the Pitch row lists its notes, e.g. *F1 / G♯1 (changes)*, and tuning and phase advice are withheld. 1.0.5 read the averaged waveform's blend as a note. A main note played at least 75 % of the time is shown as *mostly F1*, so one colour note per bar no longer pulls the reading flat. A steady, retriggered bass is not flagged. A 1.0.5 Spektra shows *update Spektra on Bass (1.0.6+) to check note changes*.
- **Octaves** (gap 4): a bass an octave above (or below) the kick is phase-checked at the shared frequency, the lower track's 2nd harmonic against the higher track's fundamental, from a least-squares fit of both partials. If that harmonic is weak (< −24 dB), the advice says so in plain words (*Kick has little energy at 87 Hz (−35 dB), they barely interact*). 1.0.5 said *different notes*. Raw cents were compared, so tuning read OK and phase didn't.
- **2nd harmonic** (gap 4): a new Pair-card row shows the phase between the two tracks' 2nd harmonics (Low band, which keeps them) and what the suggested move does there: *helps there too*, *about the same*, or *worse there, a trade-off*.
- **Every transition** (gap 6): every onset in the beat is checked, kick → bass, bass note → bass note, and the last bass note into the next kick. Cross-track transitions get overlap, sum vs parts and phase; note-to-note ones get the previous note's level at the next onset. The worst is named in the Pair card's *Transitions* row, and each transition is marked on the Groove Lens (hover for details).
- **Labels** (gap 7): *stereo corr* (meter), *envelope r* (Pair card, matrix), *wave r* (Waveforms card, header chip) and *S/M* for the mono check (which no longer prints an "r"). Hover any of them in the Group window for a one-line explanation.

## 1.0.5

The Group window no longer flickers while stopped, and four analysis fixes.

- **Registry freed by garbage collection (root cause):** the shared registry (`Dict spektra_groups`) was opened with `new Dict()` on every call and nothing held it, so Max's JS garbage collector could free it, playing or stopped. Heartbeats then re-filled it one track at a time over a second. Views saw 1, then 2, then 3 tracks ("1 track · 2 waiting"), and the shared pair selection was lost, so other windows jumped to a default pair. Each script now keeps one `Dict`, and both devices hold a `[dict spektra_groups]`.
- Leaving a group or deleting a device writes a tombstone and is shown at once. An entry that goes missing for any other reason is held with its last data until its 10 s TTL.
- Stopped: *N waiting* counts only tracks that never analysed a beat (1.0.4 counted every stopped track that wasn't in the held analysis). Stopping no longer folds the unfinished beat in on the next Play. The header says *stopped: holding the last analysis*.
- A lost pair selection is kept and written back. Fixed a draw error with tracks missing a colour.
- Console lines (rate-limited) report member-set changes and falls to the waiting screen with the reason, and each view posts its version once.
- **Pitch:** the refinement can no longer return a negative or out-of-range pitch. Its correction is bounded to half a step, an edge maximum re-centres the search, and a result outside the band's range gives no reading.
- **Sum vs parts:** measured from the stored waveforms at their real levels, over the beat and ±30 ms around the handover. This replaces the equal-level `20·log|cos(Δφ/2)|` estimate.
- **Phase advice:** the shortest signed shift (within ±half a period) on the compare track ("delay Bass 3.9 ms" / "move Bass 3.9 ms earlier" / "flip polarity of Bass"). It's withheld when the pitches are more than 35 c apart or a waveform varies from beat to beat.
- **Repeats?:** each track's beat-to-beat repeatability (averaged-waveform energy vs mean-square energy, both already published, so no layout change). Below −3 dB the pair card warns, and phase and waveform advice is withheld.
- Tests: 15 new in `tests/groups-105.test.mjs`, with a fake Max whose `Dict` is freed at a real V8 garbage collection. All 15 fail on the 1.0.4 build.

## 1.0.4

A steadier Group window header and values.

- *N waiting* used to subtract the analysed tracks from the current roster. The roster updates every 250 ms, while the analysis shown can be up to a second old, so playing tracks were briefly counted as waiting. Now it counts only tracks with no analysed beat yet (or not playing).
- *Not updating* has hysteresis: on after 4 s without a heartbeat, off under 2 s.
- Matrix values are smoothed across analyses, and the *active* threshold has hysteresis, so loops with silent bars (e.g. 2-, 3- and 4-bar clips together) don't make cells jump between 0 and a value.
- The header says *song bar N*: Live's position, not a sum of clip lengths.
- Analysis load is self-limiting (never more than ~10% of the time per view), and the compact **Grp** strip skips the clash, matrix and sections work it doesn't draw.
- Regression tests cover the waiting count, stale hysteresis and polymetric loops.

## 1.0.3

Fixed the Group window flickering and cycling between the analysis and the waiting screen.

- **Cause:** every visible Group view re-ran the full group analysis (tens of ms each) about 7 times a second on Max's main thread. That thread also runs every Spektra's heartbeat. Under that load, heartbeats could arrive more than 4 s apart, which dropped members from the group list. Any single failed buffer read also dropped a member. The view then fell back to the waiting screen, which is cheap to draw, so the thread recovered and the analysis came back. The cycle repeated.
- **Fix:** the view re-analyses only when the data changed (at most once a second, or immediately when you click). Each member's summary is re-read only when its beat count changes. Failed or invalid reads keep the last good summary. Members stay listed for 10 s (marked *not updating* after 3 s). The last analysis is held for 6 s instead of blanking. Pitch refinement is faster.
- **Also fixed:** track renames and colour changes now reach the Group window within ~5 s. New stability tests cover transient read failures, garbage reads, starved heartbeats, leave/rejoin and the analysis rate. `npm test` now runs every test file.

## 1.0.2

Spektra Pump explains Follow and works before the first beat.

- The *follows — pick* list holds every Spektra in Pump's Group, playing or not, except the one on Pump's own track. Before, it only offered tracks already analysed, so with the transport stopped clicks did nothing.
- The display says what is missing (*Group is –*, *No Spektra in Group A yet*, *Kick: waiting for Play*, …), and that Pump times the duck from the followed track's Spektra rather than its audio.
- In Live the playhead and GR meter now move: the display receives the beat phase from `plugphasor~` through `snapshot~`, and Mix reaches the display. A stopped transport is shown.
- In Follow mode the playhead is drawn relative to the hit, like the curve.

## 1.0.1

Groups setup is self-explanatory. Every Spektra announces itself to its group even while the transport is stopped or silent. Until something is analysed, the Group window and the Grp view list each member with what it waits for (*waiting for Play*, *no audio*, *listening…*), plus the setup steps. They also explain that a Live group track counts as one member. The analysis stays on screen after you stop, instead of reverting to "waiting for members" after 4 s.

## 1.0.0

Groups (any tracks, any pair, correlation matrix, groove lens, clash, waveform cross-correlation, pitch, phase, mono sub, sections) and the new Spektra Pump device.

## 0.9.1

Fixed stereo. `plugin~ 2` / `plugout~ 2` create a *single* channel in Max 9 (the arguments are channel lists), so only one channel was passed and analysed. The device now uses plain `plugin~` / `plugout~`, and the validator rejects non-stereo I/O. Fixed the "Pk"/"Corr" label overlap in the big view.

## 0.9.0

First prototype: the single-track analyzer. Spektra Alien is built on this version, with the 0.9.1 stereo fix.
