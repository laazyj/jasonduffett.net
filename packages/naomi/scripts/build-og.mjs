#!/usr/bin/env node
/*
  Renders the link-preview card, static/og.png: the 1200×630 image og:image
  points at, so a shared link shows the index rather than a bare text card.

  It works like build-sheet.mjs: the Chrome already on the machine screenshots
  a page, here one written to a temporary directory. The page links the site's
  stylesheet for the vendored fonts and the colour tokens, and takes its words
  from site.json and the model (through _data/matrix.js). Re-run it when the
  title, the tagline or the levels change.

  Usage:
    npm run naomi:og

  Env:
    CHROME_PATH   Chrome to use, as for build-sheet.mjs.
*/
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";

import matrix from "../_data/matrix.js";
import site from "../_data/site.json" with { type: "json" };
import { resolveChrome, runHeadless } from "./chrome.mjs";

const die = (msg) => {
  console.error(`build-og: ${msg}`);
  process.exit(1);
};

const pkg = new URL("../", import.meta.url);
const target = fileURLToPath(new URL("static/og.png", pkg));
const { levels, pillars } = matrix;

const rows = levels
  .map(
    (l) => `<div class="row" style="--c: var(${l.accent})">
      <span class="ordinal">${l.ordinalLabel}</span>
      <span class="name">${l.assurance}</span>
      ${'<span class="cell"></span>'.repeat(pillars.length)}
    </div>`,
  )
  .join("");

const page = `<!doctype html>
<html><head>
<link rel="stylesheet" href="${new URL("assets/styles.css", pkg).href}">
<style>
  html, body { margin: 0; width: 1200px; height: 630px;
    background: var(--paper); color: var(--ink); }
  .card { box-sizing: border-box; height: 100%; padding: 72px 80px 64px;
    display: flex; flex-direction: column; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 40px; }
  .wordmark { margin-left: -6px; font: italic 900 188px/0.82 var(--display); letter-spacing: -0.045em; }
  .sub { margin-top: 28px; white-space: nowrap; font: 500 17px var(--mono);
    letter-spacing: 0.22em; text-transform: uppercase; color: var(--spot); }
  .grid { margin-top: 14px; display: flex; flex-direction: column; gap: 7px; }
  .row { display: flex; align-items: center; gap: 7px; }
  .ordinal { width: 30px; text-align: right; font: italic 900 26px/1 var(--display); color: var(--c); }
  .name { width: 140px; padding: 0 6px 0 4px; white-space: nowrap; font: 500 13px var(--mono);
    letter-spacing: 0.06em; text-transform: uppercase; color: var(--dim); }
  .cell { width: 40px; height: 30px; background: var(--paper-2); border-top: 4px solid var(--c); }
  .rule { position: relative; margin-top: 52px; border-top: 1px dashed var(--rule); }
  .rule::before { content: ""; position: absolute; left: 0; top: -3px; width: 200px;
    border-top: 5px solid var(--spot); }
  .note { margin-top: 44px; white-space: nowrap; font: 700 50px/1.15 var(--hand); color: var(--spot); }
  .foot { margin-top: auto; display: flex; justify-content: space-between;
    font: 500 20px var(--mono); letter-spacing: 0.06em; color: var(--muted); }
</style>
</head><body><div class="card">
  <div class="top">
    <div><div class="wordmark">${site.title}</div><div class="sub">${site.fullTitle}</div></div>
    <div class="grid">${rows}</div>
  </div>
  <div class="rule"></div>
  <div class="note">${site.ledeNote}</div>
  <div class="foot">
    <span>${new URL(site.url).host}</span>
    <span>${pillars.length} pillars × ${levels.length} levels</span>
  </div>
</div></body></html>`;

const { bin } = resolveChrome(die);
const scratch = mkdtempSync(join(tmpdir(), "naomi-og-"));
const source = join(scratch, "card.html");
writeFileSync(source, page);

try {
  runHeadless(bin, [
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--window-size=1200,630",
    // Lets the vendored fonts load before the screenshot is taken.
    "--virtual-time-budget=10000",
    `--screenshot=${target}`,
    pathToFileURL(source).href,
  ]);
} catch (err) {
  die(`Chrome failed to render the card.\n\n${err.message}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(`build-og: wrote ${target}`);
