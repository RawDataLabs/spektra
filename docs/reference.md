# Spektra reference

For Spektra 1.6.1, Spektra Pump 1.6.1 and Spektra XenoPineal 1.6.1. Longer explanations with pictures are in the [guide](https://rawdatalabs.github.io/spektra/guide/).

- [Install](#install)
- [Controls](#controls)
- [Groups](#groups)
- [Spektra Pump](#spektra-pump)
- [How it works](#how-it-works)
- [Spektra XenoPineal](#spektra-xenopineal)
- [Known issues in 1.6.1](#known-issues-in-161)
- [Known limitations](#known-limitations)

## Install

1. Copy **all eight** files from `devices/` (or the release zip) into one folder in your User Library:

   ```
   ~/Music/Ableton/User Library/Presets/Audio Effects/Max Audio Effect/Spektra/
       Spektra.amxd
       Spektra Pump.amxd
       Spektra XenoPineal.amxd
       spektra.js
       spektra-groups.js
       spektra-pump.js
       spektra-xenopineal.js
       spektra-xenopineal-lanes.js
   ```

   All JavaScript and `gen~` code is embedded in the `.amxd` files. The `.js` files are fallbacks that Max loads from the device's folder if an embedded copy isn't used.
2. In Live's browser go to **User Library → Presets → Audio Effects → Max Audio Effect → Spektra**. Drag **Spektra** onto each track you want to analyse; it works on any track, return or the master. Put it **last** on the track.
3. **Groups:** put a Spektra on **each** track you want to compare and set the same **Group** (A by default) on all of them. Press Play, then press **⤢ Group** on any of them to open the Group window. See [Groups quick start](#quick-start).
4. **Pump:** drag **Spektra Pump** onto the track to duck, and set its Group to match the Spektra on the track to follow. Choose **Follow**, then click *follows …* in its display to pick that track. See [Pump + Groups quick start](#pump--groups-quick-start).
5. **XenoPineal:** Spektra XenoPineal is a MIDI effect. Drag it from the same folder onto a MIDI track, first in the chain (before the instrument). It stays in the same folder as the other files (it needs the `.js` fallbacks next to it); Live loads it as a MIDI effect. See [Spektra XenoPineal](#spektra-xenopineal).
6. Optional, recommended before sharing: make each device a single file by freezing it (see below).

### Edit, freeze, save in Max

- Click the device's **Edit** button (the Max icon in its title bar) to open it in the Max editor.
- Press **Freeze** (snowflake icon in the patcher's bottom toolbar), then **File → Save** (⌘S). Close the editor; Live reloads the device.
- The patch is generated from source (see [development](development.md)). Edits made in the Max editor don't flow back into `tools/build-device.mjs`.

## Controls

| Control | Values | Default | What it does |
|---|---|---|---|
| **Channel** (St / L / R / M / S) | Stereo, Left, Right, Mid, Side | St | St averages the L and R power spectra; M = (L+R)/2; S = (L−R)/2 |
| **FFT** | 2048, 4096, 8192, 16384 | 4096 | Hann-windowed FFT size: bigger means finer low-end resolution but a slower response |
| **Avg** | Fast (80 ms), 300 ms, Slow (1 s), Infinite | 300 ms | Power averaging per bin. Infinite is a running mean; click the display to restart it |
| **Smooth** | Off, 1/12, 1/6, 1/3 oct | 1/6 oct | Visual fractional-octave smoothing |
| **Slope** | 0 – 6 dB/oct | 4.5 | Tilts the display around 1 kHz (display only) |
| **Range** | −120 … −30 dB | −90 dB | Bottom of the dB scale (top is +6 dB) |
| **Freeze** | toggle | off | Keeps a dashed snapshot of the current curve to compare against |
| **Reset Pk** | button | | Resets peak hold, clip LEDs and Infinite averaging |
| **⤢ Big View** | button | | Opens the large, resizable floating window (same renderer) |
| **Skin** | Classic, Dome, Terrain, Signal, Glyph, Bloom | Classic | Look of the strip display and Big View; the Group window and the Grp view follow it. See [Skins](#skins) |
| **Calm** | toggle | off | Stops an animated skin's movement: the display redraws only when something changes |

**Display:** hover for frequency, level and note name with cents (e.g. `A2 +12c`). Click to reset peak hold. The peak-hold curve decays at 10 dB/s.
**Meter strip:** sample peak (line, with a 1.5 s hold tick and clip LED) and RMS (bar, 300 ms) for L and R, plus stereo correlation from −1 to +1 (500 ms).
**Colours:** the background follows Live's theme (`live_lcd_bg`). The accent follows the theme's brightness: dark themes use Ice, mid themes Amber, light themes Indigo. Native controls follow the theme automatically.

All settings are `live.*` parameters stored with the Set (visibility *Stored Only*). Freeze, Reset and Big View are *Hidden*.

### Skins

- **Classic** is the display described above.
- **Dome** draws the spectrum as a half-circle radar with a sweep; **Terrain** as a landscape of the last few seconds; **Signal** as a trace on a green screen, with a stereo scope; **Glyph** as columns of glyphs per frequency band; **Bloom** as a row of tendrils, one per band.
- Every skin has the frequency and level scale, the meters, the badges (FROZEN, channel, ∞ AVG) and the hover readout (Hz, dB, note). The analysis is the same in every skin.
- The Group window and the Grp view take the skin's colours, card frames and header; their cards, charts and readings are the same as in Classic, and they don't animate. Track and verdict colours stay readable in dark, mid and light Live themes.
- Signal keeps a dark screen in light Live themes.
- **Motion:** an animated skin redraws at up to about 15 frames per second in the device strip and 30 in Big View, and only while that view is shown (the device is visible in Live, or the window is open). Classic redraws only when something changes.
- **CPU:** animated skins keep redrawing while the transport is stopped and the input is silent. **Calm** stops that: the skin stands still and redraws only on changes, as Classic does. Terrain, Signal and Bloom cost the most in Big View.

## Groups

### Quick start

Groups **A–D are Spektra's own labels, not Live's group tracks.** Each Spektra can only hear the track it sits on, so every track you want in the comparison needs its own Spektra.

1. Put a **Spektra** on each track you want to compare: for example *Kick*, *Bass* and *Lead*. Put it last on each track.
2. Set the same **Group** on all of them, for example **D**.
3. Press **Play** in Live. Each track joins the analysis after one beat, and the picture fills in over a few bars.
4. Press **⤢ Group** on any of those Spektras to open the Group window. Or set **View** to **Grp** to see this track's summary in the device strip.

**Live group tracks:** a Spektra on a Live group track (the *bus*) hears only the summed bus. It joins the Spektra group as **one** member called after the group track. That's useful for comparing *Drums bus* against *Bass bus*, but it doesn't pull in the tracks inside the Live group. To compare the kick and the bass inside a Live group, put a Spektra on each of those tracks.

**Until anything is analysed**, the Group window and the **Grp** view list every Spektra in the group with what it is waiting for:

| Status | Meaning | Fix |
|---|---|---|
| *no tracks yet* | No Spektra is set to this Group letter | Set the same Group on the other tracks' Spektras |
| *waiting for Play* | The device is in the group, but the transport is stopped | Press Play |
| *no audio (track or device off?)* | The device receives no samples | Check that the track, the device and the audio engine are on |
| *listening… (needs one beat)* | Playing; the first beat isn't complete yet | Wait a moment |
| *This device is not in a group* | This device's Group is – | Pick A–D |

When you stop the transport, the last analysis stays on screen.

| Control | What it does |
|---|---|
| **View** Spec / Grp | The device display shows this track's spectrum, or a compact group summary (this track vs the group's lead, plus verdicts). |
| **Group** – / A–D | Joins a group. Every track in the same group can be compared with every other one. |
| **Key** – / C…B | Song key for the pitch check (– = off). |
| **⤢ Group** | Opens the Group window (floating, resizable). |

In the **Group window**:
- **LEAD / COMPARE:** click a name to step through the tracks (shift steps back). **⇄ swap** exchanges them. **BAND** sets the range: Sub < 120 Hz, Low < 250 Hz or Full. Click any **correlation matrix** cell to pick that pair. The selection is saved with the Set and shared by every device in the group.
- **Cards and VIEWS** (1.3.0): the window has seven cards: Groove Lens, Clash, Waveforms, What to fix / Pair, Correlation matrix, Mono below 120 Hz and Sections. **VIEWS** (top right) switches each one on or off, with the presets *Kick + bass* (Groove, Waveforms, What to fix) and *Mix check* (Clash, matrix, Mono, Sections), and *Reset (all on)*. The cards that are on share the window with no gaps; a column with nothing left gives its width to the other. The last card stays on. Hidden cards aren't drawn, but their checks still run: What to fix and the header chips report them. The choice is saved with the Set (Sets from 1.2.3 and earlier open with every card on). When a card would be too small to read at the window's size, it folds to its title bar (*too small at this window size*); at the smallest size (600 × 320) with all seven on, only Waveforms and What to fix stay open.
- **Groove Lens:** one beat, averaged over the last few beats. Lead and compare are overlaid; every other track gets its own lane. It shows the overlap when one hands over to the other (lead tail at −24 dB vs compare onset) and how far each track dips under the lead's hit.
- **Clash** (tab **SPECTRA**): each track's spectrum while it sounds, plus the part where both sound at once, with an EQ-cut suggestion. In the Full band it stops just under the beat waveform's Nyquist (about 4.9 kHz at 145 BPM); the click is measured separately (*Attack / click* below).
- **Clash › TIME-FREQ:** one beat of the lead and compare as a time–frequency picture (Low band, 25–250 Hz): the kick's sweep, its tail and the bass notes, with the measured pitch curves drawn on top. Constant-Q (4 cycles per band), so a low note is smeared over ~90 ms and a few semitones: read notes from the PITCH tab. It is computed only while the tab is shown.
- **Time in the PITCH, TIME-FREQ and WAVE views** counts from the lead's hit: *0 ms = Kick hit*, then every 16th (the Groove Lens counts from the beat).
- **Waveforms › PITCH:** each track's pitch over time from its onset, one reading per cycle. The **tail note** is the last stretch of at least 2 cycles within ±8 c; the card also gives the sweep's start and when it comes within 20 c of the tail: for the lead as a time on the axis, for the compare as its onset on the axis and the time after that onset. Tuning and phase use these tail notes. A kick that never settles reads *still falling*, with no note and no phase advice. Uses the Low band (the Sub band cuts the start of a sweep); in the Full band the old single-window pitch is used.
- **Waveforms** has three tabs, **WAVE | PHASE | PITCH**, and an enlarge button (⤢): enlarged, it takes the whole left column, over Groove and Clash, and the right column stays. Leaving it brings back your chosen cards.
- **Waveforms › WAVE** (1.3.0): lead, compare and their **sum** on **one scale**, so real levels show (each track's beat-averaged waveform in the band). Amber shading: the overlap, from the compare's onset to the end of the lead's tail. Red tint: stretches where the sum is at least 3 dB below the parts (they cancel). The *sum vs parts* number is measured from the same waves. The badge includes the overlap drawn there. Enlarged, it adds a ±40 ms zoom around the handover, **wave r against shift** (−10 to +10 ms; a best shift is marked only for layers of one sound, |r| ≥ 0.5, the same rule as the advice), and one row per track on the same time axis, each scaled to itself with its peak level (click a row to compare it). Rows that don't fit are counted.
- **Waveforms › PHASE** (1.3.0): two clean sine waves at the shared note, at the level and phase fitted at the handover (the lead's last 40 ms, the compare's first 40 ms), with their sum, the angle and shift between matching peaks, and a 0–60–120–180° scale. It's *simplified: only the N Hz part*; one delay lines up one frequency. An octave apart, both are drawn at the shared frequency. When phase advice is withheld, it draws no sines and says why for each track, with a link to PITCH where it helps.
- **When PHASE or PITCH shows no picture,** the line in the card names the reason. Both need:
  - **LEAD** = the kick and **COMPARE** = the bass, both playing, with a handover from one to the other.
  - **BAND** on Sub. In Full, hats and noise hide the note.
  - **A steady tail:** at least two cycles on one pitch. *Still falling* means the kick's sweep never settles; *no steady note* usually means glide or a pitch envelope.
  - **One repeating note** in the beat. *Notes change* and *varies beat to beat* mean there is no single note to compare; for the second, turn the bass oscillator's retrigger on.
  - **Settling time:** about 10 beats after a change, with the transport running.
- **Before ghost** (1.3.0): **Capture before** also keeps the pair's waves and sines; they stay faint behind the live lines in WAVE and PHASE, for the same two tracks and band only (otherwise a line says why the ghost is hidden). It isn't saved with the Set.
- **Settling** (1.3.0): Spektra averages beats, so about 90 % of a change shows after 10 beats. While the pair's waves are still moving, WAVE and PHASE say *settling…*. When stopped, the last picture stays.
- **Waveform r and phase advice** (in WAVE's text column): **wave r** (cross-correlation with lag) finds layers that are delayed or polarity-flipped. Polarity and delay advice (and a verdict colour, here, in the header's WAVE pill and in What to fix) appear only when |wave r| ≥ 0.5, i.e. the two tracks are layers of one sound; below that the card says *not a layer of the same sound* (1.2.1). Phase at the handover suggests *flip polarity of Bass*, *delay Bass x ms* or *move Bass x ms earlier*: the shortest shift on the compare track. There's no advice when the notes are apart, change, or vary from beat to beat. An octave apart, the phase is compared at the shared frequency (the lower track's 2nd harmonic), if it has the energy. The Pair card also shows what the suggested move does at the 2nd harmonics, and checks every transition in the beat (bass note to bass note, last bass note into the next kick).
- **Latency before Spektra** (1.5.1): an amber chip, *Latency before Spektra 6.0 ms*, in the small view and in Big View's header. Hover it for the devices; switched-off ones are marked *(off)*. In the Group window the same track carries *+6.0 ms latency* next to its name (shorter in a small window). When two compared tracks differ by more than 0.1 ms, What to fix, Pair, WAVE, PHASE and the Issue board's chains add a line such as *Kicks has 6.0 ms latency before Spektra: timing readings can be off by up to that much. Move latency-inducing devices after Spektra.* That concerns Overlap, the phase readings and the delay advice; they are shown as measured, not corrected. Spectrum, meters, tuning and the mono check aren't affected.
- **What to fix** (first tab of the right-hand card, 1.2.0): problems worst first. Its first line says what was checked: overlap, tuning, phase, layers and clash for the **selected pair** only, listing only the checks that could be judged now and naming the others with the reason (*not judged: tuning, phase, layers (Bass varies beat to beat)*, *Bass is silent*); the mono sub for every track that is playing and has a sub. The green *Nothing to fix* appears only when every check for the pair was judged; otherwise it says *Nothing found in what was checked* (chip PARTIAL). Other pairs are in the correlation matrix, and pairs over the clash limit there are named in one line (*Also loud together in the same range*), without a fix. Each row has the measured value, the target, and one fix with a stock Live device and a setting; hover a row for the full fix and a note. The problems and their fixes follow *site/guide/kick-bass.html* section 9:
  - **Overlap** (kick tail under the bass, > 5 ms): shape the kick: shorter decay (DS Kick Decay, Operator amp Decay), a Gate on the kick (Threshold about 12 dB under its peak, Release ~10 ms), or Shaper → Utility Gain on the kick. Ducking the bass doesn't shorten the overlap when the bass starts at a quarter of the beat (a rolling K-B-B-B): Pump's presets are back to 0 dB there. Spektra Pump on the bass is suggested only when bass notes sound under the kick's hit (1.3.0). The note says whether the overlap also costs peak: a shorter tail gives headroom back only when the bass level or the tail length makes them add up.
  - **Tuning** (> 15 c apart): retune the kick (DS Kick Pitch in Hz) or transpose the bass.
  - **Handover phase** (> 60°): Utility Phase Ø L + Ø R on the bass, or a shift: **Align Delay** (Max for Live) **before Spektra** first: on the bass to move it later, on the kick when the bass should come earlier; Track Delay second (Spektra may not see it). If Spektra Pump (Band Sub or Low) is on the bass, its crossover already turns the phase: measure with Pump in place.
  - **Layers** (layers of one sound, |wave r| ≥ 0.5): flip with Utility, align with Align Delay before Spektra (or Track Delay).
  - **Clash** (two tracks loud together in the same range; not listed next to an overlap of the same pair): EQ Eight cut on the compare at the lead's fundamental, Q 4.5.
  - **Sub not mono** (S/M > −20 dB): Utility Bass Mono at 120 Hz. Only a real sub is checked (1.4.1): the part below 120 Hz has to be within 12 dB of the track's own level below 250 Hz. A track high-passed just above 120 Hz reads *has no sub (its sound starts above 120 Hz)*. A quiet track with a real wide sub is still caught.
  - A track that plays but has nothing in the selected band reads *has nothing below 120 Hz* (or *below 250 Hz*), not *is silent* (1.4.1).

  Nothing is listed when a reading isn't reliable: a silent track, a waveform that varies from beat to beat (no tuning, phase or layer advice), or advice that is withheld. **Capture before** stores the current readings; each row then shows its before value. A captured problem that is no longer listed shows **✓ fixed** only if the same check, for the same pair or track, was judged now and is within target. Otherwise it stays in grey as *not checked now* with the reason (*select Kick → Bass*, *Bass is silent*, *Bass varies beat to beat*). A capture belongs to its band (*BEFORE (Sub)*): in another band the pair checks show no before value and no *✓ fixed* (*not checked now (switch to Sub)*); the mono sub and headroom don't depend on the band and keep their comparison. When tuning isn't judged, the header's TUNE pill reads *TUNE n/a* and the Pair card and PITCH tab show it in the neutral colour, like the PHASE pill. Spektra never inserts devices.
- **ISSUES** (1.4.0, next to VIEWS): the **Issue board** replaces the cards (click again for the cards). It keeps what What to fix found while the song plays:
  - **Kept** once a problem shows in **2 of the last 4 bars**, in the order found; the list never re-sorts. Each issue names its pair and band (*Kicks → Bass · Sub*), or its track for the mono sub (*any band*).
  - **Per issue:** status (**OPEN**, **IMPROVING n/4**, **✓ FIXED**), when it started (*since bar 5*, *came back bar 30*), the **last 16 bars** (red/amber over target, green within, thin grey not judged), the **typical** and **worst** value with the **target**, and a picture from the worst bar (window 680 px wide or more). A number is never shown contradicting its colour: it gets a decimal when rounding would land on the target.
  - **Fixed** after **4 judged bars in a row** within target. Silence, Stop, another pair or band, or a missing track don't count either way; the issue then says *not checked now: select Kicks → Bass, Sub* (click to select it). Changing LEAD, COMPARE or BAND never fixes or mixes issues. A fixed issue that comes back reopens the same entry. Stopping playback freezes the board.
  - **Passes with a reason** say so, never *within target*: a handover phase over 60° that passes because the lead's tail is quiet reads **TAIL QUIET n/4** (the header chip reads *PHASE quiet*); a *Sub not mono* track that still plays with no sub left reads **NO SUB LEFT n/4** (1.4.1). Both show as hollow green bars.
  - **Device chain:** one folded line per issue; click it for the whole chain, one open at a time, each way on its own row, Spektra last, plus what not to expect (ducking a bass that starts at a quarter of the beat; Pump's crossover turns the phase; Bass Mono splits the band). Stock Live 12 Suite devices first. Spektra can't see which devices are on a track, so it says *instrument* and the track name. Nothing is inserted.
  - **Pages** (◀ 1/2 ▶): every issue and every open chain fits at the smallest Group window. **✕** removes an issue (an open one stays away until it has been fixed once); **CLEAR FIXED** removes the fixed ones.
  - The board listens only while the Group window is open, keeps at most 24 issues of 16 bars each, and isn't saved with the Set. **Capture before** works as before; a captured mono problem whose sub is gone reads *→ no sub left (fixed)* (1.4.1).
- **Headroom** (bottom of What to fix): a reading, never a problem (1.2.1). Spektra can't measure the master: it assumes faders at 0 dB and nothing after Spektra, while faders, later devices, sends and other tracks all change what the master gets. It shows:
  - each track's own sample peak over the last 4 bars, measured before that track's fader (Spektra sits in the device chain);
  - an **estimate** of these tracks' summed peak, from their beat-averaged mono waveforms. It misses content above ~4.9 kHz and anything that doesn't repeat, so the real peak is higher;
  - *if every peak met*: the worst case, the track peaks added up.

  It tells you to check the master's peak meter (−6 to −3 dBFS while mixing is a rule of thumb, not a standard). If the master reads higher, lower **every track by the same amount** (select them and move one fader, or the same Utility Gain on each): the sum falls by exactly that much and the balance stays. Turning down only the loudest track changes the balance and lowers the sum by less. With *Capture before*, the reading shows its before value too.
- **Grp strip** (1.2.0): the groove plus the single top problem, preferring one about this track, with its value, target and a short fix. When there is none, it says which checks were judged for the pair (*overlap, tuning OK*), names any that weren't with the reason, and shows *Nothing to fix* in green only when all of them were judged; otherwise *Nothing found, partly checked*.
- **Pair card** (second tab), including **Attack / click** per track: attack = 10 → 90 % of the rise into the track's loudest hit (0.4 ms steps); click = 2–8 kHz energy in the first 10 ms of that hit vs the whole band there (*none* under −40 dB). Measured by each Spektra from full-rate audio. Then **mono below 120 Hz** for every track, and **sections** (last 32 bars per track, plus how much the compare track clears the lead each bar).

## Spektra Pump

| Control | What it does |
|---|---|
| **Pump On** | On/off. Off is a bit-exact bypass. |
| **Grid / Follow** | Grid: the curve starts on the beat. Follow: the curve starts on the hit of the track you pick (click *follows …* in the display). |
| **Preset** | Psy roll, Psy tight, Techno pump, Rumble swell, Hat breathe, Pad duck. Each sets the curve, Band and Depth. |
| **Band** | Sub < 120 Hz or Low < 250 Hz through a Linkwitz-Riley crossover, or Full band. The rest isn't ducked, but the crossover turns the phase of the low part even at 0 dB ducking (about −60° at 44 Hz for Sub, −30° for Low): add Pump before you check or fix the handover phase in Spektra Groups. |
| **Depth / Mix** | Gain reduction at the bottom of the curve, and the amount of the duck. |
| **Group** | Group to read tracks from: the same Group as the Spektra on the track to follow. |
| **Fit to groove** | Holds through the hit, then releases so the level is ~85% back just before the next 16th. |
| **Skin** | Classic, or an animated display (Dome, Terrain, Signal, Glyph, Bloom): the skin's colours plus a moving layer under the curve. The curve, its points, the grid and the readings are the same in every skin. Default Classic. |
| **Calm** | Stops the skin's movement: the display redraws only when something changes. Default off. |
| Display | Drag points; click to add (up to 8); shift-click to delete. Faint level shapes of the followed track and this track show behind the curve. The playhead and **GR** meter move while Live plays. |

**Pump is not a sidechain compressor.** It never hears the followed track's audio. It plays a drawn gain curve locked to Live's beat (`plugphasor~`). In **Follow** mode it shifts that curve so it starts where the followed track's hit lands in the beat. That position comes from the **Spektra** on the followed track. So Follow needs three things: a Spektra on the followed track, the same Group on that Spektra and on Pump, and the transport playing.

### Pump + Groups quick start

Example: duck the bass's sub under the kick.

1. Put a **Spektra** on the **Kick** track and set its **Group** to **A**.
2. Put **Spektra Pump** on the **Bass** track and set its **Group** to **A** too. Optionally add a Spektra on the Bass track as well, in Group A, to see the bass's level shape behind the curve.
3. On Pump choose **Follow** and a preset (e.g. **Psy roll**, Band **Sub**).
4. Press **Play**. Click **follows — pick ▾** in Pump's display until it says **follows Kick**. Shift-click steps back. The list holds every Spektra in Group A, playing or not, except the one on this track.
5. After about a beat, the Kick's level shape appears behind the curve and the curve's start (*hit*) snaps to the kick. Shape the release by dragging points, or press **Fit to groove**.

Use **Grid** instead when the duck should simply start on every beat; it needs no Spektra and no Group.

Until Follow has what it needs, the display says what is missing:

| Message | Fix |
|---|---|
| *Group is –* | Set Pump's Group to the Group of the Spektra on the track to follow |
| *No Spektra in Group A yet* | Add Spektra to the track to follow and set its Group to A |
| *Click "follows — pick"* | Pick the track to follow |
| *Kick: waiting for Play* | Press Play; Pump times the duck from Kick's analysis |
| *Kick: no audio (track or device off?)* | Check that the Kick track and its Spektra are on |
| *Kick is not in Group A* | That Spektra changed group or was removed: pick another track |
| *Stopped: the curve runs only while Live plays* | The duck follows the beat, so it only moves while the transport runs |
| *Add Spektra on this track to see its level here* | Optional: shows this track's level shape behind the curve |

When you stop the transport, the last analysed shapes stay on screen.

## Spektra XenoPineal

*New in 1.6.0.*

A Max for Live **MIDI effect** that generates patterns for the track it sits on. Nine pedals, chained left to right, turn a pattern from the Spektra pack into what the track plays: Seed, Roll, Acid, Scale, Phase, Mutate, Fill, Chance and Arc, plus the **Trip** expression pedal that sweeps all of them. One device plays one lane (Kick, Bass, Acid, Lead, Lead 2, Hats or Stab); put one on each track you want to generate.

### Setup

1. Drag **Spektra XenoPineal** onto a MIDI track, before the instrument (Drum Rack, Simpler or a synth).
2. **Lane** on *Auto* picks the lane from the track name (*kick*, *bass*, *acid*, *lead*, *lead 2*, *hat*, *stab*), or choose it.
3. Pick a **Kit** (default *Prog roll · F minor 144*). Tempo comes from Live, the key and mode from the kit, shown on the Scale pedal.
4. Use one of the modes below.

### Modes

| Mode | What it does | Live Object Model calls |
|---|---|---|
| **Play** | While Live's transport runs, the device generates notes in time with the song. Footswitches, knobs, Trip, **Fill** and **Mutate** change the next notes at once. Play is off until you press it. | none (MIDI out only) |
| **Write clip** | Writes the lane, in this order of targets: (1) the clip selected on this track, over its loop: **Replace** its notes or **Merge** with them; (2) the highlighted empty Session slot of this track: a new clip of **Write Length** (1–64 bars, default 16); (3) with nothing selected on this track, in the Arrangement view: a new clip at the Arrangement loop when the loop is on, else a **Write Length** clip at the insert marker; (4) in the Session view: a new clip in the first empty slot of this track, or in a new scene at the end when every slot is full. The status line says what was written and where. | `Song.View.detail_clip`, `Clip.get_all_notes_extended`, `Clip.remove_notes_extended` (Replace), `Clip.add_new_notes`; new clip: `Song.View.highlighted_clip_slot`, `Track.clip_slots`, `ClipSlot.has_clip`, `ClipSlot.create_clip`, `ClipSlot.clip`, `Clip.name`, `Song.create_scene`; Arrangement: `Application.View.focused_document_view`, `Song.loop` / `loop_start` / `loop_length` / `start_time`, `Track.create_midi_clip`, `Track.arrangement_clips` |
| **Write arrangement** | One clip per section on this track, each at its section's energy. **Arrange At** *Sections*: intro 16, build 16, drop 32, break 16, drop 2 32, outro 16 bars from the start. *Locators*: one clip from each locator to the next (names like *intro*, *build*, *drop*, *break*, *outro* set the energy). Live replaces what is already on the track in those ranges. | `Song.cue_points`, `CuePoint.time` / `name`, `Track.create_midi_clip`, `Track.arrangement_clips`, `Clip.add_new_notes`, `Clip.name` |
| **Transform clip** | The pedals that are on change the notes of the clip selected on this track: Scale (pitch into the mode), Acid (accents, slides, octaves), Chance (Live's note *probability* and velocity range), Mutate (seeded pitch and accent changes, rhythm as muted notes), Phase (notes drift later per cycle), Fill (adds notes at the fill bars). | `Clip.get_all_notes_extended`, `Clip.apply_note_modifications`, `Clip.add_new_notes` (Fill only) |
| **Revert last write** | Puts back the notes of the last clip written or transformed, deletes a clip it created, or deletes the arrangement clips it wrote. | `Clip.remove_notes_by_id`, `Clip.add_new_notes`, `ClipSlot.delete_clip`, `Track.delete_clip` |

**Automation mode is left out.** Writing a pack curve as a clip envelope needs `Clip.automation_envelope` / `create_automation_envelope` and `AutomationEnvelope.insert_step`, and none of them is in the [Live 12 Live Object Model reference](https://docs.cycling74.com/apiref/lom/) (checked against the LOM for Live 12.4.5). The **Automation** menu instead moves the pedals' own knobs while Play runs (marked *A* on the knobs); it doesn't write Live automation.

**Undo.** The Live 12 reference has no call to group several API calls into one undo step (no `begin_undo_step` / `end_undo_step` on `Song`), so Live may list one write as two or three undo steps. **Revert last write** undoes the whole write in one press. Transform without Fill is a single `apply_note_modifications` call.

Every mode finds this device's track through `canonical_parent` (also from inside a rack) and checks that a selected clip or slot is on it. Errors show in the status line and the banner, and go to the Max Console as *Spektra XenoPineal: …*.

References: [Application.View](https://docs.cycling74.com/apiref/lom/application_view/), [Clip](https://docs.cycling74.com/apiref/lom/clip/), [ClipSlot](https://docs.cycling74.com/apiref/lom/clipslot/), [Track](https://docs.cycling74.com/apiref/lom/track/), [Song](https://docs.cycling74.com/apiref/lom/song/), [Song.View](https://docs.cycling74.com/apiref/lom/song_view/), [CuePoint](https://docs.cycling74.com/apiref/lom/cuepoint/), [Device](https://docs.cycling74.com/apiref/lom/device/), [RackDevice](https://docs.cycling74.com/apiref/lom/rackdevice/), [DrumPad](https://docs.cycling74.com/apiref/lom/drumpad/).

### Instrument

XenoPineal looks at the first instrument after it on the track (`Track.devices`, `Device.type`, `class_name`, `can_have_drum_pads`; reads only) and again whenever the track's devices change.

- **Drum Rack:** the pads that hold something (`RackDevice.drum_pads`, `DrumPad.name` / `note` / `chains`) are matched by name: Kick to *kick* / *bd*, Hats to *closed* / *hh* / *hat* (open hats to *open* / *oh*), Stab to *stab* / *perc* / *clap* / *snare*. The **Pad** menu overrides the match for this device's lane. Pitched lanes play their notes as they are.
- **Simpler or a synth:** pitched lanes play in the set key and mode. Kick and Hats play C3 (Simpler's root), so a one-shot plays at its own pitch.
- The strip shows the instrument, the lane's mapping and the last action's result. After each action a banner at the bottom of the pedalboard (and in the Big View) says for a few seconds what was written and where (*wrote 64 notes into new clip "XenoPineal Bass · Prog roll" (slot 3, 16 bars)*), or the error.

### Controls

| Control | What it does |
|---|---|
| The pedals (display) | Each pedal: LED = on/off, knobs, a one-line label, a footswitch. Drag a knob, click a footswitch, drag a pedal's name to move it in the chain. **Fill**'s footswitch plays a fill on the next bar end. |
| Trip | The expression pedal: sweeps a macro across the pedals (ghost arcs show where it takes each knob). |
| Play | Generate while the transport runs. |
| Lane / Pad | Which lane this device plays (*Auto* = from the track name) and the Drum Rack pad override. |
| Kit / Automation | A Spektra pack kit (patterns for every lane, key, mode); a pack curve that moves its pedals while playing. |
| Write Length, Write Target, Arrange At | Options of the write modes (above). |
| Write clip, Write arrangement, Transform clip, Revert last write | The write modes. |
| Fill / Mutate | A fill on the next bar end / a new seeded mutation (the Mutate pedal switches on). |
| Thru | Incoming MIDI passes to the instrument (on) or only XenoPineal plays (off). |
| Skin, Calm, ⤢ Big View | Ten skins. Four are XenoPineal's own and draw the pedals as stompboxes: **Psychedelic** (the default: oil-light swirls, rainbow interference, a kaleidoscope, jewel LEDs; it breathes with Trip and the beat), **Tek Industrial** (brushed and rusted steel, rivets, hazard stripes, stencil labels, 7-segment values, toggle switches, a short strobe on the beat), **Rave Metal** (chrome and holographic foil, neon edges, spiked knobs, a laser grid) and **New Age** (glass pedals with inner light, flower-of-life and Metatron lines, aurora, chakra-coloured LEDs). Then Classic and the five Spektra skins. All follow Live's dark, mid and light themes; **Calm** freezes them. The Big View window shows the pedalboard and the lane stack: every lane of the kit, the highlighted one is this device's. In it each skin is also a way to edit the lanes (Dome: rotate rings, Terrain: entry points on the Arc, Signal: swing, Glyph: reorder the chain, Bloom: the mutation tree). |

Every pedal knob, footswitch, Trip, Play, Fill and Mutate is an automatable Live parameter, in Push banks *Acid*, *Chance*, *Seed Roll*, *Fill Arc*, *Pedals 1* and *Pedals 2*. The patterns, lane edits, chain order and mutation tree are saved with the Set (the *XenoPineal State* parameter).

### How XenoPineal plays in time

The JavaScript never schedules notes. It computes the next bar into a table (48 slots per beat, two bars in a ring). A metro synced to Live's transport (every 10 ticks) reads the song position from `transport`, looks up the slot and plays it through `makenote`, which sends each note-off. When a bar starts, the patch tells the script, which writes the bar after it into the other half. `flush` sends note-offs when the transport stops or Play goes off.

### Troubleshooting: nothing happens when I press Write

- **Look at the banner and the third status line.** Every press of Write clip, Write arrangement, Transform, Revert, Fill or Mutate shows a line: what was written and where, or why not (*Transform: select a MIDI clip on this track first*, *Write clip needs a MIDI track*, *… failed: …*). The Max Console has the same errors, starting with *Spektra XenoPineal:*.
- **No line at all:** you have 1.6.1 or older. In those versions the write buttons didn't reach the script, and the device started with Play on and Thru off. Put the 1.6.2 files over the old ones in the same folder (or drag the new device in). A Set whose Project folder holds its own copy of the device (after *Collect All and Save*) keeps using that copy until you replace it.
- **Written, but not where you look:** with nothing selected on this track, Write clip goes to the first empty Session slot of this track (Session view) or to the loop / insert marker (Arrangement view). Select a clip on this track first to write into it.
- **Play makes no sound:** press **Play** and start Live's transport; the track needs an instrument after XenoPineal, and the track must be monitored (armed, or Monitor set to In).

### Limits

- 4/4 only: the table counts four beats per bar.
- After you start the transport at a new position, the first bar plays what was prepared for the stopped position.
- One device plays one lane. Put one on each track.

## How it works

```mermaid
flowchart LR
  IN[plugin~] --> OUT[plugout~]
  IN -- L/R --> POKE[poke~ ring L/R]
  GEN[gen~ counter 0..65535] --> POKE
  GEN --> META[poke~ meta: write index]
  POKE --> RING[(buffer~ ---spektra_ring)]
  META --> MB[(buffer~ ---spektra_meta)]
  RING --> V8[v8ui spektra.js]
  MB --> V8
  PARAMS[live.* params] --> BUS[s/r ---spektra_cfg]
  BUS --> V8
  BUS --> BIG[v8ui in floating p Spektra]
```

- The audio thread only counts samples and writes L/R into a 65536-frame ring `buffer~`.
- `spektra.js` (v8ui) runs entirely inside `paint()`, so it only works while the view is on screen. Each frame it:
  - reads the newest N samples
  - applies a Hann window and a radix-2 FFT (Stereo mode packs L and R into one complex FFT)
  - averages power per bin, then integrates onto a 640-point log-frequency grid (fractional-octave smoothing)
  - adds the slope, updates peak hold, and computes meters from the samples that arrived since the last frame.
- A `Task` requests a redraw at ~30 fps.
- Both views receive every setting over a device-local `---spektra_cfg` bus. Clicking either view broadcasts `resetpeak`.
- Init is synchronous: `live.thisdevice → t b b b b b` sizes the ring buffer, sends the sample rate and buffer names, and re-sends all parameter values.

### How Groups work across tracks

Live runs tracks on separate threads, so Spektra never compares raw audio between tracks.

- **Tagging:** each Spektra records `plugphasor~`'s beat phase sample-aligned with its own audio. It folds its audio by **musical time**: 96 slots per beat for levels, a 4096-point coherent average for waveforms, per-16th energy per bar, per-16th note readings (1.0.6+), and 1024-slot full-band and 2–8 kHz level envelopes for attack and click (1.1.0+).
- **Publishing:** it writes that summary into its own `---spektra_pub` buffer~. Once a second, whether or not the transport is running, it announces itself in the shared `Dict spektra_groups`. The announcement carries its id, group, track name and colour from the Live API, track order, and `state` (`live` / `stopped` / `silent`) with the number of analysed beats.
- **Reading:** the Group view and Pump find the members through that dict, read their buffers and line them up by beat position. Members with no analysed beat yet only appear in the waiting list.
- **Stability:** a member's buffer is re-read only when the beat count in its header changes. A failed or invalid read keeps the last good summary.
  - **Registry lifetime:** Max frees a JS `Dict`'s native peer when its JS garbage collector runs, and a named dictionary nothing references goes with it. Each script keeps one `Dict` for its whole life, and both device patches hold a `[dict spektra_groups]`, so the registry lives as long as any Spektra or Pump is loaded.
  - **Listing:** a member stays listed for 10 s after its last heartbeat. It's marked *not updating* after 4 s without one, and the mark clears once heartbeats are under 2 s old again (hysteresis). Leaving a group or deleting the device writes a *left* marker (tombstone), so views remove it at once. A registry entry that disappears without one is held, with its last data, until its 10 s are up.
  - **Analysis rate:** the Group view re-analyses immediately when you change the selection. Otherwise it waits until the data changes, then runs at most once a second, and never takes more than ~10% of the time (the interval grows to 10× the last analysis time). The compact **Grp** strip runs a lighter analysis, without the clash spectra, matrix or sections it doesn't draw.
  - **Smoothing:** matrix values are smoothed across analyses, and the *active* threshold has hysteresis, so loops with silent bars don't flip in and out.
  - **Holding:** if every member briefly disappears, the view keeps drawing the last analysis for 6 s before it shows the waiting screen.
  - **Header:** *N waiting* counts only tracks that have never analysed a beat. While every track is stopped the header says *stopped: holding the last analysis*, and nothing is re-analysed.
  - **Selection:** each view remembers the last shared pair it saw. If the registry's `sel_` entry goes missing, the view keeps that pair and writes it back.
  - **Console:** each view prints one line, at most every 3 s, when its member set changes or it falls back to the waiting screen, with the reason.
  - **Mixed versions:** each Spektra's summary starts with the 1.0.x layout, and newer data is appended after it (header slot 9 = layout minor). An older Group window reads the common part. A newer one reads an older member and, for readings that need newer data, says *update Spektra on <track>* instead of guessing.
- **Clip lengths don't matter:** Spektra folds each track by Live's beat, so 2-, 3- and 4-bar loops playing together are fine. The header's *song bar N* is Live's song position, not a sum of clip lengths. Per-bar values in **Sections** naturally change as loops of different lengths phase against each other; that's the music, not a glitch.
- **Drawing (1.1.2):** every view asks for a redraw through one scheduler (`render-gate.js`). It asks only while it is shown, only when something it shows changed, and only while Max is actually painting it:
  - The strip view that is hidden by **View** is also out of the device's presentation, so the two strip views never share screen area.
  - A closed window asks for nothing, from load on.
  - A Spektra Live isn't displaying (another track is selected) drops to two requests a second.
  - Publishing runs on its own timer, independent of drawing.
  - A failed theme-colour read keeps the last good colours.
  - An error while drawing drops only one layer, never the whole frame.
- **Latency before Spektra:** Live's delay compensation ([Live 12 manual](https://www.ableton.com/en/live-manual/12/working-with-instruments-and-effects/#device-delay-compensation)) lines up the tracks' audio, but beat-time information can be out of sync for devices that sit after a device with latency ([Delay Compensation FAQ](https://help.ableton.com/hc/en-us/articles/209072409-Delay-Compensation-FAQ)). Spektra records each track's audio together with Live's beat position, so a track's timing readings can be off by up to that latency. Spektra adds up the latency Live reports for the devices before it. Inside a Rack it also counts what sits before the Rack. It shares the sum with the group (layout minor 5) and shows it. It doesn't shift any reading.
- **Rule:** put Spektra last on each track, but keep devices that add latency after Spektra (a Limiter's lookahead, some plug-ins). Switching such a device off doesn't remove its latency; move it after Spektra.

## Known issues in 1.6.1

1. **Overlap is also measured for parts that play together**, such as two leads or a bass and an acid line, and can show a long overlap there that isn't a fault. Read Overlap for a kick into a bass.
2. **For time shifts, use Align Delay placed before Spektra.** Spektra may not see a Track Delay.
3. **A device that adds latency before Spektra can shift that track's timing readings.** Spektra shows the latency but doesn't correct the readings. Move the device after Spektra.
4. **Pump's Band Sub and Low turn the bass's phase even with no ducking**, because of the crossover. Insert Pump before you correct phase.
5. **Spektra XenoPineal counts four beats per bar**, and after a start at a new song position its first bar plays what was prepared for the old one.
6. **A XenoPineal write can take two or three steps of Live's Undo**: the Live 12 API has no call to group them. **Revert last write** undoes it in one press.

## Known limitations

- Spektra can't see latency on other tracks that feed the one it sits on, such as the tracks inside a Live group. It reads the latency Live reports for devices, not Track Delay.
- If the big window doesn't auto-resize, the analyzer stays at 900×500 (the JS window API is wrapped in `try`).
- Groups need the transport running to analyse; stopped tracks are listed but not analysed. The analysis averages the last ~5 beats, so it takes a bar or two to settle after changes.
- A Spektra hears only its own track. Groups can't read the tracks inside a Live group from the group track.
- Follow mode lines the curve up with the followed track's average hit position in the beat. It doesn't listen to that track's audio, so it doesn't react to individual off-grid hits.
- The Groups' waveforms (and so Clash, pitch and the time–frequency view) stop at about 4.9 kHz at 145 BPM (lower at slower tempos): the attack and click are the only readings above that.
- Still not built: dual curves on one spectrum, LUFS.
