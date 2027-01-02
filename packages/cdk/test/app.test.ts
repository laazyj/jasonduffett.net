import { App, Stack } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import { Topic } from "aws-cdk-lib/aws-sns";
import { Construct } from "constructs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { constraints } from "@composurecdk/cloudformation";

import { buildApp, sameRegionTopicActions, type SubsiteKey } from "../src/app.js";
import { addCiOidc } from "../src/stacks/ci-oidc-stack.js";
import { CACHE_CONTROL } from "../src/response-headers-function.js";
import { HEALTH_CHECK_REGIONS } from "../src/shared.js";

const STACK_NAMES = [
  "JasonDuffettNetDnsStack",
  "JasonDuffettNetUsEast1AlertsStack",
  "JasonDuffettNetCertStack",
  "JasonDuffettNetSiteStack",
  "JasonDuffettNetCdnAlarmsStack",
  "JasonDuffettNetCiOidcStack",
  "JasonDuffettNetClaraCertStack",
  "JasonDuffettNetClaraSiteStack",
  "JasonDuffettNetClaraCdnAlarmsStack",
  "JasonDuffettNetClaraUsEast1AlertsStack",
  "JasonDuffettNetNaomiCertStack",
  "JasonDuffettNetNaomiSiteStack",
  "JasonDuffettNetNaomiCdnAlarmsStack",
  "JasonDuffettNetNaomiUsEast1AlertsStack",
] as const;

// Every subsite is built from the same `createSubsite()` graph, so the
// structural guarantees below hold for all of them — new subsites join the
// table rather than growing a parallel describe block.
const SUBSITES = [
  { key: "clara", name: "Clara", subdomain: "clara.jasonduffett.net" },
  { key: "naomi", name: "Naomi", subdomain: "naomi.jasonduffett.net" },
] as const satisfies readonly { key: SubsiteKey; name: string; subdomain: string }[];

const SITE_STACK_NAMES = [
  "JasonDuffettNetSiteStack",
  ...SUBSITES.map(({ name }) => `JasonDuffettNet${name}SiteStack` as const),
] as const;

const stackTemplate = (app: App, name: (typeof STACK_NAMES)[number]) =>
  Template.fromStack(Stack.of(app.node.findChild(name)));

describe("app synthesis", () => {
  let app: App;
  let templates: Record<(typeof STACK_NAMES)[number], unknown>;

  beforeAll(() => {
    app = buildApp({
      account: "111111111111",
      siteContentPath: resolve(import.meta.dirname, "fixtures", "site"),
      subsiteContentPaths: Object.fromEntries(
        SUBSITES.map(({ key }) => [key, resolve(import.meta.dirname, "fixtures", key)]),
      ) as Record<SubsiteKey, string>,
      alertEmail: "alerts@example.invalid",
    });
    templates = Object.fromEntries(
      STACK_NAMES.map((name) => [name, stackTemplate(app, name).toJSON()]),
    ) as typeof templates;
  });

  // One snapshot file per stack — keeps PR diffs scoped to the stacks that
  // actually changed instead of bundling them all into a single .snap file.
  // The template object is handed to the matcher directly so vitest's snapshot
  // serializer pipeline runs; CDK asset hashes are normalised to a stable
  // placeholder there (see vitest.setup.ts).
  it.each(STACK_NAMES)("%s matches snapshot", async (name) => {
    await expect(templates[name]).toMatchFileSnapshot(`./__snapshots__/${name}.snap`);
  });

  // Belt to `templateTextPolicy`'s braces (see `app.ts`): the Aspect only reads
  // top-level L1 properties, so sweep the whole rendered template for
  // characters CloudFormation would transliterate — that is what reaches the
  // nested `DistributionConfig.Comment` / `FunctionConfig.Comment` fields. Same
  // validator the Aspect applies, so the two cannot disagree about the allowed
  // set.
  it.each(STACK_NAMES)("%s is pure ASCII", (name) => {
    const rendered = JSON.stringify(templates[name]);
    expect(() => {
      constraints.validate.templateText(rendered, `${name} template`);
    }).not.toThrow();
  });

  // Functional assertions sit alongside the snapshots for two reasons. (1) A
  // snapshot diff tells you "something changed" but not whether the change is
  // safe — the assertions below pin properties that *must* hold regardless of
  // refactors. (2) They also illustrate the kinds of checks worth writing
  // against composureCDK output beyond the synth snapshot.

  describe("CI OIDC", () => {
    // Exact matches on purpose: any widening of who may assume a CI role, or of
    // what it may do, must fail here and be argued for in review, not just show
    // up as a snapshot diff.
    const GITHUB = "token.actions.githubusercontent.com";
    const lookupRole = "arn:aws:iam::111111111111:role/cdk-hnb659fds-lookup-role-*";

    let roles: Record<string, { Properties: Record<string, unknown> }>;
    let providerRef: { Ref: string };

    beforeAll(() => {
      const template = stackTemplate(app, "JasonDuffettNetCiOidcStack");
      const providers = Object.keys(template.findResources("Custom::AWSCDKOpenIdConnectProvider"));
      expect(providers).toHaveLength(1);
      providerRef = { Ref: providers[0] };
      roles = template.findResources("AWS::IAM::Role") as typeof roles;
    });

    const roleNamed = (name: string) => {
      const matches = Object.values(roles).filter((r) => r.Properties.RoleName === name);
      expect(matches).toHaveLength(1);
      return matches[0].Properties;
    };

    const trustFor = (subject: string) => ({
      Version: "2012-10-17",
      Statement: [
        {
          Action: "sts:AssumeRoleWithWebIdentity",
          Effect: "Allow",
          Principal: { Federated: providerRef },
          Condition: {
            StringEquals: { [`${GITHUB}:aud`]: "sts.amazonaws.com" },
            StringLike: { [`${GITHUB}:sub`]: [subject] },
          },
        },
      ],
    });

    const assumeOnly = (policyName: string, resource: string | string[]) => [
      {
        PolicyName: policyName,
        PolicyDocument: {
          Version: "2012-10-17",
          Statement: [{ Action: "sts:AssumeRole", Effect: "Allow", Resource: resource }],
        },
      },
    ];

    it("lets only the production environment assume the deploy role", () => {
      const role = roleNamed("GitHubActionsDeployRole");
      expect(role.AssumeRolePolicyDocument).toEqual(
        trustFor("repo:laazyj/jasonduffett.net:environment:production"),
      );
      expect(role.Policies).toEqual(
        assumeOnly("AssumeCdkBootstrapRoles", [
          "arn:aws:iam::111111111111:role/cdk-hnb659fds-deploy-role-*",
          "arn:aws:iam::111111111111:role/cdk-hnb659fds-file-publishing-role-*",
          "arn:aws:iam::111111111111:role/cdk-hnb659fds-image-publishing-role-*",
          lookupRole,
        ]),
      );
      expect(role.ManagedPolicyArns).toBeUndefined();
      expect(role.PermissionsBoundary).toBeUndefined();
    });

    it("gives pull requests only the read-only lookup role", () => {
      const role = roleNamed("GitHubActionsDiffRole");
      expect(role.AssumeRolePolicyDocument).toEqual(
        trustFor("repo:laazyj/jasonduffett.net:pull_request"),
      );
      expect(role.Policies).toEqual(assumeOnly("AssumeCdkLookupRole", lookupRole));
      expect(role.ManagedPolicyArns).toBeUndefined();
    });

    // Swept across every stack, so a federated role added anywhere in the app
    // fails here rather than only showing up as a snapshot diff.
    it("has no other role that GitHub can assume", () => {
      const federated = STACK_NAMES.flatMap((name) =>
        Object.values(stackTemplate(app, name).findResources("AWS::IAM::Role") as typeof roles)
          .filter((r) =>
            JSON.stringify(r.Properties.AssumeRolePolicyDocument).includes("Federated"),
          )
          .map((r) => `${name}/${String(r.Properties.RoleName)}`),
      );
      expect(federated.sort()).toEqual([
        "JasonDuffettNetCiOidcStack/GitHubActionsDeployRole",
        "JasonDuffettNetCiOidcStack/GitHubActionsDiffRole",
      ]);
    });

    it("attaches no separate IAM policies to the CI roles", () => {
      const template = stackTemplate(app, "JasonDuffettNetCiOidcStack");
      template.resourceCountIs("AWS::IAM::Policy", 0);
      template.resourceCountIs("AWS::IAM::ManagedPolicy", 0);
    });

    // Without an account in the env, the ARNs must still name this account
    // (via `AWS::AccountId`), never fall back to a `*` account.
    it("scopes the bootstrap-role ARNs to this account in an env-agnostic synth", () => {
      const stack = new Stack(new App(), "EnvAgnosticCiOidc");
      addCiOidc(stack, { githubOwner: "laazyj", githubRepo: "jasonduffett.net" });
      const policies = Object.values(
        Template.fromStack(stack).findResources("AWS::IAM::Role") as typeof roles,
      ).flatMap((r) => (r.Properties.Policies ?? []) as { PolicyDocument: unknown }[]);
      const rendered = JSON.stringify(policies);
      expect(rendered).toContain("cdk-hnb659fds-lookup-role-*");
      expect(rendered).toContain('{"Ref":"AWS::AccountId"}');
      expect(rendered).not.toContain("arn:aws:iam::*");
    });

    // The pipeline's role must not redeploy its own trust policy, so the cdk
    // `deploy` script (what deploy.yml runs) names every stack except this one.
    it("leaves the CI stack out of the pipeline deploy", () => {
      const pkg = JSON.parse(
        readFileSync(resolve(import.meta.dirname, "..", "package.json"), "utf8"),
      ) as { scripts: Record<string, string> };
      const [cmd, verb, ...stacks] = pkg.scripts.deploy.split(/\s+/);
      expect([cmd, verb]).toEqual(["cdk", "deploy"]);
      expect(stacks.sort()).toEqual(
        STACK_NAMES.filter((name) => name !== "JasonDuffettNetCiOidcStack").sort(),
      );
      // Every stack in the app is accounted for, so a new one can't be left out
      // of the deploy without this test noticing.
      expect(
        app.node.children
          .filter((c) => Stack.isStack(c))
          .map((s) => s.node.id)
          .sort(),
      ).toEqual([...STACK_NAMES].sort());
    });
  });

  describe("ACM certificate", () => {
    it("covers apex and www", () => {
      stackTemplate(app, "JasonDuffettNetCertStack").hasResourceProperties(
        "AWS::CertificateManager::Certificate",
        {
          DomainName: "jasonduffett.net",
          SubjectAlternativeNames: ["www.jasonduffett.net"],
        },
      );
    });
  });

  describe("budget alerts topic", () => {
    // An SNS topic has a single access policy, so a second TopicPolicy on the
    // same topic would overwrite the first. Budgets must keep its publish grant
    // on the topic's one policy, or budget alerts fail without any error.
    it("has one topic policy, granting AWS Budgets publish", () => {
      const alerts = stackTemplate(app, "JasonDuffettNetUsEast1AlertsStack");
      alerts.resourceCountIs("AWS::SNS::TopicPolicy", 1);
      alerts.hasResourceProperties("AWS::SNS::TopicPolicy", {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Sid: "AllowBudgetsPublish",
              Effect: "Allow",
              Action: "SNS:Publish",
              Principal: { Service: "budgets.amazonaws.com" },
            }),
          ]),
        },
      });
    });
  });

  describe.each(SITE_STACK_NAMES)("%s response headers policy", (name) => {
    const policyType = "AWS::CloudFront::ResponseHeadersPolicy";

    // The viewer-response function sets Cache-Control on every other response
    // but never runs on errors, so the 404 page's comes from this policy. The
    // rest are the library's default security headers. They are written out,
    // not read from the library, so a library bump that changes one fails here.
    it("adds a revalidating Cache-Control for error pages to the managed security headers", () => {
      stackTemplate(app, name).hasResourceProperties(policyType, {
        ResponseHeadersPolicyConfig: Match.objectEquals({
          Name: Match.anyValue(),
          Comment: "Security headers + Cache-Control for error pages",
          CustomHeadersConfig: {
            Items: [{ Header: "Cache-Control", Value: CACHE_CONTROL.revalidate, Override: false }],
          },
          SecurityHeadersConfig: {
            ContentTypeOptions: { Override: true },
            FrameOptions: { FrameOption: "SAMEORIGIN", Override: false },
            ReferrerPolicy: { ReferrerPolicy: "strict-origin-when-cross-origin", Override: false },
            StrictTransportSecurity: { AccessControlMaxAgeSec: 31536000, Override: false },
            XSSProtection: { Protection: true, ModeBlock: true, Override: false },
          },
        }),
      });
    });

    it("attaches the policy to the default behavior", () => {
      const template = stackTemplate(app, name);
      const policyIds = Object.keys(template.findResources(policyType));
      expect(policyIds).toHaveLength(1);
      template.hasResourceProperties("AWS::CloudFront::Distribution", {
        DistributionConfig: Match.objectLike({
          DefaultCacheBehavior: Match.objectLike({
            ResponseHeadersPolicyId: { Ref: policyIds[0] },
          }),
        }),
      });
    });
  });

  // Setting retention rules mustn't drop this default.
  it.each(SITE_STACK_NAMES)("%s aborts incomplete multipart uploads on every bucket", (name) => {
    const abort = { AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 } };
    stackTemplate(app, name).allResourcesProperties("AWS::S3::Bucket", {
      LifecycleConfiguration: { Rules: Match.arrayWith([Match.objectLike(abort)]) },
    });
  });

  // The logs hold IP addresses, and the sites' privacy pages say how long
  // they're kept. The composureCDK default is two years.
  it.each(SITE_STACK_NAMES)("%s deletes access logs after 90 days", (name) => {
    const buckets = stackTemplate(app, name).findResources("AWS::S3::Bucket") as Record<
      string,
      { Properties: { LifecycleConfiguration?: { Rules: { ExpirationInDays?: number }[] } } }
    >;
    const days = Object.values(buckets)
      .flatMap((b) => b.Properties.LifecycleConfiguration?.Rules ?? [])
      .flatMap((rule) => rule.ExpirationInDays ?? []);
    expect(days).toEqual([90, 90]); // S3 and CloudFront logs
  });

  describe("alarm routing", () => {
    type StackName = (typeof STACK_NAMES)[number];

    // The system a stack belongs to: "" for the apex, else the subsite's name.
    // Stacks are `JasonDuffettNet<Name?><Kind>Stack`; anything else fails.
    const systemOf = (name: StackName) => {
      const [, system] =
        /^JasonDuffettNet(\w*?)(Dns|Cert|Site|CdnAlarms|UsEast1Alerts|CiOidc)Stack$/.exec(name) ??
        [];
      expect(["", ...SUBSITES.map((s) => s.name)], name).toContain(system);
      return system;
    };
    const regionOf = (name: StackName) => Stack.of(app.node.findChild(name)).region;

    // Follows an alarm action to the topic it names: a `Ref` in the alarm's own
    // stack, or an `Fn::ImportValue` of another stack's export of one.
    const topicNamedBy = (
      name: StackName,
      action: { Ref?: string; "Fn::ImportValue"?: string },
    ) => {
      if (action.Ref) return `${name}/${action.Ref}`;
      for (const exporter of STACK_NAMES) {
        const outputs = stackTemplate(app, exporter).findOutputs("*", {
          Export: { Name: action["Fn::ImportValue"] },
        });
        const [output] = Object.values(outputs) as ({ Value: { Ref: string } } | undefined)[];
        if (output) return `${exporter}/${output.Value.Ref}`;
      }
      return JSON.stringify(action);
    };

    // An alarm can only notify a topic in its own region, and each system has
    // its own topic in each region it alarms in.
    it("sends every alarm to its own system's alert topic in its region", () => {
      const topics = STACK_NAMES.flatMap((name) =>
        Object.keys(stackTemplate(app, name).findResources("AWS::SNS::Topic")).map((id) => ({
          topic: `${name}/${id}`,
          region: regionOf(name),
          system: systemOf(name),
        })),
      );
      const actual: Record<string, string[]> = {};
      const expected: Record<string, string[]> = {};
      for (const name of STACK_NAMES) {
        const alarms = stackTemplate(app, name).findResources("AWS::CloudWatch::Alarm") as Record<
          string,
          { Properties: { AlarmActions?: Parameters<typeof topicNamedBy>[1][] } }
        >;
        for (const [id, alarm] of Object.entries(alarms)) {
          const actions = alarm.Properties.AlarmActions ?? [];
          actual[`${name}/${id}`] = actions.map((action) => topicNamedBy(name, action));
          expected[`${name}/${id}`] = topics
            .filter((t) => t.region === regionOf(name) && t.system === systemOf(name))
            .map((t) => t.topic);
        }
      }

      expect(Object.keys(actual).length).toBeGreaterThan(0);
      expect(actual).toEqual(expected);
    });
  });

  // Zones, buckets, topics and distributions hold data, or are depended on
  // from outside their stack (delegations, hand-confirmed email subscriptions,
  // the us-east-1 alarms). A snapshot shows them change but doesn't stop it.
  describe("construct-path safety", () => {
    it("retains every hosted zone", () => {
      const withZones = STACK_NAMES.map((name) => stackTemplate(app, name)).filter(
        (template) => Object.keys(template.findResources("AWS::Route53::HostedZone")).length > 0,
      );
      expect(withZones.length).toBeGreaterThan(0);
      for (const template of withZones) {
        template.allResources("AWS::Route53::HostedZone", {
          DeletionPolicy: "Retain",
          UpdateReplacePolicy: "Retain",
        });
      }
    });

    it("keeps the deployed logical ids of zones, buckets, topics and distributions", () => {
      const types = [
        "AWS::Route53::HostedZone",
        "AWS::S3::Bucket",
        "AWS::SNS::Topic",
        "AWS::CloudFront::Distribution",
      ];
      const ids = STACK_NAMES.flatMap((name) => {
        const template = stackTemplate(app, name);
        return types.flatMap((type) =>
          Object.keys(template.findResources(type)).map((id) => `${name}/${id}`),
        );
      }).sort();
      expect(ids).toEqual([
        "JasonDuffettNetClaraSiteStack/jasonduffettnetclarabucket844D8656",
        "JasonDuffettNetClaraSiteStack/jasonduffettnetclarabucketAccessLogsDB93A810",
        "JasonDuffettNetClaraSiteStack/jasonduffettnetclaracdn3132E454",
        "JasonDuffettNetClaraSiteStack/jasonduffettnetclaracdnAccessLogs4EAC48DE",
        "JasonDuffettNetClaraSiteStack/jasonduffettnetclarasiteAlerts1D916E4A",
        "JasonDuffettNetClaraUsEast1AlertsStack/jasonduffettnetclarausEast1Alerts3C7D3D56",
        "JasonDuffettNetDnsStack/HostedZone",
        "JasonDuffettNetDnsStack/jasonduffettnetclarazoneE81AE0A0",
        "JasonDuffettNetDnsStack/jasonduffettnetnaomizoneC7AC0F3B",
        "JasonDuffettNetNaomiSiteStack/jasonduffettnetnaomibucket13D200E7",
        "JasonDuffettNetNaomiSiteStack/jasonduffettnetnaomibucketAccessLogs11350281",
        "JasonDuffettNetNaomiSiteStack/jasonduffettnetnaomicdnAccessLogsFE4573EC",
        "JasonDuffettNetNaomiSiteStack/jasonduffettnetnaomicdnF3BA5FD7",
        "JasonDuffettNetNaomiSiteStack/jasonduffettnetnaomisiteAlerts1E1007A8",
        "JasonDuffettNetNaomiUsEast1AlertsStack/jasonduffettnetnaomiusEast1AlertsD92E9EBA",
        "JasonDuffettNetSiteStack/jasonduffettnetbucketAccessLogsB5DC331A",
        "JasonDuffettNetSiteStack/jasonduffettnetbucketBA88DBB7",
        "JasonDuffettNetSiteStack/jasonduffettnetcdn02768B87",
        "JasonDuffettNetSiteStack/jasonduffettnetcdnAccessLogsFE92CA24",
        "JasonDuffettNetSiteStack/jasonduffettnetsiteAlerts842D6C29",
        "JasonDuffettNetUsEast1AlertsStack/jasonduffettnetusEast1AlertsED7A8D43",
      ]);
    });
  });

  describe("subsite delegation", () => {
    it("gives every subsite a delegated child zone under the parent", () => {
      const dns = stackTemplate(app, "JasonDuffettNetDnsStack");
      // The parent zone plus one delegated child per subsite. Both the child
      // zone and its NS record in the parent must be present for the subdomain
      // to resolve without a manual name-server handoff.
      expect(Object.keys(dns.findResources("AWS::Route53::HostedZone")).length).toBe(
        1 + SUBSITES.length,
      );
    });
  });

  describe("cross-account delegation", () => {
    // Exact on purpose: a wrong name server takes the subdomain offline, or
    // hands it to whoever controls that server.
    it("delegates institute.jasonduffett.net to its zone's four name servers", () => {
      stackTemplate(app, "JasonDuffettNetDnsStack").hasResourceProperties(
        "AWS::Route53::RecordSet",
        {
          Type: "NS",
          Name: "institute.jasonduffett.net.",
          HostedZoneId: { Ref: "HostedZone" },
          ResourceRecords: [
            "ns-1821.awsdns-35.co.uk.",
            "ns-1412.awsdns-48.org.",
            "ns-92.awsdns-11.com.",
            "ns-870.awsdns-44.net.",
          ],
        },
      );
    });
  });

  describe.each(SUBSITES)("$subdomain subsite", ({ name, subdomain }) => {
    it("issues a dedicated certificate for the subdomain", () => {
      stackTemplate(app, `JasonDuffettNet${name}CertStack`).hasResourceProperties(
        "AWS::CertificateManager::Certificate",
        {
          DomainName: subdomain,
        },
      );
    });

    it("delegates the subdomain from the parent zone to the child zone", () => {
      stackTemplate(app, "JasonDuffettNetDnsStack").hasResourceProperties(
        "AWS::Route53::RecordSet",
        {
          Type: "NS",
          Name: `${subdomain}.`,
        },
      );
    });

    it("monitors the subdomain with a Route 53 health check", () => {
      stackTemplate(app, `JasonDuffettNet${name}SiteStack`).hasResourceProperties(
        "AWS::Route53::HealthCheck",
        {
          HealthCheckConfig: Match.objectLike({
            Type: "HTTPS",
            FullyQualifiedDomainName: subdomain,
            MeasureLatency: false,
            Regions: HEALTH_CHECK_REGIONS,
          }),
        },
      );
    });

    it("raises the cert, CloudFront and health-check alarms at apex parity", () => {
      // Cert expiry alarm lives with the cert (us-east-1).
      stackTemplate(app, `JasonDuffettNet${name}CertStack`).hasResourceProperties(
        "AWS::CloudWatch::Alarm",
        Match.objectLike({ MetricName: "DaysToExpiry", Namespace: "AWS/CertificateManager" }),
      );

      // CloudFront + health-check alarms live together in the us-east-1 alarm stack.
      const alarms = stackTemplate(app, `JasonDuffettNet${name}CdnAlarmsStack`);
      alarms.resourcePropertiesCountIs(
        "AWS::CloudWatch::Alarm",
        { Namespace: "AWS/CloudFront" },
        1,
      );
      alarms.hasResourceProperties(
        "AWS::CloudWatch::Alarm",
        Match.objectLike({ MetricName: "5xxErrorRate", Namespace: "AWS/CloudFront" }),
      );
      alarms.hasResourceProperties(
        "AWS::CloudWatch::Alarm",
        Match.objectLike({
          MetricName: "HealthCheckStatus",
          Namespace: "AWS/Route53",
        }),
      );
    });

    it("owns a dedicated alert topic with an email subscription", () => {
      const alerts = stackTemplate(app, `JasonDuffettNet${name}UsEast1AlertsStack`);
      alerts.resourceCountIs("AWS::SNS::Topic", 1);
      alerts.hasResourceProperties(
        "AWS::SNS::Subscription",
        Match.objectLike({ Protocol: "email", Endpoint: "alerts@example.invalid" }),
      );
    });

    it("serves its own content from a distribution aliased to the subdomain", () => {
      stackTemplate(app, `JasonDuffettNet${name}SiteStack`).hasResourceProperties(
        "AWS::CloudFront::Distribution",
        {
          DistributionConfig: Match.objectLike({
            Aliases: [subdomain],
            DefaultRootObject: "index.html",
          }),
        },
      );
    });
  });

  describe("budget", () => {
    it("limits monthly spend to 6 USD", () => {
      stackTemplate(app, "JasonDuffettNetUsEast1AlertsStack").hasResourceProperties(
        "AWS::Budgets::Budget",
        {
          Budget: Match.objectLike({
            BudgetLimit: { Amount: 6, Unit: "USD" },
            BudgetType: "COST",
            TimeUnit: "MONTHLY",
          }),
        },
      );
    });

    it("lets AWS Budgets publish to the alerts topic", () => {
      const template = stackTemplate(app, "JasonDuffettNetUsEast1AlertsStack");
      for (const Sid of ["AllowBudgetsPublish", "AllowPublishThroughSSLOnly"]) {
        template.hasResourceProperties("AWS::SNS::TopicPolicy", {
          PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Sid })]) },
        });
      }
    });
  });

  describe("health check", () => {
    it("polls the apex from the limited checker regions only", () => {
      stackTemplate(app, "JasonDuffettNetSiteStack").hasResourceProperties(
        "AWS::Route53::HealthCheck",
        { HealthCheckConfig: Match.objectLike({ Regions: HEALTH_CHECK_REGIONS }) },
      );
    });
  });

  describe("alert topics", () => {
    it("creates no SNS delivery-failure alarms in any stack", () => {
      for (const name of STACK_NAMES) {
        stackTemplate(app, name).resourcePropertiesCountIs(
          "AWS::CloudWatch::Alarm",
          { Namespace: "AWS/SNS" },
          0,
        );
      }
    });
  });

  describe("CDN alarms", () => {
    it("alarms on the apex 5xx error rate only", () => {
      const alarms = stackTemplate(app, "JasonDuffettNetCdnAlarmsStack");
      alarms.resourcePropertiesCountIs(
        "AWS::CloudWatch::Alarm",
        { Namespace: "AWS/CloudFront" },
        1,
      );
      alarms.hasResourceProperties("AWS::CloudWatch::Alarm", {
        MetricName: "5xxErrorRate",
        Namespace: "AWS/CloudFront",
      });
    });
  });
});

describe("sameRegionTopicActions", () => {
  const app = new App();
  const inRegion = (region: string) => new Stack(app, region, { env: { region } });
  const edge = new Topic(inRegion("us-east-1"), "Alerts");
  const site = new Topic(inRegion("eu-west-2"), "Alerts");
  const actionsFor = sameRegionTopicActions([edge, site]);
  const alarmIn = (stack: Stack) => ({ cfn: new Construct(stack, "Alarm") });

  it("notifies the topic in the alarm's region", () => {
    expect(actionsFor(alarmIn(Stack.of(site)))).toEqual([new SnsAction(site)]);
  });

  it("fails for an alarm in a region with no topic", () => {
    expect(() => actionsFor(alarmIn(inRegion("eu-west-1")))).toThrow(
      "No alert topic for alarms in eu-west-1: eu-west-1/Alarm",
    );
  });
});
