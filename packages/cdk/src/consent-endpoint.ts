/**
 * `GET /consent?v=granted|denied`: stores the reader's cookie choice in a
 * first-party cookie, answered at the edge by each site's viewer-request
 * CloudFront Function. The client is `packages/consent`, which also explains
 * why the cookie has to come from an HTTP response.
 *
 * The cookie is host-only, so each site keeps its own choice, as each has its
 * own analytics property. It isn't HttpOnly because the client reads it, and it
 * is set only when a choice is made, so visits don't extend it.
 *
 * The custom header stops another site forging a choice: a cross-origin request
 * can't carry one without a CORS preflight, which nothing here allows.
 *
 * CloudFront doesn't run the viewer-response function on a response generated
 * here, and the response headers policy's `Cache-Control` doesn't override, so
 * `no-store` reaches the browser. Refusals are 400, not 403, because the
 * distributions map 403 to the 404 page.
 */
export const CONSENT = {
  path: "/consent",
  cookie: "jd-consent-v1",
  /** Six months (180 days), as the privacy pages say. */
  attributes: "Max-Age=15552000; Path=/; Secure; SameSite=Lax",
  /** Lower case, as CloudFront Functions see header names. */
  header: "x-consent",
  cacheControl: "no-store",
} as const;

/**
 * Source to include in a viewer-request function. Its handler starts with
 * `if (uri === CONSENT.path) return consentResponse(req);`.
 */
export const CONSENT_FUNCTION_CODE = `
var CONSENT = ${JSON.stringify(CONSENT)};

function consentResponse(req) {
  var choice = req.querystring.v && req.querystring.v.value;
  var headers = { "cache-control": { value: CONSENT.cacheControl } };
  if (!req.headers[CONSENT.header] || (choice !== "granted" && choice !== "denied")) {
    return { statusCode: 400, statusDescription: "Bad Request", headers: headers };
  }
  var cookies = {};
  cookies[CONSENT.cookie] = { value: choice, attributes: CONSENT.attributes };
  return { statusCode: 204, statusDescription: "No Content", headers: headers, cookies: cookies };
}
`.trim();
