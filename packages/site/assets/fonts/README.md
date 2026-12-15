# Vendored fonts

The five families the pages set in, served from the site itself rather than
Google Fonts so that a page view sends the reader's IP address to no third
party. [`../styles.css`](../styles.css) declares them.

| File                          | Family         | Used as     |
| ----------------------------- | -------------- | ----------- |
| `source-serif-4.woff2`        | Source Serif 4 | `--serif`   |
| `source-serif-4-italic.woff2` | Source Serif 4 | `--serif`   |
| `fraunces-italic.woff2`       | Fraunces       | `--display` |
| `inter.woff2`                 | Inter          | `--ui`      |
| `jetbrains-mono.woff2`        | JetBrains Mono | `--mono`    |
| `caveat.woff2`                | Caveat         | `--hand`    |

Each is a variable font, so one file covers every weight its `@font-face`
range declares. The two Source Serif 4 files also carry the optical-size axis,
which `font-optical-sizing: auto` (the browser default) follows.

The Open Graph card renderer needs static TrueType instead, and keeps its own
copies in [`../../scripts/fonts/`](../../scripts/fonts/README.md).

## Provenance

Google Fonts' `latin` subset, fetched from the `css2` endpoint with this query:

```text
https://fonts.googleapis.com/css2?family=Caveat:wght@500;700&family=Fraunces:ital,opsz,wght@1,9..144,800;1,9..144,900&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;700&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400&display=swap
```

To refresh, request that URL with a browser user-agent and download the `woff2`
each `latin` block points at (Caveat `v23`, Fraunces `v40`, Inter `v21`,
JetBrains Mono `v24`, Source Serif 4 `v15` when these were taken).

## Coverage

`latin` covers U+0000–00FF plus the common typographic punctuation (curly
quotes, dashes, ellipsis, `€`, `™`). Every character the built pages set falls
inside it, except `→` and `❌`, which are in no Google subset at all and fall
back to a system font, as they did when the fonts came from Google. Only
`latin` is vendored, so letters from `latin-ext` (`ő`, `ł`, `ș`) would fall back
too.

## Licence

All five are SIL Open Font License 1.1. See [`OFL.txt`](OFL.txt), which carries
each family's copyright notice. The licence has to accompany the files because
this repository redistributes them.
