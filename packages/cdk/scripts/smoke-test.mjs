#!/usr/bin/env node
// Post-deploy smoke test: verify the live site is healthy after a deploy.
//
// Probes (each with retry/backoff to absorb CloudFront invalidation):
//   1. Homepage 200 + site title + matching <meta name="build-sha">, and its
//      stylesheet linked with ?v=<content hash> and served immutable
//   2. RSS feed 200 + valid XML with at least one <item>/<entry>
//   3. Sitemap 200 + valid XML with at least one <loc>
//   4. Sample of sitemap URLs all return 200
//   5. Unknown path returns 404 + custom 404 page body, with a revalidating
//      Cache-Control and the security headers. The path is several segments
//      deep, and the stylesheet the body links must load from there
//   6. www -> apex 301 canonicalisation
//   7. Each subsite's homepage: as 1
//   8. Each subsite's unknown path returns 404 + custom 404 page body, as in 5
//   9. Cache-Control: pages revalidate (apex and subsites), an unversioned
//      file keeps a day, the same file with ?v= a year
//  10. A web font the stylesheet loads is served as font/woff2 and, being
//      linked with ?v=, cached a year
//  11. The consent endpoint (apex and subsites) sets its cookie, and refuses a
//      request without the custom header
//
// Env:
//   BASE_URL          default https://jasonduffett.net
//   <KEY>_BASE_URL    one per subsite (CLARA_BASE_URL, NAOMI_BASE_URL); each
//                     defaults to https://<key>.jasonduffett.net when BASE_URL
//                     is the canonical apex, else unset (skipping that
//                     subsite's probes)
//   EXPECTED_SHA      git sha to assert against the meta tag (skip when unset)
//   SMOKE_RETRIES     default 6
//   SMOKE_RETRY_MS    default 5000
//   SMOKE_SAMPLE      sitemap URLs to sample (default 10, 0 disables)
//   SMOKE_CONCURRENCY concurrent probes for the sitemap sample (default 5)
//
// Exits non-zero on any failure.

import { setTimeout as sleep } from "node:timers/promises";

import { CONSENT } from "../src/consent-endpoint.ts";
import { CACHE_CONTROL, FONT_TYPE } from "../src/response-headers-function.ts";
import {
  CANONICAL_HOST,
  fetchWithTimeout,
  pool,
  resolveBaseUrl,
  subsiteOrigin,
  SUBSITE_KEYS,
} from "./_lib.mjs";

const SITE_TITLE = "Jason Duffett";
const NOT_FOUND_MARKER = "Not found";

// Every subsite gets the same two probes. Only the page strings vary: `title`
// and `notFoundMarker` must appear in that subsite's homepage and 404 body
// respectively, and nowhere else, so a distribution wired to the wrong bucket
// fails loudly rather than passing on a sibling site's page. The origin and the
// env var that overrides it are derived from the key.
const SUBSITE_MARKERS = {
  clara: { title: "Clara", notFoundMarker: "there's nothing here" },
  naomi: { title: "NAOMI", notFoundMarker: "NAOMI is a single page" },
};

const { baseUrl: BASE_URL, apex, wwwHost, isCanonicalApex: checkWww } = resolveBaseUrl();
const EXPECTED_SHA = process.env.EXPECTED_SHA ?? "";
const SMOKE_RETRIES = Number(process.env.SMOKE_RETRIES ?? "6");
const SMOKE_RETRY_MS = Number(process.env.SMOKE_RETRY_MS ?? "5000");
const SAMPLE_COUNT = Number(process.env.SMOKE_SAMPLE ?? "10");
const CONCURRENCY = Number(process.env.SMOKE_CONCURRENCY ?? "5");

// Probe the subsites only when smoke-testing the canonical apex (a real
// production run); a custom BASE_URL points at a preview with no matching
// subsites. Override a host — or force it on — with its own <KEY>_BASE_URL.
const subsiteTargets = SUBSITE_KEYS.map((key) => {
  const env = `${key.toUpperCase()}_BASE_URL`;
  return {
    key,
    env,
    ...SUBSITE_MARKERS[key],
    baseUrl: (process.env[env] ?? (checkWww ? subsiteOrigin(key) : "")).replace(/\/$/, ""),
  };
});

/** @typedef {{ name: string; ok: boolean; detail?: string }} Result */

const results = [];

/**
 * Run one probe, recording pass/fail and never throwing. `log` collects the
 * output line: probes that run concurrently pass an array so their lines can be
 * flushed together afterwards instead of interleaving.
 *
 * @param {string} name
 * @param {() => Promise<void>} fn
 * @param {string[]} [log]
 */
async function step(name, fn, log) {
  const emit = (line) => (log ? log.push(line) : console.log(line));
  try {
    await fn();
    results.push({ name, ok: true });
    emit(`  ✓ ${name}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ name, ok: false, detail });
    emit(`  ✗ ${name}\n      ${detail}`);
  }
}

/** @param {string} name @param {() => Promise<void>} fn */
async function withRetry(name, fn) {
  let last;
  for (let i = 0; i <= SMOKE_RETRIES; i++) {
    try {
      await fn();
      return;
    } catch (err) {
      last = err;
      if (i < SMOKE_RETRIES) {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`    [retry ${i + 1}/${SMOKE_RETRIES}] ${name}: ${msg}`);
        await sleep(SMOKE_RETRY_MS);
      }
    }
  }
  throw last;
}

/** @param {string} url @param {RequestInit} init */
async function request(url, init = {}) {
  return fetchWithTimeout(url, { redirect: "manual", ...init });
}

// Exact match, so a doubled header ("a, b") fails rather than passing a
// substring check.
function expectHeader(res, name, expected, label) {
  const value = res.headers.get(name);
  expect(value === expected, `${label} ${name} is "${value}", expected "${expected}"`);
}

const expectCacheControl = (res, expected, label) =>
  expectHeader(res, "Cache-Control", expected, label);

// The 404 page never reaches the viewer-response function, so its headers all
// come from the response headers policy: Cache-Control, and the security
// headers (copied from the managed policy it replaced).
const SECURITY_HEADER_NAMES = [
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "x-xss-protection",
];

function expectNotFoundHeaders(res, label) {
  expectCacheControl(res, CACHE_CONTROL.revalidate, label);
  const missing = SECURITY_HEADER_NAMES.filter((name) => !res.headers.has(name));
  expect(missing.length === 0, `${label} is missing ${missing.join(", ")}`);
}

function expect(cond, message) {
  if (!cond) throw new Error(message);
}

/** Crude but dependency-free: pull `<loc>…</loc>` values from a sitemap. */
function extractLocs(xml) {
  const out = [];
  const re = /<loc>\s*([^<\s][^<]*)\s*<\/loc>/g;
  let m;
  while ((m = re.exec(xml)) !== null) out.push(m[1].trim());
  return out;
}

/**
 * The page's stylesheet is linked with ?v=<content hash> (packages/asset-versions)
 * and that URL is served immutable (src/response-headers-function.ts).
 *
 * @param {string} body @param {string} pageUrl @param {string} label
 */
async function expectVersionedStylesheet(body, pageUrl, label) {
  const href = /<link rel="stylesheet" href="([^"]+)"/.exec(body)?.[1] ?? "";
  expect(href.includes("?v="), `${label} stylesheet not linked with ?v= (href "${href}")`);
  const res = await request(new URL(href, pageUrl).href, { method: "HEAD" });
  expect(res.status === 200, `${label} stylesheet ${href} → ${res.status}`);
  expectCacheControl(res, CACHE_CONTROL.immutable, `${label} stylesheet`);
}

/**
 * Request an unknown path and check the custom 404 page comes back with its
 * headers. CloudFront serves that page at the URL that was missed, so its links
 * must not be relative to /404.html: from a deep path, "../assets/…" lands on
 * another missing path. So probe a deep path and check the stylesheet the body
 * links, resolved against it as a browser would, loads.
 *
 * @param {string} baseUrl @param {string} marker @param {string} label
 */
async function expectNotFoundPage(baseUrl, marker, label) {
  const id = `__smoke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const url = `${baseUrl}/${id}/x/x`;
  const res = await request(url, { redirect: "follow" });
  expect(res.status === 404, `${label} expected 404, got ${res.status}`);
  const body = await res.text();
  expect(body.includes(marker), `${label} body missing marker "${marker}" — wrong page served?`);
  expectNotFoundHeaders(res, label);
  await expectVersionedStylesheet(body, url, label);
}

/** @param {string} baseUrl */
async function expectConsentEndpoint(baseUrl) {
  const url = `${baseUrl}${CONSENT.path}?v=denied`;
  const res = await request(url, { headers: { [CONSENT.header]: "1" } });
  expect(res.status === 204, `expected 204, got ${res.status}`);
  expectCacheControl(res, CONSENT.cacheControl, CONSENT.path);
  // As a set, since CloudFront may rewrite the spacing, order or case.
  const parts = (cookie) => cookie.toLowerCase().split(/;\s*/).sort().join("; ");
  const cookie = res.headers.get("Set-Cookie") ?? "";
  expect(
    parts(cookie) === parts(`${CONSENT.cookie}=denied; ${CONSENT.attributes}`),
    `unexpected Set-Cookie "${cookie}"`,
  );
  const forged = await request(url);
  expect(forged.status === 400, `without ${CONSENT.header}: expected 400, got ${forged.status}`);
  expect(!forged.headers.has("Set-Cookie"), `without ${CONSENT.header}: still set a cookie`);
}

/** @template T @param {T[]} items @param {number} n */
function sample(items, n) {
  if (n <= 0 || items.length <= n) return [...items];
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

console.log(
  `Smoke testing ${BASE_URL}${EXPECTED_SHA ? ` (sha=${EXPECTED_SHA.slice(0, 7)})` : ""} …`,
);

// -------- 1. Homepage (with SHA assertion + retries for cache propagation) --------
await step("homepage 200 + title" + (EXPECTED_SHA ? " + build-sha" : ""), async () => {
  await withRetry("homepage", async () => {
    const res = await request(`${BASE_URL}/`, { redirect: "follow" });
    expect(res.status === 200, `expected 200, got ${res.status}`);
    const ct = res.headers.get("content-type") ?? "";
    expect(ct.includes("text/html"), `expected text/html content-type, got "${ct}"`);
    expectCacheControl(res, CACHE_CONTROL.revalidate, "homepage");
    const body = await res.text();
    expect(body.includes(SITE_TITLE), `homepage missing site title "${SITE_TITLE}"`);
    if (EXPECTED_SHA) {
      const tag = `<meta name="build-sha" content="${EXPECTED_SHA}"`;
      expect(
        body.includes(tag),
        `homepage build-sha mismatch (looking for ${tag}); cache may still be propagating`,
      );
    }
    await expectVersionedStylesheet(body, `${BASE_URL}/`, "homepage");
  });
});

// -------- 2. RSS feed --------
await step("rss feed 200 + >=1 item", async () => {
  const res = await request(`${BASE_URL}/feed.xml`, { redirect: "follow" });
  expect(res.status === 200, `expected 200, got ${res.status}`);
  const xml = await res.text();
  expect(/<rss\b/i.test(xml) || /<feed\b/i.test(xml), `feed body is not RSS or Atom`);
  const items = (xml.match(/<item\b/gi) ?? []).length + (xml.match(/<entry\b/gi) ?? []).length;
  expect(items >= 1, `feed has zero items/entries`);
});

// -------- 3. Sitemap --------
let sitemapLocs = [];
await step("sitemap 200 + >=1 url", async () => {
  const res = await request(`${BASE_URL}/sitemap.xml`, { redirect: "follow" });
  expect(res.status === 200, `expected 200, got ${res.status}`);
  const xml = await res.text();
  expect(/<urlset\b/i.test(xml), `sitemap is not a <urlset>`);
  sitemapLocs = extractLocs(xml);
  expect(sitemapLocs.length >= 1, `sitemap has zero <loc> entries`);
});

// -------- 4. Sampled pages --------
await step(
  `sampled pages 200 (${Math.min(SAMPLE_COUNT, sitemapLocs.length)} of ${sitemapLocs.length})`,
  async () => {
    if (sitemapLocs.length === 0) {
      throw new Error("no sitemap urls available to sample");
    }
    const targets = sample(sitemapLocs, SAMPLE_COUNT);
    /** @type {string[]} */
    const failures = [];
    await pool(targets, CONCURRENCY, async (url) => {
      try {
        const res = await request(url, { method: "HEAD", redirect: "follow" });
        if (res.status !== 200) failures.push(`${url} → ${res.status}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        failures.push(`${url} → error: ${msg}`);
      }
    });
    expect(failures.length === 0, `${failures.length} failed:\n      ${failures.join("\n      ")}`);
  },
);

// -------- 5. 404 path serves custom 404 page --------
await step("deep unknown path → 404 + custom 404 body + stylesheet", async () => {
  await expectNotFoundPage(BASE_URL, NOT_FOUND_MARKER, "404");
});

// -------- 6. www → apex canonicalisation --------
if (checkWww) {
  await step("www → apex 301", async () => {
    const res = await request(`https://${wwwHost}/`);
    expect(res.status === 301, `expected 301, got ${res.status}`);
    const loc = res.headers.get("location");
    expect(loc !== null, `redirect missing Location header`);
    const target = new URL(loc, `https://${wwwHost}`);
    expect(target.host === apex, `expected redirect to apex (${apex}), got ${target.host}`);
  });
} else {
  console.log(`  - www → apex skipped (BASE_URL host ${apex} != ${CANONICAL_HOST})`);
}

// -------- 9. Cache-Control on files (set by the viewer-response function) --------
// The function decides by the ?v= query alone, so any file shows both cases.
await step("cache-control: unversioned file a day, ?v= a year", async () => {
  for (const [path, expected] of [
    ["/favicon.ico", CACHE_CONTROL.day],
    ["/favicon.ico?v=smoke", CACHE_CONTROL.immutable],
  ]) {
    const res = await request(`${BASE_URL}${path}`, { method: "HEAD" });
    expect(res.status === 200, `${path} → ${res.status}`);
    expectCacheControl(res, expected, path);
  }
});

// -------- 10. Web fonts as font/woff2 (set by the viewer-response function) --------
await step("web font served as font/woff2", async () => {
  const cssUrl = `${BASE_URL}/assets/styles.css`;
  const css = await (await request(cssUrl)).text();
  const font = /url\(["']?([^"')]+\.woff2[^"')]*)["']?\)/.exec(css)?.[1];
  expect(font !== undefined, "styles.css loads no .woff2 font");
  const res = await request(new URL(font, cssUrl).href, { method: "HEAD" });
  expect(res.status === 200, `${font} → ${res.status}`);
  expectHeader(res, "Content-Type", FONT_TYPE, font);
  // The stylesheet links its fonts with ?v=, so they're cached a year.
  expectCacheControl(res, CACHE_CONTROL.immutable, font);
});

// -------- 11. Consent endpoint (the viewer-request function) --------
// Retried, as an updated function may still be rolling out to the edge.
await step("consent endpoint sets its cookie", () =>
  withRetry("consent endpoint", () => expectConsentEndpoint(BASE_URL)),
);

// -------- 7/8/11. Subsites (clara., naomi.) --------
// One subsite's probes are independent of another's — different origins,
// different distributions — and each homepage probe can spend up to
// SMOKE_RETRIES × SMOKE_RETRY_MS waiting out an invalidation. Run the subsites
// concurrently so that wait is paid once, not once per subsite, and buffer each
// one's output so the lines stay grouped.
const probeSubsite = async ({ key, baseUrl, title, notFoundMarker }) => {
  /** @type {string[]} */
  const log = [];

  await step(
    `${key} homepage 200 + title` + (EXPECTED_SHA ? " + build-sha" : ""),
    async () => {
      await withRetry(`${key} homepage`, async () => {
        const res = await request(`${baseUrl}/`, { redirect: "follow" });
        expect(res.status === 200, `expected 200, got ${res.status}`);
        const ct = res.headers.get("content-type") ?? "";
        expect(ct.includes("text/html"), `expected text/html content-type, got "${ct}"`);
        expectCacheControl(res, CACHE_CONTROL.revalidate, `${key} homepage`);
        const body = await res.text();
        expect(body.includes(title), `${key} homepage missing site title "${title}"`);
        if (EXPECTED_SHA) {
          const tag = `<meta name="build-sha" content="${EXPECTED_SHA}"`;
          expect(
            body.includes(tag),
            `${key} homepage build-sha mismatch (looking for ${tag}); cache may still be propagating`,
          );
        }
        await expectVersionedStylesheet(body, `${baseUrl}/`, `${key} homepage`);
      });
    },
    log,
  );

  await step(
    `${key} deep unknown path → 404 + custom 404 body + stylesheet`,
    async () => {
      await expectNotFoundPage(baseUrl, notFoundMarker, `${key} 404`);
    },
    log,
  );

  await step(
    `${key} consent endpoint sets its cookie`,
    () => withRetry(`${key} consent endpoint`, () => expectConsentEndpoint(baseUrl)),
    log,
  );

  return log;
};

for (const { key, env, baseUrl } of subsiteTargets) {
  if (baseUrl) continue;
  console.log(`  - ${key} subsite skipped (set ${env} to probe a non-canonical environment)`);
}

const subsiteLogs = await Promise.all(subsiteTargets.filter((t) => t.baseUrl).map(probeSubsite));
for (const log of subsiteLogs) {
  console.log(log.join("\n"));
}

// -------- summary --------
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed.`);
if (failed.length > 0) {
  process.exit(1);
}
