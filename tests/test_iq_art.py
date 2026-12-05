#!/usr/bin/env python3
"""The /iq gallery: its manifest, its files, and whether its puzzles are fair.

/iq's pictures are puzzles with a right answer, drawn by
scripts/gen_iq_art.py from tables of attributes. Most of what can go wrong
with such a gallery is not a missing file — it is a puzzle that cannot be
won, or can be won two ways. So this suite checks three things:

  * The manifest and the files agree: twenty visual puzzles and two number
    matrices, every file on disk, the right size in pixels and under its
    byte ceiling, six different options a puzzle.
  * The gallery is the generator's own output: run again into a scratch
    directory, every file and the manifest come out byte for byte what is
    committed.
  * Every puzzle is fair, worked out from the tables and not from pixels.
    For each family the answer is derived HERE, from the cells a reader can
    see and the family's rule — not read from the script's own answer — and
    it has to be exactly one of the six options, the one the manifest names.
    Each wrong option has to be that answer with exactly one attribute
    changed, and may not be a cell already on show.

No database, no network, no key. Pillow is needed, as it is to draw.

    python3 tests/test_iq_art.py
"""
import json
import os
import sys
import tempfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)
sys.path.insert(0, os.path.join(REPO, "scripts"))

from PIL import Image                                       # noqa: E402

import gen_iq_art as gen                                    # noqa: E402

GALLERY = os.path.join(REPO, "static", "galleries", "iq")
MANIFEST = os.path.join(REPO, "scripts", "galleries", "iq_manifest.json")

fails = []
checks = [0]


def check(label, ok, detail=""):
    checks[0] += 1
    if not ok:
        fails.append("%s %s" % (label, detail))
    print("  %-66s %s%s" % (label, "ok" if ok else "FAIL",
                            ("  " + str(detail)[:400]) if not ok else ""))


def disk(url):
    return os.path.join(REPO, url.lstrip("/"))


def data(url):
    with open(disk(url), "rb") as fh:
        return fh.read()


print("\n--- the manifest ---")
with open(MANIFEST, encoding="utf-8") as fh:
    ENTRIES = json.load(fh)
VISUAL = [e for e in ENTRIES if e["family"] != "number"]
NUMBER = [e for e in ENTRIES if e["family"] == "number"]
check("twenty visual puzzles and two number matrices, in order",
      [e["id"] for e in VISUAL] == ["v%02d" % n for n in range(1, 21)]
      and [e["id"] for e in NUMBER] == ["n01", "n02"],
      [e["id"] for e in ENTRIES])
check("it is what the script's tables say, to the byte",
      ENTRIES == gen.manifest()
      and open(MANIFEST, encoding="utf-8").read()
      == json.dumps(gen.manifest(), indent=2, ensure_ascii=False) + "\n")
check("a visual entry: id, family, difficulty, art, six options, correct, "
      "rule, answer",
      all(set(e) - {"kicker"} == {"id", "family", "difficulty", "art",
                                  "options", "correct", "rule", "answer_text"}
          and len(e["options"]) == 6 and len(set(e["options"])) == 6
          and e["rule"] and e["answer_text"] for e in VISUAL))
check("  every correct is a 1-based index into its options",
      all(type(e["correct"]) is int and 1 <= e["correct"] <= 6
          for e in VISUAL))
check("  the right answer is not always in the same slot",
      len({e["correct"] for e in VISUAL}) == 6
      and max([e["correct"] for e in VISUAL].count(s) for s in range(1, 7))
      <= 4, [e["correct"] for e in VISUAL])
check("  files are named for their puzzle and slot",
      all(e["art"] == "/static/galleries/iq/%s_art.webp" % e["id"]
          and e["options"] == ["/static/galleries/iq/%s_o%d.webp"
                               % (e["id"], i) for i in range(1, 7)]
          for e in VISUAL))
FAMILIES = [e["family"] for e in VISUAL]
check("six families, each used at least twice",
      set(FAMILIES) == {"texture", "progression", "latin", "mirror",
                        "overlay", "count"}
      and min(FAMILIES.count(f) for f in set(FAMILIES)) >= 2,
      dict((f, FAMILIES.count(f)) for f in set(FAMILIES)))
BANDS = (("easy", range(1, 7), {"texture", "progression"}),
         ("medium", range(7, 15), {"progression", "latin", "mirror"}),
         ("hard", range(15, 21), {"mirror", "overlay", "count"}))
for name, numbers, allowed in BANDS:
    band = [e for e in VISUAL if int(e["id"][1:]) in numbers]
    check("  v%02d-v%02d are %s, from the families that band draws on"
          % (numbers[0], numbers[-1], name),
          all(e["difficulty"] == name and e["family"] in allowed
              for e in band),
          [(e["id"], e["family"], e["difficulty"]) for e in band])
check("the number matrices: an answer, five text options, the right one",
      all(set(e) == {"id", "family", "art", "answer", "options_text",
                     "correct", "rule"}
          and len(e["options_text"]) == 5
          and len(set(e["options_text"])) == 5
          and e["options_text"][e["correct"] - 1] == str(e["answer"])
          for e in NUMBER), NUMBER)
check("  n01 answers 10 and n02 answers 14",
      [e["answer"] for e in NUMBER] == [10, 14]
      and NUMBER[0]["options_text"] == ["8", "9", "10", "12", "14"]
      and NUMBER[0]["correct"] == 3)

print("\n--- the files ---")
referenced = []
for e in VISUAL:
    referenced += [e["art"]] + e["options"]
referenced += [e["art"] for e in NUMBER]
EXTRA = ["share_mem", "share_log", "share_pat", "share_num", "share_vrb",
         "og", "iq_intro"]
on_disk = sorted(os.listdir(GALLERY))
check("every file the manifest names exists",
      all(os.path.isfile(disk(u)) for u in referenced),
      [u for u in referenced if not os.path.isfile(disk(u))][:3])
check("the gallery holds exactly those, five share cards, og and the intro",
      on_disk == sorted([os.path.basename(u) for u in referenced]
                        + [n + ".webp" for n in EXTRA])
      and len(on_disk) == 149, len(on_disk))
check("it is committed, not ignored like the factory galleries",
      os.system("cd %s && git check-ignore -q static/galleries/iq/og.webp"
                % REPO) != 0)


def pixels(name):
    with Image.open(os.path.join(GALLERY, name)) as img:
        return img.size, img.format


SIZES = {"art": ((960, 640), 40 * 1024), "option": ((400, 400), 12 * 1024),
         "share": ((1080, 1350), 90 * 1024), "og": ((1200, 630), 90 * 1024)}


def kind_of(name):
    if name.endswith("_art.webp"):
        return "art"
    if name.startswith("share_"):
        return "share"
    if name == "og.webp":
        return "og"
    if name == "iq_intro.webp":
        return None
    return "option"


wrong_size = [n for n in on_disk if kind_of(n)
              and pixels(n) != (SIZES[kind_of(n)][0], "WEBP")]
check("art 960x640, options 400x400, share 1080x1350, og 1200x630, WebP",
      not wrong_size, wrong_size[:3])
check("  the intro picture is 640x400", pixels("iq_intro.webp")
      == ((640, 400), "WEBP"))
too_big = [(n, os.path.getsize(os.path.join(GALLERY, n))) for n in on_disk
           if kind_of(n) and os.path.getsize(os.path.join(GALLERY, n))
           > SIZES[kind_of(n)][1]]
check("ceilings: art 40 KB, option 12 KB, share 90 KB, og 90 KB",
      not too_big, too_big[:3])
same = [(e["id"], i + 1, j + 1) for e in VISUAL
        for i in range(6) for j in range(i + 1, 6)
        if data(e["options"][i]) == data(e["options"][j])]
check("no option file is byte-identical to another in its puzzle",
      not same, same[:3])


def tone(name, at):
    with Image.open(os.path.join(GALLERY, name)) as img:
        return img.convert("RGB").getpixel(at)


def near(a, b, slack=6):
    return all(abs(x - y) <= slack for x, y in zip(a, b))


check("the ground is #FAFAF7 and the ink #1F2430",
      near(tone("v07_art.webp", (8, 8)), (250, 250, 247))
      and near(tone("v03_o5.webp", (200, 200)), (31, 36, 48)),
      [tone("v07_art.webp", (8, 8)), tone("v03_o5.webp", (200, 200))])
with Image.open(os.path.join(GALLERY, "v07_art.webp")) as img:
    rgb = img.convert("RGB")
    blue = sum(1 for x in range(560, 760, 2) for y in range(420, 600, 2)
               if near(rgb.getpixel((x, y)), (47, 111, 228), 24))
    elsewhere = sum(1 for x in range(0, 540, 4) for y in range(0, 640, 4)
                    if near(rgb.getpixel((x, y)), (47, 111, 228), 24))
check("the accent is the question mark's cell, bottom right, and only that",
      blue > 300 and elsewhere == 0, [blue, elsewhere])

print("\n--- determinism: a rerun writes the same bytes ---")
with tempfile.TemporaryDirectory() as scratch:
    out = os.path.join(scratch, "iq")
    manifest_path = os.path.join(scratch, "manifest.json")
    saved = sys.stdout
    sys.stdout = open(os.devnull, "w")
    try:
        gen.main(out, manifest_path)
    finally:
        sys.stdout.close()
        sys.stdout = saved
    again = sorted(os.listdir(out))
    check("the same 149 file names", again == on_disk, len(again))
    differ = [n for n in again if n in on_disk
              and open(os.path.join(out, n), "rb").read()
              != open(os.path.join(GALLERY, n), "rb").read()]
    check("every file byte for byte what is committed", not differ,
          differ[:5])
    check("and the manifest too",
          open(manifest_path, encoding="utf-8").read()
          == open(MANIFEST, encoding="utf-8").read())
check("the script draws from no random source",
      "random" not in open(os.path.join(REPO, "scripts", "gen_iq_art.py"),
                           encoding="utf-8").read().replace(
          "No randomness", "").replace("randomness", ""))

print("\n--- the puzzles, from the tables ---")
PUZZLES = dict((p["id"], p) for p in gen.PUZZLES)
check("the tables can be read without drawing: twenty puzzles",
      sorted(PUZZLES) == [e["id"] for e in VISUAL]
      and all(PUZZLES[e["id"]]["correct"] == e["correct"]
              and PUZZLES[e["id"]]["family"] == e["family"] for e in VISUAL))
try:
    gen.validate()
    valid = ""
except ValueError as exc:
    valid = str(exc)
check("the script's own validation passes", valid == "", valid)

FIG = ("shape", "fill", "count", "size", "rot", "flip")
TEX = ("kind", "pitch", "angle", "weight", "phase", "fill")
SIZE_ORDER = ("XS", "S", "M", "L", "XL")


def apart(a, b):
    """How many attributes two cells differ in — counted here, not by the
    script."""
    if "strokes" in a:
        return len(set(a["strokes"]) ^ set(b["strokes"]))
    return sum(1 for k in (TEX if "kind" in a else FIG) if a[k] != b[k])


def flipped(cell):
    out = dict(cell)
    out["rot"] = (-cell["rot"]) % 360
    out["flip"] = 1 - cell["flip"]
    return out


def turned(cell):
    out = dict(cell)
    out["rot"] = (cell["rot"] + 90) % 360
    return out


def stepped(cell, attr, by):
    out = dict(cell)
    if attr == "size":
        out["size"] = SIZE_ORDER[SIZE_ORDER.index(cell["size"]) + by]
    elif attr == "rot":
        out["rot"] = (cell["rot"] + by) % 360
    else:
        out[attr] = cell[attr] + by
    return out


def strokes(*cells):
    return [set(c["strokes"]) for c in cells]


def solve(p):
    """`(answer, holds)`: the missing cell worked out from the visible ones
    by the family's rule, and whether every complete row obeys that rule."""
    family = p["family"]
    if family == "texture":
        return p["texture"], True
    grid = p["grid"]
    last = grid[-1]
    full = grid[:-1]
    if family == "progression":
        attr, by = p["step"]["attr"], p["step"]["by"]
        holds = all(stepped(row[0], attr, by) == row[1]
                    and stepped(row[1], attr, by) == row[2] for row in full)
        holds = holds and stepped(last[0], attr, by) == last[1]
        return stepped(last[1], attr, by), holds
    if family == "latin":
        shapes = {c["shape"] for c in grid[0]}
        fills = {c["fill"] for c in grid[0]}
        holds = (len(shapes) == 3 and len(fills) == 3
                 and all({c["shape"] for c in row} == shapes
                         and {c["fill"] for c in row} == fills
                         for row in full)
                 and all({grid[r][c]["shape"] for r in range(3)} == shapes
                         and {grid[r][c]["fill"] for r in range(3)} == fills
                         for c in range(2)))
        by_row = (shapes - {last[0]["shape"], last[1]["shape"]},
                  fills - {last[0]["fill"], last[1]["fill"]})
        by_col = (shapes - {grid[0][2]["shape"], grid[1][2]["shape"]},
                  fills - {grid[0][2]["fill"], grid[1][2]["fill"]})
        holds = holds and by_row == by_col and len(by_row[0]) == 1 \
            and len(by_row[1]) == 1
        answer = dict(last[1])
        answer["shape"] = sorted(by_row[0])[0]
        answer["fill"] = sorted(by_row[1])[0]
        return answer, holds
    if family == "mirror":
        moves = {"flip": flipped, "rot90": turned}

        def run(row):
            cells = [row[0]]
            for op in p["ops"]:
                cells.append(moves[op](cells[-1]))
            return cells
        holds = all(run(row) == row for row in full) \
            and run(last)[:-1] == last[:-1]
        return run(last)[-1], holds
    if family == "overlay":
        def both(a, b):
            x, y = strokes(a, b)
            return x | y if p["op"] == "union" else x ^ y
        holds = all(both(row[0], row[1]) == strokes(row[2])[0]
                    for row in full)
        made = both(last[0], last[1])
        return {"strokes": tuple(s for s in gen.STROKES if s in made)}, holds
    if family == "count":
        holds = (all(len({grid[r][c]["shape"] for r in range(2)}) == 1
                     for c in range(3))
                 and len({grid[0][c]["shape"] for c in range(3)}) == 3
                 and all(len({c["count"] for c in row}) == 1 for row in full)
                 and len({row[0]["count"] for row in grid}) == 3
                 and last[0]["count"] == last[1]["count"])
        answer = dict(last[0])
        answer["shape"] = grid[0][2]["shape"]
        return answer, holds
    raise AssertionError(family)


for e in VISUAL:
    p = PUZZLES[e["id"]]
    answer, holds = solve(p)
    options = p["options"]
    matches = [i + 1 for i, o in enumerate(options) if o == answer]
    looks = [i + 1 for i, o in enumerate(options)
             if gen.visual_key(o) == gen.visual_key(answer)]
    seen = [gen.visual_key(c) for c in gen.visible(p)]
    wrong = [o for i, o in enumerate(options) if i + 1 != p["correct"]]
    ok = (holds and matches == [p["correct"]] and looks == [p["correct"]]
          and all(apart(answer, o) == 1 for o in wrong)
          and len({gen.visual_key(o) for o in options}) == 6
          and not [o for o in wrong if gen.visual_key(o) in seen])
    check("%s %-11s the rule holds; one right answer, in slot %d; five "
          "one-change decoys" % (e["id"], e["family"], p["correct"]), ok,
          {"holds": holds, "matches": matches, "looks": looks,
           "apart": [apart(answer, o) for o in wrong],
           "seen": [i + 1 for i, o in enumerate(options)
                    if i + 1 != p["correct"]
                    and gen.visual_key(o) in seen]})

texture = [p for p in gen.PUZZLES if p["family"] == "texture"]
check("texture answers continue the frame's own texture, phase and all",
      all(p["options"][p["correct"] - 1] == p["texture"] for p in texture)
      and {p["texture"]["kind"] for p in texture}
      == {"dots", "stripes", "diamonds"})
steps = sorted(p["step"]["attr"] for p in gen.PUZZLES
               if p["family"] == "progression")
check("progressions step a count, a size and a rotation between them",
      set(steps) == {"count", "size", "rot"}, steps)
xor = [p for p in gen.PUZZLES if p.get("op") == "xor"]
check("one overlay cancels shared lines instead, and its entry says so",
      len(xor) == 1 and len([p for p in gen.PUZZLES
                             if p.get("op") == "union"]) >= 2
      and [e["id"] for e in VISUAL if e.get("kicker")] == [xor[0]["id"]]
      and "cancel" in xor[0]["kicker"])
check("a mirrored cell only ever appears where the mirror shows: half fills",
      all(c["fill"] == "half" for p in gen.PUZZLES
          for c in gen.visible(p) if c.get("flip")))
used = {c["shape"] for p in gen.PUZZLES if "grid" in p
        for row in p["grid"] for c in row if "shape" in c}
check("shapes come from the stated vocabulary, and all eight are used",
      used == set(gen.SHAPES), sorted(set(gen.SHAPES) ^ used))
check("hatch is only ever a decoy's fill, never part of a frame",
      not [p["id"] for p in gen.PUZZLES if "grid" in p
           for row in p["grid"] for c in row if c.get("fill") == "hatch"])

print("\n--- the number matrices ---")
n01, n02 = [n["grid"] for n in gen.NUMBERS]
check("n01: every step right and every step down adds two; answer 10",
      all(n01[r][c + 1] - n01[r][c] == 2 for r in range(3) for c in range(2)
          if n01[r][c + 1] is not None)
      and all(n01[r + 1][c] - n01[r][c] == 2 for r in range(2)
              for c in range(3) if n01[r + 1][c] is not None)
      and n01[2][1] + 2 == 10 and n01[1][2] + 2 == 10)
check("n02: the third number is the first two added; answer 14",
      all(row[0] + row[1] == row[2] for row in n02[:2])
      and n02[2][0] + n02[2][1] == 14 and n02[2][2] is None)

print("\n%d checks, %d failed" % (checks[0], len(fails)))
for line in fails:
    print("  FAIL " + line[:420])
sys.exit(1 if fails else 0)
