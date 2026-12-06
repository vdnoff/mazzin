#!/usr/bin/env python3
"""Integrity checks over funnels/iq.json — the IQ test.

/iq is a quiz with right answers: visual puzzles drawn by
scripts/gen_iq_art.py, a few riddles and number questions, three digit-span
rounds and two memory callbacks. So, as on /brain, most of what can go wrong
is not a typo — it is a question that cannot be answered right, or one whose
right answer the config scores as wrong. This file checks the shape and the
game:

  * The config loads the way the server loads it, and its static copy is the
    same bytes.
  * Thirty-two scored steps, each with exactly one hit and the rest misses,
    all of one domain; four agree/disagree steps and two about-you steps
    that score nothing.
  * Every puzzle in the gallery's manifest is used exactly once, with its
    own art above its own six options, and the option the manifest calls
    correct is the one carrying the hit.
  * The memory rounds can be won: the digit a round asks for is the digit
    that was shown at that position, and the word and the number asked for
    later are the ones the reader was told to keep.
  * Every picture the config names is on disk.
  * The copy keeps off the words this funnel may not use, and counts the
    same everywhere: thirty-eight questions, thirty-two answers scored.

And the walk itself, in a real browser at 390x844 and 360x780: the intro,
all thirty-eight steps with the right answer tapped on every scored one,
every screen in between, and the result page — with no step needing a scroll
to reach its last option, every answer piece shown whole and at least 96px
square, and one swipe event a step.

The picture steps stand on rules in mazzin.css that hang off
`.stage:has(> .step-art)`, which only a step with art produces. The last
part walks /kitchen and /brain twice — once on the stylesheet as it is and
once with every rule that names `.step-art` taken out — and asserts the two
walks are the same, box for box: those rules reach no funnel without art.

Where this config departs from the brief it was written to, each because the
engine on main has no such feature and this phase adds none:

  * Memorise screens are ordinary interstitials with the thing to memorise
    as the headline. A flash draws image frames only and must dismiss
    itself, so it can hold neither a word nor a button.
  * The first word to memorise is on the intro card: no interstitial fires
    before step 1.
  * The number to memorise comes after q23, not q22: one interstitial a
    step, and q22's is the checkpoint.
  * A digit-span screen holds four seconds, the ceiling for a screen that is
    not a flash.
  * The disclaimer's own sentence says "clinical", a word on the banned
    list. That sentence is the one place it may appear.
  * q34's rule line stays in the step's `sub`: folded into the question it
    takes three lines at 360x780, and the question is held to two.

No database, no network, no key.

    python3 tests/test_iq_check.py
"""
import http.server
import json
import os
import re
import socketserver
import sys
import threading
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

import config                                              # noqa: E402

fails = []
checks = [0]


def check(label, ok, detail=""):
    checks[0] += 1
    if not ok:
        fails.append("%s %s" % (label, detail))
    print("  %-66s %s%s" % (label, "ok" if ok else "FAIL",
                            ("  " + str(detail)[:400]) if not ok else ""))


def read(rel):
    with open(os.path.join(REPO, rel), encoding="utf-8") as fh:
        return fh.read()


def on_disk(url):
    return os.path.isfile(os.path.join(REPO, url.lstrip("/")))


print("\n--- the config ---")
cfg = config.load_funnel("iq")
check("it loads through config.load_funnel, as slug iq",
      cfg["slug"] == "iq" and cfg["funnel_id"] == "iq"
      and cfg["locale"] == "en" and config.funnel_exists("iq"))
check("the static copy is the same bytes",
      read("funnels/iq.json") == read("static/funnels/iq.json"))
check("brain's theme, test keys, timing tracked",
      cfg["theme"] == "brain" and cfg["stripe_mode"] == "test"
      and cfg["track_timing"] is True)
check("the result module is named, and both its files are on disk",
      cfg["result_module"] == "/static/js/result_iq.js"
      and cfg["result_css"] == "/static/css/result_iq.css"
      and on_disk(cfg["result_module"]) and on_disk(cfg["result_css"]))
check("title and link preview",
      cfg["meta"] == {"title": "IQ Test — Mazzin",
                      "og_image": "/static/galleries/iq/og.webp"})
intro = cfg["intro"]
check("the intro card, as written",
      intro["kicker"] == "IQ TEST"
      and intro["image"] == "/static/galleries/iq/iq_intro.webp"
      and intro["headline"] == "How smart are you, really?"
      and intro["chips"] == ["5 MINUTES", "NO SIGN-UP", "NO SUBSCRIPTION",
                             "INSTANT RESULT"]
      and intro["cta"] == "Start My IQ Test"
      and intro["sub"] == "38 questions on patterns, numbers, logic and "
      "memory. Your IQ score and cognitive profile at the end."
      and intro["foot_note"] == "For entertainment and educational purposes.")
check("  and it carries the first word to memorise",
      "Cognitive" in intro["foot"] and "memorize" in intro["foot"].lower())
swipe = cfg["swipe"]
STEPS = swipe["steps"]
check("thirty-eight steps, and pairs_count says so",
      len(STEPS) == 38 and swipe["pairs_count"] == 38
      and [s["id"] for s in STEPS] == ["q%02d" % n for n in range(1, 39)])
check("the swipe header",
      swipe["headline"] == "IQ Test"
      and swipe["subtext"] == "38 questions. No sign-up."
      and swipe["hint"] == "Pick the answer that fits."
      and swipe["label_mode"] == "check" and swipe["round_pill"] is True)
check("a kicker counted n/38 straight through, the last two ABOUT YOU",
      [s["kicker"] for s in STEPS]
      == ["QUESTION · %d/38" % n for n in range(1, 37)]
      + ["ABOUT YOU · 37/38", "ABOUT YOU · 38/38"])

print("\n--- the engine it is written for ---")
ENGINE = read("static/js/engine.js")
grid = dict((k, int(v)) for k, v in re.findall(
    r"(\w+): (\d+)", re.search(r"var GRID_SIZE = \{([^}]*)\}", ENGINE).group(1)))
text_formats = set(re.findall(r"(\w+): true", re.search(
    r"var TEXT_FORMATS = \{([^}]*)\}", ENGINE).group(1)))


def images(step):
    return step["pairs"][0]["images"]


check("every step names a format the engine has, with that many options",
      all(len(s["pairs"]) == 1 and grid.get(s["format"]) == len(images(s))
          for s in STEPS),
      [(s["id"], s["format"], len(images(s))) for s in STEPS
       if grid.get(s["format"]) != len(images(s))])
check("the engine has what the config leans on: art, tone, letters, hold",
      "function setStepArt(st)" in ENGINE and "var TONES = " in ENGINE
      and ".letters === true" in ENGINE and "entry.hold === true" in ENGINE)
check("option ids are unique across the whole walk",
      len({i["id"] for s in STEPS for i in images(s)})
      == sum(len(images(s)) for s in STEPS))

print("\n--- scoring ---")
DOMAINS = ("mem", "log", "pat", "num", "vrb")


def tags(step):
    return [t for i in images(step) for t in i["tags"]]


def scored(step):
    return any(t.endswith("_hit") for t in tags(step))


SCORED = [s for s in STEPS if scored(s)]
check("thirty-two scored steps", len(SCORED) == 32, len(SCORED))
check("  and iq_score says so: 70 + 2.35 a hit, all 32 capped at 145",
      cfg["iq_score"] == {"base": 70, "per_hit": 2.35, "min": 70, "max": 145,
                          "scored": 32, "sd": 15, "mean": 100,
                          "domains": {"mem": "Memory", "log": "Logic",
                                      "pat": "Pattern", "num": "Numeric",
                                      "vrb": "Verbal"}}
      and 0 <= cfg["iq_score"]["base"] + 32 * cfg["iq_score"]["per_hit"]
      - cfg["iq_score"]["max"] < cfg["iq_score"]["per_hit"]
      and cfg["iq_score"]["base"] + 31 * cfg["iq_score"]["per_hit"]
      < cfg["iq_score"]["max"])
bad = []
for s in SCORED:
    ts = tags(s)
    dom = {t.split("_")[0] for t in ts}
    if (ts.count(next(iter(dom)) + "_hit") != 1 or len(dom) != 1
            or next(iter(dom)) not in DOMAINS
            or sorted(set(ts)) != sorted({next(iter(dom)) + "_hit",
                                          next(iter(dom)) + "_miss"})
            or any(len(i["tags"]) != 1 for i in images(s))):
        bad.append(s["id"])
check("each scored step: one hit, the rest misses, all of one domain",
      not bad, bad)
per = dict((d, len([s for s in SCORED if tags(s)[0].startswith(d + "_")]))
           for d in DOMAINS)
check("every domain has at least one scored step",
      all(per.values()) and sum(per.values()) == 32, per)
LIKERT = {"q04": "lik_hands", "q10": "lik_3d", "q31": "lik_effort",
          "q35": "lik_detail"}
by_id = dict((s["id"], s) for s in STEPS)
check("four agree/disagree steps: a profile tag and a tone on every option",
      all([i["tags"] for i in images(by_id[sid])]
          == [[tag, "lik_" + tone] for tone in ("pos", "pos", "mid", "neg",
                                                "neg")]
          and [i["tone"] for i in images(by_id[sid])]
          == ["pos", "pos", "mid", "neg", "neg"]
          and [i["label"] for i in images(by_id[sid])]
          == ["Strongly Agree", "Agree", "Neutral", "Disagree",
              "Strongly Disagree"]
          for sid, tag in LIKERT.items()))
check("  and tone is on no other step",
      not [s["id"] for s in STEPS if s["id"] not in LIKERT
           and any("tone" in i for i in images(s))])
check("the two about-you steps carry age_* and edu_* only",
      [i["tags"] for i in images(by_id["q37"])]
      == [["age_21"], ["age_30"], ["age_40"], ["age_50"], ["age_65"]]
      and [i["tags"] for i in images(by_id["q38"])]
      == [["edu_%d" % n] for n in range(1, 6)])
unscored = [s["id"] for s in STEPS if not scored(s)]
check("what scores nothing: the four and the two, and nothing else",
      unscored == ["q04", "q10", "q31", "q35", "q37", "q38"], unscored)
check("q02 scores verbal on 2nd, q03 pattern on 8",
      [(i["label"], i["tags"]) for i in images(by_id["q02"])
       if i["tags"][0].endswith("_hit")] == [("2nd", ["vrb_hit"])]
      and [(i["label"], i["tags"]) for i in images(by_id["q03"])
           if i["tags"][0].endswith("_hit")] == [("8", ["pat_hit"])])

print("\n--- the manifest: every puzzle once, the right option the hit ---")
MANIFEST = json.loads(read("scripts/galleries/iq_manifest.json"))
BY_ART = {}
for s in STEPS:
    if s.get("art"):
        BY_ART.setdefault(s["art"]["img"], []).append(s)
check("every manifest puzzle's art is on exactly one step",
      all(len(BY_ART.get(e["art"], [])) == 1 for e in MANIFEST)
      and len(BY_ART) == len(MANIFEST) == 22,
      [e["id"] for e in MANIFEST if len(BY_ART.get(e["art"], [])) != 1])
order = [e["id"] for s in STEPS if s.get("art")
         for e in MANIFEST if e["art"] == s["art"]["img"]]
check("  in order: v01-v09 on q11-q19, n01 n02, v10-v17, v18-v20",
      order == ["v%02d" % n for n in range(1, 10)] + ["n01", "n02"]
      + ["v%02d" % n for n in range(10, 21)]
      and [s["id"] for s in STEPS if s.get("art")]
      == ["q%02d" % n for n in list(range(11, 20)) + [21, 22]
          + list(range(23, 31)) + [32, 33, 34]])
wrong = []
for e in MANIFEST:
    step = BY_ART[e["art"]][0]
    opts = images(step)
    if e["family"] == "number":
        ok = (step["format"] == "text5"
              and [o["label"] for o in opts] == e["options_text"]
              and [o["tags"] for o in opts]
              == [["num_hit" if i + 1 == e["correct"] else "num_miss"]
                  for i in range(5)])
    else:
        dom = "pat" if e["family"] in ("texture", "progression",
                                       "latin") else "log"
        ok = (step["format"] == "grid6" and step["shuffle"] is True
              and step["question"] == "Which piece completes the pattern?"
              and [o["img"] for o in opts] == e["options"]
              and [o["tags"] for o in opts]
              == [[dom + ("_hit" if i + 1 == e["correct"] else "_miss")]
                  for i in range(6)])
    if not ok or not step["art"].get("alt"):
        wrong.append(e["id"])
check("each step holds its puzzle's own options, the correct one the hit",
      not wrong, wrong)
check("  texture, progression and latin score pattern; the rest logic",
      per["pat"] == 12 and per["log"] == 9 and per["vrb"] == 2, per)
kick = [e for e in MANIFEST if e.get("kicker")]
check("the one puzzle with a note of its own shows it under the question",
      len(kick) == 1 and BY_ART[kick[0]["art"]][0].get("sub")
      == kick[0]["kicker"]
      and not [s["id"] for s in STEPS if s.get("sub")
               and s is not BY_ART[kick[0]["art"]][0]])
check("only the picture steps shuffle; every other step is dealt as written",
      all(s["shuffle"] is (s["format"] == "grid6") for s in STEPS))

print("\n--- the memory rounds can be won ---")
INTER = cfg["interstitials"]
after = dict((e["after_step"], e) for e in INTER)
check("one screen between steps at most, in order",
      len(after) == len(INTER) == 8
      and [e["after_step"] for e in INTER] == [6, 7, 8, 11, 22, 23, 33, 38],
      sorted(after))
SPANS = (("q07", 6, 2, 4), ("q08", 7, 3, 5), ("q09", 8, 4, 6))
for sid, anchor, position, length in SPANS:
    screen = after[anchor]
    digits = screen["line"].replace(" ", "")
    step = by_id[sid]
    hit = [i["label"] for i in images(step) if i["tags"] == ["mem_hit"]]
    check("%s: the digit asked for is the one shown at that position" % sid,
          len(digits) == length and digits.isdigit()
          and len(set(digits)) == length
          and hit == [digits[position - 1]]
          and step["question"] == "What was the %s digit?"
          % {2: "2nd", 3: "3rd", 4: "4th"}[position]
          and {i["label"] for i in images(step)} <= set(digits)
          and len({i["label"] for i in images(step)}) == min(length, 5)
          and step["format"] == "text%d" % min(length, 5)
          and step["letters"] is True
          and screen["auto_advance_ms"] == 4000 and "cta" not in screen,
          [digits, hit])
check("  the sequences are 7385, 49261 and 385174",
      [after[n]["line"].replace(" ", "") for n in (6, 7, 8)]
      == ["7385", "49261", "385174"])
check("q20 asks for the word the intro told the reader to keep",
      [i["label"] for i in images(by_id["q20"]) if i["tags"] == ["mem_hit"]]
      == ["Cognitive"] and "Cognitive" in intro["foot"])
check("q36 asks for the number shown after q23, which waits for its button",
      after[23]["line"] == "4726" and after[23]["hold"] is True
      and after[23]["cta"] == "I've memorized it"
      and "auto_advance_ms" not in after[23]
      and [i["label"] for i in images(by_id["q36"])
           if i["tags"] == ["mem_hit"]] == ["4726"]
      and by_id["q36"]["format"] == "text4")
check("nothing is given to memorise that is never asked for",
      "Elephant" not in read("funnels/iq.json")
      and [e["line"] for e in INTER if e.get("hold")] == ["4726"])
check("the checkpoints, the last five and the close, as written",
      after[11]["line"].startswith("You're moving faster than most people")
      and after[11]["auto_advance_ms"] == 2600
      and after[22]["personal"]["axis"] == "pat"
      and sorted(after[22]["personal"]["lines"]) == ["pat_hit", "pat_miss"]
      and after[33]["template"] == "almost"
      and after[33]["line"] == "Only 5 questions left!"
      and after[33]["sub"].startswith("You've answered 87% ")
      and round(100 * 33 / 38) == 87
      and after[38] == {"after_step": 38, "template": "almost",
                        "kicker": "Computing", "line": "All 38 in.",
                        "sub": "Calculating your IQ score…",
                        "cta": "See my IQ score", "auto_advance_ms": 2400})
check("no screen is a flash: the engine's flash holds pictures only",
      not [e for e in INTER if e["template"] == "flash" or "flash" in e])

print("\n--- the pictures ---")
paths = [intro["image"], cfg["meta"]["og_image"]]
paths += [s["art"]["img"] for s in STEPS if s.get("art")]
paths += [i["img"] for s in STEPS for i in images(s) if i.get("img")]
paths += [c["img"] for c in cfg["share_cards"]]
check("every picture the config names is on disk, under the iq gallery",
      all(p.startswith("/static/galleries/iq/") and on_disk(p)
          for p in paths) and len(paths) == 2 + 22 + 120 + 5,
      [p for p in paths if not on_disk(p)][:3])

print("\n--- types, price, report ---")
STYLES = cfg["styles"]
check("five types, one per domain, by that domain's hits",
      [(s["id"], s["name"], s["tags"], s["accent"]) for s in STYLES]
      == [("memory_mind", "The Recorder", ["mem_hit"], "#3B7DD8"),
          ("logic_mind", "The Analyst", ["log_hit"], "#8E6FD8"),
          ("pattern_mind", "The Pattern Seer", ["pat_hit"], "#4CAF7D"),
          ("number_mind", "The Calculator", ["num_hit"], "#F2B33D"),
          ("word_mind", "The Wordsmith", ["vrb_hit"], "#E0744F")])
check("  a blurb each, and none of them names a score",
      all(len(s["blurb"]) > 120 and "IQ" not in s["blurb"] for s in STYLES))
check("a share card per type, on its domain's picture",
      [(c["id"], c["img"]) for c in cfg["share_cards"]]
      == [(s["id"], "/static/galleries/iq/share_%s.webp" % s["tags"][0][:3])
          for s in STYLES])
check("9.99 eur, on a 4.99 launch offer",
      cfg["pricing"] == {"amount_cents": 999, "currency": "eur",
                         "cta": "Reveal my IQ score"}
      and cfg["sale"] == {"active": True, "price_cents": 499,
                          "regular_price_cents": 999, "label": "Launch Offer",
                          "ends": "2026-12-31T23:59:59-12:00"})
import payments                                            # noqa: E402
import datetime                                            # noqa: E402
price, sale = payments._effective_price(
    cfg, datetime.datetime(2026, 12, 6, tzinfo=datetime.timezone.utc))
check("  which is what payments would charge today",
      price == 499 and sale is not None, price)
co = cfg["checkout"]
check("checkout: single page, express, consent asked and not pre-ticked",
      co["single_page"] is True and co["express"] is True
      and co["withdrawal_consent"] is True
      and co["consent_prechecked"] is False
      and co["product_name"] == "Your IQ Score & Cognitive Report"
      and co["kicker"] == "Your IQ score is ready"
      and co["title"] == "Your {style} Report"
      and co["proof_line"] == "Scored from your 32 answers"
      and co["cta_label"] == "Reveal my IQ score — {price}"
      and co["price_suffix"] == "one-time · no subscription"
      and co["trust"] == ["Secure via Stripe", "Instant delivery",
                          "PDF to your email"]
      and co["commerce"]["badges"] == ["One-time", "No subscription, ever"]
      and co["commerce"]["sticky_label"] == "Reveal My IQ Score — {price}")
SECTIONS = cfg["report"]["sections"]
check("seven report sections, the first open and the rest locked",
      [(s["id"], s["title"], s["reveal"]["mode"]) for s in SECTIONS]
      == [("profile", "Your Cognitive Profile", "visible"),
          ("score", "Your IQ Score & Percentile", "locked"),
          ("stand", "Where You Stand — vs your age and education group",
           "locked"),
          ("strengths", "5 Strengths & 2 Habits Holding You Back", "locked"),
          ("answers", "Your 32 Answers, Reviewed", "locked"),
          ("certificate", "Your Shareable Score Card", "locked"),
          ("plan", "Your 7-Day Sharpen Plan", "locked")])
check("  each with a teaser and two preview lines",
      all(s["teaser_line"] and len(s["preview"]) == 2 and s["enabled"]
          for s in SECTIONS))
check("analysing: six seconds, six lines, the echo on",
      cfg["analyzing"]["duration_ms"] == 6000
      and cfg["analyzing"]["text"] == "Calculating your IQ score…"
      and len(cfg["analyzing"]["messages"]) == 6
      and cfg["analyzing_echo"] is True)
check("result copy, and the disclaimer closing the value banner",
      cfg["result_copy"]["kicker"] == "Your IQ score"
      and cfg["result_copy"]["score_lead"] == "Scored just now"
      and cfg["result_copy"]["locked_note"] == "Unlocks with full report"
      and cfg["result"]["value_banner"].endswith(
          "For entertainment and educational purposes only. Not a clinical "
          "or professional assessment."))

print("\n--- the words ---")
DISCLAIMER = ("For entertainment and educational purposes only. Not a "
              "clinical or professional assessment.")
strings = []


def gather(node):
    if isinstance(node, dict):
        for value in node.values():
            gather(value)
    elif isinstance(node, list):
        for value in node:
            gather(value)
    elif isinstance(node, str):
        strings.append(node)


gather(cfg)
copy = "\n".join(s.replace(DISCLAIMER, "") for s in strings).lower()
hits = [w for w in ("clinical", "diagnosis", "disorder", "psychic",
                    "prediction") if w in copy]
check("none of the banned words, the disclaimer's own sentence aside",
      not hits and "\n".join(strings).count("clinical") == 1, hits)
stray = [m.group(0) for m in re.finditer(r".{0,6}subscription", copy)
         if not m.group(0).startswith(("no ", "  no ")) and
         not m.group(0).rstrip("subscription").endswith("no ")]
check('"subscription" only ever as "no subscription"',
      not stray and copy.count("subscription")
      == copy.count("no subscription"), stray)

counts = re.findall(r"\b(\d+) (questions?|answers?)\b", "\n".join(strings),
                    re.I)
check("every count says the same: 38 questions, 32 answers",
      {(n, w.lower()) for n, w in counts if n in ("30", "32", "36", "38")}
      == {("38", "questions"), ("32", "answers")}, counts)

print("\n--- other funnels ---")
check("no other funnel changed: this phase adds a config and nothing else",
      not [n for n in os.listdir(os.path.join(REPO, "funnels"))
           if n.endswith(".json") and n != "iq.json"
           and "/galleries/iq/" in read("funnels/" + n)])

# --- the walk ---------------------------------------------------------------

from playwright.sync_api import sync_playwright            # noqa: E402

PORT = 8905
BASE = "http://127.0.0.1:%d" % PORT
CHROME = "/opt/pw-browsers/chromium-1194/chrome-linux/chrome"
events = []
missing = []


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=REPO, **kw)

    def log_message(self, *a):
        pass

    def _json(self, body, status=200):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/pixel-config":
            return self._json({"pixel_id": None})
        if path == "/api/activity/recent":
            return self._json({"items": [], "today": 0})
        if path in ("/iq", "/kitchen", "/brain"):
            self.path = "/static/funnel.html"
        elif not os.path.isfile(os.path.join(REPO, path.lstrip("/"))):
            missing.append(path)
        return super().do_GET()

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path.split("?")[0] == "/api/track":
            try:
                events.append(json.loads(raw))
            except ValueError:
                events.append({"event": "?"})
            return self._json({"ok": True})
        if self.path.split("?")[0] == "/api/payment-intent":
            return self._json({}, 502)
        return self._json({"ok": True})


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


STATE = """() => {
  const on = id => { const n = document.getElementById(id);
                     return !!(n && n.classList.contains('is-active')); };
  const cards = document.querySelector('#cards');
  if (on('screen-result')) return { screen: 'result' };
  if (on('screen-interstitial')) {
    const cta = document.querySelector('#mid-cta');
    return { screen: 'mid', line: document.querySelector('#mid-line')
               .textContent,
             cta: !!(cta && !cta.hidden && cta.offsetParent !== null) };
  }
  if (document.querySelector('.intro-cta')
      && document.querySelector('.intro-cta').offsetParent !== null) {
    return { screen: 'intro' };
  }
  if (!on('screen-swipe') || !cards || !cards.querySelector('.card')
      || cards.classList.contains('is-picking')
      || cards.classList.contains('is-leaving')) return { screen: 'wait' };
  const all = [...cards.querySelectorAll('.card')];
  const box = n => { const b = n.getBoundingClientRect();
                     return [Math.round(b.top), Math.round(b.bottom)]; };
  const art = document.querySelector('.step-art img');
  return {
    screen: 'step',
    question: document.querySelector('#swipe-caption').textContent,
    labels: all.map(c => c.getAttribute('aria-label')),
    boxes: all.map(box),
    art: art ? art.getAttribute('src') : null,
    artLoaded: art ? (art.complete && art.naturalWidth > 0) : null,
    shown: all.map(c => { const i = c.querySelector('img');
      if (!i || !i.naturalWidth) return 1;
      const b = i.getBoundingClientRect();
      if (getComputedStyle(i).objectFit !== 'cover') return 1;
      const k = Math.max(b.width / i.naturalWidth,
                         b.height / i.naturalHeight);
      return Math.round(100 * (b.width * b.height)
        / (i.naturalWidth * k * i.naturalHeight * k)) / 100; }),
    tones: all.map(c => (c.className.match(/tone-\\w+/) || [''])[0]),
    sizes: all.map(c => { const b = c.getBoundingClientRect();
      return [Math.round(b.width), Math.round(b.height)]; }),
    ground: getComputedStyle(all[0]).backgroundColor,
    capLines: (c => Math.round(c.getBoundingClientRect().height
      / parseFloat(getComputedStyle(c).lineHeight)))(
      document.querySelector('#swipe-caption')),
    sub: (n => { if (!n || n.hidden) return null;
      const b = n.getBoundingClientRect(), a = art
        ? art.getBoundingClientRect() : null;
      return { text: n.textContent, size: getComputedStyle(n).fontSize,
               oneLine: b.height < 22 && n.scrollWidth <= n.clientWidth,
               underArt: !!a && b.top >= a.bottom - 1,
               overCards: b.bottom <= cards.getBoundingClientRect().top + 1 };
    })(document.querySelector('.step-sub')),
    letters: all.map(c => (c.querySelector('.card-letter') || {})
      .textContent || ''),
    scrolls: cards.scrollHeight > cards.clientHeight + 1,
    vh: innerHeight, vw: innerWidth,
    sh: document.documentElement.scrollHeight,
    sw: document.documentElement.scrollWidth
  };
}"""


def answer(step):
    """The option to tap: the hit where there is one, the first otherwise."""
    for item in images(step):
        if any(t.endswith("_hit") for t in item["tags"]):
            return item
    return images(step)[0]


def walk(browser, width, height):
    print("\n--- the walk at %dx%d ---" % (width, height))
    del events[:]
    del missing[:]
    ctx = browser.new_context(viewport={"width": width, "height": height},
                              is_mobile=True, has_touch=True)
    ctx.route(lambda url: not url.startswith(BASE), lambda r: r.abort())
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(BASE + "/iq")
    page.wait_for_selector(".intro-cta", timeout=10000)
    page.wait_for_timeout(500)
    card = page.evaluate(
        "() => ({ head: document.querySelector('.intro-head').textContent,"
        " foot: document.querySelector('.intro-foot').textContent,"
        " img: !!document.querySelector('.intro img'),"
        " cta: document.querySelector('.intro-cta').textContent })")
    check("the intro: headline, picture, button, and the word to keep",
          card["head"] == intro["headline"] and card["img"]
          and card["cta"].strip() == intro["cta"]
          and "Cognitive" in card["foot"], card)
    page.locator(".intro-cta").click()

    index = 0
    seen_mid = []
    no_fit = []
    art_bad = []
    cropped = []
    small = []
    long_q = []
    idle = 0
    while idle < 400:
        s = page.evaluate(STATE)
        if s["screen"] == "result":
            break
        if s["screen"] == "mid":
            if not seen_mid or seen_mid[-1] != s["line"]:
                seen_mid.append(s["line"])
            if s["cta"]:
                page.locator("#mid-cta").click()
            page.wait_for_timeout(250)
            idle += 1
            continue
        if s["screen"] != "step" or index >= len(STEPS) \
                or s["question"] != STEPS[index]["question"] \
                or len(s["labels"]) != len(images(STEPS[index])):
            page.wait_for_timeout(150)
            idle += 1
            continue
        step = STEPS[index]
        page.wait_for_timeout(350)
        s = page.evaluate(STATE)
        if s["screen"] != "step":
            continue
        fits = (s["sh"] <= s["vh"] and s["sw"] <= s["vw"]
                and not s["scrolls"]
                and all(b[0] >= 0 and b[1] <= s["vh"] for b in s["boxes"]))
        if not fits:
            no_fit.append((step["id"], s["sh"], s["vh"], s["scrolls"],
                           s["boxes"][-1]))
        if min(s["shown"]) < 0.99:
            cropped.append((step["id"], min(s["shown"])))
        if step["format"] == "grid6" and (
                min(min(z) for z in s["sizes"]) < 96
                or any(abs(z[0] - z[1]) > 1 for z in s["sizes"])
                or s["ground"] != "rgb(250, 250, 247)"):
            small.append((step["id"], s["sizes"][0], s["ground"]))
        if step.get("art") and s["capLines"] > 2:
            long_q.append((step["id"], s["capLines"]))
        if step["id"] == "q11":
            check("  q11: the measure below can tell the art rules are there",
                  page.evaluate(SNAP)["same"] is False)
        if step["id"] == "q34":
            check("  q34: its rule is one 13px line between art and pieces",
                  s["sub"] == {"text": step["sub"], "size": "13px",
                               "oneLine": True, "underArt": True,
                               "overCards": True}, s["sub"])
        elif s["sub"] is not None:
            long_q.append((step["id"], "sub"))
        want_art = step["art"]["img"] if step.get("art") else None
        if s["art"] != want_art or (want_art and not s["artLoaded"]):
            art_bad.append((step["id"], s["art"]))
        if step["id"] == "q04":
            check("  q04: five toned rows, agree to disagree",
                  s["tones"] == ["tone-pos", "tone-pos", "tone-mid",
                                 "tone-neg", "tone-neg"], s["tones"])
        if step["id"] == "q01":
            check("  q01: five lettered rows, A to E",
                  s["letters"] == ["A", "B", "C", "D", "E"], s["letters"])
        item = answer(step)
        label = "Choose " + item["label"]
        page.locator('#cards .card[aria-label="%s"]' % label).first.click()
        index += 1
        idle = 0
        page.wait_for_timeout(200)

    check("all thirty-eight steps were answered, in order", index == 38,
          index)
    check("no step needs scrolling to reach its last option", not no_fit,
          no_fit[:4])
    check("every answer piece is shown whole: a cropped piece is another piece",
          not cropped, "%d steps, e.g. %s" % (len(cropped), cropped[:3]))
    check("every piece is a square of 96px or more, on the pale ground",
          not small, small[:3])
    check("a question over art is two lines at most; no stray sub line",
          not long_q, long_q[:3])
    check("every step with art drew it, loaded; every other step drew none",
          not art_bad, art_bad[:4])
    wanted = [e["line"] for e in INTER]
    wanted[4] = after[22]["personal"]["lines"]["pat_hit"]["line"]
    check("the eight screens between, in order, the fifth in its own words",
          seen_mid == wanted, seen_mid)
    page.wait_for_function(
        "() => { const a = document.querySelector('#analyzing');"
        " const r = document.querySelector('#screen-result');"
        " return r && r.classList.contains('is-active') && a && a.hidden; }",
        timeout=30000)
    page.wait_for_timeout(1200)
    result = page.evaluate(
        "() => ({ name: (document.querySelector('#result-name') || {})"
        ".textContent || '', text: document.querySelector('#screen-result')"
        ".innerText, pay: !!document.querySelector('#iq-pay #pay-button'),"
        " module: !!document.querySelector('.result-module.iq-page'),"
        " sw: document.documentElement.scrollWidth, vw: innerWidth })")
    check("the result page is drawn by its module: a type, an offer",
          result["pay"] and len(result["text"]) > 200
          and result["module"]
          and result["sw"] <= result["vw"]
          and any(s["name"] in result["text"] for s in STYLES),
          result["text"][:160])
    check("  a run of all hits lands on the type with the most of them",
          "The Pattern Seer" in result["text"], result["text"][:200])
    check("  no file the page asked for was missing",
          not missing, sorted(set(missing)))
    names = [e.get("event") for e in events]
    swipes = [e for e in events if e.get("event") == "swipe"]
    check("funnel_start, one swipe a step, eight interstitials, result_view",
          names[0] == "funnel_start"
          and [e.get("step") for e in swipes] == list(range(1, 39))
          and names.count("interstitial") == 8
          and names.count("result_view") == 1,
          [names.count(n) for n in ("funnel_start", "swipe", "interstitial",
                                    "result_view")])
    check("  each swipe names the option that was tapped",
          [e["extra"]["chosen"] for e in swipes]
          == [answer(s)["id"] for s in STEPS])
    check("no script error", not errors, errors)
    ctx.close()


SNAP = """() => {
  const stage = document.querySelector('.stage');
  const cards = document.querySelector('#cards');
  const box = n => { const b = n.getBoundingClientRect();
    return [b.left, b.top, b.width, b.height].map(Math.round); };
  const css = n => { const c = getComputedStyle(n);
    return [c.objectFit, c.fontSize, c.order, c.backgroundColor,
            c.display].join(' '); };
  const cap = document.querySelector('#swipe-caption');
  const snap = () => JSON.stringify({
    stage: [...stage.children].map(n => n.tagName + '#' + n.id + '.'
      + n.className + (n.hidden ? '[hidden]' : '') + ' ' + css(n)),
    column: [...document.querySelector('#screen-swipe')
      .querySelectorAll('*')].filter(n => !cards.contains(n))
      .map(n => box(n).join(',')),
    cards: cards.className + ' ' + box(cards).join(','),
    boxes: [...cards.querySelectorAll('.card')].map(
      n => box(n).join(',') + ' ' + css(n)),
    pictures: [...cards.querySelectorAll('.card img')].map(
      n => box(n).join(',') + ' ' + css(n)),
    caption: box(cap).join(',') + ' ' + css(cap)
  });
  // The same step, twice: as the stylesheet draws it, and with every rule
  // that names .step-art taken out of the sheet and then put back.
  const held = [];
  const strip = list => { for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    if (r.cssRules && r.cssRules.length && !r.selectorText) {
      strip(r.cssRules);
    } else if (r.selectorText && r.selectorText.includes('.step-art')) {
      held.push([r.parentRule || r.parentStyleSheet, i, r.cssText]);
      (r.parentRule || r.parentStyleSheet).deleteRule(i);
    } } };
  const withRules = snap();
  const sheet = [...document.styleSheets].find(
    x => x.href && x.href.includes('/static/css/mazzin.css'));
  strip(sheet.cssRules);
  const without = snap();
  held.reverse().forEach(h => h[0].insertRule(h[2], h[1]));
  return { same: withRules === without && snap() === withRules,
           removed: held.length, cells: cards.querySelectorAll('.card').length,
           art: document.querySelectorAll('.step-art').length,
           format: cards.className };
}"""


def plain_walk(browser, slug, width, height, out):
    """Walk a funnel tapping the first option of every step, one tick at a
    time so several walks can share the clock. Each step is measured twice,
    with and without the art rules; `out` collects what SNAP returns."""
    ctx = browser.new_context(viewport={"width": width, "height": height},
                              is_mobile=True, has_touch=True)
    ctx.route(lambda url: not url.startswith(BASE), lambda r: r.abort())
    page = ctx.new_page()
    page.goto(BASE + "/" + slug)
    page.wait_for_selector("#cards .card, .intro-cta", timeout=10000)
    last = None
    seen_at = None
    ticks = 0
    idle = 0
    while idle < 500:
        yield
        ticks += 1
        idle += 1
        s = page.evaluate(STATE)
        if s["screen"] == "result":
            out["done"] = True
            break
        if s["screen"] == "intro":
            page.locator(".intro-cta").click()
            continue
        if s["screen"] == "mid":
            if s["cta"]:
                page.locator("#mid-cta").click()
            continue
        key = (s.get("question"), tuple(s.get("labels") or ()))
        if s["screen"] != "step" or key == last:
            seen_at = None
            continue
        if seen_at != key:
            # First sight of the step: give its entrance one more round.
            seen_at = key
            settle = ticks + 3
            continue
        if ticks < settle:
            continue
        out["steps"].append(page.evaluate(SNAP))
        last = key
        idle = 0
        page.locator("#cards .card").first.click()
    ctx.close()


def regression(browser):
    print("\n--- the art rules reach no other funnel: /kitchen and /brain ---")
    sheet = re.sub(r"/\*.*?\*/", "", read("static/css/mazzin.css"),
                   flags=re.S)
    rules = [sel for sel in re.findall(r"([^{}]+)\{[^{}]*\}", sheet)
             if ".step-art" in sel]
    loose = [sel.strip() for sel in rules if not all(
        ":has(> .step-art)" in part or part.strip().startswith(".step-art")
        or ".step-art img" in part for part in sel.split(","))]
    check("every rule for art needs a .step-art in the step to match",
          len(rules) >= 12 and not loose, loose or len(rules))
    runs = [(slug, steps, width, height, {"steps": [], "done": False})
            for slug, steps in (("kitchen", 13), ("brain", 18))
            for width, height in ((390, 844), (360, 780))]
    walks = [plain_walk(browser, slug, width, height, out)
             for slug, _, width, height, out in runs]
    while walks:
        for w in list(walks):
            try:
                next(w)
            except StopIteration:
                walks.remove(w)
        time.sleep(0.1)
    for slug, steps, width, height, out in runs:
        got = out["steps"]
        check("/%s at %dx%d: %d steps to the result, none of them with art"
              % (slug, width, height, steps),
              out["done"] and len(got) == steps
              and not any(s["art"] for s in got), [len(got), out["done"]])
        check("  each step measures the same with the art rules taken out",
              got and all(s["same"] and s["removed"] == len(rules)
                          for s in got),
              [(i + 1, s["format"], s["removed"]) for i, s in enumerate(got)
               if not s["same"] or s["removed"] != len(rules)][:4])


def main():
    server = Server(("127.0.0.1", PORT), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME)
        walk(browser, 390, 844)
        walk(browser, 360, 780)
        regression(browser)
        browser.close()
    server.shutdown()

    print("\n%d checks, %d failed" % (checks[0], len(fails)))
    for line in fails:
        print("  FAIL " + line[:420])
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
