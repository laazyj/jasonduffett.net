// @ts-check
import eslint from "@eslint/js";
import markdown from "@eslint/markdown";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";
import eslintConfigPrettier from "eslint-config-prettier/flat";
import composurecdk from "@composurecdk/eslint-plugin";

export default defineConfig(
  { ignores: ["**/dist/", "**/node_modules/", "**/cdk.out/", "**/coverage/"] },
  // JS/TS rules, scoped to code files so they don't run against Markdown
  // (the base configs carry no `files` key and would otherwise apply globally
  // now that the Markdown block below makes ESLint lint *.md too).
  {
    files: ["**/*.{js,mjs,cjs,ts,mts,cts}"],
    extends: [
      eslint.configs.recommended,
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            "eslint.config.mjs",
            "stylelint.config.mjs",
            "packages/*/eleventy.config.js",
            "packages/*/scripts/*.mjs",
          ],
        },
      },
    },
  },
  // composureCDK's builder/Lifecycle invariants, on app source only (they flag
  // tests and config). An application takes `recommended` alone; the other
  // tiers guard hazards of publishing a package.
  {
    files: ["packages/cdk/src/**/*.ts"],
    extends: [composurecdk.configs.recommended],
    rules: {
      "composurecdk/no-realm-bound-instanceof": [
        "error",
        { assumeNeverInstalledAsADependency: true },
      ],
    },
  },
  {
    files: ["eslint.config.mjs", "stylelint.config.mjs", "packages/*/**/*.{js,mjs,cjs}"],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: [
      "packages/*/scripts/*.mjs",
      "packages/*/eleventy.config.js",
      "packages/*/_data/**/*.js",
      "packages/*/test/**/*.js",
    ],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        fetch: "readonly",
        URL: "readonly",
        AbortSignal: "readonly",
      },
    },
  },
  // Browser-side scripts, shipped verbatim from packages/*/assets and run in
  // the page rather than in Node, so they need the DOM globals.
  {
    files: ["packages/*/assets/**/*.js"],
    languageOptions: {
      globals: {
        document: "readonly",
        window: "readonly",
        history: "readonly",
        location: "readonly",
        matchMedia: "readonly",
        localStorage: "readonly",
        fetch: "readonly",
        AbortController: "readonly",
      },
    },
  },
  // Markdown content rules. Guards the SEO/accessibility regressions that are
  // expressible at the source level: every image needs alt text, one H1 per
  // page. Posts carry YAML frontmatter, so parse it rather than treating the
  // leading `---` as a thematic break.
  //
  // Posts (content/<cat>/*.md) render via post.njk, which emits the frontmatter
  // `title` as the page <h1>, so no-multiple-h1's default — counting that title
  // as an h1 — correctly flags a stray `#` in a post body.
  {
    files: ["**/*.md"],
    plugins: { markdown },
    language: "markdown/gfm",
    languageOptions: { frontmatter: "yaml" },
    rules: {
      "markdown/require-alt-text": "error",
      "markdown/no-multiple-h1": "error",
    },
  },
  // The standalone top-level pages (404, about, privacy) render via base.njk,
  // which does NOT emit the frontmatter title as an <h1>; their single body
  // `# heading` is the real h1. Exclude the title from the h1 count for these.
  {
    files: ["packages/*/content/*.md"],
    rules: {
      "markdown/no-multiple-h1": ["error", { frontmatterTitle: "" }],
    },
  },
  eslintConfigPrettier,
);
