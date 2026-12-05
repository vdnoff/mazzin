#!/usr/bin/env python3
"""Generate the /iq funnel's whole gallery, and the manifest that describes it.

Console use only, run by hand. Nothing imports this but its own test, and no
route reaches it. Its outputs are committed, so a deploy never builds
anything and the site never depends on Pillow being present:

    pip install pillow
    cd ~/mazzin && python3 scripts/gen_iq_art.py

/iq is a quiz of visual puzzles in the manner of Raven's matrices: a frame
with one cell missing and six candidates for it. As on /brain, the picture IS
the question, so it is drawn rather than shot, and to the same three rules:

  * Flat. One ink on an off-white ground, one accent that is only ever the
    question mark. No gradient, no shadow, nothing to look past.
  * Stated, not drawn by eye. Every cell is a small record of attributes —
    a shape, a fill, a count, a size, a rotation — and every puzzle is a
    table of such records. The right answer is the one record the rule
    produces; each wrong one is that record with exactly ONE attribute
    changed. Nothing about a puzzle exists only in pixels, which is what
    lets tests/test_iq_art.py check all twenty without opening an image.
  * Deterministic. No randomness anywhere, seeded or otherwise. A rerun
    writes the same bytes, and a diff in the gallery means somebody changed
    a table on purpose.

Everything is drawn at three times size and resized down, which is the whole
of the antialiasing. WebP, quality 80, stepped down per file only where a
file would otherwise pass its ceiling.

Written into static/galleries/iq/:

    v<nn>_art.webp       20   the frame, 960x640, the missing cell a "?"
    v<nn>_o1..o6.webp   120   the six candidates, 400x400
    n01_art, n02_art      2   the two number matrices (their options are text)
    share_*.webp          5   one per top domain, 1080x1350
    og.webp               1   1200x630, for the link preview
    iq_intro.webp         1   640x400, the intro screen's picture

and scripts/galleries/iq_manifest.json, one entry per puzzle: its files,
which option is right, and the rule in words. The config phase builds
funnels/iq.json from that file; nothing else reads it.

Six families of rule, each used at least twice:

    texture      a repeating texture with a piece cut out
    progression  one attribute steps across each row
    latin        each row and column holds each shape and each fill once
    mirror       each cell is the one before it, flipped or turned 90 degrees
    overlay      the third cell is the first two laid over each other
    count        the shape changes by column while the count changes by row
"""
import io
import json
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "static", "galleries", "iq")
MANIFEST = os.path.join(ROOT, "scripts", "galleries", "iq_manifest.json")
URL = "/static/galleries/iq/"

ART = (960, 640)
OPTION = 400
SHARE = (1080, 1350)
OG = (1200, 630)
INTRO = (640, 400)

# Quality 80 first, and down a step at a time only for a file that would
# otherwise pass its ceiling. The steps are a fixed list, so which quality a
# file lands on is a fact about the file and not about the run.
QUALITY_STEPS = (80, 74, 68, 62, 56, 50)
CEILING = {"art": 40 * 1024, "option": 12 * 1024, "share": 90 * 1024,
           "og": 90 * 1024, "intro": 40 * 1024}
# Everything is drawn at this multiple and resized down.
SS = 3

GROUND = (250, 250, 247)      # #FAFAF7
INK = (31, 36, 48)            # #1F2430
ACCENT = (47, 111, 228)       # #2F6FE4 — the question mark, and nothing else

# A fixed font, chosen once and named. Same list gen_brain_art.py uses.
FONTS = [
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
     "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    ("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
     "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"),
]


def fonts():
    """`(bold path, regular path)`, or None when the machine has neither.

    Refused rather than fallen back on, as on /brain: Pillow's default face
    would ship a question mark nobody can read.
    """
    for bold, regular in FONTS:
        if os.path.exists(bold) and os.path.exists(regular):
            return bold, regular
    return None


BOLD, REGULAR = fonts() or (None, None)


# =============================================================================
# The tables. Everything from here to "the drawing" is data and pure logic:
# no Pillow call, nothing that needs a font. tests/test_iq_art.py imports the
# module and reads PUZZLES and NUMBERS without drawing a pixel.
# =============================================================================

# --- a figure cell -----------------------------------------------------------
#
# What one cell of a matrix holds: `count` copies of one `shape`, laid out
# like the pips of a die, each at one `size`, filled one way, turned `rot`
# degrees clockwise, and mirrored first when `flip` is set.

SHAPES = ("circle", "square", "triangle", "diamond", "pentagon", "star",
          "cross", "arrow")
# `hatch` is never part of a rule. It exists so a latin square — where every
# pairing of the three shapes with the three real fills is already on show —
# can still be given a wrong fill that is not a cell the reader can see.
FILLS = ("empty", "half", "full", "hatch")
SIZE_ORDER = ("XS", "S", "M", "L", "XL")
SIZE_SCALE = {"XS": 0.50, "S": 0.68, "M": 1.0, "L": 1.20, "XL": 1.45}
FIG_ATTRS = ("shape", "fill", "count", "size", "rot", "flip")

# Where the copies sit, as offsets from the cell's centre in fractions of its
# side, and how big one copy is at size M. The layouts are a die's faces.
DICE = {
    1: [(0, 0)],
    2: [(-0.20, -0.20), (0.20, 0.20)],
    3: [(-0.26, -0.26), (0, 0), (0.26, 0.26)],
    4: [(-0.20, -0.20), (0.20, -0.20), (-0.20, 0.20), (0.20, 0.20)],
    5: [(-0.25, -0.25), (0.25, -0.25), (0, 0), (-0.25, 0.25), (0.25, 0.25)],
    6: [(-0.20, -0.27), (0.20, -0.27), (-0.20, 0), (0.20, 0),
        (-0.20, 0.27), (0.20, 0.27)],
}
UNIT = {1: 0.30, 2: 0.17, 3: 0.125, 4: 0.16, 5: 0.115, 6: 0.115}

# How many degrees turn a shape back onto itself. A rotation that is a
# multiple of this is no change a reader could see.
SYMMETRY = {"circle": 1, "square": 90, "diamond": 90, "cross": 90,
            "triangle": 120, "pentagon": 72, "star": 72, "arrow": 360}


def fig(shape, fill="full", count=1, size="M", rot=0, flip=0):
    return {"shape": shape, "fill": fill, "count": count, "size": size,
            "rot": rot % 360, "flip": flip}


def with_attr(cell, attr, value):
    out = dict(cell)
    out[attr] = value % 360 if attr == "rot" else value
    return out


def hflip(cell):
    """The cell as a mirror shows it. A turn of r becomes a turn of -r."""
    return with_attr(with_attr(cell, "rot", -cell["rot"]),
                     "flip", 1 - cell["flip"])


def rot90(cell):
    return with_attr(cell, "rot", cell["rot"] + 90)


def visual_key(cell):
    """What the cell LOOKS like, so two records that draw the same picture
    compare equal: a circle turned any amount, a full shape mirrored, a
    square turned 45 degrees and a diamond."""
    if "strokes" in cell:
        return ("overlay", tuple(sorted(cell["strokes"])))
    if "kind" in cell:
        return ("texture",) + tuple(cell[k] for k in TEX_ATTRS)
    shape, rot, flip = cell["shape"], cell["rot"], cell["flip"]
    if cell["fill"] == "half":
        # Half-filled, every turn shows. A mirrored circle is the unmirrored
        # one turned half way round.
        if shape == "circle" and flip:
            rot, flip = (rot + 180) % 360, 0
    else:
        flip = 0
        if cell["fill"] == "hatch":
            # The hatching turns with the shape: 180 degrees brings it back.
            rot = rot % math.lcm(SYMMETRY[shape], 180) \
                if SYMMETRY[shape] > 1 else rot % 180
        else:
            if shape == "square":
                shape, rot = "diamond", rot + 45
            rot = rot % SYMMETRY[shape]
    return ("figure", shape, cell["fill"], cell["count"], cell["size"], rot,
            flip)


# --- an overlay cell ---------------------------------------------------------
#
# A cell made of strokes rather than of a shape: any set of these seven. Two
# cells laid over each other are the union of their sets.
STROKES = ("h", "v", "d1", "d2", "ring", "box", "dot")


def lines(*strokes):
    return {"strokes": tuple(s for s in STROKES if s in strokes)}


def toggle(cell, stroke):
    have = set(cell["strokes"])
    have ^= {stroke}
    return lines(*have)


# --- a texture ---------------------------------------------------------------
#
# A repeating pattern over the whole frame: one element on every point of a
# square lattice (or, for stripes and grid, the lattice's own lines).
TEX_KINDS = ("dots", "crosses", "diamonds", "stripes", "grid")
TEX_ATTRS = ("kind", "pitch", "angle", "weight", "phase", "fill")
# The piece cut out of a texture frame, in the frame's own pixels.
HOLE = (700, 400, 900, 600)


def tex(kind, pitch, angle=0, weight=12, phase=0.0, fill="solid"):
    return {"kind": kind, "pitch": pitch, "angle": angle, "weight": weight,
            "phase": phase, "fill": fill}


# --- the puzzles -------------------------------------------------------------
#
# `_p` states one puzzle: its frame, the five single-attribute changes that
# make the wrong answers, and which of the six slots the right one sits in.
# The slot is a table rather than a shuffle — the engine shuffles at run
# time, and the manifest says which file is right.

CORRECT_SLOT = {
    "v01": 3, "v02": 1, "v03": 5, "v04": 2, "v05": 6, "v06": 4, "v07": 4,
    "v08": 2, "v09": 6, "v10": 1, "v11": 3, "v12": 5, "v13": 2, "v14": 6,
    "v15": 1, "v16": 4, "v17": 3, "v18": 5, "v19": 2, "v20": 6,
}


def difficulty(pid):
    n = int(pid[1:])
    return "easy" if n <= 6 else "medium" if n <= 14 else "hard"


def changed(answer, change):
    attr, value = change
    if attr == "toggle":
        return toggle(answer, value)
    return with_attr(answer, attr, value)


def _p(pid, family, rule, answer_text, wrong, grid=None, texture=None,
       **extra):
    answer = texture if family == "texture" else grid[-1][-1]
    options = [changed(answer, change) for change in wrong]
    options.insert(CORRECT_SLOT[pid] - 1, answer)
    out = {"id": pid, "family": family, "difficulty": difficulty(pid),
           "rule": rule, "answer_text": answer_text, "wrong": list(wrong),
           "options": options, "correct": CORRECT_SLOT[pid]}
    if family == "texture":
        out["texture"] = texture
    else:
        out["grid"] = grid
    out.update(extra)
    return out


def _rows(starts, attr, values):
    """A progression: each row is its start with `attr` stepping across."""
    return [[with_attr(start, attr, v) for v in row_values]
            for start, row_values in zip(starts, values)]


def _latin(shapes, fills, shape_at, fill_at):
    return [[fig(shapes[shape_at(r, c) % 3], fills[fill_at(r, c) % 3])
             for c in range(3)] for r in range(3)]


def _chain(starts, ops):
    """A mirror matrix: each row is its start, then each op applied in turn."""
    rows = []
    for start in starts:
        row = [start]
        for op in ops:
            row.append(MIRROR_OPS[op](row[-1]))
        rows.append(row)
    return rows


MIRROR_OPS = {"flip": hflip, "rot90": rot90}


def _overlay(pairs, op):
    rows = []
    for a, b in pairs:
        both = set(a["strokes"]) | set(b["strokes"]) if op == "union" \
            else set(a["strokes"]) ^ set(b["strokes"])
        rows.append([a, b, lines(*both)])
    return rows


PUZZLES = [
    # ---- easy: textures and one-attribute rows ------------------------------
    _p("v01", "texture", "the pattern of dots carries on unbroken",
       "evenly spaced solid dots, in line with the rest",
       [("kind", "crosses"), ("pitch", 44), ("angle", 45), ("weight", 22),
        ("fill", "hollow")],
       texture=tex("dots", 64, weight=14)),
    _p("v02", "texture", "the diagonal stripes carry on unbroken",
       "stripes at the same slant, spacing and thickness, lined up with "
       "the rest",
       [("angle", 135), ("pitch", 32), ("weight", 22), ("kind", "grid"),
        ("phase", 0.5)],
       texture=tex("stripes", 48, angle=45, weight=12)),
    _p("v03", "progression", "across each row the count goes 1, 2, 3",
       "three full triangles",
       [("count", 4), ("shape", "diamond"), ("fill", "empty"), ("size", "S"),
        ("rot", 180)],
       grid=_rows([fig("circle"), fig("square"), fig("triangle")], "count",
                  [[1, 2, 3]] * 3),
       step={"attr": "count", "by": 1}),
    _p("v04", "texture", "the pattern of hollow diamonds carries on unbroken",
       "hollow diamonds at the same spacing and size",
       [("fill", "solid"), ("kind", "dots"), ("pitch", 52), ("weight", 28),
        ("angle", 30)],
       texture=tex("diamonds", 72, weight=20, fill="hollow")),
    _p("v05", "progression",
       "across each row the shape grows: small, medium, large",
       "the large diamond",
       [("size", "XL"), ("shape", "circle"), ("fill", "empty"),
        ("fill", "half"), ("count", 2)],
       grid=_rows([fig("star"), fig("pentagon"), fig("diamond")], "size",
                  [["S", "M", "L"]] * 3),
       step={"attr": "size", "by": 1}),
    _p("v06", "progression",
       "across each row the shape turns an eighth of a turn each time",
       "the full arrow pointing right",
       [("rot", 135), ("rot", 180), ("shape", "pentagon"), ("fill", "half"),
        ("size", "S")],
       grid=_rows([fig("triangle"), fig("arrow", "empty"), fig("arrow")],
                  "rot", [[0, 45, 90]] * 3),
       step={"attr": "rot", "by": 45}),

    # ---- medium: rows that start differently, latin squares, mirrors --------
    _p("v07", "latin", "each row and each column holds each shape and each "
       "fill once",
       "the full pentagon",
       [("shape", "circle"), ("fill", "hatch"), ("size", "S"), ("count", 2),
        ("rot", 180)],
       grid=_latin(("triangle", "pentagon", "star"),
                   ("full", "empty", "half"),
                   lambda r, c: r + c, lambda r, c: r + 2 * c)),
    _p("v08", "progression",
       "across each row one more shape is added, and each row starts one "
       "higher",
       "five full diamonds",
       [("count", 6), ("shape", "star"), ("fill", "empty"), ("size", "S"),
        ("fill", "half")],
       grid=_rows([fig("circle"), fig("square"), fig("diamond")], "count",
                  [[1, 2, 3], [2, 3, 4], [3, 4, 5]]),
       step={"attr": "count", "by": 1}),
    _p("v09", "mirror", "the second cell of each row is the first one in a "
       "mirror",
       "the half-filled pentagon, mirrored",
       [("rot", 90), ("flip", 0), ("shape", "arrow"), ("fill", "full"),
        ("size", "S")],
       grid=_chain([fig("arrow", "half", rot=45),
                    fig("pentagon", "half", rot=90)], ["flip"]),
       ops=["flip"]),
    _p("v10", "latin", "each row and each column holds each shape and each "
       "fill once",
       "the full cross",
       [("shape", "star"), ("fill", "hatch"), ("size", "S"), ("count", 2),
        ("rot", 45)],
       grid=_latin(("cross", "diamond", "circle"), ("half", "full", "empty"),
                   lambda r, c: r + 2 * c, lambda r, c: r + c)),
    _p("v11", "mirror", "each cell is the one before it turned a quarter "
       "turn, reading left to right and on to the next row",
       "the half-filled arrow pointing up",
       [("rot", 45), ("rot", 135), ("fill", "full"), ("fill", "empty"),
        ("shape", "triangle")],
       grid=_chain([fig("arrow", "half", rot=0), fig("arrow", "half", rot=270),
                    fig("arrow", "half", rot=180)], ["rot90", "rot90"]),
       ops=["rot90", "rot90"]),
    _p("v12", "progression",
       "across each row the half-filled shape turns an eighth of a turn "
       "each time",
       "the half-filled triangle pointing right",
       [("rot", 135), ("fill", "full"), ("fill", "empty"),
        ("shape", "pentagon"), ("size", "S")],
       grid=_rows([fig("circle", "half"), fig("square", "half"),
                   fig("triangle", "half")], "rot", [[0, 45, 90]] * 3),
       step={"attr": "rot", "by": 45}),
    _p("v13", "latin", "each row and each column holds each shape and each "
       "fill once",
       "the half-filled star",
       [("shape", "pentagon"), ("fill", "hatch"), ("size", "S"),
        ("count", 2), ("rot", 180)],
       grid=_latin(("star", "arrow", "square"), ("empty", "half", "full"),
                   lambda r, c: 2 * r + c, lambda r, c: r + c)),
    _p("v14", "mirror", "across each row the arrow turns a quarter turn, and "
       "each row starts a quarter turn further on",
       "the full arrow pointing up",
       [("rot", 45), ("rot", 90), ("fill", "half"), ("shape", "triangle"),
        ("size", "S")],
       grid=_chain([fig("arrow", "empty", rot=0), fig("arrow", "half", rot=90),
                    fig("arrow", "full", rot=180)], ["rot90", "rot90"]),
       ops=["rot90", "rot90"]),

    # ---- hard: two moves at once, overlays, two attributes at once ----------
    _p("v15", "mirror", "the second cell is the first in a mirror; the third "
       "is the second turned a quarter turn",
       "the half-filled pentagon, mirrored and upright",
       [("rot", 90), ("flip", 0), ("shape", "arrow"), ("fill", "full"),
        ("size", "S")],
       grid=_chain([fig("triangle", "half", rot=0),
                    fig("arrow", "half", rot=45),
                    fig("pentagon", "half", rot=90)], ["flip", "rot90"]),
       ops=["flip", "rot90"]),
    _p("v16", "overlay", "the third cell is the first two laid over each "
       "other",
       "the square with a line across it, a diagonal and a centre dot",
       [("toggle", "h"), ("toggle", "dot"), ("toggle", "v"),
        ("toggle", "ring"), ("toggle", "d2")],
       grid=_overlay([(lines("h"), lines("v")), (lines("ring"), lines("d1")),
                      (lines("box", "h"), lines("d2", "dot"))], "union"),
       op="union"),
    _p("v17", "count", "the shape changes by column and the count by row",
       "three full arrows pointing up",
       [("count", 4), ("shape", "triangle"), ("fill", "empty"),
        ("size", "S"), ("rot", 90)],
       grid=[[fig(shape, count=count)
              for shape in ("square", "star", "arrow")]
             for count in (1, 2, 3)]),
    _p("v18", "overlay", "the third cell is the first two laid over each "
       "other; a line they share is drawn once",
       "the ring with both diagonals and an upright line",
       [("toggle", "d1"), ("toggle", "d2"), ("toggle", "h"),
        ("toggle", "box"), ("toggle", "dot")],
       grid=_overlay([(lines("ring", "h"), lines("h", "v")),
                      (lines("box", "d1"), lines("d1", "dot")),
                      (lines("ring", "d1"), lines("d1", "d2", "v"))],
                     "union"),
       op="union"),
    _p("v19", "count", "the shape changes by column and the count by row",
       "four empty triangles",
       [("count", 5), ("shape", "pentagon"), ("fill", "full"), ("size", "S"),
        ("rot", 180)],
       grid=[[fig(shape, "empty", count=count)
              for shape in ("circle", "cross", "triangle")]
             for count in (2, 3, 4)]),
    _p("v20", "overlay", "the third cell is the first two laid over each "
       "other, and a line they share cancels out",
       "the ring with an upright line and one diagonal",
       [("toggle", "h"), ("toggle", "ring"), ("toggle", "v"),
        ("toggle", "dot"), ("toggle", "d2")],
       grid=_overlay([(lines("h", "v"), lines("v")),
                      (lines("box", "d1"), lines("d1", "d2")),
                      (lines("ring", "h", "v"), lines("h", "d1"))], "xor"),
       op="xor",
       kicker="Here a line that appears in both cells cancels out."),
]

# The two number matrices. Their frame is drawn; their answers are text the
# config writes, so the manifest carries the choices rather than files.
NUMBERS = [
    {"id": "n01", "family": "number",
     "grid": [[2, 4, 6], [4, 6, 8], [6, 8, None]], "answer": 10,
     "options_text": ["8", "9", "10", "12", "14"], "correct": 3,
     "rule": "each step right, and each step down, adds two"},
    {"id": "n02", "family": "number",
     "grid": [[3, 7, 10], [2, 8, 10], [5, 9, None]], "answer": 14,
     "options_text": ["11", "12", "14", "15", "16"], "correct": 3,
     "rule": "the third number in each row is the first two added together"},
]

# One share card per top domain: its file, its label, and the glyph on it.
SHARES = [
    ("share_mem", "Memory Mind", fig("square", "half", count=4)),
    ("share_log", "Logic Mind", lines("box", "d1", "d2")),
    ("share_pat", "Pattern Mind", fig("diamond", "empty", count=5)),
    ("share_num", "Number Mind", fig("circle", "full", count=6)),
    ("share_vrb", "Word Mind", "Aa"),
]


def visible(puzzle):
    """Every cell of the frame a reader can see: all but the last."""
    if puzzle["family"] == "texture":
        return []
    cells = [c for row in puzzle["grid"] for c in row]
    return cells[:-1]


def validate():
    """The promises the tables make, checked without drawing. Raises on the
    first broken one, naming the puzzle."""
    for p in PUZZLES:
        pid = p["id"]
        keys = [visual_key(o) for o in p["options"]]
        if len(p["options"]) != 6 or len(set(keys)) != 6:
            raise ValueError("%s: its six options are not six different "
                             "pictures" % pid)
        answer = p["options"][p["correct"] - 1]
        seen = {visual_key(c) for c in visible(p)}
        for i, option in enumerate(p["options"], start=1):
            if i == p["correct"]:
                continue
            if visual_key(option) in seen:
                raise ValueError("%s: option %d is a cell already on show"
                                 % (pid, i))
            if differences(answer, option) != 1:
                raise ValueError("%s: option %d is not one change away"
                                 % (pid, i))


def differences(a, b):
    """How many attributes apart two cells of one kind are."""
    if "strokes" in a:
        return len(set(a["strokes"]) ^ set(b["strokes"]))
    attrs = TEX_ATTRS if "kind" in a else FIG_ATTRS
    return sum(1 for k in attrs if a[k] != b[k])


def manifest():
    out = []
    for p in PUZZLES:
        entry = {"id": p["id"], "family": p["family"],
                 "difficulty": p["difficulty"],
                 "art": URL + p["id"] + "_art.webp",
                 "options": [URL + "%s_o%d.webp" % (p["id"], i)
                             for i in range(1, 7)],
                 "correct": p["correct"], "rule": p["rule"],
                 "answer_text": p["answer_text"]}
        if p.get("kicker"):
            entry["kicker"] = p["kicker"]
        out.append(entry)
    for n in NUMBERS:
        out.append({"id": n["id"], "family": n["family"],
                    "art": URL + n["id"] + "_art.webp", "answer": n["answer"],
                    "options_text": n["options_text"],
                    "correct": n["correct"], "rule": n["rule"]})
    return out


# =============================================================================
# The drawing.
# =============================================================================

def ngon(cx, cy, r, sides, phase=0.0):
    out = []
    for i in range(sides):
        angle = math.radians(phase + i * 360.0 / sides)
        out.append((cx + r * math.cos(angle), cy + r * math.sin(angle)))
    return out


def star_points(cx, cy, r, points=5, inner=0.45, phase=-90.0):
    out = []
    for i in range(points * 2):
        radius = r if i % 2 == 0 else r * inner
        angle = math.radians(phase + i * 180.0 / points)
        out.append((cx + radius * math.cos(angle),
                    cy + radius * math.sin(angle)))
    return out


def cross_points(cx, cy, r, arm=0.34):
    a = r * arm
    return [(cx - a, cy - r), (cx + a, cy - r), (cx + a, cy - a),
            (cx + r, cy - a), (cx + r, cy + a), (cx + a, cy + a),
            (cx + a, cy + r), (cx - a, cy + r), (cx - a, cy + a),
            (cx - r, cy + a), (cx - r, cy - a), (cx - a, cy - a)]


def arrow_points(cx, cy, r):
    """An arrow pointing up, as one polygon."""
    unit = [(0, -1), (0.78, -0.08), (0.30, -0.08), (0.30, 1), (-0.30, 1),
            (-0.30, -0.08), (-0.78, -0.08)]
    return [(cx + x * r, cy + y * r) for x, y in unit]


def shape_points(shape, cx, cy, r):
    """The upright outline of a shape, or None for the circle."""
    if shape == "square":
        return ngon(cx, cy, r, 4, 45)
    if shape == "diamond":
        return ngon(cx, cy, r, 4, 0)
    if shape == "triangle":
        return ngon(cx, cy, r, 3, -90)
    if shape == "pentagon":
        return ngon(cx, cy, r, 5, -90)
    if shape == "star":
        return star_points(cx, cy, r)
    if shape == "cross":
        return cross_points(cx, cy, r)
    if shape == "arrow":
        return arrow_points(cx, cy, r)
    return None


def glyph(shape, fill, rot, flip, r, stroke):
    """One copy of a shape as a mask: white where the ink goes.

    Drawn upright and unmirrored on a tile of its own, then mirrored, then
    turned — in that order, which is the order `hflip` and `rot90` assume.
    `r` and `stroke` are already in oversize pixels.
    """
    half = int(math.ceil(r + stroke)) + 2
    size = half * 2
    tile = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(tile)
    c = half
    pts = shape_points(shape, c, c, r)

    def body(target):
        if pts is None:
            target.ellipse([c - r, c - r, c + r, c + r], fill=255)
        else:
            target.polygon(pts, fill=255)

    if fill == "full":
        body(draw)
    elif fill in ("half", "hatch"):
        inside = Image.new("L", (size, size), 0)
        body(ImageDraw.Draw(inside))
        cut = Image.new("L", (size, size), 0)
        cutter = ImageDraw.Draw(cut)
        if fill == "half":
            cutter.rectangle([0, 0, c, size], fill=255)     # the left half
        else:
            gap = max(4, int(stroke * 2.6))
            for x in range(-size, size * 2, gap):
                cutter.line([(x, 0), (x + size, size)], fill=255,
                            width=max(2, int(stroke * 0.7)))
        tile.paste(255, (0, 0), Image.composite(
            inside, Image.new("L", (size, size), 0), cut))
    # The outline, on every fill, so a full shape and an empty one are the
    # same size to the pixel. Round joins: a dot on every corner.
    w = max(2, int(round(stroke)))
    if pts is None:
        draw.ellipse([c - r, c - r, c + r, c + r], outline=255, width=w)
    else:
        draw.line(pts + [pts[0]], fill=255, width=w)
        for x, y in pts:
            draw.ellipse([x - w / 2.0, y - w / 2.0, x + w / 2.0, y + w / 2.0],
                         fill=255)
    if flip:
        tile = ImageOps.mirror(tile)
    if rot:
        tile = tile.rotate(-rot, resample=Image.BICUBIC)
    return tile


class Card(object):
    """One picture, drawn oversize and resized down when encoded.

    Coordinates are in pixels of the finished picture; the oversize factor
    is applied here and nowhere else.
    """

    def __init__(self, width, height=None, ground=GROUND):
        self.w = width
        self.h = height or width
        self.img = Image.new("RGB", (self.w * SS, self.h * SS), ground)
        self.d = ImageDraw.Draw(self.img)

    def box(self, x, y, side, colour=INK, width=2.0, fill=None, radius=0.09,
            height=None):
        self.d.rounded_rectangle(
            [x * SS, y * SS, (x + side) * SS, (y + (height or side)) * SS],
            radius * side * SS, fill=fill, outline=colour,
            width=max(1, int(round(width * SS))))

    def text(self, body, size, cx, cy, colour=INK, bold=True):
        font = ImageFont.truetype(BOLD if bold else REGULAR, int(size * SS))
        b = self.d.textbbox((0, 0), body, font=font)
        self.d.text((cx * SS - (b[2] - b[0]) / 2.0 - b[0],
                     cy * SS - (b[3] - b[1]) / 2.0 - b[1]),
                    body, font=font, fill=colour)

    def text_left(self, body, size, x, baseline, colour=INK, bold=True):
        """Left-aligned at `x`, sitting on `baseline`. Returns its width."""
        font = ImageFont.truetype(BOLD if bold else REGULAR, int(size * SS))
        self.d.text((x * SS, baseline * SS), body, font=font, fill=colour,
                    anchor="ls")
        return self.d.textlength(body, font=font) / float(SS)

    def stamp(self, mask, cx, cy, colour=INK):
        """Ink through a mask, centred on (cx, cy)."""
        self.img.paste(colour, (int(round(cx * SS - mask.size[0] / 2.0)),
                                int(round(cy * SS - mask.size[1] / 2.0))),
                       mask)

    def question(self, x, y, side):
        """The missing cell: a rounded box and a bold "?", both in accent."""
        self.box(x, y, side, colour=ACCENT, width=max(3.0, side * 0.022),
                 fill=GROUND)
        self.text("?", side * 0.50, x + side / 2.0, y + side / 2.0,
                  colour=ACCENT)

    def figure(self, cell, x, y, side):
        stroke = side * 0.030
        scale = SIZE_SCALE[cell["size"]]
        r = UNIT[cell["count"]] * scale * side
        mask = glyph(cell["shape"], cell["fill"], cell["rot"], cell["flip"],
                     r * SS, stroke * SS)
        for dx, dy in DICE[cell["count"]]:
            self.stamp(mask, x + side * (0.5 + dx), y + side * (0.5 + dy))

    def overlay(self, cell, x, y, side):
        cx, cy = (x + side / 2.0) * SS, (y + side / 2.0) * SS
        e = 0.30 * side * SS
        w = max(2, int(round(side * 0.034 * SS)))
        have = cell["strokes"]

        def line(x0, y0, x1, y1):
            self.d.line([(x0, y0), (x1, y1)], fill=INK, width=w)
            for px, py in ((x0, y0), (x1, y1)):
                self.d.ellipse([px - w / 2.0, py - w / 2.0, px + w / 2.0,
                                py + w / 2.0], fill=INK)

        if "box" in have:
            self.d.rectangle([cx - e, cy - e, cx + e, cy + e], outline=INK,
                             width=w)
        if "ring" in have:
            q = e * 0.80
            self.d.ellipse([cx - q, cy - q, cx + q, cy + q], outline=INK,
                           width=w)
        if "h" in have:
            line(cx - e, cy, cx + e, cy)
        if "v" in have:
            line(cx, cy - e, cx, cy + e)
        if "d1" in have:
            line(cx - e, cy - e, cx + e, cy + e)
        if "d2" in have:
            line(cx - e, cy + e, cx + e, cy - e)
        if "dot" in have:
            q = 0.085 * side * SS
            self.d.ellipse([cx - q, cy - q, cx + q, cy + q], fill=INK)

    def cell(self, cell, x, y, side):
        if "strokes" in cell:
            self.overlay(cell, x, y, side)
        else:
            self.figure(cell, x, y, side)

    def texture(self, t, window, scale):
        """The texture as it falls inside `window` of the frame, drawn
        `scale` times life size. The lattice is anchored to the frame's
        centre, so a window is a true piece of the whole."""
        x0, y0, x1, y1 = window
        k = scale * SS
        angle = math.radians(t["angle"])
        ux, uy = math.cos(angle), math.sin(angle)
        vx, vy = -uy, ux
        pitch, weight = float(t["pitch"]), float(t["weight"])
        ox = ART[0] / 2.0 + t["phase"] * pitch * (ux + vx)
        oy = ART[1] / 2.0 + t["phase"] * pitch * (uy + vy)
        reach = int(math.hypot(ART[0], ART[1]) / pitch) + 2

        def at(wx, wy):
            return ((wx - x0) * k, (wy - y0) * k)

        if t["kind"] in ("stripes", "grid"):
            far = math.hypot(ART[0], ART[1])
            w = max(1, int(round(weight * k)))
            sets = [(ux, uy, vx, vy)]
            if t["kind"] == "grid":
                sets.append((vx, vy, ux, uy))
            for ax, ay, bx, by in sets:
                for i in range(-reach, reach + 1):
                    px, py = ox + i * pitch * ax, oy + i * pitch * ay
                    self.d.line([at(px - far * bx, py - far * by),
                                 at(px + far * bx, py + far * by)],
                                fill=INK, width=w)
            return
        margin = weight * 2
        for i in range(-reach, reach + 1):
            for j in range(-reach, reach + 1):
                px = ox + pitch * (i * ux + j * vx)
                py = oy + pitch * (i * uy + j * vy)
                if not (x0 - margin <= px <= x1 + margin
                        and y0 - margin <= py <= y1 + margin):
                    continue
                cx, cy = at(px, py)
                r = weight * k
                thin = max(1, int(round(weight * 0.36 * k)))
                if t["kind"] == "dots":
                    if t["fill"] == "solid":
                        self.d.ellipse([cx - r, cy - r, cx + r, cy + r],
                                       fill=INK)
                    else:
                        self.d.ellipse([cx - r, cy - r, cx + r, cy + r],
                                       outline=INK, width=thin)
                elif t["kind"] == "diamonds":
                    pts = ngon(cx, cy, r, 4, t["angle"])
                    if t["fill"] == "solid":
                        self.d.polygon(pts, fill=INK)
                    else:
                        self.d.line(pts + [pts[0], pts[1]], fill=INK,
                                    width=thin)
                else:   # crosses
                    for ax, ay in ((ux, uy), (vx, vy)):
                        self.d.line([(cx - r * ax, cy - r * ay),
                                     (cx + r * ax, cy + r * ay)],
                                    fill=INK, width=max(1, int(round(
                                        weight * 0.46 * k))))

    def encode(self, quality):
        out = self.img.resize((self.w, self.h), Image.LANCZOS)
        buf = io.BytesIO()
        out.save(buf, "WEBP", quality=quality, method=6)
        return buf.getvalue()


# --- the frames --------------------------------------------------------------

def layout(rows, cols):
    """Where a matrix's cells sit in the 960x640 frame: `(x, y, side)` each."""
    side, gap = (168, 18) if rows == 3 else (250, 24)
    left = (ART[0] - cols * side - (cols - 1) * gap) / 2.0
    top = (ART[1] - rows * side - (rows - 1) * gap) / 2.0
    return [[(left + c * (side + gap), top + r * (side + gap), side)
             for c in range(cols)] for r in range(rows)]


def matrix_art(puzzle):
    card = Card(*ART)
    grid = puzzle["grid"]
    spots = layout(len(grid), len(grid[0]))
    for r, row in enumerate(grid):
        for c, cell in enumerate(row):
            x, y, side = spots[r][c]
            if r == len(grid) - 1 and c == len(row) - 1:
                card.question(x, y, side)
            else:
                card.box(x, y, side)
                card.cell(cell, x, y, side)
    return card


def texture_art(puzzle):
    card = Card(*ART)
    card.texture(puzzle["texture"], (0, 0, ART[0], ART[1]), 1.0)
    x0, y0, x1, _y1 = HOLE
    card.question(x0, y0, x1 - x0)
    return card


def option_card(puzzle, option):
    card = Card(OPTION)
    if puzzle["family"] == "texture":
        card.texture(option, HOLE, OPTION / float(HOLE[2] - HOLE[0]))
    else:
        card.cell(option, 0, 0, OPTION)
    return card


def number_art(entry):
    card = Card(*ART)
    spots = layout(3, 3)
    for r, row in enumerate(entry["grid"]):
        for c, value in enumerate(row):
            x, y, side = spots[r][c]
            if value is None:
                card.question(x, y, side)
            else:
                card.box(x, y, side)
                card.text(str(value), side * 0.42, x + side / 2.0,
                          y + side / 2.0)
    return card


def wordmark(card, x, baseline, size):
    """mazzin, small, with the dot in the accent."""
    width = card.text_left("mazzin", size, x, baseline)
    card.text_left(".", size, x + width, baseline, colour=ACCENT)


def share_card(label, mark):
    card = Card(*SHARE)
    side = 520
    x, y = (SHARE[0] - side) / 2.0, 250
    if isinstance(mark, dict):
        card.cell(mark, x, y, side)
    else:
        card.text(mark, 300, SHARE[0] / 2.0, y + side / 2.0)
    card.text(label, 104, SHARE[0] / 2.0, 950)
    wordmark(card, 72, SHARE[1] - 76, 44)
    return card


def og_card():
    card = Card(*OG)
    side, gap = 150, 26
    x = 96
    for i, cell in enumerate((fig("triangle", "half"), fig("circle", count=3),
                              lines("box", "d1", "d2"))):
        card.box(x + i * (side + gap), 110, side)
        card.cell(cell, x + i * (side + gap), 110, side)
    card.question(x + 3 * (side + gap), 110, side)
    card.text_left("Pattern & Logic Challenge", 68, x, 430)
    card.text_left("Spot the rule. Pick the missing piece.", 34, x, 500,
                   bold=False)
    wordmark(card, x, OG[1] - 48, 30)
    return card


def intro_card():
    """A small three-by-three with its last cell missing: v07's own frame."""
    card = Card(*INTRO)
    grid = PUZZLES[6]["grid"]
    side, gap = 104, 12
    left = (INTRO[0] - 3 * side - 2 * gap) / 2.0
    top = (INTRO[1] - 3 * side - 2 * gap) / 2.0
    for r in range(3):
        for c in range(3):
            x, y = left + c * (side + gap), top + r * (side + gap)
            if r == 2 and c == 2:
                card.question(x, y, side)
            else:
                card.box(x, y, side)
                card.cell(grid[r][c], x, y, side)
    return card


# --- main --------------------------------------------------------------------

def main(out=None, manifest_path=None):
    """Draw everything into `out` and write the manifest. Both default to
    the committed places; the test passes a scratch directory."""
    out = out or OUT
    manifest_path = manifest_path or MANIFEST
    if not BOLD:
        raise SystemExit("no usable font on this machine — see FONTS above")
    validate()
    if not os.path.isdir(out):
        os.makedirs(out)
    written = []

    def put(card, name, kind):
        """Encode at the first quality that fits the file's ceiling."""
        for quality in QUALITY_STEPS:
            data = card.encode(quality)
            if len(data) <= CEILING[kind]:
                break
        else:
            raise SystemExit("%s.webp is %d bytes at quality %d, over its "
                             "%d ceiling" % (name, len(data), quality,
                                             CEILING[kind]))
        with open(os.path.join(out, name + ".webp"), "wb") as fh:
            fh.write(data)
        written.append((name, quality, len(data)))

    for puzzle in PUZZLES:
        art = texture_art if puzzle["family"] == "texture" else matrix_art
        put(art(puzzle), puzzle["id"] + "_art", "art")
        for i, option in enumerate(puzzle["options"], start=1):
            put(option_card(puzzle, option), "%s_o%d" % (puzzle["id"], i),
                "option")
    for entry in NUMBERS:
        put(number_art(entry), entry["id"] + "_art", "art")
    for name, label, mark in SHARES:
        put(share_card(label, mark), name, "share")
    put(og_card(), "og", "og")
    put(intro_card(), "iq_intro", "intro")

    if not os.path.isdir(os.path.dirname(manifest_path)):
        os.makedirs(os.path.dirname(manifest_path))
    with open(manifest_path, "w", encoding="utf-8") as fh:
        json.dump(manifest(), fh, indent=2, ensure_ascii=False)
        fh.write("\n")

    biggest = max(written, key=lambda w: w[2])
    lowered = [w for w in written if w[1] != QUALITY_STEPS[0]]
    print("%d files written to %s" % (len(written), out))
    print("largest: %s.webp at %d bytes" % (biggest[0], biggest[2]))
    print("below quality %d: %s" % (QUALITY_STEPS[0], ", ".join(
        "%s (q%d)" % (w[0], w[1]) for w in lowered) or "none"))
    return written


if __name__ == "__main__":
    main(*sys.argv[1:3])
