import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createVersioner } from "../versioner.js";

const root = fileURLToPath(new URL("fixture/", import.meta.url));
const hash = (body) => createHash("sha256").update(body).digest("hex").slice(0, 10);
const hashOfFile = (path) => hash(readFileSync(join(root, path)));

const versioner = () => createVersioner({ root, passthrough: { assets: "/assets/", static: "/" } });

describe("versionUrl", () => {
  const { versionUrl } = versioner();
  const photo = hashOfFile("assets/photo.webp");

  it("versions a file in either passthrough dir, however the reference is written", () => {
    expect(versionUrl("./assets/photo.webp", "/")).toBe(`./assets/photo.webp?v=${photo}`);
    expect(versionUrl("../assets/photo.webp", "/notes/")).toBe(`../assets/photo.webp?v=${photo}`);
    expect(versionUrl("/assets/photo.webp", "/notes/deep/")).toBe(`/assets/photo.webp?v=${photo}`);
    expect(versionUrl("photo.webp", "/assets/styles.css")).toBe(`photo.webp?v=${photo}`);
    expect(versionUrl("/favicon.svg", "/")).toBe(
      `/favicon.svg?v=${hashOfFile("static/favicon.svg")}`,
    );
  });

  it("keeps a fragment after the version", () => {
    expect(versionUrl("./assets/photo.webp#full", "/")).toBe(`./assets/photo.webp?v=${photo}#full`);
  });

  it.each([
    ["a page", "./notes/"],
    ["a page by file", "./notes/index.html"],
    ["a directory", "./assets/fonts"],
    ["a missing file", "./assets/missing.pdf"],
    ["an external URL", "https://example.com/assets/photo.webp"],
    ["a protocol-relative URL", "//example.com/assets/photo.webp"],
    ["a data: URI", "data:image/gif;base64,R0lGODlhAQABAAAAACw="],
    ["a mailto: link", "mailto:someone@example.com"],
    ["a fragment", "#top"],
    ["a URL with a query", "./assets/photo.webp?w=2"],
    ["an empty reference", ""],
  ])("leaves %s alone", (_, ref) => {
    expect(versionUrl(ref, "/")).toBe(ref);
  });
});

describe("versionCss", () => {
  it("versions each local url(), quoted or not, against the stylesheet's own URL", () => {
    const { versionCss } = versioner();
    const font = hashOfFile("assets/fonts/a.woff2");
    const photo = hashOfFile("assets/photo.webp");
    expect(
      versionCss(
        `a { src: url("fonts/a.woff2"); b: url( 'photo.webp' ); c: url(photo.webp); }`,
        "/assets/styles.css",
      ),
    ).toBe(
      `a { src: url("fonts/a.woff2?v=${font}"); b: url( 'photo.webp?v=${photo}' ); c: url(photo.webp?v=${photo}); }`,
    );
  });

  it("leaves data: URIs, externals, fragments, queries and missing files as written", () => {
    const { versionCss } = versioner();
    const css = [
      `url("data:image/svg+xml;utf8,<svg><path d='M0 0' filter='url(fonts/a.woff2)'/></svg>")`,
      `url("https://example.com/a.woff2")`,
      `url("#mask")`,
      `url("fonts/a.woff2?pinned")`,
      `url("fonts/missing.woff2")`,
      `url()`,
    ].join(", ");
    expect(versionCss(css, "/assets/styles.css")).toBe(css);
  });
});

describe("stylesheet", () => {
  it("hashes a stylesheet after versioning its url()s, so a changed font changes its URL", () => {
    const { stylesheet, versionUrl } = versioner();
    const body = stylesheet("/assets/styles.css");
    expect(body).toContain(`url("fonts/a.woff2?v=${hashOfFile("assets/fonts/a.woff2")}")`);
    expect(body).not.toBe(readFileSync(join(root, "assets/styles.css"), "utf8"));
    expect(versionUrl("/assets/styles.css", "/")).toBe(`/assets/styles.css?v=${hash(body)}`);
  });

  it("versions an @import by the imported stylesheet's rewritten bytes", () => {
    const { stylesheet } = versioner();
    expect(stylesheet("/assets/print/print.css")).toContain(
      `@import url("../styles.css?v=${hash(stylesheet("/assets/styles.css"))}")`,
    );
  });
});
