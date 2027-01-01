import { App, Duration, RemovalPolicies, Stack } from "aws-cdk-lib";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import { type ITopic } from "aws-cdk-lib/aws-sns";
import { type IConstruct } from "constructs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { templateTextPolicy } from "@composurecdk/cloudformation";
import { alarmActionsPolicy } from "@composurecdk/cloudwatch";
import { BUILD_SCOPE, at, combine, compose, ref } from "@composurecdk/core";
import { createNsRecordBuilder, type HostedZoneBuilderResult } from "@composurecdk/route53";
import { topicPolicyConflictPolicy, type TopicBuilderResult } from "@composurecdk/sns";

import { addCiOidc } from "./stacks/ci-oidc-stack.js";
import { createSubsite, type SubsiteStacks } from "./subsite.js";
import { createSystem } from "./system.js";

/**
 * Edit-points for forking this app to a different domain or repository.
 * Everything domain- or repo-specific lives here; the rest of the code reads
 * from the values passed through `createSystem()` and `addCiOidc()`.
 *
 * `edgeRegion` is fixed to `us-east-1` because that's where ACM certificates
 * attached to CloudFront must live and where CloudFront/Route 53 metrics
 * emit. `primaryRegion` is otherwise free.
 */
const CONFIG = {
  domain: "jasonduffett.net",
  githubOwner: "laazyj",
  githubRepo: "jasonduffett.net",
  primaryRegion: "eu-west-2",
  edgeRegion: "us-east-1",
} as const;

/**
 * The id the system was first deployed under. Every construct path, and so
 * every logical id, starts with it, so it must never change, even if
 * `CONFIG.domain` does (see the composition in `buildApp`).
 */
const SYSTEM_ID = "jasonduffett.net";

/**
 * Every subsite is one key. `clara` means the domain `clara.jasonduffett.net`,
 * the content at `packages/clara/dist`, the `JasonDuffettNetClara…` stacks, the
 * `Clara…` CloudFormation outputs, and the `clara`/`claraDelegation` components
 * below — all derived, so they cannot drift apart. Adding a subsite is this row
 * plus its `packages/<key>` Eleventy package.
 */
const SUBSITE_KEYS = ["clara", "naomi"] as const;

export type SubsiteKey = (typeof SUBSITE_KEYS)[number];

/** `clara` -> `Clara`: the PascalCase form used in stack names and output keys. */
const pascal = (key: string) => key[0].toUpperCase() + key.slice(1);

export interface BuildAppOptions {
  /** AWS account ID. `undefined` produces an env-agnostic synth (cdk's default). */
  readonly account: string | undefined;
  /** Directory whose contents are uploaded to the site bucket. */
  readonly siteContentPath: string;
  /** Directory whose contents are uploaded to each subsite's bucket, by subsite key. */
  readonly subsiteContentPaths: Record<SubsiteKey, string>;
  /** Email address subscribed to both alarm topics. */
  readonly alertEmail: string;
}

/**
 * Alarm actions that notify the one topic in each alarm's own region, since an
 * alarm can only notify a topic in its region. An alarm in a region with no
 * topic fails synth rather than notify no one.
 */
export const sameRegionTopicActions = (topics: readonly ITopic[]) => {
  const actions = new Map(topics.map((topic) => [Stack.of(topic).region, new SnsAction(topic)]));
  return ({ cfn }: { cfn: IConstruct }) => {
    const region = Stack.of(cfn).region;
    const action = actions.get(region);
    if (!action) {
      throw new Error(`No alert topic for alarms in ${region}: ${cfn.node.path}`);
    }
    return [action];
  };
};

/**
 * Constructs the App + stacks but does not call `synth()`. Tests import this
 * to snapshot the same wiring CDK actually deploys.
 */
export function buildApp({
  account,
  siteContentPath,
  subsiteContentPaths,
  alertEmail,
}: BuildAppOptions): App {
  const app = new App();

  // CloudFormation stores template text as ASCII and transliterates anything
  // else to `?` at deploy time, so the deployed template never matches the
  // synthesised one and `cdk diff` reports a change on every run forever. Fail
  // synth instead.
  //
  // `functionCode` is added to the built-in registry because it is the only
  // free-text field here fed by external data: `redirects.json` is stringified
  // into the CloudFront Function body, and `redirects.ts` validates that file's
  // shape but not its character set. Registering it names the offending
  // character at synth rather than leaving it to the test sweep.
  //
  // The policy only reads top-level L1 properties, so the two nested
  // `...Config.Comment` fields stay out of reach; the "is pure ASCII" sweep in
  // `test/app.test.ts` covers those.
  templateTextPolicy(app, {
    fields: { "AWS::CloudFront::Function": ["functionCode"] },
  });

  // An SNS topic holds one access policy and each TopicPolicy replaces it
  // outright, so two policy resources on one topic silently race. Fail synth on
  // that, rather than find out when an alert never arrives.
  topicPolicyConflictPolicy(app);

  // Deleting a hosted zone, by deleting its stack or dropping it from the
  // system, would rotate the name servers the registrar or a parent zone
  // delegates to. Keep every zone, in whichever stack it lands.
  RemovalPolicies.of(app).retain({ applyToResourceTypes: ["AWS::Route53::HostedZone"] });

  // Every alarm notifies its own system's alert topic in its own region (an
  // alarm can only notify a topic in its region). The apex and each subsite
  // build their own `usEast1Alerts` and `siteAlerts`, and the refs resolve
  // against the system an alarm is built in, so each reaches its own topics.
  // Installed on the App, so an alarm in a stack added later is routed too.
  alarmActionsPolicy(app, {
    defaults: {
      alarmActions: combine(
        {
          edge: ref<TopicBuilderResult>("usEast1Alerts"),
          site: ref<TopicBuilderResult>("siteAlerts"),
        },
        ({ edge, site }) => sameRegionTopicActions([edge.topic, site.topic]),
      ),
    },
  });

  // -- Setup stacks across home region and us-east-1 where required by AWS -- //

  // Both ends of a cross-region ref must opt in, so every stack sets the flag.
  const stackProps = (region: string) => ({
    env: { account, region },
    crossRegionReferences: true,
  });

  // DNS zone
  const dnsStack = new Stack(app, "JasonDuffettNetDnsStack", {
    ...stackProps(CONFIG.primaryRegion),
    description: `DNS for ${CONFIG.domain} (Route 53 hosted zone + records).`,
  });

  // jasonduffett.net cloudFront certificate in us-east-1
  const certStack = new Stack(app, "JasonDuffettNetCertStack", {
    ...stackProps(CONFIG.edgeRegion),
    description: `ACM certificate for ${CONFIG.domain}.`,
  });

  // jasonduffett.net CDN
  const siteStack = new Stack(app, "JasonDuffettNetSiteStack", {
    ...stackProps(CONFIG.primaryRegion),
    description: `${CONFIG.domain} - static site on CloudFront + S3.`,
  });

  // Separate CDN alarms from cert stacks to avoid cycles
  const cdnAlarmsStack = new Stack(app, "JasonDuffettNetCdnAlarmsStack", {
    ...stackProps(CONFIG.edgeRegion),
    description: "CloudWatch alarms for site metrics that AWS only emits in us-east-1.",
  });

  // Dedicated topic stack for every us-east-1 has no downstream deps
  const usEast1AlertsStack = new Stack(app, "JasonDuffettNetUsEast1AlertsStack", {
    ...stackProps(CONFIG.edgeRegion),
    description: "Notification topic for us-east-1 alarms (cert + CloudFront).",
  });

  // Each subsite gets the same four stacks as the apex, named
  // `JasonDuffettNet<Name>…` and kept separate from the apex's (and from every
  // other subsite's) so one subsite's deploy can't disturb another's. Only the
  // parent `dnsStack` is shared — that is where the child zone and its NS
  // delegation record live.
  const subsiteStacks = (key: SubsiteKey): SubsiteStacks => {
    const name = pascal(key);
    const subdomain = `${key}.${CONFIG.domain}`;
    return {
      dnsStack,
      certStack: new Stack(app, `JasonDuffettNet${name}CertStack`, {
        ...stackProps(CONFIG.edgeRegion),
        description: `ACM certificate for ${subdomain}.`,
      }),
      siteStack: new Stack(app, `JasonDuffettNet${name}SiteStack`, {
        ...stackProps(CONFIG.primaryRegion),
        description: `${subdomain} - static subsite on CloudFront + S3.`,
      }),
      cdnAlarmsStack: new Stack(app, `JasonDuffettNet${name}CdnAlarmsStack`, {
        ...stackProps(CONFIG.edgeRegion),
        description: `CloudWatch alarms for ${subdomain} metrics that AWS only emits in us-east-1.`,
      }),
      usEast1AlertsStack: new Stack(app, `JasonDuffettNet${name}UsEast1AlertsStack`, {
        ...stackProps(CONFIG.edgeRegion),
        description: `Notification topic for ${subdomain} us-east-1 alarms (cert + CloudFront + health check).`,
      }),
    };
  };

  // -- Declare the system -- //

  // The apex site and each subsite are a self-contained `compose()` graph (own
  // bucket, CloudFront distribution, ACM cert, hosted zone). Rather than build
  // them independently and bridge them with a raw construct, they are nested as
  // sub-lifecycles of one outer `compose()` — `ComposedSystem` is itself a
  // `Lifecycle`, so composition is recursive. The outer graph adds one
  // `<name>Delegation` component per subsite, delegating <name>.{domain} from
  // the parent zone to that subsite's child zone.
  //
  // `compose()` builds each component with the construct id `${id}/${key}`, so
  // naively nesting the apex under the key `jduffett` would shift every apex
  // construct path (and thus every CloudFormation logical id) — replacing the
  // live apex resources. `at()` pins the apex sub-lifecycle's build id so its
  // components keep building at `jasonduffett.net/<key>` regardless of the
  // outer key. Each subsite was deployed under its own key, and `at.relative()`
  // pins that segment, so renaming a key in this map moves no resource. Both
  // the build id and the apex pin are `SYSTEM_ID`, never `CONFIG.domain`.
  const delegation = (key: SubsiteKey) =>
    createNsRecordBuilder()
      .zone(ref<{ zone: HostedZoneBuilderResult }>("jduffett").get("zone").get("hostedZone"))
      .recordName(`${key}.${CONFIG.domain}`)
      .values(
        ref<{ zone: HostedZoneBuilderResult }>(key)
          .get("zone")
          .get("hostedZone")
          .map((z) => z.hostedZoneNameServers ?? []),
      )
      .ttl(Duration.minutes(30));

  // `perSubsite("Delegation", f)` -> `{ claraDelegation: f("clara"), … }`. Each
  // subsite contributes two components — itself, keyed `<key>`, and the NS
  // record delegating its subdomain, keyed `<key>Delegation` — so the component
  // map, the dependency map and the stack routing below are each spelled once
  // and stay in step by construction.
  const perSubsite = <T>(suffix: string, build: (key: SubsiteKey) => T): Record<string, T> =>
    Object.fromEntries(SUBSITE_KEYS.map((key) => [`${key}${suffix}`, build(key)]));

  compose(
    {
      jduffett: at(
        SYSTEM_ID,
        createSystem(
          { dnsStack, usEast1AlertsStack, certStack, siteStack, cdnAlarmsStack },
          { domain: CONFIG.domain, siteContentPath, alertEmail },
        ),
      ),
      ...perSubsite("", (key) =>
        at.relative(
          key,
          createSubsite(subsiteStacks(key), {
            subdomain: `${key}.${CONFIG.domain}`,
            name: pascal(key),
            siteContentPath: subsiteContentPaths[key],
            alertEmail,
          }),
        ),
      ),
      ...perSubsite("Delegation", delegation),
    },
    {
      jduffett: [],
      ...perSubsite("", () => []),
      ...perSubsite("Delegation", (key) => ["jduffett", key]),
    },
  )
    // The apex and subsites route their own components to stacks.
    .withStacks({
      jduffett: BUILD_SCOPE,
      ...perSubsite("", () => BUILD_SCOPE),
      ...perSubsite("Delegation", () => dnsStack),
    })
    .build(app, SYSTEM_ID);

  // -- CI Support -- //

  // Standalone bootstrap stack for the CI roles. Has no edges to the
  // application stacks, and is deployed only from a workstation: it holds CI's
  // own trust policy, so the pipeline leaves it out (see the cdk `deploy`
  // script and its test).
  const ciOidcStack = new Stack(app, "JasonDuffettNetCiOidcStack", {
    ...stackProps(CONFIG.primaryRegion),
    description: `GitHub Actions OIDC provider + deploy and diff roles for ${CONFIG.githubOwner}/${CONFIG.githubRepo}.`,
  });
  addCiOidc(ciOidcStack, {
    githubOwner: CONFIG.githubOwner,
    githubRepo: CONFIG.githubRepo,
  });

  return app;
}

// Synth only when invoked as the cdk app entry. Importing from tests doesn't
// trigger synth — keeps the wiring in one file without side-effecting on import.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const alertEmail = process.env.ALERT_EMAIL;
  if (!alertEmail) {
    throw new Error("ALERT_EMAIL is required, e.g. `export ALERT_EMAIL=you@example.com`.");
  }
  buildApp({
    account: process.env.CDK_DEFAULT_ACCOUNT,
    siteContentPath: resolve(import.meta.dirname, "..", "..", "site", "dist"),
    subsiteContentPaths: Object.fromEntries(
      SUBSITE_KEYS.map((key) => [key, resolve(import.meta.dirname, "..", "..", key, "dist")]),
    ) as Record<SubsiteKey, string>,
    alertEmail,
  }).synth();
}
