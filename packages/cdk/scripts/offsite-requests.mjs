#!/usr/bin/env node
// Lists the requests each built site makes to other hosts on page load (see
// the README's "Off-site requests").
//
// Usage (after building the sites):
//   node packages/cdk/scripts/offsite-requests.mjs
//       every off-site request in packages/<key>/dist
//   node packages/cdk/scripts/offsite-requests.mjs --base <checkout>
//       compare with the builds in another checkout of this repo, e.g. the
//       PR's base branch, and report what was added and removed
//
// Never fails on what it finds, only when a build it needs is missing. In
// GitHub Actions it also writes a warning annotation per added request, the
// report to the job summary, and `changed` and `report` outputs.

import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { CANONICAL_HOST, SUBSITE_KEYS, subsiteOrigin } from "./_lib.mjs";
import { MAX_PAGES, compare, renderComparison, renderListing, scanFiles } from "./_offsite.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const SITES = [
  { key: "site", host: CANONICAL_HOST },
  ...SUBSITE_KEYS.map((key) => ({ key, host: new URL(subsiteOrigin(key)).host })),
];

const { values } = parseArgs({ options: { base: { type: "string" } } });

/**
 * @param {string} checkout
 * @param {{ key: string, host: string }} site
 * @param {{ optional?: boolean }} [options]
 */
function scanBuild(checkout, site, { optional = false } = {}) {
  const dist = join(checkout, "packages", site.key, "dist");
  if (!existsSync(dist)) {
    // A site the base branch doesn't have yet: everything in it is new.
    if (optional) return [];
    console.error(`${dist} is missing: build the sites first (npm run build).`);
    process.exit(1);
  }
  const files = readdirSync(dist, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".html") || path.endsWith(".css"))
    .map((path) => ({
      path: path.split(sep).join("/"),
      content: readFileSync(join(dist, path), "utf8"),
    }));
  return scanFiles(files, site.host);
}

// GitHub refuses a comment over 65,536 characters.
const MAX_COMMENT = 60_000;

/** Annotation text can't hold raw newlines or `%`. */
const escapeAnnotation = (/** @type {string} */ s) =>
  s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

if (values.base === undefined) {
  console.log(renderListing(SITES.map((s) => ({ key: s.key, requests: scanBuild(repoRoot, s) }))));
  process.exit(0);
}

const baseRoot = resolve(values.base);
const sites = SITES.map((s) => ({
  key: s.key,
  ...compare(scanBuild(repoRoot, s), scanBuild(baseRoot, s, { optional: true })),
}));
const { markdown, changed } = renderComparison(sites);
console.log(markdown);

if (process.env.GITHUB_ACTIONS === "true") {
  for (const s of sites) {
    for (const r of s.added) {
      const message = `${r.url} (${r.via.join(", ")}) on ${r.where.slice(0, MAX_PAGES).join(", ")}`;
      console.log(
        `::warning title=Off-site request added (${s.key})::${escapeAnnotation(message)}`,
      );
    }
  }
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}
if (process.env.GITHUB_OUTPUT) {
  const report =
    markdown.length <= MAX_COMMENT
      ? markdown
      : `${markdown.slice(0, MAX_COMMENT)}\n\n…cut short: the full report is in the job summary.`;
  const delimiter = `EOF_${randomUUID()}`;
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `changed=${String(changed)}\nreport<<${delimiter}\n${report}\n${delimiter}\n`,
  );
}
