/*
 * Spektra XenoPineal: the device core (runs in the strip v8ui; Node tests run it with a mocked LiveAPI).
 *
 * JS computes patterns only. It never schedules notes: it fills a table of the next bar (48 slots per beat,
 * 2 bars in a ring) that the patch plays from a transport-synced metro through makenote. The patch tells it
 * which bar is playing ("bar n"); it answers by writing bar n+1 into the other half of the ring.
 *
 * In:  k <name> <value>          a parameter (pedal knobs, footswitches, Trip, Lane, Kit, Automation, Play, Write options)
 *      bar <n>                   bar n (0-based, from the song start) has started
 *      transport <0|1>           Live's transport stopped / started
 *      write clip | write arrangement | transform | revert     (LOM actions: the patch sends them through [deferlow];
 *                                the Live API can't be used in Max's high-priority thread)
 *      act <json>                an edit from the big window (same actions as the strip's canvas)
 *      pad <index>               pad override menu (0 = auto)
 *      scan                      look at the track's instrument again
 * Out: tbl remove <i> / tbl store <i> <pitch vel ms>...   the note table (coll)
 *      param <name> <value>      set a Live parameter (kit load moves Key / Mode; canvas drags)
 *      info <line> <text>        the strip's status lines (line 3: what the last action did, or its error)
 *      padmenu clear / padmenu append <text>                  the pad override menu
 *      flush                     all notes off (transport stop, Play off)
 *      sync                      the window views re-read the state Dict
 */
var PedalsCore = (function () {
    "use strict";
    var E = PedalsEngine, PACK = null;
    try { PACK = SpektraPack.load(); } catch (e) { PACK = null; }
    var LANES = ["kick", "bass", "acid", "lead", "lead2", "hats", "stab"];
    var LANE_LABEL = { kick: "Kick", bass: "Bass", acid: "Acid", lead: "Lead", lead2: "Lead 2", hats: "Hats", stab: "Stab" };
    var ENGINE_LANE = { kick: 0, bass: 1, acid: 2, lead: 3, lead2: 3, hats: 4, stab: 5 };
    var PITCHED = { bass: 1, acid: 1, lead: 1, lead2: 1 };
    var SLOTS = 192, RING = 384, PPB = 48;          // slots per bar (48 per beat, 4/4), ring of 2 bars
    var LEN_MENU = [1, 2, 4, 8, 16, 32, 64];
    var SECTIONS = [["intro", "Intro", 1, 0.3, 0.45], ["build", "Build", 1, 0.45, 0.92], ["drop", "Drop", 2, 1, 1], ["break", "Break", 1, 0.18, 0.3], ["drop2", "Drop 2", 2, 1, 1], ["outro", "Outro", 1, 0.6, 0.2]];
    // parameter name <-> state path. Continuous knobs are 0-100 % in Live, 0-1 in the engine.
    var KNOBS = [];
    E.PEDALS.forEach(function (P) {
        P.knobs.forEach(function (kd) { KNOBS.push({ name: P.label + " " + kd.label, pid: P.id, kid: kd.id, pct: !kd.options && !kd.int, def: kd }); });
    });
    var KBY = {}; KNOBS.forEach(function (k) { KBY[k.name] = k; });

    function create(io) {
        // io: { out(list...), LiveAPI, Dict, post, now() }
        var S = E.defaultState(), st = { play: 0, lane: 0, kit: 0, curve: 0, len: 4, target: 0, place: 0, thru: 1, bar: -1, playing: 0, pad: 0, tempo: 0, status: null };
        var dictDirty = false, lastDict = -1e9;
        var inst = { kind: "none", name: "", pads: [], map: {} }, trackName = "", ver = 1, dictName = "", fills = {}, lastWrite = null, rendered = {}, info = ["", "", ""];
        var out = function () { io.out.apply(null, Array.prototype.slice.call(arguments)); };
        var pset = function (name, v) { out("param", String(name).replace(/ /g, "_"), v); };   // to the Live parameter (route names have no spaces)
        S.pedals.arc.on = false;

        // ---------------------------------------------- lane + kit
        function laneId() {
            if (st.lane > 0) return LANES[st.lane - 1];
            var n = trackName.toLowerCase();
            if (/kick|\bbd\b|bassdrum/.test(n)) return "kick";
            if (/lead ?2|lead2|answer|echo/.test(n)) return "lead2";
            if (/acid|303/.test(n)) return "acid";
            if (/lead|pluck|arp|melod|synth/.test(n)) return "lead";
            if (/hat|\bhh\b|perc|top|shaker|ride/.test(n)) return "hats";
            if (/stab|chord|pad|clap|snare/.test(n)) return "stab";
            return "bass";
        }
        function li() { return ENGINE_LANE[laneId()]; }
        function loadKit(index, moveParams) {
            if (!PACK || !PACK.kits[index]) return;
            var k = PACK.kits[index];
            PACK.toPedals(S, k.id); S.kit = k.id; S.arc = S.arc || null;
            S.pedals.arc.on = false;
            // Lead 2: the kit's own pattern on the lead lane (else the lead, a fifth up, a dotted 8th later)
            var L3 = S.lanes[3];
            S.lead2 = null;
            if (k.lanes.lead2) { var pl = PACK.pedalsLane(k.lanes.lead2, 32), pat = PACK.pattern(k.lanes.lead2), sh = pat.root - (S.root + 36); S.lead2 = { steps: pl.steps.map(function (x) { return x ? { v: x.v, n: x.n + sh, l: x.l, a: x.a, s: x.s } : null; }), len: pl.len }; }
            else if (!L3.mute) { var src = L3.vars[0], o = []; for (var i = 0; i < 32; i++) { var x = src[(i + 29) % 32]; o.push(x ? { v: Math.round(x.v * 0.8), n: x.n + 7, l: x.l, a: false, s: false } : null); } S.lead2 = { steps: o, len: L3.len }; }
            if (moveParams) { pset("Scale Key", S.pedals.scale.k.key); pset("Scale Mode", S.pedals.scale.k.mode); }
            changed();
        }
        // the state the engine renders for this device's lane (Lead 2 swaps its pattern into the lead lane)
        function laneState() {
            var id = laneId();
            if (id !== "lead2" || !S.lead2) return S;
            var T = JSON.parse(JSON.stringify(S)); T.lanes[3].vars[T.lanes[3].var] = T.lead2.steps.slice(); T.lanes[3].len = T.lead2.len; T.lanes[3].mute = false;
            return T;
        }

        // ---------------------------------------------- instrument: Drum Rack pads or pitched
        // ---------------------------------------------- Live API, read the way v8 returns it
        // get() gives a number, or a list ("id 3 id 4" style lists as arrays, a name as a one-element list); ids can
        // come as numbers or strings. These readers accept every form.
        function api(path) { return new io.LiveAPI(null, path); }
        function flat(v) { if (v == null) return []; if (typeof v === "string") return v.split(/\s+/).filter(function (x) { return x !== ""; }); if (typeof v === "object" && v.length !== undefined) return Array.prototype.slice.call(v); return [v]; }
        function ids(list) { var a = flat(list), o = []; for (var i = 0; i + 1 < a.length; i++) if (String(a[i]) === "id") { if (+a[i + 1] > 0) o.push(+a[i + 1]); i++; } return o; }
        function num(v) { var a = flat(v); return a.length ? +a[0] : 0; }
        function text(o, prop) { var a = flat(o.get(prop)); return a.join(" ").replace(/^"(.*)"$/, "$1"); }
        function idOf(o) { return o ? +o.id || 0 : 0; }
        function parentOf(o) { var p = ids(o.get("canonical_parent")); return p.length ? api("id " + p[0]) : null; }
        // the track this device is on (also from inside a rack: up through the chains)
        function thisTrack() { var o = api("this_device"); for (var k = 0; o && idOf(o) > 0 && k < 8; k++) { o = parentOf(o); if (o && String(o.type) === "Track") return o; } return null; }
        function onTrack(o, tr) { for (var k = 0; o && idOf(o) > 0 && k < 4; k++) { if (idOf(o) === idOf(tr)) return true; o = parentOf(o); } return false; }
        function later(fn) { if (io.defer) io.defer(fn); else fn(); }
        function scan() {
            inst = { kind: "none", name: "", pads: [], map: {} };
            try {
                var tr = thisTrack();
                if (!tr) throw new Error("no track");
                trackName = text(tr, "name");
                var devs = ids(tr.get("devices"));
                for (var i = 0; i < devs.length; i++) {
                    var d = api("id " + devs[i]);
                    if (num(d.get("type")) !== 1) continue;
                    inst.name = text(d, "name"); inst.cls = text(d, "class_name");
                    if (num(d.get("can_have_drum_pads"))) {
                        inst.kind = "drums";
                        var pads = ids(d.get("drum_pads"));
                        for (var j = 0; j < pads.length; j++) {
                            var pd = api("id " + pads[j]);
                            if (!ids(pd.get("chains")).length) continue;
                            inst.pads.push({ name: text(pd, "name"), note: num(pd.get("note")) });
                        }
                    } else inst.kind = "pitched";
                    break;
                }
            } catch (e) { io.post("Spektra XenoPineal: instrument scan failed: " + e + "\n"); }
            mapPads(); padMenu(); status(); changed();
        }
        function findPad(res) { for (var r = 0; r < res.length; r++) for (var i = 0; i < inst.pads.length; i++) if (res[r].test(inst.pads[i].name.toLowerCase())) return inst.pads[i]; return null; }
        function mapPads() {
            inst.map = {};
            if (inst.kind !== "drums") return;
            var kick = findPad([/kick/, /\bbd\b/, /bass ?drum/]), ch = findPad([/closed/, /\bch\b/, /\bhh\b/, /hi.?hat/, /hat/]), oh = findPad([/open/, /\boh\b/]);
            var stab = findPad([/stab/, /perc/, /clap/, /snare/, /\bsd\b/]);
            if (kick) inst.map.kick = kick; if (ch) inst.map.hats = ch; if (oh) inst.map.hatsOpen = oh; if (stab) inst.map.stab = stab;
            var id = laneId();
            if (st.pad > 0 && inst.pads[st.pad - 1]) inst.map[id === "hats" ? "hats" : id] = inst.pads[st.pad - 1];
        }
        function padMenu() {
            out("padmenu", "clear"); out("padmenu", "append", inst.kind === "drums" ? "Pad: auto" : "Pad: —");
            inst.pads.forEach(function (p) { out("padmenu", "append", p.note + " " + p.name); });
        }
        // MIDI pitch(es) for a generated note on this track's instrument
        function playPitch(n) {
            var id = laneId();
            if (inst.kind === "drums") {
                if (id === "kick" && inst.map.kick) return inst.map.kick.note;
                if (id === "hats") { if (n.p === 46 && inst.map.hatsOpen) return inst.map.hatsOpen.note; if (inst.map.hats) return inst.map.hats.note; }
                if (id === "stab" && inst.map.stab) return inst.map.stab.note;
                return n.p;
            }
            if (inst.kind === "pitched" && (id === "kick" || id === "hats")) return n.p === 46 ? 62 : 60;   // one-shots in Simpler play at their own pitch (C3)
            return n.p;
        }
        function status() {
            var id = laneId(), k = PACK && S.kit ? PACK.kit(S.kit) : null;
            var i1 = (inst.kind === "drums" ? "Drum Rack \"" + inst.name + "\" · " + inst.pads.length + " pads" : inst.kind === "pitched" ? inst.name + " · pitched, in " + E.NOTE[S.root % 12] + " " + E.MODES[S.pedals.scale.k.mode].label : "no instrument after XenoPineal");
            var m = inst.kind === "drums" ? (inst.map[id === "hats" ? "hats" : id] ? LANE_LABEL[id] + " → " + inst.map[id === "hats" ? "hats" : id].note + " " + inst.map[id === "hats" ? "hats" : id].name + (id === "hats" && inst.map.hatsOpen ? " / open " + inst.map.hatsOpen.note : "") : LANE_LABEL[id] + " → no matching pad: pick one") : LANE_LABEL[id] + (st.lane ? "" : " (from the track name)");
            info[0] = i1; info[1] = m; info[2] = info[2] || (k ? "kit " + k.name : "");
            out("info", 1, info[0]); out("info", 2, info[1]); out("info", 3, info[2]);
        }
        // the last action's result: status line 3, and a banner in the strip and the window for a few seconds
        function say(s, err) { info[2] = (err ? "⚠ " : "") + s; st.status = { text: s, err: !!err, t: Date.now() }; out("info", 3, info[2]); ver++; dictDirty = true; }
        // every Live API action: errors go to the Max console and the status line, never silently
        function lom(label, fn) {
            try { return fn(); }
            catch (e) { var m = String(e && e.message || e); io.post("Spektra XenoPineal: " + label + " failed: " + m + "\n"); say(label + " failed: " + m, true); return -1; }
        }

        // ---------------------------------------------- the bar table
        function barNotes(bar) {
            var T = laneState(), i = li(), opts = { fills: fills };
            if (PACK && S.curve && S.curveOn) { T = T === S ? JSON.parse(JSON.stringify(S)) : T; PACK.applyPedals(T, S.curve, bar); }
            T.lanes[i].mute = false;
            return E.renderWindow(T, i, bar * 4, bar * 4 + 4, opts);
        }
        function writeBar(bar) {
            if (bar < 0) return;
            var half = bar % 2, base = half * SLOTS, slots = {}, bpm = st.tempo || S.bpm, msPerBeat = 60000 / bpm;
            if (st.play) barNotes(bar).forEach(function (n) {
                var s = Math.max(0, Math.min(SLOTS - 1, Math.round((n.b - bar * 4) * PPB)));
                (slots[s] = slots[s] || []).push(playPitch(n), n.v, Math.max(5, Math.round(n.d * msPerBeat)));
            });
            var prev = rendered[half] || {};
            Object.keys(prev).forEach(function (s) { if (!slots[s]) out("tbl", "remove", base + (+s)); });
            Object.keys(slots).forEach(function (s) { out.apply(null, ["tbl", "store", base + (+s)].concat(slots[s])); });
            rendered[half] = slots;
        }
        function refreshTable() { if (st.bar >= 0) { writeBar(st.bar); writeBar(st.bar + 1); } else { writeBar(0); writeBar(1); } }
        function changed(noTable) {
            ver++;
            if (!noTable) refreshTable();
            dictDirty = true;
        }
        // The window views read the state from a Dict. Each write makes one long Max symbol, so it is written only
        // while a window has said hello, and at most every 200 ms (device-ui.js calls this from a Task).
        function syncDict(now) {
            if (!dictDirty || !st.win || !dictName || !io.Dict || now - lastDict < 200) return false;
            try { var d = new io.Dict(dictName); d.set("state", JSON.stringify(S)); d.set("dev", JSON.stringify({ lane: laneId(), li: li(), inst: inst, info: info, status: st.status })); } catch (e) { return false; }
            dictDirty = false; lastDict = now; out("sync"); return true;
        }

        // ---------------------------------------------- parameters
        function setParam(name, v) {
            if (v === "bang") v = 1;            // live.text in Button mode outputs a bang
            v = +v;
            if (KBY[name]) { var K = KBY[name], val = K.pct ? v / 100 : v; if (S.pedals[K.pid].k[K.kid] === val) return; S.pedals[K.pid].k[K.kid] = val; if (K.pid === "scale" && K.kid === "key") S.root = E.rootFromKey(val); changed(); return; }
            var ped = /^(\w+) On$/.exec(name);
            if (ped) { var pid = E.PEDALS.filter(function (P) { return P.label === ped[1]; })[0]; if (pid && S.pedals[pid.id].on !== !!v) { S.pedals[pid.id].on = !!v; changed(); } return; }
            switch (name) {
                case "Trip": if (S.trip !== v / 100) { S.trip = v / 100; changed(); } break;
                case "Play": st.play = v ? 1 : 0; if (!st.play) out("flush"); changed(); break;
                case "Lane": st.lane = v | 0; mapPads(); status(); changed(); break;
                case "Kit": if (PACK && PACK.kits[v | 0] && PACK.kits[v | 0].id === S.kit) { st.kit = v | 0; break; } st.kit = v | 0; loadKit(st.kit, true); status(); break;
                case "Automation": st.curve = v | 0; S.curve = st.curve > 0 && PACK ? PACK.automation[st.curve - 1].id : ""; S.curveOn = !!S.curve; changed(); break;
                case "Write Length": st.len = v | 0; break;
                case "Write Target": st.target = v | 0; break;
                case "Arrange At": st.place = v | 0; break;
                case "Fill": if (v) fill(); break;
                case "Mutate": if (v) mutate(); break;
            }
        }
        function fill() {
            S.pedals.fill.on = true;
            var bar = st.bar >= 0 ? st.bar + 1 : 0;
            Object.keys(fills).forEach(function (b) { if (+b < bar - 2) delete fills[b]; });
            fills[bar] = true; say("fill at the end of bar " + (bar + 1)); changed();
        }
        function mutate() {
            var M = S.pedals.mutate, slot = M.k.slot ? "B" : "A", id = 1 + M.tree.reduce(function (a, n) { return Math.max(a, n.id); }, 0);
            var seed = E.newSeed((M.seeds[slot] || 1) ^ 0x3c5a, M.tree.length);
            M.tree.push({ id: id, seed: seed, parent: M.node }); M.node = id; M.seeds[slot] = seed;
            if (!M.on) { M.on = true; pset("Mutate On", 1); }
            say("mutation " + E.hex(seed) + " in slot " + slot); changed();
        }

        // ---------------------------------------------- LOM writes
        function notesFor(T, i, fromBeat, lenBeats, energy) {
            var U = JSON.parse(JSON.stringify(T)); U.lanes[i].mute = false;
            if (energy) U.pedals.arc.on = false;
            var list = [];
            if (energy) { var sec = E.renderBars(U, lenBeats / 4, { energy: energy, respectMute: false })[i]; list = sec; }
            else list = E.renderBars(U, Math.ceil((fromBeat + lenBeats) / 4), { respectMute: false })[i].filter(function (n) { return n.b >= fromBeat; }).map(function (n) { return { b: n.b - fromBeat, d: n.d, p: n.p, v: n.v }; });
            return list.filter(function (n) { return n.b < lenBeats - 1e-6; }).map(function (n) {
                return { pitch: playPitch(n), start_time: +n.b.toFixed(6), duration: +Math.max(1 / 64, Math.min(n.d, lenBeats - n.b)).toFixed(6), velocity: n.v };
            });
        }
        // get_all_notes_extended returns a dictionary: a JSON string, or an object (Dict in v8)
        function clipNotes(clip) {
            var r = clip.call("get_all_notes_extended"), o = r;
            if (r && typeof r === "object" && typeof r.stringify === "function") o = JSON.parse(r.stringify());
            else if (typeof r === "string") o = JSON.parse(r);
            else if (r && typeof r === "object" && r.length !== undefined) o = JSON.parse(flat(r).join(" "));
            return (o && o.notes) || [];
        }
        function strip(n) { return { pitch: n.pitch, start_time: n.start_time, duration: n.duration, velocity: n.velocity, mute: n.mute ? 1 : 0, probability: n.probability === undefined ? 1 : n.probability, velocity_deviation: n.velocity_deviation || 0 }; }
        function clipName() { var k = PACK && S.kit ? PACK.kit(S.kit) : null; return "XenoPineal " + LANE_LABEL[laneId()] + (k ? " · " + k.name : ""); }
        function plural(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }
        // Write clip, in this order: the clip selected on this track (Replace / Merge); the highlighted empty slot on
        // this track; in the Arrangement, a new clip at the loop (loop on) or at the insert marker; in the Session,
        // a new clip in the first empty slot of this track (a new scene at the end when every slot is full).
        function writeClip() {
            var T = laneState(), i = li(), tr = thisTrack();
            if (!tr) { say("can't find this device's track", true); return -1; }
            if (!num(tr.get("has_midi_input"))) { say("Write clip needs a MIDI track", true); return -1; }
            var clip = api("live_set view detail_clip");
            if (idOf(clip) > 0 && onTrack(clip, tr) && num(clip.get("is_midi_clip"))) {
                var lo = num(clip.get("loop_start")), len = num(clip.get("loop_end")) - lo, prev = clipNotes(clip).map(strip);
                var notes = notesFor(T, i, 0, len).map(function (n) { n.start_time = +(n.start_time + lo).toFixed(6); return n; });
                if (st.target === 0) clip.call("remove_notes_extended", 0, 128, lo, len);
                else notes = notes.filter(function (n) { return !prev.some(function (p) { return p.pitch === n.pitch && Math.abs(p.start_time - n.start_time) < 1e-4; }); });
                if (notes.length) clip.call("add_new_notes", { notes: notes });
                lastWrite = { kind: "clip", id: idOf(clip), prev: prev };
                say((st.target ? "merged " : "wrote ") + plural(notes.length, "note") + " into \"" + text(clip, "name") + "\" (selected clip)");
                return notes.length;
            }
            var view = "";
            try { view = text(api("live_app view"), "focused_document_view"); } catch (e) { view = ""; }
            var slots = ids(tr.get("clip_slots")), slot = api("live_set view highlighted_clip_slot");
            if (view !== "Arranger" && idOf(slot) > 0 && onTrack(slot, tr) && !num(slot.get("has_clip"))) return newSlotClip(T, i, slot, slots.indexOf(idOf(slot)), false);
            if (view === "Arranger") return newArrangementClip(T, i, tr);
            for (var k = 0; k < slots.length; k++) { var sl = api("id " + slots[k]); if (!num(sl.get("has_clip"))) return newSlotClip(T, i, sl, k, false); }
            api("live_set").call("create_scene", -1);                  // Song.create_scene(-1): a new scene at the end
            slots = ids(tr.get("clip_slots"));
            if (!slots.length) { say("no clip slot on this track", true); return -1; }
            return newSlotClip(T, i, api("id " + slots[slots.length - 1]), slots.length - 1, true);
        }
        function newSlotClip(T, i, slot, index, newScene) {
            var beats = LEN_MENU[st.len] * 4;
            slot.call("create_clip", beats);
            var cid = ids(slot.get("clip"))[0], c = cid ? api("id " + cid) : null;
            if (!c || idOf(c) <= 0) { say("Live made no clip in slot " + (index + 1), true); return -1; }
            var nn = notesFor(T, i, 0, beats);
            if (nn.length) c.call("add_new_notes", { notes: nn });
            c.set("name", clipName());
            lastWrite = { kind: "slot", id: idOf(slot) };
            say("wrote " + plural(nn.length, "note") + " into new clip \"" + clipName() + "\" (slot " + (index + 1) + (newScene ? ", new scene" : "") + ", " + plural(LEN_MENU[st.len], "bar") + ")");
            return nn.length;
        }
        function arrangementClipAt(tr, start) {
            var clips = ids(tr.get("arrangement_clips"));
            for (var c = clips.length - 1; c >= 0; c--) { var a = api("id " + clips[c]); if (Math.abs(num(a.get("start_time")) - start) < 1e-3) return a; }
            return null;
        }
        // Arrangement view: at the loop when the Arrangement loop is on, else a Write Length clip at the insert marker
        function newArrangementClip(T, i, tr) {
            var song = api("live_set"), loop = num(song.get("loop")), start, beats;
            if (loop) { start = num(song.get("loop_start")); beats = Math.min(256, num(song.get("loop_length"))); }
            else { start = num(song.get("start_time")); beats = LEN_MENU[st.len] * 4; }
            if (!(beats > 0)) beats = LEN_MENU[st.len] * 4;
            tr.call("create_midi_clip", start, beats);
            var clip = arrangementClipAt(tr, start);
            if (!clip) { say("Live made no arrangement clip at beat " + start, true); return -1; }
            var nn = notesFor(T, i, 0, beats);
            if (nn.length) clip.call("add_new_notes", { notes: nn });
            clip.set("name", clipName());
            lastWrite = { kind: "arrangement", ids: [idOf(clip)] };
            say("wrote " + plural(nn.length, "note") + " into new arrangement clip \"" + clipName() + "\" at bar " + (Math.floor(start / 4) + 1) + (loop ? " (the loop)" : " (insert marker)") + ", " + plural(beats / 4, "bar"));
            return nn.length;
        }
        function sectionsFromCues() {
            var song = api("live_set"), cues = ids(song.get("cue_points")).map(function (id) { var c = api("id " + id); return { time: num(c.get("time")), name: text(c, "name") }; });
            cues.sort(function (a, b) { return a.time - b.time; });
            return cues.map(function (c, k) {
                var end = k + 1 < cues.length ? cues[k + 1].time : c.time + 64, nm = c.name.toLowerCase(), def = SECTIONS[k % SECTIONS.length];
                var m = /intro/.test(nm) ? SECTIONS[0] : /build|rise|up/.test(nm) ? SECTIONS[1] : /drop ?2/.test(nm) ? SECTIONS[4] : /drop|main/.test(nm) ? SECTIONS[2] : /break|down/.test(nm) ? SECTIONS[3] : /outro|end/.test(nm) ? SECTIONS[5] : def;
                return { start: c.time, beats: Math.max(4, end - c.time), label: c.name || m[1], e0: m[3], e1: m[4] };
            });
        }
        function writeArrangement() {
            var T = laneState(), i = li(), tr = thisTrack();
            if (!tr) { say("can't find this device's track", true); return -1; }
            if (!num(tr.get("has_midi_input"))) { say("Write arrangement needs a MIDI track", true); return -1; }
            var secs;
            if (st.place === 1) { secs = sectionsFromCues(); if (!secs.length) { say("no locators in the Arrangement: set Arrange At to Sections", true); return -1; } }
            else { var b = 0, u = 16; secs = SECTIONS.map(function (s) { var o = { start: b * 4, beats: u * s[2] * 4, label: s[1], e0: s[3], e1: s[4] }; b += u * s[2]; return o; }); }
            var made = [], total = 0;
            secs.forEach(function (sec) {
                var bars = sec.beats / 4, en = function (bar) { return sec.e0 + (sec.e1 - sec.e0) * (bars > 1 ? bar / (bars - 1) : 1); };
                tr.call("create_midi_clip", sec.start, sec.beats);      // no documented return value: find it by its start
                var clip = arrangementClipAt(tr, sec.start);
                if (!clip) return;
                var nn = notesFor(T, i, 0, sec.beats, en);
                if (nn.length) clip.call("add_new_notes", { notes: nn });
                clip.set("name", LANE_LABEL[laneId()] + " · " + sec.label);
                made.push(idOf(clip)); total += nn.length;
            });
            lastWrite = { kind: "arrangement", ids: made };
            if (!made.length) { say("Live made no arrangement clips on this track", true); return -1; }
            say("wrote " + plural(made.length, "arrangement clip") + " (" + plural(total, "note") + ") from bar " + (Math.floor(secs[0].start / 4) + 1) + (st.place ? " at the locators" : " at the sections"));
            return made.length;
        }
        function transform() {
            var clip = api("live_set view detail_clip"), tr = thisTrack();
            if (!tr || !(idOf(clip) > 0) || !onTrack(clip, tr) || !num(clip.get("is_midi_clip"))) { say("Transform: select a MIDI clip on this track first", true); return -1; }
            var notes = clipNotes(clip), len = num(clip.get("length")), id = laneId();
            var r = E.transformNotes(S, notes, { pitched: !!PITCHED[id] && inst.kind !== "drums", root: S.root, lenBeats: len, fills: fills });
            lastWrite = { kind: "clip", id: idOf(clip), prev: notes.map(strip) };
            if (r.mods.length) clip.call("apply_note_modifications", { notes: r.mods });
            if (r.adds.length) clip.call("add_new_notes", { notes: r.adds });
            say("transformed " + plural(r.mods.length, "note") + (r.adds.length ? ", added " + r.adds.length + " (Fill)" : "") + " in \"" + text(clip, "name") + "\"");
            return r.mods.length + r.adds.length;
        }
        function revert() {
            var w = lastWrite; if (!w) { say("nothing to revert"); return -1; }
            if (w.kind === "clip") { var c = api("id " + w.id); if (idOf(c) > 0) { var now = clipNotes(c).map(function (n) { return n.note_id; }); if (now.length) c.call.apply(c, ["remove_notes_by_id"].concat(now)); if (w.prev.length) c.call("add_new_notes", { notes: w.prev }); } }
            if (w.kind === "slot") { var s = api("id " + w.id); if (idOf(s) > 0 && num(s.get("has_clip"))) s.call("delete_clip"); }
            if (w.kind === "arrangement") { var tr = thisTrack(); if (tr) w.ids.forEach(function (id) { tr.call("delete_clip", "id", id); }); }
            lastWrite = null; say("reverted the last write (" + (w.kind === "arrangement" ? "deleted " + plural(w.ids.length, "arrangement clip") : w.kind === "slot" ? "deleted the new clip" : "notes put back") + ")"); return 1;
        }

        // ---------------------------------------------- window edits (same actions as the canvas)
        function act(a) {
            var H = host, f = H[a[0]]; if (typeof f === "function") f.apply(H, a.slice(1));
        }
        var host = {
            S: function () { return S; }, ver: function () { return ver; }, playing: function () { return !!st.playing; }, beat: function () { return st.beat || 0; },
            err: function (m) { io.post(m + "\n"); }, begin: function () { }, fillPending: function () { var b = st.bar; for (var k in fills) if (+k > b) return true; return false; },
            toggle: function (pid, force) { if (pid === "fill" && !force) return fill(); pset(E.PBY[pid].label + " On", S.pedals[pid].on ? 0 : 1); },
            knob: function (pid, kid, v) { var K = KNOBS.filter(function (k) { return k.pid === pid && k.kid === kid; })[0]; if (K) pset(K.name, K.pct ? Math.round(v * 1000) / 10 : v); },
            trip: function (v) { pset("Trip", Math.round(v * 1000) / 10); }, fill: fill, mutate: mutate,
            keep: function () { }, lock: function (k) { S.pedals.mutate.locks[k] = !S.pedals.mutate.locks[k]; changed(); },
            loadSeed: function () { var f = S.pedals.seed.k.focus; E.loadGenre(S, E.GENRES[S.pedals.seed.k.genre], false, f ? f - 1 : undefined); changed(); },
            reorder: function (from, to) { var id = S.chain.splice(from, 1)[0]; S.chain.splice(to, 0, id); changed(); },
            laneSet: function (i, key, v) { var ln = S.lanes[i]; if (key === "len") v = Math.max(1, Math.min(32, Math.round(v))); ln[key] = v; changed(); },
            stepSet: function (i, k, o) { var ln = S.lanes[i], arr = ln.vars[ln.var]; if (o === null) arr[k] = null; else if (arr[k]) Object.keys(o).forEach(function (x) { arr[k][x] = o[x]; }); else arr[k] = Object.assign({ v: 100, n: 0, l: 0.6, a: false, s: false }, o); changed(); },
            rotate: function (i, d) { var ln = S.lanes[i], arr = ln.vars[ln.var], n = ln.len, part = arr.slice(0, n); for (var k = 0; k < n; k++) arr[k] = part[(((k - d) % n) + n) % n]; changed(); },
            selectNode: function (id) { var M = S.pedals.mutate, nd = M.tree.filter(function (x) { return x.id === id; })[0]; if (!nd) return; M.node = id; if (nd.seed) M.seeds[M.k.slot ? "B" : "A"] = nd.seed; changed(); },
            sprout: function (seed) { var M = S.pedals.mutate, id = 1 + M.tree.reduce(function (a, n) { return Math.max(a, n.id); }, 0); M.tree.push({ id: id, seed: seed, parent: M.node }); M.node = id; M.seeds[M.k.slot ? "B" : "A"] = seed; changed(); },
            autoTargets: function () { var c = PACK && S.curve ? PACK.curve(S.curve) : null, o = {}; if (c) c.pedals.forEach(function (t) { o[t[0]] = true; }); return o; },
            autoInfo: function () { var c = PACK && S.curve ? PACK.curve(S.curve) : null, k = PACK && S.kit ? PACK.kit(S.kit) : null; return (k ? "kit " + k.name : "") + (c ? " · auto " + c.name : "") + " · " + LANE_LABEL[laneId()] + " lane"; },
            lane: function () { return li(); },
            status: function () { return st.status; },
            hello: function () { st.win = 1; dictDirty = true; }
        };

        // ---------------------------------------------- messages
        function msg(a) {
            var m = a[0];
            if (m === "k") setParam(a.slice(1, a.length - 1).join(" "), a[a.length - 1]);
            else if (m === "bar") { st.bar = +a[1]; writeBar(st.bar + 1); }
            else if (m === "transport") { st.playing = +a[1]; if (!st.playing) { out("flush"); st.bar = -1; rendered = {}; refreshTable(); } }
            else if (m === "beat") st.beat = +a[1];
            else if (m === "write") return a[1] === "arrangement" ? lom("Write arrangement", writeArrangement) : lom("Write clip", writeClip);
            else if (m === "transform") return lom("Transform", transform);
            else if (m === "revert") return lom("Revert", revert);
            else if (m === "act") act(JSON.parse(a.slice(1).join(" ")));
            else if (m === "pad") { st.pad = +a[1] | 0; mapPads(); status(); changed(); }
            else if (m === "scan") later(scan);
            else if (m === "dictname") { dictName = String(a[1]); changed(true); }
            return 0;
        }
        function save() { return JSON.stringify({ v: 1, S: S, pad: st.pad }); }
        function restore(txt) { try { var o = JSON.parse(txt); if (o && o.S && o.S.lanes) { S = E.parse(JSON.stringify(o.S)); S.kit = o.S.kit; S.lead2 = o.S.lead2 || null; st.pad = o.pad | 0; st.restored = 1; changed(); } } catch (e) { io.post("Spektra XenoPineal: stored state ignored: " + e + "\n"); } }
        function init() {
            if (!S.kit) loadKit(st.kit, false);
            scan();
            // the instrument can change: look again after the track's devices change (deferred: not inside Live's notification)
            try { var tr = thisTrack(); if (io.LiveAPI && tr && !st.obs) { st.obs = new io.LiveAPI(function (a) { if (a && a[0] === "devices" && st.inited) later(scan); }, "id " + idOf(tr)); st.obs.property = "devices"; } } catch (e) { }
            // the tempo for note lengths, kept here so the bar table never calls the Live API (it runs on Max's scheduler)
            try { st.tempo = num(api("live_set").get("tempo")) || 0; if (io.LiveAPI && !st.tobs) { st.tobs = new io.LiveAPI(function (a) { if (a && a[0] === "tempo" && +a[1] > 0) st.tempo = +a[1]; }, "live_set"); st.tobs.property = "tempo"; } } catch (e) { }
            st.inited = 1;
        }
        return { msg: msg, host: host, init: init, save: save, syncDict: syncDict, restore: restore, scan: scan, state: function () { return S; }, st: st, inst: function () { return inst; },
                 laneId: laneId, writeBar: writeBar, playPitch: playPitch, KNOBS: KNOBS, LANES: LANES, info: function () { return info; } };
    }
    return { create: create, LANES: LANES, LANE_LABEL: LANE_LABEL, KNOBS: KNOBS, SLOTS: SLOTS, RING: RING, PPB: PPB, LEN_MENU: LEN_MENU, SECTIONS: SECTIONS,
             pack: function () { return PACK; } };
})();
