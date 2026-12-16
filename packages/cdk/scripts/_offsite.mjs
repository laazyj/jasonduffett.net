// Finds the requests a built site makes to other hosts just by being loaded:
// the subresources in its HTML and CSS. Used by offsite-requests.mjs; kept
// free of I/O so the test can drive it with strings.
//
// Static only. A request a script makes at run time (fetch, an injected
// <script>) isn't here, which is what we want for the consent-gated analytics
// tag: it isn't made until the reader says yes.

import { Parser } from "htmlparser2";

/**
 * Attributes that make the browser fetch something, by element. <link> is
 * handled separately because whether its href is fetched depends on rel.
 *
 * @type {Record<string, string[]>}
 */
const FETCHING_ATTRIBUTES = {
  img: ["src", "srcset"],
  source: ["src", "srcset"],
  video: ["src", "poster"],
  audio: ["src"],
  track: ["src"],
  script: ["src"],
  iframe: ["src"],
  embed: ["src"],
  object: ["data"],
  input: ["src"],
};

/** rel values whose href the browser fetches (or connects to) on load. */
const FETCHING_RELS = new Set([
  "stylesheet",
  "preconnect",
  "dns-prefetch",
  "preload",
  "prefetch",
  "modulepreload",
  "icon",
  "apple-touch-icon",
  "mask-icon",
  "manifest",
]);

const CSS_URL = /url\(\s*(["']?)(.*?)\1\s*\)/g;
// Both forms: @import "x" and @import url("x").
const CSS_IMPORT = /@import\s+(?:url\(\s*(["']?)(.*?)\1\s*\)|(["'])(.*?)\3)[^;]*;?/g;

/** The URL of each candidate in a srcset, without its width or density. */
const srcsetUrls = (/** @type {string} */ srcset) =>
  srcset
    .split(",")
    .map((candidate) => candidate.trim().split(/\s+/)[0])
    .filter(Boolean);

/**
 * Every URL a stylesheet fetches: url() values and @import targets.
 *
 * @param {string} css
 * @returns {{ url: string, via: string }[]}
 */
export function cssRequests(css) {
  const imports = [...css.matchAll(CSS_IMPORT)].map((m) => ({ url: m[2] ?? m[4], via: "@import" }));
  const urls = [...css.replace(CSS_IMPORT, "").matchAll(CSS_URL)].map((m) => ({
    url: m[2],
    via: "url()",
  }));
  return [...imports, ...urls];
}

/**
 * Every URL an HTML page fetches on load, with what fetches it.
 *
 * @param {string} html
 * @returns {{ url: string, via: string }[]}
 */
export function htmlRequests(html) {
  /** @type {{ url: string, via: string }[]} */
  const found = [];
  /** @param {string} css @param {string} where */
  const fromCss = (css, where) => {
    for (const r of cssRequests(css)) found.push({ url: r.url, via: `${where} ${r.via}` });
  };
  /** @type {string | undefined} the text of the <style> block being read */
  let styleText;

  // A real parser, so comments and script bodies are never read as markup and
  // attribute values arrive unquoted and entity-decoded.
  const parser = new Parser({
    onopentag(name, attributes) {
      if (attributes.style) fromCss(attributes.style, "style");
      if (name === "style") styleText = "";

      if (name === "link") {
        const rels = (attributes.rel ?? "").toLowerCase().split(/\s+/);
        const rel = rels.find((r) => FETCHING_RELS.has(r));
        if (attributes.href && rel)
          found.push({ url: attributes.href, via: `<link rel="${rel}">` });
        return;
      }

      for (const attribute of FETCHING_ATTRIBUTES[name] ?? []) {
        const value = attributes[attribute];
        if (!value) continue;
        const urls = attribute === "srcset" ? srcsetUrls(value) : [value];
        for (const url of urls) found.push({ url, via: `<${name} ${attribute}>` });
      }
    },
    ontext(text) {
      if (styleText !== undefined) styleText += text;
    },
    onclosetag(name) {
      if (name !== "style" || styleText === undefined) return;
      fromCss(styleText, "<style>");
      styleText = undefined;
    },
  });
  parser.end(html);
  return found;
}

/**
 * The absolute http(s) URL a reference resolves to, if it is on a host other
 * than `ownHost`; otherwise null. Relative, same-host, data: and other
 * non-network references are all null.
 *
 * @param {string} reference
 * @param {string} ownHost
 */
export function offsiteUrl(reference, ownHost) {
  let url;
  try {
    url = new URL(reference, `https://${ownHost}/`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return url.host === ownHost ? null : url.href;
}

/**
 * The page path a built file is served at: `tech/x/index.html` → `/tech/x/`.
 *
 * @param {string} relativePath path under dist/, with forward slashes
 */
export function servedPath(relativePath) {
  return `/${relativePath}`.replace(/(^|\/)index\.html$/, "$1");
}

/**
 * @typedef {{ url: string, via: string[], where: string[] }} OffsiteRequest
 */

/**
 * Off-site requests across a set of built files, one entry per URL.
 *
 * @param {{ path: string, content: string }[]} files paths relative to dist/
 * @param {string} ownHost
 * @returns {OffsiteRequest[]} sorted by URL
 */
export function scanFiles(files, ownHost) {
  /** @type {Map<string, { via: Set<string>, where: Set<string> }>} */
  const byUrl = new Map();
  for (const { path, content } of files) {
    const isCss = path.endsWith(".css");
    for (const { url: reference, via } of isCss ? cssRequests(content) : htmlRequests(content)) {
      const url = offsiteUrl(reference, ownHost);
      if (!url) continue;
      const entry = byUrl.get(url) ?? { via: new Set(), where: new Set() };
      entry.via.add(isCss ? `${via} in CSS` : via);
      entry.where.add(servedPath(path));
      byUrl.set(url, entry);
    }
  }
  return [...byUrl]
    .map(([url, { via, where }]) => ({
      url,
      via: [...via].sort(),
      where: [...where].sort(),
    }))
    .sort((a, b) => a.url.localeCompare(b.url));
}

/**
 * Splits the head build's requests into those new since the base build, those
 * already there, and the base's requests the head no longer makes.
 *
 * @param {OffsiteRequest[]} head
 * @param {OffsiteRequest[]} base
 */
export function compare(head, base) {
  const baseUrls = new Set(base.map((r) => r.url));
  const headUrls = new Set(head.map((r) => r.url));
  return {
    added: head.filter((r) => !baseUrls.has(r.url)),
    kept: head.filter((r) => baseUrls.has(r.url)),
    removed: base.filter((r) => !headUrls.has(r.url)),
  };
}

/** Marks the PR comment, so CI updates its own comment instead of adding one. */
export const REPORT_MARKER = "<!-- offsite-requests -->";

const MAX_ROWS = 30;
export const MAX_PAGES = 5;

// Backslashes too, or a "\|" in the text becomes "\\|" and ends the cell. A
// backslash then shows doubled, which a table cell has no way to avoid.
const cell = (/** @type {string} */ text) => text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");

/** @param {OffsiteRequest[]} requests */
function table(requests) {
  const rows = requests.slice(0, MAX_ROWS).map((r) => {
    const where = r.where.slice(0, MAX_PAGES).map((w) => `\`${cell(w)}\``);
    if (r.where.length > MAX_PAGES) where.push(`+${r.where.length - MAX_PAGES} more`);
    return `| \`${cell(r.url)}\` | ${r.via.map((v) => `\`${cell(v)}\``).join(", ")} | ${where.join(" ")} |`;
  });
  if (requests.length > MAX_ROWS) rows.push(`| …and ${requests.length - MAX_ROWS} more | | |`);
  return ["| URL | Loaded by | On |", "| --- | --- | --- |", ...rows].join("\n");
}

const count = (/** @type {number} */ n) => `${n} off-site request${n === 1 ? "" : "s"}`;

const FOOTNOTE =
  "<sub>Warning only: this check never fails the build. It reads the built HTML and " +
  "CSS, so a request a script makes at run time, like the consent-gated analytics " +
  "tag, isn't counted.</sub>";

/**
 * A table per site with any of the requests `pick` chooses, each under
 * `heading(key)`, and how many requests they hold in all.
 *
 * @template {{ key: string }} Site
 * @param {Site[]} sites
 * @param {(site: Site) => OffsiteRequest[]} pick
 * @param {(key: string) => string} heading
 */
function perSite(sites, pick, heading) {
  const lines = [];
  let total = 0;
  for (const site of sites) {
    const requests = pick(site);
    if (requests.length === 0) continue;
    total += requests.length;
    lines.push("", heading(site.key), "", table(requests));
  }
  return { total, lines };
}

/**
 * The report for a comparison of two builds: what the PR adds, what it
 * removes, and (folded away) what was already there. `changed` says whether
 * it adds or removes anything.
 *
 * @param {{ key: string, added: OffsiteRequest[], kept: OffsiteRequest[], removed: OffsiteRequest[] }[]} sites
 */
export function renderComparison(sites) {
  const added = perSite(
    sites,
    (s) => s.added,
    (key) => `### ${key}`,
  );
  const removed = perSite(
    sites,
    (s) => s.removed,
    (key) => `**${key}**`,
  );
  const kept = perSite(
    sites,
    (s) => s.kept,
    (key) => `**${key}**`,
  );

  const lines = [REPORT_MARKER];
  if (added.total > 0) {
    lines.push(
      `## ⚠️ This PR adds ${count(added.total)}`,
      "",
      "Each one is fetched from another site every time the page loads, whatever the " +
        "reader chose in the cookie banner, so that site sees the reader's IP address. " +
        "That can be fine (a video thumbnail, say), but it should be a decision: if " +
        "these are intended, say why in the PR description.",
      ...added.lines,
    );
  } else {
    lines.push("## ✅ This PR adds no off-site requests");
  }
  if (removed.total > 0) lines.push("", `### Removed: ${count(removed.total)}`, ...removed.lines);
  if (kept.total > 0) {
    lines.push(
      "",
      "<details>",
      `<summary>Already on the base branch: ${count(kept.total)}</summary>`,
      ...kept.lines,
      "",
      "</details>",
    );
  }
  lines.push("", FOOTNOTE);
  return { markdown: lines.join("\n"), changed: added.total + removed.total > 0 };
}

/**
 * The report for one build on its own: every off-site request it makes.
 *
 * @param {{ key: string, requests: OffsiteRequest[] }[]} sites
 */
export function renderListing(sites) {
  const all = perSite(
    sites,
    (s) => s.requests,
    (key) => `### ${key}`,
  );
  const heading = all.total === 0 ? "No off-site requests" : count(all.total);
  return [`## ${heading}`, ...all.lines, "", FOOTNOTE].join("\n");
}
