/* Loan Options funnel (/loans). One IIFE, no framework, no build step.
 *
 * Not the swipe engine: this page does not load engine.js and has no funnel
 * config. It asks six closed questions, posts the answers once, and links to
 * a partner's articles, labelled as a partner site that shows ads. It holds
 * no name, contact detail or free text, and a network call that fails is
 * never shown and never blocks a tap.
 */
(function () {
  "use strict";

  // The partner's articles (Campaign Links). The summary view shows four: the
  // one for the loan purpose, the one for the credit range, and the two
  // general ones. A link is the partner's Campaign Link exactly as handed
  // over — one host, one path, and its own `cl` token as the only parameter
  // (LINK_RE below); the click identifiers held below are the only thing ever
  // added to it, after an "&".
  var ARTICLES = {
    "purpose_emergency": {
      label: "See Ways to Cover an Unexpected Expense",
      link: "https://www.zeraviso.com/dsr?cl=AnzVR_Kcn19rDNAkAy6XSpkMfpHKFj861l31Tvlmv61AaT0k6l0D2E6M2ho8KawAUlt-hTPWkxXzQIpcZSTweMvHPjM02T3ySr5uQbZc8RkUCrztPXY49QibpDaG1Yff9q_rWmUKm84D9Eq7gdryXcjbfATzta0OF5MimVsO5SJC3QZM8JxUcLKm3lTENOu4BEnYVsyOky5NMpd_0uQo5Vt4debMkrcIDzXCnN_xVoJk93UC0QvfeBK2nHolZlrsGMAw4jja0RRaD3DGjlB8coSDv_v2oMx2"
    },
    "purpose_debt": {
      label: "See How Debt Consolidation Loans Work",
      link: "https://www.zeraviso.com/dsr?cl=Au-jEotVISXc4046T82l96jXHaPYSJ5JuGZTF3qosR61mv24TdYj-OLpIXj2Bjm13fvhY5UAkeVZ4UcODCoQ1FwkNESW9wU3wLnhq664Tvr-Zq2PdvHvxSEzlDKtHEbYZ_KEDKkq7ZH3cETgs3LXbalhUZPhcWTtuvLl4365T8y8DH9Q2O2IJ5kMT4irTEDteh6X08c_ZT-pffpFAWQuCCjadeLNgFBQZVMJlRR9zaV-3LHc5IzjB-o0mgnmD9PwxK4hYg"
    },
    "purpose_car": {
      label: "See Ways to Pay for a Car Repair",
      link: "https://www.zeraviso.com/dsr?cl=AlYEFqcUqmvGCLz6iwaXPLTCPG_Em6ZtmmpGVWjH3C-RUdIv-jz8NYGr1bxuWxaF3PW91T28sEYRLoaXwt8yRDFe2odPTazfEZh3wQBYY9IFkSdxnn3QFdQOvH1mU42zPHpztPWG4GDgUYShNK0S4bYv0Of4T9sghjXIPbkMg3S9vSDP1Rxpd5Z3IP1yHdzkFEpREsc_UnOP_BQG5qcpU-XcGpmLq4QCVoVTWKwD7LwVb8wSL_JvKVA-JJibWXeNiSZg"
    },
    "purpose_home": {
      label: "Compare Home Improvement Loan Options",
      link: "https://www.zeraviso.com/dsr?cl=AmGzq-rYxmWD9LcUU2EXRwuJbrboqo_iznmtY8OY_OTzJQbIuaq7ccV3y2AO_4q4QFp-IFG5__bwipIHP6Jvfwa96mjFd5GxsAse0zkdrQsnmhsZHt1WahIo_c1myA1S_CqWLQL_AqNER7eGMpYlyCYJCNS-lvfedEUA2cNPAAGPdQicMZuBui_5g_8LmijK2etXXveUZloVkJ_nnyzk4e9lqk39osHDoJ_l7BnpaieIdKiLsnKQ1i3t2T_juLT86hSqWz4"
    },
    "purpose_medical": {
      label: "See Options for Paying Medical Bills",
      link: "https://www.zeraviso.com/dsr?cl=Aj0CBxWLN9OtVi97h6xf6cfGe63S7pZ1U5FASHkObIxBogHrRGNoBo2-tU0MwotP5xhpXCZnKFPcUp_ocZ7StN1uqwcR_XnEiLBM5o1uJOCqYGoD6or1sjJWWkwJHt7PpMMd_URLb9zGn784f9djTwgWltp7dD4ONX34B2Q7LbAApl2GM37Sth6k_5Z9gut4FZeZz9OSABZGygxj3PF5uE7PCSTL8RS5CL5-zf2aPXJWAsiEmIV_Ig"
    },
    "purpose_other": {
      label: "See How Personal Loans Work",
      link: "https://www.zeraviso.com/dsr?cl=AhnV2yra66BF08uGlkAQzrwxWWdaEG_LZWrh8CbPtTVYO-sBjM39NcTC7Xh7Cb0QzxLgBTivD6v4s0mh9gsImgDFcqNJwjVTttLYYz6pvbUz5GWqT2nsQtiu1ghAgiml314iSxmRlQ3bUOfVVlzRX6gFrarS6Ki7f6INKcg04Z8WOJzDPAJS9xIOiq7QQvq_iAONSeUs7n3GrdUwu48KV6yrcxbHKNMw-Y29LlXCO347MVTeHOrbfAAu3V74DQAxoSAQ"
    },
    "credit_excellent": {
      label: "Find the Lowest Rates for Strong Credit",
      link: "https://www.zeraviso.com/dsr?cl=AvkUFfUdovW2XVQnXFuAzOzLkZqwTVLwGtHCf0GkOq_a0DDF5E_CpPbXpnAp9sEs1Rvk4wKvnCgKln9KEH1nvCwkG33YIXvkgGwLqOkRErXdN71uiBM6vPMBIEcmJM0euoha00A8-XIpDYqSzG2Uxri3RVmGLTOYmzdPO-9ogLV7NmDj1CkwT-5NtC18XvWvzZMZ_5fR96V-Y0OwCHYsstIhc41Wn-x74uuzapdqmyIqGwp0rNJ46K0Mb_e8DemTO1s83_q884dG"
    },
    "credit_good": {
      label: "Compare Offers for Good Credit",
      link: "https://www.zeraviso.com/dsr?cl=AmuEz890zoLQCnygDWMtZR4acHG5wNyieJ5sI2tlC6kuuyLoLzqcXoIkznVyK2KEZU8RNc65V9GSXXucODQw6Mbg_tYfkslEUcgL-sAJ2NMGAWavGLb4NOpyV8lSAJO_cTK-GLn6aYNeqmuZSSx84FTldUQRz11yjvvy_PGSLjr81OIWGHqYfl5iaWrbZ0R4bg-xDDDXDgVe6piCFguiRVNaf4HTH5zaAYUFzzHe36V_HcwX-UMY4hYhZiK-xmKDchtGjA-x7kNua73ioyk"
    },
    "credit_fair": {
      label: "See Loan Options for Fair Credit",
      link: "https://www.zeraviso.com/dsr?cl=AqH1naAd55PDb7WzJs87IdO3-sFrrCZ2-B81tmNfsHkXH8RDV4kqOAjFmuJSVrhgKS8lGGYAX9AuMoQKZn4zB3O4yAaYI0KzNJ_KF4zgbSvlyAKyzezmErKiMnAMvF1BHDZTLBKdzQNZMH-2oYBEhTz5vSAtTcI9vft1waRohFgaMObdveLyfkZh-mE42UwTSrTYio2aJQ94CZk4B6TND4inZ4OFjHIjdvXPnMyamOdQULo2ZTF0O_R8QrgsBWar8mirOIlNiNE"
    },
    "credit_building": {
      label: "See Options for Low or Thin Credit",
      link: "https://www.zeraviso.com/dsr?cl=Al9NZsL8olOpRwULd_B4Re4EZtkirXIuQtTyULMnbWDjo6NFWGou5skWrYr5sHzgvfC8U9e5d1q0WmQtGNEKXWaG3s2wDdkrBYLeezNFKu-HtdO31S-ZZ_TgZQUSpgvYRWLivhVYEOiHXvBZIuzHqZLcWt31gjA62D4PnmmoHuxdU-dF_Axc0pnfutPaqJ67JRlqazcNknFR6vl81iHqlHHdfnitrU4ZAs8Cw-XIEQ3yPsZaP8oxxKdIr8eZKZSsjhentKeGooqEXiaRSgK-f46ufSFVktvx"
    },
    "general_small": {
      label: "Find Where to get a Small Personal Loan",
      link: "https://www.zeraviso.com/dsr?cl=AsjPVNzY2s9pzXaI2oNo5zt8oy2Qp7BXgFxjxg6CGHC1vQ_k7ZwvvIcjRR0iDDPJ_TaWQFIU9e9hUhVbULGEgpD1p5eHdSuUeLw4LQQBMe48sN5zu1qGxAlgVQem95xtcTXX_j-AHdLawh93RGwyAgyZS7CrFKDYr0y34CnyOtgW7f3s62m_ue6YgT7gBzbe8-qLGqhEv91Fpx3TCCxfSbi-5p1I2mG0NbChxGrY9Mu6YInal5ZIHbDgmXLPxHQllw"
    },
    "general_apr": {
      label: "Learn to Spot the Real Cost of an Offer",
      link: "https://www.zeraviso.com/dsr?cl=AqBOJIZpUPeT9aTOpyl4bn68mz-BEuqIqdMwojooXlZ6lUYa8MjEIgG5eNOIsQFtTSBJZjN89Sh1jRq1LWNnsFy6lQGzzchFZeV9crH5zSBhiXTU4Gnt0DPjbSIVy0w3W42t49dvFKUz7d7YDgLZQbfkNojyKviqgzM_ifKrCTy55pYJLFNMoyJ16WAsgijHqhft7KQyWyvJ-Yiv_3JOXXvytTyR8YBDqBBxxctcLKE"
    }
  };
  var GENERAL = ["general_small", "general_apr"];

  var STATES = [
    ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"],
    ["CA", "California"], ["CO", "Colorado"], ["CT", "Connecticut"],
    ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"],
    ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
    ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"],
    ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"],
    ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"],
    ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"],
    ["NE", "Nebraska"], ["NV", "Nevada"], ["NH", "New Hampshire"],
    ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"],
    ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"],
    ["OK", "Oklahoma"], ["OR", "Oregon"], ["PA", "Pennsylvania"],
    ["RI", "Rhode Island"], ["SC", "South Carolina"], ["SD", "South Dakota"],
    ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"],
    ["VA", "Virginia"], ["WA", "Washington"], ["WV", "West Virginia"],
    ["WI", "Wisconsin"], ["WY", "Wyoming"]
  ];

  var LABELS = {
    purpose: {
      emergency: "Emergency expense", debt: "Pay off debt", car: "Car repair",
      home: "Home improvement", medical: "Medical bill", other: "Something else"
    },
    employment: {
      employed: "Employed", self: "Self-employed", benefits: "Benefits",
      retired: "Retired"
    },
    credit: {
      excellent: "Excellent credit", good: "Good credit", fair: "Fair credit",
      building: "Building credit"
    }
  };
  var INCOMES = ["lt1000", "1000_2000", "2000_3000", "3000_4500", "gt4500"];

  // The flow is a straight line, and the history stack is always a prefix of
  // it: forward is a pushState, back is the browser's own back.
  var VIEWS = ["landing", "purpose", "income", "credit", "options"];
  // Views this page once had. A tab that was left on one resumes on the view
  // that took its place, never on a blank page.
  var RETIRED = { guides: "options", offers: "options" };
  var STEP_OF = { purpose: 1, income: 2, credit: 3 };
  var ATTRIBUTION = ["subid", "utm_source", "utm_campaign", "utm_content", "utm_term"];
  var STORE_KEY = "mazzin_loans";
  var PASS_KEY = "mazzin_pass_loans";
  // The click identifiers the partner needs, in the order they are written
  // into a link, each with the rule a value must pass to be kept. An empty
  // value and an unresolved ad-platform macro ("{{ad.id}}") both fail.
  var PASS_ORDER = ["fbclid", "ad_id", "asid"];
  var PASS_RULES = {
    fbclid: /^[A-Za-z0-9_-]{1,512}$/,
    ad_id: /^[0-9]{1,32}$/,
    asid: /^[0-9]{1,32}$/
  };
  var AMOUNT_MIN = 100, AMOUNT_MAX = 5000, AMOUNT_STEP = 100, AMOUNT_DEFAULT = 500;

  function $(id) { return document.getElementById(id); }

  // --- state ---------------------------------------------------------------

  function uuid() {
    if (window.crypto && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    var b = new Uint8Array(16);
    if (window.crypto && crypto.getRandomValues) {
      crypto.getRandomValues(b);
    } else {
      for (var i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = [];
    for (var j = 0; j < 16; j++) h.push((b[j] + 256).toString(16).slice(1));
    return h.slice(0, 4).join("") + "-" + h.slice(4, 6).join("") + "-" +
      h.slice(6, 8).join("") + "-" + h.slice(8, 10).join("") + "-" +
      h.slice(10).join("");
  }

  function load() {
    try {
      var saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || "null");
      if (saved && typeof saved === "object" && typeof saved.sid === "string") {
        saved.answers = saved.answers || {};
        saved.sent = saved.sent || {};
        saved.attr = saved.attr || {};
        return saved;
      }
    } catch (e) { /* private mode, or junk: start clean */ }
    return { sid: uuid(), answers: {}, sent: {}, attr: {}, view: "landing" };
  }

  function save() {
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  function validAmount(n) {
    return typeof n === "number" && n >= AMOUNT_MIN && n <= AMOUNT_MAX &&
      n % AMOUNT_STEP === 0;
  }

  function stateName(code) {
    for (var i = 0; i < STATES.length; i++) {
      if (STATES[i][0] === code) return STATES[i][1];
    }
    return "";
  }

  var state = load();
  if (RETIRED.hasOwnProperty(state.view)) state.view = RETIRED[state.view];
  var a = state.answers;
  if (!validAmount(a.amount)) a.amount = AMOUNT_DEFAULT;
  if (!LABELS.purpose[a.purpose]) delete a.purpose;
  if (!LABELS.employment[a.employment]) delete a.employment;
  if (INCOMES.indexOf(a.income) < 0) delete a.income;
  if (!LABELS.credit[a.credit]) delete a.credit;
  if (!stateName(a.state)) delete a.state;

  // Read once. What the landing URL carried is kept for the session, so a
  // trip to the terms page and back does not lose it.
  (function readAttribution() {
    var params;
    try { params = new URLSearchParams(window.location.search); } catch (e) { return; }
    var found = {}, any = false;
    ATTRIBUTION.forEach(function (k) {
      var v = params.get(k);
      if (v) { found[k] = v; any = true; }
    });
    if (any) state.attr = found;
  })();
  save();

  // --- click identifiers passed on to the partner ---------------------------
  //
  // Read off the URL on every load and kept in sessionStorage for this tab,
  // so they outlive all five views, a reload, back and forward, and a second
  // arrival on a bare /loans URL. A load without them clears nothing. Their
  // only reader is articleHref(): they are never posted to /api/loans/* and
  // never put on an event.
  var passMemory = {};

  function passValid(source) {
    var out = {};
    PASS_ORDER.forEach(function (k) {
      var v = source ? source[k] : null;
      if (typeof v === "string" && v.indexOf("{{") < 0 && v.indexOf("}}") < 0 &&
          PASS_RULES[k].test(v)) out[k] = v;
    });
    return out;
  }

  function heldPass() {
    var stored = null;
    try { stored = JSON.parse(sessionStorage.getItem(PASS_KEY) || "null"); }
    catch (e) { stored = null; }
    return passValid(stored && typeof stored === "object" ? stored : passMemory);
  }

  (function keepPass() {
    var held = heldPass(), seen = {};
    try {
      var params = new URLSearchParams(window.location.search);
      PASS_ORDER.forEach(function (k) {
        var v = params.get(k);
        if (v !== null) seen[k] = v;
      });
    } catch (e) { /* no URLSearchParams: nothing new to keep */ }
    var fresh = passValid(seen);
    for (var k in fresh) held[k] = fresh[k];
    passMemory = held;
    try { sessionStorage.setItem(PASS_KEY, JSON.stringify(held)); }
    catch (e) { /* private mode: held for this page load only */ }
  })();

  function hasClick() { return !!heldPass().fbclid; }

  // The one shape a Campaign Link may have: zeraviso.com's /dsr with a `cl`
  // token and nothing else — no other host, no second parameter, no "#".
  var LINK_RE = /^https:\/\/www\.zeraviso\.com\/dsr\?cl=[A-Za-z0-9_-]+$/;

  // The article's link plus the held identifiers and nothing else. No link at
  // all without an fbclid, or for a link that is not a Campaign Link. The
  // `cl` token is left exactly as it is: the identifiers follow it after "&".
  function articleHref(key) {
    var article = ARTICLES.hasOwnProperty(key) ? ARTICLES[key] : null;
    var held = heldPass();
    if (!article || !held.fbclid) return "";
    var link = article.link;
    if (typeof link !== "string" || !LINK_RE.test(link)) return "";
    var query = new URLSearchParams();
    PASS_ORDER.forEach(function (k) {
      if (held[k]) query.append(k, held[k]);
    });
    return link + "&" + query.toString();
  }

  // --- network: fire and forget --------------------------------------------

  function withAttribution(payload) {
    payload.session_id = state.sid;
    ATTRIBUTION.forEach(function (k) {
      if (state.attr[k]) payload[k] = state.attr[k];
    });
    return JSON.stringify(payload);
  }

  function post(url, body) {
    try {
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body,
        keepalive: true,
        credentials: "omit"
      }).catch(function () {});
    } catch (e) { /* never the visitor's problem */ }
  }

  function track(event, step, extra) {
    var payload = { event: event };
    if (step != null) payload.step = step;
    if (extra) payload.extra = extra;
    var body = withAttribution(payload);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon("/api/loans/event", body)) return;
    } catch (e) { /* fall through to fetch */ }
    post("/api/loans/event", body);
  }

  // Once per session, so a reload or an edited answer does not count twice.
  function trackOnce(key, event, step) {
    if (state.sent[key]) return;
    state.sent[key] = 1;
    save();
    track(event, step);
  }

  function sendLead() {
    post("/api/loans/lead", withAttribution({
      amount: a.amount, purpose: a.purpose, employment: a.employment,
      income: a.income, credit: a.credit, state: a.state
    }));
  }

  // --- the partner's Meta pixel ---------------------------------------------
  //
  // The article partner's pixel, on this page only. It is not the site's own
  // pixel and shares nothing with it: the id is the constant below, nothing
  // is asked of the server, and nothing is sent from the server.
  //
  // Three events and no others: a page view on load, QuizComplete when the
  // summary is shown (once a session), and ArticleTap when an article row is
  // tapped. The view of the article itself is the partner's page's event to
  // send, on this same pixel, and is never sent from here.
  //
  // The two of ours are custom events. The partner fires standard events on
  // its own pages under this same pixel, and a standard name from here would
  // be counted together with theirs; a name of our own cannot be.
  //
  // Every call names the pixel (`trackSingle`, `trackSingleCustom`), so
  // nothing here can land on another one. No advanced matching and no user data: an event carries its
  // name and, for a tap, the article's key. Meta's script is fetched async
  // after the first view is on screen; if it never arrives the calls below
  // sit in a queue nobody reads and the page is exactly what it was.
  var PIXEL_ID = "762004311984135";

  function pixel() {
    try {
      if (typeof window.fbq === "function") window.fbq.apply(window, arguments);
    } catch (e) { /* measurement never breaks the page */ }
  }

  function pixelEvent(name, params) {
    if (params) pixel("trackSingle", PIXEL_ID, name, params);
    else pixel("trackSingle", PIXEL_ID, name);
  }

  function pixelCustom(name, params) {
    if (params) pixel("trackSingleCustom", PIXEL_ID, name, params);
    else pixel("trackSingleCustom", PIXEL_ID, name);
  }

  // Meta's base loader: a queueing stub now, their script when it lands.
  function pixelStart() {
    try {
      if (!window.fbq) {
        var n = window.fbq = function () {
          if (n.callMethod) n.callMethod.apply(n, arguments);
          else n.queue.push(arguments);
        };
        if (!window._fbq) window._fbq = n;
        n.push = n;
        n.loaded = true;
        n.version = "2.0";
        n.queue = [];
      }
    } catch (e) { return; }
    pixel("init", PIXEL_ID);
    pixelEvent("PageView");
  }

  function pixelLoad() {
    try {
      var tag = document.createElement("script");
      tag.async = true;
      tag.src = "https://connect.facebook.net/en_US/fbevents.js";
      document.head.appendChild(tag);
    } catch (e) { /* blocked or offline: nothing depends on it */ }
  }

  // Once per session, on the same ledger as `result_view`.
  function pixelOnce(key, name) {
    if (state.sent[key]) return;
    state.sent[key] = 1;
    save();
    pixelCustom(name);
  }

  // --- views ---------------------------------------------------------------

  function ready(view) {
    switch (view) {
      case "income": return !!a.purpose;
      case "credit": return !!(a.purpose && a.employment && a.income);
      case "options":
        return !!(a.purpose && a.employment && a.income && a.credit && a.state);
      default: return true;
    }
  }

  // The furthest view at or before `view` that the answers so far allow.
  function resolve(view) {
    var target = VIEWS.indexOf(view);
    if (target < 0) return "landing";
    for (var i = 1; i <= target; i++) {
      if (!ready(VIEWS[i])) return VIEWS[i - 1];
    }
    return view;
  }

  function money(n) { return "$" + Number(n).toLocaleString("en-US"); }

  function setPressed(container, value) {
    var buttons = container.querySelectorAll("button[data-value]");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed",
        buttons[i].getAttribute("data-value") === value ? "true" : "false");
    }
  }

  function renderHeader(view) {
    var label = $("top-label"), link = $("top-link"), bar = $("progress");
    var step = STEP_OF[view];
    link.hidden = true;
    label.hidden = false;
    bar.hidden = !step;
    if (step) {
      label.textContent = "Step " + step + " of 3";
      bar.setAttribute("aria-label", "Step " + step + " of 3");
      var segs = bar.children;
      for (var i = 0; i < segs.length; i++) {
        segs[i].className = i < step ? "is-on" : "";
      }
    } else if (view === "landing") {
      label.textContent = "Free to compare";
    } else {
      label.hidden = true;
      link.hidden = false;
      link.textContent = "Edit answers";
    }
  }

  function renderAmount() {
    var input = $("amount");
    input.value = a.amount;
    $("amount-value").textContent = money(a.amount);
    input.setAttribute("aria-valuetext", money(a.amount));
    input.style.setProperty("--fill",
      ((a.amount - AMOUNT_MIN) / (AMOUNT_MAX - AMOUNT_MIN) * 100) + "%");
  }

  function renderOptions() {
    var place = a.state === "DC" ? "Washington, DC" : stateName(a.state);
    $("options-title").textContent =
      "Options for a " + money(a.amount) + " loan in " + place;
    var chips = $("options-chips");
    chips.textContent = "";
    [LABELS.purpose[a.purpose], LABELS.employment[a.employment],
      LABELS.credit[a.credit]].forEach(function (text) {
      var li = document.createElement("li");
      li.textContent = text;
      chips.appendChild(li);
    });
    // No click to pass on means no guides: no block and no anchor at all.
    var on = hasClick() && renderGuides() > 0;
    $("guides-block").hidden = !on;
    $("guides-none").hidden = on;
  }

  function chevron() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "ico");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", "m9 6 6 6-6 6");
    svg.appendChild(path);
    return svg;
  }

  function renderGuides() {
    var list = $("guides");
    list.textContent = "";
    if (!hasClick()) return 0;
    ["purpose_" + a.purpose, "credit_" + a.credit].concat(GENERAL)
      .forEach(function (key) {
        var href = articleHref(key);
        if (!href) return;         // refused: no row is better than a dead one
        var li = document.createElement("li");
        var row = document.createElement("a");
        row.className = "guide";
        row.href = href;
        row.target = "_blank";
        row.rel = "noopener";
        row.setAttribute("data-article", key);
        var text = document.createElement("span");
        text.textContent = ARTICLES[key].label;
        row.appendChild(text);
        row.appendChild(chevron());
        // Reported on the way out and never waited for: the tab opens
        // whatever becomes of the request.
        row.addEventListener("click", function () {
          track("offer_tap", null, { slot: key });
          pixelCustom("ArticleTap",
                      { content_name: key, content_category: "loans" });
        });
        li.appendChild(row);
        list.appendChild(li);
      });
    return list.children.length;
  }

  function syncButtons() {
    $("go-credit").disabled = !(a.employment && a.income);
    $("go-options").disabled = !(a.credit && a.state);
  }

  var current = null;

  function show(view, focus) {
    var sections = document.querySelectorAll(".view");
    for (var i = 0; i < sections.length; i++) {
      sections[i].hidden = sections[i].getAttribute("data-view") !== view;
    }
    renderHeader(view);
    if (view === "landing") renderAmount();
    if (view === "purpose") setPressed($("purpose-tiles"), a.purpose);
    if (view === "income") {
      setPressed($("employment-toggles"), a.employment);
      $("income").value = a.income || "";
    }
    if (view === "credit") {
      setPressed($("credit-rows"), a.credit);
      $("state").value = a.state || "";
    }
    if (view === "options") renderOptions();
    syncButtons();

    current = view;
    state.view = view;
    save();

    window.scrollTo(0, 0);
    if (focus) {
      var h1 = $("view-" + view).querySelector("h1");
      if (h1) { try { h1.focus({ preventScroll: true }); } catch (e) { h1.focus(); } }
    }
    if (view === "options") {
      trackOnce("result", "result_view");
      pixelOnce("px_quiz", "QuizComplete");
    }
  }

  function historyState(view) { return { v: view, i: VIEWS.indexOf(view) }; }

  function go(view) {
    view = resolve(view);
    try { history.pushState(historyState(view), ""); } catch (e) {}
    show(view, true);
  }

  function back() {
    var i = VIEWS.indexOf(current);
    if (i <= 0) return;
    var s = history.state;
    if (s && s.v === current && s.i > 0) {
      history.back();          // popstate does the rest
      return;
    }
    var prev = VIEWS[i - 1];
    try { history.replaceState(historyState(prev), ""); } catch (e) {}
    show(prev, true);
  }

  window.addEventListener("popstate", function (e) {
    var s = e.state;
    show(resolve(s && s.v ? s.v : "landing"), true);
  });

  // --- wiring --------------------------------------------------------------

  (function fillStates() {
    var select = $("state");
    STATES.forEach(function (pair) {
      var opt = document.createElement("option");
      opt.value = pair[0];
      opt.textContent = pair[1];
      select.appendChild(opt);
    });
  })();

  $("amount").addEventListener("input", function () {
    var n = parseInt(this.value, 10);
    if (validAmount(n)) { a.amount = n; save(); renderAmount(); }
  });

  $("go-compare").addEventListener("click", function () {
    trackOnce("s1", "swipe", 1);
    go("purpose");
  });

  $("purpose-tiles").addEventListener("click", function (e) {
    var tile = e.target.closest ? e.target.closest("button[data-value]") : null;
    if (!tile) return;
    a.purpose = tile.getAttribute("data-value");
    save();
    setPressed(this, a.purpose);
    trackOnce("s2", "swipe", 2);
    go("income");
  });

  function toggleGroup(id, key) {
    $(id).addEventListener("click", function (e) {
      var btn = e.target.closest ? e.target.closest("button[data-value]") : null;
      if (!btn) return;
      a[key] = btn.getAttribute("data-value");
      save();
      setPressed(this, a[key]);
      syncButtons();
    });
  }
  toggleGroup("employment-toggles", "employment");
  toggleGroup("credit-rows", "credit");

  $("income").addEventListener("change", function () {
    if (INCOMES.indexOf(this.value) >= 0) a.income = this.value; else delete a.income;
    save();
    syncButtons();
  });

  $("state").addEventListener("change", function () {
    if (stateName(this.value)) a.state = this.value; else delete a.state;
    save();
    syncButtons();
  });

  $("go-credit").addEventListener("click", function () {
    if (!ready("credit")) return;
    trackOnce("s3", "swipe", 3);
    go("credit");
  });

  $("go-options").addEventListener("click", function () {
    if (!ready("options")) return;
    trackOnce("s4", "swipe", 4);
    sendLead();                // fire and forget: the options show either way
    go("options");
  });

  $("top-link").addEventListener("click", back);
  var backs = document.querySelectorAll("[data-back]");
  for (var k = 0; k < backs.length; k++) backs[k].addEventListener("click", back);

  // --- start ---------------------------------------------------------------

  (function start() {
    var s = history.state;
    var view;
    if (s && RETIRED.hasOwnProperty(s.v)) {
      s = historyState(RETIRED[s.v]);
      try { history.replaceState(s, ""); } catch (e) {}
    }
    if (s && s.v && VIEWS.indexOf(s.v) >= 0) {
      // A reload, or the back button returning from another page: the stack
      // under this entry is already ours.
      view = resolve(s.v);
      if (view !== s.v) { try { history.replaceState(historyState(view), ""); } catch (e) {} }
    } else {
      // A fresh navigation. Resume where the session was, and lay the earlier
      // views under it so back still walks through them.
      view = resolve(state.view || "landing");
      var upto = VIEWS.indexOf(view);
      try {
        history.replaceState(historyState(VIEWS[0]), "");
        for (var i = 1; i <= upto; i++) history.pushState(historyState(VIEWS[i]), "");
      } catch (e) {}
    }
    pixelStart();
    show(view, false);
    trackOnce("start", "funnel_start");
    pixelLoad();
  })();
})();
