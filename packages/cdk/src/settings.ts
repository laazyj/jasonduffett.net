/** Deploy settings from outside the code, checked before anything is built. */

/**
 * The context key naming the account to deploy to. It names this app, since
 * `~/.cdk.json`'s context reaches every CDK app on the machine.
 */
export const ACCOUNT_CONTEXT_KEY = "jasonduffett.net:account";

const ACCOUNT_ID = /^\d{12}$/;

export interface Settings {
  /** The account the stacks deploy to. */
  readonly account: string;
  /** The address the alert topics email. */
  readonly alertEmail: string;
}

/**
 * The settings, from `env` and the app's context. The account is the
 * {@link ACCOUNT_CONTEXT_KEY} context value. When cdk has credentials
 * (`CDK_DEFAULT_ACCOUNT`), they must be for it.
 */
export function readSettings(
  env: Readonly<Record<string, string | undefined>>,
  context: (key: string) => unknown,
): Settings {
  const account = context(ACCOUNT_CONTEXT_KEY);
  if (typeof account !== "string" || !ACCOUNT_ID.test(account)) {
    throw new Error(
      `Context "${ACCOUNT_CONTEXT_KEY}" must be the 12-digit ID of the account to deploy to, ` +
        `as a string (got ${account === undefined ? "nothing" : JSON.stringify(account)}). ` +
        `Pass \`--context ${ACCOUNT_CONTEXT_KEY}=<id>\`, or set it in ~/.cdk.json.`,
    );
  }
  const credentials = env.CDK_DEFAULT_ACCOUNT;
  if (credentials !== undefined && credentials !== account) {
    throw new Error(
      `The credentials are for account ${credentials}, but context "${ACCOUNT_CONTEXT_KEY}" ` +
        `is ${account}. Switch to the right profile, or correct the context.`,
    );
  }
  const alertEmail = env.ALERT_EMAIL;
  if (!alertEmail) {
    throw new Error("ALERT_EMAIL is required, e.g. `export ALERT_EMAIL=you@example.com`.");
  }
  return { account, alertEmail };
}
