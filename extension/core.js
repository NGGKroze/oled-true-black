// Shared by the content scripts and the extension pages: defaults and pure helpers (no DOM access).
// Internal colour values are 0-255 channel levels; the UI shows percentages of full brightness.
(function (g) {
  const DEFAULTS = {
    enabled: true, threshold: 72, tolerance: 24, borders: false, pseudo: true, hideGlow: true, antiFlash: true, perfMode: false,
    // where it runs
    scope: "all", allowSites: [], disabledSites: [], deepenSites: [], sites: {},
    // experimental
    expEdge: false, edgeLevel: 44, edgeDelta: 6, expHover: false, expAlpha: false,
    expOverlay: false, overlayStrength: 50, expDim: false, dimLevel: 85,
    expVideo: false, crushLevel: 6, expText: false, textCap: 88, expLight: false, lightLevel: 80,
    expInspector: false, expDebug: false,
    // burn-in care
    idleCare: false, idleDimMin: 2, idleBlackMin: 5, idleDimLevel: 60, cursorHideSec: 0,
    schedule: false, schedFrom: "20:00", schedTo: "07:00",
    lang: "auto",
  };

  // settings that may differ per website (everything else is global)
  const PER_SITE = [
    "threshold", "tolerance", "borders", "pseudo", "hideGlow", "perfMode",
    "expEdge", "edgeLevel", "edgeDelta", "expHover", "expAlpha", "expOverlay", "overlayStrength",
    "expDim", "dimLevel", "expVideo", "crushLevel", "expText", "textCap", "expLight", "lightLevel",
  ];

  const toPct = (raw) => Math.round(raw / 2.55);
  const toRaw = (pct) => Math.round(pct * 2.55);
  const hexGray = (raw) => {
    const h = Math.max(0, Math.min(255, Math.round(raw))).toString(16).padStart(2, "0");
    return "#" + h + h + h;
  };

  // "youtube.com" in a list also covers m.youtube.com, www.youtube.com ...
  const matches = (entry, host) => host === entry || host.endsWith("." + entry);
  const hostIn = (list, host) => (list || []).some((e) => matches(e, host));
  const without = (list, host) => (list || []).filter((e) => !matches(e, host));

  // frames of bot checks (Cloudflare Turnstile, hCaptcha, reCAPTCHA...) must be left completely untouched
  const CHALLENGE_HOST = /(^|\.)(challenges\.cloudflare\.com|hcaptcha\.com|captcha-delivery\.com|arkoselabs\.com|funcaptcha\.com|geetest\.com)$/i;
  const isChallengeFrame = (host, path) => CHALLENGE_HOST.test(host) || (/(^|\.)google\.com$/i.test(host) && String(path || "").startsWith("/recaptcha"));
  // the full-page Cloudflare check ("Just a moment...") runs on the site's own host
  const isChallengePage = (doc) =>
    /^(just a moment|attention required|checking your browser|one more step)/i.test(doc.title || "") ||
    !!(doc.getElementById("challenge-form") || doc.getElementById("challenge-running") || doc.getElementById("cf-challenge-running"));

  // "off" | "deepen" | "auto" for one host
  function siteMode(cfg, host) {
    if (hostIn(cfg.disabledSites, host)) return "off";
    if (cfg.scope === "listed" && !hostIn(cfg.allowSites, host)) return "off";
    if (hostIn(cfg.deepenSites, host)) return "deepen";
    return "auto";
  }

  const mins = (hhmm) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || "");
    return m ? (+m[1] % 24) * 60 + Math.min(59, +m[2]) : 0;
  };
  function inSchedule(cfg, now = new Date()) {
    if (!cfg.schedule) return true;
    const a = mins(cfg.schedFrom), b = mins(cfg.schedTo), n = now.getHours() * 60 + now.getMinutes();
    if (a === b) return true;
    return a < b ? n >= a && n < b : n >= a || n < b;
  }

  // built-in per-site fixes shipped with the extension (sitefixes.js), most specific entry wins
  function fixFor(host) {
    const fixes = g.OLED_FIXES || {};
    let best = null;
    for (const k in fixes) if (matches(k, host) && (!best || k.length > best.length)) best = k;
    return best ? fixes[best] : null;
  }

  // settings that actually apply to one host: global < built-in fix < the user's own per-site settings
  function effective(raw, host) {
    const c = { ...raw, ...(fixFor(host) || {}), ...((raw.sites || {})[host] || {}) };
    if (siteMode(raw, host) === "deepen") {
      // only near-black pixels become pure black; no extras
      c.threshold = Math.min(c.threshold, 28);
      c.tolerance = Math.min(c.tolerance, 8);
      Object.assign(c, {
        borders: false, expEdge: false, expHover: false, expAlpha: false, expOverlay: false,
        hideGlow: false, expDim: false, expVideo: false, expText: false, expLight: false,
      });
    }
    if (c.perfMode) { c.pseudo = false; c.borders = false; }
    return c;
  }

  // dark and near-neutral enough to count as a background colour
  function isDarkGray(c, cfg) {
    if (!c || c.a < (cfg.expAlpha ? 0.6 : 0.9)) return false;
    const max = Math.max(c.r, c.g, c.b), min = Math.min(c.r, c.g, c.b);
    return max > 0 && max <= cfg.threshold && max - min <= cfg.tolerance;
  }
  // border colour judged by how it looks composited over black (so rgba(255,255,255,.1) counts)
  function isDarkOnBlack(c, cfg) {
    if (!c || c.a === 0) return false;
    const max = Math.max(c.r, c.g, c.b), min = Math.min(c.r, c.g, c.b);
    return max * c.a > 0 && max * c.a <= cfg.threshold && max - min <= cfg.tolerance;
  }

  // --- light pages -> dark (experimental): light backgrounds go black, pastel ones become dark tints, dark text becomes light
  const lightRaw = (cfg) => Math.round(cfg.lightLevel * 2.55);
  const LIGHT_NEUTRAL = 12; // light grays up to this colour spread (~5%) become black; stronger pastels keep their hue
  const isLightBg = (c, cfg) => !!c && c.a >= 0.9 && Math.min(c.r, c.g, c.b) >= lightRaw(cfg);
  const isLightNeutral = (c, cfg) => isLightBg(c, cfg) && Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) <= LIGHT_NEUTRAL;
  // same hue, dark: a pale green row becomes a dark green row (channels quantised so only a few distinct colours exist)
  function tintOf(c) {
    const mn = Math.min(c.r, c.g, c.b);
    const q = (v) => Math.min(90, Math.round((22 + (v - mn) * 1.4) / 4) * 4);
    return [q(c.r), q(c.g), q(c.b)];
  }
  const isDarkText = (c) => !!c && c.a >= 0.9 && Math.max(c.r, c.g, c.b) <= 140 && Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) <= 40;
  const flipBucket = (max) => Math.round((Math.max(150, Math.min(235, 255 - max)) - 150) / 12); // 0..7
  const flipValue = (n) => 150 + 12 * n;

  // Video black crush: a tone curve that sends near-black to 0 and leaves everything above 2x the
  // level untouched (smooth in between), as a CSS filter built from an inline SVG data URL.
  function crushFilter(levelPct) {
    const c = Math.max(0.01, levelPct / 100), n = 129;
    const v = [];
    for (let i = 0; i < n; i++) {
      const x = i / (n - 1);
      let y;
      if (x <= c) y = 0;
      else if (x >= 2 * c) y = x;
      else { const t = (x - c) / c; y = x * t * t * (3 - 2 * t); }
      v.push(+y.toFixed(4));
    }
    const tv = v.join(" ");
    const f = ["R", "G", "B"].map((ch) => `<feFunc${ch} type='table' tableValues='${tv}'/>`).join("");
    const svg = `<svg xmlns='http://www.w3.org/2000/svg'><filter id='c' color-interpolation-filters='sRGB'><feComponentTransfer>${f}</feComponentTransfer></filter></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}#c")`;
  }

  g.OLED = { isChallengeFrame, isChallengePage, DEFAULTS, PER_SITE, toPct, toRaw, hexGray, hostIn, without, siteMode, inSchedule, effective, fixFor, isDarkGray, isDarkOnBlack, crushFilter, isLightBg, isLightNeutral, tintOf, isDarkText, flipBucket, flipValue };
  g.toPct = toPct; g.toRaw = toRaw; g.hexGray = hexGray;
})(globalThis);
