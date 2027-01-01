// Notes: ../index.js, which strips these comments when it inlines the script.
window.jdConsent = function (ID) {
  const KEY = "jd-consent-v1";
  const DISABLE_GA = "ga-disable-" + ID;
  // The cookie's Max-Age, in packages/cdk/src/consent-endpoint.ts.
  const MAX_AGE_MS = 15552000 * 1000;
  let loaded = false;
  let queue = Promise.resolve();

  // Storage access throws when the browser blocks it.
  function attempt(fn) {
    try {
      return fn();
    } catch {
      return null;
    }
  }

  // The cookie holds the choice. localStorage holds one the endpoint hasn't
  // confirmed yet, so it is the newer of the two and wins. It is stored as
  // "<choice>:<time chosen>", or a bare "<choice>" from before the cookie existed.
  function cookieChoice() {
    const match = attempt(() =>
      document.cookie.match(new RegExp("(?:^|; )" + KEY + "=(granted|denied)(?:;|$)")),
    );
    return match && match[1];
  }
  const pendingEntry = () => attempt(() => localStorage.getItem(KEY));
  function pendingChoice() {
    const [, choice, chosenAt] =
      (pendingEntry() || "").match(/^(granted|denied)(?::(\d+))?$/) || [];
    if (!choice) return null;
    if (!chosenAt) setPending(choice);
    else if (Date.now() - chosenAt >= MAX_AGE_MS) {
      clearPending();
      return null;
    }
    return choice;
  }
  const setPending = (choice) =>
    attempt(() => localStorage.setItem(KEY, choice + ":" + Date.now()));
  const clearPending = () => attempt(() => localStorage.removeItem(KEY));
  const storedChoice = () => pendingChoice() || cookieChoice();

  function expireCookie(name, domain) {
    attempt(() => {
      document.cookie = name + "=; Max-Age=0; Path=/" + (domain ? "; Domain=" + domain : "");
    });
  }

  // On failure the choice stays in localStorage and the next page load retries.
  function save(choice) {
    const entry = pendingEntry();
    // One request at a time, so an earlier choice's response can't land after this
    // one's. Aborting it isn't enough: a keepalive request still sets its cookie.
    queue = queue
      .then(() => {
        // Nor may the old cookie outlive a change of mind if this request fails.
        expireCookie(KEY);
        return fetch("/consent?v=" + choice, {
          headers: { "X-Consent": "1" },
          cache: "no-store",
          keepalive: true,
        });
      })
      .then(() => {
        // Unless a newer choice has replaced it, here or in another tab.
        if (cookieChoice() === choice && pendingEntry() === entry) clearPending();
      })
      .catch(() => undefined);
  }

  // gtag.js is fetched only after a yes. Consent Mode alone isn't enough: with
  // analytics_storage denied it still loads from Google and sends cookieless pings.
  window.dataLayer = window.dataLayer || [];
  function gtag() {
    window.dataLayer.push(arguments);
  }
  function startAnalytics() {
    window[DISABLE_GA] = false;
    if (loaded) return;
    loaded = true;
    gtag("consent", "default", {
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });
    gtag("js", new Date());
    gtag("config", ID, { anonymize_ip: true });
    const script = document.createElement("script");
    script.async = true;
    script.src = "https://www.googletagmanager.com/gtag/js?id=" + ID;
    document.head.appendChild(script);
  }
  function stopAnalytics() {
    // Stops an already-loaded tag sending anything more from this page.
    window[DISABLE_GA] = true;
    // gtag.js sets its cookies on the widest domain it can, so try each parent.
    for (const name of ["_ga", "_ga_" + ID.replace(/^G-/, "")]) {
      expireCookie(name);
      for (let host = location.hostname; host.includes("."); host = host.replace(/^[^.]+\./, "")) {
        expireCookie(name, host);
      }
    }
  }

  function apply(choice) {
    if (choice === "granted") startAnalytics();
    else stopAnalytics();
  }

  const banner = () => document.getElementById("jd-consent");

  function choose(choice) {
    setPending(choice);
    apply(choice);
    save(choice);
    banner().hidden = true;
  }

  const saved = cookieChoice();
  const pending = pendingChoice();
  if (pending) {
    // For a rejection this deletes the tag's cookies, which rejecting used not to.
    apply(pending);
    if (pending === saved) clearPending();
    else save(pending);
  } else if (saved === "granted") {
    // Nothing to do for "denied": _ga is shared with the other sites, where the
    // choice may differ, so it mustn't be deleted on every load.
    startAnalytics();
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (!storedChoice()) banner().hidden = false;
  });
  // Back/forward can revive a page from before a rejection, tag still running.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted && loaded && storedChoice() !== "granted") stopAnalytics();
  });
  document.addEventListener("click", (e) => {
    const button = e.target.closest("[data-consent]");
    if (button) choose(button.dataset.consent);
    if (e.target.closest("[data-consent-reopen]")) {
      e.preventDefault();
      banner().hidden = false;
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !banner().hidden) choose("denied");
  });
};
