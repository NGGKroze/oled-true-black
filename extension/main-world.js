// Runs in the page's own JS world: forces closed shadow roots open so the
// extension can reach them, and tells the extension when a shadow root appears.
// Bot-check widgets (Cloudflare Turnstile / "Just a moment", hCaptcha, reCAPTCHA...) rely on closed shadow roots and
// on native functions being untouched, so on those frames and pages this script does nothing at all.
(() => {
  const CHALLENGE_HOST = /(^|\.)(challenges\.cloudflare\.com|hcaptcha\.com|captcha-delivery\.com|arkoselabs\.com|funcaptcha\.com|geetest\.com)$/i;
  const challengeFrame = () =>
    CHALLENGE_HOST.test(location.hostname) ||
    (/(^|\.)google\.com$/i.test(location.hostname) && location.pathname.startsWith("/recaptcha"));
  if (challengeFrame()) return;
  // the full-page Cloudflare check ("Just a moment...") is on the site's own host: recognise it when a shadow root is created
  const challengePage = () =>
    /^(just a moment|attention required|checking your browser|one more step)/i.test(document.title || "") ||
    !!document.getElementById("challenge-form") || !!document.getElementById("challenge-running") || !!document.getElementById("cf-challenge-running");

  const orig = Element.prototype.attachShadow;
  // a Proxy keeps name, length and toString() identical to the native function
  Element.prototype.attachShadow = new Proxy(orig, {
    apply(target, self, args) {
      const init = args[0];
      if (challengePage()) return Reflect.apply(target, self, args);
      const root = Reflect.apply(target, self, init && init.mode === "closed" ? [{ ...init, mode: "open" }] : args);
      try {
        self.dispatchEvent(new CustomEvent("oled-shadow-attached", { bubbles: true, composed: true }));
      } catch (e) {}
      return root;
    },
  });
})();
