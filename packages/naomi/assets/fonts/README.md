# Vendored fonts

The four families the index sets in, as local files.
[`../styles.css`](../styles.css) declares them, and both the hosted pages and
the printable sheet load it, so neither reaches Google Fonts. For the pages,
that means a view sends the reader's IP address to no third party. For the
sheet, it means a render cannot silently fall back to Georgia and produce a
plausible-looking, wrong PDF with nothing failing.

| File                    | Family         | Used as     | Weights |
| ----------------------- | -------------- | ----------- | ------- |
| `source-serif-4.woff2`  | Source Serif 4 | `--body`    | 400–700 |
| `fraunces-italic.woff2` | Fraunces       | `--display` | 800–900 |
| `jetbrains-mono.woff2`  | JetBrains Mono | `--mono`    | 400–500 |
| `caveat.woff2`          | Caveat         | `--hand`    | 700     |

One file per family: Google serves all four as **variable** fonts, so a single
face with a weight range covers every weight the index asks for.

## Provenance

Google Fonts' `latin` subset, fetched from the `css2` endpoint with this query:

```text
https://fonts.googleapis.com/css2?family=Caveat:wght@700&family=Fraunces:ital,opsz,wght@1,9..144,800;1,9..144,900&family=JetBrains+Mono:wght@400;500&family=Source+Serif+4:wght@400;600;700&display=swap
```

To refresh, request that URL with a browser user-agent and download the `woff2`
each `latin` block points at.

## Coverage

The sheet needs 70 distinct characters, six of them non-ASCII: `©  ·  —  ↓  −`
are all in the `latin` subset. **`→` is not** — Google's `latin` range lists
U+2191 and U+2193 but not U+2192 — so Chrome falls back to a host font for that
one glyph in the corner label, and which font that is depends on the machine
the PDF was generated on.

This does not reach the reader: the fallback glyph is embedded like every other,
so the distributed PDF renders identically everywhere. It only means the same
sheet built on macOS and on Linux differs in that one arrow.

The hosted pages need nothing else outside `latin`: their only such character is
the same `→`, which falls back to a system font in the browser in the same way.

## Licence

All four are SIL Open Font License 1.1 — see [`OFL.txt`](OFL.txt), which
carries each family's copyright notice. The licence has to travel with the
files, and the PDF embeds their glyphs, which the OFL permits.
