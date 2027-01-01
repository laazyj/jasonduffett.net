import { Duration } from "aws-cdk-lib";

import { A, CNAME, MX, NS, type RecordSpec, TXT } from "@composurecdk/route53/zone";

/**
 * Canonical record list for the zone. The records are subdomain prefixes
 * pointing at external services (mail provider, DKIM, verification tokens,
 * a zone in another AWS account), so none of them reference the apex domain
 * itself — apex/`www` ALIAS records to the CloudFront distribution are added
 * in `system.ts`.
 *
 * Exported so tests can exercise zone composition without instantiating the
 * full multi-stack system (which requires a site-content directory for the
 * bucket deployment).
 */
export const ZONE_RECORDS: readonly RecordSpec[] = [
  // Service A records. Apex + www come from the site stack as ALIAS
  // records pointing at the CloudFront distribution.
  A("mail", "213.171.216.40"),
  A("webmail", "213.171.216.231"),
  A("smtp", "213.171.216.50"),
  A("exchange", "213.171.192.50"),
  A("mailserver", "213.171.216.40"),
  A("mcp", "213.171.195.10"),

  // Mail server (MX)
  MX("@", 10, "mailserver.livemail.co.uk."),

  // Livemail DKIM (CNAME)
  CNAME("livemail1._domainkey", "livemail1._domainkey.39769.dkim.livemail.co.uk."),
  CNAME("livemail2._domainkey", "livemail2._domainkey.39769.dkim.livemail.co.uk."),
  CNAME("livemail3._domainkey", "livemail3._domainkey.39769.dkim.livemail.co.uk."),
  CNAME("livemail4._domainkey", "livemail4._domainkey.39769.dkim.livemail.co.uk."),

  // Mail policy + verification (TXT)
  TXT("@", "MS=ms66482160"),
  TXT("@", "v=spf1 mx a include:_spf.livemail.co.uk ~all"),
  // Google Search Console verification
  TXT("@", "google-site-verification=uMo74nrnCmnOsuNvR-lDVljJFLVyfUfMaRv-BphhXYI"),
  // BlueSky verification
  TXT("_atproto", "did=did:plc:yevvsqyzhqe5mj7qbtrlnitu"),
  TXT("_dmarc", "v=DMARC1; p=none;"),
  TXT("dzc.nuget", "K2G6Wa8y"),

  // Delegates institute.jasonduffett.net to its own zone in another AWS account
  // (laazyj/institute-of-higher-tasting, stack InstituteOfHigherTastingDns). The
  // values are that stack's `NameServers` output: if its zone is ever recreated
  // they must be updated here. The TTL is below the library's 24h default so that
  // such a change takes effect quickly.
  NS(
    "institute",
    [
      "ns-1821.awsdns-35.co.uk.",
      "ns-1412.awsdns-48.org.",
      "ns-92.awsdns-11.com.",
      "ns-870.awsdns-44.net.",
    ],
    { ttl: Duration.minutes(30) },
  ),
];
