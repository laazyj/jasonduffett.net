import { expect, it } from "vitest";

import { rel } from "../rel.js";

// How it composes with versioning, through a real build: plugin.test.js.

const on = (url, target) => rel.call({ page: { url } }, target);

it.each([
  ["/", "/assets/x.css", "./assets/x.css"],
  ["/", "/", "./"],
  ["/about/", "/assets/x.css", "../assets/x.css"],
  ["/tech/2024/post/", "/tech/", "../../../tech/"],
  ["/feed.xml", "/", "../"],
])("on %s, links %s as %s", (pageUrl, target, expected) => {
  expect(on(pageUrl, target)).toBe(expected);
});

it("leaves links on the 404 page root-absolute, as it is served at any URL", () => {
  expect(on("/404.html", "/assets/x.css")).toBe("/assets/x.css");
});

it.each([
  ["an external URL", "https://example.com/x"],
  ["a relative path", "x.css"],
  ["a non-string", undefined],
])("passes %s through", (_, target) => {
  expect(on("/about/", target)).toBe(target);
});

it("falls back to this.ctx.page, then to the root", () => {
  expect(rel.call({ ctx: { page: { url: "/about/" } } }, "/x.css")).toBe("../x.css");
  expect(rel.call({}, "/x.css")).toBe("./x.css");
});
