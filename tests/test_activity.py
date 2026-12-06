#!/usr/bin/env python3
"""The live activity ticker's server half: activity.py.

Asserted here: `POST /api/activity` writes one 'result' row for a funnel whose
config has an `iq_score` block, with a whole-number score inside that block's
min..max and the engine's own session id, and answers 204 to everything —
accepted, refused, malformed — so it tells a caller nothing. The insert is
the one statement that carries its own ten-minute dedup, keyed on a hash of
the session id and never on the id itself; a second result inside the window
is refused by the database, which the suite plays as MySQL would. The country
is Cloudflare's CF-IPCountry when it is two letters A-Z and a real country,
else NULL; no IP, User-Agent or email reaches a statement or a log line.

`GET /api/activity/recent?f=` answers `{items: [{k, c, s, ago}], today}`,
newest first as the SELECT ordered them, a score only on a result, with
`Cache-Control: public, max-age=15`, in exactly two statements (one range
read, one COUNT) on the `(funnel, created_at)` index; a funnel without the
block costs no statement at all.

The webhook's one call: a paid purchase on /iq writes one 'purchase' row with
the billing country; on any other funnel it writes nothing; and a database
that raises on that insert leaves the webhook's answer, its purchase row and
its report exactly as they were.

No database, no network, no key: every call is monkeypatched.
"""
import hashlib
import hmac
import json
import logging
import os
import re
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

import activity                                 # noqa: E402
import config                                   # noqa: E402
import database                                 # noqa: E402
import payments                                 # noqa: E402
import reports                                  # noqa: E402
from app import app                             # noqa: E402

fails = []
checks = [0]


def check(label, ok, detail=""):
    checks[0] += 1
    if not ok:
        fails.append("%s %s" % (label, detail))
    print("  %-66s %s%s" % (label, "ok" if ok else "FAIL",
                            ("  " + str(detail)[:300]) if not ok else ""))


SESSION = "3f2c1a9e-7b4d-4c8e-9a1f-2b3c4d5e6f70"
OTHER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"
EMAIL = "reader@example.com"
IQ = config.load_funnel("iq")["iq_score"]


class LogCatch(logging.Handler):
    def __init__(self):
        logging.Handler.__init__(self)
        self.lines = []

    def emit(self, record):
        self.lines.append(record.getMessage())


catch = LogCatch()
logging.getLogger().addHandler(catch)
logging.getLogger().setLevel(logging.DEBUG)


class Db:
    """The four helpers, played as MySQL would play them for this module.

    `activity` rows are kept, and the result insert's NOT EXISTS clause is
    evaluated against them, so the dedup is the statement's and not the
    suite's. A clock in seconds stands in for UTC_TIMESTAMP()."""

    def __init__(self):
        self.rows = []
        self.sql = []
        self.now = 1_000_000
        self.raise_on = None
        self.next_id = 100

    def execute(self, query, params=None):
        self.sql.append((query, params))
        if self.raise_on and self.raise_on in query:
            raise RuntimeError("database is down")
        if query == activity.INSERT_RESULT_SQL:
            funnel, country, score, key, key2 = params
            assert key == key2
            fresh = [r for r in self.rows if r.get("session_key") == key
                     and r["kind"] == "result"
                     and r["at"] > self.now - activity.DEDUP_MINUTES * 60]
            if fresh:
                return 0
            self.rows.append({"funnel": funnel, "kind": "result",
                              "country": country, "score": score,
                              "session_key": key, "at": self.now})
            return len(self.rows)
        if query == activity.INSERT_PURCHASE_SQL:
            funnel, country = params
            self.rows.append({"funnel": funnel, "kind": "purchase",
                              "country": country, "score": None,
                              "session_key": None, "at": self.now})
            return len(self.rows)
        self.next_id += 1
        return self.next_id

    def execute_rowcount(self, query, params=None):
        self.sql.append((query, params))
        return 1

    def query_all(self, query, params=None):
        self.sql.append((query, params))
        if query == activity.RECENT_SQL:
            mine = [r for r in self.rows if r["funnel"] == params[0]
                    and r["at"] >= self.now - 24 * 3600]
            mine.sort(key=lambda r: -r["at"])
            return [{"kind": r["kind"], "country": r["country"],
                     "score": r["score"], "ago": self.now - r["at"]}
                    for r in mine[:activity.RECENT_LIMIT]]
        return []

    def query_one(self, query, params=None):
        self.sql.append((query, params))
        if query == activity.TODAY_SQL:
            return {"n": len([r for r in self.rows if r["funnel"] == params[0]
                              and r["kind"] == "result"])}
        return None

    def __enter__(self):
        self.real = (database.execute, database.execute_rowcount,
                     database.query_all, database.query_one)
        (database.execute, database.execute_rowcount, database.query_all,
         database.query_one) = (self.execute, self.execute_rowcount,
                                self.query_all, self.query_one)
        return self

    def __exit__(self, *exc):
        (database.execute, database.execute_rowcount, database.query_all,
         database.query_one) = self.real


def post(body, country=None, raw=None):
    headers = {"Content-Type": "application/json"}
    if country is not None:
        headers["CF-IPCountry"] = country
    with app.test_client() as client:
        return client.post("/api/activity",
                           data=raw if raw is not None else json.dumps(body),
                           headers=headers)


def recent(slug):
    with app.test_client() as client:
        return client.get("/api/activity/recent?f=" + slug)


def body(score=118, session=SESSION, funnel="iq"):
    return {"funnel": funnel, "score": score, "session_id": session}


print("\n--- POST /api/activity: what is taken ---")
with Db() as db:
    res = post(body(118), country="RO")
    check("a result on /iq is a 204 and one row",
          res.status_code == 204 and res.data == b"" and len(db.rows) == 1,
          [res.status_code, db.rows])
    row = db.rows[0] if db.rows else {}
    check("  kind result, the funnel, the score, the country",
          row.get("kind") == "result" and row.get("funnel") == "iq"
          and row.get("score") == 118 and row.get("country") == "RO", row)
    check("  one statement, the insert with its own dedup",
          [q for q, _ in db.sql] == [activity.INSERT_RESULT_SQL]
          and "NOT EXISTS" in activity.INSERT_RESULT_SQL
          and "INTERVAL 10 MINUTE" in activity.INSERT_RESULT_SQL)
    sent = db.sql[0][1]
    check("  the session id is not in it; a 32-hex hash of it is",
          SESSION not in json.dumps(sent) and SESSION.upper() not in
          json.dumps(sent) and re.fullmatch(r"[0-9a-f]{32}", sent[3])
          and sent[3] == activity.session_key(SESSION)
          and activity.session_key(SESSION)
          == activity.session_key(SESSION.upper()), sent)
    check("  and the hash differs between sessions",
          activity.session_key(SESSION) != activity.session_key(OTHER))
    for edge in (IQ["min"], IQ["max"]):
        db.rows.clear()
        res = post(body(edge, session=OTHER))
        check("  the block's own %s, %d, is taken" % (
            "min" if edge == IQ["min"] else "max", edge),
            res.status_code == 204 and len(db.rows) == 1
            and db.rows[0]["score"] == edge)

print("\n--- POST /api/activity: what is refused, and how ---")
REFUSED = [
    ("a score under the block's min", body(IQ["min"] - 1)),
    ("a score over the block's max", body(IQ["max"] + 1)),
    ("a fractional score", body(118.5)),
    ("a score as a string", body("118")),
    ("a score that is a boolean", body(True)),
    ("no score", {"funnel": "iq", "session_id": SESSION}),
    ("a funnel without iq_score", body(118, funnel="brain")),
    ("a funnel that does not exist", body(118, funnel="nope")),
    ("a slug that is not a slug", body(118, funnel="../iq")),
    ("no session id", {"funnel": "iq", "score": 118}),
    ("a session id that is not a uuid", body(118, session="abc")),
    ("a list for a body", [1, 2, 3]),
]
for label, sent in REFUSED:
    with Db() as db:
        res = post(sent)
        check("%s: 204, nothing written" % label,
              res.status_code == 204 and res.data == b"" and not db.rows
              and not db.sql, [res.status_code, db.sql])
with Db() as db:
    res = post(None, raw=b"{not json")
    check("a body that is not JSON: 204, nothing written",
          res.status_code == 204 and not db.sql)
    res = post(None, raw=json.dumps(dict(body(), pad="x" * 5000)).encode())
    check("a body over 4 KB: 204, nothing written",
          res.status_code == 204 and not db.sql)
with Db() as db:
    db.raise_on = "INSERT INTO activity"
    before = len(catch.lines)
    res = post(body(121), country="DE")
    lines = catch.lines[before:]
    check("a database that raises: still 204",
          res.status_code == 204, res.status_code)
    check("  one line, naming the failure and nothing of the request",
          lines == ["activity insert failed"], lines)

print("\n--- the ten-minute dedup ---")
with Db() as db:
    post(body(110))
    db.now += 60
    post(body(112))
    check("a second result a minute later on the same session: not written",
          len(db.rows) == 1 and db.rows[0]["score"] == 110,
          [r["score"] for r in db.rows])
    post(body(114, session=OTHER))
    check("  another session in the same minute is",
          len(db.rows) == 2 and db.rows[1]["score"] == 114)
    db.now += 9 * 60 - 1
    post(body(116))
    check("  the same session at 9:59 is still refused", len(db.rows) == 2)
    db.now += 2
    post(body(118))
    check("  and at 10:01 it is written again",
          len(db.rows) == 3 and db.rows[2]["score"] == 118)

print("\n--- the country ---")
CASES = [("RO", "RO"), ("de", "DE"), (" GB ", "GB"), ("XX", None),
         ("T1", None), ("ROU", None), ("R", None), ("1A", None), ("", None),
         ("ÄÖ", None), (None, None)]
for header, want in CASES:
    with Db() as db:
        post(body(118), country=header)
        got = db.rows[0]["country"] if db.rows else "no row"
        check("CF-IPCountry %-6r → %r" % (header, want), got == want, got)
check("country_of is the same rule for the webhook's billing country",
      activity.country_of("us") == "US" and activity.country_of(None) is None
      and activity.country_of(42) is None)

print("\n--- GET /api/activity/recent ---")
with Db() as db:
    post(body(122, session=SESSION), country="RO")
    db.now += 30
    activity.record_purchase("iq", "DE")
    db.now += 8
    post(body(104, session=OTHER))
    db.sql.clear()
    res = recent("iq")
    data = res.get_json()
    check("200, JSON with items and today",
          res.status_code == 200 and sorted(data) == ["items", "today"], data)
    check("  newest first: the result, the purchase, the first result",
          data["items"] == [
              {"k": "result", "c": None, "s": 104, "ago": 0},
              {"k": "purchase", "c": "DE", "s": None, "ago": 8},
              {"k": "result", "c": "RO", "s": 122, "ago": 38}],
          data["items"])
    check("  today counts results only", data["today"] == 2, data["today"])
    check("  Cache-Control: public, max-age=15",
          res.headers.get("Cache-Control") == "public, max-age=15",
          res.headers.get("Cache-Control"))
    check("  two statements: the range read and the count",
          [q for q, _ in db.sql] == [activity.RECENT_SQL, activity.TODAY_SQL]
          and db.sql[0][1] == ("iq",) and db.sql[1][1] == ("iq",))
    check("  the read is bounded: 24 h, 24 rows, newest first, on the index",
          "WHERE funnel = %s" in activity.RECENT_SQL
          and "INTERVAL 24 HOUR" in activity.RECENT_SQL
          and "ORDER BY created_at DESC" in activity.RECENT_SQL
          and "LIMIT 24" in activity.RECENT_SQL
          and "created_at >= UTC_DATE()" in activity.TODAY_SQL)
    check("  no session key, no id, no timestamp leaves the server",
          all(sorted(i) == ["ago", "c", "k", "s"] for i in data["items"])
          and "session" not in res.get_data(as_text=True))
with Db() as db:
    for n in range(30):
        post(body(100 + n % 40,
                  session="00000000-0000-4000-8000-%012d" % n))
        db.now += 5
    data = recent("iq").get_json()
    check("thirty results: twenty-four items, today thirty",
          len(data["items"]) == 24 and data["today"] == 30,
          [len(data["items"]), data["today"]])
    db.now += 25 * 3600
    data = recent("iq").get_json()
    check("a day later: nothing in the window", data["items"] == [],
          data["items"])
with Db() as db:
    db.raise_on = None
    db.sql.clear()
    for slug in ("brain", "nope", "../x", ""):
        res = recent(slug)
        check("f=%r: empty, cached the same, no statement" % slug,
              res.status_code == 200
              and res.get_json() == {"items": [], "today": 0}
              and res.headers.get("Cache-Control") == "public, max-age=15"
              and not db.sql)


class BrokenRead(Db):
    def query_all(self, query, params=None):
        raise RuntimeError("down")


with BrokenRead() as db:
    res = recent("iq")
    check("a read that raises: an empty feed, not a 500",
          res.status_code == 200
          and res.get_json() == {"items": [], "today": 0})

print("\n--- the webhook ---")
SECRET = "whsec_activity_suite"


def webhook(slug, intent, country="RO"):
    cfg = config.load_funnel(slug)
    event = {
        "id": "evt_" + intent, "type": "payment_intent.succeeded",
        "created": 1700000000, "livemode": False,
        "data": {"object": {
            "id": intent, "object": "payment_intent", "livemode": False,
            "amount": cfg["pricing"]["amount_cents"],
            "amount_received": cfg["pricing"]["amount_cents"],
            "currency": cfg["pricing"]["currency"],
            "latest_charge": {"billing_details": {
                "email": EMAIL, "address": {"country": country}}},
            "metadata": {"funnel": slug, "session_id": SESSION,
                         "result_style": cfg["styles"][0]["id"]},
        }},
    }
    payload = json.dumps(event)
    stamp = int(time.time())
    mac = hmac.new(SECRET.encode(), ("%d.%s" % (stamp, payload)).encode(),
                   hashlib.sha256).hexdigest()
    with app.test_client() as client:
        return client.post(
            "/api/stripe/webhook", data=payload,
            headers={"Stripe-Signature": "t=%d,v1=%s" % (stamp, mac),
                     "Content-Type": "application/json"})


class Rig(Db):
    def __enter__(self):
        Db.__enter__(self)
        self.started = []
        self.saved = (config.STRIPE_WEBHOOK_SECRET,
                      config.STRIPE_TEST_WEBHOOK_SECRET,
                      reports.start_report, reports.send_report_email)
        config.STRIPE_WEBHOOK_SECRET = SECRET
        config.STRIPE_TEST_WEBHOOK_SECRET = ""
        reports.start_report = (lambda pid, slug, *a, **kw:
                                self.started.append((pid, slug)))
        reports.send_report_email = lambda *a, **kw: None
        return self

    def __exit__(self, *exc):
        (config.STRIPE_WEBHOOK_SECRET, config.STRIPE_TEST_WEBHOOK_SECRET,
         reports.start_report, reports.send_report_email) = self.saved
        Db.__exit__(self, *exc)


def purchase_rows(db):
    return [p for q, p in db.sql if q == payments.INSERT_PURCHASE_SQL]


with Rig() as rig:
    res = webhook("iq", "pi_iq0001", country="RO")
    check("/iq: the webhook answers ok",
          res.status_code == 200 and res.get_json() == {"status": "ok"},
          [res.status_code, res.get_json()])
    check("  one purchase row, then one activity row, kind purchase, RO",
          len(purchase_rows(rig)) == 1
          and [r for r in rig.rows if r["kind"] == "purchase"]
          == [{"funnel": "iq", "kind": "purchase", "country": "RO",
               "score": None, "session_key": None, "at": rig.now}],
          rig.rows)
    order = [q for q, _ in rig.sql]
    check("  and the activity row comes after the purchase row",
          order.index(activity.INSERT_PURCHASE_SQL)
          > order.index(payments.INSERT_PURCHASE_SQL))
    check("  no address reaches the activity statement",
          EMAIL not in json.dumps([p for q, p in rig.sql
                                   if q == activity.INSERT_PURCHASE_SQL]))
    check("  the report was started as before", len(rig.started) == 1)

for slug in ("brain", "kitchen"):
    with Rig() as rig:
        res = webhook(slug, "pi_%s0001" % slug)
        check("/%s: ok, its purchase row, and no activity statement" % slug,
              res.status_code == 200 and len(purchase_rows(rig)) == 1
              and not [q for q, _ in rig.sql if "activity" in q]
              and not rig.rows, [res.status_code, rig.rows])

with Rig() as rig:
    rig.raise_on = "INSERT INTO activity"
    before = len(catch.lines)
    res = webhook("iq", "pi_iq0002")
    check("/iq with the activity insert raising: still ok",
          res.status_code == 200 and res.get_json() == {"status": "ok"},
          [res.status_code, res.get_json()])
    check("  the purchase row and the report are untouched",
          len(purchase_rows(rig)) == 1 and len(rig.started) == 1)
    check("  one line about it, naming nothing",
          "activity purchase insert failed" in catch.lines[before:]
          and not [ln for ln in catch.lines[before:] if EMAIL in ln])

saved = activity.record_purchase


def explode(*a, **kw):
    raise RuntimeError("record_purchase itself raised")


activity.record_purchase = explode
try:
    with Rig() as rig:
        res = webhook("iq", "pi_iq0003")
        check("even record_purchase raising cannot reach the webhook",
              res.status_code == 200 and res.get_json() == {"status": "ok"}
              and len(rig.started) == 1, [res.status_code, res.get_json()])
finally:
    activity.record_purchase = saved

print("\n--- the module's own boundaries ---")
SRC = open(os.path.join(REPO, "activity.py"), encoding="utf-8").read()
PAY = open(os.path.join(REPO, "payments.py"), encoding="utf-8").read()
APP = open(os.path.join(REPO, "app.py"), encoding="utf-8").read()
check("activity.py imports nothing from tracking.py",
      "tracking" not in re.sub(r'"""[\s\S]*?"""|#.*', "", SRC))
check("it never reads an IP, a User-Agent or an email",
      not re.search(r"remote_addr|User-Agent|CF-Connecting-IP|X-Forwarded"
                    r"|email", re.sub(r'"""[\s\S]*?"""|#.*', "", SRC)))
check("payments.py calls it once, inside a try, after the paid row",
      PAY.count("activity.record_purchase(") == 1
      and re.search(r"try:\n\s+import activity\n\s+activity\.record_purchase"
                    r"\(slug, address\.get\(\"country\"\)\)\n\s+except "
                    r"Exception:\n\s+pass", PAY)
      and PAY.index("activity.record_purchase(")
      > PAY.index('log.info("purchase %s recorded for funnel %s"'))
check("app.py registers the blueprint",
      "from activity import bp as activity_bp" in APP
      and "app.register_blueprint(activity_bp)" in APP)
MIG = open(os.path.join(REPO, "schema_migrations.sql"),
           encoding="utf-8").read()
block = MIG[MIG.index("CREATE TABLE IF NOT EXISTS activity"):]
check("the migration is appended, IF NOT EXISTS, with the funnel/time index",
      MIG.rstrip().endswith(");")
      and "kind ENUM('result', 'purchase') NOT NULL" in block
      and "country CHAR(2) NULL" in block and "score SMALLINT NULL" in block
      and "INDEX idx_funnel_time (funnel, created_at)" in block
      and not re.search(r"\bip\b|user_agent|email", block, re.I))

print("\n%d checks, %d failed" % (checks[0], len(fails)))
for line in fails:
    print("  FAIL " + line[:420])
sys.exit(1 if fails else 0)
