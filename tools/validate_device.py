"""Validate the built Spektra devices (Spektra 1.0, Spektra Pump and Spektra XenoPineal).

Checks, per device
  1. devices/<name>.amxd round-trips through Ableton's maxdevtools parser
     (amxd_textconv.parse) and its ptch JSON equals build/<name>.maxpat.
  2. Every object class exists in Max (maxdevtools known_objects + v8ui, which is
     documented at docs.cycling74.com/reference/v8ui but predates that list).
  3. Every patchline references existing boxes and valid inlet/outlet indices.
  4. Inlet/outlet counts match maxdevtools' known_objects for argument-independent classes.
  5. Parameters: unique long names, visibility as specified, info text, presentation
     rects are whole pixels inside the device area.
  6. Embedded code: each v8ui text == devices/<its filename> (the built script), each
     gen~ codebox == one of the .genexpr sources.
  7. Every "script show/hide <name>" targets an existing varname; every s/r name pairs up.

usage: npm run setup:validator (once), then python3 tools/validate_device.py (Python 3.12+)
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAXDIFF = ROOT / "maxdevtools" / "maxdiff"
sys.path.insert(0, str(MAXDIFF))

from amxd_textconv import parse as amxd_parse  # noqa: E402
from known_objects import known_objects  # noqa: E402
from object_aliases import object_aliases  # noqa: E402

# Spektra XenoPineal: the pedal knobs, footswitches, Trip, Play, Fill and Mutate are Automated and Stored (Push banks)
PEDALS_AUTOMATED = set(["Acid Accent", "Acid Density", "Acid Octave", "Acid On", "Acid Slide", "Arc Bars", "Arc Depth", "Arc On", "Arc Shape", "Chance Cond", "Chance On", "Chance Prob", "Chance Vary", "Fill", "Fill Auto", "Fill Length", "Fill On", "Fill Type", "Mutate", "Mutate Amount", "Mutate On", "Mutate Slot", "Phase Drift", "Phase On", "Phase Ratio", "Phase Target", "Play", "Roll Amount", "Roll On", "Roll Ratchet", "Roll Style", "Scale Key", "Scale Mode", "Scale On", "Scale Shift", "Seed Genre", "Seed Lane", "Seed Morph", "Seed On", "Trip"])
DEVICES = [
    # name, device width, parameters that must be Hidden, parameters that must be Automated (all others Stored Only), type
    ("Spektra", 540, {"Freeze", "Reset Peak", "Big View", "Group Window"}, set(), b"aaaa"),
    ("Spektra Pump", 470, {"Preset", "Fit"}, set(), b"aaaa"),
    ("Spektra XenoPineal", 1096, {"Write Clip", "Write Arrangement", "Transform", "Revert", "Big View"}, PEDALS_AUTOMATED, b"mmmm"),
]
TYPE_NAMES = {b"aaaa": "Audio Effect Device", b"mmmm": "MIDI Effect Device"}
GENS = {f: (ROOT / "src" / f).read_text() for f in ("spektra/counter.genexpr", "pump/pump.genexpr")}
DEVICE_H = 169

ALIASES = {**object_aliases, "t": "trigger", "s": "send", "r": "receive", "p": "patcher"}
DOC_CONFIRMED = {"v8ui"}  # https://docs.cycling74.com/reference/v8ui
# classes whose inlet/outlet counts don't depend on arguments
FIXED_COUNTS = {"message", "prepend", "live.dial", "live.tab", "live.menu", "live.text", "live.comment",
                "live.thisdevice", "dspstate~", "buffer~", "pcontrol", "thispatcher", "sig~", "receive",
                "inlet", "plugin~", "plugout~", "comment", "plugphasor~", "plugsync~", "speedlim",
                "transport", "makenote", "flush", "midiformat", "midiin", "midiout", "coll", "umenu", "zl.iter", "change", "metro"}
GEN_CLASSES = {"codebox", "out", "in"}

errors: list[str] = []
notes: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def known_index() -> dict:
    idx = {}
    for b in known_objects["boxes"]:
        bx = b["box"]
        name = bx["text"].split(" ")[0] if bx["maxclass"] == "newobj" else bx["maxclass"]
        idx.setdefault(name, (bx.get("numinlets"), bx.get("numoutlets")))
    return idx


KNOWN = known_index()


def class_of(bx: dict) -> str:
    if bx["maxclass"] == "newobj":
        name = bx["text"].split(" ")[0]
        return ALIASES.get(name, name)
    return bx["maxclass"]


def read_chunks(path: Path) -> dict:
    data = path.read_bytes()
    chunks, i = {}, 0
    while i < len(data):
        tag = data[i:i + 4].decode("ascii")
        size = int.from_bytes(data[i + 4:i + 8], "little")
        chunks[tag] = data[i + 8:i + 8 + size]
        i += 8 + size
    if i != len(data):
        err(f"amxd: trailing bytes ({i} != {len(data)})")
    return chunks


def check_patcher(p: dict, path: str, gen: bool = False) -> None:
    boxes = {b["box"]["id"]: b["box"] for b in p["boxes"]}
    for bid, bx in boxes.items():
        cls = class_of(bx)
        where = f"{path}{bid} ({bx.get('text', bx['maxclass'])})"
        if gen:
            if cls not in GEN_CLASSES:
                err(f"{where}: unexpected gen class {cls}")
        elif cls not in KNOWN and cls not in DOC_CONFIRMED:
            err(f"{where}: unknown Max class '{cls}'")
        args = bx.get("text", "").split()[1:]
        if cls in ("plugin~", "plugout~"):
            # args are logical channel lists: one outlet (plugin~) / inlet (plugout~) per listed channel
            n = len(args) if args else 2
            have = bx.get("numoutlets") if cls == "plugin~" else bx.get("numinlets")
            if have != n:
                err(f"{where}: declares {have} channels but '{bx['text']}' creates {n}")
            if n != 2:
                err(f"{where}: device must be stereo in/out, '{bx['text']}' gives {n} channel(s)")
        elif cls == "trigger" and bx.get("numoutlets") != len(args):
            err(f"{where}: trigger with {len(args)} args declares {bx.get('numoutlets')} outlets")
        if not gen and cls in FIXED_COUNTS and cls in KNOWN and cls not in ("plugin~", "plugout~"):
            kin, kout = KNOWN[cls]
            if (bx.get("numinlets"), bx.get("numoutlets")) != (kin, kout):
                err(f"{where}: in/out {bx.get('numinlets')}/{bx.get('numoutlets')} != known {kin}/{kout}")
        if "patcher" in bx:
            check_patcher(bx["patcher"], f"{path}{bid}::", gen=cls == "gen~")
    for ln in p["lines"]:
        (src, so), (dst, di) = ln["patchline"]["source"], ln["patchline"]["destination"]
        if src not in boxes or dst not in boxes:
            err(f"{path}line {src}->{dst}: missing box")
            continue
        if not 0 <= so < boxes[src]["numoutlets"]:
            err(f"{path}line {src}:{so}->{dst}:{di}: outlet {so} out of range ({boxes[src]['numoutlets']})")
        if not 0 <= di < boxes[dst]["numinlets"]:
            err(f"{path}line {src}:{so}->{dst}:{di}: inlet {di} out of range ({boxes[dst]['numinlets']})")


def walk(p: dict):
    for b in p["boxes"]:
        yield b["box"]
        if "patcher" in b["box"]:
            yield from walk(b["box"]["patcher"])


def check_windows(p: dict, pre: str, path: str = "") -> int:
    """Floating windows (a subpatcher with a thispatcher and v8ui views) open in presentation, where only the
    v8ui views show: presentation rect = patching rect, inside the window; helpers and cords hidden, out of it."""
    found = 0
    for b in p["boxes"]:
        bx = b["box"]
        sub = bx.get("patcher")
        if not sub or sub.get("classnamespace") != "box":
            continue
        where = f"{path}{bx.get('varname') or bx.get('text')}"
        inner = [c["box"] for c in sub["boxes"]]
        if any(c.get("text") == "thispatcher" for c in inner) and any(c["maxclass"] == "v8ui" for c in inner):
            found += 1
            w, h = sub["rect"][2], sub["rect"][3]
            if sub.get("openinpresentation") != 1:
                err(pre + f"window {where}: must open in presentation")
            for c in inner:
                if c["maxclass"] == "v8ui":
                    r = c.get("presentation_rect")
                    if not c.get("presentation") or r != c["patching_rect"]:
                        err(pre + f"window {where}: v8ui {c['id']} not in presentation at its patching rect")
                    elif r[0] < 0 or r[1] < 0 or r[0] + r[2] > w or r[1] + r[3] > h:
                        err(pre + f"window {where}: v8ui {c['id']} {r} outside the window {w}x{h}")
                elif c.get("presentation") or not c.get("hidden"):
                    err(pre + f"window {where}: helper {c['id']} ({c.get('text', c['maxclass'])}) must be hidden and out of presentation")
            if any(not l["patchline"].get("hidden") for l in sub["lines"]):
                err(pre + f"window {where}: patch cords must be hidden")
        found += check_windows(sub, pre, where + "/")
    return found


def check_buttons(p: dict, pre: str) -> int:
    """A live.text in Button mode (mode 0) sends a bang when pressed (Max reference: live.text, "(mouse)"), so it
    must not feed [select N] / [sel N] (a bang never matches). Returns the number of Button-mode live.texts seen."""
    n = 0
    boxes = {b["box"]["id"]: b["box"] for b in p["boxes"]}
    for bx in boxes.values():
        if bx["maxclass"] == "live.text" and bx.get("mode", 1) == 0:
            n += 1
            for l in p["lines"]:
                src, dst = l["patchline"]["source"], l["patchline"]["destination"]
                words = boxes[dst[0]].get("text", "").split() if src[0] == bx["id"] else []
                if words[:1] in (["select"], ["sel"]) and len(words) > 1 and words[1] != "0":
                    err(pre + f"{bx.get('varname', bx['id'])}: a Button-mode live.text sends a bang; [{' '.join(words)}] never fires")
        if "patcher" in bx and bx["patcher"].get("classnamespace") == "box":
            n += check_buttons(bx["patcher"], pre)
    # a bang toggles a live.text ("bang: A bang message will toggle the state of the object"): initialise
    # parameters with "outputvalue", never with a trigger's bang outlet or a bang message
    for l in p["lines"]:
        src, dst = l["patchline"]["source"], l["patchline"]["destination"]
        a, b = boxes[src[0]], boxes[dst[0]]
        if b["maxclass"] != "live.text" or dst[1] != 0:
            continue
        w = a.get("text", "").split()
        bang = (a["maxclass"] == "newobj" and w[:1] in (["t"], ["trigger"]) and src[1] + 1 < len(w) and w[src[1] + 1] in ("b", "bang")) \
            or (a["maxclass"] == "message" and a.get("text", "").strip() == "bang") or a["maxclass"] in ("live.thisdevice", "loadbang")
        if bang:
            err(pre + f"{b.get('varname', b['id'])}: gets a bang, which toggles a live.text; send it outputvalue")
    return n


def check_device(name: str, width: int, hidden: set, automated: set, kind: bytes) -> None:
    amxd, maxpat = ROOT / "devices" / f"{name}.amxd", ROOT / "build" / f"{name}.maxpat"
    pre = f"[{name}] "
    chunks = read_chunks(amxd)
    if chunks.get("ampf") != kind:
        err(pre + f"amxd: ampf is not {kind.decode()} ({TYPE_NAMES[kind]})")
    text = amxd_parse(str(amxd))  # Ableton's parser; raises on malformed files
    if not text.startswith(TYPE_NAMES[kind]):
        err(pre + f"maxdevtools parse: not recognised as {TYPE_NAMES[kind]}")
    out = ROOT / "tests" / "out"
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{name}.amxd.txt").write_text(text)
    ptch = chunks["ptch"]
    if ptch[-1:] != b"\0":
        err(pre + "ptch: missing trailing NUL")
    device = json.loads(ptch.rstrip(b"\0").decode("utf-8"))
    if device != json.loads(maxpat.read_text()):
        err(pre + "amxd ptch JSON differs from the .maxpat")

    top = device["patcher"]
    n0 = len(errors)
    check_patcher(top, pre)
    if top.get("openinpresentation") != 1:
        err(pre + "device must open in presentation")
    if top.get("devicewidth") != width:
        err(pre + f"devicewidth {top.get('devicewidth')} != {width}")
    if top["project"]["amxdtype"] != int.from_bytes(kind, "big"):
        err(pre + f"project.amxdtype is not {TYPE_NAMES[kind]}")

    windows = check_windows(top, pre)
    buttons = check_buttons(top, pre)
    top_ids = {b["box"]["id"] for b in top["boxes"]}
    longnames, params, varnames, sends, recvs, scripts = set(), [], set(), set(), set(), []
    for bx in walk(top):
        if bx.get("varname"):
            varnames.add(bx["varname"])
        words = bx.get("text", "").split()
        if bx["maxclass"] == "newobj" and len(words) > 1 and words[0] in ("s", "send"):
            sends.add(words[1])
        if bx["maxclass"] == "newobj" and len(words) > 1 and words[0] in ("r", "receive"):
            recvs.add(words[1])
        if bx["maxclass"] == "message":
            scripts += [m.split()[2] for m in bx["text"].split(",") if m.split()[:1] == ["script"] and len(m.split()) > 2]
        if bx.get("presentation") and bx["id"] in top_ids:   # the device strip (windows: check_windows)
            r = bx["presentation_rect"]
            if any(v != int(v) for v in r):
                err(pre + f"{bx['id']}: presentation_rect not whole pixels {r}")
            if r[0] < 0 or r[1] < 0 or r[0] + r[2] > width or r[1] + r[3] > DEVICE_H:
                err(pre + f"{bx['id']}: presentation_rect {r} outside {width}x{DEVICE_H}")
        v = bx.get("saved_attribute_attributes", {}).get("valueof")
        if bx.get("parameter_enable") and v:
            ln = v["parameter_longname"]
            if ln in longnames:
                err(pre + f"duplicate parameter long name {ln}")
            longnames.add(ln)
            params.append((ln, v["parameter_shortname"], v.get("parameter_invisible"), v.get("parameter_initial")))
            if not bx.get("annotation"):
                err(pre + f"{ln}: missing annotation (info text)")
        if bx["maxclass"] == "v8ui":
            built = ROOT / "devices" / bx.get("filename", "")
            if not built.is_file() or bx.get("textfile", {}).get("text") != built.read_text():
                err(pre + f"{bx['id']}: embedded v8ui text differs from devices/{bx.get('filename')}")
            if bx.get("presentation") and bx["patching_rect"][2:] != bx["presentation_rect"][2:]:
                err(pre + f"{bx['id']}: v8ui patching and presentation sizes differ")
        if bx["maxclass"] == "codebox" and bx["code"] not in GENS.values():
            err(pre + "gen~ codebox differs from every .genexpr source")
    for ln, _, inv, _ in params:
        want = 2 if ln in hidden else (0 if ln in automated else 1)
        if inv != want:
            err(pre + f"{ln}: parameter_invisible {inv} != {want}")
    missing = (hidden | automated) - longnames
    if missing:
        err(pre + f"expected parameters not found: {sorted(missing)}")
    table = {k: v for k, v in top["parameters"].items() if not k.startswith(("inherited", "parameter"))}
    if sorted(v[0] for v in table.values()) != sorted(longnames):
        err(pre + "parameters table out of sync with parameter boxes")
    for k in table:                                    # keys are box ids, nested as parent::child
        node, ok = top, True
        for part in k.split("::"):
            hit = [b["box"] for b in node.get("boxes", []) if b["box"]["id"] == part]
            if not hit:
                ok = False
                break
            node = hit[0].get("patcher", hit[0])
        if not ok:
            err(pre + f"parameters table key {k} does not resolve to a box")
    for name_ in scripts:
        if name_ not in varnames:
            err(pre + f"script message targets unknown varname {name_}")
    for name_ in sends - recvs:
        err(pre + f"send {name_} has no receive")
    for name_ in recvs - sends:
        if not name_.startswith("---spektra_") or name_ not in sends:
            err(pre + f"receive {name_} has no send")

    classes = sorted({class_of(b) for b in walk(top)})
    notes.append(pre + f"classes: {', '.join(classes)}")
    notes.append(pre + "parameters: " + "; ".join(f"{a} ({b}) vis={c} init={d}" for a, b, c, d in params))
    notes.append(pre + f"floating windows: {windows}, in presentation; Button-mode live.text: {buttons}, none into [select N]")
    notes.append(pre + f"boxes: {sum(1 for _ in walk(top))}, maxdevtools text: tests/out/{name}.amxd.txt ({len(text)} chars), "
                 + ("OK" if len(errors) == n0 else f"{len(errors) - n0} problem(s)"))


def main() -> int:
    for name, width, hidden, automated, kind in DEVICES:
        check_device(name, width, hidden, automated, kind)
    for n in notes:
        print(n)
    if errors:
        print("\nFAILED:")
        for e in errors:
            print("  -", e)
        return 1
    print("\nOK: all device checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
