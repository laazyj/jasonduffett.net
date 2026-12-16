import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { Eleventy } from "@11ty/eleventy";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import assetVersions from "../index.js";

/*
  Builds test/fixture with the plugin, the way the sites do, and checks what
  lands in the output: what the HTML references and the bytes it references
  have to agree.
*/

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

describe("the built site", () => {
  it("copies every passthrough file, and writes each stylesheet once, rewritten", () => {
    for (const path of ["assets/photo.webp", "assets/fonts/a.woff2", "favicon.svg"]) {
      expect(existsSync(join(output, path)), path).toBe(true);
    }
    expect(built("assets/styles.css")).toContain(
      `url("fonts/a.woff2?v=${versionOf("assets/fonts/a.woff2")}")`,
    );
    expect(built("assets/print/print.css")).toContain(
      `url("../styles.css?v=${versionOf("assets/styles.css")}")`,
    );
    expect(existsSync(join(output, "_asset-versions"))).toBe(false);
  });

  it("versions every local file a page references by the hash of the bytes in the output", () => {
    const html = built("index.html");
    const photo = versionOf("assets/photo.webp");
    expect(html).toContain(`href="/favicon.svg?v=${versionOf("favicon.svg")}"`);
    expect(html).toContain(`href="./assets/styles.css?v=${versionOf("assets/styles.css")}"`);
    expect(html).toContain(
      `href="./assets/print/print.css?v=${versionOf("assets/print/print.css")}"`,
    );
    expect(html).toContain(
      `srcset="./assets/photo.webp?v=${photo} 1x, /assets/photo.webp?v=${photo} 2x"`,
    );
    expect(html).toContain(`href="./assets/photo.webp?v=${photo}#full"`);
    expect(html).toContain(`style="background-image: url('./assets/photo.webp?v=${photo}')"`);
    expect(html).toContain(`.hero { background: url("./assets/photo.webp?v=${photo}"); }`);
    expect(built("notes/index.html")).toContain(`src="../assets/photo.webp?v=${photo}"`);
  });

  it("leaves pages, external URLs and anything already queried as written", () => {
    const html = built("index.html");
    for (const ref of [
      `href="./notes/"`,
      `href="./notes/index.html"`,
      `href="https://example.com/photo.webp"`,
      `href="//example.com/photo.webp"`,
      `href="mailto:someone@example.com"`,
      `href="#top"`,
      `href="./assets/missing.pdf"`,
      `src="./assets/photo.webp?w=2"`,
      `src="data:image/gif;base64,R0lGODlhAQABAAAAACw="`,
    ]) {
      expect(html).toContain(ref);
    }
  });
});
