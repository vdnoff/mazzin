#!/usr/bin/env python3
"""Three opt-in engine additions, in a real browser: `text5`, `step.art`, `tone`.

No funnel on disk uses any of them yet, so the walk is over a fixture built
here: /kitchen's own config with six steps rewritten —

    1  pair   + art          4  text5, two-line answers, tones, no art
    2  grid6  + art          5  text6, no art
    3  text5  + art, tones   6  pair,  no art

What is held to:

  - `text5` is a size in GRID_SIZE and a text format, and the cards carry
    `is-text5` without a branch of its own;
  - a step with `art` draws exactly one `.step-art` img with that src and
    alt, between the question and the cards, as one reused node; a step
    without one has none in the document;
  - the art is not a control: no button, no tabindex, and a tap on it is not
    a swipe;
  - the next step's art is asked for while the current step is on screen;
  - a text card's `tone` is a class and a tint, and the chosen state still
    lands on top; a card with no tone, or an unknown one, gets no class;
  - the cards are fully on screen with no scrolling: grid6 + art and
    text5 + art at 390x844, five two-line text5 answers at 390x844 and
    360x780;
  - tracking is what it was: one swipe a step, with the same keys.

Nothing leaves the machine: every request off 127.0.0.1 is aborted.

    python3 tests/test_engine_formats.py
"""
import http.server
import io
import json
import os
import re
import socketserver
import sys
import threading

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

from PIL import Image, ImageDraw                           # noqa: E402
from playwright.sync_api import sync_playwright            # noqa: E402

PORT = 8901
BASE = "http://127.0.0.1:%d" % PORT
CHROME = "/opt/pw-browsers/chromium-1194/chrome-linux/chrome"
ART1 = "/static/galleries/fixture/art-wide.png"
ART2 = "/static/galleries/fixture/art-square.png"

with open(os.path.join(REPO, "static/js/engine.js"), encoding="utf-8") as fh:
    ENGINE = fh.read()
with open(os.path.join(REPO, "static/css/mazzin.css"), encoding="utf-8") as fh:
    CSS = fh.read()
with open(os.path.join(REPO, "funnels/kitchen.json"), encoding="utf-8") as fh:
    KITCHEN = json.load(fh)

fails = []
checks = [0]


def check(label, ok, detail=""):
    checks[0] += 1
    if not ok:
        fails.append("%s %s" % (label, detail))
    print("  %-68s %s%s" % (label, "ok" if ok else "FAIL",
                            ("  " + str(detail)[:400]) if not ok else ""))


def picture(width, height):
    img = Image.new("RGB", (width, height), "#F4F6FA")
    draw = ImageDraw.Draw(img)
    for i in range(3):
        draw.rectangle([40 + i * (width // 3), 60, (i + 1) * (width // 3) - 40,
                        height - 60], outline="#1F4FD8", width=6)
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


IMAGES = {ART1: picture(800, 450), ART2: picture(600, 600)}

SHORT = ["12", "16", "18", "24", "32"]
LONG = ["Almost always, even when nobody is checking the work",
        "Most of the time, unless something else is on fire",
        "About half the time, depending on how the day is going",
        "Rarely, and only when somebody has asked me twice",
        "Almost never; I would rather start over than check it"]
TONES = ["pos", "pos", "mid", "neg", "neg"]


def text_cards(prefix, labels, tones=None):
    cards = []
    for i, label in enumerate(labels):
        card = {"id": "%s%d" % (prefix, i), "label": label, "tags": ["warm"]}
        if tones and tones[i]:
            card["tone"] = tones[i]
        cards.append(card)
    return cards


def fixture():
    cfg = json.loads(json.dumps(KITCHEN))
    by_id = {s["id"]: s for s in cfg["swipe"]["steps"]}
    hook, color, cabinets = by_id["hook"], by_id["color"], by_id["cabinets"]
    hook["art"] = {"img": ART1, "alt": "Three frames in a row"}
    color["art"] = {"img": ART2, "alt": "A square figure"}
    steps = [
        hook, color,
        {"id": "seq", "question": "Which number comes next?",
         "format": "text5", "shuffle": False,
         "art": {"img": ART1, "alt": "A number sequence"},
         "pairs": [{"id": "p1", "images": text_cards("sq", SHORT, TONES)}]},
        {"id": "habit", "question": "How often do you check your own work "
                                    "before you hand it to somebody else?",
         "format": "text5", "shuffle": False,
         # An unknown tone on the last card: it must get no class.
         "pairs": [{"id": "p1", "images": text_cards(
             "hb", LONG, TONES[:3] + [None, "loud"])}]},
        {"id": "six", "question": "Pick one of six", "format": "text6",
         "shuffle": False,
         "pairs": [{"id": "p1", "images": text_cards(
             "sx", ["One", "Two", "Three", "Four", "Five", "Six"])}]},
        cabinets,
    ]
    cfg["swipe"]["steps"] = steps
    cfg["swipe"]["pairs_count"] = len(steps)
    cfg["interstitials"] = []
    return cfg


CFG = fixture()
STEPS = CFG["swipe"]["steps"]
events = []
asked = []


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=REPO, **kw)

    def log_message(self, *a):
        pass

    def _send(self, raw, kind):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = self.path.split("?")[0]
        asked.append(path)
        if path == "/api/pixel-config":
            return self._send(b'{"pixel_id": null}', "application/json")
        if path == "/static/funnels/kitchen.json":
            return self._send(json.dumps(CFG).encode(), "application/json")
        if path in IMAGES:
            return self._send(IMAGES[path], "image/png")
        if path == "/kitchen":
            self.path = "/static/funnel.html"
        return super().do_GET()

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path.split("?")[0] == "/api/track":
            try:
                events.append(json.loads(raw))
            except ValueError:
                events.append({"event": "?"})
        self._send(b"{}", "application/json")


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


STATE = """() => {
  const cards = document.querySelector('#cards');
  const stage = document.querySelector('#stage');
  const arts = [...document.querySelectorAll('.step-art')];
  const art = arts[0] || null;
  const img = art ? art.querySelector('img') : null;
  const box = n => { const b = n.getBoundingClientRect();
                     return [Math.round(b.top), Math.round(b.bottom),
                             Math.round(b.left), Math.round(b.right)]; };
  const kids = [...stage.children];
  return {
    question: document.querySelector('#swipe-caption').textContent,
    cls: [...cards.classList].filter(c => c.startsWith('is-text')
      || c.startsWith('is-grid')),
    cards: [...cards.querySelectorAll('.card')].map(c => ({
      cls: c.className, box: box(c),
      bg: getComputedStyle(c).backgroundColor,
      border: getComputedStyle(c).borderTopColor,
      ink: c.querySelector('.card-text')
        ? getComputedStyle(c.querySelector('.card-text')).color : '' })),
    arts: arts.length,
    imgs: document.querySelectorAll('.step-art img').length,
    art: art ? { src: img.getAttribute('src'), alt: img.alt, box: box(art),
                 tag: art.tagName, tab: art.getAttribute('tabindex'),
                 imgTab: img.getAttribute('tabindex'),
                 buttons: art.querySelectorAll('button, a').length,
                 role: art.getAttribute('role'),
                 after: kids.indexOf(art) > kids.indexOf(
                   document.querySelector('#swipe-caption')),
                 next: art.nextElementSibling && art.nextElementSibling.id,
                 mark: art.__mark || null,
                 radius: getComputedStyle(art).borderTopLeftRadius,
                 border: getComputedStyle(art).borderTopWidth + ' '
                   + getComputedStyle(art).borderTopColor,
                 gap: Math.round(cards.getBoundingClientRect().top
                   - art.getBoundingClientRect().bottom),
                 maxH: getComputedStyle(img).maxHeight,
                 fit: getComputedStyle(img).objectFit,
                 loaded: img.complete && img.naturalWidth > 0 } : null,
    scrolls: cards.scrollHeight > cards.clientHeight + 1,
    vh: innerHeight, vw: innerWidth,
    sh: document.documentElement.scrollHeight,
    sw: document.documentElement.scrollWidth
  };
}"""


def swipes():
    return [e for e in events if e.get("event") == "swipe"]


def wait_step(page, question):
    page.wait_for_function(
        """q => { const c = document.querySelector('#swipe-caption');
                  const b = document.querySelector('#cards');
                  return c && c.textContent === q
                    && b.querySelectorAll('.card').length
                    && !b.classList.contains('is-picking')
                    && !b.classList.contains('is-leaving'); }""",
        arg=question, timeout=10000)
    page.wait_for_timeout(350)


def on_screen(state):
    return (state["sh"] <= state["vh"] and state["sw"] <= state["vw"]
            and not state["scrolls"]
            and all(c["box"][0] >= 0 and c["box"][1] <= state["vh"]
                    for c in state["cards"]))


def walk(browser, width, height):
    print("\n--- %dx%d ---" % (width, height))
    del events[:]
    del asked[:]
    ctx = browser.new_context(viewport={"width": width, "height": height},
                              is_mobile=True, has_touch=True)
    ctx.route(lambda url: not url.startswith(BASE), lambda r: r.abort())
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE + "/kitchen")
    wait_step(page, STEPS[0]["question"])
    full = width == 390

    # 1: pair + art
    s = page.evaluate(STATE)
    check("step 1 (pair + art): exactly one .step-art img, its src and alt",
          s["arts"] == 1 and s["imgs"] == 1 and s["art"]["src"] == ART1
          and s["art"]["alt"] == "Three frames in a row"
          and s["art"]["loaded"], s["art"])
    check("  between the question and the cards, straight above the cards",
          s["art"]["after"] and s["art"]["next"] == "cards"
          and s["art"]["tag"] == "FIGURE", s["art"])
    check("  not a control: no button or link in it, no tabindex, no role",
          s["art"]["buttons"] == 0 and s["art"]["tab"] is None
          and s["art"]["imgTab"] is None and s["art"]["role"] is None)
    check("  full stage width, 12px radius, 1px border, 10px above the cards",
          s["art"]["box"][2] == s["cards"][0]["box"][2]
          and s["art"]["box"][3] == s["cards"][-1]["box"][3]
          and s["art"]["radius"] == "12px"
          and s["art"]["border"] == "1px rgb(229, 231, 235)"
          and s["art"]["gap"] == 10 and s["art"]["fit"] == "contain", s["art"])
    check("  a pair carries no format class, as ever", s["cls"] == [])
    check("  the next step's art was asked for while this one is on screen",
          ART2 in asked, [a for a in asked if "fixture" in a])
    page.evaluate("() => { document.querySelector('.step-art').__mark = 7; }")
    page.locator(".step-art").click()
    page.wait_for_timeout(500)
    check("  a tap on the art is not a swipe",
          swipes() == [] and page.evaluate(STATE)["question"]
          == STEPS[0]["question"], swipes())
    page.locator("#cards .card").first.click()

    # 2: grid6 + art
    wait_step(page, STEPS[1]["question"])
    s = page.evaluate(STATE)
    check("step 2 (grid6 + art): one .step-art, the same node, the new src",
          s["arts"] == 1 and s["imgs"] == 1 and s["art"]["src"] == ART2
          and s["art"]["alt"] == "A square figure" and s["art"]["mark"] == 7
          and s["art"]["loaded"], s["art"])
    check("  over a picture grid the art may take 23% of the height",
          s["cls"] == ["is-grid6"] and len(s["cards"]) == 6
          and s["art"]["maxH"] == "%spx" % ("%g" % (0.23 * height)),
          [s["cls"], s["art"]["maxH"]])
    if full:
        check("  all six cards on screen under it, no scrolling",
              on_screen(s) and min(c["box"][1] - c["box"][0]
                                   for c in s["cards"]) >= 44,
              [s["sh"], s["vh"], s["cards"][-1]["box"]])
    page.locator("#cards .card").first.click()

    # 3: text5 + art + tones
    wait_step(page, STEPS[2]["question"])
    s = page.evaluate(STATE)
    check("step 3 (text5 + art): is-text5 on the cards, five text rows",
          s["cls"] == ["is-text5"] and len(s["cards"]) == 5
          and all("is-text" in c["cls"].split() for c in s["cards"]),
          s["cls"])
    check("  one .step-art, the same node again, over text 27% of the height",
          s["arts"] == 1 and s["art"]["src"] == ART1
          and s["art"]["alt"] == "A number sequence"
          and s["art"]["mark"] == 7 and s["art"]["next"] == "cards"
          and s["art"]["maxH"] == "%spx" % ("%g" % (0.27 * height)), s["art"])
    check("  each row carries its tone as a class",
          [[c for c in card["cls"].split() if c.startswith("tone-")]
           for card in s["cards"]]
          == [["tone-" + t] for t in TONES],
          [c["cls"] for c in s["cards"]])
    if full:
        check("  all five rows on screen under the art, no scrolling",
              on_screen(s), [s["sh"], s["vh"], s["scrolls"],
                             s["cards"][-1]["box"]])
    page.locator("#cards .card").nth(1).click()

    # 4: text5, two-line answers, no art
    wait_step(page, STEPS[3]["question"])
    s = page.evaluate(STATE)
    check("step 4 (text5, no art): no .step-art in the document at all",
          s["arts"] == 0 and s["imgs"] == 0 and s["art"] is None, s["arts"])
    check("  five two-line answers on screen, the column not scrolling",
          s["cls"] == ["is-text5"] and on_screen(s)
          and all(c["box"][1] - c["box"][0] >= 60 for c in s["cards"]),
          [s["sh"], s["vh"], s["scrolls"],
           [c["box"][1] - c["box"][0] for c in s["cards"]]])
    gaps = [s["cards"][i + 1]["box"][0] - s["cards"][i]["box"][1]
            for i in range(4)]
    check("  rows 10px apart", gaps == [10] * 4, gaps)
    tint = {"tone-pos": ("rgb(237, 248, 241)", "rgb(191, 227, 204)"),
            "tone-mid": ("rgb(255, 248, 230)", "rgb(243, 223, 160)"),
            "tone-neg": ("rgb(253, 238, 238)", "rgb(240, 194, 194)")}
    got = [(c["bg"], c["border"]) for c in s["cards"][:3]]
    check("  pos and mid tints: ground and border, the words' colour unchanged",
          got == [tint["tone-pos"], tint["tone-pos"], tint["tone-mid"]]
          and len({c["ink"] for c in s["cards"]}) == 1, got)
    check("  no tone and an unknown tone: no class, the plain white row",
          not [c for c in (s["cards"][3]["cls"] + " "
                           + s["cards"][4]["cls"]).split()
               if c.startswith("tone-")]
          and s["cards"][3]["bg"] == "rgb(255, 255, 255)"
          and s["cards"][4]["bg"] == "rgb(255, 255, 255)",
          [s["cards"][3]["cls"], s["cards"][4]["cls"]])
    page.locator("#cards .card").nth(2).click()
    page.wait_for_timeout(300)
    # The chosen ring is the card's ::after (an inset ring in the accent)
    # with a lift on the card itself; neither is the border the tone sets.
    chosen = page.evaluate(
        "() => { const c = document.querySelector('#cards .card.is-chosen');"
        " if (!c) return null; const a = getComputedStyle(c, '::after');"
        " return [c.className, a.opacity, a.boxShadow,"
        " getComputedStyle(c).backgroundColor,"
        " getComputedStyle(c).transform]; }")
    check("  the chosen state lands on a toned row: ring and lift, over the "
          "tint",
          chosen and "tone-mid" in chosen[0] and chosen[1] == "1"
          and "inset" in chosen[2] and "3px" in chosen[2]
          and chosen[3] == tint["tone-mid"][0]
          and chosen[4] not in ("none", "matrix(1, 0, 0, 1, 0, 0)"), chosen)

    # 5: text6, no art
    wait_step(page, STEPS[4]["question"])
    s = page.evaluate(STATE)
    check("step 5 (text6): unchanged — six rows, no art, no tone",
          s["cls"] == ["is-text6"] and len(s["cards"]) == 6
          and s["arts"] == 0
          and not [c for c in s["cards"] if "tone-" in c["cls"]], s["cls"])
    page.locator("#cards .card").first.click()

    # 6: pair, no art
    wait_step(page, STEPS[5]["question"])
    s = page.evaluate(STATE)
    check("step 6 (pair): no art, no format class",
          s["arts"] == 0 and s["cls"] == [] and len(s["cards"]) == 2)

    got = swipes()
    check("one swipe a step so far, steps 1 to 5, the same three keys",
          [e.get("step") for e in got] == [1, 2, 3, 4, 5]
          and all(sorted(e.get("extra") or {}) == ["chosen", "pair", "shown"]
                  for e in got), got[:1])
    check("  nothing about the art in any tracking event",
          "fixture" not in json.dumps(events)
          and "tone" not in json.dumps(events)
          and not [e for e in events
                   if "art" in e or "art" in (e.get("extra") or {})])
    check("  each art was fetched once: no round trip of its own per step",
          asked.count(ART1) == 1 and asked.count(ART2) == 1,
          [asked.count(ART1), asked.count(ART2)])
    check("no script error", not errors, errors)
    ctx.close()


def main():
    print("\n--- the tables, read off engine.js and mazzin.css ---")
    grid = dict((k, int(v)) for k, v in re.findall(
        r"(\w+): (\d+)",
        re.search(r"var GRID_SIZE = \{([^}]*)\}", ENGINE).group(1)))
    text = set(re.findall(
        r"(\w+): true",
        re.search(r"var TEXT_FORMATS = \{([^}]*)\}", ENGINE).group(1)))
    check("text5 is a size of five in GRID_SIZE, beside the ones it had",
          grid == {"grid3": 3, "grid4": 4, "grid6": 6, "grid12": 12,
                   "text4": 4, "text5": 5, "text6": 6}, grid)
    check("  and a text format", text == {"text4", "text5", "text6"}, text)
    check("  the class comes off the table: no branch names text5",
          ENGINE.count("text5") == 2
          and 'el.cards.classList.toggle("is-" + name, fmt === name);'
          in ENGINE)
    check("the sheet lists is-text5 wherever it lists the other two",
          ".cards.is-text4,\n.cards.is-text5,\n.cards.is-text6 {" in CSS
          and ".stage:has(> .cards.is-text4) .caption,\n"
              ".stage:has(> .cards.is-text5) .caption,\n"
              ".stage:has(> .cards.is-text6) .caption {" in CSS
          and ".cards.is-text5 { gap: 10px; }" in CSS
          # Every selector list naming both of the others names it too.
          and not [sel for sel in re.findall(r"([^{}]+)\{", CSS)
                   if "is-text4" in sel and "is-text6" in sel
                   and "is-text5" not in sel and "/*" not in sel])
    check("the grid gives way to art only where art is present",
          ".stage:has(> .step-art) .cards.is-grid6 {" in CSS
          and CSS.count(".step-art") >= 4)
    check("the one funnel on disk using any of the three is iq",
          ["iq.json"] == [n for n in os.listdir(os.path.join(REPO, "funnels"))
               if n.endswith(".json") and re.search(
                   r'"text5"|"art":|"tone":',
                   open(os.path.join(REPO, "funnels", n)).read())])

    server = Server(("127.0.0.1", PORT), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME)
        walk(browser, 390, 844)
        walk(browser, 360, 780)
        browser.close()
    server.shutdown()

    print("\n%d checks, %d failed" % (checks[0], len(fails)))
    for line in fails:
        print("  FAIL " + line[:420])
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
