import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { Eleventy } from "@11ty/eleventy";
import { afterAll, beforeAll, expect, it } from "vitest";

import assetVersions from "../index.js";

// The wiring, through a real build of test/fixture. What gets versioned and
// what doesn't is versioner.test.js's job.

const fixture = fileURLToPath(new URL("fixture/", import.meta.url));
// Passthrough sources are relative to the working directory, as in a site.
const fromCwd = (dir) => relative(process.cwd(), join(fixture, dir));
const hash = (body) => createHash("sha256").update(body).digest("hex").slice(0, 10);

let output;
const built = (path) => readFileSync(join(output, path), "utf8");
const versionOf = (path) => hash(readFileSync(join(output, path)));

beforeAll(async () => {
  output = mkdtempSync(join(tmpdir(), "asset-versions-"));
  const eleventy = new Eleventy(join(fixture, "content"), output, {
    quietMode: true,
    config: (eleventyConfig) => {
      eleventyConfig.addPlugin(assetVersions, {
        passthrough: { [fromCwd("assets")]: "/assets/", [fromCwd("static")]: "/" },
      });
    },
  });
  await eleventy.write();
});

afterAll(() => {
  rmSync(output, { recursive: true, force: true });
});

it("copies the passthrough dirs and writes each stylesheet once, its url()s versioned", () => {
  expect(existsSync(join(output, "favicon.svg"))).toBe(true);
  expect(built("assets/styles.css")).toContain(
    `url("fonts/a.woff2?v=${versionOf("assets/fonts/a.woff2")}")`,
  );
  expect(existsSync(join(output, "_asset-versions"))).toBe(false);
});

it("versions a page's references by the bytes in the output, and changes nothing else", () => {
  const source = readFileSync(join(fixture, "content/index.njk"), "utf8");
  expect(built("index.html")).toBe(
    source
      .replace("styles.css", `styles.css?v=${versionOf("assets/styles.css")}`)
      .replace("photo.webp", `photo.webp?v=${versionOf("assets/photo.webp")}`),
  );
});

it("adds the rel filter, whose page-relative links are versioned", () => {
  expect(built("notes/index.html").trim()).toBe(
    `<img src="../assets/photo.webp?v=${versionOf("assets/photo.webp")}" />`,
  );
});
