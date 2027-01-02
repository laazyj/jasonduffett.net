import { App, Stack } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import { Topic } from "aws-cdk-lib/aws-sns";
import { Construct } from "constructs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { constraints } from "@composurecdk/cloudformation";

import { pascal, sameRegionTopicActions, SUBSITE_KEYS } from "../src/app.js";
import { addCiOidc } from "../src/stacks/ci-oidc-stack.js";
import { CACHE_CONTROL } from "../src/response-headers-function.js";
import { ALERT_EMAIL, testApp, testScope } from "./test-app.js";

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

// The apex (key "") and each subsite: the infix in its stack names, its
// domain, and the names its distribution serves. Every subsite is built from
// the same `createSubsite()` graph, so the guarantees below hold for all of
// them, and the keys are the app's own, so a new subsite joins every test.
const SYSTEMS = ["", ...SUBSITE_KEYS].map((key) => {
  const name = key && pascal(key);
  const domain = key ? `${key}.jasonduffett.net` : "jasonduffett.net";
  return {
    key,
    name,
    domain,
    siteStack: `JasonDuffettNet${name}SiteStack`,
    aliases: key ? [domain] : [domain, `www.${domain}`],
  };
});
const SUBSITES = SYSTEMS.slice(1);
const SITE_STACK_NAMES = SYSTEMS.map(({ siteStack }) => siteStack);

const stackTemplate = (app: App, name: string) =>
  Template.fromStack(Stack.of(app.node.findChild(name)));

describe("app synthesis", () => {
  let app: App;
  let templates: Record<(typeof STACK_NAMES)[number], unknown>;

  beforeAll(() => {
    app = testApp();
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

  // Belt to `templateTextPolicy`'s braces (see `app.ts`): the Aspect checks a
  // list of fields, so sweep the whole rendered template for characters
  // CloudFormation would transliterate, including values the Aspect can't see,
  // such as those behind a token. Same validator the Aspect applies, so the two
  // cannot disagree about the allowed set.
  it.each(STACK_NAMES)("%s is pure ASCII", (name) => {
    const rendered = JSON.stringify(templates[name]);
    expect(() => {
      constraints.validate.templateText(rendered, `${name} template`);
    }).not.toThrow();
  });

  // A warning here is one every `cdk deploy` would print. Read from the
  // assembly already synthesized, since `Annotations.fromStack` re-synthesizes
  // the whole app on every call.
  it.each(STACK_NAMES)("%s synthesizes with no warnings or errors", (name) => {
    const { messages } = app
      .synth()
      .getStackArtifact(Stack.of(app.node.findChild(name)).artifactId);
    const lines = messages.map((m) => `${m.level}: ${JSON.stringify(m.entry.data)}`);
    expect(lines.filter((line) => !line.startsWith("info: "))).toEqual([]);
  });

  // The one resource of a type in a stack: a second one fails.
  const onlyResource = (name: string, type: string) => {
    const found = Object.values(stackTemplate(app, name).findResources(type)) as {
      Properties: Record<string, unknown>;
    }[];
    expect(found, `${name} ${type}`).toHaveLength(1);
    return found[0].Properties;
  };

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
      const stack = new Stack(testScope(), "EnvAgnosticCiOidc");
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
      const cert = onlyResource("JasonDuffettNetCertStack", "AWS::CertificateManager::Certificate");
      expect([cert.DomainName, cert.SubjectAlternativeNames]).toEqual([
        "jasonduffett.net",
        ["www.jasonduffett.net"],
      ]);
    });
  });

  describe("alert topic policies", () => {
    // Exact on purpose. An SNS topic has a single access policy, so a second
    // TopicPolicy on the same topic would overwrite the first, and a widened
    // statement would let more publish. Every topic refuses publishing without
    // TLS, and the apex us-east-1 topic also lets AWS Budgets publish: without
    // that grant on the topic's one policy, budget alerts fail without error.
    const tlsOnly = (topic: { Ref: string }) => ({
      Sid: "AllowPublishThroughSSLOnly",
      Effect: "Deny",
      Principal: "*",
      Action: "sns:Publish",
      Resource: topic,
      Condition: { Bool: { "aws:SecureTransport": "false" } },
    });
    const budgetsPublish = (topic: { Ref: string }) => ({
      Sid: "AllowBudgetsPublish",
      Effect: "Allow",
      Principal: { Service: "budgets.amazonaws.com" },
      Action: "SNS:Publish",
      Resource: topic,
    });

    it("gives each topic one policy: TLS only, and Budgets on the apex us-east-1 topic", () => {
      const actual: Record<string, unknown[]> = {};
      const expected: Record<string, unknown[]> = {};
      for (const name of STACK_NAMES) {
        const template = stackTemplate(app, name);
        const budgets = name === "JasonDuffettNetUsEast1AlertsStack";
        for (const id of Object.keys(template.findResources("AWS::SNS::Topic"))) {
          const topic = { Ref: id };
          expected[`${name}/${id}`] = [
            {
              Version: "2012-10-17",
              Statement: [tlsOnly(topic), ...(budgets ? [budgetsPublish(topic)] : [])],
            },
          ];
        }
        const policies = Object.values(template.findResources("AWS::SNS::TopicPolicy")) as {
          Properties: { Topics: { Ref: string }[]; PolicyDocument: unknown };
        }[];
        for (const { Properties } of policies) {
          for (const topic of Properties.Topics) {
            (actual[`${name}/${topic.Ref}`] ??= []).push(Properties.PolicyDocument);
          }
        }
      }
      expect(Object.keys(expected).length).toBeGreaterThan(0);
      expect(actual).toEqual(expected);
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

  describe.each(SYSTEMS)("$domain site", ({ siteStack, domain, aliases }) => {
    const deployment = () =>
      onlyResource(siteStack, "Custom::CDKBucketDeployment") as {
        DestinationBucketName: { Ref: string };
      };

    // Rollback depends on these, so the content bucket states them (DEFAULT-3):
    // every bucket is kept, and the content bucket keeps old object versions.
    it("retains every bucket, and versions the content bucket", () => {
      const template = stackTemplate(app, siteStack);
      template.allResources("AWS::S3::Bucket", {
        DeletionPolicy: "Retain",
        UpdateReplacePolicy: "Retain",
      });
      const buckets = template.findResources("AWS::S3::Bucket") as Record<
        string,
        { Properties: { VersioningConfiguration?: unknown } }
      >;
      expect(
        Object.fromEntries(
          Object.entries(buckets).map(([id, b]) => [id, b.Properties.VersioningConfiguration]),
        ),
      ).toEqual({ [deployment().DestinationBucketName.Ref]: { Status: "Enabled" } });
    });

    // HTTP is redirected to HTTPS, stated because security depends on it. The
    // cheapest price class and `index.html` at `/` are library defaults; the
    // viewer-request function maps every other directory URL onto its index.
    it("serves its domains over HTTPS from the cheapest price class", () => {
      expect(
        onlyResource(siteStack, "AWS::CloudFront::Distribution").DistributionConfig,
      ).toMatchObject({
        Aliases: aliases,
        PriceClass: "PriceClass_100",
        DefaultRootObject: "index.html",
        DefaultCacheBehavior: { ViewerProtocolPolicy: "redirect-to-https" },
      });
    });

    // Library defaults: a deploy deletes the files a new build
    // dropped, and invalidates every cached path so none is served stale.
    it("deploys its content with pruning and a full invalidation", () => {
      expect(deployment()).toMatchObject({ Prune: true, DistributionPaths: ["/*"] });
    });

    // Three checker regions, the fewest Route 53 accepts, for cost (see
    // `HEALTH_CHECK_REGIONS`).
    it("checks the site over HTTPS from the limited checker regions", () => {
      expect(onlyResource(siteStack, "AWS::Route53::HealthCheck")).toEqual({
        HealthCheckConfig: {
          Type: "HTTPS",
          FullyQualifiedDomainName: domain,
          Port: 443,
          ResourcePath: "",
          EnableSNI: true,
          FailureThreshold: 3,
          RequestInterval: 30,
          Inverted: false,
          MeasureLatency: false,
          Regions: ["us-east-1", "us-west-2", "eu-west-1"],
        },
      });
    });
  });

  // Exact, and keyed by alarm name, which names the system, the component that
  // raises the alarm and its alarm key, and is what an alert email shows. So
  // an alarm added or lost anywhere, a library default included, fails here.
  // The CloudFront alarms keep only the 5xx rate (see `system.ts`), and the
  // topics have no delivery-failure alarms.
  it("raises only the cert-expiry, 5xx and health-check alarms, for every system", () => {
    const alarms = STACK_NAMES.flatMap((name) =>
      Object.values(
        stackTemplate(app, name).findResources("AWS::CloudWatch::Alarm") as Record<
          string,
          { Properties: { AlarmName: string; Namespace: string; MetricName: string } }
        >,
      ).map(({ Properties: p }) => `${p.AlarmName}: ${p.Namespace}/${p.MetricName}`),
    );
    expect(alarms.sort()).toEqual(
      SYSTEMS.flatMap(({ key }) => {
        const stack = (kind: string) => `jason-duffett-net-${key ? `${key}-` : ""}${kind}-stack`;
        const system = key ? `jasonduffett-net/${key}` : "jasonduffett-net";
        return [
          `${stack("cert")}/${system}/cert/days-to-expiry: AWS/CertificateManager/DaysToExpiry`,
          `${stack("cdn-alarms")}/${system}/cdn-alarms/error-rate: AWS/CloudFront/5xxErrorRate`,
          `${stack("cdn-alarms")}/${system}/health-check-alarms/health-check-status: AWS/Route53/HealthCheckStatus`,
        ];
      }).sort(),
    );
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

  describe("cross-account delegation", () => {
    // Exact on purpose: a wrong name server takes the subdomain offline, or
    // hands it to whoever controls that server.
    it("delegates institute.jasonduffett.net to its zone's four name servers", () => {
      stackTemplate(app, "JasonDuffettNetDnsStack").resourcePropertiesCountIs(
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
        1,
      );
    });
  });

  describe.each(SUBSITES)("$domain subsite", ({ name, domain }) => {
    it("issues a dedicated certificate for the subdomain", () => {
      const cert = onlyResource(
        `JasonDuffettNet${name}CertStack`,
        "AWS::CertificateManager::Certificate",
      );
      expect([cert.DomainName, cert.SubjectAlternativeNames]).toEqual([domain, undefined]);
    });

    // Both the child zone (pinned in "construct-path safety") and its NS record
    // in the parent must be present for the subdomain to resolve without a
    // manual name-server handoff.
    it("delegates the subdomain from the parent zone to the child zone", () => {
      stackTemplate(app, "JasonDuffettNetDnsStack").resourcePropertiesCountIs(
        "AWS::Route53::RecordSet",
        { Type: "NS", Name: `${domain}.` },
        1,
      );
    });

    it("owns a dedicated alert topic with an email subscription", () => {
      const alerts = `JasonDuffettNet${name}UsEast1AlertsStack`;
      stackTemplate(app, alerts).resourceCountIs("AWS::SNS::Topic", 1);
      expect(onlyResource(alerts, "AWS::SNS::Subscription")).toMatchObject({
        Protocol: "email",
        Endpoint: ALERT_EMAIL,
      });
    });
  });

  describe("budget", () => {
    it("limits monthly spend to 6 USD", () => {
      const budget = onlyResource("JasonDuffettNetUsEast1AlertsStack", "AWS::Budgets::Budget");
      expect(budget.Budget).toMatchObject({
        BudgetLimit: { Amount: 6, Unit: "USD" },
        BudgetType: "COST",
        TimeUnit: "MONTHLY",
      });
    });
  });
});

describe("sameRegionTopicActions", () => {
  const app = testScope();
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

// `buildApp` reads the settings before it builds anything (see `settings.ts`).
describe("deploy settings", () => {
  it("fail synth when the credentials are for another account", () => {
    expect(() =>
      testApp({ env: { CDK_DEFAULT_ACCOUNT: "222222222222", ALERT_EMAIL: "a@example.invalid" } }),
    ).toThrow(/credentials are for account 222222222222/);
  });
});
