/* The IQ funnel's result page, before and after the money.
 *
 * Same contract as static/js/result_brain.js: engine.js loads this when the
 * config names it, hands it the finished run, and the two things that must
 * not be got wrong — the withdrawal-right consent and the button that charges
 * — are engine.js's own live nodes moved into this layout, never rebuilt.
 *
 * The page argues in one scroll, top to bottom:
 *
 *   0  a ticker of real results and purchases, from /api/activity/recent
 *   1  the launch offer's clock, only while a sale is really running
 *   2  Average · YOU · Top 2% — the number held back in the middle
 *   3  "Your score is ready", and the way down to the offer
 *   4  the cognitive profile — five bars and the thinking type — free
 *   5  the score card: the curve with the reader on it, the number blurred
 *   6  what the report is, the offer applied, the summary of it
 *   7  the pay box: the total, the wallet, the button, the consent
 *   8  what each locked chapter holds, four questions, the button again
 *
 * The arithmetic is the config's. `iq_score` says the base, the points a hit
 * is worth, the floor, the ceiling, the mean and the spread; which domain a
 * step belongs to is the `<dom>_hit` tag on its right answer. Nothing here
 * holds a table of its own, so the page, the report and anybody reading the
 * config get the same number from the same run.
 */
(function () {
  "use strict";

  // The five, in the order they are drawn. Their names are the config's
  // (`iq_score.domains`), and a domain the config does not name is not drawn.
  var DOMAINS = ["mem", "log", "pat", "num", "vrb"];

  var DOMAIN_COLOR = {
    mem: "#3B7DD8", log: "#8E6FD8", pat: "#4CAF7D", num: "#F2B33D",
    vrb: "#E0744F"
  };

  var PAY_ID = "iq-pay";
  var SESSION_KEY = "mazzin_sid";     // engine.js's own; read, never written
  var STORE_KEY = "mazzin_iq_result";   // this tab's own score, for after

  // The ticker's pace, and how long its line takes to change.
  var TICK_MS = 3500;

  // The ~40 countries the traffic comes from, by name. A code that is not
  // here still gets its flag and an anonymous line — never a guessed name.
  var COUNTRY = {
    US: "the US", GB: "the UK", CA: "Canada", AU: "Australia",
    NZ: "New Zealand", IE: "Ireland", DE: "Germany", FR: "France",
    ES: "Spain", IT: "Italy", PT: "Portugal", NL: "the Netherlands",
    BE: "Belgium", AT: "Austria", CH: "Switzerland", SE: "Sweden",
    NO: "Norway", DK: "Denmark", FI: "Finland", PL: "Poland",
    CZ: "Czechia", SK: "Slovakia", HU: "Hungary", RO: "Romania",
    MD: "Moldova", BG: "Bulgaria", GR: "Greece", HR: "Croatia",
    SI: "Slovenia", RS: "Serbia", UA: "Ukraine", LT: "Lithuania",
    LV: "Latvia", EE: "Estonia", TR: "Türkiye", IL: "Israel",
    AE: "the UAE", IN: "India", PH: "the Philippines", SG: "Singapore",
    JP: "Japan", BR: "Brazil", MX: "Mexico", ZA: "South Africa"
  };

  function elm(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  var SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(name, attrs) {
    var node = document.createElementNS(SVG_NS, name);
    for (var key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key)) {
        node.setAttribute(key, String(attrs[key]));
      }
    }
    return node;
  }

  // `{token}` against a plain object; anything unanswered is left standing,
  // the way engine.js's own `fillHook` leaves it.
  function fill(text, words) {
    if (!text) return "";
    return String(text).replace(/\{(\w+)\}/g, function (whole, key) {
      return Object.prototype.hasOwnProperty.call(words || {}, key)
        ? String(words[key]) : whole;
    });
  }

  function page(ctx) {
    return ((ctx.cfg && ctx.cfg.result_copy) || {}).page || {};
  }

  function copyOf(ctx) {
    return (ctx.cfg && ctx.cfg.result_copy) || {};
  }

  function word(ctx, key, fallback) {
    var text = page(ctx)[key];
    return typeof text === "string" && text ? text : fallback;
  }

  function ruleOf(cfg) {
    var block = cfg && cfg.iq_score;
    return (block && typeof block === "object") ? block : null;
  }

  function num(value, fallback) {
    return typeof value === "number" && isFinite(value) ? value : fallback;
  }

  // --- the score -------------------------------------------------------------

  // Φ(z), the standard normal CDF, by Abramowitz & Stegun 26.2.17. Good to
  // 7.5e-8, which is far below the one-percent steps the page prints.
  function normCdf(z) {
    var t = 1 / (1 + 0.2316419 * Math.abs(z));
    var d = 0.3989422804014327 * Math.exp(-z * z / 2);
    var p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937
              + t * (-1.821255978 + t * 1.330274429))));
    return z > 0 ? 1 - p : p;
  }

  // Which domain a step scores, off the tag its right answer carries. A step
  // with no `_hit` anywhere — the agree/disagree rows, the two about-you
  // steps — scores nothing and belongs to no domain.
  function domainOfStep(step) {
    var images = ((step.pairs || [])[0] || {}).images || [];
    for (var i = 0; i < images.length; i++) {
      var tags = images[i].tags || [];
      for (var j = 0; j < tags.length; j++) {
        var m = /^([a-z]+)_hit$/.exec(tags[j]);
        if (m) return m[1];
      }
    }
    return "";
  }

  // How many steps each domain was out of, counted off the config's own steps
  // so a bar can never claim a denominator the quiz did not draw.
  function scoredPerDomain(cfg) {
    var out = {};
    ((cfg && cfg.swipe && cfg.swipe.steps) || []).forEach(function (step) {
      var dom = domainOfStep(step);
      if (dom) out[dom] = (out[dom] || 0) + 1;
    });
    return out;
  }

  function hitDomain(item) {
    var tags = (item && item.tags) || [];
    for (var i = 0; i < tags.length; i++) {
      var m = /^([a-z]+)_hit$/.exec(tags[i]);
      if (m) return m[1];
    }
    return "";
  }

  // Everything the page says about the run, computed once:
  //   hits = picks carrying a *_hit tag; iq = clamp(round(base + per_hit ×
  //   hits), min, max); pct = Φ((iq − mean) / sd); a domain's share = its
  //   hits over its scored steps.
  function scoreOf(ctx) {
    var rule = ruleOf(ctx.cfg);
    if (!rule) return null;
    var scored = scoredPerDomain(ctx.cfg);
    var counts = {};
    var hits = 0;
    var picks = ctx.picks || {};
    Object.keys(picks).forEach(function (id) {
      var dom = hitDomain(picks[id]);
      if (!dom) return;
      counts[dom] = (counts[dom] || 0) + 1;
      hits += 1;
    });
    return describe(rule, hits, counts, scored);
  }

  function describe(rule, hits, counts, scored) {
    var base = num(rule.base, 70);
    var per = num(rule.per_hit, 0);
    var lo = num(rule.min, base);
    var hi = num(rule.max, base);
    var iq = Math.max(lo, Math.min(hi, Math.round(base + per * hits)));
    var mean = num(rule.mean, 100);
    var sd = num(rule.sd, 15) || 15;
    var pct = normCdf((iq - mean) / sd);
    var domains = {};
    DOMAINS.forEach(function (key) {
      var total = scored[key] || 0;
      if (!total) return;
      var got = Math.min(total, Math.max(0, counts[key] || 0));
      domains[key] = { hits: got, scored: total, pct: got / total };
    });
    var order = DOMAINS.filter(function (k) { return domains[k]; });
    var top = "";
    var low = "";
    order.forEach(function (key) {
      if (!top || domains[key].pct > domains[top].pct) top = key;
      if (!low || domains[key].pct < domains[low].pct) low = key;
    });
    // A flat profile has no strength and no weak spot to name.
    if (top && low && domains[top].pct === domains[low].pct) {
      top = "";
      low = "";
    }
    return {
      iq: iq,
      hits: hits,
      pct: pct,
      better: Math.max(1, Math.min(99, Math.round(pct * 100))),
      mean: mean,
      sd: sd,
      domains: domains,
      top: top,
      low: low
    };
  }

  // --- the ticker --------------------------------------------------------------

  function flagOf(code) {
    if (!/^[A-Z]{2}$/.test(code || "")) return "";
    try {
      return String.fromCodePoint(0x1F1E6 + code.charCodeAt(0) - 65,
                                  0x1F1E6 + code.charCodeAt(1) - 65);
    } catch (e) {
      return "";
    }
  }

  function agoOf(seconds) {
    var s = Math.max(0, Math.round(seconds));
    if (s < 60) return s + "s";
    if (s < 3600) return Math.floor(s / 60) + "m";
    return Math.floor(s / 3600) + "h";
  }

  // One item as one line, in one of three shapes: a named country with its
  // flag, a flag alone where the name is not one this page knows, or no
  // country at all.
  function tickerLine(ctx, item, since) {
    var code = item.c || "";
    var flag = flagOf(code);
    var name = COUNTRY[code] || "";
    var shape = name && flag ? "" : (flag ? "_flag" : "_bare");
    var words = {
      flag: flag, country: name, score: item.s,
      ago: agoOf((item.ago || 0) + since)
    };
    if (item.k === "purchase") {
      return fill(word(ctx, "ticker_purchase" + shape, {
        "": "{flag} Someone in {country} just unlocked their full report",
        _flag: "{flag} Someone just unlocked their full report",
        _bare: "Someone just unlocked their full report"
      }[shape]), words);
    }
    return fill(word(ctx, "ticker_result" + shape, {
      "": "{flag} Someone in {country} just scored IQ {score} · {ago} ago",
      _flag: "{flag} Someone just scored IQ {score} · {ago} ago",
      _bare: "Someone just scored IQ {score} · {ago} ago"
    }[shape]), words);
  }

  function usable(item) {
    if (!item || (item.k !== "result" && item.k !== "purchase")) return false;
    return item.k === "purchase" || typeof item.s === "number";
  }

  function reducedMotion() {
    try {
      return window.matchMedia
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (e) {
      return false;
    }
  }

  var tickTimer = null;

  // Fetched once. Nothing is drawn until the answer is in, and an answer with
  // nothing true to say draws nothing: no placeholder, no invented row.
  function ticker(root, ctx) {
    var slug = (ctx.cfg && ctx.cfg.slug) || "";
    if (!slug || !window.fetch) return;
    var fetched = Date.now();
    window.fetch("/api/activity/recent?f=" + encodeURIComponent(slug))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (!data || root.classList.contains("is-delivered")) return;
        var items = (data.items || []).filter(usable);
        var lines;
        if (items.length) {
          lines = function (i) {
            return tickerLine(ctx, items[i % items.length],
                              (Date.now() - fetched) / 1000);
          };
        } else if (typeof data.today === "number" && data.today > 0) {
          var today = data.today === 1
            ? word(ctx, "ticker_today_one", "1 person took the test today")
            : fill(word(ctx, "ticker_today",
                        "{n} people took the test today"), { n: data.today });
          lines = function () { return today; };
        } else {
          return;
        }
        var bar = elm("div", "iq-ticker");
        bar.setAttribute("role", "status");
        bar.setAttribute("aria-live", "off");
        var current = elm("p", "iq-tick is-in", lines(0));
        bar.appendChild(current);
        root.insertBefore(bar, root.firstChild);
        if (!items.length || items.length < 2) return;
        var n = 0;
        var still = reducedMotion();
        tickTimer = window.setInterval(function () {
          if (!bar.parentNode) {
            window.clearInterval(tickTimer);
            return;
          }
          n += 1;
          var next = elm("p", "iq-tick" + (still ? " is-in" : ""), lines(n));
          var gone = current;
          bar.appendChild(next);
          if (still) {
            if (gone.parentNode) gone.parentNode.removeChild(gone);
          } else {
            // Next frame, so the entering line starts below and slides up.
            window.requestAnimationFrame(function () {
              next.classList.add("is-in");
              gone.classList.remove("is-in");
              gone.classList.add("is-out");
            });
            window.setTimeout(function () {
              if (gone.parentNode) gone.parentNode.removeChild(gone);
            }, 600);
          }
          current = next;
        }, TICK_MS);
      })
      .catch(function () { /* no ticker is the right failure */ });
  }

  function sessionId() {
    try {
      return window.sessionStorage.getItem(SESSION_KEY) || "";
    } catch (e) {
      return "";
    }
  }

  // The run's own line on everybody else's ticker. Once a page, as a beacon,
  // so it neither waits for an answer nor holds the page up. The server keeps
  // one per session per ten minutes whatever this sends.
  var reported = false;

  function reportResult(ctx, data) {
    if (reported || !data) return;
    reported = true;
    var sid = sessionId();
    if (!sid) return;
    var body = JSON.stringify({
      funnel: (ctx.cfg && ctx.cfg.slug) || "", score: data.iq, session_id: sid
    });
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/activity", body);
      } else if (window.fetch) {
        window.fetch("/api/activity", {
          method: "POST", body: body, keepalive: true,
          headers: { "Content-Type": "application/json" }
        });
      }
    } catch (e) { /* the ticker is not worth an error */ }
  }

  // --- 1) the launch offer's clock -------------------------------------------

  function leftOf(ms) {
    var m = Math.max(0, Math.floor(ms / 60000));
    return Math.floor(m / 1440) + "d " + Math.floor((m % 1440) / 60) + "h "
      + (m % 60) + "m";
  }

  var clockTimer = null;

  // Only while a sale is really running: `ctx.sale` is null otherwise, and so
  // is this bar. Ticks on the minute; at zero it goes, rather than reading
  // "0d 0h 0m" over a price that is about to change.
  function countdown(ctx) {
    var sale = ctx.sale;
    var ends = sale && Date.parse(sale.ends);
    if (!sale || !ends || ends <= Date.now() || !ctx.priceRegular) return null;
    var bar = elm("p", "iq-countdown");
    var text = word(ctx, "countdown",
                    "Launch offer: {price} instead of {regular} · ends in "
                    + "{left}");
    function paint() {
      var left = ends - Date.now();
      if (left <= 0) {
        if (bar.parentNode) bar.parentNode.removeChild(bar);
        window.clearTimeout(clockTimer);
        return;
      }
      bar.textContent = fill(text, {
        price: ctx.price, regular: ctx.priceRegular, left: leftOf(left)
      });
      clockTimer = window.setTimeout(paint, 60000 - (Date.now() % 60000)
                                     + 50);
    }
    paint();
    return bar;
  }

  // --- 2) the comparison --------------------------------------------------------

  var SILHOUETTE = "M24 6a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM8 46c0-9.4 7.2-16 "
    + "16-16s16 6.6 16 16z";

  function heroCard(cls, label, value) {
    var card = elm("div", "iq-cmp " + cls);
    card.appendChild(elm("p", "iq-cmp-label", label));
    card.appendChild(elm("p", "iq-cmp-value", value));
    return card;
  }

  function confetti() {
    var burst = elm("div", "iq-confetti");
    burst.setAttribute("aria-hidden", "true");
    for (var i = 0; i < 14; i++) {
      var bit = elm("i", "");
      bit.style.setProperty("--a", (i * (360 / 14)) + "deg");
      bit.style.setProperty("--d", (54 + (i % 3) * 16) + "px");
      bit.style.setProperty("--c", DOMAIN_COLOR[DOMAINS[i % 5]]);
      burst.appendChild(bit);
    }
    return burst;
  }

  function hero(ctx, data, open) {
    var wrap = elm("section", "iq-hero" + (open ? " is-open" : ""));
    var mean = data ? data.mean : 100;
    var sd = data ? data.sd : 15;
    wrap.appendChild(heroCard("is-avg", word(ctx, "hero_average", "Average"),
                              String(Math.round(mean))));
    var you = elm("div", "iq-cmp is-you");
    var figure = elm("span", "iq-cmp-figure");
    figure.setAttribute("aria-hidden", "true");
    var svg = svgEl("svg", { viewBox: "0 0 48 48" });
    svg.appendChild(svgEl("path", { d: SILHOUETTE }));
    figure.appendChild(svg);
    you.appendChild(figure);
    you.appendChild(elm("p", "iq-cmp-label", word(ctx, "hero_you", "YOU")));
    if (open && data) {
      you.appendChild(elm("p", "iq-cmp-value iq-you-number", String(data.iq)));
    } else {
      var hidden = elm("p", "iq-cmp-value iq-you-hidden",
                       word(ctx, "hero_hidden", "???"));
      you.appendChild(hidden);
    }
    if (!open) you.appendChild(confetti());
    wrap.appendChild(you);
    wrap.appendChild(heroCard("is-top", word(ctx, "hero_top", "Top 2%"),
                              Math.round(mean + 2 * sd) + "+"));
    return wrap;
  }

  // --- 3) the way down ---------------------------------------------------------

  function scrollToPay() {
    var box = document.getElementById(PAY_ID);
    if (!box) return;
    try {
      box.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      box.scrollIntoView();
    }
  }

  // Not a payment control and never one: it moves the page. The button that
  // takes money is engine.js's, in the pay box.
  function ready(ctx) {
    var block = elm("section", "iq-ready");
    block.appendChild(elm("h1", "iq-ready-head",
                          word(ctx, "congrats",
                               "Congratulations! Your score is ready.")));
    var button = elm("button", "iq-cta",
                     word(ctx, "cta", "Reveal my IQ score"));
    button.type = "button";
    button.addEventListener("click", function () {
      try { ctx.track("mid_cta"); } catch (e) { /* the scroll still goes */ }
      scrollToPay();
    });
    block.appendChild(button);
    return block;
  }

  // --- 4) the free profile -------------------------------------------------------

  function profile(ctx, data) {
    var rule = ruleOf(ctx.cfg) || {};
    var names = rule.domains || {};
    var section = (ctx.sections || []).filter(function (s) {
      return s.id === "profile";
    })[0];
    var block = elm("section", "iq-profile");
    block.appendChild(elm("h2", "iq-h2",
                          (section && section.title) || "Your Cognitive Profile"));
    var list = elm("ul", "iq-bars");
    DOMAINS.forEach(function (key) {
      var dom = data.domains[key];
      if (!dom || !names[key]) return;
      var row = elm("li", "iq-bar");
      row.setAttribute("data-domain", key);
      var head = elm("p", "iq-bar-head");
      head.appendChild(elm("span", "iq-bar-name", names[key]));
      if (key === data.top) {
        head.appendChild(elm("span", "iq-tag is-strength",
                             word(ctx, "strength_tag", "Your strength")));
      } else if (key === data.low) {
        head.appendChild(elm("span", "iq-tag is-grow",
                             word(ctx, "grow_tag", "Room to grow")));
      }
      head.appendChild(elm("span", "iq-bar-count",
                           dom.hits + "/" + dom.scored));
      row.appendChild(head);
      var track = elm("span", "iq-bar-track");
      var bar = elm("span", "iq-bar-fill");
      bar.style.width = (100 * dom.pct) + "%";
      bar.style.background = DOMAIN_COLOR[key];
      track.appendChild(bar);
      row.appendChild(track);
      list.appendChild(row);
    });
    block.appendChild(list);
    block.appendChild(typeCard(ctx));
    return block;
  }

  function typeCard(ctx) {
    var card = elm("div", "iq-type");
    card.appendChild(elm("p", "iq-type-kicker",
                         word(ctx, "type_kicker", "Your thinking type")));
    card.appendChild(elm("p", "iq-type-name", ctx.style.name || ""));
    if (ctx.style.blurb) card.appendChild(elm("p", "iq-type-blurb",
                                              ctx.style.blurb));
    return card;
  }

  // --- 5) the score card ------------------------------------------------------

  // The bell, mean ± 3.5 sd across the card, and the reader on it where the
  // run actually put them. The number and the percentile under it are the
  // real ones, blurred: what the report adds is the reading of them.
  function curve(data) {
    var w = 320;
    var h = 100;
    var lo = data.mean - 3.5 * data.sd;
    var span = 7 * data.sd;
    function x(v) { return (v - lo) / span * w; }
    function y(v) {
      var z = (v - data.mean) / data.sd;
      return h - 8 - (h - 24) * Math.exp(-z * z / 2);
    }
    var d = "M0 " + (h - 8);
    for (var i = 0; i <= 70; i++) {
      var v = lo + span * i / 70;
      d += " L" + x(v).toFixed(1) + " " + y(v).toFixed(1);
    }
    var svg = svgEl("svg", {
      viewBox: "0 0 " + w + " " + h, "class": "iq-curve", role: "img",
      "aria-label": "A bell curve with your position marked"
    });
    svg.appendChild(svgEl("path", { d: d + " L" + w + " " + (h - 8) + " Z",
                                    "class": "iq-curve-area" }));
    svg.appendChild(svgEl("path", { d: d, "class": "iq-curve-line" }));
    svg.appendChild(svgEl("line", { x1: 0, x2: w, y1: h - 8, y2: h - 8,
                                    "class": "iq-curve-base" }));
    var mx = x(data.iq);
    svg.appendChild(svgEl("line", {
      x1: mx, x2: mx, y1: y(data.iq), y2: h - 8, "class": "iq-curve-you"
    }));
    svg.appendChild(svgEl("circle", {
      cx: mx, cy: y(data.iq), r: 5, "class": "iq-curve-dot"
    }));
    return { svg: svg, x: mx / w };
  }

  function scoreCard(ctx, data, open) {
    var card = elm("section", "iq-score" + (open ? " is-open" : ""));
    card.appendChild(elm("p", "iq-score-title",
                         word(ctx, "score_title", "Your IQ score")));
    var drawn = curve(data);
    var plot = elm("div", "iq-plot");
    plot.appendChild(drawn.svg);
    var you = elm("span", "iq-plot-you", word(ctx, "score_you", "You"));
    you.style.left = (100 * drawn.x) + "%";
    plot.appendChild(you);
    card.appendChild(plot);
    var nums = elm("div", "iq-score-nums");
    var n = elm("p", "iq-score-n" + (open ? "" : " is-blurred"),
                String(data.iq));
    var better = elm("p", "iq-score-better" + (open ? "" : " is-blurred"),
                     fill(word(ctx, "score_better",
                               "Better than {pct}% of people"),
                          { pct: data.better }));
    if (!open) {
      n.setAttribute("aria-hidden", "true");
      better.setAttribute("aria-hidden", "true");
    }
    nums.appendChild(n);
    nums.appendChild(better);
    card.appendChild(nums);
    if (!open) {
      card.appendChild(lockBadge(copyOf(ctx).locked_note
                                 || "Unlocks with full report"));
    }
    return card;
  }

  var LOCK_PATH = "M5 8V5.5a3 3 0 0 1 6 0V8M4 8h8v6H4z";
  var CHECK_PATH = "M3.5 8.6l3.1 3.1 5.9-6.4";

  function glyph(path, cls) {
    var mark = elm("span", cls);
    mark.setAttribute("aria-hidden", "true");
    var svg = svgEl("svg", { viewBox: "0 0 16 16" });
    svg.appendChild(svgEl("path", { d: path, "stroke-linecap": "round",
                                    "stroke-linejoin": "round" }));
    mark.appendChild(svg);
    return mark;
  }

  function lockBadge(text) {
    var badge = elm("p", "iq-lock");
    badge.appendChild(glyph(LOCK_PATH, "iq-lock-mark"));
    badge.appendChild(elm("span", "", text));
    return badge;
  }

  // --- 6) what the report is ---------------------------------------------------

  function commerce(ctx) {
    return ctx.commerce || ((ctx.cfg.checkout || {}).commerce) || {};
  }

  function savedPct(ctx) {
    var sale = ctx.sale;
    var regular = ((ctx.cfg || {}).pricing || {}).amount_cents;
    if (!sale || typeof regular !== "number" || !regular) return 0;
    return Math.round(100 * (regular - sale.price_cents) / regular);
  }

  function results(ctx) {
    var block = elm("section", "iq-results");
    block.appendChild(elm("h2", "iq-h2",
                          word(ctx, "results_title", "Get your results now")));
    var ticks = commerce(ctx).checklist || commerce(ctx).trust
      || (ctx.cfg.checkout || {}).trust || [];
    var list = elm("ul", "iq-checks");
    ticks.slice(0, 3).forEach(function (text) {
      var row = elm("li", "iq-check");
      row.appendChild(glyph(CHECK_PATH, "iq-check-mark"));
      row.appendChild(elm("span", "", text));
      list.appendChild(row);
    });
    block.appendChild(list);
    var pct = savedPct(ctx);
    if (pct > 0) {
      block.appendChild(elm("p", "iq-promo",
                            fill(word(ctx, "promo",
                                      "Launch offer applied · you save {pct}%"),
                                 { pct: pct })));
    }
    var receipt = elm("div", "iq-summary");
    receipt.appendChild(elm("p", "iq-summary-title",
                            word(ctx, "summary_title", "YOUR SUMMARY")));
    var rows = elm("ul", "iq-summary-rows");
    (ctx.sections || []).forEach(function (section, i) {
      var row = elm("li", "iq-summary-row");
      row.appendChild(elm("span", "iq-summary-name", section.title || ""));
      var right = elm("span", "iq-summary-price");
      if (i === 0) {
        if (ctx.sale && ctx.priceRegular) {
          right.appendChild(elm("s", "iq-was", ctx.priceRegular));
          right.appendChild(document.createTextNode(" "));
        }
        right.appendChild(elm("b", "", ctx.price));
      } else {
        right.textContent = word(ctx, "summary_included", "Included");
      }
      row.appendChild(right);
      rows.appendChild(row);
    });
    receipt.appendChild(rows);
    block.appendChild(receipt);
    return block;
  }

  // --- 7) the pay box ------------------------------------------------------------

  // engine.js built and wired all of this. What happens here is placement:
  // the consent box, the wallet, the button and its error line are moved in,
  // which is why the waiver still gates the button and the button still
  // charges whatever the checkout is about to charge.
  function payBox(ctx) {
    var box = elm("section", "iq-pay");
    box.id = PAY_ID;
    var nodes = ctx.nodes || {};
    var total = elm("p", "iq-total");
    total.appendChild(elm("span", "iq-total-label",
                          word(ctx, "total_due", "Total due:")));
    if (ctx.sale && ctx.priceRegular) {
      var was = elm("s", "iq-was", ctx.priceRegular);
      was.setAttribute("aria-label",
                       fill(copyOf(ctx).price_regular_aria
                            || "Regular price {price}",
                            { price: ctx.priceRegular }));
      total.appendChild(was);
    }
    total.appendChild(elm("span", "iq-total-now", ctx.price));
    box.appendChild(total);

    // The consent is placed only where the funnel asks for one; off, it is
    // still what enables the button, so it is ticked rather than left to
    // whatever `consent_prechecked` says.
    var wantsConsent = (ctx.cfg.checkout || {}).withdrawal_consent !== false;
    if (!wantsConsent && nodes.consent) {
      var tick = nodes.consent.querySelector("input[type=checkbox]");
      if (tick && !tick.checked) {
        tick.checked = true;
        tick.dispatchEvent(new Event("change", { bubbles: true }));
      }
      nodes.consent.hidden = true;
    }
    // The wallet block holds the card button in the same grid cell, so the
    // button is moved on its own only when the wallet is not carrying it.
    var button = nodes.payButton;
    var carried = nodes.wallet && button && nodes.wallet.contains(button);
    [nodes.walletSummary, nodes.wallet, carried ? null : button,
     nodes.payError, wantsConsent ? nodes.consent : null]
      .forEach(function (n) { if (n) box.appendChild(n); });

    var trust = commerce(ctx).trust || (ctx.cfg.checkout || {}).trust || [];
    if (trust.length) box.appendChild(elm("p", "iq-trust", trust.join(" · ")));
    if (nodes.legal) box.appendChild(nodes.legal);

    // The rows this layout does not use, hidden rather than removed: the paid
    // view and the two-screen flow still want them.
    [nodes.manifest, nodes.anchor, nodes.price, nodes.trust]
      .forEach(function (n) { if (n) n.hidden = true; });

    if (typeof ctx.watchOffer === "function") ctx.watchOffer(box);
    return box;
  }

  // --- 8) what is locked, four questions, the button again -------------------

  function lockedList(ctx) {
    var shut = (ctx.sections || []).filter(function (s) { return s.locked; });
    if (!shut.length) return null;
    var block = elm("section", "iq-locked");
    block.appendChild(elm("h2", "iq-h2",
                          word(ctx, "locked_title", "What your report unlocks")));
    var list = elm("ol", "iq-chapters");
    shut.forEach(function (section) {
      var item = elm("li", "iq-chapter");
      item.appendChild(glyph(LOCK_PATH, "iq-chapter-mark"));
      var body = elm("div", "iq-chapter-body");
      body.appendChild(elm("p", "iq-chapter-title", section.title || ""));
      var line = typeof ctx.fillHook === "function"
        ? ctx.fillHook(section.teaser_line || "") : (section.teaser_line || "");
      if (line) body.appendChild(elm("p", "iq-chapter-line", line));
      item.appendChild(body);
      list.appendChild(item);
    });
    block.appendChild(list);
    return block;
  }

  function faq(ctx) {
    var rows = ((ctx.cfg.result || {}).faq) || [];
    if (!rows.length) return null;
    var rule = ruleOf(ctx.cfg) || {};
    var words = {
      base: rule.base, per_hit: rule.per_hit, max: rule.max, min: rule.min,
      mean: rule.mean, sd: rule.sd
    };
    var block = elm("section", "iq-faq");
    block.appendChild(elm("h2", "iq-h2", word(ctx, "faq_title", "Questions")));
    rows.forEach(function (row) {
      if (!row || !row.q) return;
      var item = elm("details", "iq-faq-item");
      item.appendChild(elm("summary", "iq-faq-q", row.q));
      item.appendChild(elm("p", "iq-faq-a", fill(row.a || "", words)));
      block.appendChild(item);
    });
    return block;
  }

  function again(ctx) {
    var button = elm("button", "iq-cta is-again",
                     ctx.withPrice(word(ctx, "cta_again",
                                        "Reveal my IQ score — {price}")));
    button.type = "button";
    button.addEventListener("click", scrollToPay);
    return button;
  }

  function footer(ctx) {
    var text = ((ctx.cfg.result || {}).value_banner) || "";
    return text ? elm("p", "iq-foot", text) : null;
  }

  // --- render ----------------------------------------------------------------

  function remember(ctx, data) {
    try {
      window.sessionStorage.setItem(STORE_KEY, JSON.stringify({
        slug: (ctx.cfg && ctx.cfg.slug) || "", sid: sessionId(),
        iq: data.iq, hits: data.hits,
        counts: Object.keys(data.domains).reduce(function (out, key) {
          out[key] = data.domains[key].hits;
          return out;
        }, {})
      }));
    } catch (e) { /* the delivered page then shows what the report says */ }
  }

  function render(root, ctx) {
    var data = scoreOf(ctx);
    window.__iq = data;
    root.innerHTML = "";
    root.classList.add("iq-page");

    var clock = countdown(ctx);
    if (clock) root.appendChild(clock);
    if (data) {
      root.appendChild(hero(ctx, data, false));
    }
    root.appendChild(ready(ctx));
    if (data) root.appendChild(profile(ctx, data));
    else root.appendChild(typeCard(ctx));
    if (data) root.appendChild(scoreCard(ctx, data, false));
    root.appendChild(results(ctx));
    root.appendChild(payBox(ctx));
    [lockedList(ctx), faq(ctx), again(ctx), footer(ctx)]
      .forEach(function (n) { if (n) root.appendChild(n); });

    // The container engine.js moved the offer rows into is empty now.
    if (ctx.nodes && ctx.nodes.commerce) ctx.nodes.commerce.hidden = true;
    root.hidden = false;

    if (data) {
      remember(ctx, data);
      reportResult(ctx, data);
    }
    ticker(root, ctx);
  }

  // --- the delivered report --------------------------------------------------
  //
  // After the money, in a tab that may never have run the quiz. The number
  // comes off the report where the report carries it (`visuals.iq`), and
  // otherwise off this tab's own record of the run it just paid for. Neither:
  // the page draws the report without a number rather than inventing one.

  function storedRun(ctx) {
    var rule = ruleOf(ctx.cfg);
    if (!rule) return null;
    var scored = scoredPerDomain(ctx.cfg);
    var from = (ctx.visuals && ctx.visuals.iq) || null;
    if (!from || typeof from.hits !== "number") {
      try {
        var kept = JSON.parse(window.sessionStorage.getItem(STORE_KEY)
                              || "null");
        if (kept && kept.slug === ctx.cfg.slug
            && typeof kept.hits === "number") from = kept;
      } catch (e) {
        from = null;
      }
    }
    if (!from || typeof from.hits !== "number") return null;
    return describe(rule, from.hits, from.counts || {}, scored);
  }

  function sectionBody(data) {
    var frag = document.createDocumentFragment();
    if (typeof data === "string") {
      frag.appendChild(elm("p", "iq-body", data));
      return frag;
    }
    (data.narrative || []).forEach(function (para) {
      frag.appendChild(elm("p", "iq-body", para));
    });
    if (data.intro) frag.appendChild(elm("p", "iq-body", data.intro));
    (data.pairs || []).forEach(function (pair) {
      var row = elm("div", "iq-pair");
      row.appendChild(elm("p", "iq-pair-head", pair.combo || ""));
      if (pair.why) row.appendChild(elm("p", "iq-body", pair.why));
      frag.appendChild(row);
    });
    var items = data.items || data.implications || [];
    if (items.length) {
      var list = elm("ol", "iq-items");
      items.forEach(function (item) {
        var li = elm("li", "iq-item");
        if (typeof item === "string") {
          li.appendChild(elm("p", "iq-body", item));
        } else {
          var title = item.title || item.name || "";
          if (title) li.appendChild(elm("p", "iq-item-title", title));
          var text = item.body || item.priority_note || item.why || "";
          if (text) li.appendChild(elm("p", "iq-body", text));
          if (item.fix) li.appendChild(elm("p", "iq-item-fix", item.fix));
        }
        list.appendChild(li);
      });
      frag.appendChild(list);
    }
    if (data.rule) frag.appendChild(elm("p", "iq-note", data.rule));
    if (data.closing_rule) frag.appendChild(elm("p", "iq-note",
                                                data.closing_rule));
    return frag;
  }

  function chapter(section) {
    var item = elm("li", "iq-chapter is-open");
    var body = elm("div", "iq-chapter-body");
    body.appendChild(elm("h2", "iq-chapter-title", section.title || ""));
    if (section.data) {
      try {
        body.appendChild(sectionBody(section.data));
        item.appendChild(body);
        return item;
      } catch (e) { /* fall through to prose */ }
    }
    if (section.body) body.appendChild(elm("p", "iq-body", section.body));
    item.appendChild(body);
    return item;
  }

  function delivered(root, ctx) {
    if (tickTimer) window.clearInterval(tickTimer);
    if (clockTimer) window.clearTimeout(clockTimer);
    var data = storedRun(ctx);
    window.__iq = data;
    root.innerHTML = "";
    root.classList.add("iq-page", "is-delivered");
    var copy = copyOf(ctx);
    if (data) {
      root.appendChild(elm("p", "iq-kicker",
                           word(ctx, "delivered_kicker", "Your IQ score")));
      root.appendChild(hero(ctx, data, true));
      root.appendChild(scoreCard(ctx, data, true));
      root.appendChild(profile(ctx, data));
    } else {
      root.appendChild(typeCard(ctx));
    }
    var list = elm("ol", "iq-chapters is-open");
    (ctx.sections || []).forEach(function (section) {
      list.appendChild(chapter(section));
    });
    root.appendChild(list);
    if (ctx.complete && copy.delivered_note) {
      root.appendChild(elm("p", "iq-note", copy.delivered_note));
    }
    var foot = footer(ctx);
    if (foot) root.appendChild(foot);
    root.hidden = false;
  }

  window.MazzinResult = { render: render, delivered: delivered };
}());
