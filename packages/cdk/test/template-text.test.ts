import { describe, expect, it, vi } from "vitest";

import { testApp } from "./test-app.js";

// `redirects.ts` checks the map's shape, not its characters, so a non-ASCII
// redirect reaches the viewer-request function's body. Only the app's
// `templateTextPolicy` stops it deploying (see the README's "Template text is
// ASCII-only"), so this pins that the app installs it where it sees that body.
vi.mock("../src/redirects.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/redirects.js")>();
  return {
    ...actual,
    loadRedirects: () => ({ ...actual.loadRedirects(), "/old-cafe/": "/tech/caf\u00e9/" }),
  };
});

describe("template text", () => {
  it("fails synth on a non-ASCII redirect", { timeout: 30_000 }, () => {
    expect(() => testApp().synth()).toThrow(
      /^JasonDuffettNetSiteStack\/\S+: AWS::CloudFront::Function functionCode contains U\+00E9/,
    );
  });
});
