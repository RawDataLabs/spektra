/*
 * Spektra pack 1 (kits, patterns, automation curves) and its loader, from the Spektra Synth work.
 * Data: SPEKTRA_PACK_DATA; loader: SpektraPack.load().toPedals(S, kitId), .applyPedals(S, curveId, bar), .pedalsLane(...).
 */
var SPEKTRA_PACK_DATA = {
 "format": "spektra-pack",
 "version": 1,
 "name": "Spektra pack 1",
 "stepsPerBar": 16,
 "stepFormat": "null = rest, or { v: velocity 1-127, n: semitones from root (drum lanes: 0 closed hat / kick, 1 open hat), l: length in 16ths, a: accent, s: slide into the next note }",
 "lanes": [
  "kick",
  "bass",
  "acid",
  "lead",
  "lead2",
  "stab",
  "hats"
 ],
 "acid": {
  "styles": {
   "psy": {
    "base": 260,
    "sweep": 2.2,
    "envOct": 3.6,
    "accOct": 1.4,
    "dec": 0.085,
    "q": 5.5,
    "drive": 3.2,
    "phPer": 4,
    "phFb": 0.55,
    "phMix": 0.5,
    "pulse": 0.65,
    "pulseDiv": 4,
    "pulseShape": "gate",
    "dl": 0.75,
    "dlFb": 0.3,
    "dlMix": 0.18,
    "len": 0.5,
    "glide": 0.045
   },
   "goa": {
    "base": 330,
    "sweep": 2.8,
    "envOct": 3,
    "accOct": 1.2,
    "dec": 0.24,
    "q": 8,
    "drive": 2,
    "phPer": 16,
    "phFb": 0.7,
    "phMix": 0.55,
    "pulse": 0.3,
    "pulseDiv": 2,
    "pulseShape": "sine",
    "dl": 0.75,
    "dlFb": 0.55,
    "dlMix": 0.32,
    "len": 0.75,
    "glide": 0.08
   }
  },
  "stages": [
   "dry",
   "filter",
   "drive",
   "phaser",
   "pulse",
   "delay"
  ],
  "source": "Public guide, genres.html ACID_STYLE / ACID_STAGES (same as groove.js)."
 },
 "patterns": [
  {
   "id": "groove-kick",
   "lane": "kick",
   "name": "Four on the floor, F1 kick",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 4,
   "steps": [
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Private groove page, MIDI/Kick.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Convention",
   "note": "Kick on every beat.",
   "rootName": "C1"
  },
  {
   "id": "groove-bass",
   "lane": "bass",
   "name": "Rolling K-B-B-B on F0",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 29,
   "bars": 4,
   "steps": [
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 0,
     "l": 0.708,
     "a": true,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.708,
     "a": false,
     "s": false
    }
   ],
   "source": "Private groove page, MIDI/Bass.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Convention",
   "note": "Three 16ths after each kick, velocities 96 / 118 / 104 so the middle note pushes.",
   "rootName": "F0"
  },
  {
   "id": "groove-lead",
   "lane": "lead",
   "name": "3-against-4 cell lead",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 65,
   "bars": 4,
   "steps": [
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 12,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 15,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 19,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 7,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 12,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 15,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 20,
     "l": 0.917,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 12,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 8,
     "l": 0.917,
     "a": true,
     "s": false
    },
    {
     "v": 92,
     "n": 15,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null
   ],
   "source": "Private groove page, MIDI/Lead.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Own",
   "note": "A 3-note cell (F C Ab) over 16ths, so it lands differently on each beat; bars 3-4 lift the middle note to Db; a breath at the end of each bar.",
   "rootName": "F3"
  },
  {
   "id": "groove-lead2",
   "lane": "lead2",
   "name": "Answering off-beat stabs",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 65,
   "bars": 4,
   "steps": [
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    {
     "v": 110,
     "n": 12,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 10,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 15,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    {
     "v": 110,
     "n": 12,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 14,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 19,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 15,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null
   ],
   "source": "Private groove page, MIDI/Lead2.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Own",
   "note": "Seven stabs on off-beats of bars 2 and 4, answering the lead.",
   "rootName": "F3"
  },
  {
   "id": "groove-acid",
   "lane": "acid",
   "name": "Acid A-A-A-B (F2)",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 4,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 1.042,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 1.042,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.042,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 1.042,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 5,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 1.042,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 8,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 3,
     "l": 0.542,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 12,
     "l": 0.542,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.042,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 0.542,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 1.042,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.542,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 10,
     "l": 1,
     "a": false,
     "s": false
    }
   ],
   "source": "Private groove page, MIDI/Acid.mid (144 BPM, F minor, 4 bars); same notes as groove.js. Same phrases as the guide's ACID_A / ACID_B.",
   "kind": "Own",
   "note": "Bars 1-3 phrase A, bar 4 turnaround B; accents velocity 120, slides written as overlaps. (4 bars: 16 accents, 6 slides, 9 held notes before rests, 15 rests.)",
   "counts": {
    "acc": 16,
    "sl": 6,
    "rest": 15,
    "long": 9
   },
   "rootName": "F1"
  },
  {
   "id": "groove-hats",
   "lane": "hats",
   "name": "Off-beat hats with quiet 16ths",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 42,
   "bars": 4,
   "steps": [
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    }
   ],
   "source": "Private groove page, MIDI/Hats.mid (144 BPM, F minor, 4 bars); same notes as groove.js.",
   "kind": "Convention",
   "note": "Loud on the off-beat 8th, quiet on the other 16ths, nothing on the beat.",
   "rootName": "F#1"
  },
  {
   "id": "guide-prog-roll-kick",
   "lane": "kick",
   "name": "Progressive psy kick",
   "bpm": 138,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"prog-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-prog-roll-bass",
   "lane": "bass",
   "name": "Progressive psy · rolling K-B-B-B",
   "bpm": 138,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "root": 30,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 96,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"prog-roll\".",
   "kind": "Convention (velocities are ours)",
   "note": "Bass on the three 16ths after each kick; the last 16th of the bar is left out so the ear leans into bar 1.",
   "rootName": "F#0"
  },
  {
   "id": "guide-prog-gallop-kick",
   "lane": "kick",
   "name": "Progressive psy kick",
   "bpm": 136,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"prog-gallop\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-prog-gallop-bass",
   "lane": "bass",
   "name": "Progressive psy · gallop K-·-B-B",
   "bpm": 136,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "root": 30,
   "bars": 1,
   "steps": [
    null,
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    null,
    null,
    {
     "v": 92,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.75,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"prog-gallop\".",
   "kind": "Own (a variant of the roll)",
   "note": "Two bass notes per beat, the 16th after the kick left empty so a longer kick tail has room.",
   "rootName": "F#0"
  },
  {
   "id": "guide-fullon-roll-kick",
   "lane": "kick",
   "name": "Full-on kick",
   "bpm": 145,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"fullon-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-fullon-roll-bass",
   "lane": "bass",
   "name": "Full-on · rolling K-B-B-B",
   "bpm": 145,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 29,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 94,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 94,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 94,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    },
    {
     "v": 94,
     "n": 0,
     "l": 0.7,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"fullon-roll\".",
   "kind": "Convention (velocities are ours)",
   "note": "All twelve bass 16ths on the root, short with no sustain; change the root every few bars, not inside the bar.",
   "rootName": "F0"
  },
  {
   "id": "guide-psytech-roll-kick",
   "lane": "kick",
   "name": "Psytech kick",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"psytech-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-psytech-roll-bass",
   "lane": "bass",
   "name": "Psytech · rolling 16ths in the gaps",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 33,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 80,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 80,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 80,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 80,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 0,
     "l": 0.55,
     "a": true,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"psytech-roll\".",
   "kind": "Own (built from a described convention)",
   "note": "Three 16ths after each harder kick, short notes, a push before each kick and an accent into the next bar.",
   "rootName": "A0"
  },
  {
   "id": "guide-psytech-offbeat-kick",
   "lane": "kick",
   "name": "Psytech kick",
   "bpm": 140,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 120,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"psytech-offbeat\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-psytech-offbeat-bass",
   "lane": "bass",
   "name": "Psytech · off-beat 8th bass",
   "bpm": 140,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 33,
   "bars": 1,
   "steps": [
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 96,
     "n": 0,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 104,
     "n": 12,
     "l": 1.5,
     "a": false,
     "s": false
    },
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"psytech-offbeat\".",
   "kind": "Own (built from a described convention)",
   "note": "One bass note on each off-beat 8th; the last one jumps an octave.",
   "rootName": "A0"
  },
  {
   "id": "guide-dark-roll-kick",
   "lane": "kick",
   "name": "Dark psy / forest kick",
   "bpm": 152,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"dark-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-dark-roll-bass",
   "lane": "bass",
   "name": "Dark psy / forest · rolling, one colour note",
   "bpm": 152,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "root": 28,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 86,
     "n": 1,
     "l": 0.6,
     "a": false,
     "s": false
    },
    {
     "v": 92,
     "n": 0,
     "l": 0.6,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"dark-roll\".",
   "kind": "Convention (the colour note is ours)",
   "note": "The roll with shorter notes for 150+ BPM and one minor-second colour note in the last beat.",
   "rootName": "E0"
  },
  {
   "id": "guide-hitech-roll-kick",
   "lane": "kick",
   "name": "Hi-tech kick",
   "bpm": 180,
   "key": {
    "root": "G",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"hitech-roll\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-hitech-roll-bass",
   "lane": "bass",
   "name": "Hi-tech · rolling at 180",
   "bpm": 180,
   "key": {
    "root": "G",
    "mode": "minor"
   },
   "root": 31,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 104,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 96,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 104,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 96,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 104,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 96,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 104,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 90,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    {
     "v": 96,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"hitech-roll\".",
   "kind": "Convention",
   "note": "The roll with half-16th notes: a 16th is only 83 ms at 180 BPM.",
   "rootName": "G0"
  },
  {
   "id": "guide-tekno-kick-kick",
   "lane": "kick",
   "name": "Tekno kick",
   "bpm": 172,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 127,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 127,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 127,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 127,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-kick\" kick.",
   "kind": "Convention",
   "note": "Four on the floor, tuned: the kick is the bass (no bass clip).",
   "rootName": "C1"
  },
  {
   "id": "guide-tekno-offbeat-kick",
   "lane": "kick",
   "name": "Tekno kick",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-offbeat\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-tekno-offbeat-bass",
   "lane": "bass",
   "name": "Tekno · short kick + off-beat bass",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 29,
   "bars": 1,
   "steps": [
    null,
    null,
    {
     "v": 104,
     "n": 0,
     "l": 1.4,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 98,
     "n": 0,
     "l": 1.4,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 104,
     "n": 0,
     "l": 1.4,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 98,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 110,
     "n": 12,
     "l": 0.6,
     "a": true,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-offbeat\".",
   "kind": "Own",
   "note": "Off-beat 8ths under a short kick, with an octave pickup on the last 16th.",
   "rootName": "F0"
  },
  {
   "id": "guide-tekno-acid-kick",
   "lane": "kick",
   "name": "Tekno kick",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 124,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-acid\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-tekno-acid-acid",
   "lane": "acid",
   "name": "Tekno · acid line between kicks",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 116,
     "n": 12,
     "l": 1.25,
     "a": true,
     "s": true
    },
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    {
     "v": 84,
     "n": 3,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 112,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 12,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 116,
     "n": 7,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 12,
     "l": 0.8,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"tekno-acid\", on the acid lane an octave up.",
   "kind": "Own",
   "note": "A 303-style line that avoids the kick steps, at tekno tempo. (3 accents, 3 slides, 6 rests.)",
   "counts": {
    "acc": 3,
    "sl": 3,
    "rest": 6,
    "long": 0
   },
   "rootName": "F1"
  },
  {
   "id": "guide-acid-303-kick",
   "lane": "kick",
   "name": "Acid techno kick",
   "bpm": 138,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 36,
   "bars": 1,
   "steps": [
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 110,
     "n": 0,
     "l": 0.5,
     "a": false,
     "s": false
    },
    null,
    null,
    null
   ],
   "source": "Public guide, genres.html GenreMIDI \"acid-303\" kick.",
   "kind": "Convention",
   "note": "Four on the floor.",
   "rootName": "C1"
  },
  {
   "id": "guide-acid-303-acid",
   "lane": "acid",
   "name": "Acid techno · 303 line",
   "bpm": 138,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 45,
   "bars": 1,
   "steps": [
    {
     "v": 116,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 84,
     "n": 12,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 112,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 84,
     "n": 3,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 116,
     "n": 12,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 7,
     "l": 1.25,
     "a": false,
     "s": true
    },
    {
     "v": 84,
     "n": 12,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 112,
     "n": 0,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html GenreMIDI \"acid-303\", on the acid lane an octave up.",
   "kind": "Own (built from described 303 rules)",
   "note": "One bar of 16ths around one root: octave jumps, rests, accents, slides and two colour notes (minor 3rd, 5th). (4 accents, 3 slides, 4 rests.)",
   "counts": {
    "acc": 4,
    "sl": 3,
    "rest": 4,
    "long": 0
   },
   "rootName": "A1"
  },
  {
   "id": "guide-acid-a",
   "lane": "acid",
   "name": "Acid phrase A",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 1.05,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.05,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.05,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html ACID_A.",
   "kind": "Own",
   "note": "Octave jumps, a minor-second rub and held notes before the rests. (4 accents, 1 slide, 3 held notes before rests, 4 rests.)",
   "counts": {
    "acc": 4,
    "sl": 1,
    "rest": 4,
    "long": 3
   },
   "rootName": "F1"
  },
  {
   "id": "guide-acid-b",
   "lane": "acid",
   "name": "Acid phrase B (turnaround)",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 5,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 8,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 3,
     "l": 0.55,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 1,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 10,
     "l": 1.05,
     "a": false,
     "s": false
    }
   ],
   "source": "Public guide, genres.html ACID_B.",
   "kind": "Own",
   "note": "Climbs through the 4th, 5th and minor 6th, then resolves into bar 1. (4 accents, 3 slides, 1 held note before rests, 3 rests.)",
   "counts": {
    "acc": 4,
    "sl": 3,
    "rest": 3,
    "long": 1
   },
   "rootName": "F1"
  },
  {
   "id": "mockup-psy-roll",
   "lane": "bass",
   "name": "Roll with a minor-third pickup (E)",
   "bpm": 140,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "root": 40,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    }
   ],
   "source": "Spektra Synth mockup, page.html PATTERNS[\"Psy roll bass\"].",
   "kind": "Convention",
   "note": "K-B-B-B with a G (minor 3rd) on the 15th step leading back to the root.",
   "rootName": "E1"
  },
  {
   "id": "mockup-arp",
   "lane": "lead",
   "name": "Minor arpeggio, up and back (F)",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 53,
   "bars": 1,
   "steps": [
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 12,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 10,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 100,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 15,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 12,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 10,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 100,
     "n": 7,
     "l": 0.55,
     "a": false,
     "s": false
    }
   ],
   "source": "Spektra Synth mockup, page.html PATTERNS.default (A minor), transposed down 4 semitones to F minor.",
   "kind": "Own",
   "note": "Root, 5th, minor 3rd, octave, then back down; rests on steps 2 and 10.",
   "rootName": "F2"
  },
  {
   "id": "pack-hats-open",
   "lane": "hats",
   "name": "Open hat on the off-beat",
   "bpm": 0,
   "key": null,
   "root": 42,
   "bars": 1,
   "steps": [
    null,
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 1,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 1,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 1,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 112,
     "n": 1,
     "l": 1,
     "a": true,
     "s": false
    },
    {
     "v": 46,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    }
   ],
   "source": "Original (this pack).",
   "kind": "Convention",
   "note": "Open hat on every off-beat 8th, closed ghost 16ths around it; the beat stays empty for the kick.",
   "rootName": "F#1"
  },
  {
   "id": "pack-hats-tek",
   "lane": "hats",
   "name": "Driving 16ths, accent ramp",
   "bpm": 0,
   "key": null,
   "root": 42,
   "bars": 1,
   "steps": [
    {
     "v": 70,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 60,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 70,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 60,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 70,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 52,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 104,
     "n": 0,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 60,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 84,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 66,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    },
    {
     "v": 118,
     "n": 1,
     "l": 0.25,
     "a": true,
     "s": false
    },
    {
     "v": 74,
     "n": 0,
     "l": 0.25,
     "a": false,
     "s": false
    }
   ],
   "source": "Original (this pack).",
   "kind": "Own",
   "note": "Every 16th, off-beats loudest; the last beat is lifted and opened to push into the next bar.",
   "rootName": "F#1"
  },
  {
   "id": "pack-stab-offbeat",
   "lane": "stab",
   "name": "Off-beat stab, moving top note (A)",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "root": 57,
   "bars": 2,
   "steps": [
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 7,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 118,
     "n": 3,
     "l": 1,
     "a": true,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 0,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 7,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 100,
     "n": 12,
     "l": 1,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 118,
     "n": 10,
     "l": 1,
     "a": true,
     "s": false
    },
    null
   ],
   "source": "Original (this pack).",
   "kind": "Own",
   "note": "A short stab on every off-beat 8th; the note moves each beat and lifts at the end of bar 2.",
   "rootName": "A2"
  },
  {
   "id": "pack-acid-tek",
   "lane": "acid",
   "name": "Tek acid, two-bar call and answer (F)",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 41,
   "bars": 2,
   "steps": [
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 12,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 10,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 7,
     "l": 0.55,
     "a": true,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 12,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 3,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 0,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 5,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 15,
     "l": 1.05,
     "a": true,
     "s": true
    },
    {
     "v": 88,
     "n": 12,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 10,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 120,
     "n": 8,
     "l": 0.55,
     "a": true,
     "s": false
    },
    {
     "v": 88,
     "n": 7,
     "l": 1.05,
     "a": false,
     "s": true
    },
    {
     "v": 88,
     "n": 5,
     "l": 0.55,
     "a": false,
     "s": false
    },
    {
     "v": 88,
     "n": 3,
     "l": 0.55,
     "a": false,
     "s": false
    },
    null,
    {
     "v": 120,
     "n": 12,
     "l": 0.55,
     "a": true,
     "s": false
    }
   ],
   "source": "Original (this pack).",
   "kind": "Own",
   "note": "Bar 1 asks with the minor 3rd, bar 2 answers higher (4th, minor 10th) and falls back by step. (2 bars: 8 accents, 6 slides, 6 rests.)",
   "counts": {
    "acc": 8,
    "sl": 6,
    "rest": 6,
    "long": 0
   },
   "rootName": "F1"
  },
  {
   "id": "pack-rumble",
   "lane": "bass",
   "name": "Tek rumble: long off-beat root",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "root": 29,
   "bars": 1,
   "steps": [
    null,
    null,
    {
     "v": 96,
     "n": 0,
     "l": 1.8,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 96,
     "n": 0,
     "l": 1.8,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 96,
     "n": 0,
     "l": 1.8,
     "a": false,
     "s": false
    },
    null,
    null,
    null,
    {
     "v": 112,
     "n": 0,
     "l": 1.8,
     "a": true,
     "s": false
    },
    null
   ],
   "source": "Original (this pack).",
   "kind": "Own",
   "note": "Long off-beat notes under a short kick; drive and a filter wobble do the moving.",
   "rootName": "F0"
  }
 ],
 "kits": [
  {
   "id": "prog-roll-f-144",
   "name": "Prog roll · F minor 144",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "bars": 4,
   "lanes": {
    "kick": "groove-kick",
    "bass": "groove-bass",
    "lead": "groove-lead",
    "lead2": "groove-lead2",
    "acid": "groove-acid",
    "hats": "groove-hats"
   },
   "presets": {
    "bass": "Psy roll bass",
    "lead": "Phasing lead",
    "lead2": "Off-beat stab",
    "acid": "Acid 303",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "The groove page's 4-bar loop: kick, rolling bass, a 3-against-4 lead, answering stabs, acid and hats."
  },
  {
   "id": "acid-tek-175",
   "name": "Acid tek 175",
   "bpm": 175,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "bars": 2,
   "lanes": {
    "kick": "guide-tekno-acid-kick",
    "acid": "pack-acid-tek",
    "bass": "pack-rumble",
    "hats": "pack-hats-tek"
   },
   "presets": {
    "acid": "Acid 303",
    "bass": "Tek rumble",
    "hats": "Hat noise"
   },
   "play": "acid",
   "note": "Hard kick, a two-bar acid call and answer, off-beat rumble, driving 16th hats."
  },
  {
   "id": "psytech-offbeat-141",
   "name": "Psytech off-beat 141",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "bars": 2,
   "lanes": {
    "kick": "guide-psytech-offbeat-kick",
    "bass": "guide-psytech-offbeat-bass",
    "stab": "pack-stab-offbeat",
    "hats": "pack-hats-open"
   },
   "presets": {
    "bass": "Rolling sub",
    "stab": "Off-beat stab",
    "hats": "Hat noise"
   },
   "play": "stab",
   "note": "The guide's off-beat 8th bass with an octave jump, off-beat stabs and open hats."
  },
  {
   "id": "psytech-roll-141",
   "name": "Psytech roll 141",
   "bpm": 141,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-psytech-roll-kick",
    "bass": "guide-psytech-roll-bass",
    "hats": "pack-hats-tek"
   },
   "presets": {
    "bass": "Psy roll bass",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "Rolling 16ths in the gaps with an accent into the next bar."
  },
  {
   "id": "fullon-145",
   "name": "Full-on roll · F 145",
   "bpm": 145,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-fullon-roll-kick",
    "bass": "guide-fullon-roll-bass",
    "lead": "mockup-arp",
    "hats": "pack-hats-open"
   },
   "presets": {
    "bass": "Rolling sub",
    "lead": "Formant pluck",
    "hats": "Hat noise"
   },
   "play": "lead",
   "note": "Full-on roll under the mockup's arpeggio, in F."
  },
  {
   "id": "acid-techno-138",
   "name": "Acid techno 138",
   "bpm": 138,
   "key": {
    "root": "A",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-acid-303-kick",
    "acid": "guide-acid-303-acid",
    "hats": "pack-hats-open"
   },
   "presets": {
    "acid": "Acid 303",
    "hats": "Hat noise"
   },
   "play": "acid",
   "note": "The guide's one-bar 303 line over a four-on-the-floor kick."
  },
  {
   "id": "goa-acid-144",
   "name": "Goa acid · F 144",
   "bpm": 144,
   "key": {
    "root": "F",
    "mode": "minor"
   },
   "bars": 2,
   "lanes": {
    "kick": "groove-kick",
    "bass": "groove-bass",
    "acid": "guide-acid-a",
    "hats": "groove-hats"
   },
   "presets": {
    "bass": "Psy roll bass",
    "acid": "Acid 303",
    "hats": "Hat noise"
   },
   "play": "acid",
   "acidStyle": "goa",
   "note": "Phrase A with the goa acid style: longer notes, slower phaser, more echo."
  },
  {
   "id": "dark-roll-152",
   "name": "Dark roll 152",
   "bpm": 152,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-dark-roll-kick",
    "bass": "guide-dark-roll-bass",
    "hats": "pack-hats-tek"
   },
   "presets": {
    "bass": "Psy roll bass",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "A short roll with one minor-second colour note."
  },
  {
   "id": "prog-gallop-136",
   "name": "Prog gallop 136",
   "bpm": 136,
   "key": {
    "root": "F#",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-prog-gallop-kick",
    "bass": "guide-prog-gallop-bass",
    "hats": "pack-hats-open"
   },
   "presets": {
    "bass": "Rolling sub",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "Two bass notes per beat, the 16th after the kick left empty."
  },
  {
   "id": "psy-roll-e-140",
   "name": "Psy roll · E 140",
   "bpm": 140,
   "key": {
    "root": "E",
    "mode": "minor"
   },
   "bars": 1,
   "lanes": {
    "kick": "guide-psytech-roll-kick",
    "bass": "mockup-psy-roll",
    "hats": "pack-hats-open"
   },
   "presets": {
    "bass": "Psy roll bass",
    "hats": "Hat noise"
   },
   "play": "bass",
   "note": "The Synth mockup's own demo roll."
  }
 ],
 "automation": [
  {
   "id": "filter-open-16",
   "name": "Filter opening",
   "bars": 16,
   "curve": "smooth",
   "shape": [
    [
     0,
     0
    ],
    [
     0.75,
     0.7
    ],
    [
     1,
     1
    ]
   ],
   "synth": [
    [
     "cut",
     300,
     6000
    ],
    [
     "fenv",
     0.15,
     0.45
    ]
   ],
   "pedals": [
    [
     "arc.depth",
     0.9,
     0.2
    ]
   ],
   "what": "Opens the low-pass over 16 bars, slowly at first, with a little more envelope as it opens.",
   "kind": "Convention"
  },
  {
   "id": "table-sweep-8",
   "name": "Table-position sweep",
   "bars": 8,
   "curve": "smooth",
   "shape": [
    [
     0,
     0
    ],
    [
     0.5,
     1
    ],
    [
     1,
     0
    ]
   ],
   "synth": [
    [
     "pos1",
     0,
     1
    ],
    [
     "pos2",
     1,
     0
    ]
   ],
   "pedals": [
    [
     "phase.drift",
     0.1,
     0.5
    ]
   ],
   "what": "Scans osc 1 through its table and back over 8 bars while osc 2 goes the other way: the tone moves, the notes don't.",
   "kind": "Convention"
  },
  {
   "id": "acid-build-32",
   "name": "Acid density build",
   "bars": 32,
   "curve": "step",
   "shape": [
    [
     0,
     0.1
    ],
    [
     0.25,
     0.35
    ],
    [
     0.5,
     0.6
    ],
    [
     0.75,
     0.85
    ],
    [
     1,
     0.85
    ]
   ],
   "synth": [
    [
     "fenv",
     0.2,
     0.7
    ],
    [
     "res",
     0.35,
     0.75
    ],
    [
     "lvl1",
     0.5,
     0.85
    ]
   ],
   "pedals": [
    [
     "acid.density",
     0.2,
     0.9
    ],
    [
     "acid.accent",
     0.25,
     0.6
    ]
   ],
   "what": "Adds notes, accents and squelch in four 8-bar steps, so each phrase is busier than the last.",
   "kind": "Own"
  },
  {
   "id": "phaser-rate-16",
   "name": "Phaser rate",
   "bars": 16,
   "curve": "linear",
   "shape": [
    [
     0,
     0
    ],
    [
     0.9,
     1
    ],
    [
     1,
     0.2
    ]
   ],
   "synth": [
    [
     "lfo1r",
     0.15,
     3
    ],
    [
     "spr1",
     0.4,
     0.9
    ]
   ],
   "pedals": [
    [
     "phase.drift",
     0.1,
     0.75
    ]
   ],
   "what": "Speeds the sweep up from one cycle per 2 bars to several per beat, then drops back at the turn.",
   "kind": "Own"
  },
  {
   "id": "res-rise-8",
   "name": "Resonance rise before a drop",
   "bars": 8,
   "curve": "exp",
   "shape": [
    [
     0,
     0
    ],
    [
     1,
     1
    ]
   ],
   "synth": [
    [
     "res",
     0.1,
     0.85
    ],
    [
     "cut",
     700,
     2600
    ]
   ],
   "pedals": [
    [
     "acid.accent",
     0.3,
     0.85
    ]
   ],
   "what": "Resonance and cutoff climb slowly, then fast, over the 8 bars before a drop; the curve restarts (snaps back) on the downbeat of the drop.",
   "kind": "Convention"
  },
  {
   "id": "trip-arc-64",
   "name": "Trip macro arc",
   "bars": 64,
   "curve": "linear",
   "shape": [
    [
     0,
     0.1
    ],
    [
     0.25,
     0.2
    ],
    [
     0.375,
     0.6
    ],
    [
     0.49,
     0.85
    ],
    [
     0.5,
     1
    ],
    [
     0.75,
     1
    ],
    [
     0.76,
     0.25
    ],
    [
     1,
     0.15
    ]
   ],
   "sections": [
    [
     "intro",
     0,
     16
    ],
    [
     "build",
     16,
     32
    ],
    [
     "drop",
     32,
     48
    ],
    [
     "break",
     48,
     64
    ]
   ],
   "synth": [
    [
     "m1",
     0,
     1
    ],
    [
     "m2",
     0,
     0.8
    ],
    [
     "cut",
     900,
     5000
    ]
   ],
   "pedals": [
    [
     "trip",
     0,
     1
    ],
    [
     "arc.depth",
     0.2,
     0.9
    ]
   ],
   "what": "One macro across a 64-bar section: low in the intro, rising through the build, full in the drop, pulled back in the break.",
   "kind": "Own"
  },
  {
   "id": "sub-duck-8",
   "name": "Sub-level duck (Pump-style)",
   "bars": 8,
   "curve": "linear",
   "shape": [
    [
     0,
     0.3
    ],
    [
     1,
     1
    ]
   ],
   "beat": [
    [
     0,
     1
    ],
    [
     0.04,
     1
    ],
    [
     0.22,
     0.12
    ],
    [
     0.25,
     0
    ]
   ],
   "synth": [
    [
     "sub",
     0.9,
     0.25
    ]
   ],
   "pedals": [],
   "pump": {
    "preset": "Psy roll",
    "band": "Sub",
    "depth": [
     2,
     6
    ]
   },
   "what": "Ducks the sub on every beat with Spektra Pump's \"Psy roll\" curve; the duck gets deeper over 8 bars.",
   "kind": "Convention"
  },
  {
   "id": "break-close-8",
   "name": "Filter close into a break",
   "bars": 8,
   "curve": "smooth",
   "shape": [
    [
     0,
     1
    ],
    [
     1,
     0
    ]
   ],
   "synth": [
    [
     "cut",
     300,
     5200
    ],
    [
     "ad",
     90,
     400
    ]
   ],
   "pedals": [
    [
     "chance.prob",
     0.55,
     0.9
    ]
   ],
   "what": "Closes the filter and lengthens the decay over 8 bars, so the break sounds further away and thinner.",
   "kind": "Convention"
  }
 ],
 "synthPresets": {
  "Psy roll bass": {
   "lane": "bass",
   "source": "Spektra Synth mockup, synth-ui.js PRESETS.",
   "v": {
    "mode": 1,
    "retrig": 1,
    "sub": 0.7,
    "ftype": 1,
    "cut": 600,
    "res": 0.15,
    "fenv": 0.45,
    "fa": 0,
    "fd": 80,
    "fs": 0,
    "fr": 40,
    "aa": 0.5,
    "ad": 90,
    "as": 0,
    "ar": 30,
    "velf": 0.3,
    "lvl1": 0.75
   },
   "routes": [
    {
     "src": "vel",
     "dst": "cut",
     "depth": 0.25,
     "on": 1
    }
   ]
  },
  "Formant pluck": {
   "lane": "lead",
   "source": "Spektra Synth mockup, synth-ui.js PRESETS.",
   "v": {
    "tbl1": 4,
    "pos1": 0.35,
    "on2": 1,
    "tbl2": 3,
    "pos2": 0.5,
    "lvl2": 0.45,
    "semi2": 12,
    "uni1": 3,
    "det1": 0.2,
    "spr1": 0.7,
    "cut": 3800,
    "res": 0.25,
    "fenv": 0.35,
    "fd": 260,
    "fs": 0.1,
    "ad": 420,
    "as": 0.2,
    "ar": 240,
    "bend1": 0.2
   },
   "routes": [
    {
     "src": "lfo1",
     "dst": "pos1",
     "depth": 0.3,
     "on": 1
    },
    {
     "src": "env2",
     "dst": "cut",
     "depth": 0.25,
     "on": 1
    },
    {
     "src": "m1",
     "dst": "pos2",
     "depth": 0.5,
     "on": 1
    }
   ]
  },
  "Tek stab": {
   "lane": "stab",
   "source": "Spektra Synth mockup, synth-ui.js PRESETS.",
   "v": {
    "tbl1": 5,
    "pos1": 0.55,
    "on2": 1,
    "tbl2": 6,
    "pos2": 0.3,
    "lvl2": 0.6,
    "semi2": -12,
    "cut": 1800,
    "res": 0.45,
    "drive": 8,
    "fenv": 0.5,
    "fd": 140,
    "fs": 0,
    "ad": 180,
    "as": 0,
    "ar": 80,
    "sqz1": 0.25
   },
   "routes": [
    {
     "src": "env2",
     "dst": "pos1",
     "depth": 0.4,
     "on": 1
    },
    {
     "src": "lfo2",
     "dst": "res",
     "depth": 0.2,
     "on": 1
    },
    {
     "src": "m2",
     "dst": "sqz1",
     "depth": 0.6,
     "on": 1
    }
   ]
  },
  "Glass pad": {
   "lane": "pad",
   "source": "Spektra Synth mockup, synth-ui.js PRESETS.",
   "v": {
    "tbl1": 3,
    "pos1": 0.2,
    "on2": 1,
    "tbl2": 2,
    "semi2": 19,
    "lvl2": 0.35,
    "uni1": 5,
    "det1": 0.3,
    "spr1": 0.9,
    "ftype": 0,
    "cut": 5200,
    "res": 0.05,
    "aa": 600,
    "ad": 1200,
    "as": 0.7,
    "ar": 1800,
    "fa": 900,
    "fd": 2000,
    "fs": 0.5,
    "fenv": 0.2,
    "lfo1r": 0.15
   },
   "routes": [
    {
     "src": "lfo1",
     "dst": "pos1",
     "depth": 0.45,
     "on": 1
    },
    {
     "src": "lfo2",
     "dst": "pan2",
     "depth": 0.3,
     "on": 1
    },
    {
     "src": "rnd",
     "dst": "pos2",
     "depth": 0.2,
     "on": 1
    }
   ]
  },
  "Acid 303": {
   "lane": "acid",
   "source": "Original (this pack).",
   "what": "Mono legato saw through a squelchy 24 dB low-pass; velocity (accent) opens it, slides glide.",
   "v": {
    "mode": 2,
    "retrig": 0,
    "glide": 60,
    "tbl1": 0,
    "lvl1": 0.8,
    "ftype": 1,
    "cut": 380,
    "res": 0.72,
    "drive": 9,
    "fenv": 0.55,
    "velf": 0.45,
    "fa": 0,
    "fd": 180,
    "fs": 0,
    "fr": 60,
    "aa": 0.5,
    "ad": 260,
    "as": 0.6,
    "ar": 40
   },
   "routes": [
    {
     "src": "vel",
     "dst": "cut",
     "depth": 0.2,
     "on": 1
    },
    {
     "src": "m1",
     "dst": "res",
     "depth": 0.3,
     "on": 1
    },
    {
     "src": "lfo1",
     "dst": "cut",
     "depth": 0.12,
     "on": 1
    }
   ]
  },
  "Phasing lead": {
   "lane": "lead",
   "source": "Original (this pack).",
   "what": "Wide detuned saw pluck; LFO 1 sweeps osc 2's pulse width and pan: a slow phasing movement.",
   "v": {
    "tbl1": 0,
    "uni1": 3,
    "det1": 0.12,
    "spr1": 0.8,
    "on2": 1,
    "tbl2": 3,
    "pos2": 0.3,
    "lvl2": 0.5,
    "cent2": 7,
    "ftype": 1,
    "cut": 3200,
    "res": 0.2,
    "fenv": 0.3,
    "fd": 160,
    "fs": 0.2,
    "aa": 1,
    "ad": 180,
    "as": 0.3,
    "ar": 160,
    "lfo1r": 0.3
   },
   "routes": [
    {
     "src": "lfo1",
     "dst": "pos2",
     "depth": 0.4,
     "on": 1
    },
    {
     "src": "lfo1",
     "dst": "pan2",
     "depth": 0.35,
     "on": 1
    },
    {
     "src": "lfo2",
     "dst": "bend1",
     "depth": 0.15,
     "on": 1
    }
   ]
  },
  "Rolling sub": {
   "lane": "bass",
   "source": "Original (this pack).",
   "what": "A clean sine roll for the lowest octave: short, no sustain, restarted at phase 0.",
   "v": {
    "mode": 1,
    "retrig": 1,
    "tbl1": 2,
    "lvl1": 0.9,
    "sub": 0,
    "ftype": 0,
    "cut": 420,
    "res": 0,
    "fenv": 0.2,
    "fd": 60,
    "fs": 0,
    "aa": 0.5,
    "ad": 75,
    "as": 0,
    "ar": 20,
    "velf": 0.2
   },
   "routes": [
    {
     "src": "vel",
     "dst": "lvl1",
     "depth": 0.15,
     "on": 1
    }
   ]
  },
  "Hat noise": {
   "lane": "hats",
   "source": "Original (this pack).",
   "what": "Noise through a high-pass with a very short decay; Random nudges the cutoff on each hit.",
   "v": {
    "on1": 0,
    "noise": 0.85,
    "ftype": 3,
    "cut": 7200,
    "res": 0.2,
    "aa": 0.2,
    "ah": 0,
    "ad": 32,
    "as": 0,
    "ar": 18,
    "mode": 0
   },
   "routes": [
    {
     "src": "rnd",
     "dst": "cut",
     "depth": 0.08,
     "on": 1
    },
    {
     "src": "vel",
     "dst": "ad",
     "depth": 0.25,
     "on": 1
    }
   ]
  },
  "Tek rumble": {
   "lane": "bass",
   "source": "Original (this pack).",
   "what": "The Tek table driven low in the octave, LFO 2 wobbling the cutoff about once per 16th.",
   "v": {
    "mode": 1,
    "tbl1": 5,
    "pos1": 0.2,
    "lvl1": 0.8,
    "ftype": 1,
    "cut": 220,
    "res": 0.35,
    "drive": 14,
    "fenv": 0.3,
    "fd": 200,
    "fs": 0.2,
    "aa": 2,
    "ad": 400,
    "as": 0.5,
    "ar": 300,
    "lfo2r": 2.9
   },
   "routes": [
    {
     "src": "lfo2",
     "dst": "cut",
     "depth": 0.25,
     "on": 1
    },
    {
     "src": "env2",
     "dst": "pos1",
     "depth": 0.3,
     "on": 1
    }
   ]
  },
  "Off-beat stab": {
   "lane": "stab",
   "source": "Original (this pack).",
   "what": "A short, wide PWM + Acid-table stab; velocity opens the filter, Macro 1 scans the table.",
   "v": {
    "tbl1": 3,
    "pos1": 0.35,
    "uni1": 4,
    "det1": 0.25,
    "spr1": 0.9,
    "on2": 1,
    "tbl2": 6,
    "pos2": 0.4,
    "semi2": 7,
    "lvl2": 0.5,
    "ftype": 1,
    "cut": 2400,
    "res": 0.25,
    "fenv": 0.4,
    "fd": 120,
    "fs": 0,
    "aa": 1,
    "ad": 220,
    "as": 0,
    "ar": 120
   },
   "routes": [
    {
     "src": "vel",
     "dst": "cut",
     "depth": 0.25,
     "on": 1
    },
    {
     "src": "m1",
     "dst": "pos1",
     "depth": 0.5,
     "on": 1
    }
   ]
  }
 }
};

/*
 * Spektra pack loader: shared by the Synth and Pedals mockups (browser), Node and Max v8 (plain ES5, no DOM).
 *
 *   var pack = SpektraPack.load(data)      data = the parsed spektra-pack.json (default: SPEKTRA_PACK_DATA from spektra-pack.data.js)
 *   pack.kits / pack.patterns / pack.automation / pack.synthPresets      the raw lists
 *   pack.kit(id) / pattern(id) / curve(id) / preset(name)                 lookups (kits also by name)
 *   pack.events(patternId, bars)           [{ step, note, vel, len, accent, slide }] in 16ths, repeated to fill `bars`
 *   pack.kitEvents(kitId)                  { lane: events } over the kit's length
 *   pack.value(curveId, bar)               the curve's 0-1 value at a bar position (float, loops over the curve's bars;
 *                                          beat-shaped curves such as the Pump duck multiply in the per-beat shape)
 *   pack.synthValues(curveId, bar, toU, fromU)   { param: value } for the Synth; toU/fromU map a value to the knob's 0-1 scale
 *                                          and back (the Synth UI's uOf / vOf), so Hz and ms move like the knob does
 *   pack.pedalsValues(curveId, bar)        { "acid.density": v, "trip": v, ... } for Pedals
 *   pack.applyPedals(state, curveId, bar)  writes those into a PedalsEngine state (S.pedals[p].k[k], S.trip)
 *   pack.pedalsLane(patternId, maxLen)     the pattern as a Pedals lane: { steps (padded to maxLen, default 32), root, len }
 *   pack.section(curveId, bar)             the named section at that bar (Trip arc: intro / build / drop / break), or null
 *   pack.toMidi(patternId, bpm)            a one-track Standard MIDI File (Uint8Array), 96 PPQ, slides as overlaps
 *   pack.toPedals(state, kitId)            loads a kit into a PedalsEngine state: tempo, key, mode and every lane it has
 *                                          (notes re-based to Pedals' lane octaves; 4-bar lanes become variations A = bars 1-2,
 *                                          B = bars 3-4; Lead 2 goes to the Stab lane when the kit has no stab; missing lanes mute)
 */
var SpektraPack = (function () {
    "use strict";
    function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
    function load(data) {
        if (!data && typeof SPEKTRA_PACK_DATA !== "undefined") data = SPEKTRA_PACK_DATA;
        if (!data || data.format !== "spektra-pack") throw new Error("not a Spektra pack");
        var P = {}, K = {}, A = {}, i;
        for (i = 0; i < data.patterns.length; i++) P[data.patterns[i].id] = data.patterns[i];
        for (i = 0; i < data.kits.length; i++) { K[data.kits[i].id] = data.kits[i]; K[data.kits[i].name] = data.kits[i]; }
        for (i = 0; i < data.automation.length; i++) { A[data.automation[i].id] = data.automation[i]; A[data.automation[i].name] = data.automation[i]; }

        function events(id, bars) {
            var p = P[id]; if (!p) return [];
            var n = (bars || p.bars) * 16, out = [];
            for (var s = 0; s < n; s++) {
                var st = p.steps[s % p.steps.length]; if (!st) continue;
                out.push({ step: s, note: p.root + st.n, vel: st.v, len: st.l, accent: !!st.a, slide: !!st.s });
            }
            return out;
        }
        function kitEvents(id) {
            var k = K[id], o = {}; if (!k) return o;
            for (var lane in k.lanes) o[lane] = events(k.lanes[lane], k.bars);
            return o;
        }
        // shape interpolation: linear, smooth (cosine), exp (slow start, fast end), step (hold until the next point)
        function shapeAt(pts, curve, u) {
            if (u <= pts[0][0]) return pts[0][1];
            for (var j = 1; j < pts.length; j++) {
                if (u > pts[j][0]) continue;
                var a = pts[j - 1], b = pts[j], t = b[0] > a[0] ? (u - a[0]) / (b[0] - a[0]) : 1;
                if (curve === "step") return a[1];
                if (curve === "smooth") t = 0.5 - 0.5 * Math.cos(Math.PI * t);
                else if (curve === "exp") t = (Math.exp(3 * t) - 1) / (Math.exp(3) - 1);
                return a[1] + (b[1] - a[1]) * t;
            }
            return pts[pts.length - 1][1];
        }
        function value(id, bar) {
            var c = A[id]; if (!c) return 0;
            var b = ((bar % c.bars) + c.bars) % c.bars, v = shapeAt(c.shape, c.curve, b / c.bars);
            if (c.beat) v *= shapeAt(c.beat, "linear", (bar * 4) % 1);
            return clamp(v, 0, 1);
        }
        function synthValues(id, bar, toU, fromU) {
            var c = A[id], o = {}; if (!c) return o;
            var v = value(id, bar);
            for (var j = 0; j < c.synth.length; j++) {
                var t = c.synth[j], pid = t[0];
                if (toU && fromU) { var u0 = toU(pid, t[1]), u1 = toU(pid, t[2]); o[pid] = fromU(pid, u0 + (u1 - u0) * v); }
                else o[pid] = t[1] + (t[2] - t[1]) * v;
            }
            return o;
        }
        function pedalsValues(id, bar) {
            var c = A[id], o = {}; if (!c) return o;
            var v = value(id, bar);
            for (var j = 0; j < c.pedals.length; j++) { var t = c.pedals[j]; o[t[0]] = t[1] + (t[2] - t[1]) * v; }
            return o;
        }
        function applyPedals(S, id, bar) {
            var o = pedalsValues(id, bar);
            for (var path in o) {
                if (path === "trip") { S.trip = o[path]; continue; }
                var d = path.split("."), ped = S.pedals && S.pedals[d[0]];
                if (ped && ped.k && d[1] in ped.k) ped.k[d[1]] = o[path];
            }
            return o;
        }
        function pedalsLane(id, maxLen) {
            var p = P[id]; if (!p) return null;
            maxLen = maxLen || 32;
            var steps = [];
            for (var s = 0; s < maxLen; s++) { var st = p.steps[s % p.steps.length]; steps.push(st ? { v: st.v, n: st.n, l: st.l, a: !!st.a, s: !!st.s } : null); }
            return { steps: steps, root: p.root, len: Math.min(maxLen, p.steps.length) };
        }
        function section(id, bar) {
            var c = A[id]; if (!c || !c.sections) return null;
            var b = ((bar % c.bars) + c.bars) % c.bars;
            for (var j = 0; j < c.sections.length; j++) if (b >= c.sections[j][1] && b < c.sections[j][2]) return c.sections[j][0];
            return null;
        }
        function toMidi(id, bpm) {
            var p = P[id]; if (!p) return null;
            var PPQ = 96, T16 = 24, end = p.bars * 16 * T16, ev = [], ch = p.lane === "kick" || p.lane === "hats" ? 9 : 0;
            var list = events(id);
            for (var j = 0; j < list.length; j++) {
                var e = list[j], t = e.step * T16, nx = list[j + 1], len = Math.max(1, Math.round(e.len * T16));
                if (e.slide && nx) len = Math.max(len, (nx.step - e.step) * T16 + T16 / 4);      // slides overlap the next note
                else if (nx && t + len > nx.step * T16) len = nx.step * T16 - t;
                if (t + len > end) len = end - t;
                var note = p.lane === "hats" ? (p.steps[e.step % p.steps.length].n ? 46 : 42) : e.note;   // GM closed / open hat
                ev.push([t, 0x90 | ch, note, e.vel], [t + len, 0x80 | ch, note, 0]);
            }
            ev.sort(function (a, b) { return a[0] - b[0] || ((a[1] & 0xf0) === 0x80 ? -1 : 1); });
            function vlq(n) { var b = [n & 0x7f]; n >>= 7; while (n) { b.unshift((n & 0x7f) | 0x80); n >>= 7; } return b; }
            var us = Math.round(60000000 / (bpm || p.bpm || 140)), tr = [0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255, 0, 0xff, 0x58, 4, 4, 2, 24, 8], nm = p.name, last = 0;
            tr.push(0, 0xff, 0x03); tr = tr.concat(vlq(nm.length)); for (j = 0; j < nm.length; j++) tr.push(nm.charCodeAt(j) & 0x7f);
            for (j = 0; j < ev.length; j++) { tr = tr.concat(vlq(ev[j][0] - last), [ev[j][1], ev[j][2], ev[j][3]]); last = ev[j][0]; }
            tr = tr.concat(vlq(end - last), [0xff, 0x2f, 0]);
            var L = tr.length, out = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, PPQ, 0x4d, 0x54, 0x72, 0x6b, (L >>> 24) & 255, (L >> 16) & 255, (L >> 8) & 255, L & 255].concat(tr);
            return new Uint8Array(out);
        }
        // Pedals plays S.root + lane octave + n (engine.js: bass 0, acid 12, stab 24, lead 36; drums as they are)
        var PEDAL_OCT = { bass: 0, acid: 12, stab: 24, lead: 36 }, NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
        var MODES = { minor: 0, phrygian: 1, harmonic: 2, phrydom: 3 };
        function toPedals(S, kitId) {
            var k = K[kitId]; if (!k || !S || !S.lanes) return null;
            var pc = k.key ? NOTES.indexOf(k.key.root) : 9, R = 28 + ((pc - 4 + 12) % 12);                     // bass root E1 .. D#2
            S.bpm = k.bpm; S.root = R;
            if (S.pedals && S.pedals.scale) { S.pedals.scale.k.key = pc; if (k.key && MODES[k.key.mode] !== undefined) S.pedals.scale.k.mode = MODES[k.key.mode]; }
            if (k.acidStyle) S.acidStyle = k.acidStyle;
            var map = {}; for (var ln in k.lanes) map[ln] = k.lanes[ln];
            if (!map.stab && map.lead2) map.stab = map.lead2;
            for (var i = 0; i < S.lanes.length; i++) {
                var L = S.lanes[i], pid = map[L.id], p = P[pid];
                if (!p) { L.mute = true; continue; }
                var shift = L.id in PEDAL_OCT ? p.root - (R + PEDAL_OCT[L.id]) : 0, vars = [];
                var reb = function (st) { return st ? { v: st.v, n: st.n + shift, l: st.l, a: !!st.a, s: !!st.s } : null; };
                for (var b = 0; b < 2; b++) {                                                                     // variations A and B: 32 steps each
                    var seg = []; for (var q = 0; q < 32; q++) seg.push(reb(p.steps[(b * 32 + q) % p.steps.length]));
                    vars.push(seg);
                }
                L.vars = [vars[0], vars[1], vars[0].slice(), vars[1].slice()];
                L.len = Math.min(32, p.steps.length); L["var"] = 0; L.mute = false;
            }
            return S;
        }
        return {
            toPedals: toPedals,
            data: data, name: data.name, lanes: data.lanes, kits: data.kits, patterns: data.patterns, automation: data.automation, synthPresets: data.synthPresets, acid: data.acid,
            kit: function (id) { return K[id] || null; }, pattern: function (id) { return P[id] || null; }, curve: function (id) { return A[id] || null; },
            preset: function (name) { return data.synthPresets[name] || null; },
            events: events, kitEvents: kitEvents, value: value, synthValues: synthValues, pedalsValues: pedalsValues, applyPedals: applyPedals,
            pedalsLane: pedalsLane, section: section, toMidi: toMidi
        };
    }
    return { load: load, version: 1 };
})();
