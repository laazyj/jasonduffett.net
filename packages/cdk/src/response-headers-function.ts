import { FunctionCode, FunctionEventType } from "aws-cdk-lib/aws-cloudfront";
import type { InlineFunctionDefinition } from "@composurecdk/cloudfront";

/**
 * Builds the source for a CloudFront Function (viewer-response stage) that
 * sets response headers by kind of file: `Cache-Control`, for browsers. Nothing in S3 carries
 * cache metadata, and without it browsers guess how long to keep a file from
 * its `Last-Modified`, which can pair a new page with a stale stylesheet after
 * a deploy.
 *
 * - Content-versioned files (`?v=<hash>`): cache for a year. A change means a
 *   new URL.
 * - Pages (`/`, `/path/`, extensionless paths, `.html`, `.xml`, `.txt`,
 *   `.json`, `.webmanifest`): revalidate on each visit (a cheap 304), so a
 *   deploy shows up straight away.
 * - Everything else (fonts, images, stylesheets, PDFs): one day.
 *
 * CloudFront doesn't run viewer-response functions on error responses, so
 * this never sees the 404 page: its `Cache-Control` comes from the response
 * headers policy (`response-headers-policy.ts`).
 *
 * CloudFront's own edge caching is unaffected: it follows the cache policy,
 * and each deploy invalidates `/*`.
 *
 * **Deploy boundary:** only the string between the backticks below ships to
 * CloudFront. Everything else in this file runs at synth time.
 */
export const CACHE_CONTROL = {
  immutable: "public, max-age=31536000, immutable",
  revalidate: "public, max-age=0, must-revalidate",
  day: "public, max-age=86400",
} as const;

export function buildResponseHeadersFunctionCode(): string {
  return `
var CC = ${JSON.stringify(CACHE_CONTROL)};
var PAGE = /\\.(html|xml|txt|json|webmanifest)$/;

function handler(event) {
  var req = event.request;
  var res = event.response;
  var uri = req.uri;
  var value;

  if (req.querystring && req.querystring.v) {
    value = CC.immutable;
  } else if (uri.lastIndexOf(".") < uri.lastIndexOf("/") || PAGE.test(uri)) {
    value = CC.revalidate;
  } else {
    value = CC.day;
  }

  res.headers["cache-control"] = { value: value };
  return res;
}
`.trim();
}

/** The function's association, for a distribution's default behavior. */
export const responseHeadersFunction = (stackName: string): InlineFunctionDefinition => ({
  eventType: FunctionEventType.VIEWER_RESPONSE,
  functionName: `${stackName}-response-headers`,
  code: FunctionCode.fromInline(buildResponseHeadersFunctionCode()),
  comment: "Response headers by kind of file",
  recommendedAlarms: false,
});
