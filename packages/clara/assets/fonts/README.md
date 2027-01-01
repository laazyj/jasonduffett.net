# Vendored fonts

The three families the pages set in, declared in
[`../styles.css`](../styles.css). Served from the site itself rather than Google
Fonts, so a page view sends the reader's IP address to no third party.

| File                   | Family         | Used as     |
| ---------------------- | -------------- | ----------- |
| `fredoka.woff2`        | Fredoka        | `--ui`      |
| `caveat.woff2`         | Caveat         | `--hand`    |
| `dancing-script.woff2` | Dancing Script | `--display` |

Each is a variable font, so one file covers every weight its `@font-face`
range declares.

## Provenance

Google Fonts' `latin` subset, fetched from the `css2` endpoint with this query:

```text
https://fonts.googleapis.com/css2?family=Caveat:wght@400;500&family=Dancing+Script:wght@600;700&family=Fredoka:wght@400;500;600;700&display=swap
```

To refresh, request that URL with a browser user-agent and download the `woff2`
each `latin` block points at (Caveat `v23`, Dancing Script `v29`, Fredoka `v17`
when these were taken).

## Coverage

`latin` covers every character the pages set except `←` and `♥`, which are in no
Google subset and fall back to a system font, as they did when the fonts came
from Google.

## Licence

All three are SIL Open Font License 1.1. See [`OFL.txt`](OFL.txt), which carries
each family's copyright notice. The licence has to accompany the files because
this repository redistributes them.
