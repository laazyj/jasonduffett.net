import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createVersioner } from "../versioner.js";

const root = fileURLToPath(new URL("fixture/", import.meta.url));
const hash = (body) => createHash("sha256").update(body).digest("hex").slice(0, 10);
const hashOfFile = (path) => hash(readFileSync(join(root, path)));
const photo = hashOfFile("assets/photo.webp");

const versioner = () => createVersioner({ root, passthrough: { assets: "/assets/", static: "/" } });

describe("versionHtml", () => {
  const { versionHtml } = versioner();

  it("versions a src or href naming a file in either passthrough dir, however it is written", () => {
    expect(versionHtml(`<img src="./assets/photo.webp">`, "/")).toBe(
      `<img src="./assets/photo.webp?v=${photo}">`,
    );
    expect(versionHtml(`<img src="../assets/photo.webp">`, "/notes/")).toBe(
      `<img src="../assets/photo.webp?v=${photo}">`,
    );
    expect(versionHtml(`<a href="/assets/photo.webp">`, "/notes/deep/")).toBe(
      `<a href="/assets/photo.webp?v=${photo}">`,
    );
    expect(versionHtml(`<link href="/favicon.svg">`, "/")).toBe(
      `<link href="/favicon.svg?v=${hashOfFile("static/favicon.svg")}">`,
    );
  });

  it("versions url()s anywhere in the page, such as a style attribute", () => {
    expect(versionHtml(`<div style="background: url('./assets/photo.webp')">`, "/")).toBe(
      `<div style="background: url('./assets/photo.webp?v=${photo}')">`,
    );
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
    ["a fragment", "./assets/photo.webp#top"],
    ["a URL with a query", "./assets/photo.webp?w=2"],
  ])("leaves %s alone", (_, ref) => {
    const html = `<a href="${ref}">`;
    expect(versionHtml(html, "/")).toBe(html);
  });
});

describe("versionCss", () => {
  const { versionCss } = versioner();

  it("versions each local url(), quoted or not, against the stylesheet's own URL", () => {
    const font = hashOfFile("assets/fonts/a.woff2");
    expect(
      versionCss(
        `a { b: url("fonts/a.woff2"); c: url('photo.webp'); d: url(photo.webp); }`,
        "/assets/x.css",
      ),
    ).toBe(
      `a { b: url("fonts/a.woff2?v=${font}"); c: url('photo.webp?v=${photo}'); d: url(photo.webp?v=${photo}); }`,
    );
  });

  it("leaves data: URIs, externals and missing files as written", () => {
    const css = [
      `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>")`,
      `url("https://example.com/a.woff2")`,
      `url("fonts/missing.woff2")`,
    ].join(", ");
    expect(versionCss(css, "/assets/x.css")).toBe(css);
  });
});

it("hashes a stylesheet after versioning its url()s, so a changed font changes its URL", () => {
  const { stylesheet, versionHtml } = versioner();
  const body = stylesheet("/assets/styles.css");
  expect(body).toContain(`url("fonts/a.woff2?v=${hashOfFile("assets/fonts/a.woff2")}")`);
  expect(versionHtml(`<link href="/assets/styles.css">`, "/")).toBe(
    `<link href="/assets/styles.css?v=${hash(body)}">`,
  );
});

it("rejects a prefix that doesn't start and end with /", () => {
  expect(() => createVersioner({ root, passthrough: { assets: "/assets" } })).toThrow(
    /must start and end with "\/"/,
  );
});
