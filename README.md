# jasonduffett.net

[![Built with ComposureCDK](https://img.shields.io/badge/built%20with-ComposureCDK-0f0d0c?labelColor=b85416)](https://github.com/laazyj/composureCDK)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Content: CC BY 4.0](https://img.shields.io/badge/content-CC%20BY%204.0-lightgrey.svg)](LICENSE-content.md)
[![Clara content: All rights reserved](https://img.shields.io/badge/clara-all%20rights%20reserved-b85416.svg)](LICENSE-clara.md)

[![jasonduffett.net homepage](screenshots/home.png)](https://jasonduffett.net)

Monorepo for [jasonduffett.net](https://jasonduffett.net) — the blog itself
plus the AWS infrastructure that hosts it.

This repo doubles as a **working example of [composureCDK](https://github.com/laazyj/composureCDK)**:
a multi-region, multi-stack system composed declaratively from
independent builders. If you're here to see what composureCDK looks like in
production for a small static site, start at
[`packages/cdk/README.md`](packages/cdk/README.md) and
[`packages/cdk/src/system.ts`](packages/cdk/src/system.ts).

This is a personal project and is **not accepting external contributions**. Feel free to
fork, adapt, or open issues with questions about the composureCDK patterns.
Security issues: see [`SECURITY.md`](SECURITY.md).

## Packages

- `packages/cdk` — AWS CDK app managing the domain, DNS, and site hosting (CloudFront + S3).
- `packages/site` — Eleventy-built blog and landing site.
- `packages/clara` — Eleventy subsite at [clara.jasonduffett.net](https://clara.jasonduffett.net).
- `packages/naomi` — Eleventy subsite at [naomi.jasonduffett.net](https://naomi.jasonduffett.net),
  the Native AI Operational Maturity Index. See
  [`packages/naomi/README.md`](packages/naomi/README.md).
- `packages/asset-versions` — Eleventy plugin the three sites share: copies
  `assets/` and `static/` into the build, content-versions every link to
  them, and adds the `rel` filter for page-relative links. See
  [Asset versioning](#asset-versioning).
- `packages/consent` — Eleventy plugin the three sites share: the cookie consent
  script and the Google Analytics loader it gates. The choice is kept in a cookie
  set by the `/consent` endpoint in
  [`packages/cdk/src/consent-endpoint.ts`](packages/cdk/src/consent-endpoint.ts).
  Locally there's no `/consent`, so the choice stays in `localStorage`.

## Site — develop locally

Use the Node version in [`.nvmrc`](.nvmrc) (`nvm use`), then `npm install`.

```sh
npm run site:start     # hot-reload dev server at http://localhost:8080
npm run site:build     # write ./packages/site/dist
```

Posts live under `packages/site/content/tech/` or `packages/site/content/music/` as
Markdown; layout and permalink come from each directory's `*.json` data file.

Set `GA_MEASUREMENT_ID` at build time to enable Google Analytics 4 and the cookie
consent banner; leave it unset to ship the site without any analytics. See
`packages/site/.env.example`.

## Scripts

Nx orchestrates all per-package work (build/test/typecheck/clean) and caches results. The
root `npm run` scripts below delegate to Nx — prefer them over invoking workspace scripts
directly so you benefit from the task graph and cache.

Cross-cutting:

- `npm run build` — build all packages.
- `npm run typecheck` — typecheck all packages.
- `npm test` — run tests across all packages.
- `npm run clean` — remove build outputs across all packages.
- `npm run lint` / `npm run lint:fix` — ESLint (JS/TS/Markdown) and Stylelint
  (CSS) across the repo; `lint:js` / `lint:css` run each on its own.
- `npm run format` / `npm run format:check` — Prettier across the repo.
- `npm run verify` — format check, build, lint, and test (CI parity).

Site (`site:*`) and the subsites (`clara:*`, `naomi:*`):

- `npm run site:start` / `npm run site:build` / `npm run site:clean`.
- `npm run clara:start` / `npm run clara:build` / `npm run clara:clean`.
- `npm run naomi:start` / `npm run naomi:build` / `npm run naomi:clean`.

CDK (`cdk:*`) — each runs build + site build first via Nx's task graph:

- `npm run cdk:synth` — render CloudFormation for all stacks.
- `npm run cdk:diff` — preview changes for all stacks.
- `npm run cdk:deploy` — deploy every application stack (not
  `JasonDuffettNetCiOidcStack`, which is deployed by hand; see
  [CI bootstrap](#ci-bootstrap-one-time)). Review the per-stack snapshot diffs under
  `packages/cdk/test/__snapshots__/` first.
- `npm run cdk:deploy:stack -- <StackName>` — escape hatch for a single stack
  (e.g. `npm run cdk:deploy:stack -- JasonDuffettNetDnsStack`).
- `npm run cdk:test` — run cdk unit + snapshot tests.
- `npm run cdk:test:update` — regenerate snapshots after intentional infra changes.

### Stacks

```
  Cross-region edges (auto-wired by `crossRegionReferences: true`):

    DnsStack    (eu-west-2) ── DNS validation ──▶ CertStack       (us-east-1)
    CertStack   (us-east-1) ── certificate ARN ─▶ SiteStack       (eu-west-2)
    SiteStack   (eu-west-2) ── distribution id ─▶ CdnAlarmsStack  (us-east-1)

  Same-region edges (us-east-1):

    UsEast1AlertsStack ── alarm actions ──▶ CertStack, CdnAlarmsStack

  Standalone (no edges to the application stacks):

    CiOidcStack
```

The CDK app is a single top-level `compose()` routed across five CloudFormation stacks:

- **`JasonDuffettNetDnsStack`** (`eu-west-2`) — Route 53 hosted zone + all DNS records
  (A, CNAME, MX, NS, TXT). Route 53 is a global service; the region choice is cosmetic.
- **`JasonDuffettNetCertStack`** (`us-east-1`) — ACM certificate for apex + www, DNS-validated
  against the hosted zone. `us-east-1` is an AWS requirement for certificates attached to
  CloudFront.
- **`JasonDuffettNetSiteStack`** (`eu-west-2`) — S3 bucket, CloudFront distribution,
  CloudFront Functions (`www`→apex + old-URL 301s; `Cache-Control` by kind of file
  and `font/woff2` for web fonts), a response headers policy (security headers;
  `Cache-Control` for the 404 page), bucket deployment of the Eleventy output,
  apex/www alias records, and an SNS topic collecting site-region alarm
  notifications.
- **`JasonDuffettNetUsEast1AlertsStack`** (`us-east-1`) — SNS topic shared by every
  us-east-1 alarm (cert + CloudFront). Standalone with no downstream deps so any
  us-east-1 stack can target it without creating a cycle.
- **`JasonDuffettNetCdnAlarmsStack`** (`us-east-1`) — CloudFront CloudWatch alarms.
  CloudFront metrics only emit in `us-east-1`, so the alarms must live there too.
  Kept separate from the cert stack to avoid a `cdn ↔ cert` cycle (alarms read the
  distribution id from the site stack, which depends on the cert stack).

Each subsite adds four more stacks of its own, built from the shared
[`createSubsite()`](packages/cdk/src/subsite.ts) graph and named
`JasonDuffettNet<Name>{Cert,Site,CdnAlarms,UsEast1Alerts}Stack` — currently
`…Clara…` and `…Naomi…`. A subsite owns its hosted zone, certificate, bucket,
distribution, Route 53 health check and alert topics, so one subsite's deploy
can't disturb the apex or another subsite. The only shared stack is
`JasonDuffettNetDnsStack`, which holds each child zone plus the NS record
delegating the subdomain to it.

Everything about a subsite is derived from one key: `naomi` gives the domain
`naomi.jasonduffett.net`, the content at `packages/naomi/dist`, the
`JasonDuffettNetNaomi…` stack names and the `Naomi…` stack outputs. Adding one
is a new `packages/<key>` Eleventy package plus its key in `SUBSITE_KEYS` —
in [`app.ts`](packages/cdk/src/app.ts) for the infrastructure, and in
[`scripts/_lib.mjs`](packages/cdk/scripts/_lib.mjs) so the post-deploy smoke
test and IndexNow ping pick it up — and its `dist` in both jobs of
[`deploy.yml`](.github/workflows/deploy.yml).

Every stack opts in to `crossRegionReferences: true`, which lets CDK auto-generate the
SSM-parameter + custom-resource plumbing for cross-region edges (`zone → cert`,
`cdn → cdnAlarms`, `*alerts → alarmActions`). Deployment order is inferred automatically
from these references, so no `addDependency` calls are needed.

### One-off scripts

```sh
npm run site:smoke              # post-deploy smoke (homepage, feed, sitemap, sample, deep-path 404 headers + stylesheet, www→apex, Cache-Control, font MIME type)
npm run site:check-redirects    # validate live 301s match redirects.json
npm run indexnow:ping           # notify search engines of fresh content
```

CI runs all three after every deploy. They're exposed as root scripts for
ad-hoc runs.

Environment variables (each script reads its own subset; missing values fall
back to sensible defaults except where noted):

| Variable            | Used by                          | Default                    | Purpose                                                                                       |
| ------------------- | -------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------- |
| `BASE_URL`          | smoke, check-redirects, indexnow | `https://jasonduffett.net` | Origin under test.                                                                            |
| `EXPECTED_SHA`      | smoke                            | _unset_                    | If set, smoke asserts `<meta name="build-sha">` matches; CI sets this to `${{ github.sha }}`. |
| `SMOKE_RETRIES`     | smoke                            | `6`                        | Per-URL retry count for transient failures.                                                   |
| `SMOKE_RETRY_MS`    | smoke                            | `5000`                     | Delay between retries in milliseconds.                                                        |
| `SMOKE_SAMPLE`      | smoke                            | `10`                       | Number of randomly-sampled sitemap URLs to probe (`0` disables).                              |
| `SMOKE_CONCURRENCY` | smoke                            | `5`                        | Parallel HTTP fetches for the sample.                                                         |
| `CHECK_TARGET`      | check-redirects                  | _unset_                    | When `1`, also follows the redirect target and asserts it returns `200`.                      |
| `CONCURRENCY`       | check-redirects                  | `10`                       | Parallel HTTP fetches.                                                                        |
| `INDEXNOW_KEY`      | indexnow                         | **required**               | Domain-ownership key matching `packages/site/static/<key>.txt`.                               |
| `CLARA_BASE_URL`    | smoke                            | subsite origin on the apex | Clara subsite origin to probe; empty skips it.                                                |
| `NAOMI_BASE_URL`    | smoke                            | subsite origin on the apex | NAOMI subsite origin to probe; empty skips it.                                                |

`redirects.json` is committed and derived from each post's `originalUrl` frontmatter;
there is no regeneration step. Run `check:redirects` after a deploy (or against
any `BASE_URL`) to confirm CloudFront returns the expected 301s.

To target a single package or run only affected projects, use Nx directly:

```sh
npx nx run @jasonduffett-net/cdk:test   # one project, one target
npx nx affected -t build test lint       # only projects touched since main
npx nx graph                             # open the task/dependency graph
```

### Off-site requests

```sh
npm run site:offsite-requests   # build the sites, then list every request they make to another host
```

Anything a page fetches from another host on load (an image, a script, an
iframe, a stylesheet, a preconnect) shows that host the reader's IP address,
whatever they chose in the cookie banner. That's sometimes worth it, a video
thumbnail say, but it should be a decision. So the `pr` workflow builds the
PR and its base branch, compares them with
[`scripts/offsite-requests.mjs`](packages/cdk/scripts/offsite-requests.mjs)
(`--base <checkout>`), and keeps one comment on the PR listing what it adds,
what it removes and what was already there. It's a warning only and never
fails the build. It reads the built HTML and CSS, so a request a script makes
at run time, such as the consent-gated analytics tag, isn't counted.

## Asset versioning

Each site links its local files by plain path (`{{ '/assets/styles.css' | rel }}`).
The `rel` filter makes the path relative to the page, so a built site renders
under any URL prefix; the 404 page, which CloudFront serves at whatever URL was
missed, links root-absolute instead. The build appends `?v=<content hash>`,
the first 10 hex characters of the file's sha256, to every reference that
names a file in `assets/` or `static/`: `src="…"` and `href="…"` in pages,
`url()` anywhere in a page (such as a `style` attribute), and `url()` in the
stylesheets themselves. A stylesheet is hashed
after its own `url()`s are versioned, so a changed font changes the stylesheet's
URL too. The URL changes only when the file does, so the viewer-response
CloudFront Function in
[`packages/cdk/src/response-headers-function.ts`](packages/cdk/src/response-headers-function.ts)
marks every `?v=` response `public, max-age=31536000, immutable`, and a new page
never pairs with an old stylesheet.

Pages, external URLs and anything with a query or fragment are left alone, as
are the generated Open Graph cards (`/og/*.png`, written after the build and
linked by absolute URL) and the paths inside `site.webmanifest`. The plugin is
[`packages/asset-versions`](packages/asset-versions/index.js), which each site
registers in place of its passthrough copies. It finds stylesheets when the
config loads, so a `.css` file added under `--watch` needs a restart. The
post-deploy smoke test checks each homepage's stylesheet is linked with `?v=`
and served immutable.

## Deploying

Pushes to `main` deploy automatically — see [Continuous deployment](#continuous-deployment)
below. The manual flow here is the fallback for emergencies or first-time bootstrap.

The CDK app needs two settings, and synth fails, saying how to set them, if either is
missing:

- **The account to deploy to**, as the `jasonduffett.net:account` context value. Set it
  once in `~/.cdk.json`, so every cdk command gets it:

  ```json
  { "context": { "jasonduffett.net:account": "123456789012" } }
  ```

  or pass `--context jasonduffett.net:account=123456789012` after `--` on each command.
  The credentials must be for that account, so a deploy under the wrong profile fails at
  synth instead of building the system in another account. Without credentials, synth
  still works.

- **`ALERT_EMAIL`**, the address subscribed to both alarm topics.

Authenticate with the target AWS account first (e.g.
`aws sso login --profile jasonduffett.net`, then `export AWS_PROFILE=jasonduffett.net`
for the rest of the shell), then:

```sh
export ALERT_EMAIL=you@example.com
export GA_MEASUREMENT_ID=G-XXXXXXXXXX
npm run site:build   # build site content
npm run cdk:synth    # render CloudFormation
npm run cdk:diff     # preview changes
npm run cdk:deploy   # apply (application stacks)
```

After the first deploy, AWS sends one confirmation email per topic (us-east-1 and
eu-west-2). Click both confirm links — alerts only flow once the subscriptions are in
the `Confirmed` state.

Each of these builds the CDK package and the site first via Nx's task graph (cached when
inputs are unchanged). To deploy a single stack:

```sh
npm run cdk:deploy:stack -- JasonDuffettNetSiteStack
```

### Reviewing infra changes

`packages/cdk/test/system.test.ts` snapshots the synthesised CloudFormation for every
stack. Any change that affects the templates (DNS records, alarm thresholds, distribution
config) shows up in the snapshot diff in the PR. If you intend the change, regenerate
with `npm run cdk:test:update`. If you don't, you have a regression.

### First-time setup

A new AWS account needs `cdk bootstrap` run once per region the app deploys into. This
app spans two regions, so bootstrap both. `cdk bootstrap` requires either a `cdk.json` in
the working directory or an explicit `aws://ACCOUNT/REGION` env URI — the snippet below
uses the explicit form so it works from the repo root:

```sh
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
npx cdk bootstrap aws://$ACCOUNT/eu-west-2   # DNS + Site stacks
npx cdk bootstrap aws://$ACCOUNT/us-east-1   # Cert stack (CloudFront requirement)
```

## Continuous deployment

`main` auto-deploys via GitHub Actions:

- **`.github/workflows/pr.yml`** — runs on every PR: lint, format, build, test, plus
  `cdk diff` posted as a comment so infra changes are visible at review time. The
  diff builds the sites with the base commit's SHA in their `build-sha` tag, so a PR
  that doesn't change a site shows no change to its stack (as long as that base
  commit is what's deployed).
- **`.github/workflows/deploy.yml`** — runs on push to `main`, as two jobs. `build` does
  the full verify and builds the sites (with `GITHUB_SHA` baked into a
  `<meta name="build-sha">` tag), with no secrets or AWS access. `deploy` takes only the
  built sites from it, then runs `cdk deploy` of the application stacks, the post-deploy
  smoke test (`packages/cdk/scripts/smoke-test.mjs`), the redirect compatibility check
  and the IndexNow ping. A failure on any step fails the workflow; GitHub emails the repo
  owner by default.

Both workflows authenticate to AWS via OpenID Connect — there are no long-lived AWS
keys in GitHub. The OIDC provider and the CI roles are managed as a CDK stack
(`JasonDuffettNetCiOidcStack`) so the trust policies live in source control.

Dependabot PRs are reviewed by DependaBuddy, a trusted agent that merges them once its
own checks pass. Those merges deploy like any other push to `main`, with no human
approval. This is deliberate.

### CI bootstrap (one-time)

After the standard `cdk bootstrap` in [First-time setup](#first-time-setup), create the
`production` environment in GitHub (Settings → Environments → New environment), with
deployment branches limited to `main`. Add no required reviewers, or every push to `main`
waits for approval. Do this **before** deploying the OIDC stack: the deploy role trusts any
job that names this environment, and GitHub creates an unprotected one the first time a
workflow names it.

Then deploy the OIDC stack locally, with the account set as in [Deploying](#deploying):

```sh
ALERT_EMAIL=you@example.com npm run cdk:deploy:stack -- JasonDuffettNetCiOidcStack
```

The stack outputs `GitHubActionsDeployRoleArn` and `GitHubActionsDiffRoleArn`. CI never
deploys this stack (it holds CI's own trust policy), so rerun the command above by hand
whenever `packages/cdk/src/stacks/ci-oidc-stack.ts` changes. Configure GitHub:

- **Repository secrets** (Settings → Secrets and variables → Actions → Secrets):
  - `AWS_DEPLOY_ROLE_ARN` — the `GitHubActionsDeployRoleArn` stack output.
  - `AWS_DIFF_ROLE_ARN` — the `GitHubActionsDiffRoleArn` stack output.
  - `ALERT_EMAIL` — same address used for the alarm topics.
  - `INDEXNOW_KEY` — the IndexNow key (matches `packages/site/static/<key>.txt`).
- **Repository variables** (same page → Variables tab):
  - `AWS_ACCOUNT_ID` — the 12-digit account the stacks deploy to. A repository variable,
    not a `production` one, because the PR diff job doesn't use that environment.
  - `GA_MEASUREMENT_ID` — `G-XXXXXXXXXX` (public; not a secret).
  - `CLARA_GA_MEASUREMENT_ID` / `NAOMI_GA_MEASUREMENT_ID` — the subsites' own GA4
    properties. Leave either unset to ship that subsite without analytics.
- **Branch protection on `main`** (Settings → Branches): require a pull request before
  merging and require the `verify` status check to pass.

There are two roles, one per trust level, and each trusts one exact subject claim:

- `GitHubActionsDeployRole` trusts only `repo:laazyj/jasonduffett.net:environment:production`
  and may assume CDK's deploy, publishing and lookup roles. Only `deploy.yml` uses it.
  Trusting the environment rather than the `main` branch keeps out other workflows that run
  on `main` and can mint a token, such as `claude.yml` (issue and comment events run on the
  default branch).
- `GitHubActionsDiffRole` trusts only `repo:laazyj/jasonduffett.net:pull_request` and may
  assume only CDK's read-only lookup role. `pr.yml` uses it, with a template-only diff (a
  change-set diff needs the deploy role).

PR jobs run unreviewed code: the PR's own copy of `pr.yml` (so the author gate on
`cdk-diff` is not a boundary), its build, and its dependencies' install scripts. So never
give the PR subject anything that can write. Other repositories mint tokens under their
own subject, and GitHub gives fork PRs no OIDC token, so making the repository public
does not expand who can deploy. `packages/cdk/test/app.test.ts` pins both policies
exactly.

## Domain delegation

To delegate the zone to Route 53, point the domain's NS records at the
hosted-zone name servers:

1. Read the new name servers from the stack output:

   ```sh
   aws cloudformation describe-stacks \
     --stack-name JasonDuffettNetDnsStack \
     --query "Stacks[0].Outputs[?OutputKey=='NameServers'].OutputValue" \
     --output text
   ```

2. At your domain registrar, replace the existing NS records with the Route 53
   name servers from step 1.

3. Wait for propagation (a few minutes to a few hours). Verify with:

   ```sh
   dig +short NS jasonduffett.net
   ```

## Pre-commit secret scan

A husky-managed pre-commit hook runs [gitleaks](https://github.com/gitleaks/gitleaks)
against staged changes (config in [`.gitleaks.toml`](.gitleaks.toml); allowlist
covers DNS verification tokens that are public by design). `npm install` wires
the hook automatically. Install gitleaks on `PATH` to enable the scan; without
it the hook prints a notice and skips it:

```sh
brew install gitleaks    # macOS
# or download a release from https://github.com/gitleaks/gitleaks/releases
```

GitHub's server-side secret scanning + push protection runs as a second layer.
The pre-commit hook stops accidental leaks before they leave the laptop; GitHub catches
anything that slips through.

## GitHub Actions audit

[zizmor](https://docs.zizmor.sh/) audits the workflows and `dependabot.yml` for
Actions security issues (persisted checkout credentials, template injection,
over-broad permissions, Dependabot updates without a cooldown). The
[`zizmor` workflow](.github/workflows/zizmor.yml) runs it on every PR and fails
the check on any finding.

Locally, `npm run lint` runs it too (via `npm run lint:actions`, offline) if
zizmor is on `PATH`, and skips it with a note if not. Install it with:

```sh
brew install zizmor      # macOS
# or: pipx install zizmor  |  cargo install zizmor
```

Run it by hand with `zizmor .github/` (add `--offline` if you have no
`GH_TOKEN` set). A deliberate exception gets an inline
`# zizmor: ignore[<audit>]` comment on the flagged line, with a note saying why.

## License

Code (CDK app, Eleventy config, build scripts) is licensed under the
[MIT licence](LICENSE).

Blog content under `packages/site/content/` is licensed under
[CC BY 4.0](LICENSE-content.md) — with carve-outs for any embedded musical works.
See [`LICENSE-content.md`](LICENSE-content.md) for the full breakdown.

Everything on the [clara.jasonduffett.net](https://clara.jasonduffett.net) subsite —
its prose and all images — plus the hand-drawn profile sketch used as the apex
hero, is © 2025–2026 Clara Dineen-Duffett, all rights reserved. See
[`LICENSE-clara.md`](LICENSE-clara.md).

Vendored fonts keep their own SIL Open Font License 1.1 terms, recorded in an
`OFL.txt` and a README beside the files in each package's `fonts/` directory.
