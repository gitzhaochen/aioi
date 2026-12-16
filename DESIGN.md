# Design

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| G[API Gateway HTTP API<br/>30 rps / 50 burst]
  G --> L[Lambda: Next.js UI + API<br/>domain core + in-memory cache]
  L --> Z[LINZ NZ Addresses<br/>ArcGIS REST, no key]
  L --> W[CloudWatch Logs<br/>alarms]
  W --> S[SNS email]
  W --> T[AWS Budget USD 5]
  B -. optional .-> M[Google Maps Embed]
```

One Next.js 16 standalone server (UI, API routes and domain code) runs on one Arm64 Node.js 22
Lambda in **`ap-southeast-6` (New Zealand)** behind an API Gateway HTTP API `$default` route. No
database, VPC, NAT, CDN or container service is used. Reference files are bundled and parsed at
Lambda cold start. A small `serverless-http` bridge translates API Gateway payload v2 into the Next
request handler, avoiding Docker and a region-specific Lambda Web Adapter layer.

Well-formed lookups return HTTP 200 with an `outcome` (`MATCHED`, `OUTSIDE`, `MANUAL_REFERRAL`,
`ADDRESS_NOT_FOUND`, `ADDRESS_AMBIGUOUS`), 4xx for invalid requests/origins, 429 for rate limits and
503 for provider/data failures. The suggested response shape was extended with `outcome`,
`address.status` and `address.candidates` so an unresolved address is never confused with a
confirmed location.

## Three decisions

**1. LINZ geocoding, free Google map display.** At 90,000 lookups/month Google Geocoding costs
$5 per 1,000 after 10,000 free — about **$400/month**. Amazon Location is $0.50 per 1,000 after a
three-month trial (~$45/month) and not listed in `ap-southeast-6` on 2026-12-16. [LINZ NZ
Addresses](https://data.linz.govt.nz/layer/123113-nz-addresses/) is free, authoritative,
New Zealand-only and CC BY 4.0. Exact normalised matches are confirmed; partial input returns
candidates (never a silent confirmation); a fixed street-prefix fallback requires supplied
suburb/city tokens. Only in-memory caching (24 h positive, 5 min negative) is used, which fits the
licence and avoids a persistent address store. Trade-offs: no SLA, a public third-party endpoint,
and privacy/terms review needed. The optional map uses the free
[Maps Embed API](https://developers.google.com/maps/documentation/embed/usage-and-billing) with a
restricted browser key. Rejected: Google/Amazon geocoding (cost/region), self-hosting the national
address index (too large for the time box).

**2. One Lambda + API Gateway, not ECS/Amplify/OpenNext.** Serverless has no idle cost, API Gateway
provides HTTPS, scoped invocation and a built-in global throttle, and one process is enough at
1x. ECS/Fargate adds a minimum monthly cost; Amplify Hosting reduces IaC/throttle control;
OpenNext/CloudFront would become worthwhile at 10x, where static-asset transfer dominates.

**3. Fail-safe data policy, easy to change.** Ambiguous geocoding is never confirmed. Boundaries
are inclusive; hole interiors are excluded and trigger `MANUAL_REFERRAL` only when no other
eligible zone matches. Overlaps use priority; equal priority uses smallest polygon area then id,
changeable with `ZONE_TIE_BREAK`. Unusable records are quarantined and reported. Rejected: silent
"top hit" geocoding, arbitrary data repair beyond the two NZ-fitting coordinate checks, and
merging conflicting duplicate rows.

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

Tests cover these rules on the supplied data plus synthetic tie-break, boundary, hole and date
cases.

## Cost model

Prices checked **2026-12-16** from AWS Price List API snapshots for `ap-southeast-6` (10–15 Dec
2026), [Google Maps Platform pricing](https://developers.google.com/maps/billing-and-pricing/faq)
and the [AWS Budgets pricing page](https://aws.amazon.com/aws-cost-management/aws-budgets/pricing/).
Unit prices: Lambda Arm64 $0.0000140001/GB-s and $0.21/million requests (free 400,000 GB-s and
1 million requests/month); API Gateway HTTP API $1.3545/million requests; CloudWatch Logs
$0.50/GB ingested and $0.03/GB-month stored (10 alarms and 10 custom metrics/month free); SNS email
1,000/month free then $2/100,000; one action-enabled Budget free; data transfer out first
100 GB/month free globally then $0.114/GB; LINZ and Google Maps Embed $0.

Assumptions: 3,000 journeys/day × 30 = 90,000; each is one page view (9 requests, 486,604 bytes
measured, uncompressed) plus one locate POST (~0.6 KB). No browser-cache credit. Lambda 512 MB,
locate average 1 s, page/static 0.05 s; ~300-byte log line per locate. Always-free allowances for
Lambda, alarms/custom metrics, SNS and the global 100 GB transfer are applied; API Gateway's
temporary free tier is not.

| USD/month                        | 1x normal | 1x + storm + abuse (worst case) | 10x normal |
| -------------------------------- | --------: | ------------------------------: | ---------: |
| API Gateway HTTP API             |      1.22 |                            1.43 |      12.19 |
| Lambda Arm64 (free tier applied) |      0.00 |                            0.01 |       5.22 |
| CloudWatch Logs                  |      0.01 |                            0.02 |       0.14 |
| Alarms / SNS / Budgets           |      0.00 |                            0.00 |       0.00 |
| Data transfer out                |      0.00 |                            2.26 |      38.59 |
| LINZ / Google Embed              |      0.00 |                            0.00 |       0.00 |
| **Total**                        |  **1.23** |                        **3.72** |  **56.14** |

Storm/abuse assumes four 12,000-request storms plus a 100 rps script for one hour throttled to
30 rps (108,000 requests), conservatively treating each extra request as a full page fetch; if
they are JSON lookups the total is about $1.48. Without the Lambda free tier, 1x normal would be
$2.33; the 100 GB global transfer allowance is what keeps the 1x transfer line at zero. At 10x the
ceiling is exceeded, dominated by un-cached static assets and uncompressed responses. The
recommendation there is CloudFront/S3 asset fronting plus response compression, which would also
remove the API Gateway request share for static files.

## Threat model (top five)

| Threat                              | Mitigation                                                                                                                                                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| XSS via reference data or input     | Strip markup/control characters; React/JSON encoding; `nosniff`; per-request nonce CSP; no HTML rendering; tests.                                                                                                    |
| Abuse / DoS / cost exhaustion       | Stage throttle (30 rps, 50 burst), per-client token bucket, 4 KB body cap, geocoder timeout, caches, rate-limit and 5xx alarms, $5 Budget. Residual: sustained distributed abuse needs WAF/CloudFront.               |
| Misrouting via geocode or geometry  | Exact-only confirmation with candidates; NZ-only provider; active/validity filtering; priority/tie-break; quarantine; extensive tests.                                                                               |
| Personal-information leakage        | No address/coordinates/IP in logs; redaction; 14-day log retention; no database; in-memory cache only. LINZ (and optional Google) still receives the address/coordinates; needs privacy assessment and vendor terms. |
| Secret, IAM or injection compromise | No secrets in repo; browser map key restricted by API and HTTP referrer; runtime role writes only its own log group; fixed provider URL; SQL-literal escaping; no SQL database.                                      |

## Before production at an insurer

- Contract a geocoder with an SLA and NZ/privacy terms, or self-host licensed LINZ data in-region;
  cache durably only if permitted.
- Add CloudFront + WAF rate rules, compression and static-asset caching; retest the 10x model and
  the distributed-abuse risk.
- Add a versioned, validated dataset store and an authenticated claims-team publishing workflow
  (same parser/tests/report, checksum manifest, publish/rollback) so data updates need no code
  deploy. Today updates are a reviewed PR to `data/` followed by `npm run deploy`.
- Add provider latency/error metrics, tracing, dashboards and synthetic checks; custom domain with
  ACM/Route 53; end-to-end browser, load and screen-reader tests.
- Decide product handling for zones with no available repairers (currently a clear message) and
  consider address suggestions plus a real specialist-referral workflow.
