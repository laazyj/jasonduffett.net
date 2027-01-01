import { Duration, Fn, type Stack } from "aws-cdk-lib";
import {
  FunctionCode,
  FunctionEventType,
  PriceClass,
  ViewerProtocolPolicy,
} from "aws-cdk-lib/aws-cloudfront";
import { S3BucketOrigin } from "aws-cdk-lib/aws-cloudfront-origins";
import { Source } from "aws-cdk-lib/aws-s3-deployment";

import { at, compose, ref } from "@composurecdk/core";
import { createCertificateBuilder, type CertificateBuilderResult } from "@composurecdk/acm";
import { createBudgetBuilder } from "@composurecdk/budgets";
import {
  cloudfrontAliasTarget,
  createHealthCheckAlarmBuilder,
  createHostedZoneBuilder,
  type HealthCheckBuilderResult,
  type HostedZoneBuilderResult,
} from "@composurecdk/route53";
import { ALIAS, type RecordSpec, zoneRecords } from "@composurecdk/route53/zone";
import {
  createBucketBuilder,
  createBucketDeploymentBuilder,
  type BucketBuilderResult,
} from "@composurecdk/s3";
import {
  createCloudFrontAlarmBuilder,
  createDistributionBuilder,
  type DistributionBuilderResult,
} from "@composurecdk/cloudfront";
import { type TopicBuilderResult } from "@composurecdk/sns";
import { outputs, overrideLogicalIds } from "@composurecdk/cloudformation";

import { responseHeadersFunction } from "./response-headers-function.js";
import { createResponseHeadersPolicy } from "./response-headers-policy.js";
import { buildRedirectFunctionCode } from "./redirect-function.js";
import { loadRedirects } from "./redirects.js";
import {
  ACCESS_LOGS,
  alertTopic,
  NOT_FOUND_ERROR_RESPONSES,
  siteHealthCheck,
  topicArnOutput,
} from "./shared.js";
import { ZONE_RECORDS } from "./zone-records.js";

// Pinning the hosted zone's CFN logical ID decouples it from the construct
// path, so structural refactors (rename build id, regroup components, swap
// composurecdk versions) never force-replace the live zone. Replacing it
// would rotate the registrar-facing NS records — the one expensive thing in
// this stack. Records intentionally get path-derived IDs; recreating them is
// cheap.
const HOSTED_ZONE_LOGICAL_ID = "HostedZone";

export interface SystemStacks {
  /** Route 53 hosted zone + records. Region is cosmetic — Route 53 is global. */
  readonly dnsStack: Stack;
  /** SNS topic shared by every us-east-1 alarm. No downstream deps to avoid cycles. */
  readonly usEast1AlertsStack: Stack;
  /** ACM certificate. Must be `us-east-1` for CloudFront-attached certificates. */
  readonly certStack: Stack;
  /** S3 bucket, CloudFront distribution, bucket deployment, Route 53 health check, site-region alarms. */
  readonly siteStack: Stack;
  /**
   * Alarms whose underlying CloudWatch metrics emit only in `us-east-1`:
   * CloudFront distribution metrics and AWS/Route53 health-check metrics.
   */
  readonly cdnAlarmsStack: Stack;
}

export interface SystemOptions {
  /** Apex domain — e.g. `jasonduffett.net`. `www.{domain}` is computed from it. */
  readonly domain: string;
  /** Directory whose contents are uploaded to the site bucket. */
  readonly siteContentPath: string;
  /** Email address subscribed to both alarm topics. */
  readonly alertEmail: string;
}

/**
 * Wires the multi-stack system using composureCDK's `compose()` builder.
 *
 * The pattern in three parts:
 *
 *  1. **Builders block** — first arg of `compose()`. Each key is a builder
 *     (e.g. `cert`, `cdn`). Use `ref<T>("name")` to refer to another builder's
 *     result lazily; the value is resolved at build time once that builder has
 *     run, so cross-references don't need to be ordered manually.
 *  2. **Dependency block** — second arg of `compose()`. Lists which other
 *     builders each one depends on. composureCDK uses this to topologically
 *     order builds and to attach cross-stack references when a dependency
 *     lives in a different stack.
 *  3. **`.withStacks()` + `.afterBuild()`** — `withStacks()` routes each
 *     builder to a specific Stack (used here to keep the cross-region graph
 *     acyclic). `afterBuild()` runs after every builder has produced its
 *     result and is the place to register stack outputs. A logical ID is
 *     pinned on its component with `overrideLogicalIds()`, and cross-cutting
 *     wiring, such as alarm routing, is an app-wide policy in `app.ts`.
 *
 * Cross-region note: alarms can only target same-region SNS topics, and
 * CloudFront/Route53 metrics only emit in `us-east-1`. The `usEast1Alerts`
 * topic stack stands alone (no downstream deps) so every us-east-1 stack
 * can target it without creating a cycle.
 */
export function createSystem(stacks: SystemStacks, options: SystemOptions) {
  const { dnsStack, usEast1AlertsStack, certStack, siteStack, cdnAlarmsStack } = stacks;
  const { domain, siteContentPath, alertEmail } = options;
  const www = `www.${domain}`;
  const redirects = loadRedirects();

  const hostedZone = ref<HostedZoneBuilderResult>("zone").get("hostedZone");
  const bucket = ref<BucketBuilderResult>("bucket").get("bucket");
  const distribution = ref<DistributionBuilderResult>("cdn").get("distribution");
  const certificate = ref<CertificateBuilderResult>("cert").get("certificate");

  const cdnAliasTarget = cloudfrontAliasTarget(distribution);
  const aliasSpecs: readonly RecordSpec[] = [
    ALIAS("@", cdnAliasTarget),
    ALIAS("@", cdnAliasTarget, { ipv6: true }),
    ALIAS("www", cdnAliasTarget),
    ALIAS("www", cdnAliasTarget, { ipv6: true }),
  ];

  return compose(
    {
      // DNS
      // composureCDK 0.8.0 enables Route 53 DNS query logging by default, which
      // requires a us-east-1 log group; this zone is deployed in eu-west-2 and
      // had no query logging under 0.7.0. Opt out to preserve that behaviour.
      // See https://github.com/laazyj/composureCDK/issues/142 for the upstream
      // discussion on making this default region-adaptive.
      zone: overrideLogicalIds(
        createHostedZoneBuilder().zoneName(domain).queryLogging(false),
        (r) => ({
          [HOSTED_ZONE_LOGICAL_ID]: r.hostedZone,
        }),
      ),
      records: zoneRecords(ZONE_RECORDS).zone(hostedZone),
      // Routed to siteStack in withStacks() so the stack graph stays acyclic.
      aliasRecords: zoneRecords(aliasSpecs).zone(hostedZone),

      // Cert (depends on zone for DNS validation)
      cert: createCertificateBuilder()
        .domainName(domain)
        .subjectAlternativeNames([www])
        .validationZone(hostedZone),

      // One alert topic per region; see `alertTopic` in shared.ts.
      usEast1Alerts: at.relative(
        "usEast1Alerts",
        alertTopic(`${domain} us-east-1 alerts`, alertEmail),
      ),
      siteAlerts: at.relative("siteAlerts", alertTopic(`${domain} site alerts`, alertEmail)),

      // Notifies usEast1Alerts at AWS-recommended thresholds (80% actual, 100%
      // forecasted). The builder adds a budgets.amazonaws.com:Publish grant
      // to the topic's own access policy — distinct from the alarm routing
      // `app.ts` installs.
      // 6 USD covers steady-state CloudFront + Route 53 + S3 for a low-traffic
      // personal blog with healthy headroom; raise it if you add anything
      // ongoing (Lambda@Edge, larger CloudFront price class, etc.).
      budget: createBudgetBuilder()
        .budgetName(`${domain}-monthly`)
        .limit({ amount: 6, unit: "USD" })
        .withRecommendedThresholds({ sns: ref<TopicBuilderResult>("usEast1Alerts").get("topic") })
        .recommendedAlarms(false),

      // Site. Builder defaults give us versioning, RETAIN, server access logging,
      // 7-day multipart abort, and 365-day noncurrent expiration; only override
      // where the personal-blog scale wants tighter retention than the defaults.
      bucket: at.relative(
        "bucket",
        createBucketBuilder()
          .serverAccessLogs(ACCESS_LOGS)
          .lifecycleRules([{ noncurrentVersionExpiration: Duration.days(30) }]),
      ),
      cdn: at.relative(
        "cdn",
        createDistributionBuilder()
          .comment(domain)
          .domainNames([domain, www])
          .certificate(certificate)
          .defaultRootObject("index.html")
          .priceClass(PriceClass.PRICE_CLASS_100)
          .accessLogs(ACCESS_LOGS)
          .origin(bucket.map((b) => S3BucketOrigin.withOriginAccessControl(b)))
          .defaultBehavior({
            viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
            responseHeadersPolicy: createResponseHeadersPolicy(siteStack),
            functions: [
              {
                eventType: FunctionEventType.VIEWER_REQUEST,
                functionName: `${siteStack.stackName}-redirect`,
                code: FunctionCode.fromInline(buildRedirectFunctionCode(domain, redirects)),
                comment: "www->apex 301 + consent endpoint + old-URL redirect map",
                recommendedAlarms: false,
              },
              responseHeadersFunction(siteStack.stackName),
            ],
          })
          .errorResponses(NOT_FOUND_ERROR_RESPONSES)
          // CloudFront metrics only emit in us-east-1; alarms must live there too.
          .recommendedAlarms(false),
      ),
      // Only the 5xx error-rate alarm is kept. Origin latency has no data without
      // CloudFront's paid additional metrics, and the viewer-request function's
      // own alarms (switched off on the function above) would fire only on a
      // broken function, which the 5xx alarm and health check also catch.
      cdnAlarms: createCloudFrontAlarmBuilder()
        .distribution(ref<DistributionBuilderResult>("cdn"))
        .recommendedAlarms({ originLatency: false }),

      // Route 53 health check on the public apex. Health checks are global
      // resources so the construct can live in any region; we co-locate it
      // with the site for operational locality. Its alarm is built separately,
      // in cdnAlarmsStack; see `siteHealthCheck` in shared.ts.
      healthCheck: siteHealthCheck(domain),
      healthCheckAlarms: createHealthCheckAlarmBuilder().healthCheck(
        ref<HealthCheckBuilderResult>("healthCheck"),
      ),

      deploy: createBucketDeploymentBuilder()
        .sources([Source.asset(siteContentPath)])
        .destinationBucket(bucket)
        .distribution(distribution)
        .distributionPaths(["/*"])
        .prune(true),
    },
    {
      zone: [],
      records: ["zone"],
      aliasRecords: ["zone", "cdn"],
      cert: ["zone"],
      usEast1Alerts: [],
      siteAlerts: [],
      budget: ["usEast1Alerts"],
      bucket: [],
      cdn: ["bucket", "cert"],
      cdnAlarms: ["cdn"],
      healthCheck: [],
      healthCheckAlarms: ["healthCheck"],
      deploy: ["bucket", "cdn"],
    },
  )
    .withStacks({
      zone: dnsStack,
      records: dnsStack,
      aliasRecords: siteStack,
      cert: certStack,
      usEast1Alerts: usEast1AlertsStack,
      siteAlerts: siteStack,
      budget: usEast1AlertsStack,
      bucket: siteStack,
      cdn: siteStack,
      cdnAlarms: cdnAlarmsStack,
      healthCheck: siteStack,
      healthCheckAlarms: cdnAlarmsStack,
      deploy: siteStack,
    })
    .afterBuild(
      outputs({
        NameServers: {
          value: hostedZone.map((z) => Fn.join(",", z.hostedZoneNameServers ?? [])),
          description: "Set these as the NS records at the domain registrar to delegate the zone.",
          scope: "zone",
        },
        DistributionDomainName: {
          value: distribution.map((d) => d.distributionDomainName),
          description: "CloudFront distribution domain (for manual CNAME checks).",
          scope: "cdn",
        },
        SiteBucketName: {
          value: bucket.map((b) => b.bucketName),
          description: "S3 bucket backing the distribution.",
          scope: "bucket",
        },
        UsEast1AlertsTopicArn: topicArnOutput(
          "usEast1Alerts",
          "alarm notifications from every us-east-1 stack",
        ),
        SiteAlertsTopicArn: topicArnOutput("siteAlerts", "site-stack alarm notifications"),
      }),
    );
}
