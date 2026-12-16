import { readdirSync } from "node:fs";

import { createVersioner } from "./versioner.js";

/*
  Eleventy plugin: passthrough-copy each source dir to its site prefix, and
  append ?v=<content hash> (the first 10 hex of the file's sha256) to every
  reference a page or stylesheet makes to one of those files. The URL changes
  only when the file does, so the CDN can cache it for a year. See the root
  README's "Asset versioning".

    eleventyConfig.addPlugin(assetVersions, {
      passthrough: { assets: "/assets/", static: "/" },
    });

  It owns the passthrough copy, rather than reading the site's, so that one
  map decides both what is copied and where a URL's file is looked up.

  - Pages: `src="…"`/`href="…"` values and url()s anywhere in the page, each
    resolved against the page's URL. Pages (.html, pretty URLs), externals and
    anything with a query or fragment are left alone.
  - Stylesheets: each .css is left out of the copy and written by a virtual
    template instead, with its url()s versioned against its own URL. Its hash
    is of those rewritten bytes, the bytes in the output, so a changed font
    changes the stylesheet's URL too.

  Stylesheets are found when the config loads: a .css file added during
  `--watch` needs a restart.
*/
export default function assetVersions(eleventyConfig, { passthrough }) {
  const versioner = createVersioner({ passthrough });
  eleventyConfig.on("eleventy.before", versioner.clear);

  // The stylesheet templates below are 11ty.js, which a site may not enable.
  eleventyConfig.addTemplateFormats("11ty.js");
  for (const [dir, prefix] of Object.entries(passthrough)) {
    eleventyConfig.addPassthroughCopy({ [dir]: prefix }, { filter: ["**", "!**/*.css"] });

    const stylesheets = readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".css"));
    for (const file of stylesheets) {
      const sitePath = prefix + file;
      eleventyConfig.addTemplate(`_asset-versions${sitePath}.11ty.js`, {
        data: { permalink: sitePath, eleventyExcludeFromCollections: true },
        render: () => versioner.stylesheet(sitePath),
      });
    }
  }

  eleventyConfig.addTransform("asset-versions", function (content) {
    if (!this.page.outputPath?.endsWith(".html")) return content;
    return versioner.versionHtml(content, this.page.url);
  });
}
