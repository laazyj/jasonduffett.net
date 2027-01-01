import { describe, expect, it } from "vitest";

import {
  buildResponseHeadersFunctionCode,
  CACHE_CONTROL,
  FONT_TYPE,
} from "../src/response-headers-function.js";

interface Header {
  value: string;
}
interface CfResponse {
  headers: Partial<Record<string, Header>>;
}
type Handler = (event: {
  request: { uri: string; querystring: Record<string, Header> };
  response: CfResponse;
}) => CfResponse;

// Evaluate the exact source that ships to CloudFront and pull out its handler.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
const load = new Function(
  `${buildResponseHeadersFunctionCode()}\nreturn handler;`,
) as () => Handler;
const handler = load();

function respond(uri: string, v?: string) {
  return handler({
    request: { uri, querystring: v ? { v: { value: v } } : {} },
    response: { headers: {} },
  }).headers;
}

const cacheControl = (uri: string, v?: string) => respond(uri, v)["cache-control"]?.value;
const contentType = (uri: string, v?: string) => respond(uri, v)["content-type"]?.value;

describe("response headers function: Cache-Control", () => {
  it.each([
    "/",
    "/tech/",
    "/tech",
    "/tech/index.html",
    "/feed.xml",
    "/robots.txt",
    "/site.webmanifest",
    "/.well-known/tdmrep.json",
  ])("revalidates page %s on every visit", (uri) => {
    expect(cacheControl(uri)).toBe(CACHE_CONTROL.revalidate);
  });

  it("keeps content-versioned files for a year", () => {
    expect(cacheControl("/assets/styles.css", "0df208eb56")).toBe(CACHE_CONTROL.immutable);
    expect(cacheControl("/assets/fonts/inter.woff2", "36de6bf14a")).toBe(CACHE_CONTROL.immutable);
  });

  it("keeps unversioned files for a day", () => {
    expect(cacheControl("/assets/styles.css")).toBe(CACHE_CONTROL.day);
    expect(cacheControl("/assets/fonts/inter.woff2")).toBe(CACHE_CONTROL.day);
    expect(cacheControl("/assets/posts/29148252480/0.jpg")).toBe(CACHE_CONTROL.day);
    expect(cacheControl("/favicon.ico")).toBe(CACHE_CONTROL.day);
    expect(cacheControl("/downloads/naomi-v0.1.pdf")).toBe(CACHE_CONTROL.day);
  });
});

describe("response headers function: Content-Type", () => {
  it("labels web fonts font/woff2, which S3 serves as binary/octet-stream", () => {
    expect(contentType("/assets/fonts/inter.woff2")).toBe(FONT_TYPE);
    expect(contentType("/assets/fonts/inter.woff2", "36de6bf14a")).toBe(FONT_TYPE);
  });

  it("leaves other content types as S3 sent them", () => {
    expect(contentType("/assets/styles.css")).toBeUndefined();
    expect(contentType("/tech/")).toBeUndefined();
  });
});
