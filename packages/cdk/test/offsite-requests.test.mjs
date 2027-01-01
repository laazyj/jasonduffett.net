import { describe, expect, it } from "vitest";

import {
  REPORT_MARKER,
  compare,
  cssRequests,
  htmlRequests,
  offsiteUrl,
  renderComparison,
  renderListing,
  scanFiles,
  servedPath,
} from "../scripts/_offsite.mjs";

const HOST = "jasonduffett.net";

describe("htmlRequests", () => {
  it("finds the attributes that fetch, by element", () => {
    const html = `
      <img src="/a.png" srcset="https://cdn.example/a-1x.png 1x, https://cdn.example/a-2x.png 2x">
      <picture><source srcset="https://cdn.example/b.webp 640w"></picture>
      <video src="https://v.example/v.mp4" poster="https://v.example/p.jpg"></video>
      <audio src="https://a.example/a.mp3"></audio>
      <script src="https://s.example/s.js"></script>
      <iframe src="https://www.youtube-nocookie.com/embed/x"></iframe>
      <object data="https://o.example/o.svg"></object>`;
    expect(htmlRequests(html)).toEqual([
      { url: "/a.png", via: "<img src>" },
      { url: "https://cdn.example/a-1x.png", via: "<img srcset>" },
      { url: "https://cdn.example/a-2x.png", via: "<img srcset>" },
      { url: "https://cdn.example/b.webp", via: "<source srcset>" },
      { url: "https://v.example/v.mp4", via: "<video src>" },
      { url: "https://v.example/p.jpg", via: "<video poster>" },
      { url: "https://a.example/a.mp3", via: "<audio src>" },
      { url: "https://s.example/s.js", via: "<script src>" },
      { url: "https://www.youtube-nocookie.com/embed/x", via: "<iframe src>" },
      { url: "https://o.example/o.svg", via: "<object data>" },
    ]);
  });

  it("counts a <link> only when its rel makes the browser fetch it", () => {
    const html = `
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X">
      <link rel="canonical" href="https://elsewhere.example/">
      <link rel="alternate" type="application/rss+xml" href="https://feeds.example/">
      <link rel="license" href="https://creativecommons.org/">`;
    expect(htmlRequests(html)).toEqual([
      { url: "https://fonts.gstatic.com", via: '<link rel="preconnect">' },
      { url: "https://fonts.googleapis.com/css2?family=X", via: '<link rel="stylesheet">' },
    ]);
  });

  it("ignores links, comments and script bodies", () => {
    const html = `
      <a href="https://example.com/"><img src="/local.png"></a>
      <!--<!-- <img src="https://commented.example/x.png"> -->
      <script>const s = '<img src="https://in-script.example/x.png">';</script >`;
    expect(htmlRequests(html)).toEqual([{ url: "/local.png", via: "<img src>" }]);
  });

  it("reads CSS in <style> blocks and style attributes", () => {
    const html = `
      <style>body { background: url("https://bg.example/b.png"); }</style>
      <div style="background-image: url(https://bg.example/d.png)"></div>`;
    expect(htmlRequests(html)).toEqual([
      { url: "https://bg.example/b.png", via: "<style> url()" },
      { url: "https://bg.example/d.png", via: "style url()" },
    ]);
  });

  it("decodes entities and isn't thrown by > inside a quoted value", () => {
    const html = `<img alt="a > b" src="https://x.example/?a=1&amp;b=2">`;
    expect(htmlRequests(html)).toEqual([{ url: "https://x.example/?a=1&b=2", via: "<img src>" }]);
  });
});

describe("cssRequests", () => {
  it("labels both @import forms as @import and other url()s as url()", () => {
    const css = `
      @import url("https://fonts.googleapis.com/css2?family=A");
      @import "https://other.example/b.css" screen;
      .x { background: url('/local.png'); }
      .y { mask: url(https://m.example/m.svg); }`;
    expect(cssRequests(css)).toEqual([
      { url: "https://fonts.googleapis.com/css2?family=A", via: "@import" },
      { url: "https://other.example/b.css", via: "@import" },
      { url: "/local.png", via: "url()" },
      { url: "https://m.example/m.svg", via: "url()" },
    ]);
  });
});

describe("offsiteUrl", () => {
  it.each([
    ["/assets/a.png", null],
    ["fonts/a.woff2", null],
    [`https://${HOST}/a.png`, null],
    ["data:image/png;base64,AAAA", null],
    ["mailto:me@example.com", null],
    ["https://other.example/a.png", "https://other.example/a.png"],
    ["//cdn.example/a.js", "https://cdn.example/a.js"],
    [`https://clara.${HOST}/a.png`, `https://clara.${HOST}/a.png`],
    ["http://i44.tinypic.com/x.jpg", "http://i44.tinypic.com/x.jpg"],
  ])("%s → %s", (reference, expected) => {
    expect(offsiteUrl(reference, HOST)).toBe(expected);
  });
});

describe("servedPath", () => {
  it.each([
    ["index.html", "/"],
    ["tech/post/index.html", "/tech/post/"],
    ["404.html", "/404.html"],
    ["assets/styles.css", "/assets/styles.css"],
  ])("%s → %s", (path, expected) => {
    expect(servedPath(path)).toBe(expected);
  });
});

describe("scanFiles", () => {
  it("keeps off-site requests only, one entry per URL across pages", () => {
    const files = [
      { path: "index.html", content: `<img src="https://x.example/a.png"><img src="/b.png">` },
      { path: "tech/post/index.html", content: `<img src="https://x.example/a.png">` },
      { path: "assets/styles.css", content: `@import url("https://fonts.example/css");` },
    ];
    expect(scanFiles(files, HOST)).toEqual([
      {
        url: "https://fonts.example/css",
        via: ["@import in CSS"],
        where: ["/assets/styles.css"],
      },
      {
        url: "https://x.example/a.png",
        via: ["<img src>"],
        where: ["/", "/tech/post/"],
      },
    ]);
  });
});

const request = (url, where = ["/"]) => ({ url, via: ["<img src>"], where });

describe("compare", () => {
  it("splits by URL into added, kept and removed", () => {
    const base = [request("https://old.example/a"), request("https://both.example/a")];
    const head = [request("https://both.example/a"), request("https://new.example/a")];
    expect(compare(head, base)).toEqual({
      added: [request("https://new.example/a")],
      kept: [request("https://both.example/a")],
      removed: [request("https://old.example/a")],
    });
  });
});

describe("renderComparison", () => {
  it("leads with what the PR adds, and says whether anything changed", () => {
    const { markdown, changed } = renderComparison([
      { key: "site", added: [request("https://i.ytimg.com/vi/x/hq.jpg")], kept: [], removed: [] },
      {
        key: "clara",
        added: [],
        kept: [request("https://k.example/a")],
        removed: [request("https://r.example/a")],
      },
    ]);
    expect(markdown.startsWith(REPORT_MARKER)).toBe(true);
    expect(markdown).toContain("## ⚠️ This PR adds 1 off-site request\n");
    expect(markdown).toContain("| `https://i.ytimg.com/vi/x/hq.jpg` | `<img src>` | `/` |");
    expect(markdown).toContain("### Removed: 1 off-site request");
    expect(markdown).toContain("<summary>Already on the base branch: 1 off-site request</summary>");
    expect(changed).toBe(true);
  });

  it("says so when the PR adds nothing", () => {
    const { markdown, changed } = renderComparison([
      { key: "site", added: [], kept: [], removed: [] },
    ]);
    expect(markdown).toContain("## ✅ This PR adds no off-site requests");
    expect(markdown).not.toContain("<details>");
    expect(changed).toBe(false);
  });

  it("escapes pipes and caps long tables", () => {
    const many = Array.from({ length: 32 }, (_, i) =>
      request(`https://x.example/${String(i).padStart(2, "0")}?a|b`),
    );
    const pages = Array.from({ length: 7 }, (_, i) => `/p${String(i)}/`);
    const { markdown } = renderComparison([
      {
        key: "site",
        added: [request("https://y.example/a", pages), ...many],
        kept: [],
        removed: [],
      },
    ]);
    expect(markdown).toContain("`https://x.example/00?a\\|b`");
    expect(markdown).toContain("| …and 3 more | | |");
    expect(markdown).toContain("`/p4/` +2 more |");
  });

  it("escapes a backslash so it can't cancel a pipe's escape and end the cell", () => {
    const { markdown } = renderComparison([
      { key: "site", added: [request("https://x.example/?q=c\\|e")], kept: [], removed: [] },
    ]);
    expect(markdown).toContain("| `https://x.example/?q=c\\\\\\|e` | `<img src>` | `/` |");
  });
});

describe("renderListing", () => {
  it("lists every request per site, or says there are none", () => {
    expect(renderListing([{ key: "site", requests: [request("https://x.example/a")] }])).toContain(
      "## 1 off-site request\n\n### site",
    );
    expect(renderListing([{ key: "site", requests: [] }])).toContain("## No off-site requests");
  });
});
