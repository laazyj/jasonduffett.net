import { App } from "aws-cdk-lib";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildApp, type BuildAppOptions, SUBSITE_KEYS, type SubsiteKey } from "../src/app.js";
import { ACCOUNT_CONTEXT_KEY } from "../src/settings.js";

/**
 * `cdk.json`'s context, which the cdk CLI gives the app. Tests pass the same,
 * so a feature flag that changes the output changes it in both.
 */
const CDK_CONTEXT = (
  JSON.parse(readFileSync(resolve(import.meta.dirname, "..", "cdk.json"), "utf8")) as {
    context: Record<string, unknown>;
  }
).context;

export const ALERT_EMAIL = "alerts@example.invalid";

/** The account the test app deploys to, and whose credentials it runs with. */
const ACCOUNT = "111111111111";

const fixture = (name: string) => resolve(import.meta.dirname, "fixtures", name);

/**
 * The app as `cdk synth` builds it, with fixture content in place of the built
 * sites. `overrides` replaces any option, such as the environment.
 */
export const testApp = (overrides: Partial<BuildAppOptions> = {}) =>
  buildApp({
    env: { CDK_DEFAULT_ACCOUNT: ACCOUNT, ALERT_EMAIL },
    siteContentPath: fixture("site"),
    subsiteContentPaths: Object.fromEntries(
      SUBSITE_KEYS.map((key) => [key, fixture(key)]),
    ) as Record<SubsiteKey, string>,
    context: { ...CDK_CONTEXT, [ACCOUNT_CONTEXT_KEY]: ACCOUNT },
    ...overrides,
  });

/** An empty app, for a test that builds its own stacks, under the same context. */
export const testScope = () => new App({ context: CDK_CONTEXT });
