import { readdirSync } from "node:fs";

import { createVersioner } from "./versioner.js";

/*
  Eleventy plugin: passthrough-copy each source dir to its site prefix, and
  append ?v=<content hash> to every reference a page or stylesheet makes to one
  of those files.

    eleventyConfig.addPlugin(assetVersions, {
      passthrough: { assets: "/assets/", static: "/" },
    });

  It owns the passthrough copy, rather than reading the site's, so that one
  map decides both what is copied and where a URL's file is looked up.

  - HTML: every URL attribute (href, src, srcset, …) through Eleventy's
    htmlTransformer, plus the url()s in `style` attributes and <style> blocks,
    each resolved against the page's URL.
  - CSS: each .css file is left out of the copy and written by a virtual
    template instead, with its url()s versioned against its own URL. Its hash
    is of those rewritten bytes, which are the bytes in the output.
*/
export default function assetVersions(eleventyConfig, { passthrough }) {
  const versioner = createVersioner({ passthrough });
  eleventyConfig.on("eleventy.before", versioner.clear);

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

  eleventyConfig.htmlTransformer.addUrlTransform(
    "html",
    function (url) {
      return versioner.versionUrl(url, this.url);
    },
    { name: "asset-versions" },
  );

  eleventyConfig.htmlTransformer.addPosthtmlPlugin(
    "html",
    ({ url }) =>
      (tree) => {
        tree.walk((node) => {
          if (typeof node.attrs?.style === "string") {
            node.attrs.style = versioner.versionCss(node.attrs.style, url);
          }
          if (node.tag === "style" && Array.isArray(node.content)) {
            node.content = node.content.map((c) =>
              typeof c === "string" ? versioner.versionCss(c, url) : c,
            );
          }
          return node;
        });
      },
    { name: "asset-versions-css" },
  );
}
