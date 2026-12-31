// Notes: ../index.js, which strips these comments when it inlines the script.
window.jdConsent = function (ID) {
  const KEY = "jd-consent-v1";
  const DISABLE_GA = "ga-disable-" + ID;
  let loaded = false;
  let request;

  // Storage access throws when the browser blocks it.
  function attempt(fn) {
    try {
      return fn();
    } catch {
      return null;
    }
  }

  // The cookie holds the choice. localStorage holds one the endpoint hasn't
  // confirmed yet, including those made before the cookie existed.
  function cookieChoice() {
    const match = attempt(() =>
      document.cookie.match(new RegExp("(?:^|; )" + KEY + "=(granted|denied)(?:;|$)")),
    );
    return match && match[1];
  }
  function pendingChoice() {
    const value = attempt(() => localStorage.getItem(KEY));
    return value === "granted" || value === "denied" ? value : null;
  }
  const clearPending = () => attempt(() => localStorage.removeItem(KEY));
  const storedChoice = () => cookieChoice() || pendingChoice();

  function expireCookie(name, domain) {
    attempt(() => {
      document.cookie = name + "=; Max-Age=0; Path=/" + (domain ? "; Domain=" + domain : "");
    });
  }

  // On failure the choice stays in localStorage and the next page load retries.
  function save(choice) {
    // An earlier choice's response must not land after this one's.
    if (request) request.abort();
    request = new AbortController();
    fetch("/consent?v=" + choice, {
      headers: { "X-Consent": "1" },
      cache: "no-store",
      keepalive: true,
      signal: request.signal,
    })
      .then(() => {
        if (cookieChoice() === choice) clearPending();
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

  const banner = () => document.getElementById("jd-consent");

  function choose(choice) {
    // Drop the old cookie first, so it can't outlive a change of mind if the
    // request fails.
    expireCookie(KEY);
    attempt(() => localStorage.setItem(KEY, choice));
    if (choice === "granted") startAnalytics();
    else stopAnalytics();
    save(choice);
    banner().hidden = true;
  }

  const saved = cookieChoice();
  const pending = pendingChoice();
  if ((saved || pending) === "granted") startAnalytics();
  if (saved) clearPending();
  else if (pending) save(pending);

  document.addEventListener("DOMContentLoaded", () => {
    if (!storedChoice()) banner().hidden = false;
  });
  // Back/forward can revive a page from before a rejection, tag still running.
  // Only then: _ga is shared with the other sites, where the choice may differ.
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
