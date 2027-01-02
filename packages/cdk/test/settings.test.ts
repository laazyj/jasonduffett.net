import { describe, expect, it } from "vitest";

import { ACCOUNT_CONTEXT_KEY, readSettings } from "../src/settings.js";

const ACCOUNT = "111111111111";
const ALERT_EMAIL = "alerts@example.invalid";

const read = (
  env: Record<string, string | undefined>,
  context: Record<string, unknown> = { [ACCOUNT_CONTEXT_KEY]: ACCOUNT },
) => readSettings(env, (key) => context[key]);

describe("readSettings", () => {
  it("is the context account and ALERT_EMAIL when the credentials are for that account", () => {
    expect(read({ CDK_DEFAULT_ACCOUNT: ACCOUNT, ALERT_EMAIL })).toEqual({
      account: ACCOUNT,
      alertEmail: ALERT_EMAIL,
    });
  });

  // Without credentials nothing can deploy, so an offline synth is allowed, and
  // still names the account the stacks are for.
  it("is the context account when there are no credentials", () => {
    expect(read({ ALERT_EMAIL }).account).toBe(ACCOUNT);
  });

  it("fails when the credentials are for another account", () => {
    expect(() => read({ CDK_DEFAULT_ACCOUNT: "222222222222", ALERT_EMAIL })).toThrow(
      `The credentials are for account 222222222222, but context "${ACCOUNT_CONTEXT_KEY}" is ${ACCOUNT}.`,
    );
  });

  it("fails when the context names no account, saying how to set it", () => {
    expect(() => read({ ALERT_EMAIL }, {})).toThrow(
      `(got nothing). Pass \`--context ${ACCOUNT_CONTEXT_KEY}=<id>\`, or set it in ~/.cdk.json.`,
    );
  });

  // A number in ~/.cdk.json would lose an account ID's leading zeros.
  it.each(["11111111111", "1111111111111", "aws-account", 111111111111])(
    "fails on %j, which is not a 12-digit string",
    (account) => {
      expect(() => read({ ALERT_EMAIL }, { [ACCOUNT_CONTEXT_KEY]: account })).toThrow(
        /must be the 12-digit ID/,
      );
    },
  );

  it.each([{}, { ALERT_EMAIL: "" }])("fails when ALERT_EMAIL is unset or empty: %j", (env) => {
    expect(() => read(env)).toThrow("ALERT_EMAIL is required");
  });
});
