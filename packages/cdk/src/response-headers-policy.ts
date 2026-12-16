import { Duration, type Stack } from "aws-cdk-lib";
import {
  HeadersFrameOption,
  HeadersReferrerPolicy,
  ResponseHeadersPolicy,
} from "aws-cdk-lib/aws-cloudfront";

import { CACHE_CONTROL } from "./response-headers-function.js";

/**
 * A distribution's response headers policy: the security headers, plus
 * `Cache-Control` for error responses.
 *
 * CloudFront never runs the viewer-response function on an error response
 * (an origin 403/404 or the custom 404 page), so the 404 page's
 * `Cache-Control` comes from here. On every other response the function
 * overwrites it. Setting it as S3 metadata on `404.html` instead would also
 * change CloudFront's own edge caching; a policy header doesn't.
 *
 * A behavior takes one policy and a managed one can't be extended, so this
 * repeats the managed `SECURITY_HEADERS` policy it replaces, with the same
 * values production serves today.
 */
export const createResponseHeadersPolicy = (scope: Stack) =>
  new ResponseHeadersPolicy(scope, "ResponseHeaders", {
    comment: "Security headers + Cache-Control for error pages",
    securityHeadersBehavior: {
      strictTransportSecurity: { accessControlMaxAge: Duration.days(365), override: false },
      contentTypeOptions: { override: false },
      frameOptions: { frameOption: HeadersFrameOption.SAMEORIGIN, override: false },
      referrerPolicy: {
        referrerPolicy: HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
        override: false,
      },
      xssProtection: { protection: true, modeBlock: true, override: false },
    },
    customHeadersBehavior: {
      customHeaders: [
        { header: "Cache-Control", value: CACHE_CONTROL.revalidate, override: false },
      ],
    },
  });
