# Mazzin — repo guide

Mobile-only swipe-quiz funnel platform. User taps through image pairs, gets a
free style result, sees a partially-locked report, hits a paywall.

## Architecture

**Static-first. Flask is an API, not a page renderer.**

- The funnel page (HTML, CSS, JS, funnel config JSON) is served straight from
  `/static/` by the web server / Cloudflare. No Flask worker is involved.
- Flask handles exactly three things: `/api/*`, `/health`, and the `/<slug>`
  route that hands back `static/funnel.html` with a cache header. (`/loans`
  is the same idea for a page that is not a swipe quiz: `static/loans.html`,
  its own CSS and JS, no `engine.js`.)
- `funnels/*.json` is the source of truth for funnel content. `deploy.sh`
  copies it to `static/funnels/` so the browser can fetch it from the CDN.
  Never edit `static/funnels/` by hand.
- No frontend framework, no build step. One IIFE in `engine.js`.

## Module ownership

| File | Owns | Never does |
|---|---|---|
| `app.py` | Routing, blueprint registration, `/health` | Business logic, DB queries beyond `SELECT 1` |
| `config.py` | Env vars, paths, `load_funnel()`, slug validation | DB, Stripe calls |
| `database.py` | MySQL (PyMySQL) connections, `execute` / `execute_rowcount` / `query_all` / `query_one` | Query construction for callers, ORM anything |
| `tracking.py` | `POST /api/track` — validate + one INSERT | Reads, joins, anything slow |
| `router.py` | `GET /go` — vertical + language → slug, the two fallback tiers, the one `gen_queue` upsert | Rendering, LLM calls, anything slower than a redirect |
| `leads.py` | `POST /api/lead` — the email gate: validate, one `leads` INSERT (a duplicate is the same success), one server-side event, the article redirect | Building the report, sending the mail, logging an address, touching a purchase |
| `loans.py` | `/api/loans/*` — the Loan Options funnel's API: validate + one write each (the `loan_leads` upsert, one `events` row with `funnel = 'loans'`) | Reads, PII (no contact or identity field, no IP, no User-Agent, no free text), anything slow |
| `rsoc.py` | The RSOC quiz engine's server half: a static `GET /<slug>` rule per `funnels/rsoc/*.json` (read at start-up, so it wins over `/<slug>` the way `/loans` does; a config named after a funnel, `/loans` or a page is skipped), serving `static/rsoc.html` with the slug written in; `POST /api/rsoc/<slug>/event` — `/api/loans/event`'s vocabulary and validation (`funnel_start`; `swipe` with the step's 1-based number in the integer `step` column, 1..the quiz's step count; `result_view`; `offer_tap` with `slot` = an article key), `tracking.INSERT_SQL` with `funnel` = the slug, a 4 KB body cap | Reads, PII, answers in an event, accepting `fbclid`/`ad_id`/`asid`, logging a body, anything slow |
| `payments.py` | `POST /api/checkout`, `POST /api/stripe/webhook`, `GET /api/report`, `effective_mode()` and the mode-override table, `GET /api/pixel-config` and the Meta Conversions API calls, `funnel_pixel()` — which pixel a funnel's events go to when its config has a `pixel` block | Trusting a client-supplied amount, report copy, deciding a mode anywhere but `effective_mode()`, sending a funnel's own-pixel event with the default pixel's token, logging a token |
| `reports.py` | `generate_report()` — builds and stores report content | HTTP routes, Stripe calls |
| `visualizer.py` | `/api/visualizer/*` — photo intake, EXIF stripping, the image-edit call, generation credits | Running on an unpaid purchase, writing under `static/`, putting a photo in a log line |
| `admin.py` | `/admin` + `/admin/api/*` — login, session, rate limit, page rendering, the Stripe mode switch | Holding SQL of its own; writing anything but a mode override |
| `analytics.py` | Read-only aggregate SQL over `events` / `purchases` / `leads`, shared by the dashboard and the console scripts | Any statement that is not a SELECT |
| `templates/admin/` | The dashboard's markup and its inline CSS | Living under `static/`, where it would be public |
| `schema.sql` | Table definitions (from scratch) | Being edited after a migration ships |
| `schema_migrations.sql` | Append-only `ALTER`s applied on top of `schema.sql` | Being rewritten or reordered |
| `funnels/*.json` | Funnel content, styles, pricing, copy; a `report_profile` block where the funnel is factory-made | — |
| `scripts/make_funnel.py` / `scripts/locales.json` | Localized funnels from a master (see `docs/funnel-factory.md`) | Being run by a deploy or a test with a real key |
| `scripts/set_gate.py` / `scripts/lead_gate.json` | Writing a language's email gate into a funnel on disk, byte-frozen otherwise | A model call, generating a funnel |
| `scripts/send_lead_reports.py` | Mailing each lead's report from the warmed cache and the stubs, off the request, by cron | A model call, printing an address |
| `scripts/set_price.py` | Re-pricing a funnel that is on disk from `scripts/locales.json`, byte-frozen otherwise; the price test's tool | A model call, a database, generating a funnel that is not there |
| `scripts/galleries/*.json` / `scripts/make_gallery.py` | A vertical's image spec, and drawing it on the server | Committing the images |
| `static/js/engine.js` | Swipe UX, scoring, screens, tracking calls, checkout redirect + report polling | Holding payment state it can't prove |
| `static/css/mazzin.css` | Mobile portrait styling | Desktop layout |
| `static/loans.html` / `static/css/loans.css` / `static/js/loans.js` | The Loan Options funnel at `/loans`: its one page, its styles, its script, the `ARTICLES` map of partner article links (zeraviso.com Campaign Links, each exactly `https://www.zeraviso.com/dsr?cl=<token>` — `LINK_RE`), and the click identifiers (`fbclid`, `ad_id`, `asid`) held in sessionStorage and appended after `&` to those links, the `cl` token untouched. `/loans` does not use `engine.js`, `mazzin.css` or a `funnels/*.json`. `loans.js` also holds the article partner's Meta pixel (one `PIXEL_ID` constant, browser only): PageView on load (standard), then two custom events so nothing counts with the partner's own: QuizComplete once a session on the summary, ArticleTap on an article tap | Collecting anything but the six closed answers; an unlabelled partner link; a link with no destination or with no `fbclid` to carry; a link of any other shape (another host, a second parameter, a `#`); sending a click identifier to `/api/loans/*`; sending ViewContent or Purchase (the partner's article page owns them), or any standard event but PageView; reading `/api/pixel-config`; putting an answer, the session id or a click identifier on a pixel event; loading anything from an origin other than `connect.facebook.net` |
| `static/rsoc.html` / `static/css/rsoc.css` / `static/js/rsoc_quiz.js` | The RSOC quiz page for every `funnels/rsoc/*.json`: one shell, /loans's stylesheet rule for rule, and one script that fetches `/static/funnels/rsoc/<slug>.json` and draws everything from it — steps, rows, copy — with a generic row resolver over `rules.rows`. Tracking, the `fbclid`/`ad_id`/`asid` passthrough (`mazzin_pass_<slug>`) and the partner pixel behave as /loans does, reimplemented here | Copy, article keys or rules in the script; importing or editing a loans file; ViewContent or Purchase; a click identifier sent to our server or put on a pixel event; loading anything from an origin other than `connect.facebook.net` |
| `funnels/rsoc/*.json` (+ `static/funnels/rsoc/`) | One RSOC quiz each: slug, copy, steps, state select, articles (each `link` a bare https Campaign Link with no query string — the engine appends `fbclid`/`ad_id`/`asid`; an empty `link` is a muted pre-feed row), `rules.rows`, result copy, footer, the pixel id and its two event names, the banned-word list. The `static/` copy is committed byte for byte (deploy.sh copies only top-level `funnels/*.json`) | Banned words in the copy; a dollar amount outside the income tiles |
| `tests/test_rsoc*.py` | `test_rsoc.py` (config, every answer combination through the real resolver, banned-word scan of config and drawn page, routes, event endpoint), `test_rsoc_walk.py` (browser: views, events, passthrough, pre-feed, 390/360), `test_rsoc_pixel.py` (the three pixel events and nothing else) | Talking to a database or Meta |
| `deploy.sh` / `rollback.sh` | Server deploy + recovery | Being run from anywhere but the server |
| `tests/` | Every suite, plus `run.sh` | Talking to a real database, Stripe or OpenAI |

## Rules

1. **Never edit files on the server.** Change code here, push, run `deploy.sh`.
2. **Deploy via `deploy.sh` only.** No manual `git pull` on the server, no
   hand-editing `static/funnels/`.
3. **Money is `decimal.Decimal` in Python and integer cents in MySQL.**
   Never `float`, never store a formatted string.
4. **A funnel's Stripe mode is whatever `payments.effective_mode()` says.**
   An override row beats the config; nothing else decides, and nothing caches
   the answer past the request that asked. A funnel that is live at checkout
   and test at the webhook takes a real card and never records the sale.
5. **The Stripe webhook is the source of truth for purchases.** A client-side
   "payment succeeded" is a hint, not a fact. `purchase` is never an accepted
   value on `/api/track`.
6. **Purchase rows are never deleted.** Correct with a status change, not a
   `DELETE`.
7. **No PII in logs.** No emails, no session payloads, no raw request bodies.
   `/api/track` returns a bare 400 on bad input and logs nothing about it.
   A lead's address lives in `leads` and in the mail it is sent; a log line
   names the lead by id.
8. **Mobile portrait only.** Desktop layout is not a goal.
9. **`schema.sql` is history, not a worksheet.** Schema changes go into
   `schema_migrations.sql` as appended `ALTER` statements and are applied by
   hand on the server.
10. **The admin dashboard reads, with exactly one exception, and never lives
   in `static/`.** Its pages are rendered behind the session check and
   answered `private, no-store`; its credentials are a username and a password
   *hash* in `.env`, never in the database and never in git. Missing
   credentials are a 503, not an open door. The one write is
   `POST /admin/modes`, which sets or clears a funnel's Stripe mode override
   and nothing else — it is named in `admin.WRITE_ENDPOINTS`, it holds no SQL
   of its own, and the suite asserts that every other admin route issues
   nothing but SELECTs.
11. **Uploaded photographs never touch `static/`.** They are somebody's home.
    They live under `VISUALIZER_DIR`, are stripped of every EXIF tag on the way
    in, and are readable only through `/api/visualizer/image`, which checks the
    purchase token and answers `private, no-store`.
12. **A generation is only ever spent on a paid purchase.** The credit is
    claimed by a conditional `UPDATE`, not by reading a count and then writing
    one, and it is given back when no image was produced.

## Environment

- **Python 3.13.**
- **Server virtualenv is `mazzin`** at `/home/FarvaGO/.virtualenvs/mazzin`.
  Every `pip install` on the server happens inside it — never system-wide,
  never in another virtualenv.
- **DB driver is PyMySQL.** `mysql-connector-python` is gone; do not
  reintroduce it.
- Stripe runs in **test mode**. Keys live in `.env` and are never hardcoded
  or committed. A funnel carrying `"stripe_mode": "test"` transacts on the
  `STRIPE_TEST_*` key set instead; without those keys it refuses checkout
  rather than falling back to the live one.
- The visualizer needs `OPENAI_API_KEY`. Empty is a kill switch, not an error:
  generation reports itself unavailable and everything else still works.

## Local check

```bash
python3 -c "from app import app; print(app.url_map)"
```

`/health` needs a real database; the funnel page does not.

## Tests

The suites live in `tests/` and are run with `tests/run.sh`, from any
directory, optionally filtered by name (`tests/run.sh viz`).

They need no database, no network and no Stripe or OpenAI key: every external
call is monkeypatched and every fixture is built on the fly. Pass and fail are
decided by each suite's exit code, never by reading its output — a traceback in
the log can be the thing under test.
