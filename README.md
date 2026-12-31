# Spektra

Free Max for Live devices for Ableton Live 12 Suite that show how kick, bass and lead work together.

- **Spektra** is a spectrum analyzer with peak hold, freeze and stereo meters. Put one on each track and *Groups* compares them: tuning, phase, overlap and level, with a list of what to fix first.
- **Spektra Pump** ducks the bass in time with the beat, on the sub only if you want.

**[Website and guides](https://rawdatalabs.github.io/spektra/)** · **[Download 1.2.3](https://github.com/RawDataLabs/spektra/releases/tag/v1.2.3)** · [Changelog](CHANGELOG.md)

> [!IMPORTANT]
> The devices pass our offline checks, but most of it isn't confirmed in Ableton Live yet. One problem is confirmed there: [the small view flickers](#known-issues-in-123). Try them on a copy of your Set, and [tell us what you see](https://github.com/RawDataLabs/spektra/issues).

![The Groups window comparing the kick with the bass, with Spektra and Spektra Pump above it](site/guide/images/spektra-groups-dark.png)

![Spektra in the device strip and its Big View window](site/guide/images/spektra-mockup-dark.png)

*Both pictures come from the browser mockups, which run the devices' own drawing code on a made-up test signal. [Try them](https://rawdatalabs.github.io/spektra/guide/mockup/groups.html).*

## Install

You need **Ableton Live 12 Suite with Max 9**.

1. Download `Spektra-1.2.3.zip` from the [release](https://github.com/RawDataLabs/spektra/releases/tag/v1.2.3), or take the files in [`devices/`](devices).
2. Keep all the files together in one folder, for example `~/Music/Ableton/User Library/Presets/Audio Effects/Max Audio Effect/Spektra/`. The `.js` files are fallback copies of code that is also inside the devices.
3. In Live, drag **Spektra** onto each track you want to compare, last in the chain.
4. Set the same **Group** letter on all of them, press **Play**, then press **⤢ Group** on any of them.

If a display stays empty, see [install](docs/reference.md#install) in the reference.

## Known issues in 1.2.3

- The small view flickers when you move the mouse over it while Big View is closed. This is confirmed in Live, and only on the last Spektra in a chain.
- *What to fix* can suggest Pump for an overlap where Pump can't help: when the first bass note starts at or after 25% of the beat. Shorten the kick's decay instead.
- Pump's Band **Sub** and **Low** settings shift the bass's phase even with no ducking. Insert Pump before you correct phase.
- For time shifts, prefer **Align Delay** placed before Spektra. We haven't verified whether Spektra sees Track Delay.
- The predicted result for the 2nd harmonic can be wrong when the lead has almost no real 2nd harmonic.

## More

- [Guide](https://rawdatalabs.github.io/spektra/guide/): spectrum analysis, mixing, kick and bass, genres and MIDI patterns
- [Reference](docs/reference.md): every control, how it works, limits
- [Live checklist](docs/live-checklist.md): what to test in Live, and what to send us if a view flickers
- [Development](docs/development.md): layout, build, tests and releases
- [Spektra Alien](experiments/alien-skins/README.md): an experimental version with animated displays, built on an early prototype. No Groups and none of the later fixes.

## Licence

[MIT](LICENSE), RawData Labs. Not affiliated with Ableton or Cycling '74.
