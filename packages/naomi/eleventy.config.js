import process from "node:process";
import assetVersions from "@jasonduffett-net/asset-versions";
import consent from "@jasonduffett-net/consent";

export default function (eleventyConfig) {
  eleventyConfig.amendLibrary("md", (md) => {
    md.set({ typographer: true });
    md.enable(["replacements", "smartquotes"]);
  });

  // Copies assets/ and static/ and versions links to them: README "Asset versioning".
  // static/ is served at the site root (e.g. the IndexNow domain-ownership
  // key), mirroring the parent site.
  eleventyConfig.addPlugin(assetVersions, { passthrough: { assets: "/assets/", static: "/" } });

  // The consent banner's script and the analytics loader it gates.
  eleventyConfig.addPlugin(consent);

  eleventyConfig.addGlobalData("currentYear", () => new Date().getFullYear());
  // Distinct GA4 property from the main site and from Clara's subsite — its own
  // measurement ID, injected at build time from NAOMI_GA_MEASUREMENT_ID. Unset
  // disables analytics (and the consent banner) entirely, exactly as on the
  // parent site.
  eleventyConfig.addGlobalData("analytics", () => ({
    measurementId: process.env.NAOMI_GA_MEASUREMENT_ID || null,
  }));
  eleventyConfig.addGlobalData("build", () => ({
    sha: process.env.GITHUB_SHA || "dev",
  }));

  // The bare host of an absolute URL, for print, where a scheme is noise and
  // nothing is clickable. Parsed rather than string-trimmed so a trailing
  // slash, a port or an http:// preview origin cannot end up on the sheet.
  eleventyConfig.addFilter("host", (url) => new URL(url).host);

  return {
    dir: {
      input: "content",
      output: "dist",
      includes: "../_includes",
      data: "../_data",
    },
    templateFormats: ["njk", "md", "html"],
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
  };
}
