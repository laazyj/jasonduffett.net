import { type Stack } from "aws-cdk-lib";

import { outputs } from "@composurecdk/cloudformation";
import { at, compose, ref } from "@composurecdk/core";
import {
  createRoleBuilder,
  createStatementBuilder,
  githubActions,
  type RoleBuilderResult,
} from "@composurecdk/iam";

export interface CiOidcOptions {
  readonly githubOwner: string;
  readonly githubRepo: string;
  readonly cdkBootstrapQualifier?: string;
}

const DEFAULT_CDK_QUALIFIER = "hnb659fds";

/**
 * Two roles, one per trust level:
 *
 * - `GitHubActionsDeployRole` deploys. Only jobs in the `production` GitHub
 *   environment may assume it; that environment must be limited to `main`
 *   (merged, reviewed code). See the README's CI bootstrap for why.
 * - `GitHubActionsDiffRole` previews. Pull-request workflows run unreviewed code
 *   (the PR's own workflow file, build and dependency install scripts), so this
 *   role can only reach CDK's read-only lookup role: enough for a template diff,
 *   nothing that can change the account.
 *
 * Keep the PR subject off the deploy role. The `cdk-diff` job's author gate lives
 * in a workflow file the PR itself can edit, so it is not a security boundary.
 */
export function addCiOidc(stack: Stack, options: CiOidcOptions): void {
  const qualifier = options.cdkBootstrapQualifier ?? DEFAULT_CDK_QUALIFIER;
  const { githubOwner: owner, githubRepo: repo } = options;
  // Scoped to this stack's account: the app deploys into one account, and a
  // `*` account would let these roles reach any account whose bootstrap roles
  // trust this one (`cdk bootstrap --trust`). The app always names the account;
  // in a stack without one, `stack.account` resolves to `AWS::AccountId`.
  const bootstrapRole = (kind: string) =>
    `arn:aws:iam::${stack.account}:role/cdk-${qualifier}-${kind}-role-*`;

  // Don't rename this id: it would replace the account-singleton OIDC provider.
  const { provider } = githubActions.provider().build(stack, "GithubOidcProvider");

  // The subject claims scope each role to this exact repo. Other repos mint
  // tokens under their own `repo:<owner>/<name>:*` namespace. Pull requests from
  // forks do run in this repo's namespace, but GitHub withholds `id-token: write`
  // from them, so they cannot mint a token at all.
  const principal = (subject: githubActions.SubjectFactory) =>
    githubActions.principal({ owner, repo, provider, subjects: [subject] });

  // `at()` pins each role's construct id, so its logical ID matches a
  // standalone build rather than gaining a `compose()` prefix. The roles have
  // fixed physical names, so a logical-ID change would fail the deploy.
  compose(
    {
      deployRole: at(
        "GitHubActionsDeployRole",
        createRoleBuilder()
          .roleName("GitHubActionsDeployRole")
          .assumedBy(principal(githubActions.Subject.environment("production")))
          .description(`GitHub Actions deploy role for ${owner}/${repo}.`)
          // The role's only direct permission is to assume CDK's bootstrap
          // roles in any region of this account. Those roles are the actual
          // permission boundary for deploys; this matches CDK's intended OIDC
          // pattern.
          .addInlinePolicyStatements("AssumeCdkBootstrapRoles", [
            createStatementBuilder()
              .allow()
              .actions(["sts:AssumeRole"])
              .resources([
                bootstrapRole("deploy"),
                bootstrapRole("file-publishing"),
                bootstrapRole("image-publishing"),
                bootstrapRole("lookup"),
              ]),
          ]),
      ),
      diffRole: at(
        "GitHubActionsDiffRole",
        createRoleBuilder()
          .roleName("GitHubActionsDiffRole")
          .assumedBy(principal(githubActions.Subject.pullRequest()))
          .description(`GitHub Actions read-only cdk diff role for ${owner}/${repo} pull requests.`)
          // Lookup role only: it is read-only (and denied kms:Decrypt), and it
          // is what a template-only `cdk diff` reads the deployed templates
          // with. Never add the deploy or publishing roles here.
          .addInlinePolicyStatements("AssumeCdkLookupRole", [
            createStatementBuilder()
              .allow()
              .actions(["sts:AssumeRole"])
              .resources([bootstrapRole("lookup")]),
          ]),
      ),
    },
    { deployRole: [], diffRole: [] },
  )
    .afterBuild(
      outputs({
        GitHubActionsDeployRoleArn: {
          value: ref<RoleBuilderResult>("deployRole")
            .get("role")
            .map((r) => r.roleArn),
          description: "Set as the GitHub Actions secret `AWS_DEPLOY_ROLE_ARN`.",
        },
        GitHubActionsDiffRoleArn: {
          value: ref<RoleBuilderResult>("diffRole")
            .get("role")
            .map((r) => r.roleArn),
          description: "Set as the GitHub Actions secret `AWS_DIFF_ROLE_ARN`.",
        },
      }),
    )
    .build(stack, "CiOidc");
}
