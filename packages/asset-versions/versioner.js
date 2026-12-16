import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { URL } from "node:url";

/*
  Content versions for a site's files: `./assets/x.woff2` becomes
  `./assets/x.woff2?v=<first 10 hex of its sha256>`, so the URL changes only
  when the file does and the CDN can mark every `?v=` response immutable.

  `passthrough` is the site's copy map, `{ "<source dir>": "<site prefix>" }`,
  with source dirs relative to `root`. A reference is versioned only when it
  resolves to a file in one of those dirs; anything else (a page, a directory,
  a missing file, an external, protocol-relative, data: or mailto: URL, a
  fragment, a URL that already has a query) is returned unchanged.

  Stylesheets are versioned too: a `.css` file's local `url()`s are rewritten
  against its own URL first, and its hash is taken from the rewritten body, so
  a changed font changes the URL of every stylesheet that loads it.
*/

const BASE = "https://site.invalid";
// Left alone: external, data: and mailto: URLs (a scheme), protocol-relative
// URLs, fragments, and anything that already has a query.
const SKIP = /^(?:[a-z][a-z\d+.-]*:|\/\/|#)|\?/i;
// url("…"), url('…') or url(…). The quoted forms take everything up to the
// matching quote, so a data: URI holding the other quote or a ")" stays whole.
const CSS_URL = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]*))\s*\)/gi;

const hashOf = (body) => createHash("sha256").update(body).digest("hex").slice(0, 10);

export function createVersioner({ root = process.cwd(), passthrough }) {
  // Longest prefix first, so /assets/ is tried before /.
  const dirs = Object.entries(passthrough)
    .map(([dir, prefix]) => ({ dir: resolve(root, dir), prefix }))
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

  // `ref` as written in a file served at site URL `from`, with ?v= appended
  // when it names a local file.
  const versionUrl = (ref, from) => {
    const trimmed = ref.trim();
    if (!trimmed || SKIP.test(trimmed)) return ref;
    const path = trimmed.split("#", 1)[0];
    const { pathname } = new URL(path, BASE + from);
    if (pathname.endsWith("/") || pathname.endsWith(".html")) return ref;
    const file = fileAt(decodeURIComponent(pathname));
    return file ? `${path}?v=${file.hash}${trimmed.slice(path.length)}` : ref;
  };

  // Every local url() in `css`, served at site URL `from`, versioned.
  const versionCss = (css, from) =>
    css.replace(CSS_URL, (match, dq, sq, bare) => {
      const ref = dq ?? sq ?? bare;
      const versioned = versionUrl(ref, from);
      if (versioned === ref) return match;
      const at = match.lastIndexOf(ref);
      return match.slice(0, at) + versioned + match.slice(at + ref.length);
    });

  return {
    versionUrl,
    versionCss,
    // The rewritten body of the stylesheet at `sitePath`.
    stylesheet: (sitePath) => fileAt(sitePath).body,
    // Forget every hash, for a rebuild in watch mode.
    clear: () => files.clear(),
  };
}
