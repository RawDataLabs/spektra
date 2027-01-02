# Checklist for testing in Live

Steps for checking a build in Ableton Live.

## Spektra

- [ ] **1 kHz sine** (Operator, sine, or a test tone): the peak sits on the 1k grid line and the hover readout says ~1.00 kHz / B5 +21c.
- [ ] **Sweep** (automate an oscillator's pitch): the peak tracks smoothly from 20 Hz to 20 kHz.
- [ ] **Mono source**: **S** (Side) shows nothing (curve at the floor) and correlation reads +1.00.
- [ ] **Phase-inverted R** (Utility, invert R): correlation goes to −1 and M collapses.
- [ ] **FFT / Avg / Smooth / Slope / Range** each visibly change the curve; Freeze leaves a dashed ghost; clicking the display resets peaks.
- [ ] **Save and reload the Set**: every control comes back as you left it, and Freeze is off.
- [ ] **Theme switch** (Settings → Theme & Colors): display and accent follow the theme without reloading.
- [ ] **⤢ Big View** opens a floating window that stays on top. Resizing it resizes the analyzer.
- [ ] **CPU**: 5–10 instances on different tracks stay light. Hidden devices (other track selected, collapsed, window closed) stop analysing.
- [ ] **No console errors**: open the device in Max (Edit) and check *Window → Max Console* while it runs.
- [ ] Audio is bit-identical with the device on and off (null test against a copy of the track).

## Groups and Pump

Transport playing.

- [ ] Put Spektra on 3+ tracks in Group A. Within a few bars, the Group window lists them by their Live track names and colours, in track order.
- [ ] Rename a track or change its colour: the Group window follows within ~5 s.
- [ ] Pick a kick track as LEAD and a bass as COMPARE. Lengthen the kick's decay and the overlap grows; shorten it and you get *clean handover*.
- [ ] Duplicate a track and invert its polarity (Utility, Phase L+R): with that pair selected, the waveform card says *flip polarity*.
- [ ] Widen a pad's low end: MONO BELOW 120 Hz flags that track.
- [ ] Set one track's Group to –: it disappears from the window. Delete a device: it disappears within ~4 s.
- [ ] With the transport **stopped**, put Spektra on two tracks in Group D: the Group window lists both as *waiting for Play*. Press Play: both are analysed within a bar. Stop again: the analysis stays on screen.
- [ ] Spektra on a Live group track and on one track inside it, both in Group D: the window shows two members, the bus (named after the group track) and the inner track.
- [ ] Spektra Pump on a bass, **Follow** set to the kick, Psy roll: the bass sub ducks under each kick while the bass's mids keep their level (solo it with Spektra on S/M to check). With Pump on, the bass's handover phase in the Group window moves (the crossover turns the phase). **Pump Off** nulls against the dry track.
- [ ] Pump with the transport **stopped** and a Spektra on the kick in the same Group: *follows — pick* steps to the kick and the display says *Kick: waiting for Play*. Press Play: the playhead and GR meter move, the kick's level shape appears and *hit* lines up with it. Stop: the shapes stay.
- [ ] Pump with no Spektra in its Group says *No Spektra in Group A yet*; with Group – it says *Group is –*.
- [ ] Save and reload the Set: the Group, Key, View, pair selection and Pump curve and source all come back.

## Stopped-transport flicker (1.0.5)

Spektra on 3 tracks in one Group, Group window open, a second Group window or **Grp** view on another track, *Window → Max Console* open.
- [ ] The console shows one `Spektra Groups 1.4.1 loaded` line per view. If it shows an older number, Live is still using an old copy.
- [ ] Play for a few bars, pick a pair, then **stop** and leave it stopped for 2 minutes. The window keeps "3 tracks · stopped: holding the last analysis", never shows the waiting screen or "N waiting", and the pair in every window stays the same.
- [ ] While stopped, set one track's Group to –. It leaves the window within a second, and the console prints one *left the group* line.
- [ ] The console stays quiet while nothing changes. Any line it prints names the track and the reason (*left*, *moved*, *registry entry missing*, *dropped: no heartbeat for 10 s*, *showing the waiting screen: …*): send those lines if the flicker comes back.

## Kick pitch, click and time–frequency (1.1.0)

A kick (e.g. DS Kick, tuned to a known note) and a bass on its root, both with Spektra in one Group, transport playing, LEAD = kick, COMPARE = bass, BAND Sub.
- [ ] Waveforms › **PITCH**: the kick's curve falls from its start into a flat tail, and the tail note matches the note you tuned (also check with Spektra's spectrum at FFT 16384). Lengthen the kick's pitch envelope: the settle time grows, and with a long enough sweep and a short decay the card says *still falling*.
- [ ] Clash › **TIME-FREQ**: the kick's sweep and the bass notes are visible, with the measured curves on top.
- [ ] Pair card **Attack / click**: turning the kick's click layer up raises the click level; a slower amp attack on the bass raises its attack time.
- [ ] Mixed versions: replace the bass's Spektra with 1.0.6 (or 1.0.5). The window keeps both tracks and says *update Spektra on Bass (1.1.0+) to see attack and click*, with no waiting screen.

## What to fix (1.2.0)

Kick and bass with Spektra in one Group, plus a wide pad, transport playing, Group window open.
- [ ] *What to fix* lists the problems worst first, each with its value, target and one fix, and hovering a row shows the full fix. With a long kick tail, the overlap comes first.
- [ ] Press **Capture before**, shorten the kick's decay: the overlap row shows *(before … ms)*, then disappears and is listed as *fixed* with before → now.
- [ ] Widen the pad's low end: *Sub not mono: Pad* appears. Utility Bass Mono 120 Hz on the pad clears it.
- [ ] Turn the bass's oscillator retrigger off (free-running): no tuning, phase or layer problem is listed for it.
- [ ] Headroom line: grey, never a problem. The track peaks roughly match each track's Spektra peak meter. Lower a fader: the reading doesn't change (it's before the faders), which is why it tells you to read the master's meter.
- [ ] Select a pair with a wave r between 0.2 and 0.5 (kick vs bass usually): no WAVE pill, no flip or delay advice anywhere.
- [ ] Capture with an overlap listed, then select another pair: the overlap row turns grey, *not checked now (select Kick → Bass)*, never *✓ fixed*. Mute the bass for half a minute: *not checked now (Bass is silent)*.
- [ ] Capture in Sub, then switch BAND to Full: the capture button reads *BEFORE (Sub)*, pair rows show no before values, and a captured tuning or overlap row reads *not checked now (switch to Sub)*, never *✓ fixed*.
- [ ] Turn the bass oscillator's retrigger off: the header reads *TUNE n/a* (grey); the card says *Nothing found in what was checked* and *not judged: tuning, phase, layers (Bass varies beat to beat)*; the strip says *Nothing found, partly checked* on a grey panel, not a green *Nothing to fix*.
- [ ] Put a wide pad in the same range as the bass: What to fix names *Bass / Pad* as loud together in the matrix, while the checks stay on the selected pair.
- [ ] Grp strip on the bass: one problem, readable, or *Nothing to fix*.
- [ ] Mixed versions: a 1.1.x Spektra in the group is analysed; the headroom line says *update Spektra on X (1.2.0+) for its peak*.

## Waveforms, PHASE and VIEWS (1.3.0)

Kick and bass with Spektra in one Group, plus a pad, transport playing, Group window open, LEAD = kick, COMPARE = bass, BAND Sub.
- [ ] Waveforms › **WAVE**: both tracks and a brighter sum line on one scale. Lengthen the kick's decay: the amber overlap area and its ms grow; the badge turns red with it.
- [ ] Press **Capture before**, shorten the kick's decay: the faint before lines stay behind the live ones and the tail shrinks against them. Select another pair: a line says the before picture is hidden. Clear the capture: the ghost goes.
- [ ] Shift the bass with Align Delay (before Spektra) by 1–3 ms, or flip it with Utility: in **PHASE** the bass sine slides or flips, the angle changes, and the sum line grows or shrinks. *settling…* shows for several beats after each change.
- [ ] Detune the bass by 50 c: PHASE shows *No phase picture* with *tune first* and *open PITCH*.
- [ ] **⤢** enlarges Waveforms over the left column; the tail zoom, *wave r against shift* (no best shift for kick vs bass) and one row per track appear. Click a track row: it becomes COMPARE.
- [ ] **VIEWS**: switch cards off and on; the rest fill the window with no gaps. Try *Kick + bass* and *Mix check*. Try to switch off the last card: it stays. Save and reload the Set: the same cards come back. A Set saved with 1.2.3 opens with all cards.
- [ ] Hide What to fix: the header chips still show the overlap.
- [ ] Make the window small: cards that don't fit fold to their title bars, and *VIEWS* brings them back when you hide others.
- [ ] Move the mouse over the small Spec view and over the Grp strip for a while, with Big View closed and the transport stopped: note whether either flickers.

## Issue board (1.4.0) and mono sub (1.4.1)

Kick and bass with Spektra in one Group, plus a pad with a wide sub, transport playing, Group window open (LEAD = kick, COMPARE = bass, BAND Sub). Press **ISSUES** (top right).
- [ ] Within 2–4 bars the kick's overlap (if the kick rings into the bass) and the pad's *Sub not mono* appear, each with *since bar n*, the pair and band (*Kick → Bass · Sub*) or the track, typical / worst / target and the strip filling bar by bar. They don't move while you read.
- [ ] Put **Utility → Bass Mono 120 Hz** before the pad's Spektra: the issue reads **IMPROVING 1/4 … 3/4**, then **✓ FIXED** after 4 bars, and stays listed.
- [ ] Shorten the kick's decay: the overlap goes the same way. Lengthen it again: the **same** entry reopens (*came back bar n*).
- [ ] Switch BAND to **Low** for 4 bars: the Sub issues show grey bars and *not checked now: select Kick → Bass, Sub*; none turns fixed. Click that text: Sub is selected again.
- [ ] Stop the transport for a while: the board doesn't change.
- [ ] Click a folded chain line: the whole chain opens, one at a time, with the track names from Live.
- [ ] Make the window as small as it goes with 4+ issues: ◀ ▶ page through all of them and open each chain; nothing is cut off.
- [ ] **✕** an open issue: it doesn't return while it's still a problem. **CLEAR FIXED** removes the fixed ones.
- [ ] A pad kept as *Sub not mono*: high-pass it at ~150 Hz with EQ Eight before its Spektra. It reads **NO SUB LEFT n/4**, then **✓ NO SUB LEFT**. Mute the pad instead: the issue stays open.
- [ ] A wide acid line high-passed at 150 Hz raises no *Sub not mono*; the same line without the high-pass does.
- [ ] A track with nothing below 120 Hz, selected as COMPARE in BAND Sub, reads *has nothing below 120 Hz*, not *is silent*.

## Skins (1.5.0)

Spektra on 3+ tracks in one Group, one with Spektra Pump, transport playing.
- [ ] A new Spektra and a new Pump show **Classic** and **Calm** off. A Live Set saved with 1.4.1 opens with Classic and looks as before.
- [ ] Step Spektra's **Skin** through Dome, Terrain, Signal, Glyph and Bloom: the strip and Big View change at once; hover shows Hz, dB and note; FROZEN and channel badges show; the meters move.
- [ ] The Group window and the **Grp** view take the skin's colours; their cards and numbers are the same as with Classic. Track names and warnings stay readable in Live's dark, mid and light themes.
- [ ] Pump's **Skin**: a layer moves under the curve; dragging, adding and deleting points works as in Classic.
- [ ] Stop the transport: an animated skin keeps moving. Turn **Calm** on: it stands still; hover and parameter changes still update at once.
- [ ] Save and reload the Set: Skin and Calm come back on each device.
- [ ] CPU (Live's CPU meter, Max Console `stats` with alt-click): 8 Spektras on Dome or Terrain with one Big View open, playing and stopped; then the same with Calm on, and with Classic.
- [ ] A 1.4.1 Spektra in the same Group as 1.5.0 Spektras: it is listed and analysed as before.

## Latency before Spektra (1.5.1)

About 10 minutes. The question: does a device with latency before Spektra shift that track's timing readings, which way, and by how much?

**Set up**

1. New Live Set, 145 BPM. Options menu: **Delay Compensation** on.
2. Make an audio track named **Kick A** with a one-bar loop of a kick on every beat. Duplicate the track and name the copy **Kick B**.
3. Put **Spektra** on both, as the only device. Set **Group** to **A** on both.
4. Press Play. On Kick A, press **⤢ Group**. Set LEAD = **Kick A**, COMPARE = **Kick B**, **BAND** = Sub. Wait 4 bars before each reading below.

**Where to look, every time**

- The **chip**: the amber text in Kick B's Spektra (the small view).
- The **card**: under **WHAT TO FIX** in the Group window, *Layers … out of time*. It reads, for example, *wave r 1.00, 6.0 ms apart* and *Align Delay on Kick A +6.0 ms*. Write down the **ms apart** and the **track** it names. Without a card, write "none".

**Steps**

- [ ] **1. Nothing added.** No chip, no card.
- [ ] **2. Limiter before Spektra.** On Kick B, put Live's **Limiter** to the left of Spektra, **Lookahead** = 6 ms. Kick B's Spektra shows *Latency before Spektra … ms*, and the Group window shows *+… ms latency* next to Kick B. Write down the chip and the card.
- [ ] **3. Limiter off.** Switch the Limiter off with its round button. Write down whether the chip stays (hover it: *Limiter … ms (off)*) and the card. Switch the Limiter on again.
- [ ] **4. Limiter after Spektra.** Drag the Limiter to the right of Spektra. The chip goes. Write down the card.
- [ ] **5. Track Delay.** Delete the Limiter. In the mixer, set Kick B's **Track Delay** to +5 ms. There is no chip. Write down the card. Set the Track Delay back to 0.

**What to write down**

| Step | Chip (ms) | Card: ms apart | Card: Align Delay on |
|---|---|---|---|
| 1. Nothing added | | | |
| 2. Limiter before Spektra | | | |
| 3. The same, Limiter off | | | |
| 4. Limiter after Spektra | | | |
| 5. Track Delay +5 ms | | | |

**What it tells**

- Step 2 has a card and step 4 doesn't: latency before Spektra shifts the readings. *Align Delay on Kick A* means Kick B reads behind Kick A; *on Kick B* means ahead of it.
- Steps 2 and 4 both have no card: it doesn't shift them, and the chip isn't needed.
- Step 5 has a card: Spektra sees Track Delay. No card: it doesn't.

**If there's time**

- [ ] Put the Limiter and Spektra in one Audio Effect Rack, then the Limiter before the Rack: the same chip both times.
- [ ] Open **⤢ Big View** with the Limiter before Spektra: the same chip shows in its header within about 5 s, in Classic and in one other **Skin**.
- [ ] Save, close and reopen the Set: the chip comes back, and the Max Console shows no errors.

## Small Spec view flicker (1.1.2)

Fixed in 1.3.0; keep these checks to make sure it stays fixed.

Spektra on 8 or more tracks (most of them in one Group), select one of those tracks, View = **Spec**, *Window → Max Console* open. Do each step once while Live plays and once while it is stopped.
- [ ] The console shows `Spektra Groups 1.4.1 loaded` lines (1.1.2 or later).
- [ ] Big View **closed**: watch the small Spec view for 30 s. It doesn't flicker. While stopped with silent tracks, it settles and stays still (peaks fall to the floor, then nothing moves).
- [ ] Big View **closed**: move the mouse over the small view of the last Spektra in a chain, then of an earlier one. Neither flickers.
- [ ] **Open** Big View: both views draw steadily.
- [ ] **Resize** Big View by dragging its corner for a few seconds: the small view keeps its steady updates; Big View follows the new size in steps and ends exactly at the final size.
- [ ] **Close** Big View again: the small view still doesn't flicker. Reopen it: it shows the current audio at once.
- [ ] Switch View to **Grp** and back to **Spec** a few times: each switch shows a current picture at once, with no frame of the other view.
- [ ] Save the Set with View = Grp, reload it: the Grp view comes back and nothing flickers.
- [ ] **Alt-click** the small view: the console gets one line per view of that device (strip Spec, strip Grp, Big View, Group window). With View = Spec and both windows closed, *strip Grp*, *Big View* and *Group window* show 0.0 redraw requests/s.

### If the small view still flickers

Alt-click it during the flicker and send the four console lines. They separate the remaining suspects:
- *strip Spec* with **paints without a request** close to its paints/s: Max or Live repaints the view from outside (not Spektra's redraws).
- *strip Spec* with **paint avg** or **slowest** above ~15 ms: the main thread is short of time; note how many tracks have Spektra.
- **paint errors** above 0: a drawing error (the console has one line naming the layer).
- *strip Grp*, *Big View* or *Group window* with redraw requests above 0.0 while hidden or closed: a scheduling bug; please report.

Then try, one at a time, and note which one stops it:
1. Set **Group** to – on every Spektra (this stops publishing and the shared registry).
2. Open Big View and leave it open.
3. Remove the Spektras on other tracks one by one, and note the count at which the flicker stops.

## Spektra XenoPineal (1.6.0)

Set: 4 MIDI tracks named *Kick* (Drum Rack with pads named *Kick*, *Closed Hat*, *Open Hat*, *Clap*), *Bass* (Simpler or a synth), *Acid* (a synth), *Hats* (the same Drum Rack). Spektra XenoPineal first on each. Tempo 144, 4/4.

- [ ] **Load:** each strip shows its instrument and lane: *Kick → 36 Kick*, *Bass (from the track name)*, *Hats → 42 Closed Hat / open 46*. The Pad menu lists the Drum Rack's pads. Kit *Prog roll · F minor 144*, Scale pedal *F Minor*, Play off, Write 16 bars, Thru on. No notes while stopped.
- [ ] **Big View on a new Set (1.6.1):** a new Set with no Spektra anywhere, one MIDI track, XenoPineal on it. Open **⤢ Big View** before anything else: the window shows the pedalboard and the lane stack at once (no patch objects, no cords), and can't be resized. Change the Kit in the strip: the window follows within a second. Close and reopen it, save and reopen the Set: the same. With XenoPineal on two tracks, each Big View shows its own device's lane highlighted and kit.
- [ ] **Buttons (1.6.2):** a fresh XenoPineal: Play is off, Thru on, the footswitches as the kit sets them. Press each of Write clip, Write arrangement, Transform clip, Revert last write, Fill and Mutate once: every press shows a banner on the pedalboard and a status line (what was written and where, or the reason). Deselect everything on the track and press Write clip in the Session view (a new clip in the first empty slot), then in the Arrangement view with the loop off (at the insert marker) and on (over the loop). Map Write clip to a MIDI key or automate Fill: it works the same.
- [ ] **Play:** press Play on all four and start the transport. The lanes play in time with the metronome from bar 1, with no stuck notes after stop. Start at bar 9: notes from bar 10 on are right.
- [ ] **Live changes:** footswitch Acid off on the Acid track: the next bar changes. Press Fill: a fill at the end of the next bar. Press Mutate: the Bloom window grows a branch. Sweep Trip: the ghost arcs move.
- [ ] **Thru:** play the keyboard into the Bass track: notes pass with Thru on, not with it off.
- [ ] **Automation menu:** *Acid density build* on the Acid track: the Density knob (marked A) steps up every 8 bars while playing.
- [ ] **Write clip, new:** select an empty slot on the Bass track, Write clip: a 16-bar clip *XenoPineal Bass · Prog roll…* with notes in F minor. Revert deletes it.
- [ ] **Write clip, Replace / Merge:** select that clip, change the kit, Write clip: notes replaced. Merge: old notes stay, new ones added. Select a clip on another track: the strip says to select a clip on this track, nothing changes.
- [ ] **Write arrangement:** Arrange At *Sections* on the Acid track: six clips at bars 1, 17, 33, 65, 81, 113 named *Acid · Intro* … *Acid · Outro*; the drops busier than intro and break. Add locators *Intro* (bar 1), *Drop* (bar 9), *Break* (bar 25), Arrange At *Locators*: three clips on them. Revert deletes them.
- [ ] **Transform:** select a hand-played MIDI clip on the Bass track, Transform clip: notes move into F minor, off-beat notes get 85% probability in the clip's note view, velocity range set. With Fill on, fill notes in the last bar. Revert restores the clip exactly.
- [ ] **Undo:** after each write, note how many Cmd+Z steps Live needs to undo it (expected 1–3; Revert is always one press).
- [ ] **Push:** the banks *Acid*, *Chance*, *Seed Roll*, *Fill Arc*, *Pedals 1*, *Pedals 2* show the pedal parameters; automating *Acid Accent* in a clip moves the knob in the display.
- [ ] **Save / reopen:** move a pedal in the chain, edit steps in the Big View, change the kit, save, close, reopen: chain, steps, kit, lane and pad override come back; no kit reload over the edits.
- [ ] **Skins:** a new XenoPineal opens in Psychedelic (Spektra and Pump stay Classic). All ten skins in the strip and the Big View, in Live's dark, mid and light themes: labels and values readable, LEDs clearly on or off, Tek's strobe on the beat only while playing. Calm stops every skin's motion.
- [ ] **Instrument change:** swap the Drum Rack for Simpler on the Kick track: the strip shows Simpler and the kick plays C3.

## Check in Live and Max

Everything above. In particular:

- that Max 9 loads the embedded `v8ui` source (otherwise it falls back to `spektra.js` next to the device)
- that `---` names are substituted inside the init message box
- `max.getcolor("live_lcd_bg")` theme tracking
- the floating window's `window flags float` and auto-resize (`patcher.wind.size`)
- real CPU use
- the Groups plumbing in Live:
  - `Dict` sharing across devices
  - `LiveAPI` track name and colour lookup from `v8ui`
  - `plugphasor~` / `plugsync~` timing
  - `gen~` accepting `x0…y7` / `offset` Param messages
  - `script show/hide` of the stacked displays.
