---
layout: layouts/base.njk
title: Privacy
permalink: /privacy/
---

<main class="page prose">

# Privacy

This is a single-page reference site. Nothing is sold, there are no ads, and there
is no sign-up. The only tracking is light-touch Google Analytics, and only
if you say yes.

## What is collected

If you accept the cookie banner, Google Analytics 4 records:

- Page views
- Where you came from (referrer)
- Approximate location (country / region — derived from your IP, which is then discarded)
- Device class and browser

It does **not** record your name, email, exact IP address, or anything that identifies
you personally. There are no advertising cookies, no cross-site tracking, no
fingerprinting.

If you reject the banner, none of this happens — no analytics cookies are set and
nothing is sent to Google.

## Cookies

- `jd-consent-v1` remembers your choice, accept or reject, for six months from when you
  make it, so you aren't asked on every visit. After that the banner asks again. If it
  can't be saved, your browser's local storage holds the choice instead, until it can or
  the six months are up.
- `_ga` and `_ga_…` are Google Analytics' own, set only if you accept. They last up to
  two years.

## Access logs

The site is served through Amazon CloudFront and S3, which keep standard access logs of
every request, including IP addresses, whatever you chose above. They're for security and
reliability, and are deleted after 90 days.

## Who processes it

[Google LLC](https://policies.google.com/privacy) processes the data on our behalf as
the GA4 provider. IP anonymisation is enabled and ad-related signals are disabled.
Records of individual visits are deleted automatically after 14 months at most. This site
uses its own analytics property, separate from
[jasonduffett.net](https://jasonduffett.net).

## Changing your mind

You can withdraw consent any time using the **cookies** link in the footer. That
re-opens the banner and lets you switch your choice. Rejecting stops Google Analytics
straight away and deletes its cookies.

## Contact

Questions or want your data removed? Get in touch via the email on the
[GitHub profile](https://github.com/laazyj) linked from jasonduffett.net.

</main>
