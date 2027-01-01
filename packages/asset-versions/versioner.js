import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";

// See index.js for what this is for.

const BASE = "https://site.invalid";
// A src/href value or a url() argument that names a file: a path ending in an
// extension, with no scheme, query or fragment, and not protocol-relative.
const HTML_REF = /(?<=\b(?:src|href)=")(?!\/\/)[^"?#:]+\.[a-z\d]+(?=")/gi;
const CSS_REF = /(?<=\burl\(["']?)(?!\/\/)[^"'?#:()]+\.[a-z\d]+(?=["']?\))/gi;

const hashOf = (body) => createHash("sha256").update(body).digest("hex").slice(0, 10);

export function createVersioner({ root = process.cwd(), passthrough }) {
  const dirs = Object.entries(passthrough)
    .map(([dir, prefix]) => {
      if (!prefix.startsWith("/") || !prefix.endsWith("/")) {
        throw new Error(`asset-versions: prefix "${prefix}" must start and end with "/"`);
      }
      return { dir: resolve(root, dir), prefix };
    })
    // Longest prefix first, so /assets/ is tried before /.
    .sort((a, b) => b.prefix.length - a.prefix.length);

  // Site path -> { hash, body? } (body for stylesheets only), or null.
  const files = new Map();

  const sourceOf = (sitePath) => {
    for (const { dir, prefix } of dirs) {
      if (!sitePath.startsWith(prefix)) continue;
      const source = join(dir, sitePath.slice(prefix.length));
      if (statSync(source, { throwIfNoEntry: false })?.isFile()) return source;
    }
    return null;
  };

  const fileAt = (sitePath) => {
    if (!files.has(sitePath)) {
      const source = sourceOf(sitePath);
      let file = null;
      if (source?.endsWith(".css")) {
        const body = versionCss(readFileSync(source, "utf8"), sitePath);
        file = { hash: hashOf(body), body };
      } else if (source) {
        file = { hash: hashOf(readFileSync(source)) };
      }
      files.set(sitePath, file);
    }
    return files.get(sitePath);
  };

  // Append ?v=<hash> to each reference `pattern` matches in `text`, resolving
  // it against `from`, the site URL of the file the reference is in.
  const version = (text, pattern, from) =>
    text.replace(pattern, (ref) => {
      if (ref.endsWith(".html")) return ref;
      const file = fileAt(decodeURIComponent(new URL(ref, BASE + from).pathname));
      return file ? `${ref}?v=${file.hash}` : ref;
    });

  const versionCss = (css, from) => version(css, CSS_REF, from);

  return {
    versionCss,
    // src/href attributes, and url()s anywhere in the page (style attributes).
    versionHtml: (html, from) => versionCss(version(html, HTML_REF, from), from),
    // The rewritten body of the stylesheet at `sitePath`.
    stylesheet: (sitePath) => fileAt(sitePath).body,
    // Forget every hash, for a rebuild in watch mode.
    clear: () => files.clear(),
  };
}
