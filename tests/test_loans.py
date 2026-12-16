#!/usr/bin/env python3
"""The Loan Options funnel: `POST /api/loans/lead`, `POST /api/loans/event`,
`GET /loans`, and the three static files behind it.

Asserted here: a valid lead is a 204 and exactly one upsert carrying the six
answers and the cleaned attribution; every field's bad value and any unknown
key is a bare 400 that writes nothing; a second POST on the same session is
the same single statement, whose ON DUPLICATE KEY clause is what overwrites
instead of adding a row. An event is one row in `events` with funnel 'loans':
a swipe needs a step in 1..4 and nothing else may carry one, `extra` exists
only on `offer_tap` and is rebuilt from a checked slot, an unknown event is a
400. A database failure is a 500 whose log line carries nothing of the
request. Neither route reads, and neither looks at an IP or a User-Agent.
`/loans` is the static page with the funnel cache header and `/kitchen` still
answers. The page collects no free text, says its guides open a partner site
that shows ads, loads nothing from a third party, and links out only to the
twelve partner articles in `ARTICLES` — each a zeraviso.com Campaign Link
(`/dsr?cl=<token>`, nothing else) that gets "&" and the held click
identifiers and nothing else, and none at all without an fbclid.
The identifiers are never part of anything posted to /api/loans/*.

No database, no network, no key: every call is monkeypatched.
"""
import hashlib
import json
import logging
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

import config                                   # noqa: E402
import database                                 # noqa: E402
import loans                                    # noqa: E402
import tracking                                 # noqa: E402
from app import app                             # noqa: E402

fails = []
checks = [0]


def check(label, ok, detail=""):
    checks[0] += 1
    if not ok:
        fails.append("%s %s" % (label, detail))
    print("  %-66s %s%s" % (label, "ok" if ok else "FAIL",
                            ("  " + str(detail)[:220]) if detail and not ok
                            else ""))


def read(rel):
    with open(os.path.join(REPO, rel), encoding="utf-8") as fh:
        return fh.read()


SESSION = "3f2c1a9e-7b4d-4c8e-9a1f-2b3c4d5e6f70"
SUBID = "fb-camp-loans-7"


class LogCatch(logging.Handler):
    def __init__(self):
        logging.Handler.__init__(self)
        self.lines = []

    def emit(self, record):
        self.lines.append(self.format(record))


catch = LogCatch()
catch.setFormatter(logging.Formatter("%(name)s %(levelname)s %(message)s"))
logging.getLogger().addHandler(catch)
logging.getLogger().setLevel(logging.DEBUG)

writes = []
fail_with = {"exc": None}


def fake_execute(query, params=None):
    writes.append((query, params))
    if fail_with["exc"] is not None:
        raise fail_with["exc"]
    return len(writes)


def no_reads(*_args, **_kwargs):
    raise AssertionError("a loans route read from the database")


database.execute = fake_execute
database.execute_rowcount = no_reads
database.query_all = no_reads
database.query_one = no_reads
client = app.test_client()


def lead_body(**over):
    out = {"session_id": SESSION, "amount": 500, "purpose": "car",
           "employment": "employed", "income": "2000_3000", "credit": "fair",
           "state": "TX", "subid": SUBID, "utm_source": "fb"}
    out.update(over)
    return out


def without(payload, key):
    return {k: v for k, v in payload.items() if k != key}


def post(path, payload=None, raw=None):
    writes.clear()
    catch.lines.clear()
    if raw is not None:
        return client.post(path, data=raw, content_type="application/json")
    return client.post(path, json=payload)


def lead(payload=None, raw=None):
    return post("/api/loans/lead", payload, raw)


def event(payload=None, raw=None):
    return post("/api/loans/event", payload, raw)


def refused(resp):
    return resp.status_code == 400 and resp.data == b"" and not writes


print("\n--- POST /api/loans/lead: a valid lead ---")
r = lead(lead_body())
check("a valid lead is a 204 with no body",
      r.status_code == 204 and r.data == b"", r.status_code)
check("  and exactly one statement", len(writes) == 1, len(writes))
sql, params = writes[0] if writes else ("", ())
check("  an upsert into loan_leads on the session key",
      sql.startswith("INSERT INTO loan_leads ")
      and "ON DUPLICATE KEY UPDATE" in sql and sql is loans.UPSERT_SQL)
check("  the six answers and the attribution, in column order",
      params == (SESSION, 500, "car", "employed", "2000_3000", "fair", "TX",
                 SUBID, "fb", None, None, None), params)
check("  one placeholder per parameter",
      sql.split("ON DUPLICATE")[0].count("%s") == len(params) == 12)
columns = re.search(r"\((session_id.*?)\)", sql, re.S).group(1)
columns = [c.strip() for c in columns.split(",")]
updated = re.findall(r"(\w+) = VALUES\((\w+)\)", sql)
check("  every column but the key is overwritten on a duplicate",
      [u[0] for u in updated] == columns[1:]
      and all(left == right for left, right in updated), updated)
check("  no contact, identity or network column is written",
      not re.search(r"email|phone|name|address|ssn|dob|birth|ip|agent|bank",
                    " ".join(columns)), columns)
r = lead(lead_body(amount=100, state="DC", purpose="other"))
check("the bounds are in: $100, DC",
      r.status_code == 204 and writes[0][1][1] == 100
      and writes[0][1][6] == "DC")
r = lead(lead_body(amount=5000))
check("  and $5,000", r.status_code == 204 and writes[0][1][1] == 5000)
r = lead({k: v for k, v in lead_body().items()
          if k not in ("subid", "utm_source")})
check("attribution is optional",
      r.status_code == 204 and writes[0][1][7:] == (None,) * 5)

print("\n--- a second POST on the same session overwrites ---")
lead(lead_body())
first = list(writes)
r = lead(lead_body(amount=1200, credit="good", state="CA"))
check("the edit is a 204 and one statement again",
      r.status_code == 204 and len(writes) == 1)
check("  the same upsert, never a second kind of write",
      writes[0][0] is first[0][0] and "ON DUPLICATE KEY UPDATE" in writes[0][0])
check("  on the same session key, with the new answers",
      writes[0][1][0] == first[0][1][0] == SESSION
      and writes[0][1][1] == 1200 and writes[0][1][5] == "good"
      and writes[0][1][6] == "CA")
MIGRATIONS = read("schema_migrations.sql")
TABLE = MIGRATIONS[MIGRATIONS.index("CREATE TABLE loan_leads"):]
check("  and the table's unique key is what makes that an overwrite",
      "UNIQUE KEY uq_loan_lead_session (session_id)" in TABLE)
r = lead(lead_body(session_id=SESSION.upper()))
check("a session id is one key whatever its case",
      r.status_code == 204 and writes[0][1][0] == SESSION)

print("\n--- every field's bad value is a bare 400 and no write ---")
BAD = {
    "session_id": [None, "", "abc", 7, SESSION + "0", SESSION[:-1],
                   SESSION + "\n", " " + SESSION,
                   "not-a-uuid-at-all-but-36-chars-long!"],
    "amount": [None, "500", 0, 50, 99, 150, 5100, 100000, -500, 500.0, 500.5,
               True, [500]],
    "purpose": [None, "", "vacation", "Car", 1, ["car"]],
    "employment": [None, "", "student", "self-employed", 2],
    "income": [None, "", "1000-2000", "lt500", 2000],
    "credit": [None, "", "poor", "Fair", 650],
    "state": [None, "", "tx", "Texas", "XX", "PR", "T", 48],
}
for field, values in BAD.items():
    bad = [v for v in values if not refused(lead(lead_body(**{field: v})))]
    check("%s: %d bad values refused" % (field, len(values)), not bad, bad)
    check("  and a lead without it", refused(lead(without(lead_body(), field))))
for key in ("email", "name", "phone", "ssn", "zip", "funnel", "step", "extra"):
    check("unknown key refused: %s" % key,
          refused(lead(lead_body(**{key: "x"}))))
check("a body that is not an object",
      refused(lead(raw="[]")) and refused(lead(raw='"x"'))
      and refused(lead(raw="{not json")) and refused(lead(raw="")))
check("nothing about a refused lead is logged", not catch.lines, catch.lines)

print("\n--- attribution is cleaned exactly as /api/track cleans it ---")
r = lead(lead_body(subid="  " + "s" * 300 + "  ", utm_source="u" * 300,
                   utm_campaign="   ", utm_content=17, utm_term="t" * 128))
p = writes[0][1]
check("trimmed and cut to the column, junk becomes NULL",
      r.status_code == 204 and p[7] == "s" * 128 and p[8] == "u" * 64
      and p[9] is None and p[10] is None and p[11] == "t" * 128)
check("  the lengths are tracking.py's own",
      loans.ATTRIBUTION == tuple(tracking.ATTRIBUTION_FIELDS)
      and "tracking._clean_optional" in read("loans.py"))
for name, size in tracking.ATTRIBUTION_FIELDS.items():
    check("  %s fits its column (%d)" % (name, size),
          re.search(r"%s VARCHAR\(%d\) NULL" % (name, size), TABLE))

print("\n--- POST /api/loans/event ---")


def ev(**over):
    out = {"session_id": SESSION, "event": "funnel_start", "subid": SUBID}
    out.update(over)
    return out


r = event(ev())
check("funnel_start is a 204 and one row",
      r.status_code == 204 and r.data == b"" and len(writes) == 1)
sql, params = writes[0] if writes else ("", ())
check("  the events INSERT, tracking.py's own statement",
      sql is tracking.INSERT_SQL and sql.startswith("INSERT INTO events"))
check("  funnel 'loans', no step, no extra, the attribution",
      params == ("loans", SESSION, "funnel_start", None, SUBID, None, None,
                 None, None, None), params)
for step in (1, 2, 3, 4):
    r = event(ev(event="swipe", step=step))
    check("swipe step %d" % step,
          r.status_code == 204 and writes[0][1][2:4] == ("swipe", step)
          and writes[0][1][9] is None)
bad = [s for s in (None, 0, 5, -1, "1", 1.0, 1.5, True, [1])
       if not refused(event(ev(event="swipe", step=s)))]
check("a swipe needs a step in 1..4", not bad, bad)
check("  and one with no step key at all",
      refused(event(ev(event="swipe"))))
for name in ("funnel_start", "result_view", "offer_tap"):
    payload = ev(event=name, step=1)
    if name == "offer_tap":
        payload["extra"] = {"slot": "options_cta"}
    check("%s may not carry a step" % name, refused(event(payload)))
r = event(ev(event="result_view", step=None, extra=None))
check("result_view, nulls spelled out",
      r.status_code == 204 and writes[0][1][3] is None
      and writes[0][1][9] is None)

r = event(ev(event="offer_tap", extra={"slot": "options_cta"}))
check("offer_tap with a slot",
      r.status_code == 204 and writes[0][1][9] == '{"slot":"options_cta"}',
      writes)
r = event(ev(event="offer_tap", extra={"slot": "purpose_emergency"}))
check("  an ARTICLES key is a slot",
      r.status_code == 204
      and json.loads(writes[0][1][9]) == {"slot": "purpose_emergency"})
for key in ("fbclid", "ad_id", "asid"):
    check("  a click identifier is refused on an event: %s" % key,
          refused(event(ev(**{key: "AbC_123"})))
          and refused(event(ev(event="offer_tap",
                               extra={"slot": "general_apr", key: "1"}))))
    check("  and on a lead: %s" % key,
          refused(lead(lead_body(**{key: "AbC_123"}))))
bad_extra = [None, "options_cta", [], {}, {"slot": ""}, {"slot": "A"},
             {"slot": "has space"}, {"slot": "x" * 41}, {"slot": 3},
             {"slot": "a.b"}, {"slot": "a\n"}, {"slot": None},
             {"slot": "ok", "url": "https://example.com"},
             {"url": "https://example.com"}]
bad = [x for x in bad_extra
       if not refused(event(ev(event="offer_tap", extra=x)))]
check("offer_tap: %d bad extras refused" % len(bad_extra), not bad, bad)
check("  and one with no extra key at all",
      refused(event(ev(event="offer_tap"))))
check("  a 40-character slot is the longest allowed",
      event(ev(event="offer_tap", extra={"slot": "x" * 40})).status_code == 204)
for name in ("funnel_start", "result_view"):
    check("%s may not carry an extra" % name,
          refused(event(ev(event=name, extra={"slot": "options_cta"}))))
check("a swipe may not carry an extra",
      refused(event(ev(event="swipe", step=1, extra={"slot": "x"}))))
for name in ("purchase", "lead_submit", "paywall_view", "pay_tap", "", None,
             7, "Swipe"):
    check("unknown event refused: %r" % (name,),
          refused(event(ev(event=name))))
bad = [s for s in (None, "", "abc", 7) if not refused(event(ev(session_id=s)))]
check("an event needs a session id", not bad, bad)
for key in ("funnel", "email", "amount", "state", "event_id"):
    check("unknown key refused: %s" % key, refused(event(ev(**{key: "x"}))))
check("a body that is not an object",
      refused(event(raw="[]")) and refused(event(raw="{")))
writes.clear()
r = client.post("/api/loans/event", data=json.dumps(ev()),
                content_type="text/plain;charset=UTF-8")
check("a sendBeacon body (text/plain) is read as JSON",
      r.status_code == 204 and len(writes) == 1)
check("the names are a subset of what /api/track knows",
      loans.EVENTS <= tracking.ALLOWED_EVENTS | {"offer_tap"}
      and loans.EVENTS == {"funnel_start", "swipe", "result_view",
                           "offer_tap"})

print("\n--- a database failure: 500, and nothing of the request logged ---")
SECRET_SUB = "subid-that-must-not-be-logged"
fail_with["exc"] = RuntimeError("(1146, \"Table 'mazzin.loan_leads' doesn't "
                                "exist\")")
r = lead(lead_body(subid=SECRET_SUB, state="WY", amount=4300))
log_text = "\n".join(catch.lines)
check("a missing loan_leads table is a 500, not a crash",
      r.status_code == 500 and r.data == b"", r.status_code)
check("  it is logged once, as an exception",
      len(catch.lines) == 1 and "loan lead write failed" in log_text
      and "Traceback" in log_text, catch.lines)
check("  with no payload: no session, attribution or answer",
      SESSION not in log_text and SECRET_SUB not in log_text
      and "4300" not in log_text and "WY" not in log_text
      and "2000_3000" not in log_text)
r = event(ev(subid=SECRET_SUB, event="offer_tap",
             extra={"slot": "slot-not-logged"}))
log_text = "\n".join(catch.lines)
check("the event route the same: 500",
      r.status_code == 500 and len(catch.lines) == 1
      and "loan event write failed" in log_text)
check("  with no payload",
      SESSION not in log_text and SECRET_SUB not in log_text
      and "slot-not-logged" not in log_text)
fail_with["exc"] = None
check("the page still answers while the table is missing",
      client.get("/loans").status_code == 200)

print("\n--- the module: one write each, no reads, no network identity ---")
SRC = read("loans.py")
CODE = SRC.split('"""', 2)[2]
check("no SELECT and no read helper",
      not re.search(r"\bSELECT\b", CODE) and "query_one" not in CODE
      and "query_all" not in CODE and "execute_rowcount" not in CODE)
check("database.execute and nothing else, twice",
      CODE.count("database.") == 2 and CODE.count("database.execute(") == 2)
check("no IP address and no User-Agent",
      not re.search(r"remote_addr|headers|user.agent|access_route|"
                    r"X-Forwarded|_client_ip|environ", CODE, re.I))
check("the log calls carry no arguments",
      re.findall(r"log\.\w+\((.*?)\)", CODE, re.S)
      == ['"loan lead write failed"', '"loan event write failed"'])
check("no payment, pixel or model call",
      not re.search(r"stripe|payments|pixel|anthropic|openai", CODE, re.I))
check("51 states, two capitals each",
      len(loans.STATES) == 51 and "DC" in loans.STATES
      and all(re.match(r"^[A-Z]{2}$", s) for s in loans.STATES))
check("the SQL lives in loans.py and nowhere else",
      all("loan_leads" not in read(f) for f in
          ("app.py", "tracking.py", "payments.py", "leads.py", "admin.py",
           "analytics.py", "schema.sql")))
check("the email gate still owns /api/lead, untouched",
      "/api/loans" not in read("leads.py")
      and '@bp.post("/api/lead")' in read("leads.py"))

print("\n--- the schema ---")
# It was the last statement when it shipped. The file is append-only, so
# later migrations follow it; what holds is that it is there once, whole, and
# that nothing after it touches its table.
check("the migration is appended and dated, and nothing later alters it",
      "-- 2026-11-10" in MIGRATIONS
      and "  INDEX idx_loan_lead_created (created_at)\n);\n" in MIGRATIONS
      and "loan_leads" not in MIGRATIONS.split(
          "  INDEX idx_loan_lead_created (created_at)\n);\n")[1]
      and MIGRATIONS.count("CREATE TABLE loan_leads (") == 1
      and MIGRATIONS.index("CREATE TABLE loan_leads")
      > MIGRATIONS.index("idx_leads_funnel_lang_created"))
NOTE = MIGRATIONS[MIGRATIONS.index("-- 2026-11-10"):
                  MIGRATIONS.index("CREATE TABLE loan_leads")]
check("  its comment says by hand, before the deploy",
      "APPLIED BY HAND BEFORE THE DEPLOY" in NOTE)
check("  and that it holds no contact or identity data by design",
      "no contact or identity data, by design" in NOTE)
table_cols = re.findall(r"^\s+(\w+) [A-Z]+", TABLE.split("UNIQUE KEY")[0],
                        re.M) + re.findall(r", (utm_\w+) VARCHAR", TABLE)
check("  every column the upsert writes exists",
      set(columns) <= set(table_cols), sorted(set(columns) - set(table_cols)))
check("  amount is whole dollars, never a float",
      "amount_usd SMALLINT UNSIGNED NOT NULL" in TABLE)

print("\n--- GET /loans, and the funnels beside it ---")
r = client.get("/loans")
PAGE = read("static/loans.html")
check("/loans is a 200", r.status_code == 200, r.status_code)
check("  the static page itself", r.data.decode("utf-8") == PAGE)
check("  with the funnel cache header",
      r.headers.get("Cache-Control")
      == "public, max-age=%d" % config.FUNNEL_HTML_MAX_AGE,
      r.headers.get("Cache-Control"))
check("  it is not the swipe shell",
      "engine.js" not in PAGE and "mazzin.css" not in PAGE
      and not os.path.exists(os.path.join(REPO, "funnels", "loans.json")))
r = client.get("/kitchen")
check("/kitchen is still a 200, and still the swipe shell",
      r.status_code == 200 and b"engine.js" in r.data
      and r.headers.get("Cache-Control")
      == "public, max-age=%d" % config.FUNNEL_HTML_MAX_AGE)
check("an unknown slug is still a 404",
      client.get("/loanz").status_code == 404)
check("the API is POST only",
      client.get("/api/loans/lead").status_code == 405
      and client.get("/api/loans/event").status_code == 405)

print("\n--- the page: what it asks, what it says, what it loads ---")
CSS = read("static/css/loans.css")
JS = read("static/js/loans.js")
check("noindex, nofollow",
      '<meta name="robots" content="noindex, nofollow">' in PAGE)
inputs = re.findall(r"<input\b[^>]*>", PAGE)
check("the only input is the amount range",
      len(inputs) == 1 and 'type="range"' in inputs[0]
      and 'min="100"' in inputs[0] and 'max="5000"' in inputs[0]
      and 'step="100"' in inputs[0] and 'value="500"' in inputs[0], inputs)
check("no free text anywhere",
      "<textarea" not in PAGE and "contenteditable" not in PAGE
      and "<form" not in PAGE
      and not re.search(r"createElement\(\"(input|textarea)\"\)", JS))
check("two selects, both closed lists",
      re.findall(r'<select id="(\w+)"', PAGE) == ["income", "state"])
visible = re.sub(r"<[^>]+>", " ", PAGE)
banned = [w for w in ("congratulations", "pre-qualif", "prequalif",
                      "approved", "you qualify", "guarantee", "instant",
                      "hurry", "limited time", "act now", "lender search",
                      "find a lender", "apply now", "apply here", "expires",
                      "% of", "people have")
          if w in visible.lower() or w in JS.lower()]
check("no approval, urgency or statistic in the copy", not banned, banned)
check("it says what Mazzin is not, on the landing and the summary view",
      visible.count("Mazzin is not a lender") == 2
      and all("Mazzin is not a lender" in PAGE[PAGE.index('id="view-%s"' % v):]
              .split("</section>")[0] for v in ("landing", "options")))
SUMMARY = PAGE[PAGE.index('id="view-options"'):].split("</section>")[0]
check("the guides sit on the summary view, under a real heading",
      '<h2 class="guides-title">Your next step</h2>' in SUMMARY
      and '<ul class="card guides" id="guides"></ul>' in SUMMARY
      and SUMMARY.count("<h2") == 1)
check("  heading, subline, the card of rows, then the Partner site pill",
      re.search(r'<h2 class="guides-title">Your next step</h2>\s*'
                r'<p class="lede">Picked from your answers\.</p>\s*'
                r'<ul class="card guides" id="guides"></ul>\s*'
                r'<p class="guides-tag"><span class="pill">Partner site</span>'
                r'</p>\s*</div>', SUMMARY))
check("  in a block that is hidden until the script finds a click to pass on",
      '<div class="guides-block" id="guides-block" hidden>' in SUMMARY
      and '<p class="guides-none" id="guides-none" hidden>Guides are not '
          'available for this visit.</p>' in SUMMARY)
check("  in order: chips, guides, the not-a-lender box, the footer links",
      SUMMARY.index('id="options-chips"') < SUMMARY.index('id="guides-block"')
      < SUMMARY.index('id="guides-none"') < SUMMARY.index('class="note"')
      < SUMMARY.index('class="foot"'))
check("  and its footer is Contact, Privacy, Terms",
      '<nav class="foot-links"><a href="mailto:support@mazzin.com">Contact'
      '</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav>'
      in SUMMARY)
check("the note says where the guides go and how Mazzin earns",
      "The guides open a partner site that shows ads, and we may earn money "
      "when you visit it.</p>" in PAGE)
for needle in ("How much do you need?", "What is the loan for?",
               "How do you earn your income?",
               "How would you rate your credit?",
               "Your next step",
               "Picked from your answers."):
    check("copy: %s" % needle, needle in PAGE)
gone = [w for w in ("sponsored", "related searches", "pick a search",
                    "offers are not available", "view sponsored",
                    "pick a guide to read", "see my guides",
                    "free guides matched to your answers", "options_cta",
                    "partner-card", "go-guides", "view-guides", "btn-white")
        if w in (PAGE + JS + CSS).lower()]
check("nothing of the pre-feed wording is left", not gone, gone)
check("no anchor to an article is written in the page itself",
      not re.search(r'<a\b[^>]*href="https?:', PAGE))
check("five views, the summary last",
      re.findall(r'<section class="view" id="view-\w+" data-view="(\w+)"',
                 PAGE) == ["landing", "purpose", "income", "credit",
                           "options"]
      and 'var VIEWS = ["landing", "purpose", "income", "credit", "options"];'
      in JS)
check("  a tab left on a view that is gone resumes on the summary",
      'var RETIRED = { guides: "options", offers: "options" };' in JS)
check("six purposes, four employments, four credit bands, five incomes",
      set(re.findall(r'class="tile" type="button" data-value="(\w+)"', PAGE))
      == loans.PURPOSES
      and set(re.findall(r'class="toggle" type="button" data-value="(\w+)"',
                         PAGE)) == loans.EMPLOYMENTS
      and set(re.findall(r'class="row-toggle" type="button" '
                         r'data-value="(\w+)"', PAGE)) == loans.CREDITS
      and {v for v in re.findall(r'<option value="(\w*)"', PAGE) if v}
      == loans.INCOMES)
js_states = re.findall(r'\["([A-Z]{2})", "[^"]+"\]', JS)
check("the page's 51 states are the server's",
      len(js_states) == 51 and set(js_states) == loans.STATES)
check("no image and no emoji",
      "<img" not in PAGE and "url(data:" not in CSS
      and not re.search(r"\.(png|jpe?g|webp|gif)", PAGE + CSS + JS)
      and not re.search("[\U0001F000-\U0001FAFF☀-➿]",
                        PAGE + CSS + JS))
external = [u for u in re.findall(r"(?:https?:)?//[\w.-]+\.[a-z]{2,}[^\s\"')]*",
                                  PAGE + CSS + JS)
            if "www.w3.org/2000/svg" not in u]
ARTICLES = re.findall(r'    "(\w+)": \{\n      label: "([^"\n]+)",\n'
                      r'      link: "([^"\n]+)"\n    \}', JS)
LINKS = [a[2] for a in ARTICLES]
# One origin is loaded from: Meta's, for the article partner's pixel. It is
# named once, in loans.js, and it is the only address here that is not an
# article link.
META_SCRIPT = "https://connect.facebook.net/en_US/fbevents.js"
check("the only addresses off the site: the article links and Meta's script",
      sorted(external) == sorted(LINKS + [META_SCRIPT]) and not
      [u for u in re.findall(r"(?:https?:)?//[\w.-]+\.[a-z]{2,}", PAGE + CSS)
       if "www.w3.org/2000/svg" not in u], external[:3])
check("  no article link is loaded: no frame, image or fetch of one",
      not re.search(r"<(script|iframe|img|link)\b[^>]*https?:", PAGE)
      and JS.count("fetch(") == 1 and "fetch(url, {" in JS
      and "XMLHttpRequest" not in JS and "import(" not in JS)
check("  exactly one external origin is loaded from, connect.facebook.net",
      sorted(set(re.findall(r"https?://([\w.-]+)", u)[0] for u in external
                 if u not in LINKS)) == ["connect.facebook.net"]
      and JS.count('createElement("script")') == 1
      and 'tag.src = "%s";' % META_SCRIPT in JS and "tag.async = true;" in JS
      and "<noscript><img" not in PAGE and "facebook" not in PAGE)

print("\n--- the article partner's pixel: three events, this page only ---")
PIXEL_ID = "762004311984135"
check("the pixel id is in loans.js exactly once, as one constant",
      JS.count(PIXEL_ID) == 1 and 'var PIXEL_ID = "%s";' % PIXEL_ID in JS
      and PIXEL_ID not in PAGE and PIXEL_ID not in CSS)
# /ai-navigator's own config names the same partner pixel in its `pixel`
# block (and so does its sandbox twin). That is a funnel config read by
# engine.js, not a page; no other static file may carry the id.
elsewhere = []
for folder, _dirs, files in os.walk(os.path.join(REPO, "static")):
    for name in files:
        path = os.path.join(folder, name)
        rel = os.path.relpath(path, REPO)
        if rel == os.path.join("static", "js", "loans.js"):
            continue
        if not name.endswith((".js", ".html", ".css", ".json", ".txt",
                              ".xml", ".svg", ".webmanifest")):
            continue
        with open(path, encoding="utf-8", errors="replace") as fh:
            if PIXEL_ID in fh.read():
                elsewhere.append(rel)
# The RSOC quizzes name the same partner pixel in their configs, which the
# RSOC engine reads; like /ai-navigator's, a config and not a page.
rsoc_configs = sorted(
    os.path.join("static", "funnels", "rsoc", n)
    for n in os.listdir(os.path.join(REPO, "static", "funnels", "rsoc"))
    if n.endswith(".json")) if os.path.isdir(
        os.path.join(REPO, "static", "funnels", "rsoc")) else []
check("  and in no other static file but /ai-navigator's and the RSOC configs",
      sorted(elsewhere) == sorted([
          os.path.join("static", "funnels", "ai-navigator-test.json"),
          os.path.join("static", "funnels", "ai-navigator.json")]
          + rsoc_configs),
      elsewhere)
for word in ("ViewContent", "Purchase"):
    check("  %r appears in neither loans.html nor loans.js" % word,
          word not in PAGE and word not in JS)
# The partner fires standard events on its own pages under this same pixel,
# so ours are custom: no standard name of theirs is ever sent from here.
for word in ("Lead", "AddToCart"):
    check("  %r is no event name in loans.js" % word,
          not re.search(r'"%s"' % word, JS)
          and not re.search(r"\b%s\b" % word, JS), word)
check("  every event names the pixel: init once, the single forms for the rest",
      JS.count('pixel("init", PIXEL_ID);') == 1
      and JS.count('"trackSingle"') == 2
      and 'pixel("trackSingle", PIXEL_ID, name, params);' in JS
      and 'pixel("trackSingle", PIXEL_ID, name);' in JS
      and JS.count('"trackSingleCustom"') == 2
      and 'pixel("trackSingleCustom", PIXEL_ID, name, params);' in JS
      and 'pixel("trackSingleCustom", PIXEL_ID, name);' in JS
      and not re.search(r'pixel\("track(?:Custom)?"', JS)
      and not re.search(r'\bfbq\(', JS.replace("window.fbq.apply(", "")))
check("  PageView is the one standard event; QuizComplete and ArticleTap "
      "are custom",
      re.findall(r'pixelEvent\("([A-Z]\w+)"', JS) == ["PageView"]
      and sorted(re.findall(r'pixel(?:Custom|Once)\((?:"\w+", )?'
                            r'"([A-Z]\w+)"', JS))
      == ["ArticleTap", "QuizComplete"]
      and "pixelCustom(name);" in JS.split("function pixelOnce", 1)[1]
      .split("\n  }\n", 1)[0])
check("  init carries no second argument: no advanced matching",
      'pixel("init", PIXEL_ID);' in JS and "external_id" not in JS
      and "/api/pixel-config" not in JS)
check("  the tap's parameters are the article key and the category, only",
      'pixelCustom("ArticleTap",\n                      { content_name: key, '
      'content_category: "loans" });' in JS)
check("  QuizComplete rides the once-a-session ledger result_view uses",
      'trackOnce("result", "result_view");\n'
      '      pixelOnce("px_quiz", "QuizComplete");' in JS
      and "if (state.sent[key]) return;" in JS)
check("  every call is guarded, and the script is asked for after the view",
      "try {\n      if (typeof window.fbq === \"function\") "
      "window.fbq.apply(window, arguments);\n    } catch (e)" in JS
      and JS.index("show(view, false);") < JS.index("pixelLoad();\n  })();"))
check("the site's own two font files, and only those",
      set(re.findall(r'url\("([^"]+)"\)', CSS))
      == {"/static/fonts/inter-latin-var.woff2",
          "/static/fonts/fraunces-latin-var.woff2"}
      and "@import" not in CSS)
tokens = {"--ground": "#F5F7FB", "--card": "#FFFFFF", "--ink": "#131A2B",
          "--ink-2": "#3B4560", "--muted": "#56607A", "--line": "#DCE2EE",
          "--line-input": "#C3CCDD", "--accent": "#1F4FD8",
          "--accent-hover": "#173BA6", "--accent-ink": "#132F85",
          "--tint": "#E8EEFC", "--navy": "#0F1F4D", "--navy-soft": "#B9C8F5"}
wrong = [k for k, v in tokens.items() if "%s: %s;" % (k, v) not in CSS]
check("the thirteen colour tokens", not wrong, wrong)
check("a visible focus ring", ":focus-visible" in CSS)
TITLE = re.search(r"\.guides-title \{(.*?)\}", CSS, re.S)
check("the guides heading: Fraunces 600, 26px, 1.15, -0.02em, ink",
      TITLE and all(d in TITLE.group(1) for d in
                    ("font-family: var(--serif);", "font-size: 26px;",
                     "font-weight: 600;", "line-height: 1.15;",
                     "letter-spacing: -0.02em;", "color: var(--ink);",
                     "margin: 0 0 6px;"))
      and ".guides-block { margin-top: 28px; }" in CSS)

print("\n--- the asset versions: new HTML never runs against an old script ---")
# /static/* is cached for hours and the page for minutes. An unversioned
# asset URL let a deploy pair the new page with the previous loans.js, which
# looked up elements that were gone and drew nothing. The ?v= is the first
# ten hex characters of the file's sha256, so changing either file without
# changing the page fails here, and the message says what to put in.
for rel, pattern in (
        ("static/css/loans.css",
         r'<link rel="stylesheet" href="/static/css/loans\.css(?:\?v=([^"]*))?">'),
        ("static/js/loans.js",
         r'<script src="/static/js/loans\.js(?:\?v=([^"]*))?" defer></script>')):
    with open(os.path.join(REPO, rel), "rb") as fh:
        want = hashlib.sha256(fh.read()).hexdigest()[:10]
    tags = re.findall(pattern, PAGE)
    got = tags[0] if len(tags) == 1 else None
    name = rel.rsplit("/", 1)[1]
    check("loans.html loads %s once, as /%s?v=%s" % (name, rel, want),
          got == want and PAGE.count("/" + rel) == 1,
          "static/loans.html has %s — set it to /%s?v=%s"
          % ("no single tag for this file" if got is None
             else "no ?v=" if got == "" else "?v=" + got, rel, want))

print("\n--- loans.js: the offers, the events, the storage ---")
check("one IIFE, strict",
      JS.lstrip().startswith("/*") and "(function () {" in JS
      and JS.rstrip().endswith("})();") and '"use strict";' in JS)
check("ARTICLES is one map at the top of the file, before any other data",
      JS.index("var ARTICLES = {") < JS.index("var STATES = [")
      and JS.count("var ARTICLES") == 1 and "OFFERS" not in JS)
check("  twelve articles, in the order they were given",
      [a[0] for a in ARTICLES]
      == ["purpose_emergency", "purpose_debt", "purpose_car", "purpose_home",
          "purpose_medical", "purpose_other", "credit_excellent",
          "credit_good", "credit_fair", "credit_building", "general_small",
          "general_apr"], [a[0] for a in ARTICLES])
check("  every purpose and every credit band has one",
      {a[0] for a in ARTICLES}
      == {"purpose_" + p for p in loans.PURPOSES}
      | {"credit_" + c for c in loans.CREDITS}
      | {"general_small", "general_apr"})
check("  every key is a slot the server accepts",
      all(loans.SLOT_RE.fullmatch(a[0]) for a in ARTICLES)
      and "options_cta" not in JS)
LINK_PATTERN = r"https://www\.zeraviso\.com/dsr\?cl=[A-Za-z0-9_-]+"
bad = [a[0] for a in ARTICLES
       if not re.fullmatch(LINK_PATTERN, a[2])
       or a[2].count("?") != 1 or "#" in a[2] or "&" in a[2]]
check("  every link is a zeraviso.com Campaign Link: /dsr?cl=<token> only",
      not bad, bad)
check("  twelve different links, each with a label",
      len(set(LINKS)) == 12 and all(a[1].strip() == a[1] and a[1]
                                    for a in ARTICLES))
# The links as they were handed over, pinned: one changed byte anywhere in
# the twelve and this digest moves.
check("  byte for byte the links that were given",
      hashlib.sha256("\n".join("%s %s" % (a[0], a[2]) for a in ARTICLES)
                     .encode()).hexdigest()
      == "c64479caabaee5ffb77d14dfb0fb8cbb4b41f296285040862747d880e2f275e2")
check("  the labels say what the reader will do there",
      dict((a[0], a[1]) for a in ARTICLES) == {
          "purpose_emergency":
          "See Ways to Cover an Unexpected Expense",
          "purpose_debt":
          "See How Debt Consolidation Loans Work",
          "purpose_car":
          "See Ways to Pay for a Car Repair",
          "purpose_home":
          "Compare Home Improvement Loan Options",
          "purpose_medical":
          "See Options for Paying Medical Bills",
          "purpose_other":
          "See How Personal Loans Work",
          "credit_excellent":
          "Find the Lowest Rates for Strong Credit",
          "credit_good":
          "Compare Offers for Good Credit",
          "credit_fair":
          "See Loan Options for Fair Credit",
          "credit_building":
          "See Options for Low or Thin Credit",
          "general_small":
          "Find Where to get a Small Personal Loan",
          "general_apr":
          "Learn to Spot the Real Cost of an Offer",
      })
check("  the copy that was replaced is gone",
      "Guides for you" not in PAGE and "Each link opens" not in PAGE
      and "Start with the first one" not in PAGE
      and "eyebrow-row" not in PAGE + CSS
      and "evoseekly" not in PAGE + JS)
check("the four rows: purpose, credit, then the two general ones",
      '["purpose_" + a.purpose, "credit_" + a.credit].concat(GENERAL)' in JS
      and 'var GENERAL = ["general_small", "general_apr"];' in JS)
check("identifiers: fbclid, ad_id, asid, in that order, kept for the tab",
      'var PASS_ORDER = ["fbclid", "ad_id", "asid"];' in JS
      and 'var PASS_KEY = "mazzin_pass_loans";' in JS
      and "sessionStorage.setItem(PASS_KEY" in JS
      and "removeItem" not in JS)
check("  an unresolved macro is dropped",
      'v.indexOf("{{") < 0 && v.indexOf("}}") < 0' in JS)
check("  the rules are the ones /ai-navigator holds them to",
      all(rule in JS and rule in read("static/js/engine.js") for rule in
          ("fbclid: /^[A-Za-z0-9_-]{1,512}$/", "ad_id: /^[0-9]{1,32}$/",
           "asid: /^[0-9]{1,32}$/")))
check("a link is refused unless it is a zeraviso.com Campaign Link",
      "var LINK_RE = /^https:\\/\\/www\\.zeraviso\\.com\\/dsr\\?cl="
      "[A-Za-z0-9_-]+$/;" in JS
      and 'if (typeof link !== "string" || !LINK_RE.test(link)) return "";'
      in JS)
check("  and there is none at all without an fbclid",
      "if (!article || !held.fbclid) return \"\";" in JS
      and "if (!hasClick()) return 0;" in JS
      and "var on = hasClick() && renderGuides() > 0;" in JS)
check("  the href is the link, an ampersand and the held keys only",
      'return link + "&" + query.toString();' in JS
      and 'link + "?"' not in JS
      and JS.count(".href =") == 1 and "row.href = href;" in JS)
check("a row is a real anchor: new tab, noopener, no noreferrer",
      'row.target = "_blank";' in JS and 'row.rel = "noopener";' in JS
      and "noreferrer" not in JS)
check("  built with DOM calls, never from a string of markup",
      "innerHTML" not in JS and "insertAdjacentHTML" not in JS
      and "document.write" not in JS)
check("a tap is reported and never waited for",
      'track("offer_tap", null, { slot: key });' in JS
      and JS.count('"offer_tap"') == 1
      and "preventDefault" not in JS)
SENT = JS[JS.index("function withAttribution"):JS.index("function sendLead")]
check("nothing posted carries a click identifier",
      "fbclid" not in SENT and "heldPass" not in SENT and "PASS_" not in SENT
      and "fbclid" not in JS[JS.index("function sendLead"):]
      and not set(loans.ATTRIBUTION) & {"fbclid", "ad_id", "asid"})
check("session id from crypto.randomUUID, kept in sessionStorage",
      "crypto.randomUUID()" in JS and "sessionStorage.setItem" in JS
      and "localStorage" not in JS and "document.cookie" not in JS)
check("the five attribution names engine.js uses",
      '["subid", "utm_source", "utm_campaign", "utm_content", "utm_term"]'
      in JS and '["subid", "utm_source", "utm_campaign", "utm_content", '
      '"utm_term"]' in read("static/js/engine.js"))
check("events by sendBeacon, with a keepalive fetch behind it",
      'navigator.sendBeacon("/api/loans/event", body)' in JS
      and "keepalive: true" in JS)
sent = set(re.findall(r'track(?:Once)?\((?:"\w+", )?"(\w+)"', JS))
check("only events the server accepts", sent == loans.EVENTS, sent)
check("the back button: pushState forward, popstate back",
      "history.pushState(" in JS and '"popstate"' in JS)
check("the lead is posted and not waited for",
      JS.index("sendLead();") < JS.index('go("options");')
      and "await" not in JS and ".then(" not in JS)
check("a failed call shows nothing",
      "alert(" not in JS and "console." not in JS
      and ".catch(function () {})" in JS)

print("\n--- the guide ---")
GUIDE = read("CLAUDE.md")
check("CLAUDE.md names loans.py and what it never does",
      "| `loans.py` | `/api/loans/*`" in GUIDE
      and "validate + one write each" in GUIDE)
check("  and the three static files, off engine.js",
      "`static/loans.html` / `static/css/loans.css` / `static/js/loans.js`"
      in GUIDE and "`/loans` does not use `engine.js`" in GUIDE)
check("  and the articles, and that the identifiers stay off the server",
      "the `ARTICLES` map" in GUIDE
      and "sending a click identifier to `/api/loans/*`" in GUIDE)

print("\n%d checks, %d failed" % (checks[0], len(fails)))
for f in fails:
    print("  FAIL " + f)
sys.exit(1 if fails else 0)
