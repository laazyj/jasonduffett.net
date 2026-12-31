import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { setImmediate as settle } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";

import { CONSENT } from "../src/consent-endpoint.ts";
import { buildRedirectFunctionCode } from "../src/redirect-function.ts";
import { SUBSITE_REQUEST_FUNCTION_CODE } from "../src/subsite.ts";

// The sites' consent script and the endpoint it calls share a contract (path,
// header, cookie name) across two packages, so these tests run the two real
// sources against each other, with a small fake of the browser between them.

const clientSource = readFileSync(
  new URL("../../consent/assets/consent.js", import.meta.url),
  "utf8",
);
const loadHandler = (code) => runInNewContext(`${code}\nhandler;`);
const HANDLERS = {
  "jasonduffett.net": loadHandler(buildRedirectFunctionCode("jasonduffett.net", {})),
  "clara.jasonduffett.net": loadHandler(SUBSITE_REQUEST_FUNCTION_CODE),
};
const DAY = 86_400_000;
const GA_COOKIES = ["_ga", "_ga_TEST"];

const call = (host, v, headers = { [CONSENT.header]: { value: "1" } }) =>
  HANDLERS[host]({
    request: {
      uri: CONSENT.path,
      querystring: v === undefined ? {} : { v: { value: v } },
      headers: { host: { value: host }, ...headers },
    },
  });

/** One browser profile on one site. State outlives page loads. */
function createBrowser(host) {
  const cookies = new Map();
  const storage = new Map();
  // `held` delays the next response until it resolves.
  const browser = { now: 0, online: true, held: null, requests: 0, cookies, storage };

  const setCookie = (text, viaScript) => {
    const [pair, ...attributes] = text.split("; ");
    const [name, value] = pair.split("=");
    const attribute = (key) =>
      attributes.find((a) => a.startsWith(`${key}=`))?.slice(key.length + 1);
    const id = `${name}@${attribute("Domain") ?? "host-only"}`;
    const maxAge = Number(attribute("Max-Age"));
    if (maxAge <= 0) cookies.delete(id);
    else cookies.set(id, { name, value, viaScript, expires: browser.now + maxAge * 1000 });
  };
  const live = () => [...cookies.values()].filter((c) => c.expires > browser.now);

  browser.choice = () => live().find((c) => c.name === CONSENT.cookie)?.value;
  browser.cookieNames = () => live().map((c) => c.name);
  browser.addGaCookies = () => {
    for (const name of GA_COOKIES) {
      setCookie(`${name}=x; Max-Age=63072000; Domain=jasonduffett.net`, true);
    }
  };
  browser.safariPurge = () => {
    storage.clear();
    for (const [id, c] of cookies) if (c.viaScript) cookies.delete(id);
  };

  browser.open = async () => {
    const listeners = {};
    const on = (type, fn) => (listeners[type] ??= []).push(fn);
    const fire = (type, event) => listeners[type]?.forEach((fn) => fn(event));
    const banner = { hidden: true };
    const scripts = [];
    const window = { addEventListener: on };
    const document = {
      get cookie() {
        return live()
          .map((c) => `${c.name}=${c.value}`)
          .join("; ");
      },
      set cookie(text) {
        setCookie(text, true);
      },
      head: { appendChild: (el) => scripts.push(el.src) },
      createElement: () => ({}),
      getElementById: () => banner,
      addEventListener: on,
    };
    runInNewContext(`${clientSource}\nwindow.jdConsent("G-TEST");`, {
      window,
      document,
      location: { hostname: host },
      localStorage: {
        getItem: (k) => storage.get(k) ?? null,
        setItem: (k, v) => storage.set(k, v),
        removeItem: (k) => storage.delete(k),
      },
      Date: class extends Date {
        static now = () => browser.now;
      },
      fetch: async (path, { headers }) => {
        browser.requests++;
        const { held } = browser;
        browser.held = null;
        await held;
        if (!browser.online) throw new TypeError("Failed to fetch");
        const url = new URL(path, `https://${host}`);
        expect(url.pathname).toBe(CONSENT.path);
        const res = call(
          host,
          url.searchParams.get("v"),
          Object.fromEntries(
            Object.entries(headers).map(([k, value]) => [k.toLowerCase(), { value }]),
          ),
        );
        for (const [name, c] of Object.entries(res.cookies ?? {})) {
          setCookie(`${name}=${c.value}; ${c.attributes}`, false);
        }
      },
    });
    fire("DOMContentLoaded");
    await settle();

    const click = (selector, dataset = {}) => {
      const target = { dataset, closest: (s) => (s === selector ? target : null) };
      fire("click", { target, preventDefault: () => undefined });
    };
    return {
      banner,
      scripts,
      gaStopped: () => window["ga-disable-G-TEST"] === true,
      click: (consent) => {
        click("[data-consent]", { consent });
      },
      reopen: () => {
        click("[data-consent-reopen]");
      },
      escape: () => {
        fire("keydown", { key: "Escape" });
      },
      restoreFromBfcache: () => {
        fire("pageshow", { persisted: true });
      },
    };
  };
  return browser;
}

describe.each(Object.keys(HANDLERS))("consent endpoint on %s", (host) => {
  it.each(["granted", "denied"])("sets the cookie for %s", (v) => {
    const res = call(host, v);
    expect(res).toEqual({
      statusCode: 204,
      statusDescription: "No Content",
      headers: { "cache-control": { value: "no-store" } },
      cookies: {
        "jd-consent-v1": {
          value: v,
          attributes: "Max-Age=15552000; Path=/; Secure; SameSite=Lax",
        },
      },
    });
  });

  it.each([undefined, "", "yes", "granted; Domain=net"])("refuses the value %j", (v) => {
    const res = call(host, v);
    expect(res.statusCode).toBe(400);
    expect(res.cookies).toBeUndefined();
  });

  it("refuses a request without the custom header, and allows no CORS", () => {
    const res = call(host, "granted", { origin: { value: "https://example.com" } });
    expect(res.statusCode).toBe(400);
    expect(res.cookies).toBeUndefined();
    expect(Object.keys(res.headers)).toEqual(["cache-control"]);
  });
});

describe.each(Object.keys(HANDLERS))("consent script on %s", (host) => {
  let browser;
  beforeEach(() => {
    browser = createBrowser(host);
  });

  it("asks a new visitor, loading and storing nothing until they answer", async () => {
    const page = await browser.open();
    expect(page.banner.hidden).toBe(false);
    expect(page.scripts).toEqual([]);
    expect(browser.requests).toBe(0);
    expect(browser.cookies.size + browser.storage.size).toBe(0);
  });

  it.each([
    ["granted", 1],
    ["denied", 0],
  ])("remembers %s for 180 days from the choice, through Safari's purge", async (value, tags) => {
    const first = await browser.open();
    first.click(value);
    await settle();
    expect(first.banner.hidden).toBe(true);
    expect(first.scripts).toHaveLength(tags);
    expect(browser.choice()).toBe(value);
    expect(browser.storage.size).toBe(0);

    browser.safariPurge();
    browser.now = 179 * DAY;
    const later = await browser.open();
    expect(later.banner.hidden).toBe(true);
    expect(later.scripts).toHaveLength(tags);
    expect(browser.requests).toBe(1); // the visit didn't renew it

    browser.now = 180 * DAY;
    const expired = await browser.open();
    expect(expired.banner.hidden).toBe(false);
    expect(expired.scripts).toEqual([]);
  });

  it("treats Escape as reject", async () => {
    const page = await browser.open();
    page.escape();
    await settle();
    expect(browser.choice()).toBe("denied");
  });

  it("stops analytics and deletes its cookies when accept becomes reject", async () => {
    const page = await browser.open();
    page.click("granted");
    await settle();
    browser.addGaCookies();
    page.reopen();
    expect(page.banner.hidden).toBe(false);
    page.click("denied");
    await settle();
    expect(page.gaStopped()).toBe(true);
    expect(browser.cookieNames()).toEqual([CONSENT.cookie]);
    expect(browser.choice()).toBe("denied");
    expect((await browser.open()).scripts).toEqual([]);
  });

  it("starts analytics when reject becomes accept", async () => {
    const page = await browser.open();
    page.click("denied");
    await settle();
    page.click("granted");
    await settle();
    expect(page.scripts).toHaveLength(1);
    expect(page.gaStopped()).toBe(false);
    expect(browser.choice()).toBe("granted");
  });

  it("keeps the last of two quick choices, however slow the first response", async () => {
    const page = await browser.open();
    const slow = Promise.withResolvers();
    browser.held = slow.promise;
    page.click("granted");
    await settle();
    page.click("denied");
    await settle();
    slow.resolve();
    await settle();
    expect(browser.choice()).toBe("denied");
    expect(browser.storage.size).toBe(0);
  });

  it("stops a page revived by back/forward after a rejection elsewhere", async () => {
    const old = await browser.open();
    old.click("granted");
    await settle();
    (await browser.open()).click("denied");
    await settle();
    old.restoreFromBfcache();
    expect(old.gaStopped()).toBe(true);
  });

  it.each(["granted", "denied"])(
    "carries over %s from localStorage without asking",
    async (value) => {
      browser.storage.set(CONSENT.cookie, value);
      const page = await browser.open();
      expect(page.banner.hidden).toBe(true);
      expect(page.scripts).toHaveLength(value === "granted" ? 1 : 0);
      expect(browser.choice()).toBe(value);
      expect(browser.storage.size).toBe(0);
    },
  );

  it("deletes analytics cookies an earlier rejection left, when carrying it over", async () => {
    browser.storage.set(CONSENT.cookie, "denied");
    browser.addGaCookies();
    await browser.open();
    expect(browser.cookieNames()).toEqual([CONSENT.cookie]);

    // Once only: _ga is shared with sites where the reader may have accepted.
    browser.addGaCookies();
    await browser.open();
    expect(browser.cookieNames()).toEqual(expect.arrayContaining(GA_COOKIES));
  });

  it("trusts an unconfirmed rejection over an older accept cookie", async () => {
    (await browser.open()).click("granted");
    await settle();
    browser.storage.set(CONSENT.cookie, "denied:0");
    browser.online = false;
    const page = await browser.open();
    expect(page.scripts).toEqual([]);
    expect(page.banner.hidden).toBe(true);
    expect(browser.choice()).toBeUndefined();
  });

  it.each(["chosen", "carried over"])(
    "forgets a choice %s but never confirmed, after 180 days",
    async (how) => {
      browser.online = false;
      if (how === "chosen") (await browser.open()).click("granted");
      else browser.storage.set(CONSENT.cookie, "granted");
      await browser.open();

      browser.now = 179 * DAY;
      expect((await browser.open()).banner.hidden).toBe(true);
      browser.now = 180 * DAY;
      const page = await browser.open();
      expect(page.banner.hidden).toBe(false);
      expect(page.scripts).toEqual([]);
      expect(browser.storage.size).toBe(0);
    },
  );

  it("honours a rejection the endpoint failed to store, then retries it", async () => {
    const page = await browser.open();
    page.click("granted");
    await settle();
    browser.online = false;
    page.click("denied");
    await settle();
    expect(browser.choice()).toBeUndefined(); // the old "granted" is gone

    const offline = await browser.open();
    expect(offline.banner.hidden).toBe(true);
    expect(offline.scripts).toEqual([]);

    browser.online = true;
    await browser.open();
    expect(browser.choice()).toBe("denied");
    expect(browser.storage.size).toBe(0);
  });
});
