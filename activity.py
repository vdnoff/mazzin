"""The live activity ticker: somebody somewhere just finished, or just paid.

A funnel whose config carries an `iq_score` block shows a one-line ticker at
the top of its result page — "Someone in Romania just scored IQ 122 · 38s
ago". Every line on it is a row in `activity`, written by a real result page
or by the Stripe webhook. There is no seed, no padding and no invented row:
an empty table is an empty ticker, and the page draws nothing at all.

What a row holds is deliberately thin: the funnel, which of two things
happened, a country code and a score. No IP, no User-Agent, no email, no
session id. The one thing that has to recognise a session — the ten-minute
dedup on results — keys on a one-way hash of the id the engine already sends
on every /api/track call, kept in its own column and never returned.

Three routes:

  POST /api/activity           {funnel, score, session_id} → kind 'result'
  GET  /api/activity/recent    ?f=<slug> → the last day, newest first
  record_purchase(funnel, cc)  called once by the Stripe webhook

The POST answers 204 whatever happened, accepted or not, so the endpoint is
no oracle for which funnels, scores or sessions it would take. The GET is the
one read here and it is two statements against one index; the edge holds the
answer for fifteen seconds so a burst of result pages costs one query.

Apply on the server, once, before or after the deploy — until it is
applied a result's POST is a 204 that writes nothing and the feed is empty.
The block is the `activity` one at the tail of schema_migrations.sql:

    mysql -u <user> -p <database> -e "$(sed -n \
      '/^CREATE TABLE IF NOT EXISTS activity/,/^);/p' \
      ~/mazzin/schema_migrations.sql)"
"""

import hashlib
import logging
import re

from flask import Blueprint, jsonify, request

import config
import database

log = logging.getLogger(__name__)

bp = Blueprint("activity", __name__)

# The engine's own session id: a v4-shaped UUID made in the browser. The same
# shape tracking.py accepts, restated rather than imported — this module
# imports nothing from tracking.py.
UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)

# Cloudflare's two-letter answer. "XX" is its word for "no idea" and "T1" for
# a Tor exit; neither is a country, and a ticker naming either would be
# printing a placeholder as if it were a place.
COUNTRY_RE = re.compile(r"^[A-Z]{2}$")
NOT_COUNTRIES = frozenset(("XX", "T1"))

# One result per session per this long. A reload of the result page, a back
# and forward, a second tab on the same session: one row, not five.
DEDUP_MINUTES = 10

# The window and the page size the ticker reads. A day is long enough that a
# quiet funnel still has something true to say; twenty-four lines at one every
# 3.5 s is well over a minute of rotation before the first one comes round.
RECENT_HOURS = 24
RECENT_LIMIT = 24

# Long enough for the edge to absorb a burst of result pages, short enough
# that "38s ago" is never more than fifteen seconds stale.
RECENT_MAX_AGE = 15

# The body is three short fields. Anything much larger is not this client.
MAX_BODY = 4096

KINDS = ("result", "purchase")

# The dedup lives in the statement, not in a read followed by a write: the
# row goes in only if this session has no result in the last ten minutes, and
# the database is asked that in the same breath it is asked to insert. Two
# workers handling the same session cannot both see "none" and both write,
# except in the same instant — and the only client is one beacon a page.
INSERT_RESULT_SQL = (
    "INSERT INTO activity (created_at, funnel, kind, country, score, "
    " session_key) "
    "SELECT UTC_TIMESTAMP(), %s, 'result', %s, %s, %s FROM DUAL "
    "WHERE NOT EXISTS ("
    " SELECT 1 FROM activity "
    " WHERE session_key = %s AND kind = 'result' "
    " AND created_at > UTC_TIMESTAMP() - INTERVAL " + str(DEDUP_MINUTES)
    + " MINUTE)"
)

INSERT_PURCHASE_SQL = (
    "INSERT INTO activity (created_at, funnel, kind, country, score) "
    "VALUES (UTC_TIMESTAMP(), %s, 'purchase', %s, NULL)"
)

# One indexed range read on (funnel, created_at), newest first.
RECENT_SQL = (
    "SELECT kind, country, score, "
    " TIMESTAMPDIFF(SECOND, created_at, UTC_TIMESTAMP()) AS ago "
    "FROM activity "
    "WHERE funnel = %s "
    " AND created_at >= UTC_TIMESTAMP() - INTERVAL " + str(RECENT_HOURS)
    + " HOUR "
    "ORDER BY created_at DESC, id DESC "
    "LIMIT " + str(RECENT_LIMIT)
)

# Results since midnight UTC, on the same index.
TODAY_SQL = (
    "SELECT COUNT(*) AS n FROM activity "
    "WHERE funnel = %s AND created_at >= UTC_DATE() AND kind = 'result'"
)


def score_rule(slug):
    """The funnel's `iq_score` block, or None for every other funnel."""
    if not config.funnel_exists(slug):
        return None
    try:
        cfg = config.load_funnel(slug)
    except (KeyError, ValueError, OSError):
        return None
    block = cfg.get("iq_score")
    if not isinstance(block, dict):
        return None
    if not all(isinstance(block.get(k), (int, float))
               and not isinstance(block.get(k), bool)
               for k in ("min", "max")):
        return None
    return block


def country_of(value):
    """A two-letter country code from Cloudflare's header, or None."""
    if not isinstance(value, str):
        return None
    code = value.strip().upper()
    if not COUNTRY_RE.match(code) or code in NOT_COUNTRIES:
        return None
    return code


def session_key(session_id):
    """A one-way key for the dedup. The id itself is never stored here."""
    raw = ("activity:" + session_id.lower()).encode("ascii")
    return hashlib.sha256(raw).hexdigest()[:32]


def _clean_score(value, rule):
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("score")
    if not rule["min"] <= value <= rule["max"]:
        raise ValueError("score")
    return value


@bp.post("/api/activity")
def post_activity():
    """One finished result. 204 either way, and nothing logged about why."""
    if (request.content_length or 0) > MAX_BODY:
        return "", 204
    body = request.get_json(silent=True, force=True)
    if not isinstance(body, dict):
        return "", 204
    funnel = body.get("funnel")
    rule = score_rule(funnel)
    if rule is None:
        return "", 204
    session_id = body.get("session_id")
    if not isinstance(session_id, str) or not UUID_RE.match(session_id):
        return "", 204
    try:
        score = _clean_score(body.get("score"), rule)
    except ValueError:
        return "", 204
    key = session_key(session_id)
    country = country_of(request.headers.get("CF-IPCountry"))
    try:
        database.execute(INSERT_RESULT_SQL,
                         (funnel, country, score, key, key))
    except Exception:
        # The fact, never the body: no score, no session, no country.
        log.warning("activity insert failed")
    return "", 204


def record_purchase(funnel, country):
    """One paid purchase on a funnel that shows the ticker.

    Called by the Stripe webhook after the purchase row is written. It can
    never change the webhook's answer: every failure, from a funnel with no
    ticker to a table that is not there yet, ends here.
    """
    try:
        if score_rule(funnel) is None:
            return False
        database.execute(INSERT_PURCHASE_SQL, (funnel, country_of(country)))
        return True
    except Exception:
        log.warning("activity purchase insert failed")
        return False


@bp.get("/api/activity/recent")
def recent():
    """The ticker's feed: the last day of one funnel, newest first."""
    slug = request.args.get("f", "")
    items = []
    today = 0
    if score_rule(slug) is not None:
        try:
            rows = database.query_all(RECENT_SQL, (slug,)) or []
            count = database.query_one(TODAY_SQL, (slug,)) or {}
        except Exception:
            log.warning("activity read failed")
            rows, count = [], {}
        for row in rows:
            kind = row.get("kind")
            if kind not in KINDS:
                continue
            ago = row.get("ago")
            items.append({
                "k": kind,
                "c": country_of(row.get("country")),
                "s": (int(row["score"]) if kind == "result"
                      and isinstance(row.get("score"), int) else None),
                "ago": max(0, int(ago)) if isinstance(ago, int) else 0,
            })
        n = count.get("n")
        today = int(n) if isinstance(n, int) and n > 0 else 0
    resp = jsonify({"items": items, "today": today})
    resp.headers["Cache-Control"] = "public, max-age=%d" % RECENT_MAX_AGE
    return resp
