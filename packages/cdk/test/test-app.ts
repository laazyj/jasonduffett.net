import { App } from "aws-cdk-lib";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildApp, SUBSITE_KEYS, type SubsiteKey } from "../src/app.js";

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

const fixture = (name: string) => resolve(import.meta.dirname, "fixtures", name);

/** The app as `cdk synth` builds it, with fixture content in place of the built sites. */
export const testApp = () =>
  buildApp({
    account: "111111111111",
    siteContentPath: fixture("site"),
    subsiteContentPaths: Object.fromEntries(
      SUBSITE_KEYS.map((key) => [key, fixture(key)]),
    ) as Record<SubsiteKey, string>,
    alertEmail: ALERT_EMAIL,
    context: CDK_CONTEXT,
  });

/** An empty app, for a test that builds its own stacks, under the same context. */
export const testScope = () => new App({ context: CDK_CONTEXT });
