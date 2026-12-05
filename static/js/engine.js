/* Mazzin swipe engine — vanilla, no deps, one IIFE.
 * Boot -> swipe pairs -> analyzing -> result + locked report -> Stripe.
 * Returning from Stripe with ?cs=<checkout_session> skips the quiz and
 * renders the unlocked report once the webhook has landed. */
(function () {
  "use strict";

  var PAYMENTS_ENABLED = true;
  // One step change is three beats: the selection dims everything that was not
  // tapped, the whole set leaves to the left, and the next set arrives from the
  // right. Nothing overlaps, so the reader never sees two sets at once.
  //
  // Only the exit is timed here, because only the exit is something the engine
  // waits on: the 240ms enter runs in the stylesheet over cards that are
  // already in the document, and nothing is sequenced behind it.
  var EXIT_MS = 220;            // the set slides left and fades
  var EXIT_CHOSEN_MS = 40;      // ...with the card they chose leaving last
  var ENTER_STAGGER_MS = 50;    // per card, left to right
  var ENTER_STAGGER_CAP_MS = 150;  // a six-up would otherwise take 250ms to land
  var SWAP_REDUCED_MS = 200;    // reduced motion: the old instant swap, unchanged
  // The enter animation must not start over cards with nothing in them. These
  // bytes were warmed a step ago by prepareNext(), so this normally resolves on
  // the next microtask; the cap is for the case where the warm did not land, and
  // is small enough that the whole step change stays inside its latency budget.
  var DECODE_TIMEOUT_MS = 300;
  var REPORT_POLL_MS = 1200;
  var PRELOAD_TIMEOUT_MS = 800;
  var HOLD_MS = 1650;           // ring -> badge -> reaction, then the pair goes
  var HOLD_REDUCED_MS = 500;    // same beats, no animation, for reduced motion
  var REACTION_DELAY_MS = 200;  // lands just after the check badge
  var INTERSTITIAL_MS = 4000;   // a beat between steps, or a tap
  // The floor on a self-advancing interstitial. Below this the screen is a
  // flash rather than a beat: the entrance has not finished playing and there
  // is no button to hold it with. The ceiling is INTERSTITIAL_MS — a screen
  // nobody can dismiss must never outstay one they can.
  var AUTO_MIN_MS = 600;
  // The echo: the frames they actually tapped, handed back on the screen that
  // closes the act they tapped them in. Every one of these files is already
  // in the browser's cache — it was on screen a few seconds ago — so the row
  // costs a decode and nothing on the wire.
  var ECHO_STAGGER_MS = 420;    // between one thumbnail arriving and the next
  var ECHO_IN_MS = 400;         // how long one of them takes to arrive
  // The ceiling once a row is counted in. Higher than INTERSTITIAL_MS because
  // the screen now has to outlast its own last thumbnail, and a frame that
  // leaves before it has finished appearing is worse than no frame.
  var ECHO_HOLD_MS = 4500;
  // The flash's own ceiling, and the one place a screen may outstay the four
  // seconds every other interstitial is held to. A memorise screen is not a
  // beat between steps — it is the question, and a six-up somebody has to
  // hold in their head needs longer than a sentence they only have to read.
  // Nothing but `template: "flash"` reaches it: INTERSTITIAL_MS and
  // ECHO_HOLD_MS are what they were for every other template.
  var FLASH_MAX_MS = 8000;
  // The countdown, shared by the flash and by a step with a clock on it.
  var TIMER_TICK_MS = 100;      // how often the numeral is repainted
  var TIMER_WARN_MS = 1500;     // the fill turns amber for the last
  // A step may hold the reader to a clock. The floor is a second because
  // below that nobody can read the question, let alone answer it; the ceiling
  // is fifteen because a step nobody answers in fifteen seconds is a step
  // they have walked away from.
  var STEP_TIMER_MIN_MS = 1000;
  var STEP_TIMER_MAX_MS = 15000;
  // How long the cross stays up when a clock runs out. Long enough to read as
  // an answer to what just happened, short enough that nobody who ran out of
  // time is also made to wait.
  var TIMEUP_MS = 900;
  // One beat per numeral on the flash's prepare count, and how long the
  // chosen card's name is held on a step that names cards only after the tap.
  var PREPARE_TICK_MS = 1000;
  var LABEL_FLASH_MS = 500;
  // What a reveal falls back to when the config names only some of it.
  var REVEAL_CLOSE_MS = 600;
  var REVEAL_SWAP_MS = 700;
  // The analysing screen's own grid: every choice at once, faster, because
  // there are eighteen of them rather than three.
  var GRID_STAGGER_MS = 95;
  var GRID_HOLD_MS = 600;       // after the last cell, before the result
  var GRID_MAX_MS = 4500;
  var WORKING_MS = 2000;        // the interstitial's micro-copy rotation
  // The blur curve is anchored to the trigger phrase's own line boxes: one
  // line of softening leads into it, the trigger itself lands in the
  // barely-readable band, and one line later nothing is legible. The opacity
  // each stop carries lives in the CSS gradient; these are only the offsets.
  //
  // Stops sit on line CENTRES, not line boundaries. A stop on a boundary is
  // the average of the two lines it divides, so every line ends up reading
  // half the value it was meant to.
  var HALF = 0.5;
  var CONFETTI_COUNT = 24;
  var CONFETTI_LIFE_MS = 2200;  // longest particle plus its delay, then cleared
  // 100 tries at 1200ms is two minutes of polling, which has to outlast the
  // server's whole window — the per-call budget plus the late-upgrade grace —
  // or the last sections would never arrive without a reload.
  var REPORT_MAX_TRIES = 100;
  // The token a paid reader comes back with. Two shapes, because there are two
  // ways to pay: `cs_` from the hosted redirect, `pi_` from a payment confirmed
  // in the page. The parameter is called `cs` for both — it is the name that is
  // already in the wild, on links people have and on the server route that
  // reads it, and renaming it would strand every one of them.
  //
  // This mirrors payments.RESULT_TOKEN_RE, which is what actually decides
  // whether a token finds a purchase. A `pi_` reaching here and being turned
  // away would have dropped somebody who had just paid onto the quiz.
  var CS_RE = /^(?:cs|pi)_[A-Za-z0-9_]{1,250}$/;
  var REVEAL_THRESHOLD = 0.15;  // how much of a section must be in view to play
  var GENERATING_MS = 3000;     // rotation of the in-report "still writing" card
  // The report can be rendered before the funnel config has loaded, so the
  // card needs copy of its own to open with. Config wins once it arrives.
  var GENERATING_FALLBACK = [
    "Comparing your choices against thousands of kitchens…",
    "Searching for the combinations that fit you…",
    "Almost there — writing your recommendations…"
  ];
  // The ceiling on a recorded reaction. Past a minute the number is a phone
  // that was put down rather than a decision being made, and an unbounded
  // figure is one backgrounded tab moving the average of every step it is on.
  var ELAPSED_MAX_MS = 60000;
  var STATUS_MS = 2500;         // how long each loading line holds
  var STATUS_LINES = [
    "Confirming your payment\u2026",
    "Reading your choices\u2026",
    "Writing your color palette\u2026"
  ];

  var cfg = null;
  var slug = location.pathname.split("/")[1] || "";
  var sessionId = null;
  var attribution = {};

  var scores = {};          // tag -> count
  var chosen = [];          // image ids, in the order they were tapped
  var pair = [];            // current [imgA, imgB]
  var shownPairs = {};      // step index -> {id, images} drawn for this run
  var step = 0;             // pairs completed
  var preloaded = {};        // img src -> already requested
  var winnerStyleId = null; // set when the result is computed
  var picking = false;      // true through the selection hold; taps ignored
  var shownAtMs = null;     // when the current step's cards finished rendering
  var confettiDone = false; // the burst fires once per session, never again
  var unlockedContent = null;   // report shown after returning from Stripe
  var unlockedComplete = false; // whether that report is finished
  var configLost = false;       // the funnel config fetch failed for good
  var unlockedStarted = false;  // the loading state is shown once, as early as possible
  var unlockedShown = false;    // the report has replaced the loading state
  var rendered = {};            // section id -> its node, so polls only append
  var paidElements = false;     // the elements strip is placed once, paid side
  var sectionIO = null;         // one observer, outliving any single render
  var unlockedCs = null;        // the token this report was opened with
  var vizNode = null;           // the visualizer section, placed once
  var vizDead = false;          // the server said not for this reader, ever
  var vizTeaserSeen = false;    // the locked panel has been counted once
  var vizState = null;          // the last status body the server sent
  var vizTimer = null;          // the poll, running only while it generates
  var vizBusy = false;          // a request of ours is in flight
  var vizUploading = false;     // the in-flight request is an upload
  var vizUploadPath = null;     // how it was shrunk: bitmap|canvas|raw
  var vizSeen = {};             // status -> already counted, so events fire once
  var statusTimer = null;
  var analyzingTimer = null;    // free-result screen, between swipe and reveal
  var generatingTimer = null;   // the card under a report that is still filling
  var paywallTracked = false;
  var payMotionDone = false;    // the paywall's attention pull runs once
  var singlePage = false;       // the commerce block lives on the result page
  var commerceMoved = false;    // the paywall rows have been relocated once
  var stickyArmed = false;      // the mid-CTA has been tapped
  var stickyOn = false;         // the bar is currently showing
  var commerceInView = false;   // the block is on screen right now
  // Which deliberate act most recently preceded the commerce block coming into
  // view. Plain scrolling is the default because it is the answer when nobody
  // pressed anything.
  var payIntent = "scroll";
  var midOpen = false;          // an interstitial is on screen
  var midTimer = null;          // its auto-dismiss
  var midAuto = false;          // that one carries its own timing, so no button
  var midSeen = {};             // after_step -> already shown this run
  var midPrepare = false;       // a flash is counting its reader in
  var midReveal = false;        // a flash is closing a lid or shuffling boxes
  var midSteps = [];            // the flash sequence's own timers
  var midPrepareSkip = null;    // what a tap during the count-in runs
  var stepTimer = null;         // a timed step's countdown, or null
  var timedOut = false;         // the clock answered this step, not the reader
  var timedOutSteps = [];       // ...and the ids of every step it did
  // How long each step took, by step id, on the one kind of funnel that
  // asked for reaction times. Filled from the swipe event's own figure
  // after it has been sent, and handed to the result module and nowhere
  // else: it is not in `choices`, not in `tag_scores`, and never reaches
  // the checkout. Empty for the life of every funnel without
  // `track_timing`, which is every funnel but the two games.
  var stepTimes = {};
  var workingTimer = null;      // the interstitial's rotating micro-copy
  // Which of the three steps the reader is standing in: 0 while they are
  // choosing, 1 once the offer and the upload box are what is in front of
  // them, 2 once their kitchen has actually been drawn.
  var journeyStage = 0;
  var gateSeen = false;         // viz_gate_view is once a session, not a scroll
  var gateIO = null;            // its observer, dropped the moment it fires
  var gateUp = false;           // no photograph yet, so the gate is showing
  var payHeld = false;          // no pay control on screen, for any reason
  var pixelCartFired = false;   // AddToCart: the first photo, once
  var payReadyFired = false;    // which control was shown, counted once
  var readerCountry = null;     // two letters off the edge, or null for unknown
  var pixelPayFired = false;    // AddPaymentInfo: once, on either path
  var pixelCheckoutFired = false;   // InitiateCheckout: once, on either path
  // --- express checkout -----------------------------------------------------
  var xpState = "off";          // off | reserved | wallet | redirect
  var xpStarted = false;        // the whole attempt runs once per page
  var xpSlot = null;            // the placeholder and the element, stacked
  var xpMountNode = null;       // the layer the element itself mounts into
  var xpBlock = null;           // the grid holding the slot and the pay button
  var xpIntent = null;          // {client_secret, publishable_key} from the API
  var xpElements = null;        // the Stripe Elements group
  var xpTimer = null;           // the deadline; a dead paywall costs more

  var el = {};

  // --- utils ---------------------------------------------------------------

  function $(id) { return document.getElementById(id); }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    // Fallback for older mobile Safari.
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  function getSessionId() {
    var key = "mazzin_sid";
    var v;
    try { v = sessionStorage.getItem(key); } catch (e) { v = null; }
    if (!v) {
      v = uuid();
      try { sessionStorage.setItem(key, v); } catch (e) { /* private mode */ }
    }
    return v;
  }

  function readAttribution(params) {
    var out = {};
    ["subid", "utm_source", "utm_campaign", "utm_content", "utm_term"].forEach(function (k) {
      var v = params.get(k);
      if (v) out[k] = v;
    });
    return out;
  }

  // --- click identifiers a funnel passes on ---------------------------------
  //
  // Opt-in, and off on every funnel without an `rsoc` block: such a funnel
  // never reaches the storage call below and its contexts carry no extra key.
  //
  // A funnel that sends its readers on to a partner's articles has to hand
  // the partner the click that brought them. The keys it names in
  // `rsoc.passthrough` are read off the landing URL once the config is here,
  // checked against the rule for that key, and kept in sessionStorage for
  // this tab and this funnel, so they outlive the quiz, a reload and the
  // trip to the payment page. A value that fails its rule — an unresolved
  // ad macro, for one — is not kept, and a key with no rule here is never
  // read at all. Nothing in this block is logged or posted anywhere: the
  // only reader is the result module, which writes the values into a link.
  var PASS_RULES = {
    fbclid: /^[A-Za-z0-9_-]{1,512}$/,
    ad_id: /^[0-9]{1,32}$/,
    asid: /^[0-9]{1,32}$/
  };
  var passMemory = {};

  function passKeys() {
    var list = cfg && cfg.rsoc && cfg.rsoc.passthrough;
    if (!Array.isArray(list)) return [];
    return list.filter(function (k) {
      return typeof k === "string" && PASS_RULES.hasOwnProperty(k);
    });
  }

  function passValid(source) {
    var out = {};
    passKeys().forEach(function (k) {
      var v = source ? source[k] : null;
      if (typeof v === "string" && PASS_RULES[k].test(v)) out[k] = v;
    });
    return out;
  }

  function heldPassthrough() {
    if (!cfg || !cfg.rsoc) return {};
    var stored = null;
    try {
      stored = JSON.parse(sessionStorage.getItem("mazzin_pass_" + slug) || "null");
    } catch (e) { stored = null; }
    return passValid(stored && typeof stored === "object" ? stored : passMemory);
  }

  function keepPassthrough(params) {
    if (!cfg || !cfg.rsoc) return;
    var held = heldPassthrough();
    var seen = {};
    passKeys().forEach(function (k) {
      var v = params.get(k);
      if (v !== null) seen[k] = v;
    });
    var fresh = passValid(seen);
    for (var k in fresh) held[k] = fresh[k];
    passMemory = held;
    try {
      sessionStorage.setItem("mazzin_pass_" + slug, JSON.stringify(held));
    } catch (e) { /* private mode: held for this page load only */ }
  }

  // --- Meta pixel ----------------------------------------------------------

  // Off unless the server hands back an id. The id is fetched rather than
  // written into the HTML because static/ is CDN-cached and shared by every
  // funnel — a pixel baked in here would follow the next brand onto its own
  // domain. With no id, nothing below runs and the page makes no request to
  // Meta at all.
  //
  // Purchase is deliberately absent. The browser is the wrong place for it:
  // a closed tab or a blocker loses it, and firing it here as well as on the
  // server double-counts the only number the ad spend is judged on.
  var pixelReady = false;
  var pixelQueue = [];

  function fbq() {
    return window.fbq;
  }

  // One id per pixel event, and the same id on both sides of it. Every event
  // the pixel fires goes to Meta with an eventID, and the tracking POST of
  // the same moment carries it as `pixel_event_id`, so the server can send
  // the event's twin under the same id and Meta keeps one of the pair — the
  // better-matched one — rather than counting both.
  //
  // Lead, InitiateCheckout and AddPaymentInfo keep their id for the whole
  // session, in sessionStorage beside the session id: a reload, or the way
  // back from Stripe's page, runs this file again and fires them again, and
  // under a fresh id each of those would have been a second conversion. Under
  // the session's own id they all collapse into one. PageView is the one
  // event that is genuinely per load, so its id is.
  var EVENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var EVENT_ID_KEY = "mazzin_evid";
  var pixelIds = {};

  function pixelEventId(name) {
    if (pixelIds[name]) return pixelIds[name];
    var stored = {};
    if (name !== "PageView") {
      try { stored = JSON.parse(sessionStorage.getItem(EVENT_ID_KEY) || "{}") || {}; }
      catch (e) { stored = {}; }
      if (EVENT_ID_RE.test(stored[name] || "")) {
        pixelIds[name] = stored[name];
        return stored[name];
      }
    }
    var id = uuid();
    pixelIds[name] = id;
    if (name !== "PageView") {
      stored[name] = id;
      try { sessionStorage.setItem(EVENT_ID_KEY, JSON.stringify(stored)); }
      catch (e) { /* private mode: the id lives for this load only */ }
    }
    return id;
  }

  function pixelTrack(name, eventId) {
    var id = eventId || pixelEventId(name);
    if (!pixelReady) { pixelQueue.push({ name: name, id: id }); return; }
    // A funnel with a pixel of its own fires what its block lists and
    // nothing else. Every other funnel passes straight through.
    if (!pixelAllows(name)) return;
    if (name === "Lead" && leadMuted) return;
    try {
      // Only the own-pixel Purchase has parameters, held under its id.
      if (pixelParams[id]) fbq()("track", name, pixelParams[id], { eventID: id });
      else fbq()("track", name, {}, { eventID: id });
    } catch (e) { /* measurement must never break the funnel */ }
  }
  var pixelParams = {};
  var leadMuted = false;      // own pixel, and this session's Lead is spent

  // --- a funnel's own pixel ------------------------------------------------
  //
  // Opt-in, from the funnel's config:
  //
  //   "pixel": { "id": "…", "capi_token_env": "…", "events": ["PageView", …] }
  //
  // That pixel replaces the default one on this funnel: the default is never
  // initialised here, only the listed events fire, Lead fires once a session,
  // and Purchase fires on the delivered page once the server has said the
  // purchase is real. A config without the block — or with an id that is not
  // a pixel id — is every other funnel, and none of this runs for it.
  var PIXEL_ID_RE = /^[0-9]{5,20}$/;
  // Reserved for the partner's article page, whatever a config lists.
  var PIXEL_NEVER = ["ViewContent"];

  function ownPixel() {
    var block = cfg && cfg.pixel;
    if (!block || typeof block !== "object") return null;
    if (typeof block.id !== "string" || !PIXEL_ID_RE.test(block.id)) return null;
    return block;
  }

  function pixelAllows(name) {
    var own = ownPixel();
    if (!own) return true;
    if (PIXEL_NEVER.indexOf(name) !== -1) return false;
    return Array.isArray(own.events) && own.events.indexOf(name) !== -1;
  }

  // The config arriving, or being given up on. The pixel waits for it, since
  // which pixel this page has is the config's to say.
  var cfgSettle = null;
  var cfgKnown = new Promise(function (resolve) { cfgSettle = resolve; });

  // Lead on a funnel with its own pixel: once a session, so walking the quiz
  // again in the same tab is not a second lead.
  function ownLeadSpent() {
    var key = "mazzin_lead_" + slug;
    try {
      if (sessionStorage.getItem(key)) return true;
      sessionStorage.setItem(key, "1");
    } catch (e) { /* private mode: once a load is the best there is */ }
    return false;
  }

  // Purchase on a funnel with its own pixel. Only ever from what /api/report
  // attached to a confirmed, live purchase — the amount Stripe charged and
  // the payment intent as the event id, which is the id the server's own
  // Purchase carries, so the pair is one conversion. Once per payment, on
  // this device, for good.
  function ownPurchase(paid) {
    if (!paid || typeof paid !== "object") return;
    var id = paid.event_id;
    var value = Number(paid.value);
    var currency = paid.currency;
    if (typeof id !== "string" || !/^pi_[A-Za-z0-9_]{1,250}$/.test(id)) return;
    if (!isFinite(value) || value <= 0) return;
    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return;
    cfgKnown.then(function () {
      if (!ownPixel() || !pixelAllows("Purchase")) return;
      var key = "mazzin_purchase_" + id;
      try {
        if (localStorage.getItem(key)) return;
        localStorage.setItem(key, "1");
      } catch (e) { /* no storage: once a load */ }
      if (ownPurchaseFired[id]) return;
      ownPurchaseFired[id] = true;
      pixelParams[id] = { value: value, currency: currency };
      pixelTrack("Purchase", id);
    });
  }
  var ownPurchaseFired = {};

  // Meta's own loader, verbatim in behaviour: define the stub queue, then
  // pull fbevents.js. Written out rather than pasted as a minified blob so
  // the next person can see what it does.
  function loadPixel(id) {
    if (window.fbq) return;
    var n = window.fbq = function () {
      n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
    };
    if (!window._fbq) window._fbq = n;
    n.push = n;
    n.loaded = true;
    n.version = "2.0";
    n.queue = [];
    var script = document.createElement("script");
    script.async = true;
    script.src = "https://connect.facebook.net/en_US/fbevents.js";
    document.head.appendChild(script);
    // Advanced matching, and one field of it: the session id this funnel has
    // used since the first tap. It is the identifier that does not depend on
    // the buyer's inbox — an iCloud relay address or a wallet's own address
    // is an email Meta cannot join to anybody — and declaring it here is what
    // makes the PageView, the Lead and the InitiateCheckout this page fires
    // join to the Purchase the server sends hours later on the same value.
    //
    // fbevents.js normalises and hashes it before it leaves; payments.py
    // hashes the same string the same way. Nothing else is declared: an
    // advanced-matching object is a place people put email addresses and
    // phone numbers, and this one carries an opaque id and stops.
    window.fbq("init", id, sessionId ? { external_id: sessionId } : {});
  }

  function startPixel() {
    fetch("/api/pixel-config", { cache: "force-cache" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        // Which pixel is the config's to say, so this waits for it. A funnel
        // that names none goes on with the id it was just handed.
        return cfgKnown.then(function () {
          var own = ownPixel();
          if (!own) return data;
          // Its own pixel, asked for by slug. The default id above is dropped
          // unused, and so is any answer that is not the id the config names.
          return fetch("/api/pixel-config?slug=" + encodeURIComponent(slug),
                       { cache: "force-cache" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (mine) {
              return (mine && String(mine.pixel_id) === own.id) ? mine : null;
            });
        });
      })
      .then(function (data) {
        var id = data && data.pixel_id;
        if (!id) return;
        loadPixel(String(id));
        pixelReady = true;
        pixelTrack("PageView", pixelEventId("PageView"));
        var queued = pixelQueue.slice();
        pixelQueue = [];
        queued.forEach(function (q) { pixelTrack(q.name, q.id); });
      })
      .catch(function () { /* no pixel, no funnel impact */ });
  }

  // What Meta needs to join this visit to the click that produced it. The
  // cookies are set by fbevents.js itself; fbclid is on the landing URL and
  // is the fallback for a first visit where the cookie does not exist yet.
  function cookie(name) {
    var hit = document.cookie.match(
      new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return hit ? decodeURIComponent(hit[1]) : "";
  }

  var META_ID_RE = /^[A-Za-z0-9._-]{1,255}$/;

  function metaIds() {
    var out = {};
    var fbp = cookie("_fbp");
    var fbc = cookie("_fbc");
    var fbclid = new URLSearchParams(location.search).get("fbclid") || "";
    if (META_ID_RE.test(fbp)) out.fbp = fbp;
    if (META_ID_RE.test(fbc)) out.fbc = fbc;
    if (META_ID_RE.test(fbclid)) out.fbclid = fbclid;
    return out;
  }

  // --- tracking ------------------------------------------------------------

  // `pixelId` is the eventID the pixel fired this same moment under, when it
  // did. It rides on the body with the click cookies, so the server can send
  // the event's twin under the same id and with the same identifiers the
  // browser copy carried. Nothing of it is stored: the row is what it was.
  function track(event, stepNo, extra, pixelId) {
    var body = { funnel: slug, session_id: sessionId, event: event };
    if (stepNo) body.step = stepNo;
    if (extra) body.extra = extra;
    for (var k in attribution) body[k] = attribution[k];
    if (pixelId && !(leadMuted && event === "result_view")) {
      body.pixel_event_id = pixelId;
      var ids = metaIds();
      for (var m in ids) body[m] = ids[m];
    }

    var json = JSON.stringify(body);
    try {
      if (navigator.sendBeacon) {
        var blob = new Blob([json], { type: "application/json" });
        if (navigator.sendBeacon("/api/track", blob)) return;
      }
    } catch (e) { /* fall through */ }
    try {
      fetch("/api/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: json,
        keepalive: true
      });
    } catch (e) { /* tracking must never break the funnel */ }
  }

  // --- screens -------------------------------------------------------------

  function show(id) {
    var screens = document.querySelectorAll(".screen");
    for (var i = 0; i < screens.length; i++) {
      screens[i].classList.toggle("is-active", screens[i].id === id);
    }
    window.scrollTo(0, 0);
  }

  // --- steps ---------------------------------------------------------------

  // The sequence is fixed and authored: each step is one question comparing a
  // single dimension, and both of its images are known up front. The previous
  // tag-following pairing chose the next pair from whatever the running scores
  // ranked highest, which put unrelated images against each other — a dark
  // render beside a bowl of fruit is not a choice about anything.
  function stepAt(index) {
    var steps = (cfg.swipe && cfg.swipe.steps) || [];
    return steps[index] || null;
  }

  // A step now owns several pairs asking the same question with different
  // photographs, and one of them is drawn per run. The step is still the unit
  // of meaning — what varies underneath it is which images made the argument,
  // which is the thing worth measuring.
  //
  // A step that still carries a bare `images` list is read as its own single
  // pair. engine.js and the funnel JSON are separate files behind a CDN, so
  // the two can be cached a version apart for a while after a deploy; the
  // fallback is what stops that window breaking the quiz.
  // --- a step with more than one version of itself ---------------------------
  //
  // A step may carry `pool`: a list of variants, each naming everything about
  // that version of the round that has to agree with everything else — which
  // of the step's pairs it asks with, and, where a memorise screen is
  // anchored before it, the frames that screen holds up and the reveal it
  // plays.
  //
  // The cards themselves stay in `pairs`, where they have always been. That
  // is not tidiness: the server validates a tapped id against every pair of
  // every step and has done since a step could have more than one, so a
  // variant whose cards lived somewhere else would be a variant whose
  // choices the checkout threw away.
  //
  // One is drawn per pooled step at the start of a walk and kept for the
  // length of it, so the frames somebody memorised are the frames the step
  // asks about. Reloading before the end rolls again, which is the same
  // answer this file already gives for which pair a multi-pair step shows.
  //
  // Everything downstream is untouched: the cards are cards, their tags are
  // tags, and the server validates whatever the config declares. A step with
  // no `pool` reads exactly as it always did — `pairs` first, then `images`.
  var poolPicks = {};

  function poolOf(st) {
    var list = st && st.pool;
    return (list && list.length) ? list : null;
  }

  // Which variant this run plays. Rolled once per step, remembered, and
  // overridable for a walk or a check by naming the picks in the query
  // string: `?pool=1` takes the second version of every pooled step and
  // `?pool=mem1:0,spa2:2` takes them per step. Nothing reads it unless
  // somebody types it, and every variant it can name is a version of the
  // round the config already declares.
  function poolForced(id) {
    if (poolWanted === null) {
      poolWanted = {};
      var raw = "";
      try {
        raw = (new URLSearchParams(location.search).get("pool") || "").trim();
      } catch (e) {
        raw = "";
      }
      if (raw) {
        if (/^\d+$/.test(raw)) {
          poolWanted["*"] = parseInt(raw, 10);
        } else {
          raw.split(",").forEach(function (part) {
            var bits = part.split(":");
            if (bits.length === 2 && /^\d+$/.test(bits[1])) {
              poolWanted[bits[0].trim()] = parseInt(bits[1], 10);
            }
          });
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(poolWanted, id)) {
      return poolWanted[id];
    }
    return Object.prototype.hasOwnProperty.call(poolWanted, "*")
      ? poolWanted["*"] : null;
  }

  var poolWanted = null;

  function variantOf(st) {
    var list = poolOf(st);
    var id = st && st.id;
    if (!list || !id) return null;
    if (!Object.prototype.hasOwnProperty.call(poolPicks, id)) {
      var forced = poolForced(id);
      poolPicks[id] = (forced === null || forced < 0 || forced >= list.length)
        ? Math.floor(Math.random() * list.length)
        : forced;
    }
    return list[poolPicks[id]] || list[0];
  }

  // The pair one variant names, out of the step's own list.
  function variantPair(st, variant) {
    var want = variant && variant.pair;
    var pairs = (st && st.pairs) || [];
    for (var i = 0; want && i < pairs.length; i++) {
      if (pairs[i].id === want) return pairs[i];
    }
    return null;
  }

  function pairsOf(st) {
    if (!st) return [];
    var pair = variantPair(st, variantOf(st));
    if (pair) return [pair];
    if (st.pairs && st.pairs.length) return st.pairs;
    if (st.images && st.images.length >= 2) {
      return [{ id: "p1", images: st.images }];
    }
    return [];
  }

  // The screen anchored before a pooled step shows that step's chosen
  // version. One place answers it, and everything that reads an interstitial
  // — the open, the preload a step ahead, the tile the result strip stands in
  // for a round — goes through here rather than reading `entry.flash` raw.
  //
  // A shallow copy: the entry in the config is shared by every run in the tab
  // and must not be rewritten by one of them.
  function variantEntry(entry) {
    if (!entry) return entry;
    var variant = variantOf(stepAt(entry.after_step));
    if (!variant || (!variant.flash && !variant.reveal)) return entry;
    var out = {};
    for (var key in entry) {
      if (Object.prototype.hasOwnProperty.call(entry, key)) {
        out[key] = entry[key];
      }
    }
    if (variant.flash) out.flash = variant.flash;
    if (variant.reveal) out.reveal = variant.reveal;
    return out;
  }

  // A step shows two images side by side, three in one row, four in a grid,
  // six in three rows of two, or twelve in four rows of three. All of them
  // are one question and one tap; the format only changes how many things
  // are being compared at once. Everything downstream reads this table
  // rather than naming a format, so a new one is an entry here plus the CSS
  // that lays it out. A step gets a format only by naming it, so a funnel
  // that names none of these renders the pair it always did.
  var GRID_SIZE = { grid3: 3, grid4: 4, grid6: 6, grid12: 12, text4: 4, text5: 5, text6: 6 };
  var GRID_NAMES = Object.keys(GRID_SIZE);

  // The formats whose cards are sentences rather than pictures: four, five
  // or six full-width rows, stacked, each one the answer's own words. A quiz
  // whose answers are "Open the source and check it first" has nothing to
  // photograph, and a sentence drawn into an image is a sentence nobody's
  // screen reader, translator or text-size setting can reach.
  //
  // They are sizes in the table above like any other — one question, one
  // tap, the same swipe payload — and what differs is only what `cardNode`
  // puts inside the button and that there is no image to wait for. Opt-in by
  // name: a step that does not ask for one draws exactly what it drew before
  // these existed.
  var TEXT_FORMATS = { text4: true, text5: true, text6: true };

  // A colour a text answer may carry: `"tone": "pos" | "mid" | "neg"` on the
  // card, drawn as a tinted row. It says which way an answer leans where the
  // step is a scale ("Often" to "Never") and changes nothing else — the tap,
  // the tick and the chosen ring are every other row's. Opt-in by name: a
  // card that names none, or names something not in this table, gets no
  // class at all.
  var TONES = { pos: true, mid: true, neg: true };

  function isTextStep(st) {
    return !!TEXT_FORMATS[stepFormat(st)];
  }

  function stepFormat(st) {
    var f = st && st.format;
    return GRID_SIZE[f] ? f : "pair";
  }

  function stepSize(st) {
    return GRID_SIZE[stepFormat(st)] || 2;
  }

  // Whether card labels are on screen all the time, only after the tap, or
  // not at all. Absent is the tap-reveal behaviour every funnel has had.
  //
  // The step is asked first. One walk can want all three: a grid of named
  // signs has to be readable before the tap, a memory round must not name the
  // frames it is asking somebody to recognise, and a round where the name is
  // the reward wants it only once the choice is made. A step that names
  // nothing takes the funnel's own setting, which is every step shipping
  // today.
  //
  // Read off `step` rather than taken as an argument: this is called from
  // `cardNode`, which draws the cards of the step the reader is on and no
  // other, and threading the step through would put a second source of truth
  // for "which step is this" next to the one the whole file already uses.
  function labelMode() {
    var own = (stepAt(step) || {}).label_mode;
    if (own) return own;
    return (cfg && cfg.swipe && cfg.swipe.label_mode) || "";
  }

  // The axes a step can adapt on. The config names the axis; what the
  // axis is made of lives here, because it is the same vocabulary the styles
  // are scored against and it should not be restatable per funnel.
  //
  // Season is the odd one: it is answered outright by a step that asks which
  // one somebody was born in, rather than accumulated over several taps, and
  // no style is scored against it. It is here for the same reason the other
  // two are — an axis this file has never heard of resolves to no leader at
  // all, which collapses every variant onto `default` silently.
  var TONE_AXIS = ["warm", "cool", "dark", "bright"];
  var TONE_OPPOSITE = {
    warm: "cool", cool: "warm", dark: "bright", bright: "dark"
  };
  var MATERIAL_AXIS = ["wood", "stone", "metal"];
  var SEASON_AXIS = ["spring", "summer", "autumn", "winter"];
  // The celestial funnels' own two. Declared here for the same reason the
  // three above are: an axis this file has never heard of resolves to no
  // leader at all, silently, and a funnel that never names one is unaffected
  // by their being here — kitchen scores against neither word.
  var ELEMENT_AXIS = ["fire", "earth", "air", "water"];
  var ENERGY_AXIS = ["sun", "moon"];
  // The personality funnel's four, on the same terms. `axis` is the word that
  // funnel uses for the thing `element` is to the celestial ones, and it is
  // named here for the one reason any of these are: an interstitial keyed on
  // an axis this file has never heard of resolves to no leader at all,
  // silently, so the beat quietly shows its own line forever. Adding the row
  // is the whole of teaching it. No other funnel scores against these four
  // words, so no other funnel can be moved by their being here.
  var AXIS_AXIS = ["drive", "anchor", "wave", "prism"];
  // The memory funnel's four domains, on exactly the same terms as the six
  // above. Each is a pair rather than a spread because a memory round is
  // answered right or wrong: recall, position, what changed, and holding
  // attention. Naming them here is the whole of teaching the engine to key a
  // personal line on one — an axis this file has never heard of resolves to no
  // leader at all, silently, and the beat then reads its own line forever.
  //
  // No funnel shipping today scores against any of these eight words, so a
  // funnel whose cards carry none of them is unmoved by their being here.
  var MEM_AXIS = ["mem_hit", "mem_miss"];
  var SPA_AXIS = ["spa_hit", "spa_miss"];
  var CHG_AXIS = ["chg_hit", "chg_miss"];
  var FOC_AXIS = ["foc_hit", "foc_miss"];
  var AXES = {
    tone: TONE_AXIS, material: MATERIAL_AXIS, season: SEASON_AXIS,
    element: ELEMENT_AXIS, energy: ENERGY_AXIS, axis: AXIS_AXIS,
    mem: MEM_AXIS, spa: SPA_AXIS, chg: CHG_AXIS, foc: FOC_AXIS
  };

  // The tag they have chosen most on one axis, or null when the axis has not
  // come up yet. Ties go to the first listed, so the same run always resolves
  // the same way.
  function leaderOf(axis) {
    var best = null;
    var bestScore = 0;
    (axis || []).forEach(function (tag) {
      var n = scores[tag] || 0;
      if (n > bestScore) { bestScore = n; best = tag; }
    });
    return best;
  }

  // The same question, asked where a wrong answer is a sentence rather than a
  // photograph. `leaderOf` breaks a tie by array order, which is right for
  // picking which pair to draw next — some pair has to be drawn — and wrong
  // for telling somebody what their run has said about them. Two elements
  // level is a run that has not said it yet, and the honest screen is the one
  // that does not claim otherwise.
  function soleLeaderOf(axis) {
    var best = null;
    var bestScore = 0;
    var level = 0;
    (axis || []).forEach(function (tag) {
      var n = scores[tag] || 0;
      if (n > bestScore) { bestScore = n; best = tag; level = 1; }
      else if (n === bestScore && n > 0) { level += 1; }
    });
    return (bestScore > 0 && level === 1) ? best : null;
  }

  // A service tag off the run itself. `purpose` and `bond` are not scored by
  // anybody and never accumulate: one tap carries one of them, so the axis
  // names the prefix rather than a list of tags, and the answer is whichever
  // one this run is carrying.
  function prefixTag(prefix) {
    for (var i = 0; i < chosen.length; i++) {
      var item = imageById(chosen[i]);
      var tags = (item && item.tags) || [];
      for (var j = 0; j < tags.length; j++) {
        if (tags[j].indexOf(prefix) === 0) return tags[j];
      }
    }
    return "";
  }

  // Which pair an adaptive step wants, given what they have chosen so far.
  // Null means nothing matched and the draw falls back to random, which is
  // also what happens on a step with no rule at all.
  function adaptivePairId(st) {
    var rule = st && st.adaptive;
    if (!rule || !rule.variants) return null;
    var leader = leaderOf(AXES[rule.axis]);
    return (leader && rule.variants[leader]) || rule.variants["default"] || null;
  }

  function shuffled(list) {
    var out = list.slice();
    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var swap = out[i]; out[i] = out[j]; out[j] = swap;
    }
    return out;
  }

  // One pair, order shuffled. Which image is on the left is not part of the
  // question, and leaving it fixed would let a habitual left-tapper score the
  // same way every run.
  //
  // A step may opt out with `"shuffle": false`, and one kind of step has to.
  // Shuffling assumes the cards are alternatives being weighed, so their order
  // carries no meaning and randomising it only removes a bias. That stops
  // being true when the set has an order of its own: a reader scanning twelve
  // zodiac signs is looking for the one that is already theirs, and Aries to
  // Pisces is where they expect to find it. Dealing that shuffled does not
  // remove a bias, it just makes them read all twelve. Absent, every step
  // shuffles exactly as it always has.
  //
  // `"pin_first": true` is the half-measure between the two. One card is
  // wanted in the first slot — the answer the funnel opens the conversation
  // on — and the rest are still alternatives with no order of their own, so
  // they still shuffle. It buys the first slot and gives up nothing else: a
  // habitual first-tapper can only skew the one card the funnel chose to put
  // there, rather than whichever card the config happened to list first.
  //
  // The two are not combined anywhere and do not need to be: `shuffle: false`
  // already pins every slot, so it wins outright when both are set.
  function pickPair(index) {
    var st = stepAt(index);
    var pairs = pairsOf(st);
    if (!pairs.length) return null;

    var wanted = adaptivePairId(st);
    var pick = null;
    for (var i = 0; wanted && i < pairs.length; i++) {
      if (pairs[i].id === wanted) { pick = pairs[i]; break; }
    }
    if (!pick) pick = pairs[Math.floor(Math.random() * pairs.length)] || {};

    var size = stepSize(st);
    var images = (pick.images || []).slice(0, size);
    if (images.length < size) return null;
    if (st && st.shuffle === false) {
      return { id: pick.id || "p1", images: images };
    }
    if (st && st.pin_first) {
      return { id: pick.id || "p1",
               images: [images[0]].concat(shuffled(images.slice(1))) };
    }
    return { id: pick.id || "p1", images: shuffled(images) };
  }

  // Drawn once per step and remembered. Preloading needs to know which images
  // are coming before the reader gets there, and the swipe event needs to name
  // the same pair afterwards — rolling the dice twice would warm one pair and
  // show another.
  function resolveStep(index) {
    if (!Object.prototype.hasOwnProperty.call(shownPairs, index)) {
      shownPairs[index] = pickPair(index);
    }
    return shownPairs[index];
  }

  function pairFor(index) {
    var picked = resolveStep(index);
    return picked ? picked.images : null;
  }

  function shownAt(index) {
    return Object.prototype.hasOwnProperty.call(shownPairs, index)
      ? shownPairs[index] : null;
  }

  // --- a step's stimulus image ---------------------------------------------
  //
  // A step may carry `"art": { "img": "/static/…", "alt": "…" }`: one picture
  // the question is about — a figure to complete, a sequence to continue —
  // drawn between the question and the answers. It is not an answer: it is
  // not a button, it takes no tap and no focus, and nothing about it is
  // tracked. Opt-in by name: a step that names none has no node for it, and
  // a funnel in which no step names one never builds the node at all.
  //
  // Only a path under this site's own /static/ is drawn. The config is a
  // public file, and an address anywhere else would be a request to somebody
  // else's server from every reader's phone.
  var ART_RE = /^\/static\/[A-Za-z0-9_\-\/.]{1,200}\.(?:webp|png|jpe?g|svg)$/;

  function stepArt(st) {
    var art = st && st.art;
    if (!art || typeof art !== "object") return null;
    if (typeof art.img !== "string" || !ART_RE.test(art.img)
        || art.img.indexOf("..") !== -1) return null;
    return { img: art.img, alt: typeof art.alt === "string" ? art.alt : "" };
  }

  // The step's cards and, where it has one, its art: the list the two
  // waits below are handed, so the picture is warm and decoded with the
  // cards rather than a round trip of its own when the step opens. A step
  // without art gets back the very list it passed in.
  function withArt(items, index) {
    var art = stepArt(stepAt(index));
    return art ? items.concat([{ img: art.img }]) : items;
  }

  // One node, made the first time a step asks and reused after: the source
  // and the words are swapped, and it is taken out of the document on a step
  // that has none, so such a step holds exactly the nodes it always held.
  function setStepArt(st) {
    var art = stepArt(st);
    if (!art) {
      if (el.stepArt && el.stepArt.parentNode) {
        el.stepArt.parentNode.removeChild(el.stepArt);
      }
      return;
    }
    if (!el.stage || !el.cards) return;
    if (!el.stepArt) {
      el.stepArt = elm("figure", "step-art");
      el.stepArtImg = document.createElement("img");
      el.stepArtImg.decoding = "sync";
      el.stepArtImg.draggable = false;
      el.stepArt.appendChild(el.stepArtImg);
    }
    if (el.stepArtImg.getAttribute("src") !== art.img) {
      el.stepArtImg.setAttribute("src", art.img);
    }
    el.stepArtImg.alt = art.alt;
    if (el.stepArt.parentNode !== el.cards.parentNode
        || el.stepArt.nextSibling !== el.cards) {
      el.cards.parentNode.insertBefore(el.stepArt, el.cards);
    }
  }

  // --- preloading ----------------------------------------------------------

  function preload(src) {
    if (!src || preloaded[src]) return;
    preloaded[src] = true;
    var img = new Image();
    img.src = src;
    // Decoded here, not at the swap. It is the same work either way, but a
    // whole step early it happens inside the selection hold where nothing else
    // is going on, and whenDecoded() below then resolves on the first tick
    // instead of holding a six-up grid for a sixth of a second. The promise
    // keeps `img` alive; a failure is the placeholder's problem, not ours.
    if (img.decode) img.decode().catch(function () {});
  }

  // Wait for both images, or PRELOAD_TIMEOUT_MS, whichever comes first — a
  // slow image must never hold the quiz hostage.
  function preloadPair(items, done) {
    var remaining = items.length;
    var fired = false;
    function finish() {
      if (fired) return;
      fired = true;
      clearTimeout(timer);
      done();
    }
    // A text step has no images at all. Nothing to wait for, and asking the
    // browser for one would be a request for a file called "undefined".
    items = items.filter(function (item) { return item && item.img; });
    remaining = items.length;
    if (!remaining) { done(); return; }
    var timer = setTimeout(finish, PRELOAD_TIMEOUT_MS);
    items.forEach(function (item) {
      preloaded[item.img] = true;
      var img = new Image();
      img.onload = img.onerror = function () {
        remaining -= 1;
        if (remaining <= 0) finish();
      };
      img.src = item.img;
    });
  }

  // Decoded, not merely fetched. `preload` and `preloadPair` above stop at the
  // bytes being in the cache, which is enough when the cards fade up from grey
  // but not when they slide in — a card that decodes two frames into its own
  // entrance animates an empty rectangle and then pops. `img.decode()` is the
  // only hook that answers "this will paint on the next frame"; where it is
  // missing, `onload` is the closest thing and is what the old path used.
  //
  // The images are already warm, so this is a microtask in the normal case.
  // The timeout is the guarantee: a step change is never held longer than
  // DECODE_TIMEOUT_MS by an image, whatever the network is doing.
  function whenDecoded(items, done) {
    // Cards with no image — a text step's — are ready the moment they exist.
    items = items.filter(function (item) { return item && item.img; });
    var remaining = items.length;
    var fired = false;
    function finish() {
      if (fired) return;
      fired = true;
      clearTimeout(timer);
      done();
    }
    function one() {
      remaining -= 1;
      if (remaining <= 0) finish();
    }
    if (!remaining) { finish(); return; }
    var timer = setTimeout(finish, DECODE_TIMEOUT_MS);
    items.forEach(function (item) {
      var img = new Image();
      preloaded[item.img] = true;
      img.src = item.img;
      // Failures resolve too: a broken image gets its placeholder from
      // cardNode, and holding the quiz for a 404 helps nobody.
      if (img.decode) { img.decode().then(one, one); return; }
      img.onload = img.onerror = one;
    });
  }

  // The next step is the next step whatever the reader taps, so there is one
  // set of images to warm rather than a branch per card. Drawing the pair here
  // rather than at render time keeps that true now that a step has several:
  // two images are warmed, not every variant of the step.
  //
  // An adaptive step is the exception and has to stay one. Its answer depends
  // on the choice being made right now, so resolving it here would read the
  // scores one tap out of date and then remember the wrong pair. It warms
  // every variant instead and pays for that in bytes rather than in showing
  // the reader a pair the rule did not pick.
  function prepareNext() {
    var index = step + 1;
    // The beat that fires the moment this step is answered. Every other
    // interstitial draws frames the browser already has — the echo row hands
    // back images that were on screen seconds ago — but a flash brings its
    // own, and a memorise screen that paints late is one the reader is given
    // less time to read than the config said it would be.
    var flash = flashAt(index);
    if (flash) {
      flash.flash.images.forEach(function (g) { preload(g.img); });
      // The lid a reveal closes with. It is not one of the frames, so nothing
      // else warms it, and it is painted mid-animation where a late decode is
      // a blank cell in the middle of the one move the round is about.
      if (flash.reveal) preload(flash.reveal.closed_img);
    }
    var st = stepAt(index);
    if (!st) return;
    // The next step's art, with the next step's cards.
    var art = stepArt(st);
    if (art) preload(art.img);
    if (st.adaptive) {
      pairsOf(st).forEach(function (p) {
        (p.images || []).forEach(function (g) { preload(g.img); });
      });
      return;
    }
    var next = resolveStep(index);
    if (next) next.images.forEach(function (g) { preload(g.img); });
  }

  // --- swipe screen --------------------------------------------------------

  function cardNode(item, index) {
    var card = document.createElement("button");
    card.type = "button";
    card.className = "card";
    card.style.setProperty("--i", index);
    // The label is the only human name these images have — "Choose s1a" told
    // a screen reader nothing.
    card.setAttribute("aria-label", fillWords(
      words("swipe.card_aria", "Choose {label}"),
      { label: item.label || item.id }));

    // A text step's card is its label and nothing else: no image node, so
    // no placeholder for a missing one and no badge over it. The corner tick
    // and the tap are the same as every other card's.
    if (isTextStep(stepAt(step))) {
      card.className = "card is-text";
      if (typeof item.tone === "string" && TONES[item.tone] === true) {
        card.className += " tone-" + item.tone;
      }
      var words_ = document.createElement("span");
      words_.className = "card-text";
      words_.setAttribute("aria-hidden", "true");   // the button already says it
      words_.textContent = item.label || "";
      // A letter for the row, by where it was dealt, on a step that asks for
      // them; or the card's own icon, by key, where it names one. Both go
      // ahead of the words, and neither exists for a card that asks for
      // neither.
      if ((stepAt(step) || {}).letters === true) {
        var letter_ = document.createElement("span");
        letter_.className = "card-letter";
        letter_.setAttribute("aria-hidden", "true");
        letter_.textContent = String.fromCharCode(65 + index);
        card.appendChild(letter_);
      }
      var icon_ = iconNode(item.icon);
      if (icon_) {
        var holder_ = document.createElement("span");
        holder_.className = "card-icon";
        holder_.setAttribute("aria-hidden", "true");
        holder_.appendChild(icon_);
        card.appendChild(holder_);
      }
      card.appendChild(words_);
      // A second, quieter line under the answer, where the card names one.
      if (typeof item.sub === "string" && item.sub) {
        var sub_ = document.createElement("span");
        sub_.className = "card-sub";
        sub_.setAttribute("aria-hidden", "true");
        sub_.textContent = item.sub;
        card.appendChild(sub_);
      }
      // A short fact pinned to the far side of the row ("3–7h").
      if (typeof item.badge === "string" && item.badge) {
        var badge_ = document.createElement("span");
        badge_.className = "card-badge";
        badge_.setAttribute("aria-hidden", "true");
        badge_.textContent = item.badge;
        card.appendChild(badge_);
        card.setAttribute("aria-label",
                          card.getAttribute("aria-label") + ", " + item.badge);
      }
      var tick = document.createElement("span");
      tick.className = "check";
      tick.setAttribute("aria-hidden", "true");
      tick.textContent = "\u2713";
      card.appendChild(tick);
      card.addEventListener("click", function () { choose(item, card); });
      return card;
    }

    var img = document.createElement("img");
    img.className = "card-img";
    img.alt = "";
    img.decoding = "async";
    img.loading = "eager";
    img.onerror = function () {
      var ph = document.createElement("div");
      ph.className = "card-img card-placeholder";
      ph.textContent = item.id;
      if (img.parentNode) img.parentNode.replaceChild(ph, img);
    };
    img.src = item.img;

    card.appendChild(img);

    // Some funnels name every card on screen, permanently, rather than only
    // in the chip that lands after a tap. A zodiac grid of twelve glyphs is
    // unreadable without it — the reader is looking for their own sign, not
    // comparing pictures — where a kitchen pair is a photograph that would
    // only be covered up by a word. So it is a funnel-level flag, and a
    // config without it renders exactly what it always did.
    //
    // `badge` is the only mode. The first attempt at this put the name across
    // the middle of the card over a scrim, and on a phone the scrim muddied
    // every frame and sat on top of the sign glyph — the art is the product,
    // and a label that dims it is a label that costs more than it earns. The
    // pill sits under the picture instead and touches nothing.
    if (labelMode() === "badge" && item.label) {
      var name = document.createElement("span");
      name.className = "card-name";
      name.setAttribute("aria-hidden", "true");   // the button already says it
      name.textContent = item.label;
      card.appendChild(name);
    }

    var check = document.createElement("span");
    check.className = "check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = "\u2713";
    card.appendChild(check);

    card.addEventListener("click", function () { choose(item, card); });
    return card;
  }

  // How far apart the cards land. Left to right at ENTER_STAGGER_MS each, but
  // the last card must still arrive promptly: six of them at 50ms would put the
  // bottom-right board a quarter of a second behind the top-left one, which
  // stops reading as one set arriving and starts reading as a list loading.
  // The whole set is inside ENTER_STAGGER_CAP_MS however many there are.
  function enterStagger(count) {
    if (count < 2) return ENTER_STAGGER_MS;
    return Math.min(ENTER_STAGGER_MS, ENTER_STAGGER_CAP_MS / (count - 1));
  }

  function renderStep() {
    var st = stepAt(step);
    el.cards.innerHTML = "";
    el.cards.classList.remove("is-picking", "is-leaving");
    var fmt = stepFormat(st);
    // One class per known grid, off the table above. A pair carries none of
    // them, which is what it carried before, and a format added to the table
    // gets its class without this line being touched again.
    GRID_NAMES.forEach(function (name) {
      el.cards.classList.toggle("is-" + name, fmt === name);
    });
    // One confirmation per tap. Where the mode draws a mark over the middle
    // of the card, the corner badge that would otherwise pop under it is the
    // same statement twice, so the stylesheet takes it off behind this class.
    el.cards.classList.toggle("is-check", labelMode() === "check");
    // Read by the per-card animation-delay. An engine.js that predates this
    // sets nothing and the CSS falls back to its own default, which is the
    // uncapped per-card figure — later, never broken.
    el.cards.style.setProperty("--stagger", enterStagger(pair.length) + "ms");
    pair.forEach(function (item, i) {
      el.cards.appendChild(cardNode(item, i));
    });
    // The clock a reaction is measured against starts here, with the cards in
    // the document, rather than at the top of the step change: what it is for
    // is time spent in front of the question, not time spent decoding it.
    shownAtMs = nowMs();
    timedOut = false;
    // The clock, on the steps that have one. Started here, with the cards
    // already decoded and in the document, for the same reason the mark above
    // is taken here.
    startStepTimer(st);
    setStepKicker(st);
    setCaption((st && st.question) || "");
    setStepExtras(st);
    setStepArt(st);
    renderProgress();
    prepareNext();
  }

  // Two optional lines a step may carry: a counter chip above everything in
  // the stage, and a sentence under the question. No node is built for either
  // until some step names one, so a funnel that names neither has neither.
  // An icon a config names by key, drawn from the path the same config holds
  // for it under `icons`. A 24-unit grid, stroked, never filled. A key the
  // table does not carry draws nothing, and a funnel with no table has no
  // icons at all.
  function iconNode(key) {
    var table = cfg && cfg.icons;
    if (!table || typeof key !== "string"
        || !Object.prototype.hasOwnProperty.call(table, key)) return null;
    var d = table[key];
    if (typeof d !== "string" || !/^[MmLlHhVvCcSsQqTtAaZz0-9 ,.\-]+$/.test(d)) {
      return null;
    }
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "mz-icon");
    svg.setAttribute("data-icon", key);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
    return svg;
  }

  // --- the score strip ---------------------------------------------------------
  //
  // One segment for each step that answers back, coloured by how it went, on
  // a funnel that carries `swipe.score_strip`. `fbResults` is filled by
  // `runFeedback`, in walk order, and read by nothing else.
  var fbResults = [];

  function feedbackSteps() {
    return ((cfg && cfg.swipe && cfg.swipe.steps) || []).filter(function (s) {
      return s && typeof s.why === "string" && s.why;
    });
  }

  function setStrip(st) {
    var block = cfg && cfg.swipe && cfg.swipe.score_strip;
    var on = !!(block && typeof block === "object" && feedbackFor(st));
    if (on && !el.stepStrip && el.stage) {
      el.stepStrip = elm("div", "step-strip");
      el.stepStrip.id = "step-strip";
      el.stepStrip.setAttribute("role", "img");
      el.stage.insertBefore(el.stepStrip, el.stage.firstChild);
    }
    if (!el.stepStrip) return;
    el.stepStrip.hidden = !on;
    if (!on) return;
    var all = feedbackSteps();
    var here = all.indexOf(st);
    var hit = 0;
    var miss = 0;
    var row = elm("span", "step-strip-row");
    all.forEach(function (unused, i) {
      var seg = elm("i", "step-strip-seg");
      if (i < fbResults.length) {
        seg.classList.add(fbResults[i] ? "is-hit" : "is-miss");
        if (fbResults[i]) hit += 1; else miss += 1;
      } else if (i === here) {
        seg.classList.add("is-current");
      }
      row.appendChild(seg);
    });
    el.stepStrip.textContent = "";
    el.stepStrip.appendChild(row);
    el.stepStrip.appendChild(elm("span", "step-strip-count", fillWords(
      block.label || "{n}", { n: hit })));
    el.stepStrip.setAttribute("aria-label", fillWords(block.aria || "", {
      hit: hit, miss: miss, left: all.length - hit - miss
    }));
  }

  function setStepExtras(st) {
    setStrip(st);
    // A step with a name of its own: an icon in a square, a line over the
    // name, the name. Above the question, and only where a step carries one.
    var title = (st && typeof st.title === "string") ? st.title : "";
    if (title && !el.stepHead && el.caption && el.caption.parentNode) {
      el.stepHead = elm("div", "step-head");
      el.stepHead.id = "step-head";
      el.caption.parentNode.insertBefore(el.stepHead, el.caption);
    }
    if (el.stepHead) {
      el.stepHead.hidden = !title;
      el.stepHead.textContent = "";
      if (title) {
        var art = iconNode(st.icon);
        if (art) {
          var square = elm("span", "step-head-icon");
          square.appendChild(art);
          el.stepHead.appendChild(square);
        }
        var words = elm("div", "step-head-words");
        if (typeof st.title_kicker === "string" && st.title_kicker) {
          words.appendChild(elm("p", "step-head-kicker", st.title_kicker));
        }
        words.appendChild(elm("h2", "step-head-title", title));
        el.stepHead.appendChild(words);
      }
    }
    // A line at the foot of the step.
    var foot = (st && typeof st.foot === "string") ? st.foot : "";
    if (foot && !el.stepFoot && el.stage) {
      el.stepFoot = elm("p", "step-foot");
      el.stepFoot.id = "step-foot";
      el.stage.appendChild(el.stepFoot);
    }
    if (el.stepFoot) {
      el.stepFoot.hidden = !foot;
      el.stepFoot.textContent = foot;
    }
    var chip = (st && typeof st.chip === "string") ? st.chip : "";
    if (chip && !el.stepChip && el.stage) {
      el.stepChip = elm("p", "step-chip");
      el.stepChip.id = "step-chip";
      el.stage.insertBefore(el.stepChip, el.stage.firstChild);
    }
    if (el.stepChip) {
      el.stepChip.hidden = !chip;
      el.stepChip.textContent = chip;
    }
    var sub = (st && typeof st.sub === "string") ? st.sub : "";
    if (sub && !el.stepSub && el.caption && el.caption.parentNode) {
      el.stepSub = elm("p", "step-sub");
      el.stepSub.id = "step-sub";
      el.caption.parentNode.insertBefore(el.stepSub, el.caption.nextSibling);
    }
    if (el.stepSub) {
      el.stepSub.hidden = !sub;
      el.stepSub.textContent = sub;
    }
  }

  // A line over the question, naming where in the walk this step sits — the
  // round it belongs to and which of that round's questions it is. On a walk
  // of four rounds the question alone does not say: four steps running ask
  // "which one did you just see?", and without this the reader cannot tell
  // the first from the last.
  //
  // Above the caption, inside the stage, so it is the first thing in the
  // block the question heads and it is on screen for as long as the step is.
  // A step that names none renders exactly what it always did: no node is
  // built for it at all until some step asks for one, and it is hidden again
  // the moment a step without one comes up.
  // Whether the round line is drawn as a line or as a pill with a counter in
  // it. One funnel asks; every other one keeps the line it had.
  function roundPill() {
    return !!(cfg && cfg.swipe && cfg.swipe.round_pill);
  }

  function setStepKicker(st) {
    var text = (st && st.kicker) || "";
    var node = el.stepKicker;
    if (!text) {
      if (node) node.hidden = true;
      return;
    }
    if (!node) {
      if (!el.stage || !el.caption) return;
      node = elm("p", "step-kicker");
      node.id = "step-kicker";
      el.stage.insertBefore(node, el.caption);
      el.stepKicker = node;
    }
    node.hidden = false;
    node.textContent = "";
    node.classList.toggle("is-pill", roundPill());
    if (!roundPill()) {
      node.textContent = text;
      return;
    }
    fillPill(node, text);
    // The pill drawn here is the one that holds the space. What the reader
    // sees is the single node the glider carries over the top of it.
    node.classList.add("is-slot");
    pillText = text;
    movePill();
  }

  // "ROUND 2 · SPATIAL · 3/4" is two things: where in the walk this is, and
  // how far through that round. The split is on the LAST separator, because
  // the round's own name has one in it.
  //
  // What follows that separator becomes the badge only if it LOOKS like a
  // counter. The rule used to be "whatever follows it", which was right for
  // every kicker a step carries and wrong for every kicker a screen between
  // rounds carries: "ROUND 4 · FOCUS" would have put the word FOCUS in the
  // badge. Both that and "COMPUTING" are all label and no counter now, which
  // is also what the two warm-up steps would be if they were written that way.
  var PILL_COUNT_RE = /^\d+\/\d+$/;

  function pillParts(text) {
    var cut = text.lastIndexOf("·");
    var tail = cut < 0 ? "" : text.slice(cut + 1).trim();
    if (!PILL_COUNT_RE.test(tail)) {
      return { label: text.trim(), count: "" };
    }
    return { label: text.slice(0, cut).trim(), count: tail };
  }

  function fillPill(node, text) {
    var parts = pillParts(text);
    node.textContent = "";
    node.appendChild(elm("span", "step-kicker-text", parts.label));
    if (parts.count) {
      node.appendChild(elm("span", "step-kicker-count", parts.count));
    }
    return node;
  }

  // --- the pill that follows the reader ---------------------------------------
  //
  // One node for the whole walk. Each screen that names a round renders its
  // own pill and then makes it invisible; the node below sits over whichever
  // of those is on screen and slides between their positions. A copy rather
  // than a move, because a node that travelled between two screens would take
  // its box with it and the question under it would jump by the pill's height
  // every time it left.
  //
  // Everything here is gated on `swipe.round_pill`. A funnel that does not
  // ask for the pill never builds the layer, and nothing in this section can
  // reach it.
  var PILL_GLIDE_MS = 450;
  var PILL_PULSE_MS = 400;
  // The travel's own curve: slow to leave, slow to arrive, and no overshoot
  // at either end. The pill is not a thing being thrown across the screen,
  // it is a label following the reader, and a springy curve reads as a
  // notification rather than as the same object moving.
  var PILL_EASE = "cubic-bezier(0.25, 0.1, 0.25, 1)";
  // The one correction a screen change is allowed, applied when the glide
  // ends and the slot has moved under it. Short, because it is a few pixels;
  // eased, because a few pixels jumping under the reader's eye is the whole
  // reason the correction exists.
  var PILL_SETTLE_MS = 140;
  // How long the pill waits for the screen it landed on to stop moving. The
  // screens play their own entrances and a memorise screen counts itself in,
  // so the slot is still travelling for a moment after the pill arrives; this
  // is the cap on how long that is given before it settles anyway.
  var PILL_QUIET_MS = 250;
  // A move longer than this share of the screen's diagonal is not a move.
  // Nothing on this walk travels that far, so a target that says so is a
  // measurement taken of the wrong thing — a rect read before layout, a
  // screen that was still hidden — and the pill is placed rather than flown.
  var PILL_MAX_TRAVEL = 0.6;

  var pillText = "";          // what it should say, set by whoever owns it
  var pillShown = null;       // what it is actually saying now
  var pillPos = null;         // where it is now, in the layer's coordinates
  var pillRound = null;       // the round it last named, for the pulse
  var pillPulse = null;
  var pillAim = null;         // the one frame a re-aim is queued on
  var pillSnap = false;       // that queued aim is a placement, not a glide
  var pillFlight = false;     // a glide is running right now
  var pillQuiet = null;       // the settle waiting for the screen to hold still
  var pillLanded = null;      // the net under `transitionend`
  var pillIdle = null;

  function pillNode() {
    if (el.pill) return el.pill;
    var layer = elm("div", "pill-layer");
    layer.id = "pill-layer";
    // Read out twice otherwise: the slot under it is the one in the reading
    // order, and this is a picture of that slot.
    layer.setAttribute("aria-hidden", "true");
    // Two nodes, not one: the glide is a translate and the pulse is a scale,
    // and a single element can only carry one transform. The outer one
    // travels, the inner one beats.
    var carrier = elm("div", "pill-float");
    var node = elm("p", "step-kicker is-pill");
    // Taken off when it finishes, so the class means "beating now" rather
    // than "has beaten at some point" — which is what lets a re-place tell a
    // pending beat from a spent one.
    node.addEventListener("animationend", function () {
      node.classList.remove("is-pulse");
    });
    // The end of a glide is the one moment a correction is allowed, and the
    // only moment the pill is known to be standing still.
    carrier.addEventListener("transitionend", function (ev) {
      if (ev.target !== carrier || ev.propertyName !== "transform") return;
      pillFlight = false;
      aimPill();
    });
    carrier.appendChild(node);
    layer.appendChild(carrier);
    document.body.appendChild(layer);
    el.pillLayer = layer;
    el.pillFloat = carrier;
    el.pill = node;
    // A memorise screen builds itself in phases — it counts in, shows its
    // frames, drops a lid — and the block those sit in is centred in the
    // column, so the slot moves under the pill as each phase lands.
    //
    // Watched as changes to the screen rather than as a resize of one box:
    // the block the kicker sits in is `display: contents` on this funnel and
    // so has no box to observe, and what actually moves the slot is a class
    // going on and a grid being appended. Both are mutations. Everything goes
    // through the same single aimer, so a phase change during a glide cannot
    // write a second transform on the same frame.
    var mid = document.getElementById("screen-interstitial");
    if (mid && window.MutationObserver) {
      new MutationObserver(function () { aimPill(); }).observe(mid, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ["class", "hidden"]
      });
    }
    return node;
  }

  // Whichever screen is up, and only if its pill actually has a box: during
  // the intro card the step's pill is `display: none`, and a rectangle of
  // zeroes is not a place to move to.
  function pillSlot() {
    var node = document.querySelector(".screen.is-active .step-kicker.is-slot");
    return node && node.offsetWidth ? node : null;
  }

  function hidePill() {
    if (el.pillLayer) el.pillLayer.hidden = true;
    // Where it was is no longer a place it can come from. The next time it is
    // wanted it is PLACED, never flown in from wherever the walk left it.
    pillPos = null;
    pillShown = null;
    pillFlight = false;
    clearTimeout(pillQuiet);
  }

  // The one way anything asks the pill to move. Everything — a step change,
  // a screen opening, the memorise screen changing shape under it, a rotation
  // — comes through here, and here queues exactly one measurement on the next
  // frame. Two callers on one frame are one move; nothing writes a transform
  // twice in a frame; and the measurement happens after the browser has laid
  // the new screen out rather than in the same task that mounted it.
  function aimPill(instant) {
    if (!roundPill()) return;
    if (instant) pillSnap = true;
    if (pillAim || !window.requestAnimationFrame) {
      if (!window.requestAnimationFrame) placePill();
      return;
    }
    pillAim = requestAnimationFrame(function () {
      pillAim = null;
      placePill();
    });
  }

  // Kept for the callers that read as "put the pill here": one name for the
  // request, one place that answers it.
  function movePill(instant) {
    aimPill(instant);
  }

  // Whether the pill is somewhere a glide could honestly start from: on the
  // page, on screen, and with a position this run actually measured. Anything
  // else is placed instead — a pill that animates in from off the edge is the
  // bug this answers, and it does not matter which of the ways of losing a
  // position produced it.
  function pillGrounded() {
    if (!pillPos || !el.pillLayer || el.pillLayer.hidden) return false;
    var box = el.pillFloat.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    return box.right > 0 && box.bottom > 0
      && box.left < (window.innerWidth || 0)
      && box.top < (window.innerHeight || 0);
  }

  function pillFar(x, y) {
    var w = window.innerWidth || 0;
    var h = window.innerHeight || 0;
    var far = Math.sqrt(w * w + h * h) * PILL_MAX_TRAVEL;
    var dx = pillPos.x - x;
    var dy = pillPos.y - y;
    return Math.sqrt(dx * dx + dy * dy) > far;
  }

  // The measurement and the single write. Never called directly: `aimPill`
  // owns when this runs, which is once a frame at most.
  function placePill() {
    if (!roundPill() || !pillText) return;
    var snap = pillSnap;
    pillSnap = false;
    var slot = pillSlot();
    if (!slot) return;
    var node = pillNode();
    var fresh = el.pillLayer.hidden;
    el.pillLayer.hidden = false;
    fillPill(node, pillText);
    // Measured with this screen's own text already in it, so the two boxes
    // are the same width and what plays is a move rather than a move and a
    // resize at the same time. Rounded to whole pixels, so the pill comes to
    // rest on the same grid the slot under it is drawn on.
    var base = el.pillLayer.getBoundingClientRect();
    var box = slot.getBoundingClientRect();
    var x = Math.round(box.left - base.left);
    var y = Math.round(box.top - base.top);
    var still = !!pillPos && pillPos.x === x && pillPos.y === y;
    // Nothing to say and nowhere to go.
    if (still && pillText === pillShown) return;
    // A glide is running. Its target has moved, which is what the settle at
    // the end of it is for — writing a second transform now would restart the
    // travel from wherever it had got to, which is the tremble.
    if (pillFlight && !snap) return;
    pillShown = pillText;
    // Placed rather than played: a first appearance, a return after the pill
    // was sent away, a rotation, a pill that is not on screen to move from,
    // and a "move" longer than anything on this walk could be.
    var moved = !snap && !fresh && pillGrounded() && !still && !pillFar(x, y);
    el.pillFloat.style.transition = moved
      ? "transform " + PILL_GLIDE_MS + "ms " + PILL_EASE
      : "none";
    el.pillFloat.style.transform = "translate(" + x + "px, " + y + "px)";
    if (!moved) {
      // Read back, so the placement is committed before anything can put a
      // transition back on the element. Without it a transition set later in
      // the same frame can catch the write and play it as a move.
      void el.pillFloat.offsetWidth;
    }
    pillPos = { x: x, y: y };
    pillFlight = moved;
    // `transitionend` is what normally clears this. A transition that is
    // interrupted — the element hidden, the property overwritten — never
    // reports one, and a pill that believed itself in flight for the rest of
    // the walk would stop following its slot entirely.
    clearTimeout(pillLanded);
    if (moved) {
      pillLanded = setTimeout(function () {
        pillFlight = false;
        aimPill();
      }, PILL_GLIDE_MS + 80);
    }
    // Promoted for the length of the move and put back down after it. Left on
    // permanently it is a compositor layer held for a walk the pill spends
    // most of standing still, which is the cost this hint is supposed to buy
    // its way out of.
    liftPill(moved ? PILL_GLIDE_MS : 0);
    beatPill(pillParts(pillText).label, moved ? PILL_GLIDE_MS : 0);
    quietPill();
  }

  function liftPill(travel) {
    if (!el.pillFloat) return;
    el.pillFloat.style.willChange = "transform";
    clearTimeout(pillIdle);
    pillIdle = setTimeout(function () {
      if (el.pillFloat) el.pillFloat.style.willChange = "auto";
    }, travel + PILL_SETTLE_MS + 120);
  }

  // The screen the pill just landed on is still moving: it plays its own
  // entrance, and a memorise screen decides between a count-in and its frames
  // a moment later. Rather than re-reading the target on thirty frames and
  // correcting on any of them, the pill waits for that screen to stop — its
  // own animation ending, or a quarter of a second, whichever comes first —
  // and then aims once.
  function quietPill() {
    clearTimeout(pillQuiet);
    var screen = document.querySelector(".screen.is-active");
    var done = function () {
      clearTimeout(pillQuiet);
      if (screen) screen.removeEventListener("animationend", done);
      // Through the aimer, so it is still one measurement on one frame; and
      // through `pillFlight`, so a glide still in the air keeps its target
      // until it lands.
      aimPill();
    };
    if (screen) screen.addEventListener("animationend", done);
    pillQuiet = setTimeout(done, PILL_QUIET_MS);
  }

  // The round a pill is naming, as the reader sees it. The stylesheet sets
  // the pill in capitals, so a screen writing "Round 4 · Focus" and a step
  // writing "ROUND 4 · FOCUS" are the same round on the page and have to be
  // the same round here — otherwise the round that first appears on the
  // screen between rounds beats twice, once there and once on the step after.
  function roundKey(label) {
    return label.replace(/\s+/g, " ").trim().toUpperCase();
  }

  // A beat says a new round starts now. The screen that comes up after the
  // last step starts nothing: it changes the words on the pill and says
  // nothing about them.
  function pillBeats() {
    return step < ((cfg && cfg.swipe && cfg.swipe.pairs_count) || 0);
  }

  // One beat when the round changes, and only then: the counter moving from
  // 1/4 to 2/4 is the same round still, and a pill that jumped at every step
  // would be a pill nobody looks at. Five rounds, five beats — the warm-up
  // arriving counts, because a pill appearing is the round it names changing
  // from nothing to something.
  //
  // Played after the glide has landed rather than with it, so the two read as
  // one movement: it arrives, then it announces itself.
  function beatPill(label, delay) {
    var key = roundKey(label);
    // The same round again — a counter tick, or the pill re-placed because a
    // screen settled under it — leaves whatever beat is already pending
    // alone. Only a change cancels one and schedules another.
    if (key === pillRound) return;
    pillRound = key;
    clearTimeout(pillPulse);
    if (el.pill) el.pill.classList.remove("is-pulse");
    if (!pillBeats()) return;
    pillPulse = setTimeout(function () {
      if (!el.pill) return;
      // Removed, reflowed, added: the class may still be on the node from the
      // round before, and adding a class that is already there plays nothing.
      el.pill.classList.remove("is-pulse");
      void el.pill.offsetWidth;
      el.pill.classList.add("is-pulse");
      // A net for the reader who asked for less motion: there the beat is
      // turned off in the stylesheet, so no animation ever ends and the
      // listener that takes the class back off is never called.
      pillPulse = setTimeout(function () {
        if (el.pill) el.pill.classList.remove("is-pulse");
      }, PILL_PULSE_MS + 60);
    }, delay);
  }

  // The pill is placed in pixels, so a rotation or a keyboard changes where
  // its slot is without changing anything that would move it. Re-placed
  // without the glide: this is not a step change, it is the same position
  // measured again.
  window.addEventListener("resize", function () {
    if (el.pillLayer && !el.pillLayer.hidden) movePill(true);
  });

  // The caption is the step's own question, so it changes on every pair.
  //
  // It fades out with the outgoing set and back in with the incoming one, so it
  // is restarted unconditionally — two steps that happen to ask the same
  // question still need the second half of that crossfade, and an early return
  // on matching text would leave the line faded out and never bring it back.
  function setCaption(text) {
    el.caption.textContent = text;
    el.caption.classList.remove("is-enter", "is-exit");
    void el.caption.offsetWidth;        // restart the animation
    el.caption.classList.add("is-enter");
  }

  function fillPips(host, total) {
    if (!host) return;
    if (host.childElementCount !== total) {
      host.innerHTML = "";
      for (var i = 0; i < total; i++) {
        var pip = document.createElement("span");
        pip.className = "pip";
        host.appendChild(pip);
      }
    }
    for (var j = 0; j < total; j++) {
      var node = host.children[j];
      // Adding is-done re-triggers its pop animation, so only completed pips
      // that were not already done will pop.
      node.classList.toggle("is-done", j < step);
      node.classList.toggle("is-current", j === step);
    }
  }

  // Two rows now — the swipe screen's and the interstitial's. An interstitial
  // sits between two steps rather than beside them, so the count carries
  // across it instead of disappearing and coming back.
  function renderProgress() {
    var total = cfg.swipe.pairs_count;
    var current = Math.min(step + 1, total);
    var label = current + " of " + total;
    // A step may say where it is in its own words ("Scenario 3 of 8").
    var here = stepAt(step);
    if (here && typeof here.progress_label === "string" && here.progress_label) {
      label = here.progress_label;
    }

    fillPips(el.pips, total);
    fillPips(el.midPips, total);
    el.progressLabel.textContent = label;
    if (el.midProgressLabel) el.midProgressLabel.textContent = label;
  }

  // The label lands in the middle of the card that was tapped, over a wash
  // that dims the photograph under it.
  //
  // It used to straddle the card's top edge, anchored to the row and offset
  // left or right by half its width. That worked for a pair and for nothing
  // else: on a four-up it sat over the card above, and on a six-up over two of
  // them. Putting it inside the card removes the arithmetic \u2014 the chip is a
  // centred box in the only element it was ever about, at any grid size.
  function showReaction(text, card) {
    if (!text || !card) return;
    var chip = document.createElement("div");
    chip.className = "reaction";
    chip.setAttribute("role", "status");

    var pill = document.createElement("div");
    pill.className = "reaction-pill";
    pill.appendChild(document.createTextNode(text));
    var tick = document.createElement("span");
    tick.className = "tick";
    tick.setAttribute("aria-hidden", "true");
    tick.textContent = "\u2713";
    pill.appendChild(tick);
    chip.appendChild(pill);
    card.appendChild(chip);
    // next frame, so the entry animation actually runs
    requestAnimationFrame(function () { chip.classList.add("is-in"); });
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  // Which pair was on screen and which side won. `shown` is in display order
  // rather than config order, because "the left one always wins" is a thing
  // worth being able to see in the readout. Nothing here is anyone's data —
  // it is which of our own photographs we put in front of them.
  function swipeExtra(index, item) {
    var st = stepAt(index);
    var picked = shownAt(index);
    if (!st || !picked || !st.id) return null;
    var extra = {
      pair: st.id + ":" + picked.id,
      shown: picked.images.map(function (g) { return g.id; }),
      chosen: item.id
    };
    // How long the question was on screen before it was answered. Tracking
    // and nothing else: it is not scored, it is not in `choices` or
    // `tag_scores`, and it never reaches /api/checkout — the report is
    // written from what somebody chose, not from how fast they chose it.
    //
    // Gated on the funnel asking for it, because /api/track validates a swipe
    // payload against a closed set of keys and refuses the whole event on a
    // key it does not know. Sending this from every funnel would drop every
    // swipe row the platform records; a funnel that names nothing sends
    // exactly the three fields it always has.
    if (timingTracked() && shownAtMs != null) extra.elapsed_ms = elapsedMs();
    // And whether anybody actually answered. A step the clock answered is a
    // real row — the card was scored, the walk went on — and reading the two
    // together is the only way to tell "chose the wrong one" from "ran out of
    // time", which on a memory round are different findings. Behind the same
    // key as the reaction above, for the same reason: /api/track refuses a
    // swipe payload carrying a field it was not taught.
    if (timingTracked() && timedOut) extra.timed_out = true;
    return extra;
  }

  // Whether this funnel records reaction times at all. One key, off the
  // config, and no funnel shipping today carries it.
  function timingTracked() {
    return !!(cfg && cfg.track_timing);
  }

  // Whether the times move the score: the number block names a speed table.
  // A funnel that tracks without scoring — the memory game — is not one.
  function speedScored() {
    return !!(cfg && cfg.brain_age && cfg.brain_age.speed);
  }

  // performance.now() where there is one, the wall clock where there is not.
  // Only ever read as a difference, so which of the two answered does not
  // matter to anything downstream.
  function nowMs() {
    return (window.performance && performance.now)
      ? performance.now() : Date.now();
  }

  // Whole milliseconds, clamped at both ends. It is written to a column and
  // read back as a number: a negative from a clock that stepped back, and a
  // tab left open over lunch, are both something other than a reaction.
  function elapsedMs() {
    var ms = Math.round(nowMs() - shownAtMs);
    return Math.max(0, Math.min(ms, ELAPSED_MAX_MS));
  }

  // --- a step with a clock on it ---------------------------------------------
  //
  // Most steps wait. A round where the answer is what somebody remembers has
  // to not wait, or the reader who cannot remember simply sits there until it
  // comes back to them, and the round stops measuring the thing it was for.
  //
  // Gated on the step naming both halves: how long, and which card the engine
  // is to press when nobody does. One without the other is not a timed step —
  // a clock that runs out onto nothing would leave the walk stopped on a
  // screen with no way forward, which is worse than no clock.

  // How long this step gives, clamped, or 0 for the steps every funnel has.
  function stepTimerMs(st) {
    var ms = st && st.timer_ms;
    if (typeof ms !== "number" || !isFinite(ms) || ms <= 0) return 0;
    if (!timeoutPick(st)) return 0;
    return Math.max(STEP_TIMER_MIN_MS, Math.min(ms, STEP_TIMER_MAX_MS));
  }

  // The card the clock presses. Looked up in what is actually on screen rather
  // than in the config's own list: a step deals shuffled, and an id that is
  // not in this run's draw is an id nobody could have tapped either.
  function timeoutPick(st) {
    // A step with versions of itself names the card per version: the clock
    // has to press a card that is on the screen, and the miss it presses
    // belongs to the version being played.
    var variant = variantOf(st);
    var want = (variant && variant.timeout_pick)
      || (st && st.timeout_pick);
    if (!want) return null;
    for (var i = 0; i < pair.length; i++) {
      if (pair[i].id === want) return pair[i];
    }
    return null;
  }

  function stopStepTimer() {
    if (stepTimer) {
      stepTimer.timer.stop();
      clearTimeout(stepTimer.id);
      if (stepTimer.node.parentNode) {
        stepTimer.node.parentNode.removeChild(stepTimer.node);
      }
    }
    stepTimer = null;
    if (el.swipe) el.swipe.classList.remove("step", "is-timed");
  }

  // Started with the cards in the document and not before: the reader is given
  // the seconds the config named to answer the question, not the seconds
  // between two steps.
  //
  // Above the cards, inside the stage, so the clock and the question are one
  // block and the hint under the cards stays where it is on every other step.
  function startStepTimer(st) {
    stopStepTimer();
    var ms = stepTimerMs(st);
    if (!ms) return;
    if (!el.stage || !el.cards) return;
    var timer = makeTimer();
    el.stage.insertBefore(timer.node, el.cards);
    if (el.swipe) el.swipe.classList.add("step", "is-timed");
    timer.start(ms);
    var id = setTimeout(function () { timeOut(st); }, ms);
    stepTimer = { timer: timer, node: timer.node, id: id, step: step };
  }

  // What the reader sees when nobody answered in time: the cards covered, a
  // cross, and one line. It is a beat rather than a screen — the step is
  // answered the moment it lifts — and it exists because a round that simply
  // moved on left the reader believing they had tapped something.
  //
  // Drawn inside the card row rather than over the stage: `.stage` is
  // `display: contents` and generates no box to position against, and the row
  // is the thing that was being answered and so the thing that gets covered.
  // The cross is two bars the stylesheet crosses rather than a glyph, because
  // a multiplication sign is a different weight in every system stack this
  // ships to and this one is the size of the card.
  function showTimeUp() {
    if (!el.cards) return null;
    var over = elm("div", "step-timeup");
    over.setAttribute("aria-live", "assertive");
    var mark = elm("span", "step-timeup-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.appendChild(elm("i"));
    mark.appendChild(elm("i"));
    over.appendChild(mark);
    over.appendChild(elm("p", "step-timeup-line",
                         words("swipe.timeup_line", "Time\u2019s up")));
    el.cards.appendChild(over);
    return over;
  }

  // The clock ran out. What happens is a tap on the card the config named —
  // the same path, the same scoring, the same hold — with one word added to
  // what is recorded, because a run where the answer was given by a stopwatch
  // is not a run where somebody chose.
  function timeOut(st) {
    if (!stepTimer || stepTimer.step !== step || picking) return;
    var item = timeoutPick(st);
    if (!item) { stopStepTimer(); return; }
    timedOut = true;
    // Kept beside the choices, and for the same reason they are: the result
    // page draws a strip of what happened round by round, and a round the
    // clock answered did not happen the way the others did.
    timedOutSteps.push((stepAt(step) || {}).id || "");
    stopStepTimer();
    // The row is locked while the cross is up. `picking` is the guard this
    // file already uses for "one tap per pair" and it is exactly what is
    // wanted: a tap during the beat does nothing, and the beat itself is not
    // a tap. It comes off the instant before the answer goes in, so `choose`
    // sees the same state it sees on a real one.
    picking = true;
    var over = showTimeUp();
    setTimeout(function () {
      if (over && over.parentNode) over.parentNode.removeChild(over);
      picking = false;
      // No card. Everything a tap does to the picture — the ring, the dim on
      // the others, the chip, the badge a `on_tap` step holds back — is the
      // engine showing somebody their own choice, and there was no choice
      // here. The scoring, the tracking and the advance are the tap's, to the
      // line; only the selection is withheld.
      choose(item, null);
    }, over ? TIMEUP_MS : 0);
  }

  function choose(item, card) {
    if (picking || !pair.length) return;   // one tap per pair
    picking = true;
    // Read before the counter moves and the pair is emptied: the step that
    // was answered and the cards it showed, for a step that answers back.
    var fbStep = stepAt(step);
    var fb = card ? feedbackFor(fbStep) : null;
    var fbShown = pair.slice();
    // Whoever got here first, the clock is done. A tap clears it; so does the
    // clock's own expiry, which arrives through this same function.
    stopStepTimer();
    // Read before the counter moves, because `labelMode` answers for the step
    // the reader is on and in three lines' time that will be the next one.
    var labels = labelMode();
    // Read before the counter moves: this describes the step just answered.
    var extra = swipeExtra(step, item);
    // A normal step asks what they want and scores the answer up. An inverse
    // step asks what they would never have, and the honest weight of "not
    // this" is smaller than the weight of "this" — a rejection narrows the
    // field, it does not choose. Half a point off, so a tag can end slightly
    // negative if the only thing anyone said about it was no.
    var weight = (stepAt(step) || {}).scoring === "inverse" ? -0.5 : 1;
    item.tags.forEach(function (t) { scores[t] = (scores[t] || 0) + weight; });
    chosen.push(item.id);
    var answered = (stepAt(step) || {}).id || "";
    step += 1;
    track("swipe", step, extra);
    // Kept for the result page, off the figure the event just carried and
    // only where the event carried one — so a funnel that sends no reaction
    // time records none either. After the tracking call on purpose: the
    // time is a fact about the run, never an input to what it scored.
    if (extra && extra.elapsed_ms != null) stepTimes[answered] = extra.elapsed_ms;
    pair = [];

    // Show the choice landing, and hold it, before anything moves. Tracking
    // already fired above at tap time — the hold must not shift analytics.
    if (fb) {
      // The step answers the tap itself, below; no mark, badge or chip.
      card.classList.add("is-chosen");
      el.cards.classList.add("is-picking");
    } else if (card) {
      card.classList.add("is-chosen");
      el.cards.classList.add("is-picking");
      // A step that names nothing until it is answered names it here: the
      // badge every other card would have carried all along, arriving on the
      // one card they picked. It is the reveal on this kind of step, so the
      // chip that would otherwise say the same word over the same picture
      // stands down — two labels on one card is one label too many.
      if (labels === "on_tap") {
        revealLabel(item, card);
      } else if (labels === "check") {
        // A funnel that puts no words on any card cannot answer a tap with
        // one either: the chip says the label out loud, and on a walk where
        // the art carries the whole question a word appearing over it is a
        // second thing to read under a clock. What lands instead says only
        // "this one", which is all the chip was ever for once the picture
        // means something on its own.
        markChosen(card);
      } else {
        // The chip names what they just chose, in the words the step used for
        // it. A tag-derived reaction had to guess at meaning the label already
        // states.
        setTimeout(function () { showReaction(item.label || "", card); },
                   REACTION_DELAY_MS);
      }
    }

    // The badge is worth nothing if the set leaves while it is still arriving,
    // so this one mode — and only this one — buys itself the time to be read.
    // No card means no badge to wait for: the clock answered, and nobody is
    // reading the name of a card they did not pick.
    var late = (card && labels === "on_tap") ? LABEL_FLASH_MS : 0;
    var reduced = prefersReducedMotion();
    var leave = function () {
      // The pip fills as the set leaves, not as the card is tapped. It used to
      // pop a second and a half before anything else moved, which read as a
      // fourth event in a step that only has three; on the exit it is the same
      // gesture as the cards, one row up.
      renderProgress();
      el.caption.classList.remove("is-enter");
      el.caption.classList.add("is-exit");
      el.cards.classList.add("is-leaving");
      setTimeout(function () {
        var mid = interstitialAfter(step);
        if (mid) { picking = false; openInterstitial(mid); return; }
        // `picking` stays set across the decode gate below: the outgoing cards
        // are still in the DOM and still buttons, and a tap landing on an
        // invisible one must not advance the quiz twice.
        advance();
      }, reduced ? SWAP_REDUCED_MS : EXIT_MS + EXIT_CHOSEN_MS);
    };
    if (fb) { runFeedback(fb, fbStep, item, fbShown, leave); return; }
    setTimeout(leave, (reduced ? HOLD_REDUCED_MS : holdMs()) + late);
  }

  // How long a chosen card is held before the set leaves. The platform's
  // figure, unless the funnel names its own.
  function holdMs() {
    var own = cfg && cfg.swipe && cfg.swipe.hold_ms;
    return (typeof own === "number" && own >= 0 && own <= 5000) ? own : HOLD_MS;
  }

  // --- a step that answers back ----------------------------------------------
  //
  // Opt-in twice over: the funnel carries a `swipe.feedback` block, and the
  // step carries a `why`. Such a step does not hold and leave on a tap; it
  // marks the right card, marks the tapped one if it was not the right one,
  // says in a panel under the cards which it was and why, and moves on by
  // itself after `swipe.feedback_ms`, or at once on a tap anywhere.
  //
  // The swipe event, the scores and the choice were all recorded before this
  // runs, by the same lines as on every other step, so nothing here can be
  // counted twice and nothing here is counted at all. A funnel without the
  // block never reaches this section.
  function feedbackFor(st) {
    var block = cfg && cfg.swipe && cfg.swipe.feedback;
    if (!block || typeof block !== "object") return null;
    if (!st || typeof st.why !== "string" || !st.why) return null;
    return block;
  }

  function runFeedback(block, st, item, shown, leave) {
    var suffix = (typeof block.hit_suffix === "string" && block.hit_suffix)
      ? block.hit_suffix : "_hit";
    function isHit(g) {
      return (g.tags || []).some(function (t) {
        return typeof t === "string" && t.slice(-suffix.length) === suffix;
      });
    }
    function flag(node, text) {
      var mark = elm("span", "card-flag", text);
      mark.setAttribute("aria-hidden", "true");
      node.appendChild(mark);
    }
    var good = isHit(item);
    // `flags: false` says the two states without the two words: the state
    // goes into the row's own label for a screen reader, and a row that
    // carries a letter trades it for a mark.
    var worded = block.flags !== false;
    function mark(node, text, key) {
      if (worded) { flag(node, text); return; }
      node.setAttribute("aria-label",
                        (node.getAttribute("aria-label") || "") + ". " + text);
      var letter = node.querySelector(".card-letter");
      var art = letter ? iconNode(key) : null;
      if (letter && art) {
        letter.textContent = "";
        letter.appendChild(art);
        letter.classList.add("is-mark");
      }
    }
    var nodes = el.cards.children;
    shown.forEach(function (g, i) {
      var node = nodes[i];
      if (!node) return;
      if (isHit(g)) {
        node.classList.add("is-right");
        mark(node, block.right || "Right", "check");
      } else if (g === item) {
        node.classList.add("is-wrong");
        mark(node, block.yours || "Your pick", "x");
      }
    });
    el.cards.classList.add("is-feedback");
    // How it went, for the strip and for the streak. Appended once a step:
    // this function runs once a tap, and a tap is taken once a step.
    fbResults.push(good);
    var streak = 0;
    for (var r = fbResults.length - 1; r >= 0 && fbResults[r]; r--) streak += 1;
    setStrip(st);
    // The question has been answered; a stylesheet may fold it away so that
    // what answers it fits on the screen.
    if (el.swipe) el.swipe.classList.add("is-answered");

    var panel = elm("div", "step-feedback " + (good ? "is-good" : "is-bad"));
    panel.id = "step-feedback";
    panel.setAttribute("role", "status");
    var verdict = elm("p", "step-feedback-head",
                      good ? (block.good || "Right call.")
                           : (block.bad || "Costly move."));
    if (good && streak >= 2 && typeof block.streak === "string"
        && block.streak) {
      verdict.appendChild(elm("span", "step-feedback-streak",
                              fillWords(block.streak, { n: streak })));
    }
    panel.appendChild(verdict);
    panel.appendChild(elm("p", "step-feedback-why", st.why));
    if (block.next !== false) {
      var next = elm("button", "step-feedback-next", block.next || "Next");
      next.type = "button";
      panel.appendChild(next);
    }
    el.cards.parentNode.insertBefore(panel, el.cards.nextSibling);

    var own = cfg.swipe.feedback_ms;
    var ms = (typeof own === "number" && own >= 0 && own <= 20000) ? own : 2000;
    // A bar that fills over the wait, and a line saying what happens next.
    var wait = null;
    var all = feedbackSteps();
    var line = (all.indexOf(st) === all.length - 1 && block.wait_last)
      || block.wait || "";
    if (typeof line === "string" && line) {
      wait = elm("div", "step-wait");
      wait.id = "step-wait";
      var track_ = elm("span", "step-wait-bar");
      var fill_ = elm("i", "step-wait-fill");
      fill_.style.animationDuration = ms + "ms";
      track_.appendChild(fill_);
      wait.appendChild(track_);
      wait.appendChild(elm("p", "step-wait-line", line));
      panel.parentNode.insertBefore(wait, panel.nextSibling);
    }

    var done = false;
    var timer = null;
    var armed = null;
    function go() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(armed);
      document.removeEventListener("click", go, true);
      if (panel.parentNode) panel.parentNode.removeChild(panel);
      if (wait && wait.parentNode) wait.parentNode.removeChild(wait);
      el.cards.classList.remove("is-feedback");
      if (el.swipe) el.swipe.classList.remove("is-answered");
      leave();
    }
    timer = setTimeout(go, ms);
    // A tap anywhere moves on, but not the tail of the tap that answered.
    armed = setTimeout(function () {
      if (!done) document.addEventListener("click", go, true);
    }, 350);
  }

  // The mark a `check` step answers a tap with: a circle over the middle of
  // the card they picked, held for exactly as long as the chip it replaces
  // was held, and gone with the set.
  //
  // Two bars rather than a tick glyph. A "\u2713" is whatever the font on the
  // device decided a tick looks like, at whatever weight that face gives it,
  // and this one is 44px across on top of a photograph — the same reason the
  // cross that covers a timed-out row is drawn rather than typed.
  //
  // Never reached without a card: the clock answers by calling `choose` with
  // none, and a run that ran out of time selected nothing to mark.
  function markChosen(card) {
    if (!card || card.querySelector(".card-check")) return;
    var mark = elm("span", "card-check");
    mark.setAttribute("aria-hidden", "true");   // the button already said it
    mark.appendChild(elm("i"));
    mark.appendChild(elm("i"));
    card.appendChild(mark);
  }

  // The label a `on_tap` step held back, on the card that was chosen. Same
  // node and same class the badge mode draws, so it is the same object in the
  // same place — it simply arrives late, and the stylesheet animates it in.
  function revealLabel(item, card) {
    if (!item.label || card.querySelector(".card-name")) return;
    var name = elm("span", "card-name is-late", item.label);
    name.setAttribute("aria-hidden", "true");   // the button already says it
    card.appendChild(name);
  }

  function advance() {
    var next = step >= cfg.swipe.pairs_count ? null : pairFor(step);
    if (!next) { picking = false; startResult(); return; }
    whenDecoded(withArt(next, step), function () {
      pair = next;
      renderStep();
      show("screen-swipe");
      // `renderStep` set the text, but it ran while this screen was still
      // hidden. The move belongs here, with the screen on and its slot
      // measurable.
      movePill();
      picking = false;
    });
  }

  // --- interstitials -------------------------------------------------------

  // A beat between steps that reads back what they have actually chosen. Every
  // number on it comes out of `scores`, which is the same object the result is
  // computed from — there is nothing here the run did not produce.

  // How far through the walk they are, 0..1. The accent bar draws to this and
  // {pct} is printed from it, so the sentence and the line under it can never
  // disagree about how far along the reader is.
  function progressRatio() {
    var total = cfg.swipe.pairs_count || 1;
    return Math.max(0, Math.min(1, step / total));
  }

  // The reader's own sign, for a line that opens on it.
  //
  // Which step asks for the sign is the funnel's business and is not named
  // here: the funnel has already declared, in `report.hook_slots`, which step
  // answers {sign} on the result page, and this reads that same declaration.
  // The label goes in as written rather than lowercased — it is opening a
  // sentence here, not landing in the middle of one — and the slot's own
  // fallback word is deliberately not used: "A sign looking for love" is a
  // hole with a word in it. A line that cannot be filled falls back to the
  // one it was written to personalise, which is `personalised`'s job below.
  function signWord() {
    var slot = ((cfg && cfg.report && cfg.report.hook_slots) || {}).sign;
    var item = slot && slot.step && imageById(chosenOnStep(slot.step));
    return (item && item.label) || "";
  }

  function fillTokens(text) {
    if (!text) return "";
    var tone = leaderOf(TONE_AXIS);
    var material = leaderOf(MATERIAL_AXIS);
    return String(text)
      .replace(/\{leading_trait\}/g, tone || "")
      .replace(/\{opposite\}/g, (tone && TONE_OPPOSITE[tone]) || "")
      .replace(/\{leading_material\}/g, material || "")
      .replace(/\{sign\}/g, signWord())
      .replace(/\{n\}/g, String(tone ? (scores[tone] || 0) : 0))
      .replace(/\{total\}/g, String(step))
      .replace(/\{pct\}/g, String(Math.round(progressRatio() * 100)));
  }

  // A template whose numbers cannot be derived yet is not shown at all. The
  // alternatives are a sentence with a hole in it or a figure we invented,
  // and this screen's entire claim is that it is reading what they chose.
  function canFill(entry) {
    var text = (entry.line || "") + " " + (entry.sub || "");
    if (/\{leading_trait\}|\{opposite\}/.test(text) && !leaderOf(TONE_AXIS)) {
      return false;
    }
    if (/\{leading_material\}/.test(text) && !leaderOf(MATERIAL_AXIS)) {
      return false;
    }
    if (/\{sign\}/.test(text) && !signWord()) return false;
    return true;
  }

  // Which tag an entry's `personal` axis resolves to for this run, or "".
  //
  // Two kinds. A scoring axis — element, energy — is accumulated over several
  // taps and answers with whichever tag leads outright; a tie or a silent
  // axis answers with nothing. A service prefix — purpose, bond — is scored
  // by nobody and answered by one tap, so the axis names the prefix.
  function personalTag(rule) {
    var axis = (rule && rule.axis) || "";
    if (!axis) return "";
    if (AXES[axis]) return soleLeaderOf(AXES[axis]) || "";
    return prefixTag(axis + "_");
  }

  // What a `personal` block is keyed on for this run, or "".
  //
  // Two kinds again. `axis` is the accumulated or service reading above.
  // `step` is the narrower one: the id of the card they tapped on a named
  // step, which is how a screen can answer a single question back rather than
  // a running total. A step they never reached answers with nothing, which is
  // the base line.
  function personalKey(rule) {
    if (rule && rule.step) return chosenOnStep(rule.step) || "";
    return personalTag(rule);
  }

  // The entry as this run should see it: its own line and sub replaced by the
  // pair written for what the run actually said, or the entry untouched.
  //
  // Both or neither, never half. A personalised line under the entry's own
  // sub would be two sentences about two different runs, and the sub is the
  // one that would look right while being wrong.
  function personalised(entry) {
    var rule = entry && entry.personal;
    var lines = rule && rule.lines;
    if (!lines || typeof lines !== "object") return entry;
    var tag = personalKey(rule);
    var pick = tag && Object.prototype.hasOwnProperty.call(lines, tag)
      ? lines[tag] : null;
    if (!pick || !pick.line) return entry;
    // A personalised line whose own token cannot be answered is not shown
    // half-filled and does not take the screen down with it: the entry it was
    // written to replace is the fallback, and it is already written.
    if (/\{sign\}/.test(pick.line + " " + (pick.sub || "")) && !signWord()) {
      return entry;
    }
    var out = {};
    for (var key in entry) {
      if (Object.prototype.hasOwnProperty.call(entry, key)) {
        out[key] = entry[key];
      }
    }
    out.line = pick.line;
    out.sub = pick.sub || "";
    return out;
  }

  function interstitialAfter(completed) {
    var list = (cfg && cfg.interstitials) || [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (entry && entry.after_step === completed && !midSeen[completed]) {
        // Personalised first, so the token check below is run against the
        // sentence that will actually be shown rather than the one it
        // replaced — and on the version of the screen this run is playing.
        var shown = personalised(variantEntry(entry));
        return canFill(shown) ? shown : null;
      }
    }
    return null;
  }

  // How long this entry holds the screen on its own, or 0 for the screen that
  // waits for a button. A funnel that names no timing is the funnel that has
  // always been here: the button renders, the four-second dismiss runs, and
  // nothing below this line applies to it.
  function autoAdvanceMs(entry, echoes) {
    var ms = entry && entry.auto_advance_ms;
    if (typeof ms !== "number" || !isFinite(ms) || ms <= 0) return 0;
    // A screen with a row on it has to outlast the row: the base beat is what
    // the words need, and every thumbnail after the first pushes the dismiss
    // back by its own stagger so the last one gets the moment the first got.
    var want = ms + (echoes || 0) * ECHO_STAGGER_MS;
    var ceiling = echoes ? ECHO_HOLD_MS : INTERSTITIAL_MS;
    // The one exception, and it is the template rather than the funnel:
    // a memorise screen is the question, not a beat between questions, and
    // holding it to the four seconds a sentence gets makes a six-up
    // unanswerable. Every other template keeps the ceiling it always had.
    if (entry.template === "flash") ceiling = FLASH_MAX_MS;
    return Math.max(AUTO_MIN_MS, Math.min(want, ceiling));
  }

  // The line over an interstitial's headline. On a funnel that asked for the
  // pill, EVERY interstitial draws it — the same component the step screen
  // draws, parsed the same way — so that moving between a step and a screen
  // between rounds is the pill moving and nothing else. A screen that names a
  // round with no counter in it gets a pill with no badge in it.
  //
  // Every funnel without `swipe.round_pill` renders exactly the line it
  // always did.
  function setMidKicker(entry) {
    var text = (entry && entry.kicker) || "";
    var host = el.midKicker;
    if (!host) return;
    host.textContent = "";
    host.classList.remove("is-pill-host");
    if (!(roundPill() && text)) {
      host.textContent = text;
      return;
    }
    host.classList.add("is-pill-host");
    var slot = elm("span", "step-kicker is-pill is-slot");
    fillPill(slot, text);
    host.appendChild(slot);
  }

  function openInterstitial(entry) {
    midSeen[entry.after_step] = true;
    midOpen = true;
    midAuto = !!autoAdvanceMs(entry);
    // The memorise screen. It is the one interstitial with nothing to read
    // back, so every part of this screen that reads something back is turned
    // off below rather than left to a config that happens not to fill it.
    var flash = isFlash(entry);
    // Defensive: an open landing on top of an open would otherwise leave the
    // first screen's dismiss running against the second one's copy.
    clearTimeout(midTimer);
    midTimer = null;
    setMidKicker(entry);
    el.midLine.textContent = fillTokens(entry.line || "");
    el.midSub.textContent = fillTokens(entry.sub || "");
    el.midSub.hidden = !entry.sub;
    el.midCta.textContent = entry.cta || "Continue analysis";
    el.midCta.hidden = midAuto;
    setCut(entry);
    // Kicker, line, grid. A subline on a flash is a sentence competing with
    // the frames somebody is being asked to hold in their head.
    if (flash) {
      el.midSub.textContent = "";
      el.midSub.hidden = true;
    }
    // The working row is the four-second screen's answer to looking idle. On
    // a two-second cut it is a second thing moving beside the accent and its
    // copy never reaches its second line, so the accent is the whole of it.
    if (midAuto) {
      stopWorking();
    } else {
      startWorking();
    }
    if (el.midWorking) el.midWorking.hidden = midAuto;
    setHandoff(flash ? "" : (entry.next || ""));
    renderProgress();
    // Counted before the screen is shown, because the dismiss is measured
    // from how many frames it has to get through.
    var echoes = setEcho(entry, midAuto);
    setFlash(entry);
    var auto = autoAdvanceMs(entry, echoes);
    // The accent and the entrance are both set after the screen is on, not
    // before it. A transition primed on a `display: none` subtree has no
    // layout to start from and arrives at its end value in one frame, which
    // is a bar that is simply already drawn.
    show("screen-interstitial");
    // With the screen on, so there is a box to measure. Every screen this
    // funnel draws names where in the walk the reader is, so the pill follows
    // them onto all of them rather than leaving and coming back.
    if (roundPill() && entry.kicker) {
      pillText = entry.kicker;
      movePill();
    } else {
      hidePill();
    }
    setAccent(entry, midAuto, echoes);
    playEntrance(midAuto);
    track("interstitial", step);
    // A flash is a sequence rather than a beat — a count-in, the frames, a lid
    // and a shuffle — and whichever phase is last owns the dismiss. It is
    // started here rather than built here because the timer's rail is a
    // transition, and a transition primed on a screen that is still
    // `display: none` arrives at its end value in one frame.
    if (flash) { startFlash(entry, auto); return; }
    // Its own beat, or four seconds and a button — whichever this entry asked
    // for. Either way a tap gets there first: a screen that only ever waits is
    // a screen somebody sits through.
    // A screen with something to read can ask to wait for its button.
    if (entry.hold === true && !auto) return;
    midTimer = setTimeout(closeInterstitial, auto || INTERSTITIAL_MS);
  }

  // The "many down to few" screen: two figures with an arrow between them
  // over the line, and a short list of locked rows under it. Built only for
  // an entry that carries a `cut` block; hidden again for any that does not.
  function setCut(entry) {
    var cut = entry && entry.cut;
    var on = !!(cut && typeof cut === "object");
    var screen = document.getElementById("screen-interstitial");
    if (screen && (on || el.midCut)) screen.classList.toggle("is-cut", on);
    if (!on) {
      if (el.midCut) el.midCut.hidden = true;
      if (el.midLocks) el.midLocks.hidden = true;
      return;
    }
    if (!el.midCut && el.midLine && el.midLine.parentNode) {
      el.midCut = elm("p", "mid-cut");
      el.midCut.setAttribute("aria-hidden", "true");
      el.midLine.parentNode.insertBefore(el.midCut, el.midLine);
    }
    if (!el.midLocks && el.midSub && el.midSub.parentNode) {
      el.midLocks = elm("ul", "mid-locks");
      el.midSub.parentNode.insertBefore(el.midLocks, el.midSub);
    }
    if (el.midCut) {
      el.midCut.hidden = false;
      el.midCut.textContent = "";
      el.midCut.appendChild(elm("span", "mid-cut-from", String(cut.from || "")));
      el.midCut.appendChild(elm("span", "mid-cut-arrow", "\u2192"));
      el.midCut.appendChild(elm("span", "mid-cut-to", String(cut.to || "")));
    }
    if (el.midLocks) {
      el.midLocks.hidden = false;
      el.midLocks.textContent = "";
      (Array.isArray(cut.rows) ? cut.rows : []).forEach(function (text) {
        var row = elm("li", "mid-lock");
        var ns = "http://www.w3.org/2000/svg";
        var icon = document.createElementNS(ns, "svg");
        icon.setAttribute("viewBox", "0 0 16 16");
        icon.setAttribute("aria-hidden", "true");
        var d = document.createElementNS(ns, "path");
        d.setAttribute("d", "M5 8V5.5a3 3 0 0 1 6 0V8M4 8h8v6H4z");
        icon.appendChild(d);
        row.appendChild(icon);
        row.appendChild(elm("span", "mid-lock-name", String(text)));
        row.appendChild(elm("span", "mid-lock-bar"));
        el.midLocks.appendChild(row);
      });
    }
  }

  function closeInterstitial() {
    if (!midOpen) return;               // the tap and the timer both land here
    midOpen = false;
    midAuto = false;
    clearTimeout(midTimer);
    midTimer = null;
    // A flash may have a count, a lid or a shuffle still queued. They are
    // cancelled as one: a swap that fired after this would be animating over
    // whatever screen came next.
    midPrepare = false;
    midReveal = false;
    midPrepareSkip = null;
    clearFlashSteps();
    if (flashParts) flashParts.timer.stop();
    stopWorking();
    advance();
  }

  // The tap that skips a self-advancing screen. Bound to the whole section
  // rather than to a control, because there is no control — and gated on the
  // mode, so on a funnel that renders the button a tap beside it still does
  // exactly nothing.
  //
  // A flash has phases, and they answer a tap differently. The count-in is
  // something to get past, so a tap goes straight to the frames. The reveal is
  // not: what the next step asks is where a thing ended up, and a reader who
  // skipped the shuffle is being asked a question they were not shown the
  // answer to. So a tap during it does nothing at all, which is the one place
  // on this platform where a tap is deliberately ignored.
  function tapInterstitial() {
    if (midPrepare) {
      if (midPrepareSkip) midPrepareSkip();
      return;
    }
    if (midReveal) return;
    if (midAuto) closeInterstitial();
  }

  // The one thing that moves on an auto screen: a rule that draws to how far
  // through the walk they are on an `almost` beat, and a spark that fires once
  // on the others. Built on first use, like the working row, so the shell
  // markup stays the shell markup.
  function setAccent(entry, auto, echoes) {
    var node = el.midAccent;
    // The rule is progress and stays whatever else is on the screen. The
    // spark is decoration, and on a screen handing back the reader's own
    // frames the frames are the accent — two things pulsing at once is one
    // too many.
    var bar = entry.template === "almost";
    // A flash carries its own countdown, which is the only thing on it that
    // should be moving: a spark beside it is a second clock the reader has to
    // work out they can ignore.
    if (isFlash(entry)) {
      if (node) node.hidden = true;
      return;
    }
    if (!auto || (echoes && !bar)) {
      if (node) node.hidden = true;
      return;
    }
    if (!node) {
      node = elm("div", "mid-accent");
      node.id = "mid-accent";
      node.setAttribute("aria-hidden", "true");
      node.appendChild(elm("i", "mid-accent-fill"));
      // Under the echo row when there is one — the rule is the baseline of
      // the block, not a divider through the middle of it.
      el.midSub.parentNode.appendChild(node);
      el.midAccent = node;
    }
    node.hidden = false;
    node.classList.toggle("is-bar", bar);
    node.classList.toggle("is-spark", !bar);
    if (!bar) return;
    // Width by transform, never by width: this runs while the next pair is
    // still decoding, and a layout animation here is a dropped frame in the
    // middle of the beat. The reflow between the two writes is what makes the
    // eighth interstitial draw the same as the first.
    var fill = node.firstChild;
    fill.style.transition = "none";
    fill.style.transform = "scaleX(0)";
    void fill.offsetWidth;
    fill.style.transition = "";
    fill.style.transform = "scaleX(" + progressRatio() + ")";
  }

  // --- what one round's tile shows ------------------------------------------
  //
  // Three answers, and the SAME three everywhere a tile is drawn: the echo row
  // between rounds, the grid on the analysing screen, and the strip on the
  // result page. They used to disagree — the strip made two substitutions the
  // two echoes did not — which meant a reader saw six shut lids in a row
  // between rounds and the open boxes afterwards, for the same four rounds.
  //
  //   - a round the CLOCK answered has no picture. Nobody chose anything, and
  //     a photograph of the card the timeout pressed is a picture of a choice
  //     that was not made. It draws a cross.
  //   - a round answered on identical closed frames shows the one frame its
  //     flash had OPEN — the thing the round was actually about, and the only
  //     frame of it a reader would recognise. The config says which, per
  //     entry, in `reveal.open_slot`.
  //   - everything else is the card they tapped.
  //
  // Both gates are config: a funnel that names no `reveal.open_slot` and a run
  // with no timed-out steps get the tapped card for every round, which is what
  // every echo on this platform has always drawn.
  //
  // Written here rather than in a result module because the engine draws two
  // of the three places it applies. The module reads it off the context as
  // `ctx.tile` rather than keeping a second copy that agrees today.
  function stepTile(index, stepId, item, late) {
    if (late && stepId && late.indexOf(stepId) !== -1) return { img: null };
    return { img: openFrame(index, item) || (item && item.img) || null };
  }

  // The frame that stands for a step, or null to draw the tapped card. Read
  // off the interstitial anchored on the step before this one, and the slot
  // that entry's reveal says was open.
  //
  // Where the step has versions of itself, the one that matters is the one
  // the reader actually played — and on the paid page, opened a week later
  // from a link, this tab never ran the walk at all. So the version is found
  // from the card they tapped rather than from the run: a card belongs to
  // exactly one version, which makes the tapped id the record of which one
  // was played without anything having to store it.
  function openFrame(index, item) {
    var list = (cfg && cfg.interstitials) || [];
    for (var i = 0; i < list.length; i++) {
      var raw = list[i];
      if (!raw || raw.after_step !== index) continue;
      var entry = playedEntry(raw, item);
      var open = entry.reveal && entry.reveal.open_slot;
      var frames = (entry.flash && entry.flash.images) || [];
      if (typeof open === "number" && frames[open]) return frames[open].img;
    }
    return null;
  }

  function playedEntry(entry, item) {
    var st = stepAt(entry.after_step);
    var list = poolOf(st);
    var id = item && item.id;
    for (var i = 0; list && id && i < list.length; i++) {
      var pair = variantPair(st, list[i]);
      var cards = (pair && pair.images) || [];
      for (var k = 0; k < cards.length; k++) {
        if (cards[k].id !== id) continue;
        var out = {};
        for (var key in entry) {
          if (Object.prototype.hasOwnProperty.call(entry, key)) {
            out[key] = entry[key];
          }
        }
        if (list[i].flash) out.flash = list[i].flash;
        if (list[i].reveal) out.reveal = list[i].reveal;
        return out;
      }
    }
    return variantEntry(entry);
  }

  // Which steps the clock answered, for the rule above. The same list the
  // result context hands the module and the checkout sends the server; empty
  // on every funnel without a clock, which is every funnel but one.
  function lateSteps() {
    return timedOutSteps;
  }

  // The frames this entry is handing back: the tile for each of the steps it
  // names, in the order it names them. A step they somehow did not answer is
  // dropped rather than drawn as a gap — a broken slot on a screen whose whole
  // claim is "these are yours" is worse than a shorter row.
  function echoPicks(entry) {
    var want = (entry && entry.echo_steps) || [];
    var steps = (cfg.swipe && cfg.swipe.steps) || [];
    var late = lateSteps();
    var out = [];
    for (var i = 0; i < want.length; i++) {
      var id = want[i];
      var item = imageById(chosenOnStep(id));
      if (!item || !item.img) continue;
      var index = -1;
      for (var k = 0; k < steps.length; k++) {
        if (steps[k].id === id) { index = k; break; }
      }
      out.push(stepTile(index, id, item, late));
    }
    return out;
  }

  // A tile into a cell: the picture, or the cross that stands for a round the
  // clock answered. Two bars rather than a glyph, the same mark the cover over
  // a timed-out row draws and the same one the result strip draws — one idea,
  // three places. No cross node is ever built on a run with no clock in it.
  function fillTile(cell, tile) {
    if (!tile || !tile.img) {
      cell.classList.add("is-out");
      var mark = elm("span", "tile-out");
      mark.setAttribute("aria-hidden", "true");
      mark.appendChild(elm("i"));
      mark.appendChild(elm("i"));
      cell.appendChild(mark);
      return cell;
    }
    var img = document.createElement("img");
    img.src = tile.img;
    img.alt = "";
    img.decoding = "async";
    cell.appendChild(img);
    return cell;
  }

  // One row of them, built on first use and refilled on every open, like the
  // working row and the accent above it.
  function setEcho(entry, auto) {
    // A flash hands nothing back: what is on it is what the next step is
    // about, and a row of earlier choices under it is three more pictures to
    // memorise by mistake.
    if (isFlash(entry)) {
      if (el.midEcho) { el.midEcho.hidden = true; el.midEcho.innerHTML = ""; }
      return 0;
    }
    var picks = auto ? echoPicks(entry) : [];
    var row = el.midEcho;
    if (!picks.length) {
      if (row) { row.hidden = true; row.innerHTML = ""; }
      return 0;
    }
    if (!row) {
      row = elm("ul", "mid-echo");
      row.id = "mid-echo";
      row.setAttribute("aria-hidden", "true");
      // Above the accent, always. Both are built on first use and either can
      // be built first depending on which screen a run meets first, so the
      // order is stated here rather than left to that.
      el.midSub.parentNode.insertBefore(row, el.midAccent || null);
      el.midEcho = row;
    }
    row.hidden = false;
    row.innerHTML = "";
    var slow = prefersReducedMotion();
    picks.forEach(function (tile, i) {
      var cell = elm("li", "mid-echo-cell");
      // One at a time, in the order they were tapped. Opted out of motion,
      // they arrive together in one fade — the row is the same row, and the
      // stagger is the part that was decoration.
      cell.style.animationDelay = (slow ? 0 : i * ECHO_STAGGER_MS) + "ms";
      fillTile(cell, tile);
      row.appendChild(cell);
    });
    return picks.length;
  }

  // --- the countdown --------------------------------------------------------

  // One clock, drawn one way, wherever the reader is being held to one: the
  // memorise flash, and a step that answers itself if nobody answers it. Two
  // countdowns that looked different would read as two different rules, and
  // the reader has no way to find out they are the same one.
  //
  // The rail drains by transform and never by width. A width animation is a
  // layout pass every frame, and both places this runs are places where
  // something else is decoding — the next pair behind the flash, the next
  // step behind a timed one. The transition is what drives it: the engine
  // writes a duration and a target and then stops touching it, so the bar
  // cannot drift from the timeout it is drawn for by a frame the main thread
  // dropped. The numeral is repainted off a deadline rather than counted
  // down, for the same reason — a tab that was backgrounded comes back
  // showing the truth rather than showing where it left off.
  function makeTimer() {
    var node = elm("div", "mz-timer");
    // The rail is decoration for the numeral beside it, which is the part a
    // screen reader can actually use.
    var track = elm("span", "mz-timer-track");
    track.setAttribute("aria-hidden", "true");
    var fill = elm("i", "mz-timer-fill");
    track.appendChild(fill);
    node.appendChild(track);
    var count = elm("span", "mz-timer-count");
    count.setAttribute("role", "timer");
    node.appendChild(count);

    var tick = null;
    var ends = 0;

    function stop() {
      if (tick) clearInterval(tick);
      tick = null;
    }

    function paint() {
      var left = Math.max(0, ends - nowMs());
      count.textContent = String(Math.ceil(left / 1000));
      // Amber for the last stretch. The class rather than a colour written
      // here, so what "running out" looks like stays in the stylesheet.
      node.classList.toggle("is-warn", left <= TIMER_WARN_MS);
      if (left <= 0) stop();
    }

    function start(ms) {
      stop();
      ends = nowMs() + ms;
      node.classList.remove("is-warn");
      // The reflow between the two writes is what makes the eighth timer draw
      // the same as the first: without it the browser coalesces both into the
      // end state and the bar is simply already empty.
      fill.style.transition = "none";
      fill.style.transform = "scaleX(1)";
      void fill.offsetWidth;
      fill.style.transition = "transform " + ms + "ms linear";
      fill.style.transform = "scaleX(0)";
      paint();
      tick = setInterval(paint, TIMER_TICK_MS);
    }

    return { node: node, start: start, stop: stop };
  }

  // --- the flash: frames to hold, and a bar that runs out --------------------

  // The memorise half of a memory round: a set of pictures, held for exactly
  // as long as the entry says, then gone. It is the one interstitial that is
  // not a read-back — there is nothing on it about the reader, because the
  // whole screen is the question the next step will ask.
  //
  // Three things make an entry one of these, and the third is why a funnel
  // that has never heard of this is untouched by it. It has to name the
  // template, it has to carry frames, and it has to say how long for: every
  // other interstitial has a button, and a screen with neither a button nor a
  // timing is a screen with no way off it. An entry missing any of the three
  // is not a flash and renders as the ordinary beat it otherwise describes.
  function isFlash(entry) {
    var flash = entry && entry.flash;
    return !!(entry && entry.template === "flash"
      && flash && flash.images && flash.images.length
      && autoAdvanceMs(entry));
  }

  // Which grid this set is laid out on. The same GRID_SIZE table the swipe
  // steps read, so the frames are memorised in the shape they will be
  // answered in rather than in a second layout that merely resembles it. A
  // format the table has never heard of falls back to the four-up, which is
  // the smallest grid there is and fits any number of frames legibly.
  function flashFormat(entry) {
    var f = entry && entry.flash && entry.flash.format;
    return GRID_SIZE[f] ? f : "grid4";
  }

  // The flash anchored on a step, for the preload above. `interstitialAfter`
  // is the wrong lookup for that: it is the one that decides what to open, so
  // it skips an entry already seen and personalises the copy on the way. This
  // only wants to know which bytes to warm.
  function flashAt(completed) {
    var list = (cfg && cfg.interstitials) || [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (entry && entry.after_step === completed && isFlash(entry)) {
        return variantEntry(entry);
      }
    }
    return null;
  }

  // What the last `setFlash` built, so the sequence below can drive it without
  // going back to the DOM for nodes it just made. Null when the screen on
  // display is not a flash.
  var flashParts = null;

  // The screen itself, built on first use and refilled on every open, like the
  // echo row and the accent above it. Rebuilt rather than reset, which is what
  // restarts the countdown and the swaps: every node is a fresh one, so its
  // animation plays from the start without the class-off-reflow-class dance
  // the reused nodes need.
  //
  // Building is all this does. Nothing here starts a clock: the timer's rail
  // is a transition, and a transition primed on a subtree that is still
  // `display: none` has no layout to start from and arrives at its end value
  // in one frame. `startFlash` runs after the screen is shown, which is the
  // whole reason the two are separate functions.
  function setFlash(entry) {
    var host = el.midFlash;
    flashParts = null;
    if (!isFlash(entry)) {
      if (host) { host.hidden = true; host.innerHTML = ""; }
      return;
    }
    if (!host) {
      host = elm("div", "mid is-flash");
      host.id = "mid-flash";
      el.midSub.parentNode.appendChild(host);
      el.midFlash = host;
    }
    host.hidden = false;
    host.innerHTML = "";
    host.classList.remove("is-prepare");

    // The count-in, when the entry asked for one. Built whether or not it
    // runs, because the stylesheet holds it out of the way in every state but
    // its own, and a node that appears mid-screen is a node that shifts the
    // layout under somebody who is trying to memorise what is on it.
    var count = elm("span", "mz-prepare-count");
    var prepare = elm("div", "mz-prepare");
    prepare.appendChild(count);
    host.appendChild(prepare);

    // Above the grid, in both places it is drawn. A clock under the thing it
    // is timing is a clock the reader finds after it has run out.
    var timer = makeTimer();
    host.appendChild(timer.node);

    // Not aria-hidden, unlike the echo row: that one hands back pictures
    // somebody has already been shown, where this one is the question. The
    // frames carry no alt of their own — they are photographs, and what there
    // is to say about one is the label the config wrote under it.
    var grid = elm("ul", "mid-flash-grid cards is-" + flashFormat(entry));
    var labels = labelMode();
    entry.flash.images.forEach(function (frame) {
      var cell = elm("li", "mid-flash-cell");
      var img = document.createElement("img");
      img.src = frame.img;
      img.alt = "";
      img.decoding = "async";
      cell.appendChild(img);
      // Optional, and per frame only because the config wrote one. A set with
      // a name under some of its frames and not others is a set the reader
      // reads unevenly, so this is all-or-nothing in the config rather than
      // defaulted to anything here.
      //
      // Except on a walk that shows no words at all. There the label is what
      // a screen reader is given for a frame it cannot see, and a caption
      // drawn under the picture would be the one word on a funnel built to
      // have none — and, on a round about holding a picture in your head,
      // a description of the picture sitting under it.
      if (frame.label && labels !== "check") {
        cell.appendChild(elm("span", "mid-flash-label", frame.label));
      }
      grid.appendChild(cell);
    });
    host.appendChild(grid);

    flashParts = { host: host, timer: timer, grid: grid, count: count };
  }

  // --- the flash sequence ----------------------------------------------------
  //
  // A flash is up to three screens wearing one: a count-in, the frames with a
  // clock over them, and — where the round is about where a thing went rather
  // than what it was — the lid closing on it and the boxes changing places.
  // Each phase hands to the next, and the dismiss belongs to whichever phase
  // is last, which is why `openInterstitial` hands the whole thing over rather
  // than setting a timeout of its own.

  // Every timeout the sequence is holding. Cancelled as one, because a screen
  // that closes while a swap is still queued would run that swap over the next
  // screen's nodes.
  function clearFlashSteps() {
    midSteps.forEach(function (id) { clearTimeout(id); });
    midSteps = [];
  }

  function laterFlash(fn, ms) {
    midSteps.push(setTimeout(fn, ms));
  }

  // The count-in this entry asked for, or null. `count` is what makes it one:
  // a line with no number under it is a sentence, and this phase exists to put
  // a number on the screen.
  function preparePlan(entry) {
    var rule = entry && entry.prepare;
    var count = rule && rule.count;
    if (!rule || typeof count !== "number" || !isFinite(count) || count < 1) {
      return null;
    }
    // A ceiling, because the count is time the reader cannot get past without
    // tapping, and a config typo should cost seconds rather than minutes.
    return { line: rule.line || "", count: Math.min(9, Math.round(count)) };
  }

  // The reveal this entry asked for, or null — and every part of it read off
  // the config rather than decided here. There is no randomness on this path
  // and there must not be: the whole point of declaring the swaps is that the
  // author knows which slot the thing ends up in and a check can say so too.
  // A rule naming a slot the grid has not got is not a reveal at all.
  function revealPlan(entry, auto) {
    var rule = entry && entry.reveal;
    var frames = (entry && entry.flash && entry.flash.images) || [];
    var slot = rule && rule.open_slot;
    if (!rule || typeof slot !== "number" || slot < 0
        || slot >= frames.length) {
      return null;
    }
    if (!rule.closed_img) return null;
    var swaps = [];
    (rule.swaps || []).forEach(function (pair) {
      if (!pair || pair.length !== 2) return;
      var a = pair[0];
      var b = pair[1];
      if (typeof a !== "number" || typeof b !== "number" || a === b) return;
      if (a < 0 || b < 0 || a >= frames.length || b >= frames.length) return;
      swaps.push([Math.round(a), Math.round(b)]);
    });
    return {
      open_slot: Math.round(slot),
      open_ms: Math.max(AUTO_MIN_MS,
                        Math.min(rule.open_ms || auto, FLASH_MAX_MS)),
      close_ms: Math.max(0, rule.close_ms || REVEAL_CLOSE_MS),
      swap_ms: Math.max(0, rule.swap_ms || REVEAL_SWAP_MS),
      closed_img: rule.closed_img,
      swaps: swaps
    };
  }

  function startFlash(entry, auto) {
    var parts = flashParts;
    clearFlashSteps();
    // Nothing was built, which means the entry was not a flash after all. The
    // screen is still up and still has to leave.
    if (!parts) {
      midTimer = setTimeout(closeInterstitial, auto || INTERSTITIAL_MS);
      return;
    }
    var plan = preparePlan(entry);
    if (!plan) {
      showFlashFrames(entry, parts, auto);
      return;
    }
    runPrepare(entry, parts, plan, function () {
      showFlashFrames(entry, parts, auto);
    });
  }

  // Kicker, one line, and a numeral. The frames are in the document already
  // and the stylesheet holds them out of the way, so what changes between this
  // phase and the next is a class rather than a layout.
  //
  // Its time is spent on top of the entry's own beat rather than out of it:
  // somebody who has just been counted in has had none of the seconds they
  // were promised to look at the frames.
  function runPrepare(entry, parts, plan, done) {
    midPrepare = true;
    parts.host.classList.add("is-prepare");
    el.midLine.textContent = plan.line;
    var fired = false;

    function finish() {
      if (fired) return;
      fired = true;
      midPrepare = false;
      midPrepareSkip = null;
      clearFlashSteps();
      parts.host.classList.remove("is-prepare");
      el.midLine.textContent = fillTokens(entry.line || "");
      done();
    }

    // What a tap during the count runs. Impatient readers go straight to the
    // frames; nobody waits longer than the config said.
    midPrepareSkip = finish;
    countIn(parts, plan.count);
    for (var n = 1; n < plan.count; n++) {
      (function (left) {
        laterFlash(function () { countIn(parts, left); },
                   (plan.count - left) * PREPARE_TICK_MS);
      }(plan.count - n));
    }
    laterFlash(finish, plan.count * PREPARE_TICK_MS);
  }

  // One numeral, arriving. The class comes off and goes back on with a reflow
  // between, because this is the same node three times and a CSS animation on
  // it otherwise plays once and never again.
  function countIn(parts, n) {
    var node = parts.count;
    node.classList.remove("is-in");
    node.textContent = String(n);
    void node.offsetWidth;
    node.classList.add("is-in");
  }

  // The frames, with the clock over them. On an ordinary flash this is the
  // whole screen and the clock is also the dismiss. On a reveal the clock
  // times the looking, and what happens when it runs out is the reveal rather
  // than the exit.
  function showFlashFrames(entry, parts, auto) {
    var plan = revealPlan(entry, auto);
    var hold = plan ? plan.open_ms : auto;
    parts.timer.start(hold);
    if (!plan) {
      midTimer = setTimeout(closeInterstitial, hold);
      return;
    }
    midReveal = true;
    laterFlash(function () { runReveal(parts, plan); }, hold);
  }

  function runReveal(parts, plan) {
    parts.timer.stop();
    closeLid(parts.grid.children[plan.open_slot], plan, function () {
      runSwaps(parts.grid, plan, 0, function () {
        midReveal = false;
        closeInterstitial();
      });
    });
  }

  // The lid coming down: the closed art fades up over the open one while the
  // cell squashes and releases. The squash is a keyframe in the stylesheet and
  // the only thing written here is how long it takes, so the two halves of the
  // move cannot end up on different clocks.
  function closeLid(cell, plan, done) {
    if (!cell) { done(); return; }
    var lid = document.createElement("img");
    lid.className = "mid-flash-lid";
    lid.src = plan.closed_img;
    lid.alt = "";
    lid.decoding = "async";
    lid.style.transition = "opacity " + plan.close_ms + "ms linear";
    cell.appendChild(lid);
    cell.style.animationDuration = plan.close_ms + "ms";
    void lid.offsetWidth;
    cell.classList.add("is-closing");
    lid.style.opacity = "1";
    laterFlash(function () {
      cell.classList.remove("is-closing");
      done();
    }, plan.close_ms);
  }

  // The swaps, in the order the config wrote them, one at a time. Sequential
  // rather than concurrent on purpose: two pairs moving at once is a shuffle
  // nobody can follow, which is the same as no shuffle at all.
  function runSwaps(grid, plan, i, done) {
    if (i >= plan.swaps.length) { done(); return; }
    swapCells(grid, plan.swaps[i][0], plan.swaps[i][1], plan.swap_ms,
              function () { runSwaps(grid, plan, i + 1, done); });
  }

  // Two cells trading places. They move by transform, and then the list is
  // reordered and the transforms come off — so the picture and the DOM agree
  // the moment the move ends, and the next swap measures where things
  // actually are rather than where they were drawn.
  function swapCells(grid, a, b, ms, done) {
    var one = grid.children[a];
    var two = grid.children[b];
    if (!one || !two || one === two) { done(); return; }
    var dx = two.offsetLeft - one.offsetLeft;
    var dy = two.offsetTop - one.offsetTop;
    var ease = "transform " + ms + "ms cubic-bezier(0.4, 0, 0.2, 1)";
    one.style.transition = ease;
    two.style.transition = ease;
    one.style.transform = "translate(" + dx + "px, " + dy + "px)";
    two.style.transform = "translate(" + (-dx) + "px, " + (-dy) + "px)";
    one.style.zIndex = "2";
    two.style.zIndex = "2";
    laterFlash(function () {
      [one, two].forEach(function (cell) {
        cell.style.transition = "none";
        cell.style.transform = "none";
        cell.style.zIndex = "";
      });
      // The swap itself. A marker rather than two inserts, because "a before
      // b" and "b before a" are otherwise two different pieces of code.
      var mark = document.createElement("li");
      grid.insertBefore(mark, one);
      grid.insertBefore(one, two);
      grid.insertBefore(two, mark);
      grid.removeChild(mark);
      void grid.offsetWidth;
      done();
    }, ms);
  }

  // Restart the entrance. The screen is one set of nodes reused eight times,
  // so a CSS animation on it plays once and never again unless the class goes
  // away and comes back with a reflow in between.
  function playEntrance(auto) {
    var screen = el.interstitial;
    if (!screen) return;
    screen.classList.remove("is-enter");
    screen.classList.toggle("is-auto", !!auto);
    if (!auto) return;
    void screen.offsetWidth;
    screen.classList.add("is-enter");
  }

  // A spinner and a line that changes under the read-back. The screen was
  // already claiming to be adjusting what comes next; this is the only part of
  // it that looks like something is happening while it says so. It is
  // decoration over a real pause — the dismiss timing above is untouched by
  // it, and it stops the moment the screen goes.
  function workingLines() {
    var lines = cfg && cfg.interstitial_working;
    return (lines && lines.length) ? lines : [];
  }

  function startWorking() {
    var lines = workingLines();
    var row = el.midWorking;
    if (!lines.length) {
      if (row) row.hidden = true;
      return;
    }
    if (!row) {
      row = elm("p", "mid-working");
      row.id = "mid-working";
      row.setAttribute("aria-live", "polite");
      var spin = elm("span", "mid-spinner");
      spin.setAttribute("aria-hidden", "true");
      row.appendChild(spin);
      row.appendChild(elm("span", "mid-working-text"));
      // Under the subline, inside the read-back block. Anchored to the button
      // it read as a state of the button — something you were waiting on
      // before you were allowed to continue — when what it is actually saying
      // is that the sentence above it is being acted on.
      el.midSub.parentNode.insertBefore(row, el.midSub.nextSibling);
      el.midWorking = row;
    }
    row.hidden = false;
    var text = row.querySelector(".mid-working-text");
    var i = 0;
    text.textContent = lines[0];
    if (workingTimer || prefersReducedMotion() || lines.length < 2) return;
    workingTimer = setInterval(function () {
      i = (i + 1) % lines.length;
      text.textContent = lines[i];
    }, WORKING_MS);
  }

  // What happens after the last one of these. Per-entry copy, so only the
  // interstitial that is actually the last one carries it — a "next: your
  // result" on the first of three would be a lie about how much is left.
  //
  // Below the working row and above the button, because it is the one line
  // here that is about after rather than about now. Set on every open, so an
  // entry without it clears one left by an entry that had it.
  function setHandoff(text) {
    var node = el.midNext;
    if (!text) {
      if (node) node.hidden = true;
      return;
    }
    if (!node) {
      node = elm("p", "mid-next");
      node.id = "mid-next";
      el.midSub.parentNode.appendChild(node);
      el.midNext = node;
    }
    node.hidden = false;
    node.textContent = fillTokens(text);
  }

  function stopWorking() {
    if (workingTimer) clearInterval(workingTimer);
    workingTimer = null;
  }

  // --- result --------------------------------------------------------------

  // The floor is -Infinity, not -1. With an inverse step in the sequence a
  // style's total can legitimately be negative, and a floor of -1 would have
  // quietly handed every one of those runs to whichever style happens to be
  // first in the config rather than to the one that scored highest.
  function computeWinner() {
    var best = cfg.styles[0];
    var bestScore = -Infinity;
    cfg.styles.forEach(function (s) {
      var sc = 0;
      s.tags.forEach(function (t) { sc += scores[t] || 0; });
      if (sc > bestScore) { bestScore = sc; best = s; }
    });
    return best;
  }

  function styleById(id) {
    for (var i = 0; cfg && i < cfg.styles.length; i++) {
      if (cfg.styles[i].id === id) return cfg.styles[i];
    }
    return null;
  }

  function para(text, className) {
    var p = document.createElement("p");
    if (className) p.className = className;
    p.textContent = text;
    return p;
  }

  // Filler for the blurred parts. Real copy never reaches these, so the
  // section's own preview lines stand in.
  function fillerLines(sec, count) {
    var lines = (sec.preview || []).slice(0, count);
    while (lines.length < count) lines.push(lines[0] || "");
    return lines;
  }

  // Which locked sections have given up their own block to the compact card
  // at the bottom. A row naming a section that this config does not have is
  // ignored on both sides, so a stale funnel JSON can neither collapse a
  // section that is not there nor lose one that is.
  function collapsedIds() {
    var rows = ((cfg.report && cfg.report.also) || {}).rows || [];
    var ids = {};
    rows.forEach(function (row) {
      if (row && row.section) ids[row.section] = true;
    });
    return ids;
  }

  // The preview is the paid document with most of the copy taken out of it,
  // not a different object: same stacked sections, same titles and rules, same
  // swatch cards. What you are buying should be recognisable from what you are
  // looking at.
  //
  // What changed is where the line falls and how often it is drawn. The reader
  // now gets a whole page of the report for nothing — the palette, one entire
  // mistake — and the withheld part is two teasers and a list rather than five
  // identical blurs, because five of them in a row is not five arguments, it is
  // one argument made five times until it stops landing.
  function renderLockedReport(style) {
    var sections = (cfg.report && cfg.report.sections) || [];
    var reveals = (style && style.reveals) || {};
    // Resolved once for the whole zone: three places write hooks and all three
    // must name the same worktop.
    hookWords = hookWordsFor(style);
    el.report.innerHTML = "";
    el.report.classList.add("report-preview");

    // One block, and it is the thing being sold. Everything the loop below
    // would build — the palette section, the free mistake, the elements strip,
    // the mid card, the mistakes teaser, the two remaining blurred teasers and
    // the also-list — is off this funnel's page. `placeVisualizer` puts their
    // own palette, their own materials and the two panels in, and
    // `renderCommerce` puts the offer under it.
    if (focusResult()) {
      el.report.classList.add("report-focus");
      placeVisualizer();
      return;
    }

    // Ranked once for the whole report, then dealt out two at a time: two
    // sections showing the same two frames reads as a bug, not as a teaser.
    var pool = styleShots(style);
    var taken = 0;
    var elementsPlaced = false;
    var collapsed = collapsedIds();

    sections.forEach(function (sec) {
      if (sec.enabled === false) return;
      var mode = (sec.reveal && sec.reveal.mode) || "locked";
      var reveal = reveals[sec.id];

      // The elements block goes in at the line between what they have been
      // given and what is being sold: under the palette and the free mistake,
      // above the first section with its words held back.
      if (mode !== "visible" && !elementsPlaced) {
        elementsPlaced = true;
        addElements();
        if (singlePage) addOffer(style);
      }

      // Collapsed sections have a row in the card below instead of a block of
      // their own. Five blurred blocks in a row taught the reader to scroll
      // past blurred blocks, which is the opposite of what they are for.
      if (mode !== "visible" && collapsed[sec.id]) return;

      var block = elm("article", "section");
      block.setAttribute("data-mode", mode);
      block.appendChild(elm("h2", "section-title", sec.title || ""));

      if (mode === "visible" && reveal && reveal.colors) {
        block.appendChild(previewPalette(reveal));
      } else {
        block.appendChild(previewLocked(sec, reveal, pool, taken));
        taken += 2;
      }

      block.addEventListener("click", focusCta);
      el.report.appendChild(block);

      // Straight after the palette, before anything is asked for: one whole
      // mistake, numbered, in the shape the paid section uses.
      if (mode === "visible" && reveal && reveal.colors) {
        var free = mistakeOneSection(style);
        if (free) el.report.appendChild(free);
      }
    });

    // A report with nothing locked in it would never have hit the line above.
    if (!elementsPlaced) {
      addElements();
      if (singlePage) addOffer(style);
    }

    var also = alsoSection(sections);
    if (also) el.report.appendChild(also);

    // Last, so it lands at the top of a report that has just been rebuilt from
    // nothing. On the funnel that takes the photo early this is the first
    // thing under the style name — their kitchen, and the transformation they
    // have not bought yet — and on every other funnel it does not exist.
    placeVisualizer();

    layoutDissolves();
    // A font swap changes the metrics the mask was measured against.
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(layoutDissolves);
    }
  }

  // --- the free mistake ------------------------------------------------------

  // One of the five, whole, before anything is asked for — and it is the one
  // the locked section's teaser used to be written about, so the reader who
  // buys on "the other four" gets the other four rather than five strangers.
  //
  // Built out of the same classes the paid section uses, deliberately: the
  // strongest argument for what a report page looks like is a report page.
  function mistakeOneSection(style) {
    var one = ((style && style.reveals) || {}).mistake_one;
    var copy = (cfg.report && cfg.report.mistake_one) || {};
    if (!one || !one.title || !one.body || !one.fix) return null;

    var node = elm("article", "section section-mistake-one");
    node.setAttribute("data-mode", "visible");
    node.appendChild(elm("h2", "section-title", copy.title || "Mistake #1"));

    var list = elm("ol", "mistake-list");
    var li = elm("li", "mistake");
    li.appendChild(elm("span", "mistake-num", "1"));
    var box = elm("div", "mistake-text");
    box.appendChild(elm("h3", "mistake-title", one.title));
    box.appendChild(elm("p", "mistake-body", one.body));
    box.appendChild(elm("p", "mistake-fix", "→ Fix: " + one.fix));
    li.appendChild(box);
    list.appendChild(li);
    node.appendChild(list);

    if (copy.locked_note) {
      var foot = elm("p", "mistake-locked");
      foot.appendChild(padlockNode("is-sm"));
      foot.appendChild(elm("span", null, copy.locked_note));
      node.appendChild(foot);
      node.addEventListener("click", focusCta);
    }
    return node;
  }

  // --- what is left, in one card ---------------------------------------------

  // The four sections that no longer get a blurred block each. One row apiece:
  // a lock, the title the report will use, and a line about what the section
  // decides. It is shorter than any one of the blocks it replaces and it says
  // more, because four different sentences carry further than four identical
  // treatments.
  function alsoSection(sections) {
    var block = (cfg.report && cfg.report.also) || {};
    var rows = block.rows || [];
    if (!rows.length) return null;

    var titles = {};
    (sections || []).forEach(function (sec) {
      if (sec && sec.id && sec.enabled !== false) titles[sec.id] = sec.title;
    });

    var list = elm("ul", "also-list");
    rows.forEach(function (row) {
      if (!row) return;
      // A row naming a section takes that section's own title. A row with a
      // title of its own is something the report contains that is not a
      // section — the paint codes live inside the palette.
      var title = row.section ? titles[row.section] : row.title;
      if (!title) return;
      var li = elm("li", "also-row");
      li.appendChild(padlockNode("is-sm"));
      var text = elm("div", "also-text");
      text.appendChild(elm("p", "also-title", title));
      if (row.hook) {
        text.appendChild(elm("p", "also-hook", fillHook(row.hook, hookWords)));
      }
      li.appendChild(text);
      list.appendChild(li);
    });
    if (!list.childElementCount) return null;

    var node = elm("article", "section section-also");
    node.setAttribute("data-mode", "locked");
    node.appendChild(elm("h2", "section-title",
                         block.title || "Also in your report"));
    node.appendChild(list);
    node.addEventListener("click", focusCta);
    return node;
  }

  // --- style elements (free) ------------------------------------------------

  // Six things the report will specify, named and pictured, given away before
  // anything is asked for. The palette above proves we read their colours; this
  // proves we read their fittings, which is the harder claim and the one the
  // locked sections are trading on.
  var ELEMENT_COUNT = 6;

  function elementItems() {
    var block = cfg && cfg.style_elements;
    return (block && block.items) || [];
  }

  // What one element is worth against the run so far. Same `scores` object the
  // result is computed from, so an element cannot rank on a tag nobody chose.
  function elementWeight(item) {
    var sum = 0;
    (item.tags || []).forEach(function (t) { sum += scores[t] || 0; });
    return sum;
  }

  // An image they actually tapped is the strongest claim available — they
  // pointed at it — so those fill the grid first, in config order. The rest go
  // to whichever elements carry most of what they kept choosing, with config
  // order breaking ties so one run always shows one set.
  //
  // The chosen pass alone cannot fill six: the mapped images live on five
  // steps and only one image per step is ever tapped.
  function pickElements() {
    var items = elementItems();
    if (!items.length) return [];

    var picked = [];
    var seen = {};
    items.forEach(function (item) {
      if (picked.length >= ELEMENT_COUNT) return;
      if (item.image && chosen.indexOf(item.image) !== -1) {
        seen[item.id] = true;
        picked.push(item);
      }
    });

    if (picked.length < ELEMENT_COUNT) {
      items
        .map(function (item, i) {
          return { item: item, weight: elementWeight(item), i: i };
        })
        .filter(function (row) { return !seen[row.item.id]; })
        .sort(function (a, b) { return b.weight - a.weight || a.i - b.i; })
        .slice(0, ELEMENT_COUNT - picked.length)
        .forEach(function (row) { picked.push(row.item); });
    }
    return picked;
  }

  // The paid view shows the six the free view showed, and the server is what
  // remembers which six: it stored them with the report. Somebody returning
  // from Stripe can land in a new tab with no `chosen` and no `scores` left to
  // recompute from, and six elements picked out of an empty run would be a
  // different set from the one they were promised.
  function elementsFor(ids) {
    if (!ids || !ids.length) return pickElements();
    var items = elementItems();
    var byId = {};
    items.forEach(function (item) { byId[item.id] = item; });
    var out = [];
    ids.forEach(function (id) {
      if (byId[id]) out.push(byId[id]);
    });
    return out.length ? out : pickElements();
  }

  function addElements() {
    var node = elementsSection();
    if (node) el.report.appendChild(node);
  }

  // Same article shell as every other section, so it inherits the rule under
  // the title and the spacing between blocks. The thumbnails are square
  // centre-crops rather than the tall quiz frames: at this size the crop is
  // the material, and the room around it is noise.
  //
  // `detail` is the paid view: the same strip, one to a row, each chip
  // carrying the specification the report was promising to give them. Before
  // the money it is a list of things we know about you; after it, it is the
  // beginning of the document.
  function elementsSection(detail, ids) {
    var block = cfg && cfg.style_elements;
    var items = detail ? elementsFor(ids) : pickElements();
    if (!block || !items.length) return null;

    var node = elm("article", "section section-elements");
    node.setAttribute("data-mode", "visible");
    node.appendChild(elm("h2", "section-title",
                         block.title || "Your Style Elements"));
    if (!detail && block.subline) {
      node.appendChild(elm("p", "elements-sub", block.subline));
    }

    var grid = elm("ul", "element-grid" + (detail ? " is-detailed" : ""));
    items.forEach(function (item) {
      var chip = elm("li", "element-chip");
      var frame = elm("span", "element-thumb");
      var img = document.createElement("img");
      img.src = item.img;
      img.alt = "";
      img.loading = "lazy";
      img.draggable = false;
      frame.appendChild(img);
      chip.appendChild(frame);
      if (detail) {
        var text = elm("span", "element-text");
        text.appendChild(elm("span", "element-label", item.label || ""));
        if (item.spec) text.appendChild(elm("span", "element-spec", item.spec));
        chip.appendChild(text);
      } else {
        chip.appendChild(elm("span", "element-label", item.label || ""));
      }
      grid.appendChild(chip);
    });
    node.appendChild(grid);

    // A line under the strip for a funnel that sells something the strip does
    // not describe. It is config copy and nothing else — a funnel without it
    // renders exactly what it rendered before — and it sits under the chips
    // because that is where the reader has just been shown what the report
    // knows about their kitchen, which is the thing being transformed.
    if (!detail && block.promo) {
      node.appendChild(elm("p", "elements-promo", block.promo));
    }

    // Only the preview is one big tap target for the button. In the paid view
    // there is no button, and a section that scrolled somewhere when touched
    // would be a document fighting the reader.
    if (!detail) node.addEventListener("click", focusCta);
    return node;
  }

  // The colour to paint a config swatch with. The config carries an rgb
  // triple rather than a hex string, so that nothing the free page is sent is
  // a paint code — see maskedCode below. `hex` is still read, because an
  // engine.js this new can be handed a funnel JSON cached from before the
  // change and a row of empty circles would be worse than an old code.
  function swatchColor(c) {
    var t = c && c.rgb;
    if (t && t.length === 3) return "rgb(" + t[0] + "," + t[1] + "," + t[2] + ")";
    return (c && c.hex) || "";
  }

  // What stands where the code goes. Not the real value under a blur — the
  // value is not in the document at all, and a placeholder of the right shape
  // says "there is a code here and you have not got it" more honestly than a
  // hex somebody can read out of devtools.
  function maskedCode() {
    var span = elm("span", "swatch-hex is-masked");
    span.setAttribute("aria-label", "Paint code locked");
    span.appendChild(elm("span", "code-mask", "#■■■■■"));
    span.appendChild(padlockNode("is-sm"));
    return span;
  }

  // The free palette: the three colours, drawn and named, with a one-line
  // reason. What it does not carry is the codes — that is the line the report
  // is being bought across, and it is drawn in the payload rather than in CSS
  // so that view-source is the same answer as the screen.
  function previewPalette(reveal) {
    var frag = document.createDocumentFragment();
    var list = elm("ul", "swatch-list is-gated");

    (reveal.colors || []).forEach(function (c) {
      var li = elm("li", "swatch-row");
      var dot = elm("span", "swatch-dot");
      dot.style.backgroundColor = swatchColor(c);
      li.appendChild(dot);

      var text = elm("div", "swatch-text");
      var head = elm("p", "swatch-name", c.name);
      head.appendChild(maskedCode());
      text.appendChild(head);
      li.appendChild(text);
      list.appendChild(li);
    });

    frag.appendChild(list);
    if (reveal.line) frag.appendChild(elm("p", "callout", reveal.line));
    return frag;
  }

  // A blurred paragraph says the words are withheld. It says nothing about
  // whether there is anything to look at, and a report that is only prose is
  // a harder thing to want — so the strip under it carries the same withheld
  // treatment on images from the reader's own style.
  function previewLocked(sec, reveal, pool, from) {
    var body = elm("div", "locked-body");

    // One flowing paragraph: the setup reads clean, the trigger phrase lands
    // just inside the blur, and the rest is filler nobody can read.
    var setup = "", trigger = "";
    if (reveal && typeof reveal === "object") {
      setup = reveal.setup || "";
      trigger = reveal.trigger || "";
    } else if (typeof reveal === "string") {
      setup = reveal;
    }
    body.appendChild(dissolveNode(fillHook(setup, hookWords),
                                  fillHook(trigger, hookWords),
                                  runOn(fillerLines(sec, 2))));

    var strip = previewStrip(pool, from);
    if (strip) body.appendChild(strip);

    // One padlock over the whole withheld block — the prose and the pictures
    // together — rather than a small one tucked into the strip. There is one
    // thing being withheld here, so there is one marker for it, and at 48px it
    // is the element the eye lands on when the section comes into view instead
    // of something noticed on the way past.
    //
    // It does not take the tap: `pointer-events: none` lets it fall through to
    // the section, which has carried the listener all along.
    var mark = elm("span", "locked-lock");
    mark.setAttribute("aria-hidden", "true");
    mark.appendChild(padlockNode("is-lg"));
    body.appendChild(mark);
    return body;
  }

  function previewStrip(pool, from) {
    if (!pool.length) return null;
    var shots = [pool[from % pool.length], pool[(from + 1) % pool.length]];

    var strip = elm("div", "preview-strip");
    strip.setAttribute("aria-hidden", "true");
    shots.forEach(function (item) {
      var frame = elm("span", "preview-thumb");
      var img = document.createElement("img");
      img.src = item.img;
      img.alt = "";
      img.loading = "lazy";
      img.draggable = false;
      frame.appendChild(img);
      strip.appendChild(frame);
    });
    return strip;
  }

  // Gallery images sharing tags with the winning style, best match first, so
  // the strip under a Modern Rustic report is blurred wood rather than blurred
  // anything. Deterministic: the same style always deals the same order.
  function styleShots(style) {
    var tags = (style && style.tags) || [];
    var gallery = (cfg && cfg.preview_gallery) || [];
    if (!tags.length || !gallery.length) return [];

    return gallery
      .map(function (g, i) {
        var hits = (g.tags || []).filter(function (t) {
          return tags.indexOf(t) !== -1;
        }).length;
        return { item: g, hits: hits, i: i };
      })
      .filter(function (g) { return g.hits > 0; })
      .sort(function (a, b) { return b.hits - a.hits || a.i - b.i; })
      .map(function (g) { return g.item; });
  }

  // Filler sentences read as filler the moment you see a capital letter start
  // a new one, even through a blur. Dropping the first one's capital lets the
  // whole block keep running on out of the trigger phrase.
  function runOn(lines) {
    var joined = lines.join(" ");
    if (/^[A-Z][a-z]/.test(joined)) {
      joined = joined.charAt(0).toLowerCase() + joined.slice(1);
    }
    return joined;
  }

  // Two identical text layers stacked pixel for pixel: a blurred one in flow
  // that sets the height, and a crisp one on top. Opposed gradient masks
  // cross-fade between them, so the same sentence appears to lose focus part
  // way down instead of stopping at a visible seam.
  //
  // Everything past the setup is filler on BOTH layers — the real section copy
  // is never in the document, so there is nothing to lift out of devtools or a
  // selection. The trigger is written to be the payoff the reader wants, and
  // it is placed where it is legible only if you work at it.
  function dissolveNode(setup, trigger, rest) {
    var wrap = document.createElement("div");
    wrap.className = "dissolve";
    wrap.appendChild(dissolveLayer("dissolve-blur", setup, trigger, rest, true));
    wrap.appendChild(dissolveLayer("dissolve-crisp", setup, trigger, rest, false));
    return wrap;
  }

  function dissolveLayer(cls, setup, trigger, rest, hidden) {
    var p = document.createElement("p");
    p.className = "dissolve-layer " + cls;
    if (hidden) p.setAttribute("aria-hidden", "true");
    appendPart(p, "setup", setup);
    appendPart(p, "trigger", trigger);
    appendPart(p, null, rest);
    return p;
  }

  // Parts are separated by a single space and empty ones contribute nothing,
  // so the two layers can never drift apart on whitespace alone.
  function appendPart(p, cls, text) {
    if (!text) return;
    if (p.firstChild) p.appendChild(document.createTextNode(" "));
    if (!cls) {
      p.appendChild(document.createTextNode(text));
      return;
    }
    var span = document.createElement("span");
    span.className = cls;
    span.textContent = text;
    p.appendChild(span);
  }

  // Where the curve sits, measured rather than guessed. Writing T for the line
  // the trigger phrase STARTS on, the four stops sit one line apart, centred
  // on T:
  //
  //   f0  centre of T-2   crisp
  //   f1  centre of T-1   ~40% gone  (the run-up line softens)
  //   f2  centre of T     ~75% gone  (barely readable — the hook)
  //   f3  centre of T+1   nothing left
  //
  // Anchoring to where the trigger starts rather than to the whole phrase is
  // what makes the reading identical across widths: a trigger that fits one
  // line on a 390 and wraps to two on a 360 still puts its opening at exactly
  // 75%, instead of the wrap quietly deciding how much of the payoff shows.
  function layoutDissolve(wrap) {
    var crisp = wrap.querySelector(".dissolve-crisp");
    if (!crisp) return;
    var lineH = parseFloat(getComputedStyle(crisp).lineHeight) || 21;
    var top = crisp.getBoundingClientRect().top;
    var trigger = spanTop(crisp.querySelector(".trigger"), top);

    // A section with no trigger phrase still has to dissolve somewhere: fall
    // back to starting at the line after the setup.
    if (trigger === null) {
      var setup = spanBottom(crisp.querySelector(".setup"), top);
      trigger = setup === null ? lineH : setup;
    }

    // Stops are left unclamped on purpose. When a reflow puts the trigger near
    // the top of the block the leading stops go negative, and a negative stop
    // is exactly right: the gradient starts partway along its ramp instead of
    // restarting at full crisp and steepening.
    var centre = trigger + lineH * HALF;
    for (var i = 0; i < 4; i++) {
      wrap.style.setProperty("--f" + i, Math.round(centre + (i - 2) * lineH) + "px");
    }
  }

  // Top of a span's first line box / bottom of its last, relative to the
  // paragraph. Null when the span is absent or has not been laid out.
  function spanTop(span, top) {
    var rects = span ? span.getClientRects() : [];
    return rects.length ? rects[0].top - top : null;
  }

  function spanBottom(span, top) {
    var rects = span ? span.getClientRects() : [];
    return rects.length ? rects[rects.length - 1].bottom - top : null;
  }

  function layoutDissolves() {
    if (!el.report) return;
    var all = el.report.querySelectorAll(".dissolve");
    for (var i = 0; i < all.length; i++) layoutDissolve(all[i]);
  }

  // One padlock, drawn once, used at every size the report needs: 15px beside
  // a row in the "also" card and 48px over a locked section.
  //
  // It replaces a lock built out of a box and two pseudo-elements. That shape
  // survived at 28px over a photograph and fell apart everywhere else — at
  // text size the shackle was a hairline sitting above a filled rectangle,
  // which reads as a bullet that has come apart rather than as a lock. A
  // filled body with a stroked shackle holds together at both ends of the
  // range, which is the whole reason for having one drawing.
  function padlockNode(cls) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "padlock" + (cls ? " " + cls : ""));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", words("report.locked_aria", "Locked"));

    var shackle = document.createElementNS(SVG_NS, "path");
    shackle.setAttribute("class", "padlock-shackle");
    shackle.setAttribute("d", "M7.9 10.2V7.4a4.1 4.1 0 018.2 0v2.8");
    svg.appendChild(shackle);

    var body = document.createElementNS(SVG_NS, "rect");
    body.setAttribute("class", "padlock-body");
    body.setAttribute("x", "4.6");
    body.setAttribute("y", "10.2");
    body.setAttribute("width", "14.8");
    body.setAttribute("height", "10.4");
    body.setAttribute("rx", "2.6");
    svg.appendChild(body);

    // Only legible on the large one; the small variant hides it in CSS rather
    // than rendering a smudge in the middle of the body.
    var hole = document.createElementNS(SVG_NS, "circle");
    hole.setAttribute("class", "padlock-hole");
    hole.setAttribute("cx", "12");
    hole.setAttribute("cy", "15.4");
    hole.setAttribute("r", "1.6");
    svg.appendChild(hole);
    return svg;
  }

  function focusCta() {
    // Single-page has no button of its own to scroll to — the whole offer is
    // further down the same page, and that is what a tap on a locked row is
    // asking to see.
    if (singlePage) {
      scrollToCommerce();
      return;
    }
    if (!el.cta || el.cta.hidden) return;
    if (el.cta.scrollIntoView) {
      el.cta.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    el.cta.classList.remove("is-nudged");
    void el.cta.offsetWidth;
    el.cta.classList.add("is-nudged");
  }

  function elm(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // Items inside a section stagger off their index; the section's own reveal
  // drives the delay, so nothing animates until it is actually on screen.
  function item(tag, cls, index) {
    var node = elm(tag, cls + " reveal-item");
    node.style.setProperty("--i", index);
    return node;
  }

  // --- the report's own photographs -----------------------------------------

  // Set once the paid content lands, read by the section builders below. A
  // module-level handle rather than a parameter threaded through buildSection,
  // because two of the six builders want it and the other four do not.
  var reportVisuals = null;

  // The same shape on the free side: the words the locked zone's hooks are
  // written around, resolved once per render and read by all three of the
  // places that write one.
  var hookWords = {};

  // --- the words a hook is written around -----------------------------------

  // What goes where a hook says {worktop}. Every one of them is read out of
  // the run: which image was tapped on which step, and the label the quiz put
  // under it. The step each placeholder reads lives in the config, because
  // step ids belong to a funnel and this engine serves any of them.
  //
  // A curiosity gap about your own worktop is a different thing from one about
  // worktops. Nothing here makes a claim the generic copy did not — the same
  // sections, described in the reader's own nouns.
  function hookWordsFor(style) {
    var slots = (cfg && cfg.report && cfg.report.hook_slots) || {};
    var out = { style: (style && style.name) || "" };
    for (var key in slots) {
      if (!Object.prototype.hasOwnProperty.call(slots, key)) continue;
      var rule = slots[key] || {};
      var picked = imageById(chosenOnStep(rule.step));
      var label = picked && picked.label;
      // The fallback is the bare noun rather than a phrase, because every
      // sentence is written around "your {slot}" and has to survive as
      // English without one: "one involves your worktop" reads, where an
      // empty string leaves a hole and "the worktop you chose" leaves two
      // articles. Only reachable on a config whose steps have been renamed —
      // the locked zone is rendered off a finished run — but a hook with
      // braces in it on a live page would be worse than a generic one.
      out[key] = label ? lowerLabel(label) : (rule.fallback || key);
    }
    return out;
  }

  // "Aged brass" is a proper noun that is not one, and it lands mid-sentence.
  // First character only: "Moss & earth" must not come back as "moss & Earth".
  function lowerLabel(text) {
    return String(text).charAt(0).toLowerCase() + String(text).slice(1);
  }

  // A placeholder nothing answers is left as it was written. That way a copy
  // change that invents `{splashback}` shows up as `{splashback}` on the page
  // rather than as a silent gap in a sentence.
  function fillHook(text, words) {
    if (!text) return "";
    return String(text).replace(/\{(\w+)\}/g, function (whole, key) {
      return Object.prototype.hasOwnProperty.call(words || {}, key)
        ? words[key] : whole;
    });
  }

  function imageById(id) {
    var steps = (cfg && cfg.swipe && cfg.swipe.steps) || [];
    for (var i = 0; i < steps.length; i++) {
      var pairs = steps[i].pairs || [];
      for (var j = 0; j < pairs.length; j++) {
        var images = pairs[j].images || [];
        for (var k = 0; k < images.length; k++) {
          if (images[k].id === id) return images[k];
        }
      }
    }
    return null;
  }

  // Which image they tapped on one named step, or null. Reads `chosen`, so it
  // only answers in the tab that took the quiz.
  function chosenOnStep(stepId) {
    if (!stepId || !chosen.length) return null;
    var steps = (cfg && cfg.swipe && cfg.swipe.steps) || [];
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].id !== stepId) continue;
      var here = {};
      (steps[i].pairs || []).forEach(function (p) {
        (p.images || []).forEach(function (g) { here[g.id] = true; });
      });
      for (var c = 0; c < chosen.length; c++) {
        if (here[chosen[c]]) return chosen[c];
      }
    }
    return null;
  }

  // The palette board they chose and the two surfaces they picked, as image
  // records. Three sources, in falling order of how much they know about this
  // particular reader:
  //
  //   1. what the server stored with the report — the only one that survives
  //      the Stripe redirect, which is how nearly everybody arrives here;
  //   2. the run in this tab, for a report opened without leaving;
  //   3. the config's per-style defaults, for a report written before this
  //      shipped or a run whose choices did not reach the server.
  //
  // A report illustrated with somebody else's kitchen is worse than one with
  // no pictures, so every branch ends in an image this reader could actually
  // have been shown for their style.
  function visualsFor(content) {
    var block = (cfg && cfg.report && cfg.report.visuals) || {};
    var stored = (content && content.visuals) || {};
    var byStyle = (block.defaults || {})[(content || {}).style_id] || {};
    var steps = block.material_steps || [];

    var board = stored.moodboard
      || chosenOnStep(block.moodboard_step)
      || byStyle.moodboard;

    var mats = [];
    var storedMats = stored.materials || [];
    for (var i = 0; i < steps.length; i++) {
      var one = storedMats[i] || chosenOnStep(steps[i])
        || (byStyle.materials || [])[i];
      var rec = one && imageById(one);
      if (rec) mats.push(rec);
    }
    return { moodboard: board && imageById(board), materials: mats };
  }

  function figureNode(cls, item, caption) {
    var fig = elm("figure", cls);
    var img = document.createElement("img");
    img.src = item.img;
    img.alt = "";
    img.loading = "lazy";
    img.draggable = false;
    fig.appendChild(img);
    if (caption && item.label) {
      fig.appendChild(elm("figcaption", null, item.label));
    }
    return fig;
  }

  // --- typed section bodies (schema 2) -------------------------------------

  function paletteBody(d) {
    var frag = document.createDocumentFragment();

    // The board they chose at the colour step, at the head of the section the
    // colours came out of. It is the one picture in the report that says "this
    // is yours" without a sentence having to say it.
    var board = (reportVisuals || {}).moodboard;
    if (board) frag.appendChild(figureNode("palette-board", board, true));

    frag.appendChild(elm("p", "section-intro", d.intro));

    var list = elm("ul", "swatch-list");
    (d.colors || []).forEach(function (c, i) {
      var li = item("li", "swatch-row", i);
      var dot = elm("span", "swatch-dot");
      // Validated to #rrggbb server-side before it was ever stored.
      dot.style.backgroundColor = c.hex;
      li.appendChild(dot);

      var text = elm("div", "swatch-text");
      var head = elm("p", "swatch-name", c.name);
      head.appendChild(elm("span", "swatch-hex", c.hex));
      text.appendChild(head);
      text.appendChild(elm("p", "swatch-role", c.role + " \u00B7 " + c.finish));
      text.appendChild(elm("p", "swatch-where", c.where));
      li.appendChild(text);
      list.appendChild(li);
    });
    frag.appendChild(list);
    frag.appendChild(elm("p", "callout", d.closing_rule));
    return frag;
  }

  function mistakesBody(d) {
    var list = elm("ol", "mistake-list");
    (d.items || []).forEach(function (m, i) {
      var li = item("li", "mistake", i);
      li.appendChild(elm("span", "mistake-num", String(i + 1)));
      var box = elm("div", "mistake-text");
      box.appendChild(elm("h3", "mistake-title", m.title));
      box.appendChild(elm("p", "mistake-body", m.body));
      box.appendChild(elm("p", "mistake-fix", "\u2192 Fix: " + m.fix));
      li.appendChild(box);
      list.appendChild(li);
    });
    return list;
  }

  function materialsBody(d) {
    var frag = document.createDocumentFragment();

    // The worktop and the backsplash they picked, side by side above the
    // verdicts. This section is a set of judgements about surfaces; showing
    // the two surfaces it is judging is the difference between reading advice
    // and reading advice about your own kitchen.
    var mats = (reportVisuals || {}).materials || [];
    if (mats.length) {
      var strip = elm("div", "material-strip");
      mats.forEach(function (m) {
        strip.appendChild(figureNode("material-shot", m, true));
      });
      frag.appendChild(strip);
    }

    frag.appendChild(elm("p", "section-intro", d.intro));

    var list = elm("ul", "verdict-list");
    (d.pairs || []).forEach(function (p, i) {
      var li = item("li", "verdict", i);
      var head = elm("p", "verdict-head");
      head.appendChild(elm("span", "verdict-combo", p.combo));
      head.appendChild(elm("span", "badge badge-" + p.verdict, p.verdict));
      li.appendChild(head);
      li.appendChild(elm("p", "verdict-why", p.why));
      list.appendChild(li);
    });
    frag.appendChild(list);
    frag.appendChild(elm("p", "callout", d.rule));
    return frag;
  }

  function shoppingBody(d) {
    var frag = document.createDocumentFragment();
    var list = elm("ol", "buy-list");
    (d.items || []).forEach(function (buy, i) {
      var li = item("li", "buy", i);
      li.appendChild(elm("span", "buy-num", String(i + 1)));
      var box = elm("div", "buy-text");
      box.appendChild(elm("p", "buy-name", buy.name));
      box.appendChild(elm("p", "buy-note", buy.priority_note));
      li.appendChild(box);
      list.appendChild(li);
    });
    frag.appendChild(list);

    if ((d.skip || []).length) {
      var skip = elm("div", "skip-block");
      skip.appendChild(elm("p", "skip-label", "Skip"));
      d.skip.forEach(function (s) {
        var row = elm("p", "skip-row");
        row.appendChild(elm("span", "skip-name", s.name));
        row.appendChild(document.createTextNode(" " + s.why));
        skip.appendChild(row);
      });
      frag.appendChild(skip);
    }
    return frag;
  }

  function dnaBody(d) {
    var frag = document.createDocumentFragment();
    (d.narrative || []).forEach(function (para_) {
      frag.appendChild(elm("p", "section-body", para_));
    });
    var list = elm("ul", "implications");
    (d.implications || []).forEach(function (line, i) {
      var li = item("li", "implication", i);
      li.textContent = line;
      list.appendChild(li);
    });
    frag.appendChild(list);
    return frag;
  }

  function splurgeBody(d) {
    var frag = document.createDocumentFragment();
    var split = elm("div", "split");

    var up = item("div", "splurge-card", 0);
    up.appendChild(elm("p", "split-label", "Splurge"));
    up.appendChild(elm("p", "splurge-item", d.splurge.item));
    up.appendChild(elm("p", "splurge-why", d.splurge.why));
    split.appendChild(up);

    var down = item("div", "save-card", 1);
    down.appendChild(elm("p", "split-label", "Save"));
    var saves = elm("ul", "save-list");
    (d.saves || []).forEach(function (s) {
      var li = elm("li", "save");
      li.appendChild(elm("span", "save-item", s.item));
      li.appendChild(document.createTextNode(" " + s.why));
      saves.appendChild(li);
    });
    down.appendChild(saves);
    split.appendChild(down);

    frag.appendChild(split);
    frag.appendChild(elm("p", "split-note", d.split_note));
    return frag;
  }

  var SECTION_BODY = {
    palette: paletteBody,
    mistakes: mistakesBody,
    materials: materialsBody,
    shopping: shoppingBody,
    dna: dnaBody,
    splurge: splurgeBody
  };

  function isTyped(version) {
    return /(^|-)2(-partial)?$/.test(version || "");
  }

  function buildSection(sec, typed) {
    var block = elm("article", "section");
    block.appendChild(elm("h2", "section-title", sec.title || ""));

    var build = typed && SECTION_BODY[sec.id];
    if (build && sec.data) {
      try {
        block.appendChild(build(sec.data));
        return block;
      } catch (e) { /* fall through to prose */ }
    }
    block.appendChild(para(sec.body || "", "section-body"));
    return block;
  }

  // Paid view. The two-column table is a teaser device — a short title beside
  // a truncated reveal is what makes a locked row read as withheld. Once it is
  // bought it is a document, so each section gets a heading with its own rule
  // and a body shaped like its content: swatches, numbered cards, verdicts.
  //
  // Sections arrive across several polls, so this only ever appends what is
  // new. One that resolves late still lands in the right place: the payload is
  // always in report order, so a newcomer goes immediately before the first
  // already-rendered section that follows it.
  //
  // Schema 1 reports predate the typed data and still exist in the database,
  // so they fall through to the prose renderer they were written for.
  // The order the document is read in belongs to the config, not to whichever
  // model call happened to finish first. Enabled sections, in the order they
  // are configured.
  function reportOrder(content) {
    var configured = ((cfg && cfg.report && cfg.report.sections) || [])
      .filter(function (sec) { return sec.enabled !== false; })
      .map(function (sec) { return sec.id; });
    if (configured.length) return configured;
    // The report can arrive before the config does. The payload is built in
    // report order too, so it is the same answer rather than a different one.
    return (content.sections || []).map(function (sec) {
      return sec && sec.id;
    });
  }

  // The seam the elements sit on, read out of the config rather than by naming
  // "palette" here: the last section the reader is given for nothing. Same rule
  // the preview uses, so the two views cannot drift apart.
  function elementsAnchor() {
    var sections = ((cfg && cfg.report && cfg.report.sections) || [])
      .filter(function (sec) { return sec.enabled !== false; });
    var anchor = null;
    for (var i = 0; i < sections.length; i++) {
      var mode = (sections[i].reveal && sections[i].reveal.mode) || "locked";
      if (mode !== "visible") break;
      anchor = sections[i].id;
    }
    return anchor || (sections[0] && sections[0].id) || null;
  }

  function placeElements(content) {
    if (paidElements) return;
    paidElements = true;
    var node = elementsSection(true, content.elements);
    if (!node) return;
    el.report.appendChild(node);
    observeSection(node);
  }

  // Strictly in order, and only ever a prefix of it. A section is rendered
  // once every section above it is already on screen, so the reader never
  // watches "Materials" appear over the hole where "The 5 Mistakes" is still
  // being written and then get pushed down when it lands. Nothing shows at all
  // until the palette is in — the generating card covers that wait, and a
  // report that opens on its fourth section is not the document that was sold.
  function renderUnlockedReport(content) {
    // The two share section classes, so the preview's must not survive into
    // the paid view — it would leave paid sections wired to the paywall.
    el.report.classList.remove("report-preview");
    el.report.classList.add("report-unlocked");
    placeVisualizer();
    var typed = isTyped(content.version);
    // Resolved on every poll: the first one may arrive before the config has,
    // and the section builders below read it as they run.
    reportVisuals = visualsFor(content);

    var arrived = {};
    (content.sections || []).forEach(function (sec) {
      if (sec && sec.id) arrived[sec.id] = sec;
    });

    var order = reportOrder(content);
    var anchor = elementsAnchor();
    for (var i = 0; i < order.length; i++) {
      var id = order[i];
      if (!rendered[id]) {
        var sec = arrived[id];
        if (!sec) break;                  // the first gap ends the run
        var block = buildSection(sec, typed);
        rendered[id] = block;
        el.report.appendChild(block);     // always in order, so never inserted
        observeSection(block);
      }
      if (id === anchor) placeElements(content);
    }

    markHero();
  }

  // The opening section carries the choreography, and which section that is
  // can change: a palette that resolves after another section still takes the
  // top, and the sequence belongs to whatever is first.
  function markHero() {
    var sections = el.report.children;
    for (var i = 0; i < sections.length; i++) {
      sections[i].classList.toggle("is-hero", i === 0);
    }
  }

  // --- reveals -------------------------------------------------------------

  // The title lands first, then each section as it comes into view. Sections
  // arrive over several polls, so the observer outlives any single render and
  // newcomers are handed to it as they are built.
  //
  // Only transform and opacity animate, and each section is unobserved the
  // moment it has played — once per section, not on every scroll.
  function instantReveal() {
    return !window.IntersectionObserver || prefersReducedMotion();
  }

  function revealHead() {
    var heads = [el.resultKicker, el.resultName, el.resultBlurb];
    heads.forEach(function (node, i) {
      if (!node) return;
      node.classList.add("reveal-head");
      node.style.setProperty("--i", i);
    });
    if (instantReveal()) {
      heads.forEach(function (n) { if (n) n.classList.add("is-revealed"); });
      return;
    }
    // Next frame, so the starting state is painted before the transition.
    requestAnimationFrame(function () {
      heads.forEach(function (n) { if (n) n.classList.add("is-revealed"); });
    });
  }

  function observeSection(block) {
    if (instantReveal()) {
      block.classList.add("is-revealed");
      return;
    }
    if (!sectionIO) sectionIO = makeObserver();
    sectionIO.observe(block);
  }

  function makeObserver() {
    function reveal(node) {
      if (node.classList.contains("is-revealed")) return;
      node.classList.add("is-revealed");
      io.unobserve(node);
    }

    var io = new IntersectionObserver(function (entries) {
      // A jump — a restored scroll position, an anchor, a hard flick — can
      // carry a section from below the fold to above it without ever
      // intersecting, and an unrevealed section is invisible. Anything now
      // scrolled past has to play too, or someone has paid for a blank gap.
      // Measure first, then write, so nothing is read back mid-mutation.
      var waiting = el.report.querySelectorAll(".section:not(.is-revealed)");
      var passed = [];
      for (var p = 0; p < waiting.length; p++) {
        if (waiting[p].getBoundingClientRect().bottom < 0) passed.push(waiting[p]);
      }
      entries.forEach(function (entry) {
        if (entry.isIntersecting) reveal(entry.target);
      });
      passed.forEach(reveal);
    }, { threshold: REVEAL_THRESHOLD });

    return io;
  }

  // --- free (pre-Stripe) result -------------------------------------------

  // The one locked section worth naming before anyone scrolls. Five of the six
  // are things a reader can imagine wanting; the mistakes section is the one
  // that costs money not to have, so it gets a line of its own directly under
  // the blurb, above the report rather than inside it. Templated in config so
  // the number and the wording stay copy rather than code.
  function buildMistakesTeaser(style) {
    var copy = (cfg.result && cfg.result.mistakes_teaser) || "";
    if (!copy) return null;
    var node = elm("p", "mistakes-teaser");
    node.id = "mistakes-teaser";
    node.textContent = fillHook(copy, hookWordsFor(style));
    node.addEventListener("click", focusCta);
    return node;
  }

  // Two-screen placement: above the report card, where it has always been.
  // Single-page puts it inside the card instead, under the offer, which is the
  // seam `addOffer` owns.
  function renderMistakesTeaser(style) {
    var node = buildMistakesTeaser(style);
    if (!node) return;
    el.report.parentNode.insertBefore(node, el.report);
    el.mistakesTeaser = node;
  }

  // One line of context immediately above the button, built here so the shell
  // markup stays a plain container.
  // What the locked rows are worth, said once, between the sections and the
  // button. It sits here rather than on the paywall alone because this is the
  // screen where somebody decides whether to keep reading, and the number is
  // a market cost of getting a worktop or a cabinet colour wrong — not a
  // saving we have measured and cannot support.
  function renderValueBanner() {
    var copy = (cfg.result && cfg.result.value_banner) || "";
    if (!copy) return;
    var banner = el.valueBanner;
    if (!banner) {
      banner = document.createElement("p");
      banner.className = "value-banner";
      banner.id = "value-banner";
      el.cta.parentNode.insertBefore(banner, el.cta);
      el.valueBanner = banner;
    }
    banner.textContent = copy;
  }

  function renderCtaNote() {
    var sections = ((cfg.report && cfg.report.sections) || [])
      .filter(function (sec) { return sec.enabled !== false; });
    var note = el.ctaNote;
    if (!note) {
      note = document.createElement("p");
      note.className = "cta-note";
      note.id = "cta-note";
      el.cta.parentNode.insertBefore(note, el.cta);
      el.ctaNote = note;
    }
    note.textContent = fillWords(
      words("checkout.unlock_note", "Unlock all {n} sections \u00B7 {price}"),
      { n: numberWord(sections.length), price: formatPrice() });
  }

  // Spelled out, because the line reads as a sentence rather than a spec.
  // A funnel may bring its own list — Romanian counts "șase", not "six" —
  // and one that does not gets these eleven, unchanged.
  var NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six",
                      "seven", "eight", "nine", "ten"];

  function numberWord(n) {
    var own = ((cfg && cfg.checkout) || {}).number_words;
    var list = (own && own.length > n) ? own : NUMBER_WORDS;
    return list[n] || String(n);
  }

  function watchCta() {
    if (!window.IntersectionObserver) { track("paywall_view"); paywallTracked = true; return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting && !paywallTracked) {
          paywallTracked = true;
          track("paywall_view");
          io.disconnect();
        }
      });
    }, { threshold: 0.5 });
    io.observe(el.cta);
  }

  // --- a funnel's own result page --------------------------------------------
  //
  // One funnel now wants a result page that is not this one's. Rather than a
  // second design growing inside these five thousand lines behind flags, a
  // config may name a script and a stylesheet and take the page over: this
  // file computes the run — the winner, the tallies, what was tapped, what is
  // locked — hands it across, and stops drawing.
  //
  // The seam is deliberately narrow and one-directional. A module renders the
  // pre-purchase page and nothing else: the paid report is drawn by
  // `buildSection` off SECTION_BODY for every funnel, unconditionally, and
  // payment is never handed over — the module is given the consent box and the
  // pay button this file already built and wired, to place where it wants
  // them. It cannot make a payment; it can only put ours somewhere.
  //
  // A funnel with no `result_module` never reaches any of this.

  var moduleAssets = {};

  function resultModule() {
    return (cfg && cfg.result_module) || "";
  }

  // Script and stylesheet, once each, in that order — the module's own render
  // measures nothing, but a page that paints unstyled and then restyles is a
  // flash the reader sees.
  function loadAsset(url, done) {
    if (!url) return done();
    if (moduleAssets[url] === "done") return done();
    if (moduleAssets[url]) return moduleAssets[url].push(done);
    var waiting = moduleAssets[url] = [done];
    function settle() {
      moduleAssets[url] = "done";
      waiting.forEach(function (fn) { fn(); });
    }
    var node;
    if (/\.css($|\?)/.test(url)) {
      node = document.createElement("link");
      node.rel = "stylesheet";
      node.href = url;
    } else {
      node = document.createElement("script");
      node.src = url;
      node.async = false;
    }
    node.onload = settle;
    // A module that will not load must not leave the reader on a blank page,
    // so a failure settles too and `renderModuleResult` falls back to this
    // file's own result.
    node.onerror = settle;
    document.head.appendChild(node);
  }

  // The run's tallies for a named set of tags, in the order asked for.
  //
  // Which tags are elements and which are energy is not something this file
  // can know — the vocabulary belongs to the funnel, and this one has three
  // axes where kitchen has two. So the raw scores go across and the module,
  // which does know, asks for the groups it wants.
  function tallyOf(names) {
    return (names || []).map(function (tag) {
      return { tag: tag, score: scores[tag] || 0 };
    });
  }

  // What the module is given. Everything in here is the finished run — nothing
  // it is handed can be recomputed by a page that was reached through a
  // redirect, which is the same reason the paid view stores its elements.
  function resultContext(win) {
    var picks = {};
    ((cfg.swipe && cfg.swipe.steps) || []).forEach(function (step) {
      var id = chosenOnStep(step.id);
      var item = id && imageById(id);
      if (item) picks[step.id] = item;
    });

    var collapsed = collapsedIds();
    var sections = ((cfg.report && cfg.report.sections) || [])
      .filter(function (sec) { return sec.enabled !== false; })
      .map(function (sec) {
        return {
          id: sec.id,
          title: sec.title,
          teaser_line: sec.teaser_line || "",
          locked: ((sec.reveal || {}).mode || "locked") !== "visible",
          collapsed: !!collapsed[sec.id],
          reveal: (win.reveals || {})[sec.id] || null
        };
      });

    var ctx = {
      cfg: cfg,
      style: {
        id: win.id, name: win.name, blurb: win.blurb || "",
        tags: (win.tags || []).slice(),
        reveals: win.reveals || {}
      },
      tally: tallyOf,
      picks: picks,
      chosen: chosen.slice(),
      // Beside the choices, because it is the same kind of fact about the run
      // and the strip draws both. Empty on every funnel with no clock on it.
      timed_out: timedOutSteps.slice(),
      // The tile rule, handed over rather than restated. What one round shows
      // — a cross where the clock answered, the open frame where the round
      // was played on identical closed ones, the tapped card otherwise — is
      // one statement, and the row between rounds, the grid on the analysing
      // screen and the strip on this page all have to make it the same way.
      tile: stepTile,
      scores: JSON.parse(JSON.stringify(scores)),
      hookWords: hookWordsFor(win),
      fillHook: function (text) { return fillHook(text, hookWordsFor(win)); },
      strength: (win.reveals || {}).mistake_one || null,
      strengthCopy: (cfg.report && cfg.report.mistake_one) || {},
      sections: sections,
      price: formatPriceShort(),
      // Both figures and the block behind them, so a module can draw the
      // comparison without recomputing which of the two is live.
      sale: saleOf(),
      priceRegular: formatPriceShort(cfg.pricing.amount_cents),
      withPrice: withPrice,
      // The offer, as this file built it. `nodes` are real, live and already
      // listening — the consent box gates the button, the button takes the
      // money — and a module places them rather than making its own.
      commerce: commerceCopy(),
      nodes: {
        commerce: el.commerce, consent: el.withdrawal, payButton: el.payButton,
        payError: el.payError, trust: el.trust, price: el.price,
        manifest: el.manifest, anchor: el.payAnchor, legal: el.legal,
        // The wallet's own block, when a funnel offers one. `xpReserve` puts
        // it beside the pay button while that button is still in the commerce
        // container, so a module that moves the button has to move this with
        // it or leave the wallet behind in a box it just hid.
        //
        // `walletSummary` is the price row the wallet path shows in place of
        // the ordinary one, and it travels for the same reason: `xpReserve`
        // files it next to `el.price`, which a module is free to leave behind.
        wallet: xpBlock, walletSummary: el.xpSummary
      },
      checkout: startCheckout,
      track: function (name, extra) { track(name, null, extra); },
      // The email gate, when this funnel has one, and the call that submits
      // it. Null on every priced funnel, which is what keeps their modules'
      // pages exactly what they were.
      leadGate: leadGate(),
      submitLead: submitLead,
      // The card a module drew its offer into, so `paywall_view` and
      // InitiateCheckout fire when that card reaches the reader rather than
      // when a hidden container does.
      watchOffer: watchOffer
    };
    // The reaction times, on the funnels that record them and on no other:
    // the key is added rather than left empty, so a funnel without
    // `track_timing` hands its module exactly the context it always did.
    if (timingTracked()) ctx.elapsed = JSON.parse(JSON.stringify(stepTimes));
    // The click identifiers, on the funnels that pass them on and no other.
    if (cfg.rsoc) ctx.passthrough = heldPassthrough();
    return ctx;
  }

  // The delivered half of the same seam. Everything the pre-purchase page
  // needed the run for — the tallies, the taps, the winner — is gone by now:
  // this page is reached through a link in an email, in a tab that never ran
  // the quiz. So the context is built from the stored report instead, which
  // is exactly why the sign, the elements and the visuals were put in it.
  function deliveredContext(content, complete) {
    var style = styleById(content.style_id) || {};
    var sections = (content.sections || []).map(function (sec) {
      return {
        id: sec.id, title: sec.title, data: sec.data,
        // Everything is open now. The lock state is the one thing that
        // differs from the page before the money.
        locked: false
      };
    });
    var out = {
      cfg: cfg,
      delivered: true,
      complete: !!complete,
      style: {
        id: content.style_id, name: content.style_name || style.name || "",
        blurb: style.blurb || "", tags: (style.tags || []).slice(),
        reveals: style.reveals || {}
      },
      sign: content.sign || "",
      // What the reader said pulled them here, as the report stored it. The
      // run is long gone by the time this page is opened — it is reached
      // through a link in an email — so the tag travels on the report the
      // same way the sign and the visuals do. A report without one, which is
      // every kitchen and zodiac v1 report, hands the module an empty string
      // and the module does nothing with it.
      purpose: content.purpose || "",
      elements: (content.elements || []).slice(),
      visuals: content.visuals || {},
      // The tile rule, handed over rather than restated. What one round shows
      // — a cross where the clock answered, the open frame where the round
      // was played on identical closed ones, the tapped card otherwise — is
      // one statement, and the row between rounds, the grid on the analysing
      // screen and the strip on this page all have to make it the same way.
      tile: stepTile,
      images: _imagesById(),
      sections: sections,
      version: content.version || "",
      typed: isTyped(content.version)
    };
    // The same two additions the page before the money gets, and under the
    // same condition: the identifiers, and the tracker a tap on a partner
    // link reports through. Every funnel without the block is handed exactly
    // the context it always was.
    if (cfg && cfg.rsoc) {
      out.passthrough = heldPassthrough();
      out.track = function (name, extra) { track(name, null, extra); };
    }
    return out;
  }

  function _imagesById() {
    var out = {};
    ((cfg && cfg.swipe && cfg.swipe.steps) || []).forEach(function (step) {
      (step.pairs || []).forEach(function (pair) {
        (pair.images || []).forEach(function (item) {
          if (item && item.id) out[item.id] = item;
        });
      });
    });
    return out;
  }

  function renderModuleDelivered(content, complete, mod) {
    var root = el.moduleRoot;
    if (!root) {
      root = elm("div", "result-module");
      root.id = "result-module";
      el.report.parentNode.insertBefore(root, el.report);
      el.moduleRoot = root;
    }
    // The built-in document and its heading furniture stay off: this page has
    // its own, and two kickers is worse than the wrong one.
    el.report.hidden = true;
    [el.resultKicker, el.resultName, el.resultBlurb].forEach(function (node) {
      if (node) node.hidden = true;
    });
    root.hidden = false;

    if (!mod || typeof mod.delivered !== "function") {
      // No module, or one that predates this: the report is the thing
      // that was paid for, so it is drawn the way it always was rather
      // than not at all.
      root.hidden = true;
      el.report.hidden = false;
      [el.resultKicker, el.resultName, el.resultBlurb]
        .forEach(function (node) { if (node) node.hidden = false; });
      renderUnlockedReport(content);
      return;
    }
    try {
      mod.delivered(root, deliveredContext(content, complete));
    } catch (e) {
      root.hidden = true;
      el.report.hidden = false;
      renderUnlockedReport(content);
    }
  }

  // The module's stylesheet and script, in that order, and then whatever it
  // exported — or null if either failed to arrive. Nothing on screen changes
  // in here: what is showing while this runs, and what replaces it, is the
  // caller's decision, and that is the whole point. A funnel that delegates
  // its result must not paint this file's version of the page first; the
  // wait belongs to the loading state, which is already on screen and already
  // this funnel's own colour.
  // Held across the polls the delivered path makes: the module is fetched
  // once, and every poll after the first finds it already here.
  var deliveredModule = { loading: false, ready: false, mod: null };

  function loadModule(done) {
    var css = (cfg && cfg.result_css) || "";
    loadAsset(css, function () {
      loadAsset(cfg.result_module, function () {
        // Whatever it exported, unchecked: the free page needs `render` and
        // the delivered one needs `delivered`, and a module can be a version
        // apart from this file in either direction.
        done(window.MazzinResult || null);
      });
    });
  }

  function renderModuleResult(win, mod) {
    var root = el.moduleRoot;
    if (!root) {
      root = elm("div", "result-module");
      root.id = "result-module";
      el.report.parentNode.insertBefore(root, el.report);
      el.moduleRoot = root;
    }
    // This file's own result furniture stays out of the way rather than being
    // deleted: the paid view rebuilds on these same nodes after a purchase.
    el.report.hidden = true;
    el.cta.hidden = true;
    [el.resultKicker, el.resultName, el.resultBlurb].forEach(function (node) {
      if (node) node.hidden = true;
    });
    // Built and wired here, placed by the module. Everything the offer needs
    // to be legal and to work exists before the module has drawn anything.
    renderCommerce();

    if (!mod || typeof mod.render !== "function") {
      // The module did not arrive. Put this file's own page back rather
      // than leaving a finished quiz on an empty screen.
      root.hidden = true;
      el.report.hidden = false;
      el.cta.hidden = true;
      [el.resultKicker, el.resultName, el.resultBlurb]
        .forEach(function (node) { if (node) node.hidden = false; });
      renderLockedReport(win);
      return;
    }
    try {
      mod.render(root, resultContext(win));
    } catch (e) {
      root.hidden = true;
      el.report.hidden = false;
      renderLockedReport(win);
    }
  }

  function startResult() {
    show("screen-result");
    // The walk is over, so the thing that named where in it the reader was
    // goes with it.
    hidePill();
    el.analyzingText.textContent = cfg.analyzing.text;
    el.analyzing.hidden = false;
    el.resultBody.hidden = true;
    var picks = gridPicks();
    // The fade keeps its own duration: the ground darkens at the rate it
    // always did, and the extra time a grid asks for is spent on the dark it
    // has already arrived at.
    startFade();
    var wait = analyzingMs(picks.length);
    startGrid(picks);
    startAnalyzing(wait);

    setTimeout(function () {
      var win = computeWinner();
      winnerStyleId = win.id;
      singlePage = wantsSinglePage();

      if (resultModule()) {
        // The delegation. A funnel that names a module draws its own
        // pre-purchase page, and it draws the first frame of it: the
        // analysing screen stays up while the module travels, because the
        // alternative is this file's own offer card painting on the dark
        // ground for as long as the network takes — which is what it did.
        loadModule(function (mod) {
          revealResult(win);
          renderModuleResult(win, mod);
          finishResult();
        });
        return;
      }

      revealResult(win);
      if (singlePage) {
        // No result CTA and no value banner: the button is the one at the
        // bottom of the page now, and the anchor card carries what the banner
        // used to say — once, where the decision is actually made.
        el.cta.hidden = true;
        homeJourney();
        renderLockedReport(win);
        renderCommerce();
        // The offer is on screen: the choosing is done and the photo is what
        // is being asked for.
        markJourney(1);
      } else {
        el.cta.textContent = cfg.pricing.cta;
        renderMistakesTeaser(win);
        renderValueBanner();
        renderCtaNote();
        renderLockedReport(win);
      }

      finishResult();
    }, wait);
  }

  // The analysing screen comes down and the result screen goes up. Its own
  // function because the two paths reach it at different moments: a funnel
  // drawing its own page reaches it once that page is here to draw.
  function revealResult(win) {
    stopAnalyzing();
    el.analyzing.hidden = true;
    el.resultBody.hidden = false;
    el.resultName.textContent = win.name;
    el.resultBlurb.textContent = win.blurb || "";
  }

  // Everything that happens once a result is on screen, whoever drew it.
  function finishResult() {
    // A finished quiz with a result on screen is the qualified visitor Meta
    // should be optimising towards, so Lead sits exactly here and nowhere
    // earlier — and the tracking event of the same moment carries its id.
    // Once a session where the funnel has a pixel of its own; every other
    // funnel fires it on each result, under the session's one id.
    leadMuted = !!ownPixel() && ownLeadSpent();
    var lead = pixelEventId("Lead");
    track("result_view", null, null, lead);
    pixelTrack("Lead", lead);
    if (singlePage) {
      watchCommerce();
      watchScroll();
    } else {
      watchCta();
    }
    celebrate();
  }

  // The wait before the result is the one moment the reader has nothing to do,
  // and a row of dots says only "something is happening". Naming the steps —
  // their own choices, then the comparison, then the verdict — makes the same
  // wait read as work being done on their behalf. The messages divide the
  // configured duration between them, so the screen never cuts away mid-line.
  // A funnel may name a theme, which is one class on the body and nothing
  // else — the stylesheet decides what it means. A config without one leaves
  // the page exactly as it was.
  function applyTheme() {
    var theme = (cfg && cfg.theme) || "";
    if (/^[a-z0-9-]{1,24}$/.test(theme)) {
      document.body.classList.add("theme-" + theme);
    }
  }

  // The quiz is a light page and the reading is a dark one. Without this the
  // change lands in a single frame with the result, which reads as a
  // different site rather than as an arrival — so the page darkens across the
  // wait it already has, and the result is where it was going.
  //
  // Config, not inference: absent, nothing here runs and the body keeps the
  // background it always had.
  // The colour this funnel's report is on, if it names one. A funnel that
  // does not is untouched by everything below and stays the page it was.
  function fadeTo() {
    var to = (cfg && cfg.swipe && cfg.swipe.analyzing_fade_to) || "";
    return /^#[0-9a-fA-F]{3,8}$/.test(to) ? to : "";
  }

  // The colour the analysing copy is set in once the fade has run, if the
  // funnel names one. The stylesheet's fade rules were written for a dark
  // ground and turn the type light; a funnel whose result ground is light
  // says so here and its copy stays readable on it. Absent on every funnel
  // that does not, which leaves the stylesheet to decide as it always has.
  function fadeInk() {
    var ink = (cfg && cfg.analyzing && cfg.analyzing.ink) || "";
    return /^#[0-9a-fA-F]{3,8}$/.test(ink) ? ink : "";
  }

  // Inline, on the node, which is the one thing the fade rule cannot
  // outrank. A no-op on a funnel with no ink: nothing is written.
  function paintInk(node) {
    var ink = fadeInk();
    if (ink && node) node.style.color = ink;
  }

  // The variables go on the root element rather than on the body, because the
  // html element is painted too. `html, body { background: var(--bg) }` is
  // what left the arrival half white: the body is a 560px column centred in a
  // page, so darkening it alone paints the column and leaves the canvas
  // around and below it the white it always was.
  function fadeVars(to, ms) {
    var root = document.documentElement;
    root.style.setProperty("--fade-to", to);
    root.style.setProperty("--fade-ms", ms + "ms");
    // The copy switches once the ground behind it is already dark rather than
    // easing alongside it, which would spend the middle of the wait as grey
    // type on a grey field.
    root.style.setProperty("--fade-swap", Math.round(ms * 0.45) + "ms");
  }

  function startFade() {
    var to = fadeTo();
    if (!to) return;
    var ms = Math.max(400, (cfg.analyzing && cfg.analyzing.duration_ms) || 2500);
    fadeVars(to, ms);
    paintInk(el.analyzingText);
    // Next frame, so the starting colour is painted before the transition.
    requestAnimationFrame(function () {
      document.body.classList.add("is-fading");
    });
  }

  // The same ground, arrived at rather than faded to. Somebody coming back
  // from Stripe has no light screen behind them to fade from — they open a
  // link and the page is simply the report's, from the first frame, including
  // the wait while it is written and mailed.
  function darkNow() {
    var to = fadeTo();
    if (!to) return;
    fadeVars(to, 0);
    paintInk(el.analyzingText);
    document.body.classList.add("is-fading", "is-arrived");
  }

  // Every frame they tapped, on the screen that says it is reading them. Same
  // deal as the interstitial row: the files are all in cache, so this is a
  // grid of decodes and nothing on the wire.
  //
  // Built off `chosen` rather than off the steps, so the order on screen is
  // the order they were tapped in.
  function gridPicks() {
    if (!(cfg && cfg.analyzing_echo)) return [];
    var steps = (cfg.swipe && cfg.swipe.steps) || [];
    var late = lateSteps();
    var out = [];
    for (var i = 0; i < chosen.length; i++) {
      var item = imageById(chosen[i]);
      if (!item || !item.img) continue;
      // `chosen` is one entry per step answered, in step order, so its index
      // is the step's — which is what the tile rule needs to find the flash
      // that stands in for it.
      var st = steps[i];
      out.push(stepTile(i, st && st.id, item, late));
    }
    return out;
  }

  // How long the analysing screen stays up. Without a grid it is exactly the
  // number the config has always given. With one it is the fade's own
  // half-way point — where the copy already swaps, and where the ground is
  // dark enough to put frames on — plus the sequence, plus a beat to look at
  // the finished thing before the result takes the page.
  function analyzingMs(cells) {
    var base = (cfg.analyzing && cfg.analyzing.duration_ms) || 2500;
    if (!cells) return base;
    var run = Math.round(base * 0.45)
      + cells * GRID_STAGGER_MS + ECHO_IN_MS + GRID_HOLD_MS;
    return Math.min(GRID_MAX_MS, Math.max(base, run));
  }

  function startGrid(picks) {
    var grid = el.analyzingGrid;
    if (!picks.length) {
      if (grid) { grid.hidden = true; grid.innerHTML = ""; }
      return;
    }
    if (!grid) {
      grid = elm("ul", "analyzing-grid");
      grid.id = "analyzing-grid";
      grid.setAttribute("aria-hidden", "true");
      // Above the copy, which is the line describing what is being done to
      // them. The dots and the bar stay where they are, below both.
      el.analyzing.insertBefore(grid, el.analyzing.firstChild);
      el.analyzingGrid = grid;
    }
    grid.hidden = false;
    grid.innerHTML = "";
    var slow = prefersReducedMotion();
    var lead = Math.round(
      ((cfg.analyzing && cfg.analyzing.duration_ms) || 2500) * 0.45);
    picks.forEach(function (tile, i) {
      var cell = elm("li", "analyzing-cell");
      cell.style.animationDelay =
        (slow ? 0 : lead + i * GRID_STAGGER_MS) + "ms";
      fillTile(cell, tile);
      grid.appendChild(cell);
    });
  }

  function startAnalyzing(total) {
    var lines = (cfg.analyzing && cfg.analyzing.messages) || [];
    var bar = el.analyzingBar;
    if (!bar) {
      bar = elm("div", "analyzing-bar");
      bar.setAttribute("aria-hidden", "true");
      bar.appendChild(elm("span", "analyzing-bar-fill"));
      el.analyzing.insertBefore(bar, el.analyzingDots);
      el.analyzingBar = bar;
    }
    bar.hidden = false;

    if (!lines.length) return;
    el.analyzingText.textContent = lines[0];
    if (lines.length < 2 || prefersReducedMotion()) return;

    // Over the wait this screen was given rather than over the config's
    // number. They are the same number on every funnel that draws no grid.
    var hold = Math.max(600, (total || cfg.analyzing.duration_ms || 2500)
                        / lines.length);
    var i = 0;
    analyzingTimer = setInterval(function () {
      i += 1;
      if (i >= lines.length) { stopAnalyzing(); return; }
      el.analyzingText.textContent = lines[i];
    }, hold);
  }

  function stopAnalyzing() {
    if (analyzingTimer) clearInterval(analyzingTimer);
    analyzingTimer = null;
    if (el.analyzingBar) el.analyzingBar.hidden = true;
    if (el.analyzingGrid) {
      el.analyzingGrid.hidden = true;
      el.analyzingGrid.innerHTML = "";
    }
  }

  // A single small burst when the result lands. Purely decorative, never
  // repeated, and skipped outright when motion is unwelcome.
  function celebrate() {
    if (confettiDone || prefersReducedMotion()) return;
    confettiDone = true;

    var host = el.resultBody;
    if (!host) return;
    var field = document.createElement("div");
    field.className = "confetti";
    field.setAttribute("aria-hidden", "true");

    var colors = ["#C05621", "#FDF1E7", "#D4A853"];
    for (var i = 0; i < CONFETTI_COUNT; i++) {
      var bit = document.createElement("i");
      var size = 4 + Math.round(Math.random() * 2);          // 4-6px
      bit.style.left = (Math.random() * 100).toFixed(2) + "%";
      bit.style.width = size + "px";
      bit.style.height = size + "px";
      bit.style.backgroundColor = colors[i % colors.length];
      bit.style.setProperty("--drift", (Math.random() * 48 - 24).toFixed(1) + "px");
      bit.style.setProperty("--spin", Math.round(Math.random() * 360 - 180) + "deg");
      bit.style.animationDuration = (1.2 + Math.random() * 0.4).toFixed(2) + "s";
      bit.style.animationDelay = (Math.random() * 0.25).toFixed(2) + "s";
      field.appendChild(bit);
    }

    host.appendChild(field);
    setTimeout(function () {
      if (field.parentNode) field.parentNode.removeChild(field);
    }, CONFETTI_LIFE_MS);
  }

  // --- the visualizer -------------------------------------------------------

  // A photograph of the reader's own kitchen, redrawn in the style the report
  // just described. It is the headline of the funnel that sells it, so it sits
  // above the palette rather than under the document — and it exists at all
  // only where the config says so, which is what keeps every other funnel's
  // unlocked report byte-for-byte what it was.
  //
  // The whole thing is one small state machine over what the server says:
  //   none -> uploaded -> generating -> ready
  // with `failed` reachable from generating and returning to uploaded. The
  // server owns every transition; this only ever draws the state it is told
  // and asks for the next one. That is deliberate — a page that decided for
  // itself that a render was running would keep saying so after a reload, and
  // one that counted its own credits would disagree with the thing being
  // billed.

  var VIZ_POLL_MS = 2500;
  var VIZ_ROTATE_MS = 4000;

  // Refusals that mean "not for this purchase, ever" rather than "not now".
  // Every one of them is decided before any work is done and none of them can
  // change while the page is open, so the section retires instead of retrying.
  var DEAD = ["no_visualizer", "no_funnel", "no_purchase", "not_paid"];

  function vizConfig() {
    var block = cfg && cfg.visualizer;
    if (!block || block.enabled !== true) return null;
    return block;
  }

  // On the paid page it needs the purchase token. On the free one it needs a
  // funnel that has opted into taking the photo early, and the session id the
  // quiz has been sending with every event since boot.
  function vizOn() {
    var block = vizConfig();
    if (!block) return false;
    if (unlockedCs) return true;
    return block.pre_purchase === true && !!sessionId;
  }

  // The credential this page has, as the query string every call appends.
  // Which one it is decides almost nothing below — the server draws the same
  // line in one place and the client does not need a second copy of it.
  function vizAuth() {
    if (unlockedCs) return "cs=" + encodeURIComponent(unlockedCs);
    return "session_id=" + encodeURIComponent(sessionId)
      + "&funnel=" + encodeURIComponent(slug);
  }

  // Before the money. The section is the same article in the same place either
  // way; what changes is that there is no generating and no result, because
  // the thing that costs money has not been bought yet.
  function vizPre() {
    return !unlockedCs;
  }

  // What the reader already owns, shown back to them: the three colours their
  // choices produced and the fittings those choices ranked highest.
  //
  // Nothing here crosses the paid line, and the line is worth restating
  // because this is a new place to cross it. The dots are painted from the
  // `rgb` triple the funnel JSON carries — the free payload has no `hex` in it
  // at all — and the paint CODE is what the report is bought for, so no code
  // is written, no `swatch-hex` node is built, and the element chips carry
  // their label without the `spec` subline that belongs to the paid detail
  // view. What is on screen here is exactly what the free result page below
  // already shows.
  function yoursStrip(block) {
    var style = styleById(winnerStyleId);
    var colors = (((style || {}).reveals || {}).palette || {}).colors || [];
    // Five blocks and four thumbs. `pickElements` is the same picker the
    // Style Elements strip used, so the four are still the four this run
    // actually ranked highest — the strip is gone, the picker is not.
    colors = colors.slice(0, 5);
    var items = pickElements().slice(0, 4);
    if (!colors.length && !items.length) return null;

    var node = elm("div", "viz-yours");

    if (colors.length) {
      node.appendChild(elm("p", "viz-yours__label",
                           block.palette_label || "YOUR PALETTE"));
      var swatches = elm("ul", "viz-yours__colors");
      colors.forEach(function (c) {
        var li = elm("li", "viz-yours__color");
        li.style.backgroundColor = swatchColor(c);
        li.setAttribute("title", c.name || "");
        swatches.appendChild(li);
      });
      node.appendChild(swatches);
    }

    // Four materials, named and pictured, in the free form: the picture and
    // its label, never the `spec` subline that belongs to the paid detail view.
    //
    // The picture is a flat close-up of the surface — a `swatch` — and not the
    // room shot the quiz used. The quiz frames are whole kitchens, and a whole
    // kitchen shrunk to a 64px square is four or five materials, a window and
    // a worktop all at once, which at that size is mud. A close-up of the same
    // material is one thing at one scale, which is what the reader is being
    // shown: this is your brass, this is your concrete.
    //
    // `img` is still the fallback, so a funnel whose items carry no `swatch` —
    // /kitchen, or this one served from a JSON cached before the key existed —
    // renders exactly what it rendered before rather than four broken frames.
    if (items.length) {
      node.appendChild(elm("p", "viz-yours__label",
                           block.materials_label || "YOUR MATERIALS"));
      var grid = elm("ul", "viz-yours__items");
      items.forEach(function (item) {
        var li = elm("li", "viz-yours__item");
        var frame = elm("span", "viz-yours__thumb");
        var img = document.createElement("img");
        img.src = item.swatch || item.img;
        img.alt = "";
        // Lazy, the same as the elements strip these came from. The row is
        // below the fold on every phone the page is built for, and four
        // textures fetched before the style name has painted are four requests
        // competing with the thing the reader is waiting to read.
        img.loading = "lazy";
        img.draggable = false;
        frame.appendChild(img);
        li.appendChild(frame);
        li.appendChild(elm("span", "viz-yours__name", item.label || ""));
        grid.appendChild(li);
      });
      node.appendChild(grid);
    }

    if (block.yours_note) {
      node.appendChild(elm("p", "viz-yours__note", block.yours_note));
    }
    return node;
  }

  function placeVisualizer() {
    // `vizDead` and not `vizNode`: the free page rebuilds its report from
    // scratch, so a node that is no longer in the document is a node to
    // replace rather than a reason to stop.
    if (vizDead || !vizOn()) return;
    if (vizNode && vizNode.parentNode === el.report) return;
    var block = vizConfig();

    vizNode = elm("article", "section section-visualizer");
    vizNode.id = "visualizer";

    // The focused free page names nothing here. Directly above this are the
    // style name and its one-line description, and directly below is a strip
    // headed YOUR PALETTE over a row of the reader's own colours — a heading
    // saying "Your Kitchen, Transformed" and a paragraph explaining that a
    // photo becomes a picture sit between the reader and the two things that
    // make the same point by being true. A rule instead, which is the whole of
    // what the join needs. The paid report still opens with both: there it is
    // a document, and a document has a title.
    if (focusResult() && vizPre()) {
      vizNode.appendChild(ruleNode());
    } else {
      vizNode.appendChild(elm("h2", "section-title",
                              block.title || "Your Kitchen, Transformed"));
      if (block.intro) vizNode.appendChild(elm("p", "viz-intro", block.intro));
    }

    // What it costs, said before a photograph is asked for rather than after
    // one has been handed over. The upload moving ahead of the payment is only
    // fair if the price moved ahead of the upload.
    if (vizPre() && block.price_note) {
      // Held on `el` so the gate can take it down: "no price until a photo"
      // has to mean every price on the page, and this is one of them.
      el.vizPrice = elm("p", "viz-price", withPrice(block.price_note));
      vizNode.appendChild(el.vizPrice);
    }

    // Their own palette and their own fittings, directly above the box that
    // asks for a photograph. It is the answer to "what will it look like":
    // not a promise about the render, but the actual colours and materials
    // that go into it, which they picked themselves thirteen taps ago.
    if (vizPre()) {
      var yours = yoursStrip(block);
      if (yours) vizNode.appendChild(yours);
    }

    vizNode.appendChild(elm("div", "viz-body"));

    // First in the document, whatever else has already landed. Sections arrive
    // across several polls and this one is not one of them.
    el.report.insertBefore(vizNode, el.report.firstChild);
    observeSection(vizNode);

    // What state this reader is already in. Somebody who left mid-render and
    // came back through the link in their email must find the render, and
    // somebody who uploaded a photo yesterday must find the photo — not an
    // empty box offering to start again.
    if (!vizState) vizFetch("/api/visualizer/status?" + vizAuth());
    vizRender();
  }

  function vizBody() {
    return vizNode && vizNode.querySelector(".viz-body");
  }

  function vizRemove() {
    vizStopPoll();
    if (vizNode && vizNode.parentNode) vizNode.parentNode.removeChild(vizNode);
    // Retired for the life of the page. The free report re-renders and would
    // otherwise put back a section the server has just said is not on offer.
    vizDead = true;
    vizNode = null;
    vizState = null;
  }

  // Every server answer lands here. Draw, count, and keep polling only while
  // there is something to wait for.
  function vizApply(data) {
    vizState = data || null;
    var status = (data && data.status) || "none";
    // Held separately as well: `vizState` is rebuilt on every poll and the
    // consent control is rendered from other places too.
    if (data && data.country) readerCountry = data.country;
    renderConsent();

    if (vizUploading) {
      vizUploading = false;
      // Which side of the money it happened on. The same act before and after
      // a purchase is two different events, and one name for both would make
      // the whole point of moving the upload earlier unmeasurable.
      // `path` says how the photograph got here — the memory-safe bitmap
      // resize, the ordinary canvas, or raw off the camera. It is the only way
      // to see which of the three real devices actually take, which is the
      // question that started this.
      var phase = vizPre() ? "pre" : "post";
      track("viz_upload", null, {
        phase: phase,
        path: vizUploadPath || "raw"
      });

      // The signal the campaign is actually optimised against. At three
      // dollars the Purchase volume will not leave Meta's learning phase for
      // weeks, and a photograph of your own kitchen handed over before paying
      // is the highest-intent thing that happens here in any volume.
      //
      // Pre-purchase only. The same act after the money is somebody who has
      // already converted, and feeding those into the same event would teach
      // the campaign to find people who have already bought — worse than
      // sending nothing. Once a session, so replacing the photo does not
      // count twice.
      if (phase === "pre" && !pixelCartFired) {
        pixelCartFired = true;
        pixelTrack("AddToCart");
      }
    }
    if (status === "ready" && !vizSeen.ready) {
      vizSeen.ready = true;
      track("viz_ready");
    }
    if (status === "failed" && !vizSeen.failed) {
      vizSeen.failed = true;
      track("viz_failed");
    }
    // Armed again for the next round, so a regenerate that fails is counted.
    if (status === "generating") vizSeen = {};

    vizRender();
    // The paid render, and the one that happens before the money. Both are a
    // picture being made while somebody watches, and both stop the poll the
    // moment there is nothing left to wait for.
    if (status === "generating" || vizTeaserWorking()) vizPoll();
    else vizStopPoll();
  }

  // Whether the locked panel is a render in progress rather than a picture.
  // Absent on a funnel with the flag off, and absent from an engine.js reading
  // a server that has not been deployed yet, so both fall through to the blur.
  function vizTeaserWorking() {
    return !!vizState && vizState.teaser === "working";
  }

  function vizTeaserReady() {
    return !!vizState && vizState.teaser === "ready" && !!vizState.teaser_url;
  }

  function vizPoll() {
    if (vizTimer) return;
    vizTimer = setInterval(function () {
      if (vizBusy) return;
      vizFetch("/api/visualizer/status?" + vizAuth());
    }, VIZ_POLL_MS);
  }

  function vizStopPoll() {
    if (vizTimer) clearInterval(vizTimer);
    vizTimer = null;
    vizStopRotate();
  }

  // One request at a time. `body` is a FormData for the two POSTs and absent
  // for a poll.
  function vizFetch(url, body, onError) {
    if (vizBusy) return;
    vizBusy = true;
    fetch(url, body ? { method: "POST", body: body } : { cache: "no-store" })
      .then(function (r) {
        return r.json().then(function (data) {
          return { ok: r.ok, data: data };
        });
      })
      .then(function (res) {
        vizBusy = false;
        if (res.ok) { vizApply(res.data); return; }
        var code = (res.data && res.data.error) || "";

        // The server does not have this feature here — which, with the config
        // on a CDN and the code on the server, is exactly what the window
        // between a static deploy and a code deploy looks like. Take the
        // section out rather than offer a picker that would 404.
        //
        // Only on a poll, though. A section that vanishes the instant somebody
        // taps a photograph is worse than one that says what went wrong, so a
        // call with its own error handler gets routed to copy instead.
        if (!onError && DEAD.indexOf(code) !== -1) {
          vizRemove();
          return;
        }

        // Any other refusal carries its own sentence. Show it rather than a
        // generic failure: "you've used both" and "that isn't a photo" are
        // different things and the reader can act on exactly one of them.
        if (onError) onError((res.data && res.data.message) || "", code,
                             res.data);
        else vizApply(res.data && res.data.status ? res.data : vizState);
      })
      .catch(function () {
        vizBusy = false;
        // Nothing came back, or what came back was not JSON. Either way this
        // is the network class and emphatically not a reason to reach for
        // whatever copy happens to be the default.
        if (onError) onError("", "network");
      });
  }

  // --- what to say when an upload does not go through -----------------------

  // The four ways a photograph fails to arrive, in the reader's terms rather
  // than the server's. This exists because there was one fallback string for
  // every failure in the section, and it belonged to generation — so a photo
  // that was merely too big was answered with "Nothing was used up — try
  // again", which is true of a render and meaningless about an upload.
  //
  // Config wins if it carries the same keys, so this can move into the funnel
  // without a deploy; these are the defaults, not the only copy.
  // `{limit}` is filled from whatever the server actually refused it for, so
  // raising the cap is a config change rather than a copy edit — and so the
  // sentence can never name a number the server disagrees with.
  var UPLOAD_COPY = {
    size: "That photo is over {limit}MB — most phones can export a smaller "
      + "version, or try a different shot",
    format: "We couldn't read that photo — JPEG, PNG or HEIC please",
    session: "This link needs your own quiz first — take it in 2 minutes and "
      + "your photo slot will be ready",
    network: "Upload didn't go through — check your connection and try again"
  };

  var UPLOAD_LIMIT_FALLBACK = 20;

  // Which class a server code belongs to. Anything unrecognised is network,
  // because the honest thing to tell somebody about a failure we cannot name
  // is to try again — not to guess at a cause.
  var UPLOAD_CLASS = {
    too_large: "size",
    not_an_image: "format",
    wrong_format: "format",
    unreadable: "format",
    unavailable: "format",
    empty: "format",
    no_file: "format",
    unknown_session: "session",
    bad_token: "session",
    no_purchase: "session",
    not_paid: "session",
    no_visualizer: "session",
    no_funnel: "session"
  };

  function uploadCopy(code, data) {
    var block = vizConfig() || {};
    var set = block.upload_errors || {};
    var kind = UPLOAD_CLASS[code] || "network";
    var text = set[kind] || UPLOAD_COPY[kind];
    var bytes = data && data.limit_bytes;
    var mb = bytes ? Math.round(bytes / 1048576) : UPLOAD_LIMIT_FALLBACK;
    return String(text).replace(/\{limit\}/g, String(mb));
  }

  function vizRender() {
    var host = vizBody();
    if (!host) return;
    var block = vizConfig();
    var status = (vizState && vizState.status) || "none";

    host.textContent = "";

    // Whatever went wrong is said once, at the top, above whichever state the
    // reader is being put back into. A failure with no photo behind it — an
    // upload that was refused — leaves them at the picker with the reason
    // above it rather than at a picker that looks like it was never used.
    if (status === "failed" && vizState.message) {
      host.appendChild(elm("p", "viz-error", vizState.message));
    }

    var have = status === "uploaded" || (vizState && vizState.has_source);

    // Before the money there are two states and no more. Generating and ready
    // are not reachable here — the endpoint behind them takes a purchase token
    // and nothing else — so the pre-purchase branch is written as the two
    // states it actually has rather than as the paid machine with parts
    // switched off.
    if (vizPre()) {
      host.appendChild(have ? vizTeaser(block) : vizDrop(block));
      renderManifestRows();
      // The photo can arrive long after the offer rendered, and the bottom of
      // the page has to hear about it: this is what takes the gate down and
      // starts the wallet element.
      renderGate();
      return;
    }

    if (status === "generating") host.appendChild(vizWorking(block));
    else if (status === "ready") host.appendChild(vizResult(block));
    else if (have) host.appendChild(vizReady(block));
    else host.appendChild(vizDrop(block));

    if (status !== "generating") vizStopRotate();
  }

  // Their kitchen, and beside it the same photograph behind a lock.
  //
  // The blurred panel is their own picture rather than a stock frame or a grey
  // box, and that is the entire idea: what is being withheld is visibly theirs.
  // A placeholder anybody could have been shown withholds nothing.
  function vizTeaser(block) {
    var frag = document.createDocumentFragment();

    var pair = elm("div", "viz-pair viz-pair-teaser");

    // One shape for both halves, and it is the reader's own photograph's.
    //
    // The render comes back in one of three sizes the model will produce and
    // is cropped server-side to this ratio, so the two files agree — but the
    // box is set here regardless and before either picture has loaded, which
    // is what makes the wait, the teaser and the fallback blur all occupy
    // exactly the same rectangle. Nothing on this page moves when the render
    // lands.
    var before = elm("figure", "viz-half");
    var shot = vizImg(vizSourceUrl());
    shot.addEventListener("load", function () {
      if (shot.naturalWidth && shot.naturalHeight) {
        pair.style.setProperty(
          "--viz-ratio",
          String(Math.round(shot.naturalWidth / shot.naturalHeight * 1000)
                 / 1000));
      }
    });
    // The same wrapper the locked half uses, so the two media boxes are the
    // same element under the same rule rather than two things kept in step by
    // hand. The wash and the lock belong to the locked one and are turned off
    // here by the modifier.
    var frame = elm("div", "viz-shade is-plain");
    frame.appendChild(shot);
    before.appendChild(frame);
    before.appendChild(elm("figcaption", "viz-caption",
                           block.before_label_pre || block.before_label
                           || "Your kitchen"));
    pair.appendChild(before);

    var after = elm("figure", "viz-half is-locked");
    after.appendChild(vizLockedBody(block));
    after.appendChild(elm("figcaption", "viz-caption",
                          fillHook(block.locked_label
                                   || "Your {style} transformation",
                                   hookWordsFor(styleById(winnerStyleId)))));
    // The whole panel asks the same question the offer answers, so touching
    // any of it goes there. `focusCta` and not `scrollToCommerce`: on a funnel
    // whose offer is still on its own screen the commerce block is hidden and
    // scrolling to it does nothing, which would make the lock a dead end.
    after.addEventListener("click", focusCta);
    pair.appendChild(after);

    frag.appendChild(pair);

    // The bridge from the locked panel to the offer.
    //
    // This is the one moment on the page where the reader can see what they do
    // not have: their own kitchen beside their own kitchen behind a lock. The
    // block that sells it is a screen and a half further down, and asking
    // somebody at the peak of wanting a thing to go and find the button is
    // asking them to cool off on the way. It takes no money and starts no
    // checkout — it scrolls, exactly as the panel's own tap does.
    //
    // Only ever when there is a photograph. `vizTeaser` is already the
    // photo-present branch, but the check is written out rather than inferred:
    // with nothing uploaded there is nothing to unlock, and the foot of the
    // page is already asking for the photograph in its own words. Read from
    // `vizState` and not from `gateUp`, because `vizRender` builds this before
    // it calls `renderGate` and the flag is one render stale here.
    // What unlocking actually sends, between the pictures and the button.
    //
    // It was a paragraph under the CTA, which is the wrong side of it: the
    // reader decides at the button, and the answer to "what am I paying for"
    // has to arrive before the question does. Two rows rather than a sentence
    // because there are two things and a reader scanning sees two.
    frag.appendChild(vizDeliver(block));

    var teaserCta = ((cfg && cfg.checkout) || {}).teaser_cta;
    if (teaserCta && vizHasPhoto()) {
      frag.appendChild(vizButton("viz-go viz-go--teaser", teaserCta,
                                 teaserTap));
    } else if (block.locked_cta) {
      // The older key, for a funnel that still carries it. Never both: two
      // full-width accent buttons under one pair of panels is two offers.
      frag.appendChild(vizButton("viz-go", block.locked_cta, focusCta));
    }

    vizWatchTeaser(pair);
    return frag;
  }

  // The two rows, and the reason they are built even when they are not shown.
  //
  // "This image, unblurred" refers to a picture. While the render is still
  // running there is no picture, and if it failed what is on screen is the
  // reader's own photograph behind a blur — in both cases the rows would be
  // pointing at nothing. So they are hidden in both.
  //
  // Hidden, not absent. The block is in the document from the first render
  // with its height reserved, and `visibility` is what turns it on: the pay
  // button underneath must be in the same place before and after a render that
  // lands twenty to thirty seconds after the reader started reading, because
  // the one thing worse than a slow picture is a button that moves under a
  // thumb already travelling towards it.
  function vizDeliver(block) {
    var box = elm("div", "viz-deliver");
    var rows = block.deliver_rows || [];
    if (block.deliver_label) {
      box.appendChild(elm("p", "viz-deliver__label", block.deliver_label));
    }
    var list = elm("ul", "viz-deliver__list");
    rows.forEach(function (row, i) {
      if (!row || !row.text) return;
      var li = elm("li", "viz-deliver__row");
      li.appendChild(icon(i === 0 ? "image" : "doc", "viz-deliver__icon"));
      var text = elm("span", "viz-deliver__text");
      // The accent lands on the half that is the promise. Bolding the whole
      // line emphasises nothing; bolding "unblurred, full resolution" is the
      // reason the line is there.
      fillAccent(text, row.text, row.accent || "");
      li.appendChild(text);
      list.appendChild(li);
    });
    box.appendChild(list);
    box.classList.toggle("is-on", vizTeaserReady());
    el.vizDeliver = box;
    return box;
  }

  // What the teaser button does, and the whole of it.
  //
  // `payIntent` is the point. `paywall_view` carries how the reader got to the
  // offer, and the observer that fires it cannot tell a scroll from a scroll
  // somebody asked for — so whichever deliberate act preceded it names itself
  // first. Filed under `scroll`, or under `mid_cta` because that is the nearest
  // existing word, this button's entire contribution would be invisible: the
  // question it exists to answer is how many people the panels send down, and
  // that number cannot be read out of a bucket it shares.
  //
  // No event of its own. `mid_cta` has one because it was the only prompt on a
  // page of blurred sections and its tap rate was the thing being measured;
  // here the tap and the arrival are the same act a second apart, and
  // `paywall_view` with this src already counts it.
  function teaserTap() {
    payIntent = "teaser_cta";
    scrollToCommerce();
  }

  // What stands in the right-hand panel before the money, in the three states
  // it can be in.
  //
  // The one that is new is the middle one: a real render of their kitchen with
  // half of it blurred. It is a file the server built and downscaled, not a
  // CSS filter over the real image — a filter is a decoration over bytes the
  // browser already has, and anybody who opens the network tab has the picture
  // unblurred. Here the blur is in the pixels and the pixels are a seventh of
  // the render, so holding the file is not holding the product.
  //
  // The other two are the wait, and the blur the page has always shown when
  // there is no render to show. Every one of them is the same box, because the
  // reader must not have the page move under their thumb when the picture
  // lands.
  function vizLockedBody(block) {
    var shade = elm("div", "viz-shade");

    if (vizTeaserReady()) {
      var real = vizImg(vizState.teaser_url);
      real.className = "viz-img viz-img--teaser";
      // A courtesy and nothing more, and worth saying so plainly: neither of
      // these stops anybody who wants the file, and neither is meant to. What
      // protects the render is that this is not the render.
      real.draggable = false;
      real.setAttribute("oncontextmenu", "return false");
      shade.classList.add("is-real");
      shade.appendChild(real);
      shade.addEventListener("click", focusCta);
      return shade;
    }

    if (vizTeaserWorking()) {
      shade.classList.add("is-working");
      var box = elm("div", "viz-wait");
      box.appendChild(elm("span", "viz-wait__spin"));
      box.appendChild(elm("p", "viz-wait__title",
                          block.preparing_title || "Preparing your kitchen"));
      box.appendChild(elm("p", "viz-wait__note",
                          block.preparing_note || ""));
      shade.appendChild(box);
      return shade;
    }

    // The fallback, unchanged: their own photograph behind a blur and a lock.
    // Reached when the funnel does not render early, when the render failed,
    // and when this engine.js is talking to a server that predates any of it.
    var blurred = vizImg(vizSourceUrl());
    blurred.className = "viz-img is-blurred";
    shade.appendChild(blurred);
    shade.appendChild(icon("lock", "viz-lock"));
    return shade;
  }

  function vizImg(src) {
    var img = document.createElement("img");
    img.className = "viz-img";
    img.src = src;
    img.alt = "";
    return img;
  }

  // The offer reaching the reader, counted once. It is the visualizer's
  // `paywall_view`: without it, "uploaded a photo" and "was actually shown
  // what they would get" are the same number, and they are not.
  function vizWatchTeaser(node) {
    if (vizTeaserSeen) return;
    var fire = function () {
      if (vizTeaserSeen) return;
      vizTeaserSeen = true;
      track("viz_teaser_view");
    };
    if (!window.IntersectionObserver) { fire(); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        io.disconnect();
        fire();
      });
    }, { threshold: 0.4 });
    io.observe(node);
  }

  // The line the reader is told before they take the photograph. Almost every
  // disappointing render is a photograph problem — too close, lights off, half
  // the room out of frame — so it is shown next to the button on every state
  // that can still lead to a generation, not once at the start.
  function vizGuide(block) {
    return elm("p", "viz-guide", block.guidance || "");
  }

  function vizButton(cls, label, onTap) {
    var btn = elm("button", cls, label);
    btn.type = "button";
    btn.addEventListener("click", onTap);
    return btn;
  }

  function vizFileInput(block) {
    var input = document.createElement("input");
    input.type = "file";
    // Everything the OS is willing to call an image, and no narrower.
    //
    // This used to name jpeg and png, which quietly greyed out most of the
    // camera roll on an iPhone: the camera writes HEIC and a portrait or
    // burst shot is an MPO, and neither matches either type. A phone's own
    // idea of what it took is more reliable than a list maintained here, and
    // the server decodes the bytes anyway — the accept attribute is a filter
    // on a picker, never a check.
    //
    // Still `image/*` and not omitted: on Android an unrestricted input
    // offers every file on the device.
    input.accept = "image/*";
    input.className = "viz-file";
    input.addEventListener("change", function () {
      var file = input.files && input.files[0];
      if (file) vizUpload(file);
    });
    return input;
  }

  function vizDrop(block) {
    var zone = elm("label", "viz-drop");
    zone.appendChild(elm("span", "viz-drop-mark", "＋"));
    zone.appendChild(elm("span", "viz-drop-cta",
                         block.upload_cta || "Choose a photo"));
    zone.appendChild(vizGuide(block));
    zone.appendChild(vizFileInput(block));

    // What happens to the photograph, answered before it is asked. It is the
    // first thing anybody sensible wonders before handing over a picture of
    // the inside of their house, and it belongs inside the tap target so it
    // cannot be scrolled past on the way to the picker.
    if (block.privacy_note) {
      zone.appendChild(elm("p", "viz-privacy", block.privacy_note));
    }
    return zone;
  }

  function vizReady(block) {
    var frag = document.createDocumentFragment();

    var figure = elm("figure", "viz-shot");
    var img = document.createElement("img");
    img.className = "viz-img";
    img.src = vizSourceUrl();
    img.alt = "";
    figure.appendChild(img);
    frag.appendChild(figure);

    // Two different reasons the button does not come back: every credit is
    // spent, or the server has stopped accepting attempts for this purchase.
    // Both end the same way, and in both cases offering a button the server
    // would refuse is worse than not offering one.
    var spent = (vizState && vizState.remaining) === 0;
    var retriable = !(vizState && vizState.retriable === false);
    if (spent || !retriable) {
      frag.appendChild(elm("p", "viz-spent",
                           (vizState && vizState.message)
                           || block.spent_note || ""));
    } else {
      frag.appendChild(vizButton("viz-go",
                                 block.generate_cta || "Transform my kitchen",
                                 vizGenerate));
      frag.appendChild(vizGuide(block));
    }

    var swap = elm("label", "viz-replace",
                   block.replace_cta || "Use a different photo");
    swap.appendChild(vizFileInput(block));
    frag.appendChild(swap);
    return frag;
  }

  function vizWorking(block) {
    var card = elm("div", "viz-working");
    card.setAttribute("aria-live", "polite");
    card.appendChild(elm("span", "viz-shimmer"));
    card.appendChild(elm("p", "viz-working-title",
                         block.generating_title || "Redrawing your kitchen…"));
    card.appendChild(elm("p", "viz-working-text", vizLines(block)[0]));
    if (block.generating_note) {
      card.appendChild(elm("p", "viz-note", block.generating_note));
    }
    vizStartRotate(card, block);
    return card;
  }

  function vizLines(block) {
    var lines = block && block.generating_messages;
    return (lines && lines.length) ? lines : ["Working…"];
  }

  var vizRotateTimer = null;

  function vizStartRotate(card, block) {
    vizStopRotate();
    if (prefersReducedMotion()) return;
    var lines = vizLines(block);
    var i = 0;
    vizRotateTimer = setInterval(function () {
      i = (i + 1) % lines.length;
      var text = card.querySelector(".viz-working-text");
      if (text) text.textContent = lines[i];
    }, VIZ_ROTATE_MS);
  }

  function vizStopRotate() {
    if (vizRotateTimer) clearInterval(vizRotateTimer);
    vizRotateTimer = null;
  }

  function vizSourceUrl() {
    return "/api/visualizer/image?which=source&" + vizAuth();
  }

  function vizResult(block) {
    // Their kitchen has been drawn. Third step, and the only place it is
    // reached — the teaser and the working state are still the second.
    markJourney(2);
    var frag = document.createDocumentFragment();

    var pair = elm("div", "viz-pair");
    pair.appendChild(vizFigure(vizSourceUrl(),
                               block.before_label || "Your kitchen", false));
    pair.appendChild(vizFigure(vizState.url,
                               block.after_label || "In your style", true));
    frag.appendChild(pair);

    if (block.enlarge_hint) {
      frag.appendChild(elm("p", "viz-hint", block.enlarge_hint));
    }

    var actions = elm("div", "viz-actions");
    // A real link rather than a scripted save: the file is same-origin and the
    // route sets the disposition, so the browser's own download does the work.
    var save = elm("a", "viz-download", block.download_cta || "Download");
    save.href = vizState.url + "&download=1";
    save.setAttribute("download", "my-kitchen-transformed.jpg");
    actions.appendChild(save);

    if ((vizState.remaining || 0) > 0) {
      actions.appendChild(vizButton("viz-again",
                                    block.regenerate_cta || "Regenerate once",
                                    vizGenerate));
    }
    frag.appendChild(actions);

    if (!(vizState.remaining > 0) && block.spent_note) {
      frag.appendChild(elm("p", "viz-spent", block.spent_note));
    }
    return frag;
  }

  function vizFigure(src, caption, after) {
    var figure = elm("figure", "viz-half" + (after ? " is-after" : ""));
    var img = document.createElement("img");
    img.className = "viz-img";
    img.src = src;
    img.alt = "";
    figure.appendChild(img);
    figure.appendChild(elm("figcaption", "viz-caption", caption));
    figure.addEventListener("click", function () { vizEnlarge(src, caption); });
    return figure;
  }

  function vizEnlarge(src, caption) {
    if (el.vizBox && el.vizBox.parentNode) {
      el.vizBox.parentNode.removeChild(el.vizBox);
    }
    var box = boxShell("vizBox", "viz-box", caption || "");
    var shell = elm("div", "lightbox-shell");
    var figure = elm("div", "sample-figure");
    var img = document.createElement("img");
    img.className = "sample-img";
    img.src = src;
    img.alt = "";
    figure.appendChild(img);
    shell.appendChild(figure);
    if (caption) shell.appendChild(elm("p", "sample-caption", caption));
    shell.appendChild(boxClose("vizBox"));
    box.appendChild(shell);
    document.body.appendChild(box);
    el.vizBox = box;
    showBox("vizBox");
  }

  // --- shrinking the photograph before it goes anywhere ---------------------

  // The longest side we send. The model reads about a megapixel and the server
  // keeps 1536, so 2048 is already more than anything downstream wants — it is
  // the point where sending more stops buying anything.
  var VIZ_UPLOAD_EDGE = 2048;
  var VIZ_UPLOAD_QUALITY = 0.85;

  // Draw it, then send what was drawn.
  //
  // This is the fix for a whole class of failure rather than a saving. A 48MP
  // Pro sensor writes HEICs past any sane request ceiling, and it writes
  // container variants a server-side decoder may not know yet — but the phone
  // that took the photograph can always display it, and anything the browser
  // can display it can draw. What leaves the device is therefore an ordinary
  // JPEG of a few hundred kilobytes, whatever exotic thing came off the
  // sensor, and it goes over mobile data in a fraction of the time.
  //
  // Three ways down, in order of how much they can be trusted with a very
  // large file:
  //
  //   bitmap — createImageBitmap with resize options. The decoder scales
  //            while decoding, so a 108MP JPEG never exists full-size in
  //            memory. This is the one that matters in an in-app WebView on
  //            a mid-range Android, where the other path runs out of memory.
  //   canvas — Image plus drawImage. Correct everywhere, allocates the whole
  //            source bitmap first.
  //   raw    — send the file exactly as the camera wrote it, and let the
  //            server decode it. The path that worked before any of this.
  //
  // Which one a device actually took is reported with the upload, because the
  // whole reason this exists is that we could not see what real phones were
  // doing.

  function vizLog(message) {
    // Console as well as telemetry: the telemetry says which path, the console
    // says why, and only one of them is available while somebody is holding
    // the phone that is failing.
    try {
      if (window.console && console.log) console.log("[viz] " + message);
    } catch (e) { /* a console that throws is not worth an upload */ }
  }

  // A canvas to a JPEG blob. `toBlob` is the right call and some older Android
  // WebViews either lack it or hand back null, so `toDataURL` is kept as the
  // way out — it is synchronous and wasteful and it works.
  function vizCanvasBlob(canvas, done) {
    function fromDataUrl() {
      try {
        var url = canvas.toDataURL("image/jpeg", VIZ_UPLOAD_QUALITY);
        var comma = url.indexOf(",");
        if (comma < 0 || url.indexOf("image/jpeg") < 0) { done(null); return; }
        var binary = atob(url.slice(comma + 1));
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        done(new Blob([bytes], { type: "image/jpeg" }));
      } catch (e) {
        done(null);
      }
    }

    if (!canvas.toBlob) {
      vizLog("toBlob missing — using toDataURL");
      fromDataUrl();
      return;
    }
    try {
      canvas.toBlob(function (blob) {
        if (blob) { done(blob); return; }
        // Documented WebView behaviour, not a theoretical branch.
        vizLog("toBlob returned null — using toDataURL");
        fromDataUrl();
      }, "image/jpeg", VIZ_UPLOAD_QUALITY);
    } catch (e) {
      vizLog("toBlob threw — using toDataURL");
      fromDataUrl();
    }
  }

  // Paint a decoded source onto a canvas at the target size and encode it.
  function vizEncode(source, w, h, how, finish) {
    var scale = Math.min(1, VIZ_UPLOAD_EDGE / Math.max(w, h));
    var canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));

    var ctx = canvas.getContext && canvas.getContext("2d");
    if (!ctx) { finish(null, "raw", "no 2d context"); return; }
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

    vizCanvasBlob(canvas, function (blob) {
      if (!blob) { finish(null, "raw", "no blob from canvas"); return; }
      finish(blob, how);
    });
  }

  // The memory-safe one. `resizeWidth` alone preserves the aspect ratio, so a
  // landscape photo is done in a single decode; a portrait one comes back
  // taller than the cap and is decoded again bounded on the other axis. Both
  // decodes are scaled, so neither holds the full-size image.
  //
  // One known cost: a photograph already narrower than the cap is resampled
  // *up* to it, because there is no way to learn the source size without
  // decoding something. It costs a slightly larger upload on small images and
  // nothing on the phone photographs this is for, all of which are wider.
  function vizBitmap(file, finish) {
    if (!window.createImageBitmap || !window.Promise) {
      finish(null, "canvas", "no createImageBitmap");
      return;
    }
    var opts = { resizeWidth: VIZ_UPLOAD_EDGE, resizeQuality: "high" };
    var first = null;
    try {
      createImageBitmap(file, opts).then(function (bmp) {
        first = bmp;
        if (bmp.height <= VIZ_UPLOAD_EDGE) return bmp;
        var narrow = Math.max(
          1, Math.round(VIZ_UPLOAD_EDGE * bmp.width / bmp.height));
        return createImageBitmap(file, {
          resizeWidth: narrow, resizeHeight: VIZ_UPLOAD_EDGE,
          resizeQuality: "high"
        });
      }).then(function (bmp) {
        if (first && first !== bmp && first.close) first.close();
        vizEncode(bmp, bmp.width, bmp.height, "bitmap",
                  function (blob, how, why) {
                    if (bmp.close) bmp.close();
                    finish(blob, how, why);
                  });
      })["catch"](function (err) {
        if (first && first.close) first.close();
        finish(null, "canvas", "createImageBitmap failed: " + err);
      });
    } catch (e) {
      finish(null, "canvas", "createImageBitmap threw");
    }
  }

  // The everywhere-else one.
  function vizCanvas(file, finish) {
    if (!window.URL || !URL.createObjectURL) {
      finish(null, "raw", "no object URLs");
      return;
    }
    var url;
    var img = new Image();
    // A photograph that will not decode in a reasonable time is one we stop
    // waiting on rather than one that leaves the reader with a dead picker.
    var timer = setTimeout(function () {
      finish(null, "raw", "decode timed out");
    }, 15000);

    function cleanup() {
      clearTimeout(timer);
      if (url) { try { URL.revokeObjectURL(url); } catch (e) { /* fine */ } }
    }

    img.onload = function () {
      cleanup();
      var w = img.naturalWidth || img.width;
      var h = img.naturalHeight || img.height;
      if (!w || !h) { finish(null, "raw", "no dimensions"); return; }
      try {
        vizEncode(img, w, h, "canvas", finish);
      } catch (e) {
        finish(null, "raw", "draw failed");
      }
    };
    img.onerror = function () {
      cleanup();
      finish(null, "raw", "the browser could not decode it");
    };

    try {
      url = URL.createObjectURL(file);
      img.src = url;
    } catch (e) {
      cleanup();
      finish(null, "raw", "could not make an object URL");
    }
  }

  function vizShrink(file, done) {
    var settled = false;

    function land(out, how) {
      if (settled) return;
      settled = true;
      vizLog("upload path: " + how
             + (out && out.size ? " (" + Math.round(out.size / 1024) + "KB)"
                                : ""));
      done(out || file, how);
    }

    vizBitmap(file, function (blob, how, why) {
      if (blob) { land(blob, how); return; }
      if (why) vizLog("bitmap path unavailable — " + why);
      if (how === "raw") { land(null, "raw"); return; }

      vizCanvas(file, function (blob2, how2, why2) {
        if (blob2) { land(blob2, how2); return; }
        if (why2) vizLog("canvas path unavailable — " + why2);
        land(null, "raw");
      });
    });
  }

  function vizUpload(file) {
    if (vizBusy) return;
    var host = vizBody();
    if (host) {
      host.textContent = "";
      host.appendChild(elm("p", "viz-note", "Uploading…"));
    }
    // Held so the picker cannot fire twice while the canvas is working — the
    // request itself has not started yet, so `vizBusy` is not set for it.
    vizBusy = true;
    vizShrink(file, function (payload, how) {
      vizBusy = false;
      var body = new FormData();
      // A filename is required for the part to arrive as a file rather than a
      // field. Ours, not theirs: what the photograph was called on their phone
      // is not something this server needs to be told.
      body.append("photo", payload, "upload.jpg");

      // Which result these thirteen taps produced, and which four fittings the
      // reader was shown for it.
      //
      // The server cannot work either out. A session has no row and no report
      // — that is deliberate, a table of people who did not buy is a table we
      // decided not to keep — so the winner exists only here, and without it
      // `_pre_purchase_content` finds no style and every pre-purchase render
      // fails `no_prompt` before an image is ever asked for. Which is exactly
      // what was happening.
      //
      // `winnerStyleId` and not a name or a label: it is the same expression
      // `orderPayload` sends as `result_style` at checkout, from the same
      // variable, so the render and the purchase cannot come to disagree about
      // which style this reader got. Both are re-validated server-side against
      // the funnel's own list — the browser makes a claim, the server decides.
      //
      // Only when there is one. On a paid page opened from an emailed link
      // there was no quiz run in this tab, `winnerStyleId` is null, and
      // appending it would send the string "null" for the server to reject.
      if (winnerStyleId) body.append("style", winnerStyleId);
      // The same four, and the same slice, that `yoursStrip` draws under YOUR
      // MATERIALS — `pickElements` returns six and the row shows four, so
      // sending six would render surfaces the reader was never shown.
      var shown = pickElements().slice(0, 4).map(function (item) {
        return item.id;
      });
      if (shown.length) body.append("elements", shown.join(","));
      // Counted when the server has it, not when the picker closed. A photo
      // the server refused is a `viz_failed`, and counting it as both would
      // make the upload-to-generate rate read better than it is.
      vizUploading = true;
      vizUploadPath = how;
      vizFetch("/api/visualizer/upload?" + vizAuth(), body, vizUploadFailed);
    });
  }

  function vizGenerate() {
    if (vizBusy) return;
    track("viz_generate");
    // Straight into the working state rather than waiting for the answer: the
    // request takes a moment and a button that stays idle gets pressed twice.
    // The server would refuse the second one, but the reader would not know
    // that.
    vizState = { status: "generating",
                 remaining: (vizState && vizState.remaining) || 0 };
    vizRender();
    vizFetch("/api/visualizer/generate?" + vizAuth(), new FormData(), vizFailed);
  }

  // A refusal the server explained, or a network failure it could not. Either
  // way the section goes back to a state the reader can act from — with the
  // photo still on the server, so nothing has to be chosen twice.
  // A generation that did not produce an image. `error_text` is this one's
  // copy and only this one's — it is the sentence that says the credit was not
  // spent, which is a fact about renders and nothing at all about uploads.
  function vizFailed(message) {
    vizShowFailure(message
                   || (vizConfig() || {}).error_text
                   || "That didn't work. Try again.");
  }

  // A photograph that did not arrive. Its own copy set, keyed on what the
  // server actually said, because the four ways this fails need four different
  // things from the reader: a smaller file, a different file, a quiz, or
  // another try in a minute.
  function vizUploadFailed(message, code, data) {
    // The server's own sentence wins where it has one worth showing — it knows
    // things the class does not, like which of two ceilings was hit — but a
    // code we can name beats a generic message, and beats silence outright.
    var mapped = uploadCopy(code, data);
    vizShowFailure(UPLOAD_CLASS[code] ? mapped : (message || mapped));
  }

  function vizShowFailure(message) {
    vizUploading = false;
    vizState = {
      status: "failed",
      message: message,
      remaining: (vizState && vizState.remaining) || 1,
      has_source: !!(vizState && vizState.has_source),
      retriable: true
    };
    if (!vizSeen.failed) { vizSeen.failed = true; track("viz_failed"); }
    vizRender();
    vizStopPoll();
  }

  // --- unlocked (post-Stripe) view ----------------------------------------

  function showReportMessage(text) {
    el.analyzing.hidden = false;
    el.analyzingText.textContent = text;
    el.analyzingDots.hidden = true;
    stopStatusRotation();
    if (el.analyzingStatus) el.analyzingStatus.hidden = true;
    // We gave up polling, so stop promising mail we cannot see the state of.
    if (el.analyzingNote) el.analyzingNote.hidden = true;
  }

  // Called on every poll that carries sections. The first one that can open
  // the document swaps the loading state for it; the rest only append.
  function renderUnlocked(content, complete) {
    unlockedContent = content;
    unlockedComplete = complete;

    // The section the report opens with has to be here before any of it goes
    // up. A poll can carry section four on its own — the model calls resolve
    // in whatever order they resolve — and swapping the loading state for a
    // report whose first heading is "Get the Look" is a worse wait than the
    // wait itself. The status card stays until the opening is real.
    if (!unlockedShown && !hasOpening(content)) return;

    // Same rule as the free page, for the same reason: a funnel with its own
    // result page draws the first frame of it. Until the module is here the
    // loading state holds — which on this path is the "preparing your report"
    // screen, already on this funnel's ground — rather than this file's
    // layout going up and being replaced a moment later. Every later poll
    // finds the module loaded and falls straight through.
    if (!unlockedShown && resultModule() && !deliveredModule.ready) {
      if (!deliveredModule.loading) {
        deliveredModule.loading = true;
        loadModule(function (mod) {
          deliveredModule.ready = true;
          deliveredModule.mod = mod;
          renderUnlocked(unlockedContent, unlockedComplete);
        });
      }
      return;
    }

    if (!unlockedShown) {
      unlockedShown = true;
      stopStatusRotation();
      el.analyzing.hidden = true;
      el.resultBody.hidden = false;
      el.cta.hidden = true;
      // A funnel with its own result page hid this container and put its own
      // page in front of it. The paid report is drawn into it by every funnel
      // — that path is never delegated — so it comes back, and the module's
      // page goes. Unreachable today, because both ways of paying navigate
      // and the reader returns on a fresh load: it is here so that the day
      // one of them confirms in place, the report is not written into a
      // hidden div.
      el.report.hidden = false;
      if (el.moduleRoot) el.moduleRoot.hidden = true;
      if (el.ctaNote) el.ctaNote.hidden = true;
      el.resultName.textContent = content.style_name || "";
      revealHead();
    }

    // A funnel that drew its own page before the money draws its own page
    // after it. Without this the reader pays on a dark celestial page and the
    // thing they bought opens as somebody else's document — a light layout
    // whose kicker says "YOUR PERFECT STYLE IS".
    //
    // The section data is untouched by any of this: the module is handed the
    // same payload `renderUnlockedReport` would have drawn, and what changes
    // is the layout around it.
    if (resultModule()) {
      renderModuleDelivered(content, complete, deliveredModule.mod);
      return;
    }

    applyStyleCopy();
    renderUnlockedReport(content);
    if (complete) stopGenerating();
    else startGenerating();
  }

  // Whether the section the document opens with is here.
  //
  // Without the config there is no such thing as "the section it opens with":
  // the payload's own order is the order things resolved in, which is how a
  // report ends up opening on its third heading. So the answer is no until the
  // config lands — the status card is already covering that wait — and
  // `configLost` releases the hold if it never does, because a paid report
  // withheld over a CDN hiccup is far worse than one in the wrong order.
  function hasOpening(content) {
    if (!configLost && !(cfg && cfg.report && cfg.report.sections)) return false;
    var order = reportOrder(content);
    if (!order.length) return false;
    var first = order[0];
    return (content.sections || []).some(function (sec) {
      return sec && sec.id === first;
    });
  }

  // The config and the report race each other, and either can win. Whichever
  // arrives second re-runs the render, so content held back for want of an
  // order goes up the moment the order is known rather than on the next poll.
  function reflowUnlocked() {
    if (unlockedContent) renderUnlocked(unlockedContent, unlockedComplete);
  }

  // Sections arrive one at a time, and a report that stops growing looks
  // finished. This sits under the last one that has landed and says, in as
  // many words, that more is still being written — then takes itself out of
  // the document the moment the report is whole.
  function startGenerating() {
    var card = el.generating;
    if (!card) {
      card = elm("div", "generating");
      card.id = "generating";
      card.setAttribute("aria-live", "polite");
      card.appendChild(elm("span", "generating-shimmer"));
      card.appendChild(elm("p", "generating-text", generatingLines()[0]));
      el.generating = card;
    }
    // Always re-append: sections are added above it, and the card belongs
    // under the last one.
    el.report.appendChild(card);

    if (generatingTimer || prefersReducedMotion()) return;
    var i = 0;
    generatingTimer = setInterval(function () {
      // Read the pool each tick: the report can arrive before the config does,
      // and the copy should improve the moment it lands.
      var lines = generatingLines();
      i = (i + 1) % lines.length;
      var text = card.querySelector(".generating-text");
      if (text) text.textContent = lines[i];
    }, GENERATING_MS);
  }

  function stopGenerating() {
    if (generatingTimer) clearInterval(generatingTimer);
    generatingTimer = null;
    if (el.generating && el.generating.parentNode) {
      el.generating.parentNode.removeChild(el.generating);
    }
    el.generating = null;
  }

  function generatingLines() {
    var lines = cfg && cfg.report && cfg.report.generating_messages;
    return (lines && lines.length) ? lines : GENERATING_FALLBACK;
  }

  // The report can land before the funnel config does, and the blurb only
  // exists in the config — so fill it in whenever either side arrives.
  function applyStyleCopy() {
    if (!unlockedContent) return;
    var style = styleById(unlockedContent.style_id);
    if (!style) return;
    if (!el.resultName.textContent) el.resultName.textContent = style.name || "";
    el.resultBlurb.textContent = style.blurb || "";
  }

  // Second line of the loading state, built here so the shell markup stays a
  // plain container. It starts generic and gains the address once /api/report
  // tells us which inbox the PDF is going to.
  function setEmailNote(masked) {
    var note = el.analyzingNote;
    if (!note) {
      note = document.createElement("p");
      note.className = "analyzing-note";
      note.id = "analyzing-note";
      paintInk(note);
      el.analyzing.insertBefore(note, el.analyzingDots);
      el.analyzingNote = note;
    }
    note.hidden = false;
    note.textContent = masked
      ? "We’re also emailing you a PDF copy to " + masked + "."
      : "We’re also emailing you a PDF copy.";
  }

  // A third line, under the dots. The headline above stays the fixed promise
  // and this carries the step, because the gap between the Stripe redirect and
  // the first section is long enough that a spinner alone reads as stuck.
  function setStatus(text) {
    var node = el.analyzingStatus;
    if (!node) {
      node = elm("p", "analyzing-status");
      node.id = "analyzing-status";
      paintInk(node);
      el.analyzing.appendChild(node);
      el.analyzingStatus = node;
    }
    node.hidden = false;
    node.textContent = text;
  }

  function startStatusRotation() {
    if (statusTimer) return;
    var i = 0;
    setStatus(STATUS_LINES[0]);
    if (prefersReducedMotion()) return;      // no churn for anyone opted out
    statusTimer = setInterval(function () {
      i += 1;
      if (i >= STATUS_LINES.length) {        // hold on the last line
        stopStatusRotation();
        return;
      }
      setStatus(STATUS_LINES[i]);
    }, STATUS_MS);
  }

  function stopStatusRotation() {
    if (statusTimer) clearInterval(statusTimer);
    statusTimer = null;
  }

  function pollReport(cs, tries) {
    function retry() {
      if (tries + 1 >= REPORT_MAX_TRIES) {
        // Once sections are on screen the report is readable and giving up is
        // silent — replacing it with a "come back later" would be a downgrade.
        // The generating card does have to go: we have stopped looking, so it
        // would be promising work nobody is watching for.
        stopGenerating();
        if (!unlockedShown) {
          showReportMessage("Your report is being prepared — check back in a minute.");
        }
        return;
      }
      setTimeout(function () { pollReport(cs, tries + 1); }, REPORT_POLL_MS);
    }

    fetch("/api/report?cs=" + encodeURIComponent(cs), { cache: "no-store" })
      // 202 carries the pending body, and the masked address with it.
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && data.email_masked) setEmailNote(data.email_masked);
        // Only a funnel with its own pixel is ever sent this, and only for a
        // purchase the server has confirmed and that is not a test one.
        if (data && data.status === "ready" && data.purchase) {
          ownPurchase(data.purchase);
        }

        var report = data && data.report;
        var sections = (report && report.sections) || [];
        var done = !!(data && data.complete && sections.length);
        if (sections.length) renderUnlocked(report, done);

        // The row exists and is still filling up, or it exists and is done.
        if (done) return;
        retry();
      })
      .catch(retry);
  }

  function startUnlocked(cs) {
    if (unlockedStarted) return;
    unlockedStarted = true;
    // Held for the visualizer, which needs the same token on every call it
    // makes. Nothing else on the unlocked path keeps it: the report poller is
    // handed it as an argument and recurses with it.
    unlockedCs = cs;
    show("screen-result");
    el.resultBody.hidden = true;
    el.cta.hidden = true;
    if (el.ctaNote) el.ctaNote.hidden = true;
    el.analyzing.hidden = false;
    el.analyzingDots.hidden = false;
    el.analyzingText.textContent = words(
      "report.preparing", "Preparing your personalized report\u2026");
    darkNow();
    setEmailNote(null);
    startStatusRotation();
    pollReport(cs, 0);
  }

  // --- paywall -------------------------------------------------------------

  function formatPrice() {
    // The same effective price the short form writes. Both of them name what
    // the checkout is about to take, or the two-screen paywall would print
    // one figure while the button beside it charged another.
    var cents = priceCents();
    var cur = (cfg.pricing.currency || "usd").toUpperCase();
    var own = priceFormat();
    if (own) return own.replace("{amount}", priceAmount(cents, false));
    return (cents / 100).toFixed(2) + " " + cur;
  }

  var SYMBOLS = { USD: "$", EUR: "€", GBP: "£" };

  // How this funnel writes its own money, when a symbol in front of a
  // point-separated number is the wrong shape for it.
  //
  // `pricing.price_format` is a slot for the amount — "{amount} lei" — and
  // `pricing.decimal_mark` the character between the units and the minor
  // units. Romanian writes 9,99 lei: comma, and the word after the number
  // rather than a symbol before it.
  //
  // Both optional, and both absent on every funnel that sells in dollars, so
  // /kitchen, /zodiac and /zodiac30 render the "$3" and the "3.00 USD" they
  // have always rendered, character for character. The symbol table above is
  // still what a dollar, euro or pound funnel uses; this is only for the
  // currencies whose convention it cannot express.
  function priceAmount(cents, short) {
    var pricing = (cfg && cfg.pricing) || {};
    var text = (short && cents % 100 === 0)
      ? String(cents / 100) : (cents / 100).toFixed(2);
    var mark = pricing.decimal_mark;
    return (typeof mark === "string" && mark) ? text.replace(".", mark) : text;
  }

  function priceFormat() {
    var own = ((cfg && cfg.pricing) || {}).price_format;
    return (typeof own === "string" && own) ? own : null;
  }

  // The same amount, short enough to sit inside a sentence. "3.00 USD" is
  // right on its own line and wrong in "This report costs ___", so copy that
  // names the price interpolates this instead of spelling a number out —
  // config never carries an amount, only the slot one goes in.
  // The sale a funnel is running, or null — the same four rules payments.py
  // applies, because the button has to name the number the server will
  // charge. This side is display only: it decides what the reader is told,
  // never what they are billed, and a client whose clock disagrees with the
  // server's still pays whatever the server computed.
  //
  // The regular-price check is here for the same reason it is there: a block
  // claiming a regular price this funnel does not charge would put a
  // struck-through figure on the card that nobody has ever paid, so it does
  // not run.
  function saleOf() {
    var sale = cfg && cfg.sale;
    if (!sale || typeof sale !== "object" || sale.active !== true) return null;
    var regular = (cfg.pricing || {}).amount_cents;
    var price = sale.price_cents;
    if (typeof price !== "number" || price % 1 !== 0 || price <= 0) return null;
    if (typeof regular !== "number" || price >= regular) return null;
    if (sale.regular_price_cents !== regular) return null;
    var ends = Date.parse(sale.ends);
    if (!ends || Date.now() >= ends) return null;
    return sale;
  }

  // What this funnel costs right now. Every `{price}` on every screen comes
  // through here, so the pay button, the sticky bar and the anchor line all
  // say the figure the checkout is about to take.
  function priceCents() {
    var sale = saleOf();
    return sale ? sale.price_cents : cfg.pricing.amount_cents;
  }

  // Unchanged but for the default: called with nothing it writes what the
  // checkout is about to charge, which is every caller there has ever been.
  // The regular price is written by passing it in, so the struck-through
  // figure on a sale card goes through this same body — the symbol table, a
  // funnel's own `price_format`, the RON decimal mark — rather than through a
  // second formatter that would drift from it.
  function formatPriceShort(cents) {
    if (typeof cents !== "number") cents = priceCents();
    var cur = (cfg.pricing.currency || "usd").toUpperCase();
    var own = priceFormat();
    if (own) return own.replace("{amount}", priceAmount(cents, true));
    var amount = cents % 100 === 0 ? String(cents / 100)
                                   : (cents / 100).toFixed(2);
    return SYMBOLS[cur] ? SYMBOLS[cur] + amount : amount + " " + cur;
  }

  function withPrice(text) {
    return String(text || "").replace(/\{price\}/g, formatPriceShort());
  }

  // Whether the withdrawal-right waiver has to be shown to this reader.
  //
  // It is a legal control, so the interesting case is the one where we do not
  // know: an absent country header, a proxy, a reader Cloudflare files as XX.
  // Every one of those SHOWS the box. The only way it comes off the page is a
  // country the config names explicitly, which makes turning it off somewhere
  // a deliberate edit by somebody who has decided that country does not
  // require it — never something that happens because a header went missing.
  //
  // In the UK the Consumer Contracts Regulations 2013 need the waiver before
  // instant delivery. In Canada nothing equivalent applies. The list is config
  // for that reason: it is a legal judgement, not a technical one.
  function consentRequired() {
    var country = (vizState && vizState.country) || readerCountry;
    if (!country) return true;
    var skip = ((cfg && cfg.checkout) || {}).consent_skip_countries;
    if (!Array.isArray(skip)) return true;
    for (var i = 0; i < skip.length; i++) {
      if (String(skip[i]).toUpperCase() === country) return false;
    }
    return true;
  }

  // Shown, or taken off the page and treated as satisfied. Never left on the
  // page disabled, and never hidden while still gating the button — a control
  // somebody cannot see and cannot pass is a page that looks broken.
  function renderConsent() {
    if (!el.withdrawal) return;
    var need = consentRequired();
    el.withdrawal.classList.toggle("is-off", !need);
    if (!need) el.withdrawalCheck.checked = true;
    updatePayButton();
  }

  function updatePayButton() {
    var ok = el.withdrawalCheck.checked && PAYMENTS_ENABLED;
    el.payButton.disabled = !ok;
    el.payButton.textContent = PAYMENTS_ENABLED
      ? withPrice(cfg.checkout.cta_label || cfg.pricing.cta || "Unlock")
      : "Payments coming in Phase 1b";
    // The other button the same box gates, when there is one. A no-op on every
    // funnel without the express flag, and on this one until the element says
    // it has a wallet to offer.
    xpConsent();
  }

  // Everything a payment needs, and the same body for both ways of starting
  // one: `/api/checkout` and `/api/payment-intent` validate through the same
  // function server-side, so there is one shape here rather than two that
  // agree today. No amount in it — the price is read from the funnel on the
  // server, and the client has never been able to say what anything costs.
  function orderPayload() {
    var payload = {
      funnel: slug,
      session_id: sessionId,
      result_style: winnerStyleId,
      // Raw tag counts, so the report can be written around what this person
      // actually kept choosing. The server re-validates every key.
      tag_scores: scores,
      // The images themselves, in the order they were tapped. Tags say what
      // a choice meant; this says what they were looking at when they made
      // it, which is what the palette is built from. Re-validated server
      // side against the funnel's own step images.
      choices: chosen.slice()
    };

    // Which steps ran out of time. The server cannot work this out for
    // itself: a step that timed out records the same shape of answer as a
    // step somebody answered, because the reader may genuinely have tapped
    // the card the timeout would have picked. Sent only when there is
    // something to send, so the payload on every funnel without a clock is
    // the one it has always been.
    if (timedOutSteps.length) payload.timed_out = timedOutSteps.slice();

    // The reaction times, on the one kind of funnel whose score they move.
    // Gated on the config SCORING speed rather than on tracking it: the
    // memory game records times for analytics and its report is written
    // from what was chosen alone, so its order stays exactly what it was.
    // The server re-validates every entry against the step's own clock.
    if (speedScored() && Object.keys(stepTimes).length) {
      payload.reactions = JSON.parse(JSON.stringify(stepTimes));
    }

    // The click identifiers travel with the order because this is the last
    // moment the browser is involved. The purchase itself is reported by the
    // server after Stripe confirms it, long after this tab may be gone, and
    // without these it would arrive unattributed. The server re-validates
    // them and drops anything that is not a plain identifier.
    var ids = metaIds();
    for (var k in ids) payload[k] = ids[k];
    return payload;
  }

  // The payment attempt itself, and the only place that name belongs. Fired
  // before the guard rather than after it: what this counts is somebody
  // pressing the button that takes their money, and a run that then bails on
  // an unchecked box is a tap that happened. The guard is unreachable from
  // the UI anyway — the button is disabled while the box is clear, and a
  // disabled button dispatches no click.
  function startCheckout() {
    // The pixel first, so the tap that fired it carries its id: the twin the
    // server sends for that tap is the one Meta deduplicates against.
    var payPixel = firePayPixel();
    track("pay_tap", null, { method: "redirect" }, payPixel);
    // Meta's name for the same moment. InitiateCheckout already fires when the
    // offer reaches somebody; this is the narrower signal Meta optimises
    // against — the tap that starts paying. The wallet button fires it too,
    // from its own click handler: they are two buttons now, and the one the
    // reader was given is not a thing Meta should be able to tell apart.
    if (!PAYMENTS_ENABLED || !el.withdrawalCheck.checked) return;

    el.payError.hidden = true;
    el.payButton.disabled = true;
    el.payButton.textContent = words("checkout.redirecting", "Redirecting...");

    fetch("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(orderPayload())
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && data.url) {
          location.href = data.url;
          return;
        }
        throw new Error("no url");
      })
      .catch(function () {
        // Everything that can go wrong between the tap and Stripe lands here:
        // a dead network, a 500, a response with no url in it. Until now all
        // of it was silent — the reader saw one sentence and the funnel report
        // saw a tap that simply never became a purchase, which is the same
        // shape as somebody changing their mind. No payload: the event is the
        // fact, and anything more would be describing our own failure into a
        // table that holds one row per visitor action.
        track("checkout_error");
        el.payError.textContent = words(
          "checkout.error_checkout",
          "Could not start checkout. Please try again.");
        el.payError.hidden = false;
        updatePayButton();
      });
  }

  // --- express checkout -----------------------------------------------------

  // A wallet button on the paywall — Apple Pay, Google Pay, Link — instead of
  // a trip to Stripe's hosted page. The sheet opens over this page, the reader
  // authorises with a thumb, and nobody types a card number.
  //
  // Everything below is written around one fact: this can fail in more ways
  // than the redirect can. Stripe.js is a third-party script on a network we
  // do not control, the intent is a round trip, the element decides for itself
  // whether this device has a wallet at all, and any of the three can simply
  // not answer. A dead paywall costs more than a lost wallet, so every one of
  // those endings is the same ending — today's button, calling /api/checkout,
  // exactly as it always has.
  var XP_SRC = "https://js.stripe.com/v3/";

  // The whole budget, from the first byte requested to the element saying it
  // is ready. Not per-step: the reader is looking at a placeholder for the
  // duration, and what they are owed is a button inside three seconds, not a
  // fair share of the wait for each thing that has to happen.
  var XP_DEADLINE_MS = 3000;

  // Stripe's own ceiling for the wallet button is 55px. The block reserves the
  // pay button's full height regardless, and centres whatever it gets inside
  // it, so this number changes what the button looks like and never what the
  // page measures.
  var XP_BUTTON_HEIGHT = 55;

  // What the sheet has to ask the wallet for, handed to `resolve` when the
  // button is tapped.
  //
  // `emailRequired` is the whole of this fix. Apple Pay and Google Pay do NOT
  // share the buyer's email address unless asked — the sheet simply never
  // shows the field — so a purchase went through, the charge was read, the
  // charge carried no email, and the report was generated for somebody who
  // then received nothing. The hosted Checkout page always collected an email;
  // the wallet only collects it on request, and nobody made the request.
  //
  // `billingAddressRequired` is stated rather than left to its default. The
  // default is true today, but only while no shipping option is passed — it
  // flips to false the moment one is — and `purchases.country` is fed from
  // this address. A column that empties itself because an unrelated option was
  // added later is not a thing to leave to a default.
  //
  // Nothing else is asked for. No phone: nothing stores one. No shipping:
  // there is nothing to ship.
  var XP_COLLECT = { emailRequired: true, billingAddressRequired: true };

  // The fields Stripe accepts on `billing_details`, and the only ones that
  // travel. An allowlist rather than a pass-through: whatever a future wallet
  // decides to put in that object, what leaves this page is these keys or
  // nothing.
  var XP_BILLING_KEYS = ["name", "email", "phone"];
  var XP_ADDRESS_KEYS = ["line1", "line2", "city", "state", "postal_code",
                         "country"];

  function expressOn() {
    return ((cfg && cfg.checkout) || {}).express === true;
  }

  // Config, not inference. The flag being absent — an older funnel JSON behind
  // the CDN, or /kitchen, which never gets this — means none of it runs and
  // no script is fetched from Stripe at all.
  function xpStart() {
    if (xpStarted || !expressOn() || !PAYMENTS_ENABLED) return;
    if (!el.payButton || !el.payButton.parentNode) return;
    xpStarted = true;

    xpReserve();

    // One deadline for the whole attempt, armed before anything is asked for.
    xpTimer = setTimeout(function () { xpFallback(); }, XP_DEADLINE_MS);

    // Both in flight at once. The script is the long pole and the intent is a
    // round trip to our own server; running them in sequence would spend the
    // budget twice for no reason.
    var stripeReady = false;
    var maker = null;

    function ready() {
      if (xpState !== "reserved") return;          // the deadline got here first
      if (!stripeReady || !xpIntent) return;
      if (!maker) { xpFallback(); return; }
      xpMount(maker);
    }

    xpLoadStripe(function (factory) {
      stripeReady = true;
      maker = factory;
      ready();
    });

    xpFetchIntent(function (intent) {
      if (!intent) { xpFallback(); return; }
      xpIntent = intent;
      ready();
    });
  }

  // The reserved state. The slot and the pay button are two children of one
  // grid cell, so the block is always as tall as the taller of them and
  // nothing below it can move when the choice is finally made. That is
  // structural rather than two numbers kept in step by hand: whichever way
  // this ends, the button under the reader's thumb is where it already was.
  //
  // Called twice on the focused page and once anywhere else. The offer block
  // builds the slot as soon as it has a shape to build it in, so the space the
  // wallet will occupy is in the layout from the first paint; `xpStart` calls
  // it again when the render is done and there is finally something to sell,
  // and finds it already standing. Reserving is DOM and nothing else — no
  // script fetched, no intent created — which is the whole reason it can
  // happen before the attempt is allowed to.
  function xpReserve() {
    if (xpBlock) return;
    if (!expressOn() || !PAYMENTS_ENABLED) return;
    if (!el.payButton || !el.payButton.parentNode) return;

    var summary = xpSummary();

    xpBlock = elm("div", "xp");
    xpBlock.id = "xp";

    // Two layers, stacked the same way the block itself is. The element
    // mounts into the lower one and paints as soon as it is mounted — before
    // it has said whether it has a wallet to offer — so it stays invisible and
    // untouchable until it does, with the placeholder over it. Otherwise there
    // is a moment, however short, with two buttons on screen and the choice
    // between them not yet made.
    xpSlot = elm("div", "xp__slot");
    xpSlot.id = "xp-slot";
    xpMountNode = elm("div", "xp__mount xp__off");
    xpSlot.appendChild(xpMountNode);
    xpSlot.appendChild(elm("div", "xp__ghost"));

    var parent = el.payButton.parentNode;
    parent.insertBefore(xpBlock, el.payButton);
    if (summary) {
      // Into the price row's slot, not up against the button. It IS the price
      // block on the wallet path, and the order the block is read in — what
      // you get, what it costs, what it is not, the consent, the button — does
      // not change because the button turned out to be a wallet.
      if (el.price && el.price.parentNode) {
        el.price.parentNode.insertBefore(summary, el.price);
      } else {
        parent.insertBefore(summary, xpBlock);
      }
      el.xpSummary = summary;
      // Hidden until the element reports a wallet. `xpSet` owns which of the
      // two price blocks is showing from here on.
      summary.hidden = true;
    }

    // The button first, the slot over it: in one grid cell the later child
    // paints on top, and the wallet button has to be the one a thumb reaches.
    xpBlock.appendChild(el.payButton);
    xpBlock.appendChild(xpSlot);

    xpSet("reserved");
  }

  // Which of the two is live. Never both: the one that is not is invisible and
  // untouchable, and it stays in the grid so the block keeps its height.
  function xpSet(state) {
    xpState = state;
    var wallet = state === "reserved" || state === "wallet";
    xpSlot.classList.toggle("xp__off", !wallet);
    el.payButton.classList.toggle("xp__off", wallet);
    showSummary(state === "wallet");
    // "reserved" is the placeholder, which is not a control — it is the space
    // one will occupy while the question is still open. The answer is the
    // other two, and both of them arrive through here: `xpMount` sets wallet
    // when the element reports one, and `xpFallback` sets redirect on every
    // way the attempt can end without one — no wallet, no intent, Stripe.js
    // refusing to load, or the deadline.
    if (state === "wallet" || state === "redirect") payReady(state);
  }

  // What the reader was actually shown, once a session.
  //
  // `pay_tap` says which button took a payment, which is only ever answered by
  // somebody who pressed one — and the sessions that cost money are the ones
  // that did not. Twelve of them reached this block, spent minutes on it, and
  // left one tap between them; whether they were looking at an Apple Pay sheet
  // or a trip to a hosted page is the first thing worth knowing and nothing
  // recorded it.
  //
  // Deliberately not derived from the device. A phone can be an iPhone and
  // still have no card in the wallet, and an in-app browser can suppress the
  // button on hardware that would otherwise show it. What was shown and what
  // it was shown on are two facts, and this is only the first.
  function payReady(control) {
    // Nothing is showable while the block is held: what stands there is a
    // button asking for a photograph, or a line saying the picture is being
    // prepared, and counting either as a pay control would put a reader who
    // never reached the offer in the denominator of a rate about people who
    // did.
    if (payReadyFired || payHeld) return;
    payReadyFired = true;
    track("pay_ready", null, { control: control });
  }

  // Exactly one price block, whichever way the wallet check goes.
  //
  // The summary card belongs to the wallet path and only to it: a sheet opens
  // over this page showing an amount and nothing about what it is for, so the
  // naming has to happen here. The redirect path does not need it — Stripe's
  // own page names the product before anything is authorised — and running
  // both left "$7 $3 LAUNCH PRICE" printed twice, a hundred pixels apart.
  function showSummary(on) {
    if (el.xpSummary) el.xpSummary.hidden = !on;
    // The price row yields to the summary card and to nothing else. Without a
    // card there is no other price block, so hiding the row on a wallet answer
    // would leave a page selling something at no stated price.
    if (el.price) el.price.hidden = (on && !!el.xpSummary) || priceGated();
  }

  // Whether the price is being withheld until a photograph exists.
  function priceGated() {
    return gateUp && ((cfg && cfg.checkout) || {}).price_after_upload === true;
  }

  // Every ending that is not a wallet. Called from the deadline, from a script
  // that would not load, from an intent that did not come back, from an
  // element that errored, and from an element that reported no wallet on this
  // device — because to the reader they are one thing, which is that the
  // ordinary button is what they get.
  function xpFallback() {
    if (xpState === "redirect") return;
    if (xpTimer) { clearTimeout(xpTimer); xpTimer = null; }
    xpSet("redirect");
    updatePayButton();
  }

  function xpLoadStripe(done) {
    if (window.Stripe) { done(window.Stripe); return; }
    var tag = document.createElement("script");
    tag.src = XP_SRC;
    tag.async = true;
    tag.onload = function () { done(window.Stripe || null); };
    tag.onerror = function () { done(null); };
    try {
      document.head.appendChild(tag);
    } catch (e) {
      done(null);
    }
  }

  // The publishable key comes back with the intent it belongs to. It is the
  // only place it comes from: a key in the funnel JSON would be a second
  // source of truth for which Stripe account this funnel sells on, and the two
  // would eventually disagree about a live funnel.
  function xpFetchIntent(done) {
    fetch("/api/payment-intent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(orderPayload())
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        done(data && data.client_secret && data.publishable_key ? data : null);
      })
      .catch(function () { done(null); });
  }

  function xpMount(maker) {
    var stripe;
    try {
      stripe = maker(xpIntent.publishable_key);
      xpElements = stripe.elements({ clientSecret: xpIntent.client_secret });
      var element = xpElements.create("expressCheckout", {
        buttonHeight: XP_BUTTON_HEIGHT
      });

      // The only place the choice is made, and it is made on what the element
      // reports rather than on anything guessed about the device beforehand.
      element.on("ready", function (ev) {
        var have = ev && ev.availablePaymentMethods;
        var any = false;
        for (var k in have) { if (have[k]) { any = true; break; } }
        if (!any) { xpFallback(); return; }
        xpShowWallet();
      });
      element.on("loaderror", function () { xpFallback(); });
      element.on("click", function (ev) { xpClick(ev); });
      element.on("cancel", function () { xpCancel(); });
      element.on("confirm", function (ev) { xpConfirm(stripe, ev); });

      element.mount(xpMountNode);
    } catch (e) {
      xpFallback();
    }
  }

  function xpShowWallet() {
    if (xpState !== "reserved") return;
    if (xpTimer) { clearTimeout(xpTimer); xpTimer = null; }
    var ghost = xpSlot.querySelector(".xp__ghost");
    if (ghost) ghost.parentNode.removeChild(ghost);
    xpMountNode.classList.remove("xp__off");
    xpSet("wallet");
    xpConsent();
  }

  // The tap that asks for the sheet. Counted here rather than after the
  // consent check, for the same reason the redirect button counts before its
  // own guard: what this measures is somebody pressing the thing that takes
  // their money.
  function xpClick(ev) {
    track("pay_tap", null, { method: "wallet" }, firePayPixel());

    // The withdrawal consent has to be given before the sheet opens, not
    // inside it — there is nothing in a wallet sheet that could carry it, and
    // it is the same box gating the same purchase on the same page. Not
    // resolving is how the element is told not to open.
    if (!el.withdrawalCheck.checked) {
      xpNudgeConsent();
      return;
    }
    el.payError.hidden = true;
    ev.resolve(XP_COLLECT);
  }

  // Somebody looked at the sheet and closed it. That is not a failure and it
  // is not a state to recover from: the button stays live, the box stays
  // ticked, the page has not moved, and nothing red appears. There is
  // deliberately no flag being cleared here — a "busy" state that only the
  // sheet can clear is a dead button waiting to happen, and the sheet is
  // modal, so there is no second tap to defend against anyway.
  function xpCancel() { }

  // What the wallet handed over, in the shape Stripe's `billing_details`
  // takes, or null when it gave nothing usable.
  //
  // Rebuilt key by key rather than forwarded, the same way every payload this
  // codebase sends is rebuilt: the object comes from a sheet we do not
  // control, and an empty string is worse than an absent field because it
  // would be stored as one.
  function xpBillingDetails(details) {
    if (!details) return null;
    var out = {};
    var any = false;

    XP_BILLING_KEYS.forEach(function (key) {
      var value = details[key];
      if (typeof value === "string" && value) { out[key] = value; any = true; }
    });

    var from = details.address;
    if (from) {
      var address = {};
      var found = false;
      XP_ADDRESS_KEYS.forEach(function (key) {
        var value = from[key];
        if (typeof value === "string" && value) {
          address[key] = value;
          found = true;
        }
      });
      if (found) { out.address = address; any = true; }
    }
    return any ? out : null;
  }

  function xpConfirm(stripe, ev) {
    var back = location.origin + "/" + slug + "?cs="
      + encodeURIComponent(xpIntentId());

    var params = { return_url: back };

    // The email's whole journey, and the reason it is spelled out here: the
    // wallet gives it to the element, the element gives it to us on this
    // event, and this hands it to Stripe as part of confirming the payment.
    // It becomes the PaymentMethod's billing details, which become the
    // charge's, which is where the webhook reads it — from Stripe, on the
    // server, exactly as it reads the hosted page's. It never travels to our
    // own API as a field of ours, because a client that can name the buyer's
    // email is a client that can name somebody else's.
    //
    // Stripe's own wallet values win over anything passed here, so this cannot
    // overwrite what Apple Pay actually said. It is the belt to that braces:
    // asking for the email is what makes it exist, and this is what makes sure
    // it is attached to the payment rather than only seen in this callback.
    var billing = xpBillingDetails(ev && ev.billingDetails);
    if (billing) params.payment_method_data = { billing_details: billing };

    stripe.confirmPayment({
      elements: xpElements,
      confirmParams: params,
      redirect: "if_required"
    })
      .then(function (res) {
        if (res && res.error) { xpFailed(); return; }
        // Not a claim that the money arrived — the webhook is the only thing
        // that decides that. This hands the token to the page the same way the
        // hosted redirect does, and the report appears when, and only when,
        // the poll finds one written for it.
        location.href = "/" + slug + "?cs=" + encodeURIComponent(xpIntentId());
      })
      .catch(function () { xpFailed(); });
  }

  // `pi_x_secret_y` — the intent's own id is the part before the separator,
  // and it is what the server stores and looks a purchase up by. The secret
  // half never leaves this function.
  function xpIntentId() {
    return String(xpIntent.client_secret).split("_secret_")[0];
  }

  // A payment that really did fail. One short line, and the ordinary button
  // put back within reach — whatever went wrong with the wallet, the redirect
  // is a way through that does not depend on any of it.
  function xpFailed() {
    el.payError.textContent = words(
      "checkout.error_payment",
      "That payment didn't go through. Please try again.");
    el.payError.hidden = false;
    xpFallback();
  }

  function xpNudgeConsent() {
    el.payError.textContent = words(
      "checkout.error_consent", "Please tick the box above to continue.");
    el.payError.hidden = false;
    if (el.withdrawal) {
      el.withdrawal.classList.remove("is-nudged");
      void el.withdrawal.offsetWidth;
      el.withdrawal.classList.add("is-nudged");
    }
  }

  // The wallet button greys out with the box, the way the pay button does.
  // Stripe's element has no disabled state, so this is appearance only — what
  // actually stops the sheet is `xpClick` declining to resolve.
  function xpConsent() {
    if (xpState !== "wallet") return;
    xpSlot.classList.toggle("is-locked", !el.withdrawalCheck.checked);
    if (el.withdrawalCheck.checked) el.payError.hidden = true;
  }

  // What a wallet buyer would otherwise never see. The hosted page names the
  // product and the amount before anything is authorised; a sheet that opens
  // in place shows the amount and nothing about what it is for, so the naming
  // has to happen here, above the button, before the thumb.
  //
  // Every word of it is config that already exists, and it is rendered with
  // the same trust row the block below uses rather than a second set of
  // styles saying the same thing.
  function xpSummary() {
    var co = (cfg && cfg.checkout) || {};
    var copy = commerceCopy();
    var name = co.product_name || "";
    if (!name) return null;

    // Not on the focused page. There the price is a row of the page — under
    // three value cards, over the consent box — and it is there whichever way
    // the wallet check goes, so a card that appears when a wallet answers and
    // takes the row's place is a second price block and, worse, a block that
    // arrives late: everything below it moves the moment Stripe replies, which
    // is the moment a thumb is already on its way to the button.
    if (focusResult()) return null;

    var card = elm("div", "xp-summary");
    card.appendChild(elm("p", "xp-summary__name", name));

    // The same was/now/launch presentation the block above it uses. A wallet
    // buyer sees the price here and nowhere else, so it cannot be the one
    // place the offer looks different.
    var price = elm("p", "xp-summary__price");
    renderPrice(price, copy.price_suffix || co.price_suffix || "");
    card.appendChild(price);

    // No trust row here. There is one on the page, directly under the pay
    // control, and this was a second copy of its first line sitting a
    // hundred pixels above it — the same reassurance twice reads as neither.
    return card;
  }

  var SVG_NS = "http://www.w3.org/2000/svg";

  // Icons are drawn rather than written: a glyph would arrive with whatever
  // the platform emoji font decided, at a colour and weight nobody chose.
  // These inherit currentColor and the accent, like everything else here.
  var ICONS = {
    check: "M4 10.5l4 4 8-9",
    lock: "M6 9V6.5a4 4 0 018 0V9M4.5 9h11v8h-11z",
    bolt: "M11 2L4.5 11.5H9.5L9 18l6.5-9.5H10.5z",
    mail: "M2.5 5h15v10h-15zM2.5 5.5l7.5 5.5 7.5-5.5",
    // The two things unlocking sends: a picture and a document.
    image: "M2.5 4h15v12h-15zM2.5 13l4.5-4 3.5 3 3-2.5 4 3.5",
    doc: "M4.5 2h7l4 4v12h-11zM11.5 2v4.5h4M7 10h6M7 13h6",
    // The three offer cards. The star is filled and the other two are drawn in
    // line, which is the whole hierarchy in one property: a solid shape reads
    // before an outline does, and the first card is the one being bought.
    star: "M10 1.6l2.4 5.3 5.8.6-4.3 3.9 1.2 5.7L10 14.2l-5.1 2.9 1.2-5.7L1.8"
          + " 7.5l5.8-.6z",
    shield: "M10 2.2l6 2.2v5c0 3.9-2.5 6.8-6 8.4-3.5-1.6-6-4.5-6-8.4v-5z"
            + "M7.1 9.9l2.2 2.2 3.7-3.9"
  };

  function icon(name, cls) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", cls);
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", ICONS[name]);
    svg.appendChild(path);
    return svg;
  }

  // The three colours the result screen already showed them, repeated here at
  // dot size. The strip is a promise about the report, so it is drawn from the
  // same config the palette section is delivered from rather than from
  // decoration picked to look good — and a style with no palette shows
  // nothing instead of a row of empty circles.
  function renderProof(style) {
    var colors = (((style || {}).reveals || {}).palette || {}).colors || [];
    var line = cfg.checkout.proof_line || "";
    el.payDots.innerHTML = "";
    if (!colors.length || !line) {
      el.payProof.hidden = true;
      return;
    }
    colors.slice(0, 3).forEach(function (c) {
      var dot = elm("span", "pay-dot");
      dot.style.backgroundColor = swatchColor(c);
      el.payDots.appendChild(dot);
    });
    el.payProofLine.textContent = line;
    el.payProof.hidden = false;
  }

  // Once the photo is on the server, the row that promises a visualization
  // stops describing something they will hand over and starts describing
  // something already waiting. Config copy, and only on the funnel that has
  // both the key and a photo — everywhere else the manifest is what it was.
  function manifestRows() {
    var rows = (cfg.checkout.manifest || []).slice();
    var block = vizConfig();
    var have = vizState && vizState.has_source && !vizState.paid;
    if (rows.length && have && block && block.manifest_uploaded) {
      rows[0] = block.manifest_uploaded;
    }
    return rows;
  }

  // The manifest is built once when the offer is rendered, and the photo can
  // arrive after that. Re-running it is cheap and keeps the two in step
  // without the upload path needing to know how a manifest row is built.
  //
  // Guarded on `manifestHead` rather than on `manifest`: the head is created
  // by the same setup pass that first renders the rows, so its absence means
  // the offer has not been built yet — and re-rendering into a half-built one
  // empties the list and throws on the way out, leaving no manifest at all.
  // The first real render picks the photo up anyway.
  function renderManifestRows() {
    if (el.manifest && el.manifestHead && cfg && cfg.checkout) {
      renderManifest();
    }
  }

  function renderManifest() {
    var rows = manifestRows();
    // `{n}` rather than a written-out six, for the same reason the price is a
    // slot: a number in copy that describes a list should come from the list.
    el.manifestHead.textContent =
      (cfg.checkout.manifest_head || "").replace("{n}", String(rows.length));
    el.manifestHead.hidden = !cfg.checkout.manifest_head;

    // One row is the reason most people are on this screen, and six identical
    // ticks say the opposite — that everything in the list weighs the same.
    // The config names the row by a fragment of its own copy rather than by
    // an index, so re-ordering the manifest cannot silently promote the wrong
    // line. First match only: a treatment applied twice is not a treatment.
    var needle = (cfg.checkout.manifest_hero || "").toLowerCase();
    var promoted = false;

    el.manifest.innerHTML = "";
    rows.forEach(function (row) {
      var li = elm("li", "manifest-row");
      if (needle && !promoted && String(row).toLowerCase().indexOf(needle) !== -1) {
        promoted = true;
        li.classList.add("is-hero");
      }
      li.appendChild(icon("check", "manifest-check"));
      li.appendChild(elm("span", "manifest-text", row));
      el.manifest.appendChild(li);
    });
  }

  var TRUST_ICONS = ["lock", "bolt", "mail"];

  function renderTrust(rows) {
    el.trust.innerHTML = "";
    (rows || cfg.checkout.trust || []).forEach(function (row, i) {
      var li = elm("li", "trust-row");
      li.appendChild(icon(TRUST_ICONS[i] || "check", "trust-icon"));
      li.appendChild(elm("span", null, row));
      el.trust.appendChild(li);
    });
  }

  // The three nodes 3e adds. funnel.html declares the containers this screen
  // has always had, and these go inside them — built once, on first render, so
  // a reader who goes back to the result and returns does not collect a second
  // set. Same construction as the manifest rows and the trust row above.
  function ensurePayNodes() {
    if (el.anchorHead) return;

    el.anchorHead = elm("span", "anchor-head");
    el.anchorLine = elm("span", "anchor-line");
    el.payAnchor.appendChild(el.anchorHead);
    el.payAnchor.appendChild(el.anchorLine);

    el.manifestHead = elm("p", "manifest-head");
    el.manifest.parentNode.insertBefore(el.manifestHead, el.manifest);

    el.reframe = elm("p", "pay-reframe");
    el.price.parentNode.insertBefore(el.reframe, el.price);
  }

  // A one-time scale-in when the anchor first comes into view, and two slow
  // shadow pulses under the button. Both are once per session and both are
  // off entirely under prefers-reduced-motion — the point is to catch an eye
  // that is already on the screen, not to keep moving.
  function playPayMotion() {
    if (prefersReducedMotion() || payMotionDone) return;
    payMotionDone = true;

    el.payButton.classList.add("is-breathing");

    if (!window.IntersectionObserver) {
      el.payAnchor.classList.add("is-flashed");
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        el.payAnchor.classList.add("is-flashed");
        io.disconnect();
      });
    }, { threshold: 0.5 });
    io.observe(el.payAnchor);
  }

  function renderPaywall() {
    var style = styleById(winnerStyleId);
    var name = (style && style.name) || "";
    ensurePayNodes();

    el.payKicker.textContent = cfg.checkout.kicker || "";
    // The winner is always computed before this screen can be reached, so the
    // name is always there — but "Your  Report" with a hole in it is the kind
    // of thing that only ever shows up in a screenshot from a real customer.
    el.paywallHeadline.textContent =
      (cfg.checkout.title || "Your {style} Report")
        .replace("{style}", name).replace(/\s{2,}/g, " ").trim();

    renderProof(style);
    renderManifest();

    el.anchorHead.textContent = withPrice(cfg.checkout.anchor_head || "");
    el.anchorHead.hidden = !cfg.checkout.anchor_head;
    el.anchorLine.textContent = withPrice(cfg.checkout.anchor || "");
    el.anchorLine.hidden = !cfg.checkout.anchor;
    el.payAnchor.hidden = !(cfg.checkout.anchor_head || cfg.checkout.anchor);

    el.reframe.textContent = withPrice(cfg.checkout.reframe || "");
    el.reframe.hidden = !cfg.checkout.reframe;

    renderPrice(el.price, cfg.checkout.price_suffix);
    renderExpectation();
    renderTrust();
    renderGate();

    el.withdrawalText.textContent = cfg.checkout.eu_withdrawal_text || "";
    // The short line is the whole of what the box says now; the full clause it
    // stands for is Terms section 6, which the footer links to from this
    // screen. The box itself is unchanged — tappable, uncheckable, and still
    // the only thing that enables the button.
    el.withdrawalCheck.checked = cfg.checkout.consent_prechecked === true;
    el.payError.hidden = true;
    updatePayButton();
    xpStart();
    // Same reasoning as the single-page block: if no express attempt started,
    // the button on this screen is the control and nothing else will say so.
    if (!xpStarted) payReady("redirect");
    playPayMotion();
  }


  // --- single-page checkout -------------------------------------------------

  // The paywall as a block on the result page rather than a screen after it.
  // Config decides, but only when the config also carries the copy the block
  // is made of: engine.js and the funnel JSON sit behind a CDN and can be
  // cached a version apart, and an engine that switched to single-page against
  // a config with no `commerce` in it would render a half-empty page with a
  // pay button on the end. Falling back to the two-screen flow that older
  // config can fill completely is the only safe way to be wrong here.
  function wantsSinglePage() {
    var co = (cfg && cfg.checkout) || {};
    return co.single_page !== false && !!co.commerce;
  }

  function commerceCopy() {
    return ((cfg && cfg.checkout) || {}).commerce || {};
  }

  // One optional string off the config, or the English this file has always
  // written. Same shape as `commerceCopy` above and used the same way: a
  // funnel that declares nothing renders byte for byte what it rendered
  // before there was a second language, which is what /kitchen, /zodiac and
  // /zodiac30 all do.
  //
  // `path` is dotted from the config root — "checkout.redirecting" — because
  // these live where the block they belong to lives rather than in a strings
  // file off to one side.
  function words(path, fallback) {
    var node = cfg;
    var parts = String(path).split(".");
    for (var i = 0; i < parts.length && node; i++) {
      node = node[parts[i]];
    }
    return (typeof node === "string" && node) ? node : fallback;
  }

  // `{token}` substitution for those strings. Deliberately not `fillHook`:
  // that one fills the reader's own tapped nouns and is bound to a run, and
  // these are furniture that has to render before any run exists.
  function fillWords(text, values) {
    return String(text).replace(/\{(\w+)\}/g, function (whole, key) {
      return Object.prototype.hasOwnProperty.call(values || {}, key)
        ? String(values[key]) : whole;
    });
  }

  // The free result page as one argument instead of eleven.
  //
  // On a funnel that sells a picture of the reader's own kitchen, the page they
  // land on had accumulated every section the report funnel needs and then the
  // offer underneath it: a palette section, a whole free mistake, a strip of
  // style elements, a card asking them to scroll, a teaser about the other four
  // mistakes, two more blurred teasers, a list of what else is inside, a sample
  // link, two lead lines. Each of those earns its place on /kitchen, where the
  // report IS the product. Here the product is above all of it and every one of
  // them is another reason to stop before reaching it.
  //
  // So this funnel renders a fixed page: what they chose, the two panels, and
  // what unlocking costs. It is a layout switch and not a feature flag — the
  // config either names this layout or it does not, and a funnel JSON cached
  // from before the key existed renders exactly what it rendered yesterday.
  // /kitchen never names it.
  function focusResult() {
    return ((cfg && cfg.report) || {}).free_layout === "visualizer";
  }

  // The hairlines the focused page is divided by. It has no section stack to
  // inherit rules from any more, so the two rules it does want are drawn.
  function ruleNode() {
    return elm("div", "result-rule");
  }

  // Two lines where a seven-row list used to be. The first names the thing
  // being bought — their own kitchen, redrawn — and the second names the
  // report as what makes that image usable rather than as a second product.
  // A funnel with neither key renders neither node, so the older config
  // behind the CDN, and /kitchen, are unchanged.
  function renderLeads(copy) {
    ensureLeadNodes();
    if (!el.leadMain) return;
    fillAccent(el.leadMain, withPrice(copy.lead || ""), copy.lead_accent || "");
    el.leadMain.hidden = !copy.lead;
    el.leadReport.textContent = withPrice(copy.lead_report || "");
    el.leadReport.hidden = !copy.lead_report;
  }

  // What each card carries beside its title. Positional, not configured: there
  // are three cards and the comment above says why there is no fourth, the
  // order is the order of what is being sold, and a per-row icon key would be
  // one more name a copywriter has to keep in step with that order.
  //
  // The hero's is overridden to the star wherever it sits, so a config that
  // moves the hero moves its mark with it rather than leaving the star behind
  // on a card that is no longer the one being bought.
  var VALUE_ICONS = ["star", "doc", "shield"];

  // Three things, in the order they matter, and the first one carries the
  // weight because it is the one being bought. No fourth item, and nothing
  // about other customers: there are none yet, and a number nobody can stand
  // behind is the one line on a paywall that costs more than it earns.
  function renderValue(copy) {
    var rows = copy.value || [];
    if (!el.valueList) {
      if (!rows.length || !el.price || !el.price.parentNode) return;
      el.valueHead = elm("h3", "offer-value__head", copy.value_head || "");
      el.valueHead.hidden = !copy.value_head;
      el.valueList = elm("ul", "offer-value");
      // Heading then cards then price, with nothing allowed between them:
      // both are inserted immediately before the row that holds the price, in
      // that order. On the focused page that row is the hold container and not
      // the price itself — inserted before the price, the heading and the
      // cards would be inside the block that goes invisible while the render
      // runs, and the reader would be left waiting at a blank page instead of
      // reading what they are waiting for.
      var anchor = valueAnchor();
      anchor.parentNode.insertBefore(el.valueHead, anchor);
      anchor.parentNode.insertBefore(el.valueList, anchor);
    }
    el.valueList.textContent = "";
    el.valueList.hidden = !rows.length;

    rows.forEach(function (row, i) {
      if (!row || !row.text) return;
      var li = elm("li", "offer-value__row" + (row.hero ? " is-hero" : ""));

      // The badge is a circle with a mark in it, and it is the same shape on
      // every card: what separates the hero is the tint behind it, the fill of
      // the mark and the border around the card, not a different geometry.
      var badge = elm("span", "offer-value__badge");
      var name = row.hero ? "star" : (VALUE_ICONS[i] || "doc");
      var mark = icon(name, "offer-value__icon"
                            + (name === "star" ? " is-filled" : ""));
      badge.appendChild(mark);
      li.appendChild(badge);

      var body = elm("div", "offer-value__body");
      if (row.title) {
        body.appendChild(elm("p", "offer-value__title", row.title));
      }
      var text = elm("p", "offer-value__text");
      // The accent lands on the figure alone. Bolding the whole sentence
      // emphasises nothing; bolding "$4,000+" is the point of the sentence.
      fillAccent(text, withPrice(row.text), row.accent || "");
      body.appendChild(text);
      li.appendChild(body);
      el.valueList.appendChild(li);
    });
  }

  function valueAnchor() {
    return el.hold && el.hold.parentNode ? el.hold : el.price;
  }

  // Whether this reader has actually handed over a kitchen. The whole bottom
  // block turns on it.
  function vizHasPhoto() {
    return !!(vizState && vizState.has_source);
  }

  // No photograph, no payment — on either path.
  //
  // The redirect button was gated on the consent box and nothing else, and the
  // wallet was gated on even less: `xpStart` ran the moment the offer
  // rendered, so the Express Element mounted, a wallet button appeared, and
  // `xpClick` only ever asked about the checkbox. Somebody with Apple Pay
  // could therefore buy a transformation of a photograph they had not sent —
  // and the intent was created before the photo existed too. That is what this
  // gate closes, and it closes it in one place so neither path can be the one
  // that was forgotten.
  //
  // That one place is now three states rather than two, and the reason the
  // second one is here rather than somewhere of its own is the same reason the
  // first one is: every route to a pay control has to pass through a single
  // function, or one of them is eventually the route somebody forgets.
  //
  // Three states below the panels, and which one is live is read from the
  // server's own status body rather than from anything the page remembers.
  //
  //   no photo                  gate     "Add your photo first"
  //   photo, render running     wait     one muted line, no price, no control
  //   render finished or failed open     price, pay control, trust row
  //
  // `has_source` is what the upload wrote and separates the first from the
  // other two; `teaser` — "working", then "ready" or absent — separates the
  // second from the third. Both come off `/api/visualizer/status`, which is
  // also what the poll refreshes, so the block changes state on the same
  // answer that changes the panel above it.
  //
  // A funnel that does not render before the money never reports a teaser at
  // all, and neither does an engine.js talking to a server that predates it:
  // `vizTeaserWorking()` is false, and the block is open the moment there is a
  // photograph, exactly as it was.
  function offerState() {
    if (!vizOn() || !vizPre()) return "open";
    if (!vizHasPhoto()) return "gate";
    // The note is the state. Withholding the price and the button while saying
    // nothing about why is worse than not withholding them, so a funnel with
    // no waiting copy configured — an older JSON off the CDN — keeps the two
    // states it already had.
    if (vizTeaserWorking() && waitNote()) return "wait";
    return "open";
  }

  function waitNote() {
    return ((cfg && cfg.checkout) || {}).wait_note || "";
  }

  function renderGate() {
    // Keyed on the price row rather than on the commerce block, so the gate
    // covers the two-screen paywall too if that flag is ever turned back on.
    if (!el.price) return;
    showOffer(offerState());
  }

  function showOffer(state) {
    ensureGateNodes();
    if (!el.gate) return;

    var on = state === "gate";
    var wait = state === "wait";

    // The wallet's geometry, up front. Without this the block would be one
    // bare button tall while the render ran and one grid cell tall after it,
    // and the no-shift promise below would be a promise about a page that had
    // not finished being built yet.
    if (el.hold) xpReserve();

    gateUp = on;
    // What no pay control is on screen means, whatever the reason for it.
    // Two events read this rather than the gate flag: neither `pay_ready` nor
    // `paywall_view` is true of a block showing a line about a picture being
    // prepared.
    payHeld = on || wait;

    el.gate.hidden = !on;
    // Held, not hidden. Every row below stays in the layout at its own height
    // and goes invisible, which is what makes the block the same number of
    // pixels tall in both states — so the legal line under it, and the whole
    // of the page below that, cannot move when the render lands.
    if (el.hold) el.hold.classList.toggle("is-held", wait);
    if (el.wait) el.wait.textContent = waitNote();

    if (el.withdrawal) el.withdrawal.hidden = on;
    if (el.trust) el.trust.hidden = on;
    if (el.expectation) el.expectation.hidden = on || !expectationText();

    // Two ways to treat the price before there is a photograph, and which one
    // is live is a config value because it is going to be tested against the
    // upload rate rather than argued about. Shown-and-dimmed is the default
    // and today's behaviour; hidden is the other arm.
    //
    // Either way the price is on screen in full before any pay control is,
    // because `showOffer("open")` runs this before it starts the wallet. A
    // price that first appears after the money has been asked for is the one
    // ordering this must never produce.
    //
    // The waiting state is deliberately not in here. Its price is withheld by
    // the hold going invisible, which keeps the row's height; hiding it would
    // take the height with it and move the button when it came back.
    var hide = priceGated();
    if (el.price) {
      // `xpSet` owns this too once a wallet answer is in, so ask it rather
      // than assuming: the summary card may be the price block right now.
      el.price.hidden = hide || (el.xpSummary && !el.xpSummary.hidden);
      el.price.classList.toggle("is-dimmed", on && !hide);
    }
    if (el.xpSummary && hide) el.xpSummary.hidden = true;

    // Every other place a price is printed. "No price until a photo" has to
    // mean the page, not one row of it: the visualizer card names the price
    // above the upload box, and the sticky bar carries it down the whole
    // scroll. Both were still saying it while the block below said nothing.
    if (el.vizPrice) el.vizPrice.hidden = hide;
    if (el.sticky) {
      var copy = commerceCopy();
      // The bar goes quiet for the wait as well. It is the same price the
      // block below is withholding, carried down the whole scroll — a bar
      // still shouting the number while the block says the picture is being
      // prepared is the page contradicting itself on the reader's screen.
      el.sticky.textContent = (hide || wait)
        ? (copy.sticky_label_gated || copy.sticky_label || "")
        : withPrice(copy.sticky_label || "");
    }

    // Both, every time, and not one or the other.
    //
    // The gate goes up before the offer block has been assembled — the
    // visualizer section renders first and asks for it — so the button is
    // hidden directly, on its own, while there is no express slot to hide it
    // through. The slot is built later, and a run that then cleared only the
    // slot left the button carrying a `hidden` nobody was going to take off
    // again: a block with a price, a consent box and no way to pay.
    if (xpBlock) xpBlock.hidden = on;
    if (el.payButton) el.payButton.hidden = on && !xpBlock;

    if (on) watchGate();
    else if (gateIO) { gateIO.disconnect(); gateIO = null; }

    // The block just became something that can be paid. If the reader is
    // already looking at it there will be no new intersection to wait for, so
    // the postponed view is fired here; otherwise the observer still has it.
    if (!payHeld && commerceInView) firePaywallView();

    // The element is never mounted while the gate is up, so there is no wallet
    // button to press and no intent created for a purchase that cannot be
    // fulfilled. Taken down, this is what lets it start.
    //
    // The waiting state holds it for the second reason as much as the first.
    // A PaymentIntent is created against an order this session might never be
    // able to fulfil — the render can still fail — and a wallet button under a
    // panel that has no picture in it yet is a charge offered for something
    // nobody has been shown.
    if (!payHeld) xpStart();

    // A gated funnel with no express attempt: the gate has just come down and
    // the redirect button is what is standing behind it. `xpStart` has already
    // run and declined by this line, so `xpStarted` is asking whether an
    // attempt is under way — if none is, what is on screen is the final answer.
    if (!payHeld && !xpStarted) payReady("redirect");
  }

  function ensureGateNodes() {
    if (el.gate) { homeGate(); return; }
    if (!el.commerce) return;
    var co = (cfg && cfg.checkout) || {};
    if (!co.gate_cta) return;

    el.gate = elm("div", "offer-gate");
    var button = elm("button", "offer-gate__cta");
    button.type = "button";
    button.appendChild(elm("span", "offer-gate__arrow", "↑"));
    button.appendChild(elm("span", null, co.gate_cta));
    button.addEventListener("click", function () {
      track("viz_gate_tap");
      scrollToUpload();
    });
    el.gate.appendChild(button);
    if (co.gate_note) {
      el.gate.appendChild(elm("p", "offer-gate__note", co.gate_note));
    }
    homeGate();
  }

  // Directly under the price, where the pay control would be — and re-homed
  // every time, because the price row does not stay put.
  //
  // The visualizer section renders before `moveCommerce` relocates the price
  // into the commerce block, and the first thing it does is ask for the gate.
  // Built once at that moment, the gate was inserted beside a price row that
  // was still on the two-screen paywall, and stayed there: present, correct
  // by every class and hidden flag, and nought pixels tall inside a screen
  // nobody was looking at. A reader with no photo therefore got a dimmed
  // price, no button and no sentence explaining why — the protection worked
  // and the explanation for it did not.
  function homeGate() {
    if (!el.gate || !el.price || !el.price.parentNode) return;
    if (el.gate.parentNode === el.price.parentNode) return;
    el.price.parentNode.insertBefore(el.gate, el.price.nextSibling);
  }

  // The gate reaching the reader, counted once. It is put up before the offer
  // is scrolled to and can be scrolled past repeatedly, so the count is of
  // people who saw it and not of times it crossed the fold — a scroll-counted
  // view would make the upload rate look worse the longer somebody deliberated.
  function watchGate() {
    if (gateSeen || gateIO || !el.gate) return;

    if (!window.IntersectionObserver) {
      // Nothing to observe with. Counting it as it goes up overstates it
      // slightly; not counting it at all loses the denominator entirely, and
      // of the two only one of them can be corrected later.
      gateSeen = true;
      track("viz_gate_view");
      return;
    }

    gateIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting || gateSeen) return;
        gateSeen = true;
        track("viz_gate_view");
        if (gateIO) { gateIO.disconnect(); gateIO = null; }
      });
    }, { threshold: 0.4 });
    gateIO.observe(el.gate);
  }

  function scrollToUpload() {
    var zone = document.querySelector(".viz-drop");
    if (!zone) return;
    if (zone.scrollIntoView) {
      zone.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    zone.classList.remove("is-nudged");
    void zone.offsetWidth;
    zone.classList.add("is-nudged");
  }

  function expectationText() {
    return ((cfg && cfg.checkout) || {}).expectation || "";
  }

  function ensureLeadNodes() {
    if (el.leadMain || !el.manifest || !el.manifest.parentNode) return;
    el.leadMain = elm("p", "offer-lead");
    el.leadReport = elm("p", "offer-lead offer-lead--report");
    el.manifest.parentNode.insertBefore(el.leadMain, el.manifest);
    el.manifest.parentNode.insertBefore(el.leadReport, el.manifest);
  }

  // The price, everywhere it is shown as a price rather than mentioned inside
  // a sentence: what it was, struck; what it is, loud; and what that is called.
  //
  // The struck figure is config copy, never arithmetic. A number this code
  // worked out would be a claim about what something used to cost that nothing
  // here can stand behind, and the one place a made-up "was" price is worth
  // real money is exactly the place it must not be invented.
  function renderPrice(node, suffix) {
    if (!node) return;
    var co = (cfg && cfg.checkout) || {};

    // No struck figure configured, no new presentation: this is the one line
    // every funnel without a launch price still renders, and it renders it
    // exactly as it always did, down to the separator. A funnel that did not
    // ask for this change does not get it.
    if (!co.price_was_display) {
      node.classList.remove("has-was");
      node.textContent = formatPrice() + (suffix ? " · " + suffix : "");
      return;
    }

    node.textContent = "";
    node.classList.add("has-was");
    node.appendChild(elm("span", "price-was", co.price_was_display));
    // The short form: "$3" beside a struck "$7" is the comparison. "3.00 USD"
    // beside it is an invoice.
    node.appendChild(elm("span", "price-now", formatPriceShort()));
    if (co.price_launch_label) {
      node.appendChild(elm("span", "price-launch", co.price_launch_label));
    }
    if (suffix) node.appendChild(elm("span", "price-note", suffix));

    // Beside the number rather than in the list above it: this is a term of
    // the sale, not one of the things being sold.
    if (co.price_terms) {
      node.appendChild(elm("span", "price-terms", co.price_terms));
    }
  }

  // The quiet line by the button. It is what stops somebody expecting a
  // drawing they could hand a builder, which is the refund this prevents, so
  // it is always rendered when the config carries it and never made loud.
  function renderExpectation() {
    var text = ((cfg && cfg.checkout) || {}).expectation || "";
    if (!el.expectation) {
      // Above the value list on the focused page, over the consent box
      // everywhere else.
      //
      // It has now been under the price and under the button, and both were
      // wrong for the same reason: a sentence naming what the thing is NOT,
      // read in the second before a tap, is a doubt planted at the moment of
      // decision. Above the list it is a frame for what follows — here is what
      // this is, and here is what you get — which is the job it was written
      // for. `renderValue` inserts the heading and the cards before the price,
      // so anchoring on the heading keeps this first of all of them.
      var anchor = focusResult() ? (el.valueHead || el.price) : el.withdrawal;
      if (!text || !anchor || !anchor.parentNode) return;
      el.expectation = elm("p", "offer-expectation");
      anchor.parentNode.insertBefore(el.expectation, anchor);
    }
    el.expectation.textContent = text;
    el.expectation.hidden = !text;
  }

  // Relocation, not duplication. Every row in the block below is the node the
  // two-screen paywall uses, moved: the pay button keeps the listener wire()
  // gave it, `startCheckout` keeps the element it already knew about, and
  // `updatePayButton` keeps working on both paths. Two buttons that can both
  // charge somebody is exactly the kind of thing that ends up with one of them
  // never being updated again.
  // Headline, then what you get, then what it costs, then the button. The
  // manifest used to come first and the headline second, which put the list
  // in front of the reason to read it; and the price used to sit two rows
  // above the button with the consent between them, so the number and the tap
  // were never in the eye at once. Everything below the anchor is now one
  // descent: six rows, a price, a checkbox, the button.
  function moveCommerce() {
    if (commerceMoved) return;
    commerceMoved = true;
    // Before the move: it inserts relative to nodes that are about to travel.
    ensurePayNodes();

    // The focused page takes fewer rows, and the ones it leaves out are the
    // ones that describe the offer instead of making it: the anchor line, the
    // six-row manifest and the sample-page link, all of which are answered
    // above by three value cards and by the reader's own kitchen. The rule is
    // the join to what is above.
    //
    // The expectation line is not in either list. It is placed by
    // `renderExpectation`, which puts it under the pay control here and over
    // the consent box on /kitchen.
    var rows = focusResult()
      ? [ruleNode(),
         holdNode([el.price, el.withdrawal, el.payButton, el.payError,
                   el.trust]),
         el.legal]
      : [el.payAnchor, el.manifest, buildSampleLink(), el.price, el.withdrawal,
         el.payButton, el.payError, el.trust, el.legal];
    rows.forEach(function (node) {
      if (node) el.commerce.appendChild(node);
    });

    // Left behind, with the screen nobody now travels to: its kicker and title
    // were introducing that screen, the colour proof repeats the palette the
    // reader has already scrolled past, the manifest head and the reframe line
    // are not in the merged layout, and the back link has nothing to go back
    // to. Hidden rather than deleted so the flag can put them back.
    [el.payKicker, el.paywallHeadline, el.payProof, el.paywallBack,
     el.manifestHead, el.reframe].forEach(function (node) {
      if (node) node.hidden = true;
    });

    // Same treatment for the three the focused layout drops. They stay on the
    // paywall screen nobody travels to, which is already display:none — hidden
    // as well so that flipping `single_page` off cannot surface an anchor line
    // this funnel has no copy for.
    if (focusResult()) {
      [el.payAnchor, el.manifest].forEach(function (node) {
        if (node) node.hidden = true;
      });
      // One page, not a page and then a card with the offer in it. The report
      // above has already dropped its own card for the same reason: the two
      // hairlines are what divide this page, and a box edge beside a hairline
      // is the same division drawn twice in two different languages.
      el.commerce.classList.add("commerce--focus");
    }
  }

  // Everything that is withheld while the render runs, in one box, plus the
  // line that stands in for it.
  //
  // The box is what makes the promise keepable. Its height comes entirely from
  // the rows inside it — the price, the consent, the pay control, the trust
  // row — and those rows are in the document from the first paint whichever
  // state the block is in. The waiting line is taken out of flow and laid over
  // them, so it contributes nothing. There is therefore no arithmetic keeping
  // the two states the same height: they are the same height because they are
  // the same boxes.
  //
  // The legal line is deliberately outside. It is the fine print of the page
  // rather than a term of this sale, and it is the thing directly underneath —
  // the first thing that would visibly jump if any of this were wrong.
  function holdNode(rows) {
    el.hold = elm("div", "offer-hold");
    el.wait = elm("p", "offer-wait", waitNote());
    el.hold.appendChild(el.wait);
    rows.forEach(function (node) {
      if (node) el.hold.appendChild(node);
    });
    return el.hold;
  }

  function renderCommerce() {
    var copy = commerceCopy();
    var focus = focusResult();
    moveCommerce();

    // Three renders the focused layout has no nodes on the page for. Calling
    // them anyway would build a lead paragraph and a manifest head into a
    // container sitting on a screen nobody reaches, which is not harmful and is
    // not honest either — the page does not have these, so nothing renders them.
    if (!focus) {
      renderManifest();
      renderLeads(copy);
    }
    renderValue(copy);

    if (!focus) {
      fillAccent(el.anchorHead, withPrice(copy.anchor_head || ""),
                 copy.anchor_head_accent || "");
      el.anchorHead.hidden = !copy.anchor_head;
      el.anchorLine.textContent = withPrice(copy.anchor || "");
      el.anchorLine.hidden = !copy.anchor;
      el.payAnchor.hidden = !(copy.anchor_head || copy.anchor);
    }

    renderPrice(el.price, copy.price_suffix);
    renderExpectation();

    el.withdrawalText.textContent = withPrice(copy.consent || "");
    el.withdrawalCheck.checked = cfg.checkout.consent_prechecked === true;
    renderConsent();

    renderTrust(copy.trust);
    el.payError.hidden = true;
    updatePayButton();

    el.commerce.hidden = false;
    // The bar's default label, before the gate has had a look at it. A funnel
    // with no gate keeps exactly this; a gated one has it replaced a line
    // below, which is why this is written first and not last.
    if (el.sticky) el.sticky.textContent = stickyLabel();
    // After the block is on screen: the slot is measured against the pay
    // button, and a button inside a hidden container has no height to match.
    // `renderGate` is what calls `xpStart` now — it only starts once there is
    // a photograph to sell a transformation of.
    renderGate();
    // A funnel with no gate never reaches the `xpStart` inside `showOffer` —
    // that call sits below an early return for the missing gate node, which
    // was right while the only funnel offering a wallet was the gated one.
    // /zodiac offers one and has no photograph to gate on, so nothing was
    // holding the wallet back and nothing was starting it either.
    //
    // Inert for the funnels that were here first: `xpStart` returns at its
    // own first line unless `checkout.express` is true, so /kitchen fetches
    // nothing from Stripe and behaves exactly as before, and a gated funnel
    // still starts express from `showOffer` when its gate comes down.
    if (!el.gate) xpStart();
    // And the ungated case, which is most funnels. `showGate` gives up at its
    // first line when there is no gate node to hide — /kitchen has no
    // `gate_cta` and therefore no gate — so the call inside it never runs
    // there, and the redirect button standing on this block from the moment it
    // renders would have gone uncounted. `payReady` still refuses while the
    // gate is up, so a gated funnel reaching here early is not miscounted.
    if (!xpStarted) payReady("redirect");
    playPayMotion();
  }

  // --- the sample page --------------------------------------------------------

  var SAMPLE_SRC = "/static/img/sample_page.png";

  // Under the manifest, because that is where somebody stops believing the
  // list: six lines describing a document is not a document. The link opens
  // one real page of one, with its lower half behind a blur — the same
  // boundary the report itself draws, drawn once more where the decision is.
  function buildSampleLink() {
    var copy = commerceCopy();
    if (!copy.sample_link) return null;
    var link = elm("button", "sample-link", copy.sample_link);
    link.type = "button";
    link.id = "sample-link";
    link.addEventListener("click", function (e) {
      e.stopPropagation();
      openSample();
    });
    return link;
  }

  // --- modals ---------------------------------------------------------------

  // Two things on this page open a sheet over a locked document: the sample
  // page on the offer, and the transformed kitchen after it. They look nothing
  // alike inside and behave identically outside — backdrop closes, Escape
  // closes, the page underneath must not scroll — so the outside is written
  // once here and each of them fills in its own middle.
  //
  // `slot` is the key on `el` the box is kept under, because both are built
  // once and then re-shown rather than rebuilt on every open.
  function boxShell(slot, id, label) {
    var box = elm("div", "lightbox");
    box.id = id;
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", label || "");
    // Anywhere off the content closes it; the content itself does not.
    box.addEventListener("click", function (e) {
      if (e.target === box) closeBox(slot);
    });
    return box;
  }

  function boxClose(slot) {
    var close = elm("button", "sample-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", function () { closeBox(slot); });
    return close;
  }

  // One handler per slot, held so it can be removed again. A listener left on
  // the document after close would keep answering Escape for a dialog that is
  // no longer on screen.
  var boxKeys = {};

  function showBox(slot) {
    var box = el[slot];
    if (!box) return;
    box.hidden = false;
    document.body.classList.add("is-locked");
    if (!boxKeys[slot]) {
      boxKeys[slot] = function (e) {
        if (e.key === "Escape" || e.keyCode === 27) closeBox(slot);
      };
    }
    document.addEventListener("keydown", boxKeys[slot]);
    var close = box.querySelector(".sample-close");
    if (close && close.focus) close.focus();
  }

  function closeBox(slot) {
    var box = el[slot];
    if (!box) return;
    box.hidden = true;
    document.body.classList.remove("is-locked");
    if (boxKeys[slot]) document.removeEventListener("keydown", boxKeys[slot]);
  }

  function openSample() {
    if (el.sample) { showSample(); return; }
    var copy = commerceCopy();

    var box = boxShell("sample", "sample-box",
                       copy.sample_link || "Sample page");

    var shell = elm("div", "lightbox-shell");
    var figure = elm("div", "sample-figure");
    var img = document.createElement("img");
    img.className = "sample-img";
    img.src = SAMPLE_SRC;
    img.alt = "";
    figure.appendChild(img);
    // The blur is an overlay rather than a filter on the image, so the top of
    // the page stays exactly as sharp as it is in the report.
    figure.appendChild(elm("span", "sample-veil"));
    shell.appendChild(figure);
    if (copy.sample_caption) {
      shell.appendChild(elm("p", "sample-caption", copy.sample_caption));
    }

    var close = boxClose("sample");
    close.id = "sample-close";
    shell.appendChild(close);

    box.appendChild(shell);
    document.body.appendChild(box);
    el.sample = box;
    showSample();
  }

  function showSample() { showBox("sample"); }

  // The card between the elements strip and the first locked section. It is
  // the only thing on the way down that asks for anything, and what it asks
  // for is a scroll rather than a payment.
  function buildMidCta() {
    var copy = commerceCopy();
    if (!copy.mid_button) return null;

    var card = elm("div", "mid-offer");
    card.id = "mid-offer";
    var line = elm("p", "mid-offer-line");
    fillAccent(line, withPrice(copy.mid_line || ""), copy.mid_line_accent || "");
    card.appendChild(line);

    var button = elm("button", "mid-offer-cta", withPrice(copy.mid_button));
    button.type = "button";
    button.addEventListener("click", function (e) {
      e.stopPropagation();          // the report card scrolls on tap too
      track("mid_cta");
      payIntent = "mid_cta";
      stickyArmed = true;
      updateSticky();
      scrollToCommerce();
    });
    card.appendChild(button);
    el.midOffer = card;
    return card;
  }

  // Both single-page insertions, at the seam the elements strip already owns:
  // elements, then the offer card, then the teaser, then everything withheld.
  function addOffer(style) {
    var mid = buildMidCta();
    if (mid) el.report.appendChild(mid);
    var teaser = buildMistakesTeaser(style);
    if (teaser) {
      el.report.appendChild(teaser);
      el.mistakesTeaser = teaser;
    }
  }

  // The bar asks for a scroll, not for money. It briefly took the payment
  // itself — one tap from the bar to Stripe — and that is reverted: the block
  // it scrolls to is where the price, the consent and the button are, and
  // somebody who has not seen those has not been shown what they are agreeing
  // to. A bar that charges is a bar that has to carry all three.
  //
  // The two paths that used to exist here are one path now. There is no
  // consent_prechecked branch left to take: the checkbox is on the block, so
  // whether it starts ticked changes what the reader finds when they arrive
  // rather than what this function does. `pay_tap` belongs to the button they
  // find there and to nothing else.
  //
  // `payIntent` is still set, and is still the whole point of tapping it: the
  // block coming into view fires `paywall_view`, and this is what makes that
  // event say the bar sent them rather than a scroll.
  function stickyTap() {
    track("sticky_cta");
    payIntent = "sticky";
    scrollToCommerce();
  }

  function scrollToCommerce() {
    var block = offerNode();
    if (!block || block.hidden) return;
    if (block.scrollIntoView) {
      block.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    nudgePay();
  }

  function nudgePay() {
    if (!el.payButton) return;
    el.payButton.classList.remove("is-nudged");
    void el.payButton.offsetWidth;
    el.payButton.classList.add("is-nudged");
  }

  // --- the sticky bar -------------------------------------------------------

  // Shown once somebody is past the free part or has asked to see the offer,
  // and taken away again whenever the real block is on screen — a bar telling
  // you to go to the thing you are already looking at is just something
  // covering it.
  function updateSticky() {
    var bar = el.sticky;
    if (!bar || !singlePage) return;
    var want = (stickyArmed || pastPalette()) && !commerceInView
      && !(leadGate() && !stickyLabel());
    if (want === stickyOn) return;
    stickyOn = want;
    bar.hidden = !want;
    // Next frame, so the slide has a starting position to animate from.
    if (want) {
      requestAnimationFrame(function () { bar.classList.add("is-in"); });
    } else {
      bar.classList.remove("is-in");
    }
  }

  // "Past the free palette" is its bottom edge leaving the top of the screen.
  // The palette is the first section in the report by construction — it is the
  // one the config marks visible, and the ordering gate puts it first.
  function pastPalette() {
    var first = el.report && el.report.querySelector(".section");
    if (!first) return false;
    return first.getBoundingClientRect().bottom < 0;
  }

  function watchScroll() {
    var pending = false;
    function onScroll() {
      if (pending) return;
      pending = true;
      requestAnimationFrame(function () {
        pending = false;
        updateSticky();
      });
    }
    // Passive: this only reads geometry and must never hold up a scroll.
    try {
      window.addEventListener("scroll", onScroll, { passive: true });
    } catch (e) {
      window.addEventListener("scroll", onScroll);
    }
    window.addEventListener("resize", onScroll);
    onScroll();
  }

  // --- reaching the offer ---------------------------------------------------

  // Where the offer actually is on this page.
  //
  // The container this file builds is the right answer on every funnel that
  // uses this file's result page, and the wrong one on a funnel that draws its
  // own: the zodiac module moves the price, the consent box and the pay button
  // into a card of its own and hides the container it took them from. So the
  // observer below was watching a hidden div — which never intersects anything
  // — and neither `paywall_view` nor Meta's InitiateCheckout ever fired. Two
  // days of real traffic: 42 result_view, 2 pay_tap, 0 paywall_view.
  //
  // A module names its own card through `ctx.watchOffer` and nothing else
  // changes: same observer, same one-shot flag, same `src` attribution, same
  // pixel event at the same moment. A funnel that names nothing keeps the
  // container, which is what kitchen does.
  var offerBlock = null;

  function watchOffer(node) {
    if (node) offerBlock = node;
  }

  // --- the email gate -----------------------------------------------------
  //
  // A funnel that carries a `lead_gate` block asks for an address where the
  // others ask for a price. The result module draws the form; this file owns
  // the two things a module must not: the call to our own API, with the
  // run's facts on it, and the event that says the gate reached the reader.
  // Nothing about payments moves — the commerce nodes are built as they
  // always were and the module hides them — so a funnel without the block
  // is the funnel it was, to the byte.
  function leadGate() {
    var block = cfg && cfg.lead_gate;
    return (block && typeof block === "object" && block.article_url)
      ? block : null;
  }

  // The bar's label: the gate's own line on a gated funnel, the priced one
  // everywhere else. Empty means no bar at all.
  function stickyLabel() {
    var gate = leadGate();
    if (gate) return ((gate.copy || {}).sticky) || "";
    return withPrice(commerceCopy().sticky_label || "");
  }

  // `POST /api/lead`, with the same facts about the run the order carries:
  // the funnel, the session, the winning style and the raw tag scores the
  // report is written from, plus the click id so the lead is attributed.
  // Resolves with the server's `{redirect_url}`; rejects on anything else,
  // and the module says so beside the button and lets them try again.
  function submitLead(fields) {
    var body = {
      funnel: slug,
      session_id: sessionId,
      lang: (cfg && cfg.locale) || "en",
      style_key: winnerStyleId,
      scores: scores,
      subid: attribution.subid || null,
      email: (fields && fields.email) || "",
      marketing_opt_in: !!(fields && fields.marketing_opt_in)
    };
    return fetch("/api/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        if (data && typeof data.redirect_url === "string" && data.redirect_url) {
          return data;
        }
        throw new Error("no redirect");
      });
  }

  function offerNode() { return offerBlock || el.commerce; }

  // `paywall_view` means the commerce block reached the reader, once per
  // session, and it carries how they got there — whichever deliberate act most
  // recently preceded it, or plain scrolling when there was none. The pixel's
  // InitiateCheckout fires at the same moment for the same reason: this is
  // where the offer is actually seen.
  function watchCommerce() {
    if (!window.IntersectionObserver) {
      firePaywallView();
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        commerceInView = e.isIntersecting;
        if (e.isIntersecting) firePaywallView();
      });
      updateSticky();
    }, {
      // Any part of it entering counts, except the strip the sticky bar
      // covers. A threshold fraction would be unreachable on a block taller
      // than the viewport, which this one can be.
      threshold: 0,
      rootMargin: "0px 0px -80px 0px"
    });
    io.observe(offerNode());
  }

  function firePaywallView() {
    if (paywallTracked) return;
    // Reaching a block that cannot take money is not reaching checkout. With
    // the upload gate up, what is on screen is a dimmed price and a button
    // asking for a photograph — telling Meta somebody arrived at checkout
    // there would pollute the exact signal the upload event exists to be.
    //
    // Deliberately without setting the flag: this is a postponement, not a
    // suppression. The next intersection after the block opens fires it, and
    // `showOffer` fires it directly if the block is already on screen. The
    // waiting state is held for the same reason — a block whose price and
    // button are not on it yet is not a checkout anybody has reached.
    if (payHeld) return;
    paywallTracked = true;
    // The gate reaching the reader is the same moment with a different
    // name and no checkout pixel: nobody has arrived at a checkout.
    if (leadGate()) {
      track("lead_view", null, { src: payIntent });
      return;
    }
    track("paywall_view", null, { src: payIntent }, fireCheckoutPixel());
  }

  // InitiateCheckout, once a load and on both paths — the offer scrolling
  // into view on the single page, the button that opens the paywall screen
  // on the other layout. It returns the id it fired under so the tracking
  // event of the same moment can carry it, and null when it has already
  // fired, so a second `paywall_view` or `paywall_open` in the same load
  // records itself and asks for no second twin.
  function fireCheckoutPixel() {
    if (pixelCheckoutFired) return null;
    pixelCheckoutFired = true;
    var id = pixelEventId("InitiateCheckout");
    pixelTrack("InitiateCheckout", id);
    return id;
  }

  // AddPaymentInfo, once a session and on both paths.
  //
  // It was once per tap, which the redirect made look like once per session
  // because the page is gone a moment later. The wallet is not: a dismissed
  // sheet leaves the reader on the page and free to press again, so the same
  // person would have sent two, three, four. Meta would then have been told
  // that wallet readers reach payment more often than redirect readers, which
  // is not true and is not something it should be able to tell apart at all.
  //
  // `pay_tap` is deliberately left counting every tap: how often a wallet
  // sheet is opened and abandoned is a real thing to know, and our own table
  // is the right place to know it. The pixel is the one that has to mean the
  // same thing on both paths.
  function firePayPixel() {
    if (pixelPayFired) return null;
    pixelPayFired = true;
    var id = pixelEventId("AddPaymentInfo");
    pixelTrack("AddPaymentInfo", id);
    return id;
  }

  // --- boot ----------------------------------------------------------------

  function cache() {
    el.cards = $("cards");
    el.swipe = $("screen-swipe");
    el.stage = $("stage");
    el.pips = $("pips");
    el.tapHint = $("tap-hint");
    el.interstitial = $("screen-interstitial");
    el.midPips = $("mid-pips");
    el.midProgressLabel = $("mid-progress-label");
    el.midKicker = $("mid-kicker");
    el.midLine = $("mid-line");
    el.midSub = $("mid-sub");
    el.midCta = $("mid-cta");
    el.progressLabel = $("progress-label");
    el.subtext = $("swipe-subtext");
    el.caption = $("swipe-caption");
    el.analyzing = $("analyzing");
    el.analyzingText = $("analyzing-text");
    el.analyzingDots = $("analyzing-dots");
    el.resultBody = $("result-body");
    // The kicker carries no id in the shell markup; it is only ever needed
    // here, to join the title block's reveal.
    el.resultKicker = document.querySelector(".result-kicker");
    el.resultName = $("result-name");
    // The match percent was retired in 2c.2; the shell markup still declares
    // the node, so take it out of the document rather than leave it hanging.
    var stale = $("result-match");
    if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
    el.resultBlurb = $("result-blurb");
    el.report = $("report");
    el.cta = $("cta");
    el.payKicker = $("pay-kicker");
    el.paywallHeadline = $("paywall-headline");
    el.payProof = $("pay-proof");
    el.payDots = $("pay-dots");
    el.payProofLine = $("pay-proof-line");
    el.manifest = $("manifest");
    el.payAnchor = $("pay-anchor");
    el.trust = $("trust");
    el.price = $("price");
    el.withdrawalCheck = $("withdrawal-check");
    el.withdrawalText = $("withdrawal-text");
    el.payButton = $("pay-button");
    el.payError = $("pay-error");
    el.paywallBack = $("paywall-back");
    el.withdrawal = $("withdrawal");
    el.legal = $("legal-links");
    el.commerce = $("commerce");
    el.sticky = $("sticky-cta");
  }

  function wire() {
    // This button opens the paywall. It does not start a payment, and calling
    // it `pay_tap` made every funnel report count the two as the same act —
    // the ratio between deciding to look at the price and deciding to pay it
    // was invisible, and the drop-off between them read as no drop-off at all.
    //
    // The pixel event stays here on purpose. InitiateCheckout is Meta's name
    // for the intent step, and intent is exactly what this tap is.
    el.cta.addEventListener("click", function () {
      track("paywall_open", null, null, fireCheckoutPixel());
      renderPaywall();
      show("screen-paywall");
    });
    if (el.sticky) el.sticky.addEventListener("click", stickyTap);
    el.withdrawalCheck.addEventListener("change", updatePayButton);
    el.payButton.addEventListener("click", startCheckout);
    el.paywallBack.addEventListener("click", function () { show("screen-result"); });
    el.midCta.addEventListener("click", closeInterstitial);
    if (el.interstitial) {
      el.interstitial.addEventListener("click", tapInterstitial);
    }

    // Rewrapped text moves the seam; re-measure when the box changes.
    var resizeTimer = null;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(layoutDissolves, 120);
    });
  }

  // --- the intro card --------------------------------------------------------
  //
  // A screen before the first question, for the funnels that want one. It is
  // the same screen the ad promised: what this is, how long it takes, what
  // comes out of it, and one button.
  //
  // Gated on `cfg.intro` carrying a `cta`, because the button is the only way
  // off it — a card with no button is a walk that stops before it starts. A
  // funnel that names no intro renders exactly what it always did, and no
  // node is built for it.
  function hasIntro() {
    var block = cfg && cfg.intro;
    return !!(block && block.cta);
  }

  // Built into the stage and shown by a class on the screen, rather than as a
  // screen of its own: `funnel_start` has already fired, the first pair is
  // already warming, and what the reader taps takes them to a step that is
  // ready rather than to one that starts loading.
  function showIntro(done) {
    var block = cfg.intro;
    if (!el.stage || !el.swipe) { done(); return; }
    var card = elm("section", "intro");
    card.id = "intro";

    if (block.kicker) {
      var kicker = elm("p", "intro-kicker");
      // The same two marks the minimal result page frames its kicker with.
      // One ornament on one funnel, used twice, rather than two.
      kicker.appendChild(introMark());
      kicker.appendChild(document.createTextNode(block.kicker));
      kicker.appendChild(introMark());
      card.appendChild(kicker);
    }
    // One picture, between the kicker and the headline. Gated on the config
    // naming it, so every funnel that does not is untouched and no node is
    // built for it. Sized in CSS rather than here: what this screen needs is
    // an illustration at a fixed width, not an image whose size is a number
    // in a script.
    if (block.image) {
      var art = elm("img", "intro-art");
      art.src = block.image;
      art.alt = "";
      art.setAttribute("aria-hidden", "true");
      card.appendChild(art);
    }
    if (block.headline) {
      card.appendChild(elm("h1", "intro-head", block.headline));
    }
    if (block.sub) card.appendChild(elm("p", "intro-sub", block.sub));
    var chips = block.chips || [];
    if (chips.length) {
      var row = elm("ul", "intro-chips");
      chips.forEach(function (text) {
        row.appendChild(elm("li", "intro-chip", text));
      });
      card.appendChild(row);
    }

    // A grid of small tiles, each an icon over a word, where the intro
    // carries them. A tile with no icon is the "and more" one.
    var tiles = Array.isArray(block.tiles) ? block.tiles : [];
    if (tiles.length) {
      var grid = elm("ul", "intro-tiles");
      tiles.forEach(function (tile) {
        if (!tile || typeof tile.label !== "string") return;
        var cell = elm("li", "intro-tile");
        var art = iconNode(tile.icon);
        if (art) cell.appendChild(art); else cell.classList.add("is-more");
        cell.appendChild(elm("span", "intro-tile-label", tile.label));
        grid.appendChild(cell);
      });
      card.appendChild(grid);
    }

    var button = elm("button", "intro-cta", block.cta);
    button.type = "button";
    var ctaArt = iconNode(block.cta_icon);
    if (ctaArt) button.appendChild(ctaArt);
    var fired = false;
    button.addEventListener("click", function () {
      // Once. A double tap on a phone is one start, and the event this fires
      // is counted against `funnel_start` to read the drop-off between
      // arriving and beginning.
      if (fired) return;
      fired = true;
      track("intro_start");
      el.swipe.classList.remove("is-intro");
      if (card.parentNode) card.parentNode.removeChild(card);
      done();
    });
    card.appendChild(button);
    if (block.foot) card.appendChild(elm("p", "intro-foot", block.foot));
    if (typeof block.foot_note === "string" && block.foot_note) {
      card.appendChild(elm("p", "intro-foot-note", block.foot_note));
    }

    el.stage.insertBefore(card, el.stage.firstChild);
    el.swipe.classList.add("is-intro");
  }

  function introMark() {
    var node = elm("span", "intro-mark", "◆");
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function startQuiz() {
    // A funnel with an intro card says what it is on that card, so the money
    // line above the question would be the same sentence twice — and it is a
    // line about the offer on a screen that is about the game. Emptied rather
    // than skipped: the node is in the shell markup, and a paragraph left
    // untouched is an empty one with its own margins sitting over the
    // question. Every other funnel is unchanged.
    if (!hasIntro()) {
      setMoneyLine(cfg.swipe.subtext || "", cfg.swipe.subtext_accent || "");
    } else {
      setMoneyLine("", "");
    }
    setJourneySteps(cfg.swipe.journey_steps);
    if (el.tapHint && cfg.swipe.hint) setHint(cfg.swipe.hint);

    var first = pairFor(0);
    if (!first) { startResult(); return; }
    pair = first;
    show("screen-swipe");
    // The page arriving, under the id the pixel's PageView fires with — made
    // here, before either side has fired, so both carry the same one whichever
    // of the pixel config and this line lands first.
    track("funnel_start", null, null, pixelEventId("PageView"));
    if (hasIntro()) {
      // The frames warm while the card is being read, so the first question
      // is on screen the moment the button is pressed rather than after it.
      preloadPair(withArt(pair, 0), function () {});
      showIntro(renderStep);
      return;
    }
    preloadPair(withArt(pair, 0), renderStep);
  }

  // The header line, with the part that names the saving lifted into the
  // accent. The fragment to lift is named in the config rather than marked up
  // in it: config carries copy, and copy with tags in it is copy that has to
  // be trusted with innerHTML. Everything here is a text node, so the worst a
  // bad config can do is fail to match and leave the line plain.
  // A funnel with no `subtext` gets no line, and no space where one would
  // have been. The node is in the shell markup rather than built here, so
  // leaving it empty would leave a 14px top margin on nothing — which on a
  // header with no slack in it is 14px taken from the cards to show a blank.
  // `hidden` and not an empty string, because [hidden] wins over the margin.
  function setMoneyLine(text, accent) {
    if (!el.subtext) return;
    if (!text) {
      el.subtext.textContent = "";
      el.subtext.hidden = true;
      return;
    }
    el.subtext.hidden = false;
    fillAccent(el.subtext, text, accent);
  }

  // One line with one fragment of it lifted into the accent. Shared by the
  // swipe header, the mid-page card and the commerce anchor, so the three
  // places that shout a number all shout it the same way. Everything appended
  // is a text node: config carries copy, never markup.
  function fillAccent(node, text, accent) {
    if (!node) return;
    node.textContent = "";
    text = String(text || "");
    var at = accent ? text.indexOf(accent) : -1;
    if (at === -1) {
      node.textContent = text;
      return;
    }
    node.appendChild(document.createTextNode(text.slice(0, at)));
    node.appendChild(elm("span", "money", accent));
    node.appendChild(document.createTextNode(text.slice(at + accent.length)));
  }

  // Where this is going, as three numbered steps across the top.
  //
  // Somebody thirteen taps into a quiz has been told what they will get and
  // not that the last step is a photograph of their own kitchen. On the funnel
  // that ends in one this is the only place before the result that says so,
  // and it replaces the money line rather than sitting under it — two claims
  // stacked above the question were two headlines arguing.
  //
  // Built once and left in the header, which persists across steps: the cards
  // and the caption are what change between taps, so the strip is on screen
  // for every one of the thirteen without being rebuilt for any of them.
  //
  // A funnel with no `journey_steps` gets nothing at all — no node, no grid,
  // no margin — which is the whole of what keeps /kitchen as it was.
  function setJourneySteps(steps) {
    var node = el.journeySteps;
    if (!steps || !steps.length) {
      if (node) node.hidden = true;
      return;
    }
    if (!node) {
      node = elm("div", "m-steps");
      node.id = "swipe-steps";
      // Inside `.lead`, in the slot the money line occupies. `.lead` is
      // display:contents, so this becomes a flex item of the screen like its
      // sibling and takes its own space rather than borrowing the caption's.
      el.subtext.parentNode.insertBefore(node, el.subtext.nextSibling);
      el.journeySteps = node;
    }
    node.hidden = false;
    node.textContent = "";

    steps.forEach(function (step) {
      if (!step) return;
      var cell = elm("div", "m-steps__c");
      cell.appendChild(elm("div", "m-steps__n", String(step.n == null
                                                       ? "" : step.n)));
      cell.appendChild(labelWithBreaks("div", "m-steps__l",
                                       String(step.label || "")));
      node.appendChild(cell);
    });
    markJourney(journeyStage);
  }

  // The strip onto the result page, moved rather than copied.
  //
  // It was built into the swipe screen's header, which is exactly right for the
  // thirteen taps and wrong the moment they are over: that screen is
  // display:none from the result onwards, so `markJourney(1)` was setting the
  // active class on a strip nobody could see. Step 2 of three — "your kitchen"
  // — is the step the reader is standing in for the whole of this page, and a
  // position they cannot see is not a position.
  //
  // Moved, so there is one strip: two would be two things to keep in step, and
  // the one that got forgotten would be the one on screen.
  function homeJourney() {
    if (!focusResult()) return;
    var node = el.journeySteps;
    if (!node || !el.resultBody) return;
    if (node.parentNode === el.resultBody) return;
    node.classList.add("m-steps--result");
    el.resultBody.insertBefore(node, el.resultBody.firstChild);
  }

  // Which of the three the reader is actually in. A strip that looks the same
  // on every screen is decoration; one that moves is a position.
  //
  // Class only, never geometry: the active and inactive circles are the same
  // size and the labels the same weight, so the strip cannot change height
  // when the stage does and nothing below it moves.
  function markJourney(stage) {
    journeyStage = stage;
    var node = el.journeySteps;
    if (!node) return;
    var cells = node.querySelectorAll(".m-steps__c");
    for (var i = 0; i < cells.length; i++) {
      cells[i].classList.toggle("is-active", i === stage);
    }
  }

  // Copy with an explicit line break in it, as text nodes and real <br>
  // elements. The break is explicit rather than left to wrapping because the
  // three columns have to be the same height, and where a phrase wraps
  // naturally depends on the screen — three columns that each break somewhere
  // different is a strip with a ragged bottom edge.
  //
  // Built rather than assigned: config carries copy, and copy that reaches
  // innerHTML is copy that has to be trusted. A label with a tag in it lands
  // on the page as the literal characters of that tag.
  function labelWithBreaks(tag, cls, text) {
    var node = elm(tag, cls);
    text.split("\n").forEach(function (line, index) {
      if (index) node.appendChild(document.createElement("br"));
      node.appendChild(document.createTextNode(line));
    });
    return node;
  }

  // The hint keeps its dot, which is markup rather than copy — replace only
  // the text node beside it.
  function setHint(text) {
    var node = el.tapHint;
    while (node.lastChild && node.lastChild.nodeType === 3) {
      node.removeChild(node.lastChild);
    }
    node.appendChild(document.createTextNode(text));
  }

  function boot() {
    cache();
    sessionId = getSessionId();

    var params = new URLSearchParams(location.search);
    attribution = readAttribution(params);
    startPixel();

    // After the Stripe redirect sessionStorage may be empty (new tab on some
    // devices), so the cs param alone has to be enough to render the report.
    var cs = params.get("cs");
    var unlocked = !!(cs && CS_RE.test(cs));

    if (unlocked) startUnlocked(cs);   // no-op when the early path got there first

    if (!/^[a-z0-9_-]{1,32}$/.test(slug)) { cfgSettle(); return; }

    fetch("/static/funnels/" + slug + ".json", { cache: "no-cache" })
      .then(function (r) { if (!r.ok) throw new Error("config"); return r.json(); })
      .then(function (data) {
        cfg = data;
        cfgSettle();
        keepPassthrough(params);
        document.title = (cfg.meta && cfg.meta.title) || document.title;
        applyTheme();
        // A theme that lives in the funnel's own stylesheet has to be on the
        // page before the first screen is, or the walk would paint once in
        // this file's colours and again in its own. Opt-in: a config without
        // `theme_css` takes the line below it synchronously, as it always did.
        if (themeCss()) {
          loadAsset(themeCss(), function () {
            try { begin(unlocked); } catch (e) { lost(unlocked); }
          });
          return;
        }
        begin(unlocked);
      })
      .catch(function () { cfgSettle(); lost(unlocked); });
  }

  function themeCss() {
    var url = (cfg && cfg.theme_css) || "";
    return (typeof url === "string"
            && /^\/static\/css\/[a-z0-9_.-]{1,48}\.css$/.test(url)) ? url : "";
  }

  // Everything boot does once the config is in. A function of its own so a
  // funnel that waits for its stylesheet runs the same lines a moment later;
  // every other funnel calls it from where these lines used to be.
  function begin(unlocked) {
    wire();
    // The arrival ground, for the path that could not ask for it. The
    // unlocked screen is put up at script execution — before this fetch is
    // even issued, on purpose, so somebody back from Stripe sees their
    // report loading rather than the quiz they finished — and the colour
    // it lands on is this funnel's to name, so it can only be applied
    // once the config is here. `darkNow` is idempotent.
    if (unlockedStarted) darkNow();
    if (unlocked) { applyStyleCopy(); reflowUnlocked(); }
    else startQuiz();
  }

  function lost(unlocked) {
    // Nothing is coming. Whatever the report says its own order is, is now
    // the best order there is.
    configLost = true;
    if (unlocked) reflowUnlocked();
    // The kicker this used to write into is gone; the caption is the
    // loudest slot on an otherwise empty screen, so the failure goes there.
    if (!unlocked) el.caption.textContent = "This quiz is unavailable right now.";
  }

  // Someone coming back from Stripe has already paid; the first thing they see
  // must be their report loading, not a flash of the quiz they finished. This
  // runs at script execution — the shell above it is parsed, DOMContentLoaded
  // has not fired and the config fetch has not been issued. The copy renders in
  // the system fallback of the font stack, so it does not wait on the webfonts
  // either.
  try {
    var early = new URLSearchParams(location.search).get("cs");
    if (early && CS_RE.test(early)) {
      cache();
      startUnlocked(early);
    }
  } catch (e) {
    // Any surprise here is not worth losing the quiz over; boot() re-checks.
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
