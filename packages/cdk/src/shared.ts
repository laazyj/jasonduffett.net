import { Duration, type Stack } from "aws-cdk-lib";
import { type ErrorResponse } from "aws-cdk-lib/aws-cloudfront";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import { HealthCheckType } from "aws-cdk-lib/aws-route53";
import { EmailSubscription } from "aws-cdk-lib/aws-sns-subscriptions";

import { type AfterBuildHook, ref } from "@composurecdk/core";
import { alarmActionsPolicy } from "@composurecdk/cloudwatch";
import { createHealthCheckBuilder } from "@composurecdk/route53";
import { type IBucketBuilder } from "@composurecdk/s3";
import { createTopicBuilder, type TopicBuilderResult } from "@composurecdk/sns";

/**
 * Pieces common to the apex `createSystem()` and every `createSubsite()`: both
 * build the same pair of alert topics, route alarms to them the same way, serve
 * the same 404 page, keep access logs for the same period, and are health-checked
 * the same way.
 */

/** The two alert topics each system builds, by component key. */
type AlertTopicKey = "usEast1Alerts" | "siteAlerts";

/**
 * An SNS topic that emails `alertEmail`. CloudWatch alarms can only target a
 * same-region topic, so each system builds one per region.
 *
 * The recommended SNS delivery-failure alarms are off: `routeAlarmActions`
 * sends every alarm in the topic's stack to the topic, so they would notify the
 * topic they monitor and a failing topic could not report itself
 * (`@composurecdk/sns` warns at synth if they are re-enabled that way).
 */
export const alertTopic = (displayName: string, alertEmail: string) =>
  createTopicBuilder()
    .displayName(displayName)
    .addSubscription("email", new EmailSubscription(alertEmail))
    .recommendedAlarms(false);

/** A stack output exposing an alert topic's ARN, for subscribing to it. */
export const topicArnOutput = (refName: AlertTopicKey, role: string) => ({
  value: ref<TopicBuilderResult>(refName)
    .get("topic")
    .map((t) => t.topicArn),
  description: `Subscribe here to receive ${role}.`,
  scope: refName,
});

/** The stacks whose alarms `routeAlarmActions` routes. */
interface AlarmStacks {
  readonly usEast1AlertsStack: Stack;
  readonly certStack: Stack;
  readonly cdnAlarmsStack: Stack;
  readonly siteStack: Stack;
}

/**
 * An `afterBuild` hook sending every alarm to its region's alert topic: the
 * us-east-1 stacks to `usEast1Alerts`, the site stack to `siteAlerts`. It routes
 * by stack rather than by alarm, so alarms added later are covered too.
 */
export const routeAlarmActions =
  ({
    usEast1AlertsStack,
    certStack,
    cdnAlarmsStack,
    siteStack,
  }: AlarmStacks): AfterBuildHook<Record<AlertTopicKey, TopicBuilderResult>> =>
  (_scope, _id, results) => {
    const usEast1Action = new SnsAction(results.usEast1Alerts.topic);
    for (const stack of [usEast1AlertsStack, certStack, cdnAlarmsStack]) {
      alarmActionsPolicy(stack, { defaults: { alarmActions: [usEast1Action] } });
    }
    alarmActionsPolicy(siteStack, {
      defaults: { alarmActions: [new SnsAction(results.siteAlerts.topic)] },
    });
  };

/**
 * Serve `/404.html` with a 404 for a missing object. S3 behind OAC answers 403
 * for a key that does not exist, so both statuses map to the page.
 */
export const NOT_FOUND_ERROR_RESPONSES: ErrorResponse[] = [403, 404].map((httpStatus) => ({
  httpStatus,
  responseHttpStatus: 404,
  responsePagePath: "/404.html",
  ttl: Duration.seconds(60),
}));

/**
 * 90 days is shorter than the package default of 731 days, but ample audit
 * runway for a personal blog and well below the threshold where stored log
 * volume meaningfully shows up against the budget alarm. For every site's S3 and
 * CloudFront logs; the privacy pages state the period.
 */
export const ACCESS_LOGS = {
  prefix: "logs/",
  configure: (sub: IBucketBuilder) => sub.lifecycleRules([{ expiration: Duration.days(90) }]),
};

/**
 * Route 53 health checkers poll from every supported region by default, each
 * region running several checkers every 30 seconds — about 1.4M requests per
 * site per month, each also a CloudFront Function execution. Three regions is
 * the minimum Route 53 accepts.
 */
export const HEALTH_CHECK_REGIONS = ["us-east-1", "us-west-2", "eu-west-1"];

/**
 * An HTTPS health check on a site's public domain. Latency measurement is a paid
 * optional feature (composureCDK defaults it on); nothing alarms on it, so it's
 * off to keep within the budget. AWS/Route53 metrics emit only in us-east-1, so
 * the recommended alarm is off here and each system re-creates it in its
 * `cdnAlarmsStack` with the standalone alarm builder.
 */
export const siteHealthCheck = (fqdn: string) =>
  createHealthCheckBuilder()
    .type(HealthCheckType.HTTPS)
    .fqdn(fqdn)
    .measureLatency(false)
    .regions(HEALTH_CHECK_REGIONS)
    .recommendedAlarms(false);
