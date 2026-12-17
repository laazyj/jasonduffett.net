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

  // Convert a root-absolute path ("/assets/x.css") into one relative to the
  // current page, so the site renders under any URL prefix without a build-time
  // pathPrefix. Mirrors the filter on the parent site.
  eleventyConfig.addFilter("rel", function (target) {
    if (typeof target !== "string" || !target.startsWith("/")) return target;
    const pageUrl =
      (this.page && this.page.url) || (this.ctx && this.ctx.page && this.ctx.page.url) || "/";
    // CloudFront serves the 404 page at whatever URL was missed, so a link
    // relative to /404.html breaks two segments down. It links root-absolute.
    if (pageUrl === "/404.html") return target;
    const depth = pageUrl.split("/").filter(Boolean).length;
    const prefix = depth === 0 ? "./" : "../".repeat(depth);
    return prefix + target.replace(/^\//, "");
  });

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
