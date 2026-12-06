#!/usr/bin/env python3
"""The /iq result page: static/js/result_iq.js and static/css/result_iq.css.

Two real walks through /iq in a browser, one at 390x844 and one at 360x780,
each with a scripted run of known picks, then the page the walk lands on:

  * window.__iq.iq is the config's formula over the picks the walk made —
    round(base + per_hit × hits) clamped to min..max — and the percentile is
    Φ((iq − mean) / sd); each domain bar's width is that domain's hits over
    its scored steps, and the strongest and weakest domains carry their tags.
  * The ticker draws a line in one of its three shapes from a stubbed
    /api/activity/recent and rotates; an empty feed with today=0 draws no
    ticker at all; the page posts its own score to /api/activity once.
  * The launch offer's clock is there while a sale runs and absent when the
    config's sale is off — and so is the promo badge.
  * The consent box and the pay button are engine.js's own elements (the
    same ids, one of each in the document), moved into the pay box, and the
    box still gates the button.
  * paywall_view fires once, when the pay box is reached, and not before.
  * The comparison, the button and the head of the profile are above the
    fold; the pay box is less than two screens down; nothing scrolls
    sideways.
  * After the money the number is drawn, unblurred, from the report's
    `visuals.iq` — or, without one, from this tab's own record of its run —
    and the ticker and the pay box are gone.

And a harness page that loads the module on its own, for the ticker's other
shapes: a flag with no known name, a purchase, "N people took the test today".

No database, no network, no key: every API is a stub on a local server.
"""
import http.server
import json
import math
import os
import re
import socketserver
import sys
import threading
import time
import urllib.parse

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


CFG = config.load_funnel("iq")
RULE = CFG["iq_score"]
STEPS = CFG["swipe"]["steps"]
DOMAINS = ["mem", "log", "pat", "num", "vrb"]


def images(step):
    return step["pairs"][0]["images"]


def domain_of(step):
    for item in images(step):
        for tag in item["tags"]:
            if tag.endswith("_hit"):
                return tag[:-4]
    return ""


SCORED = dict((d, len([s for s in STEPS if domain_of(s) == d]))
              for d in DOMAINS)

# The run: every logic step right, every numeric one wrong, the first half
# third of the pattern steps right, memory right but for the last callback, and
# verbal one of two. Five different shares, so every bar is its own width.
PLAN = {}
pat_seen = 0
for s in STEPS:
    dom = domain_of(s)
    if dom == "log":
        PLAN[s["id"]] = True
    elif dom == "num":
        PLAN[s["id"]] = False
    elif dom == "pat":
        PLAN[s["id"]] = pat_seen < SCORED["pat"] // 3
        pat_seen += 1
    elif dom == "mem":
        PLAN[s["id"]] = s["id"] != "q36"
    elif dom == "vrb":
        PLAN[s["id"]] = s["id"] == "q01"


def answer(step):
    want = PLAN.get(step["id"])
    for item in images(step):
        hit = any(t.endswith("_hit") for t in item["tags"])
        if want is True and hit:
            return item
        if want is False and not hit:
            return item
    return images(step)[0]


HITS = dict((d, len([s for s in STEPS if domain_of(s) == d
                     and PLAN[s["id"]]])) for d in DOMAINS)
TOTAL = sum(HITS.values())


def phi(z):
    return 0.5 * (1 + math.erf(z / math.sqrt(2)))


def iq_of(hits):
    raw = RULE["base"] + RULE["per_hit"] * hits
    # JavaScript's Math.round: halves go up.
    return max(RULE["min"], min(RULE["max"], int(math.floor(raw + 0.5))))


IQ = iq_of(TOTAL)
PCT = phi((IQ - RULE["mean"]) / RULE["sd"])
BETTER = max(1, min(99, int(math.floor(PCT * 100 + 0.5))))

print("\n--- the run the walks make ---")
check("five domains, every one scored; the plan gives each its own share",
      all(SCORED[d] for d in DOMAINS)
      and len({HITS[d] / SCORED[d] for d in DOMAINS}) == 5,
      [HITS, SCORED])
check("  %d hits → IQ %d, better than %d%%" % (TOTAL, IQ, BETTER),
      RULE["min"] < IQ < RULE["max"], IQ)

print("\n--- the files ---")
JS = read("static/js/result_iq.js")
CSS = read("static/css/result_iq.css")
check("the config names the module and its stylesheet, both on disk",
      CFG["result_module"] == "/static/js/result_iq.js"
      and CFG["result_css"] == "/static/css/result_iq.css")
check("the module exports render and delivered, as brain's does",
      "window.MazzinResult = { render: render, delivered: delivered };" in JS)
check("Φ is Abramowitz & Stegun 26.2.17, inline",
      "0.2316419" in JS and "1.330274429" in JS)
check("it builds no pay button and no consent box of its own",
      "pay-button" not in JS and "withdrawal" not in JS.replace(
          "withdrawal_consent", "").replace("withdrawal-right", ""))
rules = re.findall(r"([^{}]+)\{[^{}]*\}",
                   re.sub(r"/\*.*?\*/", "", CSS, flags=re.S))
loose = [sel.strip() for sel in rules
         if not sel.strip().startswith("@") and not re.fullmatch(
             r"\s*(\d+%|from|to)(,\s*\d+%)*\s*", sel)
         and not all(p.strip().startswith("body.theme-brain")
                     for p in sel.split(","))]
check("every rule in the sheet is under body.theme-brain and the page",
      not loose and all(".iq-" in s or ":has(.iq-page)" in s
                        for s in rules if s.strip().startswith("body")),
      loose[:3])
check("prefers-reduced-motion takes the confetti and the shimmer away",
      "@media (prefers-reduced-motion: reduce)" in CSS
      and ".iq-confetti { display: none; }" in CSS)
FAQ = CFG["result"]["faq"]
check("four questions in the config, the last answered as it must be",
      len(FAQ) == 4 and FAQ[3]["a"]
      == "No. For entertainment and educational purposes only."
      and all(f["q"] and f["a"] for f in FAQ))
check("the config and its static copy are the same bytes",
      read("funnels/iq.json") == read("static/funnels/iq.json"))

# --- the stub server ---------------------------------------------------------

from playwright.sync_api import sync_playwright            # noqa: E402

PORT = 8911
BASE = "http://127.0.0.1:%d" % PORT
CHROME = "/opt/pw-browsers/chromium-1194/chrome-linux/chrome"

state = {"feed": {"items": [], "today": 0}, "report": None}
events = []
beacons = []
feed_hits = []


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=REPO, **kw)

    def log_message(self, *a):
        pass

    def _json(self, body, status=200, headers=None):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if url.path == "/api/pixel-config":
            return self._json({"pixel_id": None})
        if url.path == "/api/activity/recent":
            feed_hits.append(url.query)
            return self._json(state["feed"],
                              headers={"Cache-Control": "public, max-age=15"})
        if url.path == "/api/report":
            if state["report"] is None:
                return self._json({}, 404)
            return self._json(state["report"])
        if url.path in ("/iq", "/harness"):
            self.path = ("/static/funnel.html" if url.path == "/iq"
                         else "/tests/__iq_harness__")
            if url.path == "/harness":
                raw = HARNESS.encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return None
        return super().do_GET()

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length") or 0))
        path = self.path.split("?")[0]
        if path == "/api/track":
            try:
                events.append(json.loads(raw))
            except ValueError:
                events.append({"event": "?"})
            return self._json({"ok": True})
        if path == "/api/activity":
            beacons.append(raw.decode("utf-8", "replace"))
            self.send_response(204)
            self.end_headers()
            return None
        if path == "/api/payment-intent":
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
    return { screen: 'mid',
             cta: !!(cta && !cta.hidden && cta.offsetParent !== null) };
  }
  const intro = document.querySelector('.intro-cta');
  if (intro && intro.offsetParent !== null) return { screen: 'intro' };
  if (!on('screen-swipe') || !cards || !cards.querySelector('.card')
      || cards.classList.contains('is-picking')
      || cards.classList.contains('is-leaving')) return { screen: 'wait' };
  return { screen: 'step',
           question: document.querySelector('#swipe-caption').textContent,
           labels: [...cards.querySelectorAll('.card')]
             .map(c => c.getAttribute('aria-label')) };
}"""

PAGE = """() => {
  const root = document.querySelector('.iq-page');
  const box = n => { if (!n) return null; const b = n.getBoundingClientRect();
    return { top: Math.round(b.top + scrollY), bottom: Math.round(b.bottom
      + scrollY), left: Math.round(b.left), right: Math.round(b.right),
      width: b.width, height: Math.round(b.height) }; };
  const q = s => document.querySelector(s);
  const pay = q('#iq-pay');
  return {
    root: !!root, delivered: !!(root && root.classList.contains('is-delivered')),
    iq: window.__iq || null,
    ticker: q('.iq-ticker') ? q('.iq-ticker .iq-tick:last-child').textContent
      : null,
    tickerBox: box(q('.iq-ticker')),
    tickerPos: q('.iq-ticker') ? getComputedStyle(q('.iq-ticker')).position
      : null,
    countdown: q('.iq-countdown') ? q('.iq-countdown').textContent : null,
    promo: q('.iq-promo') ? q('.iq-promo').textContent : null,
    hero: box(q('.iq-hero')),
    cards: [...document.querySelectorAll('.iq-cmp')].map(c =>
      c.querySelector('.iq-cmp-label').textContent + ' '
      + c.querySelector('.iq-cmp-value').textContent),
    clockOneLine: q('.iq-countdown') ? (q('.iq-countdown').scrollWidth
      <= q('.iq-countdown').clientWidth
      && q('.iq-countdown').getBoundingClientRect().height <= 50) : null,
    consentText: q('#withdrawal-text') ? q('#withdrawal-text').textContent
      : null,
    hidden: q('.iq-you-hidden') ? q('.iq-you-hidden').textContent : null,
    youNumber: q('.iq-you-number') ? q('.iq-you-number').textContent : null,
    cta: box(q('.iq-ready .iq-cta')),
    profileHead: box(q('.iq-profile .iq-h2')),
    bars: [...document.querySelectorAll('.iq-bar')].map(r => ({
      dom: r.getAttribute('data-domain'),
      name: r.querySelector('.iq-bar-name').textContent,
      count: r.querySelector('.iq-bar-count').textContent,
      tag: (r.querySelector('.iq-tag') || {}).textContent || '',
      fill: r.querySelector('.iq-bar-fill').getBoundingClientRect().width,
      track: r.querySelector('.iq-bar-track').getBoundingClientRect().width
    })),
    type: q('.iq-type-name') ? q('.iq-type-name').textContent : null,
    scoreN: q('.iq-score-n') ? { text: q('.iq-score-n').textContent,
      blurred: q('.iq-score-n').classList.contains('is-blurred'),
      filter: getComputedStyle(q('.iq-score-n')).filter,
      aria: q('.iq-score-n').getAttribute('aria-hidden') } : null,
    better: q('.iq-score-better') ? { text: q('.iq-score-better').textContent,
      blurred: q('.iq-score-better').classList.contains('is-blurred'),
      aria: q('.iq-score-better').getAttribute('aria-hidden') } : null,
    you: q('.iq-plot-you') ? parseFloat(q('.iq-plot-you').style.left) : null,
    lock: q('.iq-score .iq-lock') ? q('.iq-score .iq-lock').textContent : null,
    checks: [...document.querySelectorAll('.iq-check')].map(n => n.textContent),
    summary: [...document.querySelectorAll('.iq-summary-row')].map(
      n => n.innerText.replace(/\\s+/g, ' ').trim()),
    pay: box(pay),
    total: pay ? pay.querySelector('.iq-total').innerText
      .replace(/\\s+/g, ' ').trim() : null,
    payButtons: document.querySelectorAll('#pay-button').length,
    consents: document.querySelectorAll('#withdrawal').length,
    buttonIn: !!(pay && pay.querySelector('#pay-button')),
    consentIn: !!(pay && pay.querySelector('#withdrawal')),
    payDisabled: q('#pay-button') ? q('#pay-button').disabled : null,
    chapters: [...document.querySelectorAll('.iq-locked .iq-chapter')].map(
      n => n.querySelector('.iq-chapter-title').textContent),
    faq: [...document.querySelectorAll('.iq-faq-item')].map(
      n => [n.querySelector('summary').textContent,
            n.querySelector('.iq-faq-a').textContent]),
    again: !!q('.iq-cta.is-again'),
    foot: q('.iq-foot') ? q('.iq-foot').textContent : null,
    open: [...document.querySelectorAll('.iq-chapters.is-open .iq-chapter')]
      .map(n => n.querySelector('.iq-chapter-title').textContent),
    vh: innerHeight, vw: innerWidth,
    sw: document.documentElement.scrollWidth
  };
}"""


def config_route(sale):
    """The config as served, with the sale either ending in three days or
    switched off — so the suite does not depend on today's date."""
    def handle(route):
        cfg = json.loads(read("funnels/iq.json"))
        if sale:
            cfg["sale"]["ends"] = time.strftime(
                "%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3 * 86400
                                                  + 600))
        else:
            cfg["sale"]["active"] = False
        route.fulfill(status=200, content_type="application/json",
                      body=json.dumps(cfg))
    return handle


def new_page(browser, width, height, sale=True):
    ctx = browser.new_context(viewport={"width": width, "height": height},
                              is_mobile=True, has_touch=True)
    ctx.route(lambda url: not url.startswith(BASE), lambda r: r.abort())
    ctx.route("**/static/funnels/iq.json", config_route(sale))
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    return ctx, page, errors


def walk(page):
    page.goto(BASE + "/iq")
    page.wait_for_selector(".intro-cta", timeout=10000)
    page.wait_for_timeout(300)
    page.locator(".intro-cta").click()
    index = 0
    idle = 0
    while idle < 500 and index <= len(STEPS):
        s = page.evaluate(STATE)
        if s["screen"] == "result":
            break
        if s["screen"] == "mid":
            if s["cta"]:
                page.locator("#mid-cta").click()
            page.wait_for_timeout(200)
            idle += 1
            continue
        if (s["screen"] != "step" or index >= len(STEPS)
                or s["question"] != STEPS[index]["question"]
                or len(s["labels"]) != len(images(STEPS[index]))):
            page.wait_for_timeout(120)
            idle += 1
            continue
        page.wait_for_timeout(150)
        item = answer(STEPS[index])
        page.locator('#cards .card[aria-label="Choose %s"]'
                     % item["label"]).first.click()
        index += 1
        idle = 0
    page.wait_for_selector(".iq-page .iq-pay", timeout=30000)
    page.wait_for_timeout(1500)
    return index


def names(kind):
    return [e.get("event") for e in events if e.get("event") == kind]


def result_walk(browser, width, height, sale, feed):
    print("\n--- the walk at %dx%d, sale %s, feed %s ---" % (
        width, height, "on" if sale else "off",
        "with items" if feed["items"] else "empty"))
    del events[:]
    del beacons[:]
    del feed_hits[:]
    state["feed"] = feed
    ctx, page, errors = new_page(browser, width, height, sale)
    steps = walk(page)
    check("thirty-eight steps to the result page", steps == 38, steps)
    page.evaluate("window.scrollTo(0, 0)")
    page.wait_for_timeout(300)
    p = page.evaluate(PAGE)
    check("the module drew the page, not the engine's fallback",
          p["root"] and not p["delivered"])

    # The score.
    got = p["iq"] or {}
    check("window.__iq.iq is the formula: %d" % IQ, got.get("iq") == IQ,
          got.get("iq"))
    check("  hits %d, percentile Φ((iq−mean)/sd) = %.4f" % (TOTAL, PCT),
          got.get("hits") == TOTAL
          and abs(got.get("pct", 0) - PCT) < 1e-6
          and got.get("better") == BETTER, [got.get("hits"), got.get("pct")])
    check("  each domain's share is hits over its scored steps",
          all(abs(got["domains"][d]["pct"] - HITS[d] / SCORED[d]) < 1e-9
              and got["domains"][d]["scored"] == SCORED[d]
              for d in DOMAINS), got.get("domains"))

    # The bars.
    bars = p["bars"]
    check("five bars, in order, named by the config",
          [b["dom"] for b in bars] == DOMAINS
          and [b["name"] for b in bars]
          == [RULE["domains"][d] for d in DOMAINS], bars)
    check("  each bar's width is its domain's share of the track",
          all(abs(b["fill"] - b["track"] * HITS[b["dom"]] / SCORED[b["dom"]])
              <= 1 for b in bars),
          [(b["dom"], round(b["fill"]), round(b["track"])) for b in bars])
    check("  and says its count",
          [b["count"] for b in bars]
          == ["%d/%d" % (HITS[d], SCORED[d]) for d in DOMAINS])
    best = max(DOMAINS, key=lambda d: (HITS[d] / SCORED[d],
                                       -DOMAINS.index(d)))
    worst = min(DOMAINS, key=lambda d: (HITS[d] / SCORED[d],
                                        DOMAINS.index(d)))
    check("  'Your strength' on %s, 'Room to grow' on %s, nothing else"
          % (best, worst),
          dict((b["dom"], b["tag"]) for b in bars if b["tag"])
          == {best: "Your strength", worst: "Room to grow"}, bars)
    check("the thinking type card is the run's winner",
          p["type"] in [s["name"] for s in CFG["styles"]], p["type"])

    # The hero and the locked card.
    check("the comparison: Average 100, YOU ???, Top 2% 130+",
          p["cards"] == ["Average 100", "YOU ???", "Top 2% 130+"]
          and p["hidden"] == "???", p["cards"])
    check("the score card holds the number and the percentile, blurred",
          p["scoreN"] and p["scoreN"]["text"] == str(IQ)
          and p["scoreN"]["blurred"] and "blur" in p["scoreN"]["filter"]
          and p["scoreN"]["aria"] == "true"
          and p["better"]["text"] == "Better than %d%% of people" % BETTER
          and p["better"]["blurred"] and p["better"]["aria"] == "true",
          [p["scoreN"], p["better"]])
    span = 7 * RULE["sd"]
    want_x = 100 * (IQ - (RULE["mean"] - 3.5 * RULE["sd"])) / span
    check("  the 'You' marker sits at the real IQ on the curve",
          p["you"] is not None and abs(p["you"] - want_x) < 0.01,
          [p["you"], want_x])
    check("  with the lock badge", p["lock"] == "Unlocks with full report",
          p["lock"])

    # The offer.
    check("three ticks, from the config's commerce block",
          p["checks"] == CFG["checkout"]["commerce"]["checklist"], p["checks"])
    titles = [s["title"] for s in CFG["report"]["sections"]]
    if sale:
        check("YOUR SUMMARY: the first row priced, the rest included",
              p["summary"][0] == titles[0] + " €9.99 €4.99"
              and p["summary"][1:] == [t + " Included" for t in titles[1:]],
              p["summary"][:2])
        check("Total due: €9.99 struck, €4.99", p["total"]
              == "Total due: €9.99 €4.99", p["total"])
    else:
        check("YOUR SUMMARY: the first row at the regular price",
              p["summary"][0] == titles[0] + " €9.99", p["summary"][:1])
        check("Total due: €9.99, nothing struck",
              p["total"] == "Total due: €9.99", p["total"])
    check("the consent box and the pay button are engine.js's own, moved in",
          p["payButtons"] == 1 and p["consents"] == 1 and p["buttonIn"]
          and p["consentIn"], [p["payButtons"], p["consents"]])
    check("  and the box still gates the button",
          p["payDisabled"] is True, p["payDisabled"])
    check("the locked chapters, the four questions, the button, the footer",
          p["chapters"] == titles[1:] and len(p["faq"]) == 4
          and p["faq"][2][1] == FAQ[2]["a"].format(**RULE)
          and p["again"]
          and p["foot"] == CFG["result"]["value_banner"],
          [p["chapters"], p["faq"][2:3]])

    # The ticker and the beacon.
    if feed["items"]:
        check("the ticker: sticky, 36px, the first line in its own shape",
              p["tickerPos"] == "sticky" and p["tickerBox"]["height"] == 36
              and p["ticker"] == "🇷🇴 Someone in Romania just scored IQ 122 "
              "· 38s ago", [p["tickerPos"], p["ticker"]])
        page.wait_for_timeout(3900)
        second = page.evaluate(
            "document.querySelector('.iq-ticker .iq-tick:last-child')"
            ".textContent")
        check("  3.5 s later, the next: a purchase with its country",
              second == "🇩🇪 Someone in Germany just unlocked their full "
              "report", second)
        page.wait_for_timeout(3600)
        third = page.evaluate(
            "document.querySelector('.iq-ticker .iq-tick:last-child')"
            ".textContent")
        check("  then a result with no country",
              re.fullmatch(r"Someone just scored IQ 104 · 2m ago", third),
              third)
    else:
        check("an empty feed with today=0 draws nothing at all",
              p["ticker"] is None
              and page.evaluate("document.querySelectorAll('.iq-ticker')"
                                ".length") == 0)
    check("the feed is fetched once, for this funnel",
          feed_hits == ["f=iq"], feed_hits)
    sent = [json.loads(b) for b in beacons]
    check("the page posts its own score once",
          len(sent) == 1 and sent[0]["funnel"] == "iq"
          and sent[0]["score"] == IQ
          and re.fullmatch(r"[0-9a-f-]{36}", sent[0]["session_id"]), sent)
    check("  under the session id the events carry",
          sent and sent[0]["session_id"] == events[0].get("session_id"))

    # The clock.
    if sale:
        check("the launch offer's clock, whole: price, regular, d h m",
              p["countdown"] and re.fullmatch(
                  r"Launch offer: €4\.99 instead of €9\.99 · ends in "
                  r"3d 0h ([0-9]|10)m", p["countdown"])
              and p["clockOneLine"], [p["countdown"], p["clockOneLine"]])
        check("  and the promo badge says what it saves",
              p["promo"] == "Launch offer applied · you save 50%", p["promo"])
    else:
        check("no sale: no clock and no promo badge",
              p["countdown"] is None and p["promo"] is None
              and page.evaluate("document.querySelectorAll('.iq-countdown')"
                                ".length") == 0, [p["countdown"], p["promo"]])

    # The fold.
    fold = p["vh"]
    check("above the fold: the comparison, the button, the profile's head",
          p["hero"]["bottom"] <= fold and p["cta"]["bottom"] <= fold
          and p["profileHead"]["top"] < fold,
          [p["hero"]["bottom"], p["cta"]["bottom"], p["profileHead"]["top"],
           fold])
    check("the pay box starts inside two screen heights",
          p["pay"]["top"] <= 2 * fold, [p["pay"]["top"], 2 * fold])
    check("nothing scrolls sideways", p["sw"] <= p["vw"], [p["sw"], p["vw"]])

    # paywall_view, once, at the box.
    check("no paywall_view before the pay box is reached",
          names("paywall_view") == [], names("paywall_view"))
    page.locator("#iq-pay").scroll_into_view_if_needed()
    page.wait_for_timeout(900)
    check("  one when it is", len(names("paywall_view")) == 1,
          names("paywall_view"))
    page.evaluate("window.scrollTo(0, 0)")
    page.wait_for_timeout(400)
    page.locator(".iq-ready .iq-cta").click()
    page.wait_for_timeout(1200)
    in_view = page.evaluate(
        "(() => { const b = document.querySelector('#iq-pay')"
        ".getBoundingClientRect(); return b.top < innerHeight && "
        "b.bottom > 0; })()")
    check("  the button scrolls down to it and says so once (mid_cta)",
          in_view and len(names("mid_cta")) == 1, [in_view, names("mid_cta")])
    check("  and paywall_view is still one",
          len(names("paywall_view")) == 1, names("paywall_view"))
    check("  and it says what is being agreed to",
          p["consentText"] == CFG["checkout"]["eu_withdrawal_text"],
          p["consentText"])
    page.locator("#withdrawal-check").check()
    check("  ticked, the button opens",
          page.evaluate("document.querySelector('#pay-button').disabled")
          is False)
    page.locator("#withdrawal-check").uncheck()
    check("no script error", not errors, errors)
    ctx.close()
    return page


def delivered(browser, width, height):
    print("\n--- after the money at %dx%d ---" % (width, height))
    sections = [{"id": s["id"], "title": s["title"],
                 "data": {"narrative": ["Chapter " + s["id"] + "."]}}
                for s in CFG["report"]["sections"]]
    counts = {"mem": 2, "log": 4, "pat": 6, "num": 1, "vrb": 1}
    hits = sum(counts.values())
    state["report"] = {
        "status": "ready", "complete": True,
        "report": {"style_id": "pattern_mind", "style_name":
                   "The Pattern Seer", "sections": sections,
                   "visuals": {"iq": {"hits": hits, "counts": counts}}}}
    state["feed"] = {"items": [{"k": "result", "c": "RO", "s": 122,
                                "ago": 38}], "today": 3}
    del feed_hits[:]
    ctx, page, errors = new_page(browser, width, height)
    page.goto(BASE + "/iq?cs=cs_test_iqdelivered")
    page.wait_for_selector(".iq-page.is-delivered", timeout=20000)
    page.wait_for_timeout(800)
    p = page.evaluate(PAGE)
    want = iq_of(hits)
    check("the number, from the report's visuals.iq: %d" % want,
          p["youNumber"] == str(want) and (p["iq"] or {}).get("iq") == want,
          [p["youNumber"], (p["iq"] or {}).get("iq")])
    check("  and the percentile, unblurred",
          p["scoreN"]["text"] == str(want) and not p["scoreN"]["blurred"]
          and p["scoreN"]["filter"] == "none" and p["scoreN"]["aria"] is None
          and not p["better"]["blurred"]
          and p["better"]["text"] == "Better than %d%% of people" % max(
              1, min(99, int(math.floor(phi((want - RULE["mean"])
                                            / RULE["sd"]) * 100 + 0.5)))),
          [p["scoreN"], p["better"]])
    check("no ticker, no clock, no pay box, no ??? on the delivered page",
          p["ticker"] is None and p["countdown"] is None and p["pay"] is None
          and p["hidden"] is None and not feed_hits,
          [p["ticker"], p["pay"], feed_hits])
    check("every chapter open, in report order",
          p["open"] == [s["title"] for s in CFG["report"]["sections"]],
          p["open"])
    check("no script error", not errors, errors)
    ctx.close()


def delivered_from_tab(browser):
    """No visuals.iq on the report: the number comes from this tab's own run.
    One context, so the walk's sessionStorage is the same tab's."""
    print("\n--- after the money, from this tab's own run ---")
    state["feed"] = {"items": [], "today": 0}
    sections = [{"id": s["id"], "title": s["title"],
                 "data": {"narrative": ["Chapter."]}}
                for s in CFG["report"]["sections"]]
    state["report"] = {"status": "ready", "complete": True,
                       "report": {"style_id": "logic_mind",
                                  "sections": sections, "visuals": {}}}
    ctx, page, errors = new_page(browser, 390, 844)
    walk(page)
    page.goto(BASE + "/iq?cs=cs_test_iqsametab")
    page.wait_for_selector(".iq-page.is-delivered", timeout=20000)
    page.wait_for_timeout(600)
    p = page.evaluate(PAGE)
    check("the walk's own IQ, %d, drawn after the money" % IQ,
          p["youNumber"] == str(IQ), p["youNumber"])
    ctx2, page2, _ = new_page(browser, 390, 844)
    page2.goto(BASE + "/iq?cs=cs_test_iqnewtab")
    page2.wait_for_selector(".iq-page.is-delivered", timeout=20000)
    page2.wait_for_timeout(600)
    q = page2.evaluate(PAGE)
    check("a fresh tab with no record and no visuals: no number invented",
          q["youNumber"] is None and q["iq"] is None and q["type"],
          [q["youNumber"], q["iq"]])
    check("no script error", not errors, errors)
    ctx.close()
    ctx2.close()


# The module on its own, fed a context by hand, for the ticker's other shapes.
HARNESS = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/static/css/result_iq.css"></head>
<body class="theme-brain"><div id="root" class="result-module"></div>
<script src="/static/js/result_iq.js"></script></body></html>"""

MAKE = """async (cfg) => {
  const n = id => { const d = document.createElement('div'); d.id = id;
                    return d; };
  const ctx = {
    cfg: cfg, style: { id: 'logic_mind', name: 'The Analyst', blurb: 'b' },
    picks: {}, sections: [], sale: null, price: '€9.99',
    priceRegular: '€9.99', commerce: cfg.checkout.commerce,
    withPrice: t => String(t).replace('{price}', '€9.99'),
    nodes: { consent: n('withdrawal'), payButton: n('pay-button') },
    track: () => {}, watchOffer: () => {}, fillHook: t => t
  };
  window.MazzinResult.render(document.getElementById('root'), ctx);
  await new Promise(r => setTimeout(r, 400));
  const t = document.querySelector('.iq-ticker .iq-tick');
  return t ? t.textContent : null;
}"""


def harness(browser):
    print("\n--- the ticker's other shapes ---")
    ctx = browser.new_context(viewport={"width": 390, "height": 844})
    ctx.route(lambda url: not url.startswith(BASE), lambda r: r.abort())
    page = ctx.new_page()
    cases = [
        ({"items": [{"k": "result", "c": "KZ", "s": 117, "ago": 125}],
          "today": 1}, "🇰🇿 Someone just scored IQ 117 · 2m ago"),
        ({"items": [{"k": "purchase", "c": None, "s": None, "ago": 9}],
          "today": 0}, "Someone just unlocked their full report"),
        ({"items": [{"k": "purchase", "c": "ZZ", "s": None, "ago": 9}],
          "today": 0}, "🇿🇿 Someone just unlocked their full report"),
        ({"items": [{"k": "result", "c": "GB", "s": 131, "ago": 7300}],
          "today": 4}, "🇬🇧 Someone in the UK just scored IQ 131 · 2h ago"),
        ({"items": [], "today": 5}, "5 people took the test today"),
        ({"items": [], "today": 1}, "1 person took the test today"),
        ({"items": [], "today": 0}, None),
        ({"items": [{"k": "result", "c": "RO", "s": None, "ago": 1}],
          "today": 0}, None),
    ]
    for feed, want in cases:
        state["feed"] = feed
        page.goto(BASE + "/harness")
        page.wait_for_function("!!window.MazzinResult")
        got = page.evaluate(MAKE, CFG)
        check("%s → %r" % (json.dumps(feed)[:52], want), got == want, got)
    ctx.close()


def main():
    server = Server(("127.0.0.1", PORT), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=CHROME)
        harness(browser)
        feed = {"items": [
            {"k": "result", "c": "RO", "s": 122, "ago": 38},
            {"k": "purchase", "c": "DE", "s": None, "ago": 95},
            {"k": "result", "c": None, "s": 104, "ago": 130}], "today": 9}
        # The tighter screen gets the fuller page: the ticker and the clock
        # are both on it, and the fold has to hold all the same.
        result_walk(browser, 360, 780, True, feed)
        result_walk(browser, 390, 844, False, {"items": [], "today": 0})
        delivered(browser, 390, 844)
        delivered(browser, 360, 780)
        delivered_from_tab(browser)
        browser.close()
    server.shutdown()
    print("\n%d checks, %d failed" % (checks[0], len(fails)))
    for line in fails:
        print("  FAIL " + line[:420])
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
