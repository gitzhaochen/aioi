# Design

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| A[AWS Amplify Hosting<br/>CloudFront + managed Next.js SSR]
  A --> N[Next.js 16 app<br/>UI + API + domain + cache]
  N --> Z[LINZ NZ Addresses<br/>ArcGIS REST, no key]
  N --> C[Amplify-managed logs / CloudWatch]
  B -. optional .-> M[Google Maps Embed]
```

One Next.js 16 application (UI, API routes and domain code) runs on **AWS Amplify Hosting** in
**`ap-southeast-2` (Sydney)**, Git-connected and managed (CloudFront/HTTPS, SSR compute, asset
caching, builds). The repo supplies the app, tests and [`amplify.yml`](amplify.yml); no custom
Lambda/API Gateway/CDK resource remains (the earlier custom stack in `ap-southeast-6` is in Git
history). There is no database, VPC, NAT or container service. Reference files are parsed into a
generated TypeScript module at build time, so the SSR runtime has no filesystem dependency.
Well-formed lookups return HTTP 200 with an `outcome` (`MATCHED`, `OUTSIDE`, `MANUAL_REFERRAL`,
`ADDRESS_NOT_FOUND`, `ADDRESS_AMBIGUOUS`); invalid requests/origins return 4xx, rate limits 429 and
provider/data failures 503. `address.candidates` is returned only for ambiguous input.

Amplify Hosting has no `ap-southeast-6` endpoint; Sydney is the nearest supported region, so request
data is processed in Australia rather than New Zealand. This needs a privacy/residency review.

## Three decisions

**1. LINZ geocoding, free Google map display.** At 90,000 lookups/month Google Geocoding costs $5
per 1,000 after 10,000 free — about **$400/month**; Amazon Location is about $45/month after its
trial. [LINZ NZ Addresses](https://data.linz.govt.nz/layer/123113-nz-addresses/) is free,
authoritative, New Zealand-only and CC BY 4.0. Exact normalised matches are confirmed; partial input
returns candidates; a fixed street-prefix fallback requires supplied suburb/city tokens. Only
in-memory caching (24 h positive, 5 min negative) is used, matching the licence and avoiding a
persistent address store. Trade-offs: no SLA, a public third-party endpoint, privacy/terms review.
The optional map uses the free
[Maps Embed API](https://developers.google.com/maps/documentation/embed/usage-and-billing) with a
restricted browser key. Rejected: Google/Amazon geocoding (cost) and self-hosting the national index
(too large for the time box).

**2. Amplify Hosting, not the custom Lambda/API Gateway/CDK stack.** Amplify removes the custom
`serverless-http` bridge, IAM role, alarms, SNS topic, Budget and log group; `amplify.yml` becomes
the build contract and the app/branch is created in the console. The trade-offs:

- **Region:** hosting moves from the original `ap-southeast-6` (New Zealand) to Sydney.
- **Abuse/cost:** there is no API Gateway stage throttle. Per-IP token buckets now cover page
  documents and `/v1/*`, but they are per SSR process, not global. Static-asset scraping or
  distributed requests need AWS WAF (~$15/month), which would itself exceed the `$5` ceiling. The old
  storm/abuse ceiling therefore does not carry over unchanged.
- **Operations:** the app/branch, environment variables, log retention, alarms and Budget are
  console-managed; the repo no longer has one-command deploy/destroy or a custom least-privilege
  runtime role. Non-secret configuration is inlined at build time and needs a redeploy; no secrets are
  currently needed.

The earlier stack (Git history) remains the stronger fit if NZ residency, a global throttle and
code-managed alarms/Budget are non-negotiable. Amplify was chosen for deployment simplicity; these
gaps are recorded rather than hidden.

**3. Fail-safe data policy, easy to change.** Ambiguous geocoding is never confirmed. Boundaries
are inclusive; hole interiors are excluded and trigger `MANUAL_REFERRAL` only when no other eligible
zone matches. Overlaps use priority; equal priority uses smallest polygon area then id, changeable
with `ZONE_TIE_BREAK`. Unusable records are quarantined and reported. Rejected: silent "top hit"
geocoding, arbitrary data repair beyond the two NZ-fitting coordinate checks, and merging conflicting
duplicate rows.

## Data issues

The source files are unchanged. The parser cleans bounded issues and reports every one; full detail
is in [DATA_QUALITY.md](DATA_QUALITY.md) (12 issues: 0 error, 8 warning, 4 info).

| Issue                                                                    | Handling                                                                               |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `R007` duplicate id with differing name, capacity, phone and coordinates | First row used; duplicate row ignored and reported; values not merged.                 |
| `R008` positive latitude; `R017` lat/lon swapped                         | Corrected only if the corrected point fits the NZ bounding box; otherwise quarantined. |
| `R013` missing coordinates                                               | Retained for reporting, never ranked or recommended.                                   |
| `R003` "Active"; `R010` " active "                                       | Trimmed/uppercased to ACTIVE.                                                          |
| `R014` name contains `<img … onerror=…>`                                 | Markup/control characters stripped; plain-text output, React escaping and nonce CSP.   |
| `R024` only services inactive `RDN`; `R025` references unknown `CBD`     | Reported; never recommended.                                                           |
| `STH` coordinates are `[lat, lon]`; `EST` ring not closed                | Whole geometry swapped after validation; ring closed; both reported.                   |
| `RDN` inactive; `NS` has 2024 and current dated versions                 | Only active, in-validity zones count; old `NS` ends 2025-06-30.                        |

The suite has 70 tests in 8 files, including generated-data consistency and API/CORS/rate-limit
cases.

## Cost model

Prices checked **2026-12-16** from the AWS Price List API for Amplify Hosting in `ap-southeast-2`
and the [Amplify pricing page](https://aws.amazon.com/amplify/amplifyhosting/). Unit prices: SSR
requests **$0.30/million**; SSR duration **$0.20/GB-hour**; build minutes **$0.01**; data transfer
**$0.15/GB**; build-artifact storage **$0.023/GB-month**; optional Amplify WAF **$15/month**. Current
monthly free allowances: 500,000 SSR requests, 100 GB-hours SSR duration, 1,000 build minutes and
15 GB transfer. CloudWatch Logs is $0.50/GB ingested; LINZ and Google Maps Embed are $0. No API
Gateway or Lambda charges remain.

Assumptions: 3,000 journeys/day × 30 = 90,000; each is one page view (9 requests, **148,758 bytes**
compressed, measured after enabling Next.js compression) plus one locate POST (~0.6 KB). No
browser-cache credit. 512 MB SSR compute (managed; assumed), locate average 1 s, page/SSR 0.05 s; 10
build minutes/month; 0.1 GB artifacts; ~300-byte log line per locate with 14-day retention. Only
SSR/API requests count toward request pricing; static CDN requests count as transfer.

| USD/month (current monthly allowances applied) | 1x normal | 10x normal |
| ---------------------------------------------- | --------: | ---------: |
| Amplify SSR requests                           |      0.00 |       0.39 |
| Amplify SSR duration                           |      0.00 |       6.25 |
| Amplify data transfer                          |      0.00 |      17.92 |
| Build / storage / CloudWatch Logs estimate     |      0.02 |       0.14 |
| **Total**                                      |  **0.02** |  **24.69** |

Rows are rounded; totals use unrounded costs. At list prices (no monthly allowances) the same
model is about **$4.81/month at 1x** and **$47.19/month at 10x**. The free-tier column depends on
the allowances still being available.

The previous 30 rps API Gateway throttle would also have capped the storm/abuse load; Amplify has
no equivalent. The page/API token bucket rejects a single IP after its burst, but many-IP or static
CDN abuse can still generate charges; WAF (~$15/month) is the fix and would break the `$5` ceiling.
At 10x the ceiling is exceeded as before, dominated by data transfer and SSR duration.

## Threat model (top five)

| Threat                              | Mitigation                                                                                                                                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| XSS via reference data or input     | Strip markup/control characters; React/JSON encoding; `nosniff`; per-request nonce CSP and no-store documents; no HTML rendering; tests.                                                                                      |
| Abuse / DoS / cost exhaustion       | Per-IP token buckets on pages and API; 4 KB body cap; geocoder timeout; caches; Amplify/CloudFront DDoS protection. Residual: no global throttle; distributed/static abuse needs WAF; no code-managed alarm/Budget.           |
| Misrouting via geocode or geometry  | Exact-only confirmation with candidates; NZ-only provider; active/validity filtering; priority/tie-break; quarantine; tests.                                                                                                  |
| Personal-information leakage        | No address/coordinates/IP in app logs; redaction; no database; in-memory cache. Amplify-managed logs are not retention-configured by this repo; hosted in Sydney. LINZ and optional Google still receive address/coordinates. |
| Secret, IAM or injection compromise | No secrets in repo; browser map key restricted by API and HTTP referrer; no custom IAM role (Amplify-managed); fixed provider URL; no SQL database.                                                                           |

## Before production at an insurer

- Reassess Privacy Act/data residency for Sydney; contract a geocoder with an SLA and NZ/privacy
  terms, or self-host licensed LINZ data in-region; cache durably only if permitted.
- Restore the cost/abuse guarantees if needed: AWS WAF, a CloudWatch alarm, an AWS Budget, log
  retention, and a global throttle or the previous IaC stack; retest distributed abuse and 10x.
- Add a versioned, validated dataset store and authenticated claims-team publishing workflow (same
  parser/tests/report, checksum manifest, publish/rollback) so updates need no code deploy. Today a
  data change is a reviewed PR to `data/` followed by an Amplify rebuild.
- Add provider latency/error metrics, tracing, dashboards, synthetic checks, a custom domain with
  ACM/Route 53, end-to-end browser/load/screen-reader tests, and a decision for zones with no
  available repairers (currently a clear message). If fully code-managed infrastructure is required,
  move app/branch settings into Amplify Gen 2/3 or restore the prior CDK stack.
