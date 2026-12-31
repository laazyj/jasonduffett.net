import { readFileSync } from "node:fs";
import { URL } from "node:url";

/*
  Eleventy plugin: `{% consentScript analytics.measurementId %}` inlines
  assets/consent.js, which runs the consent banner and loads Google Analytics
  only for a reader who has accepted. Each site keeps its own banner markup
  (partials/consent-banner.njk), as the wording and look differ.

  The choice lives in a cookie set by an HTTP response, from the /consent
  endpoint in the sites' viewer-request CloudFront Functions
  (packages/cdk/src/consent-endpoint.ts). Safari deletes localStorage, and
  cookies written through document.cookie, after 7 days of browser use without
  a visit, so a choice kept in either is asked for again. For the same reason,
  the script may delete the cookie but must never write it.

  packages/cdk/test/consent-client.test.mjs runs the script against the
  endpoint's deployed source.
*/
export default function consent(eleventyConfig) {
  const source = readFileSync(new URL("assets/consent.js", import.meta.url), "utf8").replace(
    /^\s*\/\/.*\n/gm,
    "",
  );
  eleventyConfig.addShortcode(
    "consentScript",
    (measurementId) =>
      `<script>\n${source}\nwindow.jdConsent(${JSON.stringify(measurementId)});\n</script>`,
  );
}
