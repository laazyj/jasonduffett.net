/*
  Finds the Chrome that renders naomi's artefacts: the printable sheet
  (build-sheet.mjs) and the link-preview card (build-og.mjs). Nothing is
  bundled; both use the Chrome already on the machine.

  `die` reports a failure and exits, in the calling script's voice.
*/
import { execFileSync, spawnSync } from "node:child_process";
import process from "node:process";

/*
  The one thing about these scripts' environment that can be missing, so it
  gets a real error rather than ENOENT from a spawn. Tell the two mistakes
  apart: an unset CHROME_PATH is "you have no Chrome", a set-but-wrong one is
  "the path you gave me is not it", and those want different fixes.
*/
const ON_PATH = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];

// Only macOS hides Chrome somewhere PATH will not find it; everywhere else
// ON_PATH is the answer.
const APP_BUNDLES =
  process.platform === "darwin"
    ? [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
      ]
    : [];

// Existing and executable is not the same as being Chrome — a stale
// CHROME_PATH pointing at any binary would otherwise fail much later, as an
// empty render. Ask for a version string and insist it looks like one.
function chromeVersion(bin) {
  const probe = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 15_000 });
  if (probe.error || probe.status !== 0) return null;
  return /\b(chrome|chromium)\b.*?\b(\d+)\./i.test(probe.stdout ?? "") ? probe.stdout.trim() : null;
}

export function resolveChrome(die) {
  const explicit = process.env.CHROME_PATH;
  if (explicit) {
    const version = chromeVersion(explicit);
    if (version) return { bin: explicit, version };
    die(
      `CHROME_PATH is set to ${explicit}, which is not a working Chrome.

` +
        `It was asked for --version and did not answer like one. Correct it, or
` +
        `unset CHROME_PATH to fall back to the usual locations.`,
    );
  }

  for (const bin of [...ON_PATH, ...APP_BUNDLES]) {
    const version = chromeVersion(bin);
    if (version) return { bin, version };
  }

  die(
    `no usable Chrome found.

` +
      `Looked for (${process.platform}):
` +
      `  $CHROME_PATH (not set)
` +
      `  ${ON_PATH.join(", ")} (not on PATH)
` +
      APP_BUNDLES.map(
        (p) => `  ${p} (not found)
`,
      ).join("") +
      `
` +
      `naomi renders its sheet and card with the Chrome you already have — nothing is bundled.
` +
      `Fix by one of:
` +
      `  - install Google Chrome           https://google.com/chrome
` +
      `  - point at an existing install    CHROME_PATH=/path/to/chrome, then re-run`,
  );
}

// Chrome's sandbox cannot start as root, which is how it tends to be run
// inside a container. Narrowed to that case rather than passed always: on a
// normal machine the sandbox should stay on.
const ROOT_FLAGS = process.getuid?.() === 0 ? ["--no-sandbox"] : [];

/** Runs headless Chrome with `flags`; throws with Chrome's stderr on failure. */
export function runHeadless(bin, flags) {
  try {
    execFileSync(bin, [...ROOT_FLAGS, "--headless", "--disable-gpu", ...flags], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 120_000,
    });
  } catch (err) {
    throw new Error(err.stderr?.toString().trim() || err.message, { cause: err });
  }
}
