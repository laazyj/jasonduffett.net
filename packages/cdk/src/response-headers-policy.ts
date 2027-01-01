import { type IResponseHeadersPolicyBuilder } from "@composurecdk/cloudfront";

import { CACHE_CONTROL } from "./response-headers-function.js";

/**
 * A distribution's response headers: the distribution builder's security
 * headers, plus `Cache-Control` for error responses.
 *
 * CloudFront never runs the viewer-response function on an error response
 * (an origin 403/404 or the custom 404 page), so the 404 page's
 * `Cache-Control` comes from here. On every other response the function
 * overwrites it. Setting it as S3 metadata on `404.html` instead would also
 * change CloudFront's own edge caching; a policy header doesn't.
 */
export const responseHeaders = (h: IResponseHeadersPolicyBuilder) =>
  h
    .comment("Security headers + Cache-Control for error pages")
    .customHeader("Cache-Control", CACHE_CONTROL.revalidate, false);
