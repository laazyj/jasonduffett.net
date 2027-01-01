import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["*.js"],
      exclude: ["vitest.config.js"],
      reporter: ["text-summary", "html", "lcov"],

      // Floors set at the measured level rounded down to the whole percent, and
      // a ratchet rather than a target: raise them when coverage rises, never
      // lower them to make a run pass. One package-wide floor is enough for two
      // small modules.
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
