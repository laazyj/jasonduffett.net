import process from "node:process";
import assetVersions from "@jasonduffett-net/asset-versions";

export default function (eleventyConfig) {
  eleventyConfig.amendLibrary("md", (md) => {
    md.set({ typographer: true });
    md.enable(["replacements", "smartquotes"]);
  });

  // Copies assets/ and static/ and versions links to them: README "Asset versioning".
  // static/ is served at the site root (e.g. the IndexNow domain-ownership
  // key), mirroring the parent site.
  eleventyConfig.addPlugin(assetVersions, { passthrough: { assets: "/assets/", static: "/" } });

  eleventyConfig.addGlobalData("currentYear", () => new Date().getFullYear());
  // Distinct GA4 property from the main site — its own measurement ID, injected
  // at build time from CLARA_GA_MEASUREMENT_ID. Unset disables analytics (and
  // the consent banner) entirely, exactly as on the parent site.
  eleventyConfig.addGlobalData("analytics", () => ({
    measurementId: process.env.CLARA_GA_MEASUREMENT_ID || null,
  }));
  eleventyConfig.addGlobalData("build", () => ({
    sha: process.env.GITHUB_SHA || "dev",
  }));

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
