-- Incremental schema changes, applied by hand on the server.
-- schema.sql stays as the from-scratch definition; this file is the history
-- of everything applied on top of it. Append, never rewrite.
--
-- Apply with: mysql -h <host> -u <user> -p <db> < schema_migrations.sql

-- 2026-08-09 — Phase 1b
-- /api/report looks a purchase up by its Stripe checkout session id on every
-- poll; without this the lookup is a full table scan.
ALTER TABLE purchases ADD INDEX idx_checkout_session (checkout_session);

-- 2026-08-09 — Phase 2c.5
-- Per-style report sections that are the same for every buyer of a style, so
-- they are generated once and read from here on every later purchase. The
-- unique key is what makes the write idempotent under concurrent first
-- purchases of the same style.
CREATE TABLE style_sections (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  funnel VARCHAR(32) NOT NULL,
  style_id VARCHAR(64) NOT NULL,
  section_id VARCHAR(32) NOT NULL,
  content JSON NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_style_section (funnel, style_id, section_id)
);

-- 2026-08-14 — visualizer
-- One row per purchase that has uploaded a photo. It is the state machine the
-- status endpoint reads and, more importantly, the thing that stops a buyer
-- being given more image generations than they paid for: `generations` is
-- incremented under a conditional UPDATE, so two taps arriving together can
-- only ever claim one slot between them.
--
-- `generations` counts credits actually spent — an attempt that never got an
-- image back gives its credit back, because nothing was billed for it.
-- `attempts` only ever rises, and is the ceiling that stops a purchase whose
-- generation fails every time from retrying without end.
--
-- The images themselves are files, not columns: they are megabytes each, they
-- are read by a route that streams them, and a mysqldump of this table should
-- stay small enough to be a backup rather than an archive.
CREATE TABLE visualizations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  purchase_id BIGINT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
              ON UPDATE CURRENT_TIMESTAMP,
  status VARCHAR(16) NOT NULL DEFAULT 'uploaded',
  generations TINYINT NOT NULL DEFAULT 0,
  attempts TINYINT NOT NULL DEFAULT 0,
  result_n TINYINT NULL,
  started_at DATETIME NULL,
  error VARCHAR(32) NULL,
  UNIQUE KEY uq_visualization_purchase (purchase_id),
  FOREIGN KEY (purchase_id) REFERENCES purchases(id)
);

-- 2026-08-26 — Meta match enrichment
-- What the browser knew at the moment it asked for a checkout session, held
-- until the webhook can use it. The server-side Purchase event fires from
-- Stripe's request, not the buyer's, so by then the buyer's IP and
-- User-Agent are gone — and those are two of the identifiers Meta matches a
-- conversion on. Captured at /api/checkout, read once, then swept.
--
-- Deliberately NOT Stripe metadata, which is where the click ids ride. Stripe
-- documents metadata as the wrong place for personal data, and an IP address
-- is personal data; metadata is also permanent, dashboard-visible and
-- exportable, where this table has a retention window and a sweeper.
--
-- Deliberately NOT the events table either. tracking.py stores two enum words
-- about the device and says, in as many words, that the raw User-Agent and
-- the IP are stored nowhere. That rule is about the analytics history, which
-- is kept forever and read by people; this row exists for minutes, is read
-- once by a machine, and is deleted. Keeping it in its own table rather than
-- widening `events` is what keeps that rule true.
--
-- Keyed on the session id because that is what already travels to the webhook
-- in Stripe metadata. One row per session; a second checkout attempt from the
-- same session overwrites it, which is what you want — the latest attempt is
-- the one that paid.
--
-- Sweep with scripts/cleanup_context.py (cron, daily). Nothing here is worth
-- keeping past the webhook it was captured for.
CREATE TABLE checkout_context (
  session_id CHAR(36) NOT NULL PRIMARY KEY,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  client_ip VARCHAR(45) NULL,
  client_ua VARCHAR(400) NULL,
  INDEX idx_context_created (created_at)
);

-- 2026-08-29 — per-funnel Stripe mode override
--
-- MUST BE APPLIED BY HAND BEFORE THE DEPLOY THAT SHIPS IT.
--
-- Until it is, there are no overrides and every funnel transacts on exactly
-- the mode its config names — which is what it does today. payments.py treats
-- a missing table as "no rows", logs one line about it and carries on, so a
-- deploy that lands ahead of the migration does not take checkout down. It
-- does mean the admin toggle page will refuse to save anything, and say why.
--
-- One row per funnel, and only for a funnel somebody has actually overridden:
-- the absence of a row is the normal state and means "use the config".
--
-- The mode is an ENUM rather than a VARCHAR because there are two of them and
-- there will always be two: they are the two Stripe key sets, not a taxonomy.
-- A typo in an UPDATE is then an error rather than a funnel that quietly
-- transacts on neither.
--
-- `changed_by` is a label for a human reading the row later — 'admin-page',
-- or whatever a console does. It is deliberately not a user id, an email or an
-- address: this table records which switch was flipped, not who was holding
-- the phone.
CREATE TABLE funnel_mode_overrides (
  funnel VARCHAR(32) NOT NULL PRIMARY KEY,
  mode ENUM('live','test') NOT NULL,
  changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
              ON UPDATE CURRENT_TIMESTAMP,
  changed_by VARCHAR(64) NULL
);

-- 2026-09-12 — the funnel factory's generation queue
--
-- MUST BE APPLIED BY HAND BEFORE THE DEPLOY THAT SHIPS /go.
--
-- Until it is, /go still redirects exactly as designed — the write is inside
-- a try/except and a missing table costs one warning line per miss and
-- nothing else. What is lost meanwhile is the count.
--
-- One row per (vertical, language) somebody asked for through /go and did
-- not get: the language was not generated yet, or the vertical does not
-- exist at all. `hits` counts the asks, `first_seen` / `last_seen` bracket
-- them, and `status` is what the batch on the server sets as it works the
-- queue — 'new' until somebody looks, 'generating' while make_funnel.py
-- runs, 'live' once the file is on disk, 'rejected' for a pair that will
-- never be made. Two short lowercase tokens and a count: nothing here is
-- about a person.
CREATE TABLE IF NOT EXISTS gen_queue (
  id INT AUTO_INCREMENT PRIMARY KEY,
  vertical VARCHAR(24) NOT NULL,
  lang VARCHAR(24) NOT NULL,
  first_seen DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  hits INT NOT NULL DEFAULT 1,
  status ENUM('new','generating','live','rejected') NOT NULL DEFAULT 'new',
  UNIQUE KEY uq_vertical_lang (vertical, lang)
);

-- 2026-09-17 — the email gate's leads
--
-- MUST BE APPLIED BY HAND BEFORE THE DEPLOY THAT SHIPS /api/lead.
--
-- One row per address per funnel: the reader who traded an email for the
-- report on a funnel that carries a `lead_gate` block instead of a price.
-- `style_key` and `scores_json` are what the report is written from, later
-- and off the request, by scripts/send_lead_reports.py; `report_sent_at` is
-- that script's claim and its receipt, NULL until the mail has gone.
-- `marketing_opt_in` is the unchecked box under the form, and it is the only
-- thing here that says anything about consent beyond the report itself.
-- The unique key is what makes a second submit idempotent: the row stands,
-- nothing is re-sent, and the reader is redirected exactly as the first time.
-- An address is the one piece of PII this schema holds; it is never written
-- to a log line, and purchases stay in their own table, untouched.
CREATE TABLE IF NOT EXISTS leads (
  id INT AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(320) NOT NULL,
  funnel VARCHAR(32) NOT NULL,
  lang VARCHAR(8) NOT NULL,
  style_key VARCHAR(64),
  scores_json TEXT,
  subid VARCHAR(128),
  session_id VARCHAR(64),
  marketing_opt_in TINYINT(1) DEFAULT 0,
  report_sent_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_lead (email, funnel)
);

-- 2026-09-18 — the leads index the dashboard reads through
--
-- MUST BE APPLIED BY HAND BEFORE THE DEPLOY THAT SHIPS /admin/leads.
--
-- Every filter the leads page offers is on funnel, lang and created_at, in
-- that order: a vertical is `funnel = v OR funnel LIKE 'v-%'`, a market is
-- `lang = x`, and the page and the summary are ordered and bounded by
-- created_at. One index in that order serves all three and the newest-first
-- page. Without it the page still answers — it reads the table.
ALTER TABLE leads ADD INDEX idx_leads_funnel_lang_created (funnel, lang, created_at);

-- 2026-11-10 — the Loan Options funnel's answers
--
-- MUST BE APPLIED BY HAND BEFORE THE DEPLOY THAT SHIPS /loans.
--
-- One row per browser session that reached the end of the /loans questions:
-- the amount and the five closed answers, each a short token loans.py checks
-- against a set it enumerates, plus the same five attribution columns
-- `events` carries. The unique key on session_id is what makes a second
-- submit an overwrite: a visitor who edits an answer changes their row, and
-- `updated_at` says when.
--
-- This table holds no contact or identity data, by design: no name, email,
-- phone, address, date of birth, SSN, bank detail, IP address or User-Agent,
-- and no free text. The session id is a random UUID made in the browser and
-- kept for the tab's lifetime.
--
-- If the deploy lands first anyway, /api/loans/lead answers 500 until this
-- is applied and the page carries on without it; the events are unaffected.
CREATE TABLE loan_leads (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  session_id CHAR(36) NOT NULL,
  amount_usd SMALLINT UNSIGNED NOT NULL,
  purpose VARCHAR(16) NOT NULL,
  employment VARCHAR(16) NOT NULL,
  income_band VARCHAR(16) NOT NULL,
  credit_band VARCHAR(16) NOT NULL,
  state CHAR(2) NOT NULL,
  subid VARCHAR(128) NULL, utm_source VARCHAR(64) NULL,
  utm_campaign VARCHAR(128) NULL, utm_content VARCHAR(128) NULL,
  utm_term VARCHAR(128) NULL,
  UNIQUE KEY uq_loan_lead_session (session_id),
  INDEX idx_loan_lead_created (created_at)
);

-- Whether a purchase was a live payment, by Stripe's own word.
--
-- An in-page payment leaves only a `pi_` on the row, and a `pi_` looks the
-- same in both modes, so until now nothing on a purchase said whether real
-- money moved. payments.py writes this at the moment the webhook confirms
-- the purchase, from the event's `livemode`: 1 for a live payment, 0 for a
-- test one. NULL is every row written before this column existed, and a row
-- whose event did not say; NULL is read as "not live".
--
-- It gates one thing: the Meta Purchase, browser and server, for a funnel
-- with a `pixel` block of its own. Nothing else reads it, no existing row is
-- rewritten, and there is no backfill.
--
-- Safe in either order with the deploy: without the column the purchase is
-- still recorded and the report still delivered; only that Purchase event
-- waits for it.
ALTER TABLE purchases ADD COLUMN livemode TINYINT(1) NULL;

-- The live activity ticker on /iq's result page (activity.py).
--
-- One row per finished result and one per paid purchase, on a funnel whose
-- config carries an `iq_score` block. Every line the ticker shows is a row
-- here: there is no seed and no padding. What a row holds is deliberately
-- thin — the funnel, which of the two happened, a country code from
-- Cloudflare's CF-IPCountry header and, for a result, the score. No IP, no
-- User-Agent, no email, no session id.
--
-- `session_key` is a truncated SHA-256 of the engine's session id, written
-- on results only and read only by the insert's own ten-minute dedup. It is
-- never returned by any route.
--
-- Safe in either order with the deploy: until this is applied, a result
-- page's POST answers 204 and writes nothing, the feed answers an empty
-- list, and the webhook's one call into activity.py swallows the error.
--
-- Apply on the server:
--   mysql -u <user> -p <database> -e "$(sed -n '/^CREATE TABLE IF NOT EXISTS activity/,/^);/p' ~/mazzin/schema_migrations.sql)"
CREATE TABLE IF NOT EXISTS activity (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  funnel VARCHAR(32) NOT NULL,
  kind ENUM('result', 'purchase') NOT NULL,
  country CHAR(2) NULL,
  score SMALLINT NULL,
  session_key CHAR(32) NULL,
  INDEX idx_funnel_time (funnel, created_at),
  INDEX idx_session_time (session_key, created_at)
);
