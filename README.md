# Spektra

Free Max for Live devices for Ableton Live 12 Suite that show how kick, bass and lead work together.

- **Spektra** is a spectrum analyzer with peak hold, freeze and stereo meters. Put one on each track and *Groups* compares them: tuning, phase, overlap and level, with a list of what to fix first.
- **Spektra Pump** ducks the bass in time with the beat, on the sub only if you want.
- **Spektra XenoPineal** generates psy and tek parts for the track it sits on: it plays them in time with Live, writes them into clips or arrangement sections, or transforms the selected clip. It plays the right pads of a Drum Rack.
- All of them have a **Skin** menu: Classic, or one of five animated displays. XenoPineal adds four stompbox skins of its own.

**[Website and guides](https://rawdatalabs.github.io/spektra/)** · **[Download 1.6.1](https://github.com/RawDataLabs/spektra/releases/tag/v1.6.1)** · [Changelog](CHANGELOG.md)

![The Groups window comparing the kick with the bass, with Spektra and Spektra Pump above it](site/guide/images/spektra-groups-dark.png)

![Spektra in the device strip and its Big View window](site/guide/images/spektra-mockup-dark.png)

*Both pictures come from the browser mockups, which run the devices' own drawing code on a made-up test signal. [Try them](https://rawdatalabs.github.io/spektra/guide/mockup/groups.html).*

## Install

You need **Ableton Live 12 Suite with Max 9**.

1. Download `Spektra-1.6.1.zip` from the [release](https://github.com/RawDataLabs/spektra/releases/tag/v1.6.1), or take the files in [`devices/`](devices).
2. Keep all the files together in one folder, for example `~/Music/Ableton/User Library/Presets/Audio Effects/Max Audio Effect/Spektra/`. The `.js` files are fallback copies of code that is also inside the devices.
3. In Live, drag **Spektra** onto each track you want to compare, last in the chain. Devices that add latency, such as a Limiter with lookahead, go after it.
4. Set the same **Group** letter on all of them, press **Play**, then press **⤢ Group** on any of them.
5. **Spektra XenoPineal** is a MIDI effect: put it first on a MIDI track, before the instrument, pick a **Kit** and press **Play**, or use **Write clip** / **Write arrangement** ([how](docs/reference.md#spektra-xenopineal)).

If a display stays empty, see [install](docs/reference.md#install) in the reference.

## Known issues in 1.6.1

- Overlap is also measured for parts that play together, such as two leads or a bass and an acid line, and can show a long overlap there that isn't a fault. Read it for a kick into a bass.
- For time shifts, use **Align Delay** placed before Spektra. Spektra may not see a Track Delay.
- A device that adds latency before Spektra can shift that track's timing readings. Spektra shows the latency but doesn't correct the readings: move the device after Spektra.
- Pump's Band **Sub** and **Low** settings turn the bass's phase even with no ducking. Insert Pump before you correct phase.
- Spektra XenoPineal counts four beats per bar. After you start at a new song position, its first bar plays what was prepared for the old one.
- A XenoPineal write can take two or three steps of Live's Undo (the Live 12 API has no call to group them). **Revert last write** undoes it in one press.

## More

- [Guide](https://rawdatalabs.github.io/spektra/guide/): spectrum analysis, mixing, kick and bass, genres and MIDI patterns
- [Reference](docs/reference.md): every control, how it works, limits
- [Development](docs/development.md): layout, build, tests and releases
- [Spektra Alien](experiments/alien-skins/README.md): the earlier experimental version of the skins, built on an early prototype. The skins are now in Spektra and Spektra Pump.

## Licence

[MIT](LICENSE), RawData Labs. Not affiliated with Ableton or Cycling '74.
